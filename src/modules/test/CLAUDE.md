# CLAUDE.md — module test

## Docs liées

- [`MEMORY.md`](./MEMORY.md) — internals IA (routes, statics, session)
- [`../../packages/@nodefony/framework/CLAUDE.md`](../../packages/@nodefony/framework/CLAUDE.md) — décorateurs `@controller/@route/@Get/@Post/@Param/@Body/@Query`
- [`../../packages/@nodefony/http/CLAUDE.md`](../../packages/@nodefony/http/CLAUDE.md) — Context, HttpError, sanitisation headers
- [`../../../CLAUDE.md`](../../../CLAUDE.md) — règles globales + section "Lancer le serveur"

## Rôle du module

Module exemple de Nodefony — sert de **terrain de jeu pour les tests d'intégration** du framework.
Il expose des routes HTTP/WS couvrant tous les cas : sessions, contextes, crashes, uploads, streams.

> **Identité / `users`** : ce module ne pose **PLUS** le service `"users"`
> (source d'identité du firewall, comptes `admin`/`user` de la zone `test-secure`). C'est désormais
> l'**APP racine** qui le provisionne au boot, en dev ET en prod (`nodefony/security/provisionUsers.ts`,
> dépôt `NF_USER_STORE` = drizzle par défaut | memory pour la charge). Ce module ne fournit que les
> **routes protégées** (`SecureController`). Raison : avant, seul ce module dev-only posait `"users"`
> → l'auth était morte en production.

---

## Structure

```
src/modules/test/
├── index.ts
├── package.json
└── nodefony/
    ├── config/config.ts        ← surcharge "module-http" statics + sqlite connector
    ├── controller/
    │   ├── DefaultController.ts  ← /nodefony/test/* — context, header-echo, crashes
    │   ├── RestController.ts     ← /nodefony/test/rest/* — session CRUD + REST
    │   ├── HtmlController.ts     ← /nodefony/test/html/* — stream, download, upload, media
    │   ├── RouteController.ts    ← /nodefony/test/route/* — routing params, constraints
    │   ├── WebSocketController.ts ← WS echo, binary, broadcast, protocol
    │   ├── OpenapiController.ts  ← /nodefony/test/openapi/*
    │   └── GraphqlController.ts  ← /nodefony/test/graphql/*
    └── entity/BoatEntity.ts
```

---

## Routes disponibles pour les tests d'intégration

### DefaultController (`/nodefony/test`)

