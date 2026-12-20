/**
 * @nodefony/realtime — Couche realtime serveur Nodefony.
 *
 * Ce module porte le hub WebSocket (broker fan-out), le protocole JSON-RPC 2.0
 * (peer isomorphe partagé avec le client core) et le backplane cluster. Trois
 * drivers natifs : `loopback` (mono-process), `cluster` (IPC Node) et `redis`
 * (multi-hôte) ; le registre `backplaneRegistry` est ouvert aux drivers écrits
 * par l'application.
 *
 * Le wiring cluster (`onCluster` → branchement `ClusterBackplane` IPC +
 * `ClusterProbeClient`) vit dans le hook du Module class ci-dessous. Le client
 * isomorphe n'est PAS ici : il vit dans le cœur, subpath `nodefony/client`
 * (décision figée — pas de package navigateur).
 *
 * Lire `docs/index.md` pour la vue d'ensemble vulgarisée.
 *
 * Voir aussi :
 *  - CLAUDE.md  — décisions d'archi figées + 5 seams sécurité
 *  - MEMORY.md  — internals IA
 *  - README.md  — usage humain
 *  - docs/      — doc dev vulgarisée
 */
import {
  IDENTITY_CHANGED_EVENT,
  Kernel,
  Module,
  services,
  withTimeout,
} from "nodefony";
import type { IIdentityChangedEvent } from "nodefony";
import defaultConfig from "./nodefony/config/config";
import {
  buildRealtimeConfig,
  realtimeConfigJsonSchema,
  type IRealtimeConfig,
  type IRealtimeConfigInput,
} from "./nodefony/config/defineModuleConfig";
import { isCallable, isRecord } from "./nodefony/src/guards";
import {
  realtimeBackplaneDownNotice,
  realtimeLocalOnlyNotice,
} from "./nodefony/src/backplane/bootNotices";
import RealtimeService from "./nodefony/src/service/RealtimeService";

// Symboles serveur exportés (les surfaces consommateurs userland).
import RealtimeController from "./nodefony/src/server/RealtimeController";
import {
  createAdmissionResolver,
  registerControllerPolicies,
} from "./nodefony/src/server/channelPolicyRegistry";
import {
  getRouteSchema,
  isFrameworkRouter,
  routeHasOwnGuard,
} from "@nodefony/framework";
import type { ISecurityZone } from "@nodefony/http";
import { getDeclaredRealtimeNames } from "./nodefony/decorators/realtimeDecorators";
import {
  buildZoneDirectory,
  controllerZoneVerdict,
  type IZoneCandidate,
} from "./nodefony/src/server/zoneDirectory";
import {
  assertContractRoutes,
  hasUndeclaredActionTable,
  readContractRoutes,
} from "./nodefony/src/server/contractRoutes";
import type { IMountedBridgeRoute } from "./nodefony/src/server/contractRoutes";
import ServerRealtimeSocket, {
  serverSocket,
} from "./nodefony/src/server/ServerRealtimeSocket";
import RealtimeHub, {
  getRealtimeHub,
  SLOW_CONSUMER_BYTES,
  RESERVED_SYSTEM_PREFIXES,
  isReservedSystemChannel,
} from "./nodefony/src/server/RealtimeHub";
import LoopbackBackplane from "./nodefony/src/backplane/LoopbackBackplane";
import RedisBackplane, {
  createRedisServiceTransport,
  resolveRedisChannel,
  resolveRedisBytesChannel,
  REDIS_RT_CHANNEL,
  isRedisPublisher,
  isRedisSubscriber,
  isRedisBytesSubscriber,
} from "./nodefony/src/backplane/RedisBackplane";
import { resolveBackplaneOriginId } from "./nodefony/src/backplane/originId";
import ClusterBackplane, {
  processIpcTransport,
} from "./nodefony/src/backplane/ClusterBackplane";
import {
  registerBackplaneDriver,
  getBackplaneDriver,
  listBackplaneDrivers,
} from "./nodefony/src/backplane/backplaneRegistry";
import ClusterProbeClient, {
  setClusterProbeClient,
  clusterProbeHealth,
  clusterProbeRequestEnrich,
  clusterProbeInstance,
  mergeClusterHealth,
  processProbeTransport,
} from "./nodefony/src/cluster/ClusterProbeClient";
import WsConnectionTransport from "./nodefony/src/transport/WsConnectionTransport";
import {
  createRealtimeAdminApi,
  buildRealtimeHealth,
  buildOwnHealth,
} from "./nodefony/src/server/RealtimeAdminApi";
import type { IBackplane } from "./nodefony/interfaces/IBackplane";
import {
  BACKPLANE_STOP_TIMEOUT_MS,
  shutdownRealtime,
} from "./nodefony/src/server/realtimeShutdown";

