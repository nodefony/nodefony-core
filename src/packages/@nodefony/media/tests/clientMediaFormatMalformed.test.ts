/**
 * `media/format` face à des octets MALFORMÉS — ce qu'un serveur lit depuis
 * l'extérieur. La règle, pour chaque fonction : ne jamais lever d'exception
 * inattendue, ne jamais boucler, rendre `null` ou l'erreur documentée
 * (`RangeError` pour les lecteurs d'en-têtes H.264).
 *
 * Les octets sont fabriqués par `fixtures/bitstream.ts`, champ par champ et
 * sans rien emprunter au module : les valeurs attendues viennent de ce que le
 * test a écrit, pas de ce que le module relit.
 *
 * Les paragraphes cités : ISO/IEC 14496-10 (H.264) pour les en-têtes,
 * ISO/IEC 13818-1 pour les paquets TS, ISO/IEC 14496-12 pour les boîtes,
 * RFC 8216 pour les manifestes.
 */
import { describe, expect, it } from "vitest";
import {
  NalBitReader,
  isCleanEntry,
  patchedBytes,
  planEntry,
  readPps,
  readSliceMarking,
  readSps,
  splitNals,
} from "../src/format/h264";
import type {
  IEntryPlan,
  INal,
  IPps,
  ISliceMarking,
  ISps,
} from "../src/format/h264";
import {
  NULL_PID,
  alignAdts,
  elementaryStream,
  entrySegment,
  mapElementaryStream,
  mapNalHeads,
  nullPacket,
  pidOf,
  prepareEntry,
  psiOf,
  stripM2ts,
  videoPidOf,
} from "../src/format/mpegts";
import {
  countSegments,
  entryKeys,
  masterPlaylist,
  nextSequence,
  planSegments,
  vodPlaylist,
} from "../src/format/hls";
import {
  fieldPresentationTimes,
  isFieldPair,
  mergePaffSegment,
  paffMerge,
  readPaffTrack,
  readSliceInfo,
} from "../src/format/paff";
import type { IPaffTrack } from "../src/format/paff";
import { parseAudioRenditions } from "../src/model/hlsRenditions";
import {
  BitWriter,
  HIGH,
  SLICE_B,
  SLICE_I,
  SLICE_P,
  SLICE_SI,
  SLICE_SP,
  annexB,
  bitsOf,
  box,
  concat,
  initSegment,
  packetize,
  pesHeader,
  ppsNal,
  rewritten,
  sample,
  sliceBits,
  sliceNal,
  spsNal,
  tsPacket,
  u32,
} from "./fixtures/bitstream";
import type { IPpsSpec, ISliceSpec, ISpsSpec } from "./fixtures/bitstream";

/** La valeur, ou l'échec du test si elle manque. */
function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw new Error("valeur attendue, absente");
  return value;
}

const asNal = (data: Uint8Array): INal => ({
  type: (data.at(0) ?? 0) & 0x1f,
  data,
});

/** SPS, PPS, puis les tranches : un groupe d'images. */
const group = (
  sps: ISpsSpec,
  pps: IPpsSpec,
  slices: readonly ISliceSpec[],
): INal[] =>
  [spsNal(sps), ppsNal(pps), ...slices.map((s) => sliceNal(sps, pps, s))].map(
    asNal,
  );

/** Applique les réécritures d'un plan sur une copie des NAL (images retirées : type 30, ignoré). */
function repaired(nals: readonly INal[], plan: IEntryPlan): INal[] {
  const fixed = nals.map((n) => ({ ...n, data: Uint8Array.from(n.data) }));
  for (const patch of plan.patches) {
    const target = must(fixed.at(nals.findIndex((n) => n.data === patch.nal)));
    target.data = rewritten(patch.nal, must(patchedBytes(patch)));
  }
  for (const drop of plan.drops) {
    const target = must(fixed.at(nals.findIndex((n) => n.data === drop)));
    target.data[0] = 0x1e;
    target.type = 30;
  }
  return fixed;
}

describe("H.264 — lecteur de bits", () => {
  it("saute l'octet de prévention d'émulation (00 00 03), et lui seul", () => {
    const r = new NalBitReader(Uint8Array.of(0, 0, 3, 1, 3, 0xff), 0, 6);
    expect(r.bits(16)).toBe(0);
    // Le `03` est sauté : le prochain octet lu est `01`.
    expect(r.positionBits).toBe(24);
    expect(r.bits(8)).toBe(1);
    // Ce `03`-ci ne suit pas deux zéros : c'est une donnée.
    expect(r.bits(8)).toBe(3);
    expect(r.bits(8)).toBe(0xff);
  });

  it("au-delà de la fin : RangeError, à chaque appel", () => {
    const r = new NalBitReader(Uint8Array.of(0xa0, 0xff), 0, 1);
    expect(r.bits(8)).toBe(0xa0);
    expect(() => r.bit()).toThrow(RangeError);
    expect(() => r.bits(3)).toThrow(RangeError);
    expect(() => r.ue()).toThrow(RangeError);
    expect(() => new NalBitReader(new Uint8Array(0), 0, 0).bit()).toThrow(
      RangeError,
    );
  });

  it("borne de fin au-delà du tampon : des zéros, puis RangeError à la borne", () => {
    const r = new NalBitReader(Uint8Array.of(0xff), 0, 2);
    expect(r.bits(8)).toBe(0xff);
    expect(r.bits(8)).toBe(0);
    expect(() => r.bit()).toThrow(RangeError);
  });

  it("ue(v) : un préfixe de plus de 31 zéros déborde — RangeError, pas une valeur fausse", () => {
    // 32 zéros puis des uns : aucun code ue(v) de la norme n'est si long.
    const long = Uint8Array.of(0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 0xff);
    expect(() => new NalBitReader(long, 0, long.length).ue()).toThrow(
      /ue\(v\)/,
    );
    // 31 zéros : le plus long code admis, 2³¹ − 1 + suffixe.
    const max = new BitWriter().u(31, 0).u(1, 1).u(31, 5).u(1, 0).bits();
    const bytes = new Uint8Array(8);
    max.forEach((bit, i) => {
      bytes[i >> 3] = (bytes[i >> 3] ?? 0) | (bit << (7 - (i & 7)));
    });
    // Tampon sans `00 00 03` : rien n'est sauté.
    expect(new NalBitReader(bytes, 0, 8).ue()).toBe(2 ** 31 - 1 + 5);
  });

  it("se(v) : 0, 1, −1, 2, −2 (tableau 9-3)", () => {
    const w = new BitWriter();
    for (const k of [0, 1, 2, 3, 4]) w.ue(k);
    const nal = w.nal(0x61);
    const r = new NalBitReader(nal, 1, nal.length);
    expect([r.se(), r.se(), r.se(), r.se(), r.se()]).toEqual([
      -0, 1, -1, 2, -2,
    ]);
  });
});

describe("H.264 — SPS et PPS", () => {
  const cases: [string, ISpsSpec, ISps][] = [
    [
      "profil de base, progressif, compteur d'ordre de type 2",
      { id: 3, frameNumBits: 9, maxRef: 1 },
      {
        id: 3,
        chromaArrayType: 1,
        separateColourPlane: false,
        frameNumBits: 9,
        pocType: 2,
        pocBits: 0,
        deltaPocAlwaysZero: false,
        maxRefFrames: 1,
        gapsAllowed: false,
        frameMbsOnly: true,
      },
    ],
    [
      "profil haut 4:2:0, entrelacé, matrices de quantification",
      {
        profile: HIGH,
        scaling: true,
        pocType: 0,
        pocBits: 7,
        maxRef: 4,
        frameMbsOnly: false,
      },
      {
        id: 0,
        chromaArrayType: 1,
        separateColourPlane: false,
        frameNumBits: 4,
        pocType: 0,
        pocBits: 7,
        deltaPocAlwaysZero: false,
        maxRefFrames: 4,
        gapsAllowed: false,
        frameMbsOnly: false,
      },
    ],
    [
      "profil haut 4:4:4 à plans séparés (12 matrices) : ChromaArrayType 0",
      { profile: HIGH, chroma: 3, separate: true, scaling: true, maxRef: 16 },
      {
        id: 0,
        chromaArrayType: 0,
        separateColourPlane: true,
        frameNumBits: 4,
        pocType: 2,
        pocBits: 0,
        deltaPocAlwaysZero: false,
        maxRefFrames: 16,
        gapsAllowed: false,
        frameMbsOnly: true,
      },
    ],
    [
      "profil haut 4:4:4 sans plans séparés, monochrome exclu : ChromaArrayType 3",
      { profile: HIGH, chroma: 3, frameNumBits: 16 },
      {
        id: 0,
        chromaArrayType: 3,
        separateColourPlane: false,
        frameNumBits: 16,
        pocType: 2,
        pocBits: 0,
        deltaPocAlwaysZero: false,
        maxRefFrames: 2,
        gapsAllowed: false,
        frameMbsOnly: true,
      },
    ],
    [
      "compteur d'ordre de type 1, cycle de 3 décalages",
      { pocType: 1, deltaZero: true, cycle: [2, -2, 7], id: 31 },
      {
        id: 31,
        chromaArrayType: 1,
        separateColourPlane: false,
        frameNumBits: 4,
        pocType: 1,
        pocBits: 0,
        deltaPocAlwaysZero: true,
        maxRefFrames: 2,
        gapsAllowed: false,
        frameMbsOnly: true,
      },
    ],
  ];
  it.each(cases)("SPS relu champ par champ : %s", (_label, spec, expected) => {
    expect(readSps(spsNal(spec))).toEqual(expected);
  });

  it("SPS tronqué, à chaque longueur : RangeError et rien d'autre", () => {
    for (const [, spec] of cases) {
      const nal = spsNal(spec);
      // Le bourrage final (6 bits) n'est pas lu : la dernière coupe peut passer.
      for (let n = 0; n < nal.length - 1; n++)
        expect(() => readSps(nal.subarray(0, n))).toThrow(RangeError);
    }
  });

  // DÉFAUT corrigé : un SPS hors des bornes de la norme était rendu tel quel.
  // `max_num_ref_frames` et `frame_num` servent ensuite de bornes de boucle
  // (`playEntry` comble le « trou » de frame_num par `max_num_ref_frames − 1`
  // images) : 2³¹ images de référence annoncées par 8 octets venus de
  // l'extérieur, et le serveur boucle des minutes puis meurt de mémoire.
  // Bornes de §7.4.2.1.1 : log2_max_frame_num_minus4 et
  // log2_max_pic_order_cnt_lsb_minus4 de 0 à 12, pic_order_cnt_type de 0 à 2,
  // num_ref_frames_in_pic_order_cnt_cycle de 0 à 255, max_num_ref_frames de 0
  // à MaxDpbFrames (16 au plus, annexe A).
  it.each<[string, ISpsSpec]>([
    ["frame_num sur 17 bits", { frameNumBits: 17 }],
    ["frame_num sur 40 bits", { frameNumBits: 40 }],
    ["compteur d'ordre sur 17 bits", { pocType: 0, pocBits: 17 }],
    ["compteur d'ordre de type 3", { pocType: 3 }],
    ["17 images de référence", { maxRef: 17 }],
    ["2³¹ images de référence", { maxRef: 2 ** 31 }],
    [
      "cycle de 256 décalages",
      { pocType: 1, cycle: Array.from({ length: 256 }, () => 0) },
    ],
  ])("SPS hors des bornes de la norme (%s) : RangeError", (_label, spec) => {
    expect(() => readSps(spsNal(spec))).toThrow(RangeError);
  });

  it("SPS aux bornes de la norme : accepté", () => {
    const sps = readSps(
      spsNal({ frameNumBits: 16, pocType: 0, pocBits: 16, maxRef: 16 }),
    );
    expect([sps.frameNumBits, sps.pocBits, sps.maxRefFrames]).toEqual([
      16, 16, 16,
    ]);
    const cycle = Array.from({ length: 255 }, () => 1);
    expect(readSps(spsNal({ pocType: 1, cycle })).pocType).toBe(1);
  });

  it("PPS relu champ par champ", () => {
    const expected: IPps = {
      id: 5,
      spsId: 2,
      bottomFieldPocPresent: true,
      refIdxL0: 3,
      refIdxL1: 2,
      weightedPred: true,
      weightedBipred: 2,
      redundantPicCnt: true,
      cabac: true,
      deblocking: true,
    };
    expect(
      readPps(
        ppsNal({
          id: 5,
          spsId: 2,
          bottomFieldPoc: true,
          l0: 3,
          l1: 2,
          weightedPred: true,
          weightedBipred: 2,
          redundant: true,
        }),
      ),
    ).toEqual(expected);
    expect(readPps(ppsNal())).toEqual({
      id: 0,
      spsId: 0,
      bottomFieldPocPresent: false,
      refIdxL0: 1,
      refIdxL1: 1,
      weightedPred: false,
      weightedBipred: 0,
      redundantPicCnt: false,
      cabac: true,
      deblocking: true,
    });
  });

  it("PPS tronqué ou à groupes de tranches (FMO) : RangeError", () => {
    const nal = ppsNal({ id: 5, l0: 3 });
    for (let n = 0; n < nal.length - 1; n++)
      expect(() => readPps(nal.subarray(0, n))).toThrow(RangeError);
    expect(() => readPps(ppsNal({ groups: 1 }))).toThrow(/FMO/);
  });
});

describe("H.264 — en-tête de tranche", () => {
  const read = (sps: ISpsSpec, pps: IPpsSpec, spec: ISliceSpec) => {
    const s = readSps(spsNal(sps));
    const p = readPps(ppsNal(pps));
    const built = sliceBits(sps, pps, spec);
    return {
      built,
      marking: readSliceMarking(
        built.nal,
        new Map([[p.id, p]]),
        new Map([[s.id, s]]),
      ),
    };
  };

  it("PPS ou SPS pas encore vus : null", () => {
    const nal = sliceNal({}, {}, { type: SLICE_I, frameNum: 1 });
    const p = readPps(ppsNal());
    expect(readSliceMarking(nal, new Map(), new Map())).toBeNull();
    expect(readSliceMarking(nal, new Map([[0, p]]), new Map())).toBeNull();
  });

  it("tranche P la plus simple : valeurs du PPS, fenêtre glissante", () => {
    const { marking } = read(
      { frameNumBits: 6 },
      { l0: 2, l1: 3 },
      { type: SLICE_P, frameNum: 37, firstMb: 12 },
    );
    expect(marking).toEqual({
      sliceType: SLICE_P,
      firstMb: 12,
      frameNum: 37,
      field: false,
      l0: 2,
      l1: 3,
      mmco: [],
    });
  });

  it("slice_type se lit modulo 5 (tableau 7-6 : 5 à 9 = « toutes les tranches de l'image »)", () => {
    const { marking } = read({}, {}, { type: SLICE_I + 5, frameNum: 2 });
    expect(marking?.sliceType).toBe(SLICE_I);
  });

  it("tranche B d'une trame : tous les champs facultatifs traversés, MMCO retrouvées à leur place", () => {
    const sps: ISpsSpec = {
      profile: HIGH,
      chroma: 3,
      separate: true,
      frameNumBits: 5,
      pocType: 0,
      pocBits: 6,
      frameMbsOnly: false,
    };
    const pps: IPpsSpec = {
      bottomFieldPoc: true,
      redundant: true,
      weightedBipred: 1,
      l0: 2,
      l1: 2,
    };
    const mmco = [[1, 4], [2, 9], [3, 6, 2], [4, 3], [6, 1], [5]];
    const { built, marking } = read(sps, pps, {
      type: SLICE_B,
      frameNum: 21,
      field: "bottom",
      poc: 45,
      override: [3, 2],
      mods: [
        [0, 2],
        [2, 5],
      ],
      mmco,
    });
    expect(marking).toMatchObject({
      sliceType: SLICE_B,
      frameNum: 21,
      field: true,
      l0: 3,
      l1: 2,
    });
    expect(marking?.mmco.map((o) => [o.op, o.value])).toEqual([
      [1, 4],
      [2, 9],
      [3, 6],
      [4, 3],
      [6, 1],
      [5, 0],
    ]);
    // La place des opérations : celle où le test les a écrites (ce NAL n'a
    // aucun octet d'échappement avant elles — vérifié ci-dessous).
    expect(built.nal.includes(3)).toBe(false);
    expect(marking?.mmco.at(0)?.from).toBe(built.mmcoFrom);
    expect(marking?.mmco.at(-1)?.to).toBe(built.mmcoTo);
    // Chaque opération : exactement les bits de son code.
    const w = new BitWriter().ue(3).ue(6).ue(2);
    const third = must(marking?.mmco.at(2));
    expect(bitsOf(built.nal, third.from, third.to)).toEqual(w.bits());
  });

  it("image entière d'un flux entrelacé : delta de compteur d'ordre de la trame basse traversé", () => {
    const sps: ISpsSpec = { pocType: 0, pocBits: 8, frameMbsOnly: false };
    const pps: IPpsSpec = { bottomFieldPoc: true, weightedPred: true, l0: 3 };
    const { marking } = read(sps, pps, {
      type: SLICE_SP,
      frameNum: 9,
      poc: 200,
      mmco: [[1, 0]],
    });
    expect(marking).toMatchObject({
      sliceType: SLICE_SP,
      frameNum: 9,
      field: false,
      l0: 3,
    });
    expect(marking?.mmco.map((o) => [o.op, o.value])).toEqual([[1, 0]]);
  });

  it("compteur d'ordre de type 1 : deltas présents, sauf delta_pic_order_always_zero", () => {
    for (const deltaZero of [false, true]) {
      for (const field of [undefined, "top"] as const) {
        const sps: ISpsSpec = { pocType: 1, deltaZero, frameMbsOnly: false };
        const { marking } = read(
          sps,
          { bottomFieldPoc: true },
          { type: SLICE_P, frameNum: 6, field, mmco: [[4, 2]] },
        );
        expect(marking?.frameNum).toBe(6);
        expect(marking?.field).toBe(field !== undefined);
        expect(marking?.mmco.map((o) => [o.op, o.value])).toEqual([[4, 2]]);
      }
    }
  });

  it("tranche IDR, tranche SI, image qui n'est pas une référence : pas de MMCO", () => {
    const idr = read({}, {}, { type: SLICE_I, frameNum: 0, idr: true });
    expect(idr.marking).toMatchObject({ sliceType: SLICE_I, mmco: [] });
    const si = read({}, {}, { type: SLICE_SI, frameNum: 3 });
    expect(si.marking).toMatchObject({ sliceType: SLICE_SI, frameNum: 3 });
    const b = read(
      {},
      {},
      { type: SLICE_B, frameNum: 3, refIdc: 0, mmco: [[1, 0]] },
    );
    expect(b.marking?.mmco).toEqual([]);
  });

  it("tranche tronquée, à chaque longueur : RangeError et rien d'autre", () => {
    const sps: ISpsSpec = { pocType: 0, pocBits: 6, frameMbsOnly: false };
    const pps: IPpsSpec = { weightedPred: true, l0: 2 };
    const s = readSps(spsNal(sps));
    const p = readPps(ppsNal(pps));
    const { nal, mmcoTo } = sliceBits(sps, pps, {
      type: SLICE_P,
      frameNum: 3,
      mods: [[1, 1]],
      mmco: [
        [1, 2],
        [3, 1, 0],
      ],
    });
    // Jusqu'à la fin des MMCO (et de leur code d'arrêt), chaque coupe déborde.
    for (let n = 0; n < mmcoTo >> 3; n++)
      expect(() =>
        readSliceMarking(
          nal.subarray(0, n),
          new Map([[0, p]]),
          new Map([[0, s]]),
        ),
      ).toThrow(RangeError);
  });

  it("opérations hors norme : RangeError (MMCO > 6, modification de liste > 5, MMCO sans fin)", () => {
    const sets = () => {
      const s = readSps(spsNal());
      const p = readPps(ppsNal());
      return [new Map([[0, p]]), new Map([[0, s]])] as const;
    };
    const [pps, sps] = sets();
    const mmco7 = sliceNal({}, {}, { type: SLICE_P, frameNum: 1, mmco: [[7]] });
    expect(() => readSliceMarking(mmco7, pps, sps)).toThrow(/MMCO invalide/);
    const mod6 = sliceNal(
      {},
      {},
      { type: SLICE_P, frameNum: 1, mods: [[6, 0]] },
    );
    expect(() => readSliceMarking(mod6, pps, sps)).toThrow(/modification/);
    const endless = sliceNal(
      {},
      {},
      {
        type: SLICE_P,
        frameNum: 1,
        mmco: Array.from({ length: 65 }, () => [5]),
      },
    );
    expect(() => readSliceMarking(endless, pps, sps)).toThrow(/sans fin/);
    // 64 opérations : la dernière longueur admise.
    const many = sliceNal(
      {},
      {},
      {
        type: SLICE_P,
        frameNum: 1,
        mmco: Array.from({ length: 64 }, () => [5]),
      },
    );
    expect(readSliceMarking(many, pps, sps)?.mmco.length).toBe(64);
  });
});

