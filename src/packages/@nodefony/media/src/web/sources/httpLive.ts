/**
 * Le code d'un flux de son par adresse (`http.ts`), chargé à la demande.
 *
 * Un `<audio>` par CONNEXION : `createMediaElementSource` lie un élément à son
 * nœud pour toujours, et changer l'adresse d'un élément qui joue le coupe net.
 * La neuve joue donc d'abord, muette, puis les deux se croisent derrière un
 * nœud de sortie qui, lui, ne change jamais.
 *
 *   <audio> A ─ gain ─┐
 *                     ├─ sortie (stable, stéréo) ─ tranche
 *   <audio> B ─ gain ─┘
 *
 * La sortie est aussi reliée, muette, au contexte : un `<audio>` dont personne
 * ne tire le son n'avance pas (mesuré dans Chrome) ; une station ouverte
 * mais pas encore sur une tranche prendrait du retard sur le direct.
 *
 * Au repos : un élément, trois gains, aucun minuteur.
 *
 * Une connexion est un `IDeck` : l'élément (ici), ou le son décodé par la lib
 * (`httpDecode.ts`, pour Safari). Le reste, reprise comprise, est commun.
 */
import type {
  IHttpStreamAddress,
  IHttpStreamAsk,
  IHttpStreamOptions,
  IHttpStreamSource,
} from "./http";
import { isWebKit } from "../engine/deviceEntry";
import { FADED_MS, fadeTo, pause } from "./fades";
import { sourceLife } from "./lifecycle";
import { settleOnAbort } from "./settleOnAbort";
import { SourceError } from "./types";
import type { ISourceHost, SourceLoss, SourceTracks } from "./types";

/** Ce qu'un élément doit avoir joué pour qu'on le dise audible (s). */
const SOUNDING_S = 0.1;
/** Une adresse qui accepte sans jamais rien envoyer (ms). */
const SILENT_MS = 15_000;
/** Deux pauses plus proches que cela : quelqu'un d'autre tient le son (ms). */
const FOUGHT_MS = 2000;
/** Les attentes avant de reprendre un flux perdu (ms) ; la dernière se répète. */
const RETRY_MS = [1000, 2000, 5000, 10_000, 30_000] as const;

/** Une connexion qui joue, muette tant qu'on ne la monte pas. */
export interface IDeck {
  readonly gain: GainNode;
  readonly drop: () => void;
  /** Ce qui lui arrive, une fois à l'antenne. */
  readonly listen: (on: IDeckEvents) => void;
}
export interface IDeckEvents {
  readonly waiting: () => void;
  readonly playing: () => void;
  readonly lost: (loss: SourceLoss) => void;
}
/** Ouvre une connexion qui sonne ; appelé DANS le geste. Refus : `SourceError`. */
export type Tune = (
  url: string,
  host: ISourceHost,
  signal: AbortSignal,
  out: AudioNode,
) => Promise<IDeck>;

const refusalOf = (e: unknown, audio: HTMLAudioElement): SourceError => {
  if (e instanceof SourceError) return e;
  const name = e instanceof Error ? e.name : "";
  // HTML, `MediaError` : 3 (DECODE), le contenu ; 4 (SRC_NOT_SUPPORTED) couvre
  // aussi bien une adresse absente, un refus CORS et un format inconnu — le
  // navigateur ne dit pas lequel.
  return name === "NotAllowedError"
    ? new SourceError("denied", "lecture refusée sans un geste", { cause: e })
    : audio.error?.code === 3
      ? new SourceError("format", "flux illisible", { cause: e })
      : audio.error !== null || name === "NotSupportedError"
        ? new SourceError(
            "network",
            "adresse sans réponse, interdite à cette page (CORS), ou format inconnu",
            { cause: e },
          )
        : new SourceError(
            "failed",
            e instanceof Error ? e.message : String(e),
            {
              cause: e,
            },
          );
};

