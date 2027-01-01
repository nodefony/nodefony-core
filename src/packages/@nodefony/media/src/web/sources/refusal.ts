import { SourceError, isSourceError } from "./types";
import type { SourceRefusal } from "./types";

/**
 * Les refus que le navigateur nomme (W3C Media Capture and Streams,
 * `getUserMedia` ; HTML, `play()`). `AbortError` n'y est pas : il dit
 * une panne du matériel, pas une annulation.
 */
const NAMED: ReadonlyMap<string, SourceRefusal> = new Map([
  ["NotAllowedError", "denied"],
  ["SecurityError", "denied"],
  ["NotFoundError", "missing"],
  ["OverconstrainedError", "missing"],
  ["NotSupportedError", "unsupported"],
]);

const nameOf = (e: unknown): string =>
  typeof e === "object" &&
  e !== null &&
  "name" in e &&
  typeof e.name === "string"
    ? e.name
    : "";
/** Toute panne d'un pilote devient une erreur à code (D11) ; l'origine reste dans `cause`. */
export const refusalOf = (e: unknown): SourceError =>
  isSourceError(e)
    ? e
    : e instanceof Error
      ? new SourceError(NAMED.get(nameOf(e)) ?? "failed", e.message, {
          cause: e,
        })
      : new SourceError(NAMED.get(nameOf(e)) ?? "failed", "source refusée", {
          cause: e,
        });
