import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import semver from "semver";
import { findProjectRoot } from "./projectRoot";
import { portableSpawn } from "./execPortable";
import { printUsage, printUsageError, type IUsagePage } from "./usageReport";
import { stripGlobalCliFlags } from "./globalFlags";
import { parsePackageManifest } from "./scaffold/packageManifest";
import type { INativeErrorFields } from "../Error";

/**
 * Les trois façons de regarder un écran, et ce que chacune exige.
 *
 * Elles vivaient en scripts npm du gabarit d'application — cinq entrées, dont
 * deux qui ne faisaient qu'un `npm i -D` et trois qui portaient un chemin EN DUR
 * vers `node_modules/@nodefony/devkit/…`. Ce chemin n'est pas un contrat : le
 * jour où le paquet réorganise ses dossiers, les trois cassent dans toutes les
 * applications déjà générées, sans que rien ne le signale. Une commande, elle,
 * résout le script et DIT ce qu'elle ne trouve pas.
 */
const MODES = {
  inspect: {
    script: "inspect.mjs",
    devDependencies: ["playwright", "axe-core"],
  },
  watch: { script: "watch.mjs", devDependencies: ["playwright", "axe-core"] },
  audit: { script: "audit.mjs", devDependencies: ["playwright", "lighthouse"] },
} as const;

/** Le mode demandé — l'inspection est le cas nominal. */
export type SeeMode = keyof typeof MODES;

/**
 * Où vivent les scripts du navigateur piloté, dans le paquet qui les publie.
 *
 * C'est un CONTRAT entre deux paquets : le cœur compose ce chemin, `@nodefony/devkit`
 * le sert. Exporté pour qu'un test le confronte au paquet réel — sans quoi une
 * réorganisation du devkit casserait `see` dans toutes les applications, et le
 * seul symptôme serait « le navigateur piloté n'est pas installé », qui envoie
 * chercher là où il n'y a rien.
 */
export const BROWSER_SCRIPTS_DIR = ["skills", "nodefony-browser", "scripts"];

/** Les sondes attendues dans ce dossier, une par mode. */
export const BROWSER_PROBES = Object.values(MODES).map((m) => m.script);

/**
 * Lit le mode dans une ligne de commande.
 *
 * @param argv - la ligne complète (`process.argv`).
 * @returns le mode demandé.
 */
export function pickMode(argv: readonly string[]): SeeMode {
  if (argv.includes("--audit")) return "audit";
  if (argv.includes("--watch")) return "watch";
  return "inspect";
}

/**
 * Les arguments à passer au script, mode retiré.
 *
 * @param argv - la ligne complète (`process.argv`).
 * @returns ce qui suit `see`, sans les drapeaux de mode.
 */
export function scriptArguments(argv: readonly string[]): string[] {
  return scriptArgumentsAfterSee(argv);
}

/** Les options que `see` connaît — les sondes, elles, ne lisent que des positionnels. */
const SEE_FLAGS = new Set(["--audit", "--watch", "--install", "--help", "-h"]);

/** Une page, puis le texte attendu (inspection) ou la durée (observation). */
const SEE_MAX_POSITIONALS = 2;

/**
 * Le motif du refus d'une invocation de `see`, ou `null` si elle est bien formée.
 *
 * 🔴 Sans lui, une option inconnue partait vers la sonde, qui la prenait pour
 * une URL : le navigateur échouait sur « invalid URL », pile brute et code 1,
 * au lieu de la page d'usage et du code 64. Jugé AVANT tout décor : une faute
 * de frappe n'a pas à attendre qu'on trouve l'application.
 *
 * @param argv - la ligne de commande complète.
 * @returns le message du refus, ou `null`.
 */
export function seeUsageError(argv: readonly string[]): string | null {
  const rest = stripGlobalCliFlags(scriptArgumentsAfterSee(argv, false));
  const unknown = rest.find((a) => a.startsWith("-") && !SEE_FLAGS.has(a));
  if (unknown !== undefined) return `option inconnue : ${unknown}`;
  const positionals = rest.filter((a) => !a.startsWith("-"));
  return positionals.length > SEE_MAX_POSITIONALS
    ? `trop d'arguments : ${positionals.slice(SEE_MAX_POSITIONALS).join(" ")}`
    : null;
}

