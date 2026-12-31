/**
 * `media/format/mp4` — ÉCRITURE fragmentée (ADR `0034-media-contrat.md`, D15,
 * #1227), prouvée par l'aller-retour : une fixture de ffmpeg est lue, réécrite
 * par `Mp4Muxer`, puis relue par la lib ET par ffmpeg —
 * `ffprobe -show_packets -show_data_hash sha256` rend les mêmes paquets que
 * sur la fixture, et `ffmpeg -i out.mp4 -f null -` décode sans erreur.
 *
 * Les fixtures et leurs commandes : `fixtures/mp4/index.ts`.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { FormatError, bytesSource } from "../src/format/core/index";
import type {
  IAudioConfig,
  IChunkOptions,
  IMediaInfo,
  INewTrack,
  ISample,
  ITrack,
  Speaker,
} from "../src/format/core/index";
import { Mp4Demuxer } from "../src/format/mp4/demux";
import { Mp4Muxer } from "../src/format/mp4/mux";
import {
  fileByteSink,
  fileByteSource,
} from "../src/server/fileSource";
import {
  FFMPEG,
  ffmpegDecodeErrors,
  ffprobePackets,
  ffprobeStreams,
} from "./fixtures/ffprobe";
import { MemorySink, drain, sha256 } from "./fixtures/formatFuzz";
import { findBox } from "./fixtures/isoBoxes";
import { MP4_DIR, MP4_FIXTURES, mp4Fixture } from "./fixtures/mp4/index";

// ffmpeg et ffprobe sont lancés par fixture : sur une machine chargée, 5 s ne suffisent pas.
vi.setConfig({ testTimeout: 60_000 });

const TMP = mkdtempSync(join(tmpdir(), "mp4-mux-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const read = (bytes: Uint8Array) => drain(new Mp4Demuxer(bytesSource(bytes)));

/** La piste telle que l'écrivain la reçoit : sans ce qu'il attribue. */
const asNew = (track: ITrack): INewTrack => {
  const { id: _, durationTicks: __, ...rest } = track;
  return rest;
};

async function faultOf(run: () => unknown): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof FormatError) return error.reason;
    throw error;
  }
  return "aucun refus";
}

/** Écrit ces pistes et ces échantillons ; rend les octets et la cible. */
async function mux(
  tracks: readonly INewTrack[],
  samples: readonly ISample[],
  options: IChunkOptions & { readonly rewind?: boolean } = {},
): Promise<{ bytes: Uint8Array; sink: MemorySink }> {
  const sink = new MemorySink({ rewind: options.rewind ?? true });
  const muxer = new Mp4Muxer(sink, options);
  for (const t of tracks) muxer.addTrack(t);
  await muxer.start();
  for (const s of samples) await muxer.write(s);
  await muxer.finish();
  return { bytes: sink.bytes(), sink };
}

/** Lit une fixture et la réécrit : pistes renumérotées 1..n dans leur ordre. */
async function remux(
  name: string,
  options: IChunkOptions & { readonly rewind?: boolean } = {},
): Promise<{ source: Awaited<ReturnType<typeof read>>; bytes: Uint8Array }> {
  const source = await read(mp4Fixture(name));
  const ids = source.info.tracks.map((t) => t.id);
  const { bytes } = await mux(
    source.info.tracks.map(asNew),
    source.samples.map((s) => ({ ...s, trackId: ids.indexOf(s.trackId) + 1 })),
    options,
  );
  return { source, bytes };
}

const digest = (samples: readonly ISample[], id: number) =>
  samples
    .filter((s) => s.trackId === id)
    .map((s) => [s.dts, s.pts, s.durationTicks, s.key, sha256(s.data)]);

/** Les fragments d'un fichier : par `moof`, par piste, les drapeaux d'image clé du premier échantillon. */
async function fragments(bytes: Uint8Array): Promise<number> {
  let count = 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; at + 8 <= bytes.length; at += view.getUint32(at))
    if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === "moof")
      count++;
  return count;
}

