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
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { splitNals } from "../src/format/h264";
import {
  CHROME_REQUIRED_ENV,
  findChrome,
  launchChrome,
  type IHeadlessChrome,
} from "./headlessChrome";

/** Chemin d'un extrait réel en trames séparées (TS ou tout ce que ffmpeg lit). */
export const PAFF_SAMPLE_ENV = "NODEFONY_PAFF_SAMPLE";

const SEGMENT_S = 2;
const SEGMENTS = 15;
const LIVE_WINDOW = 3;

// ───────────────────────── Médias ─────────────────────────

const ffmpeg = (args: readonly string[], cwd: string): void => {
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], {
    cwd,
    encoding: "utf8",
  });
  if (r.status !== 0)
    throw new Error(
      `ffmpeg ${args.join(" ")} : ${r.stderr || r.error?.message}`,
    );
};
const hasFfmpeg = (): boolean =>
  spawnSync("ffmpeg", ["-version"], { encoding: "utf8" }).status === 0;

/** Coupe un MP4 fragmenté en `ftyp`+`moov` d'un côté, le reste de l'autre. */
function splitFragmented(file: string): { init: Buffer; media: Buffer } {
  const b = readFileSync(file);
  let i = 0;
  while (i + 8 <= b.length) {
    const size = b.readUInt32BE(i);
    const type = b.toString("latin1", i + 4, i + 8);
    if (type === "moof")
      return { init: b.subarray(0, i), media: b.subarray(i) };
    if (size < 8) break;
    i += size;
  }
  throw new Error(`${file} : pas de moof`);
}

/** `avc1.PPCCLL` lu dans le premier SPS d'un flux en annexe B ou d'un `avcC`. */
function codecOf(bytes: Uint8Array): string {
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  const avcc = Buffer.from(bytes).indexOf("avcC", 0, "latin1");
  if (avcc >= 0) {
    const at = avcc + 4;
    return `avc1.${hex(bytes[at + 1] ?? 0)}${hex(bytes[at + 2] ?? 0)}${hex(bytes[at + 3] ?? 0)}`;
  }
  const sps = splitNals(bytes).find((n) => n.type === 7);
  if (sps === undefined) throw new Error("aucun SPS");
  return `avc1.${hex(sps.data[1] ?? 0)}${hex(sps.data[2] ?? 0)}${hex(sps.data[3] ?? 0)}`;
}

/**
 * `slice_type` d'une tranche (§ 7.3.3) : deux `ue(v)` après l'octet d'en-tête
 * (`first_mb_in_slice`, puis `slice_type`). Les octets d'échappement
 * (`00 00 03`) ne peuvent pas tomber si tôt dans l'en-tête.
 */
function sliceType(nal: Uint8Array): number {
  let bit = 8;
  const read = (): number => {
    const b = nal[bit >> 3] ?? 0;
    const v = (b >> (7 - (bit & 7))) & 1;
    bit++;
    return v;
  };
  const ue = (): number => {
    let zeros = 0;
    while (read() === 0 && zeros < 32) zeros++;
    let v = 0;
    for (let i = 0; i < zeros; i++) v = (v << 1) | read();
    return (1 << zeros) - 1 + v;
  };
  ue();
  return ue() % 5;
}

/** Une image codée (annexe B) : ses NAL préfixés de `00 00 00 01`. */
interface IAccessUnit {
  data: Buffer;
  /**
   * Image clé : IDR, ou image I (`slice_type` 2 ou 4). Les flux diffusés
   * étudiés n'ont **aucune IDR** : leurs points d'entrée sont des images I
   * suivies de MMCO (ADR, Contexte).
   */
  key: boolean;
  /** Image IDR (NAL de type 5). */
  idr: boolean;
}

/**
 * Découpe un flux en annexe B en images codées : une nouvelle commence à un
 * délimiteur (9), à un SPS/PPS/SEI après une tranche, ou à une tranche dont
 * `first_mb_in_slice = 0` (premier bit de `ue(v)` à 1) après une tranche.
 * En PAFF, chaque trame est une image codée.
 */