/**
 * Ce qui suit `see` sur la ligne de commande.
 *
 * @param argv - la ligne de commande complète.
 * @param forScript - retire les options propres à `see`, que la sonde ignore.
 */
function scriptArgumentsAfterSee(
  argv: readonly string[],
  forScript = true,
): string[] {
  const start = argv.findIndex((a) => a === "see");
  const after = start === -1 ? [] : argv.slice(start + 1);
  return forScript
    ? after.filter(
        (a) => a !== "--audit" && a !== "--watch" && a !== "--install",
      )
    : after;
}

/**
 * Variable qui désigne le cache des dépendances des sondes. Posée par `see`
 * pour la sonde qu'il lance ; réglable par l'utilisateur pour déplacer le cache.
 *
 * C'est un CONTRAT avec `@nodefony/devkit` (`lib/dependencies.mjs`), confronté
 * par `seeCommand.test.ts`.
 */
export const BROWSER_DEPS_ENV = "NF_BROWSER_DEPS_DIR";

/** Le chargeur posé dans le cache, que les sondes importent — même contrat. */
export const BROWSER_DEPS_LOADER = "load.mjs";

/**
 * Le paquet installé dans le cache pour une dépendance demandée par les sondes.
 *
 * `playwright-core` porte la même API que `playwright` sans télécharger de
 * navigateur : la sonde pilote celui de la machine, et le cache reste léger.
 */
const CACHE_PACKAGES: Readonly<Record<string, string>> = {
  playwright: "playwright-core",
};

/**
 * Le nom du paquet posé dans le cache pour une dépendance d'un mode.
 *
 * @param name - le nom que la sonde importe.
 * @returns le nom installé dans le cache.
 */
export function cachePackageName(name: string): string {
  return CACHE_PACKAGES[name] ?? name;
}

/** Ce que {@link browserDependencyCache} lit du système — injecté pour l'épreuve. */
export interface IBrowserCacheHost {
  /** Le système : il fixe la convention du dossier de cache. */
  readonly platform: NodeJS.Platform;
  /** L'environnement (`NF_BROWSER_DEPS_DIR`, `LOCALAPPDATA`, `XDG_CACHE_HOME`). */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Le dossier personnel de l'utilisateur. */
  readonly home: string;
  /** La grammaire de chemins — `path.win32` éprouve Windows depuis tout poste. */
  readonly grammar?: Pick<typeof path, "join" | "resolve" | "isAbsolute">;
}

/**
 * Le dossier où `see --install` pose les dépendances des sondes, HORS du projet.
 *
 * Un cache utilisateur, à la convention de chaque système : `%LOCALAPPDATA%` sous
 * Windows, `~/Library/Caches` sous macOS, `$XDG_CACHE_HOME` (sinon `~/.cache`)
 * ailleurs. `NF_BROWSER_DEPS_DIR` le déplace. Installer dans le projet modifiait
 * son `package.json` et son verrou pour un outil de développement local.
 *
 * @param host - système, environnement et dossier personnel.
 * @returns le chemin absolu du cache.
 */
export function browserDependencyCache(host: IBrowserCacheHost): string {
  const p = host.grammar ?? path;
  const explicit = host.env[BROWSER_DEPS_ENV];
  if (explicit) return p.resolve(explicit);
  if (host.platform === "win32") {
    const local = host.env["LOCALAPPDATA"];
    const base =
      local && p.isAbsolute(local)
        ? local
        : p.join(host.home, "AppData", "Local");
    return p.join(base, "nodefony", "Cache", "browser");
  }
  if (host.platform === "darwin") {
    return p.join(host.home, "Library", "Caches", "nodefony", "browser");
  }
  // XDG : une valeur relative est invalide et doit être ignorée.
  const xdg = host.env["XDG_CACHE_HOME"];
  const base = xdg && p.isAbsolute(xdg) ? xdg : p.join(host.home, ".cache");
  return p.join(base, "nodefony", "browser");
}

