# `NodefonySocket` & hooks React (`nodefony/client`, `nodefony/react`)

Référence du **client temps réel isomorphe** et de ses bindings React. Le client parle **JSON-RPC 2.0** sur WebSocket ; il gère reconnexion, pub/sub ref-compté, RPC, mutations idempotentes, duplex serveur→client, identité, notices, stats et cadence adaptative. Ancres `fichier:ligne` vérifiées (chemins relatifs à la racine du repo).

> Pour l'isomorphisme (dual-build, subpaths, `customConditions`) et le RBAC `nodefony/roles` → voir [`isomorphic.md`](./isomorphic.md).

Source : `src/nodefony/src/client/realtime/NodefonySocket.ts` (1300 l). Contrats partagés : `src/nodefony/src/realtime/` (`JsonRpcPeer`, `IRealtimeSocket`, `IRealtimeTransport`, `RealtimeEventMap`, `channelRate`). Transport navigateur : `src/client/realtime/BrowserWsTransport.ts`. Socle agnostique : `src/client/realtime/observe.ts` (330 l) + table `client/realtime/localEvents.ts`. Liaisons : `src/client/react/index.ts` (React) · `src/client/vue/index.ts` (Vue 3).

## Sommaire

1. [Architecture en couches](#1-architecture-en-couches)
2. [Obtenir un client : `shared` / constructeur / `connect`](#2-obtenir-un-client--shared--constructeur--connect)
3. [État de connexion & reconnexion](#3-etat-de-connexion--reconnexion)
4. [Pub/sub : `subscribe`/`unsubscribe`/`on`/`publish` (ref-comptage)](#4-pubsub--subscribeunsubscribeonpublish-ref-comptage)
5. [RPC : `request`, `ping`, `stream` + pont `get`/`post`/…](#5-rpc--request-ping-stream--pont-getpost)
6. [Duplex serveur→client : `register`/`notify`](#6-duplex-serveurclient--registernotify)
7. [Identité & découverte (`welcome`)](#7-identite--decouverte-welcome)
   - [7 bis. Codec de trame — texte ou CBOR](#7-bis-codec-de-trame--texte-ou-cbor)
8. [Notices & refus de canal](#8-notices--refus-de-canal)
9. [Stats & inspecteur de frames](#9-stats--inspecteur-de-frames)
10. [Cadence adaptative (`adaptiveChannel`)](#10-cadence-adaptative-adaptivechannel)
11. [Liaisons de vue : socle agnostique `observe*`, hooks React, composables Vue, injection Angular, liaisons Svelte](#11-liaisons-de-vue--socle-agnostique-observe--hooks-react)
    11 ter. [Flux SSE : `observeSse` et ses quatre liaisons](#11-ter-flux-sse--observesse-et-ses-quatre-liaisons)
12. [Gotchas](#12-gotchas)

---

## 1. Architecture en couches

Trois couches, séparées pour rester isomorphes (seule la dernière diffère client/serveur) :

```
NodefonySocket            ← la « socket » (orchestration : reconnect, heartbeat, stats,
  (IRealtimeSocket)          ref-count subscribe, identité, frameLog). NodefonySocket.ts#FRAME_LOG_MAX
   └─ JsonRpcPeer         ← moteur protocole JSON-RPC 2.0 ISOMORPHE (classe une frame,
        (IRealtimePeer)      route, corrèle les id, gère erreurs). realtime/JsonRpcPeer.ts#JsonRpcPeer
         └─ IRealtimeTransport  ← LES OCTETS — seul maillon qui diffère. Front =
                                  BrowserWsTransport (wrap WebSocket). IRealtimeTransport.ts#IRealtimeTransport
```

- `NodefonySocket` **compose** un `JsonRpcPeer` (`NodefonySocket.ts#NodefonySocket.channel`) et lui **délègue** tout le plan de contrôle (request/notify/stream/receive/register/erreurs/corrélation d'id). Il ne garde que le « client » : transport, reconnect, heartbeat, stats, ref-count, identité. `send` est déréférencé à chaque frame (pas `.bind`) → testable.
- Le transport est **injectable** (constructeur, 2ᵉ arg `RealtimeTransportFactory`, `NodefonySocket.ts`) → tests sans vrai socket ; défaut = `BrowserWsTransport`.
- `NodefonySocket` implémente `IRealtimeSocket` (`IRealtimeSocket.ts#IRealtimeSocket`) ET `IRealtimePeer` (`JsonRpcPeer.ts#IRealtimePeer`) — le MÊME contrat qu'exposera une façade serveur. Du code écrit contre ces interfaces tourne des deux côtés.

Discrimination JSON-RPC (le cœur, `JsonRpcPeer.ts#JsonRpcPeer.receive`) : le rôle d'une frame se lit sur `method`, PAS sur `id` —
`method`+`id` = **requête** entrante ; `method` seul = **notification** ; `id` sans `method` = **réponse** à une de nos requêtes sortantes.

---

## 2. Obtenir un client : `shared` / constructeur / `connect`

```ts
// Singleton PAR URL (recommandé) — NodefonySocket.ts#toSocketUrl
static shared(opts?: NodefonySocketOptions): NodefonySocket;

// Constructeur direct — NodefonySocket.ts#toSocketUrl
constructor(opts?: NodefonySocketOptions, transportFactory?: RealtimeTransportFactory);
```

`NodefonySocket.shared(opts)` renvoie **une seule instance par URL** (résolue en absolu, stockée sur `globalThis.__nfRealtime__`, `NodefonySocket.ts#NodefonySocket.shared`) → plusieurs consommateurs d'une même page (app + debug bar) partagent **une seule socket WebSocket**. Les `opts` ne s'appliquent qu'à la 1ʳᵉ création. Le noyau client l'appelle lui-même — `NodefonySocket.shared(opt)` (`NodefonyKernel.ts#NodefonyKernel.#details`) ; une application comme Studio ne la nomme plus, elle passe par `new NodefonyKernel` (`RootStore.ts#RootStore.constructor`) et donne le noyau à son fournisseur (`kernel={…}`).

**Une zone du pare-feu = UNE socket** (ADR-0022 §11) : ouverte par la route WebSocket d'un contrôleur, elle joint aussi les canaux, actions et entrées DÉCORÉS des autres contrôleurs temps réel de la même zone — l'accueil (`serverChannels`, `serverMethods`) les annonce. Le client n'a donc pas à ouvrir une socket par contrôleur. Restent à LEUR route seule : un contrôleur à garde propre (`@IsGranted`…), à route paramétrée ou qui définit `initialize()`. **Deux zones du pare-feu = deux sockets** : une socket ouverte par une route de la zone `maison` ne lit jamais un canal de la zone `admin`, quels que soient les rôles du compte. Ce qui doit traverser se relaie CÔTÉ SERVEUR (`hub.listen` → `hub.publish`, canal d'arrivée dans la zone du client) ; sinon le client ouvre une socket par zone (`NodefonySocket.shared({ url })` sur une route de chaque zone).

`NodefonySocketOptions` (`NodefonySocket.ts#NodefonySocketOptions`) :

```ts
interface NodefonySocketOptions {
  url?: string; // AUCUN défaut (requireUrl lève) ; relative = résolue sur la page ; hors navigateur : ABSOLUE, sinon refus nommé à l'ouverture
  token?: string | null; // en-tête Authorization: Bearer, JAMAIS dans l'URL ; hors navigateur seulement (refusé en navigateur : cookie) ; relu à chaque tentative
  headers?: Record<string, string>; // en-têtes de la poignée de main — HORS NAVIGATEUR seulement (voir ci-dessous)
  autoReconnect?: boolean; // défaut true
  reconnectDelay?: number; // backoff initial ms — défaut 1000
  reconnectDelayMax?: number; // backoff max ms — défaut 30000
  heartbeatInterval?: number; // ping ms — défaut 30000
}
```

**Une socket hors navigateur — `token` et `headers`.** Dans une page, le navigateur joint lui-même
le cookie et l'`Origin` du site à la poignée de main : rien à écrire, et `token`/`headers` y sont
REFUSÉS (l'ouverture échoue en `error` en le disant — c'est le cookie qui authentifie). Sous Node
(test de bout en bout, CLI, agent) ou React Native, la socket porte ses en-têtes :
`new NodefonySocket({ url, token })` pour un jeton (`Authorization: Bearer`, jamais dans
l'adresse — aucun authentificateur du serveur ne lit `?token=`), `headers: { cookie, origin }` pour
une session. `token` remplace un `Authorization` de `headers` quelle que soit sa casse, et se relit
à chaque tentative. Deux formes de construction, choisies par `navigator.product` :
undici `new WebSocket(url, { protocols, headers })`, React Native `new WebSocket(url, protocols,
{ headers })` — chacune IGNORE l'autre sans lever (`BrowserWsTransport.ts#withHeaders`). La sonde
d'échec présente les MÊMES jeton et en-têtes ; une sonde fournie les reçoit en arguments 2 et 3.
Une fabrique de transport injectée reçoit les en-têtes en 3ᵉ argument (`RealtimeTransportFactory`) :
qui l'ignore part sans authentification. `shared()` porte UNE identité par adresse — un autre
`token`/`headers` lève ; sans page, une adresse relative y reste une clé (rendu serveur), le refus
vient à l'ouverture. Jeton renouvelé (`token: () => Promise<string>`, reprise sur `4006`) :
réservé par l'ADR-0021, ticket #714 — ne pas l'improviser.

Cycle de connexion (l'**app** en est maîtresse — connecter une fois au shell) :

```ts
await client.connect(url?);   // idempotent ; no-op si déjà connected/connecting (:304)
client.disconnect();          // logout : ferme (1000), annule les requêtes en vol, identité→null (:311)
```

`connect()` résout à l'**accueil du serveur** (`realtime:welcome`), pas à l'ouverture : `connected` = PRÊTE. Entre l'ouverture et l'accueil, l'état reste `connecting`/`reconnecting`, `admitFrame` refuse toute frame (le serveur la jetterait) et `request()` rejette en nommant la cause. `connectTimeout` couvre aussi l'attente de l'accueil ; un serveur qui ouvre sans accueillir fait rejeter `connect()` (« jamais accueillie ») et la reco reprend (fermeture traitée en transitoire, `unwelcomedNotice`). `markWelcomed` (appelé après `replaySubscriptions`) pose `connected`, arme le heartbeat et la notice « rétablie » ; `onIdentity` est émis APRÈS, donc un rappel peut émettre. `disconnect()` est une fermeture **volontaire** : elle dispose le peer (rejette les requêtes en vol immédiatement plutôt que timeout) et remet `identity`/`serverChannels`/`serverMethods` à `null`.

---

### Socket typée par le CONTRAT de l'application — `NodefonySocket.fromContract<C>()`

L'application déclare UN contrat (`IRealtimeContract`, importé de `nodefony/client`, fichier de types seuls partagé avec le serveur). La porte dérive les trois génériques dans la direction du client : émet `clientToServer`, reçoit `serverToClient` lu par `Jsonify` (une `Date` arrive en `string`), appelle `serverMethods`, implémente `clientMethods` (`register`). Rien de plus qu'un `new` typé (0 allocation en plus, 0 octet de contrat au paquet). Les noms de canaux restent OUVERTS côté client (`publish`/`on` acceptent tout nom, typent la charge d'un nom déclaré). Pendant serveur : `ContractRealtimeController<C>` (skill `nodefony-framework-dev`, `references/realtime.md`).

```ts
const socket = NodefonySocket.fromContract<ChatContract>({
  url: "/chat/realtime",
});
socket.on("chat:room", (m) => m.text);
```

**Les hooks de canal prennent cette socket en PREMIER argument** — React, Vue, Svelte, Angular, et le
socle `observeChannel`/`observeChannelData` : nom contraint aux canaux d'écoute du contrat, charge
déduite (`observe.ts#ChannelPayload`, mêmes cartes que `on`). Jamais deux génériques à la main
(`useNodefonyChannelData<C, "chat:presence">`), jamais `<T>` quand un contrat existe : c'est la
socket qui porte le contrat. La socket passée l'emporte sur celle du Provider/plugin et n'en exige
aucun ; son cycle (`connect()`) reste à l'application. Une socket typée est un SOUS-TYPE de la
socket nue (`peer` tenu sans génériques) : elle se donne aussi au Provider, au plugin Vue, à
`configureNodefony`, à `provideNodefony` et à `connectShared` — UNE connexion par adresse, les
hooks à nom seul la lisent non typée. Le socle `observeChannel`/`observeChannelData` n'a plus de
forme `<T>` : socket typée → charge déduite, socket nue → `unknown`. Les hooks **adaptatifs**
(`useNodefonyAdaptiveChannel*`, `nodefonyAdaptiveChannel*`, `injectNodefonyAdaptiveChannel*`,
`observeAdaptiveChannel`) suivent la même règle : socket en tête, canal de BASE contraint.

**La socket PARTAGÉE de la page, typée** : `fromContract<C>({ url, shared: true })` rend
l'instance de `NodefonySocket.shared({ url })` (celle de la barre de debug) vue par le contrat —
jamais une seconde connexion. Refuse une fabrique de transport (`TypeError`).

**Contrats composés** : une socket joint les contrôleurs de sa zone ; la page compose leurs
contrats par INTERSECTION, `fromContract<TvContract & AmpliContract>`. `on`/`emit`/`request`/`get`
restent des portes permissives (nom hors contrat = charge `unknown`) ; les hooks et les types
nommés (`EventNames`, `ContractClientListen`) ne voient que les noms écrits. Piège soldé : dans
l'intersection, un contrat sans `serverRoutes` apporte le motif du moule, et `keyof` absorbait la
route écrite dans `GET /${string}` → `DeclaredRouteKeys` lit les clés par `as`, propriété par
propriété (`RealtimeEventMap.ts#DeclaredRouteKeys`). Gardé par `clientComposeContracts.types.test.ts`.

**Détenteurs comptés — `hold(): () => void`** (`NodefonySocket.ts#NodefonySocket.hold`) :
`_holders` (entier) ; le dernier `release` ferme par `queueMicrotask` (un remontage dans la même
tâche reprend — double montage React) ; `release` idempotent ; jamais de fermeture si
`_openedByOwner` (posé par `connect()` public, rendu par `disconnect()`) — le noyau et
`NodefonyProvider` gardent leur socket. `hold` ouvre par `open()` privé, qui ne prend pas la
propriété. `disconnect()` inchangé. Tests `NodefonySocketHold.test.ts` (7, gardes débranchées).
Socle : `SharedConnection.hold()` (`observe.ts#connectShared`) — socket fournie → relâchement
vide (cycle à l'application). React seul l'expose sur son point d'entrée
(`NodefonyProviderProps.hold`, effet `hold ? connection.hold() : connection.start()`) : les
points d'entrée Vue/Svelte/Angular valent pour l'application entière, la tenue y est le geste
natif (`onScopeDispose`, `$effect`, `DestroyRef.onDestroy`). Tests `NodefonyProvider.test.ts`.
**Tenue le temps d'une tâche — `hold(task): Promise<T>`** (surcharge, corps `holdDuring`) :
`hold()` + `whenWelcomed()` + tâche + `release` en `finally`. Attend le `realtime:welcome`, pas
l'ouverture (le serveur jette les trames avant, `RealtimeController.ts#RealtimeController.handleRealtime`).
`_welcomeWait` : UNE promesse partagée, paresseuse, soldée dans `replaySubscriptions`, rejetée par
`setState` vers `disconnected`/`error`/`reconnecting`. Tests `NodefonySocketHoldTask.test.ts`
(7 ; libération, attente d'accueil et rejet sur coupure débranchés un à un).

**Canaux de plateforme typés** : étendre `IPlatformRealtimeContract` (`nodefony/client`,
`realtime/platformContract.ts`) — `serverToClient: PlatformServerToClient & { …les siens }`.
`nodefony:socket` y livre `RealtimeHealthReport` (`IRealtimeClusterHealth | IRealtimeHealth`,
discriminant `cluster: true`) ; les formes des sondes (`IProcessHealth`, `IOrmLeanHealth`,
`IRealtimeProbe`, `IBackplaneInfo`…) vivent au cœur (`realtime/platformHealth.ts`), jamais en
miroir côté écran. Un canal de plateforme sans forme publiée n'est pas déclaré : nom seul + `<T>`.

```ts
const presence = useNodefonyChannelData(socket, "chat:presence", {
  present: [],
}); // typé
useNodefonyChannel(socket, "chat:room", (m) => add(m)); // m : Jsonify<ChatMessage>
```

## 3. État de connexion & reconnexion

```ts
type RealtimeState = "disconnected" | "connecting" | "connected" | "reconnecting" | "error";  // :75
get state(): RealtimeState;                 // :266
get reconnectAttempts(): number;            // :271
get nextRetryAt(): number | null;           // ms epoch de la prochaine tentative, null hors backoff (:279)
retryNow(): void;                           // force une reco immédiate, annule le backoff (:287)
```

- **State machine** : `disconnected → connecting → connected → reconnecting → error`. Chaque transition émet l'event LOCAL `__state__` (`setState`).
- **Backoff exponentiel** (`scheduleReconnect`) : `delay = min(reconnectDelay × 2^(attempt-1), reconnectDelayMax)`. Émet l'event local `__reconnect__` `{ attempt, delay, nextRetryAt }` → l'UI peut afficher un compte à rebours.
- **Re-subscribe automatique** : à chaque `realtime:welcome`, tous les canaux ref-comptés sont ré-émis au serveur (`replaySubscriptions`) — couvre le reconnect ET un `subscribe` appelé avant l'ouverture. Jamais à l'ouverture : le serveur jette ce qui précède son accueil.
- **Heartbeat** : ping `{ ts }` toutes les `heartbeatInterval` ms, armé à l'accueil (`markWelcomed` → `startHeartbeat`). Timer `unref` (n'empêche pas la sortie de process côté Node/test).
- **Sémantique des close codes** (RFC 6455 §7.4) : un code **définitif** (1000, 1002, 1003, 1007, 1008=401/403, 1010, 4004 privé Nodefony) **ne relance PAS** la reco (sinon un anonyme martèle un endpoint protégé) → état `error`, l'app doit agir (login) puis `connect()`/`retryNow()`. Les codes **transitoires** (1001 restart, 1006 perte réseau, 1011, code absent) relancent la reco. Décidé par `isReconnectableCloseCode` (`notice.ts#isReconnectableCloseCode`, set `FATAL_CLOSE_CODES` `notice.ts#FATAL_CLOSE_CODES`).

Limite assumée : une frame émise hors connexion (transport pas OPEN) est **droppée** avant même d’être encodée (pas de buffering offline, `NodefonySocket.ts#NodefonySocket.admitFrame` — le peer interroge `admit` AVANT d’encoder).

---

## 4. Pub/sub : `subscribe`/`unsubscribe`/`on`/`publish` (ref-comptage)

```ts
subscribe(channel): void;            // demande au serveur de pousser le canal (:423)
unsubscribe(channel): void;          // arrête (:434)
on(event, handler): () => void;      // BRANCHE un handler de réception ; renvoie un dispose (:329)
off(event, handler): void;           // (:340)
publish(channel, payload?): void;    // émet sur un canal (alias clair de emit) (:406)
emit(method, params?): void;         // notification one-way client→serveur (:384)
get subscribedChannels(): string[];  // canaux ≥ 1 consommateur (:447)
channel(name): IRealtimeChannel;     // handle par-canal {on,send,open,close} (:492)
```

**Distinction fondamentale** : `on(channel, h)` **REÇOIT** (branche le handler local) ; `subscribe(channel)` **DEMANDE** au serveur de pousser. Les deux sont nécessaires : `on` sans `subscribe` ne reçoit rien (le serveur ne pousse pas) ; `subscribe` sans `on` reçoit mais n'a aucun handler.

**Ref-comptage** (`_subscriptions: Map<channel, count>`, `NodefonySocket.ts#NodefonySocket.onReconnect`) : la notification réseau `subscribe`/`unsubscribe` n'est émise qu'aux **transitions 0↔1**. N consommateurs (hooks React + store) sur le même canal partagent **UN seul abonnement serveur** sans se couper l'un l'autre :

- `subscribe` : `count++` ; émet `subscribe` réseau **seulement** au 1ᵉʳ (`count === 1`).
- `unsubscribe` : `count--` ; émet `unsubscribe` réseau **seulement** au dernier.

C'est l'autorité unique partagée par `nodefony/react` ET un store applicatif (cf §11). `channel(name)` donne un handle objet par-canal (`on`/`send`/`open`/`close`, contrat `IRealtimeChannel` `IRealtimeSocket.ts#IRealtimeChannel.name`) — forme naturelle des canaux à état.

Convention de **cadence dans le nom du canal** (`channelRate.ts`) : `base` nu = cadence serveur par défaut ; `base:<ms>` = cadence explicite → 1 canal = 1 cadence = 1 ref-count.
`rateChannel(base, intervalMs?, defaultMs?)` fabrique le nom (réexporté par `nodefony/client` ET `nodefony/react`) ; `parseRate` / `isRateChannel` côté serveur.

---

## 5. RPC : `request`, `ping`, `stream` + pont `get`/`post`/…

```ts
// Trois surcharges (NodefonySocket.ts#NodefonySocket) :
request<T>(path: `/${string}`, timeoutMs?): Promise<T>;          // forme PATH → pont api.request (lecture GET)
request<K, T>(method: K, params?, options?): Promise<…>;         // forme RPC — K = NOM de la méthode, T = résultat ; options = délai (ms) ou { timeoutMs, signal, onProgress } — signal abandonné = $/cancelRequest au serveur ; l'action serveur ne s'arrête que si elle DÉCLARE l'appel (`call: IRpcCall` en dernier paramètre)
request<K extends ActionNames<Actions>>(method: K, params?, …);  // contrat IRealtimePeer rendu explicite
```

> 🔴 **Rupture 10.0.0** — la forme `request<MonType>("ma:methode")` (un seul générique = le
> RÉSULTAT) N'EXISTE PLUS : c'était un attrape-tout `(method: string, params?: unknown)` qui
> rendait inopérant le contrôle des `params` (un payload hors contrat compilait). S'écrit
> désormais `request<"ma:methode", MonType>("ma:methode")`. `request` n'appelle plus QUE des
> actions RPC par leur nom : la forme chemin (`request("/x")`) est retirée → `get`.

- **Forme RPC** : `request("nodefony:kernel:ping", params, timeout)` → requête JSON-RPC corrélée, Promise résolue avec `result`, rejette avec `RpcError` sur `error`/timeout (défaut 30000 ms). Un chemin passé à `request` est un NOM de méthode → `-32601`.

### Le pont API — `get`, `post`, `put`, `patch`, `delete`

« API souveraine » : 1 action controller = N transports. Chaque méthode porte le VERBE HTTP que la
route déclare (`methods: ["POST", "WEBSOCKET"]` ↔ `socket.post(…)`) et rejoue la route par la
méthode JSON-RPC `api.request` (`NodefonySocket.ts#NodefonySocket.get`, `#NodefonySocket.post`) :

```ts
const modules = await socket.get("/nodefony/kernel/api/modules"); // ≡ GET REST
const page = await socket.get("/chat/history", { query: { limit: 20 } }); // query sérialisée dans le chemin
const { sentAt } = await socket.post("/chat/send", { text }); // clé d'idempotence posée SEULE
await socket.delete("/chat/messages/{id}", undefined, { params: { id } }); // gabarit rempli par la socket
await socket.post("/orders", panier, { idempotencyKey: panier.id }); // dédoublonner une INTENTION
```

- **Lecture** : la trame ne porte que `{ path }`. **Écriture** : `{ path, method, body, idempotencyKey }` —
  la clé (`createIdempotencyKey`, cœur, isomorphe) est une par appel, réutilisée par le rejeu après
  reconnexion ; `@Idempotent` côté serveur dédoublonne.
- **Paramètres de chemin** : on NOMME le gabarit (`"/chat/messages/{id}"`) et on passe `params` ;
  `fillRoutePath` (cœur, `runtime/routePath.ts`) encode chaque valeur pour SON segment et lève un
  `TypeError` AVANT l'envoi si une valeur manque, est vide, vaut `.` ou `..`.
- **Typé par le contrat** (`NodefonySocket.fromContract<C>()`) : la clé `serverRoutes` du contrat
  (`"<VERBE> <chemin>": { body?: typeof S; query?: typeof S; params?: typeof S; result }`) type le
  corps, la query, les params et le résultat (`Jsonify`) ; hors contrat, tout reste libre (`get<T>(…)`).
- Échec → `RpcError` dont `data.status` porte le statut HTTP équivalent (400/422 corps refusé, 403
  refus, 404 chemin inconnu, 405 route sans transport `WEBSOCKET`, 409 rejeu concurrent, 429 débit).
  Un refus passager dont la route a posé `Retry-After` porte l'attente dans `data.retryAfter`
  (secondes) : la socket n'a pas d'en-tête, le refus la porte.
- Le serveur route le chemin dans la forme que HTTP lui donne (WHATWG + barres finales retirées) :
  `/x/` et `/x` atteignent la même route par les deux portes.

### `ping` — RTT

```ts
ping(timeoutMs = 5000): Promise<KernelPingResult & { rtt: number }>;   // NodefonySocket.ts#NodefonySocket.on
// KernelPingResult (:145) = { pong: true; ts; uptime; pid; version? }
```

Helper réutilisable (topbar, debug bar) : mesure le round-trip via la méthode RPC standard `nodefony:kernel:ping` (convention : tout endpoint realtime y répond). `rtt` = aller-retour mesuré côté client (ms).

### `stream` — réponse en chunks

> **Pas de streaming RPC.** Une action rend UNE valeur ; il n'existe aucune frame de fragment.
> Pour une réponse qui progresse (LLM token par token, export long) : motif **« travail + canal »**
> — l'action accuse réception, la progression arrive sur un canal `subscribe`.

### Erreur RPC

`RpcError` (réexportée par `nodefony/client`, `JsonRpcPeer.ts`) : `{ message, code, data? }`. `code`/`data` préservés de bout en bout — un appelant discrimine un 404 d'un refus voter via `e.data.status` sans parser le message :

```ts
try { await socket.get("/nodefony/x"); }
catch (e) {
  const data = e instanceof RpcError && typeof e.data === "object" ? e.data : null;
  if (data !== null && Reflect.get(data, "status") === 404) …
  const wait = data === null ? undefined : Reflect.get(data, "retryAfter"); // 429 : secondes
}
```

---

## 6. Duplex serveur→client : `register`/`notify`

Le client expose la surface bidirectionnelle isomorphe (`IRealtimePeer`) — un serveur peut le `request` (duplex réel serveur→client).

```ts
register<K>(method, handler): void;     // expose une action appelable PAR LE SERVEUR (:713)
unregister<K>(method): void;            // (:721)
get methods(): string[];                // actions exposées par CE client (découverte) (:726)
notify<K>(method, params?): void;       // notification sortante typée (:687)
receive(frame): JsonRpcFrameKind;       // ingestion d'une frame entrante déjà parsée (:735)
dispose(reason?): void;                 // annule les requêtes sortantes en attente (:743)
```

Sans handler `register`, une requête entrante reçoit `-32601` (method not found). Avec, le `result` repart au serveur (confirmation d'action, invalidation de cache poussée, health serveur→client). Côté protocole, un handler qui throw renvoie `-32603` générique au pair (Zero Trust) sauf s'il lève une `RpcError` (alors `code`/`message`/`data` sont exposés volontairement) — `JsonRpcPeer.ts#RpcError.data`.

---

## 7. Identité & découverte (`welcome`)

```ts
get identity(): RealtimeIdentity | null;          // :459 — null tant que pas de welcome
get serverChannels(): readonly string[] | null;   // canaux annoncés par le serveur (:464)
get serverMethods(): readonly string[] | null;    // actions RPC annoncées (:469)
onIdentity(handler: (id: RealtimeIdentity | null) => void): () => void;  // event local __identity__ (:481)
```

Le serveur pousse `realtime:welcome` en **1ʳᵉ frame** après le handshake (`IRealtimeWelcome`, `RealtimeEventMap.ts#IRealtimeWelcome`). Le client l'ingère (`ingestWelcome`) : adopte le codec annoncé (champ `codec`), mémorise l'identité résolue + les capabilities (canaux/actions découvrables) puis émet `__identity__`. `identity` est `null` tant qu'aucun welcome n'est reçu ; une fois reçu, un anonyme a `authenticated: false` (jamais `null`).

**Message privé — `onUser(handler): () => void`** (`NodefonySocket.ts#NodefonySocket.onUser`) : abonne CET onglet à son canal personnel `user:<id>` (l'`id` vient du welcome) et suit l'identité — welcome tardif, changement de compte (quitte l'ancien canal), `disconnect()`/anonyme → aucun canal. Jamais d'office : à appeler quand l'écran écoute (`useEffect(() => chat.onUser(addPrivate), [])`). Charge typée par la clé ``[k: `user:${string}`]: P`` du contrat. Côté serveur : `getRealtimeHub<C>().publishToUser(id, charge)`.

`RealtimeIdentity` (`RealtimeEventMap.ts#RealtimeIdentity`) : `{ type, authenticated, id, userIdentifier, roles, scopes }` — `id` = clé STABLE des canaux personnels (`null` pour l'anonyme), jamais le login. Brique du gating front : `authenticated:false` → écran login **sans** route `/auth/me`. Les `roles` sont **résolus serveur** (cf RBAC isomorphe, [`isomorphic.md`](./isomorphic.md) §6). Rafraîchie à chaque (re)welcome ; remise à `null` au `disconnect()` volontaire (une perte réseau garde la dernière identité jusqu'au prochain welcome → évite un flash login pendant une micro-reco).

---

## 7 bis. Codec de trame — texte ou CBOR

ADR-0022 §2. L'enveloppe reste JSON-RPC 2.0 ; le codec n'est que la forme sur le fil.

- **Option** `codec?: IFrameCodec` (`NodefonySocket.ts#NodefonySocketOptions.codec`) — `CBOR_FRAME_CODEC` de `nodefony/cbor` (hors `nodefony/client` : la page qui ne l'importe pas ne le télécharge pas). Absent : aucune offre, JSON natif (`JSON_FRAME_CODEC`, deux appels natifs), fil identique à avant.
- **Règle partagée client/serveur** : `realtime/frameCodecNegotiation.ts` — `frameCodecSet(codec)` (texte, binaire, offre ; calculé UNE fois par socket), `negotiateFrameCodec(set, offered)` (serveur), `adoptFrameCodec(set, announced)` (client, `null` = annonce hors offre). Le texte d'une socket qui offre CBOR = `codec.textCodec` (`JSON_BYTES_FRAME_CODEC`, convention `{"$bytes":"<base64url>"}`) — porté par le codec binaire. **Sans offre**, face à un serveur qui annonce `bytes: "$bytes"` à l'accueil, `adoptFrameCodec(set, announced, bytes)` rend aussi `JSON_BYTES_FRAME_CODEC` (sauf codec texte choisi par l'app) : il est donc dans le paquet client, +0,57 Ko gzip.
- **Octets sur le REST du data plane** : avec un codec binaire activé, `AdminApiController.dispatch` encode la réponse HTTP par le codec texte du hub (`realtimeService.textFrameCodec`, lu par nom) et pose `x-nodefony-bytes: $bytes` (`BYTES_MARKER_HEADER`). Tout client `fetch` relit par `textCodecForMarker(res.headers.get(BYTES_MARKER_HEADER)).decode(await res.text())` — la même règle que `adoptFrameCodec`, jamais `res.json()` sur une route qui peut porter des octets (Studio `ApiClient.send` le fait). Sans codec, pas d'en-tête : JSON natif, octets déformés comme sur la socket texte — REST ≡ socket dans les deux cas.
- **Séquence** : offre `[cbor.v1, v1]` au handshake (`RealtimeTransportFactory(url, protocols?)`) → accueil TEXTE `v1` portant `codec` → `adoptCodec` AVANT le rejeu des abonnements (ils partent déjà dans le codec) → toutes les frames suivantes par `_codec.encode/decode`, réception texte tolérée. Reconnexion / `disconnect()` → retour au texte jusqu'à l'accueil suivant. `socket.codec` = sous-protocole en vigueur ; `describeCodec()` le met en mots (console, vignette, noyau, barre de debug).
- **Jamais l'écho** `Sec-WebSocket-Protocol` : le serveur Nodefony y renvoie son choix, mais un autre serveur peut renvoyer le premier offert ; seul l'accueil fait foi.
- **Sous codec binaire** : chaque trame binaire est une frame du codec ; `onBinary` ne reçoit rien, `sendBinary` rend `false` (notice une fois par connexion, `rawBinaryUnderCodecNotice`). Annonce hors offre → `unofferedCodecNotice`, reste texte.
- **Quand l'offrir (à dire à l'agent d'une app)** : charge qui contient des `Uint8Array` → CBOR (4 Ko d'octets : ≈ 790 ns contre ≈ 26 µs en JSON `$bytes`, −25 % d'octets). Objets ordinaires → JSON (réception au même niveau, émission ~2,9× plus chère en CBOR, −30 % d'octets). Mesure : `.claude/skills/nodefony-load-test/scripts/micro/micro-client-socket-ab.mjs`.
- **Serveur** : `codec: "cbor"` (env `NF_REALTIME_CODEC`) — accorde CBOR à qui l'offre (`codec` dans l'accueil), annonce `bytes` aux connexions restées en texte. Banc sur serveur réel : `realtime/…/integration/realtimeCodecServer.e2e.test.ts` (lot `test:cluster`).

## 8. Notices & refus de canal

```ts
onNotice(handler: (n: NodefonyNotice) => void): () => void;    // criticités temps réel normalisées (:359)
onDenied(handler: (d: IRealtimeDenied) => void): () => void;   // refus d'un canal précis (:379)
onClosed(handler: (c: IRealtimeClosed) => void): () => void;   // fin décidée par le serveur
onSubscribed(handler: (a: IRealtimeSubscribed) => void): () => void; // abonnement acquitté (flux actif)
whenSubscribed(channel: string): Promise<void>;   // résolue à l'acquittement, rejetée sur refus
```

- `onNotice` : flux de **notices normalisées** (`NodefonyNotice` `notice.ts#NodefonyNotice` = `{ level, title?, message, source, code?, ts }`). Le client interprète les close codes RFC 6455 (`closeCodeToNotice`, `notice.ts#closeCodeToNotice` — `null` pour 1000/1001, pas de bruit), les erreurs serveur poussées, et émet une notice `success` au rétablissement de connexion. Brancher un centre de notifications (snackbar) — monter **une seule fois** (shell) pour ne pas dupliquer les toasts.
- **Trames écartées, jamais en silence** : une trame binaire sans lecteur, ou un texte non JSON, est écartée, comptée (`binaryFramesDiscarded` / `malformedFramesDiscarded`) et signalée par **une** notice `-32700` par nature (`notice.ts#discardedFrameNotice`). Le transport relaie TOUT (`binaryType = "arraybuffer"`) : c'est l'endpoint qui écarte. Point d'extension binaire hors JSON-RPC : `onBinary(handler)` (trame remise telle quelle en `Uint8Array` — le type du serveur aussi —, vue sans copie sur l'`ArrayBuffer` reçu, aucune notice) et `sendBinary(octets: Uint8Array<ArrayBuffer>)` — la corrélation (canal, requête) appartient alors à l'application.
- `onClosed` : fin d'abonnement décidée par le SERVEUR (`realtime:closed`, `IRealtimeClosed` = `{ channel, reason: "ended" | "evicted" }`). Le client a déjà retiré le canal (tous consommateurs confondus) et ne le rejouera pas ; les `whenSubscribed` en cours sont rejetés. L'inverse d'`onDenied`, qui GARDE le canal pour le rejouer. Un `realtime:subscribed { imposed: true }` (abonnement imposé par le serveur) inscrit au contraire le canal, comme un `subscribe()`.
- **Présence** (`realtime:presence`, ADR-0025) : `onPresence(canal, h)` (écoute, ne demande PAS le canal) + `presence(canal)` → `IPresenceSnapshot` `{ ready, count, unnamed, partial, members: ReadonlyMap<id, { tabs, states? }> }`, `EMPTY_PRESENCE` si non suivi. Lecteur `isPresenceFrame` + vue `PresenceView` = UNE implémentation du cœur (`realtime/presenceView.ts`), partagée avec le kit de test serveur ; `IPresenceView` = forme de `hub.presence()`. Trou de version → vue figée (`partial`) + re-`subscribe` (immédiat, puis ≤ 1 / canal / `PRESENCE_RESYNC_MS` + gigue 25 %) ; fermeture et rejeu au welcome → vue figée jusqu'à la liste. Instantané immuable, copie de la `Map` à l'écriture seulement s'il a été pris. Liaisons : `observePresence` (socle, écoute AVANT `subscribe`) → `useNodefonyPresence` (React `useSyncExternalStore`, Vue `shallowRef`), `injectNodefonyPresence` (Angular), `nodefonyPresence` (Svelte, paresseux). Pas de `TState` en 10.0 (aucun état ne se pose).
- `onDenied` : refus d'abonnement/push poussé par le serveur (`realtime:denied`, `IRealtimeDenied` `RealtimeEventMap.ts#IRealtimeDenied` = `{ channel, reason }`). Réaction CIBLÉE par canal (griser un contrôle). Le motif est **générique** (`"forbidden"`) — le serveur ne révèle jamais le rôle/scope manquant (pas d'oracle). Émet AUSSI une notice via `onNotice`.
- `whenSubscribed` / `onSubscribed` : `connected` = transport ouvert, PAS abonné. L'abonnement est effectif à `realtime:subscribed` (`IRealtimeSubscribed` = `{ channel }`). Patron « je recharge l'état puis je suis le flux » : si la fabrique du canal rend `snapshot` (serveur, `IRealtimeChannelProvider`), RIEN à charger — le premier message après l'accusé EST l'état, toujours avant le direct (un état-liste se dédoublonne par identifiant : il peut recouvrir ce que le client a déjà) ; sinon `subscribe(ch)` → `await whenSubscribed(ch)` → charger l'état. Rejetée sur refus du même canal (refus en `cause`), `unsubscribe` du dernier consommateur, `disconnect()`. Serveur sans `subscriptionAcks` au welcome ⇒ résolue au rejeu. Un premier message peut précéder l'acquittement.

---

## 9. Stats & inspecteur de frames

```ts
get framesReceived(): number;                       // total notifications reçues (:750)
get lastFrameAt(): number | null;                   // ms (:755)
get lastFrameMethod(): string | null;               // (:760)
getStats(): MessageStats[];                          // snapshot par canal — refs internes, à LIRE (:766)
getChannelStats(method): MessageStats | undefined;  // (:771)
get frameLog(): readonly RealtimeFrame[];           // ring des dernières frames, redactées (:1027)
clearFrameLog(): void;                               // (:1034)
```

- `MessageStats` (alias de `IChannelStats`, `IRealtimeSocket.ts#IChannelStats.method`) = `{ method, msgCount, lastMessage, rate, series }`. Le débit `rate` (msg/s) + la `series` (VU-mètre, 32 points) sont échantillonnés **1×/s** (`startStatsSampler`, timer `unref`), puis l'event local `__stats__` est émis pour les consommateurs réactifs.
- `frameLog` : anneau O(1) (`CircularBuffer`, entrée évincée recyclée) des `FRAME_LOG_MAX = 300` dernières frames, **redactées** (clés sensibles `token|password|secret|api_key|authorization|bearer` → `[redacted]`, `FRAME_REDACT_RE` ; octets → `[binary N B]`, `binaryPayloadLabel`). Construction + redaction **différées** à la lecture (ou au live `LOCAL_EVENTS.frame`). **ALLUMÉ** dès l'ouverture en développement (`isDevBuild()`, ou serveur annonçant un env hors production) ; **ÉTEINT en production** — coût nul par trame — jusqu'à la première lecture de `frameLog` ou au premier écouteur `LOCAL_EVENTS.frame`. `RealtimeFrame` porte `size` (caractères ou octets) et `binary`.

Events LOCAUX (jamais réseau, branchables via `on`) : `__state__`, `__identity__`, `__notice__`, `__denied__`, `__reconnect__`, `__stats__`, `__frame__`, `*` (wildcard : handler reçoit `(method, params)`).

---

## 10. Cadence adaptative (`adaptiveChannel`)

```ts
adaptiveChannel(base: string, handler: RealtimeHandler, options: BindAdaptiveOptions): AdaptiveChannelBinding;  // :533
```

Abonne un canal d'**ÉTAT** (latest-wins : stats, supervision) en **cadence adaptative AIMD client-driven** (`AdaptiveRate.ts`) — pendant exact de l'ABR vidéo / du contrôle de congestion TCP : si les frames arrivent plus lentement que demandé (famine), la lib se ré-abonne à une cadence plus **grossière** (`1s→2s→5s`, Multiplicative Decrease immédiate) ; quand c'est sain durablement, elle remonte **doucement** (Additive Increase après N échantillons), avec bande morte anti-flip-flop. Aucun changement serveur (la cadence vit dans le nom du canal, §4).

`BindAdaptiveOptions` (`AdaptiveRate.ts#BindAdaptiveOptions`) : `intervalMs` (requis, cadence désirée la plus fine) + `defaultMs?`, `ladder?`, `starvationFactor?` (1.8), `healthyFactor?` (1.25), `recoveryWindow?` (4), `maxMs?` (60000), `enabled?` (true ; `false` = mode fixe, 0 watchdog), `onRate?(ms, reason)`, `clock?`, `scheduler?`.
`AdaptiveChannelBinding` (`AdaptiveRate.ts#AdaptiveChannelBinding`) : `{ intervalMs, channel, dispose() }`.

⚠️ Réservé aux canaux d'**ÉTAT** (décimer est sans perte). PAS pour les canaux d'**événements** (syslog, frames) où chaque item compte (eux se batchent, pas se décimer).

---

## 11. Liaisons de vue : socle agnostique `observe*`, hooks React, composables Vue, injection Angular, liaisons Svelte

### 11.1 Le socle — `nodefony/client`, pour les QUATRE fronts

Souscrire à un canal, tenir une dernière valeur, borner un journal, filtrer par sévérité, se désabonner : **rien de cela n'appartient à un framework de vue**. Ces règles vivent dans `src/client/realtime/observe.ts` et sont consommées à l'identique par React, Vue, Angular, Svelte — et par les quatre gabarits d'application.

Une liaison ne contient QUE la traduction _rappel + libération → réactivité locale_ (`useState`, `ref`, `signal`, rune). Tout le reste est une recopie qui divergera.

```ts
// Cycle de connexion — la seule fonction qui fabrique/adopte une socket.
function connectShared(opts: { url?: string; client?: NodefonySocket }): {
  socket: NodefonySocket;
  owned: boolean; // false = socket FOURNIE par l'app : son cycle ne se touche pas
  start(): void; // connect() idempotent, rejet AVALÉ ; jamais de disconnect()
};

// Forme UNIQUE de tous les observateurs : `emit` reçoit la valeur COURANTE à la
// souscription, puis chaque changement ; le retour libère tout.
type Dispose = () => void;
observeState(client, emit: (s: RealtimeState) => void): Dispose;
observeIdentity(client, emit: (i: RealtimeIdentity | null) => void): Dispose;
observeReconnect(client, emit: (i: RealtimeReconnectInfo) => void): Dispose; // ÉVÉNEMENT : rien de rejoué
observeChannel(client, channel, emit: (payload: unknown) => void): Dispose;
observeChannelData<T>(client, channel, emit: (v: T | null) => void, initial?): Dispose; // dernier gagne
observeChannelStats(client, channel, emit: (s: MessageStats | null) => void): Dispose;
observeAdaptiveChannel(client, base, emit, desiredMs, opts?): AdaptiveChannelBinding;
observeSyslog(client, emit: (entries: unknown[]) => void, opts?): Dispose; // coalescé + anneau 500 + filtre
observeNotices(client, emit: (n: NodefonyNotice) => void): Dispose;
observeNoticeLog(client, emit: (n: NodefonyNotice[]) => void, opts?): Dispose; // anneau 50 + filtre source
adaptiveRebindKey(base, desiredMs, enabled?): string; // les 3 SEULES valeurs qui refont l'abonnement
```

Un écran non-React s'écrit donc en trois lignes, dans n'importe quel framework :

```ts
const live = connectShared({ url: "/api/live/realtime" });
const off = observeChannelData<LiveEvent>(live.socket, "live:events", (e) =>
  setDernier(e),
);
live.start(); // au démontage : off() — surtout PAS live.socket.disconnect()
```

**Événements locaux** : `LOCAL_EVENTS` (`client/realtime/localEvents.ts`) est la source unique des noms `__…__` ; les portes publiques sont `onState`/`onIdentity`/`onStats`/`onNotice`/`onDenied`/`onSubscribed`/`onClosed`/`onReconnect`. Écrire `on("__state__", …)` en clair est refusé par un gate (`tests/clientObserve.test.ts`), gabarits compris — ils avaient déjà divergé.

### 11.2 Les hooks React `nodefony/react`

Bindings React **fins et composables** (un hook = une responsabilité), tous préfixés `useNodefony*` — de **minces enveloppes** sur le socle ci-dessus, sans une règle en propre. `react` est une peerDep **optionnelle** ; aucun JSX dans le Core (provider via `createElement`). Source : `src/client/react/index.ts`.

Le Provider porte le cycle de connexion (`connectShared`) ; les hooks ne gèrent QUE l'abonnement aux canaux (subscribe/unsubscribe ref-comptés + re-subscribe au reconnect — autorité dans le client, §4).

```ts
// Montage (une fois, au shell). `url` = voie SIMPLE (le Provider fabrique et
// connecte la socket partagée) ; `client` = voie AVANCÉE, l'emporte sur `url`,
// et son cycle n'est pas touché.
function NodefonyProvider(props: {
  url?: string;
  client?: NodefonySocket;
  children?: ReactNode;
}): ReactElement;

// Le client brut (échappatoire avancée ; référence stable, pas de re-render) — :67
function useNodefony(): NodefonySocket; // throw hors <NodefonyProvider>

// État de connexion (useSyncExternalStore → re-render au seul changement d'état) — :87
function useNodefonyState(): RealtimeState;

// Identité résolue serveur (welcome) ; null avant 1er welcome — :104
function useNodefonyIdentity(): RealtimeIdentity | null; // { authenticated, roles, userIdentifier, scopes, type }

// S'abonner à un canal : onMessage à chaque message (handler capturé par ref → peut changer
// sans re-bind ; passer `deps` si le canal effectif dépend d'autres valeurs) — :120
// Forme typée : socket du contrat en tête (cf §2), nom contraint, charge déduite.
function useNodefonyChannel<L, K extends EventNames<L>>(
  socket: ChannelSocket<L>,
  channel: K,
  onMessage: (payload: ChannelPayload<L, K>) => void,
  deps?: DependencyList,
): void;
function useNodefonyChannel(
  channel: string,
  onMessage: (payload: unknown) => void,
  deps?: DependencyList,
): void;

// Dernière valeur reçue sur un canal (cas le plus courant : dernière mesure) — :148
function useNodefonyChannelData<L, K extends EventNames<L>>(
  socket: ChannelSocket<L>,
  channel: K,
  initial?: ChannelPayload<L, K> | null,
): ChannelPayload<L, K> | null;
function useNodefonyChannelData<T = unknown>(
  channel: string,
  initial?: T | null,
): T | null;

// Variante cadence adaptative (AIMD) — renvoie la cadence effective (ms) pour un badge.
// Deux formes, comme useNodefonyChannel : (socket, base: K, onMessage: (p: ChannelPayload<L,K>) => void, desiredMs, opts?, deps?)
function useNodefonyAdaptiveChannel(
  base: string,
  onMessage: (p: unknown) => void,
  desiredMs: number,
  opts?: AdaptiveChannelHookOptions,
  deps?: DependencyList,
): number;
// + dernière valeur — forme typée : (socket, base: K, desiredMs, opts?, deps?) → { data: ChannelPayload<L,K> | null; intervalMs }
function useNodefonyAdaptiveChannelData<T = unknown>(
  base: string,
  desiredMs: number,
  opts?: AdaptiveChannelHookOptions,
  deps?: DependencyList,
): { data: T | null; intervalMs: number };

// Stats live d'un canal (débit, série VU-mètre, total ; échantillonné 1×/s) — :253
function useNodefonyChannelStats(channel: string): ChannelStatsSnapshot | null;
//   ChannelStatsSnapshot = { msgCount, lastMessage, rate, series }  (:239)

// Flux syslog prêt à l'emploi : ring borné + filtre sévérité (gère le format coalescé { logs[] }) — :284
function useNodefonySyslog(opts?: {
  max?: number;
  severities?: string[];
  channel?: string;
}): unknown[];
//   défauts : max=500, channel="nodefony:syslog"

// Notices normalisées (snackbar) — monter UNE fois (shell) — :320
function useNodefonyNotifications(
  onNotice: (n: NodefonyNotice) => void,
  deps?: DependencyList,
): void;
// Ring borné des dernières notices, filtrable par source — :345
function useNodefonyNoticeLog(opts?: {
  max?: number;
  sources?: NodefonyNotice["source"][];
}): NodefonyNotice[];

// Réexportés ici aussi (fabriquer un canal cadencé depuis le même subpath) — :31
export { rateChannel, parseRate, isRateChannel };
```

Détails d'implémentation utiles :

- `useNodefonyState` / `useNodefonyIdentity` utilisent `useSyncExternalStore` (snapshot primitif/stable, pas de tearing en mode concurrent). `useNodefonyChannelStats` est en `state`+effet (le snapshot est un objet recréé → la stabilité de réf requise par le store externe ne tiendrait pas).
- `useNodefonyChannel` : le `handler` est capturé via `useRef` → il peut changer à chaque render **sans** re-déclencher l'abonnement ; seuls `client`, `channel` et `deps` re-bindent.
- `useNodefonyAdaptiveChannel` re-bind seulement si `base`, `desiredMs`, `enabled` ou `deps` changent (handler + opts capturés par ref). `AdaptiveChannelHookOptions = Omit<BindAdaptiveOptions, "intervalMs" | "onRate">`.

Exemple consommateur réel (Studio) : `App.tsx` importe `NodefonyProvider` depuis `nodefony/react`, monté `App.tsx#router` au-dessus du shell avec `client={rootStore.realtime}` (client `NodefonySocket.shared`).

### 11.3 Les composables Vue `nodefony/vue`

**Même surface, mêmes noms, mêmes garanties que React** — traduite dans la langue de Vue, pas recopiée. Source : `src/client/vue/index.ts`. Page publiée : `src/nodefony/docs/vue-composables.md`.

```ts
// La politique s'installe en PLUGIN (le vocabulaire de Vue), pas en composant
// enveloppant. `url` = voie simple ; `client` = voie avancée, l'emporte, cycle
// non touché. Sans l'un des deux : refus (le framework ne devine aucune adresse).
app.use(nodefonyVue, { url: "/api/live/realtime" });

useNodefony(): NodefonySocket;                                   // throw hors plugin
useNodefonyState(): Readonly<Ref<RealtimeState>>;
useNodefonyIdentity(): Readonly<Ref<RealtimeIdentity | null>>;
useNodefonyChannel(canal: MaybeRefOrGetter<string>, onMessage): void;
useNodefonyChannelData<T>(canal: MaybeRefOrGetter<string>, initial?): Readonly<Ref<T | null>>;
useNodefonyAdaptiveChannel(base, onMessage, desiredMs, opts?): Readonly<Ref<number>>;
useNodefonyAdaptiveChannelData<T>(base, desiredMs, opts?): { data, intervalMs };
useNodefonyChannelStats(canal): Readonly<Ref<MessageStats | null>>;
useNodefonySnapshot(): Readonly<Ref<SocketSnapshot | null>>;     // aussi ajouté à React
useNodefonySyslog(opts?): Readonly<Ref<unknown[]>>;
useNodefonyNotifications(onNotice): void;
useNodefonyNoticeLog(opts?): Readonly<Ref<NodefonyNotice[]>>;
export const nodefonyClientKey: InjectionKey<NodefonySocket>;    // provide() manuel d'un sous-arbre
```

Trois règles que Vue impose et que React ne montre pas — les rater ne casse rien tout de suite :

1. **Le client est `markRaw`.** Dans un `ref()`/`reactive()`, il serait proxifié : égalités de référence cassées, interception à chaque accès. Une page marche parfaitement avec un client proxifié, jusqu'au jour où une comparaison d'identité échoue.
2. **La libération passe par `onScopeDispose`**, pas `onUnmounted` : seul le premier couvre une portée créée hors composant (`effectScope()`). **Un abonnement qui fuit ne se voit pas à l'écran** — seul le compte des trames `subscribe`/`unsubscribe` le dit (c'est ce que compte `src/tests/clientVue.test.ts`).
3. **Hors portée, le composable LÈVE** au lieu de fuir en silence, et le message nomme le remède.

Les arguments « canal » et « cadence » sont des `MaybeRefOrGetter` : l'abonnement suit la valeur (ancien libéré avant nouveau pris). C'est ce qui remplace, en Vue, la liste `deps` que React doit se faire passer à la main.

### 11.4 Les fonctions d'injection Angular `nodefony/angular`

**Même surface, mêmes noms, mêmes garanties que React et Vue.** Source : `src/client/angular/index.ts`. Page publiée : `src/nodefony/docs/angular-services.md`.

🔴 **AUCUN décorateur Angular n'est publié, et c'est structurel.** Un `@Injectable()` doit être TRANSFORMÉ par le compilateur d'Angular ; une bibliothèque qui en publie doit donc être bâtie par `ng-packagr` (partial compilation + linker) — seconde chaîne de build et couplage aux majeures d'Angular. Non compilé, il marche parfois en dev (si `@angular/compiler` traîne dans la page) et **casse en prod**. La forme retenue est celle qu'Angular emploie pour lui-même (`provideHttpClient`, `takeUntilDestroyed`). ⚠️ Ça ne restreint PAS l'app : ses `@Component`/`@Injectable` sont compilés par `@analogjs/vite-plugin-angular` (qui embarque `@angular/compiler-cli`).

```ts
// La politique s'installe en FOURNISSEUR d'injection (le vocabulaire d'Angular).
// `url` = voie simple ; `client` = voie avancée, l'emporte, cycle non touché.
// Sans l'un des deux : refus IMMÉDIAT, à la composition des providers.
bootstrapApplication(App, { providers: [provideNodefony({ url: "/api/live/realtime" })] });

provideNodefony(opts): EnvironmentProviders;
injectNodefony(): NodefonySocket;                                // throw hors fournisseur
injectNodefonyState(): Signal<RealtimeState>;
injectNodefonyIdentity(): Signal<RealtimeIdentity | null>;
injectNodefonyChannel(canal: Source<string>, onMessage): void;
injectNodefonyChannelData<T>(canal: Source<string>, initial?): Signal<T | null>;
injectNodefonyAdaptiveChannel(base, onMessage, desiredMs, opts?): Signal<number>;
injectNodefonyAdaptiveChannelData<T>(base, desiredMs, opts?): { data, intervalMs };
injectNodefonyChannelStats(canal): Signal<MessageStats | null>;
injectNodefonySnapshot(): Signal<SocketSnapshot | null>;
injectNodefonySyslog(opts?): Signal<unknown[]>;
injectNodefonyNotifications(onNotice): void;
injectNodefonyNoticeLog(opts?): Signal<NodefonyNotice[]>;
export const NODEFONY_CLIENT: InjectionToken<NodefonySocket>;    // fournir une AUTRE socket à un sous-arbre
export type Source<T> = T | (() => T);                           // un Signal EST une fonction
```

Trois règles propres à Angular :

1. **🔴 La connexion s'ouvre HORS ZONE** (`inject(NgZone).runOutsideAngular` dans la fabrique du fournisseur). Avec `zone.js`, une socket ouverte DANS la zone relance une détection de changements **globale à chaque trame** : un canal 10 Hz = 10 détections/s pour toute l'app. Les valeurs passent par des **signals**, justes avec ou sans zone. Le banc le juge sur le moment où le TRANSPORT est fabriqué — c'est lui que `zone.js` remplace.
2. **Refus IMMÉDIAT d'une adresse absente** : `connectShared` est appelé dans `provideNodefony`, pas dans la fabrique paresseuse — sinon l'erreur tomberait au premier rendu d'un composant, loin de sa cause.
3. **Libération par le contexte d'injection** : `DestroyRef` pour une source constante, nettoyage d'`effect` pour une source signal. Une source constante n'alloue **aucun** effect (règle perf : rien « au cas où »).

Banc : `src/tests/clientAngular.test.ts` (11 cas, `// @vitest-environment jsdom` + `import "@angular/compiler"` + `createApplication()`). Un injecteur fabriqué à la main NE SUFFIT PAS : `effect()` y lève `NG0201` faute de planificateur — seule une vraie `ApplicationRef` exerce le chemin réel.

### 11.5 Les liaisons Svelte `nodefony/svelte`

**Même surface, mêmes noms, mêmes garanties que les trois autres.** Source : `src/client/svelte/index.ts`. Page publiée : `src/nodefony/docs/svelte-reactivite.md`.

🔴 **AUCUNE rune n'est publiée, et c'est structurel.** `$state`/`$effect` sont des constructions du COMPILATEUR : elles n'existent que dans un `.svelte`/`.svelte.ts`. Les publier imposerait au consommateur de compiler `node_modules` — ce que le plugin svelte ne fait PAS par défaut — donc condition d'export `svelte` + `svelte-package` + couplage aux versions du compilateur. La liaison passe par **`createSubscriber`** (`svelte/reactivity`, `@since 5.7`), qui rend réactif un objet ORDINAIRE. ⚠️ Ça ne restreint PAS l'app : ses runes sont compilées par `@sveltejs/vite-plugin-svelte`.

```ts
// La politique est une CONFIGURATION DE MODULE : Svelte n'a pas de contexte
// applicatif (`setContext` ne se pose qu'à l'init d'un composant).
configureNodefony({ url: "/api/live/realtime" });   // main.ts, AVANT mount()

nodefony(): NodefonySocket;                                    // throw hors configuration
nodefonyState(): Reactive<RealtimeState>;                      // se lit .current
nodefonyIdentity(): Reactive<RealtimeIdentity | null>;
nodefonyChannel(canal: Source<string>, onMessage): Dispose;    // teardown → $effect
nodefonyChannelData<T>(canal, initial?): Reactive<T | null>;
nodefonyAdaptiveChannel(base, onMessage, desiredMs, opts?): Dispose;
nodefonyAdaptiveChannelData<T>(base, desiredMs, opts?): { data, intervalMs };
nodefonyChannelStats(canal): Reactive<MessageStats | null>;
nodefonySnapshot(): Reactive<SocketSnapshot | null>;
nodefonySyslog(opts?): Reactive<unknown[]>;
nodefonyNotifications(onNotice): Dispose;
nodefonyNoticeLog(opts?): Reactive<NodefonyNotice[]>;
export interface Reactive<T> { readonly current: T }
```

Deux règles propres à Svelte :

1. **🔴 L'abonnement est PARESSEUX — le SEUL écart de comportement des quatre fronts.** Pris au 1ᵉʳ `.current` lu DANS UN EFFET, rendu quand tous les effets lecteurs meurent. Une valeur créée mais jamais affichée ne s'abonne jamais (mesuré : 0 trame `subscribe`). Forme non paresseuse quand l'abonnement doit être pris quoi qu'il arrive : `$effect(() => nodefonyChannel("live:salon", onMsg))`.
2. **Un canal qui change prend `+b` PUIS rend `-a`** — l'inverse de Vue et Angular, qui libèrent d'abord. Aucun trou. C'est l'ordre du système d'effets, pas de la liaison.

Banc : `src/tests/clientSvelte.test.ts` (`@vitest-environment jsdom` + fixtures `.svelte` COMPILÉES, montées puis démontées). ⚠️ `vitest.config.ts` du cœur porte **3 alias EXACTS** (`/^svelte$/`, `/^svelte\/reactivity$/` → `index-client.js`, `/^svelte\/internal\/init-operations$/` → `init-operations.js`) : Svelte publie deux constructions par condition d'export, vitest prend la SERVEUR où `mount()` lève « lifecycle_function_unavailable » — ou, pour `init-operations` (Svelte ≥ 5.60), « invalid_bundler_config » : les opérations DOM ne s'initialisent jamais — et un alias par PRÉFIXE détournerait `svelte/internal/client`, celui qu'importent les fixtures compilées.

**La grappe #54 est CLOSE** : les quatre fronts ont leur liaison, et la table de `vitrinesCommunes.test.ts` l'exige désormais de chacun.

---

## 11 bis. Faire REMONTER les journaux de la page (`nodefony/client`)

Le sens inverse du canal `nodefony:syslog` : la page ÉCRIT dans le journal du pod, pour qu'une erreur
survenue à l'écran et la requête qui l'a précédée se lisent sur la même ligne de temps
(`/nodefony/logs`, `TraceView`, qui recoupent déjà par `requestId`).

```ts
import {
  Syslog,
  installSyslogUplink,
  installErrorCapture,
  installRequestIdProvider,
  withRequestId,
} from "nodefony";

const log = new Syslog({ moduleName: "mon-app" });
installRequestIdProvider(); // branche Pdu.requestIdProvider sur la portée
installErrorCapture({ syslog: log }); // window.error + unhandledrejection
installSyslogUplink({ syslog: log, publisher: client }); // `client` = le NodefonySocket partagé

// Attacher une entrée à une requête CONNUE :
const res = await fetch("/api/commandes");
const rid = res.headers.get("x-request-id") ?? undefined;
withRequestId(rid, () => log.log("commande refusée", "ERROR", "checkout"));
```

Ce qu'il faut savoir avant de l'utiliser :

- **Le serveur doit avoir ouvert le canal** (`realtime.clientLogs.enabled`, défaut `false`) — sinon
  la frame est droppée en silence, sans erreur : le canal n'existe pas.
- **Le canal exige une SESSION** (plancher du namespace plateforme). Une page anonyme ne remonte
  rien — les erreurs d'un écran de connexion, notamment.
- **`withRequestId` vaut le tick SYNCHRONE**, et rien de plus : après un `await`, la portée est
  refermée. Le navigateur n'a pas d'ALS ; « le requestId de la requête précédente » serait FAUX dès
  deux `fetch` concurrents. Hors portée, le `pageId` du lot corrèle les lignes d'un même onglet.
- **L'origine affichée ne se négocie pas** : le pod écrase `moduleName` par `BROWSER_ORIGIN`. Le
  `moduleName` local ne sert qu'au débogage dans la console du navigateur.
- **Sévérité retenue ≤ WARNING** par défaut (`maxSeverity`), lots regroupés (`batchMs`), tampon qui
  perd la plus ancienne entrée et le DIT (`dropped`). Rien n'est alloué tant qu'aucune entrée n'est
  retenue, et un envoi qui échoue est perdu volontairement (un journal n'est pas une file garantie).
- `installSyslogUplink` et `installErrorCapture` rendent chacun leur `dispose()` — à appeler au
  démontage, sauf si le journal vit aussi longtemps que le document.

Pendant serveur, bornes et politique du canal → `nodefony-framework-dev` (`references/realtime.md`,
« Canal MONTANT des journaux navigateur »).

---

## 11 ter. Flux SSE : `observeSse` et ses quatre liaisons

`NodefonySse` (`nodefony/client`) est le client d'un flux `text/event-stream` (API d'`EventSource`

- `method`/`headers`/`body`, sur `fetch`). Côté vue, une seule règle : **ouvrir au montage, FERMER
  au démontage** — un flux oublié est une requête HTTP ouverte que personne ne lit. Elle vit dans le
  socle `observeSse(url, emit, options) → dispose` ; les liaisons n'en sont que l'enveloppe :

```ts
useNodefonySse(url: string | null, options?): SseSnapshot;                          // React
useNodefonySse(url: MaybeRefOrGetter<string | null>, options?): Readonly<Ref<SseSnapshot>>; // Vue
injectNodefonySse(url: Source<string | null>, options?): Signal<SseSnapshot>;      // Angular (HORS zone)
nodefonySse(url: Source<string | null>, options?): Reactive<SseSnapshot>;          // Svelte (paresseux)
// SseSnapshot = { readyState: 0|1|2, lastEvent: ISseEvent | null, error: boolean }
// options = NodefonySseOptions + events (défaut ["message"]) + onEvent (CHAQUE événement)
```

- **Un flux n'est PAS partagé** (≠ socket) : c'est la réponse à UNE requête, chaque composant ouvre le sien.
- **Accumuler dans `onEvent`**, jamais à partir de `lastEvent` : React regroupe les rendus d'un tour, des événements seraient perdus.
- `url === null` suspend l'écoute sans démonter. React ne rouvre que si l'adresse ou `events` changent (`sseRebindKey`) — un `onEvent` neuf à chaque rendu ne coupe rien.
- `CLOSED` + `error` = le serveur a REFUSÉ (401/403/autre type) et le client abandonne ; `CONNECTING` + `error` = reconnexion avec `Last-Event-ID`.
- Svelte : ouverture au premier `.current` lu dans un effet. Pour suspendre, recréer la valeur dans un `$derived` (`nodefonySse(listening ? URL : null, …)`) : l'ancienne n'est plus lue, son flux se ferme.

**Ce que la socket dit d'elle-même** : `socketSnapshot()` (instantané, zéro trame) +
`describeSocket(snapshot)` (lignes `{ label, value, hint }`) — source UNIQUE du tableau de la
console du navigateur ET des vignettes de diagnostic. Ne jamais recopier ces libellés dans une page.
Côté serveur (contrat jumeau) : `this.renderSse()` → skill `nodefony-framework-dev`.

## 12. Gotchas

- **`on` ≠ `subscribe`** : `on(channel, h)` reçoit, `subscribe(channel)` demande au serveur. Il faut les DEUX (les hooks `useNodefonyChannel*` font les deux pour toi).
- **Une écriture du pont porte TOUJOURS sa clé d'idempotence** : la socket la pose (`createIdempotencyKey`) ; un client HTTP qui se replie après un échec socket REPREND la même (`options.idempotencyKey`), sinon le repli double l'effet.
- **`request("/x")` rend `-32601`** : un chemin s'appelle par `get`/`post`/…, `request` ne vise qu'une action RPC par son nom.
- **Réponse mémorisée ≠ replay d'un `render` manuel** (côté serveur idempotence) : la valeur rejouée est la valeur RETOURNÉE par l'action.
- **`onNotice`/`useNodefonyNotifications` : monter une seule fois** (shell) sinon toasts dupliqués.
- **Canaux d'événements ≠ cadence adaptative** : ne JAMAIS `adaptiveChannel`/`useNodefonyAdaptiveChannel*` sur syslog/frames (chaque item compte) — réservé aux canaux d'ÉTAT latest-wins.
- **Pas de buffering offline** : une frame émise hors connexion est droppée (`NodefonySocket.ts#NodefonySocket.adaptiveChannel`).
- **`disconnect()` ≠ perte réseau** : volontaire → identité `null` (login) + requêtes en vol rejetées ; perte réseau → identité conservée + reco (selon close code, §3).
- **Close code fatal (1008=401/403, 4004…) ne relance pas la reco** → état `error` ; l'app doit corriger (login) puis `connect()`/`retryNow()`.