<!-- prettier-ignore -->
| Route | Méthode | Description |
| --- | --- | --- |
| `/index` | GET | 200 JSON `{}` — sanity check |
| `/index2` | GET | 502 — `nodefonyError("myError", 502)` |
| `/index3` | GET | 503 — `HttpError({foo:"bar"}, 503)` |
| `/context` | GET | JSON : type, scheme, method, host, remoteAddress, sessionId |
| `/header-echo?x-val=X` | GET | Reflète `X` dans header `x-echoed` — test sanitisation |
| `/crash/sync` | GET | `throw new Error(...)` → 500 |
| `/crash/async` | GET | `await Promise.reject(...)` → 500 |
| `/crash/native` | GET | `throw new TypeError(...)` → 500 |
| `/crash/after-redirect` · `/async` · `/http` | GET | `redirect()` puis erreur → 500 / 500 / 403 complets, SANS `Location` (#581) |
| `/memory` | GET | tas du serveur APRÈS GC forcé (`gcForced`), ressources actives, remplissage du ring syslog (`syslogRing`) |
| `/memory/syslog-ring/off` · `/on` | GET | coupe / rétablit le ring de relecture du syslog — le gate mémoire le coupe pendant sa mesure |
| `/forward` | GET | Forward vers `app:AppController:method1` |

### Vitrines de front — `LiveSalonController` + `LiveSyslogController`

| Route                       | Méthode   | Description                                                                                                                                                                                                                                                                                                                                |
| --------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/api/live/realtime`        | WEBSOCKET | socket des quatre vitrines : canal libre `live:salon`, salles à présence `live:room:*` (fabrique `createRealtimeChannel`), pont `api.request`                                                                                                                                                                                              |
| `/nodefony/test/api/syslog` | GET (SSE) | journal du serveur en direct, événements `log` (INFO et plus graves), reprise `Last-Event-ID`                                                                                                                                                                                                                                              |
| `/api/live/codec`           | WEBSOCKET | banc du codec binaire (`LiveCodecController`) : actions OUVERTES `codec:echo`, `codec:fail` (`RpcError` à octets), `codec:publish` → canal `codec:tick` (octets), `codec:burst {count, bytes}` → N notifications `codec:item` vers CETTE connexion, contre-pression respectée (borné 100 000 × 64 Kio ; banc `grpc-stream-throughput.mjs`) |

- `/api/live/codec` sert `realtime/…/integration/realtimeCodecServer.e2e.test.ts` (lot `test:cluster`,
  exemplaire `production` jetable, `NF_REALTIME_CODEC=cbor`). Ses actions portent
  `{ authenticated: false }` : une action est FERMÉE par défaut, et un anonyme reçoit `-32001`.

- Zone **`test-live`** (`^/api/live/`, `session` puis `anonymous`) : sans elle la poignée de main
  ne lisait jamais la session — identité toujours anonyme, remontée d'incidents impossible.
- Le flux syslog tombe dans la zone `nodefony-admin` du framework (`/nodefony/<ns>/api/`) :
  anonyme 401, `user` 403, `admin` 200. Banc : `framework/tests/integration/live-syslog.test.ts`.

### Data plane `test` — onglet Décors de la console (`nodefony/admin/`)

| Route                                   | Méthode | Description                                                                                                   |
| --------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------- |
| `/nodefony/test/api/testbed-capability` | GET     | `{ supported }` — constat rapide : le script de constat, le compose et `tsx` sont-ils sous la racine ?        |
| `/nodefony/test/api/testbed`            | GET     | rapport complet des décors (conteneurs, variables masquées, versant serveur, suites débloquées, angles morts) |

- Rôle administrateur (défaut du broker). Le rapport tourne dans un **process séparé**
  (`scripts/test/testbed-report.ts` par `tsx`), à un seul vol, borné 30 s / 4 Mo : le serveur
  n'embarque ni les configs vitest ni l'outillage du dépôt (`testbedReport.ts#createTestbedReader`).
- **La capacité se constate** (`testbedReport.ts#probeTestbedCapability`) : hors du dépôt,
  `supported: false` et la console n'affiche pas l'onglet ; en production le module est absent (404).
- Décision = `scripts/test/lib/testbed.ts#buildTestbedReport` (pur) ; source des décors =
  `scripts/test/vitest/gates.ts#TESTBED_CATALOG` ; chaque `vitest*.config.ts` qui appelle
  `gateReporter` **exporte** `expectations` — sinon l'angle mort `suite-unreadable` le signale.
- Banc : `nodefony/tests/testbed.test.ts` (règles, angles morts, garde de capacité, contrat des configs).

### AlsController (`/nodefony/test/als-test`)

Sondes ALS (AsyncLocalStorage) pour BUG-001 (WS messages) + BUG-002 (`onAfterResponse`). État partagé `alsTestState` exporté, relu via `/state`.

| Route                       | Méthode   | Description                                                                                           |
| --------------------------- | --------- | ----------------------------------------------------------------------------------------------------- |
| `/after`                    | GET       | register hook `onAfterResponse` → capture `requestId` ALS dans `byContext`                            |
| `/after/user`               | GET       | `RequestContext.set("user")` puis hook lit le user                                                    |
| `/after/late`               | GET       | hook1 (ALS restauré) register hook2 late → exerce la branche `_afterResponseFired`                    |
| `/state` / `/reset`         | GET       | lecture / reset de `alsTestState`                                                                     |
| `/ws`                       | WEBSOCKET | echo `requestId`/`user`/`traceparent` ALS à chaque message + handshake                                |
| `/ws/user`                  | WEBSOCKET | message "login" → `set("user")`, persiste au message suivant                                          |
| `/ws/after`                 | WEBSOCKET | hook `onAfterResponse` au handshake → lit ALS à la fermeture                                          |
| `/scopes`                   | GET       | scopes `request` ouverts (registre du conteneur) — compte GLOBAL du gate mémoire                      |
| `/scopes/watch?mark=X`      | GET       | arme le témoin pour la marque X (`scopeWitness.ts`) : ne compte que les requêtes `x-scope-witness: X` |
| `/scopes/witness?mark=X`    | GET       | `{ seen, open }` : scopes inscrits sous X, et encore ouverts (`closed` faux)                          |
| `/scopes/unwatch?mark=X`    | GET       | oublie X ; la dernière marque oubliée retire les écouteurs                                            |
| `/contexts/arm` · `/disarm` | GET       | arme / désarme le traceur de contextes HTTP (`FinalizationRegistry` sur `onCreateContext`)            |
| `/contexts/mark`            | GET       | ouvre une époque : seuls les contextes nés après sont comptés                                         |
| `/contexts`                 | GET       | `{ created, finalized, alive }` de l'époque, après GC forcé — compte exact du gate                    |

> ⚠️ **`/scopes` compte TOUTES les requêtes en vol**, celles des suites d'autres paquets comprises
> (turbo les joue en parallèle contre ce serveur) : un banc qui prouve que SES requêtes rendent leur
> scope prend le témoin par marque — `watchScopes` de `http/nodefony/tests/helpers/scopeDrain.ts`,
> prémisse `seen` affirmée. Vécu : 8 flux gRPC de framework lus comme 8 HEAD qui fuyaient.

> ⚠️ Au handshake WS, l'action reçoit `undefined` (pas `null`) → détecter via `message == null`, jamais `.toString()` un message absent.

### RequestScopeController (`/nodefony/test/request-scope`) — portée `request` de l'injecteur

Sondes `RequestProbe` / `RequestProbeConsumer` (portée `request`) et `RequestProbeReader`
(transient, qui RÉSOUT à nouveau le service) — toutes **déclarées** par `@services([...])`, aucune
instanciée au démarrage — `nodefony/controller/requestProbe.ts`, état module-level
`requestProbeState` et traceur `probeTracker` (`FinalizationRegistry` par époque, services ET
scopes). Chaque requête sur ce contrôleur crée un `RequestProbe` : son constructeur l'injecte.

| Route             | Méthode   | Description                                                                         |
| ----------------- | --------- | ----------------------------------------------------------------------------------- |
| `/probe`          | GET       | `serial`, `bornIn`, `sameInConsumer`, `sameOnResolve`, `ownedByScope`               |
| `/state`          | GET       | `clean()` reçus et leur ORDRE, par numéro d'exemplaire                              |
| `/instances/mark` | GET       | ouvre une époque : seuls les exemplaires nés après sont comptés                     |
| `/instances`      | GET       | `{ alive, scopesAlive }` de l'époque, après GC forcé — compte exact du gate mémoire |
| `/ws`             | WEBSOCKET | chaque message résout le service à nouveau → même `serial` pour toute la connexion  |

Bancs : `http/tests/integration/request-service.test.ts` et deux scénarios du gate mémoire
(`http/tests/http/memory.test.ts`). Un contrôleur `@Scope("singleton")` captif n'a pas sa place ici :
il empêcherait le serveur de DÉMARRER (refus au boot) — sa preuve vit dans
`framework/tests/unit/requestScopeBoot.test.ts`.

### TraceChannelController (`/nodefony/test/trace-channel`) — abonné RÉEL du canal `nodefony.http.request`

Un abonné `diagnostics_channel` doit vivre dans le process du serveur : cette sonde s'abonne à la
demande, garde au plus 128 requêtes (copies par événement + témoin « même objet qu'à `start` »).
**Désarmée par défaut** — armée, chaque requête alloue un message : le banc DOIT rendre la sonde (`afterAll` → `/unlock`).

**EXCLUSIVE** : les suites de `http` et de `framework` tournent en parallèle contre le même
serveur ; partagée, le désarmement de l'une coupait l'abonnement de l'autre (rouge intermittent
macOS). Un banc RÉSERVE d'abord (`/lock`, réessai sur 409 jusqu'à libération, borné), PUIS s'abonne
— la requête qui attend son tour peut être tracée par l'abonné d'un autre banc, elle ne doit pas
être celle qui abonne. Un seul abonné à la fois est voulu : « une requête commencée avant
l'abonnement n'émet rien » n'a de sens qu'ainsi.

