/**
 * Ce qui empêchera l'application de DÉMARRER — la troisième famille de `check`.
 *
 * Les deux autres regardent le CODE (câblage, dépendances déclarées) : elles
 * répondent « ce que tu as écrit tient-il debout ? ». Celle-ci regarde l'ÉTAT DE
 * L'INSTALLATION et répond à une autre question, celle qu'on se pose quand rien
 * ne démarre : « qu'est-ce qui manque ICI, sur cette machine, maintenant ? ».
 *
 * Cinq manquements, tous constatés au moins une fois en session :
 *
 * - une **variable requise absente** — l'application refuse de démarrer, et le
 *   message natif arrive au milieu d'un journal de boot ; requise ICI, ou
 *   requise LÀ OÙ L'ON VA (`requiredIn`, cf `--env production`) ;
 * - un **fichier `.env` suivi par git** — il porte les secrets du poste, et
 *   l'historique les garde après suppression ;
 * - un **module du manifeste non installé** — `use("@acme/blog")` déclaré,
 *   paquet absent : le Kernel échoue à l'import, très loin de la cause ;
 * - une **dépendance déclarée non installée** — un `npm install` oublié après un
 *   changement de branche ; l'erreur ne parle que du premier import rencontré ;
 * - un **port déjà tenu** par un processus tiers ;
 * - un **projet qui contredit son gestionnaire de paquets** — passé de npm à
 *   pnpm ou bun sans régénérer : module local non lié, override ignoré
 *   (`managerDrift.ts`).
 *
 * ## Deux principes que ces règles ne doivent JAMAIS enfreindre
 *
 * 1. **Ne jamais accuser une situation NORMALE.** Un serveur de développement
 *    qui tourne tient ses ports : c'est l'état sain le plus courant. La règle
 *    des ports distingue donc « tenu par NOUS » (silence) de « tenu par un
 *    tiers » (manquement) — un contrôle qui crie sur le cas nominal est un
 *    contrôle qu'on apprend à ignorer, et il emporte les vrais signaux avec lui.
 * 2. **Ne rien affirmer qu'on ne puisse constater.** Le catalogue des variables
 *    déclarées se lit dans le `dist/` de l'application : sur une application non
 *    construite il est ILLISIBLE, et l'absence de manquement ne prouve alors
 *    rien. Ce cas se DIT (`catalogUnreadable`), il ne se tait pas.
 */
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { isModulePath, resolveModuleEntry } from "../resolveModuleEntry";
import {
  dependencyNames,
  parsePackageManifest,
} from "../../cli/scaffold/packageManifest";
import { buildProjectEnvReport } from "../../cli/env";
import {
  resolvePortPolicy,
  type PortPolicy,
} from "../../service/dev/devProcess";
import {
  balancedBlock,
  stringLiteralEnd,
  withoutComments,
  readManifestCode,
  diskManifestReader,
} from "./sourceText";
import { checkManagerDrift, declaredPackageManager } from "./managerDrift";
import { npmQuarantineFinding } from "../../cli/releaseQuarantine";
import {
  packageManagerCommandLines,
  resolvePackageManager,
} from "../../cli/packageManager";

/** Un manquement qui empêche — ou empêchera — l'application de démarrer. */
export interface IReadinessFinding {
  kind:
    | "env-required-missing"
    | "env-file-tracked"
    | "module-not-installed"
    | "dep-not-installed"
    | "port-busy"
    | "infra-unreachable"
    /** Le projet contredit son gestionnaire de paquets (cf `managerDrift.ts`). */
    | "package-manager";
  /** Phrase actionnable : ce qui manque, et le geste qui le répare. */
  message: string;
  /** Fichier qui porte la déclaration, relatif à la racine (si pertinent). */
  file?: string;
}

