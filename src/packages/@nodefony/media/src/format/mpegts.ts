/**
 * MPEG-TS (ISO/IEC 13818-1) au niveau des paquets — sans démultiplexeur ni
 * décodeur : retrouver la PAT/PMT et le PID vidéo, recoller un flux
 * élémentaire, faire d'un paquet du bourrage, aligner un PES audio sur une
 * trame ADTS, et préparer un segment d'ENTRÉE (le premier qu'un lecteur
 * charge après un déplacement) pour qu'un décodeur de navigateur l'accepte.
 * Lit aussi le M2TS (paquets de 192 octets : 4 octets d'horodatage devant
 * chaque paquet de 188).
 *
 * Module pur et isomorphe : des octets en entrée, des octets en sortie.
 */
import { patchedBytes, planEntry, splitNals } from "./h264";

/** Taille d'un paquet TS, en octets (ISO/IEC 13818-1, §2.4.3.2). */
export const TS_PACKET = 188;
/** Taille d'un paquet M2TS (Blu-ray, AVCHD — hors ISO/IEC 13818-1) : 4 octets d'horodatage, puis un paquet TS. */
export const M2TS_PACKET = 192;

/** PID (13 bits) du paquet TS qui commence à `i`. */
export const pidOf = (p: Uint8Array, i: number): number =>
  ((p[i + 1] ?? 0) & 0x1f) * 256 + (p[i + 2] ?? 0);

/**
 * La PAT et la PMT d'un début de flux TS (paquets de 188 octets), à remettre
 * en tête de chaque segment : un segment pris au milieu (après un déplacement)
 * se décode alors seul, sans attendre la prochaine table. La PMT retenue est
 * celle du PREMIER programme de la PAT ; chaque table est supposée tenir dans
 * un paquet, sans champ d'adaptation (ISO/IEC 13818-1, §2.4.4.3 et §2.4.4.8).
 *
 * @returns les deux paquets bout à bout, ou `null` s'ils sont introuvables
 */
export function psiOf(ts: Uint8Array): Uint8Array<ArrayBuffer> | null {
  let pat: Uint8Array | null = null;
  let pmtPid = -1;
  for (let i = 0; i + TS_PACKET <= ts.length; i += TS_PACKET) {
    if (ts[i] !== 0x47) continue;
    const pid = pidOf(ts, i);
    // Début de section (payload_unit_start_indicator) seulement.
    if (((ts[i + 1] ?? 0) & 0x40) === 0) continue;
    if (pid === 0 && pat === null) {
      pat = ts.subarray(i, i + TS_PACKET);
      // Section PAT : pointer_field, puis 8 octets d'en-tête ; 1er programme non nul.
      const sec = i + 5 + (ts[i + 4] ?? 0);
      const len = (((ts[sec + 1] ?? 0) & 0x0f) << 8) | (ts[sec + 2] ?? 0);
      // Une longueur de section qui ment ne fait rien lire hors du paquet.
      const end = Math.min(sec + 3 + len - 4, i + TS_PACKET);
      for (let p = sec + 8; p + 4 <= end; p += 4) {
        const program = ((ts[p] ?? 0) << 8) | (ts[p + 1] ?? 0);
        if (program !== 0) {
          pmtPid = (((ts[p + 2] ?? 0) & 0x1f) << 8) | (ts[p + 3] ?? 0);
          break;
        }
      }
    } else if (pat !== null && pid === pmtPid) {
      const out = new Uint8Array(TS_PACKET * 2);
      out.set(pat);
      out.set(ts.subarray(i, i + TS_PACKET), TS_PACKET);
      return out;
    }
  }
  return null;
}

/** `stream_type` H.264 dans une PMT (ISO/IEC 13818-1, tableau 2-34). */
const STREAM_H264 = 0x1b;

/**
 * Le PID de la vidéo H.264, lu dans la PMT de {@link psiOf}.
 *
 * @returns `null` si la PMT n'en déclare pas
 */
