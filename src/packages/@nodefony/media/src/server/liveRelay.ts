/**
 * Le relais du direct (ADR `0035-media-lecteur-generique.md`, § d, « Le direct ») : il
 * sert à `<nodefony-player>` (et à tout lecteur HLS) le direct qu'un
 * encodeur écrit — la diffusion TV reçue comme le signal d'une régie.
 *
 * - **La source** : liste et segments écrits par un encodeur, lus par
 *   l'application ({@link ILiveSource}). La lib ne reçoit rien et ne lance
 *   aucun processus : la réception (SRT, RTMP, diffusion) et la mise en HLS
 *   sont celles de l'application.
 * - **Le démarrage rapide** (D0) : la première réponse attend que la vidéo
 *   ait `readySegments` segments, et chaque langue un.
 * - **La variante PAFF** : détectée sur le premier segment, TS ou fMP4 ; un
 *   navigateur qui ne décode pas les trames séparées (`none`, ou rien
 *   déclaré) reçoit la variante de l'application (`reencode`), si elle en
 *   fournit une ; `merged` reçoit la copie fMP4 réassemblée
 *   ({@link mergePaffSegment}).
 * - **L'arrivée** (`entry=1&at=<ms>`) : un segment où l'on entre par l'image
 *   IDR de tête est servi intact ; sinon, il est réparé à partir de l'image clé
 *   que le flux signale (`random_access_indicator`) juste avant `at`.
 *
 * **Un rattrapage ne coûte rien quand la source n'en a pas besoin** : un flux
 * conforme (progressif, GOP fermé, une IDR en tête de chaque segment) est
 * servi octet pour octet.
 */
import { hasFieldPictures, splitNals } from "../format/h264";
import { countSegments, entryKeys } from "../format/hls";
import { repairFirstDate } from "../format/fragmentDates";
import { mergePaffSegment, readPaffTrack } from "../format/paff";
import type { IPaffTrack } from "../format/paff";
import {
  NULL_PID,
  TS_PACKET,
  elementaryStream,
  entrySegment,
  findEntry,
  isAdtsOnly,
  payloadAt,
  pidOf,
  psiOf,
  videoPidOf,
} from "../format/mpegts";
import {
  PLAYLIST,
  decoded,
  isCapability,
  json,
  queryOf,
  ranged,
  readsFields,
  report,
  toResponse,
  unreadable,
} from "./reply";
import type { HlsQuery, IHlsReply, PaffCapability } from "./reply";

/** Le direct qu'un encodeur écrit : un manifeste d'entrée, des fichiers par leur nom. */
export interface ILiveSource {
  /**
   * Le nom du manifeste d'entrée : principal (variantes et langues) ou de
   * médias (une seule liste).
   */
  readonly playlist: string;
  /**
   * Un fichier de l'encodeur par son nom (`a0.m3u8`, `seg_00012.ts`…), sans
   * dossier ; `null` : pas (ou plus) là.
   */
  read(name: string): Promise<Uint8Array | null>;
}

export interface IHlsLiveRelayOptions {
  /**
   * La source d'un direct ; `null` : inconnu (404). Gardée jusqu'à
   * {@link IHlsLiveRelay.forget} — à appeler quand l'encodeur repart de zéro.
   */
  open(id: string): Promise<ILiveSource | null>;
  /**
   * La variante sans trames séparées d'un direct PAFF, fournie par
   * l'application ; `null` : pas (encore) prête — la copie est servie.
   */
  reencode?(id: string, original: ILiveSource): Promise<ILiveSource | null>;
  /**
   * Une source a échoué (réponse 502) : l'erreur entière, pour le journal. Le
   * client, lui, ne reçoit qu'un texte fixe.
   */
  onError?(id: string, error: unknown): void;
  /** Segments vidéo exigés avant la première réponse ; 2 par défaut (hls.js démarre sur 1). */
  readonly readySegments?: number;
  /** Attente au plus du premier manifeste, en ms ; 20 000 par défaut, puis 504. */
  readonly readyMs?: number;
  /** Intervalle de relecture pendant l'attente, en ms ; 250 par défaut. */
  readonly pollMs?: number;
  /** Sources gardées (directs et variantes), les moins demandées oubliées au-delà ; 32 par défaut. */
  readonly keep?: number;
}

