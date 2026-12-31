import {
  Service,
  Module,
  Container,
  RequestContext,
  Severity,
  Msgid,
  Message,
  Pdu,
  logColor,
  ROLES_WITHIN,
  CSP_REPORT_GROUP,
  CSP_REPORT_PATH,
  SESSION_AUTH_CHALLENGE,
} from "nodefony";
import type { IProtectedResourceInput } from "nodefony";
import type { ContextType, ISecurityTrace } from "@nodefony/http";
import { rpcCorsLists } from "@nodefony/http";
import { encoderFromConfig } from "@nodefony/user";
import type { IUserProvider } from "@nodefony/user";

import { SecuredArea } from "../src/SecuredArea";
import { entryPointLocation } from "../src/entryPoint";
import { LoginThrottler } from "../src/throttle/LoginThrottler";
import {
  CredentialTransportPolicy,
  shouldEnforceCredentialTransport,
} from "../src/transport/CredentialTransportPolicy";
import { RoleHierarchyWalker } from "../src/RoleHierarchyWalker";
import { rolesWithin } from "../src/rolesWithin";
import { randomBytes } from "node:crypto";
import {
  assertCspFragment,
  findInertScriptSources,
  findOverbroadSources,
  mergeCspFragments,
  parseCsp,
  reportUrlProblem,
  withFrameAncestors,
  withoutOverbroadSources,
  withViolationReports,
  type CspFragment,
} from "../src/csp";
import { CspReportCollector } from "../src/cspReports";
import { CsrfTokenManager } from "../src/csrfToken";
import { Csrf } from "./csrf";
import { Cors } from "./cors";
import {
  responseKindOf,
  purgeNonceForDocument,
  SecurityHeaders,
  type ICspParts,
} from "./securityHeaders";
import { AuthenticationError } from "../errors/AuthenticationError";
import { StaleSessionError } from "../errors/StaleSessionError";
import { ThrottledError } from "../errors/ThrottledError";
import { UnverifiableTokenError } from "../errors/UnverifiableTokenError";
import { InsecureTransportError } from "../errors/InsecureTransportError";
import { CsrfError } from "../errors/CsrfError";
import {
  defineSecurityConfig,
  type ISecurityConfig,
} from "../config/defineModuleConfig";
import {
  getAuthenticatorFactory,
  listAuthenticatorFactories,
} from "../src/authenticator/authenticatorRegistry";
import { FirewallRealtimeAuthenticator } from "../src/authenticator/FirewallRealtimeAuthenticator";
import type { IRealtimeRevocationStore } from "../src/authenticator/FirewallRealtimeAuthenticator";
import {
  buildFrameAuthorizer,
  DEFAULT_SYSTEM_RULES,
  buildSystemRules,
  type ISystemChannelRule,
} from "../src/realtime/frameAuthorizer";
import { recordAudit } from "../src/audit/recordAudit";
import { readAuditContext } from "../src/audit/readAuditContext";
import {
  createAuditBridge,
  SECURITY_AUDIT_CHANNEL,
  type IAuditEventSource,
} from "../src/audit/auditBridge";
import type {
  IRealtimeService,
  IRealtimeAuthenticatorMatcher,
} from "../src/realtime/realtimeContracts";
import type { IFirewall } from "../contracts/IFirewall";
import type { IAuthenticator } from "../contracts/IAuthenticator";
import type { IToken } from "../contracts/IToken";
import type { ISecuredArea } from "../contracts/ISecuredArea";
import { findZonesOpenToSignup } from "../src/openToSignup";
import type {
  IFirewallDescription,
  IFirewallDefensesDescription,
  IFirewallZoneDescription,
  IFirewallAuthenticatorDescription,
  IRoleHierarchyDescription,
  IProviderRoleMappingDescription,
} from "../contracts/IFirewallDescription";
import {
  compileProviderRoleMapping,
  isPlatformRole,
} from "../src/oauth/providerRoles";

const serviceName = "firewall";

/**
 * Réponse partagée de {@link Firewall.publishedProtectedResources} quand il n'y
 * a rien à publier — le cas de l'immense majorité des applications. Gelée et
 * réutilisée : allouer un tableau vide pour dire « rien » est exactement le
 * genre de dépense que la règle de lazy-allocation proscrit.
 */
const EMPTY_PROTECTED_RESOURCES: readonly IProtectedResourceInput[] =
  Object.freeze([]);

// Surface minimale d'une réponse capable de porter un en-tête (HTTP/HTTP2 —
// une réponse WS ne l'a pas : capability check, jamais de cast aveugle).
/**
 * `Cache-Control` par défaut d'une réponse dont la CSP porte un nonce : jamais
 * gardée par un cache partagé (le nonce y serait servi à plusieurs visiteurs),
 * toujours redemandée avant réutilisation (ADR-0024 §C2).
 */
export const NONCED_DOCUMENT_CACHE_CONTROL = "private, no-cache";

interface IHeaderCapableResponse {
  setHeader?: (name: string, value: string | readonly string[]) => unknown;
  /**
   * Pose une valeur validée au démarrage, sans la revalider, et seulement si la
   * réponse n'en porte pas déjà une — l'application garde la main (`HttpResponse`).
   */
  setDefaultHeader?: (name: string, value: string) => unknown;
}

/**
 * Ce que `@nodefony/http` déclare émettre comme en-têtes de sécurité transport.
 *
 * Décrit ici plutôt qu'importé : `@nodefony/security` ne dépend pas de
 * `@nodefony/http` au runtime (résolution par le container). `null` = en-tête
 * non émis.
 */
/** Préfixe de `headers.corpByPath` et la table d'en-têtes qu'il sert. */
interface ICorpOverride {
  readonly prefix: string;
  readonly headers: SecurityHeaders;
}

/**
 * Chemin d'une requête, sans la reconstruire : `request.pathname` (forme
 * normalisée WHATWG — découpe canonique ou URL parsée) en premier, car lire
 * `req.url` sur le getter paresseux HTTP construirait l'URL à CHAQUE requête.
 * WebSocket (URL posée sur la requête, pas de pathname) → `url`.
 *
 * @param req - requête du contexte, absente sur un contexte incomplet.
 * @returns le chemin, ou `null` si la requête n'en porte pas.
 */
function pathnameOf(
  req: { pathname?: unknown; url?: unknown } | null | undefined,
): string | null {
  if (!req) return null;
  const rp = req.pathname;
  if (typeof rp === "string") return rp;
  const url = req.url;
  if (typeof url === "string") return url || null;
  return url instanceof URL ? url.pathname : null;
}

interface ITransportSecurityHeaders {
  strictTransportSecurity: string | null;
  frameOptions: string | null;
  contentTypeOptions: string | null;
}

// En-têtes d'une requête indexés par nom lowercase (IncomingHttpHeaders) — un
// en-tête répété est exposé en tableau ; pour les en-têtes mono-valeur CSRF
// (Sec-Fetch-Site/Origin/Referer/Host) on retient la 1ʳᵉ occurrence.
type RequestHeaders = Record<string, string | string[] | undefined>;
function headerValue(
  headers: RequestHeaders | undefined,
  name: string,
): string | undefined {
  const v = headers?.[name];
  return Array.isArray(v) ? v[0] : v;
}

/**
 * Valeur d'un cookie de la requête, lue sur le contexte : l'en-tête `Cookie`
 * n'a qu'UN lecteur, `cookiesParser` (`@nodefony/http`), qui tourne à la
 * construction du contexte — donc avant toute étape du pare-feu. Une seconde
 * lecture ici divergeait (décodage, doublons) et levait sur un `%` isolé.
 */
function requestCookie(context: ContextType, name: string): string | undefined {
  const value: unknown = context.cookies[name]?.value;
  return typeof value === "string" ? value : undefined;
}

/**
 * Orchestrateur de sécurité Nodefony — refonte 2026 (P6).
 *
 * `isSecure()` (hot-path, court-circuit si aucune zone) ne fait QUE matcher la
 * zone et poser `context.security`. `handleSecurity()` (lazy, seulement sur une
 * zone protégée) exécute la chaîne d'authentication selon le `mode` de la zone
 * (`first` : le premier qui reconnaît la requête authentifie ; `all` : tous
 * doivent passer, le dernier porte l'identité) → propage l'utilisateur dans
 * l'ALS → applique le **Zero Trust** (zone protégée sans preuve acceptée → 401,
 * sauf anonymat explicite via l'authenticator `anonymous`).
 *
 * **Fail-closed** : config invalide au boot (Zod, nom d'authenticator inconnu)
 * → le firewall capture TOUT le trafic et répond 401 (jamais une app servie
 * sans sa sécurité). Erreur interne pendant l'authentification (source
 * d'identité down, câblage manquant) → log ERROR serveur + 401 générique
 * (aucun détail ne fuite au client).
 *
 * Conformité : tout 401 porte un challenge `WWW-Authenticate` (RFC 9110
 * §15.5.2) — celui du premier authenticator de la zone qui en déclare un, sinon
 * le défi de repli {@link SESSION_AUTH_CHALLENGE}.
 *
 * CORS, CSRF et autorisation par décorateurs viennent se brancher en S4/S5.
 * Toutes les structures sont **lazy** (perf : une app sans zone = zéro alloc).
 */
class Firewall extends Service implements IFirewall {
  // Zones triées par spécificité — null tant qu'aucune zone n'est configurée.
  #areas: SecuredArea[] | null = null;
  // Authenticators par nom — null tant qu'aucun n'est enregistré/instancié.
  #authenticators: Map<string, IAuthenticator> | null = null;
  #roleHierarchy: RoleHierarchyWalker | null = null;
  // Défense CSRF par défaut — null tant que la config CSRF est désactivée.
  #csrf: Csrf | null = null;
  // Synchronizer token CSRF (`@CsrfProtect`, posé sur toute écriture) — null
  // si CSRF désactivé. Construit avec le secret config ou un secret éphémère (dev).
  #csrfTokens: CsrfTokenManager | null = null;
  // Politique CORS — null tant que la config CORS est désactivée.
  #cors: Cors | null = null;
  // Origines qui peuvent LIRE la sonde de mise en service (`cors.readiness`),
  // composées une fois au démarrage — null : sonde fermée (le défaut).
  #readinessOrigins: readonly string[] | null = null;
  // En-têtes de sécurité applicatifs (CSP, Referrer-Policy, COOP/COEP/CORP…) —
  // null si désactivés. Le socle transport (nosniff/frame/HSTS) reste dans http.
  #securityHeaders: SecurityHeaders | null = null;
  // `headers.corpByPath` : tables composées au démarrage, préfixe le plus long
  // d'abord — null sans surcharge (cas courant : aucun chemin lu par réponse).
  #corpByPath: readonly ICorpOverride[] | null = null;
  // Fragments CSP déclarés par module (origines Vite dev…) — null tant qu'aucun
  // module n'en enregistre. Mergés dans le CSP de base au (dé)enregistrement.
  #cspFragments: Map<string, CspFragment> | null = null;
  // Politique de BASE : celle de la config, complétée de `frame-ancestors`
  // dérivé de `http.securityHeaders.frameOptions` (ADR-0024 §C5). Recomposée au
  // démarrage et quand le noyau HTTP signale une édition de ses en-têtes.
  #cspBase = "";
  // Sources AJOUTÉES par la configuration (`headers.cspSources`), validées une
  // fois au démarrage ; `null` = aucune.
  #appCspSources: CspFragment[] | null = null;
  // Rapports de violation (ADR-0024 §C7) : l’URL que la politique désigne, ou
  // `null` (désactivés, URL refusée). `#reportingEndpoints` n’est posé que si
  // les directives ont été AJOUTÉES ici — une politique qui déclare déjà
  // `report-uri`/`report-to` a son propre collecteur.
  #cspReportUrl: string | null = null;
  #reportingEndpoints: string | null = null;
  // Config validée + gelée (consommée par les fabriques d'authenticators).
  #config: ISecurityConfig | null = null;
  // Fail-closed : posée si la config sécurité est invalide au boot → le
  // firewall capture toutes les requêtes et les rejette tant que c'est cassé.
  #configError: Error | null = null;
  // Revalidateur des connexions longues HTTP (flux SSE) : la MÊME règle que les
  // sockets WebSocket. Paresseux — créé au premier flux authentifié.
  #longLivedRevalidation: FirewallRealtimeAuthenticator | null = null;