| Route                   | Méthode | Description                                                                                                                         |
| ----------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `/lock?owner=X`         | GET     | réserve la sonde (réentrant) ; tenue par un autre → 409 `{ owner }`                                                                 |
| `/arm?owner=X&prefix=P` | GET     | s'abonne (idempotent) et vide l'état — détenteur seul, 409 sinon ; n'enregistre QUE les `requestId` préfixés `P` (requis, 400 sans) |
| `/disarm?owner=X`       | GET     | se désabonne et vide l'état, GARDE le verrou — détenteur seul                                                                       |
| `/unlock?owner=X`       | GET     | se désabonne, vide l'état et rend le verrou — détenteur seul                                                                        |
| `/events`               | GET     | événements vus, par `requestId` (sans réarmer)                                                                                      |
| `/ok`                   | GET     | route servie sans erreur — gabarit et module connus                                                                                 |

**Le préfixe est le cloisonnement** : la sonde garde 128 requêtes ; sans lui, le trafic des suites
parallèles (plus de 1 000 requêtes/s) évinçait celles du banc avant leur lecture. Il survit à
`/disarm` (sinon « désabonné, plus rien n'est publié » passerait à tort) et tombe à `/unlock`.

Bancs : `http/tests/integration/request-trace-channel.test.ts`,
`framework/tests/integration/grpc-observability.test.ts`.

### LifecycleController (`/nodefony/test/lifecycle`) — `initialize()` qui lève

Son `initialize()` **lève toujours** : toute route posée dessus exerce la frontière d'erreur du hook.
Isolé dans son propre controller pour que le throw n'empoisonne aucun controller partagé.

| Route            | Méthode   | Contrat observable                                                                       |
| ---------------- | --------- | ---------------------------------------------------------------------------------------- |
| `/init-crash`    | GET       | 500 JSON cohérent (code, message, `nodefony.requestId`), serveur sain                    |
| `/init-crash-ws` | WEBSOCKET | fermeture **1011** (RFC 6455 §7.4.1) — jamais une socket muette ni un handshake qui pend |

Les deux transports diffèrent parce que l'**ordre** diffère : en WS le controller est instancié au
handshake (avant `connect()`), donc l'échec ne peut pas se rendre en réponse HTTP. Banc :
`http/tests/http/lifecycle-init-crash.test.ts`.

### ReadinessController (`/nodefony/test/readiness`) — télécommande du registre de disponibilité

Décor du banc S5-R : le registre vit sur le Kernel, le banc parle à un serveur RÉEL dans un autre
process. Sans ces routes il ne pourrait qu'observer `/readyz` répondre 200 — c'est-à-dire ne rien
prouver.

| Route                 | Méthode | Description                                                            |
| --------------------- | ------- | ---------------------------------------------------------------------- |
| `/set/{name}/{state}` | GET     | `kernel.setReadiness(name, state === "ready")` — `blocked` sinon       |
| `/clear/{name}`       | GET     | `kernel.clearReadiness(name)`                                          |
| `/report`             | GET     | `{ blocked, contributors }` — l'état que la sonde, elle, ne lit jamais |

Attendu : un contributeur `blocked` fait passer `/readyz` de 200 à **503** pendant que `/livez`
reste **200**, et le retour à 200 se fait sans redémarrage. Bancs :
`http/tests/http/health.test.ts` et `framework/tests/integration/admin-dataplane.test.ts` (accord
de `livez.ready` avec `/readyz`). ⚠️ Un contributeur oublié laisse tout le reste de la suite devant
un pod hors service — le banc nettoie dans un `afterEach`.

### PipelineOrderController (`/nodefony/test/pipeline-order`) — mouchard d'ORDRE

Prouve **quand** le hook `initialize()` d'un controller s'exécute. Le mouchard est écrit par
`SecureController.initialize()` — qui vit en **zone protégée** — et l'état vit hors des instances
(`nodefony/secure/initializeProbe.ts`), sans quoi il ne survivrait pas à sa requête. Ces deux routes
sont **publiques** parce qu'un banc anonyme doit pouvoir relire ce qu'une zone fermée a écrit.

| Route                    | Méthode | Description                                                                                  |
| ------------------------ | ------- | -------------------------------------------------------------------------------------------- |
| `/probe?witness=X`       | GET     | `{ runs, identity, session }` vus sous le témoin X (en-tête `x-witness` des requêtes du cas) |
| `/probe/reset?witness=X` | GET     | Remise à zéro du témoin X                                                                    |

Attendu : après un **401** (firewall) ou un **403** (`@IsGranted`), `runs` reste à **0** — rien du
controller ne s'exécute pour une requête refusée. Sur une requête servie, `identity` porte
l'utilisateur (le hook tourne après le firewall). Compté PAR TÉMOIN : les suites `http`
et `framework` jouent en parallèle et passent aussi par `SecureController` — un compteur global les
additionnait. Banc : `http/tests/http/pipeline-order.test.ts`.

### BackpressureRealtimeController (`/nodefony/test/bench`) — décor de banc, OPT-IN

Monté **uniquement** si `NF_BENCH_WS_BACKPRESSURE=1` (voir `index.ts`). Un endpoint
capable d'inonder une connexion sur demande est une amplification offerte à qui la
demande : il n'existe que le temps d'une mesure.

| Route           | Méthode   | Description                                                               |
| --------------- | --------- | ------------------------------------------------------------------------- |
| `/backpressure` | WEBSOCKET | endpoint realtime (JSON-RPC) — canal `bench:flood` + action `bench:flood` |

L'action `bench:flood {frames, bytes}` pousse N charges sur le canal et rend ce que
la sonde de CETTE connexion voit ensuite (`bufferedAmount`, `dropped`, `readyState`).
Elle sert le banc `ws-backpressure-e2e.mjs` (skill `nodefony-load-test`), qui vérifie
que les seuils `config.backpressure` mordent sur une socket réelle — ce qu'aucun test
unitaire ne peut faire, puisqu'ils simulent `bufferedAmount`.

> ⚠️ **Le banc n'est pas encore vert** : le verrou de frame refuse `subscribe` et
> l'action pour une connexion anonyme, cause non isolée. Détail et conduite à tenir
> dans le SKILL.md du banc — ne pas désarmer la garde pour faire passer la mesure.

### BenchOrmController (`/nodefony/test/bench-orm`) — décor de banc, OPT-IN

Monté **uniquement** si `NF_BENCH_ORM=1` (voir `index.ts`) : profil du cycle ORM sur le corpus
`erp` (`llx_user`/`llx_societe`/`llx_facture` et les deux tables qu'elles référencent, enregistrées
sur le connecteur DÉDIÉ `bench-orm`, seed idempotent 50/200/10 000 au boot — `entity/benchOrm.ts`). Tout
traverse la couche repository framework (orm-core → Drizzle), jamais le driver nu. Routes en GET
(wrk sans script Lua).

**Corpus** : `entity/benchCorpus/`, GITIGNORÉ (licence tierce), écrit par
`.claude/skills/nodefony-devkit-bench/scripts/bench-orm-corpus.mjs` depuis les descriptions neutres
du corpus, puis compilé par le build du module et chargé par URL. Les camps témoins du banc
(`nodefony-load-test/bench-frameworks/bench-corpus.mjs`) lisent la MÊME table dans le `dist`.
⚠️ `total_ht`/`total_ttc` sont des `decimal(24,8)` : écrits en CHAÎNE (`benchAmount`).

**Connecteur `bench-orm`** : déclaré par `nodefony/config/config.ts` (`module-drizzle`, seulement
sous `NF_BENCH_ORM=1`), en `ddl: "auto"` : le banc crée donc lui-même ses tables, quel que soit le
régime de l'application (`migrate` dès qu'elle versionne ses migrations, `none` en production) — le
connecteur `default` ne les créait jamais. Cible (`benchOrm.ts#benchOrmConnector`, par
`resolveInfra`) : la base SERVEUR de l'application si `NF_DATABASE_URL` en déclare une (les camps
PostgreSQL s'y connectent par la même URL), sinon SQLite à part `var/databases/nodefony-bench-orm.db`,
que les camps SQLite copient (`perf-campaign.sh#SEED`). En prod,
`NF_ADMIN_PASSWORD` est requis pour la route secure (aucun compte seedé sinon), et le login doit
se faire sur le MÊME canal (http/https) que le banc.