/**
 * Délai max (ms) d'attente du `backplane.start()` au boot avant de basculer en
 * hub local (fail-soft). Garde anti-gel : un transport réseau qui pend ne doit
 * pas bloquer la montée des serveurs. Cf `Realtime.#startWithTimeout`.
 */
const BACKPLANE_START_TIMEOUT_MS = 5_000;

/**
 * Les contrôleurs temps réel, avec la zone de leurs routes WebSocket — ce
 * que le registre des zones regroupe (ADR-0022 §11). Démarrage seulement.
 *
 * Un contrôleur qui définit `initialize()` n'est joignable que par sa route :
 * l'instance d'une autre route se crée au fil d'une trame, qui n'attend pas
 * une mise en place asynchrone.
 *
 * @param container - le conteneur du noyau (routeur, pare-feu).
 * @param classes - les classes de contrôleur temps réel et leur clé de registre.
 */
function zoneCandidates(
  container: { get(name: string): unknown } | null | undefined,
  classes: readonly { key: string; ctor: object }[],
): IZoneCandidate[] {
  // Même seul, un contrôleur est décrit : `nodefony inspect realtime` dit
  // alors pourquoi sa socket ne joint rien d'autre.
  if (classes.length === 0) return [];
  const router: unknown = container?.get("router");
  const all = isFrameworkRouter(router) ? router.getRoutes("") : [];
  const routes = Array.isArray(all) ? all : [];
  const zoneOfPath = firewallZoneReader(container?.get("firewall"));
  // Lue par `Reflect.get` : on compare des IDENTITÉS de fonction, sans appel.
  const baseFactory: unknown = Reflect.get(
    RealtimeController.prototype,
    "createRealtimeChannel",
  );
  const baseActions: unknown = Reflect.get(
    RealtimeController.prototype,
    "realtimeActions",
  );
  const candidates: IZoneCandidate[] = [];
  for (const { key, ctor } of classes) {
    const proto: unknown = Reflect.get(ctor, "prototype");
    if (!(proto instanceof RealtimeController)) continue;
    const own = routes.filter(
      (route) =>
        route.controller === ctor &&
        route.path !== undefined &&
        (route.methodsSet === undefined || route.methodsSet.has("WEBSOCKET")),
    );
    const file = own[0]?.filePath;
    const verdict =
      "initialize" in proto
        ? "initialize"
        : controllerZoneVerdict(
            own.map((route) => ({
              path: route.path ?? "",
              params: route.variables.length > 0,
              bypassFirewall: route.bypassFirewall,
              guarded: routeHasOwnGuard(route),
            })),
            zoneOfPath,
          );
    candidates.push({
      ctor,
      label: file === undefined ? key : `${key} (${file})`,
      name: key,
      paths: own.map((route) => route.path ?? ""),
      zone: typeof verdict === "string" ? undefined : verdict,
      excluded: typeof verdict === "string" ? verdict : undefined,
      names: getDeclaredRealtimeNames(ctor),
      overridesFactory:
        Reflect.get(proto, "createRealtimeChannel") !== baseFactory,
      undeclaredActionTable: hasUndeclaredActionTable(ctor, baseActions),
    });
  }
  return candidates;
}

/**
 * La zone d'un chemin selon le pare-feu, lue au démarrage.
 *
 * Sans pare-feu (aucun module de sécurité), aucune zone : tout chemin est hors
 * zone. Un pare-feu qui ne sait pas répondre (version antérieure) rend la zone
 * NON CALCULABLE : chaque contrôleur garde alors sa seule route.
 *
 * @param firewall - le service `firewall` du conteneur.
 */
function firewallZoneReader(
  firewall: unknown,
): (path: string) => ISecurityZone | null | undefined {
  if (firewall === undefined || firewall === null) return () => null;
  if (!isRecord(firewall) || !isCallable(firewall.zoneOfPath))
    return () => undefined;
  const zoneOfPath = firewall.zoneOfPath.bind(firewall);
  return (path) => {
    const zone: unknown = zoneOfPath(path);
    if (zone === null) return null;
    return isSecurityZone(zone) ? zone : undefined;
  };
}

/**
 * La valeur a-t-elle la forme d'une zone du pare-feu (`ISecurityZone`) ?
 *
 * @param value - ce que rend `zoneOfPath`.
 */
function isSecurityZone(value: unknown): value is ISecurityZone {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    typeof value.security === "boolean" &&
    (value.roles === null || Array.isArray(value.roles))
  );
}

// ── Drivers backplane natifs ──────────────────────────────────────────────
//
// Enregistrés UNE fois au chargement du module (index = entry, jamais
// tree-shaké). Chaque driver porte son propre nom (`X.driver`) → aucun littéral
// de driver dupliqué, aucune chaîne de `if` côté wiring. Un utilisateur ajoute
// le sien via `registerBackplaneDriver("nats", factory)` sans toucher au cœur.
// Une fabrique renvoie `null` quand le driver est inactif dans le contexte (le
// hub reste local, 0 overhead).

