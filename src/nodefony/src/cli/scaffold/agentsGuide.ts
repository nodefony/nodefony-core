/**
 * Le bloc du framework dans `AGENTS.md` : rendu, régénération bornée entre ses
 * marqueurs, et jugement de fraîcheur (`agentsGuideChanges`).
 *
 * Séparé du moteur de génération (`engine.ts`) parce que `doctor` en a besoin
 * à CHAQUE lancement du CLI — `checkFreshness` juge le bloc — et que le moteur
 * entier n'a rien à faire dans un serveur (#1290). `engine.ts` réexporte ces
 * noms : une règle, une implémentation, deux chemins d'import.
 */
import { ETA_OPTIONS } from "./etaOptions";
import { Eta } from "eta";
import { FRONTEND_CHOICES, type TFrontendChoice } from "./spec";
import { FRONTEND_PARAMS } from "./frontendParams";
import { ScaffoldWriter } from "./writer";
import { dependencyNames, readPackageManifest } from "./packageManifest";
import { findPackageRoot } from "./packageRoot";
import { listTargets, readRootManifest } from "./targets";
import path from "node:path";
import { pointeursInstructions } from "../agentTargets";
import { readFileSync } from "node:fs";
import { resolveModuleLayout } from "./moduleLayout";

/**
 * Index des démos, à la racine du module de la démo : sa présence fait
 * renvoyer la porte `AGENTS.md` de l'application vers lui.
 */
const DEMO_INDEX_FILE = "demos.ts";

/** Marqueurs du bloc que le framework possède dans `AGENTS.md`. */
const NODEFONY_BLOCK_START = "<!-- nodefony:start -->";
const NODEFONY_BLOCK_END = "<!-- nodefony:end -->";

/**
 * Marqueurs de l'ANCIENNE zone préservée — lus, jamais écrits.
 *
 * Avant le découpage, `AGENTS.md` était réécrit en entier et seule cette zone
 * survivait. Les applications déjà en service en portent une, avec dedans les
 * seules lignes que leur auteur pouvait écrire sans être écrasé.
 */
const APP_NOTES_LEGACY_START = "<!-- app-notes:start -->";
const APP_NOTES_LEGACY_END = "<!-- app-notes:end -->";

/**
 * Sauve les notes d'une application NÉE AVANT le découpage.
 *
 * Sans ce passage, la première régénération d'une application existante
 * écraserait son `AGENTS.md` entier — et avec lui la zone `app-notes`, c'est-à-dire
 * précisément ce que l'ancien contrat promettait de préserver. Le découpage
 * rend la page à l'utilisateur ; il ne peut pas la lui rendre vide.
 *
 * Les notes reprises sont posées APRÈS le bloc du framework, là où vit désormais
 * la zone libre — et un en-tête les signale, pour que leur auteur comprenne d'où
 * elles viennent plutôt que de les croire écrites par lui au mauvais endroit.
 *
 * @param previous - l'`AGENTS.md` existant, sans marqueurs `nodefony:`.
 * @param next - le rendu neuf.
 * @returns le rendu neuf, suivi des notes reprises s'il y en avait.
 */
function migrateLegacyAppNotes(previous: string, next: string): string {
  const debut = previous.indexOf(APP_NOTES_LEGACY_START);
  const fin = previous.indexOf(APP_NOTES_LEGACY_END);
  if (debut === -1 || fin === -1 || fin < debut) {
    return next;
  }
  const notes = previous
    .slice(debut + APP_NOTES_LEGACY_START.length, fin)
    .trim();
  // Une zone jamais remplie ne vaut pas la peine d'être annoncée : la reprendre
  // poserait un en-tête de migration au-dessus de rien.
  if (notes === "") {
    return next;
  }
  return `${next.trimEnd()}\n\n## Notes reprises de la version précédente\n\n${notes}\n`;
}

