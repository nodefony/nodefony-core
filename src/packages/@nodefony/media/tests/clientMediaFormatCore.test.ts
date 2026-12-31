/**
 * `media/format/core` — le socle commun des conteneurs (ADR
 * `0034-media-contrat.md`, D15), SANS aucun format réel : la lecture par fenêtre,
 * la lecture bornée des structures, les chaînes de codec, l'ordre des canaux
 * des codecs, et le multiplexage par morceaux éprouvé par un format d'essai
 * de dix lignes — ce qu'un second conteneur réutilisera tel quel.
 */
import { describe, expect, it } from "vitest";
import {
  ByteWindow,
  ChunkedMuxer,
  DEFAULT_LIMITS,
  FormatError,
  aacConfig,
  av1Codec,
  avcCodec,
  bounded,
  bytesOf,
  bytesSource,
  colorCodes,
  colorSpace,
  flacChannelOrder,
  flacStreamInfo,
  fourcc,
  hevcCodec,
  inWebCodecs,
  isSpeaker,
  opusHead,
  pcmCodec,
  u64,
  viewOf,
  vint,
  vorbisChannelOrder,
  vp9Codec,
  within,
} from "../src/format/core/index";
import type {
  IByteSource,
  IMuxSample,
  INewTrack,
  ISample,
} from "../src/format/core/index";
import { MemorySink, countedSource } from "./fixtures/formatFuzz";

const bytes = (...n: number[]): Uint8Array => Uint8Array.from(n);
const view = (...n: number[]): DataView => viewOf(bytes(...n));

async function faultOf(run: () => unknown): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof FormatError) return error.reason;
    throw error;
  }
  return "aucun refus";
}

describe("format/core — lire par fenêtre (`ByteWindow`)", () => {
  const data = Uint8Array.from({ length: 1000 }, (_, i) => i % 256);

  it("ce qui tient dans la fenêtre est servi sans lecture ni copie", async () => {
    const source = countedSource(data);
    const window = new ByteWindow(source, "mp4", 256);
    const a = await window.bytes(10, 20);
    const b = await window.bytes(100, 50);
    const c = await window.bytes(10, 256);
    expect(source.reads).toBe(1);
    expect(window.reads).toBe(1);
    expect([a[0], b[0], c[255]]).toEqual([10, 100, 9]);
    expect(a.buffer).toBe(data.buffer);
    expect(b.buffer).toBe(a.buffer);
  });

  it("à cheval sur la fin de la fenêtre : une lecture repart de l'adresse demandée, sans recollage", async () => {
    const source = countedSource(data);
    const window = new ByteWindow(source, "mp4", 256);
    await window.bytes(0, 10);
    const straddling = await window.bytes(250, 20);
    expect(source.reads).toBe(2);
    expect([...straddling.subarray(0, 3)]).toEqual([250, 251, 252]);
    // En arrière : relu aussi.
    await window.bytes(0, 10);
    expect(source.reads).toBe(3);
  });

  it("une demande plus grande que la fenêtre est lue d'un coup, à sa taille", async () => {
    const source = countedSource(data);
    const window = new ByteWindow(source, "mp4", 16);
    expect(await window.bytes(100, 600)).toHaveLength(600);
    expect(source.largest).toBe(600);
  });

  it("`ahead` à 0 : pas un octet d'avance", async () => {
    const source = countedSource(data);
    const window = new ByteWindow(source, "mp4", 256);
    await window.upTo(0, 16, undefined, 0);
    expect(source.served).toBe(16);
  });

  it("fin de la source : `upTo` rend moins, `bytes` lève `truncated` à l'adresse de la fin", async () => {
    const window = new ByteWindow(countedSource(data), "wav", 256);
    expect(await window.upTo(990, 100)).toHaveLength(10);
    expect(await window.upTo(2000, 10)).toHaveLength(0);
    const error = await window.bytes(990, 100).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FormatError);
    expect(error).toMatchObject({
      reason: "truncated",
      format: "wav",
      offset: 1000,
      name: "FormatError",
    });
  });

  it("la fin constatée n'est jamais relue (source séquentielle : pas de boucle sur la fin)", async () => {
    const source = countedSource(data, { sequential: true });
    const window = new ByteWindow(source, "mp4", 256);
    expect(window.seekable).toBe(false);
    expect(window.endByte).toBe(Infinity);
    expect(await window.upTo(900, 200)).toHaveLength(100);
    expect(window.endByte).toBe(1000);
    const reads = source.reads;
    for (let i = 0; i < 50; i++) {
      expect(await window.upTo(950, 200)).toHaveLength(50);
      expect(await window.upTo(1000, 16)).toHaveLength(0);
      expect(await window.upTo(5000, 16)).toHaveLength(0);
    }
    expect(source.reads).toBe(reads);
  });

  it("une source qui rend plus que demandé est coupée à la demande", async () => {
    const generous: IByteSource = {
      size: 1000,
      read: (offset) => Promise.resolve(data.subarray(offset)),
    };
    const window = new ByteWindow(generous, "mp4", 64);
    expect(await window.upTo(0, 8)).toHaveLength(8);
    expect(await window.upTo(60, 8)).toHaveLength(8);
  });

  it("`aborted` : signal déjà déclenché, ou source qui lève une fois interrompue ; une autre erreur de la source passe telle quelle", async () => {
    const stop = new AbortController();
    stop.abort();
    const window = new ByteWindow(countedSource(data), "mp4");
    expect(await faultOf(() => window.upTo(0, 8, stop.signal))).toBe("aborted");
    const failing: IByteSource = {
      size: 10,
      read: () => Promise.reject(new Error("disque")),
    };
    await expect(new ByteWindow(failing, "mp4").upTo(0, 8)).rejects.toThrow(
      "disque",
    );
  });

  it("`bytesSource` : zéro copie", async () => {
    const out = await bytesSource(data).read(4, 8);
    expect(out.buffer).toBe(data.buffer);
    expect([out[0], out.length]).toEqual([4, 8]);
  });
});

