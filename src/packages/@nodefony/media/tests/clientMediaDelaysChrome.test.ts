/**
 * Le rattrapage du retard des inserts dans un vrai Chrome (sans écran), en
 * temps réel : l'annulation de deux chemins égaux pendant les gestes, deux
 * cents changements sans rien laisser derrière eux, et le coût avec trente-deux
 * tranches. Le reste des preuves est hors navigateur
 * (`clientMediaDelays.test.ts`).
 *
 * Le COÛT est écrit, jamais jugé : il dépend de la machine et de sa charge.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CHROME_REQUIRED_ENV,
  findChrome,
  launchChrome,
  type IHeadlessChrome,
} from "./headlessChrome";
import { bundleEsm, openBenchPage } from "./playerBench";

const WEB = fileURLToPath(new URL("../src/web/", import.meta.url));
const lookup = findChrome();
const runnable = lookup.path !== null;
if (!runnable && !lookup.required)
  console.warn(
    `\n⚠  retards des inserts : tests SAUTÉS, rien n'est vérifié — ${lookup.reason}.\n`,
  );
if (!runnable && lookup.required)
  describe("retards des inserts dans Chrome", () => {
    it(`Chrome est exigé (${CHROME_REQUIRED_ENV}=1)`, () => {
      expect.fail(lookup.reason);
    });
  });

/** Les nœuds à retard faits et branchés, comptés ; un insert qui retarde. */
const SETUP = `
  const { createConsole, createAudioGraph } = await import("/web.js");
  const { LIMITER } = await import("/dynamics.js");
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const sines = (ctx, hz, gain) => {
    const o = new OscillatorNode(ctx, { frequency: hz });
    const g = new GainNode(ctx, { gain });
    o.connect(g);
    o.start(0.05);
    return g;
  };
  const PROBE = 'registerProcessor("probe", class extends AudioWorkletProcessor {' +
    'constructor() { super(); this.peak = 0; this.kink = 0; this.a = 0; this.b = 0;' +
    'this.port.onmessage = () => { this.port.postMessage([this.peak, this.kink]); this.peak = 0; this.kink = 0; }; }' +
    'process([x]) { for (const v of x[0] ?? []) { this.peak = Math.max(this.peak, Math.abs(v));' +
    'this.kink = Math.max(this.kink, Math.abs(v - 2 * this.a + this.b)); this.b = this.a; this.a = v; } return true; } });';
  const probed = async (ctx, node) => {
    await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([PROBE], { type: "text/javascript" })));
    const p = new AudioWorkletNode(ctx, "probe", { numberOfOutputs: 0 });
    node.connect(p);
    return () => new Promise((r) => {
      p.port.onmessage = (e) => r(e.data);
      p.port.postMessage(0);
    });
  };
  const db = (v) => 20 * Math.log10(Math.max(v, 1e-9));
`;

