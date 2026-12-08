/**
 * Plages d'octets (RFC 9110 §14) — ce qu'une requête obtient d'une
 * représentation de longueur connue : la représentation entière (200), une
 * tranche (206) ou un refus (416).
 *
 * Fonctions PURES : la décision ne lit ni en-tête ni horloge. Le contrôleur
 * rassemble les entrées et répond ; un fichier (`renderMediaStream`) et des
 * octets en mémoire (`renderBytes`) passent par la MÊME décision, pour qu'une
 * règle normée n'ait qu'une implémentation.
 */

import { ifRangeHolds } from "./conditionalRequest";
import type { IValidators } from "./conditionalRequest";

/** Tranche retenue d'une représentation : positions d'octets INCLUSES, `start <= end`. */
export interface IByteRange {
  /** Position du premier octet servi. */
  readonly start: number;
  /** Position du dernier octet servi (incluse), jamais au-delà de `length - 1`. */
  readonly end: number;
}

/**
 * Verdict d'une plage demandée : une tranche à servir (206), `"unsatisfiable"`
 * (416), ou `null` pour servir la représentation entière (200).
 */
export type ByteRangeOutcome = IByteRange | "unsatisfiable" | null;

/** En-têtes de la requête que la décision lit, en minuscules comme Node les rend. */
export interface IByteRangeRequest {
  readonly range?: string | undefined;
  readonly "if-range"?: string | undefined;
}

/**
 * Analyse un en-tête `Range` à une seule plage, en octets (RFC 9110 §14.1.2).
 *
 * Ne décide que de la SYNTAXE et des bornes. Pour savoir si une requête doit
 * recevoir une tranche — méthode, `If-Range` —, appeler
 * {@link selectByteRange}, qui s'appuie sur elle.
 *
 * @example
 * ```ts
 * parseByteRange("bytes=0-99", 1000);   // { start: 0, end: 99 }
 * parseByteRange("bytes=-100", 1000);   // { start: 900, end: 999 } — les 100 derniers
 * parseByteRange("bytes=5000-", 1000);  // "unsatisfiable" → 416
 * parseByteRange("bytes=0-1,5-9", 1000); // null — multi-plage ignorée → 200
 * ```
 *
 * @param range - valeur brute de l'en-tête `Range` (ex. `bytes=0-499`, `bytes=-500`).
 * @param length - taille de la représentation sélectionnée, en octets.
 * @returns les bornes `{ start, end }` ramenées dans la représentation ;
 *   `"unsatisfiable"` si la plage est valide mais tombe hors de la
 *   représentation (416, RFC 9110 §15.5.17) ; `null` si l'en-tête doit être
 *   ignoré — unité autre que `bytes`, plusieurs plages, syntaxe invalide.
 *   Un serveur PEUT ignorer un `Range` (§14.2) : on répond alors 200 complet,
 *   jamais une erreur.
 */
export function parseByteRange(
  range: string,
  length: number,
): ByteRangeOutcome {
  // Découpe au premier `=` puis `trim`, sans expression : `/^\s*bytes\s*=\s*(.+)$/i`
  // revenait en arrière en temps quadratique sur une chaîne hostile (ReDoS,
  // CodeQL) — et cette fonction est publique, elle reçoit n'importe quelle chaîne.
  const equals = range.indexOf("=");
  if (equals === -1) return null;
  if (range.slice(0, equals).trim().toLowerCase() !== "bytes") return null;
  const spec = range.slice(equals + 1).trim();
  if (spec.includes(",")) return null;
  const parts = /^(\d*)-(\d*)$/.exec(spec);
  if (!parts) return null;
  // Groupes `(\d*)` : toujours présents, vides au pire.
  const [, first = "", last = ""] = parts;
  if (first === "" && last === "") return null;
  if (first === "") {
    // Suffixe `bytes=-N` : les N derniers octets (§14.1.2 suffix-range).
    const suffix = parseInt(last, 10);
    if (suffix === 0 || length === 0) return "unsatisfiable";
    return { start: Math.max(0, length - suffix), end: length - 1 };
  }
  const start = parseInt(first, 10);
  if (last !== "" && start > parseInt(last, 10)) return null;
  if (start >= length) return "unsatisfiable";
  const end =
    last === "" ? length - 1 : Math.min(parseInt(last, 10), length - 1);
  return { start, end };
}

/**
 * Décide ce qu'une requête obtient d'une représentation de `length` octets —
 * la règle complète de RFC 9110 §14, partagée par toute réponse qui honore
 * `Range`.
 *
 * - `Range` n'a de sens que sur un GET (§14.2) : un HEAD qui en porte un rend
 *   les en-têtes du GET complet, jamais un 206.
 * - Une condition `If-Range` fausse fait IGNORER `Range` (§13.1.5) : la
 *   représentation part entière, un client ne recolle jamais deux versions.
 *   Sans validateur, `If-Range` ne tient jamais.
 * - Le reste relève de {@link parseByteRange}.
 *
 * Les préconditions (`If-Match`, `If-None-Match`…) se jugent AVANT, par
 * `evaluatePreconditions` : on ne décide d'une plage que pour servir.
 *
 * @param method - méthode de la requête
 * @param request - en-têtes `range` et `if-range` de la requête
 * @param validators - validateurs de la représentation servie
 * @param length - taille de la représentation, en octets
 * @returns la tranche à servir (206), `"unsatisfiable"` (416), ou `null`
 *   pour servir la représentation entière (200)
 */
export function selectByteRange(
  method: string,
  request: IByteRangeRequest,
  validators: IValidators,
  length: number,
): ByteRangeOutcome {
  const range = request.range;
  if (range === undefined || method !== "GET") return null;
  const ifRange = request["if-range"];
  if (ifRange !== undefined && !ifRangeHolds(ifRange, validators)) return null;
  return parseByteRange(range, length);
}

/**
 * Valeur de `Content-Range` (RFC 9110 §14.4) : `bytes <start>-<end>/<length>`
 * pour une tranche servie (206) ; pour un refus (416, §15.5.17), la tranche
 * est remplacée par un astérisque, suivi de `/<length>`.
 *
 * @param range - la tranche servie, ou `null` pour un refus
 * @param length - taille de la représentation complète, en octets
 */
export function contentRange(range: IByteRange | null, length: number): string {
  return range === null
    ? `bytes */${length}`
    : `bytes ${range.start}-${range.end}/${length}`;
}