function accessUnits(stream: Uint8Array): IAccessUnit[] {
  const out: IAccessUnit[] = [];
  let current: Uint8Array[] = [];
  let key = false;
  let idr = false;
  let slice = false;
  const flush = () => {
    if (current.length > 0)
      out.push({
        data: Buffer.concat(
          current.flatMap((n) => [Buffer.from([0, 0, 0, 1]), n]),
        ),
        key,
        idr,
      });
    current = [];
    key = idr = slice = false;
  };
  for (const nal of splitNals(stream)) {
    const isSlice = nal.type === 1 || nal.type === 5;
    const firstMb = isSlice && ((nal.data[1] ?? 0) & 0x80) !== 0;
    if (
      nal.type === 9 ||
      ([6, 7, 8].includes(nal.type) && slice) ||
      (firstMb && slice)
    )
      flush();
    current.push(nal.data);
    if (isSlice) slice = true;
    if (nal.type === 5 || (isSlice && [2, 4].includes(sliceType(nal.data))))
      key = true;
    if (nal.type === 5) idr = true;
  }
  flush();
  return out;
}

interface IMedia {
  dir: string;
  /** Témoin : images entières entrelacées, vidéo seule, fMP4. */
  frameSample: { codec: string };
  frameAnnexB: Buffer;
  /** Témoin GOP ouvert : images I non IDR en tête de chaque GOP sauf le premier. */
  openGopAnnexB: Buffer;
  /** Extrait PAFF réel, s'il est fourni. */
  paff: { codec: string; annexB: Buffer } | null;
}

function generate(dir: string, paffSource: string | null): IMedia {
  ffmpeg(
    [
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=640x360:rate=25",
      "-f",
      "lavfi",
      "-i",
      "sine=f=440:sample_rate=48000",
      "-f",
      "lavfi",
      "-i",
      "sine=f=880:sample_rate=48000",
      "-t",
      String(SEGMENT_S * SEGMENTS),
      "-map",
      "0:v",
      "-map",
      "1:a",
      "-map",
      "2:a",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-g",
      "50",
      "-keyint_min",
      "50",
      "-sc_threshold",
      "0",
      "-flags",
      "+ildct+ilme",
      "-x264-params",
      "tff=1",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "64k",
      "-f",
      "hls",
      "-hls_time",
      String(SEGMENT_S),
      "-hls_playlist_type",
      "vod",
      "-hls_segment_filename",
      "vod/%v/%d.ts",
      "-var_stream_map",
      "v:0,agroup:aud,name:video a:0,agroup:aud,language:fr,name:fr,default:yes a:1,agroup:aud,language:en,name:en",
      "-master_pl_name",
      "master.m3u8",
      "vod/%v/index.m3u8",
    ],
    dir,
  );
  // ffmpeg écrit le manifeste principal à côté du premier dossier de variante.
  const master = ["vod/master.m3u8", "vod/video/master.m3u8"].find((f) =>
    existsSync(join(dir, f)),
  );
  if (master === undefined) throw new Error("manifeste principal absent");
  if (master !== "vod/master.m3u8")
    writeFileSync(
      join(dir, "vod/master.m3u8"),
      readFileSync(join(dir, master)),
    );

  mkdirSync(join(dir, "sample"), { recursive: true });
  const fragmented = [
    "-movflags",
    "frag_keyframe+empty_moov+default_base_moof",
    "-f",
    "mp4",
  ];
  ffmpeg(
    [
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=720x576:rate=25",
      "-t",
      "1",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-g",
      "25",
      "-flags",
      "+ildct+ilme",
      "-x264-params",
      "tff=1",
      "-pix_fmt",
      "yuv420p",
      ...fragmented,
      "sample/frame.mp4",
    ],
    dir,
  );
  const frame = splitFragmented(join(dir, "sample/frame.mp4"));
  writeFileSync(join(dir, "sample/frame-init.mp4"), frame.init);
  writeFileSync(join(dir, "sample/frame-seg.m4s"), frame.media);
  ffmpeg(
    [
      "-i",
      "sample/frame.mp4",
      "-c",
      "copy",
      "-bsf:v",
      "h264_mp4toannexb",
      "-f",
      "h264",
      "sample/frame.h264",
    ],
    dir,
  );

  ffmpeg(
    [
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=720x576:rate=25",
      "-t",
      "3",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-bf",
      "2",
      "-flags",
      "+ildct+ilme",
      "-x264-params",
      "open-gop=1:keyint=25:min-keyint=25:scenecut=0:tff=1",
      "-pix_fmt",
      "yuv420p",
      "-f",
      "h264",
      "sample/opengop.h264",
    ],
    dir,
  );

  let paff: IMedia["paff"] = null;
  if (paffSource !== null) {
    mkdirSync(join(dir, "paff"), { recursive: true });
    ffmpeg(
      [
        "-i",
        paffSource,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-c",
        "copy",
        "-f",
        "hls",
        "-hls_time",
        String(SEGMENT_S),
        "-hls_playlist_type",
        "vod",
        "-hls_segment_filename",
        "paff/%d.ts",
        "paff/index.m3u8",
      ],
      dir,
    );
    ffmpeg(
      [
        "-i",
        paffSource,
        "-map",
        "0:v:0",
        "-c",
        "copy",
        "-t",
        "2",
        ...fragmented,
        "sample/paff.mp4",
      ],
      dir,
    );
    const cut = splitFragmented(join(dir, "sample/paff.mp4"));
    writeFileSync(join(dir, "sample/paff-init.mp4"), cut.init);
    writeFileSync(join(dir, "sample/paff-seg.m4s"), cut.media);
    ffmpeg(
      [
        "-i",
        paffSource,
        "-map",
        "0:v:0",
        "-c",
        "copy",
        "-t",
        "2",
        "-bsf:v",
        "h264_mp4toannexb",
        "-f",
        "h264",
        "sample/paff.h264",
      ],
      dir,
    );
    const annexB = readFileSync(join(dir, "sample/paff.h264"));
    paff = { codec: codecOf(annexB), annexB };
  }
  return {
    dir,
    frameSample: { codec: codecOf(frame.init) },
    frameAnnexB: readFileSync(join(dir, "sample/frame.h264")),
    openGopAnnexB: readFileSync(join(dir, "sample/opengop.h264")),
    paff,
  };
}

