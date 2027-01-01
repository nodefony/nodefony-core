/**
 * La diffusion d'une sortie, avec deux vrais pilotes dans un vrai Chrome (ADR
 * `socle-et-kits.md`, § 3.5) — ceux qu'un kit écrirait :
 *  - le direct en réseau : une connexion WebRTC locale ; le son de la console
 *    et une image arrivent de l'autre côté, une coupure se répare seule, une
 *    image en remplace une autre sans refaire la liaison ;
 *  - l'enregistreur distant : des morceaux envoyés au serveur en HTTP.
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
    `\n⚠  diffusion : tests SAUTÉS, rien n'est vérifié — ${lookup.reason}.\n`,
  );
if (!runnable && lookup.required)
  describe("diffusion dans Chrome", () => {
    it(`Chrome est exigé (${CHROME_REQUIRED_ENV}=1)`, () => {
      expect.fail(lookup.reason);
    });
  });

/** La régie de la page : une console qui joue un la, et une image d'une couleur. */
const SETUP = `
  const { createConsole, createAudioGraph } = await import("/web.js");
  const { openDelivery } = await import("/delivery.js");
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (ok, what, ms = 8000) => {
    const end = performance.now() + ms;
    while (!(await ok())) {
      if (performance.now() > end) throw new Error("jamais : " + what);
      await wait(30);
    }
  };
  const ctx = new AudioContext();
  await ctx.resume();
  const desk = createConsole(createAudioGraph(ctx));
  const tone = new OscillatorNode(ctx, { frequency: 440 });
  tone.start();
  desk.addChannel("la", { kind: "music", node: tone });
  const out = desk.addOutput("air", { source: "master", destination: { kind: "stream" }, label: "Antenne", format: "stereo" });
  const audio = out.stream.getAudioTracks()[0];
  const picture = (color) => {
    const canvas = document.createElement("canvas");
    canvas.width = 320; canvas.height = 180;
    const g = canvas.getContext("2d");
    let n = 0;
    setInterval(() => { g.fillStyle = color; g.fillRect(0, 0, 320, 180); g.fillStyle = "#808080"; g.fillRect(n++ % 300, 170, 10, 10); }, 40);
    return canvas.captureStream(25).getVideoTracks()[0];
  };
`;

