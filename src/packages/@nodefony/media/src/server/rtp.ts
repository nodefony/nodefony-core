/**
 * Des paquets RTP (RFC 3550) remis dans l'ordre : leur charge utile, sans
 * réseau ni horloge. Un paquet en retard est attendu un court moment (compté
 * en paquets), un doublon est ignoré, une perte est dite.
 */
import { u16, u8 } from "../format/mpegts";

/** En-tête fixe d'un paquet RTP (RFC 3550 §5.1). */
const HEADER = 12;
/** Paquets gardés en attendant celui qui manque. */
const DEPTH = 32;

/**
 * La charge utile d'un paquet RTP : sources contributives, extension et
 * bourrage retirés (RFC 3550 §5.1, §5.3.1).
 *
 * @returns `null` si ce n'est pas un paquet RTP entier
 */
export function rtpPayload(packet: Uint8Array): Uint8Array | null {
  const first = u8(packet, 0);
  if (packet.length < HEADER || first >> 6 !== 2) return null;
  let from = HEADER + 4 * (first & 15);
  if ((first & 0x10) !== 0) from += 4 + 4 * u16(packet, from + 2);
  const to = packet.length - ((first & 0x20) === 0 ? 0 : (packet.at(-1) ?? 0));
  return from > to ? null : packet.subarray(from, to);
}

/** Où vont les paquets remis dans l'ordre. */
export interface IRtpOrderOptions {
  /** Une charge utile, dans l'ordre d'émission. */
  readonly onPayload: (payload: Uint8Array) => void;
  /** `count` paquets ne viendront plus. */
  readonly onLoss?: ((count: number) => void) | undefined;
}

/**
 * Remet dans l'ordre les paquets d'une source (numéros sur 16 bits, RFC 3550
 * §5.1).
 *
 * @returns la fonction à appeler à chaque paquet reçu ; ses octets sont gardés
 *   tels quels, l'appelant ne doit pas les réécrire
 */
export function createRtpOrder(
  options: IRtpOrderOptions,
): (packet: Uint8Array) => void {
  /** Le numéro attendu ; −1 : aucun paquet encore. */
  let next = -1;
  const early = new Map<number, Uint8Array>();
  const drain = (): void => {
    for (;;) {
      const payload = early.get(next);
      if (payload === undefined) return;
      early.delete(next);
      next = (next + 1) & 0xffff;
      options.onPayload(payload);
    }
  };
  return (packet) => {
    const payload = rtpPayload(packet);
    if (payload === null) return;
    const seq = u16(packet, 2);
    if (next === -1) next = seq;
    const ahead = (seq - next) & 0xffff;
    if (ahead >= 0x8000) return; // en retard, ou un doublon
    if (ahead === 0) {
      next = (next + 1) & 0xffff;
      options.onPayload(payload);
      if (early.size > 0) drain();
      return;
    }
    early.set(seq, payload);
    if (early.size < DEPTH) return;
    // Il ne viendra plus : on repart du plus proche qu'on a.
    const lost = Math.min(...[...early.keys()].map((s) => (s - next) & 0xffff));
    next = (next + lost) & 0xffff;
    options.onLoss?.(lost);
    drain();
  };
}
