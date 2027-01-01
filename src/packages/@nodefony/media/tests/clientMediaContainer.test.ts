/**
 * `media/web/container` sous Node (ADR `0034-media-contrat.md`, D15, « Symbiose
 * console ↔ conteneur » ; D5) : le processeur de lecture, exécuté tel quel
 * sur un faux `AudioWorkletGlobalScope` — le compteur commun, les blocs, le
 * saut, les fondus, la fin, le manque de données ; puis le rééchantillonneur
 * MESURÉ (THD+N, bruit hors bande, réponse, coût) ; l'ordre des canaux ;
 * l'adaptateur `Blob`. Le décodage WebCodecs, lui, se prouve au banc Chrome
 * (`clientMediaContainerChrome.test.ts`).
 */
import { describe, expect, it } from "vitest";
import type { IAudioTrack, Speaker } from "../src/format/core/index";
import {
  ContainerSourceError,
  blobByteSource,
  containerWorkletMain,
  decodedOrder,
  halfTaps,
  openContainerSource,
} from "../src/web/container/index";
import type {
  IContainerScope,
  IContainerTrackOptions,
} from "../src/web/container/index";

/** Le fait passer pour ce que la lib attend : la surface lue lui suffit. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- le type visé est le seul sens de l'appel
const as = <T>(fake: object): T => fake as unknown as T;

interface IFakeProcessor {
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
  port: { onmessage: ((e: { data: unknown }) => void) | null };
}
type Processor = new (o: { processorOptions?: unknown }) => IFakeProcessor;

/** Un processeur sur un faux contexte à `rate` Hz ; `render(frames)` rend chaque piste, canal par canal. */
function processor(tracks: readonly IContainerTrackOptions[], rate = 48_000) {
  const posted: Record<string, unknown>[] = [];
  const registered: Processor[] = [];
  const scope = {
    currentFrame: 0,
    sampleRate: rate,
    AudioWorkletProcessor: class {
      readonly port = {
        onmessage: null,
        postMessage: (data: Record<string, unknown>) => posted.push(data),
      };
    },
    registerProcessor: (_name: string, p: Processor) => {
      registered.push(p);
    },
  };
  containerWorkletMain(as<IContainerScope>(scope), "essai");
  const P = registered[0];
  if (P === undefined) throw new Error("processeur non déclaré");
  const p = new P({ processorOptions: { tracks, tau: 0.01 } });
  const send = (data: object): void => p.port.onmessage?.({ data });
  const out = tracks.map((t) =>
    Array.from({ length: t.channels }, () => [] as number[]),
  );
  const render = (frames: number): void => {
    for (let i = 0; i < frames; i += 128) {
      const o = tracks.map((t) =>
        Array.from({ length: t.channels }, () => new Float32Array(128)),
      );
      p.process([], o);
      o.forEach((track, k) =>
        track.forEach((ch, c) => out[k]?.[c]?.push(...ch)),
      );
      scope.currentFrame += 128;
    }
  };
  const channel = (k: number, c = 0): Float32Array =>
    Float32Array.from(out[k]?.[c] ?? []);
  return { p, scope, posted, send, render, channel };
}

const RATE = 48_000;
const peakAt = (a: Float32Array): number => {
  let k = 0;
  for (let i = 1; i < a.length; i++)
    if (Math.abs(a[i] ?? 0) > Math.abs(a[k] ?? 0)) k = i;
  return k;
};
/** Plus grande dérivée seconde entre `from` et `to` (critère de D5). */
function curve(a: Float32Array, from = 0, to = a.length): number {
  let m = 0;
  for (let i = Math.max(2, from); i < to; i++)
    m = Math.max(
      m,
      Math.abs((a[i] ?? 0) - 2 * (a[i - 1] ?? 0) + (a[i - 2] ?? 0)),
    );
  return m;
}
const sine = (
  hz: number,
  amp: number,
  frames: number,
  rate: number,
  from = 0,
) =>
  Float32Array.from(
    { length: frames },
    (_, i) => amp * Math.sin((2 * Math.PI * hz * (i + from)) / rate),
  );
