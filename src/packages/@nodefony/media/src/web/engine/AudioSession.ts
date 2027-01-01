/**
 * Session — epic §4.1 et §9 `engine/AudioSession.ts`, réduite : `unlock()`
 * sur geste, état natif relayé (jamais déduit, ADR D4), latences. L'appareil
 * perdu se surveille à part (`watchOutputs`, `AudioOutputs.ts`).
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
 * L'état de la session, RELAYÉ du contexte et jamais déduit (ADR D4) : un
 * `resume()` rejeté ou sans réponse laisse `suspended` — l'application
 * demande alors un geste. `interrupted` ne sort que si le navigateur le dit
 * (Safari : appel téléphonique, autre application qui prend la sortie).
 *
 * @param native - `AudioContext.state`, ou `null` tant qu'aucun contexte n'existe
 */
export function deriveSessionState(native: string | null): SessionState {
  if (native === "running" || native === "closed" || native === "interrupted")
    return native;
  return "suspended";
}

/**
 * Latences du contexte, en ms au dixième ; `null` là où le navigateur ne les
 * dit pas (un contexte hors ligne n'en a pas).
 */
export function latencyOf(
  ctx:
    | BaseAudioContext
    | { readonly baseLatency?: number; readonly outputLatency?: number },
): ILatencyReport {
  const ms = (s: unknown): number | null =>
    typeof s === "number" && Number.isFinite(s)
      ? Math.round(s * 10000) / 10
      : null;
  return {
    base: ms(Reflect.get(ctx, "baseLatency")),
    output: ms(Reflect.get(ctx, "outputLatency")),
  };
}

/**
 * Le niveau de la porteuse : −140 dBFS, sous le pas d'un convertisseur
 * 24 bits (−144 dBFS) et loin sous celui d'un 16 bits — muette à la sortie.
 */
export const CARRIER_DBFS = -140;

/**
 * La porteuse inaudible (ADR D18, « Le banc refait ») : une valeur constante
 * à {@link CARRIER_DBFS} sur la sortie du contexte. Un graphe qui ne sort que
 * des zéros exacts, Chrome cesse de compter le temps de lecture et l'horloge
 * audio saute de 4 à 96 ms (9 sauts en 5 min, mesuré au Mac) ; avec ce
 * signal, aucun saut. Branchée sur `destination`, hors de tout bus : ni
 * vumètre, ni prise ne la voient. Un nœud natif, aucun calcul en JavaScript ;
 * le contexte la possède et la ferme avec lui.
 */
export function startCarrier(ctx: BaseAudioContext): ConstantSourceNode {
  const node = ctx.createConstantSource();
  node.offset.value = 10 ** (CARRIER_DBFS / 20);
  node.connect(ctx.destination);
  node.start();
  return node;
}

/** Réglages de la session ; aucun n'est nécessaire dans une page. */
export interface IAudioSessionOptions {
  /** Fabrique du contexte (injection : tests, `latencyHint` différent). */
  readonly createContext?: (() => AudioContext) | undefined;
  /**
   * La porteuse inaudible ({@link startCarrier}) : l'horloge de la régie reste
   * lisse même quand le programme est muet. Par défaut, oui pour le contexte
   * que la session crée ; un contexte fourni par `createContext` ne l'a que
   * si on la demande.
   */
  readonly carrier?: boolean | undefined;
  /** Délai au-delà duquel un `resume()` sans réponse compte comme un échec. */
  readonly resumeTimeoutMs?: number | undefined;
}

/**
 * La session audio de la page : elle possède LE contexte, le démarre sur un
 * geste et relaie son état. Ouverte par {@link createAudioSession}, ou prête
 * dans `IAudioEngine.session`.
 */
export interface IAudioSession {
  /**
   * L'état du contexte ; `suspended` tant qu'il n'existe pas. Ses changements
   * partent sur le bus (`onSessionState`).
   */
  readonly state: SessionState;
  /**
   * Les latences du contexte, relues à chaque accès ; tout à `null` avant le
   * premier `unlock()`.
   */
  readonly latency: ILatencyReport;
  /**
   * Le contexte doit-il tourner ? Vrai dès qu'il a tourné, faux après
   * `suspend()` ou `close()` : `state` seul ne dit pas si un arrêt est une
   * veille demandée ou une panne (cf `watchOutputs`).
   */
  readonly wanted: boolean;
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

/**
 * Ce navigateur a-t-il Web Audio ? Faux aussi côté serveur : à demander avant
 * de proposer du son traité.
 */
export const hasAudioContext = (): boolean =>
  typeof globalThis.AudioContext === "function";

/**
 * Ouvre la session audio, sans rien créer encore : le contexte naît au premier
 * `unlock()`. Une seule par page ; `createAudioEngine` en ouvre une.
 *
 * @param bus - où publier `onSessionState` (le centre de notification du
 * service média) : la session n'a pas d'abonnés à elle.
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
  let last: SessionState = "suspended";
  let wanted = false;

  const current = (): SessionState =>
    deriveSessionState(ctx === null ? null : ctx.state);
  const publish = () => {
    const now = current();
    if (now === last) return;
    if (now === "running") wanted = true;
    last = now;
    fireMedia(bus, "onSessionState", now);
  };

  const resume = async (context: AudioContext): Promise<void> => {
    if (context.state === "running" || context.state === "closed") return;
    // Sans geste, Chrome ne REJETTE pas `resume()` : la promesse reste en
    // attente. Le délai rend la main à l'application, l'état reste celui du
    // contexte (`suspended`) : c'est à elle de demander un geste.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, resumeTimeoutMs);
    });
    const done = context.resume().catch(() => undefined);
    await Promise.race([done, late]);
    clearTimeout(timer);
  };

  return {
    get state() {
      return current();
    },
    get latency() {
      return ctx === null ? { base: null, output: null } : latencyOf(ctx);
    },
    get wanted() {
      return wanted;
    },
    get context() {
      return ctx;
    },
    async unlock() {
      if (!hasAudioContext() && options.createContext === undefined)
        return current();
      if (ctx === null) {
        ctx = createContext();
        if (options.carrier ?? options.createContext === undefined)
          startCarrier(ctx);
        ctx.addEventListener("statechange", () => {
          publish();
        });
      }
      await resume(ctx);
      publish();
      return current();
    },
    async suspend() {
      wanted = false;
      if (ctx?.state === "running") await ctx.suspend().catch(() => undefined);
      publish();
    },
    async close() {
      wanted = false;
      if (ctx !== null && ctx.state !== "closed") await ctx.close();
      publish();
    },
  };
}
