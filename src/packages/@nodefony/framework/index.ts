import path from "node:path";
import {
  Kernel,
  Module,
  services,
  GcScheduler,
  AUTO_STORE,
  EMPTY_INFRA,
  resolveAutoStore,
  resolveExplicitStore,
  storeConnectivity,
  durableStoreRemedy,
  readStoreLocation,
  readStoreConnector,
  cleartextResourceNotice,
} from "nodefony";
import type { IIdempotencyStore } from "nodefony";
import type { IAdminBroker } from "./nodefony/interfaces/IAdminBroker";
import config from "./nodefony/config/config";
import type {
  IFrameworkConfigInput,
  IFrameworkConfig,
} from "./nodefony/config/config";
import {
  defineFrameworkConfig,
  frameworkConfigJsonSchema,
} from "./nodefony/config/defineModuleConfig";
import {
  getIdempotencyStoreFactory,
  registerIdempotencyStore,
  listIdempotencyStores,
  listIdempotencyBackends,
} from "./nodefony/src/idempotencyStoreRegistry";
import {
  RedisIdempotencyStore,
  type RedisIdempotencyClientLike,
} from "./nodefony/src/RedisIdempotencyStore";
import { scheduleIdempotencyGc } from "./nodefony/src/idempotencyGc";
import Router, {
  FRAMEWORK_ROUTER,
  isFrameworkRouter,
} from "./nodefony/service/router";
import Route from "./nodefony/src/Route";
import Controller, { configureFileServing } from "./nodefony/src/Controller";
import {
  API_SCOPE_CATALOG,
  collectDeclaredApiScopes,
} from "./nodefony/src/scopeCatalog";
import ResourceController from "./nodefony/src/ResourceController";
import Resolver from "./nodefony/src/Resolver";
import AdminBroker from "./nodefony/service/AdminBroker";
import MemoryIdempotencyStore from "./nodefony/service/IdempotencyStore";
import AdminApiController from "./nodefony/controller/AdminApiController";
import SessionAuthController, {
  mountSessionAuthRoutes,
} from "./nodefony/controller/SessionAuthController";
import LoginPageController, {
  mountLoginPage,
} from "./nodefony/controller/LoginPageController";
import TokenAuthController, {
  mountTokenAuthRoutes,
} from "./nodefony/controller/TokenAuthController";
import IssuerMetadataController, {
  mountIssuerMetadataRoutes,
  type IIssuerPublisher,
} from "./nodefony/controller/IssuerMetadataController";
import ProtectedResourceMetadataController, {
  mountProtectedResourceRoutes,
  protectedResourceRoutePaths,
  collectProtectedResources,
} from "./nodefony/controller/ProtectedResourceMetadataController";
import WebAuthnController, {
  mountWebAuthnRoutes,
} from "./nodefony/controller/WebAuthnController";
import OAuth2Controller, {
  mountOAuth2Routes,
} from "./nodefony/controller/OAuth2Controller";
import CspReportController, {
  mountCspReportRoute,
} from "./nodefony/controller/CspReportController";
import BenchController, {
  mountBenchRoutes,
} from "./nodefony/controller/BenchController";
import ApiKeyController, {
  mountApiKeyRoutes,
} from "./nodefony/controller/ApiKeyController";
import TotpController, {
  mountTotpRoutes,
} from "./nodefony/controller/TotpController";
import { createKernelAdminApi } from "./nodefony/src/KernelAdminApi";
import { createFrameworkAdminApi } from "./nodefony/src/FrameworkAdminApi";
import { buildPlaygroundSnapshot } from "./nodefony/src/PlaygroundAdminApi";
import { createSyslogAdminApi } from "./nodefony/src/SyslogAdminApi";
import Eta from "./nodefony/service/Eta";

