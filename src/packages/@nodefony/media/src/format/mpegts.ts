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

/** L'octet `i`, 0 au-delà de la fin. @internal */
export const u8 = (b: Uint8Array, i: number): number => b[i] ?? 0;

/** Deux octets, poids fort d'abord. @internal */
export const u16 = (b: Uint8Array, i: number): number =>
  ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0);

/** PID (13 bits) du paquet TS qui commence à `i`. */
export const pidOf = (p: Uint8Array, i: number): number =>
  u16(p, i + 1) & 0x1fff;

/**
 * Le PID de la PMT du premier programme de la PAT qui s'ouvre au début du
 * paquet `p` (§2.4.4.3) ; −1 : aucun.
 * @internal
 */
export function pmtPidOf(p: Uint8Array): number {
  // Section PAT : pointer_field, puis 8 octets d'en-tête ; 1er programme non nul.
  const sec = 5 + u8(p, 4);
  const len = u16(p, sec + 1) & 0xfff;
  // Une longueur de section qui ment ne fait rien lire hors du paquet.
  const end = Math.min(sec + 3 + len - 4, TS_PACKET);
  for (let at = sec + 8; at + 4 <= end; at += 4)
    if (u16(p, at) !== 0) return u16(p, at + 2) & 0x1fff;
  return -1;
}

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
      pmtPid = pmtPidOf(pat);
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
export const videoPidOf = (psi: Uint8Array): number | null =>
  streamsOf(psi).find((s) => s.type === STREAM_H264)?.pid ?? null;

/** Le son AAC en ADTS (ISO/IEC 13818-1, table 2-34). */
const STREAM_ADTS = 0x0f;

/**
 * Un segment de son AAC seul : la PMT ne déclare rien d'autre. Un codec vidéo
 * que la lib ne lit pas (HEVC) n'est pas du son.
 * @internal
 */
export function isAdtsOnly(psi: Uint8Array): boolean {
  const streams = streamsOf(psi);
  return streams.length > 0 && streams.every((s) => s.type === STREAM_ADTS);
}

/** Un flux déclaré par la PMT (ISO/IEC 13818-1 §2.4.4.8). */
export interface ITsStream {
  /** `stream_type` (tableau 2-34) : 0x1b H.264, 0x0f AAC en ADTS. */
  readonly type: number;
  /** Le PID de ses paquets (13 bits). */
  readonly pid: number;
  /** Code de langue ISO 639-2 de son descripteur (§2.6.18), en minuscules ; `null` : pas dite. */
  readonly lang: string | null;
}

/** `descriptor_tag` du descripteur de langue (§2.6.18). */
const LANGUAGE_TAG = 0x0a;

/** La langue déclarée entre `from` et `to` (les descripteurs d'un flux). */
function languageOf(b: Uint8Array, from: number, to: number): string | null {
  for (let d = from; d + 5 <= to; d += 2 + (b[d + 1] ?? 0)) {
    if (b[d] !== LANGUAGE_TAG) continue;
    const code = String.fromCharCode(
      b[d + 2] ?? 0,
      b[d + 3] ?? 0,
      b[d + 4] ?? 0,
    ).toLowerCase();
    return /^[a-z]{3}$/.test(code) ? code : null;
  }
  return null;
}

/**
 * Les flux que la PMT de {@link psiOf} déclare (§2.4.4.8), dans son ordre.
 * @internal
 */
export function streamsOf(psi: Uint8Array): ITsStream[] {
  const streams: ITsStream[] = [];
  const i = TS_PACKET; // 2e paquet : la PMT
  if (psi[i] !== 0x47) return streams;
  const sec = i + 5 + (psi[i + 4] ?? 0);
  const len = u16(psi, sec + 1) & 0xfff;
  const end = Math.min(sec + 3 + len - 4, i + TS_PACKET);
  const infoLen = u16(psi, sec + 10) & 0xfff;
  for (let p = sec + 12 + infoLen; p + 5 <= end;) {
    const next = p + 5 + (u16(psi, p + 3) & 0xfff);
    streams.push({
      type: psi[p] ?? 0,
      pid: u16(psi, p + 1) & 0x1fff,
      lang: languageOf(psi, p + 5, Math.min(next, end)),
    });
    p = next;
  }
  return streams;
}

