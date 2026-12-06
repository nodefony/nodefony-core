import { readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Ce que ce test prouve : la partie ISOMORPHE de la lib média (`media`,
 * `media/format`) se compile avec la seule bibliothèque standard d'ECMAScript —
 * ni DOM, ni types Node. Un `MediaStream`, un `document`, un `Buffer` ou un
 * `setTimeout` glissé dans `model/` ou `format/` compile pourtant dans
 * l'application, dont le `tsconfig` charge `DOM` ET `node` : rien d'autre ne
 * le verrait, et l'import casserait chez celui qui n'a pas ces globales
 * (un serveur sans DOM, un worker, un navigateur sans Node).
 */
const MEDIA = path.join(import.meta.dirname, "..", "client", "media");
const ISOMORPHIC = ["model", "format"];

/** Les sources isomorphes : `index.ts` de la lib et tout `model/`, `format/`. */
const sources = [
  path.join(MEDIA, "index.ts"),
  ...ISOMORPHIC.flatMap((dir) =>
    readdirSync(path.join(MEDIA, dir), { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts"))
      .map((f) => path.join(MEDIA, dir, f)),
  ),
];

/** ECMAScript seul : aucune bibliothèque d'hôte, aucun `@types`. */
const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2024,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.es2024.d.ts"],
  types: [],
  strict: true,
  noEmit: true,
  skipLibCheck: true,
};

/**
 * Les globales admises EN PLUS d'ECMAScript : celles de l'API commune minimale
 * du WinterTC (Ecma TC55), présentes dans Node, les navigateurs, Deno, Bun et
 * les workers. Une par une, avec la forme réellement employée : en ajouter une
 * demande de la justifier ici. `URL` : résoudre l'adresse d'un rendu HLS
 * relative au manifeste (`parseAudioRenditions`).
 */
const COMMON = path.join(MEDIA, "__wintertc__.d.ts");
const COMMON_SOURCE = `declare class URL {
  constructor(url: string, base?: string | URL);
  readonly href: string;
}
`;

/** Un hôte de compilation qui sert les déclarations communes et des fichiers virtuels. */
function hostWith(virtual: ReadonlyMap<string, string>): ts.CompilerHost {
  const files = new Map([[COMMON, COMMON_SOURCE], ...virtual]);
  const base = ts.createCompilerHost(OPTIONS);
  return {
    ...base,
    fileExists: (f) => files.has(f) || base.fileExists(f),
    readFile: (f) => files.get(f) ?? base.readFile(f),
    getSourceFile: (f, v) => {
      const text = files.get(f);
      return text === undefined
        ? base.getSourceFile(f, v)
        : ts.createSourceFile(f, text, v);
    },
  };
}

/** Les erreurs de compilation, une par ligne `fichier:ligne message`. */
function diagnostics(
  files: string[],
  virtual: ReadonlyMap<string, string> = new Map(),
): string[] {
  const program = ts.createProgram(
    [COMMON, ...files],
    OPTIONS,
    hostWith(virtual),
  );
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const where =
      d.file && d.start !== undefined
        ? `${path.relative(MEDIA, d.file.fileName)}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1}`
        : "";
    return `${where} ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  });
}

describe("lib média — la partie isomorphe ne dépend d'aucun hôte", () => {
  it("model/ et format/ compilent avec ECMAScript seul (ni DOM, ni Node)", () => {
    expect(sources.length).toBeGreaterThan(10);
    expect(diagnostics(sources)).toEqual([]);
  });

  it("n'importe ni le navigateur (`web/`) ni un module Node", () => {
    const program = ts.createProgram(sources, OPTIONS);
    const offenders: string[] = [];
    for (const file of sources) {
      const sf = program.getSourceFile(file);
      if (sf === undefined) continue;
      for (const stmt of sf.statements) {
        if (!ts.isImportDeclaration(stmt) && !ts.isExportDeclaration(stmt))
          continue;
        const spec = stmt.moduleSpecifier;
        if (spec === undefined || !ts.isStringLiteral(spec)) continue;
        if (/(^|\/)web(\/|$)|^node:|^nodefony/u.test(spec.text))
          offenders.push(`${path.relative(MEDIA, file)} → ${spec.text}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("le contrôle mord : un symbole du DOM ou de Node y serait refusé", () => {
    // Témoin : sans ce cas rouge, un contrôle mal réglé (lib DOM chargée par
    // erreur) passerait vert sur n'importe quoi.
    const probe = path.join(MEDIA, "format", "__probe__.ts");
    const source =
      "export const a = document.title;\n" +
      "export const b = Buffer.from([1]);\n" +
      "export const c = setTimeout(() => 0, 1);\n";
    const errors = diagnostics([probe], new Map([[probe, source]]));
    expect(errors.some((e) => e.includes("'document'"))).toBe(true);
    expect(errors.some((e) => e.includes("'Buffer'"))).toBe(true);
    expect(errors.some((e) => e.includes("'setTimeout'"))).toBe(true);
  });
});