export function videoPidOf(psi: Uint8Array): number | null {
  const i = TS_PACKET; // 2e paquet : la PMT
  if (psi[i] !== 0x47) return null;
  const sec = i + 5 + (psi[i + 4] ?? 0);
  const len = (((psi[sec + 1] ?? 0) & 0x0f) << 8) | (psi[sec + 2] ?? 0);
  const end = Math.min(sec + 3 + len - 4, i + TS_PACKET);
  const infoLen = (((psi[sec + 10] ?? 0) & 0x0f) << 8) | (psi[sec + 11] ?? 0);
  for (let p = sec + 12 + infoLen; p + 5 <= end;) {
    const type = psi[p] ?? 0;
    const pid = (((psi[p + 1] ?? 0) & 0x1f) << 8) | (psi[p + 2] ?? 0);
    const es = (((psi[p + 3] ?? 0) & 0x0f) << 8) | (psi[p + 4] ?? 0);
    if (type === STREAM_H264) return pid;
    p += 5 + es;
  }
  return null;
}

/** Un flux élémentaire, et où chacun de ses octets se trouve dans le TS. */
export interface IElementaryStreamMap {
  /** Le flux élémentaire : les charges utiles bout à bout (une copie). */
  es: Uint8Array;
  /** Le rang dans le TS de l'octet `i` du flux. */
  tsOffset(i: number): number;
}

/**
 * Le flux élémentaire d'un PID (charges utiles des PES bout à bout, en-têtes
 * PES retirés) : en diffusion, les PES vidéo ne s'alignent pas toujours sur les
 * images — seul le flux recollé se découpe en NAL.
 *
 * Les en-têtes PES sont supposés entiers dans le paquet qui les ouvre (le cas
 * de tout multiplexeur : 9 octets, plus `PES_header_data_length`, §2.4.3.6).
 *
 * @param ts - paquets de 188 octets
 * @param pid - le PID à recoller (la vidéo : {@link videoPidOf})
 * @param limit - octets de flux au plus (le paquet qui franchit la borne est gardé entier)
 */
export function mapElementaryStream(
  ts: Uint8Array,
  pid: number,
  limit: number,
): IElementaryStreamMap {
  const parts: Uint8Array[] = [];
  /** Début de chaque morceau : dans le flux, puis dans le TS. */
  const esAt: number[] = [];
  const tsAt: number[] = [];
  let size = 0;
  let started = false;
  for (let i = 0; i + TS_PACKET <= ts.length && size < limit; i += TS_PACKET) {
    if (ts[i] !== 0x47 || pidOf(ts, i) !== pid) continue;
    const afc = ((ts[i + 3] ?? 0) >> 4) & 3;
    if ((afc & 1) === 0) continue; // sans charge utile
    let off = i + 4 + ((afc & 2) !== 0 ? 1 + (ts[i + 4] ?? 0) : 0);
    if (((ts[i + 1] ?? 0) & 0x40) !== 0) {
      started = true;
      off += 9 + (ts[off + 8] ?? 0); // en-tête PES
    }
    if (!started || off >= i + TS_PACKET) continue;
    const chunk = ts.subarray(off, i + TS_PACKET);
    parts.push(chunk);
    esAt.push(size);
    tsAt.push(off);
    size += chunk.length;
  }
  const es = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    es.set(p, at);
    at += p.length;
  }
  const tsOffset = (i: number): number => {
    let lo = 0;
    let hi = esAt.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((esAt.at(mid) ?? 0) <= i) lo = mid;
      else hi = mid - 1;
    }
    return (tsAt.at(lo) ?? 0) + i - (esAt.at(lo) ?? 0);
  };
  return { es, tsOffset };
}

/** Le flux élémentaire d'un PID, seul (cf {@link mapElementaryStream}). */
export const elementaryStream = (
  ts: Uint8Array,
  pid: number,
  limit: number,
): Uint8Array => mapElementaryStream(ts, pid, limit).es;

