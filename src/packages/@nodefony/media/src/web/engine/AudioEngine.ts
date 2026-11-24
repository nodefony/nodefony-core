/**
 * Moteur — epic §9 `engine/AudioEngine.ts`, réduit à ce qu'un lecteur
 * demande : LE contexte (par la session), et le branchement d'un élément
 * `<video>` sur une entrée du graphe.
 *
 * Pièges absorbés ici (constatés au banc, Chrome, 2026-11) :
 *
 * 1. `createMediaElementSource()` ne s'appelle qu'UNE fois par élément (Web
 *    Audio API §1.4.2 : un second appel lève `InvalidStateError`), et l'élément
 *    reste lié à CE contexte pour toujours : contexte suspendu ou fermé = vidéo
 *    MUETTE, sans erreur. D'où : un seul contexte pour la page, la source
 *    mémorisée par élément, `attach()` refusé tant que la session ne tourne
 *    pas, et `detach()` qui rebranche la source en direct au lieu de fermer.
 * 2. HLS natif (Safari, iPhone) : la source rend du SILENCE (bug WebKit). Le
 *    moteur refuse `transport === "natif"`, et toute adresse qui n'est pas un
 *    `blob:` MSE.
 * 3. Contexte suspendu ou fermé = l'IMAGE se fige aussi (`currentTime`
 *    n'avance plus) : l'horloge de la vidéo est celle de son audio.
 *    `release()` ne s'emploie donc que pour un élément qui s'en va.
 */
import type { IMediaBus } from "../../model/events";
import type { SourceKind } from "../../model/types";
import { createAudioSession, hasAudioContext } from "./AudioSession";
import type { IAudioSession, IAudioSessionOptions } from "./AudioSession";

/** Comment le `<video>` est nourri, tel que `boxPlayer` le nomme. */
export type MediaTransport = "hls.js" | "natif";

export type RefusalCode =
  "native-hls" | "no-web-audio" | "not-ready" | "not-mse" | "not-running";

export class MediaRouteError extends Error {
  readonly reason: RefusalCode;
  constructor(reason: RefusalCode, message: string) {
    super(message);
    this.name = "MediaRouteError";
    this.reason = reason;
  }
}

export interface IRouteProbe {
  transport: MediaTransport;
  /** `video.currentSrc` (ou `video.src`). */
  src: string;
  hasAudioContext: boolean;
}

/**
 * Pourquoi le son de ce `<video>` ne doit PAS passer par Web Audio — `null`
 * s'il le peut. Seule une lecture MSE (`blob:`, hls.js) est acceptée : même
 * origine, donc jamais « tainted », et hors du bug de silence du HLS natif.
 */
export function routeRefusal(p: IRouteProbe): MediaRouteError | null {
  if (p.transport === "natif")
    return new MediaRouteError(
      "native-hls",
      "HLS natif (Safari, iPhone) : Web Audio n'y reçoit que du silence",
    );
  if (!p.hasAudioContext)
    return new MediaRouteError(
      "no-web-audio",
      "ce navigateur n'a pas Web Audio",
    );
  if (p.src === "")
    return new MediaRouteError("not-ready", "la vidéo n'a pas encore démarré");
  if (!p.src.startsWith("blob:"))
    return new MediaRouteError(
      "not-mse",
      "lecture hors MSE : le son resterait muet dans Web Audio",
    );
  return null;
}

/** Une source branchée. `kind` est OBLIGATOIRE, sans défaut (epic §5). */
export interface ISourceOptions {
  kind: SourceKind;
  transport: MediaTransport;
}

export interface IAudioEngine {
  readonly session: IAudioSession;
  /** L'élément dont le son traverse le graphe en ce moment. */
  readonly attached: HTMLMediaElement | null;
  /** Pourquoi `attach()` refuserait cet élément maintenant — `null` s'il passerait. */
  refusal(
    element: HTMLMediaElement,
    options: ISourceOptions,
  ): MediaRouteError | null;
  /**
   * Fait entrer le son de l'élément dans `into`. Irréversible pour l'élément
   * (il reste lié au contexte) : refusé — {@link MediaRouteError} — en HLS
   * natif, hors MSE, ou tant que la session ne tourne pas.
   */
  attach(
    element: HTMLMediaElement,
    options: ISourceOptions,
    into: AudioNode,
  ): void;
  /**
   * Rend l'élément au son direct (source → haut-parleurs, sans le graphe).
   * Le contexte doit continuer de tourner : l'élément lui reste lié.
   */
  detach(): void;
  /**
   * L'élément va disparaître : débranche sa source et SUSPEND le contexte.
   * S'il était réutilisé, il resterait muet jusqu'au prochain `unlock()` + `attach()`.
   */
  release(): Promise<void>;
  /** Ferme le contexte. DÉFINITIF : tout élément déjà branché restera muet. */
  close(): Promise<void>;
}

export function createAudioEngine(
  bus: IMediaBus,
  options: IAudioSessionOptions = {},
): IAudioEngine {
  const session = createAudioSession(bus, options);
  let attached: HTMLMediaElement | null = null;
  /** Une source par élément, pour toujours (un second appel lèverait). */
  const sources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();

  return {
    session,
    get attached() {
      return attached;
    },
    refusal(element, source) {
      const ctx = session.context;
      const refusal = routeRefusal({
        transport: source.transport,
        src: element.currentSrc || element.src,
        hasAudioContext: hasAudioContext() || ctx !== null,
      });
      if (refusal !== null) return refusal;
      if (ctx === null || session.state !== "running")
        return new MediaRouteError(
          "not-running",
          "session audio non démarrée : un geste de l'utilisateur est requis",
        );
      return null;
    },
    attach(element, source, into) {
      const refusal = this.refusal(element, source);
      const ctx = session.context;
      if (refusal !== null || ctx === null)
        throw refusal ?? new Error("contexte audio absent");
      if (attached === element) return;
      if (attached !== null) this.detach();
      let node = sources.get(element);
      if (node === undefined) {
        node = ctx.createMediaElementSource(element);
        sources.set(element, node);
      } else {
        // Élément déjà connu, resté branché en direct depuis son `detach()`.
        node.disconnect();
      }
      node.connect(into);
      attached = element;
    },
    detach() {
      const ctx = session.context;
      if (ctx === null || attached === null) return;
      const node = sources.get(attached);
      attached = null;
      if (node === undefined || ctx.state === "closed") return;
      node.disconnect();
      node.connect(ctx.destination);
    },
    async release() {
      const ctx = session.context;
      if (ctx === null) return;
      const node = attached === null ? undefined : sources.get(attached);
      attached = null;
      if (ctx.state === "closed") return;
      node?.disconnect();
      await session.suspend();
    },
    async close() {
      attached = null;
      await session.close();
    },
  };
}
