import { parseArgs } from "node:util";
import {
  OptionsCommandInterface,
  CliKernel,
  Command,
  type ICommandResult,
} from "nodefony";
import type FrontendService from "../service/FrontendService";
import type { IViteSupervisorStatus } from "../interfaces/IViteSupervisor";

const options: OptionsCommandInterface = {
  helpGroup: "FRONT ET RÉSEAU",
  showBanner: false,
  kernelEvent: "onReady",
};

/**
 * Le rapport de `frontend:status` — producteur UNIQUE, écrit par la CLI et
 * rendu en part `text` à l'invite : deux rendus de la même donnée divergeraient.
 *
 * @param st - l'état du superviseur des fronts.
 * @param json - `--json`.
 * @returns le texte, fin de ligne comprise.
 */
function renderFrontendStatus(
  st: IViteSupervisorStatus,
  json: boolean,
): string {
  if (json) return `${JSON.stringify(st, null, 2)}\n`;
  const lines = [`state    : ${st.state}`, `endpoint : ${st.host}:${st.port}`];
  // Origine PUBLIQUE (P14.17) — celle que le navigateur utilise. Affichée
  // seulement quand elle diffère de l'endpoint d'écoute (dev déporté).
  if (st.origin && !st.origin.endsWith(`://${st.host}:${st.port}`)) {
    lines.push(`public   : ${st.origin}`);
  }
  lines.push(`pid      : ${st.pid ?? "-"}`, `entries  : ${st.entries.length}`);
  for (const e of st.entries) {
    lines.push(`  · ${e.entryName} [${e.type}] ${e.entryFile}`);
  }
  if (st.lastError) lines.push(`error    : ${st.lastError}`);
  return `${lines.join("\n")}\n`;
}

/**
 * `nodefony frontend:status` — lit l'état du superviseur Vite.
 *
 * Utilisé par Vision (Phase 10) pour afficher l'état du builder dans
 * son tableau de bord admin. Servie EN DIRECT à l'invite de
 * `nodefony development` ({@link FrontendStatus.readState}) : les hôtes Vite
 * vivent auprès du serveur qui tourne, qu'un sous-processus neuf ne voit pas.
 */
class FrontendStatus extends Command {
  constructor(cli: CliKernel) {
    super("frontend:status", "l'état du superviseur des fronts", cli, {
      ...options,
      examples: ["nodefony frontend:status", "nodefony frontend:status --json"],
    });
    this.addOption("-j, --json", "output as JSON");
  }

  /** Le service `frontend` du noyau, ou `null` s'il n'est pas enregistré. */
  #service(): FrontendService | null {
    return (
      (this.kernel?.container?.get("frontend") as
        FrontendService | undefined) ?? null
    );
  }

  override async generate(
    _arg: string,
    opts: { json: boolean },
  ): Promise<this> {
    const svc = this.#service();
    if (!svc) {
      this.log("service `frontend` not registered", "ERROR");
      return this;
    }
    process.stdout.write(renderFrontendStatus(svc.status(), opts.json));
    return this;
  }

  /**
   * Servie EN DIRECT à l'invite du superviseur : l'état des fronts que le
   * SERVEUR tient, lu par le même producteur que la CLI. `null` — la commande
   * part en sous-processus — pour l'aide, une option inconnue, un argument, ou
   * sans service `frontend` (le sous-processus le dit).
   */
  override async readState(
    args: readonly string[],
  ): Promise<ICommandResult | null> {
    let json: boolean;
    try {
      const { values, positionals } = parseArgs({
        args: [...args],
        options: { json: { type: "boolean", short: "j" } },
        allowPositionals: true,
        strict: true,
      });
      if (positionals.length > 0) return null;
      json = values.json === true;
    } catch {
      return null;
    }
    const svc = this.#service();
    if (svc === null) return null;
    const text = renderFrontendStatus(svc.status(), json);
    return {
      code: 0,
      parts: [json ? { text, mediaType: "application/json" } : { text }],
    };
  }
}

export default FrontendStatus;
