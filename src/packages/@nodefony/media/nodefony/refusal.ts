/** Un refus, à la forme de ceux de `server/` : `{ "error": texte }`, lisible par une personne. */
import type { IHlsReply } from "@nodefony/media/server";

export const refusal = (
  status: number,
  error: string,
  headers: Readonly<Record<string, string>> = {},
): IHlsReply => ({
  status,
  headers: { "content-type": "application/json; charset=utf-8", ...headers },
  body: JSON.stringify({ error }),
});

/** Un nom de groupe ou de bibliothèque : il sert de clé, sans `/`. */
const NAME = /^[\w-]{1,64}$/;

/**
 * Refuse un nom invalide ou déjà pris : deux déclarations du même nom sont une
 * erreur de programme, la seconde ne remplace pas la première en silence.
 */
export function claimName(
  taken: ReadonlyMap<string, unknown>,
  name: string,
): void {
  if (!NAME.test(name))
    throw new TypeError(
      `nom invalide : « ${name} » (lettres, chiffres, _ et -)`,
    );
  if (taken.has(name)) throw new TypeError(`« ${name} » est déjà déclaré`);
}
