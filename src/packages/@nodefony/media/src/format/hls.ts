/**
 * HLS (RFC 8216) côté production : découper un enregistrement en segments sur
 * ses images clés, écrire le manifeste de VOD et le manifeste principal
 * (rendus audio, variantes), lire ce qu'il faut d'un manifeste de direct pour
 * reprendre sa numérotation, et choisir où ENTRER dans un segment.
 *
 * Module pur et isomorphe : des valeurs en entrée, du texte en sortie. La
 * lecture des rendus audio d'un manifeste principal est dans le modèle
 * (`parseAudioRenditions`).
 */

/** Une image clé d'un enregistrement : son temps et sa position dans le fichier. */
export interface IKeyframe {
  /** Temps depuis le début de l'enregistrement, en ms. */
  readonly ms: number;
  /** Position dans le fichier, en octets. */
  readonly offsetBytes: number;
}

/** Un segment HLS : une plage d'octets du fichier source et sa durée. */
export interface ISegment {
  /** Première et dernière+1 position, en octets du fichier source. */
  readonly startByte: number;
  /** Le rang qui suit son dernier octet. */
  readonly endByte: number;
  /** Sa durée, en ms. */
  readonly ms: number;
}

/**
 * Découpe un enregistrement en segments d'environ `target` ms, chacun
 * commençant sur une image clé (le premier au début du fichier, avec la
 * PAT/PMT d'origine). La durée du dernier se déduit du débit moyen.
 *
 * @param idx - les images clés, temps et positions croissants
 * @param size - taille du fichier, en octets
 * @param target - durée visée d'un segment, en ms
 * @param first - durée visée du PREMIER segment (démarrage rapide : moins
 *   d'octets avant la première image) ; `target` par défaut
 */
export function planSegments(
  idx: readonly IKeyframe[],
  size: number,
  target: number,
  first = target,
): ISegment[] {
  const points = [{ ms: 0, offsetBytes: 0 }];
  for (const e of idx) {
    const prev = points.at(-1);
    const want = points.length === 1 ? first : target;
    if (prev !== undefined && e.ms - prev.ms >= want && e.offsetBytes < size)
      points.push(e);
  }
  const last = idx.at(-1);
  const rate =
    last !== undefined && last.ms > 0 ? last.offsetBytes / last.ms : 0;
  const totalMs =
    last !== undefined && rate > 0
      ? last.ms + Math.max(0, size - last.offsetBytes) / rate
      : 0;
  return points.map((p, i) => {
    const next = points.at(i + 1);
    return {
      startByte: p.offsetBytes,
      endByte: next?.offsetBytes ?? size,
      ms: Math.max(1, (next?.ms ?? totalMs) - p.ms),
    };
  });
}

/**
 * Le manifeste de médias d'une VOD (RFC 8216 §4.3.3) : version 3 (durées
 * décimales), `EXT-X-TARGETDURATION` arrondie par excès (§4.3.3.1 : aucune
 * durée arrondie ne la dépasse), `EXT-X-ENDLIST`.
 *
 * @param uri - l'adresse du segment `n` (compté de 0)
 */
export function vodPlaylist(
  segments: readonly ISegment[],
  uri: (n: number) => string,
): string {
  const target = Math.ceil(Math.max(1, ...segments.map((s) => s.ms / 1000)));
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    "#EXT-X-PLAYLIST-TYPE:VOD",
    `#EXT-X-TARGETDURATION:${target}`,
    "#EXT-X-MEDIA-SEQUENCE:0",
  ];
  segments.forEach((s, n) => {
    lines.push(`#EXTINF:${(s.ms / 1000).toFixed(3)},`, uri(n));
  });
  lines.push("#EXT-X-ENDLIST", "");
  return lines.join("\n");
}

/** Un segment d'enregistrement tel que son manifeste le nomme (D17). */
export interface IEventSegment {
  /** Son adresse, telle qu'écrite dans le manifeste (relative à lui). */
  readonly uri: string;
  /** `EXTINF`, en s. */
  readonly durationS: number;
  /** L'heure réelle de son premier échantillon (`EXT-X-PROGRAM-DATE-TIME`). */
  readonly date?: Date;
}

