/**
 * `media/web/container` au banc Chrome (ADR `0034-media-contrat.md`, D15,
 * « Symbiose console ↔ conteneur ») : de vrais décodeurs WebCodecs, un vrai
 * `AudioWorklet`, rendus hors temps réel (`OfflineAudioContext`, suspendu
 * toutes les 1 024 trames pour laisser le fil principal décoder) — sauf la
 * latence de démarrage, mesurée en temps réel.
 *
 * Ce qui se prouve ici :
 * - un MP4 à 4 pistes audio (FLAC, PCM, Opus, AAC) → 4 nœuds, et une
 *   impulsion simultanée sort à la MÊME trame des 4 (0 trame d'écart),
 *   amorçage d'AAC et pré-saut d'Opus compris ; de même à 48, 44,1, 96 et
 *   22,05 kHz dans un contexte à 48 puis à 44,1 kHz ;
 * - l'ordre des canaux en 5.1 et 7.1 (FLAC, PCM, Opus, AAC) : celui de
 *   Chromium à la sortie de chaque nœud ;
 * - le saut exact à la trame, codec par codec, et rééchantillonné ;
 * - aucune discontinuité entre blocs : FLAC et PCM identiques, trame pour
 *   trame, au décodage de ffmpeg ; AAC et Opus comparés, et la dérivée
 *   seconde (D5) d'un sinus tenue ; lecture, pause et saut sans clic ;
 * - la mémoire bornée sur 2 h (source virtuelle, deux pistes PCM) ;
 * - les refus : codec que Chrome ne décode pas, source qui ne se relit pas ;
 * - le coût du processeur dans Chrome, la latence de démarrage, et une prise
 *   réelle de la console (REC MP4) si elle est là (`NF_REC_MP4`).
 *
 * Sans Chrome ou sans ffmpeg : sauté, en le disant.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  FTYP,
  audioEntry,
  box,
  full,
  text,
  u16,
  u32,
  u64,
  u8,
  zeros,
} from "./fixtures/isoBoxes";
import { MP4_DIR } from "./fixtures/mp4/index";
import {
  CHROME_REQUIRED_ENV,
  findChrome,
  launchChrome,
  type IHeadlessChrome,
} from "./headlessChrome";
import { bundleIife, ffmpeg, hasFfmpeg, openBenchPage } from "./playerBench";

const WAVE = fileURLToPath(
  new URL("../src/web/container/waveform.ts", import.meta.url),
);
const ENTRY = fileURLToPath(
  new URL("../src/web/container/index.ts", import.meta.url),
);
const SCREENS = fileURLToPath(
  new URL("../src/web/screens/index.ts", import.meta.url),
);
/** Une prise réelle de la console, relue si elle existe (lecture seule). */
const REC =
  process.env["NF_REC_MP4"] ??
  join(homedir(), "Downloads", "console-2026-12-11_23h16m42.mp4");

/** Un serveur de fichiers statiques : les fixtures du banc. */
async function benchServer(
  files: (name: string) => string | null,
): Promise<{ origin: string; close(): Promise<void> }> {
  const server: Server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://banc").pathname;
    res.setHeader("cache-control", "no-store");
    if (path === "/bench.html") {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end("<!doctype html><title>banc conteneur</title><body></body>");
      return;
    }
    const file = files(path.slice(1));
    if (file === null || !existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader("content-type", "video/mp4");
    res.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Le décodage de ffmpeg (listes de montage appliquées), en flottants, canal 0. */
function ffmpegDecode(file: string): Float32Array {
  const r = spawnSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      file,
      "-map",
      "0:a:0",
      "-ac",
      "1",
      "-f",
      "f32le",
      "-",
    ],
    { maxBuffer: 256 * 1024 * 1024 },
  );
  const b = r.stdout;
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
}

/** Les ordres d'aevalsrc : une salve de 100 Hz (60 ms) par canal, toutes les 0,3 s. */
const bursts = (channels: number): string =>
  Array.from(
    { length: channels },
    (_, c) =>
      `if(between(t\\,${(0.3 * (c + 1)).toFixed(1)}\\,${(0.3 * (c + 1) + 0.06).toFixed(2)})\\,0.5*sin(2*PI*100*t)\\,0)`,
  ).join("|");
/** Une impulsion à la trame `n`. */
const click = (n: number): string => `if(eq(n\\,${n})\\,0.9\\,0)`;

/**
 * Un MP4 progressif de 2 h, VIRTUEL : deux pistes PCM 16 bits stéréo
 * (`ipcm`, ISO/IEC 23003-5), entrelacées par morceaux d'une seconde ; leurs
 * échantillons sont calculés à la demande (sinus de 1 000 et 1 500 Hz).
 * Rend l'en-tête (`ftyp` + en-tête de `mdat`), le `moov` (en fin) et la taille.
 */