import {
  controllers,
  route,
  controller,
  Get,
  Post,
  Put,
  Delete,
  Patch,
  Options,
  Head,
  All,
  Domain,
  BypassFirewall,
  IsGranted,
  RequireScope,
  RequireAuthentication,
  Anonymous,
  Csp,
  CsrfProtect,
  CsrfExempt,
  Idempotent,
  CurrentUser,
  Scope,
  UseSession,
  HttpCode,
  Header,
  Redirect,
  Param,
  Body,
  Query,
  Headers,
  Cookie,
  Session,
  Req,
  Res,
  UploadedFile,
  UploadedFiles,
  routeExpectsBodyStream,
  buildContextParamArgs,
  getParamArgsMeta,
  getRouteSchema,
  routeHasOwnGuard,
} from "./nodefony/decorators/routerDecorators";
export type { IHttpMethodDecorator } from "./nodefony/decorators/routerDecorators";
// Routes typées et validées par un schéma (ADR-0018) : la validation est
// publiée seule pour être rejouée hors du Resolver (actions temps réel).
export { validateRouteInput } from "./nodefony/src/routeSchema";
export { contentDisposition } from "./nodefony/src/Controller";
// Plages d'octets (RFC 9110 §14) : l'analyseur de `Range` que suivent
// `renderMediaStream` et `renderBytes`, pour qui répond hors d'un contrôleur.
export { parseByteRange } from "./nodefony/src/byteRange";
export type { IByteRange, ByteRangeOutcome } from "./nodefony/src/byteRange";
// Critère UNIQUE du « développement » : un module qui monte un outil réservé
// au développement (aperçu, sonde) suit le même verdict que le framework.
export { isDevelopment } from "./nodefony/src/singletonGuard";
export type {
  IRouteSchema,
  RouteInput,
  RoutePart,
  RawRouteInput,
  RawRouteParams,
  RawRouteQuery,
  RawRouteHeaders,
} from "./nodefony/src/routeSchema";

// ── Driver d'idempotence DISTRIBUÉ `redis` (builtin) ─────────────────────────
// Enregistré AU CHARGEMENT du module framework (toujours présent), calqué sur la
// registration des drivers backplane dans `@nodefony/realtime/index.ts`. Le
// framework POSSÈDE l'adaptateur Redis (le store vit ici) et résout le service
// `redis` par NOM dans le container — couplage STRUCTUREL, AUCUNE dépendance
// directe à `@nodefony/redis` (0 cycle), exactement comme `RedisBackplane` consomme
// `getClient("publish"/"subscribe")`. La SÉLECTION se fait par config
// (`idempotency.store: "redis"`) ; la CONNEXION vit dans `@nodefony/redis`.
// Appelé SEULEMENT si `idempotency.store === "redis"` (cf onKernelBoot) →
// **fail-loud** si redis demandé mais absent (jamais de dédup silencieuse en
// cluster = double-effet ; ≠ realtime fail-soft, car le risque diffère).
registerIdempotencyStore("redis", (ctx) => {
  const redis = ctx.module.kernel?.container?.get("redis") as
    | {
        getClient(name: string): unknown;
        /** Cloison des clés par application — absente sur un module antérieur. */
        keyPrefix?(base: string): string;
      }
    | undefined;
  if (!redis) {
    throw new Error(
      `the @nodefony/redis module is not loaded ` +
        `(add use("@nodefony/redis") in nodefony.config.ts)`,
    );
  }
  return new RedisIdempotencyStore(
    () =>
      (redis.getClient("main") ?? null) as RedisIdempotencyClientLike | null,
    undefined,
    undefined,
    // Cloison par application : deux applications sur un même Redis ne doivent
    // pas partager l'espace des clés d'idempotence. Le risque y dépasse la
    // lecture — une clé partagée fait rendre à l'une la réponse mémorisée de
    // l'autre. `typeof` plutôt que `?.` : un module Redis antérieur n'a pas la
    // méthode, et l'application ne doit pas tomber pour autant.
    () =>
      typeof redis.keyPrefix === "function"
        ? redis.keyPrefix("nf:idem")
        : "nf:idem",
  );
});