const listenTo = (
  audio: HTMLAudioElement,
  { waiting, playing, lost }: IDeckEvents,
  /** Levé quand la connexion s'en va : sa mise en pause n'est plus une nouvelle. */
  signal: AbortSignal,
): void => {
  const on = (type: string, run: () => void): void => {
    audio.addEventListener(type, run, { signal });
  };
  /** La dernière relance après une pause venue d'ailleurs (ms). */
  let resumed = -Infinity;
  on("waiting", waiting);
  on("playing", playing);
  // Un direct ne se met pas en pause : une touche du système ou un casque
  // débranché l'a fait à notre place.
  on("pause", () => {
    if (audio.ended || audio.error !== null) return;
    // Aussitôt remise en pause : on ne se dispute pas le son, on reprendra.
    const now = performance.now();
    const fought = now - resumed < FOUGHT_MS;
    resumed = now;
    if (fought) lost("gone");
    else
      audio.play().catch(() => {
        lost("gone");
      });
  });
  on("ended", () => {
    lost("network");
  });
  on("error", () => {
    lost(audio.error?.code === 3 ? "format" : "network");
  });
};

/** Par un `<audio>` ; `play()` est appelé DANS l'appel (le geste). */
const tuneElement: Tune = async (url, host, signal, out) => {
  const audio = new Audio();
  audio.crossOrigin = "anonymous";
  audio.preload = "none";
  audio.src = url;
  const gain = host.context.createGain();
  gain.gain.value = 0;
  let node: AudioNode | null = null;
  const gone = new AbortController();
  const drop = (): void => {
    gone.abort();
    node?.disconnect();
    gain.disconnect();
    audio.pause();
    // HTML, « Best practices for authors using media elements » : sans
    // adresse, puis `load()` — la connexion est rendue tout de suite.
    audio.removeAttribute("src");
    audio.load();
  };
  try {
    node = host.element(audio, "cors");
    node.connect(gain).connect(out);
    const sounding = async (): Promise<void> => {
      await audio.play();
      // `play()` tient sa promesse avant que le son sorte du nœud (mesuré
      // dans Chrome) : croiser tout de suite ferait un creux.
      // Contexte suspendu : rien n'avancera, rien à attendre.
      while (
        host.context.state === "running" &&
        audio.currentTime < SOUNDING_S &&
        !gone.signal.aborted
      )
        await pause(20, gone.signal);
    };
    await settleOnAbort(sounding(), signal, () => undefined);
    return {
      gain,
      drop,
      listen: (on) => {
        listenTo(audio, on, gone.signal);
      },
    };
  } catch (e) {
    const refusal = refusalOf(e, audio);
    drop();
    throw refusal;
  }
};

/** De quoi ouvrir : par l'élément, ou par le décodage de la lib. */
export const httpStreamOpener = async ({
  sound = "auto",
}: Pick<IHttpStreamOptions, "sound"> = {}) => {
  const tune =
    sound === "decode" || (sound === "auto" && isWebKit())
      ? (await import("./httpDecode")).tuneDecoded
      : tuneElement;
  return (ask: IHttpStreamAsk, host: ISourceHost): Promise<IHttpStreamSource> =>
    openHttpStream(ask, host, tune);
};

