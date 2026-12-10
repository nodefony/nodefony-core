import { BootConfigurationError, parseModuleConfig } from "nodefony";
import { normalizeFreeMobileLine } from "../src/freeMobileLine";
import { smsFreeMobileConfigSchema } from "./config";
import { configJsonSchema } from "./configSchema";
import type { ISmsFreeMobileConfig } from "./config";

const PACKAGE = "sms-free-mobile";

/** Les trois réglages qui n'ont de sens qu'ensemble, avec leur nom court. */
const CREDENTIALS = [
  ["user", "NF_SMS_FREE_MOBILE_USER"],
  ["key", "NF_SMS_FREE_MOBILE_KEY"],
  ["owner", "NF_SMS_FREE_MOBILE_OWNER"],
] as const;

/**
 * Valide et gèle la configuration du module : le schéma (types, défauts, clés
 * inconnues refusées), puis les deux règles qui croisent les champs — les trois
 * identifiants ensemble ou aucun, et la ligne ramenée à sa forme E.164 par
 * {@link normalizeFreeMobileLine} (`0612345678` → `+33612345678`) — un
 * sous-ensemble strict de ce qu'accepte le canal `sms`.
 *
 * Aucun identifiant : la config est valide, le module reste inerte. Un jeu
 * INCOMPLET, lui, est une faute d'écriture : le démarrage s'interrompt en
 * nommant ce qui manque — une configuration explicite qu'on ne peut pas honorer
 * ne se répare pas en continuant.
 *
 * @param config - config brute venue de `use("sms-free-mobile", { … })`.
 * @returns config validée et gelée.
 * @throws BootConfigurationError si un champ est invalide ou inconnu, si le jeu
 *   d'identifiants est incomplet, ou si la ligne n'est pas une ligne Free
 *   Mobile — jamais la
 *   valeur de la clé dans le message.
 */
export function defineSmsFreeMobileConfig(
  config: unknown = {},
): ISmsFreeMobileConfig {
  const parsed = parseModuleConfig(smsFreeMobileConfigSchema, config, PACKAGE);
  const missing = CREDENTIALS.filter(([field]) => parsed[field] === undefined);
  if (missing.length > 0 && missing.length < CREDENTIALS.length) {
    throw new BootConfigurationError(
      `[${PACKAGE}] configuration incomplète — ${missing
        .map(([field, env]) => `« ${field} » (${env})`)
        .join(
          ", ",
        )} ${missing.length === 1 ? "manque" : "manquent"} : les trois identifiants vont ensemble, ou aucun`,
    );
  }
  if (parsed.owner === undefined) return Object.freeze(parsed);
  const owner = normalizeFreeMobileLine(parsed.owner);
  if (owner === null) {
    throw new BootConfigurationError(
      `[${PACKAGE}] configuration invalide — « owner » (NF_SMS_FREE_MOBILE_OWNER) doit être une ligne Free Mobile : 0612345678 ou +33612345678 (un 06 ou 07 suivi de 8 chiffres)`,
    );
  }
  return Object.freeze({ ...parsed, owner });
}

/**
 * JSON Schema de la config — Studio en dérive son formulaire d'édition.
 *
 * @returns le JSON Schema, métadonnées Nodefony comprises.
 */
export function smsFreeMobileConfigJsonSchema(): unknown {
  return configJsonSchema();
}
