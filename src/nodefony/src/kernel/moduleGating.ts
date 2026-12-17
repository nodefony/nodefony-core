/**
 * La règle qui décide QUELS modules du manifeste seront chargés — et lesquels
 * disparaîtront.
 *
 * Extraite du Kernel pour une raison précise : cette décision se pose à DEUX
 * moments, et pas seulement au démarrage. Le boot l'applique pour de vrai ; le
 * diagnostic (`nodefony doctor --env production`) la rejoue à froid, sur un
 * poste de développement, pour répondre à la question qu'on se pose AVANT de
 * déployer — « qu'est-ce qui ne sera plus là, là-bas ? ». Deux copies de la
 * règle divergeraient au premier cas particulier, et c'est précisément le
 * silence qu'on veut casser qui reviendrait par la porte de derrière.
 *
 * Fonction PURE : ni `process.env`, ni kernel, ni journal. Ce qui la rend
 * éprouvable pour un environnement dans lequel on ne tourne PAS — et c'est tout
 * l'objet de son second lecteur.
 *
 * Deux filtres, appliqués l'un après l'autre :
 * 1. {@link gateModuleManifest} — `policy` et `when(config)`, pour tout run ;
 * 2. {@link gateLightRun} — le run allégé d'une commande de module, qui écarte
 *    les modules déclarés `servesTraffic` dans leur `package.json` (ADR-0032).
 *    Le diagnostic n'applique que le premier : il prédit un serveur.
 */
import type { IModuleManifestEntry } from "../types/IModuleManifest";
import type { IBootFailure } from "./bootReport";

/** Ce que la garde `when()` d'un manifeste reçoit — la config fusionnée du kernel. */
export type GateConfig = Parameters<
  NonNullable<IModuleManifestEntry["when"]>
>[0];

/** Une entrée retenue, prête à charger. */
export interface IModuleEntry {
  name: string;
  config?: Record<string, unknown> | undefined;
}

/** Un module volontairement écarté, avec la raison qui le dit. */
export interface IModuleGated {
  /** Nom d'entrée du manifeste (`config.modules`). */
  module: string;
  /** Raison lisible du non-chargement. */
  reason: string;
}

/** Ce que la règle décide d'un manifeste, sans rien exécuter. */
export interface IGatingOutcome {
  /** Les entrées retenues, dans l'ordre du manifeste (= priorité de chargement). */
  entries: IModuleEntry[];
  /** Les entrées écartées, avec leur raison. */
  gated: IModuleGated[];
  /**
   * Les modules `policy:"dev"` chargés en production PAR DÉROGATION.
   *
   * Rendus à part parce qu'ils appellent un geste que la règle pure ne peut pas
   * faire : le crier au journal et armer l'auto-arrêt. Un module de banc dans
   * un runtime de production est une surface offerte — personne ne doit la
   * découvrir en lisant les routes.
   */
  derogated: string[];
}

/** Ce que la règle a besoin de savoir de l'environnement — jamais lu ici. */
export interface IGatingInput {
  /** `true` si le runtime visé est un runtime de production (collapse dev/prod). */
  isProduction: boolean;
  /** `true` si la dérogation `NF_WITH_DEV_MODULES=1` est posée. */
  forceDevModules: boolean;
  /**
   * La config fusionnée, sur laquelle chaque `when()` est évalué.
   *
   * Le type est DÉRIVÉ de la garde du manifeste plutôt qu'importé du Kernel :
   * la règle n'a besoin de rien savoir du Kernel, et l'y raccrocher rendrait
   * ce module inatteignable depuis un diagnostic qui, justement, ne boote pas.
   */
  config: GateConfig;
}

/**
 * Les modules `policy: "dev"` sont-ils chargés dans ce runtime ?
 *
 * La règle UNIQUE : hors production toujours, en production seulement sous la
 * dérogation `NF_WITH_DEV_MODULES=1`. Le Kernel l'applique au gating, et la
 * publie à la configuration (`ctx.devModules`) — tout ce qui ACCOMPAGNE un module
 * de développement (son connecteur, sa zone) doit suivre CE verdict. Un fragment
 * qui recopiait `ctx.isProd` à la place oubliait la dérogation : le module était
 * chargé en production, son connecteur non, et ses entités restaient orphelines.
 *
 * @param isProduction - le runtime visé est-il un runtime de production ?
 * @param forceFlag - valeur brute de `NF_WITH_DEV_MODULES`.
 * @returns `true` si les modules de développement sont chargés.
 */
