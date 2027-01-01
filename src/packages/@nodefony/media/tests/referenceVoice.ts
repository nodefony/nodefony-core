/**
 * L'extrait vocal de référence des tests : 4 s de « Claude Gueux » (Victor
 * Hugo, 1834), lu en français pour LibriVox — enregistrement versé au domaine
 * public (Public Domain Mark 1.0 ; archive.org « claude_gueux_1902_librivox »,
 * chapitre 1, de 74,4 à 78,4 s). WAV mono 16 bits à 16 kHz, parole continue.
 */
import { readFileSync } from "node:fs";

export interface IReferenceVoice {
  readonly samples: Float32Array;
  readonly sampleRate: number;
}

export function readVoice(): IReferenceVoice {
  const bytes = readFileSync(
    new URL("./voix-claude-gueux.wav", import.meta.url),
  );
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 12;
  let sampleRate = 0;
  while (at + 8 <= view.byteLength) {
    const id = String.fromCharCode(...bytes.subarray(at, at + 4));
    const size = view.getUint32(at + 4, true);
    if (id === "fmt ") sampleRate = view.getUint32(at + 12, true);
    if (id === "data") {
      const samples = new Float32Array(size / 2);
      for (let i = 0; i < samples.length; i++)
        samples[i] = view.getInt16(at + 8 + 2 * i, true) / 32768;
      return { samples, sampleRate };
    }
    at += 8 + size + (size % 2);
  }
  throw new Error("voix-claude-gueux.wav : bloc data introuvable");
}

/**
 * L'extrait à `sampleRate` (interpolation linéaire : assez pour une
 * détection, pas pour une écoute), précédé de `leadS` secondes de silence et
 * allongé à `totalS` secondes.
 */
export function voiceTrack(
  sampleRate: number,
  leadS: number,
  totalS: number,
): Float32Array {
  const voice = readVoice();
  const ratio = voice.sampleRate / sampleRate;
  const out = new Float32Array(Math.round(totalS * sampleRate));
  const lead = Math.round(leadS * sampleRate);
  const length = Math.floor(voice.samples.length / ratio);
  for (let i = 0; i < length && lead + i < out.length; i++) {
    const x = i * ratio;
    const k = Math.floor(x);
    const f = x - k;
    out[lead + i] =
      (voice.samples[k] ?? 0) * (1 - f) + (voice.samples[k + 1] ?? 0) * f;
  }
  return out;
}

/** Durée de l'extrait, en s. */
export const VOICE_SECONDS = 4;
