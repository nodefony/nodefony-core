/**
 * L'aiguillage de la sortie et des messages d'un serveur enfant, vu du
 * superviseur de développement : l'environnement relayé au serveur, le versement
 * de sa sortie dans le terminal du superviseur, et le routage de ses messages
 * (plan de services portés, trames en direct, barre d'état).
 *
 * Extrait de `DevSupervisor.ts` (#957) : des fonctions sans état, éprouvables
 * sans lancer un superviseur. `DevSupervisor.ts` les ré-exporte, pour que chaque
 * consommateur garde son import.
 */
import type { ChildProcess } from "node:child_process";
import {
  DEV_TERMINAL_ENV,
  encodeTerminalVerdict,
} from "../../runtime/isTerminal";
import { shouldColorize } from "../../kernel/checks/report";
import type {
  DevChannelMessage,
  IDevHeldPlan,
  IDevHeldPlanAck,
} from "./devChannel";
import type { DevTerminal } from "./DevTerminal";

/**
 * Les variables posées sur un serveur dont la sortie est relayée : le verdict
 * du terminal (lu par la porte `runtime/isTerminal.ts`, puis retiré de son
 * environnement) et `FORCE_COLOR` pour les bibliothèques de couleur de
 * l'écosystème, qui ne lisent pas notre verdict. Un `FORCE_COLOR` ou un
 * `NO_COLOR` déjà posé par l'utilisateur est respecté.
 *
 * @param env - l'environnement du superviseur.
 * @param size - dimensions du terminal du superviseur.
 * @param colorDepth - profondeur de couleur du terminal (`getColorDepth()`).
 * @returns les variables à ajouter à l'environnement du serveur.
 */
export function relayedTerminalEnv(
  env: Readonly<Record<string, string | undefined>>,
  size: { columns: number | undefined; rows: number | undefined },
  colorDepth: number,
): Record<string, string> {
  const out: Record<string, string> = {
    [DEV_TERMINAL_ENV]: encodeTerminalVerdict({
      columns: size.columns && size.columns > 0 ? size.columns : 80,
      rows: size.rows && size.rows > 0 ? size.rows : 24,
    }),
  };
  const colored = shouldColorize(env, true);
  if (colored && env.FORCE_COLOR === undefined && colorDepth > 1) {
    // Échelle de l'écosystème : 1 = 16 couleurs, 2 = 256, 3 = 16 millions.
    out.FORCE_COLOR = colorDepth >= 24 ? "3" : colorDepth >= 8 ? "2" : "1";
  }
  return out;
}

/**
 * Verse la sortie du serveur dans le terminal du superviseur, son seul
 * écrivain (ADR-0013 §1).
 *
 * @param child - le serveur, lancé avec des tubes.
 * @param terminal - le terminal de développement.
 */
export function relayServerOutput(
  child: ChildProcess,
  terminal: DevTerminal,
): void {
  child.stdout?.on("data", (chunk: Buffer) =>
    terminal.ingest("server", "out", chunk),
  );
  child.stderr?.on("data", (chunk: Buffer) =>
    terminal.ingest("server", "err", chunk),
  );
}

/** Ce que l'aiguillage des messages du serveur sait atteindre — injecté, donc éprouvable. */
export interface IServerMessageRoutes {
  /** Le serveur émetteur est-il encore le serveur COURANT ? */
  isCurrent: () => boolean;
  /** Applique un plan de services portés et rend son acquittement. */
  applyHeldPlan: (plan: IDevHeldPlan) => IDevHeldPlanAck;
  /**
   * Arrête les services portés de tout propriétaire absent de `owners`
   * (`held-owners`, une fois par démarrage du serveur).
   */
  retainHeldOwners: (owners: readonly string[]) => void;
  /** Renvoie l'acquittement au serveur ÉMETTEUR. */
  reply: (ack: IDevHeldPlanAck) => void;
  /** Remet une trame JSON-RPC au pair du serveur ÉMETTEUR (voie en direct). */
  receiveRpc: (frame: object) => void;
  /** Retient le signal d'arrêt que le serveur annonce avoir capté. */
  receiveSignal: (signal: NodeJS.Signals) => void;
  /** Relance le serveur à sa demande — le chemin de `/restart`. */
  requestRestart: () => void;
  /** Le terminal en rendu humain, `null` ailleurs (`plain`, `json`, `--debug`). */
  terminal: Pick<
    DevTerminal,
    "setStatus" | "setRuntime" | "setActivity"
  > | null;
}

/**
 * Aiguille les messages d'UN serveur enfant : le plan de services portés est
 * appliqué et acquitté dans TOUS les rendus — il n'a rien à voir avec le
 * terminal, et le serveur attend son acquittement — ; le reste nourrit la
 * barre d'état quand il y en a une. Un serveur remplacé n'est plus écouté :
 * son plan arriverait après celui de son successeur et le défairait.
 *
 * @param routes - ce que l'aiguillage peut atteindre.
 * @returns le gestionnaire à brancher sur le canal du serveur.
 */
export function routeServerMessages(
  routes: IServerMessageRoutes,
): (message: DevChannelMessage) => void {
  return (message) => {
    if (!routes.isCurrent()) return;
    if (message.type === "held-plan") {
      routes.reply(routes.applyHeldPlan(message));
      return;
    }
    if (message.type === "held-owners") {
      routes.retainHeldOwners(message.owners);
      return;
    }
    if (message.type === "rpc") {
      routes.receiveRpc(message.frame);
      return;
    }
    if (message.type === "signal") {
      routes.receiveSignal(message.signal);
      return;
    }
    if (message.type === "restart-request") {
      routes.requestRestart();
      return;
    }
    const terminal = routes.terminal;
    if (terminal === null) return;
    if (message.type === "status-view") {
      terminal.setStatus(message.view, message.context, "ready");
    } else if (message.type === "runtime") {
      terminal.setRuntime({
        rssBytes: message.rssBytes,
        cpuPercent: message.cpuPercent,
        eluPercent: message.eluPercent,
      });
    } else if (message.type === "boot-step") {
      // Le cycle du noyau, suivi en direct dans la barre.
      terminal.setActivity(message.step, {
        done: message.done,
        total: message.total,
      });
    }
  };
}
