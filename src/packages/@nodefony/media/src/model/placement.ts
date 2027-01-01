/**
 * La fenêtre de placement — la GÉOMÉTRIE, pure (ADR `0034-media-contrat.md`, D14,
 * « La fenêtre de placement » ; nodefony-core#1098). Aucun DOM : conversions
 * écran ↔ azimut et distance, proximité d'un palet, table du clavier et pas,
 * textes de position, paire active préparée, rangements. Le dessin et les
 * gestes vivent dans `web/spatial/ui/` et lisent ces fonctions.
 *
 * Repère de l'écran : vue de dessus, l'avant EN HAUT, la droite à droite ; x
 * vers la droite, y vers le bas (celui d'un canvas). Azimut de la lib : 0
 * devant, positif à droite (`model/spatial.ts`).
 */
import {
  REFERENCE_DISTANCE_M,
  SpatialError,
  isPlaneSpeaker,
  layoutPreset,
  normalizeAzimuth,
  rendersHeight,
} from "./spatial";
import type {
  ILayoutPresetOptions,
  ISourcePosition,
  ISpeaker,
  LayoutPreset,
  ListeningMode,
  SpeakerLayoutName,
} from "./spatial";

/** Le fond de la fenêtre : celui du mode d'écoute déclaré. */
export type PlacementBackdrop = ListeningMode["mode"];

const RAD = Math.PI / 180;

const clamp = (v: number, min: number, max: number): number =>
  v < min ? min : v > max ? max : v;

// ───────────────────────── Géométrie de l'écran ─────────────────────────

/** Réglages de la géométrie ; tous facultatifs. */
export interface IPlacementGeometryOptions {
  /** Facteur des textes et des palets (une TV regardée de loin : 1,2). Défaut : 1. */
  readonly textScale?: number | undefined;
  /** Distance la plus courte qu'un geste donne, en m. Défaut : 0,5 m. */
  readonly minDistance?: number | undefined;
  /** Distance la plus longue qu'un geste donne, en m ; au casque, le bord de la fenêtre. Défaut : 2,5 m. */
  readonly maxDistance?: number | undefined;
}

/** Bornes de distance par défaut d'un geste, en m. */
export const PLACEMENT_MIN_DISTANCE = 0.5;
/**
 * La plus longue distance d'un geste par défaut, en m : au casque, le bord de
 * la fenêtre.
 */
export const PLACEMENT_MAX_DISTANCE = 2.5;

/** Les bornes de distance d'un geste ou d'un pas du clavier, en m. */
export interface IPlacementLimits {
  /** La plus courte, en m (au moins 0,01). */
  readonly minDistance: number;
  /** La plus longue, en m (jamais moins que `minDistance`). */
  readonly maxDistance: number;
}

/** Les bornes résolues de réglages de géométrie (défauts posés, `min ≤ max`). */
export function placementLimits(
  options: IPlacementGeometryOptions = {},
): IPlacementLimits {
  const minDistance = Math.max(
    0.01,
    options.minDistance ?? PLACEMENT_MIN_DISTANCE,
  );
  return {
    minDistance,
    maxDistance: Math.max(
      minDistance,
      options.maxDistance ?? PLACEMENT_MAX_DISTANCE,
    ),
  };
}

/**
 * La géométrie d'une fenêtre, en px CSS, calculée à chaque changement de
 * taille ou de mode. Au casque, l'éloignement EST la distance (`metre` px par
 * mètre, depuis la tête). Sur enceintes et en stéréo, le palet tourne juste
 * à l'extérieur du cercle des enceintes (`ring`, la distance de référence) ;
 * au-delà, `metre` px par mètre, réglé pour que `maxDistance` tombe au bord :
 * toute distance de 1 m à `maxDistance` reste lisible, il ne passe jamais en
 * deçà du cercle.
 */
export interface IPlacementGeometry extends IPlacementLimits {
  /** Le mode d'écoute dessiné. */
  readonly backdrop: PlacementBackdrop;
  /** Largeur de la fenêtre, en px CSS. */
  readonly width: number;
  /** Hauteur de la fenêtre, en px CSS. */
  readonly height: number;
  /** Centre de la tête, en px CSS depuis la gauche. */
  readonly cx: number;
  /** Centre de la tête, en px CSS depuis le haut. */
  readonly cy: number;
  /** Côté du carré utile (le plus petit côté), en px CSS. */
  readonly side: number;
  /** Corps des textes, px. */
  readonly font: number;
  /** Rayon d'un palet, en px CSS. */
  readonly puck: number;
  /** Rayon du crâne, en px CSS. */
  readonly head: number;
  /** Rayon du cercle des enceintes, en px CSS (0 au casque). */
  readonly speakers: number;
  /** Rayon, en px CSS, d'une source à la distance de référence (1 m). */
  readonly ring: number;
  /** px par mètre. */
  readonly metre: number;
  /** Rayon le plus grand où se pose le centre d'un palet, en px CSS. */
  readonly edge: number;
}