// `loopback` : mono-process — le hub fan-out localement, aucun backplane objet.
registerBackplaneDriver(LoopbackBackplane.driver, () => null);

// `cluster` : IPC entre workers d'un même pod (actif seulement en worker de
// `nodefony cluster`, repéré par NF_CLUSTER=1).
registerBackplaneDriver(ClusterBackplane.driver, (ctx) =>
  ctx.role === "WORKER" && process.env.NF_CLUSTER === "1"
    ? new ClusterBackplane(processIpcTransport, ctx.originId)
    : null,
);

// `redis` : fan-out cross-pod multi-host via pub/sub. Consomme les connexions
// `publish`/`subscribe` de `@nodefony/redis` (RedisService) — couplage structurel
// par l'adaptateur, aucune dépendance directe. Fail-soft si redis absent.
registerBackplaneDriver(RedisBackplane.driver, (ctx) => {
  const redisService = ctx.module.kernel?.container?.get("redis");
  if (!isRecord(redisService) || !isCallable(redisService.getClient)) {
    ctx.module.log(
      `driver "${RedisBackplane.driver}" : module @nodefony/redis absent (non listé dans @modules) — RealtimeHub reste local`,
      "WARNING",
    );
    return null;
  }
  const publisher = redisService.getClient("publish");
  const subscriber = redisService.getClient("subscribe");
  if (!isRedisPublisher(publisher) || !isRedisSubscriber(subscriber)) {
    ctx.module.log(
      `driver "${RedisBackplane.driver}" : connexions Redis publish/subscribe indisponibles — RealtimeHub reste local`,
      "WARNING",
    );
    return null;
  }
  // Cloison multi-app sur Redis mutualisé (le `database` Redis ne cloisonne pas
  // le pub/sub) : canal suffixé par `backplane.namespace`, sinon dérivé du nom
  // d'app — deux apps distinctes n'échangent jamais leurs fan-outs.
  const namespace =
    ctx.config.backplane.namespace ?? ctx.module.kernel?.projectName;
  // Authenticité du bus PARTAGÉ (F83). Redis pub/sub n'authentifie pas l'émetteur :
  // sans secret, une écriture tierce dans ce Redis se diffuse à tous les pods. On
  // ne REFUSE pas de démarrer (le fan-out cross-pod resterait cassé sur toute app
  // déjà déployée), mais la dégradation est ANNONCÉE — jamais silencieuse.
  const secret = ctx.config.backplane.secret ?? null;
  if (!secret) {
    ctx.module.log(
      `driver "${RedisBackplane.driver}" : bus NON AUTHENTIFIÉ — les messages ne ` +
        `sont pas scellés. Quiconque écrit dans ce Redis publie sur les canaux de ` +
        `tous les pods. Poser backplane.secret (ou NF_REALTIME_BACKPLANE_SECRET, ` +
        `≥ 32 caractères, identique sur tous les pods) pour sceller le transport.`,
      "WARNING",
    );
  }
  return new RedisBackplane(
    // La même connexion d'abonnement, vue en mode octets : elle porte le sujet
    // binaire quand le serveur a un codec binaire (ADR-0021 S6).
    createRedisServiceTransport(
      publisher,
      subscriber,
      isRedisBytesSubscriber(subscriber) ? subscriber : undefined,
    ),
    ctx.originId,
    resolveRedisChannel(namespace),
    secret,
    {
      // Borne mémoire des publications en vol + annonce des transitions : une
      // saturation du bus sacrifie du fan-out cross-pod, ça se dit dans les logs
      // du module (cf principe « pas de dégradation silencieuse »).
      maxQueueBytes: ctx.config.backplane.maxQueueBytes,
      onNotice: (message, severity) => ctx.module.log(message, severity),
    },
  );
});

// Augmente le registre de config des modules → `use("@nodefony/realtime", { … })`
// propose les clés typées en complétion, et REFUSE une clé inconnue. Sans cette
// déclaration, `use()` retombe sur `Record<string, unknown>` : une clé mal
// orthographiée compile, et seul le schéma strict la refuse — au boot, tard.
declare module "nodefony" {
  interface NodefonyModuleConfig {
    "@nodefony/realtime": IRealtimeConfigInput;
  }
}

@services([RealtimeService])
class Realtime extends Module<IRealtimeConfig> {
  /** Module optionnel : un échec de son boot ne tue jamais le process (résilience Ph.3). */
  static override critical = false;

  /** Rôle topologique du process, capté à `onCluster` (défaut mono-process). */
  #clusterRole: "MASTER" | "WORKER" | "MONO" = "MONO";

  /** Bus créé PAR ce module (registre de pilotes) — à lui de l'arrêter ; `null` s'il est fourni par l'application ou absent. */
  #ownedBackplane: IBackplane | null = null;

