# CLAUDE.md — @nodefony/drizzle

## Rôle

**adapter concret** de `@nodefony/orm-core` (avec `@nodefony/mongoose`). Driver SQL **type-safe-first** (choix #1 SQL moderne 2026).
Implémente `Orm`/`IOrm`, `IRepository<T>`, `ITransaction` au-dessus de Drizzle ORM

- `better-sqlite3` (test) — Postgres/MySQL/MariaDB par simple changement de driver.

## Nature : module bootable + adapter lib

Deux usages :

1. **Module bootable** : `index.ts` exporte par défaut une
   classe `Drizzle extends Module` (`@services([DrizzleService])`). Ajouté à
   manifeste `modules` de l'app → `DrizzleService` connecte au boot (`onBoot`) un
   `DrizzleOrm` **par connecteur** de la config (`nodefony/config/config.ts`,
   défaut : connecteur `default` sur `<root>/var/databases/nodefony-drizzle.db`,
   sous `kernel.varDir` = base commune des données runtime persistées).
   Ferme à `onTerminate`. C'est l'**ORM SQL par défaut recommandé** de l'app dev.
2. **Adapter lib** : les classes `DrizzleOrm`/`Repository`/`Transaction` restent
   exportées (named) pour un usage direct / banc-test (`new DrizzleOrm(name, {filename})`,
   auto-register dans `ormRegistry`).

> Les trois pilotes (`better-sqlite3`, `pg`, `mysql2`) sont des **peerDependencies
> OPTIONNELLES** (`peerDependenciesMeta`) : l'application déclare celui de sa base, un
> pilote absent est NOMMÉ au démarrage. Service pattern calqué sur `FrontendService` :
> `super(name, module.container, module.notificationsCenter, module.options)` +
> hooks `kernel.once("onBoot"|"onTerminate")` dans le constructeur.

## Décisions figées (P7.4)

- **Schema-as-code** : `entity.schema` = description PORTABLE (`defineTable`, colKit — voie
  par défaut, celle qu'écrit `create entity`) OU table native d'un dialecte (`sqliteTable(...)`,
  liée à ce moteur). `orm-core/entityTable.ts#dialectTableOf` choisit la table du dialecte du
  connecteur, à la connexion. L'adapter dérive le **DDL** via `getTableConfig()` (dev/test) ;
  la **prod = `drizzle-kit`** (migrations sous `migrations/<dialecte>/`, générées par
  `npm run generate:migrations`, contrôle de dérive `npm run check:migrations`).
- **Opérateurs riches** (ADR-0003 risque #3 — tranché ici) : objet `$`-préfixé
  typé (`FieldOperators<V>` de orm-core) → traduit en `eq()/gt()/inArray()/like()`.
  `$like` reste sémantique **SQL** (`%`/`_`), avec sa clause `ESCAPE '\'` émise
  par `likeSql.ts` (`likeCond`) — jamais le `like()` nu de Drizzle, qui n'en pose
  aucune : sans elle, PG et MySQL appliquent déjà l'antislash quand SQLite le
  cherche littéralement, soit trois sémantiques pour un opérateur portable.
  Neutraliser un littéral = `escapeLikeTerm` (orm-core), jamais un `replace` local.
- **Eager-load manuel** (`options.relations`) : 1 requête `IN (...)` par relation
  déclarée + regroupement mémoire. Volontairement **sans** la couche `relations()`
  de Drizzle (générique cross-entités, pas de double déclaration).
- **Transaction manuelle** `BEGIN`/`COMMIT`/`ROLLBACK` : `better-sqlite3` est
  **synchrone** → son helper `db.transaction()` committe au `return`, avant les
  `await` du contrat async. Portée aux **3 dialectes** via `ITxDriver`
  (`exec`/`quoteIdent`/`release`) : en pg/mysql la transaction tient une
  connexion **dédiée** du pool (le `BEGIN` et les écritures DOIVENT tomber sur la
  même connexion), rendue au commit/rollback — détruite si celui-ci échoue.
  `withTransaction(tx)` est le **seul** moyen d'entrer dans la transaction ; le
  repository de `getRepository()` écrit via le pool, donc hors transaction.
- **Trappe SQL brut** : `getNativeConnection()` renvoie le db Drizzle (tag `sql`).
- **Config = Zod (ADR-0006, 1 fichier-schéma)** : `nodefony/config/config.ts`
  (schéma Zod + défauts `parse({})`, source unique ; dans `config.ts`) → `defineDrizzleConfig` (parse + infra database `NF_DATABASE_URL`/`DATABASE_URL` : dialecte déduit du scheme, `sqlite:`→`filename`, `postgres://`/`mysql://`→`url`, `mongodb://` non lue, et le `default` des défauts RETIRÉ sauf s'il est écrit par l'app + freeze)
  → validée au `onKernelRegister`, exposée `this.set("drizzleConfig")`. Augmente
  `NodefonyModuleConfig` (typage `use()`). ⚠️ `filename` **optionnel SANS défaut**
  dans le schéma (pur) : le chemin SQLite (kernel-dépendant) est résolu **au boot**
  par `DrizzleService` (`#defaultFilename`), jamais au top-level. Même pattern que
  `@nodefony/mongoose`. Réf : `orm-config-pattern-2026-06` (mémoire IA `core-dev/audits/`).

## Interdits

- `any`, `@ts-ignore`, `require()`. ESM only, préfixe `node:`.
- Importer `@nodefony/http`/`@nodefony/framework`/`@nodefony/security` HORS points d'enregistrement :
  seuls les REGISTRES sont consommés (`SessionsService.registerStorage` dans `SessionStorage.ts`,
  `register*Store` dans `registerStores.ts`) — jamais le pipeline, jamais les services.
- Logique métier.

## Gotchas

- 🔴 **`drizzle-kit` REND 0 QUAND IL ÉCHOUE** — constaté deux fois (dossier `out` ABSOLU, qu'il
  préfixe par `./` ; question de renommage sans terminal). Tout appel passe par `runGenerate`
  (`scripts/drizzleKit.ts`), qui exige une PREUVE POSITIVE. Un contrôle qui conclut de « code 0 +
  aucun fichier » déclare ALIGNÉ un schéma qui a dérivé : la panne innocente le produit.
- 🔴 **`drizzle-kit` n'a JAMAIS de terminal** (`runGenerate` capture sa sortie) : sa question
  « renommage ? » est inatteignable, humain compris. Un renommage se DÉCLARE —
  `orm:generate --rename t.a=b` (`migrator/renames.ts`, `renameGeneration.ts`) — et tout chemin
  qui fait générer une migration d'évolution (banc, outil) passe par CES fonctions, et par la
  relecture de la commande (`review.ts#reviewGenerated` : recopie réparée PUIS audit), jamais par
  une copie. Banc générique : `tests/integration/schema-evolution-contract.ts`. Ne pas
  « réparer » en passant le terminal à l'outil : la preuve positive (`generationHappened`) lit la
  sortie capturée, et `node-pty` ne s'installe pas sous Windows.
- 🔴 **Une recréation SQLite qui ne RECOPIE pas une colonne la perd sans `DROP COLUMN`** (la
  règle `drop-table` exempte la ronde, à raison). Seul l'état de DÉPART le montre :
  `rebuildCopy.ts#rebuildLosses` (instructions lues DANS L'ORDRE — un `RENAME COLUMN` écrit avant
  la recopie change ce que la table porte), appelé par l'audit de génération (colonnes de
  l'instantané de départ) et par `scanDestructive` (`review.ts#columnsBeforeFiles` : l'instantané
  qui précède chaque fichier en attente) — `orm:migrate` ET le démarrage. Sans instantané lisible,
  rien n'est affirmé. Vu au banc de schéma réel (7 colonnes perdues en silence, 23 → 24).
- 🔴 **L'applicateur SQLite coupe `foreign_keys` à l'ouverture et contrôle par
  `foreign_key_check` avant chaque COMMIT** (`sqliteDriver.ts`). Ne pas retirer le `pragma` : le
  `PRAGMA foreign_keys=OFF` écrit par drizzle-kit est sans effet dans une transaction, et
  `better-sqlite3` ouvre à 1 — toute recréation d'une table référencée et peuplée échouait. Seul un
  banc sur base PEUPLÉE le voit (`erp-lite-evolution-*`) : une table vide ne déclenche rien.
- 🔴 **Un dialecte ne s'importe JAMAIS en valeur** (`import { pgTable } from "drizzle-orm/pg-core"`) dans
  le module : il passe par `orm-core/dialectCore.ts#dialectCore` (chargé au premier usage, un seul par
  application), et une table se reconnaît par `isDialectTable` / `isPgSelect` (genre `entityKind`),
  jamais par `is(x, PgTable)` qui exige la classe donc le dialecte. Sous Node 24 les trois dialectes
  coûtaient ~340 Mo de RSS et 1,7 s à tout process (Node relit le `package.json` de 179 Ko de
  drizzle-orm à chaque fichier — corrigé en 26.14). Les `import type` restent libres. Garde :
  `tests/unit/dialectLoad.test.ts` (process neuf ; `pg-core` n'y dépasse pas le plancher que
  drizzle-orm tire lui-même, `sql/sql.js` → `pg-core/columns/enum.js`).
- 🔴 **`dialectCore` charge par `require(esm)`, synchrone** : `defineTable().table(d)` est une API
  publique synchrone. Même instance qu'un `import` (chemin résolu par `import.meta.resolve`, donc la
  copie ESM). Relu par drizzle-kit (CommonJS, `import.meta` VIDE), il prend le `require` du fichier —
  sans cette branche, toute génération sur une table portable échoue… en code 0.
- 🔴 **`drizzle-kit` relit les fichiers d'entité en COMMONJS** (son esbuild, hors de la chaîne ESM
  de l'application) : un `await` de premier niveau y est refusé. `runGenerate` reconnaît cette
  ligne d'esbuild (`topLevelAwaitFailure`, `kit.ts`) et lève `NF_GENERATE_TOP_LEVEL_AWAIT` en
  nommant fichier et ligne. Ne PAS réécrire la génération sur `drizzle-kit/api` pour y échapper :
  ce serait recopier chez nous le format de fichiers d'un outil tiers (journal, instantanés
  chaînés), qui dériverait à chaque montée de version. La logique d'exécution va dans `index.ts`.
