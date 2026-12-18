/**
 * `nodefony/cli` — l'outillage de la ligne de commande : le générateur
 * (`runScaffold` et sa spec), la page de manuel, le câblage MCP des agents.
 *
 * Ces noms ont d'abord été publiés par l'entrée principale `nodefony`. Or tout
 * processus qui l'importe — un serveur en production compris — chargeait alors
 * le générateur entier, qu'il n'appelle jamais (#1290). Ils vivent désormais
 * ici ; l'entrée principale les sert encore, dépréciés, pendant toute la série
 * 10, et les retire en 11.0 (#1330).
 *
 * Rien dans le noyau n'importe ce fichier : il n'est chargé que par qui le
 * demande.
 */
export { renderManPage, escapeRoff, MAN_PAGE_NAME } from "./manPage";
export { argvMcpWiring, mcpWiringPlan } from "./create";
export {
  runScaffold,
  resolveAnswers,
  scaffoldCaps,
  getScaffoldContext,
  hydrateQuestion,
  renderDemoModule,
} from "./scaffold/engine";
export type {
  IScaffoldContext,
  IScaffoldConnector,
  IScaffoldRequest,
  IScaffoldResult,
  IRenderDemoModuleOptions,
  IScaffoldRunOptions,
  TScaffoldAnswers,
} from "./scaffold/engine";
export { runAiMcpCommand } from "./aiMcp";
