/**
 * Le banc « bars » (ADR D19, étape 4), côté lanceur : relit par ffmpeg la
 * prise que la page a déposée, aux points et instants qu'elle a donnés.
 *
 * - Image : une image décodée de la mire seule et une du PLUGE seul, chaque
 *   point d'une zone unie comparé à son code (Y, Cb, Cr) ; l'écart permis est
 *   celui d'un encodeur H.264 sur une zone unie (±2 [A]). Le −2 % du PLUGE
 *   (Y 12) doit être là.
 * - Son : niveau efficace (RMS) de la voie droite, celui du sinus de crête
 *   −18,06 dBFS (UER R 68) ±0,3 dB — la crête, elle, dépend du bruit de
 *   quantification de l'AAC (Safari +0,75 dB, mesuré) ; la
 *   gauche coupée 250 ms ±10 ms toutes les 3 s ±10 ms (UER R 49), la droite
 *   jamais.
 */
import { execFileSync } from "node:child_process";

const run = (args, maxBuffer = 512 * 1024 * 1024) =>
  execFileSync("ffmpeg", ["-v", "error", ...args], { maxBuffer });

const frameAt = (file, t) =>
  run([
    "-ss",
    String(t),
    "-i",
    file,
    "-frames:v",
    "1",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "yuv420p",
    "-",
  ]);

const compare = (raw, points, w, h) => {
  const cOff = w * h;
  let max = 0;
  let worst = null;
  for (const p of points) {
    const c = (p.y >> 1) * (w / 2) + (p.x >> 1);
    const got = [raw[p.y * w + p.x], raw[cOff + c], raw[cOff + cOff / 4 + c]];
    const exp = [p.Y, p.Cb, p.Cr];
    for (let k = 0; k < 3; k++) {
      const d = Math.abs(got[k] - exp[k]);
      if (d > max) {
        max = d;
        worst = { x: p.x, y: p.y, expected: exp, read: got };
      }
    }
  }
  return { points: points.length, maxGap: max, worst };
};

export function checkBars(dir, result) {
  if (typeof result !== "object" || result?.toCheck === undefined) return null;
  const file = `${dir}/${result.file}`;
  const v = result.toCheck;
  const W = 1920;
  const H = 1080;
  const image = {
    bars: compare(frameAt(file, v.barsAt), v.barsPoints, W, H),
    pluge: compare(frameAt(file, v.plugeAt), v.plugePoints, W, H),
  };
  // Le son, décodé en flottants stéréo.
  const pcm = run([
    "-i",
    file,
    "-map",
    "0:a:0",
    "-f",
    "f32le",
    "-ac",
    "2",
    "-ar",
    "48000",
    "-",
  ]);
  const f = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4);
  const n = f.length / 2;
  let sumR = 0;
  // Les coupures de la gauche : fenêtres de 1 ms sous −60 dBFS efficaces.
  const ms = 48;
  const cuts = [];
  let from = -1;
  for (let i = 0; i + ms <= n; i += ms) {
    let s = 0;
    for (let k = i; k < i + ms; k++) {
      s += f[2 * k] ** 2;
      sumR += f[2 * k + 1] ** 2;
    }
    const quiet = 10 * Math.log10(s / ms + 1e-30) < -60;
    if (quiet && from < 0) from = i;
    if (!quiet && from >= 0) {
      cuts.push([from / 48000, i / 48000]);
      from = -1;
    }
  }
  // Les coupures entières (ni la première ni la dernière, rognées par la prise).
  const whole = cuts.filter(([a, b]) => a > 0.05 && b < n / 48000 - 0.05);
  const lengths = whole.map(([a, b]) => Math.round((b - a) * 1000));
  const periods = whole
    .slice(1)
    .map(([a], i) => Math.round((a - whole[i][0]) * 1000));
  // Sans la première et la dernière seconde (l'amorce et la fin de l'AAC).
  let edge = 0;
  for (let k = 0; k < 48000 && k < n; k++) edge += f[2 * k + 1] ** 2;
  for (let k = Math.max(0, n - 48000); k < n; k++) edge += f[2 * k + 1] ** 2;
  const rmsDb = 10 * Math.log10((sumR - edge) / Math.max(1, n - 96000));
  // Un sinus : efficace = crête / √2.
  const expDb = 20 * Math.log10(v.crest / Math.SQRT2);
  const sound = {
    rightRmsDb: Math.round(rmsDb * 100) / 100,
    expectedDb: Math.round(expDb * 100) / 100,
    leftCutsMs: lengths,
    periodsMs: periods,
  };
  const checks = {
    barsImage: image.bars.maxGap <= 2,
    plugeImage:
      image.pluge.maxGap <= 2 && v.plugePoints.some((p) => p.Y === 12),
    level: Math.abs(rmsDb - expDb) <= 0.3,
    cuts:
      lengths.length >= 2 &&
      lengths.every((l) => Math.abs(l - 250) <= 10) &&
      periods.every((p) => Math.abs(p - 3000) <= 10),
  };
  return {
    image,
    sound,
    checks,
    ok: Object.values(checks).every(Boolean),
  };
}
