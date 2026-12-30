/**
 * Le décor commun des bancs du lecteur (moteur et Web Component) : médias
 * générés par ffmpeg, serveur HTTP local, page du banc en contexte sécurisé,
 * modules empaquetés pour la page. Voir `clientMediaPlayerChrome.test.ts`.
 *
 * Ce fichier n'est pas un test (`*.test.ts`) : vitest ne le ramasse pas.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize } from "node:path";
import { rolldown, type RolldownPlugin } from "rolldown";
import { splitNals } from "../src/format/h264";
import type { IHeadlessChrome } from "./headlessChrome";

/** Chemin d'un extrait réel en trames séparées (TS ou tout ce que ffmpeg lit). */
export const PAFF_SAMPLE_ENV = "NODEFONY_PAFF_SAMPLE";

export const SEGMENT_S = 2;
export const SEGMENTS = 15;
export const LIVE_WINDOW = 3;

// ───────────────────────── Médias ─────────────────────────

export const ffmpeg = (args: readonly string[], cwd: string): void => {
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], {
    cwd,
    encoding: "utf8",
  });
  if (r.status !== 0)
    throw new Error(
      `ffmpeg ${args.join(" ")} : ${r.stderr || r.error?.message}`,
    );
};
export const hasFfmpeg = (): boolean =>
  spawnSync("ffmpeg", ["-version"], { encoding: "utf8" }).status === 0;

