import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { randomBytes, randomInt } from "node:crypto";
import path from "node:path";
import { pointeursInstructions } from "../agentTargets";
import { fileURLToPath } from "node:url";
import { Eta } from "eta";

/**
 * Options du moteur de gabarits, **écrites une seule fois** : sept rendus les
 * instanciaient à l'identique, et une divergence entre deux d'entre eux serait
 * passée inaperçue jusqu'au fichier produit.
 *
 * - `autoEscape: false` — on génère du CODE, pas du HTML : échapper les entités
 *   corromprait chaque fichier.
 * - `useWith: false` + `varName: "it"` — accès strict par `it.`, aucune variable
 *   implicite.
 * - `autoTrim: false` — **le défaut d'eta AVALE la ligne vide qui suit une
 *   balise en fin de ligne.** Un `# <%= it.appName %>` suivi d'une ligne vide et
 *   d'un paragraphe rendait le titre COLLÉ au paragraphe ; et en markdown, un
 *   paragraphe qui suit une liste sans ligne vide devient une continuation de la
 *   dernière puce. Le rendu n'était donc pas seulement mal formaté, il était mal
 *   STRUCTURÉ — et le formateur que l'application embarque le refusait. Ce que
 *   le gabarit écrit est ce qui sort.
 */
const ETA_OPTIONS = {
  useWith: false,
  varName: "it",
  autoEscape: false,
  autoTrim: false,
} as const;

/**
 * Nom du service d'exemple posé dans une application sans vitrine.
 *
 * Une seule déclaration : le moteur le rend, le gabarit `index.ts` le déclare,
 * et le test du dépôt le cherche. Trois écritures du même nom divergeraient au
 * premier renommage — et la seule à le dire serait l'utilisateur, devant une
 * application qui ne compile pas.
 */
const EXAMPLE_SERVICE = "Greeting";

/**
 * Nom du module de la démo posé par `create app --demo` (#747) : son dossier
 * (`modules/demo/`), son paquet (`@<app>/demo`) et le préfixe de ses routes
 * (`/demo`) en dérivent.
 */
const DEMO_MODULE = "demo";

/**
 * Index des démos, à la racine du module de la démo : sa présence fait
 * renvoyer la porte `AGENTS.md` de l'application vers lui.
 */
const DEMO_INDEX_FILE = "demos.ts";

/**
 * La vidéo d'essai de la démo « Vidéo par plages », relative à la racine du
 * paquet `nodefony` (publiée par `files`). Fabriquée par
 * `scripts/generate/demo-video.mjs` (dépôt) : un minuteur et une barre de
 * progression, pour qu'un saut dans le lecteur se VOIE.
 */
const DEMO_VIDEO_ASSET = path.join("assets", "demo-video.mp4");

/**
 * Où la démo la pose, relatif au module : le dossier `media/` que sert son
 * contrôleur — une vidéo qu'on y dépose est servie de la même façon.
 */
const DEMO_VIDEO_FILE = path.join("media", "sample.mp4");

/**
 * Lettres et chiffres du mot de passe de développement, sans les caractères
 * qu'on confond en les recopiant (`0/o`, `1/l/i`).
 */
const DEV_PASSWORD_LETTERS = "abcdefghjkmnpqrstuvwxyz";
const DEV_PASSWORD_DIGITS = "23456789";

/**
 * Tire le mot de passe du compte `admin` qu'une application générée sème en
 * développement — UNE fois, à `create app`, propre à chaque application.
 *
 * Une valeur fixe était publiée avec le framework, et un serveur démarré sans
 * `NODE_ENV` tourne en développement (`engineEnvironment.ts#DEFAULT_ENGINE_ENVIRONMENT`) :
 * il créait donc un compte administrateur dont tout le monde connaissait le mot
 * de passe. Le tirage le rend propre à l'application, sans rien coûter au
 * développeur, qui le lit sur l'accueil, dans le `.env` et dans le README.
 *
 * Forme `xxxx-xxxx-xxxx`, chaque groupe = trois lettres et UN chiffre à une
 * place tirée (~52 bits) : il se TAPE au premier login, il doit donc se lire et
 * se recopier sans ambiguïté. Le chiffre n'est pas décoratif : la politique
 * refuse quatre touches consécutives (`abcd`, `2345`, `qsdf`), et un groupe
 * de quatre lettres tirées au hasard en tombe une de temps en temps — l'app
 * ne semait alors pas son compte. Aucune suite refusée ne mêle lettres et
 * chiffres, donc aucun groupe n'en est une, sans recopier la règle ici.
 * 14 caractères passent `minLength` (10) ; jamais « admin ».
 *
 * Seule source : chaque gabarit le rend par `<%= it.devAdminPassword %>`, et
 * `create app` l'annonce depuis `IScaffoldResult.devAdminPassword`.
 *
 * @returns un mot de passe neuf à chaque appel
 */
export function drawDevAdminPassword(): string {
  let out = "";
  for (let group = 0; group < 3; group++) {
    if (group > 0) out += "-";
    const digitAt = randomInt(4);
    for (let i = 0; i < 4; i++) {
      const set = i === digitAt ? DEV_PASSWORD_DIGITS : DEV_PASSWORD_LETTERS;
      out += set[randomInt(set.length)];
    }
  }
  return out;
}
import {
  createAppCommand,
  demoAppCommand,
  NODE_ENGINE_LABEL,
} from "../installCommand";
import { IMAGE_NODEFONY_BIN } from "../nodefonyBin";
import { findProjectRoot } from "../projectRoot";
import {
  hasWorkspaceRun,
  isPackageManagerName,
  needsWorkspaceProtocol,
  packageManagerCommandLines,
  packageManagerToolchain,
  packageManagerWorkspaceRun,
  resolvePackageManager,
  type IPackageManagerToolchain,
} from "../packageManager";
import { releaseQuarantineSettings } from "../releaseQuarantine";
import type { PackageManagerName } from "../../Cli";
// L'infra déclarée et l'ordre de la cascade `.env` ont chacun UNE
// implémentation, celle qu'exécute le kernel. Le scaffold les emprunte : une
// seconde lecture divergerait au premier alias ou au premier fichier ajouté.
import { resolveInfra } from "../../config/infra";
import { envFileOrder } from "../../runtime/loadEnv";
import { LOGIN_PAGE_PATH, LOGIN_PAGE_SKINS } from "../../runtime/authRoutes";
import { testDatabaseName, testDatabaseUrl } from "../../runtime/e2eDatabase";
import { isPlainObject } from "../../runtime/isPlainObject";
import { generateApplicationSecrets } from "../../runtime/secretCipher";
import {
  resolveModuleLayout,
  selectModuleDir,
  type IRootManifest,
} from "./moduleLayout";
import {
  parseEntityFields,
  parseEntityIndexes,
  buildEntityCodegen,
  buildMongooseEntityCodegen,
  buildPortableEntityCodegen,
  extractSpecColumnNames,
  isPortableEntitySource,
  entityTableSymbol,
  parseRowFieldNames,
  extractRowBlock,
  describeColumnTypes,
  toCodeLiteral,
  toSnakeCase,
  COLUMN_CASES,
  ENTITY_DIALECTS,
  ENTITY_ID_KINDS,
  IDENTITY_ENTITY,
  entityKeyIsSerial,
  entityRefTargetsOf,
  entitySampleTakesRefs,
  refTargetsSerial,
  type TColumnCase,
  type TEntityDialect,
  type TEntityIdKind,
  type IEntityField,
} from "./entityFields";
import { findReservedEntity } from "./reservedEntities";
import {
  readUserContract,
  userTableName,
  userContractFields,
  assertUserFieldsAreFillable,
} from "./userContractSource";
import {
  frameworkPeerRange,
  pick,
  SCAFFOLD_VERSIONS,
  versionOf,
} from "./versions";
import { appAllowScripts } from "./allowScripts";
import { formatScaffoldOutput } from "./format.js";
import { ScaffoldWriter, type IScaffoldChange } from "./writer";
import {
  dependencyNames,
  ensureObjectField,
  manifestString,
  parsePackageManifest,
  readPackageManifest,
  writePackageManifest,
  type IPackageManifest,
} from "./packageManifest";
import { writeBrandAssets } from "./brandAssets";
import {
  manifestFileWith,
  withoutComments,
} from "../../kernel/checks/sourceText";
import {
  flagFor,
  getScaffoldSpec,
  CONTROLLER_KIND_CHOICES,
  FRONTEND_CHOICES,
  NOTIFICATION_KIND_CHOICES,
  NOTIFICATION_PROMOTIONAL_KINDS,
  type IScaffoldTypeSpec,
  type TCommandPhaseChoice,
  type TControllerKindChoice,
  type TDatabaseChoice,
  type TFrontendChoice,
  type TModuleControllerChoice,
  type TNotificationKindChoice,
  type TPresetChoice,
  type IScaffoldCaps,
  type IScaffoldQuestion,
} from "./spec";
import { openSiblingRoutes } from "./routePaths";
import { describeInvisibleChars } from "./invisibleChars";
import { nodefonyImports } from "../../kernel/checks/packageDeps";
import { connectorVersionsMigrations } from "../../kernel/migrationsLayout";

/**
 * Moteur de scaffold — PUR : réponses validées → fichiers écrits. Aucune I/O
 * terminal, aucun kernel : le même moteur sert le CLI rapide (argv), le CLI
 * interactif (readline) et Studio (endpoint data plane). Rendu par **eta**
 * (dep runtime du core) : les choix (preset × frontend) exigent des
 * conditionnels dans `package.json`/`nodefony.config.ts` — des overlays de
 * fichiers entiers n'auraient pas tenu deux axes croisés.
 */

/**
 * Réponses d'un scaffold, complétées et validées contre la spec.
 *
 * Le tableau de chaînes sert les questions de type `"list"` — plusieurs valeurs
 * qui doivent rester DISTINCTES. Les fondre dans le type texte reviendrait à les
 * concaténer, et deux index de deux colonnes deviendraient un index de quatre.
 *
 * `Partial` : une question non posée n'a pas de clé — la lecture doit le voir.
 */
export type TScaffoldAnswers = Partial<
  Record<string, string | boolean | string[]>
>;

export type { IScaffoldCaps } from "./spec";

export interface IScaffoldRequest {
  type: string;
  answers: TScaffoldAnswers;
  /**
   * `app` : dossier cible complet (défaut : `./<name>` relatif au cwd de
   * l'appelant). Autres types : point de départ de la recherche du projet
   * (on remonte jusqu'au `nodefony.config.ts`).
   */
  dir: string;
  force: boolean;
  /**
   * `module` seulement : dossier où le module naît, demandé EXPLICITEMENT
   * (`create module --dir`), relatif au cwd ou absolu. Un dossier de workspaces
   * déclaré (`src/modules`) ou le dossier complet du module
   * (`src/modules/<nom>`). Absent : le dossier constaté par défaut.
   */
  target?: string | undefined;
}

export interface IScaffoldResult {
  dest: string;
  /** Chemins relatifs écrits (triés). */
  files: string[];
  /** Paquets nodefony câblés en `file:` (mode link). */
  linked: string[];
  /** Points d'entrée utiles du scaffold (routes, canaux…) — affichés tels quels. */
  notes?: string[];
  /**
   * Mot de passe du compte `admin` de développement tiré pour CETTE application
   * (`create app` seulement) — celui que `create app` annonce.
   */
  devAdminPassword?: string;
  /**
   * Dépendances AJOUTÉES au `package.json` du projet par cette génération.
   *
   * Le fait remonte plutôt que de rester dans une note en français : c'est lui
   * qui décide s'il faut installer. Déclarer sans installer est un demi-geste —
   * la commande suivante échoue alors sur un paquet que le manifeste annonce,
   * et l'utilisateur répare à la main ce que le générateur savait faire.
   */
  depsAdded?: string[];
  /**
   * La migration que cette génération RÉCLAME — une table NEUVE sur un
   * connecteur qui versionne ses migrations, où le démarrage ne la crée pas.
   *
   * Absente quand il n'y a rien à migrer d'office : schéma dérivé au boot,
   * MongoDB, mode de schéma écrit par l'application, et entité RÉGÉNÉRÉE — sa
   * migration peut retirer une colonne, et cette décision appartient à
   * l'utilisateur. Le fait remonte structuré, comme `depsAdded`, pour que
   * l'appelant n'ait pas à le relire dans le texte d'une note.
   */
  migration?: {
    table: string;
    connector: string;
    /**
     * Les deux lignes de `notes` qui portent le geste en développement — à
     * taire par l'appelant qui l'a fait lui-même, à garder sinon (Studio).
     * `command` devient fausse dès que la migration est ÉCRITE (la relancer ne
     * trouverait rien), `pending` dès qu'elle est APPLIQUÉE.
     */
    advice: { command: string; pending: string };
  };
  /**
   * L'entité est écrite pour un AUTRE dialecte que celui de son connecteur
   * (`--dialect` ≠ moteur du connecteur visé).
   *
   * Le fichier est valide, mais aucune base de l'application ne peut porter sa
   * table : ses commandes ORM et son démarrage la refusent tant qu'elle est
   * câblée. Aucune `migration` n'est réclamée — son échec serait connu d'avance.
   * L'appelant le rend comme une étape BLOQUÉE par la configuration, pas comme
   * une erreur interne.
   */
  foreignDialect?: {
    dialect: string;
    connector: string;
    connectorDialect: string;
  };
  /**
   * Écritures PRÉVUES, avec l'ancien contenu quand il y en a un — présent
   * uniquement en dry-run (rien n'a touché le disque).
   */
  changes?: IScaffoldChange[];
  /**
   * Fichiers formatables laissés SANS mise en forme, faute de prettier dans le
   * projet (cas courant : `--no-install`). Zéro dès qu'il est là — le CLI ne
   * parle que quand ça compte.
   */
  unformatted?: number;
}

/** Options d'exécution d'un scaffold (cf {@link runScaffold}). */
export interface IScaffoldRunOptions {
  /**
   * Ne rien écrire : le scaffold se déroule entièrement (gardes comprises) et
   * rend son plan dans `result.changes`. Un refus reste un refus — c'est le but,
   * une simulation qui ne validerait pas ne servirait à rien.
   */
  dryRun?: boolean;
  /**
   * Transaction déjà ouverte par un scaffold APPELANT (`create module` délègue
   * à `controller`/`front`). Le sous-scaffold y écrit sans committer : la
   * décision de vider sur disque appartient au scaffold racine, sinon la
   * transaction serait coupée en morceaux et le refus tardif d'une étape
   * laisserait les précédentes écrites.
   */
  writer?: ScaffoldWriter;
}

/** Fichiers dont le nom rendu diffère du template (npm strip les dotfiles publiés). */
const RENAMES: Record<string, string> = {
  gitignore: ".gitignore",
  dockerignore: ".dockerignore",
  prettierignore: ".prettierignore",
  gitattributes: ".gitattributes",
  "oxlintrc.json": ".oxlintrc.json",
  "prettierrc.json": ".prettierrc.json",
  "gitlab-ci.yml": ".gitlab-ci.yml",
  env: ".env",
  "env.example": ".env.example",
  npmrc: ".npmrc",
};

/**
 * Répertoires renommés au rendu — même raison que `RENAMES` (npm strip aussi
 * les DOSSIERS pointés publiés : un `templates/…/.github/` n'arriverait jamais
 * chez l'installeur). Seul le PREMIER segment du chemin relatif est mappé.
 */
const DIR_RENAMES: Partial<Record<string, string>> = {
  github: ".github",
};

/**
 * La porte cliente que le paquet `nodefony` ouvre pour UN moteur front.
 *
 * Le différenciateur du framework — un client temps réel isomorphe, une liaison
 * par moteur — n'existe pour un agent que s'il est NOMMÉ dans le guide livré
 * avec l'application. Tant qu'une seule liaison y était écrite en dur, une
 * application Svelte recevait une documentation qui parlait de React : l'agent
 * réécrivait un client WebSocket à la main faute de savoir que le sien existait.
 *
 * Ces trois champs sont donc lus au RENDU du guide, jamais recopiés dans un
 * gabarit : ajouter un moteur à {@link FRONTEND_PARAMS} suffit à le faire
 * apparaître, et le test qui l'exige tombe si le fragment d'exemple manque.
 */
interface IFrontendClientPort {
  /** Subpath à importer — `nodefony/react`, `nodefony/svelte`… */
  subpath: string;
  /** Page livrée dans `node_modules/nodefony/docs/` qui la documente. */
  doc: string;
  /**
   * Paquet npm qui SIGNE ce moteur dans le manifeste d'une application.
   *
   * Sert à la régénération (`create module`), qui ne reçoit aucune réponse :
   * le moteur s'y CONSTATE dans les dépendances, il ne se déduit pas d'un
   * choix que personne n'a rejoué.
   */
  marker: string;
  /**
   * Greffon Vite qui COMPILE ce moteur — ce que l'application emploie vraiment.
   *
   * Le marqueur seul ne départage pas : un `react` installé pour éprouver un
   * Web Component dans une application Svelte faisait prendre celle-ci pour une
   * application React (#1129). Le paquet d'un moteur peut servir un banc ; son
   * greffon ne sert qu'à construire son front. Présent dans `devDeps` (test).
   */
  compiler: string;
}

/**
 * Badge d'un front sur l'accueil de développement : son nom, sa couleur de
 * marque et son logo (tracé simple-icons, CC0), et de quoi lire sa version À
 * L'EXÉCUTION — une version recopiée ici mentirait dès la mise à jour.
 */
interface IFrontendBadge {
  name: string;
  color: string;
  /** Import qui fournit la version du moteur, rendu tel quel dans `devHome.ts`. */
  versionImport: string;
  /** Expression qui la lit (`version`, `VERSION.full`). */
  versionExpr: string;
  /** Tracé SVG (viewBox 0 0 24 24). */
  logo: string;
}

/**
 * Paramètres frontend par framework — type registerEntry, entry, nœud de
 * montage, ET les dépendances npm (SOURCE UNIQUE : consommée par le
 * `package.json.tpl` de `create app` ET par `create front` qui les ajoute au
 * package.json d'une cible existante — une version ne vit qu'ici).
 *
 * ⚠️ **Le framework front lui-même est une devDependency, et `deps` est vide.**
 * Le test qui tranche est le même que pour la toolchain : *le paquet est-il
 * importé au RUNTIME du serveur ?* Ici non — aucun fichier hors `frontend/`
 * n'importe `react`/`vue`/`@angular/*` : Vite les inline dans le bundle
 * navigateur, et c'est ce bundle que la production sert. Les déclarer en
 * `dependencies` les faisait survivre au `npm prune --omit=dev` de l'image et
 * embarquer un framework entier que rien ne charge (mesuré ailleurs : 26,6 Mo
 * pour `vue` seul, y compris dans une app React).
 *
 * L'ordre du `Dockerfile` généré est ce qui rend la bascule sûre :
 * `RUN npm run build && npm prune --omit=dev` — le build les a quand il en a
 * besoin, le prune les retire ensuite. Toute recette qui élaguerait AVANT de
 * construire casserait, et c'est vrai de n'importe quelle devDependency.
 *
 * `deps` reste dans le contrat : le jour où un rendu côté serveur importera
 * vraiment le framework, c'est là que la déclaration devra revenir.
 */
export const FRONTEND_PARAMS: Record<
  Exclude<TFrontendChoice, "none">,
  {
    type: string;
    entry: string;
    /** Ce que le `tsconfig` de la cible inclut pour que le typecheck VOIE le front. */
    tsInclude: string;
    /** L'option `jsx` exigée par le moteur, ou `null`. */
    tsJsx: string | null;
    /**
     * Commande qui contrôle l'INTÉRIEUR des composants, enchaînée après `tsgo`
     * dans le script `typecheck` de la cible (`create app` ET `create front`).
     * `tsgo` ne lit que les `.ts` : sans elle, une faute de type dans un `.vue`,
     * un `.svelte` ou un gabarit Angular ne sortait qu'à l'écran. `null` quand
     * `tsgo` voit déjà tout (React : le composant EST un `.tsx`).
     *
     * Chemins relatifs à la cible : un script npm s'exécute dans le dossier de
     * son `package.json`, application comme module local.
     */
    componentTypecheck: string | null;
    /**
     * Greffon Prettier sans lequel le formateur ne LIT PAS les composants du
     * moteur, ou `null` quand Prettier les lit seul (`.tsx`, `.vue`). Posé en
     * dépendance (`devDeps`) ET déclaré dans `.prettierrc.json` (`plugins`) —
     * Prettier 3 ne charge aucun greffon de lui-même : installé sans être
     * déclaré, il ne sert à rien, et `format:check` passe sans regarder.
     */
    prettierPlugin: string | null;
    mountNode: string;
    deps: Record<string, string>;
    devDeps: Record<string, string>;
    client: IFrontendClientPort;
    /** Le fichier de la page d'accueil, relatif à la cible — nommé par l'accueil (« C'est ta page »). */
    pageFile: string;
    /** Badge du front sur l'accueil de développement (`devHome.ts`). */
    badge: IFrontendBadge;
  }
> = {
  react: {
    type: "react19",
    entry: "./frontend/src/main.tsx",
    tsInclude: "frontend/src/**/*",
    tsJsx: "react-jsx",
    componentTypecheck: null,
    prettierPlugin: null,
    mountNode: '<div id="root"></div>',
    deps: {},
    devDeps: pick(
      "react",
      "react-dom",
      "vite",
      "@vitejs/plugin-react",
      "@types/react",
      "@types/react-dom",
    ),
    client: {
      subpath: "nodefony/react",
      doc: "react-hooks.md",
      marker: "react",
      compiler: "@vitejs/plugin-react",
    },
    pageFile: "frontend/src/App.tsx",
    badge: {
      name: "React",
      color: "#61dafb",
      versionImport: 'import { version } from "react";',
      versionExpr: "version",
      logo: "M14.23 12.004a2.236 2.236 0 0 1-2.235 2.236 2.236 2.236 0 0 1-2.236-2.236 2.236 2.236 0 0 1 2.235-2.236 2.236 2.236 0 0 1 2.236 2.236zm2.648-10.69c-1.346 0-3.107.96-4.888 2.622-1.78-1.653-3.542-2.602-4.887-2.602-.41 0-.783.093-1.106.278-1.375.793-1.683 3.264-.973 6.365C1.98 8.917 0 10.42 0 12.004c0 1.59 1.99 3.097 5.043 4.03-.704 3.113-.39 5.588.988 6.38.32.187.69.275 1.102.275 1.345 0 3.107-.96 4.888-2.624 1.78 1.654 3.542 2.603 4.887 2.603.41 0 .783-.09 1.106-.275 1.374-.792 1.683-3.263.973-6.365C22.02 15.096 24 13.59 24 12.004c0-1.59-1.99-3.097-5.043-4.032.704-3.11.39-5.587-.988-6.38-.318-.184-.688-.277-1.092-.278zm-.005 1.09v.006c.225 0 .406.044.558.127.666.382.955 1.835.73 3.704-.054.46-.142.945-.25 1.44-.96-.236-2.006-.417-3.107-.534-.66-.905-1.345-1.727-2.035-2.447 1.592-1.48 3.087-2.292 4.105-2.295zm-9.77.02c1.012 0 2.514.808 4.11 2.28-.686.72-1.37 1.537-2.02 2.442-1.107.117-2.154.298-3.113.538-.112-.49-.195-.964-.254-1.42-.23-1.868.054-3.32.714-3.707.19-.09.4-.127.563-.132zm4.882 3.05c.455.468.91.992 1.36 1.564-.44-.02-.89-.034-1.345-.034-.46 0-.915.01-1.36.034.44-.572.895-1.096 1.345-1.565zM12 8.1c.74 0 1.477.034 2.202.093.406.582.802 1.203 1.183 1.86.372.64.71 1.29 1.018 1.946-.308.655-.646 1.31-1.013 1.95-.38.66-.773 1.288-1.18 1.87-.728.063-1.466.098-2.21.098-.74 0-1.477-.035-2.202-.093-.406-.582-.802-1.204-1.183-1.86-.372-.64-.71-1.29-1.018-1.946.303-.657.646-1.313 1.013-1.954.38-.66.773-1.286 1.18-1.868.728-.064 1.466-.098 2.21-.098zm-3.635.254c-.24.377-.48.763-.704 1.16-.225.39-.435.782-.635 1.174-.265-.656-.49-1.31-.676-1.947.64-.15 1.315-.283 2.015-.386zm7.26 0c.695.103 1.365.23 2.006.387-.18.632-.405 1.282-.66 1.933-.2-.39-.41-.783-.64-1.174-.225-.392-.465-.774-.705-1.146zm3.063.675c.484.15.944.317 1.375.498 1.732.74 2.852 1.708 2.852 2.476-.005.768-1.125 1.74-2.857 2.475-.42.18-.88.342-1.355.493-.28-.958-.646-1.956-1.1-2.98.45-1.017.81-2.01 1.085-2.964zm-13.395.004c.278.96.645 1.957 1.1 2.98-.45 1.017-.812 2.01-1.086 2.964-.484-.15-.944-.318-1.37-.5-1.732-.737-2.852-1.706-2.852-2.474 0-.768 1.12-1.742 2.852-2.476.42-.18.88-.342 1.356-.494zm11.678 4.28c.265.657.49 1.312.676 1.948-.64.157-1.316.29-2.016.39.24-.375.48-.762.705-1.158.225-.39.435-.788.636-1.18zm-9.945.02c.2.392.41.783.64 1.175.23.39.465.772.705 1.143-.695-.102-1.365-.23-2.006-.386.18-.63.406-1.282.66-1.933zM17.92 16.32c.112.493.2.968.254 1.423.23 1.868-.054 3.32-.714 3.708-.147.09-.338.128-.563.128-1.012 0-2.514-.807-4.11-2.28.686-.72 1.37-1.536 2.02-2.44 1.107-.118 2.154-.3 3.113-.54zm-11.83.01c.96.234 2.006.415 3.107.532.66.905 1.345 1.727 2.035 2.446-1.595 1.483-3.092 2.295-4.11 2.295-.22-.005-.406-.05-.553-.132-.666-.38-.955-1.834-.73-3.703.054-.46.142-.944.25-1.438zm4.56.64c.44.02.89.034 1.345.034.46 0 .915-.01 1.36-.034-.44.572-.895 1.095-1.345 1.565-.455-.47-.91-.993-1.36-1.565z",
    },
  },
  vue: {
    type: "vue3",
    entry: "./frontend/src/main.ts",
    tsInclude: "frontend/src/**/*.ts",
    tsJsx: null,
    componentTypecheck: "vue-tsc --noEmit -p tsconfig.json",
    prettierPlugin: null,
    mountNode: '<div id="app"></div>',
    deps: {},
    devDeps: pick("vue", "vite", "@vitejs/plugin-vue", "vue-tsc"),
    client: {
      subpath: "nodefony/vue",
      doc: "vue-composables.md",
      marker: "vue",
      compiler: "@vitejs/plugin-vue",
    },
    pageFile: "frontend/src/App.vue",
    badge: {
      name: "Vue",
      color: "#4fc08d",
      versionImport: 'import { version } from "vue";',
      versionExpr: "version",
      logo: "M24,1.61H14.06L12,5.16,9.94,1.61H0L12,22.39ZM12,14.08,5.16,2.23H9.59L12,6.41l2.41-4.18h4.43Z",
    },
  },
  angular: {
    type: "angular",
    entry: "./frontend/src/main.ts",
    tsInclude: "frontend/src/**/*.ts",
    tsJsx: null,
    // Le greffon Vite ne contrôle pas les gabarits par défaut : `ngc` les lit
    // sous le `strictTemplates` de `frontend/tsconfig.app.json`, sans rien
    // écrire. Il vient de `@angular/compiler-cli`, déjà déclaré ci-dessous.
    componentTypecheck: "ngc -p frontend/tsconfig.app.json --noEmit",
    prettierPlugin: null,
    mountNode: "<app-root></app-root>",
    deps: {},
    devDeps: pick(
      "@angular/core",
      "@angular/common",
      "@angular/platform-browser",
      "vite",
      "@analogjs/vite-plugin-angular",
      "@angular/build",
      "@angular/compiler-cli",
    ),
    client: {
      subpath: "nodefony/angular",
      doc: "angular-services.md",
      marker: "@angular/core",
      compiler: "@analogjs/vite-plugin-angular",
    },
    pageFile: "frontend/src/app/app.component.ts",
    badge: {
      name: "Angular",
      color: "#dd0031",
      versionImport: 'import { VERSION } from "@angular/core";',
      versionExpr: "VERSION.full",
      logo: "M16.712 17.711H7.288l-1.204 2.916L12 24l5.916-3.373-1.204-2.916ZM14.692 0l7.832 16.855.814-12.856L14.692 0ZM9.308 0 .662 3.999l.814 12.856L9.308 0Zm-.405 13.93h6.198L12 6.396 8.903 13.93Z",
    },
  },
  svelte: {
    type: "svelte5",
    entry: "./frontend/src/main.ts",
    tsInclude: "frontend/src/**/*.ts",
    tsJsx: null,
    componentTypecheck: "svelte-check --tsconfig ./tsconfig.json",
    prettierPlugin: "prettier-plugin-svelte",
    mountNode: '<div id="app"></div>',
    deps: {},
    devDeps: pick(
      "svelte",
      "vite",
      "@sveltejs/vite-plugin-svelte",
      "svelte-check",
      "prettier-plugin-svelte",
    ),
    client: {
      subpath: "nodefony/svelte",
      doc: "svelte-reactivite.md",
      marker: "svelte",
      compiler: "@sveltejs/vite-plugin-svelte",
    },
    pageFile: "frontend/src/App.svelte",
    badge: {
      name: "Svelte",
      color: "#ff3e00",
      versionImport: 'import { version } from "svelte/package.json";',
      versionExpr: "version",
      logo: "M10.354 21.125a4.44 4.44 0 0 1-4.765-1.767 4.109 4.109 0 0 1-.703-3.107 3.898 3.898 0 0 1 .134-.522l.105-.321.287.21a7.21 7.21 0 0 0 2.186 1.092l.208.063-.02.208a1.253 1.253 0 0 0 .226.83 1.337 1.337 0 0 0 1.435.533 1.231 1.231 0 0 0 .343-.15l5.59-3.562a1.164 1.164 0 0 0 .524-.778 1.242 1.242 0 0 0-.211-.937 1.338 1.338 0 0 0-1.435-.533 1.23 1.23 0 0 0-.343.15l-2.133 1.36a4.078 4.078 0 0 1-1.135.499 4.44 4.44 0 0 1-4.765-1.766 4.108 4.108 0 0 1-.702-3.108 3.855 3.855 0 0 1 1.742-2.582l5.589-3.563a4.072 4.072 0 0 1 1.135-.499 4.44 4.44 0 0 1 4.765 1.767 4.109 4.109 0 0 1 .703 3.107 3.943 3.943 0 0 1-.134.522l-.105.321-.286-.21a7.204 7.204 0 0 0-2.187-1.093l-.208-.063.02-.207a1.255 1.255 0 0 0-.226-.831 1.337 1.337 0 0 0-1.435-.532 1.231 1.231 0 0 0-.343.15L8.62 9.368a1.162 1.162 0 0 0-.524.778 1.24 1.24 0 0 0 .211.937 1.338 1.338 0 0 0 1.435.533 1.235 1.235 0 0 0 .344-.151l2.132-1.36a4.067 4.067 0 0 1 1.135-.498 4.44 4.44 0 0 1 4.765 1.766 4.108 4.108 0 0 1 .702 3.108 3.857 3.857 0 0 1-1.742 2.583l-5.589 3.562a4.072 4.072 0 0 1-1.135.499m10.358-17.95C18.484-.015 14.082-.96 10.9 1.068L5.31 4.63a6.412 6.412 0 0 0-2.896 4.295 6.753 6.753 0 0 0 .666 4.336 6.43 6.43 0 0 0-.96 2.396 6.833 6.833 0 0 0 1.168 5.167c2.229 3.19 6.63 4.135 9.812 2.108l5.59-3.562a6.41 6.41 0 0 0 2.896-4.295 6.756 6.756 0 0 0-.665-4.336 6.429 6.429 0 0 0 .958-2.396 6.831 6.831 0 0 0-1.167-5.168Z",
    },
  },
};

/**
 * Paramètres de la base SQL retenue au scaffold — SOURCE UNIQUE du service
 * docker, du port publié et de l'URL de connexion, consommée par les TROIS
 * gabarits qui en parlent (`compose.yaml`, `.env`, `README.md`).
 *
 * Pourquoi ici plutôt que recopié en eta : ces valeurs doivent coïncider EXACTEMENT
 * — l'URL du `.env` joint le port que le compose publie, et le README montre la
 * même. Trois littéraux séparés divergent au premier réglage, et l'écart ne se
 * voit qu'à la connexion refusée.
 *
 * ⚠️ **MySQL est publié sur 3306, pas 3307.** Le port décalé n'existait que pour
 * faire cohabiter MySQL et MariaDB dans un compose qui portait les deux ; une
 * app qui retient UN dialecte n'a plus rien avec quoi cohabiter, et un port
 * inattendu est une friction gratuite.
 */
export const DATABASE_PARAMS: Record<
  Exclude<TDatabaseChoice, "sqlite">,
  {
    /** Nom du service dans le compose (et suffixe du container_name). */
    service: string;
    /** Libellé humain — README et commentaires du compose. */
    label: string;
    /** Scheme de `NF_DATABASE_URL` : c'est LUI qui décide du dialecte de l'ORM. */
    scheme: string;
    /** Port publié sur 127.0.0.1 (l'app tourne sur l'hôte). */
    port: number;
    /**
     * Image docker — SOURCE UNIQUE : consommée par `compose.yaml.tpl` ET par
     * le `ci.yml.tpl` (service container GitHub). Écrite en dur dans chacun,
     * elle divergerait au premier bump sans qu'aucun des deux ne le dise.
     */
    image: string;
  }
> = {
  postgres: {
    service: "postgres",
    label: "PostgreSQL 16",
    scheme: "postgres",
    port: 5432,
    image: "postgres:16-alpine",
  },
  mariadb: {
    service: "mariadb",
    label: "MariaDB 11.4",
    scheme: "mysql",
    port: 3306,
    image: "mariadb:11.4",
  },
  mysql: {
    service: "mysql",
    label: "MySQL 8.4",
    scheme: "mysql",
    port: 3306,
    image: "mysql:8.4",
  },
  // Même image que `docker/docker-compose.yml` du dépôt : c'est celle contre
  // laquelle `@nodefony/mongoose` est éprouvé.
  // Ligne 9.0 ÉPINGLÉE, pas `mongo:8` : la série 8 refuse de démarrer sur un
  // noyau Ubuntu `7.0.0-NN-generic` (runners GitHub, Ubuntu 26.04) — son
  // contrôle anti-6.19 ignore le niveau de correctif (SERVER-136848) ; 9.0.4 le
  // lit. Et une ligne mineure épinglée ne glisse pas vers une version rapide.
  mongodb: {
    service: "mongo",
    label: "MongoDB 9.0",
    scheme: "mongodb",
    port: 27017,
    image: "mongo:9.0",
  },
};

/**
 * Compose le bloc `db` offert aux gabarits — `null` pour sqlite, qui n'a ni
 * service ni URL (le fichier vit dans `var/databases/`, l'ORM s'en charge seul).
 */
export function resolveDatabase(
  choice: TDatabaseChoice,
  appName: string,
): {
  choice: string;
  service: string;
  label: string;
  scheme: string;
  port: number;
  url: string;
  database: string;
  databaseE2e: string;
  databaseScratch: string;
  urlE2e: string;
  urlScratch: string;
} | null {
  if (choice === "sqlite") {
    return null;
  }
  const params = DATABASE_PARAMS[choice];
  // Identifiants du compose généré : mêmes défauts `${VAR:-…}` que les
  // services, donc l'URL marche sans qu'aucune variable ne soit exportée.
  //
  // MongoDB fait exception, sur deux points. Pas d'identifiants : le service
  // n'écoute que sur 127.0.0.1 et n'active pas l'authentification, comme celui
  // du dépôt. Et `directConnection=true` plutôt que `replicaSet=` : le jeu de
  // réplicas s'annonce en `127.0.0.1:27017`, adresse que l'application ne
  // joint pas depuis SON conteneur (le compose y réécrit l'hôte en nom de
  // service). La connexion directe vise le primaire sans suivre l'annonce, et
  // garde les transactions — c'est le jeu de réplicas qui les permet, pas l'URL.
  const dsn = (database: string): string =>
    choice === "mongodb"
      ? `${params.scheme}://127.0.0.1:${params.port}/${database}?directConnection=true`
      : `${params.scheme}://${appName}:${appName}-dev@127.0.0.1:${params.port}/${database}`;
  return {
    choice,
    ...params,
    database: appName,
    // Deux bases de plus, et ce ne sont pas des raffinements : sur un moteur
    // SERVEUR, une suite de tests ne peut pas se fabriquer une base comme elle
    // efface un fichier SQLite — `CREATE DATABASE` est un privilège
    // d'administration que l'utilisateur applicatif n'a pas (constaté sur
    // MySQL : `GRANT ALL ON <base>.*` seulement). Elles sont donc FOURNIES par
    // le décor, ici comme en recette, et leurs noms se dérivent une seule fois.
    //
    //  - `<app>_e2e`         : la base de la suite e2e, jamais celle du dev ;
    //  - `<app>_e2e_scratch` : la base VIERGE dont la suite de migrations a
    //    besoin pour éprouver « en retard », « divergent » et la rétention de
    //    mise en service — elle est salie puis remise à zéro à chaque cas.
    databaseE2e: testDatabaseName(appName, "e2e"),
    databaseScratch: testDatabaseName(appName, "scratch"),
    url: dsn(appName),
    // Dérivées par la règle que le décor des tests relit à l'exécution
    // (`nodefony/testing#e2eDatabases`) — jamais recomposées ici.
    urlE2e: testDatabaseUrl(dsn(appName), "e2e"),
    urlScratch: testDatabaseUrl(dsn(appName), "scratch"),
  };
}

/** ORM qui servira une entité générée. */
export type TEntityOrm = "drizzle" | "mongoose";

/** Paquet Nodefony de chaque ORM — celui qu'un module déclare en peer, celui qu'un message nomme. */
const ORM_MODULE: Record<TEntityOrm, string> = {
  drizzle: "@nodefony/drizzle",
  mongoose: "@nodefony/mongoose",
};

/**
 * Connecteur de `@nodefony/mongoose` (`FRAMEWORK_CONNECTOR`, `registerStores.ts`).
 *
 * Recopié parce que le cœur ne dépend pas des modules ORM ; le test du
 * générateur le confronte à la constante du module, pour que les deux ne
 * divergent pas en silence.
 */
export const MONGOOSE_CONNECTOR = "nodefony";

/**
 * Échantillon d'une référence MongoDB : un ObjectId bien formé, varié par `n`.
 *
 * Il doit satisfaire le schéma Zod de la référence (`OBJECT_ID_PATTERN`, `entityFields.ts`) —
 * un identifiant UUID y serait refusé, et le test généré échouerait sur lui-même.
 */
function objectIdSample(): { fixed: unknown; expr: string } {
  return {
    fixed: "1".padStart(24, "0"),
    expr: 'n.toString(16).padStart(24, "0")',
  };
}

/**
 * Choisit l'ORM qui servira une entité générée — ou refuse, si aucun ne le fera.
 *
 * Drizzle d'abord : une application qui porte les deux ORM (MongoDB pour un
 * module, SQL pour le reste) a déclaré Drizzle pour ses tables, et c'est ce que
 * `create entity` produisait avant de savoir écrire un schéma document. Mongoose
 * seul → une entité DOCUMENT. Aucun des deux → refus, avec le geste.
 *
 * La brique se cherche dans l'APP autant que dans la cible : un module est un
 * workspace qui déclare les paquets Nodefony en peerDependencies, c'est l'app
 * qui les installe.
 *
 * @param targetDeps - dépendances déclarées par la cible (app ou module)
 * @param projectDeps - dépendances déclarées par l'application
 * @param targetName - nom de la cible, repris dans le message
 * @param prefix - préfixe du message, pour l'option qui a déclenché la garde
 * @returns l'ORM retenu
 * @throws Error quand l'application ne porte aucun ORM
 */
export function resolveEntityOrm(
  targetDeps: ReadonlySet<string>,
  projectDeps: ReadonlySet<string>,
  targetName: string,
  prefix = "",
): TEntityOrm {
  const has = (dep: string): boolean =>
    targetDeps.has(dep) || projectDeps.has(dep);
  if (has("@nodefony/drizzle")) {
    return "drizzle";
  }
  if (has("@nodefony/mongoose")) {
    return "mongoose";
  }
  throw new Error(
    `${prefix}aucun ORM dans ${targetName} — ajoute @nodefony/drizzle (SQL) ou ` +
      `@nodefony/mongoose (MongoDB) aux dépendances + use(…) au manifeste modules ` +
      `de nodefony.config.ts, puis relance`,
  );
}

/**
 * Les paquets d'un manifeste qui comptent pour CHOISIR l'ORM d'une entité
 * ({@link resolveEntityOrm}).
 *
 * Les blocs d'EXÉCUTION d'abord (`dependencies`, `peerDependencies`) : un ORM
 * déclaré seulement en `devDependencies` sert un module de développement — le
 * connecteur SQLite de la démo, dans une application MongoDB — et une entité
 * de l'application, qui part en production, ne peut pas s'y appuyer. Vécu :
 * « Drizzle d'abord » y écrivait une table SQL qui importait `userTable` d'un
 * `User` Mongoose, et l'application ne se bâtissait plus. Aucun ORM
 * d'exécution déclaré : tous les blocs, comme avant.
 *
 * @param manifest - manifeste relu (app ou module)
 * @returns les noms à donner à {@link resolveEntityOrm}
 */
export function ormDependencyNames(manifest: IPackageManifest): Set<string> {
  const runtime = dependencyNames(manifest, [
    "dependencies",
    "peerDependencies",
  ]);
  return Object.values(ORM_MODULE).some((name) => runtime.has(name))
    ? runtime
    : dependencyNames(manifest);
}

/**
 * Options de `create entity` qui n'ont de sens qu'en SQL — refusées sur une
 * entité document plutôt qu'ignorées.
 *
 * Une option ignorée est pire qu'un refus : l'utilisateur croit avoir obtenu
 * une table `website` en `snake_case`, et découvre une collection `posts` en
 * camelCase le jour où il la cherche. Chaque entrée compare la réponse au
 * DÉFAUT de la spec — seule façon de distinguer « demandé » de « non dit ».
 *
 * @param answers - réponses résolues de `create entity`
 * @param entity - nom de l'entité, repris dans le message
 * @throws Error en nommant la première option SQL demandée
 */
export function assertNoSqlOnlyOptions(
  answers: TScaffoldAnswers,
  entity: string,
): void {
  // La LISTE vient de la spec (`askIf: "hasSqlOrm"`) : la même source décide
  // de ce que le dialogue tait, de ce que l'aide annote et de ce qui est
  // refusé ici. Seule la RAISON, propre à chaque option, s'écrit à part.
  const spec = getScaffoldSpec("entity").at(0);
  for (const question of spec?.questions ?? []) {
    if (question.askIf !== "hasSqlOrm") continue;
    const value = answers[question.key];
    const given = Array.isArray(value)
      ? value.length > 0
      : value !== undefined &&
        String(value).trim() !== String(question.default).trim();
    if (!given) continue;
    const option = flagFor(question);
    throw new Error(
      `create entity ${entity} : « ${option} » est une option SQL, et cette ` +
        `application persiste sur MongoDB (@nodefony/mongoose) — ` +
        `${SQL_ONLY_REASON[question.key] ?? "elle n'a pas d'équivalent pour un document"}.\n` +
        `  → relancer sans « ${option} » (les champs \`:index\` et \`:unique\` restent disponibles)`,
    );
  }
}

/** Pourquoi chaque réglage SQL n'a pas de sens pour un document — le message du refus. */
const SQL_ONLY_REASON: Readonly<Record<string, string>> = {
  table: "le nom de la collection vient du nom de l'entité",
  columnCase: "un document garde le nom de ses propriétés",
  idName: "la clé d'un document est `_id`, servie en `id`",
  dialect: "MongoDB n'a pas de dialecte SQL",
  id: "la clé d'un document est un ObjectId natif",
  index: "un index composite s'écrit à la main dans le schéma",
  uniqueIndex: "un index composite s'écrit à la main dans le schéma",
};

/**
 * Racine du paquet `nodefony` contenant `templates/` — remontée depuis CE fichier
 * (source `src/cli/scaffold/`, bundle `dist/node/cli/scaffold/` : la remontée
 * marche pour les deux sans dépendre de la profondeur).
 */
export function findPackageRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 7; i++) {
    const manifest = path.join(dir, "package.json");
    if (existsSync(manifest)) {
      try {
        const pkg = parsePackageManifest(
          readFileSync(manifest, "utf8"),
          manifest,
        );
        if (manifestString(pkg, "name") === "nodefony") {
          return dir;
        }
      } catch {
        // package.json illisible → continuer la remontée
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  throw new Error("paquet nodefony introuvable (templates/)");
}

/** Gabarit du `Dockerfile` d'une application, relatif à la racine du paquet. */
const APP_DOCKERFILE_TEMPLATE = ["templates", "app", "base", "Dockerfile.tpl"];

/** Gabarit de la grille de lint d'une application, relatif à la racine du paquet. */
const APP_OXLINTRC_TEMPLATE = ["templates", "app", "base", "oxlintrc.json.tpl"];

/** Gabarit de la grille de lint livrée par le framework, relatif à la racine du paquet. */
const APP_LINT_BASE_TEMPLATE = [
  "templates",
  "app",
  "base",
  "nodefony.oxlintrc.json.tpl",
];

/** Ce que le gabarit `Dockerfile.tpl` lit — cf {@link appDockerfileData}. */
export interface IAppDockerfileData {
  /** Nom de l'application : titre et étiquettes OCI de l'image. */
  appName: string;
  /** Gestionnaire choisi à la création, nommé dans les commentaires. */
  packageManager: PackageManagerName;
  /**
   * Les scripts qui en appellent d'autres passent par le MÊME gestionnaire :
   * bun réécrit `npm run` à sa façon.
   */
  pmRun: string;
  /**
   * Binaire `nodefony` lancé par l'image — même chemin sous les quatre
   * gestionnaires, jamais `node_modules/.bin/` (shell sous pnpm).
   */
  imageCli: string;
  /**
   * Installation, cache et élagage de l'image : `npm ci` exige
   * `package-lock.json`, et `npm prune` refuse `workspace:*`.
   */
  toolchain: IPackageManagerToolchain;
}

/**
 * Les valeurs que lit le `Dockerfile` d'une application — UNE source pour
 * `create app` (qui les étale dans le contexte de son layer) et pour la
 * contribution du paquet (`scaffold:sync --update`, `nodefony upgrade`) : une
 * valeur calculée deux fois finirait par différer, et la copie suivie de
 * l'application serait alors « retouchée » sans que personne n'y ait touché.
 *
 * @param appName - nom de l'application
 * @param packageManager - son gestionnaire de paquets
 * @returns le contexte du gabarit
 */
export function appDockerfileData(
  appName: string,
  packageManager: PackageManagerName,
): IAppDockerfileData {
  return {
    appName,
    packageManager,
    pmRun: `${packageManager} run`,
    imageCli: IMAGE_NODEFONY_BIN,
    toolchain: packageManagerToolchain(packageManager),
  };
}

/**
 * Rend le `Dockerfile` d'une application, tel que `create app` l'écrit.
 *
 * Même gabarit, mêmes options du moteur, même contexte
 * ({@link appDockerfileData}) que le layer `base` de `create app` — l'égalité
 * des deux rendus est éprouvée par gestionnaire (`appDockerfile.test.ts`).
 *
 * @param appName - nom de l'application
 * @param packageManager - son gestionnaire de paquets
 * @param packageRoot - racine du paquet `nodefony` (défaut : celle de ce fichier)
 * @returns le texte du `Dockerfile`
 * @throws si le gabarit laisse une balise non rendue
 */
export function renderAppDockerfile(
  appName: string,
  packageManager: PackageManagerName,
  packageRoot: string = findPackageRoot(),
): string {
  const rendered = new Eta(ETA_OPTIONS).renderString(
    readFileSync(path.join(packageRoot, ...APP_DOCKERFILE_TEMPLATE), "utf8"),
    appDockerfileData(appName, packageManager),
  );
  if (rendered.includes("<%")) {
    throw new Error("tag eta résiduel dans Dockerfile");
  }
  return rendered;
}

/**
 * Rend un gabarit de lint du layer `base` hors de `create app`, avec les mêmes
 * options du moteur.
 *
 * @param segments - chemin du gabarit, relatif à la racine du paquet
 * @param data - données du gabarit
 * @param packageRoot - racine du paquet `nodefony`
 * @returns le texte rendu
 * @throws si le gabarit laisse une balise non rendue
 */
function renderLintTemplate(
  segments: readonly string[],
  data: Record<string, unknown>,
  packageRoot: string,
): string {
  const rendered = new Eta(ETA_OPTIONS).renderString(
    readFileSync(path.join(packageRoot, ...segments), "utf8"),
    data,
  );
  if (rendered.includes("<%")) {
    throw new Error(`tag eta résiduel dans ${segments.join("/")}`);
  }
  return rendered;
}

/**
 * Rend la grille de lint LIVRÉE (`nodefony.oxlintrc.json`), telle que
 * `create app` l'écrit : règles, catégories, surcharges et options du
 * framework, que `nodefony upgrade` rafraîchit.
 *
 * Même gabarit et mêmes options du moteur que le layer `base` ; la grille ne
 * dépend d'aucune réponse (préréglage, front, base) — l'égalité des deux rendus
 * est éprouvée par `appOxlintrc.test.ts`.
 *
 * @param packageRoot - racine du paquet `nodefony` (défaut : celle de ce fichier)
 * @returns le texte de `nodefony.oxlintrc.json`
 * @throws si le gabarit laisse une balise non rendue
 */
export function renderAppLintBase(
  packageRoot: string = findPackageRoot(),
): string {
  return renderLintTemplate(APP_LINT_BASE_TEMPLATE, {}, packageRoot);
}

/** Une exclusion propre à l'application, et les commentaires qui l'expliquent. */
export interface IAppIgnorePattern {
  /** Le motif, tel qu'oxlint le lit. */
  readonly pattern: string;
  /** Lignes de commentaire écrites avec lui (`// …`), rendues au-dessus. */
  readonly comments: readonly string[];
}

/**
 * Rend la grille de lint de l'APPLICATION (`.oxlintrc.json`) : elle étend la
 * grille livrée et porte ce qu'oxlint n'hérite pas d'une grille étendue —
 * `env` et `ignorePatterns`.
 *
 * C'est une semence : posée une fois, elle est ensuite à l'application.
 *
 * @param appIgnorePatterns - exclusions propres à l'application, ajoutées
 *   après celles du framework (reprises d'une ancienne grille retouchée) ; un
 *   motif nu, ou avec ses commentaires
 * @param packageRoot - racine du paquet `nodefony` (défaut : celle de ce fichier)
 * @returns le texte de `.oxlintrc.json`
 * @throws si le gabarit laisse une balise non rendue
 */
export function renderAppOxlintrc(
  appIgnorePatterns: readonly (string | IAppIgnorePattern)[] = [],
  packageRoot: string = findPackageRoot(),
): string {
  const entries: IAppIgnorePattern[] = appIgnorePatterns.map((p) =>
    typeof p === "string" ? { pattern: p, comments: [] } : p,
  );
  return renderLintTemplate(
    APP_OXLINTRC_TEMPLATE,
    { appIgnorePatterns: entries },
    packageRoot,
  );
}

/**
 * Workspaces nodefony d'un CHECKOUT du repo (`src/nodefony` + `src/packages/@nodefony/*`),
 * résolus depuis la racine du paquet `nodefony`. Un paquet INSTALLÉ (node_modules)
 * n'a pas ce voisinage → `null` (le mode link n'a de sens que sur un checkout).
 */
export function resolveLocalWorkspaces(
  packageRoot: string,
): Record<string, string> | null {
  const packagesDir = path.resolve(packageRoot, "..", "packages", "@nodefony");
  if (!existsSync(packagesDir)) {
    return null;
  }
  const map: Record<string, string> = { nodefony: packageRoot };
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      map[`@nodefony/${entry.name}`] = path.join(packagesDir, entry.name);
    }
  }
  return map;
}

/**
 * Mode link : réécrit dans le `package.json` GÉNÉRÉ toute dep `nodefony` /
 * `@nodefony/*` en `file:<workspace>` — `npm install` symlinke le checkout local
 * et installe ses deps transitives. Rend l'app contrôlable AVANT toute release
 * npm (dev du framework) ; les deps publiques (zod, react…) restent au registre.
 *
 * @param packageManager - gestionnaire de l'app : il décide du protocole
 *   ({@link localLinkSpecifier})
 * @returns les noms de paquets liés (triés, pour le récap)
 * @throws si une dep du scope nodefony n'existe pas dans le checkout
 */
export function linkLocalDeps(
  destDir: string,
  workspaces: Record<string, string>,
  writer: ScaffoldWriter,
  packageManager: PackageManagerName = "npm",
): string[] {
  const manifest = readPackageManifest(
    path.join(destDir, "package.json"),
    writer,
  );
  const linked: string[] = [];
  for (const block of ["dependencies", "devDependencies"]) {
    if (manifest.data[block] === undefined) {
      continue;
    }
    const deps = ensureObjectField(manifest, block);
    for (const name of Object.keys(deps)) {
      if (name !== "nodefony" && !name.startsWith("@nodefony/")) {
        continue;
      }
      const workspace = workspaces[name];
      if (!workspace) {
        throw new Error(`link : workspace introuvable pour ${name}`);
      }
      deps[name] = localLinkSpecifier(workspace, packageManager);
      linked.push(name);
    }
  }
  writePackageManifest(manifest, writer);
  return linked.sort();
}

/**
 * Le specifier qui lie un paquet au checkout, selon le gestionnaire.
 *
 * npm, yarn et bun : `file:` — npm en fait un lien symbolique. pnpm : `link:`,
 * parce que son `file:` COPIE le dossier dans son magasin, une copie par
 * contexte de pairs : deux importeurs du même paquet lié n'en partageaient pas
 * l'instance. `link:` est un lien vers le checkout, une seule instance.
 *
 * Le chemin VOYAGE (le `package.json` généré est lu, commité, partagé) : il
 * s'écrit avec des `/` sur toutes les plateformes, là où `workspace` porte le
 * séparateur natif (`D:\a\checkout\src\nodefony` sous Windows).
 *
 * @param workspace - dossier du paquet dans le checkout (séparateur natif)
 * @param packageManager - gestionnaire de l'app
 * @returns `file:<chemin>` ou `link:<chemin>`
 */
export function localLinkSpecifier(
  workspace: string,
  packageManager: PackageManagerName,
): string {
  const protocol = packageManager === "pnpm" ? "link" : "file";
  return `${protocol}:${workspace.split(path.sep).join("/")}`;
}

/**
 * Déclare dans l'APPLICATION ce que la config Vite d'un module local résout
 * depuis la racine : le plugin de son moteur et le runtime de ce moteur.
 *
 * La config Vite est générée à la racine de l'app, une seule instance par
 * famille : elle importe le plugin de CHAQUE moteur présent, et son
 * `resolve.dedupe` force le runtime (`react`, `vue`…) à se résoudre depuis
 * la racine. C'est la doctrine de `@nodefony/frontend` — l'application porte
 * vite et ses plugins. Un module dont le front n'est pas celui de l'app (la
 * démo React dans une app Svelte) ne tenait que par le hissage de npm ; sous
 * pnpm, Vite ne trouvait pas `@vitejs/plugin-react`, ne démarrait pas, et
 * AUCUN bundle n'était servi — ni celui du module, ni celui de l'app.
 *
 * Une déclaration existante de l'app n'est jamais réécrite ; les `@types/*`
 * restent au module, qui seul les compile.
 *
 * @param appDir - racine de l'app
 * @param moduleDir - dossier du module (`<app>/modules/<nom>`)
 * @param writer - transaction du scaffold
 * @returns les paquets ajoutés à l'app (triés)
 */
export function hoistModuleFrontDeps(
  appDir: string,
  moduleDir: string,
  writer: ScaffoldWriter,
): string[] {
  const moduleManifest = readPackageManifest(
    path.join(moduleDir, "package.json"),
    writer,
  );
  const declared = dependencyNames(moduleManifest, [
    "dependencies",
    "devDependencies",
  ]);
  const wanted: Record<string, string> = {};
  for (const params of Object.values(FRONTEND_PARAMS)) {
    const all: Record<string, string> = { ...params.deps, ...params.devDeps };
    const plugins = Object.keys(all).filter((n) => n.includes("plugin"));
    if (!plugins.some((n) => declared.has(n))) continue;
    for (const [name, range] of Object.entries(all)) {
      if (!name.startsWith("@types/")) wanted[name] = range;
    }
  }
  const app = readPackageManifest(path.join(appDir, "package.json"), writer);
  const present = dependencyNames(app, ["dependencies", "devDependencies"]);
  const added: string[] = [];
  for (const [name, range] of Object.entries(wanted)) {
    if (present.has(name)) continue;
    ensureObjectField(app, "devDependencies")[name] = range;
    added.push(name);
  }
  if (added.length > 0) writePackageManifest(app, writer);
  return added.sort();
}

/**
 * Lie au checkout les PAIRS du framework d'un module local, en dépendances de
 * développement (mode link sous pnpm).
 *
 * pnpm installe d'office un pair que le module ne porte pas, et le prend au
 * REGISTRE même quand la racine de l'app porte le paquet lié : le module
 * tournait alors sur la version publiée, la racine sur le checkout — deux
 * `Container` distincts, et le Kernel refusait le module. Le pair satisfait
 * par le même lien, il n'existe plus qu'une instance.
 *
 * @param moduleDir - dossier du module (`<app>/modules/<nom>`)
 * @param workspaces - paquets du checkout ({@link resolveLocalWorkspaces})
 * @param writer - transaction du scaffold
 * @param packageManager - gestionnaire de l'app
 * @returns les noms de pairs liés (triés)
 * @throws si un pair du scope nodefony n'existe pas dans le checkout
 */
export function linkLocalPeers(
  moduleDir: string,
  workspaces: Record<string, string>,
  writer: ScaffoldWriter,
  packageManager: PackageManagerName,
): string[] {
  const manifest = readPackageManifest(
    path.join(moduleDir, "package.json"),
    writer,
  );
  if (manifest.data["peerDependencies"] === undefined) {
    return [];
  }
  const peers = ensureObjectField(manifest, "peerDependencies");
  const linked: string[] = [];
  for (const name of Object.keys(peers)) {
    if (name !== "nodefony" && !name.startsWith("@nodefony/")) {
      continue;
    }
    const workspace = workspaces[name];
    if (!workspace) {
      throw new Error(`link : workspace introuvable pour ${name}`);
    }
    ensureObjectField(manifest, "devDependencies")[name] = localLinkSpecifier(
      workspace,
      packageManager,
    );
    linked.push(name);
  }
  writePackageManifest(manifest, writer);
  return linked.sort();
}

/**
 * La phrase qui nomme un caractère invisible d'une valeur refusée, précédée
 * d'un point — chaîne vide quand il n'y en a pas. Un point, pas un saut de
 * ligne : le rendu du refus replie le paragraphe, et y collerait la phrase.
 *
 * @param value - la valeur refusée
 * @returns le complément du message de refus
 */
function invisibleNote(value: string): string {
  const note = describeInvisibleChars(value);
  return note === null ? "" : `. ${note}`;
}

/**
 * Complète et VALIDE des réponses partielles contre la spec d'un type : défauts
 * appliqués, patterns vérifiés, choix contraints à leur liste. Le contexte des
 * templates est donc complet PAR CONSTRUCTION (eta ne rend jamais un `undefined`
 * silencieux). Les questions `askIf` non satisfaites sont forcées à `false` ;
 * celles dont l'`askWhen` n'est pas satisfait retombent à leur DÉFAUT — une
 * réponse qui porte sur ce qui ne sera pas généré n'a rien à décider.
 *
 * L'ordre de la spec fait foi : une question `askWhen` lit la réponse DÉJÀ
 * résolue de celle qu'elle désigne, donc cette dernière doit la précéder.
 *
 * @throws Error si une valeur viole la spec (message = libellé + attendu)
 */
export function resolveAnswers(
  spec: IScaffoldTypeSpec,
  partial: TScaffoldAnswers,
  caps: IScaffoldCaps,
): TScaffoldAnswers {
  const answers: TScaffoldAnswers = {};
  for (const q of spec.questions) {
    let value: TScaffoldAnswers[string] | undefined = partial[q.key];
    if (q.askIf === "hasCheckout" && !caps.hasCheckout) {
      value = false;
    }
    if (q.askWhen && String(answers[q.askWhen.key]) !== q.askWhen.equals) {
      value = undefined;
    }
    value ??= q.default;
    if (q.type === "boolean") {
      answers[q.key] = value === true || value === "true";
      continue;
    }
    if (q.type === "list") {
      // Chaque valeur reste ENTIÈRE. Les passer par `String()` comme les autres
      // les souderait en une seule, et l'appelant récupérerait un index de quatre
      // colonnes là où il en avait demandé deux de deux.
      answers[q.key] = Array.isArray(value)
        ? value.map(String).filter((v) => v.length > 0)
        : typeof value === "string" && value.length > 0
          ? [value]
          : [];
      continue;
    }
    const str = String(value);
    if (q.type === "choice") {
      if (!q.choices?.some((c) => c.value === str)) {
        const allowed = q.choices?.map((c) => c.value).join(" | ") ?? "";
        throw new Error(
          `${q.key} invalide « ${str} » — attendu : ${allowed}${invisibleNote(str)}`,
        );
      }
    }
    if (q.pattern && !new RegExp(q.pattern, "u").test(str)) {
      throw new Error(
        `${q.key} invalide « ${str} » — ${q.patternHint ?? q.pattern}${invisibleNote(str)}`,
      );
    }
    answers[q.key] = str;
  }
  return answers;
}

/**
 * Déclare en `peerDependencies` chaque paquet Nodefony que les fichiers
 * écrits dans un MODULE importent sans que son manifeste le porte.
 *
 * Un module est un workspace : il déclare ses briques, l'application les
 * installe. Les briques se CHERCHENT dans l'application (un controller généré
 * dans un module importe `IUser` dès que l'app porte la sécurité) : sans cette
 * déclaration, le module compile par le hoisting de l'app et `doctor` le
 * refuse. Les imports se lisent avec la règle même de `doctor`.
 *
 * @param dir - racine du module (celle de son `package.json`)
 * @param manifest - manifeste du module, déjà lu ; complété en place
 * @param files - fichiers écrits, relatifs à `dir`
 * @param peerRange - plage écrite pour chaque peer ajoutée
 *   (`frameworkPeerRange` — jamais `*`, qui refuse les préversions)
 * @param required - briques dont le code dépend SANS les importer (le module
 *   ORM qui sert le connecteur d'un schéma Mongoose, écrit en littéral)
 * @returns vrai si le manifeste a été réécrit
 */
function declareImportedPeers(
  dir: string,
  manifest: IPackageManifest,
  files: readonly string[],
  writer: ScaffoldWriter,
  peerRange: string,
  required: readonly string[] = [],
): boolean {
  const own = manifestString(manifest, "name") ?? "";
  const declared = dependencyNames(manifest);
  const missing = new Set(required.filter((dep) => !declared.has(dep)));
  for (const rel of files) {
    if (!rel.endsWith(".ts")) continue;
    for (const { dep } of nodefonyImports(writer.read(path.join(dir, rel)))) {
      if (dep !== own && !declared.has(dep)) missing.add(dep);
    }
  }
  if (missing.size === 0) return false;
  const peer = ensureObjectField(manifest, "peerDependencies");
  for (const dep of [...missing].sort()) peer[dep] = peerRange;
  writePackageManifest(manifest, writer);
  return true;
}

/**
 * Rend un layer de templates (`*.tpl`) dans `destDir` via eta. Les noms de
 * fichiers peuvent porter des TOKENS (`__NAME__Controller.ts.tpl`) remplacés
 * par `tokens` — un template ne peut pas mettre de tag eta dans un nom de
 * fichier, le token est l'équivalent côté chemin.
 */
function renderLayer(
  eta: Eta,
  srcDir: string,
  destDir: string,
  data: Record<string, unknown>,
  written: string[],
  writer: ScaffoldWriter,
  tokens?: Record<string, string>,
): void {
  const entries = readdirSync(srcDir, { withFileTypes: true, recursive: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".tpl")) {
      continue;
    }
    const abs = path.join(entry.parentPath, entry.name);
    let relDir = path.relative(srcDir, entry.parentPath);
    const segments = relDir.split(path.sep);
    // `split` rend toujours au moins un segment (« » pour la racine).
    const mapped = DIR_RENAMES[segments[0] ?? ""];
    if (mapped) {
      relDir = path.join(mapped, ...segments.slice(1));
    }
    const base = entry.name.replace(/\.tpl$/u, "");
    let rel = path.join(relDir, RENAMES[base] ?? base);
    for (const [token, value] of Object.entries(tokens ?? {})) {
      rel = rel.replaceAll(token, value);
    }
    renderTemplateFile(eta, abs, destDir, rel, data, written, writer);
  }
}

/**
 * Rend UN gabarit (`*.tpl`) vers `rel` sous `destDir` — le geste de chaque
 * fichier d'un layer, appelable seul quand un gabarit partagé doit être posé
 * ailleurs que dans son layer (la feuille de l'accueil d'une app sans front).
 *
 * @throws si un tag eta survit au rendu (gabarit cassé)
 */
function renderTemplateFile(
  eta: Eta,
  abs: string,
  destDir: string,
  rel: string,
  data: Record<string, unknown>,
  written: string[],
  writer: ScaffoldWriter,
): void {
  const rendered = eta.renderString(readFileSync(abs, "utf8"), data);
  // Garantie zéro résidu : un tag eta non fermé/écrit à la main qui survit au
  // rendu = template cassé, on refuse d'écrire un projet corrompu.
  if (rendered.includes("<%")) {
    throw new Error(`tag eta résiduel dans ${rel}`);
  }
  // Un gabarit ENTIÈREMENT conditionnel s'enveloppe dans son `if` et ne rend
  // rien quand la condition est fausse. Écrire le fichier vide poserait dans
  // le projet un test qui ne teste rien, ou une config que rien ne lit — et
  // personne ne saurait dire s'il est vide par erreur ou par conception.
  // Un fichier vide n'ayant aucun usage légitime, l'absence est le bon rendu.
  if (rendered.trim() === "") {
    return;
  }
  writer.write(path.join(destDir, rel), rendered);
  // Un layer peut réécrire le fichier d'un précédent (`complete` remplace le
  // `.env.example` de `base`) : un fichier, une ligne dans la liste annoncée.
  if (!written.includes(rel)) {
    written.push(rel);
  }
}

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
function renderProjectAgents(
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

/**
 * Pose le fichier-POINTEUR d'instructions des agents donnés, s'il manque.
 *
 * Extrait de {@link renderProjectAgents} pour être appelable AILLEURS : c'est
 * `nodefony ai:mcp --agent <clé>` qui câble un agent après la création de
 * l'application, et c'est donc là que son pointeur doit apparaître. Sans cette
 * fonction, filtrer les pointeurs à la création (pour ne plus déposer un
 * `GEMINI.md` chez qui a demandé Claude) aurait privé de son fichier tout agent
 * ajouté ensuite — on aurait remplacé un défaut par un autre.
 *
 * Un pointeur DÉJÀ présent n'est jamais réécrit : celui qu'un développeur a
 * remplacé lui appartient.
 *
 * @param projectRoot - racine de l'application.
 * @param keys - clés des agents concernés.
 * @param appName - nom de l'application (rendu dans le gabarit).
 * @returns les fichiers réellement écrits, relatifs à la racine.
 */
export function writeAgentPointers(
  projectRoot: string,
  keys: readonly string[],
  appName: string,
): string[] {
  const pointeurs = pointeursInstructions(keys);
  if (pointeurs.length === 0) {
    return [];
  }
  const tplDir = path.join(
    findPackageRoot(),
    "templates",
    "app",
    "agent-instructions",
  );
  const template = readFileSync(path.join(tplDir, "POINTEUR.md.tpl"), "utf8");
  // 🔴 `ETA_OPTIONS`, jamais une option recomposée : `autoTrim: false` en fait
  // partie, et l'oublier ici AVALAIT la ligne vide qui suit le titre. Le
  // pointeur arrivait donc non conforme au prettier que l'application embarque
  // — mesuré sur le banc : `npm run verify` échoue, l'agent lance
  // `prettier --write CLAUDE.md`, puis relance `verify`. Deux à trois tours
  // perdus par utilisateur, sur un fichier de dix lignes, et un premier contact
  // qui commence par un rouge dont il n'est pas responsable.
  const eta = new Eta(ETA_OPTIONS);
  const written: string[] = [];
  for (const { file, agents } of pointeurs) {
    const target = path.join(projectRoot, file);
    // 🔴 Le dossier parent d'abord. Tous les pointeurs vivaient à la racine
    // jusqu'à celui de Copilot, qui est le premier en SOUS-DOSSIER
    // (`.github/copilot-instructions.md`) : sans ce `mkdir`, `wx` lève ENOENT —
    // qui n'est pas EEXIST, donc n'est pas rattrapé, donc fait échouer la
    // création de l'application entière pour un fichier d'appoint.
    mkdirSync(path.dirname(target), { recursive: true });
    // `wx` : créer OU échouer, en une seule opération du système de fichiers.
    // Un `existsSync` suivi d'un `writeFileSync` laisse une fenêtre entre les
    // deux — un fichier apparu entre-temps était ÉCRASÉ, alors que l'intention
    // est précisément de ne jamais toucher un pointeur existant. Le drapeau
    // porte cette intention sans fenêtre.
    try {
      writeFileSync(
        target,
        eta.renderString(template, {
          appName,
          pointeur: file,
          agents: agents.join(" et "),
        }),
        { encoding: "utf8", flag: "wx" },
      );
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw err;
    }
    // Même grammaire que partout ailleurs — cette liste est AFFICHÉE à qui va
    // ouvrir les fichiers, et un chemin natif est celui qu'il peut recopier.
    written.push(toNativeRelativePath(file));
  }
  return written;
}

/**
 * Racine du PROJET Nodefony courant — cible des scaffolds IN-PROJECT (controller,
 * module, entity), par opposition à `create app` qui crée un dossier neuf.
 *
 * Ré-export : la définition vit dans `../projectRoot` (module sans dépendance),
 * partagée avec le lanceur `bin/nodefony` qui s'en sert pour déléguer au CLI de
 * l'app. Une seule définition de « où commence l'app ».
 */
export { findProjectRoot };

/** Cible d'un scaffold in-project : l'app racine ou un module du projet. */
export interface IScaffoldTarget {
  kind: "app" | "module";
  /** Nom affichable (package.json `name`). */
  name: string;
  /** Dossier du code (contient `index.ts` + `nodefony/`). */
  dir: string;
}

/**
 * Cibles de scaffold du projet : l'app racine + les modules locaux
 * (`modules/<x>/` portant `package.json` + `index.ts` — le layout produit par
 * `create module`). Consommée par le CLI (validation `--module`) et par le
 * futur formulaire Studio (liste de choix dynamique par projet).
 */
/**
 * Capacités de l'environnement, telles que le MOTEUR les voit.
 *
 * Sert aux questions conditionnelles (`askIf`) : `link` (créer une app branchée sur le
 * checkout local du framework, au lieu des paquets npm publiés) n'a de sens que si un
 * checkout est résolvable ; la clé primaire d'une entité n'a rien à choisir sur une
 * application MongoDB. Un front ne peut PAS le deviner — seul le serveur sait ce
 * qu'il y a sur le disque. Le figer côté client reviendrait à supprimer une option,
 * ou à en proposer une morte, en silence.
 *
 * SOURCE UNIQUE des capacités : le terminal, `--describe-json` et Studio l'appellent.
 *
 * @param dir - dossier d'où remonter au projet (défaut : répertoire courant).
 * @returns les capacités passées à {@link resolveAnswers} et aux dialogues.
 */
export function scaffoldCaps(dir: string = process.cwd()): IScaffoldCaps {
  const caps: IScaffoldCaps = {
    hasCheckout: resolveLocalWorkspaces(findPackageRoot()) !== null,
  };
  const orm = projectOrm(dir);
  if (orm !== null) {
    caps.hasSqlOrm = orm === "drizzle";
  }
  return caps;
}

/**
 * ORM que déclare l'application qui contient `dir` — `null` hors projet ou sans ORM.
 *
 * Même préséance que {@link resolveEntityOrm} (Drizzle d'abord), qui reste la
 * garde du moteur : celle-ci ne sert qu'à décider quoi DEMANDER.
 */
function projectOrm(dir: string): TEntityOrm | null {
  const root = findProjectRoot(dir);
  if (!root) return null;
  const file = path.join(root, "package.json");
  try {
    return resolveEntityOrm(
      ormDependencyNames(
        parsePackageManifest(readFileSync(file, "utf8"), file),
      ),
      new Set(),
      "",
    );
  } catch {
    // Aucun ORM : on ne tait aucune question.
    return null;
  }
}

/**
 * Paquets que déclare le `package.json` d'un dossier, lu par la transaction du
 * scaffold — vide si le manifeste est absent.
 *
 * @param dir - dossier du `package.json` (app ou module).
 * @param writer - transaction du scaffold.
 * @returns les noms déclarés, tous blocs confondus.
 * @throws si le manifeste existe mais est illisible ou mal formé.
 */
function declaredDependencies(
  dir: string,
  writer: ScaffoldWriter,
): Set<string> {
  const file = path.join(dir, "package.json");
  if (!writer.exists(file)) return new Set();
  return dependencyNames(readPackageManifest(file, writer));
}

/**
 * Comme {@link declaredDependencies}, restreint par {@link ormDependencyNames}
 * — l'entrée de {@link resolveEntityOrm}.
 *
 * @param dir - dossier du `package.json` (app ou module).
 * @param writer - transaction du scaffold.
 * @returns les noms qui décident de l'ORM.
 * @throws si le manifeste existe mais est illisible ou mal formé.
 */
function declaredOrmDependencies(
  dir: string,
  writer: ScaffoldWriter,
): Set<string> {
  const file = path.join(dir, "package.json");
  if (!writer.exists(file)) return new Set();
  return ormDependencyNames(readPackageManifest(file, writer));
}

function projectDependencies(root: string): Set<string> {
  const file = path.join(root, "package.json");
  if (!existsSync(file)) return new Set();
  try {
    return dependencyNames(
      parsePackageManifest(readFileSync(file, "utf8"), file),
    );
  } catch {
    return new Set();
  }
}

/**
 * Ce que le PROJET RÉEL offre comme choix à un scaffold, sans démarrer le noyau.
 *
 * Une question dont les réponses valides dépendent du projet ne peut pas être
 * décrite par la spec seule : les connecteurs déclarés, les entités déjà créées
 * et les types de colonnes réellement disponibles varient d'une application à
 * l'autre. Sans ce contexte, chaque front redemande la même chose en texte
 * libre — et une faute de frappe ne se voit qu'au démarrage suivant.
 *
 * Le calcul vit ici, au moteur, et pas dans Studio : un formulaire intelligent
 * écrit côté navigateur ne profiterait ni au terminal ni à un agent, et
 * dériverait du projet réel à la première évolution.
 */
export interface IScaffoldContext {
  /** Cibles possibles : l'application racine et ses modules locaux. */
  targets: IScaffoldTarget[];
  /** Connecteurs déclarés, avec le moteur de chacun (`mongodb` pour Mongoose). */
  connectors: IScaffoldConnector[];
  /**
   * Types de champ disponibles, et ce qu'ils deviennent dans CHAQUE moteur.
   *
   * La traduction est montrée plutôt que promise : `json` devient `jsonb` en
   * PostgreSQL et une colonne texte en SQLite, et c'est une information dont
   * dépend le choix de celui qui modélise.
   */
  columnTypes: Array<{
    /** Nom du type dans le vocabulaire Nodefony. */
    type: string;
    /** Colonne Drizzle produite par dialecte SQL, et définition Mongoose sous `mongodb`. */
    byDialect: Record<string, string>;
  }>;
  /** Entités existantes par cible — ce que `ref:` peut viser. */
  entities: Record<string, string[]>;
  /** Stratégies de clé primaire proposées. */
  idKinds: readonly string[];
}

/**
 * Lit le contexte du projet contenant `dir`.
 *
 * @param dir - un dossier quelconque du projet (la racine est retrouvée seule).
 * @param writer - accès fichiers (injectable pour les tests).
 * @returns le contexte, ou `null` si `dir` n'est pas dans un projet Nodefony.
 */
export function getScaffoldContext(
  dir: string,
  writer: ScaffoldWriter = new ScaffoldWriter(),
): IScaffoldContext | null {
  const projectRoot = findProjectRoot(dir);
  if (!projectRoot) return null;
  const targets = listTargets(projectRoot, writer);
  const entities: Record<string, string[]> = {};
  for (const target of targets) {
    entities[target.name] = readEntities(target.dir, writer);
  }
  return {
    targets,
    connectors: projectConnectors(projectRoot, writer),
    columnTypes: describeColumnTypes(),
    entities,
    idKinds: ENTITY_ID_KINDS,
  };
}

/**
 * Connecteurs sur lesquels une entité de ce projet peut naître.
 *
 * Trois formes d'application, une seule lecture :
 * - Mongoose seul : son connecteur (`nodefony`). {@link readConnectors} rendrait
 *   le `default` SQLite qu'il suppose quand rien n'est déclaré — un choix
 *   qu'aucun ORM de cette application ne sert.
 * - Drizzle seul (ou aucun ORM) : les connecteurs de la configuration.
 * - Les DEUX : ceux de Drizzle, PLUS `nodefony` quand l'infra déclarée est
 *   MongoDB — la condition même qui charge `@nodefony/mongoose` dans le
 *   manifeste. Le taire cachait une base que la console d'administration
 *   montre ; le proposer sur une infra SQL ferait naître une entité sur un ORM
 *   que l'application ne charge pas. Le générateur suit le choix
 *   (`--connector nodefony` ⇒ entité document).
 *
 * @param projectRoot - racine du projet.
 * @param writer - accès fichiers transactionnel du scaffold.
 * @returns les connecteurs, dans l'ordre où le formulaire les propose.
 */
function projectConnectors(
  projectRoot: string,
  writer: ScaffoldWriter,
): IScaffoldConnector[] {
  const mongo: IScaffoldConnector = {
    name: MONGOOSE_CONNECTOR,
    dialect: "mongodb",
  };
  if (projectOrm(projectRoot) === "mongoose") return [mongo];
  const sql: IScaffoldConnector[] = readConnectors(projectRoot, writer);
  if (
    projectDependencies(projectRoot).has("@nodefony/mongoose") &&
    declaredDatabase(projectRoot)?.family === "mongo" &&
    !sql.some((c) => c.name === MONGOOSE_CONNECTOR)
  ) {
    return [...sql, mongo];
  }
  return sql;
}

/**
 * Les choix réels d'une source `optionsFrom`, lus dans le contexte du projet.
 *
 * La cible vaut `""` pour l'application racine — la valeur qu'attend
 * `--module` absent — et le NOM du paquet pour un module, celui que
 * `resolveScaffoldTarget` reconnaît.
 *
 * @param source - la source déclarée par la question.
 * @param context - contexte du projet.
 * @returns les choix, dans l'ordre du contexte.
 */
function questionOptions(
  source: NonNullable<IScaffoldQuestion["optionsFrom"]>,
  context: IScaffoldContext,
): NonNullable<IScaffoldQuestion["choices"]> {
  switch (source) {
    case "connectors":
      return context.connectors.map((c) => ({
        value: c.name,
        label: c.name,
        hint: c.dialect,
      }));
    case "entities":
      return Object.values(context.entities)
        .flat()
        .map((name) => ({ value: name, label: name }));
    case "targets":
      return context.targets.map((t) =>
        t.kind === "app"
          ? { value: "", label: t.name, hint: "application racine" }
          : { value: t.name, label: t.name, hint: "module" },
      );
  }
}

/**
 * Remplace les réponses possibles d'une question par celles du PROJET RÉEL.
 *
 * Une question marquée `optionsFrom` n'a pas ses choix dans la spec : ils
 * dépendent de ce que l'application déclare. Sans cette hydratation, le
 * connecteur se saisit en texte libre — et une faute de frappe ne se voit
 * qu'au démarrage suivant. UNE implémentation, pour le terminal ET Studio.
 *
 * Quand le défaut de la spec ne figure pas parmi les choix réels (`default`
 * sur une application MongoDB, dont le seul connecteur est `nodefony`), le
 * défaut devient le premier choix : présélectionner une valeur qui n'existe
 * pas ferait générer une entité rattachée à un ORM absent.
 *
 * @param question - question de la spec.
 * @param context - contexte du projet ({@link getScaffoldContext}), `null` hors projet.
 * @returns la question, hydratée si elle le demande et si le projet répond.
 */
export function hydrateQuestion(
  question: IScaffoldQuestion,
  context: IScaffoldContext | null,
): IScaffoldQuestion {
  if (!question.optionsFrom || !context) return question;
  const values = questionOptions(question.optionsFrom, context);
  if (values.length === 0) return question;
  const known = values.some((v) => v.value === question.default);
  // Liste lue dans les FICHIERS — par le terminal comme par Studio, qui
  // partagent cette composition. Un connecteur ouvert dans le code d'un module
  // n'y figure pas : c'est `nodefony doctor` qui le signale, pas une note ici.
  return {
    ...question,
    type: "choice",
    choices: values,
    default: known ? question.default : (values[0]?.value ?? question.default),
  };
}

/**
 * Le nom et les workspaces du `package.json` racine, LUS par une garde —
 * jamais supposés par un cast : un manifeste illisible ou mal formé rend `{}`,
 * qui vaut le layout d'une application.
 *
 * @param projectRoot - racine du projet.
 * @param writer - transaction du scaffold (elle voit les écritures en attente).
 * @returns les deux champs que le moteur consulte, ceux qui sont bien formés.
 */
function readRootManifest(
  projectRoot: string,
  writer: ScaffoldWriter,
): IRootManifest {
  let parsed: IPackageManifest;
  try {
    parsed = readPackageManifest(
      path.join(projectRoot, "package.json"),
      writer,
    );
  } catch {
    return {};
  }
  return toRootManifest(parsed);
}

/**
 * Le nom et les workspaces d'un manifeste relu, ceux qui sont bien formés.
 *
 * @param parsed - manifeste relu.
 * @returns les deux champs dont dépend le layout des modules.
 */
function toRootManifest(parsed: IPackageManifest): IRootManifest {
  const manifest: IRootManifest = {};
  const name = manifestString(parsed, "name");
  if (name !== undefined) manifest.name = name;
  const workspaces = parsed.data["workspaces"];
  if (Array.isArray(workspaces)) {
    manifest.workspaces = workspaces.filter(
      (w): w is string => typeof w === "string",
    );
  }
  return manifest;
}

export function listTargets(
  projectRoot: string,
  writer: ScaffoldWriter = new ScaffoldWriter(),
): [IScaffoldTarget, ...IScaffoldTarget[]] {
  const readName = (dir: string): string | null => {
    try {
      const pkg = readPackageManifest(path.join(dir, "package.json"), writer);
      return manifestString(pkg, "name") ?? null;
    } catch {
      return null;
    }
  };
  // Racine sans manifeste lisible : le layout par défaut (`modules/`) reste la
  // bonne réponse — c'est celui d'une app.
  const rootManifest = readRootManifest(projectRoot, writer);
  const targets: [IScaffoldTarget, ...IScaffoldTarget[]] = [
    {
      kind: "app",
      name: rootManifest.name ?? path.basename(projectRoot),
      dir: projectRoot,
    },
  ];
  // Les dossiers de modules viennent des workspaces DÉCLARÉS : un monorepo qui
  // range ses paquets ailleurs que dans `modules/` est une cible comme une autre
  // (c'est le cas du dépôt du framework lui-même).
  const layout = resolveModuleLayout(rootManifest, path.basename(projectRoot));
  for (const rel of layout.targetDirs) {
    const modulesDir = path.join(projectRoot, ...rel.split("/"));
    if (!writer.exists(modulesDir)) {
      continue;
    }
    for (const entry of writer.listDir(modulesDir)) {
      const dir = path.join(modulesDir, entry.name);
      if (!entry.isDirectory || !writer.exists(path.join(dir, "index.ts"))) {
        continue;
      }
      targets.push({
        kind: "module",
        name: readName(dir) ?? entry.name,
        dir,
      });
    }
  }
  return targets;
}

/**
 * Résout la cible d'un scaffold in-project : l'application, ou le module
 * désigné par `--module`.
 *
 * Un module a DEUX identités — son **nom npm** (`@app/blog`, celui qui vit dans
 * son manifeste et dans celui de l'app) et son **dossier** (`blog`, celui qu'on
 * a tapé pour le créer). N'accepter que le premier faisait échouer
 * `--module blog` juste après un `create module blog` : mesuré sur un agent
 * tiers, trois tentatives perdues sur cette seule asymétrie, alors que le nom
 * court est celui que l'utilisateur a en tête.
 *
 * Le nom court est donc accepté **quand il désigne UNE cible**. Ambigu, il est
 * refusé en nommant les candidats plutôt qu'en en choisissant un : un dépôt à
 * plusieurs dossiers de workspaces peut porter `packages/@x/auth` ET
 * `modules/auth` — deux modules distincts, même nom court. Le nom npm exact
 * l'emporte toujours, et reste la façon de lever l'ambiguïté.
 *
 * @param projectRoot - racine de l'application (porte `nodefony.config.ts`).
 * @param moduleName - valeur de `--module` ; vide = l'application elle-même.
 * @param writer - accès disque injecté (simulation `--dry-run` comprise).
 * @returns la cible résolue.
 * @throws si le nom ne désigne aucune cible, ou s'il en désigne plusieurs.
 */
function resolveScaffoldTarget(
  projectRoot: string,
  moduleName: string,
  writer: ScaffoldWriter,
): IScaffoldTarget {
  const targets = listTargets(projectRoot, writer);
  const app = targets[0];
  if (!moduleName) {
    return app;
  }
  const modules = targets.filter((t) => t.kind === "module");
  const exact = modules.find((t) => t.name === moduleName);
  if (exact) {
    return exact;
  }
  const short = modules.filter((t) => path.basename(t.dir) === moduleName);
  const [only] = short;
  if (short.length === 1 && only) {
    return only;
  }
  if (short.length > 1) {
    throw new Error(
      `« ${moduleName} » désigne ${short.length} modules — reprends le nom ` +
        `complet : ${short.map((t) => t.name).join(" · ")}`,
    );
  }
  const known = targets.map((t) => `${t.name} (${t.kind})`).join(" · ");
  throw new Error(
    `module « ${moduleName} » introuvable — cibles du projet : ${known}`,
  );
}

/** `blog-post` / `BlogPost` / `blogPost` → `BlogPost`. */
export function toPascalCase(name: string): string {
  return name
    .split(/[-_\s]+/u)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join("");
}

/** `BlogPost` / `blog_post` → `blog-post`. */
export function toKebabCase(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/gu, "$1-$2")
    .replaceAll("_", "-")
    .toLowerCase();
}

/**
 * Câble une classe générée dans le décorateur-liste de l'`index.ts` cible
 * (`@controllers([...])`, `@entities([...])`, `@services([...])`) : ajoute
 * l'import après le dernier import existant + insère le nom dans le tableau du
 * décorateur. Édition TEXTUELLE gardée — toute ambiguïté = throw actionnable,
 * jamais un fichier corrompu (le fichier n'est écrit que si les insertions
 * tiennent).
 *
 * `controllers`/`entities` sont TOUJOURS rendus par les scaffolds qui les
 * consomment (`@controllers([])` inconditionnel dans `app`/`module` ; les
 * entités passent par {@link wireEntitiesDecorator}, qui crée déjà sa propre
 * liste) — le décorateur introuvable y reste un refus. `services` diffère : le
 * layer `module/base` ne le rend que si la question « service » a répondu
 * `true`, et la racine d'une app n'en déclare JAMAIS un — le cas nominal d'un
 * `create service` est donc une cible qui n'a PAS encore de `@services([...])`.
 * Pour ce seul décorateur, l'absence n'est pas un refus : on le CRÉE, juste
 * au-dessus de la classe (même position que le gabarit quand il le rend lui-même),
 * en import ant `services` depuis `"nodefony"` s'il ne l'est pas déjà.
 *
 * @throws si la classe y est déjà, si aucun import n'ancre l'insertion, ou —
 *   pour `controllers`/`entities` seulement — si le décorateur est introuvable
 *   (le message donne l'édition manuelle exacte).
 */
/**
 * L'expression d'un décorateur-liste RÉEL — jamais sa mention dans un commentaire.
 *
 * `String.replace` sans `g` réécrit la PREMIÈRE occurrence trouvée. Un `index.ts`
 * dont le TSDoc cite `@services([…])` au-dessus de la classe — ce que fait le
 * gabarit d'application, pour expliquer à quoi sert la liste — voyait donc sa
 * PROSE réécrite : `@services([…, DiscountService]) est ce qui fait EXISTER un
 * service`, phrase absurde qui s'allongeait à chaque service créé, pendant que
 * le vrai décorateur, lui, était bien étendu (constaté sur un run du banc).
 *
 * L'ancre `^[ \t]*@` suffit à trancher : une ligne de TSDoc commence par ` * `.
 * Le premier groupe capture l'indentation pour la rendre telle quelle — un
 * décorateur de classe imbriquée n'a pas à être désaligné par sa réécriture.
 *
 * @param decorator - le décorateur-liste visé.
 * @returns l'expression, multi-lignes, avec l'indentation en groupe 1 et le
 *   contenu de la liste en groupe 2.
 */
function decoratorListRe(
  decorator: "controllers" | "entities" | "services",
): RegExp {
  return new RegExp(`^([ \\t]*)@${decorator}\\(\\[([^\\]]*)\\]\\)`, "mu");
}

/**
 * Les déclarations `import` d'un source, chacune ENTIÈRE — y compris sur
 * plusieurs lignes (`import {\n  a,\n  b,\n} from "x";`), la forme que
 * prettier donne à un import trop long.
 *
 * Une lecture ligne à ligne prenait la première ligne d'un import multi-ligne
 * pour la déclaration entière : un import inséré « après » atterrissait DANS
 * ses accolades, et un nom importé sur la deuxième ligne passait pour absent.
 */
function importStatements(
  source: string,
): Array<{ start: number; end: number; text: string }> {
  const out: Array<{ start: number; end: number; text: string }> = [];
  // `import(` (dynamique) et `import.meta` ne sont pas des déclarations.
  for (const m of source.matchAll(/^import(?!\s*[(.])\b/gmu)) {
    const start = m.index;
    // La déclaration finit à sa clause `from "…"`, ou à la chaîne d'un import
    // à effet de bord (`import "x";`) — la première des deux qui vient.
    const tail = /(?:\bfrom\s*|^import\s+)(["'])[^"'\n]+\1;?/mu.exec(
      source.slice(start),
    );
    if (tail?.index === undefined) continue;
    const end = start + tail.index + tail[0].length;
    out.push({ start, end, text: source.slice(start, end) });
  }
  return out;
}

/** Position juste APRÈS le dernier import du source — `undefined` s'il n'y en a aucun. */
export function lastImportEnd(source: string): number | undefined {
  return importStatements(source).at(-1)?.end;
}

/**
 * `name` est-il déjà importé (en valeur, pas en `type`) depuis `from` ?
 *
 * Lu sur les déclarations entières : `import {\n  controllers,\n} from "…"`
 * compte, et une seconde déclaration du même nom ferait échouer la compilation
 * (TS2300, identifiant dupliqué).
 */
export function importsName(
  source: string,
  name: string,
  from: string,
): boolean {
  return importStatements(source).some(({ text }) => {
    if (!text.includes(`"${from}"`) && !text.includes(`'${from}'`))
      return false;
    if (/^import\s+type\b/u.test(text)) return false;
    const braces = /\{([\s\S]*)\}/u.exec(text)?.[1] ?? "";
    return braces
      .split(",")
      .map((part) => part.trim())
      .some((part) => part === name || part.startsWith(`${name} as `));
  });
}

/**
 * La sortie demandée ne peut pas être créée sans écraser l'existant — un nom
 * déjà câblé dans `index.ts`, ou un dossier cible non vide.
 *
 * Typée pour que la commande la classe par `instanceof` en `EX_CANTCREAT`
 * (73), et non sur une sous-chaîne de son message : une `Error` nue sortait en
 * `EX_SOFTWARE` (70), qui annonce un défaut du générateur là où l'appelant n'a
 * qu'à choisir un autre nom.
 */
export class ScaffoldConflictError extends Error {
  /**
   * @param message - le refus, lisible tel quel.
   * @param className - la classe déjà référencée, quand c'est un nom qui est
   *   pris (absente pour un dossier non vide) : c'est elle qui permet à la
   *   commande de chercher un nom libre.
   */
  constructor(
    message: string,
    readonly className?: string,
  ) {
    super(message);
    this.name = "ScaffoldConflictError";
  }
}

/**
 * Paquet qui exporte chaque décorateur de liste d'un module — l'import qu'on
 * pose quand le décorateur est CRÉÉ. Chacun vit là où vit son concept :
 * `@controllers` avec le routeur, `@entities` avec l'ORM, `@services` au cœur.
 * Un import deviné (`nodefony` pour tous) compile… jusqu'au premier build.
 */
const DECORATOR_SOURCE: Record<
  "controllers" | "entities" | "services",
  string
> = {
  controllers: "@nodefony/framework",
  entities: "@nodefony/orm-core",
  services: "nodefony",
};

export function wireDecoratorList(
  indexPath: string,
  decorator: "controllers" | "entities" | "services",
  className: string,
  importPath: string,
  writer: ScaffoldWriter,
  alreadyWiredIsNormal = false,
): void {
  const source = writer.read(indexPath);
  if (new RegExp(`\\b${className}\\b`, "u").test(source)) {
    if (alreadyWiredIsNormal) {
      // Rien à faire : l'entrée et l'import sont déjà là, et ce sont les MÊMES
      // — le fichier vient d'être réécrit sous le même nom. En ajouter une
      // seconde ferait échouer le boot sur un doublon.
      return;
    }
    throw new ScaffoldConflictError(
      `${className} est déjà référencé dans ${indexPath} — choisis un autre nom`,
      className,
    );
  }
  const importLine = `import ${className} from "${importPath}";`;
  const importAt = lastImportEnd(source);
  if (importAt === undefined) {
    throw new Error(
      `aucun import trouvé dans ${indexPath} — ajoute à la main :\n` +
        `  ${importLine}\n  @${decorator}([..., ${className}])`,
    );
  }
  // Le décorateur peut ne pas être encore importé du tout (module sans
  // controller, cible sans service) : on l'ajoute dans la MÊME passe que
  // l'import de la classe, pour ne recalculer l'offset qu'une fois.
  const from = DECORATOR_SOURCE[decorator];
  const needsDecoratorImport = !importsName(source, decorator, from);
  const extraImport = needsDecoratorImport
    ? `\nimport { ${decorator} } from "${from}";`
    : "";
  const withImport =
    source.slice(0, importAt) +
    `\n${importLine}${extraImport}` +
    source.slice(importAt);
  const decoRe = decoratorListRe(decorator);
  const match = decoRe.exec(withImport);
  if (match?.index !== undefined) {
    const list = (match[2] ?? "").trim();
    const wired = withImport.replace(
      decoRe,
      `$1@${decorator}([${list ? `${list.replace(/,\s*$/u, "")}, ` : ""}${className}])`,
    );
    writer.write(indexPath, wired);
    return;
  }
  // Décorateur ABSENT : on le CRÉE, pour les trois listes. Un module sans
  // controller est légitime — exiger un `@controllers([])` vide pour pouvoir
  // lui en ajouter un faisait refuser `create entity` et `create controller`
  // sur la forme la plus simple d'un module, alors que `@services` et
  // `@entities` étaient déjà posés au premier usage.
  //
  // `export` est TOLÉRÉ devant la classe : nos gabarits exportent en bas de
  // fichier, mais `export class X extends Module` est la forme que la doc du
  // kernel montre — et c'est celle qu'une app écrite à la main portera. Un
  // décorateur inséré AVANT `export` reste valide (`@services([X])\nexport
  // class …`), donc l'ancre d'insertion ne bouge pas.
  const classRe =
    /^(?:export\s+(?:default\s+)?)?class\s+\w+\s+extends\s+Module\b/mu;
  const classMatch = classRe.exec(withImport);
  if (classMatch?.index === undefined) {
    throw new Error(
      `« class … extends Module » introuvable dans ${indexPath} — ajoute à la main :\n` +
        `  ${importLine}\n  @${decorator}([${className}]) juste au-dessus de la classe`,
    );
  }
  const wired =
    withImport.slice(0, classMatch.index) +
    `@${decorator}([${className}])\n` +
    withImport.slice(classMatch.index);
  writer.write(indexPath, wired);
}

/**
 * Exécute un scaffold — point d'entrée UNIQUE des trois fronts (CLI rapide,
 * CLI interactif, Studio), dispatché par type :
 *  - `app` : projet NEUF dans `request.dir` (layers base/preset/frontend) ;
 *  - `controller` : IN-PROJECT — `request.dir` est le point de départ de la
 *    détection de racine (cwd de l'appelant), la cible réelle vient de
 *    `answers.module` (vide = app racine).
 *
 * Toutes les écritures passent par une TRANSACTION ({@link ScaffoldWriter}) que
 * seul le scaffold RACINE vide sur disque, une fois toutes les étapes passées :
 * un refus, même tardif, ne laisse donc jamais de projet à moitié modifié. Et
 * comme la simulation n'est que « la même exécution sans vidage », `dryRun`
 * décrit exactement ce qui se passerait — pas ce qu'un second code de
 * prévision croirait.
 *
 * @returns fichiers écrits + paquets liés — l'appelant décide du rendu (CLI ou JSON)
 * @throws Error si réponses invalides, dossier non vide sans force, ou template cassé
 */
export function runScaffold(
  request: IScaffoldRequest,
  version: string,
  options: IScaffoldRunOptions = {},
): IScaffoldResult {
  // Transaction du scaffold RACINE (`options.writer` absent) : c'est lui qui
  // commit. Un sous-scaffold hérite de celle de son appelant.
  const writer = options.writer ?? new ScaffoldWriter();
  const result = dispatchScaffold(request, version, writer);
  if (options.writer) {
    return result;
  }
  // La mise en forme entre DANS la transaction, avant que le plan soit calculé
  // ou vidé : le dry-run décrit alors le texte exact qui sera écrit. La faire
  // au vidage ferait annoncer une forme que l'exécution ne produit pas — une
  // option dont le seul rôle est de dire ce qui va se passer ne peut pas mentir.
  const forme = formatScaffoldOutput(writer, result.dest);
  const rendered =
    forme.pending > 0 ? { ...result, unformatted: forme.pending } : result;
  if (options.dryRun) {
    return { ...rendered, changes: writer.changes() };
  }
  writer.commit();
  return rendered;
}

/**
 * Réglages qu'un scaffold APPELANT passe à un sous-scaffold, et que ni la CLI
 * ni l'API publique n'exposent : ce sont des décisions du moteur, pas des
 * réponses de l'utilisateur.
 */
interface IInternalScaffoldOptions {
  /** Politique de l'entrée posée au manifeste par `create module`. */
  manifestPolicy?: "dev";
  /**
   * Gestionnaire CHOISI par `create app` pour l'application en cours de
   * création. Sans lui, le sous-scaffold le DEVINE — par un verrou qui n'existe
   * pas encore, puis par l'agent qui a lancé la commande — et une app pnpm
   * recevait une démo câblée pour npm : module non déclaré en `workspace:*`,
   * donc introuvable au démarrage, et scripts racine `npm run … --workspaces`.
   */
  packageManager?: PackageManagerName;
}

/** Résout la spec puis route vers le scaffold du type demandé. */
function dispatchScaffold(
  request: IScaffoldRequest,
  version: string,
  writer: ScaffoldWriter,
  internal: IInternalScaffoldOptions = {},
): IScaffoldResult {
  const spec = getScaffoldSpec(request.type).at(0);
  if (!spec) {
    throw new Error(`type de scaffold inconnu : ${request.type}`);
  }
  const packageRoot = findPackageRoot();
  const workspaces = resolveLocalWorkspaces(packageRoot);
  const answers = resolveAnswers(spec, request.answers, {
    hasCheckout: workspaces !== null,
  });
  if (request.type === "module") {
    return runModuleScaffold(
      request,
      answers,
      packageRoot,
      version,
      writer,
      internal,
    );
  }
  if (request.type === "controller") {
    return runControllerScaffold(
      request,
      answers,
      packageRoot,
      version,
      writer,
    );
  }
  if (request.type === "service") {
    return runServiceScaffold(request, answers, packageRoot, writer);
  }
  if (request.type === "front") {
    return runFrontScaffold(request, answers, packageRoot, version, writer);
  }
  if (request.type === "entity") {
    return runEntityScaffold(request, answers, packageRoot, version, writer);
  }
  if (request.type === "command") {
    return runCommandScaffold(request, answers, packageRoot, writer);
  }
  if (request.type === "notification") {
    return runNotificationScaffold(request, answers, packageRoot, writer);
  }
  const dest = path.resolve(request.dir);
  if (existsSync(dest) && readdirSync(dest).length > 0 && !request.force) {
    throw new ScaffoldConflictError(
      `le dossier ${dest} existe et n'est pas vide (--force pour écraser)`,
    );
  }
  const preset = answers.preset as TPresetChoice;
  // La démo montre la sécurité et le temps réel : sous `minimal`, il n'y a ni
  // l'une ni l'autre. La spec effacerait la réponse (`askWhen`) sans un mot ;
  // un `--demo` EXPLICITE mérite un refus qui le dit, avant tout fichier.
  if (request.answers.demo === true && preset !== "complete") {
    throw new Error(
      "--demo exige le préréglage complete (sécurité + temps réel) — " +
        "retire --preset minimal, ou retire --demo",
    );
  }
  const frontend = answers.frontend as TFrontendChoice;
  const front = frontend !== "none" ? FRONTEND_PARAMS[frontend] : null;
  // `null` en sqlite — le compose ne rend alors AUCUN service SQL et le `.env`
  // laisse l'ORM sur son fichier local.
  const db = resolveDatabase(
    answers.database as TDatabaseChoice,
    String(answers.name),
  );
  const license = String(answers.license);
  const packageManager: PackageManagerName = isPackageManagerName(
    answers.packageManager,
  )
    ? answers.packageManager
    : "npm";
  const data = {
    // `appName`, `packageManager`, `pmRun`, `imageCli`, `toolchain` : ce que lit
    // le `Dockerfile`, pris à la source que partage la contribution du paquet
    // (`renderAppDockerfile`). Le gestionnaire décide aussi du fichier de
    // workspace et du champ qui porte les overrides — chaque outil ne lit que
    // le sien, et un override ignoré ne prévient pas.
    ...appDockerfileData(String(answers.name), packageManager),
    // Identifiant SPDX rendu dans le manifeste ET choix du gabarit de LICENSE :
    // les deux doivent dire la même chose, le champ étant ce que lisent les
    // outils et le fichier ce que lisent les humains. Une seule source ici.
    license,
    // L'année du fichier LICENSE. Elle vaut pour la notice de copyright d'une
    // app NEUVE, et rien d'autre : le fichier est fait pour être remplacé dès
    // qu'une licence est retenue.
    year: new Date().getFullYear(),
    // Dialecte SQL de l'entité que l'application POSSÈDE (`User`) — le choix de
    // base fait à la création. `mariadb` et `mysql` parlent le même dialecte
    // Drizzle ; l'entité le redéduit au démarrage si une URL d'infra est posée.
    //
    // `null` sur MongoDB : il n'y a pas de dialecte SQL, et un défaut ici
    // ferait rendre un pilote SQL que rien n'importe.
    dialect:
      answers.database === "mongodb"
        ? null
        : answers.database === "postgres"
          ? "postgres"
          : answers.database === "sqlite" || !answers.database
            ? "sqlite"
            : "mysql",
    // Base de DOCUMENTS : `@nodefony/mongoose` remplace `@nodefony/drizzle`,
    // qui n'est pas chargé à côté — il poserait un SQLite local que personne
    // n'utilise, et chaque brique durable aurait deux candidats.
    mongo: answers.database === "mongodb",
    // Nom de la fonction de déclaration d'entry, et nom de l'entry Vite —
    // mêmes clés que `create front`, puisque c'est le MÊME template qui les rend.
    pascal: toPascalCase(String(answers.name)),
    entryName: answers.name,
    nodefonyVersion: version,
    // L'accueil de développement montre la commande d'installation et la plage
    // de Node — les MÊMES sources que la démo (`renderDemoFront`).
    installCommand: createAppCommand("", version),
    // La démo non installée se nomme sur l’accueil de développement (#797).
    learnCommand: demoAppCommand(version),
    nodeRange: NODE_ENGINE_LABEL,
    // Le sélecteur d'habillages de la page de connexion (accueil de
    // développement) : la liste du schéma `security.loginPage`, jamais une copie.
    loginPage: { path: LOGIN_PAGE_PATH, skins: LOGIN_PAGE_SKINS },
    // Un audit et un exec ont une syntaxe par outil.
    pmAudit: packageManagerCommandLines(packageManager).audit,
    pmExec: packageManagerCommandLines(packageManager).exec,
    // Catalogue de versions tierces (source unique — cf versions.ts).
    pkg: SCAFFOLD_VERSIONS,
    // Quarantaine des versions tierces (#513) : la même durée et la même
    // exemption, rendues dans l’unité de chaque gestionnaire (.npmrc,
    // pnpm-workspace.yaml, bunfig.toml) — cf releaseQuarantine.ts.
    quarantine: releaseQuarantineSettings(),
    // Bloc `allowScripts` (npm) : la règle que `nodefony upgrade` applique
    // aussi. `better-sqlite3` n'y entre que si le gabarit le DÉCLARE — même
    // condition que ses deux lignes de dépendances, confrontée au rendu par
    // `allowScripts.test.ts`.
    allowScripts: appAllowScripts(
      (name) =>
        name === "better-sqlite3" &&
        preset === "complete" &&
        (answers.database === "sqlite" || answers.demo === true),
    ),
    preset,
    complete: preset === "complete",
    // Le service d'exemple d'une app sans vitrine — même nom que celui rendu
    // plus bas, pris à la même constante : l'import et la liste `@services`
    // écrits par ce gabarit doivent désigner le fichier qui existe.
    exampleService: EXAMPLE_SERVICE,
    // Clé DISTINCTE de `complete`, et lue sous le MÊME nom par le gabarit
    // d'entité : les deux sont rendus à des moments différents (l'app à sa
    // création, l'entité plus tard), et le test e2e généré pour une entité
    // importe un helper du décor e2e généré pour l'app. Deux noms pour la même
    // question auraient laissé les deux gabarits diverger sans un mot — vécu à
    // l'écriture de cette ligne : le helper n'était pas rendu, et seul le
    // typecheck du code généré l'a dit.
    hasSecurity: preset === "complete",
    // Même raison, même nom que dans `renderProjectAgents` : le décor e2e généré
    // doit appliquer les migrations avant de démarrer en production (le
    // démarrage n'y fabrique JAMAIS le schéma), et il ne le fait que si un ORM
    // est là. Un nom différent d'une couche à l'autre pour la MÊME question
    // laisse le gabarit se rendre à moitié, sans erreur — c'est ce qui est
    // arrivé ici : la clé manquait, la condition valait `undefined`, et l'étape
    // de migration disparaissait du fichier rendu en restant verte à l'écriture.
    hasOrm: preset === "complete",
    // L'ORM ne suffit pas à dire qu'il y a des migrations : MongoDB n'a pas de
    // schéma à migrer. Le test de migrations, l'étape `orm:migrate` du décor
    // e2e et la recette de déploiement se conditionnent à CETTE clé — même nom
    // que dans `renderProjectAgents`, pour la même raison que `hasOrm`.
    hasMigrations: preset === "complete" && answers.database !== "mongodb",
    frontend,
    front,
    // Base SQL retenue : `null` = sqlite (aucun service, aucune URL).
    db,
    // Secrets PAR-PROJET, générés À LA CRÉATION (jamais au build : un build
    // doit rester pur/reproductible — en CI/prod les secrets viennent du
    // secret-manager). Consommés par `complete/env.tpl` (`.env`, gitignoré) →
    // zéro warning « clé ÉPHÉMÈRE » au premier boot. Format défini au cœur.
    secrets: generateApplicationSecrets(),
    // Secret de scellement du backplane temps réel (≥ 32 caractères), écrit
    // PRÊT mais en commentaire dans `.env` : il ne sert qu'avec le pilote
    // `redis` (plusieurs exemplaires), inutile au poste mono-process.
    realtime: { backplaneSecret: randomBytes(32).toString("base64") },
    // Compte `admin` de développement : tiré ICI, une fois par application
    // (`drawDevAdminPassword`), rendu par le semis, le `.env`, le README et
    // l'accueil, puis annoncé par `create app` via le résultat.
    devAdminPassword: drawDevAdminPassword(),
    // Décor Keycloak du profil `keycloak` — lu par `.env` et `.env.example`.
    // Le realm d'import qui porte le même secret est écrit par la contribution
    // de `@nodefony/security` (`devClientSecret`, même règle, gardée par un
    // test de ce paquet). Secret PUBLIC par nature : décor de développement.
    keycloak: {
      clientSecret: `${String(answers.name)}-dev-keycloak-secret`,
      // Secret du client MACHINE de la démo — le realm d'import porte le même
      // (`devMachineSecret` de la contribution de `@nodefony/security`).
      machineSecret: `${String(answers.name)}-machine-dev-secret`,
    },
    // La démo (#747) : le `.env` y ajoute le secret machine, que lit la config
    // du module `modules/demo`.
    demo: answers.demo === true,
  };
  // autoEscape false : on génère du CODE, pas du HTML — l'échappement des
  // entités corromprait chaque fichier. useWith false = accès via `it.` strict.
  const eta = new Eta(ETA_OPTIONS);
  const templates = path.join(packageRoot, "templates", request.type);
  const written: string[] = [];
  renderLayer(eta, path.join(templates, "base"), dest, data, written, writer);
  // Le greffon Prettier du moteur : même geste, même fonction que `create front`.
  if (front !== null && front.prettierPlugin !== null) {
    wirePrettierPlugin(
      path.join(dest, ".prettierrc.json"),
      front.prettierPlugin,
      writer,
    );
  }
  // Le LICENSE n'est PAS dans le layer `base` : un dossier par identifiant
  // SPDX, dont un seul est rendu. Écrire le texte permissif par-dessus un
  // « tous droits réservés » aurait marché tant que les deux fichiers portent
  // le même nom — et laissé passer, le jour où l'un est renommé, un projet
  // publié sous une licence qu'il ne porte pas.
  renderLayer(
    eta,
    path.join(templates, "licenses", license),
    dest,
    data,
    written,
    writer,
  );
  // Logo et favicon dans `public/` — le répertoire que le framework sert à la
  // racine, que l'image embarque et que le frontal nginx sert seul. COPIÉS
  // depuis le paquet (source unique, `brandAssets.ts`), jamais rendus par un
  // gabarit : un layer ne transporte que du texte, et un logo en data-URI dans
  // le code de l'application en faisait une copie de plus, gardée par rien.
  // Les DEUX presets : sans front, un navigateur demande quand même
  // `/favicon.ico` à la page d'accueil JSON. Avec un front, pas de logo dans
  // `public/` : la vitrine l'IMPORTE du paquet (`brand.ts`, servi par Vite en
  // développement, à empreinte en production) — une copie que rien ne lit
  // laisserait croire qu'on change la marque en remplaçant ce fichier.
  written.push(
    ...writeBrandAssets(
      writer,
      packageRoot,
      dest,
      front ? ["favicon"] : ["logo", "favicon"],
    ),
  );
  // Accueil `GET /` : une app sans frontend répondait 404 à sa propre racine.
  // Rendu SEULEMENT sans front — avec un front, `AppController` tient `/`.
  if (!front) {
    renderLayer(eta, path.join(templates, "home"), dest, data, written, writer);
    // La MÊME feuille et les MÊMES textes que l'accueil des fronts — rendus
    // depuis leurs gabarits partagés, jamais recopiés : la feuille servie à la
    // racine par le framework, les textes à côté de la page serveur.
    const shared = path.join(
      templates,
      "frontend",
      "shared",
      "frontend",
      "src",
    );
    for (const [file, rel] of [
      ["showcase.css.tpl", path.join("public", "showcase.css")],
      ["homeContent.ts.tpl", path.join("nodefony", "home", "homeContent.ts")],
    ] as const) {
      renderTemplateFile(
        eta,
        path.join(shared, file),
        dest,
        rel,
        data,
        written,
        writer,
      );
    }
  }
  // AUCUN contrôleur d'exemple (#746) : l'application générée est GÉNÉRIQUE.
  // Ce qu'elle contient, son utilisateur le garde ; ce qui MONTRE le framework
  // (vitrine `/api/hello`, temps réel `/api/live`, API entre programmes) vit
  // dans la démo (`templates/demo/`, #747). Le premier contrôleur qu'on lit
  // est donc celui qui tient `/` — `HomeController` ou `AppController` —, et
  // `npx nodefony create controller` génère les suivants.
  if (preset !== "complete") {
    // « Minimal » ne retirait pas que des briques : il retirait les EXEMPLES.
    // Restait un controller, et rien d'autre — donc aucun patron à imiter pour
    // le reste. C'est le seul canal de découverte qui ne dépend de personne : un
    // document est lu PEUT-ÊTRE, une commande est lancée PEUT-ÊTRE, mais un
    // fichier voisin est ouvert FORCÉMENT par qui vient écrire du code à côté.
    //
    // Rendu par le gabarit de `create service`, jamais par une copie propre à
    // l'app : l'exemple qu'on lit est celui que la commande régénérera, et le
    // corriger le corrige aux deux endroits. `complete` n'en reçoit pas : son
    // entité `User` et son annuaire montrent déjà le patron d'un service.
    //
    // Pas d'ENTITÉ ici, et c'est délibéré : `create entity` refuse AVANT
    // d'écrire quand l'ORM manque (`runEntityScaffold`, garde ORM), parce
    // qu'une entité sans ORM « produirait du code mort qui ne compile même
    // pas ». Poser en Minimal ce que la commande refuse d'y générer
    // apprendrait le mauvais patron, et donnerait un exemple que le premier
    // `npm run build` de l'utilisateur casserait.
    renderLayer(
      eta,
      path.join(packageRoot, "templates", "service"),
      dest,
      {
        pascal: EXAMPLE_SERVICE,
        camel:
          EXAMPLE_SERVICE.charAt(0).toLowerCase() + EXAMPLE_SERVICE.slice(1),
        injects: [],
        testArgs: [],
        testImports: [],
        description: `Service ${EXAMPLE_SERVICE} de ${String(answers.name)}`,
      },
      written,
      writer,
      { __PASCAL__: EXAMPLE_SERVICE },
    );
  }
  if (preset === "complete") {
    renderLayer(
      eta,
      path.join(templates, "complete"),
      dest,
      data,
      written,
      writer,
    );
  }
  if (front) {
    // Coquille HTML commune à TOUS les scaffolds à front (`create app` ET
    // `create front`) — une seule source, zéro dérive entre les commandes.
    renderLayer(
      eta,
      path.join(packageRoot, "templates", "shared", "front-shell"),
      dest,
      data,
      written,
      writer,
    );
    // `shared/` = ce qui est commun aux 3 frameworks (controller HTML+CSP) ;
    // le layer du framework n'apporte que son App.
    renderLayer(
      eta,
      path.join(templates, "frontend", "shared"),
      dest,
      data,
      written,
      writer,
    );
    // Point de montage du framework — brique PARTAGÉE avec `create front`
    // (`shared/front-entry/`) : ces trois fichiers ne dépendent que du
    // framework, jamais de ce qui les entoure. Les tenir en deux exemplaires
    // faisait qu'une correction n'atteignait qu'une commande sur deux.
    renderLayer(
      eta,
      path.join(packageRoot, "templates", "shared", "front-entry", frontend),
      dest,
      data,
      written,
      writer,
    );
    // Déclaration de l'entry auprès du FrontendService — UN fichier documenté,
    // le même pour une app et pour un module. L'app l'inlinait dans son
    // `index.ts` : deux rédactions du même geste, dont une seule portait son
    // TSDoc.
    renderLayer(
      eta,
      path.join(packageRoot, "templates", "shared", "front-registrar"),
      dest,
      data,
      written,
      writer,
      { __PASCAL__: toPascalCase(String(answers.name)) },
    );
    renderLayer(
      eta,
      path.join(templates, "frontend", frontend),
      dest,
      data,
      written,
      writer,
    );
    // Briques par-framework partagées avec `create front` (source unique).
    if (frontend === "angular") {
      renderLayer(
        eta,
        path.join(packageRoot, "templates", "shared", "ng-app-tsconfig"),
        dest,
        data,
        written,
        writer,
      );
    }
    if (frontend === "vue") {
      renderLayer(
        eta,
        path.join(packageRoot, "templates", "shared", "vue-shim"),
        dest,
        data,
        written,
        writer,
      );
    }
    if (frontend === "svelte") {
      renderLayer(
        eta,
        path.join(packageRoot, "templates", "shared", "svelte-shim"),
        dest,
        data,
        written,
        writer,
      );
    }
  }
  // AGENTS.md + pointeur CLAUDE.md : l'app naît PARLANTE pour un agent —
  // c'était le trou n°1 du scaffold (mutité totale). Régénéré ensuite par
  // `create module` (l'inventaire des modules y vit).
  //
  // Rendu EN DERNIER, après tous les layers, et c'est ce qui permet à
  // `hasMigrateRecipe` de se CONSTATER plutôt que de se recalculer : le
  // `writer` voit les écritures en attente (`exists`), donc la question « la
  // recette de migration est-elle là ? » a la même réponse ici et dans
  // `create module`, sur un projet déjà écrit. Deux calculs de la même
  // condition auraient divergé au premier réglage.
  // Les agents CHOISIS, et rien qu'eux : poser le fichier d'un outil que
  // l'utilisateur n'a pas demandé encombre SON dépôt (« j'ai demandé un agent
  // claude, je me retrouve avec un GEMINI.md »). Ceux qu'on câble plus tard
  // reçoivent leur pointeur à ce moment-là (`nodefony ai:mcp --agent <clé>`).
  const chosenAgents = Array.isArray(answers.agents) ? answers.agents : [];
  renderProjectAgents(
    eta,
    packageRoot,
    dest,
    {
      appName: String(answers.name),
      nodefonyVersion: version,
      hasSecurity: preset === "complete",
      hasOrm: preset === "complete",
      hasMigrations: preset === "complete" && answers.database !== "mongodb",
      hasRealtime: preset === "complete",
      hasStudio: preset === "complete",
      front: front !== null,
      clientEngine: frontend === "none" ? null : frontend,
      hasMigrateRecipe: writer.exists(
        path.join(dest, "deploy", "migrate-job.yaml"),
      ),
      modules: [],
      agents: chosenAgents,
    },
    written,
    writer,
  );
  // La démo (#747) : un module PRIVÉ posé par le moteur de `create module`,
  // jamais par une copie à lui — workspace, manifeste, bloc d'`AGENTS.md`
  // suivent ainsi la même règle qu'un module écrit par l'utilisateur, et la
  // retirer est le geste inverse (un dossier, une ligne du manifeste). Après
  // `renderProjectAgents` : le module régénère le bloc qui l'inventorie.
  //
  // `policy: "dev"` : la démo ne part pas en production (décision de l'auteur,
  // #747) — elle montre le framework, elle ne sert pas l'application. Le noyau
  // la retire alors au démarrage en production, comme à la racine du dépôt.
  // Appel DIRECT du répartiteur (même transaction) : la politique est une
  // décision du moteur, qu'aucune option publique ne porte.
  // La démo exige `complete` : sous `minimal`, la question n'est pas posée
  // (`askWhen`) et sa réponse retombe sur le DÉFAUT — qui vaut `true`.
  let demoDir: string | null = null;
  if (answers.demo === true && preset === "complete") {
    const sub = dispatchScaffold(
      {
        type: "module",
        answers: {
          name: DEMO_MODULE,
          description: demoDescription(String(answers.name)),
          controller: "none",
          service: false,
          command: false,
          frontend: "none",
        },
        dir: dest,
        force: request.force,
      },
      version,
      writer,
      { manifestPolicy: "dev", packageManager },
    );
    // Le CONTENU de la démo, par la couche que partage le dépôt du framework
    // ({@link renderDemoModule}) : une seule source pour les deux.
    demoDir = sub.dest;
    const demoFiles = renderDemoLayer(
      eta,
      packageRoot,
      sub.dest,
      String(answers.name),
      version,
      writer,
    );
    hoistModuleFrontDeps(dest, sub.dest, writer);
    // Les chemins du module sont relatifs à SON dossier ; ceux de l'app, à la
    // racine. Sans préfixe, `package.json` du module se confondrait avec celui
    // de l'application dans la liste rendue.
    const moduleDir = path.relative(dest, sub.dest);
    for (const file of [...sub.files, ...demoFiles]) {
      const rel = path.join(moduleDir, file);
      if (!written.includes(rel)) {
        written.push(rel);
      }
    }
    // La porte de l'application renvoie à l'index des démos : le module l'a
    // régénérée AVANT que la couche ne pose `demos.ts`, on la rejoue.
    const agents: string[] = [];
    refreshProjectAgents(eta, packageRoot, dest, version, agents, writer);
    for (const file of agents) {
      if (!written.includes(file)) written.push(file);
    }
  }
  let linked: string[] = [];
  if (answers.link === true) {
    if (!workspaces) {
      throw new Error(
        "link exige un CHECKOUT de nodefony-core (paquet installé détecté) — " +
          "sans checkout, attends la release npm puis installe sans --link",
      );
    }
    linked = linkLocalDeps(dest, workspaces, writer, packageManager);
    // pnpm installe d'office un pair absent — DEPUIS LE REGISTRE, même quand la
    // racine porte le paquet lié : la démo tournait sur la version publiée et
    // la racine sur le checkout, deux `Container` distincts, et le Kernel
    // rejetait la démo. Ses pairs du framework sont donc liés eux aussi.
    if (demoDir !== null && packageManager === "pnpm") {
      linkLocalPeers(demoDir, workspaces, writer, packageManager);
    }
  }
  return {
    dest,
    files: written.sort(),
    linked,
    devAdminPassword: data.devAdminPassword,
  };
}

/**
 * Déclare `modules/*` en workspaces de l'app et branche les scripts sur eux,
 * sous la forme que le gestionnaire du projet exécute (cf
 * `packageManagerWorkspaceRun`).
 *
 * POURQUOI c'est indispensable : le Kernel charge un module par son NOM
 * (`import("@app/blog")`, cf `Kernel.loadModule`) — pas par un chemin. Sans le
 * symlink que npm pose pour un workspace, le boot échoue sur « Cannot find
 * package ». Les scripts sont chaînés dans la foulée, sinon le module ne serait
 * ni construit (le bundler de l'app ne regarde que `index.ts` + `nodefony/**`),
 * ni typé, ni testé : du code mort au premier jour.
 *
 * Idempotent — relancé pour le 2ᵉ module, il ne touche plus à rien.
 *
 * @param projectRoot - racine de l'app
 * @param writer - transaction du scaffold
 * @param packageManager - gestionnaire du projet
 * @returns true si le `package.json` de l'app a été modifié.
 */
export function ensureWorkspaces(
  projectRoot: string,
  writer: ScaffoldWriter,
  packageManager: PackageManagerName = "npm",
): boolean {
  const manifest = readPackageManifest(
    path.join(projectRoot, "package.json"),
    writer,
  );
  let changed = false;
  const declared = manifest.data["workspaces"];
  // Seule la forme TABLEAU est complétée : la forme objet (`{ packages }`, Yarn)
  // se réécrirait en perdant ses autres clés.
  if (declared !== undefined && !Array.isArray(declared)) {
    throw new Error(
      `${manifest.file} : « workspaces » n'est pas un tableau — ajoute "modules/*" à la main`,
    );
  }
  const workspaces: unknown[] = declared ?? [];
  if (!workspaces.includes("modules/*")) {
    manifest.data["workspaces"] = [...workspaces, "modules/*"];
    changed = true;
  }
  const scripts = ensureObjectField(manifest, "scripts");
  // Chaînage des scripts de l'app vers ses workspaces. `--if-present` : un module
  // sans script `test` ne casse pas la commande de l'app.
  const CHAIN: Record<string, "before" | "after"> = {
    build: "before", // les modules d'abord : l'app peut dépendre de leur dist
    typecheck: "after",
    test: "after",
    clean: "after", // sans lui, le clean de l'app laisse le dist de chaque module
  };
  for (const [name, when] of Object.entries(CHAIN)) {
    const script = scripts[name];
    if (typeof script !== "string" || !script || hasWorkspaceRun(script)) {
      continue;
    }
    const delegated = packageManagerWorkspaceRun(packageManager, name);
    scripts[name] =
      when === "before"
        ? `${delegated} && ${script}`
        : `${script} && ${delegated}`;
    changed = true;
  }
  if (changed) {
    writePackageManifest(manifest, writer);
  }
  return changed;
}

/**
 * Déclare un module local dans les dépendances de l'app (`workspace:*`).
 *
 * Réservé aux gestionnaires qui l'exigent (cf `needsWorkspaceProtocol`).
 * Idempotent : une déclaration existante, quelle que soit sa forme, est laissée
 * à l'utilisateur.
 *
 * @param projectRoot - racine de l'app
 * @param pkgName - nom du paquet du module (`@app/blog`)
 * @param writer - transaction du scaffold
 * @returns true si le `package.json` de l'app a été modifié.
 */
export function declareWorkspaceDependency(
  projectRoot: string,
  pkgName: string,
  writer: ScaffoldWriter,
): boolean {
  const manifest = readPackageManifest(
    path.join(projectRoot, "package.json"),
    writer,
  );
  if (
    dependencyNames(manifest, ["dependencies", "devDependencies"]).has(pkgName)
  ) {
    return false;
  }
  ensureObjectField(manifest, "dependencies")[pkgName] = "workspace:*";
  writePackageManifest(manifest, writer);
  return true;
}

/** Réglages de l'entrée que {@link wireModuleManifest} ajoute au manifeste. */
export interface IWireModuleOptions {
  /**
   * Dossier où le module a été créé, relatif à la racine (en `/`) — seulement
   * pour NOMMER le bon endroit dans le commentaire inséré. Défaut `modules`.
   */
  moduleDir?: string;
  /** Type d'entrée de la config du module, câblé au registre `use()`. */
  configInputType?: string;
  /**
   * Commentaire posé au-dessus de l'entrée ; absent, celui d'un module local
   * (un module du framework ajouté après coup a le sien).
   */
  comment?: string;
  /**
   * Politique de chargement : `"dev"` retire le module en production (gating
   * du noyau). C'est le cas de la démo, qui n'a rien à faire en ligne.
   */
  policy?: "dev";
}

/**
 * Ajoute le module au manifeste `modules` de `nodefony.config.ts` — c'est CE
 * tableau qui décide de ce qui se charge, et dans quel ordre. Un module local
 * vient à la fin : le socle (http, framework, security…) doit être debout avant.
 *
 * Édition textuelle GARDÉE (même doctrine que `wireDecoratorList`) : on n'écrit
 * que si l'ancre est trouvée sans ambiguïté, sinon on rend une note actionnable —
 * jamais un `nodefony.config.ts` corrompu, qui empêcherait l'app de booter.
 *
 * @param options - dossier, type de config, commentaire et politique de
 *   chargement de l'entrée ({@link IWireModuleOptions}).
 * @returns note à afficher si un geste manuel reste nécessaire, sinon `null`.
 */
export function wireModuleManifest(
  configPath: string,
  pkgName: string,
  writer: ScaffoldWriter,
  options: IWireModuleOptions = {},
): string | null {
  const { moduleDir = "modules", configInputType, comment, policy } = options;
  // La politique voyage dans l'entrée, sous ses DEUX formes : un module de
  // développement écrit sans elle serait chargé en production sans un mot.
  const useOptions = policy === undefined ? "" : `, { policy: "${policy}" }`;
  const manual = `ajoute à la main dans le manifeste modules de nodefony.config.ts :\n  use("${pkgName}", {}${useOptions}),`;
  if (!writer.exists(configPath)) {
    return manual;
  }
  const source = writer.read(configPath);
  if (source.includes(`"${pkgName}"`)) {
    return null; // déjà câblé (rejeu de la commande) — rien à faire.
  }
  const anchor = /modules\s*:\s*\[/u.exec(source);
  if (anchor?.index === undefined) {
    return manual;
  }
  // Crochet fermant APPARIÉ du tableau (les configs colocalisées imbriquent des
  // tableaux : `trustedHosts: ["localhost"]`) — un simple `indexOf("]")` couperait
  // au premier sous-tableau.
  let depth = 0;
  let close = -1;
  for (let i = anchor.index + anchor[0].length - 1; i < source.length; i++) {
    const char = source[i];
    if (char === "[") {
      depth++;
    } else if (char === "]") {
      depth--;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close === -1) {
    return manual;
  }
  // `use()` importé → forme typée (auto-complétion de la config du module) ;
  // sinon string nue, qui reste une entrée valide du manifeste.
  const hasUse = /import\s*\{[^}]*\buse\b[^}]*\}\s*from\s*"nodefony"/u.test(
    source,
  );
  const entry = hasUse
    ? `use("${pkgName}", {}${useOptions}),`
    : policy === undefined
      ? `"${pkgName}",`
      : `{ name: "${pkgName}", policy: "${policy}" },`;
  // Le dossier est DIT, jamais supposé : `modules/` pour une app, un dossier de
  // paquets scopés pour un monorepo — un commentaire qui nomme le mauvais
  // endroit envoie chercher le code là où il n'est pas.
  const entryComment =
    comment ??
    `// Module local du projet (${moduleDir}/) — créé par \`nodefony create module\`.`;
  // `trimEnd` sur la partie gauche puis indentation REPOSÉE : le crochet fermant
  // est précédé de la sienne, qui laisserait sinon une ligne blanche pleine
  // d'espaces et un `]` en colonne 0. Un manifeste reste un fichier qu'on RELIT.
  const wired = `${source.slice(0, close).trimEnd()}\n\n    ${entryComment}\n    ${entry}\n  ${source.slice(close)}`;
  writer.write(
    configPath,
    wireModuleConfigType(wired, pkgName, configInputType),
  );
  return null;
}

/**
 * Fait entrer le type de config du module dans le programme TypeScript de
 * l'application, par un ré-export en tête de `nodefony.config.ts`.
 *
 * ## Pourquoi ce ré-export existe
 *
 * Le module publie une augmentation `declare module "nodefony"` qui enregistre
 * sa config dans `NodefonyModuleConfig`. Cette augmentation n'agit QUE si le
 * fichier qui la porte entre dans le programme — et l'`index.ts` d'un module
 * local n'y entre pas : le `tsconfig.json` de l'app ne balaye pas `modules/`.
 * Sans elle, `use("@app/blog", { … })` retombe sur `Record<string, unknown>` :
 * une clé mal orthographiée COMPILE, et seul le démarrage la refuse.
 *
 * Un ré-export plutôt qu'un `import type` : il compte comme une utilisation du
 * type, donc il traverse `noUnusedLocals` (TS6133) si l'app l'active.
 *
 * @param source - contenu de `nodefony.config.ts`, module déjà câblé.
 * @param pkgName - nom npm du module (`@app/blog`).
 * @param configInputType - nom du type d'entrée exporté (`IBlogConfigInput`) ;
 *   absent, on ne touche à rien (le module ne publie pas de type).
 * @returns la source, ré-export inséré s'il a pu l'être sans ambiguïté.
 */
function wireModuleConfigType(
  source: string,
  pkgName: string,
  configInputType?: string,
): string {
  if (!configInputType || source.includes(`from "${pkgName}"`)) {
    return source;
  }
  const line = `export type { ${configInputType} } from "${pkgName}";`;
  // Ancre : le dernier ré-export de type du bloc de registre posé par le
  // gabarit d'application. À défaut, la dernière ligne d'import de tête — on
  // n'insère jamais « quelque part », un manifeste reste un fichier qu'on relit.
  const exportAnchors = [
    ...source.matchAll(/^export type \{[^}]*\} from "[^"]+";$/gmu),
  ];
  const anchor =
    exportAnchors.at(-1) ?? [...source.matchAll(/^import .*;$/gmu)].at(-1);
  if (anchor?.index === undefined) {
    return source;
  }
  const end = anchor.index + anchor[0].length;
  return `${source.slice(0, end)}\n${line}${source.slice(end)}`;
}

/**
 * Déclare un rôle applicatif sous `ROLE_ADMIN` dans la hiérarchie de l'app.
 *
 * ## Pourquoi la hiérarchie, et pas une liste de rôles sur l'action
 *
 * Deux gestes rendent la même réponse sur la route qu'on vient d'écrire — une
 * hiérarchie, ou `@IsGranted(["ROLE_X", "ROLE_ADMIN"])`. Un seul GÉNÉRALISE :
 * la hiérarchie vaut pour toute route future gardée par ce rôle, la liste
 * s'arrête à cette action-là et devra être recopiée à chaque fois. Le troisième
 * geste — attribuer le rôle à l'administrateur au semis — est pire encore : il
 * ne se voit dans aucun diff de route et se perd au premier compte recréé.
 *
 * ## Ce que cette fonction n'invente pas
 *
 * Elle n'ajoute JAMAIS une clé `roleHierarchy` absente, ni un `ROLE_ADMIN`
 * absent : composer un bloc de configuration à l'aveugle dans un fichier que
 * l'utilisateur a pu réorganiser produirait un manifeste qui ne boote plus.
 * Quand l'ancre manque, elle rend la note à taper — même doctrine que
 * {@link wireModuleManifest} et `wireDecoratorList`.
 *
 * @param configPath - `nodefony.config.ts` de l'application.
 * @param role - le rôle à déclarer (déjà validé par le schéma de la question).
 * @param writer - écrivain du scaffold (respecte `--dry-run`).
 * @returns note à afficher si un geste manuel reste nécessaire, sinon `null`.
 */
export function wireRoleHierarchy(
  configPath: string,
  role: string,
  writer: ScaffoldWriter,
): string | null {
  const manual =
    `ajoute à la main dans roleHierarchy de nodefony.config.ts :\n` +
    `  ROLE_ADMIN: ["ROLE_USER", "${role}"],\n` +
    `  (sans quoi un administrateur devra porter « ${role} » pour accéder à ce controller)`;
  if (!writer.exists(configPath)) {
    return manual;
  }
  const source = writer.read(configPath);
  // Déjà déclaré, où que ce soit dans la hiérarchie : rejouer la commande ne
  // doit rien ajouter — et un rôle couvert par une AUTRE branche que
  // `ROLE_ADMIN` est un choix de l'utilisateur, qu'on ne corrige pas.
  const block = findObjectLiteral(source, /roleHierarchy\s*:\s*\{/u);
  if (block === null) {
    return manual;
  }
  const { start, close } = block;
  const body = source.slice(start, close);
  if (body.includes(`"${role}"`)) {
    return null;
  }
  // La ligne `ROLE_ADMIN: [...]`, DANS ce bloc seulement — le fichier peut
  // porter ce nom ailleurs (le semis de comptes le cite en commentaire).
  const admin = /(ROLE_ADMIN\s*:\s*\[)([^\]]*)(\])/u.exec(body);
  if (admin?.index === undefined) {
    return manual;
  }
  // 🔴 La virgule FINALE se retire avant d'en écrire une autre. Le gabarit
  // n'en pose pas, mais prettier en ajoute une dès que la liste passe sur
  // plusieurs lignes — et une application qui déclare cinq rôles y arrive vite.
  // Sans ce trim, on écrirait `[…"ROLE_USER",, "ROLE_X"]` : un manifeste qui ne
  // compile plus, produit par la commande censée le câbler.
  const inner = (admin[2] ?? "").replace(/,\s*$/u, "");
  const separator = inner.trim().length > 0 ? ", " : "";
  const replacement = `${admin[1]}${inner}${separator}"${role}"${admin[3]}`;
  const patchedBody =
    body.slice(0, admin.index) +
    replacement +
    body.slice(admin.index + admin[0].length);
  writer.write(
    configPath,
    source.slice(0, start) + patchedBody + source.slice(close),
  );
  return null;
}

/**
 * Le littéral objet ouvert par `pattern` (qui finit sur son `{`) : début du
 * motif et position de l'accolade fermante APPARIÉE — un `indexOf("}")`
 * couperait à la première sous-structure.
 *
 * @param source - le fichier lu.
 * @param pattern - motif qui se termine par l'accolade ouvrante du bloc.
 * @returns les bornes, ou `null` si le motif ou sa fermeture manque.
 */
function findObjectLiteral(
  source: string,
  pattern: RegExp,
): { start: number; open: number; close: number } | null {
  const match = pattern.exec(source);
  if (match?.index === undefined) {
    return null;
  }
  const open = match.index + match[0].length - 1;
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const char = source[i];
    if (char === "{") {
      depth++;
    } else if (char === "}") {
      depth--;
      if (depth === 0) {
        return { start: match.index, open, close: i };
      }
    }
  }
  return null;
}

/**
 * Réserve un scope d'application à un rôle dans `grantableScopes` de la
 * configuration de sécurité.
 *
 * ## Pourquoi l'écrire, et pas seulement le conseiller
 *
 * Un outil MCP réservé par `scopes: ["<nom>:write"]` se lit « réservé à
 * certains ». Sans déclaration, l'émetteur accorde pourtant ce scope à tout
 * compte qui le demande : le générateur fabriquerait une fausse sécurité, et
 * un commentaire lu après coup ne protège personne (#604).
 *
 * ## Ce que cette fonction n'invente pas
 *
 * Même doctrine que {@link wireRoleHierarchy} : elle n'ajoute JAMAIS une clé
 * `grantableScopes` absente — le gabarit `complete` la pose vide. Ancre
 * manquante (application antérieure, fichier réorganisé) → la note à taper.
 * Un scope déjà déclaré n'est pas touché : ses rôles sont un choix de
 * l'utilisateur.
 *
 * @param configPath - fichier du manifeste qui porte `grantableScopes`.
 * @param scope - le scope à réserver (`vitrine:write`).
 * @param role - le rôle qui l'obtient.
 * @param writer - écrivain du scaffold (respecte `--dry-run`).
 * @returns note à afficher si un geste manuel reste nécessaire, sinon `null`.
 */
export function wireGrantableScope(
  configPath: string,
  scope: string,
  role: string,
  writer: ScaffoldWriter,
): string | null {
  const entry = `"${scope}": ["${role}"]`;
  const manual =
    `ajoute à la main dans grantableScopes de nodefony/config/security.ts :\n` +
    `  ${entry},\n` +
    `  (sans quoi tout compte connecté obtient « ${scope} » en le demandant)`;
  if (!writer.exists(configPath)) {
    return manual;
  }
  const source = writer.read(configPath);
  const block = findObjectLiteral(source, /grantableScopes\s*:\s*\{/u);
  if (block === null) {
    return manual;
  }
  const { open, close } = block;
  const inner = source.slice(open + 1, close);
  if (inner.includes(`"${scope}"`)) {
    return null;
  }
  let patched: string;
  if (inner.trim().length === 0) {
    patched = `{ ${entry} }`;
  } else if (inner.includes("\n")) {
    // Bloc sur plusieurs lignes : une entrée de plus, à l'indentation de la
    // dernière. La virgule finale se pose seulement si elle manque.
    const lineStart = source.lastIndexOf("\n", close) + 1;
    const closingIndent =
      /^\s*/u.exec(source.slice(lineStart, close))?.[0] ?? "";
    const body = inner.replace(/\s*$/u, "");
    const comma = body.endsWith(",") ? "" : ",";
    patched = `{${body}${comma}\n${closingIndent}  ${entry},\n${closingIndent}}`;
  } else {
    patched = `{ ${inner.trim().replace(/,\s*$/u, "")}, ${entry} }`;
  }
  writer.write(
    configPath,
    source.slice(0, open) + patched + source.slice(close + 1),
  );
  return null;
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
function readAppDependencyNames(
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
function isPackagesRepository(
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
function refreshProjectAgents(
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
 * Ce qu'un scaffold de module lit du manifeste à la racine du dépôt ou de l'app.
 *
 * Les métadonnées héritées par un paquet publiable restent `unknown` : elles sont
 * RECOPIÉES telles quelles, jamais interprétées — une licence écrite en objet
 * (forme historique de npm) passe comme la racine la porte.
 */
interface IRepositoryManifest extends IRootManifest {
  version?: string;
  license?: unknown;
  author?: unknown;
  engines?: unknown;
  repository?: unknown;
  homepage?: unknown;
  bugs?: unknown;
}

/** Champs du manifeste racine recopiés dans un paquet publiable. */
const INHERITED_FIELDS = [
  "license",
  "author",
  "engines",
  "repository",
  "homepage",
  "bugs",
] as const;

/**
 * Le manifeste de la racine, lu pour le scaffold d'un module.
 *
 * @param file - chemin du `package.json` racine.
 * @param writer - transaction du scaffold.
 * @returns nom, workspaces et version bien formés, métadonnées à recopier.
 * @throws si le manifeste est illisible ou si sa racine n'est pas un objet.
 */
function readRepositoryManifest(
  file: string,
  writer: ScaffoldWriter,
): IRepositoryManifest {
  const parsed = readPackageManifest(file, writer);
  const manifest: IRepositoryManifest = toRootManifest(parsed);
  const version = manifestString(parsed, "version");
  if (version !== undefined) manifest.version = version;
  for (const key of INHERITED_FIELDS) {
    if (parsed.data[key] !== undefined) manifest[key] = parsed.data[key];
  }
  return manifest;
}

/**
 * Version de départ d'un paquet né dans un monorepo : celle de ses FRÈRES.
 *
 * Les paquets publiés d'un dépôt avancent verrouillés à la même version ; la
 * racine, elle, porte souvent celle de l'application de développement (le
 * dépôt du framework : `10.0.0` à la racine, `10.0.0-beta.3` pour chaque
 * paquet). Un paquet né à la version de la racine sort du verrou et casse la
 * publication de l'ensemble. La version la plus portée par les frères gagne ;
 * la racine ne sert qu'à défaut de frère.
 *
 * @param packagesDir - dossier des paquets (absolu).
 * @param name - nom du dossier du paquet en création, exclu du compte.
 * @param rootVersion - version de la racine, repli.
 * @param writer - accès disque du scaffold.
 * @returns la version à poser dans le `package.json` du nouveau paquet.
 */
function siblingPackageVersion(
  packagesDir: string,
  name: string,
  rootVersion: string | undefined,
  writer: ScaffoldWriter,
): string {
  const counts = new Map<string, number>();
  if (writer.exists(packagesDir)) {
    for (const entry of writer.listDir(packagesDir)) {
      if (!entry.isDirectory || entry.name === name) continue;
      const manifest = path.join(packagesDir, entry.name, "package.json");
      if (!writer.exists(manifest)) continue;
      const version = manifestString(
        readPackageManifest(manifest, writer),
        "version",
      );
      if (version !== undefined && version.length > 0) {
        counts.set(version, (counts.get(version) ?? 0) + 1);
      }
    }
  }
  let best: string | undefined;
  for (const [version, count] of counts) {
    if (best === undefined || count > (counts.get(best) ?? 0)) best = version;
  }
  return best ?? rootVersion ?? "0.1.0";
}

/**
 * Fait hériter un paquet publiable des métadonnées de la racine du dépôt.
 *
 * Un paquet publié sans licence, sans dépôt ni moteurs part sur npm avec une
 * page qui ne dit ni ce qu'on a le droit d'en faire, ni d'où il vient, ni sur
 * quel Node il tourne. Ces champs appartiennent au DÉPÔT : ils se reprennent
 * de la racine, jamais ne s'inventent — un champ absent de la racine reste
 * absent. Le dépôt reçoit le `directory` du paquet (npm le lit pour pointer
 * le bon dossier), et la licence est copiée si la racine en porte le texte.
 *
 * @param projectRoot - racine du dépôt.
 * @param dest - dossier du paquet rendu.
 * @param directory - chemin du paquet relatif à la racine, en `/` (il voyage).
 * @param root - manifeste de la racine.
 * @param writer - accès disque du scaffold.
 * @param written - liste des fichiers écrits, complétée.
 */
function inheritRepositoryMetadata(
  projectRoot: string,
  dest: string,
  directory: string,
  root: IRepositoryManifest,
  writer: ScaffoldWriter,
  written: string[],
): void {
  const rendered = readPackageManifest(path.join(dest, "package.json"), writer);
  const manifest = rendered.data;
  if (root.license !== undefined) manifest["license"] = root.license;
  if (root.author !== undefined) manifest["author"] = root.author;
  if (root.engines !== undefined) manifest["engines"] = root.engines;
  if (typeof root.repository === "object" && root.repository !== null) {
    const repository: Record<string, unknown> = {
      ...root.repository,
      directory,
    };
    const url = repository["url"];
    if (typeof url === "string") repository["url"] = publishableGitUrl(url);
    manifest["repository"] = repository;
  }
  if (root.homepage !== undefined) manifest["homepage"] = root.homepage;
  if (root.bugs !== undefined) manifest["bugs"] = root.bugs;
  manifest["publishConfig"] = { access: "public" };
  writePackageManifest(rendered, writer);
  for (const name of LICENSE_FILE_NAMES) {
    const license = path.join(projectRoot, name);
    if (!writer.exists(license)) continue;
    const target = path.join(dest, name);
    writer.write(target, writer.read(license));
    written.push(target);
    break;
  }
}

/**
 * Noms sous lesquels npm emporte d'office un texte de licence posé à la racine
 * d'un paquet. La liste est celle du registre : un fichier nommé autrement ne
 * voyage que s'il figure dans `files`. La garde de publication porte la même
 * (`scripts/release/release-core.mjs#FICHIERS_LICENCE`) ; un test compare les deux.
 */
export const LICENSE_FILE_NAMES: readonly string[] = [
  "LICENSE",
  "LICENSE.txt",
  "LICENSE.md",
  "LICENCE",
  "LICENCE.txt",
  "LICENCE.md",
];

/**
 * Rend publiable l'URL de dépôt héritée de la racine : `git://` n'est plus servi
 * par GitHub depuis 2022, le lien « Repository » de npmjs.com n'atteindrait
 * rien, et la garde de publication le refuse. Toute autre URL passe telle quelle.
 *
 * @param url - URL du dépôt lue dans le manifeste racine.
 * @returns l'URL en `git+https://` si elle était en `git://`.
 */
export function publishableGitUrl(url: string): string {
  return url.startsWith("git://") ? `git+https://${url.slice(6)}` : url;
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

/** Ce qui décide du rendu d'un module — ce que les gabarits `module/` lisent. */
interface IModuleTemplateInput {
  /** Nom kebab du module (dossier, préfixe des routes). */
  name: string;
  /** Nom du paquet (`@<app>/<nom>`). */
  pkgName: string;
  appName: string;
  /** Description ; vide → « Module <nom> de <app> ». */
  description: string;
  nodefonyVersion: string;
  service: boolean;
  command: boolean;
  controller: TModuleControllerChoice;
  frontend: TFrontendChoice;
  /** Porte cliente du moteur front de l'application, ou `null`. */
  appClient: IFrontendClientPort | null;
  /**
   * Paquet PUBLIABLE (surface npm : `exports`, `types`, `files`, `.d.ts`
   * générés) ou module local privé.
   */
  publishable: boolean;
  /** Dossier qui accueille le module, relatif à la racine (en `/`, il VOYAGE). */
  moduleDir: string;
  /** Version de départ du module. */
  version: string;
  /**
   * Outillage du dépôt du FRAMEWORK, constaté à sa racine
   * ({@link detectRepositoryTooling}), ou `null` dans une application.
   */
  repo: IRepositoryTooling | null;
}

/**
 * Socle Vitest que le dépôt du framework impose à chaque configuration d'un
 * espace de travail : `transformCache` (gate `vitestPerfPreset`) et `tmpGuard`
 * (gate `vitest-tmp-guard`). Chemins relatifs à la racine, en `/` : ils
 * voyagent jusque dans l'`import` du gabarit.
 */
const REPOSITORY_VITEST_BASE = [
  "scripts/test/vitest/perf.ts",
  "scripts/test/vitest/tmp-guard.ts",
] as const;

/** Ce qu'un module né DANS le dépôt du framework doit savoir de lui. */
interface IRepositoryTooling {
  /** Chemin du module vers la racine du dépôt, en `/` (`../../..`). */
  root: string;
  /**
   * Le même, vu du dossier PARENT du module (`../..`) : un gabarit écrit
   * `"../<%= it.repo.fromParent %>/…"`, un spécificateur d'import visiblement
   * RELATIF — le gate anti-dépendance fantôme prendrait sinon l'expression eta
   * pour un nom de paquet.
   */
  fromParent: string;
}

/**
 * Le module naît-il dans le dépôt du FRAMEWORK, qui exige plus qu'une
 * application : rigueur de compilation complète, socle Vitest partagé, et des
 * `devDependencies` vers les paquets du framework pour que turbo les bâtisse
 * AVANT le module ?
 *
 * Le dépôt se reconnaît à ce que le gabarit va importer — le socle Vitest à sa
 * racine —, jamais à son nom : présent, l'importer est juste ; absent (une
 * application, un autre monorepo), l'import casserait. Une capacité se
 * CONSTATE.
 *
 * @param projectRoot - racine du projet.
 * @param dest - dossier du module à créer.
 * @param writer - lecteur de la transaction.
 * @returns l'outillage du dépôt, ou `null` hors du dépôt du framework.
 */
function detectRepositoryTooling(
  projectRoot: string,
  dest: string,
  writer: ScaffoldWriter,
): IRepositoryTooling | null {
  const present = REPOSITORY_VITEST_BASE.every((rel) =>
    writer.exists(path.join(projectRoot, ...rel.split("/"))),
  );
  if (!present) return null;
  const toRoot = (from: string): string =>
    path.relative(from, projectRoot).split(path.sep).join("/");
  return { root: toRoot(dest), fromParent: toRoot(path.dirname(dest)) };
}

/**
 * Données de rendu des gabarits `module/`, dérivées des choix du module.
 *
 * Une seule dérivation pour `create module` et pour la démo
 * ({@link renderDemoModule}) : deux copies du même objet divergeraient au
 * premier champ ajouté, et un gabarit lirait `undefined` sans un mot.
 */
function buildModuleTemplateData(input: IModuleTemplateInput) {
  const pascal = toPascalCase(input.name);
  return {
    name: input.name,
    pkgName: input.pkgName,
    appName: input.appName,
    pascal,
    camel: pascal.charAt(0).toLowerCase() + pascal.slice(1),
    upper: input.name.replaceAll("-", "_").toUpperCase(),
    description:
      input.description || `Module ${input.name} de ${input.appName}`,
    nodefonyVersion: input.nodefonyVersion,
    peerRange: frameworkPeerRange(input.nodefonyVersion),
    pkg: SCAFFOLD_VERSIONS,
    service: input.service,
    command: input.command,
    controller: input.controller,
    needsRealtime:
      input.controller === "realtime" || input.controller === "duplex",
    frontend: input.frontend,
    front: input.frontend !== "none" ? FRONTEND_PARAMS[input.frontend] : null,
    appClient: input.appClient,
    publishable: input.publishable,
    moduleDir: input.moduleDir,
    version: input.version,
    repo: input.repo,
  };
}

/**
 * Rend les fichiers PROPRES d'un module dans `dest` — squelette, service,
 * `AGENTS.md`, surface publiable — sans toucher à l'application qui l'accueille
 * (workspace, manifeste, inventaire des agents : c'est l'affaire de
 * `create module`).
 */
function renderModuleSkeleton(
  eta: Eta,
  packageRoot: string,
  dest: string,
  data: ReturnType<typeof buildModuleTemplateData>,
  written: string[],
  writer: ScaffoldWriter,
): void {
  const templates = path.join(packageRoot, "templates", "module");
  const tokens = { __PASCAL__: data.pascal, __KEBAB__: data.name };
  renderLayer(
    eta,
    path.join(templates, "base"),
    dest,
    data,
    written,
    writer,
    tokens,
  );
  if (data.service) {
    renderLayer(
      eta,
      path.join(templates, "service"),
      dest,
      data,
      written,
      writer,
      tokens,
    );
  }
  // AGENTS.md du module — TOUJOURS rendu : la précédence « le plus proche
  // gagne » du standard fait qu'un agent travaillant dans le module lit son
  // contexte, pas l'index global de l'app.
  renderLayer(
    eta,
    path.join(templates, "ai"),
    dest,
    data,
    written,
    writer,
    tokens,
  );
  // Layout `packages` : la surface que le layout d'app n'a pas (déclarations
  // `.d.ts` émises, tsconfig des tests) et les deux fiches que la convention du
  // dépôt attend.
  if (data.publishable) {
    renderLayer(
      eta,
      path.join(templates, "packages"),
      dest,
      data,
      written,
      writer,
      tokens,
    );
  }
}

/** Moteur du front de la démo : React seul (#747, décision de l'auteur). */
const DEMO_FRONTEND = "react" satisfies Exclude<TFrontendChoice, "none">;

/** Dépendances de développement propres au front de la démo, versions lues dans `SCAFFOLD_VERSIONS`. */
export const DEMO_FRONT_DEV_DEPS = [
  "three",
  "@types/three",
  "highlight.js",
  "katex",
] as const;

/**
 * Le runtime gRPC de la carte gRPC de la démo, versions lues dans
 * `SCAFFOLD_VERSIONS`. Des dépendances de DÉVELOPPEMENT du module, comme
 * Three.js : la démo est `policy: "dev"`, jamais chargée en production, et
 * `npm ci --omit=dev` n'a pas à les installer. Déclarés AUSSI en pairs
 * OPTIONNELS — le patron de `@nodefony/http` : le bundler du module externalise
 * ses pairs (`externalDeps`), sans quoi il recopierait Connect dans le `dist`
 * et la démo parlerait à une AUTRE copie que celle du framework ; « optionnel »,
 * parce que npm installe un pair obligatoire d'office, production comprise. Le
 * générateur `buf` n'y est pas : le code généré est livré avec le gabarit.
 */
export const DEMO_SERVER_DEV_DEPS = [
  "@connectrpc/connect",
  "@connectrpc/connect-node",
  "@bufbuild/protobuf",
] as const;

/**
 * Rend le front React de la démo dans son module : coquille HTML, page
 * `/demo`, déclaration de l'entry Vite et point de montage — les MÊMES
 * gabarits que `create front`, jamais une copie —, puis la couche propre à la
 * démo (`templates/demo/front/`), qui remplace l'application de la page.
 *
 * Tout ce qui touche au module se fait ici (dépendances de développement du
 * moteur, `tsconfig`), et rien à l'application : la même fonction sert
 * `create app --demo` et le dépôt du framework, dont le module doit rester
 * identique fichier pour fichier.
 *
 * @returns les fichiers écrits, relatifs à `dest`.
 */
function renderDemoFront(
  eta: Eta,
  packageRoot: string,
  dest: string,
  appName: string,
  version: string,
  writer: ScaffoldWriter,
): string[] {
  const front = FRONTEND_PARAMS[DEMO_FRONTEND];
  const data = {
    // Ce que l'accueil de la démo affiche pour installer : la commande, canal
    // nommé tant que c’est une préversion, et la plage d'engines (#784).
    installCommand: createAppCommand("", version),
    // La démo non installée se nomme sur l’accueil de développement (#797).
    learnCommand: demoAppCommand(version),
    nodeRange: NODE_ENGINE_LABEL,
    // Le sélecteur d'habillages de la page de connexion (accueil de
    // développement) : la liste du schéma `security.loginPage`, jamais une copie.
    loginPage: { path: LOGIN_PAGE_PATH, skins: LOGIN_PAGE_SKINS },
    nameClass: "DemoPageController",
    pascal: "Demo",
    kebab: DEMO_MODULE,
    entryName: DEMO_MODULE,
    route: `/${DEMO_MODULE}`,
    frontend: DEMO_FRONTEND,
    front,
    appName,
    complete: true,
  };
  const tokens = { __NAME__: data.nameClass, __PASCAL__: data.pascal };
  const files: string[] = [];
  const templates = path.join(packageRoot, "templates");
  for (const layer of [
    path.join(templates, "shared", "front-shell"),
    path.join(templates, "front", "base"),
    path.join(templates, "shared", "front-registrar"),
    path.join(templates, "shared", "front-entry", DEMO_FRONTEND),
  ]) {
    renderLayer(eta, layer, dest, data, files, writer, tokens);
  }
  // Le logo importé du paquet (`brand.ts`) : même source que les fronts
  // générés. Chemins recalés, la couche étant rendue dans `frontend/`.
  const brandStart = files.length;
  renderLayer(
    eta,
    path.join(templates, "app", "frontend", "shared", "frontend"),
    path.join(dest, "frontend"),
    data,
    files,
    writer,
    tokens,
  );
  for (let i = brandStart; i < files.length; i += 1) {
    const file = files[i];
    if (file !== undefined) files[i] = path.join("frontend", file);
  }
  renderLayer(
    eta,
    path.join(templates, "demo", "front"),
    dest,
    data,
    files,
    writer,
    tokens,
  );
  // Le moteur et Vite en développement, depuis le catalogue unique ; la brique
  // `@nodefony/frontend` entre en pair par `declareImportedPeers`.
  const manifest = readPackageManifest(path.join(dest, "package.json"), writer);
  const devDeps = ensureObjectField(manifest, "devDependencies");
  for (const [name, range] of Object.entries(front.devDeps)) {
    devDeps[name] = range;
  }
  // Three.js : la scène 3D de Prisme, propre à la démo. Une devDependency,
  // comme le moteur front : Vite l'inline dans le bundle de sa seule page.
  for (const name of DEMO_FRONT_DEV_DEPS) {
    const range = SCAFFOLD_VERSIONS[name];
    if (range !== undefined) devDeps[name] = range;
  }
  writePackageManifest(manifest, writer);
  if (!files.includes("package.json")) files.push("package.json");
  const tsWire = wireFrontTsconfig(
    path.join(dest, "tsconfig.json"),
    { include: front.tsInclude, jsx: front.tsJsx },
    writer,
  );
  if (tsWire.changed && !files.includes("tsconfig.json")) {
    files.push("tsconfig.json");
  }
  return files;
}

/**
 * Rend le CONTENU de la démo (#747) par-dessus un module déjà posé dans
 * `dest` : il remplace son `index.ts`, sa config et son test (la transaction
 * garde la dernière écriture), et ajoute contrôleur, services, commande et la
 * zone qu'il apporte à security. Les briques qu'il importe entrent en peers,
 * par la règle de `doctor`.
 *
 * @returns les fichiers écrits, relatifs à `dest`.
 */
function renderDemoLayer(
  eta: Eta,
  packageRoot: string,
  dest: string,
  appName: string,
  version: string,
  writer: ScaffoldWriter,
): string[] {
  const manifestFile = path.join(dest, "package.json");
  const files: string[] = [];
  renderLayer(
    eta,
    path.join(packageRoot, "templates", "demo", "server"),
    dest,
    {
      appName,
      pkgName:
        manifestString(readPackageManifest(manifestFile, writer), "name") ??
        DEMO_MODULE,
    },
    files,
    writer,
    { __KEBAB__: DEMO_MODULE },
  );
  files.push(
    ...renderDemoFront(eta, packageRoot, dest, appName, version, writer),
  );
  const demoManifest = readPackageManifest(manifestFile, writer);
  const demoDevDeps = ensureObjectField(demoManifest, "devDependencies");
  const demoPeers = ensureObjectField(demoManifest, "peerDependencies");
  const demoPeersMeta = ensureObjectField(demoManifest, "peerDependenciesMeta");
  for (const name of DEMO_SERVER_DEV_DEPS) {
    const range = SCAFFOLD_VERSIONS[name];
    if (range === undefined) continue;
    demoDevDeps[name] = range;
    demoPeers[name] = range;
    demoPeersMeta[name] = { optional: true };
  }
  writePackageManifest(demoManifest, writer);
  // COPIÉE du paquet, octet pour octet : un layer ne transporte que du texte
  // (même règle que les fichiers de marque, `writeBrandAssets`).
  writer.writeBinary(
    path.join(dest, DEMO_VIDEO_FILE),
    readFileSync(path.join(packageRoot, DEMO_VIDEO_ASSET)),
  );
  files.push(DEMO_VIDEO_FILE);
  if (
    declareImportedPeers(
      dest,
      readPackageManifest(manifestFile, writer),
      files,
      writer,
      frameworkPeerRange(version),
    )
  ) {
    files.push("package.json");
  }
  return files;
}

/** Ce que {@link renderDemoModule} rend, et où. */
export interface IRenderDemoModuleOptions {
  /** Racine de l'application qui charge le module. */
  appRoot: string;
  /** Dossier du module (créé s'il manque) ; ses fichiers sont remplacés. */
  dest: string;
  /** Nom de l'application qui l'accueille (journaux, description). */
  appName: string;
  /** Nom du paquet du module. */
  pkgName: string;
  /** Simulation : rend le plan sans écrire. */
  dryRun?: boolean;
}

/**
 * Rend le module de la démo (#747) — squelette privé de `create module` puis
 * contenu de la démo — dans un dossier, SANS câbler d'application : ni
 * workspace, ni manifeste, ni `AGENTS.md`.
 *
 * C'est la fonction que partagent `create app --demo` (qui câble ensuite son
 * application par `create module`) et le dépôt du framework, dont
 * l'application de développement charge le module par son CHEMIN
 * (`modules: [{ name: "./src/demo" }]`). Une seule source : les gabarits
 * `templates/demo/`, jamais une copie à synchroniser.
 *
 * @returns le dossier rendu et ses fichiers, relatifs à lui.
 */
export function renderDemoModule(
  options: IRenderDemoModuleOptions,
  version: string,
): IScaffoldResult {
  const packageRoot = findPackageRoot();
  const writer = new ScaffoldWriter();
  const dest = path.resolve(options.dest);
  const eta = new Eta(ETA_OPTIONS);
  const data = buildModuleTemplateData({
    name: DEMO_MODULE,
    pkgName: options.pkgName,
    appName: options.appName,
    description: demoDescription(options.appName),
    nodefonyVersion: version,
    service: false,
    command: false,
    controller: "none",
    frontend: "none",
    appClient: null,
    publishable: false,
    moduleDir: path
      .relative(path.resolve(options.appRoot), path.dirname(dest))
      .split(path.sep)
      .join("/"),
    version: "0.1.0",
    // Rendue dans `src/demo/` (gitignoré) par le dépôt, ou dans une
    // application : aucun gate du dépôt ne la lit, elle garde le gabarit d'app.
    repo: null,
  });
  const files: string[] = [];
  renderModuleSkeleton(eta, packageRoot, dest, data, files, writer);
  for (const file of renderDemoLayer(
    eta,
    packageRoot,
    dest,
    options.appName,
    version,
    writer,
  )) {
    if (!files.includes(file)) files.push(file);
  }
  // Même mise en forme que tout scaffold : le prettier du projet, dans la
  // transaction (cf `runScaffold`).
  const forme = formatScaffoldOutput(writer, dest);
  const result: IScaffoldResult = {
    dest,
    files: files.sort(),
    linked: [],
    ...(forme.pending > 0 ? { unformatted: forme.pending } : {}),
  };
  if (options.dryRun) return { ...result, changes: writer.changes() };
  writer.commit();
  return result;
}

/** Description du module de la démo — la même pour `create app` et le dépôt. */
function demoDescription(appName: string): string {
  return `Démo de ${appName} — ce que Nodefony sait faire, dans du code qui tourne`;
}

/**
 * Scaffold IN-PROJECT d'un module : un WORKSPACE npm (package.json + build
 * rolldown + config Zod + tests + docs), déclaré dans le manifeste `modules`.
 *
 * Le dossier se CONSTATE dans les workspaces (`modules/<nom>/` pour une
 * application, le dossier de paquets scopés pour un monorepo) ; `--dir` choisit
 * parmi les dossiers déclarés ({@link IScaffoldRequest.target}).
 *
 * Ce scaffold pose la COQUILLE et rien d'autre : le controller et le frontend
 * éventuels sont rendus par les scaffolds `controller` et `front` EXISTANTS,
 * ciblés sur le module fraîchement créé. Aucun template n'est dupliqué — la
 * commande qui sait poser un controller reste la seule à savoir le faire.
 *
 * @throws hors projet, dossier non déclaré, module déjà présent (sans
 *   `--force`), nom en collision, ou brique manquante dans l'app
 *   (realtime/frontend) — avec le geste exact.
 */
function runModuleScaffold(
  request: IScaffoldRequest,
  answers: TScaffoldAnswers,
  packageRoot: string,
  version: string,
  writer: ScaffoldWriter,
  internal: IInternalScaffoldOptions = {},
): IScaffoldResult {
  const projectRoot = findProjectRoot(request.dir, (file) =>
    writer.exists(file),
  );
  if (!projectRoot) {
    throw new Error(
      "aucun projet Nodefony ici (nodefony.config.ts introuvable en remontant) — " +
        "lance la commande depuis une app (créée par `nodefony create app`)",
    );
  }
  const name = toKebabCase(String(answers.name));
  const appManifest = readRepositoryManifest(
    path.join(projectRoot, "package.json"),
    writer,
  );
  const appName = appManifest.name ?? path.basename(projectRoot);
  // OÙ le module naît et sous quel NOM : constaté dans les workspaces du dépôt,
  // jamais supposé. Une app génère `modules/<nom>` ; un monorepo qui déclare un
  // dossier de paquets scopés (le dépôt du framework en tête) y fait naître un
  // paquet PUBLIABLE. Sans ça, l'auteur du framework écrivait à la main le
  // squelette que sa propre commande produit — et il dérivait en silence.
  const repoLayout = resolveModuleLayout(
    appManifest,
    path.basename(projectRoot),
  );
  // `--dir` choisit PARMI les dossiers de workspaces déclarés — un dépôt qui en
  // déclare plusieurs (le framework : paquets publiés ET modules applicatifs)
  // ne pouvait sinon créer que dans le premier, et `--dir` était lu sans effet.
  const layout =
    request.target === undefined
      ? repoLayout
      : selectModuleDir(
          repoLayout,
          path
            .relative(projectRoot, path.resolve(request.target))
            .split(path.sep)
            .join("/"),
          name,
        );
  const dest = path.join(projectRoot, ...layout.createDir.split("/"), name);
  if (
    writer.exists(dest) &&
    writer.listDir(dest).length > 0 &&
    !request.force
  ) {
    throw new Error(
      `le module ${name} existe déjà (${layout.createDir}/${name}) — choisis un autre nom, ou --force`,
    );
  }
  const pkgName = `${layout.scope}/${name}`;
  const appDeps = readAppDependencyNames(projectRoot, writer);
  const controller = String(answers.controller) as TModuleControllerChoice;
  const frontend = answers.frontend as TFrontendChoice;
  // Gardes AVANT le premier fichier écrit : une brique absente de l'app ne peut
  // pas être « ajoutée » au module seul (le paquet ne serait pas installé).
  if (
    (controller === "realtime" || controller === "duplex") &&
    !appDeps.has("@nodefony/realtime")
  ) {
    throw new Error(
      `le controller ${controller} exige @nodefony/realtime, absent de l'app — ` +
        `ajoute la dep + use("@nodefony/realtime") au manifeste, ou --controller hello`,
    );
  }
  if (frontend !== "none" && !appDeps.has("@nodefony/frontend")) {
    throw new Error(
      `un frontend exige @nodefony/frontend, absent de l'app — ajoute la dep + ` +
        `"@nodefony/frontend" au manifeste, ou --frontend none`,
    );
  }
  const data = buildModuleTemplateData({
    name,
    pkgName,
    appName,
    description: String(answers.description),
    nodefonyVersion: version,
    service: answers.service === true,
    command: answers.command === true,
    controller,
    frontend,
    // La porte cliente du moteur de l'APPLICATION, constatée dans ses
    // dépendances : le module peut n'avoir aucun front et servir malgré tout
    // du code navigateur. Son guide doit alors nommer la liaison que l'app
    // utilise, pas celle d'un moteur qu'elle n'a pas installé.
    appClient: (() => {
      const agents = path.join(projectRoot, "AGENTS.md");
      const { engine } = detectFrontendEngine(
        appDeps,
        writer.exists(agents) ? writer.read(agents) : null,
      );
      return engine === null ? null : FRONTEND_PARAMS[engine].client;
    })(),
    // Décidé par le layout du dépôt, pas par une option — c'est une propriété
    // du dossier où le module atterrit.
    publishable: layout.kind === "packages",
    moduleDir: layout.createDir,
    // Un paquet d'un monorepo suit la version de ses FRÈRES (verrouillage :
    // les paquets publiés avancent ensemble ; la racine n'est qu'un repli, cf
    // `siblingPackageVersion`) ; un module local d'application démarre à
    // `0.1.0`, il a sa propre vie.
    version:
      layout.kind === "packages"
        ? siblingPackageVersion(
            path.join(projectRoot, ...layout.createDir.split("/")),
            name,
            appManifest.version,
            writer,
          )
        : "0.1.0",
    repo: detectRepositoryTooling(projectRoot, dest, writer),
  });
  const eta = new Eta(ETA_OPTIONS);
  const written: string[] = [];
  renderModuleSkeleton(eta, packageRoot, dest, data, written, writer);
  // Layout `packages` : le module est un paquet publiable — il hérite aussi des
  // métadonnées du dépôt qui l'accueille.
  if (data.publishable) {
    inheritRepositoryMetadata(
      projectRoot,
      dest,
      `${layout.createDir}/${name}`,
      appManifest,
      writer,
      written,
    );
  }
  const notes: string[] = [];
  // Le module existe sur le disque → il est désormais une CIBLE (`listTargets`) :
  // les scaffolds command/controller/front peuvent le viser, sans un template dupliqué.
  if (data.command) {
    const sub = runScaffold(
      {
        type: "command",
        answers: {
          name: "hello",
          description: `Salue depuis le module ${name}`,
          phase: "onReady",
          module: pkgName,
          // Le module vient de rendre son service : c'est le seul appelant qui
          // SAIT que l'appel généré compilera.
          service: data.service,
        },
        dir: projectRoot,
        force: request.force,
      },
      version,
      { writer },
    );
    written.push(...sub.files);
    notes.push(...(sub.notes ?? []));
  }
  if (controller !== "none") {
    const sub = runScaffold(
      {
        type: "controller",
        answers: { name, kind: controller, route: "", module: pkgName },
        dir: projectRoot,
        force: request.force,
      },
      version,
      { writer },
    );
    written.push(...sub.files);
    notes.push(...(sub.notes ?? []));
  }
  if (frontend !== "none") {
    // Le controller du module et la page du front rendent TOUS DEUX une classe
    // `<Pascal>Controller`. Leur passer le même `name` faisait échouer la
    // commande sur ce qu'elle venait elle-même d'écrire — `wireDecoratorList`
    // refuse un nom déjà enregistré, et le message (« choisis un autre nom »)
    // envoyait chercher un conflit qui n'existait pas. La page prend donc un nom
    // DÉRIVÉ dès qu'un controller occupe déjà celui du module, et garde sa route
    // courte : c'est la classe qui doit différer, pas l'URL.
    const frontName = controller === "none" ? name : `${name}-page`;
    const sub = runScaffold(
      {
        type: "front",
        answers: {
          name: frontName,
          frontend,
          route: `/${toKebabCase(name)}`,
          module: pkgName,
        },
        dir: projectRoot,
        force: request.force,
      },
      version,
      { writer },
    );
    written.push(...sub.files);
    notes.push(...(sub.notes ?? []));
  }
  // Un dépôt qui déclare DÉJÀ son dossier de modules en workspace a sa propre
  // chaîne de construction (turbo, nx…) : y greffer `npm run … --workspaces`
  // la doublerait. On ne câble que ce qui manque.
  // Gestionnaire du projet, lu UNE fois : il décide de la forme des scripts
  // délégués et du protocole `workspace:*`, comme de l'installation qui suit.
  const packageManager = resolvePackageManager({
    configured: internal.packageManager,
    dir: projectRoot,
    exists: (file) => writer.exists(file),
  }).name;
  if (
    !layout.workspaceDeclared &&
    ensureWorkspaces(projectRoot, writer, packageManager)
  ) {
    notes.push(
      "package.json de l'app : workspaces modules/* + scripts build/typecheck/test/clean chaînés",
    );
  }
  // pnpm et bun ne lient un module du workspace à la racine que si elle le
  // DÉCLARE — sans quoi `import("@app/blog")` échoue au boot. npm et yarn 1
  // refusent ce protocole : la décision suit le gestionnaire du projet, la
  // même qu'à l'installation qui suit.
  if (
    layout.kind === "modules" &&
    needsWorkspaceProtocol(packageManager) &&
    declareWorkspaceDependency(projectRoot, pkgName, writer)
  ) {
    notes.push(`package.json de l'app : "${pkgName}": "workspace:*"`);
  }
  const manifestNote = wireModuleManifest(
    path.join(projectRoot, "nodefony.config.ts"),
    pkgName,
    writer,
    {
      moduleDir: layout.createDir,
      configInputType: `I${data.pascal}ConfigInput`,
      ...(internal.manifestPolicy === undefined
        ? {}
        : {
            policy: internal.manifestPolicy,
            comment: `// Module local du projet (${layout.createDir}/), chargé en développement\n    // seulement (policy "dev") : retiré en production.`,
          }),
    },
  );
  notes.push(
    manifestNote ??
      `nodefony.config.ts : use("${pkgName}", {}) ajouté au manifeste modules`,
  );
  // Régénération BORNÉE de l'AGENTS.md de l'app : l'inventaire des modules y
  // vit, et un AGENTS.md qui ignore le module qu'on vient de créer ment. Tout
  // est re-DÉRIVÉ de l'état réel (deps de l'app, cibles du projet — la
  // transaction voit le module en attente) ; seul le BLOC entre marqueurs est
  // remplacé, tout le reste de la page appartient à l'utilisateur.
  // Une app née avant ce mécanisme y gagne son AGENTS.md au premier module.
  //
  // ⚠️ Jamais dans un monorepo de paquets : sa racine est écrite à la main.
  // La garde vit DANS `refreshProjectAgents` (`isPackagesRepository`), jugée
  // sur le DÉPÔT et non sur le dossier visé — un module privé posé par
  // `--dir src/modules` dans le framework reste dans ce dépôt.
  refreshProjectAgents(eta, packageRoot, projectRoot, version, written, writer);
  return { dest, files: written.sort(), linked: [], notes };
}

/**
 * Les sources des AUTRES controllers de la cible, pour y chercher des voisins.
 *
 * Les lectures passent par la transaction (`listDir`/`read`), jamais par le
 * disque en direct : le writer voit les écritures en attente, et une lecture
 * qui l'ignorerait raterait un controller créé dans la même passe.
 *
 * @param dir - la racine de la cible (application ou module).
 * @param selfClass - la classe qu'on vient d'écrire, à ne pas se compter.
 * @param writer - la transaction d'écriture.
 * @returns les sources lisibles, hors la sienne.
 */
function otherControllerSources(
  dir: string,
  selfClass: string,
  writer: ScaffoldWriter,
): { file: string; text: string }[] {
  const controllersDir = path.join(dir, "nodefony", "controllers");
  const out: { file: string; text: string }[] = [];
  for (const entry of writer.listDir(controllersDir)) {
    if (entry.isDirectory) continue;
    if (!entry.name.endsWith(".ts")) continue;
    if (entry.name === `${selfClass}.ts`) continue;
    const content = writer.read(path.join(controllersDir, entry.name));
    out.push({ file: entry.name, text: content });
  }
  return out;
}

/** Ce que la saveur `mcp` a constaté avant d'écrire. */
/**
 * Le rôle auquel `--expose mixte` réserve le scope de son outil d'exemple —
 * celui que le compte administrateur semé par le preset `complete` porte.
 */
const MCP_RESERVED_TOOL_ROLE = "ROLE_ADMIN";

interface IMcpGateScaffold {
  /** Porte derrière un serveur d'autorisation (`oauth` ou `mixte`). */
  oauth: boolean;
  /**
   * Porte `mixte` : l'appel SANS jeton est servi avec les seuls outils publics
   * (`authorization.anonymous`), un outil à `scopes` exige un jeton qui les porte.
   */
  anonymous: boolean;
}

/**
 * Gardes de la saveur `mcp` — toutes AVANT le premier fichier écrit.
 *
 * Une porte générée doit fonctionner telle quelle ; chaque refus ci-dessous
 * vise un fichier qui compilerait et laisserait croire à une protection qu'il
 * n'a pas, ou qui ne compilerait pas du tout.
 *
 * @throws sans `@nodefony/ai` ; nom qui produirait des outils réservés
 *   (`nodefony_`) ; `--role` (une porte se protège par jeton, pas par
 *   session) ; `--expose oauth|mixte` dans un module, sans
 *   `@nodefony/security`, ou sans l'émetteur de l'application (`publicBaseUrl`).
 */
function checkMcpGateScaffold(
  answers: TScaffoldAnswers,
  target: IScaffoldTarget,
  targetDeps: ReadonlySet<string>,
  kebab: string,
  writer: ScaffoldWriter,
): IMcpGateScaffold {
  if (!targetDeps.has("@nodefony/ai")) {
    throw new Error(
      `la saveur mcp exige @nodefony/ai dans ${target.name} — c'est lui qui tient ` +
        `le protocole (defineMcpGate).\n` +
        `  → l'ajouter : npm install @nodefony/ai, puis use("@nodefony/ai") au manifeste`,
    );
  }
  // Les outils d'exemple se préfixent du nom : `nodefony_` est réservé aux
  // outils du framework, et la porte refuserait de démarrer.
  if (/^nodefony(?:-|$)/u.test(kebab)) {
    throw new Error(
      `le nom « ${kebab} » préfixerait les outils de \`nodefony_\`, réservé aux ` +
        `outils du framework — choisis un autre nom (ex : mcp, agent)`,
    );
  }
  // Un `@IsGranted` de classe lit l'identité du pare-feu, pas le jeton que la
  // porte vérifie : il refuserait l'agent, ou ne protégerait rien. La garde
  // d'une porte vit dans sa définition (`authorization`, `scopes` d'un outil).
  if (String(answers.role ?? "").trim() !== "") {
    throw new Error(
      "--role ne s'applique pas à une porte MCP : elle se protège par jeton " +
        "(--expose oauth), et un outil se réserve par ses `scopes`",
    );
  }
  // `mixte` EST une porte protégée : mêmes gardes, même émetteur, même
  // document RFC 9728 — seule la tolérance de l'appel sans jeton change.
  const anonymous = answers.expose === "mixte";
  const oauth = anonymous || answers.expose === "oauth";
  if (!oauth) return { oauth, anonymous };
  const flag = `--expose ${anonymous ? "mixte" : "oauth"}`;
  // L'autorisation d'une porte publique est une décision de l'APPLICATION,
  // comme l'audience de ses jetons et la hiérarchie de ses rôles : un module
  // ne lit pas l'environnement de l'application qui l'installe.
  if (target.kind === "module") {
    throw new Error(
      `${flag} se génère à la racine de l'application, pas dans le module ${target.name} : ` +
        `l'émetteur des jetons et l'URL publique sont à elle.\n` +
        `  → sans --module, ou --expose local dans le module`,
    );
  }
  // Sans lui, une porte `mixte` servirait bien ses outils publics, mais tout
  // jeton présenté recevrait 503 : ses outils réservés ne s'ouvriraient jamais.
  if (!targetDeps.has("@nodefony/security")) {
    throw new Error(
      `${flag} exige @nodefony/security dans ${target.name} — sans lui, aucun ` +
        `jeton n'est vérifié et la porte refuserait tout jeton (503).\n` +
        `  → l'ajouter : npm install @nodefony/security, puis use("@nodefony/security", {}) au manifeste`,
    );
  }
  // L'URL publique se lit à UN endroit (`publicBaseUrl`, posé par le preset
  // complete) : la recopier dans la porte ferait deux règles qui divergent.
  const securityConfig = path.join(
    target.dir,
    "nodefony",
    "config",
    "security.ts",
  );
  if (
    !writer.exists(securityConfig) ||
    !/export const publicBaseUrl\b/u.test(writer.read(securityConfig))
  ) {
    throw new Error(
      `${flag} lit l'adresse publique de l'application dans ` +
        "nodefony/config/security.ts (`export const publicBaseUrl`), introuvable — " +
        "c'est l'émetteur des jetons ET l'audience de la porte.\n" +
        "  → déclarer `publicBaseUrl` dans ce fichier (le preset complete le fait), " +
        "ou --expose local",
    );
  }
  return { oauth, anonymous };
}

/**
 * Notes de la saveur `mcp` : ce qui est servi, comment l'essayer, et ce qui
 * reste à décider — l'audience de développement en mode `oauth`.
 */
function mcpGateNotes(
  route: string,
  kebab: string,
  pascal: string,
  mcp: IMcpGateScaffold | null,
  scopeNote: string | null,
): string[] {
  const oauth = mcp?.oauth === true;
  const tools = `${kebab.replaceAll("-", "_")}_echo · ${kebab.replaceAll("-", "_")}_batch`;
  const common = [
    `MCP  POST ${route} — outils ${tools} (nodefony/mcp/${kebab}-tools.ts)`,
    `TEST tests/${kebab}-gate.test.ts — \`npx vitest run\` (la porte éprouvée sans serveur)`,
  ];
  if (!oauth) {
    return [
      ...common,
      `PORTE LOCALE : la machine seulement (adresse distante ou page web → 403), sans jeton — ` +
        `pour la production : --expose oauth`,
    ];
  }
  // Le scope de l'outil réservé de l'exemple : un jeton émis SANS lui est
  // accepté par la porte et ne voit toujours que les outils publics — le
  // défaut de `security:mcp:token` (`admin:read`) ne l'ouvre pas.
  const scope = mcp.anonymous ? ` --scope ${kebab}:write` : "";
  return [
    ...common,
    mcp.anonymous
      ? `PORTE MIXTE : sans jeton, l'outil public seulement (${kebab.replaceAll("-", "_")}_echo) ; ` +
        `${kebab.replaceAll("-", "_")}_batch exige un jeton au scope ${kebab}:write — ` +
        `document RFC 9728 publié par ${pascal}GateService`
      : `PORTE PROTÉGÉE : jeton exigé (401 sans), document RFC 9728 publié par ${pascal}GateService`,
    `⚠ pour qu'un jeton de CETTE application l'ouvre, ajoute \`\`\${publicBaseUrl(ctx.env)}${route}\`\` ` +
      `à \`jwt.audiences\` (nodefony/config/security.ts — écrite sur place, sans importer la porte : cycle), puis ` +
      `\`npx nodefony security:mcp:token --resource <URL de la porte>${scope}\` — sans elle : invalid_target`,
    ...(mcp.anonymous
      ? [
          scopeNote === null
            ? `RÉSERVÉ : ${kebab}:write déclaré pour ${MCP_RESERVED_TOOL_ROLE} dans grantableScopes ` +
              `(nodefony/config/security.ts) — un autre compte reçoit un jeton SANS ce scope ; change le rôle là`
            : `⚠ scope NON réservé — ${scopeNote}`,
          `⚠ porte mixte : un jeton REFUSÉ (expiré, autre audience) est servi comme un anonyme, jamais en 401 — ` +
            `le refus part au journal (WARNING)`,
        ]
      : []),
    `⚠ en production, pose NF_JWT_ISSUER (l'URL publique) : c'est l'adresse que la porte annonce`,
  ];
}

/**
 * Scaffold IN-PROJECT d'un controller : résout la cible (app racine ou module),
 * rend le template de la saveur (`hello`/`rest`/`duplex`/`realtime`/`example`)
 * dans `<cible>/nodefony/controllers/` puis câble la classe dans le
 * `@controllers([...])` de l'`index.ts` cible.
 *
 * @throws hors projet, cible inconnue (le message liste les cibles), saveur
 *   realtime/duplex sans dep `@nodefony/realtime`, ou wiring impossible
 *   (actionnable).
 */
function runControllerScaffold(
  request: IScaffoldRequest,
  answers: TScaffoldAnswers,
  packageRoot: string,
  nodefonyVersion: string,
  writer: ScaffoldWriter,
): IScaffoldResult {
  const projectRoot = findProjectRoot(request.dir, (file) =>
    writer.exists(file),
  );
  if (!projectRoot) {
    throw new Error(
      "aucun projet Nodefony ici (nodefony.config.ts introuvable en remontant) — " +
        "lance la commande depuis une app (créée par `nodefony create app`)",
    );
  }
  const target = resolveScaffoldTarget(
    projectRoot,
    String(answers.module ?? ""),
    writer,
  );
  const kind = answers.kind as TControllerKindChoice;
  // Nom normalisé : suffixe Controller strippé s'il est déjà donné (évite
  // BlogControllerController), classe en PascalCase, route/canaux en kebab.
  const base = String(answers.name).replace(/[-_]?[Cc]ontroller$/u, "");
  const nameClass = `${toPascalCase(base)}Controller`;
  const kebab = toKebabCase(base);
  // Une porte MCP naît HORS de `/api` : `/api` est fermé par le pare-feu de
  // session (#746), qui répondrait avant elle un 401 sans le défi RFC 9728
  // qu'attend un client MCP. La porte est son propre mécanisme d'accès
  // (adresse locale, ou jeton) — elle se place donc, comme `/nodefony/mcp`,
  // hors de toute zone, sans `bypassFirewall` (réservé au cœur). Une porte
  // nommée `mcp` prend `/mcp` tout court, jamais `/mcp/mcp`.
  //
  // Dans un MODULE, la porte se range sous SON préfixe (`/blog/mcp`) et sa
  // route en porte le nom (`blog-mcp`) : chemins et noms de route sont
  // GLOBAUX à l'application, et deux modules qui génèrent chacun leur porte se
  // disputaient `/mcp` et `mcp-mcp`. Un nom qui répète le préfixe (`mcp`, ou
  // celui du module) ne se répète pas.
  const mcpScope =
    target.kind === "module"
      ? toKebabCase(declaredModuleName(target, writer))
      : null;
  const gateName = kebab === "mcp" || kebab === mcpScope ? null : kebab;
  const present = (part: string | null): part is string => part !== null;
  const mcpRoute = `/${[mcpScope, "mcp", gateName].filter(present).join("/")}`;
  const mcpRouteName = [mcpScope, gateName, "mcp"].filter(present).join("-");
  const route =
    String(answers.route) || (kind === "mcp" ? mcpRoute : `/api/${kebab}`);
  // Capacités de la CIBLE (deps de son package.json) : les templates dégradent
  // proprement — la vitrine example ne montre les gardes sécurité que si la brique
  // est là ; la saveur realtime, elle, n'a AUCUNE version dégradée → throw.
  const manifest = readPackageManifest(
    path.join(target.dir, "package.json"),
    writer,
  );
  // Les briques se cherchent dans l'APP autant que dans la cible : un module
  // est un workspace qui déclare les paquets Nodefony en peerDependencies,
  // c'est l'app qui les installe. Ne lire que le module faisait naître son
  // DELETE sans garde (sécurité « absente »), et refuser `--role` ou la
  // saveur realtime sur une application qui les porte.
  const appManifest =
    target.dir === projectRoot
      ? manifest
      : readPackageManifest(path.join(projectRoot, "package.json"), writer);
  const targetDeps = new Set([
    ...dependencyNames(manifest),
    ...dependencyNames(appManifest),
  ]);
  if (!CONTROLLER_KIND_CHOICES.includes(kind)) {
    throw new Error(
      `saveur « ${kind} » inconnue — choix : ${CONTROLLER_KIND_CHOICES.join(" | ")}`,
    );
  }
  if (
    (kind === "realtime" || kind === "duplex") &&
    !targetDeps.has("@nodefony/realtime")
  ) {
    throw new Error(
      `la saveur ${kind} exige @nodefony/realtime dans ${target.name} — ` +
        `ajoute la dep + use("@nodefony/realtime") au manifeste, ou choisis --kind hello`,
    );
  }
  // Avant la garde de rôle : sur une porte, `--role` est refusé pour sa
  // propre raison, pas pour l'absence de @nodefony/security.
  const mcp =
    kind === "mcp"
      ? checkMcpGateScaffold(answers, target, targetDeps, kebab, writer)
      : null;
  // Une garde de rôle sans le module qui l'évalue serait un décorateur inerte :
  // le controller compilerait, la route répondrait à tout le monde, et rien ne
  // le dirait. Refus AVANT d'écrire, avec le geste — jamais un fichier posé
  // dont la protection est décorative.
  const role = String(answers.role ?? "").trim();
  if (role.length > 0 && !targetDeps.has("@nodefony/security")) {
    throw new Error(
      `--role ${role} exige @nodefony/security dans ${target.name} — sans lui, ` +
        `@IsGranted n'est évalué par personne et la route resterait OUVERTE.\n` +
        `  → l'ajouter : npm install @nodefony/security, puis use("@nodefony/security", {}) au manifeste`,
    );
  }
  // #785 — la socket d'une ENTITÉ : ses écritures, en direct. Mesuré sur un run
  // d'agent : la saveur realtime seule rendait un canal générique, sans lien avec
  // la ressource ; l'agent a supprimé les fichiers générés et écrit la
  // publication à la main dans une seule action d'écriture.
  const entityName = String(answers.entity ?? "").trim();
  if (entityName !== "" && kind !== "realtime") {
    throw new Error(
      `--entity ne vaut que pour --kind realtime (la socket qui diffuse les ` +
        `écritures d'une entité) — un service qui LIT l'entité : ` +
        `nodefony create service <Nom> --entity ${entityName}`,
    );
  }
  const stream =
    entityName === "" ? null : resolveEntityStream(target, entityName, writer);
  const eta = new Eta(ETA_OPTIONS);
  const written: string[] = [];
  const pascal = toPascalCase(base);
  const data = {
    nameClass,
    kebab,
    route,
    mcpRouteName,
    pascal,
    camel: pascal.charAt(0).toLowerCase() + pascal.slice(1),
    // La porte MCP : préfixe de ses outils d'exemple, exposition, et la route
    // échappée pour l'expression du test généré.
    toolPrefix: kebab.replaceAll("-", "_"),
    oauth: mcp?.oauth === true,
    anonymous: mcp?.anonymous === true,
    writeScope: `${kebab}:write`,
    readScope: `${kebab}:read`,
    reservedRole: MCP_RESERVED_TOOL_ROLE,
    routeRegex: route.replace(/[.*+?^${}()|[\]\\/]/gu, "\\$&"),
    channel: kebab,
    hasSecurity: targetDeps.has("@nodefony/security"),
    // Le controller créé à la demande monte son index à la racine de SON
    // préfixe (`/api/blog`), et n'expose pas de route protégée : celle-ci
    // n'aurait aucune zone firewall qui la couvre (cf le template `hello`).
    indexPath: "",
    helloName: kebab,
    secureRoute: false,
    // La garde de rôle : `roleGuard` décide de l'émission (import compris),
    // `role` porte la valeur. Deux clés plutôt qu'une chaîne testée dans le
    // gabarit — une condition écrite sur `it.role` seul rendrait une garde
    // `@IsGranted("")` le jour où la valeur arrive vide.
    roleGuard: role.length > 0,
    role,
    // La socket d'entité : `channel` y devient le nom COMPLET du canal.
    ...stream,
  };
  renderLayer(
    eta,
    path.join(
      packageRoot,
      "templates",
      "controller",
      stream === null ? kind : "realtime-entity",
    ),
    target.dir,
    data,
    written,
    writer,
    // `__KEBAB__` sert au test généré (`tests/<kebab>-realtime.test.ts`) : un
    // fichier de test se nomme d'après la ROUTE qu'il éprouve, pas d'après la
    // classe — c'est ainsi qu'on le retrouve depuis un journal ou une URL.
    {
      __NAME__: nameClass,
      __KEBAB__: kebab,
      __PASCAL__: pascal,
      __ENTITY__: stream?.entityPascal ?? "",
    },
  );
  // Le relais n'existe que déclaré : sans `@services`, il n'est jamais
  // construit et le canal reste muet — sans une erreur.
  if (stream !== null) {
    wireDecoratorList(
      path.join(target.dir, "index.ts"),
      "services",
      stream.relayClass,
      `./nodefony/service/${stream.relayClass}`,
      writer,
    );
  }
  // La porte protégée publie son document RFC 9728 par un service : sans lui,
  // le défi du 401 désignerait une adresse qui répond 404.
  if (mcp?.oauth === true) {
    wireDecoratorList(
      path.join(target.dir, "index.ts"),
      "services",
      `${pascal}GateService`,
      `./nodefony/service/${pascal}GateService`,
      writer,
    );
  }
  wireDecoratorList(
    path.join(target.dir, "index.ts"),
    "controllers",
    nameClass,
    `./nodefony/controllers/${nameClass}`,
    writer,
  );
  written.push("index.ts");
  if (
    target.kind === "module" &&
    declareImportedPeers(
      target.dir,
      manifest,
      written,
      writer,
      frameworkPeerRange(nodefonyVersion),
    )
  ) {
    written.push("package.json");
  }
  // La hiérarchie vit dans le manifeste de l'APPLICATION, jamais dans celui d'un
  // module : c'est une décision de l'application sur ses propres rôles. Un
  // controller créé DANS un module déclare donc son rôle à la racine.
  const noteRole =
    role.length > 0
      ? wireRoleHierarchy(
          // Le bloc a pu être extrait dans `nodefony/config/` : écrire dans le
          // manifeste racine y insérerait une ancre qui n'y est pas, ou
          // n'ancrerait rien du tout — en silence.
          manifestFileWith(projectRoot, writer, /roleHierarchy\s*:\s*\{/u),
          role,
          writer,
        )
      : null;
  // L'outil réservé d'une porte mixte porte `scopes: ["<kebab>:write"]` : sans
  // déclaration, l'émetteur accorderait ce scope à tout compte (#604).
  const noteScope =
    mcp?.anonymous === true
      ? wireGrantableScope(
          manifestFileWith(projectRoot, writer, /grantableScopes\s*:\s*\{/u),
          `${kebab}:write`,
          MCP_RESERVED_TOOL_ROLE,
          writer,
        )
      : null;
  const NOTES: Record<TControllerKindChoice, string[]> = {
    hello: [`GET  ${route}`, `WS   ${route}/echo`],
    rest: [
      `REST ${route} (GET/POST) · ${route}/{id} (GET/PUT/PATCH/DELETE)`,
      `TEST tests/${kebab}-http.test.ts — \`npm run build && npx vitest run\` (harnais @nodefony/framework/testing : l'application servie sans port)`,
    ],
    duplex: [
      `REST ${route} (GET/POST) · ${route}/{id} (GET/DELETE)`,
      `WS   ${route}/realtime (socket Nodefony — mêmes actions via socket.get/post/delete)`,
    ],
    realtime:
      stream === null
        ? [
            `WS   ${route}/realtime (socket Nodefony — canal ${kebab}:events, action ${kebab}:ping)`,
            `TEST tests/${kebab}-realtime.test.ts — \`npx vitest run\` (harnais @nodefony/realtime/testing, ni serveur ni navigateur)`,
          ]
        : [
            `WS   ${route}/realtime (socket Nodefony — canal ${stream.channel} : chaque création, retouche ou suppression de ${stream.entityPascal}, quelle que soit la porte)`,
            `SERVICE ${stream.relayClass} déclaré dans @services — il branche les événements de ${stream.entityPascal}Service au démarrage, dans chaque worker`,
            `TEST tests/${kebab}-realtime.test.ts — \`npx vitest run\` (harnais @nodefony/realtime/testing, ni serveur ni base)`,
            ...(role.length > 0
              ? []
              : [
                  `⚠ le canal diffuse les lignes ENTIÈRES de ${stream.entityPascal} : la socket doit être au moins aussi fermée que leur lecture — --role si la liste est réservée à un rôle`,
                ]),
          ],
    example: [
      `REST ${route} (vitrine décorateurs — voir les curl du TSDoc généré)`,
      `WS   ${route}/echo`,
    ],
    mcp: mcpGateNotes(route, kebab, pascal, mcp, noteScope),
  };
  // 🔴 Une garde de rôle ferme un FICHIER, pas un ESPACE. Toute route servie
  // sous le même préfixe par un AUTRE controller reste ouverte — et la
  // suivante naîtra ouverte aussi, sans que rien ne le signale. Mesuré au banc
  // (tâche 17, 0/3) : l'agent pose `create controller --role`, les deux routes
  // demandées se ferment, et la route sœur du décor répond 200 à un anonyme.
  // On AVERTIT, on ne refuse pas : un controller délibérément seul sous son
  // préfixe est un cas normal, et une commande qui avertit à tort apprend à
  // passer outre.
  const voisines =
    role.length > 0
      ? openSiblingRoutes(
          route,
          otherControllerSources(target.dir, nameClass, writer),
        )
      : [];

  return {
    dest: target.dir,
    files: written.sort(),
    linked: [],
    notes: [
      ...NOTES[kind],
      // Ce que la commande a fait AILLEURS que dans les fichiers écrits : une
      // garde posée sans le dire laisserait chercher pourquoi la route rend 403.
      ...(role.length > 0
        ? [
            `GARDE ${role} sur TOUT le controller (@IsGranted de classe) — ` +
              (noteRole === null
                ? `déclaré sous ROLE_ADMIN dans roleHierarchy : l'administrateur y a accès sans porter ce rôle`
                : `⚠ hiérarchie NON modifiée — ${noteRole}`),
          ]
        : []),
      ...(voisines.length > 0
        ? [
            `⚠ ${voisines.length} route(s) RESTENT OUVERTES sous ${route} — la garde ne couvre que ce controller : ` +
              voisines.map((v) => `${v.route} (${v.file})`).join(", ") +
              `. Pour fermer l'ESPACE, poser une zone de firewall dont le pattern est le PRÉFIXE ` +
              `(\`pattern: "^${route}"\` dans nodefony/config/security.ts), jamais la liste des routes du jour.`,
          ]
        : []),
    ],
  };
}

/**
 * Scaffold IN-PROJECT d'un service injectable : résout la cible (app racine ou
 * module), rend la classe (`@injectable`, `extends Service`) + son interface
 * dans `<cible>/nodefony/{service,interfaces}/`, puis câble la classe dans le
 * `@services([...])` de l'`index.ts` cible — CRÉÉ s'il n'existe pas encore
 * (cf {@link wireDecoratorList}, seul cas où l'absence du décorateur n'est pas
 * un refus).
 *
 * Volontairement AUTONOME : contrairement au service PRINCIPAL d'un module
 * (`create module`, gabarit `templates/module/service/`), celui-ci ne dépend
 * d'aucun `nodefony/config/config.ts` — une cible existante (app racine, ou
 * module créé avec `--no-service`) n'en a pas forcément un, et le résultat
 * doit compiler tel quel, sans édition manuelle.
 *
 * @throws hors projet, cible inconnue (le message liste les cibles), ou nom
 *   déjà référencé dans l'`index.ts` cible.
 */
function runServiceScaffold(
  request: IScaffoldRequest,
  answers: TScaffoldAnswers,
  packageRoot: string,
  writer: ScaffoldWriter,
): IScaffoldResult {
  const projectRoot = findProjectRoot(request.dir, (file) =>
    writer.exists(file),
  );
  if (!projectRoot) {
    throw new Error(
      "aucun projet Nodefony ici (nodefony.config.ts introuvable en remontant) — " +
        "lance la commande depuis une app (créée par `nodefony create app`)",
    );
  }
  const target = resolveScaffoldTarget(
    projectRoot,
    String(answers.module ?? ""),
    writer,
  );
  // Nom normalisé : suffixe Service strippé s'il est déjà donné (même
  // tolérance que `Controller` pour `create controller`), classe en
  // PascalCase, clé de conteneur en camelCase (`super("billing", …)`).
  const base = String(answers.name).replace(/[-_]?[Ss]ervice$/u, "");
  const pascal = toPascalCase(base);
  const nameClass = `${pascal}Service`;
  const camel = pascal.charAt(0).toLowerCase() + pascal.slice(1);

  // La combinaison se refuse AVANT toute résolution : un service d'accès aux
  // données reçoit son dépôt par le constructeur, il n'y a pas de place pour
  // une seconde dépendance injectée. Refuser plus bas laisserait parler la
  // garde de `--inject`, qui dirait autre chose — « ce service n'expose aucune
  // méthode appelable » — et enverrait chercher au mauvais endroit.
  const entityName = String(answers.entity ?? "").trim();
  // Question `list` : chaque entrée peut encore porter des virgules (dialogue
  // interactif, `--answers-json` écrit à la main) — découpée ici, une fois.
  const injectNames = (
    Array.isArray(answers.inject)
      ? answers.inject
      : [String(answers.inject ?? "")]
  )
    .flatMap((n) => n.split(/[\s,]+/u))
    .filter((n) => n.length > 0);
  if (entityName !== "" && injectNames.length > 0) {
    throw new Error(
      "--entity et --inject ne se combinent pas : un service d'accès aux données " +
        "reçoit son repository par le constructeur.\n" +
        `  → génère les deux séparément, puis appelle get${nameClass}() depuis l'autre service`,
    );
  }

  // Les services DÉJÀ présents dans la cible : ils décident de deux choses —
  // ce que `--inject` peut viser, et la note qui apprend le geste à qui ne l'a
  // pas demandé.
  const existing = listTargetServices(target.dir, writer);
  const injects: {
    pascal: string;
    key: string;
    camel: string;
    method: string;
  }[] = [];
  for (const injectName of injectNames) {
    const wanted = `${toPascalCase(injectName.replace(/[-_]?[Ss]ervice$/u, ""))}Service`;
    // Le même service nommé deux fois (`--inject Billing --inject BillingService`)
    // donnerait deux paramètres homonymes : le fichier ne compilerait pas.
    if (injects.some((i) => i.pascal === wanted)) continue;
    const found = existing.find((s) => s.pascal === wanted);
    if (!found) {
      // Refus AVANT écriture : produire un import vers une classe absente
      // laisserait un projet qui ne compile plus, sur une erreur qui ne parle
      // pas du scaffold. Même doctrine que `--service` de `create command`.
      const known = existing.map((s) => s.pascal).join(" · ") || "aucun";
      throw new Error(
        `--inject : « ${injectName} » introuvable dans ${target.name} ` +
          `(services de la cible : ${known}) — crée-le d'abord, ou relance sans --inject`,
      );
    }
    if (found.pascal === nameClass) {
      throw new Error(
        `--inject : un service ne s'injecte pas lui-même (${nameClass})`,
      );
    }
    // Une dépendance déclarée et jamais appelée ne compile pas (`noUnusedLocals`
    // signale la propriété privée non lue) — et surtout, elle ne montrerait
    // rien. Le gabarit produit donc un APPEL, sur une méthode CHERCHÉE dans le
    // service visé : le même helper que `create command --service`, jamais un
    // nom supposé.
    const method = findCallableMethod(found.source);
    if (method === null) {
      throw new Error(
        `--inject : ${found.pascal} n'expose aucune méthode publique appelable ` +
          "sans argument obligatoire — le service injecté serait déclaré sans être appelé",
      );
    }
    injects.push({
      pascal: found.pascal,
      key: found.key,
      camel: found.key.charAt(0).toLowerCase() + found.key.slice(1),
      method,
    });
  }
  // Le test unitaire généré construit chaque dépendance À LA MAIN : il lui faut
  // aussi les SIENNES. Une dépendance hors de la cible (autre module) ne se
  // devine pas — le `build()` est alors à compléter, et la note le dit.
  const testArgs: string[] = [];
  const testImports: string[] = [];
  const unbuildable: string[] = [];
  for (const inject of injects) {
    const built = serviceConstruction(inject.pascal, existing);
    if (built === null) unbuildable.push(inject.pascal);
    testArgs.push(built?.expr ?? `new ${inject.pascal}(module)`);
    for (const c of built?.classes ?? [inject.pascal]) {
      if (!testImports.includes(c)) testImports.push(c);
    }
  }

  const eta = new Eta(ETA_OPTIONS);
  const written: string[] = [];
  if (entityName !== "") {
    return runDataServiceScaffold(
      { projectRoot, target, pascal, camel, nameClass },
      entityName,
      eta,
      packageRoot,
      writer,
    );
  }
  renderLayer(
    eta,
    path.join(packageRoot, "templates", "service"),
    target.dir,
    {
      pascal,
      camel,
      injects,
      testArgs,
      testImports,
      description:
        String(answers.description) || `Service ${pascal} de ${target.name}`,
    },
    written,
    writer,
    { __PASCAL__: pascal },
  );
  wireDecoratorList(
    path.join(target.dir, "index.ts"),
    "services",
    nameClass,
    `./nodefony/service/${nameClass}`,
    writer,
  );
  written.push("index.ts");
  const notes = [
    `DI   container.get("${camel}")  — clé du conteneur (super("${camel}", …))`,
    `DI   @Inject("${nameClass}")    — nom de classe (@injectable)`,
  ];
  if (injects.length > 0) {
    for (const inject of injects) {
      notes.push(
        `DI   ${inject.pascal} est injecté par le CONSTRUCTEUR — dépendance déclarée, ordonnée par le conteneur`,
      );
    }
    for (const dep of unbuildable) {
      notes.push(
        `TEST ${dep} dépend d'un service hors de ${target.name} : complète build() dans tests/${nameClass}.test.ts`,
      );
    }
  } else if (existing[0] !== undefined) {
    // La note APPREND le geste, au seul moment où il est applicable : la cible
    // porte déjà un service, donc l'injection a un sens ici et maintenant.
    // Mesuré au banc : `@Inject` n'existait qu'en commentaire dans les gabarits,
    // et l'agent passait exclusivement par `container.get` — on ne prend que la
    // voie qu'on a VUE, jamais celle qu'on a lue.
    notes.push(
      `DI   pour appeler ${existing[0].pascal} depuis ce service, injecte-le : ` +
        `nodefony create service ${base} --inject ${existing[0].pascal}`,
    );
  }
  return {
    dest: target.dir,
    files: written.sort(),
    linked: [],
    notes,
  };
}

/**
 * Retire commentaires de bloc et de ligne d'une source TypeScript.
 *
 * ⚠️ Approximation assumée — une chaîne contenant `//` (une URL) perd sa fin.
 * C'est sans effet ici : les lecteurs ci-dessous cherchent une FORME de code
 * (`super("…"`, une signature de méthode), jamais le contenu d'une chaîne.
 * L'inverse, lui, s'est produit : un TSDoc qui CITE `super("autreService", …)`
 * pour expliquer la clé d'un voisin faisait lire cette clé-là. Un fichier bien
 * documenté est le cas NORMAL, pas le cas tordu.
 *
 * @param source - le contenu du fichier.
 * @returns la même source, commentaires blanchis.
 */
/** Le nom d'entité tapé, normalisé : PascalCase, suffixe `Entity` retiré. */
function entityPascalOf(entityName: string): string {
  return toPascalCase(entityName.replace(/[-_]?[Ee]ntity$/u, ""));
}

/**
 * Le fichier d'une entité de la cible — ou un refus qui NOMME celles qui
 * existent, avant toute écriture.
 *
 * Un import vers une entité absente laisserait un projet qui ne compile plus,
 * sur une erreur qui ne parle pas du scaffold. Partagé par les deux options
 * `--entity` (`create service`, `create controller --kind realtime`) : une
 * seule règle, un seul message.
 *
 * @param target - la cible résolue (app racine ou module).
 * @param entityPascal - le nom d'entité normalisé ({@link entityPascalOf}).
 * @param writer - l'écrivain (réel ou simulé).
 * @returns le chemin du fichier d'entité.
 * @throws Error Quand l'entité n'existe pas dans la cible.
 */
function requireTargetEntity(
  target: { dir: string; name: string },
  entityPascal: string,
  writer: ScaffoldWriter,
): string {
  const entityDir = path.join(target.dir, "nodefony", "entity");
  const entityFile = path.join(entityDir, `${entityPascal}.ts`);
  if (writer.exists(entityFile)) return entityFile;
  const known = writer.exists(entityDir)
    ? readdirSync(entityDir)
        .filter((f) => f.endsWith(".ts") && !f.endsWith(".schema.ts"))
        .map((f) => f.replace(/\.ts$/u, ""))
        .join(" · ")
    : "";
  throw new Error(
    `--entity : « ${entityPascal} » introuvable dans ${target.name} ` +
      `(entités de la cible : ${known || "aucune"})\n` +
      `  → nodefony create entity ${entityPascal} <champs…>`,
  );
}

/** Ce que `create controller --kind realtime --entity <E>` a résolu de l'entité. */
interface IEntityStream {
  /** Nom de l'entité (`Message`). */
  entityPascal: string;
  /** Préfixe du canal (`message`). */
  entityKebab: string;
  /** Nom d'instance du relais (`message` → `messageEventsRelay`). */
  entityCamel: string;
  /** Le canal (`message:events`). */
  channel: string;
  /** La constante qui le porte (`MESSAGE_EVENTS`). */
  channelConst: string;
  /** La classe du relais (`MessageEventsRelay`). */
  relayClass: string;
  /** Un identifiant d'exemple, écrit comme la clé l'attend (`42` ou `"42"`). */
  sampleId: string;
}

/**
 * Résout l'entité d'une socket `--entity` : l'entité, son service CRUD (dont le
 * relais écoute les événements), et le nom du relais à poser.
 *
 * Refuse AVANT écriture : entité absente, service absent (entité générée avec
 * `--no-service`), relais déjà posé — une seconde socket sur la même entité
 * s'abonne au même canal, elle n'a pas besoin d'un second relais, qui
 * publierait chaque écriture deux fois.
 *
 * @param target - la cible résolue (app racine ou module).
 * @param entityName - le nom d'entité tapé.
 * @param writer - l'écrivain (réel ou simulé).
 * @returns les noms que les gabarits `realtime-entity` consomment.
 * @throws Error Sur l'un des trois refus, avec le geste qui le lève.
 */
function resolveEntityStream(
  target: { dir: string; name: string },
  entityName: string,
  writer: ScaffoldWriter,
): IEntityStream {
  const entityPascal = entityPascalOf(entityName);
  const entityFile = requireTargetEntity(target, entityPascal, writer);
  const serviceDir = path.join(target.dir, "nodefony", "service");
  const serviceFile = path.join(serviceDir, `${entityPascal}Service.ts`);
  const getter = `get${entityPascal}Service`;
  if (
    !writer.exists(serviceFile) ||
    !new RegExp(`export\\s+function\\s+${getter}\\b`, "u").test(
      writer.read(serviceFile),
    )
  ) {
    throw new Error(
      `--entity : ${entityPascal}Service introuvable dans ${target.name} ` +
        `(nodefony/service/${entityPascal}Service.ts, avec ${getter}()) — ` +
        `la socket relaie les écritures de CE service.\n` +
        `  → nodefony create service ${entityPascal} --entity ${entityPascal}`,
    );
  }
  const relayClass = `${entityPascal}EventsRelay`;
  const entityKebab = toKebabCase(entityPascal);
  const channel = `${entityKebab}:events`;
  if (writer.exists(path.join(serviceDir, `${relayClass}.ts`))) {
    throw new Error(
      `${relayClass} existe déjà dans ${target.name} — les écritures de ` +
        `${entityPascal} sont déjà relayées sur ${channel}. Une seconde socket ` +
        `n'a pas besoin d'un second relais (il publierait tout deux fois) : ` +
        `déclare le canal sur ton controller avec @RealtimeChannel(${channel}).`,
    );
  }
  return {
    entityPascal,
    entityKebab,
    entityCamel: entityPascal.charAt(0).toLowerCase() + entityPascal.slice(1),
    channel,
    channelConst: `${entityKebab.replaceAll("-", "_").toUpperCase()}_EVENTS`,
    relayClass,
    sampleId:
      entityKeyIsSerial(writer.read(entityFile)) === true ? "42" : '"42"',
  };
}

/**
 * `create service <Nom> --entity <Entité>` — le service qui ACCÈDE aux données.
 *
 * Pourquoi une branche plutôt qu'un gabarit de plus : le patron d'accès aux
 * données existe déjà, c'est celui que `create entity` produit. Le recopier ici
 * en donnerait deux, qui divergeraient au premier réglage — chacun vert sur ses
 * propres tests. On rend donc LA MÊME couche, sous un autre nom de classe.
 *
 * Ce que ça répare, mesuré au banc : pour lire des données depuis un service,
 * un agent a lancé vingt commandes de recherche dans `node_modules` puis dans
 * les sources du framework, avant d'appeler le registre ORM à la main. Le
 * patron n'était visible nulle part dans une application — et on ne prend que
 * la voie qu'on a VUE.
 *
 * @param context - la cible résolue et les noms déjà normalisés par l'appelant.
 * @param entityName - le nom d'entité demandé, tel que tapé.
 * @param eta - le moteur de gabarits déjà construit.
 * @param packageRoot - la racine du paquet qui porte les gabarits.
 * @param writer - l'écrivain (réel ou simulé).
 * @returns les fichiers écrits et les notes à afficher.
 * @throws Error Quand l'entité, ses schémas ou l'ORM manquent — AVANT écriture.
 */
function runDataServiceScaffold(
  context: {
    projectRoot: string;
    target: { dir: string; name: string; kind: string };
    pascal: string;
    camel: string;
    nameClass: string;
  },
  entityName: string,
  eta: Eta,
  packageRoot: string,
  writer: ScaffoldWriter,
): IScaffoldResult {
  const { projectRoot, target, camel, nameClass } = context;
  // Même garde que `create entity`, et pour la même raison : la brique se
  // cherche dans l'APP autant que dans la cible — un module est un workspace
  // qui déclare les paquets Nodefony en peerDependencies, c'est l'app qui les
  // installe.
  const orm = resolveEntityOrm(
    declaredOrmDependencies(target.dir, writer),
    declaredOrmDependencies(projectRoot, writer),
    target.name,
    "--entity : ",
  );

  const entityPascal = entityPascalOf(entityName);
  const entityFile = requireTargetEntity(target, entityPascal, writer);
  const entityDir = path.dirname(entityFile);
  const schemaFile = path.join(entityDir, `${entityPascal}.schema.ts`);
  if (!writer.exists(schemaFile)) {
    // Le service valide ses entrées contre les schémas Zod de l'entité — c'est
    // ce qui fait profiter TOUS les transports de la même validation. Sans eux
    // le fichier rendu ne compilerait pas ; le dire, plutôt que de l'écrire.
    throw new Error(
      `--entity : ${entityPascal}.schema.ts introuvable à côté de ${entityPascal}.ts — ` +
        `le service valide ses entrées contre les schémas Zod de l'entité.\n` +
        `  → écris create${entityPascal}Schema et update${entityPascal}Schema, ou ` +
        `régénère l'entité par « nodefony create entity ${entityPascal} »`,
    );
  }

  const serviceFile = path.join(
    target.dir,
    "nodefony",
    "service",
    `${nameClass}.ts`,
  );
  if (writer.exists(serviceFile)) {
    throw new Error(
      `${nameClass} existe déjà dans ${target.name} — choisis un autre nom, ` +
        "ou édite le fichier existant",
    );
  }

  const connector =
    orm === "mongoose"
      ? MONGOOSE_CONNECTOR
      : (readConnectors(projectRoot, writer)[0]?.name ?? "default");
  const written: string[] = [];
  renderLayer(
    eta,
    path.join(packageRoot, "templates", "entity", "service"),
    target.dir,
    {
      // `pascal` reste l'ENTITÉ : c'est elle qui nomme la ligne, ses schémas et
      // son dépôt. Seule la classe porte le nom demandé.
      pascal: entityPascal,
      serviceClass: nameClass,
      serviceKey: `${camel}Service`,
      connector,
      ormModule: ORM_MODULE[orm],
    },
    written,
    writer,
    { __PASCAL__: context.pascal },
  );
  // Le test va AVEC le service, comme pour `create service` sans entité : c'est
  // le seul générateur qui en produisait un, et l'agent copie ce qu'il voit —
  // sans exemple, il écrit un test de bout en bout là où un test d'unité suffit.
  renderLayer(
    eta,
    path.join(packageRoot, "templates", "dataservice"),
    target.dir,
    {
      pascal: entityPascal,
      serviceClass: nameClass,
      kebab: toKebabCase(entityPascal),
    },
    written,
    writer,
    { __PASCAL__: context.pascal },
  );
  return {
    dest: target.dir,
    files: written.sort(),
    linked: [],
    notes: [
      `DATA get${nameClass}() construit le service au PREMIER usage — le connecteur ` +
        "ORM n'est ouvert qu'à la phase onBoot",
      `DATA le repository arrive par le CONSTRUCTEUR (AbstractCrudService) : ` +
        "le service se teste sans base, avec un dépôt en mémoire",
      `DATA import { get${nameClass} } from "./nodefony/service/${nameClass}"`,
    ],
  };
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/(^|[^:])\/\/[^\n]*/gu, "$1");
}

/**
 * Nom Nodefony déclaré par le premier `super("…", …)` d'un fichier — celui d'un
 * `Module` (`index.ts`) ou d'un `Service`.
 *
 * C'est la CLÉ du conteneur, et pour un module le préfixe de ses commandes CLI
 * (`<module>:<action>`). Elle ne se déduit ni du nom npm du paquet ni du nom de
 * la classe : les trois peuvent différer, et seule celle-ci existe au runtime.
 *
 * Lue sur le CODE seul : un `super("…")` cité dans un TSDoc pour documenter un
 * autre service faisait rendre la clé du voisin — la commande générée importait
 * alors une classe et résolvait l'instance d'une autre.
 *
 * @returns le nom déclaré, ou `null` si le fichier ne suit pas la forme attendue.
 */
function readNodefonyName(file: string, writer: ScaffoldWriter): string | null {
  try {
    return (
      /\bsuper\(\s*"([^"]+)"/u.exec(stripComments(writer.read(file)))?.[1] ??
      null
    );
  } catch {
    return null;
  }
}

/**
 * Nom Nodefony d'une cible : celui que son `index.ts` déclare
 * (`super("blog", …)`), sinon le nom npm sans sa portée (`@app/blog` → `blog`).
 *
 * Seule source du PRÉFIXE qu'un module donne à ce qu'on génère chez lui — ses
 * commandes (`blog:publish`), le chemin et le nom de sa porte MCP
 * (`/blog/mcp`, `blog-mcp`) : deux dérivations finiraient par diverger.
 */
function declaredModuleName(
  target: IScaffoldTarget,
  writer: ScaffoldWriter,
): string {
  return (
    readNodefonyName(path.join(target.dir, "index.ts"), writer) ??
    target.name.slice(target.name.lastIndexOf("/") + 1)
  );
}

/**
 * Première méthode d'un service qu'une commande peut appeler SANS argument.
 *
 * On cherche une méthode **publique** dont tous les paramètres sont facultatifs
 * (aucun, ou tous avec `?`/valeur par défaut) : c'est la seule forme dont on
 * puisse produire un appel qui compile à coup sûr. Le cycle de vie (`init`) et
 * le constructeur sont exclus — les appeler serait un contresens.
 *
 * ⚠️ Analyse TEXTUELLE, volontairement conservatrice : à la moindre signature
 * qu'on ne sait pas lire, on passe. Mieux vaut refuser `--service` que livrer un
 * appel qui ne compile pas.
 *
 * @returns le nom de la méthode, ou `null` si aucune ne convient.
 */
function findCallableMethod(source: string): string | null {
  // Méthode au premier niveau d'indentation d'une classe, non privée, non
  // statique, éventuellement `async`. Le corps ne nous intéresse pas.
  const re =
    /^ {2}(?:public\s+)?(?:async\s+)?([a-z][A-Za-z0-9_]*)\s*\(([^)]*)\)/gmu;
  for (const m of source.matchAll(re)) {
    const [, name = "", params = ""] = m;
    if (name === "constructor" || name === "init" || name === "if") {
      continue;
    }
    const args = params.trim();
    // Tous facultatifs ? Un `=` ou un `?` par paramètre — sinon l'appel généré
    // manquerait un argument requis.
    const callable =
      args === "" ||
      args
        .split(",")
        .every((p) => p.includes("=") || /\?\s*:/u.test(p) || p.trim() === "");
    if (callable) {
      return name;
    }
  }
  return null;
}

/**
 * L'expression qui construit un service de la cible À LA MAIN, dépendances
 * comprises — ce qu'écrit le test unitaire généré, où aucun conteneur ne résout
 * les `@Inject`.
 *
 * Récursive : un service injecté qui en injecte lui-même un autre se construit
 * `new B(module, new A(module))`. Écrire `new B(module)` — ce que faisait le
 * gabarit — rendait un test qui ne compile pas (TS2554) dès que la dépendance
 * avait la sienne.
 *
 * @param pascal - classe à construire.
 * @param services - services de la cible ({@link listTargetServices}).
 * @param seen - chaîne en cours, garde contre un cycle.
 * @returns l'expression et les classes à importer, ou `null` quand une
 *   dépendance n'appartient pas à la cible (ou forme un cycle).
 */
function serviceConstruction(
  pascal: string,
  services: ReadonlyArray<{ pascal: string; source: string }>,
  seen: ReadonlySet<string> = new Set(),
): { expr: string; classes: string[] } | null {
  const service = services.find((s) => s.pascal === pascal);
  if (service === undefined || seen.has(pascal)) return null;
  const chain = new Set(seen).add(pascal);
  const args = ["module"];
  const classes = [pascal];
  // Commentaires retirés : le gabarit de service MONTRE `@Inject("…")` dans son
  // TSDoc — lu tel quel, un service se croirait dépendant de lui-même.
  const code = service.source
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/\/\/.*$/gmu, "");
  for (const m of code.matchAll(/@Inject\(\s*["']([\w$]+)["']\s*\)/gu)) {
    const dep = m[1] ?? "";
    const built = serviceConstruction(dep, services, chain);
    if (built === null) return null;
    args.push(built.expr);
    for (const c of built.classes) if (!classes.includes(c)) classes.push(c);
  }
  return { expr: `new ${pascal}(${args.join(", ")})`, classes };
}

/**
 * Les services d'une cible : classe, clé de conteneur, source.
 *
 * Point UNIQUE qui sait où vivent les services et comment on les nomme —
 * `--service` de `create command` et `--inject` de `create service` en
 * dépendent tous deux. Deux façons de « trouver les services » divergeraient en
 * silence, chacune passant ses propres essais.
 *
 * Un fichier dont on ne sait pas lire le `super("…", …)` est ignoré : sans clé
 * de conteneur, il n'est atteignable par personne, donc il n'est pas un
 * candidat.
 */
function listTargetServices(
  targetDir: string,
  writer: ScaffoldWriter,
): Array<{ pascal: string; key: string; source: string }> {
  const dir = path.join(targetDir, "nodefony", "service");
  if (!writer.exists(dir)) {
    return [];
  }
  const found: Array<{ pascal: string; key: string; source: string }> = [];
  for (const entry of writer.listDir(dir)) {
    if (entry.isDirectory || !entry.name.endsWith("Service.ts")) {
      continue;
    }
    const file = path.join(dir, entry.name);
    const key = readNodefonyName(file, writer);
    if (key === null) {
      continue;
    }
    found.push({
      pascal: entry.name.replace(/\.ts$/u, ""),
      key,
      source: writer.read(file),
    });
  }
  return found;
}

/**
 * Service appelable de la cible : sa classe, sa clé de conteneur, sa méthode.
 *
 * ⚠️ La méthode est CHERCHÉE, pas supposée. Elle a longtemps été exigée par son
 * nom (`greet`, celui du gabarit) — or ce même gabarit dit « à remplacer par la
 * vôtre » : suivre le conseil cassait `--service`, sur un message qui réclamait
 * une méthode d'exemple. Un générateur ne doit pas exiger que son propre exemple
 * soit resté intact.
 *
 * ⚠️ **Le premier venu n'est une réponse que s'il est le SEUL.** Sans `wanted`,
 * cette fonction rendait le premier service de l'ordre du disque — donc le
 * premier alphabétiquement. Tant qu'une application n'avait qu'un service
 * d'exemple, le hasard tombait juste ; dès le deuxième, la commande générée
 * appelait un service que personne n'avait demandé, et rien ne le disait. Une
 * application réelle en a dix.
 *
 * @param targetDir - racine de la cible (app ou module).
 * @param writer - accès disque injecté.
 * @param wanted - nom du service voulu : classe (`ReportService`, `Report`) ou
 *   clé de conteneur (`report`). Omis, la cible ne doit en avoir qu'un.
 * @returns `{ pascal, key, method }`, ou `null` si la cible n'a aucun service
 *   dont une méthode soit appelable sans argument.
 * @throws Si `wanted` ne correspond à rien, ou si plusieurs services sont
 *   appelables et qu'aucun n'est désigné — dans les deux cas en NOMMANT les
 *   candidats : refuser en donnant le choix coûte un essai, produire un appel
 *   vers le mauvais service coûte un débogage.
 */
function findTargetService(
  targetDir: string,
  writer: ScaffoldWriter,
  wanted?: string,
): { pascal: string; key: string; method: string } | null {
  // Une seule passe, et l'objet final construit directement : la chaîne
  // map/filter/map recopiait `source` — le fichier ENTIER de chaque service —
  // dans un objet intermédiaire que le dernier maillon jetait aussitôt.
  const callables: Array<{ pascal: string; key: string; method: string }> = [];
  for (const { pascal, key, source } of listTargetServices(targetDir, writer)) {
    const method = findCallableMethod(source);
    if (method !== null) {
      callables.push({ pascal, key, method });
    }
  }
  if (callables.length === 0) {
    return null;
  }
  const names = callables
    .map((s) => `${s.pascal} (clé « ${s.key} »)`)
    .join(", ");
  if (wanted !== undefined) {
    const needle = wanted.toLowerCase().replace(/service$/u, "");
    const found = callables.find(
      (s) =>
        s.pascal.toLowerCase().replace(/service$/u, "") === needle ||
        s.key.toLowerCase() === wanted.toLowerCase(),
    );
    if (found === undefined) {
      throw new Error(
        `--service ${wanted} : aucun service de ce nom dans ${targetDir} — ` +
          `services appelables : ${names}`,
      );
    }
    return found;
  }
  if (callables.length > 1) {
    throw new Error(
      `--service : ${callables.length} services appelables, précise lequel ` +
        `(--service <Nom>) — ${names}`,
    );
  }
  return callables[0] ?? null;
}

/**
 * Câble `this.addCommand(<Classe>)` dans le constructeur du Module d'un
 * `index.ts` : ajoute l'import après le dernier import, insère l'appel juste
 * après le `super(…)` du constructeur.
 *
 * L'ancre est le `super(…)` et non l'accolade du constructeur : c'est la seule
 * ligne dont l'existence est GARANTIE (un `Module` doit appeler `super`), et
 * insérer après elle vaut pour un constructeur vide comme pour un constructeur
 * déjà rempli. Édition textuelle gardée, même contrat que
 * {@link wireDecoratorList} : toute ambiguïté = throw actionnable, jamais un
 * fichier corrompu.
 *
 * @throws si la classe y est déjà, si aucun import n'ancre l'insertion, ou si
 *   le `super(…)` du constructeur est introuvable (le message donne l'édition
 *   manuelle exacte).
 */
export function wireCommandCall(
  indexPath: string,
  className: string,
  importPath: string,
  writer: ScaffoldWriter,
): void {
  const source = writer.read(indexPath);
  const importLine = `import ${className} from "${importPath}";`;
  const callLine = `this.addCommand(${className});`;
  if (new RegExp(`\\b${className}\\b`, "u").test(source)) {
    throw new ScaffoldConflictError(
      `${className} est déjà référencé dans ${indexPath} — choisis un autre nom`,
      className,
    );
  }
  const importAt = lastImportEnd(source);
  if (importAt === undefined) {
    throw new Error(
      `aucun import trouvé dans ${indexPath} — ajoute à la main :\n` +
        `  ${importLine}\n  ${callLine} dans le constructeur`,
    );
  }
  const withImport =
    source.slice(0, importAt) + `\n${importLine}` + source.slice(importAt);
  // Pas de parenthèse imbriquée attendue dans un `super(nom, kernel, url, config)` :
  // si la forme est autre, on REFUSE plutôt que de deviner où finit l'appel.
  const superRe = /super\([^()]*\);/u;
  const match = superRe.exec(withImport);
  if (match?.index === undefined) {
    throw new Error(
      `super(…) du constructeur introuvable dans ${indexPath} — ajoute à la main :\n` +
        `  ${importLine}\n  ${callLine} après le super(…) du constructeur`,
    );
  }
  const lineStart = withImport.lastIndexOf("\n", match.index) + 1;
  const indent =
    /^[ \t]*/u.exec(withImport.slice(lineStart, match.index))?.[0] ?? "    ";
  const at = match.index + match[0].length;
  writer.write(
    indexPath,
    `${withImport.slice(0, at)}\n${indent}${callLine}${withImport.slice(at)}`,
  );
}

/**
 * Scaffold IN-PROJECT d'une commande CLI : rend la classe dans
 * `<cible>/nodefony/command/` puis la câble dans le constructeur du Module
 * cible (`this.addCommand(…)`).
 *
 * Le nom complet est DÉRIVÉ : `<module>:<action>`, où le module est celui que
 * l'`index.ts` de la cible déclare (`super("blog", …)`) — pas le nom npm du
 * paquet, qui peut différer. Écrire le préfixe soi-même est toléré (il est
 * strippé), jamais exigé.
 *
 * @throws hors projet, cible inconnue (le message liste les cibles), action
 *   vide, phase inconnue, `--service` sans service appelable, ou wiring
 *   impossible (actionnable).
 */
function runCommandScaffold(
  request: IScaffoldRequest,
  answers: TScaffoldAnswers,
  packageRoot: string,
  writer: ScaffoldWriter,
): IScaffoldResult {
  const projectRoot = findProjectRoot(request.dir, (file) =>
    writer.exists(file),
  );
  if (!projectRoot) {
    throw new Error(
      "aucun projet Nodefony ici (nodefony.config.ts introuvable en remontant) — " +
        "lance la commande depuis une app (créée par `nodefony create app`)",
    );
  }
  const moduleName = String(answers.module ?? "");
  const target = resolveScaffoldTarget(projectRoot, moduleName, writer);
  const indexPath = path.join(target.dir, "index.ts");
  const prefix = declaredModuleName(target, writer);
  // L'action seule suffit — mais `create command blog:publish` est le réflexe
  // naturel de qui lit `nodefony blog:publish` dans l'aide. On strippe le
  // préfixe redondant au lieu de refuser (même tolérance que le suffixe
  // `Controller` de `create controller`).
  let action = String(answers.name).trim().toLowerCase();
  if (action === prefix) {
    // Nommer la commande d'après son module (`create command blog` dans `blog`)
    // est une confusion, pas une intention : `blog:blog` n'est la commande de
    // personne. On dit ce qui manque plutôt que de la produire.
    action = "";
  } else if (action.startsWith(`${prefix}:`)) {
    action = action.slice(prefix.length + 1);
  }
  if (action === "") {
    throw new Error(
      `action requise (le préfixe « ${prefix} » est ajouté seul) — ` +
        `ex : nodefony create command publish${moduleName ? ` --module ${moduleName}` : ""}`,
    );
  }
  // La phase est un `choice` de la spec : `resolveAnswers` a déjà refusé une
  // valeur hors liste — inutile de la revalider ici.
  const phase = String(answers.phase) as TCommandPhaseChoice;
  const commandName = `${prefix}:${action}`;
  const nameClass = `${toPascalCase(action.replaceAll(":", "-"))}Command`;
  const serviceName = String(answers.serviceName ?? "").trim();
  const service =
    answers.service === true
      ? findTargetService(
          target.dir,
          writer,
          serviceName === "" ? undefined : serviceName,
        )
      : null;
  if (answers.service === true && service === null) {
    throw new Error(
      `--service : aucun service appelable dans ${target.name} ` +
        `(attendu : nodefony/service/*Service.ts exposant une méthode publique ` +
        `sans argument obligatoire) — relance sans --service`,
    );
  }
  const eta = new Eta(ETA_OPTIONS);
  const written: string[] = [];
  renderLayer(
    eta,
    path.join(packageRoot, "templates", "command"),
    target.dir,
    {
      nameClass,
      commandName,
      phase,
      description:
        String(answers.description) || `Commande ${commandName} de ${prefix}`,
      service,
      readState: answers.readState === true,
    },
    written,
    writer,
    { __NAME__: nameClass },
  );
  wireCommandCall(
    indexPath,
    nameClass,
    `./nodefony/command/${nameClass}`,
    writer,
  );
  written.push("index.ts");
  return {
    dest: target.dir,
    files: written.sort(),
    linked: [],
    notes: [
      `CLI  nodefony ${commandName} [who] [-j]  (phase ${phase})`,
      `visible dans \`nodefony --help\` une fois le module construit`,
      answers.readState === true
        ? `servie EN DIRECT dans l'invite de \`nodefony development\` (readState, lecture seule)`
        : `lecture seule ? --read-state la sert en direct dans l'invite de \`nodefony development\``,
    ],
  };
}

/** Le paquet sans lequel un gabarit de courriel n'est lu par personne. */
export const NOTIFICATION_PACKAGE = "@nodefony/notification";

/**
 * Dossier d'une famille de courriel dans le paquet `nodefony` — la SOURCE que
 * le dépôt compose et contrôle (`@nodefony/notification`,
 * `tests/scaffoldEmails.test.ts`), et que le générateur copie telle quelle.
 *
 * @param packageRoot - racine du paquet `nodefony`.
 * @param kind - la famille.
 * @returns le chemin natif du dossier.
 */
export function notificationKindDir(
  packageRoot: string,
  kind: TNotificationKindChoice,
): string {
  return path.join(packageRoot, "templates", "notification", "emails", kind);
}

/**
 * Les langues d'une famille, lues sur ses fichiers de sujet
 * (`<langue>.subject.eta`) — jamais une liste écrite à côté, qui divergerait
 * au premier gabarit traduit de plus.
 *
 * @param files - noms des fichiers du dossier de la famille.
 * @returns les langues, triées.
 */
export function notificationLocales(files: readonly string[]): string[] {
  const locales: string[] = [];
  for (const file of files) {
    const suffix = ".subject.eta";
    if (file.endsWith(suffix)) locales.push(file.slice(0, -suffix.length));
  }
  return locales.sort();
}

/**
 * Scaffold IN-PROJECT d'un gabarit de courriel : copie la famille choisie dans
 * `<cible>/nodefony/notifications/<nom>/` (sujet, texte et HTML par langue,
 * données d'aperçu `preview.json`) et rend son test, qui compose chaque langue
 * et la passe au contrôle hors ligne des messageries.
 *
 * Les fichiers d'une famille sont COPIÉS, jamais rendus : ce sont déjà des
 * gabarits Eta, que le moteur du générateur interpréterait — et refuserait
 * ensuite pour leurs balises restantes. Copiés tels quels, ils sont aussi
 * exactement ceux que le dépôt compose et contrôle.
 *
 * @throws hors projet, cible inconnue, `@nodefony/notification` absent de
 *   l'application, ou gabarit déjà présent sans `--force`.
 */
function runNotificationScaffold(
  request: IScaffoldRequest,
  answers: TScaffoldAnswers,
  packageRoot: string,
  writer: ScaffoldWriter,
): IScaffoldResult {
  const projectRoot = findProjectRoot(request.dir, (file) =>
    writer.exists(file),
  );
  if (!projectRoot) {
    throw new Error(
      "aucun projet Nodefony ici (nodefony.config.ts introuvable en remontant) — " +
        "lance la commande depuis une app (créée par `nodefony create app`)",
    );
  }
  const moduleName = String(answers.module ?? "");
  const target = resolveScaffoldTarget(projectRoot, moduleName, writer);
  // Même règle que les autres briques : la dépendance se juge dans
  // l'APPLICATION, qui l'installe et charge le module — un module local la
  // déclare au mieux en pair. Sans elle, le gabarit ne serait lu par rien et
  // son test n'importerait pas.
  if (!readAppDependencyNames(projectRoot, writer).has(NOTIFICATION_PACKAGE)) {
    throw new Error(
      `${NOTIFICATION_PACKAGE} absent de l'application — installe-le ` +
        `(npm install ${NOTIFICATION_PACKAGE}), puis déclare-le dans les ` +
        `modules de nodefony.config.ts : use("${NOTIFICATION_PACKAGE}", { … })`,
    );
  }
  const name = String(answers.name).trim();
  if (name === "") {
    throw new Error(
      "nom du gabarit requis — ex : nodefony create notification welcome",
    );
  }
  // La famille est un `choice` de la spec : `resolveAnswers` a déjà refusé une
  // valeur hors liste. Sans `--kind`, un nom qui EST une famille la désigne :
  // `create notification receipt` poserait sinon un courriel de bienvenue
  // (le défaut) sous le nom d'un reçu.
  const kind =
    (request.answers.kind === undefined
      ? NOTIFICATION_KIND_CHOICES.find((choice) => choice === name)
      : undefined) ??
    NOTIFICATION_KIND_CHOICES.find((choice) => choice === answers.kind) ??
    NOTIFICATION_KIND_CHOICES[0];
  const destRel = path.join("nodefony", "notifications", name);
  const destDir = path.join(target.dir, destRel);
  if (writer.exists(destDir) && !request.force) {
    throw new ScaffoldConflictError(
      `le gabarit « ${name} » existe déjà (${destDir}) — choisis un autre nom, ou --force pour l'écraser`,
      name,
    );
  }
  const sourceDir = notificationKindDir(packageRoot, kind);
  const files = readdirSync(sourceDir).sort();
  const written: string[] = [];
  for (const file of files) {
    const rel = path.join(destRel, file);
    writer.write(
      path.join(target.dir, rel),
      readFileSync(path.join(sourceDir, file), "utf8"),
    );
    written.push(rel);
  }
  // Un gabarit de module se nomme `module:nom` : c'est sous ce nom que
  // l'envoi, l'aperçu et le contrôle le désignent.
  const ref =
    target.kind === "module"
      ? `${declaredModuleName(target, writer)}:${name}`
      : name;
  const pascal = toPascalCase(name);
  const locales = notificationLocales(files);
  const promotional = NOTIFICATION_PROMOTIONAL_KINDS.has(kind);
  const eta = new Eta(ETA_OPTIONS);
  renderTemplateFile(
    eta,
    path.join(
      packageRoot,
      "templates",
      "notification",
      "tests",
      "__PASCAL__Notification.test.ts.tpl",
    ),
    target.dir,
    path.join("tests", `${pascal}Notification.test.ts`),
    { name, ref, kind, locales, promotional },
    written,
    writer,
  );
  const purpose = promotional
    ? `, purpose: "promotional", topic: "${name}"`
    : "";
  return {
    dest: target.dir,
    files: written.sort(),
    linked: [],
    notes: [
      `envoi    await this.notifications.sendTemplate("mail", "${ref}", { to }, { locale, data${purpose} })`,
      `aperçu   /nodefony/notification/preview/${ref}?locale=${locales[0] ?? "en"} (en développement)`,
      // Sans `--data`, la commande prend `preview.json` : l'essai part tel que
      // l'aperçu le montre, sans recopier les données en JSON.
      `essai    npx nodefony notification:send --to <adresse> --template ${ref} --locale ${locales[0] ?? "en"} (exige NF_NOTIFICATION_MAIL_URL)`,
      `données  ${path.join(destRel, "preview.json")} — les valeurs que le gabarit lit, à remplacer par les vôtres`,
      promotional
        ? "nature   publicité : un clic désinscrit (lien `unsubscribeUrl` fourni au gabarit) — exige `unsubscribe.secret` et une base"
        : "nature   service : part toujours, aucune désinscription",
    ],
  };
}

/**
 * Valeur d'exemple d'un champ — VALIDE au regard du schéma de l'entité.
 *
 * Un échantillon n'est pas une décoration : les tests générés s'en servent pour
 * insérer, et la documentation pour montrer un appel qui marche. S'il viole le
 * schéma, l'entité naît avec un test rouge, et la première impression du
 * générateur est qu'il produit du code cassé.
 *
 * Ce piège s'est présenté trois fois, sur trois types ajoutés à trois moments
 * différents — l'énumération, puis le décimal et le caractère fixe. Chaque fois,
 * la valeur générique `nom-1` passait à côté d'une contrainte que le schéma, lui,
 * faisait respecter. D'où cette fonction unique : tout type qui restreint ses
 * valeurs doit dire ici ce qu'il accepte, sinon rien ne le rappellera.
 *
 * @param field - le champ à illustrer.
 * @param id - stratégie de clé primaire (une référence vers une clé numérique
 *   attend un nombre, pas une chaîne).
 * @returns `fixed` pour le JSON de la documentation, `expr` pour la fabrique
 *   paramétrée des tests (une expression TypeScript où `n` varie).
 */
/**
 * Le filtre sur lequel le test généré peut prouver qu'un filtre FILTRE — ou
 * `null` si aucun champ ne s'y prête.
 *
 * Prouver un refus (`?actf=x` → 400) et prouver un filtre sont deux choses
 * différentes, et la seconde exige une ligne qui NE matche PAS. Sans elle,
 * l'assertion « toutes les lignes rendues portent la valeur demandée » reste
 * vraie quand le filtre est ignoré : tous les échantillons d'un booléen valent
 * `true`, ceux d'une énumération valent sa première valeur ({@link sampleValue}).
 * Le test serait vert sur un filtre débranché — exactement le défaut qu'il est
 * censé attraper.
 *
 * D'où les deux seules natures retenues, celles qui offrent un contraire sûr et
 * gratuit. Une clé étrangère en est écartée : poser une seconde valeur
 * demanderait de créer l'entité visée, et le test parlerait d'autre chose.
 *
 * Deux écritures de chaque valeur, et ce n'est pas une redondance : `match` part
 * dans l'URL (`?publie=true` — tout y est du texte), `matchJson` est la
 * littérale TypeScript posée dans le corps envoyé (`publie: true`, un booléen —
 * `"true"` y serait refusé par le schéma).
 *
 * @param fields - les champs déclarés de l'entité.
 * @returns le nom du filtre et ses deux valeurs sous les deux écritures, ou
 *   `null` si l'entité n'a aucun champ éprouvable.
 */
export function filterProbe(fields: readonly IEntityField[]): {
  name: string;
  match: string;
  matchJson: string;
  other: string;
  otherJson: string;
} | null {
  for (const f of fields) {
    // Un champ nullable n'est pas posé par l'échantillon : la ligne témoin
    // devrait le fabriquer, ce qui sort du périmètre de cette sonde.
    if (f.nullable) continue;
    if (f.type === "bool") {
      return {
        name: f.name,
        match: "true",
        matchJson: "true",
        other: "false",
        otherJson: "false",
      };
    }
    const [a, b] = f.type === "enum" ? (f.values ?? []) : [];
    if (a !== undefined && b !== undefined) {
      return {
        name: f.name,
        match: a,
        matchJson: toCodeLiteral(a),
        other: b,
        otherJson: toCodeLiteral(b),
      };
    }
  }
  return null;
}

/**
 * Le filtre sur lequel une valeur MAL FORMÉE existe, et de quoi la fabriquer —
 * ou `null` si aucun filtre de l'entité ne peut en refuser une.
 *
 * Toutes les natures ne refusent pas : un filtre `"string"` accepte n'importe
 * quelle chaîne, par construction — un identifiant (`"uuid"`, `"objectId"`),
 * lui, refuse ce qui n'en a pas la forme. Le test généré visait pourtant le PREMIER
 * filtre déclaré quel qu'il soit, et attendait un `400` — sur une entité dont
 * le seul filtre est une clé étrangère à identifiant textuel
 * (`author:ref:Author` avec des `uuid`), il exigeait donc le refus d'une valeur
 * parfaitement valide, et échouait sur le générateur au lieu de l'éprouver.
 *
 * @param filters - le vocabulaire de filtre déjà calculé (nom → littérale de sa
 *   nature, telle qu'elle sera écrite dans le gabarit).
 * @returns le nom du filtre et une valeur qu'il doit refuser, ou `null`.
 */
export function malformedProbe(
  filters: readonly { name: string; def: string }[],
): { name: string; value: string } | null {
  for (const f of filters) {
    if (f.def === '"boolean"') return { name: f.name, value: "oui" };
    if (f.def === '"int"') return { name: f.name, value: "abc" };
    if (f.def === '"uuid"' || f.def === '"objectId"') {
      return { name: f.name, value: "pas-un-identifiant" };
    }
    // Une énumération est rendue comme un tableau littéral : son domaine EST
    // son allowlist, donc tout ce qui n'y figure pas est refusé.
    if (f.def.startsWith("[")) {
      return { name: f.name, value: "valeur-hors-domaine" };
    }
  }
  return null;
}

/**
 * Un corps JSON que le schéma d'entrée d'une entité REFUSE, ou `null` si aucun
 * ne l'est (une entité faite uniquement de `json`, qui accepte tout).
 *
 * `{}` quand un champ est obligatoire sans défaut ; sinon, le premier champ
 * reçoit une valeur du MAUVAIS type — c'est toujours le contrat qui refuse,
 * jamais une particularité du moteur.
 *
 * @param fields - champs de l'entité.
 * @returns le corps, sérialisé, ou `null`.
 */
export function invalidBodyOf(fields: readonly IEntityField[]): string | null {
  if (fields.some((f) => !f.nullable && f.defaultValue === undefined)) {
    return "{}";
  }
  for (const f of fields) {
    if (f.type === "json") continue;
    const wrong =
      f.type === "int" || f.type === "float"
        ? "abc"
        : f.type === "bool"
          ? "oui"
          : f.type === "date"
            ? "pas-une-date"
            : 12345;
    return toCodeLiteral({ [f.name]: wrong });
  }
  return null;
}

/** Clés qu'un client tenterait pour s'auto-promouvoir, par ordre de vraisemblance. */
const PROMOTION_KEYS = ["role", "roles", "admin", "isAdmin", "isSuperAdmin"];

/**
 * La clé que le test généré « anti-promotion » envoie comme champ INCONNU, en
 * attendant que le contrat d'entrée la retire.
 *
 * Jamais un champ déclaré de l'entité : `role:enum(member,moderator)` recevait
 * `role: "admin"`, valeur hors énumération — `parse` levait au lieu de retirer,
 * et le test naissait rouge.
 *
 * @param fields - champs de l'entité.
 * @returns la première clé de promotion libre, ou une clé synthétique si toutes sont prises.
 */
export function promotionKeyOf(fields: readonly IEntityField[]): string {
  const names = new Set(fields.map((f) => f.name));
  return (
    PROMOTION_KEYS.find((k) => !names.has(k)) ?? "__nodefonyUnknownPromotion"
  );
}

export function sampleValue(
  field: IEntityField,
  id: TEntityIdKind,
): { fixed: unknown; expr: string } {
  const { name, type } = field;
  if (type === "int" || type === "float") return { fixed: 1, expr: "n" };
  if (type === "bool") return { fixed: true, expr: "true" };
  if (type === "json") return { fixed: {}, expr: "{}" };
  if (type === "date") {
    return { fixed: "2026-01-01T00:00:00.000Z", expr: "new Date()" };
  }
  if (type === "enum") {
    // Une énumération n'accepte que ses propres valeurs. Le défaut déclaré
    // d'abord, sinon la première — jamais une valeur inventée.
    const value = field.defaultValue ?? field.values?.[0] ?? "";
    return { fixed: value, expr: toCodeLiteral(value) };
  }
  // Un identifiant bien formé — jamais `nom-1`. Deux raisons distinctes le
  // réclament, et la seconde ne se voit QUE sur un moteur qui distingue les
  // types : le schéma Zod exige la forme (`z.uuid()`), et la COLONNE
  // est de type `uuid` en PostgreSQL. En SQLite, un `uuid` et un texte sont la
  // même chose — d'où un échantillon textuel qui passait ici et faisait rendre
  // 500 à la ressource ailleurs (« invalid input syntax for type uuid »).
  const echantillonUuid = (): { fixed: unknown; expr: string } => ({
    fixed: `00000000-0000-4000-8000-${"1".padStart(12, "0")}`,
    expr: `\`00000000-0000-4000-8000-\${String(n).padStart(12, "0")}\``,
  });
  if (type === "ref") {
    // Une référence vers une clé auto-incrémentée est un NOMBRE : le schéma la
    // valide comme tel, une chaîne y serait refusée. Sinon la colonne porte le
    // type de la clé visée — un `uuid` ({@link foreignKeyColumn}).
    return refTargetsSerial(field, id)
      ? { fixed: 1, expr: "n" }
      : echantillonUuid();
  }
  if (type === "uuid") {
    return echantillonUuid();
  }
  if (type === "decimal") {
    // Le schéma impose une écriture décimale : `nom-1` la viole. Et il la borne
    // à la précision déclarée : la partie entière tourne donc dans ce qu'elle
    // permet — les tests tirent `n` jusqu'à six chiffres, qu'un `decimal(4,2)`
    // refuserait.
    if (field.precision === undefined) {
      return { fixed: "12.34", expr: "`${n}.50`" };
    }
    const scale = field.scale ?? 0;
    const whole = Math.max(1, field.precision - scale);
    const fraction = scale > 0 ? `.${"5".padEnd(scale, "0")}` : "";
    return {
      fixed: whole >= 2 && scale >= 2 ? "12.34" : `1${fraction}`,
      expr: `\`\${n % ${10 ** whole}}${fraction}\``,
    };
  }
  if (type === "char") {
    // Longueur EXACTE : ni plus, ni moins. On répète un caractère, et la
    // variation se loge dans les derniers rangs quand la place le permet.
    const size = field.length ?? 1;
    const fixed = "A".repeat(size);
    return {
      fixed,
      expr: `String(n).padStart(${size}, "A").slice(-${size})`,
    };
  }
  // `string` bornée : le libellé habituel, tronqué à la longueur permise — un
  // nom de champ long dépasserait une petite colonne, et le schéma le refuserait.
  const max = field.length;
  if (type === "string" && max !== undefined) {
    return {
      fixed: `${name}-1`.slice(0, max),
      expr: `\`${name}-\${n}\`.slice(0, ${max})`,
    };
  }
  return { fixed: `${name}-1`, expr: `\`${name}-\${n}\`` };
}

/** Pluriel simple, suffisant pour un nom de table (`Post` → `posts`, `Story` → `stories`). */
function pluralize(word: string): string {
  if (/[^aeiou]y$/u.test(word)) return `${word.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/u.test(word)) return `${word}es`;
  return `${word}s`;
}

/**
 * `BlogPost` → `blog_posts` — nom de table SQL par DÉFAUT.
 *
 * Par défaut seulement : `--table` impose un nom littéral, seul moyen d'épouser une
 * table qui existe déjà (`website`, `session`) — la pluralisation ne se devine pas à
 * l'envers, et une table réelle ne demande la permission à personne.
 *
 * La casse vient de {@link toSnakeCase}, la même que celle des colonnes : deux
 * grammaires auraient fini par diverger sur un nom composé.
 */
function tableName(pascal: string): string {
  return pluralize(toSnakeCase(pascal));
}

/**
 * Identifiant SQL acceptable — minuscules, chiffres, tiret bas.
 *
 * Volontairement plus strict que ce que les moteurs tolèrent entre guillemets : un
 * nom qui exige d'être cité voyage mal d'un dialecte à l'autre, et le générateur
 * l'écrirait sans les guillemets qui le sauvent.
 */
const SQL_NAME_RE = /^[a-z_][a-z0-9_]*$/u;

/** Refuse un identifiant SQL AVANT toute écriture, en nommant ce qui est attendu. */
function assertSqlName(value: string, option: string): string {
  if (!SQL_NAME_RE.test(value)) {
    throw new Error(
      `${option} invalide « ${value} » — un identifiant SQL commence par une lettre ` +
        `minuscule ou « _ », puis minuscules, chiffres et « _ » (ex : website_id)`,
    );
  }
  return value;
}

/**
 * Dialecte SQL du connecteur visé — **l'infra déclarée d'abord**, le fichier ensuite.
 *
 * L'ordre n'est pas un détail de confort : c'est celui du RUNTIME. Une
 * application déclare sa base par URL (`NF_DATABASE_URL`, modèle « infra
 * déclarée » — docker, conteneur, CI, production), et `nodefony.config.ts` ne
 * porte alors aucun dialecte. Le scaffold, qui ne lisait que le fichier,
 * retombait sur `sqlite` et générait du Drizzle SQLite pour une application qui
 * tourne sur PostgreSQL. Le DDL de développement créait ensuite les colonnes
 * telles quelles : chaînes bornées devenues `text`, identifiants `uuid` devenus
 * `text` — et là c'est structurel, PostgreSQL refuse `text = uuid`, donc toute
 * jointure écrite ensuite échoue.
 *
 * Mesuré sur un schéma réel (banc de schéma, umami) : **18 identifiants
 * dégradés et 32 longueurs perdues** sur 83 colonnes, sans un mot.
 *
 * La déduction depuis l'URL n'est pas réécrite ici : {@link resolveInfra} en est
 * la source unique, la même que celle qu'exécute le kernel. Un scaffold qui
 * dériverait son propre scheme divergerait au premier alias ajouté.
 *
 * Le fichier reste consulté ensuite : un connecteur qui déclare explicitement
 * son dialecte l'emporte sur un défaut, et une app multi-connecteurs n'a pas
 * qu'une base.
 */
function detectDialect(
  projectRoot: string,
  writer: ScaffoldWriter,
  connector = "default",
): TEntityDialect {
  const connectors = readConnectors(projectRoot, writer);
  const found = connectors.find((c) => c.name === connector);
  // Un dialecte ÉCRIT dans la configuration est une intention explicite : elle
  // prime. C'est l'ABSENCE de déclaration qui doit interroger l'environnement,
  // et non l'inverse.
  if (found && declaresDialect(projectRoot, writer, connector)) {
    return found.dialect;
  }
  const declared = infraDialect(projectRoot);
  if (declared) return declared;
  if (found) return found.dialect;
  // Connecteur inconnu du fichier de configuration : on garde le repli
  // historique plutôt que d'échouer — le scaffold ANNONCE le dialecte retenu,
  // donc une déduction fausse se voit tout de suite au lieu de produire une
  // table du mauvais moteur en silence.
  return connectors[0]?.dialect ?? "sqlite";
}

/**
 * Le dialecte du connecteur est-il ÉCRIT dans `nodefony.config.ts` ?
 *
 * {@link readConnectors} ne peut pas répondre : il rend `sqlite` aussi bien pour
 * un `dialect: "sqlite"` assumé que pour une absence de déclaration. Distinguer
 * les deux est tout l'enjeu — sans cela, l'infra déclarée ne pourrait jamais
 * s'appliquer, puisqu'un défaut lui ressemblerait toujours à un choix.
 */
function declaresDialect(
  projectRoot: string,
  writer: ScaffoldWriter,
  connector: string,
): boolean {
  const configPath = manifestFileWith(
    projectRoot,
    writer,
    /\bconnectors\s*:\s*\{/u,
  );
  if (!writer.exists(configPath)) return false;
  // Le CODE, pas le texte brut : un exemple commenté satisfaisait la regex.
  const block = extractBlock(
    withoutComments(writer.read(configPath)),
    "connectors",
  );
  if (block === null) return false;
  const entry = /(\w+)\s*:\s*\{([^{}]*)\}/gu;
  let match: RegExpExecArray | null;
  while ((match = entry.exec(block)) !== null) {
    if (match[1] !== connector) continue;
    return /dialect\s*:\s*["'](\w+)["']/u.test(match[2] ?? "");
  }
  return false;
}

/**
 * Base de l'infra DÉCLARÉE du projet, `.env` compris.
 *
 * `process.env` seul ne suffit pas : une URL posée dans `.env` (le cas nominal
 * en développement — le fichier est gitignoré, c'est là qu'on met sa base)
 * n'est pas dans l'environnement du terminal qui lance le scaffold. On emprunte
 * donc les fichiers au runtime ({@link envFileOrder}) plutôt que de recopier
 * leur nom.
 *
 * @returns la base résolue par {@link resolveInfra}, ou `null` si aucune n'est
 *   déclarée (ou si son URL n'est pas supportée).
 */
function declaredDatabase(
  projectRoot: string,
): ReturnType<typeof resolveInfra>["database"] | null {
  const env: Record<string, string | undefined> = {};
  try {
    // `envFileOrder` rend des NOMS, pas des chemins.
    for (const name of envFileOrder()) {
      const file = path.join(projectRoot, name);
      if (!existsSync(file)) continue;
      for (const line of readFileSync(file, "utf8").split("\n")) {
        const m =
          /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/u.exec(line);
        if (!m?.[1]) continue;
        // Le premier fichier qui pose une clé la garde.
        env[m[1]] ??= m[2]?.trim().replace(/^["']|["']$/gu, "");
      }
    }
  } catch {
    /* fichier illisible — l'environnement du process reste consultable */
  }
  try {
    // Le shell l'emporte sur les fichiers, comme au runtime.
    return resolveInfra({ ...env, ...process.env }).database ?? null;
  } catch {
    // URL non supportée : ce n'est pas au scaffold de rendre ce verdict — le
    // boot le fera, avec le bon message.
    return null;
  }
}

/**
 * Dialecte SQL de l'infra déclarée — `null` si aucune base, ou si elle n'est
 * pas SQL (une base mongo ne dicte aucun dialecte à `create entity`).
 */
function infraDialect(projectRoot: string): TEntityDialect | null {
  const dialect = declaredDatabase(projectRoot)?.dialect;
  return dialect && (ENTITY_DIALECTS as readonly string[]).includes(dialect)
    ? dialect
    : null;
}

/**
 * Contenu de l'objet qui suit `<clé>:`, borné par son accolade APPARIÉE.
 *
 * Sans appariement, une expression régulière lâche continue de trouver des
 * entrées bien après la fin du bloc visé — elle ramasserait alors tout le reste
 * du fichier de configuration.
 *
 * @returns le corps du bloc (accolades exclues), ou `null` si la clé est absente.
 */
function extractBlock(source: string, key: string): string | null {
  const at = source.indexOf(key);
  if (at < 0) return null;
  const open = source.indexOf("{", at);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  return null;
}

/** Un connecteur de base de données, tel que déclaré dans la configuration. */
/** Connecteur SQL lu dans `nodefony.config.ts` — le seul que {@link readConnectors} connaisse. */
interface ISqlScaffoldConnector extends IScaffoldConnector {
  dialect: TEntityDialect;
}

export interface IScaffoldConnector {
  /** Nom sous lequel les entités le désignent (`default`, `analytics`…). */
  name: string;
  /**
   * Moteur visé — décide des types générés. `mongodb` pour le connecteur de
   * `@nodefony/mongoose` : une entité document, pas une table.
   */
  dialect: TEntityDialect | "mongodb";
  /**
   * Qui fabrique le schéma de ce connecteur, quand l'application l'ÉCRIT.
   *
   * `undefined` = la configuration ne le dit pas, et le mode sera résolu au
   * démarrage depuis l'environnement (développement → `auto`, le reste →
   * `none`). Le scaffold ne le devine pas : il ne sait pas dans quel mode
   * l'application tournera, et affirmer « créée au prochain boot » à qui a
   * écrit `none` serait faux.
   */
  ddl?: string;
}

/**
 * Connecteurs déclarés par l'application, lus SANS démarrer le noyau.
 *
 * Lecture TEXTUELLE assumée : `nodefony.config.ts` est du TypeScript, et
 * l'exécuter pour lire une clé coûterait un boot complet. On isole donc le bloc
 * `connectors: { … }` puis chaque entrée `<nom>: { … dialect: "…" }`.
 *
 * Pourquoi ne pas se contenter de chercher le premier `dialect:` du fichier :
 * une application qui déclare deux connecteurs de moteurs différents ferait
 * générer TOUTES ses entités dans le dialecte du premier, sans un mot.
 *
 * @param projectRoot - racine du projet (là où vit `nodefony.config.ts`).
 * @param writer - accès fichiers transactionnel du scaffold.
 * @returns les connecteurs trouvés, dans l'ordre de déclaration (vide si aucun).
 */
function readConnectors(
  projectRoot: string,
  writer: ScaffoldWriter,
): ISqlScaffoldConnector[] {
  const configPath = manifestFileWith(
    projectRoot,
    writer,
    /\bconnectors\s*:\s*\{/u,
  );
  if (!writer.exists(configPath)) return [];
  // Le CODE, pas le texte brut : le scaffold de ce dépôt lisait un connecteur
  // nommé `options`, tiré d'un exemple mongoose commenté.
  const source = withoutComments(writer.read(configPath));
  const asDialect = (value: string | undefined): TEntityDialect =>
    (ENTITY_DIALECTS as readonly string[]).includes(value ?? "")
      ? (value as TEntityDialect)
      : "sqlite";

  const connectors: ISqlScaffoldConnector[] = [];
  const block = extractBlock(source, "connectors");
  if (block !== null) {
    // On s'appuie sur la forme `<nom>: { … dialect: "x" }` DANS le bloc, borné
    // par son accolade appariée. Une analyse syntaxique complète du TypeScript
    // n'est pas le métier d'un scaffold — et le dialecte retenu est annoncé.
    const entry = /(\w+)\s*:\s*\{([^{}]*)\}/gu;
    let match: RegExpExecArray | null;
    while ((match = entry.exec(block)) !== null) {
      const [, name, body = ""] = match;
      if (!name) continue;
      const ddl = /ddl\s*:\s*["'](\w+)["']/u.exec(body)?.[1];
      connectors.push({
        name,
        dialect: asDialect(/dialect\s*:\s*["'](\w+)["']/u.exec(body)?.[1]),
        ...(ddl !== undefined ? { ddl } : {}),
      });
    }
  }
  if (connectors.length > 0) return connectors;
  // Aucun connecteur déclaré : le module ORM en fournit un, nommé `default`.
  // On expose CELUI-LÀ plutôt qu'une liste vide — c'est celui que l'application
  // utilise réellement, et une liste vide ferait croire qu'il n'y a rien à choisir.
  return [
    {
      name: "default",
      dialect: asDialect(/dialect\s*:\s*["'](\w+)["']/u.exec(source)?.[1]),
    },
  ];
}

/**
 * Dossier de migrations de l'application (`migrations.dir` du module Drizzle),
 * lu SANS démarrer le noyau, dans le fichier qui déclare les connecteurs.
 *
 * Même lecture textuelle que {@link readConnectors}, pour la même raison.
 *
 * @param projectRoot - racine du projet.
 * @param writer - accès fichiers transactionnel du scaffold.
 * @returns la valeur écrite, ou `migrations` (le défaut du module).
 */
function readMigrationsDir(
  projectRoot: string,
  writer: ScaffoldWriter,
): string {
  // Le fichier qui porte CETTE clé, pas celui des connecteurs : un fragment
  // `nodefony/config/drizzle.ts` peut déclarer l'un et le manifeste l'autre.
  const pattern = /\bmigrations\s*:\s*\{[^{}]*?\bdir\s*:\s*["']([^"']+)["']/u;
  const configPath = manifestFileWith(projectRoot, writer, pattern);
  if (!writer.exists(configPath)) return "migrations";
  return (
    pattern.exec(withoutComments(writer.read(configPath)))?.[1] ?? "migrations"
  );
}

/**
 * Entités déjà déclarées dans une cible, lues au disque.
 *
 * Sert à transformer `ref:` d'un texte libre en un CHOIX : le formulaire de
 * Studio comme le dialogue du terminal peuvent proposer ce qui existe vraiment,
 * au lieu de laisser deviner un nom qui fera échouer le démarrage.
 */
function readEntities(targetDir: string, writer: ScaffoldWriter): string[] {
  const dir = path.join(targetDir, "nodefony", "entity");
  if (!writer.exists(dir)) return [];
  return writer
    .listDir(dir)
    .filter(
      (file) =>
        !file.isDirectory &&
        file.name.endsWith(".ts") &&
        !file.name.endsWith(".schema.ts"),
    )
    .map((file) => file.name.slice(0, -".ts".length))
    .sort();
}

/**
 * Scaffold IN-PROJECT d'une entité (`create entity`) : table Drizzle native, interface
 * de ligne, schémas Zod d'entrée, service CRUD, controller REST + WebSocket, tests.
 *
 * Câble la cible : `@entities([...])` (créé au besoin) et `@controllers([...])`.
 *
 * @throws hors projet · cible inconnue · aucun module ORM dans les dépendances ·
 *   entité déjà déclarée · champ mal formé.
 */
function runEntityScaffold(
  request: IScaffoldRequest,
  answers: TScaffoldAnswers,
  packageRoot: string,
  nodefonyVersion: string,
  writer: ScaffoldWriter,
): IScaffoldResult {
  const projectRoot = findProjectRoot(request.dir, (file) =>
    writer.exists(file),
  );
  if (!projectRoot) {
    throw new Error(
      "aucun projet Nodefony ici (nodefony.config.ts introuvable en remontant) — " +
        "lance la commande depuis une app (créée par `nodefony create app`)",
    );
  }
  const target = resolveScaffoldTarget(
    projectRoot,
    String(answers.module ?? ""),
    writer,
  );

  // Garde ORM : générer une entité sans ORM produirait du code mort qui ne compile même
  // pas. On refuse AVANT d'écrire, avec le geste exact.
  //
  // ⚠️ La brique se cherche dans l'APP, pas seulement dans la cible : un module est un
  // workspace de l'app et déclare les paquets Nodefony en `peerDependencies` —
  // c'est l'app qui les installe et qui charge le module ORM (manifeste `modules`).
  // Exiger la dep dans le module rendait `--module` inutilisable (vécu).
  const manifest = readPackageManifest(
    path.join(target.dir, "package.json"),
    writer,
  );
  const targetDeps = dependencyNames(manifest);
  const projectDeps = declaredDependencies(projectRoot, writer);
  const found = resolveEntityOrm(
    ormDependencyNames(manifest),
    declaredOrmDependencies(projectRoot, writer),
    target.name,
  );
  // Une application qui porte les DEUX ORM choisit par le CONNECTEUR : celui
  // de Mongoose (`nodefony`) désigne une entité document — sauf si la
  // configuration déclare elle-même un connecteur Drizzle de ce nom. Sans
  // cette règle, `--connector nodefony` rattachait une table Drizzle à
  // l'ORM Mongoose, qui la recevait comme schéma au démarrage.
  const orm: TEntityOrm =
    found === "drizzle" &&
    (targetDeps.has("@nodefony/mongoose") ||
      projectDeps.has("@nodefony/mongoose")) &&
    String(answers.connector ?? "") === MONGOOSE_CONNECTOR &&
    !readConnectors(projectRoot, writer).some(
      (c) => c.name === MONGOOSE_CONNECTOR,
    )
      ? "mongoose"
      : found;
  // Entité DOCUMENT : pas de table, pas de migration, pas de dialecte — ni
  // `drizzle-orm` à déclarer, ni options SQL à honorer.
  const mongo = orm === "mongoose";

  // `drizzle-orm` est une dépendance DE L'APPLICATION : l'entité produite ici
  // importe `drizzle-orm/<dialecte>-core` en direct. Une app générée avant que le
  // gabarit ne la déclare — ou liée au checkout (`--link`, où npm n'installe rien
  // à la racine de l'app) — compile jusqu'ici puis échoue sur un import
  // introuvable, loin de la cause. On la déclare, et on dit qu'il faut installer.
  const ormRuntimeNote: string[] = [];
  const depsAdded: string[] = [];
  {
    const rootManifestPath = path.join(projectRoot, "package.json");
    // Élargi à la déclaration : `ensure` l'assigne dans une fermeture, que le
    // rétrécissement de TypeScript ne suit pas.
    let rootManifest = null as IPackageManifest | null;
    const ensure = (
      section: "dependencies" | "devDependencies",
      dep: "drizzle-orm" | "drizzle-kit",
      why: string,
    ): void => {
      if (projectDeps.has(dep)) {
        return;
      }
      rootManifest ??= readPackageManifest(rootManifestPath, writer);
      ensureObjectField(rootManifest, section)[dep] = versionOf(dep);
      depsAdded.push(dep);
      ormRuntimeNote.push(
        `dépendance manquante ajoutée au package.json : ${dep}@${SCAFFOLD_VERSIONS[dep]} ` +
          `(${why})`,
      );
    };
    if (!mongo) {
      ensure("dependencies", "drizzle-orm", "l'entité l'importe en direct");
    }
    // `drizzle-kit` n'est pas importé par le code : c'est `nodefony orm:generate`
    // qui le pilote, pour ÉCRIRE les migrations. Il n'a donc rien à faire dans
    // les dépendances d'exécution — mais sans lui, la première commande qui
    // produit une migration échoue en disant qu'il manque, et l'utilisateur
    // découvre l'existence d'un outil tiers au pire moment. Déclaré ici, il
    // arrive avec la première entité, comme le reste.
    if (!mongo) {
      ensure(
        "devDependencies",
        "drizzle-kit",
        "`nodefony orm:generate` le pilote pour écrire les migrations",
      );
    }
    if (rootManifest !== null) {
      writePackageManifest(rootManifest, writer);
    }
  }

  // `PostEntity` / `Post.ts` → `Post` (le suffixe donné n'est jamais redoublé).
  const base = String(answers.name).replace(/[-_]?[Ee]ntity$/u, "");
  const pascal = toPascalCase(base);
  // Le registre ORM est PLAT : une entité du même nom qu'un module déjà chargé le
  // dépossède. La panne ne survient qu'au démarrage suivant, dans une requête du
  // module victime, sous la forme d'une colonne inconnue — rien ne pointe le
  // doublon. Refuser ici, en nommant le propriétaire et l'issue.
  const reserved = findReservedEntity(pascal);
  if (reserved && !reserved.appOwned) {
    throw new Error(
      `create entity ${pascal} : ce nom appartient au module « ${reserved.module} » ` +
        `(entité « ${reserved.name} ») — deux entités du même nom ne cohabitent pas dans ` +
        `le registre ORM, et l'application ne démarrerait plus.\n  → ${reserved.advice}`,
    );
  }
  // L'entité de l'utilisateur suit un chemin à part : ses colonnes viennent du
  // CONTRAT que le module d'identité publie, et plusieurs options deviennent des
  // refus. Ce n'est pas une variante cosmétique — le framework LIT cette table,
  // et il l'écrit en dur dans certaines requêtes.
  const isUserEntity = reserved?.appOwned === true;
  if (isUserEntity && mongo) {
    // Sur MongoDB, `User.ts` n'a pas de colonnes à réécrire : il étend le
    // schéma du contrat (`createUserEntity`). Le régénérer écraserait ce
    // raccord sans rien apporter — les champs s'ajoutent dans le fichier.
    throw new Error(
      `create entity ${pascal} : sur MongoDB, l'entité de l'utilisateur s'étend ` +
        `dans nodefony/entity/User.ts — son TSDoc donne le geste (étendre le schéma ` +
        `de createUserEntity). Il n'y a ni table ni migration à régénérer.`,
    );
  }
  if (mongo) {
    assertNoSqlOnlyOptions(answers, pascal);
  }
  if (isUserEntity && target.kind !== "app") {
    throw new Error(
      `create entity ${pascal} : l'entité de l'utilisateur ne peut vivre que dans ` +
        `l'application RACINE, pas dans le module « ${target.name} ». L'ordre de ` +
        `chargement des modules n'est pas garanti : posée ailleurs, elle arriverait ` +
        `parfois APRÈS celle du framework, et le registre d'entités refuserait le ` +
        `doublon par une exception au démarrage.\n` +
        `  → relancer sans « --module »`,
    );
  }
  if (isUserEntity) {
    // Trois refus, une seule raison : le framework écrit ces noms EN DUR dans des
    // requêtes qu'aucun typage ne protège (`queryKit.ts`). Une table renommée ne
    // lève pas — la recherche par compte externe ne trouve rien, et un compte en
    // double est créé à chaque connexion. La divergence est donc refusée ici,
    // pendant qu'on peut encore la nommer.
    //
    // Ces noms sont figés pour la version 1, et l'asymétrie décide : les
    // desserrer plus tard est additif, les resserrer serait une rupture.
    const refuse = (option: string, value: string, impose: string): never => {
      throw new Error(
        `create entity ${pascal} : « ${option} ${value} » est refusé — ${impose}. ` +
          `Le framework écrit ces noms en dur dans ses requêtes (recherche par compte ` +
          `externe, listing) : une divergence ne lèverait pas, elle rendrait ` +
          `simplement des résultats vides.\n  → relancer sans « ${option} »`,
      );
    };
    if (String(answers.table ?? "").trim()) {
      refuse("--table", String(answers.table), "la table s'appelle « User »");
    }
    if (answers.columnCase !== undefined && answers.columnCase !== "camel") {
      refuse(
        "--column-case",
        String(answers.columnCase),
        "les colonnes du contrat sont en camelCase",
      );
    }
    // Le contrat dit « uuid », pas une VERSION d'uuid : `uuid4` et `uuid7` sont
    // tous deux des UUID, la colonne reste du texte et aucune requête n'en
    // dépend. Ce qui est refusé, c'est un entier auto-incrémenté — l'identifiant
    // d'un utilisateur y deviendrait devinable, et énumérable.
    if (String(answers.id) === "serial") {
      refuse(
        "--id",
        String(answers.id),
        "l'identifiant de l'utilisateur est un UUID (un entier auto-incrémenté " +
          "est devinable, donc énumérable)",
      );
    }
    if (answers.idName !== undefined && String(answers.idName) !== "id") {
      refuse(
        "--id-name",
        String(answers.idName),
        "la clé primaire s'appelle « id »",
      );
    }
  }

  const camel = pascal.charAt(0).toLowerCase() + pascal.slice(1);
  const kebab = toKebabCase(base);
  // Nom SQL de la table : le pluriel du nom de l'entité, sauf si une table
  // EXISTANTE impose le sien. Les noms d'index en dérivent (`<table>_<cols>_idx`),
  // donc ils suivent sans qu'on ait à le dire.
  const tableAnswer = String(answers.table ?? "").trim();
  // 🔴 L'utilisateur ne suit PAS la règle du pluriel, et ce n'est pas un
  // caprice de nommage : `queryKit` écrit ce nom en dur dans ses requêtes
  // (recherche par compte externe, listing). Le refus quelques lignes plus
  // haut interdit `--table` pour cette raison exacte — et le DÉFAUT du
  // générateur produisait pourtant la même divergence, en silence : une table
  // `users` face à un SQL qui lit `User`, donc une recherche qui ne trouve
  // jamais, donc un compte créé à CHAQUE connexion externe. Une garde qui
  // interdit d'écrire ce que le défaut écrit tout seul ne garde rien.
  //
  // Le nom vient du CONTRAT lu dans l'application (`USER_TABLE_NAME`), jamais
  // d'une constante recopiée ici : c'est la version que CETTE application a
  // installée qui décide.
  // Sur MongoDB, pas de table : la collection est celle du modèle, nommée par
  // Mongoose depuis le nom de l'entité. Rien à valider comme identifiant SQL.
  const table = mongo
    ? tableName(pascal)
    : isUserEntity
      ? userTableName(target.dir)
      : tableAnswer
        ? assertSqlName(tableAnswer, "--table")
        : tableName(pascal);
  // Casse des colonnes et nom de la clé primaire — la PROPRIÉTÉ TypeScript ne bouge
  // dans aucun des deux cas : le service CRUD, le controller et les tests générés
  // nomment `id` et `siteId`, quel que soit le nom que porte la colonne en base.
  const columnCase = String(answers.columnCase ?? "camel") as TColumnCase;
  if (!(COLUMN_CASES as readonly string[]).includes(columnCase)) {
    throw new Error(
      `--column-case invalide « ${columnCase} » — attendus : ${COLUMN_CASES.join(" | ")}`,
    );
  }
  const idName = assertSqlName(
    String(answers.idName ?? "id").trim() || "id",
    "--id-name",
  );

  // Le connecteur est résolu AVANT le dialecte : c'est LUI qui décide du moteur.
  // Sans cela, une entité posée sur un second connecteur héritait du dialecte du
  // premier — une table PostgreSQL générée en SQLite, sans un mot.
  //
  // 🔴 Sur MongoDB, le connecteur par défaut est celui de `@nodefony/mongoose`
  // (`nodefony`), jamais `default` : ce nom est celui de Drizzle, et il n'existe
  // pas dans une application qui ne le charge pas — l'entité serait posée sur
  // un ORM absent, et le service lèverait au premier appel.
  const connectorAnswer = String(answers.connector || "default");
  const connector =
    mongo && connectorAnswer === "default"
      ? MONGOOSE_CONNECTOR
      : connectorAnswer;
  // Réponse NON validée : chaîne tant que `ENTITY_DIALECTS` ne l'a pas admise.
  const requestedDialect = mongo
    ? "sqlite"
    : String(answers.dialect || "") ||
      detectDialect(projectRoot, writer, connector);
  if (!(ENTITY_DIALECTS as readonly string[]).includes(requestedDialect)) {
    throw new Error(
      `dialecte invalide « ${requestedDialect} » — attendus : ${ENTITY_DIALECTS.join(" | ")}`,
    );
  }
  const dialect = requestedDialect as TEntityDialect;
  // Le dialecte du CONNECTEUR, jugé à part : `--dialect` peut écrire une table
  // que ce connecteur ne sait pas charger. Le fichier reste utile (préparer un
  // passage de moteur, faire lire ses types), mais rien ne doit le traiter comme
  // une table de CETTE base — ni la migration, ni la note qui l'annonce.
  const connectorDialect =
    mongo || !answers.dialect
      ? dialect
      : detectDialect(projectRoot, writer, connector);
  const foreignDialect = dialect !== connectorDialect;
  const id = String(answers.id) as TEntityIdKind;
  if (!(ENTITY_ID_KINDS as readonly string[]).includes(id)) {
    throw new Error(
      `--id invalide « ${id} » — attendus : ${ENTITY_ID_KINDS.join(" | ")}`,
    );
  }

  const requested = parseEntityFields(String(answers.fields ?? ""));
  // Les colonnes du contrat d'abord, les champs métier ensuite : c'est l'ordre
  // dans lequel un lecteur les cherche, et celui du `CREATE TABLE` produit.
  //
  // Elles sont LUES dans l'application, jamais recopiées ici : une seconde liste
  // dans le générateur divergerait du contrat au premier ajout — exactement ce
  // que la source unique a supprimé.
  const contract = isUserEntity ? readUserContract(target.dir) : null;
  if (isUserEntity) {
    assertUserFieldsAreFillable(requested);
  }
  // Chaque référence apprend la clé de sa CIBLE, lue sur son fichier : la
  // colonne, le schéma, l'échantillon et le filtre en dépendent tous. Une cible
  // absente du disque garde le repli (la clé de l'entité générée).
  // Les champs viennent d'être produits par l'analyse : les compléter en place.
  const fields = contract
    ? [...userContractFields(contract), ...requested]
    : requested;
  for (const f of fields) {
    if (f.type !== "ref" || !f.target || f.target === pascal) continue;
    const targetFile = path.join(
      target.dir,
      "nodefony",
      "entity",
      `${f.target}.ts`,
    );
    if (!writer.exists(targetFile)) continue;
    const serial = entityKeyIsSerial(writer.read(targetFile));
    if (serial !== null) f.targetSerial = serial;
  }
  // La chaîne des parents dont l'entité dépend pour exister — ses cibles, puis
  // les leurs, lues sur leurs fichiers — dans l'ordre où les créer (les
  // dépendances d'abord). Un cycle est coupé là où il se referme : une
  // référence qui revient en arrière est forcément facultative, sans quoi
  // aucune des deux lignes ne pourrait naître.
  const relationChain: { pascal: string; hasRefs: boolean }[] = [];
  {
    const seen = new Set<string>([pascal]);
    const visit = (name: string): void => {
      if (seen.has(name)) return;
      seen.add(name);
      const file = path.join(target.dir, "nodefony", "entity", `${name}.ts`);
      const source = writer.exists(file) ? writer.read(file) : "";
      for (const dep of entityRefTargetsOf(source)) visit(dep);
      relationChain.push({
        pascal: name,
        hasRefs: entitySampleTakesRefs(source),
      });
    };
    for (const f of fields) {
      if (f.type === "ref" && f.target) visit(f.target);
    }
  }
  // Une entité sans champ produit un CRUD qui « marche » et ne sert à rien : une
  // table réduite à sa clé primaire, un schéma Zod vide qui accepte tout, des
  // routes qui ne transportent rien. C'est un oubli dans presque tous les cas, et
  // le refus coûte moins cher que le détour par cinq fichiers à jeter.
  // L'utilisateur, lui, a toujours les colonnes de son contrat : en exiger de
  // plus reviendrait à refuser l'entité minimale, qui est légitime.
  if (fields.length === 0) {
    throw new Error(
      `create entity ${pascal} : aucun champ déclaré — passe-les en arguments ` +
        `(ex : nodefony create entity ${pascal} title:string "body:text?" views:int=0)`,
    );
  }
  // Le contrat porte ses propres horodatages, en camelCase — ceux du générateur
  // s'appellent `created_at`/`updated_at` et feraient DEUX paires de colonnes.
  const timestamps = isUserEntity ? false : answers.timestamps !== false;
  const softDelete = answers.softDelete === true;
  // Index de TABLE : les seuls capables de porter plusieurs colonnes, donc les
  // seuls qui expriment la façon dont une table réelle est interrogée. Analysés
  // APRÈS les champs, dont ils empruntent les noms pour se valider.
  const toList = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.map(String)
      : typeof value === "string" && value.length > 0
        ? [value]
        : [];
  const indexes = [
    ...parseEntityIndexes(toList(answers.index), fields, {
      timestamps,
      softDelete,
    }),
    ...parseEntityIndexes(
      toList(answers.uniqueIndex),
      fields,
      { timestamps, softDelete },
      true,
    ),
  ];
  // PORTABLE par défaut : une description qu'aucun moteur ne fige, déclinée au
  // démarrage pour le dialecte du connecteur. Deux cas gardent la table NATIVE :
  //  - `--dialect` demandé EXPLICITEMENT — c'est le geste qui fige un moteur
  //    (préparer un passage, écrire du Drizzle propre à une base) ;
  //  - une relation vers une entité encore NATIVE : une référence portable vise
  //    une description, et une table native n'en est pas une. L'entité suit
  //    alors ses cibles, et la note dit comment les porter.
  const nativeTargets = mongo
    ? []
    : [
        ...new Set(
          fields.flatMap((f) =>
            f.type === "ref" && f.target && f.target !== pascal
              ? [f.target]
              : [],
          ),
        ),
      ].filter((t) => {
        const file = path.join(target.dir, "nodefony", "entity", `${t}.ts`);
        return (
          writer.exists(file) && !isPortableEntitySource(writer.read(file))
        );
      });
  const portable = !mongo && !answers.dialect && nativeTargets.length === 0;
  // Une table NATIVE peut viser une entité PORTABLE (`--dialect` explicite) :
  // la cible est alors une description, et sa colonne se lit sur la table du
  // dialecte — `bookTable.id` y vaudrait `undefined`, et le démarrage tomberait
  // dans la construction de la clé étrangère.
  const portableTargets = new Set(
    fields.flatMap((f) => {
      if (f.type !== "ref" || !f.target || f.target === pascal) return [];
      const file = path.join(
        target.dir,
        "nodefony",
        "entity",
        `${f.target}.ts`,
      );
      return writer.exists(file) && isPortableEntitySource(writer.read(file))
        ? [f.target]
        : [];
    }),
  );
  const sqlOptions = {
    dialect,
    id,
    portableTargets,
    timestamps,
    softDelete,
    table,
    indexes,
    columnCase,
    idName,
    entity: pascal,
  };
  const codegen = mongo
    ? buildMongooseEntityCodegen(fields, { timestamps, softDelete })
    : portable
      ? buildPortableEntityCodegen(fields, {
          ...sqlOptions,
          identity: isUserEntity,
        })
      : buildEntityCodegen(fields, sqlOptions);

  // 🔴 `create entity` RÉ-DÉCRIT l'entité en entier — il ne CUMULE pas avec ce
  // qui existe déjà. Sur une entité présente, un second appel qui ne rappelle
  // pas les champs du premier les fait DISPARAÎTRE, sans un mot. Le geste est
  // pourtant le plus naturel qui soit : on ajoute un champ, puis un autre
  // quelques jours plus tard. Et la perte ne se voit qu'à la migration
  // suivante, sous la forme d'une colonne supprimée — donc un refus destructif,
  // ou une génération qui échoue sans pouvoir nommer sa cause.
  //
  // On REFUSE plutôt que de fusionner, pour trois raisons :
  //  - la commande réécrit AUSSI le schéma Zod, le service, le controller et les
  //    tests ; conserver les seules colonnes annoncerait « rien perdu » en ayant
  //    écrasé le reste — une conservation partielle est CRUE, donc pire ;
  //  - le fichier d'entité est fait pour être édité à la main (son propre TSDoc
  //    le dit : c'est du Drizzle ordinaire) ; le reconstruire depuis des noms
  //    re-parsés effacerait ces éditions en prétendant les préserver ;
  //  - `create app` et `create module` refusent déjà sur un existant et offrent
  //    `--force`. Un troisième générateur ne peut pas avoir sa propre doctrine.
  //
  // Le référentiel est l'interface de LIGNE, des deux côtés : une seule
  // grammaire, donc rien qui puisse diverger.
  const entityFile = path.join(
    target.dir,
    "nodefony",
    "entity",
    `${pascal}.ts`,
  );
  const entityExisted = writer.exists(entityFile);
  // L'entité que le GABARIT livre n'a pas de colonnes à elle : elle délègue à la
  // fabrique du framework (`createUserTable`), dont les colonnes SONT celles du
  // contrat — que ce rendu reproduit toutes, puisqu'il les lit à la même source.
  // Rien ne peut s'y perdre, et la remplacer est exactement le geste que son
  // propre TSDoc prescrit : prendre l'entité en possession.
  const replacesFrameworkFactory =
    isUserEntity &&
    entityExisted &&
    /createUserTable\(|\bportableUserTable\b/u.test(writer.read(entityFile));
  if (!request.force && entityExisted && !replacesFrameworkFactory) {
    const shown = path.relative(projectRoot, entityFile);
    const rendered = parseRowFieldNames(codegen.rowProps);
    if (rendered === null) {
      // Notre PROPRE rendu échappe à notre propre grammaire : le gabarit a
      // changé de forme sans que cette garde suive. Le dire franchement, plutôt
      // que de laisser passer un écrasement que plus rien ne contrôle.
      throw new Error(
        `create entity ${pascal} : l'interface de ligne produite n'est plus lisible ` +
          `par la garde anti-écrasement — le rendu a changé de forme sans elle. ` +
          `Corrige parseRowFieldNames avant de continuer.`,
      );
    }
    const existingSource = writer.read(entityFile);
    const block = extractRowBlock(existingSource, pascal);
    // Une entité PORTABLE dérive sa ligne de la description : ses champs se
    // lisent alors dans le bloc `columns`, pas dans une interface.
    const existing =
      block !== null
        ? parseRowFieldNames(block)
        : isPortableEntitySource(existingSource)
          ? extractSpecColumnNames(existingSource)
          : null;
    if (existing === null) {
      throw new Error(
        `create entity ${pascal} : ${shown} existe déjà, et sa forme n'est plus celle ` +
          `du générateur — impossible de dire quels champs seraient perdus. Or cette ` +
          `commande réécrit le fichier EN ENTIER.\n` +
          `  → relis l'entité, puis relance avec « --force » pour assumer le remplacement`,
      );
    }
    const lost = existing.filter((name) => !rendered.includes(name));
    if (lost.length > 0) {
      throw new Error(
        `create entity ${pascal} : l'entité existe déjà, et ce rendu RETIRERAIT ` +
          `${lost.length > 1 ? "des champs" : "un champ"} — ${lost.join(", ")}. ` +
          `La commande ré-décrit l'entité en entier, elle ne cumule pas : tout champ ` +
          `non rappelé disparaît` +
          (mongo
            ? ` du schéma — et du contrat d'entrée, qui cesserait de l'accepter.\n` +
              `  → ajoute le champ à la main dans ${shown} (c'est un schéma Mongoose ordinaire)\n`
            : `, et la prochaine migration y verrait une suppression ` +
              `de colonnes, donc une perte de données.\n` +
              `  → ajoute le champ à la main dans ${shown} (le fichier est fait pour être édité), ` +
              `puis « nodefony orm:generate »\n`) +
          `  → ou relance en redonnant TOUS les champs de l'entité, celui-ci compris\n` +
          `  → ou assume le remplacement avec « --force »`,
      );
    }
  }

  // Colonnes qu'un client a le droit de trier. Une allowlist, pas la liste des
  // champs : un tri libre laisse le client nommer n'importe quelle colonne, et
  // l'ORM lève sur un nom inconnu — un 500 offert à qui tape au hasard. Le JSON
  // en est exclu (aucun ordre naturel, et les moteurs divergent).
  const sortable = [
    "id",
    ...fields.filter((f) => f.type !== "json").map((f) => f.name),
    ...(timestamps ? ["createdAt", "updatedAt"] : []),
  ];
  // Vocabulaire de FILTRE de la route de liste — le frère du tri, et sa règle est
  // l'inverse : le tri est une capacité (le store sait-il ordonner ?), un filtre
  // est une OBLIGATION (l'endpoint le déclare, donc il l'honore). Trois natures y
  // entrent, parce que ce sont les trois où l'ÉGALITÉ veut dire quelque chose :
  // un booléen, une énumération (son domaine EST son allowlist) et une clé
  // étrangère (« les commentaires de cet article » — le filtre le plus demandé).
  // Une chaîne libre n'y entre pas : l'égalité stricte sur un titre n'est jamais
  // ce qu'on cherche, c'est `?q=` qui répond. Une date non plus : on veut un
  // intervalle, que `nom=valeur` n'exprime pas — le promettre serait mentir.
  const filterDef = (f: (typeof fields)[number]): string | null => {
    if (f.type === "bool") return '"boolean"';
    if (f.type === "enum" && f.values?.length)
      return toCodeLiteral(f.values).replace(/","/g, '", "');
    // La nature d'une clé étrangère suit la clé VISÉE : un nombre, un ObjectId
    // sous MongoDB, un UUID sinon. Une `"string"` laissait passer une forme
    // fausse jusqu'à la base — 200 vide ici, 500 là (#466).
    if (f.type === "ref") {
      if (refTargetsSerial(f, id)) return '"int"';
      return mongo ? '"objectId"' : '"uuid"';
    }
    return null;
  };
  const filters = fields
    .map((f) => ({ name: f.name, def: filterDef(f) }))
    .filter((e): e is { name: string; def: string } => e.def !== null);
  // Tri PAR DÉFAUT — une liste sans ordre déterministe rend la pagination fausse
  // par intermittence : deux pages consécutives peuvent montrer la même ligne, ou
  // en sauter une, sans que rien ne le signale. `id` départage les ex æquo (uuid7
  // est chronologique, serial est croissant : dans les deux cas l'ordre est stable).
  const defaultOrder = timestamps
    ? '[["createdAt", "DESC"], ["id", "DESC"]]'
    : '[["id", "DESC"]]';
  // Relations déclarées — nourrissent `defineEntity({ relations })` (ERD Studio et
  // eager-load les consomment déjà) et l'allowlist d'`?include=` du controller.
  // Une relation vers une entité absente n'est pas une imprécision : l'ORM la
  // résout au moment de se connecter et LÈVE. L'application ne démarrerait pas,
  // avec un message qui parle de registre d'entités et pas du champ fautif. On
  // refuse ici, tant qu'on peut encore nommer la cause et la solution.
  for (const field of fields) {
    if (field.type !== "ref" || !field.target) continue;
    // Une entité qui se désigne ELLE-MÊME (`parent:ref:Category` dans
    // `Category`) : son fichier est celui qu'on est en train d'écrire. Exiger
    // qu'il existe rendait l'auto-référence impossible à la création, sur tous
    // les moteurs — alors que le code qu'on en génère la sait écrire.
    if (field.target === pascal) {
      // Mais OBLIGATOIRE, elle n'a pas de première ligne : celle-ci devrait
      // désigner une ligne qui n'existe pas encore. La base la refuse (clé
      // étrangère), et les tests générés tombaient sur leur propre échantillon.
      if (!field.nullable) {
        throw new Error(
          `create entity ${pascal} : la relation « ${field.name}:ref:${field.target} » ` +
            `désigne l'entité elle-même et est OBLIGATOIRE — la première ligne ` +
            `devrait alors viser une ligne qui n'existe pas encore.\n` +
            `  → la déclarer facultative (« ${field.name}:ref:${field.target}? ») : ` +
            `la racine de l'arbre n'a pas de parent`,
        );
      }
      continue;
    }
    const targetFile = path.join(
      target.dir,
      "nodefony",
      "entity",
      `${field.target}.ts`,
    );
    if (!writer.exists(targetFile)) {
      // La cible vit peut-être dans l'APPLICATION, et la relation part d'un
      // MODULE. Le conseil « crée-la d'abord » envoyait alors vers un refus
      // (`User` ne vit que dans l'app) ou vers un doublon.
      const inApp =
        target.kind !== "app" &&
        writer.exists(
          path.join(projectRoot, "nodefony", "entity", `${field.target}.ts`),
        );
      // MongoDB : le registre d'entités est plat et un lien n'importe rien —
      // `ref: "User"` se résout par son NOM au démarrage. Valide tel quel.
      if (inApp && mongo) continue;
      throw new Error(
        inApp
          ? `create entity ${pascal} : la relation « ${field.name}:ref:${field.target} » ` +
              `vise une entité de l'APPLICATION depuis le module ${target.name}. En SQL, ` +
              `la table visée devrait être importée par le module — un paquet séparé, qui ` +
              `ne dépend pas de l'application.\n` +
              `  → générer ${pascal} dans l'application (sans « --module »), ou ` +
              `garder un identifiant simple (« ${field.name}:uuid »)`
          : `create entity ${pascal} : la relation « ${field.name}:ref:${field.target} » ` +
              `vise une entité qui n'existe pas dans ${target.name} — crée-la d'abord ` +
              `(nodefony create entity ${field.target} …), puis relance`,
      );
    }
  }

  const relations = fields
    .filter((f) => f.type === "ref" && f.target)
    .map((f) => ({
      field: f.name,
      target: f.target as string,
      // Le champ porte la clé étrangère → c'est le côté « plusieurs » du lien.
      type: "many-to-one" as const,
      // `foreignKey` est écrit EXPLICITEMENT, jamais laissé à la dérivation :
      // l'adapter déduirait `<cible>Id` (`userId` pour `target: "User"`) alors
      // que la colonne porte le nom du CHAMP (`author:ref:User` → colonne
      // `author`). Une relation dérivée pointerait une colonne inexistante.
      foreignKey: f.name,
    }));

  const route = String(answers.route) || `/api/${pluralize(kebab)}`;
  // Domaine fonctionnel : porté par le DESCRIPTEUR d'entité, lu par le graphe
  // de la console (regroupement, couleur). Rendu en littéral JSON — c'est un
  // texte libre, il ne doit jamais casser la chaîne du gabarit.
  const domain = String(answers.domain ?? "").trim();

  // Exemple de charge utile — un exemple faux serait pire que pas d'exemple.
  // Deux formes, pour deux usages :
  //  - `curlBody` : JSON figé, collé dans le `curl` de la documentation ;
  //  - `sampleFactory` : fabrique paramétrée par un entier, utilisée par les tests.
  //    Elle est indispensable dès qu'un champ est UNIQUE : deux insertions du même
  //    échantillon violeraient la contrainte, et le test généré échouerait sur
  //    lui-même (vécu).
  //
  // Les deux formes sortent de {@link sampleValue}, et c'est le point : elles
  // doivent obéir au MÊME schéma de validation que l'entité. Un échantillon qui
  // le viole produit un test généré rouge à la naissance — vécu trois fois, sur
  // trois types différents, chacun ajouté après coup.
  const sample: Record<string, unknown> = {};
  const factory: string[] = [];
  // La fabrique lit-elle son entier ? Une entité faite de booléens, de JSON et
  // d'énumérations ne le lit jamais, et un paramètre déclaré sans être lu est
  // refusé par le lint de l'application générée : il se rend alors `_n`.
  let sampleReadsCounter = false;
  // La fabrique vit dans l'ENTITÉ, pas dans les tests : ses deux tests, la
  // documentation et toute amorce de données parlent du même échantillon. Trois
  // copies divergeraient au premier champ ajouté, chacune passant ses propres
  // contrôles.
  //
  // Les clés étrangères y lisent `refs` : une relation est une vraie contrainte,
  // et un identifiant inventé est REFUSÉ par la base (`FOREIGN KEY constraint
  // failed` en unitaire, 500 sur la ressource HTTP). L'appelant passe les
  // identifiants des lignes parentes qu'il a créées ; à défaut, on retombe sur
  // l'identifiant inventé — ce qui suffit au seul contrat Zod, qui se moque de
  // l'existence du parent.
  for (const f of fields) {
    if (f.nullable) {
      // Une référence FACULTATIVE n'a pas de valeur inventée — mais quand
      // l'appelant fournit le parent, elle le porte : le lien est alors
      // éprouvé, et `refs` n'est jamais un paramètre mort (le lint le refuse
      // quand toutes les références d'une entité sont facultatives).
      if (f.type === "ref" && f.target) {
        factory.push(
          `...(refs.${f.target} === undefined ? {} : { ${f.name}: ${refTargetsSerial(f, id) ? "Number" : "String"}(refs.${f.target}) })`,
        );
      }
      continue;
    }
    const { fixed, expr } =
      mongo && f.type === "ref" ? objectIdSample() : sampleValue(f, id);
    sample[f.name] = fixed;
    // Lu HORS d'un littéral : la valeur d'énumération « n » n'est pas une lecture.
    sampleReadsCounter ||= /\bn\b/u.test(
      expr.replace(/"(?:[^"\\]|\\.)*"/gu, `""`),
    );
    factory.push(
      f.type === "ref" && f.target
        ? // `String(…)` / `Number(…)` et non une conversion de type : `refs`
          // porte `string | number`, la colonne attend l'un des deux, et la
          // conversion de valeur est une vérification que `as` ne fait pas.
          `${f.name}: ${refTargetsSerial(f, id) ? "Number" : "String"}(refs.${f.target} ?? ${expr})`
        : `${f.name}: ${expr}`,
    );
  }

  // Un champ dont la valeur voyage telle quelle en JSON ET varie d'un
  // échantillon à l'autre : le test HTTP généré compare ce qu'il a envoyé à ce
  // qu'il relit. Sont exclus les dates (envoyées en `Date`, relues en chaîne
  // ISO — l'égalité serait fausse pour une bonne raison) et les énumérations
  // (valeur constante : comparer deux fois la même chose ne prouve rien).
  const comparableField =
    fields.find(
      (f) =>
        !f.nullable &&
        f.type !== "date" &&
        f.type !== "json" &&
        f.type !== "ref" &&
        f.type !== "enum",
    )?.name ?? null;

  const eta = new Eta(ETA_OPTIONS);
  const written: string[] = [];
  const data = {
    // Un corps que le contrat d'entrée DOIT refuser — le test « 422 » et son
    // pendant unitaire en ont besoin. `{}` ne suffit que si un champ est
    // obligatoire sans défaut : sinon il est VALIDE, et les deux tests
    // générés naissaient rouges (`enabled:bool=true note:text?`).
    invalidBody: invalidBodyOf(fields),
    // Le champ INCONNU du test anti-promotion — jamais un champ de l'entité.
    promotionKey: promotionKeyOf(fields),
    // Un module a son propre `rootDir` : ses tests ne peuvent pas importer le
    // décor e2e de l'application, et passent par `nodefony/testing`.
    inModule: target.kind !== "app",
    pascal,
    camel,
    // Le nom de la variable de table vient de la MÊME fonction que celle qui
    // l'écrit dans les entités voisines (`.references(() => userTable.id)`) :
    // deux conventions séparées finiraient par ne plus se répondre.
    tableSymbol: entityTableSymbol(pascal),
    kebab,
    table,
    route,
    connector,
    // Sur MongoDB, le dialecte NOMMÉ est `mongodb` : c'est lui que les gabarits
    // lisent pour choisir leur branche (le test unitaire n'ouvre aucune base).
    dialect: mongo ? "mongodb" : dialect,
    mongo,
    // Clé ENTIÈRE : l'identifiant du chemin est un texte, la ligne porte un
    // nombre. Le service le convertit par la règle de la colonne
    // (`canonicalIntegerKey`) — jamais `Number()`, qui accepte « 1.0 » et « 1 ».
    serialKey: !mongo && id === "serial",
    ormModule: ORM_MODULE[orm],
    // Le gabarit de service sépare le nom de la CLASSE de celui de l'ENTITÉ :
    // `create service <Nom> --entity <Entité>` rend le même fichier sous un
    // autre nom. Ici les deux coïncident — c'est le service de l'entité.
    serviceClass: `${pascal}Service`,
    serviceKey: `${camel}Service`,
    moduleName: target.kind === "app" ? "app" : target.name,
    domainLiteral: domain ? JSON.stringify(domain) : "",
    curlBody: toCodeLiteral(sample),
    sampleFactory: `{ ${factory.join(", ")} }`,
    sampleCounter: sampleReadsCounter ? "n" : "_n",
    // La fabrique déclare `refs` dès qu'elle le LIT — toute référence, y compris
    // vers soi. Le dériver des parents que les tests créent (`relationParents`,
    // qui exclut l'entité elle-même) laissait `refs` lu et jamais déclaré.
    sampleReadsRefs: fields.some((f) => f.type === "ref" && f.target),
    comparableField,
    // Sans champ unique, aucun doublon n'est possible : le cas 409 n'existe pas
    // pour cette entité, et un test qui l'attendrait échouerait à jamais.
    hasUnique: fields.some((f) => f.unique),
    // Le champ sur lequel le test généré éprouve que le tri ORDONNE — et pas
    // seulement qu'il REFUSE un champ inconnu. Les deux sont des tests
    // différents : un `ORDER BY` mort passe le second sans broncher.
    //
    // `comparableField` convient exactement (non nul, varie d'un échantillon à
    // l'autre, voyage tel quel en JSON) et appartient toujours à `sortable`,
    // qui n'exclut que le JSON. À défaut, `id` : unique par construction, donc
    // ses valeurs sont distinctes — ce dont le test a besoin, car une colonne
    // constante rend TOUT ordre « trié ».
    sortProbe: comparableField ?? "id",
    // Un filtre n'est ÉPROUVABLE que si l'on sait fabriquer une ligne qui ne
    // matche pas. Sans elle, « toutes les lignes rendues portent la valeur
    // demandée » est vrai même quand le filtre est ignoré — tous les
    // échantillons d'un booléen valent `true`, ceux d'une énumération valent sa
    // première valeur. Le test serait alors vert sur un filtre débranché.
    //
    // D'où les deux natures retenues, les seules qui offrent un contraire sûr :
    // un booléen, et une énumération d'au moins deux valeurs. Une clé étrangère
    // en est exclue — poser une seconde valeur exigerait de créer l'entité
    // visée, et le test ne parlerait plus du filtre.
    filterProbe: filterProbe(fields),
    // Le filtre capable de REFUSER une valeur — toutes les natures n'en sont
    // pas capables, et viser aveuglément le premier filtre déclaré faisait
    // exiger le refus d'une chaîne valide.
    malformedProbe: malformedProbe(filters),
    // La première référence vers un parent CRÉABLE par son API — le test de
    // bout en bout supprime ce parent et constate la politique d'effacement :
    // refus (409) si la référence est obligatoire, remise à `null` sinon.
    //
    // MongoDB seulement : c'est l'ORM qui y tient la politique, et le test le
    // prouve. En SQL, la base refuse bien, mais la violation de clé étrangère
    // rend encore 500 — un test émis là échouerait sur le rendu, pas sur la
    // garde. L'identité (`User`) est exclue : aucune API ne la supprime.
    // Un parent à suppression DOUCE l'est aussi : son DELETE n'est qu'une mise
    // à jour, que la garde ne voit pas (en SQL non plus) — et un parent dont
    // le fichier est introuvable ne dit pas ce qu'il est.
    referenceProbe: mongo
      ? (fields
          .filter((f) => {
            // Ni l'identité, ni l'entité elle-même : son parent n'est pas créé
            // par le test (cf `relationParents`).
            if (
              f.type !== "ref" ||
              !f.target ||
              f.target === IDENTITY_ENTITY ||
              f.target === pascal
            ) {
              return false;
            }
            const parentFile = path.join(
              target.dir,
              "nodefony",
              "entity",
              `${f.target}.ts`,
            );
            return (
              writer.exists(parentFile) &&
              !/\bdeletedAt\b/u.test(writer.read(parentFile))
            );
          })
          .map((f) => ({
            field: f.name,
            // Champ issu de la saisie parsée : `=== true` normalise une
            // absence en `false` dans le code généré.
            // oxlint-disable-next-line typescript/no-unnecessary-boolean-literal-compare
            nullable: f.nullable === true,
            parent: f.target as string,
            parentCamel:
              (f.target as string).charAt(0).toLowerCase() +
              (f.target as string).slice(1),
            parentRoute: `/api/${pluralize(toKebabCase(f.target as string))}`,
          }))[0] ?? null)
      : null,
    // Entités visées par les relations — le test généré doit les enregistrer,
    // sinon l'ORM lève en résolvant les relations au moment de se connecter.
    // TOUTE la chaîne, pas les seules cibles directes : un `Review` qui vise un
    // `Book` qui vise un `Author` doit enregistrer et semer `Author` d'abord
    // (vécu : « relation target "Author" (from "Book.author") not registered »).
    relationTargets: relationChain.map((c) => c.pascal),
    // Les mêmes cibles, mais avec ce qu'il faut pour les créer PAR LEUR API —
    // ce dont le test de bout en bout a besoin, lui qui parle à un serveur dans
    // un autre processus et n'a donc ni ORM ni base sous la main.
    //
    // La route est DÉRIVÉE par la règle qui l'a posée à la génération du parent
    // (`/api/<pluriel du kebab>`). Une route changée à la main ne se devine pas :
    // le test généré le DIT alors franchement, au lieu d'échouer sur un 404 muet.
    //
    // L'entité elle-même n'y figure JAMAIS (`parent:ref:Category?`) : elle est
    // déjà importée et enregistrée, et sa relation, facultative par force, reste
    // vide dans l'échantillon — la racine d'un arbre n'a pas de parent.
    //
    // Dans l'ordre de la chaîne (dépendances d'abord), et `hasRefs` dit si
    // l'échantillon du parent attend les identifiants des siens.
    relationParents: [
      ...new Map(
        relationChain.map(({ pascal: relationTarget, hasRefs }) => {
          const targetKebab = toKebabCase(relationTarget);
          return [
            relationTarget,
            {
              pascal: relationTarget,
              camel:
                relationTarget.charAt(0).toLowerCase() +
                relationTarget.slice(1),
              route: `/api/${pluralize(targetKebab)}`,
              hasRefs,
              // `User` est l'IDENTITÉ du framework : `create app` pose sa
              // table, jamais de CRUD — `POST /api/users` rendrait 404. La
              // ligne parente existe déjà, c'est le compte avec lequel le
              // test se connecte ; son id se relit sur `me`. Sans security,
              // ni compte ni `me` : on retombe sur la voie commune, dont
              // l'erreur nomme la route absente.
              identity:
                relationTarget === IDENTITY_ENTITY &&
                (targetDeps.has("@nodefony/security") ||
                  projectDeps.has("@nodefony/security")),
            },
          ] as const;
        }),
      ).values(),
    ],
    timestamps,
    softDelete,
    sortable,
    filters,
    defaultOrder,
    relations,
    // Le CRUD généré porte la seule route DESTRUCTRICE que produise le devkit.
    // Sans garde, elle répond 204 à un anonyme — mesuré sur une application
    // réelle, et c'est le défaut le plus coûteux qu'un générateur puisse livrer.
    // Le gabarit `rest` de `create controller` protège déjà le même DELETE :
    // deux générateurs qui produisent la même route ne peuvent pas avoir deux
    // doctrines. Conditionné à la présence du module, faute de quoi `@IsGranted`
    // n'existerait pas et le code généré ne compilerait pas (preset minimal).
    // L'app autant que la cible : un module ne déclare jamais la sécurité en
    // peer, et son DELETE naissait OUVERT dans une application qui la porte.
    hasSecurity:
      targetDeps.has("@nodefony/security") ||
      projectDeps.has("@nodefony/security"),
    portable,
    ...codegen,
  };

  const templates = path.join(packageRoot, "templates", "entity");
  const tokens = { __PASCAL__: pascal, __KEBAB__: kebab };
  // Aucun service ni controller générique pour l'utilisateur, et ce n'est pas une
  // économie : une ressource REST publique sur l'annuaire serait une faille, et
  // le service d'identité existe déjà (`UserService`, avec son encodeur de mot de
  // passe, ses politiques et son provisionnement externe). En générer un second
  // inviterait à écrire des utilisateurs à côté de lui.
  const service = isUserEntity ? false : answers.service !== false;
  const controller = service && answers.controller !== false;

  renderLayer(
    eta,
    path.join(templates, "base"),
    target.dir,
    data,
    written,
    writer,
    tokens,
  );
  if (service) {
    renderLayer(
      eta,
      path.join(templates, "service"),
      target.dir,
      data,
      written,
      writer,
      tokens,
    );
  }
  if (controller) {
    renderLayer(
      eta,
      path.join(templates, "controller"),
      target.dir,
      data,
      written,
      writer,
      tokens,
    );
  }
  if (!isUserEntity && answers.tests !== false) {
    renderLayer(
      eta,
      path.join(templates, "tests"),
      target.dir,
      data,
      written,
      writer,
      tokens,
    );
  }

  // Un MODULE déclare les briques Nodefony qu'il importe en `peerDependencies`
  // (l'app les installe — c'est le pattern posé par `create module`). Les fichiers
  // générés importent orm-core (defineEntity, service) et drizzle (tests) : sans ces
  // deux entrées, le module compilerait « par chance », via le hoisting de l'app.
  if (
    target.kind === "module" &&
    declareImportedPeers(
      target.dir,
      manifest,
      written,
      writer,
      frameworkPeerRange(nodefonyVersion),
      ["@nodefony/orm-core", ORM_MODULE[orm]],
    )
  ) {
    written.push("package.json");
  }

  const indexPath = path.join(target.dir, "index.ts");
  wireEntitiesDecorator(
    indexPath,
    `${pascal}Entity`,
    `./nodefony/entity/${pascal}`,
    writer,
    // Régénérer une entité DÉJÀ posée n'est pas une collision de nom : le
    // fichier vient d'être réécrit sous le même nom, et le décorateur porte
    // déjà la bonne entrée. C'est le geste que la garde ci-dessus PRESCRIT
    // (« relance en redonnant tous les champs ») — le refuser ici enverrait
    // dans le mur celui qui la suit. L'utilisateur est le cas particulier de
    // cette règle générale : son entité est câblée dès la naissance de
    // l'application, avant tout `create entity`.
    isUserEntity || entityExisted,
  );
  if (controller) {
    wireDecoratorList(
      indexPath,
      "controllers",
      `${pascal}Controller`,
      `./nodefony/controllers/${pascal}Controller`,
      writer,
      // Même raison que pour l'entité : sa ressource REST est régénérée avec
      // elle, sous le même nom.
      entityExisted,
    );
  }
  written.push("index.ts");

  // Dire la vérité sur la base : le DDL dérivé du mode dev crée la table au boot et
  // rattrape les colonnes qui acceptent le vide, mais jamais une colonne
  // obligatoire — et la production se migre.
  // 🔴 Ce que le démarrage fera de cette table dépend du MODE de schéma, et
  // l'application l'écrit parfois. `ddl: "none"` ou `"migrate"` désignent une
  // base qu'on ne fabrique pas au boot — celle d'une recette, d'une copie de
  // production, d'un déploiement orchestré. Y annoncer « créée au prochain
  // boot » est faux, et y proposer `orm:reset` propose d'effacer des données.
  //
  // Quand la configuration ne dit rien, le mode sera résolu au démarrage depuis
  // l'environnement : on décrit alors les DEUX régimes, comme avant.
  const writtenMode = readConnectors(projectRoot, writer).find(
    (c) => c.name === connector,
  )?.ddl;
  // Configuration muette : le démarrage en développement bascule en `migrate`
  // dès que le connecteur versionne une migration — et c'est le cas de toute
  // application `complete`, qui naît avec la sienne. Jugé par la MÊME règle que
  // le module Drizzle (`connectorVersionsMigrations`, cœur), sur la vue de la
  // transaction : annoncer « créée au prochain boot » y envoyait vers un
  // `500 no such table`.
  const versioned =
    writtenMode === undefined &&
    !mongo &&
    connectorVersionsMigrations(
      connector,
      path.resolve(projectRoot, readMigrationsDir(projectRoot, writer)),
      (dir) => writer.listDir(dir),
    );
  const connectorFlag =
    connector === "default" ? "" : ` --connector ${connector}`;
  const schemaBuiltAtBoot =
    writtenMode !== "none" && writtenMode !== "migrate" && !versioned;
  const devAdvice = `→ en développement : nodefony orm:generate --name ${table} --apply${connectorFlag}`;
  const pendingWarning = `⚠ tant qu'elle n'est pas appliquée, la table n'existe pas en base — ses routes répondent 500`;
  const notes = mongo
    ? [
        // Rien à migrer, et le dire : c'est la question que pose quiconque
        // vient du SQL, et la réponse est différente.
        `collection du modèle « ${pascal} » sur le connecteur « ${connector} » (mongodb) — elle naît à la première écriture, sans migration`,
        `⚠ les index déclarés (:index, :unique, références) sont posés à la connexion ; un index MANQUANT est journalisé en CRITIC au démarrage`,
      ]
    : foreignDialect
      ? [
          ...ormRuntimeNote,
          `⚠ table ${table} écrite pour ${dialect}, mais le connecteur « ${connector} » est ${connectorDialect} : il ne la chargera pas, et l'application refuse de démarrer tant que l'entité y est câblée`,
          `→ la poser sur un connecteur ${dialect} (« --connector <nom> »), ou la décâbler et déclarer l'écart dans « nodefony.doctor.entityDialect » du package.json`,
        ]
      : [
          ...ormRuntimeNote,
          ...(portable
            ? [
                `entité ${pascal} décrite pour toutes les bases (kit portable) — la table du dialecte du connecteur est déclinée au démarrage`,
              ]
            : nativeTargets.length > 0
              ? [
                  `⚠ entité ${pascal} écrite NATIVE ${dialect} : elle vise ${nativeTargets.join(", ")}, encore écrite pour un seul moteur — une référence portable vise une description, pas une table`,
                  `→ pour la rendre portable : régénérer ${nativeTargets.join(", ")} (« nodefony create entity <Nom> … --force »)` +
                    (nativeTargets.includes(IDENTITY_ENTITY)
                      ? ` ; pour ${IDENTITY_ENTITY}, remplacer « createUserTable(DIALECT) » par « portableUserTable » dans son fichier`
                      : "") +
                    `, puis régénérer ${pascal}`,
                ]
              : []),
          // Le CONNECTEUR est nommé, pas seulement le dialecte : dans une application
          // qui en déclare plusieurs, « sqlite » ne dit pas OÙ la table atterrit. Et
          // c'est la seule ligne de la sortie qui réponde à « sur quelle base ? ».
          schemaBuiltAtBoot
            ? `table ${table} sur le connecteur « ${connector} » (${dialect}) — créée au prochain boot en développement`
            : versioned
              ? `table ${table} sur le connecteur « ${connector} » (${dialect}) — le démarrage ne la crée PAS : l'application versionne ses migrations, elles font foi même en développement`
              : `table ${table} sur le connecteur « ${connector} » (${dialect}, schéma : ${writtenMode}) — le démarrage ne la crée PAS`,
          ...(schemaBuiltAtBoot
            ? [
                `⚠ en dev, un champ ajouté qui accepte le vide est posé au prochain boot ; un champ OBLIGATOIRE ne l'est pas — « nodefony orm:reset », ou une migration`,
                `⚠ production : appliquer les migrations AVANT le déploiement (« nodefony orm:migrate »), jamais depuis le processus qui sert le trafic`,
              ]
            : versioned
              ? [
                  devAdvice,
                  `→ en production : nodefony orm:migrate${connectorFlag}, AVANT le déploiement`,
                  pendingWarning,
                ]
              : [
                  // Un seul chemin, et il est complet : ce connecteur ne rattrape rien
                  // tout seul, quel que soit le champ. `orm:reset` n'est pas proposé —
                  // il efface, et ce mode est celui d'une base qui porte des données.
                  `→ écrire la migration : nodefony orm:generate --name <nom>`,
                  `→ l'appliquer : nodefony orm:migrate${connectorFlag}`,
                  `⚠ tant qu'elle n'est pas appliquée, la colonne n'existe pas en base — les requêtes qui la lisent échoueront`,
                ]),
        ];
  if (controller) {
    notes.push(
      `REST ${route} (GET liste paginée/POST) · ${route}/{id} (GET/PUT/PATCH/DELETE) — les lectures répondent AUSSI par la socket`,
    );
  }
  // #785 — la diffusion des écritures n'est PAS dans ce controller ; un agent
  // qui veut « les messages en direct » doit voir le geste ici, au moment où
  // il vient de créer la ressource, sinon il l'écrit à la main.
  if (
    service &&
    (targetDeps.has("@nodefony/realtime") ||
      projectDeps.has("@nodefony/realtime"))
  ) {
    notes.push(
      `LIVE écritures en direct (canal ${toKebabCase(pascal)}:events) : nodefony create controller ${pascal}Live --kind realtime --entity ${pascal}`,
    );
  }
  if (!service) {
    notes.push("service et controller non générés (--no-service)");
  } else if (!controller) {
    notes.push("controller non généré (--no-controller)");
  }

  return {
    dest: target.dir,
    files: written.sort(),
    linked: [],
    notes,
    depsAdded,
    ...(foreignDialect
      ? { foreignDialect: { dialect, connector, connectorDialect } }
      : versioned && !entityExisted && !isUserEntity
        ? {
            migration: {
              table,
              connector,
              advice: { command: devAdvice, pending: pendingWarning },
            },
          }
        : {}),
  };
}

/**
 * Ajoute une entité au décorateur `@entities([...])` de la cible — **en le créant
 * s'il n'existe pas encore**.
 *
 * Différence avec `wireDecoratorList` : une app n'a aucune raison de porter un
 * `@entities([])` vide tant qu'elle n'a pas d'entité, et les apps déjà générées n'en
 * ont pas. Plutôt que d'exiger une ancre (throw) ou de l'imposer à tous les templates,
 * on **pose le décorateur au premier usage**, juste au-dessus de `@controllers` (ou de
 * la déclaration de classe s'il n'y en a pas).
 *
 * Édition textuelle conservatrice : toute ambiguïté fait échouer avec un geste à
 * appliquer à la main, plutôt que de corrompre le fichier.
 *
 * @param indexPath - `index.ts` de la cible.
 * @param className - nom du descripteur (`PostEntity`).
 * @param importPath - chemin relatif du descripteur.
 * @throws si l'entité est déjà référencée, ou si aucun point d'insertion n'est trouvé.
 */
/**
 * Position d'insertion devant la classe `… extends Module` — décorateurs de
 * classe COMPRIS, puisque `@entities([…])` doit se poser au-dessus d'eux.
 *
 * Volontairement PAS une expression régulière. Le motif naturel
 * (`(?:@\w+\([\s\S]*?\)\s*)*class …`) est ambigu — le contenu paresseux d'un
 * décorateur peut se découper de plusieurs façons entre deux itérations — donc
 * exponentiel au backtracking : mesuré ici, 26 décorateurs sans classe à trouver
 * coûtaient 636 ms, et chaque paire supplémentaire multipliait par ~3,5. Or le
 * pire cas EST le cas d'échec prévu par l'appelant (ancre introuvable) : la
 * commande figeait au lieu de rendre son geste manuel.
 *
 * Le balayage ci-dessous remonte les décorateurs un par un en appariant les
 * parenthèses — linéaire, et correct sur un décorateur qui en contient
 * lui-même (`@entities([defineEntity(x)])`).
 *
 * @param source - contenu de l'`index.ts` de la cible.
 * @returns l'index d'insertion, ou `undefined` si aucune classe `extends Module`.
 */
export function findModuleClassAnchor(source: string): number | undefined {
  // `export` TOLÉRÉ, comme dans `wireDecoratorList` : une seule définition de
  // « la classe du module », sinon `create service` câble un module que
  // `create entity` déclare introuvable.
  const match =
    /^(?:export\s+(?:default\s+)?)?class\s+\w+\s+extends\s+Module\b/mu.exec(
      source,
    );
  if (match?.index === undefined) {
    return undefined;
  }
  let at = match.index;
  for (;;) {
    // Blancs qui séparent le décorateur de ce qui le suit.
    let end = at - 1;
    while (end >= 0 && /\s/u.test(source.charAt(end))) {
      end--;
    }
    if (end < 0 || source[end] !== ")") {
      return at;
    }
    // Parenthèse ouvrante APPARIÉE (un décorateur peut en contenir).
    let depth = 0;
    let open = end;
    for (; open >= 0; open--) {
      const char = source[open];
      if (char === ")") {
        depth++;
      } else if (char === "(") {
        depth--;
        if (depth === 0) {
          break;
        }
      }
    }
    if (open < 0) {
      return at; // parenthèses non appariées → on ne remonte pas plus haut
    }
    // `@nom` collé à l'ouvrante, sinon ce n'est pas un décorateur.
    let name = open - 1;
    while (name >= 0 && /[\w.]/u.test(source.charAt(name))) {
      name--;
    }
    if (name < 0 || source[name] !== "@" || name === open - 1) {
      return at;
    }
    at = name;
  }
}

/**
 * Câble un descripteur d'entité au module de la cible.
 *
 * @param indexPath - `index.ts` de la cible (app racine ou module).
 * @param className - nom exporté du descripteur.
 * @param importPath - chemin d'import, en `/`.
 * @param writer - écrivain du scaffold (respecte `--dry-run`).
 * @param alreadyWiredIsNormal - `true` quand RÉGÉNÉRER l'entité est le geste
 *   attendu, et non un doublon. C'est le cas de l'utilisateur : son fichier
 *   PRESCRIT « relance la commande avec tes champs », et l'entité est déjà
 *   câblée depuis la naissance de l'application. Le refus reste entier pour
 *   toutes les autres : deux entités du même nom dans un registre PLAT font
 *   échouer le démarrage.
 * @throws Si le nom est déjà référencé hors de ce cas, ou si l'`index.ts` n'a
 *   aucun import où s'accrocher.
 */
export function wireEntitiesDecorator(
  indexPath: string,
  className: string,
  importPath: string,
  writer: ScaffoldWriter,
  alreadyWiredIsNormal = false,
): void {
  const source = writer.read(indexPath);
  if (new RegExp(`\\b${className}\\b`, "u").test(source)) {
    if (alreadyWiredIsNormal) {
      // Rien à faire : l'import et l'entrée du décorateur sont déjà là, et ce
      // sont les MÊMES — le fichier d'entité vient d'être réécrit sous le même
      // nom. Ajouter une seconde entrée ferait échouer le boot sur un doublon
      // de registre.
      return;
    }
    throw new ScaffoldConflictError(
      `${className} est déjà référencé dans ${indexPath} — choisis un autre nom d'entité`,
      className,
    );
  }
  // Import NOMMÉ : un descripteur d'entité est une const exportée, pas un default
  // (contrairement à un controller, d'où l'insertion propre à l'entité ici plutôt
  // qu'une délégation à `wireDecoratorList`, qui écrit un import par défaut — vécu :
  // la DEUXIÈME entité d'un projet cassait le build avec `MISSING_EXPORT "default"`).
  const importLine = `import { ${className} } from "${importPath}";`;
  const manual = `  ${importLine}\n  @entities([${className}]) sur la classe Module`;

  const importAt = lastImportEnd(source);
  if (importAt === undefined) {
    throw new Error(
      `aucun import trouvé dans ${indexPath} — ajoute à la main :\n${manual}`,
    );
  }

  // Le décorateur existe déjà (une entité a précédé) → compléter SA liste.
  // Même règle que `wireDecoratorList` : le décorateur RÉEL, pas sa mention dans
  // un commentaire — une seule implémentation, `decoratorListRe`.
  const listRe = decoratorListRe("entities");
  if (listRe.test(source)) {
    const withImport =
      source.slice(0, importAt) + `\n${importLine}` + source.slice(importAt);
    const current = (listRe.exec(withImport)?.[2] ?? "").trim();
    const wired = withImport.replace(
      listRe,
      `$1@entities([${current ? `${current.replace(/,\s*$/u, "")}, ` : ""}${className}])`,
    );
    writer.write(indexPath, wired);
    return;
  }

  // Ancre : `@controllers(` s'il existe, sinon la déclaration de classe.
  const anchorRe = /^@controllers\(/mu;
  const anchorAt =
    anchorRe.exec(source)?.index ?? findModuleClassAnchor(source);
  if (anchorAt === undefined) {
    throw new Error(
      `ni @controllers ni « class … extends Module » dans ${indexPath} — ajoute à la main :\n${manual}`,
    );
  }

  // 1) l'import du descripteur + celui du décorateur (si absent) ;
  // 2) le décorateur lui-même, juste avant l'ancre.
  const needsDecoratorImport = !importsName(
    source,
    "entities",
    "@nodefony/orm-core",
  );
  const injected =
    `\n${importLine}` +
    (needsDecoratorImport
      ? `\nimport { entities } from "@nodefony/orm-core";`
      : "");
  const withImports =
    source.slice(0, importAt) + injected + source.slice(importAt);

  // L'ancre est recalculée : les imports viennent de décaler le fichier.
  const shiftedAt =
    anchorRe.exec(withImports)?.index ?? findModuleClassAnchor(withImports);
  if (shiftedAt === undefined) {
    throw new Error(
      `point d'insertion perdu dans ${indexPath} — ajoute à la main :\n${manual}`,
    );
  }
  const wired =
    withImports.slice(0, shiftedAt) +
    `@entities([${className}])\n` +
    withImports.slice(shiftedAt);
  writer.write(indexPath, wired);
}

/**
 * Déclare un greffon dans le `plugins` de `.prettierrc.json`, s'il n'y est pas.
 * Seul point d'écriture du greffon d'un moteur front, pour `create app` comme
 * pour `create front` : le gabarit `.prettierrc.json` reste du JSON pur, que
 * l'outillage du dépôt relit tel quel.
 *
 * Une config absente, ou qui n'est pas un objet JSON (format choisi par
 * l'utilisateur : `.prettierrc.mjs`, YAML…), n'est pas touchée — on ne
 * réécrit pas ce qu'on ne sait pas relire.
 *
 * @param rcPath - chemin absolu de `.prettierrc.json`.
 * @param plugin - nom du paquet du greffon.
 * @param writer - écrivain du scaffold (lecture de l'écriture en attente comprise).
 * @returns `true` quand le fichier a été modifié.
 */
export function wirePrettierPlugin(
  rcPath: string,
  plugin: string,
  writer: ScaffoldWriter,
): boolean {
  if (!writer.exists(rcPath)) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(writer.read(rcPath));
  } catch {
    return false;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return false;
  }
  const current: unknown = Reflect.get(parsed, "plugins");
  const plugins: unknown[] = Array.isArray(current) ? current : [];
  if (plugins.includes(plugin)) return false;
  Reflect.set(parsed, "plugins", [...plugins, plugin]);
  writer.write(rcPath, `${JSON.stringify(parsed, null, 2)}\n`);
  return true;
}

/**
 * Fait couvrir un front AJOUTÉ par le `tsconfig.json` de sa cible, comme si
 * elle était née avec : entrée `include`, option `jsx` du moteur, et les types
 * `vite/client` — application comme MODULE : le front importe des feuilles de
 * style et une image, que `tsgo` refuse sans eux (TS2882, TS2307). Réservés à
 * l'application, ils faisaient échouer le `typecheck` de tout module à front
 * React ou Angular ; Vue et Svelte ne passaient que grâce à leur shim.
 *
 * Sans elle, `create front` sur une application née sans front livrait des
 * `.tsx` que `npm run typecheck` ne lisait pas, et que le lint typé lisait sans
 * `lib` — `toSorted()`, exigé par ce même lint, y devenait une erreur (#515).
 *
 * Le fichier porte des commentaires : il est édité par motifs ciblés, jamais
 * réécrit par `JSON.parse`. Une entrée qui ne peut pas être posée (fichier
 * remanié à la main) est NOMMÉE dans la note rendue, jamais sautée en silence.
 *
 * @param tsconfigPath - le `tsconfig.json` de la cible
 * @param needs - ce que le moteur exige ({@link FRONTEND_PARAMS})
 * @param writer - l'écrivain transactionnel du scaffold
 * @returns `changed` si le fichier a été réécrit, et la note des manques
 */

function wireFrontTsconfig(
  tsconfigPath: string,
  needs: { include: string; jsx: string | null },
  writer: ScaffoldWriter,
): { changed: boolean; note: string | null } {
  const missing: string[] = [];
  const wanted = [
    `"${needs.include}" dans include`,
    ...(needs.jsx === null ? [] : [`"jsx": "${needs.jsx}"`]),
    `"vite/client" dans types`,
  ];
  if (!writer.exists(tsconfigPath)) {
    return {
      changed: false,
      note: `tsconfig.json introuvable — à poser pour que le typecheck voie le front : ${wanted.join(", ")}`,
    };
  }
  let src = writer.read(tsconfigPath);
  const before = src;
  // Ajoute une valeur à un tableau de chaînes nommé, vide ou non, sans
  // laisser de virgule finale (le fichier doit rester du JSON valide). Un
  // tableau écrit une entrée par ligne le RESTE : recoller la première sur la
  // ligne du crochet rendait un fichier que le formateur du projet refuse.
  const addToArray = (key: string, value: string, first: boolean): boolean => {
    const re = new RegExp(`("${key}"\\s*:\\s*\\[)([^\\]]*)(\\])`, "u");
    const m = re.exec(src);
    if (m === null) return false;
    const raw = m[2] ?? "";
    const inner = raw.trim();
    let items: string;
    if (inner === "") {
      items = `"${value}"`;
    } else if (raw.includes("\n")) {
      const indent = /\n([ \t]*)\S/u.exec(raw)?.[1] ?? "    ";
      const tail = raw.slice(raw.trimEnd().length);
      items = first
        ? `\n${indent}"${value}",${raw}`
        : `${raw.trimEnd()},\n${indent}"${value}"${tail}`;
    } else {
      items = first ? `"${value}", ${inner}` : `${inner}, "${value}"`;
    }
    src = src.replace(re, () => `${m[1] ?? ""}${items}${m[3] ?? ""}`);
    return true;
  };
  if (!src.includes(`"${needs.include}"`)) {
    if (!addToArray("include", needs.include, true)) {
      missing.push(`"${needs.include}" dans include`);
    }
  }
  if (needs.jsx !== null && !/"jsx"\s*:/u.test(src)) {
    const co = /("compilerOptions"\s*:\s*\{)/u;
    if (co.test(src)) {
      src = src.replace(co, `$1\n    "jsx": "${needs.jsx}",`);
    } else {
      missing.push(`"jsx": "${needs.jsx}"`);
    }
  }
  if (!src.includes(`"vite/client"`)) {
    if (!addToArray("types", "vite/client", false)) {
      missing.push(`"vite/client" dans types`);
    }
  }
  const changed = src !== before;
  if (changed) writer.write(tsconfigPath, src);
  return {
    changed,
    note:
      missing.length === 0
        ? null
        : `tsconfig.json : à poser à la main pour que le typecheck voie le front — ${missing.join(", ")}`,
  };
}

/**
 * Ajoute `step` à la FIN du script `name` d'un manifeste, s'il n'y est pas déjà.
 *
 * Ce que l'utilisateur a écrit avant reste en place ; un script absent n'est pas
 * inventé (la cible a pu le retirer exprès), l'appelant le signale.
 *
 * @param scripts - le champ `scripts` du manifeste, tel que lu.
 * @param name - le script à compléter.
 * @param step - la commande à enchaîner par `&&`.
 * @returns vrai si le script a été modifié.
 */
function appendScriptStep(
  scripts: unknown,
  name: string,
  step: string,
): boolean {
  if (!isPlainObject(scripts)) return false;
  const current = scripts[name];
  if (typeof current !== "string" || current.includes(step)) return false;
  scripts[name] = `${current} && ${step}`;
  return true;
}

/**
 * Scaffold IN-PROJECT d'un frontend Vite (`create front`) : pose la coquille
 * HTML (la MÊME brique que `create app`), l'entry du framework choisi, le
 * controller de page (`renderDocument` + nonce CSP) et le registrar d'entry ;
 * câble `@controllers` et le hook `onKernelBoot` de la cible ; complète les
 * deps npm du framework (catalogue UNIQUE `FRONTEND_PARAMS`).
 *
 * @throws hors projet, cible inconnue, ou cible portant DÉJÀ un front
 *   (`frontend/index.html` — ce scaffold pose l'INITIAL, il ne fusionne pas).
 *   `@nodefony/frontend` absent n'est PAS un refus : il est posé — en pair
 *   dans un module, en dépendance et au manifeste dans l'application.
 */
function runFrontScaffold(
  request: IScaffoldRequest,
  answers: TScaffoldAnswers,
  packageRoot: string,
  nodefonyVersion: string,
  writer: ScaffoldWriter,
): IScaffoldResult {
  const projectRoot = findProjectRoot(request.dir, (file) =>
    writer.exists(file),
  );
  if (!projectRoot) {
    throw new Error(
      "aucun projet Nodefony ici (nodefony.config.ts introuvable en remontant) — " +
        "lance la commande depuis une app (créée par `nodefony create app`)",
    );
  }
  const target = resolveScaffoldTarget(
    projectRoot,
    String(answers.module ?? ""),
    writer,
  );
  if (writer.exists(path.join(target.dir, "frontend", "index.html"))) {
    throw new Error(
      `${target.name} porte déjà un front (frontend/index.html) — ce scaffold ` +
        `pose la coquille et l'entry INITIALES ; pour une page de plus, ajoute ` +
        `une entry au registerEntry existant et un controller de page`,
    );
  }
  const manifest = readPackageManifest(
    path.join(target.dir, "package.json"),
    writer,
  );
  const targetDeps = dependencyNames(manifest);
  // `@nodefony/frontend` absent : le générateur le POSE, il ne renvoie pas
  // éditer à la main ce qu'il sait écrire. Un module local le déclare en pair
  // (il résout depuis l'arbre de l'application) ; l'APPLICATION le porte en
  // dépendance et dans son manifeste `modules` — c'est ce qui le charge. Une
  // application `--preset minimal` née sans front était refusée ici, module
  // ou racine, alors que rien ne s'opposait à l'ajout.
  const addFrontendPeer =
    target.kind === "module" && !targetDeps.has("@nodefony/frontend");
  const wireAppFrontend = !readAppDependencyNames(projectRoot, writer).has(
    "@nodefony/frontend",
  );
  const frontend = answers.frontend as Exclude<TFrontendChoice, "none">;
  const front = FRONTEND_PARAMS[frontend];
  const base = String(answers.name);
  const pascal = toPascalCase(base);
  const nameClass = `${pascal}Controller`;
  const kebab = toKebabCase(base);
  const route = String(answers.route) || `/${kebab}`;
  const eta = new Eta(ETA_OPTIONS);
  const written: string[] = [];
  // La page rendue ici est la MÊME que celle de `create app --frontend` : une
  // seule rédaction, donc une seule à corriger. Elle a été tenue en deux
  // exemplaires — une vitrine qui montrait la liaison temps réel du moteur, et
  // un squelette de dix-huit lignes qui n'en montrait rien — si bien qu'un
  // agent parti de `create front` recomposait à la main une résolution d'URL
  // que `NodefonySocket` fait déjà, et coupait la socket PARTAGÉE de la page en
  // croyant libérer son abonnement.
  //
  // Ce que la page MONTRE dépend de ce que l'application porte VRAIMENT : une
  // capacité se CONSTATE dans les manifestes, elle ne se déduit pas d'un preset
  // que cette commande ne connaît pas. L'union des deux manifestes est la bonne
  // lecture — la cible peut être un module workspace, qui résout depuis l'arbre
  // de l'application sans rien installer pour lui-même. Sans `@nodefony/
  // realtime` ni `@nodefony/security`, la page se rabat sur ses preuves de base
  // plutôt que d'afficher des cartes qui ne répondront jamais.
  const reachableDeps = new Set([
    ...targetDeps,
    ...readAppDependencyNames(projectRoot, writer),
  ]);
  const complete =
    reachableDeps.has("@nodefony/realtime") &&
    reachableDeps.has("@nodefony/security");
  const data = {
    nameClass,
    pascal,
    kebab,
    // Nom de l'entry Vite (même clé que `create app` — le registrar est partagé).
    entryName: kebab,
    route,
    frontend,
    front,
    // Titre de la coquille HTML (même clé que `create app`).
    appName: target.name,
    // Même drapeau que `create app`, pour la même page (cf ci-dessus).
    complete,
    // Même accueil de développement que `create app`. Le mot de passe admin
    // n'est PAS connu ici (tiré à `create app`) : la carte du compte renvoie
    // au fichier qui le porte.
    installCommand: createAppCommand("", nodefonyVersion),
    // La démo non installée se nomme sur l’accueil de développement (#797).
    learnCommand: demoAppCommand(nodefonyVersion),
    nodeRange: NODE_ENGINE_LABEL,
    loginPage: { path: LOGIN_PAGE_PATH, skins: LOGIN_PAGE_SKINS },
  };
  const tokens = { __NAME__: nameClass, __PASCAL__: pascal };
  renderLayer(
    eta,
    path.join(packageRoot, "templates", "shared", "front-shell"),
    target.dir,
    data,
    written,
    writer,
    tokens,
  );
  renderLayer(
    eta,
    path.join(packageRoot, "templates", "front", "base"),
    target.dir,
    data,
    written,
    writer,
    tokens,
  );
  // Même déclaration d'entry que `create app` (source unique).
  renderLayer(
    eta,
    path.join(packageRoot, "templates", "shared", "front-registrar"),
    target.dir,
    data,
    written,
    writer,
    tokens,
  );
  // Feuille de style de la page — couche PARTAGÉE avec `create app`.
  // Seul le sous-dossier `frontend/` est rendu : `app/frontend/shared` porte
  // aussi le controller de page de l'app, et `create front` a le sien, nommé.
  // `renderLayer` pousse des chemins RELATIFS à SA source : rendre ce
  // sous-dossier dans `frontend/` annoncerait « src/showcase.css » là où
  // l'utilisateur ouvrira « frontend/src/showcase.css ». On recale les seules
  // entrées que cette couche ajoute — la liste affichée est la carte que
  // l'utilisateur suit ensuite, un chemin faux l'envoie chercher ailleurs.
  const brandLayerStart = written.length;
  renderLayer(
    eta,
    path.join(
      packageRoot,
      "templates",
      "app",
      "frontend",
      "shared",
      "frontend",
    ),
    path.join(target.dir, "frontend"),
    data,
    written,
    writer,
    tokens,
  );
  for (let i = brandLayerStart; i < written.length; i += 1) {
    const file = written[i];
    if (file !== undefined) written[i] = path.join("frontend", file);
  }
  // Le favicon que la coquille HTML déclare (`/favicon.ico`) vit dans le
  // `public/` de l'APPLICATION, servi à la racine — y compris quand le front
  // va dans un module. Posé seulement s'il manque : une application qui a
  // déjà le sien l'a choisi.
  for (const rel of writeBrandAssets(
    writer,
    packageRoot,
    projectRoot,
    ["favicon"],
    true,
  )) {
    written.push(path.relative(target.dir, path.join(projectRoot, rel)));
  }
  // La page du moteur — MÊME gabarit que `create app --frontend` (source unique).
  renderLayer(
    eta,
    path.join(packageRoot, "templates", "app", "frontend", frontend),
    target.dir,
    data,
    written,
    writer,
    tokens,
  );
  // Même point de montage que `create app` (source unique).
  renderLayer(
    eta,
    path.join(packageRoot, "templates", "shared", "front-entry", frontend),
    target.dir,
    data,
    written,
    writer,
    tokens,
  );
  if (frontend === "angular") {
    renderLayer(
      eta,
      path.join(packageRoot, "templates", "shared", "ng-app-tsconfig"),
      target.dir,
      data,
      written,
      writer,
      tokens,
    );
  }
  if (frontend === "vue") {
    renderLayer(
      eta,
      path.join(packageRoot, "templates", "shared", "vue-shim"),
      target.dir,
      data,
      written,
      writer,
      tokens,
    );
  }
  if (frontend === "svelte") {
    renderLayer(
      eta,
      path.join(packageRoot, "templates", "shared", "svelte-shim"),
      target.dir,
      data,
      written,
      writer,
      tokens,
    );
  }
  // Deps du framework (catalogue unique) — ajoutées SEULEMENT si absentes
  // (jamais de bump silencieux d'une version choisie par l'utilisateur).
  const added: string[] = [];
  const addDeps = (block: string, entries: Record<string, string>) => {
    // Rien à poser : ne pas créer un bloc vide dans le manifeste de la cible
    // (`deps` l'est pour les trois frameworks — cf FRONTEND_PARAMS).
    if (Object.keys(entries).length === 0) return;
    const deps = ensureObjectField(manifest, block);
    for (const [name, version] of Object.entries(entries)) {
      if (!targetDeps.has(name)) {
        deps[name] = version;
        added.push(name);
      }
    }
  };
  addDeps("dependencies", front.deps);
  addDeps("devDependencies", front.devDeps);
  // Un module local résout depuis l'arbre de l'app : la brique s'y déclare en
  // PEER (comme les autres du gabarit de module), jamais en dependency — rien
  // ne s'installe dans un workspace pour son compte propre.
  if (addFrontendPeer) {
    addDeps("peerDependencies", {
      "@nodefony/frontend": frameworkPeerRange(nodefonyVersion),
    });
  }
  // Le bundle de PRODUCTION du front doit entrer dans `npm run build`. Le
  // gabarit du manifeste ne pose `&& nodefony frontend:build` que si l'app naît
  // AVEC un front (`templates/app/base/package.json.tpl`) : une application
  // créée sans front puis enrichie ici ne bâtissait jamais ses assets. Rien ne
  // le disait — en développement Vite sert la page, et le manque n'apparaît
  // qu'en production, là où il n'y a plus de serveur de développement pour
  // rattraper. Le script n'est touché que s'il lui manque l'étape, et la
  // commande y est ajoutée à la FIN : ce que l'utilisateur a écrit avant reste.
  //
  // 🔴 Dans le manifeste de l'APPLICATION, jamais dans celui d'un module :
  // `frontend:build` est une commande de l'application, qui bâtit TOUTES les
  // entrées déclarées — celles des modules comprises. Posée dans le script
  // d'un module, elle sortait en « unknown command » (64) et cassait le
  // `npm run build` de l'application entière dès qu'un module portait un front.
  const appManifest =
    target.kind === "app"
      ? manifest
      : readPackageManifest(path.join(projectRoot, "package.json"), writer);
  let appManifestChanged = false;
  let frontendWireNote: string | null = null;
  if (wireAppFrontend) {
    ensureObjectField(appManifest, "dependencies")["@nodefony/frontend"] =
      `^${nodefonyVersion}`;
    if (!added.includes("@nodefony/frontend")) {
      added.push("@nodefony/frontend");
    }
    appManifestChanged = true;
    const configPath = path.join(projectRoot, "nodefony.config.ts");
    frontendWireNote = wireModuleManifest(
      configPath,
      "@nodefony/frontend",
      writer,
      {
        configInputType: "IFrontendConfigInput",
        comment:
          "// Builder Vite + statics : sert les fronts de l'application (HMR en dev,\n    // build pré-compilé en prod) — posé par `nodefony create front`.",
      },
    );
    if (frontendWireNote === null) {
      written.push(path.relative(target.dir, configPath));
    }
  }
  // Un monorepo établi a sa propre chaîne de construction (turbo, nx…) : ses
  // scripts racine ne sont pas à nous, on n'y greffe rien — on le DIT.
  const packagesRepository = isPackagesRepository(projectRoot, writer);
  const buildWired =
    !packagesRepository &&
    appendScriptStep(
      appManifest.data["scripts"],
      "build",
      "nodefony frontend:build",
    );
  const scripts = manifest.data["scripts"];
  // Même geste pour le contrôle des composants : une cible née sans front n'a
  // qu'un `tsgo` dans son `typecheck`, aveugle aux `.vue`/`.svelte`/gabarits.
  const typecheckWired =
    front.componentTypecheck !== null &&
    appendScriptStep(scripts, "typecheck", front.componentTypecheck);
  const sameManifest = appManifest === manifest;
  const appDirty = buildWired || appManifestChanged;
  if (added.length > 0 || (sameManifest && appDirty) || typecheckWired) {
    writePackageManifest(manifest, writer);
    written.push("package.json");
  }
  if (appDirty && !sameManifest) {
    writePackageManifest(appManifest, writer);
    written.push(
      path.relative(target.dir, path.join(projectRoot, "package.json")),
    );
  }
  // Le typecheck et le lint typé doivent VOIR le front ajouté, comme si la
  // cible était née avec (#515) — `vite/client` compris, module ou application
  // (cf `wireFrontTsconfig`).
  //
  // Le greffon Prettier du moteur : installé (`devDeps`) ne suffit pas, il se
  // DÉCLARE dans la config du projet, à la racine — c'est là que `format`
  // lit, module ou application.
  if (front.prettierPlugin !== null) {
    const rcPath = path.join(projectRoot, ".prettierrc.json");
    if (wirePrettierPlugin(rcPath, front.prettierPlugin, writer)) {
      written.push(path.relative(target.dir, rcPath));
    }
  }
  const tsWire = wireFrontTsconfig(
    path.join(target.dir, "tsconfig.json"),
    {
      include: front.tsInclude,
      jsx: front.tsJsx,
    },
    writer,
  );
  if (tsWire.changed) written.push("tsconfig.json");
  const indexPath = path.join(target.dir, "index.ts");
  wireDecoratorList(
    indexPath,
    "controllers",
    nameClass,
    `./nodefony/controllers/${nameClass}`,
    writer,
  );
  const wireNote = wireKernelBootCall(
    indexPath,
    `register${pascal}Entry`,
    `./nodefony/frontend/register${pascal}Entry`,
    writer,
  );
  written.push("index.ts");
  // La porte de l'app nomme le sous-chemin client de son moteur front
  // (`nodefony/vue`, `nodefony/react`…). Une app née SANS front n'en nommait
  // aucun, et rien ne la rafraîchissait en lui en ajoutant un : l'agent
  // cherchait alors un chemin qui n'existe pas, puis réécrivait à la main ce
  // que le paquet fournit. Bornée au bloc entre marqueurs, comme partout.
  //
  // Rendue APRÈS les écritures du front : la détection du moteur lit les
  // dépendances de l'application, que cette passe vient justement de compléter.
  const agentsPath = path.join(projectRoot, "AGENTS.md");
  if (writer.exists(agentsPath)) {
    refreshProjectAgents(
      eta,
      packageRoot,
      projectRoot,
      nodefonyVersion,
      written,
      writer,
    );
  }
  const notes = [
    `page ${route} (GET — controller ${nameClass}, entry Vite « ${kebab} »)`,
    ...(added.length > 0
      ? [`dépendances ajoutées au package.json : ${added.join(", ")}`]
      : []),
    ...(wireNote ? [wireNote] : []),
    ...(frontendWireNote ? [frontendWireNote] : []),
    ...(packagesRepository
      ? [
          "dépôt de paquets : script « build » racine NON modifié (sa chaîne lui appartient) — le front se bâtit par `nodefony frontend:build`",
        ]
      : []),
    ...(tsWire.note ? [tsWire.note] : []),
    ...(front.componentTypecheck !== null &&
    !(isPlainObject(scripts) && typeof scripts["typecheck"] === "string")
      ? [
          `script « typecheck » absent — à poser pour contrôler les composants : tsgo --noEmit && ${front.componentTypecheck}`,
        ]
      : []),
  ];
  // Les dépendances ajoutées REMONTENT (`depsAdded`), comme pour `create
  // entity` : c'est ce fait qui fait installer la commande. Laissées dans une
  // note, React et Vite restaient déclarés et absents — et le premier `verify`
  // échouait au typecheck sur `Cannot find module 'react'` (#652).
  return {
    dest: target.dir,
    files: written.sort(),
    linked: [],
    notes,
    depsAdded: added,
  };
}

/**
 * Câble un appel dans le hook `onKernelBoot()` de l'`index.ts` cible : import
 * de la fonction + soit INSERTION d'un hook complet (s'il n'existe pas — le
 * layout des index générés est connu), soit note actionnable (un hook existant
 * n'est JAMAIS édité : on ne réécrit pas du code utilisateur).
 *
 * @returns note à afficher si un geste manuel reste nécessaire, sinon `null`.
 */
export function wireKernelBootCall(
  indexPath: string,
  fnName: string,
  importPath: string,
  writer: ScaffoldWriter,
): string | null {
  const source = writer.read(indexPath);
  const importLine = `import { ${fnName} } from "${importPath}";`;
  const importAt = lastImportEnd(source);
  if (importAt === undefined) {
    return `ajoute à la main : ${importLine} + ${fnName}(this); dans onKernelBoot()`;
  }
  const withImport =
    source.slice(0, importAt) + `\n${importLine}` + source.slice(importAt);
  if (/onKernelBoot\s*\(/u.test(withImport)) {
    // Hook déjà présent : on pose l'import (inoffensif) mais l'appel est un
    // geste HUMAIN — éditer une méthode existante à l'aveugle = corruption.
    writer.write(indexPath, withImport);
    return `onKernelBoot() existe déjà dans index.ts — ajoute : ${fnName}(this);`;
  }
  const hook =
    `\n  /**\n` +
    `   * Déclare l'entry frontend auprès du FrontendService — AVANT\n` +
    `   * onKernelReady pour que le superviseur Vite démarre avec elle.\n` +
    `   */\n` +
    `  override async onKernelBoot(): Promise<this> {\n` +
    `    ${fnName}(this);\n` +
    `    return this;\n` +
    `  }\n`;
  // Fin de classe = la dernière `}` AVANT `export default` (layout des index
  // générés par create app/module). Introuvable → geste manuel, jamais un
  // fichier corrompu. Chaque tour du groupe consomme EXACTEMENT un saut de
  // ligne : `\s*\n+` se disputait les mêmes `\n` (temps quadratique, CodeQL).
  const closer = /\n\}(?:[^\S\n]*\n)+export default /u.exec(withImport);
  if (closer?.index === undefined) {
    writer.write(indexPath, withImport);
    return (
      `fin de classe introuvable dans index.ts — ajoute à la main le hook :\n` +
      `  override async onKernelBoot(): Promise<this> { ${fnName}(this); return this; }`
    );
  }
  const wired =
    withImport.slice(0, closer.index) +
    hook +
    withImport.slice(closer.index + 1);
  writer.write(indexPath, wired);
  return null;
}
