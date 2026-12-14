import { channelPatternWeight, compileChannelPattern } from "nodefony";
import type { ISecurityZone } from "@nodefony/http";
import type { IDeclaredRealtimeNames } from "../../decorators/realtimeDecorators";
import { isProtocolMethod } from "./frameAdmission";

/**
 * Une socket par ZONE (ADR-0022 §11) : quels contrôleurs temps réel une
 * connexion atteint, au-delà de celui de sa route.
 *
 * Tout se calcule au démarrage, une fois : la poignée de main ne paie qu'une
 * lecture de `Map`, et la trame chaude rien. Une connexion dont la zone ne
 * compte qu'un contrôleur n'a aucune vue — elle se comporte exactement comme
 * avant.
 */

/** Ce que le démarrage sait d'une route WebSocket d'un contrôleur. */
export interface IZoneRouteFacts {
  /** Chemin déclaré de la route. */
  readonly path: string;
  /** Le chemin porte des paramètres (`/room/:id`) : sa zone dépend de la requête. */
  readonly params: boolean;
  /** La route contourne le pare-feu (`bypassFirewall`). */
  readonly bypassFirewall: boolean;
  /** L'action porte sa propre garde (`@IsGranted`, `@RequireScope`…). */
  readonly guarded: boolean;
}

/**
 * La zone d'un contrôleur, d'après ses routes WebSocket — ou `undefined` quand
 * il ne partage pas sa socket et n'est joignable que par SA route.
 *
 * Non partagé : aucune route WebSocket ; une route à paramètres, qui contourne
 * le pare-feu, ou gardée au-delà de sa zone (sa porte a un vigile de plus) ;
 * une zone que le chemin seul ne décide pas (hôte) ; des routes dans deux
 * zones. `null` : hors de toute zone.
 *
 * @param routes - les routes WebSocket du contrôleur.
 * @param zoneOfPath - zone d'un chemin (`IFirewallGate.zoneOfPath`).
 */
export function controllerZone(
  routes: readonly IZoneRouteFacts[],
  zoneOfPath: (path: string) => ISecurityZone | null | undefined,
): ISecurityZone | null | undefined {
  if (routes.length === 0) return undefined;
  let found: ISecurityZone | null | undefined = undefined;
  for (const route of routes) {
    if (route.params || route.bypassFirewall || route.guarded) return undefined;
    const zone = zoneOfPath(route.path);
    if (zone === undefined) return undefined;
    if (found === undefined) found = zone;
    else if (found !== zone) return undefined;
  }
  return found;
}

/** Un contrôleur candidat au partage, tel que le démarrage le décrit. */
export interface IZoneCandidate {
  /** Sa classe : clé de la poignée de main et de l'instanciation. */
  readonly ctor: object;
  /** Désignation pour le journal (`module:Classe`, fichier). */
  readonly label: string;
  /** Sa zone ({@link controllerZone}) ; `undefined` = non partagé. */
  readonly zone: ISecurityZone | null | undefined;
  /** Noms décorés. */
  readonly names: IDeclaredRealtimeNames;
  /**
   * La classe surcharge `createRealtimeChannel` : ses MOTIFS décorés ne se
   * partagent pas — la surcharge décide seule de ce qu'elle sert, et ne se
   * sonde pas sans démarrer son producteur.
   */
  readonly overridesFactory: boolean;
}

/** Motif de canal décoré, servi par une classe de la zone. */
interface IZonePattern {
  readonly re: RegExp;
  readonly weight: number;
  readonly owner: object;
}

/** Ce que les contrôleurs d'une même zone servent, nom par nom. */
export interface IRealtimeZoneShare {
  /** La zone ; `null` hors de toute zone. */
  readonly zone: ISecurityZone | null;
  /** Canal exact → classe qui le sert. Un nom ambigu n'y figure pas. */
  readonly channels: ReadonlyMap<string, object>;
  /** Action → classe. */
  readonly actions: ReadonlyMap<string, object>;
  /** Entrée → classe. */
  readonly inbound: ReadonlyMap<string, object>;
  /**
   * La classe dont un MOTIF décoré sert `channel` — le plus spécifique
   * d'abord ; `undefined` si aucun, ou si deux classes s'en disputent un de
   * même poids. Chemin froid (`subscribe`).
   */
  patternOwner(channel: string): object | undefined;
}

