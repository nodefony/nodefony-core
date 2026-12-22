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
 */
import type {
  IHttpStreamAddress,
  IHttpStreamAsk,
  IHttpStreamSource,
} from "./http";
import { sourceLife } from "./lifecycle";
import { settleOnAbort } from "./settleOnAbort";
import { SourceError } from "./types";
import type { ISourceHost, SourceLoss, SourceTracks } from "./types";

/** Constante de temps du fondu (s) ; à 8 τ, −70 dB : on peut couper. */
const TAU_S = 0.01;
/** Le fondu part après l'avance du rendu sur `currentTime` (s) : jamais dans son passé. */
const LEAD_S = 0.02;
const FADED_MS = 110;
/** Ce qu'un élément doit avoir joué pour qu'on le dise audible (s). */
const SOUNDING_S = 0.1;
/** Une adresse qui accepte sans jamais rien envoyer (ms). */
const SILENT_MS = 15_000;
/** Deux pauses plus proches que cela : quelqu'un d'autre tient le son (ms). */
const FOUGHT_MS = 2000;
/** Les attentes avant de reprendre un flux perdu (ms) ; la dernière se répète. */
const RETRY_MS = [1000, 2000, 5000, 10_000, 30_000] as const;

/** Attend `ms`, ou l'annulation. */
const pause = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
    if (signal?.aborted === true) done();
  });

/** Une connexion qui joue, muette tant qu'on ne la monte pas. */
interface IDeck {
  readonly audio: HTMLAudioElement;
  readonly gain: GainNode;
  readonly drop: () => void;
}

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

/** Ouvre une connexion ; `play()` est appelé DANS l'appel (le geste). */
const tuneIn = async (
  url: string,
  host: ISourceHost,
  signal: AbortSignal,
  out: AudioNode,
): Promise<IDeck> => {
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
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    node = host.element(audio, "cors");
    node.connect(gain).connect(out);
    const silent = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new SourceError("network", "adresse sans réponse"));
      }, SILENT_MS);
    });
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
    await settleOnAbort(
      Promise.race([sounding(), silent]),
      signal,
      () => undefined,
    );
    return { audio, gain, drop };
  } catch (e) {
    const refusal = refusalOf(e, audio);
    drop();
    throw refusal;
  } finally {
    clearTimeout(timer);
  }
};

export async function openHttpStream(
  ask: IHttpStreamAsk,
  host: ISourceHost,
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
  let deck: IDeck;
  try {
    deck = await tuneIn(ask.url, host, host.signal, out);
  } catch (e) {
    unplug();
    throw e;
  }
  let { url, label } = ask;
  const sound: SourceTracks = [
    { id: "main", label: "Son", lang: null, layout: "stereo", node: out },
  ];
  const fade = (d: IDeck, to: 0 | 1): void => {
    d.gain.gain.setTargetAtTime(to, context.currentTime + LEAD_S, TAU_S);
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
  /** La dernière relance après une pause venue d'ailleurs (ms). */
  let resumed = -Infinity;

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
    const { audio } = next;
    const on = (type: string, run: () => void): void => {
      audio.addEventListener(type, () => {
        // Remplacée : ce qu'elle dit encore ne compte plus.
        if (deck === next && life.state.phase !== "closed") run();
      });
    };
    on("waiting", () => {
      if (life.state.phase === "ready") life.become({ phase: "waiting" });
      clearTimeout(frozen);
      frozen = setTimeout(() => {
        lose("network");
      }, SILENT_MS);
    });
    on("playing", () => {
      clearTimeout(frozen);
      if (life.state.phase === "waiting") life.become({ phase: "ready" });
    });
    // Un direct ne se met pas en pause : une touche du système ou un casque
    // débranché l'a fait à notre place.
    on("pause", () => {
      if (audio.ended || audio.error !== null) return;
      // Aussitôt remise en pause : on ne se dispute pas le son, on reprendra.
      const now = performance.now();
      const fought = now - resumed < FOUGHT_MS;
      resumed = now;
      if (fought) lose("gone");
      else
        audio.play().catch(() => {
          lose("gone");
        });
    });
    on("ended", () => {
      lose("network");
    });
    on("error", () => {
      lose(audio.error?.code === 3 ? "format" : "network");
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
        const next = await tuneIn(url, host, signal, out);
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
      next = await tuneIn(to.url, host, signal, out);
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