const HOURS2 = 7200;
function twoHours(): { head: Uint8Array; moov: Uint8Array; size: number } {
  const rate = 48_000;
  const chunk = rate * 4;
  const head = new Uint8Array([
    ...FTYP,
    ...u32(1),
    ...text("mdat"),
    ...u64(16 + 2 * chunk * HOURS2),
  ]);
  const trak = (id: number): Uint8Array =>
    box(
      "trak",
      full("tkhd", 0, 3, zeros(8), u32(id), zeros(68)),
      box(
        "mdia",
        full("mdhd", 0, 0, zeros(8), u32(rate, rate * HOURS2), u16(0x55c4, 0)),
        full("hdlr", 0, 0, u32(0), text("soun"), zeros(12), u8(0)),
        box(
          "minf",
          box(
            "stbl",
            full(
              "stsd",
              0,
              0,
              u32(1),
              audioEntry("ipcm", 2, 16, rate, full("pcmC", 0, 0, u8(1, 16))),
            ),
            full("stts", 0, 0, u32(1, rate * HOURS2, 1)),
            full("stsc", 0, 0, u32(1, 1, rate, 1)),
            full("stsz", 0, 0, u32(4, rate * HOURS2)),
            full(
              "stco",
              0,
              0,
              u32(
                HOURS2,
                ...Array.from(
                  { length: HOURS2 },
                  (_, k) => head.length + 2 * chunk * k + (id - 1) * chunk,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  const moov = box(
    "moov",
    full("mvhd", 0, 0, zeros(8), u32(1000, HOURS2 * 1000), zeros(80)),
    trak(1),
    trak(2),
  );
  return { head, moov, size: head.length + 2 * chunk * HOURS2 + moov.length };
}

// Chaque cas rend plusieurs secondes de son, décode, et attend la page.
vi.setConfig({ testTimeout: 120_000 });

const lookup = findChrome();
const runnable = lookup.path !== null && hasFfmpeg();
const why = lookup.path === null ? lookup.reason : "ffmpeg introuvable";

if (!runnable && !lookup.required)
  console.warn(
    `\n⚠  source de console au banc Chrome : tests SAUTÉS, rien n'est vérifié — ${why}.\n`,
  );

if (!runnable && lookup.required)
  describe("source de console au banc Chrome", () => {
    it(`Chrome et ffmpeg sont exigés (${CHROME_REQUIRED_ENV}=1)`, () => {
      expect.fail(why);
    });
  });

describe.skipIf(!runnable)(
  runnable
    ? "source de console au banc Chrome (WebCodecs, AudioWorklet)"
    : `source de console au banc Chrome — SAUTÉ : ${why}`,
  () => {
    let chrome: IHeadlessChrome | null = null;
    let home: { origin: string; close(): Promise<void> } | null = null;
    let dir = "";
    const measures: string[] = [];

    const page = <T>(expression: string, timeoutMs?: number): Promise<T> => {
      if (chrome === null) throw new Error("Chrome n'est pas lancé");
      return chrome.evaluate<T>(expression, timeoutMs);
    };
    const run = <T>(body: string, timeoutMs = 60_000): Promise<T> =>
      page<T>(`(async () => { ${PRELUDE}\n${body} })()`, timeoutMs);

    /**
     * Le décor dans la page : ouvrir une fixture, brancher chaque canal de
     * chaque piste sur un canal de la destination, rendre hors temps réel en
     * relevant l'horloge commune (`timeAt`) à chaque suspension.
     */
    const PRELUDE = `
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const offline = (seconds, rate = 48000, channels = 8) =>
        new OfflineAudioContext({ numberOfChannels: channels, length: Math.round(seconds * rate), sampleRate: rate });
      const open = async (name, ctx, options = {}) =>
        Container.openContainerSource(await (await fetch("/" + name)).blob(), { context: ctx, ...options });
      const wire = (ctx, src) => {
        const total = src.tracks.reduce((n, t) => n + t.channels, 0);
        const m = ctx.createChannelMerger(total);
        let ch = 0;
        for (const t of src.tracks) {
          const sp = ctx.createChannelSplitter(t.channels);
          t.node.connect(sp);
          for (let c = 0; c < t.channels; c++) sp.connect(m, c, ch++);
        }
        m.connect(ctx.destination);
        return total;
      };
      // Rendu suspendu toutes les 1 024 trames ; \`at(f)\` : actions à la trame f ;
      // rend les canaux et les relevés [trame du contexte, trame de lecture].
      const render = async (ctx, src, at = {}) => {
        const R = ctx.sampleRate;
        const clock = [];
        for (let f = 1024; f < ctx.length; f += 1024)
          ctx.suspend(f / R).then(async () => {
            await sleep(2);
            if (src.state === "playing") clock.push([f, Math.round(src.timeAt(f / R) * R)]);
            await at[f]?.();
            await sleep(1);
            await ctx.resume();
          });
        const buf = await ctx.startRendering();
        return { channels: Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c)), clock };
      };
      const peak = (a, from = 0) => { let k = from; for (let i = from; i < a.length; i++) if (Math.abs(a[i]) > Math.abs(a[k])) k = i; return k; };
      // La trame du contexte où sonne la trame de lecture \`n\` (dernier relevé avant elle).
      const whereIs = (clock, n) => { const c = clock.filter(([, m]) => m <= n).at(-1); return c === undefined ? -1 : c[0] + n - c[1]; };
      const curve = (a, from, to) => { let m = 0; for (let i = Math.max(2, from); i < to; i++) m = Math.max(m, Math.abs(a[i] - 2 * a[i - 1] + a[i - 2])); return m; };
    `;

    const make = (name: string, args: readonly string[]): void => {
      ffmpeg([...args, name], dir);
    };

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), "nodefony-container-"));
      // L'onde : deux pistes AAC — 60 Hz 2 s puis silence ; 8 kHz — et une minute stéréo.
      make("wave.mp4", [
        "-f",
        "lavfi",
        "-i",
        "aevalsrc=if(lt(t\\,2)\\,0.5*sin(2*PI*60*t)\\,0):s=48000:d=4",
        "-f",
        "lavfi",
        "-i",
        "sine=f=8000:r=48000:d=4",
        "-map",
        "0",
        "-map",
        "1",
        "-c:a",
        "aac",
      ]);
      make("minute.mp4", [
        "-f",
        "lavfi",
        "-i",
        "sine=f=440:r=48000:d=60",
        "-ac",
        "2",
        "-c:a",
        "aac",
      ]);
      // Image + son : H.264 à images B (liste de montage de deux images), AAC, 4 s.
      make("av.mp4", [
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=320x180:rate=25:d=4",
        "-f",
        "lavfi",
        "-i",
        "sine=f=440:r=48000:d=4",
        "-c:v",
        "libx264",
        "-bf",
        "2",
        "-g",
        "25",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
      ]);
      // Image de 2 s, son de 1,2 s : l'horloge (le son) finit avant l'image.
      make("av-short.mp4", [
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=320x180:rate=25:d=2",
        "-f",
        "lavfi",
        "-i",
        "sine=f=440:r=48000:d=1.2",
        "-c:v",
        "libx264",
        "-bf",
        "2",
        "-g",
        "25",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
      ]);
      // 4 pistes, 4 codecs, une impulsion à la trame 48 000 de chacune ;
      // langue et nom dits par le fichier.
      const input = (expr: string): string[] => ["-f", "lavfi", "-i", expr];
      const one = `aevalsrc=${click(48_000)}:s=48000:d=2`;
      const two = `aevalsrc=${click(48_000)}|${click(48_000)}:s=48000:d=2`;
      make("four.mp4", [
        ...input(one),
        ...input(two),
        ...input(one),
        ...input(two),
        "-map",
        "0",
        "-map",
        "1",
        "-map",
        "2",
        "-map",
        "3",
        "-c:a:0",
        "flac",
        "-c:a:1",
        "pcm_s16le",
        "-c:a:2",
        "libopus",
        "-c:a:3",
        "aac",
        "-metadata:s:a:0",
        "language=fra",
        "-metadata:s:a:1",
        "language=eng",
        "-metadata:s:a:2",
        "language=deu",
        "-metadata:s:a:3",
        "language=ita",
      ]);
      // 4 fréquences, une impulsion à 1 s de chacune.
      make("rates.mp4", [
        ...[48_000, 44_100, 96_000, 22_050].flatMap((r) =>
          input(`aevalsrc=${click(r)}:s=${r}:d=2`),
        ),
        "-map",
        "0",
        "-map",
        "1",
        "-map",
        "2",
        "-map",
        "3",
        "-c:a",
        "flac",
      ]);
      // Ordres : une salve par canal, en 5.1 et 7.1, par codec.
      for (const [name, codec] of [
        ["flac", "flac"],
        ["pcm", "pcm_s16le"],
        ["opus", "libopus"],
        ["aac", "aac"],
      ] as const) {
        make(`order6-${name}.mp4`, [
          "-f",
          "lavfi",
          "-i",
          `aevalsrc=${bursts(6)}:s=48000:d=2.2:c=5.1`,
          "-c:a",
          codec,
        ]);
        make(`order8-${name}.mp4`, [
          "-f",
          "lavfi",
          "-i",
          `aevalsrc=${bursts(8)}:s=48000:d=2.8:c=7.1`,
          "-c:a",
          codec,
        ]);
        // Saut : une impulsion à la trame 72 017 (1,5 s + 17 trames).
        make(`seek-${name}.mp4`, [
          "-f",
          "lavfi",
          "-i",
          `aevalsrc=${click(72_017)}:s=48000:d=3`,
          "-c:a",
          codec,
        ]);
        // Continuité : un sinus de 1 kHz à −20 dBFS, 4 s.
        make(`sine-${name}.mp4`, [
          "-f",
          "lavfi",
          "-i",
          "sine=f=1000:r=48000:d=4",
          "-af",
          "volume=-14.98dB",
          "-c:a",
          codec,
        ]);
      }
      // Sans taille (un direct), le `moov` doit venir en tête.
      make("live.mp4", [
        "-f",
        "lavfi",
        "-i",
        "sine=f=440:r=48000:d=2",
        "-c:a",
        "flac",
        "-movflags",
        "+faststart",
      ]);
      make("seek-flac44.mp4", [
        "-f",
        "lavfi",
        "-i",
        `aevalsrc=${click(66_150)}:s=44100:d=3`,
        "-c:a",
        "flac",
      ]);
      const v = twoHours();
      writeFileSync(join(dir, "head.bin"), v.head);
      writeFileSync(join(dir, "moov.bin"), v.moov);
      home = await benchServer((name) =>
        name === "rec.mp4"
          ? REC
          : name === "ac3.mp4"
            ? join(MP4_DIR, "ac3.mp4")
            : /^[\w.-]+$/u.test(name)
              ? normalize(join(dir, name))
              : null,
      );
      chrome = await launchChrome(lookup.path ?? "", [
        "--autoplay-policy=no-user-gesture-required",
        "--enable-precise-memory-info",
        "--js-flags=--expose-gc",
      ]);
      await openBenchPage(chrome, home.origin);
      await page(await bundleIife(ENTRY, "Container"));
      await page(await bundleIife(WAVE, "Wave"));
      await page(await bundleIife(SCREENS, "Screens"));
    }, 180_000);

    afterAll(async () => {
      await chrome?.close();
      await home?.close();
      if (dir !== "") rmSync(dir, { recursive: true, force: true });
      if (measures.length > 0)
        console.log(
          `\nsource de console au banc Chrome — mesures :\n  ${measures.join("\n  ")}\n`,
        );
    });

    it("un MP4 à 4 pistes audio (FLAC, PCM, Opus, AAC) → 4 nœuds ; une impulsion simultanée sort à la MÊME trame des 4 (0 trame d'écart)", async () => {
      const r = await run<{
        tracks: [number, string, string, string | null, string][];
        peaks: number[];
        opened: number;
      }>(`
        const ctx = offline(2.3);
        const t0 = performance.now();
        const src = await open("four.mp4", ctx);
        const opened = performance.now() - t0;
        wire(ctx, src);
        src.play();
        const { channels } = await render(ctx, src);
        return {
          tracks: src.tracks.map((t) => [t.id, t.codec, String(t.layout), t.language ?? null, t.order]),
          peaks: channels.slice(0, 6).map((c) => peak(c)),
          opened,
        };
      `);
      measures.push(
        `4 pistes (FLAC, PCM, Opus, AAC) : ouvert et première fenêtre décodée en ${r.opened.toFixed(0)} ms ; impulsion aux trames ${r.peaks.join(", ")}`,
      );
      expect(r.tracks).toEqual([
        [1, "flac", "mono", "fra", "chromium"],
        [2, "pcm-s16", "stereo", "eng", "chromium"],
        [3, "opus", "mono", "deu", "chromium"],
        [4, "mp4a.40.2", "stereo", "ita", "chromium"],
      ]);
      // Même trame partout ; le départ attend la première fenêtre (une
      // suspension au plus).
      expect(new Set(r.peaks).size).toBe(1);
      expect(r.peaks[0]).toBeGreaterThanOrEqual(48_000);
    });

    it.each([48_000, 44_100])(
      "48, 44,1, 96 et 22,05 kHz dans un contexte à %i Hz : rééchantillonnées, 0 trame d'écart",
      async (rate) => {
        const peaks = await run<number[]>(`
          const ctx = offline(2.3, ${rate});
          const src = await open("rates.mp4", ctx);
          wire(ctx, src);
          src.play();
          const { channels } = await render(ctx, src);
          return channels.slice(0, 4).map((c) => peak(c));
        `);
        expect(new Set(peaks).size).toBe(1);
      },
    );

    it.each(["flac", "pcm", "opus", "aac"])(
      "%s en 5.1 et 7.1 : chaque canal du nœud est celui de l'ordre de Chromium",
      async (codec) => {
        const r = await run<{
          order: string[];
          layout: string[];
          first: number[][];
        }>(`
          const order = [];
          const layout = [];
          const first = [];
          for (const n of [6, 8]) {
            const ctx = offline(n === 6 ? 2.4 : 3, 48000, n);
            const src = await open("order" + n + "-${codec}.mp4", ctx);
            order.push(src.tracks[0].order);
            layout.push(String(src.tracks[0].layout));
            wire(ctx, src);
            src.play();
            const { channels } = await render(ctx, src);
            // L'instant (s, au dixième) de la salve de chaque canal.
            first.push(channels.map((c) => Math.round(c.findIndex((v) => Math.abs(v) > 0.05) / 4800) / 10));
          }
          return { order, layout, first };
        `);
        expect(r.order).toEqual(["chromium", "chromium"]);
        // Ordre établi : la disposition est NOMMÉE (tranche multicanale, D21).
        expect(r.layout).toEqual(["5.1", "7.1"]);
        // ffmpeg écrit 5.1 = FL FR FC LFE BL BR et 7.1 = FL FR FC LFE BL BR
        // SL SR ; Chromium : L R C LFE (S|B)L (S|B)R et L R C LFE BL BR SL SR —
        // le canal c du nœud porte la salve du canal c (0,3 s × (c + 1)).
        // Le départ attend la première fenêtre : les instants sont relatifs à
        // la salve du canal 0.
        const relative = (times: number[] | undefined): number[] =>
          (times ?? []).map((t) => +(t - (times?.[0] ?? 0) + 0.3).toFixed(1));
        expect(relative(r.first[0])).toEqual([0.3, 0.6, 0.9, 1.2, 1.5, 1.8]);
        expect(relative(r.first[1])).toEqual([
          0.3, 0.6, 0.9, 1.2, 1.5, 1.8, 2.1, 2.4,
        ]);
      },
    );

    it.each(["flac", "pcm", "opus", "aac", "flac44"])(
      "%s : le saut repart à la trame EXACTE (impulsion à la trame 72 017, saut à 1,234567 s)",
      async (codec) => {
        const r = await run<{
          seeked: number;
          got: number;
          expected: number;
          amp: number;
        }>(`
          const ctx = offline(1.2);
          const src = await open("seek-${codec}.mp4", ctx);
          wire(ctx, src);
          const seeked = await src.seek(1.234567);
          src.play();
          const { channels, clock } = await render(ctx, src);
          const got = peak(channels[0]);
          return { seeked, got, expected: whereIs(clock, 72000 + ${codec === "flac44" ? 0 : 17}), amp: Math.abs(channels[0][got]) };
        `);
        expect(r.seeked).toBe(Math.round(1.234567 * 48_000) / 48_000);
        expect(r.expected).toBeGreaterThan(0);
        expect(r.got).toBe(r.expected);
        expect(r.amp).toBeGreaterThan(0.5);
      },
    );

    it.each(["flac", "pcm", "aac", "opus"])(
      "%s : aucune discontinuité entre blocs — la sortie suit le décodage de ffmpeg trame pour trame ; un sinus garde sa dérivée seconde (D5)",
      async (codec) => {
        const r = await run<{
          out: number[];
          clock: [number, number][];
          ratio: number;
        }>(`
          const ctx = offline(3.5);
          const src = await open("sine-${codec}.mp4", ctx);
          wire(ctx, src);
          src.play();
          const { channels, clock } = await render(ctx, src);
          const c = channels[0];
          let amp = 0;
          for (let i = 24000; i < c.length; i++) amp = Math.max(amp, Math.abs(c[i]));
          const ratio = curve(c, 4800 + 4096, c.length) / (amp * (2 * Math.PI * 1000 / 48000) ** 2);
          return { out: Array.from(c.subarray(24000, 24000 + 96000)), clock: clock.slice(0, 40), ratio };
        `);
        const ref = ffmpegDecode(join(dir, `sine-${codec}.mp4`));
        // Trame de lecture de la sortie 24 000, par l'horloge commune.
        const c = r.clock.find(([f]) => f >= 24_000) ?? [0, 0];
        const at = c[1] - (c[0] - 24_000);
        let max = 0;
        r.out.forEach((v, i) => {
          max = Math.max(max, Math.abs(v - (ref[at + i] ?? 0)));
        });
        measures.push(
          `${codec} : sinus 1 kHz, 2 s après le départ — écart à ffmpeg ${max.toExponential(1)} ; dérivée seconde × ${r.ratio.toFixed(3)} celle du sinus`,
        );
        // FLAC : identique. PCM : Chrome divise un échantillon positif par
        // 32 767, ffmpeg par 32 768 (6,8e-7 sur ce sinus, mesuré).
        // AAC et Opus : décodeurs voisins, écart affiché.
        if (codec === "flac") expect(max).toBe(0);
        else if (codec === "pcm") expect(max).toBeLessThan(1e-6);
        else expect(max).toBeLessThan(1e-3);
        expect(r.ratio).toBeLessThanOrEqual(1.44);
      },
    );

    it("lecture, pause, reprise, saut en cours de lecture : aucun clic (D5 : dérivée seconde ≤ × 1,44)", async () => {
      const ratio = await run<number>(`
        const ctx = offline(3.5);
        const src = await open("sine-flac.mp4", ctx);
        wire(ctx, src);
        src.play();
        const { channels } = await render(ctx, src, {
          [1024 * 30]: () => src.pause(),
          [1024 * 50]: () => src.play(),
          [1024 * 90]: () => src.seek(0.3721),
        });
        let amp = 0;
        for (const v of channels[0]) amp = Math.max(amp, Math.abs(v));
        return curve(channels[0], 4, channels[0].length) / (amp * (2 * Math.PI * 1000 / 48000) ** 2);
      `);
      measures.push(
        `lecture, pause, reprise, saut : dérivée seconde × ${ratio.toFixed(3)} celle du sinus`,
      );
      expect(ratio).toBeLessThanOrEqual(1.44);
    });

    it("2 h simulées (deux pistes PCM, source virtuelle) : sauts exacts à 1 h et 1 h 59, lecture de 30 s ; lectures et mémoire bornées", async () => {
      const r = await run<{
        opened: number;
        served: number;
        maxAhead: number;
        heap: number[];
        during: number[];
        exact: boolean[];
        buffered: number[];
        duration: number;
      }>(
        `
        const head = new Uint8Array(await (await fetch("/head.bin")).arrayBuffer());
        const moov = new Uint8Array(await (await fetch("/moov.bin")).arrayBuffer());
        const RATE = 48000, CHUNK = RATE * 4, H = ${HOURS2};
        const size = head.length + 2 * CHUNK * H + moov.length;
        const moovAt = size - moov.length;
        // 16 bits → flottant comme le décodeur PCM de Chrome (mesuré) : le
        // positif divisé par 32 767, le négatif par 32 768.
        const float = (v) => Math.fround(v > 0 ? v / 32767 : v / 32768);
        const value = (track, frame) => Math.round(16383 * Math.sin(2 * Math.PI * (track === 0 ? 1000 : 1500) * frame / RATE));
        let served = 0, maxAt = 0;
        const source = { size, read: async (offset, length) => {
          const out = new Uint8Array(Math.max(0, Math.min(length, size - offset)));
          for (let i = 0; i < out.length; i++) {
            const at = offset + i;
            if (at < head.length) out[i] = head[at];
            else if (at >= moovAt) out[i] = moov[at - moovAt];
            else {
              const d = at - head.length, k = Math.floor(d / (2 * CHUNK)), r = d % (2 * CHUNK);
              const track = r < CHUNK ? 0 : 1, inChunk = r % CHUNK;
              const v = value(track, k * RATE + Math.floor(inChunk / 4)) & 0xffff;
              out[i] = inChunk % 2 === 0 ? v & 0xff : v >> 8;
              if (at > maxAt) maxAt = at;
            }
          }
          served += out.length;
          return out;
        } };
        const heap = () => (globalThis.gc(), performance.memory.usedJSHeapSize);
        const heaps = [heap()];
        // Le tas PENDANT les 30 s jouées (après ramasse-miettes) : une fuite
        // par bloc le ferait monter.
        const during = [];
        const exact = [];
        const buffered = [];
        let maxAhead = 0;
        let opened = 0;
        let duration = 0;
        for (const [seekS, playS] of [[0, 30], [3600.0123, 3], [7140.5, 3]]) {
          const ctx = offline(playS + 0.3);
          const t0 = performance.now();
          const src = await Container.openContainerSource(source, { context: ctx });
          if (seekS === 0) { opened = performance.now() - t0; duration = src.durationS; }
          const n0 = Math.round((await src.seek(seekS)) * RATE);
          wire(ctx, src);
          src.play();
          const { channels, clock } = await render(ctx, src, Object.fromEntries(Array.from({ length: 60 }, (_, i) => [1024 * (i + 1) * 20, () => {
            buffered.push(src.buffered);
            if (seekS === 0 && i % 10 === 9) during.push(heap());
            // Ce qui est lu d'avance dans le fichier, au-delà de la lecture.
            const playing = Math.floor(src.positionS * RATE);
            const byteOfPlay = head.length + Math.floor(playing / RATE) * 2 * CHUNK;
            maxAhead = Math.max(maxAhead, maxAt - byteOfPlay);
          }])));
          // Exact : après le fondu d'entrée, chaque trame est le sinus de la piste
          // à sa trame de lecture (relevée par l'horloge commune).
          const c = clock.find(([f]) => f >= RATE * 0.2);
          let ok = c !== undefined;
          for (let j = 0; ok && j < RATE; j++) {
            const f = c[0] + j, m = c[1] + j;
            ok = channels[0][f] === float(value(0, m)) && channels[2][f] === float(value(1, m));
          }
          exact.push(ok && c[1] >= n0 && c[1] < n0 + RATE * playS);
          await src.close();
          heaps.push(heap());
        }
        return { opened, served, maxAhead, heap: heaps, during, exact, buffered: [Math.min(...buffered), Math.max(...buffered)], duration };
      `,
        300_000,
      );
      const mib = (n: number): string => (n / 2 ** 20).toFixed(1);
      measures.push(
        `2 h virtuelles (2 pistes PCM stéréo, ${mib(2 * 192_000 * HOURS2 + 1000)} Mio) : ouvert en ${r.opened.toFixed(0)} ms ; 36 s jouées en 3 endroits, ${mib(r.served)} Mio lus ; lu d'avance au plus ${mib(r.maxAhead)} Mio ; tampon ${r.buffered.map((b) => b.toFixed(2)).join(" à ")} s ; tas JS pendant les 30 s ${r.during.map(mib).join(", ")} Mio (rendu hors temps réel compris)`,
      );
      expect(r.duration).toBe(HOURS2);
      expect(r.exact).toEqual([true, true, true]);
      // 36 s jouées (2 pistes × 192 000 o/s = 13,2 Mio) + la fenêtre d'avance
      // et le pré-roulage de chaque ouverture : jamais le fichier.
      expect(r.served).toBeLessThan(40 * 2 ** 20);
      expect(r.maxAhead).toBeLessThan(4 * 384_000 + 2 ** 20);
      expect(r.buffered[1]).toBeLessThanOrEqual(3.1);
      // Le tas ne grandit pas avec la durée jouée.
      expect(Math.max(...r.during) - Math.min(...r.during)).toBeLessThan(
        4 * 2 ** 20,
      );
    });

    it("refus : un codec que Chrome ne décode pas (AC-3) ; une source sans taille ne saute pas (`FormatError` `seek`)", async () => {
      const r = await run<{ ac3: string; seek: string; plays: string }>(`
        const ctx = offline(1);
        const ac3 = await open("ac3.mp4", ctx).then((s) => "ouverte, écartées : " + s.skipped.join(","), (e) => e.name + ":" + e.reason);
        const bytes = new Uint8Array(await (await fetch("/live.mp4")).arrayBuffer());
        const live = { size: null, read: async (o, l) => bytes.subarray(o, o + l) };
        const src = await Container.openContainerSource(live, { context: ctx });
        const seek = await src.seek(1).then(() => "sauté", (e) => e.name + ":" + e.reason);
        return { ac3, seek, plays: src.state };
      `);
      // Chrome (macOS) n'a pas de décodeur AC-3 : la seule piste est écartée.
      expect(r.ac3).toBe("ContainerSourceError:unsupported");
      expect(r.seek).toBe("FormatError:seek");
      expect(r.plays).toBe("paused");
    });

    it("coût du processeur dans Chrome : 4 pistes stéréo, à 48 et à 44,1 kHz (rééchantillonnées), 20 s rendues hors temps réel", async () => {
      const load = spawnSync("uptime", { encoding: "utf8" }).stdout.trim();
      const r = await run<[number, number][]>(
        `
        const out = [];
        for (const rate of [48000, 44100]) {
          const ctx = offline(20, 48000, 2);
          await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([Container.containerWorkletSource()], { type: "text/javascript" })));
          const node = new AudioWorkletNode(ctx, Container.CONTAINER_PROCESSOR, {
            numberOfInputs: 0, numberOfOutputs: 4, outputChannelCount: [2, 2, 2, 2],
            processorOptions: { tracks: Array.from({ length: 4 }, () => ({ channels: 2, sampleRate: rate, capacity: rate * 22 })), tau: 0.01 },
          });
          const sum = ctx.createGain();
          for (let k = 0; k < 4; k++) {
            const d = new Float32Array(2 * rate * 21);
            for (let i = 0; i < d.length; i++) d[i] = Math.sin(i * 0.01) * 0.1;
            node.port.postMessage({ t: "data", k, at: 0, d, e: 0 }, [d.buffer]);
            node.connect(sum, k);
          }
          sum.connect(ctx.destination);
          node.port.postMessage({ t: "play" });
          await sleep(300);
          const t0 = performance.now();
          await ctx.startRendering();
          out.push([rate, performance.now() - t0]);
        }
        return out;
      `,
        120_000,
      );
      for (const [rate, ms] of r)
        measures.push(
          `coût (Chrome, ${load}) : 4 pistes stéréo à ${rate} Hz → 48 kHz, 20 s rendues en ${ms.toFixed(0)} ms = ${((ms / 20_000) * 100).toFixed(2)} % d'un cœur`,
        );
      expect(r).toHaveLength(2);
    });

    it("l'onde par bandes (`computeWaveform`) : la bonne couleur au bon endroit, une ligne par piste ; une minute stéréo, son coût à 100 % et à 50 % d'un cœur", async () => {
      const r = await run<{
        tracks: number;
        a: [number, number, number, number];
        b: [number, number, number];
        full: number;
        half: number;
        cols: number;
      }>(`
        const blob = async (n) => (await fetch("/" + n)).blob();
        const avg = (a, from, to) => { let s = 0; for (let i = from; i < to; i++) s += a[i]; return s / (to - from); };
        const w = await Wave.computeWaveform(await blob("wave.mp4"), { columns: 40, worker: false });
        const [A, B] = w;
        const minute = await blob("minute.mp4");
        let t0 = performance.now();
        const m = await Wave.computeWaveform(minute, { columns: 400, worker: false, share: 1 });
        const full = performance.now() - t0;
        t0 = performance.now();
        await Wave.computeWaveform(minute, { columns: 400, worker: false, share: 0.5 });
        const half = performance.now() - t0;
        return {
          tracks: w.length,
          a: [avg(A.low, 2, 18), avg(A.mid, 2, 18), avg(A.low, 22, 38) + avg(A.mid, 22, 38) + avg(A.high, 22, 38), A.durationS],
          b: [avg(B.high, 2, 38), avg(B.mid, 2, 38), avg(B.low, 2, 38)],
          full, half, cols: m[0].columns,
        };
      `);
      measures.push(
        `onde : une minute stéréo AAC, 400 colonnes, sur place — ${r.full.toFixed(0)} ms à 100 % d'un cœur (${(60_000 / r.full).toFixed(0)} × le temps réel), ${r.half.toFixed(0)} ms à 50 %`,
      );
      expect(r.tracks).toBe(2);
      expect(r.a[3]).toBeCloseTo(4, 1);
      // Piste A : les graves pendant 2 s, puis rien.
      expect(r.a[0]).toBeGreaterThan(2.5 * r.a[1]);
      expect(r.a[2]).toBeLessThan(3);
      // Piste B : les aigus (pentes de 6 dB/oct : un tiers déborde en médiums).
      expect(r.b[0]).toBeGreaterThan(2.5 * r.b[1]);
      expect(r.b[0]).toBeGreaterThan(10 * r.b[2]);
      expect(r.cols).toBe(400);
      // À 50 % d'un cœur : jamais plus vite qu'à 100 %.
      expect(r.half).toBeGreaterThan(r.full * 0.9);
    });

    it("l'image du fichier (`video: true`) : décodée par WebCodecs, donnée d'avance, DATÉE de son instant sur l'horloge du son ; saut exact à l'arrêt ; sans `video`, aucune image lue", async () => {
      const r = await run<{
        plain: boolean;
        first: number;
        size: string;
        lags: number[];
        ahead: number;
        exact: number;
        count: number;
        seeked: number[];
        thumb: boolean;
      }>(`
        const ctx = new AudioContext({ sampleRate: 48000 });
        await ctx.resume();
        const plain = (await open("av.mp4", ctx)).video === null;
        const src = await open("av.mp4", ctx, { video: true });
        for (const t of src.tracks) t.node.connect(ctx.destination);
        const v = src.video;
        const got = [];
        let ahead = 0;
        let exact = 0;
        v.image.start((f, at, contextS) => {
          // D'avance : l'instant que le son jouera à la DATE de l'image.
          const lead = (at - performance.now()) / 1000;
          ahead = Math.max(ahead, lead);
          const s = f.timestamp / 1e6;
          // En lecture, l'instant du contexte est celui du son, à l'échantillon.
          if (!Number.isNaN(contextS))
            exact = Math.max(exact, Math.abs(contextS - src.contextTimeAt(s)));
          got.push([s, src.positionS + (Number.isNaN(contextS) ? 0 : lead), at]);
          f.close();
        });
        const thumb = new OffscreenCanvas(92, 52);
        v.thumbnail(thumb);
        src.play();
        await sleep(1500);
        src.pause();
        await sleep(100);
        const played = got.slice();
        got.length = 0;
        await src.seek(2.52);
        await sleep(600);
        const seeked = got.map((g) => g[0]);
        const px = thumb.getContext("2d").getImageData(46, 26, 1, 1).data;
        await src.close();
        await ctx.close();
        // L'écart (s) entre l'instant que le son joue (rendu) à la date de l'image, et l'image.
        const lags = played.slice(1).map((g) => g[1] - g[0]);
        return { plain, first: played[0]?.[0] ?? -1, size: v.width + "×" + v.height, lags, ahead, exact, count: played.length, seeked, thumb: px[0] + px[1] + px[2] > 0 };
      `);
      const sorted = r.lags.toSorted((a, b) => a - b);
      const median = sorted[sorted.length >> 1] ?? NaN;
      measures.push(
        `image du fichier : ${r.size}, ${String(r.count)} images en 1,5 s, données jusqu'à ${(r.ahead * 1000).toFixed(0)} ms d'avance ; écart son rendu à la date de l'image − image : médiane ${(median * 1000).toFixed(1)} ms, de ${((sorted[0] ?? NaN) * 1000).toFixed(1)} à ${((sorted.at(-1) ?? NaN) * 1000).toFixed(1)} ms`,
      );
      expect(r.plain).toBe(true);
      // Liste de montage appliquée : la première image est à 0.
      expect(r.first).toBeCloseTo(0, 3);
      expect(r.size).toBe("320×180");
      // Des images, sans compter la cadence : sous charge, une image en retard
      // est remplacée par la suivante (c'est voulu) — ce qui se prouve ici
      // est le calage, pas la cadence de la machine.
      expect(r.count).toBeGreaterThanOrEqual(10);
      // Jamais plus d'une image d'écart avec le son (40 ms), dans un sens ou l'autre.
      expect(Math.max(...r.lags.map(Math.abs))).toBeLessThan(0.08);
      // Données d'avance (ADR D18), 100 ms au plus (un relevé d'horloge de jeu).
      expect(r.ahead).toBeGreaterThan(0.02);
      expect(r.ahead).toBeLessThan(0.11);
      // L'instant du contexte porté par l'image : celui du son, exactement.
      expect(r.exact).toBeLessThan(1e-9);
      // Le saut à l'arrêt : UNE image poussée, l'exacte (n° 63).
      expect(r.seeked).toHaveLength(1);
      expect(r.seeked[0]).toBeCloseTo(2.52, 3);
      expect(r.thumb).toBe(true);
    });

    it("l'image du fichier SEULE sur un écran (`video.feed`, ADR D25 étape 4) : sans mélangeur, un dessin par image montrée, à son instant sur le son, chaque VideoFrame fermée", async () => {
      const r = await run<{
        seen: number[];
        via: string | null;
        stats: { frames: number; draws: number; skipped: number };
        idle: number;
        lags: number[];
        open: number;
        given: number;
        shown: boolean;
        paused: number;
        size: number[];
      }>(`
        const ctx = new AudioContext({ sampleRate: 48000 });
        await ctx.resume();
        const src = await open("av.mp4", ctx, { video: true });
        for (const t of src.tracks) t.node.connect(ctx.destination);
        const v = src.video;
        // Les images données à l'écran, comptées : elles doivent toutes finir fermées.
        const given = [];
        const counted = { width: v.feed.width, height: v.feed.height, subscribe: (l) => v.feed.subscribe((f, at) => { given.push(f); l(f, at); }) };
        // Sans Window Management (aucune permission demandée) : la fenêtre s'ouvre où Chrome veut.
        const screens = await Screens.openScreens({ host: { open: (...a) => window.open(...a), document, addEventListener: (...a) => window.addEventListener(...a), removeEventListener: (...a) => window.removeEventListener(...a) } });
        const out = screens.output({ id: "clip", image: { kind: "feed", feed: counted } });
        const w = window.open("", "nodefony-screen-clip");
        const refreshed = () => new Promise((r) => w.requestAnimationFrame(() => w.requestAnimationFrame(r)));
        // Un second abonné, témoin : l'instant que le son joue quand l'image arrive.
        const lags = [];
        const seen = [];
        const off = v.feed.subscribe((f) => { seen.push(Math.round(f.timestamp / 40000)); if (src.state === "playing") lags.push(src.positionS - f.timestamp / 1e6); f.close(); });
        src.play();
        await sleep(1500);
        src.pause();
        await sleep(200);
        await refreshed();
        const stats = { ...out.stats };
        // En pause : dix rafraîchissements, aucun dessin, aucune image.
        for (let i = 0; i < 10; i++) await refreshed();
        const idle = out.stats.draws - stats.draws + out.stats.frames - stats.frames;
        const canvas = w.document.querySelector("canvas");
        const px = canvas.getContext("2d").getImageData(160, 90, 1, 1).data;
        // Un saut à l'arrêt : UNE image de plus à l'écran.
        await src.seek(2.52);
        await sleep(600);
        await refreshed();
        const paused = out.stats.frames - stats.frames;
        const res = { seen, via: out.via, stats, idle, lags: lags.slice(1), shown: px[0] + px[1] + px[2] > 0, paused, size: [canvas.width, canvas.height] };
        off();
        out.close();
        screens.close();
        await src.close();
        await ctx.close();
        res.given = given.length;
        res.open = given.filter((f) => f.format !== null).length;
        return res;
      `);
      const sorted = r.lags.toSorted((a, b) => a - b);
      measures.push(
        `image du fichier sur un écran : ${String(r.stats.frames)} images reçues, ${String(r.stats.draws)} dessins, ${String(r.stats.skipped)} sautées ; au repos ${String(r.idle)} ; images du fichier non montrées en lecture (minuteur en retard de plus d'une image) : ${String(r.seen.slice(1, -1).reduce((n, k, i, a) => n + (i === 0 ? 0 : k - (a[i - 1] ?? k) - 1), 0))} ; son joué − image à l'arrivée : médiane ${((sorted[sorted.length >> 1] ?? NaN) * 1000).toFixed(1)} ms, de ${((sorted[0] ?? NaN) * 1000).toFixed(1)} à ${((sorted.at(-1) ?? NaN) * 1000).toFixed(1)} ms`,
      );
      expect(r.via).toBe("canvas");
      expect(r.size).toEqual([320, 180]);
      // Des images, sans compter la cadence de la machine ; chacune dessinée ou sautée, jamais deux fois.
      expect(r.stats.frames).toBeGreaterThanOrEqual(10);
      expect(r.stats.draws + r.stats.skipped).toBe(r.stats.frames);
      expect(r.stats.draws).toBeGreaterThan(0);
      expect(r.idle).toBe(0);
      expect(r.shown).toBe(true);
      expect(r.paused).toBe(1);
      // À son instant : jamais avant le son (au relevé d'horloge près), jamais deux images après.
      expect(Math.min(...r.lags)).toBeGreaterThan(-0.02);
      expect(Math.max(...r.lags)).toBeLessThan(0.08);
      expect(r.given).toBeGreaterThanOrEqual(r.stats.frames);
      expect(r.open).toBe(0);
    });

    it("la fin de la présentation (`end`) et l'instant du contexte d'un instant du fichier (`contextTimeAt`, NaN quand l'horloge ne court pas)", async () => {
      const r = await run<{
        end: number | null;
        short: number | null;
        paused: boolean;
        back: number;
        seeking: boolean;
        state: string;
      }>(`
        const ctx = new AudioContext({ sampleRate: 48000 });
        await ctx.resume();
        const src = await open("av.mp4", ctx, { video: true });
        const short = await open("av-short.mp4", ctx, { video: true });
        const paused = Number.isNaN(src.contextTimeAt(0.5));
        src.play();
        await sleep(400);
        const c = ctx.currentTime;
        const back = src.contextTimeAt(src.timeAt(c)) - c;
        await src.seek(1);
        const seeking = Number.isNaN(src.contextTimeAt(1));
        const state = src.state;
        const out = { end: src.endS, short: short.endS, paused, back, seeking, state };
        await src.close();
        await short.close();
        await ctx.close();
        return out;
      `);
      // 4 s d'image (100 images de 40 ms), le son aussi long : la dernière image.
      expect(r.end).toBeCloseTo(4, 2);
      // Le son finit à 1,2 s : plus rien n'avance après, la fin est la sienne.
      expect(r.short).toBeCloseTo(1.2, 2);
      expect(r.paused).toBe(true);
      // L'inverse exact de `timeAt` tant que l'horloge court.
      expect(Math.abs(r.back)).toBeLessThan(1e-9);
      // Juste après un saut en lecture : l'horloge ne court pas encore, quel que soit l'état dit.
      expect(r.seeking).toBe(true);
    });

    it("en temps réel : latence de démarrage (`play()` → premier bloc rendu), et une prise réelle de la console si elle est là", async () => {
      const r = await run<{
        start: number[];
        base: number;
        output: number;
        rec: string | null;
      }>(`
        const ctx = new AudioContext({ sampleRate: 48000 });
        await ctx.resume();
        const src = await open("four.mp4", ctx);
        for (const t of src.tracks) t.node.connect(ctx.destination);
        const start = [];
        for (let i = 0; i < 3; i++) {
          await src.seek(0.1);
          await sleep(100);
          const t0 = performance.now();
          src.play();
          while (src.state !== "playing") await sleep(1);
          start.push(performance.now() - t0);
          src.pause();
          await sleep(150);
        }
        await src.close();
        let rec = null;
        const got = await fetch("/rec.mp4");
        if (got.ok) {
          const t0 = performance.now();
          const s = await Container.openContainerSource(await got.blob(), { context: ctx });
          const opened = performance.now() - t0;
          for (const t of s.tracks) t.node.connect(ctx.destination);
          s.play();
          await sleep(1500);
          rec = "prise réelle : " + s.info.tracks.map((t) => t.kind + (t.kind === "audio" ? " " + t.config.codec + " " + t.config.numberOfChannels + " can." : "")).join(", ")
            + " ; jouées : " + s.tracks.length + " ; ouverte en " + opened.toFixed(0) + " ms ; après 1,5 s : " + s.state + " à " + s.positionS.toFixed(2) + " s sur " + (s.durationS ?? 0).toFixed(1) + " s";
          await s.close();
        }
        const base = ctx.baseLatency, output = ctx.outputLatency;
        await ctx.close();
        return { start, base, output, rec };
      `);
      measures.push(
        `latence de démarrage (play → premier bloc rendu, temps réel) : ${r.start.map((ms) => ms.toFixed(0)).join(", ")} ms ; plus baseLatency ${(r.base * 1000).toFixed(1)} ms et outputLatency ${(r.output * 1000).toFixed(1)} ms jusqu'à l'oreille`,
      );
      if (r.rec !== null) measures.push(r.rec);
      expect(Math.max(...r.start)).toBeLessThan(250);
    });
  },
);
