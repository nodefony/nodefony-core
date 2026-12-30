/**
 * Écrire du MPEG-TS (ISO/IEC 13818-1) : la PMT d'un seul flux, et un PES de
 * son AAC en paquets de 188 octets. De quoi séparer les pistes d'une source
 * recopiée, un segment par piste, sans multiplexeur.
 *
 * Module pur et isomorphe : des octets en entrée, des octets en sortie.
 */
import { TS_PACKET } from "./mpegts";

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