describe("format/core — lire des structures sans en sortir", () => {
  it("`u64` : gros- et petit-boutiste, exact jusqu'à 2^53, `RangeError` au-delà", () => {
    expect(u64(view(0, 0, 0, 1, 0, 0, 0, 2), 0)).toBe(2 ** 32 + 2);
    expect(u64(view(2, 0, 0, 0, 1, 0, 0, 0), 0, true)).toBe(2 ** 32 + 2);
    expect(u64(view(0, 0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff), 0)).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    expect(() => u64(view(0, 0x20, 0, 0, 0, 0, 0, 0), 0)).toThrow(RangeError);
    expect(() => u64(view(0, 0, 0, 0, 0, 0, 0, 0x20), 0, true)).toThrow(
      RangeError,
    );
    expect(() => u64(view(0, 0, 0, 1), 0)).toThrow(RangeError);
  });

  it("`vint` (EBML, RFC 8794) : valeur et longueur, identifiant avec son marqueur, taille inconnue", () => {
    expect(vint(view(0x81), 0)).toEqual([1, 1]);
    expect(vint(view(0x40, 0x02), 0)).toEqual([2, 2]);
    expect(vint(view(0x1a, 0x45, 0xdf, 0xa3), 0, true)).toEqual([
      0x1a45dfa3, 4,
    ]);
    expect(vint(view(0x10, 0x00, 0x00, 0x05), 0)).toEqual([5, 4]);
    expect(vint(view(0x01, 0, 0, 0, 0, 0, 1, 0), 0)).toEqual([256, 8]);
    // Tous les bits à 1 : taille inconnue (un direct).
    expect(vint(view(0xff), 0)).toEqual([null, 1]);
    expect(
      vint(view(0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff), 0),
    ).toEqual([null, 8]);
    // Un identifiant tout à 1 reste un nombre.
    expect(vint(view(0xff), 0, true)).toEqual([0xff, 1]);
    // Octet de tête nul (plus de 8 octets), valeur inexacte, vue trop courte.
    expect(() => vint(view(0x00, 1), 0)).toThrow(RangeError);
    expect(() => vint(view(0, 0, 0, 0, 0, 0, 0, 0, 0, 0), 0)).toThrow(
      RangeError,
    );
    expect(() => vint(view(0x01, 0x40, 0, 0, 0, 0, 0, 0), 0)).toThrow(
      RangeError,
    );
    expect(() => vint(view(0x40), 0)).toThrow(RangeError);
  });

  it("`within`, `bytesOf` : une sous-vue ne sort pas de sa vue, même si le tampon est plus grand", () => {
    const whole = Uint8Array.from({ length: 32 }, (_, i) => i);
    const part = viewOf(whole, 8, 16);
    expect(part.getUint8(0)).toBe(8);
    expect(within(part, 2, 4).getUint8(0)).toBe(10);
    expect(bytesOf(part, 6)[1]).toBe(15);
    expect(bytesOf(part).buffer).toBe(whole.buffer);
    expect(() => within(part, 2, 9)).toThrow(RangeError);
    expect(() => bytesOf(part, 0, 9)).toThrow(RangeError);
    expect(() => within(part, 5, 4)).toThrow(RangeError);
    expect(() => within(part, -1, 4)).toThrow(RangeError);
    expect(() => part.getUint8(8)).toThrow(RangeError);
  });

  it("`bounded` : `RangeError` devient `corrupt` à l'adresse donnée ; le reste passe", () => {
    expect(bounded("wav", 7, () => 42)).toBe(42);
    const error = (() => {
      try {
        return bounded("matroska", 1234, () => view(1).getUint32(0));
      } catch (e) {
        return e;
      }
    })();
    expect(error).toMatchObject({
      reason: "corrupt",
      format: "matroska",
      offset: 1234,
    });
    expect(() =>
      bounded("wav", 0, () => {
        throw new TypeError("autre");
      }),
    ).toThrow(TypeError);
    expect(() =>
      bounded("wav", 0, () => {
        throw new FormatError("limit", "wav", 3);
      }),
    ).toThrow(FormatError);
  });

  it("`fourcc`, bornes par défaut de D15", () => {
    expect(fourcc(view(0x52, 0x49, 0x46, 0x46, 0xa9), 0)).toBe("RIFF");
    expect(fourcc(view(0x52, 0xa9, 0x6e, 0x61, 0x6d), 1)).toBe("©nam");
    expect(DEFAULT_LIMITS).toEqual({
      maxHeaderBytes: 64 * 2 ** 20,
      maxSampleBytes: 64 * 2 ** 20,
      maxTagBytes: 2 ** 20,
      maxDepth: 32,
      maxEntries: 2 ** 24,
    });
  });
});

