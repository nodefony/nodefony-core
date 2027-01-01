// Le son : dynamique, détection de parole, casque, vumètres page cachée.
import { voiceActivityKernel } from "../../../src/model/voiceActivity";
import {
  createAudioGraph,
  createConsole,
  createPeakLevelFeed,
} from "../../../src/web/index";
import { COMPRESSOR, LIMITER } from "../../../src/web/console/dynamics";
import {
  VOICE_ACTIVITY_PROCESSOR,
  voiceActivityWorkletSource,
} from "../../../src/web/engine/worklets/voiceActivity.worklet";
import {
  binauralFiltersAt,
  createBinauralDecoder,
  HEADPHONE_BUS_CHANNELS,
  HEADPHONE_DIRECT,
} from "../../../src/web/spatial/index";
import { KU100 } from "../../../src/web/spatial/ku100";
import type { Case } from "./page";
import { check, db, noise, note, setVisibility, upload, wait } from "./page";

const SR = 48_000;

const dynamics: Case = async () => {
  for (const [name, driver] of [
    ["compressor", COMPRESSOR],
    ["limiter", LIMITER],
  ] as const) {
    const ctx = new OfflineAudioContext(2, 2 * SR, SR);
    const desk = createConsole(createAudioGraph(ctx));
    const buffer = ctx.createBuffer(2, 2 * SR, SR);
    for (let c = 0; c < 2; c++) {
      const x = noise(2 * SR, 2, 7 + c);
      // Un passage faible au milieu : le retour travaille aussi.
      for (let i = SR / 2; i < SR; i++) x[i] = (x[i] ?? 0) / 32;
      buffer.copyToChannel(x, c);
    }
    const node = new AudioBufferSourceNode(ctx, { buffer });
    node.start();
    desk.addChannel("film", { kind: "music", node });
    const slot =
      name === "limiter"
        ? await desk.inserts("master").add("x", LIMITER)
        : await desk.inserts("master").add("x", driver);
    const out = (await ctx.startRendering()).getChannelData(0);
    let peak = 0;
    for (let i = SR / 4; i < out.length; i++)
      peak = Math.max(peak, Math.abs(out[i] ?? 0));
    check(`${name} : en service`, slot.state === "on", slot.state);
    if (name === "limiter")
      check("limiter : le plafond tient", db(peak) <= -1, db(peak));
    else check("compressor : il réduit", db(peak) < 5, db(peak));
    // Le lanceur compare ces échantillons à ceux de Chrome.
    await upload(`${name}.f32`, new Blob([out.slice()]));
  }
};

/** ms pour passer `x` bloc par bloc dans un détecteur neuf, la fin seule comptée. */
function kernelCost(warm: Float32Array, x: Float32Array): number {
  const detector = voiceActivityKernel().createDetector(SR);
  const feed = (samples: Float32Array): void => {
    for (let i = 0; i + 128 <= samples.length; i += 128)
      detector.process([samples.subarray(i, i + 128)], 128);
  };
  feed(warm);
  const from = performance.now();
  feed(x);
  return performance.now() - from;
}

const median = (xs: number[]): number =>
  Math.round(
    (xs.toSorted((a, b) => a - b)[xs.length >> 1] ?? Number.NaN) * 100,
  ) / 100;

const voice: Case = async () => {
  const loud = noise(30 * SR, 0.3, 3);
  const quiet = new Float32Array(30 * SR);
  const warm = loud.subarray(0, SR);
  const five = (run: () => number): number =>
    median(Array.from({ length: 5 }, run));
  const kernel = {
    noiseMs: five(() => kernelCost(warm, loud)),
    silenceMs: five(() => kernelCost(warm, quiet)),
  };
  note("page, 30 s de son", kernel);
  check(
    "page : le silence ne coûte pas plus que le bruit",
    kernel.silenceMs <= kernel.noiseMs * 1.3,
    kernel,
  );

  // Le moteur seul : la même multiplication, sur un nombre ordinaire ou dénormalisé.
  const multiply = (seed: number): number => {
    let y = seed;
    const from = performance.now();
    for (let i = 0; i < 20_000_000; i++) y = y * 0.5 + seed * 0.5;
    const ms = performance.now() - from;
    return y === 1 ? 0 : ms;
  };
  note("20 M de multiplications (ms)", {
    ordinary: five(() => multiply(1e-3)),
    denormal: five(() => multiply(1e-310)),
  });

  // Sur le fil du son : le processeur de la lib, et le même sans la remise à zéro.
  const source = voiceActivityWorkletSource();
  const raw = source
    .replaceAll("1e-30", "0")
    .replaceAll(JSON.stringify(VOICE_ACTIVITY_PROCESSOR), '"bench-raw"');
  check(
    "la remise à zéro est bien celle qu'on retire",
    raw !== source && source.includes("1e-30"),
    true,
  );
  const render = async (
    name: string,
    samples: Float32Array<ArrayBuffer>,
  ): Promise<number> => {
    const ctx = new OfflineAudioContext(1, samples.length, SR);
    for (const text of [source, raw]) {
      const url = URL.createObjectURL(
        new Blob([text], { type: "text/javascript" }),
      );
      await ctx.audioWorklet.addModule(url);
    }
    const buffer = ctx.createBuffer(1, samples.length, SR);
    buffer.copyToChannel(samples, 0);
    const node = new AudioBufferSourceNode(ctx, { buffer });
    for (let i = 0; i < 8; i++)
      node
        .connect(new AudioWorkletNode(ctx, name, { outputChannelCount: [1] }))
        .connect(ctx.destination);
    node.start();
    const from = performance.now();
    await ctx.startRendering();
    return performance.now() - from;
  };
  // Une seconde de bruit, puis le silence : les filtres s'y éteignent.
  const fading = new Float32Array(30 * SR);
  fading.set(warm);
  const three = async (
    name: string,
    x: Float32Array<ArrayBuffer>,
  ): Promise<number> =>
    median([
      await render(name, x),
      await render(name, x),
      await render(name, x),
    ]);
  const worklet = {
    noiseMs: await three(VOICE_ACTIVITY_PROCESSOR, loud),
    silenceMs: await three(VOICE_ACTIVITY_PROCESSOR, fading),
    silenceWithoutResetMs: await three("bench-raw", fading),
  };
  note("fil du son, 8 détecteurs, 30 s de son", worklet);
  check(
    "fil du son : le silence ne coûte pas plus que le bruit",
    worklet.silenceMs <= worklet.noiseMs * 1.3,
    worklet,
  );
};

