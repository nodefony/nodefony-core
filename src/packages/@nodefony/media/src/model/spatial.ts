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
  /**
   * Degrés ; défaut 0 (à hauteur d'oreille). Le placement est à DEUX
   * dimensions : une enceinte HAUTE (|élévation| ≥ {@link HEIGHT_ELEVATION})
   * garde son canal mais ne reçoit rien — la traiter comme une enceinte à
   * hauteur d'oreille placerait la source au plafond. En deçà, elle compte
   * dans le cercle (des surrounds posés à +10° sont la pose courante).
   */
  readonly elevation?: number | undefined;
  /** Canal des graves (LFE) : exclu du placement, toujours nul. */
  readonly lfe?: boolean | undefined;
  /** Nom court affichable (« L », « SR »…). */
  readonly label?: string | undefined;
}

/**
 * Le mode d'écoute — DÉCLARÉ par l'application ou l'utilisateur, jamais deviné
 * (D4 : aucune API ne dit casque ou enceintes, ni la disposition).
 */
export type ListeningMode =
  | { readonly mode: "stereo" }
  | { readonly mode: "binaural" }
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
  /**
   * L'ÉTENDUE de la source (ADR D23 ; ITU-R BS.2127-1 §7.3.8, les paramètres
   * `width` et `height` de l'ADM, BS.2076) : sa largeur et sa hauteur vues
   * de l'auditeur, en degrés, 0 … 360. Absentes : 0, une source ponctuelle.
   * Rendues sur une disposition d'enceintes qui fait le tour de l'auditeur ;
   * ni en stéréo ni au casque (D23, limites).
   */
  readonly width?: number | undefined;
  /** Voir {@link ISourcePosition.width}. */
  readonly height?: number | undefined;
  /**
   * La part DIFFUSE de la source (ADR D23 bis ; ITU-R BS.2127 §7.4, le
   * paramètre `diffuse` de l'ADM, BS.2076), 0 … 1 : décorrélée, enceinte par
   * enceinte, pour entourer au lieu de se fondre en une image. Absente : 0.
   * Rendue sur une disposition d'enceintes qui fait le tour, par une tranche
   * qui l'a déclarée dès sa place (la console construit alors ses filtres).
   */
  readonly diffuse?: number | undefined;
}

/** Étendue la plus grande, en degrés (BS.2076 : `width` et `height` dans 0 … 360). */
export const MAX_EXTENT = 360;

/** Distance de référence, en m : à cette distance (et en deçà), gain 1. */
export const REFERENCE_DISTANCE_M = 1;
/**
 * Ordre de l'ambisonie du mode casque (ADR D22) : 3, soit (3 + 1)² = 16
 * canaux, au format AmbiX — ordre ACN, normalisation SN3D, sans phase de
 * Condon-Shortley (Nachbar, Zotter, Deleflie, Sontacchi, « AmbiX – A
 * Suggested Ambisonics Format », Ambisonics Symposium 2011).
 */
export const AMBISONIC_ORDER = 3;
/**
 * Un décodeur binaural FIXE (D22) : pour chaque canal ambisonique (ACN,
 * SN3D) un filtre par oreille, que le moteur convolue (`ConvolverNode`). Des
 * données seules : celles de la tête KU100 vivent dans
 * `media/web/spatial/ku100` ; tout autre jeu de même forme les remplace.
 */
export interface IBinauralFilters {
  /**
   * Ordre ambisonique du décodeur : (N + 1)² filtres par oreille. L'encodeur,
   * lui, est toujours d'ordre {@link AMBISONIC_ORDER} ; un décodeur d'ordre
   * plus bas ne lit que les premiers canaux du bus.
   */
  readonly order: 1 | 2 | 3;
  /** Fréquence des filtres, en Hz ; un contexte à une autre fréquence les rééchantillonne. */
  readonly sampleRate: number;
  /** Oreille gauche, un filtre par canal ACN (tous de même longueur). */
  readonly left: readonly Float32Array[];
  /** Oreille droite, idem. */
  readonly right: readonly Float32Array[];
}
/** Canaux directs du bus casque, devant les canaux ambisoniques : une stéréo non placée. */
export const HEADPHONE_DIRECT = 2;
/** Canaux du bus casque (D22) : 2 directs, puis les 16 de l'ambisonie. */
export const HEADPHONE_BUS_CHANNELS =
  HEADPHONE_DIRECT + (AMBISONIC_ORDER + 1) ** 2;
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

/**
 * Pourquoi une disposition, une sortie ou une option est refusée :
 *  - `empty` : aucune enceinte de placement (à hauteur d'oreille, hors LFE) ;
 *  - `channel` : canal non entier, négatif, ou au-delà de 31 ;
 *  - `duplicate` : deux enceintes sur un même canal ;
 *  - `azimuth` : azimut non fini ;
 *  - `coincident` : deux enceintes de placement au même azimut ;
 *  - `channels` : la sortie a moins de canaux que le mode n'en demande ;
 *  - `front` : pas de paire avant (diffusion d'une stéréo) ;
 *  - `option` : réglage non fini ou hors de ses bornes.
 */