/**
 * Un signal découpé en blocs de tailles irrégulières (1 à 3 000 trames).
 *
 * @yields le rang de la première trame, et le bloc
 */
function* blocks(
  data: Float32Array,
  seed = 7,
): Generator<[number, Float32Array]> {
  let s = seed;
  for (let at = 0; at < data.length;) {
    s = (s * 48271) % 2147483647;
    const n = Math.min(data.length - at, 1 + (s % 3000));
    yield [at, data.slice(at, at + n)];
    at += n;
  }
}

describe("source de console — le processeur, sur un faux contexte", () => {
  it("un départ daté (`play` avec `at`) part à L'ÉCHANTILLON, au milieu d'un quantum : le premier échantillon du fichier sort à la trame `at`, le compteur y vaut 0", () => {
    for (const at of [1000, 1024, 1087, 1151]) {
      const b = processor([{ channels: 1, sampleRate: RATE, capacity: RATE }]);
      const d = new Float32Array(RATE / 2).fill(0.5);
      b.send({ t: "data", k: 0, at: 0, d, e: 0 });
      b.send({ t: "play", at });
      b.render(128 * 12);
      const out = b.channel(0);
      // Rien avant ; dès `at`, le signal (le gain monte : non nul tout de suite après).
      expect(out.slice(0, at).every((v) => v === 0)).toBe(true);
      expect(out.findIndex((v) => v !== 0) - at).toBeLessThanOrEqual(1);
      // L'ancre dite à la page : la trame 0 du fichier est la trame `at` du contexte.
      const anchor = b.posted.findLast(
        (m) => typeof m.n === "number" && m.run === true,
      );
      expect(anchor).toBeDefined();
      expect(Number(anchor?.at) - Number(anchor?.n)).toBe(at);
    }
  });

  it("un compteur du contexte qui BÉGAIE (Chrome, des nœuds posés ou retirés : un bloc relit la trame du précédent, le suivant rattrape) : le départ daté reste à l'échantillon, les positions aussi", () => {
    const at = 128 * 6 + 37;
    const { p, scope, posted, send } = processor([
      { channels: 1, sampleRate: RATE, capacity: RATE },
    ]);
    send({
      t: "data",
      k: 0,
      at: 0,
      d: new Float32Array(20_000).fill(1),
      e: 0,
    });
    send({ t: "play", at });
    const out: number[] = [];
    for (let b = 0; b < 40; b++) {
      // Les blocs 6 (celui du départ) et 15 relisent la trame d'avant.
      scope.currentFrame = 128 * (b === 6 || b === 15 ? b - 1 : b);
      const block = new Float32Array(128);
      p.process([], [[block]]);
      out.push(...block);
    }
    expect(out.findIndex((x) => x !== 0)).toBe(at);
    const running = posted.filter((m) => m.t === "pos" && m.run === true);
    expect(running.length).toBeGreaterThan(3);
    expect(new Set(running.map((m) => Number(m.at) - Number(m.n)))).toEqual(
      new Set([at]),
    );
  });

  it("UN compteur commun : quatre pistes à 48 / 44,1 / 96 / 22,05 kHz, une impulsion au même instant de chacune → la même trame de sortie", () => {
    const rates = [48_000, 44_100, 96_000, 22_050];
    const b = processor(
      rates.map((rate) => ({
        channels: 1,
        sampleRate: rate,
        capacity: rate * 4,
      })),
    );
    rates.forEach((rate, k) => {
      const d = new Float32Array(rate * 2);
      d[rate] = 0.9;
      b.send({ t: "data", k, at: 0, d, e: 0 });
      b.send({ t: "end", k, at: rate * 2, e: 0 });
    });
    b.send({ t: "play" });
    b.render(RATE * 2.1);
    expect(rates.map((_, k) => peakAt(b.channel(k)))).toEqual([
      48_000, 48_000, 48_000, 48_000,
    ]);
    // Sans rééchantillonnage, l'impulsion passe intacte.
    expect(b.channel(0)[48_000]).toBeCloseTo(0.9, 6);
    expect(b.posted.filter((m) => m.t === "ended")).toHaveLength(1);
  });

  it("des blocs de 1 à 3 000 trames : à la même fréquence, la sortie EST le signal (0 écart) ; rééchantillonnée, la même qu'en un seul bloc", () => {
    for (const rate of [48_000, 44_100]) {
      const data = sine(997, 0.5, rate * 2, rate);
      const one = processor([
        { channels: 1, sampleRate: rate, capacity: rate * 3 },
      ]);
      one.send({ t: "data", k: 0, at: 0, d: data, e: 0 });
      const many = processor([
        { channels: 1, sampleRate: rate, capacity: rate * 3 },
      ]);
      for (const [at, d] of blocks(data))
        many.send({ t: "data", k: 0, at, d, e: 0 });
      for (const x of [one, many]) {
        x.send({ t: "play" });
        x.render(RATE * 1.5);
      }
      const a = one.channel(0);
      const b = many.channel(0);
      expect(b).toEqual(a);
      if (rate === RATE) {
        // Le fondu d'entrée fini (8 τ), chaque trame est celle du fichier.
        const settled = a.subarray(RATE * 0.1);
        expect(settled).toEqual(
          data.subarray(RATE * 0.1, RATE * 0.1 + settled.length),
        );
      }
    }
  });

  it("le saut repart à la trame EXACTE (ici, la valeur de chaque trame est son numéro)", () => {
    const b = processor([
      { channels: 1, sampleRate: RATE, capacity: RATE * 3 },
    ]);
    const ramp = (from: number, n: number) =>
      Float32Array.from({ length: n }, (_, i) => (from + i) / 2 ** 20);
    b.send({ t: "data", k: 0, at: 0, d: ramp(0, RATE), e: 0 });
    b.send({ t: "play" });
    b.render(RATE * 0.5);
    // Audible : le saut attend la fin du fondu de sortie, puis l'accusé.
    b.send({ t: "seek", n: 123_457, e: 1 });
    expect(b.posted.some((m) => m.t === "seeked")).toBe(false);
    // Des données de l'époque d'avant, arrivées en retard : ignorées.
    b.send({ t: "data", k: 0, at: 0, d: ramp(0, RATE), e: 0 });
    b.render(RATE * 0.1);
    expect(b.posted.find((m) => m.t === "seeked")).toEqual({
      t: "seeked",
      e: 1,
    });
    const before = b.channel(0).length;
    b.send({ t: "data", k: 0, at: 123_457, d: ramp(123_457, RATE), e: 1 });
    b.render(RATE * 0.5);
    const after = b.channel(0).subarray(before);
    const first = after.findIndex((v) => v !== 0);
    // Le fondu fini, chaque trame est celle visée, puis la suivante…
    const j = first + Math.ceil(0.08 * RATE) + 128;
    expect((after[j] ?? 0) * 2 ** 20).toBe(123_457 + j - first);
    const pos = b.posted.findLast((m) => m.t === "pos");
    expect(pos?.e).toBe(1);
  });

  it("un saut à l'arrêt est appliqué tout de suite, sans attendre un rendu (contexte suspendu)", () => {
    const b = processor([
      { channels: 2, sampleRate: 44_100, capacity: 44_100 * 3 },
    ]);
    b.send({ t: "seek", n: 48_000, e: 3 });
    expect(b.posted.find((m) => m.t === "seeked")).toEqual({
      t: "seeked",
      e: 3,
    });
    const pos = b.posted.findLast((m) => m.t === "pos");
    // Première trame encore utile : 44 100 − 32 + 1 (le rayon du filtre).
    expect(pos?.s).toEqual([44_100 - halfTaps(44_100, RATE) + 1]);
  });

  it("lecture, pause, saut : aucun saut de gain (D5 : dérivée seconde ≤ × 1,44 celle du sinus)", () => {
    const amp = 0.1;
    const b = processor([
      { channels: 1, sampleRate: RATE, capacity: RATE * 5 },
    ]);
    b.send({
      t: "data",
      k: 0,
      at: 0,
      d: sine(1000, amp, RATE * 4, RATE),
      e: 0,
    });
    b.send({ t: "play" });
    b.render(RATE * 0.3);
    b.send({ t: "pause" });
    b.render(RATE * 0.2);
    const paused = b.channel(0).length;
    b.send({ t: "play" });
    b.render(RATE * 0.3);
    b.send({ t: "seek", n: 61_234, e: 1 });
    b.render(RATE * 0.12);
    b.send({
      t: "data",
      k: 0,
      at: 61_234,
      d: sine(1000, amp, RATE * 2, RATE, 61_234),
      e: 1,
    });
    b.render(RATE * 0.4);
    const out = b.channel(0);
    const ref = amp * ((2 * Math.PI * 1000) / RATE) ** 2;
    const ratio = curve(out) / ref;
    expect(ratio).toBeLessThanOrEqual(1.44);
    // En pause : le silence, compteur arrêté (8 τ de fondu, puis plus rien).
    expect(
      Math.max(...out.subarray(paused - RATE * 0.1, paused).map(Math.abs)),
    ).toBe(0);
    console.info(
      `D5 : lecture, pause, reprise, saut — dérivée seconde × ${ratio.toFixed(3)} celle du sinus`,
    );
  });

  it("données en retard : fondu de sortie AVANT d'en manquer (D5), compteur arrêté, reprise à la trame où il s'était arrêté", () => {
    const amp = 0.1;
    const b = processor([
      { channels: 1, sampleRate: RATE, capacity: RATE * 3 },
    ]);
    const wave = sine(1000, amp, RATE * 2, RATE);
    b.send({ t: "data", k: 0, at: 0, d: wave.slice(0, RATE / 2), e: 0 });
    b.send({ t: "play" });
    b.render(RATE * 0.6);
    const pos = b.posted.findLast((m) => m.t === "pos");
    expect(pos?.run).toBe(false);
    expect(pos?.want).toBe(true);
    // Arrêté AVANT la fin des données : rien n'a été lu au-delà.
    const stopped = Number(pos?.n);
    expect(stopped).toBeLessThan(RATE / 2);
    const before = b.channel(0).length;
    b.send({ t: "data", k: 0, at: RATE / 2, d: wave.slice(RATE / 2), e: 0 });
    b.render(RATE * 0.4);
    const out = b.channel(0);
    const ratio = curve(out) / (amp * ((2 * Math.PI * 1000) / RATE) ** 2);
    expect(ratio).toBeLessThanOrEqual(1.44);
    // La reprise repart de la trame où le compteur s'était arrêté : le
    // fondu fini, chaque trame est celle du fichier.
    const resumed = out.subarray(before);
    const first = resumed.findIndex((v) => v !== 0);
    const from = first + Math.ceil(0.08 * RATE) + 128;
    const got = resumed.subarray(from, from + RATE / 10);
    expect(got).toEqual(
      wave.subarray(
        stopped + from - first,
        stopped + from - first + got.length,
      ),
    );
  });

  it("la fin : la piste la plus courte se tait à sa trame, `ended` une fois la plus longue jouée", () => {
    const b = processor([
      { channels: 1, sampleRate: RATE, capacity: RATE * 3 },
      { channels: 2, sampleRate: 44_100, capacity: 44_100 * 3 },
    ]);
    b.send({
      t: "data",
      k: 0,
      at: 0,
      d: new Float32Array(RATE / 2).fill(0.5),
      e: 0,
    });
    b.send({ t: "end", k: 0, at: RATE / 2, e: 0 });
    b.send({
      t: "data",
      k: 1,
      at: 0,
      d: new Float32Array(44_100 * 2).fill(0.5),
      e: 0,
    });
    b.send({ t: "play" });
    b.render(RATE * 0.75);
    expect(b.channel(0)[RATE / 2 - 1]).toBe(0.5);
    expect(b.channel(0)[RATE / 2]).toBe(0);
    expect(b.posted.some((m) => m.t === "ended")).toBe(false);
    b.send({ t: "end", k: 1, at: 44_100, e: 0 });
    b.render(RATE * 0.5);
    expect(b.posted.filter((m) => m.t === "ended")).toEqual([
      { t: "ended", e: 0 },
    ]);
  });
});