/**
 * Le manifeste d'un enregistrement découpé (D17), relu PENDANT qu'il
 * s'écrit : segments fMP4 (RFC 8216 §3.3) et leur section d'initialisation
 * (`EXT-X-MAP`, §4.3.2.5 ; version 6, §7) ; type `EVENT` (§4.3.3.5 : on n'y
 * fait qu'ajouter, §6.2.1) ; `EXT-X-ENDLIST` une fois fini (§4.3.3.4).
 *
 * `targetS` se déclare au départ (`segmentSeconds` du découpage) : la
 * `EXT-X-TARGETDURATION` ne change jamais (§6.2.1) ; un segment plus long,
 * arrondi (§4.3.3.1), la relève — ce qui n'arrive que si un groupe
 * d'images dépasse le segment.
 *
 * Tenu au fil de l'eau : `add` ajoute les lignes d'UN segment (O(1)), et
 * `render` ne recompose que l'en-tête — un enregistrement de plusieurs
 * jours n'est jamais reparcouru.
 */
export class EventPlaylist {
  #body = "";
  #target: number;
  #count = 0;

  constructor(
    readonly map: string,
    targetS: number,
  ) {
    this.#target = Math.ceil(targetS);
  }

  /** Segments listés. */
  get length(): number {
    return this.#count;
  }