export type SpatialReason =
  | "empty"
  | "channel"
  | "duplicate"
  | "azimuth"
  | "coincident"
  | "channels"
  | "front"
  | "option";

/** Une disposition ou une sortie inutilisable. Code stable : {@link SpatialError.reason} (D11). */
export class SpatialError extends Error {
  /** Le code stable du refus. */
  readonly reason: SpatialReason;
  constructor(reason: SpatialReason, message: string) {
    super(message);
    this.name = "SpatialError";
    this.reason = reason;
  }
}

/**
 * La disposition est-elle une couche horizontale qui fait le tour de
 * l'auditeur (au moins trois enceintes de placement, toutes sous
 * {@link HEIGHT_ELEVATION}, aucun arc de 180° ou plus sans enceinte) ? Là,
 * les enceintes rendent la hauteur et l'étendue d'une source (ADR D23,
 * ITU-R BS.2127) ; ailleurs, le VBAP à deux dimensions de D14.
 */
export function rendersHeight(
  layout: SpeakerLayoutName | readonly ISpeaker[],
): boolean {
  const all = resolveLayout(layout);
  if (all.some((s) => !s.lfe && !isPlaneSpeaker(s))) return false;
  const az = all
    .filter(isPlaneSpeaker)
    .map((s) => normalizeAzimuth(s.azimuth))
    // oxlint-disable-next-line unicorn/no-array-sort -- `toSorted` est ES2023, le paquet compile en ES2022 ; le tableau vient de `map`.
    .sort((a, b) => a - b);
  if (az.length < 3) return false;
  for (let i = 0; i < az.length; i++) {
    const a = az[i] ?? 0;
    const b = az[(i + 1) % az.length] ?? 0;
    if ((i + 1 < az.length ? b - a : b + 360 - a) >= 180) return false;
  }
  return true;
}

/** Plus de canaux qu'une destination Web Audio n'en porte (spécification : 32). */
export const MAX_CHANNELS = 32;

/**
 * À partir de cette élévation (en valeur absolue), une enceinte est HAUTE :
 * la couche haute de l'ITU-R BS.2051 commence à 30°.
 */
export const HEIGHT_ELEVATION = 30;

/** Une enceinte de PLACEMENT : ni LFE, ni haute. */
export const isPlaneSpeaker = (s: ISpeaker): boolean =>
  !s.lfe && !(Math.abs(s.elevation ?? 0) >= HEIGHT_ELEVATION);

/**
 * Le canal CENTRAL d'une disposition (au plan, à 0°), `-1` sans centre : le
 * canal du dialogue d'une source multicanale (ADR D21, point 9).
 */
export function centreChannel(
  layout: SpeakerLayoutName | readonly ISpeaker[],
): number {
  for (const s of resolveLayout(layout))
    if (isPlaneSpeaker(s) && normalizeAzimuth(s.azimuth) === 0)
      return s.channel;
  return -1;
}

/**
 * Les enceintes d'une disposition, vérifiées : canaux entiers dans 0 … 31 et
 * uniques, azimuts finis, au moins une enceinte de placement, deux enceintes
 * de placement jamais au même azimut (le VBAP n'aurait plus de solution).
 */
export function resolveLayout(
  layout: SpeakerLayoutName | readonly ISpeaker[],
): readonly ISpeaker[] {
  const speakers =
    typeof layout === "string" ? SPEAKER_LAYOUTS[layout] : layout;
  const seen = new Set<number>();
  const azimuths = new Set<number>();
  for (const s of speakers) {
    if (
      !Number.isInteger(s.channel) ||
      s.channel < 0 ||
      s.channel >= MAX_CHANNELS
    )
      throw new SpatialError("channel", `canal invalide : ${s.channel}`);
    if (seen.has(s.channel))
      throw new SpatialError("duplicate", `canal en double : ${s.channel}`);
    seen.add(s.channel);
    if (!s.lfe && !Number.isFinite(s.azimuth))
      throw new SpatialError("azimuth", `azimut invalide, canal ${s.channel}`);
    if (!isPlaneSpeaker(s)) continue;
    const az = normalizeAzimuth(s.azimuth);
    if (azimuths.has(az))
      throw new SpatialError("coincident", `deux enceintes à ${az}°`);
    azimuths.add(az);
  }
  if (azimuths.size === 0)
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
 * Nombre de canaux des bus d'un mode : ceux de la sortie, sauf au casque —
 * {@link HEADPHONE_BUS_CHANNELS}, décodés une fois à la sortie (D22).
 */
export function busChannels(mode: ListeningMode): number {
  return mode.mode === "binaural" ? HEADPHONE_BUS_CHANNELS : modeChannels(mode);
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
 * dans ]−180, 180], élévation dans −90 … +90, distance ≥ 0, étendue dans
 * 0 … 360. Une valeur non finie garde la valeur en place. Une étendue
 * absente des deux côtés reste absente.
 */
