/**
 * La tranche multicanale au banc Chrome (ADR `0034-media-contrat.md`, D21, étape 1) :
 * la mire de la console — BLITS (UER Tech 3304 §4.1), la séquence de l'UER
 * (§4.2) — dans la VRAIE console, rendue par le moteur Web Audio de Blink,
 * puis relue canal par canal à la destination.
 *
 * Hors ligne (`OfflineAudioContext`) : Chrome sans écran n'a pas de sortie
 * à 6 ou 8 canaux, et la destination d'un rendu hors ligne EST celle que la
 * console règle (canaux, « discrete »). Ce qu'on attend se calcule dans la
 * page à partir des fonctions pures de la lib, éprouvées à part
 * (`vbapGains`, `downmixMatrix`) — pas de la matrice que l'on teste :
 *  - même disposition : chaque canal à l'identique ;
 *  - autre disposition : chaque canal principal par VBAP à son azimut, LFE
 *    au LFE ;
 *  - stéréo : le repli de Web Audio §4.5 (ITU-R BS.775-3, tableau 2) et sa
 *    règle étendue au 7.1 (D14).
 * L'écart toléré, 10⁻⁶ : l'arrondi des gains en float32.
 *
 * Sans Chrome : sauté, en le disant.
 */
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CHROME_REQUIRED_ENV,
  findChrome,
  launchChrome,
  type IHeadlessChrome,
} from "./headlessChrome";
import { bundleIife, openBenchPage, serve, type IBench } from "./playerBench";

const entry = (path: string): string =>
  fileURLToPath(new URL(`../src/${path}`, import.meta.url));

/** Ce que rend une relecture : par canal de sortie, l'écart et le niveau. */
interface IReadBack {
  /** Canaux de la destination. */
  channels: number;
  /** Plus grand écart au signal attendu, par canal. */
  error: number[];
  /** Crête attendue, par canal (0 : canal muet). */
  expected: number[];
  /** Crête relue, par canal. */
  heard: number[];
}

const lookup = findChrome();
const runnable = lookup.path !== null;

if (!runnable && !lookup.required)
  console.warn(
    `\n⚠  tranche multicanale au banc Chrome : tests SAUTÉS, rien n'est vérifié — ${lookup.reason}.\n`,
  );

if (!runnable && lookup.required)
  describe("tranche multicanale au banc Chrome", () => {
    it(`Chrome est exigé (${CHROME_REQUIRED_ENV}=1)`, () => {
      expect.fail(lookup.reason);
    });
  });