/** Ce que le contrôle a pu regarder — et ce qu'il n'a PAS pu. */
export interface IReadinessResult {
  findings: IReadinessFinding[];
  /**
   * `true` si le catalogue des variables déclarées n'a pas pu être lu (typique
   * d'une application non construite). Le silence de la règle `env` ne vaut
   * alors pas quitus, et le rapport doit le dire.
   */
  catalogUnreadable: boolean;
  /** Infrastructures effectivement sondées (0 si aucune sonde fournie). */
  infraProbed: number;
  /** Ports effectivement sondés (vide si aucune sonde n'a été fournie). */
  portsProbed: number[];
  /**
   * Ports tenus par un tiers que le démarrage CONTOURNERA — politique `auto`,
   * le serveur glisse au port libre suivant et l'annonce. Ce n'est pas un
   * manquement (l'application démarre), mais ça se DIT : elle ne servira pas
   * l'adresse attendue.
   */
  portsShifting: number[];
  /**
   * Pourquoi le contrôle « fichier d'environnement suivi par git » n'a PAS eu
   * lieu — `null` quand il a regardé.
   *
   * Sans dépôt git, l'absence de trouvaille ne prouve rien : c'est le cas
   * qu'un outil de diagnostic doit ÉNONCER plutôt qu'afficher en vert.
   */
  trackedUnknown: string | null;
}

/**
 * Le VERDICT d'une sonde de port, injecté — jamais mesuré ici.
 *
 * Une capacité se CONSTATE et se transmet ; la faire mesurer par la règle
 * l'aurait rendue inéprouvable sans ouvrir de vrais ports, donc non testée sur
 * la seule branche qui compte (le port tenu par un tiers).
 */
/**
 * Le VERDICT de joignabilité des infrastructures DÉCLARÉES — injecté, comme la
 * sonde de ports, et pour la même raison : une capacité se CONSTATE.
 *
 * Pourquoi ce contrôle existe. Une commande qui ne déclare pas
 * `externalServices` n'ouvre aucune connexion — c'est voulu. Mais alors PLUS
 * PERSONNE ne remarque qu'une base déclarée est injoignable : le diagnostic,
 * dont c'est précisément le métier, passait à côté de la panne n°1. Le serveur,
 * lui, refuse de démarrer — sauf qu'on lance justement `doctor` quand le
 * serveur ne démarre pas.
 *
 * Ce que la sonde couvre, et ce qu'elle NE couvre PAS : elle constate qu'un nom
 * se résout et qu'un port accepte une connexion. Elle ne vérifie ni les
 * identifiants, ni l'existence de la base, ni TLS — c'est le serveur qui les
 * éprouve au démarrage. Une sonde qui prétendrait davantage mentirait, et le
 * message le dit à l'utilisateur.
 */
export interface IInfraProbe {
  /** Cibles effectivement sondées (vide si rien n'est déclaré). */
  targets: readonly IInfraTarget[];
  /** Celles qui n'ont pas répondu, avec la cause CONSTATÉE. */
  unreachable: readonly { target: IInfraTarget; cause: string }[];
}

/** Une infrastructure déclarée, telle que la sonde l'a lue. */
export interface IInfraTarget {
  /** Nature de l'infra — le vocabulaire du dépôt, jamais « rôle ». */
  infra: "database" | "cache";
  /** La variable RÉELLEMENT lue (l'alias de plateforme n'est pas `NF_*`). */
  from: string;
  scheme: string;
  host: string;
  port: number;
}

export interface IPortProbe {
  /** Ports effectivement sondés par l'appelant. */
  probed: readonly number[];
  /** Ceux qui sont TENUS. */
  busy: readonly number[];
  /**
   * `true` si ce qui tient ces ports est NOTRE runtime (superviseur de
   * développement, serveur lancé par `nodefony`). C'est l'état sain le plus
   * courant : la règle se tait alors.
   */
  ownedByUs: boolean;
}

/**
 * Le VERDICT de git sur les fichiers d'environnement — injecté, jamais mesuré ici.
 *
 * Même raison que la sonde de ports : une capacité se CONSTATE et se transmet.
 * Lancer `git` depuis la règle la rendrait inéprouvable sans dépôt, donc non
 * testée sur la seule branche qui compte — celle où un secret est versionné.
 */
