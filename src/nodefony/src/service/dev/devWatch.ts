/**
 * Règles du watch du superviseur de développement : ce que le superviseur
 * surveille (`DEV_WATCH_PATHS`, `APP_MODULES_DIR`), ce qu'il ignore
 * (`isIgnoredWatchPath`, `shouldIgnoreWatchEntry`), ce qu'un changement impose de
 * reconstruire ou de relancer (`planStandaloneRebuild`, `needsServerRestart`) et
 * le watcher natif lui-même (`watchSources`).
 *
 * Fonctions pures et watcher injectable, sans état : `DevSupervisor.ts` les
 * importe et les RÉ-EXPORTE, donc tout consommateur existant garde son import.
 */

import { EventEmitter } from "node:events";
import { readdirSync, statSync, watch, type WatchEventType } from "node:fs";
import path from "node:path";

/** Dossier des modules locaux d'une application (`create module`). */
export const APP_MODULES_DIR = "modules";

/**
 * Ce que le superviseur surveille, relatif à la racine de l'application —
 * filtré à l'existence. `modules` : les modules locaux (`create module`), du
 * code SERVEUR comme le reste ; sans lui, les modifier ne rechargeait rien
 * (leur `frontend/` reste exclu, cf {@link isIgnoredWatchPath}). `config`
 * racine n'est gardé que pour les applications héritées de Nodefony 7.
 */
export const DEV_WATCH_PATHS: readonly string[] = Object.freeze([
  "src",
  "nodefony",
  "config",
  APP_MODULES_DIR,
  "index.ts",
  "nodefony.config.ts",
  "env.ts",
]);

/**
 * Le module local qui porte un fichier de l'application — `modules/<nom>` —,
 * ou `null` pour le code de l'application elle-même.
 *
 * Un module local est un WORKSPACE : l'application le charge par son nom, donc
 * par son `dist/`, et le laisse hors de son propre bundle (`externalDeps`).
 * Reconstruire l'application après une modification d'un module ne change donc
 * RIEN à ce qui s'exécute — c'est le module qu'il faut reconstruire.
 *
 * Fonction PURE (aucun accès disque) : testable sans superviseur.
 *
 * @param file - chemin relatif à la racine de l'application (n'importe quel séparateur).
 * @returns `modules/<nom>` en `/`, ou `null`.
 */
export function localModuleDirOf(file: string): string | null {
  const [head, name, ...rest] = file.split(/[/\\]/u).filter(Boolean);
  return head === APP_MODULES_DIR && name && rest.length > 0
    ? `${APP_MODULES_DIR}/${name}`
    : null;
}

/**
 * Ce qu'une série de fichiers modifiés impose de reconstruire, dans une
 * application SANS orchestrateur (`standalone`) : chaque module local touché,
 * puis l'application si son propre code a bougé.
 *
 * @param dirty - fichiers modifiés, relatifs à la racine de l'application.
 * @returns les modules à bâtir (triés, sans doublon) et si l'application l'est aussi.
 */
export function planStandaloneRebuild(dirty: readonly string[]): {
  modules: string[];
  app: boolean;
} {
  const modules = new Set<string>();
  let app = false;
  for (const file of dirty) {
    const dir = localModuleDirOf(file);
    if (dir === null) app = true;
    else modules.add(dir);
  }
  // Rien d'identifiable : on retombe sur le build de l'application, le geste
  // historique — mieux vaut un build de trop qu'un serveur relancé sur un dist
  // inchangé.
  if (modules.size === 0) app = true;
  return { modules: [...modules].sort(), app };
}

/**
 * Racine des sources NAVIGATEUR du cœur, relative au paquet `nodefony` — la
 * même que l'`include` de `src/nodefony/tsconfigClient.json` (un test compare
 * les deux). Ce code part dans `dist/client`, que Vite sert à la page ; le
 * serveur ne le charge jamais (un test le garde : aucun import serveur n'y
 * entre, sauf de type).
 */
export const CORE_BROWSER_SOURCE_ROOT = "src/client";

/** Un chemin NORMALISÉ (`/`) qui passe par la racine navigateur du paquet `nodefony`. */
const CORE_BROWSER_SOURCE = new RegExp(
  `(^|/)nodefony/${CORE_BROWSER_SOURCE_ROOT}/`,
  "u",
);