// ───────────── Le rééchantillonneur, mesuré ─────────────

/** FFT complexe en place (radix 2). */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j] ?? 0, re[i] ?? 0];
      [im[i], im[j]] = [im[j] ?? 0, im[i] ?? 0];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len)
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(a * k);
        const wi = Math.sin(a * k);
        const p = i + k;
        const q = p + len / 2;
        const xr = (re[q] ?? 0) * wr - (im[q] ?? 0) * wi;
        const xi = (re[q] ?? 0) * wi + (im[q] ?? 0) * wr;
        re[q] = (re[p] ?? 0) - xr;
        im[q] = (im[p] ?? 0) - xi;
        re[p] = (re[p] ?? 0) + xr;
        im[p] = (im[p] ?? 0) + xi;
      }
  }
}

const N = 65_536;
const dB = (x: number): number => 10 * Math.log10(x);

/**
 * Un sinus de `hz` (ramené sur une raie exacte de la FFT de sortie : aucune
 * fuite, fenêtre rectangulaire) passé de `from` à `to` Hz. Rend, rapportés à
 * l'entrée : THD+N dans 20 Hz – 20 kHz (bande de mesure d'AES17), et ce
 * qui sort au-dessus de 20 kHz (hors bande) ; le gain de la raie (dB).
 */