  constructor(kernel: Kernel) {
    super("realtime", kernel, import.meta.url, defaultConfig);
    // Le kernel annonce le rôle cluster via `onCluster` (émis en preRegister,
    // avant onRegister). `once` = 1 fire / process, listener boot-time (0 coût
    // par requête). On capte le rôle (consommé par la sélection de backplane à
    // `onKernelBoot`) et on branche la sonde pod. Le backplane lui-même est
    // résolu via le registre de drivers (cf #wireBackplane) — pas ici.
    // On CAPTE seulement le rôle ici (onCluster = preRegister, AVANT que la config
    // validée soit posée à `onKernelRegister`). Le branchement de la sonde est
    // différé à `onKernelBoot` — sinon `cluster.probe.enabled` serait illisible
    // (config absente à ce stade) → champ mort.
    kernel.once("onCluster", (role: "MASTER" | "WORKER") => {
      this.#clusterRole = role;
    });
  }

  /** JSON Schema de la config realtime → data plane admin (config riche Studio). */
  override configSchema(): unknown {
    return realtimeConfigJsonSchema();
  }

  /**
   * Validation Zod de la config racine merge au boot (convention figée 2026-05-28,
   * cf [[feedback_config_validation_zod]]) — via le builder `defineRealtimeConfig`
   * (source unique `nodefony/config/config.ts`). Plante propre avec messages clairs
   * si la config (defaults + `module.options`) n'est pas conforme au schéma — évite
   * tous les `undefined.x` silencieux en runtime.
   *
   * La config validée + gelée est exposée au container sous `realtimeConfig` pour
   * que le `RealtimeService` (instancié à `onPreBoot` via `@services`) la consomme
   * sans dupliquer la validation.
   */
  override async onKernelRegister(): Promise<this> {
    // Aucun `try`/`catch` : `parseModuleConfig` (cœur) lève déjà une
    // `BootConfigurationError` nommant le module et la clé fautive. Le bloc qui
    // se trouvait ici la RE-EMBALLAIT en `Error` ordinaire, que le kernel absorbe
    // en développement (fail-soft) — le refus disparaissait précisément là où la
    // faute vient d'être écrite.
    // La forme se décide au schéma, pas à une conversion. Sans config
    // déclarée, le module peut n'avoir reçu aucune section : le builder prend
    // alors ses défauts.
    const validated: IRealtimeConfig = buildRealtimeConfig(this.options);
    // Config validée exposée via this.options → `this.config` (accès uniforme
    // typé). Le RealtimeService la lit sur son module (`this.module.config`).
    this.options = validated;
    return this;
  }

  /**
   * Phase `onBoot` (avant le `mountAll` de framework dans `onReady`) — enregistre
   * le producteur admin de la **socket Nodefony** (`/nodefony/realtime/api/*`)
   * sur le broker `framework/AdminBroker`. Auto-observabilité du `RealtimeHub`.
   *
   * ⚠️ Ne PAS déplacer dans `onKernelReady` : framework fait `broker.mountAll()`
   * dans SON `onKernelReady` ; les modules listés APRÈS framework dans `@modules()`
   * (cas de @nodefony/realtime) verraient leur `register` rejeté avec
   * « AdminBroker: register("realtime") après mountAll — routes figées ».
   * `onKernelBoot` court donc avant et garantit l'ordre.
   */
  override async onKernelBoot(): Promise<this> {
    // `enabled: false` → module inerte : ni API admin, ni backplane, ni sonde pod.
    // Cf `realtimeConfigSchema.enabled` (registry chargé, mais 0 listener actif).
    const cfg = this.config;
    if (!cfg.enabled) {
      this.log(
        "realtime enabled:false → boot inerte (ni admin API ni backplane ni sonde)",
        "INFO",
      );
      return this;
    }
    const broker = this.kernel?.container?.get("adminBroker");
    if (
      isRecord(broker) &&
      isCallable(broker.has) &&
      isCallable(broker.register) &&
      broker.has("realtime") !== true
    ) {
      broker.register(createRealtimeAdminApi());
    }
    // Droits d'une identité changés (rôles) : ses sockets, qui les ont figés au
    // handshake, se ferment pour se reconnecter à jour. Un écouteur pour la vie
    // du kernel, posé une fois ; émetteur : `UserService` (@nodefony/user).
    this.kernel?.on(IDENTITY_CHANGED_EVENT, (event: IIdentityChangedEvent) => {
      getRealtimeHub().refreshIdentity(event.identifier);
    });
    await this.#wireBackplane();
    // Arrêt propre : la présence répartie annonce sa fin aux pairs (dernier lot +
    // preuve de vie finale, ADR-0025 P5), puis le bus créé ici s'arrête en
    // laissant partir ce qui est émis — sinon chaque déploiement laisserait ses
    // présents chez les pairs jusqu'au délai d'oubli. Sans bus : no-op.
    // Un simple `once` suffit : l'arrêt libère du dernier inscrit au premier
    // (ADR-0027 D3), et ce dont le bus dépend — les connexions de
    // `@nodefony/redis`, inscrites dès la construction de son service — l'a été
    // avant ce hook, donc se ferme après lui.
    this.kernel?.once("onTerminate", async () => {
      const stopped = await shutdownRealtime(
        getRealtimeHub(),
        this.#ownedBackplane,
      );
      this.#ownedBackplane = null;
      if (!stopped)
        this.log(
          `realtime backplane : arrêt non terminé en ${BACKPLANE_STOP_TIMEOUT_MS} ms ` +
            `(bus injoignable ?) — la fin de la présence peut ne pas avoir atteint ` +
            `les autres serveurs, qui oublieront celui-ci au délai d'oubli`,
          "WARNING",
        );
    });
    // Sonde pod (cluster worker) — différée ici pour lire `cluster.probe.enabled`
    // (config indisponible dans le callback `onCluster` du constructeur).
    this.#wireClusterProbe(this.#clusterRole);
    return this;
  }

