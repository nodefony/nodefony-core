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
      const end = stringEnd(text, i);
      out += text.slice(i, end + 1);
      i = end;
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

/** Fin d'une chaîne JSON ouverte à `start` (index du guillemet fermant). */
function stringEnd(text: string, start: number): number {
  let i = start + 1;
  for (; i < text.length && text[i] !== '"'; i++) {
    if (text[i] === "\\") i++;
  }
  return i;
}

/**
 * Les commentaires qui accompagnent chaque chaîne d'un tableau JSONC — ceux
 * écrits depuis l'entrée précédente, et celui qui suit une entrée sur SA
 * ligne. Une grille réécrite garde ainsi l'explication d'une exclusion, que
 * {@link parseJsonc} retire.
 *
 * Lecture du texte, pas de la valeur : seul le PREMIER tableau rangé sous
 * `key` est lu, et seules ses chaînes reçoivent des commentaires.
 *
 * @param text - le contenu du fichier
 * @param key - la clé du tableau (`ignorePatterns`)
 * @returns chaîne → lignes de commentaire, telles qu'écrites (indentation retirée)
 */
export function arrayEntryComments(
  text: string,
  key: string,
): Map<string, string[]> {
  const comments = new Map<string, string[]>();
  let i = 0;
  let open = -1;
  // 1. L'ouverture du tableau, hors chaînes et commentaires.
  while (i < text.length && open === -1) {
    const c = text[i];
    if (c === '"') {
      const end = stringEnd(text, i);
      const literal = text.slice(i, end + 1);
      i = end + 1;
      if (literal === JSON.stringify(key)) {
        const opening = /^\s*:\s*\[/u.exec(text.slice(i));
        if (opening !== null) open = i + opening[0].length;
      }
    } else if (c === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      i = end === -1 ? text.length : end;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 2;
    } else {
      i++;
    }
  }
  if (open === -1) return comments;
  // 2. Les entrées, et ce qui les entoure.
  let pending: string[] = [];
  let last: string | null = null;
  let sameLine = false;
  const attach = (lines: string[]): void => {
    if (sameLine && last !== null) {
      comments.set(last, [...(comments.get(last) ?? []), ...lines]);
    } else {
      pending.push(...lines);
    }
  };
  for (i = open; i < text.length;) {
    const c = text[i];
    if (c === "]") break;
    if (c === '"') {
      const end = stringEnd(text, i);
      const value: unknown = JSON.parse(text.slice(i, end + 1));
      i = end + 1;
      if (typeof value !== "string") continue;
      if (pending.length > 0) comments.set(value, pending);
      pending = [];
      last = value;
      sameLine = true;
    } else if (c === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i);
      attach([text.slice(i, end === -1 ? text.length : end).trimEnd()]);
      i = end === -1 ? text.length : end;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end === -1 ? text.length : end + 2;
      attach(
        text
          .slice(i, stop)
          .split("\n")
          .map((l) => l.trim()),
      );
      i = stop;
    } else {
      if (c === "\n") sameLine = false;
      i++;
    }
  }
  return comments;
}