/** Les codecs que la table sait écrire, chacun par une fixture de ffmpeg. */
const ROUND_TRIPS = [
  "pcm-s16.mp4",
  "pcm-s24-51.mp4",
  "pcm-s24-51side.mp4",
  "pcm-s24-71.mp4",
  "pcm-f32.mp4",
  "pcm-96k.mp4",
  "flac.mp4",
  "flac-51.mp4",
  "flac-71.mp4",
  "opus.mp4",
  "opus-51.mp4",
  "avc-aac-progressive.mp4",
  "avc-aac-fragmented.mp4",
  "avc3-fragmented.mp4",
  "hevc-hvc1.mp4",
  "hevc-hev1.mp4",
  "av1.mp4",
  "vp9.mp4",
  "avc-rotated-anamorphic.mp4",
];

/** La configuration sans sa `description` : absente, pas `undefined`. */
function undescribed<T extends { description?: unknown }>(
  config: T,
): Omit<T, "description"> {
  const { description: _description, ...rest } = config;
  return rest;
}

describe("mp4 — aller-retour : fixture ffmpeg → lecture → écriture → lecture", () => {
  it.each(ROUND_TRIPS)(
    "%s : mêmes pistes, mêmes échantillons",
    async (name) => {
      const { source, bytes } = await remux(name);
      const back = await read(bytes);
      expect(back.info.tracks).toHaveLength(source.info.tracks.length);
      source.info.tracks.forEach((track, i) => {
        const again = back.info.tracks[i];
        if (again === undefined) throw new Error("piste perdue");
        // Tout ce que le conteneur porte de la piste est relu à l'identique ;
        // la durée, elle, vient du dernier fragment.
        const { id: _, durationTicks: __, ...before } = track;
        const { id: id2, durationTicks: ___, ...after } = again;
        if (before.kind === "audio" && after.kind === "audio") {
          // Amorçage relu égal ; le remplissage ne se dit pas en fragmenté.
          expect(after.delay?.primingFrames ?? 0).toBe(
            before.delay?.primingFrames ?? 0,
          );
          expect({ ...after, delay: null }).toEqual({ ...before, delay: null });
        } else if (before.kind === "video" && after.kind === "video") {
          // Le rapport d'aspect revient réduit : même rapport.
          const ratio = (c: typeof before.config): number =>
            (c.displayAspectWidth ?? c.codedWidth) /
            (c.displayAspectHeight ?? c.codedHeight);
          expect(ratio(after.config)).toBeCloseTo(ratio(before.config), 9);
          const strip = (t: typeof before) => ({
            ...t,
            config: {
              ...t.config,
              displayAspectWidth: 0,
              displayAspectHeight: 0,
            },
          });
          expect(strip(after)).toEqual(strip(before));
        } else expect(after).toEqual(before);
        expect(digest(back.samples, id2)).toEqual(
          digest(source.samples, track.id),
        );
      });
    },
  );

  it.skipIf(!FFMPEG).each(ROUND_TRIPS)(
    "%s : ffprobe rend les mêmes paquets que sur la fixture, ffmpeg décode sans erreur",
    { timeout: 30_000 },
    async (name) => {
      const { bytes } = await remux(name);
      const out = join(TMP, `rt-${name}`);
      writeFileSync(out, bytes);
      const theirs = ffprobePackets(join(MP4_DIR, name));
      const ours = ffprobePackets(out);
      expect(ours.length).toBeGreaterThan(0);
      expect(
        ours
          .map((p) => [p.stream, p.dts, p.pts, p.size, p.key, p.sha256])
          .toSorted(),
      ).toEqual(
        theirs
          .map((p) => [p.stream, p.dts, p.pts, p.size, p.key, p.sha256])
          .toSorted(),
      );
      // Les durées aussi, sauf celle que ffmpeg déduit pour le dernier paquet
      // d'une piste dans un fichier progressif.
      const durations = (list: typeof ours, stream: number) =>
        list
          .filter((p) => p.stream === stream)
          .map((p) => p.duration)
          .slice(0, -1);
      // VP9 fragmenté : ffprobe ne rend pas la durée des paquets (« N/A »,
      // y compris sur un fichier que ffmpeg fragmente lui-même) ; la relecture
      // par la lib, ci-dessus, la vérifie.
      for (const stream of new Set(ours.map((p) => p.stream)))
        if (name !== "vp9.mp4")
          expect(durations(ours, stream)).toEqual(durations(theirs, stream));
      expect(ffmpegDecodeErrors(out)).toBe("");
      // ffprobe reconnaît les mêmes flux.
      // Pixels carrés : dits (`pasp` 1:1) ou non, c'est la même chose.
      // FLAC à 6 canaux : ffmpeg nomme « 5.1(side) » ce que RFC 9639 et D15
      // nomment arrière ; la lib l'écrit en clair (`chnl`), ffmpeg lit « 5.1 ».
      const streams = (file: string) =>
        ffprobeStreams(file).map((s) => [
          s.codec_name,
          s.profile,
          s.width,
          s.height,
          s.sample_rate,
          s.channels,
          name === "flac-51.mp4" ? "5.1" : s.channel_layout,
          s.time_base,
          s.sample_aspect_ratio === "1:1" ? undefined : s.sample_aspect_ratio,
        ]);
      expect(streams(out)).toEqual(streams(join(MP4_DIR, name)));
    },
  );
});

