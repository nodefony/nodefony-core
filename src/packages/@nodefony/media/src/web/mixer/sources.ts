/**
 * Les sources du mélangeur (ADR `0034-media-contrat.md`, D16, « une source, trois
 * formes ») : le navigateur ne donne des images que sous trois formes, la lib
 * les ramène à un seul contrat, `IImageSource`. Brancher une nouvelle sorte
 * de source, c'est choisir l'adaptateur : le mélangeur et l'enregistreur ne
 * changent pas. La lib ne joue rien elle-même : une `<video>` lui arrive déjà
 * lancée par la page (le geste de la personne, qu'exige la lecture, est à la
 * page).
 */
import type { Fault } from "../../switcher/watchdog";
import { mediaDating, watchFrames, watchTrack } from "../engine/frames";
import type { IFrameWatch } from "../engine/frames";
import { checkColorBarsLook } from "../../generate/look";
import type { IColorBarsLook } from "../../generate/look";
import type { IGeneratedImage } from "./generated";
import type { IGeneratedFeed, IGeneratedFeedOptions } from "./solo";

/** Pourquoi une source ne donnera pas d'image. */
export type MixerReason =
  | "unsupported"
  | "origin"
  | "webgl"
  | "state"
  /** Une transition refusée (son nom, ses parts, ou son GLSL : voir `cause`), ou inconnue. */
  | "transition";

/** Un refus du mélangeur. Lire `reason` ; la cause est dans `cause`. */
export class MixerError extends Error {
  override readonly name = "MixerError";
  /** Le code seul est du contrat ; l'erreur d'origine en `cause`. */
  constructor(
    readonly reason: MixerReason,
    options?: ErrorOptions,
  ) {
    super(`mixer : ${reason}`, options);
  }
}

/**
 * Pourquoi une source est en défaut, quand la lib le sait. `hidden` : le
 * navigateur a mis sa `<video>` en pause parce que la page est cachée
 * (onglet derrière un autre, fenêtre recouverte ou réduite) — Safari 27.2 le
 * fait d'une `<video>` muette, celle d'une webcam comprise, et la relance
 * seul quand la page revient (mesuré le 2026-12-22) ; Chrome, d'une vidéo
 * muette en arrière-plan. La source n'est pas en panne : elle reprendra.
 */
export type FaultCause = "hidden";

/** Une source d'images, quelle que soit sa forme. */
export interface IImageSource {
  /**
   * `container` : l'image d'un fichier lue par la lib (`openContainerSource`,
   * `video: true`) ; `generated` : une image que le mélangeur fait lui-même
   * ({@link colorBarsSource}).
   */
  readonly kind: "video" | "track" | "canvas" | "container" | "generated";
  /**
   * Une image GÉNÉRÉE (D19) : la page n'en envoie aucune — le cœur la fait,
   * là où il tourne, d'après cette description ; `start` ne pousse rien.
   */
  readonly generated?: IGeneratedImage;
  /**
   * Commence à donner ses images : chacune, une `VideoFrame` que le
   * destinataire FERME, datée sur l'horloge de la page (ms). Une source qui
   * connaît ses images AVANT leur instant (un fichier) peut les donner
   * d'avance, à leur date à venir : le mélangeur les garde jusque-là (ADR
   * D18). `contextS` : l'instant de l'image en secondes du contexte audio
   * de la régie, pour qui la date ainsi (un fichier lu sur ce contexte : à
   * l'échantillon) — sa case de régie est alors exacte ; NaN : la source ne
   * court pas (l'image tenue d'une pause retire ce qui était donné
   * d'avance). `wants` dit si
   * une image est voulue maintenant (sinon elle n'est pas tirée : le
   * mélangeur ne prend à pleine cadence que l'antenne et la PRÊTE). Une
   * source non « origin-clean » est refusée ici (`MixerError` `origin`).
   */
  start(
    push: (frame: VideoFrame, at: number, contextS?: number) => void,
    wants?: () => boolean,
  ): void;
  /** Cesse de donner des images et rend ce qu'elle tient. */
  stop(): void;
  /**
   * Une image maintenant, même sans nouvelle : le mélangeur l'appelle quand
   * la source devient voulue (PRÊT, antenne). Une `<video>` ne rappelle
   * qu'à une image NOUVELLE ; un écran partagé fixe n'en fait presque pas.
   */
  refresh?(): void;
  /**
   * Une source dont le rythme ne dit rien de sa santé (un écran partagé ne
   * donne d'image qu'au changement : une diapositive reste immobile une
   * minute) dit elle-même son défaut — `report` à chaque changement, puis la
   * fonction qui la débranche. Le secours ne la juge alors pas au rythme de
   * ses images.
   */
  health?(report: (fault: Fault) => void): () => void;
  /**
   * Le navigateur a-t-il SUSPENDU la source — sa `<video>` en pause, page
   * cachée ? Lu quand le secours la dit figée : c'est alors la CAUSE du
   * défaut (`hidden` : `IMixer.cause`, l'événement `fault`). Rien n'est
   * écouté ni relevé par image.
   */
  suspended?(): boolean;
}

