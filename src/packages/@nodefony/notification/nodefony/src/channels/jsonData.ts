import { NotificationError } from "../errors/NotificationError";

/** Profondeur d'imbrication admise d'une donnée libre : au-delà, refus (pile bornée). */
const MAX_DEPTH = 32;

/**
 * Dit si `value` traverse JSON sans être déformée : chaîne, nombre fini,
 * booléen, `null`, tableau ou objet SIMPLE de telles valeurs. Refuse ce que
 * `JSON.stringify` change en silence — `Date` (devient une chaîne), octets
 * (`{"0":…}`), `undefined` et fonctions (retirés), `NaN` (devient `null`),
 * `bigint` (lève), classes (perdent leur prototype).
 */
function isJsonValue(value: unknown, depth: number): boolean {
  if (value === null) return true;
  switch (typeof value) {
    case "string":
    case "boolean":
      return true;
    case "number":
      return Number.isFinite(value);
    case "object": {
      if (depth >= MAX_DEPTH) return false;
      if (Array.isArray(value)) {
        for (const item of value) {
          if (!isJsonValue(item, depth + 1)) return false;
        }
        return true;
      }
      const proto: unknown = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) return false;
      for (const item of Object.values(value)) {
        if (!isJsonValue(item, depth + 1)) return false;
      }
      return true;
    }
    // Ce que JSON retire (`undefined`, fonction, symbole) ou refuse (`bigint`).
    case "bigint":
    case "function":
    case "symbol":
    case "undefined":
      return false;
  }
  // `typeof` d'une valeur `unknown` : TS ne tient pas le `switch` pour exhaustif.
  return false;
}

/**
 * Vérifie qu'une donnée libre est un objet JSON fidèle et borné : le message
 * est rangé en base (ADR-0031 N3) et relu tel quel au réessai — ce que JSON
 * déforme partirait autrement au premier essai et autrement au second.
 *
 * @param value - la donnée proposée.
 * @param field - nom du champ, pour l'erreur.
 * @param maxBytes - taille sérialisée maximale, en octets UTF-8.
 * @param channel - canal du message, pour l'erreur.
 * @throws NotificationError `NOTIFICATION_INVALID_DATA` nommant le champ, jamais sa valeur.
 */
export function assertJsonObject(
  value: unknown,
  field: string,
  maxBytes: number,
  channel: string,
): asserts value is Readonly<Record<string, unknown>> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !isJsonValue(value, 0)
  ) {
    throw new NotificationError(
      `« ${field} » doit être un objet JSON simple (ni tableau, ni Date, ni octets, ni nombre non fini)`,
      "NOTIFICATION_INVALID_DATA",
      { channel, field },
    );
  }
  const size = Buffer.byteLength(JSON.stringify(value), "utf8");
  if (size > maxBytes) {
    throw new NotificationError(
      `« ${field} » pèse ${size} octets sérialisé, au plus ${maxBytes}`,
      "NOTIFICATION_INVALID_DATA",
      { channel, field, size, maxBytes },
    );
  }
}
