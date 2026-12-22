/**
 * Le moteur de lecture dans un vrai Chrome sans écran (ADR
 * `0035-media-lecteur-generique.md`, étape 2, « fini quand ») : hls.js réel, MSE réel,
 * décodeur réel. Chaque capacité a son critère chiffré.
 *
 * DÉCOR
 * - Médias synthétiques générés par ffmpeg à chaque passage (0,6 s) : HLS en
 *   TS, vidéo H.264 **entrelacée en images entières** (`field_pic_flag = 0`,
 *   le cas de la plupart des flux diffusés), deux pistes son `fr` et `en`
 *   (`EXT-X-MEDIA`), segments de 2 s, image clé en tête de chacun.
 * - Un serveur HTTP local sert la page du banc (`127.0.0.1` : contexte
 *   sécurisé, exigé par WebCodecs), la
 *   VOD, un **direct** à fenêtre glissante tiré des mêmes segments, et sait
 *   provoquer des coupures (503) et des segments qui ne répondent jamais.
 * - Le moteur et hls.js, empaquetés par rolldown en une globale de la page.
 *
 * VIDÉO EN TRAMES SÉPARÉES (PAFF) — aucun encodeur libre n'en produit (x264
 * ne fait que du MBAFF), et la fixture `paff/field-pictures` est un extrait
 * tronqué que ffmpeg lui-même décode avec des erreurs : un refus de Chrome n'y
 * prouverait rien. Les cas PAFF lisent donc un extrait **réel, local, jamais
 * commité** (droits, ADR § a) désigné par {@link PAFF_SAMPLE_ENV} ; sans lui,
 * ils sont sautés et le disent.
 *
 * Ce fichier ne tourne que si Chrome est trouvé (`headlessChrome.ts`) et ffmpeg
 * présent ; `NODEFONY_CHROME_REQUIRED=1` fait d'une absence un échec.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LoadPolicy } from "hls.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  CHROME_REQUIRED_ENV,
  findChrome,
  launchChrome,
  type IHeadlessChrome,
} from "./headlessChrome";
import {
  judgeTime,
  watchMachine,
  type IMachineLoad,
  type IMachineMark,
  type IMachineWitness,
} from "./machineWitness";
import {
  LIVE_WINDOW,
  PAFF_SAMPLE_ENV,
  SEGMENT_S,
  accessUnits,
  bundleIife,
  codecOf,
  generate,
  hasFfmpeg,
  openBenchPage,
  serve,
  type IAccessUnit,
  type IBench,
  type IMedia,
} from "./playerBench";

// ───────────────────────── La page ─────────────────────────

/** Ce que la page rend à chaque relevé. */
interface ISnap {
  phase: string;
  engine: string | null;
  time: number;
  videoTime: number;
  frames: number;
  firstFrameMs: number | null;
  attempt: number;
  audioTracks: { id: string; lang: string }[];
  audioTrack: string | null;
  latency: number | null;
  liveEdge: number | null;
  error: { reason: string; detail: string } | null;
  mediaError: string | null;
  /**
   * `firstframe` : `ms` (du chargement à l'image, mesuré par le moteur) et
   * `time` (la position de la vidéo à cet instant) ; `retry` : `reason`,
   * `attempt` et `delayMs` (le délai que le lecteur s'est programmé).
   */
  events: {
    type: string;
    at: number;
    reason?: string;
    ms?: number;
    time?: number;
    attempt?: number;
    delayMs?: number;
  }[];
  now: number;
  /** Première image montrée, mesurée par la page seule depuis la création du lecteur (ms). */
  firstPresented: number | null;
  /** Création du lecteur, horloge de la page. */
  t0: number;
  /** Les étapes du premier chargement (ms depuis la création du lecteur). */
  steps: Record<string, number>;
}

/**
 * Une politique de relecture des manifestes d'un direct (`playlistLoadPolicy`
 * de hls.js, niveaux ET pistes son) : les 503 d'une source qui redémarre sont
 * réessayés, tenus ~15 s (0,5 + 1 + 2 + 4 + 4 + 4). hls.js ne réessaie pas un
 * 404 (`retryForHttpStatus`, 1.7.4). Un exemple de réglage d'application,
 * passé par `hlsConfig` : la lib n'en impose aucun.
 */
const LIVE_PLAYLIST_POLICY: LoadPolicy = {
  default: {
    maxTimeToFirstByteMs: 10_000,
    maxLoadTimeMs: 20_000,
    timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 },
    errorRetry: { maxNumRetry: 6, retryDelayMs: 500, maxRetryDelayMs: 4000 },
  },
};

/**
 * Le banc côté page : une `<video>` dans le document, un lecteur, ses
 * événements horodatés. Évalué une fois, après le moteur.
 */