describe("mp4 — la table des codecs : hors d'elle, `unsupported` à `addTrack`", () => {
  const audio = (
    codec: string,
    config: Partial<IAudioConfig> = {},
    channelOrder: readonly Speaker[] | null = null,
  ): INewTrack => ({
    kind: "audio",
    timescale: 48000,
    isDefault: true,
    webCodecs: true,
    config: { codec, sampleRate: 48000, numberOfChannels: 2, ...config },
    channelOrder,
    delay: null,
  });
  const add = (track: INewTrack) => () =>
    new Mp4Muxer(new MemorySink()).addTrack(track);

  it("un codec absent de la table, ou décrit seulement (AC-3, MPEG-4 partie 2, PCM gros-boutiste)", async () => {
    for (const codec of [
      "vorbis",
      "ac-3",
      "ec-3",
      "mp3",
      "pcm-s16be",
      "pcm-u8",
      "mp4a.6b",
      "ulaw",
    ])
      expect(await faultOf(add(audio(codec))), codec).toBe("unsupported");
    for (const name of [
      "ac3.mp4",
      "eac3.mp4",
      "mp3.mp4",
      "mpeg4-part2.mp4",
      "mpeg2.mp4",
      "pcm-s16be.mp4",
    ]) {
      const [track] = (await read(mp4Fixture(name))).info.tracks;
      if (track === undefined) throw new Error("piste absente");
      expect(await faultOf(add(asNew(track))), name).toBe("unsupported");
    }
  });

  it("AAC : une description qui est le descripteur ES ENTIER (Safari 27.2) est réduite à son AudioSpecificConfig — relue 48 kHz, 2 canaux, comme celle de Chrome", async () => {
    const asc = Uint8Array.of(0x11, 0x90);
    // Relevée dans une prise Safari du 12/12 (ES_Descriptor, tailles sur 4 octets).
    const safari = Uint8Array.from([
      0x03, 0x80, 0x80, 0x80, 0x22, 0x00, 0x00, 0x00, 0x04, 0x80, 0x80, 0x80,
      0x14, 0x40, 0x14, 0x00, 0x18, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x05, 0x80, 0x80, 0x80, 0x02, 0x11, 0x90, 0x06, 0x80, 0x80,
      0x80, 0x01, 0x02,
    ]);
    for (const description of [asc, safari]) {
      const { bytes } = await mux([audio("mp4a.40.2", { description })], []);
      const [track] = (await read(bytes)).info.tracks;
      if (track?.kind !== "audio") throw new Error("piste son absente");
      const d = track.config.description;
      expect([
        track.config.codec,
        track.config.sampleRate,
        track.config.numberOfChannels,
        d instanceof Uint8Array ? [...d] : null,
      ]).toEqual(["mp4a.40.2", 48000, 2, [0x11, 0x90]]);
    }
  });

  it("une piste à qui il manque ce que sa boîte exige : jamais un fichier faux", async () => {
    // AAC, FLAC sans description ; description FLAC qui n'en est pas une.
    expect(await faultOf(add(audio("mp4a.40.2")))).toBe("unsupported");
    expect(await faultOf(add(audio("flac")))).toBe("unsupported");
    expect(
      await faultOf(add(audio("flac", { description: new Uint8Array(42) }))),
    ).toBe("unsupported");
    // Opus à plus de deux canaux sans en-tête : la table des canaux manque.
    expect(await faultOf(add(audio("opus", { numberOfChannels: 6 })))).toBe(
      "unsupported",
    );
    // PCM, FLAC : un ordre de canaux qui n'est pas celui de la piste.
    expect(await faultOf(add(audio("pcm-s24", {}, ["FL"])))).toBe(
      "unsupported",
    );
    // H.264 sans `avcC` (Annex B) : pas écrit.
    const video: INewTrack = {
      kind: "video",
      timescale: 90000,
      isDefault: true,
      webCodecs: true,
      config: { codec: "avc1.64001f", codedWidth: 16, codedHeight: 16 },
      rotation: 0,
      interlaced: "unknown",
    };
    expect(await faultOf(add(video))).toBe("unsupported");
    expect(
      await faultOf(
        add({ ...video, config: { ...video.config, codec: "mp4v.20" } }),
      ),
    ).toBe("unsupported");
    expect(
      await faultOf(
        add({ ...video, config: { ...video.config, codec: "vp09" } }),
      ),
    ).toBe("unsupported");
  });

  it.skipIf(!FFMPEG)(
    "sans description : Opus, AV1 et VP9 s'écrivent depuis leurs paramètres, et ffmpeg les relit",
    async () => {
      for (const name of ["opus.mp4", "av1.mp4", "vp9.mp4"]) {
        const source = await read(mp4Fixture(name));
        const [track] = source.info.tracks;
        if (
          track === undefined ||
          track.kind === "metadata" ||
          track.kind === "text"
        )
          throw new Error("piste absente");
        let bare: INewTrack =
          track.kind === "audio"
            ? {
                ...asNew(track),
                kind: "audio",
                config: undescribed(track.config),
                delay: track.delay,
                channelOrder: track.channelOrder,
              }
            : {
                ...asNew(track),
                kind: "video",
                config: undescribed(track.config),
                rotation: track.rotation,
                interlaced: track.interlaced,
              };
        // AV1 sans `configOBUs` : `colr` exigé (AV1 dans ISO BMFF §2.3.4),
        // donc un espace de couleurs ; sans lui, pas écrit.
        if (bare.kind === "video" && name === "av1.mp4") {
          expect(await faultOf(() => mux([bare], []))).toBe("unsupported");
          bare = {
            ...bare,
            config: {
              ...bare.config,
              colorSpace: {
                primaries: "bt709",
                transfer: "bt709",
                matrix: "bt709",
                fullRange: false,
              },
            },
          };
        }
        const { bytes } = await mux([bare], source.samples);
        const out = join(TMP, `bare-${name}`);
        writeFileSync(out, bytes);
        expect(ffmpegDecodeErrors(out), name).toBe("");
        const again = (await read(bytes)).info.tracks[0];
        expect(
          (again?.kind === "audio" || again?.kind === "video") &&
            again.config.codec,
        ).toBe(track.config.codec);
        // Opus : l'amorçage dit par la piste devient le pré-saut de `dOps`.
        if (again?.kind === "audio")
          expect(again.delay?.primingFrames).toBe(312);
      }
    },
  );
});