/**
 * Refuse, codé, un élément dont WebCodecs ne fera jamais d'image : non
 * « origin-clean » (`SecurityError`, W3C WebCodecs §9.4.2). Un élément sans
 * image encore (`InvalidStateError`) passe : son image viendra.
 */
/** HTML, `HTMLMediaElement.HAVE_CURRENT_DATA` (absent hors navigateur). */
const HAVE_CURRENT_DATA = 2;

const clean = (
  el: HTMLVideoElement | HTMLCanvasElement | OffscreenCanvas,
): void => {
  if (typeof VideoFrame === "undefined") throw new MixerError("unsupported");
  // Une `<video>` sans image encore : rien à juger. HTML (« check the
  // usability of the image argument ») la dit inutilisable, d'où
  // `InvalidStateError`, et WebCodecs le vérifie AVANT l'origine (§9.4.2,
  // étapes 1 puis 2) ; Safari 27.2 lève à tort `SecurityError` (« Video
  // element is tainted ») sur un flux (`srcObject`) pas encore chargé —
  // mesuré le 2026-12-17 : la webcam et le partage d'écran (`fromTrack`)
  // étaient refusés. Une vraie image d'une autre origine est alors tue à
  // chaque image (le secours la voit figée), pas refusée à l'entrée.
  if ("readyState" in el && el.readyState < HAVE_CURRENT_DATA) return;
  try {
    new VideoFrame(el, { timestamp: 0 }).close();
  } catch (e) {
    if (e instanceof DOMException && e.name === "SecurityError")
      throw new MixerError("origin", { cause: e });
  }
};

/**
 * La date d'une image prise : l'instant de média + un écart qui suit
 * l'instant observé (`mediaDating`) — des dates régulières, ancrées sur
 * l'horloge de la page. Sans instant de média (un canvas) : l'instant où
 * elle est vue.
 */
const dated = (): ((at: number, shown: number, media: number) => number) => {
  const date = mediaDating();
  return (at, shown, media) =>
    Number.isNaN(media)
      ? at
      : date(at / 1000, Number.isNaN(shown) ? media : shown, media) * 1000;
};

/**
 * Une `<video>` (une chaîne, un fichier) : chaque image qu'elle montre ; page
 * cachée, là où la page le peut (Chrome), son flux décodé — l'image ne se
 * fige pas quand on change d'onglet.
 */
export function fromVideo(
  video: HTMLVideoElement,
  options: { readonly mode?: "auto" | "stream" | "display" } = {},
): IImageSource {
  let watch: IFrameWatch | null = null;
  return {
    kind: "video",
    start(push, wants) {
      clean(video);
      watch?.stop();
      const date = dated();
      watch = watchFrames(
        video,
        (frame, at, shown, media) => push(frame, date(at, shown, media)),
        wants === undefined ? options : { ...options, wants },
      );
    },
    stop() {
      watch?.stop();
      watch = null;
    },
    refresh() {
      watch?.refresh?.();
    },
    suspended: () => video.paused && document.visibilityState === "hidden",
  };
}

/**
 * Un canvas (une scène 3D, un tableau blanc, ce qu'une page dessine) : une
 * image à chaque image d'affichage, datée de son début. La lib ne dessine
 * pas la scène : elle PREND son canvas.
 */
export function fromCanvas(
  canvas: HTMLCanvasElement | OffscreenCanvas,
): IImageSource {
  let watch: IFrameWatch | null = null;
  return {
    kind: "canvas",
    start(push, wants) {
      clean(canvas);
      watch?.stop();
      watch = watchFrames(
        canvas,
        (frame, at) => push(frame, at),
        wants === undefined ? {} : { wants },
      );
    },
    stop() {
      watch?.stop();
      watch = null;
    },
  };
}

/**
 * Une piste vidéo (webcam, partage d'écran, participant d'une visio) : son
 * flux d'images, là où la page a `MediaStreamTrackProcessor` (Chrome) ;
 * ailleurs, une `<video>` muette que la lib crée pour la montrer, et dont
 * elle prend les images (`fromVideo`). La piste reste à l'appelant : `stop()`
 * ne l'arrête pas.
 */