  constructor(public module: Module) {
    super(
      serviceName,
      module.container as Container,
      module.notificationsCenter,
      module.options,
    );
    this.kernel?.once("onBoot", () => this.#build());
    // Après TOUS les `onBoot` (les routes gRPC se marquent au leur), avant
    // l'ouverture des ports : la politique CORS reçoit ce que les protocoles
    // RPC demandent (ADR-0026 D9).
    this.kernel?.once("onReady", () => this.#widenCorsForRpc());
  }

  /**
   * Ajoute à la politique CORS les méthodes et en-têtes que demandent les
   * protocoles RPC — dès qu'un service gRPC est déclaré et que le CORS est
   * actif (ADR-0026 D9 point 2). Le préflight part AVANT le routage et ne
   * connaît pas la route : l'union est la seule voie. Une seule politique,
   * celle de l'application ; calculée une fois, annoncée au démarrage.
   */
  #widenCorsForRpc(): void {
    const config = this.#config;
    const rpc = rpcCorsLists();
    if (this.#cors === null || config === null || rpc === null) return;
    const methods = withMissing(config.cors.methods, rpc.allowedMethods);
    const allowedHeaders = withMissing(
      config.cors.allowedHeaders,
      rpc.allowedHeaders,
    );
    const added = [...methods.added, ...allowedHeaders.added];
    if (added.length === 0) return;
    this.#cors = new Cors({
      ...config.cors,
      methods: methods.list,
      allowedHeaders: allowedHeaders.list,
    });
    this.log(
      `CORS : service gRPC déclaré — le préflight autorise aussi ${added.join(", ")} (ADR-0026 D9)`,
      "INFO",
    );
  }