/** Paquets 192 → 188 d'un bloc entier. */
export function stripM2ts(b: Uint8Array): Uint8Array<ArrayBuffer> {
  const n = Math.floor(b.length / M2TS_PACKET);
  const out = new Uint8Array(n * TS_PACKET);
  for (let i = 0; i < n; i++)
    out.set(
      b.subarray(i * M2TS_PACKET + 4, (i + 1) * M2TS_PACKET),
      i * TS_PACKET,
    );
  return out;
}

/** Octets de flux vidéo examinés à l'entrée : de quoi couvrir un groupe d'images en HD. */
const ENTRY_SCAN = 3_000_000;

/**
 * `nal_unit_type` 30 (`nal_ref_idc` 0) : un type « non spécifié », qui
 * n'affecte pas le décodage (ISO/IEC 14496-10 §7.4.1, tableau 7-1 : types 0
 * et 24 à 31).
 */
const IGNORED_NAL_HEADER = 0x1e;

/**
 * Rend une image clé de `ts` lisible par un décodeur qui part d'elle (cf
 * `planEntry`) : les MMCO qui visent des images d'avant elle sont réécrites
 * en place, à longueur égale — aucun octet ne bouge ; les images à retirer
 * (B de tête d'un GOP ouvert, qui visent le groupe précédent) passent, tranche
 * par tranche, à un type de NAL que le décodeur ignore — un octet chacune :
 * en diffusion un PES ne s'aligne pas toujours sur une image, le bourrage
 * d'un PES entier en emporterait une autre. Les candidates sont essayées
 * dans l'ordre.
 *
 * @param ts - paquets de 188 octets ; RÉÉCRIT en place si une candidate est retenue
 * @param videoPid - le PID de la vidéo H.264 ({@link videoPidOf})
 * @param keys - rangs dans `ts` des images clés candidates
 * @returns le rang de l'image clé retenue, ou `null` (`ts` intact)
 */
export function prepareEntry(
  ts: Uint8Array,
  videoPid: number,
  keys: readonly number[],
): number | null {
  for (const k of keys) {
    const v = mapElementaryStream(ts.subarray(k), videoPid, ENTRY_SCAN);
    const plan = planEntry(splitNals(v.es));
    if (plan.verdict === false) continue;
    const writes: [number, number][] = [];
    let ok = true;
    for (const patch of plan.patches) {
      const bytes = patchedBytes(patch);
      if (bytes === null) {
        ok = false;
        break;
      }
      const base = patch.nal.byteOffset - v.es.byteOffset;
      for (const [i, value] of bytes)
        writes.push([k + v.tsOffset(base + i), value]);
    }
    if (!ok) continue;
    for (const nal of plan.drops)
      writes.push([
        k + v.tsOffset(nal.byteOffset - v.es.byteOffset),
        IGNORED_NAL_HEADER,
      ]);
    for (const [at, value] of writes) ts[at] = value;
    return k;
  }
  return null;
}

/** PID des paquets de bourrage (ISO/IEC 13818-1, §2.4.3.3) : ignorés de tous. */
export const NULL_PID = 0x1fff;

/**
 * Fait du paquet de `ts` à `at` un paquet de bourrage (réécrit en place).
 * Rien si le paquet n'est pas entier dans `ts`.
 */
export function nullPacket(ts: Uint8Array, at: number): void {
  if (at < 0 || at + TS_PACKET > ts.length) return;
  ts.fill(0xff, at, at + TS_PACKET);
  ts.set([0x47, NULL_PID >> 8, NULL_PID & 0xff, 0x10], at);
}

/**
 * Aligne sur une trame ADTS le PES audio qui commence dans le paquet `at` :
 * un PES coupé commence par la fin de la trame précédente — hls.js, qui
 * n'a pas ce début, refuse le segment et le recharge. Les octets orphelins
 * deviennent du bourrage du champ d'adaptation, dans le même paquet ; la
 * longueur du PES baisse d'autant. Rien si le paquet ne s'y prête pas
 * (pas entier dans `ts`, pas un début de PES audio, `stream_id` 0xC0 à 0xDF, ou aucun mot de
 * synchronisation ADTS — ISO/IEC 13818-7 §6.2 — dans le paquet). `ts` est
 * réécrit en place.
 */