  /**
   * Ajoute un segment fini, à la suite : on n'en retire jamais (RFC 8216
   * §4.3.3.5).
   */
  add(segment: IEventSegment): void {
    const rounded = Math.round(segment.durationS);
    if (rounded > this.#target) this.#target = rounded;
    if (segment.date !== undefined)
      this.#body += `#EXT-X-PROGRAM-DATE-TIME:${segment.date.toISOString()}\n`;
    this.#body += `#EXTINF:${segment.durationS.toFixed(3)},\n${segment.uri}\n`;
    this.#count++;
  }

  /**
   * Le texte du manifeste ; `ended` : l'enregistrement est fini, plus rien ne
   * s'ajoutera.
   */
  render(ended: boolean): string {
    return `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-PLAYLIST-TYPE:EVENT\n#EXT-X-TARGETDURATION:${this.#target}\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-MAP:URI="${this.map}"\n${this.#body}${ended ? "#EXT-X-ENDLIST\n" : ""}`;
  }
}

/** {@link EventPlaylist} d'un coup : le manifeste de `segments`. */
export function eventPlaylist(
  map: string,
  segments: readonly IEventSegment[],
  options: { readonly targetS: number; readonly ended: boolean },
): string {
  const playlist = new EventPlaylist(map, options.targetS);
  for (const s of segments) playlist.add(s);
  return playlist.render(options.ended);
}

/**
 * Les images clés d'un segment où entrer pour voir l'instant `at` (ms depuis
 * le début du segment), de la meilleure à la pire : la dernière avant `at`,
 * puis les suivantes, puis les précédentes — entrer plus tôt laisserait,
 * entre l'entrée et `at`, une image clé d'où Chrome repartirait. Le début du
 * segment 0 est celui du fichier ; celui des autres, une image clé.
 *
 * @returns les positions (octets, dans le fichier) des images clés
 */
export function entryKeys(
  idx: readonly IKeyframe[],
  seg: ISegment,
  at: number,
): number[] {
  const inside = idx.filter(
    (e) => e.offsetBytes >= seg.startByte && e.offsetBytes < seg.endByte,
  );
  const origin = seg.startByte === 0 ? 0 : (inside.at(0)?.ms ?? 0);
  const before = inside.filter((e) => e.ms - origin <= at).reverse();
  const after = inside.filter((e) => e.ms - origin > at);
  return [...before.slice(0, 1), ...after, ...before.slice(1)].map(
    (e) => e.offsetBytes,
  );
}

/** Un rendu audio du manifeste principal (RFC 8216 §4.3.4.1, `EXT-X-MEDIA:TYPE=AUDIO`). */
export interface IAudioRenditionSpec {
  /** `GROUP-ID` : le groupe que les variantes citent par `AUDIO`. */
  readonly group: string;
  /** `NAME` : distinct dans le groupe (§4.3.4.1.1), dans la langue du rendu. */
  readonly name: string;
  /** `LANGUAGE` : une étiquette RFC 5646 (`fr`, `en`, `qaa`…). */
  readonly language?: string | undefined;
  /** `DEFAULT=YES` : au plus un par groupe (§4.3.4.1.1). */
  readonly isDefault: boolean;
  /**
   * `AUTOSELECT` : jamais pour une audiodescription, que l'auditeur choisit.
   * Écrit `YES` d'office pour le rendu par défaut (§4.3.4.1 : `AUTOSELECT`
   * présent DOIT valoir `YES` quand `DEFAULT=YES`).
   */
  readonly autoselect: boolean;
  /** `CHARACTERISTICS` : `public.accessibility.describes-video` pour une audiodescription. */
  readonly characteristics?: string | undefined;
  /** Attributs propres à l'application (`X-…`), recopiés tels quels avant `URI`. */
  readonly extra?: Readonly<Record<string, string>> | undefined;
  /** L'adresse de sa liste de segments. */
  readonly uri: string;
}

/** Une variante du manifeste principal (RFC 8216 §4.3.4.2, `EXT-X-STREAM-INF`). */
export interface IVariantSpec {
  /** `BANDWIDTH`, en bits/s (REQUIRED). */
  readonly bandwidth: number;
  /** `CODECS` (RFC 6381), par exemple `avc1.640028,mp4a.40.2` (SHOULD). */
  readonly codecs?: string | undefined;
  /** `AUDIO` : le groupe de rendus audio. */
  readonly audio?: string | undefined;
  /** L'adresse de sa liste de segments. */
  readonly uri: string;
}

/** L'audiodescription, au sens de RFC 8216 §4.3.4.1 (`CHARACTERISTICS`). */
export const DESCRIBES_VIDEO = "public.accessibility.describes-video";

/**
 * Le manifeste principal : rendus audio puis variantes. Les valeurs ne sont
 * pas échappées : un `NAME` ou une `URI` ne doivent contenir ni guillemet ni
 * fin de ligne (RFC 8216 §4.2, `quoted-string`).
 */
export function masterPlaylist(
  renditions: readonly IAudioRenditionSpec[],
  variants: readonly IVariantSpec[],
  version = 3,
): string {
  const yes = (b: boolean) => (b ? "YES" : "NO");
  const lines = ["#EXTM3U", `#EXT-X-VERSION:${version}`];
  for (const r of renditions) {
    const attrs = [
      "TYPE=AUDIO",
      `GROUP-ID="${r.group}"`,
      `NAME="${r.name}"`,
      ...(r.language === undefined ? [] : [`LANGUAGE="${r.language}"`]),
      `DEFAULT=${yes(r.isDefault)}`,
      `AUTOSELECT=${yes(r.autoselect || r.isDefault)}`,
      ...(r.characteristics === undefined
        ? []
        : [`CHARACTERISTICS="${r.characteristics}"`]),
      ...Object.entries(r.extra ?? {}).map(([k, v]) => `${k}=${v}`),
      `URI="${r.uri}"`,
    ];
    lines.push(`#EXT-X-MEDIA:${attrs.join(",")}`);
  }
  for (const v of variants) {
    const attrs = [
      `BANDWIDTH=${v.bandwidth}`,
      ...(v.codecs === undefined ? [] : [`CODECS="${v.codecs}"`]),
      ...(v.audio === undefined ? [] : [`AUDIO="${v.audio}"`]),
    ];
    lines.push(`#EXT-X-STREAM-INF:${attrs.join(",")}`, v.uri);
  }
  return `${lines.join("\n")}\n`;
}

/** Nombre de segments listés par un manifeste de médias (ses `#EXTINF`, RFC 8216 §4.3.2.1). */
export const countSegments = (playlist: string): number =>
  playlist.match(/^#EXTINF:/gm)?.length ?? 0;

/**
 * Numéro qui suit le dernier segment d'un manifeste de direct — pour qu'une
 * relance de l'encodeur continue la numérotation : le numéro d'un segment ne
 * doit ni décroître ni resservir (RFC 8216 §6.2.2). Sans
 * `EXT-X-MEDIA-SEQUENCE`, le premier segment porte le numéro 0 (§4.3.3.2).
 *
 * @returns le prochain numéro, ou `null` si le manifeste ne liste aucun segment
 */
export function nextSequence(playlist: string): number | null {
  const m = /^#EXT-X-MEDIA-SEQUENCE:(\d+)\s*$/m.exec(playlist);
  const n = countSegments(playlist);
  return n === 0 ? null : Number(m?.[1] ?? 0) + n;
}
