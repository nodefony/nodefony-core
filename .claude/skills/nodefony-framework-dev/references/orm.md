# ORM (orm-core/drizzle/mongoose) — référence complète (recettes + API + internals + gotchas)

> Chargé à la demande par `SKILL.md`. **1 concern = 1 fichier** : recettes copier-coller PUIS API publique + internals + gotchas du module. Vérité courante (édition en place, git = historique).

## ▸ Partie A — Recettes (copier-coller, usage)

> Chargé à la demande par `SKILL.md`. Drizzle = référence. Détail-journal = `git log`.

## Sommaire

- Définir une entité — `nodefony create entity` (app) · `defineEntity` + `@entities` (à la main)
- **Porter le schéma d'un logiciel existant** (WordPress, Dolibarr…) — méthode, mapping des types, limites dures
- Repository — contrat portable (`IRepository<T>`)
- Service CRUD — `AbstractCrudService<T, R>` (source de vérité métier)
- Transactions (1 tx = 1 ORM ; 2PC cross-ORM non garanti)
- Data plane ORM (Studio/IA)
- Gotchas ORM

---

## 5. ORM — Entity / Repository / Service CRUD

**Archi = Repository multi-ORM (pas Active Record)** — ADR-0003. `@nodefony/orm-core` = **lib pure**
(contrats + registres + base classes, JAMAIS un Module, jamais dans le manifeste `config.modules`). Les **drivers** sont
les Modules et s'auto-enregistrent dans `ormRegistry` à leur boot. **ORM par défaut = Drizzle** (SQL,
schema-as-code) ; Mongoose = NoSQL. Un nouvel adapter → **commencer par Drizzle**.
Contrats (core) : `IOrm` · `IEntity<S,M>` (+`IEntityRelation`) · `IRepository<T>` (+`Criteria<T>`/`FieldOperators`) · `ITransaction`.

### A. Définir une entité

**Dans une APPLICATION, c'est une COMMANDE — ne recopie pas ces templates à la main :**

```bash
nodefony create entity Article title:string tags:json published:bool author:ref:User
```

Elle pose la chaîne entière (description PORTABLE de la table — `defineTable`, déclinée au
démarrage pour le dialecte du connecteur ; native seulement avec `--dialect` —, ligne dérivée `RowOf`, schémas Zod
d'entrée, service CRUD, controller REST **et** WebSocket, tests) et câble l'`index.ts`
(`@entities([...])` créé s'il n'existe pas, `@controllers([...])` complété). Champs :
`nom:type[?][:index|:unique]` · `ref:<Entité>` · **non-null par défaut** — `!` est REFUSÉ
(il veut dire « unique » nulle part ailleurs ; une colonne est déjà obligatoire par défaut,
et l'unicité s'écrit `:unique`).

Deux gardes à connaître :

- **Une colonne `ref:` naît INDEXÉE** (sauf `:unique`, qui pose déjà un index). C'est par elle
  que passent le `?include=` et toute jointure écrite ensuite ; sans index chacune balaie la table.
  À ne pas confondre avec la contrainte d'intégrité : un `JOIN` n'exige **aucune** clé étrangère,
  il compare deux colonnes. La **FOREIGN KEY est émise EN PLUS**, dans le `CREATE TABLE` du DDL
  de développement (`DrizzleOrm.ts#DrizzleOrm.#buildCreateTable`) — donc sur une table NEUVE
  seulement : une base déjà créée ne la reçoit jamais (aucun `ALTER`), c'est le domaine des
  migrations.
- **Les noms d'entités du framework sont refusés** (`session`, `access_token`,
  `audit_event`…, casse et séparateurs ignorés) : le registre ORM est plat, une entité homonyme
  déposséderait celle d'un module et l'application ne démarrerait plus — sur un message parlant
  d'une colonne inconnue, jamais du doublon.
- **`User` fait EXCEPTION : l'entité appartient à l'application**, qui la déclare et porte ses
  migrations (`scaffold/reservedEntities.ts` la marque `appOwned`). L'enrichir est donc le geste
  normal — `nodefony create entity User department:string?` réécrit l'entité avec les colonnes du
  contrat plus les tiennes. Alternatives quand la donnée n'a pas sa place sur une table relue à
  chaque requête authentifiée : la colonne JSON `metadata`, ou une entité liée
  (`create entity Profile bio:text ref:User`). Une entité d'application à qui manque une colonne du
  contrat fait échouer le démarrage en nommant la colonne et son lecteur (`registerStores.ts`).

`drizzle-orm` est une dépendance **de l'application** (le code généré l'importe en direct) : le
gabarit `complete` la déclare, et `create entity` l'ajoute au `package.json` si elle manque.
Options utiles : `--id uuid7|uuid4|serial` · `--soft-delete` · `--no-controller` · `--module <nom>`
· `--dialect` · `--index "a,b"` / `--unique "a,b"` (répétables). Pour épouser une table qui EXISTE
déjà : `--table` · `--column-case snake` · `--id-name` (§ B — elles ne touchent que le SQL).
Design + alternatives rejetées : mémoire IA `core-dev/audits/create-entity-design-2026-07.md`.

**À la main** (module du framework, ou entité qu'on veut écrire soi-même). ⚠️ Le bloc ci-dessous
est une table NATIVE, liée à SQLite : pour une entité qui suit la base, écrire une description
`defineTable` (ce que produit `create entity`, cf §2.8). La forme native :

```typescript
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { defineEntity } from "@nodefony/orm-core";
import { Nodefony } from "nodefony";

export const articleTable = sqliteTable("articles", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => Nodefony.generateSortableId()), // uuid v7 : index compact
  title: text("title").notNull(),
  tags: text("tags", { mode: "json" }).$defaultFn(() => []), // JSON = mode:"json"
  authorId: text("authorId").notNull(),
  published: integer("published", { mode: "boolean" }).$defaultFn(() => false),
  createdAt: integer("createdAt", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export interface ArticleRow {
  id: string;
  title: string;
  tags: unknown;
  authorId: string;
  published: boolean;
  createdAt: Date;
}

/** Le `connector` n'est PAS figé ici : c'est une donnée de config. */
export const ArticleEntity = defineEntity({
  name: "Article",
  module: "blog",
  schema: articleTable,
  relations: [
    {
      type: "many-to-one",
      target: "User",
      field: "author",
      foreignKey: "authorId",
    },
  ],
});
```

Puis on la **déclare** au module — c'est ce qui l'enregistre :

```typescript
import { entities } from "@nodefony/orm-core";

@entities([ArticleEntity])            // ← résout l'ORM au boot (défaut : "default")
@controllers([ArticleController])
class Blog extends Module { … }
```

- ⚠️ **Défauts via `$defaultFn` (JS-level), JAMAIS `.default()` SQL** : le DDL dev est dérivé de
  `getTableConfig()` qui **n'émet pas** les `DEFAULT` → une colonne `NOT NULL` sans valeur casserait l'INSERT.
  Les **index** déclarés ne sortent pas non plus de ce DDL (drizzle-kit seul les lit).
- ⚠️ **`@entities` s'accroche à `onRegister`**, une phase AVANT le `connect()` des connecteurs (`onBoot`,
  qui crée les tables). C'est le décorateur qui s'en charge — ne le déplace jamais vers `onBoot`.
- 🚫 **N'utilise PAS le décorateur de classe `@entity({ connector, schema })`** : il fige le connecteur **à
  l'import**, alors que l'ORM est une donnée de **configuration**. Zéro usage en production, et pour cause.
