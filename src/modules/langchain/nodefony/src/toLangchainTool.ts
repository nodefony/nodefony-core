import { tool } from "langchain";
import type { IMcpCaller, IMcpTool, IMcpToolRun } from "nodefony";
import { callMcpTool } from "@nodefony/ai";
import type { IAgentEventSink } from "../interfaces/IAgentEvent";

/** Ce que l'adaptateur partage entre tous les outils d'UNE question. */
export interface IToolBridge {
  /**
   * Les outils SERVIS à cet appelant (`collectMcpTools`), et eux seuls :
   * `callMcpTool` ne refait aucun contrôle d'accès, il cherche dans cette liste.
   */
  served: readonly IMcpTool[];
  /** L'appelant établi par la connexion, transmis à chaque handler. */
  caller: IMcpCaller;
  /** Reçoit chaque appel d'outil et son résultat. */
  onEvent: IAgentEventSink;
  /** Annulation de la question en cours, prêtée aux outils longs. */
  run: IMcpToolRun;
}

/** Une valeur reçue du modèle est-elle un objet d'arguments ? */
function isArgs(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Traduit un outil MCP de l'application en outil LangChain — sans conversion.
 *
 * Le JSON Schema de l'outil part TEL QUEL : LangChain l'accepte comme schéma
 * d'arguments, et c'est ce que le modèle lit pour décider de l'appeler. Aucun
 * schéma Zod n'est réécrit à côté — une seconde copie divergerait.
 *
 * ⭐ **L'exécution passe par `callMcpTool`, jamais par `handler` en direct.**
 * C'est la même voie que la porte MCP : refus des arguments inconnus, scopes
 * exigés par ces arguments (`scopesFor`), échec métier rendu en texte. Appeler
 * le handler à la main aurait recopié — en moins bien — une règle qui vit déjà
 * au framework.
 *
 * Un échec métier (`isError`) revient au modèle comme un texte : c'est ce qui
 * lui permet de se corriger seul (« ville inconnue, voici les villes connues »).
 *
 * @param mcp - l'outil tel que le module l'a déclaré
 * @param bridge - outils servis, appelant, événements et annulation
 * @returns un outil que `createAgent` sait donner au modèle
 */
export function toLangchainTool(mcp: IMcpTool, bridge: IToolBridge) {
  return tool(
    async (input: unknown): Promise<string> => {
      const args = isArgs(input) ? input : {};
      bridge.onEvent({ type: "tool-call", name: mcp.name, args });
      const result = await callMcpTool(
        mcp.name,
        args,
        bridge.served,
        bridge.caller,
        bridge.run,
      );
      const text =
        result === null
          ? `Outil « ${mcp.name} » indisponible pour cet appelant.`
          : result.content.map((part) => part.text).join("\n");
      const isError = result === null || result.isError === true;
      bridge.onEvent({ type: "tool-result", name: mcp.name, text, isError });
      return text;
    },
    {
      name: mcp.name,
      description: mcp.description,
      schema: mcp.inputSchema,
    },
  );
}
