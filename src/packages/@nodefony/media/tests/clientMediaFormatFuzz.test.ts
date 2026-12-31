/**
 * `media/format` — robustesse par ÉCHANTILLONNAGE : des octets tirés au hasard
 * (graine fixe : le même tirage à chaque run), des fixtures réelles tronquées à
 * chaque longueur ou abîmées de quelques octets. Aucune valeur attendue n'est
 * écrite ici ; ce sont les CONTRATS qui sont vérifiés, sur des milliers
 * d'entrées qu'aucun cas écrit à la main ne couvre :
 *
 * - aucune exception, hors le `RangeError` documenté des lecteurs d'en-têtes ;
 * - aucune boucle (le test finit) ;
 * - les réécritures « en place » gardent la longueur, et ce qu'elles
 *   promettent de ne pas toucher ;
 * - ce qui est rendu est cohérent avec l'entrée (chaque octet d'un flux
 *   élémentaire se retrouve à sa place dans le TS).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  isCleanEntry,
  patchedBytes,
  planEntry,
  readPps,
  readSliceMarking,
  readSps,
  splitNals,
} from "../src/format/h264";
import type { INal, IPps, ISps } from "../src/format/h264";
import {
  NULL_PID,
  alignAdts,
  entrySegment,
  mapElementaryStream,
  pidOf,
  prepareEntry,
  psiOf,
  stripM2ts,
  videoPidOf,
} from "../src/format/mpegts";
import {
  countSegments,
  entryKeys,
  nextSequence,
  planSegments,
  vodPlaylist,
} from "../src/format/hls";
import {
  mergePaffSegment,
  paffMerge,
  readPaffTrack,
  readSliceInfo,
} from "../src/format/paff";
import {
  SLICE_I,
  SLICE_P,
  annexB,
  concat,
  packetize,
  pesHeader,
  ppsNal,
  rewritten,
  prng,
  sliceNal,
  spsNal,
  tsPacket,
} from "./fixtures/bitstream";
import type { ISliceSpec } from "./fixtures/bitstream";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw new Error("valeur attendue, absente");
  return value;
}

const asNal = (data: Uint8Array): INal => ({
  type: (data.at(0) ?? 0) & 0x1f,
  data,
});

/** Appelle `f` ; seul un `RangeError` peut en sortir. */
function onlyRangeError<T>(f: () => T): T | undefined {
  try {
    return f();
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return undefined;
  }
}

/** Mêmes octets ? (Une comparaison, pas une attente par octet : le tirage est long.) */
const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Délai large : ces tirages font des milliers d'appels, et une machine chargée
 * ne doit pas les faire échouer. Une boucle sans fin, elle, ne rend jamais la main.
 */
const SLOW = { timeout: 120_000 };

/** Un entier dans `[0, n)`. */
const pick = (random: () => number, n: number): number =>
  Math.floor(random() * n);

/**
 * Des octets « presque plausibles » : du hasard, mais semé de ce que les
 * lecteurs cherchent (synchro TS tous les 188 octets, codes de début, zéros,
 * 0xFF), pour que les branches profondes soient atteintes.
 */
function plausibleBytes(random: () => number, length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    const kind = random();
    out[i] =
      kind < 0.35 ? 0 : kind < 0.45 ? 0xff : kind < 0.5 ? 1 : pick(random, 256);
  }
  if (random() < 0.7) for (let i = 0; i < length; i += 188) out[i] = 0x47;
  // Quelques PID utiles : PAT (0), « PMT » et « vidéo » des tests.
  for (let i = 0; i + 3 < length; i += 188) {
    const pid = [0, 0x100, 0xdc, 0xe6, NULL_PID][pick(random, 8)];
    if (pid !== undefined) {
      out[i + 1] = (random() < 0.5 ? 0x40 : 0) | (pid >> 8);
      out[i + 2] = pid & 0xff;
    }
  }
  return out;
}

/** Abîme `count` octets d'une copie. */
function corrupt(
  random: () => number,
  bytes: Uint8Array,
  count: number,
): Uint8Array<ArrayBuffer> {
  const out = Uint8Array.from(bytes);
  for (let k = 0; k < count && out.length > 0; k++)
    out[pick(random, out.length)] = pick(random, 256);
  return out;
}

