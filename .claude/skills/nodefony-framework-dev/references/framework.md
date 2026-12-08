# @nodefony/framework (Router/Controller/admin) — référence complète (recettes + API + internals + gotchas)

> Chargé à la demande par `SKILL.md`. **1 concern = 1 fichier** : recettes copier-coller PUIS API publique + internals + gotchas du module. Vérité courante (édition en place, git = historique).

## ▸ Partie A — Recettes (copier-coller, usage)

> Chargé à la demande par `SKILL.md`. Le back EXPOSE le contrat ; `nodefony-studio-dev` le CONSOMME.

## Sommaire

- Endpoint admin data plane (broker `IAdminApi`, RBAC `ROLE_NODEFONY_ADMIN`, audit, duplex)
- Lien full-stack : côté front → `nodefony-studio-dev` (page + `useResource`/`ApiClient` + pont socket)

---

### Endpoint admin data plane (Studio)

```typescript
// Producteur (module http/kernel/orm…) — importe SEULEMENT depuis "nodefony" (jamais framework : cycle)
import type { IAdminApi, IAdminRegistry } from "nodefony";

export function createXxxAdminApi(mod: MyModule): IAdminApi {
  return {
    adminNamespace: "xxx",
    adminDescriptor: () => ({ name: "xxx", order: 50 }),
    adminEndpoints: () => [
      {
        path: "/things",
        method: "GET",
        role: "ROLE_NODEFONY_ADMIN",
        handler: () => ({ things: [] }),
      }, // succès = donnée BRUTE (pas {body}, sinon double-wrap)
    ],
  };
}
// enregistrement dans onKernelBoot : (this.kernel.container.get("adminBroker") as IAdminRegistry).register(api)
```

- Routes admin = **≥3 segments** `/nodefony/<ns>/api/*` (jamais mono-segment → collision SPA Studio).
- L'enveloppe `{status,headers,body}` n'est lue que si `status` OU `headers` présent (sinon donnée brute).
- RBAC : `request.roles` vide tant que P6 absent → 403 inactif (mock), s'activera sans changer le code.
- Le front consomme `store.api.getAbsolute<T>("/nodefony/xxx/api/things")`. Per-instance (header `x-nodefony-instance`).

---

## Côté FRONT (full-stack) — consommation Studio

Le pendant front de cet endpoint vit dans **`nodefony-studio-dev`** :

- page sous `routes/`, fetch via `useResource(() => store.api.getAbsolute(...))` (HTTP) ou pont `api.request` (socket) ;
- contrat partagé = types `I*Api`/`I*Controller` exportés (jamais une copie figée). Voir `nodefony-studio-dev` → `references/realtime.md` + recette « page données ».

## ▸ Partie B — API, internals & gotchas

> Chargé à la demande. **Autosuffisant** : coder avec `@nodefony/framework` depuis le **dist npm**
> seul (projet consumer, sans le source). Rôle de CE fichier = **surface API + internals + gotchas
> PROPRES au framework**. NE duplique PAS : recettes d'usage → `references/recipes-{core,http,admin}.md` ;
> gotchas transverses (idempotence codes RFC, hot-path, ALS, redirect whitelist…) → `references/gotchas.md` ;
> sécurité (coder en sûreté, sources) → `references/security.md`.
>
> Ancres `fichier:ligne` relatives à `src/packages/@nodefony/framework/`. Intemporel (pas de dates/phases).

## Sommaire