| Route                                  | Description                                                            |
| -------------------------------------- | ---------------------------------------------------------------------- |
| `/read`                                | 20 factures `WHERE fk_user_author = 7`, rows entières                  |
| `/read-lean`                           | même SELECT, réponse `{n}` — isole le coût JSON par soustraction       |
| `/write`                               | INSERT facture FK user+societe (`ref: BENCH-<seq>`)                    |
| `/read-write`                          | 20 lignes lues puis `UPDATE … RETURNING` de la ligne lue               |
| `/read-write-body` (POST)              | idem, valeurs lues dans le corps JSON, sans validation                 |
| `/read-write-valid` (POST)             | idem, corps VALIDÉ ; invalide → 422 `{statusCode,error,message[]}`     |
| `/reset`                               | DELETE des `BENCH-%` — AVANT chaque run d'écriture                     |
| `/status`                              | comptes (preuve « cible valide » avant mesure)                         |
| `/nodefony/test/secure/bench-orm/read` | même lecture DERRIÈRE le firewall (zone `test-secure`) = cycle complet |

### Services gRPC (`@GrpcService`, ADR-0026) — l'application de référence

Rangement D2, l'exemple qu'une application recopie : `buf.yaml` + `buf.gen.yaml` à la racine du
module, contrats `proto/nodefony/test/v1/*.proto` (lint STANDARD, breaking FILE), TypeScript
GÉNÉRÉ et commité dans `nodefony/gen/` (`npx buf generate` depuis la racine du module ; le gate
`scripts/gates/check-generated-protobuf.mjs` refuse la dérive). Connect et protobuf sont des pairs
OBLIGATOIRES du module (un module ne fournit jamais sa copie) ; importés au démarrage par les
contrôleurs.

