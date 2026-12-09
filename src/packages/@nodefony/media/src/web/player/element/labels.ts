/**
 * Les libellés de `<nodefony-player>` : français par défaut, remplaçables par
 * la propriété `labels`. Les codes font le contrat, pas les phrases (D11 de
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

/** `m:ss`, ou `h:mm:ss` au-delà d'une heure ; `--:--` sans durée connue. */
export function clock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