describe("mp4 — Opus : amorçage et pré-roulage", () => {
  it("l'amorçage (312 trames) est relu égal, porté par `elst` et par `dOps`", async () => {
    const { bytes, source } = await remux("opus.mp4");
    const [before] = source.info.tracks;
    const [after] = (await read(bytes)).info.tracks;
    expect(before?.kind === "audio" && before.delay?.primingFrames).toBe(312);
    expect(after?.kind === "audio" && after.delay?.primingFrames).toBe(312);
    const view = new DataView(bytes.buffer);
    const elst = findBox(bytes, "moov/trak/edts/elst");
    // Un montage : durée ouverte, temps média 312, vitesse 1.
    expect([
      view.getUint32(elst.body + 4),
      view.getUint32(elst.body + 12),
    ]).toEqual([1, 312]);
    const dOps = findBox(bytes, "moov/trak/mdia/minf/stbl/stsd/Opus/dOps");
    expect(view.getUint16(dOps.body + 2)).toBe(312);
  });

  it("le pré-roulage de 80 ms est dit par `sbgp` + `sgpd` `roll` dans chaque fragment : −4 paquets de 20 ms", async () => {
    const { bytes } = await remux("opus.mp4", { chunkSeconds: 0.25 });
    const view = new DataView(bytes.buffer);
    const sbgp = findBox(bytes, "moof/traf/sbgp");
    const sgpd = findBox(bytes, "moof/traf/sgpd");
    const trun = findBox(bytes, "moof/traf/trun");
    expect(
      String.fromCharCode(...bytes.subarray(sbgp.body + 4, sbgp.body + 8)),
    ).toBe("roll");
    // Tous les échantillons du fragment, dans le groupe 1 décrit ICI (0x10001).
    expect([
      view.getUint32(sbgp.body + 12),
      view.getUint32(sbgp.body + 16),
    ]).toEqual([view.getUint32(trun.body + 4), 0x10001]);
    expect(view.getInt16(sgpd.body + 16)).toBe(-4);
    // Les autres codecs n'ont pas de pré-roulage.
    const flac = (await remux("flac.mp4")).bytes;
    expect(() => findBox(flac, "moof/traf/sgpd")).toThrow();
  });

  it("des durées de paquet variables sont écrites telles quelles", async () => {
    const source = await read(mp4Fixture("opus.mp4"));
    const [track] = source.info.tracks;
    if (track === undefined) throw new Error("piste absente");
    let dts = 0;
    const uneven: ISample[] = [];
    for (const [i, s] of source.samples.slice(0, 12).entries()) {
      const duration = [120, 240, 480, 960, 1920, 2880].at(i % 6) ?? 960;
      uneven.push({ ...s, trackId: 1, dts, pts: dts, durationTicks: duration });
      dts += duration;
    }
    const back = await read((await mux([asNew(track)], uneven)).bytes);
    expect(back.samples.map((s) => [s.dts, s.durationTicks])).toEqual(
      uneven.map((s) => [s.dts, s.durationTicks]),
    );
  });
});