- 🔴 **`drizzle-kit` ne collecte que les tables exportées À PLAT** (mesuré : plate + nichée →
  « 1 tables »). Regrouper les 10 constantes d'un schéma matérialisé dans un objet ⇒ migration
  VIDE, verte.
- **Le DDL dérivé CRÉE les index** (`#createIndexSQL`). Quatre en-têtes d'entités affirmaient le
  contraire — corrigées. Ce qu'il n'émet pas : les `DEFAULT` SQL.
- 🔴 **Une connexion réseau SANS auditeur `error` tue le PROCESS.** Un `EventEmitter` qui émet
  `error` sans auditeur lève, et rien n'installe d'`uncaughtException` : un `pg_terminate_backend`,
  un `KILL`, un pare-feu qui coupe feraient mourir le job de migration au lieu de rendre une
  erreur. L'auditeur se pose **AVANT** le `connect`. Constaté au banc : cinq tests VERTS qui
  portaient deux crashs — le symptôme n'apparaît que dans « Unhandled Errors », jamais dans le
  compte de tests. Même défaut, même remède que sur le pool de `DrizzleOrm`.
- 🔴 **La sensibilité à la casse d'un nom de TABLE dépend de la MACHINE, pas du dialecte.**
  `lower_case_table_names` vaut **0 sur Linux** (constaté sur MySQL 8.4 : tables SENSIBLES) et `1`
  ou `2` sur macOS et Windows. Une règle déduite du seul dialecte est donc fausse une fois sur
  deux, en silence. Elle se **CONSTATE** par `tableExists`, qui interroge le catalogue et hérite de
  sa collation — jamais elle ne se déduit. Les **COLONNES**, elles, ont une règle sûre
  (`sameColumnName`, `migrator/catalog.ts`) : insensibles en SQLite et MySQL sur toutes les
  plateformes, exactes en PostgreSQL. Corollaire : `sqlite_master` compare en BINAIRE alors que le
  moteur résout sans distinction de casse → `COLLATE NOCASE` obligatoire, sinon une base adoptée
  portant `users` face à un code qui déclare `Users` retient le pod. Et une normalisation
  `toLowerCase()` écrite dans la comparaison pardonne en PostgreSQL ce que le moteur ne pardonne
  pas — le pod part alors vers une requête condamnée. Banc : `tests/integration/catalog-casse.test.ts`,
  qui **demande au serveur** au lieu de coder la réponse.
