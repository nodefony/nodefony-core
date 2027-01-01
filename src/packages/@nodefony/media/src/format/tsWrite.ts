/**
 * Écrire du MPEG-TS (ISO/IEC 13818-1) : la PMT d'un seul flux, et un PES de
 * son AAC en paquets de 188 octets. De quoi séparer les pistes d'une source
 * recopiée, un segment par piste, sans multiplexeur.
 *
 * Module pur et isomorphe : des octets en entrée, des octets en sortie.
 */
import { TS_PACKET, payloadAt, u8 } from "./mpegts";

/** CRC-32 des sections (ISO/IEC 13818-1, annexe A) : polynôme 0x04C11DB7, sans réflexion. */
function crc32(b: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of b) {
    crc ^= byte << 24;
    for (let k = 0; k < 8; k++)
      crc = crc < 0 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
  }
  return crc >>> 0;
}

/** Une section dans UN paquet : en-tête, `pointer_field` nul, bourrage 0xFF (§2.4.4). */
function sectionPacket(
  pid: number,
  body: readonly number[],
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(TS_PACKET).fill(0xff);
  out.set([0x47, 0x40 | (pid >> 8), pid & 0xff, 0x10, 0]);
  out.set(body, 5);
  const crc = crc32(out.subarray(5, 5 + body.length));
  out.set(
    [crc >>> 24, (crc >>> 16) & 0xff, (crc >>> 8) & 0xff, crc & 0xff],
    5 + body.length,
  );
  return out;
}

/** PID de la PMT écrite par {@link singleStreamPsi}. */
const PMT_PID = 0x1000;

/**
 * La PAT et la PMT d'un programme d'UN flux (§2.4.4.3, §2.4.4.8), à mettre en
 * tête de chaque segment d'une piste séparée (RFC 8216 §3.2).
 *
 * @param type - `stream_type` (tableau 2-34)
 * @param pid - PID du flux, qui porte aussi l'horloge (`PCR_PID`)
 * @returns deux paquets bout à bout
 */
export function singleStreamPsi(
  type: number,
  pid: number,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(TS_PACKET * 2);
  // transport_stream_id 1, version 0, section 0 sur 0, programme 1.
  out.set(
    sectionPacket(0, [
      0x00,
      0xb0,
      13,
      0,
      1,
      0xc1,
      0,
      0,
      0,
      1,
      0xe0 | (PMT_PID >> 8),
      PMT_PID & 0xff,
    ]),
  );
  out.set(
    sectionPacket(PMT_PID, [
      0x02,
      0xb0,
      18,
      0,
      1,
      0xc1,
      0,
      0,
      0xe0 | (pid >> 8),
      pid & 0xff,
      0xf0,
      0,
      type,
      0xe0 | (pid >> 8),
      pid & 0xff,
      0xf0,
      0,
    ]),
    TS_PACKET,
  );
  return out;
}

/** `PES_packet_length` tient sur 16 bits, 8 octets d'en-tête compris (§2.4.3.7). */
export const PES_PAYLOAD_MAX = 0xffff - 8;

/**
 * Un PES de son (`stream_id` 0xC0, tableau 2-22) daté `pts`, en paquets TS.
 *
 * @param payload - des trames ADTS entières, {@link PES_PAYLOAD_MAX} octets au plus
 * @param counter - `continuity_counter` du premier paquet (§2.4.3.3) ; le
 *   suivant s'en déduit : +1 par paquet, modulo 16
 */
export function audioPes(
  pid: number,
  pts: number,
  payload: Uint8Array,
  counter: number,
): Uint8Array<ArrayBuffer> {
  if (payload.length > PES_PAYLOAD_MAX)
    throw new RangeError("PES de son trop long");
  const high = Math.floor(pts / 2 ** 30) & 7;
  const length = payload.length + 8;
  const pes = new Uint8Array(14 + payload.length);
  pes.set([
    0,
    0,
    1,
    0xc0,
    length >> 8,
    length & 0xff,
    0x84, // données alignées : la charge commence par une trame
    0x80, // PTS seul
    5,
    0x21 | (high << 1),
    (pts >>> 22) & 0xff,
    ((pts >>> 14) & 0xfe) | 1,
    (pts >>> 7) & 0xff,
    ((pts << 1) & 0xfe) | 1,
  ]);
  pes.set(payload, 14);
  const room = TS_PACKET - 4;
  const count = Math.ceil(pes.length / room);
  const out = new Uint8Array(count * TS_PACKET).fill(0xff);
  for (let n = 0, at = 0; n < count; n++) {
    const o = n * TS_PACKET;
    const size = Math.min(room, pes.length - at);
    const stuffing = room - size;
    out[o] = 0x47;
    out[o + 1] = (n === 0 ? 0x40 : 0) | (pid >> 8);
    out[o + 2] = pid & 0xff;
    out[o + 3] = (stuffing > 0 ? 0x30 : 0x10) | ((counter + n) & 15);
    // Le dernier paquet se remplit par un champ d'adaptation (§2.4.3.5).
    if (stuffing > 0) out[o + 4] = stuffing - 1;
    if (stuffing > 1) out[o + 5] = 0;
    out.set(pes.subarray(at, at + size), o + 4 + stuffing);
    at += size;
  }
  return out;
}

