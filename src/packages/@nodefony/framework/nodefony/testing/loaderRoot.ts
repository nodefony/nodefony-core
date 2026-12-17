import { realpathSync } from "node:fs";
import path from "node:path";

/** La grammaire de chemins utile à l'alignement — injectable pour éprouver Windows ailleurs. */
export type IPathGrammar = Pick<
  typeof path,
  "relative" | "isAbsolute" | "dirname" | "sep"
>;

/**
 * Rend la racine de l'application sous la forme par laquelle le chargeur de
 * modules a atteint le framework.
 *
 * Un même dossier s'écrit de plusieurs façons, et le chargeur ESM identifie un
 * module par son URL : sous Windows, le nom court 8.3 (`C:\Users\RUNNER~1`)
 * que rendent `TEMP` et le répertoire courant n'est PAS développé par la
 * résolution de Node, quand un lanceur de tests rend la forme longue. Le noyau
 * importe le build de l'application depuis sa racine ; écrite autrement que
 * celle d'où vient `nodefony`, elle charge une SECONDE copie du framework, et
 * le garde de dualité refuse le démarrage.
 *
 * L'ancre — un fichier du framework tel que le chargeur l'a résolu — dit la
 * forme à suivre : quand elle vit sous la racine, la racine alignée est son
 * ancêtre de même profondeur. Sinon (framework lié hors de l'application,
 * comme dans le dépôt du framework), la racine est rendue inchangée.
 *
 * @param root - la racine trouvée (répertoire courant, option `root`).
 * @param anchor - chemin d'un fichier du framework, tel que chargé.
 * @param grammar - grammaire de chemins (`path.win32` pour éprouver Windows).
 * @param canonical - forme canonique d'un chemin existant (8.3 développé).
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
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${grammar.sep}`) ||
    grammar.isAbsolute(relative)
  ) {
    return root;
  }
  let aligned = anchor;
  for (let depth = relative.split(grammar.sep).length; depth > 0; depth--) {
    aligned = grammar.dirname(aligned);
  }
  return aligned;
}
