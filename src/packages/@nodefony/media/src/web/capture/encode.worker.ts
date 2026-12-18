/**
 * Le Worker d'encodage d'une prise MP4 (`createMp4Capture`, `worker`) : le
 * cœur (`encoder.ts`) hors du fil de la page. Il reçoit les images
 * (transférées : la poignée passe, pas les pixels), les paquets du son par
 * un canal direct avec le processeur (le fil de la page n'y est pour rien),
 * les phrases ; il rend les octets à écrire, un à la fois, chacun acquitté
 * par la page qui tient la cible.
 */
import { pipeReceiver } from "../engine/frames";
import { createEncoderCore, readError, sendError, tagged } from "./encoder";
import type {
  FromEncoder,
  IEncoderCore,
  IEncoderStats,
  ToEncoder,
} from "./encoder";

const post = (message: FromEncoder, transfer: Transferable[] = []): void => {
  // Le fil d'un Worker : `postMessage(message, { transfer })` (les types DOM le voient en fenêtre).
  self.postMessage(message, { transfer });
};

let core: IEncoderCore | null = null;
/** Le canal direct des images (un mélangeur), son décalage d'horloge, ce qu'il a perdu. */
let unpipe: (() => void) | null = null;
let k = 0;
let pipeDropped = 0;
/** Les images sautées par l'envoyeur du canal comptent avec celles du cœur. */
const withPipe = (stats: IEncoderStats): IEncoderStats =>
  pipeDropped === 0
    ? stats
    : { ...stats, dropped: stats.dropped + pipeDropped, pipe: pipeDropped };
let next = 0;
const waiting = new Map<number, { ok: () => void; ko: (e: Error) => void }>();
/** Une écriture de la page : rendue quand elle l'a faite (ou refusée). */
/**
 * Des octets à rendre à la page : une copie à eux, TRANSFÉRÉE (une recopie,
 * bornée à leur taille ; un clone copierait tout le tampon sous la vue, et
 * transférer celui de l'écrivain le lui retirerait).
 */
const own = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => bytes.slice();

const ask = (
  message: (id: number) => FromEncoder,
  transfer: Transferable[] = [],
): Promise<void> =>
  new Promise((ok, ko) => {
    const id = ++next;
    waiting.set(id, { ok, ko });
    post(message(id), transfer);
  });

self.addEventListener("message", (e: MessageEvent<unknown>) => {
  const m = e.data;
  if (!tagged<ToEncoder>(m)) return;
  switch (m.t) {
    case "start":
      try {
        core = createEncoderCore(m.start, {
          write: (data) => {
            const bytes = own(data);
            return ask((id) => ({ t: "write", id, bytes }), [bytes.buffer]);
          },
          writeAt: (offset, data) => {
            const bytes = own(data);
            return ask(
              (id) => ({ t: "writeAt", id, offset, bytes }),
              [bytes.buffer],
            );
          },
          segment: (segment) => {
            const bytes = own(segment.bytes);
            return ask(
              (id) => ({ t: "segment", id, segment: { ...segment, bytes } }),
              [bytes.buffer],
            );
          },
          close: () => ask((id) => ({ t: "close", id })),
          stats: (stats) => post({ t: "stats", stats: withPipe(stats) }),
          restart: (count) => post({ t: "restart", count }),
          fail: (error) => post({ t: "fail", error: sendError(error) }),
          // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
          endAudio: () => m.port.postMessage("end"),
        });
      } catch (error) {
        post({ t: "refused", error: sendError(error) });
        return;
      }
      m.port.addEventListener("message", (p: MessageEvent<unknown>) =>
        core?.packet(p.data),
      );
      m.port.start();
      post({ t: "ready" });
      return;
    case "origin":
      core?.origin(m.frame);
      return;
    case "frame":
      if (core === null) m.frame.close();
      else core.frame(m.frame, m.ts);
      post({ t: "took" });
      return;
    case "pipe":
      unpipe?.();
      k = m.k;
      unpipe = pipeReceiver(m.port, (frame, at, dropped) => {
        pipeDropped = dropped;
        const ts = Math.round((at / 1000 + k) * 1e6);
        // Avant le départ de la prise : pas de la prise.
        if (core === null || ts < 0) frame.close();
        else core.frame(frame, ts);
      });
      return;
    case "clock":
      k = m.k;
      return;
    case "unpipe":
      unpipe?.();
      unpipe = null;
      return;
    case "packet":
      core?.packet(m.data);
      return;
    case "cue":
      core?.cue(m.text, m.at, m.maxS);
      return;
    case "stop":
      if (core === null) return;
      core.stop(m.end, m.running).then(
        (stats) => post({ t: "done", stats: withPipe(stats) }),
        (error: unknown) => post({ t: "stopped", error: sendError(error) }),
      );
      return;
    case "abort":
      unpipe?.();
      unpipe = null;
      core?.abort();
      return;
    case "ack": {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error === undefined) w?.ok();
      else w?.ko(readError(m.error));
      return;
    }
  }
});