  /**
   * Phase `onReady` — inscrit au hub les politiques de canal de TOUS les contrôleurs temps réel connus, et résout leurs classes d'admission, avant que le moindre serveur n'écoute.
   *
   * Pas à `onKernelBoot` : chaque module enregistre ses contrôleurs dans SON
   * `onBoot` (`@controllers`), et ceux d'un module listé après celui-ci n'y
   * seraient pas encore. `onReady` passe après tous les `onBoot` et avant
   * `initServers` : aucune poignée de main ne précède l'inscription, et un
   * exemplaire qui n'émet que des webhooks a ses politiques comme les autres.
   *
   * @throws BootConfigurationError Politique illisible, `allow` sur une
   *   action, classe d'admission sans singleton, sans `allow` ou dont une
   *   dépendance manque — la classe et le canal sont nommés.
   */
  override async onKernelReady(): Promise<this> {
    if (!this.config.enabled) return this;
    const hub = getRealtimeHub();
    const container = this.kernel?.container;
    const resolveAdmission = createAdmissionResolver(
      (key) => (key === null ? undefined : container?.get(key)),
      (message) => this.log(message, "INFO"),
    );
    const controllers = Module.controllers;
    // Routes montées, lues UNE fois et seulement si un contrôleur déclare une
    // table `serverRoutes` : un démarrage sans contrat de routes ne paie rien.
    let mounted: IMountedBridgeRoute[] | null = null;
    const realtimeClasses: { key: string; ctor: object }[] = [];
    for (const key in controllers) {
      const ctor = controllers[key];
      if (ctor !== undefined && ctor.prototype instanceof RealtimeController) {
        realtimeClasses.push({ key, ctor });
        registerControllerPolicies(hub, ctor, resolveAdmission);
        const table = readContractRoutes(ctor);
        if (table !== null) {
          mounted ??= this.mountedRoutes();
          assertContractRoutes(ctor.name, table, mounted);
        }
      }
    }
    // Une socket par ZONE (ADR-0022 §11) : qui sert quoi, calculé une fois.
    hub.setZoneDirectory(
      buildZoneDirectory(
        zoneCandidates(this.kernel?.container, realtimeClasses),
        (message) => this.log(message, "ERROR"),
        (message) => this.log(message, "WARNING"),
      ),
    );
    return this;
  }

  /**
   * Les routes montées par le routeur du framework, vues par le contrôle des
   * routes de contrat : chemin, méthodes, schémas d'entrée.
   *
   * @returns la liste, vide si le routeur du framework est absent.
   */
  private mountedRoutes(): IMountedBridgeRoute[] {
    const router: unknown = this.kernel?.container?.get("router");
    if (!isFrameworkRouter(router)) return [];
    const all = router.getRoutes("");
    const routes = Array.isArray(all) ? all : [];
    return routes.flatMap((route) =>
      route.path === undefined
        ? []
        : [
            {
              path: route.path,
              methods: route.methodsSet,
              schema:
                route.controller !== undefined &&
                route.classMethod !== undefined
                  ? getRouteSchema(
                      route.controller.prototype,
                      route.classMethod,
                    )
                  : null,
            },
          ],
    );
  }

  /**
   * Sélectionne et branche le backplane via le **registre de drivers** — résout
   * `config.backplane.driver` (chaîne) → fabrique, SANS connaître aucun nom de
   * driver en dur (pas de chaîne de `if`). La fabrique construit l'instance (ou
   * renvoie `null` = inactif dans ce contexte → hub local).
   *
   * Phase `onKernelBoot` : après l'`initialize` des services (`onPreBoot`, donc
   * un éventuel `RedisService` a ouvert ses connexions) et avant le trafic
   * (`onReady` → `mountAll`). On `await start()` AVANT `setBackplane` pour
   * garantir l'abonnement effectif (le `start()` interne de `setBackplane` est
   * alors un no-op idempotent) — un driver async (Redis) perdrait sinon les
   * premiers messages (setBackplane appelle start en fire-and-forget).
   *
   * No-op si un backplane custom est déjà posé (instance config / service DI
   * `realtimeBackplane`, branché par `RealtimeService.initialize`). Warn fail-soft
   * si le driver déclaré est inconnu du registre.
   */
  async #wireBackplane(): Promise<void> {
    const config = this.config;
    const hub = getRealtimeHub();
    // custom (instance/DI) déjà branché : seule la liste des préfixes reste à dire.
    if (hub.backplane !== null) {
      this.#logBroadcastPrefixes(hub);
      return;
    }