/**
 * Le chargeur posé dans le cache : il importe DEPUIS ce dossier.
 *
 * C'est donc l'algorithme de Node lui-même qui résout — conditions `import`
 * d'`exports`, sous-chemins (`lighthouse/core/config/…`) —, ce qu'un chemin
 * calculé à la main ne garantit pas : par l'entrée CJS, `playwright-core` perd
 * ses exports nommés. L'alias `playwright` → `playwright-core` vit ICI, écrit par
 * le cœur, et nulle part ailleurs.
 *
 * @returns le texte du module ESM.
 */
export function renderDependencyLoader(): string {
  return [
    "// Écrit par `nodefony see --install` — ne pas éditer, il est réécrit.",
    "// Importe depuis CE dossier : la résolution est celle de Node.",
    `const ALIASES = ${JSON.stringify(CACHE_PACKAGES)};`,
    "export function load(specifier) {",
    '  const [head, ...rest] = specifier.split("/");',
    "  const alias = ALIASES[head];",
    '  return import(alias === undefined ? specifier : [alias, ...rest].join("/"));',
    "}",
    "",
  ].join("\n");
}

/**
 * Les plages attendues des dépendances des sondes, lues dans le paquet qui les
 * publie (`@nodefony/devkit`) — jamais recopiées ici, elles divergeraient.
 *
 * @param script - le chemin d'une sonde.
 * @returns plage par nom de dépendance (absente = non déclarée).
 */
export function browserDependencyRanges(script: string): Map<string, string> {
  const devkitRoot = path.resolve(
    path.dirname(script),
    ...BROWSER_SCRIPTS_DIR.map(() => ".."),
  );
  const file = path.join(devkitRoot, "package.json");
  const ranges = new Map<string, string>();
  let data: Record<string, unknown>;
  try {
    data = parsePackageManifest(readFileSync(file, "utf8"), file).data;
  } catch {
    return ranges;
  }
  for (const block of ["peerDependencies", "dependencies"]) {
    const deps = data[block];
    if (typeof deps !== "object" || deps === null) continue;
    for (const [name, range] of Object.entries(deps)) {
      if (typeof range === "string") ranges.set(name, range);
    }
  }
  return ranges;
}

/**
 * La dépendance est-elle atteignable par la sonde, depuis SON emplacement ?
 *
 * C'est ce que la sonde fera (`import("playwright")`) : le projet, ou le paquet
 * qui la publie (`axe-core` est une dépendance du devkit, que pnpm ne remonte
 * pas à la racine). Le chemin est rendu réel comme le fait le chargeur ESM.
 */
function resolvableFromProbe(script: string, name: string): boolean {
  try {
    createRequire(realpathSync(script)).resolve(`${name}/package.json`);
    return true;
  } catch {
    return false;
  }
}

/**
 * La dépendance est-elle dans le cache, à une version que le devkit accepte ?
 *
 * Une version hors plage compte comme absente : `--install` la remplace, au
 * lieu de laisser une sonde récente piloter une API ancienne.
 */
function presentInCache(
  cache: string,
  name: string,
  range: string | undefined,
): boolean {
  if (!existsSync(path.join(cache, BROWSER_DEPS_LOADER))) return false;
  const pkg = cachePackageName(name);
  const file = path.join(
    cache,
    "node_modules",
    ...pkg.split("/"),
    "package.json",
  );
  let version: unknown;
  try {
    version = parsePackageManifest(readFileSync(file, "utf8"), file).data[
      "version"
    ];
  } catch {
    return false;
  }
  if (typeof version !== "string") return false;
  return range === undefined || semver.validRange(range) === null
    ? true
    : semver.satisfies(version, range);
}

/**
 * Les paquets d'un mode qui manquent à la sonde.
 *
 * Constaté, jamais déduit d'un `package.json` : la dépendance doit être
 * atteignable depuis la sonde (le projet prime), ou présente dans le cache à
 * une version acceptée. Un paquet déclaré mais absent ferait échouer le script
 * sur une trace de résolution que personne ne relie à une installation manquante.
 *
 * @param script - le chemin de la sonde du mode.
 * @param mode - le mode demandé.
 * @param cache - le cache des dépendances ({@link browserDependencyCache}).
 * @returns les noms de paquets absents, dans l'ordre.
 */