/** Géométrie d'une fenêtre de `width` × `height` px CSS. */
export function placementGeometry(
  width: number,
  height: number,
  backdrop: PlacementBackdrop,
  options: IPlacementGeometryOptions = {},
): IPlacementGeometry {
  const side = Math.max(0, Math.min(width, height));
  const scale = options.textScale ?? 1;
  const font = clamp((side / 38) * scale, 9, 40);
  const puck = font * 1.1;
  const { minDistance, maxDistance } = placementLimits(options);
  const edge = Math.max(0, side / 2 - puck - font * 0.4);
  const head = side * 0.062;
  if (backdrop === "binaural") {
    const metre = edge / maxDistance;
    return {
      backdrop,
      width,
      height,
      cx: width / 2,
      cy: height / 2,
      side,
      font,
      puck,
      head,
      speakers: 0,
      ring: metre * REFERENCE_DISTANCE_M,
      metre,
      edge,
      minDistance,
      maxDistance,
    };
  }
  const speakers = side * 0.3;
  const ring = Math.min(edge, speakers + puck + font * 1.5);
  const beyond = maxDistance - REFERENCE_DISTANCE_M;
  return {
    backdrop,
    width,
    height,
    cx: width / 2,
    cy: height / 2,
    side,
    font,
    puck,
    head,
    speakers,
    ring,
    metre: beyond > 0 && edge > ring ? (edge - ring) / beyond : side * 0.07,
    edge,
    minDistance,
    maxDistance,
  };
}

/** Rayon, en px, où se dessine une source à `distance` m (borné à la fenêtre). */
export function radiusOf(geo: IPlacementGeometry, distance: number): number {
  const d = Number.isFinite(distance) ? distance : REFERENCE_DISTANCE_M;
  if (geo.backdrop === "binaural")
    return clamp(d * geo.metre, geo.minDistance * geo.metre, geo.edge);
  return clamp(
    geo.ring + Math.max(0, d - REFERENCE_DISTANCE_M) * geo.metre,
    geo.ring,
    Math.max(geo.ring, geo.edge),
  );
}

/** Un point de l'écran, réutilisable (aucune allocation sur le chemin chaud). */
export interface IPlacementPoint {
  /** px CSS, vers la droite. */
  x: number;
  /** px CSS, vers le bas. */
  y: number;
}

/** Point de l'écran d'une source ; écrit dans `out` et le rend. */
export function pointOf(
  geo: IPlacementGeometry,
  azimuth: number,
  distance: number,
  out: IPlacementPoint,
): IPlacementPoint {
  const r = radiusOf(geo, distance);
  const a = azimuth * RAD;
  out.x = geo.cx + r * Math.sin(a);
  out.y = geo.cy - r * Math.cos(a);
  return out;
}

/**
 * L'azimut que désigne un point de l'écran, en degrés, ]−180, 180]. En
 * stéréo, l'arc AVANT seulement : un point derrière se replie sur l'avant à
 * la même balance (135° donne 45°, comme {@link stereoPan}). Au centre exact : 0.
 */
export function azimuthAt(
  geo: IPlacementGeometry,
  x: number,
  y: number,
): number {
  const dx = x - geo.cx;
  const dy = geo.cy - y;
  if (dx === 0 && dy === 0) return 0;
  const a = normalizeAzimuth(Math.atan2(dx, dy) / RAD);
  return geo.backdrop === "stereo" ? foldFront(a) : a;
}

/**
 * L'azimut replié sur l'arc AVANT, à la même balance (`sin` inchangé) :
 * 135° → 45°, 180° → 0°, −120° → −60°. Ce que la stéréo montre et règle.
 */
export function foldFront(azimuth: number): number {
  const a = normalizeAzimuth(azimuth);
  return a > 90 ? 180 - a : a < -90 ? -180 - a : a;
}

/**
 * La distance que désigne un point, en m, bornée à `[minDistance,
 * maxDistance]` : l'inverse de {@link radiusOf}. Sur enceintes et en stéréo,
 * un point en deçà du cercle donne la distance de référence.
 */
export function distanceAt(
  geo: IPlacementGeometry,
  x: number,
  y: number,
): number {
  const r = Math.hypot(x - geo.cx, y - geo.cy);
  const metre = geo.metre > 0 ? geo.metre : 1;
  const d =
    geo.backdrop === "binaural"
      ? r / metre
      : REFERENCE_DISTANCE_M + Math.max(0, r - geo.ring) / metre;
  return clamp(d, geo.minDistance, geo.maxDistance);
}

/**
 * L'index du point le plus proche de `(x, y)` à moins de `radius` px, ou −1.
 * `prefer` (−1 : aucun) l'emporte s'il est à moins de `preferRadius` (défaut
 * `radius`) : le palet choisi passe devant un point pâle qu'il recouvre.
 * Une portée élargie (`radius` > `preferRadius`, pointeur imprécis) ne
 * prend jamais que le plus proche.
 */
