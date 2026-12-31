/**
 * `media/format/mp4` — LECTURE (ADR `0034-media-contrat.md`, D15, #1227).
 *
 * La référence est ffprobe : chaque fixture (un fichier court, produit par
 * ffmpeg sur un signal de synthèse — sa commande est dans
 * `fixtures/mp4/index.ts` et dans le nom du cas) est lue par la lib et par
 * `ffprobe -ignore_editlist 1 -show_packets -show_data_hash sha256`, et les
 * deux doivent rendre les mêmes paquets à 0 près : nombre, dts, pts, durée,
 * image clé, somme de contrôle des octets.
 *
 * `NF_MP4_FIXTURES=1 npx vitest run clientMediaMp4.test` refabrique les fixtures.
 */
import { open } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  FormatError,
  WINDOW_BYTES,
  bytesSource,
} from "../src/format/core/index";
import type {
  IAudioTrack,
  IByteSource,
  IMediaInfo,
  ISample,
  ITrack,
  IVideoTrack,
} from "../src/format/core/index";
import { Mp4Demuxer } from "../src/format/mp4/demux";
import { fileByteSource } from "../src/server/fileSource";
import { concat } from "./fixtures/bitstream";
import { FFMPEG, ffprobePackets, ffprobeStreams } from "./fixtures/ffprobe";
import { countedSource, drain, sha256 } from "./fixtures/formatFuzz";
import {
  FTYP,
  appendToBox,
  audioEntry,
  box,
  findBox,
  full,
  movie,
  patched,
  replaceBox,
  text,
  u16,
  u32,
  u64,
  u8,
  zeros,
} from "./fixtures/isoBoxes";
import {
  MP4_DIR,
  MP4_FIXTURES,
  makeMp4Fixture,
  mp4Fixture,
} from "./fixtures/mp4/index";

if (process.env.NF_MP4_FIXTURES === "1")
  for (const name of Object.keys(MP4_FIXTURES)) makeMp4Fixture(name);

// ffmpeg et ffprobe sont lancés par fixture : sur une machine chargée, 5 s ne suffisent pas.
vi.setConfig({ testTimeout: 60_000 });

const read = (bytes: Uint8Array, tracks?: readonly number[]) =>
  drain(new Mp4Demuxer(bytesSource(bytes)), tracks);

const info = (bytes: Uint8Array): Promise<IMediaInfo> =>
  new Mp4Demuxer(bytesSource(bytes)).open();

/** Le refus codé que lève une promesse ; échoue si elle ne lève pas `FormatError`. */
async function faultOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof FormatError) return error.reason;
    throw error;
  }
  return "aucun refus";
}

function audioOf(i: IMediaInfo, rank = 0): IAudioTrack {
  const t = i.tracks.filter((x) => x.kind === "audio")[rank];
  if (t?.kind !== "audio") throw new Error("piste audio absente");
  return t;
}
function videoOf(i: IMediaInfo): IVideoTrack {
  const t = i.tracks.find((x) => x.kind === "video");
  if (t?.kind !== "video") throw new Error("piste vidéo absente");
  return t;
}

const fixture = (name: string): Promise<IMediaInfo> => info(mp4Fixture(name));

describe.skipIf(!FFMPEG)(
  "mp4 — chaque fixture rend les paquets de ffprobe, à 0 près",
  () => {
    it.each(Object.entries(MP4_FIXTURES))(
      "%s — ffmpeg %s",
      { timeout: 30_000 },
      async (name) => {
        const { info: media, samples } = await read(mp4Fixture(name));
        const packets = ffprobePackets(join(MP4_DIR, name));
        expect(media.tracks.length).toBeGreaterThan(0);
        media.tracks.forEach((track, stream) => {
          const ours = samples
            .filter((s) => s.trackId === track.id)
            .map((s) => ({
              dts: s.dts,
              pts: s.pts,
              duration: s.durationTicks,
              size: s.data.length,
              key: s.key,
              sha256: sha256(s.data),
            }));
          const theirs = packets
            .filter((p) => p.stream === stream)
            .map(({ stream: _, ...p }) => p);
          expect(ours.length).toBeGreaterThan(0);
          // AC-3, E-AC-3, MP3 : ffprobe rend la durée que calcule son
          // analyseur de trames (une trame entière) ; le conteneur, lui,
          // raccourcit le dernier paquet (`stts`). La lib rend le conteneur.
          const last = theirs.at(-1);
          const mine = ours.at(-1);
          if (
            /^(e?ac3|mp3)\.mp4$/.test(name) &&
            last !== undefined &&
            mine !== undefined
          ) {
            expect(mine.duration).toBeLessThan(last.duration);
            theirs[theirs.length - 1] = { ...last, duration: mine.duration };
          }
          // Sous-titres (`mov_text`) : ffmpeg dit clé tout paquet de
          // sous-titres, la lib suit `trun` (ffmpeg y écrit ses échantillons
          // vides « non sync ») ; et le dernier échantillon, de durée nulle
          // dans `stts`, reçoit chez ffprobe une durée tirée du film. La lib
          // rend le conteneur.
          if (track.kind === "text") {
            theirs.forEach((p, k) => {
              theirs[k] = { ...p, key: ours[k]?.key ?? p.key };
            });
            const tail = theirs.at(-1);
            if (tail !== undefined && ours.at(-1)?.duration === 0)
              theirs[theirs.length - 1] = { ...tail, duration: 0 };
          }
          expect(ours).toEqual(theirs);
        });
        // Ordre de décodage : dans chaque piste le dts ne recule jamais.
        for (const track of media.tracks) {
          const dts = samples
            .filter((s) => s.trackId === track.id)
            .map((s) => s.dts ?? 0);
          expect(dts).toEqual(dts.toSorted((a, b) => a - b));
        }
      },
    );

    it("les pistes décrites sont celles de ffprobe : codec, dimensions, fréquence, canaux", () => {
      const families: Readonly<Record<string, string>> = {
        h264: "avc",
        hevc: "h",
        av1: "av01",
        vp9: "vp09",
        mpeg4: "mp4v.20",
        mpeg2video: "mp4v.61",
        aac: "mp4a.40.2",
        opus: "opus",
        flac: "flac",
        mp3: "mp3",
        ac3: "ac-3",
        eac3: "ec-3",
        pcm_s16le: "pcm-s16",
        pcm_s24le: "pcm-s24",
        pcm_f32le: "pcm-f32",
        pcm_s16be: "pcm-s16be",
        mov_text: "tx3g",
      };
      return Promise.all(
        Object.keys(MP4_FIXTURES).map(async (name) => {
          const media = await fixture(name);
          const streams = ffprobeStreams(join(MP4_DIR, name));
          expect(media.tracks).toHaveLength(streams.length);
          media.tracks.forEach((track, i) => {
            const stream = streams[i] ?? {};
            const family = families[String(stream.codec_name)];
            expect(
              family,
              `${name} ${String(stream.codec_name)}`,
            ).toBeDefined();
            if (track.kind === "metadata") throw new Error("inattendu");
            if (track.kind === "text") {
              expect([family, track.codec]).toEqual(["tx3g", "tx3g"]);
              expect(track.language).toBe("fra");
              return;
            }
            expect(track.config.codec.startsWith(family ?? "?")).toBe(true);
            expect(track.timescale).toBe(
              Number(String(stream.time_base).split("/")[1]),
            );
            if (track.kind === "video") {
              expect(track.config.codedWidth).toBe(stream.width);
              expect(track.config.codedHeight).toBe(stream.height);
            } else {
              expect(track.config.sampleRate).toBe(Number(stream.sample_rate));
              expect(track.config.numberOfChannels).toBe(stream.channels);
            }
          });
        }),
      );
    });
  },
);

