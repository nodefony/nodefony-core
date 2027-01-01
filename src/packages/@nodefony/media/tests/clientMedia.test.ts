import { NodefonyKernel, Service } from "nodefony/client";
import { describe, it, expect, vi } from "vitest";
import {
  BLACKMAN_MEAN_SQUARE,
  LOUDNESS,
  MediaPolicyError,
  PEAK_HOLD_MS,
  POLICY,
  RAMP_TAU_S,
  RETURN_DB_PER_S,
  allows,
  assertAllowed,
  bandLayout,
  binsToBands,
  clampDb,
  dbToGain,
  formatDb,
  gainToDb,
  fireMedia,
  holdInto,
  levelOf,
  listenMedia,
  mapBins,
  measureInto,
  peakOf,
  meterFraction,
  preferredTrack,
  settle,
  settleInto,
  toProgram,
  listPrograms,
  findProgram,
  trackLabel,
  trackRole,
  canonicalLang,
  crossLag,
  driftStep,
  parseAudioRenditions,
  voiceActivityKernel,
} from "../src/index";
import type {
  ILoudness,
  ITrackDescriptor,
  IVoiceActivityOptions,
} from "../src/index";
import { calibrationNoise } from "../src/generate";
import {
  VOICE_ACTIVITY_PROCESSOR,
  voiceActivityWorkletSource,
} from "../src/web/engine/worklets/voiceActivity.worklet";
import { readVoice } from "./referenceVoice";
import {
  MediaRouteError,
  createAudioEngine,
  routeRefusal,
} from "../src/web/engine/AudioEngine";
import {
  createAudioSession,
  deriveSessionState,
  latencyOf,
} from "../src/web/engine/AudioSession";
import {
  LOUDNESS_PROCESSOR,
  loudnessWorkletSource,
} from "../src/web/engine/worklets/loudness.worklet";
import type { ILoudnessMessage } from "../src/web/engine/worklets/loudness.worklet";
import {
  LEVELS_PROCESSOR,
  levelsWorkletSource,
} from "../src/web/engine/worklets/levels.worklet";
import {
  DIALOGUE,
  GAIN_MAX_DB,
  GAIN_MIN_DB,
  NEUTRAL_SETTINGS,
  NIGHT_MODE,
  NORMALIZER,
  clampGainDb,
  isNeutral,
  normalizerGain,
  sanitizeSettings,
} from "../src/web/console/presets";
import {
  MEDIA_SERVICE,
  MediaService,
  composeMedia,
} from "../src/web/nodefony/MediaService";
import { createPlayerAudio } from "../src/web/console/PlayerAudio";
import {
  concat,
  maxStep,
  noise,
  sine,
} from "../src/web/testing/signals";
import { LIFE_MS } from "./patience";

// Ce fichier est du CALCUL (modèle, noyaux des worklets, bruits de 2^19
// échantillons) : le délai de vitest n'y est qu'une borne de vie
// (`patience.ts`) — à 5 s, « bruit rose » rougissait sous charge.
vi.setConfig({ testTimeout: LIFE_MS });

/*
 * Le MODÈLE (isomorphe) et la logique pure du moteur. Le graphe Web Audio
 * lui-même ne s'exécute pas dans Node — pas d'`OfflineAudioContext` ici : il
 * est prouvé dans Chrome (banc Playwright, cf le rapport). Ce fichier éprouve
 * en revanche le calcul LUFS TEL QU'IL PART au fil audio (texte du worklet).
 */

/** Le bruit rose de la lib (`generate`, ST 2095-1), à `rmsDbfs` : une voie. */
function pinkNoise(sampleRate: number, rmsDbfs: number): Float32Array {
  const [pink] = calibrationNoise({ sampleRate, rmsDbfs }).channels;
  if (pink === undefined) throw new Error("bruit rose : aucune voie");
  return pink;
}

describe("unités — dB et gain linéaire", () => {
  it("convertit les repères connus", () => {
    expect(dbToGain(0)).toBe(1);
    expect(dbToGain(-6)).toBeCloseTo(0.5012, 4);
    expect(dbToGain(20)).toBeCloseTo(10, 10);
    expect(gainToDb(1)).toBe(0);
    expect(gainToDb(0.5)).toBeCloseTo(-6.0206, 4);
  });

  it("−∞ dB est le silence, dans les deux sens", () => {
    expect(dbToGain(-Infinity)).toBe(0);
    expect(dbToGain(Number.NaN)).toBe(0);
    expect(gainToDb(0)).toBe(-Infinity);
    expect(gainToDb(-1)).toBe(-Infinity);
  });

  it("borne un gain et laisse passer la coupure", () => {
    expect(clampGainDb(40)).toBe(GAIN_MAX_DB);
    expect(clampGainDb(-90)).toBe(GAIN_MIN_DB);
    expect(clampGainDb(-Infinity)).toBe(-Infinity);
    expect(clampDb(Number.NaN, -10, 10)).toBe(0);
  });

  it("écrit les dB avec un vrai signe moins", () => {
    expect(formatDb(2)).toBe("+2 dB");
    expect(formatDb(-3)).toBe("−3 dB");
    expect(formatDb(0)).toBe("0 dB");
    expect(formatDb(-0.04, 1)).toBe("0.0 dB");
    expect(formatDb(-Infinity)).toBe("coupé");
  });

  it("place un niveau sur l'échelle", () => {
    expect(meterFraction(-60)).toBe(0);
    expect(meterFraction(-30)).toBeCloseTo(0.5, 10);
    expect(meterFraction(3)).toBe(1);
    expect(meterFraction(-42, -72, -12)).toBeCloseTo(0.5, 10);
    expect(meterFraction(Number.NaN)).toBe(0);
  });
});

describe("vumètre — crête et valeur efficace en dBFS", () => {
  it("sinus de crête −20 dBFS : crête −20 ± 0,1, efficace −23,01 ± 0,1", () => {
    const level = levelOf(sine(1000, -20, 1, 48000));
    expect(Math.abs(level.peak - -20)).toBeLessThan(0.1);
    expect(Math.abs(level.rms - -23.01)).toBeLessThan(0.1);
  });

  it("pleine échelle : 0 dBFS crête ; silence : −∞", () => {
    expect(levelOf(sine(997, 0, 1, 48000)).peak).toBeCloseTo(0, 3);
    expect(levelOf(new Float32Array(480))).toEqual({
      peak: -Infinity,
      rms: -Infinity,
      atMs: 0,
    });
    expect(levelOf([])).toEqual({ peak: -Infinity, rms: -Infinity, atMs: 0 });
  });

  it("mesure dans l'objet fourni, sans en créer", () => {
    const out = { peak: 0, rms: 0, atMs: 0 };
    expect(measureInto([0.5, -0.5], 12, out)).toBe(out);
    expect(out.peak).toBeCloseTo(-6.0206, 4);
    expect(out.rms).toBeCloseTo(-6.0206, 4);
    expect(out.atMs).toBe(12);
  });

  it("crête seule : la même que measureInto, sans la valeur efficace", () => {
    // Un bruit déterministe, crête négative la plus forte.
    const block = Float32Array.from(
      { length: 2048 },
      (_, i) => Math.sin(i * 0.37) * 0.6 * Math.cos(i * 0.011),
    );
    block[777] = -0.93;
    const out = { peak: 0, rms: 0, atMs: 0 };
    measureInto(block, 0, out);
    expect(peakOf(block)).toBeCloseTo(0.93, 6);
    expect(20 * Math.log10(peakOf(block))).toBeCloseTo(out.peak, 6);
    expect(peakOf(new Float32Array(16))).toBe(0);
    expect(peakOf(Float32Array.of(0.25, 0.5))).toBe(0.5);
  });
});

