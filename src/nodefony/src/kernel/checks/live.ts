/**
 * `doctor --live` — l'étage 2 : ce que seule l'application DÉMARRÉE peut dire.
 *
 * La lecture pure fait la force de `doctor` : elle répond sur une application
 * qui ne démarre plus. Mais elle est **structurellement incapable** de voir
 * trois choses où l'on tombe en panne — l'état de la base et de ses migrations,
 * la validation d'une zone de firewall par son authentificateur, et ce que le
 * gating de production retire. Aucune de ces vérités n'est dans un fichier :
 * elles naissent au boot.
 *
 * 🔴 **RIEN n'est calculé ici.** Ces vérités ont déjà des producteurs — les
 * mêmes que la console d'administration et que `nodefony inspect` — et le dépôt
 * interdit d'en écrire une seconde version (« 1 RÈGLE = 1 implémentation ») : un
 * verdict recalculé en statique divergerait en silence, et c'est la porte
 * secondaire qu'on croirait sur parole. Ce module APPELLE, traduit un refus en
 * état d'exécution, et rend les phrases du producteur telles quelles.
 *
 * ⚠️ Le core ne peut importer ni l'ORM ni la sécurité (le graphe de dépendances
 * va dans l'autre sens). C'est précisément ce que le plan d'administration
 * permet : on désigne un producteur par son nom (`orm`, `security`), et son
 * absence est une RÉPONSE — « ce module n'est pas chargé » — pas une erreur.
 */
import {
  callAdminEndpoint,
  type IAdminBrokerLike,
} from "../inspect/adminSubjects";
import type { IAdminCaller } from "../adminPlane/adminCaller";
import type { IExecution } from "./report";
import {
  checkGating,
  NO_TARGET,
  type IGatingInput,
  type IProvidedService,
} from "./gating";
import type { IModuleGated } from "../moduleGating";
import { checkTargetStores, type IStoresCheckInput } from "./stores";

/**
 * Les familles que seul un boot peut renseigner.
 *
 * UNE liste, dont le type se dérive : quand la troisième est arrivée, le compte
 * « 2 » était écrit en dur dans trois tests et dans `liveNotRun`, qui les
 * énumérait à la main. Une famille de plus, et chacun d'eux mentait à sa façon.
 */
export const LIVE_FAMILIES = [
  "migrations",
  "firewall",
  "oauth",
  "delivered",
  "gating",
  "stores",
] as const;

/** Une famille que seul un boot peut renseigner. */
export type LiveFamily = (typeof LIVE_FAMILIES)[number];

/** Un manquement constaté sur l'application VIVANTE. */
export interface ILiveFinding {
  kind:
    | "migrations-not-ok"
    | "firewall-config-invalid"
    | "firewall-zone-open-to-signup"
    | "oauth-provider-failed"
    | "delivered-copy-outdated"
    | "delivered-copy-missing"
    | "delivered-contribution-failed"
    | "service-lost"
    /** Une brique durable rangée en mémoire dans l'environnement visé. */
    | "store-volatile"
    /** Une brique sur le SQLite local PAR DÉFAUT — un constat, pas un manquement. */
    | "store-local-default";
  /**
   * La phrase du PRODUCTEUR, telle qu'il l'a écrite.
   *
   * Ni reformulée ni résumée : c'est lui qui sait pourquoi il refuse, et la
   * même phrase s'affiche déjà dans la console d'administration. Deux
   * rédactions du même fait finiraient par se contredire.
   */
  message: string;
  /** Le geste que le producteur propose (`nextActions[0]`), prêt à taper. */
  action?: string | undefined;
  /** L'endpoint qui l'a dit — pour aller vérifier à la source. */
  source: string;
}

/** Ce que l'étage 2 a constaté, et ce qu'il n'a PAS pu regarder. */
export interface ILiveResult {
  findings: ILiveFinding[];
  execution: Record<LiveFamily, IExecution>;
  /**
   * Les modules que l'environnement VISÉ écarte — une INFORMATION, pas un
   * verdict.
   *
   * Un module `policy: "dev"` retiré en production est le comportement NORMAL :
   * l'annoncer en manquement ferait crier `doctor` sur le cas sain, et c'est
   * ainsi qu'on apprend à passer outre. Seul ce qu'il emporte AVEC lui — un
   * service que plus personne ne fournit — devient un manquement.
   */
  gatedModules?: IModuleGated[];
}

