/**
 * Boucles de démonstration — de quoi ENTENDRE un mixage sans micro ni
 * fichier : bruit rose, rythme, basse, voix de synthèse. Purs et
 * déterministes (aucun DOM, aucun hasard) : les mêmes échantillons dans Node,
 * dans le banc hors temps réel et dans la page.
 */
import { dbToGain } from "../../model/units";
import { noise } from "../testing/signals";

/** Une boucle stéréo, prête pour un `AudioBuffer`. */
export interface ILoop {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
}

const TWO_PI = 2 * Math.PI;

/** Ramène la plus haute crête des deux canaux à `dbfs`. */
function normalize(loop: ILoop, dbfs: number): ILoop {
  let peak = 0;
  for (const ch of [loop.left, loop.right])
    for (const s of ch) {
      const a = Math.abs(s);
      if (a > peak) peak = a;
    }
  if (peak === 0) return loop;
  const k = dbToGain(dbfs) / peak;
  for (const ch of [loop.left, loop.right])
    for (let i = 0; i < ch.length; i++) ch[i] = (ch[i] ?? 0) * k;
  return loop;
}

/**
 * Bruit rose (−3 dB par octave) : un bruit blanc passé dans le filtre de Paul
 * Kellet (trois pôles, juste à ±0,5 dB de 10 Hz à 20 kHz). Deux tirages
 * distincts : gauche et droite sont DÉCORRÉLÉES — sommées en mono, elles
 * perdent 3 dB (epic §12).
 *
 * @param rmsDbfs - valeur efficace visée, par canal
 */
export function pinkNoiseLoop(
  sampleRate: number,
  seconds = 4,
  rmsDbfs = -20,
): ILoop {
  const make = (seed: number): Float32Array => {
    const white = noise(1, seconds, sampleRate, seed);
    const out = new Float32Array(white.length);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let sum = 0;
    for (let i = 0; i < white.length; i++) {
      const w = white[i] ?? 0;
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965164;
      b2 = 0.57 * b2 + w * 1.0526913;
      const v = b0 + b1 + b2 + w * 0.1848;
      out[i] = v;
      sum += v * v;
    }
    const k = dbToGain(rmsDbfs) / Math.sqrt(sum / Math.max(1, out.length));
    for (let i = 0; i < out.length; i++) out[i] = (out[i] ?? 0) * k;
    return out;
  };
  return { left: make(1), right: make(7919), sampleRate };
}

/** Écrit `voice(t)` dans la boucle à partir de `at` secondes, avec un gain par canal. */
function mixInto(
  loop: ILoop,
  at: number,
  seconds: number,
  gainLeft: number,
  gainRight: number,
  voice: (t: number, i: number) => number,
): void {
  const from = Math.round(at * loop.sampleRate);
  const n = Math.round(seconds * loop.sampleRate);
  for (let i = 0; i < n && from + i < loop.left.length; i++) {
    const v = voice(i / loop.sampleRate, i);
    loop.left[from + i] = (loop.left[from + i] ?? 0) + v * gainLeft;
    loop.right[from + i] = (loop.right[from + i] ?? 0) + v * gainRight;
  }
}

const empty = (sampleRate: number, seconds: number): ILoop => {
  const n = Math.round(seconds * sampleRate);
  return {
    left: new Float32Array(n),
    right: new Float32Array(n),
    sampleRate,
  };
};

/** Durée d'une mesure à quatre temps, en s. */
const bar = (bpm: number) => (60 / bpm) * 4;

/**
 * Rythme, deux mesures : grosse caisse au centre, caisse claire un peu à
 * gauche, charleston à droite — une source STÉRÉO, pour entendre le bouton
 * mono et la balance.
 */
