import { Readable } from "node:stream";
import HttpError from "../../errors/httpError";
import type { ContextType } from "../../../service/http-kernel";

/**
 * L'erreur 413 d'un corps qui dépasse sa borne EN COURS de réception (RFC 9110
 * §15.5.14) — même message pour un corps lu par le pipeline et pour un corps
 * laissé en flux à l'action.
 *
 * @param max - la borne dépassée, en octets.
 * @param context - le contexte de la requête, porté par l'erreur.
 * @returns l'erreur à rendre.
 */
export function bodyTooLarge(max: number, context?: ContextType): HttpError {
  return new HttpError(
    `Request body exceeds maxBodySize (${max} bytes)`,
    413,
    context,
  );
}

/**
 * Flux qui borne un corps de requête lu par l'action (`bodyStream`) : il rend
 * les octets du corps tels quels et se détruit sur une erreur 413 dès que le
 * total dépasse la borne — l'itération de l'action rejette, le pipeline rend
 * l'erreur et règle le sort de la connexion.
 *
 * La source n'est touchée qu'à la PREMIÈRE lecture : une action qui ne lit pas
 * laisse le corps intact, et la réponse en décide comme d'un corps non lu.
 * Détruit, le flux se détache de la source et la remet en marche sans lecteur :
 * le reste du corps est jeté au fil de l'eau, jamais retenu.
 *
 * N'est posé que pour un corps de longueur INCONNUE : une longueur annoncée est
 * jugée avant l'action, et tenue ensuite par le protocole (RFC 9112 §6.3,
 * RFC 9113 §8.1.1).
 */
export class BodyLimitStream extends Readable {
  readonly #source: Readable;
  readonly #max: number;
  readonly #context: ContextType | undefined;
  #received = 0;
  #started = false;

  /**
   * @param source - le corps brut de la requête.
   * @param max - borne en octets (≥ 1).
   * @param context - le contexte de la requête, porté par l'erreur 413.
   */
  constructor(source: Readable, max: number, context?: ContextType) {
    super();
    this.#source = source;
    this.#max = max;
    this.#context = context;
  }

  override _read(): void {
    const source = this.#source;
    if (this.#started) {
      source.resume();
      return;
    }
    this.#started = true;
    source.on("data", this.#onData);
    source.on("end", this.#onEnd);
    source.on("error", this.#onError);
    source.on("close", this.#onClose);
  }

  override _destroy(
    error: Error | null,
    callback: (error?: Error | null) => void,
  ): void {
    const source = this.#source;
    if (this.#started) {
      source.removeListener("data", this.#onData);
      source.removeListener("end", this.#onEnd);
      source.removeListener("error", this.#onError);
      source.removeListener("close", this.#onClose);
      // Le reste du corps : jeté, sans lecteur. La connexion se règle à la
      // réponse (`closeUnfinishedRequest`).
      if (!source.readableEnded && !source.destroyed) source.resume();
    }
    callback(error);
  }

  readonly #onData = (chunk: Buffer | string): void => {
    this.#received +=
      typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
    if (this.#received > this.#max) {
      this.destroy(bodyTooLarge(this.#max, this.#context));
      return;
    }
    if (!this.push(chunk)) this.#source.pause();
  };

  readonly #onEnd = (): void => {
    this.push(null);
  };

  readonly #onError = (error: Error): void => {
    this.destroy(error);
  };

  readonly #onClose = (): void => {
    // Fermée avant la fin : client parti en plein envoi.
    if (!this.#source.readableEnded) {
      this.destroy(new Error("Request body aborted by the client"));
    }
  };
}