  /**
   * Origines de confiance CSRF : `csrf.trustedOrigins` ∪ `cors.origins`, privées
   * de `"null"`.
   *
   * `Origin: null` n'identifie personne (origine opaque du Fetch Standard) : un
   * formulaire posté depuis un iframe en bac à sable le porte. Gardé, il
   * effacerait la défense pour tout site (#1362). Retiré et dit au démarrage —
   * jamais bloquant ; la lecture CORS de `"null"` reste le choix de l'application.
   */
  #composeCsrfOrigins(config: ISecurityConfig): string[] {
    const origins: string[] = [];
    const lists = [
      ["csrf.trustedOrigins", config.csrf.trustedOrigins],
      ["cors.origins", config.cors.origins],
    ] as const;
    for (const [key, list] of lists) {
      for (const origin of list) {
        if (origin !== "null") {
          origins.push(origin);
          continue;
        }
        this.log(
          `${key} : « null » retiré des origines de confiance CSRF — une origine opaque (iframe en bac à sable, file://, data:) vaut tout site ; un formulaire tiers passerait la défense avec les cookies de la victime.`,
          "WARNING",
        );
      }
    }
    return origins;
  }

  /**
   * Origines autorisées à lire la sonde de mise en service, ou `null`.
   *
   * Origines NOMMÉES de `cors.origins` seulement : `*` n'est pas une origine
   * nommée, et `"null"` écrit dans `origins` est ignoré — il n'entre que par
   * `readiness.allowNullOrigin`, borné à la sonde.
   */
  #composeReadinessOrigins(
    cors: ISecurityConfig["cors"],
  ): readonly string[] | null {
    if (!cors.readiness.enabled) return null;
    const origins: string[] = [];
    for (const origin of cors.origins) {
      if (origin === "*") {
        this.log(
          "cors.readiness : « * » ignoré pour la sonde de mise en service — elle ne s'ouvre qu'à des origines nommées.",
          "WARNING",
        );
      } else if (origin !== "null" && !origins.includes(origin)) {
        origins.push(origin);
      }
    }
    if (cors.readiness.allowNullOrigin) origins.push("null");
    if (origins.length === 0) {
      this.log(
        "cors.readiness activé sans origine nommée dans cors.origins — la sonde de mise en service reste fermée.",
        "WARNING",
      );
      return null;
    }
    this.log(
      `Sonde de mise en service lisible par : ${origins.join(", ")}${
        cors.readiness.allowNullOrigin
          ? " — « null » accepte TOUTE page sans origine (file://, iframe en bac à sable)"
          : ""
      }`,
      // Choix délibéré et documenté (page en `file://`), pas une anomalie :
      // un WARNING à chaque démarrage devenait du bruit dans le journal d'une box.
      cors.readiness.allowNullOrigin ? "NOTICE" : "INFO",
    );
    return origins;
  }

  /**
   * Origines autorisées à LIRE la sonde de mise en service, calculées au
   * démarrage — `null` quand `cors.readiness` est éteint, CORS désactivé ou
   * la configuration invalide.
   *
   * @returns la liste figée, ou `null` : sonde fermée.
   */
  readinessCorsOrigins(): readonly string[] | null {
    return this.#readinessOrigins;
  }

  // Compile config (Zod fail-fast) + zones + hiérarchie de rôles +
  // authenticators référencés (via le registre de fabriques) — au boot.
  #build(): void {
    try {
      this.#config = defineSecurityConfig(
        this.options as Parameters<typeof defineSecurityConfig>[0],
      );
    } catch (e) {
      this.#configError = e as Error;
      this.log(
        `Security configuration INVALID — firewall fail-closed, ALL requests rejected: ${
          (e as Error).message
        }`,
        "CRITIC",
      );
      return;
    }
    this.#roleHierarchy = new RoleHierarchyWalker(this.#config.roleHierarchy);
    // Niveau A de l'autorisation partagé au container : le RoleVoter
    // (AuthorizationService) le lit pour résoudre `ROLE_*`. Source unique.
    this.container?.set("roleHierarchy", this.#roleHierarchy);
    // La règle « jouer un autre compte » lit la MÊME hiérarchie ; une porte qui
    // joue un compte (outil MCP `as`) la résout par nom, sans dépendre de ce
    // module.
    this.container?.set(
      ROLES_WITHIN,
      rolesWithin(
        () => this.container?.get<IUserProvider>("users") ?? null,
        this.#roleHierarchy,
      ),
    );
    this.#provisionSharedServices(this.#config);

    // Défense CSRF : globale (pas liée aux zones — toute mutation cross-site est
    // bloquée), instanciée une fois si activée. Origines de confiance = alias
    // multi-domaine (`csrf.trustedOrigins`) ∪ whitelist CORS (ce que CORS autorise
    // explicitement n'est pas du CSRF), privées de `"null"`.
    if (this.#config.csrf.enabled) {
      this.#csrf = new Csrf(
        this.#config.csrf,
        this.#composeCsrfOrigins(this.#config),
      );
      // Synchronizer token (`@CsrfProtect`) : secret config en prod (PARTAGÉ entre
      // process), sinon secret éphémère + avertissement (dev — re-généré au restart,
      // invalide les tokens en cours ; non sûr en cluster). Construit dès que CSRF
      // est actif → les routes décorées fonctionnent sans config supplémentaire.
      let secret = this.#config.csrf.secret;
      if (!secret) {
        secret = randomBytes(32).toString("base64url");
        this.log(
          "csrf.secret absent → secret synchronizer ÉPHÉMÈRE généré (dev). En PROD/cluster, " +
            "fixer csrf.secret (≥16 car., partagé entre process) — générer la clé et le " +
            "câblage : `npx nodefony security:secrets`.",
          "WARNING",
        );
      }
      this.#csrfTokens = new CsrfTokenManager(secret);
    }
    // Politique CORS (globale, hors zones). La config `*`+credentials est déjà
    // rejetée au boot (refine Zod) → ici `#cors` est toujours sûr.
    if (this.#config.cors.enabled) {
      this.#cors = new Cors(this.#config.cors);
      this.#readinessOrigins = this.#composeReadinessOrigins(this.#config.cors);
    }
    // En-têtes de sécurité APPLICATIFS (CSP/Referrer/COOP…). Le socle transport
    // (nosniff/frame/HSTS) est posé par @nodefony/http sur toute réponse (couvre
    // statics + erreurs) → security n'émet QUE le complément (1 source par en-tête).
    if (this.#config.headers.enabled) {
      this.#appCspSources = this.#validatedAppCspSources(
        this.#config.headers.cspSources,
      );
      this.#cspReportUrl = this.#validatedCspReportUrl(
        this.#config.headers.cspReport,
      );
      this.#cspBase = this.#composeCspBase(this.#config.headers.csp);
      // Contributions reçues avant la composition (`registerCspOrigins` appelé
      // plus tôt dans `onBoot`) comprises.
      this.#rebuildSecurityHeaders();
      for (const [prefix, corp] of Object.entries(
        this.#config.headers.corpByPath,
      )) {
        this.log(
          `Cross-Origin-Resource-Policy « ${corp} » servi sous ${prefix} (headers.corpByPath)`,
          "INFO",
        );
      }
      // Collecteur local : seulement si la politique désigne NOTRE route. Un
      // collecteur tiers (URL écrite par l’application) reçoit sans nous.
      if (
        this.#reportingEndpoints !== null &&
        this.#cspReportUrl === CSP_REPORT_PATH
      ) {
        this.container?.set(
          "cspReports",
          new CspReportCollector({
            endpoint: CSP_REPORT_PATH,
            log: (message, severity) => this.log(message, severity),
          }),
        );
      }
      if (this.#cspFragments !== null) {
        for (const [name, fragment] of this.#cspFragments) {
          this.#warnInertScriptSources(name, fragment);
        }
      }
      // Politique ÉCRITE par l’application : conservée (choix explicite), mais
      // une source ouverte à tout l’internet se dit au démarrage.
      for (const [directive, source] of findOverbroadSources(
        parseCsp(this.#config.headers.csp),
      )) {
        this.log(
          `CSP de l’application : « ${source} » dans ${directive} ouvre la directive à n’importe quel contenu — conservée (choix de la configuration) ; préférer une origine exacte.`,
          "WARNING",
        );
      }
    }

    const areas = this.#config.areas;
    const names = Object.keys(areas);
    if (names.length) {
      const list: SecuredArea[] = [];
      for (const [name, area] of Object.entries(areas)) {
        list.push(new SecuredArea(name, area));
      }
      // Spécificité : pattern le plus long d'abord (déterministe, simple).
      list.sort((a, b) => b.pattern.source.length - a.pattern.source.length);
      this.#areas = list;
      this.#instantiateAuthenticators(list);
    }
    // Une fois au démarrage : une zone que l'inscription OAuth ouvre à tout
    // compte du fournisseur ne se voit dans aucun fichier — elle naît de la
    // rencontre de deux réglages qui, chacun, sont des défauts sains.
    for (const z of findZonesOpenToSignup(this.#config)) {
      this.log(`${z.message} → ${z.action}`, "WARNING");
    }

    if (!this.#configError) {
      this.#wireRealtime();
      this.log(
        `Firewall ready — ${this.#areas?.length ?? 0} area(s), ${
          this.#authenticators?.size ?? 0
        } authenticator(s)`,
        "DEBUG",
      );
    }
  }

  // Branche le verrou WS sur le hub realtime (par NOM de service, 0 import
  // realtime — security ⊥ realtime). Pour TOUTE zone protégée (Zero Trust : une
  // zone qui ferme le HTTP ferme aussi le WS — `realtime` défaut `true`, opt-out
  // explicite `false`) : un authenticator de session (transfère l'identité déjà
  // résolue au handshake) + le verrou de frame global (api.request ≤ GET, canaux
  // d'observabilité gatés). No-op si le module realtime n'est pas chargé.
  #wireRealtime(): void {
    const realtime = this.container?.get<IRealtimeService>("realtimeService");
    if (!realtime) return;
    let wired = false;
    for (const area of this.#areas ?? []) {
      // Opt-out explicite SEULEMENT (`realtime: false`) : un flag opt-IN serait
      // fail-open — une zone qui oublie le flag laisserait le WS anonyme (trou
      // silencieux). Armer une zone sans handshake WS = matcher jamais déclenché
      // (0 coût) → sûr de l'armer partout.
      if (!area.security || !area.realtime) continue;
      // Une instance d'authenticator PAR zone : le hub dédoublonne `useAuthenticator`
      // par instance → une instance partagée n'enregistrerait que le 1ᵉʳ matcher.
      // Stateless (lit l'ALS) → 0 coût. En pratique une seule zone (nodefony-admin).
      const matcher: IRealtimeAuthenticatorMatcher = area.host
        ? { pattern: area.pattern, host: area.host }
        : { pattern: area.pattern };
      // Le résolveur de store est une closure PARESSEUSE : rien n'est résolu au
      // boot, ni pour une identité de session. Seule la re-validation d'une
      // socket à jeton porteur (agent JWT / clé API) le déclenche.
      realtime.useAuthenticator(
        matcher,
        new FirewallRealtimeAuthenticator(
          () =>
            this.container?.get<IRealtimeRevocationStore>("tokenStore") ?? null,
          // Annuaire relu avant chaque `api.request` (jamais au tick) : le
          // compte de la socket existe-t-il toujours sous le même `id` ?
          () => this.container?.get<IUserProvider>("users") ?? null,
        ),
      );
      wired = true;
    }
    // Verrou de frame GLOBAL (1 hub), posé INCONDITIONNELLEMENT dès que le hub
    // existe — PAS seulement quand une zone qualifiante est câblée. F82 : le
    // conditionner à `wired` était fail-OPEN — sans zone `security && realtime`
    // (ou avec `areas` vide), aucun verrou n'était posé, `runAuthorizer` renvoyait
    // `true` pour TOUTE frame, et les canaux d'introspection système (`syslog:`,
    // `nodefony:audit`, `orm:`…) étaient servis à l'anonyme. Le plancher système
    // ({@link DEFAULT_SYSTEM_RULES}) ne dépend PAS des zones : il exige toujours au
    // moins ROLE_ADMIN sur les namespaces réservés. Sans zone, aucun authenticator
    // n'est câblé → tout abonné reste anonyme → ces canaux sont fermés à TOUS
    // (fail-closed), et une app qui veut y donner accès DOIT déclarer une zone
    // `security && realtime` (qui câble le FirewallRealtimeAuthenticator ci-dessus).
    // Partage `matchPath` (source unique de zone HTTP ⇔ WS) + RBAC par canal.
    // Politiques système SURCHARGEABLES par la config (`realtimeChannels`, placée
    // AVANT → elle gagne). `channelResolver` = realtime (politiques métier
    // déclarées via `@RealtimeChannel`).
    const configRules: ISystemChannelRule[] = (
      this.#config?.realtimeChannels ?? []
    ).map((r) => ({
      prefix: r.pattern,
      policy: {
        authenticated: r.authenticated,
        roles: r.roles,
        scopes: r.scopes,
      },
    }));
    // La LISTE des namespaces réservés vient du hub (il possède l'espace de nommage
    // des canaux, et les ferme lui-même quand aucune sécurité n'est chargée) ; la
    // POLITIQUE reste ici. Un hub d'une version antérieure ne l'expose pas → repli
    // sur la liste locale, jamais d'absence de plancher.
    const reserved = realtime.reservedSystemPrefixes?.();
    const defaultRules =
      reserved && reserved.length > 0
        ? buildSystemRules(reserved)
        : DEFAULT_SYSTEM_RULES;
    const systemRules =
      configRules.length > 0 ? [...configRules, ...defaultRules] : defaultRules;
    // Journal d'audit (P6.14 lot 2b) : tout refus de frame WS est une transition
    // de sécurité (api.request sur zone gardée, canal interdit). La closure n'est
    // tirée QUE sur refus (cold) → 0 coût sur le hot-path WS. La frame ne porte ni
    // IP ni requestId (≠ HttpContext) : acteur + cible suffisent.
    const container = this.container as Container;
    realtime.setFrameAuthorizer(
      buildFrameAuthorizer(this, {
        channelResolver: realtime,
        systemRules,
        onDeny: (_surface, target, reason, token) =>
          recordAudit(container, {
            category: "ws",
            action: "frame.denied",
            outcome: "denied",
            actor: token.getUserIdentifier(),
            resource: target,
            reason,
          }),
      }),
      {
        // La MÊME fabrique, les MÊMES arguments — seul le rapporteur d'audit
        // tombe. La règle n'est donc écrite qu'une fois ; ce qui diffère, c'est
        // la TRACE, pas la décision. Un test compare les deux verdicts canal par
        // canal (`realtimeWelcomeChannels`), parce que deux closures voisines
        // finissent toujours par diverger si rien ne les confronte.
        //
        // Elle sert au `realtime:welcome`, qui interroge tous les canaux à
        // chaque connexion : passer par le verrou y écrirait autant de refus au
        // journal d'audit pour des demandes que personne n'a faites, et un
        // journal inondé de non-évènements cesse d'être lu.
        silentProbe: buildFrameAuthorizer(this, {
          channelResolver: realtime,
          systemRules,
        }),
      },
    );
    // Canal live du journal d'audit (P6.14 lot 4) — enregistré comme canal
    // SYSTÈME sur le hub : servable par TOUT endpoint (pas seulement Studio),
    // gardé ROLE_NODEFONY_ADMIN par le plancher `security:` du verrou ci-dessus.
    // Lazy de bout en bout : le pont ne s'abonne à l'AuditService qu'au 1ᵉʳ
    // auditeur connecté (factory du hub) et s'en détache au dernier (0 listener
    // au repos). Gardé par le plancher → jamais de canal d'audit non protégé.
    const auditSource = this.container?.get<IAuditEventSource>("auditService");
    if (auditSource && realtime.registerSystemChannel) {
      realtime.registerSystemChannel(SECURITY_AUDIT_CHANNEL, (ch, publish) =>
        createAuditBridge(auditSource, publish, ch),
      );
    }
    this.log(
      wired
        ? "Realtime data plane locked — WS handshake authenticators (RBAC) + frame authorizer + audit channel wired"
        : "Realtime data plane locked — frame authorizer (system floor) wired without qualifying zone; system channels closed to anonymous",
      "DEBUG",
    );
  }

  // P6 J3 — briques TRANSVERSES construites depuis la config validée, posées
  // au container (partagées entre la porte Basic, le flux login BFF et le
  // UserService de l'application) :
  //  - `passwordEncoder` : pont config.encoders → chaîne d'encodeurs (1re
  //    entrée = principal, suivantes = legacy lecture seule, migration au
  //    login). L'app le consomme à la construction de son UserService.
  //  - `loginThrottler` : backoff NIST partagé — UNE instance pour TOUTES les
  //    portes (un attaquant ne contourne pas le compteur en changeant de porte).
  //  - `credentialTransport` : refus d'un secret reçu en clair en production —
  //    UNE décision pour toutes les portes qui reçoivent un mot de passe.
  #provisionSharedServices(config: ISecurityConfig): void {
    this.container?.set(
      "credentialTransport",
      new CredentialTransportPolicy({
        enforce: shouldEnforceCredentialTransport(
          this.kernel?.environment,
          config.allowInsecureCredentials,
        ),
        log: (message) => this.log(message, "WARNING"),
      }),
    );
    const specs = Object.values(config.encoders);
    if (specs.length > 0) {
      this.container?.set("passwordEncoder", encoderFromConfig(specs));
    }
    const rl = config.rateLimit;
    if (rl.enabled) {
      this.container?.set(
        "loginThrottler",
        new LoginThrottler({
          freeAttempts: rl.freeAttempts,
          baseDelayS: rl.baseDelayS,
          capDelayS: rl.capDelayS,
          maxTracked: rl.maxTracked,
        }),
      );
    }
  }

  // Instancie via le registre les authenticators référencés par les zones
  // (lazy : seuls les noms utilisés coûtent). Nom inconnu = config morte →
  // fail-closed (un typo ne doit pas devenir un 401 mystère en prod).
  #instantiateAuthenticators(areas: SecuredArea[]): void {
    for (const area of areas) {
      for (const name of area.authenticators) {
        if (!this.#authenticators?.has(name)) {
          const factory = getAuthenticatorFactory(name);
          if (!factory) {
            this.#configError = new Error(
              `area "${area.name}": authenticator "${name}" unknown — registered: ` +
                `[${listAuthenticatorFactories().join(", ")}]`,
            );
            this.log(
              `Security configuration INVALID — ${this.#configError.message}`,
              "CRITIC",
            );
            return;
          }
          this.registerAuthenticator(
            factory({
              container: this.container as Container,
              config: this.#config as ISecurityConfig,
            }),
          );
        }
        // Conditions d'emploi — l'authenticator dit lui-même ce qu'il exige de
        // la zone (le firewall ne connaît aucun nom en dur). Contrôlé pour
        // CHAQUE zone qui le liste, y compris quand l'instance est partagée :
        // une seule zone mal déclarée suffit à ouvrir un trou, et deux zones
        // ne demandent pas la même chose.
        const authenticator = this.#authenticators?.get(name);
        try {
          authenticator?.validateArea?.(area);
        } catch (error) {
          this.#configError = error as Error;
          this.log(
            `Security configuration INVALID — ${(error as Error).message}`,
            "CRITIC",
          );
          return;
        }
      }
    }
  }

  /** Hiérarchie de rôles résolue (niveau A de l'autorisation, P6.8). */
  get roleHierarchy(): RoleHierarchyWalker {
    return (this.#roleHierarchy ??= new RoleHierarchyWalker());
  }

  /**
   * `true` si l'un des rôles de l'utilisateur couvre `required` (hiérarchie
   * comprise). Surface lue par le verrou de frame WS ({@link buildFrameAuthorizer})
   * pour le RBAC par canal — délègue au {@link RoleHierarchyWalker}.
   */
  hasRole(userRoles: readonly string[], required: string): boolean {
    return this.roleHierarchy.hasRole(userRoles, required);
  }

  registerAuthenticator(authenticator: IAuthenticator): void {
    (this.#authenticators ??= new Map()).set(authenticator.name, authenticator);
  }

  getArea(name: string): ISecuredArea | undefined {
    return this.#areas?.find((a) => a.name === name);
  }

  /**
   * Projection LECTURE SEULE de l'état RUNTIME (data plane Studio P6.15) — décrit
   * ce qui TOURNE (zones montées, authenticators instanciés, défenses résolues),
   * pas la config brute. **Secrets exclus par construction** (le synchronizer CSRF
   * et la clé JWT ne sont JAMAIS exposés — on remonte leur PRÉSENCE, pas leur
   * valeur, comme le journal d'audit). Cold-path admin (lecture rare) → 0
   * contrainte hot-path.
   */
  /**
   * État RÉEL des trois en-têtes de transport (HSTS, X-Frame-Options,
   * X-Content-Type-Options), lu chez celui qui les émet : `@nodefony/http`.
   *
   * Pourquoi ne pas lire la config `security` : ses clés `hsts`/`frameguard`/
   * `noSniff` sont conservées pour la compatibilité mais **inertes** — leur
   * `.meta({ reserved: true })` le dit. Une console d'administration qui affiche
   * une valeur inerte comme si elle était appliquée ne se contente pas d'être
   * inexacte : elle donne à l'exploitant une fausse assurance sur sa défense.
   *
   * @param config - config security, utilisée en repli si le HttpKernel est absent.
   */
  #transportHeaderState(config: ISecurityConfig): {
    hsts: boolean;
    hstsMaxAgeS: number;
    frameguard: "deny" | "sameorigin";
    noSniff: boolean;
  } {
    const emitted = this.#emittedTransportHeaders();
    if (!emitted) {
      return {
        hsts: config.headers.hsts,
        hstsMaxAgeS: config.headers.hstsMaxAgeS,
        // oxlint-disable-next-line typescript/no-deprecated -- repli d'introspection sans noyau HTTP (pare-feu seul) : la clé dépréciée est la seule valeur connue
        frameguard: config.headers.frameguard,
        noSniff: config.headers.noSniff,
      };
    }
    const hstsHeader = emitted.strictTransportSecurity;
    return {
      hsts: hstsHeader !== null,
      hstsMaxAgeS: hstsHeader
        ? Number.parseInt(/max-age=(\d+)/.exec(hstsHeader)?.[1] ?? "0", 10)
        : 0,
      frameguard:
        (emitted.frameOptions ?? "").toUpperCase() === "SAMEORIGIN"
          ? "sameorigin"
          : "deny",
      noSniff: emitted.contentTypeOptions !== null,
    };
  }

  describe(): IFirewallDescription {
    const config = this.#config;
    const mounted = this.#authenticators;

    // La règle vit dans `findZonesOpenToSignup` (seule implémentation) : elle
    // ne se recalcule ici qu'à la lecture de la console, jamais par requête.
    const open = new Map(
      (config ? findZonesOpenToSignup(config) : []).map((z) => [z.zone, z]),
    );
    const zones: IFirewallZoneDescription[] = (this.#areas ?? []).map((a) => {
      const notice = open.get(a.name);
      return {
        name: a.name,
        pattern: a.pattern.source,
        security: a.security,
        stateless: a.stateless,
        mode: a.mode,
        authenticators: [...a.authenticators],
        allowsAnonymous: a.authenticators.includes("anonymous"),
        host: a.host ?? null,
        realtime: a.realtime,
        roles: a.roles ? [...a.roles] : [],
        openToSignup: notice !== undefined,
        openToSignupNotice: notice
          ? { message: notice.message, action: notice.action }
          : null,
      };
    });

    // Union registre (disponibles en config) ∪ montés (référencés par ≥1 zone) :
    // la console montre à la fois ce qui est utilisable et ce qui est actif.
    const available = new Set(listAuthenticatorFactories());
    const names = new Set<string>(available);
    if (mounted) for (const n of mounted.keys()) names.add(n);
    const authenticators: IFirewallAuthenticatorDescription[] = [...names]
      .sort()
      .map((name) => ({
        name,
        mounted: mounted?.has(name) ?? false,
        available: available.has(name),
        challenge: typeof mounted?.get(name)?.challenge === "function",
      }));

    return {
      configValid: !this.#configError,
      // Message seul (jamais la stack) — l'endpoint est déjà ROLE_NODEFONY_ADMIN.
      configError: this.#configError ? this.#configError.message : null,
      zones,
      authenticators,
      defenses: config ? this.#describeDefenses(config) : null,
    };
  }

  // Défenses transverses résolues — projection SANS secret (csrf.secret /
  // jwt.keystore / oauth clientSecret jamais lus ici).
  #describeDefenses(config: ISecurityConfig): IFirewallDefensesDescription {
    return {
      csrf: {
        enabled: config.csrf.enabled,
        fetchMetadata: config.csrf.fetchMetadata,
        checkOrigin: config.csrf.checkOrigin,
        strictSameSite: config.csrf.strictSameSite,
        sameSite: config.csrf.sameSite,
        // Les origines EFFECTIVES : « null » est retiré au démarrage
        // (`#composeCsrfOrigins`) — l'afficher ferait mentir l'écran.
        trustedOrigins: config.csrf.trustedOrigins.filter((o) => o !== "null"),
        // PRÉSENCE du synchronizer (secret armé), jamais la valeur du secret.
        synchronizerToken: this.#csrfTokens !== null,
      },
      cors: {
        enabled: config.cors.enabled,
        origins: [...config.cors.origins],
        credentials: config.cors.credentials,
        methods: [...config.cors.methods],
        allowedHeaders: [...config.cors.allowedHeaders],
        exposedHeaders: [...config.cors.exposedHeaders],
        maxAgeS: config.cors.maxAgeS,
      },
      headers: {
        enabled: config.headers.enabled,
        // ⚠️ hsts / frameguard / noSniff sont INERTES dans la config `security`
        // (marqués `reserved` dans son schéma) : ces trois en-têtes sont posés par
        // `@nodefony/http` sur toute réponse, pour couvrir AUSSI les statiques et
        // les pages d'erreur. Recopier la valeur security ici faisait mentir
        // l'écran Firewall de Studio — il affichait `deny` pendant que le
        // transport émettait `SAMEORIGIN`. On lit donc l'état RÉELLEMENT émis,
        // tel que le HttpKernel l'a pré-calculé (et recalcule à chaud sur édition
        // live). HttpKernel absent (test unitaire du firewall seul) → on ne
        // devine pas : la valeur security sert de repli, faute de mieux.
        ...this.#transportHeaderState(config),
        csp: config.headers.csp,
        cspNonces: config.headers.cspNonces,
        referrerPolicy: config.headers.referrerPolicy,
        coop: config.headers.coop,
        coep: config.headers.coep,
        corp: config.headers.corp,
        corpByPath: { ...config.headers.corpByPath },
        originAgentCluster: config.headers.originAgentCluster,
        permissionsPolicy: config.headers.permissionsPolicy,
      },
      rateLimit: {
        enabled: config.rateLimit.enabled,
        freeAttempts: config.rateLimit.freeAttempts,
        baseDelayS: config.rateLimit.baseDelayS,
        capDelayS: config.rateLimit.capDelayS,
      },
    };
  }

  /**
   * Hiérarchie de rôles déclarée + résolution transitive (data plane Studio).
   * Brut = ce que l'app a écrit ; `inherits` = aplati précalculé par le walker.
   */
  describeRoleHierarchy(): IRoleHierarchyDescription {
    const raw = this.#config?.roleHierarchy ?? {};
    const hierarchy: Record<string, string[]> = {};
    for (const [role, inherited] of Object.entries(raw))
      hierarchy[role] = [...inherited];
    const walker = this.roleHierarchy;
    const roles = Object.keys(hierarchy).map((role) => ({
      role,
      inherits: [...walker.reachableRoles([role])]
        .filter((r) => r !== role)
        .sort(),
    }));
    const providerMappings: IProviderRoleMappingDescription[] = [];
    for (const [provider, p] of Object.entries(
      this.#config?.oauth2.providers ?? {},
    )) {
      const mapping = compileProviderRoleMapping(p);
      if (mapping === null) continue;
      providerMappings.push({
        provider,
        sources: [...mapping.sources],
        mappings: Object.keys(mapping.table)
          .sort()
          .map((from) => {
            const to = mapping.table[from] ?? "";
            return { from, to, platform: isPlatformRole(to) };
          }),
        allowPlatformRoles: p.allowPlatformRoles,
      });
    }
    return { hierarchy, roles, providerMappings };
  }

  /**
   * Ce que l'application PROTÈGE, à publier en RFC 9728 — une entrée par
   * ressource déclarée par une zone.
   *
   * ⭐ **Même donnée que le défi, donc impossible qu'ils divergent.** Le `401`
   * d'une zone porte `resource_metadata="…/.well-known/oauth-protected-resource
   * /<chemin de `area.resource`>"` ; ce que rend cette méthode est la source de
   * ce que `@nodefony/framework` monte à cette URL. Une seconde déclaration —
   * une clé « ressources publiées » à côté des zones — se serait périmée au
   * premier renommage, et le symptôme aurait été un `404` que rien n'explique.
   *
   * 🔴 **Les serveurs d'autorisation sont les émetteurs de confiance, pas une
   * liste à part.** `authorization_servers` répond à « qui peut délivrer un
   * jeton pour cette ressource ? » — c'est exactement l'allowlist
   * `resourceServer.issuers`, la seule que le vérificateur consulte. Publier
   * autre chose reviendrait à envoyer le client demander un jeton à un émetteur
   * dont on refuse ensuite la signature.
   *
   * Aucun émetteur de confiance ⇒ **rien à publier** : un document sans serveur
   * d'autorisation apprendrait au client qu'un jeton est nécessaire sans jamais
   * lui dire où l'obtenir (et la RFC 9728 comme la spécification MCP l'excluent).
   *
   * Appelée UNE fois, au montage des routes (`onKernelReady`) — hors hot path,
   * d'où l'allocation directe plutôt qu'un cache à invalider.
   *
   * @returns les ressources protégées déclarées, éventuellement vide
   */
  publishedProtectedResources(): readonly IProtectedResourceInput[] {
    const config = this.#config;
    if (!config) return EMPTY_PROTECTED_RESOURCES;
    const authorizationServers = config.resourceServer.issuers
      .map((i) => i.issuer)
      .filter((issuer) => typeof issuer === "string" && issuer.length > 0);
    if (authorizationServers.length === 0) return EMPTY_PROTECTED_RESOURCES;

    const published: IProtectedResourceInput[] = [];
    // Deux zones peuvent déclarer la MÊME ressource — typiquement une zone HTTP
    // et son pendant WebSocket. Une ressource, un document.
    const seen = new Set<string>();
    for (const area of this.#areas ?? []) {
      if (!area.resource || seen.has(area.resource)) continue;
      seen.add(area.resource);
      published.push({ resource: area.resource, authorizationServers });
    }
    return published.length > 0 ? published : EMPTY_PROTECTED_RESOURCES;
  }

  /**
   * Match de zone par pathname (+ host) SANS contexte — source UNIQUE consultée
   * par `isSecure` (HTTP) ET le verrou WebSocket (la frame `api.request` n'a
   * qu'un path). Hot-path : patterns pré-compilés + pathname fourni → 0 alloc.
   */
  matchPath(pathname: string, host?: string): SecuredArea | null {
    if (!this.#areas) return null;
    for (const area of this.#areas) {
      if (area.matchPath(pathname, host)) return area;
    }
    return null;
  }

  /**
   * Zone d'un chemin de route, au démarrage — hors requête, donc sans hôte.
   *
   * Même ordre que {@link matchPath} : la première zone dont le motif couvre le
   * chemin décide. Si c'est une zone à hôte propre, la réponse dépend de la
   * requête : `undefined`, non calculable — comme une configuration invalide,
   * qui à l'exécution capture tout. Chemin froid (démarrage seulement).
   *
   * @param pathname - chemin de route, sans paramètre.
   * @returns la zone, `null` si aucune ne couvre le chemin, `undefined` si
   *   on ne peut pas le savoir sans la requête.
   */
  zoneOfPath(pathname: string): SecuredArea | null | undefined {
    if (this.#configError) return undefined;
    if (!this.#areas) return null;
    for (const area of this.#areas) {
      if (area.host) {
        // `matchPath` sans hôte rend `false` pour une zone à hôte : on teste
        // son motif SEUL — s'il couvre le chemin, l'hôte de la requête décide.
        if (area.matchPath(pathname, area.host)) return undefined;
        continue;
      }
      if (area.matchPath(pathname)) return area;
    }
    return null;
  }

  /** Match rapide de zone — pose `context.security`. `true` si zone capturée. */
  isSecure(context: ContextType): boolean {
    if (this.#configError) return true; // fail-closed : tout capturer
    if (!this.#areas) return false; // aucune zone → court-circuit hot-path
    // Pathname extrait UNE fois (vs N fois si chaque area.match le recalculait).
    const pathname = pathnameOf(context.request);
    if (pathname === null) return false;
    const area = this.matchPath(
      pathname,
      (context as { domain?: string }).domain,
    );
    if (area) {
      context.security = area;
      return true;
    }
    return false;
  }

  /**
   * Pipeline complet de la zone : chaîne d'authenticators (selon `mode`) → ALS
   * → Zero Trust. Rejette (401, challenge RFC 9110 §11 posé) ou résout.
   */
  async handleSecurity(context: ContextType): Promise<ContextType> {
    if (this.#configError) {
      // Fail-closed : le détail (CRITIC au boot) ne fuite jamais au client.
      throw new AuthenticationError("Security configuration invalid");
    }
    const area = context.security as ISecuredArea | null | undefined;
    if (!area?.security) return context; // hors zone ou zone publique
    const bypass = (context as { resolver?: { bypassFirewall?: boolean } })
      .resolver?.bypassFirewall;
    // Radiographie (dev-only) : le chemin de succès est MUET côté audit (le
    // volume nominal n'est pas un signal de sécurité) → sans cette trace, une
    // requête qui PASSE ne dit ni par quelle zone, ni par quel authenticator.
    // `context.profiling` est faux en prod → aucune allocation ici.
    const trace = this.#startTrace(context);
    if (bypass) {
      if (trace) trace.outcome = "bypass";
      return context;
    }

    let token: IToken | null;
    try {
      token = await this.#authenticate(context, area, trace);
    } catch (error) {
      if (error instanceof ThrottledError) {
        // 429 (RFC 6585) : pas un défi d'authentification — `Retry-After`
        // (le client légitime sait quoi attendre), pas de WWW-Authenticate.
        context.response?.setHeader("Retry-After", String(error.retryAfterS));
        this.#recordAuth(
          context,
          area,
          "auth.throttled",
          "failure",
          "throttled",
          null,
        );
        throw error;
      }
      if (error instanceof UnverifiableTokenError) {
        // 503 : ce n'est pas un défi. Poser un `WWW-Authenticate` inviterait le
        // porteur à corriger quelque chose de son côté, alors que rien de ce
        // qu'il présentera ne changera la réponse tant que la panne dure.
        this.#recordAuth(
          context,
          area,
          "auth.unverifiable",
          "failure",
          "verifier_unavailable",
          null,
        );
        throw error;
      }
      if (error instanceof InsecureTransportError) {
        // 403 : le canal est refusé, pas la preuve. Surtout pas de défi : un
        // `WWW-Authenticate: Basic` ferait renvoyer le mot de passe en clair.
        this.#recordAuth(
          context,
          area,
          "auth.failure",
          "failure",
          "insecure_transport",
          null,
        );
        throw error;
      }
      this.#setChallenge(context, area); // la réponse 401 porte WWW-Authenticate
      // Credential PRÉSENTÉ mais invalide (l'acteur a échoué une preuve).
      this.#recordAuth(
        context,
        area,
        "auth.failure",
        "failure",
        "invalid_credentials",
        null,
      );
      throw error;
    }

    // Zero Trust : aucune preuve présentée dans une zone protégée → 401. Refus
    // par POLITIQUE (zone fermée), pas un échec de preuve → outcome `denied`.
    // Une NAVIGATION vers une zone qui porte `entryPoint` est conduite à la page
    // de connexion (302) au lieu du défi — c'est toujours un refus : même audit,
    // même erreur, donc même `onAuthFailure`.
    if (token === null) {
      if (!this.#redirectToEntryPoint(context, area)) {
        this.#setChallenge(context, area);
      }
      this.#recordAuth(
        context,
        area,
        "auth.denied",
        "denied",
        "no_credentials",
        null,
      );
      throw new AuthenticationError(
        `Authentication required for area "${area.name}"`,
      );
    }

    RequestContext.set("user", token.getUser());
    // Token complet dans l'ALS : l'autorisation (décorateurs @IsGranted, J7) et
    // le verrou de frame WS y lisent rôles/scopes/attributs — `user` seul ne
    // suffit pas (axe scopes ≠ rôles). Propagé sur tout le pipeline de la zone.
    RequestContext.set("token", token);
    // Identifiant lisible au DÉMONTAGE (journal d'audit, profileur), hors ALS.
    if (token.isAuthenticated()) {
      context.userIdentifier = token.getUserIdentifier();
    }

    // Défense en profondeur : seul l'anonymat EXPLICITE (authenticator
    // `anonymous` listé dans la zone) autorise un token non authentifié.
    if (!token.isAuthenticated() && token.type !== "anonymous") {
      this.#setChallenge(context, area);
      this.#recordAuth(
        context,
        area,
        "auth.denied",
        "denied",
        "unauthenticated",
        token.getUserIdentifier(),
      );
      throw new AuthenticationError(
        `Authentication required for area "${area.name}"`,
      );
    }
    // Succès (authentifié OU anonyme explicite) : AUCUNE émission — le hot-path
    // nominal reste muet (le volume n'est pas un signal d'audit). La trace
    // dev-only, elle, retient QUI est passé et PAR QUOI (radiographie).
    if (trace) {
      trace.outcome = token.isAuthenticated() ? "granted" : "anonymous";
      trace.user = token.getUserIdentifier();
      trace.roles = token.getRoles();
    }
    return context;
  }

  /**
   * Ouvre la trace de décision de la zone — **dev-only**, gratuit en production.
   *
   * L'allocation est conditionnée au témoin `context.profiling` (posé par le
   * HttpKernel quand le Profiler est actif, donc jamais en prod) : sur le
   * hot-path nominal, ceci coûte une lecture de booléen.
   *
   * @returns la trace fraîche (posée sur le context), ou `null` hors profiling.
   */
  #startTrace(context: ContextType): ISecurityTrace | null {
    if (!context.profiling) return null;
    const trace: ISecurityTrace = {
      authenticator: null,
      // Défaut fail-closed : tant qu'aucune sortie n'a tranché, la requête est
      // réputée refusée (une trace tronquée ne doit jamais se lire « passée »).
      outcome: "denied",
      reason: null,
      user: null,
      roles: null,
    };
    context.securityTrace = trace;
    return trace;
  }

  // Journalise un refus d'authentification de zone (cold-path : 401/429 only) —
  // helper DRY des 4 sorties d'échec de `handleSecurity`. Jamais appelé sur le
  // chemin de succès → 0 allocation sur le hot-path nominal. `recordAudit` est
  // no-op si l'audit est absent/désactivé. Activé, chaque refus est UNE ligne
  // d'audit : le store groupe ses écritures (un INSERT par tour de boucle), ce
  // qui ramène un refus au coût d'un appel réussi — mais le VOLUME écrit croît
  // avec le flot (une ligne par refus).
  #recordAuth(
    context: ContextType,
    area: ISecuredArea,
    action: string,
    outcome: "failure" | "denied",
    reason: string,
    actor: string | null,
  ): void {
    // Radiographie : le refus porte son MOTIF (dev-only ; `securityTrace` est
    // null en prod). `throttled` est un 429, pas un échec de preuve → il garde
    // sa propre issue plutôt que d'être aplati en `failure`.
    const trace = context.securityTrace;
    if (trace) {
      trace.outcome = reason === "throttled" ? "throttled" : outcome;
      trace.reason = reason;
      // L'acteur est connu quand une preuve a été présentée (credential rejeté,
      // token non authentifié) — sinon `null` (personne ne s'est annoncé).
      trace.user = actor;
    }
    recordAudit(this.container, {
      category: "auth",
      action,
      outcome,
      actor,
      resource: area.name,
      reason,
      ...readAuditContext(context),
    });
  }

  /**
   * Défense CSRF (P6 J5/étape 2) — branchée dans le pipeline HTTP de `@nodefony/http`
   * pour TOUTE requête (zone ou non), APRÈS le resolve (les marqueurs `@CsrfProtect`/
   * `@CsrfExempt` de la route sont disponibles). Trois rôles :
   *
   *  - **Émission** : sur une requête SÛRE vers une route `@CsrfProtect`, minte le
   *    synchronizer token (`context.csrfToken`) — HttpContext pose ensuite le cookie
   *    lisible `csrf-token`. Sinon, hot-path GET = retour immédiat (aucun en-tête lu).
   *  - **Étape 1 (globale)** : sur une mutation, défense Fetch Metadata / Origin
   *    (rejet cross-site même sur route publique). Skippée SEULEMENT par `@CsrfExempt`
   *    (webhook, auth par signature/clé). `bypassFirewall` ne l'en dispense PAS : il
   *    retire l'authentification, pas la provenance — les routes de connexion sont
   *    en bypass, et c'est précisément là qu'un formulaire tiers ouvrirait chez la
   *    victime une session sur le compte de l'attaquant (login CSRF, CWE-352). Un
   *    appel de serveur à serveur (canal arrière OIDC) ne porte ni `Sec-Fetch-Site`
   *    ni `Origin` : il passe toujours.
   *  - **Étape 2 (route décorée)** : sur une mutation `@CsrfProtect`, exige EN PLUS le
   *    synchronizer token (en-tête `x-csrf-token` ≡ cookie + HMAC valide).
   *
   * @throws CsrfError (403) — provenance tierce, ou synchronizer token absent/invalide.
   */
  enforceCsrf(context: ContextType): void {
    if (!this.#csrf) return; // désactivé, ou config invalide (handleSecurity gère le fail-closed)
    const ctx = context as {
      csrfProtect?: boolean;
      csrfExempt?: boolean;
      csrfToken?: string | null;
    };
    // Méthode sûre (GET/HEAD…) : pas de vérif CSRF (RFC 9110). On en profite pour
    // ÉMETTRE le synchronizer token si la route est `@CsrfProtect` (1× — déjà posé → skip).
    if (!Csrf.isStateChanging(context.method)) {
      if (ctx.csrfProtect && this.#csrfTokens && ctx.csrfToken == null) {
        ctx.csrfToken = this.#csrfTokens.issue();
      }
      return;
    }
    // Mutation explicitement exemptée (@CsrfExempt) → hors défense CSRF (auth conservée).
    if (ctx.csrfExempt) return;
    const headers = (
      context.request as { headers?: RequestHeaders } | undefined
    )?.headers;
    // Étape 1 — défense globale (Fetch Metadata d'abord, repli Origin/Referer).
    this.#csrf.enforce({
      method: context.method,
      secFetchSite: headerValue(headers, "sec-fetch-site"),
      origin: headerValue(headers, "origin"),
      referer: headerValue(headers, "referer"),
      // Host BRUT avec port (`URL.host` du fallback inclut le port) — `:authority`
      // en HTTP/2, `context.domain` n'est qu'un fallback (hostname sans port).
      host:
        headerValue(headers, "host") ??
        headerValue(headers, ":authority") ??
        (context as { domain?: string }).domain,
    });
    // Étape 2 — synchronizer token EN PLUS sur les routes `@CsrfProtect`.
    if (ctx.csrfProtect && this.#csrfTokens) {
      const ok = this.#csrfTokens.verify(
        headerValue(headers, "x-csrf-token"),
        requestCookie(context, "csrf-token"),
      );
      if (!ok) throw new CsrfError("Missing or invalid CSRF token");
    }
  }

  /**
   * Politique CORS (P6 J5) — appelée par `HttpKernel.handleHttp()`
   * (`http-kernel.ts:1169`), en TÊTE du pipeline : avant le routing, avant le parse
   * du corps, donc bien avant `handleFrontController` et le firewall. Un preflight
   * n'a pas de route déclarée — router d'abord lèverait un 405.
   * Pose les en-têtes `Access-Control-*` et **court-circuite le
   * preflight** `OPTIONS` en `204` (le preflight ne porte jamais de credentials,
   * Fetch Standard → il ne doit ni router ni s'authentifier). No-op hors requête
   * cross-origin (pas d'`Origin`), CORS désactivé, ou réponse non-HTTP (WS).
   *
   * @returns `204` si la requête est un preflight (l'appelant court-circuite la
   *   réponse), sinon `undefined` (la requête réelle suit le pipeline normal).
   */
  handleCors(context: ContextType): number | undefined {
    if (!this.#cors) return undefined;
    const headers = (
      context.request as { headers?: RequestHeaders } | undefined
    )?.headers;
    const origin = headerValue(headers, "origin");
    if (!origin) return undefined; // requête same-origin / non-navigateur
    const response = (context as { response?: IHeaderCapableResponse | null })
      .response;
    if (typeof response?.setHeader !== "function") return undefined; // WS : pas d'en-têtes HTTP

    const isPreflight =
      context.method?.toUpperCase() === "OPTIONS" &&
      headerValue(headers, "access-control-request-method") !== undefined;

    const corsHeaders = isPreflight
      ? this.#cors.preflightHeaders(origin)
      : this.#cors.actualHeaders(origin);
    // Origine non autorisée → corsHeaders null : aucun en-tête posé (réponse non
    // partageable, le navigateur bloque — 0 fuite). Le preflight reste court-circuité.
    if (corsHeaders) {
      for (const name in corsHeaders) {
        const value = corsHeaders[name];
        if (value !== undefined) response.setHeader(name, value);
      }
    }
    return isPreflight ? 204 : undefined;
  }

  /**
   * Le revalidateur de l'identité de la requête courante, pour une connexion
   * longue qui la gardera (flux SSE). Même règle, même store de jetons que les
   * sockets WebSocket — un transport qui en aurait une autre serait celui
   * qu'un attaquant prendrait pour survivre à sa révocation.
   *
   * @returns `null` pour un anonyme ; sinon la fonction qui re-valide.
   */
  currentRevalidator(): ((nowMs?: number) => Promise<boolean>) | null {
    this.#longLivedRevalidation ??= new FirewallRealtimeAuthenticator(
      () => this.container?.get<IRealtimeRevocationStore>("tokenStore") ?? null,
    );
    return this.#longLivedRevalidation.currentRevalidator();
  }

  /**
   * En-têtes de sécurité APPLICATIFS (P6 J5) — CSP, Referrer-Policy, isolation
   * cross-origin (COOP/COEP/CORP), Origin-Agent-Cluster, Permissions-Policy.
   * Appelé par la réponse juste avant son `writeHead`, une fois son type fixé :
   * la politique suit ce type (ADR-0024 §C11). Complète le socle transport de
   * `@nodefony/http` (nosniff/frame/HSTS) SANS le ré-émettre. No-op si désactivé
   * ou réponse non-HTTP (WS).
   *
   * En-têtes constants = table figée pré-calculée au boot (0 alloc/concat). Le CSP
   * nonce/req ajoute 1 `join` + 1 `setHeader`, sur un document seulement.
   *
   * @param context - contexte de la réponse.
   * @param contentType - `Content-Type` de la réponse ; `null` = sans contenu ;
   *   omis = type inconnu, servi comme un document (politique complète).
   * @param servedAsFile - le corps est servi tel quel (fichier statique,
   *   relais) : aucun gabarit ne l'a écrit, il ne peut pas porter de nonce. Un
   *   document reçoit alors la politique sans nonce ni `'strict-dynamic'`
   *   (ADR-0024 §C1) ; les autres types n'en changent pas.
   */
  applySecurityHeaders(
    context: ContextType,
    contentType?: string | null,
    servedAsFile = false,
  ): void {
    let sh = this.#securityHeaders;
    if (!sh) return;
    const response = (context as { response?: IHeaderCapableResponse | null })
      .response;
    if (typeof response?.setHeader !== "function") return;
    // CORP par chemin (`headers.corpByPath`) : le chemin n'est lu que si une
    // surcharge existe ; tables composées au démarrage, aucune allocation.
    const overrides = this.#corpByPath;
    if (overrides !== null) {
      const pathname = pathnameOf(context.request);
      if (pathname !== null) {
        for (const override of overrides) {
          if (pathname.startsWith(override.prefix)) {
            sh = override.headers;
            break;
          }
        }
      }
    }
    // CSP per-route (`@Csp`, P6) : directives additionnelles posées par le Resolver
    // sur le contexte au match (`null` = cas courant → 0 composition). Le merge
    // n'est payé QUE sur ces routes.
    const extra = (context as { cspDirectives?: CspFragment | null })
      .cspDirectives;
    // Page servie en `https` (proxy de confiance compris) : la politique garde
    // `upgrade-insecure-requests` ; en clair, elle la perd (ADR-0024 §C6). Un
    // champ lu, la variante est composée au démarrage.
    const tls = context.scheme === "https";
    // Validées au démarrage (`SecurityHeaders`), nonce tiré du CSPRNG en
    // base64, sources `@Csp` contrôlées par `assertCspFragment` : rien à
    // revalider par réponse — Node le fait une fois, au `writeHead`.
    // Défauts : une valeur que l'application a posée elle-même gagne.
    const validated = typeof response.setDefaultHeader === "function";
    // Portée (ADR-0024 §C11) : la politique suit le type de la réponse. Une
    // route `@Csp` garde SA politique quel que soit le type — ce que
    // l'application écrit n'est jamais réduit (un `frame-ancestors` sur un PDF).
    if (extra == null) {
      const kind = responseKindOf(contentType);
      if (kind !== "document" || servedAsFile) {
        // Table figée, sans nonce : le CSPRNG n'est pas sollicité.
        const table =
          kind === "document"
            ? sh.headersForServedFile(tls)
            : sh.headersForResource(kind, tls);
        for (const name in table) {
          const value = table[name];
          if (value === undefined) continue;
          if (validated) response.setDefaultHeader?.(name, value);
          else response.setHeader(name, value);
        }
        return;
      }
    }
    // En-têtes constants (Referrer/COOP/… + CSP statique si pas de nonce) — figés.
    // Une route `@Csp` sans nonce pose SA politique plus bas : la table sans CSP
    // évite d'écrire l'en-tête deux fois (~0,7 µs par écriture).
    const headers = sh.headersFor(tls, extra != null && !sh.hasNonce);
    for (const name in headers) {
      const value = headers[name];
      if (value === undefined) continue;
      if (validated) response.setDefaultHeader?.(name, value);
      else response.setHeader(name, value);
    }
    // CSP nonce/req (étape B) : LIRE `context.cspNonce` génère le nonce PARESSEUSEMENT
    // et le mémoïse → le `<script nonce="X">` rendu ensuite par le controller lit la
    // MÊME valeur. Posé seulement si le CSP porte `{{nonce}}` (sinon `hasNonce`=false
    // → 0 génération crypto). Antérieur au `writeHead`.
    let csp: string | null = null;
    if (sh.hasNonce) {
      const nonce = (context as { cspNonce: string }).cspNonce;
      csp = extra ? sh.cspForExtra(nonce, extra, tls) : sh.cspFor(nonce, tls);
    } else if (extra) {
      // CSP statique + extra de route → recompose (la boucle a pris la table sans
      // CSP : écriture unique). Pas de nonce ici (param ignoré par cspForExtra).
      csp = sh.cspForExtra("", extra, tls);
    }
    if (csp !== null) {
      if (validated)
        response.setDefaultHeader?.("Content-Security-Policy", csp);
      else response.setHeader("Content-Security-Policy", csp);
    }
    // Un document signé ne se partage pas : resservi par un cache partagé, son
    // nonce le serait à tous les visiteurs, et la CSP ne protégerait plus rien.
    // `private` l'interdit aux caches partagés ; `no-cache` fait redemander la
    // page par le navigateur sans la sortir du cache de navigation (retour
    // arrière). Défaut seulement : un `Cache-Control` écrit par l'application gagne.
    if (sh.hasNonce) {
      if (validated)
        response.setDefaultHeader?.(
          "Cache-Control",
          NONCED_DOCUMENT_CACHE_CONTROL,
        );
      else response.setHeader("Cache-Control", NONCED_DOCUMENT_CACHE_CONTROL);
    }
  }

  /**
   * Déclare des directives CSP additionnelles pour `moduleName` (cf `IFirewall`).
   * No-op si les en-têtes applicatifs sont désactivés (pas de CSP à étendre).
   * Recompose `#securityHeaders` (merge + re-split nonce) — hors hot-path.
   */
  registerCspOrigins(moduleName: string, declared: CspFragment): void {
    // Avant `#build` (`onBoot`), la contribution est validée puis RANGÉE : la
    // composition de la politique la reprendra. L'ordre des écouteurs de
    // `onBoot` ne décide donc de rien. Après, sans en-têtes applicatifs, il n'y
    // a pas de politique à étendre.
    const config = this.#config;
    if (config !== null && this.#securityHeaders === null) return;
    // Contribution MALFORMÉE (une source qui fabriquerait une directive ou une
    // seconde politique) : IGNORÉE en entier — la politique reste celle d’avant,
    // plus stricte. L’application démarre : la faute est celle du module, que
    // son auteur ne peut pas corriger.
    try {
      assertCspFragment(declared, moduleName);
    } catch (error) {
      this.log(
        `CSP : contribution de ${moduleName} IGNORÉE — ${
          error instanceof Error ? error.message : String(error)
        }`,
        "ERROR",
      );
      return;
    }
    // Source trop large : RETIRÉE avant d’être rangée (moindre privilège),
    // l’application démarre — l’avertissement nomme le module, seul à savoir
    // pourquoi il l’a déclarée. L’application garde la main : sa propre config
    // et ses `@Csp` ne passent pas par ce filtre.
    const { fragment, dropped } = withoutOverbroadSources(declared);
    for (const [directive, source] of dropped) {
      this.log(
        `CSP : « ${source} » déclarée par ${moduleName} dans ${directive} ouvre la directive à n’importe quel contenu — RETIRÉE de la politique ; déclarer l’origine exacte.`,
        "WARNING",
      );
    }
    const fragments = (this.#cspFragments ??= new Map<string, CspFragment>());
    if (config === null) {
      fragments.set(moduleName, fragment);
      return;
    }
    const previous = fragments.get(moduleName);
    // Toujours depuis la base, avec TOUS les fragments : une directive ajoutée
    // hérite de son repli tel que les autres modules l'ont complété. Fusionner
    // sur la politique déjà composée figerait cet héritage au premier arrivé.
    // Un fragment refusé laisse l'état intact.
    fragments.set(moduleName, fragment);
    try {
      this.#rebuildSecurityHeaders();
    } catch (error) {
      if (previous === undefined) fragments.delete(moduleName);
      else fragments.set(moduleName, previous);
      throw error;
    }
    this.#warnInertScriptSources(moduleName, fragment);
  }

  /**
   * Le noyau HTTP a recalculé ses en-têtes de transport (édition à chaud de sa
   * config) : la politique suit `frameOptions`, qui pilote aussi
   * `frame-ancestors` (ADR-0024 §C5). Hors chemin chaud.
   */
  onTransportHeadersChanged(): void {
    if (!this.#securityHeaders || !this.#config) return;
    const base = this.#composeCspBase(this.#config.headers.csp);
    if (base === this.#cspBase) return;
    this.#cspBase = base;
    this.#rebuildSecurityHeaders();
  }

  /**
   * Politique de base : la config, complétée de `frame-ancestors` dérivé de ce
   * que le noyau HTTP émet en `X-Frame-Options`. Lu chez l’émetteur, par son
   * contrat d’introspection ; sans noyau HTTP, rien n’est dérivé.
   */
  #composeCspBase(csp: string): string {
    const emitted = this.#emittedTransportHeaders();
    const framed = emitted
      ? withFrameAncestors(csp, emitted.frameOptions)
      : csp;
    // Une application qui déclare son collecteur, dans sa politique ou par
    // `headers.cspSources`, garde le sien.
    const ownCollector = this.#appCspSources?.some((fragment) =>
      Object.entries(fragment).some(
        ([name, sources]) =>
          sources.length > 0 && /^report-(?:uri|to)$/i.test(name),
      ),
    );
    if (this.#cspReportUrl === null || ownCollector) {
      this.#reportingEndpoints = null;
      return framed;
    }
    const reported = withViolationReports(
      framed,
      this.#cspReportUrl,
      CSP_REPORT_GROUP,
    );
    this.#reportingEndpoints = reported.added
      ? `${CSP_REPORT_GROUP}="${this.#cspReportUrl}"`
      : null;
    return reported.csp;
  }

  /**
   * Lit `headers.cspReport` : `true` = la route du framework, une chaîne = le
   * collecteur de l’application, `false` = aucun rapport. Une URL qu’un en-tête
   * ne peut pas porter est RETIRÉE et dite (ADR-0024 C0 : une faute de
   * configuration de sécurité n’empêche pas le démarrage).
   */
  #validatedCspReportUrl(value: boolean | string): string | null {
    if (value === false) return null;
    if (value === true) return CSP_REPORT_PATH;
    const problem = reportUrlProblem(value);
    if (problem === null) return value;
    this.log(
      `CSP : headers.cspReport « ${value.slice(0, 120)} » IGNORÉE — ${problem} ; aucun rapport de violation demandé.`,
      "ERROR",
    );
    return null;
  }

  /**
   * Dit, une fois, les sources de scripts d'un module que `'strict-dynamic'`
   * rend inertes (cf `findInertScriptSources`) : gardées pour un navigateur
   * CSP2, elles n'ouvrent rien aux autres — le module doit charger son script
   * depuis un script signé.
   *
   * @param moduleName - module qui a déclaré le fragment
   * @param fragment - fragment retenu (sources trop larges déjà retirées)
   */
  #warnInertScriptSources(moduleName: string, fragment: CspFragment): void {
    const { base, fragments } = this.#cspParts();
    const merged = mergeCspFragments(base, fragments);
    // Sans nonces, la politique ENVOYÉE peut avoir perdu `'strict-dynamic'` :
    // même retrait que l'envoi, sinon un hôte actif serait dit inerte.
    const sent = this.#config?.headers.cspNonces
      ? merged
      : purgeNonceForDocument(merged);
    for (const [directive, source] of findInertScriptSources(fragment, sent)) {
      this.log(
        `CSP : « ${source} » déclarée par ${moduleName} dans ${directive} est INERTE sous 'strict-dynamic' (navigateurs CSP3) — conservée pour CSP2 ; charger ce script depuis un script signé.`,
        "WARNING",
      );
    }
  }

  /**
   * Valide les contributions nommées de `headers.cspSources`, une fois. Une
   * contribution malformée est IGNORÉE et dite (l'application démarre, plus
   * stricte) ; une source ouverte à tout hôte est GARDÉE — choix écrit par
   * l'application, comme sa politique — et dite.
   *
   * @param declared - contributions par nom
   * @returns les fragments retenus, ou `null` s'il n'y en a aucun
   */
  #validatedAppCspSources(
    declared: Readonly<Record<string, CspFragment>>,
  ): CspFragment[] | null {
    let kept: CspFragment[] | null = null;
    for (const [name, fragment] of Object.entries(declared)) {
      try {
        assertCspFragment(fragment, name);
      } catch (error) {
        this.log(
          `CSP : headers.cspSources.${name} IGNORÉE — ${
            error instanceof Error ? error.message : String(error)
          }`,
          "ERROR",
        );
        continue;
      }
      for (const [directive, source] of withoutOverbroadSources(fragment)
        .dropped) {
        this.log(
          `CSP : « ${source} » dans headers.cspSources.${name} (${directive}) ouvre la directive à n’importe quel contenu — conservée (choix de la configuration) ; préférer une origine exacte.`,
          "WARNING",
        );
      }
      (kept ??= []).push(fragment);
    }
    return kept;
  }

  /**
   * En-têtes de transport que le noyau HTTP ÉMET, lus par son contrat
   * d’introspection, jamais par ses champs internes : `security` ne dépend pas
   * de la mécanique de cache du kernel HTTP, seulement de ce qu’il déclare.
   *
   * @returns les valeurs émises, `undefined` sans noyau HTTP au conteneur.
   */
  #emittedTransportHeaders(): ITransportSecurityHeaders | undefined {
    const httpKernel = this.container?.get("HttpKernel") as
      | { describeTransportSecurityHeaders?: () => ITransportSecurityHeaders }
      | undefined;
    return httpKernel?.describeTransportSecurityHeaders?.();
  }

  /** Retire les directives CSP de `moduleName` et recompose si nécessaire. */
  unregisterCspOrigins(moduleName: string): void {
    if (!this.#cspFragments?.delete(moduleName)) return;
    this.#rebuildSecurityHeaders();
  }

  /**
   * Reconstruit `SecurityHeaders` depuis le CSP de base mergé avec les fragments
   * enregistrés. Appelé UNIQUEMENT au (dé)enregistrement d'un module (jamais par
   * requête) → parse/merge/serialize amortis hors hot-path. Repart toujours de
   * `headers.csp` (base) → idempotent (pas de merge sur du déjà-mergé).
   */
  #rebuildSecurityHeaders(): void {
    const headers = this.#config?.headers;
    if (!headers) return;
    const cspParts = this.#cspParts();
    // Sans contribution, la politique reste telle qu'ÉCRITE : la fusion en
    // normaliserait les blancs, et tairait un caractère qu'un en-tête refuse.
    const csp =
      cspParts.fragments.length > 0
        ? mergeCspFragments(cspParts.base, cspParts.fragments)
        : cspParts.base;
    this.#installSecurityHeaders({ ...headers, csp, cspParts });
  }

  /**
   * La politique de base et tout ce qui s'y ajoute : sources de l'application,
   * puis modules. Politique vide (`csp: ""`, posée au proxy) : rien ne s'y
   * ajoute, sinon une contribution en rallumerait une seconde.
   */
  #cspParts(): ICspParts {
    const base = this.#cspBase;
    if (base.trim() === "") return { base, fragments: [] };
    return {
      base,
      fragments: [
        ...(this.#appCspSources ?? []),
        ...(this.#cspFragments?.values() ?? []),
      ],
    };
  }

  /**
   * Pose la table des en-têtes applicatifs ET celles des chemins à CORP
   * propre (`headers.corpByPath`) : mêmes options, seule la valeur de CORP
   * change, une table par valeur distincte — partagée par ses préfixes.
   */
  #installSecurityHeaders(
    headers: ConstructorParameters<typeof SecurityHeaders>[0],
  ): void {
    const main = this.#newSecurityHeaders(headers);
    this.#securityHeaders = main;
    const byPath = this.#config?.headers.corpByPath;
    if (byPath === undefined) {
      this.#corpByPath = null;
      return;
    }
    const byValue = new Map<string, SecurityHeaders>();
    const overrides: ICorpOverride[] = [];
    for (const [prefix, corp] of Object.entries(byPath)) {
      let table = corp === headers.corp ? main : byValue.get(corp);
      if (table === undefined) {
        table = this.#newSecurityHeaders({ ...headers, corp });
        byValue.set(corp, table);
      }
      overrides.push({ prefix, headers: table });
    }
    overrides.sort((a, b) => b.prefix.length - a.prefix.length);
    this.#corpByPath = overrides.length > 0 ? overrides : null;
  }

  /**
   * Construit la table des en-têtes applicatifs, branchée sur le journal : un
   * `@Csp` de route hors grammaire est IGNORÉ (politique de base servie) et dit.
   */
  #newSecurityHeaders(
    headers: ConstructorParameters<typeof SecurityHeaders>[0],
  ): SecurityHeaders {
    return new SecurityHeaders(
      { ...headers, reportingEndpoints: this.#reportingEndpoints },
      (error) => {
        this.log(
          `CSP : directives @Csp d’une route IGNORÉES, la politique de base est servie — ${
            error instanceof Error ? error.message : String(error)
          }`,
          "ERROR",
        );
      },
    );
  }

  /**
   * Exécute la chaîne d'authenticators de la zone selon son `mode`.
   *
   * `first` : le premier dont `supports()` est vrai authentifie — un credential
   * PRÉSENTÉ mais invalide échoue immédiatement (jamais de fallback silencieux
   * vers le maillon suivant). Aucune preuve présentée → `null`.
   *
   * `all` : tous les maillons doivent supporter ET authentifier (MFA) ; le
   * DERNIER token porte l'identité. Une preuve manquante = 401.
   *
   * @param trace - radiographie dev-only ; reçoit le NOM du maillon qui a
   *   résolu l'identité (`null` en prod → aucune écriture).
   * @returns le token accepté, ou `null` si aucune preuve n'a été présentée.
   * @throws AuthenticationError (401) — credential invalide ou preuve manquante
   *   (mode `all`). Toute erreur interne est logguée ERROR puis wrappée 401
   *   fail-closed (rien ne fuite au client).
   */
  async #authenticate(
    context: ContextType,
    area: ISecuredArea,
    trace: ISecurityTrace | null = null,
  ): Promise<IToken | null> {
    let token: IToken | null = null;
    for (const name of area.authenticators) {
      const authenticator = this.#authenticators?.get(name);
      if (!authenticator) {
        // Filet runtime (la validation boot rend ce cas quasi impossible) :
        // un maillon manquant ne doit JAMAIS laisser passer.
        this.log(`authenticator "${name}" not registered`, "ERROR");
        throw new AuthenticationError(
          `Authentication required for area "${area.name}"`,
        );
      }
      if (!authenticator.supports(context)) {
        if (area.mode === "first") continue; // pas de credential pour ce maillon
        // mode "all" : chaque preuve est obligatoire.
        throw new AuthenticationError(
          `Authentication required for area "${area.name}"`,
        );
      }
      const created = await authenticator.createToken(context);
      let authenticated: IToken;
      try {
        authenticated = await authenticator.authenticate(created);
      } catch (error) {
        await authenticator.onFailure(context, error as Error);
        if (error instanceof StaleSessionError && area.mode === "first") {
          // Une session PÉRIMÉE n'est pas une preuve fausse : c'est un état
          // que `onFailure` vient de détruire (serveur + cookie). On poursuit
          // comme si aucune session n'avait été présentée — l'anonyme passe
          // sur une zone qui l'admet, une zone fermée retombe sur « aucune
          // preuve » (page de connexion, ou 401 avec défi). Sans ce repli, le
          // navigateur renvoyait la session morte à chaque requête et chaque
          // page lui répondait 401, sans issue.
          this.log(
            `session périmée purgée (area "${area.name}", authenticator "${name}") — la requête continue sans elle`,
            "WARNING",
          );
          continue;
        }
        if (error instanceof AuthenticationError) {
          this.log(
            `authentication failed (area "${area.name}", authenticator "${name}")`,
            "WARNING",
          );
          throw error;
        }
        if (error instanceof ThrottledError) {
          // Backoff NIST actif : remonte tel quel (429 + Retry-After posé par
          // handleSecurity) — surtout pas wrappé en 401 générique.
          this.log(
            `login throttled (area "${area.name}", authenticator "${name}", retry in ${error.retryAfterS}s)`,
            "WARNING",
          );
          throw error;
        }
        if (error instanceof UnverifiableTokenError) {
          // Le jeton n'est ni valide ni invalide : rien n'a PU le vérifier
          // (aucun vérificateur posé, émetteur injoignable). L'aplatir en 401
          // enverrait le porteur renouveler en boucle un jeton parfaitement
          // bon, et rangerait une panne de dépendance dans la statistique des
          // échecs d'authentification. Signal ops complet, 503 au client.
          // La cause technique vit dans `detail` et NON dans le message, qui
          // est rendu au client : elle doit être journalisée explicitement.
          this.log(
            `token unverifiable (area "${area.name}", authenticator "${name}") — ` +
              (error.detail ?? "cause non renseignée"),
            "ERROR",
          );
          this.log(error, "ERROR");
          throw error;
        }
        // Erreur INTERNE (source d'identité down, câblage) : signal ops complet
        // côté serveur, 401 générique côté client (fail-closed, zéro fuite).
        this.log(error, "ERROR");
        throw new AuthenticationError("Authentication failed");
      }
      await authenticator.onSuccess(context, authenticated);
      // Radiographie : le maillon qui a RÉELLEMENT résolu l'identité (en mode
      // `all`, le dernier — c'est lui qui la porte, cf ci-dessous).
      if (trace) trace.authenticator = name;
      if (area.mode === "first") return authenticated;
      token = authenticated; // mode "all" : le dernier porte l'identité
    }
    return token;
  }

  /**
   * Pose la redirection vers la page de connexion de la zone, quand la requête
   * refusée est la navigation d'un navigateur. Cold path (refus seulement).
   *
   * La réponse est seulement MARQUÉE (`302` + `Location`) : le refus continue
   * de remonter, et http rend une réponse déjà redirigée telle quelle au lieu
   * d'un 401. Capability check : un contexte sans `redirect` (WebSocket) garde
   * son refus.
   *
   * @returns `true` si la redirection est posée
   */
  #redirectToEntryPoint(context: ContextType, area: ISecuredArea): boolean {
    if (area.entryPoint === undefined || !("redirect" in context)) return false;
    const request = context.request;
    const header = (name: "accept" | "sec-fetch-mode"): string | undefined => {
      const value: unknown = request.headers[name];
      return typeof value === "string" ? value : undefined;
    };
    const location = entryPointLocation(area.entryPoint, {
      method: request.method,
      accept: header("accept"),
      fetchMode: header("sec-fetch-mode"),
      path: request.url.pathname + request.url.search,
    });
    if (location === null) return false;
    context.redirect(location, 302);
    return true;
  }

  // Pose le challenge WWW-Authenticate (RFC 9110 §11 : tout 401 DOIT en porter un)
  // du premier authenticator de la zone qui en déclare. Cold path (401 only).
  // Capability check : une réponse WS n'a pas d'en-têtes (le close code suffit).
  #setChallenge(context: ContextType, area: ISecuredArea): void {
    const response = (context as { response?: IHeaderCapableResponse | null })
      .response;
    if (typeof response?.setHeader !== "function") return;
    for (const name of area.authenticators) {
      // La zone est passée : le défi RFC 9728 nomme la RESSOURCE, et l'instance
      // est partagée entre toutes les zones qui listent ce nom.
      const challenge = this.#authenticators?.get(name)?.challenge?.(area);
      if (challenge) {
        response.setHeader("WWW-Authenticate", challenge);
        return;
      }
    }
    // Aucun authenticator de la zone ne déclare de défi (session seule, ou un
    // authenticator applicatif) : un 401 DOIT en porter un quand même (RFC 9110
    // §15.5.2). Un schéma que le navigateur ne connaît pas n'ouvre aucune
    // fenêtre de connexion — seuls Basic, Digest et Negotiate en ouvrent.
    response.setHeader("WWW-Authenticate", SESSION_AUTH_CHALLENGE);
  }

  override log(
    pci: unknown,
    severity?: Severity,
    msgid?: Msgid,
    msg?: Message,
  ): Pdu {
    if (!msgid) {
      // Couleur gatée au boot (logColor) → msgid brut "FIREWALL" hors TTY (JSONL
      // queryable + pipe prod propres) ; cyan sur terminal interactif.
      msgid = logColor.cyan("FIREWALL");
    }
    return super.log(pci, severity, msgid, msg);
  }
}

export default Firewall;
export { Firewall };

/**
 * La liste `base` complétée des entrées de `extra` qu'elle ne porte pas encore
 * — comparaison sans casse (les noms d'en-têtes et de méthodes HTTP ne
 * distinguent pas la casse) ; l'ordre et l'écriture de `base` sont gardés.
 *
 * @param base - la liste de la configuration.
 * @param extra - les entrées à garantir.
 * @returns la liste complétée et les entrées ajoutées.
 */
function withMissing(
  base: readonly string[],
  extra: readonly string[],
): { list: string[]; added: string[] } {
  const known = new Set(base.map((entry) => entry.toLowerCase()));
  const added = extra.filter((entry) => !known.has(entry.toLowerCase()));
  return { list: [...base, ...added], added };
}