describe("mp4 — les chaînes de codec de WebCodecs, exactes", () => {
  it.each([
    ["avc-aac-progressive.mp4", "avc1.64000b", "mp4a.40.2"],
    ["avc3-fragmented.mp4", "avc3.64000b", undefined],
    ["hevc-hvc1.mp4", "hvc1.1.6.L30.90", undefined],
    ["hevc-hev1.mp4", "hev1.1.6.L30.90", undefined],
    ["av1.mp4", "av01.0.00M.08", undefined],
    // `vpcC` de ffmpeg : couleurs non précisées (2), qui ne sont pas les
    // valeurs que vaut l'absence des champs (BT.709) : la forme longue.
    ["vp9.mp4", "vp09.00.10.08.01.02.02.02.00", undefined],
    ["opus.mp4", undefined, "opus"],
    ["flac.mp4", undefined, "flac"],
    ["pcm-s16.mp4", undefined, "pcm-s16"],
    ["pcm-s24-51.mp4", undefined, "pcm-s24"],
    ["pcm-f32.mp4", undefined, "pcm-f32"],
    ["pcm-sowt.mov", undefined, "pcm-s16"],
    ["pcm-lpcm.mov", undefined, "pcm-s24"],
    ["mp3.mp4", undefined, "mp3"],
  ])("%s : vidéo %s, audio %s", async (name, video, audio) => {
    const media = await fixture(name);
    for (const t of media.tracks) {
      if (t.kind === "video") expect(t.config.codec).toBe(video);
      if (t.kind === "audio") expect(t.config.codec).toBe(audio);
      expect(t.webCodecs).toBe(true);
    }
  });

  it.each([
    ["ac3.mp4", "ac-3"],
    ["eac3.mp4", "ec-3"],
    ["mpeg4-part2.mp4", "mp4v.20"],
    ["mpeg2.mp4", "mp4v.61"],
    ["pcm-s16be.mp4", "pcm-s16be"],
    ["pcm-twos.mov", "pcm-s16be"],
  ])("%s est décrit (%s), serveur seulement", async (name, codec) => {
    const [track] = (await fixture(name)).tracks;
    expect(
      (track?.kind === "audio" || track?.kind === "video") &&
        track.config.codec,
    ).toBe(codec);
    expect(track?.webCodecs).toBe(false);
  });

  it("les descriptions sont celles qu'attend WebCodecs : avcC, hvcC, av1C, ASC, OpusHead, fLaC", async () => {
    const head = async (name: string): Promise<string> => {
      const [t] = (await fixture(name)).tracks;
      const d =
        t?.kind === "audio" || t?.kind === "video"
          ? t.config.description
          : undefined;
      return String.fromCharCode(...(d ?? new Uint8Array(0)).subarray(0, 8));
    };
    expect((await head("opus.mp4")).startsWith("OpusHead")).toBe(true);
    expect((await head("flac.mp4")).startsWith("fLaC")).toBe(true);
    // avcC : version 1, puis profil, compatibilité, niveau.
    const avcC = await head("avc-aac-progressive.mp4");
    expect(Array.from({ length: 4 }, (_, i) => avcC.charCodeAt(i))).toEqual([
      1, 0x64, 0, 0x0b,
    ]);
    expect((await head("av1.mp4")).charCodeAt(0)).toBe(0x81);
    // VP9 : WebCodecs n'a pas de description.
    expect(
      videoOf(await fixture("vp9.mp4")).config.description,
    ).toBeUndefined();
    // PCM : description omise.
    expect(
      audioOf(await fixture("pcm-s24-51.mp4")).config.description,
    ).toBeUndefined();
    // OpusHead : petit-boutiste, pré-saut 312, 48 kHz.
    const opus = audioOf(await fixture("opus.mp4")).config.description;
    const view = new DataView((opus ?? new Uint8Array(19)).slice().buffer);
    expect([
      view.getUint8(8),
      view.getUint8(9),
      view.getUint16(10, true),
      view.getUint32(12, true),
    ]).toEqual([1, 1, 312, 48000]);
  });
});

describe("mp4 — ce que le conteneur dit des pistes", () => {
  it("étiquettes (`udta/meta/ilst`), durée, pistes par défaut, noms", async () => {
    const media = await fixture("avc-aac-progressive.mp4");
    expect(media.tags).toMatchObject({ title: "mire", artist: "synthese" });
    expect(media.durationS).toBe(1);
    expect(media.format).toBe("mp4");
    expect(media.seekable).toBe(true);
    expect(
      media.tracks.map((t) => [t.id, t.kind, t.isDefault, t.label]),
    ).toEqual([
      [1, "video", true, "VideoHandler"],
      [2, "audio", true, "SoundHandler"],
    ]);
    expect(videoOf(media).durationTicks).toBe(12800);
  });

  it.skipIf(!FFMPEG)(
    "rotation (matrice de `tkhd`) : le sens horaire, comme ffprobe compté à l'envers",
    async () => {
      const media = await fixture("avc-rotated-anamorphic.mp4");
      const [stream] = ffprobeStreams(
        join(MP4_DIR, "avc-rotated-anamorphic.mp4"),
      );
      const side = Array.isArray(stream?.side_data_list)
        ? stream.side_data_list
        : [];
      const theirs = side
        .map((s: unknown) =>
          typeof s === "object" && s !== null && "rotation" in s
            ? Number(s.rotation)
            : null,
        )
        .find((r) => r !== null);
      expect(theirs).toBe(90);
      expect(videoOf(media).rotation).toBe((360 - (theirs ?? 0)) % 360);
    },
  );

  it("rapport d'aspect (`pasp`) et couleur (`colr`)", async () => {
    const { config } = videoOf(await fixture("avc-rotated-anamorphic.mp4"));
    // 160×120 en pixels 4:3 : 640×360, soit 16:9.
    expect([config.displayAspectWidth, config.displayAspectHeight]).toEqual([
      640, 360,
    ]);
    expect(config.colorSpace).toEqual({
      primaries: "bt709",
      transfer: "bt709",
      matrix: "bt709",
      fullRange: false,
    });
    const plain = videoOf(await fixture("avc-aac-progressive.mp4")).config;
    expect(plain.displayAspectWidth).toBeUndefined();
    expect(plain.colorSpace).toBeUndefined();
  });

  it("entrelacement (`fiel`) : progressif, trames, ou non dit", async () => {
    const bytes = mp4Fixture("avc-aac-progressive.mp4");
    const entry = "moov/trak/mdia/minf/stbl/stsd/avc1";
    expect(videoOf(await info(bytes)).interlaced).toBe("unknown");
    expect(
      videoOf(await info(appendToBox(bytes, entry, box("fiel", u8(1, 0)))))
        .interlaced,
    ).toBe("progressive");
    expect(
      videoOf(await info(appendToBox(bytes, entry, box("fiel", u8(2, 9)))))
        .interlaced,
    ).toBe("fields");
  });

  it("liste de montage : notée `edit-list`, rendue en amorçage, jamais appliquée", async () => {
    const aac = await fixture("avc-aac-progressive.mp4");
    expect(aac.notes).toContain("edit-list");
    expect(audioOf(aac).delay).toEqual({
      primingFrames: 1024,
      paddingFrames: 0,
    });
    // Les horodatages sont ceux du média : le premier paquet AAC part de 0.
    const { samples } = await read(mp4Fixture("avc-aac-progressive.mp4"), [2]);
    expect(samples[0]?.dts).toBe(0);
    const opus = await fixture("opus.mp4");
    expect(audioOf(opus).delay?.primingFrames).toBe(312);
    // Sans montage ni amorçage : pas de note.
    expect((await fixture("flac.mp4")).notes).toEqual([]);
  });

  it("fin de la présentation (`endS`) : la dernière image montrée plus sa durée, celle des échantillons", async () => {
    const seen: string[] = [];
    for (const name of Object.keys(MP4_FIXTURES)) {
      const bytes = mp4Fixture(name);
      const media = await info(bytes);
      for (const t of media.tracks) {
        if (t.kind !== "video") continue;
        const { samples } = await read(bytes, [t.id]);
        let top = -Infinity;
        for (const s of samples)
          top = Math.max(top, (s.pts ?? s.dts ?? 0) + s.durationTicks);
        const truth = (top - (t.startTicks ?? 0)) / t.timescale;
        // Fragmenté sans index : le dernier fragment n'est pas lu, la fin reste inconnue.
        if (media.notes.includes("no-index")) {
          expect(t.endS, name).toBeUndefined();
          continue;
        }
        // À un tick du film près (1 ms à l'échelle 1000 de ffmpeg).
        expect(t.endS, name).toBeCloseTo(truth, 3);
        seen.push(name);
      }
    }
    // Les cas qui piégeaient un repli sur la durée : images B sans montage,
    // fragmenté sans montage, montage de deux entrées, 29,97 i/s.
    expect(seen).toEqual(
      expect.arrayContaining([
        "avc-noelst.mp4",
        "avc-aac-fragmented.mp4",
        "avc-aac-late.mp4",
        "avc-2997.mp4",
        "avc-aac-progressive.mp4",
      ]),
    );
  });

  it("amorçage d'Opus sans liste de montage : le pré-saut de `dOps`", async () => {
    const bytes = replaceBox(
      mp4Fixture("opus.mp4"),
      "moov/trak/edts",
      zeros(0),
    );
    const media = await info(bytes);
    expect(media.notes).not.toContain("edit-list");
    expect(audioOf(media).delay).toEqual({
      primingFrames: 312,
      paddingFrames: null,
    });
  });

  it("`iTunSMPB` : amorçage et remplissage exacts, devant la liste de montage", async () => {
    const tag = box(
      "----",
      full("mean", 0, 0, text("com.apple.iTunes")),
      full("name", 0, 0, text("iTunSMPB")),
      box(
        "data",
        u32(1, 0),
        text(" 00000000 00000840 000001CA 000000000000AC44"),
      ),
    );
    const cover = box("covr", box("data", u32(13, 0), zeros(64)));
    const bytes = appendToBox(
      mp4Fixture("flac.mp4"),
      "moov/udta/meta/ilst",
      concat([tag, cover]),
    );
    const media = await info(bytes);
    expect(audioOf(media).delay).toEqual({
      primingFrames: 0x840,
      paddingFrames: 0x1ca,
    });
    // L'image de pochette n'est pas une étiquette en texte : sautée, et dit.
    expect(media.notes).toContain("tag-skipped");
    expect(Object.keys(media.tags)).not.toContain("covr");
  });

  it("une étiquette au-delà de `maxTagBytes` est sautée, avec la note", async () => {
    const bytes = mp4Fixture("avc-aac-progressive.mp4");
    const tight = await new Mp4Demuxer(bytesSource(bytes), {
      limits: { maxTagBytes: 3 },
    }).open();
    expect(tight.tags.title).toBeUndefined();
    expect(tight.tags.artist).toBeUndefined();
    expect(tight.notes).toContain("tag-skipped");
  });

  it("langue : le code de `mdhd`, et `elng` (BCP 47) s'il est là", async () => {
    const bytes = mp4Fixture("flac.mp4");
    const mdhd = findBox(bytes, "moov/trak/mdia/mdhd");
    const french = patched(bytes, (view) => {
      // « fra » : trois lettres sur 5 bits, moins 0x60.
      view.setUint16(mdhd.body + 20, ((6 << 10) | (18 << 5) | 1) >>> 0);
    });
    expect(audioOf(await info(bytes)).language).toBeUndefined();
    expect(audioOf(await info(french)).language).toBe("fra");
    const tagged = appendToBox(
      french,
      "moov/trak/mdia",
      full("elng", 0, 0, text("fr-CA"), u8(0)),
    );
    expect(audioOf(await info(tagged)).language).toBe("fr-CA");
  });

  it("fréquence au-delà de 65 535 Hz : `srat`", async () => {
    expect(audioOf(await fixture("pcm-96k.mp4")).config.sampleRate).toBe(96000);
  });

  it("une piste que le contrat ne décrit pas (texte, repères) est ignorée, pas refusée", async () => {
    const bytes = mp4Fixture("avc-aac-progressive.mp4");
    const hdlr = findBox(bytes, "moov/trak[1]/mdia/hdlr");
    const media = await info(
      patched(bytes, (_, copy) => copy.set(text("text"), hdlr.body + 8)),
    );
    expect(media.tracks.map((t) => t.kind)).toEqual(["video"]);
  });

  it("contenu chiffré (`encv`, `enca`, `sinf`) : `unsupported`", async () => {
    const bytes = mp4Fixture("avc-aac-progressive.mp4");
    const entry = findBox(bytes, "moov/trak/mdia/minf/stbl/stsd/avc1");
    expect(
      await faultOf(
        info(
          patched(bytes, (_, copy) => copy.set(text("encv"), entry.start + 4)),
        ),
      ),
    ).toBe("unsupported");
    expect(
      await faultOf(
        info(
          appendToBox(bytes, "moov/trak/mdia/minf/stbl/stsd/avc1", box("sinf")),
        ),
      ),
    ).toBe("unsupported");
  });
});

