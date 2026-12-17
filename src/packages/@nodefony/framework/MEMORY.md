# @nodefony/framework MEMORY

## Docs liées

- [`CLAUDE.md`](./CLAUDE.md) — instructions module
- [`../http/MEMORY.md`](../http/MEMORY.md) — Context/Request/Response (dépendance bas-niveau)
- [`../realtime/MEMORY.md`](../realtime/MEMORY.md) — « Socket Nodefony » (Hub, RealtimeController, backplane cluster/Redis, sonde) : module dédié, n'est PLUS dans framework
- [`../../../modules/test/MEMORY.md`](../../../modules/test/MEMORY.md) — controllers d'intégration
- Core : [`../../../nodefony/MEMORY.md`](../../../nodefony/MEMORY.md) (Service) | [`../../../nodefony/src/kernel/injector/MEMORY.md`](../../../nodefony/src/kernel/injector/MEMORY.md) (DI/Injector — `Injector.instantiate` utilisé par `Resolver.newController()`)

## Purpose

Module Nodefony : routeur HTTP+WS, Controller, Resolver, décorateurs `@route`/`@controller`/`@controllers` + NestJS-inspired HTTP method + response decorators, moteur de vues **Eta** (unique — remplace Twig/EJS, retirés).

## Core Components

<!-- prettier-ignore -->
| Classe/Fichier | Lignes | Rôle |
| --- | --- | --- |
| `Controller` | 514 | Extends Service. Props: `route`, `request`, `response`, `context`, `query` (URL seule), `body` (corps parsé), `files` (fichiers) ; **aucune fusion URL+corps**. `session` = **getter** sur `context.session` (pas de `startSession()` ; activation = `@UseSession`/`@Session`/cookie). API: `renderJson/renderView/renderFileDownload/renderMediaStream/renderBytes` (moteur Eta — pas de `renderTwig`/`renderEjs`) ; `render/renderResponse/renderJson` rendent `MaybePromise` (synchrone quand l'envoi n'attend rien — `await` OK, `.then` chaîné interdit ; verrou `@nodefony/http` `tests/unit/resolverReturnContract.test.ts`), `redirect`, `forward`, `getSession`, `getFlashBag/setFlashBag`. **⚠ noms d'action réservés (conflit prop/méthode Controller) : `session`, `get`, `set`, `request`, `response`, `method`, `body`.** |
| `Resolver` | 403 | **POJO per-request (V3.1 — n'étend PLUS Service)** : ctor = 2 affectations + lookup injector via `context.container`. Cache controller sur `context.container` clé `"controller"` (survit au Resolver : WS par message, forward `reload`). `match()` → `executeAction()` (meta P5 figées) → `_applyResponseMeta()` → `_handleRedirect()` → `returnController()`. `newController()` via Injector. |
| `Route` | 440 | `name`, `path`, `pattern` (RegExp compilé), `variables[]`, `defaults`, `requirements`. `match(ctx)` → vérifie url+requirements. `matchRequirements` vérifie `requirements.methods` (pas `route.method`). |
| `Router` (service) | 131 | Tableau statique `routes: Route[]` partagé process-wide. `resolve(ctx)` → Resolver. `createRoute(name, opts)` static. **Index de routes (fast path)** : partition littérales (Map `path.toLowerCase()` — flag `i` oblige) / dynamiques (`{var}`/`*`/metachar regex, compile() n'échappe QUE `/` et `.`) ; `resolve()` = merge ordonné par position → même séquence que le scan MOINS les littérales d'autres paths ; invalidation `routeIndex=null` sur create/removeRoutes + garde-fou photo `length/first/last` (swap direct type bancs) ; ne court-circuite JAMAIS `resolver.match()`. A/B mono prod : **+15,3 %** RPS (pos 134/222), **+24,9 %** (littérale pos 151). Contrat : `routing-nonregression.test.ts` (25) + `routing-index.test.ts` (6). |
| `routerDecorators` | 290 | `@controllers`, `@controller(prefix)`, `@route(name, opts)` + **`@Get/@Post/@Put/@Delete/@Patch/@Options/@Head`** (requirements.methods) + **`@All`** (AUCUN requirement methods → matche toutes) + **`@HttpCode/@Header/@Redirect`** + **`@Param/@Body/@Query`** (Reflect metadata). |
| `Eta` | — | Service template **unique** (`"template"`, remplace Twig/EJS retirés). `render(str, params)` / `renderFile(path, params)` → Promise\<string\>. `cache` true en prod uniquement. |
| `viewNonce` | — | `signTemplateTags(src)` : `renderView` signe chaque `<script`/`<style` LITTÉRAL du gabarit (`nonce="<%= it.cspNonce %>"`), jamais dans une balise Eta ni ce que `<%~ %>` insère (nonce = anti-injection). `withNonceLocal` : accesseur `cspNonce` NON énumérable (nonce tiré seulement si lu ; valeur de l'action gagne). `#warnUnsignedTags` (dev) : script servi OU en ligne OU style sans nonce sous politique à nonce — `'self'` ne suffit plus sous `'strict-dynamic'`. |

## Interfaces

| Interface                  | Fichier                                           | Implémentée par                                                                                                                                                                                                                        |
| -------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IController`              | `nodefony/interfaces/IController.ts`              | `Controller` — `route` est `readonly` dans l'interface (covariance)                                                                                                                                                                    |
| `IRoute`                   | `nodefony/interfaces/IRoute.ts`                   | `Route`                                                                                                                                                                                                                                |
| `IResolver`                | `nodefony/interfaces/IResolver.ts`                | `Resolver`                                                                                                                                                                                                                             |
| `IAdminBroker`             | `nodefony/interfaces/IAdminBroker.ts`             | `AdminBroker` — étend `IAdminRegistry` (core)                                                                                                                                                                                          |
| `IControllerNotifications` | `nodefony/interfaces/IControllerNotifications.ts` | VIDE, augmentée par `@nodefony/notification` (`extends INotificationService`) — type de `Controller.notifications` ; framework ne dépend pas de notification. Module absent → erreur qui dit d’ajouter `use("@nodefony/notification")` |

## Admin data plane — `IAdminApi` / `AdminBroker`

Contrat d'exposition admin pour Studio. **Inversion de dépendance** : contrat producteur dans le core, transport dans framework.

- **Core (`nodefony`)** : `IAdminApi` (`adminNamespace`, `adminDescriptor()`, `adminEndpoints()`), `IAdminEndpoint` (`path` relatif, `method`, `role`, `handler`), `IAdminRequest`/`IAdminResponse` (abstraction du Context → core ne dépend pas de http), `IAdminRegistry` (façade minimale `register/unregister/has/getApi/list`).
- **Framework** : `IAdminBroker extends IAdminRegistry` (+ `mountAll`, `resolvePath`, `resolve` O(1), `routes`). `AdminBroker` (Service `"adminBroker"`), `AdminApiController` (controller pont unique), `createKernelAdminApi(kernel)`.

**Flux** : producteur `register(api)` en `onKernelBoot` → `Framework.onKernelReady` enregistre le kernel + `broker.mountAll()` → `Router.createRoute` 1 route/endpoint vers `AdminApiController.dispatch` + `setController` once → dispatch `resolve(route.name)` O(1) → `Context→IAdminRequest` → RBAC → `handler` → `renderJson`.

**DUPLEX (pont `api.request`)** : `mountAll` déclare `methods: ["GET","WEBSOCKET"]` sur les endpoints GET → invocables par le pont `api.request` (hub realtime, opt-in). `dispatch` = `runAdmin()` transport-agnostique (`{status,headers?,body}`) + 2 rendus : HTTP inchangé (`renderJson`+`x-nodefony-instance`) ; contexte `websocket*` → **body NU** (snapshot ≡ GET par construction), status ≥ 400 → `throw RpcError(-32000, {status, body})`. Mutations (POST/…) restent HTTP-only. `Resolver.queryOverride` (per-invocation) : consommé par `@Query` (clé `queryOverride` du bag `IParamArgContext`, prime sur `request.query` ; `@Req` intact) + copié sur le controller per-request (shadow `query`) — jamais le contexte WS partagé (bleed). Tests : `realtime/nodefony/tests/integration/realtimeControllerPaths.e2e.test.ts`.

**Producteur externe (http/security…)** : importe SEULEMENT `IAdminApi`/`IAdminRegistry` depuis `"nodefony"` (jamais framework — dép. circulaire). `container.get("adminBroker") as IAdminRegistry` → `.register(api)`.

**Gotchas** :

- `AdminBroker extends Service` → `Service.get()` existe : le getter producteur s'appelle **`getApi`** (pas `get`).
- **RBAC fail-closed** (`adminRbac.ts` `isAdminGranted`) : un endpoint à rôle n'est accordé que si l'appelant le porte ; `roles=[]` → **403**. Le firewall (zone `nodefony-admin`) garantit l'authentification en amont.
- `mountAll()` à `onKernelReady` → producteurs s'enregistrent en `onKernelBoot`.
- Routes admin **≥3 segments** `/nodefony/<ns>/api/*` (jamais mono-segment → collision SPA Studio).
- **Params `{x}`** : `route.variables` = `string[]` de NOMS ; les valeurs arrivent en args positionnels à l'action (`dispatch(...args)`), alignées sur `route.variables` (cf `Resolver._buildParamArgs`). `buildRequest` zippe noms↔args → `request.params`. `{x}` = mono-segment (`[^/]+`) → pas de `/` dans la valeur (ex `module/{name}` : utiliser la clé `http`, pas `@nodefony/http`).
- **Enveloppe `IAdminResponse`** reconnue par `normalize()` SEULEMENT si `status` OU `headers` présent. Un `{ body }` seul = traité comme donnée brute → **double-wrap** `{body:{body:...}}`. Règle producteur : succès défaut 200 = renvoyer la donnée BRUTE ; n'utiliser l'enveloppe que pour piloter status/headers (ex 404).

**Producteurs montés** :

- **kernel** : `GET /nodefony/kernel/api/{health,info,modules}` — `createKernelAdminApi(kernel)` (le kernel ne peut pas s'auto-enregistrer → framework le wrappe).
- **kernel debug runtime** : `GET /nodefony/kernel/api/log/level` (état : `globalDebug` + `overrides` module→seuil + `expiresAt` countdown) + `PATCH` (`{module, level, ttlMs?}` set ; `level:"off"` clear). **Prod-safe** (≠ `config/{module}` dev-only — débugger un incident = prod) : RBAC `ROLE_NODEFONY_ADMIN`, par module **ou `*`** (debug tout — wildcard core, même TTL), niveau validé strict (`Syslog.severityFromInput` → 422), **TTL imposé** (défaut 15 min / plafond 60 min → jamais de debug oublié allumé), audité (catégorie `log`). Délègue au core `Syslog.setDebugOverride`/`clearDebugOverride`.
- **framework** : `GET /nodefony/framework/api/{routes,info,admin}` — `createFrameworkAdminApi(broker, opts?)`. `routes` = dump `Router.routes` ; `admin` = **catalogue discovery P10.2** (tous les producteurs + descriptors + endpoints, ordonné par `descriptor.order`) → source de la nav admin Studio. Le framework héberge le broker → register direct dans `onKernelReady` avant `mountAll`.
- **framework playground (DEV-ONLY)** : `GET /nodefony/framework/api/playground/routes` — `PlaygroundAdminApi.ts` (`buildPlaygroundSnapshot()`), greffé par `createFrameworkAdminApi(broker, { playground: true })` **uniquement si** `environment==="development" || debug` (le playground Studio EXÉCUTE des actions ; hors dev → 404, la page affiche « dev uniquement »). Snapshot form-ready groupé par controller : transports (`methods` + `duplex` = WEBSOCKET déclaré), params décorés (`paramsMeta` **triés par index** — les décorateurs s'évaluent droite→gauche), gardes (`security.clauses`, `scopes`, `idempotent`, CSRF, `sessionIntent`, `bypassFirewall`). Exclut `AdminApiController` (déjà catalogué par `admin`) et les routes sans controller. RBAC défaut broker (`ROLE_NODEFONY_ADMIN`). Consommé par la page Studio `/nodefony/playground` (formulaires auto — aucun code généré dans l'app). Tests : `tests/unit/PlaygroundAdminApi.test.ts`.
- **http** : `GET /nodefony/http/api/{servers,info}` (cf http MEMORY.md).
- **realtime** : `GET /nodefony/realtime/api/health` — le producteur (et tout le hub/sonde « Socket Nodefony ») vit dans le module **`@nodefony/realtime`**, auto-enregistré (cf [`../realtime/MEMORY.md`](../realtime/MEMORY.md)). Namespace `realtime` (pas `framework`).
- **orm** : `GET /nodefony/orm/api/{orms,entities,entity/{name},graph,export/{format}}` — `createOrmAdminApi()` (dans `@nodefony/orm-core`). **Graphe canonique IA-first** (ORMs + entités + colonnes + relations) depuis `ormRegistry`+`entityRegistry` ; colonnes via `IOrm.describeEntity?` (Drizzle = `getTableConfig`) ; `export/dbml` = DBML (refs dérivés des relations). orm-core étant une **lib pure**, c'est le **module Drizzle** (`onKernelBoot`, idempotent `broker.has("orm")`) qui le monte — lit les registres globaux → couvre tous les ORM. Cf orm-core MEMORY.
- **syslog** : `GET /nodefony/syslog/api/{logs,info,files,files/{name}}` — `createSyslogAdminApi(kernel.syslog, {logDir, enableFiles})` (index passe `kernel.tmpDir.path` + `environment!=="production"` ; ⚠️ `isProd` PAS fiable, défaut `true` jamais remis false en dev). `logs`/`info` lisent `ISyslog.ringStack` (FIFO), `logs` supporte `?severity=ERROR&limit=N`. **`files`/`files/{name}` = viewer fichiers DEV** (remplace `tail -f`) : `files` liste `*.log` du tmpDir (prod → `enabled:false`, logs→stdout/collecteur) ; `files/{name}?from=&lines=&raw=` = tail incrémental par **offset** (sans `from`=N dernières lignes ; avec=octets ajoutés=follow ; frontières `\n` propres, gère rotation). **Sécu** : path-traversal/non-`.log` → 400 (`resolveLogFile` : `^[A-Za-z0-9._-]+\.log$` + `dirname===logDir`) ; redaction serveur par défaut via `redactSecrets` (core), toggle `raw=1`. Wrappé par framework (syslog est dans le core).
- **kernel `config/schema`** : `GET /nodefony/kernel/api/config/schema[?module=<nom|basename>]` — le **CATALOGUE** des clés assignables, là où `config` rend l'**ÉTAT**. Tableau PLAT (`ISchemaCatalogRow`) : `key` (chemin pointé, EN PREMIER — le rendu tient la 1ʳᵉ colonne pour l'identité et ne l'élague jamais), `module`, `type` (les valeurs de l'`enum` si présent, sinon le type), `default`, `effective`, `source` (`default`/`app`/`env`/`runtime`, via `provenance`), `note` (`réservé`/`secret`/`dérivé du kernel`/`modifiable à chaud`, depuis les `.meta()`), `description` (le `.describe()` du schéma). Source = `flattenConfigSchema` (cœur, `config/schemaCatalog.ts`) × `buildConfigEntries()` — aucun module n'a rien à exposer en plus, le JSON Schema publié par `Module.configSchema()` suffit. Filtre inconnu ⇒ **404 qui NOMME** les modules acceptés (un catalogue vide se lirait « ce module n'a pas de config »). Effectif déjà REDACTÉ par `computeConfigEntry`. Porte CLI : `nodefony inspect schema <module>` (sujet `schema`, `filter: "module"`, `render: "cards"`).
- **+ endpoints paramétrés** (introspection cross-module, producteur **kernel**) :
  - `GET /nodefony/kernel/api/module/{name}` — détail module : key/name/version/isApp/path + `dependencies` + **`services`** (`[{name,class}]` via `Module.getServiceNames()`) + **`config`** (`module.options` sérialisé défensivement : profondeur bornée, fonctions/cycles neutralisés). Onglets Studio Services/Config.
  - `GET /nodefony/kernel/api/module/{name}/docs` — sommaire docs : `[{slug,title,status,since,updated,gitUpdated,order}]` lu depuis `<modulePath>/docs/*.md` (frontmatter parsé). Onglet Studio Docs.
  - `GET /nodefony/kernel/api/module/{name}/docs/{slug}` — `{slug,frontmatter,markdown,gitUpdated}` (2 variables ; slug borné `^[a-z0-9][\w.-]*$` anti path-traversal).
  - `GET /nodefony/kernel/api/module/{name}/symbols` — `{key,package,symbols[]}` filtré depuis `.ai/symbols.json` (`module === getModuleName()` + `exported`). Onglet Studio API.
  - `GET /nodefony/kernel/api/module/{name}/coverage` — dernier rapport (`<module>/.coverage/`), `{available,total,files[],generated}`. `readCoverage` lit `coverage-summary.json` (vitest, a les statements) OU à défaut parse `lcov.info` (monocart core + vitest). → marche pour framework/http (vitest) ET core (monocart lcov, 84.82%). Onglet Studio Coverage ; `available:false` si rien généré.
  - `GET /nodefony/kernel/api/module/{name}/tests` → `{devMode, files[]}` (fichiers test unit, `listTestFiles` filtre `tests/unit/**` si présent). Onglet Studio Tests.
  - `POST /nodefony/kernel/api/module/{name}/test/run` `{file?}` → `runModuleTests` (`vitest run <file>` si fichier+vitest, sinon script `coverage` ; par le gestionnaire du PROJET — `resolvePackageManager` sur `findProjectRoot`, `packageManagerExecArgs` — lancé par `portableSpawn`) → `{ok,passed,failed,durationMs,output,mode}`. ⚠️ **GARDE DEV-ONLY** : 403 si `kernel.environment!=="development" && !kernel.debug` (ça EXÉCUTE un process). `file` validé (suffixe `.test.ts`, pas de `..`) ; jamais de shell, args tableau (pas d'injection).

**Runner tests framework** : **unit = vitest** (`vitest run`, `vitest.config.ts` ; mocha+chai tournent via `globals:true` + shim `import "mocha"` + alias stub mongoose). **coverage = `vitest run --coverage`** (v8, json-summary/lcov → `.coverage/`). **intégration = vitest** (`vitest.integration.config.ts`, tape le serveur). Pourquoi vitest et pas monocart : monocart `--require` bascule en CJS → specs important le dist non enregistrées (cf [[feedback_coverage_modules]]).

- Helper : `nodefony/src/docsReader.ts` (`parseFrontmatter`/`listModuleDocs`/`readModuleDoc`/`listModuleSymbols`/gitLastUpdated). **0 dep npm** (frontmatter parser maison). `gitLastUpdated` = `git log -1 --format=%cI -- <file>` (cwd `process.cwd()`), fallback `mtime` si non commité/hors git. Endpoints admin basse fréquence → coût `spawn` git acceptable.
- ⚠️ **Routing multi-var** : `{name}` = `([^/]+)` ancré → `module/{name}` (6 seg) ne masque PAS `module/{name}/docs` (7 seg) ni `module/{name}/docs/{slug}` (8 seg). Aucune ambiguïté.
- **Pseudo-module `core`** : le core (`@nodefony/core`) n'est pas dans `getModules()` → `resolveTarget(key)` mappe `key==="core"` vers `resolveCorePath()` (dev `<cwd>/src/nodefony`, fallback `import.meta.resolve("nodefony")`) + pkg `@nodefony/core`. `readCoreInfo()` lit `src/nodefony/package.json` (version/deps). L'endpoint `modules` injecte la carte core en tête. Front Studio inchangé.

## Route Registration Flow

```
@route("name", opts)     → Reflect.defineMetadata(routes:definitions, metadata, Ctor)
@Get/Post/etc(path, opts)→ idem avec auto-name ClassName::methodName + requirements.methods
@controller("/prefix")   → Reflect.getMetadata → Router.createRoute(name, opts) pour chaque route
@controllers([MyCtrl])   → onBoot → Router.setController(MyCtrl, module)
```

**Ordre critique** : `@route`/`@Get/etc` avant `@controller` (metadata collectée avant que `@controller` la lise).

### Routes CONDITIONNELLES — `mount*Routes()`, jamais `@controller`

Un `@controller` crée la route **à l'import** : impossible de ne pas la monter. Toute route qui ne
doit exister que si un service est là passe donc par `Router.createRoute` dans une fonction
`mount*Routes(module)`, appelée par `Framework.onKernelReady` sous condition — sinon **404, zéro
surface**. Couplage par NOM de service (contrat structurel local) : framework n'importe JAMAIS
`@nodefony/security`.

<!-- prettier-ignore -->
| Fonction | Condition (container) | Routes |
| --- | --- | --- |
| `mountSessionAuthRoutes` | `authFlow` | session BFF |
| `mountLoginPage` (`LoginPageController`) | `authFlow.describeLoginPage()` **non nul** | `GET/HEAD loginPage.path` — page HTML rendue serveur (gabarit Eta EN CHAÎNE `src/loginPage.ts`, compilé 1×, autoEscape), `bypassFirewall` (se connecter ne doit pas exiger d'être connecté), `no-store`, `@Csp frame-ancestors 'none'`, nonce sur le `<script>`. Fichiers : `server-static.addMount(LOGIN_PAGE_ASSETS_BASE, dist/login/ du paquet nodefony)` → servis AVANT le pare-feu (repli statique), adresse `?v=<sha256 12>` (login.js + login.css + feuilles d'habillage) contre le cache 96 h. Feuilles : login.css → `skins/<skin>.css` → `stylesheet` de l'app ; `<body data-skin data-layout [data-backdrop]>`. `?skin=`/`?layout=` lus SEULEMENT si `isDevelopment(kernel.environment)` (aperçu), contre liste fermée. `from` repassé par `safeRedirectPath` côté serveur ET script |
| `mountTokenAuthRoutes` | `tokenService` | `/nodefony/security/api/token[/refresh]` — `bypassFirewall` (obtenir un jeton exigerait un jeton) |
| `mountIssuerMetadataRoutes` | `tokenService.publishedIssuer()` **non nul** | `/.well-known/oauth-authorization-server` + `/.well-known/jwks.json` — `bypassFirewall` |
| `mountProtectedResourceRoutes` | ≥ 1 service déclarant des ressources | `/.well-known/oauth-protected-resource[/<chemin>]` — un par ressource, `bypassFirewall` |
| `mountWebAuthnRoutes` | `webauthn` | cérémonies passkeys |
| `mountOAuth2Routes` | `oauth2` | social login |

🔴 **`mountIssuerMetadataRoutes` prend l'émetteur en ARGUMENT** — c'est lui qui détermine le chemin
des métadonnées (insertion RFC 8414 §3.1, via `authorizationServerMetadataPath` de `nodefony`).
Aucun littéral ici : le lecteur, dans security, compose le même chemin par la même fonction.
La décision de publier appartient à security (`publishedIssuer()` = `jwt.enabled ∧ jwt.jwks ∧
issuer en URL https`) ; framework pose la question, il ne lit pas la config de sécurité.

🔴 **`mountProtectedResourceRoutes` BALAIE le conteneur** (`collectProtectedResources`), il
n'interroge pas un service nommé : les ressources protégées ont plusieurs sources — les zones du
pare-feu (`Firewall.publishedProtectedResources()`) et n'importe quel module (`DevkitService`
pour la porte MCP). Un service contribue en portant la méthode, sans import ni interface à
implémenter. Un registre imposerait une dépendance d'ordre — s'enregistrer après `onKernelReady`
et n'être jamais publié, en silence — que le balayage n'a pas.

Le controller relit ce qui a été MONTÉ (variable de module posée par le montage), pas les services
à chaque requête : les routes dérivent de cette liste, en servir une autre ferait répondre une
ressource à un chemin dérivé d'une autre ; et balayer le conteneur dans le chemin de la requête
pour un document qui ne change qu'au redéploiement est proscrit par la règle de perf.

🔴 **Un document bien connu ne se sert que sur l'autorité dont il se réclame** —
`onDeclaredAuthority` (`controller/oauthAuthority.ts`), fonction pure PARTAGÉE par les deux rôles
(émetteur RFC 8414 §3.3, ressource RFC 9728 §3.3). La comparaison porte sur l'autorité demandée
(`:authority` en HTTP/2, `Host` sinon), jamais sur le schéma : derrière un relais qui termine TLS
le processus voit `http` d'une requête faite en `https`. Servi ailleurs, le document est REJETÉ
par un client conforme, qui s'arrête — un `404` l'aurait laissé continuer. Une copie de cette
règle par controller divergerait au premier correctif.

## Decorators NestJS-inspired

### HTTP method decorators

```typescript
@Get(path?, options?)    // → requirements: { methods: ["GET"] }
@Post(path?, options?)   // → requirements: { methods: ["POST"] }
@Put / @Delete / @Patch / @Options / @Head  // idem (1 méthode chacun)
@All(path?, options?)    // → AUCUN requirements.methods → tous les verbes HTTP, JAMAIS WEBSOCKET (connexion ni pont : à déclarer)
```

Auto-name : `ClassName::methodName` — déterministe, unique par (classe, méthode).

**Clé** : stocke `requirements: { methods }` pas `method: [...]` — sinon `matchRequirements()` ne filtre pas.

### Parameter decorators

```typescript
@Param("id")        // route path variable — this.variables[i] (captures sans full-match)
@Param()            // tous les params nommés comme Record<string, unknown>
@Body("field")      // champ du corps parsé (request.body)
@Body()             // body complet
@Query("q")         // paramètre d'URL (request.query — jamais le corps)
@Query()            // query string complet
@Headers("x-foo")   // header requête (lookup lowercase — Node) ; @Headers() = objet complet
@Cookie("sid")      // cookie requête → objet Cookie (.value) ; @Cookie() = map (ctx.getRequestCookies)
@Session("user")    // ctx.session.get("user") ; @Session() = l'objet Session live (+ active la session, intent implicite)
@Req()              // ctx.request ; @Res() = ctx.response
@UploadedFile()     // ctx.request.files[0] (1er/unique) ; @UploadedFiles() = tableau complet
```

**Activation** : dès qu'au moins 1 décorateur est présent sur la méthode → `Resolver._buildParamArgs()` remplace les args positionnels.

### Routes à schéma — option `schema` (ADR-0018, `src/routeSchema.ts`)

- `@Get/@Post/…/@route(path, { schema: { params, query, body, headers }, bodyStream? })` : Standard Schema par partie (types recopiés au cœur, `runtime/standardSchema.ts`, NEUTRES). Action = `(input: RouteInput<S, Stream>)`, signature vérifiée à la compilation (`IHttpMethodDecorator`, surcharges).
- Rangé PAR MÉTHODE (`route:schema`, `route:bodyStream` Reflect), jamais sur `Route` (`generateId` = `JSON.stringify(this)`). Options de DÉCORATEUR seulement (`IRouteSchemaOptions`) : `Router.createRoute` les REFUSE.
- Option de route `maxBodySize` (entier ≥ 0, `checkedMaxBodySize` à la déclaration, `Route.maxBodySize`, contrat http `IResolvedRoute.maxBodySize`) : corps lu = remplace la config ; flux = SEULE borne. Flux remis à l'action par `streamedBodyOf(request)` (`streamedBody()` http ?? `request`) — les DEUX voies (`bodyStream` à schéma, `@Body({ stream })`).
- `RouteActionMeta.schema` (`null` = 1 comparaison) + `bodyStream`. `Resolver.executeAction` : garde → `_validateAndInvoke` (validation AVANT instanciation) ; synchrone = appel direct sans fermeture ; asynchrone seulement si un validateur rend une `Promise`.
- Sources = celles des décorateurs : `readRouteInput(paramsMap, request, queryOverride, bodyStream)` → `readQueryOf` / `readInvocationBody` (ALS du pont WS d'abord). Idempotence lit le MÊME corps.
- `validateRouteInput` : 0 alloc nominale (résultat appliqué sur place), anomalies rangées par partie, UNE `SchemaValidationError` (422, `issues[].in`) → `toValidationFields` (http) → `error.fields` HTTP / `data.fields` WS.
- Boot (`Router.setController` → `assertRouteSchemaDeclaration`) : schéma + `@Body…` refusé, `bodyStream` + `schema.body` refusé, `bodyStream` SANS schéma refusé (aussi à la compilation), partie inconnue / non-Standard refusée. Même schéma différent sur 2 routes d'une action → refus à la déclaration.
- Corps décodé (http `ParserRaw`) : `text/*` → string (charset), type non décodé ou absent → `Buffer` (= `Uint8Array`) ; vide → inchangé. `z.instanceof(Uint8Array)` passe HTTP ET socket binaire (#618).
- Console : `PlaygroundAction.params` déduits du JSON Schema (`standardJsonSchemaOf`), `schema` = contrat par partie.

### `@UseSession` (classe + méthode, dual — activation de session)

```typescript
@UseSession({ context: "aire", readOnly: true, eager: false })
```

Déclare le besoin de **session serveur**. Seule façon d'activer (avec un `@Session` param = intent implicite, ou un cookie repris). Plus de `Controller.startSession()`. `resolveSessionIntent(ctor, action)` (combine classe⊕méthode, méthode prioritaire ; détecte un `@Session` param) → posé sur `context.sessionIntent` par le `Resolver.match()` → consommé au point unique `HttpKernel.startSession` (HTTP+WS). `readOnly` → session lue jamais persistée. `eager` → seam P6 (régén ID post-auth). **Lazy** : 0 session sans intent/cookie.

**Résolution = fonction pure testable** : `buildParamArgs(metas, ctx)` + `resolveParamArg(meta, ctx)` (exportées de `routerDecorators`) prennent un `IParamArgContext` structurel (forme minimale `{paramsMap, request, response, session, getRequestCookies}`). Le `Resolver` passe le vrai `Context` (le satisfait par forme) ; les tests unit passent un faux. → la logique de résolution est couverte SANS serveur (`paramDecorators.test.ts`), l'intégration ne valide que le câblage runtime (`http/integration/decorators-param.test.ts`).

**`@UploadedFile` sans clé** : `UploadedFile` ne conserve pas le `fieldname` du formulaire (busboy le passe juste en fallback de `filename`) → pas de matching par champ possible sans toucher le pipeline upload. D'où `@UploadedFile()` = 1er fichier, `@UploadedFiles()` = tous. Dette : tracker `fieldname` si matching par champ requis.

**Gotcha `@Param`** : `route.match()` retourne `map = res.slice(1)` (captures SANS le full-match). Donc `this.variables[0]` = 1ère capture. Index `i`, pas `i+1`.

### `@Idempotent` (classe + méthode, dual — anti double-effet des mutations)

```typescript
@Post("/") @Idempotent() create() {}            // STRICT : clé absente → 400
@Patch("/{id}") @Idempotent({ required:false }) update() {} // souple en HTTP
```

Protège une **mutation** (POST/PUT/PATCH/DELETE ; no-op GET/HEAD/WEBSOCKET) contre le rejeu (double-clic, reconnexion socket, retry) via `Idempotency-Key` cliente (`draft-ietf-httpapi-idempotency-key-header`). `computeIdempotent(ctor, m)` → `RouteActionMeta.idempotent: {required}|null` (méthode > classe, comme `@UseSession`). Coût hot path nul si `null`.

- **Seam = `Resolver.callController` → `_callWithIdempotency`** (PAS `executeAction`, réutilisé par le pont WS-RPC invoke sans rendu). `meta` résolu **1× dans `callController`** puis passé à `executeAction(data, reload, meta)` → **0 double résolution** (perf hot path).
- **Clés d'idempotence CLOISONNÉES par application** (`RedisIdempotencyStore`, dernier param `resolvePrefix`) : `nf:<app>:idem` via `RedisService.keyPrefix("nf:idem")` (typage structurel + garde `typeof === "function"` → module Redis antérieur = préfixe historique, jamais un crash). POURQUOI plus grave qu'une fuite de lecture : l'idempotence REND la réponse mémorisée — deux apps partageant l'espace, la demande de l'une passait pour un rejeu de l'autre et recevait sa réponse. L'atténuation existante (clé déjà scopée `[identity, clientKey]` par `evaluateIdempotency`) reposait sur une convention d'APPELANT, pas sur le stockage : deux apps ont volontiers un compte `admin` et une clé cliente prévisible. Tests avec contrôle négatif (`RedisIdempotencyStore.test.ts`). Store drizzle : cloisonné par sa BASE, rien à faire.
- **Logique normative PARTAGÉE** : `src/idempotency.ts` (`evaluateIdempotency` → verdict neutre `execute|guarded|replay|reject` + `resolveIdempotencyKey`/`resolveIdentity`/`computeFingerprint`/`isMutationMethod`). MÊME helper que `AdminApiController` (qui ne fait plus que TRADUIRE le verdict). `required` effectif = `required || isWs` (WS toujours strict).
- **Réponse mémorisée = valeur RETOURNÉE** par l'action (`return data`) + statut. Une action qui pilote la response (`this.render`/stream) n'est pas rejouée fidèlement (double-effet évité, corps rejoué vide) — limite assumée.
- Clé de cache **scopée identité** `[identity, clientKey]` (anti-IDOR) ; payload comparé par fingerprint SHA-256 → 422 si clé réutilisée avec un autre corps.
- **Contrat `IIdempotencyStore` déplacé framework → CORE** (`nodefony` `src/types/`) : permet à `@nodefony/redis`/`@nodefony/drizzle` (hors framework) d'implémenter un store distribué. `interfaces/IIdempotencyStore.ts` = re-export façade. Service `idempotencyStore` (`@services`) inchangé.
- Tests : `unit/idempotency.test.ts` (verdict, 13) + `unit/resolverIdempotency.test.ts` (seam, 8 — replay sans ré-exécution, scope identité) + banc live `http/.../ws-data-plane-auth` (admin).

### Response decorators

```typescript
@HttpCode(201)          // Reflect metadata route:httpCode — appliqué par Resolver avant action
@Header("X-Foo", "bar") // Reflect metadata route:responseHeaders — accumulable, appliqué avant action
@Redirect("/url", 302)  // Reflect metadata route:redirect — appliqué si action retourne void/null
```

**Metadata d'action FIGÉES par route** : `route.actionMeta` (`RouteActionMeta` = `{paramsMeta, redirectMeta, httpCode, headerEntries, sessionIntent}`), memo au 1er hit via `resolveActionMeta(route)` (pattern frère `routeExpectsBodyStream`) → **0 `Reflect.getMetadata`/`Object.entries` par requête** (avant : ~6/req). `computeActionMeta(ctor, method)` = calcul pur (chemin froid forward). Snapshot PARTAGÉ entre requêtes — ne JAMAIS muter. Posé après `generateId()` → hash route stable. A/B mono prod : ~+6 % RPS (cumul V3.1+V3.2).

**Singleton par défaut, `@Scope("request")` explicite** :

- **Accessors ALS** : état de requête du Controller → accessors `shadow ?? dérivation` (`#context` posé par `setContext` ; `request/response/method/query*` dérivent du context LIVE ; `context` retombe sur `RequestContext.getContext()` si champ absent). Per-request : 0 lecture ALS. Payload ALS porte `context` (posé par http-kernel, HTTP+WS).
- **Défaut `static scope = "singleton"`** (`Controller.scope`, hérité, lu `new.target` + Resolver — 0 Reflect). Singleton : bindé container KERNEL (jamais celui de la requête — clean()é), pas de `setContext`, cache **promesse** sur `Router.getSingletonController` (anti-race création), `initialize()` 1× création, `setRoute`/`queryOverride` jamais posés. `@Scope("request")` = une instance par requête (par CONNEXION en WS) : pour injecter un service `request`, préparer chaque requête dans `initialize()`, garder un état sur `this`. ⚠️ homonyme `Scope` DI core.
- **Pont `api.request` → singleton** : résolveur PAR APPEL jamais rangé sur `ctx.resolver` (celui de la connexion). Le pont le passe dans la charge de SON `RequestContext.run` (clé `resolver`, JAMAIS `RequestContext.set` : store de connexion partagé). Getters `route`/`query` d'un singleton : `#shadow ?? store.resolver ?? store.context` — 1 lecture ALS. Sans ça : `AdminApiController` lit la route de la connexion → 500 sur tout le data plane Studio par socket.
- **Filets singleton** (`singletonGuard.ts`) : setters d'état (`context/request/response/method/query*/body`, `setContext`, `setRoute`) lèvent `TypeError` sur un singleton, TOUS environnements (`#assertPerRequest`, cold path). En dev seulement, `guardSingletonState` (Resolver, APRÈS `initialize()`) convertit chaque champ propre en accesseur qui lève + `preventExtensions`. Ne voit pas : `#privé`, `this.map.set(…)`. `isDevelopment(env)` = seule définition du dev du paquet (sonde CSP comprise).
- **Callback hors bulle ALS** : un singleton n'y retrouve pas `this.context` (écouteur d'un émetteur préexistant — `response`/socket/hub — ou minuteur armé hors requête). Lire le contexte AVANT, en local (`streamFile` lit `this.context` une fois, dans la bulle, puis le confie à `openStream`).
- **`Router.setController` = entonnoir UNIQUE** (décorateur `@controllers` + 10 contrôleurs internes enregistrés en direct) : `Injector.assertNoCaptiveDependency` + `ctor.assertScope?.()` (statique, no-op ; `RealtimeController` refuse le singleton) → `BootConfigurationError` fatale.
- **`ResourceController<T>`** : `static scope = "singleton"` PAR DÉFAUT (sous-classe peut rétrograder). `IResourceService<T>` structurel (find/findById/create?/updateOne?/delete? — aligné AbstractCrudService, 0 dep orm-core). Helpers `listResource/getResource/...` = valeur BRUTE (seam multi-transport) ; écriture absente → 501 ; criteria JAMAIS implicites (deny-by-default). POC `/poc/r-books` + E2E anti-data-race (`resource-singleton.test.ts`).
- **Garde-fou executeAction** : pointeur container `"controller"` vérifié `instanceof` (connexion WS multi-invoke : pointeur réécrit par un re-routage → mauvaise instance sinon). Court-circuité hot path HTTP.
- **A/B** : singleton ≈ per-request (bruit ±5 %) — V4 = archi/sécu concurrence, pas perf.

**`@Redirect` flow** : action retourne void → `context.redirect(url, code)` → `returnController(undefined)` → `isRedirect=true` → `context.send()`.

**Metadata keys exportées** : `HTTP_CODE_METADATA`, `HEADERS_METADATA`, `REDIRECT_METADATA`, `PARAM_ARGS_METADATA`, `RedirectMeta`, `ParamMeta`, `ParamSource` + `RouteActionMeta`, `computeActionMeta`, `resolveActionMeta`.

## gRPC — `@nodefony/framework/grpc` (ADR-0026 D1, expérimental)

- Doc : `docs/grpc.md` (publique) + `.claude/skills/nodefony-framework-dev/references/grpc.md` (agents). Démarrage rapide = `tests/fixtures/grpc/{proto/greet,controllers/GreetController.ts}`, identité page ↔ fichiers gardée par `grpcQuickstart.test.ts` (le bloc suit `<!-- example: GreetController.ts -->`).
- `@GrpcService(Contrat)` (`nodefony/grpc/GrpcService.ts`) sur `class X extends GrpcController`, déclarée par `@controllers`. Contrainte de type `GrpcServiceClass<S>` = `new (...never[]) => GrpcController & ServiceImpl<S>` (méthode manquante/mal typée = TS). Monte À L'IMPORT une route littérale par méthode : `POST /<paquet.Service>/<Méthode>` (+ `GET` si `idempotency === NO_SIDE_EFFECTS`), `classMethod: "serveGrpc"`, `@Domain`/`@BypassFirewall` par `applyDeclaredRouteOptions` (règle partagée avec `@controller`). Un contrat = un point d'entrée (refus à la déclaration).
- `GrpcController.assertScope()` (appelé par `Router.setController`, AU DÉMARRAGE) : refuse sans `@GrpcService`, méthode absente, nom réservé (`getReservedActionNames` + `serveGrpc`/`grpcEndpoint`), décorateur inerte (paramètres, schéma, `@UseSession`, `@Csp`, `@Idempotent`, `@HttpCode`, `@Header`, `@Redirect` — méthode OU classe) ; FIGE `route.actionMeta = computeActionMeta(Classe, méthodeDuContrat)` (+ `bodyStream`) et `route.bodyStream = true`; pose `grpcEndpoint` (http) sur le prototype.
- `serveGrpc()` : action de base, synchrone, `endpoint.serve(this.context, this)`.
- Gotcha : un nom de méthode proto = un membre de `Controller` (`Render`, `Remove`…) → TS2416 puis refus au démarrage ; renommer dans le contrat.

## Harnais HTTP — `@nodefony/framework/testing` (`nodefony/testing/index.ts`)

- `createHttpHarness({ externalServices?, root?, env? })` → `IHttpHarness { kernel, request(méthode, url, { headers, body }), csrfHeaders(cookie?), signIn(id, mdp), close() }`. `signIn`/`csrfHeaders` rejouent par `replayHeaders` (cœur, `runtime/authRoutes.ts`) — même règle que `nodefony/testing#csrfHeaders`. Doc publique : `docs/controller.md` § Tester une action sans serveur ; preuve : `tests/integration/httpHarness.test.ts` (renderBytes 200/206/416/HEAD/If-Range).
- Boot : `new Kernel("production", null)` (`NODE_ENV` prime, cf `resolveRuntimeEnv`), `ownsProcess = false`, `runProfile` = `CONSOLE_DATA_RUN_PROFILE` (défaut) ou `CONSOLE_RUN_PROFILE` (`externalServices: false`), jusqu'à `onPostReady` — pas de commande ⇒ jamais de `finishOrPark`.
- Transport : `http.createServer()` jamais en écoute, listener `HttpKernel.onHttpRequest(req, res, "http")` ; par requête un `duplexPair()`, `server.emit("connection", côtéServeur)`, `http.request({ createConnection })` — ⚠️ JAMAIS `agent: false` (ignore `createConnection` → ECONNREFUSED). Le côté serveur reçoit `remoteAddress`/`remotePort`/`localAddress`/`timeout`/`setTimeout`/`setNoDelay`/`setKeepAlive` (lus par Request, rate limit, StreamLifecycle).
- Gardes AVANT boot : racine (`root` ?? `findProjectRoot(cwd)`), `dist` frais (`checkFreshness` du cœur : `dist-missing`/`dist-stale` → refus qui nomme `npm run build`), un seul harnais par process (singleton kernel + `Router.routes` statique). `process.chdir(root)` et `env` le temps du harnais, rendus par `close()` (aussi sur un démarrage qui lève).
- Gotchas : `NODE_ENV=test` ⇒ moteur production ⇒ modules `policy:"dev"` écartés (le module `test` du dépôt exige `NODE_ENV=development`). Config vitest unitaire du framework `isolate: false` ⇒ le test du harnais vit en intégration (isolation par fichier). Le `dist` d'un module local n'est pas contrôlé.
- Gabarit : `create controller --kind rest` rend `tests/<kebab>-http.test.ts` (`templates/controller/rest/tests/`) ; `verify` de l'app = `build` AVANT `test`.

## Réponses en flux — `renderSse` / `renderStream`

- Habillages MINCES de `HttpContext.openSse` / `HttpContext.openStream` (http) : 500 hors HTTP, rien d'autre. Le cycle de vie (prise de la réponse, session, gardes, parité) vit dans http (`StreamLifecycle`, cf `http/MEMORY.md`).
- `renderStream(source, options?)` → `Promise<{reason,bytes}>` qui ne rejette JAMAIS. `return this.renderStream(…)` est sûr : le Resolver reçoit un objet, `sended` est vrai → rien n'est renvoyé par-dessus (`Resolver.returnController`).
- **Retour d'action = `Response` Web ou flux nu** (`Resolver.returnObject`, HTTP seulement) : `Response` → `HttpContext.openWebResponse` (http) ; `Readable`/`ReadableStream` → `openStream(source)` sans option. Testés APRÈS `isArray`/`isPlainObject` : l'auto-JSON ne paie rien. Réponse déjà partie → corps de la `Response` annulé (`IGNORE_CANCEL_ERROR`). WS : ignorés (ni statut ni en-têtes). Banc : `http/tests/http/webResponse.test.ts`, routes `/nodefony/test/stream/web/*`.
- **Aiguillage `returnController`** : `isPromise` → `typeof` natif UNE fois (jamais `typeOf()` du cœur : Date/RegExp/`arguments`/Error + un `toString.call` refait par `isPlainObject`) → `returnObject` (tableau, objet simple, Buffer, `String`, réponse Nodefony, `sended`, Date/RegExp/Error → `returnNothing`, `Response`/flux, instance non rendable) ; `returnNothing` = redirection / statut sans corps / `waitAsync`. Méthodes `private` (pas `#`) : le micro-banc les appelle sur un prototype réel. Mesure : `nodefony-load-test/scripts/micro/micro-return-controller-ab.mjs`.
- Processus fils : `try { await this.renderStream(child.stdout) } finally { child.kill("SIGKILL") }` — la source est détruite par le flux (EPIPE libère un producteur bloqué), le `kill` arrête ce qu'on a lancé.
- **`streamFile` = `openStream(createReadStream, { status: response.statusCode, live:false, idleTimeout:0, headers })`** : 500 hors HTTP ; `EACCES` à l'ouverture → 500 par `onError` (l'ancien code rendait 200) ; lecture BORNÉE `end = min(options.end, size-1)`, `Content-Length` = longueur de l'EXTRAIT (Node refuse `end < start` → extrait vide non borné, la brique coupe l'excédent) ; en-têtes de l'appelant copiés, jamais mutés. Rend le `ReadStream` (détruit).
- **Plages d'octets = UNE règle** (`byteRange.ts`, pur) : `selectByteRange(method, request, validators, length)` → `IByteRange` (206) | `"unsatisfiable"` (416) | `null` (200), appelée par `renderMediaStream` (fichier) ET `renderBytes` (`Uint8Array` en mémoire, tranche = `subarray`, jamais copiée ; validateurs = ceux que l'appelant pose, aucun hachage) ; `contentRange` ; `parseByteRange` + `IByteRange`/`ByteRangeOutcome` exportés du paquet. Test de parité `Controller.test.ts` (14 cas, même verdict par les deux méthodes) ; bancs réels `http/…/renderBytes.test.ts` (fuzz à graine, HTTP/2 concurrent, curl, ffmpeg HLS — capacité `gates.ts#FFMPEG_EXPECTATION`) ; route `src/modules/test` `ByteRangeController` (sans session).
- **RFC des fichiers** (`renderMediaStream`/`renderFileDownload`) : `Range` lu SEULEMENT si GET (§14.2), et sous `If-Range` seulement si `ifRangeHolds` (ETag FORTEMENT égale, ou date = `Last-Modified` fort, ≥ 1 s) ; préconditions (`conditionalRequest.ts`, pur) : `fileValidators` (ETag forte `"taille-mtimeµs"` en hexa, `Last-Modified` borné à maintenant) → `evaluatePreconditions` dans l'ordre §13.2.2 AVANT ouverture → 304/412 via `#answerPrecondition` (304 = champs §15.4.5 seuls), helper rend `null` ; ETag/Last-Modified de l'action GAGNENT et servent à comparer ; `Cache-Control: private, no-cache` si absent (`FILE_CACHE_CONTROL`, RFC 9111 §4.2.2) ; extrait `start`/`end` = ni validateur ni évaluation ; option `validators: false` (dans `ReadStreamOptions`) = ni validateur, ni évaluation, ni `Cache-Control` par défaut (`NO_VALIDATORS`) — pour une date non fiable (archive, build reproductible) ; en-têtes posés AVANT l'appel (`@Header`, `setHeader`) lus par `response.getHeader` ; défaut de toute l'app = config `fileServing` (`validators`, `cacheControl` nullable, CR/LF refusé au boot) → `configureFileServing` appelé par `Framework.onKernelRegister`, état module-level initialisé par `fileServingSchema.parse({})` (même défaut sans noyau) ; option d'appel `validators` > config ; `Content-Disposition` par `contentDisposition()` (RFC 6266 §4.3 + RFC 8187 : repli ASCII `_` pour hors ASCII, `"`, `\`, `%`, puis `filename*=UTF-8''`) ; `Expires` = `EXPIRED_HTTP_DATE` (`"0"` n'est pas une HTTP-date, RFC 9111 §5.3). Unitaires : `tests/unit/Controller.test.ts` « fichiers en flux », mutation vue rouge par règle.

