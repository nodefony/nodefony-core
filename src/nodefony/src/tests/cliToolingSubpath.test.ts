/**
 * #1290 — le générateur n'entre plus dans un processus qui n'en a pas l'usage.
 *
 * L'outillage de la ligne de commande (`create`, `upgrade`, `ai:mcp`, la page
 * de manuel, et le moteur `scaffold/engine` qu'ils tirent : ~1,3 Mo de sources)
 * était importé STATIQUEMENT par le noyau — par `CliKernel`, par les classes de
 * commande, et par `doctor` via `checkFreshness`. Tout serveur le chargeait.
 *
 * Ce banc lit le graphe des imports STATIQUES (les `import()` dynamiques et
 * les imports de type, effacés à la compilation, ne chargent rien) et exige :
 *
 * 1. que ni l'entrée principale ni le lanceur n'atteignent le générateur, une
 *    fois retirée la seule arête tolérée en 10.x — `index.ts` → `cli/tooling.ts`,
 *    qui sert encore les noms dépréciés (retrait en 11.0, #1330) ;
 * 2. que chaque nom servi par cette arête porte `@deprecated` — la promesse
 *    faite aux utilisateurs, et ce que leur éditeur barre ;
 * 3. que le sous-chemin `nodefony/cli` désigne le fichier bâti de ce baril.
 */
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGE = path.resolve(SRC, "..");
const rel = (file: string): string =>
  path.relative(SRC, file).split(path.sep).join("/");

/** Les racines du générateur : ce qu'aucun chargement ordinaire ne doit tirer. */
const GENERATOR = new Set([
  "cli/create.ts",
  "cli/scaffold/engine.ts",
  "cli/upgrade.ts",
  "cli/aiMcp.ts",
  "cli/manPage.ts",
]);

/** La seule arête qui y mène encore, le temps de la série 10. */
const TOLERATED = "index.ts → cli/tooling.ts";

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
}

function resolveRelative(from: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = path.resolve(path.dirname(from), specifier);
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
  ]) {
    if (/\.tsx?$/.test(candidate) && existsSync(candidate)) return candidate;
  }
  return null;
}

/** Ce qu'une déclaration charge à l'exécution : rien si elle ne porte que des types. */
function loadsAtRuntime(
  statement: ts.ImportDeclaration | ts.ExportDeclaration,
): boolean {
  if (ts.isExportDeclaration(statement)) {
    if (statement.isTypeOnly) return false;
    const clause = statement.exportClause;
    if (clause && ts.isNamedExports(clause) && clause.elements.length > 0) {
      return clause.elements.some((element) => !element.isTypeOnly);
    }
    return true;
  }
  const clause = statement.importClause;
  if (!clause) return true; // import pour effet de bord
  if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return false;
  if (clause.name) return true;
  const bindings = clause.namedBindings;
  if (!bindings || ts.isNamespaceImport(bindings)) return true;
  if (bindings.elements.length === 0) return true;
  return bindings.elements.some((element) => !element.isTypeOnly);
}

const edgesCache = new Map<string, string[]>();
function staticImports(file: string): string[] {
  const cached = edgesCache.get(file);
  if (cached) return cached;
  const out: string[] = [];
  for (const statement of parse(file).statements) {
    if (
      (ts.isImportDeclaration(statement) ||
        ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      loadsAtRuntime(statement)
    ) {
      const target = resolveRelative(file, statement.moduleSpecifier.text);
      if (target) out.push(target);
    }
  }
  edgesCache.set(file, out);
  return out;
}

/** Le premier chemin de `root` vers le générateur, ou `null`. */
function pathToGenerator(root: string, skip: string): string | null {
  const previous = new Map<string, string | null>([[root, null]]);
  const queue = [root];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    if (GENERATOR.has(rel(current))) {
      const chain: string[] = [];
      for (let at: string | null = current; at; at = previous.get(at) ?? null) {
        chain.unshift(rel(at));
      }
      return chain.join(" → ");
    }
    for (const next of staticImports(current)) {
      if (`${rel(current)} → ${rel(next)}` === skip) continue;
      if (!previous.has(next)) {
        previous.set(next, current);
        queue.push(next);
      }
    }
  }
  return null;
}

/** Les noms qu'un fichier réexporte depuis `specifier`, avec leur commentaire de tête. */
function reexportsFrom(
  file: string,
  specifier: string,
): { name: string; leading: string }[] {
  const source = parse(file);
  const text = source.getFullText();
  const out: { name: string; leading: string }[] = [];
  for (const statement of source.statements) {
    if (
      !ts.isExportDeclaration(statement) ||
      !statement.moduleSpecifier ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== specifier ||
      !statement.exportClause ||
      !ts.isNamedExports(statement.exportClause)
    ) {
      continue;
    }
    for (const element of statement.exportClause.elements) {
      const comments =
        ts.getLeadingCommentRanges(text, element.getFullStart()) ?? [];
      out.push({
        name: element.name.text,
        leading: comments.map((c) => text.slice(c.pos, c.end)).join("\n"),
      });
    }
  }
  return out;
}

describe("#1290 — le générateur hors du chargement ordinaire", () => {
  for (const root of ["index.ts", "bin/nodefony.ts"]) {
    it(`${root} n'atteint le générateur que par l'arête dépréciée`, () => {
      const chain = pathToGenerator(path.join(SRC, root), TOLERATED);
      expect(
        chain,
        `import statique vers le générateur : ${chain}. Charger par import() à l'exécution, ou extraire ce dont le noyau a besoin dans un fichier léger.`,
      ).toBeNull();
    });
  }

  it("chaque nom servi par index.ts depuis cli/tooling porte @deprecated, et tooling n'en publie pas d'autre", () => {
    const served = reexportsFrom(path.join(SRC, "index.ts"), "./cli/tooling");
    const undeprecated = served
      .filter(
        ({ leading }) =>
          !(
            leading.includes("@deprecated") && leading.includes("nodefony/cli")
          ),
      )
      .map(({ name }) => name);
    expect(
      undeprecated,
      "réexport sans @deprecated nommant nodefony/cli",
    ).toEqual([]);
    const published = parse(path.join(SRC, "cli/tooling.ts"))
      .statements.filter(ts.isExportDeclaration)
      .flatMap((statement) =>
        statement.exportClause && ts.isNamedExports(statement.exportClause)
          ? statement.exportClause.elements.map((element) => element.name.text)
          : [],
      );
    expect(served.map(({ name }) => name).sort()).toEqual(
      [...published].sort(),
    );
  });

  it("le sous-chemin nodefony/cli désigne le baril bâti", () => {
    const manifest: unknown = JSON.parse(
      readFileSync(path.join(PACKAGE, "package.json"), "utf8"),
    );
    const exportsField =
      typeof manifest === "object" && manifest !== null && "exports" in manifest
        ? manifest.exports
        : null;
    const entry =
      typeof exportsField === "object" &&
      exportsField !== null &&
      "./cli" in exportsField
        ? exportsField["./cli"]
        : null;
    expect(entry).toEqual({
      types: "./dist/types/cli/tooling.d.ts",
      import: "./dist/node/cli/tooling.js",
      default: "./dist/node/cli/tooling.js",
    });
  });
});
