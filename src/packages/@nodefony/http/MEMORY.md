---
name: http-module-memory
description: "@nodefony/http — serveurs, contextes, WS, pipeline, requestId, bugs corrigés — notes IA"
metadata:
  type: project
---

# @nodefony/http MEMORY

## Docs liées

- [`CLAUDE.md`](./CLAUDE.md) — instructions module (rôle, décisions figées, interdits)
- [`../framework/MEMORY.md`](../framework/MEMORY.md) — Router/Controller/Resolver (consommateur)
- [`../../../modules/test/MEMORY.md`](../../../modules/test/MEMORY.md) — routes d'intégration HTTP/WS
- Core : [`../../../nodefony/MEMORY.md`](../../../nodefony/MEMORY.md) (Service/Container) | [`../../../nodefony/src/kernel/MEMORY.md`](../../../nodefony/src/kernel/MEMORY.md) (Kernel/Module) | [`../../../nodefony/src/kernel/injector/MEMORY.md`](../../../nodefony/src/kernel/injector/MEMORY.md) (DI)

## Purpose

Module Nodefony : tous les serveurs (HTTP/HTTPS/HTTP2/WS/WSS) + contextes. Différenciateur : HTTP et WS dans le même pipeline Controller.

## Contre-pression WS SORTANTE (serveur → client) — RÈGLE UNIQUE du dépôt

Décision PURE au cœur : `nodefony` `realtime/backpressure.ts` → `decideBackpressure(level, bound,
policy, closeAfter, balance)` + `nextDropBalance(verdict, balance)` (0 alloc). Appelée par
`decideSend` ici (ferme `1013`), par `NodefonySocket` côté navigateur (ferme `4007`,
`BACKPRESSURE_CLOSE_CODE` — le navigateur refuse `1013`) et par la borne entrante ci-dessous.
`src/context/websocket/wsBackpressure.ts` → `decideSend(ws, max, policy, closeAfterDrops)` :
porte l'état (`_nfDrops`/`_nfDropStreak` sur `IBackpressureTarget`, sans conversion) et le geste.
**Exportée par l'index** : `@nodefony/realtime` l'applique sur le transport de chaque
connexion realtime au lieu d'en tenir une copie (les deux avaient divergé : 4 Mio ici,
1 Mio là-bas). Cible typée structurellement (`IBackpressureTarget`) → realtime n'importe
pas `ws`.

- `maxBackpressure` (4 Mio) : `ws.bufferedAmount` au-delà → la frame est **jetée**.
- `backpressurePolicy` (`drop`|`close`) : `close` ferme dès le 1ᵉʳ dépassement.
- `backpressureCloseAfterDrops` (1000) : **solde** de refus (+1 refus / −1 envoi) au-delà
  duquel on ferme en `1013`. `0` = ne jamais fermer.

🔴 **Ne PAS remplacer par un second seuil d'octets** : jeter empêche la file de croître,
elle plafonne donc au seuil de drop et n'atteint jamais un seuil supérieur. Mesuré sur
socket réelle : 4000 frames poussées à un client qui ne lit pas → 3 servies, aucune
fermeture. Le solde a été préféré à une « série consécutive » parce que la file OSCILLE
autour du seuil (refus, drainage partiel, envoi) — une remise à zéro empêchait toute
fermeture.