export interface IHlsLiveRelay {
  /**
   * Répond à `{id}/{file}` : `index.m3u8` (le manifeste d'entrée), une autre
   * liste, ou un segment, par son nom.
   *
   * @param query - les paramètres de la requête (`paff`, `entry`, `at`, et
   *   `viewer`, l'identifiant du spectateur : recopié comme `paff` sur chaque
   *   adresse d'une liste, pour que l'application sache qui est encore là ;
   *   hors de {@link VIEWER}, il est ignoré)
   * @param range - l'en-tête `Range` de la requête : un segment part en `206`
   *   ou `416` (la pile média d'Apple lit par plages)
   */
  respond(
    id: string,
    file: string,
    query?: HlsQuery,
    range?: string,
  ): Promise<IHlsReply>;
  /**
   * Aux normes Fetch : répond si l'URL finit par `{id}/{fichier}`, sinon
   * `null` (la requête n'est pas pour le relais).
   */
  handle(request: Request): Promise<Response | null>;
  /** Oublie un direct (encodeur relancé, arrêté), ou tous. */
  forget(id?: string): void;
}

/** Le nom sous lequel le lecteur demande le manifeste d'entrée. */
export const LIVE_ENTRY = "index.m3u8";
/** L'identifiant d'un spectateur : lettres, chiffres, `_` et `-`, 64 au plus (un UUID y tient). */
const VIEWER = /^[\w-]{1,64}$/;
/**
 * Une liste absente d'un direct connu : l'encodeur repart. Un lecteur HLS
 * (hls.js) abandonne sur un 4xx et réessaie sur un 5xx (RFC 9110 §15.6.4,
 * `Retry-After` §10.2.3).
 */
const RETRY_S = "1";
/** Un nom de fichier, sans dossier ni chemin relatif. */
const NAME = /^[\w-][\w.-]{0,127}$/;
const TAIL = /\/([^/]+)\/([^/]+)$/;
const TYPES: Readonly<Record<string, string>> = {
  m3u8: PLAYLIST,
  ts: "video/mp2t",
  m4s: "video/iso.segment",
  mp4: "video/mp4",
  aac: "audio/aac",
  vtt: "text/vtt",
};
const extension = (name: string): string =>
  name.slice(name.lastIndexOf(".") + 1).toLowerCase();