describe("format/core — chaînes de codec de WebCodecs, depuis l'enregistrement de configuration", () => {
  it("`avc1.PPCCLL`", () => {
    expect(avcCodec(view(1, 0x64, 0x00, 0x1f, 0xff))).toBe("avc1.64001f");
    expect(avcCodec(view(1, 0x42, 0xc0, 0x0d), "avc3")).toBe("avc3.42c00d");
    expect(() => avcCodec(view(1, 0x64))).toThrow(RangeError);
  });

  it("`hvc1…` (ISO/IEC 14496-15, annexe E)", () => {
    const record = (
      first: number,
      compat: number[],
      constraints: number[],
      level: number,
    ) => view(1, first, ...compat, ...constraints, level);
    // Main, niveau 3.1, bits de compatibilité 1 et 2, contraintes B0.
    expect(
      hevcCodec(record(0x01, [0x60, 0, 0, 0], [0xb0, 0, 0, 0, 0, 0], 93)),
    ).toBe("hvc1.1.6.L93.B0");
    // Main 10, étage haut, niveau 5.1, sans contrainte.
    expect(
      hevcCodec(record(0x22, [0x20, 0, 0, 0], [0, 0, 0, 0, 0, 0], 153), "hev1"),
    ).toBe("hev1.2.4.H153");
    // Espace de profil 1 (A), contraintes sur deux octets.
    expect(
      hevcCodec(record(0x41, [0x40, 0, 0, 0], [0x90, 0x0d, 0, 0, 0, 0], 120)),
    ).toBe("hvc1.A1.2.L120.90.D");
  });

  it("`av01.P.LLT.DD`, `vp09.PP.LL.DD`", () => {
    expect(av1Codec(view(0x81, 0x04, 0x0c, 0))).toBe("av01.0.04M.08");
    expect(av1Codec(view(0x81, 0x2d, 0xcc, 0))).toBe("av01.1.13H.10");
    expect(av1Codec(view(0x81, 0x48, 0x6c, 0))).toBe("av01.2.08M.12");
    expect(vp9Codec(0, 10, 8)).toBe("vp09.00.10.08");
    expect(vp9Codec(2, 41, 10)).toBe("vp09.02.41.10");
  });

  it("`AudioSpecificConfig` : type d'objet, fréquence, canaux", () => {
    // AAC-LC 48 kHz mono ; 44,1 kHz stéréo ; configuration 7 = 8 canaux.
    expect(aacConfig(view(0x11, 0x88))).toEqual({
      objectType: 2,
      sampleRate: 48000,
      channels: 1,
    });
    expect(aacConfig(view(0x12, 0x10))).toEqual({
      objectType: 2,
      sampleRate: 44100,
      channels: 2,
    });
    expect(aacConfig(view(0x11, 0xb8))).toEqual({
      objectType: 2,
      sampleRate: 48000,
      channels: 8,
    });
    // HE-AAC (5) ; fréquence explicite (indice 15) ; canaux décrits dans le flux (0).
    expect(aacConfig(view(0x2b, 0x92)).objectType).toBe(5);
    expect(aacConfig(view(0x17, 0x80)).sampleRate).toBeNull();
    expect(aacConfig(view(0x11, 0x80)).channels).toBeNull();
    // Type d'objet échappé (31) : 32 + 6 bits (xHE-AAC = 42).
    expect(aacConfig(view(0xf9, 0x40)).objectType).toBe(42);
  });

  it("`OpusHead`, `STREAMINFO` de FLAC, PCM", () => {
    const head = view(
      79,
      112,
      117,
      115,
      72,
      101,
      97,
      100,
      1,
      6,
      0x38,
      0x01,
      0x80,
      0xbb,
      0,
      0,
      0,
      0,
      1,
      4,
      2,
    );
    expect(opusHead(head)).toEqual({ channels: 6, preSkip: 312, family: 1 });
    // 4 octets d'en-tête de bloc, puis STREAMINFO : 48 kHz, 6 canaux, 24 bits.
    const info = view(
      0x80,
      0,
      0,
      34,
      0x10,
      0,
      0x10,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0x0b,
      0xb8,
      0x0b,
      0x70,
      0,
      0,
      0,
      0,
    );
    expect(flacStreamInfo(info, 4)).toEqual({
      sampleRate: 48000,
      channels: 6,
      bits: 24,
    });
    expect([
      pcmCodec(16, false, true),
      pcmCodec(24, false, true),
      pcmCodec(32, true, true),
    ]).toEqual(["pcm-s16", "pcm-s24", "pcm-f32"]);
    expect([pcmCodec(16, false, false), pcmCodec(8, false, false)]).toEqual([
      "pcm-s16be",
      "pcm-u8",
    ]);
  });

  it("le registre WebCodecs : ce qu'un navigateur peut décoder, et le reste (serveur seulement)", () => {
    for (const codec of [
      "avc1.64001f",
      "avc3.42c00d",
      "hvc1.1.6.L93.B0",
      "hev1.1.6.L93.B0",
      "av01.0.04M.08",
      "vp09.00.10.08",
      "vp8",
      "opus",
      "flac",
      "mp3",
      "vorbis",
      "mp4a.40.2",
      "mp4a.40.5",
      "mp4a.67",
      "pcm-s16",
      "pcm-s24",
      "pcm-s32",
      "pcm-f32",
      "pcm-u8",
      "ulaw",
      "alaw",
    ])
      expect(inWebCodecs(codec), codec).toBe(true);
    for (const codec of [
      "ac-3",
      "ec-3",
      "mp4v.20",
      "mp4v.61",
      "mp4a.6b",
      "pcm-s16be",
      "pcm-f64",
      "dtsc",
      "mjpeg",
      "avc1",
      "vp09",
      "opusx",
      "",
    ])
      expect(inWebCodecs(codec), codec).toBe(false);
  });

  it("couleur : codes H.273 ↔ noms de WebCodecs", () => {
    const space = colorSpace(9, 16, 9, true);
    expect(space).toEqual({
      primaries: "bt2020",
      transfer: "pq",
      matrix: "bt2020-ncl",
      fullRange: true,
    });
    expect(colorCodes(space)).toEqual([9, 16, 9]);
    expect(colorCodes(colorSpace(1, 13, 0, false))).toEqual([1, 13, 0]);
    // Un code sans nom dans WebCodecs : `null`, réécrit « non précisé » (2).
    expect(colorSpace(22, 4, 14, false)).toEqual({
      primaries: null,
      transfer: null,
      matrix: null,
      fullRange: false,
    });
    expect(colorCodes(colorSpace(22, 4, 14, false))).toEqual([2, 2, 2]);
  });
});

