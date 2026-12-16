/**
 * `doctor` — les GARDES du projet sont-elles armées ?
 *
 * 🔴 Ce contrôle ne signale JAMAIS une occurrence de CODE. Le linter et le
 * vérificateur de types détectent déjà `any` explicite et `@ts-ignore`, et ils
 * le font correctement : un contrôle recopié en expression régulière se
 * tromperait sur les commentaires et les chaînes, et divergerait de la règle au
 * premier cas particulier. C'est écrit ici en toutes lettres pour que personne
 * ne l'ajoute plus tard.
 *
 * Il lit en revanche les COMMENTAIRES qui font taire ces outils (#1149) —
 * `eslint-disable…`, `oxlint-disable…`, `@ts-ignore`. Aucun outil ne les juge :
 * le linter ne connaît que la directive INUTILE (`reportUnusedDisableDirectives`),
 * et une directive qui tait une vraie erreur passe. C'est un filet décroché
 * ligne par ligne, et c'est donc l'affaire de ce contrôle. Une directive qui
 * DÉCLARE sa raison est une exception énoncée : listée, jamais refusée — un
 * framework ne limite pas l'usage, il exige qu'il soit dit. La raison s'écrit
 * sous deux formes : `-- raison` sur la ligne de la directive (convention
 * ESLint), ou un bloc de commentaires `//` collé juste au-dessus d'elle
 * (#1284, {@link reasonAbove}) — une ligne vide entre les deux la fait perdre.
 *
 * Ce que `doctor` apporte, et que personne ne fait : vérifier que la garde
 * EXISTE. Une application où quelqu'un a mis `"no-explicit-any": "off"`, retiré
 * `--deny-warnings`, ou cassé la chaîne `verify` n'a plus de filet — et rien ne
 * le signale, puisque le lint passe. Un filet décroché ne fait pas de bruit ;
 * c'est toute la difficulté.
 *
 * ⚠️ La désactivation SOUS les tests, la configuration et les scripts est
 * VOULUE : un décor écrit `any` à dessein. C'est ce qui rend un `off` global
 * difficile à repérer à l'œil — il ressemble à ceux-là.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  packageManagerCommandLines,
  resolvePackageManager,
} from "../../cli/packageManager";
import { isJsonObject, parseJsoncObject } from "../../cli/jsonc";
import {
  parseSilencingDirective,
  reasonAbove,
  SILENCING_DIRECTIVE_PATTERN,
  type ISilencingDirective,
} from "./directives";
import { wiringTargets } from "./projectScope";
import { sourceComments } from "./sourceText";
import { collectSources } from "./walk";

/** Une garde décrochée. */
export interface IGuardFinding {
  kind:
    | "lint-not-blocking"
    | "lint-missing"
    | "rule-disabled"
    | "rule-missing"
    | "typecheck-missing"
    | "verify-missing"
    | "verify-broken"
    | "check-silenced";
  message: string;
  file: string;
}

/** Une exception DÉCLARÉE — une directive qui dit pourquoi elle fait taire. */
export interface IGuardNotice {
  message: string;
  /** Le fichier et la ligne (`nodefony/controller/X.ts:12`). */
  file: string;
}

/** Ce que le contrôle a pu constater. */
export interface IGuardResult {
  findings: IGuardFinding[];
  /** Les gardes effectivement CONSTATÉES en place — le compte du sommaire. */
  armed: number;
  /**
   * Le NOM de chacune — sans quoi « 5 gardes armées » ne dit rien.
   *
   * Un compte seul se lit comme un quitus : le lecteur ne sait ni ce qui est
   * gardé, ni ce qui ne l'est pas, et n'a aucun moyen de vérifier que la garde
   * qu'il croyait posée en fait partie. Les noms sont hétérogènes par nature —
   * des scripts du manifeste et des règles du linter — et c'est précisément ce
   * qu'il faut montrer : le chiffre agrégeait deux choses sans le dire.
   */
  armedNames: string[];
  /** `true` si la configuration du linter n'a pas pu être lue. */
  linterUnreadable: boolean;
  /** `true` si le manifeste n'a pas pu être lu. */
  manifestUnreadable: boolean;
  /**
   * Les directives de sourdine qui DÉCLARENT leur raison — hors verdict.
   * Facultatif : un rapport produit avant ce champ reste lisible.
   */
  silencedNotices?: IGuardNotice[];
}

/**
 * Les règles dont la désactivation retire un filet, et pourquoi.
 *
 * Nommées ici plutôt que devinées : ce sont celles que le projet a choisies et
 * que sa doctrine cite (« 0 `any`, 0 `@ts-ignore` »). Une liste dérivée de la
 * configuration ne dirait rien — c'est justement l'absence qu'on cherche.
 */