export function missingDependencies(
  script: string,
  mode: SeeMode,
  cache: string,
): string[] {
  const ranges = browserDependencyRanges(script);
  return MODES[mode].devDependencies.filter(
    (name) =>
      !resolvableFromProbe(script, name) &&
      !presentInCache(cache, name, ranges.get(name)),
  );
}

/**
 * Pose dans le cache les paquets manquants, et le chargeur qui les sert.
 *
 * Le projet n'est pas touché : ni son `package.json`, ni son verrou. Le cache
 * porte son propre manifeste, privé ; `npm` y est lancé quel que soit le
 * gestionnaire du projet, puisque rien ne s'écrit chez lui.
 *
 * @param cache - le cache des dépendances.
 * @param missing - les noms demandés par les sondes.
 * @param ranges - les plages du devkit ({@link browserDependencyRanges}).
 * @returns le code de sortie de l'installation ; 1, sans rien écrire, si une
 *   plage du devkit n'est pas une plage semver.
 */
export function installIntoCache(
  cache: string,
  missing: readonly string[],
  ranges: ReadonlyMap<string, string>,
): number {
  // Chaque spécification part sur la ligne de commande de `npm` — sous Windows,
  // celle de `cmd.exe`. La plage est lue dans le devkit, pas saisie par
  // l'utilisateur ; elle n'y entre pourtant que reconnue par semver, comme la
  // cible de `upgrade`. Jugé AVANT toute écriture : un refus ne laisse rien.
  const specs: string[] = [];
  for (const name of missing) {
    const pkg = cachePackageName(name);
    const range = ranges.get(name);
    if (range === undefined) {
      specs.push(pkg);
      continue;
    }
    if (semver.validRange(range) === null) {
      process.stderr.write(
        `[nodefony] plage illisible pour ${name} dans le devkit : « ${range} » — installation refusée.\n`,
      );
      return 1;
    }
    specs.push(`${pkg}@${range}`);
  }
  mkdirSync(cache, { recursive: true });
  // Création EXCLUSIVE plutôt qu'un `existsSync` suivi d'une écriture : entre
  // les deux, un second `see --install` aurait pu poser le sien.
  try {
    writeFileSync(
      path.join(cache, "package.json"),
      `${JSON.stringify(
        {
          name: "nodefony-browser-dependencies",
          private: true,
          description:
            "Dépendances des sondes de `nodefony see`, posées hors des projets. Ce dossier peut être supprimé.",
        },
        null,
        2,
      )}\n`,
      { flag: "wx" },
    );
  } catch (error) {
    const failure: INativeErrorFields | null =
      error instanceof Error ? error : null;
    if (failure?.code !== "EEXIST") throw error;
  }
  writeFileSync(
    path.join(cache, BROWSER_DEPS_LOADER),
    renderDependencyLoader(),
  );
  const npm = portableSpawn("npm", [
    "install",
    "--no-audit",
    "--no-fund",
    ...specs,
  ]);
  const installed = spawnSync(npm.file, npm.args, {
    cwd: cache,
    stdio: "inherit",
    windowsVerbatimArguments: npm.windowsVerbatimArguments,
  });
  return installed.status ?? 1;
}

/**
 * Le script du navigateur piloté, pour un mode.
 *
 * @param root - racine du projet.
 * @param mode - le mode demandé.
 * @returns le chemin absolu, ou `null` si le paquet qui le publie est absent.
 */
export function resolveBrowserScript(
  root: string,
  mode: SeeMode,
): string | null {
  const file = path.join(
    root,
    "node_modules",
    "@nodefony",
    "devkit",
    ...BROWSER_SCRIPTS_DIR,
    MODES[mode].script,
  );
  return existsSync(file) ? file : null;
}

/** Ce qu'il faut pour lancer une sonde, constaté sur le disque. */
export interface IBrowserProbe {
  /** Le chemin absolu de la sonde du mode, dans `@nodefony/devkit`. */
  readonly script: string;
  /** Le cache des dépendances des sondes ({@link browserDependencyCache}). */
  readonly cache: string;
  /** Les paquets du mode que ni le projet ni le cache ne portent. */
  readonly missing: readonly string[];
}

/** Le système courant, lu comme {@link browserDependencyCache} l'attend. */
function currentCacheHost(): IBrowserCacheHost {
  return { platform: process.platform, env: process.env, home: os.homedir() };
}