function measure(
  from: number,
  to: number,
  hz: number,
  amp = 0.89,
  windowed = false,
) {
  const bin = Math.round((hz * N) / to);
  const f = (bin * to) / N;
  const b = processor(
    [{ channels: 1, sampleRate: from, capacity: from * 4 }],
    to,
  );
  b.send({ t: "data", k: 0, at: 0, d: sine(f, amp, from * 3, from), e: 0 });
  b.send({ t: "play" });
  b.render(to * 2.5);
  const out = b.channel(0).subarray(to, to + N);
  // Fenêtre de Blackman-Harris à 4 termes (lobes à −92 dB) quand une AUTRE
  // raie que le sinus (une image) n'est pas sur une raie de la FFT.
  const w = (i: number): number =>
    windowed
      ? 0.35875 -
        0.48829 * Math.cos((2 * Math.PI * i) / N) +
        0.14128 * Math.cos((4 * Math.PI * i) / N) -
        0.01168 * Math.cos((6 * Math.PI * i) / N)
      : 1;
  const re = Float64Array.from(out, (v, i) => v * w(i));
  const im = new Float64Array(N);
  fft(re, im);
  const power = (k: number): number => (re[k] ?? 0) ** 2 + (im[k] ?? 0) ** 2;
  const lobe = windowed ? 8 : 0;
  let tone = 0;
  for (let k = bin - lobe; k <= bin + lobe; k++) tone += power(k);
  let inBand = 0;
  let outBand = 0;
  for (let k = 1; k < N / 2; k++) {
    if (Math.abs(k - bin) <= lobe) continue;
    const hzK = (k * to) / N;
    if (hzK >= 20 && hzK <= 20_000) inBand += power(k);
    else if (hzK > 20_000) outBand += power(k);
  }
  const gain = windowed
    ? NaN
    : 20 * Math.log10(Math.sqrt(tone) / (N / 2) / amp);
  // Rapporté au sinus d'ENTRÉE (gain cohérent de la fenêtre compris) : une
  // raie atténuée par le filtre ne gonfle pas ce qui l'entoure.
  const ref = (amp * (N / 2) * (windowed ? 0.35875 : 1)) ** 2;
  return { thdn: dB(inBand / ref), out: dB(outBand / ref), gain };
}

