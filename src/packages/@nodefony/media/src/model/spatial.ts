/**
 * Spatialisation — le MODÈLE (ADR `0034-media-contrat.md`, D14 ; nodefony-core#1098).
 * Isomorphe, aucun nœud audio : conventions d'angle, dispositions d'enceintes,
 * gains VBAP, replis, dispositions prédéfinies. Le rendu vit dans
 * `web/engine/Spatializer.ts` ; la fenêtre de placement lit la même géométrie.
 *
 * UNE convention, ici seulement : l'azimut est en degrés, 0 devant, POSITIF À
 * DROITE, dans ]−180, 180]. L'ITU-R (BS.775, BS.2051) compte positif vers la
 * GAUCHE : {@link fromItuAzimuth} convertit, à la frontière.
 */

/** Une disposition nommée : tables de la lib (D14). */
export type SpeakerLayoutName = "5.1" | "7.1";

/** Une enceinte d'une disposition. */
export interface ISpeaker {
  /** Index du canal dans la destination. */
  readonly channel: number;
  /** Degrés, 0 devant, positif à droite. Ignoré pour le LFE. */
  readonly azimuth: number;
  /** Degrés ; défaut 0 (à hauteur d'oreille). */
  readonly elevation?: number;
  /** Canal des graves (LFE) : exclu du placement, toujours nul. */
  readonly lfe?: boolean;
  /** Nom court affichable (« L », « SR »…). */
  readonly label?: string;
}

/**
 * Le mode d'écoute — DÉCLARÉ par l'application ou l'utilisateur, jamais deviné
 * (D4 : aucune API ne dit casque ou enceintes, ni la disposition).
 */
export type ListeningMode =
  | { readonly mode: "stereo" }
  | { readonly mode: "hrtf" }
  | {
      readonly mode: "speakers";
      readonly layout: SpeakerLayoutName | readonly ISpeaker[];
    };

/** La place d'une source autour de l'auditeur. */
export interface ISourcePosition {
  /** Degrés, ]−180, 180], 0 devant, positif à droite. */
  readonly azimuth: number;
  /** Degrés, −90 … +90, 0 à hauteur d'oreille. */
  readonly elevation: number;
  /** Mètres, ≥ 0. */
  readonly distance: number;
}

/** Distance de référence, en m : à cette distance (et en deçà), gain 1. */
export const REFERENCE_DISTANCE_M = 1;
/** Plus basse élévation que rend la base HRTF des navigateurs (IRCAM : −45°). */
export const HRTF_MIN_ELEVATION = -45;
/**
 * Largeur par défaut d'une tranche STÉRÉO placée, en degrés : ses deux canaux
 * sont posés à `azimut ± largeur/2` — 60°, l'ouverture de la paire avant.
 */
export const DEFAULT_STEREO_WIDTH = 60;

/** Devant, à la distance de référence. */
export const FRONT: ISourcePosition = Object.freeze({
  azimuth: 0,
  elevation: 0,
  distance: REFERENCE_DISTANCE_M,
});

/**
 * Les tables de la lib, dans l'ORDRE DE CHROMIUM (`media/base/channel_layout.h` :
 * 5.1 = L R C LFE SL SR ; 7.1 = L R C LFE BL BR SL SR) et aux angles ITU-R
 * (BS.775-4 : avant ±30°, surrounds 100° à 120° ; BS.2051-3 système I :
 * latéraux ±90°, arrières ±135°). La spécification Web Audio ne fixe l'ordre
 * que jusqu'au 5.1 : au-delà, c'est celui du navigateur, à vérifier par banc.
 */
export const SPEAKER_LAYOUTS: Readonly<
  Record<SpeakerLayoutName, readonly ISpeaker[]>
