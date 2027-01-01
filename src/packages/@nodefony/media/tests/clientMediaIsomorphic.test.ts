import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { LIFE } from "./patience";

/**
 * Chaque cas compile tout ou partie de la lib par l'API de TypeScript : du
 * calcul, d'une à huit secondes au calme, plus de 60 s sur une machine
 * saturée (mesuré le 22/12, trois suites en parallèle). Un délai ferait
 * échouer une passe LENTE, pas une passe fausse : il n'est ici qu'une borne
 * de vie (`patience.ts`).
 */
const COMPILE = LIFE;

/**
 * Ce que ce test prouve : la partie ISOMORPHE de la lib média (`media`,
 * `media/format`) se compile avec la seule bibliothèque standard d'ECMAScript —
 * ni DOM, ni types Node. Un `MediaStream`, un `document`, un `Buffer` ou un
 * `setTimeout` glissé dans `model/` ou `format/` compile pourtant dans
 * l'application, dont le `tsconfig` charge `DOM` ET `node` : rien d'autre ne
 * le verrait, et l'import casserait chez celui qui n'a pas ces globales
 * (un serveur sans DOM, un worker, un navigateur sans Node).
 *
 * Huit gardes, chacune avec son cas TÉMOIN (elle doit savoir échouer) :
 *  1. les sources compilent avec ECMAScript seul ;
 *  2. le programme n'a CHARGÉ que ces sources et les `lib.es*.d.ts` — une
 *     directive `/// <reference lib="dom" />` rechargerait le DOM en silence ;
 *  3. chaque partie n'importe que ce que son entrée a le droit de tirer ;
 *  4. les `.d.ts` ÉMIS se compilent chez un consommateur sans DOM ni Node ;
 *  5. les entrées navigateur (`web`, `web/video`, `web/spatial`,
 *     `web/spatial/ui`, `web/player`, `web/player/element`) se CHARGENT sans
 *     DOM : elles n'y touchent qu'à l'appel ;
 *  6. toute la lib compile sous les options du paquet de destination, plus
 *     strictes que celles d'une application ;
 *  7. rien de `@internal` ne reste cité dans les `.d.ts` publiés ;
 *  8. un seul `new AudioContext`, et les constantes écrites deux fois restent égales.
 */
const MEDIA = path.join(import.meta.dirname, "../src");
const ISOMORPHIC = [
  "model",
  "format",
  path.join("web", "testing"),
  "switcher",
  "generate",
];

/** Les services Nodefony : dans la lib ici, à la racine du module d'accueil (à côté de `src/`) là-bas. */
const SERVICES = [
  path.join(MEDIA, "nodefony"),
  path.join(MEDIA, "../nodefony"),
].find((dir) => existsSync(path.join(dir, "MediaLiveService.ts")));
if (SERVICES === undefined) throw new Error("services introuvables");

/** Les fichiers `.ts` d'un dossier de la lib, sous-dossiers compris. */
const filesOf = (dir: string): string[] => {
  const root = dir === "nodefony" ? SERVICES : path.join(MEDIA, dir);
  return (
    readdirSync(root, { recursive: true, encoding: "utf8" })
      // `nodefony/config/` : la configuration du module d'accueil, pas la nôtre.
      .filter(
        (f) =>
          f.endsWith(".ts") &&
          !(dir === "nodefony" && f.startsWith(`config${path.sep}`)),
      )
      .map((f) => path.join(root, f))
  );
};

/** Les mêmes deux entrées, sous leur nom public : ce que les services importent une fois dans le module. */
const PUBLIC_NAMES: Readonly<Record<string, readonly string[]>> = {
  "@nodefony/media/server": [
    "nodefony/IMediaLive.ts",
    "nodefony/IMediaRecordings.ts",
    "nodefony/MediaLiveService.ts",
    "nodefony/MediaRecordingsService.ts",
    "nodefony/refusal.ts",
  ],
  "@nodefony/media/format": ["nodefony/MediaLiveService.ts"],
};

/** Un chemin en `/` : c'est ainsi que TypeScript nomme ses fichiers, Windows compris. */
const slash = (file: string): string => file.split(path.sep).join("/");

/** Chemin d'affichage : relatif à la lib, en `/` quel que soit le système. */
const show = (file: string): string => {
  const full = path.resolve(file);
  return slash(
    path.relative(
      full.startsWith(SERVICES) ? path.dirname(SERVICES) : MEDIA,
      full,
    ),
  );
};

/** Les sources isomorphes : `index.ts` de la lib, `model/`, `format/`, `web/testing/` (signaux purs, entrée `media/testing`), `switcher/` (le mélangeur d'images, D16) et `generate/` (les sources générées, D19). */
const sources = [path.join(MEDIA, "index.ts"), ...ISOMORPHIC.flatMap(filesOf)];

/**
 * ECMAScript seul : aucune bibliothèque d'hôte, aucun `@types` — et ES2022,
 * la cible du code partagé du paquet (`toSorted` soldés le 2026-12-10).
 */
