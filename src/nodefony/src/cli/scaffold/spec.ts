/**
 * Spec DÉCLARATIVE du scaffold — la source unique des choix de création.
 *
 * Les questions sont des DONNÉES (JSON-able, zéro fonction) : le même contrat
 * alimente les TROIS fronts de création —
 *   1. CLI rapide     : flags argv → réponses (`--preset minimal --frontend react`) ;
 *   2. CLI interactif : `interactive.ts` rend chaque question en readline natif ;
 *   3. Studio         : un endpoint data plane sert `getScaffoldSpec()` en JSON,
 *      le formulaire React poste les réponses au MÊME moteur (`engine.ts`).
 *
 * ⚠️ **Deux fronts sur trois se servent seuls** : l'interactif et Studio LISENT
 * cette spec, donc une question ajoutée y apparaît sans qu'on les touche. La
 * voie FLAGS, elle, a une analyse écrite à la main (`parseCreateArgv`) : une
 * question sans drapeau est servie à l'humain et REFUSÉE au script, sans un mot
 * — c'est arrivé. Le drapeau se déduit de la clé (`maClé` → `--ma-cle`), sauf
 * mention `flag` ; et un test du dépôt refuse toute question qu'aucun drapeau
 * ne sert.
 */

/** Une question de scaffold — champ `pattern` en string (JSON-able, validation partagée). */
import { AGENT_TARGETS } from "../agentTargets";
import { PACKAGE_MANAGERS } from "../packageManager";

/**
 * Capacités de l'environnement, telles que le MOTEUR les voit — ce qu'un front
 * ne peut pas deviner (cf `IScaffoldQuestion.askIf`).
 */
export interface IScaffoldCaps {
  /** Un checkout du framework est résolvable (mode `--link`). */
  hasCheckout: boolean;
  /**
   * Le projet courant persiste en SQL (Drizzle).
   *
   * Absent = vrai : hors projet, ou sans ORM déclaré, rien ne dit que les
   * questions de table sont sans objet — et les taire à tort retirerait un
   * choix en silence. Seule une application Mongoose SANS Drizzle le rend faux.
   */
  hasSqlOrm?: boolean;
}

/** Nom d'une capacité d'environnement ({@link IScaffoldCaps}). */
export type TScaffoldCap = keyof IScaffoldCaps;

/**
 * La question est-elle posée dans CET environnement ?
 *
 * Une seule lecture pour le dialogue, le récapitulatif et l'aide : trois
 * copies du même test divergeraient à la première capacité ajoutée.
 *
 * @param question - la question de la spec
 * @param caps - les capacités constatées
 * @returns `false` si sa capacité est explicitement absente
 */
export function capAllows(
  question: Pick<IScaffoldQuestion, "askIf">,
  caps: IScaffoldCaps,
): boolean {
  return question.askIf === undefined || caps[question.askIf] !== false;
}

export interface IScaffoldQuestion {
  key: string;
  /** Libellé montré tel quel par le CLI interactif et Studio. */
  label: string;
  /**
   * `"list"` = plusieurs valeurs indépendantes, chacune conservée entière.
   *
   * Distinct de `"string"` pour une raison qui se paie cher autrement : les
   * réponses sont normalisées en texte, et deux valeurs concaténées deviennent
   * indiscernables d'une seule. Deux index de deux colonnes se fondraient ainsi en
   * un index de quatre — du code qui compile et n'indexe pas ce qu'on croit.
   */
  type: "string" | "boolean" | "choice" | "list";
  /** Choix ordonnés (type "choice") — le premier N'est PAS forcément le défaut. */
  choices?: { value: string; label: string; hint?: string }[];
  default: string | boolean | string[];
  /**
   * Ce que l'outil DIT au moment où il pose la question — jamais dans une page
   * annexe.
   *
   * Réservé à ce qu'un `hint` de choix ne peut pas porter : ce qui vaut pour la
   * question ENTIÈRE. Typiquement, dire qu'un choix se change — un choix
   * réversible n'a pas besoin d'oracle, encore faut-il que quelqu'un le dise.
   *
   * 🔴 Sans elle, un agent devant quatre options équivalentes tranche quand
   * même, sur son biais d'entraînement, et fabrique une justification après
   * coup : un choix arbitraire présenté comme motivé, le pire des deux mondes.
   */
  note?: string;
  /** Regex source (sans flags) que la valeur string doit satisfaire. */
  pattern?: string;
  /** Message d'aide affiché si la validation échoue. */
  patternHint?: string;
  /**
   * Condition d'affichage par CAPACITÉ d'environnement (JSON-able — pas de
   * fonction) : la question n'est posée que si le front la déclare vraie.
   * `hasCheckout` = un checkout nodefony-core est résolvable (mode --link).
   * `hasSqlOrm` = le projet persiste en SQL (Drizzle) — une question de table
   * n'a rien à demander à une application MongoDB.
   *
   * Seul `hasCheckout` est FORCÉ par le moteur (`link` → `false`). Une question
   * `hasSqlOrm` non satisfaite est seulement TUE par le dialogue et le récap :
   * une valeur passée en option reste lue, pour que le moteur la refuse en le
   * disant plutôt que de l'avaler.
   */
  askIf?: TScaffoldCap;
  /**
   * Condition d'affichage par RÉPONSE PRÉCÉDENTE (JSON-able) : la question n'est
   * posée que si `key` a déjà pour valeur `equals`. Distinct d'`askIf`, qui
   * interroge l'ENVIRONNEMENT (un checkout est-il là ?) là où celle-ci exprime
   * une dépendance entre deux choix de la même création.
   *
   * Non satisfaite, la question n'est ni posée ni honorée : sa valeur retombe au
   * DÉFAUT de la spec. Une réponse portant sur ce qui ne sera pas généré n'a pas
   * de sens à conserver — `--database postgres --preset minimal` ne rend aucun
   * `compose.yaml` où mettre un service.
   *
   * La question référencée doit précéder celle-ci : le moteur comme le dialogue
   * résolvent les questions dans l'ordre de la spec.
   */
  askWhen?: { key: string; equals: string };
  /**
   * Source des choix RÉELS de cette question, dans le projet courant (JSON-able,
   * même esprit qu'`askIf`).
   *
   * Certaines réponses ne sont connues que du projet : les connecteurs qu'il
   * déclare, les entités qu'il contient déjà. Les écrire dans la spec serait
   * faux le lendemain. La question désigne donc une clé de
   * `getScaffoldContext()`, et chaque front l'hydrate à sa manière — Studio en
   * liste déroulante, le terminal en choix numérotés, `--describe-json` en
   * embarquant le contexte.
   *
   * Sans cela, `ref:` et `--connector` restent du texte libre : une faute de
   * frappe passe le scaffold et ne se voit qu'au démarrage suivant. Idem pour
   * la cible (`targets`) : en texte libre, `app` paraissait la réponse évidente
   * et se faisait refuser APRÈS tout le dialogue, la liste des cibles connue
   * mais réservée au message d'erreur.
   */
  optionsFrom?: "connectors" | "entities" | "targets";
  /**
   * La réponse se COMPOSE en plusieurs questions au lieu de s'écrire d'un bloc.
   *
   * `entityFields` : le dialogue du terminal demande les champs un par un
   * (`entityFieldsDialog.ts`) et rend la même ligne de grammaire que la
   * commande aurait reçue. La réponse, elle, ne change pas de forme — un script
   * ou Studio continuent de la fournir entière.
   */
  compose?: "entityFields";
  /**
   * Réglage **avancé** : jamais posé en dialogue (son défaut est sûr), mais piloté par
   * une option de la ligne de commande — et proposé par Studio dans un repli.
   *
   * Pourquoi ce drapeau plutôt que sortir la question de la spec : c'est la spec qui
   * porte les défauts, la validation et les valeurs permises. Une option absente d'ici
   * serait silencieusement ignorée par le moteur (`resolveAnswers` ne garde que les
   * clés déclarées) — le pire des deux mondes.
   */
  advanced?: boolean;
  /**
   * Nom du drapeau de ligne de commande, quand il ne se DÉDUIT pas de la clé.
   *
   * La convention est `maClé` → `--ma-cle`, et elle couvre presque tout. Restent
   * les cas où le drapeau dit l'inverse (`timestamps` se règle par
   * `--no-timestamps` : le défaut est vrai, seul le retrait se nomme) ou porte
   * un autre mot (`uniqueIndex` → `--unique`, répétable).
   *
   * 🔴 **Pourquoi ce champ existe plutôt qu'une table dans un test** : sans lui,
   * rien ne relie une question à sa voie « script », et une question ajoutée
   * sans drapeau est servie à l'humain, refusée au script — sans un mot. C'est
   * arrivé (`agents`). Le déclarer ICI rend le contrôle possible depuis la spec
   * elle-même, et l'affirmation de l'en-tête enfin vraie.
   */
  flag?: string;
}

