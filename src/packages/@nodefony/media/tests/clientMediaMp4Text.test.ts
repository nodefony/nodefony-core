/**
 * `media/format/mp4` — les SOUS-TITRES (ADR `0034-media-contrat.md`, D15, « Les
 * sous-titres : une piste texte ») : `tx3g` lu et écrit, `wvtt` lu, des
 * phrases dans les deux sens.
 *
 * - l'écriture `tx3g` champ par champ contre 3GPP TS 26.245 V19.0.0 (section
 *   citée dans chaque test ; la norme se lit gratuitement, ne se copie pas) ;
 * - les fixtures `mov_text` de ffmpeg (`fixtures/mp4/index.ts`) : mêmes
 *   phrases que `ffmpeg -f webvtt` ;
 * - l'aller-retour : NOTRE écriture relue par ffprobe et par ffmpeg en
 *   WebVTT, textes égaux et temps exacts à la milliseconde ;
 * - la syntaxe (`isoSyntax`, étendu à `tx3g`, `ftab`, `text`, `sbtl`).
 *
 * Les fichiers de conformité MPEG (`09_text`, `22_tx3g`, `16_vtt`) sont lus
 * dans `clientMediaMp4Conformance.test.ts` ; troncatures et mutations dans
 * `clientMediaMp4Fuzz.test.ts`.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { FormatError, bytesSource } from "../src/format/core/index";
import type {
  ISample,
  ITextCue,
  ITextTrack,
} from "../src/format/core/index";
import { Mp4Demuxer, readTextSample } from "../src/format/mp4/demux";
import { textSamples } from "../src/format/mp4/mux";
import { concat } from "./fixtures/bitstream";
import { FFMPEG, ffmpegCues, ffprobePackets } from "./fixtures/ffprobe";
import { drain } from "./fixtures/formatFuzz";
import { findBox, patched } from "./fixtures/isoBoxes";
import { auditIso } from "./fixtures/isoSyntax";
import { MP4_DIR, mp4Fixture } from "./fixtures/mp4/index";
import { cueInMs, inTicks, subtitledMp4 } from "./fixtures/subtitles";
import type { ISecondsCue } from "./fixtures/subtitles";

vi.setConfig({ testTimeout: 60_000 });

const TMP = mkdtempSync(join(tmpdir(), "mp4-text-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

/** Les phrases des essais : accents, deux lignes, phrases bout à bout, trou au début et au milieu. */
const CUES: readonly ISecondsCue[] = [
  { start: 0.1, end: 0.4, text: "Première phrase" },
  { start: 0.4, end: 0.64, text: "Deux lignes,\né ï ö Ä €" },
  { start: 0.8, end: 0.96, text: "Dernière" },
];

const TRACK: ITextTrack = {
  id: 1,
  kind: "text",
  codec: "tx3g",
  timescale: 1000,
  durationTicks: null,
  isDefault: false,
  webCodecs: false,
  role: null,
};

/** Le refus codé que lève une fonction ; échoue sur toute autre exception. */
function faultOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof FormatError) return error.reason;
    throw error;
  }
  return "aucun refus";
}

const view = (b: Uint8Array): DataView =>
  new DataView(b.buffer, b.byteOffset, b.byteLength);

/** Le fichier écrit par la lib : vidéo 160×120 + son + `tx3g`. */
const written = (options: Parameters<typeof subtitledMp4>[2] = {}) =>
  subtitledMp4(mp4Fixture("avc-aac-progressive.mp4"), CUES, options);

/** Les phrases de la piste texte d'un fichier, relues par la lib, en ms. */
async function cuesOf(bytes: Uint8Array): Promise<ITextCue[]> {
  const { info, samples } = await drain(new Mp4Demuxer(bytesSource(bytes)));
  const track = info.tracks.find((t) => t.kind === "text");
  if (track?.kind !== "text") throw new Error("aucune piste texte");
  return samples
    .filter((s) => s.trackId === track.id)
    .flatMap((s) => readTextSample(track, s))
    .map((c) => cueInMs(c, track.timescale));
}

const asMs = (cues: readonly ISecondsCue[]): ITextCue[] => inTicks(cues, 1000);

