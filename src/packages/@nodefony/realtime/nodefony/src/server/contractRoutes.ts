import {
  BootConfigurationError,
  bridgeServesVerb,
  isSimpleRouteTemplate,
} from "nodefony";
import type { BridgeVerb } from "nodefony";
import { isRecord } from "../guards";

/**
 * Une route montée, vue par le contrôle des routes de contrat : son chemin
 * complet, les méthodes qu'elle accepte et les schémas qu'elle valide.
 */
export interface IMountedBridgeRoute {
  /** Chemin complet, préfixe du contrôleur compris (`/chat/send`). */
  readonly path: string;
  /** Méthodes acceptées, en capitales ; `undefined` = aucune déclarée (tous les verbes HTTP, jamais la socket). */
  readonly methods: ReadonlySet<string> | undefined;
  /** Schémas d'entrée de l'action (`schema` de la route), ou `null`. */
  readonly schema: {
    readonly body?: unknown;
    readonly query?: unknown;
    readonly params?: unknown;
  } | null;
}

const BRIDGE_VERBS: ReadonlySet<string> = new Set<BridgeVerb>([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
]);
const ROUTE_PARTS = ["body", "query", "params"] as const;

/** Chemin comparable : barres finales retirées, la racine reste `/`. */
function normalizePath(path: string): string {
  let end = path.length;
  while (end > 1 && path.charCodeAt(end - 1) === 47 /* "/" */) end--;
  return end === path.length ? path : path.slice(0, end);
}

/** Réponse partagée d'une classe sans table : aucune allocation. */
const NO_METHOD_NAMES: readonly string[] = Object.freeze([]);

/**
 * Les noms d'actions qu'une classe de contrôleur déclare en statique
 * (`static readonly serverMethods = { … } satisfies ContractMethodNames<C>`) —
 * ceux que sa zone partage alors avec les noms décorés (#1311). Vide quand
 * elle n'en déclare pas.
 *
 * @param ctor - la classe du contrôleur.
 * @returns les noms, dans l'ordre de la table.
 * @throws BootConfigurationError si la table n'est pas `{ "<action>": true }`.
 */
export function readContractMethodNames(ctor: object): readonly string[] {
  const table: unknown = Reflect.get(ctor, "serverMethods");
  if (table === undefined) return NO_METHOD_NAMES;
  if (!isRecord(table) || !Object.values(table).every((v) => v === true)) {
    throw new BootConfigurationError(
      `${typeof ctor === "function" ? ctor.name : "(contrôleur)"} : « serverMethods » ` +
        `doit être un objet { "<action>": true } (ContractMethodNames<C>).`,
    );
  }
  return Object.keys(table);
}

/**
 * La classe sert-elle des actions par une surcharge de `realtimeActions()` sans
 * en lister les noms dans `serverMethods` ? Ses actions ne répondent alors que
 * sur SA route : une socket ouverte par un voisin de zone y reçoit `-32601`
 * sans explication — d'où l'avertissement du démarrage (#1311).
 *
 * @param ctor - la classe du contrôleur.
 * @param baseActions - `realtimeActions` de la classe de base, comparée par
 *   IDENTITÉ (aucun appel) : une classe qui ne la surcharge pas n'a pas de table.
 * @returns `true` quand la table existe et qu'aucun nom n'est déclaré.
 */
export function hasUndeclaredActionTable(
  ctor: object,
  baseActions: unknown,
): boolean {
  const proto: unknown = Reflect.get(ctor, "prototype");
  if (typeof proto !== "object" || proto === null) return false;
  if (Reflect.get(proto, "realtimeActions") === baseActions) return false;
  return readContractMethodNames(ctor).length === 0;
}

/**
 * Lit la table `serverRoutes` qu'une classe de contrôleur déclare en statique —
 * `null` quand elle n'en déclare pas (aucun contrôle).
 *
 * @param ctor - la classe du contrôleur.
 * @returns la table, ou `null`.
 * @throws BootConfigurationError si la table n'est pas un objet.
 */
export function readContractRoutes(
  ctor: object,
): Record<string, unknown> | null {
  const table: unknown = Reflect.get(ctor, "serverRoutes");
  if (table === undefined) return null;
  if (!isRecord(table)) {
    throw new BootConfigurationError(
      `${typeof ctor === "function" ? ctor.name : "(contrôleur)"} : « serverRoutes » ` +
        `doit être un objet { "<VERBE> <chemin>": { body?, query? } }.`,
    );
  }
  return table;
}