export interface ITrackedEnvProbe {
  /**
   * `false` si git n'a rien pu dire (pas un dépôt, binaire absent). Le contrôle
   * est alors SAUTÉ — pas vert.
   */
  supported: boolean;
  /** Fichiers d'environnement LOCAUX effectivement suivis, relatifs à la racine. */
  tracked: readonly string[];
  /** Ce qui a empêché de constater — présent seulement si `supported` est faux. */
  reason?: string;
}

/**
 * Ce qui borne le chargement d'une brique déclarée : `when` (une condition
 * évaluée au démarrage), `dev` (`policy: "dev"`, jamais en production).
 */
export type ModuleCondition = "when" | "dev";

/** Une brique déclarée dans le manifeste, et ce qui borne son chargement. */
export interface IDeclaredModule {
  /** Nom du paquet (`@nodefony/redis`). */
  name: string;
  /** `null` : chargée sans condition. */
  condition: ModuleCondition | null;
}

/**
 * La condition que porte un appel `use(…)`, lue sur son texte.
 *
 * `when` l'emporte sur `policy: "dev"` : une condition qui peut être fausse
 * en développement dit davantage qu'une restriction à ce mode.
 */
function callCondition(call: string): ModuleCondition | null {
  if (/\bwhen\s*:/u.test(call)) return "when";
  if (/\bpolicy\s*:\s*["'`]dev["'`]/u.test(call)) return "dev";
  return null;
}

/**
 * Les éléments de premier niveau d'une liste (contenu d'un `[…]`), avec leur
 * position — les virgules imbriquées dans un appel ou un objet ne séparent
 * rien, celles d'une chaîne non plus.
 */
function topLevelElements(body: string): { text: string; at: number }[] {
  const out: { text: string; at: number }[] = [];
  let depth = 0;
  let from = 0;
  let i = 0;
  while (i < body.length) {
    const c = body[i];
    if (c === '"' || c === "'" || c === "`") {
      i = stringLiteralEnd(body, i);
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) {
      out.push({ text: body.slice(from, i), at: from });
      from = i + 1;
    }
    i++;
  }
  out.push({ text: body.slice(from), at: from });
  return out;
}

/**
 * Les briques déclarées dans le manifeste `modules` de `nodefony.config.ts`,
 * avec ce qui borne leur chargement.
 *
 * Lecture TEXTUELLE, et c'est un choix : le manifeste est du TypeScript, il ne
 * s'évalue pas sans construire l'application — or c'est précisément une
 * application qui ne démarre pas qu'on veut diagnostiquer. On y perd les appels
 * construits dynamiquement ; on y gagne de répondre quand rien d'autre ne
 * répond. Un nom non littéral est simplement ignoré, jamais deviné.
 *
 * Deux formes déclarent une brique, et les deux sont lues : `use("…", …)`
 * partout dans le fichier, et la chaîne NUE (`"@nodefony/documentation"`)
 * posée telle quelle dans la liste `modules: [ … ]`. Ne lire que la première
 * rendait invisible toute brique déclarée par son seul nom. Une condition
 * (`when`, `policy: "dev"`) ne se lit que sur un `use(…)` — une chaîne nue
 * n'en porte pas. La condition n'est jamais ÉVALUÉE : seul le démarrage le
 * peut.
 *
 * @param source - contenu de `nodefony.config.ts`.
 * @returns les briques dédoublonnées, dans l'ordre de lecture ; une brique
 *   déclarée deux fois est conditionnelle seulement si TOUTES ses déclarations
 *   le sont.
 */
export function declaredModuleEntries(source: string): IDeclaredModule[] {
  const clean = withoutComments(source);
  const found: { at: number; entry: IDeclaredModule }[] = [];
  for (const m of clean.matchAll(/\buse\(\s*["'`]([^"'`]+)["'`]/gu)) {
    const name = m[1];
    if (name === undefined) continue;
    const call = balancedBlock(clean, m.index + m[0].indexOf("("));
    found.push({
      at: m.index,
      entry: { name, condition: callCondition(call) },
    });
  }
  const list = /\bmodules\s*:\s*\[/u.exec(clean);
  if (list !== null) {
    const open = list.index + list[0].length - 1;
    for (const el of topLevelElements(balancedBlock(clean, open))) {
      const bare = /^\s*["'`]([^"'`]+)["'`]\s*$/u.exec(el.text)?.[1];
      if (bare !== undefined) {
        found.push({
          at: open + 1 + el.at,
          entry: { name: bare, condition: null },
        });
        continue;
      }
      // Forme objet du manifeste — `{ name: "@x/y", policy: "dev" }`. Ignorée,
      // la brique disparaissait de tous les lecteurs (notice `.env.example`,
      // `doctor`, `card`) sans un mot.
      const named = /^\s*\{[\s\S]*?\bname\s*:\s*["'`]([^"'`]+)["'`]/u.exec(
        el.text,
      )?.[1];
      if (named !== undefined) {
        found.push({
          at: open + 1 + el.at,
          entry: { name: named, condition: callCondition(el.text) },
        });
      }
    }
  }
  found.sort((a, b) => a.at - b.at);
  const byName = new Map<string, IDeclaredModule>();
  for (const { entry } of found) {
    const seen = byName.get(entry.name);
    if (seen === undefined) byName.set(entry.name, { ...entry });
    else if (entry.condition === null) seen.condition = null;
  }
  return [...byName.values()];
}

/**
 * Noms des briques déclarées dans le manifeste `modules` de `nodefony.config.ts`
 * — cf {@link declaredModuleEntries}, dont c'est la projection.
 *
 * @param source - contenu de `nodefony.config.ts`.
 * @returns les noms déclarés, dédoublonnés, dans l'ordre de lecture.
 */
export function declaredModules(source: string): string[] {
  return declaredModuleEntries(source).map((e) => e.name);
}

/**
 * `true` si le paquet est résolvable depuis l'application.
 *
 * Deux façons de l'être, toutes deux légitimes : présent dans `node_modules`
 * (installé ou lié par npm), ou porté par un espace de travail local
 * (`modules/<nom-court>` — ce que produit `nodefony create module`, avant même
 * que `npm install` n'ait posé le lien).
 */
function isPackageResolvable(projectRoot: string, name: string): boolean {
  if (existsSync(path.join(projectRoot, "node_modules", name))) return true;
  const court = name.includes("/")
    ? name.slice(name.lastIndexOf("/") + 1)
    : name;
  return existsSync(path.join(projectRoot, "modules", court));
}

/**
 * Conséquence commune à toute entrée du manifeste qui ne se charge pas.
 *
 * Ce message a dit le CONTRAIRE de ce que fait le framework, et c'est pire
 * qu'un silence : il annonçait « le démarrage échouera à l'import », envoyant
 * chercher un crash qui n'existe pas. Mesuré : le Kernel charge les modules en
 * fail-soft, l'application démarre, et le bilan dit « BOOT dégradé — 1 en
 * échec ». C'est exactement le cas que `check` est seul à savoir redire APRÈS
 * coup — encore faut-il qu'il le décrive.
 */
const FAIL_SOFT_CONSEQUENCE =
  "le boot ne s'arrêtera PAS : le module est écarté (fail-soft) et " +
  "l'application démarre AMPUTÉE de ce qu'il apporte, sans erreur au point d'usage";

/**
 * Dit pourquoi une entrée du manifeste `modules` ne se chargera pas, ou `null`
 * si elle se charge.
 *
 * Une entrée CHEMIN (`{ name: "./src/demo" }`) se juge par la règle du Kernel
 * lui-même ({@link resolveModuleEntry}), jamais par une copie : le dossier se
 * résout par le `main` de son `package.json`. La juger comme un nom de paquet
 * la cherchait sous `node_modules/./src/demo` et l'accusait à tort, geste
 * absurde compris (`npm install ./src/demo`).
 *
 * @param projectRoot - racine de l'application.
 * @param name - l'entrée telle qu'écrite dans le manifeste.
 * @param add - geste d'installation d'un paquet, dans la langue du gestionnaire.
 * @returns le message du manquement, ou `null`.
 */
function unloadableModule(
  projectRoot: string,
  name: string,
  add: (pkg: string) => string,
): string | null {
  if (isModulePath(name)) {
    // Le Kernel rend le spécificateur NU quand la résolution échoue.
    if (resolveModuleEntry(projectRoot, name) !== name) return null;
    return existsSync(path.resolve(projectRoot, name))
      ? `le manifeste charge "${name}" mais son point d'entrée est INTROUVABLE ` +
          `(le champ main de son package.json ne mène à aucun fichier — module ` +
          `pas encore bâti ?) — ${FAIL_SOFT_CONSEQUENCE} : bâtir le module, ou ` +
          `corriger son main`
      : `le manifeste charge "${name}" mais ce chemin n'EXISTE PAS (relatif à ` +
          `la racine de l'application) — ${FAIL_SOFT_CONSEQUENCE} : corriger le ` +
          `chemin, ou retirer la ligne du manifeste`;
  }
  if (isPackageResolvable(projectRoot, name)) return null;
  return (
    `le manifeste charge "${name}" mais le paquet est INTROUVABLE ` +
    `(ni dans node_modules, ni dans modules/) — ${FAIL_SOFT_CONSEQUENCE} : ` +
    `${add(name)}, ou retirer la ligne du manifeste`
  );
}

/**
 * Contrôle l'état d'installation et l'environnement d'une application.
 *
 * @param input.projectRoot - racine de l'application (porte `nodefony.config.ts`).
 * @param input.probe - sonde de ports, ou `null` pour ne pas sonder (le contrôle
 *   reste alors purement fichiers).
 * @returns les manquements, et ce qui n'a pas pu être contrôlé.
 */
export async function checkReadiness(input: {
  projectRoot: string;
  probe?: IPortProbe | null;
  /** Verdict de joignabilité des infras déclarées — `null` = non sondé. */
  infra?: IInfraProbe | null;
  /**
   * Environnement à ÉVALUER, s'il n'est pas celui d'ici (`doctor --env
   * production`). Les valeurs restent celles de la machine.
   */
  targetEnv?: string | null;
  /** Verdict de git sur les fichiers d'environnement, ou `null` pour ne pas regarder. */
  tracked?: ITrackedEnvProbe | null;
  /**
   * `servers.portPolicy` déclaré, injecté — lu dans le manifeste quand il est
   * absent.
   */
  portPolicy?: PortPolicy | null;
  /**
   * Agent du gestionnaire qui lance la commande (`npm_config_user_agent`),
   * injecté — lu dans l’environnement quand il est absent.
   */
  userAgent?: string | null;
}): Promise<IReadinessResult> {
  const { projectRoot } = input;
  const targetEnv = input.targetEnv ?? null;
  const findings: IReadinessFinding[] = [];

  // ─── 1. Variables d'environnement REQUISES ────────────────────────────────
  // Déléguée à la brique de `nodefony env` : une seconde définition de « quelle
  // valeur est effective » divergerait de la première sans que rien ne le dise.
  const env = await buildProjectEnvReport(projectRoot, projectRoot, targetEnv);
  const catalogUnreadable = env.vars.length === 0;
  for (const v of env.vars.filter((x) => x.missing)) {
    // Une variable requise ICI et une variable requise LÀ-BAS n'appellent pas
    // le même geste : la première empêche de démarrer maintenant, la seconde
    // attend le déploiement. Un message unique enverrait chercher une panne
    // locale qui n'existe pas.
    const elsewhere = targetEnv !== null;
    findings.push({
      kind: "env-required-missing",
      message: elsewhere
        ? `la variable ${v.name} est REQUISE en ${targetEnv} et n'a aucune valeur ici — ` +
          `le déploiement refusera de démarrer : la poser dans l'environnement ` +
          `du conteneur (Secret k8s, vault), jamais en git`
        : `la variable REQUISE ${v.name} n'a aucune valeur — l'application ne démarrera pas : ` +
          `la poser dans .env (ou dans l'environnement du conteneur)`,
      file: ".env",
    });
  }

  // ─── 1 bis. Un secret local SUIVI par git ─────────────────────────────────
  // `.env` porte les secrets du poste — c'est la convention que le framework
  // écrit lui-même dans `.env.example`. Versionné, il met ses secrets dans
  // l'historique, d'où ils ne partent plus :
  // le retirer de l'index ne réécrit pas les commits déjà poussés.
  const trackedUnknown =
    input.tracked && !input.tracked.supported
      ? (input.tracked.reason ?? "git n'a rien pu dire de ce dossier")
      : input.tracked
        ? null
        : "aucun verdict git n'a été fourni à ce contrôle";
  for (const file of input.tracked?.supported ? input.tracked.tracked : []) {
    findings.push({
      kind: "env-file-tracked",
      // Le geste se sépare par la flèche — c'est la convention que le rendu
      // lit pour le poser seul sur sa ligne et le reprendre dans « à faire
      // ensuite ». Noyé dans la phrase, il ne se copie pas.
      message:
        `${file} est SUIVI par git — il porte les secrets de la machine, et ` +
        `l'historique les garde même après suppression : tout secret déjà ` +
        `poussé est COMPROMIS, il faut le faire tourner. Puis ajouter le ` +
        `fichier à .gitignore. → git rm --cached ${file}`,
      file,
    });
  }

  // ─── 2 & 3. Ce qui est DÉCLARÉ est-il INSTALLÉ ? ──────────────────────────
  // Le manifeste ET ses fragments : un `use()` extrait dans `nodefony/config/`
  // doit être vu, sinon « brique déclarée mais non installée » se tait.
  const manifestCode = readManifestCode(projectRoot, diskManifestReader);
  // Le geste d'installation se dit dans la langue du gestionnaire du projet —
  // la même décision que `nodefony install`, configuration comprise.
  const configured = declaredPackageManager(manifestCode);
  const commands = packageManagerCommandLines(
    resolvePackageManager({
      configured: configured ?? undefined,
      dir: projectRoot,
    }).name,
  );
  if (manifestCode !== "") {
    for (const name of declaredModules(manifestCode)) {
      const problem = unloadableModule(projectRoot, name, commands.add);
      if (problem === null) continue;
      findings.push({
        kind: "module-not-installed",
        message: problem,
        file: "nodefony.config.ts",
      });
    }
  }

  const pkgFile = path.join(projectRoot, "package.json");
  if (existsSync(pkgFile)) {
    // Un manifeste illisible ne déclare rien : ce contrôle n'est pas celui qui
    // le signale.
    let declared: Set<string>;
    try {
      declared = dependencyNames(
        parsePackageManifest(readFileSync(pkgFile, "utf8"), pkgFile),
        ["dependencies", "devDependencies"],
      );
    } catch {
      declared = new Set<string>();
    }
    // Les `devDependencies` comptent AUSSI : une application qui ne démarre pas
    // en développement est très exactement le cas qu'on diagnostique. En
    // revanche l'absence totale de `node_modules` ne se rapporte pas paquet par
    // paquet — ce serait cent lignes pour dire « npm install ».
    if (existsSync(path.join(projectRoot, "node_modules"))) {
      for (const name of declared) {
        // Une plage `file:`/`link:` non installée reste un défaut d'install,
        // mais le chemin de résolution est le même : présence du dossier.
        if (existsSync(path.join(projectRoot, "node_modules", name))) continue;
        findings.push({
          kind: "dep-not-installed",
          message:
            `${name} est déclaré dans package.json mais ABSENT de node_modules — ` +
            `l'erreur au démarrage ne nommera que le premier import rencontré : ${commands.install}`,
          file: "package.json",
        });
      }
    }
  }

  // ─── 3 bis. Le projet suit-il SON gestionnaire de paquets ? ───────────────
  // Passer de npm à pnpm ou bun sans régénérer laisse des fichiers que le
  // nouvel outil ne lit pas : un module non lié se paie au démarrage.
  for (const f of checkManagerDrift({ projectRoot, configured })) {
    findings.push({ kind: "package-manager", ...f });
  }

  // ─── 3 ter. La quarantaine des versions tierces tient-elle ? ──────────────
  // De npm 11.10 à 11.16, `.npmrc` met en quarantaine SANS lire l’exemption
  // du framework : l’installation du jour d’une publication de Nodefony échoue.
  // La version se constate dans l’agent de l’invocation, jamais devinée.
  const npmrcFile = path.join(projectRoot, ".npmrc");
  const quarantine = npmQuarantineFinding(
    input.userAgent === undefined
      ? process.env["npm_config_user_agent"]
      : (input.userAgent ?? undefined),
    existsSync(npmrcFile) ? readFileSync(npmrcFile, "utf8") : null,
  );
  if (quarantine !== null) {
    findings.push({
      kind: "package-manager",
      message: quarantine,
      file: ".npmrc",
    });
  }

  // ─── 4. Ports déjà tenus ──────────────────────────────────────────────────
  // Un port tenu n'empêche de démarrer QUE sous la politique `strict` : en
  // `auto` (défaut en développement) le serveur glisse au port libre suivant.
  // La règle est CELLE du serveur (`resolvePortPolicy`), jamais une copie —
  // annoncer un EADDRINUSE à une application qui démarre très bien fait un
  // rouge que l'on apprend à ignorer.
  const portsProbed = [...(input.probe?.probed ?? [])];
  const portsShifting: number[] = [];
  if (input.probe && !input.probe.ownedByUs && input.probe.busy.length > 0) {
    const environment = targetEnv ?? "development";
    const policy = resolvePortPolicy(
      environment,
      input.portPolicy ?? declaredPortPolicy(projectRoot) ?? undefined,
    );
    for (const port of input.probe.busy) {
      if (policy === "auto") {
        portsShifting.push(port);
        continue;
      }
      findings.push({
        kind: "port-busy",
        message:
          `le port ${port} est déjà tenu par un autre processus — le démarrage ` +
          `échouera en EADDRINUSE (servers.portPolicy « strict » en ${environment}) : ` +
          `nodefony status pour voir ce qui tourne, nodefony stop pour un runtime Nodefony`,
      });
    }
  }

  for (const { target, cause } of input.infra?.unreachable ?? []) {
    findings.push({
      kind: "infra-unreachable",
      message:
        `${target.from} déclare ${target.scheme} sur ${target.host}:${target.port} ` +
        `— injoignable (${cause}). Démarrer l'infrastructure ou corriger l'URL ; ` +
        `identifiants et nom de base NON vérifiés par cette sonde`,
    });
  }

  return {
    findings,
    catalogUnreadable,
    portsProbed,
    portsShifting,
    infraProbed: input.infra?.targets.length ?? 0,
    trackedUnknown,
  };
}

/**
 * `servers.portPolicy` tel que le manifeste l'écrit en littéral, ou `null`.
 *
 * Lecture du TEXTE, comme le reste du diagnostic (aucun boot) : une valeur
 * calculée n'est pas vue, et le défaut de l'environnement s'applique alors.
 *
 * @param projectRoot - racine de l'application.
 * @returns la politique déclarée, ou `null`.
 */
function declaredPortPolicy(projectRoot: string): PortPolicy | null {
  const code = readManifestCode(projectRoot, diskManifestReader);
  const match = /\bportPolicy\s*:\s*["'](auto|strict)["']/u.exec(code);
  return match ? (match[1] as PortPolicy) : null;
}