// Augmente le registre de config des modules → `use("@nodefony/framework", { … })`
// propose les clés typées en complétion, et REFUSE une clé inconnue. Sans cette
// déclaration, `use()` retombe sur `Record<string, unknown>` : une clé mal
// orthographiée est retirée par Zod au boot, sans un mot.
declare module "nodefony" {
  interface NodefonyModuleConfig {
    "@nodefony/framework": IFrameworkConfigInput;
  }
}

@services([Router, Eta, AdminBroker, MemoryIdempotencyStore])
class Framework extends Module<IFrameworkConfig> {
  /** Balayage périodique du store d'idempotence SQL (drizzle) — `null` sinon. */
  #idempotencyGc: GcScheduler | null = null;
  /**
   * Store d'idempotence distribué (drizzle/redis) posé au container, retenu pour
   * rafraîchir sa `location` au `onKernelReady` (à `onKernelBoot` l'ORM n'est pas
   * encore connecté → `readStoreLocation` vide). `null` = repli mémoire (per-pod).
   */
  #idempotencyStore: IIdempotencyStore | null = null;

  constructor(kernel: Kernel) {
    super("framework", kernel, import.meta.url, config);
  }

  /** JSON Schema de la config framework → data plane admin (config riche Studio). */
  override configSchema(): unknown {
    return frameworkConfigJsonSchema();
  }

  /**
   * Phase `onRegister` : valide la config du module via le builder
   * ({@link defineFrameworkConfig}) AVANT que les `@services` (Router,
   * AdminBroker — qui lisent `module.options.router`/`.adminBroker`) ne soient
   * instanciés à `onBoot`. Une config invalide plante proprement ici avec un
   * message clair, plutôt qu'un `undefined.x` silencieux en runtime
   * (cf `feedback_config_validation_zod`). La config validée est ré-assignée à
   * `this.options` (matérialise les défauts, préserve `router`/`adminBroker`).
   */
  override async onKernelRegister(): Promise<this> {
    const validated = defineFrameworkConfig(
      (this.options as IFrameworkConfigInput | undefined) ?? {},
    );
    this.options = validated;
    configureFileServing(validated.fileServing);
    // Les droits que les routes exigent, lus par nom : security n'importe pas
    // ce module. Rien n'est parcouru tant que personne ne demande.
    this.set(API_SCOPE_CATALOG, { collect: collectDeclaredApiScopes });
    return this;
  }

