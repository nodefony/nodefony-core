/** Les cibles d'un scaffold in-project : l'application racine et ses modules. */
import {
  type IPackageManifest,
  manifestString,
  readPackageManifest,
} from "./packageManifest";
import { type IRootManifest, resolveModuleLayout } from "./moduleLayout";
import { ScaffoldWriter } from "./writer";
import path from "node:path";

/** Cible d'un scaffold in-project : l'app racine ou un module du projet. */
export interface IScaffoldTarget {
  kind: "app" | "module";
  /** Nom affichable (package.json `name`). */
  name: string;
  /** Dossier du code (contient `index.ts` + `nodefony/`). */
  dir: string;
}

/**
 * Le nom et les workspaces du `package.json` racine, LUS par une garde —
 * jamais supposés par un cast : un manifeste illisible ou mal formé rend `{}`,
 * qui vaut le layout d'une application.
 *
 * @param projectRoot - racine du projet.
 * @param writer - transaction du scaffold (elle voit les écritures en attente).
 * @returns les deux champs que le moteur consulte, ceux qui sont bien formés.
 */
export function readRootManifest(
  projectRoot: string,
  writer: ScaffoldWriter,
): IRootManifest {
  let parsed: IPackageManifest;
  try {
    parsed = readPackageManifest(
      path.join(projectRoot, "package.json"),
      writer,
    );
  } catch {
    return {};
  }
  return toRootManifest(parsed);
}

/**
 * Le nom et les workspaces d'un manifeste relu, ceux qui sont bien formés.
 *
 * @param parsed - manifeste relu.
 * @returns les deux champs dont dépend le layout des modules.
 */
export function toRootManifest(parsed: IPackageManifest): IRootManifest {
  const manifest: IRootManifest = {};
  const name = manifestString(parsed, "name");
  if (name !== undefined) manifest.name = name;
  const workspaces = parsed.data["workspaces"];
  if (Array.isArray(workspaces)) {
    manifest.workspaces = workspaces.filter(
      (w): w is string => typeof w === "string",
    );
  }
  return manifest;
}

export function listTargets(
  projectRoot: string,
  writer: ScaffoldWriter = new ScaffoldWriter(),
): [IScaffoldTarget, ...IScaffoldTarget[]] {
  const readName = (dir: string): string | null => {
    try {
      const pkg = readPackageManifest(path.join(dir, "package.json"), writer);
      return manifestString(pkg, "name") ?? null;
    } catch {
      return null;
    }
  };
  // Racine sans manifeste lisible : le layout par défaut (`modules/`) reste la
  // bonne réponse — c'est celui d'une app.
  const rootManifest = readRootManifest(projectRoot, writer);
  const targets: [IScaffoldTarget, ...IScaffoldTarget[]] = [
    {
      kind: "app",
      name: rootManifest.name ?? path.basename(projectRoot),
      dir: projectRoot,
    },
  ];
  // Les dossiers de modules viennent des workspaces DÉCLARÉS : un monorepo qui
  // range ses paquets ailleurs que dans `modules/` est une cible comme une autre
  // (c'est le cas du dépôt du framework lui-même).
  const layout = resolveModuleLayout(rootManifest, path.basename(projectRoot));
  for (const rel of layout.targetDirs) {
    const modulesDir = path.join(projectRoot, ...rel.split("/"));
    if (!writer.exists(modulesDir)) {
      continue;
    }
    for (const entry of writer.listDir(modulesDir)) {
      const dir = path.join(modulesDir, entry.name);
      if (!entry.isDirectory || !writer.exists(path.join(dir, "index.ts"))) {
        continue;
      }
      targets.push({
        kind: "module",
        name: readName(dir) ?? entry.name,
        dir,
      });
    }
  }
  return targets;
}
