import { SourceError } from "../types";
import type { SourceRefusal } from "../types";
import type { EmbedRefusal } from "./types";

/** Un refus du pilote `embed` : le code commun (`reason`), et le sien (`detail`). */
export class EmbedError extends SourceError {
  constructor(
    reason: SourceRefusal,
    readonly detail: EmbedRefusal,
    message: string,
    options?: ErrorOptions,
  ) {
    super(reason, message, options);
  }
}
