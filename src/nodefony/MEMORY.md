# MEMORY.md — @nodefony/core workspace

> Pour IA uniquement. Ultra-concis. 0 redondance. Complémentaire au README.md.

## Docs liées

- [`../../CLAUDE.md`](../../CLAUDE.md) — règles projet globales + index complet des MEMORY/CLAUDE
- Sous-modules core : [`src/syslog/MEMORY.md`](src/syslog/MEMORY.md) (Syslog/Pdu) | [`src/kernel/MEMORY.md`](src/kernel/MEMORY.md) (Kernel/Module/CliKernel) | [`src/kernel/injector/MEMORY.md`](src/kernel/injector/MEMORY.md) (DI) | [`src/cli/MEMORY.md`](src/cli/MEMORY.md) (Cli/Command) | [`src/finder/MEMORY.md`](src/finder/MEMORY.md) (FileClass/Finder)
- Consommateurs : [`../packages/@nodefony/http/MEMORY.md`](../packages/@nodefony/http/MEMORY.md) | [`../packages/@nodefony/framework/MEMORY.md`](../packages/@nodefony/framework/MEMORY.md)

---

## Service (`src/Service.ts`) — clé de voûte du framework

**Purpose** : Classe de base de tout service Nodefony. Kernel, Module, Controller, adapters ORM en héritent tous.

**Core Components**

- `name: string` — identifiant du service
- `container: Container | null` — DI container (injection)
- `kernel: IKernel | null` — récupéré depuis `container.get("kernel")`
- `syslog: Syslog | null` — logger structuré (auto-créé si absent du container)
- `#nc: Event | undefined` — EventEmitter privé (notificationsCenter)

**Constructeur**

```
Service(name, container?, notificationsCenter?, options?)
```

- `container` absent → `new Container()` créé automatiquement
- `notificationsCenter=false` → pas d'Event (mode silencieux)
- `notificationsCenter=null` → traité comme absent → nouveau Event créé
- `notificationsCenter=Event` → Event partagé (cross-services) → `#sharedNc=true`
- Syslog réutilisé depuis container si présent, sinon auto-créé (variable locale, pas champ)
- `options.events.nbListeners` : bus AUTO-CRÉÉ → appliqué tel quel ; bus PARTAGÉ → ne peut que
  RELEVER le plafond (`wanted > shared`, `Service.ts#Service.nc`), jamais l'abaisser. Le Kernel
  dimensionne le sien à 60 ; chaque Service qui y réécrivait son défaut 20 faisait crier
  `MaxListenersExceededWarning` au boot sans qu'il fuie quoi que ce soit — le dernier arrivé
  décidait. **Règle : un plafond posé sur une ressource qu'on ne possède pas ne se restreint
  jamais.**