const binaural: Case = async () => {
  const length = 4096;
  for (const rate of [44_100, 48_000, 96_000]) {
    const ctx = new OfflineAudioContext(2, length, rate);
    const decoder = createBinauralDecoder(ctx, KU100);
    const merger = ctx.createChannelMerger(HEADPHONE_BUS_CHANNELS);
    const inputs = Array.from({ length: HEADPHONE_BUS_CHANNELS }, (_, c) => {
      const x = noise(length, 0.1, 11 + c);
      const buffer = ctx.createBuffer(1, length, rate);
      buffer.copyToChannel(x, 0);
      const node = new AudioBufferSourceNode(ctx, { buffer });
      node.connect(merger, 0, c);
      node.start();
      return x;
    });
    merger.connect(decoder.input);
    decoder.output.connect(ctx.destination);
    const out = await ctx.startRendering();
    const filters = binauralFiltersAt(KU100, rate);
    let gap = 0;
    let peak = 0;
    // La convolution écrite en toutes lettres : le graphe doit la rendre.
    for (const [ear, set] of [filters.left, filters.right].entries()) {
      const want = Float64Array.from(inputs[ear] ?? []);
      for (const [k, h] of set.entries()) {
        const x = inputs[HEADPHONE_DIRECT + k] ?? new Float32Array(length);
        for (let i = 0; i < length; i++) {
          let s = 0;
          for (let j = 0; j < h.length && j <= i; j++)
            s += (h[j] ?? 0) * (x[i - j] ?? 0);
          want[i] = (want[i] ?? 0) + s;
        }
      }
      const got = out.getChannelData(ear);
      for (let i = 0; i < length; i++) {
        gap = Math.max(gap, Math.abs((got[i] ?? 0) - (want[i] ?? 0)));
        peak = Math.max(peak, Math.abs(want[i] ?? 0));
      }
    }
    check(
      `${String(rate)} Hz : le graphe rend la convolution`,
      db(gap / peak) < -90,
      {
        gapDb: db(gap / peak),
        taps: filters.left[0]?.length,
      },
    );
  }
};

const meters: Case = async () => {
  const ctx = new AudioContext({ sampleRate: SR });
  await ctx.resume();
  const tone = new OscillatorNode(ctx, { frequency: 997 });
  const level = new GainNode(ctx, { gain: 0.5 });
  tone
    .connect(level)
    .connect(new GainNode(ctx, { gain: 0 }))
    .connect(ctx.destination);
  tone.start();
  const feed = await createPeakLevelFeed(ctx);
  check("mesuré sur le fil du son", feed.engine === "worklet", feed.engine);
  const seen = {
    calls: 0,
    peak: Number.NEGATIVE_INFINITY,
    clip: false,
    clips: 0,
  };
  feed.watch(level, (frame) => {
    seen.calls++;
    seen.peak = Math.round((frame.peak[0] ?? 0) * 10) / 10;
    seen.clip = frame.clip;
    if (frame.clip) seen.clips++;
  });
  await wait(1000);
  check("visible : le niveau", Math.abs(seen.peak + 6) < 0.5, { ...seen });
  await setVisibility("hidden");
  const from = seen.calls;
  const clock = ctx.currentTime;
  // Trop fort, mais seulement pendant que personne ne regarde.
  level.gain.setValueAtTime(1.5, clock + 0.3);
  level.gain.setValueAtTime(0.5, clock + 2);
  await wait(3500);
  const away = seen.calls - from;
  const ran = ctx.currentTime - clock;
  await setVisibility("visible");
  await wait(1000);
  check("cachée : le son continue", ran > 2.5, ran);
  check("cachée : aucune mesure rendue", away <= 1, away);
  check(
    "au retour : ça mesure",
    seen.calls - from - away > 15,
    seen.calls - from - away,
  );
  check(
    "au retour : le niveau de maintenant",
    Math.abs(seen.peak + 6) < 0.5,
    seen.peak,
  );
  check("au retour : pas d'écrêtage ancien", seen.clips === 0, seen.clips);
  await ctx.close();
};

export const cases = { dynamics, voice, binaural, meters };