/** Coupe un MP4 fragmenté en `ftyp`+`moov` d'un côté, le reste de l'autre. */
export function splitFragmented(file: string): { init: Buffer; media: Buffer } {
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
export function codecOf(bytes: Uint8Array): string {
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  const avcc = Buffer.from(bytes).indexOf("avcC", 0, "latin1");
  if (avcc >= 0) {
    const at = avcc + 4;
    return `avc1.${hex(bytes[at + 1] ?? 0)}${hex(bytes[at + 2] ?? 0)}${hex(bytes[at + 3] ?? 0)}`;
  }
  const sps = splitNals(bytes).find((n) => n.type === 7);
  if (sps === undefined) throw new Error("aucun SPS");
  return `avc1.${hex(sps.data.at(1) ?? 0)}${hex(sps.data.at(2) ?? 0)}${hex(sps.data.at(3) ?? 0)}`;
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
export interface IAccessUnit {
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
export function accessUnits(stream: Uint8Array): IAccessUnit[] {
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
    const firstMb = isSlice && ((nal.data.at(1) ?? 0) & 0x80) !== 0;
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

export interface IMedia {
  dir: string;
  /** Témoin : images entières entrelacées, vidéo seule, fMP4. */
  frameSample: { codec: string };
  frameAnnexB: Buffer;
  /** Témoin GOP ouvert : images I non IDR en tête de chaque GOP sauf le premier. */
  openGopAnnexB: Buffer;
  /** Extrait PAFF réel, s'il est fourni. */
  paff: { codec: string; annexB: Buffer } | null;
}

export function generate(dir: string, paffSource: string | null): IMedia {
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

export interface IBench {
  readonly origin: string;
  /** Requêtes reçues (chemin et requête), dans l'ordre. */
  readonly log: string[];
  /**
   * `503` : segments refusés ; `hang` : segments sans réponse ;
   * `playlist503` / `playlist404` : manifestes du direct (niveaux et pistes
   * son) refusés, comme pendant une relance ; jusqu'à `until` (ms, horloge
   * du processus).
   */
  fault: {
    kind: "503" | "hang" | "playlist503" | "playlist404";
    until: number;
    /**
     * Les segments numérotés AVANT celui-ci passent normalement (`3.ts` :
     * le n° 3) ; absent, tous sont touchés. Armée avant la lecture, la panne
     * borne ainsi ce que le lecteur a en tampon.
     */
    fromSegment?: number;
  } | null;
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

/**
 * Le serveur du banc.
 *
 * @param fetch - une route de plus, aux normes Fetch (le relais du direct) :
 *   essayée d'abord ; `null` laisse la main aux routes du banc
 */
export async function serve(
  dir: string,
  fetch?: (request: Request) => Promise<Response | null>,
): Promise<IBench> {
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
    const index = Number(/(\d+)\.(?:ts|m4s)$/.exec(url.pathname)?.[1] ?? NaN);
    if (
      segment &&
      fault !== null &&
      (fault.kind === "503" || fault.kind === "hang") &&
      performance.now() < fault.until &&
      !(index < (fault.fromSegment ?? 0))
    ) {
      if (fault.kind === "hang") {
        hanging.add(res);
        res.on("close", () => hanging.delete(res));
        return;
      }
      res.writeHead(503).end();
      return;
    }
    if (fetch !== undefined && url.pathname.startsWith("/relay/")) {
      const relay = async (): Promise<void> => {
        const reply = await fetch(
          new Request(`http://bench${url.pathname}${url.search}`),
        );
        if (reply === null) {
          res.writeHead(404).end();
          return;
        }
        const headers: Record<string, string> = {};
        reply.headers.forEach((v, k) => (headers[k] = v));
        res.writeHead(reply.status, headers);
        res.end(Buffer.from(await reply.arrayBuffer()));
      };
      relay().catch(() => res.writeHead(500).end());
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
    if (
      live !== null &&
      fault !== null &&
      (fault.kind === "playlist503" || fault.kind === "playlist404") &&
      performance.now() < fault.until
    ) {
      res.writeHead(fault.kind === "playlist503" ? 503 : 404).end();
      return;
    }
    if (url.pathname === "/live/master.m3u8") {
      res.setHeader("content-type", TYPES[".m3u8"] ?? "");
      res.end(readFileSync(join(dir, "vod/master.m3u8"), "utf8"));
      return;
    }
    if (live !== null) {
      res.setHeader("content-type", TYPES[".m3u8"] ?? "");
      res.end(liveWindow(live.at(1) ?? "", performance.now() - liveStart));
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

// ───────────────────────── Page et modules ─────────────────────────

/** Empaquette un module pour la page : une globale `name` (script IIFE). */
export async function bundleIife(
  input: string,
  name: string,
  options: { plugins?: RolldownPlugin[]; define?: Record<string, string> } = {},
): Promise<string> {
  const bundle = await rolldown({
    input,
    logLevel: "silent",
    plugins: options.plugins ?? [],
    transform: { define: options.define ?? {} },
  });
  const { output } = await bundle.generate({
    format: "iife",
    name,
    codeSplitting: false,
  });
  await bundle.close();
  // `var` au niveau du script : le module devient une globale de la page.
  return `${output[0].code}\n;typeof ${name}`;
}

/** Un module ESM d'un seul tenant (un Worker de module, servi par le banc). */
export async function bundleEsm(input: string): Promise<string> {
  const bundle = await rolldown({ input, logLevel: "silent" });
  const { output } = await bundle.generate({
    format: "esm",
    codeSplitting: false,
  });
  await bundle.close();
  return output[0].code;
}

/**
 * Ouvre la page du banc servie par `serve` : `127.0.0.1` est un contexte
 * sécurisé, qu'exige WebCodecs (`about:blank` ne l'est pas).
 */
export async function openBenchPage(
  chrome: IHeadlessChrome,
  origin: string,
): Promise<void> {
  await chrome.evaluate(
    `location.href = ${JSON.stringify(`${origin}/bench.html`)}`,
  );
  // Une borne de vie, comme la patience d'une commande (`headlessChrome.ts`).
  const end = Date.now() + 60_000;
  while (
    !(await chrome
      .evaluate<boolean>(
        `location.pathname === "/bench.html" && document.readyState === "complete"`,
      )
      .catch(() => false))
  ) {
    if (Date.now() > end) throw new Error("la page du banc ne s'ouvre pas");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!(await chrome.evaluate<boolean>("isSecureContext")))
    throw new Error("la page du banc n'est pas un contexte sécurisé");
}
