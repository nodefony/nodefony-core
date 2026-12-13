/**
 * Lit un texte JSONC — le JSON que tolèrent les configurations d'outils
 * (oxlint, TypeScript) : commentaires `//` et `/* … *\/` retirés HORS des
 * chaînes, virgules finales admises.
 *
 * Une seule lecture pour tout le cœur : la garde de `doctor` en portait une qui
 * ne retirait que les lignes de commentaire ENTIÈRES — un commentaire en fin de
 * ligne rendait toute la grille illisible, donc « non contrôlée ».
 *
 * @param text - le contenu du fichier
 * @returns la valeur décodée
 * @throws SyntaxError si le texte, commentaires retirés, n'est pas du JSON
 */
export function parseJsonc(text: string): unknown {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === "\\") i++;
      }
      out += text.slice(start, i + 1);
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      // Bloc jamais refermé : le reste du texte est commentaire.
      i = end === -1 ? text.length : end + 1;
    } else {
      out += c;
    }
  }
  const decoded: unknown = JSON.parse(out.replace(/,(\s*[}\]])/gu, "$1"));
  return decoded;
}

/**
 * Lit un texte JSONC dont la racine doit être un OBJET.
 *
 * @param text - le contenu du fichier
 * @returns l'objet, ou `null` si le texte est illisible ou n'est pas un objet
 */
export function parseJsoncObject(text: string): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = parseJsonc(text);
  } catch {
    return null;
  }
  return isJsonObject(value) ? value : null;
}

/**
 * Une valeur JSON décodée est-elle un objet (ni tableau, ni `null`) ?
 *
 * @param value - la valeur décodée
 * @returns `true` si c'est un objet
 */
export function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