- 🔴 **En PostgreSQL, un nom de table passé à une fonction est un IDENTIFIANT — donc PLIÉ en
  minuscules.** `to_regclass('User')` cherche `user`, rend `NULL`, et un lecteur de catalogue en
  conclut que la table du framework n'existe pas : verdict `divergent` permanent sur **toute**
  base PostgreSQL, et sonde de disponibilité qui retient le pod en mode `fail`. Le catalogue
  s'interroge donc en comparant des **CHAÎNES** (`information_schema … WHERE table_name = ?`),
  jamais en résolvant un identifiant — c'est aussi ce que fait `columnsOf`, et **les deux moitiés
  d'un même lecteur doivent voir la même base**. Les bancs ne le voyaient pas : leurs tables
  s'écrivent toutes en minuscules (`catalog.ts#ISchemaReader.tableExists`, garde `schema-reconcile-dialects.e2e.test.ts`).
- 🔴 **Un identifiant GÉNÉRÉ dépasse vite 63 caractères** (`<table>_<colonne>_<cible>_<clé>_fk`
  sur une table au nom long) : MySQL/MariaDB REFUSENT au-delà de 64, PostgreSQL TRONQUE en silence
  à 63. Tout nom que le kit fabrique passe par `boundedIdentifier` (`colKit.shared.ts`) — inchangé
  jusqu'à 63 (migrations déjà écrites intactes), sinon tronqué + empreinte FNV-1a. Toute FK et toute
  unicité de colonne est nommée PAR LE KIT, à toute longueur (`boundedForeignKeyName`,
  `boundedUniqueName` — texte du défaut 0.31) : Drizzle 1 recalcule à SA convention les noms qu'on
  ne lui donne pas, un premier `generate` renommerait sinon les contraintes de toute application.
  Les FK sont donc toutes posées au niveau TABLE (une colonne ne sait pas nommer la sienne).
  ⚠️ `check:migrations` ne garde que les unicités (les entités du framework n'ont aucune FK) : le
  nom des FK est tenu par le banc de schéma (`schema-contract.ts`, « le nom que le kit lui DONNE »,
  corpus `erp-lite`). La clé primaire, elle, est nommée par
  `drizzle-kit` en MySQL (`<table>_<colonne>`, sans borne) et le kit n'y a pas prise : la déplacer
  au niveau table casserait `$returningId()`, qui ne lit que la clé posée sur la colonne. Le nom
  trop long est donc RETIRÉ du `.sql` au scellement (`sealGeneratedSql` →
  `dropOverlongPrimaryKeyNames`, `migrator/kit.ts`) — sans effet, MySQL nomme toujours sa clé
  `PRIMARY`. Un nom DONNÉ (table,
  index) au-delà de 63 est refusé par `assertTableSpec`. Banc : corpus `erp-lite`
  (`tests/integration/erp-lite-*.test.ts`), qui l'a trouvé.
- 🔴 **Un `decimal` SQLite est du TEXT : comparé tel quel, il s'ordonne en ALPHABET** (`"9.5"` >
  `"100"`, `$gt "50"` rate `100`). Le dépôt lit les comparaisons d'ORDRE (`$gt/$gte/$lt/$lte`, via
  `COMPARISONS` + `#compare`, chemins direct ET préparé) et l'`ORDER BY` (`#orderTerm`) par
  `numericOperand` (`CAST … AS REAL`, exact ≤ 15 chiffres) sur les colonnes que `isTextDecimal`
  reconnaît — marque posée pour les TROIS dialectes par `markDecimalColumns` (`colKit.shared.ts`,
  précision + échelle), jamais déduite du type SQL (`text` porte aussi jour et uuid) ni d'un
  interne Drizzle. `$eq`/`$in` restent en texte (exact, indexé). Prix assumé : le `CAST` prive
  l'ordre et les plages de l'index déclaré (texte) → `SCAN`, 14-16 ms sur 200 k lignes ; un index
  sur l'EXPRESSION le servirait (1 ms) mais `IIndexSpec.on` n'en déclare pas — pas d'index
  compagnon émis, SQLite n'étant pas une cible perf (divergence déclarée et chiffrée, même §). Les écritures qui calculent :
  `increment` arrondit le delta à l'échelle (`decimalDelta`) puis ajoute EXACTEMENT —
  `textDecimalIncrement` en SQLite (deux entiers 64 bits, ≤ 18 chiffres de chaque côté, débordement
  = instruction refusée), `CAST` vers le type de la colonne ailleurs (MySQL lie un `number` en
  DOUBLE) ; `$max`/`$min` par `textDecimalExtreme` en SQLite, valeur `CAST` en `DECIMAL(p,s)` en
  MySQL (`GREATEST(décimal, chaîne)` y compare en CHAÎNES, MariaDB en nombres — seul MySQL 8.4 le
  montre). ⚠️ `increment` n'est pas préparé : l'expression SQLite se COMPILE à chaque appel —
  garder ses sous-requêtes à deux niveaux (cinq coûtaient ~0,85 ms). Le SQL NATIF
  (SUM flottant, RANK alphabétique) = divergence DÉCLARÉE (`docs/index.md` § « Le décimal en
  SQLite »), tenue par `erp-lite-contract.ts`. SQL pur ⇒ survit au pilote `node:sqlite` de Drizzle v1.
- 🔴 **`grep` sans `-a` rend un faux « rien trouvé »** sur nos fichiers accentués (il les prend
  pour du binaire et se tait). Un contrôle qui en conclut « le symbole n'existe plus » est faux.