export function nearestPoint(
  x: number,
  y: number,
  xs: Float64Array,
  ys: Float64Array,
  count: number,
  radius: number,
  prefer = -1,
  preferRadius = radius,
): number {
  const r2 = radius * radius;
  if (prefer >= 0 && prefer < count) {
    const dx = (xs[prefer] ?? 0) - x;
    const dy = (ys[prefer] ?? 0) - y;
    const p = Math.min(radius, preferRadius);
    if (dx * dx + dy * dy <= p * p) return prefer;
  }
  let best = -1;
  let least = r2;
  for (let i = 0; i < count; i++) {
    const dx = (xs[i] ?? 0) - x;
    const dy = (ys[i] ?? 0) - y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= least) {
      least = d2;
      best = i;
    }
  }
  return best;
}

/**
 * Les GROUPES de palets : un point à moins de `gap` px (le diamètre d'un
 * palet : ils se chevauchent) du PREMIER point d'un groupe d'avant lui
 * entre dans ce groupe — un groupe tient donc dans un palet autour de son
 * premier, jamais une chaîne qui s'étire (une rangée serrée fait des
 * paires, pas un seul groupe). `group[i]` reçoit le premier indice de son
 * groupe ; renvoie le nombre de groupes. Aucune allocation : les tableaux
 * de l'appelant (≥ `count`).
 */
export function groupPoints(
  xs: Float64Array,
  ys: Float64Array,
  count: number,
  gap: number,
  group: Int32Array,
): number {
  let groups = 0;
  for (let i = 0; i < count; i++) {
    group[i] = i;
    for (let r = 0; r < i; r++)
      if (
        group[r] === r &&
        Math.hypot((xs[i] ?? 0) - (xs[r] ?? 0), (ys[i] ?? 0) - (ys[r] ?? 0)) <
          gap
      ) {
        group[i] = r;
        break;
      }
    if (group[i] === i) groups++;
  }
  return groups;
}

// ───────────────────────── Paire active, sans allocation ─────────────────────────

/**
 * Les enceintes de placement d'une disposition (ni LFE, ni hautes), triées
 * par azimut, en tableaux typés : `index` renvoie à la disposition donnée.
 * Préparé une fois par disposition ; {@link ringPair} n'alloue rien.
 */
export interface ISpeakerRing {
  /** Nombre d'enceintes du cercle ; les tableaux ont cette longueur. */
  readonly size: number;
  /** Rang de chaque enceinte dans la disposition donnée. */
  readonly index: Int32Array;
  /** Azimut de chaque enceinte, en degrés, croissant. */
  readonly azimuth: Float64Array;
  /** Ouverture de l'arc i → i + 1, vers la droite, en degrés (360 pour une enceinte seule). */
  readonly span: Float64Array;
}

const clockwise = (from: number, to: number): number =>
  (((to - from) % 360) + 360) % 360;

/** Prépare l'anneau d'une disposition déjà vérifiée (`resolveLayout`). */
export function prepareSpeakerRing(
  speakers: readonly ISpeaker[],
): ISpeakerRing {
  let size = 0;
  for (const s of speakers) if (isPlaneSpeaker(s)) size++;
  const index = new Int32Array(size);
  const azimuth = new Float64Array(size);
  const span = new Float64Array(size);
  let n = 0;
  for (let i = 0; i < speakers.length; i++) {
    const s = speakers.at(i);
    if (s === undefined || !isPlaneSpeaker(s)) continue;
    // Tri par insertion : quelques enceintes, une fois par disposition.
    const az = normalizeAzimuth(s.azimuth);
    let j = n;
    while (j > 0 && (azimuth[j - 1] ?? 0) > az) {
      azimuth[j] = azimuth[j - 1] ?? 0;
      index[j] = index[j - 1] ?? 0;
      j--;
    }
    azimuth[j] = az;
    index[j] = i;
    n++;
  }
  for (let i = 0; i < size; i++)
    span[i] =
      size === 1
        ? 360
        : clockwise(azimuth[i] ?? 0, azimuth[(i + 1) % size] ?? 0);
  return { size, index, azimuth, span };
}

/**
 * La paire qui porte un azimut (la même que `activePair` du modèle) : écrit
 * dans `out` les index, dans la disposition, de l'enceinte qui ouvre l'arc
 * puis de celle qui le ferme (égaux pour une enceinte seule), et rend l'index
 * de l'arc dans l'anneau (−1 si l'anneau est vide).
 */
export function ringPair(
  ring: ISpeakerRing,
  azimuth: number,
  out: Int32Array,
): number {
  if (ring.size === 0) return -1;
  const az = normalizeAzimuth(azimuth);
  let k = 0;
  for (let i = 0; i < ring.size; i++)
    if (clockwise(ring.azimuth[i] ?? 0, az) <= (ring.span[i] ?? 0)) {
      k = i;
      break;
    }
  out[0] = ring.index[k] ?? 0;
  out[1] = ring.index[(k + 1) % ring.size] ?? 0;
  return k;
}

