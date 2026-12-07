import {
  Service,
  Module,
  Container,
  AUTO_STORE,
  EMPTY_INFRA,
  resolveAutoStore,
  resolveExplicitStore,
  storeConnectivity,
  durableStoreRemedy,
  deriveStoreBackend,
  readStoreLocation,
  readStoreConnector,
} from "nodefony";
import { Buffer } from "node:buffer";
import {
  defineSecurityConfig,
  type ISecurityConfig,
  type ISecurityConfigInput,
} from "../config/defineModuleConfig";
import type { IPage } from "nodefony";
import type {
  ITotpEnrollmentSummary,
  ITotpListQuery,
  ITotpSecretStore,
} from "../contracts/ITotpSecretStore";
import {
  getTotpStoreFactory,
  listTotpStores,
} from "../src/totp/totpSecretStoreRegistry";
import { deriveTotpKey, generateEphemeralKey } from "../src/totp/totpCipher";
import { missingKeySeverity } from "../src/crypto/secretCipher";
import { recordAudit } from "../src/audit/recordAudit";
import { readAuditContext } from "../src/audit/readAuditContext";
import {
  type ITotpDeps,
  type ITotpEnrollment,
  type ITotpActivation,
  type ITotpStatus,
  type ITotpLoginResult,
  beginTotpEnrollment,
  confirmTotpEnrollment,
  verifyTotpLogin,
  disableTotp,
  totpStatus,
} from "../src/totp/totpOperations";

const serviceName = "totp";

/** Store capable d'écrire son état sur disque à l'arrêt (driver `file`). */
interface IFlushableStore {
  flushNow(): Promise<void>;
}
function isFlushable(s: unknown): s is IFlushableStore {
  return (
    s !== null && typeof (s as { flushNow?: unknown }).flushNow === "function"
  );
}

/**
 * **2FA TOTP** (P6.17, RFC 6238) — service d'orchestration du second facteur.
 *
 * Coquille fine : au boot (si `totp.enabled`) il résout le **store** de secrets
 * pluggable + la **clé de chiffrement** AES-256-GCM, puis délègue toute la logique
 * aux opérations pures `totpOperations` (testées sans serveur). Le TOTP est un
 * facteur de **login step-up** (le code n'est présenté qu'à la connexion, calque
 * WebAuthn/OAuth), pas un authenticator du firewall — `session.user` n'est posé
 * qu'une fois le second facteur validé (Zero Trust 401 protège tout le reste).
 *
 * **Clé de chiffrement** : le secret TOTP est réversible (le serveur le relit pour
 * calculer le code) → chiffré, jamais haché. La clé vient de `totp.encryptionKey`
 * (dérivée HKDF). Absente : en dev une clé **éphémère** est générée + WARNING (les
 * secrets ne survivent pas au redémarrage) ; en **production** c'est fatal — 2FA
 * désactivé (une clé éphémère rendrait les secrets illisibles après redémarrage /
 * sur les autres pods). Politique calquée sur RedisIdempotencyStore.
 */
class TotpService extends Service {
  #deps: ITotpDeps | null = null;
  #store: ITotpSecretStore | null = null;
  #ready = false;

