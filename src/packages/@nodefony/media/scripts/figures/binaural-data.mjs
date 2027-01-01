#!/usr/bin/env -S npx tsx
/**
 * Les chiffres des images du binaural, CALCULÉS depuis le décodeur de la lib (module ku100) :
 *  - retard entre les oreilles (µs, gauche après droite, sous 1,5 kHz) et écart de niveau (dB, droite
 *    moins gauche, toute la bande), tous les 5° de −180° à +180°, à hauteur d'oreille ;
 *  - le niveau reçu par chaque oreille (dB, toute la bande, zéro : source devant), aux mêmes azimuts ;
 *  - les réponses impulsionnelles du décodeur, source devant et à +90° ;
 *  - la carte fréquence × direction de l'oreille droite (dB, tiers d'octave × azimut) ;
 *  - ce que reçoit l'oreille droite par tiers d'octave (dB), devant, à la verticale et derrière.
 *
 * À rejouer quand le décodeur change.
 * @usage npx tsx <chemin>/binaural-data.mjs
 * Écrit binaural-data.json, que lisent les courbes ; puis rejouer build.mjs.
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { KU100, sphericalHarmonics } from "./lib.mjs";

const RATE = KU100.sampleRate;
const TAPS = KU100.left[0].length;

/** Les deux réponses (gauche, droite) du décodeur pour une direction de la lib (azimut positif à droite). */
function ears(azimuth, elevation = 0) {
  const y = new Float64Array(16);
  sphericalHarmonics(3, azimuth, elevation, y);
  const left = new Float64Array(TAPS);
  const right = new Float64Array(TAPS);
  for (let k = 0; k < 16; k++)
    for (let i = 0; i < TAPS; i++) {
      left[i] += y[k] * KU100.left[k][i];
      right[i] += y[k] * KU100.right[k][i];
    }
  return { left, right };
}

/** Transformée de Fourier directe sur n points (réponse complétée de zéros). */
function dft(h, n) {
  const re = new Float64Array(n / 2);
  const im = new Float64Array(n / 2);
  for (let b = 0; b < n / 2; b++)
    for (let i = 0; i < TAPS; i++) {
      const p = (-2 * Math.PI * b * i) / n;
      re[b] += h[i] * Math.cos(p);
      im[b] += h[i] * Math.sin(p);
    }
  return { re, im, n };
}

/** Énergie d'une bande ; `mean` : rapportée au nombre de raies (niveau moyen). */
function band(f, lowHz, highHz, mean = false) {
  let energy = 0;
  let count = 0;
  for (let b = 0; b < f.n / 2; b++) {
    const hz = (b * RATE) / f.n;
    if (hz >= lowHz && hz < highHz) {
      energy += f.re[b] ** 2 + f.im[b] ** 2;
      count++;
    }
  }
  return mean ? energy / count : energy;
}

const round1 = (v) => Math.round(v * 10) / 10;
/**
 * Ce que ce script écrit : les mesures du décodeur, lues par les courbes.
 * @typedef {object} IBinauralData
 * @property {number} step - pas des azimuts, en degrés
 * @property {number[]} itd - retard entre les oreilles, en µs, par azimut
 * @property {number[]} ild - écart de niveau entre les oreilles, en dB, par azimut
 * @property {number[]} fc - centres des tiers d'octave, en Hz
 * @property {number[]} front - oreille droite, source devant, en dB par tiers d'octave
 * @property {number[]} up - la même, source à la verticale
 * @property {number[]} back - la même, source derrière
 * @property {number} rate - fréquence d'échantillonnage du décodeur, en Hz
 * @property {Record<number, { left: number[], right: number[] }>} ir - réponses impulsionnelles, par azimut
 * @property {number[]} levelLeft - niveau reçu par l'oreille gauche, en dB, par azimut
 * @property {number[]} levelRight - niveau reçu par l'oreille droite, en dB, par azimut
 * @property {number[][]} map - carte fréquence × azimut de l'oreille droite, en dB
 * @property {{ lowDb: number, highDb: number }} at90 - écarts par bande, source à +90°
 */