describe("H.264 — découpe en NAL (annexe B)", () => {
  it("aucun code de début, ou flux trop court : aucun NAL", () => {
    expect(splitNals(new Uint8Array(0))).toEqual([]);
    expect(splitNals(Uint8Array.of(0, 0))).toEqual([]);
    expect(splitNals(Uint8Array.of(1, 2, 3, 4, 5))).toEqual([]);
  });

  it("codes de début sur 3 et 4 octets, zéros de queue, NAL vide, code en toute fin", () => {
    const stream = concat([
      Uint8Array.of(0, 0, 0, 1, 0x67, 0xaa),
      Uint8Array.of(0, 0, 1, 0x68, 0xbb, 0, 0),
      Uint8Array.of(0, 0, 1),
      Uint8Array.of(0, 0, 1, 0x65),
      Uint8Array.of(0, 0, 1),
    ]);
    const nals = splitNals(stream);
    expect(nals.map((n) => [n.type, [...n.data]])).toEqual([
      [7, [0x67, 0xaa]],
      [8, [0x68, 0xbb]],
      [0, []],
      [5, [0x65]],
      [0, []],
    ]);
    // Des vues sur le flux, pas des copies.
    expect(nals.at(0)?.data.buffer).toBe(stream.buffer);
  });
});

describe("H.264 — réécriture de bits", () => {
  it("ne rend que les octets qui changent", () => {
    const nal = Uint8Array.of(0x61, 0xf0, 0x0f, 0xaa);
    expect(
      patchedBytes({ nal, from: 12, bits: [1, 1, 1, 1, 1, 1, 1, 1] }),
    ).toEqual([
      [1, 0xff],
      [2, 0xff],
    ]);
    // Mêmes bits qu'en place : rien à écrire.
    expect(patchedBytes({ nal, from: 8, bits: [1, 1, 1, 1] })).toEqual([]);
  });

  it("refuse de toucher un octet d'échappement", () => {
    const nal = Uint8Array.of(0x61, 0, 0, 3, 0x80);
    expect(patchedBytes({ nal, from: 24, bits: [0, 0, 0, 0] })).toBeNull();
  });

  it("refuse de faire naître un besoin d'échappement (00 00 0x)", () => {
    // 0x80 → 0x00 ferait `00 00 00`.
    const a = Uint8Array.of(0x61, 0, 0, 0x80, 0xff);
    expect(patchedBytes({ nal: a, from: 24, bits: [0] })).toBeNull();
    // Deux octets plus loin que la réécriture : `ff 00 | 00 02` naîtrait.
    const b = Uint8Array.of(0x61, 0xff, 0x10, 0, 2);
    expect(patchedBytes({ nal: b, from: 19, bits: [0] })).toBeNull();
    // Deux octets AVANT la réécriture.
    const c = Uint8Array.of(0x61, 0, 0, 0x07);
    expect(patchedBytes({ nal: c, from: 29, bits: [0] })).toBeNull();
    // Témoin : la même réécriture ailleurs passe.
    expect(patchedBytes({ nal: c, from: 31, bits: [0] })).toEqual([[3, 6]]);
  });
});

describe("mapNalHeads — le début de chaque NAL, sans extraire le flux", () => {
  it("les mêmes NAL, aux mêmes places du TS, que le flux entier découpé", () => {
    // Suite pseudo-aléatoire fixe, riche en `00` et `01` : des codes de début
    // partout, à cheval sur les paquets, collés, et de faux codes.
    let seed = 7;
    const next = (n: number): number =>
      (seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) % n;
    for (let round = 0; round < 300; round++) {
      const dense = 2 + next(40);
      const packets: Uint8Array[] = [];
      for (let k = 0; k < 12; k++) {
        const body = Array.from({ length: 200 }, () => {
          const r = next(dense);
          if (r === 0) return 0;
          return r === 1 ? next(2) : [0, 1, 3, 0x65, 0x67, 0x41, 0xff][next(7)];
        }).map((b) => b ?? 0);
        const start = k === 0 || next(5) === 0;
        const af: { adaptation?: number[] } =
          next(3) === 0 ? { adaptation: [0, ...body.slice(0, next(60))] } : {};
        const room =
          184 - (af.adaptation === undefined ? 0 : 1 + af.adaptation.length);
        const payload = [...(start ? pesHeader(0xe0) : []), ...body];
        packets.push(
          tsPacket(next(6) === 0 ? 0x44 : 0xdc, payload.slice(0, room), {
            start,
            ...af,
          }),
        );
      }
      const ts = concat(packets);
      const full = mapElementaryStream(ts, 0xdc, ts.length);
      const heads = mapNalHeads(ts, 0xdc);
      // 480 octets sur 512 : des zéros en fin de coupe se perdent au découpage.
      const place = (m: typeof full, planned: boolean) =>
        splitNals(m.es)
          .filter((n) => [1, 5, 7, 8].includes(n.type) === planned)
          // Un NAL de type 0 réduit à son octet nul se perd au découpage.
          .filter((n) => (n.data.at(0) ?? 0) !== 0)
          .map((n) => {
            const at = n.data.byteOffset - m.es.byteOffset;
            const kept = planned
              ? n.data.subarray(0, 480)
              : n.data.subarray(0, 1);
            const last = m.tsOffset(at + kept.length - 1);
            return { at: m.tsOffset(at), last, kept };
          });
      expect(place(heads, true)).toEqual(place(full, true));
      expect(place(heads, false)).toEqual(place(full, false));
    }
  });
});