    const driverName = config.backplane.driver;
    const factory = getBackplaneDriver(driverName);
    if (!factory) {
      this.log(
        `backplane driver "${driverName}" inconnu du registre (disponibles : ${listBackplaneDrivers().join(", ")}) — RealtimeHub reste local`,
        "WARNING",
      );
      return;
    }
    const backplane = await factory({
      module: this,
      // Unique cross-pod (NF_POD_NAME/hostname + pid) — un PID nu est namespacé
      // par conteneur (2 pods k8s = PID 1) et ferait avaler le fan-out par
      // l'anti-écho. Cf resolveBackplaneOriginId.
      originId: resolveBackplaneOriginId(),
      role: this.#clusterRole,
      config,
    });
    if (!backplane) {
      // Driver inactif ici (loopback, cluster hors worker, fallback fail-soft) →
      // hub local. Une ligne claire au boot quand même (carte d'identité).
      this.log(
        `realtime backplane  driver=${driverName} kind=local cross-pod=no (hub local)`,
        "INFO",
      );
      this.kernel?.reportBootNotice(realtimeLocalOnlyNotice(driverName));
      return;
    }
    try {
      await this.#startWithTimeout(backplane, BACKPLANE_START_TIMEOUT_MS);
    } catch (e) {
      // Échec / timeout du transport (Redis injoignable, file offline qui pend,
      // Kafka down…) → on NE branche PAS le backplane : le hub reste LOCAL et le
      // boot continue (fail-soft). Sans cette garde, un `await start()` qui pend
      // gèle `onKernelBoot` → `onReady`/`initServers` ne fire jamais → les 4
      // serveurs ne montent pas (cf KIT résilience de boot, Phase 2).
      this.log(
        `realtime backplane driver=${driverName} indisponible ` +
          `(${e instanceof Error ? e.message : String(e)}) — fallback hub LOCAL, boot poursuivi ` +
          `(pas de fan-out cross-pod)`,
        "WARNING",
      );
      this.kernel?.reportBootNotice(
        realtimeBackplaneDownNotice(
          driverName,
          e instanceof Error ? e.message : String(e),
        ),
      );
      return;
    }
    hub.setBackplane(backplane);
    this.#ownedBackplane = backplane;
    const info = backplane.describe();
    this.log(
      `realtime backplane  driver=${info.driver} kind=${info.kind} ` +
        `origin=${info.originId} cross-pod=${info.crossPod ? "yes" : "no"}` +
        (info.channel ? ` channel=${info.channel}` : ""),
      "INFO",
    );
    this.#logBroadcastPrefixes(hub);
  }

  /**
   * Dit au démarrage QUELS canaux traversent le bus : les autres restent sur ce
   * serveur, et un abonné d'un autre serveur n'en reçoit rien — sans erreur.
   * Lu une fois, à côté de la ligne du backplane (D5, ADR-0022 §6).
   */
  #logBroadcastPrefixes(hub: RealtimeHub): void {
    const prefixes = hub.broadcastPrefixes();
    this.log(
      `realtime diffusion entre serveurs : ${prefixes.map((p) => `${p}*`).join(", ")} ` +
        `— tout autre canal reste sur ce serveur (\`@RealtimeBroadcast\` pour le diffuser ; ` +
        `oublis comptés par la sonde, \`localOnlyTotal\`)`,
      "INFO",
    );
  }

  /**
   * `backplane.start()` borné par un **timeout** — un driver réseau (Redis/Kafka)
   * dont la connexion pend (serveur injoignable, file offline node-redis) ne doit
   * jamais geler le boot.
   *
   * Délègue la garde au util générique du core {@link withTimeout} (timer `unref`
   * + cleanup `finally` + filet anti-`unhandledRejection` si `start()` rejette
   * après que le timeout a gagné la course). Spécificité realtime conservée ici :
   * au timeout/échec, un `stop()` **best-effort** pour ne pas laisser une
   * connexion à demi-ouverte derrière.
   *
   * @param backplane - driver à démarrer.
   * @param ms - délai max avant de considérer le `start()` en échec.
   * @throws si `start()` rejette ou dépasse `ms`.
   */
  async #startWithTimeout(backplane: IBackplane, ms: number): Promise<void> {
    try {
      await withTimeout(
        Promise.resolve(backplane.start()),
        ms,
        "realtime backplane start",
      );
    } catch (e) {
      void Promise.resolve(backplane.stop()).catch(() => {});
      throw e;
    }
  }

  /**
   * Branche les composants cluster du process en worker de `nodefony cluster` (repéré
   * par l'env `NF_CLUSTER=1` posée côté master) : le {@link ClusterBackplane}
   * (fan-out realtime cross-process) ET le {@link ClusterProbeClient} (sonde agrégée
   * pod, Phase 4c).
   *
   * No-op si rôle MASTER, mono-process, ou worker `staging`/`preprod` legacy. La sonde
   * est en plus gardée par `NF_CLUSTER_PROBE` (≠ "0") → **bypass total** quand
   * désactivée : pas de client, donc 0 timer / 0 listener / 0 IPC, et l'endpoint santé
   * sert la vue per-instance. Le backplane (realtime) reste indépendant de la sonde.
   * Idempotent.
   */
  #wireClusterProbe(role: "MASTER" | "WORKER" | "MONO"): void {
    if (role !== "WORKER" || process.env.NF_CLUSTER !== "1") return;
    // Sonde agrégée pod (Phase 4c) — opt-in, désactivable → bypass total
    // (0 client / 0 timer / 0 IPC quand off). Indépendante du backplane realtime,
    // qui est résolu par le registre de drivers à `onKernelBoot`.
    // Deux leviers de coupure : la config `cluster.probe.enabled` ET l'override
    // env `NF_CLUSTER_PROBE=0` — l'un OU l'autre à false suffit.
    const probeEnabled = this.config.cluster.probe.enabled;
    if (probeEnabled && process.env.NF_CLUSTER_PROBE !== "0") {
      setClusterProbeClient(new ClusterProbeClient()).start(buildOwnHealth);
      this.log("RealtimeHub: ClusterProbeClient branché (sonde pod)", "INFO");
    }
  }
}