⚠️ **DEUX serveurs, DEUX sections de config** : `websocket` (ws://5151) et
`websocketSecure` (wss://5152). Régler l'un ne règle pas l'autre, et rien ne le signale.

Compteurs sur la socket : `_nfDrops` (cumul, sonde) · `_nfDropStreak` (solde courant).
Tests : `unit/wsBackpressure.test.ts` (16) · realtime `unit/backpressureConfig.test.ts` (7)
· banc réel `ws-backpressure-e2e.mjs` (skill `nodefony-load-test`).

## Borne de débit WS ENTRANTE (client → serveur)

`src/context/websocket/wsFrameRate.ts` → `admitFrame(win, now, bound, closeAfter)` = même règle
sur le NOMBRE de trames de la fenêtre (1 s). Appelée en TÊTE de `WebsocketContext.handleMessage`,
AVANT `toString`/journal/routage/codec. Config `websocket*` : `maxFramesPerSecond` (0 = coupé,
défaut de toute la série 10 — l'activer par défaut = rupture → 11.0) et
`frameRateCloseAfterRejects` (1000) → close `1008`. Borne 0 = un test, ni horloge ni alloc ;
fenêtre `context.frameRate` créée à la 1ʳᵉ trame borne activée. Cumul du PROCESSUS
`frameRateRejectedTotal()` (module-level : aucun hub ne voit une trame écartée) → relayé par
`RealtimeHub.probe()` (nom figé ADR-0021 §S9). Tests : `unit/wsFrameRate.test.ts`.

## Store de session en PANNE — la requête répond, jamais elle ne pend

`#doSend` sauve la session **avant** `writeHead()` : une exception qui remonte de là laisse la
socket ouverte — ni 500, ni 503, le client attend son propre délai et rien ne nomme la cause.
C'est le mode de défaillance d'une app déployée **sans ses migrations** (`session.store: "auto"`
retombe sur sqlite dès que l'ORM est chargé). `describeSessionStoreFailure`
(`src/session/sessionStoreFailure.ts`) compose la conduite : **500** + journal `CRITIC` nommant la
cause ET le remède (`orm:migrate`) ; le corps servi ne divulgue pas le moteur. `end()` fait de
même, mais journalise seulement — ses en-têtes sont déjà décidés.

**500 et pas 200** : une session non persistée est une DÉGRADATION, pas une indisponibilité
passagère — servir 200 laisserait croire que la connexion a été retenue.
La reconnaissance « table absente » couvre les trois dialectes (aucun code d'erreur commun :
`no such table` / `does not exist` / `doesn't exist`). Preuve bout-en-bout :
`tests/integration/session-store-down.test.ts` (route `/nodefony/test/session-rt/broken-store`).

## Ports — repli automatique (`servers.portPolicy`)

- **Les ports NE sont PAS dans le Zod de ce module** : ils vivent dans la config d'APP (core `config/schema.ts` → `servers.http.port` 5151 / `servers.https.port` 5152, défauts `config/defaults.ts`). Ce module ne fait que les LIRE (`kernel.options.servers`).
- **`servers.portPolicy: "auto" | "strict"`** — que faire si le port désiré est occupé. Défaut **`auto` en `development`**, **`strict` en `production` ET `test`** (`resolvePortPolicy`, porté par le CŒUR et réexporté par `portBinder` — `doctor` juge un port tenu par la même règle). Prod : le port est un CONTRAT (service k8s/ingress/sonde) → glisser en silence = pod « sain » injoignable. Test : un port pris = un serveur resté debout → le banc doit s'arrêter, pas viser le serveur du voisin. `servers.portRetryAttempts` (défaut 20) borne le repli.
- **`src/servers/portBinder.ts`** = source unique. `bindWithFallback(server, host, plan, probe?, sharedListener?)` retente **au `listen()`** sur `EADDRINUSE` (le listen est atomique). Seule sonde préalable : `detectPortConflict`, sur le port DÉSIRÉ uniquement — le conflit que le noyau ne signale pas (un tiers sur la boucle locale quand on écoute `0.0.0.0`). 🔴 **Sautée dans un worker `node:cluster`** (`sharedListener = cluster.isWorker`) : le maître y partage le port, le voisin qui répond est un frère — sans l'exception, `cluster -w N` ne gardait qu'UN worker, les autres bouclaient en relance sur « port déjà servi ». `buildBindPlan(which, servers, env)` compose le plan et **réserve le port des AUTRES serveurs** (http, https, h2c actif) (sinon HTTP, chassé de 5151, volerait 5152 à HTTPS). Deux serveurs qui se disputent le même départ se démêlent seuls (le bind atomique arbitre).
- ⚠️ **Le handler `error` DURABLE se pose APRÈS le bind** (`attachErrorHandler`) : attaché avant, il voyait passer les `EADDRINUSE` de repli et terminait le kernel en croyant à une panne. `reportBindError` garde le contrat FATAL (log CRITIC + `terminate(1)`) quand le bind échoue pour de bon.
- **Tout décalage est ANNONCÉ** (WARNING `Port X déjà occupé → écoute sur Y`) — pas de dégradation silencieuse.
- **Publication des ports effectifs** : `initServers()` → `publishRuntimePorts()` → `writeRuntimeState()` (core) → `node_modules/.cache/nodefony/runtime.json`. **Dev/test seulement** (en prod le port ne glisse pas, et l'image peut être en lecture seule). C'est le canal SANS lequel `status`/`stop`/readiness `--detach` resteraient aveugles (ils sondaient `[5151,5152]` en dur). Cf core `devProcess.ts`.
- Les serveurs **WS n'ont pas de port propre** (adossés à http/https) et relisent `server.address()` → ils suivent le repli sans rien faire.
- Banc : `tests/unit/portBinder.test.ts` (22, sur de VRAIES sockets — un mock de `listen` ne prouverait rien du comportement du noyau).

## Config Zod — config.ts source de vérité

`nodefony/config/{config.ts, defineModuleConfig.ts}` + interface `interfaces/IHttpConfig.ts`. Convention [[feedback_config_validation_zod]].

- **`config.ts` = `httpConfigSchema.parse({})`** (dérivé, plus de défauts à la main). **PAS de freeze** (≠ redis) : les services mutent `module.options` (`upload.uploadDir`, cert `serialNumber`).
- **Validation au boot** : `index.ts` `onKernelRegister` → `defineHttpConfig(this.options, this.kernel)` → **ré-assigne `this.options`** (sûr : `onRegister` AVANT instanciation `@services` à `onBoot`). Lève une `BootConfigurationError` `[@nodefony/http] configuration invalide — chemin : message` (via `parseModuleConfig`) si invalide.
- **strict (refus) vs loose (passthrough)** — décision clé, et **jamais `z.object`** : sections transmises à une **lib tierce** (`http`/`https`/`websocket(s)`/`queryString`/`statics.*.options`) = **`z.looseObject`** (sinon Zod stripperait une option lib légitime — ex. `http.insecureHTTPParser`). Sections **notre code** (`securityHeaders`/`certificates`/`session`/`upload`/`rateLimit`/`http2` — chaque clé lue par `http2ServerLimits` ou `http2ConnectionPolicy`, aucune transmise à Node — + la **RACINE**, qui porte `trustProxy`) = **`z.strictObject`** : une clé inconnue INTERROMPT le boot en la nommant. `z.object` RETIRAIT la clé en silence — `trustProxi` acceptée, défaut appliqué, personne prévenu. Le refus passe par `parseModuleConfig` (cœur) → `BootConfigurationError`, fatale en dev comme en prod ; une `Error` nue serait absorbée par le fail-soft.
- **Schéma PUR** (pas de deref kernel/env) → `defineHttpConfig` injecte les défauts kernel APRÈS parse : `upload.uploadDir` vide ← `kernel.tmpDir` (sinon `/tmp`) ; `certificates.selfSigned.attrs` vide ← `commonName=kernel.domain`.
- **Piège Zod 4** : `.default(() => sub.parse({}))` par section (un `.default({})` plat ne ré-applique PAS les sous-défauts).
- **Métadonnées de champ** (`.meta()` NATIF zod, typé `IConfigFieldMeta` du core via augmentation `GlobalMeta`) : flags `reserved`/`runtimeMutable`/`kernelDerived`/`secret` écrits dans le global registry Zod → recopiés par `httpConfigJsonSchema()` (`z.toJSONSchema`) pour Studio/doc. Posés : `http3`=reserved, `headerServer`=runtimeMutable, `uploadDir`+`selfSigned.attrs`=kernelDerived. ⚠️ poser le `.meta()` sur le **nœud final** présent dans `.shape` (sinon non lu : http3 a fallu wrapper le `.default()` racine).
- **Clés RETIRÉES** (mortes, 0 usage repo-wide, accord user) : `sockjs`, `requestClient`, `session.memcached`, `http2.enablePush`. `memcached` retiré de `dependencies` + rolldown `external`. `zod` ajouté en peerDep + rolldown `external`.
- **`statics.enabled`** (défaut true, `6f82669`) : `false` = serveur statique intégré OFF (0 montage config-driven `web`/`assets`, 0 listener) pour la prod cloud-native (nginx/CDN sert). server-static lit `enabled` PUIS le `delete` AVANT le `for...in` (sinon traité comme racine statique → `.path` sur booléen — même contrat que `defaultOptions`). Ne gate PAS les `addMount()` programmatiques (frontend prod Vite). ⚠️ Le `delete this.options.{enabled,defaultOptions}` EXIGE la config NON gelée (raison #1 du non-freeze).
- Tests : `tests/unit/httpConfig.test.ts` (25, vitest). Exports publics : `httpConfigSchema`, `defineHttpConfig`, `httpConfigJsonSchema`, `meta`, types `IHttpConfig`/`IHttpConfigInput` (préfixe `I` — un seul nom par type, republié par `nodefony/interfaces/IHttpConfig.ts` ; jamais d'alias, qui en publierait deux).

## Core Components

<!-- prettier-ignore -->
| Classe | Fichier | Rôle |
| --- | --- | --- |
| `Http` | `index.ts` | Module racine. `@services([HttpKernel, Certificate, SessionsService, StaticServer, HttpServer, HttpsServer, WebsocketServer, WebsocketSecureServer, UploadService])` |
| `HttpKernel` | `service/http-kernel.ts` | Orchestrateur. `handle()` → pipeline HTTP. `onWebsocketUpgrade(req, admission)` → pipeline WS AVANT le 101 (#596). `prepareFrontController()` → route + zone (sans instance, HTTP) ; `handleFrontController()` = prepare + `newController` (WS, avant l'acceptation). `onError()` → avant acceptation : statut HTTP (`refuseHandshake`) ; après : 1002/1011 WS |
| `Context` | `src/context/Context.ts` | Base extends `Service`. Props: `type`, `scheme`, `alpnProtocol`, `serverType`, `request`, `response`, `method`, `webSocketState`, `metaData`, `session`, `cookies`, `resolver`, **`requestId`** |
| `HttpContext` | `src/context/http/HttpContext.ts` | Extends Context. Honor `X-Request-Id` header entrant. Pipeline HTTP/HTTPS/HTTP2. |
| `WebsocketContext` | `src/context/websocket/WebsocketContext.ts` | Extends Context. Honor `X-Request-Id` header entrant. Props extra: `acceptedProtocol`, `connection` (Ws), `wsUrl`, `rejected`. Override `request` → `WsIncomingMessage` |
| `IWebsocketConnectionState` | `interfaces/IContext.ts` | Interface VIDE, à AUGMENTER (`declare module "@nodefony/http"`) par un module qui attache un état à la connexion — `WebsocketContext` la reçoit par fusion de déclarations (classe locale + `export { WebsocketContext as default }`, TS2652 sinon). Champs OPTIONNELS. Réalisé par realtime (`__nfRealtime`). |
| `isWebsocketContext` | `src/context/websocket/isWebsocketContext.ts` | Garde `ContextType → WebsocketContext` par `type === "websocket"`, jamais `instanceof` (deux copies installées). Un faux contexte de test déclare `type`. |
| `protocolNameOf` / `alpnProtocolOf` | `src/context/transport.ts` | Règles UNIQUES du vocabulaire du transport. `type` (`http`|`websocket`, OTel `network.protocol.name`) ← identité du serveur ; `alpnProtocol` (`http/1.1`|`h2`|`h2c`, IANA ALPN) CONSTATÉ sur la requête (`httpVersionMajor`, puis `Http2Session.alpnProtocol`), jamais déduit du serveur. Unions OUVERTES. |
| `HttpResponse` | `src/context/http/Response.ts` | Réserve d'en-têtes (liste plate, noms en minuscules) remise en UN `writeHead(statut, liste)` — cf « Réserve d'en-têtes ». `writeHead()` : sanitize statusMessage ASCII + `x-request-id`/`traceparent`. `setBody()`, `setLength()`, `redirect()`. |
| `WebsocketResponse` | `src/context/websocket/Response.ts` | `connection` assigné dans constructeur. API: `send()`, `broadcast()` (sockets de la même route : `context.broadcastGroup.peers`), `close(code, msg)` |
| `HttpError` | `src/errors/httpError.ts` | Extends `nodefonyError`. Props: `controller`, `action`, `jsonResponse` — extraits de `context.resolver`, typé `IRouteResolver` (contrat de http, évite l'import circulaire avec `@nodefony/framework`) |

## Certificates TLS — service + CLI

`service/certificates.ts` = fourniture du cert HTTPS/WSS. **Génération = DEV** (mkcert>auto-signé) ;
**prod = `explicit`** (cert fourni, sinon WARNING fort — Nodefony ≠ CA de prod). **0 dépendance
crypto tierce** : `service/x509.ts` encode le TBSCertificate en DER (RFC 5280) + `crypto.sign` ;
lecture par `X509Certificate`. node-forge RETIRÉ (GHSA-86w9-cpqp-85rv, aucun correctif → `npm audit`
rouge chez tout installeur). Ne pas le réintroduire.

- **Stratégies** (`certificates.strategy`) : `auto` (défaut : mkcert si dispo en dev → CA trustée HMR,
  sinon `selfsigned`) | `mkcert` | `selfsigned` | `explicit` (`key`/`cert`/`ca` fournis).
- **Confiance SORTANTE en dev** : CA générée/relue → `addDefaultCaCertificate` (`tls.setDefaultCACertificates`,
  capacité CONSTATÉE, Node ≥ 24.5, sinon WARNING + `NODE_EXTRA_CA_CERTS=<caPath>`). Rend joignable un
  service qui sert le cert de l'app (Keycloak, auto-vérif MCP) depuis `nodefony development` nu. Jamais
  en prod ni pour `explicit`. Le gate séquentiel `onBoot` (http avant security) la pose AVANT la sonde OIDC.
- **Confiance SORTANTE déclarée** : `certificates.extraCaFiles` (PEM, relatif à `kernel.path`, chaîne
  découpée certificat par certificat) → `trustOutboundAuthorities` dans `Http.onKernelRegister`, avant
  tout service. La CA de DEV n'y passe pas (le service certificates la pose, console comprise).
  Fichier illisible / sans certificat / Node sans `setDefaultCACertificates` → `BootConfigurationError`
  (78), jamais un WARNING. Exception UNIQUE : la CA de dev (`developmentAuthorityPath()`, cwd) déclarée
  mais ABSENTE en `development` → ignorée + INFO, rien n'est fabriqué à l'enregistrement. Le refus nomme
  `NF_TLS_CA_FILE` si sa valeur résout au même fichier (constaté, pas supposé).
- **Conformité auto-signé** : SHA-256 (jamais SHA-1 ; `allowedHash` ramène toute valeur hors contrat
  à SHA-256), serial **`crypto.randomBytes(16)`** 128 bits (RFC 5280 §4.1.2.2, ≠ `01` fixe),
  privkey **0600** + dossier 0700, `notBefore` backdaté (`backdateMinutes`), **SKI** (RFC 5280 §4.2.1.2),
  SAN = vérité d'hôte (RFC 9525 ; CN ignoré). IP littérale → `iPAddress` jamais `dNSName`. Sujet vide
  → SAN **critique** (RFC 5280 §4.2.1.6). Clé privée PEM **PKCS#1**, publique **SPKI**.
- **x509.ts gotchas** : `X509Certificate.signatureAlgorithmOid` absent du plancher Node 24 → OID lu
  dans le DER (`signatureAlgorithmOid(raw)`) ; `subject` vaut `undefined` si sujet vide ; `serialNumber`
  rendu SANS l'octet de signe (0x00 de tête) ; criticité d'extension non exposée par Node → assert sur
  les octets DER (test). Attribut de sujet inconnu → erreur qui le NOMME.
- **SAN** : `certificates.san {dns,ip}` ; vide = dérivé kernel (`localhost`+`domain`, `0.0.0.0` exclu).
  Banc reverse-proxy : `nodefony.config.ts` met `nodefony.com` quand `NF_BIND_ALL`.
- **Reload** : `isCertAdequate` régénère si expiré / SHA-1 / SAN incomplet.
- **Déclenchement** : auto au boot (`init`→`onBoot`→`generateServerCertificates`, idempotent) **+**
  commande CLI. `generateServerCertificates()` appelle `setFiles()` en tête (auto-suffisant).
- **`describe()`** : résumé introspectable (CLI + futur endpoint Studio, source unique).
- ⚠️ `extend(true, {}, defaultOptions, …)` (cible `{}`) — sinon mute la constante partagée.

### Commande CLI

`nodefony http:certificates [--force] [--json]` (`command/certificatesCommand.ts`, `kernelEvent:"onBoot"`

- `lifetime:oneshot` → ne démarre pas les serveurs) : (re)génère + imprime `describe()`. Réutilise le
  service enregistré (`getModules().http.get("certificates")`). Aucune PKI à intermédiaire ni
  certificat client : rien ne les consomme (pas d'authentificateur mTLS).

`nodefony proxy:generate <nginx|haproxy> [-o file] [-b host] [-l port] [--reencrypt]`
(`command/proxyGenerateCommand.ts` + générateurs PURS `src/proxy/generateProxyConfig.ts`) : DÉRIVE la
conf reverse-proxy de l'introspection (domaines=`trustedHosts` sans IP, ports `servers.{http,https}`,
statiques = `server-static.servers` racines + `collectAssetSources` (montages ET bundles front déclarés — MÊME liste qu'`assets:publish`), trustProxy). **nginx** résout le
**trou statiques multi-modules** : N `public/` servis à `/` → **chaîne `try_files`** via locations
nommées (`root d0`→`@r1`→…→`@nodefony`), fallback backend ; mounts préfixés → `location { alias }`.
Cache d'un montage : liste `IMMUTABLE_ASSETS_FILE` lue dans le dossier BÂTI (`readImmutableList`, valable aussi sous `--assets-root`) → `map $uri $nf_static_cache_control` (bloc `http`, `IMMUTABLE_CACHE_CONTROL` pour un listé, `public, max-age=3600` sinon) + `gzip_static on` ; montage sans liste → `expires 1h`, RIEN de figé (jamais deviné au dossier `assets/`). Nom hors `NGINX_SAFE_PATH` → écarté (anti-injection). Table : seau ≥ 256, 4 clés/seau, 8 cases/clé (sinon nginx avertit à chaque démarrage, mesuré). `.br` non servis (`ngx_brotli` absent de nginx officiel). Banc RÉEL : `reverse-proxy.test.ts` « nginx RÉEL sur la configuration GÉNÉRÉE » (`vitest.proxy.config.ts`).
**haproxy** = proxy + Forwarded RFC 7239 (ne sert pas de fichiers) ; `--reencrypt` = backend HTTPS
`verify required`+`verifyhost`+`sni`. Edge écrase XFF (`$remote_addr`). Tests : `generateProxyConfig.test.ts` (12).
⚠️ `proxy:generate` boote à `kernelEvent: onReady` (mounts natifs posés à onReady) + appelle `staticSvc.mountModulePublics()` (idempotent, anti-race ordre listeners) ; kernel console = modules PROD (pas `policy:"dev"` → pas de `/test/` en prod = correct).

## Proxy inverse (`reverse-proxy`)

- Service `ReverseProxy` (`service/reverse-proxy.ts`), résolu PAR NOM par les modules (`container.get("reverse-proxy")`). Sources : config `proxy.mounts` (lue au ctor) + `mount(prefix, IProxyMountOptions)` / `unmount(prefix)`. `mounts: IMountRecord[] | null` trié préfixe le PLUS LONG d'abord ; `null` = 1 lecture de champ par requête/upgrade.
- Règles UNIQUES `src/proxy/rules.ts` (config ET `mount()`) : `/` refusé, `/nodefony/` réservé, `/_vite/` réservé aux modules, cible = origine http(s) NUE (`parseProxyOrigin`), `secure:false` seulement vers `isLoopbackHostname` (cœur), méthodes/en-têtes = tokens RFC 9110, `host` non retirable, `timeoutMs` entier > 0. `isAmbiguousPath` (`..`, `.`, `\`, `%2e/%2f/%5c/%00/%25`) → 400. `websocketHandshakeProblem` (RFC 6455 §4.2.1).
- HTTP : `HttpKernel.routeHttpRequest` → `reverseProxy.forward(req, res, scheme)` AVANT `router.resolve`, si `validDomain || !domainCheck`. ⚠️ Un montage est servi AVANT pare-feu, CSRF, en-têtes APPLICATIFS (CSP/Referrer/COOP — voulu : le nonce casserait l'amont) : surface publique, l'amont porte sa politique. En-têtes de TRANSPORT (Server/nosniff/XFO/HSTS) et CORS recopiés sur la réponse Node AVANT le relais (`HttpResponse.commitHeaders`, seulement si un montage couvre l'URL), puis fusionnés par `writeHead` sauf si l'amont les fixe ; rate-limit HTTP appliqué (avant `handle`).
- WS : serveurs `ws` en `noServer` ; `attachUpgradeDispatch` (`src/servers/upgradeDispatch.ts`) = UNIQUE écouteur `upgrade` → `reverseProxy.handleUpgrade` → `HttpKernel.websocketUpgradeRefusal(req)` (refus HTTP AVANT 101, RFC 6455 §4.2.2 : `404` aucune route `WEBSOCKET` pour le chemin via `IRequestRouter.servesWebsocket` — SUR-ENSEMBLE de `resolve`, hôte/protocole/exigences sont jugés ensuite par `admit`, toujours AVANT le 101 —, `400` URL inanalysable, `429` si le refus dépasse le `rateLimiter` (un refus COMPTE ; un admis est compté une seule fois, après 101), `503` routeur pas posé), `websocketHandshakeProblem` (`400` forme, règle du proxy, 0 alloc), puis `admit` = `HttpKernel.onWebsocketUpgrade(req, admission, type)` : le pipeline DÉCIDE (quotas 429 → hôte 421 → origine 403 → controller → session → pare-feu 401/403 → `authorizeAction` 403) et SEUL `admission.accept()` appelle `wss.handleUpgrade` (101) ; `admission.refuse(status, headers)` = `refuseUpgrade` (en-têtes validés par `node:http`, `Connection`/`Content-Length` réservés). `UpgradeAdmission` (classe) : 1 alloc/handshake + écouteur `error` de la fenêtre d'attente — sans lui un `ECONNRESET` pendant la décision = `Unhandled 'error'` = crash ; `accept()` rend `null` si le socket meurt (jamais de promesse pendante → scope libéré). Un seul verdict : le premier. URL d'upgrade = `parseWebsocketUrl` (`src/context/websocket/websocketUrl.ts`), seule construction (contexte + refus). Montage dont la cible rend `undefined` (amont pas prêt) → `503` (+`Retry-After: 1` en HTTP), jamais laissé filer au routage (contrôles `ws` intacts). Détaché au `close` du serveur WS. Upgrade relayé : 421 (Host hors `trustedHosts` si `domainCheck`) → 400 (chemin/handshake) → 403 (`HttpKernel.isWebsocketOriginAllowed`, règle extraite de `checkWebsocketOrigin`) → 503 (`mount.tunnels >= maxSockets`, tunnels hors pool, décrément au `close` du socket client) → 429 (`HttpKernel.websocketQuotaRefusal` = règle UNIQUE des quotas WS, aussi appelée par `onWebsocketUpgrade` qui refuse en `429` HTTP avant le 101 ; place rendue au `close` de `req.socket`). Délai `timeoutMs` jusqu'au 101 (504), puis `upSocket.setTimeout(0)`.
- `src/proxy/forward.ts` : en-têtes de connexion jamais relayés (RFC 9110 §7.6.1, interdits h2 §8.2.2) ; `Forwarded`/`X-Forwarded-*`/`X-Real-IP` gardés SEULEMENT si pair `trustProxy`, sinon recommencés ; `Via` posé requête+réponse, pseudonyme `nodefony-<8 hex>` par processus → boucle = 508, ou `MAX_VIA_HOPS` (10) sauts ; TE autre que `chunked` seul → 501 (`bodyFramingOf` = `unsupported`) ; `Forwarded` d'un pair fiable PROLONGÉ (`for=;proto=;host=`, jamais créé) ; `X-Forwarded-Prefix` d'un pair fiable + préfixe du montage ; `Expect` retiré (Node a répondu 100) ; cadrage corps `bodyFramingOf` (TE l'emporte, CL retiré ; h2 sans fin à la tête = chunked) ; `stripPrefix` → `Location` ramené sous le préfixe + `X-Forwarded-Prefix`.
- Transport : pool `http(s).Agent` DÉDIÉ par montage (keepAlive, `maxSockets`, lifo) — JAMAIS l'agent global (suit `HTTP_PROXY` sous `NODE_USE_ENV_PROXY`) ; détruit à `unmount`/`onTerminate` ; après `closeAll` (`#closing`), relais en vol sur `agent:false`. `connectTimeoutMs` (504) distinct de `timeoutMs` (inactivité, 504) ; amont KO 502 ; `writeHead` qui lève → 502 ; amont coupé en plein corps → `answer.once("close")` + `!complete` → `out.destroy()` (sans écouteur `error` : Node n'émet pas l'« aborted » d'un `IncomingMessage` sans écouteur — vérifié à l'exécution). Upgrade : `agent:false`, refus amont recadré (`Connection: close`, ni TE ni CL recopiés), `setKeepAlive` sur le tunnel.
- Consommateur : `@nodefony/frontend` en dev (`/_vite/<famille>/` → Vite local, WS HMR, GET/HEAD, sans `cookie`/`authorization`). Tests : `unit/reverseProxy.test.ts` (réseau réel h1/h2/WS), `unit/proxyConfig.test.ts`, `http/vite-relay.test.ts` (serveur réel).

## gRPC — sous-chemin `@nodefony/http/grpc` (ADR-0026, expérimental)

- Point d'entrée principal : ni Connect ni protobuf, même en type (D12) ; gate `scripts/release/peers.mjs` + `dts-deps.mjs`. Connect/protobuf = pairs FACULTATIFS de http.
- `GrpcEndpoint<S>` (`nodefony/grpc/GrpcEndpoint.ts`) : possède `connectNodeAdapter`, construit au 1er `serve` depuis `options.grpc` (`{grpc,grpcWeb,connect}`, booléens, ≥ 1 vrai). `serve(context, target)` : garde « déjà répondu » 500 → `resolveStreamTarget` → chemin UNAIRE (ou inconnu) : délai de réponse GARDÉ, `context.sended = true` ; chemin en FLUX (`#streamingPaths`) : `disarmResponseTimeout` puis `openStreamLifecycle({foreignWriter:true, stallTimeout: STREAM_STALL_TIMEOUT_MS, maxDuration:false})` (429 avant toute écriture → 14 ; promesse SEULEMENT si une session est à sauver — `serveGrpc` la rend au résolveur ; cycle né fermé → rien remis) → case synchrone `#pendingTarget` lue par `contextValues` (appelé SYNCHRONE par l'adaptateur, avant toute attente) → appel gardé : levée synchrone (sans `Host`) → `sended=false` + 400 au pipeline. 0 promesse, 0 écouteur par appel.
- Inscription PAR MÉTHODE `router.rpc(m, impl)` SANS options : une option rallume gRPC/gRPC-Web coupés (connect-es#1835). Gardes `isUnary/isServerStreaming/…` (DescMethod n'est PAS une union discriminée). `perCall:false` → méthodes de la 1re cible liées une fois ; `true` (`@Scope("request")`) → enveloppe qui relit `ctx.values.target`.
- `jsonOptions.registry` = fichier du contrat + imports transitifs : sans lui `Any` en JSON → `INVALID_ARGUMENT` (binaire OK).
- `GrpcCall` = LE `ContextValues` (classe, champs déclarés) : 7 ns / 48 o vs `createContextValues` 24-30 ns / 224 o (A/B médiane 7) ; clés de tiers déléguées à un `createContextValues()` paresseux.
- `hasAbort(ctx)` : garde de type (`HandlerContextController` non exporté par Connect).
- En-têtes du pipeline (D6) : `#hand` appelle `response.commitHeaders(content-type de la requête ?? "application/proto")` AVANT l'adaptateur → transport, CORS/`Vary`, politique (courte : type non-document), cookie, `X-Request-Id`/`traceparent` posés en natif ; Node fusionne au `writeHead` de Connect (Connect gagne nom par nom). ~2,2 µs/appel (10 `setHeader` natifs). `commitHeaders` recopie aussi la corrélation (`putCorrelationHeaders`, UNE implémentation pour les deux `writeHead` + statique + relais).
- Interruption par le serveur = UNE raison sur `GrpcCall` (`#reason`, la 1re gagne) : `expire()` → 4, `revoke()` → 16, `shutdown()` → 14 (`IRpcCall`). Réponse unique (unaire, flux client) : `attach`/`settlePending` → rejet. Flux serveur/bidi : `FirstMessageTranslator.next` lit `call.interruption` AVANT chaque message → rejet + `source.return()` en fond (`finally` du gestionnaire) ; `follow(ctx)` abaisse le signal. Gestionnaire sourd qui produit : au plus le message en vol après. Source qui ÉCOUTE puis rend la main (`done`) après l'interruption : `#onResult` (`.then` par message, fonctions créées 1×/appel, +34 ns/msg mesuré) lève l'interruption — sinon Connect écrit `OK` et le client prend un flux tronqué pour complet.
- Révocation d'un flux (D6) : registre `watchStream` → `StreamLifecycle.revoke()` ; `foreignWriter` + `context.rpc` → `rpc.revoke()` puis minuteur `REVOCATION_REVALIDATE_MS` (statique `#destroyRevoked`, arrêté par `finish`) → transport détruit si l'appel n'a pas fini. Sans RPC → `close()`. JAMAIS `context.close()` sur un flux gRPC (second écrivain), jamais une coupure muette (le client lit 13/10, pas 16).
- **Refus au format du protocole = UN écrivain, le noyau** (`src/grpc/refusal.ts`, sans Connect ; ADR-0026 D5.2/D13.2). `onError` → `grpcWireOf(headers, connectGet)` (Smi : 0 aucun, 1 gRPC, 2 gRPC-Web, 3 Connect, 4 Connect flux ; chemin d'erreur seul) → `prepareGrpcRefusal` pose statut + en-têtes, rend le corps → `context.send` (jamais `render` : `isJson` sérialiserait `""`). gRPC/gRPC-Web : 200 _Trailers-Only_ (`grpc-status` en EN-TÊTES, `content-type` de la requête recopié). Connect unaire : statut gardé + `{"code":"<nom>"}`, code = celui que le client DÉDUIT du statut (`connectRefusalCode` : 405/421 → `unknown`), 401/403 réécrits selon l'identité. Connect flux : 200 + message de fin (0x02). Deux tables : `transportRefusalCode` (D13) ≠ table D7 des erreurs d'application.
- `requestGate` de Connect NON employé (D5.2 corrigé) : deux écrivains divergeaient (en-têtes+trailers vs Trailers-Only, double vidange h1).
- Identité d'un refus = `context.authenticatedUser()` (magasin tenu par le contexte) — `onError` tourne HORS de la bulle ALS : `RequestContext.getAuthenticatedUser()` y rend `null` (vécu : 7 lu 16).
- HTTP/2 : `grpc-status` dans les en-têtes ⇒ `respond(…, {endStream:true})` (`Http2Response.writeHead`, 1 lecture de propriété) + `settleHeadResponse` termine la réponse compat (sinon ni `finish` ni `close` → pas de démontage). `writeHead`+`end` (trame DATA vide) = `INTERNAL` chez grpc-go/grpc-js.
- Repli de l'adaptateur (`fallback`, appelé SYNCHRONE) lève la sentinelle `UNROUTED` → `serve` la reconnaît par identité → 404 au pipeline → 12. 0 allocation.
- gRPC natif abouti à une route NON gRPC (attrape-tout) : `serveHttpRequest` pose `resolver.resolve = false` (corps non lu, 404 à sa place dans `prepareFrontController`) → 12. Garde allumée par `markGrpcRoute` (framework, au démarrage) : sans route gRPC = 1 lecture de booléen.

## Fin de réponse HTTP/2 — `responseEnded`

`Http2Response` écrit/termine le FLUX (`stream.respond`/`stream.end`) → `Http2ServerResponse.writableEnded` reste `false`. Règle UNIQUE `responseEnded(response)` (`src/context/responseEnded.ts`, ré-exportée par `http-kernel.ts`) = `writableEnded || (h2 && stream.writableEnded && !stream.aborted)`. Lue par l'écouteur `close` de `createHttpContext` (client parti → 499) ET le timeout par flux h2 de `HttpContext.setTimeout`. Les DEUX moitiés comptent : sans `stream.writableEnded`, toute réponse h2 sans `send()` (preflight 204, relais 307) tombait en 499 ; sans `!stream.aborted`, un client h2 parti (RST_STREAM — Node met aussi `writableEnded` à true) passait pour une réponse finie → 200 au journal, abandon jamais signalé au contrôleur. Tests : `http/client-abort-499.test.ts`, les deux sens, client `node:http2` (`node:https` = HTTP/1.1, aveugle).

🔴 **HEAD sur HTTP/2 : terminer la réponse de COMPAT.** Pour un HEAD, `stream.respond()` clôt le flux d'office (`headRequest`) et `Http2ServerResponse` n'émet alors **ni `finish` ni `close`** → l'écouteur `close` de `createHttpContext` ne part jamais : ni ligne d'accès, ni profil, ni hooks d'après-réponse, **scope DI jamais libéré** (fuite par requête). `Http2Response.settleHeadResponse` (appelée dans les branches « flux déjà clos » de `send`/`end`) fait `response.end()` sur la compat, HEAD seul, flux non détruit. 204/205/304 (aussi clos d'office) et RST_STREAM émettent leur `close` seuls — ne pas élargir. Tests : `unit/http2HeadTeardown.test.ts` + `http/client-abort-499.test.ts` (20 HEAD h2 → scopes drainés, une ligne `HEAD 200` chacun).

## Variantes précompressées + empreintes (server-static, `src/assets/staticAssetIndex.ts`)

Chaque dossier servi (`addMount` ET racines `addDirectory`) passe par `createStaticDirectoryHandler` : relevé ASYNC au montage (`StaticAssetIndex.load` : `readdir` récursif → `<f>.br`/`<f>.gz` dont `<f>` existe ; liste `IMMUTABLE_ASSETS_FILE` du cœur, écrite par le build frontend). Requête = 1 lookup `Map`/`Set`, 0 syscall ; index vide ou pas encore relevé → serve-static nu (coût nul). Négociation `negotiateContentCoding` (RFC 9110 §12.5.3, q-values, `*`, `x-gzip`, Brotli à égalité, sans regex). Variante servie = URL réécrite `+.br`, `Content-Encoding` + `Content-Type` du fichier BRUT posés AVANT serve-static (`send` émet `headers` puis ne pose Content-Type/Cache-Control que s'ils manquent). `Vary: Accept-Encoding` AJOUTÉ (jamais écrasé : CORS a posé `Origin`) dès qu'une variante existe, brut compris. Empreinte → `IMMUTABLE_CACHE_CONTROL`. Fichier non servi (absent, erreur) → TOUT ce qu'on a posé est retiré (`undo`) : une 404 ne part jamais `immutable`. Variante disparue depuis le relevé → brut. Fichiers ajoutés après le montage : pas vus avant redémarrage. `Statics.whenIndexed()` = attendre les relevés (tests). Tests : `unit/staticAssetIndex.test.ts`.

## Préfixe natif statique `/<module>/` (server-static `mountModulePublics`)

À `onReady`, `server-static` auto-monte le `public/` de chaque module sous `/<basename(nom)>/` via `addMount` (`@nodefony/test`→`/test/`). **Skip** : app root (`isApp` → `./public` à `/` via `statics.web`, ex. favicon) ; modules frontend-managed (présents dans `frontend.listEntries()` → servis `/_assets/<name>/`, studio inclus) ; modules sans `public/` (http/framework/security skippés naturellement). Enregistré dans `.mounts` quel que soit `enabled` → introspectable par proxy:generate même statics OFF. `addMount` idempotent (remplace par préfixe). Fichiers à la RACINE de `public/` (pas de sous-dossier nom-de-module sinon `/test/test/`).
**Config par module** `module.options.publicMount` (option top-level lue dans `mod.options`) : `false` = opt-out · `{ publicPath?, dir? }` = override (l'explicite PRIME sur le skip frontend) · absent = auto (`publicPath=/<basename>/`, `dir="public"`). `publicPath` = sémantique frontend.publicPath ; `dir` = dossier SOURCE (analogue entrée du `outDir` frontend). Validé runtime : override `{publicPath:"/medias"}` → `/medias/*` 200, `/test/*` 404.

## Livraison d'UI embarquée — `src/assets/prebuiltUi.ts` (pattern « module tiers avec UI »)

`resolveUiDelivery({requested, environment, hasFrontendService, sourcesDir, distIndex})` → `{mode, reason}`. Molette `ui: auto|static|vite` (config du module UI). `auto` = vite SI (dev + service frontend + sources), sinon static SI `dist/frontend/index.html` présent, sinon `none` (fail-loud, `reason` loggable). JAMAIS vite en prod. `PrebuiltUi({publicPath, distDir})` : `.mount(container, kernel?)` = `server-static.addMount` par nom (retry `onReady` si service absent) ; `.renderIndex(nonce?)` = index.html Vite pré-buildé (lu 1× lazy, nonce injecté par `replaceAll("<script")`, miss non caché). Le consommateur npm ne compile JAMAIS l'UI d'un module distribué (pattern bull-board) : build au publish (`vite build` app-mode, `base` = publicPath), shippé dans `dist/frontend/`. SPA fallback = controller du module (routes littérales). 1er consommateur : `@nodefony/studio` (`index.ts` onKernelBoot + `StudioController.renderStudio`). Tests : `unit/prebuiltUi.test.ts` (11).

## Commande `assets:publish` (CDN-ready tree, provider-agnostic)

`nodefony assets:publish [-o dir] [--clean] [--json]` (`command/assetsPublishCommand.ts`, planner PUR `src/assets/collectAssets.ts`, `kernelEvent:onReady`). Assemble TOUS les assets servables dans UN arbre `dist-assets/` miroir des préfixes + `manifest.json`. Sources = `collectAssetSources` (seule collecte, partagée avec proxy:generate) : `server-static.mounts` (publics natifs, après `mountModulePublics()`) + `frontend.listEntries()` (`publicPath`→`outDir` buildé), dédup par préfixe. `planAssetPublish(sources,outDir)` : dédup par préfixe (dernier gagne), `/x/y/`→`outDir/x/y`, `/`→outDir. **Nodefony ASSEMBLE, l'orchestrateur PUBLIE** (`aws s3 sync`/rsync/CI) — 0 dep cloud. Combine avec `frontend.assetBaseUrl` (URLs émises → CDN). Kernel console = modules PROD (dev-only absents = correct). Tests : `collectAssets.test.ts` (4). Validé : studio `/_assets/studio/` 127 fichiers + manifest.

## Servers

| Service                 | Port | Type                        |
| ----------------------- | ---- | --------------------------- |
| server-http             | 5151 | http                        |
| server-https            | 5152 | https + HTTP/2 (allowHTTP1) |
| server-websocket        | 5151 | ws sur http                 |
| server-websocket-secure | 5152 | wss sur https               |
| server-h2c              | 5153 | h2c, OFF par défaut         |
| server-static           | —    | serve-static                |

**h2c** (`server-h2c.ts#ServerH2c`) : `servers.h2c { enabled:false, port:5153 }` (cœur ; `enabled` explicite seul l'allume — `kernelServers.ts#isH2cEnabled`, règle unique). `http2.createServer` + `http2ServerLimits` (partagé avec 5152) + drain GOAWAY ; `type`/`serverType` = `"http"` (pas de TLS local → pas de HSTS) ; `alpnProtocol` `"h2c"` constaté par `alpnProtocolOf` ; `:scheme` JAMAIS cru. Pas de HTTP/1.1 (préface refusée → `sessionError` en DEBUG), pas de WS (pas de CONNECT étendu RFC 8441), pas d'`Upgrade: h2c`. Port = h2c port http/https → `BootConfigurationError` (`portBinder.ts#h2cPortConflict`). `buildBindPlan("h2c")` ; chaque serveur réserve les ports des AUTRES (h2c seulement s'il est actif). `publishRuntimePorts` : port publié, URL non (aucun schéma d'URL ne dit h2c). WARNING au boot si `servers.http` = false (sondes/WS sans porte). App de dev du dépôt : actif hors prod. Pas « plus rapide » par principe → `docs/servers.md` § server-h2c (tableau de décision + `h2load`).

**Arrêt gracieux WS** : `terminate()` envoie le message applicatif `{nodefony:{state:shutDown}}` PUIS `client.close(1001,"Server shutting down")` (frame Close RFC 6455 §7.4.1 "Going Away") AVANT `server.close()`. Sans le `client.close(1001)`, couper la socket TCP fait voir **1006** au client (Abnormal Closure, réservé, jamais émis sur le fil) → indistinguable d'une coupure réseau. 1001 = reconnexion normale côté client (cf realtime close codes). Idem `server-websocket-secure`.

**Flux SSE = `SseStream` (`src/context/http/SseStream.ts`), mêmes gardes qu'une socket WS** (1 garde = N transports) :

- **Plafond/IP** : `openSseStream` → `HttpKernel.acquireConnectionSlot(req, nodeResponse)` AVANT `context.sended` → `HttpError` 429. MÊME compteur que l'upgrade WS (`#acquireSlot`, partagé avec `websocketQuotaRefusal`) = un budget `wsMaxConnectionsPerIp` pour WS+SSE. Débit NON recompté (déjà fait à l'entrée). Place rendue à `close` de la RÉPONSE.
- **Révocation** : `kernel.firewall?.currentRevalidator?.()` (contrat `IFirewallGate`, impl security = MÊME règle que les sockets) lu dans la bulle ALS ; non-null → `HttpKernel.watchStream(sse)` → `RevocationWatch` (CŒUR, partagé avec `RealtimeHub`) → `sse.close()` si mort. Anonyme = jamais inscrit. `revalidateStreams()` public (banc). **Rôles changés** : `HttpKernel` s'abonne au constructeur à `IDENTITY_CHANGED_EVENT` (cœur) → `#streams?.refreshIdentity(identifier)` ; le flux porte `identifier` (lu dans l'ALS à l'ouverture, seulement s'il est révocable) ; `EventSource` se reconnecte seul.
- **`stallTimeout`** (30 s) : minuteur armé SEULEMENT quand `write()` rend false (attente `drain`), effacé au `drain` ; expiré → `target.destroy()` (= départ client). Remplace le délai d'inactivité désarmé.
- **Octets refusés** : `serialize` lève `TypeError` sur `ArrayBuffer`/vue (Buffer compris) — SSE = texte UTF-8 (WHATWG §9.2), `JSON.stringify` les rendrait en objet sans erreur (ADR-0021 S8). Test : `unit/sseBinary.test.ts`.
- **`maxEventBytes`** (1 Mio) : `RangeError` avant écriture ; `Buffer.byteLength` payé seulement si `length × 3 > max`. **`maxDuration`** : `false` par défaut.
- Banc live : `tests/http/sse-guards.attack.test.ts` (plafond posé à chaud par `PATCH /nodefony/kernel/api/config/http` ; `trustProxy` est `boot_only` → pas d'IP de test, plafond 50 + « remplir jusqu'au refus »).

**Cycle de vie commun des réponses en flux = `StreamLifecycle`** (`src/context/http/StreamLifecycle.ts`, NON exporté) : SSE ET flux d'octets. 🔴 Le noyau des registres est PRIS À L'OUVERTURE (`#kernel`) : `Context.clean` remet `context.httpKernel` à `null` et passe AVANT `finish()` au `close` — relu là, `unwatch`/`unsweep`/`untrack` ne font rien et le flux fermé reste inscrit avec son contexte (gate mémoire : 11 Ko/flux « left by the client » si on le relit). **Arrêt (ADR-0026 D8)** : `endsAtShutdown` (défaut vrai ; flux d'octets = `live`, une source finie garde le drain) → `HttpKernel.trackStream` → `ShutdownRegistry` (`Set`, `#closing`, `#onEmpty`) ; `HttpKernel.shutdownStreams()` appelé par `drainTraffic` (seul écouteur `onDrain`, posé DÈS `init()` : le serveur sert avant `onPostReady`), en même temps que les 1001, avant les drains ; `StreamLifecycle.shutdown()` = `rpc.shutdown()` (14, aucun minuteur : le filet est le drain) sinon `close()` ; attente ≤ `SHUTDOWN_STREAMS_WAIT_MS` (= `ANNOUNCE_CAP_MS`), WARNING si un sourd bloqué reste ; flux inscrit pendant l'arrêt → `setImmediate` (appel RPC relié après l'ouverture). Unaire JAMAIS inscrit (critère 34 : plat 0/1 000/10 000 flux). `openStreamLifecycle(ctx,{label,stallTimeout,maxDuration})` → refus 500 (réponse partie / transport inconnu) · 429 (`acquireConnectionSlot`) · `sended=true` AVANT toute attente · écouteur `close` SYNCHRONE · session sauvée · cycle NÉ FERMÉ si client parti. Le flux porteur pose son nettoyage par `onRelease` (passe AVANT les `onClose`). `cause` = `"server"` (`close()` : fin, `maxDuration`, révocation) · `"stall"` · `null` (client). **`foreignWriter`** (gRPC : l'adaptateur écrit et attend `drain` lui-même) : blocage vu par `StallSweep` (UN `setInterval` unref pour tous, armé au 1er inscrit, période `STALL_SWEEP_PERIOD_MS` = seuil/2, via `HttpKernel.sweepStall/unsweepStall`) ; `sweepStall(now)` : `writableNeedDrain` vu → `#stallSince=now` + `once("drain")` qui l'efface — JAMAIS effacé par un tour qui voit le tampon vide (client lent coupé à tort) ; coupure entre seuil et seuil+période. `close()` DÉTRUIT le transport (jamais `context.close()` = 2ᵉ écrivain). Écarté : le délai d'inactivité Node par flux h2 (repoussé tant que la SESSION avance, `callTimeout` → bloqué jamais coupé à côté d'un voisin lu). `checkStreamTimer(label,name,v)` + `MAX_TIMER_MS` = seule garde des délais (SSE + octets). Table de parité : `tests/http/streamLifecycle.test.ts` (`KINDS`, 1 ligne par flux, routes `hold/end/session/taken/limits/state/reset`) + `tests/unit/streamLifecycleParity.test.ts` (`OPENERS`). Clients de banc partagés : `tests/helpers/streamClient.ts`.

**Flux d'OCTETS = `openByteStream` (`src/context/http/ByteStream.ts`) → `HttpContext.openStream` → `Controller.renderStream`** (framework). Rend `Promise<{reason,bytes}>`, NE REJETTE JAMAIS ; `reason` ∈ `end|client|error|timeout|stall` (union extensible).

**`Response` Web = `HttpContext.openWebResponse(response, options?)`** → `webResponseParts` (`src/context/http/webResponse.ts`, pur) → `openByteStream`. `response.type === "default"` (construite) : tous ses en-têtes, cookies par `getSetCookie()`. Sinon (relayée, `fetch`) : sans `content-encoding`/`content-length` (corps déjà décodé) ni `set-cookie` (cookies de l'amont). `HOP_BY_HOP` jamais (liste UNIQUE de `proxy/forward.ts`, exportée). En-têtes dans un littéral `{}` : valeurs = chaînes, et une chaîne affectée à `__proto__` ne touche pas le prototype (aucun `as`, cliquet des conversions). `Response.error()` (type `error`, statut 0) → `HttpError` 502. Corps `null` → flux vide.

- **Prise à l'appel, en-têtes au 1ᵉʳ morceau** : erreur source AVANT 1ᵉʳ octet → `lifecycle.finish()`, `sended=false` (sinon `send()` lève « Already sended »), `HttpKernel.onError` = MÊME page/statut qu'une action (500, code d'une `HttpError`). APRÈS → coupure + 1 `ERROR` au journal.
- **Coupure HTTP/2 = `stream.destroy(err)`**, JAMAIS `close(NGHTTP2_INTERNAL_ERROR)` : close() ferme d'abord l'écriture (END_STREAM) → client à demi fermé lit une FIN PROPRE (mesuré rstCode 0 vs 2). HTTP/1.1 : `destroy()`.
- **Source détruite EN PREMIER à la fin** (`#release`), jamais `unpipe` (producteur bloqué en écriture, ffmpeg ignore SIGTERM). Puis écouteur `error` de la source REMPLACÉ par `IGNORE_LATE_ERROR` (module-level : ne retient pas le contexte), `drain` retiré, chien de garde arrêté, `context._abortIfPending` (sauf `end`) → coupe un relais `fetch(…,{signal})`, puis `onClose(reason)` (lazy `AsyncResource.bind`), fin requête, résolution.
- **Pas de `pipe`** : 1 écouteur `data` (compte `bytes`, 1ᵉʳ morceau = en-têtes, aucune horloge) ; contre-pression = `pause()` + écouteur `drain` PERMANENT (`#waitingDrain`) + `armStall`.
- **`idleTimeout`** (défaut `response.timeout` = 30 s, `0` désarme) : UN `setInterval` unref par flux, période `idle/4`, compare `#bytes` à `#seenBytes` ; `Date.now()` UNE fois par tour, JAMAIS par morceau (mesuré : 2-6 % de CPU sur morceaux de 4 Kio). Coupure entre idle et 1,25 × idle. Sous contre-pression = progrès (`stallTimeout` décide). Muette avant 1ᵉʳ octet → 504 ; après → coupure.
- **`drain` = écouteur PERMANENT** (posé au start, retiré au release), gardé par `#waitingDrain` — un `once` par épisode allouait un enrobage par morceau (sur socket rapide, presque chaque `write` de 64 Kio rend false).
- **Brique — `armStall` sans allocation par épisode** : `#stallSince = Date.now()` + UN `setTimeout` créé à la 1ʳᵉ contre-pression, réarmé au reste du délai à son tour ; `clearStall` = `#stallSince = 0` (pas de `clearTimeout`) ; `finish` le DÉTRUIT (sinon il retient le contexte jusqu'à son tour). Vaut aussi pour le SSE.
- **Coût mesuré** vs `source.pipe(res)` nu (21 passes, 256 Mo) : 64 Kio débit −2 à −4 %/CPU +1 à +1,6 % ; 4 Kio débit −2,4 à +0,2 %/CPU +0,6 à +2,5 % = bruit. Fichier (`fpipe` vs `file`) : +1,4 %/+2,3 %. Avant les deux correctifs : 64 Kio −9,4 %/+7,6 %, 4 Kio −13,7 %/+15,6 %. Banc : `nodefony-load-test/scripts/byte-stream-overhead.mjs`.
- **`#tryWriteHead`** : `writeHead` part d'un écouteur `data`/`end` → une exception (en-tête invalide) abattrait le PROCESS. Attrapée → chemin « avant 1ᵉʳ octet » (500).
- **HEAD** : en-têtes du GET, source jamais lue ni conservée. Source déjà finie/détruite → `{end,0}`.
- **Source = au flux DÈS l'appel** : tout ce qui LÈVE dans `openByteStream` (`RangeError`, `TypeError` mode objet, 500 réponse partie, 429 plafond) détruit la source AVANT de relever (`IGNORE_LATE_ERROR` posé) — sinon relais `fetch` refusé = amont ouvert, enfant bloqué. Verrous : `tests/unit/byteStreamRefusal.test.ts`, V30 de `sse-guards.attack.test.ts` (`liveSources`).
- **Ligne d'accès APRÈS le 1ᵉʳ octet = qui a coupé** : `#fail` pose `context.response.statusCode` (statut INTERNE, le fil a porté 200) = code d'une `HttpError` 400-599, sinon 500 ; 504 pour `timeout`. Sans lui, le `close` du noyau (`HttpKernel.createHttpContext`) pose 499 « client parti » — il ne garde qu'un statut ≥ 400 déjà posé. `stall` reste 499 (parité SSE).
- 🔴 **`new HttpError(msg, code, context)` RÉÉCRIT `context.response.statusCode`** (constructeur). Sur une réponse déjà PRISE (flux en cours, refus « déjà partie »), construire SANS contexte — sinon le journal porte un statut que personne n'a voulu.
- **Source web** : `fromWebStream` (lecteur + `cancel` au destroy), PAS `Readable.fromWeb` (type `node:stream/web` ≠ `ReadableStream` global de la lib DOM → TS2345). Suites de lecture créées 1×/flux.
- **`Readable.from([...])` = mode OBJET par défaut** → `TypeError` qui donne le correctif `{ objectMode: false }`.
- Défauts par `response.setDefaultHeader` (la RÉPONSE gagne : options ET en-têtes posés par l'action avant l'appel, ex. `setFileMimeType`) : `Content-Type: application/octet-stream` ; si `live` (défaut `true`) `Cache-Control: no-cache, no-transform` + `X-Accel-Buffering: no`. `live:false` = source finie (fichier). Jamais `Accept-Ranges`.
- **`Content-Length` TENU** (RFC 9112 §6.3, 9113 §8.1.1) : lu 1× au `#writeHead` (`#declared`, -1 = aucun). Contredit par le 1ᵉʳ morceau (ou source vide, longueur ≠ 0) → levé AVANT `writeHead` → page 500. Après → `#fail` (coupure) : excédent jamais écrit (1 comparaison/morceau), plus court constaté à `#finishClean`. HEAD exempt (`#head`). ⚠️ Couper alors que les en-têtes ne sont pas VIDÉS = « socket hang up » côté client, pas une réponse : d'où le contrôle avant `writeHead`.
- Bancs : `tests/http/byteStream.test.ts` (route `/nodefony/test/stream/*`, `StreamController` du module test ; journal relu par `/stream/journal/mark` + `/stream/journal?since=` = `syslog.ringStack`, DEBUG compris ; délais réels derrière `NF_RUN_LONG_STREAM=1`) · gardes `sse-guards.attack.test.ts` (`KINDS` : SSE + octets) · gate mémoire `streamServerEnd`/`streamClientLeave`. Doc : `docs/byte-stream.md`.
- **Avertissement « réponse non envoyée » INATTEIGNABLE par `renderStream`** : l'action rend un objet (`waitAsync` n'est posé que pour `null`/`undefined`) et, même sur `await` sans `return`, le démontage passe avant. `streamFile` (framework) est sur la brique : il pose `sended` lui aussi — banc `byteStream.test.ts` « Fichier en flux ».

**Raison de fermeture WS ≤ 123 octets UTF-8** (RFC 6455 §5.5) : tout `connection.close(code, raison)` dont la raison est dynamique passe par `toWsCloseReason` (`src/context/websocket/wsCloseReason.ts`, module feuille — Response ↔ WebsocketContext s'importent déjà) : `Response.close/drop`, `WebsocketContext.reject`. Au-delà, `ws` LÈVE `RangeError` SANS fermer : ≤ 8.21 la connexion restait `CLOSING` sans trame Close ni minuterie (hors des gardes `=== OPEN` et du heartbeat → zombie jusqu'à la mort TCP) ; ≥ 8.22 elle reste `OPEN`. La raison porte souvent `error.message` (longueur libre). Code de fermeture → `toWsCloseCode`. Verrou : `tests/unit/wsCloseReason.test.ts` (vraie connexion).

**Inactivité HTTP/2 (5152, h2c) = fermeture À NOUS** : Node arme chaque session `setTimeout(server.timeout, sessionOnTimeout)` en `once` et ne la détruit que si le serveur n'a AUCUN écouteur `timeout` — le nôtre existe (5152 : `routeSocketTimeout`), donc `setHttp2SessionTimeout` (`src/servers/http2Limits.ts`) ferme lui-même : `closeIdleSession` (`src/servers/http2Goaway.ts`) = délai désarmé (nodejs/node#66885) → GOAWAY `2^31-1` → 1 aller-retour → `session.close()` (RFC 9113 §9.1, §6.8). Flux en cours menés à terme (abonnement gRPC muet NON coupé). Garde : une socket HTTP/1.1 de 5152 (pas de `goaway`) reste à `routeSocketTimeout`. MÊME annonce que le drain (`announceSessionClose`, 1 règle = 1 implémentation). ⚠️ Un écouteur `timeout` ne reçoit qu'UN avis par session : ne jamais « épargner » une session sans fermer, elle ne serait plus jamais signalée. Avec `allowHTTP1`, une socket HTTP/1.1 en keep-alive prend `keepAliveTimeout` (+1 s de marge Node), pas `timeout`. Tests : `tests/unit/http2SessionTimeout.test.ts`.

**Connexions HTTP/2 longues (5152, h2c)** = `src/servers/http2Connections.ts#manageHttp2Connections`, armé par les deux serveurs juste après `setHttp2SessionTimeout`, arrêté (`stop()`) à l’étape `drain`. Clés `http2.maxConnectionAge`/`maxConnectionAgeGrace`/`keepaliveInterval`/`keepaliveTimeout`/`minPingInterval`/`maxPingStrikes` ; AUCUNE posée → `http2ConnectionPolicy` = `null` → 0 écouteur, 0 minuteur. Âge (gRPC A9) : échéance ± 10 % (`connectionAgeDeadline`), `closeIdleSession(…, GOAWAY_MAX_AGE)` ; grâce comptée depuis l’annonce → `HttpKernel.endSessionStreams` → `ShutdownRegistry.endSession` (filtre `StreamLifecycle.belongsTo`, lu sur la RÉPONSE h2, pas le contexte) = même fin qu’à l’arrêt (D8), puis destruction ≤ `SHUTDOWN_STREAMS_WAIT_MS`, aussitôt si 0 flux long. Keepalive (A9, avec ou sans flux) : vie = `socket.bytesRead` qui bouge (A8 « any bytes »), PING si muet depuis l’intervalle, destruction si rien pendant `keepaliveTimeout`. ⚠️ Après SON GOAWAY, Node refuse tout PING (`ERR_HTTP2_PING_CANCEL`) → keepalive coupé à l’annonce (`ping` gardé par `!session.closed`, sinon une erreur allouée par tour). PING reçus (A8) : `judgeReceivedPing` — remise à zéro si `bytesWritten` a avancé de plus que les trames PING (17 o, ACK et keepalive, constaté en clair comme sous TLS) ; > `maxPingStrikes` → GOAWAY `ENHANCE_YOUR_CALM` « too_many_pings » + WARNING, UNE fois (`Http2SessionState.calmed` : les PING lus dans la même lecture arrivent encore au rappel) ; destruction au tour suivant (`setImmediate` : Node programme l'écriture des trames reçues en tâche NATIVE pendant la lecture, passée avant les immediates JS). ⚠️ JAMAIS `destroy()` dans le rappel `ping` : nghttp2 jette les trames pas encore remises (ACK, GOAWAY) — 0 ACK constaté en h2c, fin nue sous TLS (~0,6 % à 16 en parallèle, rouge CI). ⚠️ Attendre la fermeture du CLIENT ne marche pas : après son GOAWAY sans flux, nghttp2 ne lit plus, Node cesse de lire la socket, la fermeture du pair n'est jamais vue (50/50 sessions encore suivies 50 ms après). Les PING (reçus OU émis) ne réarment PAS le délai d’inactivité de Node (constaté) : keepalive et `timeout` sont indépendants. Toute destruction passe par `setTimeout(0)` d’abord (nodejs/node#66885). UN `setInterval` `unref` par serveur, période = plus courte fenêtre armée bornée [250, 1000] ms ; états dans un `Set<Http2SessionState>` qui porte sa session (A/B : 4,7–6,2 ns/session/tour vs 9,9–12,4 pour une `Map`). Debug du GOAWAY d’inactivité = « max_idle » (`GOAWAY_MAX_IDLE`). Tests : `tests/unit/http2Connections.test.ts` (règle pure + vraies sessions h2c, âge compris) ; branchement des DEUX serveurs = `tests/http/http2-connections.test.ts` (rafale → GOAWAY sur 5152 et 5153, témoin entrecoupé de réponses) ; gate mémoire = scénarios « session closed for too many pings » h2c + TLS (fuite témoin sans `setTimeout(0)` : 2,2–2,9 Ko/session). L’app de banc arme `http2.keepaliveInterval` + `minPingInterval` (`nodefony/config/http.ts`) — JAMAIS `maxConnectionAge` : il couperait les sessions partagées de toutes les suites (âge prouvé en process seulement).

**Arrêt gracieux HTTP/HTTPS/H2 (drain SIGTERM)** : les 3 chemins (`server-http`, `server-https` H1 et H2) drainent via `serverShutdown.ts#createDrainTerminator` (implémentation maison, plus de `http-terminator` : il DÉTRUISAIT les sockets h2 TLS d'emblée — pas de `_httpMessage` — et n'appelait `close()` qu'à l'échéance en h2c) : `server.close()` d'abord, puis h2 = GOAWAY par `session.close()` (sessions suivies sur `"session"`, flux en vol finis), h1 = `connection: close` sur la réponse en vol (`socket._httpMessage`, champ interne) + idle fermées ; destroy forcé (sessions + sockets TCP, handshake TLS compris) après `servers.*.shutdownTimeout` ms (Zod, défaut 5000 — garder < grace period orchestrateur : 30 s k8s, 10 s Docker). Node ≥ 24.21 fait déjà GOAWAY + idle h1 dans `close()` : les gestes explicites sont la garantie au plancher `engines`. Le drain `close()` le serveur lui-même — ne PAS rappeler `server.close()` derrière. Test : `tests/unit/serverShutdown.test.ts` (client réel h1/h2c/h2). ⚠️ JAMAIS `closeAllConnections()` au shutdown (coupe les requêtes en cours = requêtes perdues à chaque rolling update). **Ordre garanti** (ADR-0027) : les serveurs s'inscrivent par `HttpKernel.addShutdownStep` (WS/WSS → `dismiss`, HTTP/HTTPS/h2c → `drain`), jamais sur le noyau ; `drainTraffic` attend TOUT `dismiss` (1001 + fin des flux, ensemble) AVANT de lancer les `drain` (ensemble) — sinon le drain détruirait les sockets upgradées sans frame Close (1006). ⚠️ Dans `ws/wss.terminate()`, la résolution appartient au `setTimeout(300)` (`return;` après l'armer) : un `resolve()` immédiat ferait démarrer le drain HTTP sans attendre → la séquence complète post-SIGTERM = `kernel.isTerminating` (readyz 503, posé par le noyau avant toute phase) → `shutdownDelay` si `postReady` → congé ensemble : 1001 WS (~300 ms) + fin des flux longs (`shutdownStreams`, ≤ 1 s) → drain des serveurs ensemble → `onTerminate` (sessions, pools du proxy, ORM, Redis : dernier inscrit d'abord) → exit 0. À l'échéance du drain, la session détruite se lit 14 chez grpc-js et grpc-go (connexion perdue), 1 chez connect-node (flux de session détruite lus `CANCEL` : écart du client). Preuve e2e versionnée : `run.sh graceful` / `graceful-shutdown-e2e.mjs` (readyz 503 + in-flight 200 + WS 1001 + flux longs : 14 avant le GOAWAY, SSE/octets finis, sourd bloqué au drain, unaire en vol 0, unaire > drain 14 grpc-js + port libéré). Coût unaire vs flux ouverts : `grpc-unary-vs-open-streams.mjs` (constate les flux au serveur ; SETTINGS_MAX_CONCURRENT_STREAMS = 100/session).

**Probes santé `/livez` + `/readyz` (config `health`, défaut on)** : court-circuit TOTAL dans `HttpKernel.onHttpRequest` — AVANT le rate-limit (un kubelet throttlé 429 = cascade de restarts), 0 contexte/session/ALS/log par sonde, réponses pré-allouées (`HEALTH_BODY_*`), match STRICT de `request.url` (avec query → pipeline normal). `livez` = 200 tant que le process sert, Y COMPRIS pendant le drain (sinon k8s tue le pod en plein graceful). `readyz` = 200 si `kernel.postReady && !kernel.isTerminating && kernel.readinessBlocked === 0` ; 503 pendant boot, dès SIGTERM, et tant qu'un composant RETIENT la mise en service. Ce troisième terme est le **registre de disponibilité** du core (`kernel.setReadiness(nom, prêt, raison?)`, `readinessRegistry.ts`) : un module qui a un état d'amorçage — schéma de base en retard, cache froid — pose un verdict DÉJÀ calculé, la sonde ne fait que lire un entier (0 allocation, 0 `await`, registre `null` tant que personne ne s'inscrit). Une sonde qui interrogerait une base tomberait avec elle ; celle-ci non, et le pod redevient disponible SEUL dès que le verdict repasse à vrai — sans redéploiement. Le journal du pod NOMME ce qui retient (CRITIC à la bascule) ; le corps de la sonde reste la constante pré-allouée. `health.shutdownDelay` (défaut 0) = délai additionnel entre la bascule 503 et le drain (propagation LB ; alternative : `preStop: sleep N` k8s). Chemins servis par HTTP ET HTTPS (kubelet `scheme: HTTPS` ok). **`/readyz` lisible depuis une page** : `cors.readiness` de security → `IFirewallGate.readinessCorsOrigins?()` lu dans `configureHealth` (onReady + édition live) → `src/health/readinessCors.ts#compileReadinessCors` (en-têtes pré-alloués par origine + refus avec `Vary`) ; `#readinessCors === null` par défaut = un test, 0 lecture d'en-tête. GET seul, jamais `*`/credentials, 503 = mêmes en-têtes, `/livez` jamais ouvert. `"null"` seulement par `allowNullOrigin` (jamais via `cors.origins` : confiance CSRF).

## Multi-process / scaling (post-PM2)

- Serveurs bind via `server.listen(this.port, this.domain, cb)` **positionnel** (`server-http.ts#ServerHttp.createServer`, `server-https.ts#ServerHttps.createServer/237`).
- **Scaling horizontal** (PM2 déprécié, [[project_pm2_deprecation]]) :
  - **Prod** : N pods + LB orchestrateur (k8s/Swarm/Cloud Run). 1 process = 1 pod.
  - **Single host** : **`SO_REUSEPORT`** (Node 23.1+, repo Node 26) → passer `listen({ port, host, reusePort: true })` → N process Node sur le MÊME port, kernel OS répartit. Remplace PM2-cluster. Feature cible Phase 16 : `nodefony <env> --workers N` (fork Kernel + reusePort). Alt : `node:cluster`.
  - **Test local** : N instances/N ports + round-robin client (zéro code).
- **Viable** car HTTP full stateless JWT ([[project_security_stateless_http_decision]]) → pas de session RAM à partager, pas de sticky.
- ⚠️ **Cross-process** : `broadcast()` (groupe de la route) et le pub/sub realtime ne touchent que les clients du MÊME worker → fan-out cross-process = **Redis pub/sub (Phase 13** [[project_phase13_realtime_redis_client]]). Idem stats Studio (per-instance). Détails : [[project_multiprocess_scaling]].
- Mesure stress : Node mono-thread sature ~1 cœur ≈ 400 req/s sur loopback, dégradation gracieuse (1600 conns concurrentes, 0,04 % err, 0 crash).

## Request Tracing — requestId

- **Contenu des trames WS** (`WebsocketContext.logMessageContent` → `wsLogContent.ts#formatWsLogContent`) : gaté hors production AVANT toute construction (0 coût en prod). Binaire → `binaryPayloadLabel` (cœur, même étiquette que le client). `WebsocketContext.frameCodec` (`null` par défaut, posé par le temps réel à la bascule CBOR) → trame binaire DÉCODÉE : `[binary N B] <protocole> <JSON>`, octets imbriqués étiquetés (replacer qui lit `this[key]` : un `Buffer` décodé passe par `toJSON` AVANT le replacer). Fragments / `Blob` → taille seule. Trames SORTANTES écrites hors de `send` (le temps réel écrit droit sur `ws`) : `WebsocketContext.outboundTracer()` → `null` en production (l'appelant choisit son chemin d'écriture UNE fois, 0 par trame), sinon une fonction `WS SEND`. Le temps réel n'y confie que les frames à `id` (réponses, requêtes du serveur) : jamais une notification — volume, et boucle journal → canal `nodefony:syslog` → trame → journal. Un faux contexte WS de test doit porter `outboundTracer: () => null` (fait dans `createRealtimeHarness`).
- `Context.requestId = randomUUID()` — UUID v4 généré à construction (base class)
- `HttpContext` constructor : if `request.headers["x-request-id"]` → override requestId
- `WebsocketContext` constructor : if `req.headers["x-request-id"]` → override requestId
- `Response.writeHead()` : `x-request-id` rangé dans la réserve, remis avec le reste en un seul `writeHead`
- `Context.logRequest()` : affiche `ID : <uuid>` dans chaque log de fin de requête
- `Context.setMetaData()` : inclut `requestId` dans `metaData.nodefony`
- `IContext.requestId: string` — exporté dans `nodefony/interfaces/IContext.ts`
- **wsId = `requestId` du `WebsocketContext`** : pas de champ distinct (alloc 0). Stable sur toute la socket (ctor → ALS → handshake/messages/close) → corrèle les events d'une même connexion WS. Présent dans les **3 logs de cycle de vie WS** : handshake (`renderWebsocket` → `ID : <uuid>`), `onClose`, `onConnectionError`. **Per-message NON loggé** (bruit + hot path 33-38k msg/s) — extensible via logger custom opt-in si besoin debug.
- **`WebsocketContext.send()` — capture de rendu pont** : si `RequestContext.get()?.renderSink` présent (posé par le pont `api.request`, per-invocation), le payload est CAPTURÉ dans le sink et rien n'est émis (pas de frame nue hors protocole JSON-RPC, pas de `fire`). Hors pont : 1 lecture ALS par frame sortante (~30 ns, négligeable devant les 2 `fire()`). `WebsocketResponse.setStatusCode` suit la même règle : sous le pont le statut va à `sink.status`, la connexion garde son code de fermeture. Cf realtime MEMORY (pont — action rendue).
- **`response.body` WS = rendu SORTANT seulement** : `handleMessage` n’y range PAS la trame reçue (elle y vivait jusqu’à la suivante : 60 Ko externes retenus par connexion inactive après une trame de 60 Ko). `send()`/`broadcast()` SANS argument CONSOMMENT le corps rendu (`takeRenderedBody` le remet à `null`) ; aucun écho implicite de la trame reçue. Banc : `[idle]` de `tests/load/ws-connections-load.test.ts`, lu en mémoire EXTERNE (`serverExternal`, plancher de 3 lectures) — le tas ne voit pas un tampon de lecture.
- ⚠️ **HTTP/2 GOTCHA** : `http2/Response.writeHead` chemin `stream.respond()` **bypasse** `super.writeHead` → pose `x-request-id` + `traceparent` ICI aussi. Sinon réponses HTTP/2 (port 5152, dont Studio) **sans header** → corrélation profiler/debug bar impossible (symptôme : clic requête = « no requestId »).

## Canal `diagnostics_channel` — `nodefony.http.request` (`src/context/requestTrace.ts`)

- `TracingChannel` publié À LA MAIN : `start` sous `runStores` + `end` (`runTraced`) à l'entrée ; `error?` · `asyncStart` · `asyncEnd` au démontage (`closeRequestTrace`). Ordre de `tracePromise`. Doc : `docs/diagnostics-channel.md`.
- Garde UNIQUE `hasRequestTraceSubscribers()` (= `tracing.hasSubscribers`, ~1,6 ns), lue UNE fois à l'entrée. JAMAIS `dc.hasSubscribers(nom)` (~41 ns). Sous-canaux tenus en module (accesseurs Node 26 + référence faible des canaux).
- `Context.requestTrace: RequestTraceRecord | null` (`null` = personne n'écoutait au début). Fin = garde en ligne `!== null` → 0 appel sans abonné. `closeRequestTrace` remet `null` AVANT de publier → idempotent (WS = plusieurs sorties).
- Abonné arrivé en cours de requête → RIEN de cette requête (règle Node). Ne jamais relire `hasSubscribers` à la fin.
- Sorties : HTTP `teardownHttp` APRÈS `logRequest` (statut de l'amont recopié) · WS `connect` (101) · `refuseHandshake` (statut exact) · client parti (`null`) · `closeFailedWebsocketTrace` (`connection !== null` ⇒ 101, sinon 500).
- `routePath` = `IResolvedRoute.path` (gabarit, préfixe compris) ; racine `""` du routeur → publiée `/`.
- Durée = `stopClock()` (horloge unique), jamais mesurée par le canal. Pas d'option de config.
- Faux contexte de test : poser `requestTrace: null`, sinon `undefined !== null` → fermeture sur un faux → `failTeardownHttp`.
- Sonde : module `test`, `/nodefony/test/trace-channel/{arm,disarm,events,ok}` ; banc `tests/integration/request-trace-channel.test.ts`.

## Streaming backpressure + trace verbose

- **Backpressure** `Response.send` : `ServerResponse.write()===false` (buffer > highWaterMark) → resolve sur `once("drain")`, pas avant (contrat Node `stream.Writable`). `flush()` chunké (RFC 9112 §7.1) → producteur freiné, RAM bornée si client lent ; `ok===true` → resolve immédiat. Listener `drain` attaché QUE sous pression (`once` + `removeListener` si erreur d'écriture). Content-Length ⊥ Transfer-Encoding (RFC 9112 §6.1) déjà géré par `setLength` (skip si chunked).
- **Trace verbose** `Context.logPhasesVerbose()` (teardown, après `logRequest`) : log DEBUG `TRACE phases [total Xms · Σ Yms] parse=… · action=…` (total = horloge de la requête, Σ = somme des phases, temps morts exclus). Opt-in `kernel.options.timing.verbose` → triple gate (`_timingVerbose` résolu 1× au ctor → `_timingEnabled` → `phases.length>0`) ; **0 stringify/alloc hors verbose** (perf-first, gratuit prod). Tests unit : `Backpressure.test.ts`, `PhasesVerbose.test.ts`.
- **`@Body({ stream })` (P2.9)** : `route-match` HISSÉ avant le parse dans `handleHttp` (pur — method+URL). Si l'action déclare `@Body({stream:true})` (flag `route.bodyStream` memoïsé côté framework par `routeExpectsBodyStream`, lu par http via simple booléen — **pas** d'import framework, cycle interdit), le parse busboy/JSON est **sauté** → le param reçoit `HttpRequest.streamedBody()` = le `Readable` brut, ou son enveloppe bornée. **Borne = option de route `maxBodySize` SEULE** (la config `maxBodySize` ne s'applique PAS à un flux) : `HttpRequest.limitStreamedBody()` (appelé par `serveHttpRequest` si route résolue + `bodyStream`) → `Content-Length` > borne = 413 AVANT l'action (`declaredBodyTooLarge`, même règle que `enforceBodyLimit`) ; sans longueur → `bodyLimit.ts#BodyLimitStream` (Readable qui ne touche la source qu'à la 1re lecture ; dépassement → `destroy(bodyTooLarge)`, `_destroy` détache + `resume()` la source). Route sans option = 1 lecture de propriété, 0 alloc. Corps LU : `readBodyLimits` → route `maxBodySize` ?? config. `handleFrontController` réutilise `context.resolver` (0 double match). A/B même-machine : **0 régression RPS** (plages chevauchées) ; gain mémoire O(chunk) vs O(taille). Isolé HTTP (WS ne parse aucun body). Ordre hooks P6 inchangé. Tests : `BodyStream.test.ts` (framework) + `integration/bodyStream.test.ts` (HTTP/1+2, 1 Mo, vide, non-régression `@Body()`).

## Router-first — static en fallback (façon Express)

- **Avant** : `onHttpRequest` tentait `serverStatic.handle()` AVANT le routing (static-first) → chaque requête API payait le `fs.stat`/`path.normalize` de serve-static pour rien (≈836 ticks profilés). **Après** : static tenté en **FALLBACK** dans `handleHttp`, APRÈS un route-match raté (`resolver?.resolve !== true && !resolver?.exception`) → une requête qui matche une route ne touche plus le disque. **+28 % RPS** (mono prod 4805→6167, ≈ bypass total → le fallback ne coûte rien aux routes).
- `serverStatic.handle()` reste **PENDING** si un fichier est servi (court-circuit ; `response.end`→`onFinish`→teardown déjà wiré par `createHttpContext`) ; **RESOLVE** si aucun fichier → pipeline → 404. Teardown (logRequest/leaveScope) via l'event `finish` → OK même quand le static court-circuite.
- ⚠️ Avant `serverStatic.handle` en fallback : `httpContext.response.removeHeader("Content-Type")` — serve-static (`send`) **n'écrase pas** un Content-Type déjà posé → sinon favicon/webm en octet-stream. Puis `commitBeforeNativeWrite()` : la réserve n'est recopiée sur la réponse Node qu'à la PREMIÈRE écriture de `send` (fichier servi, 301 de dossier) ; un raté → `disarmNativeWrite()`, la 404 part en un seul `writeHead`.

### Réserve d'en-têtes (`HttpResponse`)

- Tout passe par le WRAPPER : `setHeader`/`getHeader`/`hasHeader`/`getHeaders`/`removeHeader` lisent la réserve (`#headers`, `null` puis amorcée avec `HttpKernel.transportHeaders(type)`). ⛔ JAMAIS `context.response.response.setHeader/removeHeader` dans le pipeline : un seul `setHeader` natif avant `writeHead` = chemin lent de Node pour TOUTE la réponse (`micro-write-head.mjs`, « mixte »), et un retrait natif ne touche pas la réserve.
- ⚠️ `res.getHeader()` NATIF après un `writeHead(liste)` rend `undefined` (Node ne garde pas la liste) : lire `HttpResponse.getHeader`.
- `setHeader` VALIDE nom et valeur (`validateHeaderName/Value`) : une valeur invalide lève tout de suite et n'entre pas (sinon `writeHead` lève et la page d'erreur rejoue l'en-tête vicié). `setValidatedHeader` = valeur validée AU DÉMARRAGE seulement (table de `SecurityHeaders`, transport) — revalider à chaque écriture annulait le gain (« plat validé »).
- Transport (`Server`, nosniff, XFO, HSTS sur `https`) : figé et validé dans `computeSecurityHeaderCaches` (boot + `onConfigChanged`), `BootConfigurationError` si invalide. Chemins sans contexte : sonde de santé et 429 le passent dans leur `writeHead` ; écouteurs `onServerRequest` → posé en natif avant eux.
- `setDefaultHeader` = validé au démarrage ET posé seulement si absent (la valeur de l'app gagne) — voie des en-têtes de sécurité applicatifs.
- En-têtes applicatifs : `response.headerPolicy` (`IFirewallGate`, armé par `routeHttpRequest`) consommé UNE fois par `applyHeaderPolicy(type)` dans `writeHead` (h1 + h2, après `ensureContentTypeHeader`) et `commitHeaders` (statique : `mime.lookup(pathname)`, inconnu → `undefined` = politique complète). `contentTypeForPolicy()` : corps vide/204 → `null`. 304 → politique NON appelée (RFC 9111 §4.3.4). Rien n'est posé avant `writeHead` : un lecteur de la CSP pendant l'action ne la voit pas.
- Émetteur tiers sur la réponse Node (relais, `send`) → `commitHeaders()` / `commitBeforeNativeWrite()` d'abord, sinon il part SANS transport ni sécurité.
- HTTP/2 : `mergeResponseHeaders(msg, natif, extra, réserve)` — natif < réserve < `writeHead`.
- Preuves : `tests/unit/ResponseHeaderStore.test.ts` (vraie `ServerResponse`, bloc sur le fil), `tests/http/header-block.test.ts` (h1 + h2, transport/sécurité/traçage, sans doublon). Instruments : `header-writes-probe.mjs` (setHeader natifs avant writeHead), `header-snapshot.mjs` (blocs avant/après).
- Hooks pipeline (`onServerRequest`/`onCreateContext`/`beforeResolve`/`afterAuth`/`onFinish`) guardés `if (listenerCount(e))` — `fireAsync` est async → `await` crée 1 Promise+microtask même à 0 listener ; 0 hook sans @nodefony/security. Gain RPS non mesurable (microtasks trop légères) mais cohérent perf-first.

## Rate-limit général par IP (P0.3)

Plafond de trafic **par IP** sur TOUTES les routes HTTP — **≠ `security.rateLimit`** (backoff de LOGIN NIST par identifiant saisi). Store `src/rateLimit/{IRateLimitStore,MemoryRateLimitStore}.ts` + config `http.rateLimit` (config.ts) + check dans `HttpKernel.onHttpRequest`.

- **`MemoryRateLimitStore`** : fenêtre FIXE par IP (`{count, resetAt}`), O(1)/req (1 `Map.get` + arithmétique). `Map` **lazy `null`** (0 coût si jamais sollicité) ; à l'expiration, reset **en place** (0 alloc pour une IP récurrente). Mémoire bornée `maxTracked` (purge des fenêtres expirées → éviction **FIFO**) + `gc(now)` planifiable. Horloge `now` injectable (tests déterministes). `trackedCount`/`rejectedTotal` = introspection. Contrat `IRateLimitStore` **SYNC** (hot-path → 0 microtask ; un store Redis distribué introduira son PROPRE chemin, pas ce contrat). Verdict `RateLimitVerdict {limited, limit, remaining, resetAtMs, retryAfterS}`.
- **Config `http.rateLimit`** (Zod strict) : `enabled`(**false**, opt-in)/`windowS`(60)/`max`(300)/`maxTracked`(100k)/`gcIntervalS`(300)/`gcJitter`(true). `enabled`/`windowS`/`max` = `runtimeMutable`. Défaut OFF = cloud-native délègue souvent à l'ingress/gateway + coût hot-path non imposé sans opt-in. `use("@nodefony/http", {rateLimit})` typé (augmentation `NodefonyModuleConfig` ajoutée à `index.ts`, absente avant).
- **Check `onHttpRequest`** (AVANT `handle()`) : `if (rateLimiter !== null)` → **lazy null = 0 coût quand désactivé**. Rejet **AVANT** l'alloc du context/scope DI/ALS (un flood = 1 lookup Map). IP = `resolveForwarded(headers, socket.remoteAddress, trustProxyChecker).clientIp` = **même résolution que audit/logs** (forwarded-aware RFC 7239 + XFF ; **non spoofable tant que `trustProxy=false`** → IP = socket réel). Headers `X-RateLimit-Limit/-Remaining/-Reset` (epoch s, convention GitHub) sur **chaque** réponse quand activé ; dépassement → `Retry-After` (s) + `429` (RFC 6585). `ip===null` (pas de socket) → skip (jamais agréger tout le trafic sous une clé nulle = point de DoS).
- **Lifecycle** : `configureRateLimit()` (privée, idempotente) au `onReady` + `onConfigChanged` (reconstruit le compteur + réarme/désarme le GC). `GcScheduler` (core) armé si `enabled`, `stop()` au `onTerminate`. Cast `response as http.ServerResponse` pour `writeHead(429)`/`end()` (union h1|h2 = TS2349 sur méthodes surchargées incompatibles ; compat h2 partage l'API).
- **Limites assumées** : (1) fenêtre fixe → burst jusqu'à **2× max** à cheval sur 2 fenêtres ; (2) **IP exacte** → un /64 IPv6 = 1 compteur/IP (subnet-aware = amélioration future) ; (3) éviction FIFO au cap → un flood multi-IP peut évincer des compteurs légitimes (mémoire bornée = trade-off assumé) ; (4) rejet AVANT firewall → un flood d'une IP peut gêner un user légitime derrière la même IP (rate-limit transport, par design).

## Bornes DoS du HANDSHAKE / des connexions WS (revue 0.6)

- **F5 — handshake WS soumis au rate-limit IP** : l'upgrade WS EST une requête HTTP (GET+Upgrade) → compté dans le **MÊME** `rateLimiter` que `onHttpRequest` (un upgrade = 1 `hit(ip)`). Check en tête de `onWebsocketUpgrade`, AVANT `enterScope`/ALS/pipeline — et AVANT le 101 → **`429` HTTP** (`admission.refuse(429)`), plus de close 1013. **0 log/rejet** (amplificateur DoS sous flood). Banc `run.sh ws-handshake-rl`.
- **F6c — cap connexions CONCURRENTES/IP (backstop OPT-IN)** : `src/rateLimit/WsConnectionCounter.ts` (Map lazy `ip→count`, `tryAcquire`/`release`, auto-bornée = 0 GC, `rejectedTotal`). Config **`http.wsMaxConnectionsPerIp`** (`null` DÉFAUT = OFF, `runtimeMutable`). `configureWsConnectionLimit()` au `onReady`+`onConfigChanged`. Dans `onWebsocketUpgrade` : IP résolue **1 fois** si `rateLimiter||#wsConnCounter` armé ; `tryAcquire` → au-delà `429` HTTP avant le 101, sinon `req.socket.once("close", …release)` (le socket que `ws` enveloppera ensuite) (compteur capturé en closure → décrémente TOUJOURS la bonne instance après reconfiguration ; `once` fire garanti à la fermeture = 0 fuite). Banc `run.sh ws-conn-cap` (`NF__HTTP__WSMAXCONNECTIONSPERIP=3`).
- **⚠️ Délégation (doc)** : F6c est **PAR PROCESS** (1 pod). Un vrai plafond **global/IP** = **ingress/LB** (nginx `limit_conn`, HAProxy `sc_conn_cur`, annotation k8s), qui voit tout le trafic + rejette avant le fd/TLS + couvre tous les pods. **Cloud-native : laisser `null`, déléguer à l'edge.** N'activer que sur bare-metal/VPS SANS ingress (défense en profondeur). C'est le choix des frameworks matures (`ws`/Express : rien + « use a reverse proxy »).
- **Perf** : F5/F6c ne touchent QUE `onWebsocketRequest` (1×/connexion, PAS le hot-path HTTP ni le chemin message WS). Désactivés (défaut) = 1 lecture de champ + tests `!== null`, 0 alloc/0 listener. Prouvé : `memory.test` 9/9 inchangé.
- **Banc e2e wire** : `.claude/skills/nodefony-load-test/scripts/ratelimit-e2e.mjs` (câblage réel HTTP : transition 200→429 depuis une fenêtre fraîche + `X-RateLimit-*` + `Retry-After`). Prérequis serveur : `NF__HTTP__RATELIMIT__ENABLED=true NF__HTTP__RATELIMIT__MAX=5 NF__HTTP__RATELIMIT__WINDOWS=5 bash .claude/skills/nodefony-start-server/start.sh`.
- Tests : `tests/unit/rateLimit.test.ts` (fenêtre, 429/Retry-After, reset, **isolation par clé** anti-contournement, éviction FIFO, gc, état vierge lazy).

## Profiler — dev-only

- `src/profiler/Profiler.ts` : UN ring buffer `Map<requestId, ProfileEntry>` PAR PROVENANCE (`aggregate.ts#profileLane`, seule règle) — `app` (cap 500), `tooling` `/nodefony/…` (100), `asset` relayé `/_vite/…` (100) ; éviction insertion-order DANS l'anneau. Raison : un chargement de la console relaie ~380 modules Vite → dans un tampon commun, il chassait en secondes les profils de l'application ET ceux des trames de la console. `collect(ctx)` = snapshot fin de requête (phases/route/controller/user/traceparent/status + **queries ORM**) ; un `requestId` vit dans UN seul anneau ; `get`/`recent`/`since` lisent les trois (ordre de collecte = `seq`). `isToolingUrl` = `profileLane !== "app"` (filtre de l'agrégation `observe`). **Borné** (pas de fuite, validé).
- **Seam ORM `queries` BRANCHÉ** : `handleHttp` alloue `context.profilerQueries = this.profiler ? [] : null` (**dev-only, 0 alloc prod**) et passe la **même réf** dans la payload ALS (clé `queries`). Les adapters ORM y poussent via `RequestContext.pushQuery()` ; `collect` lit `ctx.profilerQueries` au teardown (teardown est **hors bulle ALS** → on lit la réf sur le context, jamais `RequestContext.get()`). `queries` reste `undefined` si vide (contrat preserved). Tests Profiler +2.
- **Porte SOCKET — l'unité profilée est l'INVOCATION, pas la connexion** (`src/profiler/FrameProfile.ts`). Un `WebsocketContext` vit pour la connexion : ses `phases` (tableau + index par NOM) et son `requestId` ne peuvent pas décrire une frame parmi N — y empiler les phases donnait une timeline **cumulative** ET une croissance sans borne (le Resolver y poussait `initialize` à CHAQUE frame du pont). `WebsocketContext.beginFrame(method, url)` ouvre un `FrameProfile` (id `<requestId de la connexion>.<n° de frame>` par `frameRequestId` du cœur — LUE par `frameIndexOf`, jamais un motif recopié ; compteur `#frameSeq`), `collectFrame(fp)` le passe au Profiler. **`FrameProfile` satisfait structurellement ce que `collect()` lit d'un contexte** → aucune modification du Profiler (`kind: "ws"` sortait déjà de `ctx.type`). `null` si ni profiler ni timing (prod) = 0 alloc.
- **Redirection des phases** : `WebsocketContext` **override** `phaseStart`/`phaseEnd` → si une invocation est ouverte (lue dans l'ALS `RequestContext.payload.invocation`), la phase va dans SON tableau ; sinon (handshake) comportement de base. **Le chemin HTTP n'est pas touché** (0 risque de régression sur le hot path). L'index d'une frame est un **scan arrière**, pas une `Map<nom,idx>` → une phase ré-entrante est supportée (la table par nom écraserait la 1ʳᵉ occurrence).
- Buffer ORM par frame : le kernel refusait de l'allouer au handshake (« cumulatif sur N messages, donc mensonger ») — **par invocation il redevient exact** (`FrameProfile.profilerQueries` passé en `queries` de l'ALS par le pont). Mesuré : la porte socket ne paie ni `parse`, ni `firewall`, ni `send` (donc pas `saveSession`), mais paie une phase **`identity`** (re-validation `token.isValid()` = lecture du store de session, à CHAQUE frame).
- **Lecture suivie** (`Profiler.ts#Profiler.since`) : `collect` numérote (`seq`, croissant) ; `cursor` = dernier numéro ; `since(c)` → `{entries, cursor, lost}` sans copier le tampon. `lost = (dernier − c) − rendus` : EXACT, éviction comme écrasement d'un `requestId` réutilisé. Contrat structurel `IProfilerReader` (`cursor`/`since`/`get`), résolu par NOM `"profiler"` (devkit).
- **Agrégation** (`aggregate.ts#createProfileAggregator`) : règle UNIQUE (outils MCP, demain Studio). Accumulateur borné (256 durées/route en réservoir, 200 formes SQL, 10 erreurs). UNE population « par requête » = servies et chronométrées (`IRouteStats.served`, statut < 400 sans exception) ; N+1 et formes SQL sur TOUTES. `action.self` = action − union(phases imbriquées + SQL). `sqlShape` masque toute valeur (SQL et descripteur mongoose). `isFailedProfile` = règle de « requête en erreur » : 5xx, ou exception sans statut ou sur 2xx/3xx — un 4xx n’en est JAMAIS une, même porteur d’une exception (un 401 lève une `AuthenticationError` : le compter ferait chercher une panne là où manque une identité). ⚠️ `ProfileEntry.url` est ABSOLUE (`http://hôte:port/chemin`) : filtrer par chemin = `urlPath()`, jamais `startsWith("/…")` (le filtre d'outillage n'a jamais mordu ainsi).
- ⚠️ Constaté : une réponse SSE **abandonnée par le client** n'est pas profilée (ni journalisée par `logRequest`) ; menée à son terme, si.
- Hook : `http-kernel` teardown (`this.profiler?.collect(ctx)` avant `clean()`), résolu container `"profiler"` à onReady, **null en prod** (module l'instancie dev-only dans `index.ts` onKernelBoot → `environment !== "production"`). ⚠️ **Bug `"prod"` vs `"production"`** : comparait `"prod"` — valeur INEXISTANTE (`setEnv` normalise en `"development"`/`"production"`/`"test"`) → `"production" !== "prod"` toujours vrai → Profiler (+ timing `Context.ts`, pretty-logger) tournait **EN PROD** : perf (JS pipeline 24.5→18.5 %) **+ sécu** (`/nodefony/profiler/api/*` exposé = fuite d'info). **Règle : comparer `"production"`, jamais `"prod"`** (cf `request-logger.ts`, `Context._timingEnabled`).
- Data-plane : `createProfilerAdminApi(profiler)` → namespace `profiler` → `GET /nodefony/profiler/api/recent` (+`?limit` ≤ 200, +`?connection=<rid>` = les SEULES frames de cette socket, filtrées sur tout l'anneau — la connexion elle-même n'a JAMAIS de profil, `GET /{rid}` d'une connexion = 404) / `GET summary` = `aggregateProfiles(profiler.since(0).entries)` (rapport par route, à la demande, déclaré AVANT `{id}`) / `GET /{id}` (404 si absent) / `DELETE recent`. Tests `tests/unit/{Profiler,ProfilerAdminApi}.test.ts`.
- **Seam SÉCURITÉ `security` BRANCHÉ** (radiographie) : `context.profiling = this.profiler !== null` (booléen, posé HTTP + handshake WS) = le TÉMOIN que lisent les producteurs de trace hors http. `@nodefony/security` alloue alors `context.securityTrace: ISecurityTrace` (`authenticator`/`outcome`/`reason`/`user`/`roles`) — contrat porté par `interfaces/IContext.ts` car **http ne peut pas importer security** (cycle) : http porte le champ, security le remplit (même pattern que `profilerQueries` ← adapters ORM). `collect` fusionne la ZONE (`ctx.security`, ce qui était POSSIBLE) et la TRACE (ce qui s'est PASSÉ) → `ProfileEntry.security`. `undefined` hors zone. **Raison d'être** : le chemin de succès du firewall n'émet AUCUN audit (délibéré) → sans ça, une requête qui passe ne dit ni sa zone ni son authenticator.
- ⚠️ **`ProfileEntry.user` ne peut PAS venir de `context.user`** en zone : le token vit dans l'ALS, illisible au teardown où `collect()` tourne → `readUser()` retombe sur `securityTrace.user` (sinon une requête authentifiée s'affiche « anonyme » tout en portant des rôles).
- `ProfileQuery.startMs` (posé par les adapters drizzle/mongoose, même horloge que `PhaseTiming.startMs`) → le SQL se PLACE dans le waterfall (une requête de session apparaît DANS la barre `firewall`), au lieu de flotter en liste.

## URL de requête — objet PARESSEUX + fast-path (`src/context/http/urlFastPath.ts`)

- **`request.url` est un GETTER** : l'objet `URL` n'est construit qu'au premier accès. Le ctor ne
  parse plus rien sur le chemin nominal (le double parse — concat `scheme://host/target` puis
  `new URL` — coûtait **3,6 µs/req**, 1ᵉʳ poste après F-A/F-F/F-C).
- **Ce que le hot path lit à la place** : `request.pathname` et `request.search` (strings),
  `request.href` (sérialisation, = `sUrl` sur le fast-path), `request.scheme` (posé par
  `getFullUrl`, plus par `url.protocol`). `request.hasParsedUrl` dit si l'objet existe.
  Consommateurs migrés : `Route.cleanPathname` + `Router.resolve` (routing), `Firewall.isSecure` +
  `SecuredArea.match` (zones), `HttpContext.url`/`setScheme`, `buildMetaData` (`href` d'abord).
- **🔴 CONTRAT DE SÉCURITÉ** : `pathname` porte TOUJOURS la forme normalisée WHATWG. `splitTarget`
  n'accepte la découpe que si elle est prouvablement l'IDENTITÉ du parse (whitelist par composant) ;
  tout ce que WHATWG transformerait fait **bail-out** → `new URL` immédiat au ctor. Refusés :
  dot-segments et leurs formes `%2e`, `\`, `//`, `%`, non-ASCII, et côté autorité
  (`isCanonicalAuthority`) majuscules, IPv6, formes IPv4-like (`127.1`, `0x7f.0.0.1`, `2130706433`),
  punycode, label vide, port par défaut ou à zéro de tête.
- **Pourquoi ce niveau d'exigence** : la normalisation est ce qui protège le matching de zones. Une
  découpe laxiste ferait lire au firewall un chemin brut que le router résout — la requête
  atteindrait la route protégée en échappant à sa zone. Preuves : `tests/unit/urlFastPath.test.ts`
  (équivalence exhaustive par caractère vs `new URL`) + `tests/http/url-fastpath.attack.test.ts`
  (red-team : 7 formes d'évasion → 401 exact, réciproque liveness → 200).
- **Écrire une URL** : passer par `setUrl()`, qui resynchronise `sUrl`/`pathname`/`search`/`scheme`.
- **Nom d'hôte** : découpé UNE fois au ctor (`hostnameOf` de `domainMatcher.ts` = avant le 1ᵉʳ `:`, crochets IPv6 gardés = `URL.hostname` d'une autorité canonique ; champ privé
  `#rawHostname` + sa source `#rawHostSource`). `getHostName()` garde son ordre : `#url.hostname`
  (réécrit par `setUrl`/getter `url`) > argument > en-tête RELU — le cache n'est servi que si
  l'en-tête relu est la même chaîne que la source. Jamais comparer à `this.host` (public,
  réassignable). Preuve : `tests/unit/requestHostname.test.ts` + différentiel `urlFastPath.test.ts`.
- **`setContentType`** : résolution `mime-types` mémorisée (`resolveContentType`, Map bornée à 64).
  Seules les résolutions POSITIVES entrent : une app peut enrichir `mime.types` à chaud.
  Poser `request.url` seul laisserait le routing sur l'ancien chemin.
- **HTTP/2** : `getRawTarget()` (`:path`) et `resolveScheme()` (`:scheme`) sont les deux seuls
  overrides — `getFullUrl` est commun.

## Sonde perf in-situ — `NF_PERF_PROBE=1` (outillage banc)

- Compteurs hrtime cumulés par requête HTTP : `enterScope` / `new HttpContext` / `leaveScope` + tranches internes fabrique (ctor `Service`, queue ctor `Context`, lookup `upload`, `new Request`+`Response`, queue ctor `HttpContext`). Flag lu 1× au chargement (`http-kernel.ts` module-level) ; éteinte = branche morte, 0 coût. Canal = `globalThis.__nfPerfProbe` (sous-marques dans `Context.ts`/`HttpContext.ts`, `t0` posé/effacé par la fenêtre — WS hors fenêtre ne compte pas).
- Dump : `GET /nodefony/kernel/bench/probe` (`BenchController`, monté sous `NF_BENCH_ROUTE=1` — vit dans framework car `@nodefony/test` absent en prod), `?reset=1` = RAZ (à faire APRÈS warmup). Protocole + verdict de référence : skill `nodefony-load-test` → `references/ab-perf-mono-prod.md`.

## PrettyRequestLogger

- `PrettyRequestLogger implements IRequestLogger` (`service/pretty-request-logger.ts`)
- Format 1 ligne human-friendly (dev) : `GET 200 /api/test 12.3ms 127.0.0.1 [a1b2c3d4]` (ANSI couleurs)
- Status colorisé : 2xx vert, 3xx jaune, 4xx jaune-bold, 5xx rouge
- requestId tronqué à 8 chars (premier bloc UUID, suffisant visuellement)
- Duration formatée : `12.5ms` < 1s, `1.23s` >= 1s, `0.42ms` < 1ms
- Activation : `httpKernel.setRequestLogger(new PrettyRequestLogger())`
- WS : prefix `WS  ` + `[protocol]` si présent
- Severity status-based (consomme `severityFromStatus` de P3.3)
- Tests unit : `PrettyRequestLogger.test.ts` (11 tests)

## JsonAuditLogger error enrichi

Extension de l'`AuditErrorEntry` :

- `{ name, message, code?, errorType?, stack?, cause? }` — récursif
- **stack** conditionnel : par défaut activé si `NODE_ENV !== "production"`, override via `new JsonAuditLogger({ includeStack: true|false })`
- **cause chain** : sérialise `error.cause` récursivement (Error{cause:Error{cause:...}}})
- **`maxCauseDepth`** : default 5 — protège contre cycles + log oversize
- **`errorType`** : pull depuis `nodefonyError.errorType` (Phase 1 domain classifier)
- Cycles safe : `cause` cyclique = stop net à depth max, pas de crash
- Tests : 6 nouveaux dans `AuditLogger.test.ts` (stack/no-stack, cause chain, depth cap, errorType, circular safe)

## JsonAuditLogger

- `JsonAuditLogger implements IRequestLogger` (`service/audit-logger.ts`)
- Activation : `httpKernel.setRequestLogger(new JsonAuditLogger())` (singleton stateless)
- 1 PDU JSON canonique/req — msgid = `"audit"`
- Format `AuditLogEntry` : `{ts, requestId, userIdentifier, type:"http"|"ws", scheme, method, url, status, durationMs, remoteAddress, host, userAgent, hasAuthorization, hasCookie, phases?[], error?{name,message,code}, protocol?}`
- **P3.3** : `severityFromStatus(s)` exporté — 200/301→INFO, 404/405→WARNING, 500/502→ERROR
- **P3.4** : flags `hasAuthorization`/`hasCookie` (boolean) — **valeurs JAMAIS loggées**
- `userIdentifier` lu sur `context.userIdentifier` (posé par le pare-feu pour tout jeton authentifié). JAMAIS l'ALS : l'audit s'écrit au teardown, hors bulle (`Context.logRequest`). Même source que `Profiler.readUser`.
- `durationMs` = `context.stopClock()` — la SEULE durée de requête (cf « Horloge de la requête »)
- WS : ajoute `protocol`
- Tests unit : `nodefony/tests/unit/AuditLogger.test.ts` (18 tests : shape JSON, redaction, severity, phases, error)
- **Débloque** : P3.2 pretty formatter, P3.5 erreur enrichie, P10.9 Studio logs streaming SSE/WS

### Audit sampling — L3 perf

- Opt-in `log.requestLogger.sampleRate` (défaut `1` = tout loguer). `N>1` = 1 req 2xx/3xx sur N, **toujours** ≥400 + erreurs.
- Gate = `JsonAuditLogger.shouldSample(ctx, err)` (méthode optionnelle de `IRequestLogger`), appelée par `Context.logRequest()` **AVANT** `renderHttp` → skip = 0 objet/0 `JSON.stringify`.
- Compteur **déterministe** modulo (pas de RNG — cohérent L2) ; les ≥400/erreurs n'avancent PAS le compteur (cadence 2xx stable). Clamp `<1`/NaN→1.
- Câblé via `applyRequestLoggerFromConfig` (passe `sampleRate` à `JsonAuditLoggerOptions`). Pretty/Default loggers = pas de `shouldSample` ⇒ toujours loguer.
- `log.requestLogger.exclude` (préfixes de chemin, 3 formats) : `request-log-filter.ts#excludeRequestPaths` ENVELOPPE le logger retenu au boot (seulement si liste non vide ⇒ 0 coût sinon). 1 RegExp compilée (`compilePathPrefixes`, `/hls` ⇒ `/hls` + `/hls/…`, jamais `/hlsx` ; 21-28 ns vs 28-52 ns `startsWith`, A/B mesuré) sur `request.pathname` (normalisé WHATWG). Garde = `audit-logger.ts#alwaysAudited` (erreur, ≥400, RPC en échec, méthode non sûre) — MÊME règle que l’échantillonnage. Lecture écartée ⇒ compteur `sampleRate` NON consommé. `setRequestLogger` remplace aussi l’enveloppe.
- Micro-bench dist : `renderHttp` ~1365 ns/req vs `shouldSample` ~10 ns ; sampleRate=20 → poste audit 1365→78 ns/req (-94%). Défaut **iso-perf**. +7 tests sampling.

## RequestContext (ALS)

- `RequestContext` exporté depuis `nodefony` core (`src/runtime/RequestContext.ts`)
- API : `RequestContext.run(payload, fn)`, `.get()`, `.getRequestId()`, `.getUser()`, `.getAuthenticatedUser()`, `.getUserId()` (= `getAuthenticatedUser()?.id ?? null`, aucune clé à part), `.getScope()`, `.requireScope()`, `.set(key, value)`
- Slot `scope` = `context.container`, posé aux 2 `run` de `HttpKernel` (HTTP ; WS handshake → messages) + pont `api.request` (`ctx.container instanceof Scope`, jamais un cast : racine ≠ scope). Micro-bulle `Context.log()` SANS scope, voulu. `getScope()` écarte un scope refermé → hooks `onAfterResponse` le voient OUVERT (avant `leaveScope`), une continuation post-réponse non
- AsyncLocalStorage lazy : 1 instance partagée, créée au premier `.run()`. Aucun coût si jamais utilisé.
- Payload type : `RequestContextPayload { requestId, scheme?, user?, token?, traceparent?, … }` (forme FERMÉE)
- Wrap dans `HttpKernel.handleHttp` (après `createHttpContext`+`onCreateContext`, AVANT `parse` phase) avec `{requestId, scheme}`
- Wrap dans `HttpKernel.handleWebsocket` (avant `onConnect`) idem
- Perf : Node 22+ ALS = ~50-100 ns/request, 0 régression mesurable
- Routes test : `/nodefony/test/als/{now,async}`
- Tests intégration : `nodefony/tests/integration/request-context.test.ts` (6 tests : match contextId, X-Request-Id override, scheme, propagation cross-await, isolation 10 concurrent)
- **Débloque** : P3.1 audit log (requestId dans chaque log même hors context), P6.8b décorateurs `@IsGranted` (récup `user` global type-safe), P13.4 RealtimeService (RequestContext pour TCP/UDP/Unix sockets)

## RequestLogger pluggable

- `IRequestLogger` interface : `renderHttp(ctx, error?)` + `renderWebsocket(ctx, error?, protocol?)` → `{text, severity, msgid}`
- `DefaultRequestLogger` (`service/request-logger.ts`) — singleton, stateless, **zéro alloc per-request**
- Format inchangé : `URL : ... FROM : ... ORIGIN : ... ID : <uuid>` + `Accept-Protocol` WS + couleurs cli-color
- Prod env : erreur single-line. Dev env : multi-line avec stack
- `HttpKernel.requestLogger: IRequestLogger = new DefaultRequestLogger()` (instance unique)
- `HttpKernel.setRequestLogger(custom)` / `.getRequestLogger()`
- `Context.logRequest` et `WebsocketContext.logRequest` délèguent : `this.httpKernel?.getRequestLogger().renderHttp(...)`
- Exporté dans `index.ts` : `DefaultRequestLogger`, `IRequestLogger`, `IRequestLogEntry`
- Préalable : P3.1 audit log canonique JSON, P3.2 pretty formatter, P3.10 NCSA/Combined transport

## Security hooks

3 hooks `fireAsync` au niveau `HttpKernel` (cohérent avec `onServerRequest`/`onCreateContext`) :

| Hook            | Quand fire                                                                                                | Payload                |
| --------------- | --------------------------------------------------------------------------------------------------------- | ---------------------- |
| `beforeResolve` | AVANT `handleFrontController` (HTTP + WS)                                                                 | `(context)`            |
| `afterAuth`     | APRÈS `firewall.handleSecurity()` SUCCESS (HTTP + WS)                                                     | `(context)`            |
| `onAuthFailure` | APRÈS `firewall.handleSecurity()` THROW (HTTP + WS) — log-only erreurs, n'arrête pas le throw du firewall | `(context, authError)` |

- Listeners s'enregistrent via `httpKernel.on("beforeResolve", fn)` au `onKernelReady` du module security
- `onAuthFailure` est `.catch()` log-only — si un listener throw, l'erreur du firewall est tjs propagée (priorité)
- Invariant testé : `afterAuthCount <= beforeResolveCount` (auth est subset de toutes les requests)
- Pas de listener au niveau Context (fire-and-forget par request mal adapté pour services security globaux)
- Routes test : `/nodefony/test/hooks/{state,reset}` — counters singleton, listeners enregistrés dans `Test.onKernelReady()`
- Tests : `nodefony/tests/integration/security-hooks.test.ts` (6 tests)
- **Débloque Phase 6 Security** — firewall.ts peut se brancher proprement sans coupler `@nodefony/http`

## ErrorRenderer unifié HTTP+WS

- `IErrorRenderer` interface : `renderHttp(err, ctx) → {status, message, body, headers?}` + `renderWebsocket(err, ctx) → {code, reason}`
- `DefaultErrorRenderer` (`service/error-renderer.ts`) — singleton, stateless, **zéro alloc per-request**
- Préserve la shape JSON erreur legacy : `{code, message, error: HttpError.toJSON(), nodefony: {requestId, scheme, ...}, result: null}` — aucune régression
- WS APRÈS acceptation : code clamp 1000-4999 (1011 si HTTP-style code en phase connected), reason = `error.message`
- WS AVANT acceptation (`context.admission !== null`) : `toHandshakeStatus(code)` → statut HTTP du refus (4xx/5xx tel quel ; 1008/4003→403, 1002/1003/1007→400, 4004→404, 4001→401, 1013→503, 1009→413, autre→500) + `response.handshakeHeaders` (`WWW-Authenticate`…) — réciproque de `toWsCloseCode`, banc `unit/wsCloseCode.test.ts`
- `HttpKernel.errorRenderer: IErrorRenderer = new DefaultErrorRenderer()` (instance unique)
- `HttpKernel.setErrorRenderer(custom)` pour override (hide stack en prod, RFC 9457, auth challenge headers...)
- `HttpKernel.getErrorRenderer()` pour lecture
- Exporté dans `index.ts` : `DefaultErrorRenderer`, types `IErrorRenderer`, `IErrorHttpResult`, `IErrorWebsocketResult`
- Préalable : P1.7 hooks security (AuthFailureHandler), P3.5 erreur enrichie audit

### `schemaMismatchOf(error)` — détecteur UNIQUE « base en retard sur le code »

- Exporté depuis `index.ts` : il a des lecteurs HORS de ce paquet (rechargement d'instantané au boot,
  côté `@nodefony/security`). Deux reconnaissances du même fait divergeraient en silence.
- Rend une **force de signal**, pas un booléen : `"certain"` quand un code dédié le dit
  (`SCHEMA_MISMATCH_CODES` — PG `42703`/`42P01`, MySQL `ER_BAD_FIELD_ERROR`/`1054`/`ER_NO_SUCH_TABLE`/`1146`),
  `"probable"` pour SQLite (code générique `SQLITE_ERROR` + message préfixé `no such table:` /
  `no such column:`, cf `SQLITE_SCHEMA_PREFIXES`), `null` sinon.
- **Chaque lecteur choisit son seuil.** Le corps d'erreur n'accepte que `certain` (il nomme des tables
  à un client — une aide fausse coûte plus cher que pas d'aide) ; un appelant qui sait déjà ce qu'il a
  demandé accepte `probable` (il ne publie rien, il décide de ne pas hurler).
- Descend jusqu'à 5 `cause` (Drizzle enveloppe tout dans un `DrizzleQueryError` au `code` indéfini),
  borne qui protège aussi des cycles. Ne tourne que sur une erreur déjà levée — zéro coût nominal.
- Le `hint` du corps d'erreur reste **dev-only** : `isProduction()` est évalué AVANT, la
  reconnaissance ne tourne même pas là où son résultat serait jeté.

## Abort signal — Context.signal

- `Context.signal: AbortSignal` (getter lazy) — alloue `AbortController` + branche listener AU PREMIER ACCÈS
- **Zéro overhead par défaut** : si jamais lu, aucune allocation
- HTTP : `request.once("close")` → si `request.complete === false` → `abort()` (client a fermé avant fin)
- HTTP : si déjà aborted quand `signal` accédé (post-mortem) → signal directement aborted (sécurité late-subscribe)
- WS : `WebsocketContext.onClose()` → fire `onFinish` → handler kernel appelle `context._abortIfPending("WebSocket closed")`
- `_abortIfPending(reason?)` méthode interne idempotente — used by HttpKernel pour aborter sans lire signal
- Distinction `finish` vs `close` côté HttpKernel : seul `close` sans finish prior abort le signal
- Reason propagée via `signal.reason` (Error message lisible)
- Routes test : `/nodefony/test/abort/{wait,state,reset}` — counters singleton
- Tests : `nodefony/tests/integration/abort-signal.test.ts` (5 tests)

## Aborted requests + 499 interne

- Client parti avant la FIN de la réponse (`!responseEnded`, écouteur `close` de `createHttpContext`) : `_abortIfPending` + `response.statusCode = 499` (« client closed request ») — avant tout octet OU en plein flux (SSE abandonné, outil MCP annulé : la spec MCP Streamable HTTP fait de cette fermeture l'annulation). Statut d'erreur déjà posé (≥ 400) conservé.
- **499 = observabilité PURE** : reflété dans request-log + profiler, **JAMAIS écrit sur le socket** (déjà mort). `statusCode` = champ du wrapper `HttpResponse`, jamais celui de Node.
- Profil : `durationMs` = `ctx.stopClock()` (arrondi µs) — même valeur que le journal d'accès ; un appel coupé (499) dure jusqu'au `close`, plus jamais ≈ 0.
- **Horloge de la requête** (`Context.ts#Context.stopClock`) : 1 `performance.now()` au ctor (tête, dès que `_timingEnabled` est résolu), 1 au PREMIER `stopClock()` — posé en tête de `HttpKernel.teardownHttp` (`close` = dernier octet remis, ou client parti ; mesure d'OTel `http.server.request.duration` et de nginx `$request_time`) ; WS : à la ligne d'accès du handshake. Journal d'accès (JSON + lisible), profiler, trace verbose LISENT, jamais ne relisent l'horloge. Mesurée PARTOUT par défaut (production comprise, mode `"clock"`) ; `timing.enabled: false` → `null`, 0 horloge. Coût : 2 lectures d'horloge (~63 ns chacune), 2 nombres sur le contexte. `FrameProfile` : même contrat (naissance → `finish`). Ne JAMAIS recalculer une durée depuis `phases`.
- Test : `nodefony/tests/http/client-abort-499.test.ts` (journal `GET  499 …/abort/wait` + profileur : SSE abandonné → 499, durée ≥ délai de départ).

## Request timeout — 2 couches distinctes

- **Couche réseau** : `requestTimeout` (config `http/https`, défaut 30s) = délai ABSOLU de réception → anti-slowloris. **HTTP/1.1** : natif Node (408 brut + ferme, hors pipeline). **HTTP/2** : `node:http2` n'a que des délais d'INACTIVITÉ → borne du framework, `src/servers/receiveDeadline.ts#ReceiveDeadline` (anneau + UN balayage `unref` par serveur, 0 minuteur/requête, ~30 ns/réception), armée dans `http-kernel.ts#HttpKernel.serveHttpRequest` sur la seule branche h2 qui LIT un corps (GET, `bodyStream`, h1 = 2 comparaisons). Échéance → `request.abortBody(408)` (`Parser.fail` / prise multipart, chemin du 413) → `onError`. Expire dans ]délai, délai + 1 s]. Anneau : sous charge capacité + minuteur GARDÉS (anti-churn), rendus au premier tour sans réception.
- **Corps non lu = UNE entrée, `closeUnfinishedRequest()`**, appelée par `onError` AVANT le rendu (l'en-tête h1 doit partir avec). **HTTP/2** (`Http2Response`) : tampon jeté (`resume`), puis après `finish` `http2StreamGrace.ts#closeStreamAfterGrace` : UN `PING` PAR SESSION couvre tous les flux en attente (arrivés pendant un PING en vol → couverts par le suivant) ; à l'écho, `RST_STREAM NO_ERROR` (RFC 9113 §8.1) SEULEMENT si `stream.state.remoteClose` est faux (client qui émet encore ou muet). = une GRÂCE d'un aller-retour, PAS une garantie (§6.7 : l'écho passe avant les autres trames ; une DATA encore en file chez le client peut arriver après — le RST reste conforme §8.1). grpc-go / Go `net/http2` / nginx coupent AUSSITÔT sans PING : le PING est à NOUS, motivé par Node qui répond avant de lire les DATA en route. 🔴 JAMAIS de coupe immédiate : un `RST_STREAM` soumis pendant que la réponse attend dans la file de nghttp2 la fait JETER (RFC 9113 §8.1 : RST « after sending a complete response ») — l'ancien repli « `ping` → `false` (10 en vol) = coupe » perdait 22 réponses sur 32 refus simultanés (`unit/http2StreamGrace.test.ts`). Session en fermeture gracieuse (`session.closed`, délai d'inactivité/arrêt) : plus de PING possible ET la session attend ses flux → coupe à `setImmediate` (banc #765 `http2-receive-timeout.test.ts`). Un flux au corps NON consommé, Node le ferme seul : un test de grâce doit faire `stream.resume()`, sinon il ne prouve rien. Couper dès `finish` = le client Go qui envoie son corps juste après ses en-têtes lit `stream error … NO_ERROR; received from peer` (conformité Connect, 4 cas). `request.complete` inutilisable : la compat ne le passe à `true` qu'au corps CONSOMMÉ. Coût : chemin d'erreur seul, 1 entrée `WeakMap` par session tant que des flux attendent, 1 PING par aller-retour et par session. **HTTP/1.1** (`HttpResponse`) : corps DÉCLARÉ ≤ `UNREAD_BODY_DRAIN_LIMIT` (256 Kio) → rien, Node le vide (`_dump`) et garde la connexion ; au-delà ou `transfer-encoding` → `connection: close` + `lingerBeforeClose` (fermeture attardée RFC 9112 §9.6 : `destroySoon` de CETTE socket remplacé par `end()` + destruction après `UNREAD_BODY_LINGER_MS` de silence). Sans l'attente, Node détruit la socket sous les écritures du client → `EPIPE`, réponse jamais lue (vécu : `resilience.test.ts` 5 Mo). Décision sur la longueur ANNONCÉE, jamais en attendant le corps. Partagée avec les refus gRPC (ADR-0026 D5). **Aussi sur RÉPONSE RÉUSSIE d'une route `bodyStream`** : `HttpResponse.writeHead` → `settleUnreadStreamBody()` (route `bodyStream` + corps pas `complete` → `closeUnfinishedRequest`) — sans elle Node `_dump` SANS BORNE en keep-alive (#1270). HTTP/2 : rien à ajouter, Node ferme seul le flux non consommé (`RST_STREAM NO_ERROR`, constaté Node 26) ; témoin `integration/bodyStreamBounds.test.ts`.
- **404 sans lire le corps** : `serveHttpRequest` saute `request.initialize()` quand `resolver.resolve !== true` (404, 426) — le refus part sans attendre le corps. Le 405 est LEVÉ par `Router.resolve` dans `routeHttpRequest`, avant l'étape du corps. Conséquence : sur un chemin inconnu, `requestEnded` reste `false` et `onRequestEnd` (événement du contexte) ne part pas — personne ne lit ce corps.
- **Couche pipeline** : `responseTimeout` (Nodefony) armé via `HttpContext.setTimeout()` → socket idle → `onTimeout` event → **`_abortIfPending("Request timeout")` (annule `ctx.signal`)** PUIS `httpKernel.onError(503)` → errorRenderer — 503 sur h1 ET h2 (RFC 9110 §15.6.4 ; 408 = réception, rejouable ; 504 = passerelle). Délai PAR ROUTE : option `responseTimeout` (`Route.ts#RouteOptions.responseTimeout`, validée 0..2³¹−1 à la déclaration) → `IResolvedRoute.responseTimeout` → `HttpContext.ts#HttpContext.rearmTimeout` après résolution (h2 : `setTimeout(ms)` SANS rappel, garde l'écouteur unique). Route gRPC : `rpc.expire()` (4), jamais 503. `ByteStream` source muette garde 504 (amont = passerelle).
- Sondes test : `/nodefony/test/timeout/{probe,state,reset}` (la sonde re-arme un socket timeout court via `ctx.response.response.setTimeout(ms, cb)` + `fire("onTimeout")`). Test : `nodefony/tests/http/timeout-abort.test.ts`.

## Controller initialize() — moment + error boundary

- **Moment (asymétrie de transport)** : HTTP = instancié dans `Resolver.executeAction`, APRÈS CSRF/session/firewall/`@IsGranted` (le kernel n'appelle que `prepareFrontController`) → un 401/403 n'exécute NI la DI NI `initialize()`, et le hook voit l'identité. WS = instancié au handshake (`handleFrontController`) AVANT `connect()` donc avant le firewall (le controller porte le protocole + dernière fenêtre pour la réponse de handshake) → pas d'identité ; mise en place authentifiée = au handshake (`execute(null)`). Les GARDES, elles, sont jugées avant `admission.accept()` par `resolver.authorizeAction()` (#596) ; l'action de handshake reprend le verdict (`Resolver.preAuthorized`, consommé 1×), chaque message est rejugé. Verrou : `tests/http/pipeline-order.test.ts` (mouchard `SecureController.initialize()` lu via `/nodefony/test/pipeline-order/probe`).
- `Resolver.newController` → `await controller.initialize()` ; un throw remonte `HttpContext.handle()` reject → `handleHttp` catch → `onError` → 500 JSON cohérent, serveur sain (pas de hang).
- Verrou : `LifecycleController` (module test) dont `initialize()` throw toujours, route `/nodefony/test/lifecycle/init-crash`. Test : `nodefony/tests/http/lifecycle-init-crash.test.ts`.

## Post-response hook — Context.onAfterResponse

- `Context.onAfterResponse(fn: (ctx) => void | Promise<void>): void`
- Fire-once per context, dédup HTTP `response.on("finish")` vs `response.on("close")` via `_afterResponseFired` flag
- Handlers await en série dans `_runAfterResponse()` — exceptions swallow + log (un handler qui throw ne bloque pas les autres)
- Late subscribe (après fire) → fn exécutée sur microtask
- WS : trigger via event `onFinish` déjà fire dans `WebsocketContext.onClose()`
- Insertion : entre `logRequest()` et `fireAsync("onFinish")` (avant `clean()` / `leaveScope()`)
- Routes test : `/nodefony/test/after/{incr,multi,throw,state,reset}` — counters singleton
- Tests : `nodefony/tests/integration/after-response.test.ts` (6 tests)
- Préalable : P3.1 audit log canonique, P2.2 tear-down déterministe, P2.3 aborted requests (signal)

## Lifecycle Timing — Context.phases

- `Context.phases: PhaseTiming[]` — instrumentation pipeline, rempli par HttpKernel
- API : `context.phaseStart(name)` / `context.phaseEnd(name)` — `performance.now()` (perf_hooks)
- Mode résolu par `resolveTimingMode(enabled, environment)` (`context/timingMode.ts`) : `null` → `"clock"` en production (durée seule), `"phases"` ailleurs ; `true` → `"phases"` partout ; `false` → `"off"` (ni durée ni phases)
- Phases **désactivées par défaut en `environment === "production"`** — opt-in via `timing.enabled: true` (la durée, elle, reste mesurée)
- Quand désactivé : `phases` = shared `EMPTY_PHASES` frozen singleton, `phaseStart/End` noop, aucune `Map` allouée
- `_phaseIndex: Map<string,number>` lazy alloc au premier `phaseStart` (pas dans le constructor)
- `phaseEnd` idempotent (re-call = noop)
- Phases canoniques instrumentées dans `http-kernel.ts` :
  - `parse` : `context.request.initialize()` (handleHttp)
  - `resolve` : `router.resolve(context)` (handleFrontController)
  - `firewall` : `firewall.handleSecurity(context)` (onRequestEnd + handleWebsocket)
  - `action` : `context.handle()` (handleHttp + handleWebsocket) — **reste ouverte pendant le controller** (endMs/durationMs null si lecture depuis l'action)
- `PhaseTiming { name; startMs; endMs?; durationMs? }` — type dans `interfaces/IContext.ts`
- Route exemple : `/nodefony/test/timing` (DefaultController) — retourne phases JSON
- Tests : `nodefony/tests/integration/timing.test.ts` (7 tests)
- Préalable : P2.1 (audit log timing), P3.7 (mode trace verbose)
- WS hérite via classe de base — phases dispos sur `WebsocketContext`

## Body parsing — drain OBLIGATOIRE avant lecture

- `@Body` lit `request.body`, rempli par les parsers (`ParserJson`/`ParserQs`/`ParserXml`).
- **`body` = LE corps parsé** (champ de `HttpRequest`, aucun alias), UN seul sens dans tout le framework (celui d'`IAdminRequest` et de l'écosystème) : le CORPS, jamais un paramètre d'URL. 3 chemins, même valeur — `controller.body`, `request.body` (`Request.ts#HttpRequest.body`), `request.request.body` (posé sur la requête Node à `fireRequestEnd`). `query` = paramètres d'URL SEULS (`Request.ts#HttpRequest.query`) : URL et corps ne fusionnent jamais. Banc : `decorators.test.ts` « body-alias ».
- **`files` = vide PARTAGÉ et gelé** (`NO_FILES`, `Request.ts#HttpRequest.files`, accesseur `readonly`) : une requête sans upload n'alloue aucun tableau ; le 1er fichier alloue `#uploads` (`createFileUpload`). Gelé ⇒ ne peut pas porter le fichier d'une requête vers la suivante. Banc : `unit/requestFiles.test.ts`.
- **`body = {}` et `query = {}` restent ALLOUÉS par requête, VOLONTAIREMENT** : du code applicatif les modifie légitimement (`this.query.page ??= "1"`, un hook qui complète `body`). Un vide partagé serait soit gelé (le code plante), soit non gelé (une requête écrit dans l'objet de la suivante = fuite entre utilisateurs). Ne PAS les rendre paresseux sans accesseur dédié.
- **Le corps DOIT être entièrement reçu avant de parser** : `Parser.parse()` (base) fait `await this.ended()` (attend `end`) PUIS `Buffer.concat(chunks)`. `initialize()` fait `await parser.parse()` AVANT de fire `onRequestEnd` → le controller lit un `body` complet.
- 🐛 **2 bugs corrigés** (révélés par `decorators-response.test.ts`/`body-content-types.test.ts`) :
  1. **`Request` ctor attachait `on("data")` (compteur `dataSize` MORT, jamais lu)** → flux en flowing mode dès la construction → les chunks s'écoulaient AVANT que le parser (attaché tard dans `parseRequest`) ne les voie → `body` vide. **Listener + champ supprimés.**
  2. **base `Parser.parse()` ne drainait pas + `initialize` n'`await`ait pas `parser.parse()`** → Qs/Xml lisaient des chunks partiels/vides (JSON marchait déjà : drain+await présents). Drain mutualisé dans la base + `await` ajouté.
- ⚠️ **Couvert par les UNIT tests** (`unit/parser.test.ts`) ET intégration — l'intégration seule ne voyait pas le bug Qs/Xml (aucun test n'envoyait d'urlencoded). Le mock unit marque `stream.readableEnded=true` (corps livré en synchrone).

## WS Flow (critique)

1. serveur HTTP(S) émet `upgrade` → `attachUpgradeDispatch` (proxy → `websocketUpgradeRefusal` 404/400/429/503 → `websocketHandshakeProblem` 400) → `admit(req, UpgradeAdmission)`
2. `http-kernel.onWebsocketUpgrade(req, admission, type)` → quotas IP (429 HTTP) → `enterScope` → `handleWebsocket(scope, req, admission, type)`
3. `createWebsocketContext(scope, req, null, type)` → `context.admission = admission` (aucune socket encore)
4. `onConnect()` : hôte (421) → origine (403) → `beforeResolve` → `handleFrontController()` (route + protocole, controller instancié) → `startSession()`
5. pare-feu `handleSecurity` (401 + `WWW-Authenticate` / 403) → `resolver.authorizeAction()` (gardes → 403)
6. `admission.accept()` → **101** (`wss.handleUpgrade`) ; `null` = client parti → `releaseOrphanWsScope`
7. `trackPong(ws)` → `context.acceptConnection(ws)` → `connect()` (écouteurs close/error/message, `AsyncResource.bind`) → `handle()` = `Controller.execute(null)` (verdict repris)
8. `ws "message"` → `handleMessage` → `Controller.execute(message)` (gardes rejugées par message). **`handleMessage` ne rejette JAMAIS** : `ws` n'attend pas sa promesse. Erreur de routage/`onMessage` → 1011 + ERROR ; erreur de l'ACTION → ERROR (route, ID ; pile en `debug` seulement), socket OUVERTE — `reportMessageError`, via le noyau si le contexte est déjà `clean()`. Un rejet relancé ici deviendrait un `unhandledRejection` : WARNING sans route ni ID au filet du CLI. Action synchrone : aucun `await` (`isPromise` avant). Gate : scénario « WS messages whose action fails ».

`WebsocketResponse.setHeader` APRÈS acceptation : sans effet, SAUF sous une invocation du pont (`RequestContext.renderSink`) où `Retry-After` seul va au puits de l'invocation (servi en `error.data.retryAfter` par realtime) — jamais à la connexion, jamais un autre en-tête. Banc `unit/wsBridgeStatus.test.ts`, bout en bout `websockets/ws-bridge-rendered-action.test.ts`.

Toute erreur de 3 → 5 : `onError` → `context.refuseHandshake(toHandshakeStatus(code))` → statut HTTP + `handshakeHeaders`, scope libéré. Jamais de 101 avant le verdict (#596).

## Durcissement WS — heartbeat (G2) + backpressure (G1) + fragmentation/latence (G3)

`ws@8` n'a **0 keep-alive natif** (≠ ancienne lib `websocket` theturtle32 qui pingait/droppait seule via **1-2 timers PAR connexion** = anti-pattern). Les knobs `keepaliveInterval`/`keepaliveGracePeriod` (Zod) étaient déclarés mais **non câblés** (config menteuse) → recâblés.

- **Helper `service/servers/wsHeartbeat.ts`** : `startHeartbeat(server,opts)` = **1 SEUL `setInterval`/serveur** (jamais 1/conn), `unref` + `clearInterval` au `terminate()`. `trackPong(ws)` par conn = **1 listener `pong` + 2 `number`** (`_nfLastPong`/`_nfPingedAt`), **0 alloc/tick**. Tick = `max(250, min(interval,grace))`.
- **Sémantique** : ping tous les `keepaliveInterval` (déf. 20s) ; `terminate()` (close abrupt, pas `close()` — pair mort, pas de handshake) si pas de pong sous `keepaliveGracePeriod` (déf. 10s). Half-open réclamé en ~`interval+grace`. RFC 6455 §5.5.2 (pair **MUST** pong) / §5.5.3 (pong non sollicité OK → `trackPong` rafraîchit sur **tout** pong). `keepaliveInterval<=0` → désactivé (`null`).
- **Câblé ws + wss** : `createServer`→`startHeartbeat` ; `handleWebsocket`→`trackPong(ws)` juste après `admission.accept()` ; `terminate`→`clearInterval`. Coût = **2 timers fixes** (5151+5152), constant quel que soit N connexions.
- **Options `ws@8` désormais TOUTES déclarées+câblées** (Zod) : `perMessageDeflate`(false, anti zip-bomb)/`skipUTF8Validation`(false, §8.1)/`autoPong`(true, §5.5.2)/`maxPendingAutoPongs`(60, coupe un pair qui inonde de pings sans lire — DoS mémoire de ws < 8.23 ; `unit/wsPingFlood.test.ts`)/`maxFragments`(16 384)/`maxBufferedChunks`(262 144) — les deux parades anti-DoS de ws 8.21 /`allowSynchronousEvents`(true)/`maxPayload`(1 MiB, durci vs 100 MiB ws). **Gate** `unit/wsOptionsAlignment.test.ts` : instancie le serveur ws, exige que CHAQUE option réglable soit déclarée avec le défaut de ws — écart voulu nommé dans `HARDENED` (`maxPayload`, `closeTimeout`) ; une option neuve de ws le fait tomber. Construction unique `upgradeDispatch.ts#createNodefonyWebSocketServer` : `{...options, noServer:true, clientTracking:true, handleProtocols}` — `noServer`+`clientTracking` **forcés** (upgrade via proxy inverse ; broadcast()+heartbeat). `keepalive*` = knobs Nodefony, **pas** options ws (ws les ignore) ; `closeTimeout` est lu par Nodefony ET par ws, même sens (5 s vs 30 s chez ws).
- **Backpressure SORTANTE (G1, LIVRÉ)** : `Response.send()`/`broadcast()` gatent via `decideSend(ws,max,policy)` (`src/context/websocket/wsBackpressure.ts`) **AVANT** `client.send()`. Lit `ws.bufferedAmount` (O(1)), **0 alloc sous le seuil** (nominal inchangé). Config Zod `maxBackpressure` (déf **4 MiB**, `0`=off) + `backpressurePolicy` `drop`(déf)|`close`. `drop` = saute la frame (client reste connecté, dégradable, idéal broadcast/télémétrie) ; `close` = `close(1013)` « Try Again Later ». Compteur `_nfDrops` lazy/socket (sonde) + **WARNING 1×/conn** au 1er drop. Seuil/politique relus depuis `wss.options` (ws conserve nos clés via le spread). `coalesce` = couche **canal realtime**, PAS transport. Démo live : flood 17.6 MiB à un lecteur `paused` → drop à 4 MiB, socket reste OPEN, 0 OOM.
- **Fragmentation + latence + deflate (G3, LIVRÉ — 0 code prod, `ws` gère déjà)** : (b) **fragmentation RFC §5.4** testée (`tests/websockets/websocket-fragmentation.test.ts`) — `ws` réassemble ; message fragmenté → echo complet, **ping interjeté entre fragments** → pong (autoPong) **sans corrompre** le réassemblage (croise G2). Frames fabriquées via `ws.Sender.frame` (import namespace — pas dans `@types/ws` ni sur le default ESM). (a) **latence** : banc RTT p50/p95/p99 (`tests/load/ws-latency-load.test.ts`, 500 micro-frames séquentielles, lossless + p99 < 100 ms). (c) **audit `perMessageDeflate`** : `ws` borne la **décompression** par `maxPayload` (`RangeError 'Max payload size exceeded'` → close) → **zip-bomb mitigé** (notre 1 MiB) ; défaut `false` = 0 décompression ; `maxFragments` (ws, déf 128k) borne le **nombre** de fragments (anti-DoS). **Chantier WS = 3/3 trous fermés.**

## Durcissement cycle requête V1/V2/V5 + fast path T1/T3/T4

- **V1 sécu (`0860a48`)** : body cap → **413** (`maxBodySize` Zod) ; origin check HTTP ; **anti-CSWSH** WS (origin sur upgrade).
- **V2.1 (`55405ff`)** : logs d'events lifecycle **gatés boot-time** (0 closure/format si sink inactif).
- **T1 (`fd7107e`, +10,8 % RPS A/B)** : audit nominal **gaté boot-time** quand sink log = null — `JsonAuditLogger` n'est plus construit/appelé par requête si personne n'écoute. Re-check au switch de driver.
- **T3** : timeout socket h1 = **0 écouteur sur la socket** — UN écouteur `timeout` par SERVEUR (`HttpContext.ts#routeSocketTimeout`, branché par `server-http`/`server-https` ×2) route vers le contexte actif (WeakMap) + re-arm **conditionnel**. ⚠️ JAMAIS de 2ᵉ écouteur par connexion sur un émetteur où Node en pose déjà un (`timeout`…) : `EventEmitter` alloue alors `[existing, listener]` par connexion, site toujours survivant que V8 PRÉTENURE → le graphe de chaque requête part au vieux tas (régime GC dégradé, ~1 démarrage/3, +45 % CPU/req ; constat : `--trace-gc-nvp`, `"gc":"mc"` > 3). ⚠️ piège : node RÉ-ARME `socket.setTimeout` aux transitions keep-alive (`server.timeout` 120 s ↔ `keepAliveTimeout` 5 s) → tout état « 1× par socket » peut être écrasé dès la req 2 → check conditionnel par requête. Poste résiduel = node-interne (prix de la feature 408).
- **T4 (`5a37a0b`, structurel)** : churn listeners/req — 1 seul `once("close")` au teardown, `_onTimeout()` direct, `fireRequestEnd()` ; ~4 onceWrappers + 5 closures + 2 removeListener supprimés/req. ⚠️ vécu : `replace_all` d'un call site vers la méthode fraîchement extraite = récursion infinie (s'exclure soi-même).
- **V5 RFC (`fd28a82`/`023fd5e`/`1aaa6f2`)** : teardown blindé (hook `onFinish` qui throw ne fuit plus de scope DI) ; **Host mismatch → 421** ; broadcast WS binaire ; Range RFC 9110 (416/ignore/clamp) + `destroy()` ReadStream ; `new Promise(async executor)` aplatis. Bonus : hang `super.send` http2 corrigé.
- **Contrat retours controller (`044df1d`)** : scalaires auto-JSON (RFC 8259), `Buffer` direct.
  `null`/`undefined` = **« l'action envoie elle-même »** → `waitAsync` (PAS un corps vide — un retour nul
  sur un 200 qui n'envoie rien PEND jusqu'au timeout). **SAUF statut sans corps** (204/205/304, RFC 9110) :
  là, `null` = « rien à dire » → réponse vide envoyée (sinon un `@Delete @HttpCode(204) { return null }`
  timeoutait alors que la suppression avait eu lieu). Resolver côté framework, 6 tests.

## Validation (Zod) → 422 — `service/error-renderer.ts`

`DefaultErrorRenderer.toHttpError()` reconnaît une erreur de validation et rend **422** (Unprocessable
Content, RFC 9110 §15.5.21) — **pas 400** (le corps a été parsé : c'est son CONTENU qui viole le contrat)
ni 500. Corps : `error.fields = [{field: "author.email", message, rule}]` → le client sait QUEL champ
corriger. Message = résumé lisible (le message zod natif est un JSON verbeux) ; **stack d'origine conservée**.

- **Reconnaissance STRUCTURELLE** (`name === "ZodError"` + `Array.isArray(issues)`), **jamais `instanceof`** :
  une app peut embarquer sa propre copie de zod (résolutions npm multiples) → `instanceof` échouerait en
  SILENCE et la validation retomberait en 500. Même parti-pris que le duck-typing d'`isPromise`.
- `fields` est porté par le **HttpError lui-même** (c'est LUI que `renderHttp` sérialise via `toJSON()` des
  props propres — l'erreur enveloppée n'est PAS parcourue). Piège vécu : posé sur l'erreur interne = absent du corps.
- Couvre **HTTP ET WS** (un seul point) : côté WS le 422 → close **4004** via `toWsCloseCode`, jamais 1011
  (sinon le client reconnecte en boucle comme sur une panne serveur).
- **0 coût hot path** : ne s'exécute que sur une erreur déjà levée (vs un `try/catch` dans le Resolver).

## Gotchas critiques

**Vocabulaire du transport — QUATRE champs, TROIS lectures** (`IContext.ts#ProtocolName`) :
`type` (`http`|`websocket`) = la famille que traite le contrôleur ; `scheme` = schéma VU PAR LE
CLIENT ; `alpnProtocol` = protocole du saut local ; `serverType` (`http`|`https`|`ws`|`wss`) =
serveur qui écoute. Config PAR SERVEUR (délai de réponse, politique d'origine WS, HSTS du TLS
local) → `serverType`. Sécurité vue du client (`__Host-`, transport des secrets) → `scheme`.
Mécanique de trame (classes HTTP/2) → `alpnProtocol`, en nommant `h2`/`h2c` (union ouverte :
un `h3` futur ne doit pas tomber dans la branche HTTP/2). ⚠️ Pour un WebSocket, `scheme` reste
celui du saut LOCAL (`wsUrl` bâti dessus, `Forwarded` non appliqué). Comparer un littéral est
gratuit (chaînes internées = égalité de pointeurs) — ne pas le « remplacer » par une table.

**`originUrl` = ACCESSOR, pas un champ** : backing `_originUrl` dans `Context`, getter PARESSEUX
dans `HttpContext` (construit à la 1ʳᵉ lecture — loggers ; `Origin: null`/malformé → repli
`new URL(this.url)`, jamais de throw : un `Origin: null` au ctor pendait la requête). NE PAS
redéclarer `originUrl` en champ d'instance dans une sous-classe : il masquerait le getter du
prototype. WS assigne via le setter (repli try/catch propre dans `WebsocketContext`).

**Hooks contexte gardés zéro-listener** : `onSend`/`onClose` (`HttpContext`), `onRequestEnd`
(`Request.fireRequestEnd`) ne paient l'appel `fireAsync` que si `listenerCount > 0` — le nom
d'event de la garde doit rester EXACT (une typo éteint le hook en silence ; verrous :
`unit/requestEndGuard`, `integration/context-hooks`). `#doSend` saute aussi `saveSession()`
sans session démarrée. `acceptParser` sans en-tête → singleton `ACCEPT_ANY` (lecture seule).

**IWsRequestExtension** : `IncomingMessage.url` = string. `Route.match()` fait `.pathname`. Fix : `WsIncomingMessage = IncomingMessage & { url: URL; query; path }` — assigné dans `WebsocketContext` constructor.

**ERR_INVALID_CHAR** : Node.js set `ServerResponse.statusMessage` natif AVANT validation → char invalide persiste même si `writeHead()` throw. Tous les writes suivants échouent en cascade (y compris timeout 30s). Fix : `safeMsg = statusMessage.replace(/[^\x20-\x7E]/g, "")` juste avant `ServerResponse.writeHead()` dans `Response.ts`.

**HttpError champs undefined** : `httpError.ts` est dans `@nodefony/http` qui est une dépendance de `@nodefony/framework` — import circulaire impossible. Le resolver se lit par `context.resolver`, typé `IRouteResolver` (contrat de http). Props : `this.controller = resolver?.controller?.name`, `this.action = resolver?.actionName`, `this.jsonResponse = \`${res.statusCode} ${res.statusMessage}\`.trim()`.

**Protocol WS** : `requirements.protocol: "echo-protocol"` → exact string match. Array `['a','b']` → header `"a, b"` → ne matche pas `"a"` → 1002. `requirements.protocol: ""` → accepte tout.

**Pipeline HTTP = SYNCHRONE par défaut, `MaybePromise<T>`** : `HttpKernel.handle/handleHttp`, `prepareFrontController`, `startSession`, le démontage (`teardownHttp`) et l'API d'envoi (`HttpContext.send/render/write/close`, `Response.send/write/end`, `Http2Response.send/end`, `Controller.render/renderResponse/renderJson`) rendent la VALEUR quand rien n'est attendu, une Promise seulement quand l'étape attend vraiment (store de session, hook `onSend`/`onClose`/`onServerRequest` avec écouteur, corps de requête, streaming chunké, flux HTTP/2). Patron : `const r = etape(); return isPromise(r) ? r.then(suite) : suite(r)` — JAMAIS `async` sur une étape du chemin GET. GET en production = **0 Promise** (garde `tests/load/promise-budget.test.ts`, budget 0 + témoin positif 404 ; compteur `tests/helpers/promiseCounter.mjs` ; la garde lit le `dist` → rebâtir `--force` après mutation). Contrat « étape synchrone → exception synchrone » : `HttpContext.send` sur réponse partie **lève** `Response Already sended`. Côté appelant : `await` toujours valable, `.then` chaîné interdit (TS le signale) → `Promise.resolve(x).then(…)`. Verrous de contrat : `unit/{httpKernelReturnContract,contextReturnContract}.test.ts`. Et toujours : JAMAIS `new Promise(async executor)` (2ᵉ Promise + `throw` avalés, Promise pendante à jamais). Seul `.catch` volontaire = `onAuthFailure` (log + avale pour ne pas masquer `authError`).

**Binary WS** : `context?.send(buf, "binary")` server-side ; `ws.send(Buffer)` client-side. Envois séquentiels : utiliser `wsCollectBinary(ws, n)` côté test (collect all then assert) — pattern `await` frame par frame timeout.

**Broadcast** : `context.broadcast(str)` → sockets de la MÊME route, émetteur compris. `BroadcastGroup` (`wsBroadcastGroups.ts`) : 1 `Set` par route ouverte et par serveur (`WeakMap<WebSocketServer, Map<clé, groupe>>`), clé = nom de route sinon chemin. Inscription dans `connect()` APRÈS l'écouteur `close` ; retrait dans `onClose` (groupe vidé → sorti de la table). Le contexte garde la référence (`broadcastGroup`) : diffusion = parcours `for…of`, 0 recherche (A/B : `for…of` < `forEach` < `wss.clients.forEach`). Jamais `wss.clients` : il mêle toutes les routes du port.

**url.parse interdit** : remplacé par `new URL(str, "http://localhost")` — `url.parse()` deprecated Node.js v22+.

**onConnection** dans http-kernel : `catch` silencieux — erreurs WS avalées, vérifier logs DEBUG.

**Activation session (plug runtime)** : plus de `startSession()`. Une session s'ouvre via l'**intent** déclaré `@UseSession({context?,readOnly?,eager?})` (framework, classe/méthode) **OU** un paramètre `@Session` **OU** un cookie de session existant (reprise L1). Point d'activation UNIQUE `HttpKernel.startSession(context)` (HTTP **et** WS, symétrique), lit `context.sessionIntent` (posé par le Resolver). Lazy : 0 session/0 write sinon (fin du `sessionAutoStart` global = le ×23). `Session.readOnly` → `save()` no-op. `cookie.hostPrefix` (`auto`|`true`|`false`) → préfixe `__Host-` sur scheme **effectif** (TLS, honore X-Forwarded-Proto si trustProxy). Cookie nommé via `Context.getSessionCookieName()` (lecture=écriture). `regenerateId()` = seam P6 (anti-fixation).

**Modèle de durée de vie session (NIST 800-63B / OWASP, schema `session`)** : **deux** timeouts distincts, enforcement 100 % serveur (le cookie reste session-only). `idleTimeoutS` (défaut 1800 = 30 min) = inactivité max depuis la dernière activité ; `absoluteTimeoutS` (défaut 43200 = 12 h) = âge max depuis création, **JAMAIS prolongé** (re-auth forcée même session active — borne un id volé). Plus de `maxLifetimeS` (nom PHP retiré). `isValidSession` applique les deux à la **lecture** (idle via `updated`, absolute via `created`) ; le GC purge sur les **deux bornes** (`storage.gc(idle, absolute)`). **Touch throttlé** = le cœur : `Session.touchIfNeeded()` (appelé par `SessionsService.saveSession` quand la session n'écrit pas son blob — propre OU `readOnly` dirty) prolonge l'idle sur l'activité HTTP **ET WS** sans réécrire le blob, **1 write/tranche** (mi-vie de l'idle) → une session ACTIVE (cas Studio WS read-only) ne meurt plus. Capacité optionnelle `ISessionStorage.touch?(id, idleS?)` : `files`=`utimes` (mtime=idle, birthtime=absolute), `drizzle`/`mongoose`=`updateOne updatedAt`, `redis`=`EXPIRE` (TTL natif glissant ; absolute honoré à la lecture). `RevocationGuardStorage.touch` respecte la pierre tombale (pas de prolongation d'une session révoquée). Perf prouvée prod : touch 4,4× moins cher que write (évite l'écriture SQLite synchrone). Banc d'attaque : `tests/unit/session-timeout.attack.test.ts`.

**Session storage = IoC** : `SessionsService` tient un **registre statique** (`registerStorage/getStorage/storageHandlers`) ; http n'importe AUCUN ORM. Chaque backend s'auto-enregistre au chargement (`files` par http ; `drizzle`/`mongoose` par leur module). Sélection via config `session.store` (casse-insensible). Events kernel `onRegisterSessionStorage` / `onSessionStorageReady`. Défaut reco = `drizzle`. Guide : [[guide session-storage]] (`docs/guides/session-storage.md`). ⚠️ appeler `registerStorage` rend l'import http VALEUR → externaliser `@nodefony/http` dans le rolldown.config du module fournisseur.

**HTTP/2 write-after-end** : sur réponse lente, le client abandonne / le stream se ferme → `stream.respond()`/`write()` sur stream détruit = `ERR_HTTP2_INVALID_STREAM` + `ERR_STREAM_WRITE_AFTER_END` (CRITIC). Fix : gardes `stream.destroyed/closed/writable` dans `Http2Response.writeHead/send/end` → skip DEBUG. (Relève de P2.3 aborted-requests.)

**Fichiers test** : chaque `.ts` dans `nodefony/tests/` doit commencer par `/// <reference types="node" />`.

## Tests — vitest (mocha retiré) — unit / intégration / charge

Runner unique = **Vitest 4**, 3 suites = 3 configs (séquentielles pour intég+load) :

- `npm test` = `vitest.config.ts` → `tests/unit/**` = **337** (composants purs, pas de serveur).
- `npm run test:integration` = `vitest.integration.config.ts` → `tests/{http,integration,routing,websockets}/**` = **400 +1 skipped** (serveur 5151/5152 requis). Plus de double-exécution unit (mocha parti).
- `npm run test:load` = `vitest.load.config.ts` → `tests/load/**` + `memory.test.ts` (charge/heap/leak/scopes).
- `npm run test:memory` = idem filtré sur `memory.test.ts` = **9** (le GATE).

```
unit/      : Cookie, Session, HttpError, Response, parser, trace, … (20 fichiers) — 337
http/ + integration/ + routing/ + websockets/  (42 fichiers)        — 400 (+1 skipped)
load/ + http/memory.test.ts  → npm run test:load (séquentiel)
```

`memory.test.ts` (gate, `vitest.load.config.ts`) — 9 tests ; deltas heap GC-noisy → mesurer sur **serveur frais** (pas de `--expose-gc`). `ws-messages-load > sustained < 30 MB` = **pré-existant rouge** (~120-160 MB, identique sous mocha avant migration, ≠ leak).

Configs vitest : `vitest.config.ts` (unit) / `vitest.integration.config.ts` / `vitest.load.config.ts` ; setup `vitest.setup.ts` (reflect + before/after). `fileParallelism:false` (serveur partagé). `import "mocha"` strippé partout, shim+fix-reflect+`.mocharc.*` supprimés.

## Admin data plane — `IAdminApi`

http = **2ᵉ producteur** du data plane admin Studio (1er = kernel). `createHttpAdminApi(module)` (`nodefony/service/HttpAdminApi.ts`) → enregistré dans `onKernelBoot` via `IAdminRegistry` du container (`this.kernel.container.get("adminBroker")`).

- **Import : SEULEMENT `IAdminApi`/`IAdminRegistry` depuis `"nodefony"`** — jamais `@nodefony/framework` (cycle). C'est tout l'intérêt du split `IAdminRegistry` (core) / `IAdminBroker` (framework).
- Endpoints (validés runtime) : `GET /nodefony/http/api/servers` (5 services serveur : type/scheme/protocol/address/port/family/ready) · `GET /nodefony/http/api/info` (serveurs prêts, ports, schemes, protocols) · `GET /nodefony/http/api/sessions` (état sous-système + `active` = count ; flag `deprecated` **retiré** — session = base auth web BFF).
- **Sessions admin** : `GET sessions/list` (pagination **SERVEUR** `?user&limit&offset`, défaut 50/cap 200 ; `total` absent + `nextCursor` présent sur backend curseur) · `POST sessions/{ref}/revoke` · `POST sessions/revoke-user/{identifier}` (logout-everywhere) · `GET sessions/mine` (self-service). RBAC `ROLE_NODEFONY_ADMIN` (défaut broker). **DTO redacté `ISessionSummary`** (jamais `Attributes`/`flashBag`/id brut) — id remplacé par **`ref = HMAC(secret, id)`** (`computeSessionRef`/`toSessionSummary`, fonctions pures testées ; secret = `this.secret` session). Champ **`current`** = la session qui émet la requête (`currentSessionRef()` lit le contexte de l'ALS, 1× par page) : seul moyen de DÉSIGNER une ligne — le client ne sait pas calculer le HMAC de son cookie, et dans `mine` toutes les lignes ont le même `user`. Mutations auditées via pont optionnel `auditService` (catégorie `session`, no-op si security absent).
- **Pagination NATIVE des sessions** (le standard `IPage`/`IPageQuery` du core) : `ISessionStorage.listPage?(ISessionListQuery)` + `countSessions?()` — **c'est `listPage` qui fait foi** pour `supportsEnumeration()` (absent → **501** honnête). Filtres portables `user` + `authenticated` (anonyme = `user` vide ; stocké `NULL` en SQL/Mongo → `{$null:…}`). Ordre contractuel `updatedAt DESC`, départagé par id. **Redaction par construction garantie sur `listPage`** (`Attributes`/`flashBag` toujours vides — SQL ne les SELECTe pas, mémoire/Redis les vident) ; `listAll?()` reste le dump cold-path, libre de les porter. Modes : **offset** (Drizzle via `paginate()` orm-core, Mongoose, mémoire → `total` exact) · **curseur** (Redis SCAN → `nextCursor`, pas de `total`, `countSessions` = **-1** = « inconnu » assumé).
- **Compteurs de tête** : `GET sessions/stats` → `{total, authenticated, anonymous, users}`, chacun `number | null`. **Endpoint SÉPARÉ de `sessions/list`** : ces nombres ne dépendent ni de la fenêtre ni de l'ordre, les rejouer à chaque tour de page coûterait 3 `COUNT` pour un résultat identique. Mêmes filtres que la liste (`SESSION_FILTERS`), et il **refuse** ce que personne ne lit ; les clés de fenêtre (`limit`/`offset`/`order`) sont admises et **sans effet** (le client envoie ici le même query string qu'à la liste). Service : `SessionsService.countSessionFacets(filtres)` = `countFacets(SESSION_FACETS, …)` (cœur) + `countDistinctUsers`. **`null` = le backend ne sait pas** (`-1` du store traduit) → la console affiche « — », jamais `0` (un zéro se lit comme une absence). Front : `fmtFacet` (UI kit `components/ui/pageQuery.ts`). 🔴 Un endpoint de compteurs **NE FILTRE PAS** la dimension qu'il décompose (`facetDimensions`, cœur) — ici le trou ne peut pas s'ouvrir, `SESSION_FILTERS` ne porte que `user` là où les facettes décomposent `authenticated` ; un test le verrouille.
- **`countDistinctUsers?()`** — « 400 sessions » n'est pas « 400 personnes ». Ce n'est **pas** un `COUNT` filtré mais une agrégation ⇒ **capacité de BACKEND** (déclarée par store, Redis rend `-1`), pas une facette du contrat. S'appuie sur `IRepository.countDistinct(champ, critère)` (orm-core) : `COUNT(DISTINCT col)` SQL / `$group`+`$count` Mongo / `Set` en mémoire. `NULL` non compté (l'anonyme ne fait pas un utilisateur). ⚠️ **Le décorateur `RevocationGuardStorage` doit le relayer** — une capacité perdue dans un décorateur affiche « inconnu » là où la base sait répondre (même piège que `sortableFields`).
- 🔴 **`user` et `authenticated` portent la MÊME colonne** (`authenticated` ≡ « `user` non nul ») : un critère AND-only n'en porte qu'une condition. Les stores SQL/Mongo **jetaient `authenticated`** quand `user` était fourni, là où le store mémoire appliquait les deux → même question, deux réponses selon le backend, et `?user=alice&authenticated=false` rendait les sessions d'alice comme « anonymes ». Contradiction ⇒ **ensemble vide** : `#criteria` rend `null`, l'appelant court-circuite sa requête. Garde dans le banc de contrat partagé.
- **Les compteurs prennent le FILTRE, pas la fenêtre** : `countSessions`/`countDistinctUsers` reçoivent `Partial<ISessionListQuery>` — un `COUNT` n'a pas de `limit`, et l'exiger obligeait l'appelant à inventer une valeur ignorée.
  ⚠️ **`SCAN COUNT` n'est pas un plafond** (Redis peut rendre plus de clés que demandé) → curseur **composite** `"<skip>:<curseurRedis>"` : on tronque à `limit` et on reprend dans le même batch. Même correctif appliqué à `RedisTokenStore` (bug identique, latent).
- **Parcours admin bornés** : `destroyByRef`/`destroyOwnByRef`/`destroyByUser` itèrent par pages de `SCAN_PAGE` (200) via `eachSessionRecord` — plus jamais de `listAll()` global. `destroyByUser` repasse **jusqu'à ce qu'un passage complet ne détruise rien** (`MAX_LOGOUT_PASSES`) : détruire pendant un parcours décale offset ET curseur faible → un seul passage en laisserait vivantes (prouvé par test). Méthodes `private` (soft TS) et non `#` : les tests d'orchestration instancient par `Object.create(prototype)`, qu'un brand check runtime rejetterait.
- **Bancs de contrat** (chez http, propriétaire du contrat, importés cross-package par les adapters) : `tests/support/sessionPaginationContract.ts` (partition sans trou ni doublon, borne `limit`, redaction, filtres, 2 modes) + `tests/support/sessionStoreContract.ts` (round-trip, `createdAt` insert-only, destroy idempotent, touch, gc par capacité `applicative`/`native-ttl`). Déroulés sur **6 backends réels** : mémoire + décorateur révocation (`tests/unit/session-pagination.test.ts`), Drizzle sqlite/PG/MariaDB/MySQL (greffé dans `session-store-contract.ts`), Mongoose, Redis (`session-store.test.ts` + TTL natif). Parcours façade multi-pages : `tests/unit/sessions-admin-paging.test.ts` (parc 450 > 1 page, 2 modes).
- Lecture défensive des services `server-{http,https,websocket,websocket-secure,static}` via `module.get(name)`.
- **Per-instance** : answers du process qui reçoit (LB route vers 1 pod). Header `x-nodefony-instance` posé par `AdminApiController` (convention `NF_INSTANCE_ID ?? pid`). Vue cluster = Redis P13. Cf [[project_multiprocess_scaling]].
- Stateless : aucun `startSession()`, lit l'user via ALS (futur JWT). Cf [[project_security_stateless_http_decision]].
- Détails contrat + broker : framework MEMORY.md « Admin data plane ».

## Deps clés

- `ws@8` — ESM : `import { WebSocketServer } from 'ws'` (jamais `Ws` default, jamais `Ws.Server`)
- `@fastify/busboy@3` — upload
- `serve-static@2` — static files

## Interfaces exportées

`nodefony/interfaces/` — tous dans `index.ts` barrel :

| Interface           | Fichier          | Contenu clé                                    |
| ------------------- | ---------------- | ---------------------------------------------- |
| `IContext`          | `IContext.ts`    | `requestId`, `type`, `scheme`, `method`, `url` |
| `IHttpContext`      | `IContext.ts`    | `handle()`, `render()`, `redirect()`           |
| `IWebsocketContext` | `IContext.ts`    | `connect()`, `send()`, `broadcast()`           |
| `IHttpKernel`       | `IHttpKernel.ts` | `handle()`, `onError()`, `isValidDomain()`     |
| `IRequest`          | `IRequest.ts`    | HTTP + WS request shapes                       |
| `IResponse`         | `IResponse.ts`   | HTTP + WS response shapes                      |
| `ICookie`           | `ICookie.ts`     | Cookie options + serialize                     |
| `ISession`          | `ISession.ts`    | Session CRUD + flash + meta                    |

## Domain matching (Host) — 2 étages (cf `src/context/domainMatcher.ts`)

- **`trustedHosts` (kernel, sécu AVANT routing)** : barrière Host anti-injection. Config Zod
  `http.trustedHosts` : `false`=domaine canonique + loopback (dev) · `true`=bypass (proxy
  cloud-native) · `string|string[]`=vhosts add. `compileTrustedHosts()` → `regAlias` ;
  `isValidDomain()`/`checkValidDomain()` → 401 si Host non trusté. Loopback dev =
  `localhost`/`127.0.0.1`/`[::1]` (IPv6 sérialisé canonique `[::1]` — WHATWG URL).
- **`domainAlias` SUPPRIMÉ** (ex-liste vhosts fine kernel) → remplacé par `trustedHosts`. La
  liste des vhosts SERVIS = `@Domain` côté framework (source unique), pas le kernel.
- **Politique de pattern UNIQUE** (partagée avec `@Domain`) : string exact ancré (`.` littéral) /
  `*` wildcard un-label (RFC 9525) / `RegExp` libre. ReDoS-safe (`[^.]+`, ancré). ~40 ns/req, 0 alloc.
- Exports publics : `compileDomainPattern(s)`, `compileTrustedHosts`, `isDomainAllowed`, types
  `DomainPattern`/`ITrustedHostsConfig` (réutilisés par `@nodefony/framework`).
