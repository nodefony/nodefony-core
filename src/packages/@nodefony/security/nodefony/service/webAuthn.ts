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
import { createHash } from "node:crypto";
import { domainToASCII } from "node:url";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type * as SimpleWebAuthnServer from "@simplewebauthn/server";
import {
  defineSecurityConfig,
  type ISecurityConfig,
  type ISecurityConfigInput,
} from "../config/defineModuleConfig";
import { AuthenticationError } from "../errors/AuthenticationError";
import { WebAuthnError } from "../errors/WebAuthnError";
import type { IPage } from "nodefony";
import type { IWebAuthnCredential } from "../contracts/IWebAuthnCredential";
import type {
  IWebAuthnCredentialStore,
  IWebAuthnCredentialSummary,
  IWebAuthnListQuery,
} from "../contracts/IWebAuthnCredentialStore";
import {
  getWebAuthnStoreFactory,
  listWebAuthnStores,
} from "../src/webauthn/webAuthnCredentialStoreRegistry";

const serviceName = "webauthn";

type Lib = typeof SimpleWebAuthnServer;

/** Store capable d'écrire son état sur disque à l'arrêt (driver `file`). */
interface IFlushableStore {
  flushNow(): Promise<void>;
}
function isFlushable(s: unknown): s is IFlushableStore {
  return (
    s !== null && typeof (s as { flushNow?: unknown }).flushNow === "function"
  );
}

/** Sujet d'une cérémonie d'enregistrement — l'utilisateur qui crée un passkey. */
export interface IWebAuthnUser {
  /**
   * Clé de propriétaire = `IUser.identifier` — range les credentials
   * (`findByUser`), cf `IWebAuthnCredentialStore`. N'est PAS le `userHandle`.
   */
  readonly id: string;
  /**
   * Source du `userHandle` WebAuthn : l'`IUser.id` (UUID) du compte. WebAuthn
   * L3 (§4, « User Handle ») l'exige opaque, d'au plus 64 octets, et « MUST NOT
   * contain personally identifying information » — l'identifiant de connexion,
   * souvent un email, est donc exclu. Omis (ou trop long), le handle est le
   * condensat SHA-256 de {@link IWebAuthnUser.id} : 32 octets, jamais l'identifiant
   * en clair. Le handle n'est jamais relu par le serveur — l'authentification
   * retrouve le compte par l'id du credential stocké.
   */
  readonly handle?: string;
  /** Nom de compte affiché par l'OS (email, identifiant…). */
  readonly name: string;
  /** Nom complet optionnel (UX de l'invite système). */
  readonly displayName?: string;
}

/** Taille maximale d'un `userHandle` (WebAuthn L3 §4, « User Handle »). */
const USER_HANDLE_MAX_BYTES = 64;

/**
 * Octets du `userHandle` d'une cérémonie d'enregistrement — opaques, bornés, sans
 * donnée personnelle (cf {@link IWebAuthnUser.handle}).
 *
 * @param user - sujet de la cérémonie.
 * @returns `handle` encodé s'il est fourni et tient en 64 octets, sinon le
 *   condensat SHA-256 de l'`id`.
 */
export function userHandleBytes(user: IWebAuthnUser): Uint8Array<ArrayBuffer> {
  if (user.handle !== undefined && user.handle.length > 0) {
    const bytes = Buffer.from(user.handle, "utf8");
    if (bytes.length <= USER_HANDLE_MAX_BYTES) return new Uint8Array(bytes);
  }
  return new Uint8Array(createHash("sha256").update(user.id, "utf8").digest());
}

/**
 * Vue minimale de la barrière d'hôtes du noyau HTTP (`HttpKernel`, résolu par
 * NOM au conteneur — security n'importe jamais `@nodefony/http` au runtime).
 * C'est LA politique `trustedHosts` : la recompiler ici la ferait diverger.
 */
interface IHostBarrier {
  isTrustedHostname(hostname: string): boolean;
}

/** Littéral d'adresse IP : IPv4 pointée, ou IPv6 (reconnue à son `:`). */
const IP_LITERAL = /^(\d{1,3}\.){3}\d{1,3}$|:/;

