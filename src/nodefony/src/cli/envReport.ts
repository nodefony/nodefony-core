import {
  closestMatch,
  parseNfEnvOverrides,
  pathLooksSecret,
} from "../config/envOverride";
import type { ICompletionItem } from "../command/readState";
import {
  isEnvVarRequired,
  isSensitiveEnvVar,
  resolveEnvStages,
  type EnvVarPlacement,
  type NamedEnvVarMeta,
} from "../config/defineEnv";
import type { IEnvShortcut } from "../config/envShortcuts";
import type { ModuleCondition } from "../kernel/checks/readiness";
import {
  isReservedEnv,
  RESERVED_ENV,
  type IReservedEnvVar,
} from "../config/reservedEnv";
import { redactSecrets } from "../runtime/redact";

/**
 * Calcul PUR du rapport d'environnement — aucune I/O, aucun `process.env` lu ici.
 *
 * Pourquoi ce module existe séparé de la commande : la question « d'où vient
 * cette valeur ? » ne se répond bien qu'en confrontant la cascade des fichiers à
 * l'environnement réel, et cette confrontation doit être TESTABLE sans écrire un
 * seul fichier sur disque. L'adaptateur (`cli/env.ts`) lit ; ce module conclut.
 *
 * Le calcul ne demande AUCUNE instrumentation de `loadEnv` : au moment où la
 * commande s'exécute, `process.env` est déjà peuplé et l'on a perdu la trace de
 * qui a posé quoi. On la reconstruit — pour chaque variable, le premier fichier
 * de la cascade qui la définit avec la valeur effective EST son origine ; si
 * aucun ne la définit ainsi, elle vient du shell, qui gagne toujours.
 */

/** Un niveau de la cascade — `process.env` ou un fichier `.env*`. */
export interface IEnvLevel {
  /** 1 = le plus prioritaire. */
  rank: number;
  /** `process.env` ou le nom du fichier (`.env`). */
  source: string;
  /** Le niveau existe-t-il (fichier présent) ? */
  exists: boolean;
  /** Nombre de variables qu'il définit. */
  count: number;
  /** Pourquoi ce niveau ne s'applique pas (ex. environnement de déploiement non défini). */
  skipped?: string;
}

/** Une variable, telle que le rapport la restitue. */
export interface IEnvVarReport {
  name: string;
  /** Nature déclarée, ou `unknown` pour une variable présente hors catalogue. */
  kind: string;
  /** Déclarée par `env.ts` (catalogue `defineEnv`) ? */
  declared: boolean;
  /**
   * Doit être présente DANS L'ENVIRONNEMENT ÉVALUÉ.
   *
   * Pas seulement « ni défaut ni `optional` » : une variable peut n'être requise
   * qu'en production (`requiredIn`), et le rapport se lit alors sous l'angle de
   * l'environnement visé — celui du poste par défaut, celui de `--env` sinon.
   */
  required: boolean;
  /**
   * Les environnements où sa déclaration l'exige — vide si elle l'est partout
   * ou nulle part. C'est ce qui permet de dire « requise en production » sans
   * le déduire, à tort, du seul fait qu'elle manque ici.
   */
  requiredIn?: readonly string[];
  /** Nom sensible → la valeur n'est jamais rendue. */
  secret: boolean;
  description?: string;
  /** Valeur effective, masquée si `secret`. `null` = absente. */
  value: string | null;
  /** D'où vient la valeur effective. `null` si absente. */
  origin: string | null;
  /** Défaut déclaré (si la variable est absente, c'est lui qui s'appliquera). */
  default?: unknown;
  /** Valeurs permises (énumération). */
  values?: readonly string[];
  /** Requise ET absente : l'application ne démarrera pas. */
  missing: boolean;
  /** Niveaux qui la définissent mais sont MASQUÉS par l'origine gagnante. */
  shadowed: { source: string; value: string }[];
}

/** Une surcharge directe de configuration de module (`NF__<MODULE>__<CHEMIN>`). */
export interface IEnvOverrideReport {
  envKey: string;
  module: string;
  path: string[];
  /** Masquée si le chemin porte un secret. */
  value: string;
  origin: string | null;
}

/** Un raccourci d'environnement déclaré par le schéma d'un module (`.meta({ env })`). */
export interface IModuleShortcut extends IEnvShortcut {
  /** Le module qui le déclare (`@nodefony/redis`). */
  module: string;
  /**
   * Ce qui borne le chargement du module dans le manifeste : `when` (une
   * condition évaluée au démarrage), `dev` (`policy: "dev"`). Absent : chargé
   * sans condition.
   */
  condition?: ModuleCondition;
}