export const REQUIRED_RULES: readonly {
  name: string;
  why: string;
  /**
   * La catégorie oxlint qui l'active SANS déclaration — constatée en exécutant
   * `oxlint` catégorie par catégorie, jamais déduite d'une documentation. Un
   * projet qui active cette catégorie a la garde, même sans nommer la règle :
   * l'ignorer ferait crier `doctor` sur une configuration saine.
   */
  category: string;
}[] = [
  {
    name: "typescript/no-explicit-any",
    why: "un `any` explicite éteint le typage là où il compte le plus",
    category: "restriction",
  },
  {
    name: "typescript/ban-ts-comment",
    why: "`@ts-ignore` fait taire le compilateur sans laisser de trace",
    category: "pedantic",
  },
];

/**
 * Les chemins où la désactivation d'une règle est VOULUE.
 *
 * Un décor de test écrit `any` à dessein, une configuration d'outil aussi. Un
 * `off` qui ne vise que ces chemins n'est pas un filet décroché — le confondre
 * avec un `off` global ferait crier `doctor` sur une configuration saine.
 */
const ALLOWED_OFF = ["test", "spec", "config", "scripts", "skills"];

/**
 * Où vit le code d'une application (et de chacun de ses modules) : le serveur
 * et le front. Les tests, déjà écartés par le marcheur commun, et les zones de
 * {@link ALLOWED_OFF} y restent libres.
 */
const APPLICATION_DIRS = ["nodefony", "frontend"];

/** Les sources qu'un linter ou le compilateur lisent — donc qu'on peut faire taire. */
const DIRECTIVE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];

/** Ce que la chaîne `verify` doit enchaîner pour mériter son nom. */
export const VERIFY_STEPS: readonly string[] = ["typecheck", "lint", "test"];

/** Les sévérités qui n'arment RIEN. `allow` est le mot d'oxlint pour `off`. */
const SILENT_SEVERITIES = new Set<unknown>(["off", "allow", 0]);

/** Une valeur de règle qui NE garde plus rien. */
function isOff(value: unknown): boolean {
  if (SILENT_SEVERITIES.has(value)) return true;
  if (Array.isArray(value)) return SILENT_SEVERITIES.has(value[0]);
  return false;
}

/**
 * Le nom d'une règle réduit à ce qui l'identifie vraiment.
 *
 * `typescript/no-explicit-any`, `@typescript-eslint/no-explicit-any` et
 * `no-explicit-any` désignent la MÊME règle — oxlint accepte les trois formes
 * (constaté en l'exécutant). Comparer les chaînes brutes faisait donc déclarer
 * « absente » une règle écrite sous un autre de ses noms.
 *
 * @param name - le nom tel que la configuration l'écrit.
 * @returns le segment qui suit le dernier `/`.
 */
function ruleKey(name: string): string {
  const at = name.lastIndexOf("/");
  return at === -1 ? name : name.slice(at + 1);
}

/**
 * La valeur déclarée pour une règle, quel que soit l'alias employé.
 *
 * @param rules - le bloc `rules` de la configuration.
 * @param name - la règle cherchée.
 * @returns la valeur déclarée, ou `undefined` si la règle n'est pas nommée.
 */
function declaredRule(rules: Record<string, unknown>, name: string): unknown {
  const wanted = ruleKey(name);
  let found: unknown;
  // La DERNIÈRE déclaration gagne, comme dans l'objet JSON lui-même.
  for (const key of Object.keys(rules)) {
    if (ruleKey(key) === wanted) found = rules[key];
  }
  return found;
}

/**
 * La catégorie qui armerait la règle est-elle activée ?
 *
 * @param linter - la configuration du linter.
 * @param category - la catégorie oxlint de la règle.
 * @returns `true` si la catégorie est déclarée avec une sévérité qui mord.
 */
function categoryArms(
  linter: Record<string, unknown>,
  category: string,
): boolean {
  const categories = objectField(linter, "categories");
  const severity = categories[category];
  return severity !== undefined && !isOff(severity);
}

/** `true` si ce motif de fichiers ne vise que des zones où le `off` est voulu. */
function isAllowedScope(files: unknown): boolean {
  const list = Array.isArray(files) ? files : [files];
  if (list.length === 0) return false;
  return list.every(
    (f) =>
      typeof f === "string" &&
      ALLOWED_OFF.some((word) => f.toLowerCase().includes(word)),
  );
}