/**
 * Le drapeau de ligne de commande qui sert une question.
 *
 * La convention est `maClé` → `--ma-cle` ; {@link IScaffoldQuestion.flag} la
 * surcharge quand le drapeau dit l'inverse (`--no-timestamps`) ou porte un
 * autre mot (`--unique`).
 *
 * 🔴 Cette règle vivait dans le BANC, pas dans le produit — écrite dans le
 * contrôle « une question qu'aucun flag ne sert est inatteignable ». Un banc
 * qui porte une règle rend le banc juste et le produit muet : l'aide de
 * `create` recopiait donc les drapeaux à la main, et rien ne l'obligeait à
 * suivre la spec.
 *
 * @param question - la question déclarée par la spec.
 * @returns le drapeau, tiret double compris.
 */
export function flagFor(question: IScaffoldQuestion): string {
  return (
    question.flag ??
    `--${question.key.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`)}`
  );
}

/** Spec d'un type de scaffold (`app` aujourd'hui ; `module`/`controller`/`entity` suivent). */
export interface IScaffoldTypeSpec {
  type: string;
  description: string;
  questions: IScaffoldQuestion[];
}

/** Frameworks front supportés par `@nodefony/frontend` (builder Vite multi-framework). */
export const FRONTEND_CHOICES = [
  "none",
  "react",
  "vue",
  "angular",
  "svelte",
] as const;
export type TFrontendChoice = (typeof FRONTEND_CHOICES)[number];

/** Presets d'app : la vitrine complète (défaut) ou la base saine http+framework. */
export const PRESET_CHOICES = ["complete", "minimal"] as const;
export type TPresetChoice = (typeof PRESET_CHOICES)[number];

/**
 * Base SQL de développement — le dialecte que l'app vise, choisi À LA CRÉATION.
 *
 * `sqlite` reste le défaut : c'est le seul qui n'exige aucun service, et la
 * promesse du framework est qu'une app fraîche démarre sans rien allumer. Les
 * trois autres ne changent RIEN dans le code de l'app (l'ORM déduit le dialecte
 * du scheme de `NF_DATABASE_URL`) — ils décident du service que l'infra de dev
 * fournit, et de l'URL qui la joint.
 */
/**
 * Licences proposées à la création — identifiants SPDX.
 *
 * `UNLICENSED` reste le DÉFAUT, et c'est un choix : une application naît
 * privée (`"private": true`), et accorder des droits sur le code de quelqu'un
 * d'autre sans qu'il l'ait demandé serait une décision prise à sa place.
 *
 * La liste est volontairement courte — les quatre permissives que l'on copie
 * dans un projet tiers sans y réfléchir. Une licence à obligations (GPL, AGPL,
 * MPL) est un choix militant qui ne se prend pas par défaut d'option : le
 * fichier rendu dit comment le remplacer.
 *
 * 🔴 Chaque valeur DOIT avoir son gabarit `templates/app/licenses/<valeur>/LICENSE.tpl`.
 * Une entrée ajoutée ici sans son dossier ferait échouer la création APRÈS
 * l'écriture des autres fichiers — le test `create.test.ts` apparie les deux.
 */
export const LICENSE_CHOICES = [
  "UNLICENSED",
  "MIT",
  "Apache-2.0",
  "BSD-3-Clause",
  "ISC",
] as const;
export type TLicenseChoice = (typeof LICENSE_CHOICES)[number];

export const DATABASE_CHOICES = [
  "sqlite",
  "postgres",
  "mariadb",
  "mysql",
  "mongodb",
] as const;
export type TDatabaseChoice = (typeof DATABASE_CHOICES)[number];

/** Libellé et indication d'un choix — tout ce qu'il porte, hormis sa valeur. */
export interface IChoiceText {
  label: string;
  hint?: string;
}

/**
 * Compose les choix d'une question À PARTIR de la constante qui les énumère.
 *
 * La liste n'existe qu'UNE fois : la constante, qui type aussi la réponse
 * (`TDatabaseChoice`…) et indexe les paramètres du moteur. Recopier ses
 * valeurs dans la question laissait les deux diverger sans un mot — une base
 * retirée de la constante restait acceptée par la validation, qui lit la
 * question. Ici le compilateur refuse une valeur sans texte comme un texte sans
 * valeur (`Record` exhaustif, excès de propriété sur le littéral).
 *
 * @param values - la constante des choix, dans l'ordre d'affichage.
 * @param texts - libellé et indication de chaque valeur.
 * @returns les choix de la question, dans l'ordre de la constante.
 */
function choicesOf<T extends string>(
  values: readonly T[],
  texts: Record<T, IChoiceText>,
): { value: T; label: string; hint?: string }[] {
  return values.map((value) => ({ value, ...texts[value] }));
}

const APP_SPEC: IScaffoldTypeSpec = {
  type: "app",
  description: "Application Nodefony autonome (hors du repo framework)",
  questions: [
    {
      key: "name",
      label: "Nom de l'application (kebab-case, ex : mon-app)",
      type: "string",
      default: "",
      pattern: "^[a-z][a-z0-9-]*$",
      patternHint:
        "kebab-case attendu — minuscules, chiffres, tirets (ex : mon-app)",
    },
    {
      key: "preset",
      label: "Contenu de l'application",
      type: "choice",
      choices: choicesOf(PRESET_CHOICES, {
        complete: {
          label: "Vitrine complète (recommandé)",
          hint: "ORM + realtime + security + Studio + infra docker + tests e2e",
        },
        minimal: {
          // Ce que ce choix RETIRE, nommé — le libellé d'avant (« la base
          // saine, à faire grandir ») était vrai et n'aidait personne : il
          // laissait décider en deux secondes, sans dire qu'on décidait de
          // pouvoir authentifier quelqu'un ou persister une donnée. Le coût
          // est asymétrique — le choix prend deux secondes, sa réparation une
          // séance. La marche pour ajouter une brique ensuite vit dans
          // l'`AGENTS.md` de l'application générée, pas ici : la recopier la
          // ferait diverger.
          label: "Minimal",
          hint:
            "http + framework seulement — SANS base de données, SANS " +
            "authentification ni rôles, SANS temps réel, SANS console " +
            "d'administration (ajout manuel ensuite : voir AGENTS.md)",
        },
      }),
      default: "complete",
    },
    {
      key: "database",
      label: "Base de données de développement",
      type: "choice",
      choices: choicesOf(DATABASE_CHOICES, {
        sqlite: {
          label: "sqlite (recommandé pour démarrer)",
          hint: "aucun service à lancer — le fichier vit dans var/databases/",
        },
        postgres: {
          label: "PostgreSQL 16",
          hint: "service docker + NF_DATABASE_URL posée",
        },
        mariadb: {
          label: "MariaDB 11.4",
          hint: "fork libre de MySQL — même dialecte",
        },
        mysql: {
          label: "MySQL 8.4",
          hint: "service docker + NF_DATABASE_URL posée",
        },
        mongodb: {
          label: "MongoDB 9.0",
          hint: "documents, sans SQL — Mongoose à la place de Drizzle",
        },
      }),
      default: "sqlite",
      // L'infra de dev et le catalogue `.env` vivent dans le layer `complete` :
      // en preset minimal il n'y a ni compose.yaml ni ORM, donc rien à décider.
      askWhen: { key: "preset", equals: "complete" },
    },
    {
      key: "frontend",
      label: "Framework frontend de l'app",
      type: "choice",
      // ⭐ Chaque indication porte un CRITÈRE DE CHOIX, jamais le détail de
      // câblage. Les quatre disaient « entry Vite + HMR », « SFC + HMR »,
      // « via AnalogJS » — c'est-à-dire, quatre fois, « ça marche ». Devant
      // quatre options qui se valent, on ne tranche pas : on tire, puis on
      // motive après coup.
      //
      // ⚠️ Et surtout PAS une table « si spécification X → moteur Y » : pour
      // une application métier ordinaire, les quatre font le travail, et ce qui
      // décide n'est presque jamais dans la spécification — c'est ce que
      // l'équipe connaît, l'existant à intégrer, le système de design imposé,
      // le recrutement. Une correspondance donnerait une fausse autorité, qu'un
      // agent appliquerait avec l'aplomb d'une mesure.
      choices: choicesOf(FRONTEND_CHOICES, {
        none: {
          label: "Aucun",
          hint: "l'app ne sert que des API — `create front` en ajoute un plus tard",
        },
        react: {
          label: "React 19",
          hint:
            "le plus grand vivier de bibliothèques et de profils — le choix " +
            "par défaut d'une équipe qui n'a pas de préférence",
        },
        vue: {
          label: "Vue 3",
          hint:
            "la prise en main la plus rapide — un composant tient dans un " +
            "fichier lisible sans connaître l'outillage",
        },
        angular: {
          label: "Angular (standalone, zoneless)",
          hint:
            "le plus prescriptif : il IMPOSE une structure — un appui pour " +
            "une grosse équipe, un poids pour une petite",
        },
        svelte: {
          label: "Svelte 5",
          hint:
            "le plus petit bundle et le moins de code à l'exécution — " +
            "écosystème plus mince, à peser si tu dépends de briques toutes faites",
        },
      }),
      // 🔴 LA phrase qu'aucun outil ne dit jamais, et la plus importante des
      // deux : ce choix se CHANGE. Dans Nodefony le code métier ne dépend pas
      // du moteur — la façade cliente est isomorphe (`nodefony/react`, `/vue`,
      // `/svelte`, `/angular`), le data plane est le même, et `create front`
      // ajoute un moteur après coup.
      note:
        "Ce choix se change : le code métier ne dépend pas du moteur (façade " +
        "cliente isomorphe, même data plane), et `nodefony create front " +
        "--frontend <moteur>` en ajoute un après coup. Si rien ne départage — " +
        "ce que l'équipe connaît, l'existant, un système de design imposé — " +
        "aucun critère ne tranche ici : prends le défaut.",
      default: "none",
    },
    {
      key: "demo",
      flag: "--demo",
      label: "Installer la démo ?",
      type: "boolean",
      // false (décision de l'auteur, #747) : un projet naît PROPRE, sans rien
      // de superflu. La démo sert à APPRENDRE, dans une application jetable
      // (`create app essai --demo`) ; une fois l'apprentissage fait, elle
      // n'a plus de raison d'être. Le défaut décide aussi de l'image Docker
      // officielle, bâtie par `create app --yes` : c'est la base que d'autres
      // étendent, elle ne porte pas la démo. `--no-demo` reste accepté (sans
      // effet) pour les scripts écrits quand le défaut était l'inverse. La
      // démo exige `complete` (sécurité + temps réel) : sous `minimal` la
      // question n'est pas posée, et un `--demo` explicite est REFUSÉ.
      note:
        "Un module privé `modules/demo/` : chaque démo est une page qui montre " +
        "le code qui la fait tourner. La retirer = supprimer ce dossier et sa " +
        "ligne du manifeste.",
      default: false,
      askWhen: { key: "preset", equals: "complete" },
    },
    {
      key: "packageManager",
      label: "Gestionnaire de paquets",
      type: "choice",
      choices: choicesOf(PACKAGE_MANAGERS, {
        npm: { label: "npm", hint: "livré avec Node" },
        pnpm: {
          label: "pnpm",
          hint: "pnpm-workspace.yaml posé (modules, builds autorisés)",
        },
        yarn: { label: "yarn" },
        bun: { label: "bun" },
      }),
      // Le défaut STATIQUE est npm ; `create app` le remplace par le
      // gestionnaire qui l'a lancé (`npm_config_user_agent`, cf
      // `resolvePackageManager`) — `pnpm create nodefony` propose pnpm. Ce
      // choix décide de ce que l'app ÉCRIT (fichier de workspace, overrides au
      // format de l'outil) et de ce que `create` LANCE ensuite.
      note:
        "Par défaut, celui qui a lancé la commande (`pnpm create nodefony` → " +
        "pnpm), sinon npm. Il décide de ce que l'app écrit pour lui " +
        "(`pnpm-workspace.yaml`, overrides) et de l'outil qui installe et construit.",
      default: "npm",
    },
    {
      key: "link",
      label:
        "Câbler les paquets nodefony sur le checkout local (dev framework) ?",
      type: "boolean",
      // false : un moteur ne réécrit JAMAIS des deps en file: sans demande
      // EXPLICITE (interactif : l'utilisateur répond ; API/flags : --link).
      default: false,
      askIf: "hasCheckout",
    },
    {
      key: "license",
      label: "Licence de l'application (identifiant SPDX)",
      type: "choice",
      choices: LICENSE_CHOICES.map((value) => ({
        value,
        label:
          value === "UNLICENSED"
            ? "Aucun droit accordé (application privée)"
            : value,
      })),
      // `UNLICENSED`, et JAMAIS posée en dialogue (`advanced`) : le défaut est
      // sûr — une app naît privée, et rien ne dit que son auteur veut publier.
      // Mais ce défaut n'a de sens que pour une app privée : ce qui est PUBLIÉ
      // depuis ce gabarit — la vitrine `nodefony/nodefony`, régénérée à chaque
      // publication — doit pouvoir en sortir sans édition à la main, puisque
      // rien de ce qu'on y écrirait ne survivrait à la régénération suivante.
      default: "UNLICENSED",
      advanced: true,
    },
    {
      key: "gitHooks",
      label: "Poser des hooks git natifs (typecheck+lint au commit) ?",
      type: "boolean",
      // false, et JAMAIS posée en dialogue (`advanced`) : le défaut d'une app
      // est SANS hooks — le filet complet est la CI, un hook local est un
      // doublon contournable. Qui en veut le dit : `--git-hooks` (ou plus
      // tard : `nodefony git:hooks`, même geste, même implémentation).
      default: false,
      advanced: true,
    },
    {
      key: "agents",
      // Le libellé nomme l'INTENTION, jamais la plomberie du jour : ce que
      // l'app câble pour un agent (aujourd'hui sa porte d'introspection et ses
      // pointeurs d'instructions) est appelé à s'étoffer, et une question qui
      // énumère devient fausse au premier ajout.
      label: "Quel(s) agent(s) de développement utilises-tu ?",
      // `list` et non `choice` : on en sert plusieurs, et chaque valeur reste
      // ENTIÈRE — deux clés concaténées seraient indiscernables d'une seule.
      type: "list",
      choices: [
        // ⭐ Les NORMES d'abord, et pas par courtoisie : les outils nommés
        // ensuite sont ceux dont on sait piloter la CLI — ils ne sont pas le
        // monde. Un agent conforme se sert seul de ce que l'app dépose dans le
        // projet (standards ouverts : AGENTS.md pour les instructions, MCP pour
        // l'introspection). Sans cette entrée, qui n'utilise aucun des outils
        // listés n'avait d'autre choix que « aucun » — et repartait sans rien,
        // alors que son agent aurait su lire.
        {
          value: "standard",
          label: "Un autre agent, conforme aux standards ouverts",
          hint: "AGENTS.md + MCP déposés dans le projet, aucune CLI lancée",
        },
        ...AGENT_TARGETS.map((target) => ({
          value: target.key,
          label: target.name,
          hint:
            target.declaration === "cli"
              ? `configuré par sa CLI (\`${target.bin}\`)`
              : `se sert des fichiers du projet`,
        })),
      ],
      // 🔴 VIDE par défaut, et c'est la garde entière : câbler un agent ÉCRIT
      // dans la configuration d'un autre outil. Rien de coché ⇒ rien d'écrit —
      // coder seul est un choix, pas un oubli à rattraper. Le geste n'a donc
      // pas besoin d'exiger un terminal : ce qui autorise n'est pas la présence
      // d'un humain, c'est un choix EXPLICITE — ce qui rend la question
      // servable par Studio, qui n'est pas un terminal.
      default: [],
    },
  ],
};