- 🔴 **Passer en WAL une base SQLite NEUVE ouverte par plusieurs processus = `SQLITE_BUSY`
  IMMÉDIAT** (verrou exclusif ; impasse de deux lecteurs, le `timeout` de connexion n'y joue pas).
  App + `orm:migrate` par `docker exec`, workers de `cluster -w N` : 23/40 ouvertures
  synchronisées échouaient. Les deux ouvreurs passent par `enableWriteAheadLog`
  (`nodefony/src/sqliteJournal.ts`) : lit le mode (persistant, seul le premier bascule), réessaie
  le conflit sous échéance. Aucun banc ne l'attrapait : tests mono-processus, bancs multi-instances
  sur PG/MySQL ou sur une base déjà en WAL — une sonde non SYNCHRONISÉE rend 0/30.
- 🔴 **En SQLite, un `LIMIT ?` NU fait RECOMPILER la requête à CHAQUE exécution** (un paramètre
  qui peut changer le plan) : +11 µs mesurés, payés par chaque `findOne` — donc par la lecture de
  session et le rechargement de l'utilisateur sur toute requête authentifiée. Le LIMIT lié passe
  par `sqliteLimit` (dépôt) / `limitSql` (queryKit) → `CAST(? AS INTEGER)`. `OFFSET ?` n'a pas ce
  défaut. Ne pas « simplifier » en `limit(placeholder)` : le banc `prepared-select` le refuse.
- **Requêtes compilées une fois** : forme du dépôt (`#preparedSelect`, `$in` compris jusqu'à 32
  valeurs, budget de 32 formes `$in`) et requêtes de `queryKit` (cache par connexion et par texte,
  64 au plus, `WeakMap`). Un texte SQL n'y porte JAMAIS une valeur (toutes liées) : c'est ce qui
  borne les caches. L'eager-load (`options.relations`) construit encore ses `IN` à chaque appel.
- 🔴 **En PostgreSQL, une requête préparée NOMMÉE survit à la migration qui change le type d'une
  colonne qu'elle lit — et chaque connexion du pool la refuse ensuite** (`cached plan must not
change result type`, `0A000`, routine `RevalidateCachedQuery`) jusqu'à sa reconnexion : des 500
  sur les anciens pods d'un déploiement progressif. `#runSelect` la reprépare sous un nom neuf et
  réessaie UNE fois (`orm-core/stalePlan.ts#isStalePlanError`, lu sur `routine`, jamais sur le
  message traduit). Le `try/await` est réservé à PostgreSQL : SQLite recompile seul, MySQL ne
  prépare rien — ne pas l'étendre aux trois dialectes. Banc réel : `prepared-select-postgres.e2e.test.ts`.
- `better-sqlite3` = natif (compile via node-gyp) ; OK sur Node 26 (prebuild 12.x).
- `db.query.*` (API relationnelle Drizzle) **non** utilisée → typage générique
  sans schéma (`BetterSQLite3Database<Record<string, never>>`), eager-load manuel.
- 🔴 Colonne d'une table par nom : `Object.hasOwn(getTableColumns(table), name)`, JAMAIS
  `table[name]` — le nom vient souvent de la requête (`?sort=`) et `constructor`/`__proto__`
  franchissaient la liste blanche (`#col`, banc `order-criteria.attack.test.ts`).
- `OFFSET` SQLite exige un `LIMIT` → `limit(-1)` si seul l'offset est posé.
- **Runner = Vitest** (migré de Mocha, cf `feedback_test_framework_vitest`).
  `vitest` vient de la **racine** ; tests en `globals:true` + `node:assert` (aucun import
  vitest ni chai). Ne pas réintroduire mocha/`.mocharc`.
- **`SessionStorage` tolère le shutdown** (commit `ce181ba`) : `#repo()`
  renvoie `null` si `!orm.isConnected()` (l'ORM se déconnecte au `onTerminate`, après le drain
  des serveurs (ADR-0027) ; une requête qui survit à l'échéance retouchait l'ORM mort =
  `unhandledRejection` « no entity table registered under session »). read→session vide, write/gc/destroy/open→no-op.
  NE PAS « simplifier » en rappelant `getRepository` direct. Cf RETEX skill `nodefony-framework-dev` §11.

## Build / types / test

- `npm run build` (rolldown preserveModules) → `dist/` + `dist/types/` + `exports`
  (standard conforme, pas de `.d.ts` manuel).
- `npm test` (`vitest.config.ts`) → `tests/integration/` : banc orm-core,
  jointure très complexe (CTE+window+sous-requêtes corrélées via trappe native,
  LEFT JOIN typé), user-drizzle, session-storage. **27 tests**.
- `npm run test:load` (`vitest.config.load.ts`, pool forks `--expose-gc`) → `tests/load/` :
  charge/limites/mémoire (8 tests). Mesures (Node 26, :memory:) :
  insert 20k ≈ 15k ops/s, scan 20k ≈ 1M ops/s, $in(5000) 23ms, 30k cycles
  create/find/delete heapΔ 0.3MB, 300 connexions heapΔ 0.1MB (**0 fuite**).

## Adapter User (P5.9 ✅ — ORM SQL par défaut)

Convention structure : **`nodefony/entity/` = schéma, `nodefony/src/` = repository** (idem `@nodefony/mongoose`). Implémente le contrat `@nodefony/user` (peerDep) :

- **`userTable`** (`entity/userTable.ts`) : description colKit (`USER_TABLE`, dérivée de
  `USER_COLUMNS`) — `createUserTable(dialect)` la décline, `portableUserTable` est la forme
  référençable (gabarit `User.ts.tpl`), `userTable` = sa variante SQLite. Colonnes JSON
  (`roles`/`socialProviders`/`metadata`, `mode:"json"`) + booléens (`enabled`/`locked`,
  `integer mode:"boolean"`). ⚠️ **Défauts en `$defaultFn` (JS-level), PAS `.default()`** :
  le DDL dérivé (`getTableConfig`) n'émet pas les `DEFAULT` SQL → une colonne `NOT NULL`
  sans valeur casserait l'INSERT. `$defaultFn` : id UUID, roles/socialProviders `[]`, metadata `{}`,
  enabled `true`, locked `false`, `createdAt`/`updatedAt` (`now` ; `updatedAt` régénéré à chaque update via `$onUpdateFn` — pendant SQL du `timestamps:true` Mongoose).
- **`createUserEntity(orm)` / `registerUserEntity(orm)`** : binding ORM **dynamique** (nom de
  connecteur, ex. `"default"`) — la table est statique mais sa liaison dépend de la config, donc
  pas d'`@entity` figé. Enregistrer **avant** `orm.connect()`.
- **`DrizzleUserRepository`** (`src/DrizzleUserRepository.ts`) `implements IUserRepository` : décore `IRepository<UserRow>` ; mappe
  ligne ↔ `BaseUser` (les consommateurs reçoivent le comportement `hasRole`/`isActive`/`isLocked`).
  `findByIdentifier` (findOne) + `findBySocialProvider` (recherche JSON **routée queryKit** par
  dialecte — `json_each` SQLite / `@>` jsonb PG, **bindée**, Shadow User OAuth).
  `DrizzleUserRepository.from(orm)` = factory (lit `orm.dialect`). `withTransaction(tx)` rebind
  base + db + dialecte.
- Sécurité : requêtes **paramétrées** (drizzle `sql\`…${x}\``, jamais de concat). Le credential
  (hash) transite par le repo = frontière de persistance assumée.

## Store d'idempotence Drizzle (axe 3 P6.8 ✅)

Implémente `IIdempotencyStore` (contrat au **CORE** `nodefony`, `import type` → 0 cycle) :
dédup des **mutations** rejouées PARTAGÉE cross-pod, sans Redis (pour un cluster qui a déjà
une base). Convention-frère = `DrizzleTokenStore` + `RedisIdempotencyStore` (logique idempotence).

- **`nodefony/entity/idempotencyEntity.ts`** : `idempotencyKeyTable` (`key` PK, `fingerprint`,
  `state` `if|done`, `response` json nullable, `expiresAt` int NOT NULL + index) + `createIdempotencyEntities(orm)`/
  `registerIdempotencyEntities(orm)` (binding **dynamique**, **avant** connect) + `IdempotencyKeyRow`.
- **`nodefony/src/DrizzleIdempotencyStore.ts`** : `begin` = **réservation atomique** =
  `insert(...).onConflictDoUpdate({ target:key, set:{…if…}, setWhere: lt(expiresAt, now) }).returning({key})`.
  Le `RETURNING` ne rend une ligne QUE si l'INSERT (clé neuve) ou le DO UPDATE (vol d'une entrée
  **morte**) a eu lieu → `length>0` ⇒ `fresh` ; `===0` ⇒ contention (clé vivante) → SELECT →
  `in-flight`/`replayed`/`mismatch`. **Jamais `fresh` hors réservation atomique = anti double-effet**
  (= le `SET NX PX` Redis, en une instruction). `complete`/`abort` = UPDATE/DELETE conditionnels
  `WHERE state='if'` (atomiques, `fingerprint` préservé). `gc(now)` = DELETE des expirées (pas de TTL
  natif SQL → GC applicatif). **Résolveur LAZY** (`() => DrizzleDb|null`, garde `isConnected()`) →
  ordre de boot + shutdown gérés ; `null` → fail-soft (begin=fresh sans dédup, reste no-op).