export default Realtime;
export { Realtime };

// Surface publique du module serveur (consommateurs userland).
export {
  RealtimeController,
  ServerRealtimeSocket,
  serverSocket,
  RealtimeHub,
  getRealtimeHub,
  SLOW_CONSUMER_BYTES,
  RESERVED_SYSTEM_PREFIXES,
  isReservedSystemChannel,
  LoopbackBackplane,
  ClusterBackplane,
  RedisBackplane,
  createRedisServiceTransport,
  resolveRedisChannel,
  resolveRedisBytesChannel,
  resolveBackplaneOriginId,
  REDIS_RT_CHANNEL,
  registerBackplaneDriver,
  getBackplaneDriver,
  listBackplaneDrivers,
  processIpcTransport,
  ClusterProbeClient,
  setClusterProbeClient,
  processProbeTransport,
  clusterProbeHealth,
  clusterProbeRequestEnrich,
  clusterProbeInstance,
  mergeClusterHealth,
  WsConnectionTransport,
  createRealtimeAdminApi,
  buildRealtimeHealth,
  buildOwnHealth,
  RealtimeService,
};

// Token anonyme (singleton gelé) — fallback Zero Trust quand aucun matcher capture.
export {
  ANONYMOUS_REALTIME_TOKEN,
  ANONYMOUS_SUBSCRIBER_IDENTITY,
} from "./nodefony/src/server/AnonymousRealtimeToken";

// Builder type-safe + JSON Schema (Bloc A étape 5).
export {
  defineRealtimeConfig,
  realtimeConfigJsonSchema,
} from "./nodefony/config/defineModuleConfig";
export type {
  IRealtimeConfig,
  IRealtimeConfigInput,
} from "./nodefony/config/defineModuleConfig";

// Décorateurs realtime (style déclaratif, NestJS-like) — P13 Bloc A étape 3.
export {
  RealtimeAction,
  RealtimeBroadcast,
  RealtimeChannel,
  RealtimeInbound,
  RealtimePolicy,
  RealtimeSubscribed,
  getDeclaredBroadcastPrefixes,
} from "./nodefony/decorators/realtimeDecorators";
export type {
  RealtimeChannelFactory,
  RealtimeSubscribedListener,
} from "./nodefony/decorators/realtimeDecorators";

// Porte du serveur d'un contrat temps réel (ADR-0022 §4) — le client entre par
// `NodefonySocket.fromContract` (nodefony/client).
export {
  ContractRealtimeController,
  ContractRealtimeControllerBase,
  ContractRealtimeControllerStrict,
} from "./nodefony/src/server/ContractRealtimeController";
export type {
  ContractRealtimeMethodHandlers,
  ContractPolicyNames,
  RealtimeContractOf,
} from "./nodefony/src/server/ContractRealtimeController";

