import type { IMcpCaller, IMcpTool } from "nodefony";
import { collectMcpTools, declareMcpTools } from "@nodefony/ai";

/** Ce qu'il faut pour choisir les outils montrés à l'agent. */
export interface IAgentToolsOptions {
  /** Le nom de CE module, clé de sa vitrine. */
  ownName: string;
  /** CE module : ses outils sont toujours proposés (sous la règle d'accès). */
  own: unknown;
  /** Les modules chargés (`kernel.modules`), où chercher les outils nommés. */
  modules: Readonly<Record<string, unknown>> | undefined;
  /** Les outils d'AUTRES modules ouverts à l'agent, un par un (config `tools`). */
  named: readonly string[];
  /** Qui pose la question : la règle d'accès s'applique à lui. */
  caller: IMcpCaller;
  /** Une déclaration fautive de CE module (nom hors forme, collision…). */
  onSkip?: (why: string) => void;
}

/**
 * Les outils montrés à l'agent pour cet appelant : ceux de son module, plus
 * ceux d'autres modules NOMMÉS dans la configuration — jamais tous en bloc.
 *
 * La règle d'accès est celle de la porte MCP (`collectMcpTools`), appelée et
 * non recopiée : un outil nommé qui exige un scope que l'appelant n'a pas reste
 * invisible, comme par la porte. Un outil du module garde son nom face à un
 * homonyme nommé ailleurs.
 *
 * @returns les outils de l'agent, ceux du module d'abord
 */
export function selectAgentTools(options: IAgentToolsOptions): IMcpTool[] {
  const served = collectMcpTools({
    modules: { [options.ownName]: options.own },
    caller: options.caller,
    onSkip: options.onSkip,
  });
  if (options.named.length === 0 || options.modules === undefined) {
    return served;
  }
  const wanted = new Set(options.named);
  const taken = new Set(served.map((tool) => tool.name));
  const others: Record<string, unknown> = {};
  for (const [name, module] of Object.entries(options.modules)) {
    if (module !== options.own) others[name] = module;
  }
  // Les fautes des autres modules ne se signalent pas ici : leur propre porte
  // les dénonce déjà, et les répéter à chaque question noierait le journal.
  for (const tool of collectMcpTools({
    modules: others,
    caller: options.caller,
  })) {
    if (wanted.has(tool.name) && !taken.has(tool.name)) served.push(tool);
  }
  return served;
}

/**
 * Les noms ouverts à l'agent qu'AUCUN module chargé ne déclare — une faute de
 * frappe, ou un module absent (le devkit n'est pas chargé en production).
 *
 * Question sur le CODE, pas sur l'appelant : un outil retenu faute de droits
 * est déclaré, il n'est pas signalé ici.
 *
 * @returns les noms introuvables, dans l'ordre de la configuration
 */
export function undeclaredAgentTools(
  named: readonly string[],
  modules: Readonly<Record<string, unknown>> | undefined,
): string[] {
  if (named.length === 0) return [];
  const declared = new Set(
    declareMcpTools({ modules }).map((tool) => tool.name),
  );
  return named.filter((name) => !declared.has(name));
}