- **Schéma ou existence dépendant du RUNTIME** (table fabriquée à partir du dialecte, introspection,
  import massif) → là seulement, `entityRegistry.register(desc)` impératif, **avant** `orm.connect()`.
  C'est de la plomberie de module ORM, pas la voie d'un utilisateur.

### B. Porter le schéma d'un LOGICIEL EXISTANT (WordPress, Dolibarr, Redmine…)

> Exercice vérifié sur **WordPress core** (12 tables, 94 colonnes) porté dans un module d'app :
> 12/12 générées, typecheck 0, tables créées, CRUD REST **et** socket, 48 tests générés verts.
> Il a fait sortir **3 bugs** du scaffold — refais la méthode, pas l'improvisation.

**Décide d'abord de ce que tu fais — les deux cas n'ont PAS la même réponse :**

<!-- prettier-ignore -->
| Objectif | Voie |
| --- | --- |
| **Lire la base EXISTANTE** du logiciel (mêmes tables, mêmes colonnes) | ✅ `create entity` **avec les trois options de nommage** (`--table`, `--column-case snake`, `--id-name`) — elles ne touchent QUE le SQL. Il reste des formes non exprimables (PK composite, index préfixés MySQL) : celles-là s'écrivent à la main dans la table générée, c'est du Drizzle natif. |
| **Re-modéliser** le domaine dans une base NEUVE (reprendre la structure) | ✅ `create entity` — c'est le cas courant (réécriture, migration, prototypage). |

**Les trois options de nommage** (elles n'existent que pour ce cas — une entité neuve n'a
aucune raison d'y toucher, leurs défauts reproduisent le comportement historique) :

| Option                | Effet                                         | Ce qui NE change PAS                     |
| --------------------- | --------------------------------------------- | ---------------------------------------- |
| `--table wp_posts`    | nom SQL littéral au lieu du pluriel (`posts`) | la route REST (`/api/posts`), le fichier |
| `--column-case snake` | colonne `post_author`, propriété `postAuthor` | le service, le controller, les tests     |
| `--id-name ID`        | clé primaire `ID`, propriété toujours `id`    | le tri par défaut, `findById`            |

L'invariant : **la COLONNE change, la PROPRIÉTÉ jamais.** Drizzle porte nativement la
dissociation — le premier argument d'un constructeur de colonne EST le nom SQL. Faire suivre le
TypeScript aurait transformé un réglage de nommage en refonte de la chaîne générée. Le nom
d'index suit la casse des colonnes (c'est un objet SQL) ; les colonnes qu'il vise restent
nommées côté Drizzle (`t.postAuthor`).

Dimensionnement, si tu te demandes pourquoi deux options globales et pas un mapping par champ :
sur les **134 renommages** qu'exige le schéma d'Umami, **115 sont le passage mécanique au
`snake_case` et 18 sont la clé primaire**. Un seul est arbitraire — il s'édite à la main.

**Méthode (le cas ✅) — 4 étapes :**

1. **Extraire le schéma À LA SOURCE**, jamais de mémoire : le fichier de création de tables du
   projet, en RAW (`raw.githubusercontent.com/...`, proxy `r.jina.ai` si besoin). Pour WordPress :
   `wp-admin/includes/schema.php`. Relève, table par table : colonnes, types, NULL, défauts, clés,
   et les **relations implicites** (beaucoup de logiciels PHP n'ont AUCUNE contrainte de clé étrangère).
2. **Connecteur DÉDIÉ** dans `nodefony.config.ts` — une base tierce ne se mélange pas à celle de l'app,
   et ça évite la collision de noms d'entités (`Post` de WP vs `Post` de l'app) :
   ```typescript
   use("@nodefony/drizzle", {
     connectors: {
       default: { dialect: "sqlite" },
       wordpress: { dialect: "sqlite", filename: "var/databases/wordpress.db" },
     },
   });
   ```
3. **Générer dans l'ordre des dépendances** (les entités RÉFÉRENCÉES d'abord : `User` avant `Post`),
   avec `--connector`, `--module`, `--id serial` (les logiciels legacy ont des PK auto-incrémentées)
   et souvent `--no-timestamps` (ils gèrent leurs propres dates). Une entité par ligne, dans un script :
   ```bash
   M="--module @app/blog --connector wordpress --id serial --no-timestamps"
   # Pour LIRE la base de WordPress, ajoute le nommage physique (--table par entité) :
   N="--column-case snake --id-name ID"
   nodefony create entity User $M $N --table wp_users  --route /api/wp/users userLogin:string(60) …
   nodefony create entity Post $M $N --table wp_posts  --route /api/wp/posts postAuthor:ref:User …
   ```
   ⚠️ **`--route` obligatoire** si l'app a déjà une entité du même nom : deux controllers sur
   `/api/posts` = collision de routes.
4. **Valider la chaîne, dans cet ordre** : `npm run typecheck` → `npm run build` → boot →
   **vérifier que les tables sont dans la BONNE base** (`sqlite_master`) → CRUD réel (201/404/422) →
   les tests générés.

**Correspondance des types (SQL → vocabulaire Nodefony) :**

<!-- prettier-ignore -->
| SQL du logiciel | Champ Nodefony | Remarque |
| --- | --- | --- |
| `varchar(n)` | `string(n)` | la longueur se DÉCLARE ; sans elle, retombe sur 255 (sqlite : toujours `text`) |
| `char(n)` | `char(n)` | longueur obligatoire — un `char(1)` implicite ne serait jamais l'intention |
| `text`, `longtext`, `mediumtext` | `text` | les 4 tailles MySQL s'écrasent en un seul type |
| `int`, `tinyint`, `smallint` | `int` |  |
| `bigint(20) unsigned` | `int` | ⚠️ **> 2^53 casse en JS** — au-delà, garder l'id en `string` |
| `float`, `double` | `float` |  |
| `decimal(p,s)` (monétaire) | `decimal(p,s)` | précision EXACTE, transite en chaîne — un flottant la perdrait |
| `tinyint(1)`, booléen en `varchar('Y')` | `bool` | un booléen stocké en varchar (`'yes'`/`'1'`) reste un `string` |
| `datetime`, `timestamp` | `date` | ⚠️ défaut `'0000-00-00 00:00:00'` : **illégal** ailleurs — ne pas reprendre |
| `json`, PHP sérialisé | `json` / `text` | du PHP sérialisé n'est PAS du JSON → `text` |
| FK implicite (`post_author` → `users.ID`) | `ref:User` | pose le type, l'index ET la contrainte (`restrict`, ou `set null` si `?`) |

**Ce qui NE PASSE PAS (limites dures — dis-le, ne bricole pas) :**

- **PK composite** (`term_relationships (object_id, term_taxonomy_id)`) : non exprimable → le scaffold pose
  un `id` en plus. Si la PK composite est structurante, écris la table à la main
  (`primaryKey({ columns: [...] })` de Drizzle).
- **Index préfixés** (`meta_key(191)`, spécifique MySQL) : le kit portable ne les exprime pas — générer
  l'entité avec `--dialect mysql` (table Drizzle native) et l'ajouter à la main. Les index **composites** et les **UNIQUE composites**, eux,
  se déclarent : `--index "termId,taxonomy"` et `--unique "a,b"`, répétables — un par index.
- **Nom de colonne arbitraire** (celui que ni la casse ni la clé primaire n'expliquent — 1 sur 134 chez
  Umami) : `column: "<nom>"` sur la colonne de la description générée — la propriété ne change pas, le
  reste du code n'en dépend pas.