/**
 * Ce fichier est-il du code navigateur SEUL du cœur (`nodefony/src/client/…`) ?
 *
 * Normalisé AVANT de filtrer (les deux séparateurs) : un chemin Windows
 * `src\nodefony\src\client\x.ts` est reconnu comme son équivalent POSIX.
 *
 * @param p - chemin du fichier modifié, relatif ou absolu.
 * @returns `true` si le serveur n'en charge rien.
 */
export function isBrowserOnlySource(p: string): boolean {
  const n = p.replaceAll("\\", "/");
  return CORE_BROWSER_SOURCE.test(n) && !n.includes("/tests/");
}

/**
 * Faut-il REMPLACER le serveur après le build de ces fichiers ?
 *
 * Non quand ils sont TOUS du code navigateur du cœur : le build régénère
 * `dist/client`, Vite recharge la page, le serveur et ses sockets restent
 * debout — un redémarrage coupait la connexion de chaque page ouverte et
 * remettait à zéro la présence de ses canaux, pour rien. Oui dans tous les
 * autres cas, et sur une liste vide (le geste historique).
 *
 * @param files - fichiers modifiés depuis le cycle précédent.
 * @returns `true` si le serveur doit être relancé.
 */
export function needsServerRestart(files: readonly string[]): boolean {
  if (files.length === 0) return true;
  for (const f of files) if (!isBrowserOnlySource(f)) return true;
  return false;
}

/**
 * Ce chemin doit-il être IGNORÉ par le watch des sources backend ?
 *
 * Le superviseur ne surveille que le **serveur** : les sources client ont leur
 * propre boucle (HMR Vite), les artefacts (`dist`) sont produits par le build, et
 * les tests ne font pas partie du runtime.
 *
 * ⚠️ Le piège que cette fonction referme : « frontend » est un RÔLE (le dossier
 * des sources SPA d'un module : `studio/frontend/`, `modules/x/frontend/`) **et**
 * un NOM DE PAQUET (`@nodefony/frontend`, le builder Vite — qui est du code
 * SERVEUR). Ignorer tout segment nommé `frontend` rendait le watch AVEUGLE sur
 * tout ce paquet : on l'éditait, il ne se passait rien, jamais. On n'exclut donc
 * le dossier `frontend` que lorsqu'il n'est PAS le paquet `@nodefony/frontend`.
 *
 * Fonction PURE (pas de fs) → testable sans watcher ni serveur.
 *
 * @param p - chemin du fichier ou dossier (relatif au projet, ou absolu).
 * @param isFile - `true` si l'entrée est un fichier (un non-`.ts` est alors ignoré).
 */
export function isIgnoredWatchPath(p: string, isFile = false): boolean {
  // En tête : le cas le plus fréquent d'une rafale (`.js`/`.map` d'un build), sans regex.
  if (isFile && !p.endsWith(".ts")) return true;
  if (IGNORED_WATCH_DIR.test(p)) return true;
  if (CLIENT_SOURCES_DIR.test(p)) return true;
  return TEST_SOURCE_FILE.test(p);
}

/**
 * Artefacts (`node_modules`, `dist`, `.git`), tests, et dossiers de TRAVAIL
 * (`tmp`, `var`) : réécrits en permanence par le runtime et les suites de tests,
 * ils ne contiennent aucune source. Les scanner n'apporte rien et coûte un
 * crash : sous Windows, lire un dossier en train d'être supprimé rend `EBUSY`.
 */
const IGNORED_WATCH_DIR =
  /(^|[/\\])(node_modules|dist|\.git|tests|tmp|var)([/\\]|$)/;
/** Sources client d'un module (HMR Vite) — mais PAS le paquet `@nodefony/frontend`. */
const CLIENT_SOURCES_DIR = /(^|[/\\])(?<!@nodefony[/\\])frontend([/\\]|$)/;
const TEST_SOURCE_FILE = /\.(test|spec)\.ts$/;

/**
 * Applique {@link isIgnoredWatchPath} à une entrée relative au projet ou absolue —
 * la règle doit tenir dans les deux formes.
 *
 * ⚠️ Le piège que cette fonction referme : les segments qui désignent un dossier de
 * travail (`tmp`, `var`) sont des noms ORDINAIRES ailleurs. Sur macOS, `TMPDIR` vaut
 * `/var/folders/…` — une application lancée depuis un dossier temporaire (ce que font
 * nos propres bancs de scaffold) verrait donc CHAQUE entrée rejetée, et le watch
 * deviendrait aveugle sans un mot. La règle ne vaut que **dans** le projet : on
 * relativise au répertoire du projet AVANT de filtrer.
 *
 * @param cwd - racine du projet surveillé.
 * @param p - chemin fourni par le watcher (absolu ou déjà relatif).
 * @param isFile - `true` si l'entrée est un fichier.
 */