describe("H.264 — point d'entrée, groupes fabriqués", () => {
  const sps: ISpsSpec = { maxRef: 2, frameNumBits: 4 };
  const wide: ISpsSpec = { maxRef: 4, frameNumBits: 4 };
  const I = (frameNum: number): ISliceSpec => ({ type: SLICE_I, frameNum });
  const P = (frameNum: number, more: Partial<ISliceSpec> = {}): ISliceSpec => ({
    type: SLICE_P,
    frameNum,
    ...more,
  });

  it("I, P, I : propre ; sans l'image clé suivante : indécis", () => {
    const nals = group(sps, {}, [I(3), P(4), P(5), I(6)]);
    expect(isCleanEntry(nals)).toBe(true);
    const open = group(wide, {}, [I(3), P(4), P(5), I(6)]);
    expect(isCleanEntry(open)).toBe(true);
    expect(isCleanEntry(open.slice(0, -1))).toBeNull();
    expect(planEntry(nals)).toMatchObject({
      verdict: true,
      patches: [],
      drops: [],
    });
  });

  it("rien à lire : indécis ; tranches avant l'image I, NAL étrangers, PPS inconnu : ignorés", () => {
    expect(isCleanEntry([])).toBeNull();
    const pps7 = sliceNal(sps, {}, { ...P(4), ppsId: 7, override: [9, 9] });
    const nals = [
      asNal(sliceNal(sps, {}, P(1))), // avant le SPS : illisible, ignorée
      ...group(sps, {}, [P(2, { override: [9, 9] }), I(3)]),
      asNal(Uint8Array.of(0x09, 0xf0)), // délimiteur d'unité d'accès
      asNal(Uint8Array.of(0x06, 5, 1, 0x80)), // SEI
      asNal(pps7), // PPS 7 jamais vu
      asNal(sliceNal(sps, {}, P(4))),
      asNal(sliceNal(sps, {}, I(5))),
    ];
    expect(isCleanEntry(nals)).toBe(true);
  });

  it("des images de référence perdues après l'image clé (trou de `frame_num`) : on n'y entre pas", () => {
    // Le cas mesuré le 2026-12-30 : la première clé d'un direct qui démarre
    // porte 6, la P suivante 12 ; la réparer quand même donnait un refus de
    // Chrome à chaque essai.
    const lost = group(wide, {}, [
      I(6),
      P(12),
      {
        type: SLICE_B,
        frameNum: 13,
        refIdc: 2,
        mmco: [
          [1, 3],
          [1, 2],
        ],
      },
      P(14),
      P(15),
    ]);
    expect(planEntry(lost)).toMatchObject({ verdict: false, patches: [] });
    // Le tour du compteur n'est pas un trou (4 bits : 15 puis 0).
    const turn = group(wide, {}, [I(14), P(15), P(0), P(1), P(2)]);
    expect(planEntry(turn).verdict).toBe(true);
    // Ni une image B qui n'est pas de référence, ni celle qui la suit.
    const b: ISliceSpec = { type: SLICE_B, frameNum: 8, refIdc: 0 };
    const spared = group(wide, {}, [I(6), P(7), b, b, P(8), P(9)]);
    expect(planEntry(spared).verdict).toBe(true);
    // Un SPS qui annonce des trous : le décodeur les comble, on entre.
    const told = group({ ...wide, gaps: true }, {}, [I(6), P(12), P(13)]);
    expect(planEntry(told).verdict).toBe(true);
  });

  it("tranche lisible dont le SPS manque : ignorée (le PPS en nomme un autre)", () => {
    // PPS 0 → SPS 0 (présent). PPS 1 → SPS 9 (absent) : ses tranches passent.
    const nals = [
      ...group(sps, {}, [I(3)]),
      asNal(ppsNal({ id: 1, spsId: 9 })),
      asNal(sliceNal(sps, { id: 1 }, P(4, { override: [9, 9] }))),
      asNal(sliceNal(sps, {}, I(4))),
    ];
    expect(isCleanEntry(nals)).toBe(true);
  });

  it("liste de références plus longue que les images présentes : refusée (P, puis B)", () => {
    // À l'entrée sur frame_num 3 avec 2 images de référence : {2, 3}.
    const p = group(sps, {}, [I(3), P(4, { override: [3, 1] }), I(5)]);
    expect(isCleanEntry(p)).toBe(false);
    const b = (l1: number): INal[] =>
      group(sps, {}, [
        I(3),
        { type: SLICE_B, frameNum: 4, refIdc: 0, override: [2, l1] },
        // Après une image qui n'est pas de référence, le même (§7.4.3).
        I(4),
      ]);
    expect(isCleanEntry(b(3))).toBe(false);
    // Témoin : deux références de chaque côté tiennent.
    expect(isCleanEntry(b(2))).toBe(true);
  });

  it("B de tête d'un GOP ouvert (non référence), liste trop longue : retirée, le groupe devient lisible", () => {
    // Le cas mesuré sur un direct HD (2026-12-20) : à l'entrée sur frame_num
    // 3, deux images présentes {2, 3} ; la B de tête en vise 3.
    const lead: ISliceSpec = {
      type: SLICE_B,
      frameNum: 4,
      refIdc: 0,
      override: [3, 1],
    };
    const nals = group(sps, {}, [I(3), lead, P(4), I(5)]);
    expect(isCleanEntry(nals)).toBe(false);
    const plan = planEntry(nals);
    expect(plan.verdict).toBe(true);
    expect(plan.patches).toEqual([]);
    expect(plan.drops).toEqual([must(nals.at(3)).data]);
    expect(isCleanEntry(repaired(nals, plan))).toBe(true);
    // Une B en deux tranches : les deux partent, et pas la P qui suit.
    const sliced = group(sps, {}, [
      I(3),
      lead,
      { ...lead, firstMb: 40 },
      P(4),
      I(5),
    ]);
    const two = planEntry(sliced);
    expect(two.verdict).toBe(true);
    expect(two.drops).toEqual([
      must(sliced.at(3)).data,
      must(sliced.at(4)).data,
    ]);
    expect(isCleanEntry(repaired(sliced, two))).toBe(true);
    // Une P à la liste trop longue ne se retire pas, ni une B de référence
    // ailleurs qu'en tête : tout le groupe s'appuie sur elles.
    for (const late of [
      [P(4, { override: [5, 1] })],
      [
        P(4),
        {
          ...lead,
          frameNum: 5,
          refIdc: 1,
          override: [5, 1] as [number, number],
        },
      ],
    ])
      expect(
        planEntry(
          group({ maxRef: 4, frameNumBits: 4 }, {}, [
            I(3),
            ...late,
            P(6),
            I(7),
          ]),
        ),
      ).toMatchObject({ verdict: false, patches: [], drops: [] });
  });

  it("image I de frame_num 0 : aucune image à combler, la 1re P n'a qu'une référence", () => {
    const one = group(sps, {}, [I(0), P(1), I(2)]);
    expect(isCleanEntry(one)).toBe(true);
    const two = group(sps, {}, [I(0), P(1, { override: [2, 1] }), I(2)]);
    expect(isCleanEntry(two)).toBe(false);
  });

  it("image qui n'est pas une référence : n'entre pas dans la mémoire du décodeur", () => {
    // 4 images de référence : {0, 1, 2, 3} à l'entrée ; la B ne compte pas.
    const four: ISpsSpec = { maxRef: 4, frameNumBits: 4 };
    const nals = group(four, {}, [
      I(3),
      { type: SLICE_B, frameNum: 4, refIdc: 0 },
      // Vise frame_num 0 (4 − 4) : présente si la fenêtre n'a pas glissé.
      P(4, { mmco: [[1, 3]] }),
      I(5),
    ]);
    expect(isCleanEntry(nals)).toBe(true);
  });

  it("MMCO 1 vers une image présente : propre ; frame_num qui repasse par zéro compris", () => {
    // curr 4, difference_of_pic_nums_minus1 0 → frame_num 3.
    expect(
      isCleanEntry(group(sps, {}, [I(3), P(4, { mmco: [[1, 0]] }), I(5)])),
    ).toBe(true);
    // Entrée sur 15 : {14, 15}. P de frame_num 0 vise −1, soit 15 modulo 16.
    const wrap = group(sps, {}, [I(15), P(0, { mmco: [[1, 0]] }), I(1)]);
    expect(isCleanEntry(wrap)).toBe(true);
    // … et −2, soit 14.
    const wrap2 = group(sps, {}, [I(15), P(0, { mmco: [[1, 1]] }), I(1)]);
    expect(isCleanEntry(wrap2)).toBe(true);
    // … mais pas −3 (13) : sortie de la fenêtre avant l'entrée.
    const out = group(sps, {}, [I(15), P(0, { mmco: [[1, 2]] }), I(1)]);
    expect(isCleanEntry(out)).toBe(false);
  });

  // Les groupes à réparer entrent sur frame_num 0 : la mémoire du décodeur
  // n'est pas pleine, et une MMCO qui ne retire rien ne la fait pas déborder.

  /** Le marquage de la 1re tranche P d'un groupe (après SPS, PPS, I). */
  const markingOf = (nals: readonly INal[], s: ISpsSpec, p: IPpsSpec = {}) =>
    must(
      readSliceMarking(
        must(nals.at(3)).data,
        new Map([[0, readPps(ppsNal(p))]]),
        new Map([[0, readSps(spsNal(s))]]),
      ),
    );
  const opsOf = (m: ISliceMarking) => m.mmco.map((o) => [o.op, o.value]);

  it("toutes les MMCO sans cible : fenêtre glissante, l'en-tête avance, les données ne bougent pas", () => {
    // curr 1, valeur 5 → frame_num −5 : d'avant l'entrée. ue(1) + ue(5) = 8 bits.
    const tail = [0xb5, 0x6d, 0x5a, 0xa5, 0x77];
    const nals = group(wide, {}, [I(0), P(1, { mmco: [[1, 5]], tail }), I(2)]);
    expect(isCleanEntry(nals)).toBe(false);
    const plan = planEntry(nals);
    expect(plan.verdict).toBe(true);
    const patch = must(plan.patches.at(0));
    expect(plan.patches).toHaveLength(1);
    // Le drapeau et l'opération de fin partent aussi : un seul bit reste.
    expect(patch.bits).toEqual([0]);
    const bytes = must(patchedBytes(patch));
    // Le NAL garde sa fin, au même endroit ; le code de début a avancé.
    expect(bytes.at(0)).toEqual([-1, 0]);
    const fixed = repaired(nals, plan);
    const p = must(fixed.at(3)).data;
    expect(p.length).toBeLessThan(patch.nal.length);
    expect(p.slice(-3)).toEqual(patch.nal.slice(-3));
    expect(isCleanEntry(fixed)).toBe(true);
    expect(opsOf(markingOf(fixed, wide))).toEqual([]);
    // Rien d'autre n'a changé.
    for (const k of [0, 1, 2, 4])
      expect(must(fixed.at(k)).data).toEqual(must(nals.at(k)).data);
  });

  it("image clé lue DEUX fois sans vider la mémoire (Chrome change de décodeur) : la réparation tient", () => {
    // Mesuré le 2026-12-30 : clé de frame_num 0, mémoire de 4. Relue après une
    // P, le décodeur comble 13, 14, 15 : pleine. Une MMCO sans retrait sur la P
    // en ferait une 5e, refusée ; la fenêtre glissante fait la place.
    const four: ISpsSpec = { maxRef: 4, frameNumBits: 4 };
    const gone = {
      mmco: [
        [1, 3],
        [1, 2],
        [1, 1],
      ],
    };
    const nals = group(four, {}, [I(0), P(1, gone), P(2), P(3), P(4), I(5)]);
    const plan = planEntry(nals);
    expect(plan.verdict).toBe(true);
    const fixed = repaired(nals, plan);
    expect(opsOf(markingOf(fixed, four))).toEqual([]);
    // Dans une mémoire déjà pleine (12 à 15), la même suite reste lisible.
    const full = group(four, {}, [I(14), P(15)]);
    expect(isCleanEntry([...full, ...fixed.slice(2)])).toBe(true);
    // Témoin : une MMCO qui ne retire rien y déborde.
    const over = group(four, {}, [I(0), P(1, { mmco: [[4, 0]] }), P(2)]);
    expect(isCleanEntry(over)).not.toBe(false);
    expect(isCleanEntry([...full, ...over.slice(2)])).toBe(false);
  });

  it("réparation : les MMCO valides sont gardées, à l'identique et dans l'ordre", () => {
    // [1 → frame_num 0, présente] [1 → absente] [1 → absente].
    const mmco = [
      [1, 0],
      [1, 9],
      [1, 11],
    ];
    const nals = group(wide, {}, [I(0), P(1, { mmco }), I(2)]);
    const plan = planEntry(nals);
    expect(plan.verdict).toBe(true);
    expect(must(plan.patches.at(0)).bits).toEqual(
      new BitWriter().ue(1).ue(0).bits(),
    );
    const fixed = repaired(nals, plan);
    expect(opsOf(markingOf(fixed, wide))).toEqual([[1, 0]]);
    expect(isCleanEntry(fixed)).toBe(true);
  });

  it("CAVLC : les données suivent l'en-tête au bit près — il ne rétrécit que d'octets entiers", () => {
    const cavlc: IPpsSpec = { cavlc: true };
    const fix = (value: number, maxRef = 4) => {
      const s: ISpsSpec = { maxRef, frameNumBits: 4 };
      const nals = group(s, cavlc, [I(0), P(1, { mmco: [[1, value]] }), I(2)]);
      const plan = planEntry(nals);
      if (plan.verdict !== true) return plan.verdict;
      const fixed = repaired(nals, plan);
      expect(isCleanEntry(fixed)).toBe(true);
      // Les 2 octets de données et le bit d'arrêt : mêmes octets, même place.
      expect(must(fixed.at(3)).data.slice(-2)).toEqual(
        must(nals.at(3)).data.slice(-2),
      );
      return opsOf(markingOf(fixed, s, cavlc));
    };
    expect(fix(1)).toEqual([[4, 0]]); // 6 bits : une MMCO 4, valeur 0
    expect(fix(5)).toEqual([]); // 8 bits : un octet
    expect(fix(9)).toEqual([[4, 3]]); // 10 bits : valeur 3…
    expect(fix(9, 2)).toBe(false); // … que max_num_ref_frames 2 interdit
    // 12 bits (deux MMCO de 6) : 4 de reste, rien de conforme ne tient.
    const s: ISpsSpec = { maxRef: 4, frameNumBits: 4 };
    const four = (pps: IPpsSpec) =>
      planEntry(
        group(s, pps, [
          I(0),
          P(1, {
            mmco: [
              [1, 1],
              [1, 2],
            ],
          }),
          I(2),
        ]),
      ).verdict;
    expect(four(cavlc)).toBe(false);
    expect(four({})).toBe(true); // Témoin : en CABAC, si.
  });

  it("mémoire refermée sur la dernière image lue : pas encore close, ses autres tranches manquent peut-être", () => {
    const four: ISpsSpec = { maxRef: 4, frameNumBits: 4 };
    const slices = [I(0), P(1, { mmco: [[1, 5]] }), P(2), P(3)];
    // Toutes les images sont là, mais l'extrait peut couper la dernière.
    expect(planEntry(group(four, {}, slices))).toMatchObject({
      verdict: true,
      closed: false,
    });
    expect(planEntry(group(four, {}, [...slices, P(4)])).closed).toBe(true);
  });

  it("réparation impossible : opérations à long terme", () => {
    for (const longTerm of [
      [2, 0],
      [3, 0, 0],
      [4, 1],
      [6, 0],
    ]) {
      const nals = group(wide, {}, [
        I(0),
        P(1, { mmco: [[1, 5], longTerm] }),
        I(2),
      ]);
      expect(planEntry(nals)).toMatchObject({
        verdict: false,
        patches: [],
        drops: [],
      });
    }
    // Témoin : sans l'opération à long terme, le même groupe se répare.
    const ok = group(wide, {}, [I(0), P(1, { mmco: [[1, 5]] }), I(2)]);
    expect(planEntry(ok).verdict).toBe(true);
  });

  it("MMCO 3 (court → long terme) vers une image absente : refusée", () => {
    const nals = group(sps, {}, [I(3), P(4, { mmco: [[3, 5, 0]] }), I(5)]);
    expect(isCleanEntry(nals)).toBe(false);
    // Témoin : vers une image présente (frame_num 3), elle sort de la fenêtre.
    const ok = group(sps, {}, [I(3), P(4, { mmco: [[3, 0, 0]] }), I(5)]);
    expect(isCleanEntry(ok)).toBe(true);
  });

  it("MMCO 5 : la mémoire est vidée, chez l'encodeur comme ici — plus rien d'avant l'entrée", () => {
    const after = (mmco: number[][] | undefined): INal[] =>
      group(wide, {}, [I(3), P(4, { mmco }), P(5, { override: [2, 1] }), I(6)]);
    expect(isCleanEntry(after(undefined))).toBe(true);
    // Il manque une référence, mais à l'encodeur aussi : ce n'est pas l'entrée.
    expect(isCleanEntry(after([[5]]))).toBe(true);
  });

  it("mémoire du décodeur débordée (MMCO sans retrait, donc sans fenêtre glissante) : refusée", () => {
    const one: ISpsSpec = { maxRef: 1, frameNumBits: 4 };
    // Fenêtre de 2 : l'image de remplacement 2, l'image 3, puis la 4 en trop.
    const nals = group(sps, {}, [I(3), P(4, { mmco: [[4, 1]] }), I(5)]);
    expect(isCleanEntry(nals)).toBe(false);
    // Témoin : sans MMCO, la fenêtre glisse.
    expect(isCleanEntry(group(one, {}, [I(0), P(1), I(2)]))).toBe(true);
  });

  it("la preuve va au-delà de l'image clé suivante tant que la mémoire n'est pas remplie", () => {
    // I(3), P(4), I(5) : 3 images reçues sur 4 ; la P(6) vise l'image 1,
    // d'avant l'entrée et sortie de la fenêtre.
    const late = P(6, {
      mmco: [
        [1, 3],
        [1, 4],
      ],
    });
    const nals = group(wide, {}, [I(3), P(4), I(5), late, P(7)]);
    expect(isCleanEntry(nals)).toBe(false);
    const plan = planEntry(nals);
    expect(plan.patches).toHaveLength(1);
    expect(isCleanEntry(repaired(nals, plan))).toBe(true);
    // Mémoire remplie avant elle : la même MMCO viserait une image que
    // l'encodeur n'a plus non plus — rien à réparer, l'analyse s'est arrêtée.
    const full = group(sps, {}, [I(3), P(4), I(5), late, P(7)]);
    expect(planEntry(full)).toMatchObject({
      verdict: true,
      patches: [],
      drops: [],
    });
  });

  it("MMCO vers des images absentes : autant d'images de remplacement sortent", () => {
    const four: ISpsSpec = { maxRef: 4, frameNumBits: 8 };
    // À l'entrée, le décodeur comble par 7, 8 et 9 ; 3 et 4 n'existent pas.
    const mmco = [
      [1, 7],
      [1, 6],
    ];
    const nals = group(four, {}, [I(10), P(11, { mmco }), P(12), I(13)]);
    const plan = planEntry(nals);
    expect(plan.verdict).toBe(true);
    const fixed = repaired(nals, plan);
    // 7 et 8, les plus anciennes : curr 11, valeurs 3 et 2.
    expect(opsOf(markingOf(fixed, four))).toEqual([
      [1, 3],
      [1, 2],
    ]);
    expect(isCleanEntry(fixed)).toBe(true);
  });

  // Clé 0 : aucune image de remplacement ; 1 et 2 : une, deux (cas réels).
  it.each([0, 1, 2])(
    "B de tête qui sert de référence, après une clé de frame_num %d : retirée avec celles qui la suivent",
    (k) => {
      const B = (
        frameNum: number,
        more: Partial<ISliceSpec> = {},
      ): ISliceSpec => ({
        type: SLICE_B,
        frameNum: k + frameNum,
        ...more,
      });
      const lists: [number, number] = [3 + (k >> 1), 1];
      const lead = (mmco: number[][]): ISliceSpec =>
        B(1, { override: lists, mmco });
      const rest = [
        B(2, { refIdc: 0 }),
        P(k + 2, {
          mmco: [
            [1, 3 + k],
            [1, 0],
          ],
        }),
        B(3, { refIdc: 0 }),
        P(k + 3),
        P(k + 4),
        P(k + 5),
        I(k + 6),
      ];
      const nals = group(wide, {}, [
        I(k),
        lead([
          [1, 4],
          [1, 1],
        ]),
        ...rest,
      ]);
      const plan = planEntry(nals);
      expect(plan.verdict).toBe(true);
      // Les deux B avant la P ; celle d'après s'appuie sur l'image clé.
      expect(plan.drops).toEqual([
        must(nals.at(3)).data,
        must(nals.at(4)).data,
      ]);
      // Une MMCO vers l'image clé elle-même ne peut pas être perdue.
      expect(
        planEntry(group(wide, {}, [I(k), lead([[1, 0]]), ...rest])).verdict,
      ).toBe(false);
    },
  );

  it("PAFF : une image retirée trame par trame, par deux MMCO, est présente", () => {
    const five: ISpsSpec = { maxRef: 5, frameNumBits: 8, frameMbsOnly: false };
    const pair = (spec: ISliceSpec, second: Partial<ISliceSpec> = {}) => [
      { ...spec, field: "top" as const },
      { ...spec, type: SLICE_P, ...second, field: "bottom" as const },
    ];
    // P 12, trame haute : numéro 25 ; les trames de l'image 10 sont 21 et 20.
    const gone = {
      mmco: [
        [1, 3],
        [1, 4],
      ],
    };
    const start = [...pair(I(10)), ...pair(P(11))];
    const end = [...pair(P(13)), { ...I(14), field: "top" as const }];
    const both = group(five, {}, [
      ...start,
      ...pair(P(12, gone), { mmco: [] }),
      ...end,
    ]);
    expect(planEntry(both)).toMatchObject({ verdict: true, patches: [] });
    const each = { mmco: [[1, 3]] };
    const split = group(five, {}, [...start, ...pair(P(12, each)), ...end]);
    expect(planEntry(split)).toMatchObject({ verdict: true, patches: [] });
    // Une image vraiment absente reste refusée.
    const absent = { mmco: [[1, 23]] };
    const bad = group(five, {}, [
      ...start,
      ...pair(P(12, absent), { mmco: [] }),
      ...end,
    ]);
    expect(isCleanEntry(bad)).toBe(false);
  });

  it("une réécriture qui ferait d'un octet d'échappement une donnée : refusée", () => {
    const nal = Uint8Array.from([0x61, 0x88, 0, 0, 3, 1, 0x80]);
    const bits = [0, 1, 0, 0, 0, 0, 0, 0];
    expect(patchedBytes({ nal, from: 16, bits })).toBeNull();
    expect(patchedBytes({ nal, from: 40, bits })).toEqual([[5, 0x40]]);
  });

  it("max_num_ref_frames = 0 : traité comme une fenêtre d'une image", () => {
    const zero: ISpsSpec = { maxRef: 0, frameNumBits: 4 };
    expect(isCleanEntry(group(zero, {}, [I(3), P(4), P(5), I(6)]))).toBe(true);
  });

  it("image en plusieurs tranches : la réécriture est reportée dans chacune", () => {
    const mmco = [[1, 5]];
    const slices = (second: Partial<ISliceSpec>): INal[] =>
      group(wide, {}, [
        I(0),
        { ...I(0), firstMb: 40 }, // 2e tranche de l'image I : rien à reporter
        P(1, { mmco }),
        P(1, { mmco, firstMb: 40, ...second }),
        I(2),
      ]);
    const nals = slices({});
    const plan = planEntry(nals);
    expect(plan.verdict).toBe(true);
    expect(
      plan.patches.map((p) => nals.findIndex((n) => n.data === p.nal)),
    ).toEqual([4, 5]);
    expect(plan.patches.at(1)?.bits).toEqual(plan.patches.at(0)?.bits);
    expect(isCleanEntry(repaired(nals, plan))).toBe(true);
    // Deux tranches d'une même image qui ne portent pas les mêmes MMCO : refus.
    expect(planEntry(slices({ mmco: [[1, 6]] })).verdict).toBe(false);
    expect(planEntry(slices({ mmco: undefined })).verdict).toBe(false);
    expect(planEntry(slices({ mmco: [[1, 5], [5]] })).verdict).toBe(false);
  });

  it("2e tranche dont les MMCO portent un octet d'échappement : elle ne se réécrit pas", () => {
    // Même opération dans les deux tranches, mais un `00 00 03` tombe au
    // milieu des MMCO de l'une et pas de l'autre : 8 bits d'écart dans le NAL,
    // la réécriture ne s'y reporte pas. ue(2²⁴ − 1) : 24 zéros, un 1, 24 zéros.
    const mmco = [[1, 2 ** 24 - 1]];
    const s = readSps(spsNal(wide));
    const p = readPps(ppsNal());
    const span = (nal: Uint8Array): number => {
      const m = must(
        readSliceMarking(nal, new Map([[0, p]]), new Map([[0, s]])),
      );
      return must(m.mmco.at(-1)).to - must(m.mmco.at(0)).from;
    };
    const first = sliceNal(wide, {}, P(1, { mmco }));
    // L'alignement change avec la longueur de `first_mb_in_slice`.
    const second = Array.from({ length: 300 }, (_, i) =>
      sliceNal(wide, {}, P(1, { mmco, firstMb: i + 1 })),
    ).find((nal) => span(nal) !== span(first));
    const tail = sliceNal(wide, {}, I(2));
    const nals = [
      ...group(wide, {}, [I(0)]),
      asNal(first),
      asNal(must(second)),
      asNal(tail),
    ];
    const spans = planEntry(nals).patches.map((x) => patchedBytes(x));
    expect(spans).toHaveLength(2);
    expect(spans).toContain(null);
    // Témoin : avec une 2e tranche de même longueur de MMCO, le plan tient.
    const same = Array.from({ length: 300 }, (_, i) =>
      sliceNal(wide, {}, P(1, { mmco, firstMb: i + 1 })),
    ).find((nal) => span(nal) === span(first));
    const twin = [
      ...group(wide, {}, [I(0)]),
      asNal(first),
      asNal(must(same)),
      asNal(tail),
    ];
    expect(planEntry(twin).verdict).toBe(true);
    expect(planEntry(twin).patches.length).toBe(2);
  });

  it("trames (PAFF) : les deux trames d'une image ne comptent que pour une référence", () => {
    const paff: ISpsSpec = { maxRef: 2, frameNumBits: 4, frameMbsOnly: false };
    const top = (s: ISliceSpec): ISliceSpec => ({ ...s, field: "top" });
    const bottom = (s: ISliceSpec): ISliceSpec => ({ ...s, field: "bottom" });
    // Entrée : {2, 3}. Image 4 en deux trames ; la P de l'image 5 retire
    // l'image 3 (trame : curr = 2 × 5 + 1 = 11, valeur 4 → 6, soit l'image 3).
    const nals = group(paff, {}, [
      top(I(3)),
      bottom(P(3)),
      top(P(4)),
      bottom(P(4)),
      top(P(5, { mmco: [[1, 4]] })),
      top(I(6)),
    ]);
    expect(isCleanEntry(nals)).toBe(true);
    // Si chaque trame comptait, l'image 3 aurait glissé hors de la fenêtre.
    // Fenêtre de 3 : {1, 2, 3}, puis {2, 3, 4} — pas encore que des images reçues.
    const three: ISpsSpec = { ...paff, maxRef: 3 };
    const gone = group(three, {}, [
      top(I(3)),
      bottom(P(3)),
      top(P(4)),
      bottom(P(4)),
      top(P(5, { mmco: [[1, 8]] })), // 11 − 9 = 2 → image 1 : sortie
      top(I(6)),
    ]);
    expect(isCleanEntry(gone)).toBe(false);
  });

  // DÉFAUT corrigé : la 2e trame d'une image I, codée elle aussi en I, était
  // prise pour « l'image clé suivante » — verdict `true` rendu sur-le-champ,
  // sans avoir lu une seule MMCO du groupe.
  it("trames (PAFF) : la 2e trame I de l'image d'entrée n'est pas l'image clé suivante", () => {
    const paff: ISpsSpec = { maxRef: 2, frameNumBits: 4, frameMbsOnly: false };
    const field = (s: ISliceSpec, f: "top" | "bottom"): ISliceSpec => ({
      ...s,
      field: f,
    });
    const head = [field(I(3), "top"), field(I(3), "bottom")];
    // Le groupe n'est pas fini : indécis, pas « propre ».
    expect(isCleanEntry(group(paff, {}, head))).toBeNull();
    // Une MMCO vers une image absente, après les deux trames I : refusée.
    const bad = group(paff, {}, [
      ...head,
      field(P(4, { mmco: [[1, 10]] }), "top"),
      field(I(5), "top"),
    ]);
    expect(isCleanEntry(bad)).toBe(false);
    // Témoin : sans cette MMCO, le groupe va jusqu'à l'image clé suivante.
    const good = group(paff, {}, [
      ...head,
      field(P(4), "top"),
      field(I(5), "top"),
    ]);
    expect(isCleanEntry(good)).toBe(true);
  });

  it("en-têtes illisibles dans le groupe : refusé, jamais d'exception", () => {
    const base = group(sps, {}, [I(3), P(4), I(5)]);
    const withNal = (at: number, data: Uint8Array): INal[] =>
      base.toSpliced(at, 1, asNal(data));
    // SPS tronqué, PPS à groupes de tranches, tranche coupée, MMCO invalide.
    expect(isCleanEntry(withNal(0, spsNal(sps).subarray(0, 3)))).toBe(false);
    expect(isCleanEntry(withNal(1, ppsNal({ groups: 2 })))).toBe(false);
    expect(isCleanEntry(withNal(3, must(base.at(3)).data.subarray(0, 2)))).toBe(
      false,
    );
    const mmco7 = sliceNal(sps, {}, P(4, { mmco: [[7]] }));
    expect(planEntry(withNal(3, mmco7))).toMatchObject({
      verdict: false,
      patches: [],
      drops: [],
    });
  });

  // DÉFAUT corrigé (suite) : sans les bornes du SPS, ce groupe de 30 octets
  // faisait combler 2²⁰ images au lecteur avant de répondre « propre ».
  it("SPS hors norme dans le groupe : refusé d'emblée, sans combler un million d'images", () => {
    const huge: ISpsSpec = { maxRef: 2 ** 20, frameNumBits: 24 };
    const nals = group(huge, {}, [
      { type: SLICE_I, frameNum: 2 ** 23 },
      { type: SLICE_I, frameNum: 2 ** 23 + 1 },
    ]);
    expect(isCleanEntry(nals)).toBe(false);
  });
});