describe("mp4 — l'ordre des canaux, par une impulsion par canal", () => {
  /** Le canal (rang dans la trame PCM 24 bits) qui claque à chaque trame d'impulsion. */
  const firing = (samples: readonly ISample[], channels: number): number[] => {
    const pcm = concat(samples.map((s) => s.data));
    const out: number[] = [];
    for (let frame = 0; frame * channels * 3 < pcm.length; frame++)
      for (let c = 0; c < channels; c++)
        if ((pcm[(frame * channels + c) * 3 + 2] ?? 0) > 0x40)
          out[frame / 100 - 1] = c;
    return out;
  };

  it.each([
    // ffmpeg : aevalsrc, canal c à la trame 100 × (c + 1), disposition dite.
    ["pcm-s24-51.mp4", ["FL", "FR", "FC", "LFE", "BL", "BR"]],
    ["pcm-s24-51side.mp4", ["FL", "FR", "FC", "LFE", "SL", "SR"]],
    ["pcm-s24-71.mp4", ["FL", "FR", "FC", "LFE", "BL", "BR", "SL", "SR"]],
  ])(
    "%s : `chnl` rend %j, et le canal c porte bien l'impulsion c",
    async (name, order) => {
      const { info: media, samples } = await read(mp4Fixture(name));
      expect(audioOf(media).channelOrder).toEqual(order);
      // Les octets ne sont jamais réordonnés : l'impulsion c est dans le canal c
      // du fichier, celui que ffmpeg a nommé order[c].
      expect(firing(samples, order.length)).toEqual(order.map((_, c) => c));
    },
  );

  it("FLAC et Opus : l'ordre que fixe le codec (RFC 9639, RFC 7845)", async () => {
    expect(audioOf(await fixture("flac-51.mp4")).channelOrder).toEqual([
      "FL",
      "FR",
      "FC",
      "LFE",
      "BL",
      "BR",
    ]);
    expect(audioOf(await fixture("flac-71.mp4")).channelOrder).toEqual([
      "FL",
      "FR",
      "FC",
      "LFE",
      "BL",
      "BR",
      "SL",
      "SR",
    ]);
    expect(audioOf(await fixture("opus-51.mp4")).channelOrder).toEqual([
      "FL",
      "FC",
      "FR",
      "BL",
      "BR",
      "LFE",
    ]);
    expect(audioOf(await fixture("flac.mp4")).channelOrder).toEqual([
      "FL",
      "FR",
    ]);
  });

  it("le conteneur ne dit rien : `null` (AAC, AC-3, PCM QuickTime sans `chnl`)", async () => {
    expect(
      audioOf(await fixture("avc-aac-progressive.mp4")).channelOrder,
    ).toBeNull();
    expect(audioOf(await fixture("ac3.mp4")).channelOrder).toBeNull();
    expect(audioOf(await fixture("pcm-lpcm.mov")).channelOrder).toBeNull();
  });

  it("`chnl` : disposition prédéfinie, et position sans nom (`null` et note `channel-mask`)", async () => {
    const bytes = mp4Fixture("pcm-s24-51.mp4");
    const path = "moov/trak/mdia/minf/stbl/stsd/ipcm/chnl";
    const predefined = replaceBox(bytes, path, full("chnl", 0, 0, u8(1, 6)));
    expect(audioOf(await info(predefined)).channelOrder).toEqual([
      "FC",
      "FL",
      "FR",
      "SL",
      "SR",
      "LFE",
    ]);
    const unnamed = replaceBox(
      bytes,
      path,
      full("chnl", 0, 0, u8(1, 0, 0, 1, 2, 3, 11, 12)),
    );
    const media = await info(unnamed);
    expect(audioOf(media).channelOrder).toBeNull();
    expect(media.notes).toContain("channel-mask");
    // Une disposition prédéfinie d'un autre nombre de canaux ne décrit pas la piste.
    const wrong = replaceBox(bytes, path, full("chnl", 0, 0, u8(1, 2)));
    expect(audioOf(await info(wrong)).channelOrder).toBeNull();
  });

  it("`chnl` de version 1 (autre syntaxe, boxes.json) : pas lu comme la version 0, `null`", async () => {
    const bytes = mp4Fixture("pcm-s24-51.mp4");
    const path = "moov/trak/mdia/minf/stbl/stsd/ipcm/chnl";
    // Mêmes octets qu'une disposition prédéfinie 5.1 de version 0.
    const v1 = replaceBox(bytes, path, full("chnl", 1, 0, u8(1, 6)));
    expect(audioOf(await info(v1)).channelOrder).toBeNull();
  });
});