export function shouldIgnoreWatchEntry(
  cwd: string,
  p: string,
  isFile = false,
): boolean {
  // Le verdict d'un fichier non-`.ts` ne dépend pas de la forme du chemin.
  if (isFile && !p.endsWith(".ts")) return true;
  // Relatif (le watcher) : `normalize` suffit — c'est ce que rendrait
  // `relative(cwd, resolve(cwd, p))`, sans résoudre ni relativiser.
  const relative = path.isAbsolute(p)
    ? path.relative(cwd, p)
    : path.normalize(p);
  // Hors du projet (`..`) : rien à dire, on laisse les autres règles trancher.
  return isIgnoredWatchPath(relative.startsWith("..") ? p : relative, isFile);
}

/**
 * Rend une erreur du watcher NON FATALE : la signale et poursuit la surveillance.
 *
 * Le watch est un **capteur**, pas une garantie : un dossier qui disparaît pendant
 * son scan, un lien symbolique cassé, une permission refusée sont des faits du
 * système de fichiers, pas des fautes du superviseur. Sans écouteur `error`, Node
 * convertit l'événement en exception non rattrapée — et le serveur de développement
 * entier meurt d'un incident d'observation.
 *
 * Vécu en intégration continue : la suite de tests supprimait
 * `src/nodefony/tmp/copied` pendant qu'un serveur détaché tournait ; le parcours
 * rendait `EBUSY` et le process sortait en 1. Le garde en fait un avertissement, et
 * {@link isIgnoredWatchPath} évite d'abord de DESCENDRE dans les dossiers de travail.
 *
 * Le prix d'une erreur avalée est réel — le watch peut avoir perdu une branche —
 * donc on la DIT : un rechargement qui ne part plus sans un mot est un mystère.
 *
 * @param watcher - l'émetteur à protéger ({@link watchSources} en production).
 * @param log - reçoit le message à journaliser.
 */
export function attachWatcherErrorGuard(
  watcher: EventEmitter,
  log: (message: string) => void,
): void {
  watcher.on("error", (error: unknown) => {
    // Un émetteur peut rejeter n'importe quoi, `undefined` compris : chaque champ
    // se CONSTATE au lieu de se supposer.
    const fields: object =
      typeof error === "object" && error !== null ? error : {};
    const code =
      "code" in fields && typeof fields.code === "string" && fields.code !== ""
        ? `${fields.code} `
        : "";
    const where =
      "path" in fields && typeof fields.path === "string" && fields.path !== ""
        ? ` sur ${fields.path}`
        : "";
    const message =
      "message" in fields && typeof fields.message === "string"
        ? fields.message
        : String(error);
    log(`watch : ${code}${message}${where} — ignoré, surveillance maintenue`);
  });
}

/** Surveillance des sources rendue par {@link watchSources}. */
export interface ISourceWatcher extends EventEmitter {
  /** Ferme tous les watchers sous-jacents. Idempotent. */
  close(): void;
}

/** Ce que {@link watchSources} attend d'un watcher ouvert. */
export interface IWatchHandle {
  on(event: "error", listener: (error: Error) => void): unknown;
  close(): void;
}

/**
 * Signature de `fs.watch` réduite à ce que {@link watchSources} utilise —
 * injectable pour éprouver ce que le disque local ne reproduit pas (un Node
 * sans l'option `ignore`, une ouverture qui lève).
 */
export type WatchFunction = (
  target: string,
  options: { recursive: boolean; ignore?: (filename: string) => boolean },
  listener: (event: WatchEventType, filename: string | null) => void,
) => IWatchHandle;

