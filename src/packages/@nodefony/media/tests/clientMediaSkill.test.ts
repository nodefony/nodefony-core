import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import { LIFE, LIFE_MS } from "./patience";

/**
 * Le skill `nodefony-media` est ce qu'un agent lit AVANT d'écrire : une recette
 * qui ne compile pas, un nom qui n'existe plus, un lien mort ou un export
 * absent de la référence le trompe sans un message. Ce banc confronte donc le
 * skill au code, à chaque passe :
 *
 *  1. chaque bloc `ts` compile, tel quel, sous les options strictes du paquet
 *     (un fragment illustratif se met en `js` ou en texte) ;
 *  2. chaque nom d'API cité entre accents graves existe dans la lib, dans les
 *     bibliothèques du langage ou dans les scripts du skill — sinon il est
 *     dans ALLOWED, avec sa raison ;
 *  3. chaque export public d'une entrée figure dans la page de son entrée ;
 *  4. aucun lien ni aucune ancre ne pointe dans le vide, et chaque page est
 *     atteinte depuis l'index ;
 *  5. le `SKILL.md` reste un index (moins de 500 lignes, poids borné) et sa
 *     description tient dans la limite des skills ;
 *  6. les règles des skills publiés (chemins du dépôt, commandes portables)
 *     et celles des scripts (en-têtes, citation dans `outils.md`).
 *
 * Chaque garde a son cas TÉMOIN : elle doit savoir échouer.
 */
const MEDIA = path.join(import.meta.dirname, "../src");
const SKILL = path.join(import.meta.dirname, "../skills/nodefony-media");

/** Les services Nodefony : dans la lib ici, à la racine du module d'accueil là-bas. */
const SERVICES =
  [path.join(MEDIA, "nodefony"), path.join(MEDIA, "../nodefony")].find((dir) =>
    existsSync(path.join(dir, "MediaLiveService.ts")),
  ) ?? "";
if (SERVICES === "") throw new Error("services introuvables");

/** Poids du `SKILL.md` à ne pas dépasser : au-delà, du détail y est revenu. */
const SKILL_BYTES = 45_000;
/** Limite d'une description de skill. */
const DESCRIPTION_CHARS = 1024;

