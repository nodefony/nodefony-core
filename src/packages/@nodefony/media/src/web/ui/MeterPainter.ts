/**
 * Dessin du vumètre et du barre-graphe sur UN canvas 2D.
 *
 * Coût, pensé pour un Raspberry Pi 3B+ : le décor (échelles, étiquettes,
 * segments éteints) et les barres ALLUMÉES sont peints une fois, hors écran,
 * à chaque changement de taille. Une image n'est ensuite que des copies de
 * rectangles (`drawImage`) et quelques `fillRect` — aucun texte, aucun
 * dégradé, aucun objet créé. Une image qui tomberait sur les mêmes pixels que
 * la précédente (silence, son stable) ne touche pas au canvas.
 */
import type { IBandLayout } from "../../model/bands";
import {
  ALIGNMENT_DBFS,
  METER_FLOOR_DBFS,
  PERMITTED_MAX_DBFS,
  meterFraction,
} from "../../model/units";

/** Échelle du spectre : les bandes d'un programme vivent bien sous sa crête. */
export const SPECTRUM_TOP_DB = -12;
/** Le bas de l'échelle du barre-graphe, en dBFS. */
export const SPECTRUM_FLOOR_DB = -72;

/** Les couleurs CSS et la police du vumètre et du barre-graphe. */
export interface IMeterTheme {
  /** Vumètre jusqu'à −18 dBFS. */
  readonly ok: string;
  /** Vumètre de −18 à −9 dBFS. */
  readonly warn: string;
  /** Vumètre au-delà de −9 dBFS. */
  readonly bad: string;
  /** Teinte unique des bandes (une grandeur, donc une seule couleur). */
  readonly band: string;
  /** Segment éteint. */
  readonly off: string;
  /** Trait de maintien de crête. */
  readonly hold: string;
  /** Étiquettes et graduations. */
  readonly text: string;
  /** Lignes de l'échelle. */
  readonly grid: string;
  /** Famille de police CSS, sans taille. */
  readonly font: string;
}

/** Ce qu'une image affiche. Les tableaux sont ceux de l'appelant, jamais copiés. */
export interface IMeterFrame {
  /** Valeur efficace G, D, en dBFS (balistique déjà appliquée). */
  rms: Float32Array;
  /** Crête G, D. */
  peak: Float32Array;
  /** Crête maintenue G, D. */
  peakHold: Float32Array;
  /** Niveau des bandes, en dBFS. */
  bands: Float32Array;
  /** Crête maintenue des bandes, en dBFS. */
  bandHold: Float32Array;
}

/** Ce que dessine le peintre. */
export interface IMeterPainterOptions {
  /** Les bandes : celles de la mesure (`IMeterFeed.layout`). */
  readonly layout: IBandLayout;
  /** Couleurs et police. */
  readonly theme: IMeterTheme;
  /** Mini (barre du lecteur) : ni échelle ni étiquettes, pas de vumètre G/D. */
  readonly mini?: boolean | undefined;
  /** Hauteur d'un segment, en px CSS (0 : barres pleines). */
  readonly segmentPx?: number | undefined;
}

/** Le dessin du vumètre et du barre-graphe d'un lecteur sur un canvas. */
export interface IMeterPainter {
  /** À rappeler quand la taille CSS du canvas change. Rend `false` si le canvas est sans surface. */
  resize(): boolean;
  /**
   * Peint une image. Sans effet tant que `resize` n'a pas trouvé de surface,
   * ni quand elle donnerait les mêmes pixels que la précédente.
   */
  draw(frame: IMeterFrame): void;
  /** Décor seul (rien ne joue). */
  clear(): void;
}

interface IGeometry {
  w: number;
  h: number;
  top: number;
  plotH: number;
  /** Abscisse et largeur des deux barres du vumètre. */
  meterX: number[];
  meterW: number;
  /** Abscisse de la première bande, pas et largeur. */
  bandX: number;
  bandStep: number;
  bandW: number;
  holdH: number;
}

const LEVEL_MARKS = [0, -9, -18, -30, -40, -50, -60];
const SPECTRUM_MARKS = [-12, -24, -36, -48, -60, -72];

