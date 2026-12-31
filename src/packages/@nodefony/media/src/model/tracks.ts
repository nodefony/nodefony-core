/**
 * Pistes son d'une chaîne — le sélecteur de programme de l'epic (§5
 * `TrackDescriptor` / `Program`, §9 `ProgramSelector`), réduit à la TV : UNE
 * chaîne, plusieurs pistes (français, version originale, audiodescription…),
 * une seule écoutée.
 *
 * {@link IAudioTrackSelector} est le CONTRAT que le lecteur implémente
 * (hls.js : `hls.audioTracks` / `hls.audioTrack` ; Safari :
 * `video.audioTracks`). Ce module ne connaît ni l'un ni l'autre.
 */
import type { IProgram, ITrackDescriptor, TrackRole } from "./types";

/** Une piste proposée au choix — ce que le lecteur donne au panneau. */
export interface IAudioTrackOption {
  /** Identifiant opaque, rendu tel quel à `select()`. */
  readonly id: string;
  /** Code de langue diffusé : `fra`, `qaa`, `qad`, `deu`… (ISO 639-2). */
  readonly lang: string;
  /** Nom à afficher ; vide = déduit de `lang` par {@link trackLabel}. */
  readonly label: string;
}

/** Ce que le lecteur expose pour changer de piste. */
export interface IAudioTrackSelector {
  /** Les pistes de la chaîne en cours (vide ou une seule : pas de choix à offrir). */
  readonly tracks: readonly IAudioTrackOption[];
  /** La piste écoutée, ou `null` tant que le lecteur ne le sait pas. */
  readonly selected: string | null;
  /** Bascule sur une piste. Sans effet si l'identifiant est inconnu. */
  select(id: string): void;
}

interface ILangInfo {
  label: string;
  role: TrackRole;
}

/**
 * Codes rencontrés en diffusion (TNT, IPTV). `qaa`…`qtz` sont réservés à un
 * usage local par l'ISO 639-2 ; la diffusion française y range la version
 * originale (`qaa`) et l'audiodescription (`qad`).
 */
const LANGS: Readonly<Partial<Record<string, ILangInfo>>> = Object.freeze({
  fra: { label: "Français", role: "main" },
  fre: { label: "Français", role: "main" },
  fr: { label: "Français", role: "main" },
  qaa: { label: "Version originale", role: "original" },
  qad: { label: "Audiodescription", role: "description" },
  eng: { label: "Anglais", role: "alternate" },
  en: { label: "Anglais", role: "alternate" },
  deu: { label: "Allemand", role: "alternate" },
  ger: { label: "Allemand", role: "alternate" },
  de: { label: "Allemand", role: "alternate" },
  spa: { label: "Espagnol", role: "alternate" },
  es: { label: "Espagnol", role: "alternate" },
  ita: { label: "Italien", role: "alternate" },
  it: { label: "Italien", role: "alternate" },
  por: { label: "Portugais", role: "alternate" },
  pt: { label: "Portugais", role: "alternate" },
  ara: { label: "Arabe", role: "alternate" },
  ar: { label: "Arabe", role: "alternate" },
  und: { label: "Piste", role: "alternate" },
  mul: { label: "Multilingue", role: "alternate" },
});

const norm = (lang: string) => lang.trim().toLowerCase();

/** Codes ISO 639-1 (`fr`) et 639-2/B (`fre`) ramenés au 639-2/T (`fra`). */
const CANONICAL: Readonly<Partial<Record<string, string>>> = Object.freeze({
  fr: "fra",
  fre: "fra",
  en: "eng",
  de: "deu",
  ger: "deu",
  es: "spa",
  it: "ita",
  pt: "por",
  ar: "ara",
});

/**
 * La langue d'une piste sous UNE forme, quelle que soit la façon dont le
 * flux la nomme : la TNT et les flux MPEG-TS d'IPTV disent `fre`
 * (ISO 639-2/B), son manifeste HLS `fr` (`EXT-X-MEDIA`, BCP 47), un DASH
 * `fr-FR`, l'epic `fra`. Sans cela, une préférence retenue sur un lecteur
 * ne retrouve pas sa piste sur l'autre. Les codes d'usage local (`qaa`,
 * `qad`) et inconnus passent tels quels, en minuscules ; ce qui n'a pas la
 * forme d'une étiquette de langue (`voix-off`) aussi.
 */
export function canonicalLang(lang: string): string {
  const code = norm(lang);
  // Une étiquette de langue : 2 ou 3 lettres, puis région ou écriture.
  const primary = /^([a-z]{2,3})(?:[-_][a-z0-9]{2,8})*$/.exec(code)?.[1];
  if (primary === undefined) return code;
  return CANONICAL[primary] ?? primary;
}

/**
 * Le rôle d'une piste, déduit de son code de langue par convention de diffusion
 * : `qaa` version originale, `qad` audiodescription, français `main` ; tout
 * autre code, `alternate`.
 */
export function trackRole(lang: string): TrackRole {
  return (
    LANGS[norm(lang)]?.role ?? LANGS[canonicalLang(lang)]?.role ?? "alternate"
  );
}

/** Nom d'une piste : son libellé s'il en a un, sinon celui de sa langue, sinon le code. */
export function trackLabel(option: IAudioTrackOption): string {
  const own = option.label.trim();
  if (own !== "") return own;
  const code = norm(option.lang);
  return LANGS[code]?.label ?? (code === "" ? "Piste" : code.toUpperCase());
}

/**
 * La piste à écouter d'office : celle de la langue préférée si la chaîne la
 * diffuse, sinon `null` (on laisse le choix du lecteur).
 */
export function preferredTrack(
  tracks: readonly IAudioTrackOption[],
  preferredLang: string | null,
): string | null {
  if (preferredLang === null) return null;
  const want = canonicalLang(preferredLang);
  return tracks.find((t) => canonicalLang(t.lang) === want)?.id ?? null;
}

/**
 * Les pistes d'une chaîne, dans le vocabulaire de l'epic : un `Program` par
 * chaîne, un `TrackDescriptor` par piste son (`music` : une vidéo lue).
 */
export function toProgram(
  id: string,
  label: string,
  tracks: readonly IAudioTrackOption[],
): IProgram {
  return {
    id,
    label,
    tracks: tracks.map((t): ITrackDescriptor => ({
      id: t.id,
      kind: "music",
      layout: "stereo",
      label: trackLabel(t),
      programId: id,
      lang: norm(t.lang),
      role: trackRole(t.lang),
    })),
  };
}
