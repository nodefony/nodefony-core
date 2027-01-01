import {
  Service,
  Module,
  Container,
  GcScheduler,
  RequestContext,
  AUTO_STORE,
  EMPTY_INFRA,
  resolveAutoStore,
  resolveExplicitStore,
  storeConnectivity,
  durableStoreRemedy,
  readStoreLocation,
  readStoreConnector,
  type IPage,
} from "nodefony";
import { randomBytes } from "node:crypto";
import {
  defineSecurityConfig,
  type ISecurityConfig,
  type ISecurityConfigInput,
} from "../config/defineModuleConfig";
import {
  getAuditStoreFactory,
  listAuditStores,
} from "../src/audit/auditStoreRegistry";
import { AuditRefusalAggregator } from "../src/audit/AuditRefusalAggregator";
import { readAuditContext } from "../src/audit/readAuditContext";
import type { IAuditEvent, IAuditEventDraft } from "../contracts/IAuditEvent";
import type {
  IAuditListQuery,
  IAuditSink,
  IAuditStore,
} from "../contracts/IAuditStore";

const serviceName = "auditService";
const GC_INTERVAL_MS = 3_600_000; // 1 h

/**
 * Complète la provenance (IP, agent, id de requête, drapeaux) d'un événement émis
 * pendant une requête par un émetteur qui ne la connaît pas : mutations
 * d'administration, services. Ce que l'émetteur a fourni n'est jamais écrasé ;
 * hors requête, le brouillon repart tel quel, sans allocation.
 */
function withProvenance(draft: IAuditEventDraft): IAuditEventDraft {
  if (draft.ip !== undefined && draft.requestId !== undefined) return draft;
  const context = RequestContext.get()?.context;
  if (context === undefined || context === null) return draft;
  const origin = readAuditContext(context);
  return {
    ...draft,
    ip: draft.ip ?? origin.ip,
    userAgent: draft.userAgent ?? origin.userAgent,
    requestId: draft.requestId ?? origin.requestId,
    flags: draft.flags ?? origin.flags,
  };
}

/**
 * Journal d'audit de sécurité (P6.14) — collecte les **événements** de sécurité
 * (login, refus d'accès, jeton émis/révoqué, défense CSRF/CORS, verrou WS) émis
 * EXPLICITEMENT par le firewall, les authenticators et les controllers. Distinct
 * du log de trafic (`JsonAuditLogger`, P3.1, 1 PDU/requête) : ici on trace les
 * **transitions d'état** de sécurité, jamais le hot-path par requête.
 *
 * Propriétaire du {@link IAuditStore} (référence mémoire append-only) : le pose au
 * container (`auditStore`, consommé par le data plane P6.15) et arme le `gc` de
 * rétention (timer `unref`). Implémente {@link IAuditSink} — `record` est
 * **fire-and-forget** (jamais bloquant) et **no-op à coût nul** si désactivé.
 *
 * Slot : store **pluggable** (ORM/Loki, multi-pod) = lot futur, comme
 * `tokenStoreRegistry`. Le socle n'embarque que la référence mémoire.
 */