## Resolver Pipeline (détail)

```
callController()
  → meta = resolveActionMeta(route)              // P5 memo (forward : computeActionMeta)
  → _applyResponseMeta(controller, meta)         // @HttpCode + @Header (0 Reflect)
  → action(...args)                              // args via meta.paramsMeta si décorés
  → _handleRedirect(actionResult, redirectMeta)
    → si redirectMeta + void → context.redirect() → returnController(undefined)
    → sinon → returnController(actionResult)
  → returnController()
    → Promise → unwrap récursif
    → string → context.send()
    → HttpResponse/Http2Response/WebsocketResponse → retourner direct
    → void + isRedirect → context.send()
    → void + statut SANS CORPS (204/205/304) → context.send()   ← « rien à dire »
    → void → waitAsync = true                                   ← « l'action envoie elle-même »
```

**Retour `null`/`undefined` — 2 sens, tranchés par le STATUT** (`NO_BODY_STATUS`, RFC 9110) :
statut 204/205/304 → réponse **vide envoyée** ; tout autre statut → `waitAsync` (l'action est
censée envoyer plus tard). Sans cette distinction, un `@Delete @HttpCode(204) { …; return null; }`
**pendait jusqu'au délai de réponse** alors que la suppression avait eu lieu — vécu sur une ressource
générée par `create entity`, invisible avant car aucun code du repo ne rendait un 204. 6 tests
(`Resolver.test.ts` § statut sans corps), dont la non-régression du 200.