/** Le nom de fichier d'une URI de liste : sans dossier, requête ni fragment. */
const basename = (uri: string): string =>
  (uri.split(/[?#]/)[0] ?? "").split("/").at(-1) ?? "";

/**
 * Une liste de l'encodeur, prête à relayer : chaque URI (segments, listes,
 * `URI="…"` des attributs) réduite à son nom, suivie de `suffix` — la
 * capacité PAFF recopiée, comme en VOD.
 */
export function relayPlaylist(text: string, suffix: string): string {
  return text
    .split("\n")
    .map((line) => {
      const l = line.trim();
      if (l === "") return line;
      if (!l.startsWith("#")) return `${basename(l)}${suffix}`;
      // Les fichiers du dossier (`#EXT-X-MAP`, `#EXT-X-MEDIA`) passent par
      // le relais ; une clé (`#EXT-X-KEY`, `skd://`, `data:`, URL absolue)
      // n'est pas un fichier du direct : intacte.
      if (/^#EXT-X-(?:SESSION-)?KEY:/.test(l)) return line;
      return line.replace(/URI="([^"]*)"/g, (whole, uri: string) =>
        /^[a-z][a-z\d+.-]*:/i.test(uri)
          ? whole
          : `URI="${basename(uri)}${suffix}"`,
      );
    })
    .join("\n");
}

/** Ce qu'une liste d'entrée annonce : la liste vidéo et celles des langues. */
function entryLists(
  name: string,
  text: string,
): { video: string | null; audio: string[] } {
  if (!text.includes("#EXT-X-STREAM-INF")) return { video: name, audio: [] };
  const lines = text.split("\n").map((l) => l.trim());
  const at = lines.findIndex((l) => l.startsWith("#EXT-X-STREAM-INF"));
  const video = lines.slice(at + 1).find((l) => l !== "" && !l.startsWith("#"));
  const audio = [
    ...text.matchAll(/^#EXT-X-MEDIA:(?=[^\n]*TYPE=AUDIO)[^\n]*URI="([^"]+)"/gm),
  ].map((m) => basename(m.at(1) ?? ""));
  return { video: video === undefined ? null : basename(video), audio };
}

/** Le premier segment d'une liste de médias. */
const firstSegment = (text: string): string | null => {
  const line = text
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l !== "" && !l.startsWith("#"));
  return line === undefined ? null : basename(line);
};

const asText = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/** Paquets entiers, dans un tampon à soi (réécrit en place ensuite). */
const packets = (bytes: Uint8Array): Uint8Array<ArrayBuffer> =>
  new Uint8Array(bytes.subarray(0, bytes.length - (bytes.length % TS_PACKET)));

/** Le segment d'initialisation d'une liste de médias fMP4 (`#EXT-X-MAP`). */
const mapOf = (text: string): string | null => {
  const uri = /^#EXT-X-MAP:[^\n]*URI="([^"]+)"/m.exec(text)?.[1];
  return uri === undefined ? null : basename(uri);
};

/**
 * Le segment code-t-il des images en trames séparées ? `null` : pas su.
 *
 * @param bytes - un segment TS, ou un segment fMP4 (`.m4s`)
 * @param init - pour un segment fMP4 : son segment d'initialisation ; il
 *   est PAFF si sa piste vidéo est entrelacée et que le segment a des trames
 *   à réassembler ({@link mergePaffSegment})
 */
export function liveFieldCoded(
  bytes: Uint8Array,
  init?: Uint8Array,
): boolean | null {
  if (init !== undefined) {
    const track = readPaffTrack(init);
    return track !== null && mergePaffSegment(track, bytes) !== null;
  }
  const ts = packets(bytes);
  const psi = psiOf(ts);
  const pid = psi === null ? null : videoPidOf(psi);
  return pid === null
    ? null
    : hasFieldPictures(elementaryStream(ts, pid, ts.length));
}

/** Les octets tels quels, sans copie (une copie seulement s'ils sont partagés). */
const owned = (b: Uint8Array): Uint8Array<ArrayBuffer> =>
  b.buffer instanceof ArrayBuffer
    ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
    : new Uint8Array(b);

/** Flux vidéo lu pour juger qu'une image est une IDR (sa première tranche). */
const ENTRY_HEAD = 32 * 1024;

/** Le PTS est un compteur de 33 bits à 90 kHz (ISO/IEC 13818-1 §2.4.3.7). */
const PTS_WRAP = 2 ** 33;
const PTS_PER_MS = 90;

/** `a − b`, tour de compteur compris : au plus un demi-tour. */
const ptsGap = (a: number, b: number): number => {
  const turns = (a - b) / PTS_WRAP;
  return (turns - Math.round(turns)) * PTS_WRAP;
};

/** Le PTS du PES qui s'ouvre dans le paquet `i` ; `NaN` s'il n'en porte pas. */
function ptsAt(ts: Uint8Array, i: number): number {
  const p = payloadAt(ts, i);
  if (p + 14 > i + TS_PACKET) return Number.NaN;
  if (ts[p] !== 0 || ts[p + 1] !== 0 || ts[p + 2] !== 1) return Number.NaN;
  if (((ts[p + 7] ?? 0) & 0x80) === 0) return Number.NaN; // PTS_DTS_flags
  return (
    (((ts[p + 9] ?? 0) >> 1) & 7) * 2 ** 30 +
    (((ts[p + 10] ?? 0) << 22) |
      (((ts[p + 11] ?? 0) >> 1) << 15) |
      ((ts[p + 12] ?? 0) << 7) |
      ((ts[p + 13] ?? 0) >> 1))
  );
}

/**
 * Le segment d'ARRIVÉE d'un direct (`entry=1`) : la vidéo commence à l'image
 * clé lisible que le flux signale ({@link findEntry}, {@link entrySegment}) —
 * la dernière avant `atMs`, sinon la première. Intact, sans copie, s'il
 * commence par une image IDR où l'on entre, ou sans image clé repérable.
 *
 * Une seule image clé est réparée, et ne peut l'être que comme entrée : le
 * lecteur doit commencer LÀ. Placé après une image clé suivante, Chrome
 * repartirait d'elle, que rien n'a réparée (mesuré le 2026-12-30).
 *
 * @param bytes - le segment ; seulement lu
 * @param atMs - l'instant visé, en ms depuis le début du segment ; `null` :
 *   aucun
 */
export function liveEntrySegment(
  bytes: Uint8Array,
  atMs: number | null = null,
): Uint8Array<ArrayBuffer> {
  const intact = owned(bytes);
  const psi = psiOf(bytes);
  const pid = psi === null ? null : videoPidOf(psi);
  if (pid === null) return intact;
  /** Débuts d'images (PES vidéo), et ceux que le flux signale comme points d'accès. */
  const starts: number[] = [];
  const signalled: number[] = [];
  /** Le plus petit PTS du segment, toutes pistes : son début, pour le lecteur. */
  let origin = Number.NaN;
  for (let i = 0; i + TS_PACKET <= bytes.length; i += TS_PACKET) {
    if (bytes[i] !== 0x47 || ((bytes[i + 1] ?? 0) & 0x40) === 0) continue;
    if (atMs !== null) {
      const pts = ptsAt(bytes, i);
      if (Number.isNaN(origin) || ptsGap(pts, origin) < 0) origin = pts;
    }
    if (pidOf(bytes, i) !== pid) continue;
    starts.push(i);
    // `random_access_indicator`, si le champ d'adaptation a des drapeaux.
    if (payloadAt(bytes, i) > i + 5 && ((bytes[i + 5] ?? 0) & 0x40) !== 0)
      signalled.push(i);
  }
  const first = starts.at(0);
  if (first === undefined) return intact;
  // La première tranche suit AUD/SPS/PPS/SEI : quelques Ko suffisent pour
  // savoir si l'image est une IDR, sans extraire tout le segment à chaque image.
  const idrAt = (k: number): boolean =>
    splitNals(elementaryStream(bytes.subarray(k), pid, ENTRY_HEAD)).find(
      (n) => n.type === 1 || n.type === 5,
    )?.type === 5;
  // Une IDR vide la mémoire du décodeur (ISO/IEC 14496-10 §8.2.5.1) : rien
  // d'avant elle n'est visé, il n'y a rien à analyser.
  const headIdr = idrAt(first);
  if (headIdr && atMs === null) return intact;
  const found = signalled.length > 0 ? signalled : starts.filter(idrAt);
  // Une image clé sans date compte comme le début du segment.
  const keys =
    atMs === null
      ? found
      : entryKeys(
          found.map((offset) => ({
            offset,
            ms: ptsGap(ptsAt(bytes, offset), origin) / PTS_PER_MS || 0,
          })),
          { start: 0, end: bytes.length, ms: 0 },
          atMs,
        );
  const wanted = keys.at(0) ?? first;
  if (headIdr && wanted === first) return intact;
  const fix = findEntry(bytes, pid, keys);
  if (fix === null) return intact;
  // Entré par une autre clé que la visée, il faut commencer là : couper.
  if (headIdr && fix.key === wanted && fix.writes.length === 0) return intact;
  const ts = new Uint8Array(bytes);
  for (const [at, value] of fix.writes) ts[at] = value;
  entrySegment(ts, pid, fix.key);
  return ts;
}

/**
 * Un segment de son AAC SEUL, commencé par une trame entière : le premier d'un
 * lancement peut s'ouvrir par la fin d'une trame AAC (la source est prise en
 * cours de route), et hls.js le refuserait en entier. Les octets orphelins
 * deviennent du bourrage ({@link entrySegment}) ; les dates ne bougent pas.
 * Un segment avec vidéo, ou déjà aligné, sort octet pour octet ; la source
 * n'est jamais réécrite.
 */
function alignedSound(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const psi = psiOf(bytes);
  if (psi === null || !isAdtsOnly(psi)) return owned(bytes);
  const ts = new Uint8Array(bytes);
  entrySegment(ts, NULL_PID, 0);
  return ts;
}

/** Ce qu'une liste recopie sur chaque adresse : la capacité PAFF, le spectateur. */
const suffixOf = (
  paff: PaffCapability | null,
  viewer: string | null,
): string => {
  const kept = [
    ...(paff === null ? [] : [`paff=${paff}`]),
    ...(viewer === null ? [] : [`viewer=${viewer}`]),
  ];
  return kept.length === 0 ? "" : `?${kept.join("&")}`;
};

/** Segments réassemblés gardés par direct (le relais en sert ~1 toutes les 2 s). */
const MERGED_KEPT = 8;

interface IFields {
  /** Des images en trames séparées. */
  readonly coded: boolean;
  /**
   * fMP4 entrelacé : la piste à réassembler pour `merged`, gardée même si le
   * segment jugé n'avait que des images entières (un flux adaptatif passe
   * d'un codage à l'autre) ; sinon `null`.
   */
  readonly track: IPaffTrack | null;
}

/**
 * Un « pas de trames séparées » est rejugé sur un segment plus récent
 * (un plan fixe peut être codé en images entières dans un flux PAFF), au
 * plus `FIELDS_REJUDGED` fois, toutes les `FIELDS_REJUDGE_MS`.
 */
const FIELDS_REJUDGED = 3;
const FIELDS_REJUDGE_MS = 4000;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export function createHlsLiveRelay(
  options: IHlsLiveRelayOptions,
): IHlsLiveRelay {
  const readySegments = Math.max(1, options.readySegments ?? 2);
  const readyMs = options.readyMs ?? 20_000;
  const pollMs = Math.max(10, options.pollMs ?? 250);
  const keep = Math.max(1, options.keep ?? 32);
  /** Par clé : `id`, ou `id` + `#reencoded`. */
  const opened = new Map<string, Promise<ILiveSource | null>>();
  /**
   * La vidéo d'une source est-elle en trames séparées ? Su une fois. `track` :
   * la piste fMP4 à réassembler, pour `merged`.
   */
  const fields = new WeakMap<
    ILiveSource,
    { verdict: Promise<IFields | null>; until: number; negatives: number }
  >();
  /** Les derniers segments réassemblés d'une source, par nom (plusieurs spectateurs). */
  const mergedOf = new WeakMap<ILiveSource, Map<string, Uint8Array>>();

  const remember = (
    key: string,
    load: () => Promise<ILiveSource | null>,
  ): Promise<ILiveSource | null> => {
    const known = opened.get(key);
    if (known !== undefined) {
      // Demandée : passe en dernière position, la plus loin de l'oubli.
      opened.delete(key);
      opened.set(key, known);
      return known;
    }
    // Un objet neuf par ouverture : ce que le relais sait d'une source (prête,
    // trames séparées, segments réassemblés) finit avec `forget`, même si
    // l'application rend toujours le même objet.
    const source = load().then((s) =>
      s === null
        ? null
        : { playlist: s.playlist, read: (name: string) => s.read(name) },
    );
    opened.set(key, source);
    for (const old of opened.keys()) {
      if (opened.size <= keep) break;
      opened.delete(old);
    }
    // Un échec ou une absence ne sont pas gardés : la demande suivante réessaie.
    const drop = (): void => {
      if (opened.get(key) === source) opened.delete(key);
    };
    source.then((s) => (s === null ? drop() : undefined), drop);
    return source;
  };

  const readText = async (
    source: ILiveSource,
    name: string,
  ): Promise<string | null> => {
    const bytes = await source.read(name);
    return bytes === null ? null : asText(bytes);
  };

  /** Le direct a-t-il assez de segments pour une première réponse ? */
  const isReady = async (source: ILiveSource): Promise<boolean> => {
    const entry = await readText(source, source.playlist);
    if (entry === null) return false;
    const { video, audio } = entryLists(source.playlist, entry);
    if (video === null) return false;
    const lists = [video, ...audio];
    const texts = await Promise.all(
      lists.map((name) =>
        name === source.playlist
          ? Promise.resolve(entry)
          : readText(source, name),
      ),
    );
    return texts.every(
      (t, i) => t !== null && countSegments(t) >= (i === 0 ? readySegments : 1),
    );
  };

  /**
   * Les sources déjà prêtes : une liste rechargée à chaque segment, par chaque
   * spectateur, ne fait pas relire toutes les autres. Un encodeur qui repart
   * de zéro passe par `forget`, donc par une ouverture neuve.
   */
  const started = new WeakSet<ILiveSource>();
  const ready = async (source: ILiveSource): Promise<boolean> => {
    if (started.has(source)) return true;
    const end = Date.now() + readyMs;
    for (;;) {
      if (await isReady(source)) {
        started.add(source);
        return true;
      }
      if (Date.now() >= end) return false;
      await sleep(pollMs);
    }
  };

  /**
   * Trames séparées ? Lu sur le premier segment vidéo listé : un « oui » tient
   * pour la source, un « non » est rejugé (cf `FIELDS_REJUDGED`).
   */
  const fieldsOf = (source: ILiveSource): Promise<IFields | null> => {
    const known = fields.get(source);
    if (known !== undefined && Date.now() < known.until) return known.verdict;
    const negatives = known?.negatives ?? 0;
    const verdict = (async (): Promise<IFields | null> => {
      const entry = await readText(source, source.playlist);
      const video =
        entry === null ? null : entryLists(source.playlist, entry).video;
      const list =
        video === null
          ? null
          : video === source.playlist
            ? entry
            : await readText(source, video);
      const first = list === null ? null : firstSegment(list);
      if (list === null || first === null) return null;
      const bytes = await source.read(first);
      if (bytes === null) return null;
      if (extension(first) === "ts") {
        const coded = liveFieldCoded(bytes);
        return coded === null ? null : { coded, track: null };
      }
      const map = mapOf(list);
      const init = map === null ? null : await source.read(map);
      if (init === null) return null;
      const track = readPaffTrack(init);
      const coded = track !== null && mergePaffSegment(track, bytes) !== null;
      return { coded, track };
    })();
    const entry = {
      verdict,
      until: Number.POSITIVE_INFINITY,
      negatives,
    };
    fields.set(source, entry);
    verdict.then(
      (v) => {
        // Pas su (rien d'écrit encore) : la demande suivante relira.
        if (v === null) fields.delete(source);
        else if (!v.coded && negatives + 1 < FIELDS_REJUDGED) {
          entry.negatives = negatives + 1;
          entry.until = Date.now() + FIELDS_REJUDGE_MS;
        }
        return undefined;
      },
      () => fields.delete(source),
    );
    return verdict;
  };

  /** Un segment fMP4 de la copie, réassemblé ; gardé parmi les derniers. */
  const merged = (
    source: ILiveSource,
    track: IPaffTrack,
    name: string,
    bytes: Uint8Array,
  ): Uint8Array => {
    let kept = mergedOf.get(source);
    if (kept === undefined)
      mergedOf.set(source, (kept = new Map<string, Uint8Array>()));
    const known = kept.get(name);
    if (known !== undefined) return known;
    // Rien à réassembler (son, initialisation, images entières) : tel quel —
    // gardé aussi, pour ne pas le réanalyser à la demande suivante.
    const out = mergePaffSegment(track, bytes) ?? bytes;
    kept.set(name, out);
    for (const old of kept.keys()) {
      if (kept.size <= MERGED_KEPT) break;
      kept.delete(old);
    }
    return out;
  };

  /** La source à servir pour cette capacité : la copie, ou la variante. */
  const pick = async (
    id: string,
    original: ILiveSource,
    paff: PaffCapability | null,
  ): Promise<ILiveSource> => {
    if (options.reencode === undefined || readsFields(paff)) return original;
    if ((await fieldsOf(original))?.coded !== true) return original;
    const variant = await remember(
      `${id}#reencoded`,
      async () => (await options.reencode?.(id, original)) ?? null,
    );
    return variant ?? original;
  };

  /** `at` de la requête : des millisecondes entières, sinon `null`. */
  const instantOf = (at = ""): number | null =>
    /^\d+$/.test(at) ? Number(at) : null;

  const answer = async (
    id: string,
    file: string,
    query: HlsQuery,
  ): Promise<IHlsReply> => {
    if (!NAME.test(file) || !(extension(file) in TYPES))
      return json(404, "fichier inconnu");
    const declared = query["paff"];
    const paff = isCapability(declared) ? declared : null;
    const asked = query["viewer"] ?? "";
    const viewer = VIEWER.test(asked) ? asked : null;
    try {
      const original = await remember(id, () => options.open(id));
      if (original === null) return json(404, "direct inconnu");
      const entry = file === LIVE_ENTRY || file === original.playlist;
      // La première réponse attend les segments : la PAFF se lit sur le premier.
      if (entry && !(await ready(original)))
        return json(504, "direct pas prêt");
      const source = await pick(id, original, paff);
      if (entry && source !== original && !(await ready(source)))
        return json(504, "variante pas prête");
      const name = entry ? source.playlist : file;
      const bytes = await source.read(name);
      const ext = extension(name);
      if (bytes === null) {
        if (ext !== "m3u8") return json(404, "fichier absent");
        const wait = json(503, "liste pas encore écrite");
        return {
          ...wait,
          headers: { ...wait.headers, "retry-after": RETRY_S },
        };
      }
      const track =
        paff === "merged" &&
        source === original &&
        (ext === "m4s" || ext === "mp4")
          ? ((await fieldsOf(original))?.track ?? null)
          : null;
      if (ext === "m3u8")
        return {
          status: 200,
          // Le direct change à chaque segment.
          headers: { "content-type": PLAYLIST, "cache-control": "no-cache" },
          body: relayPlaylist(asText(bytes), suffixOf(paff, viewer)),
        };
      const whole = track === null ? bytes : merged(source, track, name, bytes);
      // Des images entières, l'image clé de tête mal datée par le muxeur. Des
      // trames séparées : leurs dates ont leur propre règle (`merged`).
      const repaired =
        ext === "m4s" && (await fieldsOf(source))?.coded !== true
          ? repairFirstDate(whole)
          : null;
      return {
        status: 200,
        headers: {
          "content-type": TYPES[ext] ?? "application/octet-stream",
          // Un encodeur relancé renumérote depuis 0 : jamais gardé.
          "cache-control": "no-store",
        },
        body:
          ext === "ts" && query["entry"] === "1"
            ? liveEntrySegment(bytes, instantOf(query["at"]))
            : (repaired ?? (ext === "ts" ? alignedSound(whole) : owned(whole))),
      };
    } catch (error) {
      report(options, id, error);
      return unreadable();
    }
  };

  const respond = async (
    id: string,
    file: string,
    query: HlsQuery = {},
    range?: string,
  ): Promise<IHlsReply> => ranged(await answer(id, file, query), range);

  return {
    respond,
    async handle(request) {
      const url = new URL(request.url);
      const tail = TAIL.exec(url.pathname);
      const name = tail?.at(1);
      const file = tail?.at(2);
      if (name === undefined || file === undefined || !NAME.test(file))
        return null;
      const id = decoded(name);
      if (id === null) return toResponse(json(400, "adresse invalide"));
      return toResponse(
        await respond(
          id,
          file,
          queryOf(url),
          request.headers.get("range") ?? undefined,
        ),
      );
    },
    forget(id) {
      if (id === undefined) opened.clear();
      else {
        opened.delete(id);
        opened.delete(`${id}#reencoded`);
      }
    },
  };
}