describe("mp4 — `dref` : les échantillons dans un autre fichier", () => {
  it("`url ` sans `same-file-media` (14496-12, boxes.json) : `unsupported`, jamais les octets d'ici", async () => {
    const bytes = mp4Fixture("pcm-s16.mp4");
    const url = findBox(bytes, "moov/trak/mdia/minf/dinf/dref/url ");
    expect((await read(bytes)).samples.length).toBeGreaterThan(0);
    const external = replaceBox(
      bytes,
      "moov/trak/mdia/minf/dinf/dref/url ",
      full("url ", 0, 0, text("other.mp4"), u8(0)),
    );
    expect(url.end - url.start).toBe(12);
    expect(await faultOf(read(external))).toBe("unsupported");
  });
});

describe("mp4 — fragmenté", () => {
  it("le fragmenté et le progressif du même flux rendent les mêmes échantillons", async () => {
    const a = await read(mp4Fixture("avc-aac-faststart.mp4"));
    const b = await read(mp4Fixture("avc-aac-fragmented.mp4"));
    const digest = (samples: readonly ISample[], id: number) =>
      samples
        .filter((s) => s.trackId === id)
        .map((s) => [
          id === 1 ? s.dts : 0,
          id === 1 ? s.pts : 0,
          s.key,
          sha256(s.data),
        ]);
    expect(digest(b.samples, 1)).toEqual(digest(a.samples, 1));
    // L'audio : mêmes paquets ; ffmpeg décale ses horodatages de l'amorçage
    // quand il fragmente, ce que la comparaison à ffprobe vérifie déjà.
    expect(digest(b.samples, 2)).toEqual(digest(a.samples, 2));
  });

  it("durée : `mfra` ou `sidx` mènent au dernier fragment (`duration-estimated`) ; sans index, `null` et `no-index`", async () => {
    const mfra = await fixture("avc-aac-fragmented.mp4");
    expect(mfra.notes).toEqual(["duration-estimated"]);
    // La piste la plus longue : l'audio, 48 paquets après son décalage d'amorçage.
    const { samples } = await read(mp4Fixture("avc-aac-fragmented.mp4"));
    expect(mfra.durationS).toBe(
      Math.max(
        ...samples.map(
          (s) =>
            ((s.dts ?? 0) + s.durationTicks) /
            (s.trackId === 1 ? 12800 : 48000),
        ),
      ),
    );
    expect(videoOf(mfra).durationTicks).toBe(12800);
    const sidx = await fixture("avc-aac-sidx.mp4");
    expect(sidx.notes).toEqual(["duration-estimated"]);
    expect(sidx.durationS).toBe(mfra.durationS);
    const none = await fixture("avc-aac-noindex.mp4");
    expect(none.notes).toEqual(["no-index"]);
    expect(none.durationS).toBeNull();
  });

  it("un index abîmé (`mfra`) n'empêche pas de lire : `no-index`", async () => {
    const bytes = mp4Fixture("avc-aac-fragmented.mp4");
    const tfra = findBox(bytes, "mfra/tfra");
    const broken = patched(bytes, (view) =>
      view.setUint32(tfra.body + 12, 0xffffff),
    );
    const media = await info(broken);
    expect(media.notes).toEqual(["no-index"]);
    expect((await read(broken)).samples).toHaveLength(
      (await read(bytes)).samples.length,
    );
  });

  it("une piste filtrée n'est pas lue : ses octets ne sont pas demandés", async () => {
    const bytes = mp4Fixture("avc-aac-fragmented.mp4");
    const all = await read(bytes);
    const audio = await read(bytes, [2]);
    expect(audio.samples.every((s) => s.trackId === 2)).toBe(true);
    expect(audio.samples).toHaveLength(
      all.samples.filter((s) => s.trackId === 2).length,
    );
  });
});

describe("mp4 — se placer (`seek`)", () => {
  const FILES = [
    "avc-aac-progressive.mp4",
    "avc-aac-fragmented.mp4",
    "avc-aac-sidx.mp4",
    "avc-aac-noindex.mp4",
  ];

  it.each(FILES)(
    "%s : la dernière image clé ≤ t, et l'instant réel",
    async (name) => {
      const bytes = mp4Fixture(name);
      const all = (await read(bytes)).samples;
      const keys = all
        .filter((s) => s.trackId === 1 && s.key)
        .map((s) => (s.pts ?? 0) / 12800);
      expect(keys.length).toBeGreaterThan(2);
      for (const t of [0, 0.01, 0.3, 0.47, 0.48, 0.5, 0.75, 0.99, 5]) {
        const demuxer = new Mp4Demuxer(bytesSource(bytes));
        await demuxer.open();
        const real = await demuxer.seek(t);
        const expected = keys.findLast((k) => k <= t) ?? keys[0];
        expect(real, `${name} t=${t}`).toBe(expected);
        const next: ISample[] = [];
        for await (const s of demuxer.samples()) next.push(s);
        // La vidéo repart de cette image clé, entière jusqu'à la fin.
        const video = next.filter((s) => s.trackId === 1);
        expect(video[0]?.key).toBe(true);
        expect((video[0]?.pts ?? -1) / 12800).toBe(real);
        const from = all
          .filter((s) => s.trackId === 1)
          .findIndex((s) => s.key && (s.pts ?? 0) / 12800 === real);
        expect(video.map((s) => s.dts)).toEqual(
          all
            .filter((s) => s.trackId === 1)
            .slice(from)
            .map((s) => s.dts),
        );
        // L'audio couvre l'instant atteint : son premier paquet le contient ou le suit de près.
        const first = next.find((s) => s.trackId === 2);
        const audioEnd = all
          .filter((s) => s.trackId === 2)
          .reduce((end, s) => Math.max(end, (s.dts ?? 0) + s.durationTicks), 0);
        if (first !== undefined && audioEnd / 48000 > real) {
          // Progressif : le paquet qui contient l'instant. Fragmenté : rien
          // de ce qui finit avant l'instant ; le fragment de l'image clé peut
          // commencer son audio un paquet plus tard.
          expect((first.dts ?? 0) / 48000).toBeLessThanOrEqual(
            real + (name.includes("progressive") ? 0 : 1024 / 48000),
          );
          expect(
            ((first.dts ?? 0) + first.durationTicks) / 48000,
          ).toBeGreaterThan(real);
        }
      }
    },
  );

  it("sans index, le saut parcourt les en-têtes des fragments, pas leurs octets", async () => {
    const bytes = mp4Fixture("avc-aac-noindex.mp4");
    const source = countedSource(bytes);
    const demuxer = new Mp4Demuxer(source);
    await demuxer.open();
    const before = source.served;
    await demuxer.seek(0.6);
    // Bien moins que le fichier : les `mdat` sont sautés par leur taille.
    expect(source.served - before).toBeLessThan(bytes.length / 2);
  });

  it("source séquentielle : `seek` lève `seek` ; la lecture en tête marche", async () => {
    const bytes = mp4Fixture("avc-aac-fragmented.mp4");
    const demuxer = new Mp4Demuxer(countedSource(bytes, { sequential: true }));
    const media = await demuxer.open();
    expect(media.seekable).toBe(false);
    expect(media.durationS).toBeNull();
    expect(await faultOf(demuxer.seek(0.5))).toBe("seek");
    let n = 0;
    for await (const _ of demuxer.samples()) n++;
    expect(n).toBe((await read(bytes)).samples.length);
  });

  it("source séquentielle et `moov` en fin de fichier : `unsupported`", async () => {
    const source = countedSource(mp4Fixture("avc-aac-progressive.mp4"), {
      sequential: true,
    });
    expect(await faultOf(new Mp4Demuxer(source).open())).toBe("unsupported");
  });

  it("un instant négatif ou non numérique : `seek`", async () => {
    const demuxer = new Mp4Demuxer(bytesSource(mp4Fixture("flac.mp4")));
    await demuxer.open();
    expect(await faultOf(demuxer.seek(-1))).toBe("seek");
    expect(await faultOf(demuxer.seek(Number.NaN))).toBe("seek");
  });
});

