/**
 * Le compresseur et le limiteur dans un vrai Chrome, posés sur une vraie
 * console : le plafond tient, le retard est celui annoncé, la réduction se lit,
 * un processeur qui tombe rend le son sans traitement. Le reste des preuves est
 * hors navigateur (`clientMediaDynamics.test.ts`).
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
    `\n⚠  compresseur et limiteur : tests SAUTÉS, rien n'est vérifié — ${lookup.reason}.\n`,
  );
if (!runnable && lookup.required)
  describe("compresseur et limiteur dans Chrome", () => {
    it(`Chrome est exigé (${CHROME_REQUIRED_ENV}=1)`, () => {
      expect.fail(lookup.reason);
    });
  });

/** Le décor de la page : une console, un bruit fort, un rendu. */
const SETUP = `
  const SR = 48000;
  const { createConsole, createAudioGraph } = await import("/web.js");
  const { COMPRESSOR, LIMITER } = await import("/dynamics.js");
  const render = async (level, act) => {
    const ctx = new OfflineAudioContext(2, SR, SR);
    const desk = createConsole(createAudioGraph(ctx));
    const buffer = ctx.createBuffer(2, SR, SR);
    let seed = 7;
    for (let c = 0; c < 2; c++) {
      const d = buffer.getChannelData(c);
      for (let i = 0; i < SR; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        d[i] = (seed / 2147483648 - 1) * level;
      }
    }
    const node = new AudioBufferSourceNode(ctx, { buffer });
    node.start();
    desk.addChannel("film", { kind: "music", node });
    const kept = await act(desk);
    const t = performance.now();
    const out = await ctx.startRendering();
    const ms = performance.now() - t;
    await new Promise((r) => setTimeout(r, 50));
    return { x: out.getChannelData(0), ms, kept };
  };
`;

describe.runIf(runnable)("compresseur et limiteur dans Chrome", () => {
  let chrome: IHeadlessChrome;
  let server: Server;

  beforeAll(async () => {
    const files = new Map([
      ["/web.js", await bundleEsm(`${WEB}index.ts`)],
      ["/dynamics.js", await bundleEsm(`${WEB}console/dynamics.ts`)],
    ]);
    server = createServer((req, res) => {
      const path = req.url ?? "/";
      if (path === "/bench.html") {
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end("<!doctype html><title>dynamique</title>");
        return;
      }
      res.setHeader("content-type", "text/javascript");
      res.end(files.get(path) ?? "");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    if (lookup.path === null) throw new Error(lookup.reason);
    chrome = await launchChrome(lookup.path);
    await openBenchPage(
      chrome,
      `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    );
  });
  afterAll(async () => {
    await chrome.close();
    await new Promise((done) => server.close(done));
  });

  it("limiteur au master : le plafond tient, au retard annoncé près", async () => {
    const got = await chrome.evaluate(`(async () => {
      ${SETUP}
      const add = (desk) => desk.inserts("master").add("lim", LIMITER);
      const loud = await render(4, add);
      let peak = 0;
      for (let i = SR / 2; i < SR; i++) peak = Math.max(peak, Math.abs(loud.x[i]));
      loud.kept.reductionDb;
      await new Promise((r) => setTimeout(r, 50));
      const plain = await render(0.3, () => null);
      const soft = await render(0.3, add);
      const lag = Math.round(soft.kept.latencyS * SR);
      let gap = 0;
      for (let i = 40000; i < SR; i++) gap = Math.max(gap, Math.abs(soft.x[i] - plain.x[i - lag]));
      return { peak: 20 * Math.log10(peak), lag, gap: 20 * Math.log10(gap + 1e-12), state: loud.kept.state };
    })()`);
    expect(got).toEqual({
      peak: expect.any(Number),
      lag: 249,
      gap: expect.any(Number),
      state: "on",
    });
    const { peak, gap } = got as { peak: number; gap: number };
    expect(peak).toBeLessThanOrEqual(-1);
    expect(peak).toBeGreaterThan(-6);
    expect(gap).toBeLessThan(-90);
  });

  it("le processeur tombe : l'insert le dit, et le son d'origine reste, à la même heure", async () => {
    expect(
      await chrome.evaluate(`(async () => {
        ${SETUP}
        const fragile = { ...LIMITER, open: (place, s) => {
          const good = LIMITER.open(place, s);
          // L'événement même que le navigateur émet quand un processeur lève.
          queueMicrotask(() => good.input.dispatchEvent(new Event("processorerror")));
          return good;
        } };
        const plain = await render(0.3, () => null);
        const fell = await render(0.3, async (desk) => {
          const slot = await desk.inserts("film").add("lim", fragile);
          await Promise.resolve();
          return slot;
        });
        let gap = 0;
        for (let i = SR / 2; i < SR; i++) gap = Math.max(gap, Math.abs(fell.x[i] - plain.x[i - 249]));
        return { state: fell.kept.state, same: gap < 1e-4 };
      })()`),
    ).toEqual({ state: "failed", same: true });
  });

  it("le coût d'une seconde de son est écrit (aucun seuil)", async () => {
    const cost = await chrome.evaluate(`(async () => {
      ${SETUP}
      const time = async (n, driver, level) => {
        const ms = [];
        for (let k = 0; k < 5; k++)
          ms.push((await render(level, async (desk) => {
            for (let i = 0; i < n; i++) await desk.inserts("master").add("i" + i, driver);
          })).ms);
        return ms.toSorted((a, b) => a - b)[2];
      };
      const none = await time(0, LIMITER, 4);
      return {
        limiter: (await time(8, LIMITER, 4) - none) / 8,
        limiterAtRest: (await time(8, LIMITER, 0.3) - none) / 8,
        compressor: (await time(8, COMPRESSOR, 4) - none) / 8,
      };
    })()`);
    console.info("coût, en ms par seconde de son stéréo :", cost);
    expect(cost).toBeTruthy();
  });
});