// ───────────────────────── Serveur ─────────────────────────

interface IBench {
  readonly origin: string;
  /** Requêtes reçues (chemin et requête), dans l'ordre. */
  readonly log: string[];
  /** `503` : segments refusés ; `hang` : segments sans réponse ; jusqu'à `until` (ms, horloge du processus). */
  fault: { kind: "503" | "hang"; until: number } | null;
  /** Le direct repart de sa première fenêtre. */
  restartLive(): void;
  close(): Promise<void>;
}

const TYPES: Readonly<Record<string, string>> = {
  ".m3u8": "application/vnd.apple.mpegurl",
  ".ts": "video/mp2t",
  ".mp4": "video/mp4",
  ".m4s": "video/iso.segment",
};

function liveWindow(name: string, elapsedMs: number): string {
  const available = Math.min(
    SEGMENTS,
    LIVE_WINDOW + Math.floor(elapsedMs / (SEGMENT_S * 1000)),
  );
  const first = available - LIVE_WINDOW;
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    `#EXT-X-TARGETDURATION:${SEGMENT_S}`,
    `#EXT-X-MEDIA-SEQUENCE:${first}`,
  ];
  for (let n = first; n < available; n++)
    lines.push(`#EXTINF:${SEGMENT_S}.000000,`, `/vod/${name}/${n}.ts`);
  return `${lines.join("\n")}\n`;
}

