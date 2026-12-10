/**
 * Une ligne Free Mobile en E.164 : `+33`, un mobile (`6` ou `7`), huit chiffres.
 * Free Mobile ne vend que des lignes françaises de ce plan : tout autre numéro
 * est une faute de saisie, même s'il serait un E.164 valide ailleurs.
 */
const FREE_MOBILE_LINE = /^\+33[67]\d{8}$/u;

/** Séparateurs tolérés à la saisie (`06 12 34 56 78`, `06.12.34.56.78`). */
const SEPARATORS = /[\s.-]/gu;

/**
 * Ramène la ligne d'un abonné Free Mobile à sa forme E.164, ou rend `null` si
 * ce n'est pas une ligne Free Mobile.
 *
 * Accepte l'écriture nationale (`0612345678`), l'internationale
 * (`+33612345678`) et le préfixe `0033`, avec ou sans espaces, points ou
 * tirets. La conversion vit dans CE module et pas dans le canal `sms` : elle
 * suppose la France, ce qui n'est vrai que d'un opérateur qui n'a que des
 * lignes françaises.
 *
 * @param raw - le numéro tel qu'écrit dans la config.
 * @returns `+33…` normalisé, ou `null`.
 */
export function normalizeFreeMobileLine(raw: string): string | null {
  const compact = raw.replace(SEPARATORS, "");
  let line = compact;
  if (compact.startsWith("0033")) line = `+${compact.slice(2)}`;
  else if (compact.startsWith("0")) line = `+33${compact.slice(1)}`;
  return FREE_MOBILE_LINE.test(line) ? line : null;
}