/**
 * Où commence la charge utile du paquet `i`, champ d'adaptation passé ; la fin
 * du paquet s'il n'en a pas (§2.4.3.3).
 * @internal
 */
export function payloadAt(ts: Uint8Array, i: number): number {
  const afc = ((ts[i + 3] ?? 0) >> 4) & 3;
  if ((afc & 1) === 0) return i + TS_PACKET;
  return i + 4 + ((afc & 2) !== 0 ? 1 + (ts[i + 4] ?? 0) : 0);
}

/** Une date de 33 bits écrite sur 5 octets à `p` (§2.4.3.7). */
const stampAt = (b: Uint8Array, p: number): number =>
  (((b[p] ?? 0) >> 1) & 7) * 2 ** 30 +
  (((b[p + 1] ?? 0) << 22) |
    (((b[p + 2] ?? 0) >> 1) << 15) |
    ((b[p + 3] ?? 0) << 7) |
    ((b[p + 4] ?? 0) >> 1));

/**
 * Les dates du PES qui s'ouvre dans le paquet `i` (§2.4.3.7) ; `dts` vaut
 * `pts` s'il n'est pas écrit. `null` : pas un début de PES, ou sans date.
 * @internal
 */
export function pesTimes(
  ts: Uint8Array,
  i: number,
): { pts: number; dts: number } | null {
  const p = payloadAt(ts, i);
  const end = i + TS_PACKET;
  if (p + 14 > end) return null;
  if (ts[p] !== 0 || ts[p + 1] !== 0 || ts[p + 2] !== 1) return null;
  const flags = (ts[p + 7] ?? 0) >> 6; // PTS_DTS_flags
  if ((flags & 2) === 0) return null;
  const pts = stampAt(ts, p + 9);
  const dts = flags === 3 && p + 19 <= end ? stampAt(ts, p + 14) : pts;
  return { pts, dts };
}

/** Le PTS est un compteur de 33 bits à 90 kHz (§2.4.3.7). */
const PTS_WRAP = 2 ** 33;

/**
 * `a − b` en unités de 90 kHz, tour de compteur compris : au plus un demi-tour.
 * @internal
 */
export const ptsGap = (a: number, b: number): number => {
  const turns = (a - b) / PTS_WRAP;
  return (turns - Math.round(turns)) * PTS_WRAP;
};