**Câblage — AUTO-REGISTER par le module** (`nodefony/registerStores.ts`, appelé par
`Drizzle.onKernelRegister`) : entité (variante du dialecte du connecteur `default`) + fabrique
(registre `@nodefony/framework`) déclarées automatiquement. **Activation = `NF_IDEMPOTENCY_STORE=drizzle`,
RIEN d'autre à écrire.** Résolution du handle STRICTEMENT lazy par usage (la fabrique est résolue
à `onKernelBoot` du framework, AVANT le connect Drizzle — jamais d'ORM à la construction).
Opt-out : `frameworkEntities: false` (module data-only) ; une app qui pose sa propre
entité/fabrique AVANT le chargement du module garde la main (guards idempotents).

> **Multi-dialecte** : `createIdempotencyTable(dialect)` produit la variante `sqlite`
> OU `postgres` ; `registerIdempotencyEntities(orm, dialect)` et `DrizzleIdempotencyStore.from(orm)`
> (qui lit `orm.dialect`) la sélectionnent. Le store est **dialect-agnostique** (référence
> `table.key`/`.expiresAt` via `eq`/`lt`). **Deux niveaux de preuve** :
>
> - **SQLite** (`tests/integration/idempotency-store.test.ts`, 12) = **sémantique séquentielle**
>   (verdicts, mismatch post-complétion, vol d'expiré, gc, size, fail-soft). Mono-fichier → ne prouve
>   PAS la concurrence multi-pod.
> - **Postgres** (`.claude/skills/nodefony-load-test/scripts/idempotency-postgres-e2e.mjs`, **7/7**) =
>   **atomicité cross-pod RÉELLE** : 2 pods (2 pools PG) × 20 rounds × 10 `begin` concurrents → exactement
>   **1 fresh + 9 in-flight**/round (0 race) + replay/mismatch/in-flight cross-pod. C'est la preuve que
>   SQLite ne peut pas donner. Prérequis : `docker compose --profile postgres up -d postgres`.

## Journal d'audit Drizzle (P6.18 — audit persistant)

Implémente `IAuditStore` (contrat `@nodefony/security`, `import type` pour le contrat → 0 cycle) :
journal de sécurité **append-only** durable + partageable multi-pod, là où `MemoryAuditStore`
(défaut) est volatile et per-pod. Convention-frère = `DrizzleTokenStore`.

- **`nodefony/entity/auditEventEntity.ts`** : `auditEventTable` (`id` PK, `ts`, `category`/`outcome`
  `$type`, `action`, contexte NULLABLE `actor`/`resource`/`reason`/`ip`/`userAgent`/`requestId`,
  `flags`/`metadata` json) + index (`ts`/`category`/`actor`/`requestId`) + `createAuditEntities(orm)`/
  `registerAuditEntities(orm)` (binding **dynamique**, **avant** connect) + `AuditEventRow`.
- **`nodefony/src/DrizzleAuditStore.ts`** : `append` = INSERT (immuable) ; `gc(now)` = DELETE des
  `ts < now-retention` (pas de TTL SQL → GC applicatif) ; **`listPage` = trappe native** (query builder
  Drizzle **dialect-agnostique**) — ordre total `(ts DESC, id DESC)`, curseur **composite auto-portant**
  `<ts>:<id>` → `(ts,id) < (cursorTs,cursorId)` (non exprimable en criteria AND-only, et se passe du SELECT
  de résolution qu'imposait l'ancien curseur-id), `limit+1` = garde `hasNext`, `count()` pour le total
  **refusable** (`withTotal:false`). **Résolveur LAZY** (`() => DrizzleDb|null`, garde `isConnected()`) → `null` =
  fail-soft (append no-op best-effort, `listPage` page vide, gc 0). `DrizzleAuditStore.from(orm, now?, retentionMs?)`.
- **Sélection** : `security.audit.store` (défaut `memory`) résolu par `auditStoreRegistry`
  (`@nodefony/security`). Preuve : banc de contrat PARTAGÉ
  `audit-pagination.test.ts` (13 × 3 dialectes réels, importé de `@nodefony/security`) +
  `audit-store.test.ts` (**6/6** SQLite — le spécifique drizzle : JSON flags/metadata, collision ms,
  filtres AND, gc, dégradation) + `audit-store-postgres.e2e.test.ts` (**4/4** PG réel — jsonb/bigint,
  curseur composite, gc `rowCount`).

**Câblage — AUTO-REGISTER par le module** (`nodefony/registerStores.ts`, appelé par
`Drizzle.onKernelRegister`) : entité + fabrique (registre `@nodefony/security`) déclarées
automatiquement. **Activation = `use("@nodefony/security", { audit: { store: "drizzle" } })`,
RIEN d'autre à écrire.** Rétention lue de `config.audit.retentionDays`. Guards : l'app garde la
main ; opt-out `frameworkEntities: false`.

> **Multi-dialecte** : entité en spec colKit (`createAuditEventTable(dialect)`,
> `createAuditEntities(orm, dialect)`) ; le store référence les colonnes via une vue par nom logique
> (`#c`) et exécute via `execTable` — `gc` normalise `changes ?? rowCount` (pg).

## Portabilité multi-dialecte (chantier — Slice 0 ✅)

> **Pourquoi** : un framework doit porter ses entités sur les bases majeures (sqlite dev/test,
> postgres + mysql prod). Drizzle est **schema-as-code dialect-spécifique** (`sqliteTable` ≠ `pgTable`,
> colonnes typées par dialecte) → contrairement à Sequelize, on **ne peut pas « juste changer le
> dialect »**. On reconstruit cette abstraction au niveau Nodefony : une **factory par entité**
> (`createXTable(dialect)`) = l'équivalent du `dialect` Sequelize, porté par le framework. L'utilisateur
> final écrit `dialect: "postgres"` dans la config et ça marche ; le coût (vs Sequelize natif) = une
> factory par entité, en échange de la **type-safety** Drizzle (choix figé P7.4/ADR-0003).

**Mécanisme (le patron à dérouler)** :

- **`connector.dialect`** (`"sqlite" | "postgres" | "mysql"`, défaut `sqlite`) dans `config.ts`
  (+ `url` pour pg/mysql). Type `SqlDialect` exporté. En pratique l'app ne l'écrit pas :
  `NF_DATABASE_URL=postgres://…` (infra déclarée) → `defineDrizzleConfig` déduit dialecte + url.
- **`DrizzleOrm` dialect-aware** : `onConnect` route `#connectSqlite` (better-sqlite3, sync) /
  `#connectPostgres` (driver `pg` **lazy** `await import`, `optionalDependency`, externalisé rolldown).
  DDL dérivé partagé `#buildCreateTable` (le bon `getTableConfig` selon dialecte ; `col.getSQLType()`
  rend `text`/`integer` SQLite, `text`/`bigint`/`jsonb` PG) **+ `#buildCreateIndexes`** : les index
  déclarés sont émis à part (`CREATE INDEX IF NOT EXISTS`, clause retirée en MySQL qui ne la connaît
  pas → `ER_DUP_KEYNAME` toléré, et LUI SEUL). Émis SÉPARÉMENT de la table pour arriver aussi sur une
  base de dev déjà créée. Les **clés étrangères SONT émises**, dans le `CREATE TABLE` — donc
  jamais sur une base déjà créée, comme les `CHECK`. Deux conséquences portées par
  `orm-core/ddlPlan.ts` (module PUR) : les tables sont créées **dans l'ordre de leurs
  dépendances** (tri topologique ; SQLite s'en moque — il résout tardivement —, PostgreSQL et
  MySQL REFUSENT), et un **cycle** entre entités fait OMETTRE la contrainte qui regarde en
  arrière, avec un avertissement qui la nomme. En SQLite, `PRAGMA foreign_keys = ON` est posé à
  la connexion : sans lui la contrainte est décorative (redondant avec `better-sqlite3`, qui
  l'active déjà — on ne fait pas reposer une garantie sur le défaut d'un pilote tiers). Le
  migrateur, LUI, ne le pose pas : drizzle-kit encadre ses recréations de table d'un
  `foreign_keys=OFF`/`ON`.
  `disconnect`/`ping`/`describeConnection`/`describeEntity` routés.
  `getNativeConnection<DrizzleDb>()` inchangé.
- **`colKit`** (PUBLIC, `entity/colKit*.ts`) : une entité décrit ses colonnes UNE fois →
  `defineTable(spec).table(dialect)` rend la table du dialecte, EXACTEMENT typée (surcharge par
  dialecte ; `$inferSelect`/`$inferInsert` ≡ `RowOf`/`InsertOf`), mémoïsée. Deux couches :
  **`colKit.spec.ts` = description NEUTRE** (grammaire, `RowOf`/`InsertOf`, `assertTableSpec`,
  clés visées — **aucun import d'ORM**, gardé par `tests/unit/colkit-neutral.test.ts`) + codecs
  `colKit.codecs.ts` (décimal à l'échelle, uuid minuscule, jour validé — la valeur que PostgreSQL
  rendrait) ; **adaptateur Drizzle** = `colKit.ts` (`defineTable`) + `colKit.types.ts` (types de table,
  aucun code) + `colKit.{sqlite,pg,mysql}.ts` (un genre = une fonction annotée de son alias). Genres :
  `string(n)` `char(n)` `text` `int` `int64` `serial` `float` `decimal(p,s)` `bool` `json` (`jsonType<T>()`)
  `date` (jour) `datetime` (instant) `uuid` `enum` `ref` (type de la clé VISÉE, `"self"`, `onDelete`)
  `vector` (PG seul, `never` + refus ailleurs). Clé primaire = `string|char|text|uuid|serial` seulement
  (`primaryKey?: never` sur les colonnes de valeur). Modificateurs : `notNull` `unique` `defaultFn` `onUpdateFn` · `default` (LITTÉRAL : `DEFAULT` SQL dans la migration + même valeur côté JS, exclusif de `defaultFn`) · `column` (nom en base ≠ propriété ; `columnName()` = seule règle, CHECK et FK compris). `entity.schema` = table native OU description `defineTable` — résolue par `dialectTableOf` (`orm-core/entityTable.ts`), découverte par `orm:generate` (`portable: true`) ; `portableUserTable` = `User` portable, référençable. **RÈGLE : toute entité à porter passe par le
  colKit** ; ajouter un dialecte = un fichier d'adaptateur, PAS les entités. Correspondance par moteur
  et garanties : `docs/index.md` § « Des entités qui suivent la base ». DDL des entités framework
  FIGÉ par leurs migrations publiées : `enum` = `text` PG / `varchar(64)` MySQL, `text`
  clé/unique/indexé = `varchar(512)` MySQL (InnoDB ; 512×4 = 2048 < 3072) — une modif qui le change
  fait rougir `npm run check:migrations`.
- **`queryKit`** (`src/queryKit.ts`, INTERNE — miroir du colKit pour le SQL natif) : les requêtes
  brutes des entités framework, émises **et exécutées** par dialecte (l'API native diverge :
  `db.all()` better-sqlite3 / `db.execute().rows` node-postgres / tuple `[rows|header, fields]`
  mysql2 — un appelant qui recevrait le fragment seul routerait lui-même et le dialecte fuirait).
  `findUserIdBySocialProvider` = `json_each`+`json_extract` SQLite / containment `@>` jsonb PG /
  `JSON_CONTAINS` MySQL (motif = UN paramètre bindé sérialisé JSON, indexable GIN en PG).
  `reserveIdempotencyKeyMysql` = la réservation atomique du store d'idempotence en mysql (cf plus
  bas). **Budget G1 : tout `sql\`…\`` d'entité framework vit ici** et nulle part ailleurs.
- **Repository portable** : `#pickOne` borne `updateOne`/`increment`/`deleteOne`/`findOneAndDelete`
  à « au plus une » via la **PK découverte** (lazy, mémoïsée), forme unique 3 dialectes :
  `pk IN (SELECT pk FROM (SELECT pk … LIMIT 1) AS picked)` (table dérivée = requise par MySQL —
  LIMIT-in-IN interdit + ERROR 1093 ; PK composite = row-values). **Court-circuit** : un critère
  qui fixe TOUTE la PK par égalité (`#pinsPrimaryKey`, clés PROPRES seulement, comme `#where`) rend
  le `WHERE` nu — la sous-requête coûtait ~60 µs/UPDATE en SQLite (`micro-update-pick.mjs`).
  `rowid` = **fallback seulement**
  (table sans PK, sqlite-only assumé — en mysql : erreur actionnable, la relecture exige une PK).
  Compteurs normalisés `#affected` (`changes` better-sqlite3 / `rowCount` pg / tuple
  `[ResultSetHeader{affectedRows}]` mysql2). Le repo porte son **`#dialect`** (5ᵉ arg ctor,
  propagé `withTransaction`) → hack OFFSET-sans-LIMIT **routé** : sqlite = fragment `sql\`-1\``(⚠️ drizzle 0.45 IGNORE silencieusement`limit(-1)`**numérique** — bug attrapé par le banc de
contrat), PG = rien (OFFSET seul valide,`LIMIT -1`rejeté), mysql =`limit(MAX_SAFE_INTEGER)`(le sentinel doc 2^64-1 n'est pas représentable en double JS). **Chemins mysql (pas de
RETURNING)** : les verbes « qui rendent la ligne » se décomposent en SELECT-cible → mutation
bornée PK **+ critère RE-VÉRIFIÉ dans le WHERE** (course perdue → 0 ligne →`null`, jamais une
mutation hors critère) → relecture par PK ; `create`/`createMany`=`$returningId()`(PK`$defaultFn`côté JS) + relecture ordonnée ;`upsert`=`onDuplicateKeyUpdate`(MySQL arbitre
sur TOUTES les uniques, pas de`target`) + relecture par les valeurs finales du critère.
  2-3 round-trips au lieu d'1 : le prix du dialecte, payé UNIQUEMENT en mysql.
- **Idempotence en mysql** (`reserveIdempotencyKeyMysql`, queryKit) : ni `RETURNING` ni `WHERE`
  sur l'`ON DUPLICATE KEY UPDATE`, et l'`affectedRows` d'un ODKU est AMBIGU sous mysql2 (flag
  `CLIENT_FOUND_ROWS` par défaut : « matched inchangée » = 1, indistinguable d'un INSERT — prouvé
  serveur réel) → réservation en DEUX instructions chacune atomique au verdict non-ambigu :
  `INSERT IGNORE` (dup → toujours 0 ; PK = un seul gagnant) puis vol par `UPDATE … WHERE key AND
expiresAt < now` (change toujours `expiresAt` → 1 ⇔ vol ; deux voleurs se sérialisent sur le
  verrou de ligne InnoDB). Jamais `fresh` hors réservation gagnée. L'entité idempotence est
  passée du switch 2-tables historique à une spec colKit (la 3ᵉ variante sort du kit).