// Du calcul pur (des secondes de son passées au filtre) : quelques centaines
// de ms sur une machine calme, plus de 5 s à la charge 300 (mesuré le 12/12,
// le délai par défaut de vitest) — un délai large, sans quoi la CI chargée du
// core rougirait sans faute du code.
describe(
  "source de console — le rééchantillonneur (sinc fenêtré, Kaiser β = 9, ±32 zéros, polyphasé), MESURÉ",
  { timeout: 60_000 },
  () => {
    const cases: readonly [number, number, number][] = [
      [44_100, 48_000, 1000],
      [44_100, 48_000, 10_000],
      [48_000, 44_100, 1000],
      [96_000, 48_000, 1000],
      [22_050, 48_000, 1000],
      [32_000, 48_000, 1000],
      [44_100, 44_100, 1000],
    ];
    it.each(cases)(
      "%i → %i Hz, sinus de %i Hz à −1 dBFS : THD+N (20 Hz – 20 kHz) ≤ −100 dB, gain à 0,01 dB",
      (from, to, hz) => {
        const m = measure(from, to, hz);
        console.info(
          `${from} → ${to} Hz, ${hz} Hz : THD+N ${m.thdn.toFixed(1)} dB, hors bande ${Number.isFinite(m.out) ? `${m.out.toFixed(1)} dB` : "rien"}, gain ${m.gain.toFixed(4)} dB`,
        );
        expect(m.thdn).toBeLessThanOrEqual(-100);
        expect(Math.abs(m.gain)).toBeLessThan(0.01);
      },
    );

    it("bande passante et transition : −0,1 dB au plus jusqu'à 19 kHz ; ce qui passe la Nyquist la plus basse ne retombe qu'AU-DESSUS de 20 kHz", () => {
      for (const hz of [5000, 15_000, 18_000, 19_000]) {
        const m = measure(44_100, 48_000, hz);
        expect(m.gain).toBeGreaterThan(-0.1);
      }
      // La transition est centrée sur la Nyquist la plus basse (20,07 à
      // 24,03 kHz pour 44,1 kHz) : une raie à 21 kHz y est atténuée, son image
      // (44,1 − 21 = 23,1 kHz) ne l'est qu'en partie — mais rien n'arrive dans
      // la bande 20 Hz – 20 kHz.
      const up = measure(44_100, 48_000, 21_000, 0.89, true);
      // 48 → 44,1 : 23 kHz se replie en 21,1 kHz, au-dessus de 20 kHz aussi
      // (au-delà de N/2, la raie visée se lit à son repli : symétrie de la FFT
      // d'un signal réel).
      const down = measure(48_000, 44_100, 23_000, 0.89, true);
      console.info(
        `transition : 44,1 → 48 kHz, 21 kHz : en bande ${up.thdn.toFixed(1)} dB, au-dessus de 20 kHz (image à 23,1 kHz) ${up.out.toFixed(1)} dB ; 48 → 44,1 kHz, 23 kHz (repliée en 21,1 kHz) : en bande ${down.thdn.toFixed(1)} dB (rapportés au sinus d'entrée)`,
      );
      // Plancher de la mesure fenêtrée : les lobes de Blackman-Harris (−92 dB).
      expect(up.thdn).toBeLessThanOrEqual(-90);
      expect(down.thdn).toBeLessThanOrEqual(-90);
    });

    it("coût sous Node (V8, comme le fil audio de Chrome) : affiché, ns par trame et par canal", () => {
      const say: string[] = [];
      for (const [from, channels] of [
        [48_000, 2],
        [44_100, 2],
        [96_000, 2],
      ] as const) {
        const b = processor([
          { channels, sampleRate: from, capacity: from * 12 },
        ]);
        const d = new Float32Array(channels * from * 10);
        b.send({ t: "data", k: 0, at: 0, d, e: 0 });
        b.send({ t: "play" });
        b.render(RATE * 0.2);
        const o = [
          Array.from({ length: channels }, () => new Float32Array(128)),
        ];
        const t0 = performance.now();
        const frames = RATE * 8;
        for (let i = 0; i < frames; i += 128) b.p.process([], o);
        const ms = performance.now() - t0;
        say.push(
          `${from} → 48 kHz : ${((ms * 1e6) / frames / channels).toFixed(1)} ns/trame/canal (${((ms / 8 / 1000) * 100).toFixed(2)} % d'un cœur pour ${channels} canaux)`,
        );
      }
      console.info(`coût du processeur (Node) :\n  ${say.join("\n  ")}`);
      expect(say).toHaveLength(3);
    });
  },
);