/** Chaque entrée du paquet : sa source, puis la ou les pages qui la décrivent. */
const ENTRIES: Readonly<Record<string, readonly string[]>> = {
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
const sourceOf = (entry: string): string | undefined => {
  if (entry === ".") return path.join(SERVICES, "index.ts");
  const file = ENTRIES[entry]?.[0];
  if (file === undefined) return undefined;
  const full = path.join(MEDIA, file);
  return existsSync(full) ? full : undefined;
};
const pagesOf = (entry: string): readonly string[] =>
  entry === "." ? ["nodefony.md"] : (ENTRIES[entry]?.slice(1) ?? []);
const ENTRY_NAMES = [".", ...Object.keys(ENTRIES)].filter(
  (entry) => sourceOf(entry) !== undefined,
);
const publicName = (entry: string): string =>
  entry === "." ? "@nodefony/media" : `@nodefony/media/${entry}`;

const read = (file: string): string =>
  readFileSync(path.join(SKILL, file), "utf8");

/** Les pages du skill, hors copies de normes (`rfc`, `w3c`, `mpeg` : non modifiées). */
const PAGES: readonly string[] = [
  "SKILL.md",
  ...readdirSync(path.join(SKILL, "references"), {
    recursive: true,
    encoding: "utf8",
  })
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => f.endsWith(".md") && !/^(?:rfc|w3c|mpeg)\//u.test(f))
    .map((f) => `references/${f}`),
];

interface IBlock {
  readonly page: string;
  /** Ligne de l'ouverture du bloc, à partir de 1. */
  readonly line: number;
  readonly language: string;
  readonly code: string;
}
interface IParts {
  readonly blocks: readonly IBlock[];
  /** La page sans ses blocs de code (une ligne vide à leur place). */
  readonly prose: string;
}

const FENCE = "`".repeat(3);

/** Les blocs de code d'une page, et sa prose. */
function split(page: string, text: string): IParts {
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

const PARTS = new Map(PAGES.map((page) => [page, split(page, read(page))]));
const partsOf = (page: string): IParts => {
  const parts = PARTS.get(page);
  if (parts === undefined) throw new Error(`page inconnue : ${page}`);
  return parts;
};

/**
 * Les options du paquet de destination (voir `clientMediaIsomorphic.test.ts`),
 * moins `noUnusedLocals` : une recette déclare ce qu'elle montre.
 */
const OPTIONS: ts.CompilerOptions = {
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
const VIRTUAL = path.join(MEDIA, "__skill__");

/** Compile des blocs avec les entrées ; rend le programme et les erreurs DES BLOCS. */
function compile(blocks: readonly IBlock[]): {
  program: ts.Program;
  errors: string[];
} {
  const virtual = new Map(
    blocks.map((block, index) => [
      path.join(VIRTUAL, `block${index}.ts`),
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

const TS_BLOCKS = PAGES.flatMap((page) =>
  partsOf(page).blocks.filter((b) => b.language === "ts"),
);
const witness = (code: string): IBlock => ({
  page: "témoin",
  line: 0,
  language: "ts",
  code,
});

/** Les exports publics d'une entrée, par le vérificateur de types. */
function exportsOf(program: ts.Program, entry: string): string[] {
  const file = program.getSourceFile(sourceOf(entry) ?? "");
  if (file === undefined) throw new Error(`entrée non chargée : ${entry}`);
  const checker = program.getTypeChecker();
  const symbol = checker.getSymbolAtLocation(file);
  if (symbol === undefined) throw new Error(`entrée sans export : ${entry}`);
  return checker.getExportsOfModule(symbol).map((s) => s.getName());
}

const WORD = /[A-Za-z_$][\w$]*/gu;
const wordsOf = (text: string): Set<string> => new Set(text.match(WORD) ?? []);

/** Les exports d'une entrée que ses pages ne nomment pas. */
function missingExports(
  program: ts.Program,
  entry: string,
  pages: string,
): string[] {
  const words = wordsOf(pages);
  return exportsOf(program, entry).filter((name) => !words.has(name));
}

/**
 * Tout nom que la lib, le langage ou les scripts du skill connaissent : les
 * identifiants et les chaînes du CODE de la lib (pas ses commentaires : un nom
 * disparu y traîne parfois), les déclarations des bibliothèques du langage, et
 * le texte des scripts (leurs clés JSON sont citées dans `outils.md`).
 */
function knownNames(program: ts.Program): Set<string> {
  const known = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) known.add(node.text);
    else if (ts.isStringLiteralLike(node))
      for (const word of wordsOf(node.text)) known.add(word);
    ts.forEachChild(node, visit);
  };
  for (const file of program.getSourceFiles()) {
    const inLib =
      (file.fileName.startsWith(MEDIA) || file.fileName.startsWith(SERVICES)) &&
      !file.fileName.startsWith(VIRTUAL) &&
      !file.fileName.startsWith(SKILL);
    if (inLib) visit(file);
    else if (program.isSourceFileDefaultLibrary(file))
      for (const word of wordsOf(file.text)) known.add(word);
  }
  // Les suites et les outils de `tests/`, cités par leur nom, et les aides des bancs.
  for (const f of readdirSync(import.meta.dirname))
    for (const word of wordsOf(f)) known.add(word);
  for (const f of ["patience.ts", "machineWitness.ts"]) {
    const helper = path.join(import.meta.dirname, f);
    if (!existsSync(helper)) continue;
    for (const word of wordsOf(readFileSync(helper, "utf8"))) known.add(word);
  }
  const scripts = path.join(SKILL, "scripts");
  for (const f of readdirSync(scripts, { recursive: true, encoding: "utf8" }))
    if (/\.m?js$/u.test(f))
      for (const word of wordsOf(readFileSync(path.join(scripts, f), "utf8")))
        known.add(word);
  return known;
}

/**
 * Les noms que le skill cite à bon droit sans que la lib les porte. Chaque
 * groupe dit POURQUOI ; un nom de la lib n'a rien à faire ici.
 */
const ALLOWED: ReadonlySet<string> = new Set<string>([
  // Le framework Nodefony et sa configuration : hors de la lib, nommés pour brancher.
  "renderMediaStream",
  "renderBytes",
  "requestLogger",
  // Réglages de TypeScript : ceux qui font perdre les types sans erreur.
  "NodeNext",
  "skipLibCheck",
  // Cité pour dire qu'il N'EXISTE PAS (« ne cherche pas… »).
  "createConference",
  // hls.js : ses réglages, ses états et ses erreurs, quand on le pilote à la main.
  "INIT_PTS_FOUND",
  "WAITING_INIT_PTS",
  "loadFragment",
  "playlistLoadPolicy",
  "retryForHttpStatus",
  "levelLoadError",
  "audioTrackLoadError",
  "initPTS",
  "synchronizeToLiveEdge",
  "startFragPrefetch",
  "liveSyncDurationCount",
  "transferMedia",
  "workerPath",
  "fragLoadPolicy",
  "pLoader",
  // API du navigateur absentes des bibliothèques de TypeScript, ou noms d'usage des nœuds.
  "ManagedMediaSource",
  "getAutoplayPolicy",
  "AudioWorkletGlobalScope",
  "webkitEnterFullscreen",
  "restrictOwnAudio",
  "ScreenDetailed",
  "ScreenDetails",
  "showSaveFilePicker",
  "ChannelSplitter",
  "ChannelMerger",
  "mod",
  // Node, TypeScript, JSX, vitest : l'outillage autour de la lib.
  "spawn",
  "stdin",
  "FileHandle",
  "exactOptionalPropertyTypes",
  "IntrinsicElements",
  "isCustomElement",
  "stubGlobal",
  // Formats et pilotes : champs de normes, appels du noyau Linux (DVB), interne d'ffmpeg.
  "OpusHead",
  "BlockGroup",
  "DecoderSpecificInfo",
  "FE_SET_PROPERTY",
  "DMX_SET_PES_FILTER",
  "DMX_OUT_TS_TAP",
  "getParseFunction",
  // Chrome piloté : ses fils, ses commandes de débogage.
  "CrRendererMain",
  "CrGpuMain",
  "WebContent",
  "dispatchMouseEvent",
  "bypassCSP",
  "bringToFront",
  // Les outils de `tests/` : leurs variables d'environnement, une clé de leur sortie.
  "NF_CHROME",
  "NF_FOR",
  "arretee",
]);

/** L'entrée `runtime` : jugée là où elle existe (le module d'accueil), admise ailleurs. */
const RUNTIME_ONLY: ReadonlySet<string> = new Set<string>(
  sourceOf("runtime") === undefined
    ? [
        "compileWasm",
        "addProcessor",
        "createAudioKernel",
        "IAudioKernel",
        "IAudioKernelOptions",
        "AUDIO_KERNEL_ABI",
        "MediaRuntimeError",
        "MediaRuntimeErrorReason",
        "WasmSource",
      ]
    : [],
);

const KEYWORDS = new Set(
  "new await import if for while return typeof void function catch switch super constructor".split(
    " ",
  ),
);
/** Un mot seul n'est jugé que s'il a la forme d'un identifiant de code. */
const CODE_SHAPED =
  /^(?:[a-z]+[A-Z][\w$]*|[A-Z][a-z0-9]+[A-Z][\w$]*|I[A-Z][A-Za-z0-9]+|[A-Z][A-Z0-9]*_[A-Z0-9_]+)$/u;
/** Une citation qui n'est pas du code : fichier, chemin, option, adresse, paquet. */
const NOT_CODE =
  /\/|^--?[a-z]|^@|^\.|\.(?:md|mjs|mts|js|ts|json|mp4|m4s|m3u8|wav|txt|html|svelte|wasm|sh)\b|^[A-Z_]+=/u;

/** Les noms d'API que la prose d'une page cite entre accents graves. */
function citedNames(prose: string): string[] {
  const names = new Set<string>();
  for (const part of prose.split("`").filter((_, index) => index % 2 === 1)) {
    if (part.includes("\n") || NOT_CODE.test(part)) continue;
    if (CODE_SHAPED.test(part)) names.add(part);
    for (const [, name] of part.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\(/gu))
      if (name !== undefined && !KEYWORDS.has(name)) names.add(name);
    for (const [, name] of part.matchAll(/[\w$)\]]\??\.([A-Za-z_$][\w$]*)/gu))
      if (name !== undefined) names.add(name);
  }
  return [...names];
}

const unknownNames = (prose: string, known: ReadonlySet<string>): string[] =>
  citedNames(prose).filter(
    (name) => !known.has(name) && !ALLOWED.has(name) && !RUNTIME_ONLY.has(name),
  );

/** L'ancre d'un titre (règle de GitHub : minuscules, ponctuation retirée, espaces en tirets). */
const anchorOf = (title: string): string =>
  title
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/gu, "-");

const anchorsOf = (text: string): Set<string> =>
  new Set(
    [...text.matchAll(/^#{1,6}\s+(.+)$/gmu)].map(([, title]) =>
      anchorOf(title ?? ""),
    ),
  );

/** Les cibles des liens d'une page, hors adresses (`https:`…). */
const targetsOf = (prose: string): string[] =>
  [...prose.matchAll(/\]\(([^)\s]+)\)/gu)].flatMap(([, target]) =>
    target === undefined || /^[a-z]+:/u.test(target) ? [] : [target],
  );

/** Les liens d'une page qui ne mènent nulle part : fichier absent, ou ancre absente du fichier. */
function deadLinks(
  page: string,
  prose: string,
  exists: (file: string) => boolean,
  textOf: (file: string) => string,
): string[] {
  const dead: string[] = [];
  for (const target of targetsOf(prose)) {
    const [file = "", anchor] = target.split("#");
    const to =
      file === "" ? page : path.posix.join(path.posix.dirname(page), file);
    if (!exists(to)) dead.push(`${page} → ${target} (fichier)`);
    else if (
      anchor !== undefined &&
      !anchorsOf(textOf(to)).has(decodeURI(anchor))
    )
      dead.push(`${page} → ${target} (ancre)`);
  }
  return dead;
}

const onDisk = (file: string): boolean => existsSync(path.join(SKILL, file));

/** Les pages qu'une page cite par un lien. */
const linkedFrom = (page: string): string[] =>
  targetsOf(partsOf(page).prose).map((target) =>
    path.posix.join(path.posix.dirname(page), target.split("#")[0] ?? ""),
  );

interface IRule {
  readonly pattern: RegExp;
  readonly why: string;
}
/** Ce qu'un skill publié ne doit pas contenir (les règles des skills du framework, et les nôtres). */
const FORBIDDEN: readonly IRule[] = [
  { pattern: /src\/packages\/@nodefony/u, why: "chemin des sources du dépôt" },
  { pattern: /\.claude\/skills/u, why: "chemin d'installation d'un agent" },
  { pattern: /l'application d'origine/u, why: "dépôt de l'application témoin" },
  { pattern: /frontend\/src\//u, why: "chemin de l'application témoin" },
  {
    pattern: /node_modules\/nodefony\//u,
    why: "la lib vit dans @nodefony/media",
  },
  {
    pattern: /devkit\/skills\/nodefony-media/u,
    why: "le skill est livré par @nodefony/media",
  },
  {
    pattern: /\badr\/|[a-z]+-(?:contrat|kits|generique)\.md/u,
    why: "ADR cité par son nom de fichier",
  },
  {
    pattern: /NODEFONY_CHROME|[`\s](?:RAW|NO_HW|SEEKS|TWICE|KEEP_BENCH)=/u,
    why: "variable d'environnement sans préfixe NF_",
  },
];
/** Ce qu'une commande ne doit pas contenir pour passer aussi sous Windows. */
const NOT_PORTABLE: readonly IRule[] = [
  { pattern: /\|\s*grep\b/u, why: "grep n'existe pas dans cmd.exe" },
  { pattern: /\$\([^)]+\)/u, why: "substitution de commande" },
  { pattern: /\\\n/u, why: "continuation de ligne" },
  { pattern: /&&|\|\|/u, why: "enchaînement de commandes" },
];
const SHELL = new Set(["", "bash", "sh", "shell", "console", "zsh"]);

/** Les règles qu'une page enfreint. */
function ruleBreaks(page: string, text: string): string[] {
  return [
    ...FORBIDDEN.filter(({ pattern }) => pattern.test(text)).map(
      ({ why }) => `${page} : ${why}`,
    ),
    ...split(page, text)
      .blocks.filter((b) => SHELL.has(b.language))
      .flatMap((b) =>
        NOT_PORTABLE.filter(({ pattern }) => pattern.test(b.code)).map(
          ({ why }) => `${page}:${b.line} : ${why}`,
        ),
      ),
  ];
}

describe("le skill nodefony-media, confronté au code", () => {
  let program: ts.Program;
  let errors: string[];
  let known: Set<string>;
  beforeAll(() => {
    ({ program, errors } = compile(TS_BLOCKS));
    known = knownNames(program);
  }, LIFE_MS);

  it("chaque bloc ts compile sous les options strictes du paquet", () => {
    expect(TS_BLOCKS.length).toBeGreaterThan(30);
    expect(errors).toEqual([]);
  });

  it(
    "témoin : un type faux, un accès indexé non garanti, une variable libre, un import inconnu sont vus",
    LIFE,
    () => {
      const found = compile([
        witness('const level: number = "fort";'),
        witness("const first: number = [1, 2][0];"),
        witness("drawMeter(1);"),
        witness('import { nothingHere } from "@nodefony/media/web";'),
        witness(
          'import { dbToGain } from "@nodefony/media/model";\ndbToGain(-6);',
        ),
      ]).errors;
      expect(found.map((e) => e.split(" ")[0])).toEqual([
        "témoin:1",
        "témoin:1",
        "témoin:1",
        "témoin:1",
      ]);
    },
  );

  it("chaque nom d'API cité existe dans la lib, le langage ou les scripts", () => {
    const unknown = PAGES.flatMap((page) =>
      unknownNames(partsOf(page).prose, known).map(
        (name) => `${page} : ${name}`,
      ),
    );
    expect(unknown).toEqual([]);
  });

  it("témoin : un membre disparu, une fonction inconnue, un type inventé sont vus", () => {
    const prose = [
      "Appeler `desk.addStrip(id)`, puis `createTelepathy()` et `INotAThing` ;",
      "mais `createConsole(graph)`, `desk.addChannel(id)`, `scripts/probe.mjs`",
      "et `--strict` passent.",
    ].join("\n");
    expect(unknownNames(prose, known)).toEqual([
      "addStrip",
      "createTelepathy",
      "INotAThing",
    ]);
  });

  it("ALLOWED ne couvre aucun nom que la lib porte déjà", () => {
    expect([...ALLOWED].filter((name) => known.has(name))).toEqual([]);
  });

  it("chaque export public d'une entrée figure dans la page de son entrée", () => {
    const missing = ENTRY_NAMES.flatMap((entry) => {
      const pages = pagesOf(entry);
      const text = pages.map((page) => read(`references/api/${page}`));
      return missingExports(program, entry, text.join("\n")).map(
        (name) =>
          `${publicName(entry)} : ${name} absent de ${pages.join(", ")}`,
      );
    });
    expect(missing).toEqual([]);
  });

  it("témoin : un export que la page ne nomme pas est vu", () => {
    const entry = "web/spatial/ku100";
    expect(missingExports(program, "testing", "rien ici")).not.toEqual([]);
    expect(missingExports(program, entry, "le décodeur `KU100`.")).toEqual([]);
    expect(missingExports(program, entry, "KU1000")).toEqual(["KU100"]);
  });

  it("le SKILL.md et l'index de l'API citent chaque entrée du paquet", () => {
    const skill = read("SKILL.md");
    const index = read("references/api.md");
    const short = (entry: string): string =>
      `…/${entry.split("/").slice(-2).join("/")}`;
    const cites = (text: string, entry: string): boolean =>
      [`…/${entry}`, short(entry), `@nodefony/media/${entry}`].some((name) =>
        text.includes(`${name}\``),
      );
    const entries = ENTRY_NAMES.filter((entry) => entry !== ".");
    expect(entries.filter((entry) => !cites(skill, entry))).toEqual([]);
    expect(entries.filter((entry) => !cites(index, entry))).toEqual([]);
  });
});

