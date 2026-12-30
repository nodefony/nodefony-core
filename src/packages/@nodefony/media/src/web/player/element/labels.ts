/**
 * Les libellés de `<nodefony-player>`, dans la langue de la page (`lang` le
 * plus proche) ; chacun est remplaçable par la propriété `labels`. Les codes font le contrat, pas les phrases (D11 de
 * l'ADR média) : une application traduit à partir d'eux.
 */
import type { PlayerErrorCode } from "../types";

export interface INodefonyPlayerLabels {
  /** Nom accessible de l'élément. */
  readonly player: string;
  /** Nom accessible de la barre de commandes. */
  readonly controls: string;
  readonly play: string;
  readonly pause: string;
  readonly seek: string;
  /** Position lue par un lecteur d'écran : `{current}` et `{duration}` remplacés. */
  readonly position: string;
  readonly live: string;
  readonly goLive: string;
  readonly mute: string;
  readonly unmute: string;
  readonly audio: string;
  readonly volume: string;
  readonly rate: string;
  readonly text: string;
  /** Aucun sous-titre choisi. */
  readonly textOff: string;
  readonly pip: string;
  readonly fullscreen: string;
  readonly exitFullscreen: string;
  readonly loading: string;
  readonly retrying: string;
  readonly retry: string;
  readonly errors: Readonly<Record<PlayerErrorCode, string>>;
}

export const NODEFONY_PLAYER_LABELS: INodefonyPlayerLabels = {
  player: "Lecteur vidéo",
  controls: "Commandes de lecture",
  play: "Lire",
  pause: "Pause",
  seek: "Position",
  position: "{current} sur {duration}",
  live: "Direct",
  goLive: "Revenir au direct",
  mute: "Couper le son",
  unmute: "Rétablir le son",
  audio: "Langue",
  volume: "Volume",
  rate: "Vitesse",
  text: "Sous-titres",
  textOff: "aucun",
  pip: "Image dans l'image",
  fullscreen: "Plein écran",
  exitFullscreen: "Quitter le plein écran",
  loading: "Chargement…",
  retrying: "Reconnexion…",
  retry: "Réessayer",
  errors: {
    unsupported: "Ce navigateur ne sait pas lire ce flux.",
    network: "Le flux est injoignable.",
    decode: "Le flux ne se décode pas dans ce navigateur.",
    "no-picture": "L'image ne vient pas.",
    stalled: "La lecture est figée.",
  },
};

const EN: INodefonyPlayerLabels = {
  player: "Video player",
  controls: "Playback controls",
  play: "Play",
  pause: "Pause",
  seek: "Position",
  position: "{current} of {duration}",
  live: "Live",
  goLive: "Back to live",
  mute: "Mute",
  unmute: "Unmute",
  audio: "Language",
  volume: "Volume",
  rate: "Speed",
  text: "Subtitles",
  textOff: "off",
  pip: "Picture-in-picture",
  fullscreen: "Full screen",
  exitFullscreen: "Exit full screen",
  loading: "Loading…",
  retrying: "Reconnecting…",
  retry: "Try again",
  errors: {
    unsupported: "This browser cannot play this stream.",
    network: "The stream cannot be reached.",
    decode: "This browser cannot decode the stream.",
    "no-picture": "No picture is coming.",
    stalled: "Playback is frozen.",
  },
};

/**
 * Les langues connues, par étiquette principale (BCP 47, RFC 5646 §2.2.1) :
 * une application y ajoute les siennes avant de poser ses lecteurs.
 */
export const NODEFONY_PLAYER_LANGUAGES = new Map<string, INodefonyPlayerLabels>(
  [
    ["fr", NODEFONY_PLAYER_LABELS],
    ["en", EN],
  ],
);

/** Les libellés d'une langue (`fr-CA` → `fr`) ; vide : le français ; inconnue : l'anglais. */
export function playerLabels(lang: string): INodefonyPlayerLabels {
  const tag = lang.toLowerCase();
  return (
    NODEFONY_PLAYER_LANGUAGES.get(tag) ??
    NODEFONY_PLAYER_LANGUAGES.get(tag.split("-")[0] ?? "") ??
    (tag === "" ? NODEFONY_PLAYER_LABELS : EN)
  );
}

/** `m:ss`, ou `h:mm:ss` au-delà d'une heure ; `--:--` sans durée connue. */
export function clock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