  /**
   * Phase `onBoot` (après les `@services` à `onPreBoot` → le défaut mémoire
   * `idempotencyStore` est déjà enregistré, ET après l'`onPreBoot` des autres
   * modules → le service `redis` est résoluble) : si la config sélectionne un
   * store d'idempotence **distribué** (`idempotency.store` ≠ `memory`), le résout
   * via le registre et **override** le service `idempotencyStore` → toutes les
   * mutations (`@Idempotent` + data plane admin) dédupliquent cross-pod.
   *
   * **Politique en cas d'échec de résolution** (nom inconnu, ou store distribué
   * qui ne peut pas s'initialiser — ex. `idempotency.store="redis"` sans module
   * `@nodefony/redis`) :
   *  - **prod** → **fatal** (rethrow → le module framework est `critical` → boot
   *    avorté) : en cluster multi-pod, dégrader en silence vers le cache per-pod
   *    serait du double-effet non dédupliqué (cf « pas de dégradation silencieuse »).
   *  - **dev/test** (mono-pod) → **WARNING fort + fallback sur le cache mémoire**
   *    déjà en place : la dédup per-pod suffit hors cluster, et on ne casse PAS le
   *    framework (= le routeur) pour une option d'infra absente en local. Jamais
   *    silencieux (le WARNING annonce la dégradation).
   */
  override async onKernelBoot(): Promise<this> {
    const configured = (this.options as IFrameworkConfig).idempotency.store;
    let name = configured;
    let reason: string;
    if (name === AUTO_STORE) {
      // `auto` (défaut) = suivre l'infra déclarée (cache redis > database),
      // borné aux backends UTILISABLES (memory builtin @services + distribués) —
      // `listIdempotencyBackends()`, pas `listIdempotencyStores()` : inclure memory
      // permet à l'override global `NF_STORE=memory` de sélectionner le builtin (banc
      // de charge). Normal : memory n'est jamais une préférence, seulement le repli.
      const auto = resolveAutoStore(
        "ephemeral",
        this.kernel?.infra ?? EMPTY_INFRA,
        listIdempotencyBackends(),
        "memory",
        storeConnectivity(this.kernel),
      );
      name = auto.store;
      reason = auto.reason;
      this.log(`idempotency.store "auto" → "${name}" (${auto.reason})`, "INFO");
    } else {
      ({ store: name, reason } = resolveExplicitStore(
        name,
        listIdempotencyBackends(),
        storeConnectivity(this.kernel),
      ));
    }
    if (name === "memory") {
      // Prod-guard : dédup PER-POD uniquement — en multi-pod, un rejeu routé
      // vers un autre pod n'est pas dédupliqué (double-effet possible).
      if (this.kernel?.environment === "production") {
        this.log(
          `idempotency.store "memory" en PRODUCTION — déduplication per-pod uniquement : ` +
            `un rejeu routé vers un autre pod n'est pas dédupliqué (double-effet possible). ` +
            durableStoreRemedy(storeConnectivity(this.kernel)),
          "WARNING",
        );
      }
      this.kernel?.registerStoreResolution({
        brick: "idempotency",
        nature: "ephemeral",
        configured,
        resolved: "memory",
        // Affichage : memory (builtin @services) + distribués → le résolu figure
        // toujours dans les dispo (≠ listIdempotencyStores, résolution seule).
        available: listIdempotencyBackends(),
        reason,
        configPath: "framework.idempotency.store",
      });
      return this; // défaut per-pod déjà posé par @services (MemoryIdempotencyStore)
    }
    try {
      const factory = getIdempotencyStoreFactory(name);
      if (!factory) {
        throw new Error(
          `not registered (known distributed stores: [${listIdempotencyStores().join(", ") || "none"}])`,
        );
      }
      const store = factory({
        module: this,
        config: this.options as IFrameworkConfig,
      });
      this.set("idempotencyStore", store); // override du défaut mémoire (cross-pod)
      this.#idempotencyStore = store; // retenu pour rafraîchir `location` au onReady
      this.log(`Idempotency store → "${name}" (distributed)`, "INFO");
      this.kernel?.registerStoreResolution({
        brick: "idempotency",
        nature: "ephemeral",
        configured,
        resolved: name,
        // memory (builtin) + distribués → le résolu figure toujours dans les dispo.
        available: listIdempotencyBackends(),
        reason,
        configPath: "framework.idempotency.store",
        // À `onKernelBoot` l'ORM drizzle n'est pas encore connecté → location vide.
        // Rafraîchie à `onKernelReady` (cf {@link Framework.onKernelReady}).
        location: readStoreLocation(store),
        connector: readStoreConnector(store),
      });
      // Store SANS expiration native (drizzle expose `gc` ; redis=TTL PX et
      // memory=purge passive ne l'exposent pas) → arme un balayage périodique HORS
      // hot-path. Corrige le « gc orphelin » : sans ça, les clés SQL expirées
      // s'accumulaient indéfiniment. Logique isolée dans `scheduleIdempotencyGc`
      // (testable sans booter un kernel).
      const idem = (this.options as IFrameworkConfig).idempotency;
      this.#idempotencyGc = scheduleIdempotencyGc(store, {
        intervalS: idem.gcIntervalS,
        jitter: idem.gcJitter,
        onError: (e) => this.log(e, "WARNING"),
        log: (m) => this.log(m, "INFO"),
      });
      if (this.#idempotencyGc) {
        this.kernel?.once("onTerminate", () => this.#idempotencyGc?.stop());
      }
    } catch (e) {
      const msg =
        `[@nodefony/framework] idempotency.store="${name}" failed to initialize: ` +
        `${(e as Error).message}.`;
      if (this.kernel?.environment === "production") {
        // Cluster prod : pas de dédup cross-pod = double-effet → boot avorté.
        throw new Error(
          `${msg} A distributed store is mandatory in production.`,
          { cause: e },
        );
      }
      // Dev/test mono-pod : on garde le cache mémoire (dédup per-pod), LOUDEMENT.
      this.log(
        `${msg} Falling back to the per-pod "memory" store (dev/test only; ` +
          `a distributed store is required for a multi-pod cluster).`,
        "WARNING",
      );
    }
    return this;
  }

  /**
   * Phase `onReady` (après le boot de tous les modules) : enregistre le
   * producteur admin du kernel puis monte le data plane `/nodefony/<ns>/api/*`.
   *
   * Les autres modules s'enregistrent dans leur `onKernelBoot` / `onKernelReady`
   * (le module realtime auto-enregistre son producteur `realtime` ici) → tous
   * présents au moment du `mountAll()` qui clôt cette phase.
   */
  override async onKernelReady(): Promise<this> {
    // Rafraîchit la `location` de la brique idempotency : à `onKernelBoot` l'ORM
    // drizzle n'était pas connecté (fabrique lazy) → l'emplacement du `.db` n'était
    // pas lisible. Ici (après le boot de TOUS les modules) il l'est. On ré-enregistre
    // la résolution existante (idempotent par brick) en ne changeant QUE la location.
    const idemLocation = readStoreLocation(this.#idempotencyStore);
    if (idemLocation && this.kernel) {
      const current = this.kernel.storeResolutions.find(
        (r) => r.brick === "idempotency",
      );
      if (current && !current.location) {
        this.kernel.registerStoreResolution({
          ...current,
          location: idemLocation,
        });
      }
    }
    const broker = this.kernel?.container?.get("adminBroker") as
      IAdminBroker | undefined;
    if (broker && this.kernel) {
      if (!broker.has("kernel")) {
        broker.register(createKernelAdminApi(this.kernel));
      }
      if (!broker.has("framework")) {
        broker.register(
          createFrameworkAdminApi(broker, {
            // Playground = console qui EXÉCUTE des actions depuis le navigateur
            // → monté en dev uniquement (`-d` inclus), jamais en prod.
            // `debug` est un DebugType (bool | filtre) → truthiness voulue.
            playground:
              this.kernel.environment === "development" ||
              Boolean(this.kernel.debug),
          }),
        );
      }
      if (this.kernel.syslog && !broker.has("syslog")) {
        // Viewer de fichiers = confort DEV (remplace `tail -f`). En prod, les
        // logs vont sur stdout/stderr → collecteur : pas de fichiers exposés.
        // Pointe sur le RÉPERTOIRE DES LOGS (où le Kernel écrit `.log` + `.jsonl`),
        // PAS sur `tmpDir` (ex-bug : la tab Fichiers listait `tmp/`, jamais les
        // vrais logs). Source unique = `config.log.dir` (défaut "logs"), sous cwd.
        const logDir = path.resolve(
          process.cwd(),
          (this.kernel.options.log as { dir?: string } | undefined)?.dir ??
            "logs",
        );
        broker.register(
          createSyslogAdminApi(this.kernel.syslog, {
            // `isProd` n'est pas fiable (défaut `true`, jamais remis à false en
            // dev) → on se fie à `environment` (vaut "development" au runtime).
            logDir,
            enableFiles: this.kernel.environment !== "production",
            // Garde le switch de driver (backplane/driver POST) en dev-only.
            environment: this.kernel.environment,
          }),
        );
      }
      broker.mountAll();
    }
    // P6 J3 — flux de session BFF : routes montées SEULEMENT si le service
    // `authFlow` est présent (module security chargé). Sans lui : 404, zéro
    // surface d'attaque, framework reste indépendant de security.
    if (this.kernel?.container?.get("authFlow")) {
      mountSessionAuthRoutes(this);
      // Page de connexion par défaut (ADR-0015) — montée seulement quand
      // security la décrit (`loginPage.enabled`).
      mountLoginPage(this);
    }
    // P6 J4 — émission/rotation JWT : routes montées seulement si le service
    // `tokenService` est présent (security chargé). Sans security : 404 ; JWT
    // désactivé : les routes existent et répondent 503 (`isEnabled()`).
    if (this.kernel?.container?.get("tokenService")) {
      mountTokenAuthRoutes(this);
      // Rôle ÉMETTEUR (RFC 8414) : publier ses clés et dire où elles sont —
      // sans quoi personne d'autre ne peut vérifier un jeton signé ici. C'est
      // security qui DÉCIDE (émetteur écrit en URL https + `jwt.jwks`) ;
      // framework pose juste la question. `null` ⇒ aucune route, donc 404 :
      // un document creux apprendrait qu'il y a quelque chose à découvrir
      // sans donner de quoi le faire.
      const issuer = this.kernel.container
        .get<IIssuerPublisher>("tokenService")
        ?.publishedIssuer();
      if (issuer) {
        mountIssuerMetadataRoutes(this, issuer);
      }
    }
    // P6.9 — rôle SERVEUR DE RESSOURCE (RFC 9728), symétrique du précédent : là
    // on publiait ses clés pour qu'un tiers VÉRIFIE, ici on publie ce qu'on
    // protège pour qu'un client OBTIENNE. Sans ce montage, le défi posé sur un
    // 401 (`resource_metadata="…"`) nomme une URL qui rend 404 : le client la
    // suit, échoue, et conclut qu'il n'y a pas d'autorisation ici — l'inverse
    // exact de ce que le refus voulait lui apprendre.
    //
    // C'est security qui DÉCIDE (quelles zones déclarent leur ressource, quels
    // émetteurs les servent) ; framework ne fait qu'ouvrir la porte. Contrat
    // STRUCTUREL : aucune dépendance vers `@nodefony/security`, et un firewall
    // qui ne connaîtrait pas la méthode ne monte simplement rien.
    const container = this.kernel?.container;
    if (container) {
      const resources = collectProtectedResources(container);
      const mountedCount = mountProtectedResourceRoutes(this, resources);
      const cleartext = cleartextResourceNotice(resources);
      if (cleartext) {
        this.kernel?.reportBootNotice(cleartext);
        // Le bilan n'est rendu à l'écran qu'en développement ; c'est en
        // production que le secret traverse un vrai réseau.
        this.log(`${cleartext.message}. ${cleartext.fix}`, "WARNING");
      }
      if (mountedCount > 0) {
        this.log(
          `OAuth resource server — ${mountedCount} protected resource document(s) published (RFC 9728)`,
          "DEBUG",
        );
      }
    }
    // P6 J9 — cérémonies WebAuthn/passkeys : routes montées seulement si le
    // service `webauthn` est présent (security chargé) ; désactivé → 503.
    if (this.kernel?.container?.get("webauthn")) {
      mountWebAuthnRoutes(this);
    }
    // P6 J9 — social login OAuth2 : routes montées seulement si le service
    // `oauth2` est présent (security chargé). Sans security : 404 ; aucun
    // fournisseur prêt : 503 (`isEnabled()`).
    if (this.kernel?.container?.get("oauth2")) {
      mountOAuth2Routes(this);
    }
    // Rapports de violation CSP (ADR-0024 §C7) : la route publique n’existe que
    // si la politique les demande vers le framework (service `cspReports`).
    if (this.kernel?.container?.get("cspReports")) {
      mountCspReportRoute(this);
    }
    // Cible de banc — route de CONTROLLER servant un corps figé, montée seulement
    // sous `NF_BENCH_ROUTE=1` (drapeau d'outillage). Mesure le pipeline applicatif
    // sans l'étage data plane admin, seul chemin comparable à un handler nu d'un
    // autre framework. Cf `BenchController`.
    if (process.env.NF_BENCH_ROUTE === "1") {
      mountBenchRoutes(this);
    }
    // P6.12 — gestion des clés API (PAT) : routes montées seulement si le service
    // `apiKeys` est présent (security chargé). Sans security : 404 ; clés
    // désactivées : 503 (`isEnabled()`). Ces
    // routes sont PROTÉGÉES par la zone data plane (session), pas bypassées.
    if (this.kernel?.container?.get("apiKeys")) {
      mountApiKeyRoutes(this);
    }
    // P6.17 — self-service 2FA TOTP : routes montées seulement si le service
    // `totp` est présent (security chargé). Sans security : 404 ; 2FA
    // désactivé : 503 (`isEnabled()`). Protégées par
    // la zone data plane (session BFF), pas bypassées.
    if (this.kernel?.container?.get("totp")) {
      mountTotpRoutes(this);
    }
    return this;
  }
}

