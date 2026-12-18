import type { IUsagePage } from "./usageReport";
import { MCP_CONFIG_FILE, MCP_TOKEN_ENV } from "./aiMcpReport";
import { AGENT_TARGETS } from "./agentTargets";

/** La page d'aide — `nodefony ai:mcp --help`, et le rappel après un refus. */
export const AI_MCP_USAGE: IUsagePage = {
  command: "nodefony ai:mcp",
  tagline:
    "déclare le serveur MCP de cette application à ton agent, et si tu veux " +
    "chez les agents installés",
  synopsis: [
    "nodefony ai:mcp [--auth|--no-auth] [--url <origine>] [options]",
    "nodefony ai:mcp --agent <liste> [--remove] [--global] [options]",
  ],
  sections: [
    {
      title: "CE QU'ELLE ÉCRIT",
      paragraph:
        `Le fichier ${MCP_CONFIG_FILE} du projet, et — si --agent est donné — ` +
        "la déclaration chez les agents nommés, par LEUR propre outil en " +
        "ligne de commande. Elle ne DÉMARRE rien : le serveur MCP est une " +
        "route de l'application, pas un process.",
    },
    {
      title: "AGENTS RECONNUS",
      lines: [`${AGENT_TARGETS.map((c) => c.key).join(" · ")} · all · none`],
      paragraph:
        "« none » — ou aucune case cochée en mode interactif — ne touche à " +
        "aucun agent : coder seul est un choix, pas un oubli.",
    },
  ],
  options: [
    {
      term: "-a, --auth",
      text:
        `mode authentifié : l'en-tête porte \${${MCP_TOKEN_ENV}}, jamais le ` +
        "jeton lui-même. Sans option, le mode déjà en place est CONSERVÉ",
    },
    { term: "--no-auth", text: "retire l'en-tête d'autorisation" },
    {
      term: "--no-token",
      text: "câble la porte sans enchaîner sur l'émission du jeton",
    },
    {
      term: "-u, --url <origine>",
      text: "origine forcée (ex. https://localhost:5152)",
    },
    {
      term: "--agent <liste>",
      text: "déclare AUSSI la porte chez ces agents, via leur propre CLI",
    },
    {
      term: "--remove",
      text: "avec --agent : retire la déclaration au lieu de la poser",
    },
    {
      term: "--global",
      text:
        "avec --agent : déclare dans TON foyer au lieu du projet (une seule " +
        "application servie)",
    },
    { term: "-n, --dry-run", text: "le plan, sans rien écrire" },
    { term: "-j, --json", text: "le même plan, exploitable par un script" },
    {
      term: "--cwd <chemin>",
      text: "point de départ (la racine de l'app est résolue en remontant)",
    },
  ],
  examples: [
    { term: "nodefony ai:mcp", text: "déclare la porte dans le projet" },
    {
      term: "nodefony ai:mcp --auth",
      text: "en mode authentifié — le jeton s'obtient par `nodefony security:mcp:token --write`",
    },
    {
      term: "nodefony ai:mcp --agent all",
      text: "et chez tous les agents installés sur ce poste",
    },
  ],
  exitCodes: [{ term: "66", text: "aucune application ici (EX_NOINPUT)" }],
};