| Contrôleur                 | Service                               | Portée    |
| -------------------------- | ------------------------------------- | --------- |
| `GrpcEchoController`       | `nodefony.test.v1.EchoService`        | singleton |
| `GrpcScopedEchoController` | `nodefony.test.v1.ScopedEchoService`  | `request` |
| `GrpcGuardedController`    | `nodefony.test.v1.GuardedEchoService` | singleton |

`GuardedEchoService` (refus au format du protocole, ADR-0026 D5) : `Member` sous la zone
`test-grpc-member` (JWT seul → sans jeton, 16), `Admin` sous `test-grpc` (JWT puis anonyme) avec
`@IsGranted("ROLE_ADMIN")` (anonyme → 16, `user` → 7, `admin` servi). Chemins DISJOINTS : aucun
ordre de zone n'entre en jeu. `calls` = témoin qu'un refus n'atteint pas la méthode. Banc :
`framework/nodefony/tests/integration/grpc-refusal.test.ts` (formes Trailers-Only, 405/421,
attrape-tout `/nodefony/test/route*`, corps non lu h1/h2).

`Follow` (flux serveur SOURD : ignore son signal) et `Relay` (bidirectionnel), même zone
`test-grpc-member` (ADR-0026 D6) : chaque message relève `identifier` (`this.user`), `requestId`
(ALS) et `probe` (exemplaire de `RequestProbe` résolu À CE message). Révocation d'un jeton en
cours de flux : `GET /nodefony/test/sse/revoke?jti=…` (liste de refus du `tokenStore`, puis
`revalidateStreams()` — la passe que le tick ferait). Banc :
`framework/nodefony/tests/integration/grpc-context.test.ts` (critères 5, 29, 31 ; flux de 2 min).