const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.es2022.d.ts"],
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
 * relative au manifeste (`parseAudioRenditions`). `AbortSignal` : le contrat
 * des conteneurs (D15) le nomme dans `IByteSource.read`, `IDemuxer.open`,
 * `samples` et `seek` — seul `aborted` en est lu. `TextDecoder` et
 * `TextEncoder` : les chaînes UTF-8 des conteneurs (étiquettes, noms de
 * piste, type MIME d'une piste de métadonnées) ; `TextDecoder("utf-16be")` :
 * un sous-titre `tx3g` en UTF-16 (3GPP TS 26.245 §5.1 ; Encoding Standard).
 */
const COMMON = path.join(MEDIA, "__wintertc__.d.ts");
const COMMON_SOURCE = `declare class URL {
  constructor(url: string, base?: string | URL);
  readonly href: string;
}
declare class AbortSignal {
  readonly aborted: boolean;
}
declare class TextDecoder {
  constructor(label?: string);
  decode(input?: Uint8Array | DataView): string;
}
declare class TextEncoder {
  encode(input?: string): Uint8Array;
}
`;

/** Un hôte de compilation qui sert les déclarations communes et des fichiers virtuels. */
function hostWith(
  options: ts.CompilerOptions,
  virtual: ReadonlyMap<string, string>,
): ts.CompilerHost {
  const files = new Map(
    [[COMMON, COMMON_SOURCE] as const, ...virtual].map(([f, text]) => [
      slash(f),
      text,
    ]),
  );
  const base = ts.createCompilerHost(options);
  return {
    ...base,
    fileExists: (f) => files.has(f) || base.fileExists(f),
    // Sans lui, la résolution n'entre pas dans un dossier qui n'existe que
    // par ses fichiers virtuels (les `.d.ts` émis en mémoire).
    directoryExists: (d) =>
      [...files.keys()].some((f) => f.startsWith(`${d}/`)) ||
      (base.directoryExists?.(d) ?? true),
    readFile: (f) => files.get(f) ?? base.readFile(f),
    getSourceFile: (f, v) => {
      const text = files.get(f);
      return text === undefined
        ? base.getSourceFile(f, v)
        : ts.createSourceFile(f, text, v);
    },
  };
}

/** Le programme « ECMAScript seul » de ces fichiers (réels ou virtuels). */
function neutralProgram(
  files: readonly string[],
  virtual: ReadonlyMap<string, string> = new Map(),
  options: ts.CompilerOptions = OPTIONS,
): ts.Program {
  return ts.createProgram(
    [COMMON, ...files],
    options,
    hostWith(options, virtual),
  );
}

/** Les erreurs d'un jeu de diagnostics, une par ligne `fichier:ligne message`. */
function lines(found: readonly ts.Diagnostic[]): string[] {
  return found.map((d) => {
    const where =
      d.file && d.start !== undefined
        ? `${show(d.file.fileName)}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1}`
        : "";
    return `${where} ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  });
}

const diagnostics = (
  files: readonly string[],
  virtual: ReadonlyMap<string, string> = new Map(),
): string[] => lines(ts.getPreEmitDiagnostics(neutralProgram(files, virtual)));

/**
 * Ce que le programme a chargé EN PLUS de ses sources, des déclarations
 * communes et des `lib.es*.d.ts` (et `lib.decorators*`, que ceux-ci tirent) :
 * `lib.dom.d.ts` rappelé par une directive, un `@types`, un paquet tiers.
 */
function strangers(program: ts.Program, own: readonly string[]): string[] {
  const mine = new Set([COMMON, ...own].map((f) => path.resolve(f)));
  return program
    .getSourceFiles()
    .map((sf) => path.resolve(sf.fileName))
    .filter((f) => !mine.has(f))
    .filter(
      (f) =>
        !/^lib\.(es\d*|es\d+\.[\w.]+|decorators(\.legacy)?)\.d\.ts$/u.test(
          path.basename(f),
        ),
    )
    .map((f) => path.basename(f));
}

/** Tout ce qu'un fichier tire : imports, réexports, `import()`, directives `///`. */
function pulls(file: string, text = readFileSync(file, "utf8")): string[] {
  const info = ts.preProcessFile(text, true, true);
  return [
    ...info.importedFiles.map((f) => f.fileName),
    ...info.referencedFiles.map((f) => `/// path=${f.fileName}`),
    ...info.typeReferenceDirectives.map((f) => `/// types=${f.fileName}`),
    ...info.libReferenceDirectives.map((f) => `/// lib=${f.fileName}`),
  ];
}

/**
 * Qui a le droit de tirer quoi. Chaque entrée publiée ne paie que son poids :
 * le modèle et les formats ne tirent rien d'autre qu'eux-mêmes ; le
 * désentrelaceur ne tire pas le son, ni le son le désentrelaceur ou les
 * formats ; le socle client n'entre que par `MediaService`.
 */
const ZONES: {
  name: string;
  files: () => string[];
  /** Dossiers (relatifs à la lib) où un import relatif peut aboutir. */
  inside: readonly string[];
  /**
   * Imports admis hors de la zone, et les SEULS fichiers qui peuvent les
   * écrire : le socle client, par son nom de paquet dans une application, par
   * ses chemins relatifs une fois la lib dans le paquet `nodefony`.
   */
  packages?: Readonly<Record<string, string | readonly string[]>>;
  /** Sous-dossiers de `inside` interdits quand même (une entrée qui en tire une autre, plus lourde). */
  outside?: readonly string[];
}[] = [
  {
    name: "media (modèle)",
    files: () => [path.join(MEDIA, "index.ts"), ...filesOf("model")],
    inside: ["model"],
  },
  {
    // Les formats du chemin HLS. Le MP4 est une entrée à part (D15) : un
    // relais HLS ne paie pas le lecteur de conteneur.
    name: "media/format",
    files: () =>
      filesOf("format").filter((f) => !show(f).startsWith("format/mp4/")),
    inside: ["format"],
    outside: ["format/mp4"],
  },
  {
    // Le socle des conteneurs : rien d'un format, pas même du chemin HLS.
    name: "media/format/core",
    files: () => filesOf(path.join("format", "core")),
    inside: ["format/core"],
  },
  {
    // Une famille de conteneurs : elle-même et le socle, rien d'autre.
    name: "media/format/mp4",
    files: () => filesOf(path.join("format", "mp4")),
    inside: ["format/mp4", "format/core"],
  },
  {
    name: "media/web/video",
    files: () => filesOf(path.join("web", "video")),
    inside: ["web/video", "model"],
  },
  {
    // La spatialisation : la géométrie du modèle et son rendu, rien de la
    // console (une console qui ne place rien n'en paie pas le poids).
    name: "media/web/spatial",
    files: () =>
      filesOf(path.join("web", "spatial")).filter(
        (f) => !show(f).startsWith("web/spatial/ui/"),
      ),
    inside: ["web/spatial", "model"],
    // La fenêtre de placement est une entrée à part : le rendu ne la tire pas.
    // Les filtres du décodeur (D22) non plus : l'application les charge.
    outside: ["web/spatial/ui", "web/spatial/ku100"],
  },
  {
    // La fenêtre de placement : la géométrie pure du modèle, et rien d'autre
    // — ni le rendu (`web/spatial`), ni la console, ni les vumètres de
    // `web/ui`. Elle émet des intentions ; l'application les passe à la
    // console.
    name: "media/web/spatial/ui",
    files: () => filesOf(path.join("web", "spatial", "ui")),
    inside: ["web/spatial/ui", "model"],
  },
  {
    name: "media/testing",
    files: () => filesOf(path.join("web", "testing")),
    inside: ["web/testing", "model"],
  },
  {
    // Le mélangeur d'images, son état (D16) : isomorphe, du modèle les seuls
    // types (`SourceKind`) ; ni le compositeur, ni la console.
    name: "media/switcher",
    files: () => filesOf("switcher"),
    inside: ["switcher", "model"],
  },
  {
    // Les sources générées (D19) : des tableaux typés ; du modèle, les
    // seules dispositions d'enceintes (D14) — ni la console, ni le mélangeur.
    name: "media/generate",
    files: () => filesOf("generate"),
    inside: ["generate", "model"],
  },
  {
    // Le moteur de lecture : ni la console son ni le désentrelaceur (budget,
    // ADR lecteur-generique) ; hls.js par son seul adaptateur, à la demande ;
    // le lecteur MP4 par le seul module des sous-titres d'un fichier, chargé
    // à la demande lui aussi (D7 ; `clientMediaBudgets` vérifie qu'il reste
    // hors de l'entrée), et les types du socle pour lui et sa source HTTP.
    name: "media/web/player",
    files: () =>
      filesOf(path.join("web", "player")).filter(
        (f) => !show(f).startsWith("web/player/element/"),
      ),
    inside: ["web/player"],
    // Le moteur ne tire jamais le Web Component (8 Ko de plus).
    outside: ["web/player/element"],
    packages: {
      // L'adaptateur, et les seuls TYPES des événements que le pont du son
      // du direct écoute (`hlsAudioFeed`, effacés à la compilation).
      "hls.js": ["web/player/engines/hlsjs.ts", "web/player/hlsAudioFeed.ts"],
      "../../format/mp4/demux": "web/player/fileText.ts",
      "../../format/core/types": [
        "web/player/fileText.ts",
        "web/player/httpSource.ts",
      ],
    },
  },
  {
    // L'assistant serveur du lecteur : les formats, rien du navigateur.
    name: "media/server",
    files: () => filesOf("server"),
    inside: ["server", "format"],
  },
  {
    // Les services Nodefony (ADR média, D29) : la SEULE zone qui tire le
    // framework (`nodefony`, jamais `nodefony/client`) et zod (le schéma de
    // configuration). De la lib, deux entrées publiques, par leur `index` :
    // au départ, ces chemins deviennent le nom public du paquet.
    name: "media/nodefony",
    files: () => filesOf("nodefony"),
    inside: ["nodefony"],
    packages: {
      nodefony: [
        "nodefony/MediaLiveService.ts",
        "nodefony/MediaRecordingsService.ts",
      ],
      zod: "nodefony/config.ts",
      "../server/index": [
        "nodefony/IMediaLive.ts",
        "nodefony/IMediaRecordings.ts",
        "nodefony/MediaLiveService.ts",
        "nodefony/MediaRecordingsService.ts",
        "nodefony/refusal.ts",
      ],
      "../format/index": "nodefony/MediaLiveService.ts",
      ...PUBLIC_NAMES,
    },
  },
  {
    // L'enregistreur de segments et ses supports (D17) : le manifeste des
    // formats, rien du navigateur (ECMAScript + Fetch, comme `server`).
    name: "media/record",
    files: () => filesOf("record"),
    inside: ["record", "format"],
  },
  {
    // L'enregistreur MP4 (D15) : l'écrivain MP4 et son socle, rien de la
    // console ni du lecteur ; du moteur, le seul chargeur de processeurs
    // (un cache par contexte, partagé avec les vumètres).
    name: "media/web/capture",
    files: () => filesOf(path.join("web", "capture")),
    // (Qu'il ne tire pas le lecteur MP4 se mesure : `clientMediaBudgets`.)
    inside: ["web/capture", "format/mp4", "format/core"],
    packages: {
      "../../runtime/processor": "web/capture/capture.ts",
      // Les globales du fil audio, vérifiées au chargement du processeur.
      "../engine/worklets/scope": [
        "web/capture/capture.processor.ts",
        "web/capture/capture.worklet.ts",
      ],
      // L'horloge du graphe (un calcul sur `getOutputTimestamp`), partagée
      // avec le pont du son du direct.
      "../engine/clock": "web/capture/capture.ts",
      // Le TYPE d'un flux d'images toutes faites (la sortie du mélangeur),
      // et le bout qui reçoit son canal direct, dans le Worker d'encodage.
      "../engine/frames": [
        "web/capture/capture.ts",
        "web/capture/encode.worker.ts",
      ],
    },
  },
  {
    // Le compositeur (D16) : l'état du mélangeur (`switcher`), la prise
    // d'images partagée avec l'enregistreur ; ni la console, ni l'écrivain
    // MP4, ni le lecteur.
    name: "media/web/mixer",
    files: () => filesOf(path.join("web", "mixer")),
    // De `generate`, l'allure de la mire (`look`) dans la page ; le calcul,
    // chargé à la demande par le cœur.
    inside: ["web/mixer", "switcher", "generate"],
    packages: {
      "../engine/frames": [
        "web/mixer/index.ts",
        "web/mixer/mixer.ts",
        "web/mixer/sources.ts",
        // Le bout qui envoie les canaux directs (`output.pipe`).
        "web/mixer/outlets.ts",
        // Le seul TYPE d'un flux d'images : une image générée seule, vers
        // un écran (`generatedFeed`, D25 étape 4).
        "web/mixer/solo.ts",
      ],
    },
  },
  {
    // La source de console (D15) : le lecteur MP4 et son socle, la constante
    // des rampes du modèle (D5), rien de la console ni du lecteur vidéo ; du
    // moteur, le seul chargeur de processeurs.
    name: "media/web/container",
    files: () => filesOf(path.join("web", "container")),
    // (Qu'il ne tire pas l'écrivain MP4 se mesure : `clientMediaBudgets`.)
    inside: ["web/container", "format/mp4", "format/core", "model"],
    packages: {
      "../../runtime/processor": "web/container/source.ts",
      "../engine/worklets/scope": [
        "web/container/container.processor.ts",
        "web/container/container.worklet.ts",
      ],
      // L'horloge du graphe : le direct, et l'image d'un fichier sur son son.
      "../engine/clock": ["web/container/live.ts", "web/container/source.ts"],
      // Le seul TYPE d'une source du mélangeur (effacé à la compilation).
      "../mixer/sources": [
        "web/container/video.ts",
        "web/container/liveVideo.ts",
      ],
      // Le seul TYPE d'un flux d'images : l'image du fichier seule, vers un
      // écran (`video.feed`, D25 étape 4).
      "../engine/frames": "web/container/video.ts",
    },
  },
  {
    // Le temps de la régie (D18) : de la lib, la seule horloge du graphe.
    name: "media/web/clock",
    files: () => filesOf(path.join("web", "clock")),
    inside: ["web/clock"],
    packages: { "../engine/clock": "web/clock/clock.ts" },
  },
  {
    // Les sorties vers un écran (D25, étape 4) : elles-mêmes, et le seul
    // TYPE d'un flux d'images (l'antenne du mélangeur, effacé à la
    // compilation) ; ni la console ni le mélangeur — l'application les y
    // branche par leur forme.
    name: "media/web/screens",
    files: () => filesOf(path.join("web", "screens")),
    inside: ["web/screens"],
    packages: { "../engine/frames": "web/screens/types.ts" },
  },
  {
    // Les sources (D26) : le registre, et les TYPES de ce qu'une source porte
    // (lecture, image, écran, élément), effacés à la compilation. Le calcul
    // des signaux de réglage (`signals.ts`) est un morceau à la demande : lui
    // seul tire `generate` et décrit son image au mélangeur.
    name: "media/web/sources",
    files: () => filesOf(path.join("web", "sources")),
    inside: ["web/sources", "model", "generate"],
    packages: {
      // Le type de la tranche qu'elle branche : la console est REÇUE.
      "../console/Console": "web/sources/strips.ts",
      "../container/source": [
        "web/sources/types.ts",
        "web/sources/file.ts",
        "web/sources/fileLive.ts",
        "web/sources/httpDecode.ts",
      ],
      "../../format/core/types": [
        "web/sources/file.ts",
        "web/sources/httpDecode.ts",
      ],
      // Un flux de son décodé par la lib (Safari) : un morceau à la demande.
      "../../format/audioStream": "web/sources/httpDecode.ts",
      "../engine/AudioGraph": "web/sources/types.ts",
      "../engine/AudioOutputs": "web/sources/captureLive.ts",
      "../engine/Devices": [
        "web/sources/capture.ts",
        "web/sources/captureLive.ts",
      ],
      "../engine/deviceEntry": [
        "web/sources/capture.ts",
        "web/sources/captureLive.ts",
        "web/sources/hlsLive.ts",
        "web/sources/httpLive.ts",
      ],
      // Le lecteur, son moteur et le décodage du son : dans le morceau d'un flux HLS.
      "../player/createPlayer": [
        "web/sources/hls.ts",
        "web/sources/hlsLive.ts",
      ],
      "../player/engines/hlsjs": "web/sources/hlsLive.ts",
      "../player/hlsAudioFeed": "web/sources/hlsLive.ts",
      "../player/types": "web/sources/hlsLive.ts",
      "../container/live": "web/sources/hlsLive.ts",
      // L'image décodée par la lib (D27) : un autre morceau à la demande.
      "../container/liveVideo": "web/sources/hlsLive.ts",
      "../engine/frames": "web/sources/signals.ts",
      "../mixer/solo": "web/sources/signals.ts",
      "../mixer/sources": [
        "web/sources/types.ts",
        "web/sources/signals.ts",
        "web/sources/captureLive.ts",
        "web/sources/hlsLive.ts",
      ],
      "../screens/types": "web/sources/types.ts",
      // Le pilote `embed` (D28), un cran plus bas : l'image de sa piste.
      "../../mixer/sources": "web/sources/embed/live.ts",
    },
  },
  {
    // Le Web Component : le moteur, rien d'autre.
    name: "media/web/player/element",
    files: () => filesOf(path.join("web", "player", "element")),
    inside: ["web/player"],
  },
  {
    name: "media/web",
    files: () =>
      filesOf("web").filter(
        (f) =>
          !show(f).startsWith("web/video/") &&
          !show(f).startsWith("web/spatial/") &&
          !show(f).startsWith("web/testing/") &&
          !show(f).startsWith("web/player/") &&
          !show(f).startsWith("web/capture/") &&
          !show(f).startsWith("web/container/") &&
          !show(f).startsWith("web/mixer/") &&
          !show(f).startsWith("web/clock/") &&
          !show(f).startsWith("web/screens/") &&
          !show(f).startsWith("web/sources/"),
      ),
    // Le code publié ne tire pas les aides de test (`web/testing`).
    inside: ["web/console", "web/engine", "web/nodefony", "web/ui", "model"],
    packages: {
      "nodefony/client": "web/nodefony/MediaService.ts",
      "../../../../Service": "web/nodefony/MediaService.ts",
      "../../../INodefonyKernel": "web/nodefony/MediaService.ts",
      // Le chargeur de processeurs, le seul de la lib (#1463).
      "../../../runtime/processor": [
        "web/engine/taps/LoudnessTap.ts",
        "web/engine/taps/PeakBank.ts",
        "web/engine/taps/VoiceActivityTap.ts",
      ],
      "../../runtime/processor": "web/console/dynamics.ts",
    },
  },
];

/** Les imports d'une zone qui sortent de ce qu'elle a le droit de tirer. */
function trespasses(
  zone: (typeof ZONES)[number],
  virtual: ReadonlyMap<string, string> = new Map(),
): string[] {
  const out: string[] = [];
  for (const file of [...zone.files(), ...virtual.keys()]) {
    for (const spec of pulls(file, virtual.get(file))) {
      if ([zone.packages?.[spec] ?? []].flat().includes(show(file))) continue;
      if (!spec.startsWith(".")) {
        out.push(`${show(file)} → ${spec}`);
        continue;
      }
      const target = show(path.resolve(path.dirname(file), spec));
      if (
        !zone.inside.some((dir) => target.startsWith(`${dir}/`)) ||
        zone.outside?.some((dir) => target.startsWith(`${dir}/`)) === true
      )
        out.push(`${show(file)} → ${spec}`);
    }
  }
  return out;
}

/** Les `.d.ts` qu'émettrait le paquet pour ces sources : nom → texte. */
function declarations(
  files: readonly string[],
  virtual: ReadonlyMap<string, string> = new Map(),
): Map<string, string> {
  const options: ts.CompilerOptions = {
    ...OPTIONS,
    noEmit: false,
    declaration: true,
    emitDeclarationOnly: true,
    rootDir: MEDIA,
    outDir: path.join(MEDIA, "__dts__"),
  };
  const out = new Map<string, string>();
  neutralProgram(files, virtual, options).emit(undefined, (name, text) => {
    out.set(name, text);
  });
  return out;
}

/** Ce qu'un consommateur SANS DOM ni Node reproche à ces `.d.ts` (aucun `skipLibCheck`). */
function consumerErrors(dts: ReadonlyMap<string, string>): string[] {
  const options = { ...OPTIONS, skipLibCheck: false };
  const program = neutralProgram([...dts.keys()], dts, options);
  return [
    ...lines(ts.getPreEmitDiagnostics(program)),
    ...strangers(program, [...dts.keys()]).map((f) => `chargé : ${f}`),
  ];
}

describe(
  "lib média — la partie isomorphe ne dépend d'aucun hôte",
  COMPILE,
  () => {
    it("model/ et format/ compilent avec ECMAScript seul (ni DOM, ni Node)", () => {
      expect(sources.length).toBeGreaterThan(10);
      expect(diagnostics(sources)).toEqual([]);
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

    it("le programme n'a chargé que les sources et la bibliothèque ECMAScript", () => {
      expect(strangers(neutralProgram(sources), sources)).toEqual([]);
    });

    it("le contrôle mord : une directive `/// <reference lib>` qui rappelle le DOM est vue", () => {
      // Avec elle, `document` COMPILE (garde 1 muette) : seule la liste des
      // fichiers chargés la trahit.
      const probe = path.join(MEDIA, "format", "__probe__.ts");
      const source =
        '/// <reference lib="dom" />\nexport const a = document.title;\n';
      const virtual = new Map([[probe, source]]);
      expect(diagnostics([probe], virtual)).toEqual([]);
      expect(strangers(neutralProgram([probe], virtual), [probe])).toContain(
        "lib.dom.d.ts",
      );
      expect(pulls(probe, source)).toEqual(["/// lib=dom"]);
    });
  },
);

describe("lib média — chaque entrée ne tire que son poids", COMPILE, () => {
  it("le contrôle mord : le moteur qui tire le Web Component est vu", () => {
    const zone = ZONES.find((z) => z.name === "media/web/player");
    if (zone === undefined) throw new Error("zone media/web/player absente");
    const probe = path.join(MEDIA, "web", "player", "__probe__.ts");
    const virtual = new Map([[probe, 'export * from "./element/index";\n']]);
    expect(trespasses(zone, virtual)).toEqual([
      "web/player/__probe__.ts → ./element/index",
    ]);
  });

  it("le contrôle mord : le framework n'entre que par les services, et jamais par `nodefony/client`", () => {
    const services = ZONES.find((z) => z.name === "media/nodefony");
    const server = ZONES.find((z) => z.name === "media/server");
    if (!services || !server) throw new Error("zones introuvables");
    const only = (zone: (typeof ZONES)[number], file: string, text: string) =>
      trespasses(
        { ...zone, files: () => [] },
        new Map([[path.join(MEDIA, file), text]]),
      );
    expect(
      only(
        services,
        "nodefony/MediaLiveService.ts",
        'import "nodefony";\nimport "nodefony/client";\nimport "zod";\n' +
          'import "../web/index";\nimport "../server/reply";\n',
      ),
    ).toEqual([
      "nodefony/MediaLiveService.ts → nodefony/client",
      "nodefony/MediaLiveService.ts → zod",
      "nodefony/MediaLiveService.ts → ../web/index",
      "nodefony/MediaLiveService.ts → ../server/reply",
    ]);
    expect(
      only(
        server,
        "server/__probe__.ts",
        'import "nodefony";\nimport "../nodefony/index";\n',
      ),
    ).toEqual([
      "server/__probe__.ts → nodefony",
      "server/__probe__.ts → ../nodefony/index",
    ]);
  });

  it("`nodefony/` n'exporte que des noms, un par un (ni `export *`, ni défaut)", () => {
    const loose = /^export (?:\*|default\b)|\bas default\b/mu;
    expect(
      filesOf("nodefony").filter((f) => loose.test(readFileSync(f, "utf8"))),
    ).toEqual([]);
    expect(loose.test('export * from "./config";')).toBe(true);
    expect(loose.test("export default class A {}")).toBe(true);
  });

  it("aucun point d'entrée n'a d'`export *` : le contrôle du module d'accueil ne le suit pas", () => {
    // Ici le champ `imports` de l'application ; dans le module, ses `exports` :
    // la version bâtie, ramenée à sa source.
    const file = ["../../../package.json", "../package.json"]
      .map((p) => path.join(import.meta.dirname, p))
      .find((p) => existsSync(p));
    if (file === undefined) throw new Error("package.json introuvable");
    const { imports = {}, exports = {} } = JSON.parse(
      readFileSync(file, "utf8"),
    ) as {
      imports?: Record<string, string>;
      exports?: Record<string, string | { default: string }>;
    };
    const entries = [
      ...Object.entries(imports)
        .filter(([name]) => name.startsWith("#media"))
        .map(([, to]) => to),
      ...Object.values(exports).flatMap((to) =>
        typeof to !== "string" && to.default.startsWith("./dist/client/")
          ? [
              to.default
                .replace("./dist/client/", "./src/")
                .replace(/\.js$/u, ".ts"),
            ]
          : [],
      ),
    ].map((to) => path.join(path.dirname(file), to));
    expect(entries.length).toBeGreaterThan(20);
    expect(
      entries.filter((f) =>
        /^export (?:type )?\*/mu.test(readFileSync(f, "utf8")),
      ),
    ).toEqual([]);
  });

  for (const zone of ZONES) {
    it(`${zone.name} n'importe que ${zone.inside.join(", ")}${
      zone.packages
        ? ` — et ${Object.keys(zone.packages).join(", ")}, chacun par ses seuls fichiers désignés`
        : ""
    }`, () => {
      expect(zone.files().length).toBeGreaterThan(0);
      expect(trespasses(zone)).toEqual([]);
    });
  }

  it("le contrôle mord : navigateur, module Node, paquet, socle, `import()`, directive", () => {
    const format = ZONES.find((z) => z.name === "media/format");
    const web = ZONES.find((z) => z.name === "media/web");
    const video = ZONES.find((z) => z.name === "media/web/video");
    if (!format || !web || !video) throw new Error("zones introuvables");
    const probe = path.join(MEDIA, "format", "__probe__.ts");
    const source =
      '/// <reference types="node" />\n' +
      'import { deinterlace } from "../web/video/deinterlace";\n' +
      'import fs from "node:fs";\n' +
      'import { z } from "zod";\n' +
      'export * from "../model/units";\n' +
      'export const later = () => import("nodefony/client");\n' +
      'export { fs, z, deinterlace };\nexport * from "./h264";\n';
    expect(
      trespasses({ ...format, files: () => [] }, new Map([[probe, source]])),
    ).toEqual([
      "format/__probe__.ts → ../web/video/deinterlace",
      "format/__probe__.ts → node:fs",
      "format/__probe__.ts → zod",
      "format/__probe__.ts → ../model/units",
      "format/__probe__.ts → nodefony/client",
      "format/__probe__.ts → /// types=node",
    ]);
    // Le son ne tire ni le désentrelaceur ni les formats ; le socle n'entre
    // que par `MediaService` ; le désentrelaceur ne tire pas le son.
    const strip = path.join(MEDIA, "web", "console", "__probe__.ts");
    expect(
      trespasses(
        { ...web, files: () => [] },
        new Map([
          [
            strip,
            'import "../video/deinterlace";\nimport "../../format/hls";\n' +
              'import "nodefony/client";\nimport "../../model/units";\n',
          ],
        ]),
      ),
    ).toEqual([
      "web/console/__probe__.ts → ../video/deinterlace",
      "web/console/__probe__.ts → ../../format/hls",
      "web/console/__probe__.ts → nodefony/client",
    ]);
    const shader = path.join(MEDIA, "web", "video", "__probe__.ts");
    expect(
      trespasses(
        { ...video, files: () => [] },
        new Map([[shader, 'import "../engine/AudioEngine";\n']]),
      ),
    ).toEqual(["web/video/__probe__.ts → ../engine/AudioEngine"]);
    // La fenêtre de placement ne tire ni le rendu ni les vumètres ; le rendu
    // ne tire pas la fenêtre.
    const spatial = ZONES.find((z) => z.name === "media/web/spatial");
    const ui = ZONES.find((z) => z.name === "media/web/spatial/ui");
    if (!spatial || !ui) throw new Error("zones spatiales introuvables");
    const panel = path.join(MEDIA, "web", "spatial", "ui", "__probe__.ts");
    expect(
      trespasses(
        { ...ui, files: () => [] },
        new Map([
          [
            panel,
            'import "../Spatializer";\nimport "../../ui/MeterPainter";\n' +
              'import "../../../model/spatial";\n',
          ],
        ]),
      ),
    ).toEqual([
      "web/spatial/ui/__probe__.ts → ../Spatializer",
      "web/spatial/ui/__probe__.ts → ../../ui/MeterPainter",
    ]);
    const render = path.join(MEDIA, "web", "spatial", "__probe__.ts");
    expect(
      trespasses(
        { ...spatial, files: () => [] },
        new Map([[render, 'export * from "./ui/index";\n']]),
      ),
    ).toEqual(["web/spatial/__probe__.ts → ./ui/index"]);
  });
});

describe(
  "lib média — les `.d.ts` émis ne nomment aucun symbole d'hôte (#625)",
  COMPILE,
  () => {
    it("un consommateur sans DOM ni Node compile les déclarations de `media` et `media/format`", () => {
      const dts = declarations(sources);
      // Une déclaration par source, plus rien.
      expect(dts.size).toBe(sources.length);
      expect(
        [...dts.keys()].some((f) => slash(f).endsWith("format/index.d.ts")),
      ).toBe(true);
      expect(consumerErrors(dts)).toEqual([]);
    });

    it("le contrôle mord : un type du DOM dans une déclaration émise est refusé", () => {
      // Le cas que la garde 1 ne voit pas : la directive `/// <reference lib>`
      // fait compiler la source, mais TypeScript ne la recopie pas dans le
      // `.d.ts` — qui nomme alors un type que le consommateur n'a pas.
      const probe = path.join(MEDIA, "format", "__probe__.ts");
      const source =
        '/// <reference lib="dom" />\n' +
        "export const pick = (e: HTMLVideoElement): number => e.videoWidth;\n";
      const virtual = new Map([[probe, source]]);
      expect(diagnostics([probe], virtual)).toEqual([]);
      const dts = declarations([probe], virtual);
      expect([...dts.values()].join("\n")).toContain("HTMLVideoElement");
      expect(
        consumerErrors(dts).some((e) => e.includes("'HTMLVideoElement'")),
      ).toBe(true);
    });
  },
);

describe(
  "lib média — les entrées navigateur ne touchent le DOM qu'à l'appel",
  COMPILE,
  () => {
    // Ce fichier tourne sous Node, sans DOM ni Web Audio : importer une entrée
    // y exécute tout son premier niveau. Une classe qui `extends HTMLElement`,
    // un `new AudioContext()` ou un `document.createElement` posés hors d'une
    // fonction lèveraient ici — comme dans un rendu côté serveur ou un worker.
    const HOST = [
      "window",
      "document",
      "HTMLElement",
      "AudioContext",
      "AudioWorkletNode",
      "AudioWorkletProcessor",
      "requestAnimationFrame",
      "WebGLRenderingContext",
    ];

    it("le décor est bien SANS DOM (sinon la garde ne prouverait rien)", () => {
      expect(HOST.filter((name) => name in globalThis)).toEqual([]);
    });

    it("`media/web`, `media/web/video`, `media/web/spatial`, `media/web/spatial/ui`, `media/web/player`, `media/web/capture`, `media/web/container` et `media/server` se chargent, et exportent", async () => {
      const web = await import("../src/web/index");
      const video = await import("../src/web/video/index");
      const spatial = await import("../src/web/spatial/index");
      const ui = await import("../src/web/spatial/ui/index");
      const player = await import("../src/web/player/index");
      const element = await import("../src/web/player/element/index");
      const server = await import("../src/server/index");
      const capture = await import("../src/web/capture/index");
      const container = await import("../src/web/container/index");
      expect(typeof web.createAudioEngine).toBe("function");
      expect(typeof capture.createMp4Capture).toBe("function");
      // La mémoire en cible sert sans DOM.
      expect(capture.memorySink().size).toBe(0);
      expect(typeof container.openContainerSource).toBe("function");
      // L'ordre des canaux se décide sans DOM.
      expect(
        container.decodedOrder({
          kind: "audio",
          id: 1,
          timescale: 48_000,
          durationTicks: null,
          isDefault: true,
          webCodecs: true,
          config: { codec: "opus", sampleRate: 48_000, numberOfChannels: 6 },
          channelOrder: null,
          delay: null,
        }).order,
      ).toBe("chromium");
      expect(typeof server.createHlsAssistant).toBe("function");
      expect(typeof video.deinterlace).toBe("function");
      expect(typeof spatial.createSpatializer).toBe("function");
      // La géométrie sert aussi sans DOM : un serveur vérifie une scène.
      expect(spatial.vbapGains(90, "7.1")[7]).toBeCloseTo(1, 12);
      expect(typeof ui.createPlacementController).toBe("function");
      // Les filtres du décodeur binaural se déballent sans DOM (`atob`).
      const { KU100 } = await import("../src/web/spatial/ku100");
      expect(KU100.left.length).toBe(16);
      expect(KU100.right[15]?.length).toBe(256);
      // La géométrie de la fenêtre aussi : un texte de position sans DOM.
      expect(
        ui.placementText(
          { azimuth: 30, elevation: 0, distance: 1.5 },
          ui.PLACEMENT_LABELS_FR,
        ),
      ).toBe("30° à droite, 1,5 m");
      expect(typeof player.createPlayer).toBe("function");
      expect(typeof element.defineNodefonyPlayer).toBe("function");
      // Le chargement n'a rien posé non plus sur l'hôte.
      expect(HOST.filter((name) => name in globalThis)).toEqual([]);
    });

    it("le contrôle mord : toucher le DOM au premier niveau fait échouer le chargement", async () => {
      const probe = `data:text/javascript,${encodeURIComponent(
        "export const canvas = document.createElement('canvas');",
      )}`;
      await expect(import(/* @vite-ignore */ probe)).rejects.toThrow(
        /document is not defined/u,
      );
    });
  },
);

/**
 * Les options du paquet de destination (`tsconfigClient.json` de `nodefony`,
 * relevées le 2026-12-06), plus strictes que celles d'une application : accès
 * indexés non garantis, propriétés optionnelles exactes, variables inutilisées
 * refusées, et bibliothèque ES2022 (pas de `toSorted`). Un fichier qui compile
 * ici peut donc casser le jour du départ.
 */
const PACKAGE_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
  types: [],
  strict: true,
  noImplicitReturns: true,
  noFallthroughCasesInSwitch: true,
  noUncheckedIndexedAccess: true,
  allowUnreachableCode: false,
  allowUnusedLabels: false,
  noUncheckedSideEffectImports: true,
  isolatedModules: true,
  exactOptionalPropertyTypes: true,
  noImplicitOverride: true,
  noUnusedLocals: true,
  experimentalDecorators: true,
  noEmit: true,
  skipLibCheck: true,
};

/**
 * La DETTE connue — soldée le 2026-12-10 (les trois `toSorted`, ES2023,
 * réécrits en `[...x].sort()`). Vide : toute la lib compile sous les options
 * du paquet, et ce cas est la garde du jour J — un fichier qui y échoue fait
 * échouer le test. La liste ne peut plus que rester vide.
 */
const PACKAGE_DEBT: readonly string[] = [];

/**
 * Celles de la moitié SERVEUR du module d'accueil (`tsconfig.json` de
 * `@nodefony/media`, relevées le 2026-12-30) : Node en plus, même rigueur.
 */
const SERVICE_OPTIONS: ts.CompilerOptions = {
  ...PACKAGE_OPTIONS,
  target: ts.ScriptTarget.ES2024,
  lib: ["lib.esnext.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
  types: ["node"],
  noUnusedParameters: true,
  // Dans le module, `@nodefony/media/server` se lit à sa source, pas à son build.
  customConditions: ["nodefony-source"],
};

/** Les fichiers de la lib en erreur sous les options du paquet, triés. */
function packageFailures(
  files: readonly string[],
  virtual: ReadonlyMap<string, string> = new Map(),
  options: ts.CompilerOptions = PACKAGE_OPTIONS,
): string[] {
  const program = ts.createProgram(
    [...files],
    options,
    hostWith(options, virtual),
  );
  const failing = new Set(
    ts
      .getPreEmitDiagnostics(program)
      .map((d) => (d.file ? show(d.file.fileName) : "(options)")),
  );
  return [...failing].toSorted();
}

describe(
  "lib média — compile sous les options du paquet de destination",
  COMPILE,
  () => {
    // TOUTE la lib : une liste de dossiers avait laissé `server/` de côté.
    // Les services à part, sous les options du serveur : leurs types Node,
    // chargés avec le reste, y cacheraient un oubli.
    const services = filesOf("nodefony");
    const all = filesOf(".").filter((f) => !services.includes(f));

    it("les services compilent sous les options serveur du module d'accueil", () => {
      expect(services.length).toBeGreaterThan(0);
      expect(packageFailures(services, new Map(), SERVICE_OPTIONS)).toEqual([]);
    });

    it("aucun fichier en erreur hors de la dette connue, qui ne peut que raccourcir", () => {
      expect(packageFailures(all)).toEqual(PACKAGE_DEBT);
    });

    it("le contrôle mord : un accès indexé non gardé et une variable inutile sont refusés", () => {
      const probe = path.join(MEDIA, "format", "__probe__.ts");
      const source =
        "const unused = 1;\n" +
        "export const first = (a: number[]): number => a[0] + 1;\n";
      expect(packageFailures([probe], new Map([[probe, source]]))).toEqual([
        "format/__probe__.ts",
      ]);
    });
  },
);

/**
 * Garde 7 — `stripInternal`. Le paquet publie ses `.d.ts` sans ce qui porte
 * `@internal` (exports qui ne servent qu'aux tests). Si une signature PUBLIQUE
 * cite un type interne, le `.d.ts` publié référence un nom qui n'y est plus :
 * rien ne casse ici, tout casse chez l'utilisateur. On émet donc les dix
 * entrées comme le paquet (DOM chargé : `web/` en a besoin) et on recompile
 * ce qui est émis.
 */
const ENTRY_FILES = [
  "index.ts",
  "format/index.ts",
  "web/index.ts",
  "web/video/index.ts",
  "web/spatial/index.ts",
  "web/spatial/ui/index.ts",
  "web/spatial/ku100.ts",
  "web/player/index.ts",
  "web/player/element/index.ts",
  "web/capture/index.ts",
  "web/container/index.ts",
  "web/mixer/index.ts",
  "web/clock/index.ts",
  "web/testing/index.ts",
  "generate/index.ts",
  "server/index.ts",
].map((f) => path.join(MEDIA, f));

const PUBLISHED: ts.CompilerOptions = {
  ...OPTIONS,
  lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
  noEmit: false,
  declaration: true,
  emitDeclarationOnly: true,
  stripInternal: true,
  rootDir: MEDIA,
  outDir: path.join(MEDIA, "__published__"),
};

/** Les `.d.ts` publiés pour ces sources (fichiers virtuels compris). */
function published(
  virtual: ReadonlyMap<string, string> = new Map(),
): Map<string, string> {
  const out = new Map<string, string>();
  neutralProgram(ENTRY_FILES, virtual, PUBLISHED).emit(
    undefined,
    (name, text) => out.set(name, text),
  );
  return out;
}

/** Ce que reproche un consommateur (DOM, sans `skipLibCheck`) aux `.d.ts` publiés. */
function publishedErrors(dts: ReadonlyMap<string, string>): string[] {
  const options = { ...PUBLISHED, noEmit: true, skipLibCheck: false };
  const program = neutralProgram([...dts.keys()], dts, options);
  const own = new Set([...dts.keys()].map((f) => path.resolve(f)));
  return lines(ts.getPreEmitDiagnostics(program)).filter((line) =>
    [...own].some((f) => line.startsWith(show(f))),
  );
}

describe(
  "lib média — les .d.ts publiés (stripInternal) restent complets",
  COMPILE,
  () => {
    it("aucune signature publique ne cite un nom retiré par `@internal`", () => {
      const dts = published();
      expect(dts.size).toBeGreaterThan(20);
      // Les exports internes ont bien quitté le `.d.ts` publié.
      const video = [...dts].find(([f]) =>
        f.endsWith("web/video/deinterlace.d.ts"),
      )?.[1];
      expect(video).toBeDefined();
      expect(video).not.toContain("fieldDue");
      expect(video).toContain("deinterlace");
      expect(publishedErrors(dts)).toEqual([]);
    });

    it("le contrôle mord : un type interne cité par une signature publique est vu", () => {
      const probe = path.join(MEDIA, "format", "__probe__.ts");
      const source =
        "/** @internal */\nexport interface IHidden { a: number }\n" +
        "export function shown(): IHidden { return { a: 1 }; }\n";
      const dts = new Map<string, string>();
      neutralProgram([probe], new Map([[probe, source]]), PUBLISHED).emit(
        undefined,
        (name, text) => dts.set(name, text),
      );
      expect(publishedErrors(dts).some((e) => e.includes("IHidden"))).toBe(
        true,
      );
    });
  },
);

/**
 * Les classes d'erreur d'un source qui portent un membre `fault` : la cause
 * d'une erreur se lit dans `reason`, partout, comme dans `@nodefony/security`
 * (décidé par l'auteur le 2026-12-30, nodefony-core#1258). Le `fault` d'une
 * source figée (le mélangeur) est un état, pas une erreur : il reste.
 */
function errorsWithFault(file: string, text: string): string[] {
  const found: string[] = [];
  const named = (n: ts.PropertyName | ts.BindingName | undefined): boolean =>
    n !== undefined &&
    (ts.isIdentifier(n) || ts.isStringLiteral(n)) &&
    n.text === "fault";
  const visit = (node: ts.Node): void => {
    if (
      ts.isClassLike(node) &&
      node.heritageClauses?.some((h) =>
        h.types.some((t) => t.expression.getText(source).endsWith("Error")),
      ) === true &&
      node.members.some(
        (m) =>
          named(m.name) ||
          (ts.isConstructorDeclaration(m) &&
            m.parameters.some(
              (p) => ts.isParameterPropertyDeclaration(p, m) && named(p.name),
            )),
      )
    )
      found.push(`${file} : ${node.name?.text ?? "classe anonyme"}`);
    ts.forEachChild(node, visit);
  };
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  visit(source);
  return found;
}

describe("lib média — la cause d'une erreur se lit dans `reason`", () => {
  it("aucune classe d'erreur ne porte `fault`", () => {
    expect(
      filesOf(".").flatMap((f) =>
        errorsWithFault(show(f), readFileSync(f, "utf8")),
      ),
    ).toEqual([]);
  });

  it("témoin : champ, paramètre du constructeur et accesseur sont vus ; un état ne l'est pas", () => {
    expect(
      errorsWithFault(
        "t.ts",
        `class A extends Error { readonly fault = "x"; }
         class B extends TypeError { constructor(readonly fault: string) { super(); } }
         class C extends A.MyError { get fault() { return "x"; } }
         class D extends Error { constructor(fault: string) { super(fault); } }
         class Watchdog { fault() { return "stalled"; } }`,
      ),
    ).toEqual(["t.ts : A", "t.ts : B", "t.ts : C"]);
  });
});

/** Où `new AudioContext` est écrit, commentaires et chaînes exclus. */
function contextsMade(file: string, text: string): string[] {
  const found: string[] = [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node): void => {
    if (
      ts.isNewExpression(node) &&
      /(^|\.)(webkit)?AudioContext$/.test(node.expression.getText(source))
    )
      found.push(file);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** La valeur d'une constante numérique de premier niveau, ou `null`. */
function constantOf(text: string, name: string): number | null {
  const m = new RegExp(`^(?:export )?const ${name} = ([\\d_.]+);`, "m").exec(
    text,
  );
  return m?.[1] === undefined ? null : Number(m[1].replaceAll("_", ""));
}

/**
 * Écrites deux fois exprès : un Worker, un processeur audio ou une entrée à part
 * ne peut pas tirer le fichier de l'autre sans en porter le poids.
 */
const TWINS: readonly (readonly (readonly [file: string, name: string])[])[] = [
  [
    ["web/engine/frames.ts", "JUMP_S"],
    ["web/capture/capture.ts", "JUMP_S"],
    ["web/container/liveVideo.ts", "JUMP_S"],
  ],
  [
    ["web/engine/frames.ts", "SANE_CLOCK_MS"],
    ["web/capture/capture.ts", "SANE_CLOCK_MS"],
    ["web/container/live.ts", "SANE_CLOCK_MS"],
  ],
  [
    ["web/mixer/core.ts", "WARM_MS"],
    ["web/mixer/mixer.ts", "WARM_MS"],
  ],
  [
    ["web/ui/LevelFeed.ts", "CLIP_HOLD_MS"],
    ["web/ui/MeterFeed.ts", "CLIP_HOLD_MS"],
  ],
  [
    ["web/console/Console.ts", "OUTPUT_DELAY_MAX_MS"],
    ["web/screens/sync.ts", "SYNC_DELAY_MAX_MS"],
  ],
];

describe("lib média — un seul contexte audio, des constantes jumelles égales", () => {
  const read = (file: string): string =>
    readFileSync(path.join(MEDIA, file), "utf8");

  it("la lib crée son `AudioContext` à UN endroit : la session", () => {
    expect(
      filesOf(".").flatMap((f) =>
        contextsMade(show(f), readFileSync(f, "utf8")),
      ),
    ).toEqual(["web/engine/AudioSession.ts"]);
  });

  it("témoin : `window.AudioContext` et `webkitAudioContext` sont vus ; un commentaire et un rendu hors ligne, non", () => {
    expect(
      contextsMade(
        "t.ts",
        `// new AudioContext()
         new window.AudioContext(); new webkitAudioContext();
         new OfflineAudioContext(1, 1, 48000);`,
      ),
    ).toEqual(["t.ts", "t.ts"]);
  });

  it.each(TWINS.map((t) => [t[0]?.[1] ?? "", t] as const))(
    "%s et ses copies ont la même valeur",
    (_, twins) => {
      const values = twins.map(([file, name]) => constantOf(read(file), name));
      expect(values).not.toContain(null);
      expect(new Set(values).size).toBe(1);
    },
  );

  it("`HALF_TAPS`, recopiée en chiffres dans le texte du processeur", () => {
    const text = read("web/container/container.worklet.ts");
    const copy = /this\.half = [^;]*Math\.ceil\((\d+) \*/.exec(text)?.[1];
    expect(Number(copy)).toBe(constantOf(text, "HALF_TAPS"));
  });

  it("témoin : une valeur changée, un nom absent se voient", () => {
    expect(constantOf("const A = 1_000;\n", "A")).toBe(1000);
    expect(constantOf("export const A = 0.1;\n", "A")).toBe(0.1);
    expect(constantOf("const B = 1;\n", "A")).toBeNull();
  });
});