// ───────────────────────── Clavier ─────────────────────────

/**
 * Ce qu'une touche demande. `left`, `right` : azimut d'un pas ; `leftFine`,
 * `rightFine` : d'un pas fin ; `farther`, `closer` : distance ; `up`,
 * `down` : hauteur ; `front` : devant ; `previous`, `next` : une autre
 * tranche.
 */
export type PlacementAction =
  | "left"
  | "right"
  | "leftFine"
  | "rightFine"
  | "farther"
  | "closer"
  | "up"
  | "down"
  | "front"
  | "previous"
  | "next";

/**
 * Table touche → intention. Clé : la valeur de `KeyboardEvent.key`, précédée
 * de `Shift+` pour la touche Maj (`"Shift+ArrowLeft"`).
 */
export interface IPlacementKeymap {
  readonly [key: string]: PlacementAction | undefined;
}

/**
 * La table de D14 : ←/→ azimut (Maj : pas fin), ↑/↓ distance, Page
 * précédente/suivante hauteur, Origine devant. Une application la remplace
 * entière (une télécommande : ↑/↓ autre tranche, OK devant).
 */
export const DEFAULT_PLACEMENT_KEYMAP: IPlacementKeymap = Object.freeze({
  ArrowLeft: "left",
  ArrowRight: "right",
  "Shift+ArrowLeft": "leftFine",
  "Shift+ArrowRight": "rightFine",
  ArrowUp: "farther",
  ArrowDown: "closer",
  PageUp: "up",
  PageDown: "down",
  Home: "front",
});

/** L'intention d'une touche, ou `null`. Avec Maj, la clé `Shift+…` prime ; à défaut, la touche seule. */
export function placementKeyAction(
  keymap: IPlacementKeymap,
  key: string,
  shift: boolean,
): PlacementAction | null {
  if (shift) {
    const shifted = keymap[`Shift+${key}`];
    if (shifted !== undefined) return shifted;
  }
  return keymap[key] ?? null;
}

/** Les pas du clavier ; tous finis et strictement positifs (sinon `SpatialError` `option`). */
export interface IPlacementSteps {
  /** Degrés. Défaut : 5. */
  readonly azimuth: number;
  /** Degrés, avec Maj. Défaut : 1. */
  readonly fineAzimuth: number;
  /** Mètres. Défaut : 0,1. */
  readonly distance: number;
  /** Degrés. Défaut : 5. */
  readonly elevation: number;
  /** Grand pas d'un curseur (Page↑/Page↓), degrés. Défaut : 45. */
  readonly largeAzimuth: number;
  /** Grand pas d'un curseur, mètres. Défaut : 0,5. */
  readonly largeDistance: number;
  /** Grand pas d'un curseur, degrés. Défaut : 15. */
  readonly largeElevation: number;
}

const STEP_NAMES = [
  "azimuth",
  "fineAzimuth",
  "distance",
  "elevation",
  "largeAzimuth",
  "largeDistance",
  "largeElevation",
] as const;

/**
 * Les pas du clavier par défaut, en degrés et en mètres ({@link
 * placementSteps}).
 */
export const DEFAULT_PLACEMENT_STEPS: IPlacementSteps = Object.freeze({
  azimuth: 5,
  fineAzimuth: 1,
  distance: 0.1,
  elevation: 5,
  largeAzimuth: 45,
  largeDistance: 0.5,
  largeElevation: 15,
});

/**
 * Les pas résolus (défauts posés) et vérifiés : un pas nul, négatif ou non
 * fini ne ferait jamais avancer la valeur (ou la ferait reculer). Refus
 * {@link SpatialError} `option` (D11), qui nomme le pas fautif.
 */
export function placementSteps(
  steps: Partial<IPlacementSteps> = {},
): IPlacementSteps {
  const out: IPlacementSteps = { ...DEFAULT_PLACEMENT_STEPS, ...steps };
  for (const name of STEP_NAMES) {
    const v = out[name];
    if (!Number.isFinite(v) || v <= 0)
      throw new SpatialError("option", `pas ${name} invalide : ${v}`);
  }
  return out;
}

/** Une demande de déplacement, partielle, comme celle de `channel.place`. */
export interface IPlacementPatch {
  /** Degrés, 0 devant, positif à droite ; absent : inchangé. */
  readonly azimuth?: number | undefined;
  /** Degrés, −90 … +90 ; absente : inchangée. */
  readonly elevation?: number | undefined;
  /** Mètres ; absente : inchangée. */
  readonly distance?: number | undefined;
}

/** Bornes de la hauteur réglable : toute la sphère (le décodeur binaural de D22 la rend entière). */
export const PLACEMENT_MIN_ELEVATION = -90;
/** La hauteur la plus grande qu'on règle, en degrés : au zénith. */
export const PLACEMENT_MAX_ELEVATION = 90;