export function fromTrack(track: MediaStreamTrack): IImageSource {
  if (track.kind !== "video") throw new MixerError("state");
  let watch: IFrameWatch | null = null;
  let hidden: { video: HTMLVideoElement; source: IImageSource } | null = null;
  // Une capture d'écran porte `displaySurface` (W3C Screen Capture §5.4) :
  // ses images ne viennent qu'au changement. Sa santé, c'est sa piste —
  // arrêtée (`ended`), ou muette (`muted` : la source ne peut plus donner
  // d'image, W3C Media Capture and Streams §4.3.1) [NV Safari].
  const health =
    track.getSettings().displaySurface === undefined
      ? undefined
      : (report: (fault: Fault) => void): (() => void) => {
          const tell = (): void =>
            report(
              track.readyState === "ended" || track.muted ? "stalled" : null,
            );
          const events = ["ended", "mute", "unmute"];
          for (const e of events) track.addEventListener(e, tell);
          tell();
          return () => {
            for (const e of events) track.removeEventListener(e, tell);
          };
        };
  return {
    kind: "track",
    ...(health === undefined ? {} : { health }),
    start(push, wants) {
      if (typeof VideoFrame === "undefined")
        throw new MixerError("unsupported");
      watch?.stop();
      const date = dated();
      watch = watchTrack(
        track,
        (frame, at, shown, media) => push(frame, date(at, shown, media)),
        wants,
      );
      if (watch !== null) return;
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.srcObject = new MediaStream([track]);
      // Une `<video>` muette d'un flux de la page se lance sans geste
      // (HTML, règles de lecture automatique) [NV Safari hors banc].
      void video.play().catch(() => undefined);
      const source = fromVideo(video, { mode: "display" });
      hidden = { video, source };
      source.start(push, wants);
    },
    stop() {
      watch?.stop();
      watch = null;
      if (hidden !== null) {
        hidden.source.stop();
        hidden.video.pause();
        hidden.video.srcObject = null;
        hidden = null;
      }
    },
    refresh() {
      hidden?.source.refresh?.();
    },
    // La `<video>` de la lib (Safari) : sa pause page cachée se dit.
    suspended: () => hidden?.source.suspended?.() === true,
  };
}

/**
 * La mire de barres (ADR `0034-media-contrat.md`, D19 ; SMPTE RP 219-1, ou UER
 * 100/0/75/0) : faite par le mélangeur dans son Worker, à la taille de sa
 * sortie, en I420 8 bits — à l'antenne seule, elle sort en passage direct,
 * ses codes intacts jusqu'à l'encodeur (le PLUGE −2 % compris). Une image
 * fixe : jamais en défaut (le secours ne la surveille pas). Le son de la mire
 * est à part (`lineup`, `media/generate`), dans la page. Lève
 * `GenerateError` `option` pour un réglage hors de ses bornes.
 */
export function colorBarsSource(look: IColorBarsLook = {}): IImageSource {
  checkColorBarsLook(look);
  // Une copie : le réglage de la page peut changer, l'image décrite non.
  const generated: IGeneratedImage = { type: "bars", look: { ...look } };
  return {
    kind: "generated",
    generated,
    start: () => undefined,
    stop: () => undefined,
  };
}

/** Réglages d'une amorce de compte à rebours. */
export interface ICountdownOptions {
  /** L'instant du 0, en secondes de régie (`IMixer.now`) ; absent : à l'arrêt. */
  readonly zeroS?: number | undefined;
  /** L'identification montrée sous l'horloge ; vide par défaut. */
  readonly ident?: string | undefined;
}

/**
 * L'AMORCE (D19, étape 5) : une horloge de décompte faite par le mélangeur.
 * À l'arrêt, « 10 » et l'identification. Lancée (`zeroS`) : un chiffre par
 * seconde de 9 à 3, chacun sur SA case de régie ; à `zeroS − 2`, UNE image de
 * blanc 100 % (le flash, UER R 37 — le blip du son, `blip` de
 * `@nodefony/media/generate`, se pose sur le début de cette case) ; puis le
 * noir jusqu'au 0 et après (UER R 49, Table 2). Elle ne coupe rien : entrer
 * à `zeroS − 10` et sortir à `zeroS` sont deux gestes armés (`IMixer.arm`).
 *
 * Lancer, recaler, arrêter : `mixer.add(id, countdownSource({ … }))` de
 * nouveau — une entrée déjà là change de source sans quitter sa place.
 */
export function countdownSource(options: ICountdownOptions = {}): IImageSource {
  return {
    kind: "generated",
    generated: {
      type: "countdown",
      zeroS: options.zeroS ?? Number.NaN,
      // Complétés par le mélangeur à l'envoi : il a l'horloge et la cadence.
      zeroAtMs: Number.NaN,
      fps: 0,
      ident: options.ident ?? "",
    },
    start: () => undefined,
    stop: () => undefined,
  };
}

/**
 * Le PLUGE (UIT-R BT.814-4, annexe 2) : le signal qui règle un écran — le
 * noir, puis le blanc. Comme la mire : fait par le mélangeur, en I420, exact
 * seul à l'antenne ; image seule, jamais en défaut.
 */
export function plugeSource(): IImageSource {
  return {
    kind: "generated",
    generated: { type: "pluge" },
    start: () => undefined,
    stop: () => undefined,
  };
}

/**
 * Une source générée SEULE, en flux d'images (ADR D25, étape 4 : la mire, le
 * PLUGE ou l'amorce sur un écran sans passer par l'antenne —
 * `screens.output({ image: { kind: "feed", feed } })` de
 * `media/web/screens`). L'image est faite dans la page, par le même code
 * que celle du mélangeur, chargé à la demande. À FERMER (`feed.close()`).
 *
 * @throws MixerError `state` : la source n'est pas une source générée
 */
export async function generatedFeed(
  source: IImageSource,
  options?: IGeneratedFeedOptions,
): Promise<IGeneratedFeed> {
  const image = source.generated;
  if (image === undefined) throw new MixerError("state");
  return (await import("./solo")).generatedFeed(image, options);
}