/** Un réglage de module, tel que le rapport le restitue. */
export interface IModuleSettingReport {
  name: string;
  module: string;
  /** Le champ de configuration qu'il règle. */
  path: string[];
  description?: string;
  default?: unknown;
  secret: boolean;
  /**
   * Module chargé SOUS CONDITION (cf {@link IModuleShortcut.condition}) : la
   * variable n'a d'effet que si la condition est vraie au démarrage.
   */
  condition?: ModuleCondition;
  /** Valeur effective, masquée si `secret`. `null` = absente. */
  value: string | null;
  origin: string | null;
}

/** Une variable du framework présente dans l'environnement (cf `RESERVED_ENV`). */
export interface IReservedVarReport {
  name: string;
  origin: string | null;
  /** Ce qu'elle règle ou signale. */
  role: string;
  /** Valeur effective, masquée si `secret`. */
  value: string;
  secret: boolean;
  /**
   * `true` : un RÉGLAGE qu'on pose soi-même (`NF_REDIS_HOST`) ;
   * `false` : le framework la pose dans le dos de l'utilisateur (`NF_DEV_CHILD`).
   */
  tunable: boolean;
}

/** Rapport complet — la forme rendue par `--json`. */
export interface IEnvReport {
  /** Mode runtime (`NODE_ENV`). */
  runtimeEnv: string;
  /** Environnement de déploiement (`APP_ENV`/`NF_ENV`), s'il diffère. */
  appEnv: string | null;
  /**
   * L'environnement sous lequel les exigences sont ÉVALUÉES, quand ce n'est pas
   * celui d'ici — ce que demande `--env production` depuis un poste de
   * développement. `null` = le rapport parle de la machine courante.
   */
  targetEnv: string | null;
  /**
   * Les étiquettes effectivement confrontées à `requiredIn` (mode d'exécution,
   * et environnement de déploiement s'il diffère). Rendues parce qu'un verdict
   * d'exigence est incompréhensible sans savoir sur quoi il a porté.
   */
  stages: readonly string[];
  /** La cascade, du plus fort au plus faible. */
  levels: IEnvLevel[];
  /** Variables déclarées par l'application. */
  vars: IEnvVarReport[];
  /** Surcharges `NF__…` de configuration de module. */
  overrides: IEnvOverrideReport[];
  /** Variables présentes mais inconnues du catalogue (fautes de frappe probables). */
  unknown: { name: string; origin: string | null; suggestion?: string }[];
  /**
   * Variables posées par le FRAMEWORK lui-même (lanceur, mode de démarrage,
   * grappe, jeton MCP). Elles ne relèvent pas de la configuration de
   * l'application : les compter parmi les inconnues accusait l'utilisateur
   * d'une faute de frappe qu'il n'avait pas commise.
   */
  reserved: IReservedVarReport[];
  /**
   * Réglages que les MODULES déclarent dans leur schéma (`.meta({ env })`),
   * posés ou non — la vérité vient du schéma, aucune liste n'est tenue ici.
   */
  settings: IModuleSettingReport[];
  /**
   * Valeurs EFFECTIVES que l'état du projet contredit.
   *
   * Une variable peut être posée au bon endroit, avec la bonne provenance, et
   * rendre l'application inexploitable : `NF_DATABASE_URL` sur un moteur que
   * les entités ne parlent pas est acceptée sans un mot, puis l'outil de
   * migration écarte les tables et la première requête répond 500. Le rapport
   * est le seul endroit où l'on REGARDE après avoir configuré — le taire ici
   * revient à ne le dire qu'au contrôle que personne n'a de raison de lancer.
   *
   * INJECTÉ, comme les fichiers et le catalogue : établir ces constats demande
   * de lire les sources du projet, et une fonction pure ne lit pas le disque.
   */
  inconsistencies: { name: string; message: string }[];
  /** Le catalogue de l'application a-t-il pu être lu ? */
  catalogAvailable: boolean;
  /** Ce que le rapport n'a pas pu établir, et pourquoi. */
  notes: string[];
}

/** Un niveau de fichier tel que l'adaptateur le fournit (`vars: null` = absent). */
export interface IEnvFileInput {
  source: string;
  vars: Record<string, string> | null;
  skipped?: string;
}

