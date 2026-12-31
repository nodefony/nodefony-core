/**
 * Le pilote `embed` (ADR `0034-media-contrat.md`, D28) dans un vrai Chrome, de
 * bout en bout : la console ouvre la scène, la scène monte un lecteur d'une
 * AUTRE origine et capture son propre onglet, la console en reçoit l'image et
 * le son. Le lecteur est celui du second fournisseur (`clientMediaEmbedExample`) :
 * une page locale au son connu — rien ne sort de la machine.
 *
 * Chrome répond lui-même à la demande de partage
 * (`--auto-accept-this-tab-capture`) : ce que la personne lit et clique n'est
 * pas jugé ici.
 */
import { readFileSync } from "node:fs";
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

const SOURCES = fileURLToPath(
  new URL("../src/web/sources/index.ts", import.meta.url),
);
const EXAMPLE = fileURLToPath(
  new URL("./clientMediaEmbedExample.ts", import.meta.url),
);
const PLAYER = fileURLToPath(
  new URL("./benches/embed/player.html", import.meta.url),
);
const lookup = findChrome();
const runnable = lookup.path !== null;
if (!runnable && !lookup.required)
  console.warn(
    `\n⚠  lecteur embarqué : tests SAUTÉS, rien n'est vérifié — ${lookup.reason}.\n`,
  );
if (!runnable && lookup.required)
  describe("lecteur embarqué dans Chrome", () => {
    it(`Chrome est exigé (${CHROME_REQUIRED_ENV}=1)`, () => {
      expect.fail(lookup.reason);
    });
  });

const listen = (server: Server, host: string): Promise<number> =>
  new Promise((done) => {
    server.listen(0, host, () => {
      done((server.address() as AddressInfo).port);
    });
  });

/** La console du banc : le registre, un contexte audio, et de quoi cliquer « Démarrer » dans la scène. */
const SETUP = `
  const lib = await import("/sources.js");
  const { exampleEmbed } = await import("/example.js");
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (test, ms = 8000) => {
    const end = performance.now() + ms;
    while (!test()) {
      if (performance.now() > end) throw new Error("attente dépassée : " + test);
      await wait(20);
    }
  };
  const ctx = (window.benchCtx ??= new AudioContext());
  await ctx.resume();
  const stages = [];
  const open = window.open.bind(window);
  window.open = (...a) => {
    const w = open(...a);
    stages.push(w);
    return w;
  };
  const sources = lib.createSources(
    {
      context: ctx,
      element: () => { throw new Error("aucun élément ici"); },
      input: (i) => new MediaStreamAudioSourceNode(ctx, { mediaStream: i.stream }),
    },
    { embed: lib.embedDriver({ stageUrl: "/stage.html", providers: [exampleEmbed(PLAYER_URL)] }) },
  );
  await sources.types.embed.prepare();
  /** Le clic de la personne sur « Démarrer ». */
  const start = async (stage) => {
    await until(() => stage.document?.querySelector("button") != null);
    stage.document.querySelector("button").click();
  };
  const refusal = async (work) => {
    try { await work; return "ouverte"; }
    catch (e) { return e.reason + "/" + (e.detail ?? "-"); }
  };
  const done = () => { window.open = open; };
`;

