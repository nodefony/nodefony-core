/**
 * Fabriquer et retoucher des boîtes ISO BMFF pour les tests : un film minimal
 * écrit à la main (pour ce que ffmpeg n'écrit pas : `stz2`, `co64` au-delà de
 * 4 Gio, `iTunSMPB`…), et de quoi abîmer une boîte précise d'une fixture.
 */
import { concat } from "./bitstream";

export const u8 = (...n: number[]): Uint8Array => Uint8Array.from(n);
export const u16 = (...n: number[]): Uint8Array => {
  const out = new Uint8Array(n.length * 2);
  n.forEach((x, i) => new DataView(out.buffer).setUint16(i * 2, x));
  return out;
};
export const u32 = (...n: number[]): Uint8Array => {
  const out = new Uint8Array(n.length * 4);
  n.forEach((x, i) => new DataView(out.buffer).setUint32(i * 4, x >>> 0));
  return out;
};
export const u64 = (...n: number[]): Uint8Array =>
  concat(n.map((x) => u32(Math.floor(x / 2 ** 32), x % 2 ** 32)));
export const text = (s: string): Uint8Array =>
  Uint8Array.from(s, (c) => c.charCodeAt(0));
export const zeros = (n: number): Uint8Array => new Uint8Array(n);

export const box = (type: string, ...parts: Uint8Array[]): Uint8Array => {
  const body = concat(parts);
  return concat([u32(body.length + 8), text(type), body]);
};
export const full = (
  type: string,
  version: number,
  flags: number,
  ...parts: Uint8Array[]
): Uint8Array => box(type, u32(version * 2 ** 24 + flags), ...parts);

/** Une boîte trouvée : adresses dans le tableau. */
export interface IFound {
  readonly start: number;
  readonly body: number;
  readonly end: number;
}

/** Corps d'une entrée d'échantillon audio ou vidéo : où commencent ses boîtes. */
const INSIDE: Readonly<Record<string, number>> = {
  stsd: 8,
  meta: 4,
  mp4a: 28,
  ipcm: 28,
  fLaC: 28,
  Opus: 28,
  avc1: 78,
  avc3: 78,
  hvc1: 78,
  hev1: 78,
  av01: 78,
  vp09: 78,
  dref: 8,
};

/**
 * La boîte au bout d'un chemin (`moov/trak/mdia/minf/stbl/stsz`) ; `trak[1]`
 * prend la deuxième. Lève si elle manque : un test qui retouche une boîte
 * absente ne prouverait rien.
 */
export function findBox(bytes: Uint8Array, path: string): IFound {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let from = 0;
  let to = bytes.length;
  let found: IFound | null = null;
  for (const step of path.split("/")) {
    const [, type = "", rank = "0"] = /^(.{4})(?:\[(\d+)\])?$/.exec(step) ?? [];
    let skip = Number(rank);
    found = null;
    for (let at = from; at + 8 <= to;) {
      const size = view.getUint32(at) || to - at;
      const name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
      if (name === type && skip-- === 0) {
        found = { start: at, body: at + 8, end: at + size };
        break;
      }
      if (size < 8) break;
      at += size;
    }
    if (found === null) throw new Error(`boîte absente : ${step} (${path})`);
    from = found.body + (INSIDE[type] ?? 0);
    to = found.end;
  }
  if (found === null) throw new Error(`chemin vide : ${path}`);
  return found;
}

/** Une copie où `patch` a retouché les octets (vue alignée sur le tableau entier). */
export function patched(
  bytes: Uint8Array,
  patch: (view: DataView, copy: Uint8Array) => void,
): Uint8Array {
  const copy = bytes.slice();
  patch(new DataView(copy.buffer), copy);
  return copy;
}

/**
 * Une copie où la boîte du chemin est remplacée par `replacement` (vide : la
 * boîte est retirée) ; les tailles de ses parents sont recalculées.
 */
export function replaceBox(
  bytes: Uint8Array,
  path: string,
  replacement: Uint8Array,
): Uint8Array {
  const target = findBox(bytes, path);
  const out = concat([
    bytes.subarray(0, target.start),
    replacement,
    bytes.subarray(target.end),
  ]);
  const delta = replacement.length - (target.end - target.start);
  const view = new DataView(out.buffer);
  const steps = path.split("/");
  for (let depth = 1; depth < steps.length; depth++) {
    const parent = findBox(bytes, steps.slice(0, depth).join("/"));
    view.setUint32(parent.start, view.getUint32(parent.start) + delta);
  }
  return out;
}