/**
 * Ce fichier est-il dans une zone où faire taire un outil est VOULU ?
 *
 * La liste est celle des exceptions du linter ({@link ALLOWED_OFF}), jugée sur
 * chaque segment du chemin — dossier ou morceau du nom (`vite.config.ts`) —
 * plutôt que par sous-chaîne : `ContestController.ts` n'est pas un test.
 *
 * Le chemin est pris SOUS le module, jamais depuis la racine : un module peut
 * s'appeler `test` (ce dépôt en a un), et son nom n'en fait pas un décor.
 *
 * @param rel - le chemin relatif au module (ou à l'application), en `/`.
 * @returns `true` si le fichier est un test, une configuration, un script.
 */
function isAllowedFile(rel: string): boolean {
  return rel
    .toLowerCase()
    .split(/[/.]/u)
    .some((part) => ALLOWED_OFF.includes(part));
}

/**
 * Ce que la directive fait taire, en mots.
 *
 * @param d - la directive.
 * @returns la liste des règles, ou ce qu'elle tait tout entier.
 */
function silencedWhat(d: ISilencingDirective): string {
  if (d.tool === "typescript") return "le vérificateur de types";
  return d.rules.length > 0
    ? d.rules.map((r) => `\`${r}\``).join(", ")
    : "TOUTES les règles du linter";
}

/**
 * Les directives de sourdine du code de l'application.
 *
 * @param projectRoot - la racine du projet.
 * @param ignorePatterns - les motifs que le linter ne lit pas (code généré) :
 *   une directive y est hors de propos.
 * @returns les directives sans raison (manquements), et celles qui en
 *   déclarent une (exceptions énoncées).
 */
function silencedChecks(
  projectRoot: string,
  ignorePatterns: readonly string[],
): { findings: IGuardFinding[]; notices: IGuardNotice[] } {
  const findings: IGuardFinding[] = [];
  const notices: IGuardNotice[] = [];
  const pm = packageManagerCommandLines(
    resolvePackageManager({ dir: projectRoot }).name,
  );
  for (const target of wiringTargets(projectRoot)) {
    for (const file of collectSources(target, {
      extensions: DIRECTIVE_EXTENSIONS,
      subdirs: APPLICATION_DIRS,
    })) {
      // Un chemin qu'on COMPARE s'écrit en `/` (axiome 2), sur les trois systèmes.
      const rel = path.relative(projectRoot, file).split(path.sep).join("/");
      if (isAllowedFile(path.relative(target, file).split(path.sep).join("/")))
        continue;
      if (ignorePatterns.some((p) => path.posix.matchesGlob(rel, p))) continue;
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        continue; // un fichier illisible n'accuse personne
      }
      // Le tri rapide d'abord : presque aucun fichier n'en porte.
      if (!SILENCING_DIRECTIVE_PATTERN.test(text)) continue;
      const comments = sourceComments(text);
      for (let i = 0; i < comments.length; i++) {
        const comment = comments[i];
        if (comment === undefined) continue;
        const d = parseSilencingDirective(comment.body);
        if (!d) continue;
        const where = `${rel}:${comment.line}`;
        const reason = d.reason ?? reasonAbove(comments, i);
        if (reason !== null) {
          notices.push({
            file: where,
            message: `\`${d.directive}\` fait taire ${silencedWhat(d)} — raison déclarée : « ${reason} »`,
          });
          continue;
        }
        const fix =
          d.tool === "typescript"
            ? `corriger l'erreur de type (\`${pm.run("typecheck")}\` sans la directive la nomme) ; une exception voulue se déclare : \`@ts-expect-error -- raison\`, ou par un commentaire \`//\` juste au-dessus`
            : `corriger ce que le linter signale (\`${pm.run("lint")}\` sans la directive le nomme${d.rules.some((r) => r.endsWith("no-deprecated")) ? ", et son message porte le REMPLAÇANT de l'API dépréciée" : ""}) ; une exception voulue se déclare : \`${d.directive}${d.rules.length > 0 ? " " + d.rules.join(", ") : ""} -- raison\`, ou par un commentaire \`//\` juste au-dessus`;
        findings.push({
          kind: "check-silenced",
          file: where,
          message:
            `\`${d.directive}\` fait taire ${silencedWhat(d)} sans dire pourquoi : ` +
            `un rouge se corrige, il ne se tait pas. → ${fix}`,
        });
      }
    }
  }
  return { findings, notices };
}

