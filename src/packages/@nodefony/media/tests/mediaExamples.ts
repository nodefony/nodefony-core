import { existsSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

/**
 * Ce que partagent les bancs qui COMPILENT des exemples contre la lib média —
 * les recettes du skill (`clientMediaSkill.test.ts`) et les pages de la
 * documentation (`docExamples.test.ts`) : la table des entrées du paquet, le
 * découpage d'une page en blocs, et la compilation sous les options strictes.
 */
export const MEDIA = path.join(import.meta.dirname, "../src");

/** Les pages de la documentation : dans la lib ici, à la racine du module d'accueil là-bas. */
export const DOCS =
  [path.join(MEDIA, "docs"), path.join(MEDIA, "../docs")].find((dir) =>
    existsSync(dir),
  ) ?? path.join(MEDIA, "docs");

/** Les services Nodefony : dans la lib ici, à la racine du module d'accueil là-bas. */
export const SERVICES =
  [path.join(MEDIA, "nodefony"), path.join(MEDIA, "../nodefony")].find((dir) =>
    existsSync(path.join(dir, "MediaLiveService.ts")),
  ) ?? "";
if (SERVICES === "") throw new Error("services introuvables");

/** Chaque entrée du paquet : sa source, puis la ou les pages qui la décrivent. */
export const ENTRIES: Readonly<Record<string, readonly string[] | undefined>> =
  {
    model: ["index.ts", "model.md"],
    format: ["format/index.ts", "format.md"],
    "format/core": ["format/core/index.ts", "format-mp4.md"],
    "format/mp4/demux": ["format/mp4/demux.ts", "format-mp4.md"],
    "format/mp4/mux": ["format/mp4/mux.ts", "format-mp4.md"],
    record: ["record/index.ts", "format-mp4.md"],
    server: ["server/index.ts", "server.md"],
    web: ["web/index.ts", "web.md", "web-console.md"],
    "web/video": ["web/video/index.ts", "web-video.md"],
    "web/spatial": ["web/spatial/index.ts", "web-spatial.md"],
    "web/spatial/ku100": ["web/spatial/ku100.ts", "web-spatial.md"],
    "web/spatial/ui": ["web/spatial/ui/index.ts", "web-spatial.md"],
    "web/player": ["web/player/index.ts", "web-player.md"],
    "web/player/element": ["web/player/element/index.ts", "web-player.md"],
    "web/capture": ["web/capture/index.ts", "web-capture.md"],
    "web/container": ["web/container/index.ts", "web-container.md"],
    "web/container/live": ["web/container/live.ts", "web-container.md"],
    "web/container/waveform": ["web/container/waveform.ts", "web-container.md"],
    "web/mixer": ["web/mixer/index.ts", "web-mixer.md"],
    "web/clock": ["web/clock/index.ts", "web-mixer.md"],
    "web/screens": ["web/screens/index.ts", "web-screens.md"],
    "web/sources": ["web/sources/index.ts", "web-sources.md"],
    switcher: ["switcher/index.ts", "switcher.md"],
    generate: ["generate/index.ts", "generate.md"],
    testing: ["web/testing/index.ts", "testing.md"],
    // Le socle WebAssembly n'existe que dans le module d'accueil.
    runtime: ["runtime/index.ts", "web.md"],
  };

/** La source d'une entrée, ou `undefined` si elle n'existe pas ici. */
export const sourceOf = (entry: string): string | undefined => {
  if (entry === ".") return path.join(SERVICES, "index.ts");
  const file = ENTRIES[entry]?.[0];
  if (file === undefined) return undefined;
  const full = path.join(MEDIA, file);
  return existsSync(full) ? full : undefined;
};

export const pagesOf = (entry: string): readonly string[] =>
  entry === "." ? ["nodefony.md"] : (ENTRIES[entry]?.slice(1) ?? []);
export const ENTRY_NAMES = [".", ...Object.keys(ENTRIES)].filter(
  (entry) => sourceOf(entry) !== undefined,
);
export const publicName = (entry: string): string =>
  entry === "." ? "@nodefony/media" : `@nodefony/media/${entry}`;

export interface IBlock {
  readonly page: string;
  /** Ligne de l'ouverture du bloc, à partir de 1. */
  readonly line: number;
  readonly language: string;
  readonly code: string;
}
export interface IParts {
  readonly blocks: readonly IBlock[];
  /** La page sans ses blocs de code (une ligne vide à leur place). */
  readonly prose: string;
}

export const FENCE = "`".repeat(3);

/** Les blocs de code d'une page, et sa prose. */
export function split(page: string, text: string): IParts {
  const blocks: IBlock[] = [];
  const prose: string[] = [];
  let open: { line: number; language: string; indent: number } | null = null;
  let body: string[] = [];
  text.split("\n").forEach((line, index) => {
    const trimmed = line.trimStart();
    if (!trimmed.startsWith(FENCE)) {
      if (open === null) prose.push(line);
      else body.push(line.slice(open.indent));
      return;
    }
    prose.push("");
    if (open === null) {
      open = {
        line: index + 1,
        language: trimmed.slice(FENCE.length).trim(),
        indent: line.length - trimmed.length,
      };
      body = [];
      return;
    }
    blocks.push({
      page,
      line: open.line,
      language: open.language,
      code: body.join("\n"),
    });
    open = null;
  });
  return { blocks, prose: prose.join("\n") };
}

/**
 * Les options du paquet de destination (voir `clientMediaIsomorphic.test.ts`),
 * moins `noUnusedLocals` : une recette déclare ce qu'elle montre.
 */
export const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2024,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.esnext.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
  types: ["node"],
  strict: true,
  noImplicitReturns: true,
  noFallthroughCasesInSwitch: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  noImplicitOverride: true,
  experimentalDecorators: true,
  noEmit: true,
  skipLibCheck: true,
  // Dans le module, les paquets frères se lisent à leur source.
  customConditions: ["nodefony-source"],
  paths: Object.fromEntries(
    ENTRY_NAMES.map((entry) => [publicName(entry), [sourceOf(entry) ?? ""]]),
  ),
};