**`IResourceService.find(criteria?, options?)`** porte désormais `IResourceReadOptions`
(`limit`/`offset`/`order`/`relations`) → `listResource(criteria, options)`. Une liste sans borne est
une fuite qui attend son heure ; le controller généré plafonne (défaut 25, max 100).

## Gotchas

**Router.routes est statique** : module-level — une seule liste pour tout le process. `removeRoutes()` affecte tout le monde.

**`Route.match()` attend `URL` object** — pas de string pour `context.request.url`.

**`requirements.methods` vs `route.method`** : seul `requirements.methods` est vérifié par `matchRequirements()`. `@Get/@Post/etc` utilisent `requirements.methods`. L'ancien champ `route.method` n'est plus utilisé pour le filtrage.

**`Controller.session` prop écrase la méthode** : si une méthode de controller s'appelle `session()`, `controller["session"]` retourne la Session (prop instance) pas la méthode. Bug subtil : `Resolver.callController` → "Route Action not found". **Règle : ne jamais nommer une action `session`, `request`, `response`, `context`, `method`.**

**query first param bug** : `qs.parse(url.search)` sans `ignoreQueryPrefix:true` → premier param = `"?name"` au lieu de `"name"`. Bug pré-existant `@nodefony/http`. Les tests d'intégration testent seulement le 2ème param.