export function devModulesLoaded(
  isProduction: boolean,
  forceFlag: string | undefined,
): boolean {
  return !isProduction || forceFlag === "1";
}

/**
 * Normalise une entrée de manifeste écrite à la main — une chaîne nue ou un
 * objet. Seul `name` est vérifié : le reste de la forme est SUPPOSÉ.
 *
 * @param item - l'entrée telle qu'elle est déclarée.
 * @returns l'entrée objet, ou `null` si elle n'a pas de nom.
 */
function toManifestEntry(item: unknown): IModuleManifestEntry | null {
  const entry =
    typeof item === "string"
      ? { name: item }
      : (item as IModuleManifestEntry | null | undefined);
  return entry?.name ? entry : null;
}

/** La politique qui écarte un module d'un runtime de production — lue à UN endroit. */
function isDevPolicy(entry: IModuleManifestEntry): boolean {
  return entry.policy === "dev";
}

/**
 * Les modules du manifeste qu'un runtime de PRODUCTION écarte par leur
 * politique `policy: "dev"` — quel que soit le runtime qui pose la question.
 *
 * Le second lecteur est la génération des migrations : ce qu'elle écrit part
 * en base de production, donc elle doit savoir quels modules n'y seront pas,
 * y compris quand elle tourne en développement, où ils sont chargés. Les gardes
 * `when(config)` ne sont PAS évaluées : elles dépendent d'une configuration que
 * ce lecteur n'a pas, et la politique se lit sans elle.
 *
 * @param manifest - le manifeste `config.modules`, tel qu'il est déclaré.
 * @returns les noms d'entrée des modules de développement, dans l'ordre du manifeste.
 */
export function devOnlyModules(manifest: unknown): string[] {
  if (!Array.isArray(manifest)) return [];
  const names: string[] = [];
  for (const item of manifest as unknown[]) {
    const entry = toManifestEntry(item);
    if (entry !== null && isDevPolicy(entry)) names.push(entry.name);
  }
  return names;
}

/** La raison affichée quand la politique du module l'écarte d'un runtime de production. */
export const GATED_BY_POLICY = 'policy "dev" — runtime production';

/** La raison affichée quand la garde `when(config)` du module refuse. */
export const GATED_BY_CONDITION = "condition when(config) non remplie";

/**
 * Applique la règle de gating à un manifeste.
 *
 * `policy`/`when` ne font que FILTRER — jamais réordonner : l'ordre du tableau
 * est la priorité de chargement, et un tri introduirait une dépendance que
 * personne n'a écrite.
 *
 * @param manifest - le manifeste `config.modules`, tel qu'il est déclaré.
 * @param input - ce qu'il faut savoir de l'environnement visé.
 * @returns les entrées retenues, celles écartées, et les dérogations.
 */
export function gateModuleManifest(
  manifest: unknown,
  input: IGatingInput,
): IGatingOutcome {
  const entries: IModuleEntry[] = [];
  const gated: IModuleGated[] = [];
  const derogated: string[] = [];
  if (!Array.isArray(manifest)) return { entries, gated, derogated };

  for (const item of manifest as unknown[]) {
    const entry = toManifestEntry(item);
    if (entry === null) continue;

    if (isDevPolicy(entry) && input.isProduction) {
      if (input.forceDevModules) {
        derogated.push(entry.name);
      } else {
        gated.push({ module: entry.name, reason: GATED_BY_POLICY });
        continue;
      }
    }
    // Une garde qui lève ne doit pas emporter le boot entier : le manifeste
    // d'une application est écrit à la main, et une `when()` fautive laisserait
    // le Kernel sans le moindre module plutôt qu'avec un module de moins.
    let allowed = true;
    if (typeof entry.when === "function") {
      try {
        allowed = entry.when(input.config);
      } catch (e) {
        gated.push({
          module: entry.name,
          reason: `condition when(config) en erreur — ${(e as Error).message}`,
        });
        continue;
      }
    }
    if (!allowed) {
      gated.push({ module: entry.name, reason: GATED_BY_CONDITION });
      continue;
    }
    entries.push({ name: entry.name, config: entry.config });
  }
  return { entries, gated, derogated };
}