/** Saveurs de controller : le WS est TOUJOURS là (différenciateur Nodefony). */
export const CONTROLLER_KIND_CHOICES = [
  "hello",
  "rest",
  "duplex",
  "realtime",
  "example",
  "mcp",
] as const;
export type TControllerKindChoice = (typeof CONTROLLER_KIND_CHOICES)[number];

const CONTROLLER_SPEC: IScaffoldTypeSpec = {
  type: "controller",
  description:
    "Controller dans le projet courant (app racine ou module) — HTTP + WebSocket même classe",
  questions: [
    {
      key: "name",
      label:
        "Nom du controller (ex : blog ou BlogPost — suffixe Controller ajouté)",
      type: "string",
      default: "",
      pattern: "^[A-Za-z][A-Za-z0-9-]*$",
      patternHint:
        "lettres/chiffres/tirets, commence par une lettre (ex : blog, BlogPost)",
    },
    {
      key: "kind",
      label: "Saveur du controller",
      type: "choice",
      choices: [
        {
          value: "hello",
          label: "HTTP + WebSocket (recommandé)",
          hint: "pour DÉCOUVRIR le pipeline partagé : GET + echo WS même classe — WS métier → --kind realtime",
        },
        {
          value: "rest",
          label: "REST resource",
          hint: "CRUD de production (list/get/create/update/delete) — HTTP pur",
        },
        {
          value: "duplex",
          label: "Duplex REST + socket (api.request)",
          hint: "les MÊMES actions CRUD en HTTP ET par socket.get/post/delete (@nodefony/realtime)",
        },
        {
          value: "realtime",
          label: "Realtime (socket Nodefony)",
          hint: "canaux pub/sub + actions RPC via RealtimeController (@nodefony/realtime)",
        },
        {
          value: "example",
          label: "Vitrine des décorateurs",
          hint: "démo pédagogique : TOUS les décorateurs commentés + curl d'essai",
        },
        {
          value: "mcp",
          label: "Porte MCP (outils pour un agent IA)",
          hint: "porte Model Context Protocol de l'application + deux outils d'exemple (@nodefony/ai)",
        },
      ],
      default: "hello",
    },
    {
      // Qui peut frapper à la porte — le CHOIX que la commande refuse de faire
      // à la place de l'utilisateur. Le défaut est le plus fermé : une porte
      // locale ne sert que la machine où tourne l'application, donc rien en
      // production derrière un relais (adresse distante → 403).
      key: "expose",
      label: "Exposition de la porte MCP",
      type: "choice",
      askWhen: { key: "kind", equals: "mcp" },
      choices: [
        {
          value: "local",
          label: "Locale — développement (recommandé pour commencer)",
          hint: "appels de la machine seulement, aucun navigateur, aucun jeton",
        },
        {
          value: "oauth",
          label: "Production — derrière un serveur d'autorisation",
          hint: "jeton OAuth exigé (401 sans), appels distants admis (@nodefony/security)",
        },
        {
          value: "mixte",
          label: "Mixte — outils publics ET outils réservés à un jeton",
          hint: "sans jeton : outils publics seulement ; un outil à scopes exige un jeton qui les porte (@nodefony/security)",
        },
      ],
      default: "local",
    },
    {
      key: "route",
      label:
        "Route de base (vide = /api/<nom> — couverte par la zone firewall ^/api ; porte MCP : /mcp/<nom>, ou /<module>/mcp dans un module)",
      type: "string",
      default: "",
      pattern: "^$|^/[A-Za-z0-9/_-]*$",
      patternHint: "chemin absolu (ex : /api/blog) ou vide pour le défaut",
    },
    {
      key: "module",
      optionsFrom: "targets",
      label: "Cible (vide = app racine, sinon nom d'un module du projet)",
      type: "string",
      default: "",
      pattern: "^$|^[@A-Za-z][@A-Za-z0-9/_-]*$",
      patternHint: "nom d'un module du projet (dossier modules/<nom>) ou vide",
    },
    {
      // 🔴 Le trou que le banc de découvrabilité nommait dans son propre décor :
      // « aucun générateur ne sait poser une garde sur un rôle CHOISI ; les
      // gabarits n'émettent que ROLE_ADMIN littéral, et le CLI n'a aucune
      // option de rôle ». Le repère de sa tâche devait donc être posé à la
      // main — c'est-à-dire que le geste le plus courant de toute application
      // (« réserve ceci à telle habilitation ») n'avait aucun chemin outillé.
      //
      // Réservé à la LIGNE DE COMMANDE (`advanced`) : le dialogue ne le pose
      // pas, parce que son défaut — aucune garde — est le bon pour une route
      // que la zone firewall couvre déjà.
      key: "role",
      label: "Rôle exigé pour TOUT le controller (vide = aucune garde de rôle)",
      type: "string",
      default: "",
      advanced: true,
      // Un rôle Nodefony s'écrit `ROLE_…` en capitales : c'est la convention
      // que la hiérarchie, le firewall et les gabarits lisent. Accepter
      // « billing » écrirait une garde qui ne correspond à aucun rôle, et le
      // refus n'apparaîtrait qu'à la première requête d'un utilisateur.
      pattern: "^$|^ROLE_[A-Z][A-Z0-9_]*$",
      patternHint:
        "un rôle en capitales préfixé ROLE_ (ex : ROLE_BILLING) ou vide",
    },
    {
      // #785 — « les messages en direct d'une ressource » : sans cette option,
      // la saveur realtime rendait un canal générique, sans lien avec l'entité,
      // et un agent a jeté les fichiers générés pour écrire la publication à la
      // main. Avec elle, la socket diffuse les écritures du service de
      // l'entité, et un relais déclaré au module les branche au démarrage.
      // Le même nom d'option que `create service --entity` : relier à une
      // entité EXISTANTE, qui marche donc aussi après coup.
      key: "entity",
      label:
        "Relier la socket à une entité existante : ses écritures partent sur le canal <entité>:events (saveur realtime)",
      type: "string",
      default: "",
      advanced: true,
      pattern: "^$|^[A-Za-z][A-Za-z0-9-]*$",
      patternHint:
        "nom d'une entité de la cible (nodefony/entity/<Nom>.ts) ou vide",
    },
  ],
};

