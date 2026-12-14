import type {
  IAdminApi,
  IAdminDescriptor,
  IAdminEndpoint,
  IAdminRequest,
  IChannelPolicy,
  IInstanceErrorHealth,
} from "nodefony";
import type { ISecurityZone } from "@nodefony/http";
import { ProcessProbe, Nodefony, readOrmHealth } from "nodefony";
import { getRealtimeHub } from "./RealtimeHub";
import type { RealtimeHub } from "./RealtimeHub";
import type { IZoneNameReach, ZoneRouteOnly } from "./zoneDirectory";
import { listBackplaneDrivers } from "../backplane/backplaneRegistry";
import { clusterProbeHealth } from "../cluster/ClusterProbeClient";
import type {
  IRealtimeHealth,
  IRealtimeClusterHealth,
} from "../../interfaces/IRealtimeProbe";

// Sonde process du worker (CPU/mém/event-loop) — 1 instance/process (deltas par
// intervalle). Lue dans buildOwnHealth → voyage dans le report de sonde (cluster) puis le
// snapshot pod → la vue « salle des machines » a les stats process PAR worker. lazy : le
// monitor event-loop ne s'active qu'au 1ᵉʳ read(). SERVEUR (ProcessProbe = node:perf_hooks).
const processProbe = new ProcessProbe();

/**
 * Producteur `IAdminApi` de la **socket Nodefony** — exposé sous
 * `/nodefony/realtime/api/*`. Surface l'**auto-observabilité** du {@link RealtimeHub}
 * (la socket s'observe à travers elle-même) : canaux, fan-out, connexions et surtout
 * **backpressure** (`bufferedAmount` = blocker mémoire #1 du multiplexing N canaux/1 WS).
 *
 * Namespace `realtime` (pas `studio`/`framework`) car la socket est une couche du
 * framework, pas de Studio : le jour où `@nodefony/realtime` (P13.1) existera, ce
 * producteur y déménagera sans changer le contrat. Réutilisé par l'endpoint HTTP
 * (1ᵉʳ paint) ET par le ticker hub realtime `nodefony:socket` (push live).
 *
 * Endpoints :
 *  - `GET /nodefony/realtime/api/health` → vue POD agrégée ({@link IRealtimeClusterHealth})
 *    en cluster avec sonde active, sinon snapshot per-instance ({@link IRealtimeHealth}).
 */

/**
 * Santé per-instance de CE worker : lecture pure du hub ({@link RealtimeHub.probe}) +
 * identité process. Aucune I/O, jamais throw. C'est ce que chaque worker **remonte** au
 * master (Phase 4c) et le fallback quand il n'y a pas d'agrégat.
 */
/**
 * Compteurs d'erreurs Syslog du worker (cumuls monotones), ou `undefined` si le kernel/son
 * syslog n'est pas joignable. Lecture pure de 2 entiers (0 scan du ring buffer).
 */
function readInstanceErrorHealth(): IInstanceErrorHealth | undefined {
  const syslog = Nodefony.getKernel()?.syslog;
  if (!syslog) return undefined;
  return { errorTotal: syslog.errorTotal, criticTotal: syslog.criticTotal };
}

export function buildOwnHealth(): IRealtimeHealth {
  const health: IRealtimeHealth = {
    instanceId: String(process.pid),
    ...getRealtimeHub().probe(),
    process: processProbe.read(),
  };
  // Sondes per-instance NON realtime (additif, omis si absent → non-breaking) :
  const orm = readOrmHealth();
  if (orm) health.orm = orm;
  const errors = readInstanceErrorHealth();
  if (errors) health.errors = errors;
  // Ce qu'on POURRAIT brancher (registre ouvert), à côté de ce qui EST branché
  // (`backplane.driver`). Sans cette liste, un écran d'admin ne peut que constater
  // l'actif — jamais dire qu'une alternative est déjà disponible dans le process.
  // Lecture pure (clés d'une Map) ; le tableau n'est alloué qu'à la demande de sonde.
  const drivers = listBackplaneDrivers();
  if (drivers.length) health.backplaneDrivers = drivers;
  return health;
}

