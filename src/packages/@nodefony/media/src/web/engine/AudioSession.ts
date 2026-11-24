/**
 * Session — epic §4.1 et §9 `engine/AudioSession.ts`, réduite : `unlock()`
 * sur geste, état natif + `interrupted` dérivé, latences. (Ni `devicechange`
 * ni `setSinkId` : la TV n'a qu'une sortie.)
 *
 * Ses changements d'état partent sur le bus reçu (`onSessionState`).
 *
 * La session POSSÈDE le contexte, unique pour la page, et ne le crée jamais
 * en dur : elle le reçoit d'une fabrique (tests, rendu hors temps réel).
 */
import { fireMedia } from "../../model/events";
import type { IMediaBus } from "../../model/events";
import type { ILatencyReport, SessionState } from "../../model/types";

/**
 * @param native - `AudioContext.state`, ou `null` tant qu'aucun contexte n'existe
 * @param resumeFailed - le dernier `resume()` a été rejeté ou n'a pas abouti
 */
export function deriveSessionState(
  native: string | null,
  resumeFailed: boolean,
): SessionState {
  if (native === null) return "suspended";
  if (native === "running" || native === "closed") return native;
  if (native === "interrupted") return "interrupted";
  return resumeFailed ? "interrupted" : "suspended";
}

/** Latences du contexte, en ms au dixième (absentes sur certains navigateurs). */
export function latencyOf(ctx: {
  baseLatency?: number;
  outputLatency?: number;
}): ILatencyReport {
  const ms = (s: number | undefined) =>
    typeof s === "number" && Number.isFinite(s)
      ? Math.round(s * 10000) / 10
      : null;
  return { base: ms(ctx.baseLatency), output: ms(ctx.outputLatency) };
}

export interface IAudioSessionOptions {
  /** Fabrique du contexte (injection : tests, `latencyHint` différent). */
  createContext?: () => AudioContext;
  /** Délai au-delà duquel un `resume()` sans réponse compte comme un échec. */
  resumeTimeoutMs?: number;
}

export interface IAudioSession {
  readonly state: SessionState;
  readonly latency: ILatencyReport;
  /** Le contexte, ou `null` avant le premier `unlock()`. */
  readonly context: AudioContext | null;
  /**
   * Crée le contexte (au premier appel) et le fait tourner. À appeler DANS un
   * geste utilisateur. Rend l'état obtenu ; ne lève jamais.
   */
  unlock(): Promise<SessionState>;
  /** Suspend le contexte : il ne consomme plus rien. ⚠ fige toute vidéo qui y est liée. */
  suspend(): Promise<void>;
  /** Ferme le contexte. DÉFINITIF. */
  close(): Promise<void>;
}

const nativeState = (context: AudioContext): string => context.state;

export const hasAudioContext = (): boolean =>
  typeof globalThis.AudioContext === "function";

/**
 * @param bus - où publier `onSessionState` (le centre de notification du
 *   service média) : la session n'a pas d'abonnés à elle.
 */
export function createAudioSession(
  bus: IMediaBus,
  options: IAudioSessionOptions = {},
): IAudioSession {
  const createContext =
    options.createContext ??
    // "playback" : blocs plus grands, moins de réveils — le Pi décode déjà la
    // vidéo, et un lecteur TV n'a que faire de 10 ms de latence en moins.
    (() => new AudioContext({ latencyHint: "playback" }));
  const resumeTimeoutMs = options.resumeTimeoutMs ?? 1500;

  let ctx: AudioContext | null = null;
  let resumeFailed = false;
  let last: SessionState = "suspended";

  const current = (): SessionState =>
    deriveSessionState(ctx === null ? null : ctx.state, resumeFailed);
  const publish = () => {
    const now = current();
    if (now === last) return;
    last = now;
    fireMedia(bus, "onSessionState", now);
  };

  const resume = async (context: AudioContext): Promise<void> => {
    if (context.state === "running" || context.state === "closed") return;
    // Sans geste, Chrome ne REJETTE pas `resume()` : la promesse reste en
    // attente. Un délai en fait un échec, sinon `interrupted` ne sortirait jamais.
    const late = new Promise<false>((resolve) => {
      setTimeout(() => resolve(false), resumeTimeoutMs);
    });
    const done = context.resume().then(
      () => true,
      () => false,
    );
    const ok = await Promise.race([done, late]);
    // Relu par une fonction : après l'`await`, l'état a pu changer, ce que
    // le rétrécissement de type fait plus haut ne sait pas.
    resumeFailed = !ok && nativeState(context) !== "running";
  };

  return {
    get state() {
      return current();
    },
    get latency() {
      return ctx === null ? { base: null, output: null } : latencyOf(ctx);
    },
    get context() {
      return ctx;
    },
    async unlock() {
      if (!hasAudioContext() && options.createContext === undefined)
        return current();
      if (ctx === null) {
        ctx = createContext();
        ctx.addEventListener("statechange", () => {
          if (ctx?.state === "running") resumeFailed = false;
          publish();
        });
      }
      await resume(ctx);
      publish();
      return current();
    },
    async suspend() {
      if (ctx?.state === "running") await ctx.suspend().catch(() => undefined);
      publish();
    },
    async close() {
      if (ctx !== null && ctx.state !== "closed") await ctx.close();
      publish();
    },
  };
}
