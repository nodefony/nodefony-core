/**
 * Vumètre à LED d'une tranche de console : deux colonnes (G, D) de segments,
 * verts jusqu'au niveau d'alignement (−18 dBFS, EBU R 68), ambre jusqu'à la
 * crête permise (−9 dBFS), rouges au-delà ; un segment de maintien de crête,
 * et un voyant d'écrêtage en tête.
 *
 * Le calcul de l'échelle est pur (testé dans Node) ; seul `paintLedMeter`
 * touche un canvas.
 */
import {
  ALIGNMENT_DBFS,
  METER_FLOOR_DBFS,
  PERMITTED_MAX_DBFS,
} from "../../model/units";
import type { ILevelFrame } from "./LevelFeed";

export interface ILedTheme {
  ok: string;
  warn: string;
  bad: string;
  /** Segment éteint. */
  off: string;
}

export const LED_THEME: Readonly<ILedTheme> = Object.freeze({
  ok: "#3ddc84",
  warn: "#ffc247",
  bad: "#ff4d4d",
  off: "#20242b",
});

export type LedZone = "ok" | "warn" | "bad";

/** Le niveau, en dBFS, à partir duquel le segment `index` (0 = en bas) s'allume. */
export function ledThreshold(
  index: number,
  count: number,
  floor = METER_FLOOR_DBFS,
): number {
  return floor + ((index + 1) / count) * (0 - floor);
}

/** La couleur d'un segment : celle de la zone où tombe son seuil. */
export function ledZone(thresholdDb: number): LedZone {
  if (thresholdDb > PERMITTED_MAX_DBFS) return "bad";
  return thresholdDb > ALIGNMENT_DBFS ? "warn" : "ok";
}

/** Nombre de segments allumés pour ce niveau. */
export function litSegments(
  db: number,
  count: number,
  floor = METER_FLOOR_DBFS,
): number {
  if (Number.isNaN(db) || db <= floor) return 0;
  return Math.min(count, Math.floor(((db - floor) / (0 - floor)) * count));
}

/**
 * Peint le vumètre dans tout le canvas. `frame` nul : tout éteint.
 *
 * @param segments - segments par colonne (30 : 2 dB chacun)
 */
export function paintLedMeter(
  g: CanvasRenderingContext2D,
  width: number,
  height: number,
  frame: ILevelFrame | null,
  segments = 30,
  theme: ILedTheme = LED_THEME,
): void {
  g.clearRect(0, 0, width, height);
  const gap = Math.max(1, Math.round(width * 0.12));
  const colW = Math.floor((width - gap) / 2);
  // La première rangée est le voyant d'écrêtage.
  const step = height / (segments + 1);
  const segH = Math.max(1, Math.floor(step) - 1);
  for (let c = 0; c < 2; c++) {
    const x = c * (colW + gap);
    g.fillStyle = frame?.clip === true ? theme.bad : theme.off;
    g.fillRect(x, 0, colW, segH);
    const lit =
      frame === null ? 0 : litSegments(frame.peak[c] ?? NaN, segments);
    const held =
      frame === null ? 0 : litSegments(frame.hold[c] ?? NaN, segments);
    for (let i = 0; i < segments; i++) {
      const on = i < lit || (held > 0 && i === held - 1);
      g.fillStyle = on ? theme[ledZone(ledThreshold(i, segments))] : theme.off;
      g.fillRect(x, Math.round(height - (i + 1) * step), colW, segH);
    }
  }
}
