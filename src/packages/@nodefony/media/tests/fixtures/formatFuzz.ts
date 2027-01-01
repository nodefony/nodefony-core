/**
 * Le banc de robustesse commun des conteneurs (ADR `0034-media-contrat.md`, D15).
 * Un format s'y branche par une FABRIQUE de démultiplexeur et une liste de
 * fixtures ; il ne recopie rien. Sur le patron de
 * `clientMediaFormatFuzz.test.ts` : graine fixe, octets « presque
 * plausibles » (des fixtures réelles tronquées ou abîmées).
 *
 * Verdicts, sur chaque entrée :
 * - seule `FormatError` sort (ni `RangeError`, ni `TypeError`, ni boucle) ;
 * - l'entrée rend la main (durée bornée) ;
 * - le nombre d'appels à `read` est borné par la taille de la source ;
 * - aucune lecture ne demande plus que les bornes d'`IFormatLimits`.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  FormatError,
  WINDOW_BYTES,
} from "../../src/format/core/index";
import type {
  IByteSink,
  IByteSource,
  IDemuxer,
  IFormatLimits,
  IMediaInfo,
  ISample,
} from "../../src/format/core/index";
import { prng } from "./bitstream";

/** Une source en mémoire qui compte ce qu'on lui demande. */
export interface ICountedSource extends IByteSource {
  /** Nombre d'appels à `read`. */
  reads: number;
  /** La plus grande longueur demandée. */
  largest: number;
  /** Total des octets rendus. */
  served: number;
}

export function countedSource(
  bytes: Uint8Array,
  options: { readonly sequential?: boolean } = {},
): ICountedSource {
  const source: ICountedSource = {
    size: options.sequential === true ? null : bytes.length,
    reads: 0,
    largest: 0,
    served: 0,
    read(offset, length) {
      source.reads++;
      source.largest = Math.max(source.largest, length);
      const out = bytes.subarray(offset, offset + length);
      source.served += out.length;
      return Promise.resolve(out);
    },
  };
  return source;
}

/** Une cible en mémoire ; `rewind: false` pour une cible qui ne sait pas revenir en arrière. */
export class MemorySink implements IByteSink {
  readonly #chunks: Uint8Array[] = [];
  #length = 0;
  readonly #patches: [number, Uint8Array][] = [];
  writes = 0;
  closed = false;
  writeAt?: (offset: number, chunk: Uint8Array) => Promise<void>;