/**
 * Réinjecte le bloc du framework dans l'`AGENTS.md` EXISTANT de l'utilisateur.
 *
 * C'est l'inverse exact du contrat précédent, et c'est le sujet entier du
 * découpage : `AGENTS.md` à la racine d'une application est le fichier de
 * CETTE application — ses conventions, son domaine, ses règles d'équipe. Le
 * framework n'y possède qu'un bloc délimité ; tout le reste appartient à
 * l'utilisateur et n'est JAMAIS réécrit. Auparavant le rendu écrasait le
 * fichier entier et ne sauvait qu'une zone de 430 octets — l'aveu que
 * l'utilisateur avait besoin de place, et qu'on lui en concédait 0,6 %.
 *
 * Marqueurs absents du fichier existant (application née avant le découpage,
 * ou fichier retravaillé à la main) → le rendu neuf part tel quel : c'est la
 * migration, et elle ne peut pas deviner où l'utilisateur voulait son bloc.
 *
 * @param previous - le fichier tel qu'il est sur le disque.
 * @param next - le rendu neuf, qui porte les deux marqueurs.
 * @returns le fichier de l'utilisateur, son seul bloc framework remplacé.
 */
function replaceFrameworkBlock(previous: string, next: string): string {
  const debut = previous.indexOf(NODEFONY_BLOCK_START);
  const fin = previous.indexOf(NODEFONY_BLOCK_END);
  if (debut === -1 || fin === -1 || fin < debut) {
    return migrateLegacyAppNotes(previous, next);
  }
  const ns = next.indexOf(NODEFONY_BLOCK_START);
  const ne = next.indexOf(NODEFONY_BLOCK_END);
  if (ns === -1 || ne === -1 || ne < ns) {
    return next;
  }
  const freshBlock = next.slice(ns, ne + NODEFONY_BLOCK_END.length);
  return (
    previous.slice(0, debut) +
    freshBlock +
    previous.slice(fin + NODEFONY_BLOCK_END.length)
  );
}

/**
 * Un chemin DÉCLARÉ en `/` ramené à la grammaire de la plateforme.
 *
 * Certains chemins du scaffold sont écrits en `/` à leur source, et c'est
 * juste : `.github/copilot-instructions.md` est un nom que la documentation de
 * l'éditeur fixe, et `.agents/skills/` est cité dans `AGENTS.md`, que des agents
 * lisent. Ce sont des chemins qui VOYAGENT.
 *
 * La liste des fichiers écrits, elle, ne voyage pas : elle est comparée à des
 * chemins que le disque a rendus, et affichée à quelqu'un qui va les ouvrir.
 * Tout le reste y arrive par `path.join`, donc en natif. Les deux grammaires se
 * confondent sous Linux et se séparent sous Windows — c'est exactement ainsi
 * que le plan du `dry-run` a cessé de correspondre à ce qu'il écrivait, sur les
 * seuls exécuteurs Windows, pendant que les autres restaient verts.
 *
 * La grammaire est un PARAMÈTRE pour que la règle s'éprouve sans machine
 * Windows : `path.win32` la rend observable depuis n'importe quel poste.
 *
 * @param published - le chemin tel qu'il est déclaré, en `/`.
 * @param grammar - la grammaire de chemins à appliquer (défaut : la plateforme).
 * @returns le même chemin, composé avec le séparateur de cette grammaire.
 */
export function toNativeRelativePath(
  published: string,
  grammar: typeof path = path,
): string {
  return grammar.join(...published.split("/"));
}

/** Ce que le template `AGENTS.md` de l'app a besoin de savoir du projet. */
interface IAgentsData {
  appName: string;
  nodefonyVersion: string;
  hasSecurity: boolean;
  hasOrm: boolean;
  /**
   * L'ORM écrit-il des migrations ? Vrai pour Drizzle, faux pour Mongoose :
   * une base de documents n'a pas de schéma à migrer, et un agent qu'on
   * envoie vers `orm:generate` y cherche une commande qui ne s'applique pas.
   */
  hasMigrations: boolean;
  hasRealtime: boolean;
  hasStudio: boolean;
  front: boolean;
  /**
   * Moteur front du projet, ou `null` s'il n'en a aucun.
   *
   * Décide de la porte cliente NOMMÉE dans le guide — `nodefony/svelte` pour
   * une application Svelte, jamais la liaison d'un autre moteur : un agent qui
   * lit un exemple React dans une application Svelte réécrit un client
   * WebSocket à la main.
   */
  clientEngine: Exclude<TFrontendChoice, "none"> | null;
  /**
   * `deploy/migrate-job.yaml` est-il là ? Se CONSTATE (le fichier), ne se
   * déduit pas d'un choix : un agent qu'on envoie vers une recette absente
   * cherche pendant que l'application, elle, n'a rien à migrer (sqlite).
   */
  hasMigrateRecipe: boolean;
  /**
   * Modules du projet (`modules/*`), chemin relatif à la racine.
   * `demoIndex` : le module porte un index de démos (`demos.ts`) — CONSTATÉ
   * sur le disque, pour que `doctor` et la régénération rendent la même porte.
   */
  modules: { name: string; dir: string; demoIndex: boolean }[];
  /**
   * Clés des agents que l'utilisateur a CHOISIS — et rien qu'eux.
   *
   * Décide des fichiers-pointeurs posés à la racine. Une liste vide n'en pose
   * aucun, et c'est le cas de la RÉGÉNÉRATION (`create module`) : elle décrit
   * l'inventaire du projet, elle n'a pas à deviner quels agents on utilise
   * aujourd'hui. Les pointeurs déjà présents restent — ils ne sont jamais
   * réécrits (cf plus bas : « n'est écrit que s'il MANQUE »).
   */
  agents: readonly string[];
}