export function drumLoop(sampleRate: number, bpm = 100): ILoop {
  const beat = 60 / bpm;
  const loop = empty(sampleRate, 2 * bar(bpm));
  const hiss = noise(1, 0.25, sampleRate, 31);
  // Grosse caisse : un sinus qui glisse de 130 à 45 Hz.
  for (const b of [0, 2.5, 4, 6, 6.5])
    mixInto(loop, b * beat, 0.3, 1, 1, (t) => {
      const phase = TWO_PI * (45 * t + (85 / 28) * (1 - Math.exp(-28 * t)));
      return Math.sin(phase) * Math.exp(-9 * t);
    });
  // Caisse claire : bruit + un corps à 190 Hz.
  for (const b of [1, 3, 5, 7])
    mixInto(loop, b * beat, 0.22, 0.6, 0.35, (t, i) => {
      const body = Math.sin(TWO_PI * 190 * t) * Math.exp(-28 * t);
      return ((hiss[i] ?? 0) * 0.7 + body * 0.5) * Math.exp(-18 * t);
    });
  // Charleston : bruit dérivé (passe-haut du 1ᵉʳ ordre), à chaque croche.
  for (let b = 0; b < 8; b += 0.5)
    mixInto(loop, b * beat, 0.06, 0.12, 0.4, (t, i) => {
      const hp = (hiss[i + 1] ?? 0) - (hiss[i] ?? 0);
      return hp * Math.exp(-70 * t) * (b % 1 === 0 ? 0.6 : 1);
    });
  return normalize(loop, -8);
}

/** Basse, deux mesures en la mineur : dent de scie adoucie (six harmoniques), mono. */
export function bassLoop(sampleRate: number, bpm = 100): ILoop {
  const beat = 60 / bpm;
  const loop = empty(sampleRate, 2 * bar(bpm));
  // la1, la1, do2, mi2 | fa1, fa1, sol1, mi1 — une note par temps.
  const notes = [55, 55, 65.41, 82.41, 43.65, 43.65, 49, 41.2];
  notes.forEach((hz, n) => {
    mixInto(loop, n * beat, beat * 0.92, 1, 1, (t) => {
      let v = 0;
      for (let h = 1; h <= 6; h++)
        v += (Math.sin(TWO_PI * hz * h * t) / h) * Math.exp(-1.6 * (h - 1) * t);
      const attack = Math.min(1, t / 0.008);
      const release = Math.min(1, (beat * 0.92 - t) / 0.03);
      return v * attack * release * Math.exp(-1.2 * t);
    });
  });
  return normalize(loop, -10);
}

/**
 * Voix de synthèse : un train d'impulsions (la glotte, ≈ 120 Hz) passé dans
 * trois résonateurs (les formants d'une voyelle), syllabe après syllabe. Rien
 * d'intelligible — mais le spectre et le rythme d'une voix qui parle. Mono.
 */
export function voiceLoop(sampleRate: number): ILoop {
  // Formants (Hz) de a, é, i, o, ou.
  const vowels: readonly (readonly [number, number, number])[] = [
    [730, 1090, 2440],
    [530, 1840, 2480],
    [270, 2290, 3010],
    [570, 840, 2410],
    [300, 870, 2240],
  ];
  // Syllabes : voyelle, début (s), durée (s), hauteur (Hz).
  const syllables: readonly (readonly [number, number, number, number])[] = [
    [0, 0.0, 0.22, 122],
    [2, 0.26, 0.16, 136],
    [1, 0.46, 0.28, 128],
    [3, 0.95, 0.2, 118],
    [4, 1.18, 0.18, 110],
    [0, 1.4, 0.34, 104],
    [1, 2.2, 0.18, 130],
    [2, 2.42, 0.2, 140],
    [3, 2.66, 0.3, 120],
    [0, 3.05, 0.4, 100],
  ];
  const loop = empty(sampleRate, 4);
  for (const [vowel, at, seconds, f0] of syllables) {
    const formants = vowels[vowel] ?? [730, 1090, 2440];
    // Un résonateur à deux pôles par formant (largeur ≈ 90 Hz).
    const r = Math.exp((-Math.PI * 90) / sampleRate);
    const state = formants.map((hz) => ({
      a1: 2 * r * Math.cos((TWO_PI * hz) / sampleRate),
      a2: -r * r,
      y1: 0,
      y2: 0,
    }));
    let phase = 0;
    mixInto(loop, at, seconds, 1, 1, (t) => {
      // La hauteur descend un peu dans la syllabe, comme une voix qui parle.
      phase += (f0 * (1 - 0.12 * (t / seconds))) / sampleRate;
      let pulse = 0;
      if (phase >= 1) {
        phase -= 1;
        pulse = 1;
      }
      let v = 0;
      state.forEach((s, k) => {
        const y = pulse + s.a1 * s.y1 + s.a2 * s.y2;
        s.y2 = s.y1;
        s.y1 = y;
        v += y / (k + 1);
      });
      const attack = Math.min(1, t / 0.02);
      const release = Math.min(1, (seconds - t) / 0.05);
      return v * attack * release;
    });
  }
  return normalize(loop, -9);
}