describe.runIf(runnable)("lecteur embarqué dans Chrome", () => {
  let chrome: IHeadlessChrome;
  let server: Server;
  let other: Server;
  let setup = "";
  const audible = process.env.NODEFONY_CHROME_AUDIO;

  beforeAll(async () => {
    const files = new Map([
      ["/sources.js", await bundleEsm(SOURCES)],
      ["/example.js", await bundleEsm(EXAMPLE)],
    ]);
    // Le lecteur, sur une autre origine que la scène (`localhost` ≠ `127.0.0.1`) : un vrai cadre tiers.
    other = createServer((_req, res) => {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(readFileSync(PLAYER));
    });
    const playerUrl = `http://localhost:${String(await listen(other, "localhost"))}/player.html`;
    setup = `const PLAYER_URL = ${JSON.stringify(playerUrl)};${SETUP}`;
    server = createServer((req, res) => {
      const path = (req.url ?? "/").split("?")[0] ?? "/";
      if (path === "/bench.html" || path === "/stage.html") {
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end(
          path === "/bench.html"
            ? "<!doctype html><title>console</title>"
            : `<!doctype html><title>scène</title><style>html,body{height:100%;margin:0}</style><body><script type="module">
                import { mountEmbedStage } from "/sources.js";
                import { exampleEmbed } from "/example.js";
                window.stage = await mountEmbedStage({ providers: [exampleEmbed(${JSON.stringify(playerUrl)})] });
              </script>`,
        );
        return;
      }
      res.setHeader("content-type", "text/javascript");
      res.end(files.get(path) ?? "");
    });
    const port = await listen(server, "127.0.0.1");
    if (lookup.path === null) throw new Error(lookup.reason);
    // Un Chrome muet rend un onglet capturé muet (mesuré) : le son du faux
    // lecteur (−40 dBFS au plus) sort donc, le temps de l'essai.
    process.env.NODEFONY_CHROME_AUDIO = "1";
    chrome = await launchChrome(lookup.path, [
      "--auto-accept-this-tab-capture",
      // Un geste n'ouvre qu'une fenêtre ; ici plusieurs ouvertures se suivent sans geste neuf.
      "--disable-popup-blocking",
      "--autoplay-policy=no-user-gesture-required",
    ]);
    await openBenchPage(chrome, `http://127.0.0.1:${String(port)}`);
  }, 120_000);
  afterAll(async () => {
    if (audible === undefined) delete process.env.NODEFONY_CHROME_AUDIO;
    else process.env.NODEFONY_CHROME_AUDIO = audible;
    await chrome.close();
    await new Promise((done) => server.close(done));
    await new Promise((done) => other.close(done));
  });

  /** Les scènes encore ouvertes dans ce Chrome ; une fenêtre fermée quitte la liste un instant plus tard. */
  const stagesLeft = async (): Promise<number> => {
    for (let tries = 0; ; tries++) {
      const { targetInfos } = (await chrome.cdp(
        "Target.getTargets",
        {},
        "browser",
      )) as { targetInfos: { type: string; url: string }[] };
      const n = targetInfos.filter((i) => i.url.includes("/stage.html")).length;
      if (n === 0 || tries === 40) return n;
      await new Promise((r) => setTimeout(r, 50));
    }
  };

  it("la scène rend l'image du lecteur et son son, stéréo et au niveau exact ; la console le pilote ; fermer rend tout", async () => {
    const got = await chrome.evaluate<{
      kind: string;
      size: number[];
      frames: number;
      bar: boolean;
      fills: boolean;
      title: string;
      seek: boolean;
      paused: string;
      resumed: string;
      settings: MediaTrackSettings;
      rms: number[];
      left440: number;
      right440: number;
      closed: boolean;
      ended: string[];
      phase: string;
    }>(
      `(async () => {
        ${setup}
        const asked = sources.types.embed.open({ url: "https://player.example/v/abc", kind: "music" });
        await start(stages[0]);
        const source = await asked;
        const stage = stages[0];
        const track = source.image.screen.track;
        // Les images arrivent-elles ?
        const video = document.createElement("video");
        video.muted = true;
        video.srcObject = new MediaStream([track]);
        await video.play();
        let frames = 0;
        const count = () => { frames++; video.requestVideoFrameCallback(count); };
        video.requestVideoFrameCallback(count);
        // Le son : chaque canal à part.
        const split = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
        source.sound[0].node.connect(split);
        const ears = [0, 1].map((i) => {
          const a = new AnalyserNode(ctx, { fftSize: 32768 });
          split.connect(a, i);
          return a;
        });
        await wait(2500);
        const read = (a) => { const b = new Float32Array(a.fftSize); a.getFloatTimeDomainData(b); return b; };
        const db = (v) => 20 * Math.log10(Math.max(v, 1e-9));
        const rms = (b) => db(Math.sqrt(b.reduce((s, v) => s + v * v, 0) / b.length));
        /** L'amplitude d'une fréquence (Goertzel, fenêtre de Hann). */
        const tone = (b, hz) => {
          let re = 0, im = 0;
          for (let i = 0; i < b.length; i++) {
            const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / b.length);
            re += b[i] * w * Math.cos((2 * Math.PI * hz * i) / ctx.sampleRate);
            im += b[i] * w * Math.sin((2 * Math.PI * hz * i) / ctx.sampleRate);
          }
          return db((4 * Math.hypot(re, im)) / b.length);
        };
        const [l, r] = ears.map(read);
        const audio = stage.nodefonyEmbedStage.stream.getAudioTracks()[0];
        const seen = {
          kind: source.kind,
          size: [source.image.width, source.image.height],
          frames,
          bar: stage.document.querySelector("button") !== null,
          fills: stage.document.querySelector("iframe").clientHeight === stage.innerHeight,
          title: source.label,
          seek: source.controls.seek === null,
          settings: audio.getSettings(),
          rms: [rms(l), rms(r)],
          left440: tone(l, 440),
          right440: tone(r, 440),
        };
        source.controls.pause();
        await until(() => source.status.state === "paused");
        seen.paused = source.status.state;
        source.controls.play();
        await until(() => source.status.state === "playing");
        seen.resumed = source.status.state;
        const tracks = stage.nodefonyEmbedStage.stream.getTracks();
        await source.close();
        video.srcObject = null;
        split.disconnect();
        await until(() => stage.closed);
        seen.closed = stage.closed;
        seen.ended = tracks.map((t) => t.readyState);
        seen.phase = source.state.phase;
        done();
        return seen;
      })()`,
      40_000,
    );
    console.info("lecteur embarqué, de bout en bout :", got);
    expect(got.kind).toBe("music");
    expect(got.size[0]).toBeGreaterThan(300);
    expect(got.size[1]).toBeGreaterThan(200);
    // 2,5 s d'un lecteur qui bouge : bien plus qu'une image de temps en temps.
    expect(got.frames).toBeGreaterThan(25);
    expect([got.bar, got.fills]).toEqual([false, true]);
    expect([got.title, got.seek]).toEqual(["Exemple abc", true]);
    // Le son tel que le lecteur le rend : aucun traitement, deux canaux.
    expect(got.settings).toMatchObject({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 2,
    });
    // Sept sons à 0,001 par canal : −54,6 dBFS (un bip court s'y ajoute).
    for (const level of got.rms) {
      expect(level).toBeGreaterThan(-56);
      expect(level).toBeLessThan(-51);
    }
    // 440 Hz n'est qu'à gauche : à −60 dBFS là, absent à droite.
    expect(Math.abs(got.left440 + 60)).toBeLessThan(1.5);
    expect(got.right440).toBeLessThan(-95);
    expect([got.paused, got.resumed]).toEqual(["paused", "playing"]);
    expect([got.closed, got.phase]).toEqual([true, "closed"]);
    expect(got.ended).toEqual(["ended", "ended"]);
    expect(await stagesLeft()).toBe(0);
  }, 60_000);

  it("la scène fermée par la personne ferme la source ; fermée pendant la question, l'ouverture est refusée", async () => {
    const got = await chrome.evaluate<{
      during: string;
      phase: string;
      facts: string[];
    }>(
      `(async () => {
        ${setup}
        const first = sources.types.embed.open({ url: "https://player.example/v/a" });
        await until(() => stages[0].document?.querySelector("button") != null);
        stages[0].close();
        const during = await refusal(first);
        const asked = sources.types.embed.open({ url: "https://player.example/v/b" });
        await start(stages[1]);
        const source = await asked;
        const facts = [];
        source.onChange((f) => facts.push(f + ":" + source.state.phase));
        stages[1].close();
        await until(() => source.state.phase === "closed");
        done();
        return { during, phase: source.state.phase, facts };
      })()`,
      40_000,
    );
    expect(got).toEqual({
      during: "aborted/closed",
      phase: "closed",
      facts: ["state:closed"],
    });
    expect(await stagesLeft()).toBe(0);
  }, 60_000);

  it("dix ouvertures et fermetures : aucune fenêtre, aucune piste ne reste", async () => {
    const got = await chrome.evaluate<{ live: number; open: number }>(
      `(async () => {
        ${setup}
        const tracks = [];
        for (let i = 0; i < 10; i++) {
          const asked = sources.types.embed.open({ url: "https://player.example/v/n" + i });
          await start(stages[i]);
          const source = await asked;
          tracks.push(...stages[i].nodefonyEmbedStage.stream.getTracks());
          await source.close();
        }
        await until(() => stages.every((s) => s.closed));
        done();
        return {
          live: tracks.filter((t) => t.readyState === "live").length,
          open: stages.filter((s) => !s.closed).length,
        };
      })()`,
      90_000,
    );
    expect(got).toEqual({ live: 0, open: 0 });
    expect(await stagesLeft()).toBe(0);
  }, 120_000);
});