describe("mp4 — fragments", () => {
  it("avec de la vidéo, chaque fragment s'ouvre sur une image clé", async () => {
    const { bytes, source } = await remux("avc-aac-progressive.mp4", {
      chunkSeconds: 0.2,
    });
    const keys = source.samples.filter((s) => s.trackId === 1 && s.key).length;
    expect(keys).toBeGreaterThan(2);
    // Images clés toutes les 0,48 s, fragments visés de 0,2 s : un par image clé.
    expect(await fragments(bytes)).toBe(keys);
    const demuxer = new Mp4Demuxer(bytesSource(bytes));
    await demuxer.open();
    // `mfra` : un point d'accès par fragment ; chaque saut tombe sur une image clé.
    for (const t of [0.1, 0.5, 0.99]) {
      await demuxer.seek(t);
      for await (const s of demuxer.samples({ tracks: [1] })) {
        expect(s.key).toBe(true);
        break;
      }
    }
  });

  it("sans vidéo, un fragment par durée visée ; `flush` ferme le fragment en cours", async () => {
    const source = await read(mp4Fixture("flac.mp4"));
    const tracks = source.info.tracks.map(asNew);
    // 1 s de FLAC en paquets de 4608 trames (96 ms).
    expect(
      await fragments(
        (await mux(tracks, source.samples, { chunkSeconds: 0.3 })).bytes,
      ),
    ).toBe(4);
    expect(
      await fragments(
        (await mux(tracks, source.samples, { chunkSeconds: 10 })).bytes,
      ),
    ).toBe(1);
    const sink = new MemorySink();
    const muxer = new Mp4Muxer(sink, { chunkSeconds: 10 });
    muxer.addTrack(tracks[0] as INewTrack);
    await muxer.start();
    const header = sink.length;
    await muxer.write(source.samples[0] as ISample);
    expect(sink.length).toBe(header);
    await muxer.flush();
    expect(sink.length).toBeGreaterThan(
      header + (source.samples[0]?.data.length ?? 0),
    );
    await muxer.flush();
    // Un fragment part en UNE écriture : entier dans la cible, ou absent.
    expect(sink.writes).toBe(2);
  });

  it("tampon borné : au-delà de `maxChunkBytes` le fragment est fermé, image clé ou non", async () => {
    const source = await read(mp4Fixture("avc-aac-progressive.mp4"));
    const tracks = source.info.tracks.map(asNew);
    const largest = Math.max(...source.samples.map((s) => s.data.length));
    const { bytes } = await mux(tracks, source.samples, {
      chunkSeconds: 100,
      maxChunkBytes: 4096,
    });
    expect(await fragments(bytes)).toBeGreaterThan(5);
    // Aucun `mdat` ne dépasse la borne de plus d'un échantillon.
    const view = new DataView(bytes.buffer);
    for (let at = 0; at + 8 <= bytes.length; at += view.getUint32(at))
      if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === "mdat")
        expect(view.getUint32(at)).toBeLessThanOrEqual(4096 + largest + 8);
    // Rien n'est perdu ni réordonné.
    const back = await read(bytes);
    expect(digest(back.samples, 1)).toEqual(digest(source.samples, 1));
    expect(digest(back.samples, 2)).toEqual(digest(source.samples, 2));
  });

  it("durée : écrite dans `mehd` si la cible sait revenir en arrière, sinon estimée par `mfra`", async () => {
    const rewound = await remux("flac.mp4", { rewind: true });
    const info = (await read(rewound.bytes)).info;
    expect(info.durationS).toBe(1);
    expect(info.notes).toEqual([]);
    const streamed = await remux("flac.mp4", { rewind: false });
    const estimated = (await read(streamed.bytes)).info;
    expect(estimated.durationS).toBe(1);
    expect(estimated.notes).toEqual(["duration-estimated"]);
  });

  it("horodatages au-delà de 32 bits : `tfdt` sur 64 bits", async () => {
    const source = await read(mp4Fixture("flac.mp4"));
    const far = 2 ** 40;
    const shifted = source.samples.map((s) => ({
      ...s,
      dts: (s.dts ?? 0) + far,
      pts: (s.pts ?? 0) + far,
    }));
    const back = await read(
      (await mux(source.info.tracks.map(asNew), shifted)).bytes,
    );
    expect(back.samples.map((s) => s.dts)).toEqual(shifted.map((s) => s.dts));
  });
});