// ───────────── L'ordre des canaux, l'adaptateur, les refus ─────────────

const track = (
  codec: string,
  numberOfChannels: number,
  channelOrder: readonly Speaker[] | null,
): IAudioTrack => ({
  kind: "audio",
  id: 1,
  timescale: 48_000,
  durationTicks: null,
  isDefault: true,
  webCodecs: true,
  config: { codec, sampleRate: 48_000, numberOfChannels },
  channelOrder,
  delay: null,
});

describe("source de console — l'ordre des canaux à la sortie du décodeur", () => {
  const fivePointOne: Speaker[] = ["FL", "FR", "FC", "LFE", "BL", "BR"];
  it.each([
    ["mono", track("flac", 1, ["FC"]), "chromium", null],
    ["stéréo", track("opus", 2, null), "chromium", null],
    // Mesuré (Chrome 158) : le décodeur rend déjà l'ordre de Chromium.
    [
      "Opus 5.1 (ordre Vorbis dans le fichier)",
      track("opus", 6, ["FL", "FC", "FR", "BL", "BR", "LFE"]),
      "chromium",
      null,
    ],
    ["AAC 5.1 (ordre non dit)", track("mp4a.40.2", 6, null), "chromium", null],
    ["AAC 7.1", track("mp4a.40.2", 8, null), "chromium", null],
    // FLAC et PCM : l'ordre du conteneur, réordonné par sa table.
    [
      "FLAC 5.1 (RFC 9639)",
      track("flac", 6, fivePointOne),
      "chromium",
      [0, 1, 2, 3, 4, 5],
    ],
    [
      "PCM 5.1 latéral",
      track("pcm-s24", 6, ["FL", "FR", "FC", "LFE", "SL", "SR"]),
      "chromium",
      [0, 1, 2, 3, 4, 5],
    ],
    [
      "PCM 7.1 dans un autre ordre (`chnl`)",
      track("pcm-s16", 8, ["FC", "FL", "FR", "SL", "SR", "BL", "BR", "LFE"]),
      "chromium",
      [1, 2, 0, 7, 5, 6, 3, 4],
    ],
    ["PCM 5.1 sans ordre dit", track("pcm-s16", 6, null), "unknown", null],
    [
      "PCM 5.1 incomplet",
      track("pcm-s16", 6, ["FL", "FR", "FC", "LFE", "BL", "TC"]),
      "unknown",
      null,
    ],
    ["AC-3 5.1 (non mesuré)", track("ac-3", 6, null), "unknown", null],
    [
      "quatre canaux",
      track("flac", 4, ["FL", "FR", "BL", "BR"]),
      "unknown",
      null,
    ],
  ] as const)("%s → %s", (_name, t, order, perm) => {
    expect(decodedOrder(t)).toEqual({
      order,
      perm: perm === null ? null : [...perm],
    });
  });
});

