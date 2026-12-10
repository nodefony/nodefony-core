/**
 * Le DESSIN de la fenêtre de placement, sur UN canvas 2D (ADR
 * `0034-media-contrat.md`, D14 ; nodefony-core#1098) : la tête vue de dessus
 * (crâne, nez vers l'avant, deux oreilles), le fond du mode d'écoute, les
 * palets des tranches.
 *
 * Règles des vumètres (`web/ui/MeterPainter.ts`) : le décor (tête, cercles,
 * graduations, enceintes), les enceintes ALLUMÉES de la paire active et les
 * vignettes des palets (pastille, initiale, nom) sont peints hors écran, une
 * fois par changement de taille, de mode, de disposition, de thème ou de
 * tranches (noms, couleurs, initiales — une PLACE qui change ne repeint
 * rien : c'est l'image). Une image n'est ensuite que des copies
 * (`drawImage`), un arc et quelques cercles : aucun texte, aucun objet créé.
 * Le peintre ne tourne jamais seul : on l'appelle quand quelque chose change.
 */
import {
  PLACEMENT_LABELS_FR,
  foldFront,
  placementGeometry,
  pointOf,
  prepareSpeakerRing,
  radiusOf,
  ringPair,
} from "../../../model/placement";
import type {
  IPlacementGeometry,
  IPlacementGeometryOptions,
  IPlacementLabels,
  IPlacementPoint,
  ISpeakerRing,
  PlacementBackdrop,
} from "../../../model/placement";
import { HEIGHT_ELEVATION, resolveLayout } from "../../../model/spatial";
import type { ISpeaker, ListeningMode } from "../../../model/spatial";

/** Les couleurs et la police de la fenêtre ; injectables, comme `IMeterTheme`. */
export interface IPlacementTheme {
  /** Repères écrits (« DEVANT », « 1 m »). */
  readonly text: string;
  /** Cercle de référence, arc avant. */
  readonly line: string;
  /** Cercles lointains, arc arrière, cercle des enceintes. */
  readonly faint: string;
  readonly head: string;
  readonly headLine: string;
  /** Pavé d'une enceinte, son trait, son code. */
  readonly speaker: string;
  readonly speakerLine: string;
  readonly speakerInk: string;
  /** Paire active, anneau du palet choisi. */
  readonly active: string;
  /** Code d'une enceinte allumée, initiale d'un palet. */
  readonly activeInk: string;
  /** Focus du clavier (plein, bord `active`). */
  readonly focus: string;
  /** Liseré qui détache un nom du fond. */
  readonly halo: string;
  readonly font: string;
}

/** Le thème sombre de la maquette validée. */
export const PLACEMENT_THEME: IPlacementTheme = Object.freeze({
  text: "rgb(255 255 255 / 0.5)",
  line: "rgb(255 255 255 / 0.3)",
  faint: "rgb(255 255 255 / 0.14)",
  head: "rgb(38 42 52)",
  headLine: "rgb(255 255 255 / 0.7)",
  speaker: "rgb(30 34 44)",
  speakerLine: "rgb(255 255 255 / 0.5)",
  speakerInk: "#ffffff",
  active: "#ffffff",
  activeInk: "#10131a",
  focus: "rgb(217 45 45)",
  halo: "rgb(6 8 14 / 0.75)",
  font: "system-ui, sans-serif",
});

/**
 * Lit le thème dans les variables CSS de l'application (une fois, au
 * montage) : `--media-place-active`, `--media-place-focus`, `--media-text`,
 * et la police de l'élément. Aucune n'est requise.
 */
export function readPlacementTheme(el: Element): IPlacementTheme {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) =>
    css.getPropertyValue(name).trim() || fallback;
  return {
    ...PLACEMENT_THEME,
    active: v("--media-place-active", PLACEMENT_THEME.active),
    focus: v("--media-place-focus", PLACEMENT_THEME.focus),
    text: v("--media-text", PLACEMENT_THEME.text),
    font: css.fontFamily || PLACEMENT_THEME.font,
  };
}

/** Ce que le peintre montre d'une tranche (sa place vient de l'image). */
export interface IPlacementSprite {
  readonly name: string;
  /** Couleur CSS de la pastille. */
  readonly color: string;
  /** Lettre de la pastille ; défaut : la première du nom. */
  readonly initial?: string | undefined;
}