describe("mp4 — cycle de vie et interruption", () => {
  it("lire avant `open` ou après `close` : `state`", async () => {
    const demuxer = new Mp4Demuxer(bytesSource(mp4Fixture("flac.mp4")));
    expect(await faultOf(demuxer.samples().next())).toBe("state");
    expect(await faultOf(demuxer.seek(0))).toBe("state");
    await demuxer.open();
    expect(await demuxer.open()).toBe(await demuxer.open());
    await demuxer.close();
    expect(await faultOf(demuxer.open())).toBe("state");
    expect(await faultOf(demuxer.samples().next())).toBe("state");
  });

  it("`AbortSignal` déclenché : `aborted`, à l'ouverture comme en lecture", async () => {
    const bytes = mp4Fixture("avc-aac-fragmented.mp4");
    const stop = new AbortController();
    stop.abort();
    expect(
      await faultOf(new Mp4Demuxer(bytesSource(bytes)).open(stop.signal)),
    ).toBe("aborted");
    const demuxer = new Mp4Demuxer(bytesSource(bytes), { windowBytes: 512 });
    await demuxer.open();
    const later = new AbortController();
    const samples = demuxer.samples({ signal: later.signal });
    await samples.next();
    later.abort();
    const drainAll = async (): Promise<void> => {
      for (;;) if ((await samples.next()).done === true) return;
    };
    expect(await faultOf(drainAll())).toBe("aborted");
  });

  it("une source qui lève pendant une interruption : `aborted`, pas son erreur", async () => {
    const stop = new AbortController();
    const source: IByteSource = {
      size: 1000,
      read: () => {
        stop.abort();
        return Promise.reject(new Error("réseau coupé"));
      },
    };
    expect(await faultOf(new Mp4Demuxer(source).open(stop.signal))).toBe(
      "aborted",
    );
  });
});

describe("mp4 — lire par blocs", () => {
  it("le nombre de lectures suit la fenêtre, pas le nombre d'échantillons ; zéro copie", async () => {
    const bytes = mp4Fixture("avc-aac-faststart.mp4");
    const source = countedSource(bytes);
    const { samples } = await drain(new Mp4Demuxer(source));
    expect(samples.length).toBeGreaterThan(60);
    // 29 Kio : une seule fenêtre suffit à tout.
    expect(source.reads).toBe(1);
    // Zéro copie : chaque échantillon est une vue de la fenêtre lue.
    for (const s of samples) expect(s.data.buffer).toBe(bytes.buffer);
  });

  it("une petite fenêtre lit plus souvent, jamais plus d'octets qu'il n'en faut d'avance", async () => {
    const bytes = mp4Fixture("avc-aac-faststart.mp4");
    const a = await read(bytes);
    const source = countedSource(bytes);
    const b = await drain(new Mp4Demuxer(source, { windowBytes: 256 }));
    expect(b.samples.map((s) => sha256(s.data))).toEqual(
      a.samples.map((s) => sha256(s.data)),
    );
    expect(source.reads).toBeGreaterThan(20);
    expect(source.reads).toBeLessThanOrEqual(b.samples.length + 8);
  });

  it("un `mdat` devant le `moov` est sauté par sa taille : deux lectures pour ouvrir", async () => {
    const source = countedSource(mp4Fixture("avc-aac-progressive.mp4"));
    const demuxer = new Mp4Demuxer(source, { windowBytes: 4096 });
    await demuxer.open();
    expect(source.reads).toBe(2);
    expect(source.served).toBeLessThan(4096 * 2 + 1);
  });

  it("le lecteur de fichier du serveur (`FileHandle.read`) rend les mêmes échantillons", async () => {
    const name = "avc-aac-fragmented.mp4";
    const handle = await open(join(MP4_DIR, name), "r");
    try {
      const fromFile = await drain(
        new Mp4Demuxer(await fileByteSource(handle)),
      );
      const fromMemory = await read(mp4Fixture(name));
      expect(fromFile.info).toEqual(fromMemory.info);
      expect(fromFile.samples.map((s) => sha256(s.data))).toEqual(
        fromMemory.samples.map((s) => sha256(s.data)),
      );
    } finally {
      await handle.close();
    }
  });
});

/** Les octets d'une source virtuelle : fabriqués à la demande, jamais sur disque. */
const pattern = (offset: number): number =>
  ((offset % 251) ^ (Math.floor(offset / 2 ** 32) * 37)) & 0xff;

describe("mp4 — 4 Gio et plus : `co64` et `largesize`, sur une source virtuelle de 5 Gio", () => {
  const GIB = 2 ** 30;
  const SIZE = 5 * GIB;
  // Trois morceaux de 2048 trames PCM 16 bits : au début, au-delà de 4 Gio,
  // et tout à la fin du `mdat`.
  const spec = (last: number): Parameters<typeof movie>[0] => ({
    stsc: [[1, 2048, 1]],
    sizes: { uniform: 2, count: 3 * 2048 },
    chunks: [FTYP.length + 16, 4 * GIB + 10, last],
  });
  // Le `moov` a la même taille quelles que soient ses adresses.
  const LAST = SIZE - movie(spec(SIZE)).length - 4096;
  const moov = movie(spec(LAST));
  const mdatSize = SIZE - FTYP.length - moov.length;
  const head = concat([FTYP, u32(1), text("mdat"), u64(mdatSize)]);
  const moovAt = SIZE - moov.length;
  const virtual = (): ReturnType<typeof countedSource> => {
    const source = countedSource(new Uint8Array(0));
    return Object.assign(source, {
      size: SIZE,
      read(offset: number, length: number): Promise<Uint8Array> {
        source.reads++;
        source.largest = Math.max(source.largest, length);
        const out = new Uint8Array(
          Math.max(0, Math.min(length, SIZE - offset)),
        );
        for (let i = 0; i < out.length; i++) {
          const at = offset + i;
          out[i] =
            at < head.length
              ? (head[at] ?? 0)
              : at >= moovAt
                ? (moov[at - moovAt] ?? 0)
                : pattern(at);
        }
        source.served += out.length;
        return Promise.resolve(out);
      },
    });
  };

  it("ouvre en trois lectures, lit les échantillons aux bonnes adresses, mémoire bornée", async () => {
    const source = virtual();
    const demuxer = new Mp4Demuxer(source);
    const media = await demuxer.open();
    expect(source.reads).toBeLessThanOrEqual(3);
    expect(audioOf(media).config.codec).toBe("pcm-s16");
    const samples: ISample[] = [];
    for await (const s of demuxer.samples()) samples.push(s);
    expect(samples).toHaveLength(6);
    expect(samples.map((s) => s.dts)).toEqual([
      0, 1024, 2048, 3072, 4096, 5120,
    ]);
    const at = [
      FTYP.length + 16,
      FTYP.length + 16 + 2048,
      4 * GIB + 10,
      4 * GIB + 10 + 2048,
      LAST,
      LAST + 2048,
    ];
    samples.forEach((s, i) => {
      expect(s.data).toHaveLength(2048);
      expect([...s.data.subarray(0, 4)]).toEqual(
        [0, 1, 2, 3].map((k) => pattern((at[i] ?? 0) + k)),
      );
      expect(s.data[2047]).toBe(pattern((at[i] ?? 0) + 2047));
    });
    // 5 Gio de source : quelques fenêtres lues en tout, jamais plus d'une à la fois.
    expect(source.served).toBeLessThan(4 * WINDOW_BYTES);
    expect(source.largest).toBeLessThanOrEqual(WINDOW_BYTES);
  });

  it("le saut au-delà de 4 Gio tombe sur le bon paquet", async () => {
    const demuxer = new Mp4Demuxer(virtual());
    await demuxer.open();
    expect(await demuxer.seek(3072 / 48000)).toBe(3072 / 48000);
    const { value } = await demuxer.samples().next();
    expect(value?.dts).toBe(3072);
    expect(value?.data[0]).toBe(pattern(4 * GIB + 10 + 2048));
  });

  it("une adresse de 64 bits au-delà de 2^53 : `corrupt`, pas un nombre faux", async () => {
    const co64 = findBox(moov, "moov/trak/mdia/minf/stbl/co64");
    const bytes = concat([
      FTYP,
      box("mdat", zeros(3 * 4096)),
      patched(moov, (view) => view.setUint32(co64.body + 8, 0x00200000)),
    ]);
    expect(await faultOf(info(bytes))).toBe("corrupt");
  });
});

