import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { CaptureError, readError, sendError } from "../src/web/capture/encoder";
import { workletScope } from "../src/web/engine/worklets/scope";
import { FormatError } from "../src/format/core/index";
import { LIFE } from "./patience";

/**
 * Les types publics de la lib, vus d'un appelant : un bon appel compile, un
 * mauvais est REFUSÉ, avec le code d'erreur attendu — un `@ts-expect-error`
 * passerait pour n'importe quelle erreur, une faute de frappe comprise.
 *
 * Puis quatre gardes sur les points d'entrée, chacune avec son témoin : aucun
 * export sans documentation, aucun type cité par une signature publique qu'on
 * ne puisse importer, aucun `any`, aucune conversion (`as`) qui resserre un type.
 */
const MEDIA = path.join(import.meta.dirname, "../src");
/** Compiler toute la lib est lent sur une machine chargée : borne de vie seulement. */
const COMPILE = LIFE;

/** Les options du module d'accueil (`tsconfig.client.json`, plus strictes que l'application). */
const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
  types: [],
  strict: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  noImplicitOverride: true,
  isolatedModules: true,
  experimentalDecorators: true,
  noEmit: true,
  skipLibCheck: true,
};
/** La moitié serveur du module : Node en plus, et le framework. */
const SERVICE_OPTIONS: ts.CompilerOptions = {
  ...OPTIONS,
  target: ts.ScriptTarget.ES2024,
  lib: ["lib.esnext.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
  types: ["node"],
  customConditions: ["nodefony-source"],
};

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === "object" && v !== null;

/** Les points d'entrée : `imports` de l'application, `exports` du module ramenés à leur source. */
function entryFiles(): string[] {
  const file = ["../../../package.json", "../package.json"]
    .map((p) => path.join(import.meta.dirname, p))
    .find((p) => existsSync(p));
  if (file === undefined) throw new Error("package.json introuvable");
  const pkg: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isRecord(pkg)) throw new Error("package.json illisible");
  const { imports, exports } = pkg;
  const out: string[] = [];
  for (const [name, to] of Object.entries(isRecord(imports) ? imports : {}))
    if (name.startsWith("#media") && typeof to === "string") out.push(to);
  for (const to of Object.values(isRecord(exports) ? exports : {}))
    if (
      isRecord(to) &&
      typeof to.default === "string" &&
      to.default.startsWith("./dist/client/")
    )
      out.push(
        to.default.replace("./dist/client/", "./src/").replace(/\.js$/u, ".ts"),
      );
  return out.map((to) => path.join(path.dirname(file), to));
}

/** Les services Nodefony : dans la lib ici, à côté de `src/` dans le module. */
const SERVICES = ["nodefony", "../nodefony"]
  .map((d) => path.join(MEDIA, d, "index.ts"))
  .find((f) => existsSync(f));
if (SERVICES === undefined) throw new Error("services introuvables");
/** Ce que les services citent : `@nodefony/media/server`. */
const SERVER = path.join(MEDIA, "server", "index.ts");
const ENTRIES = entryFiles().filter((f) => f !== SERVICES);

/** Un programme sur ces fichiers, et des fichiers virtuels posés dans la lib. */
function programOf(
  files: readonly string[],
  virtual: ReadonlyMap<string, string> = new Map(),
  options: ts.CompilerOptions = OPTIONS,
): ts.Program {
  const base = ts.createCompilerHost(options, true);
  // TypeScript nomme ses fichiers en `/`, Windows compris.
  const own = new Map(
    [...virtual].map(([f, text]) => [f.split(path.sep).join("/"), text]),
  );
  return ts.createProgram([...files, ...own.keys()], options, {
    ...base,
    fileExists: (f) => own.has(f) || base.fileExists(f),
    readFile: (f) => own.get(f) ?? base.readFile(f),
    getSourceFile: (f, v) => {
      const text = own.get(f);
      return text === undefined
        ? base.getSourceFile(f, v)
        : ts.createSourceFile(f, text, v, true);
    },
  });
}

