/**
 * Moteur — epic §9 `engine/AudioEngine.ts` et §10 « couche 1 » : LE contexte
 * (par la session), des sources typées, des bus, des connexions
 * (`attachSource`, `createBus`, `connect`, `speakers` — le routage lui-même
 * vit dans `AudioGraph.ts`), et le branchement direct d'un élément `<video>`
 * sur une entrée (`attach`, le chemin du lecteur TV).
 *
 * Le contexte ne naît qu'au premier `session.unlock()` (un geste) : avant, le
 * graphe n'existe pas et `attachSource` / `createBus` lèvent `not-running`.
 * ÉCART avec l'esquisse §10, où `createAudioEngine()` allume la table
 * aussitôt : ici, pas de contexte tant que personne n'a demandé de son (un
 * `AudioContext` créé sans geste reste suspendu et coûte un fil audio).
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
 *    moteur refuse `transport === "native"`, et toute adresse qui n'est pas un
 *    `blob:` MSE.
 * 3. Contexte suspendu ou fermé = l'IMAGE se fige aussi (`currentTime`
 *    n'avance plus) : l'horloge de la vidéo est celle de son audio.
 *    `release()` ne s'emploie donc que pour un élément qui s'en va.
 */
import type { IMediaBus } from "../../model/events";
import type { SourceKind } from "../../model/types";
import { createAudioGraph } from "./AudioGraph";
import type {
  IAudioGraph,
  IBus,
  IConnectOptions,
  IConnection,
  IInlet,
  IOutlet,
  ISource,
  ISpeakers,
  MediaTransport,
  SourceSpec,
} from "./AudioGraph";
import { createAudioSession, hasAudioContext } from "./AudioSession";
import type { IAudioSession, IAudioSessionOptions } from "./AudioSession";

export type { MediaTransport } from "./AudioGraph";

/**
 * Pourquoi le son d'un élément ne peut pas entrer : `native-hls` lecture HLS du
 * navigateur, `no-web-audio` absent d'ici, `not-ready` pas encore d'adresse,
 * `not-mse` adresse qui n'est pas un `blob:`, `not-cors` élément sans
 * `crossOrigin`, `not-running` contexte arrêté (un geste est requis),
 * `element-bound` élément déjà pris par un autre contexte.
 */
export type RefusalCode =
  | "native-hls"
  | "no-web-audio"
  | "not-ready"
  | "not-mse"
  | "not-cors"
  | "not-running"
  | "element-bound";

/**
 * Le son d'un élément média refusé par le moteur, avant le silence que Web
 * Audio aurait rendu. `cause` : l'erreur du navigateur, s'il y en a une.
 */
export class MediaRouteError extends Error {
  /** Le code stable du refus. */
  readonly reason: RefusalCode;
  constructor(reason: RefusalCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "MediaRouteError";
    this.reason = reason;
  }
}

/** Ce que `routeRefusal` regarde d'un élément média. */
export interface IRouteProbe {
  /** Comment il est nourri. */
  readonly transport: MediaTransport;
  /** `video.currentSrc` (ou `video.src`). */
  readonly src: string;
  /** Web Audio existe ici. */
  readonly hasAudioContext: boolean;
  /** `element.crossOrigin` : exigé pour `transport: "cors"`. */
  readonly crossOrigin?: string | null;
}

/**
 * Pourquoi le son de ce `<video>` ne doit PAS passer par Web Audio — `null`
 * s'il le peut. Seule une lecture MSE (`blob:`, hls.js) est acceptée : même
 * origine, donc jamais « tainted », et hors du bug de silence du HLS natif.
 */
export function routeRefusal(p: IRouteProbe): MediaRouteError | null {
  if (p.transport === "native")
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
  if (p.transport === "cors")
    return (p.crossOrigin ?? null) === null
      ? new MediaRouteError(
          "not-cors",
          "flux d'une autre origine sans crossOrigin : Web Audio n'en recevrait que du silence",
        )
      : null;
  if (!p.src.startsWith("blob:"))
    return new MediaRouteError(
      "not-mse",
      "lecture hors MSE : le son resterait muet dans Web Audio",
    );
  return null;
}

/**
 * Un élément branché par `attach()` (le chemin du lecteur). `kind` est
 * OBLIGATOIRE, sans défaut (epic §5). Pour le graphe : {@link SourceSpec}.
 */
export interface ISourceOptions {
  /** Ce qu'on aura le droit de lui faire. */
  readonly kind: SourceKind;
  /** Comment l'élément est nourri. */
  readonly transport: MediaTransport;
}

/**
 * Le moteur du son d'une page : sa session, son graphe, et le branchement d'un
 * élément média.
 */
export interface IAudioEngine {
  /** La session : `unlock()` dans un geste, avant toute chose. */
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

  // ── Le routage (epic §10, couche 1) ──
  /** Le graphe du contexte, ou `null` avant le premier `unlock()`. */
  readonly graph: IAudioGraph | null;
  /** Les haut-parleurs. Lève `not-running` sans contexte. */
  readonly speakers: ISpeakers;
  /**
   * Fait entrer une source : un élément, un flux, une piste ou un nœud.
   * `kind` est obligatoire — le compilateur refuse de l'omettre.
   */
  attachSource(id: string, spec: SourceSpec): ISource;
  /** Retire la source et ses câbles. Lève `not-running` sans contexte. */
  detachSource(id: string): void;
  /** Un point de sommation, avec son fader. */
  createBus(id: string, label?: string): IBus;
  /**
   * Relie deux points du graphe. Lève `not-running` sans contexte ; sinon comme
   * `IAudioGraph.connect`.
   */
  connect(from: IOutlet, to: IInlet, options?: IConnectOptions): IConnection;
  /** Défait un câble, en fondu. Lève `not-running` sans contexte. */
  disconnect(from: IOutlet, to: IInlet): void;
}