- **Validation Zod plus stricte que le legacy** : un `string` non-null exige `min(1)` — or ces bases mettent
  des chaînes vides partout (défaut `''`). Soit tu marques le champ `?` (nullable), soit tu assouplis le
  schéma généré. **Le 422 qui te le dit est un service, pas une panne.**
- **Dénormalisation maintenue par l'appli** (`comment_count`, `count`) : écrire dans la base sans passer par
  la logique du logiciel **désynchronise** ces compteurs.

**Pièges vécus (corrigés, mais à connaître) :**

- Le **connecteur se déclare sur l'ENTITÉ** (`defineEntity({ connector: "wordpress" })`) — `--connector` le fait.
  Sans ça, les tables naissent dans la base de l'app pendant que le service les cherche ailleurs, **en silence**.
- Un module cible déclare ses briques en `peerDependencies: "*"` — c'est l'**app** qui les installe.
- Générer dans un module ≠ dans l'app : `--module @app/<nom>` (nom **npm**, pas le dossier).

### C. Repository — contrat portable (`IRepository<T>`)

```typescript
const repo = orm.getRepository<ArticleRow>("Article");
await repo.find(
  { published: true, createdAt: { $gte: cutoff } }, // Criteria<T> typé + opérateurs riches
  {
    relations: ["author"],
    order: [["createdAt", "DESC"]],
    limit: 20,
    offset: 0,
  },
); // RepositoryReadOptions
await repo.findOne({ id });
await repo.exists({ id }); // → boolean (SELECT 1 LIMIT 1 ; ≪ findOne!=null / count>0)
await repo.create({ title: "x", authorId }); // → entité persistée (id/défauts générés)
await repo.createMany([{ title: "a" }, { title: "b" }]); // → T[] (1 INSERT ; [] = no-op)
await repo.upsert({ slug }, { title }, { createdAt: now }); // insert|update ATOMIQUE (ON CONFLICT / findOneAndUpdate upsert ; insertOnly posé qu'à la création)
await repo.updateOne({ id }, { published: true }); // → entité|null (atomique ; pas de `update` unique)
await repo.increment({ id }, { hits: 1, credits: -5 }); // → T|null ($inc / SET f=f+? ; pas de read-modify-write)
await repo.delete({ id }); // → number supprimé (masse)
await repo.deleteOne({ id }); // → boolean (AU PLUS une, atomique)
await repo.findOneAndDelete({ id }); // → T|null (pop atomique : claim-and-remove)
await repo.count({ published: true });
```

- **Opérateurs riches** (`FieldOperators`, combinés en AND) : `$eq $ne $gt $gte $lt $lte $in $nin $like`
  (`$like` = SQL `%`/`_`). `{ age: { $gte: 18, $lt: 65 } }`. Échappatoire : `OrmCriteria` (`Record<string,unknown>`).
- **Eager-load** = `options.relations` (assos **déclarées** dans `@entity`). Jointure arbitraire →
  trappe native `orm.getNativeConnection<C>()` (SQL/commandes brutes — anti-blocage).
- Tout est **bindé/paramétré** (jamais de concat de valeurs).

### D. Service CRUD — `AbstractCrudService<T, R>` (la source de vérité métier)

```typescript
import { AbstractCrudService, type ServiceWiring } from "@nodefony/orm-core";
import { injectable, Inject } from "nodefony";

@injectable() // token = la CLASSE ; scope "singleton" par défaut
// ⚠️ `singleton: true` N'EXISTE PAS dans `InjectableOptions` (= `{ name?, scope? }`) :
// il était accepté et IGNORÉ en silence. Le seul réglage utile ici = `scope: "transient"`.
export class ArticleService extends AbstractCrudService<
  ArticleRow,
  IArticleRepository
> {
  constructor(
    @Inject("repository.article") repository: IArticleRepository,
    ...wiring: ServiceWiring
  ) {
    super("articles", repository, ...wiring); // ServiceWiring = [container?, nc?, options?] forwardé (fin du tunneling)
  }
  // hérité : find/findOne/findById/count (délégation pure, hot path) · create/update/delete (hooks + events)
  // override les hooks template-method pour le métier :
  protected override async beforeCreate(data: Partial<ArticleRow>) {
    return { ...data, title: data.title?.trim() };
  }
  // events émis si mutation effective : "onCreated"(entity) / "onUpdated"(entity) / "onDeleted"(criteria, count)
}
```

- **Singleton stateless LÉGITIME** : l'état par requête (user/tenant/tx) vit dans `Context`/ALS, **jamais**
  un champ du service. Service = transport-agnostique → REST/WS/GraphQL/CLI = adaptateurs minces qui l'appellent.
- `findById(id)` suppose **PK `id` string** (override sinon). 2ᵉ générique `R` = garde les finders métier
  (ex. `UserService extends AbstractCrudService<IUser, IUserRepository>`, `super("users", repository, ...wiring)`).
- **DI** : `@Inject("repository.<entity>")` (le binding repo↔ORM est fait par l'adapter) — JAMAIS l'ORM en dur.
  `@repository(name, {entity, connector?})` = tag pur lien repo↔entity.

### E. Transactions (une tx = un ORM ; 2PC cross-ORM NON garanti)

```typescript
await orm.transaction(async (tx) => {
  const txRepo = repo.withTransaction(tx);        // vue liée à la tx (résout « repo non tx-aware »)
  await txRepo.create({ ... }); await txRepo.updateOne({ id }, { ... });
});                                                // commit auto au retour, rollback si throw
```

### F. Data plane ORM (Studio/IA)

`describeEntity(name)` (surchargé par Drizzle via `getTableConfig`) alimente le graphe canonique
(`buildOrmGraph` → ERD React Flow + contexte IA + DBML). Monté par le module driver
(`registerOrmAdminApi(broker)` en `onKernelBoot`, idempotent) → `/nodefony/orm/api/{orms,entities,entity/{name},graph,counts,connection/health,flow,export/{format}}`.

**3 sondes ORM, ne pas confondre** (patron sondes+hub) :

- **profiler par-requête** (`RequestContext.queries`, debug bar) : SQL de CHAQUE requête tracée, dev-only, **coût nul hors requête tracée** (buffer ALS absent).
- **santé** (`connection/health` + canal `nodefony:orm:health`) : état/ping/latence-fenêtre/erreurs/reconnexions + sonde profonde `IOrm.probe()` (storage PRAGMA / pool). Générique (`buildConnectionHealth` itère `ormRegistry`, ping+probe), **émet une requête** (ping).
- **flux** (`flow` + canal `nodefony:orm:flow`, `queryFlowMonitor`) : DÉBIT (queries/s) + latence moy/EWMA + requêtes lentes. **Process-wide, indépendant de l'ALS**, **OFF par défaut** (gaté par le driver : `setEnabled(env!==production)`, override `NF_ORM_FLOW`). Lazy, ring slow borné 20, `toSQL()` **seulement sur le chemin lent**. **Per-connecteur** : `Map<connecteur>` (clé = nom registre, pas vendor) → le repo passe son `connector` au tap. Débit/s **dérivé** (delta `total`/`ts`), **0 persistance** (RAM, reset au restart — une sonde n'écrit jamais dans la base qu'elle observe). Câblé : **Drizzle** seul (Mongoose = TODO middleware). Ticker realtime = `createBrokerTicker` générique (réutilisé santé+flux).
- **lean cluster** (`buildOrmLeanHealth()` orm-core) : agrégat **per-instance** de TOUS les connecteurs (registre + `queryFlowMonitor` + `connectionMonitor`) → `IOrmLeanHealth` (`connectors/connected/queryTotal/slowTotal/errorTotal/reconnectTotal/maxEwmaMs`). **0 ping / 0 toSQL**, O(N connecteurs). Branché dans le report de sonde cluster via le **seam core** `setOrmHealthProvider(buildOrmLeanHealth)` (driver Drizzle au boot) → **`framework` n'importe PAS `orm-core`**. Lu par `buildOwnHealth` (`IRealtimeHealth.orm`), agrégé pod dans `mergeClusterHealth.totals.orm`. Cf RETEX §11 + [[project_cluster_drilldown_kit]].
- **rich @pid (drill cluster)** : diagnostic ORM COMPLET d'UN worker EXACT (`{ health: buildConnectionHealth(), flow: buildOrmFlow() }`) pour la page `/nodefony/orm/<pid>` en cluster. **Calqué `nodefony:supervision@<pid>`** (voie B1 : enrichir le colis broadcast, pas un 2ᵉ flux). Pièces : (1) **facette d'enrich** `ClusterProbeFacet` (`"process"|"orm"`, défaut process) sur `IClusterProbeCtl`/`IClusterProbeEnrich` (core) → 2 drills indépendants, « on paie ce qu'on regarde » par sonde ; (2) **seam core** `setOrmRichProvider(async ()=>blob)`/`readOrmRich()` (driver Drizzle, **async** car `connection/health` ping) — opaque côté core/framework ; (3) `ClusterProbeClient` : facette `"orm"` → **ticker de cache async** `#startOrmRich` (le report sync joint `payload.ormRich`, absent hors drill) ; (4) studio `nodefony:orm:rich@<pid>` = **canal combiné** (1 canal = 1 enrich = **pas de ref-count**, le hub dédoublonne par nom) → local broker ticker si `pid===process.pid`, sinon `createClusterOrmTicker` (`requestEnrich(pid,true,"orm")` au sub, `false` au dispose). Prouvé e2e cross-process (`cluster-orm-rich-e2e.mjs`). Cf RETEX §11 + [[project_cluster_drilldown_kit]].

### Gotchas ORM

- **`Entity` ne s'auto-register PAS au ctor** (init des champs de la sous-classe APRÈS `super()` → `name`/`orm`
  seraient `undefined`). Auto-register = job du décorateur `@entity` (métadonnée de classe). Sans déco → `entity.register()` explicite.