export function alignAdts(ts: Uint8Array, at: number): void {
  if (at < 0 || at + TS_PACKET > ts.length) return;
  const afc = ((ts[at + 3] ?? 0) >> 4) & 3;
  if ((afc & 1) === 0) return;
  const afSize = (afc & 2) !== 0 ? 1 + (ts[at + 4] ?? 0) : 0;
  const pes = at + 4 + afSize;
  const streamId = ts[pes + 3] ?? 0;
  if (ts[pes] !== 0 || ts[pes + 1] !== 0 || ts[pes + 2] !== 1) return;
  if (streamId < 0xc0 || streamId > 0xdf) return; // pas de l'audio MPEG
  const head = 9 + (ts[pes + 8] ?? 0);
  const data = pes + head;
  const end = at + TS_PACKET;
  let sync = data;
  while (
    sync + 1 < end &&
    !(ts[sync] === 0xff && ((ts[sync + 1] ?? 0) & 0xf6) === 0xf0)
  )
    sync++;
  const n = sync - data;
  if (n === 0 || sync + 1 >= end) return;
  const out = new Uint8Array(TS_PACKET).fill(0xff);
  out.set(ts.subarray(at, at + 4));
  out[3] = ((ts[at + 3] ?? 0) & 0xcf) | 0x30; // champ d'adaptation + charge
  if (afSize === 0) {
    out[4] = n - 1;
    if (n > 1) out[5] = 0; // drapeaux ; le reste, bourrage
  } else {
    out.set(ts.subarray(at + 4, at + 4 + afSize), 4);
    out[4] = afSize - 1 + n;
    // Champ de longueur 0 : il n'avait pas d'octet de drapeaux, il lui en faut un.
    if (afSize === 1) out[5] = 0;
  }
  const pesAt = 4 + afSize + n;
  out.set(ts.subarray(pes, data), pesAt);
  const length = ((ts[pes + 4] ?? 0) << 8) | (ts[pes + 5] ?? 0);
  if (length > n) {
    out[pesAt + 4] = (length - n) >> 8;
    out[pesAt + 5] = (length - n) & 0xff;
  }
  out.set(ts.subarray(sync, end), pesAt + head);
  ts.set(out, at);
}

/**
 * Prépare un segment d'ARRIVÉE pour hls.js, sans bouger un octet :
 * la vidéo avant l'image clé `k` devient du bourrage (le décodeur part de
 * `k`), ainsi que, pour chaque autre PID, les morceaux de PES commencés au
 * segment précédent, et le 1er PES audio est aligné ({@link alignAdts}) —
 * sans quoi hls.js rechargerait le segment (« AAC PES did not start with ADTS
 * header »). L'audio garde le début du segment : un lecteur neuf y
 * cale sa ligne de temps (le 1er échantillon reçu = début du segment) —
 * couper le segment la décalerait d'autant.
 *
 * @param ts - paquets de 188 octets, réécrits en place
 * @param videoPid - le PID de la vidéo
 * @param k - rang dans `ts` de l'image clé d'entrée ({@link prepareEntry})
 */
export function entrySegment(
  ts: Uint8Array,
  videoPid: number,
  k: number,
): void {
  const started = new Set<number>();
  for (let i = 0; i + TS_PACKET <= ts.length; i += TS_PACKET) {
    if (ts[i] !== 0x47) continue;
    const pid = pidOf(ts, i);
    if (pid === NULL_PID) continue;
    if (pid === videoPid) {
      if (i < k) nullPacket(ts, i);
      continue;
    }
    if (((ts[i + 1] ?? 0) & 0x40) === 0) {
      if (!started.has(pid)) nullPacket(ts, i);
    } else if (!started.has(pid)) {
      started.add(pid);
      alignAdts(ts, i);
    }
  }
}