- `options.events` supprimé de `this.options` après construction
- `notificationsCenter` mis dans container seulement si PAS de kernel (intentionnel) — et JAMAIS sur un `Scope` (écriture morte par requête : un Context en construit un par requête, personne ne l'y relit)

**Events — délégation vers `#nc` via getter privé `nc`**

- Getter privé `nc` : lance `Error: notificationsCenter not initialized` si `#nc undefined` — élimine le if/throw ×18
- Tous les EventEmitter standard : `on/off/once/emit/addListener/removeListener/removeAllListeners/prependListener/prependOnceListener/listeners/rawListeners/listenerCount/eventNames/setMaxListeners/getMaxListeners`
- `fire()` = alias `emit()` | `fireAsync()`/`emitAsync()` = async
- `listen(eventName, fn)` → bind le listener → pas traçable → non retiré à `clean()`
- `settingsToListen(opts, ctx)` → auto-wire clés `onFoo` comme listeners (non traçable)
- **Tracking** : `#trackedListeners: Map<event, listeners[]>` — tout ce qui passe par `on/once/addListener/prependListener/prependOnceListener` est tracé
- `off/removeListener` → détrace | `removeAllListeners` → vide la map
- **clean() avec Event partagé** : retire uniquement les listeners traçés de ce service → pas de fuite mémoire inter-services

**Logging**

- `log(pci, severity?, msgid?, msg?)` → `Pdu`
- `pdu.severity` = numérique (enum `SysLogSeverity`), `pdu.severityName` = string
- Severités : `EMERGENCY(0) ALERT(1) CRITIC(2) ERROR(3) WARNING(4) NOTICE(5) INFO(6) DEBUG(7)`
- Attention : c'est "CRITIC" pas "CRITICAL"
- `logger(pci)` = `console.debug` | `trace(pci)` = `console.trace`
- Attente/progression terminal : `cli/progress.ts` (`Spinner`, `ProgressBar`, `renderBar`) — écrit DIRECTEMENT sur le flux, JAMAIS par le Syslog
- Fallback si `syslog null` : `new Pdu(pci, severity, this.name, msgid, msg)` — moduleName = nom du service

**Container delegation**

- `get<T>(name)` → `null` si container null (no throw)
- `set<T>(name, obj)` → **throw** si container null
- `has(name)` → `false` si container null (no throw)
- `remove(name)` → **toujours `false`** (bug connu — Container.remove() retourne true mais Service l'ignore)
- `remove()` appelle `clean()` sur les enfants `instanceof Service`

**Cycle de vie**

- `initSyslog(env, debug, options?)` → initialise le syslog (dev/prod/test)
- `clean(syslog=false)` → null toutes les refs. `clean(true)` appelle `syslog.reset()`
- `clean()` idempotent

**Héritage**

- Étendre avec `class MyService extends Service`
- `super(name, container, notificationsCenter, options)` dans le constructeur
- `remove()` appelle `clean()` sur toute sous-classe `instanceof Service`

**Deps** : `Container`, `Event` (node:events), `Syslog`, `Pdu`, `IService`, `IKernel`

**Gotchas**

- `Service.remove()` retourne `true` si trouvé/supprimé, `false` sinon (propagé depuis Container)
- `options.events.nbListeners` sur un bus PARTAGÉ ne fait que RELEVER le plafond (cf § Service)
- `settingsToListen()` et `listen()` → listeners non traçés → PAS retirés à `clean()`
- `settingsToListen()` matche regex `^on(.*)$` — event name = la clé complète (`onFoo`)
- `pdu.severity` = number, `pdu.severityName` = string — ne pas confondre
- "CRITICAL" n'existe pas — c'est "CRITIC" dans SysLogSeverity
- NC dans container seulement si pas de kernel → intentionnel (kernel expose son propre NC)

---

## Container (`src/Container.ts`) — `implements IContainer`

**Purpose** : DI Container — registry de services + scopes hiérarchiques (aucune configuration).

**Interfaces** : `src/types/IContainer.ts` — `IContainer` + `IScope`

- `Container implements IContainer`
- `Scope extends Container implements IScope`
- `IService.container` typé `IContainer | null` (pas la classe concrète)

**Core**

- `id: string` — getter PARESSEUX (`#id`), compteur monotone base36 fabriqué à la 1ʳᵉ lecture : 0 chaîne/requête. Lecture seule sur la classe
- `services: DynamicService | null` — map des services (hérite de `protoService.prototype`)
- `scopes: Scopes | null` — `Map<name, Set<IScope>>` LAZY (null tant que 0 addScope ; un Scope est un Container → pas d'alloc morte/req). Registre = compter + tout refermer au `clean()`, jamais indexé par id

**Services API**

- `set(name, obj)` — stocke dans `services[name]` ET `protoService.prototype[name]` (héritage scopes)
- `get<T>(name)` → `T | null` — utilise `name in this.services` (inclut prototype chain)
- `has(name)` → `boolean` — utilise `name in this.services` (pas `!!value` — supporte valeurs falsy)
- `remove(name)` → `true` si trouvé/supprimé — utilise `name in this.services` (pas `!!get()`)
  → les scopes ouverts cessent d'hériter (proto partagé) ; leur surcharge PROPRE survit (pas de cascade)
- `keys()` / `entries()` — liste les services propres

**Configuration** (pas dans le conteneur)

- Aucun arbre de paramètres : chaque module lit sa config dans `this.options`
- `Kernel.onReady` gèle en profondeur les `options` de CHAQUE module (`freezeConfigTree`, `kernel/moduleConfig.ts`) APRÈS les écouteurs `onReady`, AVANT `initServers()` → aucune requête ne voit une config modifiable. Écriture = `TypeError`. Objets simples + tableaux seulement ; instances de classe épargnées ; parcourt aussi un objet déjà gelé EN SURFACE par son `defineModuleConfig`
- Une config se complète AU BOOT (`@nodefony/http` : `uploadDir`, `serialNumber`), jamais après `onReady`
- **Calque par requête** (`config/overlay.ts`, ADR-0012) : `overlayConfig(pkg, calque)` valide contre `Module.overlaySchema` (Zod strict = LISTE BLANCHE ; `null` = aucun calque), fusionne dans des objets neufs le long du seul chemin, gèle, range dans une `WeakMap<IScope, …>` (pas de champ sur `Scope`) · `useConfig(pkg)` = vue de la requête, sinon `module.options` par référence (0 alloc) · registre `Kernel.configRegistry` par nom de paquet, bâti au gel de `onReady` · `overlayField()` retire le `.default()` d'un champ repris (sinon le défaut s'injecte dans chaque calque)
- Registre typé `NodefonyModuleOverlay` (augmentable) : un module absent → `overlayConfig` ne compile pas
- Édition à chaud (dev) : `withResolvedPath` (copie sur écriture de `applyResolvedPath`) + `Kernel.replaceModuleOptions` (options ET registre) — jamais d'écriture en place
- Seul `@nodefony/http` déclare une liste blanche (`maxBodySize`, `upload.*` hors `uploadDir`) ; décision module par module dans ADR-0012

**Scopes**

- `addScope(name)` — déclare un scope (idempotent), retourne le bucket `ReadonlySet<IScope>`
- `enterScope(name)` → `IScope` — crée une instance Scope héritant du proto du parent ; sur un Scope, l'enfant chaîne sur `parent.services` (voit les services propres du scope parent)
- `Scope.set/remove` = propriété PROPRE seulement (le proto est partagé entre requêtes) · `Scope.reset()` LÈVE
- `protoService.prototype` sans prototype (`createProto`) → `has("toString")`/`get("constructor")` = faux/null
- `leaveScope(scope: IScope)` — `bucket.delete(scope)` PUIS `clean()` (un clean qui lève n'épingle pas le scope) ; no-op si pas ouvert ICI (2ᵉ appel, autre conteneur)
- `closed` (getter, `IScope`) = `services === null` : vrai après `clean()`/`leaveScope` ; aucun champ ajouté. `RequestContext.getScope()` écarte un scope `closed`
- `removeScope(name)` — nettoie tous les sous-scopes d'un nom
- `scopeCount(name)` → number — instances vivantes (sondes fuite/Studio ; NE PAS fouiller `.scopes` à la main)
- `Scope extends Container implements IScope` — `name`, `closed`, `hasOwn`, `own`
- ⚠️ `Scope` ADOPTE les protos parents (+6 % RPS A/B) : `Scope.set`/`remove`
  overridés **own-property only** — `Container.set` (écriture prototype) polluerait le proto PARTAGÉ
  du parent → service per-request visible cross-requêtes (data race). Ne pas « simplifier » ces overrides.

**Cycle de vie**

- `clean()` — `services=null`, nettoie tous les scopes
- `reset()` — `clean()` + recrée protoService → utilisable à nouveau

**Constructeur clone**

- `new Container(parent)` — hérite des services du parent (copie des propres, proto partagé)
- 2ᵉ argument = `adoptedProtoService` (@internal, canal `Scope`)

**Gotchas**

- `has()` et `remove()` utilisent `name in services` (pas `!!value`) — valeurs falsy (0, false, "") correctement gérées
- `set()` après `clean()` → throw "Container bad argument name" (message trompeur — vraie cause : services=null)
- `get(name)` retourne `null` si value est `null` (null stocké → `services[name] = null` → retourne null comme "absent")
- Service ajouté au parent APRÈS `enterScope()` → visible dans le scope (late binding via proto)
- `remove()` dans parent → propagé aux scopes ouverts

---

## Nodefony (`src/Nodefony.ts`) — classe statique singleton

**Purpose** : Point d'entrée unique au kernel. Remplace l'ancien objet `nodefony` global.

```typescript
import { Nodefony } from "nodefony";
Nodefony.version           // string — depuis package.json
Nodefony.getKernel()       // Kernel | null — avant boot = null
Nodefony.setKernel(k)      // appelé dans Kernel constructor
Nodefony.generateId()      // uuidv4 string — IMPRÉVISIBLE (requestId, jeton)
Nodefony.generateSortableId() // uuidv7 string — ORDONNÉ (clé primaire d'entité)
Nodefony.generateV5Id(name, ns?) // uuidv5 string
```

**Règle** : `private constructor()` — jamais instancier. `#kernel` est un champ privé statique.

**Gotchas**

- `getKernel()` retourne `null` avant `Kernel.start()` — toujours utiliser `?.`
- Ancienne API supprimée : `nodefony.kernel`, `nodefony.generateId()`, default export
- **UUIDv7 = `crypto.randomUUIDv7()` NATIF, import nommé** (`Nodefony.ts#Nodefony.generateSortableId`) — garanti par le plancher `engines` `^24.16.0 || >=26.0.0` ; ne JAMAIS redescendre le plancher sous 24.16 sans rétablir un repli (un import nommé absent tue le démarrage) → 0 dep.
  ⚠️ `randomUUID({version: 7})` **ne fait PAS un v7** : option ignorée en silence → v4 (nibble `4`).
- **v7 : PAS de monotonie intra-ms** (Node n'a pas le compteur RFC §6.2 ; mesuré ~50 % d'inversions sur
  20 000 tirages, 0 collision). Localité d'index acquise (préfixe 48 bits) mais **jamais trier par id**
  pour ordonner des créations → trier par `createdAt`. v7 **n'est pas un secret** (RFC : « MUST NOT be
  used as security capabilities ») → jeton imprévisible = `generateId()` (v4).

---

## index.ts — barrel ESM (`src/index.ts`)

**Règle** : zéro default export — tout est nommé. `import { X } from "nodefony"` uniquement.

**Exports clés** :

```typescript
// Classes
(Nodefony, Kernel, Module, CliKernel, Service, Container, Event, Syslog, Pdu);
// Erreurs
nodefonyError; // ← anciennement exporté comme "Error" (cassant)
// ORM
(Orm, Entity, Connector);
// DI
(Inject, injectable, services);
// Utils
(extend,
  typeOf,
  isArray,
  isPromise,
  isPlainObject,
  ownField,
  isFunction,
  isContainer);
// scanPage(scan, cursor, limit, accept) + MAX_SCAN (runtime/scanPage.ts) = LA pagination SCAN de TOUS les stores Redis (redis ×3 + RedisIdempotencyStore) — reprise d’un lot par EMPREINTE (cyrb53, 7 o/empreinte base64url), jamais par position (Redis recompose un lot rejoué → perte = faille #789) ; curseur sans clé (id de session ⇒ URL ⇒ journaux) ; malformé ⇒ jeté entier. Ne jamais recopier dans un store.
// ownField(v, k) = LA lecture d'un champ PROPRE d'une charge `unknown` (runtime/ownField.ts, feuille isomorphe) — jamais `(v as {k?})` ni getOwnPropertyDescriptor recopié
// Types (import type)
(IKernel, IService, IContainer, IScope, IModule, ISyslog);
(DynamicService, ProtoService, Scopes);
```

**Migration `nodefony` default → named** :

```typescript
// Avant (cassé)
import nodefony, { Kernel } from "nodefony";
nodefony.kernel; //  ← undefined
// Après
import { Nodefony, Kernel } from "nodefony";
Nodefony.getKernel();
```

**Types path** : `dist/types/src/index.d.ts` (après `npm run clean && npm run build` dans `src/nodefony`)

---

## JSON-RPC 2.0 (`src/jsonrpc/`) — les BRIQUES partagées par les deux portes

UNE définition pour le pair temps réel (`realtime/JsonRpcPeer.ts`) ET la porte MCP
(`@nodefony/ai`, `nodefony/mcp/server.ts`). On partage les briques, JAMAIS les machines : le pair est duplex
et répond lui-même par `send`, le MCP est sans état et rend un verdict HTTP.

<!-- prettier-ignore -->
| Symbole | Rôle |
| --- | --- |
| `JsonRpcError` | les 5 codes standard (§5.1). Nom public historique (était dans `mcp/protocol`, réexporté par lui) |
| `JsonRpcServerError` | `DEFAULT` -32000 (défaut de `RpcError`), `MIN`/`MAX` de la plage serveur. Le MCP PARTITIONNE la plage (-32000…-32019 hérité, -32020…-32099 réservé à la spec MCP) |
| `classifyJsonRpcFrame(v)` | `request`/`notification`/`response`/`invalid` — lectures de propriétés seules, 0 alloc. Ne juge PAS `params` |
| `isJsonRpcId` / `isJsonRpcErrorObject` | `id` chaîne\|nombre (jamais null) / `error` à code ENTIER + message chaîne |
| `jsonRpcRequest`/`jsonRpcNotification`/`jsonRpcSuccess`/`jsonRpcFailure` | fabriques — forme CONSTANTE (`params` toujours clé, omis du fil si `undefined`), `data` absent si non donné. `jsonRpcSuccess(id, undefined)` → `result: null` (§5 REQUIRED : sans lui, une action `void` laissait l'appelant attendre son délai) |
| `isNotification(m)` | `true` seulement SANS membre `id` (`id: null` n'en est PAS une) |

- 🔴 **Isomorphe, sens unique** : n'importe RIEN de `mcp/` ni `realtime/`, aucun `node:`.
  Garde : `tests/jsonrpcSingleSource.test.ts` lit le `dist/client` BÂTI (0 `node:`, 0 `mcp/`)
  et refuse tout code standard ou `-32000` en littéral, toute frame `{ jsonrpc: "2.0" }` ou
  comparaison `x.jsonrpc === "2.0"` écrite à la main hors de `jsonrpc/` (AST TypeScript,
  commentaires ignorés). Exclus : bancs, `realtime/nodefony/testing/`.
- **Réaction propre à chaque porte** : pair → frame `invalid` jetée + audit, jamais répondue ;
  une `invalid` `jsonrpc: "2.0"` SANS `method` qui porte l'`id` numérique d'un appel en attente
  le REJETTE aussitôt (`-32603` « réponse JSON-RPC invalide », ou l'`error` annoncée si bien
  formée) ; une frame d'un autre protocole ne règle rien. `NodefonySocket` ne lève sa notice
  « erreur globale » que pour une `invalid` SANS `id` lisible (la corrélée est déjà réglée).
  MCP → `400` ; `id` non entier jugé AVANT `params` (jamais renvoyé en écho).
- **Pair TOLÈRE `params` primitif** (charges de canal arbitraires, `notify(canal, "texte")`) ;
  le MCP le refuse. Lot (tableau) = `invalid` des deux côtés.

## Model Context Protocol — CONTRATS ici, mécanique dans `@nodefony/ai`

Le cœur ne garde que les types qu'un module implémente (`types/IMcpTool.ts`,
hook `IModule.getMcpTools?()`) et les briques JSON-RPC partagées (`src/jsonrpc/`).
Protocole, moteur, garde, collecte et appel des outils → `@nodefony/ai`
(`nodefony/mcp/`, internals dans son `MEMORY.md`) ; catalogue `nodefony_*` →
`@nodefony/devkit`. Le cœur n'importe JAMAIS `@nodefony/ai`.

## `nodefony doctor` (`src/kernel/checks/`) — statique par défaut, `--live` DEMANDE

Quatre fichiers, quatre responsabilités qui ne se mélangent pas :

| Fichier           | Rôle                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `runCheck.ts`     | COLLECTE (`collectDoctorReport`) + ligne de commande + `renderDoctorReport` (rendu + code) + `attachLive`. Ne met rien en forme.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `report.ts`       | Primitives PURES : `IExecution`, `DoctorFamily`, `TITLES`, `FAMILIES`, `COUNTED_FAMILIES`, `countFindings`, `skippedChecks`, `preventedChecks`, palette, repli, accord.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `renderReport.ts` | `rendreRapport(report, opts) → string[]`. PUR : largeur, couleur et instant INJECTÉS.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `live.ts`         | ÉTAGE 2 (`collectLiveReport`) : interroge les producteurs `IAdminApi` de l'app démarrée. Ne calcule RIEN.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `guards.ts`       | Famille `guards` (statique) : gardes ARMÉES (scripts `lint`/`typecheck`/`verify`, règles `REQUIRED_RULES` non coupées) + directives de sourdine EN LIGNE dans `nodefony/` et `frontend/` de l'app et de chaque module (`wiringTargets`) : sans raison → `check-silenced` (compte) ; `-- raison` OU bloc `//` contigu juste au-dessus (`reasonAbove`, écart ESLint assumé ; ligne vide/code/fin de ligne/bloc/autre directive le rompent) → `silencedNotices` (listé, hors verdict). Tolérés : tests, zones `ALLOWED_OFF` par segment du chemin SOUS le module, `ignorePatterns` du linter. Directives = `directives.ts` (feuille sans import, lue aussi par le banc) ; commentaires = `sourceComments` (même passe que `withoutComments`). |
| `stores.ts`       | ÉTAGE 2, famille `stores` (`--live --env <prod>`) : boot cible `inspect stores` (`inspectTarget`, partagé avec `gating`) + REJEU `resolveAutoStore`/`resolveExplicitStore` `{allowed:true}` sur `resolveInfra(targetEnvironment(env))`. Durable en `memory` ou `sqlite::memory:` → `store-volatile` (compte) ; SQLite local PAR DÉFAUT (`IAutoStoreResolution.localDefault`) → `store-local-default` (informatif) ; SQLite DÉCLARÉ → rien. Briques d'une même cause = 1 constat.                                                                                                                                                                                                                                                           |

- **Un contrôle rend DEUX choses** : ses `findings`, et son `execution` (`{ran, reason, short, unlock}`).
  Une liste vide ne vaut quitus que si `ran` est vrai — c'est la moitié du
  diagnostic que « 0 manquement » ne dit pas. Familles : `freshness`,
  `readiness`, `envCatalog` (sous-règle de `readiness`), `deps`, `wiring`,
  `migrations` et `firewall` (étage 2).
- `envCatalog` NE se rapporte PAS quand `readiness` est déjà sauté (`skippedChecks`
  dédoublonne) : sinon le bilan chiffré ne colle plus aux lignes affichées.
- **Le rendu produit le document ENTIER avant d'écrire** : c'est ce qui permet
  d'aligner sur le plus long titre, de regrouper les sautés par raison
  (`groupByReason`) et de faire tenir le bilan sur une ligne — ou de l'empiler.
- **Couleur = `doitColorer(env, isTTY)`** (`NO_COLOR` gagne, puis `FORCE_COLOR`,
  sinon TTY). `clc` émet TOUJOURS (`validateStream: false`) : c'est ici que la
  porte se ferme, pas dans `colors.ts`.
- `--strict` (ou `CI` posé) fait échouer sur un contrôle SAUTÉ ; `--no-strict`
  énonce une absence voulue. Sans lui : 0 par défaut, un sauté n'est pas un manquement.
- **`--live` = étage 2** : `CliKernel` laisse alors la commande BOOTER
  (`kernelEvent: "onPostReady"`, aucun port — `Kernel.initServers` respecte le
  profil console). `live.ts` appelle `callAdminEndpoint` sur `orm/migrations` et
  `security/firewall`, et rend `summary` + `nextActions[0].command` TELS QUELS.
  Rien n'est recalculé : le core ne peut de toute façon importer ni l'ORM ni la
  sécurité, et une seconde vérité divergerait. `attachLive` REMPLACE les deux
  entrées d'`execution` (les ajouter à côté afficherait deux états pour un
  contrôle). Un producteur absent, un 501 `NF_MIGRATE_NO_MIGRATIONS` (base sans
  migrations versionnées) ou un format inattendu ⇒ `ran: false` avec sa raison —
  jamais un quitus. `readLive()` ne lève JAMAIS : le rapport statique est
  justement celui dont on a besoin quand l'app va mal.
- **NON DEMANDÉ ≠ EMPÊCHÉ** (`IExecution.onDemand`) : l'étage 2 sauté faute de
  `--live` est RAPPORTÉ (ce n'est pas un quitus) mais ne pèse pas sur le code de
  sortie ; un `--live` demandé qui échoue, si. `preventedChecks` rend la
  distinction en UN endroit — code de sortie ET bandeau du rendu. Sans elle,
  `--strict` (armé d'office par `CI`) faisait échouer `doctor` dans toute chaîne
  automatisée, application générée comprise.
- **UN SEUL compte** : `countFindings` (`report.ts`) sert le code de sortie, le
  bilan chiffré et MCP ; `passedCheckCount` itère `COUNTED_FAMILIES`.
  Les deux avaient été écrits en dur ailleurs et ont divergé au premier ajout —
  le sommaire montrait deux échecs quand le bilan en annonçait un.
- **3 portes, 1 rapport** : CLI (fast-path `CliKernel`), `--json`, MCP
  (`nodefony_check` → verdict `ok` | `ok-mais-incomplet` | `manquements`).
- ⚠️ `--help` est reconnu PAR LE PARSEUR (commander ne voit jamais la commande,
  le fast-path la prend avant). Le gate `standaloneOptions.test.ts` l'exclut de
  la comparaison parseur ↔ `addOption` : commander le publie d'office.

---

## OAuth (`src/oauth/`) — protocole PUR, deux rôles symétriques

Aucune crypto, aucun socket : composer des URL, juger un document, en composer un.
Au cœur parce que **deux couches qui ne se voient pas** partagent chaque règle —
`@nodefony/security` (qui LIT) et `@nodefony/framework` (qui SERT), lequel
n'importe JAMAIS security. Hors de `mcp/` : le MCP n'en est qu'un consommateur.

| Fichier                  | Rôle                   | Symboles                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `protectedResource.ts`   | serveur de RESSOURCE   | `canonicalResourceUri`, `protectedResourceMetadataPath/Url`, `buildProtectedResourceMetadata`, `buildBearerChallenge`, `authorizeProtectedResource`, `ACCESS_TOKEN_VERIFIER`, `ACCESS_KEY_VERIFIER` (clés d'API, portes qui les acceptent) ; balayage des portes déclarées : `protectedResourceScan.ts#collectProtectedResources` |
| `authorizationServer.ts` | serveur d'AUTORISATION | `canonicalIssuer`, `authorizationServerMetadataPath`, `issuerMetadataUrls`, `validateIssuerMetadata`, `buildAuthorizationServerMetadata`, `extractScopes`, `JWKS_PATH`                                                                                                                                                            |

- 🔴 **La PUBLICATION fait autorité, la LECTURE en dérive** :
  `issuerMetadataUrls()[0]` est composée par `authorizationServerMetadataPath()`,
  jamais par un littéral. Deux copies du chemin bien connu produiraient un `404`
  que chacun interpréterait comme « pas d'autorisation ici ». Verrouillé par la
  suite « la boucle » (`tests/authorizationServer.test.ts`).
- **Insertion, pas concaténation** (RFC 8414 §3.1 / 9728 §3.1) : le suffixe se
  place ENTRE l'hôte et le chemin. Un émetteur `https://h/tenant1` publie sous
  `/.well-known/oauth-authorization-server/tenant1`.
- **Égalité STRICTE de l'émetteur** (§3.3) = la garde centrale de la lecture :
  sans elle, un document servi par `attaquant` se déclarant `honnête` ferait
  vérifier des jetons avec SES clés.
- **Ce qu'on publie est réduit à ce qui est VRAI** : `response_types_supported`
  et `grant_types_supported` **vides** — Nodefony n'a pas de flux OAuth. Omettre
  le second annoncerait `["authorization_code","implicit"]` par défaut (§2).
  `jwks_uri` en https obligatoire, des deux côtés.
- `canonicalIssuer` **lève** sur tout ce qui n'est pas une URL https sans requête
  ni fragment → ne jamais l'appeler dans un `supports()` d'authenticator
  (le firewall l'appelle HORS de son bloc de rattrapage).

---

## Event (`src/Event.ts`)

→ Étend `node:events` EventEmitter. Ajoute : `fire()`, `fireAsync()`, `emitAsync()`, `listen()`, `settingsToListen()`.

---

## Syslog

→ Voir [`src/syslog/MEMORY.md`](src/syslog/MEMORY.md)

---

## `nodefony/bundler` (`src/bundler/`) — socle de build publiable

Source UNIQUE de la config rolldown (packages du repo ET apps `create app`). TOUTES les configs
importent le subpath publié `nodefony/bundler` (dogfooding — l'app dev racine = template vivant),
SAUF le core qui importe sa SOURCE en relatif (`./src/bundler/index` — œuf-poule : pas de dist
avant son propre build). Prérequis des consommateurs = core buildé (ordre turbo ; un build isolé
après clean TOTAL échoue au chargement de config → builder le core d'abord). Une app utilise :
`import { defineNodefonyRolldownConfig } from "nodefony/bundler"` + `externalDeps: true`
(externalise `dependencies`+`peerDependencies` de SON package.json, + TOUT `@nodefony/*` même non déclaré (anti-dédoublement de singleton) — les packages du repo gardent
leur liste explicite auditée par `nodefony-check-externals`). Entrée rolldown SÉPARÉE
(`dist/node/bundler/index.js`), JAMAIS réexportée par `src/index.ts` (elle importe `rolldown`,
peerDep OPTIONNELLE). Invariants gravés : nom propre toujours externe (anti self-import),
side-effect `reflect-metadata` préservé, `nodefony` exact-match only. Tests `tests/bundler.test.ts`.
Rapport de build : option `buildReport` (défaut vrai) → `devtools: { mode: "report" }` par `buildReportDevtools` (`src/bundler/buildReport.ts`, SANS import rolldown → seul morceau du socle réexporté par `src/index.ts`, pour le builder Vite du front). Clé OMISE si coupé (`exactOptionalPropertyTypes` refuse `devtools: undefined` — le build des `.d.ts` client en tombait). Écrit à la fermeture du bundle sous `<cwd>/node_modules/.rolldown/report/<outDir>/` ; octets AVANT minification ≠ budget gzip (`size:check`).

## `nodefony/testing` (`src/testing/`) — outillage de test publié

Sous-chemin exporté, importé par les tests de **toute application générée**.

- `nodefonyBin()` — le lanceur, résolu par le framework (`src/cli/nodefonyBin.ts`, ré-exporté ici).
  Jamais `node_modules/.bin/nodefony` : sous Windows npm y écrit un `.cmd`, que Node refuse.
- `runningAppPort(root?)` — port de l'application démarrée, **ou une erreur qui dit quoi vérifier**.
  🔴 Jamais de repli `?? 5151` : un port de repli fait interroger le premier serveur venu, et le
  verdict porte alors sur LUI (vécu : superviseur orphelin → 404 sur toute une suite).
- `createTestModule(opts?)` — module jetable portant conteneur + bus, pour éprouver un service SEUL.
  ⚠️ Pas de résolution par conteneur (`@Inject` passe par `Nodefony.getKernel()`, absent ici) : un
  test unitaire DONNE la dépendance au constructeur.
- `startSpareApp({port, httpsPort?, env?, root?, timeoutMs?})` → `{port, output(), stop()}` —
  exemplaire JETABLE dans un état choisi (schéma en retard, dépendance absente). `port: 0` (+ `httpsPort: 0`) =
  noyau attribue, port LU dans l'état publié dont `pid === child.pid` (jamais un port tiré d'avance : course,
  et deux tirages peuvent coïncider) ; la garde `assertNoConflictingRuntime` compte un `0` déclaré comme
  disjoint (`declaredPorts(env, { kernelAssigned: true })`). Attend `/livez`,
  lève avec la sortie si le process meurt. Chef de groupe ; arrêt = `stopChildTree` (`testing/stopChildTree.ts`) :
  `stop()` → SIGKILL ; `stop({ graceful: true, graceMs? })` → SIGTERM puis SIGKILL après grâce (10 s) — seul moyen
  qu'un `--cpu-prof` s'écrive. Rend `graceful | forced | already-exited` (Windows → `forced`). 🔴 JAMAIS
  `nodefony stop` pour arrêter un jetable : il arrête TOUS les process du projet, serveur de dev compris.
  🔴 **Sa raison d'être est `stop()`, pas le `spawn`** : un second exemplaire écrase
  `node_modules/.cache/nodefony/{runtime,readiness}.json`, et `runningAppPort()` désigne alors le
  jetable puis LÈVE — la panne tombe sur le cas SUIVANT. `stop()` restaure les deux fichiers, y
  compris leur absence. Le port est IMPOSÉ, jamais découvert (même raison que `runningAppPort`).

## Langue (`src/runtime/locale.ts`) — choix UNIQUE, isomorphe (barrel + `nodefony/client`)

- `lookupLocale(requested, available, fallback)` : RFC 4647 §3.4 Lookup (`de-CH` → `de` → `fallback`), liste demandée = ordre de préférence ; ne lève jamais, jamais vide. `createLocaleLookup(available, fallback)` = index `Map` bâti 1× pour un ensemble fixe. `canonicalLocale(x)` : `Intl.getCanonicalLocales`, `_` → `-`, > 35 car. ou invalide → `null`. Consommateurs : notification (#85), négociation `Accept-Language` (#379) — jamais une 2ᵉ règle.
- Clé app `locale` : défaut `DEFAULT_LOCALE` = `en`. Normalisée dans `defineConfig.ts#normalizeAppLocale` (après les surcharges `NF__APP__*`, avant Zod) : `fr_FR` → `fr-FR` + WARNING ; invalide → `en` + ERROR (`AppEnvOverrideReport.errors`, surfacé par `Kernel.surfaceAppEnvOverrides`) — jamais un refus au boot.

## Livraison sortante (`src/delivery/DeliveryQueue.ts`) — file d'envoi COMMUNE (ADR-0031 N6)

- `DeliveryQueue<T>` : file bornée + parallélisme + réessais `backoffMs` (5 s ×2, plafond 5 min) + identifiant stable + compteurs S9 (`sentTotal`/`droppedTotal`/`failedTotal`, getters, 0 alloc) + `pending`/`inFlight`. Consommateurs : `WebhookDispatcher` (security), module notification (#84), planificateur au calendrier (#998).
- `DeliveryQueue<T, C = undefined>` · `enqueue(payload, context?, { delayMs }?)` : le contexte (destinataire d’un webhook) voyage À PLAT dans l’essai (`job.context: C | undefined`, rangé et rendu par `restore`) — 1 objet par message, jamais d’enveloppe `{ ep, event }`.
- Protocole INCONNU : `send(job)` rend `sent|retry|failed|cancelled`. Classement HTTP = `classifyDelivery` (security, à côté de `fetchPublic`).
- Borne `maxQueue` = prêts + réessais en ATTENTE (mémoire ≤ maxQueue + maxConcurrent). Réessai admis jamais jeté à sa reprise. Message jeté : 0 alloc sans `onSettled`.
- Attente : anneau `CircularBuffer` (16 cases puis double) — jamais `Array.shift()` (O(n) : 8,5 s → 1,0 s sur 100 000 en file). Délai > `MAX_TIMER_DELAY_MS` (2³¹−1) → tranches (`setTimeout` partirait tout de suite).
- Crochets : `store` (`put` au dépôt/replanification, `remove` au règlement ; `restore()` s'arrête à la place manquante SANS jeter) · `onSettled(job, sent|failed|cancelled|dropped)` = lettres mortes · `onSaturated` (1ʳᵉ perte puis 1/100) · `onError` (tout ce qui lève).
- Gotchas : `#process` ne rejette JAMAIS (un crochet qui lève → `onError`, un `onError` qui lève → avalé) · planificateur synchrone, double rappel, ou qui lève → gardés · réglages hors bornes → `RangeError` à la construction · `delayMs` non fini/négatif → `RangeError` · enregistrement corrompu à `restore` → assaini.
- Coût mesuré (A/B contre l’ancien dispatcher webhooks, profil CPU comparé) : ≈ +0,6 µs par livraison = la couche `async` de la frontière générique (`.then` à la place : aucun gain, écarté ; anneau préalloué : pénalise les petites files, écarté) ; perte refusée ≈ 7 ns ; 20 000 en file −50 %, 100 000 −89 %.
- Preuves : `src/tests/deliveryQueue.test.ts` (49, aux limites). Ne PAS fusionner avec `BackplanePublishQueue` (realtime) : bornée en OCTETS, au plus un envoi, sans réessai, canaux prioritaires — autre règle, même vocabulaire S9.

## Registre des désinscriptions (`src/delivery/IUnsubscribeStore.ts`) — ADR-0031 N8

- `IUnsubscribeRecord` (#989 D10-D14) : clé `(channel, recipient, topic)` + `source` (`UNSUBSCRIBE_SOURCES` : `one-click`|`page`|`mailto`|`api`) + `messageId: string|null` + `createdAt` (ms, > 2³²). Liste de SUPPRESSION : pas de colonne d'état, re-consentement = `remove`. Sujet réservé `UNSUBSCRIBE_ALL_TOPICS` (`*`) = tout le canal. Bornes = `UNSUBSCRIBE_FIELD_LENGTHS` (canal 32, destinataire 254, sujet 64, message 64, origine 16) — SEULE source, colonnes ORM dessus.
- `IUnsubscribeStore` : `add(record)` → `true` si nouveau (idempotent : la 1ʳᵉ ligne reste, origine comprise ; concurrent = un seul `true`) · `has(channel, recipient, topic)` = ce sujet OU `*` (une lecture) · `get(clé exacte)` (`*` non étendu) · `remove(clé exacte)` (retirer un sujet laisse `*`) · `count`. Comparaison EXACTE (casse comprise) : la normalisation est au CANAL (`recipientOf`), jamais au rangement — un interclassement MySQL insensible déroge, le banc le dit.
- `MemoryUnsubscribeStore` : référence de TESTS (canal → destinataire → sujet → refus, `has` 0 alloc). **Jamais enregistré** au registre : sans base, pas de publicité.
- Registre `registerUnsubscribeStore(nom, fabrique)` / `getUnsubscribeStoreFactory` / `listUnsubscribeStores` : même nom que la boîte d’envoi (`drizzle`, `mongoose`) ; fabrique paresseuse. Fabriques posées par `@nodefony/drizzle` et `@nodefony/mongoose` (`registerStores.ts`) sur `RepositoryUnsubscribeStore` (orm-core), entité `delivery_unsubscribe`.
- Banc UNIQUE : `src/tests/support/unsubscribeStoreContract.ts` (`runUnsubscribeStoreContract({store, clear})`) — chaque colonne relue par `get` (date > 2³²), `*`, canaux distincts, 4 origines, bornes `UNSUBSCRIBE_FIELD_LENGTHS`, non-ASCII, concurrent.

## Client isomorphe (`src/client/`) — subpaths navigateur

Build rolldown dédié (`createClientConfig`, `tsconfigClient.json` `types:[]`), shims `node:util/events/cli-color`, sortie `dist/client/`.

- **`nodefony`** (cond. `browser`) + **`nodefony/client`** : barrel browser (NodefonySocket, Pdu, Syslog, Tools…). Bundle ~28,6 KB gz (budget 30). **Ne JAMAIS** réexporter sip/media/debugbar/syslog depuis `client/index.ts` (exploserait le barrel).
- **`nodefony/syslog`** (`client/syslog/index.ts`) : règles de LECTURE des journaux (`pduProtocol`, `pduFlowStep`/`FLOW_STEPS`, `pduIsConsole*`, `pduIsModuleExcluded`, `consoleRequestIds`, `parseAccessLine`, `accessStatusFamily`, `frameIndexOf`). Visualiseurs seulement (Studio ; la barre les prend en relatif) → hors du barrel client (−1,4 KB gz par page). Le serveur les lit depuis `nodefony`. L'ÉMISSION (`installSyslogUplink`, `installErrorCapture`) reste dans `nodefony/client`. Garde `tests/syslogSubpath.test.ts`.
- **`nodefony/cbor`** (`client/cbor/index.ts` → `realtime/codec/`) : codec CBOR RFC 8949, ISOMORPHE (`tsconfig.shared.json`, 0 dep, 0 `eval`, 0 `Buffer`), contrat public = `encodeCbor`, `decodeCbor(bytes, { maxDepth })`, `CborError` (extends `TypeError`, `.position`), `CBOR_PROTOCOL = "nodefony.jsonrpc.cbor.v1"`. RÈGLE : `decode(encode(v)) ≡ JSON.parse(JSON.stringify(v))` (encodeur = algo ECMA-262 `SerializeJSONProperty` : `toJSON`, `NaN`→`null`, `Map`/`Set`→`{}`, clé `undefined` omise, ordre `Object.keys` JAMAIS trié) ; exception `Uint8Array` (et `Buffer`, testé AVANT `toJSON`) → octets ; tout AUTRE conteneur d’octets (tableau typé, `DataView`, `ArrayBuffer`) → REFUS qui nomme le geste, règle unique `codec/binaryView.ts` partagée avec le codec JSON à octets (parcours strict + replacer). Décodeur = profil JSON + octets : étiquettes refusées, indéfini accepté, doublons + UTF-8 invalide + octets en trop refusés, `__proto__` = propriété propre, longueurs confrontées au reste AVANT d'allouer. Gotchas : octets décodés = VUE sans copie sur l'entrée (ne pas recycler le tampon) ; résultat d'encodage court = vue sur une arène qui AVANCE (jamais réécrite, retient ≤ 32 Ko) ; arène + cache de clés alloués au PREMIER usage (`cborLazy.test.ts`) ; flottants au plus court (f16) → décodage de nombres ~2× plus coûteux mais 2,6× moins d'octets. Hors du barrel client (budget) : garde `tests/cborSubpath.test.ts`. Banc `micro-cbor-codec.mjs` (skill load-test). Doc `docs/cbor.md`, décision ADR-0022 §2.
- **NodefonySocket (lib cliente réutilisable)** : pub/sub (`on/off/subscribe` ref-compté) + `request(method,params,options)` (req→rép JSON-RPC, Promise id-matchée ; options = délai ms, défaut 30 s, ou `{timeoutMs,signal,onProgress}` → `$/cancelRequest`/`$/progress`) + `callStream` (LLM). Helper `ping(timeoutMs=5000)` → `{...nodefony:kernel:ping, rtt}` (RTT mesuré client ; type `KernelPingResult`). RÈGLE : le générique realtime vit ICI (Studio/debugbar/apps partagent), pas dupliqué par front. Test `tests/NodefonySocketPing.test.ts`. **Détenteurs** : `hold()` → fonction `release` ; dernier relâché ⇒ `disconnect()` en microtâche, SAUF socket ouverte par `connect()` public (`_openedByOwner`, propriétaire = noyau/Provider). Contrats d'une zone composés par `A & B` (`DeclaredRouteKeys` lit par `as`, sinon `keyof` absorbe la route écrite). Option `headers` (Node seul) : `BrowserWsTransport.ts#withHeaders` construit `new WebSocket(url, { protocols, headers })` (extension undici) par `Reflect.construct` + `instanceof` (le type DOM l'ignore) ; navigateur → `TypeError` constatée à la construction, `openSocket` passe en `error` sans retenter ; `fetchProbe` reçoit les mêmes en-têtes (sinon session cookie = faux refus). Test `tests/NodefonySocketHeaders.test.ts` (serveur `node:http` nu qui refuse en 401).
- **`Error.toJSON` est déclarée OPTIONNELLE** (`types/globals.ts`) alors que `Error.ts` la POSE au runtime sur `Error.prototype`. L'imposer augmentait le type standard `Error` de tout le graphe et rendait **incompilable toute classe tierce écrivant `implements Error`** — constaté sur `HttpErrorResponse` d'`@angular/common` (TS2420), ce qui suffisait à interdire `@angular/*` dans un graphe de types Nodefony. `nodefonyError` la redéclare CERTAINE (`declare toJSON`, aucun code émis) : le seul appelant du dépôt (`error-renderer.ts`) passe par elle.
- **Socle agnostique des liaisons de vue (`client/realtime/observe.ts`)** : `connectShared({url|client})` → `{socket, owned, start()}` (précédence `client` sur `url`, `connect()` idempotent au rejet avalé, **jamais** de `disconnect()`) + `observe{State,Identity,Reconnect,Channel,ChannelData,ChannelStats,AdaptiveChannel,Syslog,Notices,NoticeLog}` + `adaptiveRebindKey(base,ms,enabled)`. Forme UNIQUE : `observeX(client, …args, emit) → dispose`, `emit` reçoit la valeur courante à la souscription (sauf `observeReconnect` : un événement ne se rejoue pas). RÈGLE : une liaison de vue ne contient QUE la traduction rappel+libération → réactivité locale ; anneaux (syslog 500, notices 50), filtres, format coalescé `{logs,dropped}` et canal par défaut vivent ICI. `nodefony/react` et `nodefony/vue` s'y réduisent entièrement, les 4 gabarits d'app aussi. Test `tests/clientObserve.test.ts`.
- **`nodefony/vue`** (`client/vue/index.ts`, peerDep `vue >=3.5` OPTIONNELLE, externe au bundle) : plugin `nodefonyVue` (`app.use(nodefonyVue, {url|client})` → `provide(nodefonyClientKey, markRaw(socket))` + `start()`) + 12 composables `useNodefony*`, MÊME surface que `nodefony/react` (dont `useNodefonySnapshot`, ajouté aux DEUX). Rend des `Readonly<Ref<…>>` ; canal/cadence en `MaybeRefOrGetter` (remplace `deps`). 3 règles propres à Vue : client **`markRaw`** (jamais `ref()` → proxy = égalités cassées + interception par accès) · libération par **`onScopeDispose`** (couvre `effectScope()` hors composant, pas `onUnmounted`) · **hors portée → throw** (une fuite d'abonnement ne se voit PAS à l'écran). `useNodefony()` hors plugin → throw, jamais d'adresse devinée. Tests `tests/clientVue.test.ts` (11, harnais `app.runWithContext` + `effectScope`, 0 DOM) ; surface `tests/clientSubpathSurface.types.test.ts`. Doc `docs/vue-composables.md`.
- **`nodefony/angular`** (`client/angular/index.ts`, peerDep `@angular/core >=20` OPTIONNELLE, `@angular/*` externe au bundle) : `provideNodefony({url|client}) → EnvironmentProviders` (`makeEnvironmentProviders` + jeton `NODEFONY_CLIENT`) + 12 fonctions `injectNodefony*`, MÊME surface que React et Vue. Rend des `Signal<…>` ; canal/cadence en `Source<T> = T | (() => T)` (un `Signal` EST une fonction). 🔴 **ZÉRO décorateur Angular publié** : un `@Injectable` doit être TRANSFORMÉ par le compilateur Angular ⇒ publier des décorateurs imposerait `ng-packagr` (partial compilation + linker), une 2ᵉ chaîne de build et un couplage aux majeures d'Angular ; non compilé il marche parfois en dev (si `@angular/compiler` est chargé) et **casse en prod**. Forme = celle d'Angular lui-même (`provideHttpClient`, `takeUntilDestroyed`). N'affecte PAS l'app : ses décorateurs sont compilés par `@analogjs/vite-plugin-angular`. 3 règles propres : **connexion ouverte HORS ZONE** (`inject(NgZone).runOutsideAngular` — sinon `zone.js` relance une détection GLOBALE à chaque trame : canal 10 Hz = 10 détections/s pour toute l'app) · **refus IMMÉDIAT** d'une adresse absente (`connectShared` appelé dans `provideNodefony`, pas dans la fabrique paresseuse) · **libération par le contexte d'injection** (`DestroyRef` si source constante — 0 `effect` alloué ; nettoyage d'`effect` si source signal). `injectNodefony()` hors fournisseur → throw, jamais d'adresse devinée. Tests `tests/clientAngular.test.ts` (11, `@vitest-environment jsdom` + `import "@angular/compiler"` + `createApplication()` — un injecteur à la main NE SUFFIT PAS, `effect()` y lève `NG0201`) ; surface `tests/clientSubpathSurface.types.test.ts`. Doc `docs/angular-services.md`.
- **`nodefony/svelte`** (`client/svelte/index.ts`, peerDep `svelte >=5.7` OPTIONNELLE, `svelte*` externe au bundle) : `configureNodefony({url|client})` (état de MODULE — Svelte n'a pas de contexte applicatif) + 12 liaisons `nodefony*`, MÊME surface que les 3 autres. 🔴 **ZÉRO rune publiée** : `$state`/`$effect` sont des constructions du COMPILATEUR (fichiers `.svelte`/`.svelte.ts` seulement) ⇒ les publier imposerait au consommateur de compiler `node_modules` (que le plugin svelte ne fait PAS par défaut), donc condition d'export `svelte` + `svelte-package` + couplage aux versions du compilateur. Passe par **`createSubscriber`** (`svelte/reactivity`, `@since 5.7`) : objet ORDINAIRE réactif, bâti par rolldown comme les 3 autres. 2 formes : **valeurs** → `Reactive<T>` lu `.current` (8) · **`onMessage`** → rendent un teardown pour `$effect` (`nodefonyChannel`, `nodefonyNotifications`, `nodefonyAdaptiveChannel`). 🔴 **L'abonnement est PARESSEUX** — pris au 1ᵉʳ `.current` lu DANS UN EFFET, rendu quand tous les effets lecteurs meurent : SEUL écart de comportement des 4 fronts (les 3 autres s'abonnent au montage), mesuré (composant qui ne lit rien ⇒ 0 trame `subscribe`). Forme non paresseuse = `$effect(() => nodefonyChannel(...))`. Changement de canal : **`+b` PUIS `-a`** (inverse de Vue/Angular, aucun trou). Tests `tests/clientSvelte.test.ts` (`@vitest-environment jsdom` + fixtures `.svelte` COMPILÉES montées/démontées — un harnais qui imiterait les effets mesurerait le harnais). ⚠️ `vitest.config.ts` du cœur : 3 alias EXACTS (`/^svelte$/`, `/^svelte\/reactivity$/` → `index-client.js`, `/^svelte\/internal\/init-operations$/` → `init-operations.js`) — Svelte publie 2 constructions par condition d'export, vitest prend la SERVEUR où `mount()` lève (`init-operations` serveur, Svelte ≥ 5.60 : `invalid_bundler_config`) ; un alias par PRÉFIXE détournerait `svelte/internal/client`. Doc `docs/svelte-reactivite.md`.
- **NodefonyLogin (`client/auth/NodefonyLogin.ts`)** : `new NodefonyLogin(opts?)` (famille `NodefonySocket`/`NodefonySse`, AUCUNE fabrique) = déroulé de connexion PUR, sans DOM : `step` `identifier→password→mfa→authenticated`, `pending` (2ᵉ action ignorée), `error` CLASSÉE (`credentials`/`throttled`+`retryAt`/`network`/`server`/`cancelled`/`unsupported`), `providers` (lazy, `loadProviders()` 1 requête, rejouée après échec), `passkeyAvailable` CONSTATÉ (`parseRequestOptionsFromJSON` + `credentials.get`, pas `PublicKeyCredential` seul ; signataire injectable `passkey`). `offerPasskeysOn(input)` = passkeys DANS le champ (médiation conditionnelle) : défi au 1ᵉʳ `pointerdown`/`keyup`, JAMAIS au `focus` (les écrans le posent eux-mêmes ⇒ une session par visiteur) ; l'attente ne tient pas `pending` ; toute autre action l'abandonne (`#stopAutofill`) et attend son défi en vol (`#autofillRequest` : son cookie écraserait celui de la connexion). Tests `clientPasskeyAutofill.test.ts`. `getState`/`subscribe` = propriétés FLÉCHÉES (passées telles quelles à `useSyncExternalStore`). 429 : en-tête `Retry-After` > `body.retryAfter` > `body.error.retryAfter` > défaut 30 s ; bloqué ⇒ aucune requête avant `retryAt`. 202 `mfaRequired` = AUCUNE session (le cookie n'arrive qu'au bon code). Déballe `{result}`. 401 relayé TEL QUEL (anti-énumération). Ne redirige jamais, ne mémorise rien. `logout()` rend `logoutUrl` du fournisseur (à suivre). Liaisons : `observeLogin()` au socle → `useNodefonyLogin` (React, Vue), `nodefonyLogin` (Svelte, `.current`), `injectNodefonyLogin` (Angular), toutes `{state, flow}`. Chemins = constantes `runtime/authRoutes.ts` (`AUTH_API_BASE`, `WEBAUTHN_API_BASE`, `OAUTH2_API_BASE` + routes) — les monteurs du module framework posent `const base = <CONSTANTE>` (gate `security/tests/unit/authLoginPath.test.ts`) ; les gabarits : `src/tests/authLoginPath.test.ts` (toute route de session écrite = une constante ; aucune page ne `fetch` les routes à la main). Tests `clientNodefonyLogin.test.ts` (23) + un cas par liaison (`clientReactLogin`, `clientVue`, `clientSvelte`, `clientAngular`).
- **NodefonyKernel (`client/NodefonyKernel.ts`, ADR-0007)** : `new NodefonyKernel(opts?)` (famille `NodefonySocket`/`NodefonySse` ; aucune fabrique) → registre typé (`get`/`set`/`has`), cycle `created→booting→ready→terminated` **jamais régressif**, événements `onBoot`/`onReady`/`onIdentityChange`/`onVisibility`/`onOnline`/`onTerminate`. **COMPOSE un `Service`, n'en hérite PAS** : `Service.get/set` est la façade du container (`get<T>(name:string):T|null`), le registre du kernel est typé et fermé ⇒ hériter = TS2416. `boot()` idempotent par la **promesse en vol** (`#booting`) — couvre l'appel CONCURRENT, qu'un simple drapeau de fin rate. 🔒 **D9, règle de sécurité** : `setIdentity({key,data?})` — `disconnect()` UNIQUEMENT si `previousKey !== null && previousKey !== key` (vrai changement de compte : la socket a gravé l'identité au handshake, le pont `api.request` rejouerait avec l'ancien jeton — fuite vécue en prod) ; `connect()` **hors** de cette garde (couper au 1ᵉʳ chargement romprait les requêtes en vol → écran en attente). Clé inchangée = profil rafraîchi en silence, 0 événement. Pont navigateur lazy (`#unbind: null`), **`pagehide`** (pas `beforeunload`, bfcache), tout débranché par `terminate()` — sonde `browserListenerCount` (0 après mort). **Composition au CONSTRUCTEUR** (une application câble ses magasins avant de démarrer), `boot()` ne fait que CONNECTER — et `connectOnBoot:false` quand la socket est authentifiée (elle s'ouvre au login, pas au démarrage : sinon connexion anonyme). `INodefonyKernel` **publié** par le barrel depuis que Studio l'exerce (D11.4) — le gate `clientSurfaceExercised` en est la preuve mécanique. 4 défauts du contrat tombés à l'exercice : registre typé sur la CLASSE `NodefonySocket` (l'interface n'a ni `connect`/`disconnect`/`state`/`identity`, et `NodefonyProvider` exige la classe) · `setIdentity` ajouté (sans lui D9 était inapplicable) · `log` → **`syslog`** (`Service.log()` est la méthode d'écriture) · composition différée au `boot()` alors qu'une application en a besoin avant (révélé par le PORTAGE, pas par l'implémentation). Coût bundle **+0,57 KB gz**. **Bus typé** : `NodefonyKernelEvents` (6 noms → tuples d'arguments, FERMÉ, réservé au noyau) + `NodefonyAppEvents` (vide, OUVERT par augmentation) ; `on`/`off` acceptent les deux, `fire` seulement les événements d'application — un nom du noyau lève `TypeError` (`RESERVED_EVENTS`, enregistrement typé : un 7ᵉ événement non réservé ne compile pas). `fire` = surcharge typée + signature d'implémentation `(string, ...unknown[])` : un rest typé par conditionnel générique ne s'étale pas (TS2488). `off()` au contrat ; `on`/`off`/`fire` **inertes une fois terminé** (`terminate()` appelle `Service.clean()`, après lequel le bus lève). Liaisons de vue : `kernel` 3ᵉ source des 4 fournisseurs (précédence kernel > client > url, UNE fois dans `connectShared`), `observeKernelState`/`observeKernelIdentity` au socle (identité suivie par COMPTE). **Cycle des services** (contrat structurel `INodefonyKernelService`, 3 méthodes FACULTATIVES, lues par `Reflect` au moment d'appeler) : `boot()` = événement `onBoot` → `onBoot(kernel)` de chaque service dans l'ordre d'ENREGISTREMENT, **attendu** un par un → socket → `onReady` ; `terminate()` = événement `onTerminate` → en ordre **INVERSE** `onTerminate(kernel)` (si démarré) puis `clean()` (TOUS, démarrés ou non), **jamais attendu** (`pagehide`) — un `onTerminate` async ne retarde que le `clean` de SON service. Échec (levée ou rejet) → `syslog` `ERROR` « service « x » : hook a échoué », les autres continuent. `#started: Set` d'instances (null tant que l'étape n'est pas ouverte = drapeau de `set()` tardif → `onBoot` aussitôt). `set()` d'une AUTRE instance sous un nom pris = arrêt de l'ancienne ; `set()` après mort = no-op. **`realtime` HORS cycle** (partagée par URL avec la barre de debug — la libérer couperait les autres). Registre = **`Map`** (un objet range les clés numériques d'abord : l'ordre d'enregistrement ne tiendrait pas). Tests `tests/clientKernel.test.ts` (26) — 5 gardes débranchées une par une, chacune fait tomber SON cas ; `tests/clientKernelServices.test.ts` (13) — vu rouge sur l'ancien noyau (11/13), garde `realtime` mutée → son cas tombe.
- **Annonce console (`client/announce.ts`) — SANS noyau obligatoire (ADR-0007 D7 précisé)** : le badge d'une ligne, le handle `nodefony` et le groupe replié + `console.table` sont posés par UNE brique que le kernel ET `NodefonySocket` appellent. Motif : une vitrine qui monte `<NodefonyProvider url=…>` ne disait rien d'elle-même, et `nodefony` → `undefined` se lit « framework pas chargé ». `announceKernel` est appelée dans le CONSTRUCTEUR du kernel, **avant `#composeRealtime()`** — sinon le badge générique de la socket sortirait le premier et le nom de l'app ne s'afficherait jamais (un seul badge par page). `announceRealtime` dans le constructeur de la socket ; son détail sort au 1ᵉʳ `realtime:welcome` (avant, rien à montrer) et **seulement s'il n'y a pas de noyau** (`aUnNoyau()`). 🔴 **Deux registres sur `globalThis`** : `__nfRealtime__` (PARTAGE, `shared()`, une connexion par adresse) et `__nfSockets__` (OBSERVATION, dev seulement : `observeSocket` à `connect()` et à l'accueil d'un serveur hors production, `forgetSocket` à `disconnect()`). `pageSockets()` = l'union, lue par `nodefony.sockets()` ET la barre de debug — sans elle, une socket PRIVÉE (`new`, `fromContract()` sans `shared`) manquait à la barre, qui ne montrait plus que sa propre socket. L'inscription dure le temps de la CONNEXION, jamais celui de l'objet (une socket construite non connectée n'y entre pas). Le registre est typé `InspectableSocket` (`SnapshotSource` + membres indépendants du contrat) : une socket typée par SON contrat ne s'affecte pas à `NodefonySocket` par défaut (écouteurs contravariants), et le cliquet interdit la conversion. Un banc qui monte la barre remet `__nfSockets__` à zéro : la barre ne déconnecte pas sa socket au démontage. Marqueurs sur `globalThis` (`__nfAnnounced__`, `__nfDetailed__`) et non en variables de module : un module vit plus longtemps qu'une page dans un banc, un état non réarmé fait passer les tests suivants pour des régressions (vécu). Verbosité = `isVerbose()` = `import.meta.env.DEV` **OU** `env` du welcome ≠ production. `banner:false` (kernel comme socket) coupe annonce ET handle. Tests `tests/announceWithoutKernel.test.ts` (6, dont « aucune vitrine ne compose de noyau »).
- **Mode du SERVEUR propagé au client** : `IRealtimeWelcome.env?` (`realtime/RealtimeEventMap.ts`), posé par `RealtimeController` via `welcomeEnv()` (@nodefony/realtime) — **ABSENT en production**, une absence vaut production. Sert au cas qu'`import.meta.env.DEV` ne voit pas : bundle bâti en production servi par un serveur de dev (banc, cluster local). Le noyau client n'a **aucun** mode explicite (décision : deux déductions suffisent, `banner` reste la seule molette).
- **Budgets bundle client = `scripts/gates/size-check.mjs` + `.size-budgets.json`** (`npm run size:check`, racine) : bundle chaque entry `dist/client/**` par **rolldown** (le bundler du dépôt, pas un moteur tiers) + gzip `node:zlib`, peerDeps de vue externes. Mesure l'artefact que **npm publie**, pas les sources. Câblé dans `scripts/release/release.mjs` **avant le pack** ; dépassement = blocker (exit 1). `referenceKB` par entry = mesure du gel ⇒ l'écart dit ce qu'une brique a coûté, ce qu'un seuil seul ne dit pas.
- **Événements LOCAUX = table `client/realtime/localEvents.ts`** (`LOCAL_EVENTS` : state/identity/stats/notice/denied/subscribed/reconnect/frame, + `isLocalEvent`). Portes publiques : `onState`/`onIdentity`/`onStats`/`onNotice`/`onDenied`/`onSubscribed`/`onReconnect`.
- **`connected` ≠ abonné.** `connected` = transport ouvert (AVANT le welcome) ; effectif = `realtime:subscribed`. `whenSubscribed(ch)` : résolue à l'acquittement, rejetée sur `realtime:denied` du même canal (refus en `cause`), sur `unsubscribe` du dernier consommateur, au `disconnect()`, ou sans `subscribe()` en cours. Traverse une reconnexion (`_acked` remis à `null` dans `openSocket`). Welcome sans `subscriptionAcks === true` ⇒ résolue au rejeu (ancien contrat). État lazy : `_acked`/`_ackWaiters` `null` tant que rien n'attend ; `Error` fabriquée seulement s'il y a une attente à rejeter. **Aucun `"__x__"` en dur** hors de la table — gate dans `clientObserve.test.ts`, gabarits `.tpl` inclus (ils avaient déjà divergé).
- **`nodefony/debugbar`** : subpath debug bar (entry rolldown séparée, NodefonySocket/Pdu **partagés** via preserveModules → 0 duplication). `mountDebugBar(opts?)` + `DebugBar`. Vanilla TS + **Shadow DOM**, 0 dep UI.
- **`nodefony/debugbar.js`** : bundle **standalone mono-fichier** (`createDebugbarStandaloneConfig` → `dist/client/debugbar.standalone.js`, deps inlinées) pour `<script type="module" src>` sur page rendue serveur (EJS/Twig, hors Vite).
- **`nodefony/login.js`** : bundle standalone de la page `/login` (`client/login/index.ts` → `dist/login/login.js`, avec `login.css` + `nodefony-logo.svg` + `assets/login/skins/*.css` (→ `skins/`) COPIÉS de `assets/` par le plugin rolldown — un seul dossier, monté par framework sous `LOGIN_PAGE_ASSETS_BASE` ; NodefonyLogin + authRoutes + safeRedirect inlinés, 0 import). Se monte SEUL au chargement (`mountLoginPage(document)`). Contrat DOM = balisage F03 / `login.css` : `form[data-step]`, `[data-tab]`, `[data-message]`, `[data-alt]`, `[data-passkey]`, `[data-reveal]`, `[data-go="identifier"]`, `.nf-otp input`, `.nf-account .who/.nf-avatar`, `.nf-done .dest`. Destination = option `from` > `[data-nf-login][data-from]` > `?from=`, TOUJOURS repassée par `safeRedirectPath`. Écrit du texte seulement (`textContent`) ; refus 401 = message FIXE (jamais le texte serveur) ; navigation `location.replace`. Budget `.size-budgets.json` (6 KB gzip). Servi par `LoginPageController` (framework). Habillages : `LOGIN_PAGE_SKINS` (9) + `LOGIN_PAGE_SKIN_SPECS` (layout, backdrop) + `loginPageSkinFile` (`null` pour `frontispiece` = login.css seule) dans `runtime/authRoutes.ts` ; feuille = variables `--nf-login-*` + disposition, AUCUNE image publiée (photo = `--nf-login-hero-image` de l'app) ; gate `loginSkins.test.ts` (feuille ⇔ catalogue, jeu clair ×2 identique, variable lue/posée sans faute, backdrop ⇔ `--nf-login-backdrop`). Test : `clientLoginPage.test.ts` ; contrat gabarit ↔ script : `framework/tests/unit/loginPage.test.ts`.
- **Exports d'asset** (chaîne nue dans `exports`, sans condition `types`) : `smoke-docker.sh` les DÉDUIT pour les exclure d'attw — jamais de liste écrite à la main.

### Debug bar — internals

- `debugbar/{DebugBar,model,format,hmr,index}.ts`. **model/format = purs** (testés `tests/DebugBar.test.ts`, 12). DOM = vérif navigateur.
- Données via `NodefonySocket` (canaux `nodefony:dashboard` + `nodefony:syslog`, endpoint défaut `/nodefony/studio/api/realtime`). Logs **réhydratés en `new Pdu()`** (champs `payload`/`moduleName`/`severity`, PAS `pci`/`msgid`).
- Pouls realtime = `client.framesReceived` (msg/s + VU). Sonde HMR Vite = `connectViteHmr` (2ᵉ client WS `vite-hmr`, dev). Sparklines = SVG maison (pas recharts).
- Env + branche git viennent du bloc `app` de `nodefony:dashboard` (poussé serveur, cf studio providers).
- Chrome persisté localStorage : `nf.debugbar.{visible,min,side,tab,h}`. Handle global `window.__NODEFONY_DEBUGBAR__` (show/hide/minimize) → bridge app (Studio).
- Gotcha : le conteneur `.minbar` (chip réduit) n'a pas de `[data-el]` → ref stockée à la main (sinon barre réduite invisible).

### Network panel + profiler

- `network.ts` : intercepteur **fetch + XHR** dev-only — **header-only** (jamais le body), défensif (try/catch, relaie l'original), réversible (`uninstall`), chain-safe, opt-out (`network:false`), **filtre les appels Vite** (cross-origin 5173). Lit `x-request-id` (clé profiler) + `traceparent` (W3C) des réponses. **Flux** : `WebSocket`/`EventSource` par SOUS-CLASSE (instanceof + constantes natives gardés), seuls open/close/error écoutés et retirés à la fermeture → `NetEntry.stream` (`INetStream` : état, code, reconnexions ; ABSENT pour HTTP = 0 alloc). Jamais une trame lue ni comptée (binaire #621). Un `fetch` 200 `text/event-stream` (`isEventStreamResponse`, `client/sse/eventStream.ts`, partagé avec `NodefonySse`) = flux fermé par son SEUL signal d'abandon (un `tee` garderait la connexion ouverte). `ignore(url, kind)` : le diagnostic HTTP de la socket de la barre est écarté, la socket partagée reste visible. Rien n'est émis après `uninstall`.
- La barre est injectée AVANT l'entrée de l'app (`TemplateHelper.renderDevTags`) : sinon la socket et les premiers `fetch` lui échappent.
- requestId d'une socket/EventSource : `findAccessLine` (cœur) sur `logs/search?msgid=req&q=<chemin>` — jamais une recherche groupée de fenêtre (la limite tombe avant). Connexion WS = AUCUN profil : `recent?connection=<rid>` liste ses frames (`<rid>.<n>`, `frameIndexOf`), clic → profil de la frame.
- `profile.ts` : **purs** — `NetworkModel` (ring buffer 80 + compteurs + cache profils ; erreurs comptées par ENSEMBLE d'ids : l'intercepteur réémet le même objet modifié), `computeWaterfall(phases)` (layout %), types `ProfileEntry`/`ProfileSummary`/`ProfilePhase`/`ProfileQuery`. **Réexportés du subpath** `nodefony/debugbar` → réutilisés par Studio (page Profiler). Tests `tests/Profiler.client.test.ts` (11).
- Clic ligne → fetch `/nodefony/profiler/api/{requestId}` (ignoré par l'intercepteur) → **waterfall** des phases serveur + méta (route/user/trace). Bouton ✕ ferme.
- **UI** : onglets (Realtime/Requêtes/Perf/Nodefony client/Runtime, **1 seul pane rendu**). Onglet Requêtes = 3 vues (`requests.ts`, fonctions PURES) : **Page** (défaut — `NetEntry` de la page + le DOCUMENT `id 0` lu en Navigation Timing ; son requestId = option `page` posée par `TemplateHelper`, sinon SA ligne d'accès cherchée dans les Journaux), **Direct** (tampon `model.feed` lu À L'ENVERS sans copie, une ligne = l'objet du tampon, 0 enveloppe), **Journaux** (back des Journaux de la console `GET /nodefony/syslog/api/logs/search?groupByRequest=true`, mêmes filtres). Dépliage = relecture À LA DEMANDE `?requestId=…&scope=trace` (cache borné 64). AUCUNE jointure client sur le flux entier. Recherche Journaux redemandée seulement vue visible (`scheduleServer`, rafale regroupée 1,5 s). L'intercepteur IGNORE profileur, `logs/search` et le diagnostic de la socket de la barre (`toPath(url) === socketPath`). Budget `nodefony/debugbar` ≈ 39,8/40 Ko gzip : toute chaîne/CSS ajoutée se paie.
- **Sync→hôte** : clic dispatch `window` CustomEvent `nodefony:debugbar:select {requestId}` (no-op si pas de listener). Studio écoute → page Profiler.