describe("MPEG-TS — paquets malformés", () => {
  const PAT = tsPacket(
    0,
    [0, 0x00, 0xb0, 13, 0, 1, 0xc1, 0, 0, 0, 1, 0xe1, 0x00, 0, 0, 0, 0],
  );
  const PMT = tsPacket(
    0x100,
    [
      0, 0x02, 0xb0, 23, 0, 1, 0xc1, 0, 0, 0xe0, 0xdc, 0xf0, 0, 0x0f, 0xe0,
      0xe6, 0xf0, 0, 0x1b, 0xe0, 0xdc, 0xf0, 0, 0, 0, 0, 0,
    ],
  );

  it("pidOf : 13 bits, et 0 hors du tampon", () => {
    expect(pidOf(Uint8Array.of(0x47, 0xff, 0xff), 0)).toBe(0x1fff);
    expect(pidOf(Uint8Array.of(0x47, 0x41, 0x23), 0)).toBe(0x123);
    expect(pidOf(new Uint8Array(0), 500)).toBe(0);
  });

  it("M2TS : bloc vide ou plus court qu'un paquet → rien", () => {
    expect(stripM2ts(new Uint8Array(0)).length).toBe(0);
    expect(stripM2ts(new Uint8Array(191)).length).toBe(0);
  });

  it("PAT/PMT : flux vide, tronqué, désaligné ou sans octet de synchro → null", () => {
    const stream = concat([PAT, PMT]);
    expect(psiOf(new Uint8Array(0))).toBeNull();
    expect(psiOf(stream.subarray(0, 187))).toBeNull();
    // PMT coupée d'un octet : le paquet n'est pas entier, il ne compte pas.
    expect(psiOf(stream.subarray(0, 375))).toBeNull();
    // Désaligné d'un octet : plus aucun 0x47 en tête de paquet.
    expect(psiOf(concat([Uint8Array.of(0), stream]))).toBeNull();
    const noSync = Uint8Array.from(stream);
    noSync[188] = 0x48;
    expect(psiOf(noSync)).toBeNull();
  });

  it("PAT/PMT : PAT absente, PMT absente, PMT avant la PAT, suite de section → null", () => {
    expect(psiOf(PMT)).toBeNull();
    expect(psiOf(concat([PAT, tsPacket(0xdc, [0, 0, 1])]))).toBeNull();
    expect(psiOf(concat([PMT, PAT]))).toBeNull();
    // PMT sans `payload_unit_start_indicator` : la suite d'une section, pas son début.
    const tail = Uint8Array.from(PMT);
    tail[1] = (tail[1] ?? 0) & ~0x40;
    expect(psiOf(concat([PAT, tail]))).toBeNull();
    const patTail = Uint8Array.from(PAT);
    patTail[1] = (patTail[1] ?? 0) & ~0x40;
    expect(psiOf(concat([patTail, PMT]))).toBeNull();
  });

  it("PAT : le programme 0 (NIT) est passé ; une PAT qui n'a que lui → null", () => {
    const withNit = tsPacket(
      0,
      [
        0, 0x00, 0xb0, 17, 0, 1, 0xc1, 0, 0, 0, 0, 0xe0, 0x10, 0, 1, 0xe1, 0x00,
        0, 0, 0, 0,
      ],
    );
    const psi = must(psiOf(concat([withNit, PMT])));
    expect(videoPidOf(psi)).toBe(0xdc);
    const nitOnly = tsPacket(
      0,
      [0, 0x00, 0xb0, 13, 0, 1, 0xc1, 0, 0, 0, 0, 0xe0, 0x10, 0, 0, 0, 0],
    );
    expect(psiOf(concat([nitOnly, PMT]))).toBeNull();
    // Section vide (longueur 9 : en-tête et CRC, aucun programme).
    const empty = tsPacket(0, [0, 0x00, 0xb0, 9, 0, 1, 0xc1, 0, 0, 0, 0, 0, 0]);
    expect(psiOf(concat([empty, PMT]))).toBeNull();
  });

  it("PAT : champ pointeur non nul — la section commence plus loin", () => {
    const shifted = tsPacket(
      0,
      [
        3, 0xff, 0xff, 0xff, 0x00, 0xb0, 13, 0, 1, 0xc1, 0, 0, 0, 1, 0xe1, 0x00,
        0, 0, 0, 0,
      ],
    );
    expect(psiOf(concat([shifted, PMT]))?.length).toBe(376);
  });

  // DÉFAUT corrigé : une PAT dont la longueur de section ment (ou dont le
  // champ pointeur sort du paquet) faisait lire ses « programmes » dans les
  // paquets SUIVANTS — ici, la charge d'un paquet vidéo est prise pour une
  // entrée de PAT, et un paquet quelconque est rendu comme PMT.
  it("PAT dont la section déborde du paquet : rien n'est lu au-delà", () => {
    // Longueur annoncée : 4093 octets. Aucun programme dans le paquet lui-même
    // (que des entrées « programme 0 »). Lue au-delà, la boucle tombe sur les
    // octets 1 à 4 du paquet suivant : « programme 0x50AB → PID 0x10AB ».
    const lying = new Uint8Array(188);
    lying.set([0x47, 0x40, 0x00, 0x10, 0, 0x00, 0xbf, 0xfd, 0, 1, 0xc1, 0, 0]);
    // Le paquet suivant est justement sur le PID 0x10AB.
    const next = new Uint8Array(188).fill(0xab);
    next.set([0x47, 0x50, 0xab, 0x10]);
    expect(psiOf(concat([lying, next, next]))).toBeNull();
    // Champ pointeur qui sort du paquet : même règle.
    const far = tsPacket(0, [250]);
    expect(psiOf(concat([far, next, next, next]))).toBeNull();
  });

  it("PAT en dernier paquet dont la section commence hors du flux : null", () => {
    expect(psiOf(tsPacket(0, [250]))).toBeNull();
    expect(psiOf(tsPacket(0, [182, 0, 0, 0]))).toBeNull();
  });

  it("PID vidéo : PMT absente, tronquée, sans H.264, ou dont la section ment → null", () => {
    const psi = must(psiOf(concat([PAT, PMT])));
    expect(videoPidOf(new Uint8Array(0))).toBeNull();
    expect(videoPidOf(psi.subarray(0, 188))).toBeNull();
    expect(videoPidOf(psi.subarray(0, 189))).toBeNull();
    expect(videoPidOf(psi.subarray(0, 191))).toBeNull();
    expect(videoPidOf(psi.subarray(0, 200))).toBeNull();
    const noSync = Uint8Array.from(psi);
    noSync[188] = 0;
    expect(videoPidOf(noSync)).toBeNull();
    // Audio seul (0x0f) et MPEG-2 vidéo (0x02) : pas de H.264.
    const audioOnly = tsPacket(
      0x100,
      [
        0, 0x02, 0xb0, 23, 0, 1, 0xc1, 0, 0, 0xe0, 0xdc, 0xf0, 0, 0x0f, 0xe0,
        0xe6, 0xf0, 0, 0x02, 0xe0, 0xdc, 0xf0, 0, 0, 0, 0, 0,
      ],
    );
    expect(videoPidOf(concat([PAT, audioOnly]))).toBeNull();
    // Section de longueur 0, puis de longueur maximale (déborde du paquet).
    for (const length of [
      [0xb0, 0],
      [0xbf, 0xff],
    ]) {
      const bent = Uint8Array.from(audioOnly);
      bent.set(length, 4 + 2);
      expect(videoPidOf(concat([PAT, bent]))).toBeNull();
    }
    // `program_info_length` et `ES_info_length` au maximum : la boucle sort du paquet.
    const farInfo = Uint8Array.from(PMT);
    farInfo.set([0xff, 0xff], 4 + 11);
    expect(videoPidOf(concat([PAT, farInfo]))).toBeNull();
    const farEs = Uint8Array.from(PMT);
    farEs.set([0xff, 0xff], 4 + 16);
    expect(videoPidOf(concat([PAT, farEs]))).toBeNull();
  });

  it("PID vidéo : descripteurs de programme et de flux sautés ; H.264 en 1re entrée", () => {
    const withInfo = tsPacket(
      0x100,
      [
        0, 0x02, 0xb0, 29, 0, 1, 0xc1, 0, 0, 0xe0, 0xdc, 0xf0, 2, 0x1b, 0x1b,
        0x0f, 0xe0, 0xe6, 0xf0, 3, 0x1b, 0x1b, 0x1b, 0x1b, 0xe1, 0x23, 0xf0, 0,
        0, 0, 0, 0,
      ],
    );
    expect(videoPidOf(concat([PAT, withInfo]))).toBe(0x123);
    const first = tsPacket(
      0x100,
      [
        0, 0x02, 0xb0, 18, 0, 1, 0xc1, 0, 0, 0xe0, 0xdc, 0xf0, 0, 0x1b, 0xe0,
        0x42, 0xf0, 0, 0, 0, 0, 0,
      ],
    );
    expect(videoPidOf(concat([PAT, first]))).toBe(0x42);
  });

  it("flux élémentaire : champ d'adaptation (longueurs limites), paquets sans charge", () => {
    const pes = pesHeader(0xe0);
    const ts = concat([
      // Champ d'adaptation de longueur 0 (un octet de bourrage), puis le PES.
      tsPacket(0xdc, [...pes, 1, 2], { adaptation: [] }),
      // Champ d'adaptation seul (afc = 2) : aucune charge utile.
      tsPacket(0xdc, [9, 9, 9], { start: false, afc: 2, adaptation: [0] }),
      // afc = 0 (réservé) : ignoré.
      tsPacket(0xdc, [8, 8, 8], { start: false, afc: 0 }),
      // Champ d'adaptation de 182 octets : un seul octet de charge.
      tsPacket(0xdc, [0x77], {
        start: false,
        adaptation: [0, ...Array.from({ length: 181 }, () => 0xff)],
      }),
      // Champ d'adaptation de 183 octets : il occupe tout le paquet.
      tsPacket(0xdc, [], {
        start: false,
        adaptation: [0, ...Array.from({ length: 182 }, () => 0xff)],
      }),
      // Longueur de champ d'adaptation qui ment (255) : la charge serait hors du paquet.
      tsPacket(0xdc, [0x66], { start: false, adaptation: [] }).fill(0xff, 4, 5),
      tsPacket(0xdc, [3, 4], { start: false }),
    ]);
    const v = mapElementaryStream(ts, 0xdc, 1e6);
    // 1er paquet : 188 − 4 − 1 − 9 = 174 octets, dont [1, 2] en tête.
    expect(v.es.length).toBe(174 + 1 + 184);
    expect([...v.es.subarray(0, 2)]).toEqual([1, 2]);
    expect(v.es[174]).toBe(0x77);
    expect([...v.es.subarray(175, 177)]).toEqual([3, 4]);
    expect(v.tsOffset(0)).toBe(4 + 1 + 9);
    expect(v.tsOffset(174)).toBe(3 * 188 + 187);
    expect(v.tsOffset(175)).toBe(6 * 188 + 4);
    expect(v.tsOffset(v.es.length - 1)).toBe(7 * 188 - 1);
  });

  it("flux élémentaire : rien avant le 1er début de PES ; PES dont l'en-tête déborde du paquet", () => {
    const orphan = tsPacket(0xdc, [5, 5, 5], { start: false });
    expect(elementaryStream(orphan, 0xdc, 1e6).length).toBe(0);
    // `PES_header_data_length` = 255 : l'en-tête annoncé dépasse le paquet,
    // qui ne donne aucun octet ; le suivant est pris.
    const pes = pesHeader(0xe0);
    pes[8] = 255;
    const ts = concat([
      tsPacket(0xdc, pes),
      tsPacket(0xdc, [7, 7], { start: false }),
    ]);
    const es = elementaryStream(ts, 0xdc, 1e6);
    expect(es.length).toBe(184);
    expect([...es.subarray(0, 2)]).toEqual([7, 7]);
  });

  it("flux élémentaire : début de PES en dernier paquet, derrière un champ d'adaptation qui ment", () => {
    // Longueur de champ d'adaptation 255 : l'en-tête PES serait hors du flux.
    const last = tsPacket(0xdc, pesHeader(0xe0), { adaptation: [] });
    last[4] = 255;
    expect(elementaryStream(last, 0xdc, 1e6).length).toBe(0);
  });

  it("flux élémentaire : flux vide, tronqué, autre PID, synchro absente → vide, et tsOffset ne lève pas", () => {
    const a = tsPacket(0xdc, [...pesHeader(0xe0), 1]);
    for (const ts of [
      new Uint8Array(0),
      a.subarray(0, 187),
      tsPacket(0xe6, [...pesHeader(0xc0), 1]),
      concat([Uint8Array.of(0), a]).subarray(0, 188),
    ]) {
      const v = mapElementaryStream(ts, 0xdc, 1e6);
      expect(v.es.length).toBe(0);
      expect(v.tsOffset(0)).toBe(0);
      expect(v.tsOffset(12)).toBe(12);
    }
  });

  it("flux élémentaire : la borne arrête la lecture, le paquet qui la franchit est gardé entier", () => {
    const ts = concat([
      tsPacket(0xdc, [...pesHeader(0xe0), 1]),
      tsPacket(0xdc, [2], { start: false }),
      tsPacket(0xdc, [3], { start: false }),
    ]);
    expect(elementaryStream(ts, 0xdc, 0).length).toBe(0);
    expect(elementaryStream(ts, 0xdc, 1).length).toBe(175);
    expect(elementaryStream(ts, 0xdc, 176).length).toBe(175 + 184);
    expect(elementaryStream(ts, 0xdc, 1e6).length).toBe(175 + 2 * 184);
  });

  it("bourrage : PID 0x1FFF, charge de 0xFF, et rien d'autre ne bouge", () => {
    const ts = concat([
      tsPacket(0xdc, [1, 2, 3]),
      tsPacket(0xdc, [4, 5, 6]),
      tsPacket(0xdc, [7, 8, 9]),
    ]);
    const before = Uint8Array.from(ts);
    nullPacket(ts, 188);
    expect(pidOf(ts, 188)).toBe(NULL_PID);
    expect([...ts.subarray(188, 192)]).toEqual([0x47, 0x1f, 0xff, 0x10]);
    expect(ts.subarray(192, 376).every((b) => b === 0xff)).toBe(true);
    expect([...ts.subarray(0, 188)]).toEqual([...before.subarray(0, 188)]);
    expect([...ts.subarray(376)]).toEqual([...before.subarray(376)]);
  });

  // DÉFAUT corrigé : `nullPacket` et `alignAdts` écrivaient 188 octets sans
  // regarder s'ils tenaient — un paquet tronqué en fin de tampon levait
  // « RangeError: offset is out of bounds » (TypedArray.set).
  it("bourrage et alignement sur un paquet tronqué ou hors du tampon : rien, pas d'exception", () => {
    const whole = tsPacket(0xe6, [...pesHeader(0xc0, 100), 7, 7, 0xff, 0xf1]);
    for (const cut of [0, 2, 100, 187]) {
      const ts = Uint8Array.from(whole.subarray(0, cut));
      const before = Uint8Array.from(ts);
      expect(() => nullPacket(ts, 0)).not.toThrow();
      expect(() => alignAdts(ts, 0)).not.toThrow();
      expect([...ts]).toEqual([...before]);
    }
    const ts = Uint8Array.from(whole);
    expect(() => nullPacket(ts, 1)).not.toThrow();
    expect(() => nullPacket(ts, -188)).not.toThrow();
    expect(() => alignAdts(ts, 1)).not.toThrow();
    expect(() => alignAdts(ts, 188)).not.toThrow();
    expect(() => alignAdts(ts, -188)).not.toThrow();
    expect([...ts]).toEqual([...whole]);
  });

  describe("alignement ADTS", () => {
    const untouched = (label: string, pkt: Uint8Array) => {
      it(`paquet laissé tel quel : ${label}`, () => {
        const before = Uint8Array.from(pkt);
        alignAdts(pkt, 0);
        expect([...pkt]).toEqual([...before]);
      });
    };
    const audio = (payload: number[]) => [...pesHeader(0xc0, 100), ...payload];
    untouched(
      "champ d'adaptation seul (pas de charge)",
      tsPacket(0xe6, audio([7, 0xff, 0xf1]), { afc: 2 }),
    );
    untouched("pas un début de PES", tsPacket(0xe6, [1, 2, 3, 0xff, 0xf1]));
    untouched(
      "PES vidéo (stream_id 0xE0)",
      tsPacket(0xe6, [...pesHeader(0xe0), 7, 0xff, 0xf1]),
    );
    untouched(
      "PES de stream_id 0xBD (flux privé : AC-3, sous-titres)",
      tsPacket(0xe6, [...pesHeader(0xbd), 7, 0xff, 0xf1]),
    );
    untouched("déjà aligné", tsPacket(0xe6, audio([0xff, 0xf1, 0x50])));
    untouched(
      "aucun mot de synchronisation ADTS dans le paquet",
      tsPacket(0xe6, audio([1, 2, 3])).fill(0x55, 20),
    );
    untouched(
      "0xFF en dernier octet seulement : le mot de synchro n'est pas entier",
      tsPacket(0xe6, audio([1, 2, 3])).fill(0x55, 20, 187),
    );
    untouched(
      "0xFFF suivi d'une couche non nulle (MP3, pas ADTS)",
      tsPacket(0xe6, audio([1, 0xff, 0xfb])).fill(0x55, 20),
    );
    untouched(
      "en-tête PES annoncé plus long que le paquet",
      (() => {
        const pkt = tsPacket(0xe6, audio([7, 0xff, 0xf1]));
        pkt[4 + 8] = 250;
        return pkt;
      })(),
    );
    untouched(
      "champ d'adaptation qui occupe tout le paquet",
      tsPacket(0xe6, [], {
        adaptation: [0, ...Array.from({ length: 182 }, () => 0xff)],
      }),
    );

    /** Relit le paquet aligné, indépendamment du module. */
    const reread = (pkt: Uint8Array) => {
      const afLength = pkt[4] ?? 0;
      const pes = 5 + afLength;
      const head = 9 + (pkt[pes + 8] ?? 0);
      return {
        afc: ((pkt[3] ?? 0) >> 4) & 3,
        afLength,
        afFlags: afLength > 0 ? pkt[5] : undefined,
        stuffing: [...pkt.subarray(6, 5 + afLength)],
        startCode: [...pkt.subarray(pes, pes + 4)],
        pesLength: ((pkt[pes + 4] ?? 0) << 8) | (pkt[pes + 5] ?? 0),
        data: [...pkt.subarray(pes + head)],
      };
    };

    it("un seul octet orphelin : champ d'adaptation de longueur 0", () => {
      const pkt = tsPacket(0xe6, audio([7, 0xff, 0xf1, 0x50, 0x80]));
      const tail = [...pkt.subarray(4 + 9 + 1)];
      alignAdts(pkt, 0);
      const r = reread(pkt);
      expect([r.afc, r.afLength, r.pesLength]).toEqual([3, 0, 99]);
      expect(r.startCode).toEqual([0, 0, 1, 0xc0]);
      // Tout ce qui suivait le mot de synchro, décalé d'un octet et complété.
      expect(r.data.slice(0, tail.length)).toEqual(tail);
      expect(pkt.length).toBe(188);
    });

    it("plusieurs octets orphelins : drapeaux à zéro, puis du bourrage", () => {
      const pkt = tsPacket(0xe6, audio([7, 7, 7, 7, 7, 0xff, 0xf9, 0x50]));
      alignAdts(pkt, 0);
      const r = reread(pkt);
      expect([r.afc, r.afLength, r.afFlags, r.pesLength]).toEqual([
        3, 4, 0, 95,
      ]);
      expect(r.stuffing).toEqual([0xff, 0xff, 0xff]);
      expect(r.data.slice(0, 3)).toEqual([0xff, 0xf9, 0x50]);
    });

    it("champ d'adaptation déjà là (PCR) : gardé, allongé par du bourrage", () => {
      const pcr = [0x10, 1, 2, 3, 4, 5, 6];
      const pkt = tsPacket(0xe6, audio([7, 7, 0xff, 0xf1, 0x4c]), {
        adaptation: pcr,
      });
      alignAdts(pkt, 0);
      const r = reread(pkt);
      expect([r.afc, r.afLength, r.pesLength]).toEqual([3, 9, 98]);
      expect([...pkt.subarray(5, 12)]).toEqual(pcr);
      expect([...pkt.subarray(12, 14)]).toEqual([0xff, 0xff]);
      expect(r.data.slice(0, 3)).toEqual([0xff, 0xf1, 0x4c]);
    });

    // DÉFAUT corrigé : un champ d'adaptation de longueur 0 (un octet, sans
    // drapeaux) s'allongeait SANS octet de drapeaux — le 1er octet de
    // bourrage, 0xFF, en tenait lieu : discontinuité, PCR, OPCR, point de
    // raccord, données privées et extension tous annoncés (ISO/IEC 13818-1,
    // §2.4.3.4), dans un champ qui n'en contient aucun.
    it("champ d'adaptation de longueur 0 déjà là : l'octet de drapeaux ajouté vaut 0", () => {
      const pkt = tsPacket(0xe6, audio([7, 7, 7, 0xff, 0xf1, 0x4c]), {
        adaptation: [],
      });
      alignAdts(pkt, 0);
      const r = reread(pkt);
      expect([r.afc, r.afLength, r.afFlags, r.pesLength]).toEqual([
        3, 3, 0, 97,
      ]);
      expect(r.stuffing).toEqual([0xff, 0xff]);
      expect(r.data.slice(0, 3)).toEqual([0xff, 0xf1, 0x4c]);
    });

    it("longueur de PES nulle (non bornée) ou plus courte que le retrait : laissée", () => {
      for (const length of [0, 2]) {
        const pkt = tsPacket(0xe6, audio([7, 7, 7, 0xff, 0xf1]));
        pkt.set([length >> 8, length & 0xff], 4 + 4);
        alignAdts(pkt, 0);
        expect(reread(pkt).pesLength).toBe(length);
        expect(reread(pkt).data.slice(0, 2)).toEqual([0xff, 0xf1]);
      }
    });

    it("en-tête PES avec horodatage (PTS) : recopié entier devant la trame", () => {
      const pts = [0x21, 0x00, 0x01, 0x00, 0x01];
      const pes = [0, 0, 1, 0xdf, 0, 50, 0x80, 0x80, 5, ...pts];
      const pkt = tsPacket(0xe6, [...pes, 9, 9, 0xff, 0xf0, 0x11]);
      alignAdts(pkt, 0);
      expect(pkt[4]).toBe(1);
      const head = [0, 0, 1, 0xdf, 0, 48, 0x80, 0x80, 5];
      expect([...pkt.subarray(6, 6 + 14)]).toEqual(head.concat(pts));
      expect([...pkt.subarray(20, 23)]).toEqual([0xff, 0xf0, 0x11]);
    });
  });

  describe("segment d'arrivée", () => {
    it("paquets sans synchro et paquets de bourrage : laissés ; fin incomplète : ignorée", () => {
      const junk = new Uint8Array(188).fill(0x11);
      const filler = tsPacket(NULL_PID, [1, 2, 3], { start: false });
      const ts = concat([
        junk,
        filler,
        tsPacket(0xe6, [1], { start: false }),
        tsPacket(0xdc, [...pesHeader(0xe0), 1]),
        new Uint8Array(100).fill(0x47),
      ]);
      const before = Uint8Array.from(ts);
      entrySegment(ts, 0xdc, 564);
      expect([...ts.subarray(0, 376)]).toEqual([...before.subarray(0, 376)]);
      expect(pidOf(ts, 376)).toBe(NULL_PID);
      expect(pidOf(ts, 564)).toBe(0xdc);
      expect([...ts.subarray(752)]).toEqual([...before.subarray(752)]);
    });

    it("chaque PID : ses restes de PES d'avant sont du bourrage, puis tout est gardé", () => {
      const audio = (n: number) => [...pesHeader(0xc0, 100), 0xff, 0xf1, n];
      const ts = concat([
        tsPacket(0xe6, [1], { start: false }), // reste, piste A
        tsPacket(0xe7, [2], { start: false }), // reste, piste B
        tsPacket(0xe6, audio(1)), // début, piste A
        tsPacket(0xe6, [3], { start: false }), // suite, piste A : gardée
        tsPacket(0xe7, [4], { start: false }), // reste, piste B (pas encore commencée)
        tsPacket(0xe7, audio(2)),
        tsPacket(0xe6, audio(3)), // 2e PES de A : gardé tel quel
        tsPacket(0xdc, [...pesHeader(0xe0), 1]), // vidéo après l'entrée
      ]);
      entrySegment(ts, 0xdc, 0);
      expect(Array.from({ length: 8 }, (_, i) => pidOf(ts, i * 188))).toEqual([
        NULL_PID,
        NULL_PID,
        0xe6,
        0xe6,
        NULL_PID,
        0xe7,
        0xe6,
        0xdc,
      ]);
    });

    it("flux vide : rien", () => {
      const ts = new Uint8Array(0);
      expect(() => entrySegment(ts, 0xdc, 0)).not.toThrow();
    });
  });

  describe("image clé d'entrée", () => {
    // Entrée sur frame_num 0, 4 images de référence : la mémoire du décodeur
    // n'est pas pleine, une MMCO réécrite (qui ne retire rien) ne la déborde pas.
    const sps: ISpsSpec = { maxRef: 4, frameNumBits: 4 };
    const I = (frameNum: number): ISliceSpec => ({ type: SLICE_I, frameNum });
    const P = (frameNum: number, mmco?: number[][]): ISliceSpec => ({
      type: SLICE_P,
      frameNum,
      mmco,
      // Assez de données pour que la tranche franchisse des paquets.
      tail: Array.from({ length: 300 }, (_, i) => 0x40 | (i % 0x3f)),
    });
    const gop = (slices: ISliceSpec[]) =>
      annexB(group(sps, {}, slices).map((n) => n.data));
    const verdict = (ts: Uint8Array, from: number) =>
      isCleanEntry(splitNals(elementaryStream(ts.subarray(from), 0xdc, 1e6)));
    /** Groupe irréparable : une opération à long terme à côté de la fautive. */
    const hopeless = () =>
      packetize(
        0xdc,
        gop([
          I(0),
          P(1, [
            [1, 5],
            [2, 0],
          ]),
          I(3),
        ]),
        150,
      );

    it("entrée à réparer : MMCO réécrites EN PLACE dans le TS, par-dessus les frontières de paquets", () => {
      // Paquets de 5 octets de charge : les MMCO sont à cheval sur des paquets.
      const es = gop([I(0), P(1, [[1, 5]]), P(2, [[1, 9]]), I(3)]);
      const ts = packetize(0xdc, es, 5);
      const before = Uint8Array.from(ts);
      expect(verdict(ts, 0)).toBe(false);
      expect(prepareEntry(ts, 0xdc, [0])).toBe(0);
      expect(ts.length).toBe(before.length);
      expect(verdict(ts, 0)).toBe(true);
      // Seuls les en-têtes des deux tranches ont changé, aucun en-tête de
      // paquet, et le flux élémentaire garde sa longueur.
      const changed = [...ts.keys()].filter((i) => ts[i] !== before[i]);
      expect(changed.length).toBeGreaterThan(0);
      expect(changed.length).toBeLessThanOrEqual(24);
      expect(changed.every((i) => i % 188 >= 4)).toBe(true);
      expect(elementaryStream(ts, 0xdc, 1e6).length).toBe(es.length);
      // Les octets changés sont ceux des deux tranches P, pas d'ailleurs.
      const fixed = splitNals(elementaryStream(ts, 0xdc, 1e6));
      const orig = splitNals(es);
      const touched = fixed.flatMap((n, k) =>
        n.data.length !== orig.at(k)?.data.length ||
        n.data.some((b, i) => b !== orig.at(k)?.data[i])
          ? [k]
          : [],
      );
      expect(touched).toEqual([3, 4]);
    });

    it("code de début en fin de paquet, NAL au suivant : l'en-tête qui avance efface le bon octet", () => {
      const es = gop([I(0), P(1, [[1, 5]]), I(2)]);
      // Toutes les coupes : le `01` finit un paquet dans l'une d'elles.
      for (let size = 1; size <= 60; size++) {
        const ts = packetize(0xdc, es, size);
        expect(prepareEntry(ts, 0xdc, [0])).toBe(0);
        expect(verdict(ts, 0)).toBe(true);
        expect(splitNals(elementaryStream(ts, 0xdc, 1e6))).toHaveLength(5);
      }
    });

    it("B de tête à retirer : ses NAL passent au type 12 (remplissage), un octet chacun, en place", () => {
      // Entrée sur frame_num 0 (I référence : 1 image présente) ; la B de
      // tête, non référence, en vise 2.
      const lead: ISliceSpec = {
        type: SLICE_B,
        frameNum: 1,
        refIdc: 0,
        override: [2, 1],
        tail: Array.from({ length: 300 }, (_, i) => 0x40 | (i % 0x3f)),
      };
      const es = gop([I(0), lead, P(1), I(2)]);
      const ts = packetize(0xdc, es, 150);
      const before = Uint8Array.from(ts);
      expect(verdict(ts, 0)).toBe(false);
      expect(prepareEntry(ts, 0xdc, [0])).toBe(0);
      expect(ts.length).toBe(before.length);
      expect(verdict(ts, 0)).toBe(true);
      const changed = [...ts.keys()].filter((i) => ts[i] !== before[i]);
      expect(changed.length).toBe(1);
      expect(ts[must(changed.at(0))]).toBe(0x0c);
      const types = splitNals(elementaryStream(ts, 0xdc, 1e6)).map(
        (n) => n.type,
      );
      expect(types).toEqual(
        splitNals(es).map((n, k) => (k === 3 ? 12 : n.type)),
      );
    });

    it("image retirée : son délimiteur et son SEI partent avec elle, pas ceux des voisines", () => {
      const nal = (...bytes: number[]) => Uint8Array.of(0, 0, 0, 1, ...bytes);
      const aud = nal(9, 0x10);
      const sei = nal(6, 1, 1, 0x32, 0x80);
      const lead: ISliceSpec = {
        type: SLICE_B,
        frameNum: 1,
        refIdc: 0,
        override: [2, 1],
        tail: Array.from({ length: 300 }, (_, i) => 0x40 | (i % 0x3f)),
      };
      const plain = splitNals(gop([I(0), lead, P(1), I(2)]));
      const es = concat(
        plain.flatMap((n) =>
          n.type === 1 || n.type === 5
            ? [aud, sei, nal(...n.data)]
            : [nal(...n.data)],
        ),
      );
      const ts = packetize(0xdc, es, 150);
      expect(prepareEntry(ts, 0xdc, [0])).toBe(0);
      const before = splitNals(es).map((n) => n.type);
      const after = splitNals(elementaryStream(ts, 0xdc, 1e6)).map(
        (n) => n.type,
      );
      const slices = before.flatMap((t, k) => (t === 1 || t === 5 ? [k] : []));
      const dropped = must(slices.at(1));
      expect(after).toEqual(
        before.map((t, k) => (k > dropped - 3 && k <= dropped ? 12 : t)),
      );
    });

    it("candidates essayées dans l'ordre : la 1re qui se répare est retenue, à son rang", () => {
      const bad = hopeless();
      const good = packetize(0xdc, gop([I(0), P(1, [[1, 5]]), I(2)]), 150);
      const ts = concat([bad, good]);
      const before = Uint8Array.from(ts);
      expect(prepareEntry(ts, 0xdc, [0, bad.length])).toBe(bad.length);
      expect(verdict(ts, bad.length)).toBe(true);
      // Rien avant l'entrée retenue n'a bougé.
      expect([...ts.subarray(0, bad.length)]).toEqual([
        ...before.subarray(0, bad.length),
      ]);
      expect(ts.some((b, i) => b !== before[i])).toBe(true);
    });

    it("aucune candidate lisible, ou aucune candidate : null, et le TS est intact", () => {
      const ts = hopeless();
      const before = Uint8Array.from(ts);
      expect(prepareEntry(ts, 0xdc, [0])).toBeNull();
      expect(prepareEntry(ts, 0xdc, [0, 0, 0])).toBeNull();
      expect(prepareEntry(ts, 0xdc, [])).toBeNull();
      expect([...ts]).toEqual([...before]);
    });

    it("candidate hors du flux, ou là où il n'y a pas de vidéo : groupe « indécis », retenue telle quelle, rien n'est écrit", () => {
      // Comportement constaté, pas une promesse : un groupe dont on ne voit
      // pas la fin est accepté — y compris quand on n'en voit pas le début.
      // L'index des images clés est celui du serveur ; c'est à lui d'être juste.
      const ts = hopeless();
      const before = Uint8Array.from(ts);
      expect(prepareEntry(ts, 0xdc, [ts.length + 1880])).toBe(ts.length + 1880);
      expect(prepareEntry(ts, 0xe6, [0])).toBe(0);
      expect(prepareEntry(new Uint8Array(0), 0xdc, [0])).toBe(0);
      expect([...ts]).toEqual([...before]);
    });

    it("groupe incomplet (pas d'image clé suivante) : retenu quand même, réparé jusqu'où il va", () => {
      const ts = packetize(0xdc, gop([I(0), P(1, [[1, 5]])]), 150);
      expect(prepareEntry(ts, 0xdc, [0])).toBe(0);
      expect(verdict(ts, 0)).toBeNull();
      // La MMCO 1 fautive a disparu : la tranche suit la fenêtre glissante.
      const nals = splitNals(elementaryStream(ts, 0xdc, 1e6));
      const s = readSps(must(nals.at(0)).data);
      const p = readPps(must(nals.at(1)).data);
      const marking = readSliceMarking(
        must(nals.at(3)).data,
        new Map([[0, p]]),
        new Map([[0, s]]),
      );
      expect(marking?.mmco).toEqual([]);
    });

    it("réécriture qui toucherait un octet d'échappement : candidate écartée, TS intact", () => {
      // ue(2²⁴ − 1) : 24 zéros, un 1, 24 zéros. Selon l'alignement (réglé ici
      // par la longueur d'une modification de liste), un `00 00 03` tombe dans
      // les MMCO : leurs positions en bits ne vaudraient plus après réécriture.
      const candidates = Array.from({ length: 64 }, (_, v) =>
        group(sps, {}, [
          I(0),
          { ...P(1, [[1, 2 ** 24 - 1]]), mods: [[0, v]] },
          I(2),
        ]),
      );
      const unsafe = candidates.filter((nals) => {
        const plan = planEntry(nals);
        return (
          plan.verdict === true &&
          plan.patches.some((p) => patchedBytes(p) === null)
        );
      });
      const safe = candidates.filter((nals) => {
        const plan = planEntry(nals);
        return (
          plan.verdict === true &&
          plan.patches.every((p) => patchedBytes(p) !== null)
        );
      });
      // Les deux cas existent parmi les 64 alignements.
      expect(unsafe.length).toBeGreaterThan(0);
      expect(safe.length).toBeGreaterThan(0);
      for (const nals of unsafe) {
        const ts = packetize(0xdc, annexB(nals.map((n) => n.data)), 150);
        const before = Uint8Array.from(ts);
        expect(prepareEntry(ts, 0xdc, [0])).toBeNull();
        expect([...ts]).toEqual([...before]);
      }
      // Témoin : le même groupe, mieux aligné, est réparé.
      const ts = packetize(
        0xdc,
        annexB(must(safe.at(0)).map((n) => n.data)),
        150,
      );
      expect(prepareEntry(ts, 0xdc, [0])).toBe(0);
      expect(verdict(ts, 0)).toBe(true);
    });
  });
});