/** Une copie où `extra` est ajouté à la fin de la boîte du chemin (tailles recalculées). */
export function appendToBox(
  bytes: Uint8Array,
  path: string,
  extra: Uint8Array,
): Uint8Array {
  const target = findBox(bytes, path);
  return replaceBox(
    bytes,
    path,
    patched(concat([bytes.subarray(target.start, target.end), extra]), (view) =>
      view.setUint32(0, target.end - target.start + extra.length),
    ),
  );
}

/** Ce que décrit un film minimal à une piste audio PCM 16 bits mono. */
export interface IMovieSpec {
  readonly timescale?: number;
  /** `stts` : [nombre, durée] ; par défaut une suite de durée 1. */
  readonly stts?: readonly (readonly [number, number])[];
  /** `stsc` : [premier morceau, échantillons par morceau, description]. */
  readonly stsc: readonly (readonly [number, number, number])[];
  /** Tailles : uniforme (et nombre), ou table. */
  readonly sizes:
    { readonly uniform: number; readonly count: number } | readonly number[];
  /** Table de tailles compacte (`stz2`) : bits par entrée. */
  readonly stz2?: 4 | 8 | 16;
  /** Adresses des morceaux ; `co64` si l'une dépasse 32 bits ou si `wide`. */
  readonly chunks: readonly number[];
  readonly wide?: boolean;
  /** Boîtes ajoutées dans `moov`, `trak`, `mdia`, `stbl`. */
  readonly inMoov?: Uint8Array;
  readonly inTrak?: Uint8Array;
  readonly inMdia?: Uint8Array;
  readonly inStbl?: Uint8Array;
  /** L'entrée d'échantillon ; par défaut `ipcm` 16 bits mono à `timescale` Hz. */
  readonly entry?: Uint8Array;
}

/** Une entrée d'échantillon audio de version 0 : type, canaux, bits, fréquence, boîtes. */
export const audioEntry = (
  type: string,
  channels: number,
  bits: number,
  rate: number,
  ...children: Uint8Array[]
): Uint8Array =>
  box(
    type,
    zeros(6),
    u16(1),
    zeros(8),
    u16(channels, bits),
    zeros(4),
    u16(rate, 0),
    ...children,
  );

/** Un `moov` minimal, écrit à la main. */
export function movie(spec: IMovieSpec): Uint8Array {
  const timescale = spec.timescale ?? 48000;
  const sizes = spec.sizes;
  const table = "uniform" in sizes ? [] : sizes;
  const count = "uniform" in sizes ? sizes.count : sizes.length;
  const wide = spec.wide === true || spec.chunks.some((c) => c >= 2 ** 32);
  let stsz: Uint8Array;
  if (spec.stz2 === undefined)
    stsz = full(
      "stsz",
      0,
      0,
      u32("uniform" in sizes ? sizes.uniform : 0, count, ...table),
    );
  else {
    const packed =
      spec.stz2 === 16
        ? u16(...table)
        : spec.stz2 === 8
          ? u8(...table)
          : u8(
              ...Array.from(
                { length: Math.ceil(table.length / 2) },
                (_, i) => ((table[i * 2] ?? 0) << 4) | (table[i * 2 + 1] ?? 0),
              ),
            );
    stsz = full("stz2", 0, 0, u32(spec.stz2, count), packed);
  }
  const stts = spec.stts ?? [[count, 1]];
  return box(
    "moov",
    full("mvhd", 0, 0, zeros(8), u32(1000, 0), zeros(80)),
    box(
      "trak",
      full("tkhd", 0, 3, zeros(8), u32(1), zeros(68)),
      box(
        "mdia",
        full("mdhd", 0, 0, zeros(8), u32(timescale, 0), u16(0x55c4, 0)),
        full("hdlr", 0, 0, u32(0), text("soun"), zeros(12), u8(0)),
        box(
          "minf",
          box(
            "stbl",
            full(
              "stsd",
              0,
              0,
              u32(1),
              spec.entry ??
                audioEntry(
                  "ipcm",
                  1,
                  16,
                  timescale,
                  full("pcmC", 0, 0, u8(1, 16)),
                ),
            ),
            full("stts", 0, 0, u32(stts.length, ...stts.flat())),
            full("stsc", 0, 0, u32(spec.stsc.length, ...spec.stsc.flat())),
            stsz,
            wide
              ? full("co64", 0, 0, u32(spec.chunks.length), u64(...spec.chunks))
              : full("stco", 0, 0, u32(spec.chunks.length, ...spec.chunks)),
            spec.inStbl ?? zeros(0),
          ),
        ),
        spec.inMdia ?? zeros(0),
      ),
      spec.inTrak ?? zeros(0),
    ),
    spec.inMoov ?? zeros(0),
  );
}

export const FTYP = box("ftyp", text("isom"), u32(0), text("isom"));