/**
 * La hauteur se règle-t-elle dans ce fond ? Au casque, et sur une
 * disposition d'enceintes qui la rend ({@link rendersHeight}, ADR D23 : 5.1,
 * 7.1) — `layout` absent, des enceintes ne la rendent pas. Ailleurs, elle
 * est grisée et GARDÉE.
 */
export const elevationActive = (
  backdrop: PlacementBackdrop,
  layout?: SpeakerLayoutName | readonly ISpeaker[],
): boolean =>
  backdrop === "binaural" ||
  (backdrop === "speakers" && layout !== undefined && rendersHeight(layout));

/** Le multiple de `step` suivant (sens +1) ou précédent (−1) : les pas tombent sur la grille. */
function snapStep(value: number, step: number, sign: 1 | -1): number {
  const q = value / step;
  const r = Math.round(q);
  // Déjà sur la grille (aux arrondis près) : un pas entier.
  if (Math.abs(q - r) < 1e-9) return (r + sign) * step;
  return (sign > 0 ? Math.ceil(q) : Math.floor(q)) * step;
}

const round = (v: number, digits: number): number => {
  const p = 10 ** digits;
  return Math.round(v * p) / p;
};

/**
 * Un pas vers `sign`, sur la grille, borné à `[min, max]` ; `null` s'il ne
 * va pas dans le sens demandé (borne atteinte). Une valeur hors bornes (une
 * distance de 5 m saisie au champ) y revient par le pas qui va dans le bon
 * sens, jamais par celui qui l'éloignerait.
 */
function towards(
  value: number,
  step: number,
  sign: 1 | -1,
  min: number,
  max: number,
): number | null {
  const from = Number.isFinite(value) ? value : sign > 0 ? min : max;
  const next = round(clamp(snapStep(from, step, sign), min, max), 6);
  return (next - from) * sign > 1e-9 ? next : null;
}

/**
 * Ce que change une intention du clavier (une demande partielle, à passer à
 * `channel.place`) ; `null` si elle ne change rien ici — une autre tranche
 * (`previous`, `next`, à l'appelant), une hauteur grisée, une borne atteinte.
 * L'azimut tourne en rond (en stéréo : replié d'abord sur l'arc avant
 * ({@link foldFront}), puis borné à ±90°) ; la distance reste dans
 * `[minDistance, maxDistance]`, la hauteur dans −90° … +90° (D22). `front` ne
 * touche que l'azimut : la distance et la hauteur (peut-être grisée) restent.
 * Pas invalides : {@link SpatialError} `option` ({@link placementSteps}).
 */
export function stepPlacement(
  action: PlacementAction,
  position: ISourcePosition,
  backdrop: PlacementBackdrop,
  steps: IPlacementSteps = DEFAULT_PLACEMENT_STEPS,
  limits: IPlacementLimits = placementLimits(),
  layout?: SpeakerLayoutName | readonly ISpeaker[],
): IPlacementPatch | null {
  const valid =
    steps === DEFAULT_PLACEMENT_STEPS ? steps : placementSteps(steps);
  switch (action) {
    case "left":
    case "right":
    case "leftFine":
    case "rightFine": {
      const fine = action === "leftFine" || action === "rightFine";
      const sign = action === "right" || action === "rightFine" ? 1 : -1;
      const step = fine ? valid.fineAzimuth : valid.azimuth;
      return azimuthStep(position.azimuth, step, sign, backdrop === "stereo");
    }
    case "farther":
    case "closer": {
      const sign = action === "farther" ? 1 : -1;
      const d = towards(
        position.distance,
        valid.distance,
        sign,
        limits.minDistance,
        limits.maxDistance,
      );
      return d === null ? null : { distance: d };
    }
    case "up":
    case "down": {
      if (!elevationActive(backdrop, layout)) return null;
      const e = towards(
        position.elevation,
        valid.elevation,
        action === "up" ? 1 : -1,
        PLACEMENT_MIN_ELEVATION,
        PLACEMENT_MAX_ELEVATION,
      );
      return e === null ? null : { elevation: e };
    }
    case "front":
      return normalizeAzimuth(position.azimuth) === 0 ? null : { azimuth: 0 };
    case "previous":
    case "next":
      break;
  }
  return null;
}

/**
 * La tranche voisine dans l'ordre donné, ou `null` au bout de la liste (la
 * touche reste alors à l'application : sortir de la fenêtre, remonter au
 * menu). Une tranche inconnue : la première.
 */
export function neighbourId(
  ids: readonly string[],
  selected: string,
  action: "previous" | "next",
): string | null {
  const i = ids.indexOf(selected);
  if (i < 0) return ids[0] ?? null;
  return ids[action === "next" ? i + 1 : i - 1] ?? null;
}

// ───────────────── Curseurs ARIA (motif slider de l'APG) ─────────────────

/** Le réglage que porte un curseur. */
export type PlacementAxis = "azimuth" | "distance" | "elevation";

/** Une touche d'un curseur, selon le motif slider de l'ARIA APG. */
export type PlacementSliderAction =
  | "decrease"
  | "increase"
  | "decreaseFine"
  | "increaseFine"
  | "decreaseLarge"
  | "increaseLarge"
  | "min"
  | "max";