/**
 * Localise la sonde d'un mode, son cache, et ce qui lui manque.
 *
 * Une seule implémentation pour les deux portes qui lancent une sonde : la
 * commande `see` et `openPage` de `nodefony/testing`. Recopiée, la règle
 * « le projet d'abord, le cache ensuite » divergerait au premier réglage, et un
 * test de front conclurait « pilote absent » là où `see` l'aurait trouvé.
 *
 * @param root - racine de l'application.
 * @param mode - le mode demandé.
 * @param host - système, environnement et dossier personnel (le courant par défaut).
 * @returns la sonde, ou `null` quand `@nodefony/devkit` n'est pas installé.
 */
export function locateBrowserProbe(
  root: string,
  mode: SeeMode,
  host: IBrowserCacheHost = currentCacheHost(),
): IBrowserProbe | null {
  const script = resolveBrowserScript(root, mode);
  if (script === null) return null;
  const cache = browserDependencyCache(host);
  return { script, cache, missing: missingDependencies(script, mode, cache) };
}

/**
 * Vrai quand `--install` est demandé SANS page : installer, puis s'arrêter.
 *
 * C'est le geste d'une intégration continue, qui pose le pilote AVANT que
 * l'application ne tourne : ouvrir `/` aussitôt après échouerait sur un
 * serveur absent, et ferait échouer l'étape qui n'avait qu'à installer.
 *
 * @param argv - la ligne de commande complète.
 */
export function isInstallOnly(argv: readonly string[]): boolean {
  return (
    argv.includes("--install") &&
    stripGlobalCliFlags(scriptArguments(argv)).every((a) => a.startsWith("-"))
  );
}

/**
 * La page de `nodefony see --help`.
 *
 * Elle existe parce que le pied de l'aide PROMET `--help` à toute commande : le
 * fast-path de `see` passait ses arguments au script sans jamais regarder ce
 * drapeau, si bien que `nodefony see --help` tentait d'ouvrir la page
 * « --help » — `https://127.0.0.1:5152--help`, plantage du pilote. Une commande
 * qui ne tient pas cette promesse apprend au lecteur à ne plus la croire.
 */
export const SEE_USAGE: IUsagePage = {
  command: "nodefony see",
  tagline:
    "Ouvre une page de l'application dans un navigateur piloté, et la MESURE.",
  synopsis: [
    "nodefony see [<chemin>] [<texte attendu>] [options]",
    "nodefony see --audit [<chemin>]",
    "nodefony see --watch [<chemin>] [<durée ms>]",
  ],
  sections: [
    {
      title: "MODES",
      entries: [
        {
          term: "(défaut)",
          text: "Photographie la page : contrastes CALCULÉS, accessibilité, réseau, console, capture.",
        },
        {
          term: "--watch",
          text: "Observe ce qui se PASSE dans la durée — frames du socket, requêtes, erreurs.",
        },
        {
          term: "--audit",
          text: "Audit Lighthouse complet, sur une page authentifiée.",
        },
      ],
    },
    {
      title: "CE QU'IL FAUT SAVOIR",
      bullets: [
        "N'installe RIEN sans qu'on le demande. --install pose le pilote (playwright-core, sans navigateur) et les sondes d'audit dans un cache utilisateur, HORS du projet : ni son package.json ni son verrou ne changent. Un paquet que le projet porte déjà est utilisé en priorité.",
        "Le décor se passe par variables d'environnement : NF_BROWSER_LOGIN, NF_BROWSER_USER, NF_BROWSER_PASSWORD, NF_BROWSER_PROBES, NF_BROWSER_ACTIONS, NF_BROWSER_FAMILIES ; NF_BROWSER_DEPS_DIR déplace le cache.",
        "Se lance depuis la racine de l'application, là où vit nodefony.config.ts.",
      ],
    },
  ],
  options: [
    {
      term: "--install",
      text: "Installe les paquets manquants du mode dans un cache utilisateur, hors du projet. Sans page, n'ouvre rien : le geste d'une intégration continue.",
    },
    { term: "--audit", text: "Mode audit Lighthouse." },
    { term: "--watch", text: "Mode observation dans la durée." },
    { term: "--help, -h", text: "Affiche cette page." },
  ],
  examples: [
    {
      term: "nodefony see",
      text: "La page d'accueil, telle qu'elle se monte.",
    },
    {
      term: 'nodefony see /connexion "Connexion"',
      text: "Une page précise, en attendant un texte qui prouve qu'elle est peuplée.",
    },
    { term: "nodefony see --audit /", text: "L'audit complet de l'accueil." },
    {
      term: "nodefony see --install",
      text: "Pose le pilote hors du projet, sans ouvrir de page.",
    },
  ],
  exitCodes: [
    {
      term: "1",
      text: "Décor absent : hors d'une application, paquet du navigateur non installé, ou dépendances du mode manquantes.",
    },
  ],
  footer:
    "Le navigateur est celui de la machine (chromium, sinon chrome, sinon msedge) — il n'y a le plus souvent rien à télécharger.",
};

