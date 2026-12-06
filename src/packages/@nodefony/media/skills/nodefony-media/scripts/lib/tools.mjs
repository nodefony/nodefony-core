/**
 * Outils communs des scripts du skill `nodefony-media` : lancer ffmpeg et
 * ffprobe SANS shell (les arguments ne sont jamais interprétés — Windows
 * compris), lire les options, rendre une erreur lisible quand l'outil manque.
 *
 * Aucune dépendance : Node seul.
 */
import { spawnSync } from "node:child_process";
import process from "node:process";

/** Sortie maximale lue d'un outil (une trace d'en-têtes peut être longue). */
const MAX_BUFFER = 512 * 1024 * 1024;

/**
 * Lance un outil et rend sa sortie. Lève une erreur claire s'il est absent.
 *
 * @param {string} tool - `ffmpeg` ou `ffprobe` (cherchés dans le PATH)
 * @param {string[]} args - arguments, passés tels quels
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
export function run(tool, args) {
  const r = spawnSync(tool, args, {
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
    windowsHide: true,
  });
  if (r.error) {
    const missing =
      /** @type {NodeJS.ErrnoException} */ (r.error).code === "ENOENT";
    throw new Error(
      missing
        ? `${tool} introuvable dans le PATH : installe ffmpeg (ffprobe est livré avec), puis relance.`
        : `${tool} : ${r.error.message}`,
    );
  }
  return { status: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
}

/**
 * Lance un outil et rend sa sortie standard en OCTETS (un flux extrait).
 *
 * @param {string} tool - `ffmpeg` ou `ffprobe`
 * @param {string[]} args - arguments, passés tels quels
 * @returns {Uint8Array}
 */
export function runBytes(tool, args) {
  const r = spawnSync(tool, args, { maxBuffer: MAX_BUFFER, windowsHide: true });
  if (r.error) return run(tool, args) && new Uint8Array(0);
  return new Uint8Array(r.stdout);
}

/**
 * Lit `--nom valeur` et `--drapeau` ; le reste est positionnel.
 *
 * @param {string[]} argv
 * @returns {{ flags: Record<string, string | true>, rest: string[] }}
 */
export function parseArgs(argv) {
  /** @type {Record<string, string | true>} */
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      rest.push(a);
      continue;
    }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[a.slice(2)] = next;
      i++;
    } else flags[a.slice(2)] = true;
  }
  return { flags, rest };
}

/**
 * Termine sur une erreur lisible, code 2 (mauvais usage ou outil absent).
 *
 * @param {string} message
 * @returns {never}
 */
export function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

/** Écrit un résultat en JSON indenté (lisible par un agent comme par un humain). */
export function print(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}
