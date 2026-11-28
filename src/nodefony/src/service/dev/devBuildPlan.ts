/**
 * Plan de build du superviseur de développement : COMMENT rebâtir une sauvegarde
 * — les arguments de rolldown et de tsgo (`APP_DEV_BUILD_ARGS`,
 * `PACKAGE_DEV_BUILD_ARGS`, `PACKAGE_DECLARATIONS_ARGS`), quel workspace est
 * touché (`readWorkspaceInfo`), s'il peut se passer de turbo (`directBuildPlan`),
 * quel fichier lancer pour un binaire (`planBinInvocation`, `resolveLocalBin`) et
 * si le `dist/` de l'application est périmé (`isRootDistStale`).
 *
 * Décisions pures, sans état ni processus : `DevSupervisor.ts` les importe et les
 * RÉ-EXPORTE, donc tout consommateur existant garde son import.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { turboVerbosityArgs } from "./turboFreeze";

/**
 * Arguments du build de l'application en DÉVELOPPEMENT — le `rolldown -c` de
 * `npm run build`, plus `--sourcemap`.
 *
 * Le socle `nodefony/bundler` n'émet pas de sourcemaps par défaut : c'est le bon
 * défaut pour un build de production et pour les paquets publiés. Mais en
 * développement, le serveur exécute `dist/` : sans maps, une pile d'appels pointe
 * vers le `.js` compilé (lignes décalées) et un point d'arrêt posé dans le `.ts`
 * ne s'arrête jamais. Le drapeau CLI SURCHARGE la config, donc une application
 * déjà générée en profite sans toucher à son `rolldown.config.ts`, et le build de
 * production (`npm run build`) reste sans maps.
 */
export const APP_DEV_BUILD_ARGS: readonly string[] = Object.freeze([
  "-c",
  "rolldown.config.ts",
  "--sourcemap",
]);

/** Workspace du dépôt qui contient un fichier modifié. */
export interface IWorkspaceInfo {
  /** Nom npm du workspace (`@nodefony/test`). */
  name: string;
  /** Dossier absolu du workspace. */
  dir: string;
  /** Son script `build`, tel qu'écrit dans son `package.json`. */
  buildScript: string | undefined;
}

/** Build d'un paquet au gabarit standard : rolldown seul. */
const ROLLDOWN_BUILD = "rolldown -c rolldown.config.ts";
/** Build d'un paquet au gabarit standard : rolldown, puis ses déclarations. */
const ROLLDOWN_DECLARATIONS_BUILD = `${ROLLDOWN_BUILD} && tsgo -p tsconfig.declarations.json`;

/**
 * Binaires que le superviseur lance par leur FICHIER (sans le lanceur du
 * gestionnaire de paquets) → paquet qui les déclare. Ce sont des scripts Node :
 * `node <fichier>` les exécute sur les trois systèmes, sans shell.
 */
export const DIRECT_BINS: Readonly<Record<string, string>> = Object.freeze({
  rolldown: "rolldown",
  tsgo: "@typescript/native-preview",
  // Le lanceur de turbo est un script Node qui choisit le binaire natif de la
  // plateforme : `npm exec` coûtait ~0,46 s des ~0,7 s d'un build à cache
  // chaud, à chaque démarrage (#64).
  turbo: "turbo",
});

/** Comment lancer un binaire du projet — cf {@link planBinInvocation}. */
export interface IBinInvocation {
  /** Fichier du binaire, lancé sous `node` ; `null` → lanceur du gestionnaire. */
  readonly file: string | null;
  /** Arguments du binaire, options de journal de turbo comprises. */
  readonly args: readonly string[];
  /** Un `turbo run` : la garde de gel (#479) s'applique, QUELLE QUE SOIT la voie. */
  readonly turbo: boolean;
}

/**
 * Décide comment lancer le binaire `bin` : par son fichier quand
 * {@link DIRECT_BINS} le connaît et qu'il se résout, sinon par le lanceur.
 *
 * La garde de gel de turbo suit le BINAIRE, pas la voie : la porter sur une
 * seule branche la perdrait le jour où turbo change de voie.
 *
 * @param bin - nom du binaire (`turbo`, `rolldown`, `tsgo`).
 * @param args - arguments de la commande.
 * @param resolveFile - résout le fichier d'un binaire de {@link DIRECT_BINS}.
 * @param ci - valeur de `CI` : turbo y écrit son journal détaillé.
 * @returns le plan de lancement.
 */
export function planBinInvocation(
  bin: string,
  args: readonly string[],
  resolveFile: (pkg: string, bin: string) => string | null,
  ci: string | undefined,
): IBinInvocation {
  const turbo = bin === "turbo";
  // L'option de journal va AVANT la sous-commande : un `--` l'enverrait aux tâches.
  const binArgs = turbo ? [...turboVerbosityArgs(ci), ...args] : args;
  const owner = DIRECT_BINS[bin];
  const file = owner === undefined ? null : resolveFile(owner, bin);
  return { file, args: binArgs, turbo };
}

/** Arguments rolldown du gabarit standard, identiques au script `build`. */
export const PACKAGE_DEV_BUILD_ARGS: readonly string[] = Object.freeze([
  "-c",
  "rolldown.config.ts",
]);

/** Arguments tsgo qui régénèrent les déclarations d'un paquet. */
export const PACKAGE_DECLARATIONS_ARGS: readonly string[] = Object.freeze([
  "-p",
  "tsconfig.declarations.json",
]);