const entries: unknown = JSON.parse(
  readFileSync(new URL("fixtures/h264-entries.json", import.meta.url), "utf8"),
);
/** Les NAL d'un groupe d'images réel (enregistrement HD, cf `clientMediaFormat.test.ts`). */
const realNals = (label: string): INal[] => {
  const list =
    typeof entries === "object" && entries !== null
      ? Reflect.get(entries, label)
      : null;
  return (Array.isArray(list) ? list : []).map((hex: unknown) => {
    const data = Uint8Array.from(Buffer.from(String(hex), "hex"));
    return { type: (data.at(0) ?? 0) & 0x1f, data };
  });
};
const paff = (name: string): Uint8Array =>
  new Uint8Array(
    readFileSync(new URL(`./fixtures/paff/${name}`, import.meta.url)),
  );

/** Contrat de tout ce qui lit un flux TS, sur une entrée quelconque. */
function checkTs(random: () => number, ts: Uint8Array): void {
  const psi = psiOf(ts);
  if (psi !== null) {
    expect(psi.length).toBe(376);
    const pid = videoPidOf(psi);
    if (pid !== null) {
      expect(pid).toBeGreaterThanOrEqual(0);
      expect(pid).toBeLessThanOrEqual(0x1fff);
    }
  }
  expect(videoPidOf(ts) ?? 0).toBeLessThanOrEqual(0x1fff);
  expect(stripM2ts(ts).length).toBe(Math.floor(ts.length / 192) * 188);

  for (const pid of [0xdc, 0xe6, pidOf(ts, 0)]) {
    const limit = random() < 0.5 ? 1e6 : pick(random, 400);
    const v = mapElementaryStream(ts, pid, limit);
    expect(v.es.length).toBeLessThanOrEqual(ts.length);
    // Chaque octet du flux élémentaire est à sa place dans le TS.
    for (let i = 0; i < v.es.length; i += 1 + pick(random, 40))
      expect(ts[v.tsOffset(i)]).toBe(v.es[i]);
  }

  // Les réécritures en place : même longueur, synchro et PID des paquets
  // qu'elles n'ont pas à toucher intacts.
  const packets = Math.floor(ts.length / 188);
  const aligned = Uint8Array.from(ts);
  for (let n = 0; n <= packets; n++) alignAdts(aligned, n * 188);
  expect(aligned.length).toBe(ts.length);
  const moved: number[] = [];
  for (let n = 0; n < packets; n++)
    if (
      aligned[n * 188] !== ts[n * 188] ||
      pidOf(aligned, n * 188) !== pidOf(ts, n * 188)
    )
      moved.push(n);
  expect(moved).toEqual([]);

  const k = pick(random, packets + 1) * 188;
  const entered = Uint8Array.from(ts);
  entrySegment(entered, 0xdc, k);
  expect(entered.length).toBe(ts.length);
  /** Paquets que l'entrée n'avait pas le droit de toucher, ou qu'elle a mis sur un autre PID. */
  const wronged: number[] = [];
  for (let n = 0; n < packets; n++) {
    const at = n * 188;
    const pid = pidOf(ts, at);
    // Sans synchro, de bourrage, ou vidéo à partir de l'entrée : pas un octet ne bouge.
    const frozen =
      ts[at] !== 0x47 || pid === NULL_PID || (pid === 0xdc && at >= k);
    const intact = same(
      entered.subarray(at, at + 188),
      ts.subarray(at, at + 188),
    );
    // Tout paquet reste sur son PID, ou devient du bourrage.
    const after = pidOf(entered, at);
    if (
      entered[at] !== ts[at] ||
      (frozen && !intact) ||
      (after !== pid && after !== NULL_PID)
    )
      wronged.push(n);
  }
  expect(wronged).toEqual([]);
  // La fin incomplète n'est jamais touchée.
  expect(
    same(entered.subarray(packets * 188), ts.subarray(packets * 188)),
  ).toBe(true);

  const keys = [0, k, pick(random, ts.length + 400)];
  const prepared = Uint8Array.from(ts);
  const key = prepareEntry(prepared, 0xdc, keys);
  expect(prepared.length).toBe(ts.length);
  if (key === null) expect(same(prepared, ts)).toBe(true);
  else {
    expect(keys).toContain(key);
    // Rien n'est réécrit avant l'image clé retenue.
    expect(same(prepared.subarray(0, key), ts.subarray(0, key))).toBe(true);
  }
}