| Méthode    | Ce qu'elle prouve                                                                                                                                                                                                                   |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Say`      | unaire à travers le pipeline (`requestId`) ; `calls` = appels sous le même en-tête `x-witness` — témoin PROPRE à chaque test qu'un refus n'appelle rien (un compteur global se faisait fausser par les fichiers joués en parallèle) |
| `Ping`     | `NO_SIDE_EFFECTS` → servie aussi en GET (Connect), `httpMethod` le dit                                                                                                                                                              |
| `Converse` | flux bidirectionnel ENTRELACÉ (corps lu au fil de l'eau, route `bodyStream`)                                                                                                                                                        |
| `Fail`     | `FAILED_PRECONDITION` au format de chaque protocole, jamais un 500                                                                                                                                                                  |
| `Mirror`   | types complexes (`complex.proto` : récursion, `oneof`, `map`, 64 bits, `Any`…), 512 Kio                                                                                                                                             |
| `Stall`    | échéance d'un unaire (D4) ; `block` = ne répond jamais, sourd ; `delay_ms` = répond après ce délai — unaire en vol pendant l'arrêt (D8)                                                                                             |
| `Watch`    | flux serveur long ; `follow` + `interval_ms` = producteur SOURD (un message par intervalle, signal ignoré) ; muet sinon jusqu'à l'annulation — arrêt du serveur (D8, `graceful-shutdown-e2e.mjs`)                                   |
| `Who`      | numéro d'instance : une neuve par appel sous `@Scope("request")`                                                                                                                                                                    |

Banc : `framework/nodefony/tests/integration/grpc.test.ts` (matrice 5151/5152/5153 × gRPC,
gRPC-Web, Connect × binaire/JSON).

Banc d'INTEROPÉRABILITÉ : `framework/nodefony/tests/integration/grpc-interop.test.ts` — clients TIERS
`@grpc/grpc-js` + `@grpc/proto-loader` (dépendances de développement figées de ce module) et
`grpcurl` (grpc-go ; capacité CONSTATÉE, `scripts/test/vitest/gates.ts#GRPCURL_EXPECTATION`, installé
en CI Linux, `NF_GATES_ALLOW=grpcurl` ailleurs). Contrat lu par un descriptor set bâti depuis
`nodefony/gen/` (couvre la conformité, sans `.proto` source) : côté grpc-js, champs aux noms du
`.proto` (`request_id`), pas en camelCase. Le service de conformité renvoie en-têtes et échéance
reçus : c'est lui qui prouve le sens client → serveur.

**Suite de conformité officielle de Connect** — `GrpcConformanceController`
(`connectrpc.conformance.v1.ConformanceService`, adapté du serveur de référence de connect-es,
attribution Apache-2.0 en tête du fichier) et `conformance/` :

```bash
npm run test:grpc-conformance                    # serveur de dev démarré, module bâti
node src/modules/test/conformance/run.mjs --run 'Deadline Propagation/**'   # un groupe
```

- ~4 900 cas (protocoles × HTTP/1.1, HTTP/2 × codecs × compressions × flux × erreurs × délais),
  quelques secondes. Le binaire `connectconformance` (version ÉPINGLÉE = celle du contrat généré
  par `buf.gen.yaml`) est téléchargé dans `node_modules/.cache/`, somme SHA-256 FIGÉE dans `run.mjs` (jamais lue dans la release : qui altère l'archive altère aussi ses sommes).
- `server.mjs` = lanceur exigé par la suite : il DÉSIGNE le serveur de dev (5151/5152/5153 +
  `fullchain.pem`), il n'en démarre pas. La limite de réception annoncée à chaque lancement est
  ignorée (capacité déclarée absente : bornes au lot 4) ; `NF_GRPC_CONFORMANCE_DEBUG=1` trace les
  lancements.
- `config.yaml` = capacités (YAML : format imposé par la suite) ; `known-failing.txt` = chaque
  échec connu avec son lot. Un cas qui se met à passer fait ÉCHOUER la passe : le retirer.
- Jouée par `npm run test:all` (après l'intégration) et par la CI (job d'intégration, mode `development` seulement : le module `test` n'existe pas en production).
- `--max-servers 1` : un serveur partagé subirait sinon 4× la charge d'un serveur de référence
  (un cas d'échéance instable constaté).

```bash
grpcurl -plaintext -import-path proto -proto nodefony/test/v1/echo.proto \
  -d '{"sentence":"bonjour"}' localhost:5153 nodefony.test.v1.EchoService/Say
```

**Suite de conformité HTTP/2** — `conformance/http2.mjs` (h2spec, 146 cas boîte noire) :

```bash
npm run test:http2-conformance                                   # serveur de dev démarré
node src/modules/test/conformance/http2.mjs --target tls http2/6.1   # une porte, une SECTION
```

- Joue 5153 (h2c) puis 5152 (TLS). Sortie 0 = conforme · 1 = écart · 78 = décor absent ou
  binaire non exécutable ICI (dit, jamais vert). Rapports et journaux : `tmp/runs/http2-conformance-*`.
- Binaire OFFICIEL amd64 (release GitHub v2.6.0), sommes FIGÉES dans `http2.mjs` (la release n'en
  publie aucune : calculées après contrôle de provenance). Téléchargement, somme, extraction et
  constat d'exécution : `scripts/lib/pinned-binary.mjs`, partagé avec `run.mjs`.
- Filtre par CAS refusé : le rapport JUnit ne numérote pas les cas, le numéro est la position dans
  la section — filtrer par section (`http2/6.1`).
- h2spec est écrit pour RFC 7540 : un échec se juge sur RFC 9113 avant de se déclarer.
  `http2-known-failing.txt` porte les 9 échecs de Node (nghttp2, identiques sur un serveur nu ;
  7 conformes à RFC 9113, 2 vrais écarts amont `5.1.1/2` `6.3/1`, hors d'atteinte du JS) et les
  INDÉTERMINÉS `~` : deux issues conformes, h2spec n'en voit qu'une selon une course — réponse
  partie avant la trame fautive (§5.1), PING de grâce de `closeStreamAfterGrace` (§6.7, §8.1).
  Échec toléré, succès non signalé ; verdict pur dans `scripts/lib/conformance-verdict.mjs`.
- Jouée par `npm run test:all` et par la CI sur LINUX seulement (pile identique ailleurs ; macOS
  arm64 = binaire par Rosetta non garanti) — une notice le dit sur les autres runners.

### RestController (`/nodefony/test/rest`)

| Route                          | Méthode | Description                               |
| ------------------------------ | ------- | ----------------------------------------- |
| `/session`                     | GET     | Session info : id, name, status, strategy |
| `/session`                     | DELETE  | Détruit la session                        |
| `/session/set/{key}/{value}`   | GET     | `session.set(key, value)`                 |
| `/session/get/{key}`           | GET     | `session.get(key)` → JSON                 |
| `/session/flash/{key}/{value}` | GET     | `session.setFlashBag(key, value)`         |
| `/session/flash/{key}`         | GET     | `session.getFlashBag(key)` (consomme)     |

### HtmlController (`/nodefony/test/html`)

| Route       | Méthode | Description                                                 |
| ----------- | ------- | ----------------------------------------------------------- |
| `/stream`   | GET     | Stream JSON                                                 |
| `/download` | GET     | `content-disposition: attachment; filename="tsconfig.json"` |
| `/media`    | GET     | Stream video/webm (Range headers supportés)                 |
| `/upload`   | GET     | Form HTML upload                                            |
| `/upload`   | POST    | Upload fichier (multipart — `@fastify/busboy`)              |

### ByteRangeController (`/nodefony/test/bytes`) — octets en mémoire par plages

Sert `Controller.renderBytes` (#1146). **Sans session**, à dessein : le gate mémoire mesure la
réponse par plages, pas une session ouverte par requête.

| Route                | Méthode | Description                                                                                  |
| -------------------- | ------- | -------------------------------------------------------------------------------------------- |
| _(racine)_           | GET     | 1 000 octets (`i mod 256`), `video/mp2t`, ETag `"memory-segment-v1"` — 200 / 206 / 416 / 304 |
| `/large`             | GET     | 16 Mio (`i mod 251`), alloués au premier appel — clients qui raccrochent                     |
| `/hls/stream.m3u8`   | GET     | playlist `EXT-X-BYTERANGE` (fixture ffmpeg `nodefony/fixtures/hls/`)                         |
| `/hls/stream.mpegts` | GET     | le segment unique, depuis la mémoire ; chaque `Range` reçue est relevée                      |
| `/hls/ranges`        | GET     | plages relevées depuis la dernière lecture, puis vidées (bornées à 256)                      |

Bancs : `http/tests/http/{fileStream,renderBytes,memory}.test.ts`. La fixture vit HORS de
`public/` : seul `renderBytes` la sert, jamais le serveur statique.

### Fichiers statiques — préfixe natif `/test/`

Le `public/` du module est **auto-monté sous `/test/`** par `server-static`
(`mountModulePublics`, préfixe = basename du nom `@nodefony/test`). Plus de clé
`statics.test` dans `config.ts` ; les fichiers vivent **à la racine de `public/`**
(pas `public/test/` — sinon double préfixe `/test/test/`).

> Surchargeable par module : `config.ts` top-level `publicMount: { publicPath, dir }`
> (ou `false` pour opt-out) — défaut `{ publicPath: "/<basename>/", dir: "public" }`.

- `/test/chico_buarque.mp3` — audio/mpeg (← `public/chico_buarque.mp3`)
- `/test/oceans-clip.webm` — video/webm (← `public/oceans-clip.webm`)
- `/favicon.ico` — servi par la **racine app** (`statics.web` → `./public`), pas par ce module

> ⚠️ `HtmlController` `/media` lit `public/oceans-clip.webm` **par chemin direct**
> (`resolve(module.path, "public", "oceans-clip.webm")`) — pas via l'URL. Déplacer
> un fichier de `public/` = mettre à jour ce chemin.

---

## Conventions

- Chaque nouveau test d'intégration qui a besoin d'une route → l'ajouter ici dans le controller approprié
- **Activation de session = `@UseSession()`** (classe/méthode) — plus de `this.startSession()` (refonte). DefaultController = `@UseSession()` ; `SessionRuntimeController` = controller DÉDIÉ au cycle de vie (lazy/intent/readOnly/L1/regen/destroy + WS). Plus d'« aire » de session (`context`) — concept legacy retiré.
- `RestController`/`SessionRuntimeController` utilisent `@Session()` param + `this.session` (getter)

---

## Ce qu'il ne faut JAMAIS faire

- Ajouter de la logique métier (ce module est un outil de test, pas un exemple d'app)
- Supprimer des routes existantes sans vérifier les tests qui en dépendent
- Modifier `config.ts` sans vérifier les tests statiques