describe("format/core — l'ordre des canaux que fixe le codec (D15)", () => {
  it("FLAC (RFC 9639) et Opus famille 1 / Vorbis (RFC 7845)", () => {
    expect(flacChannelOrder(6)).toEqual(["FL", "FR", "FC", "LFE", "BL", "BR"]);
    expect(flacChannelOrder(8)).toEqual([
      "FL",
      "FR",
      "FC",
      "LFE",
      "BL",
      "BR",
      "SL",
      "SR",
    ]);
    expect(vorbisChannelOrder(6)).toEqual([
      "FL",
      "FC",
      "FR",
      "BL",
      "BR",
      "LFE",
    ]);
    expect(vorbisChannelOrder(8)).toEqual([
      "FL",
      "FC",
      "FR",
      "SL",
      "SR",
      "BL",
      "BR",
      "LFE",
    ]);
    for (let n = 1; n <= 8; n++) {
      expect(flacChannelOrder(n)).toHaveLength(n);
      expect(vorbisChannelOrder(n)).toHaveLength(n);
      expect(new Set(flacChannelOrder(n)).size).toBe(n);
      // Mêmes enceintes, dans un autre ordre (à 5 canaux près : rien à 4).
      expect([...(vorbisChannelOrder(n) ?? [])].toSorted()).toEqual(
        [...(flacChannelOrder(n) ?? [])].toSorted(),
      );
    }
    expect(flacChannelOrder(0)).toBeNull();
    expect(flacChannelOrder(9)).toBeNull();
    expect(vorbisChannelOrder(9)).toBeNull();
    expect(isSpeaker("LFE")).toBe(true);
    expect(isSpeaker("XX")).toBe(false);
  });
});