/**
 * Forme ASCII (punycode) d'un nom d'hôte, telle qu'un RP ID l'exige — ou `""`
 * si ce nom ne peut pas en être un : adresse IP (v4, ou v6 reconnue à son `:`),
 * que le navigateur refuse comme RP ID, ou domaine invalide.
 *
 * @param hostname - nom d'hôte sans port (config, `kernel.domain` ou requête).
 * @returns le domaine en ASCII minuscule, ou `""`.
 */
export function relyingPartyDomain(hostname: string): string {
  if (IP_LITERAL.test(hostname)) return "";
  return domainToASCII(hostname);
}

/** Résultat d'une authentification WebAuthn vérifiée. */
export interface IWebAuthnAssertionResult {
  /** Le credential résolu (état déjà mis à jour : compteur, sauvegarde, usage). */
  readonly credential: IWebAuthnCredential;
  /** Identifiant de l'utilisateur propriétaire du credential. */
  readonly userId: string;
}

/**
 * **WebAuthn / passkeys** (P6 J9) — orchestrateur des deux cérémonies FIDO2
 * (WebAuthn L3 §7.1 enregistrement, §7.2 authentification).
 *
 * MFA **phishing-resistant** : la clé privée ne quitte jamais l'authenticator
 * (Touch ID, Windows Hello, clé FIDO). Le serveur ne manipule QUE des clés
 * publiques + vérifie des signatures. La vérification cryptographique (parsing
 * CBOR/COSE, signatures ES256/RS256/EdDSA) est déléguée à `@simplewebauthn/server`
 * (lib auditée de l'écosystème), **importée paresseusement** au 1ᵉʳ usage (cold
 * path — l'enregistrement/login n'est pas le hot path par requête).
 *
 * Au boot (si `passkeys.enabled`) : résout le RP (rpID/rpName/origines depuis la
 * config, sinon le domaine de l'app) + le store de credentials pluggable
 * (`webAuthnCredentialStore` du container, sinon le builtin mémoire) et le pose
 * au container — une application peut donc fournir le sien avant le boot.
 *
 * Il n'existe **pas** d'authenticator passkey : `WebAuthnController`
 * (`@nodefony/framework`) mène les deux cérémonies via ce service, puis
 * `AuthFlow.establishSessionFor()` ouvre la session BFF ; les requêtes
 * suivantes sont ré-authentifiées par `SessionAuthenticator`.
 *
 * **Anti-rejeu** : le challenge serveur est porté HORS de ce service (en session
 * BFF par le controller) ; chaque `verify*` reçoit le `expectedChallenge` qu'il
 * a émis — un challenge n'est jamais réutilisable.
 */