/**
 * Rend `AGENTS.md` et le pointeur `CLAUDE.md`.
 *
 * Appelé par `create app` ET re-appelé par les scaffolds in-project qui
 * changent l'inventaire décrit (`create module`) : régénération BORNÉE.
 * **`AGENTS.md` appartient à l'application** — seul le bloc entre marqueurs est
 * remplacé (cf {@link replaceFrameworkBlock}), le reste de la page est celui de
 * l'utilisateur.
 *
 * La porte tient son budget (~20 Ko, sous le plafond de 32 KiB que Codex
 * applique en tronquant SANS le dire) parce qu'elle ne porte QUE ce qui est
 * propre à cette application. Tout le savoir-faire du framework vit dans les
 * skills que les paquets livrent (`node_modules/@nodefony/devkit/skills/`) et
 * que `ai:sync` pointe dans `.agents/skills/` : ils suivent la version
 * installée, quand une page copiée dans le projet se fige au jour de sa
 * création.
 *
 * `CLAUDE.md` n'est écrit QUE s'il n'existe pas : c'est un pointeur d'une
 * ligne, et un `CLAUDE.md` remplacé par l'utilisateur lui appartient.
 */
export function renderProjectAgents(
  eta: Eta,
  packageRoot: string,
  projectRoot: string,
  data: IAgentsData,
  written: string[],
  writer: ScaffoldWriter,
): void {
  // Le dossier des gabarits s'appelle `agent-instructions/` et NON `agents/` :
  // il ne produit aucun dossier de ce nom dans l'application. Ce qu'il rend est
  // une PORTE (`AGENTS.md`), des POINTEURS aux emplacements que chaque outil
  // fixe, et des fragments injectés dans la porte — rien d'autre n'atterrit à la
  // racine de l'utilisateur. Un dossier de gabarits qui porte le nom de ce qu'il
  // ne pose plus fait chercher, dans une application, quelque chose qui n'y est
  // pas.
  const tplDir = path.join(
    packageRoot,
    "templates",
    "app",
    "agent-instructions",
  );
  const agentsPath = path.join(projectRoot, "AGENTS.md");
  // La porte cliente du moteur CHOISI, et son exemple. Le fragment est du
  // markdown pur (pas un `.tpl`) : il entre tel quel, et le contrôle de tag
  // résiduel juste en dessous reste vrai. Le fichier manquant lève ici —
  // ajouter un moteur à `FRONTEND_PARAMS` sans son exemple ne passe pas.
  const client =
    data.clientEngine === null
      ? null
      : {
          ...FRONTEND_PARAMS[data.clientEngine].client,
          snippet: readFileSync(
            path.join(tplDir, "client", `${data.clientEngine}.md`),
            "utf8",
          ).trimEnd(),
        };
  // Les moteurs que `--frontend` ACCEPTE, dérivés de la spec. La porte les
  // citait de mémoire (« React/Vue/Angular ») : Svelte y manquait depuis son
  // ajout, et rien ne l'avait dit — une liste recopiée survit toujours à
  // l'ajout qu'elle devait annoncer.
  // Les barres sont ÉCHAPPÉES : la porte est un tableau markdown, où un `|` nu
  // dans une cellule ouvre une colonne — et c'est déjà la forme des deux
  // lignes voisines (`--kind hello\|rest\|…`), qu'il ne faut pas contredire.
  const frontendEngines = FRONTEND_CHOICES.filter((c) => c !== "none").join(
    "\\|",
  );
  let rendered = eta.renderString(
    readFileSync(path.join(tplDir, "AGENTS.md.tpl"), "utf8"),
    { ...data, client, frontendEngines },
  );
  if (rendered.includes("<%")) {
    throw new Error("tag eta résiduel dans AGENTS.md");
  }
  if (writer.exists(agentsPath)) {
    rendered = replaceFrameworkBlock(writer.read(agentsPath), rendered);
  }
  writer.write(agentsPath, rendered);
  written.push("AGENTS.md");
  // Un pointeur par DIALECTE — dérivé de la table des agents, jamais listé à la
  // main : deux d'entre eux n'ouvrent QUE le fichier à leur nom et ne verraient
  // jamais l'`AGENTS.md` qu'on vient d'écrire (constaté au source de chacun, cf
  // `IAgentTarget.instructions`). Chaque pointeur n'est écrit que s'il MANQUE :
  // celui qu'un développeur a remplacé lui appartient.
  const template = readFileSync(path.join(tplDir, "POINTEUR.md.tpl"), "utf8");
  for (const { file, agents } of pointeursInstructions(data.agents)) {
    const target = path.join(projectRoot, file);
    if (writer.exists(target)) continue;
    const pointer = eta.renderString(template, {
      ...(data as unknown as Record<string, unknown>),
      pointeur: file,
      agents: agents.join(" et "),
    });
    writer.write(target, pointer);
    // `file` est déclaré en `/` (`.github/copilot-instructions.md` est un nom
    // que l'éditeur fixe) : il s'OUVRE tel quel, Node acceptant les deux
    // séparateurs, mais il s'INSCRIT en natif — la liste doit avoir une seule
    // grammaire, sans quoi elle ne correspond plus à ce que le disque rend.
    written.push(toNativeRelativePath(file));
  }
}

