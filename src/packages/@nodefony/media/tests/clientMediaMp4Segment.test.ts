/**
 * Le découpage en segments (D17, étape 3a) : `Mp4Muxer` vers une `ISegmentSink` écrit une
 * section d'initialisation puis des segments fMP4 fermés (RFC 8216 §3.3),
 * sans retour en arrière ; `eventPlaylist` en écrit le manifeste `EVENT`.
 * Bout à bout, les segments forment un MP4 fragmenté que la lib et ffmpeg
 * relisent ; le manifeste se lit par ffmpeg comme une source HLS.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ChunkedMuxer, bytesSource } from "../src/format/core/index";
import type {
  IByteSink,
  INewTrack,
  IRecordedSegment,
  ISample,
  ISegmentSink,
  ITrack,
} from "../src/format/core/index";
import { EventPlaylist, eventPlaylist } from "../src/format/hls";
import { Mp4Demuxer } from "../src/format/mp4/demux";
import { Mp4Muxer } from "../src/format/mp4/mux";
import type { IMp4MuxerOptions } from "../src/format/mp4/mux";
import type { IMuxSample } from "../src/format/core/mux";
import { FFMPEG, ffmpegDecodeErrors, ffprobe } from "./fixtures/ffprobe";
import { drain, sha256 } from "./fixtures/formatFuzz";
import { mp4Fixture } from "./fixtures/mp4/index";

const TMP = mkdtempSync(join(tmpdir(), "media-segment-"));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const read = (bytes: Uint8Array) => drain(new Mp4Demuxer(bytesSource(bytes)));

const asNew = (track: ITrack): INewTrack => {
  const { id: _, durationTicks: __, ...rest } = track;
  return rest;
};

/** Une cible qui garde les segments, et dit si elle a été fermée. */
class Segments implements ISegmentSink {
  readonly list: IRecordedSegment[] = [];
  closed = false;
  segment(closed: IRecordedSegment): Promise<void> {
    if (this.closed) return Promise.reject(new Error("après la fermeture"));
    this.list.push(closed);
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
  /** Tout, bout à bout. */
  joined(): Uint8Array {
    const out = new Uint8Array(
      this.list.reduce((n, s) => n + s.bytes.length, 0),
    );
    let at = 0;
    for (const s of this.list) {
      out.set(s.bytes, at);
      at += s.bytes.length;
    }
    return out;
  }
}

async function segment(
  tracks: readonly INewTrack[],
  samples: readonly ISample[],
  options: IMp4MuxerOptions,
): Promise<Segments> {
  const out = new Segments();
  const muxer = new Mp4Muxer(out, options);
  for (const t of tracks) muxer.addTrack(t);
  await muxer.start();
  for (const s of samples) await muxer.write(s);
  await muxer.finish();
  return out;
}

/** Les types des boîtes de premier niveau. */
function topBoxes(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const types: string[] = [];
  for (let at = 0; at + 8 <= bytes.length; at += view.getUint32(at))
    types.push(String.fromCharCode(...bytes.subarray(at + 4, at + 8)));
  return types;
}

/** Une boîte, n'importe où : ses quatre lettres présentes dans les octets. */
const contains = (bytes: Uint8Array, type: string): boolean =>
  Buffer.from(bytes).includes(Buffer.from(type, "latin1"));

const digest = (samples: readonly ISample[], id: number) =>
  samples
    .filter((s) => s.trackId === id)
    .map((s) => [s.dts, s.pts, s.durationTicks, s.key, sha256(s.data)]);

/**
 * Une minute de vidéo à 25 i/s, une image clé par seconde (comme
 * `web/capture`), et son son : les octets d'une vraie fixture, répétés.
 */
async function minute(): Promise<{ tracks: INewTrack[]; samples: ISample[] }> {
  const source = await read(mp4Fixture("avc-aac-progressive.mp4"));
  const [video, audio] = source.info.tracks;
  if (video?.kind !== "video" || audio?.kind !== "audio")
    throw new Error("fixture : vidéo puis son attendus");
  const frame = source.samples.find((s) => s.trackId === video.id && s.key);
  const delta = source.samples.find((s) => s.trackId === video.id && !s.key);
  const packet = source.samples.find((s) => s.trackId === audio.id);
  if (frame === undefined || delta === undefined || packet === undefined)
    throw new Error("fixture incomplète");
  const vStep = video.timescale / 25;
  const aStep = packet.durationTicks;
  const samples: ISample[] = [];
  let a = 0;
  for (let i = 0; i < 60 * 25; i++) {
    const t = i * vStep;
    const key = i % 25 === 0;
    samples.push({
      trackId: 1,
      dts: t,
      pts: t,
      durationTicks: vStep,
      key,
      data: (key ? frame : delta).data,
    });
    // Le son jusqu'à la fin de cette image, entrelacé dans le temps.
    const until = ((i + 1) * vStep * audio.timescale) / video.timescale;
    for (; a * aStep < until; a++)
      samples.push({
        trackId: 2,
        dts: a * aStep,
        pts: a * aStep,
        durationTicks: aStep,
        key: true,
        data: packet.data,
      });
  }
  return { tracks: [asNew(video), asNew(audio)], samples };
}

/** La fixture réelle, pistes renumérotées 1..n dans leur ordre. */
async function fixture(): Promise<{ tracks: INewTrack[]; samples: ISample[] }> {
  const source = await read(mp4Fixture("avc-aac-progressive.mp4"));
  const ids = source.info.tracks.map((t) => t.id);
  const samples: ISample[] = [];
  for (const s of source.samples)
    samples.push(Object.assign({}, s, { trackId: ids.indexOf(s.trackId) + 1 }));
  return { tracks: source.info.tracks.map(asNew), samples };
}

describe("format — le découpage en segments fermés (D17)", () => {
  it("une section d'initialisation, puis des segments `moof` + `mdat` : jamais de `mehd` ni de `mfra`", async () => {
    const { tracks, samples } = await minute();
    const out = await segment(tracks, samples, { segmentSeconds: 6 });
    const [init, ...media] = out.list;
    expect(init?.kind).toBe("init");
    expect(init?.sequence).toBe(0);
    expect(topBoxes(init?.bytes ?? new Uint8Array())).toEqual(["ftyp", "moov"]);
    // `mehd` serait une durée fausse sans retour en arrière (RFC 8216 §3.3 :
    // durées nulles dans la section d'initialisation).
    expect(contains(init?.bytes ?? new Uint8Array(), "mehd")).toBe(false);
    expect(media.length).toBeGreaterThan(0);
    for (const m of media) {
      expect(m.kind).toBe("media");
      expect(new Set(topBoxes(m.bytes))).toEqual(new Set(["moof", "mdat"]));
      expect(contains(m.bytes, "tfdt")).toBe(true);
      expect(contains(m.bytes, "mfra")).toBe(false);
    }
    expect(out.closed).toBe(true);
  });

  it("des segments de 6 s, numérotés, chacun ouvert sur une image clé, sans trou ni chevauchement", async () => {
    const { tracks, samples } = await minute();
    const media = (
      await segment(tracks, samples, { segmentSeconds: 6 })
    ).list.slice(1);
    expect(media.map((m) => m.sequence)).toEqual(media.map((_, i) => i + 1));
    expect(media).toHaveLength(10);
    for (const m of media) {
      expect(m.durationS).toBeCloseTo(6, 6);
      expect(m.independent).toBe(true);
    }
    media.forEach((m, i) => {
      const next = media[i + 1];
      if (next !== undefined)
        expect(next.startS).toBeCloseTo(m.startS + m.durationS, 9);
    });
    expect(media[0]?.startS).toBe(0);
  });

  it("aucun segment ne dépasse `segmentSeconds` quand les images clés sont plus serrées", async () => {
    const { tracks, samples } = await minute();
    for (const seconds of [2, 2.5, 4, 10]) {
      const media = (
        await segment(tracks, samples, { segmentSeconds: seconds })
      ).list.slice(1);
      for (const m of media)
        expect(m.durationS).toBeLessThanOrEqual(seconds + 1e-9);
      expect(media.reduce((n, m) => n + m.durationS, 0)).toBeCloseTo(60, 6);
    }
  });

  it("bout à bout : un MP4 fragmenté que la lib relit à l'identique", async () => {
    const { tracks, samples } = await minute();
    const out = await segment(tracks, samples, { segmentSeconds: 6 });
    const back = await read(out.joined());
    expect(back.info.tracks.map((t) => t.kind)).toEqual(["video", "audio"]);
    expect(digest(back.samples, 1)).toEqual(digest(samples, 1));
    expect(digest(back.samples, 2)).toEqual(digest(samples, 2));
  });

  it("une fixture réelle (images clés toutes les 0,48 s) : segments fermés aux fragments, rien perdu", async () => {
    const { tracks, samples: renumbered } = await fixture();
    const out = await segment(tracks, renumbered, {
      chunkSeconds: 0.2,
      segmentSeconds: 0.5,
    });
    const media = out.list.slice(1);
    expect(media.map((m) => m.durationS.toFixed(2))).toEqual([
      "0.48",
      "0.48",
      "0.04",
    ]);
    const back = await read(out.joined());
    expect(digest(back.samples, 1)).toEqual(digest(renumbered, 1));
    expect(digest(back.samples, 2)).toEqual(digest(renumbered, 2));
  });

  // La minute fabriquée répète les mêmes images H.264 (`frame_num` faux) :
  // seul un flux réel sert au décodeur de ffmpeg.
  it.runIf(FFMPEG)(
    "ffmpeg décode le MP4 recollé, et le manifeste `EVENT` fini comme une source HLS",
    async () => {
      const { tracks, samples } = await fixture();
      const out = await segment(tracks, samples, {
        chunkSeconds: 0.2,
        segmentSeconds: 0.5,
      });
      const joined = join(TMP, "joined.mp4");
      writeFileSync(joined, out.joined());
      expect(ffmpegDecodeErrors(joined)).toBe("");
      const [init, ...media] = out.list;
      writeFileSync(join(TMP, "init.mp4"), init?.bytes ?? new Uint8Array());
      for (const m of media)
        writeFileSync(join(TMP, `${m.sequence}.m4s`), m.bytes);
      const playlist = join(TMP, "index.m3u8");
      writeFileSync(
        playlist,
        eventPlaylist(
          "init.mp4",
          media.map((m) => ({
            uri: `${m.sequence}.m4s`,
            durationS: m.durationS,
          })),
          { targetS: 1, ended: true },
        ),
      );
      expect(ffmpegDecodeErrors(playlist)).toBe("");
      // Et lu en entier : les 25 images, par le démultiplexeur HLS de ffmpeg.
      const counted = ffprobe(playlist, [
        "-count_frames",
        "-select_streams",
        "v",
        "-show_entries",
        "stream=nb_read_frames",
      ]);
      expect(JSON.stringify(counted)).toContain('"nb_read_frames":"25"');
    },
  );
});

describe("format — le manifeste d'un enregistrement (`eventPlaylist`, RFC 8216)", () => {
  const at = new Date("2026-12-12T14:54:23.031Z");
  const segs = [
    { uri: "1.m4s", durationS: 6, date: at },
    { uri: "2.m4s", durationS: 5.96 },
  ];

  it("en cours : version 6 (§7, `EXT-X-MAP`), type `EVENT`, section d'initialisation, sans `EXT-X-ENDLIST`", () => {
    expect(eventPlaylist("init.mp4", segs, { targetS: 6, ended: false })).toBe(
      [
        "#EXTM3U",
        "#EXT-X-VERSION:6",
        "#EXT-X-PLAYLIST-TYPE:EVENT",
        "#EXT-X-TARGETDURATION:6",
        "#EXT-X-MEDIA-SEQUENCE:0",
        '#EXT-X-MAP:URI="init.mp4"',
        "#EXT-X-PROGRAM-DATE-TIME:2026-12-12T14:54:23.031Z",
        "#EXTINF:6.000,",
        "1.m4s",
        "#EXTINF:5.960,",
        "2.m4s",
        "",
      ].join("\n"),
    );
  });

  it("fini : le même texte, avec `EXT-X-ENDLIST` ajouté à la fin (§6.2.1 : on n'y fait qu'ajouter)", () => {
    const running = eventPlaylist("init.mp4", segs, {
      targetS: 6,
      ended: false,
    });
    const ended = eventPlaylist("init.mp4", segs, { targetS: 6, ended: true });
    expect(ended).toBe(`${running}#EXT-X-ENDLIST\n`);
  });

  it("la durée cible ne bouge pas d'un manifeste au suivant tant qu'aucun segment arrondi ne la dépasse (§6.2.1, §4.3.3.1)", () => {
    const target = (list: typeof segs) =>
      /TARGETDURATION:(\d+)/.exec(
        eventPlaylist("i", list, { targetS: 6, ended: false }),
      )?.[1];
    expect(target([])).toBe("6");
    expect(target(segs)).toBe("6");
    expect(target([...segs, { uri: "3.m4s", durationS: 6.4 }])).toBe("6");
    // Un groupe d'images plus long que le segment : la cible est relevée.
    expect(target([...segs, { uri: "3.m4s", durationS: 6.6 }])).toBe("7");
  });

  it("tenu au fil de l'eau : `EventPlaylist` donne le même texte que `eventPlaylist`, et 200 000 segments passent (aucun étalement d'arguments)", () => {
    const playlist = new EventPlaylist("init.mp4", 6);
    playlist.add(segs[0] as (typeof segs)[number]);
    playlist.add(segs[1] as (typeof segs)[number]);
    expect(playlist.render(false)).toBe(
      eventPlaylist("init.mp4", segs, { targetS: 6, ended: false }),
    );
    // Une caméra plus de deux semaines en segments de 6 s.
    const long = new EventPlaylist("init.mp4", 6);
    for (let i = 1; i <= 200_000; i++)
      long.add({ uri: `${i}.m4s`, durationS: 6 });
    expect(long.length).toBe(200_000);
    expect(long.render(true).endsWith("200000.m4s\n#EXT-X-ENDLIST\n")).toBe(
      true,
    );
  });
});

/**
 * Le découpage vit dans le socle (`ChunkedMuxer`) : un format par morceaux
 * quelconque (ici un format d'essai, octets lisibles) l'a sans rien écrire.
 */
class TestMuxer extends ChunkedMuxer {
  constructor(sink: IByteSink | ISegmentSink) {
    super(sink, "webm", { chunkSeconds: 1, segmentSeconds: 3 });
  }
  protected accept(): void {
    // Toute piste.
  }
  protected async header(): Promise<void> {
    await this.emit(new TextEncoder().encode("H"));
    await this.emit(new TextEncoder().encode("EAD"));
  }
  protected async chunk(samples: readonly IMuxSample[]): Promise<void> {
    await this.emit(
      new TextEncoder().encode(`[${samples.map((x) => x.dts).join(",")}]`),
    );
  }
  protected async trailer(): Promise<void> {
    await this.emit(new TextEncoder().encode("END"));
  }
}

describe("socle — le découpage en segments pour tout format par morceaux (D17)", () => {
  /** Quatre-vingts images à 10 i/s, une clé par seconde, et leur son. */
  const feed = async (muxer: TestMuxer): Promise<void> => {
    // Les pistes d'une vraie fixture ; l'image pilote en 1/10 s, le son en 1/100.
    const [video, audio] = (await fixture()).tracks;
    if (video === undefined || audio === undefined) throw new Error("fixture");
    muxer.addTrack({ ...video, timescale: 10 });
    muxer.addTrack({ ...audio, timescale: 1000 });
    await muxer.start();
    for (let i = 0; i < 80; i++) {
      // Image clé chaque seconde, son entrelacé.
      await muxer.write({
        trackId: 1,
        dts: i,
        pts: i,
        durationTicks: 1,
        key: i % 10 === 0,
        data: new Uint8Array(1),
      });
      await muxer.write({
        trackId: 2,
        dts: i * 100,
        pts: i * 100,
        durationTicks: 100,
        key: true,
        data: new Uint8Array(1),
      });
    }
    await muxer.finish();
  };

  it("l'en-tête entier en section d'initialisation ; des segments de 3 s pilotés par la vidéo ; la fin dans le dernier", async () => {
    const out = new Segments();
    await feed(new TestMuxer(out));
    const text = (b: Uint8Array) => new TextDecoder().decode(b);
    expect(out.closed).toBe(true);
    expect(out.list[0]?.kind).toBe("init");
    expect(text(out.list[0]?.bytes ?? new Uint8Array())).toBe("HEAD");
    const media = out.list.slice(1);
    expect(media.map((x) => x.sequence)).toEqual(media.map((_, i) => i + 1));
    expect(media.map((x) => [x.startS, x.durationS])).toEqual([
      [0, 3],
      [3, 3],
      [6, 2],
    ]);
    expect(media.every((x) => x.independent)).toBe(true);
    expect(text(media.at(-1)?.bytes ?? new Uint8Array()).endsWith("END")).toBe(
      true,
    );
    // Bout à bout : exactement ce que le même écrivain écrit dans un fichier.
    const parts: Uint8Array[] = [];
    await feed(
      new TestMuxer({
        write: (b) => {
          parts.push(b);
          return Promise.resolve();
        },
        close: () => Promise.resolve(),
      }),
    );
    expect(text(out.joined())).toBe(parts.map(text).join(""));
  });

  it("la vidéo se TAIT 15 s (onglet caché, encodeur figé) : les segments continuent de partir, mesurés sur le son ; l'image revenue, ils repartent sur une image clé", async () => {
    const out = new Segments();
    const muxer = new TestMuxer(out);
    const [video, audio] = (await fixture()).tracks;
    if (video === undefined || audio === undefined) throw new Error("fixture");
    muxer.addTrack({ ...video, timescale: 10 });
    muxer.addTrack({ ...audio, timescale: 1000 });
    await muxer.start();
    const sent: number[] = [];
    for (let i = 0; i < 230; i++) {
      // L'image de 0 à 5 s, puis plus rien jusqu'à 20 s ; le son, sans trou.
      if (i < 50 || i >= 200)
        await muxer.write({
          trackId: 1,
          dts: i,
          pts: i,
          durationTicks: 1,
          key: i % 10 === 0,
          data: new Uint8Array(1),
        });
      await muxer.write({
        trackId: 2,
        dts: i * 100,
        pts: i * 100,
        durationTicks: 100,
        key: true,
        data: new Uint8Array(1),
      });
      // Ce qui est parti à cet instant : la vidéo muette ne fige pas l'envoi.
      if (i === 190) sent.push(out.list.length - 1);
    }
    await muxer.finish();
    const media = out.list.slice(1);
    // Pendant le silence (5 → 19 s) : des segments sont partis.
    expect(sent[0]).toBeGreaterThanOrEqual(5);
    // Aucun ne dépasse sa durée de plus d'un morceau ; ils se suivent sans trou.
    let at = 0;
    for (const m of media) {
      expect(m.durationS).toBeLessThanOrEqual(3 + 1);
      expect(m.startS).toBeCloseTo(at, 9);
      at = m.startS + m.durationS;
    }
    expect(at).toBeCloseTo(23, 9);
    // Muets : sans point d'accès ; l'image revenue (20 s) : sur une image clé.
    const back = media.find((m) => m.startS >= 20);
    expect(back?.independent).toBe(true);
    expect(
      media.some((m) => m.startS > 5 && m.startS < 20 && !m.independent),
    ).toBe(true);
  });
});