/**
 * Ouvre le moteur du son : un seul par page. Rien ne s'allume avant
 * `session.unlock()`, à appeler dans un geste ; le graphe n'existe qu'ensuite.
 * @param bus - où partent les événements (`onSessionState`, `onSource`…)
 */
export function createAudioEngine(
  bus: IMediaBus,
  options: IAudioSessionOptions = {},
): IAudioEngine {
  const session = createAudioSession(bus, options);
  let attached: HTMLMediaElement | null = null;
  /** Le nœud où entre l'élément branché (pour reconnaître un `attach()` répété). */
  let attachedInto: AudioNode | null = null;
  /** Une source par élément, pour toujours (un second appel lèverait). */
  const sources = new WeakMap<HTMLMediaElement, MediaElementAudioSourceNode>();
  let graph: IAudioGraph | null = null;

  const refusalOf = (
    element: HTMLMediaElement,
    transport: MediaTransport,
  ): MediaRouteError | null => {
    const ctx = session.context;
    const refusal = routeRefusal({
      transport,
      src: element.currentSrc || element.src,
      hasAudioContext: hasAudioContext() || ctx !== null,
      crossOrigin: element.crossOrigin,
    });
    if (refusal !== null) return refusal;
    if (ctx === null || session.state !== "running")
      return new MediaRouteError(
        "not-running",
        "session audio non démarrée : un geste de l'utilisateur est requis",
      );
    return null;
  };

  /** Le nœud de cet élément : créé une fois, puis repris (débranché de tout). */
  const elementNode = (
    ctx: AudioContext,
    element: HTMLMediaElement,
  ): MediaElementAudioSourceNode => {
    let node = sources.get(element);
    if (node === undefined) {
      try {
        node = ctx.createMediaElementSource(element);
      } catch (e) {
        // Le seul refus prévu par la norme (Web Audio §1.4.2) : l'élément a
        // déjà une source, dans un autre contexte. L'erreur du navigateur
        // reste lisible en `cause`. Toute autre erreur est un défaut : elle
        // sort telle quelle.
        if (e instanceof DOMException && e.name === "InvalidStateError")
          throw new MediaRouteError(
            "element-bound",
            "cet élément a déjà une source Web Audio, dans un autre contexte : il n'en accepte pas d'autre",
            { cause: e },
          );
        throw e;
      }
      sources.set(element, node);
    } else {
      // Élément déjà connu, resté branché en direct depuis son départ.
      node.disconnect();
    }
    return node;
  };

  /** Le graphe du contexte en place ; un contexte fermé puis recréé en a un neuf. */
  const graphOf = (): IAudioGraph | null => {
    const ctx = session.context;
    if (ctx === null || ctx.state === "closed") return null;
    if (graph?.context !== ctx)
      graph = createAudioGraph(ctx, {
        elements: {
          acquire(spec) {
            const refusal = refusalOf(spec.element, spec.transport);
            if (refusal !== null) throw refusal;
            return elementNode(ctx, spec.element);
          },
          release(element) {
            // Une fois par élément, pour toujours : le son repart en direct.
            const node = sources.get(element);
            if (node === undefined || ctx.state === "closed") return;
            node.disconnect();
            node.connect(ctx.destination);
          },
        },
      });
    return graph;
  };
  const needGraph = (): IAudioGraph => {
    const g = graphOf();
    if (g === null)
      throw new MediaRouteError(
        "not-running",
        "moteur éteint : `session.unlock()` d'abord, dans un geste de l'utilisateur",
      );
    return g;
  };

  return {
    session,
    get attached() {
      return attached;
    },
    refusal(element, source) {
      return refusalOf(element, source.transport);
    },
    attach(element, source, into) {
      const refusal = this.refusal(element, source);
      const ctx = session.context;
      if (refusal !== null || ctx === null)
        throw (
          refusal ?? new MediaRouteError("not-running", "contexte audio absent")
        );
      if (attached === element && attachedInto === into) return;
      // Même élément, autre entrée : `elementNode` le reprend, débranché de tout.
      if (attached !== null && attached !== element) this.detach();
      attached = null;
      attachedInto = null;
      elementNode(ctx, element).connect(into);
      attached = element;
      attachedInto = into;
    },
    detach() {
      const ctx = session.context;
      if (ctx === null || attached === null) return;
      const node = sources.get(attached);
      attached = null;
      attachedInto = null;
      if (node === undefined || ctx.state === "closed") return;
      node.disconnect();
      node.connect(ctx.destination);
    },
    async release() {
      const ctx = session.context;
      if (ctx === null) return;
      const node = attached === null ? undefined : sources.get(attached);
      attached = null;
      attachedInto = null;
      if (ctx.state === "closed") return;
      node?.disconnect();
      await session.suspend();
    },
    async close() {
      attached = null;
      attachedInto = null;
      graph = null;
      await session.close();
    },

    get graph() {
      return graphOf();
    },
    get speakers() {
      return needGraph().speakers;
    },
    attachSource(id, spec) {
      return needGraph().attachSource(id, spec);
    },
    detachSource(id) {
      graphOf()?.detachSource(id);
    },
    createBus(id, label) {
      return needGraph().createBus(id, label);
    },
    connect(from, to, wiring) {
      return needGraph().connect(from, to, wiring);
    },
    disconnect(from, to) {
      graphOf()?.disconnect(from, to);
    },
  };
}