/**
 * Vérifie, au démarrage, que chaque route du contrat est SERVIE par le pont :
 * une route montée au même chemin, qui accepte le verbe par la socket, et dont
 * les schémas sont LES MÊMES OBJETS que ceux que la table déclare. Coût nul par
 * requête : la vérification n'a lieu qu'une fois.
 *
 * Sans elle, un contrat qui type `chat.post("/chat/send", …)` compilerait
 * contre une route absente, servie en HTTP seulement, ou validant un autre
 * schéma — et l'erreur n'apparaîtrait qu'au premier appel.
 *
 * @param owner - nom de la classe qui déclare la table (pour le message).
 * @param table - la table `serverRoutes` (`"<VERBE> <chemin>"` → `{ body?, query? }`).
 * @param mounted - les routes montées.
 * @throws BootConfigurationError à la première entrée qui n'est pas servie ;
 *   le message nomme la classe, l'entrée et la cause.
 */
export function assertContractRoutes(
  owner: string,
  table: Record<string, unknown>,
  mounted: readonly IMountedBridgeRoute[],
): void {
  for (const entry in table) {
    const where = `${owner}.serverRoutes « ${entry} »`;
    const space = entry.indexOf(" ");
    const verb = space === -1 ? "" : entry.slice(0, space);
    const rawPath = space === -1 ? "" : entry.slice(space + 1);
    if (!BRIDGE_VERBS.has(verb) || rawPath.charCodeAt(0) !== 47) {
      throw new BootConfigurationError(
        `${where} : la clé s'écrit "<VERBE> <chemin>", VERBE parmi ` +
          `${[...BRIDGE_VERBS].join(", ")}, chemin commençant par « / ».`,
      );
    }
    const declared = table[entry];
    if (!isRecord(declared)) {
      throw new BootConfigurationError(
        `${where} : la valeur s'écrit { body?, query?, params? } (les schémas de la route).`,
      );
    }
    for (const key in declared) {
      if (key !== "body" && key !== "query" && key !== "params") {
        throw new BootConfigurationError(
          `${where} : clé « ${key} » inconnue — seuls body, query et params se déclarent.`,
        );
      }
    }
    // Un gabarit de contrat n'admet que des segments `{nom}` entiers : la
    // socket le remplit avec la grammaire simple du cœur (`fillRoutePath`), et
    // une contrainte en ligne ou un segment facultatif y seraient lus autrement
    // que par le routeur. Une telle route se contraint par `requirements`.
    if (!isSimpleRouteTemplate(rawPath)) {
      throw new BootConfigurationError(
        `${where} : seuls des segments « {nom} » entiers se déclarent dans un ` +
          `contrat — pas de contrainte en ligne « {id}(\\d+) », de segment ` +
          `facultatif « {slug}? » ni de variable collée « .{format} ». ` +
          `Contraindre la variable par « requirements » sur la route.`,
      );
    }
    const path = normalizePath(rawPath);
    const atPath = mounted.filter((r) => normalizePath(r.path) === path);
    if (atPath.length === 0) {
      throw new BootConfigurationError(
        `${where} : aucune route montée au chemin ${path}.`,
      );
    }
    // La règle même du routeur (`bridgeServesVerb`, au cœur) : ce que le
    // démarrage accepte, le pont le sert — jamais une seconde lecture.
    const route = atPath.find((r) => bridgeServesVerb(r.methods, verb));
    if (route === undefined) {
      throw new BootConfigurationError(
        `${where} : la route ${path} ne sert pas ${verb} par la socket — ` +
          `ses méthodes doivent inclure "${verb}" et "WEBSOCKET"` +
          `${verb === "GET" ? " (ou « WEBSOCKET » seul)" : ""}.`,
      );
    }
    for (const part of ROUTE_PARTS) {
      const expected = declared[part];
      const actual = route.schema?.[part];
      if (expected !== actual) {
        throw new BootConfigurationError(
          `${where} : le schéma « ${part} » ${
            expected === undefined
              ? "n'est pas déclaré, mais la route en valide un"
              : actual === undefined
                ? "est déclaré, mais la route n'en valide aucun"
                : "n'est pas celui que la route valide (même objet attendu)"
          }.`,
        );
      }
    }
  }
}
