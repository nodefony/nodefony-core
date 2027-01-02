import type { IMcpToolResult, InspectResult } from "nodefony";
import { mcpText } from "@nodefony/ai";

/**
 * Marge laissée au corps d'un refus. Un producteur qui explique pourquoi il
 * refuse tient en quelques centaines d'octets (un plan de page, une liste de
 * valeurs) ; au-delà, c'est une donnée déguisée en message d'erreur, et une
 * réponse démesurée sature la fenêtre de celui qui la lit.
 */
const MCP_ERROR_BODY_MAX_CHARS = 4_000;

/**
 * Rend un refus du plan d'administration — la phrase ET ce que le producteur a
 * joint pour la corriger.
 *
 * ⚠️ Rendre la seule phrase faisait conclure l'inverse de la vérité : demander
 * une section absente d'une page PRÉSENTE produit « … introuvable (404) », et
 * l'agent en déduisait que la page n'existait pas — alors que le producteur
 * joignait le plan de cette page, c'est-à-dire la réponse. Une porte qui résume
 * un refus lui fait dire autre chose.
 *
 * @param read - l'échec rendu par la lecture, corps du producteur inclus.
 * @returns le résultat d'outil, en erreur, borné en volume.
 */
export function mcpAdminFailure(
  read: Extract<InspectResult, { ok: false }>,
): IMcpToolResult {
  if (read.body === undefined || read.body === null) {
    return mcpText(read.message, true);
  }
  const rendered = JSON.stringify(read.body, null, 2);
  const body =
    rendered.length <= MCP_ERROR_BODY_MAX_CHARS
      ? rendered
      : `${rendered.slice(0, MCP_ERROR_BODY_MAX_CHARS)}\n… body du refus tronqué (${rendered.length} caractères)`;
  return mcpText(`${read.message}\n\n${body}`, true);
}