/** Contrat de la lecture H.264, sur des NAL quelconques. */
function checkNals(nals: readonly INal[]): void {
  const verdict = isCleanEntry(nals);
  expect([true, false, null]).toContain(verdict);
  const plan = planEntry(nals);
  expect([true, false, null]).toContain(plan.verdict);
  // Réparer ne peut qu'aider : ce qui était propre le reste, sans réécriture.
  if (verdict === true)
    expect(plan).toMatchObject({ verdict: true, patches: [], drops: [] });
  if (plan.verdict === false) {
    expect(plan.patches).toEqual([]);
    expect(plan.drops).toEqual([]);
  }
  const fixed = nals.map((n) => ({ ...n, data: Uint8Array.from(n.data) }));
  // Une image retirée : chacune de ses tranches passe à un type ignoré (30).
  for (const drop of plan.drops) {
    const k = nals.findIndex((n) => n.data === drop);
    expect(k).toBeGreaterThanOrEqual(0);
    const n = must(fixed.at(k));
    expect((n.data.at(0) ?? 0) & 0x60).toBe(0); // jamais une référence
    n.data[0] = 0x1e;
    n.type = 30;
  }
  let applicable = true;
  for (const patch of plan.patches) {
    const k = nals.findIndex((n) => n.data === patch.nal);
    expect(k).toBeGreaterThanOrEqual(0);
    const bytes = patchedBytes(patch);
    if (bytes === null) {
      applicable = false;
      continue;
    }
    for (const [i, value] of bytes) {
      expect(i).toBeGreaterThanOrEqual(-1);
      expect(i).toBeLessThan(patch.nal.length);
      expect(value).toBe(value & 0xff);
    }
    must(fixed.at(k)).data = rewritten(patch.nal, bytes);
  }
  // Un plan appliqué tient sa promesse : le groupe réparé est propre.
  if (plan.verdict === true && applicable)
    expect(isCleanEntry(fixed)).toBe(true);
}