describe("HLS — manifestes bizarres", () => {
  it("numéro du prochain segment : CRLF, lignes vides, espaces de fin, étiquettes inconnues", () => {
    const lines = [
      "#EXTM3U",
      "",
      "#EXT-X-VERSION:3",
      "#EXT-X-MEDIA-SEQUENCE:41  ",
      "",
      '#EXT-X-UNKNOWN:FOO="a,b",BAR=1',
      "#EXTINF:6.000,titre, avec des virgules",
      "ch1/a.ts",
      "",
      "#EXTINF:6,",
      "ch1/b.ts",
    ];
    expect(nextSequence(lines.join("\n"))).toBe(43);
    expect(nextSequence(lines.join("\r\n"))).toBe(43);
    expect(countSegments(lines.join("\r\n"))).toBe(2);
    expect(nextSequence(`${lines.join("\r\n")}\r\n\r\n`)).toBe(43);
  });

  it("numéro du prochain segment : ce qui n'est pas une étiquette en début de ligne ne compte pas", () => {
    const playlist = [
      "#EXTM3U",
      " #EXT-X-MEDIA-SEQUENCE:9", // espace devant : pas une étiquette
      "# #EXTINF:1,", // commentaire
      "ch1/#EXTINF:1.ts", // une URI
      "#EXTINF:4,",
      "ch1/a.ts",
    ].join("\n");
    expect(countSegments(playlist)).toBe(1);
    expect(nextSequence(playlist)).toBe(1);
  });

  it("numéro du prochain segment : numéro de séquence malformé → compté de 0 ; aucun segment → null", () => {
    for (const bad of ["-3", "1.5", "0x10", "", "douze", "12abc"]) {
      const playlist = `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:${bad}\n#EXTINF:4,\na.ts\n`;
      expect(nextSequence(playlist)).toBe(1);
    }
    expect(nextSequence("")).toBeNull();
    expect(nextSequence("\r\n\r\n")).toBeNull();
    expect(nextSequence("#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n")).toBeNull();
    expect(countSegments("")).toBe(0);
  });

  it("numéro du prochain segment : si l'étiquette est répétée, la première fait foi ; un très grand numéro ne lève pas", () => {
    const twice =
      "#EXT-X-MEDIA-SEQUENCE:5\n#EXT-X-MEDIA-SEQUENCE:900\n#EXTINF:1,\na.ts\n";
    expect(nextSequence(twice)).toBe(6);
    const huge = `#EXT-X-MEDIA-SEQUENCE:${"9".repeat(400)}\n#EXTINF:1,\na.ts\n`;
    expect(nextSequence(huge)).toBe(Infinity);
  });

  it("découpe : aucune image clé, fichier vide, image clé au-delà du fichier", () => {
    expect(planSegments([], 1000, 6000)).toEqual([
      { startByte: 0, endByte: 1000, ms: 1 },
    ]);
    expect(planSegments([], 0, 6000)).toEqual([
      { startByte: 0, endByte: 0, ms: 1 },
    ]);
    // La seule image clé assez loin est HORS du fichier (index en avance sur
    // l'écriture) : pas de segment qui commencerait après la fin.
    const idx = [
      { ms: 0, offsetBytes: 0 },
      { ms: 7000, offsetBytes: 5000 },
    ];
    expect(planSegments(idx, 4000, 6000)).toEqual([
      { startByte: 0, endByte: 4000, ms: 7000 },
    ]);
  });

  it("découpe : dernière image clé au temps 0 (débit inconnu) — durées d'au moins 1 ms, jamais NaN", () => {
    const segs = planSegments([{ ms: 0, offsetBytes: 0 }], 9999, 6000);
    expect(segs).toEqual([{ startByte: 0, endByte: 9999, ms: 1 }]);
    // Positions toutes nulles : débit nul.
    const flat = planSegments(
      [
        { ms: 1000, offsetBytes: 0 },
        { ms: 9000, offsetBytes: 0 },
      ],
      500,
      6000,
    );
    for (const s of flat) {
      expect(Number.isFinite(s.ms)).toBe(true);
      expect(s.ms).toBeGreaterThanOrEqual(1);
    }
  });

  it("manifeste VOD : aucun segment — durée cible 1, liste close", () => {
    expect(vodPlaylist([], () => "x")).toBe(
      [
        "#EXTM3U",
        "#EXT-X-VERSION:3",
        "#EXT-X-PLAYLIST-TYPE:VOD",
        "#EXT-X-TARGETDURATION:1",
        "#EXT-X-MEDIA-SEQUENCE:0",
        "#EXT-X-ENDLIST",
        "",
      ].join("\n"),
    );
  });

  it("manifeste principal : ni rendu ni variante ; variante nue ; version choisie", () => {
    expect(masterPlaylist([], [])).toBe("#EXTM3U\n#EXT-X-VERSION:3\n");
    expect(
      masterPlaylist([], [{ bandwidth: 800000, uri: "ch1/v.m3u8" }], 6),
    ).toBe(
      "#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nch1/v.m3u8\n",
    );
    // Rendu sans langue ni caractéristiques : les attributs facultatifs sont absents.
    expect(
      masterPlaylist(
        [
          {
            group: "a",
            name: "Piste 1",
            isDefault: false,
            autoselect: false,
            uri: "a.m3u8",
          },
        ],
        [],
      ),
    ).toBe(
      '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Piste 1",DEFAULT=NO,AUTOSELECT=NO,URI="a.m3u8"\n',
    );
  });

  it("où entrer : segment sans image clé, instant avant la première ou après la dernière", () => {
    const idx = [1000, 2000, 3000].map((ms) => ({ ms, offsetBytes: ms * 10 }));
    expect(entryKeys([], { startByte: 0, endByte: 100, ms: 1 }, 0)).toEqual([]);
    expect(
      entryKeys(idx, { startByte: 50000, endByte: 60000, ms: 1 }, 0),
    ).toEqual([]);
    const seg = { startByte: 0, endByte: 40000, ms: 4000 };
    // Avant la 1re image clé : aucune « dernière avant » — les suivantes, dans l'ordre.
    expect(entryKeys(idx, seg, 500)).toEqual([10000, 20000, 30000]);
    // Après la dernière : elle, puis les précédentes de la plus proche à la plus lointaine.
    expect(entryKeys(idx, seg, 99999)).toEqual([30000, 20000, 10000]);
    // Instant illisible : aucune image clé n'est « avant » ni « après ».
    expect(entryKeys(idx, seg, Number.NaN)).toEqual([]);
  });
});