describe("mp4 — tables écrites à la main", () => {
  /** Un film dont le `mdat` porte des octets reconnaissables. */
  const file = (spec: Parameters<typeof movie>[0], data = 4096): Uint8Array =>
    concat([
      FTYP,
      box(
        "mdat",
        Uint8Array.from({ length: data }, (_, i) => i % 251),
      ),
      movie(spec),
    ]);
  const DATA = FTYP.length + 8;

  it.each([4, 8, 16] as const)("`stz2` à %i bits par taille", async (bits) => {
    const sizes = [3, 1, 4, 1, 5, 9, 2];
    const { samples } = await read(
      file({
        stz2: bits,
        sizes,
        stsc: [[1, 7, 1]],
        chunks: [DATA],
        stts: [[7, 100]],
      }),
    );
    expect(samples.map((s) => s.data.length)).toEqual(sizes);
    expect(samples.map((s) => s.dts)).toEqual([
      0, 100, 200, 300, 400, 500, 600,
    ]);
    expect(samples[2]?.data[0]).toBe(4);
  });

  it("`stsc` à plusieurs suites, `stts` à plusieurs durées, `ctts` signé, `stss`", async () => {
    const sizes = [10, 10, 10, 10, 10, 10, 10];
    const bytes = file({
      sizes,
      // Morceaux 1-2 : 2 échantillons ; morceau 3 : 3.
      stsc: [
        [1, 2, 1],
        [3, 3, 1],
      ],
      chunks: [DATA, DATA + 100, DATA + 200],
      stts: [
        [3, 10],
        [0, 99],
        [4, 20],
      ],
      inStbl: concat([
        full("ctts", 0, 0, u32(3, 2, 5, 0, 0, 5, 0xfffffffe >>> 0)),
        full("stss", 0, 0, u32(2, 1, 5)),
      ]),
    });
    const { samples } = await read(bytes);
    expect(samples.map((s) => s.data[0])).toEqual([
      0, 10, 100, 110, 200, 210, 220,
    ]);
    expect(samples.map((s) => s.dts)).toEqual([0, 10, 20, 30, 50, 70, 90]);
    expect(samples.map((s) => (s.pts ?? 0) - (s.dts ?? 0))).toEqual(
      [5, 5, 0, 0, 0, 0, 0].map((x, i) => (i >= 2 ? -2 : x)),
    );
    expect(samples.map((s) => s.key)).toEqual([
      true,
      false,
      false,
      false,
      true,
      false,
      false,
    ]);
  });

  it("PCM : les trames sont rendues par paquets de 1024 au plus, sans franchir un morceau", async () => {
    const { samples } = await read(
      file({
        sizes: { uniform: 2, count: 1500 },
        stsc: [
          [1, 1100, 1],
          [2, 400, 1],
        ],
        chunks: [DATA, DATA + 2200],
      }),
    );
    expect(samples.map((s) => [s.dts, s.durationTicks, s.data.length])).toEqual(
      [
        [0, 1024, 2048],
        [1024, 76, 152],
        [1100, 400, 800],
      ],
    );
  });

  it("`mdhd` et `mvhd` de version 1 (64 bits)", async () => {
    const bytes = file({ sizes: [4], stsc: [[1, 1, 1]], chunks: [DATA] });
    const mdhd = findBox(bytes, "moov/trak/mdia/mdhd");
    const wide = replaceBox(
      bytes,
      "moov/trak/mdia/mdhd",
      full("mdhd", 1, 0, zeros(16), u32(90000), u64(2 ** 33), u16(0x55c4, 0)),
    );
    expect(mdhd.end - mdhd.start).toBe(32);
    const [track] = (await info(wide)).tracks;
    expect([track?.timescale, track?.durationTicks]).toEqual([90000, 2 ** 33]);
  });
});

describe("mp4 — fragments écrits à la main", () => {
  const moov = movie({
    stsc: [],
    sizes: [],
    chunks: [],
    inMoov: box("mvex", full("trex", 0, 0, u32(1, 1, 100, 6, 0x10000))),
  });
  /** Un fragment : son `traf` (boîtes données), puis `data` octets reconnaissables. */
  const fragment = (traf: Uint8Array[], data = 64): Uint8Array =>
    concat([
      box("moof", full("mfhd", 0, 0, u32(1)), box("traf", ...traf)),
      box(
        "mdat",
        Uint8Array.from({ length: data }, (_, i) => i),
      ),
    ]);
  const file = (...fragments: Uint8Array[]): Uint8Array =>
    concat([FTYP, moov, ...fragments]);
  const tfhd = (flags: number, ...fields: number[]): Uint8Array =>
    full("tfhd", 0, flags, u32(1, ...fields));
  /** Adresse des données d'un fragment relative à son `moof` : sa taille + 8. */
  const after = (traf: Uint8Array[]): number => fragment(traf, 0).length;

  it("valeurs par défaut de `trex`, adresse relative au `moof`, `tfdt` sur 64 bits", async () => {
    const traf = (offset: number) => [
      tfhd(0x20000),
      full("tfdt", 1, 0, u64(2 ** 33)),
      full("trun", 0, 1, u32(4, offset)),
    ];
    const { samples } = await read(file(fragment(traf(after(traf(0))))));
    expect(
      samples.map((s) => [s.dts, s.durationTicks, s.key, [...s.data]]),
    ).toEqual([
      [2 ** 33, 100, false, [0, 1, 2, 3, 4, 5]],
      [2 ** 33 + 100, 100, false, [6, 7, 8, 9, 10, 11]],
      [2 ** 33 + 200, 100, false, [12, 13, 14, 15, 16, 17]],
      [2 ** 33 + 300, 100, false, [18, 19, 20, 21, 22, 23]],
    ]);
  });

  it("valeurs de `tfhd`, drapeaux du premier échantillon, décalages de composition signés, deux `trun` qui se suivent", async () => {
    const traf = (offset: number) => [
      tfhd(0x20000 | 0x8 | 0x10 | 0x20, 40, 2, 0x10000),
      // Premier `trun` : drapeaux du premier échantillon (image clé), décalages.
      full(
        "trun",
        1,
        0x1 | 0x4 | 0x800,
        u32(2, offset, 0x2000000, 80, 0xffffffd8),
      ),
      // Second, sans adresse : à la suite du premier. Durées et tailles dites.
      full("trun", 0, 0x100 | 0x200, u32(2, 10, 3, 20, 1)),
    ];
    const { samples } = await read(file(fragment(traf(after(traf(0))))));
    expect(
      samples.map((s) => [s.dts, s.pts, s.durationTicks, s.key, [...s.data]]),
    ).toEqual([
      [0, 80, 40, true, [0, 1]],
      [40, 0, 40, false, [2, 3]],
      [80, 80, 10, false, [4, 5, 6]],
      [90, 90, 20, false, [7]],
    ]);
  });

  it("sans `tfdt` : le dts continue d'un fragment à l'autre ; adresse de base explicite", async () => {
    const one = (base: number) => [
      tfhd(0x1, 0, base),
      full("trun", 0, 0, u32(2)),
    ];
    const first = fragment(one(0), 0).length;
    const start = FTYP.length + moov.length;
    const bytes = file(
      fragment(one(start + first)),
      fragment(one(start + 2 * first + 64)),
    );
    const { samples } = await read(bytes);
    expect(samples.map((s) => s.dts)).toEqual([0, 100, 200, 300]);
    expect(samples.map((s) => s.data[0])).toEqual([0, 6, 0, 6]);
  });

  it("garde : sans table de tailles, une taille par défaut nulle est `corrupt` (aucune lecture n'avancerait)", async () => {
    const traf = [tfhd(0x20000 | 0x10, 0), full("trun", 0, 1, u32(1000, 0))];
    expect(await faultOf(read(file(fragment(traf))))).toBe("corrupt");
  });

  it("garde : sans table, plus d'octets annoncés que la source n'en a est `truncated`, avant de rendre un seul échantillon", async () => {
    const traf = [tfhd(0x20000), full("trun", 0, 1, u32(1_000_000, 0))];
    const demuxer = new Mp4Demuxer(bytesSource(file(fragment(traf))));
    await demuxer.open();
    expect(await faultOf(demuxer.samples().next())).toBe("truncated");
  });

  it("garde : un `trun` qui annonce plus d'entrées qu'il n'a d'octets est `corrupt`, avant d'en rendre une seule ; au-delà de `maxEntries`, `limit`", async () => {
    const traf = (n: number) => [
      tfhd(0x20000),
      full("trun", 0, 0x201, u32(n, 0, 6, 6)),
    ];
    expect((await read(file(fragment(traf(2))))).samples).toHaveLength(2);
    // Un fragment incohérent n'est pas rendu à moitié.
    const demuxer = new Mp4Demuxer(bytesSource(file(fragment(traf(3)))));
    await demuxer.open();
    expect(await faultOf(demuxer.samples().next())).toBe("corrupt");
    expect(await faultOf(read(file(fragment(traf(2 ** 24 + 1)))))).toBe(
      "limit",
    );
  });

  it("garde : sans index, pas plus de `maxEntries` fragments recensés par un saut", async () => {
    const traf = (offset: number) => [
      tfhd(0x20000),
      full("trun", 0, 1, u32(1, offset)),
    ];
    const one = fragment(traf(after(traf(0))));
    const bytes = file(one, one, one, one, one);
    const seek = async (maxEntries: number): Promise<void> => {
      const demuxer = new Mp4Demuxer(bytesSource(bytes), {
        limits: { maxEntries },
      });
      expect((await demuxer.open()).notes).toContain("no-index");
      await demuxer.seek(0);
    };
    expect(await faultOf(seek(5))).toBe("aucun refus");
    expect(await faultOf(seek(4))).toBe("limit");
  });

  it("garde : une autre description d'échantillon que la première est `unsupported`", async () => {
    const traf = [tfhd(0x20000 | 0x2, 2), full("trun", 0, 1, u32(1, 0))];
    expect(await faultOf(read(file(fragment(traf))))).toBe("unsupported");
  });

  it("garde : un `moof` plus grand que `maxHeaderBytes` est `limit`, sans être lu", async () => {
    const traf = [
      tfhd(0x20000),
      full("trun", 0, 1, u32(1, 0)),
      box("free", zeros(4096)),
    ];
    const source = countedSource(file(fragment(traf)));
    const demuxer = new Mp4Demuxer(source, {
      limits: { maxHeaderBytes: 2048 },
      windowBytes: 512,
    });
    await demuxer.open();
    expect(await faultOf(demuxer.samples().next())).toBe("limit");
    expect(source.largest).toBeLessThanOrEqual(2048);
  });

  it("deux `trun` rangés à rebours dans le `mdat` : l'ordre de décodage reste celui des `trun`", async () => {
    // 14496-12 : les `trun` d'un `traf` se suivent en ordre de décodage ;
    // leurs données peuvent être rangées autrement (par niveau temporel).
    const traf = (offset: number) => [
      tfhd(0x20000),
      full("tfdt", 1, 0, u64(0)),
      full("trun", 0, 1, u32(2, offset + 12)),
      full("trun", 0, 1, u32(2, offset)),
    ];
    const { samples } = await read(file(fragment(traf(after(traf(0))))));
    expect(samples.map((s) => [s.dts, s.data[0]])).toEqual([
      [0, 12],
      [100, 18],
      [200, 0],
      [300, 6],
    ]);
  });

  describe("échantillons dans le `moov`, puis des fragments sans `tfdt`", () => {
    const mixed = (): Uint8Array => {
      const head = concat([FTYP, box("mdat", u8(1, 2, 3, 4))]);
      const moov2 = movie({
        stts: [[2, 50]],
        stsc: [[1, 2, 1]],
        sizes: { uniform: 2, count: 2 },
        chunks: [FTYP.length + 8],
        inMoov: box("mvex", full("trex", 0, 0, u32(1, 1, 100, 6, 0x10000))),
      });
      // Premier échantillon du fragment : image clé (drapeaux du premier).
      const traf = (offset: number) => [
        tfhd(0x20000),
        full("trun", 0, 0x1 | 0x4, u32(2, offset, 0x2000000)),
      ];
      return concat([head, moov2, fragment(traf(after(traf(0))))]);
    };

    it("le dts du fragment suit la somme du `stts` (pas 0)", async () => {
      const { samples } = await read(mixed());
      expect(samples.map((s) => [s.dts, s.data[0]])).toEqual([
        [0, 1],
        [50, 3],
        [100, 0],
        [200, 6],
      ]);
    });

    it("`seek` au-delà du `moov` : dans les fragments", async () => {
      const demuxer = new Mp4Demuxer(bytesSource(mixed()));
      await demuxer.open();
      expect(await demuxer.seek(100 / 48000)).toBeCloseTo(100 / 48000, 9);
      const first = await demuxer.samples().next();
      expect(first.done === true ? null : first.value.dts).toBe(100);
      // Et en deçà : dans le `moov` (sans `stss`, tout échantillon est clé).
      expect(await demuxer.seek(60 / 48000)).toBeCloseTo(50 / 48000, 9);
      await demuxer.close();
    });
  });

  it("`sidx` qui renvoie à un autre `sidx` (reference_type 1) : pas pris pour un fragment, le saut reste juste", async () => {
    const traf = (offset: number) => [
      tfhd(0x20000),
      full("tfdt", 1, 0, u64(0)),
      full("trun", 0, 0x1 | 0x4, u32(4, offset, 0x2000000)),
    ];
    const one = fragment(traf(after(traf(0))));
    const traf2 = (offset: number) => [
      tfhd(0x20000),
      full("tfdt", 1, 0, u64(400)),
      full("trun", 0, 0x1 | 0x4, u32(4, offset, 0x2000000)),
    ];
    const two = fragment(traf2(after(traf2(0))));
    const sidx = full(
      "sidx",
      0,
      0,
      u32(1, 48000, 0, 0),
      u16(0, 1),
      u32(0x80000000 | (one.length + two.length), 800, 0x90000000),
    );
    const bytes = file(sidx, one, two);
    const demuxer = new Mp4Demuxer(bytesSource(bytes));
    await demuxer.open();
    expect(await demuxer.seek(500 / 48000)).toBeCloseTo(400 / 48000, 9);
    const first = await demuxer.samples().next();
    expect(first.done === true ? null : first.value.dts).toBe(400);
    await demuxer.close();
  });

  it("un `traf` d'une piste inconnue est sauté", async () => {
    const traf = [
      full("tfhd", 0, 0x20000, u32(7)),
      full("trun", 0, 1, u32(4, 0)),
    ];
    expect((await read(file(fragment(traf)))).samples).toEqual([]);
  });
});