describe("mp4 — refus de l'écrivain", () => {
  const setup = async () => {
    const source = await read(mp4Fixture("avc-aac-progressive.mp4"));
    const sink = new MemorySink();
    const muxer = new Mp4Muxer(sink);
    for (const t of source.info.tracks) muxer.addTrack(asNew(t));
    return { source, sink, muxer };
  };

  it("`order` : un dts qui recule dans une piste, ou un échantillon sans horodatage", async () => {
    const { source, muxer } = await setup();
    await muxer.start();
    const video = source.samples.filter((s) => s.trackId === 1);
    await muxer.write(video[1] as ISample);
    expect(await faultOf(() => muxer.write(video[0] as ISample))).toBe("order");
    expect(
      await faultOf(() =>
        muxer.write({ ...(video[2] as ISample), dts: null, pts: null }),
      ),
    ).toBe("order");
    // Une autre piste garde son propre ordre ; un dts égal est admis.
    await muxer.write(source.samples.find((s) => s.trackId === 2) as ISample);
    await muxer.write(video[1] as ISample);
  });

  it("`state` : écrire avant `start` ou après `finish`, ajouter une piste trop tard, piste inconnue, démarrer sans piste", async () => {
    const { source, sink, muxer } = await setup();
    const [sample] = source.samples;
    if (sample === undefined) throw new Error("échantillon absent");
    expect(await faultOf(() => muxer.write(sample))).toBe("state");
    expect(await faultOf(() => muxer.flush())).toBe("state");
    await muxer.start();
    expect(await faultOf(() => muxer.start())).toBe("state");
    expect(
      await faultOf(() =>
        muxer.addTrack(asNew(source.info.tracks[0] as ITrack)),
      ),
    ).toBe("state");
    expect(await faultOf(() => muxer.write({ ...sample, trackId: 9 }))).toBe(
      "state",
    );
    await muxer.write(sample);
    await muxer.finish();
    expect(sink.closed).toBe(true);
    expect(await faultOf(() => muxer.write(sample))).toBe("state");
    expect(await faultOf(() => muxer.finish())).toBe("state");
    expect(await faultOf(() => new Mp4Muxer(new MemorySink()).start())).toBe(
      "state",
    );
  });

  it("`limit` : un fragment de 2 Gio ou plus ne s'écrit pas (adresses sur 32 bits signés) — refusé avant d'être alloué", async () => {
    const source = await read(mp4Fixture("flac.mp4"));
    const [track] = source.info.tracks;
    if (track === undefined) throw new Error("piste absente");
    const muxer = new Mp4Muxer(new MemorySink(), {
      chunkSeconds: 1e9,
      maxChunkBytes: 2 ** 40,
    });
    muxer.addTrack(asNew(track));
    await muxer.start();
    // Huit fois le même tampon de 256 Mio : 2 Gio annoncés, 256 Mio en mémoire.
    const data = new Uint8Array(2 ** 28);
    for (let k = 0; k < 8; k++)
      await muxer.write({
        trackId: 1,
        dts: k,
        pts: k,
        durationTicks: 1,
        key: true,
        data,
      });
    expect(await faultOf(() => muxer.flush())).toBe("limit");
  });
});

