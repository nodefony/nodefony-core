# CLAUDE.md — Cli / Command

> Sous-module `src/nodefony/src/cli/` du workspace `@nodefony/core` (+ `../command/`).
> Pour audience IA en cours de session. Complète [`MEMORY.md`](./MEMORY.md) et [`README.md`](./README.md).

## Rôle

Framework de commandes CLI de Nodefony. **Cli** = base class (Commander wrapper + helpers). **Command** = base class pour chaque commande (`development`, `build`, `test`, etc.). **CliKernel** (cf `../kernel/`) étend `Cli` et ajoute le lien au Kernel.

## Architecture

```
src/nodefony/src/cli/
├── Cli.ts                 ← base class (extends Service)
├── Tools.ts               ← niceBytes, timers, helpers
├── MEMORY.md / README.md / CLAUDE.md

src/nodefony/src/command/
├── Command.ts             ← base class pour chaque commande
└── (helpers communs)
```

## Cli — façade Commander

`Cli` enveloppe `commander` (npm) avec helpers Nodefony :

- `addCommand(Ctor)` — instancie + register dans commander
- `parseCommand(argv)` / `parseCommandAsync(argv)` — délègue à commander
- `setCommandVersion()` — `-v/--version` auto (NE PAS appeler 2× → throws)
- `setProcessTitle()`, `showBanner()`, `blankLine()`, `clear()` — UI helpers
- `terminate(code, quiet?)` — exit propre avec event `onTerminate`
- `niceBytes(n)` (static) — `1024` → `"1.0 KB"`, `10240` → `"10 KB"`

## Command — pattern de base

```typescript
import Command, { OptionsCommandInterface } from "../../command/Command";
import CliKernel from "../CliKernel";
import Kernel from "../Kernel";

const options: OptionsCommandInterface = {
  showBanner: true,
  kernelEvent: "onPostReady", // attend cette phase avant generate()
};

class DevCommand extends Command {
  constructor(cli: CliKernel) {
    super(
      "development", // name
      "démarre en développement, rechargement automatique", // cf § description
      cli,
      options,
    );
    this.alias("dev");
  }

  override async onKernelStart(): Promise<void> {
    // Hook à onStart — env + profil DYNAMIQUE (parent/enfant, master/worker).
    // Un profil STATIQUE se déclare plutôt dans les options (`runProfile: {...}`),
    // appliqué par resolveCommand — marche AUSSI pour une commande de module.
    (this.cli as CliKernel).setRunProfile({
      servers: true,
      lifetime: "longrunning",
      interactive: false,
    });
    this.cli.environment = "development";
  }

  override async generate(options: any): Promise<void | Kernel> {
    // Exécution principale — APRÈS la phase kernelEvent (onPostReady)
    // Le kernel est complètement booté ici, les serveurs écoutent
    return this.kernel as Kernel;
  }
}
```

## Lifecycle Command (parse PUR — refacto `resolveCommand`)

```
1. Constructor
   ├── this.kernelEvent / this.lifetime / this.runProfile ← DÉCLARÉS via options
   └── createCommand(name) → commander ; l'action() ne fait que SIGNALER le match

2. CliKernel.addCommand(Ctor)
   ├── new Ctor(cli)
   └── this.commands[name] = instance

3. parse commander → action() → CliKernel.resolveCommand(cmd, args)  ← POINT UNIQUE
   ├── kernel.command / kernel.commandArgs
   ├── applique command.runProfile DÉCLARÉ (setRunProfile → resync kernel.runProfile)
   └── cmd.setEvents(args)  ← hooks onKernelX + once(kernelEvent, action) ; guard eventsRegistered

4. Kernel boot → à CHAQUE phase : setCommandComplete(phase)
   ├── phase cible atteinte → finishOrPark(0)  ← terminate one-shot OU park daemon
   └── action() → run() → generate()  ← fire à la phase kernelEvent
```

Commandes de MODULE (posées à `onPreRegister`) : dispatch DIFFÉRÉ (cf `../kernel/CLAUDE.md`),
même `resolveCommand` — le `runProfile` déclaré étant resynchronisé à la résolution, une
commande de module peut être SERVEUR (`servers: true` + `kernelEvent: "onPostReady"`).

## OptionsCommandInterface

```typescript
interface OptionsCommandInterface {
  showBanner?: boolean; // affiche le nom de la commande en tête de sortie
  kernelEvent?: KernelEventKey; // phase d'exécution + POINT D'ARRÊT du boot
  // défaut "onRegister"
  // valeurs: onPreStart | onStart | onPreRegister | onRegister |
  //          onPreBoot | onBoot | onReady | onServersReady | onPostReady
  lifetime?: "oneshot" | "longrunning"; // daemon CONSOLE → park au lieu de terminate
  runProfile?: IRunProfile; // profil DÉCLARATIF { servers, lifetime, interactive }
  // appliqué par resolveCommand ; les profils DYNAMIQUES (dev parent/enfant,
  // master/worker) restent posés par setRunProfile() dans onKernelStart
  helpGroup?: string; // l'INTENTION sous laquelle l'aide et le menu la rangent
  // valeurs : cf HELP_GROUPS (cli/helpReport.ts). Absent → la commande tombe
  // sous son MODULE, ce qui reste vrai pour un module tiers.
  examples?: readonly string[] | (() => readonly string[]); // OBLIGATOIRE au dépôt
  // invocations COMPLÈTES (`nodefony <nom> …`) — `--help` + extrait d'erreur d'usage
  agentTool?: false | ICommandAgentTool; // outil MCP d'une commande à readState() :
  // false = jamais offerte aux agents ; sinon description / scopes / omit / withoutServer
  prompt?: "refuse"; // jamais lancée depuis l'invite du serveur de dev — OBLIGATOIRE si
  // servesTraffic / lifetime "longrunning" / runProfile.servers (gate promptRefusal.test.ts)
}
```

### 🔴 Toute commande déclare des `examples` — c'est ce qui remet sur la voie

Sous une erreur d'usage (option inconnue, argument manquant ou en trop, valeur
refusée), Commander écrit UNE ligne. `CliKernel.writeUsageHint` y ajoute l'extrait
de la commande (`cli/usageHint.ts`, pur) — usage, options, deux exemples, chemin de
l'aide — et sort en **64**, sur les deux chemins (intégrée, commande de module). Une
commande autonome rend sa page entière par `printUsageError`.

- Chaque exemple commence par `nodefony <nom>` — **pas un alias** — et doit MARCHER :
  il est recopié tel quel par un agent. Gate : `tests/commandDescriptions.test.ts`
  (intégrées lues par Commander, modules lus dans leur source → **littéral** exigé).
- Liste dérivée d'une page ou d'un catalogue → **fonction** (`() => usageExamples(PAGE)`) :
  le constructeur de CHAQUE commande tourne à chaque lancement du CLI.
- Une commande autonome refuse elle-même ses options inconnues (`{ error }` →
  `printUsageError`), AVANT tout décor ; `tests/standaloneHelp.test.ts` éprouve les 16.

**Choix de `kernelEvent`** (= point d'arrêt du boot — le kernel s'ARRÊTE à cette phase) :

- `"onPostReady"` — serveurs HTTP/WS prêts. Pour les runtimes serveur (dev/prod/cluster).
- `"onReady"` — tout est booté SAUF les serveurs. Pour les commands qui introspectent
  la config/les services sans écouter (`proxy:generate`, `assets:publish`).
- `"onBoot"` — services kernel créés. Ex : `http:certificates`.
- `"onRegister"` (défaut) — modules enregistrés. Ex : `build`, `install`, `http:network`.
- `"onStart"` — app chargée, aucun module. Pour l'ultra-light (menu `start`).

### 🔴 La description d'une commande est un TITRE D'INDEX

Elle a **trois lecteurs** qui la mettent tous en colonne : l'aide, le menu interactif et
`man nodefony`. Une seule qui déborde replie la page entière — l'œil cesse de lire un index.

| Règle                                      | Pourquoi                                                             |
| ------------------------------------------ | -------------------------------------------------------------------- |
| **≤ 53 caractères**                        | la place réelle à 80 colonnes (cf `descriptionWidth`, qui la DÉRIVE) |
| **français, minuscule initiale**           | c'est une glose, pas une phrase ; l'interface est en français        |
| dit ce que la commande **FAIT**            | le « quand » est porté par le titre du groupe et par l'ordre         |
| **ne répète ni une option ni un argument** | `--admin`, `--write`, la liste des types : déjà rendus par ailleurs  |
| aucun détail d'implémentation              | « turbo + rolldown », « cgroup-aware », « core.hooksPath »           |

Ce qui ne tient pas là va dans le `--help` de la commande, jamais dans sa description.

✅ **Le gate `tests/commandDescriptions.test.ts` couvre les DEUX populations** — les commandes du
framework, mesurées sur le manifeste, et les vingt et une qu'apportent les modules, lues dans leur
source. La place se calcule sur leur UNION : la colonne des noms est unique pour toute la page,
donc un nom long apporté par un module rétrécit la place de toutes les autres.

⚠️ **Une commande de module se reconnaît à son `super(nom, description, …)`, pas au nom de son
parent.** Un filtre écrit sur `extends Command` écarte en silence les sept commandes ORM, qui
héritent d'une base intermédiaire — le gate passait alors au vert sur une population amputée de
moitié, `orm:generate` (qui débordait) compris.

## Pattern d'usage CLI Nodefony

```bash
# Built-in
npx nodefony development        # DevCommand (--detach pour le mode détaché)
npx nodefony build              # BuildCommand
npx nodefony production         # ProdCommand
npx nodefony --help             # liste tout (commandes de module incluses)
npx nodefony --version          # -v/--version

# Commandes de module (posées par les modules à onPreRegister)
npx nodefony http:network -j
npx nodefony proxy:generate nginx
npx nodefony frontend:build
npx nodefony security:user:add -a       # crée un utilisateur admin (module security)
npx nodefony orm:generate               # écrit les migrations (module drizzle)
npx nodefony orm:migrate                # les applique — verrou + historique
npx nodefony orm:migrate:status         # 0 = à jour, 1 = en retard
```

## niceBytes — helper formatage

```typescript
import { Cli } from "nodefony";
Cli.niceBytes(0); // "0 B"
Cli.niceBytes(1024); // "1.0 KB"
Cli.niceBytes(10240); // "10 KB"
Cli.niceBytes(1048576); // "1.0 MB"
Cli.niceBytes(1073741824); // "1.0 GB"
```

**Règle** : `n >= 10 || l < 1 ? 0 décimales : 1`.

Utilisé dans Kernel.memoryUsage() pour afficher RSS/heap.

## Commandes existantes — `src/nodefony/src/kernel/commands/`

Filet d'intégration : `CliIntegration.test.ts` (`NF_RUN_CLI_BOOT=1` pour les boots réels).

| Command         | Alias         | Fichier                | Note                                                                              |
| --------------- | ------------- | ---------------------- | --------------------------------------------------------------------------------- |
| `Start`         | —             | `StartCommand.ts`      | menu interactif (TTY)                                                             |
| `Dev`           | `dev`         | `DevCommand.ts`        | + `--detach/--wait/--health/--log` (fast-path standalone)                         |
| `Build`         | `compile`     | `BuildCommand.ts`      | point d'arrêt `onRegister`                                                        |
| `Prod`          | `prod`        | `ProdCommand.ts`       | foreground cloud-native, `--workers`, `--detach`                                  |
| `Cluster`       | —             | `ClusterCommand.ts`    | `--workers`, `--detach`                                                           |
| `Install`       | —             | `InstallCommand.ts`    |                                                                                   |
| `Outdated`      | —             | `OutdatedCommand.ts`   | `-j/--json`, `-a/--all` (cf § outdated)                                           |
| `Status`        | —             | `StatusCommand.ts`     | **standalone** (0 boot)                                                           |
| `Stop`          | —             | `StopCommand.ts`       | **standalone** (0 boot)                                                           |
| `Completion`    | —             | `CompletionCommand.ts` | **standalone** — script bash/zsh/fish (cf § Complétion)                           |
| `Create`        | —             | `CreateCommand.ts`     | **standalone** — scaffold projet (cf § Scaffold)                                  |
| `Env`           | —             | `EnvCommand.ts`        | **standalone** — cascade `.env` + provenance (cf § env)                           |
| `Card`          | `devkit:card` | `CardCommand.ts`       | **standalone** — carte de visite de l'app (cf § card)                             |
| `See`           | —             | `SeeCommand.ts`        | **standalone** — mesure un ÉCRAN, 3 modes (cf § see)                              |
| `Doctor`        | —             | `DoctorCommand.ts`     | **standalone** — diagnostic STATIQUE (cf § doctor)                                |
| `Inspect`       | —             | `InspectCommand.ts`    | état RÉEL de l'app, `onPostReady` sans serveur (cf § inspect)                     |
| `Symbols`       | —             | `SymbolsCommand.ts`    | **standalone** — lit le graphe ; `--generate` écrit celui de l'app (cf § symbols) |
| `ai:sync`       | —             | `cli/aiSync.ts`        | **standalone** — pointeurs de skills (cf § ai:sync)                               |
| `scaffold:sync` | —             | `cli/contributions.ts` | **standalone** — fichiers livrés par les paquets (cf § scaffold:sync)             |
| `git:hooks`     | —             | `cli/gitHooks.ts`      | **standalone** — hooks git natifs (cf § git:hooks)                                |
| `upgrade`       | —             | `cli/upgrade.ts`       | **standalone** — remet l'app au niveau après une montée de version (cf § upgrade) |
| `man`           | —             | `cli/man.ts`           | **standalone** — ouvre la page de manuel du paquet du projet                      |