/** La vue d'une PORTE : sa zone, et ce que les AUTRES y servent. */
export interface IZoneDoorView {
  readonly share: IRealtimeZoneShare;
  /** Canaux exacts servis par une autre classe (accueil). */
  readonly foreignChannels: readonly string[];
  /** Actions servies par une autre classe (accueil). */
  readonly foreignActions: readonly string[];
  /** Entrées servies par une autre classe (table entrante de la connexion). */
  readonly foreignInbound: readonly string[];
}

/** Les ressources d'une zone, et le registre d'ambiguïtés qui les construit. */
class ZoneShare implements IRealtimeZoneShare {
  readonly zone: ISecurityZone | null;
  readonly channels = new Map<string, object>();
  readonly actions = new Map<string, object>();
  readonly inbound = new Map<string, object>();
  readonly patterns: IZonePattern[] = [];
  readonly members: IZoneCandidate[] = [];

  constructor(zone: ISecurityZone | null) {
    this.zone = zone;
  }

  patternOwner(channel: string): object | undefined {
    let owner: object | undefined = undefined;
    let weight = -1;
    for (const pattern of this.patterns) {
      // Triés du plus lourd au plus léger : passé ce poids, plus rien ne gagne.
      if (pattern.weight < weight) break;
      if (!pattern.re.test(channel)) continue;
      if (owner !== undefined && owner !== pattern.owner) return undefined;
      owner = pattern.owner;
      weight = pattern.weight;
    }
    return owner;
  }
}

/** Sortes de noms, pour le registre et le message d'ambiguïté. */
type NameKind = "canal" | "action" | "entrée";

/**
 * Inscrit chaque nom d'une sorte ; un nom déclaré par deux classes de la zone
 * est RETIRÉ — chacune le sert alors par sa seule route — et signalé.
 */
function claimNames(
  table: Map<string, object>,
  kind: NameKind,
  share: ZoneShare,
  byLabel: Map<object, string>,
  report: (message: string) => void,
): (candidate: IZoneCandidate, name: string) => void {
  const ambiguous = new Set<string>();
  return (candidate, name) => {
    if (ambiguous.has(name)) return;
    const owner = table.get(name);
    if (owner === undefined) {
      table.set(name, candidate.ctor);
      return;
    }
    if (owner === candidate.ctor) return;
    table.delete(name);
    ambiguous.add(name);
    report(
      `temps réel : ${kind} « ${name} » déclaré(e) par ${byLabel.get(owner) ?? "?"} ` +
        `ET par ${candidate.label}, dans la zone ${zoneLabel(share.zone)} — ` +
        `aucune autre route de la zone ne le sert, chacun le garde pour SA ` +
        `route. Renomme l'un des deux pour qu'une seule socket suffise ` +
        `(ADR-0022 §11).`,
    );
  };
}

/** Nom de zone lisible. */
function zoneLabel(zone: ISecurityZone | null): string {
  return zone === null ? "(hors zone)" : `« ${zone.name} »`;
}

/**
 * Le registre des zones temps réel d'une application, calculé au démarrage.
 */
export class RealtimeZoneDirectory {
  readonly #doors: Map<object, IZoneDoorView>;
  readonly #servedIn: Map<string, string>;

  constructor(
    doors: Map<object, IZoneDoorView>,
    servedIn: Map<string, string>,
  ) {
    this.#doors = doors;
    this.#servedIn = servedIn;
  }

  /**
   * La vue d'une porte, si sa zone compte d'autres contrôleurs ET si la zone
   * constatée de la connexion est bien celle calculée au démarrage — sinon
   * `null` : la connexion ne sert que son contrôleur.
   *
   * @param door - classe du contrôleur de la route.
   * @param zone - zone posée par le pare-feu sur la connexion.
   */
  doorOf(door: object, zone: ISecurityZone | null): IZoneDoorView | null {
    const view = this.#doors.get(door);
    return view?.share.zone === zone ? view : null;
  }

