/**
 * Page du banc `earsChrome.mts` (ADR D25, étape 2) : le coût d'une sortie
 * binaurale par enceintes virtuelles, dans le MOTEUR AUDIO DE CHROME.
 * Bundlée par rolldown ; `window.__earsBench()` rend les mesures.
 *
 * La mesure : le temps que met un `OfflineAudioContext` à rendre
 * {@link SECONDS} secondes de son — le même code de rendu que le temps réel,
 * sans la carte son. Divisé par la durée rendue, c'est la part d'un cœur
 * que le graphe occupe en temps réel. Chaque cas est rendu {@link PASSES}
 * fois, la médiane est gardée ({@link costs}).
 */
import { createAudioGraph, createConsole } from "../src/web/index";
import {
  HEADPHONE_BUS_CHANNELS,
  HEADPHONE_DIRECT,
  SPEAKER_LAYOUTS,
  consolePlacement,
  createBinauralDecoder,
  createVirtualSpeakers,
  sphericalHarmonics,
} from "../src/web/spatial/index";
import type { SpeakerLayoutName } from "../src/web/spatial/index";
import { KU100 } from "../src/web/spatial/ku100";

const SR = 48_000;
const SECONDS = 20;
const PASSES = 9;
/** Tranches placées de la console mesurée. */
const STRIPS = 12;

type Row = Record<string, number | string>;

const median = (values: number[]): number => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

/** Un bruit par canal, en boucle (générateur de Park-Miller : déterministe). */
function noises(ctx: BaseAudioContext, count: number): AudioBufferSourceNode {
  const buffer = ctx.createBuffer(count, SR, SR);
  let s = 1;
  for (let c = 0; c < count; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      s = (s * 48271) % 2147483647;
      data[i] = 0.1 * ((s / 2147483647) * 2 - 1);
    }
  }
  const node = ctx.createBufferSource();
  node.buffer = buffer;
  node.loop = true;
  node.start();
  return node;
}

/** La chaîne écrite en entier : matrice statique N → 16, puis le décodeur de D22. */
function written(
  ctx: BaseAudioContext,
  layout: SpeakerLayoutName,
  count: number,
): { input: AudioNode; output: AudioNode } {
  const input = ctx.createGain();
  input.channelCount = count;
  input.channelCountMode = "explicit";
  input.channelInterpretation = "discrete";
  const split = ctx.createChannelSplitter(count);
  const bus = ctx.createChannelMerger(HEADPHONE_BUS_CHANNELS);
  const decoder = createBinauralDecoder(ctx, KU100);
  input.connect(split);
  const y = new Float64Array(16);
  for (const s of SPEAKER_LAYOUTS[layout]) {
    if (s.lfe === true) continue;
    sphericalHarmonics(3, s.azimuth, s.elevation ?? 0, y);
    for (let h = 0; h < y.length; h++) {
      const g = y[h] ?? 0;
      // Comme un moteur le ferait : aucune case nulle n'a de nœud.
      if (g === 0) continue;
      const cell = ctx.createGain();
      cell.gain.value = g;
      split.connect(cell, s.channel);
      cell.connect(bus, 0, HEADPHONE_DIRECT + h);
    }
  }
  bus.connect(decoder.input);
  return { input, output: decoder.output };
}

type Chain = "aucune" | "virtuelles" | "ecrite";

/** Un contexte qui rend `seconds` d'un bruit à N canaux par la chaîne `chain`. */
function kit(
  layout: SpeakerLayoutName,
  chain: Chain,
  seconds: number,
): OfflineAudioContext {
  const count = SPEAKER_LAYOUTS[layout].length;
  const ctx = new OfflineAudioContext(2, SR * seconds, SR);
  const source = noises(ctx, count);
  if (chain === "aucune") {
    // Le socle : la source et un passage à N canaux, replié par la destination.
    const through = ctx.createGain();
    through.channelCount = count;
    through.channelCountMode = "explicit";
    through.channelInterpretation = "discrete";
    source.connect(through).connect(ctx.destination);
    return ctx;
  }
  const stage =
    chain === "virtuelles"
      ? createVirtualSpeakers(ctx, KU100, layout)
      : written(ctx, layout, count);
  source.connect(stage.input);
  stage.output.connect(ctx.destination);
  return ctx;
}