- [Purpose](#purpose)
- [Exports publics (`index.ts`)](#exports-publics-indexts)
- [API — `Router`](#api--router)
- [API — `Route`](#api--route)
- [API — `Resolver`](#api--resolver)
- [API — `Controller` (+ `ResourceController`, controllers concrets)](#api--controller)
- [API — Décorateurs](#api--décorateurs)
- [API — `AdminBroker` / `IAdminApi` / `AdminApiController`](#api--adminbroker--iadminapi--adminapicontroller)
- [API — Moteur de vues (Eta)](#api--moteur-de-vues-eta)
- [API — Idempotence (store + registre)](#api--idempotence-store--registre)
- [Internals — pipeline de résolution](#internals--pipeline-de-résolution)
- [Internals — `match()` + methodOverride + 405/host](#internals--match--methodoverride--405host)
- [Internals — seam sécurité](#internals--seam-sécurité)
- [Internals — seam idempotence](#internals--seam-idempotence)
- [Internals — `callController`/`executeAction`/`initialize`/scope](#internals--callcontrollerexecuteactioninitializescope)
- [Internals — `RouteActionMeta` (memo)](#internals--routeactionmeta-memo)
- [Internals — contrat de retour controller](#internals--contrat-de-retour-controller)
- [Gotchas spécifiques framework](#gotchas-spécifiques-framework)

---

## Purpose

Routeur HTTP+WS + Controller de base + Resolver + décorateurs (style Symfony `@route`/`@controller`
fusionnés avec NestJS `@Get`/`@Body`/`@IsGranted`) + data plane admin Studio + moteur de vues Eta.
Dépend de `@nodefony/http` (Context/Request/Response) et de `nodefony` (core : Service, Injector,
RequestContext, contrats `IAdminApi`/`IIdempotencyStore`). **Ne peut JAMAIS importer
`@nodefony/security`** (security dépend de framework) → tout service sécu est résolu **par nom** via le
container (`authorization`, `authFlow`, `tokenService`…).

---

## Exports publics (`index.ts`)

`Framework` (default, classe `Module`). Nommés (`index.ts#Framework.onKernelBoot`) :

- **Classes** : `Controller`, `ResourceController`, `Route`, `Router`, `Resolver`, `AdminBroker`,
  `MemoryIdempotencyStore`, `AdminApiController`, `Eta`.
- **Controllers d'auth concrets** + leur `mount*` : `SessionAuthController`/`mountSessionAuthRoutes`,
  `TokenAuthController`/`mountTokenAuthRoutes`, `WebAuthnController`/`mountWebAuthnRoutes`,
  `OAuth2Controller`/`mountOAuth2Routes`, `ApiKeyController`/`mountApiKeyRoutes`,
  `TotpController`/`mountTotpRoutes`.
- **Producteurs admin** : `createKernelAdminApi`, `createFrameworkAdminApi`, `createSyslogAdminApi`.
- **Décorateurs** : `route`, `controller`, `controllers`, `Get`, `Post`, `Put`, `Delete`, `Patch`,
  `Options`, `Head`, `All`, `Domain`, `BypassFirewall`, `IsGranted`, `RequireScope`, `Anonymous`,
  `Csp`, `CsrfProtect`, `CsrfExempt`, `Idempotent`, `CurrentUser`, `Scope`, `UseSession`, `HttpCode`,
  `Header`, `Redirect`, `Param`, `Body`, `Query`, `Headers`, `Cookie`, `Session`, `Req`, `Res`,
  `UploadedFile`, `UploadedFiles`, `routeExpectsBodyStream`.
- **Idempotence** : `registerIdempotencyStore`, `getIdempotencyStoreFactory`, `listIdempotencyStores`.
- **Config** : `frameworkConfigSchema`, `frameworkConfigJsonSchema`. `graphql` (façade @graphql-tools).
- **Types** : `IController`, `IRoute`, `IResolver`, `IAdminBroker`, `IAdminRoute`, `IIdempotencyStore`,
  `IdempotencyOutcome`, `IdempotentResponse`, `IResourceService`, `ControllerScope`, `SecurityClause`,
  `SecurityRequirement`, `CspDirectives`, `IFrameworkConfig`, `IdempotencyStoreFactory`…

> ⚠️ `Twig`/`Ejs` **n'existent plus** : moteur unique = `Eta` (cf [moteur de vues](#api--moteur-de-vues-eta)).
> Les `module-level` `frameworkConfigSchema` et `MemoryIdempotencyStore` sont enregistrés via
> `@services([Router, Eta, AdminBroker, MemoryIdempotencyStore])` (`index.ts`).

**Module `Framework`** (`index.ts#Http.onKernelRegister`) — hooks : `onKernelRegister` (valide config Zod →
`this.options`) · `onKernelBoot` (résout store d'idempotence distribué si `idempotency.store!=="memory"`,
fail-loud prod / fail-soft dev) · `onKernelReady` (register producteurs admin kernel/framework/syslog +
`broker.mountAll()` PUIS monte conditionnellement les routes d'auth selon présence du service :
`authFlow`→sessionAuth, `tokenService`→token, `webauthn`, `oauth2`, `apiKeys`, `totp` ; absent = 404,
0 surface).

---

## API — `Router`

Service `@injectable()` `"router"` (`nodefony/service/router.ts#Router`). Table `static routes: Route[]`
**module-level, partagée process-wide** (`router.ts#routes`,`126`).

| Méthode | Signature | Rôle |
| ------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------- |
| `resolve` | `(ctx, cleanPathOverride?, methodOverride?) → Resolver` (`router.ts#Router.resolve`) | point d'entrée du routage |
| `resolveController` | `(ctx, "module:ctrl:action") → Resolver` (`router.ts#Router.resolveController`) | forward interne |
| `getRoutes` | `(name) → Route                                                           | Route[]` (`router.ts#Router.getRoutes`) | lookup / dump |
| `removeRoutes` | `(name?) → void` (`router.ts#Router.removeRoutes`) | retire 1 route (ou tout si vide) + invalide l'index |
| `matchRoutes` | `(path) → RegExpExecArray[]` (`router.ts#Router.matchRoutes`) | toutes les routes dont le pattern matche |
| `getSingletonController` | `(ctor, create) → Promise<Controller>` (`router.ts#Router.getSingletonController`) | cache promesse singleton (V4.3) |
| `static createRoute` | `(name, RouteOptions) → Route` (`router.ts#Router.resolve`) | push table + invalide l'index |
| `static setController` | `(ctor, module) → ctor` (`router.ts#Router.resolve`) | `proto.module` (writable:false) + clé `module:Class` + propage `route.module` |
| `static getRoutesForController` | `(ctor) → Route[]` (`router.ts#Router.resolve`) | log des routes d'un controller |

---

## API — `Route`

`Route implements IRoute` (`nodefony/src/Route.ts#Route`). `RouteOptions` (`Route.ts#RouteOptions`) :
`path`, `constructor`, `classMethod`, `prefix`, `method`, `host`, `defaults`, `requirements`,
`filePath`, **`bypassFirewall?`** (court-circuite le firewall, défaut `false`). `RouteRequirements`
(`Route.ts#RouteRequirements`) : `domain`, `scheme`, `methods` (`HTTPMethod[]|HTTPMethod|"a,b"`), `protocol`.

Champs notables : `variables: string[]` = **NOMS** des params `{x}` (`Route.ts#replaceCallback`) ; `pattern: RegExp`
(compilée flag `i`) ; `methodsSet`/`methodsAllow`/`varRegexp` (pré-compilés au boot) ; `hostRegexp`
(vhosts) ; `bodyStream?`/`actionMeta?` (memo lazy) ; `bypassFirewall`.

Méthodes : `static cleanPathname(ctx)` (`Route.ts#Route.cleanPathname`, pathname sans slash final, **1×/req**) ·
`match(ctx, cleanPath?, methodOverride?)` (`Route.ts#Route.match`) · `compile()` (`Route.ts#Route.compile`) ·
`compileRequirements()` (`Route.ts#Route.compileRequirements`) · `matchRequirements(ctx, methodOverride?)` (`Route.ts#Route.matchRequirements`) ·
`matchHostname(ctx)` (`Route.ts#Route.matchHostname`, 403 si vhost interdit) · `addRequirement`/`getRequirement` ·
`generateId()` (md5) · `toObject()`/`toLogLine()`.

---

## API — `Resolver`

`Resolver implements IResolver` (`nodefony/src/Resolver.ts#Resolver`). **POJO per-requête, n'étend PAS
`Service`** ; 1 par requête HTTP, 1 par connexion WS (réutilisé par message). Cache du controller sur
`context.container` clé `"controller"` (survit au Resolver).

Champs : `controller`, `actionName`, `action`, `route`, `variables: unknown[]` (VALEURS matchées),
`resolve`, `bypassFirewall`, `acceptedProtocol`, `queryOverride` (pont WS-RPC, `Resolver.ts#Resolver.queryOverride`),
`methodOverride` (méthode logique WS, `Resolver.ts#Resolver.methodOverride`).

| Méthode | Signature | Rôle |
| ------------------------ | ----------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------ |
| `match` | `(route, ctx, cleanPath?) → map                                                     | undefined` (`Resolver.ts#Resolver.match`) | délègue `route.match`, pose route + intents sur le ctx |
| `parsePathernController` | `("module:ctrl:action") → void` (`Resolver.ts#Resolver.parsePathernController`) | forward |
| `getMatchedParams` | `() → Record<string,unknown>` (`Resolver.ts#Resolver.getMatchedParams`) | snapshot `{name}`→valeur (+ `*`) |
| `newController` | `(ctx?) → Promise<Controller>` (`Resolver.ts#Resolver.newController`) | instancie (DI) + cache, gère singleton |
| `executeAction` | `(data?, reload?, metaArg?) → Promise<{result, redirectMeta?}>` (`Resolver.ts#Resolver.executeAction`) | **exécute SANS rendre** (seam multi-transport) |
| `callController` | `(data?, reload?) → Promise<unknown>` (`Resolver.ts#Resolver.callController`) | exécute **PUIS rend** (pipeline normal) |
| `returnController` | `(result) → Promise<unknown>` (`Resolver.ts#Resolver.returnController`) | normalise la valeur vers le transport |

---

## API — `Controller`

`Controller extends Service implements IController` (`nodefony/src/Controller.ts#Controller`). Statiques :
`prefix = "/"` ; **`scope: ControllerScope = "singleton"`** (`"request"|"singleton"`, posé par `@Scope`,
lu via `new.target`) ; `assertScope()` (statique, appelé par `Router.setController` — une base qui
n'admet qu'une portée la fait respecter ; `RealtimeController` refuse le singleton).

**Getters/setters per-request (V4.1)** — dérivent du `context` LIVE (`shadow ?? context.x`), 0 alloc :
`context` (`Controller.ts#Controller.context`, retombe sur `RequestContext.getContext()` pour un singleton), `route`
(via `context.resolver`), `request`, `response`, `method`, `query` (URL seule), `body` (corps parsé), `files`,
**`session`** (getter direct `context.session ?? null`, `Controller.ts#Controller.#assertPerRequest` — **plus de
`startSession()`** ; activation par `@UseSession`/`@Session`/cookie). `module`, `template` (Eta).

| Méthode | Signature | Rôle |
| --------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `renderJson` | `(obj, status?, headers?) → Promise<Response>` (`Controller.ts#Controller.renderJson`) | JSON + `content-type` |
| `render` | `(data, encoding?, status?, headers?)` (`Controller.ts#Controller.render`) | délègue `context.render` |
| `renderResponse` | `(data, encoding?, status?, headers?)` (`Controller.ts#Controller.renderResponse`) | `context.send` brut |
| `renderView` | `(path                                                                     | FileClass, param={}, status?, headers?)` (`Controller.ts#Controller.renderView`) | lit le fichier → `template.render` (Eta) → HTML, injecte les helpers frontend |
| `renderFileDownload` | `(file, options?, headers={}) → Promise<ReadStream>` (`Controller.ts#Controller.renderFileDownload`) | `attachment` |
| `renderMediaStream` | `(file, headers={}, options={})` (`Controller.ts#Controller.renderMediaStream`) | Range RFC 9110 (`byteRange.ts#selectByteRange` → 206/416) |
| `renderBytes` | `(body: Uint8Array, headers={}) → MaybePromise<Response \| null>` (`Controller.ts#Controller.renderBytes`) | octets EN MÉMOIRE par plages (même règle, tranche = `subarray`) ; ETag fournie par l'appelant ; `null` = 304/412 parti |
| `streamFile` | `(file, headers?, options={}) → Promise<ReadStream>` (`Controller.ts#Controller.streamFile`) | pipe + cleanup fd (client parti) |
| `renderSse` | `(options?) → SseStream \| Promise<SseStream>` (`Controller.ts#Controller.renderSse`) | événements texte (`text/event-stream`) ; doc `http/docs/sse.md` |
| `renderStream` | `(source: Readable \| ReadableStream<Uint8Array>, options?) → Promise<{ reason, bytes }>` (`Controller.ts#Controller.renderStream`) | flux d'OCTETS (processus, relais `fetch`, archive) : réponse prise à l'appel, en-têtes au 1ᵉʳ morceau (erreur avant = vraie page 5xx), source DÉTRUITE à la fin, ne rejette jamais ; `Readable.from` → `{ objectMode: false }` ; doc `http/docs/byte-stream.md` |
| `redirect` | `(url, status?, headers?)` (`Controller.ts#Controller.redirect`) | délègue `context.redirect` |
| `forward` | `("module:ctrl:action", param?)` (`Controller.ts#Controller.forward`) | re-route interne (`reload:true`) |
| `getSession`/`getFlashBag`/`setFlashBag`/`addFlash` | (`Controller.ts#Controller.addFlash`,`386`) | session/flash |
| `getFileAsync` | `(file                                                                     | string) → Promise<FileClass>` (`Controller.ts#Controller.getFileAsync`) | stats async (préférer à `getFile`, sync `@deprecated`) |

**`ResourceController<T>`** (`nodefony/src/ResourceController.ts#IResourceService.findPage`) — controller souverain
**`static scope = "singleton"`** (stateless). Service injecté `IResourceService<T>` (`find`/`findById`
requis ; `create`/`updateOne`/`delete` optionnels). Helpers `protected` retournant la **valeur brute**
(seam multi-transport) : `listResource(criteria?)`, `getResource(id)`, `createResource(data)` (501 si
read-only), `updateResource(criteria, data)`, `removeResource(criteria)`. **Aucun critère implicite**
(pas de `find(this.query)` → deny-by-default).

**Controllers concrets** (montés conditionnellement par `Framework.onKernelReady`, cf
[exports](#exports-publics-indexts)) :

| Controller              | `mount*`                 | Service requis | Rôle                                          |
| ----------------------- | ------------------------ | -------------- | --------------------------------------------- |
| `AdminApiController`    | (broker)                 | —              | pont unique data plane admin                  |
| `SessionAuthController` | `mountSessionAuthRoutes` | `authFlow`     | login/logout/me BFF (routes `bypassFirewall`) |
| `TokenAuthController`   | `mountTokenAuthRoutes`   | `tokenService` | émission/rotation JWT                         |
| `WebAuthnController`    | `mountWebAuthnRoutes`    | `webauthn`     | cérémonies passkeys                           |
| `OAuth2Controller`      | `mountOAuth2Routes`      | `oauth2`       | social login (BFF)                            |
| `ApiKeyController`      | `mountApiKeyRoutes`      | `apiKeys`      | gestion PAT (zone data plane)                 |
| `TotpController`        | `mountTotpRoutes`        | `totp`         | self-service 2FA TOTP                         |

---

## API — Décorateurs

Tous dans `nodefony/decorators/routerDecorators.ts`. Reposent sur `reflect-metadata`
(`experimentalDecorators` requis). N'écrivent **QUE de la metadata** (0 logique sécu/cycle).

**Routage** : `controllers(ctrls)` (classe Module — hook `onBoot` → `Router.setController`) ·
`controller(prefix)` (classe controller — lit la metadata `@route` → `Router.createRoute`) ·
`route(name, RouteOptions)` (méthode).

**Méthode HTTP** (factory `httpMethodDecorator` ; auto-name `Class::method`) :
`@Get/@Post/@Put/@Delete/@Patch/@Options/@Head(path?, options?)` → `requirements.methods:[VERB]`
. `@All(path?, options?)` = **aucun** `requirements.methods` (matche toutes).
`options = Omit<RouteOptions,"path"|"method">`.

**Réponse** (Reflect, appliqués par le Resolver) : `@HttpCode(status)` · `@Header(k, v)`
(accumulable) · `@Redirect(url, status=302)`.

**Paramètres** (factory `paramDecoratorFactory` ; `(key?)`) — `ParamSource` :
`@Param(key?)` (, var de route ; `@Param()`=tous) · `@Query(key?)` · `@Body(keyOr{stream})`
( ; `@Body({stream:true})`=flux brut `Readable`, saute le parse) · `@Headers(key?)` (,
lookup lowercase) · `@Cookie(key?)` · `@Session(key?)` (active la session) · `@CurrentUser()` (,
user ALS, jamais le credential) · `@Req()`/`@Res()` · `@UploadedFile()` (1er fichier) /
`@UploadedFiles()` (tous).

**Routes à schéma** (ADR-0018, `src/routeSchema.ts`) : option `schema: { params, query, body, headers }`
(+ `bodyStream`) de `@route`/`@Get`… — Standard Schema par partie, validé APRÈS les gardes et AVANT
l'instanciation, 422 `SchemaValidationError` (`issues[].in`) ; action `(input: RouteInput<S, Stream>)`,
signature vérifiée à la compilation (`IHttpMethodDecorator`). Exclusif des décorateurs de paramètre
(refus au boot, `assertRouteSchemaDeclaration` dans `Router.setController`). Rangé par MÉTHODE
(Reflect), refusé par `Router.createRoute`.

**Sécurité** (déclaratif ; décision rendue par voter `authorization` par nom au runtime) :
`@IsGranted(attr|attr[], {subject?})` ( — clause `anyOf` en OR ; empilage = AND ; `subject`=nom
de param de route) · `@RequireScope(scope|scope[])` ( — axe scopes `api:action`, metadata
DÉDIÉE pour la découverte boot ; no-op pour session humaine) · `@Anonymous()` ( — public :
pose anonymous **+** bypassFirewall, override `@IsGranted` de classe).

**CSP/CSRF** : `@Csp({"frame-src":[…]})` (, additif classe+méthode) · `@CsrfProtect()` (,
synchronizer token HMAC) · `@CsrfExempt()` (, hors CSRF mais auth conservée).

**Idempotence** : `@Idempotent({required?})` — `IdempotentMeta{required}` (défaut `true`=strict).
No-op GET/WS-handshake ; précédence méthode > classe.

**Cycle de vie / divers** : `@Scope("singleton"|"request")` (, classe — pose `static scope`) ·
`@UseSession({context?,readOnly?,eager?})` (, classe+méthode — **unique** activation de session
explicite ; `resolveSessionIntent`) · `@Domain(pattern|patterns)` (, classe+méthode →
`route.host`) · `@BypassFirewall` ( — **flag SANS parenthèses**, route publique).

> Duals classe+méthode (`@Domain/@BypassFirewall/@IsGranted/@RequireScope/@Csp/@Idempotent/@UseSession/
@Anonymous`) : `target` = ctor (classe) ou prototype (méthode) → idiome `any` polymorphe assumé.

---

## API — `AdminBroker` / `IAdminApi` / `AdminApiController`

> Recette PRODUCTEUR (créer un endpoint admin) = `references/framework.md`. Ici = surface + internals.

**`IAdminApi`** (contrat producteur, dans le **core** `nodefony` — inversion de dépendance) :
`adminNamespace`, `adminDescriptor()`, `adminEndpoints() → IAdminEndpoint[]`. `IAdminEndpoint` :
`path` (relatif), `method`, `role`, `handler(IAdminRequest)`, `public?`. Producteur externe importe
SEULEMENT depuis `"nodefony"` (`IAdminApi`/`IAdminRegistry`), jamais framework (cycle).

**`AdminBroker`** Service `"adminBroker"` `implements IAdminBroker` (`nodefony/service/AdminBroker.ts#AdminBroker`).
Constantes : `rootPrefix="/nodefony"`, `apiSegment="api"`, `defaultRole="ROLE_NODEFONY_ADMIN"`.

| Méthode       | Signature                                              | Note                                         |
| ------------- | ------------------------------------------------------ | -------------------------------------------- |
| `register`    | `(api) → this` (`AdminBroker.ts#AdminBroker.register`) | **throw** si déjà monté / namespace dup      |
| `unregister`  | `(ns) → boolean`                                       | retire routes si monté                       |
| `has`         | `(ns) → boolean`                                       | (override de `Service.has`)                  |
| `getApi`      | `(ns) → IAdminApi?`                                    | ⚠️ **PAS `get`** (masquerait `Service.get`)  |
| `resolvePath` | `(ns, path) → "/nodefony/<ns>/api/<path>"`             |                                              |
| `resolve`     | `(routeName) → IAdminRoute?`                           | lookup O(1) du dispatch                      |
| `routes`      | `() → readonly IAdminRoute[]`                          | introspection                                |
| `mountAll`    | `() → void`                                            | idempotent ; 1 `Router.createRoute`/endpoint |

**`mountAll`** : chaque endpoint GET monté `methods:[method,"WEBSOCKET"]` (`AdminBroker.ts#AdminBroker.mountAll`) →
invocable par le pont WS-RPC `api.request` ; `endpoint.public` → `role=""` (RBAC court-circuité).
Nom de route = `admin.<ns>.<method>.<path>`. `Router.setController(AdminApiController, …)` gardé par
`hasOwnProperty("module")` (idempotent).

**`AdminApiController.dispatch(...args)`** (`nodefony/controller/AdminApiController.ts#AdminApiController.dispatch`) — 1 controller
pour N endpoints. `runAdmin()` (`nodefony/controller/AdminApiController.ts#AdminApiController.runAdmin`) transport-agnostique : `broker.resolve(route.name)` → `buildRequest`
(Context→`IAdminRequest`, params zippés depuis `route.variables`, body via ALS du pont WS sinon
`request.body`) → **RBAC** `isAdminGranted(roles, role)` (`src/adminRbac.ts`, fail-closed, 403 si rôle
absent ; `role===""`=public) → **idempotencyGate** → `handler` → `normalize`. Rendu : **HTTP** =
`renderJson(body,status,{…,"x-nodefony-instance":pid})` ; **WS** = body NU, status≥400 → `RpcError(-32000,
{status,body})`. Codec binaire activé (`realtimeService.textFrameCodec` porte un `bytesMarker`) → HTTP =
`codec.encode(body)` + `renderResponse` + en-tête `x-nodefony-bytes: $bytes` : des `Uint8Array` y prennent
la forme de la socket texte (REST ≡ socket, `tests/unit/adminBytesRest.test.ts`). Un objet applicatif
de la forme exacte `{"$bytes":"…"}` y LÈVE (même refus que la socket) → 500.

`normalize()` : l'enveloppe `{status,headers,body}` n'est reconnue que si `status` OU `headers`
présent — sinon donnée brute (⚠️ un `{body}` seul = double-wrap `{body:{body}}`).

---

## API — Moteur de vues (Eta)

**Moteur UNIQUE** = `Eta` (remplace EJS + Twig, retirés). `Eta extends Template` service `"template"`
(`nodefony/service/Eta.ts#Eta`). Choisi : écrit en TS (types fournis), ESM natif, autoescape, délimiteurs
`<% %>`/`<%= %>` (pas de collision TS/JSON/JSX).

- `render(str, data={}) → Promise<string>` (`Eta.ts#Eta.render`) — source chaîne (chemin chaud du Controller).
- `renderFile(path, data={}) → Promise<string>` (`Eta.ts#Eta.renderFile`) — depuis un fichier (CLI/Builder).
- Options : `autoEscape:true` (échappe `<%= %>` ; brut volontaire `<%~ %>`), `useWith:true` (locals nus
  comme EJS), `cache` = `true` en prod uniquement (`Template.ts#Template.constructor`, `Eta.ts#Eta.constructor`).

`Controller.renderView` lit le fichier (`FileClass`) puis appelle `template.render(source, locals)` ;
`withFrontendLocals` injecte `frontendTags`/`frontendDocument`/`asset` (service `frontend` par nom).

---

## API — Idempotence (store + registre)

**`IIdempotencyStore`** (contrat dans le **core** `nodefony`, re-export façade
`nodefony/interfaces/IIdempotencyStore.ts`) : `begin(key, fingerprint) → IdempotencyOutcome` (state :
`fresh`|`in-flight`|`replayed`{response}|`mismatch`) · `complete(key, IdempotentResponse)` · `abort(key)`
(+ `gc?` pour les stores SQL sans TTL natif). Sync (mémoire) **ou** async (distribué) → `evaluateIdempotency`
`await`e `begin`.

**`MemoryIdempotencyStore`** (`nodefony/service/IdempotencyStore.ts#MemoryIdempotencyStore`, service `"idempotencyStore"`,
défaut `@services`) : `Map` **lazy** (1er `begin`), 0 timer/listener (purge passive + éviction FIFO).
TTL réponse 600 s, lease in-flight 60 s, cap 1000.

**Registre de stores distribués** (`nodefony/src/idempotencyStoreRegistry.ts`) :
`registerIdempotencyStore(name, factory)`, `getIdempotencyStoreFactory(name)`, `listIdempotencyStores()`.
Driver **`redis`** builtin (enregistré au chargement de `index.ts#E2E_USER_IDENTIFIER`, résout le service `redis` par
nom → 0 import `@nodefony/redis`, 0 cycle). Sélection par config `idempotency.store`
(`nodefony/config/schema.ts#serverSchema`) ; `gcIntervalS` (défaut 600, 0=désarmé) + `gcJitter`. Échec de
résolution : **prod = fatal** (anti double-effet cluster) ; **dev/test = WARNING + fallback mémoire**
(`index.ts#classifyJsonRpcFrame`).

---

## Internals — pipeline de résolution

```
Router.resolve(ctx)                         router.ts#Router.routes
  cleanPath = Route.cleanPathname(ctx)      (1× pour tout le scan)
  index = routeIndex | buildRouteIndex()    partition statics(Map path.toLowerCase) / dynamics
  Pass 1 : merge ordonné littérales(path) ∪ dynamiques (par position d'insertion)
     resolver.match(route, ctx, cleanPath)  → 1ʳᵉ route qui matche path+method → return resolver
  Pass 2 : aucun match + HTTP → 405 + header Allow agrégé (RFC 9110 §15.5.6)
HttpKernel → resolver.callController()      Resolver.ts#Resolver._createController
  meta = resolveActionMeta(route)           memo, 0 Reflect/req
  meta.idempotent !== null ? _callWithIdempotency : executeAction + _handleRedirect
executeAction()                             Resolver.ts#Resolver.newController
  meta.security !== null → _enforceSecurity (403 AVANT instanciation — Zero Trust)
  controller = container.get("controller") | newController()   (instanceof check WS)
  args = paramsMeta ? _buildParamArgs : [...variables(, ...data)]
  _applyResponseMeta(meta)                  @HttpCode + @Header
  return { result: action(...args), redirectMeta }
_handleRedirect → returnController          normalise vers transport
```

**Index de routes** (`router.ts#IndexedRoute`-`121`) : `statics` = paths littéraux (Map → candidates O(1)) ;
`dynamics` = `{var}`/`*`/metachar regex → scan ordonné. `resolve()` fusionne **par position
d'insertion** → même séquence que le scan linéaire MOINS les littérales d'autres paths. Invalidé
(`routeIndex=null`) par `createRoute`/`removeRoutes` + garde-fou photo `length/first/last` (mutations
directes de `routes` des bancs de test). Ne court-circuite JAMAIS `resolver.match()`.

`match()` pose AUSSI sur le contexte (post-match, `Resolver.ts#Resolver.match`-`154`) : `sessionIntent`,
`cspDirectives` (si `@Csp`), `csrfProtect`/`csrfExempt` — consommés plus tard par le firewall.

---

## Internals — `match()` + methodOverride + 405/host

`Route.match(ctx, cleanPath?, methodOverride?)` (`Route.ts#Route.match`) : pattern-test → `hydrateDefaultParameters`
→ **`matchHostname` AVANT `matchRequirements`** (la ressource cible inclut le host : un vhost interdit
jette **403**, jamais une 405 qui fuiterait les méthodes d'un autre vhost) → renvoie `map` = captures
`res.slice(1)` (array hybride + accès par nom + `*`).

`matchRequirements(ctx, methodOverride?)` (`Route.ts#Route.matchRequirements`) : `methods` via `methodsSet` (Set UPPERCASE
pré-compilé) → 405 `HttpError{code:405, allow}`. **methodOverride** (pont WS-RPC d'une mutation) : sur
le transport `WEBSOCKET` unique, exige `methodsSet.has("WEBSOCKET") && has(methodOverride)` pour lever
l'ambiguïté GET-via-WS / POST-via-WS. `protocol` WS → 1002.

Pass 2 du Router (`router.ts#Router.getSingletonController`) : si aucune route ne matche (ou pass 1 finit sur 405) ET HTTP →
agrège l'`Allow` de **toutes** les routes du path **sur ce vhost** (`isDomainAllowed`, exclut les autres
vhosts) → 405 unique. Pseudo-méthode `WEBSOCKET` exposée dans l'agrégat d'un path duplex.

---

## Internals — seam sécurité

`_enforceSecurity(req: SecurityRequirement)` (`Resolver.ts#Resolver._enforceSecurity`), appelé dans `executeAction` **AVANT
`newController()`** — un 403 court-circuite donc réellement l'instanciation DI et `initialize()`, y
compris sur le trajet HTTP (le kernel n'instancie plus en amont, cf entrée `initialize()` ci-dessus ;
c'était une promesse que le pipeline contredisait). Résout le service
`authorization` **par nom** (`IAuthorizer.decide(token, attribute, subject?) → Promise<boolean>`,
`Resolver.ts#IAuthorizer.decide`) ; `token = RequestContext.get()?.token`. **Fail-closed** : `!authz || token===undefined`
→ 403. Clauses en **AND** (`req.clauses`), attributs d'une clause en **OR** (`clause.anyOf`) ; `subject`
résolu via `_resolveSubject(name)` (`Resolver.ts#Resolver._resolveSubject`, depuis `route.variables`). `meta.security===null`
(99 % des routes) → 0 lookup/await/alloc.

`SecurityRequirement` figé par `computeSecurityRequirement` (`routerDecorators.ts#computeSecurityRequirement`) = fusion
`@IsGranted` (rôles) **+** `@RequireScope` (scopes) classe+méthode en AND. `@Anonymous` méthode →
`null` (override classe). Découverte boot des scopes : `collectDeclaredApiScopes()`
(`nodefony/src/scopeCatalog.ts#collectDeclaredApiScopes`, scanne `Router.routes` → groupes par API).

### 🔴 Le rôle par défaut d'une ZONE — et pourquoi un scope ne le remplace pas

Une zone du firewall peut exiger un rôle **par défaut** (`ISecuredArea.roles`, en OU, hiérarchie
comprise) : sans lui, toute route de la zone qu'on a oublié de garder est servie à n'importe quel
compte authentifié. `Resolver._areaSecurity()` le résout, **mémoïsé par zone** (`WeakMap`, exigence
gelée) → 0 alloc par requête ; `roles === null` quand la zone n'en déclare aucun.

Il s'applique quand la route **n'a pas décidé du rôle**, et quatre cas gardent la main :

| Ce qui décide à la place                 | Marqueur lu par le Resolver                                           |
| ---------------------------------------- | --------------------------------------------------------------------- |
| une garde de rôle (`@IsGranted`)         | `meta.security.hasRoleClause === true`                                |
| le pont du plan d'admin / les clés perso | `Route.areaRoleExempt`                                                |
| la route EST le mécanisme d'auth         | `Route.bypassFirewall`                                                |
| l'OUVERTURE d'une connexion WebSocket    | `context.method === "WEBSOCKET"` **et** `!resolver.messageInvocation` |

🔴 **`hasRoleClause`, pas « une garde existe ».** Un `@RequireScope` seul produit bien une exigence,
mais sur un AUTRE axe : `ScopeVoter` rend `GRANT` **inconditionnel** à une session humaine (il ne
contraint que les clés déléguées). Traiter cette garde comme une décision d'identité était un
**fail-open** — la route d'admin redevenait accessible à tout compte connecté. Rôle et scope se
CUMULENT ici, ils ne se substituent pas.

🔴 **Le WebSocket : le tuyau s'ouvre, les frames restent gardées.** Le hub temps réel vit DANS la
zone d'administration ; appliquer le rôle au handshake fermait la socket de la console à tout
non-admin, qui perdait jusqu'à son propre self-service. Une invocation `api.request` repasse par la
MÊME décision (`Router.resolve` pose `messageInvocation` dès qu'un `cleanPathOverride` est donné) →
l'invariant `api.request {path}` ≤ `GET {path}` tient, et un test le verrouille.

⚠️ **`areaRoleExempt` n'installe AUCUNE garde — il en retire une.** Posé sur une route qui ne décide
de rien, il l'ouvre à tout compte connecté, en silence. Il est réservé aux producteurs internes, et
`tests/unit/areaRoleExemptInventory.test.ts` refuse toute autre route qui le porte. Pour protéger
une route, on déclare une garde ; on ne retire pas celle de la zone.

---

## Internals — seam idempotence

Logique normative **partagée** = `nodefony/src/idempotency.ts` : `evaluateIdempotency(opts) →
IdempotencyVerdict` (`execute`|`guarded{key}`|`replay{response}`|`reject{status,message}`) +
`resolveIdempotencyKey(alsKey, header)` (ALS > header, borne `IDEMPOTENCY_KEY_MAX=255`) +
`resolveIdentity()` (`identifier` de `RequestContext.getAuthenticatedUser()`, l'anonyme n'a pas d'identité, `null`=pas de cache) +
`computeFingerprint(parts)` (SHA-256) + `isMutationMethod(m)` (POST/PUT/PATCH/DELETE). `requiredEffective
= required || isWs` (WS toujours strict).

**Deux call-sites** traduisent le MÊME verdict :

- **userland** `@Idempotent` → `Resolver.callController` branche vers `_callWithIdempotency(meta, …)`
  (`Resolver.ts#Resolver._callWithIdempotency`) si `meta.idempotent !== null`. No-op si méthode sûre. Verdict : `reject`→
  `nodefonyError(status)` ; `replay`→ rejoue la réponse mémorisée (status+headers+body) SANS exécuter ;
  `execute`→ exécution directe ; `guarded`→ exécute puis `store.complete(key,{status,body})` (succès)
  ou `store.abort(key)` (échec). Réponse mémorisée = **valeur RETOURNÉE** par l'action (un `this.render`
  manuel n'est pas rejoué fidèlement).
- **admin** → `AdminApiController.idempotencyGate(adminRoute, request)` (`AdminApiController.ts#AdminApiController.idempotencyGate`) =
  ne fait que TRADUIRE le verdict en `{shortCircuit}` / callbacks `onSuccess`/`onFailure`. `required:false`
  (admin n'exige la clé qu'en WS).

---

## Internals — `callController`/`executeAction`/`initialize`/scope

- **`callController`** (`Resolver.ts#Resolver.callController`) : résout `meta` **1×** (memo) puis le PASSE à `executeAction`
  → 0 double résolution.
- **`executeAction`** (`Resolver.ts#Resolver.executeAction`) : exécute et renvoie `{result, redirectMeta}` **sans rendre**
  (réutilisé par le pont WS-RPC `invoke` / futur GraphQL). Garde-fou : pointeur container `"controller"`
  vérifié `instanceof this.controller` (connexion WS multi-invoke → réécriture du pointeur).
- **`newController`/`_createController`** (`Resolver.ts#Resolver._createController`,`274`) : `Injector.instantiate(ctor, ctx)`
  → pose `module` (shadow 1×) → `await controller.initialize()` si présent
  (`ControllerWithInitialize`, hook **per-request**, hot path, JAMAIS borné — distinct du `init()` de
  boot des services).
- **`initialize()` = le constructeur ASYNCHRONE du controller.** C'est sa raison d'être : un
  `constructor` ne peut pas être `async` et la DI résout en synchrone, donc tout `await` de mise en
  place de l'instance n'a pas d'autre endroit. Hook **optionnel**, signature `(): Promise<this>`.
  **Quand il tourne** — asymétrie de transport à connaître :

  | Transport | Moment                                                                                   | Identité disponible ? |
  | --------- | ---------------------------------------------------------------------------------------- | --------------------- |
  | HTTP      | dans `executeAction`, **après** CSRF, session, firewall et `@IsGranted`                  | **oui**               |
  | WS        | au handshake, dans `handleFrontController`, **avant** `connect()` donc avant le firewall | non                   |

  En HTTP, rien du controller ne s'exécute pour une requête qui finira en 401/403 (ni DI, ni hook) —
  `http-kernel.ts` n'appelle que `prepareFrontController()` (route + zone), et l'instance naît à
  l'étape autorisée. En WS l'ordre est **structurel** : le controller porte le protocole négocié et
  c'est la dernière fenêtre pour toucher la réponse de handshake ; la mise en place per-connexion
  qui a besoin de l'identité se fait donc au handshake (`execute(null)` / `RealtimeController.onHandshake`),
  post-firewall.
  **Y mettre** : un `await` de préparation (charger des préférences, ouvrir une ressource), le format
  de rendu (`setContextJson`), un cookie/en-tête. **Ne pas y mettre** : une décision d'autorisation
  (→ `@IsGranted`, évalué avant), un travail utilisé par une seule action sur cinq (payé par toutes),
  ni l'ouverture de session à la main (→ `@UseSession` sur la classe : l'intention est posée au match
  et honorée par le point d'activation unique `startSession`). Verrou : `pipeline-order.test.ts`
  (`@nodefony/http`) — 401 et 403 doivent laisser le mouchard à zéro.

- **Scope singleton** (V4.3) : `ctor.scope==="singleton"` → bindé au container **KERNEL** (jamais celui
  de la requête, `clean()`é au teardown) ; instance cachée comme **promesse** sur
  `Router.getSingletonController` (anti-race) ; `initialize()` 1×/création ; `setRoute`/`module` skippés ;
  l'état per-request arrive UNIQUEMENT par args décorés + ALS. **Data race** si champ mutable par requête
  sur `this` → opt-in stateless seulement.

---

## Internals — `RouteActionMeta` (memo)

`RouteActionMeta` (`routerDecorators.ts#RouteActionMeta`) gèle par route : `paramsMeta`, `redirectMeta`, `httpCode`,
`schema` (`null` = 1 comparaison), `bodyStream`, `headerEntries` (`Object.entries` 1×), `sessionIntent`, `security`, `cspDirectives`, `csrfProtect`,
`csrfExempt`, `idempotent`. **Mémoïsé** au 1er hit sur `route.actionMeta` via `resolveActionMeta(route)`
→ **0 `Reflect.getMetadata` par requête** (avant ~6/req). `computeActionMeta(ctor, method)`
= calcul pur (chemin froid forward sans route). Objet **PARTAGÉ entre requêtes — ne JAMAIS
muter** (`Object.freeze` sur `security`/`cspDirectives`/`idempotent`). Posé après `generateId()` → hash
de route stable.

Fonctions pures exportées (testables sans serveur) : `buildParamArgs(metas, IParamArgContext)` /
`resolveParamArg(meta, ctx)` · `routeExpectsBodyStream(route)` (, memo
`route.bodyStream`, lu **en amont** par `handleHttp` pour sauter le parse) · `resolveSessionIntent`
· `extractActionScopes` · `validateRouteInput(schema, raw)` (0 alloc nominale, async seulement si un
validateur rend une `Promise`) · `readRouteInput` (mêmes sources que `@Body`/`@Query`, pont WS compris).

---

## Internals — contrat de retour controller

`returnController(result)` (`Resolver.ts#Resolver.returnController`) normalise la valeur retournée par l'action vers le
transport (`switch(typeOf)`) :

<!-- prettier-ignore -->
| Valeur retournée | Comportement |
| --- | --- |
| `Promise`/`BlueBird`/thenable | unwrap récursif puis re-dispatch (**bluebird requis**, ne pas retirer) |
| `string`/`String` | `context.send(result)` |
| `Http2Response`/`HttpResponse`/`WebsocketResponse` | retournée telle quelle (déjà rendue) |
| `Buffer` (`typeOf==="buffer"`) | `send(buffer)` si pas déjà envoyé (sinon hang→408) |
| `number`/`boolean` | scalaire JSON (`setContextJson` + `render`) — `return 42` répond `"42"` |
| `object`/`array` plain | auto-JSON (`render`) — **vaut aussi en WS** (`return {type:"pong"}` envoie) |
| instance de classe (entité ORM…) | NON sérialisée → `waitAsync=true` (warning dev, pas de hang muet) |
| `void`/`null` + `isRedirect` | `context.send()` |
| `void`/`null` | `waitAsync=true` (l'action a géré elle-même) |

`@Redirect` : action `void`/`null` → `_handleRedirect` (`Resolver.ts#Resolver._handleRedirect`) appelle `context.redirect(url,
code)` puis `returnController(undefined)` (un objet `{url, statusCode?}` retourné par l'action override).

---

## Gotchas spécifiques framework

- **`Router.routes` est statique module-level** : une seule table pour TOUT le process ;
  `removeRoutes()` affecte tout le monde (bancs de test : restaurer/swap la table).
- **Noms d'action RÉSERVÉS** : `session`, `request`, `response`, `context`, `method`, `get`, `set` —
  ce sont des **props/getters** de `Controller` qui shadow la méthode → `controller["session"]` renvoie
  la Session, pas l'action → `executeAction` jette « Route Action not found ».
- **`Twig`/`Ejs` n'existent plus** → moteur unique `Eta`. Pas de `renderTwig`/`renderEjs` (le MEMORY
  module les liste encore : périmé). Vue : `renderView` (lit fichier `.eta`).
- **Ordre des décorateurs** : `@route`/`@Get`… (méthode) évalués AVANT `@controller` (classe), car les
  décorateurs sont bottom-up et `@controller` LIT la metadata accumulée. `@controller` **supprime** la
  metadata après lecture (`routerDecorators.ts#controller`).
- **Décorateurs de CLASSE sous `@controller`** : `@Domain`/`@BypassFirewall`/`@UseSession`/`@IsGranted`
  de classe doivent être placés SOUS `@controller` (appliqués bas→haut ; `@controller` doit les voir
  posés au moment où il construit les routes).
- **`@Param` index = `i`, pas `i+1`** : `route.match` renvoie `res.slice(1)` (captures SANS le
  full-match) → `variables[0]` = 1ʳᵉ capture. `route.variables` = NOMS ; `resolver.variables` = VALEURS,
  zippées par position.
- **Routes admin = ≥3 segments** `/nodefony/<ns>/api/*` (mono-segment → collision SPA Studio).
  `getApi` (jamais `get`) côté broker (`AdminBroker extends Service`). `register()` après `mountAll`
  → throw (routes figées).
- **Enveloppe admin double-wrap** : un handler qui renvoie `{body:…}` SANS `status`/`headers` est traité
  comme donnée brute → `{body:{body:…}}`. Succès défaut 200 = renvoyer la donnée BRUTE.
- **`@Scope` homonyme** : le core `nodefony` exporte aussi `Scope` (scope DI du Container) — le
  décorateur controller s'importe depuis `@nodefony/framework`.
- **`extractControllerFilePath`** (`routerDecorators.ts#extractControllerFilePath`) : regex stack-trace `controllers?/.*\.js`
  → ne capture le `filePath` d'une route qu'avec des fichiers **compilés `.js`** (no-op en ts-node).
- **Singleton par défaut, stateless strict** : JAMAIS `this.x=…` par requête (data race) — les setters
  d'état lèvent partout, tout champ lève en dev (`singletonGuard.ts`). Déclarer `@Scope("request")`
  si état par requête, service `request` injecté, ou `initialize()` qui prépare chaque requête.
  Callback hors bulle ALS (émetteur préexistant, minuteur) : lire `this.context` AVANT, en local.
