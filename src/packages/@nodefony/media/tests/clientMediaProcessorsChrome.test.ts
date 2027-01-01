/**
 * Les six processeurs chargés par leur FICHIER, dans un vrai Chrome, sous une
 * CSP qui refuse `blob:` — ce que le texte seul ne passe pas.
 *
 * La lib est bâtie comme un paquet la livre : chaque `*.processor.ts` est une
 * entrée d'un seul tenant, et son adresse est réécrite en `.js`.
 */
import { globSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown, type RolldownPlugin } from "rolldown";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CHROME_REQUIRED_ENV,
  findChrome,
  launchChrome,
  type IHeadlessChrome,
} from "./headlessChrome";
import { bundleEsm, openBenchPage } from "./playerBench";

const WEB = fileURLToPath(new URL("../src/web", import.meta.url));
const PROCESSORS = globSync("**/*.processor.ts", { cwd: WEB }).toSorted();
const served = (file: string): string => basename(file).replace(/\.ts$/, ".js");
/** Ce que la construction d'un paquet doit faire : désigner le fichier bâti. */
// (Entre accents graves, c'est l'exemple d'un commentaire.)
const FILE_URL = /(?<!`)new URL\(\s*"[^"]*?([\w]+\.processor)\.ts"/g;
const rewritten = new Set<string>();
const toBuilt: RolldownPlugin = {
  name: "processeurs-batis",
  transform: (code) =>
    code.replaceAll(FILE_URL, (_, name: string) => {
      rewritten.add(`${name}.js`);
      return `new URL("./${name}.js"`;
    }),
};

const lookup = findChrome();
const runnable = lookup.path !== null;
if (!runnable && !lookup.required)
  console.warn(
    `\n⚠  processeurs en fichier : tests SAUTÉS, rien n'est vérifié — ${lookup.reason}.\n`,
  );
if (!runnable && lookup.required)
  describe("processeurs en fichier", () => {
    it(`Chrome est exigé (${CHROME_REQUIRED_ENV}=1)`, () => {
      expect.fail(lookup.reason);
    });
  });

describe.runIf(runnable)("processeurs en fichier, CSP sans blob:", () => {
  let chrome: IHeadlessChrome;
  let server: Server;
  let origin = "";
  const files = new Map<string, string>();
  const asked: string[] = [];

  beforeAll(async () => {
    for (const file of PROCESSORS)
      files.set(`/${served(file)}`, await bundleEsm(join(WEB, file)));
    const lib = await rolldown({
      input: {
        web: join(WEB, "index.ts"),
        runtime: join(WEB, "../runtime/index.ts"),
        capture: join(WEB, "capture/index.ts"),
        container: join(WEB, "container/index.ts"),
      },
      logLevel: "silent",
      plugins: [toBuilt],
    });
    const { output } = await lib.generate({ format: "esm" });
    await lib.close();
    for (const o of output)
      if (o.type === "chunk") files.set(`/${o.fileName}`, o.code);
    server = createServer((req, res) => {
      const path = req.url ?? "/";
      asked.push(path);
      res.setHeader("content-security-policy", "script-src 'self'");
      if (path === "/bench.html") {
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end("<!doctype html><title>processeurs</title>");
        return;
      }
      const code = files.get(path);
      if (code === undefined) {
        res.writeHead(404).end();
        return;
      }
      res.setHeader("content-type", "text/javascript");
      res.end(code);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    if (lookup.path === null) throw new Error(lookup.reason);
    chrome = await launchChrome(lookup.path);
    await openBenchPage(chrome, origin);
  });
  afterAll(async () => {
    await chrome.close();
    await new Promise((done) => server.close(done));
  });

  it("chaque processeur a son fichier, d'un seul tenant, et la lib le désigne", () => {
    const names = PROCESSORS.map(served);
    expect(names).toHaveLength(6);
    expect([...rewritten].toSorted()).toEqual(names.toSorted());
    for (const name of names)
      expect(files.get(`/${name}`)).not.toMatch(/^\s*(import|export)\b/m);
    // Aucun appel de la lib n'oublie le sien.
    for (const f of globSync("**/*.ts", { cwd: WEB })) {
      const code = readFileSync(join(WEB, f), "utf8");
      if (/(?:await|return) addProcessor\(/.test(code))
        expect(code, f).toMatch(/\.processor\.ts", import\.meta\.url/);
    }
  });

  it("témoin : sous cette CSP, le texte en blob: est refusé", async () => {
    expect(
      await chrome.evaluate(`(async () => {
        const { addProcessor } = await import("/runtime.js");
        const ctx = new OfflineAudioContext(1, 128, 48000);
        return addProcessor(ctx, "/absent.processor.js", () => "").then(() => "chargé", () => "refusé");
      })()`),
    ).toBe("refusé");
  });

  it("les six se chargent et créent leur nœud ; vumètres et LUFS mesurent", async () => {
    asked.length = 0;
    const got = await chrome.evaluate(`(async () => {
      const web = await import("/web.js");
      const ctx = new OfflineAudioContext(1, 48000, 48000);
      const tone = new OscillatorNode(ctx, { frequency: 1000 });
      const level = new GainNode(ctx, { gain: 0.5 });
      tone.connect(level).connect(ctx.destination);
      tone.start();
      const bank = await web.createPeakBank(ctx);
      const point = bank.attach(level);
      const loud = await web.createLoudnessTap(ctx, level);
      await web.loadVoiceActivityWorklet(ctx);
      const { COMPRESSOR, LIMITER } = await web.loadDynamics();
      for (const driver of [COMPRESSOR, LIMITER]) {
        await driver.prepare(ctx);
        driver.open({ context: ctx, channels: 2, bed: null }, driver.defaults);
      }
      for (const f of ["capture", "container"])
        await ctx.audioWorklet.addModule("/" + f + ".processor.js");
      const nodes = ["nodefony-voice-activity", "nodefony-capture"].map(
        (n) => new AudioWorkletNode(ctx, n, { processorOptions: { channels: 1, frames: 128 } }) instanceof AudioWorkletNode);
      nodes.push(new AudioWorkletNode(ctx, "nodefony-container", {
        numberOfInputs: 0, processorOptions: { tracks: [{ channels: 1, sampleRate: 48000, capacity: 4800 }] },
      }) instanceof AudioWorkletNode);
      await ctx.startRendering();
      const end = performance.now() + 5000;
      while (loud.blocks < 9 && performance.now() < end) await new Promise((r) => setTimeout(r, 10));
      const peak = new Float32Array(2);
      point.readPeak(peak);
      return { nodes, peak: peak[0], blocks: loud.blocks };
    })()`);
    expect(got).toEqual({
      nodes: [true, true, true],
      peak: expect.closeTo(-6.02, 1),
      blocks: expect.any(Number),
    });
    expect((got as { blocks: number }).blocks).toBeGreaterThanOrEqual(9);
    for (const name of PROCESSORS.map(served))
      expect(asked.filter((p) => p === `/${name}`)).toHaveLength(1);
  });
});