const probeFile = (name: string): string =>
  path.join(MEDIA, `__probe_${name}__.ts`);

// ─────────────────────────────── Les appels ───────────────────────────────

/** Ce que les sondes emploient, sans rien exécuter. */
const PRELUDE = `
import { fireMedia, listenMedia } from "./index";
import type { IMediaBus, ITrackDescriptor } from "./index";
import type { IAudioGraph, IConsole, IDeviceInfo, ISource } from "./web/index";
import { blip, calibrationNoise, colorBars, lineup } from "./generate/index";
import { httpTarget } from "./record/index";
import type { IRecordingTarget } from "./record/index";
import { fileByteSource } from "./server/index";
import type { IFileHandle, ITsVodSource } from "./server/index";
import { createPlayer } from "./web/player/index";
import type { IPlayer, PlayerError } from "./web/player/index";
import type { INodefonyPlayerElement } from "./web/player/element/index";
import { createSources, fileDriver, micDriver } from "./web/sources/index";
import type { DriverAsk, SourceError, SourceState, SourcesHost } from "./web/sources/index";
import type { IScreenInfo, IScreens, ScreenError } from "./web/screens/index";
import type { IAudioTrack, IRecordedSegment } from "./format/core/index";
import type { IMp4Capture } from "./web/capture/index";
declare const bus: IMediaBus;
declare const graph: IAudioGraph;
declare const desk: IConsole;
declare const source: ISource;
declare const stream: MediaStream;
declare const track: MediaStreamTrack;
declare const video: HTMLVideoElement;
declare const player: IPlayer;
declare const element: INodefonyPlayerElement;
declare const host: SourcesHost;
declare const screens: IScreens;
declare const capture: IMp4Capture;
declare const decoder: AudioDecoder;
declare const handle: IFileHandle;
declare const segment: IRecordedSegment;
declare const bufferOfVideo: SourceBuffer;
declare const audio: IAudioTrack;
declare const maybe: IScreenInfo | undefined;
declare const name: string | undefined;
declare const buffer: AudioBuffer;
declare const descriptor: ITrackDescriptor;
declare const device: IDeviceInfo;
declare const phase: SourceState;
declare const playerError: PlayerError;
declare const sourceError: SourceError;
declare const screenError: ScreenError;
export {};
`;

/** Ce qui doit compiler : une ligne, un appel courant. */
const GOOD: Readonly<Record<string, string>> = {
  "une source, une origine":
    'graph.attachSource("mic", { kind: "voice", stream });\ngraph.attachSource("tv", { kind: "broadcast", element: video, transport: "mse" });',
  "une option prise d'une valeur peut-être absente":
    'graph.attachSource("mic", { kind: "voice", track, label: name });\nscreens.output({ id: "antenne", image: null, screen: maybe, label: name });',
  "le nom d'un événement donne sa charge":
    'listenMedia(bus, "onLoudness", (reading, blocks) => blocks + 1);\nfireMedia(bus, "onNormalization", -3);\nplayer.on("firstframe", (e) => e);\nelement.addEventListener("statechange", (e) => e.detail.phase);\ncapture.on("state", (s) => s);',
  "un tampon généré va droit au navigateur":
    'for (const c of lineup({ sampleRate: 48000 }).channels) buffer.copyToChannel(c, 0);\nconst bars = colorBars({ width: 1920, height: 1080 });\nnew VideoFrame(bars.data, { format: "I420", codedWidth: 1920, codedHeight: 1080, timestamp: 0 });',
  "la configuration d'une piste va droit au décodeur":
    "decoder.configure(audio.config);",
  "le format d'une image générée se vérifie, puis passe":
    'const image = colorBars({ width: 1920, height: 1080 });\nif (image.format === "I420") new VideoFrame(image.data, { format: image.format, layout: [...image.layout], codedWidth: image.width, codedHeight: image.height, timestamp: 0 });',
  "chaque tampon rendu se copie dans un AudioBuffer":
    "buffer.copyToChannel(blip({ sampleRate: 48000 }), 0);\nfor (const c of calibrationNoise({ sampleRate: 48000 }).channels) buffer.copyToChannel(c, 0);",
  "un segment déposé part tel quel":
    'const target: IRecordingTarget = { put: async (key, bytes) => void (await fetch(key, { method: "PUT", body: bytes })) };\nvoid target;\nbufferOfVideo.appendBuffer(segment.bytes);',
  "un fichier ouvert fait une VOD":
    'const vod: ITsVodSource = { bytes: await fileByteSource(handle), keyframes: [], packet: 188 };\nvoid vod;\nvoid httpTarget("/prises").put("a", segment.bytes, "video/mp4");',
  "l'élément est typé par son nom":
    'const el = document.createElement("nodefony-player");\nel.seekToLive();',
  "les pilotes typent les étagères":
    "const sources = createSources(host, { mic: micDriver(), file: fileDriver() });\nconst ask: DriverAsk<ReturnType<typeof micDriver>> = {};\nvoid sources.types.mic.open(ask);",
  "une sortie, un format permis":
    'desk.addOutput("casque", { source: "master", destination: { kind: "stream" }, format: "binaural" });\ndesk.addOutput("salle", { source: "master", destination: { kind: "context" }, label: name });',
  "une phase dit ce qu'elle porte":
    'if (phase.phase === "lost") phase.loss satisfies string;',
};

