/**
 * Les sources d'un BUNDLE serveur — UNE règle, pour tous ceux qui la lisent.
 *
 * Trois lecteurs se demandent si une source modifiée périme un `dist/` :
 * `doctor` (`freshness.ts#checkFreshness`), le superviseur de développement
 * au démarrage (`devBuildPlan.ts#isRootDistStale`) et son watch
 * (`devWatch.ts#isIgnoredWatchPath`). Chacun avait sa liste, et elles avaient
 * divergé : le watch ignorait `nodefony/frontend/register…Entry.ts` — du code
 * SERVEUR, importé par `index.ts` — parce que son dossier s'appelle
 * `frontend`. L'éditer ne rebâtissait rien, le serveur gardait l'ancien code,
 * et `doctor` rougissait à juste titre sans que rien n'explique pourquoi.
 *
 * Ce qui reste propre à un lecteur, ce sont ses RACINES : le watch surveille en
 * plus les modules locaux, qu'il rebâtit à part. Le verdict sur un chemin, lui,
 * vient d'ici.
 *
 * @module
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { isSkippedDir, isTestFile } from "./walk";

/**
 * Ce que porte le bundle serveur d'une application — ou d'un paquet du
 * framework —, relatif à sa racine. `config` racine ne sert qu'aux
 * applications héritées ; `src` aux applications qui y rangent du code.
 */
export const BUNDLE_SOURCE_ROOTS: readonly string[] = Object.freeze([
  "nodefony",
  "src",
  "config",
  "index.ts",
  "nodefony.config.ts",
  "env.ts",
]);

/**
 * Les dossiers sous lesquels `frontend` est du code SERVEUR : le dossier
 * serveur d'une application ou d'un module (`nodefony/frontend/`, qui
 * enregistre les entrées Vite) et la portée du paquet `@nodefony/frontend`
 * (le builder Vite).
 */
const SERVER_PARENTS: ReadonlySet<string> = new Set(["nodefony", "@nodefony"]);

/**
 * Ce dossier ouvre-t-il des sources CLIENT, servies par Vite et rechargées à
 * chaud, jamais bâties dans le bundle serveur ?
 *
 * « frontend » est à la fois un RÔLE (`studio/frontend/`,
 * `modules/x/frontend/`) et un nom de dossier SERVEUR (`nodefony/frontend/`,
 * `@nodefony/frontend`) : c'est le parent qui tranche.
 *
 * @param name - le nom du dossier.
 * @param parent - le nom de son parent, `undefined` à la racine.
 * @returns `true` si son contenu est du code navigateur.
 */
export function isClientSourceDir(
  name: string,
  parent: string | undefined,
): boolean {
  return (
    name === "frontend" && (parent === undefined || !SERVER_PARENTS.has(parent))
  );
}

/**
 * Ce chemin désigne-t-il une source SERVEUR qu'un bundle emporte — ou, pour un
 * dossier, un endroit où il peut s'en trouver ?
 *
 * Exclus : les dossiers produits, installés ou de test (`walk.ts#isSkippedDir`),
 * les sources client (`isClientSourceDir`), et pour un fichier tout ce qui
 * n'est pas un `.ts` bâti — un `.d.ts` est PRODUIT par le build, un test n'y
 * entre pas, un fichier en point est de la configuration d'outil.
 *
 * @param rel - chemin relatif à la racine du bundle, l'un ou l'autre séparateur.
 * @param isFile - `true` pour un fichier, `false` pour un dossier.
 * @returns `true` si une modification à cet endroit périme le bundle.
 */
export function isServerSourcePath(rel: string, isFile: boolean): boolean {
  // Les deux séparateurs : la règle vaut pour un chemin de `fs.watch` sous
  // Windows comme pour un chemin écrit en `/`.
  const segments = rel.split(/[\\/]/u).filter((s) => s !== "" && s !== ".");
  const dirCount = isFile ? segments.length - 1 : segments.length;
  let parent: string | undefined;
  for (let i = 0; i < dirCount; i++) {
    const segment = segments[i] ?? "";
    if (isSkippedDir(segment) || isClientSourceDir(segment, parent)) {
      return false;
    }
    parent = segment;
  }
  if (!isFile) return true;
  const name = segments[segments.length - 1] ?? "";
  return (
    name.endsWith(".ts") &&
    !name.endsWith(".d.ts") &&
    !name.startsWith(".") &&
    !isTestFile(name)
  );
}