async function openHttpStream(
  ask: IHttpStreamAsk,
  host: ISourceHost,
  tune: Tune,
): Promise<IHttpStreamSource> {
  const { context } = host;
  const out = context.createGain();
  // Stéréo, toujours : une station mono y est copiée à gauche et à droite.
  out.channelCount = 2;
  out.channelCountMode = "explicit";
  const pull = context.createGain();
  pull.gain.value = 0;
  out.connect(pull).connect(context.destination);
  const unplug = (): void => {
    out.disconnect();
    pull.disconnect();
  };
  /** Une connexion qui sonne, ou un refus au bout de `SILENT_MS`. */
  const tuneIn = async (to: string, signal: AbortSignal): Promise<IDeck> => {
    const own = new AbortController();
    const quit = (): void => {
      own.abort();
    };
    const late = { is: false };
    const timer = setTimeout(() => {
      late.is = true;
      quit();
    }, SILENT_MS);
    if (signal.aborted) quit();
    else signal.addEventListener("abort", quit);
    try {
      return await tune(to, host, own.signal, out);
    } catch (e) {
      throw late.is ? new SourceError("network", "adresse sans réponse") : e;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", quit);
    }
  };
  let deck: IDeck;
  try {
    deck = await tuneIn(ask.url, host.signal);
  } catch (e) {
    unplug();
    throw e;
  }
  let { url, label } = ask;
  const sound: SourceTracks = [
    { id: "main", label: "Son", lang: null, layout: "stereo", node: out },
  ];
  const fade = (d: IDeck, to: 0 | 1): void => {
    fadeTo(context, d.gain, to);
  };

  /** La connexion en cours d'essai (chargement ou reprise) : la suivante l'annule. */
  let attempt = new AbortController();
  const renew = (): AbortSignal => {
    attempt.abort();
    attempt = new AbortController();
    return attempt.signal;
  };
  let loading = false;
  /** Le son manque depuis un moment : la connexion est peut-être figée, sans que rien ne le dise. */
  let frozen: ReturnType<typeof setTimeout> | undefined;

  const life = sourceLife(async () => {
    attempt.abort();
    clearTimeout(frozen);
    fade(deck, 0);
    await pause(FADED_MS);
    deck.drop();
    unplug();
  });

  /** Met cette connexion à l'antenne ; l'ancienne se tait puis s'en va. */
  const air = (next: IDeck, old: IDeck | null): void => {
    deck = next;
    clearTimeout(frozen);
    fade(next, 1);
    if (old !== null) {
      fade(old, 0);
      void pause(FADED_MS).then(old.drop);
    }
    // Remplacée : ce qu'elle dit encore ne compte plus.
    const current = (): boolean =>
      deck === next && life.state.phase !== "closed";
    next.listen({
      waiting: () => {
        if (!current()) return;
        if (life.state.phase === "ready") life.become({ phase: "waiting" });
        clearTimeout(frozen);
        frozen = setTimeout(() => {
          lose("network");
        }, SILENT_MS);
      },
      playing: () => {
        if (!current()) return;
        clearTimeout(frozen);
        if (life.state.phase === "waiting") life.become({ phase: "ready" });
      },
      lost: (loss) => {
        if (current()) lose(loss);
      },
    });
  };

  const lose = (loss: SourceLoss): void => {
    clearTimeout(frozen);
    if (life.state.phase !== "lost") life.become({ phase: "lost", loss });
    // Un chargement en cours : c'est lui qui remplace, ou qui relance la reprise.
    if (!loading) void recover(renew());
  };
  const recover = async (signal: AbortSignal): Promise<void> => {
    for (let n = 0; ; n++) {
      await pause(RETRY_MS[Math.min(n, RETRY_MS.length - 1)] ?? 1000, signal);
      if (signal.aborted || context.state === "closed") return;
      try {
        const next = await tuneIn(url, signal);
        // Annulée au moment même où elle arrivait.
        if (attempt.signal !== signal || attempt.signal.aborted) {
          next.drop();
          return;
        }
        air(next, deck);
        life.become({ phase: "ready" });
        return;
      } catch {
        // Toujours rien : l'attente suivante est plus longue.
      }
    }
  };

  const load = async (
    to: IHttpStreamAddress,
  ): Promise<"applied" | "superseded"> => {
    if (life.state.phase === "closed") return "superseded";
    const conclude = host.rekey(to.url);
    const signal = renew();
    loading = true;
    let next: IDeck | null = null;
    try {
      next = await tuneIn(to.url, signal);
    } catch (e) {
      conclude(false);
      if (signal.aborted) return "superseded";
      loading = false;
      if (life.state.phase === "lost") void recover(renew());
      throw e;
    }
    if (signal.aborted) {
      next.drop();
      conclude(false);
      return "superseded";
    }
    loading = false;
    ({ url, label } = to);
    conclude(true);
    air(next, deck);
    life.become({ phase: "ready" });
    life.tell("label");
    return "applied";
  };

  air(deck, null);
  return {
    id: host.id,
    type: host.type,
    kind: ask.kind ?? "broadcast",
    get label() {
      return label;
    },
    get url() {
      return url;
    },
    sound,
    image: null,
    transport: null,
    get state() {
      return life.state;
    },
    onChange: life.onChange,
    load,
    close: life.close,
  };
}