**`extractControllerFilePath`** dans routerDecorators : stack trace regex `controllers?/.*\.js` — fonctionne uniquement avec fichiers compilés en `.js`.

**`bluebird`** dans Resolver : `returnController` gère `BlueBird` + native Promise + `isPromise()`. Ne pas supprimer.

**`@Redirect` envoie via `returnController(undefined)`** — ne jamais `return` directement après `context.redirect()` dans Resolver, sinon la réponse n'est pas envoyée.

**`Response.redirect()` défaut = 302** (liste blanche RFC 9110 §15.4 : 301/302/303/307/308) — statut absent ou hors liste → 302 + log WARNING. Un 301 ne sort que s'il est demandé (cache navigateur quasi permanent).

## Types exportés (index.ts)

```typescript
export default Framework;
export {
  Controller,
  ResourceController,
  Route,
  Router,
  Resolver,
  AdminBroker,
  AdminApiController,
  Eta,
};
// (liste complète des décorateurs + controllers auth = voir index.ts — source de vérité, ne pas dupliquer ici)
// decorators
export {
  route,
  controller,
  controllers,
  Get,
  Post,
  Put,
  Delete,
  Patch,
  HttpCode,
  Header,
  Redirect,
  Param,
  Body,
  Query,
};
// types only
export type { IController, IRoute, IResolver };
```

