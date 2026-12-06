import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import {
  isFieldPair,
  mergePaffSegment,
  paffMerge,
  readPaffTrack,
  fieldPresentationTimes,
  readSliceInfo,
} from "../src/format/paff";
import type { IPaffTrack, ISliceInfo } from "../src/format/paff";

/*
 * Fixtures : de VRAIS segments de diffusion SD (`field-pictures-*` :
 * PAFF, une trame par échantillon ; `frame-pictures-*` : images entières), réduits : chaque échantillon vidéo ne garde que ses
 * NAL jusqu'au début de sa première tranche, chaque échantillon audio 4 octets.
 * En-têtes, tables et en-têtes de tranche sont ceux du flux d'origine.
 */
const fixture = (name: string): Uint8Array =>
  new Uint8Array(
    readFileSync(new URL(`./fixtures/paff/${name}`, import.meta.url)),
  );
const fieldInit = fixture("field-pictures-init.mp4");
const field0 = fixture("field-pictures-seg0.m4s");
const field1 = fixture("field-pictures-seg1.m4s");
const frameInit = fixture("frame-pictures-init.mp4");
const frameSeg = fixture("frame-pictures-seg.m4s");

interface IRun {
  dataOffset: number;
  samples: { duration: number; size: number; offset: number; at: number }[];
}

const dv = (b: Uint8Array) =>
  new DataView(b.buffer, b.byteOffset, b.byteLength);
const type = (b: Uint8Array, at: number) =>
  String.fromCharCode(...b.subarray(at + 4, at + 8));
const find = (
  b: Uint8Array,
  from: number,
  to: number,
  name: string,
  nth = 0,
) => {
  let seen = 0;
  for (let at = from; at + 8 <= to; at += dv(b).getUint32(at))
    if (type(b, at) === name && seen++ === nth)
      return { start: at, end: at + dv(b).getUint32(at) };
  throw new Error(`boîte ${name} absente`);
};

/** Le `trun` de la n-ième piste d'un segment, relu indépendamment du module. */
function run(segment: Uint8Array, nth: number): IRun {
  const v = dv(segment);
  const moof = find(segment, 0, segment.length, "moof");
  const traf = find(segment, moof.start + 8, moof.end, "traf", nth);
  const trun = find(segment, traf.start + 8, traf.end, "trun");
  const word = v.getUint32(trun.start + 8);
  const flags = word & 0xffffff;
  const count = v.getUint32(trun.start + 12);
  let at = trun.start + 16;
  const dataOffset = v.getInt32(at);
  at += 4;
  if (flags & 0x4) at += 4;
  let data = moof.start + dataOffset;
  const samples: IRun["samples"] = [];
  for (let i = 0; i < count; i++) {
    let duration = 0;
    let offset = 0;
    if (flags & 0x100) {
      duration = v.getUint32(at);
      at += 4;
    }
    const size = v.getUint32(at);
    at += 4;
    if (flags & 0x400) at += 4;
    if (flags & 0x800) {
      offset = word >>> 24 === 0 ? v.getUint32(at) : v.getInt32(at);
      at += 4;
    }
    samples.push({ duration, size, offset, at: data });
    data += size;
  }
  return { dataOffset, samples };
}

describe("init.mp4", () => {
  it("codage par trames : piste H.264 entrelacée, de quoi lire ses en-têtes de tranche", () => {
    expect(readPaffTrack(fieldInit)).toMatchObject({
      trackId: 1,
      nalLengthSize: 4,
      frameNumBits: 9,
      pocType: 0,
      pocBits: 8,
    });
  });
  it("un fichier qui n'est pas un init : rien à faire", () => {
    expect(readPaffTrack(new Uint8Array(64))).toBeNull();
    expect(readPaffTrack(field0)).toBeNull();
  });
});