describe("mp4 — sous-titres : des phrases aux échantillons (`textSamples`)", () => {
  it("trous comblés par des échantillons de longueur 0, bout à bout depuis 0 (TS 26.245 §5.17 ; 14496-12 `stts`/`trun`)", () => {
    const samples = textSamples(7, asMs(CUES));
    expect(
      samples.map((s) => [s.trackId, s.dts, s.pts, s.durationTicks, s.key]),
    ).toEqual([
      [7, 0, 0, 100, true],
      [7, 100, 100, 300, true],
      [7, 400, 400, 240, true],
      [7, 640, 640, 160, true],
      [7, 800, 800, 160, true],
    ]);
    // Chaque échantillon commence où finit le précédent.
    samples.slice(1).forEach((s, k) => {
      const before = samples[k];
      expect(s.dts).toBe((before?.dts ?? 0) + (before?.durationTicks ?? 0));
    });
    expect([...(samples[0]?.data ?? [])]).toEqual([0, 0]);
  });

  it("un échantillon : longueur sur 16 bits, puis le texte en UTF-8, sans zéro final ni boîte de style (§5.17, §5.1)", () => {
    const [, , second] = textSamples(1, asMs(CUES));
    const data = second?.data ?? new Uint8Array(0);
    const utf8 = new TextEncoder().encode("Deux lignes,\né ï ö Ä €");
    expect(view(data).getUint16(0)).toBe(utf8.length);
    expect(data.length).toBe(2 + utf8.length);
    expect(data.subarray(2)).toEqual(utf8);
  });

  it("`from` : un lot qui suit le précédent comble depuis sa fin", () => {
    const samples = textSamples(
      1,
      [{ startTicks: 1500, endTicks: 1600, text: "x" }],
      1000,
    );
    expect(samples.map((s) => [s.dts, s.durationTicks])).toEqual([
      [1000, 500],
      [1500, 100],
    ]);
  });

  it("refus codés : `order` (chevauchement, phrase vide ou à rebours), `limit` (> 2 048 octets, §5.17)", () => {
    expect(
      faultOf(() =>
        textSamples(1, [
          { startTicks: 0, endTicks: 500, text: "a" },
          { startTicks: 499, endTicks: 900, text: "b" },
        ]),
      ),
    ).toBe("order");
    expect(
      faultOf(() =>
        textSamples(1, [{ startTicks: 5, endTicks: 5, text: "a" }]),
      ),
    ).toBe("order");
    expect(
      faultOf(() =>
        textSamples(1, [{ startTicks: 0, endTicks: 10, text: "a" }], 20),
      ),
    ).toBe("order");
    // 2 048 octets passent ; 2 049 non — en octets UTF-8, pas en caractères.
    expect(
      textSamples(1, [{ startTicks: 0, endTicks: 1, text: "é".repeat(1024) }]),
    ).toHaveLength(1);
    expect(
      faultOf(() =>
        textSamples(1, [
          { startTicks: 0, endTicks: 1, text: `${"é".repeat(1024)}a` },
        ]),
      ),
    ).toBe("limit");
  });
});

