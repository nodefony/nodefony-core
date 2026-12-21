/**
 * Le banc « synchro » (ADR D19, étape 5), côté lanceur : relit par ffmpeg la
 * prise d'une amorce que la page a déposée, et mesure l'écart image/son du
 * repère — le début du blip moins la date de l'image du flash.
 *
 * - Image : la luminance moyenne de chaque image décodée et sa date
 *   (`ffprobe`, `pts_time`). Le flash : les images au-dessus de Y 200 — UNE
 *   seule est attendue, longue d'une case, suivie du noir.
 * - Son : les échantillons décodés de la voie gauche, calés sur la même
 *   échelle de temps par la date du premier (`ffprobe`, `pts_time` — l'amorce
 *   du codeur AAC, retirée par la liste de montage, ne tombe pas à 0 : 2 ms
 *   d'erreur sinon, mesuré). Deux estimateurs du début du blip, qui doivent
 *   s'accorder : (A) le filtre adapté — la position où un 1 kHz d'une case
 *   ressemble le plus au signal ; (B) le premier échantillon au-dessus de la
 *   demi-crête, moins les 83 µs qu'un sinus met à l'atteindre.
 * - Verdict : l'écart (A) entre −5 ms (son en avance) et +15 ms (son en
 *   retard) — la tolérance d'un étage de la chaîne, UER R 37 ; le silence
 *   (< −60 dBFS efficaces) hors du blip ; la crête du blip à −18,06 dBFS
 *   (UER R 68) ± 1,5 dB [A : la marge d'un codeur AAC sur 40 ms].
 * - Annulée : ni flash ni blip dans la prise.
 */
import { execFileSync } from "node:child_process";

const BIG = 512 * 1024 * 1024;
const ffmpeg = (args) =>
  execFileSync("ffmpeg", ["-v", "error", ...args], { maxBuffer: BIG });
const ffprobe = (args) =>
  execFileSync("ffprobe", ["-v", "error", ...args], { maxBuffer: BIG })
    .toString()
    .trim();
const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
const db = (x) => round(20 * Math.log10(x + 1e-30), 1);

const TW = 32;
const TH = 18;