describe("en-têtes de tranche (flux réel)", () => {
  const track = readPaffTrack(fieldInit) as IPaffTrack;
  const { samples } = run(field0, 0);
  const info = (i: number) => {
    const s = samples[i];
    if (s === undefined) throw new Error("échantillon absent");
    return readSliceInfo(field0.subarray(s.at, s.at + s.size), track);
  };
  it("codage par trames : une trame par échantillon, haute puis basse, même frame_num", () => {
    expect(samples).toHaveLength(48);
    expect(info(0)).toEqual({
      frameNum: 107,
      field: true,
      bottom: false,
      poc: 214,
    });
    expect(info(1)).toEqual({
      frameNum: 107,
      field: true,
      bottom: true,
      poc: 215,
    });
    expect(info(2)).toEqual({
      frameNum: 108,
      field: true,
      bottom: false,
      poc: 222,
    });
  });
  it("un échantillon sans tranche : illisible, donc jamais fusionné", () => {
    expect(
      readSliceInfo(new Uint8Array([0, 0, 0, 2, 9, 16]), track),
    ).toBeNull();
    expect(readSliceInfo(new Uint8Array(3), track)).toBeNull();
  });
});

describe("appariement des trames", () => {
  const track = { pocBits: 8 } as IPaffTrack;
  const f = (
    frameNum: number,
    bottom: boolean,
    poc: number | null,
  ): ISliceInfo => ({
    frameNum,
    field: true,
    bottom,
    poc,
  });
  it("haute + basse de la même image", () => {
    expect(isFieldPair(f(7, false, 10), f(7, true, 11), track)).toBe(true);
    expect(isFieldPair(f(7, true, 11), f(7, false, 10), track)).toBe(true);
    expect(isFieldPair(f(7, false, 255), f(7, true, 0), track)).toBe(true);
  });
  it("pas deux trames de même parité, ni de deux images", () => {
    expect(isFieldPair(f(7, false, 10), f(7, false, 11), track)).toBe(false);
    expect(isFieldPair(f(7, false, 10), f(8, true, 11), track)).toBe(false);
  });
  it("deux images B voisines partagent leur frame_num, pas leur compteur d'ordre", () => {
    expect(isFieldPair(f(7, true, 11), f(7, false, 14), track)).toBe(false);
  });
  it("une image codée entière (PAFF adaptatif) reste seule", () => {
    const frame: ISliceInfo = {
      frameNum: 7,
      field: false,
      bottom: false,
      poc: 10,
    };
    expect(isFieldPair(frame, f(7, true, 11), track)).toBe(false);
    expect(isFieldPair(null, f(7, true, 11), track)).toBe(false);
  });
});

describe("instants d'affichage recalés sur le compteur d'ordre", () => {
  const track = { pocType: 0, pocBits: 8 } as IPaffTrack;
  const info = (poc: number): ISliceInfo => ({
    frameNum: 0,
    field: true,
    bottom: poc % 2 === 1,
    poc,
  });
  it("un instant faux parmi des justes est remis sur la droite", () => {
    const pocs = [214, 215, 222, 223, 218, 219, 216, 217];
    const right = pocs.map((p) => 1000 + (p - 214) * 1800);
    const wrong = [...right];
    wrong[0] = 7200;
    expect(
      fieldPresentationTimes(
        wrong,
        pocs.map(info),
        pocs.map(() => 1800),
        track,
      ),
    ).toEqual(right);
  });
  it("le compteur qui repasse par zéro ne casse pas la droite", () => {
    const pocs = [252, 253, 254, 255, 0, 1, 2, 3];
    const right = pocs.map((_, i) => 500 + i * 1800);
    expect(
      fieldPresentationTimes(
        right,
        pocs.map(info),
        pocs.map(() => 1800),
        track,
      ),
    ).toEqual(right);
  });
  it("autre convention de compteur : les instants d'origine sont gardés", () => {
    const pocs = [0, 2, 4, 6, 8, 10, 12, 14];
    const times = pocs.map((_, i) => i * 1800);
    expect(
      fieldPresentationTimes(
        times,
        pocs.map(info),
        pocs.map(() => 1800),
        track,
      ),
    ).toEqual(times);
  });
});