const SERVICE_SPEC: IScaffoldTypeSpec = {
  type: "service",
  description:
    "Service injectable (@injectable) dans le projet courant (app racine ou module) — la logique métier, réutilisable par un controller, une commande CLI ou un autre module",
  questions: [
    {
      key: "name",
      label:
        "Nom du service (ex : billing ou Billing — suffixe Service ajouté)",
      type: "string",
      default: "",
      pattern: "^[A-Za-z][A-Za-z0-9-]*$",
      patternHint:
        "lettres/chiffres/tirets, commence par une lettre (ex : billing, UserBilling)",
    },
    {
      key: "description",
      label: "Description courte (TSDoc du service)",
      type: "string",
      default: "",
    },
    {
      // Le geste que le banc a mesuré ROUGE : sans exemple ACTIF, l'agent passe
      // par `container.get` partout — la dépendance n'est alors pas déclarée,
      // donc ni ordonnée par le conteneur ni visible dans la signature. Le
      // scaffold refuse un nom qu'il ne trouve pas dans la cible : mieux vaut
      // pas d'injection qu'un import vers une classe absente.
      //
      // `list` et non `string` : un service en reçoit souvent PLUSIEURS, et une
      // chaîne gardait la DERNIÈRE occurrence de `--inject` sans un mot — la
      // première dépendance disparaissait du plan comme du fichier écrit. Chaque
      // nom est jugé par le moteur (`runServiceScaffold`) : il doit désigner un
      // service de la cible, sinon refus avant écriture.
      key: "inject",
      label:
        "Injecter des services existants de la cible (noms de classe séparés par des virgules, ex : BillingService)",
      type: "list",
      default: "",
    },
    {
      // Le geste que le banc a mesuré ROUGE une seconde fois : LIRE des données
      // depuis un service. L'agent a fouillé `node_modules` puis les sources du
      // framework — vingt commandes — pour finir par appeler le registre ORM à
      // la main. Le patron existait, il n'était visible NULLE PART dans une
      // application : on ne prend que la voie qu'on a VUE.
      key: "entity",
      label: "Brancher le service sur une entité existante (accès aux données)",
      type: "string",
      default: "",
      pattern: "^$|^[A-Za-z][A-Za-z0-9-]*$",
      patternHint:
        "nom d'une entité de la cible (nodefony/entity/<Nom>.ts) ou vide",
    },
    {
      key: "module",
      optionsFrom: "targets",
      label: "Cible (vide = app racine, sinon nom d'un module du projet)",
      type: "string",
      default: "",
      pattern: "^$|^[@A-Za-z][@A-Za-z0-9/_-]*$",
      patternHint: "nom d'un module du projet (dossier modules/<nom>) ou vide",
    },
  ],
};

