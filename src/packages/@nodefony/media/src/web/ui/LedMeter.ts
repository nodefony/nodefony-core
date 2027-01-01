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

/** Les couleurs CSS d'un vumètre à LED. */
export interface ILedTheme {
  /** Segments jusqu'à −18 dBFS. */
  readonly ok: string;
  /** Segments de −18 à −9 dBFS. */
  readonly warn: string;
  /** Segments au-delà de −9 dBFS, et le voyant d'écrêtage. */
  readonly bad: string;
  /** Segment éteint. */
  readonly off: string;
}

/** Les couleurs par défaut : vert, ambre, rouge sur fond sombre. */
export const LED_THEME: Readonly<ILedTheme> = Object.freeze({
  ok: "#3ddc84",
  warn: "#ffc247",
  bad: "#ff4d4d",
  off: "#20242b",
});

/** La zone d'un segment : sous l'alignement, sous la crête permise, au-delà. */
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
 * Colonnes d'un vumètre : 2 (gauche, droite) pour une tranche stéréo, 1 pour
 * une tranche mono — la plus forte des deux crêtes, parce que la balance peut
 * avoir déséquilibré G et D d'une source qui n'en a qu'un.
 */
export type MeterChannels = 1 | 2;

/** Ce que le dessin demande au canvas (un faux, en test). */
export type LedCanvas = Pick<
  CanvasRenderingContext2D,
  "clearRect" | "fillRect" | "fillStyle"
>;

/** Le niveau d'une colonne : son canal, ou le plus fort des deux en mono. */
const levelOf = (
  values: Float32Array,
  column: number,
  channels: MeterChannels,
): number =>
  channels === 1
    ? Math.max(values.at(0) ?? NaN, values.at(1) ?? NaN)
    : (values.at(column) ?? NaN);

/**
 * Ce que `paintLedMeter` dessinerait, réduit à un nombre : segments allumés,
 * segment de crête maintenue de chaque colonne, voyant d'écrêtage. Deux
 * images de même signature donnent le même dessin : ne pas repeindre. En
 * silence, ou sur un son stable, un vumètre ne touche plus son canvas — le
 * compositeur n'a rien à refaire (mesuré : fil GPU 22,5 → 5,6 ms par image).
 */
export function ledSignature(
  frame: ILevelFrame | null,
  segments: number,
  channels: MeterChannels = 2,
): number {
  if (frame === null) return -1;
  // Base `segments + 1` : chaque compte tient dans son « chiffre ».
  const base = segments + 1;
  let sig = frame.clip ? 1 : 0;
  for (let c = 0; c < channels; c++) {
    sig = sig * base + litSegments(levelOf(frame.peak, c, channels), segments);
    sig = sig * base + litSegments(levelOf(frame.hold, c, channels), segments);
  }
  return sig;
}

/**
 * Peint le vumètre dans tout le canvas. `frame` nul : tout éteint.
 *
 * @param segments - segments par colonne (30 : 2 dB chacun)
 * @param channels - colonnes : 2 (G, D) ou 1 (mono)
 */
export function paintLedMeter(
  g: LedCanvas,
  width: number,
  height: number,
  frame: ILevelFrame | null,
  segments = 30,
  theme: ILedTheme = LED_THEME,
  channels: MeterChannels = 2,
): void {
  g.clearRect(0, 0, width, height);
  // Écart franc entre G et D : deux colonnes, pas une barre.
  const gap = channels === 1 ? 0 : Math.max(1, Math.round(width * 0.16));
  const colW = Math.floor((width - gap) / channels);
  // La première rangée est le voyant d'écrêtage.
  const step = height / (segments + 1);
  const segH = Math.max(1, Math.floor(step) - 1);
  for (let c = 0; c < channels; c++) {
    const x = c * (colW + gap);
    g.fillStyle = frame?.clip === true ? theme.bad : theme.off;
    g.fillRect(x, 0, colW, segH);
    const lit =
      frame === null
        ? 0
        : litSegments(levelOf(frame.peak, c, channels), segments);
    const held =
      frame === null
        ? 0
        : litSegments(levelOf(frame.hold, c, channels), segments);
    for (let i = 0; i < segments; i++) {
      const on = i < lit || (held > 0 && i === held - 1);
      g.fillStyle = on ? theme[ledZone(ledThreshold(i, segments))] : theme.off;
      g.fillRect(x, Math.round(height - (i + 1) * step), colW, segH);
    }
  }
}
