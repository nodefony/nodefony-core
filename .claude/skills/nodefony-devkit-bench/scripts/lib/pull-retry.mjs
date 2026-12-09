/**
 * Télécharger une image Docker en survivant à une panne RÉSEAU passagère — et
 * à elle seule.
 *
 * Pourquoi ce fichier existe. Un téléchargement coupé en route
 * (`short read: … unexpected EOF`, vécu sur quay.io pendant le banc du code
 * généré) faisait échouer un test de connexion Keycloak qui n'avait rien
 * cassé, puis le job qui constate les trois moteurs : deux rouges pour rien.
 *
 * Pourquoi réessayer SEULEMENT sur un motif réseau. Une image introuvable, un
 * nom ou une étiquette faux sont des fautes du décor : les réessayer
 * retarderait leur diagnostic de plusieurs minutes, et un réessai qui finit
 * par « passer » sur une faute intermittente du registre masquerait une
 * vraie panne. La liste est donc FERMÉE, et une sortie inconnue échoue tout
 * de suite.
 */

/** Ce qu'écrivent Docker et son registre quand le RÉSEAU lâche, pas le décor. */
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