const HARNESS = `
{
  // Le premier ajout de données au tampon (MSE), et sa fin : la frontière
  // entre ce que la lib et hls.js font (chercher, démultiplexer) et ce que
  // le navigateur fait ensuite (décoder, montrer).
  const append = SourceBuffer.prototype.appendBuffer;
  SourceBuffer.prototype.appendBuffer = function (data) {
    globalThis.bench?.step?.("append");
    this.addEventListener("updateend", () => globalThis.bench?.step?.("appended"), { once: true });
    return append.call(this, data);
  };
}
globalThis.bench = {
  steps: {}, step: null,
  player: null, video: null, events: [],
  start(options) {
    this.stop();
    const video = document.createElement("video");
    video.muted = true; video.playsInline = true; video.width = 320; video.height = 180;
    document.body.append(video);
    this.video = video; this.events = []; this.t0 = performance.now(); this.firstPresented = null;
    // Mesure indépendante du moteur : la première image montrée, vue par la page.
    video.requestVideoFrameCallback(() => { this.firstPresented = performance.now() - this.t0; });
    video.addEventListener("waiting", () => this.events.push({ type: "waiting", at: performance.now() }));
    // Les étapes du premier chargement, à l'horloge de la page depuis la création du lecteur.
    const steps = this.steps = {};
    const step = (name) => { steps[name] ??= Math.round(performance.now() - this.t0); };
    for (const name of ["loadedmetadata", "loadeddata", "canplay", "playing"]) video.addEventListener(name, () => step(name));
    this.step = step;
    const p = NodefonyPlayer.createPlayer(video, options);
    p.on("firstframe", (e) => this.events.push({ type: "firstframe", at: performance.now(), ms: e.ms, time: video.currentTime }));
    p.on("retry", (e) => this.events.push({ type: "retry", at: performance.now(), reason: e.cause.reason, attempt: e.attempt, delayMs: e.delayMs }));
    p.on("error", (e) => this.events.push({ type: "error", at: performance.now(), reason: e.reason }));
    this.player = p;
    return true;
  },
  stop() {
    this.player?.destroy(); this.player = null;
    this.video?.remove(); this.video = null;
    this.audio?.ctx.close(); this.audio = null;
    return true;
  },
  // Le son réellement rendu : la vidéo passe par Web Audio, un analyseur relève
  // la fréquence dominante (les pistes de la fixture sont deux sinus purs).
  audio: null,
  listen() {
    const ctx = new AudioContext();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 8192;
    analyser.smoothingTimeConstant = 0;
    const silent = ctx.createGain();
    silent.gain.value = 0;
    ctx.createMediaElementSource(this.video).connect(analyser);
    analyser.connect(silent).connect(ctx.destination);
    this.video.muted = false;
    this.audio = { ctx, analyser };
    return ctx.resume().then(() => true);
  },
  pitch() {
    if (this.audio === null) return null;
    const { ctx, analyser } = this.audio;
    const db = new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(db);
    let peak = 0;
    for (let i = 1; i < db.length; i++) if (db[i] > db[peak]) peak = i;
    return db[peak] < -80 ? null : Math.round((peak * ctx.sampleRate) / analyser.fftSize);
  },
  snap() {
    const p = this.player, v = this.video, s = p.state;
    const q = v.getVideoPlaybackQuality();
    const seekable = v.seekable;
    return {
      phase: s.phase, engine: s.engine, time: s.currentTime, videoTime: v.currentTime,
      frames: q.totalVideoFrames, firstFrameMs: s.firstFrameMs, attempt: s.attempt,
      audioTracks: s.audioTracks.map((t) => ({ id: t.id, lang: t.lang })), audioTrack: s.audioTrack,
      latency: s.latency,
      liveEdge: seekable.length > 0 ? seekable.end(seekable.length - 1) : null,
      error: s.error && { reason: s.error.reason, detail: s.error.detail },
      mediaError: v.error ? v.error.code + " " + v.error.message : null,
      events: this.events, now: performance.now(), firstPresented: this.firstPresented, t0: this.t0,
      steps: this.steps,
    };
  },
};
true;
`;

/** Décode des images codées par WebCodecs, décodeur logiciel demandé (ADR, e). */
async function pageDecode(arg: {
  codec: string;
  chunks: { b64: string; key: boolean; ts: number; dur: number }[];
}): Promise<{ supported: boolean; outputs: number; error: string | null }> {
  const config: VideoDecoderConfig = {
    codec: arg.codec,
    hardwareAcceleration: "prefer-software",
  };
  const support = await VideoDecoder.isConfigSupported(config);
  if (support.supported !== true)
    return { supported: false, outputs: 0, error: null };
  let outputs = 0;
  let error: string | null = null;
  const decoder = new VideoDecoder({
    output: (frame) => {
      outputs++;
      frame.close();
    },
    error: (e) => {
      error = `${e.name}: ${e.message}`;
    },
  });
  decoder.configure(config);
  for (const c of arg.chunks) {
    if (decoder.state === "closed" || error !== null) break;
    const data = Uint8Array.from(atob(c.b64), (ch) => ch.charCodeAt(0));
    // Un refus (image clé non IDR, flux non pris en charge) est une MESURE.
    try {
      decoder.decode(
        new EncodedVideoChunk({
          type: c.key ? "key" : "delta",
          timestamp: c.ts,
          duration: c.dur,
          data,
        }),
      );
    } catch (e) {
      error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    }
  }
  try {
    await decoder.flush();
  } catch (e) {
    error ??= String(e);
  }
  if (decoder.state !== "closed") decoder.close();
  return { supported: true, outputs, error };
}

/** Les images codées, à partir de la première image clé ; `merge` : deux par deux (trames fusionnées). */
function chunksOf(
  units: readonly IAccessUnit[],
  merge: boolean,
  count: number,
  start = units.findIndex((u) => u.key),
) {
  const from = start;
  const kept = units.slice(Math.max(0, from), Math.max(0, from) + count);
  const groups: IAccessUnit[][] = [];
  for (let i = 0; i < kept.length; i += merge ? 2 : 1)
    groups.push(kept.slice(i, i + (merge ? 2 : 1)));
  const dur = merge ? 40_000 : 20_000;
  return groups.map((g, i) => ({
    b64: Buffer.concat(g.map((u) => u.data)).toString("base64"),
    key: g.some((u) => u.key),
    ts: i * dur,
    dur,
  }));
}