/**
 * Commande `nodefony see` — ouvrir une page dans un navigateur piloté et la MESURER.
 *
 * Trois modes sous une seule entrée, et c'est délibéré : déplacer cinq scripts
 * npm vers trois commandes n'aurait fait que gonfler une autre surface. Ce qu'un
 * lecteur compte, ce sont les entrées qu'il voit — dans un `package.json` comme
 * dans un `--help`.
 *
 * N'installe RIEN sans qu'on le demande. La commande dit ce qui manque ;
 * `--install` le pose dans un cache utilisateur ({@link browserDependencyCache}),
 * hors du projet, dont le `package.json` et le verrou restent intacts.
 *
 * @param argv - la ligne de commande (`process.argv`).
 * @returns le code de sortie à rendre au shell.
 */
export async function runSeeCommand(argv: readonly string[]): Promise<number> {
  // Avant TOUT le reste : `--help` est une réponse, pas un chemin de page. Le
  // contrôle passe même hors d'une application — une page d'aide ne dépend pas
  // d'un décor, et la refuser ici renverrait l'erreur de décor à qui demandait
  // simplement ce que fait la commande.
  if (argv.includes("--help") || argv.includes("-h"))
    return printUsage(SEE_USAGE);
  const refused = seeUsageError(argv);
  if (refused !== null) return printUsageError(SEE_USAGE, refused);

  const root = findProjectRoot(process.cwd());
  if (!root) {
    process.stderr.write(
      "[nodefony] aucune application ici — `see` mesure l'écran d'une application " +
        "Nodefony, depuis sa racine (là où vit `nodefony.config.ts`).\n",
    );
    return 1;
  }

  const mode = pickMode(argv);
  const probe = locateBrowserProbe(root, mode);
  if (probe === null) {
    process.stderr.write(
      "[nodefony] le paquet qui porte le navigateur piloté n'est pas installé.\n" +
        "           npm i -D @nodefony/devkit\n",
    );
    return 1;
  }

  const { script, cache, missing } = probe;
  const installOnly = isInstallOnly(argv);
  if (missing.length) {
    if (!argv.includes("--install")) {
      process.stderr.write(
        `[nodefony] il manque ${missing.join(" et ")} pour ce mode.\n` +
          `           nodefony see --install   les pose hors du projet, dans ${cache}\n` +
          `           npm i -D ${missing.join(" ")}   si le projet doit les porter\n`,
      );
      return 1;
    }
    process.stdout.write(
      `[nodefony] installation hors du projet : ${missing.map(cachePackageName).join(" ")} → ${cache}\n`,
    );
    const status = installIntoCache(
      cache,
      missing,
      browserDependencyRanges(script),
    );
    if (status !== 0) return status;
  } else if (installOnly) {
    process.stdout.write(
      `[nodefony] rien à installer : la sonde du mode ${mode} trouve tout ce qu'elle charge.\n`,
    );
  }
  if (installOnly) return 0;

  // Le script est lancé par le Node COURANT, chemin absolu : aucun interpréteur
  // intermédiaire, donc rien à citer ni à échapper sur aucune plateforme. Le
  // cache lui est désigné : il ne le consulte qu'à défaut du paquet du projet.
  const run = spawnSync(process.execPath, [script, ...scriptArguments(argv)], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, [BROWSER_DEPS_ENV]: cache },
  });
  return run.status ?? 1;
}