const FRONT_SPEC: IScaffoldTypeSpec = {
  type: "front",
  description:
    "Ajoute un frontend Vite (page + entry + controller) à l'app ou à un module SANS front",
  questions: [
    {
      key: "name",
      label: "Nom de la page/entry (kebab-case, ex : dashboard)",
      type: "string",
      default: "",
      pattern: "^[A-Za-z][A-Za-z0-9-]*$",
      patternHint:
        "lettres/chiffres/tirets, commence par une lettre (ex : dashboard)",
    },
    {
      key: "frontend",
      label: "Framework frontend",
      type: "choice",
      choices: [
        {
          value: "react",
          label: "React 19",
          hint: "entry Vite + HMR fast-refresh",
        },
        { value: "vue", label: "Vue 3", hint: "SFC <script setup> + HMR" },
        {
          value: "angular",
          label: "Angular (standalone, zoneless)",
          hint: "via AnalogJS",
        },
        {
          value: "svelte",
          label: "Svelte 5",
          hint: "runes + HMR (plugin officiel)",
        },
      ],
      default: "react",
    },
    {
      key: "route",
      label: "Route de la page (vide = /<nom>)",
      type: "string",
      default: "",
      pattern: "^$|^/[A-Za-z0-9/_-]*$",
      patternHint: "chemin absolu (ex : /dashboard) ou vide pour le défaut",
    },
    {
      key: "module",
      optionsFrom: "targets",
      label: "Cible (vide = app racine, sinon nom d'un module du projet)",
      type: "string",
      default: "",
      pattern: "^$|^[@A-Za-z][@A-Za-z0-9/_-]*$",
      patternHint: "nom d'un module du projet (dossier modules/<nom>) ou vide",
    },
  ],
};