// Types publics
export type { IContractRealtimeHub } from "./nodefony/src/server/RealtimeHub";
export type {
  IRealtimeController,
  RealtimePublish,
  ContractRealtimePublish,
  RealtimeInboundHandler,
  TypedRealtimeInboundHandler,
  RealtimeInboundHandlers,
  RealtimeActionHandler,
} from "./nodefony/interfaces/IRealtimeController";
export type { IChannelPolicy } from "./nodefony/interfaces/IChannelPolicy";
export type { IRealtimeChannelProvider } from "./nodefony/interfaces/IRealtimeChannelProvider";
// Porte aussi l'augmentation de `IWebsocketConnectionState` (@nodefony/http) :
// sans cet export, le .d.ts publié ne l'importerait jamais.
export type { IRealtimeConnectionState } from "./nodefony/interfaces/IRealtimeConnectionState";
export type { IRealtimeConnection } from "./nodefony/interfaces/IRealtimeConnection";
export type { IClientLogsLimits } from "./nodefony/interfaces/IClientLogsLimits";
// Réception des journaux du navigateur (#35). La plateforme déclare le canal
// elle-même quand la config l'ouvre ; la fabrique reste exportée pour qu'une
// application puisse le porter sur un endpoint à elle, avec d'autres bornes.
export {
  createSyslogUplinkHandler,
  BROWSER_ORIGIN,
  MAX_CLIENT_SEVERITY,
} from "./nodefony/src/server/syslogUplink";
export type {
  SyslogUplinkHandlerOptions,
  ClientSeverity,
} from "./nodefony/src/server/syslogUplink";
export type {
  ChannelSink,
  ChannelFactory,
  ChannelFrameBuilder,
} from "./nodefony/src/server/RealtimeHub";
export { ChannelFrame } from "./nodefony/src/server/RealtimeHub";
export {
  PRESENCE_WINDOW_MS,
  DEFAULT_PRESENCE_MAX_NAMED,
} from "./nodefony/src/server/channelPresence";
export type { IChannelPresenceView } from "./nodefony/src/server/channelPresence";
export type {
  IBackplane,
  IBackplaneMessage,
  BackplaneHandler,
  IBackplaneInfo,
} from "./nodefony/interfaces/IBackplane";
export type {
  IClusterBackplaneTransport,
  ClusterBackplaneEnvelope,
} from "./nodefony/src/backplane/ClusterBackplane";
export type {
  IRedisBackplaneTransport,
  IRedisPublisher,
  IRedisSubscriber,
  IRedisBytesSubscriber,
} from "./nodefony/src/backplane/RedisBackplane";
export type {
  BackplaneFactory,
  IBackplaneFactoryContext,
} from "./nodefony/src/backplane/backplaneRegistry";
// Le sceau du bus, pour un driver tiers : celui que posent et vérifient les drivers
// livrés (ADR-0022 §6, décision 4) — jamais recopié dans un driver.
export {
  sealBackplaneEnvelope,
  openBackplaneEnvelope,
  BackplaneEcho,
} from "./nodefony/src/backplane/envelope";
// Arrêt propre du temps réel (ADR-0025 P5) : le module l'appelle à `onTerminate`
// pour le bus qu'il crée ; une application qui FOURNIT son bus (service
// `realtimeBackplane`) l'appelle à son tour avec ce bus, pour que la fin de la
// présence parte avant la sortie du processus.
export {
  BACKPLANE_STOP_TIMEOUT_MS,
  shutdownRealtime,
} from "./nodefony/src/server/realtimeShutdown";
// Briques communes d'un pilote à transport réseau (Redis, et demain Kafka, NATS…) :
// la file d'envoi bornée (canaux prioritaires hors quota) et le tri de l'entrée
// (écho, sceau, refus comptés) — jamais recopiées dans un pilote.
export {
  BackplanePublishQueue,
  DEFAULT_MAX_QUEUE_BYTES,
  type BackplaneNotice,
  type BackplaneNoticeSeverity,
} from "./nodefony/src/backplane/publishQueue";
export { BackplaneIngress } from "./nodefony/src/backplane/ingress";
export type { IClusterProbeTransport } from "./nodefony/src/cluster/ClusterProbeClient";
export type { RawWsConnection } from "./nodefony/src/transport/WsConnectionTransport";
export type {
  IRealtimeProbe,
  IRealtimeHealth,
  IRealtimeClusterHealth,
  IRealtimeChannelStat,
  IRealtimeConnProbe,
} from "./nodefony/interfaces/IRealtimeProbe";

// Seam sécurité #2 — contrats handshake authenticators (P13 Bloc A étape 6).
export type { IRealtimeToken } from "./nodefony/interfaces/IRealtimeToken";
export type { IRealtimeHandshake } from "./nodefony/interfaces/IRealtimeHandshake";
export type { IRealtimeAuthenticator } from "./nodefony/interfaces/IRealtimeAuthenticator";
export type {
  IRealtimeAuthenticatorMatcher,
  ICompiledRealtimeMatcher,
} from "./nodefony/interfaces/IRealtimeAuthenticatorMatcher";