- **Compat MySQL ET MariaDB (les deux prouvés)** : le dialecte `mysql` couvre MySQL Community et
  MariaDB (fork libre — préférence projet pour le dev quotidien) au plus petit dénominateur.
  Divergence encapsulée : MariaDB stocke JSON en alias LONGTEXT → le driver rend une **string** là
  où MySQL (type binaire) rend un objet → kind `json` mysql = `customType` **`jsonCompat`** (`colKit.mysql.ts#createJsonCompat`, fabriqué au premier usage)
  (parse si string, passthrough sinon, `dataType: "json"`). Docker : service `mariadb` (11.4,
  port 3306, quotidien) + service `mysql` (8.4, port 3307, preuve de compat) — les MÊMES e2e
  passent sur les deux (`NF_MYSQL_URL` pointe l'un ou l'autre).
- **Drivers** : `better-sqlite3`, `pg`, `mysql2` en peerDependencies OPTIONNELLES (import
  paresseux, externalisés rolldown ; `@types/pg` dev, mysql2 embarque ses types).

**Typage cross-dialecte (modèle)** : les **frontières disent la vérité** —
`DrizzleTable = SQLiteTable | PgTable | MySqlTable` (union : `DrizzleOrm.#tables`, ctor du repo,
`DrizzleResolvedRelation.targetTable`) et `DrizzleColumn = Column` (base, acceptée par
`eq`/`lt`/`asc`/`sql`) ; la conversion vers les builders passe par **`execTable()`, SEUL point**
(vue d'exécution canonique typée sqlite — la surface builder est structurellement identique en
pg/mysql, **prouvé** : le `DrizzleRepository` générique complet tourne sur PG et MySQL/MariaDB,
banc de contrat + e2e par brique ; `DrizzleDb` = même principe pour le handle). Downcast localisé
restant : `upsert.target` (`IndexColumn[]`). PAS de générique par dialecte (mur de typage `_`
drizzle = scénario G2).

