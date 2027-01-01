/**
 * `media/format/mp4` — chaque boîte ÉCRITE suit la syntaxe officielle
 * (ADR `0034-media-contrat.md`, D15) : `fixtures/isoSyntax.ts` charge la syntaxe
 * que publie MPEG (`skill/references/mpeg/`) et la vérifie mécaniquement
 * (code, conteneur, version, drapeaux, champs et `const`, taille), et ce
 * fichier prouve d'abord que l'outil MORD, puis l'applique à tout ce que
 * `Mp4Muxer` écrit. Les règles des specs de codec que l'outil ne lit pas
 * (FLAC, Opus, AV1, VP dans ISO BMFF) sont vérifiées ici, une par une, avec
 * leur section.
 */
import { describe, expect, it } from "vitest";
import { bytesSource } from "../src/format/core/index";
import type {
  IAudioConfig,
  INewTrack,
  ISample,
  ITrack,
} from "../src/format/core/index";
import { Mp4Demuxer } from "../src/format/mp4/demux";
import { Mp4Muxer } from "../src/format/mp4/mux";
import { concat } from "./fixtures/bitstream";
import { MemorySink, drain } from "./fixtures/formatFuzz";
import {
  FTYP,
  audioEntry,
  box,
  findBox,
  full,
  movie,
  text,
  u16,
  u32,
  u8,
  zeros,
} from "./fixtures/isoBoxes";
import { auditIso } from "./fixtures/isoSyntax";
import { mp4Fixture } from "./fixtures/mp4/index";

const read = (bytes: Uint8Array) => drain(new Mp4Demuxer(bytesSource(bytes)));

const asNew = (track: ITrack): INewTrack => {
  const { id: _, durationTicks: __, ...rest } = track;
  return rest;
};

async function mux(
  tracks: readonly INewTrack[],
  samples: readonly ISample[],
): Promise<Uint8Array> {
  const sink = new MemorySink();
  const muxer = new Mp4Muxer(sink, { chunkSeconds: 0.2 });
  for (const t of tracks) muxer.addTrack(t);
  await muxer.start();
  for (const s of samples) await muxer.write(s);
  await muxer.finish();
  return sink.bytes();
}

/** Lit une fixture et la réécrit. */
async function remux(name: string): Promise<Uint8Array> {
  const source = await read(mp4Fixture(name));
  // Les pistes renumérotées 1..n, comme les écrit `Mp4Muxer`.
  const ids = source.info.tracks.map((t) => t.id);
  const samples: ISample[] = [];
  for (const s of source.samples)
    samples.push(Object.assign({}, s, { trackId: ids.indexOf(s.trackId) + 1 }));
  return mux(source.info.tracks.map(asNew), samples);
}

const view = (bytes: Uint8Array): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const brands = (bytes: Uint8Array): string[] => {
  const ftyp = findBox(bytes, "ftyp");
  const out: string[] = [];
  for (let p = ftyp.body; p < ftyp.end; p += p === ftyp.body ? 8 : 4)
    out.push(String.fromCharCode(...bytes.subarray(p, p + 4)));
  return out;
};

const audio = (
  codec: string,
  config: Partial<IAudioConfig> = {},
): INewTrack => ({
  kind: "audio",
  timescale: 48000,
  isDefault: true,
  webCodecs: true,
  config: { codec, sampleRate: 48000, numberOfChannels: 2, ...config },
  channelOrder: null,
  delay: null,
});
const sample = (data: Uint8Array, dts: number, duration: number): ISample => ({
  trackId: 1,
  dts,
  pts: dts,
  durationTicks: duration,
  key: true,
  data,
});

/** STREAMINFO (RFC 9639 §8.2) précédé de `fLaC` : la description de WebCodecs. */
function flacDescription(
  rate: number,
  channels: number,
  bits: number,
): Uint8Array {
  const info = new Uint8Array(4 + 4 + 34);
  info.set([102, 76, 97, 67, 0x80, 0, 0, 34]);
  const v = view(info);
  v.setUint16(8, 4096);
  v.setUint16(10, 4096);
  // fréquence (20 bits), canaux − 1 (3), bits − 1 (5), puis 36 bits de durée.
  v.setUint32(18, (rate << 12) | ((channels - 1) << 9) | ((bits - 1) << 4));
  return info;
}