/**
 * Saveurs de controller posables AVEC le module — les mêmes que `create
 * controller` (le scaffold module DÉLÈGUE, il ne duplique aucun template),
 * plus `none` pour une coquille nue.
 */
export const MODULE_CONTROLLER_CHOICES = [
  "none",
  ...CONTROLLER_KIND_CHOICES,
] as const;
export type TModuleControllerChoice =
  (typeof MODULE_CONTROLLER_CHOICES)[number];

const MODULE_SPEC: IScaffoldTypeSpec = {
  type: "module",
  description:
    "Module applicatif dans le projet courant (modules/<nom>/) — workspace npm, chargé par le manifeste",
  questions: [
    {
      key: "name",
      label: "Nom du module (kebab-case, ex : blog)",
      type: "string",
      default: "",
      pattern: "^[a-z][a-z0-9-]*$",
      patternHint:
        "kebab-case attendu — minuscules, chiffres, tirets (ex : blog, mon-module)",
    },
    {
      key: "description",
      label: "Description courte (README + docs + package.json)",
      type: "string",
      default: "",
    },
    {
      key: "controller",
      label: "Controller posé avec le module",
      type: "choice",
      choices: [
        {
          value: "hello",
          label: "HTTP + WebSocket (recommandé)",
          hint: "pour DÉCOUVRIR le pipeline partagé : GET + echo WS même classe — WS métier → --kind realtime",
        },
        {
          value: "rest",
          label: "REST resource",
          hint: "CRUD de production (list/get/create/update/delete) — HTTP pur",
        },
        {
          value: "duplex",
          label: "Duplex REST + socket",
          hint: "les MÊMES actions CRUD en HTTP ET par socket.get/post/delete",
        },
        {
          value: "realtime",
          label: "Realtime (socket Nodefony)",
          hint: "canaux pub/sub + actions RPC (@nodefony/realtime)",
        },
        {
          value: "example",
          label: "Vitrine des décorateurs",
          hint: "démo pédagogique : TOUS les décorateurs commentés + curl d'essai",
        },
        {
          value: "mcp",
          label: "Porte MCP locale",
          hint: "porte Model Context Protocol + deux outils d'exemple (@nodefony/ai)",
        },
        {
          value: "none",
          label: "Aucun",
          hint: "coquille nue — `nodefony create controller x --module <nom>` plus tard",
        },
      ],
      default: "hello",
    },
    {
      key: "service",
      // Le drapeau CANONIQUE est celui qui change quelque chose : le défaut
      // étant vrai, seul le retrait se nomme. `--service` reste accepté par
      // l'analyse (dire oui explicitement est légitime) — mais c'est
      // `--no-service` que l'aide doit montrer, sous peine d'annoncer un
      // drapeau qui ne fait rien.
      flag: "--no-service",
      label: "Service injectable principal (la logique du module) ?",
      type: "boolean",
      default: true,
    },
    {
      key: "command",
      label: "Commande CLI (`nodefony <nom>:hello`) ?",
      type: "boolean",
      default: false,
    },
    {
      key: "frontend",
      label: "Frontend Vite du module",
      type: "choice",
      choices: [
        {
          value: "none",
          label: "Aucun",
          hint: "backend seulement (ajoutable : `nodefony create front x --module <nom>`)",
        },
        { value: "react", label: "React 19", hint: "entry Vite + HMR" },
        { value: "vue", label: "Vue 3", hint: "SFC <script setup> + HMR" },
        {
          value: "angular",
          label: "Angular (standalone, zoneless)",
          hint: "via AnalogJS",
        },
      ],
      default: "none",
    },
  ],
};

/**
 * Phases de boot proposées comme point d'exécution d'une commande.
 *
 * C'est le `kernelEvent` de `OptionsCommandInterface` — le kernel s'ARRÊTE à
 * cette phase. Trois valeurs suffisent à couvrir les usages réels ; les autres
 * phases (`onPreBoot`, `onServersReady`…) restent atteignables en éditant le
 * fichier généré, mais n'ont pas à être proposées à qui crée sa première
 * commande.
 */
export const COMMAND_PHASE_CHOICES = [
  "onReady",
  "onRegister",
  "onPostReady",
] as const;
export type TCommandPhaseChoice = (typeof COMMAND_PHASE_CHOICES)[number];

