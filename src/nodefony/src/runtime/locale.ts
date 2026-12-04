/**
 * Choix d'une langue — règle UNIQUE du framework, isomorphe (serveur et navigateur).
 *
 * Deux usages la partagent et ne doivent jamais diverger : la langue du
 * DESTINATAIRE d'un message (`@nodefony/notification`) et, demain, celle du
 * VISITEUR d'une application (négociation `Accept-Language`, RFC 9110 §12.5.4,
 * qui renvoie à la même RFC 4647).
 */

/** Langue d'une application qui n'en déclare aucune (clé `locale` de `defineConfig`). */
export const DEFAULT_LOCALE = "en";

/**
 * Longueur au-delà de laquelle une étiquette est refusée sans l'analyser : borne
 * le travail sur une entrée non fiable (35 = la plus longue étiquette utile
 * qu'énumère RFC 5646 §4.4.1, et la borne du profil utilisateur).
 */
const MAX_TAG_LENGTH = 35;

/**
 * Ramène une étiquette de langue à sa forme canonique BCP 47 (`fr_fr` → `fr-FR`).
 *
 * Le séparateur `_` des anciennes configurations est accepté et remplacé par `-`.
 * Ne lève jamais : une entrée qui n'est pas une étiquette rend `null`.
 *
 * @param tag - étiquette à normaliser, de source quelconque
 * @returns la forme canonique, ou `null` si `tag` n'est pas une étiquette BCP 47
 */
export function canonicalLocale(tag: unknown): string | null {
  if (typeof tag !== "string") return null;
  const trimmed = tag.trim();
  if (trimmed === "" || trimmed.length > MAX_TAG_LENGTH) return null;
  try {
    return Intl.getCanonicalLocales(trimmed.replaceAll("_", "-"))[0] ?? null;
  } catch {
    return null;
  }
}

/** Une ou plusieurs langues demandées, par ordre de préférence. */
export type RequestedLocales =
  string | readonly (string | null | undefined)[] | null | undefined;

/**
 * Prépare le choix d'une langue parmi un ensemble FIXE de langues disponibles.
 *
 * L'index des langues disponibles est bâti une fois : à préférer quand le même
 * ensemble sert à de nombreux choix (un catalogue de gabarits, une application).
 *
 * @param available - langues disponibles ; une entrée invalide est ignorée
 * @param fallback - langue rendue quand aucune ne convient (rendue telle quelle)
 * @returns la fonction de choix (voir {@link lookupLocale})
 */
export function createLocaleLookup(
  available: readonly string[],
  fallback: string,
): (requested: RequestedLocales) => string {
  // Clé : forme canonique en minuscules (la comparaison BCP 47 ignore la casse) ;
  // valeur : forme canonique, celle qu'on rend.
  const index = new Map<string, string>();
  for (const tag of available) {
    const canonical = canonicalLocale(tag);
    if (canonical !== null) index.set(canonical.toLowerCase(), canonical);
  }
  const lookupOne = (tag: string | null | undefined): string | null => {
    const canonical = canonicalLocale(tag);
    if (canonical === null) return null;
    let range = canonical.toLowerCase();
    for (;;) {
      const found = index.get(range);
      if (found !== undefined) return found;
      const cut = range.lastIndexOf("-");
      if (cut < 0) return null;
      // RFC 4647 §3.4 ôte aussi un singleton laissé en queue (`de-ch-x`) : inutile
      // ici, une langue disponible canonique ne finit jamais par un singleton, donc
      // ce rang ne trouve rien et le tour suivant le raccourcit.
      range = range.slice(0, cut);
    }
  };
  return (requested) => {
    if (typeof requested === "string" || requested == null) {
      return lookupOne(requested) ?? fallback;
    }
    for (const tag of requested) {
      const found = lookupOne(tag);
      if (found !== null) return found;
    }
    return fallback;
  };
}

/**
 * Choisit, parmi des langues disponibles, la plus proche d'une langue demandée.
 *
 * Applique RFC 4647 §3.4 (« Lookup ») : chaque langue demandée, dans l'ordre de
 * préférence, est raccourcie sous-étiquette par sous-étiquette jusqu'à trouver une
 * langue disponible (`de-CH` → `de`) ; sans résultat, `fallback`. Ne lève jamais
 * et ne rend jamais une valeur vide : une demande absente ou invalide donne `fallback`.
 *
 * @example
 * lookupLocale("de-CH", ["fr", "de"], "en"); // "de"
 * lookupLocale(["pt-BR", "fr"], ["fr", "en"], "en"); // "fr"
 * lookupLocale(undefined, ["fr"], "en"); // "en"
 *
 * @param requested - langue(s) demandée(s), par ordre de préférence
 * @param available - langues disponibles
 * @param fallback - langue rendue quand aucune ne convient
 * @returns une langue de `available` (forme canonique), ou `fallback`
 */
export function lookupLocale(
  requested: RequestedLocales,
  available: readonly string[],
  fallback: string,
): string {
  return createLocaleLookup(available, fallback)(requested);
}