export function nextPosition(
  current: ISourcePosition,
  patch: Partial<ISourcePosition>,
): ISourcePosition {
  const width =
    patch.width === undefined
      ? current.width
      : bounded(patch.width, 0, MAX_EXTENT, current.width ?? 0);
  const height =
    patch.height === undefined
      ? current.height
      : bounded(patch.height, 0, MAX_EXTENT, current.height ?? 0);
  const diffuse =
    patch.diffuse === undefined
      ? current.diffuse
      : bounded(patch.diffuse, 0, 1, current.diffuse ?? 0);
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
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(diffuse === undefined ? {} : { diffuse }),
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

/**
 * Les normalisations SN3D jusqu'à l'ordre {@link AMBISONIC_ORDER}, rangées à
 * `n² + n + m` (`m ≥ 0`) : √((2 − δ_m) (n − m)! / (n + m)!). Calculées une
 * fois au chargement : le chemin chaud ne les refait pas.
 */
const SN3D = new Float64Array((AMBISONIC_ORDER + 1) ** 2);
for (let n = 0; n <= AMBISONIC_ORDER; n++)
  for (let m = 0; m <= n; m++) {
    let ratio = 1;
    for (let i = n - m + 1; i <= n + m; i++) ratio /= i;
    SN3D[n * n + n + m] = Math.sqrt((m === 0 ? 1 : 2) * ratio);
  }

/**
 * Les harmoniques sphériques réelles d'une direction de la LIB (degrés,
 * azimut positif à droite), jusqu'à l'ordre `order` (borné à
 * {@link AMBISONIC_ORDER}), au format AmbiX (ACN, SN3D, sans Condon-Shortley) :
 * `out[n² + n + m]`, les `m < 0` en sinus. Récurrence des fonctions de
 * Legendre associées, et des multiples de l'azimut (quatre appels
 * trigonométriques en tout) ; rien d'alloué (chemin chaud de l'encodeur).
 * Aux pôles (±90°), `cos` vaut exactement 0 : aucune courbe de gains à
 * 10⁻¹⁷ n'est programmée pour rien.
 */
export function sphericalHarmonics(
  order: number,
  azimuth: number,
  elevation: number,
  out: Float32Array | Float64Array,
): void {
  const top = Math.min(order, AMBISONIC_ORDER);
  // AmbiX compte l'azimut positif à GAUCHE.
  const a = -azimuth * RAD;
  const c1 = Math.cos(a);
  const s1 = Math.sin(a);
  const x = Math.sin(elevation * RAD);
  const c =
    elevation === 90 || elevation === -90 ? 0 : Math.cos(elevation * RAD);
  // cos(m·a), sin(m·a) ; P_m^m sans Condon-Shortley.
  let cm = 1;
  let sm = 0;
  let pmm = 1;
  for (let m = 0; m <= top; m++) {
    if (m > 0) {
      pmm *= (2 * m - 1) * c;
      const t = cm * c1 - sm * s1;
      sm = sm * c1 + cm * s1;
      cm = t;
    }
    let prev = 0;
    let cur = pmm;
    for (let n = m; n <= top; n++) {
      let p = pmm;
      if (n === m + 1) p = x * (2 * m + 1) * pmm;
      else if (n > m + 1)
        p = ((2 * n - 1) * x * cur - (n + m - 1) * prev) / (n - m);
      if (n > m) {
        prev = cur;
        cur = p;
      }
      const at = n * n + n;
      const v = (SN3D[at + m] ?? 0) * p;
      if (m === 0) out[at] = v;
      else {
        out[at + m] = v * cm;
        out[at - m] = v * sm;
      }
    }
  }
}

/** Les enceintes de placement (ni LFE, ni en hauteur), triées par azimut croissant. */
function ring(speakers: readonly ISpeaker[]): ISpeaker[] {
  const placed = speakers
    .filter(isPlaneSpeaker)
    .map((s) => Object.assign({}, s, { azimuth: normalizeAzimuth(s.azimuth) }));
  // ES2022 (lib du paquet) : `toSorted` (ES2023) n'existe pas ; tableau propre
  // à cette fonction, trié en place.
  // oxlint-disable-next-line unicorn/no-array-sort -- `toSorted` est ES2023, hors de la lib ES2022 du paquet
  return placed.sort((a, b) => a.azimuth - b.azimuth);
}

/** Écart angulaire de `from` à `to`, en tournant vers la droite : [0, 360[. */
const clockwise = (from: number, to: number): number =>
  (((to - from) % 360) + 360) % 360;

/**
 * La disposition préparée pour le placement : les enceintes de placement
 * triées par azimut, en tableaux typés — canal, azimut, vecteur unitaire,
 * ouverture de l'arc qui part de chacune vers la droite. Construite une fois ;
 * rien n'y est alloué ensuite.
 */
interface IRing {
  readonly size: number;
  readonly channel: Int32Array;
  readonly azimuth: Float64Array;
  readonly x: Float64Array;
  readonly y: Float64Array;
  /** Ouverture de l'arc i → i + 1, en degrés (360 pour une enceinte seule). */
  readonly span: Float64Array;
}

function prepareRing(speakers: readonly ISpeaker[]): IRing {
  const sorted = ring(speakers);
  const size = sorted.length;
  const r = {
    size,
    channel: new Int32Array(size),
    azimuth: new Float64Array(size),
    x: new Float64Array(size),
    y: new Float64Array(size),
    span: new Float64Array(size),
  };
  for (let i = 0; i < size; i++) {
    const az = sorted[i]?.azimuth ?? 0;
    r.channel[i] = sorted[i]?.channel ?? 0;
    r.azimuth[i] = az;
    // Vecteurs (sin, cos) : x à droite, y devant — même repère que l'azimut.
    r.x[i] = Math.sin(az * RAD);
    r.y[i] = Math.cos(az * RAD);
  }
  for (let i = 0; i < size; i++)
    r.span[i] =
      size === 1
        ? 360
        : clockwise(r.azimuth[i] ?? 0, r.azimuth[(i + 1) % size] ?? 0);
  return r;
}

/** L'index de l'enceinte qui ouvre l'arc contenant `az` (déjà normalisé). */
function arcIndex(r: IRing, az: number): number {
  for (let i = 0; i < r.size; i++)
    if (clockwise(r.azimuth[i] ?? 0, az) <= (r.span[i] ?? 0)) return i;
  return 0;
}

/**
 * La paire d'enceintes qui encadre un azimut (VBAP à deux dimensions) : celle
 * dont l'arc, parcouru vers la droite, contient l'azimut. Une enceinte seule
 * donne `[a, a]`.
 */
export function activePair(
  azimuth: number,
  layout: SpeakerLayoutName | readonly ISpeaker[],
): readonly [ISpeaker, ISpeaker] {
  const sorted = ring(resolveLayout(layout));
  const i = arcIndex(prepareRing(sorted), normalizeAzimuth(azimuth));
  // `at` : `undefined` possible sous toutes les options du compilateur.
  const a = sorted.at(i);
  const b = sorted.at((i + 1) % sorted.length);
  if (a === undefined || b === undefined)
    throw new SpatialError("empty", "aucune enceinte de placement");
  return [a, b];
}

/**
 * Le panoramique VBAP d'une disposition (Pulkki 1997), préparé une fois : la
 * fonction rendue écrit les gains d'un azimut, indexés par CANAL, dans `out`
 * (un tableau neuf s'il manque) — deux enceintes non nulles au plus, somme
 * des carrés = 1 (puissance constante), LFE et enceintes en hauteur à 0.
 * Faite pour le chemin chaud (chaque mouvement de chaque source) : ni
 * vérification, ni tri, ni allocation quand `out` est fourni.
 *
 * En deux dimensions : `p = g₁·l₁ + g₂·l₂`, où `l` sont les vecteurs unitaires
 * des deux enceintes et `p` celui de la source ; on résout ce système 2 × 2,
 * puis on normalise.
 *
 * Un arc de 180° ou plus (une paire seule, ou une paire avant ±30° sans
 * surround) n'a pas de solution VBAP : la source passe d'un bord à l'autre à
 * puissance constante (`cos`, `sin` de la fraction parcourue). Continu et
 * symétrique : au milieu du trou, les deux bords à −3 dB.
 */
export function vbapPanner(
  layout: SpeakerLayoutName | readonly ISpeaker[],
): (azimuth: number, out?: Float64Array) => Float64Array {
  const r = prepareRing(resolveLayout(layout));
  const channels = layoutChannels(layout);
  return (azimuth, out = new Float64Array(channels)) => {
    out.fill(0);
    const az = normalizeAzimuth(azimuth);
    const i = arcIndex(r, az);
    const j = (i + 1) % r.size;
    const ca = r.channel[i] ?? 0;
    const cb = r.channel[j] ?? 0;
    if (i === j) {
      out[ca] = 1;
      return out;
    }
    const span = r.span[i] ?? 0;
    if (span >= 180) {
      const f = (clockwise(r.azimuth[i] ?? 0, az) / span) * (Math.PI / 2);
      out[ca] = Math.cos(f);
      out[cb] = Math.sin(f);
      return out;
    }
    const px = Math.sin(az * RAD);
    const py = Math.cos(az * RAD);
    const ax = r.x[i] ?? 0;
    const ay = r.y[i] ?? 0;
    const bx = r.x[j] ?? 0;
    const by = r.y[j] ?? 0;
    // Arc < 180° entre deux azimuts distincts : le déterminant n'est pas nul.
    const det = ax * by - bx * ay;
    // Les erreurs d'arrondi au bord d'un arc donnent −1e-17 : c'est zéro.
    const g1 = Math.max(0, (px * by - bx * py) / det);
    const g2 = Math.max(0, (ax * py - px * ay) / det);
    const norm = Math.hypot(g1, g2);
    out[ca] = g1 / norm;
    out[cb] = g2 / norm;
    return out;
  };
}

/** Les gains VBAP d'un azimut : {@link vbapPanner}, pour un appel isolé. */
export function vbapGains(
  azimuth: number,
  layout: SpeakerLayoutName | readonly ISpeaker[],
): Float64Array {
  return vbapPanner(layout)(azimuth);
}

/**
 * Secteurs de la diffusion d'une stéréo (D14) : au-delà de ±60°, une enceinte
 * est un surround ; au-delà de ±112,5°, un ARRIÈRE (en deçà, un latéral).
 */
export const FRONT_SECTOR = 60;
/**
 * La limite entre un latéral et un arrière, en degrés de part et d'autre de
 * l'avant (cf {@link FRONT_SECTOR}).
 */
export const SIDE_SECTOR = 112.5;

/**
 * La paire avant d'une disposition : à gauche, l'enceinte de placement de
 * ]−90°, 0[ la plus proche de −30° ; à droite, celle de ]0, 90°] la plus
 * proche de +30°. Sans elle, {@link SpatialError} `front`.
 */
export function frontPair(
  layout: SpeakerLayoutName | readonly ISpeaker[],
): readonly [ISpeaker, ISpeaker] {
  const speakers = resolveLayout(layout).filter(isPlaneSpeaker);
  const nearest = (side: -1 | 1): ISpeaker | undefined => {
    const candidates = speakers.filter((s) => {
      const az = normalizeAzimuth(s.azimuth) * side;
      return az > 0 && az <= 90;
    });
    // ES2022 (lib du paquet) : `toSorted` (ES2023) n'existe pas ; tableau propre
    // à cette fonction, trié en place.
    // oxlint-disable-next-line unicorn/no-array-sort -- `toSorted` est ES2023, hors de la lib ES2022 du paquet
    return candidates.sort(
      (a, b) =>
        Math.abs(normalizeAzimuth(a.azimuth) - 30 * side) -
        Math.abs(normalizeAzimuth(b.azimuth) - 30 * side),
    )[0];
  };
  const left = nearest(-1);
  const right = nearest(1);
  if (left === undefined || right === undefined)
    throw new SpatialError("front", "pas de paire avant dans la disposition");
  return [left, right];
}

/** Les dispositions prédéfinies de la fenêtre de placement. */
export type LayoutPreset = "line" | "arc" | "circle";

/**
 * Réglages des dispositions prédéfinies ({@link layoutPreset}) ; chacune ne lit
 * que les siens.
 */
export interface ILayoutPresetOptions {
  /** Distance des sources (arc, cercle) ou de la ligne, en m. Défaut : 1,5 m. */
  readonly distance?: number | undefined;
  /** Ouverture de l'arc, en degrés. Défaut : 120° (de −60° à +60°). */
  readonly spread?: number | undefined;
  /** Largeur de la ligne, en m. Défaut : deux fois la distance (±45°). */
  readonly width?: number | undefined;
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

/** Ce que devient une tranche stéréo sur des enceintes (D14) : rendu par `createDiffusion`. */
export type Diffusion = "front" | "matrix" | "all";

/** Réglages de la diffusion `matrix` (bornés, sinon refus `option`). */
export interface IMatrixOptions {
  /** Niveau de l'ambiance dans chaque surround, en dB, −60 … 0. Défaut : −6 dB. */
  readonly levelDb?: number | undefined;
  /** Retard vers les latéraux, en ms, 0 … 100. Défaut : 12 ms. */
  readonly sideDelayMs?: number | undefined;
  /** Retard vers les arrières, en ms, 0 … 100. Défaut : 18 ms. */
  readonly backDelayMs?: number | undefined;
  /** Coupure du passe-bas de l'ambiance, en Hz, 20 … Nyquist. Défaut : 7 kHz. */
  readonly lowpassHz?: number | undefined;
}

/**
 * Une source multicanale au casque (ADR D21, point 5) : `virtual`, chaque
 * canal encodé à l'angle de son enceinte puis rendu par le décodeur binaural
 * (D22 ; le défaut, décidé par l'auteur) ;
 * `downmix`, la descente stéréo (`downmixMatrix`), sans filtre de tête.
 */
export type HeadphonesRender = "virtual" | "downmix";

/**
 * La coupure du passe-bas de l'envoi LFE (D24) : le canal LFE porte de 20 à
 * 120 Hz (ITU-R BS.775-4).
 */
export const LFE_CUTOFF_HZ = 120;
/**
 * Le `Q` d'un Butterworth du 2e ordre pour un `BiquadFilterNode` passe-bas,
 * dont le `Q` est en dB (Web Audio §1.13.5) : 20·log10(√½) ≈ −3,01 dB. Deux
 * en cascade : un Linkwitz-Riley du 4e ordre, −6 dB à la coupure.
 */
export const LFE_BUTTERWORTH_Q_DB = -3.010299956639812;
/**
 * Le niveau d'un envoi LFE qu'on ouvre (D24) : −10 dB, parce que la
 * restitution ajoute +10 dB dans la bande au canal LFE (ITU-R BS.775-4).
 */
export const LFE_SEND_DB = -10;

/** Le canal LFE d'un mode d'écoute (−1 : aucun ; stéréo, casque, disposition sans LFE). */
export function lfeChannel(mode: ListeningMode): number {
  if (mode.mode !== "speakers") return -1;
  return resolveLayout(mode.layout).find((s) => s.lfe)?.channel ?? -1;
}

/** Ce que la console dit d'une tranche au placement, pour choisir son étage. */
export interface IPlacementSpec {
  /** Canaux de la source : 1 (déclarée mono) ou 2. */
  readonly channels: 1 | 2;
  /**
   * Disposition NOMMÉE de la source (D21) : chaque canal garde son rôle, et
   * `channels` ne joue plus. Sa place n'est qu'une ROTATION de toute la
   * scène (l'azimut ; ni hauteur ni distance).
   */
  readonly layout?: SpeakerLayoutName | undefined;
  /** Sa place (`null` : jamais placée). */
  readonly position: ISourcePosition | null;
  /** Au casque, une source multicanale (D21, point 5) : enceintes virtuelles (défaut) ou la descente stéréo. */
  readonly headphones?: HeadphonesRender | undefined;
  /** Sa diffusion (`null` : aucune ; prime sur la place). */
  readonly diffusion: Diffusion | null;
  /** Les réglages de la diffusion `matrix` ; sans effet pour les autres. */
  readonly matrix?: IMatrixOptions | undefined;
  /**
   * L'envoi LFE de la tranche (D24), en dB : `-Infinity` ou absent, fermé.
   * Ouvert, sur une disposition qui a un LFE, l'étage porte `+lfe`.
   */
  readonly lfeDb?: number | undefined;
}

/**
 * Le nom de l'étage de placement d'une tranche ; deux noms égaux : même
 * étage, il suffit de le déplacer. `""` : aucun nœud ; `pan` : la place en
 * balance ; `route` : une stéréo menée à la paire stéréo du mode ; `binaural`,
 * `place` : la place rendue (casque, enceintes) ; une diffusion suivie de
 * ses réglages en JSON ; une source multicanale (D21) : `discrete`, sa
 * matrice fixe ({@link discreteRoute}), `rotate` (enceintes) et `virtual`
 * (casque), sa scène qui tourne.
 */
export type StageShape =
  | ""
  | "pan"
  | "route"
  | "binaural"
  | "place"
  | "place-diffuse"
  | "discrete"
  | "rotate"
  | "virtual"
  | `${Diffusion}${string}`
  | `${string}+lfe`;

/** Les réglages de `matrix`, résolus (défauts posés) et vérifiés. */
export interface IMatrixSettings {
  /** Niveau de l'ambiance dans chaque surround, en dB. */
  readonly levelDb: number;
  /** Retard vers les latéraux, en ms. */
  readonly sideDelayMs: number;
  /** Retard vers les arrières, en ms. */
  readonly backDelayMs: number;
  /** Coupure du passe-bas de l'ambiance, en Hz. */
  readonly lowpassHz: number;
}

/**
 * Résout et vérifie les réglages d'une diffusion `matrix` : défauts −6 dB,
 * 12 ms, 18 ms, 7 kHz ; bornes −60 … 0 dB, 0 … 100 ms, 20 Hz … Nyquist
 * (`sampleRate / 2`). Hors bornes ou non fini : {@link SpatialError}
 * `option`. Pure : la console vérifie à la demande, quel que soit le mode
 * en service, et le rendu reprend les mêmes valeurs.
 */
export function matrixSettings(
  options: IMatrixOptions,
  sampleRate: number,
): IMatrixSettings {
  const read = (
    value: number | undefined,
    fallback: number,
    min: number,
    max: number,
    name: string,
  ): number => {
    if (value === undefined) return fallback;
    if (!Number.isFinite(value) || value < min || value > max)
      throw new SpatialError(
        "option",
        `${name} hors de [${min}, ${max}] : ${value}`,
      );
    return value;
  };
  return {
    levelDb: read(options.levelDb, -6, -60, 0, "levelDb"),
    sideDelayMs: read(options.sideDelayMs, 12, 0, 100, "sideDelayMs"),
    backDelayMs: read(options.backDelayMs, 18, 0, 100, "backDelayMs"),
    lowpassHz: read(options.lowpassHz, 7_000, 20, sampleRate / 2, "lowpassHz"),
  };
}

/**
 * La disposition porte-t-elle la diffusion d'une stéréo (une paire avant,
 * {@link frontPair}) ? Une disposition sans paire avant (une enceinte seule,
 * un trio 0°, ±120°) ne la porte pas.
 */
export function carriesDiffusion(
  layout: SpeakerLayoutName | readonly ISpeaker[],
): boolean {
  try {
    frontPair(layout);
    return true;
  } catch (e) {
    if (e instanceof SpatialError && e.reason === "front") return false;
    throw e;
  }
}

/** Écart angulaire, en degrés, 0 … 180. */
const gap = (a: number, b: number): number => Math.abs(normalizeAzimuth(a - b));

/**
 * Les deux canaux où va une STÉRÉO qui n'est pas placée (solo, tranche non
 * placée, programme protégé) : gauche puis droite. La paire avant
 * ({@link frontPair}) si la disposition en a une ; sinon, les enceintes de
 * placement les plus proches de −30° et de +30° (à égalité, la première
 * déclarée) — elles peuvent être la même. Les tables 5.1 et 7.1 donnent
 * `[0, 1]`.
 */
export function stereoPair(
  layout: SpeakerLayoutName | readonly ISpeaker[],
): readonly [number, number] {
  try {
    const [left, right] = frontPair(layout);
    return [left.channel, right.channel];
  } catch (e) {
    if (!(e instanceof SpatialError) || e.reason !== "front") throw e;
  }
  const plane = resolveLayout(layout).filter(isPlaneSpeaker);
  const nearest = (target: number): number => {
    let best = 0;
    let least = Infinity;
    for (const s of plane) {
      const g = gap(s.azimuth, target);
      if (g < least) {
        least = g;
        best = s.channel;
      }
    }
    return best;
  };
  return [nearest(-30), nearest(30)];
}

/**
 * Le repli (« downmix ») d'une disposition vers la stéréo, pour un
 * enregistrement ou une sortie en flux : `out[c]` est le coefficient du canal
 * `c` dans la gauche, `out[N + c]` dans la droite (N = {@link layoutChannels}).
 * La console n'en a plus besoin (son rendu stéréo est parallèle, D14) ; la
 * fonction reste, pure et générique, pour qui replie un multicanal hors du
 * navigateur : le serveur, les exports de l'enregistrement de scène
 * (nodefony-core#1229).
 *
 * Règle, déduite des azimuts. Sur la table 5.1, elle redonne EXACTEMENT
 * l'ITU-R BS.775-3, tableau 2 (repli 3/2 → 2/0), que reprend la
 * spécification Web Audio (mixage « speakers », 5.1 → stéréo). BS.775 ne
 * définit pas le 7.1 (3/4) : la table 7.1 suit la même règle, étendue :
 *  - la paire stéréo ({@link stereoPair}) : 1 sur son côté
 *    (L' = L + …, R' = R + …) ;
 *  - une enceinte dans l'axe (0°, 180°), ou la paire réduite à une seule
 *    enceinte : √½ (0,7071, −3 dB) dans les deux (L' = L + 0,7071·C…) ;
 *  - toute autre enceinte, latérale, arrière ou haute : √½ dans SON côté
 *    (L' = … + 0,7071·Ls + 0,7071·Lb) — BS.775 ne définit pas le 3/4 ; la
 *    règle du surround y est étendue à chaque enceinte de son côté ;
 *  - le LFE : omis, comme dans le tableau de BS.775 et dans Web Audio ; de
 *    même les canaux qu'aucune enceinte ne déclare.
 *
 * AUCUNE normalisation : la paire avant passe à 1, si bien qu'une stéréo non
 * placée sort du repli bit pour bit, et au même niveau qu'en mode stéréo.
 * Le prix, accepté par BS.775 et par Web Audio : une scène pleine peut
 * dépasser 0 dBFS une fois repliée (au pire, la somme des coefficients d'un
 * côté) ; le niveau d'enregistrement reste au fader de la sortie.
 */
export function downmixMatrix(
  layout: SpeakerLayoutName | readonly ISpeaker[],
): Float64Array {
  const n = layoutChannels(layout);
  const out = new Float64Array(2 * n);
  const [left, right] = stereoPair(layout);
  for (const s of resolveLayout(layout)) {
    const c = s.channel;
    if (s.lfe) continue;
    if (left !== right && c === left) out[c] = 1;
    else if (left !== right && c === right) out[n + c] = 1;
    else {
      const az = normalizeAzimuth(s.azimuth);
      const side = c === left || az === 0 || az === 180 ? 0 : Math.sign(az);
      if (side <= 0) out[c] = Math.SQRT1_2;
      if (side >= 0) out[n + c] = Math.SQRT1_2;
    }
  }
  return out;
}

/**
 * Où va une source MULTICANALE (disposition nommée) dans un mode d'écoute
 * (ADR D21, point 5), préparé une fois : la matrice de ses canaux
 * principaux (hors LFE) vers les canaux de sortie, et le sort de son LFE.
 */
export interface IDiscreteRoute {
  /** Canaux de la source (6 en 5.1, 8 en 7.1). */
  readonly inputs: number;
  /** Canaux de sortie du mode (2 en stéréo et au casque). */
  readonly outputs: number;
  /** Les canaux principaux de la source (hors LFE), dans l'ordre des canaux. */
  readonly mains: readonly number[];
  /** Les canaux de sortie qu'ils nourrissent : enceintes de placement, ou G et D. */
  readonly targets: readonly number[];
  /** Le LFE de la source (−1 : aucun). */
  readonly lfe: number;
  /** Où il arrive : le LFE du mode, ou −1 (omis : pas de LFE, stéréo, casque). */
  readonly lfeTo: number;
  /** La rotation entre-t-elle dans les gains ? (Enceintes seulement.) */
  readonly turns: boolean;
  /**
   * Les gains d'une rotation (degrés, ajoutés à l'azimut de chaque canal
   * principal), écrits dans `out` : `out[i × targets.length + j]` est le gain
   * de `mains[i]` vers `targets[j]`. Rien d'alloué : le chemin d'un glissé.
   */
  gains(rotation: number, out: Float64Array): Float64Array;
}

/**
 * La matrice d'une source multicanale vers un mode (D21, point 5) :
 *  - enceintes : chaque canal principal est un point à son azimut nominal
 *    (plus la rotation), posé par VBAP ({@link vbapPanner}) sur les
 *    enceintes du mode ; même disposition, sans rotation : l'identité, à
 *    l'arrondi près (la console n'y pose alors aucun nœud). Le LFE va au LFE
 *    du mode, ou est omis s'il n'y en a pas [A] ;
 *  - stéréo et casque : le repli {@link downmixMatrix} (ITU-R BS.775-3,
 *    tableau 2 ; Web Audio §4.5 pour le 5.1), LFE omis ; la rotation n'y
 *    joue pas (« sans effet en stéréo », D21 point 10).
 */
export function discreteRoute(
  source: SpeakerLayoutName,
  mode: ListeningMode,
): IDiscreteRoute {
  const speakers = SPEAKER_LAYOUTS[source];
  const inputs = layoutChannels(source);
  const mains = speakers.filter((s) => !s.lfe).map((s) => s.channel);
  const lfe = speakers.find((s) => s.lfe)?.channel ?? -1;
  if (mode.mode !== "speakers") {
    const down = downmixMatrix(source);
    const targets = [0, 1] as const;
    return {
      inputs,
      outputs: 2,
      mains,
      targets,
      lfe,
      lfeTo: -1,
      turns: false,
      gains(_rotation, out) {
        for (let i = 0; i < mains.length; i++) {
          const c = mains[i] ?? 0;
          out[2 * i] = down[c] ?? 0;
          out[2 * i + 1] = down[inputs + c] ?? 0;
        }
        return out;
      },
    };
  }
  const layout = resolveLayout(mode.layout);
  const outputs = layoutChannels(mode.layout);
  const targets = layout.filter(isPlaneSpeaker).map((s) => s.channel);
  const azimuths = Float64Array.from(
    mains,
    (c) => speakers.find((s) => s.channel === c)?.azimuth ?? 0,
  );
  const pan = vbapPanner(mode.layout);
  const scratch = new Float64Array(outputs);
  return {
    inputs,
    outputs,
    mains,
    targets,
    lfe,
    lfeTo: layout.find((s) => s.lfe)?.channel ?? -1,
    turns: true,
    gains(rotation, out) {
      const t = targets.length;
      for (let i = 0; i < mains.length; i++) {
        pan((azimuths[i] ?? 0) + rotation, scratch);
        for (let j = 0; j < t; j++)
          out[i * t + j] = scratch[targets[j] ?? 0] ?? 0;
      }
      return out;
    },
  };
}

/** Poids d'un canal surround dans l'intensité perçue : +1,5 dB (ITU-R BS.1770-6, annexe 1, tableau 3). */
export const SURROUND_WEIGHT = 1.41;

/**
 * Les poids de l'intensité perçue (LUFS) de chaque canal d'une disposition,
 * ITU-R BS.1770-6, annexe 3, tableau 7 (pondération selon la position) :
 * 1,41 pour une enceinte à moins de 30° d'élévation et entre 60° et 120°
 * d'azimut (de part ou d'autre) ; 1,0 ailleurs — avant, centre, arrières
 * au-delà de 120°, hauteur ; 0 pour le LFE (exclu de la mesure) et pour un
 * canal qu'aucune enceinte ne déclare. 5.1 : `1, 1, 1, 0, 1.41, 1.41` (l'annexe 1,
 * tableau 3) ; 7.1 : latéraux à ±90° pesés 1,41, arrières à
 * ±135° pesés 1,0.
 */
export function loudnessWeights(
  layout: SpeakerLayoutName | readonly ISpeaker[],
): Float64Array {
  const out = new Float64Array(layoutChannels(layout));
  for (const s of resolveLayout(layout)) {
    if (s.lfe) continue;
    const az = Math.abs(normalizeAzimuth(s.azimuth));
    out[s.channel] =
      Math.abs(s.elevation ?? 0) < HEIGHT_ELEVATION && az >= 60 && az <= 120
        ? SURROUND_WEIGHT
        : 1;
  }
  return out;
}
