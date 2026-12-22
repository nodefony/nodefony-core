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
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CHROME_REQUIRED_ENV,
  findChrome,
  launchChrome,
  type IHeadlessChrome,
} from "./headlessChrome";
import { LIFE } from "./patience";
import { bundleIife, openBenchPage, serve, type IBench } from "./playerBench";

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

const SR = 48_000;
const AMP = 0.2;
const slope = (hz: number): number => (2 * Math.PI * hz * AMP) / SR;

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
    const hz = Number(url.pathname.slice(1));
    const closed = url.searchParams.has("ferme");
    res.writeHead(200, {
      "content-type": "audio/wav",
      "cache-control": "no-store",
      ...(closed ? {} : { "access-control-allow-origin": "*" }),
    });
    listeners++;
    // En-tête WAV (PCM 16 bits, stéréo) à la plus grande taille : un flux.
    const head = Buffer.alloc(44);
    head.write("RIFF", 0);
    head.writeUInt32LE(0x7fffff00, 4);
    head.write("WAVEfmt ", 8);
    head.writeUInt32LE(16, 16);
    head.writeUInt16LE(1, 20);
    head.writeUInt16LE(2, 22);
    head.writeUInt32LE(SR, 24);
    head.writeUInt32LE(SR * 4, 28);
    head.writeUInt16LE(4, 32);
    head.writeUInt16LE(16, 34);
    head.write("data", 36);
    head.writeUInt32LE(0x7ffffe00, 40);
    res.write(head);
    let n = 0;
    const send = (seconds: number): void => {
      const pcm = Buffer.alloc(Math.round(SR * seconds) * 4);
      for (let i = 0; i < pcm.length; i += 4, n++) {
        const v = Math.round(
          32767 * AMP * Math.sin((2 * Math.PI * hz * n) / SR),
        );
        pcm.writeInt16LE(v, i);
        pcm.writeInt16LE(v, i + 2);
      }
      res.write(pcm);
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

/** Dans la page : le graphe, la console, les sources, et l'oreille du banc. */
const PAGE = (origin: string): string => `
(async () => {
  const ctx = new AudioContext({ sampleRate: ${String(SR)} });
  await ctx.resume();
  const graph = Media.createAudioGraph(ctx);
  const desk = Media.createConsole(graph);
  const sources = Sources.createSources({
    context: ctx,
    element: (element) => ctx.createMediaElementSource(element),
    input: (i) => graph.inputNode(i),
  }, { radio: Sources.httpStreamDriver(), noise: Sources.noiseDriver() });
  await sources.types.radio.prepare();
  let heard = null;
  // Dans le fil audio : une page occupée ne fait perdre aucun échantillon.
  const code = "registerProcessor('ear', class extends AudioWorkletProcessor {" +
    " process([i]) { this.port.postMessage(i[0] ? i[0].slice() : new Float32Array(128)); return true; } })";
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
  const ear = new AudioWorkletNode(ctx, "ear", { channelCount: 2, channelCountMode: "explicit" });
  ear.port.onmessage = (e) => { heard?.push(e.data); };
  desk.master.output.connect(ear);
  ear.connect(ctx.destination);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  globalThis.bench = {
    ctx, desk, sources, wait,
    at: (hz, more = "") => ({ url: "${origin}/" + hz + more, label: String(hz) }),
    /** Écoute pendant \`act\` : le plus grand écart, le plus faible niveau sur 10 ms, la crête. */
    async listen(act, after = 400) {
      heard = [];
      await act();
      await wait(after);
      const parts = heard; heard = null;
      const all = new Float32Array(parts.length * 128);
      parts.forEach((p, i) => all.set(p, i * 128));
      let step = 0, low = Infinity, peak = 0;
      for (let i = 1; i < all.length; i++) step = Math.max(step, Math.abs(all[i] - all[i - 1]));
      for (let i = 0; i + 480 <= all.length; i += 480) {
        let m = 0;
        for (let k = i; k < i + 480; k++) m = Math.max(m, Math.abs(all[k]));
        low = Math.min(low, m); peak = Math.max(peak, m);
      }
      return { step, low, peak, seconds: all.length / ctx.sampleRate };
    },
    fault: (p) => p.then(() => "ouverte", (e) => e.fault ?? String(e)),
  };
  return ctx.sampleRate;
})()
`;

interface IHeard {
  readonly step: number;
  readonly low: number;
  readonly peak: number;
  readonly seconds: number;
}

describe.skipIf(!runnable)("sources au banc Chrome", () => {
  let chrome: IHeadlessChrome | null = null;
  let home: IBench | null = null;
  let radio: Awaited<ReturnType<typeof stations>> | null = null;
  const page = <T>(expression: string): Promise<T> => {
    if (chrome === null) throw new Error("Chrome n'est pas lancé");
    return chrome.evaluate<T>(`(async () => { ${expression} })()`);
  };

  beforeAll(async () => {
    radio = await stations();
    chrome = await launchChrome(lookup.path ?? "", []);
    home = await serve(tmpdir());
    await openBenchPage(chrome, home.origin);
    await chrome.evaluate(await bundleIife(entry("web/index.ts"), "Media"));
    await chrome.evaluate(
      await bundleIife(entry("web/sources/index.ts"), "Sources"),
    );
    await chrome.evaluate(PAGE(radio.origin));
  }, LIFE.timeout);
  afterAll(async () => {
    await chrome?.close();
    await home?.close();
    radio?.server.closeAllConnections();
    radio?.server.close();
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
