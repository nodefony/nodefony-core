import mongoose from "mongoose";
import type { ConnectOptions } from "mongoose";
import { Service, mayOpenConnections } from "nodefony";
import type { Module } from "nodefony";
import {
  queryFlowMonitor,
  resolveOrmFlowEnabled,
  describeConnectFailure,
  diagnoseConnectionFailure,
  parseConnectionTarget,
  reportOrphanEntities,
} from "@nodefony/orm-core";
import { MongooseOrm } from "../src/orm-core/MongooseOrm";
import type {
  IMongooseConfig,
  IMongooseConnectorConfig,
} from "../interfaces/IMongooseConfig";

const serviceName = "mongoose";

/**
 * Config du module telle que le service la TROUVE : peut-être partielle, voire
 * absente (cf `#config`). Un connecteur y porte ses champs sans leurs défauts.
 */
type MongooseConfigView = Partial<Omit<IMongooseConfig, "connectors">> & {
  connectors?: Record<string, Partial<IMongooseConnectorConfig>>;
};

/**
 * Service bootable du module `@nodefony/mongoose` (driver NoSQL).
 *
 * Au boot du kernel (`onBoot`), instancie un {@link MongooseOrm} (adapter
 * orm-core) **par connecteur** déclaré dans la config et le connecte ; chaque
 * ORM s'auto-enregistre dans le `ormRegistry`. Ferme proprement les connexions
 * à `onTerminate`.
 *
 * Refonte de l'ancien `Mongoose extends Orm` (core legacy) : ce service ne
 * dérive plus de la base ORM du core — il **orchestre** des adapters orm-core
 * autonomes, exactement comme `DrizzleService`. Le core ne connaît plus l'ORM.
 */
class MongooseService extends Service {
  module: Module;
  /** ORM connectés, indexés par nom de connecteur. */
  readonly #orms = new Map<string, MongooseOrm>();