  constructor(public module: Module) {
    super(
      serviceName,
      module.container as Container,
      module.notificationsCenter,
      module.options,
    );
    this.kernel?.once("onBoot", () => {
      try {
        this.#build();
      } finally {
        // Libération inscrite APRÈS la résolution du store (ADR-0027 D3 point 4) :
        // ce dont il dépend (le connecteur de base) a été inscrit avant, donc se
        // libère après. Le vidage est attendu par le noyau.
        this.kernel?.once("onTerminate", () => this.#shutdown());
      }
    });
  }

  // ── Cycle de vie ─────────────────────────────────────────────────────────────

  #build(): void {
    let config: ISecurityConfig;
    try {
      config = defineSecurityConfig(this.options as ISecurityConfigInput);
    } catch {
      // Config invalide : le firewall logge déjà CRITIC + fail-closed. On s'efface
      // (2FA indisponible → les endpoints d'enrôlement 503, le login ignore le 2FA).
      return;
    }
    if (!config.totp.enabled) {
      this.log("totp idle — 2FA désactivé en config", "DEBUG");
      return;
    }
    const store = this.#resolveStore(config);
    if (!store) {
      return;
    }
    const key = this.#resolveKey(config);
    if (!key) {
      return;
    }
    this.#store = store;
    this.#deps = {
      store,
      key,
      now: () => Date.now(),
      issuer: config.totp.issuer ?? this.#defaultIssuer(),
      algorithm: config.totp.algorithm,
      digits: config.totp.digits,
      period: config.totp.period,
      window: config.totp.window,
      recoveryCodesCount: config.totp.recoveryCodes,
    };
    this.#ready = true;
    this.log(
      `totp ready — store "${config.totp.store}", ${config.totp.digits} chiffres / ${config.totp.period}s`,
      "DEBUG",
    );
  }

  /**
   * Résout le store de secrets : adapter posé au container (ORM/Redis) en priorité,
   * sinon le driver configuré. `auto` (défaut) suit l'infra database déclarée puis
   * un backend local persistant (sqlite/drizzle chargé), repli `memory` ANNONCÉ.
   */
  #resolveStore(config: ISecurityConfig): ITotpSecretStore | null {
    const existing = this.get<ITotpSecretStore>("totpSecretStore");
    if (existing) {
      this.kernel?.registerStoreResolution({
        brick: "totp",
        nature: "durable",
        configured: config.totp.store,
        resolved: deriveStoreBackend(existing),
        available: listTotpStores(),
        reason: "adapter posé au container (infra database déclarée)",
        configPath: "security.totp.store",
        location: readStoreLocation(existing),
        connector: readStoreConnector(existing),
      });
      return existing;
    }
    const configured = config.totp.store;
    const resolution =
      configured === AUTO_STORE
        ? resolveAutoStore(
            "durable",
            this.kernel?.infra ?? EMPTY_INFRA,
            listTotpStores(),
            "memory",
            storeConnectivity(this.kernel),
          )
        : resolveExplicitStore(
            configured,
            listTotpStores(),
            storeConnectivity(this.kernel),
          );
    const driver = resolution.store;
    const reason = resolution.reason;
    if (configured === AUTO_STORE) {
      this.log(`totp.store "auto" → "${driver}" (${reason})`, "INFO");
    }
    const factory = getTotpStoreFactory(driver);
    if (!factory) {
      // Doctrine d'échec : store EXPLICITE introuvable = config erronée.
      const msg =
        `totp store "${driver}" inconnu ` +
        `(enregistrés : ${listTotpStores().join(", ") || "aucun"})`;
      if (this.kernel?.environment === "production") {
        throw new Error(`${msg} — 2FA indisponible : boot avorté.`);
      }
      this.log(`${msg} — 2FA indisponible`, "CRITIC");
      return null;
    }
    // Prod-guard : secrets 2FA en mémoire = perdus au redémarrage (utilisateurs
    // verrouillés hors de leur second facteur).
    if (driver === "memory" && this.kernel?.environment === "production") {
      this.log(
        `totp.store "memory" en PRODUCTION — secrets 2FA volatils : perdus au ` +
          `redémarrage (utilisateurs verrouillés). ` +
          durableStoreRemedy(storeConnectivity(this.kernel)),
        "WARNING",
      );
    }
    const store = factory({ container: this.container as Container, config });
    this.container?.set("totpSecretStore", store);
    this.kernel?.registerStoreResolution({
      brick: "totp",
      nature: "durable",
      configured: config.totp.store,
      resolved: driver,
      available: listTotpStores(),
      reason,
      configPath: "security.totp.store",
      location: readStoreLocation(store),
      connector: readStoreConnector(store),
    });
    return store;
  }

  /**
   * Résout la clé de chiffrement AES-256 du secret au repos. Clé de config →
   * dérivée HKDF. Absente : dev = clé éphémère + WARNING ; prod = fatal (null →
   * 2FA désactivé), pour ne jamais chiffrer un secret avec une clé non
   * reproductible (illisible après redémarrage ou sur un autre pod).
   */
  #resolveKey(config: ISecurityConfig): Buffer | null {
    const material = config.totp.encryptionKey;
    if (material && material.length > 0) {
      return deriveTotpKey(material);
    }
    if (this.kernel?.environment === "production") {
      this.log(
        "totp: AUCUNE clé de chiffrement (`security.totp.encryptionKey`) en PRODUCTION — " +
          "2FA désactivé (un secret chiffré par une clé éphémère serait illisible après " +
          "redémarrage / sur les autres pods). Fournir une clé ≥ 32 octets depuis l'environnement.",
        missingKeySeverity(this.kernel, "CRITIC"),
      );
      return null;
    }
    this.log(
      "totp: aucune clé de chiffrement configurée — clé ÉPHÉMÈRE générée (dev). Les secrets " +
        "2FA ne survivront pas au redémarrage. Définir `totp.encryptionKey` — générer la clé " +
        "et le câblage : `npx nodefony security:secrets`.",
      missingKeySeverity(this.kernel, "WARNING"),
    );
    return generateEphemeralKey();
  }

  /**
   * Arrêt propre : flush immédiat du store s'il est persistant (driver `file`) →
   * aucune écriture en attente n'est perdue. No-op pour un store mémoire/adapter.
   */
  async #shutdown(): Promise<void> {
    if (isFlushable(this.#store)) {
      try {
        await this.#store.flushNow();
      } catch (e) {
        this.log(e, "ERROR");
      }
    }
  }

  // ── API publique (déléguée aux opérations pures) ─────────────────────────────

  /** `true` si le 2FA est opérationnel (activé en config, boot OK). */
  isEnabled(): boolean {
    return this.#ready;
  }

  /** Démarre l'enrôlement (secret + QR affichés 1×). */
  beginEnrollment(userId: string, account: string): Promise<ITotpEnrollment> {
    return beginTotpEnrollment(this.#ensureReady(), userId, account);
  }

  /**
   * Confirme l'enrôlement par un 1ᵉʳ code → active + codes de récupération clairs.
   *
   * Activer un second facteur est un geste de SÉCURITÉ : il est audité ici
   * (`user.totp_enabled`), avec la requête qui l'a porté — sans trace, un facteur
   * posé à l'insu du titulaire ne se retrouve pas.
   *
   * @param userId - compte dont on active le 2FA (le porteur de la session).
   * @param code - premier code de l'application d'authentification.
   * @param context - contexte de la requête (IP, navigateur, identifiant de
   *   requête) recopié dans l'événement d'audit ; absent, l'événement part sans.
   * @returns les codes de récupération, affichés une seule fois.
   * @throws quand le code est faux, l'enrôlement absent ou déjà confirmé.
   */
  async confirmEnrollment(
    userId: string,
    code: string,
    context?: unknown,
  ): Promise<ITotpActivation> {
    const activation = await confirmTotpEnrollment(
      this.#ensureReady(),
      userId,
      code,
    );
    recordAudit(this.container, {
      category: "auth",
      action: "user.totp_enabled",
      outcome: "success",
      actor: userId,
      resource: userId,
      ...readAuditContext(context),
    });
    return activation;
  }

  /** Vérifie un second facteur au login (code TOTP ou code de récupération). */
  verifyLogin(userId: string, code: string): Promise<ITotpLoginResult> {
    return verifyTotpLogin(this.#ensureReady(), userId, code);
  }

  /**
   * Désactive le 2FA d'un utilisateur.
   *
   * Avec un `context`, c'est le TITULAIRE qui retire son facteur (porte
   * libre-service) : le geste est audité ici (`user.totp_disabled`). Sans
   * contexte, l'appelant porte lui-même l'audit — le plan d'administration le
   * fait avec l'identité de l'administrateur (`viaAdmin`), qu'ici on ignore.
   * Un seul événement par geste, jamais deux.
   *
   * @param userId - compte dont on retire le 2FA.
   * @param context - contexte de la requête du titulaire (audit libre-service).
   */
  async disable(userId: string, context?: unknown): Promise<void> {
    await disableTotp(this.#ensureReady(), userId);
    if (context === undefined) return;
    recordAudit(this.container, {
      category: "auth",
      action: "user.totp_disabled",
      outcome: "success",
      actor: userId,
      resource: userId,
      metadata: { viaAdmin: false },
      ...readAuditContext(context),
    });
  }

  /** État 2FA d'un utilisateur (absent / pending / activé + codes restants). */
  status(userId: string): Promise<ITotpStatus> {
    return totpStatus(this.#ensureReady(), userId);
  }

  /**
   * Page d'enrôlements 2FA — pagination **native au store** (jamais un parcours
   * complet). Vue sans secret ni condensats, garantie par le contrat du store.
   *
   * @param query - fenêtre + filtres ({@link ITotpListQuery}).
   * @returns la page d'enrôlements.
   */
  listPage(query: ITotpListQuery): Promise<IPage<ITotpEnrollmentSummary>> {
    return this.#ensureReady().store.listPage(query);
  }

  /**
   * Nombre d'enrôlements correspondant aux filtres — le KPI « couverture 2FA »
   * sans énumérer.
   *
   * @param query - filtres ({@link ITotpListQuery}) ; `limit` ignoré.
   * @returns le compte exact.
   */
  countEnrollments(query: ITotpListQuery): Promise<number> {
    return this.#ensureReady().store.countEnrollments(query);
  }

  /** 2FA activé pour cet utilisateur ? (raccourci pour le flow de login). */
  async isEnabledFor(userId: string): Promise<boolean> {
    if (!this.#ready || !this.#deps) {
      return false;
    }
    return (await totpStatus(this.#deps, userId)).enabled;
  }

  // ── Internes ─────────────────────────────────────────────────────────────────

  #defaultIssuer(): string {
    const name = (this.kernel as { projectName?: string } | null)?.projectName;
    return name && name !== "NODEFONY" ? name : "Nodefony";
  }

  #ensureReady(): ITotpDeps {
    if (!this.#ready || !this.#deps) {
      throw new Error(
        "TotpService: non initialisé (2FA désactivé ou boot échoué)",
      );
    }
    return this.#deps;
  }
}

export default TotpService;
export { TotpService };