/** Ce qui doit être refusé, et par quelle erreur de TypeScript. */
const BAD: Readonly<Record<string, readonly [code: number, text: string]>> = {
  "une source sans `kind`": [2345, 'graph.attachSource("mic", { stream });'],
  "deux origines à la fois": [
    2345,
    'graph.attachSource("mic", { kind: "voice", stream, track });',
  ],
  "un `kind` inconnu": [
    2322,
    'graph.attachSource("mic", { kind: "speech", stream });',
  ],
  "deux entrées de remplacement": [
    2345,
    'graph.replaceInput("mic", { stream, track });',
  ],
  "une sortie de source à six canaux": [2322, 'source.layout.output = "5.1";'],
  "un événement inconnu": [
    2345,
    'listenMedia(bus, "onLoudnes", () => undefined);',
  ],
  "une charge d'un autre événement": [
    2345,
    'fireMedia(bus, "onNormalization", "-3 dB");',
  ],
  "un champ absent de la charge": [
    2339,
    'element.addEventListener("statechange", (e) => e.detail.fase);',
  ],
  "un code d'erreur inconnu (lecteur)": [
    2367,
    'export const x = playerError.reason === "netwrok";',
  ],
  "un code d'erreur inconnu (source)": [
    2367,
    'export const x = sourceError.reason === "refused";',
  ],
  "un code d'erreur inconnu (écran)": [
    2367,
    'export const x = screenError.reason === "refused";',
  ],
  "un type d'appareil inconnu": [
    2367,
    'export const x = device.kind === "audioInput";',
  ],
  "une perte lue hors de sa phase": [2339, "export const x = phase.loss;"],
  "le binaural d'un sous-groupe": [
    2769,
    'desk.addOutput("casque", { source: "groupe", destination: { kind: "stream" }, format: "binaural" });',
  ],
  "une demande d'un autre pilote": [
    2353,
    'const sources = createSources(host, { mic: micDriver() });\nvoid sources.types.mic.open({ url: "a.mp4" });',
  ],
  "une étagère qui n'existe pas": [
    2339,
    "const sources = createSources(host, { mic: micDriver() });\nexport const x = sources.types.tv;",
  ],
  "une vue sur une mémoire partagée": [
    2345,
    'void httpTarget("/prises").put("a", new Uint8Array(new SharedArrayBuffer(4)), "video/mp4");',
  ],
  "un format à dix bits donné sans vérifier": [
    2769,
    "const image = colorBars({ width: 1920, height: 1080 });\nnew VideoFrame(image.data, { format: image.format, codedWidth: 1920, codedHeight: 1080, timestamp: 0 });",
  ],
  "un lecteur sans source": [2345, "createPlayer(video, {});"],
  "écrire ce que la lib rend": [2540, 'descriptor.lang = "fra";'],
};

