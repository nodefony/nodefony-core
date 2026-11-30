import { Command, CONSOLE_RUN_PROFILE } from "nodefony";
import type { CliKernel, OptionsCommandInterface } from "nodefony";

const options: OptionsCommandInterface = {
  showBanner: false,
  // CONSOLE long-running : aucun serveur HTTP/WS. `lifetime:"longrunning"` DÉCLARE le
  // mode daemon → le Kernel parke LUI-MÊME à `onReady` (cf Kernel.finishOrPark), gardant
  // le process vivant comme un worker de queue/consumer/agent, sans binder de port. La
  // commande n'a plus à inliner son park ni son keep-alive timer.
  kernelEvent: "onReady",
  // Jamais depuis l'invite : un démon ne rend jamais la main à son onglet.
  prompt: "refuse",
  lifetime: "longrunning",
  // Démon PUR : il ne lit ni n'écrit rien — il le DÉCLARE, sinon le Kernel
  // signale en ERROR les connexions auxquelles ses services ont renoncé.
  runProfile: CONSOLE_RUN_PROFILE,
};

/**
 * Commande `nodefony test:daemon` — démontre/teste le **mode DAEMON** : process CONSOLE
 * long-running qui ne démarre AUCUN serveur réseau mais reste vivant (park) jusqu'à un signal.
 * C'est le régime des workers de queue / consumers / agents IA / cron daemon (le master
 * cluster en est un autre exemple). Banc pour le filet d'intégration (3 modes de boot).
 */
class DaemonTest extends Command {
  override async generate(): Promise<void> {
    // Marqueur de readiness daemon (pas de "Server Listen on"). Le park + le keep-alive
    // sont désormais posés par le Kernel (lifetime:"longrunning" + servers:false), pas ici.
    this.log("DAEMON MODE OK — running without HTTP server", "INFO");
  }

  override async onKernelTerminate(): Promise<void> {
    // Graceful shutdown du daemon — fermerait ici les ressources (consumer, sockets…).
    // Le timer de park est libéré par Kernel.terminate (centralisé) — rien à nettoyer ici.
    this.log("DAEMON graceful shutdown (onKernelTerminate)", "INFO");
  }

  constructor(cli: CliKernel) {
    super(
      "test:daemon",
      "démon en console, sans serveur, jusqu'au signal",
      cli,
      { ...options, examples: ["nodefony test:daemon"] },
    );
  }
}

export default DaemonTest;