/** Où les blocs sont posés pour la compilation : dans la lib, pour résoudre comme elle. */
export const VIRTUAL = path.join(MEDIA, "__skill__");

/** Un chemin en `/` : c'est ainsi que TypeScript nomme ses fichiers, Windows compris. */
const slash = (file: string): string => file.split(path.sep).join("/");

/** Compile des blocs avec les entrées ; rend le programme et les erreurs DES BLOCS. */
export function compile(blocks: readonly IBlock[]): {
  program: ts.Program;
  errors: string[];
} {
  const virtual = new Map(
    blocks.map((block, index) => [
      slash(path.join(VIRTUAL, `block${index}.ts`)),
      block,
    ]),
  );
  const base = ts.createCompilerHost(OPTIONS);
  const host: ts.CompilerHost = {
    ...base,
    fileExists: (f) => virtual.has(f) || base.fileExists(f),
    readFile: (f) => virtual.get(f)?.code ?? base.readFile(f),
    getSourceFile: (f, version) => {
      const block = virtual.get(f);
      // `export {}` : chaque bloc est un module, ses noms ne se heurtent pas.
      return block === undefined
        ? base.getSourceFile(f, version)
        : ts.createSourceFile(f, `${block.code}\nexport {};\n`, version, true);
    },
  };
  const roots = ENTRY_NAMES.flatMap((entry) => sourceOf(entry) ?? []);
  const program = ts.createProgram(
    [...virtual.keys(), ...roots],
    OPTIONS,
    host,
  );
  const errors: string[] = [];
  for (const d of ts.getPreEmitDiagnostics(program)) {
    const block =
      d.file === undefined ? undefined : virtual.get(d.file.fileName);
    if (block === undefined || d.file === undefined || d.start === undefined)
      continue;
    const { line } = d.file.getLineAndCharacterOfPosition(d.start);
    const message = ts.flattenDiagnosticMessageText(d.messageText, " ");
    errors.push(`${block.page}:${block.line + line + 1} ${message}`);
  }
  return { program, errors };
}
