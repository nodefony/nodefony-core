/**
 * Les sources de la console dans un vrai Chrome (ADR `0034-media-contrat.md`,
 * D26) : un flux de son par adresse et la tranche qui en change, sur de
 * fausses stations servies ici (un WAV sans fin, au rythme du direct).
 *
 * Juge : les échantillons à la sortie de la console. Un clic est un écart
 * entre voisins plus grand que la pente du signal ; un trou, 10 ms sans
 * niveau. Rien ne sort de la machine.
 *
 * Sans Chrome : sauté, en le disant.
 */
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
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
import { FFMPEG } from "./fixtures/ffprobe";
import { LIFE } from "./patience";
import { bundleIife, openBenchPage, serve, type IBench } from "./playerBench";
import { benchSources, SR, type IHeard } from "./sourceBench";

const entry = (path: string): string =>
  fileURLToPath(new URL(`../src/${path}`, import.meta.url));
const lookup = findChrome();
const runnable = lookup.path !== null;
if (!runnable && !lookup.required)
  console.warn(
    `\n⚠  sources au banc Chrome : tests SAUTÉS, rien n'est vérifié — ${lookup.reason}.\n`,
  );
if (!runnable && lookup.required)
  describe("sources au banc Chrome", () => {
    it(`Chrome est exigé (${CHROME_REQUIRED_ENV}=1)`, () => {
      expect.fail(lookup.reason);
    });
  });

const MP4 = fileURLToPath(new URL("fixtures/mp4", import.meta.url));
/** Les faux appareils de Chrome (un bip par seconde, une mire animée), accordés sans question. */
const FAKE_DEVICES = [
  "--use-fake-device-for-media-stream=device-count=2",
  "--use-fake-ui-for-media-stream",
  // Sur macOS, le service audio enfermé ne peut pas lire le fichier du faux micro.
  "--disable-features=AudioServiceSandbox",
];
/** Le faux micro joue ce sinus sans fin : un creux ou un clic s'y voit. */
const MIC_HZ = 500;
const DRIVERS = `{
  radio: Sources.httpStreamDriver(), decoded: Sources.httpStreamDriver({ sound: "decode" }),
  noise: Sources.noiseDriver(),
  mic: Sources.micDriver(), camera: Sources.cameraDriver(),
  share: Sources.shareDriver(), file: Sources.fileDriver(),
}`;
const AMP = 0.2;
const slope = (hz: number): number => (2 * Math.PI * hz * AMP) / SR;