describe("mp4 — sous-titres : des échantillons aux phrases (`readTextSample`)", () => {
  const sample = (data: Uint8Array, dts = 40, duration = 60): ISample => ({
    trackId: 1,
    dts,
    pts: dts,
    durationTicks: duration,
    key: true,
    data,
  });
  const tx3g = (...parts: Uint8Array[]): Uint8Array => concat(parts);
  const len = (n: number): Uint8Array => Uint8Array.of(n >> 8, n & 255);
  const box = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + body.length);
    view(out).setUint32(0, out.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(body, 8);
    return out;
  };

  it("UTF-8 ; temps = pts et pts + durée de l'échantillon", () => {
    const text = new TextEncoder().encode("Bonjour\nà tous");
    expect(readTextSample(TRACK, sample(tx3g(len(text.length), text)))).toEqual(
      [{ startTicks: 40, endTicks: 100, text: "Bonjour\nà tous" }],
    );
  });

  it("UTF-16 annoncé par la marque d'ordre \\uFEFF : décodé, la marque retirée (§5.1, §5.2)", () => {
    const utf16 = Uint8Array.of(0xfe, 0xff, 0, 0x48, 0, 0xe9, 0x20, 0xac);
    expect(
      readTextSample(TRACK, sample(tx3g(len(utf16.length), utf16)))[0]?.text,
    ).toBe("Hé€");
  });

  it("boîtes de modification (`styl`, `hlit`, inconnue) sautées (§5.17)", () => {
    const text = new TextEncoder().encode("gras");
    const styl = box(
      "styl",
      Uint8Array.of(0, 1, 0, 0, 0, 4, 0, 1, 1, 18, 255, 255, 255, 255),
    );
    const hlit = box("hlit", Uint8Array.of(0, 0, 0, 2));
    const odd = box("zzzz", Uint8Array.of(1, 2, 3));
    expect(
      readTextSample(TRACK, sample(tx3g(len(4), text, styl, hlit, odd))),
    ).toEqual([{ startTicks: 40, endTicks: 100, text: "gras" }]);
  });

  it("moment sans texte : longueur 0, ou échantillon vide → aucune phrase", () => {
    expect(readTextSample(TRACK, sample(len(0)))).toEqual([]);
    expect(readTextSample(TRACK, sample(new Uint8Array(0)))).toEqual([]);
  });

  it("une longueur qui déborde l'échantillon : `corrupt`", () => {
    expect(
      faultOf(() =>
        readTextSample(TRACK, sample(tx3g(len(9), Uint8Array.of(65)))),
      ),
    ).toBe("corrupt");
  });

  it("`wvtt` : une phrase par `vttc` (`payl`, `sttg`), `vtte` et `vtta` sans phrase ; boîte qui déborde : `corrupt`", () => {
    const vtt: ITextTrack = { ...TRACK, codec: "wvtt" };
    const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
    const two = concat([
      box(
        "vttc",
        concat([box("sttg", utf8("line:0")), box("payl", utf8("Un"))]),
      ),
      box("vttc", box("payl", utf8("Deux"))),
    ]);
    expect(readTextSample(vtt, sample(two))).toEqual([
      { startTicks: 40, endTicks: 100, text: "Un", settings: "line:0" },
      { startTicks: 40, endTicks: 100, text: "Deux" },
    ]);
    expect(readTextSample(vtt, sample(box("vtte", new Uint8Array(0))))).toEqual(
      [],
    );
    expect(readTextSample(vtt, sample(box("vtta", utf8("NOTE"))))).toEqual([]);
    const broken = box("vttc", box("payl", utf8("x")));
    view(broken).setUint32(0, 99);
    expect(faultOf(() => readTextSample(vtt, sample(broken)))).toBe("corrupt");
  });
});

