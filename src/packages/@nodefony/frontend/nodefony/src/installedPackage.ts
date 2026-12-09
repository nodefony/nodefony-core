import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Un paquet tel qu'il est installé : son dossier et sa version.
 */
export interface IInstalledPackage {
  /** Dossier du paquet (`…/node_modules/<nom>`). */
  readonly dir: string;
  /** Version lue dans son `package.json`, `null` si elle n'y figure pas. */
  readonly version: string | null;
}

/**
 * Trouve un paquet comme Node le résoudrait depuis `fromDir` : le premier
 * `node_modules/<nom>/package.json` en remontant. Lecture du fichier plutôt
 * que résolution : un paquet dont les `exports` ne publient pas
 * `package.json` y échapperait.
 *
 * Le premier fichier trouvé arrête la remontée, comme chez Node : un
 * `package.json` illisible rend le paquet avec une version `null`, il ne fait
 * pas chercher plus haut un autre exemplaire que Node ne chargerait pas.
 *
 * @param name - le nom du paquet (`nom` ou `@scope/nom`).
 * @param fromDir - le dossier d'où l'import part.
 * @returns le paquet, ou `null` s'il est introuvable.
 */
export async function findInstalledPackage(
  name: string,
  fromDir: string,
): Promise<IInstalledPackage | null> {
  const segments = name.split("/");
  for (let current = path.resolve(fromDir); ;) {
    const dir = path.join(current, "node_modules", ...segments);
    const text = await readFile(path.join(dir, "package.json"), "utf8").catch(
      () => null,
    );
    if (text !== null) return { dir, version: versionOf(text) };
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * La version INSTALLÉE d'un paquet, telle que Node la résoudrait depuis
 * `fromDir` ({@link findInstalledPackage}).
 *
 * @param name - le nom du paquet.
 * @param fromDir - le dossier d'où l'import part.
 * @returns la version, ou `null` si le paquet est introuvable.
 */
export async function installedVersion(
  name: string,
  fromDir: string,
): Promise<string | null> {
  return (await findInstalledPackage(name, fromDir))?.version ?? null;
}

/** Le champ `version` d'un `package.json`, ou `null`. */
function versionOf(text: string): string | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" &&
      parsed !== null &&
      "version" in parsed &&
      typeof parsed.version === "string"
      ? parsed.version
      : null;
  } catch {
    return null;
  }
}