/**
 * Une image. Les tableaux sont ceux de l'appelant, réutilisés, jamais copiés :
 * azimut et distance de chaque tranche, dans l'ordre de `setSources`.
 */
export interface IPlacementFrame {
  readonly azimuth: Float64Array;
  readonly distance: Float64Array;
  /** Tranches à dessiner (≤ la longueur des tableaux et des vignettes). */
  count: number;
  /** La tranche choisie (−1 : aucune). */
  selected: number;
  /** Le focus est sur le palet (clavier, ou survol si l'application le veut) : plein rouge, bord blanc. */
  focused: boolean;
  /** La tranche sous le pointeur (−1 : aucune) : un halo léger, rien ne bouge. */
  hovered: number;
  /** La place d'avant le geste (rond pointillé). */
  ghost: boolean;
  ghostAzimuth: number;
  ghostDistance: number;
}

export interface IPlacementPainterOptions {
  readonly theme?: IPlacementTheme | undefined;
  readonly labels?: IPlacementLabels | undefined;
  readonly geometry?: IPlacementGeometryOptions | undefined;
  /**
   * Densité de pixels la plus haute employée (défaut 2, comme les vumètres :
   * au-delà, le coût croît sans gain visible à cette taille de traits). À
   * rappeler par `resize()` quand `devicePixelRatio` change (zoom, écran).
   */
  readonly maxPixelRatio?: number | undefined;
}

export interface IPlacementPainter {
  /**
   * À rappeler quand la taille CSS du canvas ou `devicePixelRatio` change.
   * Même taille, même densité : rien n'est repeint. `false` : sans surface.
   */
  resize(): boolean;
  /** Le fond du mode. Disposition invalide : `SpatialError` (D11), rien ne change. */
  setMode(mode: ListeningMode): void;
  /**
   * Les vignettes des tranches, dans l'ordre des tableaux de l'image. Seuls
   * les noms, couleurs et initiales comptent : mêmes valeurs, rien n'est
   * repeint (une place se passe par l'image, jamais par ici).
   */
  setSources(sources: readonly IPlacementSprite[]): void;
  setTheme(theme: IPlacementTheme): void;
  /** La géométrie en service (`null` tant que le canvas n'a pas de surface). */
  readonly geometry: IPlacementGeometry | null;
  /** Les enceintes dessinées (la disposition, ou la paire stéréo ; vide au casque). */
  readonly speakers: readonly ISpeaker[];
  /** L'anneau préparé de ces enceintes (paire active, sans allocation). */
  readonly ring: ISpeakerRing;
  /** Une image. */
  paint(frame: IPlacementFrame): void;
}

/** La paire d'une stéréo, dessinée à ±30°. */
const STEREO_SPEAKERS: readonly ISpeaker[] = Object.freeze([
  { channel: 0, azimuth: -30, label: "L" },
  { channel: 1, azimuth: 30, label: "R" },
]);
const NO_SPEAKERS: readonly ISpeaker[] = Object.freeze([]);
const NO_DASH: number[] = [];
const RAD = Math.PI / 180;
const TAU = 2 * Math.PI;
/** Écart du premier LFE au nez (degrés) : il ne couvre ni le centre ni « DEVANT ». */
const LFE_AZIMUTH = 14;
const LFE_STEP = 24;
/** Marge, en px CSS, d'une copie du calque allumé : le trait du pavé n'est pas coupé. */
const LIT_MARGIN = 4;
/** Largeur la plus grande d'un nom, en corps de texte : au-delà, tronqué par « … ». */
const NAME_EMS = 9;

/** Une enceinte qui ne reçoit jamais rien du placement : LFE, ou haute. */
const silent = (s: ISpeaker): boolean =>
  s.lfe === true || Math.abs(s.elevation ?? 0) >= HEIGHT_ELEVATION;