/** Un moteur front proposé par `--frontend`. */
export type TFrontendEngine = Exclude<TFrontendChoice, "none">;

/** Le moteur front d'une application, et ce qui a permis de le constater. */
export interface IFrontendEngineDetection {
  /**
   * Le moteur dont la porte nomme la liaison, ou `null` : aucun moteur, ou
   * plusieurs sans preuve qui départage ({@link unresolved}).
   */
  readonly engine: TFrontendEngine | null;
  /** Les moteurs dont le paquet figure dans les dépendances. */
  readonly candidates: readonly TFrontendEngine[];
  /**
   * Plusieurs moteurs possibles, et ni leur greffon Vite ni la porte existante
   * ne disent lequel l'application construit : aucune liaison n'est nommée
   * plutôt qu'une liaison devinée.
   */
  readonly unresolved: boolean;
}

/** Le bloc framework d'une porte `AGENTS.md`, ou `null` sans ses marqueurs. */
function frameworkBlockOf(agents: string): string | null {
  const start = agents.indexOf(NODEFONY_BLOCK_START);
  const end = agents.indexOf(NODEFONY_BLOCK_END);
  return start === -1 || end < start ? null : agents.slice(start, end);
}

/**
 * Les moteurs front dont un bloc framework nomme la liaison cliente
 * (`` `nodefony/<moteur>` ``) — la seule trace écrite du moteur choisi.
 *
 * @param block - bloc framework d'`AGENTS.md` (cf {@link frameworkBlockOf}).
 * @param pool - moteurs à chercher.
 * @returns ceux que le bloc nomme, dans l'ordre de `pool`.
 */
function enginesNamedIn(
  block: string,
  pool: readonly TFrontendEngine[],
): TFrontendEngine[] {
  return pool.filter((engine) =>
    block.includes(`\`${FRONTEND_PARAMS[engine].client.subpath}\``),
  );
}

/** Ce qu'un bloc framework d'`AGENTS.md` dit de l'application, relu dans son texte. */
interface IAgentsBlockFacts {
  /** Moteur front dont le bloc nomme la liaison, ou `null`. */
  readonly engine: TFrontendEngine | null;
  /** Modules de l'application que le bloc liste. */
  readonly modules: ReadonlySet<string>;
  /** Paquets `@nodefony/*` dont le bloc pointe la documentation : les briques installées. */
  readonly docs: ReadonlySet<string>;
}