/** Une console en `layout`, {@link STRIPS} voix placées, avec ou sans le casque de la régie. */
function desk(
  layout: SpeakerLayoutName,
  ears: boolean,
  seconds: number,
): OfflineAudioContext {
  const ctx = new OfflineAudioContext(8, SR * seconds, SR);
  const graph = createAudioGraph(ctx);
  const mix = createConsole(graph, { spatial: consolePlacement });
  mix.listen({ mode: "speakers", layout });
  for (let i = 0; i < STRIPS; i++)
    mix
      .addChannel(`v${String(i)}`, { node: noises(ctx, 2), kind: "voice" })
      .place({ azimuth: -170 + (340 * i) / (STRIPS - 1) });
  if (ears) {
    const out = mix.addOutput("casque", {
      source: "monitor",
      destination: { kind: "stream" },
      format: "binaural",
      decoder: KU100,
    });
    // Hors ligne, aucun flux : la sortie est tirée par un câble muet vers la
    // destination (un nœud qui n'y mène pas ne serait pas calculé).
    const pull = ctx.createGain();
    pull.gain.value = 0;
    out.output.connect(pull).connect(ctx.destination);
  }
  return ctx;
}

/**
 * Le temps de rendu de chaque cas, en ms par seconde de son : le premier
 * (le socle) tel quel, les suivants EN PLUS du socle. Les cas sont rendus
 * tour à tour à chaque passe et la différence est prise dans la passe : une
 * machine dont la charge change pendant le banc décale les deux d'autant.
 * Médiane des passes.
 */
async function costs(
  makes: readonly (() => OfflineAudioContext)[],
): Promise<number[]> {
  const times: number[][] = makes.map(() => []);
  for (let p = 0; p < PASSES; p++) {
    let base = 0;
    for (const [k, make] of makes.entries()) {
      const ctx = make();
      const t0 = performance.now();
      await ctx.startRendering();
      const t = (performance.now() - t0) / SECONDS;
      if (k === 0) base = t;
      times[k]?.push(k === 0 ? t : t - base);
    }
  }
  return times.map(median);
}

const round = (x: number, digits = 3): number =>
  Math.round(x * 10 ** digits) / 10 ** digits;

/** Le coût des deux chaînes, socle retiré, et leur écart échantillon par échantillon. */
async function chains(layout: SpeakerLayoutName): Promise<Row> {
  const [base = 0, virtual = 0, full = 0] = await costs([
    () => kit(layout, "aucune", SECONDS),
    () => kit(layout, "virtuelles", SECONDS),
    () => kit(layout, "ecrite", SECONDS),
  ]);
  const a = await kit(layout, "virtuelles", 1).startRendering();
  const b = await kit(layout, "ecrite", 1).startRendering();
  let gap = 0;
  let peak = 0;
  for (let c = 0; c < 2; c++) {
    const x = a.getChannelData(c);
    const y = b.getChannelData(c);
    for (let i = 0; i < x.length; i++) {
      gap = Math.max(gap, Math.abs((x[i] ?? 0) - (y[i] ?? 0)));
      peak = Math.max(peak, Math.abs(x[i] ?? 0));
    }
  }
  return {
    "socle ms/s": round(base),
    "virtuelles ms/s": round(virtual),
    "écrite ms/s": round(full),
    "virtuelles % d'un cœur": round(virtual / 10, 2),
    "écrite % d'un cœur": round(full / 10, 2),
    "écart max": gap,
    crête: round(peak),
  };
}

/** Le coût de la sortie dans une console : avec, sans, la différence. */
async function output(layout: SpeakerLayoutName): Promise<Row> {
  const [without = 0, ears = 0] = await costs([
    () => desk(layout, false, SECONDS),
    () => desk(layout, true, SECONDS),
  ]);
  return {
    tranches: STRIPS,
    "console ms/s": round(without),
    "la sortie ms/s": round(ears),
    "la sortie % d'un cœur": round(ears / 10, 2),
  };
}

declare global {
  interface Window {
    __earsBench?: () => Promise<Record<string, Row>>;
  }
}

// oxlint-disable-next-line no-underscore-dangle -- nom lu par le banc (earsChrome.mts), hors de tout code de l'app
window.__earsBench = async () => ({
  "chaînes 5.1": await chains("5.1"),
  "chaînes 7.1": await chains("7.1"),
  "console 5.1": await output("5.1"),
  "console 7.1": await output("7.1"),
});