/**
 * Ce qu'un module déclare, dans le champ `nodefony` de son `package.json`, de
 * son rapport au run (ADR-0032).
 *
 * ```json
 * { "nodefony": { "servesTraffic": true, "loadAllModulesFor": ["frontend:build"] } }
 * ```
 *
 * La déclaration vit dans le `package.json` parce qu'elle doit se lire AVANT
 * l'import : un module ESM importé n'est jamais déchargé, et une déclaration
 * posée sur sa classe arriverait après la dépense qu'elle doit éviter.
 */
export interface IRunManifest {
  /**
   * Le module n'a de sens que si le process sert du trafic (routes, pages,
   * console d'administration, documentation servie) : le run allégé d'une
   * commande de module l'écarte.
   */
  servesTraffic: boolean;
  /**
   * Les commandes du module dont le run charge TOUS les modules — alias
   * compris. Un module `servesTraffic` y liste toutes les siennes, sinon elles
   * disparaîtraient avec lui ; n'importe quel module y liste celles qui servent
   * du trafic, et celles qui lisent ce que d'AUTRES modules apportent
   * (statiques, entités, gabarits, configuration d'un autre module) — sans
   * quoi leur run allégé rendrait, sans rien lever, un résultat amputé des
   * modules écartés.
   */
  loadAllModulesFor: readonly string[];
}

/**
 * Lit la déclaration de run d'un `package.json` déjà analysé.
 *
 * Fonction PURE, sur le même objet que lit la garde d'ordre des magasins
 * (`storeManifest.ts#parseStoreManifest`) : une seule lecture du disque par
 * module, deux analyses.
 *
 * @param raw - contenu d'un `package.json` (objet déjà analysé).
 * @returns la déclaration, ou `null` si le module ne dit rien du run — le cas
 *   courant, sans allocation.
 */
export function parseRunManifest(raw: unknown): IRunManifest | null {
  if (!raw || typeof raw !== "object" || !("nodefony" in raw)) return null;
  const meta = raw.nodefony;
  if (!meta || typeof meta !== "object") return null;
  const servesTraffic = "servesTraffic" in meta && meta.servesTraffic === true;
  const declared =
    "loadAllModulesFor" in meta ? meta.loadAllModulesFor : undefined;
  const loadAllModulesFor = Array.isArray(declared)
    ? declared.filter((c: unknown): c is string => typeof c === "string")
    : [];
  if (!servesTraffic && loadAllModulesFor.length === 0) return null;
  return { servesTraffic, loadAllModulesFor };
}

/**
 * La raison affichée quand le run allégé d'une commande de module écarte un
 * module qui ne sert que le trafic.
 *
 * @param command - la commande demandée sur la ligne de commande.
 * @returns la raison lisible, telle que le bilan de démarrage l'affiche.
 */
export function gatedByLightRunReason(command: string): string {
  return `servesTraffic — run allégé de la commande "${command}"`;
}

/** Ce que le run allégé décide des entrées déjà retenues par {@link gateModuleManifest}. */
export interface ILightRunOutcome {
  /** Les entrées chargées, dans l'ordre du manifeste. */
  entries: IModuleEntry[];
  /** Les entrées écartées parce qu'elles ne servent que le trafic. */
  gated: IModuleGated[];
}

/**
 * Applique la règle du run allégé (ADR-0032, D2 et D3) aux entrées retenues.
 *
 * Le run d'une commande de MODULE écarte les modules `servesTraffic` — sauf si
 * l'un des modules retenus déclare cette commande dans son `loadAllModulesFor`, auquel
 * cas tout est chargé. La décision se prend sur le NOM demandé, seul fait sûr
 * avant le chargement : le profil d'une commande de module n'est lu qu'après,
 * et il peut dire « serveur » (la garde {@link lightRunRefusal} ferme ce cas).
 *
 * Un module qui ne déclare rien est chargé : le comportement d'avant reste
 * celui de tout module tiers. L'ordre n'est jamais changé, seulement filtré.
 *
 * @param entries - les entrées retenues par `policy`/`when`, dans l'ordre.
 * @param manifests - la déclaration de run de chaque entrée, au MÊME rang
 *   (`null` = rien déclaré).
 * @param command - la commande de module demandée sur la ligne de commande.
 * @returns les entrées chargées et celles écartées, avec leur raison.
 */