/**
 * Prépare le dessin ; `null` : pas de canvas 2D ici. Appeler `resize()` avant
 * la première image, puis `draw` depuis `IMeterFeed.subscribe`.
 */
export function createMeterPainter(
  canvas: HTMLCanvasElement,
  options: IMeterPainterOptions,
): IMeterPainter | null {
  const g = canvas.getContext("2d", { alpha: true, desynchronized: true });
  const make = () => document.createElement("canvas");
  const back = make(); // décor
  const lit = make(); // tout allumé
  const backG = back.getContext("2d");
  const litG = lit.getContext("2d");
  if (g === null || backG === null || litG === null) return null;

  const { layout, theme } = options;
  const mini = options.mini === true;
  let geo: IGeometry | null = null;
  /**
   * Les ordonnées peintes : valeur efficace, crête et maintien de G puis D,
   * puis niveau et maintien de chaque bande. Tout le dessin en découle.
   */
  const painted = new Int32Array(6 + 2 * layout.count);
  /** Le canvas ne porte pas `painted` (taille changée, décor seul) : tout repeindre. */
  let stale = true;
  // Contexte perdu puis rendu par le navigateur : le canvas revient vide.
  canvas.addEventListener("contextrestored", () => {
    stale = true;
  });

  const layoutGeometry = (w: number, h: number, dpr: number): IGeometry => {
    const px = (v: number) => Math.round(v * dpr);
    const fontPx = mini ? 0 : Math.max(10, Math.min(22, h / 11));
    const top = mini ? 0 : px(fontPx * 0.7);
    const bottom = mini ? 0 : px(fontPx * 1.6);
    const plotH = px(h) - top - bottom;
    const scaleW = mini ? 0 : px(fontPx * 2.4);
    const meterW = mini ? 0 : px(Math.max(8, Math.min(26, w * 0.035)));
    const meterGap = mini ? 0 : px(4);
    const meterX = [scaleW, scaleW + meterW + meterGap];
    const bandsFrom = mini
      ? 0
      : scaleW + 2 * meterW + meterGap + px(fontPx * 1.2) + scaleW;
    const room = px(w) - bandsFrom;
    const bandStep = room / layout.count;
    // 2 px d'écart entre deux barres voisines (repère de lecture).
    const bandW = Math.max(
      1,
      Math.floor(bandStep - Math.max(1, px(mini ? 1 : 2))),
    );
    return {
      w: px(w),
      h: px(h),
      top,
      plotH,
      meterX,
      meterW,
      bandX: bandsFrom,
      bandStep,
      bandW,
      holdH: Math.max(1, px(mini ? 1 : 2)),
    };
  };

  /** Ordonnée d'un niveau sur le tracé. */
  const yOf = (geom: IGeometry, db: number, floor: number, top: number) =>
    geom.top + Math.round((1 - meterFraction(db, floor, top)) * geom.plotH);

  const paintStatic = (geom: IGeometry, dpr: number) => {
    for (const c of [canvas, back, lit]) {
      c.width = geom.w;
      c.height = geom.h;
    }
    const seg = Math.round((options.segmentPx ?? 0) * dpr);

    // ── Barres allumées ──
    litG.clearRect(0, 0, geom.w, geom.h);
    const yAlign = yOf(geom, ALIGNMENT_DBFS, METER_FLOOR_DBFS, 0);
    const yMax = yOf(geom, PERMITTED_MAX_DBFS, METER_FLOOR_DBFS, 0);
    const bottom = geom.top + geom.plotH;
    for (const x of geom.meterX) {
      if (geom.meterW === 0) break;
      litG.fillStyle = theme.bad;
      litG.fillRect(x, geom.top, geom.meterW, yMax - geom.top);
      litG.fillStyle = theme.warn;
      litG.fillRect(x, yMax, geom.meterW, yAlign - yMax);
      litG.fillStyle = theme.ok;
      litG.fillRect(x, yAlign, geom.meterW, bottom - yAlign);
    }
    litG.fillStyle = theme.band;
    for (let b = 0; b < layout.count; b++)
      litG.fillRect(
        Math.round(geom.bandX + b * geom.bandStep),
        geom.top,
        geom.bandW,
        geom.plotH,
      );

    // ── Décor : mêmes barres, éteintes ──
    backG.clearRect(0, 0, geom.w, geom.h);
    backG.fillStyle = theme.off;
    for (const x of geom.meterX)
      if (geom.meterW > 0) backG.fillRect(x, geom.top, geom.meterW, geom.plotH);
    for (let b = 0; b < layout.count; b++)
      backG.fillRect(
        Math.round(geom.bandX + b * geom.bandStep),
        geom.top,
        geom.bandW,
        geom.plotH,
      );

    // Segments : des traits transparents, percés dans les deux calques.
    if (seg > 0) {
      for (const c of [litG, backG]) {
        c.globalCompositeOperation = "destination-out";
        for (let y = bottom - seg; y > geom.top; y -= seg)
          c.fillRect(0, y, geom.w, Math.max(1, Math.round(dpr)));
        c.globalCompositeOperation = "source-over";
      }
    }
    if (mini) return;

    // ── Échelles et étiquettes ──
    const fontPx = Math.round(geom.top / 0.7);
    backG.font = `600 ${fontPx}px ${theme.font}`;
    backG.fillStyle = theme.text;
    backG.textBaseline = "middle";
    backG.textAlign = "right";
    const firstMeter = geom.meterX[0] ?? 0;
    // Une graduation trop proche de la précédente n'est pas écrite.
    let lastY = -Infinity;
    for (const db of LEVEL_MARKS) {
      const y = yOf(geom, db, METER_FLOOR_DBFS, 0);
      if (y - lastY < fontPx * 1.05) continue;
      lastY = y;
      backG.fillText(String(db), firstMeter - Math.round(4 * dpr), y);
    }
    lastY = -Infinity;
    for (const db of SPECTRUM_MARKS) {
      const y = yOf(geom, db, SPECTRUM_FLOOR_DB, SPECTRUM_TOP_DB);
      backG.fillStyle = theme.grid;
      backG.fillRect(geom.bandX, y, geom.w - geom.bandX, 1);
      backG.fillStyle = theme.text;
      if (y - lastY < fontPx * 1.05) continue;
      lastY = y;
      backG.fillText(String(db), geom.bandX - Math.round(4 * dpr), y);
    }
    backG.textAlign = "center";
    backG.textBaseline = "alphabetic";
    const baseline = geom.h - Math.round(fontPx * 0.35);
    const sides = ["G", "D"];
    for (let i = 0; i < 2; i++)
      backG.fillText(
        sides[i] ?? "",
        (geom.meterX[i] ?? 0) + geom.meterW / 2,
        baseline,
      );
    // Une étiquette de bande sur N : elles ne doivent jamais se chevaucher.
    // En tiers d'octave, N est un multiple de 3 : les étiquettes tombent sur
    // les octaves (31, 63, 125 … 1k … 16k), repères que l'œil connaît.
    const widest = backG.measureText("500").width * 1.3;
    const group = layout.resolution === "third" ? 3 : 1;
    const every =
      Math.max(1, Math.ceil(widest / geom.bandStep / group)) * group;
    for (let b = 0; b < layout.count; b += every)
      backG.fillText(
        layout.labels[b] ?? "",
        geom.bandX + b * geom.bandStep + geom.bandW / 2,
        baseline,
      );
  };

  /** Note l'ordonnée `i` ; `true` si elle a bougé. */
  const moved = (i: number, y: number): boolean => {
    if (painted[i] === y) return false;
    painted[i] = y;
    return true;
  };
  /** Place l'image dans `painted` ; `false` : aucun pixel ne changerait. */
  const place = (geom: IGeometry, frame: IMeterFrame): boolean => {
    let changed = stale;
    stale = false;
    if (geom.meterW > 0)
      for (let c = 0; c < 2; c++) {
        const rms = frame.rms[c] ?? -Infinity;
        const peak = frame.peak[c] ?? -Infinity;
        const hold = frame.peakHold[c] ?? -Infinity;
        const at = 3 * c;
        if (moved(at, yOf(geom, rms, METER_FLOOR_DBFS, 0))) changed = true;
        if (moved(at + 1, yOf(geom, peak, METER_FLOOR_DBFS, 0))) changed = true;
        if (moved(at + 2, yOf(geom, hold, METER_FLOOR_DBFS, 0))) changed = true;
      }
    for (let b = 0; b < layout.count; b++) {
      const level = frame.bands[b] ?? -Infinity;
      // Une bande non mesurée n'a pas de maintien non plus.
      const hold =
        b < frame.bands.length ? (frame.bandHold[b] ?? -Infinity) : -Infinity;
      const at = 6 + 2 * b;
      if (moved(at, yOf(geom, level, SPECTRUM_FLOOR_DB, SPECTRUM_TOP_DB)))
        changed = true;
      if (moved(at + 1, yOf(geom, hold, SPECTRUM_FLOOR_DB, SPECTRUM_TOP_DB)))
        changed = true;
    }
    return changed;
  };

  /** Copie la part allumée d'une barre, du bas jusqu'au niveau. */
  const bar = (geom: IGeometry, x: number, w: number, y: number) => {
    const bottom = geom.top + geom.plotH;
    const h = bottom - y;
    if (h <= 0 || w <= 0) return;
    g.drawImage(lit, x, y, w, h, x, y, w, h);
  };

  return {
    resize() {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) {
        geo = null;
        return false;
      }
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      geo = layoutGeometry(rect.width, rect.height, dpr);
      stale = true;
      paintStatic(geo, dpr);
      g.drawImage(back, 0, 0);
      return true;
    },
    clear() {
      if (geo === null) return;
      stale = true;
      g.clearRect(0, 0, geo.w, geo.h);
      g.drawImage(back, 0, 0);
    },
    draw(frame) {
      const geom = geo;
      if (geom === null || !place(geom, frame)) return;
      g.clearRect(0, 0, geom.w, geom.h);
      g.drawImage(back, 0, 0);
      g.fillStyle = theme.hold;
      const bottom = geom.top + geom.plotH;
      const { meterW, holdH } = geom;
      if (meterW > 0) {
        for (let i = 0; i < 2; i++) {
          const x = geom.meterX[i] ?? 0;
          // Barre pleine = valeur efficace ; trait fin = crête ; trait clair = crête maintenue.
          bar(geom, x, meterW, painted[3 * i] ?? bottom);
          const yPeak = painted[3 * i + 1] ?? bottom;
          if (yPeak < bottom)
            g.drawImage(lit, x, yPeak, meterW, holdH, x, yPeak, meterW, holdH);
          const yHold = painted[3 * i + 2] ?? bottom;
          if (yHold < bottom) g.fillRect(x, yHold, meterW, holdH);
        }
      }
      for (let b = 0; b < layout.count; b++) {
        const x = Math.round(geom.bandX + b * geom.bandStep);
        bar(geom, x, geom.bandW, painted[6 + 2 * b] ?? bottom);
        const yHold = painted[7 + 2 * b] ?? bottom;
        if (yHold < bottom) g.fillRect(x, yHold, geom.bandW, holdH);
      }
    },
  };
}

/**
 * Lit le thème dans les variables CSS de l'application (une fois, au montage) :
 * `--media-ok`, `--media-warn`, `--media-bad`, `--media-band`, `--media-text`.
 * Aucune n'est requise : chacune a sa valeur par défaut.
 */
export function readTheme(el: Element): IMeterTheme {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) =>
    css.getPropertyValue(name).trim() || fallback;
  return {
    ok: v("--media-ok", "#6dffa8"),
    warn: v("--media-warn", "#ffc66d"),
    bad: v("--media-bad", "#ff9a9a"),
    band: v("--media-band", "#4d8dff"),
    off: "rgb(255 255 255 / 0.09)",
    hold: "#ffffff",
    text: v("--media-text", "#9fb0c6"),
    grid: "rgb(255 255 255 / 0.07)",
    font: css.fontFamily || "system-ui, sans-serif",
  };
}
