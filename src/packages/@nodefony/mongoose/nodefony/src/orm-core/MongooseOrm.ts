import path from "node:path";
import fs from "node:fs";
import { createRequire } from "node:module";
import mongoose from "mongoose";
import { isPlainObject } from "nodefony";
import type { Container } from "nodefony";
import type {
  ConnectOptions,
  Connection,
  Model,
  Schema,
  SchemaDefinition,
  SchemaType,
} from "mongoose";
import { Orm, entityRegistry } from "@nodefony/orm-core";
import { entityPrivateFields } from "@nodefony/user";
import type {
  IColumnInfo,
  IConnectionInfo,
  IEntity,
  IOrmProbe,
  IRepository,
  ITransaction,
} from "@nodefony/orm-core";
import { MongooseRepository } from "./MongooseRepository";
import type { IMongooseReferrer } from "./MongooseRepository";
import { MongooseTransaction } from "./MongooseTransaction";

/** Modèle Mongoose à document libre (boundary). */
type LooseModel = Model<Record<string, unknown>>;

/**
 * Verdict d'index d'une entité — l'écart entre ce que le schéma DÉCLARE et ce
 * que la base PORTE réellement.
 *
 * C'est le pendant documentaire de l'écart de schéma SQL : MongoDB n'a pas de
 * DDL, mais un index unique qui n'existe pas est exactement une contrainte
 * absente. Le verdict est rendu structuré parce qu'il a deux publics — le
 * journal pour l'exploitant, et l'appelant (banc, sonde d'administration) qui
 * doit pouvoir en décider.
 */
export interface IIndexAudit {
  /** Nom de l'entité (clé du `entityRegistry`). */
  entity: string;
  /** Collection MongoDB sous-jacente. */
  collection: string;
  /** Index déclarés au schéma et ABSENTS de la base — la vraie alerte. */
  missing: string[];
  /** Index présents en base et non déclarés — informatif, jamais supprimé. */
  extra: string[];
  /** Motif d'un échec de construction, quand la base l'a refusée. */
  error?: string;
}

/**
 * Nom canonique d'un index à partir de sa définition (`{ identifier: 1 }` →
 * `identifier_1`) — la convention de nommage de MongoDB lui-même, pour que le
 * journal désigne l'index sous le nom qu'un exploitant lira dans la base.
 */
function indexName(definition: unknown): string {
  if (!definition || typeof definition !== "object") {
    return String(definition);
  }
  return Object.entries(definition)
    .map(([field, direction]) => `${field}_${String(direction)}`)
    .join("_");
}

/**
 * Adapter Mongoose **branché sur `@nodefony/orm-core`** (P5.4).
 *
 * 2ᵉ adapter, **hétérogène** au SQL : valide que le contrat enrichi
 * (`relations`/`withTransaction`) est réellement portable sur un store
 * documentaire. Distinct du service legacy `nodefony/service/orm.ts`.
 *
 * Spécificités MongoDB exposées par l'implémentation :
 * - **connexion isolée** via `mongoose.createConnection` (pas le singleton global)
 *   → indispensable au multi-ORM (plusieurs connexions logiques) ;
 * - relations sans clé étrangère SQL : `one-to-many` = **virtual populate**
 *   (réf ObjectId injectée sur l'enfant + virtuel sur le parent), `many-to-one`/
 *   `one-to-one` = champ réf sur la source. `many-to-many` → natif ;
 * - transactions = **sessions** (requièrent un replica set).
 */
export class MongooseOrm extends Orm {
  #connection: Connection | null = null;
  /**
   * Listeners de cycle de vie attachés à la connexion Mongoose — gardés pour
   * pouvoir les DÉTACHER : `disconnect()` puis `connect()` sur le même ORM
   * empilerait sinon un jeu de listeners par cycle (règle « pas de listener
   * sans cleanup »). `null` tant qu'aucune connexion n'est ouverte.
   */
  #lifecycle: Array<[string, (...a: unknown[]) => void]> | null = null;