## Tests

<!-- prettier-ignore -->
| Suite | Fichier | Nb | Scope |
| --- | --- | --- | --- |
| Route | `unit/Route.test.ts` | 28 | constructor, compile, match, variables, defaults, matchRequirements, setPrefix, toObject, requirements API |
| Router | `unit/Router.test.ts` | 11 | createRoute, getRoutes, removeRoutes, matchRoutes |
| @route/@controller | `unit/routerDecorators.test.ts` | 10 | route registered, prefix, multi-route, metadata cleanup, pattern + @Param/@Body/@Query metadata storage |
| @Get/Post/etc + @HttpCode/@Header/@Redirect | `unit/httpMethodDecorators.test.ts` | 23 | auto-naming, requirements.methods, metadata storage, combined |
| Controller intégration | `integration/controller.test.ts` | 23 | renderJson, @HttpCode, @Header, redirect(), @Redirect, errors, query, method constraints, context, session |
| @Param/@Body/@Query intégration | `http/decorators.test.ts` | 10 | @Param clé unique/multiple/sans clé, @Query avec/sans, @Body complet/champ/absent, combinés |
| **AdminBroker** | `unit/AdminBroker.test.ts` | 10 | register/dup throw/has/getApi/list/unregister, resolvePath, mountAll (routes+resolve O(1)+idempotent), register-after-mount throw |
| **Admin data plane** | `integration/admin-dataplane.test.ts` | 15 | kernel/http/framework/syslog endpoints, **catalogue `/framework/api/admin`**, **param `{name}` (regexp)**, **404 enveloppe**, **non double-wrap**, header x-nodefony-instance, 405 |
| **TOTAL** |  | **137** | **92 unit + 45 intégration** (server requis pour intégration) |