describe("lib média — les types publics, vus d'un appelant", COMPILE, () => {
  const probes = new Map<string, { title: string; text: string }>();
  [
    ...Object.entries(GOOD),
    ...Object.entries(BAD).map(([t, [, s]]) => [t, s] as const),
  ].forEach(([title, text], i) => {
    probes.set(probeFile(String(i)), { title, text });
  });
  let codes: ReadonlyMap<string, readonly string[]> | null = null;
  /** Les erreurs de chaque sonde, d'UNE compilation. */
  const errorsOf = (title: string): readonly string[] => {
    if (codes === null) {
      const program = programOf(
        [],
        new Map([...probes].map(([f, p]) => [f, PRELUDE + p.text])),
      );
      codes = new Map(
        [...probes].map(([f, p]) => {
          const sf = program.getSourceFile(f);
          return [
            p.title,
            [
              ...program.getSyntacticDiagnostics(sf),
              ...program.getSemanticDiagnostics(sf),
            ].map(
              (d) =>
                `${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`,
            ),
          ];
        }),
      );
    }
    return codes.get(title) ?? ["sonde absente"];
  };

  for (const title of Object.keys(GOOD))
    it(`accepté : ${title}`, () => {
      expect(errorsOf(title)).toEqual([]);
    });
  for (const [title, [code]] of Object.entries(BAD))
    it(`refusé (TS${String(code)}) : ${title}`, () => {
      const found = errorsOf(title);
      expect(
        found.map((e) => Number.parseInt(e, 10)),
        found.join("\n"),
      ).toEqual([code]);
    });
});

// ─────────────────────────────── Les gardes ───────────────────────────────

/** Ce que les gardes reprochent aux points d'entrée d'un programme. */
interface IFaults {
  /** Exports publics vus : une garde sur une liste vide ne prouve rien. */
  readonly seen: number;
  /** Exports sans documentation. */
  readonly bare: readonly string[];
  /** Types cités par une signature publique, exportés par aucune entrée. */
  readonly forgotten: readonly string[];
  /** `any`, écrit ou inféré, dans une signature publique. */
  readonly loose: readonly string[];
}

const isInternal = (d: ts.Node): boolean =>
  ts
    .getJSDocTags(ts.isVariableDeclaration(d) ? d.parent.parent : d)
    .some((t) => t.tagName.text === "internal");