class WebAuthnService extends Service {
  #config: ISecurityConfig | null = null;
  #lib: Lib | null = null;
  #store: IWebAuthnCredentialStore | null = null;
  #rpID = "localhost";
  #rpName = "Nodefony";
  /** Origines de la config, en ASCII (punycode) — résolues au boot. */
  #origins: readonly string[] = [];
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
      // Config invalide : le firewall logge CRITIC + fail-closed. On s'efface
      // (passkeys indisponibles → l'authenticator refuse, les endpoints 503).
      return;
    }
    if (!config.passkeys.enabled) {
      this.log("webauthn idle — passkeys désactivés en config", "DEBUG");
      return;
    }
    this.#config = config;
    const rawDomain =
      config.passkeys.rpId ??
      ((this.kernel as { domain?: string } | null)?.domain || "localhost");
    // rpId WebAuthn DOIT être un domaine enregistrable ou « localhost » — une
    // adresse IP (dev : 127.0.0.1 / 0.0.0.0, ou IPv6) est REFUSÉE par le
    // navigateur. On bascule alors sur « localhost » (l'unique host non-domaine
    // autorisé) → l'accès doit se faire via http(s)://localhost:<port>.
    // La lib (≥ 14.1) refuse un RP ID ou une origine non ASCII : le navigateur
    // les lui présente en punycode (`xn--…`), un domaine international doit
    // donc lui parler sous cette forme. Converti UNE fois ici, jamais par
    // cérémonie.
    const asciiDomain = relyingPartyDomain(rawDomain);
    if (asciiDomain === "" && !IP_LITERAL.test(rawDomain)) {
      this.log(
        `passkeys : domaine « ${rawDomain} » invalide comme RP ID — repli sur « localhost »`,
        "ERROR",
      );
    }
    this.#rpID = asciiDomain === "" ? "localhost" : asciiDomain;
    this.#origins = asciiOrigins(config.passkeys.origins, (bad) =>
      this.log(
        `passkeys.origins : « ${bad} » n'est pas une origine (scheme://hôte[:port]) — écartée`,
        "ERROR",
      ),
    );
    this.#rpName = config.passkeys.rpName ?? "Nodefony";

    // Store des credentials : adapter posé au container (ORM/Redis) en priorité,
    // sinon le driver configuré (`memory` | `file`) via le registre de fabriques.
    const existing = this.get<IWebAuthnCredentialStore>(
      "webAuthnCredentialStore",
    );
    let resolved: string;
    let reason: string;
    if (existing) {
      this.#store = existing;
      resolved = deriveStoreBackend(existing);
      reason = "adapter posé au container (infra database déclarée)";
    } else {
      // `auto` (défaut) = suivre l'infra database déclarée, borné aux backends
      // enregistrés ; repli memory ANNONCÉ. Valeur explicite respectée.
      let driver = config.passkeys.store;
      if (driver === AUTO_STORE) {
        const auto = resolveAutoStore(
          "durable",
          this.kernel?.infra ?? EMPTY_INFRA,
          listWebAuthnStores(),
          "memory",
          storeConnectivity(this.kernel),
        );
        driver = auto.store;
        reason = auto.reason;
        this.log(
          `passkeys.store "auto" → "${driver}" (${auto.reason})`,
          "INFO",
        );
      } else {
        ({ store: driver, reason } = resolveExplicitStore(
          driver,
          listWebAuthnStores(),
          storeConnectivity(this.kernel),
        ));
      }
      const factory = getWebAuthnStoreFactory(driver);
      if (!factory) {
        // Doctrine d'échec : store EXPLICITE introuvable = config erronée.
        // Prod → boot avorté ; dev → brique désactivée, ANNONCÉE.
        const msg =
          `webauthn store "${driver}" inconnu ` +
          `(enregistrés : ${listWebAuthnStores().join(", ") || "aucun"})`;
        if (this.kernel?.environment === "production") {
          throw new Error(`${msg} — passkeys indisponibles : boot avorté.`);
        }
        this.log(`${msg} — passkeys indisponibles`, "CRITIC");
        return;
      }
      // Prod-guard : credentials WebAuthn en mémoire = tous les passkeys
      // enregistrés perdus au redémarrage (utilisateurs verrouillés dehors).
      if (driver === "memory" && this.kernel?.environment === "production") {
        this.log(
          `passkeys.store "memory" en PRODUCTION — credentials WebAuthn volatils : tous ` +
            `les passkeys enregistrés sont perdus au redémarrage (utilisateurs verrouillés ` +
            `hors de leur compte). ` +
            durableStoreRemedy(storeConnectivity(this.kernel)),
          "WARNING",
        );
      }
      this.#store = factory({ container: this.container as Container, config });
      this.container?.set("webAuthnCredentialStore", this.#store);
      resolved = driver;
    }
    this.kernel?.registerStoreResolution({
      brick: "passkeys",
      nature: "durable",
      configured: config.passkeys.store,
      resolved,
      available: listWebAuthnStores(),
      reason,
      configPath: "security.passkeys.store",
      location: readStoreLocation(this.#store),
      connector: readStoreConnector(this.#store),
    });
    // Une attestation DEMANDÉE mais jamais CONFRONTÉE ne garantit rien : le
    // navigateur transmet le certificat du modèle, et nous ne le comparons ni aux
    // métadonnées FIDO (MDS) ni à des racines fabricant — l'AAGUID n'est même pas
    // conservé. Une app qui coche "direct" pour tenir un AAL3 régulé croit avoir
    // une garantie qu'elle n'a pas ; c'est exactement le silence que la config
    // doit rompre, et le boot est le seul endroit où le dire une fois.
    if (config.passkeys.attestation !== "none") {
      this.log(
        `passkeys.attestation "${config.passkeys.attestation}" — l'attestation est demandée au ` +
          `navigateur mais N'EST PAS VÉRIFIÉE : ni métadonnées FIDO (MDS), ni certificats racines ` +
          `fabricant, et l'AAGUID n'est pas conservé. Ce réglage ne tient donc pas un AAL3 régulé. ` +
          `Repasser à "none" si la garantie n'est pas requise.`,
        "WARNING",
      );
    }
    // Le login ne cible plus les credentials depuis un identifiant posté (ça
    // fuiterait l'enrôlement et les credentialId à un anonyme) : la cérémonie
    // anonyme est donc DÉCOUVRABLE. Un enrôlement en "discouraged" produit des
    // credentials que l'authenticator ne sait pas proposer tout seul — les
    // porteurs ne pourraient plus se connecter, et rien ne le dirait au moment
    // où ça compte. Le boot est le seul endroit pour rompre ce silence.
    if (config.passkeys.residentKey === "discouraged") {
      this.log(
        `passkeys.residentKey "discouraged" — les credentials enrôlés ne sont pas découvrables, ` +
          `or le login par passkey est usernameless (aucun ciblage depuis la requête, anti-énumération). ` +
          `Ces porteurs ne pourront pas se connecter : repasser à "preferred" ou "required".`,
        "WARNING",
      );
    }
    this.#ready = true;
    this.log(
      `webauthn ready — rpID "${this.#rpID}", store "${config.passkeys.store}"`,
      "DEBUG",
    );
  }

  /**
   * Arrêt propre : écrit immédiatement le store sur disque s'il est persistant
   * (driver `file`) → aucune écriture en attente de flush n'est perdue au
   * redémarrage. No-op pour un store mémoire ou un adapter sans `flushNow`.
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

  /** `true` si les cérémonies sont opérationnelles (passkeys activés, boot OK). */
  isEnabled(): boolean {
    return this.#ready;
  }

  // ── Enregistrement (WebAuthn §7.1) ───────────────────────────────────────────

  /**
   * Prépare les options de `navigator.credentials.create()` — le défi à signer +
   * les contraintes (RP, type d'attestation, sélection d'authenticator). Le
   * challenge renvoyé doit être stocké côté serveur (session) par l'appelant.
   *
   * `excludeCredentials` liste les passkeys déjà enregistrés du même utilisateur
   * pour empêcher un double enregistrement sur le même authenticator (§7.1).
   *
   * @param host - nom d'hôte de la requête (`Context.domain`) : fixe le RP ID
   *   (cf {@link WebAuthnService.relyingPartyIdFor}). Omis = RP ID du boot.
   * @throws WebAuthnError (421) — hôte étranger au domaine de base et hors `trustedHosts`.
   */
  async generateRegistrationOptions(
    user: IWebAuthnUser,
    host?: string,
  ): Promise<PublicKeyCredentialCreationOptionsJSON> {
    const { store, config } = this.#ensureReady();
    const rpID = this.relyingPartyIdFor(host);
    const lib = await this.#ensureLib();
    const pk = config.passkeys;
    const existing = await store.findByUser(user.id);
    return lib.generateRegistrationOptions({
      rpName: this.#rpName,
      rpID,
      userName: user.name,
      userID: userHandleBytes(user),
      userDisplayName: user.displayName ?? user.name,
      attestationType: pk.attestation,
      timeout: pk.timeoutMs,
      excludeCredentials: existing.map((c) => ({
        id: c.id,
        transports: [...c.transports],
      })),
      authenticatorSelection: {
        residentKey: pk.residentKey,
        userVerification: pk.userVerification,
        // 'platform' (défaut) = Touch ID/Windows Hello uniquement (zéro QR) ;
        // 'any' = laisse le navigateur proposer (téléphone via QR inclus).
        ...(pk.authenticatorAttachment !== "any"
          ? { authenticatorAttachment: pk.authenticatorAttachment }
          : {}),
      },
    });
  }

  /**
   * Vérifie la réponse d'enregistrement (challenge, origine, rpIdHash, flags,
   * format d'attestation) et **persiste** le nouveau credential.
   *
   * @param expectedChallenge - le challenge émis par {@link generateRegistrationOptions} (session).
   * @param userId - propriétaire du credential (utilisateur authentifié/en création).
   * @param requestOrigin - origine HTTP de la requête (validée si aucune origine n'est configurée).
   * @param host - nom d'hôte de la requête : même RP ID que l'émission des options.
   * @throws AuthenticationError (401) — vérification échouée.
   * @throws WebAuthnError (409) — plafond `passkeys.maxPerUser` atteint.
   * @throws WebAuthnError (421) — hôte étranger au domaine de base et hors `trustedHosts`.
   */
  async verifyRegistration(
    response: RegistrationResponseJSON,
    expectedChallenge: string,
    userId: string,
    requestOrigin?: string,
    host?: string,
  ): Promise<IWebAuthnCredential> {
    const { store, config } = this.#ensureReady();
    const rpID = this.relyingPartyIdFor(host);
    const lib = await this.#ensureLib();
    const pk = config.passkeys;
    let verification: Awaited<
      ReturnType<typeof lib.verifyRegistrationResponse>
    >;
    try {
      verification = await lib.verifyRegistrationResponse({
        response,
        expectedChallenge,
        expectedOrigin: this.#expectedOrigin(rpID, requestOrigin),
        expectedRPID: rpID,
        requireUserVerification: pk.userVerification === "required",
      });
    } catch {
      // Challenge/origine/rpId/signature/flags invalides → message uniforme.
      throw new AuthenticationError("WebAuthn registration failed");
    }
    if (!verification.verified) {
      throw new AuthenticationError("WebAuthn registration failed");
    }
    // Plafond APRÈS vérification cryptographique, AVANT le `save` : c'est le
    // `save` qu'il faut garder, pas la génération d'options (un client peut
    // poster directement `register/verify` sans passer par `register/options`).
    const enrolled = await store.countByUser(userId);
    if (enrolled >= pk.maxPerUser) {
      throw new WebAuthnError(`passkey limit reached (${pk.maxPerUser})`, 409);
    }
    const info = verification.registrationInfo;
    const credential: IWebAuthnCredential = {
      id: info.credential.id,
      userId,
      publicKey: Buffer.from(info.credential.publicKey).toString("base64url"),
      signCount: info.credential.counter,
      transports: info.credential.transports ?? [],
      // BE flag (eligible) ≈ credential multi-appareils ; BS flag = sauvegardé.
      backupEligible: info.credentialDeviceType === "multiDevice",
      backupState: info.credentialBackedUp,
      uvInitialized: info.userVerified,
      createdAt: Date.now(),
      lastUsedAt: null,
    };
    await store.save(credential);
    return credential;
  }

  // ── Authentification (WebAuthn §7.2) ─────────────────────────────────────────

  /**
   * Prépare les options de `navigator.credentials.get()`. Sans `userId`
   * (usernameless) : `allowCredentials` est omis → l'authenticator propose ses
   * passkeys découvrables (UX cible). Avec `userId` : ciblage des credentials
   * connus de cet utilisateur.
   *
   * @param userId - identité **déjà prouvée** (session en cours) et jamais un
   *   identifiant reçu d'un appelant non authentifié : `allowCredentials`
   *   révélerait alors qu'un compte porte une passkey et **lesquelles**, or un
   *   `credentialId` est corrélable entre sites (W3C WebAuthn L3, « Privacy leak
   *   via credential IDs »). Le controller BFF applique cette règle —
   *   `WebAuthnController.loginOptions()` ne cible que depuis la session.
   * @param host - nom d'hôte de la requête (`Context.domain`) : fixe le RP ID.
   * @throws WebAuthnError (421) — hôte étranger au domaine de base et hors `trustedHosts`.
   */
  async generateAuthenticationOptions(
    userId?: string,
    host?: string,
  ): Promise<PublicKeyCredentialRequestOptionsJSON> {
    const { store, config } = this.#ensureReady();
    const rpID = this.relyingPartyIdFor(host);
    const lib = await this.#ensureLib();
    const pk = config.passkeys;
    let allowCredentials: { id: string; transports?: string[] }[] | undefined;
    if (userId) {
      const creds = await store.findByUser(userId);
      allowCredentials = creds.map((c) => ({
        id: c.id,
        transports: [...c.transports],
      }));
    }
    return lib.generateAuthenticationOptions({
      rpID,
      ...(allowCredentials !== undefined && { allowCredentials }),
      userVerification: pk.userVerification,
      timeout: pk.timeoutMs,
    });
  }

  /**
   * Vérifie une assertion (signature sur `authData ‖ SHA-256(clientDataJSON)`
   * avec la clé publique stockée, §7.2) + applique l'état (compteur anti-clone,
   * sauvegarde, usage). Résout l'utilisateur propriétaire via le credentialId.
   *
   * @param expectedChallenge - le challenge émis par {@link generateAuthenticationOptions} (session).
   * @param host - nom d'hôte de la requête : même RP ID que l'émission des options.
   * @throws AuthenticationError (401) — credential inconnu ou vérification échouée.
   * @throws WebAuthnError (421) — hôte étranger au domaine de base et hors `trustedHosts`.
   */
  async verifyAuthentication(
    response: AuthenticationResponseJSON,
    expectedChallenge: string,
    requestOrigin?: string,
    host?: string,
  ): Promise<IWebAuthnAssertionResult> {
    const { store, config } = this.#ensureReady();
    const rpID = this.relyingPartyIdFor(host);
    const lib = await this.#ensureLib();
    const pk = config.passkeys;
    const stored = await store.findById(response.id);
    if (!stored) {
      throw new AuthenticationError("WebAuthn authentication failed");
    }
    let verification: Awaited<
      ReturnType<typeof lib.verifyAuthenticationResponse>
    >;
    try {
      verification = await lib.verifyAuthenticationResponse({
        response,
        expectedChallenge,
        expectedOrigin: this.#expectedOrigin(rpID, requestOrigin),
        expectedRPID: rpID,
        credential: {
          id: stored.id,
          publicKey: new Uint8Array(Buffer.from(stored.publicKey, "base64url")),
          counter: stored.signCount,
          transports: [...stored.transports],
        },
        requireUserVerification: pk.userVerification === "required",
      });
    } catch {
      throw new AuthenticationError("WebAuthn authentication failed");
    }
    if (!verification.verified) {
      throw new AuthenticationError("WebAuthn authentication failed");
    }
    const info = verification.authenticationInfo;
    await store.update(stored.id, {
      signCount: info.newCounter,
      backupState: info.credentialBackedUp,
      uvInitialized: stored.uvInitialized || info.userVerified,
      lastUsedAt: Date.now(),
    });
    return { credential: stored, userId: stored.userId };
  }

  /** Liste les credentials d'un utilisateur (UX « mes appareils »). */
  listUserCredentials(userId: string): Promise<IWebAuthnCredential[]> {
    return this.#ensureReady().store.findByUser(userId);
  }

  /**
   * Page de passkeys pour le data plane admin (vue TRANSVERSE : « quels appareils
   * portent des passkeys sur toute la plateforme »).
   *
   * ≠ {@link listUserCredentials}, qui sert la fiche d'UN utilisateur et le chemin
   * chaud du login. Ici on ne matérialise jamais plus d'une page, et la projection
   * du store exclut la clé publique.
   */
  listCredentialsPage(
    query: IWebAuthnListQuery,
  ): Promise<IPage<IWebAuthnCredentialSummary>> {
    return this.#ensureReady().store.listPage(query);
  }

  /**
   * Nombre de passkeys correspondant aux filtres, ou `-1` si le backend ne sait
   * pas compter à coût raisonnable (Redis).
   */
  countCredentials(query: IWebAuthnListQuery): Promise<number> {
    return this.#ensureReady().store.countCredentials(query);
  }

  /** Révoque un credential (retrait d'un appareil). */
  removeCredential(credentialId: string): Promise<void> {
    return this.#ensureReady().store.delete(credentialId);
  }

  /**
   * Supprime un credential **du propriétaire** (self-service, anti-IDOR) : la
   * suppression n'aboutit que si le credential appartient bien à `userId`, sinon
   * `false` — 404 indiscernable côté client (on ne révèle pas l'existence d'un
   * credential d'autrui).
   */
  async removeUserCredential(
    userId: string,
    credentialId: string,
  ): Promise<boolean> {
    const { store } = this.#ensureReady();
    const cred = await store.findById(credentialId);
    if (!cred || cred.userId !== userId) {
      return false;
    }
    await store.delete(credentialId);
    return true;
  }

  /**
   * RP ID d'une cérémonie servie sous l'hôte `host` — dérivé de l'hôte, mais
   * seulement d'un hôte que la barrière `trustedHosts` accepte.
   *
   * - pas d'hôte, une adresse IP, ou un hôte ÉGAL au domaine de base
   *   (`passkeys.rpId`, sinon `kernel.domain`) ou SOUS lui → le RP ID du boot,
   *   inchangé : WebAuthn L3 (§5.1.3) l'admet pour toute origine dont il est un
   *   suffixe de domaine enregistrable, et les passkeys déjà enrôlées y restent
   *   valables ;
   * - un autre hôte → lui-même en ASCII, s'il franchit
   *   `HttpKernel.isTrustedHostname`. Un en-tête `Host` est écrit par le client :
   *   sans cette barrière, n'importe qui obtiendrait un défi pour le domaine de
   *   son choix. La barrière est interrogée même si `domainCheck` est coupé
   *   (son défaut) — c'est alors le seul endroit où l'hôte est jugé.
   *
   * Chemin froid (une cérémonie, jamais une requête courante) : aucun cache —
   * sous `trustedHosts: true` il ne serait pas borné.
   *
   * @param host - nom d'hôte de la requête, sans port (`Context.domain`).
   * @returns le RP ID à présenter au navigateur et à exiger de l'assertion.
   * @throws WebAuthnError (421) — hôte étranger hors `trustedHosts`, ou barrière
   *   introuvable (fail-closed) : aucun RP ID ne lui est attribué.
   */
  relyingPartyIdFor(host?: string): string {
    const base = this.#rpID;
    if (host === undefined || host === "") return base;
    const ascii = relyingPartyDomain(host);
    if (ascii === "" || ascii === base || ascii.endsWith(`.${base}`)) {
      return base;
    }
    const barrier = this.get<IHostBarrier>("HttpKernel");
    if (
      typeof barrier?.isTrustedHostname !== "function" ||
      !barrier.isTrustedHostname(host)
    ) {
      throw new WebAuthnError(
        `passkeys : hôte « ${host} » hors trustedHosts — aucun RP ID`,
        421,
      );
    }
    return ascii;
  }

  // ── Internes ─────────────────────────────────────────────────────────────────

  /**
   * Origine(s) attendue(s) (anti-phishing, §7.1/§7.2). Liste blanche de config en
   * priorité (prod). À défaut : l'origine de la requête est acceptée **seulement
   * si son hostname == rpID** (dev : `localhost:port` quel que soit le port, sans
   * jamais ouvrir à un domaine tiers). Dernier recours : `https://{rpID}`.
   *
   * @param rpID - RP ID de la cérémonie ({@link WebAuthnService.relyingPartyIdFor}).
   * @param requestOrigin - origine HTTP de la requête, si connue.
   */
  #expectedOrigin(rpID: string, requestOrigin?: string): string | string[] {
    if (this.#origins.length > 0) {
      return [...this.#origins];
    }
    if (requestOrigin) {
      try {
        if (new URL(requestOrigin).hostname === rpID) {
          return requestOrigin;
        }
      } catch {
        /* origine malformée → ignorée */
      }
    }
    return `https://${rpID}`;
  }

  async #ensureLib(): Promise<Lib> {
    return (this.#lib ??= await import("@simplewebauthn/server"));
  }

  /**
   * Garde d'initialisation : lève si le service n'est pas prêt, sinon rend le
   * store et la config typés non nuls (ni l'un ni l'autre ne sont réassignés
   * après le boot — les capturer ici équivaut à les relire plus tard).
   */
  #ensureReady(): { store: IWebAuthnCredentialStore; config: ISecurityConfig } {
    if (!this.#ready || !this.#store || !this.#config) {
      throw new Error(
        "WebAuthnService: non initialisé (passkeys désactivés ou boot échoué)",
      );
    }
    return { store: this.#store, config: this.#config };
  }
}

export default WebAuthnService;
export { WebAuthnService };

/**
 * Origines WebAuthn rendues en ASCII (punycode), forme sous laquelle le
 * navigateur les présente — `https://café.example` → `https://xn--caf-dma.example`.
 *
 * Une entrée qui n'est pas une origine (`scheme://hôte[:port]`) est écartée et
 * signalée : la garder ferait échouer CHAQUE cérémonie, sans que personne ne
 * sache pourquoi.
 *
 * @param origins - origines telles qu'écrites dans la config.
 * @param onInvalid - appelé pour chaque entrée écartée.
 * @returns les origines valides, sérialisées en ASCII, dans l'ordre reçu.
 */
export function asciiOrigins(
  origins: readonly string[],
  onInvalid: (origin: string) => void,
): string[] {
  const out: string[] = [];
  for (const origin of origins) {
    let ascii: string | null;
    try {
      const serialized = new URL(origin).origin;
      ascii = serialized === "null" ? null : serialized;
    } catch {
      ascii = null;
    }
    if (ascii === null) {
      onInvalid(origin);
    } else {
      out.push(ascii);
    }
  }
  return out;
}