/**
 * Un format d'essai : chaque morceau est une ligne de texte. Tout ce qu'il
 * n'écrit pas — cycle de vie, ordre, découpage, tampon borné — vient du socle.
 */
class LineMuxer extends ChunkedMuxer {
  protected accept(track: INewTrack): void {
    if (track.kind === "metadata" || track.kind === "text")
      throw this.fail("unsupported");
  }
  protected header(): Promise<void> {
    return this.emit(
      new TextEncoder().encode(`en-tête ${this.tracks.length}\n`),
    );
  }
  protected chunk(samples: readonly IMuxSample[]): Promise<void> {
    const line = samples
      .map((s) => `${s.trackId}:${s.dts}${s.key ? "K" : ""}`)
      .join(" ");
    return this.emit(
      new TextEncoder().encode(`@${this.positionBytes} ${line}\n`),
    );
  }
  protected trailer(): Promise<void> {
    return this.emit(
      new TextEncoder().encode(
        `fin ${this.tracks.map((t) => t.endTicks).join(",")}\n`,
      ),
    );
  }
}

describe("format/core — multiplexer par morceaux (`ChunkedMuxer`), sur un format d'essai", () => {
  const video: INewTrack = {
    kind: "video",
    timescale: 1000,
    isDefault: true,
    webCodecs: true,
    config: { codec: "avc1.64001f", codedWidth: 16, codedHeight: 16 },
    rotation: 0,
    interlaced: "unknown",
  };
  const audio: INewTrack = {
    kind: "audio",
    timescale: 48000,
    isDefault: true,
    webCodecs: true,
    config: { codec: "opus", sampleRate: 48000, numberOfChannels: 2 },
    channelOrder: null,
    delay: null,
  };
  const sample = (
    trackId: number,
    dts: number,
    key = true,
    size = 10,
    duration = 1,
  ): ISample => ({
    trackId,
    dts,
    pts: dts,
    durationTicks: duration,
    key,
    data: new Uint8Array(size),
  });
  const lines = (sink: MemorySink): string[] =>
    new TextDecoder().decode(sink.bytes()).trim().split("\n");

  it("audio seul : un morceau par durée visée", async () => {
    const sink = new MemorySink();
    const muxer = new LineMuxer(sink, "ogg", { chunkSeconds: 1 });
    expect(muxer.addTrack(audio)).toBe(1);
    await muxer.start();
    for (let k = 0; k < 5; k++)
      await muxer.write(sample(1, k * 24000, true, 10, 24000));
    await muxer.finish();
    // `position` : l'adresse du prochain octet écrit (« en-tête 1\n » : 11 octets en UTF-8).
    expect(lines(sink)).toEqual([
      "en-tête 1",
      "@11 1:0K 1:24000K",
      "@29 1:48000K 1:72000K",
      "@51 1:96000K",
      "fin 120000",
    ]);
    expect(sink.closed).toBe(true);
  });

  it("avec de la vidéo : un morceau ne se ferme que sur une image clé de la première piste vidéo ; l'audio suit", async () => {
    const sink = new MemorySink();
    const muxer = new LineMuxer(sink, "webm", { chunkSeconds: 1 });
    muxer.addTrack(audio);
    muxer.addTrack(video);
    await muxer.start();
    await muxer.write(sample(2, 0, true));
    await muxer.write(sample(1, 0));
    await muxer.write(sample(2, 800, false));
    await muxer.write(sample(1, 60000));
    // Durée atteinte, mais ni l'audio ni une image ordinaire ne ferment le morceau.
    await muxer.write(sample(2, 1600, false));
    await muxer.write(sample(1, 96000));
    await muxer.write(sample(2, 2400, true));
    // Image clé avant la durée visée : le morceau continue.
    await muxer.write(sample(2, 2900, true));
    await muxer.finish();
    expect(
      lines(sink)
        .slice(1, -1)
        .map((l) => l.replace(/^@\d+ /, "")),
    ).toEqual(["2:0K 1:0K 2:800 1:60000K 2:1600 1:96000K", "2:2400K 2:2900K"]);
  });

  it("tampon borné : au-delà de `maxChunkBytes`, le morceau est fermé quoi qu'il arrive", async () => {
    const sink = new MemorySink();
    const muxer = new LineMuxer(sink, "webm", {
      chunkSeconds: 100,
      maxChunkBytes: 25,
    });
    muxer.addTrack(video);
    await muxer.start();
    for (let k = 0; k < 5; k++) await muxer.write(sample(1, k, k === 0));
    // Un échantillon plus gros que la borne part seul.
    await muxer.write(sample(1, 5, false, 500));
    await muxer.write(sample(1, 6, false));
    await muxer.finish();
    expect(
      lines(sink)
        .slice(1, -1)
        .map((l) => l.replace(/^@\d+ /, "")),
    ).toEqual(["1:0K 1:1", "1:2 1:3", "1:4", "1:5", "1:6"]);
  });

  it("`order` : dts qui recule dans une piste, ou absent ; le pts sert de dts quand il manque", async () => {
    const muxer = new LineMuxer(new MemorySink(), "webm");
    muxer.addTrack(audio);
    muxer.addTrack(audio);
    await muxer.start();
    await muxer.write(sample(1, 100));
    await muxer.write(sample(2, 50));
    await muxer.write(sample(1, 100));
    expect(await faultOf(() => muxer.write(sample(1, 99)))).toBe("order");
    expect(
      await faultOf(() =>
        muxer.write({ ...sample(1, 0), dts: null, pts: null }),
      ),
    ).toBe("order");
    await muxer.write({ ...sample(1, 0), dts: null, pts: 200 });
    expect(await faultOf(() => muxer.write(sample(1, 150)))).toBe("order");
  });

  it("`state` : chaque appel hors du cycle de vie ; `unsupported` : la piste que le format refuse", async () => {
    const sink = new MemorySink();
    const muxer = new LineMuxer(sink, "webm");
    expect(await faultOf(() => muxer.start())).toBe("state");
    expect(
      await faultOf(() =>
        muxer.addTrack({
          kind: "metadata",
          mime: "text/plain",
          timescale: 1,
          isDefault: false,
          webCodecs: false,
        }),
      ),
    ).toBe("unsupported");
    muxer.addTrack(audio);
    expect(await faultOf(() => muxer.write(sample(1, 0)))).toBe("state");
    expect(await faultOf(() => muxer.flush())).toBe("state");
    expect(await faultOf(() => muxer.finish())).toBe("state");
    await muxer.start();
    expect(await faultOf(() => muxer.start())).toBe("state");
    expect(await faultOf(() => muxer.addTrack(audio))).toBe("state");
    expect(await faultOf(() => muxer.write(sample(2, 0)))).toBe("state");
    expect(await faultOf(() => muxer.write(sample(0, 0)))).toBe("state");
    expect(await faultOf(() => muxer.write(sample(1.5, 0)))).toBe("state");
    await muxer.finish();
    expect(await faultOf(() => muxer.write(sample(1, 0)))).toBe("state");
    expect(await faultOf(() => muxer.flush())).toBe("state");
    expect(await faultOf(() => muxer.finish())).toBe("state");
    expect(sink.closed).toBe(true);
  });
});