/** Masque une valeur sensible sans mentir sur sa présence. */
function mask(value: string): string {
  return value === "" ? "(vide)" : `${"•".repeat(8)} (${value.length} car.)`;
}

/**
 * Une adresse de service (`postgres://…`, `sqlite:…`), jamais une page web. Le
 * `://` est exigé : `identifiant:secret` n'est pas une adresse.
 */
const SERVICE_URL = /^(?:sqlite:|(?!https?:)[a-z][a-z0-9+.-]*:\/\/)/iu;

/** `schéma://compte:…@` — un mot de passe est là, où qu'il s'arrête. */
const URL_WITH_PASSWORD = /:\/\/[^@\s]*:[^@\s]*@/u;

/**
 * Ce qu'on a le droit de RENDRE d'une valeur — seule porte de sortie d'une
 * valeur brute dans ce rapport : effective, écartée ou par défaut.
 *
 * - un secret est masqué en entier ;
 * - une variable rangée au gestionnaire de secrets sans être déclarée secrète
 *   (`NF_DATABASE_URL`) garde son hôte et sa base, sans le mot de passe : c'est
 *   ce qu'on vient lire ici. Si ce n'est pas l'adresse d'un service, rien ne dit
 *   OÙ est le secret (le chemin d'une URL de webhook en est un) : masquée en
 *   entier ;
 * - toute autre valeur passe par la rédaction commune — une URL porte un mot de
 *   passe quel que soit le nom de la variable.
 */
function reveal(
  raw: string,
  secret: boolean,
  placement?: EnvVarPlacement,
): string {
  if (secret || (placement === "secrets" && !SERVICE_URL.test(raw))) {
    return mask(raw);
  }
  const shown = redactSecrets(raw);
  // Un `/` non encodé dans le mot de passe coupe l'autorité de l'URL : la
  // rédaction n'y reconnaît rien. Inchangée alors qu'un compte y porte un mot de
  // passe, la valeur est masquée en entier plutôt que rendue.
  return shown === raw && URL_WITH_PASSWORD.test(raw) ? mask(raw) : shown;
}

/** Le défaut déclaré, sous la même règle ; un nombre ou un booléen passe tel quel. */
function revealDefault(
  value: unknown,
  secret: boolean,
  placement?: EnvVarPlacement,
): unknown {
  if (typeof value === "string") return reveal(value, secret, placement);
  return secret ? mask(JSON.stringify(value)) : value;
}

/**
 * Variables présentes dans l'env mais qu'aucune déclaration n'explique.
 *
 * Restreint au préfixe `NF_` : le reste de `process.env` appartient au système
 * (PATH, HOME, les mille variables d'un shell) et le lister noierait le signal.
 * Une variable `NF_` inconnue, elle, est presque toujours une faute de frappe —
 * et une faute de frappe sur une variable d'environnement ne se voit JAMAIS :
 * la valeur est simplement ignorée, et le défaut s'applique en silence.
 */
