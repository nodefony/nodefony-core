import fs from "node:fs";
import path from "node:path";
import {
  Service,
  BootConfigurationError,
  projectEntityDialectMismatches,
  mayOpenConnections,
  runWorksOnSchema,
  redactUrlCredentials,
} from "nodefony";
import type { Container, Kernel, Module } from "nodefony";
import {
  queryFlowMonitor,
  resolveOrmFlowEnabled,
  describeConnectFailure,
  diagnoseConnectionFailure,
  parseConnectionTarget,
  reportOrphanEntities,
} from "@nodefony/orm-core";
import { DrizzleOrm, EntityNotPortedError } from "../src/orm-core/index";
import { defaultConnectorFilename } from "../src/connectorTarget";
import { DrizzleMigrator } from "../src/migrator/DrizzleMigrator";
import { defaultMigrationSources } from "../src/migrator/paths";
import {
  FRAMEWORK_CONNECTOR,
  ownsSharedMigrations,
} from "../src/frameworkConnector";
import {
  appMigrationsDir,
  connectorVersionsMigrations,
  readMigrationEnv,
  resetAllowed,
  adviseMigrations,
  resolveCheckMode,
  resolveDdlMode,
  MEMORY_DATABASE,
} from "../src/migrator/resolve";
import { buildReport, meaningOf, isAheadOnly } from "../src/migrator/explain";
import { describeDivergence } from "../src/migrator/divergence";
import {
  dataLoss,
  renderDestructive,
  scanDestructive,
  summarizeDestructive,
} from "../src/migrator/destructive";
import { columnsBeforeFiles } from "../src/migrator/review";
import type { DdlMode } from "../config/config";
import { isDialectFallback } from "../config/defineModuleConfig";
import { sqliteFallbackNotice } from "../src/sqliteFallbackNotice";
import type {
  IDrizzleConfig,
  IDrizzleConfigInput,
  IDrizzleConnectorConfig,
} from "../interfaces/IDrizzleConfig";

const serviceName = "drizzle";

/** Connecteur tel que le service le TROUVE : `dialect` absent vaut `sqlite`, comme le défaut Zod. */
type DrizzleConnectorView = Omit<IDrizzleConnectorConfig, "dialect"> & {
  dialect?: IDrizzleConnectorConfig["dialect"];
};

/** Config du module telle que le service la TROUVE : peut-être partielle (cf `#config`). */
type DrizzleConfigView = Partial<
  Omit<IDrizzleConfig, "migrations" | "connectors">
> & {
  connectors?: Record<string, DrizzleConnectorView>;
  migrations?: Partial<IDrizzleConfig["migrations"]>;
};

/**
 * Période de re-vérification du schéma quand la mise en service est retenue.
 *
 * C'est ce minuteur, et lui seul, qui donne au processus sa propriété la plus
 * précieuse : **il redevient disponible TOUT SEUL** dès que les migrations sont
 * appliquées par ailleurs — aucun redéploiement, aucune intervention. Sans lui,
 * un exemplaire retenu le resterait jusqu'à ce qu'on pense à le relancer.
 *
 * Quinze secondes : assez court pour qu'un déploiement ne perde pas de temps,
 * assez long pour être invisible (une requête sur une table minuscule). Le
 * minuteur n'existe QUE lorsque le schéma n'est pas dérivé du code — en
 * développement, il n'est jamais créé.
 */
const READINESS_POLL_MS = 15_000;

/**
 * Ce que chaque mode veut dire, en clair, dans le journal de démarrage.
 *
 * Une ligne de journal qui dit `ddl: none` n'apprend rien à qui n'a pas lu la
 * documentation — et personne ne la lit AVANT l'incident. La phrase, elle,
 * suffit.
 */
const DDL_EXPLAINED: Record<DdlMode, string> = {
  auto: "(dérivé du code au démarrage ; les colonnes manquantes qui acceptent le vide sont ajoutées)",
  migrate:
    "(migrations appliquées au démarrage, sous verrou — un seul exemplaire assumé)",
  none: "(personne ne touche au schéma ici — un travail externe lance « nodefony orm:migrate »)",
};

/** Nom du contributeur de disponibilité, tel qu'il apparaît au diagnostic. */
function readinessName(connector: string): string {
  return `drizzle:schema:${connector}`;
}

/** URL de connexion sans credentials — un log de boot ne porte jamais de secret. */
function redactUrl(url?: string): string {
  if (!url) {
    return "no url";
  }
  // Une URL illisible ne se masque pas par sa forme : elle ne s'affiche pas.
  if (!URL.canParse(url)) {
    return "invalid url";
  }
  return redactUrlCredentials(url);
}

