import { Controller, route, controller } from "@nodefony/framework";
import { Context } from "@nodefony/http";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

/**
 * Un segment « réassemblé en mémoire » (#1146) : 1 000 octets déterministes —
 * l'octet de rang i vaut i mod 256 —, pour que les bancs vérifient la tranche
 * reçue octet par octet. Alloué une fois, servi en vues.
 */
const MEMORY_SEGMENT = Uint8Array.from({ length: 1000 }, (_, i) => i % 256);
const MEMORY_SEGMENT_ETAG = '"memory-segment-v1"';

/** 16 Mio (l'octet i vaut i mod 251), alloués au premier appel : le banc des clients qui raccrochent. */
const LARGE_BODY_SIZE = 16 * 1024 * 1024;
let largeBody: Uint8Array | null = null;

interface IHlsFixture {
  readonly playlist: string;
  readonly segment: Uint8Array;
}

/**
 * Fixture HLS (`nodefony/fixtures/hls`, produite par ffmpeg) : une playlist
 * `EXT-X-BYTERANGE` dont tous les segments sont des TRANCHES d'un même
 * `stream.mpegts`. Lue une fois, gardée en mémoire — le cas d'un relais qui
 * réassemble ses segments sans les écrire. Hors de `public/` : seul
 * `renderBytes` la sert, jamais le serveur statique.
 */
let hlsFixture: Promise<IHlsFixture> | null = null;

/** Valeurs de `Range` reçues par le segment HLS, relevées pour le banc (vidées à la lecture, bornées). */
const hlsRangesSeen: string[] = [];

function loadHlsFixture(modulePath: string): Promise<IHlsFixture> {
  if (hlsFixture === null) {
    const dir = resolve(modulePath, "nodefony", "fixtures", "hls");
    hlsFixture = Promise.all([
      readFile(join(dir, "stream.m3u8"), "utf8"),
      readFile(join(dir, "stream.mpegts")),
    ]).then(([playlist, ts]) => ({
      playlist,
      segment: new Uint8Array(ts.buffer, ts.byteOffset, ts.byteLength),
    }));
  }
  return hlsFixture;
}

/**
 * Octets EN MÉMOIRE servis par plages (`Controller.renderBytes`, #1146) — bancs
 * `fileStream.test.ts`, `renderBytes.test.ts` et le gate mémoire.
 *
 * SANS session, à dessein : un contrôleur `@UseSession` en ouvrirait une par
 * requête, et les bancs mesureraient la session au lieu de la réponse par
 * plages — le gate mémoire la compterait comme une rétention.
 */
@controller("/nodefony/test/bytes")
class ByteRangeController extends Controller {
  constructor(context: Context) {
    super("ByteRangeController", context);
  }

  /** Racine du module qui porte ce contrôleur — toujours posée une fois la route servie. */
  #modulePath(): string {
    const path = this.module?.path;
    if (path === undefined || path === "") {
      throw new Error("ByteRangeController : module sans chemin");
    }
    return path;
  }

  /** Le segment de 1 000 octets, sous une ETag fixe : 200, 206, 416, 304. */
  @route("test-bytes-segment", { path: "", requirements: { methods: ["GET"] } })
  segment() {
    return this.renderBytes(MEMORY_SEGMENT, {
      "Content-Type": "video/mp2t",
      ETag: MEMORY_SEGMENT_ETAG,
    });
  }

  /** 16 Mio en mémoire : un client qui raccroche au milieu ne laisse rien derrière lui. */
  @route("test-bytes-large", { path: "/large" })
  large() {
    largeBody ??= Uint8Array.from(
      { length: LARGE_BODY_SIZE },
      (_, i) => i % 251,
    );
    return this.renderBytes(largeBody, {
      "Content-Type": "application/octet-stream",
    });
  }

  /** Playlist HLS à plages d'octets (RFC 8216 §4.3.2.2) — texte, servi entier. */
  @route("test-bytes-hls-playlist", { path: "/hls/stream.m3u8" })
  async hlsPlaylist() {
    const { playlist } = await loadHlsFixture(this.#modulePath());
    return this.renderResponse(playlist, "utf8", 200, {
      "Content-Type": "application/vnd.apple.mpegurl",
    });
  }

  /** Le segment unique, servi depuis la mémoire ; chaque `Range` reçue est relevée. */
  @route("test-bytes-hls-segment", { path: "/hls/stream.mpegts" })
  async hlsSegment() {
    const { segment } = await loadHlsFixture(this.#modulePath());
    const range = this.context?.request?.headers.range;
    if (hlsRangesSeen.length >= 256) hlsRangesSeen.shift();
    hlsRangesSeen.push(typeof range === "string" ? range : "");
    return this.renderBytes(segment, {
      "Content-Type": "video/mp2t",
      ETag: '"hls-fixture-v1"',
    });
  }

  /** Les plages reçues par le segment depuis la dernière lecture — puis vidées. */
  @route("test-bytes-hls-ranges", { path: "/hls/ranges" })
  hlsRanges() {
    return hlsRangesSeen.splice(0);
  }
}

export default ByteRangeController;