// ───────────────────────── La suite ─────────────────────────

const lookup = findChrome();
const ffmpegHere = hasFfmpeg();
const paffSource = process.env[PAFF_SAMPLE_ENV] ?? null;
// Un chemin donné mais introuvable est une erreur de saisie : la dire en clair,
// plutôt que de laisser ffmpeg échouer au milieu de la génération.
if (paffSource !== null && !existsSync(paffSource))
  throw new Error(
    `${PAFF_SAMPLE_ENV}=${paffSource} : fichier introuvable — donner le chemin d'un extrait réel en trames séparées (TS ou tout ce que ffmpeg lit).`,
  );
const runnable = lookup.path !== null && ffmpegHere;
const why = lookup.path === null ? lookup.reason : "ffmpeg introuvable";

if (!runnable && !lookup.required)
  console.warn(
    `\n⚠  Lecteur au banc Chrome : tests SAUTÉS, la lecture réelle n'est PAS vérifiée — ${why}.\n`,
  );
if (runnable && paffSource === null)
  console.warn(
    `\n⚠  Lecteur au banc Chrome : cas PAFF SAUTÉS — ${PAFF_SAMPLE_ENV} ne désigne aucun extrait réel en trames séparées.\n`,
  );

if (!runnable && lookup.required)
  describe("lecteur au banc Chrome", () => {
    it(`Chrome et ffmpeg sont exigés (${CHROME_REQUIRED_ENV}=1)`, () => {
      expect.fail(why);
    });
  });