describe("HLS — rendus audio d'un manifeste principal malformé", () => {
  const base = "https://media.example/ch1/master.m3u8";
  const urls = (manifest: string) =>
    parseAudioRenditions(manifest, base).map((r) => r.url);

  it("CRLF, lignes vides, attributs entre guillemets avec virgules et signes égal", () => {
    const manifest = [
      "#EXTM3U",
      "",
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Version originale, sous-titrée (A=B)",LANGUAGE="qaa",DEFAULT=YES,AUTOSELECT=YES,URI="audio/vo.m3u8?x=1,2"',
      "",
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Français",URI="audio/fr.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=1,CODECS="avc1.640028,mp4a.40.2",AUDIO="a"',
      "v.m3u8",
      "",
    ].join("\r\n");
    expect(parseAudioRenditions(manifest, base)).toEqual([
      {
        name: "Version originale, sous-titrée (A=B)",
        lang: "qaa",
        url: "https://media.example/ch1/audio/vo.m3u8?x=1,2",
        isDefault: true,
        autoselect: true,
      },
      {
        name: "Français",
        lang: "und",
        url: "https://media.example/ch1/audio/fr.m3u8",
        isDefault: false,
        autoselect: false,
      },
    ]);
  });

  it("lignes écartées : autre type, sans URI, URI vide, étiquette voisine, espace devant", () => {
    const manifest = [
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="fr",URI="s.m3u8"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="mêlé à la vidéo"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="vide",URI=""',
      '#EXT-X-MEDIA-FOO:TYPE=AUDIO,URI="x.m3u8"',
      ' #EXT-X-MEDIA:TYPE=AUDIO,URI="y.m3u8"',
      "#EXT-X-MEDIA:",
      "#EXT-X-MEDIA:,,,===,",
      '#EXT-X-MEDIA:type=AUDIO,uri="z.m3u8"',
    ].join("\n");
    expect(urls(manifest)).toEqual([]);
    expect(urls("")).toEqual([]);
    expect(urls("\r\n\r\n\r\n")).toEqual([]);
  });

  it("sans LANGUAGE ni NAME : « und », et le nom reprend la langue", () => {
    expect(
      parseAudioRenditions('#EXT-X-MEDIA:TYPE=AUDIO,URI="a.m3u8"', base),
    ).toEqual([
      {
        name: "und",
        lang: "und",
        url: "https://media.example/ch1/a.m3u8",
        isDefault: false,
        autoselect: false,
      },
    ]);
    expect(
      parseAudioRenditions(
        '#EXT-X-MEDIA:TYPE=AUDIO,LANGUAGE="en",URI="/abs/a.m3u8"',
        base,
      ),
    ).toMatchObject([
      { name: "en", lang: "en", url: "https://media.example/abs/a.m3u8" },
    ]);
  });

  it("attribut répété : le dernier fait foi ; URI absolue gardée telle quelle", () => {
    expect(
      urls(
        '#EXT-X-MEDIA:TYPE=AUDIO,URI="a.m3u8",URI="https://cdn.media.example/b.m3u8"',
      ),
    ).toEqual(["https://cdn.media.example/b.m3u8"]);
  });

  it("guillemet jamais refermé : la ligne est lue sans exception", () => {
    expect(() =>
      parseAudioRenditions(
        '#EXT-X-MEDIA:TYPE=AUDIO,NAME="abc,URI=a.m3u8',
        base,
      ),
    ).not.toThrow();
  });

  // Le coût suit la longueur de la ligne : l'ancienne recherche demandait des
  // minutes sur celle-ci, et gelait la page.
  it("ligne piégée, 800 000 tirets ou signes égal : lue d'une traite", () => {
    for (const trap of ["-", "="]) {
      const manifest = [
        `#EXT-X-MEDIA:${trap.repeat(800_000)}`,
        '#EXT-X-MEDIA:TYPE=AUDIO,URI="a.m3u8"',
      ].join("\n");
      expect(urls(manifest)).toEqual(["https://media.example/ch1/a.m3u8"]);
    }
  });

  // DÉFAUT corrigé le 2026-12-06 : l'URI d'un rendu vient de l'extérieur, et
  // `new URL()` lève `TypeError: Invalid URL` sur une URI malformée — un seul
  // rendu faux faisait perdre TOUS les rendus du manifeste.
  it("URI de rendu malformée : le rendu est écarté, pas d'exception", () => {
    const manifest = [
      '#EXT-X-MEDIA:TYPE=AUDIO,NAME="cassé",URI="https://[::1"',
      '#EXT-X-MEDIA:TYPE=AUDIO,NAME="bon",URI="a.m3u8"',
    ].join("\n");
    expect(urls(manifest)).toEqual(["https://media.example/ch1/a.m3u8"]);
  });
});

