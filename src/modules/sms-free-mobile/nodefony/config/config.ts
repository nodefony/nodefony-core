import { z } from "zod";

/**
 * sms-free-mobile — CONFIGURATION DU MODULE (schéma Zod = source unique).
 *
 * Le service « Notifications par SMS » de Free Mobile envoie un SMS à la SEULE
 * ligne de l'abonné : identifiant et clé s'obtiennent dans l'espace abonné
 * (Mes options → Notifications par SMS), la ligne est celle du forfait.
 *
 * SURCHARGE (précédence croissante) :
 *   • défauts du schéma (ce fichier) ;
 *   • app : `use("sms-free-mobile", { … })` dans `nodefony.config.ts` ;
 *   • déploiement : les noms courts déclarés par `.meta({ env })` —
 *     `NF_SMS_FREE_MOBILE_USER`, `NF_SMS_FREE_MOBILE_KEY`, `NF_SMS_FREE_MOBILE_OWNER`.
 *
 * Le schéma reste PUR et FEUILLE (zod seul) : `configSchema.ts` le lit sans
 * démarrer l'application. Les règles qui croisent plusieurs champs (les trois
 * identifiants ensemble, ou aucun) et la ligne, ramenée à `+33…`, sont
 * appliqués par le builder, `defineSmsFreeMobileConfig`.
 *
 * `strictObject` : une clé inconnue est REFUSÉE au démarrage, jamais retirée
 * en silence.
 */
export const smsFreeMobileConfigSchema = z.strictObject({
  /** Interrupteur du module — l'app peut le charger sans l'activer. */
  enabled: z
    .boolean()
    .default(true)
    .describe("Inscrit le fournisseur Free Mobile au canal `sms`"),

  /** Identifiant de l'abonné. Absent avec les deux autres : module inerte. */
  user: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Identifiant de l'abonné Free Mobile (espace abonné → Mes options → Notifications par SMS)",
    )
    .meta({ env: "NF_SMS_FREE_MOBILE_USER" }),

  /** Clé du service — un SECRET : jamais journalisée, jamais dans une URL. */
  key: z
    .string()
    .min(1)
    .optional()
    .describe("Clé d'identification au service « Notifications par SMS »")
    .meta({ env: "NF_SMS_FREE_MOBILE_KEY", secret: true }),

  /** La ligne de l'abonné (`06…` ou `+336…`) : le SEUL destinataire possible. */
  owner: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Numéro de la ligne de l'abonné, 0612345678 ou +33612345678 : tout autre destinataire est refusé",
    )
    .meta({ env: "NF_SMS_FREE_MOBILE_OWNER" }),

  /** Adresse de l'API — ne change que pour un banc (faux serveur). */
  endpoint: z
    .url({ protocol: /^https?$/u })
    .default("https://smsapi.free-mobile.fr/sendmsg")
    .describe(
      "Adresse de l'API Free Mobile (un banc la remplace par un faux serveur)",
    ),

  /** Délai d'une requête, au-delà duquel l'envoi est réessayé par la file. */
  timeoutMs: z
    .number()
    .int()
    .min(100)
    .max(60_000)
    .default(10_000)
    .describe("Délai d'une requête à l'API, en millisecondes"),
});

/** Config telle que l'APP l'écrit dans `use()` — tous les champs optionnels. */
export type ISmsFreeMobileConfigInput = z.input<
  typeof smsFreeMobileConfigSchema
>;

/** Config telle que le CODE la lit — défauts appliqués. */
export type ISmsFreeMobileConfig = z.output<typeof smsFreeMobileConfigSchema>;

/** Défauts matérialisés (passés au `super()` du Module). */
const defaults: ISmsFreeMobileConfig = smsFreeMobileConfigSchema.parse({});

export default defaults;
