/**
 * Verdict d'une sortie NON SOLLICITÉE du serveur de développement : la ligne
 * que le superviseur écrit, sa couleur, et s'il relance (`crashVerdict`).
 *
 * Fonction PURE : la durée de vie du serveur et le compteur de reprises lui
 * sont DONNÉS. Ils restent des champs du superviseur (`DevSupervisor.ts`), seul
 * à les écrire — c'est ce qui rend chaque branche éprouvable sans lancer un
 * process. Le verdict sur la FIN d'un process (`close`, flux compris) n'est pas
 * ici : c'est `devProcess.ts#onProcessEnded`.
 */

import { SysExit } from "../../cli/sysexits";

/** Au-delà de cette durée de vie, un crash n'est plus considéré « rapide ». */
export const FAST_CRASH_MS = 3000;
/** Nombre maximal de redémarrages auto après un crash rapide (anti-boucle). */
export const MAX_SPAWN_RETRIES = 3;

/** Ce que {@link crashVerdict} rend : la ligne à écrire, et la suite à donner. */
export interface ICrashVerdict {
  /** Le message de la ligne `[dev]`. */
  readonly message: string;
  /** Sa couleur — une clé de la palette `ansi.ts#ANSI`. */
  readonly color: "red" | "yellow";
  /**
   * `true` : crash rapide sous le plafond — l'appelant compte une reprise de
   * plus, puis relance. `false` : il remet son compteur à zéro et attend une
   * sauvegarde.
   */
  readonly retry: boolean;
}

/**
 * Rend le verdict d'une sortie non sollicitée du serveur enfant. Crash rapide
 * (au plus {@link FAST_CRASH_MS} de vie) → probable port pas encore libre :
 * reprise, bornée par {@link MAX_SPAWN_RETRIES}. Boot raté, signal externe,
 * crash tardif ou sortie propre → aucune reprise, on attend une sauvegarde.
 *
 * N'écrit rien et ne lit ni horloge ni état : ses quatre entrées décident de
 * tout.
 *
 * @param code - code de sortie du serveur (`null` s'il est mort d'un signal).
 * @param signal - signal qui l'a tué (`null` s'il est sorti de lui-même).
 * @param uptimeMs - durée de vie du serveur, de son lancement à sa fin.
 * @param retries - reprises déjà comptées par l'appelant, AVANT ce verdict.
 * @param announced - signal d'arrêt que le serveur a ANNONCÉ avoir capté
 *   (canal `nf-dev`, type `signal`) : il en est sorti proprement, donc
 *   `signal` vaut `null`. Ce superviseur ne l'a pas envoyé — sinon la sortie
 *   serait sollicitée et ce verdict jamais rendu.
 * @returns la ligne à écrire, et s'il faut relancer.
 */
export function crashVerdict(
  code: number | null,
  signal: NodeJS.Signals | null,
  uptimeMs: number,
  retries: number,
  announced: NodeJS.Signals | null = null,
): ICrashVerdict {
  // Signal capté puis arrêt propre : la cause est le signal, quel que soit le
  // code de sortie. Le dire — sinon « code 0 » fait croire à une sortie
  // ordinaire, et l'on cherche qui n'a pas honoré le signal (#1273).
  if (signal === null && announced !== null) {
    return {
      message:
        `serveur arrêté par un ${announced} venu d'un autre process — ` +
        `sauvegarde un fichier ou /restart pour le relancer, Ctrl+C pour quitter`,
      color: "yellow",
      retry: false,
    };
  }
  const killed = signal === "SIGTERM" || signal === "SIGKILL";
  // Boot raté SÉMANTIQUE (canal = code de sortie, pas d'IPC) : le Kernel enfant
  // s'est arrêté « sans jamais démarrer » — soit aucun serveur en écoute
  // (EX_UNAVAILABLE, garde-fou 0-serveur), soit config invalide (EX_CONFIG).
  // Ce n'est NI un crash runtime à retry, NI un arrêt propre : message honnête
  // + on attend une correction (le watch relancera à la prochaine sauvegarde).
  // Le « pourquoi » détaillé a déjà été imprimé par l'enfant (stdout hérité).
  if (!killed && (code === SysExit.UNAVAILABLE || code === SysExit.CONFIG)) {
    const why =
      code === SysExit.CONFIG
        ? "configuration invalide"
        : "aucun serveur démarré";
    return {
      message:
        `le serveur ne démarre pas (${why}, code ${code}) — ` +
        `corrige puis sauvegarde (voir le diagnostic ci-dessus)`,
      color: "red",
      retry: false,
    };
  }
  if (killed || !code) {
    // Signal EXTERNE (on est dans le chemin « non sollicité » : ce superviseur
    // n'a rien demandé) — un autre process a tué le serveur, typiquement un
    // kill de port d'un AUTRE lancement dev (vécu : app imbriquée tmp/<app>
    // SIGKILLée par le start.sh du repo). Le dire, sinon le message est une
    // énigme (« SIGKILL ?? ») et ce superviseur relancera au prochain save →
    // guerre de ports silencieuse.
    if (killed) {
      return {
        message:
          `serveur tué par un signal EXTERNE (${signal}) — un autre process a ` +
          `pris les ports (autre lancement dev, kill de port ?). Sauvegarde un ` +
          `fichier pour relancer ICI, ou arrête ce superviseur (Ctrl+C) si ` +
          `l'autre runtime est légitime`,
        color: "yellow",
        retry: false,
      };
    }
    return {
      message: `serveur arrêté (code ${code}) — en attente d'un changement`,
      color: "yellow",
      retry: false,
    };
  }
  if (uptimeMs > FAST_CRASH_MS) {
    return {
      message: `serveur arrêté (code ${code}) — en attente d'un changement`,
      color: "red",
      retry: false,
    };
  }
  if (retries >= MAX_SPAWN_RETRIES) {
    return {
      message: `crash rapide ×${retries} — abandon ; corrige puis sauvegarde`,
      color: "red",
      retry: false,
    };
  }
  return {
    message: `crash rapide (${uptimeMs}ms) — retry ${retries + 1}/${MAX_SPAWN_RETRIES}`,
    color: "yellow",
    retry: true,
  };
}
