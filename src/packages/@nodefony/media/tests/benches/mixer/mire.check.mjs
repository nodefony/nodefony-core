/**
 * Le banc « mire » (ADR D19, étape 4), côté lanceur : relit par ffmpeg la
 * prise que la page a déposée, aux points et instants qu'elle a donnés.
 *
 * - Image : une image décodée de la mire seule et une du PLUGE seul, chaque
 *   point d'une zone unie comparé à son code (Y, Cb, Cr) ; l'écart permis est
 *   celui d'un encodeur H.264 sur une zone unie (±2 [A]). Le −2 % du PLUGE
 *   (Y 12) doit être là.
 * - Le plus bas Y de chaque image (`signalstats` YMIN) : sous 14 quand la mire
 *   ou le PLUGE est seul (son −2 %), à 15 ou plus pendant le fondu (le mélange
 *   rendu écrête sous le noir : c'est attendu, ADR D19).
 * - Son : crête de la voie droite à −18,06 dBFS (UER R 68) ±0,5 dB (AAC) ; la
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
        worst = { x: p.x, y: p.y, attendu: exp, lu: got };
      }
    }
  }
  return { points: points.length, ecartMax: max, pire: worst };
};

export function checkMire(dir, result) {
  if (typeof result !== "object" || result?.verifier === undefined) return null;
  const file = `${dir}/${result.fichier}`;
  const v = result.verifier;
  const W = 1920;
  const H = 1080;
  const image = {
    mire: compare(frameAt(file, v.mireAt), v.mirePoints, W, H),
    pluge: compare(frameAt(file, v.plugeAt), v.plugePoints, W, H),
  };
  // YMIN par image, rangé par phase.
  const meta = run([
    "-i",
    file,
    "-vf",
    "signalstats,metadata=print:key=lavfi.signalstats.YMIN:file=-",
    "-f",
    "null",
    "-",
  ]).toString();
  const ymin = { mire: [], fondu: [], pluge: [] };
  let t = null;
  for (const line of meta.split("\n")) {
    const m = /pts_time:([\d.]+)/.exec(line);
    if (m) t = Number(m[1]);
    const y = /YMIN=(\d+)/.exec(line);
    if (y && t !== null)
      for (const [k, [a, b]] of Object.entries(v.phases))
        if (t >= a && t <= b) ymin[k].push(Number(y[1]));
  }
  const span = (xs) =>
    xs.length === 0
      ? null
      : { n: xs.length, min: Math.min(...xs), max: Math.max(...xs) };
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
  let peakR = 0;
  // Les coupures de la gauche : fenêtres de 1 ms sous −60 dBFS efficaces.
  const ms = 48;
  const cuts = [];
  let from = -1;
  for (let i = 0; i + ms <= n; i += ms) {
    let s = 0;
    for (let k = i; k < i + ms; k++) {
      s += f[2 * k] ** 2;
      peakR = Math.max(peakR, Math.abs(f[2 * k + 1]));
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
  const peakDb = 20 * Math.log10(peakR);
  const expDb = 20 * Math.log10(v.crete);
  const son = {
    creteDroiteDb: Math.round(peakDb * 100) / 100,
    attenduDb: Math.round(expDb * 100) / 100,
    coupuresGaucheMs: lengths,
    periodesMs: periods,
  };
  const ok = {
    imageMire: image.mire.ecartMax <= 2,
    imagePluge:
      image.pluge.ecartMax <= 2 && v.plugePoints.some((p) => p.Y === 12),
    sousNoirSeul:
      (span(ymin.mire)?.max ?? 99) < 14 && (span(ymin.pluge)?.max ?? 99) < 14,
    fonduEcrete: (span(ymin.fondu)?.min ?? 0) >= 15,
    crete: Math.abs(peakDb - expDb) <= 0.5,
    coupures:
      lengths.length >= 2 &&
      lengths.every((l) => Math.abs(l - 250) <= 10) &&
      periods.every((p) => Math.abs(p - 3000) <= 10),
  };
  return {
    image,
    ymin: {
      mire: span(ymin.mire),
      fondu: span(ymin.fondu),
      pluge: span(ymin.pluge),
    },
    son,
    ok,
  };
}