/**
 * Dit si un workspace peut être rebâti SANS turbo, en mode développement.
 *
 * Turbo coûte, pour une seule sauvegarde, son lanceur et le calcul des
 * empreintes de la clôture `^build` (~3,5 s mesurées, contre ~1,6 s pour les
 * deux étapes lancées directement). Un paquet dont le script `build` est
 * EXACTEMENT le gabarit standard rejoue ce script étape par étape — rolldown,
 * puis tsgo s'il y en a —, aux mêmes arguments : même sortie, même verdict.
 * Tout autre script (étape d'interface, types par un script npm…) garde
 * turbo : on ne devine pas ce qu'un build fait de plus.
 *
 * @param buildScript - le script `build` du `package.json` du workspace.
 * @returns `null` si le paquet garde turbo ; sinon si son script régénère
 *   aussi ses déclarations (`tsgo`).
 */
export function directBuildPlan(
  buildScript: string | undefined,
): { declarations: boolean } | null {
  if (buildScript === ROLLDOWN_BUILD) return { declarations: false };
  if (buildScript === ROLLDOWN_DECLARATIONS_BUILD) {
    return { declarations: true };
  }
  return null;
}

/**
 * Lit le workspace décrit par un `package.json` : son nom et son script
 * `build`.
 *
 * @param manifestPath - chemin du `package.json`.
 * @param dir - dossier du workspace.
 * @returns le workspace, ou `null` si le fichier est illisible ou sans nom.
 */
export function readWorkspaceInfo(
  manifestPath: string,
  dir: string,
): IWorkspaceInfo | null {
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return null;
  }
  if (typeof manifest !== "object" || manifest === null) return null;
  if (!("name" in manifest) || typeof manifest.name !== "string") return null;
  let buildScript: string | undefined;
  if (
    "scripts" in manifest &&
    typeof manifest.scripts === "object" &&
    manifest.scripts !== null &&
    "build" in manifest.scripts &&
    typeof manifest.scripts.build === "string"
  ) {
    buildScript = manifest.scripts.build;
  }
  return { name: manifest.name, dir, buildScript };
}

/**
 * Chemin du fichier qu'exécute le binaire `bin` du paquet `pkg`, tel que
 * Node le résout depuis `fromDir` — ou `null` s'il est introuvable.
 *
 * Lancer ce fichier par `node` évite le lanceur du gestionnaire de paquets
 * (`npm exec` coûte ~0,9 s par appel). Le chemin est celui que le gestionnaire
 * aurait exécuté : même résolution, même version.
 *
 * @param fromDir - dossier depuis lequel résoudre (celui du build).
 * @param pkg - paquet qui déclare le binaire (`rolldown`).
 * @param bin - nom du binaire dans son champ `bin`.
 * @returns le chemin absolu du fichier, ou `null`.
 */
export function resolveLocalBin(
  fromDir: string,
  pkg: string,
  bin: string = pkg,
): string | null {
  try {
    const require = createRequire(path.join(fromDir, "package.json"));
    const manifestPath = require.resolve(`${pkg}/package.json`);
    const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (typeof manifest !== "object" || manifest === null) return null;
    if (!("bin" in manifest)) return null;
    const field: unknown = manifest.bin;
    let relative: unknown = typeof field === "string" ? field : undefined;
    if (typeof field === "object" && field !== null) {
      for (const [name, value] of Object.entries(field)) {
        if (name === bin) relative = value;
      }
    }
    if (typeof relative !== "string") return null;
    const file = path.resolve(path.dirname(manifestPath), relative);
    return existsSync(file) ? file : null;
  } catch {
    return null;
  }
}

/**
 * `true` si le `dist/index.js` de l'application est absent, bâti pour la
 * production (sans sourcemaps), ou plus ancien qu'une de ses sources : fichiers
 * racine (`index.ts`, `nodefony.config.ts`, `env.ts`) et sources de l'app sous
 * `nodefony/` et `config/`.
 *
 * La règle vaut DANS le dépôt du framework comme dans une application
 * autonome : l'app racine du dépôt n'est pas un workspace turbo, `turbo run
 * build` ne la couvre donc pas. Restreinte aux trois fichiers racine, elle
 * laissait une config éditée serveur arrêté (`nodefony/config/security.ts`)
 * démarrer sur l'ancien `dist`, sans un mot. `modules/` n'y est PAS : un
 * module local est hors du bundle de l'app, sa fraîcheur se juge sur SON dist.
 * Une app est petite : la marche récursive coûte quelques stats, une fois, au
 * boot.
 *
 * @param cwd - la racine de l'application.
 * @returns `true` s'il faut rebâtir.
 */
export function isRootDistStale(cwd: string): boolean {
  const dist = path.join(cwd, "dist", "index.js");
  if (!existsSync(dist)) return true;
  // Un dist SANS maps vient de `npm run build` (production) : le dev le rebâtit,
  // sinon les piles d'appels restent sur le `.js` jusqu'à la première édition.
  if (!existsSync(`${dist}.map`)) return true;
  let distMtime: number;
  try {
    distMtime = statSync(dist).mtimeMs;
  } catch {
    return true;
  }
  const newer = (p: string): boolean => {
    try {
      return statSync(p).mtimeMs > distMtime;
    } catch {
      return false;
    }
  };
  if (
    ["index.ts", "nodefony.config.ts", "env.ts"].some((src) =>
      newer(path.join(cwd, src)),
    )
  ) {
    return true;
  }
  // `nodefony` porte `nodefony/config/` ; `config` racine n'est gardé que pour
  // l'existant.
  for (const dirName of ["nodefony", "config"]) {
    const dir = path.join(cwd, dirName);
    if (!existsSync(dir)) continue;
    try {
      for (const entry of readdirSync(dir, {
        withFileTypes: true,
        recursive: true,
      })) {
        if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
        if (newer(path.join(entry.parentPath, entry.name))) return true;
      }
    } catch {
      // dossier illisible → ne bloque pas la détection
    }
  }
  return false;
}
