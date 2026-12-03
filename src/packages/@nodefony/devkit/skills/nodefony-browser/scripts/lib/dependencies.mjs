import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Variable qui désigne le cache des dépendances des sondes — posée par
 * `nodefony see`, réglable à la main. CONTRAT avec le cœur (`cli/see.ts`,
 * `BROWSER_DEPS_ENV`), confronté par `seeCommand.test.ts`.
 */
export const BROWSER_DEPS_ENV = "NF_BROWSER_DEPS_DIR";

/** Le chargeur que `nodefony see --install` pose dans ce cache — même contrat. */
export const BROWSER_DEPS_LOADER = "load.mjs";

/**
 * Importe une dépendance d'une sonde : celle du PROJET d'abord, sinon celle du
 * cache hors projet.
 *
 * Le projet prime : un `playwright` qu'il porte déjà est celui qu'on pilote.
 * Le cache n'est consulté qu'à défaut, par le chargeur qu'y a posé
 * `nodefony see --install` — c'est lui qui résout, depuis son dossier, avec
 * l'algorithme de Node (et l'alias `playwright` → `playwright-core`).
 *
 * @param {string} specifier - ce que la sonde importerait (`playwright`,
 *   `lighthouse/core/config/desktop-config.js`).
 * @returns {Promise<any>} l'espace de noms du module.
 * @throws L'erreur d'origine si ni le projet ni le cache ne le portent.
 */
export async function importDependency(specifier) {
  try {
    return await import(specifier);
  } catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
    const dir = process.env[BROWSER_DEPS_ENV];
    const loader = dir ? path.join(dir, BROWSER_DEPS_LOADER) : null;
    if (loader === null || !existsSync(loader)) throw error;
    const { load } = await import(pathToFileURL(loader).href);
    return load(specifier);
  }
}
