import { z } from "zod";
import { mediaLiveConfigSchema, mediaRecordingsConfigSchema } from "../config";

/**
 * @nodefony/media — CONFIGURATION DU MODULE (schéma Zod = source unique).
 *
 * ⭐ TL;DR : CE SCHÉMA EST LA CONFIG. Chaque `.default(...)` est la valeur d'usine ;
 * changer un défaut du module = ÉDITER ICI (et nulle part ailleurs). L'app, elle,
 * ne surcharge que ses écarts, via `use("@nodefony/media", { … })`.
 *
 * RÈGLE D'OR (ADR-0006) : ce fichier porte le schéma commenté (type + validation +
 * défaut + doc) ET matérialise les défauts par `parse({})`. Le builder
 * (`defineMediaConfig`) importe le schéma d'ici et ne retape aucune valeur —
 * un défaut écrit à deux endroits finit toujours par diverger.
 *
 * SURCHARGE (précédence croissante) :
 *   • défauts du schéma (ce fichier) ;
 *   • app : `use("@nodefony/media", { … })` dans `nodefony.config.ts` ;
 *   • déploiement : un NOM COURT, si le champ en déclare un — `.meta({ env: "NF_MEDIA_<RÉGLAGE>" })`
 *     sur le champ suffit : le Kernel l'applique, `nodefony env` et `.env.example`
 *     le montrent. C'est le contrat de PRODUCTION (nom stable, documenté) ;
 *   • banc, dépannage : `NF__MEDIA__<CHEMIN>=valeur` (override générique, `__` = niveau).
 *
 * Le schéma reste **PUR** : aucune lecture de `process.env`, aucun accès au kernel
 * (il est évalué à l'import — le kernel n'existe pas encore).
 *
 * Champ sensible (clé, mot de passe) → `.meta({ secret: true })` EN DERNIER de la
 * chaîne : chaque méthode zod clone, une `.default()` posée après `.meta()` perdrait
 * la métadonnée. Ces flags ressortent dans le JSON Schema lu par Studio.
 */
/**
 * ⚠️ `strictObject`, et non `object` : une clé INCONNUE doit être REFUSÉE, pas
 * retirée en silence. C'est le défaut par défaut de Zod, et il coûte cher —
 * `use("@nodefony/media", { blobMedias: true })` produisait une application qui
 * démarre en IGNORANT ce que l'utilisateur a écrit, sans un mot. Le typage du
 * registre `NodefonyModuleConfig` attrape la faute de frappe à la COMPILATION ;
 * ceci l'attrape au DÉMARRAGE, pour tout ce qui contourne le compilateur — une
 * config chargée d'un fichier, un `as never`, un override d'environnement.
 */
export const mediaConfigSchema = z.strictObject({
  /** Lecture des URL `blob:` par `<audio>` et `<video>`. */
  blobMedia: z
    .boolean()
    .default(true)
    .describe(
      "Ajoute `media-src 'self' blob:` à la politique de contenu (CSP) de " +
        "l'application : le lecteur HLS et les enregistrements relus dans la page " +
        "en ont besoin. `false` : l'application règle `media-src` elle-même.",
    ),
  /** Compilation de WebAssembly dans les pages. */
  wasm: z
    .boolean()
    .default(false)
    .describe(
      "Ajoute `script-src 'wasm-unsafe-eval'` à la politique de contenu (CSP). " +
        "Sans lui, le navigateur refuse de compiler un module WebAssembly. À `true` " +
        "seulement si l'application en charge un.",
    ),
  /** Le direct partagé entre spectateurs (`MediaLiveService`). */
  live: mediaLiveConfigSchema.prefault({}),
  /** La lecture d'enregistrements (`MediaRecordingsService`). */
  recordings: mediaRecordingsConfigSchema.prefault({}),
});

/** Config telle que l'APP l'écrit dans `use()` — tous les champs optionnels. */
export type IMediaConfigInput = z.input<typeof mediaConfigSchema>;

/** Config telle que le CODE la lit — défauts appliqués, rien d'optionnel. */
export type IMediaConfig = z.output<typeof mediaConfigSchema>;

/** Défauts matérialisés (passés au `super()` du Module). */
const defaults: IMediaConfig = mediaConfigSchema.parse({});

export default defaults;
