// La relecture des images de sortie d'un banc (countdown, sync) : chaque
// sortie du mélangeur, dans l'ordre, avec son instant de régie et ce qu'elle
// montre — le numéro d'image du fichier `numbered.mp4` (20 pavés : 10 bits et
// leur complément, un pavé mêlé ne se lit pas de travers), ou un aplat et
// son niveau.
import type { IFrameFeed } from "../../../src/web/mixer/index";
import { stageCanvas } from "./page";

export const RATE = 25;
export const CASE = 1 / RATE;
export const W = 640;
export const H = 360;
const COLS = 5;
const BW = W / COLS;
const BH = H / 4;
/** Écart de luminance entre pavés sous lequel l'image est un aplat. */
const FLAT = 2;

export interface IRead {
  /** Instant de régie de la sortie (s). */
  readonly t: number;
  /** Le numéro d'image lu ; -1 : un aplat (`level`) ; -2 : autre chose. */
  readonly n: number;
  /** La luminance moyenne des pavés (vert d'une image RGB, Y sinon). */
  readonly level: number;
}

/** Un canvas à la taille de la sortie, rempli d'un gris. */
export function flat(gray: number): HTMLCanvasElement {
  const c = stageCanvas(W, H);
  const g = c.getContext("2d");
  if (g === null) throw new Error("canvas 2D");
  const hex = gray.toString(16).padStart(2, "0");
  g.fillStyle = `#${hex}${hex}${hex}`;
  g.fillRect(0, 0, W, H);
  return c;
}

type Luma = (x: number, y: number) => number;
const lumaOf = (buf: Uint8Array, format: string, stride: number): Luma =>
  format.startsWith("RGB") || format.startsWith("BGR")
    ? (x, y) => buf[y * stride + x * 4 + 1] ?? 0
    : (x, y) => buf[y * stride + x] ?? 0;

function decode(luma: Luma): { n: number; level: number } {
  const v: number[] = [];
  let sum = 0;
  for (let b = 0; b < 20; b++) {
    const x0 = (b % COLS) * BW + BW / 2 - 16;
    const y0 = Math.floor(b / COLS) * BH + BH / 2 - 16;
    let s = 0;
    for (let j = 0; j < 32; j++)
      for (let i = 0; i < 32; i++) s += luma(x0 + i, y0 + j);
    v.push(s / 1024);
    sum += s / 1024;
  }
  const level = sum / 20;
  const lo = Math.min(...v);
  const hi = Math.max(...v);
  if (hi - lo < FLAT) return { n: -1, level };
  const mid = (lo + hi) / 2;
  let n = 0;
  for (let b = 0; b < 10; b++) {
    const one = (v[b] ?? 0) > mid;
    const not = (v[b + 10] ?? 0) > mid;
    if (one === not) return { n: -2, level };
    if (one) n |= 1 << b;
  }
  return { n, level };
}

/**
 * S'abonne à la sortie (répétitions comprises : une lecture par case) et
 * relit chaque image ; `stop` rend les lectures, dans l'ordre.
 */
export function reader(
  output: IFrameFeed,
  regieAt: (perfMs: number) => number,
): { stop(): Promise<IRead[]>; formats(): string[] } {
  const reads: IRead[] = [];
  const formats = new Set<string>();
  let reading = true;
  let chain = Promise.resolve();
  const off = output.subscribe(
    (frame, at) => {
      const format = frame.format ?? "aucun";
      formats.add(
        `${format} ${String(frame.codedWidth)}×${String(frame.codedHeight)}`,
      );
      if (!reading || frame.format === null || frame.displayWidth !== W) {
        frame.close();
        return;
      }
      const t = regieAt(at);
      const buf = new Uint8Array(frame.allocationSize());
      chain = chain.then(() =>
        frame
          .copyTo(buf)
          .then((layout) => {
            reads.push({
              t,
              ...decode(lumaOf(buf, format, layout[0]?.stride ?? W)),
            });
            return undefined;
          })
          .finally(() => frame.close()),
      );
    },
    { repeats: true },
  );
  return {
    async stop() {
      reading = false;
      await chain;
      off();
      return reads;
    },
    formats: () => [...formats],
  };
}