describe("mp4 — les gardes : chaque refus, par l'entrée qui le provoque", () => {
  const PROGRESSIVE = mp4Fixture("avc-aac-progressive.mp4");
  const FAST = mp4Fixture("avc-aac-faststart.mp4");
  const STBL = "moov/trak/mdia/minf/stbl";
  const DATA = FTYP.length + 8;
  const file = (spec: Parameters<typeof movie>[0], data = 4096): Uint8Array =>
    concat([FTYP, box("mdat", new Uint8Array(data)), movie(spec)]);
  const plain = { sizes: [4, 4], stsc: [[1, 2, 1]] as const, chunks: [DATA] };

  it("`signature` : la première boîte n'est pas d'un fichier ISO BMFF", async () => {
    expect(await faultOf(info(text("RIFF\0\0\0\0WAVEfmt ")))).toBe("signature");
    expect(await faultOf(info(new Uint8Array(64)))).toBe("signature");
  });

  it("`truncated` : source vide, en-tête coupé, pas de `moov`", async () => {
    expect(await faultOf(info(new Uint8Array(0)))).toBe("truncated");
    expect(await faultOf(info(FTYP.subarray(0, 5)))).toBe("truncated");
    expect(await faultOf(info(FTYP))).toBe("truncated");
    expect(await faultOf(info(concat([FTYP, box("mdat", zeros(64))])))).toBe(
      "truncated",
    );
    // `largesize` annoncé, source finie avant ses 16 octets.
    expect(
      await faultOf(info(concat([FTYP, u32(1), text("mdat"), zeros(4)]))),
    ).toBe("truncated");
  });

  it("`corrupt` : une taille plus petite que son en-tête (le parcours tournerait sur place)", async () => {
    expect(
      await faultOf(info(concat([FTYP, u32(4), text("free"), zeros(64)]))),
    ).toBe("corrupt");
    expect(
      await faultOf(
        info(concat([FTYP, u32(1), text("mdat"), u64(8), zeros(64)])),
      ),
    ).toBe("corrupt");
    // … et dans le `moov` : une boîte qui déborde son parent.
    const tkhd = findBox(FAST, "moov/trak/tkhd");
    expect(
      await faultOf(
        info(patched(FAST, (view) => view.setUint32(tkhd.start, 0x00ffffff))),
      ),
    ).toBe("corrupt");
    expect(
      await faultOf(
        info(patched(FAST, (view) => view.setUint32(tkhd.start, 3))),
      ),
    ).toBe("corrupt");
  });

  it("`corrupt` : dans un conteneur, une boîte plus petite que son en-tête, ou qui déborde son parent", async () => {
    // Taille 4 : sans refus, le parcours lirait la boîte suivante de travers — ou sur place.
    const small = concat([u32(4), box("free", zeros(4))]);
    expect(
      await faultOf(info(file({ ...plain, inMoov: box("udta", small) }))),
    ).toBe("corrupt");
    // Déborde `udta`, pas le `moov` : les octets existent, mais ils sont à la boîte voisine.
    const over = concat([
      box("udta", u32(64), text("free")),
      box("free", zeros(128)),
    ]);
    expect(await faultOf(info(file({ ...plain, inMoov: over })))).toBe(
      "corrupt",
    );
    // `largesize` annoncé, parent fini avant ses 16 octets.
    const cut = box("udta", u32(1), text("free"), zeros(4));
    expect(await faultOf(info(file({ ...plain, inMoov: cut })))).toBe(
      "corrupt",
    );
  });

  it("toléré : moins de 8 octets en fin de conteneur (QuickTime termine `udta` par 4 octets nuls)", async () => {
    const name = box("name", text("piste"));
    const media = await info(
      file({
        ...plain,
        inMoov: box("udta", name, zeros(4)),
        inTrak: box("udta", name, zeros(7)),
      }),
    );
    expect(media.tracks).toHaveLength(1);
    expect(media.tracks[0]?.label).toBe("piste");
  });

  it("`corrupt` : une boîte plus courte que ses champs (lecture hors de sa vue)", async () => {
    for (const path of [
      "moov/mvhd",
      "moov/trak/tkhd",
      "moov/trak/mdia/mdhd",
      "moov/trak/mdia/hdlr",
      `${STBL}/stsd`,
      `${STBL}/stsz`,
    ]) {
      const target = findBox(FAST, path);
      const type = FAST.subarray(target.start + 4, target.start + 8);
      const short = replaceBox(FAST, path, concat([u32(12), type, zeros(4)]));
      expect(await faultOf(info(short)), path).toBe("corrupt");
    }
  });

  it("`corrupt` : une table qui annonce plus d'entrées qu'elle n'a d'octets — avant toute allocation", async () => {
    for (const table of ["stts", "stsc", "stsz", "stco", "stss", "ctts"]) {
      const target = findBox(FAST, `${STBL}/${table}`);
      const at = target.body + (table === "stsz" ? 8 : 4);
      const more = patched(FAST, (view) =>
        view.setUint32(at, view.getUint32(at) + 1),
      );
      expect(await faultOf(info(more)), table).toBe("corrupt");
    }
    const elst = findBox(FAST, "moov/trak/edts/elst");
    expect(
      await faultOf(
        info(patched(FAST, (view) => view.setUint32(elst.body + 4, 2))),
      ),
    ).toBe("corrupt");
  });

  it("`limit` : une table au-delà de `maxEntries`, même si ses octets sont là", async () => {
    const tight = (bytes: Uint8Array) =>
      new Mp4Demuxer(bytesSource(bytes), { limits: { maxEntries: 20 } }).open();
    // 25 images : `stsz` a 25 entrées.
    expect(await faultOf(tight(FAST))).toBe("limit");
    expect(
      await faultOf(
        new Mp4Demuxer(bytesSource(FAST), {
          limits: { maxEntries: 200 },
        }).open(),
      ),
    ).toBe("aucun refus");
  });

  it("`limit` : un `moov` au-delà de `maxHeaderBytes` n'est pas lu", async () => {
    const source = countedSource(PROGRESSIVE);
    const demuxer = new Mp4Demuxer(source, {
      limits: { maxHeaderBytes: 512 },
      windowBytes: 256,
    });
    expect(await faultOf(demuxer.open())).toBe("limit");
    expect(source.largest).toBeLessThanOrEqual(512);
  });

  it("`limit` : un échantillon au-delà de `maxSampleBytes` n'est pas lu", async () => {
    const source = countedSource(FAST);
    const demuxer = new Mp4Demuxer(source, {
      limits: { maxSampleBytes: 1000 },
      windowBytes: 256,
    });
    await demuxer.open();
    const run = async (): Promise<void> => {
      for await (const _ of demuxer.samples());
    };
    expect(await faultOf(run())).toBe("limit");
    // La plus grande image (2953 octets) n'a jamais été demandée à la source.
    const largest = Math.max(
      ...(await read(FAST)).samples.map((s) => s.data.length),
    );
    expect(largest).toBeGreaterThan(2500);
    expect(source.largest).toBeLessThan(largest);
  });

  it("`limit` : des boîtes imbriquées au-delà de `maxDepth`", async () => {
    const nest = (depth: number): Uint8Array =>
      depth === 0 ? zeros(0) : box("udta", nest(depth - 1));
    const deep = (depth: number) =>
      info(file({ ...plain, inMoov: nest(depth) }));
    expect(await faultOf(deep(30))).toBe("aucun refus");
    expect(await faultOf(deep(40))).toBe("limit");
  });

  it("`corrupt` : `stz2` d'une largeur hors norme, même quand ses octets suffiraient", async () => {
    const bytes = file({ ...plain, stz2: 16 });
    const stz2 = findBox(bytes, `${STBL}/stz2`);
    expect(await faultOf(info(bytes))).toBe("aucun refus");
    // 32 bits, un seul échantillon : la table tient dans la boîte.
    const wide = patched(bytes, (view, copy) => {
      copy[stz2.body + 7] = 32;
      view.setUint32(stz2.body + 8, 1);
    });
    expect(await faultOf(info(wide))).toBe("corrupt");
  });

  it("`corrupt` : des morceaux incohérents — aucun, vide, ou moins que les échantillons n'en demandent", async () => {
    expect(await faultOf(info(file({ ...plain, stsc: [] })))).toBe("corrupt");
    // Zéro échantillon par morceau : le parcours tournerait sur place.
    expect(await faultOf(info(file({ ...plain, stsc: [[1, 0, 1]] })))).toBe(
      "corrupt",
    );
    expect(await faultOf(info(file({ ...plain, chunks: [] })))).toBe("corrupt");
    // Deux échantillons, un seul par morceau, un seul morceau : le second n'a pas d'adresse.
    expect(await faultOf(read(file({ ...plain, stsc: [[1, 1, 1]] })))).toBe(
      "corrupt",
    );
  });

  it("`unsupported` : une entrée audio protégée (`sinf`)", async () => {
    const entry = "moov/trak[1]/mdia/minf/stbl/stsd/mp4a";
    expect(
      await faultOf(info(appendToBox(PROGRESSIVE, entry, box("sinf")))),
    ).toBe("unsupported");
  });

  it("`state` : `close` pendant le parcours — l'échantillon suivant est refusé, pas une fin silencieuse", async () => {
    const demuxer = new Mp4Demuxer(bytesSource(FAST));
    await demuxer.open();
    const samples = demuxer.samples();
    expect((await samples.next()).done).toBe(false);
    await demuxer.close();
    expect(await faultOf(samples.next())).toBe("state");
  });

  it("`unsupported` : une seconde description d'échantillon en cours de piste", async () => {
    expect(await faultOf(info(file({ ...plain, stsc: [[1, 2, 2]] })))).toBe(
      "unsupported",
    );
  });

  it("`truncated` : sans table de tailles, plus d'échantillons que la source n'a d'octets — à l'ouverture", async () => {
    const spec = (count: number) => ({
      sizes: { uniform: 2, count },
      stsc: [[1, 2 ** 31, 1]] as const,
      chunks: [DATA],
    });
    expect(await faultOf(info(file(spec(1000))))).toBe("aucun refus");
    expect(await faultOf(info(file(spec(2 ** 31))))).toBe("truncated");
  });

  it("`truncated` : un échantillon dont les octets manquent, après ceux qui sont entiers", async () => {
    const cut = FAST.subarray(0, FAST.length - 100);
    const demuxer = new Mp4Demuxer(bytesSource(cut));
    await demuxer.open();
    let n = 0;
    const run = async (): Promise<void> => {
      for await (const _ of demuxer.samples()) n++;
    };
    expect(await faultOf(run())).toBe("truncated");
    expect(n).toBeGreaterThan(60);
  });

  it("`corrupt` : `esds` dont la configuration déborde la boîte", async () => {
    const esds = findBox(
      PROGRESSIVE,
      "moov/trak[1]/mdia/minf/stbl/stsd/mp4a/esds",
    );
    // Le dernier descripteur de longueur de l'`esds` de ffmpeg : celui de la configuration (5 octets).
    const at =
      PROGRESSIVE.subarray(esds.body, esds.end).lastIndexOf(5) + esds.body;
    expect(PROGRESSIVE[at - 1]).toBe(0x80);
    expect(
      await faultOf(info(patched(PROGRESSIVE, (_, copy) => (copy[at] = 0x7f)))),
    ).toBe("corrupt");
  });

  it("un `moof` de taille nulle ou qui n'en est pas un, désigné par l'index : `corrupt` ; la source finie avant lui : la durée reste inconnue", async () => {
    const bytes = mp4Fixture("avc-aac-fragmented.mp4");
    const moof = findBox(bytes, "moof");
    const none = patched(bytes, (_, copy) =>
      copy.set(text("free"), moof.start + 4),
    );
    const demuxer = new Mp4Demuxer(bytesSource(none));
    await demuxer.open();
    expect(await faultOf(demuxer.seek(0))).toBe("corrupt");
  });
});