describe("réassemblage d'un segment PAFF (codage par trames, octets réels)", () => {
  const merged0 = paffMerge(fieldInit, field0) as Uint8Array;
  const merged1 = paffMerge(fieldInit, field1) as Uint8Array;

  it("48 trames deviennent 24 images de 40 ms", () => {
    expect(merged0).not.toBeNull();
    const before = run(field0, 0).samples;
    const after = run(merged0, 0).samples;
    expect(after).toHaveLength(24);
    expect(after.slice(1).every((s) => s.duration === 3600)).toBe(true);
    expect(after.reduce((n, s) => n + s.duration, 0)).toBe(
      before.reduce((n, s) => n + s.duration, 0),
    );
    expect(after.map((s) => s.size)).toEqual(
      after.map(
        (_, i) => (before[2 * i]?.size ?? 0) + (before[2 * i + 1]?.size ?? 0),
      ),
    );
  });

  it("les octets du mdat ne changent pas, et chaque image y est retrouvée", () => {
    const before = run(field0, 0);
    const after = run(merged0, 0);
    const first = before.samples[0];
    const last = before.samples.at(-1);
    const head = after.samples[0];
    if (first === undefined || last === undefined || head === undefined)
      throw new Error("fixture vide");
    const video = field0.subarray(first.at, last.at + last.size);
    expect([...merged0.subarray(head.at, head.at + video.length)]).toEqual([
      ...video,
    ]);
    // La piste audio aussi retrouve ses données, à sa nouvelle adresse.
    const audioBefore = run(field0, 1).samples;
    const audioAfter = run(merged0, 1).samples;
    expect(audioAfter.map((s) => s.size)).toEqual(
      audioBefore.map((s) => s.size),
    );
    const a = audioBefore[0];
    const b = audioAfter[0];
    if (a === undefined || b === undefined)
      throw new Error("piste audio absente");
    expect([...merged0.subarray(b.at, b.at + 64)]).toEqual([
      ...field0.subarray(a.at, a.at + 64),
    ]);
    expect(merged0.length).toBe(
      field0.length - (field0.length - merged0.length),
    );
  });

  it("les boîtes restent cohérentes : moof rétréci, mdat juste derrière, fin de fichier atteinte", () => {
    const moof = find(merged0, 0, merged0.length, "moof");
    const mdat = find(merged0, 0, merged0.length, "mdat");
    expect(mdat.start).toBe(moof.end);
    expect(mdat.end).toBe(merged0.length);
    const old = find(field0, 0, field0.length, "moof");
    expect(old.end - old.start - (moof.end - moof.start)).toBe(
      field0.length - merged0.length,
    );
  });

  it("instants d'affichage : tous distincts, à 40 ms d'écart une fois triés", () => {
    for (const segment of [merged0, merged1]) {
      let clock = 0;
      const shown = run(segment, 0)
        .samples.map((s) => {
          const t = clock + s.offset;
          clock += s.duration;
          return t;
        })
        .toSorted((x, y) => x - y);
      const gaps = shown.slice(1).map((t, i) => t - (shown[i] ?? 0));
      expect(gaps.every((g) => g === 3600)).toBe(true);
    }
  });

  it("l'image I de tête retrouve sa place (ffmpeg l'annonçait 0,49 s trop tôt)", () => {
    const origin = run(field0, 0).samples;
    const head = run(merged0, 0).samples[0];
    // Sa 2e trame, bien datée : 20 ms après la 1re.
    const second = (origin[0]?.duration ?? 0) + (origin[1]?.offset ?? 0);
    expect(origin[0]?.offset).toBe(7200);
    expect(head?.offset).toBe(second - 1800);
  });

  it("déjà réassemblé : plus rien à fusionner", () => {
    expect(paffMerge(fieldInit, merged0)).toBeNull();
  });
});

describe("flux sans trames codées à part : intacts", () => {
  it("images entières : null", () => {
    expect(readPaffTrack(frameInit)).not.toBeNull();
    expect(paffMerge(frameInit, frameSeg)).toBeNull();
  });
  it("segment tronqué ou étranger : null, jamais d'exception", () => {
    const track = readPaffTrack(fieldInit) as IPaffTrack;
    expect(mergePaffSegment(track, field0.subarray(0, 700))).toBeNull();
    expect(mergePaffSegment(track, new Uint8Array(0))).toBeNull();
    expect(mergePaffSegment(track, fieldInit)).toBeNull();
  });
});