**Portées (specs colKit, auto-register par le wire de `registerStores.ts` — plus de `@entity`
ni d'enregistrement app top-level) — TOUTES LES BRIQUES sur LES 3 DIALECTES** : `idempotency`
(Slice 0 + S4) · `delivery_outbox` (boîte d’envoi, #84) · `delivery_unsubscribe` (registre des désinscriptions, #989) · `session` (S1) · **`User` + `access_token`/`denied_jti`/`subject_revocation` +
`webauthn_credential` + `totp_secret` (S2)** · **`audit_event` + `webhook_endpoint` (S3)** ·
**mysql/mariadb (S4)**. Preuves :

- e2e PG par brique gatés `NF_PG_URL` (`*-postgres.e2e.test.ts` : round-trips
  jsonb/bigint/timestamptz, UNIQUE réels, gc, `@>`, OFFSET-sans-LIMIT, idempotence cross-pod) ;
- e2e mysql gatés `NF_MYSQL_URL` (`*-mysql.e2e.test.ts` : audit curseur composite + gc
  `affectedRows`, user `JSON_CONTAINS` + injection bindée, idempotence verdicts + vol +
  concurrence 2 pods) — passés sur **MySQL 8.4 ET MariaDB 11.4** ;
- **banc de PARITÉ DE CONTRAT `IRepository`** (`tests/integration/repository-contract.ts`) : LA
  même suite (create/find/opérateurs riches/updateOne-B1/au-plus-une/upsert-insertOnly/
  offset-sans-limit/round-trip types/UnknownCriteriaField…) exécutée sur les TROIS dialectes
  (`repository-contract-{sqlite,postgres,mysql}*.test.ts`) — un écart de comportement = un bug
  du framework, par construction.

**Livré de bout en bout** — génération (framework ET application), applicateur sous verrou, les six commandes `orm:generate`/`orm:migrate*` + `orm:reset`, la config Zod (`ddl` par connecteur, bloc `migrations`), la sonde de disponibilité, le garde destructif, le rattrapage de schéma en développement, le verdict `divergent`, et l'écran de la console d'administration (`/nodefony/migrate`) servi par trois points du plan ORM. Page utilisateur : [`docs/migrations.md`](docs/migrations.md).

## Les stores que ce module fournit au framework

Tous auto-enregistrés, tous portés sur les **3 dialectes** (cf `*_PORTED` dans `registerStores.ts`) :

- **Entité `User`** — CRUD + finders + transactions + valeurs par défaut.
- **Idempotence** (`IIdempotencyStore`) — `begin` atomique par `ON CONFLICT DO UPDATE`, GC applicatif ;
  atomicité prouvée en cross-pod réel sur PostgreSQL.
- **Journal d'audit** (`IAuditStore`) — append-only, pagination par **curseur composite auto-portant**
  `<ts>:<id>` construit par un query builder dialect-agnostique, GC de rétention, dégradation
  gracieuse. Banc de contrat partagé rejoué sur les 3 dialectes.
- **Secrets TOTP** (`ITotpSecretStore`) — table `totp_secret` (PK `userId`), `save` en upsert,
  `update` en patch partiel (préserve l'anti-rejeu RFC 6238), `secretEnc` opaque (le chiffrement est
  au service, pas au store).
- Plus session, token, webauthn, webhook.

**Portabilité multi-dialecte** : `connector.dialect` + chargement paresseux de pg/mysql + **colKit**
(`defineTable`, `jsonCompat` mysql) + **queryKit** + repository PK-portable (`#pickOne`, chemins mysql sans
RETURNING) + typage cross-dialecte (`DrizzleTable`/`execTable`) + OFFSET-sans-LIMIT routé. Les
briques framework sont portées et prouvées sur PostgreSQL et MySQL/MariaDB. Les fichiers de
migration sont générés, versionnés, publiés et prouvés équivalents au DDL dérivé sur les 3
dialectes, et les six commandes les écrivent et les posent sous verrou. L'état se lit AUSSI depuis
la console d'administration, qui consomme le MÊME objet que `orm:migrate:status --json` — un
producteur, deux portes. Détail : sections « Portabilité multi-dialecte » et « Migrations », page
utilisateur [`docs/migrations.md`](docs/migrations.md).