  constructor(options: { readonly rewind?: boolean } = {}) {
    if (options.rewind !== false)
      this.writeAt = (offset, chunk) => {
        this.#patches.push([offset, chunk.slice()]);
        return Promise.resolve();
      };
  }
  write(chunk: Uint8Array): Promise<void> {
    this.writes++;
    this.#chunks.push(chunk.slice());
    this.#length += chunk.length;
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
  get length(): number {
    return this.#length;
  }
  bytes(): Uint8Array {
    const out = new Uint8Array(this.#length);
    let at = 0;
    for (const c of this.#chunks) {
      out.set(c, at);
      at += c.length;
    }
    for (const [offset, patch] of this.#patches) out.set(patch, offset);
    return out;
  }
}

/** Ouvre, lit tous les échantillons, ferme. */
export async function drain(
  demuxer: IDemuxer,
  tracks?: readonly number[],
): Promise<{ info: IMediaInfo; samples: ISample[] }> {
  const info = await demuxer.open();
  const samples: ISample[] = [];
  for await (const s of demuxer.samples(tracks ? { tracks } : {}))
    samples.push(s);
  await demuxer.close();
  return { info, samples };
}

export const sha256 = (data: Uint8Array): string =>
  createHash("sha256").update(data).digest("hex");

/**
 * Abîme une fixture : bits inversés, octets écrasés, bloc dupliqué ou retiré,
 * champ de 32 bits mis à 0 ou au maximum — une à quatre fois.
 */
export function mutate(bytes: Uint8Array, random: () => number): Uint8Array {
  let out = bytes.slice();
  const at = (): number => Math.floor(random() * out.length);
  for (let k = 1 + Math.floor(random() * 4); k > 0; k--) {
    const kind = Math.floor(random() * 6);
    const p = at();
    if (kind === 0) out[p] = (out[p] ?? 0) ^ (1 << Math.floor(random() * 8));
    else if (kind === 1) out[p] = Math.floor(random() * 256);
    else if (kind === 2 || kind === 3) {
      // Un champ de taille ou de compte : 0, maximum, ou presque.
      const value = [0, 0xffffffff, 0x7fffffff, 1, 0xffffff].at(
        Math.floor(random() * 5),
      );
      const aligned = p - (p % 4);
      if (aligned + 4 <= out.length)
        new DataView(out.buffer).setUint32(aligned, value ?? 0);
    } else {
      const length = 1 + Math.floor(random() * 64);
      const block = out.slice(p, p + length);
      const head = out.subarray(0, p);
      const tail = out.subarray(kind === 4 ? p : p + length);
      const next = new Uint8Array(
        head.length + tail.length + (kind === 4 ? block.length : 0),
      );
      next.set(head);
      if (kind === 4) next.set(block, head.length);
      next.set(tail, next.length - tail.length);
      out = next;
    }
  }
  return out;
}

/** Ce qu'un format donne au banc. */
export interface IFuzzTarget {
  readonly name: string;
  /** Un démultiplexeur neuf sur cette source, sous ces bornes. */
  open(source: IByteSource, limits: IFormatLimits): IDemuxer;
  /** Les fixtures : nom → octets. Les premières servent aux troncatures exhaustives. */
  readonly fixtures: Readonly<Record<string, Uint8Array>>;
  /**
   * Les fixtures faites de morceaux qui se lisent seuls (fragments, clusters,
   * pages) : coupées à une frontière, elles restent des fichiers valides.
   * Toute coupure des AUTRES doit rendre `truncated`.
   */
  readonly chunked?: readonly string[];
  /** Combien de fixtures passent TOUTES leurs longueurs (les autres : tirées) ; 2 par défaut. */
  readonly exhaustive?: number;
  /** Mutations par lecteur ; 10 000 par défaut (D15). */
  readonly mutations?: number;
}

/** Des bornes serrées : une entrée abîmée qui annonce trop doit les heurter. */
export const FUZZ_LIMITS: IFormatLimits = {
  maxHeaderBytes: 1024 * 1024,
  maxSampleBytes: 1024 * 1024,
  maxTagBytes: 4096,
  maxDepth: 16,
  maxEntries: 65536,
};

/** Lectures admises pour une source de `size` octets : linéaire, jamais une relecture en boucle. */
export const readBudget = (size: number): number => 64 + size / 4;

export interface IVerdict {
  readonly fault: FormatError["reason"] | null;
  readonly samples: number;
}

/** Passe une entrée au lecteur et vérifie les verdicts du banc. */
export async function verdict(
  target: IFuzzTarget,
  bytes: Uint8Array,
  seekTo?: number,
): Promise<IVerdict> {
  const source = countedSource(bytes);
  const demuxer = target.open(source, FUZZ_LIMITS);
  const started = performance.now();
  let fault: IVerdict["fault"] = null;
  let samples = 0;
  try {
    await demuxer.open();
    if (seekTo !== undefined) await demuxer.seek(seekTo);
    for await (const s of demuxer.samples()) {
      samples++;
      if (s.data.length > FUZZ_LIMITS.maxSampleBytes)
        throw new Error("échantillon au-delà de maxSampleBytes");
    }
  } catch (error) {
    if (!(error instanceof FormatError)) throw error;
    fault = error.reason;
  }
  await demuxer.close();
  expect(performance.now() - started).toBeLessThan(2000);
  expect(source.reads).toBeLessThanOrEqual(readBudget(bytes.length));
  expect(source.largest).toBeLessThanOrEqual(
    Math.max(
      FUZZ_LIMITS.maxHeaderBytes,
      FUZZ_LIMITS.maxSampleBytes,
      WINDOW_BYTES,
    ),
  );
  return { fault, samples };
}

/** Inscrit le banc d'un format : troncatures et mutations de ses fixtures. */
export function describeFormatFuzz(target: IFuzzTarget): void {
  const names = Object.keys(target.fixtures);
  const exhaustive = target.exhaustive ?? 2;
  const mutations = target.mutations ?? 10_000;
  const chunked = (name: string): boolean =>
    target.chunked?.includes(name) === true;
  describe(`${target.name} — banc de robustesse (D15)`, () => {
    it("les fixtures intactes se lisent sans refus", async () => {
      for (const name of names) {
        const bytes = target.fixtures[name] ?? new Uint8Array(0);
        const { fault, samples } = await verdict(target, bytes);
        expect(`${name} ${fault}`).toBe(`${name} null`);
        expect(samples).toBeGreaterThan(0);
      }
    });

    it.each(names.slice(0, exhaustive))(
      "troncatures de %s : toutes les longueurs jusqu'à 64 Kio, puis 2 000 tirées",
      { timeout: 300_000 },
      async (name) => {
        const bytes = target.fixtures[name] ?? new Uint8Array(0);
        const random = prng(0x7e57 + bytes.length);
        const faults = new Map<string, number>();
        const run = async (length: number): Promise<void> => {
          const { fault } = await verdict(target, bytes.subarray(0, length));
          faults.set(String(fault), (faults.get(String(fault)) ?? 0) + 1);
        };
        for (let n = 0; n < Math.min(bytes.length, 65536); n++) await run(n);
        for (let k = 0; k < 2000; k++)
          await run(Math.floor(random() * bytes.length));
        // Un fichier coupé n'est ni d'un autre format, ni incohérent : il
        // est `truncated` — ou valide, coupé à la frontière d'un morceau.
        expect(faults.get("truncated") ?? 0).toBeGreaterThan(0);
        expect([...faults.keys()].toSorted()).toEqual(
          chunked(name) ? ["null", "truncated"] : ["truncated"],
        );
      },
    );

    it.each(names.slice(exhaustive))(
      "troncatures de %s : 2 000 longueurs tirées",
      { timeout: 120_000 },
      async (name) => {
        const bytes = target.fixtures[name] ?? new Uint8Array(0);
        const random = prng(0x7e57 + bytes.length);
        for (let k = 0; k < 2000; k++) {
          const { fault } = await verdict(
            target,
            bytes.subarray(0, Math.floor(random() * bytes.length)),
          );
          if (fault !== null || !chunked(name)) expect(fault).toBe("truncated");
        }
      },
    );

    it(
      `${mutations} mutations : seule FormatError sort, lectures et durée bornées`,
      { timeout: 600_000 },
      async () => {
        const random = prng(0x5eed);
        const faults = new Map<string, number>();
        for (let k = 0; k < mutations; k++) {
          const name = names[k % names.length] ?? "";
          const bytes = mutate(
            target.fixtures[name] ?? new Uint8Array(0),
            random,
          );
          // Une sur quatre passe aussi par un saut.
          const { fault } = await verdict(
            target,
            bytes,
            k % 4 === 0 ? random() * 2 : undefined,
          );
          faults.set(String(fault), (faults.get(String(fault)) ?? 0) + 1);
        }
        // Le banc a vraiment abîmé : des refus de plusieurs sortes, et des
        // entrées encore lisibles.
        expect(faults.get("null") ?? 0).toBeGreaterThan(0);
        expect(faults.get("corrupt") ?? 0).toBeGreaterThan(0);
        expect(faults.size).toBeGreaterThanOrEqual(3);
      },
    );
  });
}