/**
 * La touche d'un curseur : ←/↓ moins, →/↑ plus (Maj : pas fin, direction
 * seulement), Page↓/Page↑ grand pas, Origine/Fin les bornes ; `null` pour une
 * autre touche (elle reste à la page). Fixe : c'est le motif que les
 * lecteurs d'écran annoncent ; la table du PALET, elle, est remplaçable.
 */
export function sliderKeyAction(
  key: string,
  shift = false,
): PlacementSliderAction | null {
  switch (key) {
    case "ArrowLeft":
    case "ArrowDown":
      return shift ? "decreaseFine" : "decrease";
    case "ArrowRight":
    case "ArrowUp":
      return shift ? "increaseFine" : "increase";
    case "PageDown":
      return "decreaseLarge";
    case "PageUp":
      return "increaseLarge";
    case "Home":
      return "min";
    case "End":
      return "max";
    default:
      return null;
  }
}

/** Un pas d'azimut vers `sign`, sur la grille ; en stéréo replié puis borné à ±90°. */
function azimuthStep(
  azimuth: number,
  step: number,
  sign: 1 | -1,
  stereo: boolean,
): IPlacementPatch | null {
  const from = stereo ? foldFront(azimuth) : normalizeAzimuth(azimuth);
  let az = snapStep(from, step, sign);
  az = round(stereo ? clamp(az, -90, 90) : normalizeAzimuth(az), 6);
  return az === round(from, 6) ? null : { azimuth: az };
}

/**
 * Ce que change une touche sur le curseur `axis` ; `null` si rien (borne
 * atteinte, hauteur grisée). Les bornes : celles annoncées par
 * `aria-valuemin/max` — en stéréo ±90° ; sur un cercle (casque, enceintes),
 * qui n'a pas de bornes, Origine ramène devant (0°) et Fin derrière (180°). Pas
 * invalides : {@link SpatialError} `option`.
 */
export function stepSlider(
  axis: PlacementAxis,
  action: PlacementSliderAction,
  position: ISourcePosition,
  backdrop: PlacementBackdrop,
  steps: IPlacementSteps = DEFAULT_PLACEMENT_STEPS,
  limits: IPlacementLimits = placementLimits(),
  layout?: SpeakerLayoutName | readonly ISpeaker[],
): IPlacementPatch | null {
  const valid =
    steps === DEFAULT_PLACEMENT_STEPS ? steps : placementSteps(steps);
  const sign: 1 | -1 =
    action === "increase" ||
    action === "increaseFine" ||
    action === "increaseLarge" ||
    action === "max"
      ? 1
      : -1;
  const large = action === "decreaseLarge" || action === "increaseLarge";
  const bound = action === "min" || action === "max";
  if (axis === "azimuth") {
    const stereo = backdrop === "stereo";
    if (bound) {
      // Sur un cercle, Origine ramène devant (comme sur le palet), Fin derrière.
      const to = stereo ? 90 * sign : sign > 0 ? 180 : 0;
      const from = stereo
        ? foldFront(position.azimuth)
        : normalizeAzimuth(position.azimuth);
      return round(from, 6) === to ? null : { azimuth: to };
    }
    const fine = action === "decreaseFine" || action === "increaseFine";
    const step = large
      ? valid.largeAzimuth
      : fine
        ? valid.fineAzimuth
        : valid.azimuth;
    return azimuthStep(position.azimuth, step, sign, stereo);
  }
  if (axis === "elevation" && !elevationActive(backdrop, layout)) return null;
  const min =
    axis === "distance" ? limits.minDistance : PLACEMENT_MIN_ELEVATION;
  const max =
    axis === "distance" ? limits.maxDistance : PLACEMENT_MAX_ELEVATION;
  const value = axis === "distance" ? position.distance : position.elevation;
  let next: number | null;
  if (bound) {
    const to = sign > 0 ? max : min;
    next = Number.isFinite(value) && round(value, 6) === to ? null : to;
  } else {
    const step =
      axis === "distance"
        ? large
          ? valid.largeDistance
          : valid.distance
        : large
          ? valid.largeElevation
          : valid.elevation;
    next = towards(value, step, sign, min, max);
  }
  if (next === null) return null;
  return axis === "distance" ? { distance: next } : { elevation: next };
}

// ───────────────── Pointeurs imprécis ─────────────────

/** Réglages du glisser pour un pointeur imprécis (télécommande gyroscopique, tremblement). */
export interface IPlacementGrip {
  /**
   * Portée de prise, en px CSS, autour de chaque palet : jamais moins que le
   * palet lui-même (défaut 0 : la portée ordinaire). Seul le plus proche est
   * pris.
   */
  readonly grabRadius: number;
  /** Aimant du glisser, en degrés : l'azimut émis tombe sur ses multiples (0 : aucun). */
  readonly snapDegrees: number;
}