export function checkSynchro(dir, result) {
  if (typeof result !== "object" || result?.verifier === undefined) return null;
  const file = `${dir}/${result.fichier}`;
  const { attendu, rate } = result.verifier;
  // ── L'image : date et luminance moyenne de chaque image ──
  const pts = ffprobe([
    "-select_streams",
    "v:0",
    "-show_entries",
    "frame=pts_time",
    "-of",
    "csv=p=0",
    file,
  ])
    .split("\n")
    .map(Number);
  const raw = ffmpeg([
    "-i",
    file,
    "-map",
    "0:v:0",
    "-vf",
    `scale=${TW}:${TH},format=gray`,
    "-fps_mode",
    "passthrough",
    "-f",
    "rawvideo",
    "-",
  ]);
  const frames = raw.length / (TW * TH);
  const luma = [];
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let k = 0; k < TW * TH; k++) s += raw[i * TW * TH + k];
    luma.push(s / (TW * TH));
  }
  const flashes = luma.flatMap((y, i) => (y > 200 ? [i] : []));
  // ── Le son : mono, à sa fréquence, calé sur le temps du fichier ──
  const sr = Number(
    ffprobe([
      "-select_streams",
      "a:0",
      "-show_entries",
      "stream=sample_rate",
      "-of",
      "csv=p=0",
      file,
    ]),
  );
  // La date du premier échantillon décodé (l'amorce du codeur AAC retirée
  // par la liste de montage : elle ne tombe pas à 0).
  const t0 = Number(
    ffprobe([
      "-select_streams",
      "a:0",
      "-show_entries",
      "frame=pts_time",
      // Les premiers paquets sont l'amorce : aucune image décodée avant le 3ᵉ.
      "-read_intervals",
      "%+#8",
      "-of",
      "csv=p=0",
      file,
    ]).split("\n")[0],
  );
  // La voie gauche seule (les deux sont identiques ; un mélange en mono
  // changerait le niveau).
  const pcm = ffmpeg([
    "-i",
    file,
    "-map",
    "0:a:0",
    "-af",
    "pan=mono|c0=c0",
    "-f",
    "f32le",
    "-",
  ]);
  const x = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4);
  let peak = 0;
  let peakAt = 0;
  for (let i = 0; i < x.length; i++)
    if (Math.abs(x[i]) > peak) {
      peak = Math.abs(x[i]);
      peakAt = i;
    }
  const rms = (a, b) => {
    let s = 0;
    for (let i = Math.max(0, a); i < Math.min(x.length, b); i++) s += x[i] ** 2;
    return Math.sqrt(s / Math.max(1, Math.min(x.length, b) - Math.max(0, a)));
  };
  const image = {
    images: frames,
    datees: pts.length,
    flashs: flashes.length,
  };
  if (!(t0 >= 0)) throw new Error("date du premier échantillon illisible");
  if (attendu === "rien") {
    const verdict = {
      framesDated: frames === pts.length,
      noFlash: flashes.length === 0,
      noBlip: peak < 10 ** (-60 / 20),
    };
    return {
      ok: Object.values(verdict).every(Boolean),
      verdict,
      image,
      son: { creteDbfs: db(peak) },
    };
  }
  const f = flashes[0] ?? -1;
  const flashAt = pts[f] ?? Number.NaN;
  const n = Math.round(sr / rate);
  // (A) Le filtre adapté, en quadrature, ±60 ms autour de la crête.
  let best = -1;
  let onsetA = 0;
  const w = (2 * Math.PI * 1000) / sr;
  const from = Math.max(0, peakAt - Math.round(0.06 * sr));
  const to = Math.min(x.length - n, peakAt + Math.round(0.06 * sr));
  for (let s = from; s <= to; s++) {
    let re = 0;
    let im = 0;
    for (let k = 0; k < n; k++) {
      re += x[s + k] * Math.sin(w * k);
      im += x[s + k] * Math.cos(w * k);
    }
    const e = re * re + im * im;
    if (e > best) {
      best = e;
      onsetA = s;
    }
  }
  // (B) Le premier échantillon au-dessus de la demi-crête.
  let onsetB = from;
  while (onsetB < x.length && Math.abs(x[onsetB]) < peak / 2) onsetB++;
  const half = Math.asin(0.5) / (2 * Math.PI * 1000);
  const a = t0 + onsetA / sr;
  const b = t0 + onsetB / sr - half;
  const gapA = (a - flashAt) * 1000;
  const gapB = (b - flashAt) * 1000;
  const quietBefore = rms(Math.round(0.2 * sr), onsetA - Math.round(0.01 * sr));
  const quietAfter = rms(
    onsetA + n + Math.round(0.02 * sr),
    x.length - Math.round(0.2 * sr),
  );
  const crest = 1 / 8;
  const verdict = {
    framesDated: frames === pts.length,
    oneFlash: flashes.length === 1,
    flashOneCase:
      Math.abs(((pts[f + 1] ?? Number.NaN) - flashAt) * rate - 1) < 0.05,
    blackAfter: (luma[f + 1] ?? 255) < 24,
    digitBefore: (luma[f - 1] ?? 255) < 60,
    withinR37: gapA >= -5 && gapA <= 15,
    estimatorsAgree: Math.abs(gapA - gapB) <= 1,
    silenceBefore: quietBefore < 10 ** (-60 / 20),
    silenceAfter: quietAfter < 10 ** (-60 / 20),
    crest: Math.abs(20 * Math.log10(peak / crest)) <= 1.5,
  };
  return {
    ok: Object.values(verdict).every(Boolean),
    verdict,
    ecartMs: { filtreAdapte: round(gapA), demiCrete: round(gapB) },
    image: {
      ...image,
      flashA: round(flashAt, 4),
      dureeFlashMs: round(((pts[f + 1] ?? Number.NaN) - flashAt) * 1000, 1),
      avant: round(luma[f - 1] ?? Number.NaN, 0),
      flash: round(luma[f] ?? Number.NaN, 0),
      apres: round(luma[f + 1] ?? Number.NaN, 0),
    },
    son: {
      hz: sr,
      premierEchantillonA: t0,
      debutA: round(a, 5),
      debutB: round(b, 5),
      creteDbfs: db(peak),
      silenceAvantDbfs: db(quietBefore),
      silenceApresDbfs: db(quietAfter),
    },
  };
}