- **`@entity` OU `register()`, jamais les deux** (registre throw sur doublon `name+orm`). Tests décorateurs → `unregister` (scopé à l'orm) en `afterEach`.
- **orm-core = décorateurs SANS reflect-metadata** (WeakMap maison) → 0 dep runtime ; diverge du DI core/framework (eux ont besoin de reflect).
- `Orm.connect()` = template method → surcharger `onConnect()`, pas `connect()` (sinon `onOrmReady` plus émis).
- `localKey`/`targetKey` figés à `"id"` (entité référencée DOIT avoir PK `id`). FK : one-to-many `<source>Id` sur target ; many/one-to-one `<target>Id` sur source.
- Réfs détail : `@nodefony/orm-core/{CLAUDE,MEMORY}.md`, `@nodefony/drizzle/{CLAUDE,MEMORY}.md`, ADR-0003, mémoires `project_p7_4_kit`/`project_crud_pattern_decision`/`project_orm_default_positioning`.

## ▸ Partie B — API, internals & gotchas

> **Périmètre** : surface d'API publique + internals + gotchas ORM. Autosuffisant pour coder
> l'ORM Nodefony depuis le npm dist seul (sans le source du monorepo).
> **Ne PAS dupliquer** `references/orm.md` (recettes d'usage entity/repo/CRUD/tx pas-à-pas) —
> ici = **signatures, contrats, mécanique interne, pièges**. Ancrages `fichier:ligne` vérifiés au source.

## Sommaire

- [1. Purpose](#1-purpose)
- [2. API publique](#2-api-publique)
  - [2.1 Contrats core (`@nodefony/orm-core`)](#21-contrats-core-nodefonyorm-core)
  - [2.2 Classes de base + registres](#22-classes-de-base--registres)
  - [2.3 `AbstractCrudService<T, R>`](#23-abstractcrudservicet-r)
  - [2.4 Décorateurs `@entity` / `@repository`](#24-décorateurs-entity--repository)
  - [2.5 Adapter Drizzle (référence / défaut SQL)](#25-adapter-drizzle-référence--défaut-sql)
  - [2.6 Adapter Mongoose (NoSQL)](#26-adapter-mongoose-nosql)
  - [2.7 Data plane ORM (`describeConnection`, graphe, sondes)](#27-data-plane-orm-describeconnection-graphe-sondes)
  - [2.8 Multi-dialecte (`connector.dialect`)](#28-multi-dialecte-connectordialect)
- [3. Internals](#3-internals)
- [4. Gotchas spécifiques ORM](#4-gotchas-spécifiques-orm)

---

## 1. Purpose

Abstraction **Repository multi-ORM** (PAS Active Record — ADR-0003). Trois packages :

- **`@nodefony/orm-core`** : **lib pure** (contrats `IOrm`/`IEntity`/`IRepository`/`ITransaction`,
  registres singletons, classes de base, `AbstractCrudService`, data plane ORM). **Jamais un Module**,
  jamais dans le manifeste `config.modules` ; n'importe **aucun** driver, ni http/framework (inversion
  de dép stricte). `peerDep: nodefony`.
- **`@nodefony/drizzle`** : adapter SQL **type-safe-first**, **ORM par défaut**. Module bootable
  (`Drizzle extends Module`). Driver `better-sqlite3` (défaut), `pg`/`mysql2` en `optionalDependencies`.
- **`@nodefony/mongoose`** : adapter NoSQL documentaire. Module bootable **opt-in** (`critical = false`).

Les **drivers** sont les Modules ; ils s'auto-enregistrent dans `ormRegistry` à leur boot. Le core ne
connaît plus l'ORM. Valeur de l'abstraction = **swap d'ORM** (un nouvel adapter → commencer par Drizzle).

---

## 2. API publique

### 2.1 Contrats core (`@nodefony/orm-core`)

**`IOrm`** — instance ORM (1 par connexion logique), enregistrée dans `OrmRegistry` sous un nom unique.
`orm-core/nodefony/interfaces/IOrm.ts#IOrm`

<!-- prettier-ignore -->
| Membre | Signature | Ancrage |
| --- | --- | --- |
| `name` | `readonly string` (clé `OrmRegistry.get`) | `IOrm.ts#IOrm` |
| `connect` | `(): Promise<void>` — ouvre + compile les entités | `IOrm.ts#IOrm.connect` |
| `disconnect` | `(): Promise<void>` | `IOrm.ts#IOrm.disconnect` |
| `isConnected` | `(): boolean` | `IOrm.ts#IOrm.isConnected` |
| `getRepository<T>` | `(name): IRepository<T>` — throw si entité inconnue | `IOrm.ts#IOrm.getRepository` |
| `transaction<R>` | `(work: (tx) => Promise<R>): Promise<R>` — commit si résolu, rollback si rejeté | `IOrm.ts#IOrm.transaction` |
| `getNativeConnection<C>` | `(): C` — **trappe SQL/commandes brutes** (anti-blocage requêtes non couvertes) | `IOrm.ts#IOrm.getNativeConnection` |
| `describeEntity?` | `(name): IColumnInfo[]` — colonnes normalisées (graphe/ERD/IA) | `IOrm.ts#IOrm.describeEntity` |
| `describeConnection?` | `(): IConnectionInfo` — driver + cible **sans credential** | `IOrm.ts#IOrm.describeConnection` |
| `ping?` | `(): Promise<void>` — round-trip réel (`SELECT 1` / `admin().ping`), **rejette** si injoignable | `IOrm.ts#IOrm.ping` |
| `probe?` | `(): Promise<IOrmProbe>` — sonde profonde (storage/pool), best-effort (jamais throw) | `IOrm.ts#IOrm.probe` |

**`IRepository<T>`** — CRUD portable. `orm-core/nodefony/interfaces/IRepository.ts#UpdateData`

<!-- prettier-ignore -->
| Méthode | Signature | Ancrage |
| --- | --- | --- |
| `find` | `(criteria?, options?: RepositoryReadOptions): Promise<T[]>` | `IRepository.ts#IRepository.find` |
| `findOne` | `(criteria, options?): Promise<T \| null>` | `IRepository.ts#IRepository.findOne` |
| `exists` | `(criteria): Promise<boolean>` — `SELECT 1 … LIMIT 1` / `exists` (préférer à `findOne!=null` / `count>0`) | `IRepository.ts#IRepository.updateOne` |
| `create` | `(data: Partial<T>): Promise<T>` (id/défauts générés) | `IRepository.ts#IRepository.create` |
| `createMany` | `(data[]): Promise<T[]>` — 1 `INSERT … VALUES (…),(…)` / `insertMany` ; `[]` = no-op | `IRepository.ts#IRepository.createMany` |
| `upsert` | `(criteria, update, insertOnly?): Promise<T>` — insert\|update **atomique** (`ON CONFLICT DO UPDATE` / `findOneAndUpdate({upsert})`) ; `insertOnly` posé qu'à la création | `IRepository.ts#IRepository.upsert` |
| `updateOne` | `(criteria, data): Promise<T \| null>` — **atomique** (`UPDATE … RETURNING` / `findOneAndUpdate`) | `IRepository.ts#Criteria` |
| `updateMany` | `(criteria, data): Promise<number>` — masse | `IRepository.ts#IRepository.updateMany` |
| `increment` | `(criteria, changes): Promise<T \| null>` — `SET f=f+?` / `$inc` (atomique, sans read-modify-write ; delta<0 décrémente) | `IRepository.ts#IRepository` |
| `delete` | `(criteria): Promise<number>` — masse | `IRepository.ts#IRepository.delete` |
| `deleteOne` | `(criteria): Promise<boolean>` — AU PLUS une, atomique | `IRepository.ts#IRepository.deleteOne` |
| `findOneAndDelete` | `(criteria): Promise<T \| null>` — pop atomique (`DELETE … RETURNING` / `findOneAndDelete`) | `IRepository.ts#IRepository.findOneAndDelete` |
| `count` | `(criteria?): Promise<number>` | `IRepository.ts#IRepository.count` |
| `withTransaction` | `(tx: ITransaction): IRepository<T>` — **vue liée à la tx** (résout « repo non tx-aware », ADR-0003 #4) | `IRepository.ts#IRepository.withTransaction` |

> ⚠️ **VÉRITÉ COURANTE** : l'API d'écriture est `updateOne` + `updateMany` (pas un `update` unique —
> les MEMORY/recipes qui écrivent `repo.update(...)` sont **périmés**). `updateOne` est **atomique**
> (une seule requête) : jamais `UPDATE` puis relecture séparée — la relecture renverrait `null` à tort
> dès que le critère porte sur un champ modifié.

> 🧭 **Contrat = intersection portable MINIMALE** (SQL∩NoSQL). On n'ajoute un verbe que s'il est
> (a) portable partout ET (b) supprime un anti-pattern / footgun perf : `exists` (tue le
> `findOne`-pour-tester), `upsert` + `createMany` (tuent le SELECT-puis-écrire / les N round-trips),
> `increment` (compteur atomique sans read-modify-write). **HORS contrat** (non portable → trappe
> `getNativeConnection()` ou module dédié) : agrégats / `GROUP BY` / joins / fenêtrage / full-text, et la
> **recherche vectorielle** (phase 12, `@nodefony/ai`). Ne PAS faire de `IRepository` un Prisma : la portabilité
> « swap d'ORM » EST la valeur. Verbes à forme d'API encore non tranchée (donc absents) : `findPage`
> (curseur keyset), `upsertMany` (bulk), `stream` (curseur ; bloqué par le driver SYNC better-sqlite3).

**Critères** (`IRepository.ts`) — `Criteria<T>` = `{ [K in keyof T]?: FieldCriteria<T[K]> } & OrmCriteria` :
typé par champ (`{ email }` doit être `string` si `T.email` l'est) **+** échappatoire `OrmCriteria`
(`Record<string,unknown>`, `IRepository.ts#OrmCriteria`). `FieldCriteria<V>` = valeur nue (égalité) **ou**
`FieldOperators<V>` (`IRepository.ts#FieldOperators.$null`). **Opérateurs riches** `$`-préfixés (combinés en `AND` sur un
même champ) : `$eq $ne $gt $gte $lt $lte $in $nin $like` (`$like` = SQL `%`/`_`) — `IRepository.ts#FieldOperators.$like`.
Sous-ensemble = intersection portable des 3 ORM. `RepositoryReadOptions` = `{ relations?, limit?,
offset?, order?: Array<[string,"ASC"|"DESC"]> }` (`IRepository.ts#RepositoryReadOptions`) — `relations` = eager-load des
assos **déclarées** dans `@entity`.

**`IEntity<S, M>`** — `orm-core/nodefony/interfaces/IEntity.ts#IEntityIndex`. Champs : `name` (clé logique),
`orm` (nom du connecteur cible), `schema: S` (forme libre, propre au driver), `model?: M` (compilé
**après** connexion), `relations?: IEntityRelation[]`. Deux axes de regroupement Studio/ERD :
`module?` (propriétaire, `IEntity.ts#IEntity.module`) **distinct de** `domain?` (classification fonctionnelle,
`IEntity.ts#IEntity.domain` — pour une grosse base : grouper/filtrer N tables d'un même module). `timestamps?:
boolean` (`IEntity.ts#IEntity.domain`) : Mongoose l'applique (`timestamps:true`) ; Drizzle (schema-as-code) → **sans
effet** (colonnes explicites). `IEntityRelation` (`IEntity.ts#IEntityRelation`) : `type` (`one-to-one|one-to-many|
many-to-one|many-to-many`), `target`, `field`, `foreignKey?` (omise → dérivée camelCase `<entité>Id`).

**`ITransaction`** — `orm-core/nodefony/interfaces/ITransaction.ts#ITransaction` : `commit()`, `rollback()`,
`savepoint(name)`, `rollbackTo(name)`, `getNative<C>()`. **2PC cross-ORM NON garanti** (1 tx = 1 ORM).
`afterCommit?(cb)` (optionnel au contrat, porté par Drizzle et Mongoose) : rappel synchrone exécuté
APRÈS validation, jamais à l'annulation — boîte d'envoi transactionnelle (un message ne part que si
l'écriture est durable). Règle unique `runAfterCommit` (orm-core) ; un consommateur qui en dépend
refuse nommément un adaptateur qui ne le porte pas.
Savepoints driver-dépendants (no-op possible : Mongo).

### 2.2 Classes de base + registres

**`Orm` abstract extends Service** — `orm-core/nodefony/src/Orm.ts#Orm`. **S'auto-register au ctor**
(`ormRegistry.register(this.name, this)`, `Orm.ts#Orm` — possible car `name` arrive de `Service`, dispo
tôt). `connect()` = **template method** (`Orm.ts#Orm.connect`) → appelle l'abstrait `onConnect()` (`Orm.ts#Orm.onConnect`)
puis `fire("onOrmReady", this)` (`Orm.ts#Orm.#lostPending`). Abstraits à implémenter : `onConnect`, `disconnect`
(`Orm.ts#Orm.disconnect`), `isConnected` (`Orm.ts#Orm.isConnected`), `getRepository` (`Orm.ts#Orm.getRepository`), `transaction` (`Orm.ts#Orm.transaction`), `getNativeConnection`
. `describeEntity` par défaut renvoie `[]` (`Orm.ts#Orm.describeEntity`, relations seules) → surchargé par
l'adapter.

**`Entity` abstract** — `orm-core/nodefony/src/Entity.ts#Entity`. Abstraits : `name` (`orm-core/nodefony/src/Entity.ts#Entity.name`), `orm` (`orm-core/nodefony/src/Entity.ts#Entity.connector`),
`getSchema(): S` (`orm-core/nodefony/src/Entity.ts#Entity.getSchema`) ; getter `schema` délègue à `getSchema()` (`orm-core/nodefony/src/Entity.ts#Entity.getSchema`). **`register()` explicite**
(`Entity.ts#Entity.register` → `entityRegistry.register(this)`) — **PAS** auto au ctor (cf §4).

**`OrmRegistry`** + singleton `ormRegistry` — `orm-core/nodefony/src/OrmRegistry.ts#OrmRegistry`.
`register(name, orm)` (doublon → **throw**, `orm-core/nodefony/src/OrmRegistry.ts#OrmRegistry.register`/`orm-core/nodefony/src/OrmRegistry.ts#OrmRegistry.register`), `get(name)` (`orm-core/nodefony/src/OrmRegistry.ts#OrmRegistry.get`), `has` (`orm-core/nodefony/src/OrmRegistry.ts#OrmRegistry.has`), `list()`
, `unregister`. Map lazy (rien alloué tant qu'aucun ORM).

**`EntityRegistry`** + singleton `entityRegistry` — `orm-core/nodefony/src/EntityRegistry.ts#EntityRegistry` / `orm-core/nodefony/src/EntityRegistry.ts#entityRegistry`.
`Object.create(null)` lazy, indexé `entities[name][connector]`. `register(entity)` (`orm-core/nodefony/src/EntityRegistry.ts#EntityRegistry.register`), `get(name, connector?)`
: **ambigu → throw** si `orm` omis et l'entité existe pour plusieurs ORM ; `has`, `unregister`.

### 2.3 `AbstractCrudService<T, R>`

`orm-core/nodefony/src/AbstractCrudService.ts#AbstractCrudService` — **extends Service** (abstract). Socle CRUD générique :
service = **source de vérité métier**, REST/WS/GraphQL/CLI = adaptateurs minces. `R extends IRepository<T>`
(2ᵉ générique) conserve les finders métier de la sous-classe.

- **Ctor** `(name, repository: R, ...wiring: ServiceWiring)` — `ServiceWiring` = tuple
  `[container?, nc?, options?]` capté en rest-param et forwardé `super(name, ...wiring)` (fin du tunneling
  des 3 args de câblage). Exporté depuis `@nodefony/orm-core`.
- **Lectures = délégation pure** (hot path, 0 hook/event) : `find`, `findOne`,
  `findById(id, options?)` ( — suppose **PK `id` string**, override sinon), `count`.
- **Mutations = hooks template-method + events** (event émis **seulement si mutation effective**) :
  - `create(data)` : `beforeCreate` → persist → `afterCreate` → `fire("onCreated", entity)`.
  - `updateOne(criteria, data)` : `beforeUpdate` → `repository.updateOne` → `afterUpdate` →
    `fire("onUpdated", updated)` — **pas d'event si `null`**. ⚠️ **`updateMany` n'est PAS
    exposée** sur le service (primitive niveau repository ; à remonter quand un usage métier la réclame).
  - `delete(criteria)` : `beforeDelete` → `repository.delete` → `afterDelete` →
    `fire("onDeleted", criteria, count)`.
- **Hooks protected no-op** (à surcharger) : `beforeCreate(data)→data`, `afterCreate(e)`,
  `beforeUpdate(crit,data)→data`, `afterUpdate(e)`, `beforeDelete(crit)`,
  `afterDelete(crit,n)`.
- **Singleton DI stateless LÉGITIME** : état par requête (user/tenant/tx) → `Context`/ALS, **jamais** un
  champ du service.

### 2.4 Décorateurs `@entity` / `@repository`

`orm-core/nodefony/src/decorators/`. **SANS reflect-metadata** (WeakMap maison `metadataStore.ts` →
0 dep runtime ; diverge volontairement du DI core/framework qui, lui, a besoin de reflect).

- **`@entity({ connector, name?, schema?, relations?, module?, domain?, timestamps? })`** (`entityDecorator.ts#entity`,
  class deco) : `name` défaut = nom de classe ; construit un descripteur `IEntity` **depuis les options**
  (0 instanciation) → `entityRegistry.register(descriptor)` **au chargement du module** + stocke
  la métadonnée. La classe décorée peut être **vide** (le descripteur vient des options).
- **`@repository(name, { entity, connector? })`** (class deco) : **tag pur** du lien repo↔entity, **AUCUN
  registre** (le binding DI est le job de l'adapter).
- Accesseurs métadonnée exportés : `getEntityMeta`/`hasEntityMeta`/`getRepositoryMeta`/`hasRepositoryMeta`.
- Helper critères exporté : `OPERATOR_KEYS` (`criteria.ts#OPERATOR_KEYS`), `isFieldOperators()` (`criteria.ts#isFieldOperators`),
  type `OperatorKey`.

### 2.5 Adapter Drizzle (référence / défaut SQL)

Exports : `DrizzleOrm`, `DrizzleRepository`, `DrizzleTransaction` (+ types `DrizzleOrmOptions`,
`DrizzleDb`, `DrizzleResolvedRelation`).

**`DrizzleOrm extends Orm`** — `drizzle/nodefony/src/orm-core/DrizzleOrm.ts#DrizzleOrm`. Schema-as-code
(`entity.schema` = description portable `defineTable` OU table native d'un dialecte, cf §2.8). DDL dérivé via `getTableConfig()`
(`DrizzleOrm.ts#DrizzleOrm.#createTableSQL`, dev/test ; **prod = `drizzle-kit`**). `getRepository(name)` (`DrizzleOrm.ts#DrizzleOrm.getRepository`) →
`new DrizzleRepository(db, table, relations, connector)` (`DrizzleOrm.ts#DrizzleOrm.getRepository`). `transaction` (`DrizzleOrm.ts#DrizzleOrm.transaction`) →
`new DrizzleTransaction(db, client)`. `getNativeConnection<DrizzleDb>()`.
`describeConnection()`. `get dialect`.

**`DrizzleRepository<T>`** (`DrizzleRepository.ts#IPreparedSelect.execute`, même dossier que l'ORM Drizzle). **Ctor**
`(db, table, relations, connector="default")` (`DrizzleRepository.ts#DrizzleRepository.constructor`). `#where(criteria)` traduit en `eq/and/gt/inArray/
like`. `#populate` = eager-load **manuel**, 1 requête `IN(...)` par relation. Sortie
= **cast `rows as T[]`** ( — schema-as-code : la ligne EST l'entité, pas de remap générique).
Verbes : `createMany`, `updateOne`, `upsert` (, `onConflictDoUpdate`+RETURNING),
`updateMany`, `increment` (, `SET f=f+?` + rowid LIMIT 1), `deleteOne`/`findOneAndDelete`
(, `DELETE … rowid LIMIT 1 RETURNING` — helper `#deleteOneReturning`), `exists` (,
`SELECT 1 LIMIT 1`), `withTransaction`.

**`DrizzleTransaction`** : `BEGIN`/`COMMIT`/`ROLLBACK` **manuels** sur la connexion (unique). `getNative()`
= le même `db` (1 connexion). savepoint = SQL brut.

### 2.6 Adapter Mongoose (NoSQL)

Exports : `MongooseOrm`, `MongooseRepository`, `MongooseTransaction`.

**`MongooseOrm extends Orm`** — `mongoose/nodefony/src/orm-core/MongooseOrm.ts#IIndexAudit.entity`. `onConnect()` (`mongoose/nodefony/src/orm-core/MongooseOrm.ts#MongooseOrm.onConnect`)
= `mongoose.createConnection(uri, options?)` (`mongoose/nodefony/src/orm-core/MongooseOrm.ts#MongooseOrm` — **connexion isolée**, PAS le singleton global →
multi-ORM) puis compile schémas/modèles depuis `entityRegistry` (`connection.model(...)`,
`entity.model = model`). `getRepository(name)` → `new MongooseRepository(model, this.name)`
. `getNativeConnection<C>()`. Sondes Studio : `ping` (, `admin().command({ping:1})`),
`probe` (, `serverStatus`→pool), `describeEntity` (, `schema.paths`, `_id`=PK),
`describeConnection` **sync** → `safeTarget()` strip `user:pass` de l'URI.

**`MongooseRepository<T>`** — `MongooseRepository.ts#IMongooseReferrer.path`. **Ctor** `(model, connector, session?)` (`MongooseRepository.ts#MongooseRepository`).
`id`→`_id` en critère, sortie `toObject({ virtuals:true })` (expose le virtuel `id` hex). `relations`→
`populate()`, `$like`→`$regex`. Verbes : `createMany` (, `insertMany`), `updateOne`,
`upsert` (, `findOneAndUpdate({upsert})` + `$setOnInsert`), `updateMany`, `increment`
(, `$inc`), `deleteOne`/`findOneAndDelete`, `exists` (, `Model.exists`),
`withTransaction`.

**`MongooseTransaction`** : wrap `ClientSession` (`session.withTransaction`, managé). savepoint/rollbackTo
= **no-op** (Mongo n'a pas de savepoints). **Transactions = replica set obligatoire** (standalone = pas de tx).

### 2.7 Data plane ORM (`describeConnection`, graphe, sondes)

Représentation canonique sérialisable (ORMs + entités + colonnes + relations) qui sert l'ERD Studio
(React Flow) **+** le contexte IA (text-to-SQL/RAG) **+** l'export. Fonctions (`orm-core/nodefony/src/`) :

<!-- prettier-ignore -->
| Fonction | Rôle | Ancrage |
| --- | --- | --- |
| `buildOrmGraph(ormFilter?)` | Lit `ormRegistry`+`entityRegistry` → `IOrmGraph` (nœuds/colonnes/relations) | `OrmAdminApi.ts#buildOrmGraph` |
| `buildConnectionHealth(connector?)` | État + **ping** + `probe()` (storage/pool) — **émet une requête** | `OrmAdminApi.ts#buildConnectionHealth` |
| `buildOrmFlow(filter?)` | Débit/latence/slow — lecture pure (**aucune requête émise**) | `OrmAdminApi.ts#buildOrmFlow` |
| `toDbml(graph)` / `toJsonSchema(graph)` | Export DBML / JSON Schema | `OrmAdminApi.ts#toJsonSchema` / `OrmAdminApi.ts#buildOrmFlow` |
| `createOrmAdminApi()` | `IAdminApi` (endpoints `orms`/`entities`/`entity/{name}`/`graph`/`connection/health`/`flow`/`export/{format}`, `?connector=` filtre) | `OrmAdminApi.ts#createOrmAdminApi` |
| `registerOrmAdminApi(registry)` | Monte `/nodefony/orm/api/*` (idempotent) | `OrmAdminApi.ts#createOrmAdminApi` |
| `wireOrmAdminPlane(kernel)` | Câblage GLOBAL factorisé (admin API + providers santé/flux) — appelé par chaque driver à `onKernelBoot` | `ormWiring.ts#wireOrmAdminPlane` |
| `buildOrmLeanHealth()` | Agrégat per-instance (0 ping/0 toSQL) pour la sonde cluster | `src/buildOrmLeanHealth.ts` |

orm-core étant une **lib pure**, le montage est déclenché par un **module driver** (`Drizzle`/`Mongoose`
`onKernelBoot` → `wireOrmAdminPlane`) ; lit les registres globaux → couvre **tous** les ORM.

> Taxonomie des **3 sondes** (profiler par-requête / santé / flux) + cluster drill : détaillée dans
> `references/orm.md` §F (ne pas redupliquer). Ici = signatures + ancrages.

### 2.8 Multi-dialecte (`connector.dialect`)

`connector.dialect` ∈ `"sqlite" | "postgres" | "mysql"` (défaut `sqlite`) + `url` (pg/mysql, porte
le secret → jamais loggée), schéma `drizzle/nodefony/config/config.ts` (`SqlDialect`). En pratique
l'app ne l'écrit pas : `NF_DATABASE_URL` → `defineDrizzleConfig` déduit dialecte + url.

`DrizzleOrm` est **dialect-aware** : `onConnect` route `#connectSqlite` / `#connectPostgres` /
`#connectMysql` (pilotes = peers OPTIONNELS, import paresseux, externalisés rolldown ; absent → NOMMÉ).
DDL partagé `#buildCreateTable` (le bon `getTableConfig` selon dialecte). `disconnect`/`ping`/
`describeConnection`/`describeEntity` routés.

**Portabilité = le kit de colonnes PUBLIC `defineTable`** (`drizzle/nodefony/entity/colKit*.ts`, ADR-0020) :
l'entité se décrit UNE fois en genres neutres (`string(n)`, `decimal(p,s)`, `uuid`, `enum`, `ref`…,
`colKit.spec.ts` sans import d'ORM) ; `.table(dialect)` rend la table du connecteur, résolue à la
connexion par `orm-core/entityTable.ts#dialectTableOf`. Les 8 entités du framework et toute entité
écrite par `create entity` suivent l'URL ; changer de base = `NF_DATABASE_URL` + `orm:generate` +
`orm:migrate` (les DONNÉES ne suivent pas : aucune commande ne les transfère). Montée Drizzle 1 : #685.

---

## 3. Internals

**Enregistrement des entités**

- `@entity` enregistre un **descripteur** (`IEntity`, 0 instanciation) dans `entityRegistry` **au
  chargement du module** (l'`import` exécute le décorateur). `DrizzleOrm.onConnect` / `MongooseOrm.onConnect`
  itèrent `entityRegistry` pour compiler tables (Drizzle) / modèles (Mongoose) **à la connexion**.
- **Binding ORM dynamique** (quand le nom de connecteur dépend de la config : User/token/session/webhook
  stores) → PAS d'`@entity` figé. Pattern : `createXEntity(orm)` + `registerXEntity(orm)` appelé **AVANT**
  `orm.connect()` (sinon la table/le modèle n'est pas compilé). C'est l'**approche B** des stores
  (security/idempotence) : `import type` du contrat + **PAS d'auto-register** → l'app câble explicitement.
- Collision inter-driver évitée par le **nom de connecteur** : Drizzle défaut = `"default"`, Mongoose
  défaut = `"nodefony"` → `entityRegistry[name][orm]` ne collisionne pas si les 2 cohabitent.

**Mapping row → entité**

- **Drizzle** : schema-as-code → la ligne EST l'entité, `DrizzleRepository` fait un **cast** `rows as T[]`
  (`DrizzleRepository.ts#DrizzleRepository.find`) — **aucun remap générique**.
- **Mongoose** : `toObject({ virtuals:true })` + `_id`→`id` (hex string).
- **Stores domaine** (User/token/session) : remap **manuel** ligne ↔ objet métier — ex.
  `DrizzleUserRepository.#toUser(row)` → `new BaseUser({...})` (`DrizzleUserRepository.ts#assertUserTableIsOwned`). **C'est ici
  que le danger « colonne oubliée → `undefined` » se joue** (cf §4), pas dans le repo générique.

**Résolution lazy du driver**

- Drizzle `#db`/`#tables` = `null` jusqu'à `onConnect` (`DrizzleOrm.ts#DrizzleOrm.onConnect`/`DrizzleOrm.ts#MysqlPoolInternals`), remis `null` à
  `disconnect` (`DrizzleOrm.ts#DrizzleOrm.disconnect`). `pg` chargé **lazily** (`await import("pg")` dans `#connectPostgres`, jamais
  au top-level : un déploiement SQLite n'a pas `pg`).
- Stores branchés (idempotence/token) prennent un **résolveur** `() => Db | null` (garde `isConnected()`)
  → tolère l'ordre de boot (framework résout le store à `onKernelBoot`, l'ORM connecte à `onBoot`) **et**
  le shutdown ; `null` → fail-soft (no-op gracieux au lieu de crash).

**Dialect-aware** : cf §2.8 — `onConnect` route par `connector.dialect`, DDL via le `getTableConfig` du
bon sous-module Drizzle, drivers pg/mysql en `optionalDependencies` lazy.

**Sondes flux** (`QueryFlowMonitor`, `orm-core/nodefony/src/QueryFlowMonitor.ts#QueryFlowMonitor`, singleton) :
process-wide, **indépendant de l'ALS**, **OFF par défaut** (`enabled = false` `orm-core/nodefony/src/QueryFlowMonitor.ts#QueryFlowMonitor.enabled` → coût nul prod/bancs).
`record(connector, durationMs, sql?)` : EWMA α=0.2, ring slow borné, `sql` fourni **que
sur le chemin lent** (`durationMs >= slowMs`, défaut 50) → jamais `toSQL()` au cas nominal. Débit/s
**dérivé** côté lecteur (delta `total`/`ts`), **0 persistance** (RAM, reset au restart). Gating = job du
driver : `resolveOrmFlowEnabled` (`ormWiring.ts#resolveOrmFlowEnabled`) → `setEnabled(env !== "production")` (override
`NF_ORM_FLOW=1/0`). Tap : chaque op du repo passe par `#prof` (Drizzle `DrizzleRepository.ts#DrizzleRepository.#prof`,
Mongoose `MongooseRepository.ts#MongooseRepository.constructor`), gardé par les 2 drapeaux (buffer ALS dev + flux) → `if (!buf &&
!flow) return builder`. **Couverture** : Drizzle alimente le tap ; Mongoose aussi (middleware repo) —
les finders natifs `sql\`…\``(ex.`findBySocialProvider`, `db.all`brut) ne passent **pas** par`#prof`.

---

## 4. Gotchas spécifiques ORM

- **`Entity` ne s'auto-register PAS au ctor** : en TS, le ctor de la base s'exécute **avant** les
  initialiseurs de champs de la sous-classe → `this.name`/`this.orm` seraient `undefined`. Auto-register =
  job du décorateur `@entity` (métadonnée de classe). Sans décorateur → `entity.register()` explicite.
  `Orm`, lui, s'auto-register au ctor (`name` vient de `Service`, dispo tôt). (`Orm.ts#Orm` vs `Entity.ts#Entity.register`)
- **`@entity` OU `register()`, jamais les deux** pour la même entité → `entityRegistry` **throw** sur
  doublon `name+orm`. Tests décorateurs → `unregister(name, orm)` **scopé à l'ORM** en `afterEach`
  (sans `orm` = efface le bucket entier = contamine les autres bancs).
- **`entityRegistry.get(name)` ambigu** si l'entité existe pour plusieurs ORM et `orm` omis → **throw**
  (`EntityRegistry.ts#EntityRegistry.get`). Toujours préciser l'ORM en contexte multi-driver.
- **Mapping qui oublie une colonne → `undefined`/`null` silencieux** : dans un remap manuel ligne↔domaine
  (stores User/token/session), une colonne ajoutée au schéma mais absente du `#toX(row)` ne lève
  **aucune erreur** — le champ devient `undefined`. Synchroniser schéma ↔ mapper ↔ interface du domaine.
  (Le repo générique Drizzle ne souffre pas de ça : cast direct.)
- **Drizzle : défauts via `$defaultFn` (JS), JAMAIS `.default()` SQL** : le DDL dérivé de `getTableConfig`
  **n'émet pas** les `DEFAULT` → une colonne `NOT NULL` sans valeur **casse l'INSERT**.
- **1 transaction = 1 ORM** : 2PC cross-ORM **non garanti** (`ITransaction.ts`). `better-sqlite3` est
  **synchrone** → pas de `db.transaction(asyncCb)` (committe **avant** les `await` du contrat async) →
  `BEGIN/COMMIT/ROLLBACK` manuels, connexion unique. Mongoose tx → **replica set obligatoire**.
- **`Orm.connect()` = template method** : surcharger `onConnect()`, **pas** `connect()` (sinon
  `onOrmReady` n'est plus émis → l'ORM ne signale jamais sa disponibilité). (`Orm.ts#Orm.#lostPending`/`Orm.ts#Orm.#lostPending`/`Orm.ts#Orm.liveness`)
- **`SessionStorage` tolère le shutdown** : `#repo()` renvoie `null` si `!orm.isConnected()`. L'ORM ferme
  au `onTerminate`, APRÈS le drain des serveurs (`onDrain`, ADR-0027) — mais une requête qui survit à
  l'échéance, ou un arrêt reçu pendant le démarrage, peut encore retoucher l'ORM fermé =
  `unhandledRejection`. Garde = filet, NE PAS « simplifier » en rappelant `getRepository` direct.
- **Libérer dans le bon ordre** : un store qui ne prend son connecteur qu'à `onBoot` inscrit son
  `once("onTerminate")` à `onBoot`, pas dans son constructeur — l'arrêt libère du dernier inscrit au
  premier, donc l'inscription doit suivre l'acquisition (ADR-0027 D3 point 4).
- **GC orphelin (stores à TTL applicatif)** : pas de TTL natif SQL → `gc(now)` = `DELETE expiresAt<=now`
  **applicatif**, à brancher sur le scheduler GC mutualisé. Un store dont le `gc()` n'est jamais appelé
  laisse grossir la table (dette mémoire/disque silencieuse) — vérifier le câblage du GC.
- **`sqliteTable` dur = entité liée à SQLite** : une entité écrite directement en `sqliteTable` n'est
  **pas portable** pg/mysql. Toute entité à porter se décrit par `defineTable` (ce qu'écrit
  `create entity`), cf §2.8.
- **orm-core = décorateurs SANS reflect-metadata** (WeakMap maison) → 0 dep runtime ; ne pas y réintroduire
  `reflect-metadata`. Aucun type émis n'est lu nulle part (ADR-0018, `emitDecoratorMetadata: false`).