/** Ligne de module du gabarit : `- \`modules/blog/\` — \`blog\``. */
const AGENTS_MODULE_LINE = /^- `[^`]+\/` — `([^`]+)`/gmu;
/** Pointeur de documentation d'une brique : `node_modules/@nodefony/<paquet>/docs/`. */
const AGENTS_DOCS_POINTER = /node_modules\/(@nodefony\/[a-z0-9-]+)\/docs\//gu;

/**
 * Relit dans le TEXTE d'un bloc ce qui le fait varier d'une application à
 * l'autre : moteur front, modules, briques. Le même extracteur lit l'ancien
 * bloc et le nouveau — on compare ce que chacun affirme, jamais un texte à des
 * entrées de rendu.
 */
function agentsBlockFacts(block: string): IAgentsBlockFacts {
  const engines = enginesNamedIn(
    block,
    FRONTEND_CHOICES.filter((c): c is TFrontendEngine => c !== "none"),
  );
  return {
    engine: engines.length === 1 ? (engines[0] ?? null) : null,
    modules: new Set(
      Array.from(block.matchAll(AGENTS_MODULE_LINE), (m) => m[1] ?? ""),
    ),
    docs: new Set(
      Array.from(block.matchAll(AGENTS_DOCS_POINTER), (m) => m[1] ?? ""),
    ),
  };
}

/** `+ a, − b` : ce qu'une liste gagne et perd. */
function setDelta(
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
): string | null {
  const parts = [
    ...[...after].filter((x) => !before.has(x)).map((x) => `+ ${x}`),
    ...[...before].filter((x) => !after.has(x)).map((x) => `− ${x}`),
  ];
  return parts.length === 0 ? null : parts.join(", ");
}

/**
 * Nomme ce qui distingue deux versions de l'`AGENTS.md` d'une application,
 * avant → après : moteur front, modules, briques. Vide quand l'inventaire est
 * le même — c'est alors le texte rendu par le framework qui a changé.
 *
 * @param before - `AGENTS.md` tel qu'il est sur le disque.
 * @param after - `AGENTS.md` tel que la version installée le rend.
 * @returns un élément par différence, lisible tel quel (« moteur front : svelte → react »).
 */
export function describeAgentsGuideChanges(
  before: string,
  after: string,
): string[] {
  const oldBlock = frameworkBlockOf(before);
  const newBlock = frameworkBlockOf(after);
  if (oldBlock === null || newBlock === null) {
    return [
      "bloc framework absent ou sans ses marqueurs : il sera posé en entier",
    ];
  }
  const a = agentsBlockFacts(oldBlock);
  const b = agentsBlockFacts(newBlock);
  const changes: string[] = [];
  if (a.engine !== b.engine) {
    changes.push(
      `moteur front : ${a.engine ?? "aucun"} → ${b.engine ?? "aucun"}`,
    );
  }
  const modules = setDelta(a.modules, b.modules);
  if (modules !== null) changes.push(`modules : ${modules}`);
  const docs = setDelta(a.docs, b.docs);
  if (docs !== null) changes.push(`briques : ${docs}`);
  return changes;
}

/**
 * Le moteur front d'une application, CONSTATÉ — jamais un choix que personne
 * n'a redonné : la régénération d'`AGENTS.md` ne rejoue aucune question.
 *
 * Trois preuves, de la plus forte à la plus faible :
 * 1. le seul moteur dont le paquet ({@link IFrontendClientPort.marker}) est
 *    présent ;
 * 2. parmi plusieurs, le seul dont le greffon Vite
 *    ({@link IFrontendClientPort.compiler}) l'est aussi — un paquet peut servir
 *    un banc, un greffon ne sert qu'à construire ;
 * 3. sinon, le moteur dont la porte existante nomme déjà la liaison : c'est
 *    l'état écrit à la naissance de l'application, ou par `create front`.
 *
 * Sans aucune, rien n'est deviné. Prendre le premier dans un ordre fixe
 * (React avant Svelte) réécrivait la porte d'une application Svelte vers
 * `nodefony/react` pour un `react` installé en banc d'essai (#1129).
 *
 * @param deps - paquets que l'application atteint (prod ET dev confondues :
 *   un moteur front est une devDependency, compilé au build).
 * @param agents - contenu actuel d'`AGENTS.md`, ou `null`.
 * @returns le moteur, les moteurs en concurrence, et si rien ne départageait.
 */
export function detectFrontendEngine(
  deps: ReadonlySet<string>,
  agents: string | null = null,
): IFrontendEngineDetection {
  const candidates: TFrontendEngine[] = [];
  for (const engine of FRONTEND_CHOICES) {
    if (engine !== "none" && deps.has(FRONTEND_PARAMS[engine].client.marker)) {
      candidates.push(engine);
    }
  }
  if (candidates.length <= 1) {
    return { engine: candidates[0] ?? null, candidates, unresolved: false };
  }
  const compiled = candidates.filter((engine) =>
    deps.has(FRONTEND_PARAMS[engine].client.compiler),
  );
  if (compiled.length === 1) {
    return { engine: compiled[0] ?? null, candidates, unresolved: false };
  }
  const pool = compiled.length > 1 ? compiled : candidates;
  const block = agents === null ? null : frameworkBlockOf(agents);
  const named = block === null ? [] : enginesNamedIn(block, pool);
  if (named.length === 1) {
    return { engine: named[0] ?? null, candidates, unresolved: false };
  }
  return { engine: null, candidates, unresolved: true };
}

/**
 * Les paquets que l'application ATTEINT : ses dépendances déclarées, plus les
 * paquets de ses workspaces.
 *
 * Un workspace est lié dans `node_modules` par le gestionnaire : l'application
 * l'importe par son nom sans le déclarer. Lire les seules dépendances faisait
 * conclure, dans un monorepo comme le dépôt du framework (où `@nodefony/realtime`
 * et `@nodefony/frontend` SONT des workspaces), qu'une brique manquait : `create
 * module --controller realtime` était refusé, et `create front` ajoutait au
 * `package.json` racine une dépendance vers un paquet qui y vit déjà.
 *
 * @param projectRoot - racine de l'application.
 * @param writer - lecteur de la transaction (voit les fichiers en attente).
 * @returns les noms de paquets atteignables.
 */
export function readAppDependencyNames(
  projectRoot: string,
  writer: ScaffoldWriter,
): Set<string> {
  const manifest = readPackageManifest(
    path.join(projectRoot, "package.json"),
    writer,
  );
  const names = dependencyNames(manifest, ["dependencies", "devDependencies"]);
  const workspaces = manifest.data["workspaces"];
  if (!Array.isArray(workspaces)) return names;
  for (const entry of workspaces) {
    if (typeof entry !== "string" || entry.startsWith("!")) continue;
    // Normaliser AVANT de filtrer : un manifeste écrit sous Windows porte des `\`.
    const pattern = entry.replaceAll("\\", "/");
    const dirs = pattern.endsWith("/*")
      ? (() => {
          const parent = path.join(
            projectRoot,
            ...pattern.slice(0, -2).split("/"),
          );
          return writer.exists(parent)
            ? writer
                .listDir(parent)
                .filter((e) => e.isDirectory)
                .map((e) => path.join(parent, e.name))
            : [];
        })()
      : [path.join(projectRoot, ...pattern.split("/"))];
    for (const dir of dirs) {
      const file = path.join(dir, "package.json");
      if (!writer.exists(file)) continue;
      const name = readPackageManifest(file, writer).data["name"];
      if (typeof name === "string") names.add(name);
    }
  }
  return names;
}

/**
 * Ce dépôt est-il un monorepo de paquets ÉTABLI (un dossier de paquets scopés
 * déclaré en workspace — le dépôt du framework en tête) ?
 *
 * Un tel dépôt a sa racine écrite à la MAIN : son `AGENTS.md` décrit le dépôt,
 * pas une application générée, et ses scripts appartiennent à sa propre chaîne
 * (turbo, nx…). Aucun scaffold n'y réécrit l'un ni ne greffe d'étape à l'autre.
 * La règle a UNE implémentation : elle était recopiée dans le scaffold de module
 * et dans `refreshAgentsGuide`, et manquait à `create front`, qui réécrivait
 * l'`AGENTS.md` du framework et chaînait son build racine.
 *
 * @param projectRoot - racine du projet.
 * @param writer - lecteur de la transaction.
 * @returns `true` pour un monorepo de paquets.
 */
export function isPackagesRepository(
  projectRoot: string,
  writer: ScaffoldWriter,
): boolean {
  return (
    resolveModuleLayout(
      readRootManifest(projectRoot, writer),
      path.basename(projectRoot),
    ).kind === "packages"
  );
}

/**
 * Régénère le BLOC encadré de l'`AGENTS.md` de l'application depuis son état réel.
 *
 * La porte décrit ce que CETTE application porte — ses modules, ses briques, et
 * le sous-chemin client de son moteur front. Tout cela change après sa
 * naissance : un scaffold qui ajoute une brique sans rafraîchir la porte laisse
 * un document qui MENT, et un agent ne va pas chercher ce qu'elle ne nomme pas.
 *
 * ⚠️ Vécu sur un agent tiers : une application née `--frontend none` s'était vu
 * ajouter un front Vue par `create front`. La porte, jamais régénérée, ne
 * nommait donc aucun sous-chemin client — l'agent a cherché `nodefony/client/vue`
 * (qui n'existe pas), reçu `ERR_PACKAGE_PATH_NOT_EXPORTED`, puis recodé à la
 * main le socket que `nodefony/vue` fournit. Il a fallu que l'utilisateur lui
 * dise « il y a un outil vue dans la lib » pour qu'il le trouve.
 *
 * Tout est RE-DÉRIVÉ de l'état réel (dépendances de l'app, cibles du projet —
 * la transaction voit les écritures en attente) ; seul le bloc entre marqueurs
 * est remplacé, le reste de la page appartient à l'utilisateur.
 *
 * @param eta - moteur de rendu des gabarits.
 * @param packageRoot - racine du paquet qui porte les gabarits.
 * Le nom de l'application est lu ICI, et nulle part ailleurs : `name` du
 * `package.json`, sinon le nom du dossier. Passé en argument, il était dérivé
 * par chaque appelant — et `create front` prenait le DOSSIER quand `doctor`
 * prenait le manifeste. Une application créée par `--dir .` dans un dossier
 * d'un autre nom voyait alors son bloc déclaré périmé juste après `create
 * front`, sans un geste de l'utilisateur (#652).
 *
 * @param projectRoot - racine de l'application.
 * @param nodefonyVersion - version du paquet qui scaffolde.
 * @param written - liste des fichiers écrits, enrichie en place.
 * @param writer - transaction d'écriture.
 */
export function refreshProjectAgents(
  eta: Eta,
  packageRoot: string,
  projectRoot: string,
  nodefonyVersion: string,
  written: string[],
  writer: ScaffoldWriter,
): IFrontendEngineDetection | null {
  // La garde vit ICI, pas chez les appelants : chacun l'aurait recopiée, et
  // `create front` l'avait oubliée.
  if (isPackagesRepository(projectRoot, writer)) return null;
  const appName =
    readRootManifest(projectRoot, writer).name ?? path.basename(projectRoot);
  const appDeps = readAppDependencyNames(projectRoot, writer);
  // « A un front » = un MOTEUR front est installé — la règle de `create app`
  // (`front !== null`), jamais la seule présence de `@nodefony/frontend` : le
  // preset `complete` en dépend pour Studio sans avoir d'interface à lui, et
  // `doctor` déclarait alors périmé l'`AGENTS.md` de toute application neuve.
  const agentsPath = path.join(projectRoot, "AGENTS.md");
  const detection = detectFrontendEngine(
    appDeps,
    writer.exists(agentsPath) ? writer.read(agentsPath) : null,
  );
  renderProjectAgents(
    eta,
    packageRoot,
    projectRoot,
    {
      appName,
      nodefonyVersion,
      hasSecurity: appDeps.has("@nodefony/security"),
      hasOrm: appDeps.has("@nodefony/orm-core"),
      hasMigrations: appDeps.has("@nodefony/drizzle"),
      hasRealtime: appDeps.has("@nodefony/realtime"),
      hasStudio: appDeps.has("@nodefony/studio"),
      // Un front sans liaison nommée (moteurs en concurrence) reste un front.
      front: detection.candidates.length > 0,
      clientEngine: detection.engine,
      hasMigrateRecipe: writer.exists(
        path.join(projectRoot, "deploy", "migrate-job.yaml"),
      ),
      // Régénération : cette passe décrit l'inventaire, elle ne SAIT pas
      // quels agents on utilise — et n'a pas à le deviner. Les pointeurs
      // déjà posés restent, aucun n'est ajouté.
      agents: [],
      modules: listTargets(projectRoot, writer)
        .filter((t) => t.kind === "module")
        .map((t) => ({
          name: t.name,
          demoIndex: writer.exists(path.join(t.dir, DEMO_INDEX_FILE)),
          // Ce chemin est RENDU dans `AGENTS.md` — un document que lisent des agents et
          // des humains, pas un chemin qu'on redonne au système de fichiers. Il s'écrit
          // donc `modules/blog` partout, jamais `modules\blog`.
          dir: path.relative(projectRoot, t.dir).split(path.sep).join("/"),
        })),
    },
    written,
    writer,
  );
  return detection;
}

/** Ce que la régénération du bloc framework d'`AGENTS.md` a fait (ou ferait). */
export interface IAgentsGuideRefresh {
  /**
   * `unchanged` : le bloc décrit déjà la version installée ; `updated` : il a
   * été (ou serait) réécrit ; `absent` : l'app n'a pas d'`AGENTS.md` — il
   * n'est PAS recréé, son absence peut être un choix ; `skipped` : monorepo
   * de paquets, dont l'`AGENTS.md` s'écrit à la main.
   */
  status: "unchanged" | "updated" | "absent" | "skipped";
  /** Le fichier visé, relatif à la racine. */
  file: string;
  /**
   * Les moteurs front en concurrence quand rien ne dit lequel l'application
   * construit — la porte n'en nomme alors aucun. Absent sinon.
   */
  unresolvedFrontend?: readonly string[];
  /**
   * Quand le bloc est (ou serait) réécrit : ce qui a changé, avant → après
   * ({@link describeAgentsGuideChanges}). Vide = même inventaire, c'est le
   * texte du framework qui a changé.
   */
  changes?: readonly string[];
}

/**
 * Ce qui rend le bloc périmé, en phrases : l'écart d'inventaire relevé, ou,
 * quand l'inventaire n'a pas bougé, le texte que rend la version installée.
 * Source unique de `nodefony doctor` et de `nodefony upgrade`.
 *
 * @param guide - le résultat de {@link refreshAgentsGuide}.
 * @param version - version de `nodefony` qui rend le bloc.
 * @returns au moins un élément.
 */
export function agentsGuideChanges(
  guide: IAgentsGuideRefresh,
  version: string,
): readonly string[] {
  return guide.changes !== undefined && guide.changes.length > 0
    ? guide.changes
    : [
        `même inventaire : c'est le texte que rend Nodefony ${version} qui a changé`,
      ];
}

/**
 * Régénère le bloc framework de l'`AGENTS.md` d'une application, tel que la
 * version INSTALLÉE de `nodefony` le rend — et lui seul : le texte de
 * l'utilisateur hors des marqueurs ne bouge pas.
 *
 * C'est le geste qu'un scaffold de module ou de front fait déjà en passant ;
 * exposé ici pour `nodefony upgrade` et `nodefony doctor`, qui le rejouent
 * après une montée de version. Juger le bloc sur son RENDU, et non sur une
 * version inscrite dedans, attrape aussi l'inventaire périmé (un module
 * ajouté à la main, une dépendance retirée) — et vaut pour les applications
 * nées avant que le bloc ne porte quoi que ce soit.
 *
 * @param projectRoot - racine de l'application.
 * @param version - version du paquet `nodefony` qui rend le bloc.
 * @param dryRun - `true` : juger sans rien écrire.
 * @returns l'état du bloc, avant ou après écriture.
 */
export function refreshAgentsGuide(
  projectRoot: string,
  version: string,
  dryRun = false,
): IAgentsGuideRefresh {
  const file = "AGENTS.md";
  const writer = new ScaffoldWriter();
  // Dans un monorepo de paquets, la racine décrit le dépôt, écrite à la main —
  // le gabarit d'app la détruirait. Dit `skipped` plutôt que `unchanged`.
  if (isPackagesRepository(projectRoot, writer)) {
    return { status: "skipped", file };
  }
  const agentsPath = path.join(projectRoot, file);
  if (!writer.exists(agentsPath)) {
    return { status: "absent", file };
  }
  const before = writer.read(agentsPath);
  const detection = refreshProjectAgents(
    new Eta(ETA_OPTIONS),
    findPackageRoot(),
    projectRoot,
    version,
    [],
    writer,
  );
  const unresolved =
    detection?.unresolved === true
      ? { unresolvedFrontend: detection.candidates }
      : {};
  const after = writer.read(agentsPath);
  if (after === before) {
    return { status: "unchanged", file, ...unresolved };
  }
  const changes = describeAgentsGuideChanges(before, after);
  if (!dryRun) writer.commit();
  return { status: "updated", file, changes, ...unresolved };
}
