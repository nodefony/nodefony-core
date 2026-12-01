import { defineMcpGate } from "@nodefony/ai";
import { mcpTools } from "./mcp-tools";

/**
 * La porte MCP `/langchain/mcp` — définie UNE fois, validée au chargement : une clé
 * mal écrite, un outil mal formé ou un nom en double arrêtent le démarrage en
 * nommant la faute, jamais la première requête.
 *
 * Exposition : LOCALE. Seule la machine où tourne l'application peut frapper
 * (toute adresse distante reçoit `403`), aucune page web ne le peut (un en-tête
 * `Origin` hors de `allowedOrigins` reçoit `403` — c'est ce qui ferme le DNS
 * rebinding), et aucun jeton n'est demandé. En production derrière un relais,
 * la porte refuse donc tout le monde : c'est voulu.
 *
 * Pour l'ouvrir en production, régénère-la derrière un serveur d'autorisation
 * (`npx nodefony create controller <nom> --kind mcp --expose oauth`), ou lis
 * `node_modules/@nodefony/ai/docs/mcp.md` § « Monter une porte ».
 *
 * Une porte publie ce qu'elle CHOISIT : la liste ci-dessous, et rien d'autre.
 * `tools: "modules"` servirait en plus tout outil qu'un module installé déclare
 * (`getMcpTools()`), aujourd'hui ou demain — à réserver à l'outillage.
 */
export const mcpGate = defineMcpGate({
  instructions:
    "Outils de l'application. `weather` donne la météo actuelle d'une ville.",
  tools: mcpTools,
});