/**
 * Construit la **santé de la socket** servie par l'endpoint/le canal `nodefony:socket` :
 * la **vue POD agrégée** si la sonde cluster est branchée et a reçu un snapshot du master
 * (Phase 4c, push), sinon la **vue per-instance** (mono-process, sonde désactivée, ou cold
 * start). Lecture pure, jamais throw. Async pour matcher la signature des tickers broker.
 *
 * @returns {@link IRealtimeClusterHealth} (cluster) ou {@link IRealtimeHealth} (per-instance).
 */
export async function buildRealtimeHealth(): Promise<
  IRealtimeHealth | IRealtimeClusterHealth
> {
  return clusterProbeHealth() ?? buildOwnHealth();
}

/**
 * Un nom temps réel tel que `nodefony inspect realtime` le rend : qui le
 * sert, dans quelle zone, jusqu'où une socket l'atteint, ce qui le garde.
 */
export interface IRealtimeReachRow {
  /** Canal, motif, action ou entrée. */
  readonly name: string;
  readonly kind: IZoneNameReach["kind"];
  /** Nom de la zone du pare-feu ; `(hors zone)` ; `—` si non calculée. */
  readonly zone: string;
  /** Contrôleur qui le déclare, et ses routes WebSocket. */
  readonly controller: string;
  /** `toute la zone`, ou pourquoi sa seule route. */
  readonly reach: string;
  /** La serrure : clauses du nom, et rôles de la zone quand ils s'appliquent. */
  readonly lock: string;
}

/**
 * Pourquoi un nom n'est servi que par sa route, en clair et COURT : le tableau
 * d'`inspect` tient en 80 colonnes, la serrure doit y rester visible. Le
 * détail de chaque raison vit dans le skill `nodefony-add-realtime-channel`.
 */
const ROUTE_ONLY_REASON: Record<ZoneRouteOnly, string> = {
  "no-websocket-route": "injoignable : aucune route WS",
  "route-params": "sa route : paramètres",
  "bypass-firewall": "sa route : hors pare-feu",
  "own-guard": "sa route : garde propre",
  "zone-undecided": "sa route : zone non calculable",
  "two-zones": "sa route : deux zones",
  initialize: "sa route : initialize()",
  "alone-in-zone": "sa route : seul de sa zone",
  "declared-twice": "sa route : nom en double",
  "factory-override": "sa route : fabrique surchargée",
  "protocol-name": "sa route : protocole",
};

/** Les clauses d'une politique, en clair. */
function policyClauses(
  policy: IChannelPolicy,
  prefix: string,
  out: string[],
): void {
  if (policy.roles !== undefined && policy.roles.length > 0)
    out.push(`${prefix}rôles ${policy.roles.join(" | ")}`);
  if (policy.scopes !== undefined && policy.scopes.length > 0)
    out.push(`${prefix}scopes ${policy.scopes.join(" | ")}`);
  if (policy.authenticated === true && policy.roles === undefined)
    out.push(`${prefix}authentifié`);
  if (policy.authenticated === false) out.push(`${prefix}public`);
  if (policy.allow !== undefined) out.push(`${prefix}allow()`);
}

/**
 * La serrure d'un nom : ce que sa politique exige, et les rôles de la zone
 * quand le verrou dit que c'est elle qui tranche le rôle. Le verrou décrit sa
 * propre règle (`roleDecidedBy`) : rien n'est redéduit ici.
 */