/** Un objet indexable, sans rien affirmer de son contenu. */
type Bag = Record<string, unknown>;

/** `true` si la valeur est un objet non nul — la seule garde avant d'indexer. */
function isBag(value: unknown): value is Bag {
  return typeof value === "object" && value !== null;
}

/** Lit une chaîne à une clé, ou `undefined` — jamais de `as` aveugle. */
function readString(bag: unknown, key: string): string | undefined {
  if (!isBag(bag)) return undefined;
  const value = bag[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * La première commande proposée par un producteur, telle qu'il l'a écrite.
 *
 * Le contrat est partagé par l'ORM (`IOrmMigrationAction`) et par le pilote SQL
 * (`IMigrationAction`) : `{ command, args }`. On ne lit que `command` — les
 * arguments servent à qui exécute, pas à qui affiche.
 */
function firstAction(payload: unknown): string | undefined {
  if (!isBag(payload)) return undefined;
  const actions = payload.nextActions;
  if (!Array.isArray(actions) || actions.length === 0) return undefined;
  return readString(actions[0], "command");
}

/**
 * Le verdict que le migrateur rend quand il n'y a RIEN à faire.
 *
 * 🔴 `"up-to-date"`, et pas `"ok"`. Ce contrôle comparait à `"ok"` — un mot qui
 * n'existe dans aucune énumération du produit : les verdicts sont
 * `up-to-date | pending | drift | failed | adopt | divergent`
 * (`MigrationVerdictName`, dans le module ORM). Il ne pouvait donc JAMAIS être
 * vert : une base parfaitement à
 * jour était rapportée comme un manquement, en portant sa propre phrase — « le
 * connecteur est à jour » — sous un `✗`. Le verdict et son message se
 * contredisaient dans la même ligne.
 *
 * Rien ne l'a vu parce que le DÉCOR du test posait le MÊME mot inventé pour
 * son cas sain : les deux erreurs se validaient l'une l'autre. Un décor qui
 * parle une autre langue que le produit valide n'importe quoi.
 *
 * Le cœur ne peut pas IMPORTER l'énumération : elle vit dans un module que le
 * cœur ne connaît pas (la dépendance va dans l'autre sens). La valeur est donc
 * recopiée ici — et un cas de `doctorLive.test.ts` la confronte au source du
 * module quand celui-ci est présent, pour que la copie ne puisse pas dériver
 * en silence.
 */
const HEALTHY_MIGRATION_VERDICT = "up-to-date";

/**
 * L'état des migrations du connecteur par défaut.
 *
 * Trois issues, et chacune se DIT : le module n'est pas là, la base ne migre
 * pas par fichiers (ce n'est pas une panne — une base NoSQL résorbe l'écart
 * autrement), ou le verdict est rendu tel quel.
 */
async function checkMigrations(
  broker: IAdminBrokerLike | undefined,
  caller: IAdminCaller,
): Promise<{ findings: ILiveFinding[]; execution: IExecution }> {
  const read = await callAdminEndpoint(
    broker,
    { namespace: "orm", path: "migrations", label: "état des migrations" },
    caller,
  );

  if (!read.ok) {
    if (read.reason === "producer-missing")
      return {
        findings: [],
        execution: {
          ran: false,
          reason:
            "aucun ORM chargé dans cette application — il n'y a pas de base " +
            "dont l'état pourrait être constaté",
          short: "aucun ORM",
          notApplicable: true,
          unlock: 'déclare un module ORM (`use("@nodefony/drizzle")`)',
        },
      };
    // 501 : la base ne se met PAS à jour par migrations versionnées. Le
    // producteur le dit dans son corps ; le répéter en manquement ferait
    // passer une architecture pour une panne.
    const code = readString(
      isBag(read.body) ? read.body.error : undefined,
      "code",
    );
    if (code === "NF_MIGRATE_NO_MIGRATIONS")
      return {
        findings: [],
        execution: {
          ran: false,
          reason:
            readString(
              isBag(read.body) ? read.body.error : undefined,
              "summary",
            ) ?? "cette base ne se met pas à jour par des migrations de schéma",
          short: "sans migrations",
          notApplicable: true,
        },
      };
    return {
      findings: [],
      execution: {
        ran: false,
        reason: read.message,
        short: "non lisible",
        ...(read.reason === "endpoint-missing"
          ? { unlock: "vérifie la version du module ORM" }
          : {}),
      },
    };
  }

  const verdict = readString(read.data, "verdict");
  // Un verdict absent n'est PAS un quitus : le producteur a répondu, mais pas
  // ce qu'on lit — le dire vaut mieux que compter zéro manquement.
  if (verdict === undefined)
    return {
      findings: [],
      execution: {
        ran: false,
        reason:
          "le module ORM a répondu sans verdict de migration — format " +
          "inattendu, rien ne peut en être conclu",
        short: "format inattendu",
      },
    };

  if (verdict === HEALTHY_MIGRATION_VERDICT)
    return { findings: [], execution: { ran: true } };

  const summary = readString(read.data, "summary");
  return {
    execution: { ran: true },
    findings: [
      {
        kind: "migrations-not-ok",
        message: summary ?? `migrations : verdict « ${verdict} »`,
        ...(firstAction(read.data) ? { action: firstAction(read.data) } : {}),
        source: "orm/migrations",
      },
    ],
  };
}

/**
 * La cohérence de la configuration du firewall, telle que LUI la voit.
 *
 * Le firewall pose son erreur de configuration au boot et loggue en CRITIC
 * **pendant que le boot continue** : la contradiction est donc connue de
 * l'application, et personne ne va la lire. C'est exactement le genre de fait
 * qu'un diagnostic doit remonter — il ne se voit dans aucun fichier, puisqu'il
 * naît de la confrontation d'une zone et de son authentificateur.
 */
async function checkFirewall(
  broker: IAdminBrokerLike | undefined,
  caller: IAdminCaller,
): Promise<{ findings: ILiveFinding[]; execution: IExecution }> {
  const read = await callAdminEndpoint(
    broker,
    { namespace: "security", path: "firewall", label: "firewall" },
    caller,
  );

  if (!read.ok) {
    if (read.reason === "producer-missing")
      return {
        findings: [],
        execution: {
          ran: false,
          reason:
            "aucun module de sécurité chargé — il n'y a pas de zone dont la " +
            "cohérence pourrait être constatée",
          short: "sans firewall",
          notApplicable: true,
          unlock: 'déclare `use("@nodefony/security")`',
        },
      };
    return {
      findings: [],
      execution: { ran: false, reason: read.message, short: "non lisible" },
    };
  }

  // `configValid` est le champ du contrat (`IFirewallDescription`). Son
  // ABSENCE se dit, elle ne se lit pas comme « valide » : c'est la même règle
  // qu'un contrôle sauté — un silence ne vaut pas quitus.
  const description = read.data;
  const valid = isBag(description) ? description.configValid : undefined;
  if (typeof valid !== "boolean")
    return {
      findings: [],
      execution: {
        ran: false,
        reason:
          "le module de sécurité a répondu sans dire si sa configuration est " +
          "valide — format inattendu",
        short: "format inattendu",
      },
    };

  if (valid)
    return {
      findings: zonesOpenToSignup(description),
      execution: { ran: true },
    };

  const cause = readString(description, "configError");
  return {
    execution: { ran: true },
    findings: [
      {
        kind: "firewall-config-invalid",
        message:
          "la configuration du firewall est INVALIDE — le pare-feu est en " +
          "repli fermé, toute requête est capturée" +
          (cause ? ` : ${cause}` : ""),
        source: "security/firewall",
      },
    ],
  };
}

/**
 * Les zones que le firewall déclare ouvertes à toute inscription OAuth.
 *
 * LUES, jamais recalculées : la règle vit dans `@nodefony/security`, qui rédige
 * aussi le constat et ses gestes. Un firewall qui ne publie pas le champ (plus
 * ancien) ne produit aucun constat — son silence n'accuse personne.
 *
 * @param description - la description publiée par `security/firewall`.
 * @returns un constat par zone ouverte.
 */
function zonesOpenToSignup(description: unknown): ILiveFinding[] {
  const zones = isBag(description) ? description.zones : undefined;
  if (!Array.isArray(zones)) return [];
  const found: ILiveFinding[] = [];
  for (const zone of zones) {
    if (!isBag(zone) || zone.openToSignup !== true) continue;
    const notice = zone.openToSignupNotice;
    const message = readString(notice, "message");
    if (!message) continue;
    const action = readString(notice, "action");
    found.push({
      kind: "firewall-zone-open-to-signup",
      message,
      ...(action ? { action } : {}),
      source: "security/firewall",
    });
  }
  return found;
}

/** Le nom lisible de chaque sonde du diagnostic OAuth, côté rapport. */
const OAUTH_CHECK_LABELS: Record<string, string> = {
  discovery: "découverte",
  authorization: "URL de retour",
  token: "secret",
  theme: "thème",
};

/**
 * Le branchement de chaque fournisseur OAuth, tel que le service `oauth2` le
 * diagnostique — émetteur, URL de retour, secret.
 *
 * Ce que seul un boot peut dire, ET seul le réseau : la configuration est
 * valide dans les fichiers, et le fournisseur la refuse quand même. Le
 * diagnostic vit dans `@nodefony/security` (le même que
 * `security:oauth:doctor`) ; on n'en rend que les sondes en ÉCHEC — une sonde
 * non concluante n'est ni un quitus ni un manquement, la commande dédiée la
 * montre.
 */
async function checkOAuth(
  broker: IAdminBrokerLike | undefined,
  caller: IAdminCaller,
): Promise<{ findings: ILiveFinding[]; execution: IExecution }> {
  const read = await callAdminEndpoint(
    broker,
    {
      namespace: "security",
      path: "oauth/diagnosis",
      label: "diagnostic OAuth",
    },
    caller,
  );

  if (!read.ok) {
    if (read.reason === "producer-missing")
      return {
        findings: [],
        execution: {
          ran: false,
          reason:
            "aucun module de sécurité chargé — il n'y a pas de fournisseur " +
            "OAuth dont le branchement pourrait être constaté",
          short: "sans sécurité",
          notApplicable: true,
        },
      };
    return {
      findings: [],
      execution: {
        ran: false,
        reason: read.message,
        short: "non lisible",
        ...(read.reason === "endpoint-missing"
          ? { unlock: "vérifie la version de @nodefony/security" }
          : {}),
      },
    };
  }

  const providers = isBag(read.data) ? read.data.providers : undefined;
  if (!Array.isArray(providers))
    return {
      findings: [],
      execution: {
        ran: false,
        reason:
          "le module de sécurité a répondu sans liste de fournisseurs — " +
          "format inattendu, rien ne peut en être conclu",
        short: "format inattendu",
      },
    };
  if (providers.length === 0)
    return {
      findings: [],
      execution: {
        ran: false,
        reason:
          "aucun fournisseur OAuth configuré — il n'y a pas de branchement " +
          "à éprouver",
        short: "aucun fournisseur",
        notApplicable: true,
      },
    };

  const findings: ILiveFinding[] = [];
  for (const diagnosis of providers) {
    const name = readString(diagnosis, "provider") ?? "?";
    const checks = isBag(diagnosis) ? diagnosis.checks : undefined;
    if (!Array.isArray(checks)) continue;
    for (const check of checks) {
      if (readString(check, "status") !== "failed") continue;
      // Une sonde que cette table ne connaît pas encore garde son NOM : un
      // libellé vide a déjà rendu « keycloak —  : … ».
      const checkName = readString(check, "name") ?? "?";
      const label = OAUTH_CHECK_LABELS[checkName] ?? checkName;
      findings.push({
        kind: "oauth-provider-failed",
        message: `${name} — ${label} : ${readString(check, "message") ?? ""}`,
        action: `nodefony security:oauth:doctor --provider ${name}`,
        source: "security/oauth/diagnosis",
      });
    }
  }
  return { findings, execution: { ran: true } };
}

/** Le geste qui rafraîchit les copies intactes — celui que la commande nomme. */
export const DELIVERED_UPDATE_ACTION = "nodefony scaffold:sync --update";

/** Combien de chemins un constat nomme avant de résumer le reste. */
const DELIVERED_NAMED = 3;

/**
 * Les chaînes d'une liste d'un rapport — rien d'autre n'y est lu.
 *
 * @param report - un rapport de contribution, tel que le producteur le rend
 * @param key - la liste à lire
 * @returns les chemins, ou `[]` si la liste manque
 */
function stringsAt(report: unknown, key: string): string[] {
  const list = isBag(report) ? report[key] : undefined;
  return Array.isArray(list)
    ? list.filter((p): p is string => typeof p === "string")
    : [];
}

/** « 1 copie intacte », « 3 copies intactes ». */
function countedCopies(n: number, adjective: string): string {
  const s = n > 1 ? "s" : "";
  return `${String(n)} copie${s} ${adjective}${s}`;
}

/** Les premiers chemins nommés, le reste compté. */
function namedPaths(paths: string[]): string {
  const named = paths.slice(0, DELIVERED_NAMED).join(", ");
  const rest = paths.length - DELIVERED_NAMED;
  return rest > 0
    ? `${named} et ${String(rest)} autre${rest > 1 ? "s" : ""}`
    : named;
}

/**
 * Les fichiers que les paquets installés ont livrés à l'application — le thème
 * Keycloak de `@nodefony/security`, entre autres — et qui sont restés en retard
 * sur la version installée.
 *
 * LU, jamais recalculé : le plan vient de l'endpoint `kernel/scaffold`, le
 * même que la console d'administration, qui appelle la même fonction que
 * `scaffold:sync --update --dry-run` (`runAppContributions`). Deux
 * manquements, que la même commande répare : une copie INTACTE en retard (le
 * paquet a changé, la copie que l'application monte ne l'a pas suivi) et un
 * fichier livré ABSENT (un habillage ajouté par une version plus récente). Une
 * copie RETOUCHÉE (`modified`) appartient à l'application — jamais signalée,
 * comme un thème qui n'est pas celui du framework.
 *
 * Le plan IMPORTE les modules de contribution : c'est de l'outillage de
 * développement, et le producteur le refuse ailleurs — refus rendu tel quel,
 * en famille non contrôlée.
 */
async function checkDelivered(
  broker: IAdminBrokerLike | undefined,
  caller: IAdminCaller,
): Promise<{ findings: ILiveFinding[]; execution: IExecution }> {
  const read = await callAdminEndpoint(
    broker,
    {
      namespace: "kernel",
      path: "scaffold",
      label: "fichiers livrés par les paquets",
    },
    caller,
  );

  if (!read.ok) {
    if (read.reason === "producer-missing")
      return {
        findings: [],
        execution: {
          ran: false,
          reason:
            "le plan d'administration du kernel n'est pas chargé — les " +
            "fichiers livrés par les paquets ne peuvent pas être constatés",
          short: "sans plan",
          notApplicable: true,
        },
      };
    // Le refus du producteur dit POURQUOI (hors développement) : sa phrase
    // passe avant la reformulation générique de la porte.
    return {
      findings: [],
      execution: {
        ran: false,
        reason: readString(read.body, "error") ?? read.message,
        short: "non lisible",
        ...(read.reason === "endpoint-missing"
          ? { unlock: "vérifie la version de @nodefony/framework" }
          : {}),
      },
    };
  }

  const reports = isBag(read.data) ? read.data.reports : undefined;
  if (!Array.isArray(reports))
    return {
      findings: [],
      execution: {
        ran: false,
        reason:
          "le plan d'administration a répondu sans liste de contributions — " +
          "format inattendu, rien ne peut en être conclu",
        short: "format inattendu",
      },
    };
  if (reports.length === 0)
    return {
      findings: [],
      execution: {
        ran: false,
        reason:
          "aucun paquet installé ne livre de fichiers à l'application — " +
          "il n'y a pas de copie à comparer",
        short: "aucun contributeur",
        notApplicable: true,
      },
    };

  const findings: ILiveFinding[] = [];
  for (const report of reports) {
    const name = readString(report, "packageName") ?? "?";
    const error = readString(report, "error");
    if (error) {
      findings.push({
        kind: "delivered-contribution-failed",
        message: `${name} — la contribution a échoué : ${error}`,
        action: "nodefony scaffold:sync --dry-run",
        source: "kernel/scaffold",
      });
      continue;
    }
    // 🔴 Le plan est celui de `--update` : une copie intacte en retard y est
    // rangée sous `updated` (« serait rafraîchie »), JAMAIS sous `outdated`,
    // qui ne se remplit que sans `--update`. Lire `outdated` seul ne trouvait
    // donc rien sur une application réelle — vu en éprouvant la famille sur
    // une app liée, pendant que le décor de test, qui posait `outdated`,
    // restait vert. Les deux listes sont lues : le constat ne dépend plus du
    // mode dans lequel le producteur calcule son plan.
    const stale = new Set([
      ...stringsAt(report, "updated"),
      ...stringsAt(report, "outdated"),
    ]);
    if (stale.size > 0)
      findings.push({
        kind: "delivered-copy-outdated",
        message: `${name} — ${countedCopies(stale.size, "intacte")} en retard sur la version installée : ${namedPaths([...stale])}`,
        action: DELIVERED_UPDATE_ACTION,
        source: "kernel/scaffold",
      });
    // Un fichier que le paquet livre et que l'application n'a pas — le cas
    // d'un habillage ajouté par une version plus récente du paquet.
    const missing = stringsAt(report, "written");
    if (missing.length > 0)
      findings.push({
        kind: "delivered-copy-missing",
        message: `${name} — ${countedCopies(missing.length, "absente")} de l'application : ${namedPaths(missing)}`,
        action: DELIVERED_UPDATE_ACTION,
        source: "kernel/scaffold",
      });
  }
  return { findings, execution: { ran: true } };
}

/**
 * Interroge l'application démarrée, et rend ce qu'elle SAIT d'elle-même.
 *
 * Les deux familles sont indépendantes : l'absence d'un module en saute une
 * sans rien dire de l'autre. Aucune ne lève — un producteur en panne devient un
 * état d'exécution lisible, jamais une exception qui emporterait le rapport
 * statique, qui est justement celui dont on a besoin quand tout va mal.
 *
 * @param broker - le service `adminBroker` du conteneur, s'il existe
 * @param caller - l'identité annoncée (l'opérateur local possède le processus)
 * @returns les manquements constatés, et l'état d'exécution de chaque famille
 */
export async function collectLiveReport(
  broker: IAdminBrokerLike | undefined,
  caller: IAdminCaller,
  target: ITargetContext | null = null,
): Promise<ILiveResult> {
  // Les deux boots cibles (services, stores) partent ENSEMBLE : chacun coûte
  // un démarrage, les enchaîner doublerait l'attente pour rien.
  const [migrations, firewall, oauth, delivered, gating, stores] =
    await Promise.all([
      checkMigrations(broker, caller),
      checkFirewall(broker, caller),
      checkOAuth(broker, caller),
      checkDelivered(broker, caller),
      checkTargetEnv(broker, caller, target),
      checkStores(target),
    ]);
  return {
    findings: [
      ...migrations.findings,
      ...firewall.findings,
      ...oauth.findings,
      ...delivered.findings,
      ...gating.findings,
      ...stores.findings,
    ],
    ...(gating.gated.length > 0 ? { gatedModules: gating.gated } : {}),
    execution: {
      migrations: migrations.execution,
      firewall: firewall.execution,
      oauth: oauth.execution,
      delivered: delivered.execution,
      gating: gating.execution,
      stores: stores.execution,
    },
  };
}

/**
 * Où l'environnement visé rangera ses données durables.
 *
 * La règle vit dans `stores.ts` (rejeu de la décision du serveur) ; ici, on
 * traduit ses constats dans la forme de l'étage 2 — le geste en `action`,
 * pour qu'il se copie.
 */
async function checkStores(target: ITargetContext | null): Promise<{
  findings: ILiveFinding[];
  execution: IExecution;
}> {
  const result = await checkTargetStores({
    targetEnv: target?.targetEnv ?? null,
    readStores:
      target?.readStores ??
      (() =>
        Promise.resolve({
          ok: false,
          reason:
            "aucune lecture des stores de l'environnement visé n'a été fournie",
          short: "non lisible",
        })),
    // Sans lecture fournie, AUCUNE infra n'est supposée : une infra vide
    // ferait conclure « rien de déclaré » sur une application qui déclare tout.
    readInfra:
      target?.readInfra ??
      (() => {
        throw new Error("aucune lecture de l'infra visée n'a été fournie");
      }),
  });
  return {
    findings: result.findings.map((f) => ({
      kind: f.kind,
      message: f.message,
      action: f.action,
      source: "kernel/stores",
    })),
    execution: result.execution,
  };
}

/**
 * Ce que la comparaison d'environnements a besoin de savoir — hors du broker.
 *
 * Le manifeste et la config viennent du kernel qui vient de démarrer ; le boot
 * cible est INJECTÉ plutôt que lancé ici, pour que la famille s'éprouve sans
 * démarrer quoi que ce soit.
 */
export interface ITargetContext {
  targetEnv: string | null;
  manifest: unknown;
  config: IGatingInput["config"];
  readTarget: IGatingInput["readTarget"];
  /** Les stores de l'environnement visé (`readTargetStores`) — absent : non contrôlé. */
  readStores?: IStoresCheckInput["readStores"];
  /** L'infra de l'environnement visé (`resolveInfra` sur l'environnement du boot cible). */
  readInfra?: IStoresCheckInput["readInfra"];
}

/**
 * Ce que l'environnement visé fera disparaître.
 *
 * Le « ici » ne se devine pas non plus : il vient du même producteur que
 * `nodefony inspect services`, appelé sur l'application qui vient de démarrer.
 * Les deux vues sortent donc du MÊME endpoint, ce qui est la seule façon
 * qu'un diff ne mesure que l'environnement.
 */
async function checkTargetEnv(
  broker: IAdminBrokerLike | undefined,
  caller: IAdminCaller,
  target: ITargetContext | null,
): Promise<{
  findings: ILiveFinding[];
  gated: IModuleGated[];
  execution: IExecution;
}> {
  // Court-circuit : sans cible, interroger le plan d'administration coûterait
  // un appel pour une comparaison qui n'aura pas lieu.
  if (!target?.targetEnv)
    return { findings: [], gated: [], execution: NO_TARGET };

  const read = await callAdminEndpoint(
    broker,
    { namespace: "kernel", path: "services", label: "services enregistrés" },
    caller,
  );
  if (!read.ok)
    return {
      findings: [],
      gated: [],
      execution: { ran: false, reason: read.message, short: "non lisible" },
    };
  if (!Array.isArray(read.data))
    return {
      findings: [],
      gated: [],
      execution: {
        ran: false,
        reason:
          "le plan d'administration a répondu autre chose qu'une liste de " +
          "services — format inattendu, rien ne peut en être conclu",
        short: "format inattendu",
      },
    };

  const here: IProvidedService[] = read.data.map((row) => ({
    name: readString(row, "name") ?? "",
    module: readString(row, "module") ?? "",
  }));
  const result = await checkGating({
    targetEnv: target.targetEnv,
    manifest: target.manifest,
    config: target.config,
    here,
    readTarget: target.readTarget,
  });
  return {
    findings: result.findings.map((f) => ({
      kind: "service-lost" as const,
      message: f.message,
      // Pas de geste : ce constat INFORME (cf `lostServices`).
      source: "kernel/services",
    })),
    gated: result.gated,
    execution: result.execution,
  };
}

/**
 * L'état d'exécution des deux familles quand l'étage 2 n'a PAS eu lieu.
 *
 * Le cas nominal : `doctor` sans `--live` ne boote pas, donc il ne sait rien de
 * la base ni du firewall — et c'est une abstention à ÉNONCER, pas un silence.
 * Sans cela, un rapport « aucun manquement » se lirait comme un quitus sur des
 * domaines que personne n'a ouverts.
 *
 * @param reason - ce qui a empêché le boot, ou l'absence de demande
 * @param unlock - le geste qui rendrait l'étage 2 possible
 * @param onDemand - `true` si l'étage 2 n'a pas été DEMANDÉ (et non empêché) :
 *   il est alors rapporté sans peser sur le code de sortie, même en mode
 *   strict. Un boot demandé qui ÉCHOUE, lui, reste un empêchement.
 * @returns les deux familles marquées non exécutées, pour la même cause
 */
export function liveNotRun(
  reason: string,
  unlock?: string,
  onDemand = false,
): ILiveResult {
  const execution: IExecution = {
    ran: false,
    reason,
    short: onDemand ? "non demandé" : "indisponible",
    ...(unlock ? { unlock } : {}),
    ...(onDemand ? { onDemand: true } : {}),
  };
  // Dérivée de LIVE_FAMILIES : une famille ajoutée est couverte d'office, là
  // où une énumération à la main l'aurait laissée SANS état — c'est-à-dire
  // affichée en vert sans que rien ne l'ait regardée.
  const families = {} as Record<LiveFamily, IExecution>;
  for (const family of LIVE_FAMILIES) families[family] = execution;
  return { findings: [], execution: families };
}