function collectUnknown(
  processEnv: Record<string, string | undefined>,
  declared: Set<string>,
  originOf: (name: string) => string | null,
  moduleNames: ReadonlySet<string>,
): IEnvReport["unknown"] {
  // Les réglages du framework comptent parmi les noms qu'on a pu vouloir
  // écrire : `NF_REDSI_HOST` vise `NF_REDIS_HOST`, pas une variable de l'app.
  const known = [...declared, ...Object.keys(RESERVED_ENV), ...moduleNames];
  const out: IEnvReport["unknown"] = [];
  for (const name of Object.keys(processEnv)) {
    if (!name.startsWith("NF_") || name.startsWith("NF__")) continue;
    if (declared.has(name)) continue;
    // Posée par le framework, ou réglage d'un module : chacune a sa section.
    if (isReservedEnv(name) || moduleNames.has(name)) continue;
    // `<KEY>_FILE` est une convention du framework (secret monté par Docker ou
    // Kubernetes) : c'est la variable de BASE qui doit être déclarée, pas elle.
    if (
      name.endsWith("_FILE") &&
      (declared.has(name.slice(0, -5)) || moduleNames.has(name.slice(0, -5)))
    ) {
      continue;
    }
    const suggestion = closestMatch(name, known);
    out.push({
      name,
      origin: originOf(name),
      ...(suggestion ? { suggestion } : {}),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Les variables que le FRAMEWORK a posées lui-même dans l'environnement.
 *
 * Elles sont RENDUES, pas tues : une variable présente que le rapport passe
 * sous silence est le même défaut vu de l'autre côté — l'utilisateur cherche
 * alors pourquoi son environnement ne ressemble pas à ce qu'on lui montre.
 */
function collectReserved(
  processEnv: Record<string, string | undefined>,
  declared: Set<string>,
  originOf: (name: string) => string | null,
): IEnvReport["reserved"] {
  const out: IEnvReport["reserved"] = [];
  for (const [name, raw] of Object.entries(processEnv)) {
    // `hasOwn` d'abord : un accès indexé seul trouverait `constructor` par le
    // prototype de l'objet.
    if (raw === undefined || !isReservedEnv(name)) continue;
    const entry = (RESERVED_ENV as Record<string, IReservedEnvVar | undefined>)[
      name
    ];
    if (entry === undefined) continue;
    // Redéclarée par l'application : sa ligne est déjà dans `vars`, avec SA
    // déclaration — la rendre deux fois ferait croire à deux variables.
    if (declared.has(name)) continue;
    const secret = isSensitiveEnvVar({
      name,
      sensitive: entry.tunable?.sensitive,
    });
    out.push({
      name,
      origin: originOf(name),
      role: entry.role,
      value: reveal(raw, secret),
      secret,
      tunable: entry.tunable !== undefined,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Construit le rapport d'environnement.
 *
 * @param input.runtimeEnv - mode runtime (`NODE_ENV`).
 * @param input.appEnv - environnement de déploiement, s'il diffère du mode.
 * @param input.processEnv - l'environnement effectif, cascade déjà appliquée.
 * @param input.files - les niveaux de fichiers, du PLUS fort au PLUS faible.
 * @param input.catalog - les variables déclarées par l'app, ou `null` si illisible.
 * @returns le rapport, sérialisable tel quel.
 */
export function buildEnvReport(input: {
  runtimeEnv: string;
  appEnv?: string | null;
  processEnv: Record<string, string | undefined>;
  files: IEnvFileInput[];
  catalog: readonly NamedEnvVarMeta[] | null;
  /**
   * Environnement à ÉVALUER, s'il n'est pas celui d'ici — ce que demande
   * `nodefony doctor --env production` depuis un poste de développement. Les
   * valeurs restent celles de la machine : on ne simule pas un déploiement, on
   * confronte l'environnement PRÉSENT aux exigences de celui qu'on VISE.
   */
  targetEnv?: string | null;
  /**
   * Les valeurs effectives que l'état du projet contredit (cf. `IEnvReport`).
   *
   * Établies par l'appelant, qui a le disque : cette fonction reste PURE, donc
   * éprouvable sans monter un projet.
   */
  inconsistencies?: readonly { name: string; message: string }[];
  /**
   * Raccourcis déclarés par les schémas des modules de l'application — lus
   * par l'appelant (import des modules), cette fonction restant pure.
   */
  moduleSettings?: readonly IModuleShortcut[];
}): IEnvReport {
  const { runtimeEnv, processEnv, files, catalog } = input;
  const appEnv = input.appEnv ?? null;
  const targetEnv = input.targetEnv ?? null;
  // Viser un environnement REMPLACE les étiquettes d'ici : demander
  // « production » depuis un poste ne doit pas continuer d'exiger ce qui n'est
  // requis qu'en développement.
  const stages = targetEnv
    ? [targetEnv]
    : resolveEnvStages({
        NODE_ENV: runtimeEnv,
        ...(appEnv ? { NF_ENV: appEnv } : {}),
      });

  /**
   * Origine d'une clé : le premier fichier de la cascade qui la définit AVEC la
   * valeur effective. Aucun ne correspond → le shell l'a posée (ou l'a écrasée,
   * puisqu'il gagne toujours).
   */
  const originOf = (name: string): string | null => {
    const effective = processEnv[name];
    if (effective === undefined) return null;
    for (const level of files) {
      if (level.vars?.[name] === effective) return level.source;
    }
    return "process.env";
  };

  /** Niveaux qui définissent la clé sans être son origine — donc ignorés. */
  const shadowsOf = (
    name: string,
    winner: string | null,
    secret: boolean,
    placement?: EnvVarPlacement,
  ): { source: string; value: string }[] => {
    const out: { source: string; value: string }[] = [];
    let passedWinner = winner === "process.env";
    for (const level of files) {
      const written = level.vars?.[name];
      if (written === undefined) continue;
      if (!passedWinner && level.source === winner) {
        passedWinner = true;
        continue;
      }
      if (passedWinner)
        out.push({
          source: level.source,
          value: reveal(written, secret, placement),
        });
    }
    return out;
  };

  const levels: IEnvLevel[] = [
    {
      rank: 1,
      source: "process.env",
      exists: true,
      count: Object.keys(processEnv).length,
    },
    // oxlint-disable-next-line no-map-spread -- l'objet est CONSTRUIT champ par champ ; le seul spread est le littéral conditionnel, forme imposée par `exactOptionalPropertyTypes` pour ne pas poser une clé à `undefined`
    ...files.map((f, i) => ({
      rank: i + 2,
      source: f.source,
      exists: f.vars !== null,
      count: f.vars ? Object.keys(f.vars).length : 0,
      ...(f.skipped ? { skipped: f.skipped } : {}),
    })),
  ];

  const declared = new Set((catalog ?? []).map((v) => v.name));
  // oxlint-disable-next-line no-map-spread -- projection EXPLICITE champ par champ ; les seuls spreads sont des littéraux conditionnels (description, défaut, valeurs admises), forme imposée par `exactOptionalPropertyTypes`
  const vars: IEnvVarReport[] = (catalog ?? []).map((meta) => {
    const raw = processEnv[meta.name];
    const secret = isSensitiveEnvVar(meta);
    const origin = originOf(meta.name);
    // La règle vient de `defineEnv` — celle que le BOOT applique. La réécrire
    // ici ferait diverger le diagnostic de ce qui se passera réellement.
    const required = isEnvVarRequired(meta, stages);
    return {
      name: meta.name,
      kind: meta.kind,
      declared: true,
      required,
      ...(meta.requiredIn ? { requiredIn: meta.requiredIn } : {}),
      secret,
      ...(meta.description ? { description: meta.description } : {}),
      value: raw === undefined ? null : reveal(raw, secret, meta.placement),
      origin,
      ...(meta.default !== undefined
        ? { default: revealDefault(meta.default, secret, meta.placement) }
        : {}),
      ...(meta.values ? { values: meta.values } : {}),
      // Une chaîne VIDE ne satisfait pas une exigence : c'est ainsi que
      // `defineEnv` la traite au boot, et un rapport qui la compterait comme
      // présente annoncerait vert un démarrage qui échouera.
      missing: required && (raw === undefined || raw === ""),
      shadowed: shadowsOf(meta.name, origin, secret, meta.placement),
    };
  });

  const overrides: IEnvOverrideReport[] = parseNfEnvOverrides(
    processEnv as NodeJS.ProcessEnv,
  ).map((o) => ({
    envKey: o.envKey,
    module: o.moduleSeg,
    path: o.path,
    value: reveal(processEnv[o.envKey] ?? "", pathLooksSecret(o.path)),
    origin: originOf(o.envKey),
  }));

  // Une variable que l'application déclare elle-même garde SA ligne.
  const moduleSettings = (input.moduleSettings ?? []).filter(
    (m) => !declared.has(m.env),
  );
  const moduleNames = new Set(moduleSettings.map((m) => m.env));
  // oxlint-disable-next-line no-map-spread -- objet CONSTRUIT champ par champ ; les seuls spreads sont des littéraux conditionnels, forme imposée par `exactOptionalPropertyTypes`
  const settings: IModuleSettingReport[] = moduleSettings.map((m) => {
    const raw = processEnv[m.env];
    const present = raw !== undefined && raw !== "";
    // Monté en fichier : la valeur n'est pas lue ici (la commande ne touche pas
    // au secret), on dit OÙ elle est — le chemin, lui, n'est pas un secret.
    const file = processEnv[`${m.env}_FILE`];
    if (!present && file !== undefined && file !== "") {
      return {
        name: m.env,
        module: m.module,
        path: m.path,
        ...(m.description ? { description: m.description } : {}),
        // Le défaut d'un SECRET ne sort jamais en clair, pas même dans `--json`.
        ...(m.default !== undefined && !m.secret
          ? { default: revealDefault(m.default, m.secret, m.placement) }
          : {}),
        secret: m.secret,
        ...(m.condition ? { condition: m.condition } : {}),
        value: `fichier ${file}`,
        origin: originOf(`${m.env}_FILE`),
      };
    }
    return {
      name: m.env,
      module: m.module,
      path: m.path,
      ...(m.description ? { description: m.description } : {}),
      // Le défaut d'un SECRET ne sort jamais en clair, pas même dans `--json`.
      ...(m.default !== undefined && !m.secret
        ? { default: revealDefault(m.default, m.secret, m.placement) }
        : {}),
      secret: m.secret,
      ...(m.condition ? { condition: m.condition } : {}),
      value: present ? reveal(raw, m.secret, m.placement) : null,
      origin: present ? originOf(m.env) : null,
    };
  });

  const notes: string[] = [];
  if (catalog === null) {
    notes.push(
      "catalogue des variables illisible — l'application n'est pas construite (`npm run build`) " +
        "ou n'exporte pas `env` : la cascade ci-dessus reste exacte, la liste des variables déclarées manque",
    );
  }

  return {
    runtimeEnv,
    appEnv,
    targetEnv,
    stages,
    levels,
    vars,
    overrides,
    unknown: collectUnknown(processEnv, declared, originOf, moduleNames),
    settings,
    reserved: collectReserved(processEnv, declared, originOf),
    inconsistencies: [...(input.inconsistencies ?? [])],
    catalogAvailable: catalog !== null,
    notes,
  };
}

/**
 * Le rapport réduit à UNE variable — `nodefony env NF_LOG_LEVEL`. La cascade
 * des fichiers reste entière (c'est elle qui explique la provenance) ; chaque
 * liste ne garde que ce qui porte ce nom. Un nom que rien ne porte le DIT, avec
 * le nom proche quand il y en a un : un rapport vide se lirait « tout va bien ».
 *
 * Pure : le code de sortie suit le rapport réduit — 78 seulement si CETTE
 * variable est requise et manque.
 *
 * @param report - le rapport complet.
 * @param name - le nom exact, casse comprise (les variables sont sensibles à
 *   la casse sous linux et macOS).
 * @returns un rapport neuf ; `report` n'est pas modifié.
 */
export function narrowEnvReport(report: IEnvReport, name: string): IEnvReport {
  const narrowed: IEnvReport = {
    ...report,
    vars: report.vars.filter((v) => v.name === name),
    overrides: report.overrides.filter((o) => o.envKey === name),
    unknown: report.unknown.filter((u) => u.name === name),
    reserved: report.reserved.filter((r) => r.name === name),
    settings: report.settings.filter((s) => s.name === name),
    inconsistencies: report.inconsistencies.filter((i) => i.name === name),
    notes: [...report.notes],
  };
  const found =
    narrowed.vars.length +
    narrowed.overrides.length +
    narrowed.unknown.length +
    narrowed.reserved.length +
    narrowed.settings.length;
  if (found === 0) {
    const suggestion = closestMatch(name, [
      ...report.vars.map((v) => v.name),
      ...report.settings.map((s) => s.name),
      ...report.reserved.map((r) => r.name),
    ]);
    narrowed.notes.push(
      `${name} : ni déclarée par l'application, ni présente dans l'environnement` +
        (suggestion === null ? "" : ` — vouliez-vous dire ${suggestion} ?`),
    );
  }
  return narrowed;
}

/**
 * Ce que Tab propose après `env` : les variables que l'application DÉCLARE
 * (`env.ts`, réglages des modules) et celles que l'environnement POSE (hors
 * catalogue, surcharges `NF__…`, variables du framework), chacune marquée
 * posée ou absente. Jamais la valeur : la bande s'affiche à l'écran, et un
 * secret y serait publié par la première capture.
 *
 * @param report - le rapport de l'environnement décrit (celui du serveur, en
 *   direct).
 * @returns les propositions, triées par nom, sans doublon.
 */
export function envCompletionItems(report: IEnvReport): ICompletionItem[] {
  const items = new Map<string, string>();
  const put = (name: string, detail: string): void => {
    if (!items.has(name)) items.set(name, detail);
  };
  for (const v of report.vars) {
    put(
      v.name,
      v.value !== null
        ? "posée"
        : v.missing
          ? "absente — requise"
          : v.default !== undefined
            ? "absente — défaut"
            : "absente",
    );
  }
  for (const s of report.settings) {
    put(s.name, `${s.value === null ? "absente" : "posée"} · ${s.module}`);
  }
  for (const o of report.overrides)
    put(o.envKey, `posée · surcharge ${o.module}`);
  for (const r of report.reserved) put(r.name, "posée · framework");
  for (const u of report.unknown) put(u.name, "posée · non déclarée");
  return [...items.keys()]
    .sort()
    .map((label) => ({ label, detail: items.get(label) ?? "" }));
}