function describeLock(hub: RealtimeHub, entry: IZoneNameReach): string {
  const writing = entry.kind === "action" || entry.kind === "entrée";
  const decidedBy = hub.roleDecidedBy(entry.name, writing);
  if (decidedBy === null)
    return hub.hasFrameAuthorizer()
      ? "verrou qui ne se décrit pas"
      : "aucun verrou (sans sécurité)";
  if (decidedBy === "system") return "règle système de la plateforme";
  const parts: string[] = [];
  const declared = hub.resolveChannelPolicies(entry.name);
  if (declared !== null) {
    policyClauses(declared.policy, "", parts);
    if (writing && declared.write !== null)
      policyClauses(declared.write, "écriture : ", parts);
  }
  const zone: ISecurityZone | null | undefined = entry.zone;
  if (
    decidedBy === "zone" &&
    zone?.security === true &&
    zone.roles !== null &&
    zone.roles.length > 0
  )
    parts.push(`rôles de la zone ${zone.roles.join(" | ")}`);
  if (entry.routeOnly === "own-guard") parts.push("garde de la route");
  return parts.length === 0 ? "libre" : parts.join(" · ");
}

/**
 * Canal → zone → serrure : chaque nom temps réel déclaré, avec la zone du
 * contrôleur qui le sert, jusqu'où une socket l'atteint (ADR-0022 §11) et ce
 * qui le garde. Chemin froid (introspection).
 *
 * @param hub - le hub du process.
 * @param needle - filtre facultatif (nom, zone ou contrôleur, sans casse).
 * @returns une ligne par nom ; vide sans registre (démarrage pas fini).
 */
export function buildRealtimeReach(
  hub: RealtimeHub,
  needle?: string,
): IRealtimeReachRow[] {
  const entries = hub.zoneDirectory?.describe() ?? [];
  const wanted = needle?.toLowerCase();
  const rows: IRealtimeReachRow[] = [];
  for (const entry of entries) {
    const zone =
      entry.zone === undefined
        ? "—"
        : entry.zone === null
          ? "(hors zone)"
          : entry.zone.name;
    const controller =
      entry.paths.length === 0
        ? entry.controller
        : `${entry.controller} ${entry.paths.join(", ")}`;
    if (
      wanted !== undefined &&
      !entry.name.toLowerCase().includes(wanted) &&
      !zone.toLowerCase().includes(wanted) &&
      !controller.toLowerCase().includes(wanted)
    )
      continue;
    // Ordre des clés = ordre des colonnes, celui du titre : canal → zone →
    // serrure. Le tableau d'`inspect` retire les DERNIÈRES faute de place.
    rows.push({
      name: entry.name,
      zone,
      lock: describeLock(hub, entry),
      reach:
        entry.routeOnly === null
          ? "toute la zone"
          : ROUTE_ONLY_REASON[entry.routeOnly],
      kind: entry.kind,
      controller,
    });
  }
  return rows;
}

const descriptor: IAdminDescriptor = {
  label: "Realtime",
  icon: "wifi",
  order: 3,
};

/**
 * Construit le producteur `IAdminApi` de la socket (namespace `"realtime"`).
 *
 * @returns le contrat admin, prêt à `broker.register()`.
 */
export function createRealtimeAdminApi(): IAdminApi {
  const endpoints: IAdminEndpoint[] = [
    {
      path: "health",
      summary:
        "Santé de la socket (per-instance) — canaux + abonnés, fan-out (publish/livraisons), connexions, octets/frames, backpressure (bufferedAmount max/total, slow-consumers).",
      handler: () => buildRealtimeHealth(),
    },
    {
      path: "zones",
      summary:
        "Canal → zone → serrure : chaque nom temps réel déclaré, le contrôleur et la zone qui le servent, " +
        "jusqu'où une socket l'atteint (toute la zone ou sa seule route, et pourquoi), ce qui le garde. " +
        "Optional ?q= narrows (name, zone, controller).",
      handler: (request: IAdminRequest) => {
        const q = request.query.q;
        return buildRealtimeReach(
          getRealtimeHub(),
          typeof q === "string" && q !== "" ? q : undefined,
        );
      },
    },
  ];

  return {
    adminNamespace: "realtime",
    adminDescriptor: () => descriptor,
    adminEndpoints: () => endpoints,
  };
}