  /**
   * La zone (nommée) où un canal exact est servi, pour expliquer un refus en
   * développement ; `null` s'il ne l'est dans aucune.
   */
  zoneServing(channel: string): string | null {
    return this.#servedIn.get(channel) ?? null;
  }

  /** Nombre de portes qui partagent leur socket (sonde, tests). */
  get sharingDoors(): number {
    return this.#doors.size;
  }
}

/**
 * Construit le registre : regroupe les contrôleurs par zone, attribue chaque
 * nom à sa classe, signale les ambiguïtés sans bloquer le démarrage.
 *
 * @param candidates - les contrôleurs temps réel de l'application.
 * @param report - journal d'une ambiguïté (ERROR).
 */
export function buildZoneDirectory(
  candidates: readonly IZoneCandidate[],
  report: (message: string) => void,
): RealtimeZoneDirectory {
  const shares = new Map<ISecurityZone | null, ZoneShare>();
  const servedIn = new Map<string, string>();
  const byLabel = new Map<object, string>();
  for (const candidate of candidates) {
    byLabel.set(candidate.ctor, candidate.label);
    const zone = candidate.zone;
    if (zone === undefined) continue;
    if (zone !== null)
      for (const name of candidate.names.channels)
        if (!name.includes("*") && !servedIn.has(name))
          servedIn.set(name, zone.name);
    let share = shares.get(zone);
    if (share === undefined) {
      share = new ZoneShare(zone);
      shares.set(zone, share);
    }
    share.members.push(candidate);
  }

  const doors = new Map<object, IZoneDoorView>();
  for (const share of shares.values()) {
    // Seul dans sa zone : rien à partager, aucune vue.
    if (share.members.length < 2) continue;
    const channel = claimNames(share.channels, "canal", share, byLabel, report);
    const action = claimNames(share.actions, "action", share, byLabel, report);
    const entry = claimNames(share.inbound, "entrée", share, byLabel, report);
    const patternSources = new Map<string, object | null>();
    for (const member of share.members) {
      for (const name of member.names.channels) {
        if (!name.includes("*")) channel(member, name);
        else if (!member.overridesFactory) {
          const owner = patternSources.get(name);
          if (owner === undefined) patternSources.set(name, member.ctor);
          else if (owner !== null && owner !== member.ctor) {
            patternSources.set(name, null);
            report(
              `temps réel : motif « ${name} » déclaré par ${byLabel.get(owner) ?? "?"} ` +
                `ET par ${member.label}, dans la zone ${zoneLabel(share.zone)} — ` +
                `aucune autre route de la zone ne le sert (ADR-0022 §11).`,
            );
          }
        }
      }
      for (const name of member.names.actions) action(member, name);
      // Une entrée au nom du protocole est déjà retirée à la porte : la zone ne
      // la rouvre pas (`ping` passe sans juge).
      for (const name of member.names.inbound)
        if (!isProtocolMethod(name)) entry(member, name);
    }
    for (const [source, owner] of patternSources) {
      if (owner === null) continue;
      const re = compileChannelPattern(source);
      if (re !== null)
        share.patterns.push({
          re,
          weight: channelPatternWeight(source),
          owner,
        });
    }
    share.patterns.sort((a, b) => b.weight - a.weight);
    for (const member of share.members) {
      const view: IZoneDoorView = {
        share,
        foreignChannels: foreignNames(share.channels, member.ctor),
        foreignActions: foreignNames(share.actions, member.ctor),
        foreignInbound: foreignNames(share.inbound, member.ctor),
      };
      doors.set(member.ctor, view);
    }
  }
  return new RealtimeZoneDirectory(doors, servedIn);
}

/** Les noms d'une table servis par une AUTRE classe que `door`. */
function foreignNames(
  table: ReadonlyMap<string, object>,
  door: object,
): readonly string[] {
  const out: string[] = [];
  for (const [name, owner] of table) if (owner !== door) out.push(name);
  return Object.freeze(out);
}
