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
  id: string;
  /** Code de langue diffusé : `fra`, `qaa`, `qad`, `deu`… (ISO 639-2). */
  lang: string;
  /** Nom à afficher ; vide = déduit de `lang` par {@link trackLabel}. */
  label: string;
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
 * Codes rencontrés sur la TNT et la box. `qaa`…`qtz` sont réservés à un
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

export function trackRole(lang: string): TrackRole {
  return LANGS[norm(lang)]?.role ?? "alternate";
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
  const want = norm(preferredLang);
  return tracks.find((t) => norm(t.lang) === want)?.id ?? null;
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