describe("balistique — retombée CEI 60268-10 type I, maintien de crête", () => {
  it("retombe de 20 dB en 1,7 s", () => {
    expect(RETURN_DB_PER_S * 1.7).toBeCloseTo(20, 10);
    expect(settle(0, -60, 1.7, -60)).toBeCloseTo(-20, 10);
  });

  it("monte aussitôt, ne passe jamais sous le plancher", () => {
    expect(settle(-40, -6, 0.016, -60)).toBe(-6);
    expect(settle(-59, -Infinity, 5, -60)).toBe(-60);
    expect(settle(-20, Number.NaN, 0, -60)).toBe(-20);
  });

  it("traite N valeurs en place", () => {
    const shown = new Float32Array([0, -30]);
    settleInto(shown, new Float32Array([-60, -10]), 0.85, -60);
    expect(shown[0]).toBeCloseTo(-10, 4);
    expect(shown[1]).toBeCloseTo(-10, 4);
  });

  it("tient la crête 1,5 s, puis la laisse retomber", () => {
    const held = new Float32Array([-60]);
    const since = new Float64Array(1);
    const quiet = new Float32Array([-50]);
    holdInto(held, since, new Float32Array([-6]), 1000, 0.1, -60);
    expect(held[0]).toBe(-6);
    holdInto(held, since, quiet, 1000 + PEAK_HOLD_MS, 0.1, -60);
    expect(held[0]).toBe(-6);
    holdInto(held, since, quiet, 1001 + PEAK_HOLD_MS, 0.1, -60);
    expect(held[0]).toBeCloseTo(-6 - RETURN_DB_PER_S * 0.1, 4);
  });
});

/** Raies en dB d'un `AnalyserNode` (fenêtre de Blackman, FFT / N), calculées à la main. */
function analyserBins(signal: Float32Array, fftSize: number): Float32Array {
  const x = new Float64Array(fftSize);
  for (let n = 0; n < fftSize; n++) {
    const w =
      0.42 -
      0.5 * Math.cos((2 * Math.PI * n) / fftSize) +
      0.08 * Math.cos((4 * Math.PI * n) / fftSize);
    x[n] = (signal[n] ?? 0) * w;
  }
  // TFD directe par table : cos(2πkn/N) = table[(k·n) mod N]. Même résultat
  // que `Math.cos(2πk/N · n)` (plus exact : l'angle est réduit en entiers), et
  // ~100 fois plus vite — à 2,6–3,1 s, ce test frôlait le délai de 5 s quand
  // toute la suite tournait (vu échouer le 2026-12-10).
  const cos = new Float64Array(fftSize);
  const sin = new Float64Array(fftSize);
  for (let m = 0; m < fftSize; m++) {
    cos[m] = Math.cos((2 * Math.PI * m) / fftSize);
    sin[m] = Math.sin((2 * Math.PI * m) / fftSize);
  }
  const bins = new Float32Array(fftSize / 2);
  for (let k = 0; k < bins.length; k++) {
    let re = 0;
    let im = 0;
    for (let n = 0; n < fftSize; n++) {
      const m = (k * n) % fftSize;
      re += (x[n] ?? 0) * (cos[m] ?? 0);
      im -= (x[n] ?? 0) * (sin[m] ?? 0);
    }
    bins[k] = 20 * Math.log10(Math.hypot(re, im) / fftSize);
  }
  return bins;
}

describe("barre-graphe — bandes ISO 266 / CEI 61260-1", () => {
  it("28 tiers d'octave et 10 octaves, de 31,5 Hz à 16 kHz", () => {
    const third = bandLayout("third");
    const octave = bandLayout("octave");
    expect(third.count).toBe(28);
    expect(octave.count).toBe(10);
    expect(third.nominal[0]).toBe(31.5);
    expect(third.nominal.at(-1)).toBe(16000);
    expect(octave.nominal).toEqual([
      31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000,
    ]);
    expect(octave.labels).toEqual([
      "31",
      "63",
      "125",
      "250",
      "500",
      "1k",
      "2k",
      "4k",
      "8k",
      "16k",
    ]);
    expect(third.labels[16]).toBe("1.25k");
  });

  it("fréquences exactes en base 10 : 1 kHz pile, bornes jointives", () => {
    const third = bandLayout("third");
    expect(third.centers[15]).toBeCloseTo(1000, 9);
    // 10^(1/20) : demi-largeur d'un tiers d'octave.
    expect((third.upper[15] ?? 0) / 1000).toBeCloseTo(10 ** 0.05, 12);
    for (let i = 1; i < third.count; i++) {
      expect(third.lower[i]).toBeCloseTo(third.upper[i - 1] ?? 0, 9);
      // L'étiquette ISO 266 est à moins de 2 % de la fréquence exacte.
      const exact = third.centers[i] ?? 0;
      expect(Math.abs((third.nominal[i] ?? 0) / exact - 1)).toBeLessThan(0.02);
    }
    const octave = bandLayout("octave");
    expect(octave.centers[5]).toBeCloseTo(1000, 9);
    expect((octave.upper[5] ?? 0) / (octave.lower[5] ?? 1)).toBeCloseTo(
      10 ** 0.3,
      12,
    );
  });

  it("carré moyen de la fenêtre de Blackman", () => {
    expect(BLACKMAN_MEAN_SQUARE).toBeCloseTo(0.3046, 10);
  });

  for (const resolution of ["third", "octave"] as const) {
    it(`sinus 1 kHz à −20 dBFS : la bande 1 kHz lit −23,0 ± 0,2 (${resolution})`, () => {
      const fftSize = 4096;
      const layout = bandLayout(resolution);
      const map = mapBins(layout, 48000, fftSize);
      const out = new Float32Array(layout.count);
      binsToBands(analyserBins(sine(1000, -20, 0.2, 48000), fftSize), map, out);
      const at = layout.nominal.indexOf(1000);
      expect(Math.abs((out[at] ?? 0) - -23.01)).toBeLessThan(0.2);
      for (let b = 0; b < layout.count; b++) {
        if (b === at) continue;
        // Bandes voisines : fuite de la fenêtre seulement ; au-delà, rien.
        expect(out[b]).toBeLessThan(Math.abs(b - at) === 1 ? -60 : -80);
      }
    });
  }

  it("une bande au-delà de Nyquist reste au silence, sans erreur", () => {
    const layout = bandLayout("octave");
    const map = mapBins(layout, 16000, 1024);
    const out = new Float32Array(layout.count);
    binsToBands(new Float32Array(512).fill(-20), map, out);
    expect(out[9]).toBe(-Infinity);
    expect(Number.isFinite(out[5] ?? Number.NaN)).toBe(true);
  });
});

const stereo = (signal: Float32Array) => [signal, signal];

