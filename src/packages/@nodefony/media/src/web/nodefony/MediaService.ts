/**
 * Le média comme SERVICE Nodefony — le point où ce dossier se branche sur le
 * socle client de la lib (`nodefony/client`, ADR-0007) au lieu de porter une
 * architecture à part.
 *
 *  - `MediaService` EST un `Service` du cœur : son nom, son conteneur, son
 *    journal (`log`) et surtout son centre de notification. Le moteur, la
 *    session et la tranche publient sur CE bus (`onSessionState`, `onSource`,
 *    `onLoudness`…, cf `model/events.ts`) : il n'y a aucun émetteur maison.
 *  - Il s'enregistre dans le registre typé du kernel client
 *    (`kernel.set("media", …)`) par augmentation de module, comme l'ADR-0007
 *    le prévoit pour tout service d'application.
 *
 * C'est le SEUL fichier de `media/` qui importe `nodefony/client`. Dans la
 * lib (epic nodefony-core#459 §9), il deviendra l'entrée de `@nodefony/media/web`.
 */
import { Service } from "nodefony/client";
import type { INodefonyKernel } from "nodefony/client";
import { listenMedia } from "../../model/events";
import type { IMediaEventMap, MediaEvent } from "../../model/events";
import { toProgram } from "../../model/tracks";
import type { IAudioTrackOption } from "../../model/tracks";
import type { IAudioSessionOptions } from "../engine/AudioSession";
import { createPlayerAudio } from "../console/PlayerAudio";
import type { IPlayerAudio } from "../console/PlayerAudio";
import { FULL_PROFILE, createMeterFeed } from "../ui/MeterFeed";
import type { IMeterFeed, IMeterProfile } from "../ui/MeterFeed";

/** Nom du service dans le registre du kernel et dans les journaux. */
export const MEDIA_SERVICE = "media";

declare module "nodefony/client" {
  interface NodefonyKernelServices {
    /** Le moteur audio de la page (un seul `AudioContext`). */
    media?: MediaService;
  }
}

/** Réglages du service : sa session audio et la finesse de ses mesures. */
export interface IMediaServiceOptions extends IAudioSessionOptions {
  /** Profil de mesure (complet, allégé, calme). */
  readonly profile?: Readonly<IMeterProfile> | undefined;
}

/**
 * Le son d'un lecteur en service Nodefony : la session, la tranche et ses
 * mesures, et leurs événements sur SON bus. Un par page : `kernel.set("media",
 * new MediaService())`, puis `kernel.get("media")`.
 */
export class MediaService extends Service {
  /** Le son du lecteur : session, tranche, points de mesure. */
  readonly audio: IPlayerAudio;
  /** La boucle de mesure (vumètre, barre-graphe), partagée par tous les afficheurs. */
  readonly meters: IMeterFeed;

  constructor(options: IMediaServiceOptions = {}) {
    // Conteneur et centre de notification : ceux que `Service` crée. Le kernel
    // client n'expose pas les siens (cf le rapport, « socle nodefony/client »).
    super(MEDIA_SERVICE);
    this.audio = createPlayerAudio(this, options);
    this.meters = createMeterFeed(this.audio, options.profile ?? FULL_PROFILE);
  }

  /**
   * S'abonne à un événement du média, arguments typés ; rend de quoi se
   * désabonner. (`Service.on` reste disponible : même bus, sans le typage.)
   */
  subscribe<K extends MediaEvent>(
    event: K,
    handler: (...args: IMediaEventMap[K]) => void,
  ): () => void {
    return listenMedia(this, event, handler);
  }

  /**
   * L'auditeur a choisi une piste : publie `onTrack` avec son descripteur
   * (vocabulaire de l'epic : `TrackDescriptor` d'un `Program`).
   */
  announceTrack(
    programId: string,
    tracks: readonly IAudioTrackOption[],
    id: string,
  ): void {
    const track = toProgram(programId, programId, tracks).tracks.find(
      (t) => t.id === id,
    );
    if (track !== undefined) this.fire("onTrack", track);
  }
}

/**
 * Le service média de ce kernel : celui déjà enregistré, sinon un nouveau,
 * enregistré et lié au cycle de vie du kernel (`onTerminate` ferme le contexte).
 *
 * @param kernel - le kernel client de l'application, ou `null` si elle n'en
 *   compose pas (ADR-0007 D7 : l'opt-in est strict, le service vit alors nu).
 */
export function composeMedia(
  kernel: INodefonyKernel | null,
  options: IMediaServiceOptions = {},
): MediaService {
  const known = kernel?.get(MEDIA_SERVICE);
  if (known !== undefined) return known;
  const service = new MediaService(options);
  if (kernel !== null) {
    kernel.set(MEDIA_SERVICE, service);
    kernel.on("onTerminate", () => {
      void service.audio.close();
    });
  }
  return service;
}