> = Object.freeze({
  "5.1": Object.freeze([
    { channel: 0, azimuth: -30, label: "L" },
    { channel: 1, azimuth: 30, label: "R" },
    { channel: 2, azimuth: 0, label: "C" },
    { channel: 3, azimuth: 0, lfe: true, label: "LFE" },
    { channel: 4, azimuth: -110, label: "SL" },
    { channel: 5, azimuth: 110, label: "SR" },
  ]),
  "7.1": Object.freeze([
    { channel: 0, azimuth: -30, label: "L" },
    { channel: 1, azimuth: 30, label: "R" },
    { channel: 2, azimuth: 0, label: "C" },
    { channel: 3, azimuth: 0, lfe: true, label: "LFE" },
    { channel: 4, azimuth: -135, label: "BL" },
    { channel: 5, azimuth: 135, label: "BR" },
    { channel: 6, azimuth: -90, label: "SL" },
    { channel: 7, azimuth: 90, label: "SR" },
  ]),
});

/** Pourquoi une disposition est refusée. */
export type SpatialFault =
  "empty" | "channel" | "duplicate" | "azimuth" | "channels";

/** Une disposition ou une sortie inutilisable. Code stable : {@link SpatialError.fault} (D11). */
export class SpatialError extends Error {
  readonly fault: SpatialFault;
  constructor(fault: SpatialFault, message: string) {
    super(message);
    this.name = "SpatialError";
    this.fault = fault;
  }
}

/**
 * Les enceintes d'une disposition, vérifiées : au moins une enceinte de
 * placement, canaux entiers ≥ 0 et uniques, azimuts finis.
 */
export function resolveLayout(
  layout: SpeakerLayoutName | readonly ISpeaker[],
): readonly ISpeaker[] {
  const speakers =
    typeof layout === "string" ? SPEAKER_LAYOUTS[layout] : layout;
  const seen = new Set<number>();
  for (const s of speakers) {
    if (!Number.isInteger(s.channel) || s.channel < 0)
      throw new SpatialError("channel", `canal invalide : ${s.channel}`);
    if (seen.has(s.channel))
      throw new SpatialError("duplicate", `canal en double : ${s.channel}`);
    seen.add(s.channel);
    if (!s.lfe && !Number.isFinite(s.azimuth))
      throw new SpatialError("azimuth", `azimut invalide, canal ${s.channel}`);
  }
  if (!speakers.some((s) => !s.lfe))
    throw new SpatialError("empty", "aucune enceinte de placement");
  return speakers;
}

/** Nombre de canaux qu'exige une disposition (le plus haut canal + 1). */
export function layoutChannels(
  layout: SpeakerLayoutName | readonly ISpeaker[],
): number {
  return Math.max(...resolveLayout(layout).map((s) => s.channel)) + 1;
}

/** Nombre de canaux de sortie d'un mode : 2 en stéréo et au casque. */
export function modeChannels(mode: ListeningMode): number {
  return mode.mode === "speakers" ? layoutChannels(mode.layout) : 2;
}

/**
 * La sortie peut-elle porter ce mode ? `maxChannelCount` vient de la
 * destination. Lève {@link SpatialError} (`channels`) sinon : aucun repli
 * silencieux, le repli est une décision de l'application (D14).
 */
export function assertChannels(
  mode: ListeningMode,
  maxChannelCount: number,
): void {
  const needed = modeChannels(mode);
  if (needed > maxChannelCount)
    throw new SpatialError(
      "channels",
      `le mode demande ${needed} canaux, la sortie en annonce ${maxChannelCount}`,
    );
}

/** Ramène un angle dans ]−180, 180] ; un `NaN` ou un infini donne 0. */
export function normalizeAzimuth(degrees: number): number {
  if (!Number.isFinite(degrees)) return 0;
  const a = ((((degrees + 180) % 360) + 360) % 360) - 180;
  return a === -180 ? 180 : a;
}

/** Azimut ITU-R (positif à gauche) → convention de la lib (positif à droite). */
export function fromItuAzimuth(degrees: number): number {
  return normalizeAzimuth(-degrees);
}

/** Convention de la lib → azimut ITU-R (positif à gauche). */
export function toItuAzimuth(degrees: number): number {
  return normalizeAzimuth(-degrees);
}

const bounded = (value: number, min: number, max: number, keep: number) =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : keep;