describe("PAFF — init.mp4 malformé", () => {
  const interlaced = spsNal({
    profile: HIGH,
    frameNumBits: 5,
    pocType: 0,
    pocBits: 6,
    frameMbsOnly: false,
  });

  it("piste lue : avc1 ou avc3, tkhd en version 0 ou 1, préfixe de NAL de 1, 2 ou 4 octets", () => {
    const expected: IPaffTrack = {
      trackId: 7,
      nalLengthSize: 2,
      frameNumBits: 5,
      separateColourPlane: false,
      pocType: 0,
      pocBits: 6,
      defaultDurationTicks: 1800,
      defaultSize: 33,
      defaultFlags: 0x01010000,
    };
    for (const entry of ["avc1", "avc3"])
      for (const tkhdVersion of [0, 1])
        expect(
          readPaffTrack(
            initSegment({
              sps: interlaced,
              trackId: 7,
              nalLengthSize: 2,
              entry,
              tkhdVersion,
              trex: [1800, 33, 0x01010000],
            }),
          ),
        ).toEqual(expected);
    for (const nalLengthSize of [1, 4])
      expect(
        readPaffTrack(initSegment({ sps: interlaced, nalLengthSize }))
          ?.nalLengthSize,
      ).toBe(nalLengthSize);
  });

  it("sans `mvex`, ou `trex` d'une autre piste : valeurs par défaut à 0", () => {
    for (const init of [
      initSegment({ sps: interlaced }),
      initSegment({ sps: interlaced, trex: [9, 9, 9], trexTrack: 2 }),
    ])
      expect(readPaffTrack(init)).toMatchObject({
        trackId: 1,
        defaultDurationTicks: 0,
        defaultSize: 0,
        defaultFlags: 0,
      });
  });

  it("rien à réassembler : progressif, autre codec, aucun SPS, SPS tronqué, SPS hors norme", () => {
    expect(readPaffTrack(initSegment({ sps: spsNal() }))).toBeNull();
    expect(
      readPaffTrack(initSegment({ sps: interlaced, entry: "hvc1" })),
    ).toBeNull();
    expect(
      readPaffTrack(initSegment({ sps: interlaced, spsCount: 0 })),
    ).toBeNull();
    expect(
      readPaffTrack(initSegment({ sps: interlaced.subarray(0, 4) })),
    ).toBeNull();
    const absurd = spsNal({ frameNumBits: 40, frameMbsOnly: false });
    expect(readPaffTrack(initSegment({ sps: absurd }))).toBeNull();
  });

  it("boîtes absentes à chaque étage : null", () => {
    const stsd = box("stsd", u32(0), u32(0));
    const trak = (...inside: Uint8Array[]) => box("trak", ...inside);
    const tkhd = box("tkhd", new Uint8Array(20));
    for (const moov of [
      box("moov"),
      box("moov", trak()),
      box("moov", trak(tkhd)),
      box("moov", trak(tkhd, box("mdia"))),
      box("moov", trak(tkhd, box("mdia", box("minf")))),
      box("moov", trak(tkhd, box("mdia", box("minf", box("stbl"))))),
      box("moov", trak(tkhd, box("mdia", box("minf", box("stbl", stsd))))),
      box("moov", trak(box("mdia", box("minf", box("stbl", stsd))))),
      // Entrée `avc1` trop courte pour contenir un `avcC`.
      box(
        "moov",
        trak(
          tkhd,
          box(
            "mdia",
            box(
              "minf",
              box("stbl", box("stsd", u32(0), u32(1), box("avc1", [1, 2]))),
            ),
          ),
        ),
      ),
    ])
      expect(readPaffTrack(moov)).toBeNull();
    expect(readPaffTrack(new Uint8Array(0))).toBeNull();
    expect(readPaffTrack(box("free", [1, 2, 3]))).toBeNull();
  });

  it("avcC vide en toute fin de fichier : aucun SPS, null", () => {
    const entry = box("avc1", new Uint8Array(78), box("avcC"));
    const init = box(
      "moov",
      box(
        "trak",
        box("tkhd", new Uint8Array(20)),
        box(
          "mdia",
          box("minf", box("stbl", box("stsd", u32(0), u32(1), entry))),
        ),
      ),
    );
    expect(readPaffTrack(init)).toBeNull();
  });

  it("tailles de boîte qui mentent : trop petite, trop grande, sur 64 bits, « jusqu'à la fin »", () => {
    const init = initSegment({ sps: interlaced, trex: [1, 2, 3] });
    const moov = 12; // après `ftyp` (12 octets)
    const withSize = (size: number[]) => {
      const out = Uint8Array.from(init);
      out.set(size, moov);
      return out;
    };
    // Taille < 8, taille au-delà du fichier : la boîte n'est pas retenue.
    for (const size of [u32(4), u32(7), u32(init.length), u32(0xffffffff)])
      expect(readPaffTrack(withSize(size))).toBeNull();
    // Taille 0 : la boîte va jusqu'à la fin du fichier (§4.2) — lue.
    expect(readPaffTrack(withSize(u32(0)))?.trackId).toBe(1);
    // Taille 1 : la vraie taille suit sur 64 bits.
    const body = init.subarray(moov + 8);
    const wide = (size: number) =>
      concat([
        init.subarray(0, moov),
        Uint8Array.from([...u32(1), 0x6d, 0x6f, 0x6f, 0x76]),
        Uint8Array.from([...u32(0), ...u32(size)]),
        body,
      ]);
    expect(readPaffTrack(wide(16 + body.length))?.trackId).toBe(1);
    // … qui ment elle aussi (trop petite ; au-delà de 2⁵³), ou qui est coupée.
    expect(readPaffTrack(wide(8))).toBeNull();
    expect(readPaffTrack(wide(0xffffffff))).toBeNull();
    const beyond = wide(16 + body.length);
    beyond.set([0xff, 0xff, 0xff, 0xff], moov + 8);
    expect(readPaffTrack(beyond)).toBeNull();
    expect(
      readPaffTrack(wide(16 + body.length).subarray(0, moov + 12)),
    ).toBeNull();
  });

  it("init tronqué, à chaque longueur : null, jamais d'exception", () => {
    const init = initSegment({ sps: interlaced, trex: [1, 2, 3] });
    for (let n = 0; n < init.length; n++) {
      const track = readPaffTrack(init.subarray(0, n));
      // Le `mvex` est facultatif : coupé, la piste se lit sans lui.
      if (track !== null) expect(track.trackId).toBe(1);
    }
    expect(readPaffTrack(init.subarray(0, 300))).toBeNull();
  });
});

describe("PAFF — en-tête de tranche d'un échantillon malformé", () => {
  const track = (more: Partial<IPaffTrack> = {}): IPaffTrack => ({
    trackId: 1,
    nalLengthSize: 4,
    frameNumBits: 5,
    separateColourPlane: false,
    pocType: 0,
    pocBits: 6,
    defaultDurationTicks: 0,
    defaultSize: 0,
    defaultFlags: 0,
    ...more,
  });
  const sps: ISpsSpec = {
    profile: HIGH,
    frameNumBits: 5,
    pocType: 0,
    pocBits: 6,
    frameMbsOnly: false,
  };
  const aud = Uint8Array.of(0x09, 0xf0);
  const slice = (spec: Partial<ISliceSpec>, s: ISpsSpec = sps) =>
    sliceNal(s, {}, { type: SLICE_P, frameNum: 19, poc: 37, ...spec });

  it("préfixes de 1, 2 et 4 octets ; NAL d'avant la tranche sautés", () => {
    for (const nalLengthSize of [1, 2, 4]) {
      const s = sample([aud, slice({ field: "bottom" })], nalLengthSize);
      expect(readSliceInfo(s, track({ nalLengthSize }))).toEqual({
        frameNum: 19,
        field: true,
        bottom: true,
        poc: 37,
      });
    }
  });

  it("trame haute, image entière, tranche IDR, plans de couleur séparés, compteur absent", () => {
    expect(readSliceInfo(sample([slice({ field: "top" })]), track())).toEqual({
      frameNum: 19,
      field: true,
      bottom: false,
      poc: 37,
    });
    expect(readSliceInfo(sample([slice({})]), track())).toEqual({
      frameNum: 19,
      field: false,
      bottom: false,
      poc: 37,
    });
    const idr = slice({ type: SLICE_I, idr: true, field: "top" });
    expect(readSliceInfo(sample([idr]), track())?.poc).toBe(37);
    const separate: ISpsSpec = { ...sps, chroma: 3, separate: true };
    expect(
      readSliceInfo(
        sample([slice({ field: "bottom" }, separate)]),
        track({ separateColourPlane: true }),
      ),
    ).toEqual({ frameNum: 19, field: true, bottom: true, poc: 37 });
    const noPoc: ISpsSpec = { ...sps, pocType: 2 };
    expect(
      readSliceInfo(
        sample([slice({ field: "top" }, noPoc)]),
        track({ pocType: 2, pocBits: 0 }),
      ),
    ).toEqual({ frameNum: 19, field: true, bottom: false, poc: null });
  });

  it("illisible → null : vide, sans tranche, longueur nulle, longueur qui déborde, tranche coupée", () => {
    const whole = sample([aud, slice({ field: "top" })]);
    expect(readSliceInfo(new Uint8Array(0), track())).toBeNull();
    expect(readSliceInfo(Uint8Array.of(0, 0, 0), track())).toBeNull();
    expect(readSliceInfo(sample([aud, aud]), track())).toBeNull();
    expect(
      readSliceInfo(Uint8Array.of(0, 0, 0, 0, 0x41, 1), track()),
    ).toBeNull();
    expect(
      readSliceInfo(Uint8Array.of(0, 0, 0, 9, 0x41, 1), track()),
    ).toBeNull();
    expect(
      readSliceInfo(Uint8Array.of(0xff, 0xff, 0xff, 0xff, 0x41), track()),
    ).toBeNull();
    // Tranche dont la longueur annoncée est juste, mais l'en-tête coupé.
    expect(
      readSliceInfo(sample([Uint8Array.of(0x41, 0x80)]), track()),
    ).toBeNull();
    // À chaque troncature de l'échantillon : jamais d'exception.
    for (let n = 0; n < whole.length; n++)
      expect(readSliceInfo(whole.subarray(0, n), track())).toBeNull();
  });

  it("appariement : un en-tête illisible n'apparie rien ; sans compteur, la parité et frame_num suffisent", () => {
    const top = { frameNum: 4, field: true, bottom: false, poc: null };
    const bottom = { frameNum: 4, field: true, bottom: true, poc: null };
    expect(isFieldPair(null, bottom, track())).toBe(false);
    expect(isFieldPair(top, null, track())).toBe(false);
    expect(isFieldPair(top, bottom, track())).toBe(true);
    expect(isFieldPair(top, { ...bottom, poc: 9 }, track())).toBe(true);
    expect(isFieldPair(top, { ...bottom, frameNum: 5 }, track())).toBe(false);
    // Compteurs voisins à travers le retour à zéro (6 bits : 63 → 0).
    expect(
      isFieldPair({ ...top, poc: 63 }, { ...bottom, poc: 0 }, track()),
    ).toBe(true);
    expect(
      isFieldPair({ ...top, poc: 0 }, { ...bottom, poc: 63 }, track()),
    ).toBe(true);
    expect(
      isFieldPair({ ...top, poc: 10 }, { ...bottom, poc: 12 }, track()),
    ).toBe(false);
  });

  it("instants d'affichage : trop peu d'échantillons, compteur absent ou illisible → instants d'origine", () => {
    const info = (poc: number | null, field = true) => ({
      frameNum: 0,
      field,
      bottom: false,
      poc,
    });
    const times = [0, 99, 40, 60, 80];
    const d = [20, 20, 20, 20, 20];
    const all = [0, 1, 2, 3, 4].map((p) => info(p));
    // Témoin : la droite est suivie.
    expect(fieldPresentationTimes(times, all, d, track())).toEqual([
      0, 20, 40, 60, 80,
    ]);
    expect(
      fieldPresentationTimes(times, all, d, track({ pocType: 2 })),
    ).toEqual(times);
    expect(
      fieldPresentationTimes(times.slice(0, 3), all.slice(0, 3), d, track()),
    ).toEqual(times.slice(0, 3));
    expect(fieldPresentationTimes([], [], [], track())).toEqual([]);
    // Moins de 4 échantillons à compteur lisible (images entières, illisibles).
    const few = [info(0), null, info(2, false), info(3), info(4)];
    expect(fieldPresentationTimes(times, few, d, track())).toEqual(times);
    // 4 lisibles sur 5 : l'illisible garde son instant, les autres suivent la droite.
    const one = [info(0), null, info(2), info(3), info(4)];
    expect(fieldPresentationTimes(times, one, d, track())).toEqual([
      0, 99, 40, 60, 80,
    ]);
    // Le résultat est une copie : `times` n'est jamais rendu lui-même.
    expect(fieldPresentationTimes(times, [], d, track())).not.toBe(times);
  });
});

