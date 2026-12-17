import { realpathSync } from "node:fs";
import path from "node:path";

/** La grammaire de chemins utile aux alignements — injectable pour éprouver Windows ailleurs. */
export type IPathGrammar = Pick<
  typeof path,
  "relative" | "isAbsolute" | "dirname" | "join" | "sep"
>;

/**
 * Dit si un chemin relatif (rendu par `relative`) reste DANS sa base.
 *
 * @param relative - le chemin relatif de la base vers la cible.
 * @param grammar - la grammaire qui l'a produit.
 * @returns `true` si la cible est la base ou l'un de ses descendants.
 */
function staysInside(relative: string, grammar: IPathGrammar): boolean {
  return !(
    relative === ".." ||
    relative.startsWith(`..${grammar.sep}`) ||
    grammar.isAbsolute(relative)
  );
}

/**
 * Rend la racine de l'application écrite comme le chemin d'où le chargeur de
 * modules a tiré le framework.
 *
 * Le chargeur ESM identifie un module par son URL, et un même dossier s'écrit
 * de plusieurs façons. Sous Windows, le nom court 8.3 (`C:\Users\RUNNER~1`)
 * que rendent `TEMP` et le répertoire courant n'est PAS développé par la
 * résolution de Node, quand un lanceur de tests rend la forme longue. Importer
 * le build de l'application depuis une racine écrite autrement que le paquet
 * `nodefony` déjà chargé en charge une SECONDE copie, que le garde de dualité
 * refuse.
 *
 * L'ancre — un fichier du framework tel que chargé — dit la forme à suivre :
 * quand elle vit sous la racine, la racine alignée est son ancêtre de même
 * profondeur. Sinon (framework lié hors de l'application, comme dans le dépôt
 * du framework), la racine est rendue inchangée.
 *
 * @param root - la racine trouvée (le répertoire courant, d'ordinaire).
 * @param anchor - chemin d'un fichier du framework, tel que chargé.
 * @param grammar - grammaire de chemins (`path.win32` pour éprouver Windows).
 * @param canonical - forme canonique d'un chemin existant (8.3 développé, liens suivis).
 * @returns la racine écrite comme l'ancre, ou `root` si rien ne les relie.
 */
export function alignRootWithLoader(
  root: string,
  anchor: string,
  grammar: IPathGrammar = path,
  canonical: (target: string) => string = realpathSync.native,
): string {
  let relative: string;
  try {
    relative = grammar.relative(canonical(root), canonical(anchor));
  } catch {
    return root;
  }
  if (relative === "" || !staysInside(relative, grammar)) return root;
  let aligned = anchor;
  for (let depth = relative.split(grammar.sep).length; depth > 0; depth--) {
    aligned = grammar.dirname(aligned);
  }
  return aligned;
}

/**
 * Réécrit un chemin sous la forme de la base qui le contient.
 *
 * Une résolution de paquet suit les liens de `node_modules` : la cible d'un
 * lien de workspace npm est celle qu'avait le dossier À L'INSTALLATION — sous
 * Windows, souvent son nom court 8.3. Le module chargé par ce chemin importe
 * alors `nodefony` sous une autre URL que l'application : seconde copie. Écrit
 * sous la forme de la racine, et sans lien à suivre, il rejoint la copie de
 * l'application.
 *
 * @param target - le chemin à réécrire (un point d'entrée résolu).
 * @param base - la base dont il faut adopter la forme (la racine de l'application).
 * @param grammar - grammaire de chemins (`path.win32` pour éprouver Windows).
 * @param canonical - forme canonique d'un chemin existant (8.3 développé, liens suivis).
 * @returns `target` réécrit sous `base`, ou inchangé s'il vit hors de la base.
 */
export function rebaseOnto(
  target: string,
  base: string,
  grammar: IPathGrammar = path,
  canonical: (target: string) => string = realpathSync.native,
): string {
  let relative: string;
  try {
    relative = grammar.relative(canonical(base), canonical(target));
  } catch {
    return target;
  }
  if (!staysInside(relative, grammar)) return target;
  return relative === "" ? base : grammar.join(base, relative);
}