describe.runIf(runnable)("diffusion dans Chrome", () => {
  let chrome: IHeadlessChrome;
  let server: Server;
  let uploaded: Buffer[] = [];
  let refuse = 0;

  beforeAll(async () => {
    const files = new Map([
      ["/web.js", await bundleEsm(`${WEB}index.ts`)],
      ["/delivery.js", await bundleEsm(`${WEB}engine/delivery.ts`)],
    ]);
    server = createServer((req, res) => {
      const path = req.url ?? "/";
      if (path === "/upload") {
        const parts: Buffer[] = [];
        req.on("data", (d: Buffer) => parts.push(d));
        req.on("end", () => {
          if (refuse > 0) {
            refuse--;
            res.statusCode = 503;
          } else uploaded.push(Buffer.concat(parts));
          res.end();
        });
        return;
      }
      if (path === "/bench.html") {
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end("<!doctype html><title>diffusion</title>");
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

  it("en réseau : le son et l'image arrivent, une coupure se répare, une image en remplace une autre", async () => {
    const got = await chrome.evaluate(`(async () => {
      ${SETUP}
      const far = document.createElement("video");
      far.muted = true; far.autoplay = true;
      document.body.append(far);
      let links = 0, open = 0, most = 0, cut = null, heard = null;
      const driver = {
        label: "WebRTC local",
        async open(feed, host) {
          const near = new RTCPeerConnection(), there = new RTCPeerConnection();
          links++; open++; most = Math.max(most, open);
          near.onicecandidate = (e) => e.candidate && there.addIceCandidate(e.candidate);
          there.onicecandidate = (e) => e.candidate && near.addIceCandidate(e.candidate);
          const stream = new MediaStream([feed.audio, feed.video]);
          const video = near.addTrack(feed.video, stream);
          near.addTrack(feed.audio, stream);
          there.ontrack = (e) => {
            far.srcObject = e.streams[0];
            if (e.track.kind === "audio") {
              const tap = new AnalyserNode(ctx, { fftSize: 2048 });
              new MediaStreamAudioSourceNode(ctx, { mediaStream: new MediaStream([e.track]) }).connect(tap);
              heard = () => { const d = new Float32Array(2048); tap.getFloatTimeDomainData(d); return Math.hypot(...d) / Math.sqrt(2048); };
            }
          };
          await near.setLocalDescription(await near.createOffer());
          await there.setRemoteDescription(near.localDescription);
          await there.setLocalDescription(await there.createAnswer());
          await near.setRemoteDescription(there.localDescription);
          await until(() => near.connectionState === "connected", "connexion");
          cut = () => host.lost(new Error("réseau coupé"));
          return {
            replace: (next) => video.replaceTrack(next.video),
            stats: () => near.connectionState,
            close: () => { near.close(); there.close(); open--; },
          };
        },
      };
      const color = () => {
        if (far.videoWidth === 0) return [0, 0, 0];
        const c = new OffscreenCanvas(1, 1).getContext("2d");
        c.drawImage(far, 20, 20, 1, 1, 0, 0, 1, 1);
        return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      const isRed = () => { const [r, g] = color(); return r > 150 && g < 100; };
      const isGreen = () => { const [r, g] = color(); return g > 150 && r < 100; };
      const states = [];
      const d = openDelivery(driver, { audio, video: picture("#ff0000") }, { retry: () => 200, onChange: (s) => states.push(s) });
      await until(isRed, "image rouge");
      await until(() => heard() > 0.05, "son");
      const stats = d.stats;
      await d.replace({ audio, video: picture("#00ff00") });
      await until(isGreen, "image verte");
      const smooth = links;
      far.srcObject = null;
      cut();
      const failure = String(d.failure);
      await until(() => d.state === "live", "reprise");
      await until(isGreen, "image verte après la reprise");
      await until(() => heard() > 0.05, "son après la reprise");
      await d.close();
      await ctx.close();
      return { states, smooth, links, open, most, stats, failure, audio: audio.readyState };
    })()`);
    expect(got).toEqual({
      states: ["live", "waiting", "opening", "live", "closed"],
      smooth: 1,
      links: 2,
      open: 0,
      most: 1,
      stats: "connected",
      failure: "Error: réseau coupé",
      audio: "live",
    });
  }, 40_000);

  it("enregistreur distant : les morceaux arrivent, un serveur qui refuse est réessayé", async () => {
    uploaded = [];
    refuse = 2;
    const got = await chrome.evaluate(`(async () => {
      ${SETUP}
      let sent = 0;
      const driver = {
        label: "Enregistreur distant",
        async open(feed, host) {
          const hello = await fetch("/upload", { method: "POST", signal: host.signal });
          if (!hello.ok) throw new Error("refus " + hello.status);
          const rec = new MediaRecorder(new MediaStream([feed.audio, feed.video]));
          let queue = Promise.resolve();
          rec.ondataavailable = (e) => {
            queue = queue.then(() => fetch("/upload", { method: "POST", body: e.data })).then((r) => {
              if (!r.ok) throw new Error("refus " + r.status);
              sent += e.data.size;
            }).catch(host.lost);
          };
          rec.start(200);
          return {
            stats: () => ({ sent }),
            close: async () => { await new Promise((r) => { rec.onstop = r; rec.stop(); }); await queue; },
          };
        },
      };
      const states = [];
      const d = openDelivery(driver, { audio, video: picture("#0000ff") }, { retry: () => 50, onChange: (s) => states.push(s) });
      await until(() => (d.stats?.sent ?? 0) > 5000, "morceaux envoyés");
      await d.close();
      await ctx.close();
      return { states, sent };
    })()`);
    const { states, sent } = got as { states: string[]; sent: number };
    expect(states).toEqual([
      "waiting",
      "opening",
      "waiting",
      "opening",
      "live",
      "closed",
    ]);
    const file = Buffer.concat(uploaded);
    // La fermeture a attendu le dernier morceau : rien n'est perdu.
    expect(file.length).toBe(sent);
    // L'en-tête d'un document EBML (RFC 8794, § 11.2.1).
    expect(file.subarray(0, 4).toString("hex")).toBe("1a45dfa3");
  }, 40_000);
});