describe("mp4 — piste de métadonnées horodatées (`mett`), langue, nom, piste par défaut", () => {
  const MIME = "application/vnd.nodefony.scene+json";
  const scene = async () => {
    const source = await read(mp4Fixture("pcm-s24-51side.mp4"));
    const [audio] = source.info.tracks;
    if (audio === undefined) throw new Error("piste absente");
    const events = [0, 1024, 2048].map((dts, i) => ({
      trackId: 2,
      dts,
      pts: dts,
      durationTicks: 1024,
      key: true,
      data: new TextEncoder().encode(
        JSON.stringify({ fragment: i, é: "placé" }),
      ),
    }));
    const tracks: INewTrack[] = [
      {
        ...asNew(audio),
        language: "fra",
        label: "Voix — gauche",
        isDefault: true,
      },
      {
        kind: "metadata",
        mime: MIME,
        timescale: 48000,
        isDefault: false,
        webCodecs: false,
        language: "fr-CA",
        label: "scène",
      },
    ];
    return {
      source,
      events,
      ...(await mux(tracks, [...source.samples, ...events])),
    };
  };

  it("relue : son type MIME, ses échantillons, à la trame près", async () => {
    const { bytes, events, source } = await scene();
    const back = await read(bytes);
    expect(
      back.info.tracks.map((t) => [
        t.kind,
        t.language,
        t.label,
        t.isDefault,
        t.timescale,
      ]),
    ).toEqual([
      ["audio", "fra", "Voix — gauche", true, 48000],
      ["metadata", "fr-CA", "scène", false, 48000],
    ]);
    const [, meta] = back.info.tracks;
    expect(meta?.kind === "metadata" && meta.mime).toBe(MIME);
    expect(meta?.webCodecs).toBe(false);
    expect(digest(back.samples, 2)).toEqual(digest(events, 2));
    expect(digest(back.samples, 1)).toEqual(
      digest(source.samples, source.info.tracks[0]?.id ?? 0),
    );
    const text = back.samples
      .filter((s) => s.trackId === 2)
      .map((s) => new TextDecoder().decode(s.data));
    expect(text[2]).toBe('{"fragment":2,"é":"placé"}');
  });

  it.skipIf(!FFMPEG)(
    "ffmpeg lit le fichier, joue l'audio et ne bute pas sur la piste `mett`",
    async () => {
      const { bytes } = await scene();
      const out = join(TMP, "scene.mp4");
      writeFileSync(out, bytes);
      expect(ffmpegDecodeErrors(out)).toBe("");
      const streams = ffprobeStreams(out);
      expect(streams.map((s) => [s.codec_type, s.codec_tag_string])).toEqual([
        ["audio", "ipcm"],
        ["data", "mett"],
      ]);
      expect(streams[0]?.channel_layout).toBe("5.1(side)");
    },
  );
});