/**
 * Service bootable du module `@nodefony/drizzle`.
 *
 * Au boot du kernel (`onBoot`), instancie un {@link DrizzleOrm} (adapter
 * orm-core) **par connecteur** déclaré dans la config et le connecte ; chaque
 * ORM s'auto-enregistre dans le `ormRegistry` (accessible ensuite via DI ou
 * `OrmRegistry.get(name)`). Ferme proprement les connexions à `onTerminate`.
 *
 * C'est le point d'entrée « ORM par défaut » de l'app : il rend Drizzle utilisable
 * sans logique métier — les entités (`@entity`) ciblant un connecteur sont
 * compilées à la connexion (aucune au départ = base connectée mais vide).
 */
class DrizzleService extends Service {
  module: Module;
  /** ORM connectés, indexés par nom de connecteur. */
  readonly #orms = new Map<string, DrizzleOrm>();

  /**
   * Minuteurs de re-vérification du schéma, par connecteur.
   *
   * `null` tant que personne n'en a besoin — c'est le cas de TOUT le
   * développement, où le schéma est dérivé du code : aucun objet alloué, aucun
   * minuteur armé, aucune requête périodique. Ils ne naissent que pour les
   * connecteurs dont le schéma appartient aux migrations.
   */
  #watchers: Map<string, NodeJS.Timeout> | null = null;

  /**
   * Dernier état SAIN annoncé au journal, par connecteur (`current` à jour,
   * `ahead` en avance). La surveillance repasse toutes les 15 s : répéter un
   * état inchangé noyait le journal d'une ligne par passage. Un état sain
   * s'annonce donc à son arrivée — au démarrage, ou au retour après une panne —,
   * une anomalie à chaque passage (c'est une alarme). `null` tant que rien n'a
   * été annoncé, comme `#watchers`.
   */
  #announcedHealthy: Map<string, "current" | "ahead"> | null = null;

  constructor(module: Module) {
    super(
      serviceName,
      module.container as Container,
      module.notificationsCenter,
      module.options,
    );
    this.module = module;

    // Connexion au boot (après chargement des modules/entités), fermeture au
    // shutdown. `module.hookKernel` et non `kernel.once` : le hook hérite ainsi
    // du nom et de la criticité du module. Posé à la main, il n'aurait aucun tag
    // — donc « critique » par défaut, et un journal qui ne nomme personne.
    this.module.hookKernel("onBoot", async () => {
      // Sonde de flux ORM : OFF en prod (coût nul hot path), ON sinon. Override
      // NF_ORM_FLOW. Calcul factorisé en orm-core (C5).
      queryFlowMonitor.setEnabled(resolveOrmFlowEnabled(this.kernel));
      // 🔴 C'est le HOOK qui décide, pas `connectAll`. Appelée explicitement,
      // cette méthode est un ORDRE de connexion — la garder ferait échouer un
      // appelant qui a justement demandé la connexion. Le profil d'exécution ne
      // gouverne QUE ce que le boot fait de lui-même.
      // Pas de `log` avant de relancer : c'est le cycle de vie du kernel qui
      // journalise l'échec, UNE fois, avec le module et la sanction. Le faire
      // aussi ici imprimait la même erreur trois fois (dont deux stacks).
      // Sans connecteur, rien à refuser : la question n'est pas posée.
      const declared = Object.keys(this.#config()?.connectors ?? {}).length > 0;
      await this.connectAll(
        declared && mayOpenConnections(this.kernel, "@nodefony/drizzle"),
      );
    });
    // Tous les ORM sont ouverts à `onReady` : une entité dont le connecteur
    // n'existe pas ne sera servie par rien — le DIRE (règle d'orm-core).
    this.module.hookKernel("onReady", () => {
      reportOrphanEntities(
        (message, severity) => this.log(message, severity),
        this.kernel ?? this,
        Object.keys(this.#config()?.connectors ?? {}),
      );
    });
    this.kernel?.once("onTerminate", async () => {
      // Les minuteurs d'abord : un tour qui partirait pendant la fermeture
      // parlerait au nom d'une connexion en train de disparaître.
      this.#stopWatchers();
      await this.disconnectAll().catch(() => {
        /* shutdown — silencieux */
      });
    });
  }

  /**
   * Config du module telle que le service la TROUVE.
   *
   * Validée par Zod au boot du kernel ; mais le service se construit aussi hors
   * kernel (bancs, usage direct) avec une config partielle, voire absente — et
   * « config absente → rien à connecter » est un contrat couvert par
   * `DrizzleService.test.ts`. Le type le dit, donc chaque lecture garde.
   */
  #config(): DrizzleConfigView | undefined {
    return this.module.config;
  }

  /**
   * Config VALIDÉE, pour les lecteurs de migrations du plan d'administration :
   * seul un kernel les appelle, et un kernel a validé la config au boot.
   */
  #validatedConfig(): IDrizzleConfig {
    return this.module.config as IDrizzleConfig;
  }

