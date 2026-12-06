const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/**
 * Échappe une valeur pour le texte ET les attributs HTML (entre guillemets
 * doubles ou simples) — seule implémentation des pages que rend le module
 * (désinscription, aperçu des gabarits).
 *
 * @param value - texte brut.
 * @returns le texte, sans caractère qui ouvre une balise, une entité ou sort
 *   d'un attribut.
 */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}