describe("format — octets au hasard (graine fixe)", SLOW, () => {
  it("lecteurs d'en-têtes H.264 : une valeur ou RangeError, jamais autre chose", () => {
    const random = prng(0x5eed0001);
    const sps = new Map<number, ISps>();
    const pps = new Map<number, IPps>();
    for (const id of [0, 1, 2]) {
      const s = readSps(
        spsNal({
          id,
          frameMbsOnly: id !== 1,
          pocType: id,
          pocBits: 5,
          frameNumBits: 4 + id,
        }),
      );
      sps.set(id, s);
      for (const variant of [0, 1]) {
        const p = readPps(
          ppsNal({
            id: id * 2 + variant,
            spsId: id,
            weightedPred: variant === 1,
            weightedBipred: variant,
            bottomFieldPoc: variant === 1,
            redundant: variant === 1,
          }),
        );
        pps.set(p.id, p);
      }
    }
    let read = 0;
    for (let n = 0; n < 1500; n++) {
      const nal = plausibleBytes(random, pick(random, 40));
      // Biais : des en-têtes courts aux petits codes, pour passer les premiers champs.
      if (random() < 0.5 && nal.length > 3)
        nal.set([0x41, 0x80 | pick(random, 128)]);
      const s = onlyRangeError(() => readSps(nal));
      if (s !== undefined) {
        expect(s.frameNumBits).toBeLessThanOrEqual(16);
        expect(s.pocBits).toBeLessThanOrEqual(16);
        expect(s.maxRefFrames).toBeLessThanOrEqual(16);
        expect(s.pocType).toBeLessThanOrEqual(2);
      }
      onlyRangeError(() => readPps(nal));
      const m = onlyRangeError(() => readSliceMarking(nal, pps, sps));
      if (m !== undefined && m !== null) {
        read++;
        expect(m.mmco.length).toBeLessThanOrEqual(64);
        for (const o of m.mmco) {
          expect(o.op).toBeGreaterThanOrEqual(1);
          expect(o.op).toBeLessThanOrEqual(6);
          expect(o.to).toBeGreaterThan(o.from);
          expect(o.to).toBeLessThanOrEqual(nal.length * 8);
        }
      }
    }
    // Le tirage atteint bien le fond des en-têtes de tranche, pas que leurs refus.
    expect(read).toBeGreaterThan(60);
  });

  it("flux d'octets H.264 : découpe, verdict et plan sans exception", () => {
    const random = prng(0x5eed0002);
    for (let n = 0; n < 200; n++) {
      const stream = plausibleBytes(random, pick(random, 300));
      const nals = splitNals(stream);
      // Les NAL sont des vues disjointes du flux, dans l'ordre.
      let end = 0;
      for (const nal of nals) {
        expect(nal.data.byteOffset).toBeGreaterThanOrEqual(end);
        end = nal.data.byteOffset + nal.data.length;
        expect(end).toBeLessThanOrEqual(stream.length);
      }
      checkNals(nals);
    }
  });

  it("flux TS : tables, flux élémentaire, réécritures en place", () => {
    const random = prng(0x5eed0003);
    for (let n = 0; n < 120; n++)
      checkTs(random, plausibleBytes(random, pick(random, 188 * 6 + 60)));
  });

  it("segments et init fMP4 : null ou un segment, jamais d'exception", () => {
    const random = prng(0x5eed0004);
    const track = must(readPaffTrack(paff("field-pictures-init.mp4")));
    for (let n = 0; n < 500; n++) {
      const bytes = plausibleBytes(random, pick(random, 200));
      // Biais : une taille de boîte plausible et un type connu en tête.
      if (bytes.length >= 16 && random() < 0.7) {
        const types = ["moof", "moov", "traf", "trak", "sidx", "mdat"];
        const type = must(types.at(pick(random, types.length)));
        bytes.set([0, 0, 0, pick(random, bytes.length + 8)]);
        bytes.set(
          Array.from(type, (c) => c.charCodeAt(0)),
          4,
        );
      }
      expect(readPaffTrack(bytes)).toBeNull();
      expect(mergePaffSegment(track, bytes)).toBeNull();
      expect(paffMerge(bytes, bytes)).toBeNull();
      for (const nalLengthSize of [1, 2, 4]) {
        const info = readSliceInfo(bytes, { ...track, nalLengthSize });
        if (info !== null)
          expect(info.frameNum).toBeLessThan(2 ** track.frameNumBits);
      }
    }
  });

  it("manifestes HLS faits de morceaux au hasard : un nombre ou null", () => {
    const random = prng(0x5eed0005);
    const pieces = [
      "#EXTM3U",
      "#EXTINF:",
      "#EXTINF:6.0,",
      "#EXT-X-MEDIA-SEQUENCE:",
      "#EXT-X-MEDIA-SEQUENCE:12",
      "#EXT-X-ENDLIST",
      "\n",
      "\r\n",
      "\r",
      " ",
      ",",
      '"',
      "=",
      "42",
      "-",
      "ch1/seg.ts",
      "\u0000",
      "é",
    ];
    for (let n = 0; n < 600; n++) {
      const text = Array.from({ length: pick(random, 30) }, () =>
        must(pieces.at(pick(random, pieces.length))),
      ).join("");
      const count = countSegments(text);
      expect(Number.isInteger(count)).toBe(true);
      const next = nextSequence(text);
      if (count === 0) expect(next).toBeNull();
      else expect(must(next)).toBeGreaterThanOrEqual(count);
    }
  });

  it("découpe HLS sur des index au hasard : segments jointifs, du début à la fin du fichier", () => {
    const random = prng(0x5eed0006);
    for (let n = 0; n < 200; n++) {
      // Index croissant, comme promis par l'appelant — mais avec doublons,
      // image clé au temps 0, et positions parfois au-delà du fichier.
      let ms = 0;
      let offset = 0;
      const idx = Array.from({ length: pick(random, 30) }, () => {
        ms += pick(random, 3000);
        offset += pick(random, 100000);
        return { ms, offsetBytes: offset };
      });
      const size = pick(random, offset + 50000);
      const target = 1 + pick(random, 8000);
      const segs = planSegments(idx, size, target);
      expect(segs.at(0)?.startByte).toBe(0);
      expect(segs.at(-1)?.endByte).toBe(size);
      segs.forEach((s, i) => {
        expect(s.endByte).toBeGreaterThanOrEqual(s.startByte);
        expect(Number.isFinite(s.ms)).toBe(true);
        expect(s.ms).toBeGreaterThanOrEqual(1);
        if (i > 0) expect(s.startByte).toBe(segs.at(i - 1)?.endByte);
      });
      // Le manifeste liste chaque segment, et sa durée cible couvre le plus long (RFC 8216 §4.3.3.1).
      const playlist = vodPlaylist(segs, (k) => `ch1/${k}.ts`);
      expect(countSegments(playlist)).toBe(segs.length);
      expect(nextSequence(playlist)).toBe(segs.length);
      const targetDuration = Number(
        must(/^#EXT-X-TARGETDURATION:(\d+)$/m.exec(playlist)).at(1),
      );
      for (const s of segs)
        expect(Math.round(s.ms / 1000)).toBeLessThanOrEqual(targetDuration);
      // Où entrer : chaque image clé du segment, une fois, et rien d'autre.
      for (const seg of segs) {
        const inside = idx
          .filter(
            (e) =>
              e.offsetBytes >= seg.startByte && e.offsetBytes < seg.endByte,
          )
          .map((e) => e.offsetBytes);
        const keys = entryKeys(idx, seg, pick(random, 10000));
        expect(keys.toSorted((a, b) => a - b)).toEqual(
          inside.toSorted((a, b) => a - b),
        );
      }
    }
  });
});

describe("format — fixtures réelles abîmées (graine fixe)", SLOW, () => {
  it("groupes d'images réels, quelques octets changés : verdict et plan tiennent leur contrat", () => {
    const random = prng(0x5eed0010);
    for (const label of ["clean", "mmco"]) {
      const nals = realNals(label);
      expect(nals.length).toBeGreaterThan(6);
      for (let n = 0; n < 120; n++) {
        checkNals(
          nals.map((nal) =>
            random() < 0.25
              ? asNal(corrupt(random, nal.data, 1 + pick(random, 3)))
              : nal,
          ),
        );
      }
      // Chaque NAL tronqué à chaque longueur (les 12 premiers octets : l'en-tête).
      for (let k = 0; k < nals.length; k++)
        for (let cut = 0; cut < 12; cut++)
          checkNals(
            nals.map((nal, i) =>
              i === k ? asNal(nal.data.subarray(0, cut)) : nal,
            ),
          );
    }
  });

  it("groupes fabriqués, MMCO au hasard : tout plan applicable rend le groupe propre", () => {
    const random = prng(0x5eed0011);
    let repaired = 0;
    for (let n = 0; n < 200; n++) {
      const sps = { maxRef: 1 + pick(random, 5), frameNumBits: 4 };
      const entry = pick(random, 6);
      const slices: ISliceSpec[] = [{ type: SLICE_I, frameNum: entry }];
      const length = 1 + pick(random, 5);
      for (let f = 1; f <= length; f++) {
        const mmco =
          random() < 0.5
            ? undefined
            : Array.from({ length: 1 + pick(random, 2) }, () => [
                1,
                pick(random, 12),
              ]);
        slices.push({
          type: SLICE_P,
          frameNum: (entry + f) % 16,
          mmco,
        });
      }
      slices.push({ type: SLICE_I, frameNum: (entry + length + 1) % 16 });
      const nals = [
        spsNal(sps),
        ppsNal(),
        ...slices.map((s) => sliceNal(sps, {}, s)),
      ].map((data) => ({ type: (data.at(0) ?? 0) & 0x1f, data }));
      const plan = planEntry(nals);
      if (plan.verdict === true && plan.patches.length > 0) repaired++;
      checkNals(nals);
    }
    // Le tirage produit bien des groupes à réparer, pas que des refus.
    expect(repaired).toBeGreaterThan(20);
  });

  it("flux TS réel recomposé, abîmé ou tronqué : contrat tenu", () => {
    const random = prng(0x5eed0012);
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
    const audio = (i: number) =>
      tsPacket(0xe6, [...pesHeader(0xc0, 60), i, i, 0xff, 0xf1, 0x50, i], {
        start: i % 2 === 0,
      });
    const video = packetize(
      0xdc,
      annexB(realNals("mmco").map((n) => n.data)),
      120,
    );
    // Audio et vidéo entrelacés, tables en tête.
    const parts: Uint8Array[] = [PAT, PMT];
    for (let at = 0, i = 0; at < video.length; at += 188, i++) {
      parts.push(video.subarray(at, at + 188));
      if (i % 3 === 0) parts.push(audio(i));
    }
    const ts = concat(parts);
    // Témoin : intact, le flux se lit — tables, PID, et une entrée réparable.
    expect(videoPidOf(must(psiOf(ts)))).toBe(0xdc);
    const intact = Uint8Array.from(ts);
    expect(prepareEntry(intact, 0xdc, [376])).toBe(376);
    expect(intact.some((b, i) => b !== ts[i])).toBe(true);

    checkTs(random, ts);
    for (let n = 0; n < 60; n++)
      checkTs(random, corrupt(random, ts, 1 + pick(random, 8)));
    for (let n = 0; n < 30; n++)
      checkTs(random, ts.subarray(0, pick(random, ts.length)));
    // Désaligné : le même flux, décalé de quelques octets.
    for (const shift of [1, 4, 187])
      checkTs(random, concat([new Uint8Array(shift), ts]));
  });

  it("init et segments fMP4 réels, tronqués à chaque longueur : jamais d'exception", () => {
    const init = paff("field-pictures-init.mp4");
    const track = must(readPaffTrack(init));
    for (let n = 0; n < init.length; n++) {
      const partial = readPaffTrack(init.subarray(0, n));
      // Lue avant la fin (le `mvex` est facultatif), la piste est la même, aux valeurs par défaut près.
      if (partial !== null)
        expect({
          ...partial,
          defaultDurationTicks: 0,
          defaultSize: 0,
          defaultFlags: 0,
        }).toEqual({
          ...track,
          defaultDurationTicks: 0,
          defaultSize: 0,
          defaultFlags: 0,
        });
    }
    for (const name of ["field-pictures-seg0.m4s", "field-pictures-seg1.m4s"]) {
      const segment = paff(name);
      const whole = must(mergePaffSegment(track, segment));
      const delta = whole.length - segment.length;
      let merged = 0;
      for (let n = 0; n < segment.length; n++) {
        const out = mergePaffSegment(track, segment.subarray(0, n));
        if (out === null) continue;
        merged++;
        // Fusionné malgré la coupe (seule la fin de l'audio manque) : le début est celui du segment entier.
        expect(out.length).toBe(n + delta);
        expect(same(out.subarray(0, 600), whole.subarray(0, 600))).toBe(true);
      }
      // La plupart des coupes tombent dans le `moof` ou la vidéo : rien à servir.
      expect(merged).toBeLessThan(segment.length / 2);
    }
    const frames = paff("frame-pictures-seg.m4s");
    for (let n = 0; n <= frames.length; n += 7)
      expect(mergePaffSegment(track, frames.subarray(0, n))).toBeNull();
  });

  it("init et segments fMP4 réels, quelques octets changés : null ou un segment cohérent", () => {
    const random = prng(0x5eed0013);
    const init = paff("field-pictures-init.mp4");
    const track = must(readPaffTrack(init));
    for (let n = 0; n < 200; n++) {
      const damaged = readPaffTrack(corrupt(random, init, 1 + pick(random, 4)));
      if (damaged !== null) {
        expect([1, 2, 3, 4]).toContain(damaged.nalLengthSize);
        expect(damaged.frameNumBits).toBeLessThanOrEqual(16);
        expect(damaged.pocBits).toBeLessThanOrEqual(16);
      }
    }
    for (const name of ["field-pictures-seg0.m4s", "field-pictures-seg1.m4s"]) {
      const segment = paff(name);
      // Le `mdat` suit le `moof` : c'est le `moof` qu'on abîme (le `mdat` n'est que des octets).
      const mdat = segment.findIndex(
        (_, at) =>
          String.fromCharCode(...segment.subarray(at, at + 4)) === "mdat",
      );
      expect(mdat).toBeGreaterThan(100);
      const tail = segment.subarray(mdat);
      let merged = 0;
      for (let n = 0; n < 200; n++) {
        const damaged = Uint8Array.from(segment);
        for (let k = 0; k <= pick(random, 3); k++)
          damaged[pick(random, mdat - 4)] = pick(random, 256);
        const out = mergePaffSegment(track, damaged);
        if (out === null) continue;
        merged++;
        // Le `mdat` ne change jamais : il est recopié tel quel, en fin de segment.
        expect(same(out.subarray(-tail.length), tail)).toBe(true);
      }
      expect(merged).toBeGreaterThan(0);
    }
  });
});