describe("mp4 — sous-titres : la piste `tx3g` écrite, champ par champ (TS 26.245 V19.0.0)", () => {
  it("relue par la lib : piste `text`, codec `tx3g`, langue, libellé, rôle, et les mêmes phrases", async () => {
    const bytes = await written();
    const { info } = await drain(new Mp4Demuxer(bytesSource(bytes)));
    const text = info.tracks.at(-1);
    expect(text).toMatchObject({
      kind: "text",
      codec: "tx3g",
      language: "fra",
      label: "Français",
      webCodecs: false,
      role: { scheme: "urn:mpeg:dash:role:2011", value: "subtitle" },
    });
    expect(await cuesOf(bytes)).toEqual(asMs(CUES));
  });

  it("`hdlr` : `sbtl` par défaut (QTFF « Subtitle media »), `text` sur demande (§5.13) ; en-tête `nmhd` vide (§5.14) ; langue ISO 639-2/T dans `mdhd` (§5.9)", async () => {
    for (const handler of ["sbtl", "text"] as const) {
      const bytes = await written(handler === "sbtl" ? {} : { handler });
      const hdlr = findBox(bytes, "moov/trak[2]/mdia/hdlr");
      expect(
        new TextDecoder().decode(bytes.subarray(hdlr.body + 8, hdlr.body + 12)),
      ).toBe(handler);
      const nmhd = findBox(bytes, "moov/trak[2]/mdia/minf/nmhd");
      expect(nmhd.end - nmhd.start).toBe(12);
      expect(view(bytes).getUint32(nmhd.body)).toBe(0);
      const mdhd = findBox(bytes, "moov/trak[2]/mdia/mdhd");
      const code = view(bytes).getUint16(mdhd.body + 20);
      expect(
        String.fromCharCode(
          ((code >> 10) & 31) + 96,
          ((code >> 5) & 31) + 96,
          (code & 31) + 96,
        ),
      ).toBe("fra");
    }
  });

  it("`tkhd` : `layer` −1 (§5.7), région = largeur de la vidéo × 0,15 de sa hauteur, posée par `ty` entier à 0,85 (§5.7 ; QTFF « Subtitle track header size and placement »), volume 0", async () => {
    const bytes = await written();
    const tkhd = findBox(bytes, "moov/trak[2]/tkhd");
    const v = view(bytes);
    const at = tkhd.body + 4; // après version et drapeaux (version 0)
    expect(v.getInt16(at + 28)).toBe(-1); // layer
    expect(v.getUint16(at + 32)).toBe(0); // volume
    const matrix = Array.from({ length: 9 }, (_, k) =>
      v.getInt32(at + 36 + k * 4),
    );
    expect(matrix).toEqual([
      0x10000,
      0,
      0,
      0,
      0x10000,
      0,
      0,
      102 * 0x10000,
      0x40000000,
    ]);
    // tx, ty : « restricted to be integers (the lower 16 bits […] shall be zero) ».
    expect((matrix[7] ?? 1) & 0xffff).toBe(0);
    expect(v.getUint32(at + 72) / 0x10000).toBe(160);
    expect(v.getUint32(at + 76) / 0x10000).toBe(18);
  });

  it("`TextSampleEntry('tx3g')` (§5.16) : drapeaux 0, centré en bas, fond transparent, boîte = la région, style par défaut (§5.15), `ftab` à une police `Sans-Serif` (§5.4)", async () => {
    const bytes = await written();
    const entry = findBox(bytes, "moov/trak[2]/mdia/minf/stbl/stsd/tx3g");
    const v = view(bytes);
    const p = entry.body;
    // SampleEntry : 6 octets réservés, data_reference_index 1.
    expect([...bytes.subarray(p, p + 6)]).toEqual([0, 0, 0, 0, 0, 0]);
    expect(v.getUint16(p + 6)).toBe(1);
    const f = p + 8;
    expect(v.getUint32(f)).toBe(0); // displayFlags
    expect([v.getInt8(f + 4), v.getInt8(f + 5)]).toEqual([1, -1]);
    expect(v.getUint8(f + 9)).toBe(0); // alpha du fond
    // BoxRecord : top, left, bottom, right = la région (18 × 160).
    expect([0, 2, 4, 6].map((k) => v.getInt16(f + 10 + k))).toEqual([
      0, 0, 18, 160,
    ]);
    // StyleRecord : startChar = endChar = 0 « in a sample description », police 1,
    // sans style, taille 12 (5 % de 120 = 6, jamais sous 12, §5.4), blanc opaque.
    expect([
      v.getUint16(f + 18),
      v.getUint16(f + 20),
      v.getUint16(f + 22),
    ]).toEqual([0, 0, 1]);
    expect([v.getUint8(f + 24), v.getUint8(f + 25)]).toEqual([0, 12]);
    expect(v.getUint32(f + 26)).toBe(0xffffffff);
    // « A font table shall follow » : `ftab` juste après, puis la fin de l'entrée.
    const ftab = f + 30;
    expect(new TextDecoder().decode(bytes.subarray(ftab + 4, ftab + 8))).toBe(
      "ftab",
    );
    expect(ftab + v.getUint32(ftab)).toBe(entry.end);
    expect(v.getUint16(ftab + 8)).toBe(1); // entry-count
    expect(v.getUint16(ftab + 10)).toBe(1); // font-ID
    const length = v.getUint8(ftab + 12);
    expect(
      new TextDecoder().decode(bytes.subarray(ftab + 13, ftab + 13 + length)),
    ).toBe("Sans-Serif");
  });

  it("taille de police : 5 % de la hauteur de la vidéo (W3C WebVTT §7.4, « 5vh »), bornée à [12, 255]", async () => {
    const { textRegion } = await import("../src/format/mp4/entry");
    expect(textRegion(1920, 1080)).toEqual({
      width: 1920,
      height: 162,
      ty: 918,
      font: 54,
    });
    expect(textRegion(0, 0).font).toBe(12);
    expect(textRegion(16000, 8000).font).toBe(255);
  });

  it("la boîte `kind` (14496-12) : écrite dans `udta` de la piste, deux chaînes terminées par un zéro ; absente sans rôle", async () => {
    const bytes = await written();
    const kind = findBox(bytes, "moov/trak[2]/udta/kind");
    expect(
      new TextDecoder().decode(bytes.subarray(kind.body + 4, kind.end)),
    ).toBe("urn:mpeg:dash:role:2011\0subtitle\0");
    const bare = await written({ role: null });
    expect(() => findBox(bare, "moov/trak[2]/udta")).toThrow(/absente/u);
  });

  it("`isoSyntax` : aucun écart, ni dans les boîtes ISO ni dans `tx3g` (TS 26.245 §5.16) — et l'outil mord", async () => {
    for (const handler of ["sbtl", "text"] as const)
      expect(auditIso(await written({ handler }))).toEqual([]);
    const bytes = await written();
    const entry = findBox(bytes, "moov/trak[2]/mdia/minf/stbl/stsd/tx3g");
    const f = entry.body + 8;
    // Style par défaut d'une police absente de `ftab`, et startChar non nul.
    const broken = patched(bytes, (v) => {
      v.setUint16(f + 22, 9);
      v.setUint16(f + 18, 1);
    });
    expect(auditIso(broken)).toEqual([
      "/moov/trak/mdia/minf/stbl/stsd/tx3g : StyleRecord startChar/endChar non nuls (§5.16)",
      "/moov/trak/mdia/minf/stbl/stsd/tx3g : police 9 du style par défaut absente de ftab",
    ]);
    // `ftab` remplacée par une autre boîte : « A font table shall follow ».
    const noFtab = patched(bytes, (_, copy) =>
      copy.set(new TextEncoder().encode("free"), f + 34),
    );
    expect(auditIso(noFtab)).toContain(
      "/moov/trak/mdia/minf/stbl/stsd/tx3g : pas de ftab après les champs (§5.16)",
    );
  });
});

