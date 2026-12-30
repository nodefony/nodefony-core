/**
 * Un flux HLS comme source, dans un vrai Chrome (ADR `0034-media-contrat.md`, D26,
 * étape 6), sur des listes faites par ffmpeg et servies ici : deux langues,
 * deux variantes, une adresse absente. Rien ne sort de la machine.
 *
 * Sans Chrome ou sans ffmpeg : sauté, en le disant.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CHROME_REQUIRED_ENV,
  findChrome,
  launchChrome,
  type IHeadlessChrome,
} from "./headlessChrome";
import { LIFE } from "./patience";
import {
  bundleIife,
  ffmpeg,
  generate,
  hasFfmpeg,
  openBenchPage,
  serve,
  type IBench,
} from "./playerBench";
import { benchSources, type IHeard } from "./sourceBench";

const entry = (path: string): string =>
  fileURLToPath(new URL(`../src/${path}`, import.meta.url));
const lookup = findChrome();
const why = lookup.path === null ? lookup.reason : "ffmpeg introuvable";
const runnable = lookup.path !== null && hasFfmpeg();
if (!runnable && !lookup.required)
  console.warn(
    `\n⚠  HLS au banc Chrome : SAUTÉ, rien n'est vérifié — ${why}.\n`,
  );
if (!runnable && lookup.required)
  describe("HLS au banc Chrome", () => {
    it(`Chrome et ffmpeg sont exigés (${CHROME_REQUIRED_ENV}=1)`, () => {
      expect.fail(why);
    });
  });

const PLAYER = "{ retries: 0, firstFrameMs: 15000 }";
const DRIVERS = `{
  hls: Sources.hlsDriver({ sound: "element", player: ${PLAYER} }),
  decoded: Sources.hlsDriver({ sound: "decode", player: ${PLAYER} }),
  noise: Sources.noiseDriver(),
}`;

describe.skipIf(!runnable)("HLS au banc Chrome", () => {
  let chrome: IHeadlessChrome | null = null;
  let home: IBench | null = null;
  let dir = "";
  const page = <T>(expression: string): Promise<T> => {
    if (chrome === null) throw new Error("Chrome n'est pas lancé");
    return chrome.evaluate<T>(`(async () => { ${expression} })()`);
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "nodefony-source-hls-"));
    generate(dir, null);
    // La même image annoncée deux fois : deux variantes à choisir.
    const master = readFileSync(join(dir, "vod/master.m3u8"), "utf8");
    const uri = /#EXT-X-STREAM-INF[^\n]*\n([^\n]+)/u.exec(master)?.[1] ?? "";
    const group = /AUDIO="([^"]+)"/u.exec(master)?.[1] ?? "";
    const head = master.split(/#EXT-X-STREAM-INF/u)[0] ?? "";
    const line = (bandwidth: number, size: string, fps: number): string =>
      `#EXT-X-STREAM-INF:BANDWIDTH=${String(bandwidth)},AVERAGE-BANDWIDTH=${String(bandwidth / 2)},RESOLUTION=${size},FRAME-RATE=${fps.toFixed(3)},CODECS="avc1.42c01e,mp4a.40.2",AUDIO="${group}"\n${uri}?b=${String(bandwidth)}\n`;
    writeFileSync(
      join(dir, "vod/two.m3u8"),
      head + line(400_000, "360x288", 24) + line(3_000_000, "720x576", 25),
    );
    // Sans rendu son à choisir, et assez longues pour user un décodeur.
    for (const hz of [440, 880])
      ffmpeg(
        `-f lavfi -i testsrc2=size=160x90:rate=25 -f lavfi -i sine=f=${String(hz)}:sample_rate=48000 -t 56 -c:v libx264 -preset ultrafast -g 50 -pix_fmt yuv420p -c:a aac -b:a 64k -f hls -hls_time 4 -hls_playlist_type vod -hls_segment_filename vod/long${String(hz)}-%d.ts vod/long${String(hz)}.m3u8`.split(
          " ",
        ),
        dir,
      );
    chrome = await launchChrome(lookup.path ?? "", []);
    home = await serve(dir);
    await openBenchPage(chrome, home.origin);
    await chrome.evaluate(await bundleIife(entry("web/index.ts"), "Media"));
    await chrome.evaluate(
      await bundleIife(entry("web/sources/index.ts"), "Sources"),
    );
    await chrome.evaluate(benchSources(home.origin, DRIVERS));
  }, LIFE.timeout);
  afterAll(async () => {
    await chrome?.close();
    await home?.close();
    if (dir !== "") rmSync(dir, { recursive: true, force: true });
  }, LIFE.timeout);

  it("s'ouvre : image, son, et ce que dit la norme", LIFE, async () => {
    const out = await page<{
      heard: IHeard;
      size: number[];
      variants: { bandwidth: number; resolution: { width: number } }[];
      audio: { name: string; language: string; isDefault: boolean }[];
      type: string | null;
      end: boolean;
      phase: string;
    }>(`
      const s = await bench.sources.types.hls.open({ url: "/vod/two.m3u8", label: "deux" });
      globalThis.s = s;
      globalThis.strip = Sources.openStrip(bench.desk, "s", { source: s });
      const heard = await bench.listen(() => bench.wait(1500));
      return { heard, size: [s.image.width, s.image.height], variants: s.variants, audio: s.audioRenditions,
        type: s.playlistType, end: s.endList, phase: s.state.phase };`);
    expect(out.size).toEqual([640, 360]);
    expect(out.heard.peak).toBeGreaterThan(0.01);
    expect(out.variants).toEqual([
      expect.objectContaining({
        bandwidth: 400_000,
        averageBandwidth: 200_000,
        codecs: "avc1.42c01e,mp4a.40.2",
        resolution: { width: 360, height: 288 },
        frameRate: 24,
      }),
      expect.objectContaining({ bandwidth: 3_000_000 }),
    ]);
    expect(out.audio.map((a) => [a.language, a.isDefault])).toEqual([
      ["fr", true],
      ["en", false],
    ]);
    expect([out.type, out.end, out.phase]).toEqual(["VOD", true, "ready"]);
  });

  it(
    "une variante et une langue se choisissent sans quitter l'antenne",
    LIFE,
    async () => {
      const seen = home?.log.length ?? 0;
      const out = await page<{
        done: string[];
        played: number[];
        phases: string[];
        settings: { variant: { bandwidth: number }; audio: { name: string } };
        wrong: string;
        heard: IHeard;
      }>(`
      const phases = [];
      const off = s.onChange((f) => { if (f === "state") phases.push(s.state.phase); });
      const done = [await s.tune({ variant: s.variants[1] })];
      const played = [];
      const reach = async (fps) => {
        const until = Date.now() + 8000;
        while (s.image.frameRate !== fps && Date.now() < until) await bench.wait(20);
        played.push(s.image.frameRate);
      };
      await reach(25);
      done.push(await s.tune({ variant: s.variants[0] }));
      await reach(24);
      const { groupId, name } = s.audioRenditions[1];
      done.push(await s.tune({ audio: { groupId, name } }));
      const wrong = await bench.fault(s.tune({ variant: { ...s.variants[0], bandwidth: 7 } }));
      await bench.wait(2500);
      const heard = await bench.listen(() => bench.wait(300));
      off();
      return { done, played, phases, settings: s.settings, wrong, heard };`);
      expect(out.done).toEqual(["applied", "applied", "applied"]);
      // La variante JOUÉE, dite par son attribut.
      expect(out.played).toEqual([25, 24]);
      expect(out.phases).not.toContain("lost");
      expect(out.settings.variant.bandwidth).toBe(400_000);
      expect(out.wrong).toBe("missing");
      expect(out.heard.peak).toBeGreaterThan(0.01);
      const asked = home?.log.slice(seen) ?? [];
      expect(asked.some((u) => u.startsWith("/vod/en/"))).toBe(true);
    },
  );

  it(
    "une autre liste dans la même source : même nœud, langue gardée ; refusée, l'ancienne revient",
    LIFE,
    async () => {
      const out = await page<{
        applied: string;
        same: boolean;
        label: string;
        audio: boolean;
        variant: string;
        wrong: string;
        back: string;
        phase: string;
        race: string[];
        last: string;
        added: string[];
        heard: IHeard;
      }>(`
      const { openHls, extendSource } = await Sources.hlsParts({ player: ${PLAYER} });
      let channel = 1;
      const h = await openHls({ url: "/vod/two.m3u8", label: "un" }, {
        id: "t", type: "tv", context: bench.ctx, signal: new AbortController().signal,
        element: (e) => bench.ctx.createMediaElementSource(e), input: () => { throw new Error("non"); },
        rekey: () => () => undefined,
      });
      const tv = extendSource(h.source, { get channel() { return channel; } });
      globalThis.tv = tv;
      globalThis.h = h;
      await strip.setInput({ source: tv });
      const { node } = tv.sound[0], { element } = tv.image.screen;
      const { groupId, name } = tv.audioRenditions[1];
      await tv.tune({ audio: { groupId, name }, variant: tv.variants[0] });
      const applied = await h.load({ url: "/vod/master.m3u8", label: "deux" }, "2", () => { channel = 2; });
      await bench.wait(1200);
      const same = tv.sound[0].node === node && tv.image.screen.element === element;
      const label = tv.label + tv.channel;
      const audio = tv.settings.audio.name === name, variant = tv.settings.variant;
      const wrong = await bench.fault(h.load({ url: "/vod/absente.m3u8", label: "non" }, "3", () => { channel = 3; }));
      const back = tv.label + tv.channel;
      const until = Date.now() + 15000;
      while (tv.state.phase !== "ready" && Date.now() < until) await bench.wait(20);
      const phase = tv.state.phase;
      const race = await Promise.all([
        h.load({ url: "/vod/two.m3u8", label: "A" }, "a"),
        h.load({ url: "/vod/absente.m3u8", label: "B" }, "b").catch((e) => e.reason),
        h.load({ url: "/vod/master.m3u8", label: "C" }, "c"),
      ]);
      const last = tv.label;
      const heard = await bench.listen(() => bench.wait(800));
      return { applied, same, label, audio, variant, wrong, back, phase, race, last, heard,
        added: Object.keys(tv).filter((k) => k === "channel" || k === "state") };`);
      expect([out.applied, out.same, out.label]).toEqual([
        "applied",
        true,
        "deux2",
      ]);
      expect(out.audio).toBe(true);
      // Gardée pour de vrai : le dernier chargement a demandé l'anglais.
      expect(home?.log.slice(-12).some((u) => u.startsWith("/vod/en/"))).toBe(
        true,
      );
      expect(out.variant).toBe("auto");
      expect([out.wrong, out.back, out.phase]).toEqual([
        "network",
        "deux2",
        "ready",
      ]);
      expect(out.race).toEqual(["superseded", "superseded", "applied"]);
      expect(out.last).toBe("C");
      expect(out.added.toSorted()).toEqual(["channel", "state"]);
      expect(out.heard.peak).toBeGreaterThan(0.01);
    },
  );

  it("changer de liste ne claque pas", LIFE, async () => {
    const out = await page<{ calm: IHeard; swap: IHeard }>(`
      const calm = await bench.listen(() => bench.wait(1000));
      const swap = await bench.listen(async () => {
        for (const n of ["two", "master", "two"]) {
          await h.load({ url: "/vod/" + n + ".m3u8", label: n }, n);
          await bench.wait(500);
        }
      });
      await strip.setInput({ source: s });
      await tv.close();
      return { calm, swap };`);
    expect(out.swap.step).toBeLessThan(out.calm.step * 1.5);
    // Et le son revient à son niveau.
    expect(out.swap.peak).toBeGreaterThan(out.calm.peak * 0.7);
  });

  it(
    "refusée, l'ancienne liste revient avec sa variante ; sans rendu à choisir, le réglage le dit",
    LIFE,
    async () => {
      const out = await page<{
        held: boolean;
        fps: number | null;
        audio: unknown;
        free: string;
        wrong: string;
      }>(`
      const { openHls } = await Sources.hlsParts({ player: ${PLAYER} });
      const h = await openHls({ url: "/vod/two.m3u8", label: "un" }, {
        id: "v", type: "tv", context: bench.ctx, signal: new AbortController().signal,
        element: (e) => bench.ctx.createMediaElementSource(e), input: () => { throw new Error("non"); },
        rekey: () => () => undefined,
      });
      const v = h.source;
      const { groupId, name } = v.audioRenditions[1];
      await v.tune({ variant: v.variants[0], audio: { groupId, name } });
      await bench.fault(h.load({ url: "/vod/absente.m3u8", label: "non" }, "x"));
      const held = v.settings.variant === v.variants[0] && v.settings.audio?.name === name;
      const until = Date.now() + 15000;
      while ((v.state.phase !== "ready" || v.image.frameRate === null) && Date.now() < until) await bench.wait(20);
      await bench.wait(500);
      const fps = v.image.frameRate;
      await h.load({ url: "/vod/long440.m3u8", label: "long" }, "y");
      const audio = v.settings.audio;
      const free = await v.tune({ variant: "auto" });
      const wrong = await bench.fault(v.tune({ audio: { groupId, name } }));
      await v.close();
      return { held, fps, audio, free, wrong };`);
      expect(out).toEqual({
        held: true,
        fps: 24,
        audio: null,
        free: "applied",
        wrong: "missing",
      });
    },
  );

  it(
    "un direct : mis en pause par le système, il repart ; deux fois de suite, il est perdu puis repris",
    LIFE,
    async () => {
      home?.restartLive();
      const out = await page<{
        end: boolean;
        once: string;
        twice: unknown;
        back: string;
        heard: IHeard;
        phases: string[];
      }>(`
      const d = await bench.sources.types.hls.open({ url: "/live/master.m3u8", label: "direct" });
      await strip.setInput({ source: d });
      const phases = [];
      d.onChange((f) => { if (f === "state") phases.push(d.state.phase); });
      const { element } = d.image.screen;
      const ready = async () => {
        const until = Date.now() + 25000;
        while ((d.state.phase !== "ready" || element.paused) && Date.now() < until) await bench.wait(20);
        return d.state.phase;
      };
      const end = d.endList;
      element.pause();
      await bench.wait(300);
      const once = await ready();
      element.pause();
      await bench.wait(300);
      const twice = d.state;
      const back = await ready();
      await bench.wait(300);
      const heard = await bench.listen(() => bench.wait(500));
      await strip.setInput({ source: s });
      await d.close();
      return { end, once, twice, back, heard, phases };`);
      expect([out.end, out.once, out.back]).toEqual([false, "ready", "ready"]);
      expect(out.twice).toEqual({ phase: "lost", loss: "gone" });
      expect(out.heard.peak).toBeGreaterThan(0.01);
    },
  );

  it(
    "le son décodé par la lib (le chemin de Safari) s'entend, et encore après un changement de liste",
    LIFE,
    async () => {
      const out = await page<{
        first: IHeard[];
        next: IHeard[];
        label: string;
      }>(`
      const { openHls } = await Sources.hlsParts({ sound: "decode", player: ${PLAYER} });
      const h = await openHls({ url: "/vod/long440.m3u8", label: "un" }, {
        id: "d", type: "decoded", context: bench.ctx, signal: new AbortController().signal,
        element: () => { throw new Error("l'élément ne sonne pas"); }, input: () => { throw new Error("non"); },
        rekey: () => () => undefined,
      });
      const d = h.source;
      const hear = async () => {
        const all = [];
        for (let i = 0; i < 12; i++) all.push(await bench.listen(() => bench.wait(500), 0));
        return all;
      };
      await strip.setInput({ source: d });
      await bench.wait(1500);
      // Loin dans la liste : ce que le décodeur garde est daté d'après la suivante.
      d.image.screen.element.currentTime = 44;
      await bench.wait(2500);
      const first = await hear();
      await h.load({ url: "/vod/long880.m3u8", label: "deux" }, "2");
      await bench.wait(1500);
      const next = await hear();
      await strip.setInput({ source: s });
      await d.close();
      return { first, next, label: d.label };`);
      expect(out.label).toBe("deux");
      // Un sinus continu, 6 s : au plus un recalage sur l'image (un fondu), aucun silence.
      const whole = (all: IHeard[]): IHeard[] =>
        all.filter(({ low, peak }) => low > 0.01 && low > peak * 0.5);
      expect(whole(out.first).length).toBeGreaterThanOrEqual(11);
      expect(whole(out.next).length).toBeGreaterThanOrEqual(11);
      // 880 Hz : la pente double, c'est bien le son neuf.
      expect(whole(out.next).at(-1)?.step).toBeGreaterThan(
        (whole(out.first).at(-1)?.step ?? 1) * 1.6,
      );
    },
  );

  it(
    "onglet caché : jamais dite prête sans jouer, et tout repart au retour",
    LIFE,
    async () => {
      const show = async (windowState: "minimized" | "normal") => {
        if (chrome === null) throw new Error("Chrome absent");
        const { windowId } = (await chrome.cdp(
          "Browser.getWindowForTarget",
        )) as { windowId: number };
        await chrome.cdp("Browser.setWindowBounds", {
          windowId,
          bounds: { windowState },
        });
      };
      for (const type of ["element", "decode"]) {
        await show("minimized");
        const away = await page<{ hidden: boolean; lies: boolean }>(`
      await bench.wait(300);
      globalThis.said = null;
      globalThis.opening = Sources.hlsParts({ sound: "${type}", player: ${PLAYER} }).then(({ openHls }) => openHls({ url: "/vod/long440.m3u8?${type}", label: "caché" }, {
        id: "h", type: "tv", context: bench.ctx, signal: new AbortController().signal,
        element: (e) => bench.ctx.createMediaElementSource(e), input: () => { throw new Error("non"); },
        rekey: () => () => undefined,
      })).then(({ source, load }) => { globalThis.h = source; globalThis.go = load; said = "ouverte"; });
      await bench.wait(4000);
      const v = globalThis.h?.image.screen.element;
      return { hidden: document.hidden, lies: said === "ouverte" && h.state.phase === "ready" && (v.paused || v.currentTime === 0) };`);
        expect(away, type).toEqual({ hidden: true, lies: false });
        await show("normal");
        const back = await page<{ phase: string; heard: IHeard }>(`
      await opening;
      globalThis.hs = Sources.openStrip(bench.desk, "h", { source: h });
      await bench.wait(2500);
      return { phase: h.state.phase, heard: await bench.listen(() => bench.wait(600)) };`);
        expect(back.phase, type).toBe("ready");
        expect(back.heard.peak, type).toBeGreaterThan(0.01);
        // Changer de liste caché : pas « fait » en silence.
        await show("minimized");
        const lies = await page<boolean>(`
      await bench.wait(300);
      globalThis.did = null;
      globalThis.going = go({ url: "/vod/long880.m3u8?${type}", label: "autre" }, "2").then((r) => { did = r; });
      await bench.wait(4000);
      const v = h.image.screen.element;
      return did === "applied" && (v.paused || v.currentTime === 0);`);
        expect(lies, type).toBe(false);
        await show("normal");
        const again = await page<{ did: string; heard: IHeard }>(`
      await going;
      await bench.wait(2500);
      const heard = await bench.listen(() => bench.wait(600));
      await hs.close(); await h.close(); globalThis.h = undefined;
      return { did, heard };`);
        expect(again.did, type).toBe("applied");
        expect(again.heard.peak, type).toBeGreaterThan(0.01);
      }
    },
  );

  it("refus dits ; fermée, plus aucune demande ne part", LIFE, async () => {
    const out = await page<{ wrong: string; aborted: string; left: number }>(`
      const { hls } = bench.sources.types;
      const wrong = await bench.fault(hls.open({ url: "/vod/absente.m3u8", label: "non" }));
      const stop = new AbortController();
      const late = hls.open({ url: "/vod/master.m3u8", label: "tard" }, stop.signal);
      stop.abort();
      const aborted = await bench.fault(late);
      await strip.close();
      await bench.sources.close();
      return { wrong, aborted, left: bench.sources.list.length };`);
    expect(out).toEqual({ wrong: "network", aborted: "aborted", left: 0 });
    const before = home?.log.length;
    await new Promise((r) => {
      setTimeout(r, 1500);
    });
    expect(home?.log.length).toBe(before);
  });
});
