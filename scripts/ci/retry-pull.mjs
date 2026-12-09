#!/usr/bin/env node
/**
 * Télécharger — une image Docker, les dépendances d'un `npm ci` — en survivant
 * à une panne RÉSEAU passagère, et à elle seule.
 *
 * Pourquoi ce fichier existe. Un téléchargement coupé en route
 * (`short read: … unexpected EOF`, vécu sur quay.io) faisait échouer un banc
 * qui n'avait rien cassé : le test de connexion Keycloak du banc du code
 * généré, puis l'étape « Démarrer Keycloak » des tests d'intégration. Une
 * seule règle pour les deux : le banc l'importe, les workflows lancent la CLI
 * avant chaque `docker compose … up` (gate : `retry-pull.test.mjs`).
 *
 * Même rouge pour rien côté npm : sous Windows, `better-sqlite3` se recompile
 * pendant `npm ci`, et `node-gyp` y télécharge les en-têtes de Node — une
 * coupure (`TypeError: terminated`, run 48402069996) faisait échouer
 * l'installation, puis bloquait la relance automatique des jobs macOS jamais
 * attribués (`rerun-unacquired.mjs` refuse de relancer à côté d'un vrai
 * rouge). Tout `npm ci` des workflows passe donc par ici (même gate).
 *
 * Pourquoi réessayer SEULEMENT sur un motif réseau. Une image introuvable, un
 * nom ou une étiquette faux sont des fautes du décor : les réessayer
 * retarderait leur diagnostic de plusieurs minutes, et un réessai qui finit
 * par « passer » sur une faute intermittente du registre masquerait une
 * vraie panne. La liste est donc FERMÉE, et une sortie inconnue échoue tout
 * de suite.
 *
 * Usage : node scripts/ci/retry-pull.mjs [--] <commande…>
 *
 * @usage node scripts/ci/retry-pull.mjs [--] docker compose -f docker/docker-compose.yml --profile keycloak pull keycloak
 * @usage node scripts/ci/retry-pull.mjs npm ci --no-audit --no-fund
 */
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/**
 * Ce qu'écrivent Docker, npm et leurs registres quand le RÉSEAU lâche, pas le
 * décor. Un paquet introuvable (`E404`), un verrou désaccordé (`EUSAGE`), une
 * compilation en échec, eux, ne figurent pas ici : ils échouent du premier coup.
 */
const TRANSIENT_PULL_FAILURES = [
  /unexpected EOF/iu,
  /short read/iu,
  /TLS handshake timeout/iu,
  /i\/o timeout/iu,
  /connection reset by peer/iu,
  /connection refused/iu,
  /request canceled/iu,
  /\b50[234]\b.{0,40}(Bad Gateway|Service Unavailable|Gateway Time-?out)/iu,
  /toomanyrequests/iu,
  // npm et node-gyp (undici) : connexion coupée, délai, résolution passagère.
  /TypeError: terminated/u,
  /\b(?:ECONNRESET|ETIMEDOUT|EAI_AGAIN)\b/u,
  /socket hang up/iu,
  /npm (?:error|ERR!) network/u,
];

/**
 * Dit si l'échec d'un téléchargement vient d'une panne réseau passagère.
 *
 * @param {string} output - sortie complète (standard + erreur) de la commande.
 * @returns {boolean} `true` si réessayer a un sens.
 */
export function isTransientPullFailure(output) {
  return TRANSIENT_PULL_FAILURES.some((motif) => motif.test(output));
}

/** Pause SYNCHRONE : le banc enchaîne ses étapes par `spawnSync`. */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Lance un téléchargement, et le relance tant que l'échec est réseau.
 *
 * @param {() => { status: number | null, output: string }} pull - un essai.
 * @param {object} [options]
 * @param {number} [options.attempts] - essais au plus, le premier compris
 *   (3 par défaut).
 * @param {(attempt: number) => number} [options.pauseMs] - pause avant
 *   l'essai `attempt` (2, 3…) ; 10 s puis 20 s par défaut.
 * @param {(ms: number) => void} [options.sleep] - pause injectée (autotest).
 * @param {(line: string) => void} [options.log] - journal du réessai.
 * @param {(output: string) => boolean} [options.isTransient] - la règle
 *   (injectée par l'autotest pour la débrancher).
 * @returns {{ status: number | null, output: string, attempts: number }} le
 *   dernier essai, et combien il en a fallu.
 */
export function pullWithRetry(pull, options = {}) {
  const {
    attempts = 3,
    pauseMs = (attempt) => 10_000 * (attempt - 1),
    sleep = sleepSync,
    log = (line) => process.stdout.write(`${line}\n`),
    isTransient = isTransientPullFailure,
  } = options;
  let result = pull();
  let attempt = 1;
  while (
    result.status !== 0 &&
    attempt < attempts &&
    isTransient(result.output)
  ) {
    attempt += 1;
    const pause = pauseMs(attempt);
    log(
      `       ↻ téléchargement coupé par le réseau — essai ${attempt}/${attempts} dans ${pause / 1000} s`,
    );
    sleep(pause);
    result = pull();
  }
  return { ...result, attempts: attempt };
}

/**
 * Un essai de la commande : sortie capturée pour la juger, puis rejouée telle
 * quelle pour le journal de l'étape.
 *
 * @param {string[]} command - exécutable puis arguments, sans shell.
 * @returns {{ status: number | null, output: string }}
 */
export function runOnce(command) {
  // `shell` : `npm` est un `.cmd` sous Windows, que `spawnSync` seul ne lance
  // pas (même choix que `run-watched.mjs`). Les arguments viennent des
  // workflows, jamais d'une entrée extérieure. Délai : un `npm ci` à froid sous
  // Windows dépasse dix minutes ; le plafond du job reste le vrai garde-fou.
  const res = spawnSync(command.join(" "), {
    encoding: "utf8",
    shell: true,
    timeout: 1_800_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const stdout = res.stdout ?? "";
  // Un exécutable introuvable ne passe que par `error` : le nommer.
  const stderr = `${res.stderr ?? ""}${res.error ? `${res.error.message}\n` : ""}`;
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  return { status: res.status, output: `${stdout}${stderr}` };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  // Le `--` est FACULTATIF : PowerShell peut l'avaler avant l'exécutable.
  const argv = process.argv.slice(2);
  const command = argv[0] === "--" ? argv.slice(1) : argv;
  if (command.length === 0) {
    process.stderr.write("usage : retry-pull.mjs [--] <commande…>\n");
    process.exit(64);
  }
  const { status } = pullWithRetry(() => runOnce(command));
  process.exit(status ?? 1);
}