describe.runIf(runnable)("retards des inserts dans Chrome", () => {
  let chrome: IHeadlessChrome;
  let server: Server;

  beforeAll(async () => {
    const files = new Map([
      ["/web.js", await bundleEsm(`${WEB}index.ts`)],
      ["/spatial.js", await bundleEsm(`${WEB}spatial/ConsolePlacement.ts`)],
      ["/ku100.js", await bundleEsm(`${WEB}spatial/ku100.ts`)],
      ["/dynamics.js", await bundleEsm(`${WEB}console/dynamics.ts`)],
    ]);
    server = createServer((req, res) => {
      const path = req.url ?? "/";
      if (path === "/bench.html") {
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end("<!doctype html><title>retards</title>");
        return;
      }
      res.setHeader("content-type", "text/javascript");
      res.end(files.get(path) ?? "");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    if (lookup.path === null) throw new Error(lookup.reason);
    chrome = await launchChrome(lookup.path, ["--js-flags=--expose-gc"]);
    await openBenchPage(
      chrome,
      `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    );
  });
  afterAll(async () => {
    await chrome.close();
    await new Promise((done) => server.close(done));
  });

  it("limiteur posé, contourné, remis, déplacé, retiré : deux chemins opposés s'annulent tout du long, et rien ne claque", async () => {
    const got = await chrome.evaluate(`(async () => {
      ${SETUP}
      const ctx = new AudioContext({ sampleRate: 48000 });
      await ctx.resume();
      const desk = createConsole(createAudioGraph(ctx));
      desk.addGroup("g");
      desk.addChannel("plus", { kind: "music", node: sines(ctx, 440, 0.3) });
      desk.addChannel("minus", { kind: "music", node: sines(ctx, 440, -0.3) });
      desk.channel("minus").assign("g", true);
      desk.channel("minus").assign("master", false);
      const sum = await probed(ctx, desk.master.output);
      const one = await probed(ctx, desk.channel("plus").meterOut);
      const group = await probed(ctx, desk.groups[0].output);
      await wait(600);
      await Promise.all([sum(), one(), group()]);
      await wait(500);
      const rest = await one();
      const seen = {};
      const step = async (name, act, ms) => {
        await act();
        await wait(ms);
        const [[left], [, kink], [level]] = await Promise.all([sum(), one(), group()]);
        seen[name] = { left: Math.round(db(left / 0.3)), kink: Number((kink / rest[1]).toFixed(3)), level: Number(level.toFixed(2)) };
      };
      const rack = desk.inserts("plus");
      const other = { ...LIMITER, label: "Second" };
      await step("pose", () => rack.add("a", LIMITER), 2800);
      await step("second", () => rack.add("b", other), 2800);
      await step("contourne", () => rack.list[0].enable(false), 700);
      await step("remis", () => rack.list[0].enable(true), 700);
      await step("deplace", () => rack.move("a", 1), 1300);
      await step("retire", () => { rack.remove("a"); rack.remove("b"); }, 4800);
      const at = desk.delays.at("master");
      await ctx.close();
      return { seen, at };
    })()`);
    console.info("annulation (dB sous un chemin), clic (× le sinus) :", got);
    const { seen, at } = got as {
      seen: Record<string, { left: number; kink: number }>;
      at: number;
    };
    expect(Object.keys(seen)).toHaveLength(6);
    for (const [name, s] of Object.entries(seen)) {
      expect([name, s.left < -50]).toEqual([name, true]);
      expect([name, s.kink < 1.44]).toEqual([name, true]);
    }
    expect(at).toBe(0);
  }, 60_000);

  it("l'écoute passe au casque en marche : la sortie en flux va au rendu stéréo parallèle sans claquer, et s'y annule", async () => {
    const got = await chrome.evaluate(`(async () => {
      ${SETUP}
      const { consolePlacement } = await import("/spatial.js");
      const { KU100 } = await import("/ku100.js");
      const seen = {};
      for (const alone of [true, false]) {
        const ctx = new AudioContext({ sampleRate: 48000 });
        await ctx.resume();
        const desk = createConsole(createAudioGraph(ctx), { spatial: consolePlacement });
        desk.addGroup("g");
        desk.addChannel("plus", { kind: "music", node: sines(ctx, 1000, 0.3) });
        desk.addChannel("minus", { kind: "music", node: sines(ctx, 1000, alone ? 0 : -0.3) });
        desk.channel("minus").assign("g", true);
        desk.channel("minus").assign("master", false);
        const out = desk.addOutput("flux", { source: "master", destination: { kind: "stream" }, format: "stereo" });
        const read = await probed(ctx, out.output);
        await desk.inserts("plus").add("a", LIMITER);
        await wait(2800);
        await read();
        await wait(400);
        const [, rest] = await read();
        desk.listen({ mode: "binaural" }, { decoder: KU100 });
        await wait(1200);
        const [peak, kink] = await read();
        desk.listen({ mode: "stereo" });
        await wait(1500);
        const [back, kinkBack] = await read();
        if (alone) seen.kink = [kink / rest, kinkBack / rest];
        else seen.left = [db(peak / 0.3), db(back / 0.3)];
        await ctx.close();
      }
      return seen;
    })()`);
    console.info(
      "vers le casque et retour : clic (× le sinus), annulation (dB) :",
      got,
    );
    const { kink, left } = got as { kink: number[]; left: number[] };
    for (const k of kink) expect(k).toBeLessThan(1.44);
    for (const l of left) expect(l).toBeLessThan(-50);
  }, 60_000);

  it("l'écoute passe en 5.1 en marche : les lignes changent de canaux, l'annulation tient sur chaque canal", async () => {
    const got = await chrome.evaluate(`(async () => {
      ${SETUP}
      const { consolePlacement } = await import("/spatial.js");
      const SR = 48000;
      const ctx = new OfflineAudioContext(6, 5 * SR, SR);
      const desk = createConsole(createAudioGraph(ctx), { spatial: consolePlacement });
      desk.addGroup("g");
      desk.addChannel("plus", { kind: "music", node: sines(ctx, 1000, 0.3) });
      desk.addChannel("minus", { kind: "music", node: sines(ctx, 1000, -0.3) });
      desk.channel("minus").assign("g", true);
      desk.channel("minus").assign("master", false);
      await desk.inserts("plus").add("a", LIMITER);
      for (const [t, mode] of [[2, { mode: "speakers", layout: "5.1" }], [3.5, { mode: "stereo" }]])
        ctx.suspend(t).then(() => { desk.listen(mode); return wait(0); }).then(() => ctx.resume());
      const out = await ctx.startRendering();
      return Array.from({ length: 6 }, (_, c) => {
        const x = out.getChannelData(c);
        let m = 0;
        for (let i = SR / 2; i < x.length; i++) m = Math.max(m, Math.abs(x[i]));
        return Math.round(db(m / 0.3));
      });
    })()`);
    console.info("vers le 5.1 et retour, par canal (dB) :", got);
    for (const v of got as number[]) expect(v).toBeLessThan(-55);
  }, 60_000);

  it("deux cents changements : plus une ligne à retard, plus un traitement", async () => {
    const got = await chrome.evaluate(`(async () => {
      ${SETUP}
      const ctx = new AudioContext({ sampleRate: 48000 });
      await ctx.resume();
      const desk = createConsole(createAudioGraph(ctx));
      desk.addGroup("g");
      const fx = desk.addAux("fx");
      for (const id of ["a", "b", "c"]) {
        desk.addChannel(id, { kind: "music", node: sines(ctx, 440, 0.1) });
        desk.channel(id).send("fx", { db: 0 });
      }
      let opened = 0;
      let closed = 0;
      const lag = {
        label: "Retard",
        defaults: {},
        open: ({ context }) => {
          opened++;
          const node = context.createDelay(1);
          node.delayTime.value = 48 / 48000;
          return { input: node, output: node, latencyS: 48 / 48000, tune: () => {}, close: () => { closed++; node.disconnect(); } };
        },
      };
      // Chaque ligne faite est suivie jusqu'à son départ : un nœud que plus rien
      // ne tient est ramassé.
      const refs = [];
      const make = ctx.createDelay.bind(ctx);
      ctx.createDelay = (max) => { const n = make(max); refs.push(new WeakRef(n)); return n; };
      const spots = ["a", "b", "g", "fx", "master"];
      let count = 0;
      for (let i = 0; i < 200; i++) {
        const rack = desk.inserts(spots[i % spots.length]);
        if (rack.list.length > 1) rack.remove(rack.list[0].id);
        else await rack.add("i" + i, lag);
        if (i % 7 === 0) desk.channel("c").assign("g", i % 14 === 0);
        if (i % 11 === 0 && rack.list.length > 1) rack.move(rack.list[0].id, 1);
        if (i % 13 === 0) rack.list[0]?.enable(i % 2 === 0);
        if (i % 17 === 0) desk.delays.setLive("b", i % 2 === 0);
        count++;
        await wait(15);
      }
      for (const id of spots) for (const s of [...desk.inserts(id).list]) desk.inserts(id).remove(s.id);
      desk.delays.setLive("b", false);
      await wait(9000);
      for (let i = 0; i < 6; i++) { gc(); await wait(200); }
      const left = refs.filter((r) => r.deref() !== undefined).length;
      const at = desk.delays.at("master");
      await ctx.close();
      return { count, made: refs.length, left, open: opened - closed, at };
    })()`);
    console.info("deux cents changements :", got);
    expect(got).toMatchObject({ count: 200, left: 0, open: 0, at: 0 });
  }, 90_000);

  it("le coût du rattrapage, trente-deux tranches, est écrit (aucun seuil)", async () => {
    const cost = await chrome.evaluate(`(async () => {
      ${SETUP}
      const S = 2;
      const lag = {
        label: "Retard",
        defaults: {},
        open: ({ context }) => {
          const node = context.createDelay(1);
          node.delayTime.value = 249 / 48000;
          return { input: node, output: node, latencyS: 249 / 48000, tune: () => {}, close: () => node.disconnect() };
        },
      };
      const render = async (insert, on) => {
        const ctx = new OfflineAudioContext(2, S * 48000, 48000);
        const desk = createConsole(createAudioGraph(ctx));
        desk.delays.enable(on);
        for (let i = 0; i < 32; i++)
          desk.addChannel("t" + i, { kind: "music", node: sines(ctx, 100 + i, 0.02) });
        if (insert) await desk.inserts("t0").add("l", lag);
        await wait(0);
        const t = performance.now();
        await ctx.startRendering();
        return (performance.now() - t) / S;
      };
      // Le meilleur de chaque, mesurés tour à tour : la charge de la machine ne
      // fait que l'alourdir.
      const best = { sansInsert: Infinity, insertSansAttente: Infinity, attente: Infinity };
      for (let i = 0; i < 12; i++)
        for (const [name, insert, on] of [["sansInsert", false, true], ["insertSansAttente", true, false], ["attente", true, true]])
          best[name] = Math.min(best[name], await render(insert, on));
      return best;
    })()`);
    console.info("ms par seconde de son, 32 tranches :", cost);
    expect(cost).toBeTruthy();
  }, 60_000);
});
