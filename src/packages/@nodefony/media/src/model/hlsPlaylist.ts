/**
 * Ce qu'un manifeste HLS principal annonce (RFC 8216 §4.3.4), lu des
 * attributs déjà séparés d'une ligne : des mots de la norme aux types de la
 * lib. Fonctions pures, sans navigateur ni lecteur HLS.
 */
/** Une variante (RFC 8216 §4.3.4.2, `EXT-X-STREAM-INF`). `null` : l'attribut, facultatif, est absent. */
export interface IHlsVariant {
  /** `BANDWIDTH`, bit/s, le seul obligatoire. */
  readonly bandwidth: number;
  /** `AVERAGE-BANDWIDTH`, bit/s. */
  readonly averageBandwidth: number | null;
  /** `CODECS` (RFC 6381). */
  readonly codecs: string | null;
  /** `RESOLUTION`, en pixels. */
  readonly resolution: {
    readonly width: number;
    readonly height: number;
  } | null;
  /** `FRAME-RATE`, images par seconde. */
  readonly frameRate: number | null;
  /** `AUDIO` : le groupe de rendus son de cette variante. */
  readonly audio: string | null;
}
/** Un rendu son (RFC 8216 §4.3.4.1, `EXT-X-MEDIA`, `TYPE=AUDIO`). */
export interface IHlsAudioRendition {
  /**
   * `GROUP-ID` : celui que {@link IHlsVariant.audio} cite ; vide : le manifeste
   * l'omet, contre la norme.
   */
  readonly groupId: string;
  /** Unique dans SON groupe seulement (§4.3.4.1.1). */
  readonly name: string;
  /** `LANGUAGE` (RFC 5646). */
  readonly language: string | null;
  /** `DEFAULT` et `AUTOSELECT` : absents, ils valent NO. */
  readonly isDefault: boolean;
  /**
   * `AUTOSELECT` : le lecteur peut le choisir seul, sans demande de l'auditeur.
   */
  readonly autoselect: boolean;
  /** `public.accessibility.describes-video` dit l'audiodescription. */
  readonly characteristics: readonly string[];
  /** Le premier paramètre de `CHANNELS`. */
  readonly channels: number | null;
}

/** Les attributs d'une ligne, tels qu'écrits : `BANDWIDTH`, `GROUP-ID`… */
export type HlsAttributes = Readonly<Record<string, string | undefined>>;

/** Un `decimal-integer` ou `decimal-floating-point` (RFC 8216 §4.2), entier : ni `12abc`, ni `0x10`. */
const num = (v: string | undefined): number | null =>
  v !== undefined && /^\d+(?:\.\d+)?$/u.test(v) ? Number(v) : null;
/** `null` : sans `BANDWIDTH`, ce n'est pas une variante (une liste média seule). */
export const hlsVariantOf = (a: HlsAttributes): IHlsVariant | null => {
  const bandwidth = num(a["BANDWIDTH"]);
  if (bandwidth === null) return null;
  const size = /^(\d+)x(\d+)$/u.exec(a["RESOLUTION"] ?? "");
  return {
    bandwidth,
    averageBandwidth: num(a["AVERAGE-BANDWIDTH"]),
    codecs: a["CODECS"] ?? null,
    resolution:
      size === null
        ? null
        : { width: Number(size[1]), height: Number(size[2]) },
    frameRate: num(a["FRAME-RATE"]),
    audio: a["AUDIO"] ?? null,
  };
};
export const hlsRenditionOf = (a: HlsAttributes): IHlsAudioRendition => ({
  groupId: a["GROUP-ID"] ?? "",
  name: a["NAME"] ?? "",
  language: a["LANGUAGE"] ?? null,
  isDefault: a["DEFAULT"] === "YES",
  autoselect: a["AUTOSELECT"] === "YES",
  characteristics: a["CHARACTERISTICS"]?.split(",") ?? [],
  channels: num(a["CHANNELS"]?.split("/")[0]),
});