/** `p` sans les `n` octets de charge à partir de `from` : du bourrage les remplace (§2.4.3.5). */
function without(
  p: Uint8Array,
  from: number,
  n: number,
): Uint8Array<ArrayBuffer> {
  const head = payloadAt(p, 0);
  const to = head + n;
  const out = new Uint8Array(TS_PACKET).fill(0xff);
  out.set(p.subarray(0, head));
  out[3] = u8(p, 3) | 0x20;
  out[4] = to - 5;
  if (head <= 5 && to > 5) out[5] = 0;
  out.set(p.subarray(head, from), to);
  out.set(p.subarray(from + n), from + n);
  return out;
}

/** Le PES que `p` ouvre, sans longueur déclarée : permis à la vidéo (§2.4.3.7). */
export function unboundedPes(p: Uint8Array): Uint8Array {
  const at = payloadAt(p, 0) + 4;
  if (p[at] === 0 && p[at + 1] === 0) return p;
  const out = p.slice();
  out.fill(0, at, at + 2);
  return out;
}

/** Un PES vidéo, séparé de ce qui le précède. */
export interface ISplitPes {
  /** Les octets retirés, en paquets qui CONTINUENT le PES d'avant. */
  readonly tail: readonly Uint8Array[];
  /** Le PES sans eux ; son premier paquet garde l'en-tête et l'horloge. */
  readonly packets: Uint8Array[];
}

/**
 * Retire d'un PES vidéo ses `count` premiers octets de charge : la fin de
 * l'image d'avant, quand la source n'aligne pas ses PES sur les images
 * (`data_alignment_indicator`, §2.4.3.7). Les compteurs de continuité sont à
 * refaire par l'appelant ({@link renumber}). Rien n'est écrit dans `packets`.
 */
export function splitPes(
  packets: readonly Uint8Array[],
  count: number,
): ISplitPes {
  const tail: Uint8Array[] = [];
  const rest: Uint8Array[] = [];
  let left = count;
  for (const [k, p] of packets.entries()) {
    const head = payloadAt(p, 0);
    const from = k === 0 ? head + 9 + u8(p, head + 8) : head;
    const n = Math.min(left, Math.max(0, TS_PACKET - from));
    if (n === 0) {
      rest.push(k === 0 ? unboundedPes(p) : p);
      continue;
    }
    left -= n;
    const room = TS_PACKET - 4 - n;
    const moved = new Uint8Array(TS_PACKET).fill(0xff);
    moved.set([0x47, u8(p, 1) & 0x1f, u8(p, 2), room > 0 ? 0x30 : 0x10]);
    if (room > 0) moved[4] = room - 1;
    if (room > 1) moved[5] = 0;
    moved.set(p.subarray(from, from + n), 4 + room);
    tail.push(moved);
    // Vidé, un paquet de suite ne sert plus ; le premier porte l'en-tête.
    if (k === 0) rest.push(unboundedPes(without(p, from, n)));
    else if (from + n < TS_PACKET) rest.push(without(p, from, n));
  }
  return { tail, packets: rest };
}

/**
 * Refait `continuity_counter` (§2.4.3.3) de paquets d'UN flux, tous avec une
 * charge, bout à bout dans `ts` à partir de `from`.
 *
 * @returns le compteur du paquet suivant
 */
export function renumber(
  ts: Uint8Array,
  from: number,
  counter: number,
): number {
  let next = counter;
  for (let i = from + 3; i < ts.length; i += TS_PACKET) {
    ts[i] = (u8(ts, i) & 0xf0) | next;
    next = (next + 1) & 15;
  }
  return next;
}
