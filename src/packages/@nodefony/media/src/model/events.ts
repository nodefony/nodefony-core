/**
 * Événements du média — ce que le service publie sur SON centre de
 * notification (le bus `Event` de Nodefony, celui de tout `Service`).
 *
 * Isomorphe : ce fichier ne connaît ni le DOM ni `nodefony/client`. Il décrit
 * le bus par ce qu'il en demande ({@link IMediaBus}) — un `Service` Nodefony
 * le satisfait tel quel, côté navigateur comme côté serveur ou boîtier.
 *
 * Les noms suivent la convention `onXxx` du framework (`onBoot`, `onReady`).
 * Les niveaux du vumètre n'y passent PAS : lus à chaque image de l'écran, ils
 * restent un appel direct (`IMeterFeed.subscribe`), sans tableau d'arguments
 * créé soixante fois par seconde.
 */
import type {
  ILoudness,
  ITrackDescriptor,
  LoudnessStatus,
  SessionState,
} from "./types";

export interface IMediaEventMap {
  /** L'état de la session a changé (`interrupted` compris). */
  onSessionState: [state: SessionState];
  /** Une source est entrée dans le moteur, ou l'a quitté. */
  onSource: [active: boolean];
  /** La mesure d'intensité démarre, s'arrête ou échoue. */
  onLoudnessStatus: [status: LoudnessStatus];
  /** Un relevé d'intensité (10 par seconde). L'objet est RÉUTILISÉ : ne pas le garder. */
  onLoudness: [reading: ILoudness, blocks: number];
  /** La correction d'intensité entre programmes a bougé, en dB. */
  onNormalization: [db: number];
  /** L'auditeur a choisi une piste. */
  onTrack: [track: ITrackDescriptor];
}

export type MediaEvent = keyof IMediaEventMap;

/** Le bus, vu du moteur : la part de `Service` (ou d'`Event`) dont il se sert. */
export interface IMediaBus {
  fire(eventName: string, ...args: unknown[]): boolean;
  on(eventName: string, listener: (...args: unknown[]) => unknown): unknown;
  off(eventName: string, listener: (...args: unknown[]) => unknown): unknown;
}

/** Publie un événement, arguments vérifiés par le compilateur. */
export function fireMedia<K extends MediaEvent>(
  bus: IMediaBus,
  event: K,
  ...args: IMediaEventMap[K]
): void {
  bus.fire(event, ...args);
}

/**
 * S'abonne à un événement, arguments typés ; rend de quoi se désabonner.
 * (Le bus de Nodefony transporte des `unknown[]` : le typage se fait ici.)
 */
export function listenMedia<K extends MediaEvent>(
  bus: IMediaBus,
  event: K,
  handler: (...args: IMediaEventMap[K]) => void,
): () => void {
  const listener = (...args: unknown[]) => {
    handler(...(args as IMediaEventMap[K]));
  };
  bus.on(event, listener);
  return () => {
    bus.off(event, listener);
  };
}
