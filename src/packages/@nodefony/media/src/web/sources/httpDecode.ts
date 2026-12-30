/**
 * Un flux de son par adresse dont la lib décode le son elle-même, chargé à la
 * demande. Pourquoi : dans Safari, un `<audio>` lu sans fin joue mais ne
 * donne que du silence à `createMediaElementSource` (mesuré, 27.2 : AAC et
 * MP3, même origine ou non ; un son de durée finie passe). Un relais n'y
 * changerait rien.
 *
 * `fetch` (WHATWG Fetch, réponse lue au fil de l'eau) → trames
 * ({@link AudioStreamDemuxer}) → décodeur et processeur de la source
 * « fichier » ({@link openContainerSource}). AAC (ADTS) et MP3 seulement.
 *
 * Le retard sur le direct : une station envoie d'abord quelques secondes
 * d'avance, gardées comme réserve contre les trous, comme dans un `<audio>`.
 * Consommée, elle se refait à {@link RESERVE_S} avant de repartir. Contexte
 * suspendu longtemps : la connexion est refaite, sur le direct.
 */
import { AudioStreamDemuxer } from "../../format/audioStream";
import type { IByteSource } from "../../format/core/types";
import { openContainerSource } from "../container/source";
import type { IContainerSource } from "../container/source";
import type { IDeck, Tune } from "./httpLive";
import { settleOnAbort } from "./settleOnAbort";
import { SourceError } from "./types";
import type { SourceLoss } from "./types";

/** Les octets viennent du flux, pas d'une adresse qu'on relit. */
const NO_BYTES: IByteSource = {
  size: 0,
  read: () => Promise.resolve(new Uint8Array(0)),
};

/** Ce qu'il faut d'avance pour partir, et pour repartir après un trou (s). */
const RESERVE_S = 1;
/** Son arrêté plus longtemps que cela : on revient au direct (ms). */
const STALE_MS = 3000;

/** Les refus du lecteur et du décodeur, par leur code (D11). */
const refusalOf = (e: unknown): SourceError => {
  if (e instanceof SourceError) return e;
  const reason =
    typeof e === "object" && e !== null && "reason" in e ? e.reason : null;
  return reason === "truncated"
    ? new SourceError("network", "le flux s'arrête aussitôt", { cause: e })
    : reason === "signature" || reason === "unsupported"
      ? new SourceError("unsupported", "flux ni AAC (ADTS) ni MP3", {
          cause: e,
        })
      : new SourceError("format", "flux illisible", { cause: e });
};

/** Le son sort vraiment ; contexte suspendu : rien n'avancera, rien à attendre. */
const sounding = (
  source: IContainerSource,
  context: BaseAudioContext,
): Promise<void> =>
  new Promise((resolve, reject) => {
    const off = source.on("state", (state) => {
      if (state === "waiting" || state === "paused") return;
      off();
      if (state === "playing") resolve();
      else reject(new SourceError("network", "le flux s'arrête aussitôt"));
    });
    source.play();
    if (context.state !== "running") {
      off();
      resolve();
    }
  });

export const tuneDecoded: Tune = (url, { context }, signal, out) => {
  const gain = context.createGain();
  gain.gain.value = 0;
  gain.connect(out);
  const quit = new AbortController();
  let source: IContainerSource | null = null;
  const drop = (): void => {
    quit.abort();
    signal.removeEventListener("abort", drop);
    gain.disconnect();
    void source?.close();
  };
  if (signal.aborted) drop();
  else signal.addEventListener("abort", drop);

  const open = async (): Promise<IDeck> => {
    try {
      const reply = await fetch(url, {
        cache: "no-store",
        signal: quit.signal,
      }).catch((e: unknown) => {
        throw new SourceError(
          "network",
          "adresse sans réponse, ou interdite à cette page (CORS)",
          { cause: e },
        );
      });
      if (!reply.ok || reply.body === null)
        throw new SourceError("network", `HTTP ${String(reply.status)}`);
      const reader = reply.body.getReader();
      // Une connexion coupée finit le flux : c'est la reprise qui en juge.
      const demuxer = new AudioStreamDemuxer(() =>
        reader.read().then(
          ({ value }) => value ?? null,
          () => null,
        ),
      );
      const opened = await openContainerSource(NO_BYTES, {
        context,
        demuxer: () => demuxer,
        resumeS: RESERVE_S,
      });
      source = opened;
      // Partie pendant l'ouverture : `drop` ne l'avait pas vue.
      if (quit.signal.aborted) throw new SourceError("aborted", "annulée");
      opened.tracks[0]?.node.connect(gain);
      await sounding(opened, context);
      signal.removeEventListener("abort", drop);
      return {
        gain,
        drop,
        listen: ({ waiting, playing, lost }) => {
          /** Finie : sa connexion est rendue, sans attendre la suivante. */
          const over = (loss: SourceLoss): void => {
            quit.abort();
            lost(loss);
          };
          opened.on("state", (state) => {
            if (state === "waiting") waiting();
            else if (state === "playing") playing();
            else if (state === "ended") over("network");
          });
          opened.on("error", () => {
            over("format");
          });
          // Arrêté, le processeur ne tire plus : la station continue, et la
          // suite serait jouée en retard pour toujours. L'ancienne sonne
          // jusqu'à ce que la neuve la remplace.
          let since = context.state === "running" ? null : performance.now();
          context.addEventListener(
            "statechange",
            () => {
              if (context.state !== "running") since ??= performance.now();
              else {
                const stale =
                  since !== null && performance.now() - since > STALE_MS;
                since = null;
                if (stale) lost("network");
              }
            },
            { signal: quit.signal },
          );
        },
      };
    } catch (e) {
      drop();
      throw refusalOf(e);
    }
  };
  return settleOnAbort(open(), signal, (late) => {
    late.drop();
  });
};