describe("intensité — UIT-R BS.1770-4 / EBU Tech 3341", () => {
  it("à 48 kHz, le filtre K retrouve les coefficients de la norme", () => {
    const { shelf, highpass } = LOUDNESS.kWeighting(48000);
    expect(shelf.b0).toBeCloseTo(1.53512485958697, 8);
    expect(shelf.b1).toBeCloseTo(-2.69169618940638, 8);
    expect(shelf.b2).toBeCloseTo(1.19839281085285, 8);
    expect(shelf.a1).toBeCloseTo(-1.69065929318241, 8);
    expect(shelf.a2).toBeCloseTo(0.73248077421585, 8);
    expect(highpass.a1).toBeCloseTo(-1.99004745483398, 8);
    expect(highpass.a2).toBeCloseTo(0.99007225036621, 8);
  });

  for (const rate of [48000, 44100]) {
    it(`sinus 1 kHz stéréo à −23 dBFS : M, S et I = −23,0 ± 0,1 LUFS (${rate} Hz)`, () => {
      // EBU Tech 3341, signal d'essai n° 1.
      const meter = LOUDNESS.createMeter(rate, 2);
      meter.process(stereo(sine(1000, -23, 20, rate)), 20 * rate);
      expect(Math.abs(meter.momentary - -23)).toBeLessThan(0.1);
      expect(Math.abs(meter.shortTerm - -23)).toBeLessThan(0.1);
      expect(Math.abs(meter.integrated - -23)).toBeLessThan(0.1);
      expect(Math.abs(meter.maxPeak - -23)).toBeLessThan(0.01);
      expect(meter.blocks).toBe(200);
    });
  }

  it("sinus 997 Hz pleine échelle sur UN canal : −3,01 LKFS (BS.1770, définition)", () => {
    const meter = LOUDNESS.createMeter(48000, 2);
    const tone = sine(997, 0, 5, 48000);
    meter.process([tone, new Float32Array(tone.length)], tone.length);
    expect(Math.abs(meter.integrated - -3.01)).toBeLessThan(0.05);
  });

  it("portes : −36 / −23 / −36 dBFS rend −23,0 ± 0,1 (Tech 3341, n° 3)", () => {
    const rate = 48000;
    const meter = LOUDNESS.createMeter(rate, 2);
    const program = concat(
      sine(1000, -36, 10, rate),
      sine(1000, -23, 60, rate),
      sine(1000, -36, 10, rate),
    );
    meter.process(stereo(program), program.length);
    expect(Math.abs(meter.integrated - -23)).toBeLessThan(0.1);
    // Sans la porte relative, la moyenne des 80 s tomberait à −24,2.
  });

  it("le silence ne compte pas dans l'intégrée (porte absolue)", () => {
    const rate = 48000;
    const meter = LOUDNESS.createMeter(rate, 2);
    meter.process(stereo(sine(1000, -23, 10, rate)), 10 * rate);
    meter.process([], 30 * rate);
    expect(Math.abs(meter.integrated - -23)).toBeLessThan(0.1);
    expect(meter.momentary).toBe(-Infinity);
  });

  it("découper le signal en blocs de 128 ne change rien ; reset() repart de zéro", () => {
    const rate = 48000;
    const tone = sine(1000, -18, 4, rate);
    const whole = LOUDNESS.createMeter(rate, 2);
    whole.process(stereo(tone), tone.length);
    const chunked = LOUDNESS.createMeter(rate, 2);
    for (let at = 0; at + 128 <= tone.length; at += 128) {
      const part = tone.subarray(at, at + 128);
      chunked.process([part, part], 128);
    }
    expect(chunked.integrated).toBeCloseTo(whole.integrated, 6);
    chunked.reset();
    expect(chunked.blocks).toBe(0);
    expect(chunked.integrated).toBe(-Infinity);
    expect(chunked.maxPeak).toBe(-Infinity);
  });

  it("avant 400 ms, aucune valeur", () => {
    const meter = LOUDNESS.createMeter(48000, 2);
    meter.process(stereo(sine(1000, -23, 0.3, 48000)), 14400);
    expect(meter.momentary).toBe(-Infinity);
    expect(meter.integrated).toBe(-Infinity);
  });
});

describe("worklet — le texte envoyé au fil audio calcule la même chose", () => {
  interface IFakeProcessor {
    port: { onmessage: ((e: { data: unknown }) => void) | null };
    process(inputs: Float32Array[][]): boolean;
  }

  const boot = (rate: number) => {
    const sent: ILoudnessMessage[] = [];
    const registered = new Map<string, new () => IFakeProcessor>();
    class Base {
      port = {
        onmessage: null as ((e: { data: unknown }) => void) | null,
        postMessage: (m: ILoudnessMessage) => sent.push(m),
      };
    }
    const scope = {
      sampleRate: rate,
      AudioWorkletProcessor: Base,
      registerProcessor: (name: string, ctor: new () => IFakeProcessor) =>
        registered.set(name, ctor),
    };
    // Le texte est évalué SEUL, comme dans l'AudioWorkletGlobalScope : il n'a
    // accès à aucun symbole du module qui l'a produit.
    // oxlint-disable-next-line no-new-func
    new Function("globalThis", loudnessWorkletSource())(scope);
    const Processor = registered.get(LOUDNESS_PROCESSOR);
    if (Processor === undefined) throw new Error("processeur non enregistré");
    return { processor: new Processor(), sent };
  };

  it("1 kHz stéréo à −23 dBFS, par blocs de 128 : −23,0 ± 0,1 LUFS, 10 relevés par seconde", () => {
    const rate = 48000;
    const { processor, sent } = boot(rate);
    const tone = sine(1000, -23, 5, rate);
    for (let at = 0; at + 128 <= tone.length; at += 128) {
      const part = tone.subarray(at, at + 128);
      expect(processor.process([[part, part]])).toBe(true);
    }
    expect(sent.length).toBe(50);
    const last = sent.at(-1);
    expect(Math.abs((last?.m ?? 0) - -23)).toBeLessThan(0.1);
    expect(Math.abs((last?.s ?? 0) - -23)).toBeLessThan(0.1);
    expect(Math.abs((last?.i ?? 0) - -23)).toBeLessThan(0.1);
    expect(Math.abs((last?.p ?? 0) - -23)).toBeLessThan(0.01);
  });

  it("entrée débranchée (aucun canal) : le temps passe, en silence ; « reset » repart de zéro", () => {
    const { processor, sent } = boot(48000);
    for (let i = 0; i < 400; i++) processor.process([[]]);
    expect(sent.length).toBe(10);
    expect(sent.at(-1)?.m).toBe(-Infinity);
    processor.port.onmessage?.({ data: "reset" });
    for (let i = 0; i < 40; i++) processor.process([[]]);
    expect(sent.at(-1)?.n).toBe(1);
  });
});

