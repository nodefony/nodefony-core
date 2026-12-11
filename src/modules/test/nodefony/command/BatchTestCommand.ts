import { Command } from "nodefony";
import type { CliKernel, OptionsCommandInterface } from "nodefony";

const options: OptionsCommandInterface = {
  showBanner: false,
  // CONSOLE one-shot : aucun setType("SERVER") → 0 serveur HTTP/WS. Le Kernel boote
  // jusqu'à onReady, generate s'exécute, puis setCommandComplete(onReady) → terminate(0).
  kernelEvent: "onReady",
};

/** Préfixe de la ligne de rapport que `--report` écrit sur la sortie standard. */
export const BATCH_REPORT_PREFIX = "NF-BATCH-REPORT ";

/**
 * Commande `nodefony test:batch` — démontre/teste le **mode BATCH one-shot** : boot CONSOLE
 * (sans serveur réseau), exécution d'un job, puis terminaison propre. Sert de banc pour le
 * filet d'intégration (3 modes : server / batch / daemon) et exerce le dispatch d'une
 * commande de MODULE (namespace `<module>:<action>`).
 *
 * Son run est ALLÉGÉ (ADR-0032) : c'est une commande de module non déclarée, les
 * modules `servesTraffic` n'y sont pas chargés. `--report` écrit ce que le run a
 * réellement : modules chargés, modules écartés et leur raison, services posés —
 * `CliIntegration.test.ts` le compare à une commande intégrée qui charge tout.
 */
class BatchTest extends Command {
  constructor(cli: CliKernel) {
    super("test:batch", "tâche ponctuelle en console, sans serveur", cli, {
      ...options,
      examples: ["nodefony test:batch", "nodefony test:batch --report"],
    });
    this.addOption(
      "--report",
      "écrit en JSON les modules chargés, écartés, et les services posés",
    );
  }

  override async generate(opts: { report?: boolean }): Promise<void> {
    // Marqueur lu par le filet : prouve qu'un job CONSOLE a tourné sans démarrer de serveur.
    this.log("BATCH MODE OK — one-shot console job done", "INFO");
    const kernel = this.kernel;
    if (opts.report !== true || !kernel) return;
    const report = {
      modules: Object.keys(kernel.modules),
      gated: kernel.getBootReport().modulesGated,
      services: kernel.container?.keys() ?? [],
    };
    process.stdout.write(`${BATCH_REPORT_PREFIX}${JSON.stringify(report)}\n`);
  }

  override async onKernelTerminate(): Promise<void> {
    // Démontre le hook de cleanup disponible pour tous les modes.
    this.log("BATCH cleanup (onKernelTerminate)", "INFO");
  }
}

export default BatchTest;