Les commandes de MODULE (`http:network`, `proxy:generate`, `frontend:build`…) passent par le
dispatch différé de `CliKernel` — happy-path couvert e2e (exit 0, 1 Kernel, 0 serveur).

## Lanceur `bin/nodefony` — RÈGLE : le CLI de l'application prime

Le binaire global (`npm i -g nodefony`) est la **porte d'entrée** du framework : c'est lui qui fait
`create app` hors de tout projet. Mais **dans** une app, la version qui fait autorité est celle des
`node_modules` du projet — elle seule connaît ses modules, ses scaffolds et ses commandes. Le shim
`src/bin/nodefony.ts` remonte donc au projet (`findProjectRoot`) et, s'il y trouve un **autre** paquet
`nodefony` que lui-même, lui passe la main (`import` du bin de l'app, même process — ni spawn, ni double
kernel). Pattern du wrapper de projet (`gradlew`, `mvnw`) : _le projet gagne_.

Install cassée (paquet local présent, binaire absent) → **stderr + exit 1**, jamais de repli silencieux
sur le global : piloter une app avec une version de framework qu'elle n'a pas choisie est un faux
service. Détail des cas + variables (`NF_CLI_DELEGATED`, `NF_CLI_DEBUG`) : [`MEMORY.md`](./MEMORY.md).

Les deux écarts de version se DISENT : délégation vers un projet d'une autre version → une ligne
stderr (`versionMismatchNotice`) ; `create app` par un global périmé → annonce + `npm i -g
nodefony@<tag>` (`cli/cliFreshness.ts`). ⚠️ Le tag `latest` de `nodefony` désigne l'ancien
framework 7.x : ne jamais conseiller `@latest` sans l'avoir comparé.

> Conséquence pour le dev du framework : `npm link` depuis `src/nodefony` rend `nodefony` disponible
> partout et suit le checkout (symlink) ; dans le repo self-hosted comme dans une app `create app --link`,
> le paquet local EST le checkout (`same-package`) → aucun aller-retour.

## `see` — mesurer un écran, sans multiplier les entrées

`nodefony see [url]`, plus `--watch` (surveille en continu) et `--audit` (Lighthouse).
Les sondes ne vivent PAS ici : elles sont publiées par `@nodefony/devkit`
(`skills/nodefony-browser/scripts/{inspect,watch,audit}.mjs`), et la commande les
résout à l'exécution — le cœur ne dépend pas du devkit, qui est une dépendance de
développement de l'application.

**Ce qu'elle remplace, et pourquoi.** Le gabarit d'application portait cinq scripts
npm pour ces trois gestes : deux `npm i -D …` et trois chemins EN DUR dans
`node_modules`. Un chemin en dur dans un `package.json` généré est figé dans chaque
application déjà créée — le jour où le devkit réorganise ses dossiers, il casse
partout à la fois, et le seul symptôme est un module introuvable. Ici le chemin
vit à UN endroit, et `src/tests/seeCommand.test.ts` le confronte au paquet réel.

**Trois modes sous une entrée, pas trois commandes** : déplacer cinq scripts vers
trois commandes n'aurait fait que gonfler une autre surface. Ce qu'un lecteur
compte, ce sont les entrées qu'il voit — dans un `package.json` comme dans un
`--help`.

**N'installe rien sans `--install`, et jamais dans le projet.** La commande NOMME ce qui manque —
un échec de résolution, lui, envoie chercher au mauvais endroit. `--install` pose les paquets dans
un cache utilisateur (`browserDependencyCache` : `%LOCALAPPDATA%`, `~/Library/Caches`,
`$XDG_CACHE_HOME` ; `NF_BROWSER_DEPS_DIR` le déplace) : `playwright-core` à la place de
`playwright` (aucun navigateur téléchargé), plages lues dans le `package.json` du devkit, version
hors plage = absente. Présent = atteignable DEPUIS la sonde (`createRequire`), comme son `import` —
le projet prime, et pnpm ne fait plus déclarer manquant l'`axe-core` du devkit.

⚠️ **Le cache se sert par un chargeur, jamais par un chemin calculé** : `load.mjs`
(`renderDependencyLoader`, alias `playwright` → `playwright-core`) importe DEPUIS le cache, donc
avec l'algorithme de Node. Calculé à la main, `playwright-core` se chargeait par son entrée CJS et
perdait `chromium`. Côté sondes, `lib/dependencies.mjs#importDependency` : projet d'abord, chargeur
ensuite ; nom de variable et de chargeur confrontés par `seeCommand.test.ts`.

**Deux portes, une localisation** : `see.ts#locateBrowserProbe` (sonde + cache + ce qui manque) sert
`runSeeCommand` ET `testing/openPage.ts#openPage` — le test de front d'une application générée
(`tests/front.e2e.test.ts`, lancé par `test:e2e`). `--install` SANS page installe puis s'arrête
(`isInstallOnly`) : c'est l'étape de la CI générée, posée avant que le serveur ne tourne.

## Complétion shell — `cli/completion.ts`

`nodefony completion <bash|zsh|fish>` imprime le script à sourcer ; au TAB le script appelle
`nodefony __complete -- <mots>` (fast-path standalone, 0 boot, exit TOUJOURS 0). La donnée =
**manifest cache** `node_modules/.cache/nodefony/cli-manifest.json`, écrit au boot DEV à
`onPreRegister` (commandes de module incluses), fire-and-forget (jamais d'impact boot, rien
en prod). Hors projet → fallback built-ins en mémoire (`CliKernel.buildBuiltinManifest()`).
Protocole candidats : dernier mot = en cours de frappe (le shell filtre par préfixe) ;
commande validée → ses options + globales, sinon noms + alias. Install zsh :
`source <(nodefony completion zsh)`.

## `nodefony outdated` — les dépendances en retard, agrégées par paquet

`nodefony outdated [-j|--json] [-a|--all]` — **UNE** interrogation `npm outdated --json --long`
à la racine (`kernel.path`), jamais une par module : un `npm` lancé dans un sous-dossier
d'espace de travail remonte à la racine, donc boucler sur les modules réaffichait N fois la
table entière (mesuré ici : 47 couples paquet/dépendant → 8 lignes).

Architecture en deux morceaux, comme `env` : `cli/outdated.ts` = calcul **PUR**
(`aggregateOutdated` / `classifySeverity` / `toTableRows` / `formatHeadline` — reçoit le
document npm, conclut ; testé sans kernel) ; la commande = adaptateur (spawn, capture, rendu).

Trois choses que le brut de npm ne dit pas : les **dépendants regroupés** (« 22 paquets » ;
`--all` les nomme) · une plage **ÉPINGLÉE** (`wanted === current` → un `npm update` ne fera
rien, c'est la plage qu'il faut décider de changer) · un paquet **en AVANCE** sur le registre,
mis à part (`semver.gt(current, latest)` — un espace de travail local non publié, que npm
présente comme un retard).

⚠️ **Le gestionnaire n'est pas deviné** : sans `package-lock.json` à la racine, la commande sort
en **69** (`EX_UNAVAILABLE`). `pnpm outdated --json` et `yarn outdated --json` rendent un
document de FORME différente, que l'agrégateur lirait mal sans rien signaler.

⚠️ `npm outdated` sort en **1** dès qu'un paquet est en retard — c'est son cas NOMINAL, et
`error.stdout` porte alors le rapport. Sans stdout, c'est un vrai échec.

`Module.outdated()` (`kernel/Module.ts`) reste l'API par-module, pour une app hors monorepo.

## `nodefony env` — l'environnement, en entier (standalone 0-boot)

`nodefony env [--json] [--cwd <path>]` (+ `--example [--check]` : dérive/vérifie `.env.example` depuis le catalogue, ADR-0006) — le `.env` lu (ADR-0014), variables déclarées, valeur
EFFECTIVE de chacune et sa PROVENANCE, puis ce qui est ignoré. Standalone **par nécessité**
(même raison que `doctor`, en plus tranchée) : on cherche une variable précisément quand l'app
NE démarre pas. Sort en **78** (`EX_CONFIG`) si une variable requise manque.

⚠️ **`--example` ne juge ni n'écrit sur une lecture amputée** : un module DÉCLARÉ dont le schéma
est illisible (non construit, export absent — `readModuleShortcuts` → `unreadable`) rend
`syncEnvExample` → `incomplete`, nommé avec sa raison, sortie **69**. Comparer conclurait
« désynchronisé » à tort, et régénérer RETIRERAIT ses variables. D'où `env:check` APRÈS `build`
dans le `verify` généré (ordre recopié en prose dans quatre gabarits, confrontés par
`envExampleUnbuiltModule.test.ts`).