describe.skipIf(!runnable)(
  runnable
    ? "lecteur au banc Chrome (Chrome sans écran, hls.js réel)"
    : `lecteur au banc Chrome — SAUTÉ : ${why}`,
  () => {
    let chrome: IHeadlessChrome | null = null;
    let bench: IBench | null = null;
    let media: IMedia | null = null;
    let workdir = "";
    let machine: IMachineWitness | null = null;
    const measures: string[] = [];

    /**
     * La patience du banc : jusqu'où il attend ce qui DOIT arriver (une image,
     * un événement) avant de conclure que cela n'arrivera pas. Ce n'est pas un
     * critère : les critères de temps sont tenus à part, par `judgeTime`,
     * quand la machine était libre (`machineWitness.ts`).
     */
    const PATIENCE_MS = 30_000;
    /** Le délai d'un test : plusieurs attentes de suite. */
    const LONG = { timeout: 180_000 };
    const witness = (): IMachineWitness => {
      if (machine === null) throw new Error("témoin de charge absent");
      return machine;
    };
    /** Le début d'une mesure de temps. */
    const mark = (): Promise<IMachineMark> => witness().mark();
    /** Ce que la machine a refusé au banc depuis `from`. */
    const loadSince = (from: IMachineMark): Promise<IMachineLoad> =>
      witness().since(from);

    const page = <T>(expression: string, timeoutMs?: number): Promise<T> => {
      if (chrome === null) throw new Error("Chrome n'est pas lancé");
      return chrome.evaluate<T>(expression, timeoutMs);
    };
    const inPage = <A, R>(
      fn: (arg: A) => Promise<R>,
      arg: A,
      timeoutMs?: number,
    ): Promise<R> =>
      page<R>(`(${fn.toString()})(${JSON.stringify(arg)})`, timeoutMs);
    const url = (path: string): string => `${bench?.origin ?? ""}${path}`;
    const start = (options: Record<string, unknown>): Promise<boolean> =>
      page<boolean>(`bench.start(${JSON.stringify(options)})`);
    const call = (expression: string): Promise<unknown> =>
      page(`(() => { bench.player.${expression}; return true; })()`);
    const snap = (): Promise<ISnap> => page<ISnap>("bench.snap()");
    const sleep = (ms: number) =>
      new Promise((resolve) => setTimeout(resolve, ms));
    /** Relève l'état jusqu'à ce que `ok` soit vrai ; échoue avec le dernier relevé. */
    const until = async (
      what: string,
      ok: (s: ISnap) => boolean,
      timeoutMs: number,
    ): Promise<ISnap> => {
      const end = Date.now() + timeoutMs;
      let last = await snap();
      while (!ok(last)) {
        if (Date.now() > end)
          throw new Error(
            `${what} : pas atteint en ${timeoutMs} ms — ${JSON.stringify({ ...last, events: last.events.slice(-6) })}`,
          );
        await sleep(100);
        last = await snap();
      }
      return last;
    };
    /**
     * Les images avancent : `n` de plus, et la position avec. Attendu, pas
     * compté sur une durée : un débit d'images compté à l'horloge mesurerait
     * la machine.
     */
    const advancing = async (n = 10): Promise<boolean> => {
      const a = await snap();
      await until(
        `${n} images de plus`,
        (b) => b.frames - a.frames >= n && b.videoTime > a.videoTime,
        PATIENCE_MS,
      );
      return true;
    };
    const measure = (line: string) => measures.push(line);
    /** Attend la fréquence dominante voulue (± 20 Hz, après `bench.listen()`) ; rend le délai, en ms. */
    const hear = async (
      hz: number,
      timeoutMs = PATIENCE_MS,
    ): Promise<number> => {
      const t0 = Date.now();
      let last: number | null = null;
      while (Date.now() - t0 < timeoutMs) {
        last = await page<number | null>("bench.pitch()");
        if (last !== null && Math.abs(last - hz) <= 20) return Date.now() - t0;
        await sleep(50);
      }
      throw new Error(
        `${hz} Hz jamais entendu en ${timeoutMs} ms (dernier relevé : ${last} Hz)`,
      );
    };
    /** Le temps jusqu'à l'image du dernier chargement, mesuré par le moteur (ms). */
    const lastFirstFrame = (x: ISnap): number =>
      x.events.findLast((e) => e.type === "firstframe")?.ms ?? Number.NaN;
    /**
     * La première image : ≤ 3 s, et la mesure du moteur contrôlée contre celle
     * de la page seule — deux critères de temps, tenus quand la machine était
     * libre pendant le chargement.
     */
    const checkedFirstFrame = (
      what: string,
      x: ISnap,
      load: IMachineLoad,
    ): string => {
      expect(x.firstPresented).not.toBeNull();
      judgeTime(
        `${what}, première image`,
        x.firstFrameMs ?? Number.NaN,
        3000,
        load,
      );
      const judged = judgeTime(
        `${what}, écart entre la mesure du moteur et celle de la page`,
        Math.abs((x.firstPresented ?? 0) - (x.firstFrameMs ?? 0)),
        100,
        load,
      );
      return `${x.firstFrameMs} ms (page seule : ${x.firstPresented?.toFixed(0)} ms) — ${judged}`;
    };

    beforeAll(async () => {
      workdir = mkdtempSync(join(tmpdir(), "nodefony-player-"));
      media = generate(workdir, paffSource);
      bench = await serve(workdir);
      const code = await bundleIife(
        fileURLToPath(
          new URL("../src/web/player/index.ts", import.meta.url),
        ),
        "NodefonyPlayer",
      );
      chrome = await launchChrome(lookup.path ?? "", [
        "--autoplay-policy=no-user-gesture-required",
      ]);
      await openBenchPage(chrome, bench.origin);
      await page(code);
      await page(HARNESS);
      machine = await watchMachine(chrome, "Lecteur au banc Chrome");
    }, 120_000);

    beforeEach(async () => {
      if (bench !== null) {
        bench.fault = null;
        bench.log.length = 0;
      }
      if (chrome !== null) await page("bench.stop()");
    });

    afterAll(async () => {
      await machine?.close();
      await chrome?.close();
      await bench?.close();
      if (workdir !== "") rmSync(workdir, { recursive: true, force: true });
      if (measures.length > 0)
        console.log(
          `\nLecteur au banc Chrome — mesures :\n  ${measures.join("\n  ")}\n`,
        );
    });

    // Tampon court : les coupures ne se cachent pas derrière 30 s de tampon.
    const SHORT_BUFFER = {
      maxBufferLength: 4,
      maxMaxBufferLength: 6,
      backBufferLength: 4,
    };

    it(
      "VOD, images entières entrelacées : première image ≤ 3 s, la lecture avance",
      LONG,
      async () => {
        const from = await mark();
        await start({ source: { url: url("/vod/master.m3u8"), live: false } });
        const s = await until(
          "première image",
          (x) => x.firstFrameMs !== null && x.firstPresented !== null,
          PATIENCE_MS,
        );
        const load = await loadSince(from);
        expect(s.engine).toBe("hlsjs");
        measure(
          `VOD — première image : ${checkedFirstFrame("VOD", s, load)} ; données au tampon à ${s.steps.appended} ms, le reste au navigateur`,
        );
        expect(await advancing()).toBe(true);
        expect((await snap()).error).toBeNull();
      },
    );

    it(
      "direct : première image ≤ 3 s, retard connu, retour au direct",
      LONG,
      async () => {
        bench?.restartLive();
        const from = await mark();
        await start({ source: { url: url("/live/master.m3u8"), live: true } });
        const s = await until(
          "première image",
          (x) => x.firstFrameMs !== null && x.firstPresented !== null,
          PATIENCE_MS,
        );
        const first = checkedFirstFrame("direct", s, await loadSince(from));
        expect(await advancing()).toBe(true);
        const t = await until(
          "retard connu",
          (x) => x.latency !== null && x.latency > 0,
          PATIENCE_MS,
        );
        expect(t.latency).toBeLessThan(LIVE_WINDOW * SEGMENT_S + SEGMENT_S);
        await call("seekToLive()");
        const edge = await snap();
        expect(edge.liveEdge).not.toBeNull();
        expect(Math.abs((edge.liveEdge ?? 0) - edge.videoTime)).toBeLessThan(
          LIVE_WINDOW * SEGMENT_S,
        );
        measure(
          `direct — première image : ${first}, retard : ${t.latency?.toFixed(1)} s`,
        );
      },
    );

    it(
      "direct en pause 10 s (limite de retard 6 s) : sans différé, la reprise saute au direct ; avec, elle repart où l'image s'était arrêtée",
      LONG,
      async () => {
        // Limite de retard : 3 segments de 2 s ; tampon court hors différé.
        const hlsConfig = {
          liveSyncDurationCount: 2,
          liveMaxLatencyDurationCount: 3,
          maxBufferLength: 4,
        };
        /** Le saut de position entre la pause et 3 s après la reprise. */
        const pauseResume = async (
          timeshift: number,
        ): Promise<{ moved: number; played: number; load: IMachineLoad }> => {
          bench?.restartLive();
          await start({
            source: { url: url("/live/master.m3u8"), live: true },
            hlsConfig,
            timeshift,
          });
          await until(
            "première image",
            (x) => x.firstFrameMs !== null,
            PATIENCE_MS,
          );
          expect(await advancing()).toBe(true);
          await call("pause()");
          const paused = (await snap()).videoTime;
          await sleep(10_000);
          // L'image est restée là où la pause l'a arrêtée.
          expect((await snap()).videoTime).toBeCloseTo(paused, 1);
          const from = await mark();
          const resumed = (await snap()).now;
          await call("play()");
          await sleep(3000);
          const after = await snap();
          expect(after.error).toBeNull();
          return {
            moved: after.videoTime - paused,
            // Le temps réellement écoulé depuis la reprise, à l'horloge de la page.
            played: (after.now - resumed) / 1000,
            load: await loadSince(from),
          };
        };
        const jumped = await pauseResume(0);
        // Le saut au direct : bien plus que le temps joué depuis la reprise.
        expect(jumped.moved).toBeGreaterThan(8);
        expect(jumped.moved - jumped.played).toBeGreaterThan(5);
        const shifted = await pauseResume(30);
        // Reparti d'où l'image s'était arrêtée : la position n'a pas avancé de
        // plus que le temps écoulé depuis (jugé sur ce temps mesuré, pas sur
        // les 3 s demandées : une minuterie en retard n'est pas un saut).
        expect(shifted.moved).toBeGreaterThan(0);
        expect(shifted.moved).toBeLessThan(shifted.played + 0.5);
        // Et la lecture a repris à sa vitesse : un critère de temps réel.
        const judged = judgeTime(
          "direct en pause, avec différé : temps joué manquant après la reprise",
          (shifted.played - shifted.moved) * 1000,
          1500,
          shifted.load,
        );
        expect(await advancing()).toBe(true);
        measure(
          `direct en pause 10 s — reprise : +${jumped.moved.toFixed(1)} s sans différé (${jumped.played.toFixed(1)} s écoulées), +${shifted.moved.toFixed(1)} s avec (${shifted.played.toFixed(1)} s écoulées) — ${judged}`,
        );
      },
    );

    it(
      "pistes son : fr par défaut, bascule à chaud en en — le son change, l'image continue, aucun rechargement",
      LONG,
      async () => {
        await start({
          source: { url: url("/vod/master.m3u8"), live: false },
          audioLang: "fr",
        });
        const s = await until(
          "pistes et première image",
          (x) => x.firstFrameMs !== null && x.audioTrack !== null,
          PATIENCE_MS,
        );
        expect(s.audioTracks.map((t) => t.lang)).toEqual(["fr", "en"]);
        expect(s.audioTracks.find((t) => t.id === s.audioTrack)?.lang).toBe(
          "fr",
        );
        expect(await page<boolean>("bench.listen()")).toBe(true);
        await hear(440);
        await sleep(1000);
        const before = await snap();
        const from = await mark();
        await call(`setAudioTrack("en")`);
        const heardMs = await hear(880);
        const load = await loadSince(from);
        const after = await until(
          "piste en annoncée",
          (x) =>
            x.audioTracks.find((t) => t.id === x.audioTrack)?.lang === "en",
          PATIENCE_MS,
        );
        // À chaud : aucun nouveau chargement, l'image n'est pas repartie de zéro.
        expect(
          after.events.filter((e) => e.type === "firstframe"),
        ).toHaveLength(1);
        expect(after.frames).toBeGreaterThan(before.frames);
        expect(after.videoTime).toBeGreaterThan(before.videoTime);
        expect(after.attempt).toBe(0);
        expect(await advancing()).toBe(true);
        const stalls = after.events.filter(
          (e) => e.type === "waiting" && e.at > before.now,
        ).length;
        const judged = judgeTime(
          "piste son fr → en à chaud : 880 Hz entendu",
          heardMs,
          3000,
          load,
        );
        measure(
          `piste son fr → en à chaud : 880 Hz entendu en ${heardMs} ms, image continue (${after.frames - before.frames} images, ${stalls} attente(s)) — ${judged}`,
        );
      },
    );

    it(
      "direct : retour à chaud sur une langue déjà écoutée, sortie de la fenêtre — le son revient, l'image ne s'arrête pas",
      LONG,
      async () => {
        bench?.restartLive();
        await start({
          source: { url: url("/live/master.m3u8"), live: true },
          audioLang: "fr",
        });
        await until(
          "pistes et première image",
          (x) => x.firstFrameMs !== null && x.audioTrack !== null,
          PATIENCE_MS,
        );
        expect(await page<boolean>("bench.listen()")).toBe(true);
        await hear(440);
        await call(`setAudioTrack("en")`);
        await hear(880);
        // La liste `fr` que hls.js a gardée ne recouvre plus la fenêtre du direct.
        await sleep((LIVE_WINDOW + 1) * SEGMENT_S * 1000);
        const before = await snap();
        const from = await mark();
        await call(`setAudioTrack("fr")`);
        const heardMs = await hear(440);
        const load = await loadSince(from);
        expect(await advancing()).toBe(true);
        const after = await snap();
        expect(
          after.events.filter((e) => e.type === "firstframe"),
        ).toHaveLength(1);
        expect(after.attempt).toBe(0);
        const judged = judgeTime(
          "direct, retour sur fr : 440 Hz entendu",
          heardMs,
          3000,
          load,
        );
        const stalls = after.events.filter(
          (e) => e.type === "waiting" && e.at > before.now,
        ).length;
        measure(
          `direct, retour sur fr après ${(LIVE_WINDOW + 1) * SEGMENT_S} s en en : 440 Hz entendu en ${heardMs} ms, ${stalls} attente(s) — ${judged}`,
        );
      },
    );

    it(
      "déplacements dans la VOD réparée : 5 sur 5 arrivés à ±0,5 s, segment d'arrivée demandé avec `at`",
      LONG,
      async () => {
        await start({
          source: { url: url("/vod/master.m3u8"), live: false, entry: true },
          hlsConfig: SHORT_BUFFER,
        });
        await until(
          "première image",
          (x) => x.firstFrameMs !== null,
          PATIENCE_MS,
        );
        const targets = [20.5, 6.25, 25.9, 1.1, 14.0];
        const times: number[] = [];
        let landed = 0;
        const from = await mark();
        for (const target of targets) {
          const before = (await snap()).events.filter(
            (e) => e.type === "firstframe",
          ).length;
          await call(`seek(${target})`);
          const s = await until(
            `image après déplacement à ${target}`,
            (x) =>
              x.events.filter((e) => e.type === "firstframe").length > before,
            PATIENCE_MS,
          );
          times.push(lastFirstFrame(s));
          // La position À L'INSTANT de l'image d'arrivée, relevée par la page :
          // celle d'un relevé fait plus tard aurait avancé avec la lecture.
          const at =
            s.events.findLast((e) => e.type === "firstframe")?.time ??
            Number.NaN;
          if (Math.abs(at - target) <= 0.5) landed++;
          const sn = Math.floor(target / SEGMENT_S);
          const ms = Math.round((target - sn * SEGMENT_S) * 1000);
          expect(bench?.log).toContain(`/vod/video/${sn}.ts?entry=1&at=${ms}`);
        }
        const load = await loadSince(from);
        // Les pistes son ne reçoivent jamais la demande de réparation.
        expect(bench?.log.filter((l) => /\/(fr|en)\/.*entry=/.test(l))).toEqual(
          [],
        );
        expect(landed).toBe(targets.length);
        const judged = judgeTime(
          "déplacements : la plus longue attente de l'image",
          Math.max(...times),
          3000,
          load,
        );
        measure(
          `déplacements : ${landed}/${targets.length} arrivés, ${Math.min(...times)}–${Math.max(...times)} ms — ${judged}`,
        );
      },
    );

    it(
      "coupure provoquée (segments en 503 jusqu'à la 2e relance refusée) : relances `network` aux délais programmés, reprise à la position dès que le serveur répond, image ≤ 3 s après la relance",
      LONG,
      async () => {
        await start({
          source: { url: url("/vod/master.m3u8"), live: false },
          hlsConfig: {
            ...SHORT_BUFFER,
            // Un 503 est une réponse : seuls les réessais comptent ici. Les
            // délais de garde restent ceux de hls.js (10 s, 120 s) — plus
            // courts, une machine lente ferait une panne de plus, que le
            // serveur n'a pas provoquée.
            fragLoadPolicy: {
              default: {
                maxTimeToFirstByteMs: 10_000,
                maxLoadTimeMs: 120_000,
                timeoutRetry: {
                  maxNumRetry: 0,
                  retryDelayMs: 0,
                  maxRetryDelayMs: 0,
                },
                errorRetry: {
                  maxNumRetry: 1,
                  retryDelayMs: 200,
                  maxRetryDelayMs: 200,
                },
              },
            },
          },
        });
        await until(
          "première image",
          (x) => x.firstFrameMs !== null,
          PATIENCE_MS,
        );
        expect(await advancing(25)).toBe(true);
        // (Dans les deux premières secondes : là où une vidéo vidée, qui lit
        // 0, effaçait l'instant de reprise — `clientMediaPlayer.test.ts`.)
        const position = (await snap()).videoTime;
        const retriesOf = (x: ISnap) =>
          x.events.filter((e) => e.type === "retry");
        // La coupure dure ce que le lecteur en FAIT, pas un temps d'horloge :
        // jusqu'à ce que deux de ses relances aient été refusées. Bornée à
        // l'horloge (4 s), une machine lente y logeait une, deux ou cinq
        // relances, et le temps de reprise mesurait la machine.
        if (bench !== null) bench.fault = { kind: "503", until: Infinity };
        await until(
          "deux relances refusées",
          (x) => retriesOf(x).length >= 2,
          PATIENCE_MS,
        );
        // (La marque d'abord : sa sonde ne joue pas pendant la reprise.)
        const from = await mark();
        if (bench !== null) bench.fault = null;
        const lifted = bench?.log.length ?? 0;
        const back = await until(
          "reprise après la coupure",
          (x) => x.events.filter((e) => e.type === "firstframe").length >= 2,
          PATIENCE_MS,
        );
        const load = await loadSince(from);
        const retries = retriesOf(back);
        const last = retries.at(-1);
        const frame = back.events.findLast((e) => e.type === "firstframe");
        // Ce que le lecteur DÉCIDE, jugé quelle que soit la machine :
        // des relances `network`, numérotées, chacune au délai programmé…
        expect(retries.map((e) => e.reason)).toEqual(
          retries.map(() => "network"),
        );
        expect(retries.map((e) => [e.attempt, e.delayMs])).toEqual(
          retries.map((_, i) => [i + 1, 1000 * (i + 1)]),
        );
        // … aucune de plus une fois le serveur revenu : au plus UNE relance
        // (un manifeste maître) part après la fin de la coupure, et elle aboutit…
        expect(
          (bench?.log.slice(lifted) ?? []).filter(
            (p) => p === "/vod/master.m3u8",
          ).length,
        ).toBeLessThanOrEqual(1);
        expect(back.error).toBeNull();
        // … à la position d'avant la coupure, pas au début.
        expect(frame?.time ?? Number.NaN).toBeGreaterThanOrEqual(
          position - 0.5,
        );
        expect(await advancing()).toBe(true);
        // Le temps réel : de la dernière relance annoncée à l'image, le délai
        // programmé puis une première image (≤ 3 s, le critère d'un départ).
        const waited = (frame?.at ?? Number.NaN) - (last?.at ?? Number.NaN);
        const judged = judgeTime(
          "coupure 503 : image après la relance qui aboutit",
          frame?.ms ?? Number.NaN,
          3000,
          load,
        );
        measure(
          `coupure 503 : ${retries.length} relances refusées (délais ${retries.map((e) => e.delayMs).join(", ")} ms), image ${Math.round(waited)} ms après la dernière (dont ${last?.delayMs} ms programmés, ${frame?.ms} ms de chargement) — ${judged}`,
        );
      },
    );

    it(
      "direct relancé (le Pi relance ffmpeg : manifestes du direct, image ET pistes son, en 503 pendant 4 s) : avec `LIVE_PLAYLIST_POLICY`, hls.js les redemande sans erreur fatale et la lecture avance",
      LONG,
      async () => {
        bench?.restartLive();
        await start({
          source: { url: url("/live/master.m3u8"), live: true },
          hlsConfig: { playlistLoadPolicy: LIVE_PLAYLIST_POLICY },
        });
        await until(
          "première image",
          (x) => x.firstFrameMs !== null,
          PATIENCE_MS,
        );
        const before = (await snap()).events.length;
        const logged = bench?.log.length ?? 0;
        if (bench !== null)
          bench.fault = {
            kind: "playlist503",
            until: performance.now() + 4000,
          };
        await sleep(4000);
        // Redemandés pendant le refus : le test ne passe pas à vide.
        const asked = (bench?.log.slice(logged) ?? []).filter((p) =>
          /^\/live\/\w+\/index\.m3u8/.test(p),
        ).length;
        if (bench !== null) bench.fault = null;
        // La lecture repart : au plus le dernier délai de réessai (4 s) et un segment.
        const back = performance.now();
        const moving = await advancing(5);
        const backMs = Math.round(performance.now() - back);
        const fatal = (await snap()).events
          .slice(before)
          .filter((e) => e.type === "retry" || e.type === "error");
        expect(asked).toBeGreaterThanOrEqual(2);
        expect(fatal).toEqual([]);
        expect(moving).toBe(true);
        measure(
          `direct relancé 4 s (503) : ${asked} manifestes redemandés pendant le refus, ${fatal.length} erreur fatale, lecture repartie ${backMs} ms après`,
        );
      },
    );

    it(
      "flux qui se fige sans erreur (segments sans réponse) : `stalled` signalé, puis reprise",
      LONG,
      async () => {
        const stallMs = 3000;
        // La panne est armée AVANT la lecture, à partir du 2e segment : le
        // lecteur n'a jamais plus d'un segment (2 s) en tampon. Armée après la
        // première image, elle laissait jouer jusqu'à 10 s de tampon sous
        // charge — assez pour que Chrome sans écran, qui cessait alors de
        // présenter les images, fasse parler la règle « le temps avance sans
        // image » (`no-picture`, même seuil) avant `stalled`. Ici, ce temps
        // sans image est borné à 2 s < `stallMs`.
        if (bench !== null)
          bench.fault = {
            kind: "hang",
            until: performance.now() + 60_000,
            fromSegment: 1,
          };
        await start({
          source: { url: url("/vod/master.m3u8"), live: false },
          stallMs,
          hlsConfig: {
            ...SHORT_BUFFER,
            // hls.js attendrait 60 s : seul le chien de garde peut parler.
            fragLoadPolicy: {
              default: {
                maxTimeToFirstByteMs: 60_000,
                maxLoadTimeMs: 60_000,
                timeoutRetry: {
                  maxNumRetry: 0,
                  retryDelayMs: 0,
                  maxRetryDelayMs: 0,
                },
                errorRetry: {
                  maxNumRetry: 0,
                  retryDelayMs: 0,
                  maxRetryDelayMs: 0,
                },
              },
            },
          },
        });
        await until(
          "première image",
          (x) => x.firstFrameMs !== null,
          PATIENCE_MS,
        );
        const from = await mark();
        const s = await until(
          "`stalled`",
          (x) =>
            x.events.some((e) => e.type === "retry" && e.reason === "stalled"),
          PATIENCE_MS,
        );
        const load = await loadSince(from);
        // Depuis la dernière attente de la vidéo (tampon vidé) jusqu'au signal.
        const retryAt =
          s.events.find((e) => e.type === "retry")?.at ?? Number.NaN;
        const waitedAt =
          s.events.findLast((e) => e.type === "waiting" && e.at <= retryAt)
            ?.at ?? Number.NaN;
        const signalMs = Math.round(retryAt - waitedAt);
        if (bench !== null) bench.fault = null;
        const back = await until(
          "reprise",
          (x) => x.events.filter((e) => e.type === "firstframe").length >= 2,
          PATIENCE_MS,
        );
        expect(s.mediaError).toBeNull();
        expect(back.error).toBeNull();
        expect(await advancing()).toBe(true);
        // Jamais avant le seuil : une minuterie ne sonne pas en avance.
        expect(signalMs).toBeGreaterThanOrEqual(stallMs - 100);
        // Le seuil, plus au plus une seconde de chien de garde et une marge :
        // un critère de temps réel.
        const judged = judgeTime(
          "flux figé : `stalled` signalé après la dernière attente",
          signalMs,
          stallMs + 1500,
          load,
        );
        measure(
          `flux figé sans erreur : signalé ${signalMs} ms après la première attente (seuil ${stallMs} ms) — ${judged}`,
        );
      },
    );

    it(
      "`probePaff` sur le témoin en images entières : `native`",
      LONG,
      async () => {
        const verdict = await page<string>(
          `NodefonyPlayer.probePaff(${JSON.stringify({
            init: url("/sample/frame-init.mp4"),
            segment: url("/sample/frame-seg.m4s"),
            mime: `video/mp4; codecs="${media?.frameSample.codec ?? ""}"`,
          })})`,
        );
        expect(verdict).toBe("native");
      },
    );

    it(
      "WebCodecs, témoin en images entières : le banc décode (contrôle du test e)",
      LONG,
      async () => {
        const units = accessUnits(media?.frameAnnexB ?? Buffer.alloc(0));
        const r = await inPage(pageDecode, {
          codec: codecOf(media?.frameAnnexB ?? Buffer.alloc(0)),
          chunks: chunksOf(units, false, 25),
        });
        expect(r.supported).toBe(true);
        expect(r.error).toBeNull();
        expect(r.outputs).toBe(25);
      },
    );

    it(
      "WebCodecs, témoin entrelacé en images entières, départ sur une image I NON IDR : mesure",
      LONG,
      async () => {
        // Sépare les deux causes possibles d'un refus du PAFF : l'absence
        // d'IDR au départ (crbug 424836493), ou les trames séparées.
        const annexB = media?.openGopAnnexB ?? Buffer.alloc(0);
        const units = accessUnits(annexB);
        const nonIdr = units.findIndex((u) => u.key && !u.idr);
        expect(nonIdr).toBeGreaterThan(0);
        const r = await inPage(pageDecode, {
          codec: codecOf(annexB),
          chunks: chunksOf(units, false, 25, nonIdr),
        });
        expect(r.supported).toBe(true);
        measure(
          `WebCodecs témoin, départ non IDR : ${r.outputs}/25 ${r.error ?? ""}`,
        );
      },
    );

    describe.skipIf(paffSource === null)(
      paffSource === null
        ? `PAFF — SAUTÉ : ${PAFF_SAMPLE_ENV} absent`
        : "PAFF — extrait réel en trames séparées",
      () => {
        it(
          "`probePaff` : le verdict de ce Chrome (ADR, a : `none` mesuré le 2026-12-06)",
          LONG,
          async () => {
            const verdict = await page<string>(
              `NodefonyPlayer.probePaff(${JSON.stringify({
                init: url("/sample/paff-init.mp4"),
                segment: url("/sample/paff-seg.m4s"),
                mime: `video/mp4; codecs="${media?.paff?.codec ?? ""}"`,
              })})`,
            );
            measure(`probePaff sur l'extrait PAFF : ${verdict}`);
            // Le jour où Chrome lit le PAFF, ce test rougit : c'est une nouvelle, à porter à l'ADR.
            expect(verdict).toBe("none");
          },
        );

        it(
          "lecture du PAFF par hls.js : erreur codée en moins de 8 s, jamais d'attente sans fin",
          LONG,
          async () => {
            await start({
              source: { url: url("/paff/index.m3u8"), live: false },
              retries: 0,
              firstFrameMs: 5000,
            });
            const s = await until(
              "erreur codée",
              (x) => x.error !== null,
              8000,
            );
            expect(["decode", "no-picture"]).toContain(s.error?.reason);
            measure(
              `lecture PAFF : ${s.error?.reason} (${s.error?.detail}) en ${Math.round((s.events.find((e) => e.type === "error")?.at ?? Number.NaN) - s.t0)} ms depuis la création du lecteur`,
            );
          },
        );

        it(
          "WebCodecs logiciel sur le PAFF, trames séparées puis fusionnées (ADR, e) : mesure",
          LONG,
          async () => {
            const annexB = media?.paff?.annexB ?? Buffer.alloc(0);
            const units = accessUnits(annexB);
            const codec = media?.paff?.codec ?? "";
            const separate = await inPage(pageDecode, {
              codec,
              chunks: chunksOf(units, false, 50),
            });
            const merged = await inPage(pageDecode, {
              codec,
              chunks: chunksOf(units, true, 50),
            });
            measure(
              `WebCodecs PAFF (${codec}) — séparées : ${separate.outputs}/50 ${separate.error ?? ""} · fusionnées : ${merged.outputs}/25 ${merged.error ?? ""}`,
            );
            expect(separate.supported).toBe(true);
          },
        );
      },
    );
  },
);