export function createPlacementPainter(
  canvas: HTMLCanvasElement,
  options: IPlacementPainterOptions = {},
): IPlacementPainter | null {
  const g = canvas.getContext("2d", { alpha: true });
  const make = () => document.createElement("canvas");
  const back = make(); // décor
  const lit = make(); // enceintes allumées (sur enceintes seulement)
  const atlas = make(); // vignettes des palets
  const backG = back.getContext("2d");
  const litG = lit.getContext("2d");
  const atlasG = atlas.getContext("2d");
  if (g === null || backG === null || litG === null || atlasG === null)
    return null;

  const labels = options.labels ?? PLACEMENT_LABELS_FR;
  const maxRatio = Math.max(1, options.maxPixelRatio ?? 2);
  let theme = options.theme ?? PLACEMENT_THEME;
  let backdrop: PlacementBackdrop = "stereo";
  let speakers: readonly ISpeaker[] = STEREO_SPEAKERS;
  let ring: ISpeakerRing = prepareSpeakerRing(STEREO_SPEAKERS);
  let sprites: readonly IPlacementSprite[] = [];
  let geo: IPlacementGeometry | null = null;
  let cssW = 0;
  let cssH = 0;
  let dpr = 1;
  let decorDirty = true;
  let spritesDirty = true;

  // Positions des pavés d'enceinte (x, y, largeur, hauteur : centre et taille, px CSS).
  let boxes = new Float64Array(0);
  // Vignettes : ordonnée de la rangée, largeur du nom (normal, gras).
  let rowY = new Float64Array(0);
  let nameW = new Float64Array(0);
  let boldW = new Float64Array(0);
  let rowH = 0;
  let cell = 0;
  let nameX = 0;
  let boldX = 0;
  // Pointillés, calculés au décor : aucune liste créée par image.
  let ghostDash: number[] = NO_DASH;
  const pair = new Int32Array(2);
  const at: IPlacementPoint = { x: 0, y: 0 };

  const font = (weight: number, px: number) =>
    `${weight} ${px}px ${theme.font}`;
  /** Au pixel d'écran : une copie d'atlas tombe juste, rien n'est flou. */
  const snap = (v: number) => Math.round(v * dpr) / dpr;

  const size = (
    c: HTMLCanvasElement,
    cx: CanvasRenderingContext2D,
    w = cssW,
    h = cssH,
  ) => {
    c.width = Math.max(1, Math.round(w * dpr));
    c.height = Math.max(1, Math.round(h * dpr));
    cx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  /**
   * Centre d'un pavé d'enceinte. Un LFE à part, plus près de la tête ; une
   * enceinte haute à son azimut, en deçà du cercle : toutes deux en
   * pointillé, elles ne reçoivent rien du placement.
   */
  const placeBoxes = (geom: IPlacementGeometry) => {
    boxes = new Float64Array(speakers.length * 4);
    let lfe = 0;
    backG.font = font(800, geom.font);
    for (let i = 0; i < speakers.length; i++) {
      const s = speakers.at(i);
      if (s === undefined) continue;
      const isLfe = s.lfe === true;
      const az = isLfe ? LFE_AZIMUTH + LFE_STEP * lfe++ : s.azimuth;
      const r = isLfe
        ? geom.speakers * 0.66
        : silent(s)
          ? geom.speakers * 0.82
          : geom.speakers;
      const code = s.label ?? String(s.channel);
      const w = Math.max(
        geom.font * 2.7,
        backG.measureText(code).width + geom.font * 1.2,
      );
      boxes[i * 4] = geom.cx + r * Math.sin(az * RAD);
      boxes[i * 4 + 1] = geom.cy - r * Math.cos(az * RAD);
      boxes[i * 4 + 2] = w;
      boxes[i * 4 + 3] = geom.font * 1.75;
    }
  };

  const roundRect = (
    cx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
  ) => {
    cx.beginPath();
    cx.moveTo(x + r, y);
    cx.arcTo(x + w, y, x + w, y + h, r);
    cx.arcTo(x + w, y + h, x, y + h, r);
    cx.arcTo(x, y + h, x, y, r);
    cx.arcTo(x, y, x + w, y, r);
    cx.closePath();
  };

  const speakerBox = (
    cx: CanvasRenderingContext2D,
    geom: IPlacementGeometry,
    i: number,
    lit_: boolean,
  ) => {
    const s = speakers.at(i);
    if (s === undefined) return;
    const mute = silent(s);
    const x = boxes[i * 4] ?? 0;
    const y = boxes[i * 4 + 1] ?? 0;
    const w = boxes[i * 4 + 2] ?? 0;
    const h = boxes[i * 4 + 3] ?? 0;
    const fs = geom.font;
    roundRect(cx, x - w / 2, y - h / 2, w, h, fs * 0.45);
    cx.fillStyle = lit_ ? theme.active : theme.speaker;
    cx.fill();
    cx.lineWidth = Math.max(1.5, fs / 8);
    cx.strokeStyle = lit_
      ? theme.active
      : mute
        ? theme.faint
        : theme.speakerLine;
    cx.setLineDash(mute ? [fs / 3, fs / 4] : NO_DASH);
    cx.stroke();
    cx.setLineDash(NO_DASH);
    cx.font = font(800, fs);
    cx.textAlign = "center";
    cx.textBaseline = "middle";
    cx.fillStyle = lit_
      ? theme.activeInk
      : mute
        ? theme.text
        : theme.speakerInk;
    cx.fillText(s.label ?? String(s.channel), x, y + fs * 0.05);
  };

  const paintDecor = (geom: IPlacementGeometry) => {
    size(back, backG);
    // Le calque allumé ne sert que sur enceintes : ailleurs, un pixel.
    const speakersMode = backdrop === "speakers";
    if (speakersMode) size(lit, litG);
    else size(lit, litG, 1 / dpr, 1 / dpr);
    backG.clearRect(0, 0, cssW, cssH);
    if (speakersMode) litG.clearRect(0, 0, cssW, cssH);
    const { cx, cy, font: fs } = geom;
    const dash = [fs / 3, fs / 2];
    ghostDash = [fs / 4, fs / 4];
    backG.lineWidth = fs / 10;

    // ── Repères du mode ──
    if (backdrop === "hrtf") {
      const step = geom.maxDistance <= 4 ? 1 : geom.maxDistance <= 10 ? 2 : 5;
      backG.font = font(400, fs * 0.9);
      backG.textAlign = "left";
      backG.textBaseline = "alphabetic";
      for (let d = step; d <= geom.maxDistance + 1e-9; d += step) {
        const r = radiusOf(geom, d);
        backG.beginPath();
        backG.arc(cx, cy, r, 0, TAU);
        backG.strokeStyle = d === step ? theme.line : theme.faint;
        backG.setLineDash(dash);
        backG.stroke();
        backG.setLineDash(NO_DASH);
        backG.fillStyle = theme.text;
        backG.fillText(
          `${d} ${labels.metre}`,
          cx + r * Math.SQRT1_2 + fs * 0.4,
          cy + r * Math.SQRT1_2 + fs,
        );
      }
    } else if (backdrop === "stereo") {
      backG.beginPath();
      backG.arc(cx, cy, geom.ring, -Math.PI, 0);
      backG.strokeStyle = theme.line;
      backG.setLineDash(dash);
      backG.stroke();
      backG.setLineDash(NO_DASH);
      // L'arc avant seulement : deux enceintes ne rendent rien derrière (D14).
    } else {
      backG.beginPath();
      backG.arc(cx, cy, geom.speakers, 0, TAU);
      backG.strokeStyle = theme.faint;
      backG.stroke();
      backG.beginPath();
      backG.arc(cx, cy, geom.ring, 0, TAU);
      backG.strokeStyle = theme.line;
      backG.setLineDash(dash);
      backG.stroke();
      backG.setLineDash(NO_DASH);
    }

    // ── Tête : deux oreilles, le nez vers l'avant, le crâne ──
    const hr = geom.head;
    backG.lineWidth = Math.max(1.5, fs / 9);
    backG.strokeStyle = theme.headLine;
    backG.fillStyle = theme.faint;
    for (const side of [-1, 1]) {
      backG.beginPath();
      backG.ellipse(cx + side * hr, cy, hr * 0.22, hr * 0.38, 0, 0, TAU);
      backG.fill();
      backG.stroke();
    }
    backG.beginPath();
    backG.moveTo(cx - hr * 0.3, cy - hr * 0.9);
    backG.lineTo(cx, cy - hr * 1.38);
    backG.lineTo(cx + hr * 0.3, cy - hr * 0.9);
    backG.closePath();
    backG.fill();
    backG.stroke();
    backG.beginPath();
    backG.arc(cx, cy, hr, 0, TAU);
    backG.fillStyle = theme.head;
    backG.fill();
    backG.stroke();
    backG.font = font(700, fs * 0.9);
    backG.textAlign = "center";
    backG.textBaseline = "alphabetic";
    backG.fillStyle = theme.text;
    backG.fillText(labels.frontMark, cx, cy - hr * 1.38 - fs * 0.55);

    // ── Enceintes : éteintes au décor, allumées hors écran ──
    placeBoxes(geom);
    for (let i = 0; i < speakers.length; i++) {
      speakerBox(backG, geom, i, false);
      if (speakersMode) speakerBox(litG, geom, i, true);
    }
  };

  /** Le nom tel qu'affiché : tronqué par « … » au-delà de `max` px. */
  const fit = (name: string, max: number): string => {
    if (atlasG.measureText(name).width <= max) return name;
    const chars = Array.from(name);
    while (chars.length > 1) {
      chars.pop();
      const t = `${chars.join("").trimEnd()}…`;
      if (atlasG.measureText(t).width <= max) return t;
    }
    return "…";
  };

  const paintSprites = (geom: IPlacementGeometry) => {
    const fs = geom.font;
    const pr = geom.puck;
    const n = sprites.length;
    const halo = fs / 3;
    const maxName = fs * NAME_EMS;
    cell = Math.ceil(2 * pr + 4);
    rowH = Math.ceil(Math.max(cell, fs * 1.6 + halo));
    rowY = new Float64Array(n);
    nameW = new Float64Array(n);
    boldW = new Float64Array(n);
    const shown: string[] = [];
    let maxN = 0;
    let maxB = 0;
    for (let i = 0; i < n; i++) {
      atlasG.font = font(800, fs);
      const name = fit(sprites.at(i)?.name ?? "", maxName);
      shown.push(name);
      boldW[i] = Math.ceil(atlasG.measureText(name).width + halo * 2);
      atlasG.font = font(600, fs);
      nameW[i] = Math.ceil(atlasG.measureText(name).width + halo * 2);
      maxN = Math.max(maxN, nameW[i] ?? 0);
      maxB = Math.max(maxB, boldW[i] ?? 0);
      rowY[i] = i * rowH;
    }
    nameX = cell + 2;
    boldX = nameX + maxN + 2;
    atlas.width = Math.max(1, Math.ceil((boldX + maxB + 2) * dpr));
    atlas.height = Math.max(1, Math.ceil(n * rowH * dpr));
    atlasG.setTransform(dpr, 0, 0, dpr, 0, 0);
    atlasG.clearRect(0, 0, boldX + maxB + 2, n * rowH);
    atlasG.textBaseline = "middle";
    atlasG.lineJoin = "round";
    for (let i = 0; i < n; i++) {
      const s = sprites.at(i);
      if (s === undefined) continue;
      const y = (rowY[i] ?? 0) + rowH / 2;
      // Pastille et initiale.
      atlasG.beginPath();
      atlasG.arc(cell / 2, y, pr, 0, TAU);
      atlasG.fillStyle = s.color;
      atlasG.fill();
      atlasG.lineWidth = 1;
      atlasG.strokeStyle = "rgb(0 0 0 / 0.45)";
      atlasG.stroke();
      atlasG.font = font(800, fs);
      atlasG.textAlign = "center";
      atlasG.fillStyle = theme.activeInk;
      atlasG.fillText(
        s.initial ?? Array.from(s.name).at(0)?.toLocaleUpperCase() ?? "",
        cell / 2,
        y + fs * 0.05,
      );
      // Nom, normal puis gras, détaché du fond par un liseré.
      const name = shown.at(i) ?? "";
      atlasG.textAlign = "left";
      atlasG.lineWidth = halo;
      atlasG.strokeStyle = theme.halo;
      atlasG.fillStyle = theme.speakerInk;
      for (const [x, weight] of [
        [nameX, 600],
        [boldX, 800],
      ] as const) {
        atlasG.font = font(weight, fs);
        atlasG.strokeText(name, x + halo, y);
        atlasG.fillText(name, x + halo, y);
      }
    }
  };

  /** Copie une vignette (pastille ou nom) de l'atlas, coordonnées en px CSS. */
  const blit = (
    sx: number,
    sy: number,
    w: number,
    h: number,
    dx: number,
    dy: number,
  ) => {
    g.drawImage(
      atlas,
      sx * dpr,
      sy * dpr,
      w * dpr,
      h * dpr,
      snap(dx),
      snap(dy),
      w,
      h,
    );
  };

  const puck = (
    geom: IPlacementGeometry,
    i: number,
    azimuth: number,
    distance: number,
    chosen: boolean,
    focused: boolean,
  ) => {
    pointOf(geom, azimuth, distance, at);
    const fs = geom.font;
    const pr = geom.puck;
    const x = at.x;
    const y = at.y;
    if (chosen) {
      g.beginPath();
      if (focused) {
        g.arc(x, y, pr + fs * 0.62, 0, TAU);
        g.fillStyle = theme.focus;
        g.fill();
        g.lineWidth = fs * 0.16;
      } else {
        g.arc(x, y, pr + fs * 0.36, 0, TAU);
        g.lineWidth = fs * 0.2;
      }
      g.strokeStyle = theme.active;
      g.stroke();
    }
    const top = rowY[i] ?? 0;
    blit(0, top, cell, rowH, x - cell / 2, y - rowH / 2);
    // Le nom : de côté (gauche ou droite) ; dans l'axe, ou s'il ne tient pas
    // de côté, au-dessus (devant) ou au-dessous (derrière), ramené dans le
    // canvas — et de l'autre côté du palet s'il n'y tient pas.
    const w = (chosen ? boldW : nameW).at(i) ?? 0;
    const sx = chosen ? boldX : nameX;
    const off = pr + fs * (chosen ? 1.5 : 0.7) - fs / 3;
    const s = Math.sin(azimuth * RAD);
    const axis = Math.abs(s) < 0.22;
    let dx = s < 0 ? x - off - w : x + off;
    let dy = y - rowH / 2;
    if (axis || dx < 0 || dx + w > cssW) {
      const gap = pr + fs * (chosen ? 1.4 : 0.8);
      const up = Math.cos(azimuth * RAD) >= 0 ? -1 : 1;
      dx = Math.min(Math.max(x - w / 2, 0), Math.max(0, cssW - w));
      dy = y + up * gap - rowH / 2;
      if (dy < 0 || dy + rowH > cssH) dy = y - up * gap - rowH / 2;
    }
    blit(sx, top, w, rowH, dx, dy);
  };

  const sameSprites = (list: readonly IPlacementSprite[]): boolean => {
    if (list.length !== sprites.length) return false;
    for (let i = 0; i < list.length; i++) {
      const a = list.at(i);
      const b = sprites.at(i);
      if (
        a === undefined ||
        b === undefined ||
        a.name !== b.name ||
        a.color !== b.color ||
        a.initial !== b.initial
      )
        return false;
    }
    return true;
  };

  return {
    get geometry() {
      return geo;
    },
    get speakers() {
      return speakers;
    },
    get ring() {
      return ring;
    },
    resize() {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) {
        geo = null;
        return false;
      }
      const ratio =
        typeof devicePixelRatio === "number" && devicePixelRatio > 0
          ? Math.min(maxRatio, devicePixelRatio)
          : 1;
      // Même taille, même densité : rien à repeindre.
      if (
        geo !== null &&
        rect.width === cssW &&
        rect.height === cssH &&
        ratio === dpr
      )
        return true;
      cssW = rect.width;
      cssH = rect.height;
      dpr = ratio;
      geo = placementGeometry(cssW, cssH, backdrop, options.geometry);
      size(canvas, g);
      decorDirty = true;
      spritesDirty = true;
      return true;
    },
    setMode(mode) {
      // Vérifiée AVANT tout changement : un refus ne laisse rien à moitié.
      const next =
        mode.mode === "speakers"
          ? resolveLayout(mode.layout)
          : mode.mode === "stereo"
            ? STEREO_SPEAKERS
            : NO_SPEAKERS;
      if (mode.mode === backdrop && next === speakers) return;
      backdrop = mode.mode;
      speakers = next;
      ring = prepareSpeakerRing(next);
      if (geo !== null)
        geo = placementGeometry(cssW, cssH, backdrop, options.geometry);
      // Les vignettes ne dépendent pas du mode : seul le décor est repeint.
      decorDirty = true;
    },
    setSources(list) {
      if (sameSprites(list)) return;
      sprites = list.slice();
      spritesDirty = true;
    },
    setTheme(next) {
      theme = next;
      decorDirty = true;
      spritesDirty = true;
    },
    paint(frame) {
      const geom = geo;
      if (geom === null) return;
      if (decorDirty) {
        paintDecor(geom);
        decorDirty = false;
      }
      if (spritesDirty) {
        paintSprites(geom);
        spritesDirty = false;
      }
      g.globalAlpha = 1;
      g.clearRect(0, 0, cssW, cssH);
      g.drawImage(back, 0, 0, cssW, cssH);
      const n = Math.min(
        frame.count,
        sprites.length,
        frame.azimuth.length,
        frame.distance.length,
      );
      const sel =
        frame.selected >= 0 && frame.selected < n ? frame.selected : -1;
      // En stéréo, l'arc avant seulement : une place derrière se montre repliée.
      const stereo = backdrop === "stereo";

      // Paire active : l'arc entre les deux enceintes, puis les deux pavés allumés.
      if (backdrop === "speakers" && sel >= 0) {
        const k = ringPair(ring, frame.azimuth[sel] ?? 0, pair);
        if (k >= 0) {
          const span = ring.span[k] ?? 0;
          if (span < 360) {
            const from = ((ring.azimuth[k] ?? 0) - 90) * RAD;
            g.beginPath();
            g.arc(geom.cx, geom.cy, geom.speakers, from, from + span * RAD);
            g.lineWidth = geom.font / 3.2;
            g.lineCap = "round";
            g.strokeStyle = theme.active;
            g.stroke();
          }
          for (let p = 0; p < 2; p++) {
            const i = pair.at(p) ?? 0;
            const w = (boxes[i * 4 + 2] ?? 0) + LIT_MARGIN;
            const h = (boxes[i * 4 + 3] ?? 0) + LIT_MARGIN;
            const x = (boxes[i * 4] ?? 0) - w / 2;
            const y = (boxes[i * 4 + 1] ?? 0) - h / 2;
            g.drawImage(lit, x * dpr, y * dpr, w * dpr, h * dpr, x, y, w, h);
          }
        }
      }

      // Place d'avant le geste : un rond pointillé.
      if (frame.ghost) {
        const ga = frame.ghostAzimuth;
        pointOf(geom, stereo ? foldFront(ga) : ga, frame.ghostDistance, at);
        g.beginPath();
        g.arc(at.x, at.y, geom.puck * 0.8, 0, TAU);
        g.lineWidth = geom.font / 9;
        g.strokeStyle = theme.text;
        g.setLineDash(ghostDash);
        g.stroke();
        g.setLineDash(NO_DASH);
      }

      // Survol : un halo léger autour du palet visé (plus large sur la choisie).
      const hov = frame.hovered;
      if (hov >= 0 && hov < n) {
        const a = frame.azimuth[hov] ?? 0;
        pointOf(geom, stereo ? foldFront(a) : a, frame.distance[hov] ?? 0, at);
        g.beginPath();
        g.arc(
          at.x,
          at.y,
          geom.puck + geom.font * (hov === sel ? 0.85 : 0.36),
          0,
          TAU,
        );
        g.lineWidth = geom.font * 0.12;
        g.strokeStyle = theme.active;
        g.globalAlpha = 0.55;
        g.stroke();
        g.globalAlpha = 1;
      }

      // Les autres tranches, pâles ; la choisie par-dessus.
      g.globalAlpha = 0.5;
      for (let i = 0; i < n; i++) {
        if (i === sel) continue;
        const a = frame.azimuth[i] ?? 0;
        puck(
          geom,
          i,
          stereo ? foldFront(a) : a,
          frame.distance[i] ?? 0,
          false,
          false,
        );
      }
      g.globalAlpha = 1;
      if (sel >= 0) {
        const a = frame.azimuth[sel] ?? 0;
        puck(
          geom,
          sel,
          stereo ? foldFront(a) : a,
          frame.distance[sel] ?? 0,
          true,
          frame.focused,
        );
      }
    },
  };
}