/** Lit un JSON qui tolère les commentaires — la configuration du linter en a. */
function readJsonc(file: string): Record<string, unknown> | null {
  try {
    return parseJsoncObject(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Un champ objet d'une grille, ou un objet vide. */
function objectField(
  grid: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const value = grid[key];
  return isJsonObject(value) ? value : {};
}

/** Un champ tableau d'une grille, ou un tableau vide. */
function listField(grid: Record<string, unknown>, key: string): unknown[] {
  const value = grid[key];
  return Array.isArray(value) ? value : [];
}

/**
 * La grille de lint EFFECTIVE : le fichier et les grilles qu'il étend
 * (`extends`), fusionnés comme oxlint les fusionne — règles et catégories de la
 * dernière grille qui les nomme, surcharges cumulées dans l'ordre. `env` et
 * `ignorePatterns` restent ceux du fichier SEUL : oxlint ne les hérite pas.
 *
 * Sans cette lecture, une application dont `.oxlintrc.json` étend la grille
 * livrée paraissait n'armer aucune règle.
 *
 * @param file - chemin natif de la grille
 * @param seen - grilles déjà ouvertes sur ce chemin (un cycle est illisible)
 * @returns la grille fusionnée, ou `null` si elle — ou une grille qu'elle
 *   étend — est illisible ou absente : oxlint refuserait alors tout
 */
function readEffectiveLinter(
  file: string,
  seen: ReadonlySet<string> = new Set(),
): Record<string, unknown> | null {
  const own = readJsonc(file);
  if (own === null) return null;
  const extended = listField(own, "extends");
  if (extended.length === 0) return own;
  const visited = new Set([...seen, file]);
  const rules: Record<string, unknown> = {};
  const categories: Record<string, unknown> = {};
  const overrides: unknown[] = [];
  for (const entry of extended) {
    if (typeof entry !== "string") return null;
    const target = path.resolve(path.dirname(file), entry);
    if (visited.has(target)) return null;
    const base = readEffectiveLinter(target, visited);
    if (base === null) return null;
    Object.assign(rules, objectField(base, "rules"));
    Object.assign(categories, objectField(base, "categories"));
    overrides.push(...listField(base, "overrides"));
  }
  return {
    ...own,
    rules: { ...rules, ...objectField(own, "rules") },
    categories: { ...categories, ...objectField(own, "categories") },
    overrides: [...overrides, ...listField(own, "overrides")],
  };
}

export interface IGuardCheckOptions {
  /** Racine du projet — c'est elle qui porte le manifeste et la configuration. */
  projectRoot: string;
}

/**
 * Constate que les gardes du projet sont armées.
 *
 * @param options - la racine du projet.
 * @returns les gardes décrochées, et le nombre de celles qui tiennent.
 */
export function checkGuards(options: IGuardCheckOptions): IGuardResult {
  const findings: IGuardFinding[] = [];
  let armed = 0;
  const armedNames: string[] = [];

  const manifestPath = path.join(options.projectRoot, "package.json");
  const linterPath = path.join(options.projectRoot, ".oxlintrc.json");
  const manifest = readJsonc(manifestPath);
  const linter = readEffectiveLinter(linterPath);
  const manifestFile = "package.json";
  const linterFile = ".oxlintrc.json";

  if (manifest) {
    const scripts = (manifest.scripts ?? {}) as Record<string, unknown>;
    const lint = typeof scripts.lint === "string" ? scripts.lint : "";
    const typecheck =
      typeof scripts.typecheck === "string" ? scripts.typecheck : "";
    const verify = typeof scripts.verify === "string" ? scripts.verify : "";

    // Un linter qui rend 0 sur un avertissement ne garde rien : les règles du
    // projet sont en `warn`, et c'est `--deny-warnings` qui les rend bloquantes.
    if (!lint) {
      // Une garde ABSENTE ne doit jamais compter comme armée : c'est le mode
      // de défaillance que ce contrôle existe pour attraper, et il l'a
      // reproduit sur lui-même — un projet sans `lint` affichait « gardes
      // armées » sans qu'aucun linter n'ait jamais tourné.
      findings.push({
        kind: "lint-missing",
        file: manifestFile,
        message:
          "aucun script `lint` : les règles du projet ne sont exécutées par " +
          "personne — ni en local, ni dans une forge, et leur configuration " +
          "ne garde alors plus rien. " +
          '→ `npm pkg set scripts.lint="oxlint --deny-warnings"`',
      });
    } else if (!lint.includes("--deny-warnings")) {
      findings.push({
        kind: "lint-not-blocking",
        file: manifestFile,
        message:
          "le script `lint` ne porte pas `--deny-warnings` : les règles du " +
          "projet sont en `warn`, donc le linter passe même quand elles " +
          "mordent — la garde est là, mais elle ne retient rien",
      });
    } else {
      armed++;
      armedNames.push("lint");
    }

    if (!typecheck) {
      findings.push({
        kind: "typecheck-missing",
        file: manifestFile,
        message:
          "aucun script `typecheck` : le bundler ne vérifie PAS les types, " +
          "et rien d'autre ne le fait — du code qui ne compile pas peut " +
          "être publié sans qu'aucune barrière ne s'y oppose. " +
          '→ `npm pkg set scripts.typecheck="tsgo --noEmit"`',
      });
    } else {
      armed++;
      armedNames.push("typecheck");
    }

    const missing = VERIFY_STEPS.filter((step) => !verify.includes(step));
    if (!verify) {
      findings.push({
        kind: "verify-missing",
        file: manifestFile,
        message:
          "aucune chaîne `verify` : rien n'enchaîne " +
          `${VERIFY_STEPS.join(", ")} en une seule commande — c'est celle ` +
          "qu'une forge appelle, et celle qu'on tape avant de publier. " +
          // `npm pkg set` vaut pour tous : npm vient avec Node et n'écrit
          // que le manifeste. La CHAÎNE, elle, parle le gestionnaire du projet.
          `→ \`npm pkg set scripts.verify="${VERIFY_STEPS.map((e) => packageManagerCommandLines(resolvePackageManager({ dir: options.projectRoot }).name).run(e)).join(" && ")}"\``,
      });
    } else if (missing.length > 0) {
      findings.push({
        kind: "verify-broken",
        file: manifestFile,
        message:
          `la chaîne \`verify\` n'enchaîne plus ${missing.join(", ")} : ` +
          "elle passe donc en ignorant ce qu'elle est censée contrôler, et " +
          "c'est elle qu'une forge appelle",
      });
    } else if (verify) {
      armed++;
      armedNames.push("verify");
    }
  }

  if (linter) {
    const rules = objectField(linter, "rules");
    const overrides = listField(linter, "overrides");
    for (const { name, why, category } of REQUIRED_RULES) {
      if (isOff(declaredRule(rules, name))) {
        findings.push({
          kind: "rule-disabled",
          file: linterFile,
          message: `la règle \`${name}\` est désactivée GLOBALEMENT — ${why}`,
        });
        continue;
      }
      // Une exception large est un `off` global qui n'en a pas l'air : elle se
      // lit comme les exceptions VOULUES (tests, config, scripts) et personne
      // ne la distingue à l'œil.
      const large = overrides.find((o) => {
        const bag = (o ?? {}) as Record<string, unknown>;
        const r = (bag.rules ?? {}) as Record<string, unknown>;
        return isOff(declaredRule(r, name)) && !isAllowedScope(bag.files);
      });
      if (large) {
        const target = (large as { files?: unknown }).files;
        findings.push({
          kind: "rule-disabled",
          file: linterFile,
          message:
            `la règle \`${name}\` est désactivée sur ${JSON.stringify(target)} — ` +
            `hors des zones où c'est voulu (tests, configuration, scripts). ${why}`,
        });
        continue;
      }
      // 🔴 Une règle qu'on ne trouve NULLE PART n'est pas armée. Elle n'est
      // active par défaut dans aucune catégorie que ce projet déclare : la
      // compter faisait rendre « 3 gardes armées » sur une configuration vide.
      if (
        declaredRule(rules, name) === undefined &&
        !categoryArms(linter, category)
      ) {
        findings.push({
          kind: "rule-missing",
          file: linterFile,
          message:
            `la règle \`${name}\` n'est déclarée nulle part, et la catégorie ` +
            `\`${category}\` qui l'activerait n'est pas retenue : elle ne dit ` +
            `donc rien. ${why}`,
        });
        continue;
      }
      armed++;
      armedNames.push(name);
    }
  }

  // Les directives EN LIGNE : une garde armée dans la configuration peut être
  // décrochée fichier par fichier, et ni le linter ni le compilateur ne le
  // disent. Les motifs ignorés du linter désignent le code généré.
  const ignored = Array.isArray(linter?.ignorePatterns)
    ? linter.ignorePatterns.filter((p): p is string => typeof p === "string")
    : [];
  const silenced = silencedChecks(options.projectRoot, ignored);
  findings.push(...silenced.findings);

  return {
    findings,
    armed,
    armedNames,
    linterUnreadable: linter === null,
    manifestUnreadable: manifest === null,
    silencedNotices: silenced.notices,
  };
}