describe("le skill nodefony-media, sa forme", () => {
  it("aucun lien, aucune ancre ne pointe dans le vide", () => {
    const dead = PAGES.flatMap((page) =>
      deadLinks(page, partsOf(page).prose, onDisk, read),
    );
    expect(dead).toEqual([]);
  });

  it("témoin : un fichier absent et une ancre absente sont vus", () => {
    const prose =
      "[a](references/api.md) [b](references/nope.md) [c](#la-forme) [d](#ailleurs) [e](https://example.test/x)";
    const exists = (f: string): boolean =>
      f === "SKILL.md" || f === "references/api.md";
    expect(
      deadLinks("SKILL.md", prose, exists, () => "# Titre\n\n## La forme\n"),
    ).toEqual([
      "SKILL.md → references/nope.md (fichier)",
      "SKILL.md → #ailleurs (ancre)",
    ]);
    expect(anchorOf("1. Le geste et le vumètre")).toBe(
      "1-le-geste-et-le-vumètre",
    );
  });

  it("chaque page est atteinte depuis le SKILL.md ou l'index de l'API", () => {
    const reached = new Set([
      "SKILL.md",
      ...linkedFrom("SKILL.md"),
      ...linkedFrom("references/api.md"),
    ]);
    expect(PAGES.filter((page) => !reached.has(page))).toEqual([]);
  });

  it("le SKILL.md reste un index, et sa description tient dans la limite", () => {
    const skill = read("SKILL.md");
    const front = /^---\n([\s\S]*?)\n---\n/u.exec(skill)?.[1] ?? "";
    const description = (/description: >\n([\s\S]*)$/u.exec(front)?.[1] ?? "")
      .split("\n")
      .map((line) => line.trim())
      .join(" ");
    expect(/^name: (.+)$/mu.exec(front)?.[1]).toBe("nodefony-media");
    expect(/^ {2}version: (\d+\.\d+\.\d+)$/mu.exec(front)?.[1]).toBeDefined();
    expect(description.length).toBeGreaterThan(200);
    expect(description.length).toBeLessThanOrEqual(DESCRIPTION_CHARS);
    // Le MOMENT d'abord : sans lui, le skill se charge après l'erreur.
    expect(description).toMatch(/À charger AVANT/u);
    expect(skill.split("\n").length).toBeLessThan(500);
    expect(Buffer.byteLength(skill)).toBeLessThanOrEqual(SKILL_BYTES);
  });

  it("aucune page ne parle du dépôt, d'une machine, ni par une commande non portable", () => {
    expect(PAGES.flatMap((page) => ruleBreaks(page, read(page)))).toEqual([]);
  });

  it("témoin : un chemin du dépôt et une commande enchaînée sont vus", () => {
    const text = [
      "Voir src/packages/@nodefony/media.",
      "",
      `${FENCE}bash`,
      "npm run build && npm test",
      FENCE,
    ].join("\n");
    expect(ruleBreaks("page.md", text)).toEqual([
      "page.md : chemin des sources du dépôt",
      "page.md:3 : enchaînement de commandes",
    ]);
  });

  it("chaque script a son en-tête et sa place dans outils.md", () => {
    const tools = read("references/outils.md");
    const scripts = readdirSync(path.join(SKILL, "scripts")).filter((f) =>
      /\.m?js$/u.test(f),
    );
    expect(scripts.length).toBeGreaterThan(5);
    const faults: string[] = [];
    for (const f of scripts) {
      const text = readFileSync(path.join(SKILL, "scripts", f), "utf8");
      const head = text.split("*/")[0] ?? "";
      for (const tag of ["@usage", "@output", "@requires"])
        if (!head.includes(tag)) faults.push(`${f} : ${tag} absent`);
      if (!tools.includes(`\`${f}\``))
        faults.push(`${f} : absent de outils.md`);
    }
    expect(faults).toEqual([]);
  });
});
