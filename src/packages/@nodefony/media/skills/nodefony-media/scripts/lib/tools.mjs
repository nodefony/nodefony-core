/**
 * Outils communs des scripts du skill `nodefony-media` : lancer ffmpeg et
 * ffprobe SANS shell (les arguments ne sont jamais interprétés — Windows
 * compris), lire les options, rendre une erreur lisible quand l'outil manque,
 * quand l'entrée n'existe pas ou quand une source réseau ne répond pas.
 *
 * Aucune dépendance : Node seul.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import process from "node:process";

/** Sortie maximale lue d'un outil (un flux vidéo extrait peut être long). */
const MAX_BUFFER = 512 * 1024 * 1024;

/** Délai par défaut d'un outil, en secondes : une URL muette ne bloque pas le script. */
export const DEFAULT_TIMEOUT_S = 120;

/**
 * Variables qui désignent un outil hors du PATH (courant sous Windows), par
 * rang : celle du framework (`NF_`) d'abord, le nom d'usage ensuite.
 */
const TOOL_ENV = {
  ffmpeg: ["NF_FFMPEG_PATH", "FFMPEG_PATH"],
  ffprobe: ["NF_FFPROBE_PATH", "FFPROBE_PATH"],
};

/**
 * Termine sur une erreur lisible, code 2 (mauvais usage, outil ou entrée absents).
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

/** Une adresse (`https://`, `rtsp://`, `pipe:`…) plutôt qu'un chemin — `C:\…` n'en est pas une. */
export const isUrl = (s) =>
  /^[a-z][a-z0-9+.-]+:\/\//iu.test(s) || s.startsWith("pipe:");

/**
 * Refuse tout de suite un fichier local absent : le message d'ffmpeg (« Error
 * opening input files ») ne dit pas lequel, ni pourquoi.
 *
 * @param {string} input - chemin ou adresse
 */
export function needInput(input) {
  if (!isUrl(input) && !existsSync(input))
    fail(`fichier introuvable : ${input}`);
}

/**
 * Lance un outil et rend sa sortie. Termine le script (code 2) si l'outil
 * manque, dépasse son délai ou déborde : aucune de ces pannes n'est un
 * résultat de mesure.
 *
 * @param {"ffmpeg" | "ffprobe"} tool - cherché dans le PATH, ou désigné par `NF_FFMPEG_PATH` / `NF_FFPROBE_PATH` (à défaut `FFMPEG_PATH` / `FFPROBE_PATH`)
 * @param {string[]} args - arguments, passés tels quels
 * @param {{ bytes?: boolean, input?: Uint8Array, timeoutS?: number }} [options]
 *   `bytes` : sortie standard en octets ; `input` : entrée standard ; `timeoutS` : délai
 * @returns {{ status: number, stdout: any, stderr: string }}
 */
export function run(tool, args, options = {}) {
  const command =
    TOOL_ENV[tool].map((name) => process.env[name]).find(Boolean) || tool;
  const timeoutS = options.timeoutS ?? DEFAULT_TIMEOUT_S;
  const r = spawnSync(command, args, {
    maxBuffer: MAX_BUFFER,
    windowsHide: true,
    timeout: timeoutS * 1000,
    input: options.input,
  });
  if (r.error) {
    const code = /** @type {NodeJS.ErrnoException} */ (r.error).code;
    if (code === "ENOENT")
      fail(
        `${tool} introuvable : installe ffmpeg (ffprobe est livré avec) et mets-le dans le PATH, ou donne son chemin par la variable ${TOOL_ENV[tool][0]}.`,
      );
    if (code === "ETIMEDOUT")
      fail(
        `${tool} n'a pas fini en ${timeoutS} s (source qui ne répond pas, ou direct sans fin) : borne la lecture (--duration) ou allonge le délai (--timeout).`,
      );
    if (code === "ENOBUFS")
      fail(
        `${tool} a produit plus de ${MAX_BUFFER / 1024 / 1024} Mo : réduis l'échantillon (--frames, --duration).`,
      );
    fail(`${tool} : ${r.error.message}`);
  }
  return {
    status: r.status ?? 1,
    stdout: options.bytes ? new Uint8Array(r.stdout) : r.stdout.toString(),
    stderr: r.stderr.toString(),
  };
}

/**
 * Lit les options. Un drapeau ne prend une valeur que s'il est DÉCLARÉ comme
 * tel : `--strict fichier.ts` ne fait pas de `fichier.ts` la valeur de
 * `--strict`. Une option inconnue termine le script — une faute de frappe ne
 * passe pas pour une mesure sans option. `--help` écrit l'usage et sort en 0.
 *
 * @param {string[]} argv
 * @param {{ valued?: string[], flags?: string[], usage: string }} spec
 * @returns {{ flags: Record<string, string | true>, rest: string[] }}
 */
export function parseArgs(argv, spec) {
  const valued = new Set(spec.valued ?? []);
  const known = new Set([...valued, ...(spec.flags ?? [])]);
  /** @type {Record<string, string | true>} */
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--") || a === "--") {
      rest.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = a.slice(2, eq < 0 ? undefined : eq);
    if (name === "help") {
      process.stdout.write(`usage : ${spec.usage}\n`);
      process.exit(0);
    }
    if (!known.has(name))
      fail(`option inconnue : --${name}\nusage : ${spec.usage}`);
    if (!valued.has(name)) {
      flags[name] = true;
      continue;
    }
    const value = eq < 0 ? argv[++i] : a.slice(eq + 1);
    if (value === undefined || value === "")
      fail(`--${name} attend une valeur\nusage : ${spec.usage}`);
    flags[name] = value;
  }
  return { flags, rest };
}

/**
 * Une option numérique, vérifiée : `--duration abc` s'arrête ici, pas dans
 * un message d'ffmpeg.
 *
 * @param {Record<string, string | true>} flags
 * @param {string} name
 * @param {number | null} fallback - valeur si l'option est absente
 * @param {number} [min] - borne basse (défaut 0)
 * @returns {number | null}
 */
export function numberFlag(flags, name, fallback, min = 0) {
  const raw = flags[name];
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (typeof raw !== "string" || !Number.isFinite(n) || n < min)
    fail(`--${name} attend un nombre ≥ ${min} (reçu : ${String(raw)})`);
  return n;
}