/**
 * Surveille les sources backend avec le `fs.watch` de Node, sans dépendance :
 * chaque dossier en récursif, les fichiers isolés par leur dossier parent.
 *
 * Un fichier isolé (`index.ts`, `nodefony.config.ts`…) se surveille par son
 * DOSSIER : un éditeur qui enregistre par renommage (écriture atomique) remplace
 * le fichier, et un watch posé sur l'ancien fichier deviendrait sourd sans un mot.
 *
 * {@link shouldIgnoreWatchEntry} s'applique deux fois. En option `ignore`, il
 * ÉLAGUE le parcours là où Node le fait lui-même dossier par dossier (Linux) :
 * `node_modules` et les dossiers de travail ne sont jamais lus. Sur l'événement,
 * il fait FOI : `ignore` n'existe que depuis Node 24.14, un Node plus ancien
 * l'ignore sans un mot — le parcours est alors plus large, le résultat identique.
 *
 * Les erreurs de chaque watcher, y compris celles levées à l'ouverture, sont
 * relayées en `error` sur l'émetteur rendu, au tick suivant : le brancher à
 * {@link attachWatcherErrorGuard} dans le même tick.
 *
 * @param cwd - racine du projet.
 * @param entries - dossiers et fichiers à surveiller, relatifs à `cwd`.
 * @param onChange - reçoit chaque fichier `.ts` modifié, relatif à `cwd`.
 * @param watchFn - l'ouverture d'un watcher ; `fs.watch` hors tests.
 * @returns l'émetteur des erreurs, qui ferme la surveillance par `close()`.
 */
export function watchSources(
  cwd: string,
  entries: readonly string[],
  onChange: (file: string) => void,
  watchFn: WatchFunction = watch,
): ISourceWatcher {
  const watchers: IWatchHandle[] = [];
  const hub: ISourceWatcher = Object.assign(new EventEmitter(), {
    close(): void {
      for (const w of watchers.splice(0)) w.close();
    },
  });
  const open = (
    target: string,
    recursive: boolean,
    listener: (filename: string | null) => void,
    ignore?: (filename: string) => boolean,
  ): void => {
    try {
      const w = watchFn(
        path.resolve(cwd, target),
        ignore ? { recursive, ignore } : { recursive },
        (_event, filename) => listener(filename),
      );
      w.on("error", (error: unknown) => hub.emit("error", error));
      watchers.push(w);
    } catch (error) {
      process.nextTick(() => hub.emit("error", error));
    }
  };
  // Fichiers isolés, regroupés par dossier parent.
  const files = new Map<string, Set<string>>();
  for (const entry of entries) {
    let isDir: boolean;
    try {
      isDir = statSync(path.resolve(cwd, entry)).isDirectory();
    } catch (error) {
      process.nextTick(() => hub.emit("error", error));
      continue;
    }
    if (isDir) {
      open(
        entry,
        true,
        (filename) => {
          if (!filename) return;
          const file = path.join(entry, filename);
          if (!shouldIgnoreWatchEntry(cwd, file, true)) onChange(file);
        },
        (filename) => shouldIgnoreWatchEntry(cwd, path.join(entry, filename)),
      );
      continue;
    }
    const dir = path.dirname(entry);
    let names = files.get(dir);
    if (names === undefined) files.set(dir, (names = new Set()));
    names.add(path.basename(entry));
  }
  for (const [dir, names] of files) {
    open(dir, false, (filename) => {
      if (filename && names.has(filename)) onChange(path.join(dir, filename));
    });
  }
  return hub;
}

/**
 * `true` si un fichier source SURVEILLÉ de `dir` (mêmes exclusions que le
 * watch, cf {@link shouldIgnoreWatchEntry}) est plus récent que `since`.
 *
 * @param cwd - racine du projet, à laquelle les exclusions se rapportent.
 * @param dir - dossier à parcourir.
 * @param since - instant de référence (`mtimeMs` du `dist`).
 * @returns `true` dès le premier fichier plus récent.
 * @throws Si un dossier est illisible — l’appelant décide.
 */
export function hasWatchedSourceNewerThan(
  cwd: string,
  dir: string,
  since: number,
): boolean {
  // Pile explicite : un dossier ignoré (`node_modules`, `dist`, `frontend`…)
  // n'est jamais LU — une lecture récursive les matérialisait avant de filtrer.
  const pending = [dir];
  let current: string | undefined;
  while ((current = pending.pop()) !== undefined) {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const p = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!shouldIgnoreWatchEntry(cwd, p)) pending.push(p);
      } else if (
        entry.isFile() &&
        !shouldIgnoreWatchEntry(cwd, p, true) &&
        statSync(p).mtimeMs > since
      ) {
        return true;
      }
    }
  }
  return false;
}