/**
 * Le manifeste de ce dossier déclare-t-il un script `build` ? Illisible →
 * oui : on préfère juger un paquet que l'ignorer.
 *
 * @param dir - dossier qui porte un `package.json`.
 * @returns `true` si le dossier se bâtit lui-même.
 */
export function hasBuildScript(dir: string): boolean {
  try {
    const pkg: unknown = JSON.parse(
      readFileSync(path.join(dir, "package.json"), "utf8"),
    );
    if (typeof pkg !== "object" || pkg === null || !("scripts" in pkg))
      return false;
    const { scripts } = pkg;
    return (
      typeof scripts === "object" &&
      scripts !== null &&
      "build" in scripts &&
      typeof scripts.build === "string"
    );
  } catch {
    return true;
  }
}

/** La source la plus récente d'un bundle, et laquelle. */
export interface INewestSource {
  /** Sa date de modification (`mtimeMs`), `0` s'il n'y a aucune source. */
  readonly mtime: number;
  /** Son chemin relatif à la racine, écrit en `/` ; vide s'il n'y en a pas. */
  readonly file: string;
}

/**
 * La source serveur la plus RÉCEMMENT modifiée d'un bundle.
 *
 * Parcours élagué : un dossier exclu n'est jamais lu (`node_modules` d'un
 * paquet compris). Une unité de build IMBRIQUÉE — un dossier dont le
 * `package.json` déclare un script `build` — a son propre `dist/` : ses
 * sources ne périment pas celui-ci. Vécu : dans un dépôt qui porte ses paquets
 * sous `src/`, chaque source de `src/packages/@nodefony/http` était comparée au
 * `dist/` de l'APPLICATION. Un module local sans script `build`, compilé par
 * la racine, reste compté.
 *
 * @param root - racine du bundle (application, ou paquet lié).
 * @returns la source la plus récente — `mtime` à `0` s'il n'y en a aucune.
 */
export function newestBundleSource(root: string): INewestSource {
  let mtime = 0;
  let file = "";
  const consider = (rel: string, abs: string): void => {
    const s = statSync(abs, { throwIfNoEntry: false });
    if (s !== undefined && s.isFile() && s.mtimeMs > mtime) {
      mtime = s.mtimeMs;
      // Le FICHIER, pas la racine qui le contient : « `src` est plus récent que
      // le build » n'aide personne à comprendre pourquoi le contrôle crie.
      file = rel;
    }
  };
  for (const top of BUNDLE_SOURCE_ROOTS) {
    const abs = path.join(root, top);
    const stat = statSync(abs, { throwIfNoEntry: false });
    if (stat === undefined) continue;
    if (stat.isFile()) {
      if (isServerSourcePath(top, true)) consider(top, abs);
      continue;
    }
    if (!stat.isDirectory()) continue;
    // Pile explicite, chemins relatifs écrits en `/` (ils voyagent jusqu'au
    // message) ; l'accès disque passe par `path.join`.
    const pending: string[] = [top];
    let current: string | undefined;
    while ((current = pending.pop()) !== undefined) {
      const dir = path.join(root, ...current.split("/"));
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        // Un dossier illisible n'est pas une source périmée.
        continue;
      }
      if (
        current !== top &&
        entries.some((e) => e.isFile() && e.name === "package.json") &&
        hasBuildScript(dir)
      ) {
        continue;
      }
      for (const entry of entries) {
        const rel = `${current}/${entry.name}`;
        if (entry.isDirectory()) {
          if (isServerSourcePath(rel, false)) pending.push(rel);
        } else if (entry.isFile() && isServerSourcePath(rel, true)) {
          consider(rel, path.join(dir, entry.name));
        }
      }
    }
  }
  return { mtime, file };
}