  /**
   * Mongoose traduit les signaux de topologie du driver MongoDB (SDAM) : il
   * SAIT qu'un serveur est tombé, même sans le moindre trafic — d'où
   * `"events"`. C'est la seule des trois familles d'adapters du dépôt qui
   * dispose d'une surveillance de serveur indépendante des requêtes.
   */
  override get liveness(): "events" | "assumed" {
    return "events";
  }
  #models: Record<string, LooseModel> | null = null;
  #repositories: Record<string, IRepository> | null = null;
  readonly #uri: string;
  readonly #options: ConnectOptions | undefined;

  /**
   * @param name - clé unique de l'ORM dans le `ormRegistry`.
   * @param uri - URI de connexion MongoDB (replica set requis pour les tx).
   * @param options - options de connexion Mongoose (auth, pool, timeouts).
   * @param container - container du service qui construit l'ORM : il porte le
   *   `syslog` du kernel. Sans lui, la perte et la reprise de connexion
   *   s'écrivent dans un journal que rien ne relie à la sortie du serveur.
   */
  constructor(
    name: string,
    uri: string,
    options?: ConnectOptions,
    container?: Container,
  ) {
    super(name, container);
    this.#uri = uri;
    this.#options = options;
  }

  /** Entités enregistrées ciblant cet ORM. */
  #ownEntities(): IEntity[] {
    return entityRegistry
      .list()
      .filter((entity) => entity.connector === this.name);
  }

  /** FK déterministe camelCase `<entité>Id` (réf ObjectId côté enfant). */
  #foreignKey(entityName: string): string {
    return `${entityName.charAt(0).toLowerCase()}${entityName.slice(1)}Id`;
  }

  protected async onConnect(): Promise<void> {
    // Un `connect()` rejoué ne doit pas laisser derrière lui les écoutes de
    // la connexion précédente : elles resteraient ACTIVES et indétachables,
    // et un `disconnected` venu d'une connexion abandonnée ferait basculer
    // un ORM dont la connexion courante est parfaitement saine.
    if (this.#connection) {
      this.#unwireLifecycle();
      await this.#connection.close().catch(() => undefined);
      this.#connection = null;
    }
    const connection = mongoose.createConnection(
      this.#uri,
      this.#healthyTimeouts(),
    );
    await connection.asPromise();
    this.#connection = connection;
    this.#wireLifecycle(connection);
    // Conversion ASSUMÉE (#575) — `Object.create(null)` rend `any` : un
    // dictionnaire sans prototype ne s'écrit pas autrement, et ses clés sont des
    // noms d'entités déclarés par le code, jamais une entrée extérieure.
    this.#models = Object.create(null) as Record<string, LooseModel>;

    const entities = this.#ownEntities();

    // 1) Schémas (virtuels activés à la sérialisation pour exposer `id`/populates).
    const schemas = new Map<string, Schema>();
    for (const entity of entities) {
      // Le schéma d'une entité est OPAQUE pour orm-core (`unknown`) : chaque
      // adaptateur le lit dans son format. Une table Drizzle rattachée par
      // erreur à un connecteur mongoose est une instance de classe — refusée
      // ici en nommant l'entité, au lieu d'un échec obscur dans mongoose.
      if (!isPlainObject(entity.schema)) {
        throw new TypeError(
          `MongooseOrm "${this.name}": entity "${entity.name}" does not carry a mongoose SchemaDefinition (plain object expected).`,
        );
      }
      // Conversion ASSUMÉE (#575) — la forme d'un champ (`SchemaDefinitionProperty`)
      // se valide dans `mongoose.Schema` lui-même, qui refuse un type inconnu :
      // la recopier ici dupliquerait sa grammaire.
      const schema = new mongoose.Schema(entity.schema as SchemaDefinition, {
        toObject: { virtuals: true },
        toJSON: { virtuals: true },
        // Horodatages auto (createdAt/updatedAt) si l'entité les déclare.
        timestamps: entity.timestamps ?? false,
      });
      // Index COMPOSITES : un `SchemaDefinition` plat n'en exprime que par
      // champ. Construits par mongoose à la compilation, puis constatés par
      // `verifyIndexes()` comme tout index déclaré.
      for (const index of entity.indexes ?? []) {
        schema.index(
          { ...index.fields },
          {
            ...(index.unique !== undefined ? { unique: index.unique } : {}),
            ...(index.name !== undefined ? { name: index.name } : {}),
          },
        );
      }
      schemas.set(entity.name, schema);
    }

    // 2) Relations : pas de FK SQL → refs ObjectId + virtual populate.
    for (const entity of entities) {
      if (!entity.relations) {
        continue;
      }
      const sourceSchema = schemas.get(entity.name);
      for (const relation of entity.relations) {
        const targetSchema = schemas.get(relation.target);
        if (!sourceSchema || !targetSchema) {
          throw new Error(
            `MongooseOrm "${this.name}": relation target "${relation.target}" ` +
              `(from "${entity.name}.${relation.field}") not registered for this ORM.`,
          );
        }
        switch (relation.type) {
          case "one-to-many": {
            // Réf sur l'enfant + virtuel populate sur le parent.
            const fk = relation.foreignKey ?? this.#foreignKey(entity.name);
            // `path()` rend `undefined` pour un chemin absent, malgré son type.
            if ((targetSchema.path(fk) as unknown) === undefined) {
              targetSchema.add({
                [fk]: {
                  type: mongoose.Schema.Types.ObjectId,
                  ref: entity.name,
                },
              });
            }
            sourceSchema.virtual(relation.field, {
              ref: relation.target,
              localField: "_id",
              foreignField: fk,
            });
            break;
          }
          case "many-to-one":
          case "one-to-one": {
            // Champ réf sur la source (populate par le nom du champ).
            const fk = relation.foreignKey ?? relation.field;
            // `path()` rend `undefined` pour un chemin absent, malgré son type.
            if ((sourceSchema.path(fk) as unknown) === undefined) {
              sourceSchema.add({
                [fk]: {
                  type: mongoose.Schema.Types.ObjectId,
                  ref: relation.target,
                },
              });
            }
            break;
          }
          case "many-to-many":
            throw new Error(
              `MongooseOrm "${this.name}": many-to-many ("${entity.name}.${relation.field}") ` +
                `non portable — déclarer via getNativeConnection().`,
            );
        }
      }
    }

    // 3) Compilation des modèles.
    for (const entity of entities) {
      const schema = schemas.get(entity.name);
      if (schema === undefined) continue; // bâti à l'étape 1 pour CHAQUE entité
      const model = connection.model<Record<string, unknown>>(
        entity.name,
        schema,
      );
      this.#models[entity.name] = model;
      entity.model = model;
    }
    this.#referrers = this.#indexReferrers(this.#models);
    this.#populateSelects = this.#indexPopulateSelects(entities, schemas);

    // 4) Constat des index — LANCÉ, pas attendu (cf verifyIndexes).
    const audit = this.verifyIndexes();
    this.#indexAudit = audit;
    // Le démarrage ne l'attend pas : sans ce filet, un rejet inattendu de la
    // passe deviendrait un rejet ORPHELIN, qui tue le process en Node.
    void audit.catch(() => undefined);
  }

  /**
   * Constat d'index en cours — la promesse de la passe lancée au `connect()`.
   *
   * Exposée pour que ce qui doit SAVOIR puisse attendre (un banc, une sonde
   * d'administration, un futur point de disponibilité) sans que le démarrage,
   * lui, ait à le faire.
   */
  #indexAudit: Promise<IIndexAudit[]> | null = null;

  /** Constat d'index de la connexion courante, ou `null` hors connexion. */
  get pendingIndexAudit(): Promise<IIndexAudit[]> | null {
    return this.#indexAudit;
  }

  /**
   * Constate l'écart entre les index DÉCLARÉS par les schémas et ceux que la
   * base porte réellement, et journalise tout manque en `CRITIC`.
   *
   * **Pourquoi c'est nécessaire.** Mongoose construit les index en tâche de
   * fond à la compilation des modèles, et l'issue de cette construction n'était
   * écoutée par personne. Or plusieurs de ces index portent des contraintes
   * d'unicité dont dépend l'authentification. Reproduit sur un serveur réel :
   * une collection portant déjà des doublons fait échouer la construction de
   * l'index unique — et le process continue, code de sortie 0, **sans un seul
   * message**, avec pour seul index `_id_`. La contrainte n'existe pas, et rien
   * ne le dit : c'est la dégradation silencieuse que la doctrine interdit.
   *
   * **Pourquoi APRÈS `init()`.** Un `diffIndexes()` lancé aussitôt après la
   * compilation annonce comme manquants des index dont la construction est
   * simplement en cours — mesuré. `init()` est le point où la construction est
   * terminée, en succès comme en échec ; c'est donc là, et pas avant, que
   * l'écart veut dire quelque chose.
   *
   * **Pourquoi ce n'est pas attendu au démarrage.** Construire un index sur une
   * grosse collection prend des minutes ; faire patienter le pod changerait son
   * comportement bien au-delà de ce défaut. Le constat court donc en tâche de
   * fond et parle dès qu'il sait — {@link MongooseOrm.pendingIndexAudit} permet
   * de l'attendre quand il le faut.
   *
   * **Ce que cette méthode ne fait PAS** : réparer. `syncIndexes()` de mongoose
   * SUPPRIME les index non déclarés — irréversible, et catastrophique sur une
   * base qu'un exploitant a indexée à la main. Réparer reste un geste explicite.
   *
   * @returns un verdict par entité (vide si la connexion est déjà close).
   */
  async verifyIndexes(): Promise<IIndexAudit[]> {
    const models = this.#models;
    if (!models) {
      return [];
    }
    const audits: IIndexAudit[] = [];
    for (const [name, model] of Object.entries(models)) {
      const audit: IIndexAudit = {
        entity: name,
        collection: model.collection.name,
        missing: [],
        extra: [],
      };
      try {
        // `init()` résout quand la construction est finie ; il REJETTE quand la
        // base l'a refusée — le seul endroit où ce motif est disponible.
        await model.init();
      } catch (error) {
        audit.error = error instanceof Error ? error.message : String(error);
      }
      try {
        const diff = await model.diffIndexes();
        audit.missing = diff.toCreate.map(indexName);
        audit.extra = diff.toDrop.map(indexName);
      } catch (error) {
        // Une connexion refermée pendant le constat n'est pas un défaut du
        // schéma : le dire serait un faux signal, et le taire une régression.
        if (this.isConnected()) {
          audit.error ??=
            error instanceof Error ? error.message : String(error);
        } else {
          return audits;
        }
      }
      this.#reportIndexAudit(audit);
      audits.push(audit);
    }
    return audits;
  }

  /**
   * Porte un verdict d'index au journal, à la hauteur de ce qu'il signifie.
   *
   * Un index manquant est un `CRITIC` : la contrainte que le code croit tenir
   * n'est pas tenue. Un index en trop n'est qu'une information — il vient
   * souvent d'un exploitant qui savait ce qu'il faisait, et rien ici ne le
   * supprimera.
   */
  #reportIndexAudit(audit: IIndexAudit): void {
    if (audit.error) {
      this.log(
        `index de "${audit.entity}" (collection "${audit.collection}") : ` +
          `la base a refusé la construction — ${audit.error}`,
        "CRITIC",
      );
    }
    if (audit.missing.length > 0) {
      this.log(
        `index DÉCLARÉS mais ABSENTS de la collection "${audit.collection}" ` +
          `(entité "${audit.entity}") : ${audit.missing.join(", ")} — toute ` +
          `contrainte d'unicité qu'ils portent n'est PAS appliquée`,
        "CRITIC",
      );
    }
    if (audit.extra.length > 0) {
      this.log(
        `index présents en base et non déclarés sur "${audit.collection}" : ` +
          `${audit.extra.join(", ")} — laissés en place`,
        "INFO",
      );
    }
  }

  /**
   * Délais d'attente **par défaut**, plus courts que ceux du driver.
   *
   * Le driver MongoDB attend **30 s** pour trouver un serveur utilisable
   * (`serverSelectionTimeoutMS`) et autant pour établir une connexion
   * (`connectTimeoutMS`) — vérifié au source, `connection_string.js`. Mesuré
   * sur une base arrêtée : une requête PEND 30 s avant d'échouer. Pour une
   * requête HTTP c'est absurde : le client a abandonné depuis longtemps, et
   * le worker reste bloqué à attendre une base dont on sait déjà qu'elle ne
   * répond pas.
   *
   * **5 s** est tenable parce que `retryReads`/`retryWrites` valent `true`
   * par défaut : une opération qui échoue en sélection est RETENTÉE, ce qui
   * porte la fenêtre effective à une dizaine de secondes — de quoi absorber
   * l'élection d'un nouveau primaire sans faire attendre le client deux fois
   * plus longtemps que nécessaire.
   *
   * `socketTimeoutMS` n'est délibérément PAS touché (le driver le laisse
   * infini) : le borner ici tuerait les agrégations longues légitimes. Borner
   * une opération longue revient à `maxTimeMS`, posé PAR opération, que seule
   * l'application peut fixer en connaissance de ses requêtes. Jamais
   * `timeoutMS` (CSOT) : déprécié et sans effet depuis le driver 7.8, et
   * vecteur, avant lui, d'une désynchronisation du pool qui exposait les
   * données d'un autre utilisateur (CVE-2026-119179).
   *
   * 🔴 **Un choix EXPLICITE gagne toujours** — qu'il vienne des options ou de
   * la chaîne de connexion. Poser un défaut n'autorise pas à écraser une
   * intention : une URI qui porte `?serverSelectionTimeoutMS=20000` dit ce
   * qu'elle veut, et l'objet d'options primerait silencieusement sur elle.
   */
  #healthyTimeouts(): ConnectOptions {
    const provided = this.#options ?? {};
    const inUri = (key: string): boolean =>
      new RegExp(`[?&]${key}=`, "iu").test(this.#uri);
    const defaults: ConnectOptions = {};
    if (
      provided.serverSelectionTimeoutMS === undefined &&
      !inUri("serverSelectionTimeoutMS")
    ) {
      defaults.serverSelectionTimeoutMS = 5_000;
    }
    if (provided.connectTimeoutMS === undefined && !inUri("connectTimeoutMS")) {
      defaults.connectTimeoutMS = 5_000;
    }
    return { ...defaults, ...provided };
  }

  /**
   * Traduit les événements du driver en signaux du contrat `orm-core`.
   *
   * Mongoose SAIT quand le serveur tombe — le setter de `readyState` émet
   * l'état, et le driver câble `serverDescriptionChanged` (topologie simple)
   * ou `topologyDescriptionChanged` (replica set : perte du primaire). Rien
   * n'écoutait, d'où une santé ORM qui affirmait « connecté » pendant toute
   * une coupure. `error` est écouté AUSSI parce qu'une `Connection` est un
   * `EventEmitter` : sans auditeur, une erreur émise ferait tomber le process.
   */
  #wireLifecycle(connection: Connection): void {
    const lost = (why: string) => (): void => this.connectionLost(why);
    const listeners: Array<[string, (...a: unknown[]) => void]> = [
      ["disconnected", lost("mongoose: disconnected")],
      ["close", lost("mongoose: close")],
      [
        "error",
        (e: unknown) =>
          this.connectionLost(
            `mongoose: ${e instanceof Error ? e.message : String(e)}`,
          ),
      ],
      ["reconnected", (): void => this.connectionRestored()],
      ["connected", (): void => this.connectionRestored()],
    ];
    for (const [event, handler] of listeners) {
      connection.on(event, handler);
    }
    this.#lifecycle = listeners;
  }

  /** Détache les listeners de cycle de vie (anti-fuite, anti-empilement). */
  #unwireLifecycle(): void {
    const connection = this.#connection;
    if (connection && this.#lifecycle) {
      for (const [event, handler] of this.#lifecycle) {
        connection.removeListener(event, handler);
      }
    }
    this.#lifecycle = null;
  }

  async disconnect(): Promise<void> {
    // `alive` d'abord, puis détacher : `close()` émet `close`, et un ORM
    // qu'on ferme volontairement n'a pas « perdu » sa connexion — le compter
    // comme un incident polluerait le tableau de bord à chaque arrêt propre.
    // Le PUITS qui suit n'est pas un détail : une `Connection` est un
    // `EventEmitter`, et la détacher entièrement juste avant de la fermer
    // rouvrirait — le temps de la fermeture — le défaut que ce câblage ferme.
    this.alive = false;
    this.stopHeartbeat();
    this.#unwireLifecycle();
    const connection = this.#connection;
    if (connection) {
      const sink = (): void => undefined;
      connection.on("error", sink);
      await connection.close();
    }
    this.#connection = null;
    this.#models = null;
    this.#repositories = null;
    this.#referrers = null;
    this.#populateSelects = null;
    this.#indexAudit = null;
  }

  /**
   * Index inverse des références : pour chaque entité visée, les champs des
   * autres entités qui la désignent. `null` quand aucune référence n'existe.
   */
  #referrers: Record<string, IMongooseReferrer[]> | null = null;

  /**
   * Projection de `populate` par entité puis par chemin (`"-password -roles"`) :
   * ce qu'un chargement de relation ne lit pas sur sa cible. `null` quand
   * aucune cible de cette connexion n'a de champ privé.
   */
  #populateSelects: Record<string, Record<string, string>> | null = null;

  /**
   * Calcule, pour chaque chemin qui se peuple, les champs privés de sa cible à
   * exclure (règle unique : `entityPrivateFields`, @nodefony/user).
   *
   * Chemins couverts : référence `ObjectId` (`ref`), tableau de références, et
   * virtuel `one-to-many` posé par l'étape des relations.
   *
   * @param entities - entités de cette connexion.
   * @param schemas - leurs schémas, par nom d'entité.
   * @returns l'index, ou `null` s'il n'y a rien à taire.
   * @throws BootConfigurationError si une entité déclare un champ privé absent.
   */
  #indexPopulateSelects(
    entities: readonly IEntity[],
    schemas: ReadonlyMap<string, Schema>,
  ): Record<string, Record<string, string>> | null {
    const selectOf = new Map<string, string>();
    for (const entity of entities) {
      const schema = schemas.get(entity.name);
      if (schema === undefined) continue;
      const hidden = entityPrivateFields(
        entity,
        // Chemin déclaré ⇔ « real » : un nœud imbriqué ou un virtuel n'est pas un champ.
        (field) => schema.pathType(field) === "real",
      );
      if (hidden !== null) {
        selectOf.set(entity.name, hidden.map((field) => `-${field}`).join(" "));
      }
    }
    if (selectOf.size === 0) {
      return null;
    }
    const index: Record<string, Record<string, string>> = {};
    const hide = (source: string, fieldPath: string, target: unknown): void => {
      const select =
        typeof target === "string" ? selectOf.get(target) : undefined;
      if (select !== undefined) {
        (index[source] ??= {})[fieldPath] = select;
      }
    };
    for (const entity of entities) {
      const schema = schemas.get(entity.name);
      if (schema === undefined) continue;
      schema.eachPath((fieldPath, type) => {
        // Référence simple, ou tableau dont l'élément est une référence.
        const element =
          type instanceof mongoose.Schema.Types.Array
            ? type.embeddedSchemaType
            : type;
        const options = element.options as { ref?: unknown } | undefined;
        hide(entity.name, fieldPath, options?.ref);
      });
      for (const relation of entity.relations ?? []) {
        if (relation.type === "one-to-many") {
          hide(entity.name, relation.field, relation.target);
        }
      }
    }
    return index;
  }

  /**
   * Bâtit l'index inverse des références à partir des schémas COMPILÉS.
   *
   * Tout champ `ObjectId` qui porte un `ref` vers une entité de cette connexion
   * compte — qu'il vienne d'un schéma généré (`author: { type: ObjectId, ref }`)
   * ou d'une relation déclarée (`relations`, que l'étape 2 traduit en champ).
   * Un tableau de références n'y entre pas : son effacement (retirer l'élément)
   * n'a pas d'équivalent dans la politique `restrict` / `set null` du SQL.
   *
   * @param models - modèles compilés de la connexion.
   * @returns l'index, ou `null` si aucune entité n'en référence une autre.
   */
  #indexReferrers(
    models: Record<string, LooseModel>,
  ): Record<string, IMongooseReferrer[]> | null {
    let index: Record<string, IMongooseReferrer[]> | null = null;
    for (const model of Object.values(models)) {
      // Premières clés des index déclarés (champ ET schéma) : seule la tête
      // d'un index sert une recherche `{ champ: { $in } }`.
      const leading = new Set(
        model.schema
          .indexes()
          .map(([fields]) => Object.keys(fields as object)[0]),
      );
      model.schema.eachPath((fieldPath, type) => {
        const ref = (type.options as { ref?: unknown } | undefined)?.ref;
        if (
          fieldPath === "_id" ||
          type.instance !== "ObjectId" ||
          typeof ref !== "string" ||
          (models[ref] as unknown) === undefined
        ) {
          return;
        }
        // Conversion ASSUMÉE (#575) — dictionnaire sans prototype (`any`), clés = noms d'entités.
        index ??= Object.create(null) as Record<string, IMongooseReferrer[]>;
        (index[ref] ??= []).push({
          model,
          path: fieldPath,
          required: type.isRequired === true,
        });
        if (!leading.has(fieldPath)) {
          // Sans index, chaque suppression d'un parent parcourt TOUTE la
          // collection pour y chercher ses enfants. Le générateur indexe
          // toujours une référence ; un schéma écrit à la main peut l'oublier.
          this.log(
            `référence "${model.modelName}.${fieldPath}" → "${ref}" sans index : ` +
              `chaque suppression d'un "${ref}" parcourra toute la collection ` +
              `"${model.collection.collectionName}" — ajouter \`index: true\``,
            "WARNING",
          );
        }
      });
    }
    return index;
  }

  getRepository<T = unknown>(name: string): IRepository<T> {
    const model = this.#models?.[name];
    if (!model) {
      throw new Error(
        `MongooseOrm "${this.name}": no entity model registered under "${name}".`,
      );
    }
    // Conversion ASSUMÉE (#575) — dictionnaire sans prototype (`any`), clés = noms d'entités.
    this.#repositories ??= Object.create(null) as Record<string, IRepository>;
    let repository = this.#repositories[name];
    if (repository === undefined) {
      repository = new MongooseRepository(
        model,
        this.name,
        null,
        this.#referrers?.[name] ?? null,
        this.#populateSelects?.[name] ?? null,
      );
      this.#repositories[name] = repository;
    }
    // Conversion ASSUMÉE (#575) — frontière du contrat `IOrm.getRepository<T>` :
    // `T` est déclaré par l'appelant, le schéma de l'entité fait foi à l'exécution.
    return repository as IRepository<T>;
  }

  async transaction<R>(work: (tx: ITransaction) => Promise<R>): Promise<R> {
    const connection = this.#connection;
    if (!connection) {
      throw new Error(`MongooseOrm "${this.name}": not connected.`);
    }
    const session = await connection.startSession();
    // Le passage EN COURS : `withTransaction` peut rejouer la closure, et seuls
    // les rappels `afterCommit` du passage validé doivent partir.
    const attempt: { tx: MongooseTransaction | null } = { tx: null };
    try {
      // Managée : commit si la closure résout, abort si elle rejette (+ retries).
      // `withTransaction` rend la valeur du DERNIER passage réussi de la closure.
      const result = await session.withTransaction(() => {
        attempt.tx = new MongooseTransaction(session);
        return work(attempt.tx);
      });
      attempt.tx?.settleCommitted();
      return result;
    } finally {
      await session.endSession();
    }
  }

  // Trappe typée par l'appelant, par construction (contrat `IOrm`) : retirer
  // `C` casserait `getNativeConnection<…>()` — rupture d'API publique.
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- trappe typée par l'appelant : retirer le paramètre de type casserait l'API publique
  getNativeConnection<C = unknown>(): C {
    if (!this.#connection) {
      throw new Error(`MongooseOrm "${this.name}": not connected.`);
    }
    // Conversion ASSUMÉE (#575) — trappe typée par l'appelant (cf ci-dessus).
    return this.#connection as C;
  }

  /**
   * Ping bas-coût : commande `{ ping: 1 }` sur la base native (`admin().command`)
   * — round-trip réel vers MongoDB pour le diagnostic du data plane.
   *
   * @throws si la connexion (ou sa base native) n'est pas prête, ou si la base
   *   ne répond pas.
   */
  async ping(): Promise<void> {
    const db = this.#connection?.db;
    if (!db) {
      throw new Error(`MongooseOrm "${this.name}": not connected.`);
    }
    await db.admin().command({ ping: 1 });
  }

  /**
   * Sonde Mongo (best-effort) : connexions du serveur (`serverStatus`) → pool.
   * Round-trip réseau → uniquement pendant un abonnement actif. `{}` si indispo.
   *
   * @returns sonde `pool` + `extra`, ou `{}`.
   */
  async probe(): Promise<IOrmProbe> {
    const db = this.#connection?.db;
    if (!db) return {};
    try {
      const status = (await db.admin().serverStatus()) as {
        connections?: { current?: number; available?: number };
        version?: string;
      };
      const conn = status.connections;
      return {
        pool: {
          borrowed: conn?.current,
          available: conn?.available,
        },
        extra: status.version ? { serverVersion: status.version } : {},
      };
    } catch {
      return {};
    }
  }

  /**
   * Colonnes normalisées d'une entité depuis les `paths` du schéma Mongoose —
   * alimente le graphe canonique / ERD / contexte IA. Rendues dans le
   * vocabulaire du CONTRAT, pas du moteur : la clé primaire `_id` s'y nomme
   * `id` (comme dans les critères et les lignes lues), et la clé de version
   * interne `__v` n'y figure pas — un graphe qui changerait de noms selon
   * l'adaptateur ne décrirait plus la même application.
   *
   * @param name - nom logique de l'entité.
   * @returns colonnes (`[]` si l'entité n'est pas connue de cet ORM).
   */
  override describeEntity(name: string): IColumnInfo[] {
    const model = this.#models?.[name];
    if (!model) {
      return [];
    }
    const paths = model.schema.paths as Record<string, SchemaType>;
    // `field`, pas `path` : le module `node:path` est importé dans ce fichier et
    // s'en sert plus bas (`path.dirname`) — un `path` local le masquerait.
    return Object.entries(paths)
      .filter(([field]) => field !== "__v")
      .map(([field, schemaType]) => ({
        name: field === "_id" ? "id" : field,
        // `instance` = type Mongoose ("String", "ObjectId", "Number", "Date"...).
        type: schemaType.instance || "Mixed",
        primaryKey: field === "_id",
        nullable: field === "_id" ? false : schemaType.isRequired !== true,
        unique: (schemaType.options as { unique?: unknown }).unique === true,
      }));
  }

  /**
   * Décrit la connexion : driver `mongodb` + cible (hôte:port/base, **sans
   * credentials**) + version de la lib `mongoose`. Aucun secret n'est exposé
   * dans le data plane (l'URI est nettoyée de tout `user:pass@`).
   *
   * @returns driver + cible nettoyée + version de l'ORM.
   */
  override describeConnection(): IConnectionInfo {
    return {
      driver: "mongodb",
      target: this.safeTarget(),
      ormVersion: MongooseOrm.#ormVersion(),
    };
  }

  /**
   * Cible affichable de l'URI, **sans credentials** : `hôte:port/base`. Jamais
   * de `user:pass@` (anti info-leak dans le data plane / les logs).
   */
  safeTarget(): string {
    try {
      const url = new URL(this.#uri);
      url.username = "";
      url.password = "";
      return `${url.host}${url.pathname}`;
    } catch {
      // URI multi-hôtes (`mongodb://h1,h2/db`) non parsable par URL → regex.
      return this.#uri
        .replace(/^mongodb(\+srv)?:\/\//, "")
        .replace(/^[^@/]*@/, "")
        .replace(/\?.*$/, "");
    }
  }

  /** Version de la lib `mongoose` (résolue + cachée une seule fois). */
  static #cachedOrmVersion: string | null | undefined;
  static #ormVersion(): string | undefined {
    if (MongooseOrm.#cachedOrmVersion === undefined) {
      MongooseOrm.#cachedOrmVersion =
        MongooseOrm.#resolvePkgVersion("mongoose") ?? null;
    }
    return MongooseOrm.#cachedOrmVersion ?? undefined;
  }

  /**
   * Version d'un package npm via son `package.json` (`createRequire` + remontée
   * FS). `require("<pkg>/package.json")` direct échoue souvent : `exports` ne
   * publie pas toujours `./package.json`.
   */
  static #resolvePkgVersion(name: string): string | undefined {
    try {
      const req = createRequire(import.meta.url);
      let dir = path.dirname(req.resolve(name));
      for (let i = 0; i < 8; i++) {
        const pkgPath = path.join(dir, "package.json");
        if (fs.existsSync(pkgPath)) {
          const pkg: unknown = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
          if (isPlainObject(pkg) && pkg.name === name) {
            return typeof pkg.version === "string" ? pkg.version : undefined;
          }
        }
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    } catch {
      /* package introuvable / illisible → version inconnue */
    }
    return undefined;
  }
}