const COMMAND_SPEC: IScaffoldTypeSpec = {
  type: "command",
  description:
    "Commande CLI `nodefony <module>:<action>` dans le projet courant (app racine ou module)",
  questions: [
    {
      key: "name",
      label:
        "Action de la commande (ex : publish, user:add — le préfixe du module est ajouté)",
      type: "string",
      default: "",
      // Les sous-actions sont la convention du framework (`security:user:add`) :
      // le `:` est donc légal DANS l'action, pas seulement comme séparateur.
      pattern: "^[a-z][a-z0-9-]*(:[a-z][a-z0-9-]*)*$",
      patternHint:
        "kebab-case, sous-actions séparées par « : » (ex : publish, user:add)",
    },
    {
      key: "description",
      label: "Description (affichée par `nodefony --help`)",
      type: "string",
      default: "",
    },
    {
      key: "phase",
      label: "Phase de boot où la commande s'exécute",
      type: "choice",
      choices: [
        {
          value: "onReady",
          label: "Services prêts, aucun serveur (recommandé)",
          hint: "lire/écrire des données, appeler un service — sans ouvrir de port",
        },
        {
          value: "onRegister",
          label: "Modules enregistrés",
          hint: "ultra-léger : les services ne sont pas encore construits",
        },
        {
          value: "onPostReady",
          label: "Serveurs HTTP/WS en écoute",
          hint: "seulement si la commande doit parler à ses propres serveurs",
        },
      ],
      default: "onReady",
    },
    {
      key: "module",
      optionsFrom: "targets",
      label: "Cible (vide = app racine, sinon nom d'un module du projet)",
      type: "string",
      default: "",
      pattern: "^$|^[@A-Za-z][@A-Za-z0-9/_-]*$",
      patternHint: "nom d'un module du projet (dossier modules/<nom>) ou vide",
    },
    {
      // Jamais demandé en dialogue : c'est `create module --command` qui l'active,
      // parce que lui SAIT ce qu'il vient de générer. Demandé à la main, le
      // scaffold vérifie que la cible a bien un service appelable — plutôt que de
      // produire un appel qui ne compilerait pas.
      key: "service",
      label: "Appeler le service du module (exemple de délégation)",
      type: "boolean",
      default: false,
      advanced: true,
    },
    {
      // LEQUEL. Séparé du booléen ci-dessus parce que la spec est le contrat des
      // trois fronts : un champ à deux types (oui/non OU un nom) obligerait
      // chacun à le désambiguïser pour son compte. Ici Studio affichera une
      // liste déroulante, le CLI accepte `--service <Nom>`.
      //
      // Vide, la cible ne doit avoir QU'UN service appelable — sinon le scaffold
      // refuse en nommant les candidats. Il choisissait auparavant le premier de
      // l'ordre du disque, donc le premier alphabétiquement : juste tant qu'une
      // application n'avait qu'un service, faux dès le deuxième, et silencieux.
      key: "serviceName",
      flag: "--service",
      label: "Quel service appeler (vide = le seul de la cible)",
      type: "string",
      default: "",
      advanced: true,
    },
    {
      // Servie EN DIRECT par le serveur de développement (`readState`, ADR-0013
      // §7) : une LECTURE de l'état vivant, sans sous-processus. Jamais par
      // défaut — une commande générée qui ÉCRIT tournerait alors dans le
      // serveur que l'on développe. On la demande, on ne la reçoit pas.
      key: "readState",
      label:
        "Lecture seule servie en direct dans l'invite de `nodefony development`",
      type: "boolean",
      default: false,
      advanced: true,
    },
  ],
};

/** Stratégies de clé primaire proposées par `create entity`. */
export const ENTITY_ID_CHOICES = ["uuid7", "uuid4", "serial"] as const;
export type TEntityIdChoice = (typeof ENTITY_ID_CHOICES)[number];

const ENTITY_SPEC: IScaffoldTypeSpec = {
  type: "entity",
  description:
    "Entité + schémas de validation + service CRUD + controller REST/WebSocket (dans l'app ou un module)",
  questions: [
    {
      key: "connector",
      label: "Connecteur ORM",
      // La PREMIÈRE question : le connecteur décide du moteur
      // (SQLite, PostgreSQL, MySQL, MongoDB), donc de ce que devient chaque
      // champ qu'on déclare ensuite.
      type: "string",
      default: "default",
      // Les connecteurs sont ceux que l'application DÉCLARE : les proposer évite
      // qu'un nom inventé produise une entité rattachée à une base inexistante.
      optionsFrom: "connectors",
    },
    {
      key: "name",
      label: "Nom de l'entité (PascalCase, ex : Post)",
      type: "string",
      default: "",
      pattern: "^[A-Za-z][A-Za-z0-9]*$",
      patternHint:
        "PascalCase attendu — lettres et chiffres (ex : Post, BlogPost)",
    },
    {
      key: "fields",
      label:
        "Champs (nom:type, séparés par des espaces — ? nullable, :index, :unique)",
      type: "string",
      default: "",
      // En dialogue, un champ à la fois : la grammaire se montre au
      // récapitulatif au lieu d'être exigée d'entrée.
      compose: "entityFields",
    },
    {
      key: "id",
      label: "Clé primaire",
      // Sur MongoDB la clé est l'ObjectId natif : rien à choisir.
      askIf: "hasSqlOrm",
      type: "choice",
      choices: [
        {
          value: "uuid7",
          label: "UUID v7 (recommandé)",
          hint: "ordonné dans le temps → index compact ; non énumérable",
        },
        {
          value: "uuid4",
          label: "UUID v4",
          hint: "imprévisible — quand l'identifiant ne doit rien laisser deviner",
        },
        {
          value: "serial",
          label: "Auto-incrément",
          hint: "table interne uniquement (un id exposé s'énumère)",
        },
      ],
      default: "uuid7",
    },
    {
      key: "timestamps",
      flag: "--no-timestamps",
      label: "Horodatages createdAt / updatedAt",
      type: "boolean",
      default: true,
    },
    {
      key: "softDelete",
      label: "Suppression douce (deletedAt)",
      type: "boolean",
      default: false,
    },
    {
      key: "controller",
      flag: "--no-controller",
      label: "Controller REST + WebSocket",
      type: "boolean",
      default: true,
    },
    {
      key: "tests",
      flag: "--no-tests",
      label: "Tests (unitaires + bout en bout)",
      type: "boolean",
      default: true,
    },
    // Réglages avancés : jamais demandés en dialogue (défauts sûrs), pilotés par les
    // options de la ligne de commande. Ils restent DANS la spec pour que Studio puisse
    // les proposer et que le moteur les valide.
    {
      key: "service",
      flag: "--no-service",
      label: "Service CRUD",
      type: "boolean",
      default: true,
      advanced: true,
    },
    {
      key: "module",
      optionsFrom: "targets",
      label: "Module cible",
      type: "string",
      default: "",
      advanced: true,
    },
    {
      // Porté par l'ENTITÉ, pas par la table : le graphe d'entités de la
      // console groupe et colore par domaine, sinon par module — et une grosse
      // base tient souvent dans UN module.
      key: "domain",
      label:
        "Domaine fonctionnel (ex : facturation) — regroupe les tables dans le graphe de la console",
      type: "string",
      default: "",
      advanced: true,
    },
    {
      key: "dialect",
      // Réglage SQL : refusé sur une application MongoDB (`assertNoSqlOnlyOptions`).
      askIf: "hasSqlOrm",
      label: "Dialecte SQL (défaut : lu dans la config)",
      type: "string",
      default: "",
      advanced: true,
    },
    {
      key: "route",
      label: "Route REST (défaut : /api/<pluriel>)",
      type: "string",
      default: "",
      advanced: true,
    },
    // ─── Épouser un schéma qui EXISTE DÉJÀ ────────────────────────────────────
    // Les trois réglages ci-dessous ne servent qu'à cela, et c'est pourquoi ils
    // portent des défauts qui reproduisent exactement le comportement historique :
    // une entité neuve n'a aucune raison de les toucher. Une table déjà en
    // production, elle, impose ses noms — et sans eux il ne restait qu'à renommer
    // à la main (134 renommages pour le seul schéma d'Umami).
    {
      key: "table",
      // Réglage SQL : refusé sur une application MongoDB (`assertNoSqlOnlyOptions`).
      askIf: "hasSqlOrm",
      label: "Nom SQL de la table (défaut : pluriel du nom de l'entité)",
      type: "string",
      default: "",
      advanced: true,
    },
    {
      key: "columnCase",
      // Réglage SQL : refusé sur une application MongoDB (`assertNoSqlOnlyOptions`).
      askIf: "hasSqlOrm",
      label: "Casse des colonnes SQL",
      type: "choice",
      choices: [
        {
          value: "camel",
          label: "camelCase",
          hint: "la colonne porte le nom de la propriété (siteId)",
        },
        {
          value: "snake",
          label: "snake_case",
          hint: "convention SQL courante (site_id) — la propriété reste siteId",
        },
      ],
      default: "camel",
      advanced: true,
    },
    {
      key: "idName",
      // Réglage SQL : refusé sur une application MongoDB (`assertNoSqlOnlyOptions`).
      askIf: "hasSqlOrm",
      label: "Nom SQL de la clé primaire (la propriété reste `id`)",
      type: "string",
      default: "id",
      advanced: true,
    },
    {
      key: "index",
      // Réglage SQL : refusé sur une application MongoDB (`assertNoSqlOnlyOptions`).
      askIf: "hasSqlOrm",
      label:
        'Index de table, colonnes séparées par des virgules (ex. "siteId,createdAt")',
      type: "list",
      default: [],
      advanced: true,
    },
    {
      key: "uniqueIndex",
      // Réglage SQL : refusé sur une application MongoDB (`assertNoSqlOnlyOptions`).
      askIf: "hasSqlOrm",
      flag: "--unique",
      label:
        'Contrainte d\'unicité sur plusieurs colonnes (ex. "siteId,visitId")',
      type: "list",
      default: [],
      advanced: true,
    },
  ],
};