Architecture en deux morceaux : `cli/envReport.ts` = calcul **PUR** (`buildEnvReport` — reçoit
les fichiers déjà lus + l'env effectif, conclut) ; `cli/env.ts` = adaptateur (lecture fichiers,
import du catalogue depuis `dist/index.js` de l'app, rendu humain/JSON).

**Les fichiers lus viennent de `envFileOrder`** (`runtime/loadEnv.ts#envFileOrder` — `.env` seul) — jamais
d'une copie : une liste AFFICHÉE qui différerait de la liste APPLIQUÉE serait pire que pas
d'affichage, puisqu'on la croirait sur parole. Les fichiers de l'ancienne convention
(`.env.local`, `.env.<mode>`) refusent le démarrage du binaire (`findLegacyEnvFiles`, 78).

Ce que le rapport reconstruit sans instrumenter `loadEnv` : au moment où la commande tourne,
`process.env` est déjà peuplé et la trace de « qui a posé quoi » est perdue. On la recalcule —
le fichier qui porte la valeur effective EST l'origine ; s'il ne correspond pas → c'est le
shell, qui gagne toujours, et la valeur du fichier est rendue **masquée** (le piège n°1).

Quatre sorties, dont trois qu'aucun autre outil ne donne : les **masquées**, les **NF\_
inconnues** (faute de frappe → suggestion par `closestMatch`, la brique de `envOverride`), les
**surcharges `NF__<MODULE>__<CHEMIN>`** distinguées des variables déclarées, et les **requises
manquantes**. Secrets jamais rendus en clair (`pathLooksSecret` — même regex que partout).

## `nodefony card` — la carte de visite (standalone 0-boot)

`nodefony card [--json] [--cwd <path>]`, alias **`devkit:card`** (son nom
d'origine, écrit dans les `AGENTS.md` déjà générés — et l'alias partage le
fast-path, sinon il partirait en dispatch différé, donc en boot). Rend l'identité
de l'application, ses modules, **où aller** (`AGENTS.md`, catalogue, docs des
modules, console d'admin) et **quoi lancer**.

⚠️ **C'est la première commande d'un arrivant : elle ne peut avoir AUCUNE
condition d'accès.** Elle en avait deux, toutes deux constatées sur une app
fraîchement générée : (1) l'app n'était pas encore CONSTRUITE, et
`diagnoseUnbootableProject` répond « lance `npm run build` » à tout ce qui exige
un Kernel ; (2) portée par une commande du module `@nodefony/devkit`
(`policy: "dev"`), elle **n'existait pas** sans `NODE_ENV=development` — le CLI
répondait `unknown command`, sans piste.

Architecture en deux morceaux, comme `env` : `cli/cardReport.ts` = composition
**PURE** (`buildCard` — reçoit l'état, ne le lit pas) + rendu (`renderCard`) ;
`cli/card.ts` = adaptateur (lecture des fichiers, exit codes). Le module
`@nodefony/devkit` importe les deux pour sa route HTTP : **une composition, deux
portes**, aucune divergence possible.

**Ce qu'elle ne peut pas savoir, elle le DIT** : sans boot, la liste est celle
des modules **installés** (`node_modules/@nodefony/*` + `modules/*` + deps
déclarées — le disque fait foi, sinon un dépôt en espaces de travail rend « 0
module »), pas des modules **chargés**. La ligne le mentionne et renvoie à
`npx nodefony inspect modules`. Sort en 66 (`EX_NOINPUT`) hors projet.

## `nodefony doctor` / `doctor` — statique par défaut, `--live` DEMANDE à l'app

`nodefony doctor [--json] [--strict|--no-strict] [--live|--no-live] [--cwd <path>]`. Par
défaut il ne lit que des fichiers (`package.json` + sources) — donc il fonctionne
sur une application **qui ne démarre plus**, et c'est sa raison d'être. Fast-path dans
`CliKernel.start()` : le faire booter coûterait un démarrage complet pour une réponse qui n'en
dépend pas, et noierait le rapport sous le journal du Kernel.

⚠️ **`--live` SORT du fast-path** — c'est tout son sujet. L'étage 2 interroge l'APPLICATION
(`kernel/checks/live.ts`) : verdict des migrations (`orm/migrations`) et cohérence des zones
(`security/firewall`, champ `configValid`), deux vérités qui ne sont dans AUCUN fichier.
Famille « Fichiers livrés par les paquets » (`delivered`) : lit le plan `kernel/scaffold`
(simulation de `scaffold:sync --update` — une copie intacte en retard y est sous `updated`,
JAMAIS sous `outdated`, d'où la lecture des deux) ; copie en retard et fichier livré absent sont
des manquements, copie retouchée (`modified`) jamais. Hors développement le producteur refuse
(403) : famille non contrôlée, sa raison rendue. La
commande boote donc, en `kernelEvent: "onPostReady"` — pas `onReady`, qui passerait avant
l'écouteur qui peuple le plan d'administration — et **aucun port ne s'ouvre** (profil console).
Rien n'y est recalculé : `summary` et `nextActions[0].command` du producteur sont rendus TELS
QUELS, faute de quoi une seconde vérité divergerait de la console d'administration. Un producteur
absent, une base sans migrations versionnées (501 `NF_MIGRATE_NO_MIGRATIONS`) ou un format
inattendu ⇒ famille NON CONTRÔLÉE avec sa raison — jamais un quitus. L'étage 2 ne lève jamais :
son échec devient un constat, et le rapport statique — celui dont on a besoin quand l'app va
mal — sort quoi qu'il arrive.

⚠️ **La cible est l'APPLICATION, pas le dossier où l'on a tapé.** La commande remonte au premier
dossier portant `nodefony.config.ts` (`findProjectRoot` — la MÊME définition de « où commence
l'app » que le lanceur et les scaffolds), et **annonce cette racine** quand elle diffère du dossier
de départ. Sans cette remontée, un `doctor` lancé dans `modules/blog/` — le cas courant, on est dans
le module qu'on développe — ne trouvait ni le manifeste ni `var/last-boot.json`, et concluait
« rien à signaler » : un outil de diagnostic silencieux, et rassurant à tort. Hors projet, le
dossier de départ reste la cible (ce dépôt-ci, un dossier de paquets). `--cwd` déplace le point de
départ de la remontée, comme pour `env`.

⚠️ **Le fast-path ne reconnaît que `doctor`** (`isDoctorCommand`). L'ancien alias `check` est RETIRÉ —
il ne disait pas ce qu'il vérifie et heurtait `typecheck`/`format:check` : `nodefony check` n'est
plus une intégrée, part en dispatch différé, donc en boot, et répond « Pas de projet Nodefony ici »
hors d'une application construite. Un nom neuf pour ce verbe s'ajoute À `isDoctorCommand`, sinon
il boote exactement là où le raccourci existe pour l'éviter.

⚠️ **L'environnement jugé est celui de l'application VISÉE** (`appEnvironment(root)`), jamais
`process.env` : le binaire y a chargé le `.env` du dossier où la commande a été tapée — aucun depuis
un sous-dossier, celui d'un AUTRE projet avec `--cwd` ou en fin de `create app`. Ports
(`defaultDevPorts(root, env)`), infrastructures et variables requises le lisent ; `ai:mcp`
(`guessOrigin`) aussi.

**Dix règles**, en deux familles :

- **Câblage** (`kernel/checks/wiring.ts`, 7) — `orphan-entity` / `orphan-controller` /
  `orphan-service` (classe écrite que rien n'enregistre : ni la compilation ni un test ne le
  voient) · `reserved-entity` · `missing-brick` · `route-colon-param` (un segment `/api/x/:id`
  compile, se monte, s'affiche dans `inspect routes` — et ne correspond à AUCUNE URL, Nodefony
  écrit `{id}`) · `reserved-fragment-name` (un `config.ts` ou `*.config.ts` dans
  `<app>/nodefony/config/` : nom réservé au chargement d'un module, donc ignoré par les lecteurs
  du manifeste ET chargé par personne — un fragment se nomme `<module>.ts`).
- **Dépendances** (`kernel/checks/packageDeps.ts`, 3) — `undeclared-import` (paquet importé sans
  être déclaré) · `unreachable-types` · `stale-exception` (une exception de la liste qui ne
  correspond plus à rien — la liste se périme, donc elle se contrôle).
- **Informations, HORS verdict** (`wiring.ts` → `notices`, section « CONNECTEURS ORM ») —
  `orm-connector-fallback` (un module ORM chargé sans bloc `connectors` : le générateur écrira
  sur le `default` de repli) · `orm-connector-in-code` (`new DrizzleOrm(`/`new MongooseOrm(` hors
  de l'adapter qui définit la classe : connecteur invisible à toute lecture de la configuration).
  Jamais comptées dans `countFindings` — l'application démarre ; elles disent ce qu'un lecteur
  STATIQUE ne verra pas.

> **Le contre-exemple à garder** : la règle `route-colon-param` a d'abord lu `path:` PARTOUT et
> accusé les cinq routes react-router du frontend Studio, où `:id` est la syntaxe JUSTE. Un contrôle
> qui accuse du code correct est le pire mode de défaillance — il fait « corriger » ce qui marchait.
> D'où le bornage à `@route(`. **Une règle neuve se lance sur le dépôt entier avant qu'on y croie** :
> une garde « surface réservée de `Service` » écrite dans le même esprit a rendu **37 signalements,
> tous sur du code qui compile**, et a été abandonnée (redéfinir un nom hérité est légal tant que la
> signature reste assignable).

## `nodefony inspect` — l'état RÉEL de l'app (boot console, 0 serveur)

`nodefony inspect <sujet> [--json]` — sujets : `routes` · `modules` · `services` · `config` ·
`stores` · `entities` · `graph`. Appelle les **mêmes** handlers que le data plane d'administration
(une source, deux portes). C'est le verbe qui répond à « qu'est-ce qui est VRAIMENT monté ? » quand
le code laisse croire autre chose.

⚠️ **`kernelEvent: "onPostReady"`, et pas `onReady` malgré les apparences** (`InspectCommand.ts`) :
le plan d'administration est monté PAR un écouteur de `onReady` (`Framework.onKernelReady`), or
l'action d'une commande intégrée est branchée avant que le moindre module n'existe. À `onReady` elle
passerait AVANT celui qui peuple le registre, et ne trouverait rien à inspecter. Aucun serveur
n'écoute pour autant : le profil console (`servers: false`) est respecté par `Kernel.initServers`.

> **Deux verbes, une frontière** : `doctor` est STATIQUE (des fichiers, marche sur une app cassée),
> `inspect` est RUNTIME (elle boote, sans port). Un agent n'a que ces deux-là à retenir.

## `nodefony symbols` — lire le graphe, et `--generate` celui de l'application

Lecture : `cli/symbols.ts` (`readSymbolsGraph` FUSIONNE le graphe du projet et celui que publie
`nodefony` ; un homonyme d'un autre module est rangé sous `Module:Nom`, jamais écrasé).
Production : **une implémentation, deux appelants** — `cli/symbolsGraph.ts` (extraction PURE sur
l'API du compilateur TypeScript, injecté) sert `scripts/generate/generate-symbols.ts` (le dépôt,
qui importe la SOURCE) et `cli/symbolsGenerate.ts` (l'application). Aucune dépendance d'exécution :
le compilateur est celui de l'application, cherché sur le disque à chaque appel — `require.resolve`
retient un `package.json` ABSENT pour toute la vie du processus, et le superviseur dure.

- **`--generate` est asynchrone** → porte `runSymbolsCli` ; `runSymbolsCommand` (publique,
  synchrone) le REFUSE au lieu de l'ignorer.
- **Description** = PREMIER PARAGRAPHE du bloc TSDoc le plus PROCHE qui en porte une, lu sur le
  texte brut : une balise de bloc ne s'ouvre qu'en DÉBUT de ligne (l'analyseur de TypeScript en
  ouvrait une sur « de @app/shop » et coupait la phrase). D'où la règle des gabarits : le TSDoc
  s'ouvre sur ce que la chose EST, jamais sur une consigne (`tests/scaffoldTsdocLead.test.ts`).
- **Nom PUBLIÉ ≠ nom déclaré** (`export { schema as sessionSchema }`, `export { default as
react19Preset } from "./…"`, `export { IUserRow as UserRow } from "@nodefony/user"`) : index
  `relations.aliases` (nom publié → `module:nom`), lu par `lookupSymbol` — la commande dit
  « publié sous ». Une constante exportée PAR DÉFAUT n'entre au graphe que si un fichier la
  publie sous un nom (sinon chaque `config.ts` ferait un homonyme `config`).
- **Module d'un symbole** = `name` du `package.json` le plus proche (`Module.getModuleName()`,
  la clé que lit l'onglet « API »).
- **Champ `producer`** (`repository` | `application`) : aucun producteur ne réécrit le graphe d'un
  autre. Ce dépôt est AUSSI une application de dev — sans ce marqueur, son superviseur viderait le
  graphe du framework ; le `--check-range` des hooks traite un graphe `application` comme absent.
- **Automatique en dev** : `DevSupervisor.#refreshSymbols` (processus PARENT — l'analyse est du
  calcul synchrone, jamais dans le serveur) au démarrage et après chaque reconstruction réussie ;
  silencieux, un échec dit une seule fois. Sans `typescript` : ne fait rien.
- Exit : `69` sans compilateur (la commande d'installation est NOMMÉE), `66` hors application,
  `73` graphe d'un autre producteur.

## `nodefony ai:sync` — les skills d'agent livrés par les paquets (standalone 0-boot)

`nodefony ai:sync [--dry-run] [--json] [--cwd <path>]` — pose dans `.agents/skills/` un
**pointeur** par skill trouvé dans les paquets installés (`node_modules/@nodefony/*/skills/`
**et** les modules locaux `modules/*/skills/` : rien dans la mécanique n'est propre à un paquet,
et un module tiers doit être servi par la même commande). Standalone pour la raison qui a fait
remonter `card` au cœur : portée par un module `policy: "dev"`, elle répondrait
`unknown command` dans un terminal sans `NODE_ENV`.

Architecture en deux morceaux, comme `env` et `card` : `cli/aiSyncReport.ts` = composition **PURE**
(`planSync` — reçoit les skills découverts et ce que le projet porte déjà, conclut `pose` /
`remplace` / `inchange` + les orphelins ; `renderPointer`, `renderPlan`) ; `cli/aiSync.ts` =
adaptateur (découverte disque, écriture, exit codes) et porte **`syncSkillPointers`**, le geste
entier appelé par ses DEUX consommateurs — la commande et `create app`. Une seule implémentation :
recopier la boucle d'écriture dans le scaffold aurait produit deux gestes divergeant au premier
réglage, chacun vert sur ses propres tests.

**Le contenu n'est jamais COPIÉ** — il vit dans le paquet et suit `npm update`. Un skill dont le
`name` ne correspond pas à son dossier est ÉCARTÉ (les clients l'écarteraient : poser un pointeur
vers un skill que personne n'activera est pire que rien). Idempotence au sens FORT : un pointeur
identique n'est pas réécrit, l'horodatage ne bouge pas — une commande de synchronisation qui salit
l'arbre est une commande qu'on hésite à lancer. Un pointeur orphelin est **nommé**, jamais
supprimé. Sort en 66 (`EX_NOINPUT`) hors projet.

⚠️ **Aucun `postinstall`**, volontairement : `--ignore-scripts` est courant, les scripts
d'installation sont un vecteur d'attaque connu de l'écosystème npm, et écrire dans un dossier
VERSIONNÉ à chaque installation produirait des différences surprises. `create app` pose une fois
(après l'install, avant le premier commit) ; cette commande remet à jour quand on le demande.

## `nodefony scaffold:sync` — les FICHIERS livrés par les paquets (standalone 0-boot)

`nodefony scaffold:sync [--dry-run] [--json] [--cwd <path>]` — exécute la contribution de chaque
paquet installé qui la déclare (`package.json` → `nodefony.contribute`, module ESM exportant
`contribute(ctx: IAppContributionContext)`). Découverte = `installedPackageRoots`
(`cli/installedPackages.ts`), la MÊME que `ai:sync` : une règle, une implémentation.

**Le moteur ne connaît aucun contributeur.** C'est la raison d'être du mécanisme : le décor Keycloak
(realm d'import + thème) vivait dans le cœur parce que `create app` tourne avant l'installation ;
il est désormais livré par `@nodefony/security`, et le cœur ne nomme plus Keycloak que dans les
GABARITS du preset `complete` (compose, `.env`), contenu de l'application générée.

**Le paquet `nodefony` est un contributeur comme les autres** : `scaffold/contribute.ts#contribute`
(déclaré `nodefony.contribute`, ENTRÉE de `rolldown.config.ts` — que rien n'importe, le treeshake la
retirerait) pose le `Dockerfile` et la grille livrée `nodefony.oxlintrc.json` (si `oxlint` est
déclaré, `appUsesOxlint`) en copie suivie, plus `.oxlintrc.json` en SEMENCE qui l'étend — jamais
`tsconfig.json` : une option de compilation posée par une montée casserait le
typecheck. `installedPackageRoots` découvre donc
`node_modules/nodefony` en premier (sauf dans le dépôt qui le produit). Rendu UNIQUE :
`renderAppDockerfile` / `appDockerfileData` (`scaffold/engine.ts`), que le contexte de `create app`
étale — égalité éprouvée par gestionnaire (`appDockerfile.test.ts`). Gestionnaire = champ
`packageManager` (`packageManagerFromField`), sinon le verrou ; jamais l'agent de l'invocation, et
rien n'est posé si rien ne le dit (`appPackageManager`).

- **Copie, pas pointeur** (≠ `ai:sync`) : ces fichiers doivent exister EN VRAI (montés par Docker,
  retouchés par l'app). Le contexte n'écrit qu'un fichier ABSENT ; un présent est rapporté `kept`.
- **Semence ≠ copie suivie.** `write()` = SEMENCE (générée pour l'app, à elle dès qu'elle existe —
  jamais remplacée). `copyTree()` / `write(…, { tracked: true })` = COPIE SUIVIE : empreinte
  sha256 (CRLF→LF pour un texte, `contributionFingerprint`) au registre **`scaffold.lock.json`**
  (racine de l'app, versionné). `--update` remplace une copie dont l'empreinte = celle de la
  livraison précédente (intacte) ; différente → `modified`, gardée ; identique à la livraison →
  inscrite même sans registre. Rapport : `written`/`kept`/`updated`/`outdated ⊂ kept`/`modified ⊂ kept`.
  Registre réécrit seulement s'il change ; une contribution en échec garde son entrée.
- **Copie LUE par un outil** (`write(…, { tracked: true, requires: { package, range } })`) : la
  version de l'outil se CONSTATE dans `node_modules/<paquet>/package.json` ; sous le plancher de
  `range`, la copie en place n'est jamais remplacée (ni posée si absente), la livraison va à côté
  (`.nodefony-new`) et le rapport la porte sous `held` (`isUpgradePending` la compte). Geste rendu
  par `describeHeldContribution` (une seule écriture, `scaffold:sync` ET `upgrade`) :
  `upgrade --tooling` si la plage DÉCLARÉE est sous le plancher (`toolingRangeChanges`), sinon
  réinstaller — aucune réécriture de plage ne bouge une installation en retard.
  Version illisible ou outil absent → rien n'est retenu. Usage : `nodefony.oxlintrc.json` exige
  `SCAFFOLD_VERSIONS.oxlint` (une grille citant une règle inconnue tue TOUT le lint).
- **Semence qui remplace une ANCIENNE forme** (`write(…, { supersedes: (texte) => bool })`) : la
  forme ancienne restée intacte (empreinte au registre) est remplacée par `--update` et quitte le
  registre ; retouchée ou hors registre, elle est gardée et la semence posée à côté
  (`.nodefony-new`) ; une forme nouvelle n'est jamais touchée. **`dependsOn: <chemin>`** : un
  fichier qui en DÉSIGNE un autre (grille qui en étend une autre) n'est ni posé ni remplacé tant
  que celui-ci manque, et garde son empreinte. Usage : `.oxlintrc.json` d'avant le découpage
  (#1283) — oxlint n'hérite ni `env` ni `ignorePatterns` d'une grille étendue, d'où leur place dans
  la semence ; les exclusions AJOUTÉES par l'app sont reprises dans la proposition, AVEC leurs
  commentaires (`jsonc.ts#arrayEntryComments` : ceux écrits depuis l'entrée précédente, et celui
  de fin de ligne).
- **Porte d'administration** : `GET /nodefony/kernel/api/scaffold` (plan de `--update`) et
  `POST …/scaffold/sync` (`{ update }`), dev seulement, superviseur suspendu — MÊME
  `runAppContributions` (`framework/…/KernelAdminApi.ts`).
- **Chemins en `/`** (ils voyagent : déclarés, affichés) ; `resolveInside` refuse toute sortie de
  la racine — de l'app pour l'écriture, du paquet pour le module déclaré.
- **Une contribution qui lève est RAPPORTÉE** (`error`), jamais propagée : les autres passent ;
  la commande sort alors en 1.
- `create app` la joue après l'install, avant git (`poseContributions`, même moment que les
  pointeurs de skills) ; `--no-install` → note qui nomme `scaffold:sync`.
- `createAppContributionContext` est PUBLIC : un paquet éprouve sa contribution sur sa SOURCE
  (`security/tests/unit/scaffoldContribute.test.ts`), sans paquet bâti ni installé.
- Limite : yarn PnP n'a pas de `node_modules` → rien de découvert ; la commande le DIT.

## `nodefony upgrade` — remettre l'app au niveau de ses paquets (standalone 0-boot)

`nodefony upgrade [--to <v>|--tooling] [--check] [--dry-run] [--json] [--cwd <path>]` — rejoue, après une montée de
version, les quatre gestes que `npm install` ne fait pas, chacun par SON implémentation :
`refreshAgentsGuide` (bloc framework d'`AGENTS.md`, `scaffold/agentsGuide.ts` — même garde monorepo
que `create module`, et un `AGENTS.md` ABSENT n'est pas recréé), `syncSkillPointers` (`ai:sync`),
`runAppContributions(root, dry, true)` (`scaffold:sync --update`), `syncEnvExample` (`env
--example` — le modèle dérive AUSSI des raccourcis des modules installés : une montée le
désynchronise, et `verify` tombait sur `env:check`). Plus, sous npm, `allowScripts` complété des
entrées du gabarit absentes (`scaffold/allowScripts.ts#missingAllowScripts`, la règle que rend le
gabarit ; une entrée présente n'est jamais touchée) — seule écriture au `package.json` sans `--to`,
et faite AVANT l'installation avec `--to`. `--check` = simulation, sort
en 1 si `isUpgradePending` (copie retouchée, absence, orphelin, relais d'image n'y comptent pas :
rien ne se tranche sans humain) ; sa dernière ligne (`renderCheckVerdict`, sur
`upgradePendingReasons`, la même règle) NOMME les familles en retard et dit que « À trancher à la
main » n'y entre pas — sans elle, ce bloc rendu en dernier passait pour la cause du 1. `doctor` réutilise le même jugement (`checkAgentsGuide`, famille
« Fraîcheur du build ») — une règle, une implémentation. Le bloc se juge sur son RENDU, jamais sur
une version inscrite : il n'en porte pas.

**Framework en source locale** (`file:`, `link:`, chemin — archives avant publication, `create app
--link`) : `upgradeRanges.ts#localFrameworkSources` les nomme, et `upgrade` ne propose plus `--to`
(il viserait le registre). Le geste nommé est `--tooling` : `alignManifest(root, null, …)`, la
MÊME écriture que `--to` sans plage du framework ni relance — l'outillage relevé, une installation.
`--tooling` et `--to` s'excluent (`--to` relève déjà l'outillage).

`nodefony man [--path]` : `man nodefony` ne trouve la page qu'en installation GLOBALE ; cette
commande ouvre celle du paquet du projet. La présence de `man` se CONSTATE (échec du lancement →
69 + chemin), jamais par `process.platform`.

## `nodefony ai:mcp --agent` — déclarer la porte CHEZ l'agent, par SA CLI

`nodefony ai:mcp [--agent <claude,gemini,vibe,codex|all|none>] [--remove]`. Après avoir écrit
`.mcp.json`, la commande déclare la porte chez chaque agent demandé **en appelant sa ligne de
commande** — jamais en écrivant son fichier de configuration. Frontière : _Nodefony possède le
JETON et l'URL, l'agent possède le format de sa déclaration._ La table unique vit dans
`cli/agentTargets.ts` (cœur), consommée AUSSI par `security:mcp:token` (module `security`) qui y pose
le secret : deux tables auraient divergé au premier agent ajouté d'un seul côté.

**Aucun agent est un CHOIX, pas un oubli.** Sans `--agent`, en terminal, une case à cocher propose
les agents présents **rien de coché** ; entrée sur une liste vide ne touche à rien et le DIT
(« tu codes seul, c'est un choix »). Hors terminal, sans `--agent`, rien n'est déclaré : écrire
dans la configuration d'un autre outil ne peut pas être un effet de bord. `--agent` refuse une clé
inconnue en nommant celles qui existent (exit `64`), jamais en l'ignorant.

⚠️ **Ce que le code de sortie ne dit pas.** Mesuré : `gemini mcp remove nodefony` répond « not found
in project settings », **sort en 0**, et laisse l'entrée que `gemini mcp add` venait d'écrire. Le
verdict se prend donc au CONSTAT — la commande de lecture de l'agent (`argvList`), relancée après
le geste : porte encore là après un retrait ⇒ état `sans-effet`, dit tel quel. Sans lecture possible
(Vibe n'a pas de `mcp list`), on ne prétend rien.

⚠️ **La CLI de l'agent est lancée depuis la RACINE du projet** (`cwd: projectRoot`), jamais depuis
le dossier de l'appelant : un agent en portée projet écrit relativement à SON répertoire courant,
et la commande créait sinon un second `.gemini/` dans un sous-dossier, invisible à l'agent.
Constaté au disque — aucun code de sortie ne le signale.

**Portée : lire ≠ écrire.** Les quatre agents savent LIRE une configuration de projet ; seuls deux
savent en ÉCRIRE une. `codex mcp add` répond « Added **global** MCP server », et Vibe subordonne la
persistance à la source `user` (`persist_allowed`). Leur portée projet existe (`.codex/config.toml`,
`.vibe/config.toml`) mais elle est conditionnée à un dossier **de confiance** — un geste de sécurité
qui appartient à l'utilisateur, dans son agent. On passe donc par leur CLI, donc en global, **et on
l'annonce** : deux applications Nodefony sur un poste se disputent sinon le même nom de serveur, et
la seconde efface la première. L'écrasement d'une déclaration visant une AUTRE URL est signalé.

## `nodefony git:hooks` — hooks git natifs, zéro dépendance (standalone 0-boot)

`nodefony git:hooks [--dry-run] [--json] [--cwd <path>]` — pose `.githooks/`
(`pre-commit` = typecheck+lint LÉGER, `pre-push` = `verify`) et
`git config core.hooksPath`. **Natif exprès** : husky v9 n'est qu'un habillage
de `core.hooksPath`, et un `postinstall` est refusé pour les mêmes raisons
qu'`ai:sync` (`--ignore-scripts`, vecteur d'attaque) — la pose est un geste
explicite. Doctrine : le hook local reste léger, le filet complet est la CI.

Architecture en deux morceaux, comme `env`/`card`/`ai:sync` :
`cli/gitHooksReport.ts` = composition **PURE** (`renderGitHook`/`planGitHooks`/
rendu) ; `cli/gitHooks.ts` = adaptateur (`installGitHooks` — lecture, écriture,
`git config`). **Deux appelants, une implémentation** : la commande, et
`create app --git-hooks` (question `advanced` de la spec — jamais posée en
dialogue, le défaut SANS hooks est la doctrine). Le scaffold pose les hooks
ENTRE `git init` et le commit initial (ils entrent dans le premier commit) et
ce commit passe en `--no-verify` : le hook fraîchement posé s'exécuterait sur
du contenu tout juste généré, sans `node_modules` en `--no-install` — son
premier geste serait de bloquer la création de l'app qu'il sert.

Trois refus, tous TOTAUX (rien d'à-moitié posé, exit `CANTCREAT`) : un hook
existant **sans le marqueur d'appartenance** (`GIT_HOOKS_MARKER`) n'est JAMAIS
écrasé · un `core.hooksPath` déjà posé ailleurs n'est pas volé · hors dépôt
git = `UNAVAILABLE` + « git init ». ⚠️ **Un `core.hooksPath` relatif se résout
depuis le TOPLEVEL git**, pas depuis l'app : app en sous-dossier d'un monorepo
→ la valeur posée est `apps/<x>/.githooks` (vue du toplevel), calculée sur des
chemins passés par `realpath` — git rend `/private/var/…` quand l'appelant
tient le symlink `/var/…`, et sans ça `path.relative` fabrique un `../../..`
qui sort du dépôt : les hooks ne s'exécutent alors jamais.

## Scaffold — `cli/scaffold/` + `cli/create.ts` (3 fronts, UN moteur)

`nodefony create app [name] [--dir <path>] [--force] [--yes] [--preset <complete|minimal>]
[--frontend <none|react|vue|angular>] [--link|--no-link] [--git-hooks] [--demo] [--verbose]` — **standalone 0-boot**
(fast-path `CliKernel.start`, cas nominal HORS projet : `npm create nodefony@<canal>` — jamais
`npx nodefony create app`, qui hors d'une app installe le `latest` de npm ; la commande affichée
par une page se calcule par `cli/installCommand.ts#createAppCommand`).

**Sortie COURTE hors dialogue** (`--yes` ou hors terminal, sauf `--verbose` — `isCompactCreateOutput`) : la consigne « lis AGENTS.md » sort JUSTE après l'annonce (`renderAgentBrief`), la liste des fichiers se résume par dossier (`summarizeWrittenFiles`), le journal d'install/build n'est rendu qu'en cas d'échec (`runPostStep`), `doctor` sain = une ligne. Mesuré : 24,5 Ko → 1,6 Ko, consigne de l'octet 20 776 à 61 — à la fin d'une sortie longue, un agent ne la lit jamais (il range la sortie dans un fichier). En dialogue, sortie complète, consigne en fin.

L'app naît **agent-ready** : `AGENTS.md` racine — la **PORTE**, budget **20 Ko**
(devise + générateurs + vérités universelles + gates + renvoi aux skills), dans un
bloc `<!-- nodefony:start/end -->` ; **tout ce qui est hors marqueurs appartient à
l'utilisateur** et n'est jamais réécrit. Le savoir-faire du framework n'est **jamais
copié dans le projet** : il vit dans les skills livrés par npm
(`node_modules/@nodefony/devkit/skills/`), pointés dans `.agents/skills/` — ils suivent
la version installée, quand une page copiée se fige au jour de sa création. Le budget
n'est pas un goût :
Codex CONCATÈNE les `AGENTS.md` de la racine au cwd et tronque **en silence** à
32 KiB (`project_doc_max_bytes`) — avant le découpage la porte faisait 63 331 o, et
deux outils de lecture sur deux la refusaient en bloc. Avec `CLAUDE.md` pointeur
(écrit seulement s'il n'existe pas), **et les pointeurs de
skills dans `.agents/skills/`** (`syncSkillPointers`, appelé APRÈS l'install — les skills
vivent dans `node_modules` — et AVANT `git init`, parce que ces fichiers sont faits pour
être versionnés). Sans ce geste, le lot ne servirait qu'à qui connaît déjà `ai:sync` :
personne n'apprend un verbe absent. Régénération BORNÉE :
`create module` réécrit le seul BLOC entre marqueurs depuis l'état réel (inventaire
`modules/*`) ; la page de l'utilisateur, autour, est intacte (`renderProjectAgents`/`replaceFrameworkBlock`, `agentsGuide.ts`). Sans frontend, `GET /` répond (HomeController JSON accueil — avec
front, `AppController` tient `/`). Suites franches : e2e EXCLUS de
`vitest.config.ts`, ciblés par `vitest.e2e.config.ts` seule (`npm test` n'affiche
jamais de skipped-vert).

> **Le dépôt ne teste pas ce qu'il GÉNÈRE** : ses assertions lisent des chaînes dans des
> fichiers rendus. Toute évolution des gabarits, de la grammaire de champs ou du moteur se
> prouve en générant une app et en lui faisant passer SES gates (install → typecheck → test →
> HTTP réel), plus un agent lâché dedans. Protocole, décor, bancs et interprétation des
> échecs : skill **`nodefony-devkit-bench`** — le charger AVANT de conclure, pas après un
> résultat rouge.

`nodefony create front <name> [--frontend <react|vue|angular>] [--route </page>]
[--module <nom>]` — ajoute un frontend Vite à une cible SANS front (app `none` ou
module) : coquille HTML (brique PARTAGÉE `templates/shared/front-shell/` — la même
que `create app`, zéro dérive), la page du moteur — la MÊME vitrine que `create app
--frontend` (`runFrontScaffold` : un squelette à part, tenu en double, faisait recomposer
à la main la liaison temps réel), controller de page
(`renderDocument(name, cspNonce)` — TSDoc = tout le flux dev HMR/prod/CSP/proxy),
registrar `register<Name>Entry` (fichier dédié documenté) ; wiring AUTO
`@controllers` + hook `onKernelBoot` (inséré si absent — un hook EXISTANT n'est
jamais édité : note actionnable) ; deps du framework ajoutées au package.json si
absentes **et remontées en `depsAdded`**, donc INSTALLÉES par la commande (même chemin
que `create entity` ; `--no-install` nomme la commande à lancer) — déclarées sans être
installées, elles cassaient le premier `verify` au typecheck (#652) ; bloc d'`AGENTS.md`
régénéré par `refreshProjectAgents`, qui lit LUI-MÊME le nom de l'app (`name` du
manifeste, sinon le dossier) — passé par chaque appelant, il divergeait de celui de
`doctor` dès que le dossier ne portait pas le nom ; **`tsconfig.json` de la cible complété comme si elle était née avec ce
front** (`wireFrontTsconfig` : entrée `include`, `jsx` du moteur, `vite/client` pour
une app — règle portée par `FRONTEND_PARAMS.tsInclude/tsJsx`, éprouvée contre une
app NÉE avec le moteur). Sans lui, le typecheck ne lisait pas le front et le lint
typé le lisait sans `lib` (#515). Une entrée impossible à poser est NOMMÉE en note. Gardes : cible avec `frontend/index.html` → throw ; `@nodefony/frontend`
absent de l'**APPLICATION** → throw actionnable. Absent du seul **module** visé, il
y est POSÉ en peer : un module local est un workspace, rien ne s'y installe pour
son compte propre, et exiger une édition manuelle du `package.json` revenait à
réclamer à la main ce que ce scaffold existe pour écrire (mesuré sur un agent
tiers). Le framework front (`react`/`vue`/`@angular/*`) part en
**`devDependencies`** — aucun fichier hors `frontend/` ne l'importe, Vite l'inline
dans le bundle, et `npm prune --omit=dev` doit pouvoir le retirer de l'image.

**Versions npm des templates** : les paquets `nodefony`/`@nodefony/*` sont émis en
`^<%= it.nodefonyVersion %>` (version du paquet qui scaffolde — une release ne
réécrit RIEN) ; toutes les versions TIERCES vivent dans le catalogue UNIQUE
`scaffold/versions.ts` (`SCAFFOLD_VERSIONS`, consommé par `package.json.tpl` via
`it.pkg` et par `FRONTEND_PARAMS`) ; un test anti-dérive du banc compare le
catalogue aux manifests du monorepo (même MAJEURE exigée).

`nodefony create module <name> [--controller <none|hello|rest|duplex|realtime|example>]
[--no-service] [--command] [--frontend <none|react|vue|angular>] [--description "…"]
[--no-install]` — scaffold **IN-PROJECT** d'un module applicatif : `modules/<name>/` =
**workspace npm** (package + `rolldown.config.ts` via `nodefony/bundler` + schéma Zod
`config/config.ts` + builder `defineModuleConfig.ts` + `docs/` + tests vitest ;
`AGENTS.md` local **toujours rendu** — précédence « le plus proche gagne »). Câble l'app :
`workspaces: ["modules/*"]` + scripts `build`/`typecheck`/`test`/`clean` chaînés
(forme du gestionnaire du projet — `packageManagerWorkspaceRun` : `npm run X --workspaces
--if-present`, `pnpm -r --if-present run X`, `yarn workspaces run X`, `bun run --filter
'./modules/*' X` ; bun réécrit `npm run` et ignore `--workspaces` → boucle infinie ; build des
modules AVANT l'app) + `use("@<app>/<name>", {})`
dans le manifeste `modules` (insertion GARDÉE : crochet fermant APPARIÉ, ancre absente = note
actionnable). **Zéro template dupliqué** : le controller et le front sont rendus par les
scaffolds `controller`/`front` EXISTANTS, ciblés sur le module (`--module`). Gardes AVANT
écriture : hors projet · module existant (sauf `--force`) · brique absente de l'app
(`@nodefony/realtime` pour `--controller realtime|duplex`, `@nodefony/frontend` pour un front).
Puis `npm install` (le symlink de workspace **est** ce qui rend le module chargeable) + build.

⚠️ **Le dossier se CONSTATE, et `--dir` choisit parmi les dossiers DÉCLARÉS.** `modules/` n'est que
le layout d'une application : un monorepo de paquets scopés y fait naître un paquet publiable
(`moduleLayout.ts#resolveModuleLayout`), et un dépôt qui déclare plusieurs dossiers vise le sien par
`--dir src/modules` ou `--dir src/modules/<nom>` (`moduleLayout.ts#selectModuleDir`, porté par
`IScaffoldRequest.target` — `dir` reste le point de départ de la recherche du projet). Dossier non
déclaré → refus avant tout fichier. `--dir` était lu SANS EFFET : le module partait dans le premier
dossier scopé sans un mot. La garde qui protège l'`AGENTS.md` écrit à la main se juge sur le layout
du DÉPÔT, jamais sur le dossier visé — un module privé du framework reste dans un dépôt de paquets.

⚠️ **Une brique se juge ATTEIGNABLE** (`agentsGuide.ts#readAppDependencyNames` : dépendances + paquets des
workspaces déclarés). Ne lire que les dépendances refusait `--controller realtime` dans le dépôt du
framework (où `@nodefony/realtime` est un workspace) et faisait AJOUTER par `create front` une
dépendance racine vers un paquet qui y vit déjà.

> **Pourquoi un workspace npm** : `Kernel.loadModule` importe un module PAR SON NOM → il doit être
> résolvable par npm. Bénéfice : le module naît paquet (publiable tel quel). Cf `resolveModuleEntry`
> (§ ci-dessous) — sans lui, ce nom n'était pas résolvable depuis l'app.

`nodefony create controller <name> [--kind <hello|realtime|rest>] [--route </api/x>]
[--module <nom>]` — scaffold **IN-PROJECT** (lancé DANS une app : `findProjectRoot`
remonte au `nodefony.config.ts`, refus propre hors projet). Cible = app racine ou un
module local (`listTargets` : app + `modules/*/` — consommé par le CLI ET le futur
formulaire Studio). **`--module` accepte le nom npm (`@app/blog`) ET le nom court
du dossier (`blog`)** — celui qu'on a tapé pour créer le module ; ambigu (deux
dossiers de workspaces, même nom court), il est refusé en NOMMANT les candidats.
Une seule implémentation, `resolveScaffoldTarget`, appelée par les cinq scaffolds
in-project : la résolution y était recopiée à l'identique, donc corrigeable cinq
fois. Saveurs : `hello` = GET + WS echo MÊME classe (défaut — le
différenciateur) ; `realtime` = sous-classe `RealtimeController` (@nodefony/realtime :
canal `<nom>:events` décoré `@RealtimeChannel` + action `<nom>:ping`, TSDoc = snippet
client `NodefonySocket`) — garde actionnable si la dep manque (preset minimal) ;
`rest` = CRUD HTTP pur (`@Get/@Post/@Put/@Patch/@Delete`, entrée par `schema`, aucun WS),
écritures sous `@CsrfProtect()` et exemples curl qui portent le jeton quand `@nodefony/security` est là. Wiring AUTO de
l'`index.ts` cible (`wireDecoratorList` : import + insertion `@controllers([...])`,
édition textuelle gardée — toute ambiguïté = throw actionnable, jamais de fichier
corrompu). Nom normalisé (`blog-post`→`BlogPostController`, suffixe strippé) ; route
défaut `/api/<kebab>` (couverte par la zone firewall du manifeste généré). Noms de
fichiers de templates : token `__NAME__` (`templates/controller/<kind>/.../__NAME__.ts.tpl`).

**`--kind mcp [--expose local|oauth|mixte]`** — la porte MCP d'APPLICATION (#602) : controller mince
(`gate.serve`), route défaut **`/mcp/<kebab>`** (`/mcp` pour une porte nommée `mcp`) ; dans un
MODULE, sous son préfixe : **`/<module>/mcp[/<kebab>]`**, route nommée `<module>[-<kebab>]-mcp` (chemins
et noms de route sont globaux à l'app — préfixe = `declaredModuleName`, celui des commandes) — HORS de
`/api`, que le pare-feu de session ferme et où il répondrait avant la porte un 401 sans défi
RFC 9728 ; hors zone comme `/nodefony/mcp`, jamais par `bypassFirewall` (réservé au cœur, gate de
conformité du banc), `nodefony/mcp/<kebab>-gate.ts` (`defineMcpGate`, liste EXPLICITE d'outils —
jamais `"modules"`, qui publierait par héritage), `<kebab>-tools.ts` (deux exemples : lecture
courte, opération longue avec progression/annulation), `tests/<kebab>-gate.test.ts`
(`gate.respond`, sans serveur). `oauth` ajoute `allowRemote`, `authorization` (émetteur ET
ressource tirés de `publicBaseUrl` de `nodefony/config/security.ts` — une seule règle, jamais
recopiée) et `<Pascal>GateService` (`publishedProtectedResources()`, câblé `@services`) : sans
lui, le défi `401` désigne un document en 404. `mixte` = `oauth` + `anonymous: true` : sans jeton,
`_echo` seul ; `_batch` porte `scopes: ["<kebab>:write"]` (la note donne `--scope`), et ce scope est RÉSERVÉ à `ROLE_ADMIN` dans `grantableScopes` de `nodefony/config/security.ts` (`wireGrantableScope` — sans déclaration, tout compte l'obtiendrait en le demandant ; ancre absente = note à coller). Gardes AVANT écriture (`checkMcpGateScaffold`) :
`@nodefony/ai` absent · nom `nodefony*` (outils réservés) · `--role` (une porte se protège par
jeton, pas par session) · `oauth` dans un module (décision d'APPLICATION), sans
`@nodefony/security`, ou sans `publicBaseUrl`. L'audience de dev n'est PAS insérée dans
`jwt.audiences` : la note donne la ligne. Banc : `verify-generated.mjs` génère les deux
expositions et les frappe en production.

`nodefony create service <Nom> [--description "…"] [--module <nom>]` — scaffold
**IN-PROJECT** d'un service injectable dans `<cible>/nodefony/service/<Nom>Service.ts`,
accompagné de son interface (`nodefony/interfaces/I<Nom>Service.ts`). Classe
`@injectable()` `extends Service`, avec les DEUX noms explicités en TSDoc : le décorateur
nomme la CLASSE (`@Inject("…")`), le `super("nom", …)` nomme l'INSTANCE
(`container.get("…")`). Gabarit `templates/service/` **autonome** — aucune dépendance à un
`config/config.ts`, contrairement au service rendu par `create module`
(`templates/module/service/`), qui lui vit toujours à côté de son schéma Zod : une cible
in-project n'en a pas forcément. Wiring : `wireDecoratorList(…, "services")` — **seul
décorateur que le moteur CRÉE quand il manque** (`app/base` ne rend jamais
`@services([...])`, donc refuser aurait rendu la commande inutilisable à la racine d'une
app) ; l'import `{ services }` est posé dans la même passe, et l'ancre tolère
`export class X extends Module`.

> **Pourquoi cette commande existe** : mesuré au banc de découvrabilité — en décor
> ISOLÉ (sans accès aux sources du framework), un agent chargé d'écrire un service
> produit une classe à méthodes `static`. Elle compile, elle marche, et elle reste
> invisible au conteneur. La cause n'était pas un défaut de documentation mais une
> ABSENCE : `@injectable` n'apparaissait nulle part dans une app fraîche, et
> `nodefony/service/` n'était atteignable que comme sous-produit de `create entity`.

`nodefony create command <action> [--phase <onReady|onRegister|onPostReady>]
[--description "…"] [--service] [--module <nom>]` — scaffold **IN-PROJECT**
d'une commande CLI dans `<cible>/nodefony/command/<Action>Command.ts`. Le nom
complet est **DÉRIVÉ** : `<module>:<action>`, où le module est celui que
l'`index.ts` de la cible DÉCLARE (`super("blog", …)`) — pas le nom npm du paquet
(`@app/blog`), qui peut différer et n'existe pas au runtime. Écrire le préfixe
soi-même est toléré (strippé) ; le donner SEUL (`create command blog` dans le
module `blog`) est refusé — `blog:blog` n'est la commande de personne. Wiring
AUTO : import + `this.addCommand(X)` inséré **juste après le `super(…)`** du
constructeur (`wireCommandCall` — l'ancre est le `super`, seule ligne dont
l'existence est garantie ; un appel AVANT lèverait « must call super before
accessing this »). `--service` fait appeler le service de la cible par sa **clé
de conteneur**, et refuse AVANT d'écrire s'il n'y a pas de service appelable
(`nodefony/service/*Service.ts` exposant `greet()`) — plutôt que de produire un
appel qui ne compile pas. `create module --command` **délègue** ici (zéro
template dupliqué, même patron que controller/front) : la classe porte donc
l'ACTION (`HelloCommand`), pas le module — un module peut avoir N commandes.

> ⚠️ **Gabarits eta : ce que le gabarit écrit est ce qui sort** (`ETA_OPTIONS`,
> `autoTrim: false` — le défaut d'eta avalait le saut qui suit un tag en fin de ligne).
> Le piège restant est l'inverse : un bloc conditionnel ouvert SUR la ligne précédente
> (`….<% if (x) { %> * suite`) recoud deux lignes de TSDoc. Ouvrir un bloc en DÉBUT
> de ligne. Contrôlé par un test de FORME (`/^ \*.*\S \*( |$)/m`), que les
> assertions de contenu ne voient pas.

`nodefony create notification <nom> [--kind <famille>] [--module <nom>]` —
scaffold **IN-PROJECT** d'un gabarit de courriel (`engine.ts#runNotificationScaffold`).
Copie `templates/notification/emails/<famille>/` (12 familles,
`spec.ts#NOTIFICATION_KIND_CHOICES` ; publicitaires : `NOTIFICATION_PROMOTIONAL_KINDS`)
dans `nodefony/notifications/<nom>/`, puis rend `tests/<Pascal>Notification.test.ts`.

- **COPIE BRUTE, jamais `renderLayer`** : les fichiers sont des gabarits Eta que le
  moteur interpréterait (puis refuserait pour leurs `<%` restants). Ce sont donc les
  fichiers EXACTS que `@nodefony/notification/tests/scaffoldEmails.test.ts` compose et
  passe à `checkEmail` — une famille neuve s'ajoute à la spec ET en dossier, ce banc
  refuse l'un sans l'autre.
- Refus sans `@nodefony/notification` dans `readAppDependencyNames` (constante
  `NOTIFICATION_PACKAGE`, comptée comme déclarée par la garde anti-dépendance fantôme).
- Sans `--kind`, un nom qui EST une famille la désigne (`request.answers.kind`, pas la
  réponse résolue, qui porte le défaut). Référence `module:nom` dans les notes et le TSDoc
  du test ; le test lui-même lit son dossier voisin par le nom seul.
- `preview.json` commun aux langues : données NEUTRES, mise en forme `Intl` dans le gabarit.

`nodefony create entity <Nom> [champs…] [--id <uuid7|uuid4|serial>] [--soft-delete]
[--no-timestamps] [--no-controller] [--no-service] [--no-tests] [--route </api/x>]
[--module <nom>] [--connector <nom>] [--domain <nom>] [--dialect <sqlite|postgres|mysql>]
[--table <nom_sql>] [--column-case <camel|snake>] [--id-name <colonne>]` — scaffold
**IN-PROJECT** de la chaîne complète : description **PORTABLE** de la table
(`nodefony/entity/<Nom>.ts` : `defineTable` de `@nodefony/drizzle`, `<Nom>Row = RowOf<…>`,
descripteur `defineEntity` — `buildPortableEntityCodegen`), déclinée au démarrage pour le
dialecte du connecteur. Table Drizzle **native** (`buildEntityCodegen`) seulement avec
`--dialect` EXPLICITE, ou quand une `ref:` vise une entité encore native (note qui dit comment
porter). `date` tapé = `kind: "datetime"` ; `=valeur` = `default` (DEFAULT SQL + JS), sauf colonne
du contrat `User` (`defaultJsOnly` → `defaultFn`) ; `User` régénéré = clé `text`, chaînes du
contrat en `text` (`fromContract`) ; garde anti-écrasement lit le bloc `columns`
(`extractSpecColumnNames`) ; `doctor` relève une entité portable sans jamais la dire divergente,
schémas Zod d'entrée (`<Nom>.schema.ts` : `create…Schema` + `update… = create.partial()`),
service CRUD (`extends AbstractCrudService`, validation dans `beforeCreate`/`beforeUpdate` →
**tous les transports** en profitent ; repository résolu au **premier usage** car l'ORM ne
se connecte qu'à `onBoot`), controller (`extends ResourceController` — lectures en
`methods: ["GET","WEBSOCKET"]` = REST **et** socket dans la même méthode ; 201+`Location`,
204, 404, 422, `@Idempotent({required:false})` = mode souple), tests vitest (sqlite mémoire).
Champs : `nom:type[?][:index|:unique]` · `ref:<Entité>` · **non-null par défaut**, `!` REFUSÉ (types :
`string text int float bool json date uuid enum char decimal`) — analyse + traduction dans
`scaffold/entityFields.ts` (module PUR, 3 dialectes). **Index de TABLE** :
`--index "colA,colB"` / `--unique "colA,colB"`, **répétables** (un par index) — les seuls à
porter PLUSIEURS colonnes, donc les seuls qui expriment comment une table réelle est
interrogée (mesuré : sur les 73 index du schéma Umami, **28 sont composites**). **Épouser une
table EXISTANTE** : `--table` (nom SQL littéral — la pluralisation ne se devine pas à l'envers),
`--column-case snake` et `--id-name`. Ces trois-là ne touchent QUE le SQL — la propriété
TypeScript reste `id`/`siteId`, parce que le service, le controller, le tri par défaut et les
tests générés la nomment ainsi : faire suivre le TS aurait transformé un réglage de nommage en
refonte de la chaîne. Dimensionné sur un schéma réel : des 134 renommages qu'exige Umami,
**115 sont le passage mécanique au `snake_case` et 18 la clé primaire** — d'où deux réglages
globaux plutôt qu'un dictionnaire par champ. Le nom d'index, objet SQL, suit la casse des
colonnes ; les colonnes VISÉES restent nommées côté Drizzle (`t.siteId`). Question de
spec de type `"list"` : chaque valeur reste entière, là où la normalisation en texte fondrait
deux index de deux colonnes en un de quatre. Colonne inconnue, répétée, ou implicite absente
(`createdAt` sans horodatages) → **refus AVANT écriture**, avec les colonnes disponibles ;
même jeu de colonnes déclaré par `:index` ET `--index` → **un seul index émis** (sinon la
création de la table échoue au démarrage). **`ref:` ⇒ colonne INDEXÉE d'office**
(sauf `:unique`, qui pose déjà l'index) : c'est la colonne de jointure (`?include=` = `IN (…)`).
L'index n'est PAS la FK — un `JOIN` n'exige aucune contrainte —, et la **contrainte d'intégrité
est émise EN PLUS** : `.references(() => <cible>Table.id, { onDelete })`, avec l'import de la
table visée. **La politique d'effacement se DÉDUIT de la nullabilité, elle ne s'écrit pas** :
`author:ref:User` (obligatoire) → `restrict`, `author:ref:User?` → `set null`. `set null` sur une
colonne obligatoire est refusé par MySQL à la création (errno 1830) et explose au premier
effacement ailleurs ; `cascade` n'est jamais un défaut et s'écrit à la main dans la table générée.
Une relation vers SOI (`parent:ref:Category` dans `Category`) ne s'importe pas et porte
l'annotation `AnySQLiteColumn`/`AnyPgColumn`/`AnyMySqlColumn`, sans laquelle le fichier rendu ne
compile pas. Wiring : `wireEntitiesDecorator` **crée** `@entities([...])`
s'il n'existe pas (import **nommé** — un descripteur n'est pas un default), + `@controllers`.
Gardes AVANT écriture : hors projet · aucun ORM dans la cible NI l'app (`resolveEntityOrm`) · entité déjà
déclarée · **nom RÉSERVÉ par un module du framework** (`scaffold/reservedEntities.ts` : `User`,
`session`, `access_token`, `audit_event`… ; casse et séparateurs ignorés — registre ORM PLAT, un
homonyme dépossède le module et l'app ne démarre plus sur un message de « colonne inconnue » ;
table tenue honnête par le gate `NF_RUN_CLI_BOOT=1` de `CliIntegration.test.ts` qui la confronte à
`nodefony inspect entities --json`) · champ invalide. Ajoute `drizzle-orm` au `package.json` de
l'app si absent (le code produit l'importe EN DIRECT — sans la dep, seul le hissage npm sauvait
la résolution, absent en `--link`) et l'ANNONCE (`npm install` requis). **La SUPPRESSION naît gardée** : `@IsGranted("ROLE_ADMIN")` sur `destroy` dès que
`@nodefony/security` est dans les deps de la cible — le gabarit `rest` de `create controller`
protège déjà le même DELETE, et deux générateurs qui produisent la même route destructrice ne
peuvent pas avoir deux doctrines. Sans le module, la garde n'est pas émise (le décorateur
n'existerait pas) et le TSDoc DIT que la route n'est protégée par rien, avec le geste pour la
protéger. Le décor e2e généré fournit les identités qui vont avec (`adminLogin`, `NF_ADMIN_PASSWORD`
posé pour la suite seule : la production ne sème aucun compte sans mot de passe explicite ; et un
compte SANS rôle, `userLogin`, semé par `security:user:add` après le démarrage), et le test e2e
d'entité éprouve les TROIS faces — l'admin supprime, l'anonyme est refusé, le compte sans
`ROLE_ADMIN` reçoit 403 et la donnée survit. Seule la troisième mord quand on RETIRE
`@IsGranted` : l'anonyme est refusé avec ou sans elle. Toutes les requêtes du cycle portent le
jeton anti-CSRF (`csrfHeaders`, semé par `GET …/auth/me`), puisque les QUATRE écritures naissent
sous `@CsrfProtect()` quand `@nodefony/security` est là — la doctrine du skill `nodefony-protect-route`
(« toute action qui écrit »), une seule pour le générateur et le skill. Mesuré avant correction, sur une application réelle : le CRUD généré répondait **204 à un
DELETE anonyme** (banc de découvrabilité, tâche 20). **Dit la vérité** : la
table naît au prochain boot dev (`CREATE TABLE IF NOT EXISTS`) — SAUF si le connecteur versionne
déjà une migration (cas de toute app `complete`) : le démarrage est alors en `migrate`, et c'est
la COMMANDE qui écrit puis applique la migration de la table neuve (`create.ts#runEntityMigration`,
même doctrine que `runInitialMigration` ; `--no-migrate` s'en dispense, et rend le conseil
`orm:generate --name <table> --apply`). Le moteur le signale par le champ structuré `migration`
du résultat — absent pour une entité RÉGÉNÉRÉE (sa migration peut retirer une colonne : décision
humaine), pour `User` et MongoDB. Garde : le SQL écrit ne doit toucher QUE la table neuve
(`tablesTouchedBySql` — `ON` lu derrière un index seulement, `REFERENCES` ignoré) ; sinon des
entités modifiées attendaient, la migration est écrite et NON appliquée, et les tables en trop
sont nommées. Une migration tentée et ratée sort en 70 (`createExitCode`) ; empêchée par la
CONFIGURATION — base injoignable, `orm:generate` qui sort en 78, ou entité `--dialect` d'un autre
moteur que son connecteur (`foreignDialect` du résultat : migration NON tentée, écart nommé) — elle
sort en 78 (étape `blocked`). Le versionnement est
jugé par `connectorVersionsMigrations`, la règle du cœur que Drizzle lit aussi ; un champ ajouté **qui accepte le
vide** est posé au boot suivant, un champ **obligatoire** ne l'est jamais (`orm:reset`, ou une
migration), et la production s'applique par `orm:migrate`. Design + alternatives rejetées :
`create-entity-design-2026-07` (mémoire IA `core-dev/audits/`).

**Architecture 3 fronts** (préparée pour Studio — créer app/module/entity depuis
l'admin web) :

- `scaffold/spec.ts` — questions DÉCLARATIVES 100 % JSON-able (name, preset,
  frontend, link `askIf: hasCheckout`) : contrat unique des trois fronts.
  Ajouter un choix = une entrée ici, aucun front à modifier.
- `scaffold/engine.ts` — moteur PUR (`resolveAnswers` valide/défaute contre la
  spec ; `runScaffold` rend les templates) : zéro I/O terminal, appelable par
  argv, readline ou un futur endpoint data plane. Publié par le sous-chemin `nodefony/cli` (`runScaffold` et sa famille ; sur l'entrée
  principale ils sont DÉPRÉCIÉS, retrait 11.0, #1330 — garde `tests/cliToolingSubpath.test.ts`) ;
  `getScaffoldSpec` reste sur `nodefony`.
- `scaffold/interactive.ts` — front terminal : chaque question de la spec est
  traduite en `IQuestion` (`scaffoldQuestion`) et posée par `ask()` (moteur
  unique `cli/question.ts`, flux injectables → testé par octets). En TTY sans `--yes`,
  les questions non couvertes par les flags sont posées + récap + confirmation ;
  hors TTY (CI, spawn) = défauts de la spec, stable pour les scripts.
  Une question marquée `compose: "entityFields"` (les champs de `create entity`)
  se pose UN CHAMP À LA FOIS (`entityFieldsDialog.ts` — nom, type en liste,
  taille, valeurs, cible, facultatif, contrainte, défaut) : chaque champ est écrit
  par `formatEntityField` (l'inverse exact de `parseEntityFields`) puis JUGÉ par
  l'analyseur, et le récap montre la ligne de commande équivalente. La réponse
  garde sa forme — script et Studio la fournissent toujours entière. Studio a sa
  propre sérialisation, confrontée à `formatEntityField` (`entityFieldsParity.test.ts`).
- `create.ts` — adaptateur argv (flags → réponses partielles) + orchestration.
- ⚠️ **Rien de ce que le CLI charge à CHAQUE lancement n'importe le moteur** (#1290) : les
  listes de choix (`scaffold/choices.ts`), les pages d'aide (`upgradeUsage.ts`, `aiMcpUsage.ts`), le
  bloc `AGENTS.md` que `doctor` juge (`scaffold/agentsGuide.ts`) et l'état des jetons
  (`aiMcpTokens.ts`) vivent à part, et `run*Command` se charge par `import()` à l'exécution.
  Un import statique de `engine.ts`, `create.ts`, `upgrade.ts` ou `aiMcp.ts` depuis le noyau
  remet ~1,3 Mo de sources dans chaque serveur.

**`--demo` (#747)** — la démo naît module PRIVÉ `modules/demo/`, posé par le moteur de
`create module` (sous-scaffold dans la MÊME transaction, après `renderProjectAgents` pour que le
bloc d'`AGENTS.md` l'inventorie). Exige `complete` : la spec efface la réponse sous `minimal`
(`askWhen`), donc un `--demo` EXPLICITE y est refusé par `dispatchScaffold`, avant tout fichier.
Les scaffolds in-project lisent la racine par `findProjectRoot(dir, writer.exists)` : sans le
prédicat de la transaction, l'application en cours de création est introuvable.
Le CONTENU (`templates/demo/server/`) est rendu PAR-DESSUS le module (même transaction, dernière
écriture gagnante : `index.ts`, `config.ts`, test) ; ses imports entrent en peers
(`declareImportedPeers`). Rien dans l'application : routes sous `/demo`, zone `demo-partner`
apportée par la clé `module-security` de sa config, `resource` écrite en CHEMIN (security la rend
absolue contre `jwt.issuer` — d'où `NF_JWT_ISSUER` posé, sous `it.demo`, dans le décor e2e, le
compose et le travail de migration : sans lui la production refuse). Secret machine = champ du
module (`.meta({ env: "NF_KEYCLOAK_MACHINE_SECRET" })`), rempli dans `.env`. Commande
`demo:partner:call` : ne lit aucune variable, tout vient du pare-feu, de `keycloak` et de la config
de la démo. **Une seule fonction de rendu** : `renderDemoModule` (squelette privé + couche démo, sans
câbler d'hôte) ; `create app --demo` passe par la même couche (`renderDemoLayer`). L'application
RACINE du dépôt la rend dans `src/demo/` (gitignoré, `scripts/repo/render-demo.mjs`, dans
`npm run build` : rendu + rolldown + typecheck) et la charge par son CHEMIN
(`{ name: "./src/demo", policy: "dev" }`) — un workspace gitignoré entrerait dans le lock. Corriger
la démo = corriger le GABARIT, jamais `src/demo/`.

**Templates = LAYERS eta** (`templates/app/`, moteur eta — dep core, conditionnels
`preset × frontend` impossibles en overlays purs) : `base/` (commun : controller
Hello HTTP+WS même classe, tests vitest unit+e2e `--detach --wait`, eslint flat +
prettier + `typescript@6` API-JS-pour-eslint (typecheck = tsgo), vitest bloc oxc
décorateurs, `nodefony.config.ts`/`package.json`/`README` conditionnels,
**`Dockerfile` + `.dockerignore`** — cf § ci-dessous) ·
`complete/` (compose.yaml redis + **la SEULE base retenue** + profils
tools/loki+grafana, préfixé `<appName>` — cf § base SQL ci-dessous) ·
`frontend/shared/` (AppController : `renderTags(name,
this.context?.cspNonce)` — la CSP est émise par le firewall, le controller ne
fait que propager le nonce ; `getCspDirectives` N'EXISTE PAS) · `frontend/{react,
vue,angular}/` (entry+App par framework, `registerEntry` type `react19|vue3|
angular` dans `nodefony/frontend/register<Pascal>Entry.ts` à `onKernelBoot`, sans
`apiProxyPaths` (retiré : la page appelle son API sur sa propre origine), tsconfig
jsx pour react, `tsconfig.app.json` pour angular). Presets : `complete` = vitrine
totale (drizzle sqlite auto, realtime, security, frontend+studio dev, redis gated) ;
`minimal` = http+framework (+ `@nodefony/frontend` si un framework front est choisi).

**Base — `--database <sqlite|postgres|mariadb|mysql|mongodb>` (défaut `sqlite`)** : le
générateur connaît le dialecte, donc l'app ne reçoit ni les deux services qu'elle
n'utilisera pas, ni une URL à recomposer. `DATABASE_PARAMS` + `resolveDatabase`
(`engine.ts`) sont la SOURCE UNIQUE du service, du port publié et de
`NF_DATABASE_URL` — trois gabarits en parlent (`compose.yaml`, `.env`,
`README.md`) et un écart entre eux ne se voit qu'à la connexion refusée. Le
service retenu est rendu **sans `profiles:`** (ce n'est pas une option : `docker
compose up -d` doit le monter), et `.env` porte l'URL **active** — donc le récap
de `create app` place `npm run infra:up` AVANT `npm run dev`. En `sqlite` :
aucun service SQL, URL commentée, l'app démarre sans rien allumer.

**MongoDB — `--database mongodb`** : une application SANS ORM SQL. `@nodefony/mongoose`
EN TÊTE du manifeste (avant `security`, sinon chaque brique durable retombe en mémoire), pas de
`@nodefony/drizzle`, ré-export `IMongooseConfigInput`, `User` rendu sur `createUserEntity`,
`provisionUsers` sur `MongooseUserRepository` (connecteur `"nodefony"`). Deux clés de données
distinctes : `mongo` (le choix) et **`hasMigrations`** — `hasOrm` ne suffit plus à dire qu'il y a
des migrations. Elle conditionne le test de migrations, `orm:migrate` du décor e2e, le service
`migrate` du compose et de la CI de production, `deploy/migrate-job.yaml` et les lignes
`orm:generate` d'`AGENTS.md` (côté régénération : `@nodefony/drizzle` déclaré). URL
`mongodb://127.0.0.1:27017/<app>?directConnection=true` : le jeu de réplicas s'annonce en
`127.0.0.1`, que l'app en conteneur ne joint pas — la connexion directe vise le primaire et garde
les transactions. Compose et CI lèvent `--replSet rs0` et ne se déclarent prêts qu'à un PRIMAIRE
élu (`db.hello().isWritablePrimary`) ; GitHub en ÉTAPE (`services:` ne prend pas de commande),
GitLab en service avec `command:` et initiation par le pilote `mongodb` (devDependency, même
version que `@nodefony/mongoose`, qui sert aussi au décor e2e à supprimer sa base : Mongoose n'a
pas d'`orm:reset`). `create entity` y écrit une entité DOCUMENT : `resolveEntityOrm` choisit l'ORM
(Drizzle d'abord si les deux sont là), `buildMongooseEntityCodegen` traduit les champs (types par NOM
— `"ObjectId"`, `"Mixed"` — pour ne pas importer `mongoose`), clé `_id` servie en `id`, connecteur
`MONGOOSE_CONNECTOR` (`"nodefony"`, jamais `default` : il n'existe que chez Drizzle). Les options SQL
sont REFUSÉES en le disant (`assertNoSqlOnlyOptions`), `User` ne s'y régénère pas, et le dialogue tait
la clé primaire (capacité `hasSqlOrm` de `scaffoldCaps`, lue par `capAllows` — Studio en tient une
COPIE confrontée par `createCapsParity.test.ts`). ⚠️ Aucune clé étrangère : supprimer un parent n'est
jamais refusé.

**Les copies du générateur sont GARDÉES** (`entityMongoose.test.ts`) : tout exemple `create entity …`
écrit dans les gabarits, l'aide, les skills et la doc passe le VRAI parseur, et la table des types du
skill `nodefony-add-crud` est confrontée à `describeColumnTypes()` sur les quatre moteurs. Ce catalogue dit le type SQL que la base REÇOIT pour la description portable :
`PORTABLE_COLUMN_SQL` (cœur), une COPIE — le cœur ne dépend pas du kit — que
`drizzle/tests/unit/colkit-generator-parity.test.ts` confronte au DDL du kit, sur une sonde
elle-même confrontée à la sortie du générateur. Un exemple
faux enseigne la forme refusée — vécu : `!` dans `AGENTS.md` après #431.

**Un moteur SERVEUR réclame TROIS bases, et le décor les FOURNIT.** `<app>` (le
développement), `<app>_e2e` (la suite e2e — jamais celle du développement) et
`<app>_e2e_scratch` (la base vierge que la suite de migrations salit puis remet
à zéro). La suite ne les crée pas elle-même, et ne le doit pas : `CREATE
DATABASE` est un privilège d'administration que l'utilisateur applicatif n'a pas
(constaté sur MySQL — `GRANT ALL ON <base>.*` et rien d'autre). Elles naissent
donc du décor : `docker/db/init-nodefony-e2e.sql` monté dans le compose (rejoué
au seul `down -v`), et une étape de la CI générée. Noms dérivés une seule fois
(`resolveDatabase`). En `sqlite`, rien de tout ça : un fichier s'efface.

**Et la RECETTE DE DÉPLOIEMENT va avec** : une base SQL retenue fait rendre
`deploy/migrate-job.yaml` (travail Kubernetes, `complete/deploy/` — nom de l'app,
image du `Dockerfile`, secret DDL séparé du compte qui sert). Sans elle,
l'utilisateur devrait recopier un manifeste depuis une page de documentation au
moment où il déploie. `AGENTS.md` la nomme sous `hasMigrateRecipe`, qui se
**CONSTATE** (`writer.exists`) — d'où le rendu de `renderProjectAgents` EN
DERNIER dans `createApp` : une app sqlite a un ORM mais pas de recette, et une
ligne conditionnée à l'ORM enverrait l'agent vers un fichier absent.

> La question porte `askWhen: { key: "preset", equals: "complete" }` — condition
> sur une RÉPONSE précédente, là où `askIf` interroge l'environnement. Non
> satisfaite, la valeur retombe au DÉFAUT (le layer `complete` porte le
> `compose.yaml` : en minimal il n'y aurait aucun fichier où l'écrire). Le récap
> interactif applique le même filtre, sinon il annoncerait un choix ignoré.

**link (dev framework, AVANT release npm)** : réécrit les deps `nodefony`/
`@nodefony/*` en `file:<workspace>` vers le checkout (`resolveLocalWorkspaces` ;
hors checkout → erreur claire). `npm install` réel symlinke + installe les
transitives — app contrôlable bout en bout sans publication. Défaut spec =
`false` : un moteur ne câble JAMAIS file: sans demande explicite (interactif :
question posée si checkout ; API/flags : `--link`).

**L'image de container naît avec l'app** (`base/`, donc les DEUX presets — la doctrine
cloud-native n'est pas une option de la vitrine). Ce que ces lignes tiennent ne produit
aucune erreur quand il disparaît : **forme EXEC** du `CMD` (sinon `/bin/sh` est PID 1, ne
transmet pas le SIGTERM, et chaque déploiement tue les requêtes en vol), `USER 1000:1000`
(NUMÉRIQUE : le kubelet refuse `runAsNonRoot: true` sur un simple nom d'utilisateur), le
`mkdir` propriétaire de `tmp/` et `var/` — sans lui un volume nommé naît `root:root` et le
boot meurt en `EACCES` —, `npm ci` quand un verrou est là (reproductibilité), le code laissé
à `root` pour que l'application ne réécrive pas son propre `dist/`, la sonde sur `/readyz`,
et un `.dockerignore` qui écarte `.env` et la matière cryptographique — un secret entré
dans une couche y reste, même effacé par la suivante. Un test de FORME les contrôle en ligne
entière (un `include` se serait contenté de `.env.*` pour prouver `.env`).

⚠️ **Le `COPY . ./` précède l'installation**, contre le patron canonique du monde Node. Une
dépendance ici peut être LOCALE — workspaces `modules/*`, archive `file:` avant publication —
et installer avant de l'avoir copiée échoue sur elle. Le cache de couche perdu est repris par
un **cache mount npm** (`--mount=type=cache,target=/root/.npm`), qui laisse l'installation
vierge. Le stage d'exécution copie `/app` d'un seul geste : nommer les chemins ferait échouer
la construction sur le premier dossier absent (`modules/`, `public/`), inconnus à la génération.

**Logo et favicon — `scaffold/brandAssets.ts`.** Le logo officiel a UNE source, vectorielle :
`assets/nodefony-logo.svg` du paquet `nodefony` (publiée, `exports`). Le PNG (256 px de haut) et
`assets/favicon.ico` (16/32/48, `pngToIco(...pngs)` : chaque PNG tel quel derrière l'en-tête ICO)
en sont DÉRIVÉS par `node scripts/generate/brand-assets.mjs` (Chromium), qui écrit leurs empreintes dans
`assets/brand-assets.json` — on ne retouche jamais un dérivé, on modifie le SVG et on relance.
`create app` pose dans `public/` le favicon (toujours) et, SANS front seulement, une COPIE
`nodefony-logo.png` — `public/` est servi à la racine par `statics.web`,
embarqué par l'image, servi par le frontal nginx. `create front` pose le favicon de l'APPLICATION
s'il manque, jamais par-dessus le sien. Un binaire passe par `writer.writeBinary` : une chaîne
UTF-8 corromprait l'image sans erreur ; le plan (`changes()`) le rend en `encoding: "base64"`, la
simulation l'annonce sans diff. Les vitrines IMPORTENT le logo du paquet dans `brand.ts`
(`import logoUrl from "nodefony/assets/nodefony-logo.png"`) : chaque app générée exerce dès sa
naissance le chemin des assets importés — relais `/_vite/<famille>/` en dev (#526), fichier à
empreinte en prod — le PNG, pas le SVG : Vite inlinerait le SVG (< 4 Ko) et la vitrine
n'exercerait plus ce chemin. Une URL `src="/…"` écrite dans un gabarit Vue/Svelte casse le build de
production : une image passe par un import (ou une liaison). Gate : `src/tests/brandAssets.test.ts` (SVG vectoriel pur aux trois couleurs ;
empreintes du manifeste = fichiers, donc SVG modifié sans régénération ou dérivé retouché =
rouge ; copies déclarées du dépôt identiques aux dérivés ; aucune autre copie, data-URI ni tracé
recopié dans les fichiers suivis). La rastérisation n'est PAS rejouée par le test : Chromium ne
rend pas le même PNG octet pour octet d'une version à l'autre.

Tag eta résiduel dans un rendu = throw (projet corrompu refusé). Renames :
`gitignore.tpl` → `.gitignore`, `dockerignore.tpl` → `.dockerignore` (npm strip les
dotfiles publiés). Exit codes :
`OK`/`USAGE`/`CANTCREAT`/`SOFTWARE`. **`CANTCREAT` (73) = la sortie ne peut pas être créée sans écraser** —
dossier non vide, ou nom déjà câblé dans `index.ts` (`ScaffoldConflictError`, classée par `instanceof`,
jamais par le texte) ; sur un nom pris, `freeNameFor` propose un voisin JUGÉ par une simulation du même
scaffold. « Nom requis » rend la ligne à TAPER : `npm create nodefony@<version> -- <nom>` quand le shim
`create-nodefony` l'a marqué (`NF_CREATE_LAUNCHER`), et `.` d'abord dans un dossier vide. Tests `create.test.ts` (parse + spec +
moteur 2 presets × 4 fronts + interactif sur streams + e2e bin gate
`NF_RUN_CLI_BOOT=1`). Preuves terrain : complete+react (install→build→tsgo→lint→
unit→e2e + page HMR nonce servie), minimal, vue, angular.

## Hooks Command

| Hook / méthode    | Quand                     | Use case                                            |
| ----------------- | ------------------------- | --------------------------------------------------- |
| constructeur      | à `addCommand`            | Setup commander : `addOption`/`addArgument`/`alias` |
| `onKernelStart()` | AVANT `Kernel.start()`    | Config env, type, packageManager                    |
| `generate(...)`   | APRÈS phase `kernelEvent` | Exécution principale (méthode à surcharger)         |
| `interaction()`   | mode interactif (TTY)     | Menu/prompt (ex. `start`)                           |

## Settings ProtoService cas spécial

⚠️ `Service.set()` pour les commands utilise un guard car le Container peut être absent au moment de l'enregistrement. Le setup commander (`createCommand`, `addOption`/`addArgument`) se fait dans le **constructeur** de `Command` (`command/Command.ts`) — il n'y a pas de méthode `register()`.

## Commandes de module — dispatch différé (RÉSOLU)

Les commandes de module ne sont connues de commander qu'après leur enregistrement à
`onPreRegister` → `CliKernel` classe la commande demandée (built-in vs module) et diffère le
parse pour les secondes (détail : `../kernel/CLAUDE.md` § Dispatch). Commande introuvable →
exit `EX_USAGE` (64), **jamais** de fallback serveur. Happy-path ET typo couverts e2e.

## ⚠️ Gotchas

| Symptôme                            | Cause                                        | Fix                                              |
| ----------------------------------- | -------------------------------------------- | ------------------------------------------------ |
| `Cannot add option '-v, --version'` | `setCommandVersion()` appelé 2×              | Constructor `Cli` le fait déjà                   |
| Command pas matched par Commander   | `addCommand()` appelé après `parseCommand()` | Ordre : add → parse                              |
| `onKernelStart` pas appelé          | Override sans `super` ? Vérifier signature   | Doit être `async onKernelStart(): Promise<void>` |
| `generate()` pas appelé             | Mauvaise phase `kernelEvent`                 | Vérifier que le kernel fire bien cet event       |
| 2× registered listeners sur Command | `setEvents()` appelé 2×                      | Guard `eventsRegistered` ajouté — idempotent     |

## Lancer des tests

```bash
cd src/nodefony && npm run test 2>&1 | grep -A 3 "Cli\|Command"
```

## Liens

- [`MEMORY.md`](./MEMORY.md) — internals IA détaillés (Cli + Command + niceBytes + timers)
- [`README.md`](./README.md) — doc humaine API
- [`../kernel/CLAUDE.md`](../kernel/CLAUDE.md) — CliKernel (étend Cli)
- [`../../CLAUDE.md`](../../CLAUDE.md) — workspace core
- `project_cli_module_command_dispatch` (mémoire IA) — dispatch différé + refacto parse-pur
- `project_clikernel_lifecycle` (mémoire IA) — environment undefined au constructor