/**
 * Fusionne une demande partielle dans une position, bornée : azimut ramené
 * dans ]−180, 180], élévation dans −90 … +90, distance ≥ 0. Une valeur non
 * finie garde la valeur en place.
 */
export function nextPosition(
  current: ISourcePosition,
  patch: Partial<ISourcePosition>,
): ISourcePosition {
  return {
    azimuth:
      patch.azimuth === undefined || !Number.isFinite(patch.azimuth)
        ? current.azimuth
        : normalizeAzimuth(patch.azimuth),
    elevation:
      patch.elevation === undefined
        ? current.elevation
        : bounded(patch.elevation, -90, 90, current.elevation),
    distance:
      patch.distance === undefined
        ? current.distance
        : bounded(patch.distance, 0, Number.MAX_VALUE, current.distance),
  };
}

const RAD = Math.PI / 180;

/**
 * Position → repère Web Audio (`AudioListener` par défaut : à l'origine,
 * regard vers −z, haut vers +y, droite vers +x).
 */
export function toCartesian(p: ISourcePosition): {
  x: number;
  y: number;
  z: number;
} {
  const az = p.azimuth * RAD;
  const el = p.elevation * RAD;
  return {
    x: p.distance * Math.sin(az) * Math.cos(el),
    y: p.distance * Math.sin(el),
    z: -p.distance * Math.cos(az) * Math.cos(el),
  };
}

/**
 * Le repli STÉRÉO d'un azimut : la balance `sin(azimut)`, −1 … +1. L'arrière
 * se replie sur l'avant (135° donne la même balance que 45°).
 */
export function stereoPan(azimuth: number): number {
  const pan = Math.sin(normalizeAzimuth(azimuth) * RAD);
  return Math.abs(pan) < 1e-12 ? 0 : pan;
}

/**
 * Gain de distance, loi `inverse` de Web Audio bornée : 1 jusqu'à la
 * distance de référence (une source ne s'approche pas en deçà — sur
 * enceintes, en deçà du cercle), puis `réf / d`.
 */
export function distanceGain(
  distance: number,
  reference = REFERENCE_DISTANCE_M,
): number {
  if (!Number.isFinite(distance) || distance <= reference) return 1;
  return reference / distance;
}

/** Élévation que rend le mode casque : bornée à la base HRTF (−45° … +90°). */
export function hrtfElevation(elevation: number): number {
  return bounded(elevation, HRTF_MIN_ELEVATION, 90, 0);
}

/** Les enceintes de placement (sans LFE), triées par azimut croissant. */
function ring(speakers: readonly ISpeaker[]): ISpeaker[] {
  const placed = speakers
    .filter((s) => !s.lfe)
    .map((s) => Object.assign({}, s, { azimuth: normalizeAzimuth(s.azimuth) }));
  // ES2022 (lib du paquet) : `toSorted` (ES2023) n'existe pas ; tableau propre
  // à cette fonction, trié en place.
  // oxlint-disable-next-line unicorn/no-array-sort
  return placed.sort((a, b) => a.azimuth - b.azimuth);
}

/** Écart angulaire de `from` à `to`, en tournant vers la droite : [0, 360[. */
const clockwise = (from: number, to: number): number =>
  (((to - from) % 360) + 360) % 360;

/**
 * La paire d'enceintes qui encadre un azimut (VBAP à deux dimensions) : celle
 * dont l'arc, parcouru vers la droite, contient l'azimut. Un arc de 180° ou
 * plus (une seule enceinte, ou un trou derrière une paire avant) ne se
 * résout pas : la source va à l'enceinte la plus proche, `[a, a]`.
 */
export function activePair(
  azimuth: number,
  layout: SpeakerLayoutName | readonly ISpeaker[],
): readonly [ISpeaker, ISpeaker] {
  const speakers = ring(resolveLayout(layout));
  const az = normalizeAzimuth(azimuth);
  const first = speakers.at(0);
  if (first === undefined) throw new SpatialError("empty", "aucune enceinte");
  if (speakers.length === 1) return [first, first];
  for (let i = 0; i < speakers.length; i++) {
    const a = speakers[i] ?? first;
    const b = speakers[(i + 1) % speakers.length] ?? first;
    const arc = clockwise(a.azimuth, b.azimuth);
    if (clockwise(a.azimuth, az) <= arc) {
      if (arc < 180) return [a, b];
      // Le trou : l'enceinte la plus proche de son bord.
      return clockwise(a.azimuth, az) <= arc / 2 ? [a, a] : [b, b];
    }
  }
  return [first, first];
}