describe("politique — ce que chaque `kind` autorise (epic §5)", () => {
  it("broadcast : la mesure et le NIVEAU (fader, mute) — aucun traitement", () => {
    expect(POLICY.broadcast).toEqual(["level", "loudness", "fader", "mute"]);
    for (const t of [
      "gain",
      "insert",
      "channels",
      "pan",
      "normalize",
      "ducking",
      "spatial",
    ] as const)
      expect(allows("broadcast", t)).toBe(false);
    // Le gain d'ENTRÉE et le niveau dans le mix sont deux choses.
    expect(allows("voice", "fader") && allows("music", "fader")).toBe(true);
  });

  it("music : gain, mute, vumètre, ducking ; ni spatialisation, ni traitements voix", () => {
    for (const t of ["gain", "mute", "level", "ducking"] as const)
      expect(allows("music", t)).toBe(true);
    for (const t of [
      "spatial",
      "noiseReduction",
      "voiceCompressor",
      "voicePreset",
      "speech",
    ] as const)
      expect(allows("music", t)).toBe(false);
  });

  it("voice : spatialisation et préréglage voix, pas de ducking", () => {
    expect(allows("voice", "spatial")).toBe(true);
    expect(allows("voice", "voicePreset")).toBe(true);
    expect(allows("voice", "ducking")).toBe(false);
  });

  it("un traitement interdit lève une erreur qui dit lequel", () => {
    expect(() => assertAllowed("music", "gain")).not.toThrow();
    let caught: unknown = null;
    try {
      assertAllowed("broadcast", "gain");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(MediaPolicyError);
    expect(caught instanceof MediaPolicyError && caught.message).toBe(
      "traitement « gain » interdit sur une source broadcast",
    );
  });
});

describe("pistes — sélecteur de programme", () => {
  const tracks = [
    { id: "0", lang: "fra", label: "" },
    { id: "1", lang: "qaa", label: "" },
    { id: "2", lang: "qad", label: "" },
    { id: "3", lang: "deu", label: "Deutsch (Original)" },
    { id: "4", lang: "xyz", label: "" },
  ];

  it("nomme une piste par son libellé, sinon sa langue, sinon son code", () => {
    expect(tracks.map(trackLabel)).toEqual([
      "Français",
      "Version originale",
      "Audiodescription",
      "Deutsch (Original)",
      "XYZ",
    ]);
    expect(trackLabel({ id: "9", lang: "", label: " " })).toBe("Piste");
  });

  it("dit le rôle : version originale, audiodescription", () => {
    expect(trackRole("fra")).toBe("main");
    expect(trackRole("QAA")).toBe("original");
    expect(trackRole("qad")).toBe("description");
    expect(trackRole("xyz")).toBe("alternate");
  });

  it("retrouve la langue préférée si la chaîne la diffuse", () => {
    expect(preferredTrack(tracks, "qad")).toBe("2");
    expect(preferredTrack(tracks, "QAA")).toBe("1");
    expect(preferredTrack(tracks, "ita")).toBeNull();
    expect(preferredTrack(tracks, null)).toBeNull();
    expect(preferredTrack([], "fra")).toBeNull();
  });

  it("rend le `Program` de l'epic : des `TrackDescriptor` de kind music", () => {
    const program = toProgram("ch2", "Chaîne 2", tracks.slice(0, 2));
    expect(program).toEqual({
      id: "ch2",
      label: "Chaîne 2",
      tracks: [
        {
          id: "0",
          kind: "music",
          layout: "stereo",
          label: "Français",
          programId: "ch2",
          lang: "fra",
          role: "main",
        },
        {
          id: "1",
          kind: "music",
          layout: "stereo",
          label: "Version originale",
          programId: "ch2",
          lang: "qaa",
          role: "original",
        },
      ],
    });
  });
});

describe("session — état dérivé", () => {
  it("sans contexte, la session attend un geste", () => {
    expect(deriveSessionState(null)).toBe("suspended");
  });

  it("relaie les états natifs", () => {
    expect(deriveSessionState("running")).toBe("running");
    expect(deriveSessionState("closed")).toBe("closed");
    expect(deriveSessionState("suspended")).toBe("suspended");
    // Safari : état non standard, relayé tel quel.
    expect(deriveSessionState("interrupted")).toBe("interrupted");
  });

  it("ne déduit jamais : un état inconnu compte comme `suspended` (ADR D4)", () => {
    expect(deriveSessionState("")).toBe("suspended");
    expect(deriveSessionState("autre")).toBe("suspended");
  });

  it("rend les latences en millisecondes, `null` quand le navigateur se tait", () => {
    expect(latencyOf({ baseLatency: 0.0213, outputLatency: 0.048 })).toEqual({
      base: 21.3,
      output: 48,
    });
    expect(latencyOf({})).toEqual({ base: null, output: null });
  });
});

/** Contexte factice : juste ce que la session touche (aucun graphe). */
function fakeContext(resume: () => Promise<void>) {
  const listeners = new Set<() => void>();
  const ctx = {
    state: "suspended",
    baseLatency: 0.01,
    outputLatency: 0.02,
    sampleRate: 48000,
    addEventListener: (_type: string, l: () => void) => listeners.add(l),
    resume,
    suspend: () => Promise.resolve(),
    close: () => {
      ctx.state = "closed";
      return Promise.resolve();
    },
    emit: (state: string) => {
      ctx.state = state;
      for (const l of listeners) l();
    },
  };
  return ctx;
}
type FakeContext = ReturnType<typeof fakeContext>;
/** La session ne lit que la surface ci-dessus : le factice lui suffit. */
const asContext = (fake: FakeContext) => fake as unknown as AudioContext;
const running = (): FakeContext => {
  const fake: FakeContext = fakeContext(() => {
    fake.emit("running");
    return Promise.resolve();
  });
  return fake;
};

/** Le bus : un vrai `Service` de `nodefony/client`, comme en production. */
const bus = () => new Service("media-test");

describe("session — unlock, resume, interrupted", () => {
  it("unlock() fait tourner le contexte et publie l'état", async () => {
    const fake = running();
    const events = bus();
    const session = createAudioSession(events, {
      createContext: () => asContext(fake),
    });
    const seen: string[] = [];
    listenMedia(events, "onSessionState", (s) => seen.push(s));
    expect(session.state).toBe("suspended");
    expect(session.context).toBeNull();
    expect(session.latency).toEqual({ base: null, output: null });
    expect(await session.unlock()).toBe("running");
    expect(seen).toEqual(["running"]);
    expect(session.latency).toEqual({ base: 10, output: 20 });
  });

  it("resume() rejeté : reste `suspended` (jamais déduit, ADR D4), puis `running` quand l'audio revient", async () => {
    const fake = fakeContext(() => Promise.reject(new Error("refusé")));
    const events = bus();
    const seen: string[] = [];
    listenMedia(events, "onSessionState", (s) => seen.push(s));
    const session = createAudioSession(events, {
      createContext: () => asContext(fake),
    });
    expect(await session.unlock()).toBe("suspended");
    expect(seen).toEqual([]);
    fake.emit("running");
    expect(session.state).toBe("running");
    expect(seen).toEqual(["running"]);
  });

  it("`interrupted` fourni par le navigateur : relayé et publié", async () => {
    const fake = running();
    const events = bus();
    const seen: string[] = [];
    listenMedia(events, "onSessionState", (s) => seen.push(s));
    const session = createAudioSession(events, {
      createContext: () => asContext(fake),
    });
    await session.unlock();
    fake.emit("interrupted");
    expect(session.state).toBe("interrupted");
    expect(seen).toEqual(["running", "interrupted"]);
  });

  it("resume() sans réponse (Chrome sans geste) : la main revient au bout du délai, `suspended`", async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeContext(() => new Promise<void>(() => undefined));
      const session = createAudioSession(bus(), {
        createContext: () => asContext(fake),
        resumeTimeoutMs: 500,
      });
      const pending = session.unlock();
      await vi.advanceTimersByTimeAsync(500);
      expect(await pending).toBe("suspended");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("un seul contexte, même après plusieurs unlock()", async () => {
    let created = 0;
    const fake = running();
    const session = createAudioSession(bus(), {
      createContext: () => {
        created++;
        return asContext(fake);
      },
    });
    await session.unlock();
    await session.unlock();
    expect(created).toBe(1);
  });

  it("close() ferme la session pour de bon", async () => {
    const fake = running();
    const session = createAudioSession(bus(), {
      createContext: () => asContext(fake),
    });
    await session.unlock();
    await session.close();
    expect(session.state).toBe("closed");
  });
});

describe("garde-fous — ce qui ne doit pas passer par Web Audio", () => {
  const ok = {
    transport: "mse" as const,
    src: "blob:https://app.example/8a1f",
    hasAudioContext: true,
  };
  const video = (src: string) =>
    ({ currentSrc: src, src: "" }) as unknown as HTMLMediaElement;
  const nowhere = {} as unknown as AudioNode;

  it("accepte une lecture hls.js (MSE, blob:)", () => {
    expect(routeRefusal(ok)).toBeNull();
  });

  it("refuse le HLS natif, même avec une adresse blob:", () => {
    const refusal = routeRefusal({ ...ok, transport: "native" });
    expect(refusal).toBeInstanceOf(MediaRouteError);
    expect(refusal?.reason).toBe("native-hls");
  });

  it("refuse un manifeste lu directement, quoi que dise le transport", () => {
    expect(
      routeRefusal({
        ...ok,
        src: "https://media.example/hls/201/sd/live.m3u8",
      })?.reason,
    ).toBe("not-mse");
  });

  it("radio d'une autre origine : acceptée avec crossOrigin, refusée sans (silence garanti)", () => {
    const radio = {
      ...ok,
      transport: "cors",
      src: "https://radio.example/stream-hifi.aac",
    } as const;
    expect(routeRefusal({ ...radio, crossOrigin: "anonymous" })).toBeNull();
    expect(routeRefusal({ ...radio, crossOrigin: null })?.reason).toBe(
      "not-cors",
    );
    expect(routeRefusal(radio)?.reason).toBe("not-cors");
  });

  it("refuse tant que la vidéo n'a pas d'adresse, ou sans Web Audio", () => {
    expect(routeRefusal({ ...ok, src: "" })?.reason).toBe("not-ready");
    expect(routeRefusal({ ...ok, hasAudioContext: false })?.reason).toBe(
      "no-web-audio",
    );
  });

  it("attach() refuse le natif avant de toucher au contexte", () => {
    const engine = createAudioEngine(bus());
    expect(() =>
      engine.attach(
        video("blob:https://app.example/1"),
        { kind: "music", transport: "native" },
        nowhere,
      ),
    ).toThrow(MediaRouteError);
    expect(engine.attached).toBeNull();
  });

  it("attach() refuse tant que la session ne tourne pas", async () => {
    const fake = fakeContext(() => Promise.reject(new Error("refusé")));
    const engine = createAudioEngine(bus(), {
      createContext: () => asContext(fake),
    });
    await engine.session.unlock();
    expect(
      engine.refusal(video("blob:https://app.example/1"), {
        kind: "music",
        transport: "mse",
      })?.reason,
    ).toBe("not-running");
    const tv = createPlayerAudio(bus(), {
      createContext: () => asContext(fake),
    });
    await tv.engine.session.unlock();
    expect(() => tv.attach(video("blob:https://app.example/1"), "mse")).toThrow(
      MediaRouteError,
    );
    expect(tv.active).toBe(false);
  });
});

describe("tranche TV — préréglages et réglages", () => {
  it("mode nuit : compresseur dans les bornes de DynamicsCompressorNode", () => {
    expect(NIGHT_MODE.threshold).toBeGreaterThanOrEqual(-100);
    expect(NIGHT_MODE.threshold).toBeLessThan(-20);
    expect(NIGHT_MODE.knee).toBeGreaterThanOrEqual(0);
    expect(NIGHT_MODE.knee).toBeLessThanOrEqual(40);
    expect(NIGHT_MODE.ratio).toBeGreaterThanOrEqual(4);
    expect(NIGHT_MODE.ratio).toBeLessThanOrEqual(20);
    expect(NIGHT_MODE.attack).toBeLessThan(0.02);
    expect(NIGHT_MODE.release).toBeLessThanOrEqual(1);
    expect(NIGHT_MODE.trimDb).toBeLessThanOrEqual(0);
  });

  it("dialogue : le centre monte, les côtés baissent, le fader absorbe la bosse", () => {
    expect(DIALOGUE.midDb).toBeGreaterThan(0);
    expect(DIALOGUE.sideDb).toBeLessThan(0);
    expect(DIALOGUE.presenceHz).toBeGreaterThanOrEqual(2000);
    expect(DIALOGUE.presenceHz).toBeLessThanOrEqual(4000);
    expect(-DIALOGUE.trimDb).toBeGreaterThanOrEqual(DIALOGUE.midDb);
    expect(Object.isFrozen(DIALOGUE)).toBe(true);
    expect(Object.isFrozen(NIGHT_MODE)).toBe(true);
    expect(RAMP_TAU_S).toBeCloseTo(0.01, 10);
  });

  it("la façade retient les réglages demandés avant tout branchement", () => {
    const tv = createPlayerAudio(bus());
    tv.apply({ ...NEUTRAL_SETTINGS, night: true, mono: true, gainDb: 40 });
    expect(tv.settings).toEqual({
      ...NEUTRAL_SETTINGS,
      night: true,
      mono: true,
      gainDb: GAIN_MAX_DB,
    });
    tv.apply(NEUTRAL_SETTINGS);
    expect(isNeutral(tv.settings)).toBe(true);
    expect(tv.active).toBe(false);
    expect(tv.bands).toBeNull();
    expect(tv.loudness).toBeNull();
    expect(tv.loudnessStatus).toBe("off");
    expect(tv.spectrum(new Float32Array(10))).toBe(false);
    expect(tv.reduction()).toBe(0);
    expect(tv.normalizationDb).toBe(0);
  });

  it("des réglages relus du stockage retombent au neutre s'ils sont douteux", () => {
    expect(sanitizeSettings(null)).toEqual(NEUTRAL_SETTINGS);
    expect(sanitizeSettings("nuit")).toEqual(NEUTRAL_SETTINGS);
    expect(sanitizeSettings({ night: "oui", gainDb: "fort" })).toEqual(
      NEUTRAL_SETTINGS,
    );
    expect(
      sanitizeSettings({
        night: true,
        dialogue: true,
        normalize: true,
        gainDb: 99,
      }),
    ).toEqual({
      ...NEUTRAL_SETTINGS,
      night: true,
      dialogue: true,
      normalize: true,
      gainDb: GAIN_MAX_DB,
    });
    // JSON ne sait pas écrire −∞ : il devient `null`, donc 0 dB.
    expect(
      sanitizeSettings(JSON.parse(JSON.stringify({ gainDb: -Infinity }))),
    ).toEqual(NEUTRAL_SETTINGS);
    expect(isNeutral({ ...NEUTRAL_SETTINGS, lowCut: true })).toBe(false);
  });
});

describe("normalisation d'intensité entre chaînes", () => {
  const reading = (integrated: number, maxPeak: number): ILoudness => ({
    momentary: integrated,
    shortTerm: integrated,
    integrated,
    maxPeak,
    atMs: 0,
  });

  it("attend 3 s de mesure avant de corriger", () => {
    expect(normalizerGain(reading(-30, -12), 29, 0)).toBe(0);
    expect(normalizerGain(reading(-Infinity, -Infinity), 100, 2)).toBe(2);
  });

  it("ramène une chaîne forte ou faible à −23 LUFS", () => {
    expect(NORMALIZER.targetLufs).toBe(-23);
    expect(normalizerGain(reading(-17, -1), 60, 0)).toBe(-6);
    expect(normalizerGain(reading(-27, -12), 60, 0)).toBe(4);
  });

  it("borne la correction : −12 dB au plus bas, +9 au plus haut", () => {
    expect(normalizerGain(reading(-3, 0), 60, 0)).toBe(-12);
    expect(normalizerGain(reading(-45, -30), 60, 0)).toBe(9);
  });

  it("ne remonte jamais une chaîne jusqu'à l'écrêtage", () => {
    // Il manque 6 dB, mais la crête est à −3 dBFS : 2 dB de marge sous −1.
    expect(normalizerGain(reading(-29, -3), 60, 0)).toBe(2);
    // Crête déjà au plafond : aucune remontée.
    expect(normalizerGain(reading(-29, -0.2), 60, 0)).toBe(0);
  });

  it("ignore un écart de moins de 0,5 dB (pas de pompage)", () => {
    expect(normalizerGain(reading(-23.3, -6), 60, 0)).toBe(0);
    expect(normalizerGain(reading(-19.2, -6), 60, -4)).toBe(-4);
    expect(normalizerGain(reading(-18.4, -6), 60, -4)).toBe(-4.6);
  });
});

describe("signaux de référence", () => {
  it("le bruit est déterministe, le sinus n'a pas de saut", () => {
    expect(noise(0.5, 0.01, 48000, 7)).toEqual(noise(0.5, 0.01, 48000, 7));
    const tone = sine(1000, 0, 0.1, 48000);
    // Pente maximale d'un sinus : 2π f / fs.
    expect(maxStep(tone)).toBeLessThanOrEqual((2 * Math.PI * 1000) / 48000);
  });
});

describe("repli des tiers d'octave en octaves", () => {
  it("additionne les puissances de trois tiers ; le plancher ne s'additionne pas", async () => {
    const { foldToOctaves } = await import("../src/index");
    const thirds = new Float32Array(28).fill(-72);
    thirds[14] = -30; // 800 Hz
    thirds[15] = -30; // 1 kHz
    thirds[16] = -30; // 1,25 kHz
    const out = new Float32Array(10);
    foldToOctaves(thirds, out, -72);
    // Trois bandes égales : +4,77 dB.
    expect(out[5]).toBeCloseTo(-30 + 10 * Math.log10(3), 4);
    expect(out[0]).toBe(-Infinity);
    expect(out[9]).toBe(-Infinity);
  });
});

describe("socle nodefony/client — le média est un service du kernel client", () => {
  const kernel = () =>
    new NodefonyKernel({
      realtime: false,
      banner: false,
      browserEvents: false,
    });

  it("MediaService est un Service Nodefony : nom, conteneur, centre de notification", () => {
    const media = new MediaService();
    expect(media).toBeInstanceOf(Service);
    expect(media.getName()).toBe(MEDIA_SERVICE);
    expect(media.container).not.toBeNull();
    expect(media.notificationsCenter).toBeDefined();
    expect(media.audio.active).toBe(false);
    expect(media.meters.layout).toBeNull();
  });

  it("composeMedia l'enregistre dans le registre typé du kernel, une seule fois", () => {
    const k = kernel();
    const media = composeMedia(k);
    expect(k.has(MEDIA_SERVICE)).toBe(true);
    expect(k.get("media")).toBe(media);
    expect(composeMedia(k)).toBe(media);
  });

  it("sans kernel (opt-in strict, ADR-0007 D7), le service vit nu", () => {
    const media = composeMedia(null);
    expect(media).toBeInstanceOf(MediaService);
    expect(composeMedia(null)).not.toBe(media);
  });

  it("l'état de session part sur le bus du service — abonnement typé ou `Service.on`", async () => {
    const fake = running();
    const media = new MediaService({ createContext: () => asContext(fake) });
    const typed: string[] = [];
    const raw: unknown[] = [];
    const off = media.subscribe("onSessionState", (s) => typed.push(s));
    media.on("onSessionState", (s: unknown) => raw.push(s));
    await media.audio.engine.session.unlock();
    expect(typed).toEqual(["running"]);
    expect(raw).toEqual(["running"]);
    off();
    await media.audio.close();
    expect(typed).toEqual(["running"]);
    expect(raw).toEqual(["running", "closed"]);
  });

  it("le choix d'une piste est publié avec son TrackDescriptor (`onTrack`)", () => {
    const media = new MediaService();
    const seen: unknown[] = [];
    media.subscribe("onTrack", (t) => seen.push(t));
    const tracks = [
      { id: "0", lang: "fra", label: "" },
      { id: "1", lang: "qad", label: "" },
    ];
    media.announceTrack("ch2", tracks, "1");
    media.announceTrack("ch2", tracks, "inconnue");
    expect(seen).toEqual([
      {
        id: "1",
        kind: "music",
        layout: "stereo",
        label: "Audiodescription",
        programId: "ch2",
        lang: "qad",
        role: "description",
      },
    ]);
  });

  it("fireMedia / listenMedia : le bus transporte, le compilateur type", () => {
    const events = bus();
    const got: number[] = [];
    const off = listenMedia(events, "onNormalization", (db) => got.push(db));
    fireMedia(events, "onNormalization", -6.6);
    off();
    fireMedia(events, "onNormalization", 3);
    expect(got).toEqual([-6.6]);
  });

  it("le MODÈLE reste isomorphe : aucun import de nodefony/client, aucun symbole DOM", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const dir = new URL("../src/model/", import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThanOrEqual(8);
    for (const f of files) {
      const code = readFileSync(new URL(f, dir), "utf8")
        // Les commentaires citent Web Audio ; seul le code compte.
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      expect(code, f).not.toMatch(/from "nodefony/);
      expect(code, f).not.toMatch(
        /\b(document|window|navigator|AudioContext|AudioNode|AudioParam|HTMLElement|HTMLMediaElement|requestAnimationFrame|localStorage)\b/,
      );
    }
  });
});

describe("worklet de crêtes — le texte envoyé au fil audio", () => {
  interface IFakeLevels {
    port: { onmessage: ((e: { data: unknown }) => void) | null };
    process(inputs: Float32Array[][]): boolean;
  }
  const boot = (every: number) => {
    const sent: Float32Array[] = [];
    const registered = new Map<
      string,
      new (o: { processorOptions?: unknown }) => IFakeLevels
    >();
    class Base {
      port = {
        onmessage: null as ((e: { data: unknown }) => void) | null,
        // Le clonage structuré d'un vrai port copie le tableau.
        postMessage: (m: Float32Array) => sent.push(Float32Array.from(m)),
      };
    }
    const scope = {
      AudioWorkletProcessor: Base,
      registerProcessor: (
        name: string,
        ctor: new (o: { processorOptions?: unknown }) => IFakeLevels,
      ) => registered.set(name, ctor),
    };
    // Évalué SEUL, comme dans l'AudioWorkletGlobalScope.
    // oxlint-disable-next-line no-new-func
    new Function("globalThis", levelsWorkletSource())(scope);
    const Processor = registered.get(LEVELS_PROCESSOR);
    if (Processor === undefined) throw new Error("processeur non enregistré");
    return { processor: new Processor({ processorOptions: { every } }), sent };
  };
  const block = (...values: number[]) => {
    const b = new Float32Array(128);
    values.forEach((v, i) => (b[i * 7] = v));
    return b;
  };

  it("crête par canal et par entrée, tous les `every` blocs, puis remise à zéro", () => {
    const { processor, sent } = boot(2);
    const silent = new Float32Array(128);
    // Entrée 0 stéréo, entrée 1 libre (aucun canal), entrée 2 : gauche seule.
    processor.process([
      [block(0.25, -0.5), block(0.1)],
      [],
      [block(0.3), silent],
    ]);
    expect(sent).toHaveLength(0);
    processor.process([[block(0.4), block(-0.9)], [], [silent, silent]]);
    expect(sent).toHaveLength(1);
    expect(Array.from(sent[0] ?? [])).toEqual(
      [0.5, 0.9, 0, 0, 0.3, 0].map((v) => Math.fround(v)),
    );
    processor.process([[block(0.2), silent], [], [silent, silent]]);
    processor.process([[silent, silent], [], [silent, silent]]);
    expect(Array.from(sent[1] ?? [])[0]).toBeCloseTo(0.2, 6);
  });

  it("silence : un envoi à zéro, puis plus rien ; « stop » libère le nœud", () => {
    const { processor, sent } = boot(1);
    const silent = new Float32Array(128);
    processor.process([[block(0.5), block(0.5)]]);
    processor.process([[silent, silent]]);
    processor.process([[silent, silent]]);
    processor.process([[silent, silent]]);
    expect(sent).toHaveLength(2);
    expect(Array.from(sent[1] ?? [])).toEqual([0, 0]);
    expect(processor.process([[silent, silent]])).toBe(true);
    processor.port.onmessage?.({ data: "stop" });
    expect(processor.process([[silent, silent]])).toBe(false);
  });
});

/** Passe un signal au détecteur par blocs de 128, comme le fil audio. */
function detect(
  signal: Float32Array,
  sampleRate: number,
  options?: IVoiceActivityOptions,
): { speaking: number; transitions: number; first: number } {
  const detector = voiceActivityKernel().createDetector(sampleRate, options);
  let on = 0;
  let first = -1;
  for (let at = 0; at < signal.length; at += 128) {
    const block = signal.subarray(at, Math.min(at + 128, signal.length));
    detector.process([block], block.length);
    if (detector.speaking) {
      on += block.length;
      if (first < 0) first = at / sampleRate;
    }
  }
  return {
    speaking: on / signal.length,
    transitions: detector.transitions,
    first,
  };
}

describe("détection de parole — le noyau (nodefony-core#1097)", () => {
  const voice = readVoice();

  it("l'extrait LibriVox est reconnu comme une voix, presque d'un bout à l'autre", () => {
    const r = detect(voice.samples, voice.sampleRate);
    expect(r.first).toBeGreaterThanOrEqual(0);
    expect(r.first).toBeLessThan(0.3);
    expect(r.speaking).toBeGreaterThan(0.85);
    // La tenue de 400 ms couvre les respirations : « parle » ne clignote pas.
    expect(r.transitions).toBeLessThanOrEqual(3);
  });

  it("un bruit rose à −20 dBFS n'est jamais une voix (16 et 48 kHz)", () => {
    for (const rate of [16000, 48000]) {
      const pink = pinkNoise(rate, -20);
      const r = detect(pink, rate);
      expect(r.speaking).toBe(0);
      expect(r.transitions).toBe(0);
    }
  });

  it("un silence n'est jamais une voix", () => {
    const r = detect(new Float32Array(48000 * 2), 48000);
    expect(r.speaking).toBe(0);
    expect(r.transitions).toBe(0);
  });

  it("la voix dans le bruit rose (rapport signal sur bruit 10 dB) reste une voix", () => {
    const pink = pinkNoise(voice.sampleRate, -33);
    const mixed = voice.samples.map((x, i) => x + (pink[i] ?? 0));
    expect(detect(mixed, voice.sampleRate).speaking).toBeGreaterThan(0.75);
  });

  it("la voix se tait : « parle » s'éteint après la tenue, pas avant", () => {
    const silence = new Float32Array(voice.sampleRate * 2);
    const both = new Float32Array(voice.samples.length + silence.length);
    both.set(voice.samples);
    const detector = voiceActivityKernel().createDetector(voice.sampleRate, {
      holdMs: 400,
    });
    let off = -1;
    for (let at = 0; at < both.length; at += 128) {
      const block = both.subarray(at, Math.min(at + 128, both.length));
      const was = detector.speaking;
      detector.process([block], block.length);
      if (was && !detector.speaking) off = at / voice.sampleRate;
    }
    const end = voice.samples.length / voice.sampleRate;
    expect(off).toBeGreaterThan(end + 0.3);
    expect(off).toBeLessThan(end + 0.6);
  });

  it("l'enveloppe de présence monte et descend en rampe, sans saut", () => {
    const detector = voiceActivityKernel().createDetector(voice.sampleRate, {
      attackMs: 150,
      releaseMs: 800,
    });
    const tail = new Float32Array(voice.sampleRate * 2);
    const both = new Float32Array(voice.samples.length + tail.length);
    both.set(voice.samples);
    const envelope = new Float32Array(both.length);
    for (let at = 0; at < both.length; at += 128) {
      const n = Math.min(128, both.length - at);
      detector.process(
        [both.subarray(at, at + n)],
        n,
        envelope.subarray(at, at + n),
      );
    }
    let step = 0;
    for (let i = 1; i < envelope.length; i++)
      step = Math.max(
        step,
        Math.abs((envelope[i] ?? 0) - (envelope[i - 1] ?? 0)),
      );
    // Pente la plus raide : la montée, 1 en 150 ms.
    expect(step).toBeLessThanOrEqual((1 / (0.15 * voice.sampleRate)) * 1.001);
    expect(
      Math.max(...envelope.subarray(voice.sampleRate, 2 * voice.sampleRate)),
    ).toBe(1);
    expect(envelope[envelope.length - 1]).toBe(0);
  });

  it("configure() à chaud : l'état est gardé, la nouvelle tenue vaut pour la suite", () => {
    const silence = new Float32Array(voice.sampleRate * 2);
    const both = new Float32Array(voice.samples.length + silence.length);
    both.set(voice.samples);
    const detector = voiceActivityKernel().createDetector(voice.sampleRate);
    let off = -1;
    let changes = -1;
    for (let at = 0; at < both.length; at += 128) {
      const t = at / voice.sampleRate;
      if (changes < 0 && t >= 2) {
        expect(detector.speaking).toBe(true);
        changes = detector.transitions;
        detector.configure({ holdMs: 1000 });
        // Rien ne repart de zéro : toujours « parle », aucun changement.
        expect(detector.speaking).toBe(true);
        expect(detector.transitions).toBe(changes);
      }
      const was = detector.speaking;
      const block = both.subarray(at, Math.min(at + 128, both.length));
      detector.process([block], block.length);
      if (was && !detector.speaking) off = t;
    }
    const end = voice.samples.length / voice.sampleRate;
    expect(off).toBeGreaterThan(end + 0.9);
    expect(off).toBeLessThan(end + 1.2);
  });

  it("le worklet voyage par son texte : évalué seul, il détecte et ne parle qu'aux changements", () => {
    interface IFakeVoice {
      process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
    }
    const sent: unknown[] = [];
    const registered = new Map<
      string,
      new (o: { processorOptions?: unknown }) => IFakeVoice
    >();
    class Base {
      port = { postMessage: (m: unknown) => sent.push(m) };
    }
    const scope = {
      sampleRate: voice.sampleRate,
      currentTime: 0,
      AudioWorkletProcessor: Base,
      registerProcessor: (
        name: string,
        ctor: new (o: { processorOptions?: unknown }) => IFakeVoice,
      ) => registered.set(name, ctor),
    };
    // Évalué SEUL, comme dans l'AudioWorkletGlobalScope.
    // oxlint-disable-next-line no-new-func
    new Function("globalThis", voiceActivityWorkletSource())(scope);
    const Processor = registered.get(VOICE_ACTIVITY_PROCESSOR);
    if (Processor === undefined) throw new Error("processeur non enregistré");
    const processor = new Processor({ processorOptions: { attackMs: 50 } });
    const both = new Float32Array(voice.samples.length + voice.sampleRate);
    both.set(voice.samples);
    const presence = new Float32Array(128);
    let peak = 0;
    for (let at = 0; at + 128 <= both.length; at += 128) {
      scope.currentTime = at / voice.sampleRate;
      processor.process([[both.subarray(at, at + 128)]], [[presence]]);
      peak = Math.max(peak, ...presence);
    }
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ s: true });
    expect(sent[1]).toMatchObject({ s: false });
    expect(peak).toBe(1);
  });
});

describe("programmes — regrouper les pistes d'une source (nodefony-core#1099)", () => {
  const regie = (
    id: string,
    label: string,
    extra: Partial<ITrackDescriptor> = {},
  ): ITrackDescriptor => ({
    id,
    kind: "broadcast",
    layout: "stereo",
    label,
    deviceId: "regie",
    ...extra,
  });

  it("deux pistes broadcast d'un même deviceId : une source, deux programmes", () => {
    const sources = listPrograms([
      regie("t0", "Mixage"),
      regie("t1", "Ambiance"),
    ]);
    expect(sources).toHaveLength(1);
    expect(sources[0]?.id).toBe("regie");
    expect(sources[0]?.programs.map((p) => p.label)).toEqual([
      "Ambiance",
      "Mixage",
    ]);
    expect(sources[0]?.programs.map((p) => p.tracks.length)).toEqual([1, 1]);
  });

  it("l'ordre et les identifiants ne dépendent pas de l'ordre d'arrivée ni des index", () => {
    const first = toProgram("ch1", "Chaîne 1", [
      { id: "0", lang: "qaa", label: "" },
      { id: "1", lang: "fra", label: "" },
      { id: "2", lang: "qad", label: "" },
    ]).tracks;
    // Réouverture : mêmes langues, autres index, autre ordre.
    const again = toProgram("ch1", "Chaîne 1", [
      { id: "7", lang: "qad", label: "" },
      { id: "5", lang: "fra", label: "" },
      { id: "6", lang: "qaa", label: "" },
    ]).tracks;
    const ids = (t: ITrackDescriptor[]) =>
      listPrograms(t)[0]?.programs.map((p) => p.id);
    expect(ids(first)).toEqual(["ch1/fra", "ch1/qaa", "ch1/qad"]);
    expect(ids(again)).toEqual(ids(first));
  });

  it("findProgram retrouve un programme par sa langue d'une ouverture à l'autre", () => {
    const [source] = listPrograms(
      toProgram("ch1", "Chaîne 1", [
        { id: "9", lang: "fra", label: "" },
        { id: "4", lang: "qaa", label: "" },
      ]).tracks,
    );
    if (source === undefined) throw new Error("aucune source");
    expect(findProgram(source, "ch1/qaa")?.tracks[0]?.id).toBe("4");
    expect(findProgram(source, "autre/QAA")?.tracks[0]?.id).toBe("4");
    expect(findProgram(source, "deu")).toBeNull();
  });

  it("deux pistes de même langue sont départagées, une piste sans source est seule", () => {
    const sources = listPrograms([
      regie("a", "Anglais 1", { lang: "eng" }),
      regie("b", "Anglais 2", { lang: "eng" }),
      { id: "solo", kind: "music", layout: "stereo", label: "Seule" },
    ]);
    expect(sources.map((s) => s.id)).toEqual(["regie", "solo"]);
    expect(sources[0]?.programs.map((p) => p.id)).toEqual([
      "regie/eng#a",
      "regie/eng#b",
    ]);
    expect(sources[1]?.programs.map((p) => p.id)).toEqual(["solo/seule"]);
  });

  it("une langue, trois écritures : la TNT dit fre, le manifeste HLS fr, l'epic fra", () => {
    for (const code of ["fr", "fre", "FRA", "fr-FR", "fr_CA", " fra "])
      expect(canonicalLang(code)).toBe("fra");
    expect(canonicalLang("ger")).toBe("deu");
    expect(canonicalLang("en-GB")).toBe("eng");
    // Codes d'usage local et noms : tels quels.
    expect(canonicalLang("QAA")).toBe("qaa");
    expect(canonicalLang("voix-off")).toBe("voix-off");
    expect(canonicalLang("")).toBe("");
    expect(trackRole("fr-FR")).toBe("main");
  });

  it("la préférence retenue sur un lecteur retrouve sa piste sur l'autre", () => {
    // Un manifeste HLS dit « fr » ; un flux TS dit « fre ».
    const ts = [
      { id: "0", lang: "qaa", label: "" },
      { id: "1", lang: "fre", label: "" },
    ];
    expect(preferredTrack(ts, "fr")).toBe("1");
    const fromTs = listPrograms(toProgram("ch1", "Chaîne 1", ts).tracks);
    const fromHls = listPrograms(
      toProgram("ch1", "Chaîne 1", [
        { id: "a1", lang: "fr", label: "" },
        { id: "a0", lang: "qaa", label: "" },
      ]).tracks,
    );
    const ids = (s: typeof fromTs) => s[0]?.programs.map((p) => p.id);
    expect(ids(fromTs)).toEqual(["ch1/fra", "ch1/qaa"]);
    expect(ids(fromHls)).toEqual(ids(fromTs));
    const [source] = fromHls;
    if (source === undefined) throw new Error("aucune source");
    expect(findProgram(source, "ch1/fre")?.tracks[0]?.id).toBe("a1");
    expect(findProgram(source, "ch2/fr-FR")?.tracks[0]?.id).toBe("a1");
  });
});

describe("langues d'une chaîne lues ensemble : rendus, décalage, recalage (nodefony-core#1099)", () => {
  it("les rendus audio d'un manifeste : nom, langue, adresse résolue ; un rendu mêlé à la vidéo est écarté", () => {
    const master = [
      "#EXTM3U",
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Français",LANGUAGE="fr",DEFAULT=YES,AUTOSELECT=YES,URI="a1.m3u8?v=ab"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Audiodescription, voix",LANGUAGE="qad",DEFAULT=NO,AUTOSELECT=NO,URI="a2.m3u8?v=ab"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Mêlée",LANGUAGE="en",DEFAULT=NO',
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="st",NAME="ST",URI="st.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=4000000,AUDIO="aud"',
      "tsv.m3u8?v=ab",
    ].join("\r\n");
    const base = "https://media.example/hls/201/sd/master.m3u8?v=ab&min=1";
    expect(parseAudioRenditions(master, base)).toEqual([
      {
        name: "Français",
        lang: "fr",
        url: "https://media.example/hls/201/sd/a1.m3u8?v=ab",
        isDefault: true,
        autoselect: true,
      },
      {
        name: "Audiodescription, voix",
        lang: "qad",
        url: "https://media.example/hls/201/sd/a2.m3u8?v=ab",
        isDefault: false,
        autoselect: false,
      },
    ]);
  });

  /** Bruit déterministe (générateur de Park-Miller). */
  const noiseOf = (n: number, seed: number): Float32Array => {
    const out = new Float32Array(n);
    let s = seed;
    for (let i = 0; i < n; i++) {
      s = (s * 16807) % 2147483647;
      out[i] = s / 2147483647 - 0.5;
    }
    return out;
  };

  it("le fond commun sous deux voix différentes : le décalage retrouvé à l'échantillon près", () => {
    const n = 4096;
    const bed = noiseOf(n + 100, 7);
    const [vf, vo] = [noiseOf(n, 11), noiseOf(n, 13)];
    // VO en retard de 37 échantillons sur la VF ; chaque voix aussi forte que le fond.
    const a = new Float32Array(n);
    const b = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      a[i] = (bed[i + 50] ?? 0) + (vf[i] ?? 0);
      b[i] = (bed[i + 50 - 37] ?? 0) + (vo[i] ?? 0);
    }
    const r = crossLag(a, b, 200);
    expect(r.lag).toBe(37);
    expect(r.rho).toBeGreaterThan(0.4);
    expect(r.rho).toBeLessThan(0.6);
    // Sans rapport : aucune corrélation à trouver.
    expect(crossLag(noiseOf(n, 3), noiseOf(n, 5), 200).rho).toBeLessThan(0.1);
  });

  it("recalage : un saut pour un grand écart, une vitesse douce pour un petit, rien sous 8 ms", () => {
    expect(driftStep(1.2)).toEqual({ seek: -1.2, playbackRate: 1 });
    expect(driftStep(-0.4)).toEqual({ seek: 0.4, playbackRate: 1 });
    expect(driftStep(0.005)).toEqual({ seek: 0, playbackRate: 1 });
    // En avance de 40 ms : joué 2 % plus lentement, rattrapé en 2 s.
    expect(driftStep(0.04)).toEqual({ seek: 0, playbackRate: 0.98 });
    expect(driftStep(-0.02).playbackRate).toBeCloseTo(1.01, 10);
    expect(driftStep(Number.NaN)).toEqual({ seek: 0, playbackRate: 1 });
  });
});