describe("isoSyntax — l'outil MORD sur chaque règle", () => {
  const mvhd = full(
    "mvhd",
    0,
    0,
    zeros(8),
    u32(1000, 0, 0x10000),
    u16(0x100),
    zeros(10),
    u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000),
    zeros(24),
    u32(2),
  );
  const moov = (...inside: Uint8Array[]): Uint8Array =>
    concat([FTYP, box("moov", ...inside)]);

  it("un `mvhd` juste : aucun écart", () => {
    expect(auditIso(moov(mvhd))).toEqual([]);
  });

  it("version hors de la syntaxe, drapeaux fixés, taille, conteneur, code, marque", () => {
    const wrong = (bytes: Uint8Array, change: (v: DataView) => void) => {
      const copy = bytes.slice();
      change(view(copy));
      return auditIso(copy);
    };
    const file = moov(mvhd);
    const at = findBox(file, "moov/mvhd").body;
    expect(wrong(file, (v) => v.setUint8(at, 2))).toEqual([
      "/moov/mvhd : version 2 hors de 0, 1",
    ]);
    expect(wrong(file, (v) => v.setUint8(at + 3, 1))[0]).toMatch(
      /drapeaux 0x1, la syntaxe fixe 0/u,
    );
    expect(auditIso(moov(full("mvhd", 0, 0, zeros(90)))).join()).toMatch(
      /au-delà de la boîte/u,
    );
    expect(auditIso(moov(full("mvhd", 0, 0, zeros(100)))).join()).toMatch(
      /96 octets décrits, 100 présents/u,
    );
    expect(auditIso(moov(mvhd, full("tkhd", 0, 3, zeros(80))))[0]).toMatch(
      /tkhd : conteneur moov non permis/u,
    );
    expect(auditIso(moov(mvhd, box("zzzz")))[0]).toMatch(/code inconnu/u);
    expect(
      auditIso(
        concat([box("ftyp", text("iso6"), u32(0), text("mp99")), box("free")]),
      ),
    ).toEqual(["/ftyp : marque inconnue mp99"]);
  });

  it("champ `const` : `hdlr.reserved` non nul ; `tfhd` : drapeau non déclaré ; `trun` : champs selon les drapeaux", () => {
    const hdlr = (reserved: number) =>
      concat([
        FTYP,
        box(
          "moov",
          box(
            "trak",
            box(
              "mdia",
              full(
                "hdlr",
                0,
                0,
                u32(0),
                text("soun"),
                u32(reserved, 0, 0),
                u8(0),
              ),
            ),
          ),
        ),
      ]);
    expect(auditIso(hdlr(0))).toEqual([]);
    expect(auditIso(hdlr(7))).toEqual([
      "/moov/trak/mdia/hdlr : reserved = 7, la syntaxe fixe 0",
    ]);
    const moof = (tfhdFlags: number, trun: Uint8Array) =>
      box(
        "moof",
        full("mfhd", 0, 0, u32(1)),
        box("traf", full("tfhd", 0, tfhdFlags, u32(1)), trun),
      );
    // `trun` 0x201 : compte, adresse, puis une taille par échantillon.
    expect(
      auditIso(moof(0x20000, full("trun", 0, 0x201, u32(2, 0, 10, 10)))),
    ).toEqual([]);
    expect(
      auditIso(moof(0x20000, full("trun", 0, 0x201, u32(2, 0, 10)))).join(),
    ).toMatch(/sample_size : au-delà de la boîte/u);
    expect(auditIso(moof(0x40, full("trun", 0, 1, u32(0, 0))))[0]).toMatch(
      /tfhd : drapeaux 0x40 hors de ceux déclarés/u,
    );
  });

  it("`AudioSampleEntryV1` : `srat` en tête, dans un `stsd` de version 1", () => {
    const entry = (...children: Uint8Array[]) =>
      box(
        "ipcm",
        zeros(6),
        u16(1),
        u16(1),
        zeros(6),
        u16(1, 16),
        zeros(4),
        u16(1, 0),
        ...children,
      );
    const file = (...children: Uint8Array[]) =>
      concat([
        FTYP,
        box(
          "moov",
          box(
            "trak",
            box(
              "mdia",
              box(
                "minf",
                box("stbl", full("stsd", 1, 0, u32(1), entry(...children))),
              ),
            ),
          ),
        ),
      ]);
    const srat = full("srat", 0, 0, u32(96000));
    const pcmC = full("pcmC", 0, 0, u8(1, 16));
    expect(auditIso(file(srat, pcmC))).toEqual([]);
    expect(auditIso(file(pcmC, srat)).join()).toMatch(/srat après pcmC/u);
  });

  it("une entrée d'échantillon audio de version 0 : champs et boîtes", () => {
    const file = concat([
      FTYP,
      box(
        "moov",
        box(
          "trak",
          box(
            "mdia",
            box(
              "minf",
              box(
                "stbl",
                full(
                  "stsd",
                  0,
                  0,
                  u32(1),
                  audioEntry(
                    "ipcm",
                    1,
                    16,
                    48000,
                    full("pcmC", 0, 0, u8(1, 16)),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    ]);
    expect(auditIso(file)).toEqual([]);
    // `chnl` version 0, une position par canal (`layout_channel_count` vient de l'entrée).
    expect(
      auditIso(
        movie({
          stsc: [[1, 1, 1]],
          sizes: { uniform: 2, count: 1 },
          chunks: [0],
        }),
      ),
    ).toEqual([]);
  });
});

describe("mp4 — tout ce que `Mp4Muxer` écrit suit la syntaxe officielle", () => {
  it.each([
    "pcm-s16.mp4",
    "pcm-s24-51.mp4",
    "pcm-s24-71.mp4",
    "pcm-f32.mp4",
    "pcm-96k.mp4",
    "flac.mp4",
    "flac-51.mp4",
    "opus.mp4",
    "opus-51.mp4",
    "avc-aac-progressive.mp4",
    "avc3-fragmented.mp4",
    "hevc-hvc1.mp4",
    "hevc-hev1.mp4",
    "av1.mp4",
    "vp9.mp4",
    "avc-rotated-anamorphic.mp4",
  ])("%s, réécrit : aucun écart", async (name) => {
    expect(auditIso(await remux(name))).toEqual([]);
  });

  it("une piste de métadonnées (`mett`) : `meta`, `nmhd`, `TextMetaDataSampleEntry`", async () => {
    const bytes = await mux(
      [
        {
          kind: "metadata",
          timescale: 1000,
          isDefault: true,
          webCodecs: false,
          mime: "application/vnd.nodefony.scene+json",
        },
      ],
      [sample(text("{}"), 0, 1000), sample(text("{}"), 1000, 1000)],
    );
    expect(auditIso(bytes)).toEqual([]);
    findBox(bytes, "moov/trak/mdia/minf/nmhd");
  });

  it("marques (`ftyp`) : `iso6`, `isom`, et celles qu'exige la spec du codec — jamais `mp41`", async () => {
    // Marque majeure, puis les compatibles.
    expect(brands(await remux("pcm-s16.mp4"))).toEqual([
      "iso6",
      "iso6",
      "isom",
    ]);
    // Opus dans ISO BMFF §4.1 : `iso2` ; AV1 dans ISO BMFF §2.1 : `av01`.
    expect(brands(await remux("opus.mp4"))).toContain("iso2");
    expect(brands(await remux("av1.mp4"))).toContain("av01");
    expect(brands(await remux("flac.mp4"))).toContain("isom");
  });

  it("Opus (§4.3.1, §4.4) : `samplerate` 48 000, `channelcount` M + N, liste de montage même sans amorçage", async () => {
    // Sans en-tête : flux à 24 kHz en entrée, toujours 48 000 dans l'entrée.
    const bytes = await mux(
      [audio("opus", { sampleRate: 24000, numberOfChannels: 2 })],
      [sample(u8(1, 2, 3), 0, 960)],
    );
    const entry = findBox(bytes, "moov/trak/mdia/minf/stbl/stsd/Opus");
    expect(view(bytes).getUint16(entry.body + 24)).toBe(48000);
    findBox(bytes, "moov/trak/edts/elst");
    expect(auditIso(bytes)).toEqual([]);
    // Famille 1, 5.1 : 4 flux dont 2 couplés → channelcount 6.
    const head = new Uint8Array(27);
    head.set(text("OpusHead"));
    head.set(
      [1, 6, 0x38, 1, 0x80, 0xbb, 0, 0, 0, 0, 1, 4, 2, 0, 4, 1, 2, 3, 5],
      8,
    );
    const six = await mux(
      [audio("opus", { numberOfChannels: 6, description: head })],
      [sample(u8(1), 0, 960)],
    );
    const e6 = findBox(six, "moov/trak/mdia/minf/stbl/stsd/Opus");
    expect(view(six).getUint16(e6.body + 16)).toBe(6);
  });

  it("FLAC à 96 kHz (§3.3.1) : entrée de version 0, `samplerate` 48 000, sans `srat` ; relu à 96 kHz", async () => {
    const description = flacDescription(96000, 2, 24);
    const bytes = await mux(
      [audio("flac", { sampleRate: 96000, description })],
      [sample(u8(0xff, 0xf8, 1, 2), 0, 4096)],
    );
    expect(auditIso(bytes)).toEqual([]);
    const stsd = findBox(bytes, "moov/trak/mdia/minf/stbl/stsd");
    expect(bytes[stsd.body]).toBe(0);
    const entry = findBox(bytes, "moov/trak/mdia/minf/stbl/stsd/fLaC");
    expect(view(bytes).getUint16(entry.body + 8)).toBe(0);
    expect(view(bytes).getUint16(entry.body + 24)).toBe(48000);
    expect(() =>
      findBox(bytes, "moov/trak/mdia/minf/stbl/stsd/fLaC/srat"),
    ).toThrow();
    const [track] = (await read(bytes)).info.tracks;
    expect(track?.kind === "audio" && track.config.sampleRate).toBe(96000);
  });

  it("PCM à 96 kHz : `AudioSampleEntryV1`, `srat` en tête de ses boîtes", async () => {
    const bytes = await remux("pcm-96k.mp4");
    const entry = findBox(bytes, "moov/trak/mdia/minf/stbl/stsd/ipcm");
    expect(
      String.fromCharCode(...bytes.subarray(entry.body + 32, entry.body + 36)),
    ).toBe("srat");
  });

  it("VP9 : `vpcC` dit les champs facultatifs de la chaîne, ou les valeurs que vaut leur absence", async () => {
    const vpcC = async (codec: string): Promise<number[]> => {
      const bytes = await mux(
        [
          {
            kind: "video",
            timescale: 90000,
            isDefault: true,
            webCodecs: true,
            config: { codec, codedWidth: 16, codedHeight: 16 },
            rotation: 0,
            interlaced: "unknown",
          },
        ],
        [{ ...sample(u8(1), 0, 3000), key: true }],
      );
      expect(auditIso(bytes)).toEqual([]);
      const b = findBox(bytes, "moov/trak/mdia/minf/stbl/stsd/vp09/vpcC");
      return [...bytes.subarray(b.body + 4, b.body + 10)];
    };
    // Absents : 4:2:0 colocalisé (1), BT.709 (1, 1, 1), plage légale (0).
    expect(await vpcC("vp09.00.10.08")).toEqual([0, 10, 0x82, 1, 1, 1]);
    expect(await vpcC("vp09.02.10.10.01.09.16.09.01")).toEqual([
      2, 10, 0xa3, 9, 16, 9,
    ]);
    // Profil 1 : 4:2:2 ou 4:4:4, que la chaîne doit dire.
    expect(() =>
      new Mp4Muxer(new MemorySink()).addTrack({
        kind: "video",
        timescale: 90000,
        isDefault: true,
        webCodecs: true,
        config: { codec: "vp09.01.10.08", codedWidth: 16, codedHeight: 16 },
        rotation: 0,
        interlaced: "unknown",
      }),
    ).toThrow();
  });
});