describe.skipIf(!FFMPEG)(
  "mp4 — l'ordre des canaux écrit, par une impulsion par canal",
  () => {
    /** Décode par ffmpeg en PCM 16 bits et rend, pour chaque impulsion, le canal qui claque. */
    const firing = (file: string, channels: number): number[] => {
      const run = spawnSync(
        "ffmpeg",
        ["-v", "error", "-i", file, "-f", "s16le", "-"],
        { maxBuffer: 64 * 1024 * 1024 },
      );
      const pcm = new Int16Array(
        run.stdout.buffer,
        run.stdout.byteOffset,
        run.stdout.length >> 1,
      );
      const out: number[] = [];
      for (let frame = 100; frame * channels < pcm.length; frame += 100) {
        let best = 0;
        for (let c = 1; c < channels; c++)
          if (
            Math.abs(pcm[frame * channels + c] ?? 0) >
            Math.abs(pcm[frame * channels + best] ?? 0)
          )
            best = c;
        if (Math.abs(pcm[frame * channels + best] ?? 0) > 8000) out.push(best);
      }
      return out;
    };

    it.each([
      ["pcm-s24-51.mp4", "5.1", 6],
      ["pcm-s24-51side.mp4", "5.1(side)", 6],
      ["pcm-s24-71.mp4", "7.1", 8],
      ["flac-51.mp4", "5.1", 6],
      ["flac-71.mp4", "7.1", 8],
    ] as const)(
      "%s réécrit : ffmpeg y voit la disposition %s, l'impulsion c dans le canal c",
      async (name, layout, channels) => {
        const { bytes } = await remux(name);
        const out = join(TMP, `ch-${name}`);
        writeFileSync(out, bytes);
        expect(ffprobeStreams(out)[0]?.channel_layout).toBe(layout);
        expect(firing(out, channels)).toEqual(
          Array.from({ length: channels }, (_, c) => c),
        );
        // Et la fixture elle-même, par le même chemin : le témoin.
        expect(firing(join(MP4_DIR, name), channels)).toEqual(
          Array.from({ length: channels }, (_, c) => c),
        );
      },
    );
  },
);

describe("mp4 — fichier du serveur (`FileHandle`)", () => {
  it("écrit par `fileByteSink` (durée reprise par `writeAt`), relu par `fileByteSource`", async () => {
    const source = await read(mp4Fixture("flac.mp4"));
    const path = join(TMP, "server.mp4");
    const muxer = new Mp4Muxer(fileByteSink(await open(path, "w")));
    for (const t of source.info.tracks) muxer.addTrack(asNew(t));
    await muxer.start();
    for (const s of source.samples) await muxer.write(s);
    await muxer.finish();
    const handle = await open(path, "r");
    try {
      const back = await drain(new Mp4Demuxer(await fileByteSource(handle)));
      expect(back.info.durationS).toBe(1);
      expect(back.info.notes).toEqual([]);
      expect(digest(back.samples, 1)).toEqual(digest(source.samples, 1));
    } finally {
      await handle.close();
    }
  });
});

it("chaque fixture d'aller-retour a sa commande ffmpeg", () => {
  for (const name of ROUND_TRIPS) expect(MP4_FIXTURES[name]).toBeDefined();
});

export type { IMediaInfo };