async function serve(dir: string): Promise<IBench> {
  let liveStart = performance.now();
  const hanging = new Set<ServerResponse>();
  const bench: IBench = {
    origin: "",
    log: [],
    fault: null,
    restartLive: () => {
      liveStart = performance.now();
    },
    close: async () => {
      for (const res of hanging) res.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://bench");
    bench.log.push(`${url.pathname}${url.search}`);
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("cache-control", "no-store");
    const segment = /\.(ts|m4s)$/.test(url.pathname);
    const fault = bench.fault;
    if (segment && fault !== null && performance.now() < fault.until) {
      if (fault.kind === "hang") {
        hanging.add(res);
        res.on("close", () => hanging.delete(res));
        return;
      }
      res.writeHead(503).end();
      return;
    }
    if (url.pathname === "/bench.html") {
      // Une vraie page de 127.0.0.1 : contexte sécurisé, que WebCodecs exige
      // (`about:blank` ne l'est pas).
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end("<!doctype html><title>banc lecteur</title><body></body>");
      return;
    }
    const live = /^\/live\/(\w+)\/index\.m3u8$/.exec(url.pathname);
    if (url.pathname === "/live/master.m3u8") {
      res.setHeader("content-type", TYPES[".m3u8"] ?? "");
      res.end(readFileSync(join(dir, "vod/master.m3u8"), "utf8"));
      return;
    }
    if (live !== null) {
      res.setHeader("content-type", TYPES[".m3u8"] ?? "");
      res.end(liveWindow(live[1] ?? "", performance.now() - liveStart));
      return;
    }
    const file = normalize(join(dir, url.pathname));
    if (!file.startsWith(dir) || !existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader(
      "content-type",
      TYPES[extname(file)] ?? "application/octet-stream",
    );
    res.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return Object.assign(bench, { origin: `http://127.0.0.1:${port}` });
}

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
  events: { type: string; at: number; reason?: string; ms?: number }[];
  now: number;
  /** Première image montrée, mesurée par la page seule depuis la création du lecteur (ms). */
  firstPresented: number | null;
  /** Création du lecteur, horloge de la page. */
  t0: number;
}

/**
 * Le banc côté page : une `<video>` dans le document, un lecteur, ses
 * événements horodatés. Évalué une fois, après le moteur.
 */
const HARNESS = `
globalThis.bench = {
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
    const p = NodefonyPlayer.createPlayer(video, options);
    p.on("firstframe", (e) => this.events.push({ type: "firstframe", at: performance.now(), ms: e.ms }));
    p.on("retry", (e) => this.events.push({ type: "retry", at: performance.now(), reason: e.cause.reason }));
    p.on("error", (e) => this.events.push({ type: "error", at: performance.now(), reason: e.reason }));
    this.player = p;
    return true;
  },
  stop() {
    this.player?.destroy(); this.player = null;
    this.video?.remove(); this.video = null;
    return true;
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
    const measures: string[] = [];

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
    /** Les images avancent : `n` de plus en `ms`. */
    const advancing = async (ms = 1500, n = 10): Promise<boolean> => {
      const a = await snap();
      await sleep(ms);
      const b = await snap();
      return b.frames - a.frames >= n && b.videoTime > a.videoTime;
    };
    const measure = (line: string) => measures.push(line);
    /** Le temps jusqu'à l'image du dernier chargement, mesuré par le moteur (ms). */
    const lastFirstFrame = (x: ISnap): number =>
      x.events.findLast((e) => e.type === "firstframe")?.ms ?? Number.NaN;
    /** La mesure du moteur, contrôlée contre celle de la page seule. */
    const checkedFirstFrame = (x: ISnap): string => {
      expect(x.firstPresented).not.toBeNull();
      expect(
        Math.abs((x.firstPresented ?? 0) - (x.firstFrameMs ?? 0)),
      ).toBeLessThanOrEqual(100);
      return `${x.firstFrameMs} ms (page seule : ${x.firstPresented?.toFixed(0)} ms)`;
    };

    beforeAll(async () => {
      workdir = mkdtempSync(join(tmpdir(), "nodefony-player-"));
      media = generate(workdir, paffSource);
      bench = await serve(workdir);
      const bundle = await rolldown({
        input: fileURLToPath(
          new URL("../src/web/player/index.ts", import.meta.url),
        ),
        logLevel: "silent",
      });
      const { output } = await bundle.generate({
        format: "iife",
        name: "NodefonyPlayer",
        codeSplitting: false,
      });
      await bundle.close();
      chrome = await launchChrome(lookup.path ?? "", [
        "--autoplay-policy=no-user-gesture-required",
      ]);
      await page(`location.href = ${JSON.stringify(url("/bench.html"))}`);
      const end = Date.now() + 10_000;
      while (
        !(await page<boolean>(
          `location.pathname === "/bench.html" && document.readyState === "complete"`,
        ).catch(() => false))
      ) {
        if (Date.now() > end) throw new Error("la page du banc ne s'ouvre pas");
        await sleep(50);
      }
      expect(await page<boolean>("isSecureContext")).toBe(true);
      await page(`${output[0].code}\n;typeof NodefonyPlayer`);
      await page(HARNESS);
    }, 60_000);

    beforeEach(async () => {
      if (bench !== null) {
        bench.fault = null;
        bench.log.length = 0;
      }
      if (chrome !== null) await page("bench.stop()");
    });

    afterAll(async () => {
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
      { timeout: 20_000 },
      async () => {
        await start({ source: { url: url("/vod/master.m3u8"), live: false } });
        const s = await until(
          "première image",
          (x) => x.firstFrameMs !== null,
          5000,
        );
        expect(s.engine).toBe("hlsjs");
        expect(s.firstFrameMs).toBeLessThanOrEqual(3000);
        expect(await advancing()).toBe(true);
        expect((await snap()).error).toBeNull();
        measure(`VOD — première image : ${checkedFirstFrame(await snap())}`);
      },
    );

    it(
      "direct : première image ≤ 3 s, retard connu, retour au direct",
      { timeout: 20_000 },
      async () => {
        bench?.restartLive();
        await start({ source: { url: url("/live/master.m3u8"), live: true } });
        const s = await until(
          "première image",
          (x) => x.firstFrameMs !== null,
          5000,
        );
        expect(s.firstFrameMs).toBeLessThanOrEqual(3000);
        expect(await advancing()).toBe(true);
        const t = await until(
          "retard connu",
          (x) => x.latency !== null && x.latency > 0,
          3000,
        );
        expect(t.latency).toBeLessThan(LIVE_WINDOW * SEGMENT_S + SEGMENT_S);
        await call("seekToLive()");
        const edge = await snap();
        expect(edge.liveEdge).not.toBeNull();
        expect(Math.abs((edge.liveEdge ?? 0) - edge.videoTime)).toBeLessThan(
          LIVE_WINDOW * SEGMENT_S,
        );
        measure(
          `direct — première image : ${checkedFirstFrame(await snap())}, retard : ${t.latency?.toFixed(1)} s`,
        );
      },
    );

    it(
      "pistes son : fr par défaut, passage en en par relance, position gardée, ≤ 3 s",
      { timeout: 25_000 },
      async () => {
        await start({
          source: { url: url("/vod/master.m3u8"), live: false },
          audioLang: "fr",
        });
        const s = await until(
          "pistes et première image",
          (x) => x.firstFrameMs !== null && x.audioTrack !== null,
          5000,
        );
        expect(s.audioTracks.map((t) => t.lang)).toEqual(["fr", "en"]);
        expect(s.audioTracks.find((t) => t.id === s.audioTrack)?.lang).toBe(
          "fr",
        );
        await sleep(1500);
        const before = await snap();
        await call(`setAudioTrack("en")`);
        const after = await until(
          "piste en et nouvelle image",
          (x) =>
            x.events.filter((e) => e.type === "firstframe").length >= 2 &&
            x.audioTracks.find((t) => t.id === x.audioTrack)?.lang === "en",
          5000,
        );
        const switchMs = lastFirstFrame(after);
        expect(
          after.audioTracks.find((t) => t.id === after.audioTrack)?.lang,
        ).toBe("en");
        expect(Math.abs(after.videoTime - before.videoTime)).toBeLessThan(
          SEGMENT_S + 1,
        );
        expect(await advancing()).toBe(true);
        expect(switchMs).toBeLessThanOrEqual(3000);
        measure(`piste son fr → en : ${switchMs} ms jusqu'à l'image`);
      },
    );

    it(
      "déplacements dans la VOD réparée : 5 sur 5 arrivés à ±0,5 s, segment d'arrivée demandé avec `at`",
      { timeout: 40_000 },
      async () => {
        await start({
          source: { url: url("/vod/master.m3u8"), live: false, entry: true },
          hlsConfig: SHORT_BUFFER,
        });
        await until("première image", (x) => x.firstFrameMs !== null, 5000);
        const targets = [20.5, 6.25, 25.9, 1.1, 14.0];
        const times: number[] = [];
        let landed = 0;
        for (const target of targets) {
          const before = (await snap()).events.filter(
            (e) => e.type === "firstframe",
          ).length;
          await call(`seek(${target})`);
          const s = await until(
            `arrivée à ${target}`,
            (x) =>
              x.events.filter((e) => e.type === "firstframe").length > before &&
              x.videoTime >= target - 0.5,
            6000,
          );
          times.push(lastFirstFrame(s));
          if (Math.abs(s.videoTime - target) <= 0.5 + 0.3) landed++;
          const sn = Math.floor(target / SEGMENT_S);
          const at = Math.round((target - sn * SEGMENT_S) * 1000);
          expect(bench?.log).toContain(`/vod/video/${sn}.ts?entry=1&at=${at}`);
        }
        // Les pistes son ne reçoivent jamais la demande de réparation.
        expect(bench?.log.filter((l) => /\/(fr|en)\/.*entry=/.test(l))).toEqual(
          [],
        );
        expect(landed).toBe(targets.length);
        expect(Math.max(...times)).toBeLessThanOrEqual(3000);
        measure(
          `déplacements : ${landed}/${targets.length} arrivés, ${Math.min(...times)}–${Math.max(...times)} ms`,
        );
      },
    );

    it(
      "coupure provoquée (503 pendant 4 s) : relance `network`, reprise à la position, ≤ 6 s après la coupure",
      { timeout: 40_000 },
      async () => {
        await start({
          source: { url: url("/vod/master.m3u8"), live: false },
          hlsConfig: {
            ...SHORT_BUFFER,
            fragLoadPolicy: {
              default: {
                maxTimeToFirstByteMs: 4000,
                maxLoadTimeMs: 8000,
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
        await until("première image", (x) => x.firstFrameMs !== null, 5000);
        await sleep(2000);
        const position = (await snap()).videoTime;
        const cut = Date.now();
        if (bench !== null)
          bench.fault = { kind: "503", until: performance.now() + 4000 };
        await until(
          "relance réseau",
          (x) =>
            x.events.some((e) => e.type === "retry" && e.reason === "network"),
          15_000,
        );
        const back = await until(
          "reprise après la coupure",
          (x) => x.events.filter((e) => e.type === "firstframe").length >= 2,
          20_000,
        );
        const recoverMs = Date.now() - cut - 4000;
        expect(back.error).toBeNull();
        expect(back.videoTime).toBeGreaterThanOrEqual(position - 0.5);
        expect(await advancing()).toBe(true);
        expect(recoverMs).toBeLessThanOrEqual(6000);
        measure(
          `coupure 503 de 4 s : reprise ${recoverMs} ms après la fin de la coupure`,
        );
      },
    );

    it(
      "flux qui se fige sans erreur (segments sans réponse) : `stalled` signalé, puis reprise",
      { timeout: 40_000 },
      async () => {
        const stallMs = 3000;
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
        await until("première image", (x) => x.firstFrameMs !== null, 5000);
        if (bench !== null)
          bench.fault = { kind: "hang", until: performance.now() + 60_000 };
        const s = await until(
          "`stalled`",
          (x) =>
            x.events.some((e) => e.type === "retry" && e.reason === "stalled"),
          20_000,
        );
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
          15_000,
        );
        expect(s.mediaError).toBeNull();
        expect(back.error).toBeNull();
        expect(await advancing()).toBe(true);
        // Le seuil, plus au plus une seconde de chien de garde et une marge.
        expect(signalMs).toBeGreaterThanOrEqual(stallMs - 100);
        expect(signalMs).toBeLessThanOrEqual(stallMs + 1500);
        measure(
          `flux figé sans erreur : signalé ${signalMs} ms après la première attente (seuil ${stallMs} ms)`,
        );
      },
    );

    it(
      "`probePaff` sur le témoin en images entières : `native`",
      { timeout: 15_000 },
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
      { timeout: 20_000 },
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
      { timeout: 20_000 },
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
          { timeout: 15_000 },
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
          { timeout: 20_000 },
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
          { timeout: 30_000 },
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
