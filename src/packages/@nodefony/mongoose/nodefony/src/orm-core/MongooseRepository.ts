import type {
  ClientSession,
  PopulateOptions,
  QueryFilter,
  Model,
} from "mongoose";
import { RequestContext, isPlainObject, redactSecrets } from "nodefony";
import { writeCount } from "../writeCount";
import {
  assertOrderOption,
  assertSelectOption,
  isFieldOperators,
  isUpdateOperators,
  likePatternToRegExp,
  queryFlowMonitor,
  ReferencedEntityError,
  UnknownCriteriaField,
} from "@nodefony/orm-core";
import type {
  Criteria,
  FieldOperators,
  UpdateData,
  IRepository,
  ITransaction,
  RepositoryReadOptions,
  RepositorySelectOptions,
} from "@nodefony/orm-core";

/**
 * Options de lecture telles que l'adapter les reçoit : la lecture entière, ou la
 * projection du contrat ({@link RepositorySelectOptions}).
 */
type ReadOptions = RepositoryReadOptions & {
  readonly select?: readonly string[] | undefined;
};

/** Modèle Mongoose à document libre (boundary — typé finement côté repo). */
type LooseModel = Model<Record<string, unknown>>;

// La traduction d'un motif `$like` en expression régulière vit au SOCLE
// (`likePatternToRegExp`) : elle DOIT rendre le même ensemble de lignes que le
// `LIKE … ESCAPE '\'` émis côté SQL, sinon changer de backend changerait les
// résultats. Elle était écrite ici, et elle ignorait l'échappement — un `a\_b`
// y devenait `a\.b`, c'est-à-dire un motif qui ne matche rien.

/**
 * Champ d'une AUTRE entité qui référence celle d'un repository — une entrée de
 * l'index inverse que {@link MongooseOrm} bâtit au `connect()`.
 *
 * MongoDB ne tient aucune clé étrangère : c'est cette table qui porte, à la
 * suppression d'un parent, la politique que le SQL généré confie à la base.
 */
export interface IMongooseReferrer {
  /** Modèle de l'entité qui porte la référence. */
  readonly model: LooseModel;
  /** Chemin du champ `ObjectId` qui désigne le parent. */
  readonly path: string;
  /**
   * Référence obligatoire → la suppression du parent est REFUSÉE (`restrict`) ;
   * facultative → le champ est remis à `null` (`set null`). Même règle que le
   * SQL généré, qui déduit l'effacement de la nullabilité de la colonne.
   */
  readonly required: boolean;
}

/**
 * Repository portable (contrat {@link IRepository}) au-dessus d'un modèle Mongoose.
 *
 * Démontre la portabilité du contrat sur un **store documentaire hétérogène** :
 * - `options.relations` → `populate()` (virtuels/refs déclarés), pas `include` ;
 * - **clé primaire `_id`** (MongoDB) ↔ `id` (contrat) : le critère `{ id }` est
 *   traduit en `{ _id }`, et la sortie (`toObject({ virtuals: true })`) porte le
 *   virtuel `id` (string hex de l'ObjectId) → contrat `id: string` respecté ;
 * - liaison transactionnelle via {@link MongooseRepository.withTransaction}
 *   (`{ session }` sur toutes les ops ; requiert un replica set).
 *
 * @typeParam T - forme plate de l'entité gérée.
 */
export class MongooseRepository<T = unknown> implements IRepository<T> {
  readonly #model: LooseModel;
  readonly #session: ClientSession | null;
  /** Connecteur ORM (clé du registre) — tag des métriques de flux. */
  readonly #connector: string;
  /** Champs qui référencent cette entité — `null` si personne ne la vise (cas courant, coût nul). */
  readonly #referrers: readonly IMongooseReferrer[] | null;
  /** Projection de `populate` par chemin — cf `#population`. */
  readonly #populateSelects: Readonly<Record<string, string>> | null;