/** Le glisser d'une souris ou d'un doigt : ni prise élargie, ni aimant. */
export const DEFAULT_PLACEMENT_GRIP: IPlacementGrip = Object.freeze({
  grabRadius: 0,
  snapDegrees: 0,
});

/** Les réglages résolus et vérifiés : négatif ou non fini, {@link SpatialError} `option`. */
export function placementGrip(
  grip: Partial<IPlacementGrip> = {},
): IPlacementGrip {
  const out: IPlacementGrip = { ...DEFAULT_PLACEMENT_GRIP, ...grip };
  for (const name of ["grabRadius", "snapDegrees"] as const) {
    const v = out[name];
    if (!Number.isFinite(v) || v < 0)
      throw new SpatialError("option", `${name} invalide : ${v}`);
  }
  return out;
}

/** L'azimut aimanté : multiple de `snap` le plus proche (0 : au degré), dans ]−180, 180]. */
export function snapAzimuth(azimuth: number, snap: number): number {
  const az = snap > 0 ? Math.round(azimuth / snap) * snap : Math.round(azimuth);
  const out = round(normalizeAzimuth(az), 6);
  return out === 0 ? 0 : out; // jamais −0
}

// ───────────────────────── Textes ─────────────────────────

/** Les libellés de la fenêtre, remplaçables (une autre langue, un autre usage). */
export interface IPlacementLabels {
  /** La source est devant. */
  readonly front: string;
  /** La source est derrière. */
  readonly behind: string;
  /** Suit l'angle : « 30° à gauche ». */
  readonly left: string;
  /** Suit l'angle : « 30° à droite ». */
  readonly right: string;
  /** Suit la hauteur, au-dessus de l'oreille. */
  readonly above: string;
  /** Suit la hauteur, en dessous de l'oreille. */
  readonly below: string;
  /** Hauteur nulle. */
  readonly earLevel: string;
  /** Unité de distance. */
  readonly metre: string;
  /** Séparateur décimal. */
  readonly decimal: string;
  /** « entre A et B » : la paire d'enceintes qui porte la source. */
  readonly between: string;
  /** Le « et » de « entre A et B ». */
  readonly and: string;
  /** Repère peint au-dessus du nez. */
  readonly frontMark: string;
  /** Noms accessibles des trois curseurs (posés si l'élément n'en a aucun). */
  readonly azimuthName: string;
  /** Nom accessible du curseur de distance. */
  readonly distanceName: string;
  /** Nom accessible du curseur de hauteur. */
  readonly elevationName: string;
  /**
   * Noms des enceintes dans une phrase (`aria-valuetext`), par code (`label`
   * de la disposition) ; une clé `disposition/code` (`"5.1/SL"`) prime pour
   * une disposition nommée. À défaut, le code.
   */
  readonly speakers: Readonly<Partial<Record<string, string>>>;
  /**
   * Noms PEINTS sur les pavés (option `speakerLabels: "name"` du peintre),
   * mêmes clés que `speakers` ; `\n` passe à la ligne. À défaut, le code.
   */
  readonly speakerMarks?: Readonly<Partial<Record<string, string>>> | undefined;
  /**
   * Plusieurs tranches au même endroit (palets confondus) : « {name} et
   * {n} autres au même endroit » ; `crowdOne` pour une seule autre. À
   * défaut, rien n'est dit.
   */
  readonly crowd?: string | undefined;
  /** Pour une seule autre tranche (`{name}`). */
  readonly crowdOne?: string | undefined;
}

/**
 * Les libellés français. Pour une autre langue, donner un objet de même forme.
 */
export const PLACEMENT_LABELS_FR: IPlacementLabels = Object.freeze({
  front: "devant",
  behind: "derrière",
  left: "à gauche",
  right: "à droite",
  above: "au-dessus",
  below: "en dessous",
  earLevel: "à hauteur d'oreille",
  metre: "m",
  decimal: ",",
  between: "entre",
  and: "et",
  frontMark: "DEVANT",
  azimuthName: "Direction",
  distanceName: "Distance",
  elevationName: "Hauteur",
  crowd: "{name} et {n} autres au même endroit",
  crowdOne: "{name} et une autre au même endroit",
  speakers: Object.freeze({
    L: "avant gauche",
    R: "avant droit",
    C: "centre",
    LFE: "caisson de graves",
    SL: "latéral gauche",
    SR: "latéral droit",
    "5.1/SL": "surround gauche",
    "5.1/SR": "surround droit",
    BL: "arrière gauche",
    BR: "arrière droit",
    TFL: "hauteur avant gauche",
    TFR: "hauteur avant droit",
    TBL: "hauteur arrière gauche",
    TBR: "hauteur arrière droit",
  }),
  speakerMarks: Object.freeze({
    L: "Avant\ngauche",
    R: "Avant\ndroit",
    C: "Centre",
    LFE: "Caisson",
    SL: "Latéral\ngauche",
    SR: "Latéral\ndroit",
    "5.1/SL": "Surround\ngauche",
    "5.1/SR": "Surround\ndroit",
    BL: "Arrière\ngauche",
    BR: "Arrière\ndroit",
    TFL: "Hauteur\navant gauche",
    TFR: "Hauteur\navant droit",
    TBL: "Hauteur\narrière gauche",
    TBR: "Hauteur\narrière droit",
  }),
});