describe("source de console — adaptateur `Blob`, refus", () => {
  it("`blobByteSource` : une tranche par lecture, moins à la fin", async () => {
    const blob = new Blob([
      Uint8Array.from({ length: 1000 }, (_, i) => i & 0xff),
    ]);
    const source = blobByteSource(blob);
    expect(source.size).toBe(1000);
    expect([...(await source.read(254, 4))]).toEqual([254, 255, 0, 1]);
    expect((await source.read(990, 64)).length).toBe(10);
  });

  it("sans WebCodecs (ici, Node) : `ContainerSourceError` `unsupported`, avant toute lecture", async () => {
    let reads = 0;
    const source = {
      size: 10,
      read: () => (reads++, Promise.resolve(new Uint8Array(0))),
    };
    const failure = await openContainerSource(source, {
      context: as<BaseAudioContext>({ sampleRate: RATE }),
    }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(ContainerSourceError);
    expect((failure as ContainerSourceError).reason).toBe("unsupported");
    expect(reads).toBe(0);
  });

  it("le rayon du filtre : 1 trame à la même fréquence, 32 zéros de la fréquence la plus basse sinon", () => {
    expect(halfTaps(48_000, 48_000)).toBe(1);
    expect(halfTaps(44_100, 48_000)).toBe(32);
    expect(halfTaps(96_000, 48_000)).toBe(64);
    expect(halfTaps(48_000, 44_100)).toBe(35);
  });
});