/** @type {IBinauralData} */
const out = /** @type {IBinauralData} */ ({
  step: 5,
  itd: [],
  ild: [],
  fc: [],
  front: [],
  up: [],
  back: [],
  rate: RATE,
  ir: {},
  levelLeft: [],
  levelRight: [],
});

for (let azimuth = -180; azimuth <= 180; azimuth += out.step) {
  const { left, right } = ears(azimuth);
  const l = dft(left, 1024);
  const r = dft(right, 1024);
  // Retard : le décalage (au pas de 1 µs) qui maximise l'intercorrélation gauche/droite sous 1,5 kHz.
  let best = -Infinity;
  let delayUs = 0;
  for (let t = -1000; t <= 1000; t++) {
    let s = 0;
    for (let b = 1; b < 512; b++) {
      const hz = (b * RATE) / 1024;
      if (hz > 1500) break;
      const cr = l.re[b] * r.re[b] + l.im[b] * r.im[b];
      const ci = l.im[b] * r.re[b] - l.re[b] * r.im[b];
      const p = 2 * Math.PI * hz * t * 1e-6;
      s += cr * Math.cos(p) - ci * Math.sin(p);
    }
    if (s > best) {
      best = s;
      delayUs = t;
    }
  }
  out.itd.push(delayUs);
  out.ild.push(
    round1(10 * Math.log10(band(r, 0, RATE / 2) / band(l, 0, RATE / 2))),
  );
  // Niveau reçu par chaque oreille (toute la bande), rapporté plus bas à celui d'une source devant.
  out.levelLeft.push(10 * Math.log10(band(l, 0, RATE / 2)));
  out.levelRight.push(10 * Math.log10(band(r, 0, RATE / 2)));
}

{
  const front = (out.levelLeft[36] + out.levelRight[36]) / 2;
  out.levelLeft = out.levelLeft.map((v) => round1(v - front));
  out.levelRight = out.levelRight.map((v) => round1(v - front));
}

for (let i = -6; i <= 12; i++) out.fc.push(Math.round(1000 * 2 ** (i / 3)));
const spectrum = (h) => {
  const f = dft(h, 4096);
  return out.fc.map((c) =>
    round1(10 * Math.log10(band(f, c / 2 ** (1 / 6), c * 2 ** (1 / 6), true))),
  );
};
out.front = spectrum(ears(0, 0).right);
// La carte fréquence × direction de l'oreille droite : un spectre par azimut, tous les 5°, rapporté plus bas au zéro des courbes.
out.map = [];
for (let azimuth = -180; azimuth <= 180; azimuth += out.step)
  out.map.push(spectrum(ears(azimuth, 0).right));
out.up = spectrum(ears(0, 90).right);
out.back = spectrum(ears(180, 0).right);

{
  const zero = out.front.slice(0, 7).reduce((a, b) => a + b, 0) / 7;
  out.map = out.map.map((row) => row.map((v) => round1(v - zero)));
}

// Les vraies réponses impulsionnelles du décodeur (source devant et à +90°), échantillon par échantillon.
const round5 = (v) => Math.round(v * 1e5) / 1e5;
for (const azimuth of [0, 90]) {
  const e = ears(azimuth);
  out.ir[azimuth] = {
    left: Array.from(e.left, round5),
    right: Array.from(e.right, round5),
  };
}

// Écarts par bande cités sous le dessin 1 (source à +90°).
const side = ears(90);
const sl = dft(side.left, 1024);
const sr = dft(side.right, 1024);
out.at90 = {
  lowDb: round1(10 * Math.log10(band(sr, 100, 1000) / band(sl, 100, 1000))),
  highDb: round1(
    10 * Math.log10(band(sr, 4000, 16000) / band(sl, 4000, 16000)),
  ),
};

await writeFile(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "binaural-data.json"),
  JSON.stringify(out) + "\n",
);
console.log(
  `itd à +90° : ${out.itd[54]} µs ; ild à +90° : ${out.ild[54]} dB ; grave ${out.at90.lowDb} dB, aigu ${out.at90.highDb} dB`,
);