export function gateLightRun(
  entries: IModuleEntry[],
  manifests: readonly (IRunManifest | null)[],
  command: string,
): ILightRunOutcome {
  for (const manifest of manifests) {
    if (manifest?.loadAllModulesFor.includes(command)) {
      return { entries, gated: [] };
    }
  }
  const kept: IModuleEntry[] = [];
  const gated: IModuleGated[] = [];
  let reason: string | null = null;
  for (const [i, entry] of entries.entries()) {
    if (manifests[i]?.servesTraffic === true) {
      reason ??= gatedByLightRunReason(command);
      gated.push({ module: entry.name, reason });
    } else {
      kept.push(entry);
    }
  }
  return { entries: kept, gated };
}

/**
 * Rédige le refus d'un run allégé dont la commande résolue sert du trafic.
 *
 * Le run a été allégé sur le NOM de la commande, avant le chargement ; son
 * profil, lu après, dit qu'elle servira du trafic — sans les modules écartés.
 * Démarrer livrerait un serveur amputé : on refuse, et on donne la ligne qui
 * répare, dans le fichier qui doit la porter.
 *
 * @param command - la commande résolue.
 * @param gated - les modules écartés par le run allégé.
 * @param packageJson - le `package.json` du module qui porte la commande, s'il
 *   est connu.
 * @returns le message destiné à l'auteur du module.
 */
export function lightRunRefusal(
  command: string,
  gated: readonly string[],
  packageJson: string | null,
): string {
  return (
    `Démarrage refusé — la commande "${command}" sert du trafic, mais son run ` +
    `a été allégé : ${gated.join(", ")} (servesTraffic) n'ont pas été chargés.\n` +
    `Une commande de module n'est connue qu'après le chargement des modules ; ` +
    `pour que son run les charge TOUS, elle se déclare avant.\n` +
    `Remède : ajouter "${command}" à "nodefony": { "loadAllModulesFor": [ … ] } dans ` +
    (packageJson === null
      ? `le package.json du module qui l'enregistre.`
      : `${packageJson}.`)
  );
}

/**
 * Rédige l'indice ajouté à « commande introuvable » quand le run a été allégé.
 *
 * Une commande introuvable est le plus souvent une faute de frappe. Mais dans
 * un run allégé, elle vient peut-être d'un module écarté qui a oublié de la
 * déclarer : sans cet indice, on chercherait une faute dans un nom juste.
 *
 * @param command - la commande demandée.
 * @param gated - les modules écartés par le run allégé.
 * @returns l'indice à afficher sous l'erreur.
 */
export function lightRunNotFoundHint(
  command: string,
  gated: readonly string[],
): string {
  return (
    `run allégé : ${gated.join(", ")} (servesTraffic) n'ont pas été chargés. ` +
    `Si "${command}" vient de l'un d'eux, il doit la déclarer dans ` +
    `"nodefony": { "loadAllModulesFor": [ … ] } de son package.json.`
  );
}

/**
 * Rédige l'indice ajouté à « commande introuvable » quand un module du
 * manifeste n'a pas pu être IMPORTÉ.
 *
 * Un module qui lève à l'import est sauté sans arrêter le démarrage (fail-soft) :
 * ses commandes n'existent donc pas. Sans cet indice, l'erreur envoie chercher
 * une faute de frappe dans un nom juste, et la cause — l'import qui a levé — ne
 * se lit que dans un avertissement que le démarrage silencieux d'une commande
 * peut avoir tu.
 *
 * @param command - la commande demandée.
 * @param failures - les échecs non bloquants du démarrage
 *   (`getBootReport().modulesSkipped`) ; seuls ceux de l'étape `load` comptent.
 * @returns l'indice à afficher sous l'erreur, ou `null` si aucun module n'a
 *   manqué son import.
 */
export function loadFailureNotFoundHint(
  command: string,
  failures: readonly IBootFailure[],
): string | null {
  const notLoaded = failures.filter((f) => f.phase === "load");
  if (notLoaded.length === 0) return null;
  return (
    `module(s) non chargé(s), import en échec : ${notLoaded
      .map((f) => `${f.module} (${f.reason})`)
      .join(" ; ")}. Si "${command}" vient de l'un d'eux, c'est cet import ` +
    `qu'il faut corriger, pas le nom de la commande.`
  );
}