/** L'en-tête d'un WAV (PCM 16 bits, stéréo) de `bytes` octets de son. */
const wavHead = (bytes: number): Buffer => {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(bytes + 36, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(2, 22);
  head.writeUInt32LE(SR, 24);
  head.writeUInt32LE(SR * 4, 28);
  head.writeUInt16LE(4, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(bytes, 40);
  return head;
};
/** `frames` trames du sinus `hz`, à partir de la trame `from`. */
const sine = (hz: number, from: number, frames: number): Buffer => {
  const pcm = Buffer.alloc(Math.round(frames) * 4);
  for (let i = 0; i < pcm.length; i += 4) {
    const v = Math.round(
      32767 * AMP * Math.sin((2 * Math.PI * hz * (from + i / 4)) / SR),
    );
    pcm.writeInt16LE(v, i);
    pcm.writeInt16LE(v, i + 2);
  }
  return pcm;
};

/** Une station codée, comme les vraies : 60 s de ce sinus, en AAC (ADTS) ou en MP3. */
const coded = new Map<string, Buffer>();
const CODED_S = 60;
const encode = (hz: string, format: string): Buffer => {
  const key = `${hz}.${format}`;
  const made =
    coded.get(key) ??
    execFileSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        // `sine` sort à 1/8 de la pleine échelle, et `-ac 2` retire 3 dB.
        `sine=${hz}:sample_rate=${String(SR)}:duration=${String(CODED_S)},volume=${String(AMP * 8 * Math.SQRT2)}`,
        "-ac",
        "2",
        "-b:a",
        "192k",
        "-f",
        format,
        "-",
      ],
      { maxBuffer: 64 * 1024 * 1024 },
    );
  coded.set(key, made);
  return made;
};
/** Les fausses stations : `/<hz>` joue ce sinus ; `/<hz>?s=2` se coupe après 2 s. */
async function stations(): Promise<{
  origin: string;
  server: Server;
  listeners: () => number;
}> {
  let listeners = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/absente") {
      res.writeHead(404, { "access-control-allow-origin": "*" }).end();
      return;
    }
    const [, name = "", format] =
      /^\/(\d+)(?:\.(adts|mp3))?$/u.exec(url.pathname) ?? [];
    const hz = Number(name);
    const track = format === undefined ? null : encode(name, format);
    const closed = url.searchParams.has("ferme");
    res.writeHead(200, {
      "content-type":
        format === undefined
          ? "audio/wav"
          : format === "mp3"
            ? "audio/mpeg"
            : "audio/aac",
      "cache-control": "no-store",
      ...(closed ? {} : { "access-control-allow-origin": "*" }),
    });
    listeners++;
    // À la plus grande taille : un flux.
    if (track === null) res.write(wavHead(0x7ffffe00));
    let n = 0;
    const send = (seconds: number): void => {
      if (track === null) res.write(sine(hz, n, SR * seconds));
      else {
        const byte = (frames: number): number =>
          Math.round((frames / SR / CODED_S) * track.length);
        res.write(track.subarray(byte(n), byte(n + SR * seconds)));
      }
      n += Math.round(SR * seconds);
    };
    // De l'avance, puis le rythme du direct.
    const limit = Number(url.searchParams.get("s") ?? Infinity);
    send(Math.min(limit, 4));
    const timer = setInterval(() => {
      if (n / SR >= limit) {
        clearInterval(timer);
        res.end();
      } else send(0.1);
    }, 100);
    res.on("close", () => {
      clearInterval(timer);
      listeners--;
    });
  });
  await new Promise<void>((r) => {
    server.listen(0, "127.0.0.1", r);
  });
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${String(port)}`,
    server,
    listeners: () => listeners,
  };
}

describe.skipIf(!runnable)("sources au banc Chrome", () => {
  let chrome: IHeadlessChrome | null = null;
  let home: IBench | null = null;
  let dir = "";
  let radio: Awaited<ReturnType<typeof stations>> | null = null;
  const page = <T>(expression: string): Promise<T> => {
    if (chrome === null) throw new Error("Chrome n'est pas lancé");
    return chrome.evaluate<T>(`(async () => { ${expression} })()`);
  };

  beforeAll(async () => {
    radio = await stations();
    dir = mkdtempSync(join(tmpdir(), "nodefony-sources-"));
    const voice = join(dir, "micro.wav");
    // Des périodes entières : Chrome le rejoue en boucle sans couture.
    writeFileSync(
      voice,
      Buffer.concat([wavHead(SR * 8), sine(MIC_HZ, 0, SR * 2)]),
    );
    chrome = await launchChrome(lookup.path ?? "", [
      ...FAKE_DEVICES,
      `--use-file-for-fake-audio-capture=${voice}`,
    ]);
    home = await serve(MP4);
    await openBenchPage(chrome, home.origin);
    await chrome.evaluate(await bundleIife(entry("web/index.ts"), "Media"));
    await chrome.evaluate(
      await bundleIife(entry("web/sources/index.ts"), "Sources"),
    );
    await chrome.evaluate(benchSources(radio.origin, DRIVERS));
  }, LIFE.timeout);
  afterAll(async () => {
    await chrome?.close();
    await home?.close();
    radio?.server.closeAllConnections();
    radio?.server.close();
    if (dir !== "") rmSync(dir, { recursive: true, force: true });
  }, LIFE.timeout);

  it(
    "une station joue ; changer de station ne coupe pas et ne claque pas",
    LIFE,
    async () => {
      const heard = await page<IHeard>(`
      const r = await bench.sources.types.radio.open(bench.at(400));
      globalThis.strip = Sources.openStrip(bench.desk, "s", { source: r });
      globalThis.r = r;
      await bench.wait(500);
      return bench.listen(async () => { await bench.wait(200); await r.load(bench.at(600)); });`);
      expect(heard.peak).toBeGreaterThan(AMP * 0.9);
      expect(heard.peak).toBeLessThan(AMP * 1.5);
      expect(heard.low).toBeGreaterThan(AMP * 0.4);
      expect(heard.step).toBeLessThan(slope(600) * 1.6);
      expect(await page("return r.label")).toBe("600");
      // La station quittée n'a plus d'auditeur.
      await expect.poll(() => radio?.listeners()).toBe(1);
    },
  );

  it("refus dits, et l'ancienne station continue", LIFE, async () => {
    const heard = await page<IHeard & { faults: string[] }>(`
      const faults = [];
      const h = await bench.listen(async () => {
        faults.push(await bench.fault(r.load(bench.at("absente"))));
        faults.push(await bench.fault(r.load(bench.at(500, "?ferme"))));
      });
      return { ...h, faults };`);
    expect(heard.faults).toEqual(["network", "network"]);
    expect(heard.low).toBeGreaterThan(AMP * 0.9);
    expect(heard.step).toBeLessThan(slope(600) * 1.1);
  });

  it("une station qui se coupe est reprise seule", LIFE, async () => {
    const phases = await page<string[]>(`
      const phases = [];
      const off = r.onChange((f) => { if (f === "state") phases.push(r.state.phase); });
      await r.load(bench.at(400, "?s=1"));
      const until = Date.now() + 30000;
      while (!(phases.includes("lost") && phases.at(-1) === "ready") && Date.now() < until) await bench.wait(50);
      off();
      await r.load(bench.at(600));
      return phases;`);
    expect(phases).toContain("lost");
    expect(phases.at(-1)).toBe("ready");
  });

  it(
    "la tranche passe de la radio à un bruit et revient : jamais de clic",
    LIFE,
    async () => {
      const out = await page<{ off: IHeard; back: IHeard; kinds: string[] }>(`
      const noise = await bench.sources.types.noise.open({ settings: { rmsDbfs: -60 } });
      const kinds = [strip.channel.kind];
      const off = await bench.listen(async () => { await strip.setInput({ source: noise }); });
      kinds.push(strip.channel.kind);
      const back = await bench.listen(async () => { await strip.setInput({ source: r }); });
      kinds.push(strip.channel.kind);
      await noise.close();
      return { off, back, kinds };`);
      expect(out.kinds).toEqual(["broadcast", "music", "broadcast"]);
      expect(out.off.step).toBeLessThan(slope(600) * 1.3);
      expect(out.back.step).toBeLessThan(slope(600) * 1.3);
      expect(out.back.peak).toBeGreaterThan(AMP * 0.9);
    },
  );

  it.skipIf(!FFMPEG)(
    "décodée par la lib (le chemin de Safari) : AAC puis MP3, sans creux ni clic ; coupée, elle se reprend",
    LIFE,
    async () => {
      const out = await page<{
        swap: IHeard;
        faults: string[];
        phases: string[];
        direct: string[];
      }>(`
      const d = await bench.sources.types.decoded.open(bench.at("400.adts"));
      const s = Sources.openStrip(bench.desk, "d", { source: d });
      const was = strip; was.channel.fader(-Infinity);
      await bench.wait(800);
      const swap = await bench.listen(async () => { await bench.wait(200); await d.load(bench.at("600.mp3")); });
      const faults = [];
      for (const bad of ["absente", 500]) faults.push(await bench.fault(d.load(bench.at(bad))));
      faults.push(await bench.fault(d.load(bench.at("500.mp3", "?ferme"))));
      const phases = [];
      d.onChange((f) => { if (f === "state") phases.push(d.state.phase); });
      // Le son arrêté 4 s : la connexion est refaite, on revient au direct.
      await d.load(bench.at("400.adts"));
      phases.length = 0;
      await bench.ctx.suspend(); await bench.wait(4000); await bench.ctx.resume();
      const back = Date.now() + 10000;
      while (!(phases.includes("lost") && phases.at(-1) === "ready") && Date.now() < back) await bench.wait(50);
      const direct = [...phases];
      phases.length = 0;
      await d.load(bench.at("400.adts", "?s=1"));
      const until = Date.now() + 30000;
      while (!(phases.includes("lost") && phases.at(-1) === "ready") && Date.now() < until) await bench.wait(50);
      await s.close(); await d.close();
      was.channel.fader(0);
      return { swap, faults, phases, direct };`);
      expect(out.direct[0]).toBe("lost");
      expect(out.direct.at(-1)).toBe("ready");
      expect(out.swap.peak).toBeGreaterThan(AMP * 0.9);
      expect(out.swap.peak).toBeLessThan(AMP * 1.5);
      expect(out.swap.low).toBeGreaterThan(AMP * 0.4);
      expect(out.swap.step).toBeLessThan(slope(600) * 1.6);
      // Un WAV sans fin : ni AAC ni MP3, refusé — jamais un silence.
      expect(out.faults).toEqual(["network", "unsupported", "network"]);
      expect(out.phases).toContain("lost");
      await expect.poll(() => radio?.listeners()).toBe(1);
    },
  );

  /** Une vraie station (AAC, Icecast…), à la demande : son adresse dans `NODEFONY_STREAM_SAMPLE`. */
  const real = process.env.NODEFONY_STREAM_SAMPLE;
  it.skipIf(real === undefined)(
    "une vraie station s'entend",
    LIFE,
    async () => {
      const heard = await page<IHeard>(`
      await r.load({ url: ${JSON.stringify(real)}, label: "vraie" });
      const h = await bench.listen(() => bench.wait(3000));
      await r.load(bench.at(600));
      return h;`);
      expect(heard.peak).toBeGreaterThan(0.01);
    },
  );

  it(
    "le micro : entendu ; changer d'appareil ne coupe pas et ne claque pas ; fermé, tout est rendu",
    LIFE,
    async () => {
      const out = await page<{
        offers: string[];
        first: IHeard;
        swap: IHeard;
        labels: string[];
        ended: boolean;
        ear: boolean;
      }>(`
      const { mic } = bench.sources.types;
      const m = await mic.open({});
      const offers = (await mic.offers(new AbortController().signal)).map((o) => o.ask.settings.device);
      await strip.setInput({ source: m });
      strip.channel.fader(0);
      const labels = [m.label];
      const first = await bench.listen(() => bench.wait(2200));
      const old = m.track;
      const swap = await bench.listen(async () => {
        for (const device of [offers.at(-1), offers.at(-2), offers.at(-1)]) {
          await m.tune({ device });
          await bench.wait(300);
        }
      }, 1200);
      labels.push(m.settings.device, m.track.getSettings().deviceId);
      const { track } = m;
      await strip.setInput({ source: r });
      await m.close();
      return { offers, first, swap, labels, ended: old.readyState === "ended", ear: track.readyState === "live" };`);
      expect(out.offers.length).toBeGreaterThanOrEqual(3);
      // Un sinus continu : un creux ou un saut ne peuvent venir que du changement.
      expect(out.first.low).toBeGreaterThan(out.first.peak * 0.8);
      expect(out.swap.low).toBeGreaterThan(out.first.peak * 0.2);
      expect(out.swap.step).toBeLessThan(out.first.step * 1.5);
      expect(out.labels.slice(1)).toEqual([
        out.offers.at(-1),
        out.offers.at(-1),
      ]);
      expect([out.ended, out.ear]).toEqual([true, false]);
    },
  );

  it(
    "la caméra : l'image et son micro ; une autre caméra arrive avant que l'ancienne s'arrête",
    LIFE,
    async () => {
      const out = await page<{
        size: number[];
        frames: number[];
        sound: number;
        refusal: string | null;
        alive: boolean;
        after: string[];
        closed: string;
      }>(`
      const { camera } = bench.sources.types;
      const c = await camera.open({});
      const devices = (await camera.offers(new AbortController().signal)).map((o) => o.ask.settings.device);
      const size = [c.image.width, c.image.height, c.image.frameRate];
      const before = c.image.screen.track;
      const other = devices.find((d) => d !== "" && d !== before.getSettings().deviceId);
      // Des images, comptées : une piste vivante peut être noire.
      const seen = async () => {
        let n = 0;
        const { mixer } = c.image;
        mixer.start((frame) => { n++; frame.close(); });
        const until = Date.now() + 5000;
        while (n < 5 && Date.now() < until) await bench.wait(20);
        mixer.stop();
        return n;
      };
      const frames = [await seen()];
      let alive = false;
      const off = c.onChange((f) => {
        if (f === "image") alive = before.readyState === "live" && c.image.screen.track.readyState === "live";
      });
      await c.tune({ device: other });
      off();
      frames.push(await seen());
      const after = [before.readyState, c.image.screen.track.readyState];
      const last = c.image.screen.track;
      const sound = c.sound?.length ?? 0;
      const refusal = c.soundRefusal;
      await c.close();
      return { size, frames, sound, refusal, alive, after, closed: last.readyState };`);
      expect(out.size[0]).toBeGreaterThan(0);
      expect(out.size[0]).toBeLessThanOrEqual(1280);
      expect(out.size[2]).toBeGreaterThan(0);
      expect(out.size[2]).toBeLessThanOrEqual(25);
      expect(Math.min(...out.frames)).toBeGreaterThanOrEqual(5);
      expect([out.sound, out.refusal]).toEqual([1, null]);
      expect(out.alive).toBe(true);
      expect(out.after).toEqual(["ended", "live"]);
      expect(out.closed).toBe("ended");
    },
  );

  it(
    "le partage : une surface nommée, rendue à la fermeture",
    LIFE,
    async () => {
      const out = await page<{
        surface: string | null;
        label: string;
        end: string;
      }>(`
      const s = await bench.sources.types.share.open({});
      const { track } = s.image.screen;
      await s.close();
      return { surface: s.surface, label: s.label, end: track.readyState };`);
      expect(["monitor", "window", "browser"]).toContain(out.surface);
      expect(out.label).not.toBe("");
      expect(out.end).toBe("ended");
    },
  );

  it(
    "un fichier : son et image d'une seule source, lu, arrêté, déplacé, fini",
    LIFE,
    async () => {
      const out = await page<{
        name: string;
        facts: string[];
        states: string[];
        heard: IHeard;
        cut: IHeard;
        frames: number;
        at: number;
        size: number[];
        wrong: string;
      }>(`
      const get = async (name) => new File([await (await fetch("/" + name)).blob()], name);
      const f = await bench.sources.types.file.open({ media: await get("avc-aac-progressive.mp4") });
      await strip.setInput({ source: f });
      strip.channel.fader(0);
      const facts = [], states = [];
      f.onChange((x) => { facts.push(x); states.push(f.transport.state); });
      let frames = 0;
      const off = f.image.screen.feed.subscribe((frame) => { frames++; frame.close(); });
      const heard = await bench.listen(async () => {
        f.transport.play();
        const until = Date.now() + 20000;
        while (f.transport.state !== "ended" && Date.now() < until) await bench.wait(20);
      }, 0);
      off();
      const at = await f.transport.seek(0.1);
      const size = [f.image.width, f.image.height];
      // Fermée en pleine lecture : le fondu, pas un clic.
      f.transport.play();
      const cut = await bench.listen(async () => { await bench.wait(250); await f.close(); }, 100);
      await strip.setInput({ source: r });
      const wrong = await bench.fault(bench.sources.types.file.open({ media: new Blob(["ceci n'est pas un film, juste du texte"]) }));
      return { name: f.label, facts: [...new Set(facts)], states: [...new Set(states)], heard, cut, frames, at, size, wrong };`);
      expect(out.name).toBe("avc-aac-progressive");
      expect(out.facts).toContain("transport");
      expect(out.states).toEqual(expect.arrayContaining(["playing", "ended"]));
      expect(out.heard.peak).toBeGreaterThan(0.01);
      expect(out.cut.peak).toBeGreaterThan(0.01);
      expect(out.cut.step).toBeLessThan(out.heard.step * 1.2);
      expect(out.frames).toBeGreaterThan(3);
      expect(out.at).toBeCloseTo(0.1, 2);
      expect(Math.min(...out.size)).toBeGreaterThan(0);
      expect(out.wrong).toBe("format");
    },
  );

  it(
    "40 changements puis fermeture : aucune connexion ne reste",
    LIFE,
    async () => {
      await page(`
      for (let i = 0; i < 40; i++) await r.load(bench.at(400 + 10 * i));
      await strip.close();
      await bench.sources.close();`);
      await expect.poll(() => radio?.listeners(), { timeout: 5000 }).toBe(0);
      expect(await page("return bench.desk.channels.length")).toBe(0);
    },
  );
});
