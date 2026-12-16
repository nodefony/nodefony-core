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
 * @usage    node scripts/lib/release-quarantine.mjs --lift <dossier-app>   # fichiers qui entrent dans l’image
 */
import fs from "node:fs";
import path from "node:path";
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

/**
 * Réglages de quarantaine qu'une application emporte dans son image : fichier,
 * ligne rendue par le gabarit, ligne levée. `.npmrc` n'y figure pas — le
 * `.dockerignore` généré l'exclut de l'image (il porte les jetons de registre).
 */
const APP_QUARANTINE_LINES = Object.freeze([
  ["pnpm-workspace.yaml", /^minimumReleaseAge: \d+$/mu, "minimumReleaseAge: 0"],
  ["bunfig.toml", /^minimumReleaseAge = \d+$/mu, "minimumReleaseAge = 0"],
]);

/**
 * Lève la quarantaine DANS les fichiers d'une application générée, pour les
 * installations que l'environnement ne traverse pas : `docker build`.
 *
 * pnpm vérifie un lockfile figé contre `minimumReleaseAge` : une application
 * installée par le banc, quarantaine levée sur l'hôte, voyait son image refuser
 * le lockfile dès qu'une dépendance avait moins de trois jours
 * (`ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`, #1303).
 *
 * @param {string} appDir - dossier de l'application
 * @returns {string[]} les fichiers réécrits (vide pour npm et yarn)
 * @throws Si un fichier porte le réglage sous une forme que ce module ne sait
 *   plus lever — un gabarit changé ne doit pas laisser le banc rougir plus tard.
 */
export function liftAppQuarantine(appDir) {
  const lifted = [];
  for (const [file, pattern, replacement] of APP_QUARANTINE_LINES) {
    const target = path.join(appDir, file);
    // Lire directement, l'absence se constate à la lecture : un `existsSync`
    // préalable ouvre une fenêtre où le fichier change entre le test et l'usage.
    let text;
    try {
      text = fs.readFileSync(target, "utf8");
    } catch (error) {
      const code =
        error instanceof Error
          ? /** @type {NodeJS.ErrnoException} */ (error).code
          : undefined;
      if (code === "ENOENT") continue;
      throw error;
    }
    if (!text.includes("minimumReleaseAge")) continue;
    if (!pattern.test(text)) {
      throw new Error(
        `${target} : réglage minimumReleaseAge sous une forme inconnue — mettre à jour release-quarantine.mjs`,
      );
    }
    fs.writeFileSync(target, text.replace(pattern, replacement));
    lifted.push(file);
  }
  return lifted;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [flag, arg] = process.argv.slice(2);
  if (flag === "--exports") {
    for (const [key, value] of Object.entries(RELEASE_QUARANTINE_BYPASS_ENV)) {
      process.stdout.write(`export ${key}=${value}\n`);
    }
  } else if (flag === "--args" && arg !== undefined) {
    process.stdout.write(releaseQuarantineBypassArgs(arg).join(" "));
  } else if (flag === "--lift" && arg !== undefined) {
    const lifted = liftAppQuarantine(arg);
    process.stdout.write(
      lifted.length > 0
        ? `quarantaine levée dans l'image : ${lifted.join(", ")}\n`
        : "",
    );
  } else {
    process.stderr.write(
      "usage : release-quarantine.mjs --exports | --args <gestionnaire> | --lift <dossier-app>\n",
    );
    process.exit(64);
  }
}