describe.skipIf(!runnable)(
  runnable
    ? "tranche multicanale au banc Chrome (la mire relue canal par canal)"
    : `tranche multicanale au banc Chrome — SAUTÉ : ${lookup.reason}`,
  () => {
    let chrome: IHeadlessChrome | null = null;
    let home: IBench | null = null;

    beforeAll(async () => {
      chrome = await launchChrome(lookup.path ?? "", []);
      home = await serve(tmpdir());
      await openBenchPage(chrome, home.origin);
      await chrome.evaluate(
        await bundleIife(entry("web/index.ts"), "MediaWeb"),
      );
      await chrome.evaluate(
        await bundleIife(entry("web/spatial/index.ts"), "Spatial"),
      );
      await chrome.evaluate(
        await bundleIife(entry("generate/index.ts"), "Generate"),
      );
      await chrome.evaluate(
        await bundleIife(entry("web/spatial/ku100.ts"), "Ku100"),
      );
    }, 120_000);

    afterAll(async () => {
      await chrome?.close();
      await home?.close();
    });

    /**
     * Rend la mire `sound` (disposition `source`) dans une console au mode
     * `mode`, un tour entier après le creux du changement de mode, et la
     * compare, échantillon par échantillon, à ce que les fonctions pures
     * annoncent.
     */
    const readBack = (
      source: "5.1" | "7.1",
      sequence: "blits" | "ebu",
      mode: "stereo" | "5.1" | "7.1",
      /** Une `music` (sa tranche à N canaux) au fader `faderDb`, au lieu du `broadcast`. */
      music: { faderDb: number } | null = null,
    ): Promise<IReadBack> => {
      if (chrome === null) throw new Error("Chrome n'est pas lancé");
      return chrome.evaluate<IReadBack>(
        `(async () => {
          const rate = 48000;
          const s = Generate.lineup({ sampleRate: rate, channels: ${JSON.stringify(source)}, sequence: ${JSON.stringify(sequence)} });
          const n = s.channels.length;
          const len = s.channels[0].length;
          const mode = ${JSON.stringify(mode)} === "stereo" ? { mode: "stereo" } : { mode: "speakers", layout: ${JSON.stringify(mode)} };
          const outs = mode.mode === "stereo" ? 2 : Spatial.layoutChannels(mode.layout);
          // Un tour, plus le creux du changement de mode (≈ 0,13 s) : on relit le tour d'après.
          const skip = Math.round(0.25 * rate);
          const ctx = new OfflineAudioContext(outs, skip + len, rate);
          const desk = MediaWeb.createConsole(MediaWeb.createAudioGraph(ctx), { spatial: Spatial.consolePlacement });
          if (mode.mode !== "stereo") desk.listen(mode, { decoder: Ku100.KU100 });
          const buffer = ctx.createBuffer(n, len, rate);
          s.channels.forEach((c, i) => buffer.getChannelData(i).set(c));
          const node = ctx.createBufferSource();
          node.buffer = buffer;
          node.loop = true;
          node.start();
          const music = ${JSON.stringify(music)};
          const ch = desk.addChannel("mire", { node, kind: music === null ? "broadcast" : "music", layout: ${JSON.stringify(source)} });
          if (music !== null) ch.fader(music.faderDb);
          const scale = music === null ? 1 : Math.pow(10, music.faderDb / 20);
          const out = await ctx.startRendering();
          // La matrice ATTENDUE, des fonctions pures : M[c][o].
          const M = Array.from({ length: n }, () => new Float64Array(outs));
          const speakers = Spatial.SPEAKER_LAYOUTS[${JSON.stringify(source)}];
          if (mode.mode === "stereo") {
            const dm = Spatial.downmixMatrix(${JSON.stringify(source)});
            for (let c = 0; c < n; c++) { M[c][0] = dm[c]; M[c][1] = dm[n + c]; }
          } else {
            const lfeTo = Spatial.SPEAKER_LAYOUTS[mode.layout].find((sp) => sp.lfe)?.channel ?? -1;
            for (const sp of speakers) {
              if (sp.lfe) { if (lfeTo >= 0) M[sp.channel][lfeTo] = 1; continue; }
              const g = Spatial.vbapGains(sp.azimuth, mode.layout);
              for (let o = 0; o < outs; o++) M[sp.channel][o] = g[o];
            }
          }
          const error = [], expected = [], heard = [];
          for (let o = 0; o < outs; o++) {
            const y = out.getChannelData(o);
            let e = 0, pe = 0, ph = 0;
            for (let i = skip; i < skip + len; i++) {
              const k = i % len;
              let want = 0;
              for (let c = 0; c < n; c++) want += M[c][o] * s.channels[c][k];
              want *= scale;
              e = Math.max(e, Math.abs(y[i] - want));
              pe = Math.max(pe, Math.abs(want));
              ph = Math.max(ph, Math.abs(y[i]));
            }
            error.push(e); expected.push(pe); heard.push(ph);
          }
          return { channels: outs, error, expected, heard };
        })()`,
        120_000,
      );
    };

    const check = (r: IReadBack, channels: number): void => {
      expect(r.channels).toBe(channels);
      r.error.forEach((e, o) => {
        expect(e, `canal ${o}`).toBeLessThan(1e-6);
        // Un canal attendu muet l'est ; un canal qui porte quelque chose le porte.
        if ((r.expected[o] ?? 0) === 0) expect(r.heard[o]).toBe(0);
        else expect(r.heard[o]).toBeGreaterThan(0.05);
      });
    };

    it("BLITS 5.1 sur un ampli 5.1 : chaque canal à l'identique", async () => {
      check(await readBack("5.1", "blits", "5.1"), 6);
    }, 120_000);

    it("séquence de l'UER 7.1 sur un ampli 7.1 : chaque canal à l'identique", async () => {
      check(await readBack("7.1", "ebu", "7.1"), 8);
    }, 120_000);

    it("BLITS 5.1 sur un ampli 7.1, séquence 7.1 sur un ampli 5.1 : VBAP à l'azimut de chaque canal, LFE au LFE", async () => {
      check(await readBack("5.1", "blits", "7.1"), 8);
      check(await readBack("7.1", "ebu", "5.1"), 6);
    }, 240_000);

    it("une `music` 5.1 et 7.1 (sa tranche à N canaux, fader à −6 dB) : chaque canal à sa place, au niveau du fader", async () => {
      check(await readBack("5.1", "blits", "5.1", { faderDb: -6 }), 6);
      check(await readBack("7.1", "ebu", "5.1", { faderDb: -6 }), 6);
      check(await readBack("5.1", "blits", "stereo", { faderDb: -6 }), 2);
    }, 240_000);

    /**
     * Au casque (D21, points 5 et 10) : un 5.1 à 1 kHz sur tous ses canaux,
     * en enceintes virtuelles (`voice` : une voix mono placée, le témoin).
     * `turns` : des places pendant le son. Rend la plus grande dérivée
     * seconde de chaque oreille, rapportée à celle d'un sinus de même crête
     * (D5 : × 1,44 au plus, la borne de la console), et l'écart à la
     * référence (le 5.1 sans rotation) : pour chaque enceinte, UN
     * `ConvolverNode` portant la HRIR que rend le décodeur à son angle,
     * Σ_k y_k(azimut) · filtre_k (D22) — ni encodeur, ni bus, ni décodeur.
     */
    const headphones = (
      turns: readonly [number, number][],
      what: "film" | "voice" = "film",
    ): Promise<{ ratio: number[]; error: number[] }> => {
      if (chrome === null) throw new Error("Chrome n'est pas lancé");
      return chrome.evaluate<{ ratio: number[]; error: number[] }>(
        `(async () => {
          const rate = 48000, seconds = 1.4, len = Math.round(rate * seconds);
          const tone = new Float32Array(len);
          for (let i = 0; i < len; i++) tone[i] = 0.1 * Math.sin(2 * Math.PI * 1000 * i / rate);
          const play = (ctx, channels) => {
            const b = ctx.createBuffer(channels, len, rate);
            for (let c = 0; c < channels; c++) b.getChannelData(c).set(tone);
            const n = ctx.createBufferSource();
            n.buffer = b;
            n.start();
            return n;
          };
          const ctx = new OfflineAudioContext(2, len, rate);
          const desk = MediaWeb.createConsole(MediaWeb.createAudioGraph(ctx), { spatial: Spatial.consolePlacement });
          desk.listen({ mode: "binaural" }, { decoder: Ku100.KU100 });
          const voice = ${JSON.stringify(what)} === "voice";
          const ch = voice
            ? desk.addChannel("voix", { node: play(ctx, 1), kind: "voice", layout: "mono" })
            : desk.addChannel("film", { node: play(ctx, 6), kind: "music", layout: "5.1" });
          if (voice) ch.place({ azimuth: 0 });
          for (const [t, azimuth] of ${JSON.stringify(turns)})
            void ctx.suspend(t).then(() => { ch.place({ azimuth }); void ctx.resume(); });
          const out = await ctx.startRendering();
          // La référence : par canal principal, la HRIR du décodeur à son angle.
          const ref = new OfflineAudioContext(2, len, rate);
          const F = Ku100.KU100, taps = F.left[0].length, y = new Float64Array(16);
          for (const s of Spatial.SPEAKER_LAYOUTS["5.1"]) {
            if (s.lfe) continue;
            Spatial.sphericalHarmonics(3, s.azimuth, 0, y);
            const ir = ref.createBuffer(2, taps, rate);
            for (const [c, bank] of [[0, F.left], [1, F.right]]) {
              const d = ir.getChannelData(c);
              for (let k = 0; k < 16; k++) for (let i = 0; i < taps; i++) d[i] += y[k] * bank[k][i];
            }
            const conv = ref.createConvolver();
            conv.normalize = false;
            conv.buffer = ir;
            play(ref, 1).connect(conv).connect(ref.destination);
          }
          const want = await ref.startRendering();
          const from = Math.round(0.3 * rate);
          const k = (2 * Math.PI * 1000 / rate) ** 2;
          const ratio = [], error = [];
          for (let o = 0; o < 2; o++) {
            const y = out.getChannelData(o), w = want.getChannelData(o);
            let pk = 0, d2 = 0, e = 0;
            for (let i = from; i < len - 1; i++) {
              pk = Math.max(pk, Math.abs(y[i]));
              d2 = Math.max(d2, Math.abs(y[i + 1] - 2 * y[i] + y[i - 1]));
              e = Math.max(e, Math.abs(y[i] - w[i]));
            }
            ratio.push(d2 / (pk * k));
            error.push(e);
          }
          return { ratio, error };
        })()`,
        120_000,
      );
    };

    it("au casque, les enceintes virtuelles : chaque canal rendu par le décodeur binaural à l'angle de son enceinte (D22)", async () => {
      const r = await headphones([]);
      // Encoder puis convoluer, ou convoluer la somme : le même calcul, dans
      // un autre ordre (arrondis du flottant 32 bits ; signal à 0,1 de crête).
      for (const e of r.error) expect(e).toBeLessThan(1e-5);
      for (const v of r.ratio) expect(v).toBeLessThanOrEqual(1.44);
    }, 120_000);

    /*
     * Mesuré le 2026-12-19 (Chrome, hors ligne) avec le `PannerNode` HRTF de
     * Blink : une VOIX déplacée de même montait à × 6,9, la scène 5.1 à
     * × 4,0. Avec l'encodeur ambisonique (D22), un déplacement n'est plus
     * qu'une rampe de gains : D5 tient, pour la voix comme pour la scène.
     */
    it("au casque, la scène qui tourne sous le son et une voix déplacée de même : sans saut (D5, D22)", async () => {
      const turns: [number, number][] = [
        [0.4, 90],
        [0.7, -120],
        [0.9, -100],
        [1.1, 45],
      ];
      const [film, voice] = await Promise.all([
        headphones(turns),
        headphones(turns, "voice"),
      ]);
      for (const v of [...film.ratio, ...voice.ratio])
        expect(v).toBeLessThanOrEqual(1.44);
    }, 120_000);

    it("BLITS 5.1 et séquence 7.1 en stéréo : le repli §4.5 (et sa règle étendue), LFE omis", async () => {
      check(await readBack("5.1", "blits", "stereo"), 2);
      check(await readBack("7.1", "ebu", "stereo"), 2);
    }, 240_000);
  },
);