  constructor(module: Module) {
    super(
      serviceName,
      module.container ?? undefined,
      module.notificationsCenter,
      module.options,
    );
    this.module = module;

    // Connexion au boot (après chargement des modules/entités), fermeture au
    // shutdown. `module.hookKernel` et non `kernel.once` : sans le tag, la
    // promesse `static critical = false` du module ne couvrait PAS ce hook — une
    // base injoignable interrompait le boot en production, malgré elle.
    this.module.hookKernel("onBoot", async () => {
      // Sonde de flux ORM : OFF en prod (coût nul hot path), ON sinon. Override
      // NF_ORM_FLOW. Calcul factorisé en orm-core (C5).
      queryFlowMonitor.setEnabled(resolveOrmFlowEnabled(this.kernel));
      // Même règle que l'ORM SQL : c'est le HOOK qui décide. `connectAll`
      // appelée explicitement reste un ORDRE de connexion.
      // Pas de `log` avant de relancer : le cycle de vie du kernel journalise
      // l'échec, UNE fois, avec le module et la sanction (cf DrizzleService).
      // Sans connecteur, rien à refuser : la question n'est pas posée.
      const declared = Object.keys(this.#config()?.connectors ?? {}).length > 0;
      await this.connectAll(
        declared && mayOpenConnections(this.kernel, "@nodefony/mongoose"),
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
   * `MongooseService.test.ts`. Le type le dit, donc chaque lecture garde.
   */
  #config(): MongooseConfigView | undefined {
    return this.module.config;
  }

  /**
   * Connecte tous les connecteurs déclarés en config (validée Zod).
   *
   * @param connect - `false` pour ENREGISTRER les ORM sans ouvrir de connexion
   *   (boot d'un run qui n'a pas déclaré `externalServices`). Défaut `true` :
   *   un appel direct est un ordre.
   */
  async connectAll(connect = true): Promise<void> {
    const config = this.#config();
    // Trace Mongoose des requêtes (dev) si demandé en config.
    if (config?.debug) {
      mongoose.set("debug", true);
    }
    const connectors = config?.connectors ?? {};
    for (const [name, cfg] of Object.entries(connectors)) {
      await this.#connectOne(name, cfg, connect);
    }
  }

  /** Assemble l'URI de connexion à partir de la config (`uri` ou composants). */
  static buildUri(cfg: Partial<IMongooseConnectorConfig>): string {
    if (cfg.uri) {
      return cfg.uri;
    }
    const host = cfg.host ?? "localhost";
    const port = cfg.port ?? 27017;
    const dbname = cfg.dbname ?? "nodefony";
    return `mongodb://${host}:${port}/${dbname}`;
  }

  /**
   * Options de connexion Mongoose d'un connecteur.
   *
   * `options` reste un fourre-tout transmis tel quel — Mongoose valide ses
   * propres `ConnectOptions`, les re-modéliser en Zod serait une duplication
   * qui dériverait. `autoIndex` fait exception, et une seule : il décide si les
   * contraintes d'unicité sont construites au démarrage, ce qui mérite un champ
   * typé, décrit, et visible dans la configuration d'un connecteur.
   *
   * Il **prime** donc sur une clé homonyme écrite dans `options` : entre deux
   * canaux, celui qui est déclaré gagne — la même règle que les délais de
   * connexion, où un choix explicite l'emporte sur un défaut.
   *
   * @param cfg - configuration validée du connecteur.
   * @returns les options à passer à la connexion, ou `undefined` s'il n'y en a aucune.
   */
  static buildConnectOptions(
    cfg: Partial<IMongooseConnectorConfig>,
  ): ConnectOptions | undefined {
    if (cfg.autoIndex === undefined) {
      return cfg.options;
    }
    return {
      ...((cfg.options ?? {}) as ConnectOptions),
      autoIndex: cfg.autoIndex,
    };
  }

  /** Connecte un connecteur (URI + options d'auth/pool). */
  async #connectOne(
    name: string,
    cfg: Partial<IMongooseConnectorConfig>,
    connect = true,
  ): Promise<void> {
    const uri = MongooseService.buildUri(cfg);
    const orm = new MongooseOrm(
      name,
      uri,
      MongooseService.buildConnectOptions(cfg),
      // Le journal de l'ORM doit être CELUI du kernel : sans ce container, la
      // perte et la reprise de connexion s'écrivaient nulle part.
      this.container ?? undefined,
    );
    // Même règle que l'ORM SQL, au MÊME point : `externalServices` gouverne la
    // CONNEXION, pas l'EXISTENCE. L'ORM est enregistré dans tous les cas — c'est
    // lui qui porte les sondes du plan d'administration ; le faire disparaître
    // rendrait « introuvable » ce qui est seulement « non connecté ».
    if (!connect) {
      this.#orms.set(name, orm);
      this.log(
        `Mongoose « ${name} » enregistré SANS connexion (${orm.safeTarget()}) — ` +
          `ce run n'a pas déclaré \`externalServices\`.`,
        "DEBUG",
      );
      return;
    }
    try {
      await orm.connect();
    } catch (e) {
      // 🔴 DIRE CE QU'ON A CONSTATÉ. Un refus d'authentification prouve qu'un
      // serveur a RÉPONDU — donc que le port est tenu, peut-être par une autre
      // base que la sienne. L'erreur brute du driver ne pose jamais cette
      // question ; c'est la même que se pose l'ORM SQL, d'où le même diagnostic.
      // La criticité ne change pas : l'erreur est relancée telle quelle au hook.
      const diagnosis = diagnoseConnectionFailure(
        e,
        parseConnectionTarget(uri),
      );
      const cause = e instanceof Error ? e.message : String(e);
      throw new Error(
        describeConnectFailure(
          `Mongoose : le connecteur "${name}" (${orm.safeTarget()})`,
          diagnosis,
          cause,
        ),
        { cause: e },
      );
    }
    this.#orms.set(name, orm);
    this.log(`Mongoose ORM "${name}" connected (${orm.safeTarget()})`, "INFO");
  }

  /** Ferme toutes les connexions. */
  async disconnectAll(): Promise<void> {
    for (const orm of this.#orms.values()) {
      await orm.disconnect();
    }
    this.#orms.clear();
  }

  /** Retourne l'ORM Mongoose d'un connecteur (défaut : `"nodefony"`). */
  getOrm(name = "nodefony"): MongooseOrm | undefined {
    return this.#orms.get(name);
  }
}

export default MongooseService;
