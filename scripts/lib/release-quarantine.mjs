/**
 * Levée de la quarantaine des versions tierces (#513) pour les DÉCORS du dépôt.
 *
 * Une application générée porte une quarantaine de 3 jours (`.npmrc`,
 * `pnpm-workspace.yaml`, `bunfig.toml`). Le dépôt, lui, monte ses dépendances
 * le jour de leur sortie : un banc qui installe une application générée,
 * épinglée sur ces versions, tomberait à chaque montée du catalogue. Ce module
 * est le seul endroit qui pose les trois leviers pour les scripts ; ses valeurs
 * sont confrontées à la règle du cœur (`src/cli/releaseQuarantine.ts`) par
 * `src/nodefony/src/tests/releaseQuarantine.test.ts` — deux copies d'une règle
 * divergent en silence, la frontière de langage (bash, .mjs) impose celle-ci.
 *
 * @usage    node scripts/lib/release-quarantine.mjs --exports   # `export …` à évaluer (npm + pnpm)
 * @usage    node scripts/lib/release-quarantine.mjs --args <gestionnaire>   # option d’installation (bun)
 */
import { fileURLToPath } from "node:url";

/** Variables qui lèvent la quarantaine de npm et de pnpm — chacun la sienne. */
export const RELEASE_QUARANTINE_BYPASS_ENV = Object.freeze({
  npm_config_min_release_age: "0",
  PNPM_CONFIG_MINIMUM_RELEASE_AGE: "0",
});

/**
 * Arguments d'installation qui lèvent la quarantaine : bun n'a aucune variable
 * d'environnement pour le faire, seulement son option.
 *
 * @param {string} pm - gestionnaire de l'installation
 * @returns {string[]} arguments à ajouter (vide hors bun)
 */
export function releaseQuarantineBypassArgs(pm) {
  return pm === "bun" ? ["--minimum-release-age=0"] : [];
}

/**
 * Environnement d'un processus d'installation, quarantaine levée.
 *
 * @param {NodeJS.ProcessEnv} [env] - environnement de départ
 * @returns {NodeJS.ProcessEnv} une copie, leviers posés
 */
export function withoutReleaseQuarantine(env = process.env) {
  return { ...env, ...RELEASE_QUARANTINE_BYPASS_ENV };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [flag, pm] = process.argv.slice(2);
  if (flag === "--exports") {
    for (const [key, value] of Object.entries(RELEASE_QUARANTINE_BYPASS_ENV)) {
      process.stdout.write(`export ${key}=${value}\n`);
    }
  } else if (flag === "--args" && pm !== undefined) {
    process.stdout.write(releaseQuarantineBypassArgs(pm).join(" "));
  } else {
    process.stderr.write(
      "usage : release-quarantine.mjs --exports | --args <gestionnaire>\n",
    );
    process.exit(64);
  }
}