export default Framework;
export {
  Controller,
  ResourceController,
  Route,
  Router,
  FRAMEWORK_ROUTER,
  isFrameworkRouter,
  Resolver,
  AdminBroker,
  MemoryIdempotencyStore,
  AdminApiController,
  SessionAuthController,
  mountSessionAuthRoutes,
  LoginPageController,
  mountLoginPage,
  TokenAuthController,
  mountTokenAuthRoutes,
  IssuerMetadataController,
  mountIssuerMetadataRoutes,
  ProtectedResourceMetadataController,
  mountProtectedResourceRoutes,
  protectedResourceRoutePaths,
  collectProtectedResources,
  WebAuthnController,
  mountWebAuthnRoutes,
  OAuth2Controller,
  mountOAuth2Routes,
  CspReportController,
  mountCspReportRoute,
  BenchController,
  mountBenchRoutes,
  ApiKeyController,
  mountApiKeyRoutes,
  TotpController,
  mountTotpRoutes,
  createKernelAdminApi,
  createFrameworkAdminApi,
  createSyslogAdminApi,
  buildPlaygroundSnapshot,
  Eta,
  route,
  controller,
  controllers,
  Get,
  Post,
  Put,
  Delete,
  Patch,
  Options,
  Head,
  All,
  Domain,
  BypassFirewall,
  IsGranted,
  RequireScope,
  RequireAuthentication,
  Anonymous,
  Csp,
  CsrfProtect,
  CsrfExempt,
  Idempotent,
  CurrentUser,
  Scope,
  UseSession,
  HttpCode,
  Header,
  Redirect,
  Param,
  Body,
  Query,
  Headers,
  Cookie,
  Session,
  Req,
  Res,
  UploadedFile,
  UploadedFiles,
  routeExpectsBodyStream,
  buildContextParamArgs,
  getParamArgsMeta,
  getRouteSchema,
  routeHasOwnGuard,
  registerIdempotencyStore,
  getIdempotencyStoreFactory,
  listIdempotencyStores,
};
export { frameworkConfigSchema } from "./nodefony/config/config";
export type {
  IdempotencyStoreFactory,
  IIdempotencyStoreFactoryContext,
} from "./nodefony/src/idempotencyStoreRegistry";
export type {
  SecurityClause,
  SecurityRequirement,
  IAuthenticationRequirement,
  IRequireAuthenticationOptions,
  CspDirectives,
  IParamArgSource,
  ParamMeta,
} from "./nodefony/decorators/routerDecorators";
export type { ControllerScope } from "./nodefony/src/Controller";
export type { FrameworkAdminApiOptions } from "./nodefony/src/FrameworkAdminApi";
export type {
  PlaygroundAction,
  PlaygroundController,
  PlaygroundGuards,
  PlaygroundParam,
} from "./nodefony/src/PlaygroundAdminApi";
export type {
  IResourceService,
  IResourceReadOptions,
  IResourcePageQuery,
} from "./nodefony/src/ResourceController";
export type {
  IFrameworkConfig,
  IFrameworkConfigInput,
} from "./nodefony/config/config";
export {
  defineFrameworkConfig,
  frameworkConfigJsonSchema,
} from "./nodefony/config/defineModuleConfig";
export type {
  IController,
  IControllerNotifications,
  IRoute,
  IResolver,
  IAdminBroker,
  IAdminRoute,
  IIdempotencyStore,
  IdempotencyOutcome,
  IdempotentResponse,
} from "./nodefony/interfaces/index.js";