describe.skipIf(!FFMPEG)("mp4 — sous-titres relus par ffmpeg", () => {
  it.each(["avc-aac-movtext.mp4", "movtext-fragmented.mp4"])(
    "fixture `mov_text` de ffmpeg (%s) : les phrases de la lib sont celles de `ffmpeg -f webvtt`",
    async (name) => {
      const mine = await cuesOf(mp4Fixture(name));
      expect(mine).toEqual(ffmpegCues(join(MP4_DIR, name)));
      expect(mine.map((c) => c.text)).toEqual(CUES.map((c) => c.text));
    },
  );

  it.each(["sbtl", "text"] as const)(
    "aller-retour (`hdlr` %s) : notre écriture relue par ffmpeg en WebVTT, mêmes textes, temps exacts à la ms ; paquets de ffprobe = nos échantillons",
    async (handler) => {
      const bytes = await written({ handler });
      const out = join(TMP, `rt-${handler}.mp4`);
      writeFileSync(out, bytes);
      // Exact : pas de décalage (ffmpeg en ajoute 80 ms dans sa propre
      // écriture fragmentée — `movtext-fragmented.mp4` : ses phrases
      // commencent à 180 ms au lieu de 100).
      expect(ffmpegCues(out)).toEqual(asMs(CUES));
      const textIndex = 2;
      const packets = ffprobePackets(out).filter((p) => p.stream === textIndex);
      const samples = textSamples(3, asMs(CUES));
      expect(packets.map((p) => [p.dts, p.duration, p.size])).toEqual(
        samples.map((s) => [s.dts, s.durationTicks, s.data.length]),
      );
    },
  );
});