class AuditService extends Service implements IAuditSink {
  #store: IAuditStore | null = null;
  #enabled = false;
  /** Abonnés au flux live — `null` tant qu'aucun (lazy, règle hooks). */
  #listeners: Array<(event: IAuditEvent) => void> | null = null;
  /** Préfixe d'id unique au process (1 seul `randomBytes` au boot) + compteur. */
  #idPrefix = "";
  #seq = 0;
  #gc: GcScheduler | null = null;
  /** Agrégation des refus — `null` si désactivée par la config. */
  #aggregator: AuditRefusalAggregator | null = null;
  /** Balayage des fenêtres échues — armé au premier refus suivi, coupé à vide. */
  #sweep: NodeJS.Timeout | null = null;
  #windowMs = 0;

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
      // (l'audit restera inactif — `record` no-op).
      return;
    }
    if (!config.audit.enabled) {
      this.log("audit service idle — désactivé par la config", "DEBUG");
      return;
    }
    // Store pluggable résolu par NOM (`audit.store`) via le registre — le socle
    // n'embarque que le builtin `memory` ; drizzle/mongoose/redis s'enregistrent
    // depuis leur module (multi-pod, rétention longue). Convention-frère
    // `tokenStore.store` → `getTokenStoreFactory`.
    // `auto` (défaut) = suivre l'infra database déclarée, borné aux backends
    // enregistrés ; repli memory ANNONCÉ. Valeur explicite respectée.
    let storeName = config.audit.store;
    let reason: string;
    if (storeName === AUTO_STORE) {
      const auto = resolveAutoStore(
        "durable",
        this.kernel?.infra ?? EMPTY_INFRA,
        listAuditStores(),
        "memory",
        storeConnectivity(this.kernel),
      );
      storeName = auto.store;
      reason = auto.reason;
      this.log(`audit.store "auto" → "${storeName}" (${auto.reason})`, "INFO");
    } else {
      ({ store: storeName, reason } = resolveExplicitStore(
        storeName,
        listAuditStores(),
        storeConnectivity(this.kernel),
      ));
    }
    const factory = getAuditStoreFactory(storeName);
    if (!factory) {
      // Doctrine d'échec : store EXPLICITE introuvable = config erronée.
      // Prod → boot avorté ; dev → brique désactivée, ANNONCÉE.
      const msg =
        `audit store "${storeName}" inconnu ` +
        `(enregistrés : ${listAuditStores().join(", ") || "aucun"})`;
      if (this.kernel?.environment === "production") {
        throw new Error(
          `${msg} — journal de sécurité non collecté : boot avorté.`,
        );
      }
      this.log(
        `${msg} — audit désactivé (journal de sécurité non collecté)`,
        "CRITIC",
      );
      return;
    }
    // Prod-guard : journal de conformité en mémoire = volatil, per-pod, borné
    // RAM — rétention réglementaire impossible.
    if (storeName === "memory" && this.kernel?.environment === "production") {
      this.log(
        `audit.store "memory" en PRODUCTION — journal de sécurité volatil et per-pod : ` +
          `perdu au redémarrage, invisible des autres pods, rétention de conformité ` +
          `impossible. ` +
          durableStoreRemedy(storeConnectivity(this.kernel)),
        "WARNING",
      );
    }
    this.#enabled = true;
    this.#idPrefix = randomBytes(4).toString("hex");
    this.#store = factory({
      container: this.container as Container,
      config,
    });
    // Partage par NOM (data plane P6.15, bridge WS Lot 4) — convention-frère
    // `tokenStore`/`passwordEncoder`.
    this.container?.set("auditStore", this.#store);
    this.kernel?.registerStoreResolution({
      brick: "audit",
      nature: "durable",
      configured: config.audit.store,
      resolved: storeName,
      available: listAuditStores(),
      reason,
      configPath: "security.audit.store",
      location: readStoreLocation(this.#store),
      connector: readStoreConnector(this.#store),
    });
    // GcScheduler unifié du core — gagne le jitter (anti thundering-herd cluster),
    // l'anti-empilement et la capture d'erreur (l'ancien `.then()` nu laissait un
    // rejet de gc() filer en unhandledRejection).
    this.#gc = new GcScheduler({
      intervalS: GC_INTERVAL_MS / 1000,
      jitter: true,
      run: async () => {
        const purged = await this.#store?.gc();
        if (purged && purged > 0) {
          this.log(`audit gc — ${purged} événement(s) purgé(s)`, "DEBUG");
        }
      },
      onError: (e) => this.log(e, "WARNING"),
    });
    this.#gc.start();
    const aggregate = config.audit.aggregate;
    if (aggregate.enabled) {
      this.#windowMs = aggregate.windowMs;
      this.#aggregator = new AuditRefusalAggregator(aggregate, (draft) =>
        this.#write(draft, Date.now()),
      );
    }
    this.log(
      `audit service ready — store "${config.audit.store}", rétention ${config.audit.retentionDays}j`,
      "DEBUG",
    );
  }

  #shutdown(): void {
    // Les refus comptés mais pas encore résumés partent AVANT que le store
    // ne soit lâché : un arrêt ne doit pas effacer la trace d'un flot.
    this.#stopSweep();
    this.#aggregator?.flush();
    this.#aggregator = null;
    this.#gc?.stop();
    this.#gc = null;
    this.#listeners = null;
    this.#store = null;
    this.#enabled = false;
  }

  // ── IAuditSink ───────────────────────────────────────────────────────────────

  record(event: IAuditEventDraft): void {
    // Coût NUL si désactivé : aucune allocation, aucun appel système d'horloge.
    if (!this.#enabled || this.#store === null) {
      return;
    }
    const draft = withProvenance(event);
    const now = Date.now();
    // Refus d'une source déjà bavarde : compté dans la synthèse de sa fenêtre,
    // ni écrit ni diffusé. Les succès ne passent jamais par l'agrégateur.
    if (draft.outcome !== "success" && this.#aggregator !== null) {
      const written = this.#aggregator.admit(draft, now);
      if (this.#sweep === null) this.#startSweep();
      if (!written) return;
    }
    this.#write(draft, now);
  }

  /** Persiste (fire-and-forget) et diffuse un événement horodaté `ts`. */
  #write(draft: IAuditEventDraft, ts: number): void {
    if (this.#store === null) return;
    const event: IAuditEvent = {
      ...draft,
      id: `${this.#idPrefix}-${(this.#seq++).toString(36)}`,
      ts,
    };
    // Persistance best-effort : l'audit ne bloque ni ne fait échouer le flux
    // métier (store en panne → log ERROR, pas un login KO).
    this.#store
      .append(event)
      .catch((error: unknown) => this.log(error, "ERROR"));
    // Notifie le live (bridge WS) seulement s'il y a des abonnés.
    if (this.#listeners !== null) {
      for (const listener of this.#listeners) {
        try {
          listener(event);
        } catch (error) {
          this.log(error, "ERROR");
        }
      }
    }
  }

  /** Arme le balayage des fenêtres échues (une fois par fenêtre, `unref`). */
  #startSweep(): void {
    this.#sweep = setInterval(() => {
      const aggregator = this.#aggregator;
      if (aggregator === null) return this.#stopSweep();
      aggregator.sweep(Date.now());
      if (aggregator.size === 0) this.#stopSweep();
    }, this.#windowMs);
    this.#sweep.unref();
  }

  #stopSweep(): void {
    if (this.#sweep === null) return;
    clearInterval(this.#sweep);
    this.#sweep = null;
  }

  subscribe(listener: (event: IAuditEvent) => void): () => void {
    this.#listeners ??= [];
    this.#listeners.push(listener);
    let active = true;
    return () => {
      if (!active || this.#listeners === null) {
        return;
      }
      active = false;
      const idx = this.#listeners.indexOf(listener);
      if (idx >= 0) {
        this.#listeners.splice(idx, 1);
      }
      if (this.#listeners.length === 0) {
        this.#listeners = null; // re-null (règle hooks : pas de structure vide qui traîne)
      }
    };
  }

  // ── Lecture (data plane P6.15) ───────────────────────────────────────────────

  /** Lit une page du journal (délègue au store) ; vide si l'audit est inactif. */
  listPage(query: IAuditListQuery): Promise<IPage<IAuditEvent>> {
    if (this.#store === null) {
      return Promise.resolve({
        items: [],
        limit: query.limit,
        hasNext: false,
        nextCursor: null,
        total: 0,
      });
    }
    return this.#store.listPage(query);
  }

  /** `true` si l'audit est actif (config `audit.enabled`). */
  isEnabled(): boolean {
    return this.#enabled;
  }
}

export default AuditService;
