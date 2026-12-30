/**
 * Ce que COÛTENT les sources (ADR `0034-media-contrat.md`, D26), dans un vrai
 * Chrome : les pièces communes (cycle de vie, registre, tranche), le relecteur
 * de fragments, le rendu, la mémoire après des centaines d'ouvertures, et
 * plusieurs HLS à la fois. Chaque coût est jugé contre une borne LARGE (un
 * ordre de grandeur, pas une machine) ou par comparaison ; les chiffres sont
 * affichés.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  findChrome,
  launchChrome,
  type IHeadlessChrome,
} from "./headlessChrome";
import { LIFE, RUN_MS } from "./patience";
import {
  bundleIife,
  ffmpeg,
  hasFfmpeg,
  openBenchPage,
  serve,
  type IBench,
} from "./playerBench";
import { benchSources } from "./sourceBench";

const lookup = findChrome();
const from = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));
const say = (what: string, value: unknown): void => {
  console.info(`[sources] ${what} : ${JSON.stringify(value)}`);
};
const lavfi = (more: string, out: string): string[] =>
  `-f lavfi -i testsrc2=size=1280x720:rate=25 -f lavfi -i sine=f=440:sample_rate=48000 -t 60 -c:v libx264 -preset ultrafast -b:v 6M -maxrate 6M -bufsize 6M -g 25 -pix_fmt yuv420p -c:a aac -b:a 128k ${more} ${out}`.split(
    " ",
  );

describe.skipIf(lookup.path === null || !hasFfmpeg())(
  "ce que coûtent les sources",
  () => {
    let chrome: IHeadlessChrome | null = null;
    let home: IBench | null = null;
    let dir = "";
    const page = <T>(body: string): Promise<T> => {
      if (chrome === null) throw new Error("Chrome n'est pas lancé");
      return chrome.evaluate<T>(`(async () => { ${body} })()`, RUN_MS);
    };
    const cdp = async (method: string): Promise<Record<string, unknown>> => {
      if (chrome === null) throw new Error("Chrome n'est pas lancé");
      return chrome.cdp(method, {}, "page");
    };
    /** Le temps que le fil principal a travaillé (s), et ce qui est encore tenu. */
    const metrics = async (): Promise<Record<string, number>> => {
      const { metrics: list } = await cdp("Performance.getMetrics");
      return Object.fromEntries(
        (list as { name: string; value: number }[]).map((m) => [
          m.name,
          m.value,
        ]),
      );
    };
    const held = async (): Promise<{
      heap: number;
      listeners: number;
      nodes: number;
    }> => {
      for (let i = 0; i < 3; i++) await cdp("HeapProfiler.collectGarbage");
      const m = await metrics();
      return {
        heap: m["JSHeapUsedSize"] ?? 0,
        listeners: m["JSEventListeners"] ?? 0,
        nodes: m["Nodes"] ?? 0,
      };
    };

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), "nodefony-sources-cost-"));
      ffmpeg(
        lavfi(
          "-f hls -hls_time 4 -hls_playlist_type vod -hls_segment_filename hd-%d.ts",
          "hd.m3u8",
        ),
        dir,
      );
      ffmpeg(
        lavfi(
          "-movflags frag_keyframe+empty_moov+default_base_moof",
          "muxed.mp4",
        ),
        dir,
      );
      chrome = await launchChrome(lookup.path ?? "", [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
      ]);
      home = await serve(dir);
      await openBenchPage(chrome, home.origin);
      await chrome.evaluate(
        await bundleIife(from("../src/web/index.ts"), "Media"),
      );
      await chrome.evaluate(
        await bundleIife(
          from("../src/web/sources/index.ts"),
          "Sources",
        ),
      );
      await chrome.evaluate(
        await bundleIife(from("../src/format/mp4/live.ts"), "Mp4Live"),
      );
      await chrome.evaluate(
        benchSources(
          home.origin,
          `{
      noise: Sources.noiseDriver(),
      mic: Sources.micDriver(),
      hls: Sources.hlsDriver({ sound: "element", player: { retries: 0 } }),
      decoded: Sources.hlsDriver({ sound: "decode", player: { retries: 0 } }),
    }`,
        ),
      );
      await cdp("Performance.enable");
      await cdp("HeapProfiler.enable");
    }, LIFE.timeout);
    afterAll(async () => {
      await chrome?.close();
      await home?.close();
      if (dir !== "") rmSync(dir, { recursive: true, force: true });
    }, LIFE.timeout);

    it(
      "les pièces communes : cycle de vie, registre, à vide et à 64 sources",
      LIFE,
      async () => {
        const us = await page<Record<string, number>>(`
      /** La médiane de 15 passes de \`n\` tours, en µs par tour. */
      const time = async (n, act) => {
        const all = [];
        for (let p = 0; p < 15; p++) {
          const t = performance.now();
          for (let i = 0; i < n; i++) { const r = act(i); if (r instanceof Promise) await r; }
          all.push(((performance.now() - t) * 1000) / n);
        }
        return Number(all.sort((a, b) => a - b)[7].toFixed(3));
      };
      const out = {};
      out.life = await time(5000, () => Sources.sourceLife(() => undefined));
      const life = Sources.sourceLife(() => undefined);
      let told = 0;
      for (let i = 0; i < 20; i++) life.onChange(() => { told++; });
      out.tell20 = await time(20000, () => life.tell("label"));
      const driver = { label: "t", keyOf: (a) => a.key ?? null, room: () => null, offers: null, prepare: async () => {},
        open: async (a, host) => { const l = Sources.sourceLife(() => undefined);
          return { id: host.id, type: host.type, kind: "music", label: "t", sound: null, image: null, transport: null,
            get state() { return l.state; }, onChange: l.onChange, close: l.close }; } };
      const reg = Sources.createSources({ context: bench.ctx, element: () => null, input: () => null }, { t: driver });
      reg.onChange(() => undefined);
      const cycle = async () => { const s = await reg.types.t.open({}); await s.close(); };
      out.open0 = await time(500, cycle);
      const many = [];
      for (let i = 0; i < 64; i++) many.push(await reg.types.t.open({ key: String(i) }));
      out.open64 = await time(500, cycle);
      out.holder64 = await time(20000, (i) => reg.types.t.holder({ key: String(i & 63) }));
      await reg.close();
      return out;`);
        say("pièces communes (µs)", us);
        const { tell20 = NaN, open0 = NaN, open64 = NaN } = us;
        expect(tell20).toBeLessThan(1);
        expect(open64).toBeLessThan(50);
        // Le registre se parcourt ; il ne se recopie pas : 64 sources de plus
        // ne multiplient pas le prix d'une ouverture (µs, d'où le plancher).
        expect(open64).toBeLessThan(Math.max(3 * open0, 15));
      },
    );

    it(
      "la tranche : le fil principal pendant un changement de source, à 1 puis 24 tranches",
      LIFE,
      async () => {
        const out = await page<Record<string, number>>(`
      const { noise } = bench.sources.types;
      const a = await noise.open({}), b = await noise.open({});
      const strips = [Sources.openStrip(bench.desk, "p0", { source: a })];
      await bench.wait(300);
      const cost = async () => {
        const all = [];
        for (let i = 0; i < 21; i++) {
          const t = performance.now();
          const done = strips[0].setInput({ source: i % 2 ? a : b });
          await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
          all.push(performance.now() - t);
          await done;
        }
        return Number(all.sort((x, y) => x - y)[10].toFixed(3));
      };
      const one = await cost();
      for (let i = 1; i < 24; i++) strips.push(Sources.openStrip(bench.desk, "p" + i, { source: a }));
      await bench.wait(400);
      const many = await cost();
      await Promise.all(strips.map((s) => s.close()));
      await a.close(); await b.close();
      return { one, many };`);
        say("changer de source, fil principal (ms)", out);
        const { one = NaN, many = NaN } = out;
        expect(many).toBeLessThan(1.5);
        // Les autres tranches ne pèsent pas sur ce changement.
        expect(many).toBeLessThan(Math.max(3 * one, 0.6));
      },
    );

    it(
      "le relecteur de fragments : son coût, et ce qu'il retient d'un flux mêlé",
      LIFE,
      async () => {
        const out = await page<{
          perS: number;
          audioKo: number;
          heldKo: number;
          seekUs: number;
          mediaS: number;
        }>(`
      const bytes = new Uint8Array(await (await fetch("/muxed.mp4")).arrayBuffer());
      const view = new DataView(bytes.buffer);
      const boxes = [];
      for (let at = 0; at + 8 <= bytes.length; ) {
        const size = view.getUint32(at); const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
        boxes.push({ type, at, end: at + size }); at += size;
      }
      const moov = boxes.find((x) => x.type === "moov");
      const frags = [];
      boxes.forEach((x, i) => { if (x.type === "moof") frags.push(bytes.subarray(x.at, boxes[i + 1].end)); });
      const d = new Mp4Live.LiveMp4Demuxer({ retainS: 1e9, keep: (t) => t.kind === "audio" });
      const t0 = performance.now();
      await d.append(bytes.subarray(0, moov.end));
      for (const f of frags) await d.append(f);
      const ms = performance.now() - t0;
      const mediaS = d.span[1];
      const t1 = performance.now();
      for (let i = 0; i < 200; i++) await d.seek((i * 7) % mediaS);
      const seekUs = ((performance.now() - t1) * 1000) / 200;
      await d.seek(0);
      const buffers = new Set(); let audio = 0;
      const it = d.samples();
      for (let i = 0; i < Math.floor(mediaS * 46); i++) { const { value } = await it.next(); audio += value.data.byteLength; buffers.add(value.data.buffer); }
      let kept = 0; for (const b of buffers) kept += b.byteLength;
      await d.close();
      return { perS: ms / mediaS, audioKo: Math.round(audio / 1024), heldKo: Math.round(kept / 1024), seekUs, mediaS };`);
        say(
          "fragments mêlés 6 Mbit/s : ms par s de média, Ko de son, Ko retenus",
          out,
        );
        expect(out.perS).toBeLessThan(5);
        expect(out.heldKo).toBeLessThan(out.audioKo * 2);
      },
    );

    it(
      "le rendu : une source derrière une tranche ne coûte que ses portes",
      LIFE,
      async () => {
        const out = await page<{ direct: number; strips: number }>(`
      const render = async (viaStrip) => {
        const ctx = new OfflineAudioContext(2, 48000 * 20, 48000);
        const desk = Media.createConsole(Media.createAudioGraph(ctx));
        for (let i = 0; i < 16; i++) {
          const osc = ctx.createOscillator(); osc.frequency.value = 200 + i * 40; osc.start();
          if (!viaStrip) { desk.addChannel("c" + i, { node: osc, kind: "music", label: "x", layout: "stereo" }).fader(-20); continue; }
          const l = Sources.sourceLife(() => undefined);
          const source = { id: "s" + i, type: "t", kind: "music", label: "x", image: null, transport: null,
            sound: [{ id: "m", label: "x", lang: null, layout: "stereo", node: osc }],
            get state() { return l.state; }, onChange: l.onChange, close: l.close };
          Sources.openStrip(desk, "c" + i, { source }).channel.fader(-20);
        }
        const t = performance.now(); await ctx.startRendering(); return performance.now() - t;
      };
      await render(false); await render(true);
      const direct = [], strips = [];
      for (let i = 0; i < 5; i++) { direct.push(await render(false)); strips.push(await render(true)); }
      const mid = (a) => a.sort((x, y) => x - y)[2];
      return { direct: mid(direct), strips: mid(strips) };`);
        say("16 tranches, 20 s de son (ms)", {
          ...out,
          ratio: out.strips / out.direct,
        });
        expect(out.strips).toBeLessThan(out.direct * 1.25);
      },
    );

    it(
      "rien ne reste : 150 ouvertures de micro et de bruit, 25 de HLS",
      LIFE,
      async () => {
        const lap = (type: string, ask: string, n: number): Promise<number> =>
          page(`
      const strip = Sources.openStrip(bench.desk, "leak", { expects: { kind: "music", layout: "stereo" } });
      for (let i = 0; i < ${String(n)}; i++) {
        const s = await bench.sources.types.${type}.open(${ask});
        const done = strip.setInput({ source: s });
        if (i % 2) await done;
        await s.close();
      }
      await strip.close();
      return bench.sources.list.length;`);
        const left: {
          type: string;
          ko: number;
          écouteurs: number;
          nœuds: number;
        }[] = [];
        const HD = '{ url: "/hd.m3u8", label: "hd" }';
        for (const [type, ask, n] of [
          ["noise", "{}", 150],
          ["mic", "{}", 150],
          ["hls", HD, 25],
          ["decoded", HD, 25],
        ] as const) {
          // Un premier tour pour rien : le code compilé, les caches de Chrome.
          await lap(type, ask, n);
          const before = await held();
          expect(await lap(type, ask, n)).toBe(0);
          const after = await held();
          const per = {
            ko: Math.round(((after.heap - before.heap) / 1024 / n) * 10) / 10,
            écouteurs: (after.listeners - before.listeners) / n,
            nœuds: (after.nodes - before.nodes) / n,
          };
          say(`reste par ${type}`, per);
          left.push({ type, ...per });
        }
        for (const l of left) {
          expect(l.ko, l.type).toBeLessThan(4);
          expect(l.écouteurs, l.type).toBeLessThan(0.2);
          expect(l.nœuds, l.type).toBeLessThan(0.2);
        }
      },
    );

    it(
      "plusieurs HLS 720p à la fois : le fil principal, les images perdues",
      LIFE,
      async () => {
        const shares = new Map<string, number>();
        for (const type of ["hls", "decoded"])
          for (const n of [1, 4, 8]) {
            await page(`
        globalThis.many = await Promise.all(Array.from({ length: ${String(n)} }, (_, i) =>
          bench.sources.types.${type}.open({ url: "/hd.m3u8?n=" + i, label: "n" + i })));
        globalThis.ms = many.map((s, i) => Sources.openStrip(bench.desk, "m" + i, { source: s }));
        await bench.wait(4000);`);
            const a = await metrics();
            const seen = await page<{
              lost: number;
              shown: number;
              phases: string[];
            }>(`
        const q = () => many.map((s) => s.image.screen.element.getVideoPlaybackQuality());
        const was = q(); await bench.wait(8000); const now = q();
        const sum = (k) => now.reduce((t, x, i) => t + x[k] - was[i][k], 0);
        return { lost: sum("droppedVideoFrames"), shown: sum("totalVideoFrames"), phases: [...new Set(many.map((s) => s.state.phase))] };`);
            const b = await metrics();
            const share =
              ((b["TaskDuration"] ?? 0) - (a["TaskDuration"] ?? 0)) /
              ((b["Timestamp"] ?? 1) - (a["Timestamp"] ?? 0));
            say(`${type} × ${String(n)}`, {
              filPrincipal: `${(share * 100).toFixed(1)} %`,
              ...seen,
            });
            await page(
              "await Promise.all(ms.map((s) => s.close())); await Promise.all(many.map((s) => s.close()));",
            );
            expect(seen.phases).toEqual(["ready"]);
            // Chrome compte « perdues » les images d'un élément muet que rien n'affiche.
            if (type === "hls")
              expect(seen.lost).toBeLessThan(seen.shown * 0.02);
            // ≈ 3 × le mesuré (Mac, 2026-12-22 : 6 % et 12 % à 8 flux).
            expect(share).toBeLessThan(0.03 + 0.04 * n);
            shares.set(`${type}${String(n)}`, share);
          }
        // Décoder soi-même coûte, mais reste du même ordre.
        expect(shares.get("decoded8")).toBeLessThan(
          3 * (shares.get("hls8") ?? NaN),
        );
      },
    );

    it(
      "une rafale : 40 demandes sans attendre, la dernière gagne et tout se rend",
      LIFE,
      async () => {
        const out = await page<{
          how: Record<string, number>;
          label: string;
          phase: string;
          left: number;
        }>(`
      const { openHls } = await Sources.hlsParts({ player: { retries: 0 } });
      const h = await openHls({ url: "/hd.m3u8", label: "0" }, { id: "r", type: "t", context: bench.ctx, signal: new AbortController().signal,
        element: (e) => bench.ctx.createMediaElementSource(e), input: () => null, rekey: () => () => undefined });
      const all = [];
      for (let i = 1; i <= 40; i++) {
        all.push(h.load({ url: (i % 5 ? "/hd.m3u8?r=" : "/absente.m3u8?r=") + i, label: String(i) }, String(i)).catch((e) => e.reason));
        if (i % 3 === 0) void h.source.tune({ variant: "auto" });
        if (i % 7 === 0) await bench.wait(i * 4);
      }
      all.push(h.load({ url: "/hd.m3u8?fin", label: "fin" }, "fin"));
      const how = {};
      for (const r of await Promise.all(all)) how[r] = (how[r] ?? 0) + 1;
      const { label, state: { phase } } = h.source;
      await Promise.all([h.source.close(), h.source.close(), h.load({ url: "/hd.m3u8", label: "tard" }, null)]);
      return { how, label, phase, left: bench.sources.list.length };`);
        say("rafale", out);
        expect([out.label, out.phase, out.left]).toEqual(["fin", "ready", 0]);
      },
    );
  },
);