Lancer : `npm test` (unit) — `npm run test:integration` (unit + intégration, serveur requis 5151/5152). Tests admin = régression des 2 bugs trouvés (params/enveloppe).

## @Domain + routing par vhost (cf `Route.ts`, `routerDecorators.ts`, `router.ts`)

- **`@Domain(pattern|patterns)`** : décorateur CLASSE (contrôleur entier) + MÉTHODE. Alimente
  `route.host`. Précédence `@route({host})` > `@Domain` méthode > `@Domain` classe. ⚠️ en CLASSE,
  placer SOUS `@controller` (décorateurs classe = bas en haut ; `@controller` construit les routes).
- **`Route.host`** : `string|string[]`. Pré-compilé en `hostRegexp: RegExp[]` dans `compile()`
  (host + `requirements.domain`) via `compileDomainPatterns` (@nodefony/http). `matchHostname` →
  `isDomainAllowed` → **403** (RFC 9110 ; ex-401). `undefined` = servie sur tous les vhosts (0 ns).
- **Virtual hosting** (même path, vhost ≠) : `Router.resolve` boucle + `catch → continue` (fallthrough)
  → la route du bon vhost est choisie. Preuve e2e : `domain-routing.test.ts` (module test, DomainController).
- **Router Pass 2 (405 Allow) host-aware + AGRÉGÉE RFC 9110 §15.5.6** : une route
  restreinte à un autre vhost est exclue du calcul du `Allow` (`isDomainAllowed`) — sinon un 403
  domaine serait masqué par un 405 trompeur. La pass 2 s'exécute AUSSI quand la pass 1 finit sur
  une 405 (ex-écart « Allow = dernière route scannée » corrigé) → **tout 405 HTTP sort de la pass 2
  avec l'agrégat** des méthodes du path sur ce vhost. **`Route.match` vérifie hostname AVANT
  methods** (la ressource cible = URI host compris) → une route d'un autre vhost jette 403, jamais
  une 405 qui fuiterait SES méthodes ; path 100 % autre-vhost = 403 quelle que soit la méthode.
  **Pseudo-méthode `WEBSOCKET` exposée dans l'agrégat d'un path duplex** (décision figée : token
  d'extension légal RFC + révèle la surface duplex REST≡WS). Banc NR §B/§D (28 invariants).
- `domainAlias` kernel SUPPRIMÉ → barrière sécu = `http.trustedHosts` (cf http MEMORY). `@Domain` =
  source unique des vhosts servis (plus de double déclaration / "concordance" kernel↔route).