const decimals = (v: number, digits: number, sep: string): string => {
  const t = v.toFixed(digits);
  return sep === "." ? t : t.replace(".", sep);
};

/** « 30° à droite », « devant », « derrière » (au degré). */
export function azimuthText(azimuth: number, labels: IPlacementLabels): string {
  const a = Math.round(normalizeAzimuth(azimuth));
  if (a === 0) return labels.front;
  if (Math.abs(a) === 180) return labels.behind;
  return `${Math.abs(a)}° ${a > 0 ? labels.right : labels.left}`;
}

/** « 1,5 m » (au décimètre). */
export function distanceText(
  distance: number,
  labels: IPlacementLabels,
): string {
  return `${decimals(Number.isFinite(distance) ? distance : 0, 1, labels.decimal)} ${labels.metre}`;
}

/** « 10° au-dessus », « à hauteur d'oreille » (au degré). */
export function elevationText(
  elevation: number,
  labels: IPlacementLabels,
): string {
  const e = Math.round(Number.isFinite(elevation) ? elevation : 0);
  if (e === 0) return labels.earLevel;
  return `${Math.abs(e)}° ${e > 0 ? labels.above : labels.below}`;
}

const speakerIn = (
  table: Readonly<Partial<Record<string, string>>> | undefined,
  speaker: ISpeaker,
  layout: string,
): string => {
  const code = speaker.label ?? String(speaker.channel);
  return table?.[`${layout}/${code}`] ?? table?.[code] ?? code;
};

/**
 * Nom d'une enceinte dans une phrase : la table des libellés (la clé
 * `disposition/code` d'abord, pour une disposition nommée), sinon son code,
 * sinon son canal.
 */
export const speakerName = (
  speaker: ISpeaker,
  labels: IPlacementLabels,
  layout = "",
): string => speakerIn(labels.speakers, speaker, layout);

/** Nom peint sur le pavé d'une enceinte (`speakerMarks`, mêmes règles) ; `\n` : à la ligne. */
export const speakerMark = (
  speaker: ISpeaker,
  labels: IPlacementLabels,
  layout = "",
): string => speakerIn(labels.speakerMarks, speaker, layout);

/**
 * La position en clair, pour `aria-valuetext` : « 30° à droite, 1,5 m » ;
 * avec la paire qui la porte sur enceintes : « …, entre avant droit et
 * latéral droit » (une enceinte seule : son nom ; `layout` : le nom de la
 * disposition, pour ses clés `disposition/code`).
 */
export function placementText(
  position: ISourcePosition,
  labels: IPlacementLabels,
  pair?: readonly [ISpeaker, ISpeaker],
  layout = "",
): string {
  const where = `${azimuthText(position.azimuth, labels)}, ${distanceText(position.distance, labels)}`;
  if (pair === undefined) return where;
  const [a, b] = pair;
  const name = (s: ISpeaker) => speakerName(s, labels, layout);
  if (a === b || a.channel === b.channel) return `${where}, ${name(a)}`;
  return `${where}, ${labels.between} ${name(a)} ${labels.and} ${name(b)}`;
}

/**
 * « Basse et 10 autres au même endroit » : `others` tranches partagent la
 * place de `name` (voir {@link groupPoints}). Aucune autre, ou pas de
 * phrase dans les libellés : "".
 */
export function crowdText(
  name: string,
  others: number,
  labels: IPlacementLabels,
): string {
  const t = others === 1 ? (labels.crowdOne ?? labels.crowd) : labels.crowd;
  if (others < 1 || t === undefined) return "";
  return t.replace("{name}", name).replace("{n}", String(others));
}

// ───────────────────────── Rangements ─────────────────────────

/**
 * Range d'un geste toutes les tranches placées (le bouton « Ligne », « Arc »,
 * « Cercle » de l'application) : les positions de {@link layoutPreset}, dans
 * l'ordre donné, chaque tranche GARDANT sa hauteur (peut-être grisée sur
 * enceintes). La console les applique (`channel.place`) : la fonction ne
 * fait que calculer.
 */
export function arrangePlacement(
  preset: LayoutPreset,
  current: readonly ISourcePosition[],
  options: ILayoutPresetOptions = {},
): ISourcePosition[] {
  const placed = layoutPreset(preset, current.length, options);
  const out: ISourcePosition[] = [];
  for (let i = 0; i < placed.length; i++) {
    const p = placed.at(i);
    if (p === undefined) continue;
    out.push({
      azimuth: p.azimuth,
      elevation: current.at(i)?.elevation ?? 0,
      distance: p.distance,
    });
  }
  return out;
}