/**
 * Les gains VBAP d'une source (Pulkki 1997), indexés par CANAL : deux
 * enceintes non nulles au plus, somme des carrés = 1 (puissance constante).
 * Sur une enceinte, elle seule. Le LFE est toujours à 0.
 *
 * En deux dimensions : `p = g₁·l₁ + g₂·l₂`, où `l` sont les vecteurs unitaires
 * des deux enceintes et `p` celui de la source ; on résout ce système 2 × 2,
 * puis on normalise.
 */
export function vbapGains(
  azimuth: number,
  layout: SpeakerLayoutName | readonly ISpeaker[],
): Float64Array {
  const gains = new Float64Array(layoutChannels(layout));
  const [a, b] = activePair(azimuth, layout);
  if (a.channel === b.channel) {
    gains[a.channel] = 1;
    return gains;
  }
  const p = normalizeAzimuth(azimuth) * RAD;
  const a1 = a.azimuth * RAD;
  const a2 = b.azimuth * RAD;
  // Vecteurs (sin, cos) : x à droite, y devant — même repère que l'azimut.
  const [px, py] = [Math.sin(p), Math.cos(p)];
  const [ax, ay] = [Math.sin(a1), Math.cos(a1)];
  const [bx, by] = [Math.sin(a2), Math.cos(a2)];
  const det = ax * by - bx * ay;
  let g1 = (px * by - bx * py) / det;
  let g2 = (ax * py - px * ay) / det;
  // Les erreurs d'arrondi au bord d'un arc donnent −1e-17 : c'est zéro.
  g1 = Math.max(0, g1);
  g2 = Math.max(0, g2);
  const norm = Math.hypot(g1, g2);
  gains[a.channel] = g1 / norm;
  gains[b.channel] = g2 / norm;
  return gains;
}

/** Les dispositions prédéfinies de la fenêtre de placement. */
export type LayoutPreset = "line" | "arc" | "circle";

export interface ILayoutPresetOptions {
  /** Distance des sources (arc, cercle) ou de la ligne, en m. Défaut : 1,5 m. */
  distance?: number;
  /** Ouverture de l'arc, en degrés. Défaut : 120° (de −60° à +60°). */
  spread?: number;
  /** Largeur de la ligne, en m. Défaut : deux fois la distance (±45°). */
  width?: number;
}

/**
 * N positions rangées : `line` (une rangée droite face à l'auditeur), `arc`
 * (régulier, de −spread/2 à +spread/2), `circle` (tout autour, la première
 * devant). Une seule source est toujours devant. Fonction pure : la fenêtre
 * l'affiche, la console l'applique.
 */
export function layoutPreset(
  preset: LayoutPreset,
  count: number,
  options: ILayoutPresetOptions = {},
): ISourcePosition[] {
  const n = Math.max(0, Math.floor(count));
  const distance = options.distance ?? 1.5;
  const at = (azimuth: number, d = distance): ISourcePosition => ({
    azimuth: normalizeAzimuth(azimuth),
    elevation: 0,
    distance: d,
  });
  if (n === 0) return [];
  if (n === 1) return [at(0)];
  if (preset === "circle")
    return Array.from({ length: n }, (_, i) => at((360 / n) * i));
  if (preset === "arc") {
    const spread = options.spread ?? 120;
    return Array.from({ length: n }, (_, i) =>
      at(-spread / 2 + (spread / (n - 1)) * i),
    );
  }
  const width = options.width ?? 2 * distance;
  return Array.from({ length: n }, (_, i) => {
    const x = -width / 2 + (width / (n - 1)) * i;
    return at(Math.atan2(x, distance) / RAD, Math.hypot(x, distance));
  });
}