/** Un flux élémentaire, et où chacun de ses octets se trouve dans le TS. */
export interface IElementaryStreamMap {
  /** Le flux élémentaire : les charges utiles bout à bout (une copie). */
  readonly es: Uint8Array<ArrayBuffer>;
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
export const mapElementaryStream = (
  ts: Uint8Array,
  pid: number,
  limit: number,
): IElementaryStreamMap => extract(ts, pid, limit, false);

/** Le flux élémentaire d'un PID, seul (cf {@link mapElementaryStream}). */
export const elementaryStream = (
  ts: Uint8Array,
  pid: number,
  limit: number,
): Uint8Array<ArrayBuffer> => mapElementaryStream(ts, pid, limit).es;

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

/** Octets de TS examinés à l'entrée : de quoi couvrir un groupe d'images en HD. */
const ENTRY_SCAN = 3_000_000;
/** Octets examinés d'abord : des paquets entiers. */
const ENTRY_FIRST = 188 * 1400;

/**
 * Octets gardés de chaque NAL : l'en-tête de tranche, table de poids comprise
 * (ISO/IEC 14496-10 §7.3.3), ou un SPS avec ses matrices.
 */
const NAL_HEAD = 512;

/** Un bit par type de NAL que `planEntry` lit : tranche (1), IDR (5), SPS (7), PPS (8). */
const PLANNED = (1 << 1) | (1 << 5) | (1 << 7) | (1 << 8);

/**
 * Le flux élémentaire d'un PID réduit au DÉBUT de chaque NAL : tout ce que lit
 * `planEntry`, sans extraire les images. Codes de début (`00 00 01`) reconnus
 * à cheval sur deux paquets compris ; `tsOffset` vaut pour les octets d'un NAL
 * et pour le `01` qui le précède.
 * @internal Exporté pour les tests ; hors de l'API publiée (`stripInternal`).
 */
export const mapNalHeads = (
  ts: Uint8Array,
  pid: number,
): IElementaryStreamMap => extract(ts, pid, ts.length, true);

/** {@link mapElementaryStream}, ou {@link mapNalHeads} (`heads`). */
function extract(
  ts: Uint8Array,
  pid: number,
  limit: number,
  heads: boolean,
): IElementaryStreamMap {
  // Jamais plus que la source : un code de début écrit en remplace un sauté.
  const es = new Uint8Array(Math.min(ts.length, limit + TS_PACKET));
  /** Début de chaque morceau contigu : dans `es`, puis dans le TS. */
  const esAt: number[] = [];
  const tsAt: number[] = [];
  let size = 0;
  let started = false;
  /** Zéros qui précèdent l'octet courant. */
  let zeros = 0;
  /** Octets du NAL en cours encore à garder. */
  let keep = 0;
  const run = (at: number): void => {
    esAt.push(size);
    tsAt.push(at);
  };
  for (let i = 0; i + TS_PACKET <= ts.length && size < limit; i += TS_PACKET) {
    if (ts[i] !== 0x47 || pidOf(ts, i) !== pid) continue;
    let at = payloadAt(ts, i);
    if (((ts[i + 1] ?? 0) & 0x40) !== 0) {
      started = true;
      at += 9 + (ts[at + 8] ?? 0); // en-tête PES
    }
    const end = i + TS_PACKET;
    if (!started || at >= end) continue;
    run(at);
    if (!heads) {
      es.set(ts.subarray(at, end), size);
      size += end - at;
      continue;
    }
    while (at < end) {
      if (keep === 0 && zeros === 0) {
        // Hors de tout début de NAL : le saut de `splitNals`, jusqu'au
        // prochain code de début ou aux deux derniers octets du paquet.
        let j = at + 2;
        while (j < end) {
          const c = ts[j] ?? 0;
          if (c > 1) j += 3;
          else if (c === 0) j++;
          else if (ts[j - 1] === 0 && ts[j - 2] === 0) break;
          else j += 3;
        }
        at = j - 2;
        if (at >= end) break;
      }
      const b = ts[at++] ?? 0;
      const code = b === 1 && zeros >= 2;
      zeros = b === 0 ? zeros + 1 : 0;
      if (keep > 0) {
        es[size++] = b;
        // Ni tranche, ni SPS, ni PPS : l'octet d'en-tête suffit.
        keep =
          keep === NAL_HEAD && ((PLANNED >> (b & 0x1f)) & 1) === 0
            ? 0
            : keep - 1;
      } else if (code) {
        // Le code de début, sauté : `es` est à zéro. Son `01` a sa place dans
        // la table : il peut finir un paquet, le NAL commence au suivant.
        size += 2;
        run(at - 1);
        es[size++] = 1;
      }
      if (code) keep = NAL_HEAD;
    }
  }
  /** Le rang dans le TS de l'octet `i` : celui de son morceau, plus l'écart. */
  const tsOffset = (i: number): number => {
    let lo = 0;
    let hi = esAt.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((esAt[mid] ?? 0) <= i) lo = mid;
      else hi = mid - 1;
    }
    return (tsAt[lo] ?? 0) + i - (esAt[lo] ?? 0);
  };
  return { es: es.subarray(0, size), tsOffset };
}