/** Un membre que l'appelant ne voit pas. */
const isHidden = (n: ts.Node): boolean =>
  ts.isClassElement(n) &&
  ((n.name !== undefined && ts.isPrivateIdentifier(n.name)) ||
    (ts.getCombinedModifierFlags(n) &
      (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) !==
      0);

/** `also` : une autre entrée publique, que les signatures peuvent citer ; elle n'est pas jugée. */
function faultsOf(
  program: ts.Program,
  entries: readonly string[],
  also: readonly string[] = [],
): IFaults {
  const checker = program.getTypeChecker();
  const real = (s: ts.Symbol): ts.Symbol =>
    (s.flags & ts.SymbolFlags.Alias) === 0 ? s : checker.getAliasedSymbol(s);
  const own = new Set(
    program
      .getSourceFiles()
      .filter(
        (f) =>
          !program.isSourceFileFromExternalLibrary(f) &&
          !program.isSourceFileDefaultLibrary(f) &&
          !f.isDeclarationFile,
      ),
  );
  const ours = (d: ts.Declaration | undefined): d is ts.Declaration =>
    d !== undefined && own.has(d.getSourceFile());
  const exportsOf = (file: string): ts.Symbol[] => {
    const source = program.getSourceFile(file);
    const module = source && checker.getSymbolAtLocation(source);
    if (module === undefined) throw new Error(`entrée illisible : ${file}`);
    return checker.getExportsOfModule(module).map(real);
  };
  const judged = new Set(entries.flatMap(exportsOf));
  const exported = new Set([...judged, ...also.flatMap(exportsOf)]);
  const bare: string[] = [];
  const forgotten = new Set<string>();
  const loose = new Set<string>();

  /** Parcourt une signature, sans entrer dans un corps ni dans une valeur. */
  const visit = (node: ts.Node, of: string): void => {
    if (ts.isBlock(node) || isHidden(node)) return;
    if (node.kind === ts.SyntaxKind.AnyKeyword) loose.add(of);
    if (ts.isTypeReferenceNode(node)) {
      const symbol = checker.getSymbolAtLocation(node.typeName);
      const target = symbol && real(symbol);
      if (
        target !== undefined &&
        (target.flags & ts.SymbolFlags.TypeParameter) === 0 &&
        ours(target.declarations?.[0]) &&
        !exported.has(target)
      )
        forgotten.add(`${target.name} (${of})`);
    }
    if (
      (ts.isPropertySignature(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isParameter(node)) &&
      (checker.getTypeAtLocation(node).flags & ts.TypeFlags.Any) !== 0
    )
      loose.add(`${of}.${node.name.getText()}`);
    if (
      ts.isFunctionLike(node) &&
      !ts.isConstructorDeclaration(node) &&
      !ts.isSetAccessor(node) &&
      !ts.isConstructSignatureDeclaration(node)
    ) {
      const signature = checker.getSignatureFromDeclaration(node);
      if (
        signature &&
        (checker.getReturnTypeOfSignature(signature).flags &
          ts.TypeFlags.Any) !==
          0
      )
        loose.add(of);
    }
    ts.forEachChild(node, (child) => {
      const valued =
        ts.isVariableDeclaration(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isParameter(node);
      // Une fonction fléchée est une valeur, mais ses paramètres sont publics.
      if (valued && child === node.initializer && !ts.isArrowFunction(child))
        return;
      if (ts.isArrowFunction(node) && child === node.body) return;
      visit(child, of);
    });
  };

  let seen = 0;
  for (const symbol of judged) {
    const declarations = (symbol.declarations ?? []).filter(ours);
    if (declarations.length === 0 || declarations.some(isInternal)) continue;
    seen++;
    if (symbol.getDocumentationComment(checker).length === 0)
      bare.push(symbol.name);
    const overloaded = declarations.some(
      (d) => ts.isFunctionDeclaration(d) && d.body === undefined,
    );
    for (const d of declarations) {
      // La signature d'implémentation d'une surcharge n'est pas visible.
      if (overloaded && ts.isFunctionDeclaration(d) && d.body !== undefined)
        continue;
      visit(d, symbol.name);
    }
  }
  return {
    seen,
    bare,
    forgotten: [...forgotten].toSorted(),
    loose: [...loose].toSorted(),
  };
}

/**
 * Les conversions (`as`) qui RESSERRENT : le type d'arrivée n'accepte pas
 * celui de départ, et rien ne le vérifie à l'exécution. `as const` et une
 * conversion qui élargit passent. La règle `no-unsafe-type-assertion` du module
 * dit la même chose ; ici, elle vaut aussi dans l'application.
 */
function narrowings(program: ts.Program, under: string): string[] {
  const checker = program.getTypeChecker();
  const out: string[] = [];
  for (const file of program.getSourceFiles()) {
    if (
      !path.resolve(file.fileName).startsWith(under) ||
      file.isDeclarationFile
    )
      continue;
    const visit = (n: ts.Node): void => {
      if (
        (ts.isAsExpression(n) || ts.isTypeAssertionExpression(n)) &&
        !ts.isConstTypeReference(n.type)
      ) {
        const from = checker.getTypeAtLocation(n.expression);
        const to = checker.getTypeFromTypeNode(n.type);
        const blind = (from.flags & ts.TypeFlags.Any) !== 0;
        if (blind || !checker.isTypeAssignableTo(from, to))
          out.push(
            `${path.relative(MEDIA, file.fileName)}:${String(file.getLineAndCharacterOfPosition(n.getStart(file)).line + 1)}`,
          );
      }
      ts.forEachChild(n, visit);
    };
    visit(file);
  }
  return out;
}

describe("lib média — les gardes des types publics", COMPILE, () => {
  const program = (() => {
    let made: ts.Program | null = null;
    return (): ts.Program => (made ??= programOf(ENTRIES));
  })();
  const services = (() => {
    let made: ts.Program | null = null;
    return (): ts.Program =>
      (made ??= programOf([SERVICES, SERVER], new Map(), SERVICE_OPTIONS));
  })();

  it("navigateur et formats : tout est documenté, exporté, sans `any`", () => {
    expect(ENTRIES.length).toBeGreaterThan(20);
    const { seen, ...faults } = faultsOf(program(), ENTRIES);
    expect(seen).toBeGreaterThan(900);
    expect(faults).toEqual({ bare: [], forgotten: [], loose: [] });
  });

  it("services : tout est documenté, exporté, sans `any`", () => {
    const { seen, ...faults } = faultsOf(services(), [SERVICES], [SERVER]);
    expect(seen).toBeGreaterThan(10);
    expect(faults).toEqual({ bare: [], forgotten: [], loose: [] });
  });

  it("aucune conversion ne resserre un type", () => {
    expect(narrowings(program(), MEDIA)).toEqual([]);
    expect(narrowings(services(), path.dirname(SERVICES))).toEqual([]);
  });

  it("les gardes mordent : chacune voit sa faute", () => {
    const probe = probeFile("guards");
    const bad = programOf(
      [],
      new Map([
        [
          probe,
          [
            "interface IHidden { readonly a: number }",
            "export const bare = (a: number): number => a;",
            "/** Rend un type qu'on ne peut pas nommer. */",
            "export const lost = (): IHidden => ({ a: 1 });",
            "/** Laisse passer n'importe quoi. */",
            "export const open = (v: any): number => Number(v);",
            "/** @internal */",
            "export const inner = (): IHidden => ({ a: 1 });",
            "const seen: unknown = 1;",
            "/** Resserre sans vérifier. */",
            "export const forced = seen as number;",
            "/** Élargit : permis. */",
            'export const widened = "a" as string;',
          ].join("\n"),
        ],
      ]),
    );
    expect(faultsOf(bad, [probe])).toEqual({
      seen: 5,
      bare: ["bare"],
      forgotten: ["IHidden (lost)"],
      loose: ["open", "open.v"],
    });
    expect(narrowings(bad, MEDIA)).toEqual([
      `${path.relative(MEDIA, probe)}:11`,
    ]);
  });
});

// ──────────────── Ce qu'une conversion laissait passer ────────────────

describe("lib média — une donnée invalide est refusée, plus convertie", () => {
  it("un processeur chargé hors d'un AudioWorklet le dit", () => {
    expect(() => workletScope()).toThrow(TypeError);
    // Une globale manquante suffit.
    expect(() =>
      workletScope({ currentFrame: 0, currentTime: 0, sampleRate: 48_000 }),
    ).toThrow("AudioWorklet");
    const scope = {
      currentFrame: 0,
      currentTime: 0,
      sampleRate: 48_000,
      AudioWorkletProcessor: class {},
      registerProcessor: () => undefined,
    };
    expect(workletScope(scope)).toBe(scope);
  });

  it("une erreur passe d'un fil à l'autre avec son code", () => {
    const capture = readError(sendError(new CaptureError("encoder")));
    expect(capture).toBeInstanceOf(CaptureError);
    expect(capture).toMatchObject({ reason: "encoder" });
    const sent = new FormatError("truncated", "mp4", 42);
    const format = readError(sendError(sent));
    expect(format).toBeInstanceOf(FormatError);
    expect(format).toMatchObject({
      reason: "truncated",
      format: "mp4",
      offset: 42,
    });
    // Tout le reste garde son nom et son message ; un non-Error aussi se dit.
    expect(readError(sendError(new RangeError("trop long")))).toMatchObject({
      name: "RangeError",
      message: "trop long",
    });
    expect(readError(sendError("brut")).message).toBe("brut");
  });
});