describe("PAFF — segment (moof/trun) malformé", () => {
  const sps: ISpsSpec = {
    profile: HIGH,
    frameNumBits: 5,
    pocType: 0,
    pocBits: 6,
    frameMbsOnly: false,
  };
  const init = initSegment({
    sps: spsNal(sps),
    trex: [20, 0, 0x01010000],
  });
  const track = must(readPaffTrack(init));

  /** 8 trames : 4 images, haute puis basse, compteur d'ordre 0 à 7. */
  const fields = Array.from({ length: 8 }, (_, i) =>
    sample([
      Uint8Array.of(0x09, 0xf0),
      sliceNal(
        sps,
        {},
        {
          type: i < 2 ? SLICE_I : SLICE_P,
          frameNum: i >> 1,
          field: i % 2 === 0 ? "top" : "bottom",
          poc: i,
          tail: [0xc0 | i, 0x55],
        },
      ),
    ]),
  );
  const fieldSize = must(fields.at(0)).length;
  const AUDIO = [0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6];

  interface IFragment {
    /** Drapeaux du `tfhd` vidéo, et ses champs facultatifs (dans l'ordre). */
    tfhdFlags?: number;
    tfhdFields?: number[];
    /** Piste nommée par le `tfhd` vidéo. */
    trackId?: number;
    trunVersion?: number;
    trunFlags?: number;
    /** Nombre d'échantillons ANNONCÉ (défaut : le vrai). */
    count?: number;
    firstFlags?: number;
    /** Champs par échantillon, dans l'ordre des drapeaux. */
    perSample?: (i: number) => number[];
    /** Piste audio : avant ou après la piste vidéo dans le `moof`. */
    audio?: "before" | "after" | "no-offset";
    /** Un `sidx` devant le `moof` : sa version, son nombre de références. */
    sidx?: { version: number; refs: number };
    /** `mdat` : en-tête ordinaire, taille sur 64 bits, ou taille 0. */
    mdat?: "plain" | "large" | "open";
    /** Écart ajouté à l'adresse de données du `trun` vidéo. */
    dataShift?: number;
    /** Boîtes `trun` vidéo en plus (identiques). */
    extraRuns?: number;
    omitTfhd?: boolean;
    /** Une boîte de plus dans le `traf` vidéo, juste derrière le `trun`. */
    after?: Uint8Array;
    samples?: Uint8Array[];
  }

  /** Un segment : [`sidx`], `moof` (`mfhd`, `traf`…), `mdat`. */
  function fragment(spec: IFragment = {}) {
    const samples = spec.samples ?? fields;
    const trunFlags = spec.trunFlags ?? 0x000701; // adresse, durée, taille, drapeaux
    const perSample =
      spec.perSample ??
      ((i: number) => [20, must(samples.at(i)).length, 0x01010000]);
    const mdatHeader = spec.mdat === "large" ? 16 : 8;
    const build = (moofSize: number) => {
      const videoAt = moofSize + mdatHeader + (spec.dataShift ?? 0);
      const audioAt =
        moofSize + mdatHeader + samples.reduce((a, s) => a + s.length, 0);
      const trun = box(
        "trun",
        u32((spec.trunVersion ?? 0) * 2 ** 24 + trunFlags),
        u32(spec.count ?? samples.length),
        (trunFlags & 1) === 0 ? [] : u32(videoAt),
        spec.firstFlags === undefined ? [] : u32(spec.firstFlags),
        ...samples.flatMap((_, i) => perSample(i).map((v) => u32(v >>> 0))),
      );
      const tfhd = box(
        "tfhd",
        u32(spec.tfhdFlags ?? 0x020000),
        u32(spec.trackId ?? 1),
        ...(spec.tfhdFields ?? []).map(u32),
      );
      const video = box(
        "traf",
        ...(spec.omitTfhd === true ? [] : [tfhd]),
        box("tfdt", u32(0), u32(0)),
        trun,
        ...Array.from({ length: spec.extraRuns ?? 0 }, () => trun),
        ...(spec.after === undefined ? [] : [spec.after]),
      );
      const audio = box(
        "traf",
        box("tfhd", u32(0x020000), u32(2)),
        spec.audio === "no-offset"
          ? box("trun", u32(0x000200), u32(1), u32(AUDIO.length))
          : box("trun", u32(0x000201), u32(1), u32(audioAt), u32(AUDIO.length)),
      );
      return box(
        "moof",
        box("mfhd", u32(0), u32(1)),
        ...(spec.audio === "before" ? [audio] : []),
        video,
        ...(spec.audio === "after" || spec.audio === "no-offset"
          ? [audio]
          : []),
      );
    };
    const moof = build(build(0).length);
    const data = concat([...samples, Uint8Array.from(AUDIO)]);
    const mdat =
      spec.mdat === "large"
        ? concat([
            Uint8Array.from([...u32(1), 0x6d, 0x64, 0x61, 0x74]),
            Uint8Array.from([...u32(0), ...u32(16 + data.length)]),
            data,
          ])
        : spec.mdat === "open"
          ? concat([Uint8Array.from([...u32(0), 0x6d, 0x64, 0x61, 0x74]), data])
          : box("mdat", data);
    const sidx =
      spec.sidx === undefined
        ? new Uint8Array(0)
        : box(
            "sidx",
            [spec.sidx.version, 0, 0, 0],
            u32(1),
            u32(90000),
            // Temps et décalage : 32 bits chacun en version 0, 64 en version 1.
            new Uint8Array(spec.sidx.version === 0 ? 8 : 16),
            [0, 0, spec.sidx.refs >> 8, spec.sidx.refs & 0xff],
            ...Array.from({ length: spec.sidx.refs }, () => [
              ...u32(moof.length + mdat.length),
              ...u32(160),
              ...u32(0x90000000),
            ]),
          );
    return {
      segment: concat([
        box("styp", [0x6d, 0x73, 0x64, 0x68]),
        sidx,
        moof,
        mdat,
      ]),
      moofAt: 12 + sidx.length,
      moofSize: moof.length,
      sidxAt: 12,
      data,
    };
  }

  /** Relit le segment réécrit, indépendamment du module. */
  function reread(segment: Uint8Array) {
    const dv = new DataView(
      segment.buffer,
      segment.byteOffset,
      segment.byteLength,
    );
    const type = (at: number) =>
      String.fromCharCode(...segment.subarray(at + 4, at + 8));
    const children = (from: number, to: number) => {
      const out: { type: string; start: number; end: number }[] = [];
      for (let at = from; at + 8 <= to;) {
        const size = dv.getUint32(at);
        if (size < 8) break;
        out.push({ type: type(at), start: at, end: at + size });
        at += size;
      }
      return out;
    };
    const top = children(0, segment.length);
    const moof = must(top.find((b) => b.type === "moof"));
    const trafs = children(moof.start + 8, moof.end).filter(
      (b) => b.type === "traf",
    );
    const runs = trafs.map((traf) => {
      const inside = children(traf.start + 8, traf.end);
      const tfhd = must(inside.find((b) => b.type === "tfhd"));
      const trun = must(inside.find((b) => b.type === "trun"));
      return {
        trackId: dv.getUint32(tfhd.start + 12),
        word: dv.getUint32(trun.start + 8),
        count: dv.getUint32(trun.start + 12),
        dataAt: moof.start + dv.getInt32(trun.start + 16),
        at: trun.start + 20,
        end: trun.end,
        trafEnd: traf.end,
      };
    });
    const video = must(runs.find((r) => r.trackId === 1));
    const samples = Array.from({ length: video.count }, (_, i) => ({
      duration: dv.getUint32(video.at + i * 16),
      size: dv.getUint32(video.at + i * 16 + 4),
      flags: dv.getUint32(video.at + i * 16 + 8),
      offset: dv.getInt32(video.at + i * 16 + 12),
    }));
    return {
      dv,
      top,
      moof,
      runs,
      video,
      samples,
      audio: runs.find((r) => r.trackId === 2),
    };
  }

  it("témoin : 8 trames deviennent 4 images, octets du mdat intacts, boîtes cohérentes", () => {
    const { segment, data } = fragment({ audio: "after" });
    const merged = must(mergePaffSegment(track, segment));
    const r = reread(merged);
    expect(r.video.word).toBe(0x01000f01);
    expect(r.samples).toEqual(
      Array.from({ length: 4 }, () => ({
        duration: 40,
        size: 2 * fieldSize,
        flags: 0x01010000,
        offset: 0,
      })),
    );
    // Le `trun` finit avec sa table, le `traf` avec son `trun`, le `moof` sur le `mdat`.
    expect(r.video.end).toBe(r.video.at + 4 * 16);
    expect(r.video.trafEnd).toBe(r.video.end);
    expect(r.top.map((b) => b.type)).toEqual(["styp", "moof", "mdat"]);
    expect(r.top.at(-1)?.end).toBe(merged.length);
    // Les adresses de données suivent le `moof` qui a rétréci.
    expect([
      ...merged.subarray(r.video.dataAt, r.video.dataAt + data.length),
    ]).toEqual([...data]);
    const audio = must(r.audio);
    expect([...merged.subarray(audio.dataAt, audio.dataAt + 6)]).toEqual(AUDIO);
    expect(paffMerge(init, segment)).toEqual(merged);
    // Déjà réassemblé : plus rien à fusionner.
    expect(mergePaffSegment(track, merged)).toBeNull();
  });

  it("piste audio AVANT la vidéo dans le moof : son adresse de données suit aussi", () => {
    const { segment } = fragment({ audio: "before" });
    const merged = must(mergePaffSegment(track, segment));
    const audio = must(reread(merged).audio);
    expect([...merged.subarray(audio.dataAt, audio.dataAt + 6)]).toEqual(AUDIO);
  });

  it("piste audio dont le trun n'a pas d'adresse de données : laissée telle quelle", () => {
    const { segment } = fragment({ audio: "no-offset" });
    const merged = must(mergePaffSegment(track, segment));
    const r = reread(merged);
    const audio = must(r.runs.find((x) => x.trackId === 2));
    expect(audio.word).toBe(0x000200);
    // Son 1er champ par échantillon (la taille) n'a pas été pris pour une adresse.
    expect(r.dv.getUint32(audio.at - 4)).toBe(AUDIO.length);
  });

  it("valeurs par défaut : celles du tfhd passent devant celles du trex", () => {
    // `tfhd` : description (sautée), durée 25, taille, drapeaux ; `trun` : adresse seule.
    const { segment } = fragment({
      tfhdFlags: 0x02003a,
      tfhdFields: [1, 25, fieldSize, 0x02000000],
      trunFlags: 0x000001,
      perSample: () => [],
    });
    expect(reread(must(mergePaffSegment(track, segment))).samples).toEqual(
      Array.from({ length: 4 }, () => ({
        duration: 50,
        size: 2 * fieldSize,
        flags: 0x02000000,
        offset: 0,
      })),
    );
    // Rien dans le `tfhd` : durée et drapeaux du `trex`, taille du `trun`.
    const fromTrex = fragment({
      trunFlags: 0x000201,
      perSample: () => [fieldSize],
    });
    expect(
      reread(must(mergePaffSegment(track, fromTrex.segment))).samples.at(0),
    ).toEqual({
      duration: 40,
      size: 2 * fieldSize,
      flags: 0x01010000,
      offset: 0,
    });
  });

  it("drapeaux du 1er échantillon (first_sample_flags) : ceux de la 1re image seulement", () => {
    const { segment } = fragment({
      trunFlags: 0x000305,
      firstFlags: 0x02000000,
      perSample: () => [20, fieldSize],
    });
    const flags = reread(must(mergePaffSegment(track, segment))).samples.map(
      (s) => s.flags,
    );
    expect(flags).toEqual([0x02000000, 0x01010000, 0x01010000, 0x01010000]);
  });

  it("drapeaux par échantillon : ils priment sur first_sample_flags ; l'image garde ceux de sa 1re trame", () => {
    const { segment } = fragment({
      trunFlags: 0x000705,
      firstFlags: 0x0badf00d,
      perSample: (i) => [20, fieldSize, 0x100 + i],
    });
    const flags = reread(must(mergePaffSegment(track, segment))).samples.map(
      (s) => s.flags,
    );
    expect(flags).toEqual([0x100, 0x102, 0x104, 0x106]);
  });

  it("décalages de composition : non signés en version 0, signés en version 1", () => {
    // Tous les échantillons décalés de 60 : l'image garde ce décalage.
    const v0 = fragment({
      trunFlags: 0x000b01,
      perSample: () => [20, fieldSize, 60],
    });
    expect(
      reread(must(mergePaffSegment(track, v0.segment))).samples.map(
        (s) => s.offset,
      ),
    ).toEqual([60, 60, 60, 60]);
    // Version 1, décalage −20 : relu signé, récrit signé.
    const v1 = fragment({
      trunVersion: 1,
      trunFlags: 0x000b01,
      perSample: () => [20, fieldSize, -20],
    });
    expect(
      reread(must(mergePaffSegment(track, v1.segment))).samples.map(
        (s) => s.offset,
      ),
    ).toEqual([-20, -20, -20, -20]);
  });

  it("un instant faux (ffmpeg, autour d'une image clé) est remis sur la droite du compteur d'ordre", () => {
    // La 2e trame annoncée 500 unités trop tard : l'image part quand même à 0.
    const { segment } = fragment({
      trunVersion: 1,
      trunFlags: 0x000b01,
      perSample: (i) => [20, fieldSize, i === 1 ? 500 : 0],
    });
    expect(
      reread(must(mergePaffSegment(track, segment))).samples.map(
        (s) => s.offset,
      ),
    ).toEqual([0, 0, 0, 0]);
  });

  it("sidx devant le moof : la taille référencée suit (versions 0 et 1) ; plusieurs références : intact", () => {
    for (const version of [0, 1]) {
      const { segment, sidxAt } = fragment({ sidx: { version, refs: 1 } });
      const merged = must(mergePaffSegment(track, segment));
      const delta = merged.length - segment.length;
      expect(delta).not.toBe(0);
      const ref = sidxAt + 8 + (version === 0 ? 20 : 28) + 4;
      const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset);
      const r = reread(merged);
      const mdat = must(r.top.at(-1));
      expect(dv(merged).getUint32(ref)).toBe(mdat.end - r.moof.start);
      expect(dv(merged).getUint32(ref)).toBe(
        dv(segment).getUint32(ref) + delta,
      );
      // Le reste de la référence (durée, drapeaux SAP) n'a pas bougé.
      expect([...merged.subarray(ref + 4, ref + 12)]).toEqual([
        ...segment.subarray(ref + 4, ref + 12),
      ]);
    }
    const two = fragment({ sidx: { version: 0, refs: 2 } });
    const merged = must(mergePaffSegment(track, two.segment));
    expect([...merged.subarray(0, two.moofAt)]).toEqual([
      ...two.segment.subarray(0, two.moofAt),
    ]);
  });

  it("sidx APRÈS le moof : ignoré", () => {
    const { segment } = fragment();
    const late = concat([
      segment,
      box("sidx", [0, 0, 0, 0], new Uint8Array(40)),
    ]);
    const merged = must(mergePaffSegment(track, late));
    expect([...merged.subarray(-48)]).toEqual([...late.subarray(-48)]);
  });

  // DÉFAUT corrigé : un `sidx` trop court pour porter une référence était lu
  // au-delà de sa fin — et, si les octets de la boîte SUIVANTE annonçaient
  // « une référence », 4 d'entre eux étaient réécrits.
  it("sidx trop court pour une référence : rien n'est écrit hors de lui", () => {
    const { segment } = fragment();
    // Derrière un `sidx` de 12 octets, une boîte dont le contenu, lu comme la
    // suite du `sidx`, dit : 1 référence, de taille 0x100.
    const bait = box("free", new Uint8Array(10), [0, 1], [0, 0, 1, 0]);
    const short = concat([box("sidx", [0, 0, 0, 0]), bait, segment]);
    const merged = must(mergePaffSegment(track, short));
    expect(merged.length).not.toBe(short.length);
    const head = 12 + bait.length;
    expect([...merged.subarray(0, head)]).toEqual([...short.subarray(0, head)]);
  });

  it("mdat à taille sur 64 bits, ou « jusqu'à la fin du fichier » : fusionné pareil", () => {
    for (const mdat of ["large", "open"] as const) {
      const { segment, data } = fragment({ mdat });
      const merged = must(mergePaffSegment(track, segment));
      const r = reread(merged);
      expect(r.samples.length).toBe(4);
      expect([
        ...merged.subarray(r.video.dataAt, r.video.dataAt + data.length),
      ]).toEqual([...data]);
    }
  });

  describe("formes refusées : null, le segment est servi tel quel", () => {
    const refused: [string, () => Uint8Array][] = [
      ["segment vide", () => new Uint8Array(0)],
      ["pas de moof", () => box("mdat", [1, 2, 3])],
      [
        "deux moof",
        () => concat([fragment().segment, fragment().segment.subarray(12)]),
      ],
      ["moof vide", () => concat([box("moof"), box("mdat", [1, 2, 3])])],
      ["traf sans tfhd", () => fragment({ omitTfhd: true }).segment],
      [
        "adresses absolues (base-data-offset)",
        () => fragment({ tfhdFlags: 0x000001, tfhdFields: [0, 0] }).segment,
      ],
      [
        "aucune piste vidéo (autre track_ID)",
        () => fragment({ trackId: 9 }).segment,
      ],
      ["deux trun pour la vidéo", () => fragment({ extraRuns: 1 }).segment],
      [
        "trun sans adresse de données",
        () => fragment({ trunFlags: 0x000300 }).segment,
      ],
      [
        "échantillons qui débordent du segment",
        () => fragment({ dataShift: 40 }).segment,
      ],
      [
        "adresse de données négative, loin devant le segment",
        () => fragment({ dataShift: -100000 }).segment,
      ],
      [
        "nombre d'échantillons annoncé plus grand que la table",
        () => fragment({ count: 9 }).segment,
      ],
      [
        "nombre d'échantillons annoncé : 2³² − 1, table par échantillon",
        () => fragment({ count: 0xffffffff }).segment,
      ],
      [
        "images entières (rien à fusionner)",
        () =>
          fragment({
            samples: Array.from({ length: 6 }, (_, i) =>
              sample([
                sliceNal(sps, {}, { type: SLICE_P, frameNum: i, poc: 2 * i }),
              ]),
            ),
          }).segment,
      ],
      [
        "trames de même parité, ou d'images différentes",
        () =>
          fragment({
            samples: Array.from({ length: 6 }, (_, i) =>
              sample([
                sliceNal(
                  sps,
                  {},
                  {
                    type: SLICE_P,
                    frameNum: i,
                    field: "top",
                    poc: 2 * i,
                  },
                ),
              ]),
            ),
          }).segment,
      ],
      [
        "échantillons illisibles (octets quelconques)",
        () =>
          fragment({
            samples: Array.from({ length: 6 }, () =>
              Uint8Array.of(0, 0, 0, 2, 0x06, 0x80),
            ),
          }).segment,
      ],
      ["aucun échantillon", () => fragment({ samples: [] }).segment],
    ];
    it.each(refused)("%s", (_label, make) => {
      const segment = make();
      const before = Uint8Array.from(segment);
      expect(mergePaffSegment(track, segment)).toBeNull();
      expect([...segment]).toEqual([...before]);
    });

    it("tfhd tronqué (champs annoncés, absents) : jamais d'exception", () => {
      const { segment } = fragment({ tfhdFlags: 0x020038, tfhdFields: [] });
      // Les champs lus débordent sur la boîte suivante : pas d'exception, et
      // un segment incohérent n'est pas fusionné à l'aveugle.
      expect(() => mergePaffSegment(track, segment)).not.toThrow();
    });
  });

  // DÉFAUT corrigé : un `trun` sans champ par échantillon (tout par défaut)
  // et qui annonce 2³² − 1 échantillons faisait allouer un objet par
  // échantillon annoncé — des milliards — avant le premier contrôle : le
  // processus tournait des minutes, puis mourait de mémoire. 20 octets venus
  // de l'extérieur y suffisaient.
  it("trun sans table qui annonce 2³² − 1 échantillons : null tout de suite", () => {
    for (const size of [0, fieldSize]) {
      const { segment } = fragment({
        tfhdFlags: 0x020010,
        tfhdFields: [size],
        trunFlags: 0x000001,
        perSample: () => [],
        count: 0xffffffff,
      });
      expect(mergePaffSegment(track, segment)).toBeNull();
    }
  });

  it("table annoncée plus longue que le trun : la boîte voisine n'est pas lue comme un échantillon", () => {
    // Derrière le `trun`, 16 octets qui, lus comme un 9e échantillon, sont
    // plausibles : durée 16, taille 2, drapeaux 0 — et ses 2 octets existent
    // dans le `mdat` (le début de l'audio).
    const neighbour = Uint8Array.from([
      ...u32(16),
      ...u32(2),
      ...u32(0),
      ...u32(0),
    ]);
    const { segment } = fragment({
      count: 9,
      after: neighbour,
      audio: "after",
    });
    expect(mergePaffSegment(track, segment)).toBeNull();
    // Témoin : avec le vrai nombre, la même boîte voisine ne gêne pas.
    const honest = fragment({ after: neighbour, audio: "after" });
    expect(
      reread(must(mergePaffSegment(track, honest.segment))).samples.length,
    ).toBe(4);
  });

  it("témoin du précédent : le même trun, honnête, est fusionné", () => {
    const { segment } = fragment({
      tfhdFlags: 0x020010,
      tfhdFields: [fieldSize],
      trunFlags: 0x000001,
      perSample: () => [],
    });
    expect(reread(must(mergePaffSegment(track, segment))).samples.length).toBe(
      4,
    );
  });

  it("segment tronqué, à chaque longueur : jamais d'exception ; fusionné seulement si toute la vidéo est là", () => {
    const { segment, moofAt, moofSize } = fragment({
      audio: "after",
      sidx: { version: 0, refs: 1 },
    });
    const delta =
      must(mergePaffSegment(track, segment)).length - segment.length;
    // Fin des échantillons vidéo : en-tête du `mdat`, puis les 8 trames.
    const videoEnd = moofAt + moofSize + 8 + 8 * fieldSize;
    for (let n = 0; n <= segment.length; n++) {
      const merged = mergePaffSegment(track, segment.subarray(0, n));
      if (n < videoEnd) expect(merged).toBeNull();
      else expect(merged?.length).toBe(n + delta);
    }
  });

  it("paffMerge : init illisible → null sans regarder le segment", () => {
    expect(paffMerge(new Uint8Array(0), fragment().segment)).toBeNull();
    expect(
      paffMerge(initSegment({ sps: spsNal() }), fragment().segment),
    ).toBeNull();
  });
});