  /**
   * @param model - modèle Mongoose compilé.
   * @param connector - nom de la connexion (clé du registre) — défaut `"nodefony"`.
   * @param session - session transactionnelle à laquelle lier les ops (ou `null`).
   * @param referrers - champs d'autres entités qui référencent celle-ci (index
   *   inverse de {@link MongooseOrm}) ; `null` quand aucune ne la vise.
   * @param populateSelects - par chemin peuplé, les champs privés de sa cible à
   *   exclure (`"-password -roles"`) ; `null` quand aucune cible n'en a.
   */
  constructor(
    model: LooseModel,
    connector = "nodefony",
    session: ClientSession | null = null,
    referrers: readonly IMongooseReferrer[] | null = null,
    populateSelects: Readonly<Record<string, string>> | null = null,
  ) {
    this.#model = model;
    this.#connector = connector;
    this.#session = session;
    this.#referrers = referrers;
    this.#populateSelects = populateSelects;
  }

  /**
   * Les chemins à peupler, chacun privé des champs que sa cible tait : la
   * projection part dans la requête, le champ n'est jamais lu.
   */
  #population(paths: string[]): (string | PopulateOptions)[] {
    const selects = this.#populateSelects;
    if (selects === null) {
      return paths;
    }
    return paths.map((path) => {
      const select = Object.hasOwn(selects, path) ? selects[path] : undefined;
      return select === undefined ? path : { path, select };
    });
  }

  /**
   * Options de session pour les méthodes dont le type refuse `session: null`
   * (`updateMany`, `deleteMany`, `countDocuments`…) : la clé est ABSENTE hors
   * transaction. Un objet neuf par appel, comme le littéral qu'il remplace —
   * Mongoose peut enrichir l'objet d'options qu'il reçoit.
   */
  #sessionOptions(): { session?: ClientSession } {
    return this.#session === null ? {} : { session: this.#session };
  }

  /**
   * Tap dev-only : mesure la durée d'une opération et alimente **deux** sondes
   * complémentaires (sans surcoût quand les deux sont inactives — flags lus avant
   * toute allocation, prod = coût nul) :
   *  1. **profiler par-requête** (buffer de scope ALS, debug bar) — descripteur
   *     de CHAQUE opération tracée ;
   *  2. **flux ORM agrégé** ({@link queryFlowMonitor}, process-wide) — débit +
   *     latence ; le descripteur n'est sérialisé que sur le chemin **lent** (rare).
   *
   * @param descr - fabrique du descripteur (collection.op + filtre redacté) —
   *   thunk : jamais évalué hors observation.
   * @param exec - exécution de l'opération.
   * @param rowsOf - extraction du nombre de documents (optionnel).
   */
  async #prof<R>(
    descr: () => string,
    exec: () => Promise<R>,
    rowsOf?: (r: R) => number | undefined,
  ): Promise<R> {
    const buf = RequestContext.get()?.queries;
    const flow = queryFlowMonitor.enabled;
    if (!buf && !flow) {
      return exec();
    }
    const start = performance.now();
    const result = await exec();
    const durationMs = performance.now() - start;
    if (flow) {
      const q = durationMs >= queryFlowMonitor.slowMs ? descr() : undefined;
      queryFlowMonitor.record(this.#connector, durationMs, q);
    }
    if (buf) {
      buf.push({
        sql: descr(),
        startMs: start,
        durationMs,
        rows: rowsOf?.(result),
        connector: "mongoose",
      });
    }
    return result;
  }

  /** Descripteur compact `Model.op {filtre}` (redacté + tronqué) pour les sondes. */
  #descr(op: string, filter?: unknown): string {
    const tail = filter !== undefined ? ` ${JSON.stringify(filter)}` : "";
    const s = `${this.#model.modelName}.${op}${tail}`;
    return redactSecrets(s.length > 2000 ? `${s.slice(0, 2000)}…` : s);
  }

  /**
   * Traduit les opérateurs riches portables en opérateurs MongoDB.
   *
   * Quasi-identité : `$gt`/`$in`/`$nin`/`$ne`/`$eq`/`$lt`... sont natifs Mongo ;
   * `$like` (motif SQL) devient `$regex`, et `$null` une comparaison à `null`
   * (`$eq`/`$ne`) — en Mongo `null` matche aussi le champ **absent**, ce qui est
   * bien l'équivalent du `NULL` SQL (colonne sans valeur).
   *
   * `$ne`/`$nin` ne matchent JAMAIS l'absence de valeur, comme en SQL (où
   * `col <> 'x'` est inconnu, donc faux, sur un NULL). Natifs, ils la
   * matcheraient : `{ note: { $ne: "x" } }` ramenait sous MongoDB les documents
   * sans note, que PostgreSQL écarte — la même requête rendait plus de lignes en
   * production MongoDB, sans un mot. `null` est donc ajouté à l'ensemble exclu.
   * Un `$nin` VIDE reste neutre (SQL : aucune exclusion, NULL compris).
   *
   * @throws Error si `$null` est combiné à `$eq`/`$ne` sur le même champ : les
   *   deux viseraient la même clé Mongo et l'une écraserait l'autre **en
   *   silence** (le contrat les déclare exclusifs — cf `FieldOperators.$null`).
   */
  #mongoOps(ops: FieldOperators<unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(ops)) {
      if (key === "$like") {
        // Les critères viennent aussi d'un filtre HTTP : un motif d'une autre
        // forme se refuse ici, en nommant l'opérateur.
        if (typeof value !== "string") {
          throw new TypeError(
            `MongooseRepository(${this.#model.modelName}): $like attend une chaîne.`,
          );
        }
        out.$regex = likePatternToRegExp(value);
      } else if (key === "$null") {
        const target = value ? "$eq" : "$ne";
        if (target in out) {
          throw new Error(
            `criteria: $null ne se combine pas avec ${target} sur le même champ (${this.#model.modelName})`,
          );
        }
        out[target] = null;
      } else if ((key === "$eq" || key === "$ne") && key in out) {
        throw new Error(
          `criteria: $null ne se combine pas avec ${key} sur le même champ (${this.#model.modelName})`,
        );
      } else {
        out[key] = value;
      }
    }
    const ne = ops.$ne;
    const nin = ops.$nin;
    if (
      (ne !== undefined && ne !== null) ||
      (nin !== undefined && nin.length > 0)
    ) {
      const excluded: unknown[] = [...(nin ?? [])];
      if (ne !== undefined && ne !== null) {
        excluded.push(ne);
        delete out.$ne;
      }
      excluded.push(null);
      out.$nin = excluded;
    }
    return out;
  }

  /**
   * Valide qu'un champ de critère existe sur le schéma (strict B2, parité
   * Drizzle) et renvoie sa clé Mongo (`id` → `_id`, PK). Un champ inconnu lève
   * {@link UnknownCriteriaField} au lieu d'être passé tel quel à Mongo (qui
   * donnait 0 résultat silencieux — et divergeait de Drizzle qui, lui, renvoyait
   * tout). Échoue tôt et pareil sur les deux drivers.
   *
   * Sert AUSSI au tri : Mongo ne se plaint pas d'un `sort` sur un champ absent
   * — il rend un ordre arbitraire, là où Drizzle refuse. `id` (virtuel de
   * lecture) y devient `_id`, le départage du tri par défaut d'un CRUD généré.
   *
   * @param field - clé brute du critère ou du tri.
   * @returns la clé Mongo résolue.
   * @throws UnknownCriteriaField si le champ n'existe pas sur le schéma.
   */
  #resolveField(field: string): string {
    const key = field === "id" ? "_id" : field;
    const paths = this.#model.schema.paths as Record<string, unknown>;
    // `_id` toujours valide ; chemin direct ; ou chemin imbriqué (`a.b` → racine `a`).
    // 🔴 `Object.hasOwn`, jamais `paths[key] !== undefined` : une clé héritée du
    // prototype (`constructor`, `__proto__`) franchissait la liste blanche.
    if (
      key === "_id" ||
      Object.hasOwn(paths, key) ||
      // `split` rend toujours au moins un segment.
      Object.hasOwn(paths, key.split(".")[0] ?? key)
    ) {
      return key;
    }
    throw new UnknownCriteriaField(
      field,
      this.#model.modelName,
      Object.keys(paths),
    );
  }

  /**
   * Traduit le critère portable : `id` → `_id` (PK MongoDB) + opérateurs riches.
   * Chaque champ est validé contre le schéma (strict, cf {@link MongooseRepository.#resolveField}).
   */
  #filter(
    criteria?: Criteria<T> | Readonly<Record<string, unknown>>,
  ): QueryFilter<Record<string, unknown>> {
    if (!criteria) {
      return {};
    }
    const out: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(criteria)) {
      // Disjonction : chaque branche est un critère complet, traduit par la même
      // fonction (donc `id`→`_id` et les opérateurs riches y valent aussi).
      // 🔴 Logique booléenne, même contrat que Drizzle : une disjonction VIDE
      // est FAUSSE — un `$or` bâti sur une liste d'appartenance vide rendait
      // jusqu'ici TOUTE la collection. Mongo refusant `$or: []`, le faux
      // s'écrit `_id ∈ ∅`. Une branche vide est VRAIE : la disjonction aussi.
      if (field === "$or") {
        if (!Array.isArray(value)) {
          throw new TypeError(
            `MongooseRepository(${this.#model.modelName}): $or attend un tableau de critères.`,
          );
        }
        if (value.length === 0) {
          out.$and = [{ _id: { $in: [] } }];
          continue;
        }
        const branches = value.map((branch: unknown) => {
          if (!isPlainObject(branch)) {
            throw new TypeError(
              `MongooseRepository(${this.#model.modelName}): chaque branche de $or est un critère (objet).`,
            );
          }
          return this.#filter(branch);
        });
        if (branches.some((f) => Object.keys(f).length === 0)) continue;
        out.$or = branches;
        continue;
      }
      const key = this.#resolveField(field);
      out[key] = isFieldOperators(value) ? this.#mongoOps(value) : value;
    }
    return out;
  }

  /** Sérialise un document en objet plat (virtuels inclus → `id`, populates). */
  #plain(doc: { toObject: (o: { virtuals: boolean }) => unknown }): T {
    return this.#asEntity(doc.toObject({ virtuals: true }));
  }

  /**
   * Sérialise un document lu sous projection : les SEULS champs demandés, sous
   * leur nom du contrat. Mongo rend `_id` sans qu'on le demande, et le virtuel
   * `id` s'y ajoute : les recopier ferait rendre plus que la projection, et
   * autre chose que les moteurs SQL.
   */
  #projected(
    doc: { toObject: (o: { virtuals: boolean }) => unknown },
    select: readonly string[],
  ): T {
    const full = doc.toObject({ virtuals: true });
    const out: Record<string, unknown> = {};
    if (isPlainObject(full)) {
      for (const field of select) {
        if (Object.hasOwn(full, field)) out[field] = full[field];
      }
    }
    return this.#asEntity(out);
  }

  /**
   * Frontière du contrat `IRepository<T>` : un objet lu de la base devient `T`.
   * Conversion ASSUMÉE (#575), en UN seul point — `T` est déclaré par
   * l'appelant, et l'hydratation mongoose caste chaque champ selon le schéma :
   * c'est lui, pas une garde recopiée ici, qui fait foi. Sous projection, la
   * surcharge de `find` retype le résultat en `Pick<T, K>`.
   */
  #asEntity(value: unknown): T {
    return value as T;
  }

  find<K extends keyof T & string>(
    criteria: Criteria<T> | undefined,
    options: RepositorySelectOptions<K>,
  ): Promise<Pick<T, K>[]>;
  find(criteria?: Criteria<T>, options?: RepositoryReadOptions): Promise<T[]>;
  async find(criteria?: Criteria<T>, options?: ReadOptions): Promise<T[]> {
    assertOrderOption(options?.order, this.#model.modelName);
    assertSelectOption(
      options?.select,
      options?.relations,
      this.#model.modelName,
    );
    const select = options?.select;
    const filter = this.#filter(criteria);
    return this.#prof(
      () => this.#descr("find", filter),
      async () => {
        let query = this.#model.find(filter);
        if (this.#session) {
          query = query.session(this.#session);
        }
        if (options?.relations?.length) {
          query = query.populate(this.#population(options.relations));
        }
        if (options?.offset !== undefined) {
          query = query.skip(options.offset);
        }
        if (options?.limit !== undefined) {
          query = query.limit(options.limit);
        }
        if (options?.order?.length) {
          query = query.sort(
            Object.fromEntries(
              options.order.map(([field, dir]) => [
                this.#resolveField(field),
                dir === "DESC" ? -1 : 1,
              ]),
            ),
          );
        }
        if (select !== undefined) {
          const projection: Record<string, 1> = {};
          for (const field of select) projection[this.#resolveField(field)] = 1;
          query = query.select(projection);
          const docs = await query.exec();
          return docs.map((doc) => this.#projected(doc, select));
        }
        const docs = await query.exec();
        return docs.map((doc) => this.#plain(doc));
      },
      (docs) => docs.length,
    );
  }

  async findOne(
    criteria: Criteria<T>,
    options?: RepositoryReadOptions,
  ): Promise<T | null> {
    assertOrderOption(options?.order, this.#model.modelName);
    const filter = this.#filter(criteria);
    return this.#prof(
      () => this.#descr("findOne", filter),
      async () => {
        let query = this.#model.findOne(filter);
        if (this.#session) {
          query = query.session(this.#session);
        }
        if (options?.relations?.length) {
          query = query.populate(this.#population(options.relations));
        }
        if (options?.order?.length) {
          // Le tri décide LAQUELLE des lignes est renvoyée : l'ignorer ici rendait
          // un document arbitraire là où Drizzle (`findOne` → `find` + `limit 1`)
          // rend le premier du tri demandé. Deux ORM, deux résultats, pour le même
          // appel — exactement ce que le contrat portable interdit.
          query = query.sort(
            Object.fromEntries(
              options.order.map(([field, dir]) => [
                this.#resolveField(field),
                dir === "DESC" ? -1 : 1,
              ]),
            ),
          );
        }
        const doc = await query.exec();
        return doc ? this.#plain(doc) : null;
      },
      (doc) => (doc ? 1 : 0),
    );
  }

  async create(data: Partial<T>): Promise<T> {
    return this.#prof(
      () => this.#descr("create"),
      async () => {
        const [doc] = await this.#model.create([data], {
          session: this.#session,
        });
        // Un document demandé, un document rendu — sauf pilote défaillant.
        if (doc === undefined) {
          throw new Error(
            `create: le pilote n'a rendu aucun document (${this.#model.modelName})`,
          );
        }
        return this.#plain(doc);
      },
      () => 1,
    );
  }

  async createMany(data: Partial<T>[]): Promise<T[]> {
    if (data.length === 0) {
      return [];
    }
    return this.#prof(
      () => this.#descr("insertMany"),
      async () => {
        const docs = await this.#model.insertMany(
          data as Record<string, unknown>[],
          { session: this.#session },
        );
        return docs.map((doc) => this.#plain(doc));
      },
      (rows) => rows.length,
    );
  }

  async updateOne(criteria: Criteria<T>, data: Partial<T>): Promise<T | null> {
    const filter = this.#filter(criteria);
    // Atomique : `findOneAndUpdate({ new: true })` → 1 round-trip, retourne le
    // document RÉELLEMENT modifié (pas de relecture séparée qui renverrait null
    // à tort si le critère portait sur un champ modifié — bug B1).
    return this.#prof(
      () => this.#descr("findOneAndUpdate", filter),
      async () => {
        const doc = await this.#model
          .findOneAndUpdate(filter, data, {
            // `returnDocument: "after"` = renvoie le doc APRÈS modif (forme non
            // dépréciée de l'ancien `new: true` — Mongoose 9).
            returnDocument: "after",
            session: this.#session,
          })
          .exec();
        return doc ? this.#plain(doc) : null;
      },
      (doc) => (doc ? 1 : 0),
    );
  }

  async upsert(
    criteria: Criteria<T>,
    update: UpdateData<T>,
    insertOnly?: Partial<T>,
  ): Promise<T> {
    const filter = this.#filter(criteria);
    // Atomique : `findOneAndUpdate({ upsert:true })` → 1 round-trip. `update`
    // est ré-appliqué (insert + conflit) via `$set`, ou via `$max`/`$min` quand
    // le champ porte un opérateur d'écriture (cf `#writeDoc`) ; `$setOnInsert`
    // pose `insertOnly` (ex. createdAt) QU'À la création. Les égalités de
    // `filter` (clé) sont ajoutées au document inséré par MongoDB → inutile de
    // les répéter.
    return this.#prof(
      () => this.#descr("findOneAndUpdate", filter),
      async () => {
        const doc = await this.#model
          .findOneAndUpdate(
            filter,
            {
              ...this.#writeDoc(update),
              $setOnInsert: insertOnly ?? {},
            },
            {
              upsert: true,
              returnDocument: "after",
              session: this.#session,
            },
          )
          .exec();
        // upsert:true + returnDocument:after garantit un document : le type
        // de retour de Mongoose le dit déjà.
        return this.#plain(doc);
      },
      () => 1,
    );
  }

  /**
   * Traduit le `update` d'un upsert en document de mise à jour Mongo : les
   * valeurs nues vont dans `$set`, les {@link UpdateOperators} dans l'opérateur
   * natif de même nom (`$max`/`$min`).
   *
   * Mongo fait exactement ce qu'on attend : il n'écrit que si la valeur proposée
   * est supérieure (resp. inférieure) à celle en base, et la pose telle quelle à
   * l'insertion — donc pas de `$setOnInsert` à doubler. Pendant exact du
   * `GREATEST(col, ?)` des adapters SQL.
   */
  #writeDoc(
    update: UpdateData<T>,
  ): Partial<Record<string, Record<string, unknown>>> {
    const $set: Record<string, unknown> = {};
    const ops: Partial<Record<string, Record<string, unknown>>> = {};
    for (const [field, value] of Object.entries(update)) {
      if (!isUpdateOperators(value)) {
        $set[this.#resolveField(field)] = value;
        continue;
      }
      const key = this.#resolveField(field);
      if (value.$max !== undefined) {
        (ops.$max ??= {})[key] = value.$max;
      }
      if (value.$min !== undefined) {
        (ops.$min ??= {})[key] = value.$min;
      }
    }
    // `$set: {}` est refusé par Mongo → ne l'émettre que s'il porte un champ.
    return Object.keys($set).length > 0 ? { $set, ...ops } : ops;
  }

  async updateMany(criteria: Criteria<T>, data: Partial<T>): Promise<number> {
    const filter = this.#filter(criteria);
    return this.#prof(
      () => this.#descr("updateMany", filter),
      async () => {
        const res = await this.#model.updateMany(
          filter,
          data,
          this.#sessionOptions(),
        );
        // Lignes VISÉES (`matchedCount`), comme les moteurs SQL : `modifiedCount`
        // rend 0 quand la valeur écrite est déjà là (contrat `IRepository.updateMany`).
        return writeCount(res.matchedCount);
      },
      (n) => n,
    );
  }

  async increment(
    criteria: Criteria<T>,
    changes: Partial<Record<keyof T, number>>,
  ): Promise<T | null> {
    const filter = this.#filter(criteria);
    // Atomique : `findOneAndUpdate({ $inc })` → 1 round-trip, delta côté serveur
    // (pas de read-modify-write, donc pas de race sur le compteur).
    return this.#prof(
      () => this.#descr("findOneAndUpdate", filter),
      async () => {
        const doc = await this.#model
          .findOneAndUpdate(
            filter,
            { $inc: changes },
            { returnDocument: "after", session: this.#session },
          )
          .exec();
        return doc ? this.#plain(doc) : null;
      },
      (doc) => (doc ? 1 : 0),
    );
  }

  async delete(criteria: Criteria<T>): Promise<number> {
    let filter = this.#filter(criteria);
    const ids = await this.#referencedTargets(filter, false);
    if (ids !== null) {
      if (ids.length === 0) return 0;
      filter = { _id: { $in: ids } };
    }
    const removed = await this.#prof(
      () => this.#descr("deleteMany", filter),
      async () => {
        const res = await this.#model.deleteMany(
          filter,
          this.#sessionOptions(),
        );
        return writeCount(res.deletedCount);
      },
      (n) => n,
    );
    if (ids !== null && removed > 0) await this.#releaseOptional(ids);
    return removed;
  }

  async deleteOne(criteria: Criteria<T>): Promise<boolean> {
    let filter = this.#filter(criteria);
    const ids = await this.#referencedTargets(filter, true);
    if (ids !== null) {
      if (ids.length === 0) return false;
      filter = { _id: ids[0] };
    }
    const removed = await this.#prof(
      () => this.#descr("deleteOne", filter),
      async () => {
        const res = await this.#model.deleteOne(filter, this.#sessionOptions());
        return writeCount(res.deletedCount) > 0;
      },
      (ok) => (ok ? 1 : 0),
    );
    if (ids !== null && removed) await this.#releaseOptional(ids);
    return removed;
  }

  async findOneAndDelete(criteria: Criteria<T>): Promise<T | null> {
    let filter = this.#filter(criteria);
    const ids = await this.#referencedTargets(filter, true);
    if (ids !== null) {
      if (ids.length === 0) return null;
      filter = { _id: ids[0] };
    }
    const doc = await this.#prof(
      () => this.#descr("findOneAndDelete", filter),
      async () => {
        const found = await this.#model
          .findOneAndDelete(filter, { session: this.#session })
          .exec();
        return found ? this.#plain(found) : null;
      },
      (d) => (d ? 1 : 0),
    );
    if (ids !== null && doc !== null) await this.#releaseOptional(ids);
    return doc;
  }

  /**
   * Garde d'intégrité d'une suppression — le `restrict` que MongoDB ne tient pas.
   *
   * Rend `null` (et ne coûte rien) quand aucune entité ne référence celle-ci.
   * Sinon, lit les `_id` que la suppression viserait, REFUSE si l'un d'eux est
   * encore désigné par une référence obligatoire, et les rend : la suppression
   * porte alors sur ces `_id` exacts, pas sur le filtre — ce qui a été contrôlé
   * est ce qui part.
   *
   * ⚠️ Hors transaction, le contrôle et la suppression sont deux opérations : un
   * enfant créé entre les deux n'est pas vu. Le SQL, lui, est atomique ; dans
   * une transaction (`withTransaction`), les deux lisent la même session.
   * ⚠️ Les `_id` visés sont tous chargés : une suppression en MASSE garde sa
   * règle « un seul parent retenu bloque le lot », au prix d'une mémoire
   * proportionnelle au lot. Le CRUD généré supprime par `id`, donc un à un.
   *
   * @param filter - filtre Mongo déjà traduit.
   * @param single - vrai pour `deleteOne`/`findOneAndDelete` (un seul document).
   * @returns les `_id` visés, ou `null` si l'entité n'est référencée par personne.
   * @throws ReferencedEntityError si une référence obligatoire désigne l'un d'eux.
   */
  async #referencedTargets(
    filter: QueryFilter<Record<string, unknown>>,
    single: boolean,
  ): Promise<unknown[] | null> {
    const referrers = this.#referrers;
    if (referrers === null) return null;
    const session = this.#session;
    const query = this.#model.find(filter, { _id: 1 }, { session }).lean();
    if (single) query.limit(1);
    const docs = (await query.exec()) as { _id: unknown }[];
    if (docs.length === 0) return [];
    const ids = docs.map((d) => d._id);
    for (const referrer of referrers) {
      if (!referrer.required) continue;
      // Un enfant qui part DANS LE MÊME LOT ne retient pas son parent — sans
      // quoi une auto-référence (`Category.parent`) rendrait l'arbre entier
      // insupprimable d'un seul appel.
      const blocking = await referrer.model
        .exists(
          referrer.model === this.#model
            ? { [referrer.path]: { $in: ids }, _id: { $nin: ids } }
            : { [referrer.path]: { $in: ids } },
        )
        .session(session ?? null)
        .exec();
      if (blocking !== null) {
        throw new ReferencedEntityError(
          this.#model.modelName,
          referrer.model.modelName,
          referrer.path,
        );
      }
    }
    return ids;
  }

  /**
   * Remet à `null` les références FACULTATIVES aux documents supprimés — le
   * `set null` du SQL généré : l'enfant survit à son parent, sans pointer dans
   * le vide.
   *
   * @param ids - `_id` des documents supprimés.
   */
  async #releaseOptional(ids: unknown[]): Promise<void> {
    for (const referrer of this.#referrers ?? []) {
      if (referrer.required) continue;
      await referrer.model.updateMany(
        { [referrer.path]: { $in: ids } },
        { $set: { [referrer.path]: null } },
        this.#sessionOptions(),
      );
    }
  }

  async count(criteria?: Criteria<T>): Promise<number> {
    const filter = this.#filter(criteria);
    return this.#prof(
      () => this.#descr("countDocuments", filter),
      () => this.#model.countDocuments(filter, this.#sessionOptions()),
    );
  }

  /**
   * `COUNT(DISTINCT …)` en agrégation — `$group` puis `$count`, donc la
   * déduplication reste dans le serveur. `Model.distinct()` aurait rapatrié
   * toutes les valeurs pour n'en mesurer que la longueur.
   *
   * `{$ne: null}` écarte à la fois la valeur nulle et le champ absent, ce qui
   * aligne le résultat sur le `COUNT(DISTINCT col)` SQL — sans lui, les
   * documents sans valeur formeraient un groupe `null` compté comme une valeur.
   */
  async countDistinct(
    field: keyof T & string,
    criteria?: Criteria<T>,
  ): Promise<number> {
    const filter = this.#filter(criteria);
    const path = this.#resolveField(field);
    return this.#prof(
      () => this.#descr("countDistinct", filter),
      async () => {
        // DEUX `$match` successifs, jamais un objet fusionné : le critère peut
        // déjà porter une condition sur CE champ (`countDistinct("user", {user:
        // "alice"})`), et `{...filter, [path]: …}` l'écraserait en silence — on
        // compterait alors tous les utilisateurs au lieu du seul demandé. Deux
        // étages se composent en ET sans se marcher dessus.
        const pipeline = [
          { $match: filter },
          { $match: { [path]: { $ne: null } } },
          { $group: { _id: `$${path}` } },
          { $count: "n" },
        ];
        const agg = this.#model.aggregate<{ n: number }>(pipeline);
        if (this.#session) {
          agg.session(this.#session);
        }
        const rows = await agg.exec();
        return rows[0]?.n ?? 0;
      },
    );
  }

  async exists(criteria: Criteria<T>): Promise<boolean> {
    const filter = this.#filter(criteria);
    return this.#prof(
      () => this.#descr("exists", filter),
      async () => {
        const q = this.#model.exists(filter);
        if (this.#session) {
          q.session(this.#session);
        }
        const doc = await q.exec();
        return doc !== null;
      },
    );
  }

  withTransaction(tx: ITransaction): IRepository<T> {
    return new MongooseRepository<T>(
      this.#model,
      this.#connector,
      tx.getNative<ClientSession>(),
      this.#referrers,
      this.#populateSelects,
    );
  }
}