/**
 * `nal_unit_type` 12 (`nal_ref_idc` 0) : du remplissage, qu'un décodeur saute
 * (ISO/IEC 14496-10 §7.4.1, tableau 7-1). Le contenu reste celui de l'image,
 * là où la norme écrit des `0xFF` (§7.3.2.7) : personne ne le lit.
 *
 * PAS un type « non spécifié » (0, 24 à 31), que la norme permet aussi :
 * hls.js 1.7.5 le jette et, quand l'image finit dans le PES suivant, colle
 * cette fin au NAL d'avant, le SEI, qui fait tomber le décodeur de Chrome.
 * Mesuré le 2026-12-31 sur un direct 1080i : 9 clés refusées sur 226, 0 avec
 * le type 12, et 0 aussi avec le type 30 si hls.js garde ce NAL.
 */
const IGNORED_NAL_HEADER = 0x0c;
/**
 * Ce qui annonce une image (§7.4.1.2.3) part avec elle. Laissé seul, un
 * délimiteur ouvre une image sans tranche : hls.js y met celle d'après, à la
 * date de l'image retirée.
 */
const NAL_SEI = 6;
const NAL_AUD = 9;

/**
 * Rend une image clé de `ts` lisible par un décodeur qui part d'elle (cf
 * `planEntry`) : les MMCO qui visent des images d'avant elle sont réécrites
 * en place, à longueur égale — aucun octet ne bouge ; les images à retirer
 * (B de tête d'un GOP ouvert, qui visent le groupe précédent) passent, NAL par
 * NAL — tranches, délimiteur et SEI —, à un type que le décodeur ignore, un octet chacun :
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
  const fix = findEntry(ts, videoPid, keys);
  if (fix === null) return null;
  for (const [at, value] of fix.writes) ts[at] = value;
  return fix.key;
}

/**
 * Une image clé où entrer, et les octets à y changer.
 * @internal
 */
export interface IEntryFix {
  /** Son rang dans le TS. */
  readonly key: number;
  /** `[rang dans le TS, nouvel octet][]` ; vide : lisible telle quelle. */
  readonly writes: readonly (readonly [number, number])[];
}

/**
 * La première des images clés `keys` qui peut être rendue lisible, et les
 * octets à changer pour cela (cf {@link prepareEntry}). `ts` n'est que lu :
 * l'appelant ne copie le segment que s'il y a à écrire.
 * @internal Le relais du direct s'en sert ; hors de l'API publiée.
 */
export function findEntry(
  ts: Uint8Array,
  videoPid: number,
  keys: readonly number[],
): IEntryFix | null {
  for (const k of keys) {
    // D'abord le début : la mémoire du décodeur rejoint celle de l'encodeur en
    // quelques images. Tout le reste seulement si elle ne l'a pas fait.
    let v = mapNalHeads(ts.subarray(k, k + ENTRY_FIRST), videoPid);
    let nals = splitNals(v.es);
    let plan = planEntry(nals);
    if (plan.verdict !== false && !plan.closed && k + ENTRY_FIRST < ts.length) {
      v = mapNalHeads(ts.subarray(k, k + ENTRY_SCAN), videoPid);
      nals = splitNals(v.es);
      plan = planEntry(nals);
    }
    if (plan.verdict === false) continue;
    const writes: [number, number][] = [];
    const change = (nal: Uint8Array, i: number, value: number): void => {
      const at = nal.byteOffset - v.es.byteOffset + i;
      writes.push([k + v.tsOffset(at), value]);
    };
    const patched = plan.patches.every((patch) => {
      const bytes = patchedBytes(patch);
      for (const [i, value] of bytes ?? []) change(patch.nal, i, value);
      return bytes !== null;
    });
    if (!patched) continue;
    const drops = new Set(plan.drops);
    let heads: Uint8Array[] = [];
    for (const nal of drops.size === 0 ? [] : nals) {
      if (nal.type === NAL_AUD || nal.type === NAL_SEI) heads.push(nal.data);
      else if (nal.type >= 1 && nal.type <= 5) {
        if (drops.has(nal.data))
          for (const n of [...heads, nal.data])
            change(n, 0, IGNORED_NAL_HEADER);
        heads = [];
      }
    }
    return { key: k, writes };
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
  const pes = payloadAt(ts, at);
  const afSize = pes - at - 4;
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
  const length = u16(ts, pes + 4);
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