/**
 * Familles de courriel que `create notification` sait poser — une par usage
 * qu'une application rencontre, chacune avec son gabarit complet, traduit et
 * éprouvé (`templates/notification/emails/<famille>/`).
 *
 * Catalogue établi sur les gabarits libres de Postmark et sur les familles que
 * citent les fournisseurs d'envoi, plus les besoins propres au framework
 * (rapport technique, supervision).
 */
export const NOTIFICATION_KIND_CHOICES = [
  "welcome",
  "verify-email",
  "reset-password",
  "login-code",
  "security-alert",
  "invitation",
  "activity",
  "receipt",
  "payment-failed",
  "shipping",
  "report",
  "newsletter",
] as const;
export type TNotificationKindChoice =
  (typeof NOTIFICATION_KIND_CHOICES)[number];

/**
 * Familles PUBLICITAIRES : leur envoi déclare `purpose: "promotional"`, et le
 * module y pose alors la désinscription en un clic (ADR-0031 N7). Toutes les
 * autres sont des messages de service, qui partent toujours.
 */
export const NOTIFICATION_PROMOTIONAL_KINDS: ReadonlySet<TNotificationKindChoice> =
  new Set<TNotificationKindChoice>(["newsletter"]);

const NOTIFICATION_SPEC: IScaffoldTypeSpec = {
  type: "notification",
  description:
    "Gabarit de courriel traduit (sujet, texte, HTML en français et en anglais) dans le projet courant (app racine ou module), ses données d'aperçu et son test",
  questions: [
    {
      // Sous-ensemble STRICT des noms qu'accepte le composeur de
      // `@nodefony/notification` (`[A-Za-z0-9][A-Za-z0-9_-]*`) : un nom posé ici
      // est toujours un nom qu'il sait charger. Le kebab-case est aussi la
      // forme d'un segment d'URL d'aperçu (`/nodefony/notification/preview/<nom>`).
      key: "name",
      label: "Nom du gabarit (ex : welcome, order-shipped)",
      type: "string",
      default: "",
      pattern: "^[a-z][a-z0-9-]*$",
      patternHint:
        "kebab-case, commence par une lettre (ex : welcome, order-shipped)",
    },
    {
      key: "kind",
      label: "Famille de courriel (le contenu de départ et ses composants)",
      type: "choice",
      choices: choicesOf(NOTIFICATION_KIND_CHOICES, {
        welcome: {
          label: "Bienvenue",
          hint: "premiers pas après l'inscription — service",
        },
        "verify-email": {
          label: "Confirmer l'adresse",
          hint: "lien à durée de validité — service",
        },
        "reset-password": {
          label: "Mot de passe oublié",
          hint: "lien de réinitialisation et avertissement — service",
        },
        "login-code": {
          label: "Code à usage unique",
          hint: "code et lien magique de connexion — service",
        },
        "security-alert": {
          label: "Alerte de sécurité",
          hint: "nouvelle connexion, changement sensible — service",
        },
        invitation: {
          label: "Invitation",
          hint: "rejoindre un espace de travail — service",
        },
        activity: {
          label: "Activité",
          hint: "commentaire, mention, demande d'approbation — service",
        },
        receipt: {
          label: "Reçu, facture",
          hint: "montants, TVA, pièce jointe — service",
        },
        "payment-failed": {
          label: "Paiement refusé",
          hint: "prélèvement échoué, relance — service",
        },
        shipping: {
          label: "Expédition",
          hint: "suivi et étapes de livraison — service",
        },
        report: {
          label: "Rapport technique",
          hint: "chiffres clés, barres, tableau, plage — service",
        },
        newsletter: {
          label: "Lettre d'information",
          hint: "nouveautés, colonnes, désinscription — publicité",
        },
      }),
      default: "welcome",
    },
    {
      key: "module",
      optionsFrom: "targets",
      label: "Cible (vide = app racine, sinon nom d'un module du projet)",
      type: "string",
      default: "",
      pattern: "^$|^[@A-Za-z][@A-Za-z0-9/_-]*$",
      patternHint: "nom d'un module du projet (dossier modules/<nom>) ou vide",
    },
  ],
};

// `Partial` : le type demandé vient de la ligne de commande ou de Studio.
const SPECS: Partial<Record<string, IScaffoldTypeSpec>> = {
  app: APP_SPEC,
  module: MODULE_SPEC,
  controller: CONTROLLER_SPEC,
  service: SERVICE_SPEC,
  front: FRONT_SPEC,
  entity: ENTITY_SPEC,
  command: COMMAND_SPEC,
  notification: NOTIFICATION_SPEC,
};

/**
 * La spec complète du scaffold — contrat des trois fronts (CLI rapide,
 * CLI interactif, Studio). Structure 100 % sérialisable en JSON.
 */
export function getScaffoldSpec(type?: string): IScaffoldTypeSpec[] {
  if (type) {
    const spec = SPECS[type];
    return spec ? [spec] : [];
  }
  return Object.values(SPECS).filter(
    (spec): spec is IScaffoldTypeSpec => spec !== undefined,
  );
}