  /**
   * Connecte tous les connecteurs déclarés en config (validée Zod).
   *
   * @param connect - `false` pour ENREGISTRER les ORM sans ouvrir de connexion.
   *   Réservé au boot d'un run qui n'a pas déclaré `externalServices` : l'ORM
   *   doit exister (c'est lui qui publie le plan d'administration) sans qu'un
   *   socket ne s'ouvre. Le défaut `true` fait de l'appel direct un ordre.
   */
  async connectAll(connect = true): Promise<void> {
    const connectors = this.#config()?.connectors ?? {};
    for (const [name, cfg] of Object.entries(connectors)) {
      await this.#connectOne(name, cfg, connect);
    }
  }

  /**
   * Chemin SQLite par défaut d'un connecteur, résolu AU BOOT (kernel présent —
   * jamais au top-level d'un import) : `<app>/var/databases/nodefony-<x>.db`.
   *
   * Sous `kernel.varDir` (= `<app>/var`) = la base COMMUNE des données runtime
   * persistées (stores fichier + bases SQLite, lot 1 « varDir ») → un seul
   * répertoire à sauvegarder/gitignorer, et « où sont mes données » a une réponse
   * unique. Fallback `<root>/var` si le kernel n'a pas encore matérialisé `varDir`.
   */
  #defaultFilename(name: string): string {
    // Règle PARTAGÉE avec les commandes de migration (`connectorTarget.ts`) :
    // deux implémentations du même chemin se mettraient à désigner deux bases
    // différentes sans que rien ne le signale — et une commande qui migre une
    // autre base que celle de l'application rend « appliqué » pour rien.
    return defaultConnectorFilename(this.kernel as Kernel | null, name);
  }

  /**
   * Refuse un repli sur sqlite que les entités de l'application ne parlent pas.
   *
   * Une table Drizzle est écrite pour UN dialecte : une application générée
   * pour postgres ne fonctionne pas en sqlite, quel que soit le pilote
   * installé. Sans ce refus, le repli échouait plus loin sur un pilote absent
   * (`better-sqlite3`), qui désigne une dépendance alors que la cause est une
   * variable d'environnement manquante.
   *
   * La règle est celle de `doctor` (`projectEntityDialectMismatches`),
   * APPELÉE : même périmètre, mêmes exceptions déclarées.
   *
   * @param name - le connecteur qui s'apprête à se replier.
   * @throws BootConfigurationError si une entité n'est écrite que pour un
   *   autre moteur.
   */
  #refuseForeignFallback(name: string): void {
    const root = (this.kernel as Kernel | null)?.path;
    if (!root) return;
    const { mismatches } = projectEntityDialectMismatches(root, "sqlite");
    if (mismatches.length === 0) return;
    const wrote = [...new Set(mismatches.flatMap((m) => m.wrote))].join(", ");
    const files = mismatches.map((m) => m.file).join(", ");
    throw new BootConfigurationError(
      `Drizzle : le connecteur "${name}" se replierait sur sqlite — aucune base ` +
        `n'est déclarée (NF_DATABASE_URL absente, aucun \`dialect\` écrit) — ` +
        `alors que l'application est écrite pour ${wrote} (${files}). Une table ` +
        `Drizzle ne change pas de dialecte : poser NF_DATABASE_URL vers la base ` +
        `${wrote} (fichier .env), ou réécrire ces entités pour sqlite.`,
    );
  }

  /** Connecte un connecteur (crée le dossier de la base SQLite si nécessaire). */
  async #connectOne(
    name: string,
    cfg: DrizzleConnectorView,
    connect = true,
  ): Promise<void> {
    const dialect = cfg.dialect ?? "sqlite";
    // Un repli ne se constate qu'au moment d'OUVRIR : un run sans connexion
    // n'ouvre aucune base, il n'y a rien à refuser ni à annoncer.
    const fallback =
      connect &&
      isDialectFallback(
        name,
        this.#config()?.connectors ?? {},
        (this.module.appOptions ?? {}) as IDrizzleConfigInput,
        process.env,
      );
    if (fallback) this.#refuseForeignFallback(name);
    // 🔴 Dès que l'application VERSIONNE des migrations, elles font foi — même
    // en développement. Sans cette bascule, deux fabricants du même schéma
    // cohabitent : le DDL dérivé crée la table, puis la première migration
    // écrite par-dessus émet un `DROP INDEX` d'un index que le DDL n'a jamais
    // nommé, échoue, et laisse un marqueur que la réparation ne peut pas lever.
    const ddl = resolveDdlMode(
      cfg.ddl,
      readMigrationEnv(this.kernel as Kernel | null),
      connectorVersionsMigrations(
        name,
        appMigrationsDir(
          this.kernel as Kernel | null,
          this.#config()?.migrations?.dir ?? "migrations",
        ),
      ),
      cfg.filename === MEMORY_DATABASE,
    );
    // 🔴 Une commande qui TRAVAILLE le schéma (`orm:*`) se connecte sans le
    // toucher : un démarrage qui le dériverait peuplerait la base que la
    // commande doit décrire — `orm:generate` trouvait alors les tables qu'il
    // devait créer, et refusait d'écrire la première migration. La politique
    // du mode (appliquer, surveiller) revient, elle aussi, à la commande.
    const schemaWork = runWorksOnSchema(this.kernel);
    let filename: string | undefined;
    if (dialect === "sqlite") {
      // `filename` optionnel (schéma pur) → résolu ici via le kernel si omis.
      filename = cfg.filename ?? this.#defaultFilename(name);
      // 🔴 Un repli qui ne se dit pas est indiscernable d'une configuration
      // qui a pris : l'exploitant croirait parler à la base qu'il a en tête.
      if (fallback) {
        this.log(
          `Drizzle « ${name} » : aucune base déclarée (NF_DATABASE_URL absente, ` +
            `aucun \`dialect\` écrit) — repli sur sqlite, fichier ${filename}`,
          "INFO",
        );
        const root = this.kernel?.path;
        this.kernel?.reportBootNotice(
          sqliteFallbackNotice(
            name,
            root && filename !== MEMORY_DATABASE
              ? path.relative(root, filename)
              : filename,
          ),
        );
      }
      if (filename !== MEMORY_DATABASE) {
        fs.mkdirSync(path.dirname(filename), { recursive: true });
      }
    }
    // 🔴 Le schéma n'est dérivé du code QUE en mode `auto`. Ailleurs il
    // appartient aux migrations, et une création dérivée qui passerait
    // par-dessus fabriquerait exactement la divergence que les migrations
    // existent pour empêcher : une table sans trace dans l'historique, dont
    // plus personne ne sait d'où elle vient.
    const orm = new DrizzleOrm(name, {
      // Le journal de l'ORM doit être CELUI du kernel : sans ce container, la
      // perte et la reprise de connexion s'écrivaient nulle part.
      container: this.container ?? undefined,
      dialect,
      filename,
      url: cfg.url,
      deriveSchema: ddl === "auto" && !schemaWork,
      // L'état des migrations se lit dans la CONFIGURATION (fichiers, mode de
      // schéma, coordonnées) : l'ORM, lui, ne connaît que sa connexion. Le
      // lecteur est donc posé ici, par le seul objet qui détienne les deux.
      //
      // Il rend la MÊME charge utile que `orm:migrate:status --json` — un
      // producteur, deux portes. L'écran de la console d'administration et la
      // ligne de commande ne peuvent donc pas se contredire.
      migrationStatus: async () => {
        const { migrationStatusFor } = await import("../src/migrator/status");
        const result = await migrationStatusFor(
          name,
          this.#validatedConfig(),
          this.kernel as Kernel | null,
        );
        return result.ok ? result.report : result.failure;
      },
      migrationPlan: async () => {
        const { migrationPlanFor } = await import("../src/migrator/status");
        const result = await migrationPlanFor(
          name,
          this.#validatedConfig(),
          this.kernel as Kernel | null,
        );
        return result.ok ? result.plan : result.failure;
      },
      // 🔴 Le refus hors développement vit dans `applyMigrationsFor`, pas ici
      // et surtout pas dans l'écran : une garde posée dans une interface ne
      // protège que celui qui la regarde.
      applyMigrations: async () => {
        const { applyMigrationsFor } = await import("../src/migrator/status");
        const result = await applyMigrationsFor(
          name,
          this.#validatedConfig(),
          this.kernel as Kernel | null,
        );
        return result.ok ? result.run : result.failure;
      },
    });
    const target = dialect === "sqlite" ? filename : redactUrl(cfg.url);
    // 🔴 `externalServices` gouverne la CONNEXION, jamais l'EXISTENCE de l'ORM.
    //
    // Le distinguo n'est pas cosmétique : c'est l'ORM qui publie le plan
    // d'administration (`migrationStatus`, `migrationPlan`, `applyMigrations`).
    // Sauter sa création faisait donc disparaître le producteur, et
    // `nodefony doctor --live` répondait « état des migrations introuvable
    // (404) » là où il lisait « schéma et historique alignés ». Aucun test ne
    // l'a vu : le plan d'administration n'a de consommateur qu'au boot complet.
    //
    // Un ORM enregistré mais non connecté dit la vérité sur lui-même
    // (`isConnected()` est faux, et les stores le gardent déjà) ; un ORM absent
    // fait mentir tout ce qui l'interroge.
    if (!connect) {
      this.#orms.set(name, orm);
      this.log(
        `Drizzle « ${name} » enregistré SANS connexion (${dialect}: ${target}) — ` +
          `ce run n'a pas déclaré \`externalServices\`. Une commande qui lit ou ` +
          `écrit des données le déclare via son \`runProfile\` ` +
          `(CONSOLE_DATA_RUN_PROFILE).`,
        "DEBUG",
      );
      return;
    }
    try {
      await orm.connect();
    } catch (e) {
      // Échec de connexion d'un connecteur CONFIGURÉ = erreur de CONFIGURATION
      // → boot fatal, dev ET prod (jamais un serveur « vivant » aux briques
      // durables mortes — session/users/tokens dépendent de cet ORM ; vécu :
      // login impossible avec la cause noyée dans un WARNING fail-soft).
      const cause = e instanceof Error ? e.message : String(e);
      // Une entité non portée n'est pas une connexion manquée : la cause passe
      // EN TÊTE, sans un mot sur l'adresse ni l'état d'une base qui répond.
      if (e instanceof EntityNotPortedError) {
        throw new BootConfigurationError(
          `Drizzle : le connecteur "${name}" (${dialect}: ${target}) refuse ` +
            `l'entité « ${e.entity} », écrite pour un autre moteur — régénère-la ` +
            `portable (« nodefony create entity ${e.entity} … --force », sans ` +
            `--dialect), ou garde ce connecteur sur son moteur d'origine. ` +
            `Cause : ${cause}`,
          { cause: e },
        );
      }
      // 🔴 DIRE CE QU'ON A CONSTATÉ, PAS CE QU'ON EN DÉDUIT.
      //
      // L'ancien message énumérait trois causes — infra déclarée, base démarrée,
      // entités portées — et aucune n'était la bonne quand un AUTRE serveur
      // occupait le port : l'application se connectait au conteneur d'un autre
      // projet, recevait « password authentication failed », et le message,
      // EXACT, envoyait vérifier des identifiants qui étaient justes.
      const diagnosis = diagnoseConnectionFailure(
        e,
        dialect === "sqlite"
          ? { host: null, port: null }
          : parseConnectionTarget(cfg.url),
      );
      // `orm.connect()` fait AUSSI la mise en place du schéma : un refus
      // d'instruction (FK, type) y tombe, et ce n'est pas une connexion manquée.
      throw new BootConfigurationError(
        describeConnectFailure(
          `Drizzle : le connecteur "${name}" (${dialect}: ${target})`,
          diagnosis,
          cause,
          ` Si l'adresse est la bonne, vérifier l'infrastructure déclarée ` +
            `(NF_DATABASE_URL / connectors) et que les entités sont portées sur ` +
            `ce dialecte, ou retirer le connecteur.`,
        ),
        { cause: e },
      );
    }
    this.#orms.set(name, orm);
    // 🔴 LE JOURNAL DIT LE MODE, ET CE QUE LE MODE IMPLIQUE.
    //
    // « connected » ne suffit pas : la question que se pose l'exploitant à
    // 3 heures du matin n'est pas « suis-je connecté » mais « qui fabrique mon
    // schéma, et est-il à jour ». Une ligne qui tait le mode laisse croire au
    // comportement de développement partout.
    if (schemaWork) {
      this.log(
        `Drizzle « ${name} » connecté (${dialect}: ${target}) — schéma : ` +
          `laissé à la commande en cours (mode configuré : ${ddl})`,
        "INFO",
      );
      return;
    }
    this.log(
      `Drizzle « ${name} » connecté (${dialect}: ${target}) — schéma : ` +
        `${ddl} ${DDL_EXPLAINED[ddl]}`,
      "INFO",
    );
    await this.#applySchemaPolicy(name, ddl, cfg, dialect, filename);
  }

  /**
   * Fait ce que le mode de schéma demande, et l'ÉNONCE.
   *
   * - `auto` : le schéma vient d'être dérivé du code, il n'y a rien de plus à
   *   faire et rien à surveiller ;
   * - `migrate` : les migrations sont appliquées ici, sous verrou ;
   * - `none` : personne ne touche au schéma, on se contente de constater.
   *
   * Dans les deux derniers cas, l'état est publié à la sonde de disponibilité
   * puis re-vérifié périodiquement.
   *
   * **Aucune de ces situations ne tue le processus.** Un schéma en retard est un
   * état EXTÉRIEUR au processus : le redémarrer ne répare rien, et un
   * redéploiement forcé coûterait plus cher que d'attendre. Le processus reste
   * donc vivant, refuse le trafic, dit pourquoi — et repart tout seul.
   */
  async #applySchemaPolicy(
    name: string,
    ddl: DdlMode,
    cfg: DrizzleConnectorView,
    dialect: string,
    filename: string | undefined,
  ): Promise<void> {
    const kernel = this.kernel as Kernel | null;
    const config = this.#config();
    const env = readMigrationEnv(kernel);
    const check = resolveCheckMode(config?.migrations?.check, env);
    // 🔴 `auto` ne se tait plus. Le schéma y est dérivé du code, donc rien
    // n'est en panne — mais une migration ENREGISTRÉE que personne n'a
    // appliquée reste invisible, et c'est ce silence qui a coûté une base :
    // l'application marche, puis une requête tombe sur une colonne inconnue,
    // et le développeur (ou l'agent) en déduit une base incohérente qu'il
    // supprime. On ÉNONCE donc l'écart, sans jamais retenir le trafic — en
    // `auto` la base suit le code, il n'y a rien à opposer au trafic.
    //
    // Borné au DÉVELOPPEMENT : c'est là que le bilan de démarrage le rend
    // lisible, et une suite de tests ne paie ainsi aucune lecture d'historique.
    const adviseOnly = ddl === "auto";
    const appDir = appMigrationsDir(
      kernel,
      config?.migrations?.dir ?? "migrations",
    );
    // Le connecteur du framework reçoit toujours les migrations du framework ;
    // un SECONDAIRE n'a que les siennes (`migrations/<connecteur>/`). Sans
    // aucune, en `auto`, il n'a rien à annoncer — lire son historique ne
    // servirait qu'à dire « rien ».
    const hasMigrations =
      ownsSharedMigrations(name) || connectorVersionsMigrations(name, appDir);
    if (
      adviseOnly &&
      (!hasMigrations || !adviseMigrations(check, env, filename))
    ) {
      return;
    }
    if (!hasMigrations) {
      // `migrate` écrit sur un secondaire qui n'a rien versionné : un choix
      // explicite qui ne fera rien. Le taire laisserait croire son schéma géré.
      this.log(
        `Drizzle « ${name} » : \`ddl: "migrate"\` sans migration à appliquer — ` +
          `« ${name} » n'est pas le connecteur du framework (« ${FRAMEWORK_CONNECTOR} ») ` +
          `et aucune migration n'est versionnée sous son dossier. Son schéma n'est ni ` +
          `dérivé ni migré par le framework : \`nodefony orm:generate --connector ${name}\` ` +
          `écrit sa première migration.`,
        "WARNING",
      );
    }
    const target = { dialect, filename, url: cfg.url } as {
      dialect: "sqlite" | "postgres" | "mysql";
      filename?: string;
      url?: string;
    };
    const sources = await defaultMigrationSources(appDir, {
      // Une config construite à la main (tests, module factice) peut omettre la
      // clé, et son absence doit valoir `true` comme le défaut Zod.
      framework: config?.frameworkEntities !== false,
      connector: name,
    });
    const migrator = new DrizzleMigrator({
      connector: name,
      ...target,
      sources,
      lockTimeoutMs: config?.migrations?.lockTimeoutMs,
    });

    if (adviseOnly) {
      // `"warn"` en dur, et non le `check` du projet : en `auto`, un réglage
      // `fail` sortirait du service un processus dont la base suit pourtant le
      // code. La surveillance périodique n'est pas armée non plus — il n'y a
      // pas de rétention à lever, et le prochain démarrage recalculera.
      await this.#publishReadiness(name, migrator, ddl, "warn");
      return;
    }

    if (ddl === "migrate") {
      try {
        // 🔴 GARDE DESTRUCTIF — plus strict ici que sur la ligne de commande, et
        // sans drapeau pour le lever.
        //
        // Un exemplaire qui redémarre ne doit JAMAIS supprimer une colonne tout
        // seul : personne ne regarde à ce moment-là, et un redémarrage peut
        // survenir pour n'importe quelle raison (mise à l'échelle, éviction,
        // panne d'un nœud). Assumer une suppression est une décision humaine,
        // elle se prend en tapant la commande — jamais en relançant un
        // processus.
        const prevu = await migrator.status();
        const losses = dataLoss(
          scanDestructive(
            prevu.pending,
            await columnsBeforeFiles(prevu.pending),
          ),
        );
        if (losses.length > 0) {
          this.log(
            `${summarizeDestructive(losses, name)}\n` +
              `  Le démarrage N'APPLIQUE PAS ces migrations : un exemplaire qui ` +
              `redémarre ne supprime jamais de données de lui-même.\n` +
              renderDestructive(losses, true) +
              `  À faire, une fois la décision prise : ` +
              `nodefony orm:migrate --connector ${name} --allow-destructive`,
            "CRITIC",
          );
          await this.#publishReadiness(name, migrator, ddl, check);
          this.#watch(name, migrator, ddl, check);
          return;
        }
        const run = await migrator.migrate();
        if (run.applied.length > 0) {
          this.log(
            `Drizzle « ${name} » : ${run.applied.length} migration(s) ` +
              `appliquée(s) au démarrage — ` +
              run.applied.map((a) => `${a.source}/${a.tag}`).join(", "),
            "INFO",
          );
        }
      } catch (e) {
        // On N'ARRÊTE PAS le démarrage : le processus doit pouvoir devenir
        // disponible tout seul si quelqu'un applique les migrations depuis
        // l'extérieur. Mais il ne sert pas de trafic en attendant, et il dit
        // pourquoi, avec le geste.
        this.log(
          `Drizzle « ${name} » : les migrations n'ont pas pu être appliquées au ` +
            `démarrage — ${(e as Error).message}\n` +
            `  Le processus reste vivant mais NE reçoit PAS de trafic. Il ` +
            `redeviendra disponible seul dès que le schéma sera à jour.\n` +
            `  Diagnostic : nodefony orm:migrate:status --connector ${name} --json`,
          "CRITIC",
        );
      }
    }

    await this.#publishReadiness(name, migrator, ddl, check);
    this.#watch(name, migrator, ddl, check);
  }

  /**
   * Calcule l'état du schéma et le publie à la sonde de disponibilité.
   *
   * Le verdict est **déjà calculé** quand la sonde le lit : `/readyz` ne fait
   * qu'une comparaison d'entier, sans `await` ni allocation. C'est ce qui la
   * rend insensible à une base qui tombe — une sonde qui interrogerait la base
   * tomberait avec elle, et l'orchestrateur conclurait que le processus est mort
   * alors que c'est la base qui l'est.
   *
   * ⚠️ Elle ne touche JAMAIS `/livez`. Un schéma en retard n'est pas un
   * processus malade : le tuer et le relancer ne changerait rien, et ferait
   * boucler l'orchestrateur sur des redémarrages inutiles.
   */
  async #publishReadiness(
    name: string,
    migrator: DrizzleMigrator,
    ddl: DdlMode,
    check: "fail" | "warn" | "off",
  ): Promise<void> {
    if (check === "off") {
      return;
    }
    const kernel = this.kernel as Kernel | null;
    if (!kernel) {
      return;
    }
    try {
      const plan = await migrator.status();
      // La troisième source ne se paie que lorsque les deux premières n'ont
      // plus rien à dire (cf `describeDivergence`) : c'est exactement le moment
      // où elle apprend quelque chose que personne d'autre ne voit. Elle rend
      // ce qui diverge, NOMMÉ — la phrase publiée à la sonde dit donc quelle
      // table manque, et non plus seulement qu'il en manque une.
      const mode = this.#config()?.migrations?.divergence ?? "report";
      const report = buildReport(plan, {
        ddl,
        // `off` : rien n'est calculé. Cf le même choix dans `migrateShared`.
        divergence: mode === "off" ? null : await describeDivergence(plan),
        divergenceMode: mode,
        canReset: resetAllowed(readMigrationEnv(kernel)),
        // Le geste publié à la sonde (`nextActions[0]`) ne propose de
        // restaurer un fichier que si git le CONSTATE — dans un conteneur sans
        // dépôt, rien n'est constaté, et le geste qui s'applique passe devant.
        restorable: await migrator.restorableDrifts(plan),
      });
      // Une base EN AVANCE sur ce code n'est pas une anomalie : c'est l'état
      // normal d'une mise à jour progressive et d'un retour arrière. Le verdict
      // reste `drift` — le fait est juste — mais la sonde ne doit pas en
      // déduire une rétention : elle sortirait du service tous les anciens
      // exemplaires dès la fin du travail de migration, avant que le premier
      // nouveau soit prêt. La règle est écrite UNE fois, à côté du verdict
      // qu'elle nuance (`isAheadOnly`).
      const enAvance = isAheadOnly(plan);
      const ok = report.exitCode === 0 || enAvance;
      // L'état est PUBLIÉ dans les deux conduites ; seule `fail` le rend
      // opposable au trafic. En `warn`, se taire faisait perdre bien plus que
      // la rétention : le noyau garde vivant un exemplaire dont un contributeur
      // signale un état externe, et sans inscription il n'y en avait plus —
      // un module qui tombait sur une table absente redevenait fatal, et la
      // commande qui répare inatteignable. Publier sans bloquer sépare les deux.
      // Le GESTE part avec la cause : c'est `nextActions[0]`, celui-là même que
      // la commande propose — jamais une chaîne réécrite ici, qui promettrait
      // un geste que l'autre porte n'accepte pas (cf `resetAllowed`).
      kernel.setReadiness(
        readinessName(name),
        ok,
        report.summary,
        check === "fail",
        report.nextActions[0]?.command,
      );
      // Un état sain déjà annoncé ne se redit pas ; une anomalie, si.
      const healthy = !ok ? null : enAvance ? "ahead" : "current";
      if (healthy === null) {
        this.#announcedHealthy?.delete(name);
      } else if (this.#announcedHealthy?.get(name) === healthy) {
        return;
      } else {
        (this.#announcedHealthy ??= new Map()).set(name, healthy);
      }
      if (enAvance) {
        // Ni CRITIC ni geste à taper : il n'y a rien à réparer, et l'action que
        // le rapport propose pour un fichier absent (`git checkout`) n'a aucun
        // sens dans un exemplaire déployé — elle enverrait chercher un dépôt
        // git dans un conteneur.
        this.log(
          `Drizzle « ${name} » : la base porte ${plan.missing.length} migration(s) ` +
            `que ce code ne connaît pas — elle est EN AVANCE. C'est attendu ` +
            `pendant un déploiement progressif ou après un retour arrière ; ` +
            `rien à appliquer, le processus peut servir.`,
          "INFO",
        );
      } else if (!ok) {
        this.log(
          `Drizzle « ${name} » : ${report.summary}\n` +
            `  ${meaningOf(report.verdict)}\n` +
            (check === "fail"
              ? `  → le trafic est RETENU (/readyz répond 503) jusqu'à ce que ce soit réglé ; ` +
                `/livez reste vert, ce processus n'est pas malade.\n`
              : `  → le trafic passe quand même (migrations.check: "warn").\n`) +
            report.nextActions
              .map((a) => `  À faire : ${a.command}`)
              .join("\n"),
          check === "fail" ? "CRITIC" : "WARNING",
        );
      } else if (check === "fail") {
        this.log(
          `Drizzle « ${name} » : schéma à jour — le processus peut servir.`,
          "INFO",
        );
      }
    } catch (e) {
      // La base ne répond pas : ce n'est PAS « schéma en retard », et il ne faut
      // pas le prétendre. On retient quand même la mise en service — un
      // processus qui ne sait pas dans quel état est son schéma ne doit pas
      // servir — mais on dit la vraie cause.
      const cause = (e as Error).message;
      // Le retour à la normale devra s'annoncer.
      this.#announcedHealthy?.delete(name);
      if (check === "fail") {
        kernel.setReadiness(
          readinessName(name),
          false,
          `état du schéma inconnu : ${cause}`,
        );
      }
      this.log(
        `Drizzle « ${name} » : impossible de lire l'état du schéma — ${cause}\n` +
          `  Ce n'est pas un schéma en retard : la base n'a pas répondu. ` +
          `Nouvelle tentative dans ${Math.round(READINESS_POLL_MS / 1000)} s.\n` +
          `  Diagnostic : nodefony orm:migrate:status --connector ${name} --json`,
        "CRITIC",
      );
    }
  }

  /**
   * Arme la re-vérification périodique — le mécanisme qui rend le processus
   * capable de redevenir disponible sans qu'on y touche.
   */
  #watch(
    name: string,
    migrator: DrizzleMigrator,
    ddl: DdlMode,
    check: "fail" | "warn" | "off",
  ): void {
    if (check === "off") {
      return;
    }
    this.#watchers ??= new Map();
    const timer = setInterval(() => {
      void this.#publishReadiness(name, migrator, ddl, check).catch(
        () => undefined,
      );
    }, READINESS_POLL_MS);
    // `unref` : ce minuteur ne doit JAMAIS retenir le processus en vie. Un
    // travail one-shot qui ne se termine pas à cause d'une surveillance est un
    // travail qui bloque un déploiement.
    timer.unref();
    this.#watchers.set(name, timer);
  }

  /** Éteint toutes les surveillances et libère le registre. */
  #stopWatchers(): void {
    if (this.#watchers === null) {
      return;
    }
    const kernel = this.kernel as Kernel | null;
    for (const [name, timer] of this.#watchers) {
      clearInterval(timer);
      // La voix de ce contributeur ne compte plus : un module qui s'arrête ne
      // doit pas retenir la mise en service pour l'éternité.
      kernel?.clearReadiness(readinessName(name));
    }
    this.#watchers.clear();
    this.#watchers = null;
    this.#announcedHealthy = null;
  }

  /** Ferme toutes les connexions. */
  async disconnectAll(): Promise<void> {
    for (const orm of this.#orms.values()) {
      await orm.disconnect();
    }
    this.#orms.clear();
  }

  /** Retourne l'ORM Drizzle d'un connecteur (défaut : `"default"`). */
  getOrm(name = "default"): DrizzleOrm | undefined {
    return this.#orms.get(name);
  }
}

export default DrizzleService;
