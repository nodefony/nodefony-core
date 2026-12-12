---
title: "Le pipeline d'une requête (HTTP et WebSocket)"
navTitle: Le pipeline d'une requête
lang: fr
module: "global"
topic: pipeline-requete
coverageModule: http
coverageFiles: "http-kernel,HttpContext,WebsocketContext,Context.ts"
section: "Architecture"
audience: [developer]
tags:
  [
    http,
    http2,
    https,
    websocket,
    pipeline,
    context,
    als,
    firewall,
    session,
    requestid,
    rfc6455,
  ]
version: "doc"
status: stable
updated: 2026-07-19
source: "docs/architecture/pipeline-requete.md"
---

# Le pipeline d'une requête (HTTP et WebSocket)

> Entre l'octet reçu par la socket et l'octet renvoyé au client, une requête traverse une suite
> d'étapes **ordonnées et nommées**. Cette page te dit exactement dans quel ordre passent le
> parsing, le routage, la sécurité, ton contrôleur et la fin de réponse — et pourquoi une
> connexion **WebSocket** traverse le **même** moteur. Tout est ancré sur
> `src/packages/@nodefony/http/nodefony/service/http-kernel.ts` et `nodefony/src/context/`.

📍 [Documentation](../index.md) › **Pipeline de requête**

## 🧠 Le modèle mental — un seul moteur, deux portes d'entrée

Ailleurs, le web (requête → réponse) et le temps réel (connexion → messages) sont **deux piles
séparées** : deux routages, deux sessions, deux façons de vérifier un droit. Le coût caché, c'est la
divergence — une règle corrigée d'un côté, oubliée de l'autre.

Nodefony fait entrer les deux par des portes différentes, puis les fait converger sur **un contexte
commun**, un **routeur commun** et un **firewall commun**. Écrire du temps réel redevient aussi banal
qu'écrire une route web.

```mermaid
flowchart LR
  Q["Requête"] --> A2["Porte HTTP<br/>onHttpRequest"]
  Q --> B2["Porte WebSocket<br/>onWebsocketRequest"]
```

Chaque porte ouvre un scope DI « request », puis les deux aboutissent au même Context (requestId, session, user, resolver), posé dans la bulle ALS.

```mermaid
flowchart LR
  S["scope DI<br/>request"] --> C["Context<br/>base commune"]
  C --> D["bulle ALS<br/>RequestContext"]
  D --> E["Router<br/>resolve"]
```

La suite est commune aux deux portes.

```mermaid
flowchart LR
  F["Firewall<br/>mêmes zones"] --> G["ton<br/>contrôleur"]
  G --> H1["réponse HTTP<br/>+ teardown"]
  G --> H2["trames WS<br/>close RFC 6455"]
```

## 📖 Lexique

| Terme            | Sens                                                                                         |
| ---------------- | -------------------------------------------------------------------------------------------- |
| Pipeline         | La suite ordonnée d'étapes qu'une requête traverse, de la socket à la réponse.               |
| Contexte         | L'objet-requête (`HttpContext` / `WebsocketContext`), tous deux dérivés de `Context`.        |
| Scope            | Sous-container d'injection créé **par requête**, libéré à la fin (voir Injection & portées). |
| ALS              | _AsyncLocalStorage_ : la « bulle » qui suit la requête à travers tout l'asynchrone.          |
| `requestId`      | Identifiant de corrélation d'une requête — présent dans les logs et dans la réponse.         |
| Resolver         | L'objet produit par le routage : route matchée, contrôleur, action, variables d'URL.         |
| Front controller | L'étage qui transforme une URL en (contrôleur, action) — ici `prepareFrontController()`.     |
| Handshake        | La poignée de main d'ouverture d'une WebSocket (une requête HTTP `GET` + `Upgrade`).         |
| Trame (frame)    | Un message WebSocket, après le handshake.                                                    |
| Teardown         | La fin de requête : log, profil, hooks d'après-réponse, libération du scope.                 |
| CSWSH            | _Cross-Site WebSocket Hijacking_ : ouverture d'une WebSocket depuis une origine tierce.      |
| Preflight        | La requête `OPTIONS` que le navigateur envoie avant un appel cross-origine (CORS).           |
| Probe            | Sonde d'orchestrateur (`/livez`, `/readyz`) qui teste la vivacité du process.                |
| `traceparent`    | En-tête W3C Trace Context, qui relie ta requête à une trace distribuée.                      |

## Qu'est-ce qu'un pipeline de requête

Un serveur ne fait pas « une » chose quand une requête arrive : il en fait **une dizaine**, dans un
ordre qui n'est pas négociable. Décoder les en-têtes avant de router. Router avant d'authentifier —
sinon on ne sait pas quelle politique appliquer. Authentifier avant d'exécuter — sinon la protection
arrive trop tard.

Le pipeline, c'est ce contrat d'ordre rendu explicite. Il répond à trois questions que tout
développeur finit par se poser :

1. **Où** brancher mon code pour qu'il voie ce dont il a besoin (l'utilisateur ? le corps parsé ?).
2. **Pourquoi** telle étape n'a pas eu lieu (mon firewall sur un fichier statique, par exemple).
3. **Comment** relier entre eux tous les logs d'une même requête.

## La vision Nodefony — un contexte, deux transports

`HttpContext` (`HttpContext.ts#HttpContext`) et `WebsocketContext` (`WebsocketContext.ts#WebsocketContext`) héritent de la
**même** base `Context` (`Context.ts#Context`). Cette base porte tout ce qui définit « une requête en
cours » : `requestId`, `session`, `user`, `resolver`, `sessionIntent`, le nonce CSP, les jetons CSRF,
le `traceparent` et la trace de décision du firewall (`Context.ts#Context.traceparent`).

Conséquence directe : un contrôleur ne sait pas — et n'a pas besoin de savoir — sur quel transport il
répond. HTTP/1.1, TLS, HTTP/2 et WebSocket convergent tous vers `router.resolve(context)` puis vers la
même instance de contrôleur.

Trois décisions structurent le reste.

**1. Le rejet coûte moins cher que l'acceptation.** Probes de santé, rate-limit et cap de connexions
sont traités **avant** toute allocation de contexte, de scope DI ou de bulle ALS
(`HttpKernel.onHttpRequest()`, `http-kernel.ts#HttpKernel.onHttpRequest`). Un flood est refusé au prix d'une recherche dans
une `Map`.

**2. Le routage précède le parsing.** `Router.resolve()` (`router.ts#Router.resolve`) est appelé **avant** de lire
le corps de la requête (`http-kernel.ts#HttpKernel.teardownHttp`). C'est ce qui permet à une action de recevoir le flux
brut plutôt qu'un corps déjà chargé en mémoire — et ce qui évite de payer le disque sur une route qui
n'est pas un fichier.

**3. Tout tourne dans une bulle.** `RequestContext.run()` (`RequestContext.ts#RequestContext.run`) ouvre un
`AsyncLocalStorage` autour de la suite du pipeline. Chaque saut asynchrone en aval — log, requête ORM,
décorateur de sécurité — retrouve `requestId`, `traceparent` et le contexte, **sans** qu'on les passe
en paramètre.

> [!IMPORTANT]
> Le contexte WebSocket vit pour **toute la connexion**, pas pour une trame. Son `requestId` est donc
> stable du handshake à la fermeture (`WebsocketContext.ts#WebsocketContext.beginFrame`) — c'est la clé qui relie entre eux
> tous les messages d'une même socket.

## 🚀 Démarrage rapide

Vue depuis une application générée par `nodefony create app`. Objectif : un contrôleur qui **observe
son propre passage** dans le pipeline, en HTTP **et** en WebSocket.

### 1. Le contrôleur qui se regarde passer

```typescript
// nodefony/controllers/PipelineController.ts — complet, compile tel quel
import { Controller, controller, Get, route } from "@nodefony/framework";
import { Context } from "@nodefony/http";
import type { HttpContext, WebsocketContext } from "@nodefony/http";
import { RequestContext } from "nodefony";

@controller("/pipeline")
class PipelineController extends Controller {
  constructor(context: Context) {
    super("PipelineController", context);
  }

  // `initialize()` tourne UNE fois, à la création du singleton (défaut) : rien
  // de propre à une requête ici — ni identité, ni route, ni session.
  async initialize(): Promise<this> {
    this.log("PipelineController créé", "DEBUG");
    return this;
  }

  @Get("/trace")
  async trace() {
    const ctx = this.context as HttpContext;
    // Ce hook tourne APRÈS le dernier octet envoyé — hors du chemin de réponse,
    // donc sans rien ajouter à la latence vue par le client.
    ctx.onAfterResponse(() => {
      this.log(`fin de requête ${ctx.requestId}`, "INFO");
    });
    return {
      // Exactement la valeur de l'en-tête `x-request-id` de la réponse.
      requestId: ctx.requestId,
      // Même valeur, lue depuis la bulle ALS : rien à porter sur `this`.
      depuisAls: RequestContext.getRequestId(),
      // Les étapes déjà chronométrées à cet instant.
      phases: ctx.phases.map((p) => p.name),
    };
  }

  // MÊME contrôleur, MÊME contexte de base : seule la déclaration change.
  @route("pipeline-ws", {
    path: "/ws",
    requirements: { methods: ["WEBSOCKET"] },
  })
  async ws(message: string | Buffer | null) {
    const ctx = this.context as WebsocketContext;
    // message === null → on est au HANDSHAKE ; sinon c'est une trame reçue.
    return this.renderJson({
      etape: message === null ? "handshake" : "trame",
      // Stable pour TOUTE la connexion — la clé de corrélation d'une socket.
      requestId: ctx.requestId,
      depuisAls: RequestContext.getRequestId(),
    });
  }
}

export default PipelineController;
```

(Wiring : `@controllers([PipelineController])` dans le module de l'app — `nodefony create controller`
le fait pour toi.)

### 2. Ce qu'on observe

```bash
# HTTP — l'identifiant de corrélation est réfléchi dans la réponse
curl -si http://localhost:5151/pipeline/trace | grep -i x-request-id
# x-request-id: 6f1c…

curl -s http://localhost:5151/pipeline/trace
# {"requestId":"6f1c…","depuisAls":"6f1c…","phases":["resolve","parse","initialize"]}
```

`depuisAls` vaut **toujours** `requestId` : c'est la preuve que la bulle ALS est ouverte autour de ton
action. Dans les logs du serveur, la même valeur apparaît sur chaque ligne émise pendant la requête.

### 3. Le même contrôleur, en WebSocket

```bash
# Handshake puis une trame, sur la MÊME route déclarée plus haut
npx wscat -c ws://localhost:5151/pipeline/ws
# < {"etape":"handshake","requestId":"a3d0…","depuisAls":"a3d0…"}
# > ping
# < {"etape":"trame","requestId":"a3d0…","depuisAls":"a3d0…"}
```

Le `requestId` ne change **pas** entre le handshake et la trame : le contexte WebSocket vit pour toute
la connexion.

## 🏗️ Le trajet HTTP, de l'octet reçu à l'octet renvoyé

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant S as node:http
  participant K as HttpKernel
  participant R as Router
  participant F as Firewall
  participant A as Ton contrôleur
  C->>S: requête
  S->>K: onHttpRequest — en-têtes de transport, probes, rate-limit
  K->>K: handle — ouvre le scope DI « request »
  K->>K: createHttpContext — pose l'unique on("close")
  K->>K: RequestContext.run — ouvre la bulle ALS
  K->>F: handleCors — preflight OPTIONS → 204 (fin)
  K->>R: resolve — route matchée AVANT le parse
  K->>F: applySecurityHeaders — CSP, Referrer-Policy…
  K->>K: fallback statique si aucune route
  K->>K: parse du corps (sauté si l'action veut le flux)
  K->>K: onRequestEnd — hôte, hook beforeResolve
  K->>A: prepareFrontController — MATCH la route, n'instancie RIEN
  K->>F: enforceCsrf → startSession → handleSecurity
  K->>A: ctx.handle — @IsGranted, PUIS instanciation + initialize(), PUIS l'action
  A-->>C: réponse
  S->>K: close → teardownHttp — log, profil, hooks, leaveScope
```

Le tableau ci-dessous est la même séquence, avec ce qui devient vrai à chaque étape.

| #   | Étape                  | Ancrage                                                                                    | Ce qui devient vrai                                              |
| --- | ---------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| 1   | `onHttpRequest()`      | `http-kernel.ts#HttpKernel.onHttpRequest`                                                  | en-têtes de transport posés (nosniff, frame, HSTS)               |
| 2   | probes de santé        | `HttpKernel.#respondHealth()` (`http-kernel.ts#HttpKernel.#respondHealth`)                 | `/livez` et `/readyz` répondent **sans** entrer dans le pipeline |
| 3   | rate-limit par IP      | `http-kernel.ts#HttpKernel.prepareFrontController`                                         | un flood est rejeté en 429, **sans** contexte ni scope           |
| 4   | `handle()`             | `HttpKernel.handle()` (`http-kernel.ts#HttpKernel.handle`)                                 | le **scope DI « request »** est ouvert                           |
| 5   | `createHttpContext()`  | `http-kernel.ts#HttpKernel.createHttpContext`                                              | le contexte existe ; le teardown est armé (`on("close")`)        |
| 6   | `traceparent`          | `http-kernel.ts#HttpKernel.handleHttp`                                                     | la trace W3C est résolue (héritée ou générée)                    |
| 7   | `RequestContext.run()` | `http-kernel.ts#HttpKernel.configureRateLimit`                                             | **la bulle ALS est ouverte** — `requestId` propagé partout       |
| 8   | CORS                   | `Firewall.handleCors()` (`firewall.ts#Firewall.handleCors`)                                | un **preflight** répond 204 et **sort** du pipeline              |
| 9   | routage                | `Router.resolve()` (`router.ts#Router.resolve`)                                            | `context.resolver` porte la route, le contrôleur, les variables  |
| 10  | en-têtes applicatifs   | `Firewall.applySecurityHeaders()` (`firewall.ts#Firewall.applySecurityHeaders`)            | CSP (avec le `@Csp` de la route), Referrer-Policy, COOP/COEP     |
| 11  | fallback statique      | `serverStatic` (`http-kernel.ts#HttpKernel.serverStatic`)                                  | **aucune route** matchée → le fichier est servi, fin du trajet   |
| 12  | parse du corps         | `request.initialize()` (`http-kernel.ts#HttpKernel.createHttpContext`)                     | corps et fichiers disponibles (sauté si flux brut demandé)       |
| 13  | `onRequestEnd()`       | `http-kernel.ts#HttpKernel.onRequestEnd`                                                   | hôte vérifié, hook `beforeResolve` tiré                          |
| 14  | front controller       | `HttpKernel.prepareFrontController()` (`http-kernel.ts#HttpKernel.prepareFrontController`) | la route est **matchée** ; rien n'est instancié encore           |
| 15  | CSRF                   | `Firewall.enforceCsrf()` (`firewall.ts#Firewall.enforceCsrf`)                              | une mutation cross-site est refusée (403)                        |
| 16  | session                | `HttpKernel.startSession()` (`http-kernel.ts#HttpKernel.startSession`)                     | `context.session` existe **si** la route ou un cookie l'exige    |
| 17  | firewall               | `Firewall.handleSecurity()` (`firewall.ts#Firewall.handleSecurity`)                        | `context.user` est résolu — ou 401/403                           |
| 18  | action                 | `HttpContext.handle()` (`HttpContext.ts#HttpContext.handle`)                               | **ton code s'exécute**, la valeur retournée est rendue           |
| 19  | teardown               | `HttpKernel.teardownHttp()` (`http-kernel.ts#HttpKernel.teardownHttp`)                     | log, profil, hooks d'après-réponse, **scope libéré**             |

### Trois ordres qui surprennent (et pourquoi ils sont ainsi)

**Le routage passe avant le parsing du corps.** Le match d'une route n'utilise que la méthode et
l'URL : il est donc « pur ». En le hissant avant le parse (`http-kernel.ts#HttpKernel.dispatchHttpRequest`), le kernel peut
décider de **ne pas** charger le corps quand l'action veut le flux brut — plus de pic mémoire sur un
gros téléversement. Le résolveur est ensuite **réutilisé**, jamais recalculé (`http-kernel.ts#HttpKernel.isWebsocketOriginAllowed`).

**Le statique est un repli, pas un préambule.** Le kernel tente la route d'abord ; ce n'est que
faute de route qu'il essaie le disque (`http-kernel.ts#HttpKernel.dispatchHttpRequest`). Une route d'API ne paie donc plus le
`stat` de `serve-static`. Corollaire important : un fichier servi **court-circuite tout ce qui suit**
— voir la mise en situation dédiée.

**Ton contrôleur n'est instancié qu'une fois la requête autorisée.** L'étape 14 se contente de
MATCHER la route — `prepareFrontController()` (`http-kernel.ts#HttpKernel.prepareFrontController`) pose `sessionIntent` et
`bypassFirewall`, que le point session et le firewall lisent juste après, et rien de plus. La
construction de l'instance et l'appel d'`initialize()` exécutent du code utilisateur et résolvent
des dépendances : ils vivent dans `Resolver.executeAction()`, **après** la garde `@IsGranted`
(`Resolver.ts#Resolver._pinController`), donc après CSRF, session et firewall. Un 403 court-circuite l'instanciation —
c'est ce qui rend la garde réellement Zero Trust, et non un contrôle posé sur un objet déjà
construit.

### Du retour d'action à l'octet

La valeur que retourne ton action n'est pas envoyée telle quelle :
`Resolver.returnController()` (`Resolver.ts#Resolver.returnController`) la normalise.

| Ce que l'action retourne      | Ce qui part sur le fil                              |
| ----------------------------- | --------------------------------------------------- |
| une chaîne / un `Buffer`      | envoyé tel quel                                     |
| un objet ou un tableau simple | **auto-JSON** (`application/json`)                  |
| un nombre / un booléen        | auto-JSON — un scalaire est un document JSON valide |
| une promesse                  | déroulée, puis re-dispatchée sur les cas ci-dessus  |
| une réponse déjà envoyée      | rien (l'action a géré l'envoi elle-même)            |
| une instance de classe        | **rien** — c'est le piège du hang, voir Pièges      |

## 🔌 Le trajet WebSocket — handshake, trames, fermeture

Un handshake WebSocket **est** une requête HTTP `GET` avec `Upgrade`. C'est pourquoi il traverse les
mêmes gardes — mais son contexte, lui, survit à la poignée de main.

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant W as lib ws
  participant K as HttpKernel
  participant X as WebsocketContext
  participant A as Ton contrôleur
  C->>K: GET + Upgrade
  K->>K: websocketUpgradeRefusal — aucune route WebSocket ? 404, pas de 101
  K->>K: onWebsocketUpgrade — rate-limit, cap connexions par IP → 429, pas de 101
  K->>K: scope DI « request » + createWebsocketContext — aucune socket encore
  K->>K: RequestContext.run — bulle ALS (handshake ET trames)
  K->>K: onConnect — hôte (421), garde d'Origin (403, anti-CSWSH)
  K->>A: handleFrontController — route WS résolue, contrôleur instancié
  K->>K: startSession
  K->>K: firewall — mêmes zones que HTTP → 401 / 403, pas de 101
  K->>A: authorizeAction — @IsGranted, @RequireScope → 403, pas de 101
  K->>W: admission.accept() → 101 — SEUL endroit d'où part l'ouverture
  K->>X: acceptConnection + connect() — branche close/error/message
  K->>A: context.handle() — le handshake appelle l'action (message = null)
  loop chaque trame
    C->>X: message
    X->>A: handleMessage → l'action, avec la trame
  end
  C->>X: close (ou erreur applicative)
  X->>K: onFinish — sauvegarde de session, leaveScope
```

| #   | Étape                  | Ancrage                                                                                      | Ce qui devient vrai                                                                                             |
| --- | ---------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 0   | refus avant `101`      | `HttpKernel.websocketUpgradeRefusal()` (`http-kernel.ts#HttpKernel.websocketUpgradeRefusal`) | chemin sans route WebSocket → **404** HTTP, jamais d'ouverture (RFC 6455 §4.2.2) ; handshake malformé → **400** |
| 1   | `onWebsocketUpgrade()` | `http-kernel.ts#HttpKernel.onWebsocketUpgrade`                                               | rate-limit du handshake et cap par IP → **429** HTTP, avant tout scope — et avant le `101`                      |
| 2   | scope + contexte       | `HttpKernel.createWebsocketContext()` (`http-kernel.ts#HttpKernel.createWebsocketContext`)   | scope DI ouvert, **aucune socket encore** ; `onFinish` armé pour le libérer                                     |
| 3   | bulle ALS              | `http-kernel.ts#HttpKernel.handleWebsocket`                                                  | ouverte pour le handshake **et** toutes les trames                                                              |
| 4   | hôte + Origin          | `HttpKernel.checkWebsocketOrigin()` (`http-kernel.ts#HttpKernel.checkWebsocketOrigin`)       | origine tierce refusée → **403** HTTP au handshake (anti-CSWSH)                                                 |
| 5   | front controller       | `HttpKernel.onConnect()` (`http-kernel.ts#HttpKernel.onConnect`)                             | route et protocole vérifiés, contrôleur instancié — toujours **avant** l'acceptation                            |
| 6   | session                | `http-kernel.ts#HttpKernel.startSession`                                                     | même point d'activation unique qu'en HTTP                                                                       |
| 7   | firewall               | `firewall.handleSecurity()` (`http-kernel.ts#HttpKernel.handleWebsocket`)                    | mêmes zones, mêmes rôles qu'en HTTP → **401** + `WWW-Authenticate` / **403**                                    |
| 8   | gardes de l'action     | `Resolver.authorizeAction()` (`Resolver.ts#Resolver.authorizeAction`)                        | `@IsGranted`, `@RequireScope`, step-up → **403** ; un verdict favorable vaut pour le handshake                  |
| 9   | acceptation            | `IUpgradeAdmission.accept()` (`upgradeDispatch.ts#IUpgradeAdmission.accept`)                 | **le `101` part ici**, et seulement ici ; client parti pendant la décision → rien à servir                      |
| 10  | `connect()`            | `WebsocketContext.connect()` (`WebsocketContext.ts#WebsocketContext.connect`)                | listeners `close`/`error`/`message` branchés                                                                    |
| 11  | handshake applicatif   | `WebsocketContext.handle()` (`WebsocketContext.ts#WebsocketContext.handle`)                  | ton action est appelée avec `message = null`                                                                    |
| 12  | trames                 | `WebsocketContext.handleMessage()` (`WebsocketContext.ts#WebsocketContext.handleMessage`)    | ton action est rappelée par message reçu — gardes rejugées à chaque message                                     |
| 13  | fermeture              | `WebsocketContext.onClose()` (`WebsocketContext.ts#WebsocketContext.onClose`)                | `onFinish` → session sauvegardée, **scope libéré**                                                              |

Tout refus des étapes 1 à 8 est rendu par `HttpKernel.onError()` → `WebsocketContext.refuseHandshake()`
(`WebsocketContext.ts#WebsocketContext.refuseHandshake`) : un **statut HTTP** porteur des en-têtes posés pendant la décision, et le
scope est libéré. Le client voit `connect()` échouer — jamais une connexion « réussie » puis fermée.

### Ce que les deux trajets partagent, et ce qui diffère

<!-- prettier-ignore -->
| Dimension | HTTP | WebSocket |
| --- | --- | --- |
| Contexte | `HttpContext` | `WebsocketContext` — **même base `Context`** |
| Durée de vie | une requête | **toute la connexion** |
| `requestId` | par requête | **par connexion**, stable jusqu'au close |
| Routage | `Router.resolve()` | le **même** `Router.resolve()` |
| Firewall | `handleSecurity()` | le **même**, câblé au handshake |
| Session | `startSession()` | le **même** point d'activation |
| CORS | oui (preflight) | **non** — remplacé par la garde d'`Origin` |
| Parse du corps | oui | **non** — la trame est la donnée |
| Fin d'échange | statut HTTP | **code de fermeture** RFC 6455 |
| Libération du scope | `on("close")` de la réponse | `onFinish` déclenché par le `close` de la socket |

> [!TIP]
> Le `AsyncResource.bind()` posé sur les listeners `close`/`message`
> (`WebsocketContext.ts#WebsocketContext.handleMessage`) est ce qui fait que la bulle ALS **survit aux trames** : elles arrivent
> à des tours de boucle d'événements ultérieurs, hors de la bulle d'origine. Sans ce bind, un log
> émis au message n'aurait plus de `requestId`.

## ⚙️ Mises en situation

### Situation 1 — « je veux exécuter du code avant chaque requête »

Le besoin : mesurer, enrichir, refuser — avant que ton contrôleur ne soit choisi. Il n'y a pas de
« middleware » à empiler : il y a des **points d'accroche nommés** sur le kernel HTTP, que tu branches
une fois, au boot du module.

```typescript
// dans le module de ton app — hook onKernelReady : tout est construit
override async onKernelReady(): Promise<this> {
  const httpKernel = this.get<HttpKernel>("HttpKernel");
  // Tiré après le parse du corps, avant CSRF, session et firewall (en WS : avant la résolution de route).
  httpKernel?.on("beforeResolve", (context: ContextType) => {
    this.log(`entrée ${context.method} ${context.url}`, "INFO");
  });
  return this;
}
```

Choisir son point d'accroche en cinq secondes :

| Tu veux…                                           | Point d'accroche            | Ce qui est déjà vrai                         |
| -------------------------------------------------- | --------------------------- | -------------------------------------------- |
| voir la requête brute, avant toute allocation      | `onServerRequest`           | rien — juste `request`/`response`            |
| enrichir le contexte dès sa création               | `onCreateContext`           | le contexte existe, l'ALS n'est pas ouverte  |
| agir avant CSRF, session et firewall               | `beforeResolve`             | route déjà matchée, ALS ouverte, corps parsé |
| réagir à une authentification réussie              | `afterAuth`                 | `context.user` est résolu                    |
| réagir à un refus d'authentification               | `onAuthFailure`             | l'erreur d'auth est disponible               |
| faire quelque chose après la réponse (une requête) | `context.onAfterResponse()` | la réponse est partie                        |

> [!WARNING]
> Sur le chemin HTTP, quatre de ces événements ne sont émis **que s'ils ont un abonné**
> (`listenerCount` : `http-kernel.ts#HttpKernel.dispatchHttpRequest`, `http-kernel.ts#HttpKernel.handleHttp`, `http-kernel.ts#HttpKernel.onRequestEnd`, `http-kernel.ts#HttpKernel.runFirewall`). C'est délibéré — sans abonné, zéro
> microtâche par requête. Cela ne change rien pour toi : abonne-toi, et ils partent.

### Situation 2 — « pourquoi mon hook n'est pas appelé sur les fichiers statiques ? »

Le symptôme : ton `beforeResolve` (ou ton firewall) voit passer `/api/users`, mais jamais
`/img/logo.png`. Ce n'est pas un bug : c'est l'**ordre**.

Le service statique est un **repli du 404**, tenté juste après le routage (`http-kernel.ts#HttpKernel.dispatchHttpRequest`).
Quand il sert un fichier, il termine la réponse lui-même — la suite du pipeline n'est jamais atteinte.

| Étape                         | Route API | Fichier statique servi |
| ----------------------------- | :-------: | :--------------------: |
| en-têtes de transport         |    ✅     |           ✅           |
| rate-limit par IP             |    ✅     |           ✅           |
| CORS                          |    ✅     |           ✅           |
| en-têtes applicatifs (CSP…)   |    ✅     |           ✅           |
| hook `beforeResolve`          |    ✅     |         **❌**         |
| CSRF · session · **firewall** |    ✅     |         **❌**         |
| ton contrôleur                |    ✅     |         **❌**         |

Ce qui en découle, et qu'il faut savoir : **un fichier statique n'est pas protégé par le firewall.**
Un actif qui doit être privé ne se sert pas depuis le dossier public — il se sert **par une route**,
derrière une zone protégée, en flux depuis ton contrôleur.

L'inverse est vrai aussi, et c'est une bonne nouvelle : les en-têtes de sécurité, eux, sont posés
**avant** le repli statique (`firewall.ts#Firewall.handleSecurity` appelé en `http-kernel.ts#HttpKernel.dispatchHttpRequest`) — donc présents sur
un fichier comme sur une réponse d'API.

### Situation 3 — « mon erreur ne remonte pas comme je crois »

Le besoin : comprendre ce que voit le client quand ton action lève une exception. La réponse dépend
du transport, et Nodefony fait la traduction pour toi.

```mermaid
flowchart LR
  T["throw dans<br/>ton action"] --> OE["HttpKernel<br/>.onError()"]
  OE -->|contexte HTTP| RH["renderHttp<br/>statut normalisé"]
  OE -->|WS connecté| WC["close<br/>code RFC 6455"]
  OE -->|WS non accepté| WR["reject<br/>handshake échoue"]
```

Pour un contexte HTTP, `renderHttp` regarde si la réponse est déjà partie.

```mermaid
flowchart LR
  RH["renderHttp"] --> SENT{"déjà<br/>commencée ?"}
  SENT -->|non| BODY["corps d'erreur<br/>JSON ou HTML"]
  SENT -->|oui| CL["fermeture<br/>rien d'écrasé"]
```

Côté HTTP, `HttpKernel.onError()` (`http-kernel.ts#HttpKernel.onError`) délègue à un **rendu remplaçable** : le
statut est normalisé (une erreur sans code devient 500), les en-têtes sont posés, puis le corps est
rendu — sauf si le client est déjà parti ou si l'envoi a commencé (`http-kernel.ts#HttpKernel.applyRequestLoggerFromConfig`). Tu peux
substituer ton propre rendu via `HttpKernel.setErrorRenderer()` (`http-kernel.ts#HttpKernel.setErrorRenderer`), par exemple
pour émettre du `application/problem+json`.

Côté WebSocket, deux moments, deux grammaires. **Avant l'acceptation** — hôte, origine, route,
protocole, session, pare-feu, gardes de l'action —, un refus est un **statut HTTP** au handshake
(RFC 6455 §4.2.2), jamais une ouverture suivie d'une fermeture : `toHandshakeStatus()`
(`WebsocketContext.ts#toHandshakeStatus`) rend un 4xx/5xx tel quel et traduit un code hérité (`1008` → 403,
`1002` → 400, `4004` → 404, `1013` → 503). Les en-têtes posés pendant la décision
(`WWW-Authenticate`, `Retry-After`) l'accompagnent.

**Après l'acceptation**, il n'existe plus de « statut » : il faut un **code de fermeture** valide, et la
plage est piégeuse (`0-999` refusé, `1004/1005/1006/1015` réservés non émissibles). `toWsCloseCode()`
(`WebsocketContext.ts#toWsCloseCode`) fait la traduction une fois pour toutes :

| Code applicatif / HTTP source                 | Code de fermeture WS | Sens (RFC 6455)                   |
| --------------------------------------------- | -------------------- | --------------------------------- |
| déjà valide (1000-1003, 1007-1011, 3000-4999) | conservé             | tel quel                          |
| 401 / 403 / 421                               | **1008**             | Policy Violation                  |
| 5xx / interne / absent / hors plage           | **1011**             | Internal Error                    |
| autre 4xx (ex. 404 levé par l'action)         | **4004**             | plage privée applicative (§7.4.2) |

En pratique : une action qui lève une erreur « 403 » PENDANT la connexion produit un `close 1008`
propre côté client ; la même erreur AU HANDSHAKE produit un `403` HTTP — sans que tu aies à connaître
l'une ou l'autre table.

Ces codes ne concernent qu'une socket **déjà ouverte**. Un chemin qu'aucune route WebSocket ne sert
n'ouvre jamais la socket : il reçoit un **404 HTTP** avant le `101` (RFC 6455 §4.2.2,
`HttpKernel.websocketUpgradeRefusal()`). La différence compte pour tout client qui teste « le serveur
répond-il ? » en ouvrant une socket — le client Vite le fait à chaque redémarrage, et une ouverture
suivie d'une fermeture lui faisait recharger la page trop tôt.

Un dernier cas, visible dans les logs et souvent mal lu : le **499**. Ce n'est pas une erreur de ton
code — c'est le client qui a coupé avant d'avoir sa réponse. Le kernel l'enregistre pour
l'observabilité seulement, jamais sur le fil (la socket est déjà morte, `http-kernel.ts#HttpKernel.onHttpRequest`).

### Situation 4 — « comment corréler tous les logs d'une même requête »

Le besoin : dans un fichier de logs qui mélange 200 requêtes concurrentes, retrouver **les lignes
d'une seule**. La clé est le `requestId`, et tu n'as rien à câbler.

À la construction du contexte, `requestId` reçoit un UUID (`Context.ts#Context.requestId`). Il est ensuite :

1. **propagé** à tout l'asynchrone via la bulle ALS (`http-kernel.ts#HttpKernel.dispatchHttpRequest`) ;
2. **posé sur chaque ligne de log** émise pendant la requête (`Context.log()`, `Context.ts#Context.log`) ;
3. **réfléchi au client** dans l'en-tête `x-request-id` de la réponse (`Response.ts#HttpResponse.writeHead`) ;
4. **stable pour toute une connexion** WebSocket, handshake et trames compris.

Depuis n'importe quel service, sans porter le contexte :

```typescript
import { RequestContext } from "nodefony";

const id = RequestContext.getRequestId(); // undefined hors requête
```

Si le client (ou ta passerelle) envoie déjà un `X-Request-Id`, Nodefony **l'adopte** — mais seulement
après validation : `sanitizeRequestId()` (`requestId.ts#sanitizeRequestId`) n'accepte que 128 caractères d'un
alphabet sûr. Une valeur exotique est **rejetée**, pas nettoyée, et l'UUID serveur est conservé. La
raison est concrète : cette valeur repart dans un en-tête et dans les logs — un `CR`/`LF` accepté ici
serait une injection de logs.

Pour relier ta requête à une trace **distribuée**, l'en-tête W3C `traceparent` suit le même chemin :
honoré s'il arrive, généré sinon (`http-kernel.ts#HttpKernel.handleHttp`), et réfléchi dans la réponse
(`Response.ts#HttpResponse.setFileMimeType`).

## 🔐 Où s'insèrent les défenses

Chaque défense a une place précise dans l'ordre — et cette place **est** sa politique. Cette page dit
où ; les pages dédiées disent comment.

| Défense               | Position dans le trajet                                                                 | Pourquoi là                                                            |
| --------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| En-têtes de transport | tout premier (`http-kernel.ts#HttpKernel.handle`)                                       | couvre **tout**, y compris statiques et réponses d'erreur              |
| Probes de santé       | avant le rate-limit (`http-kernel.ts#HttpKernel.handle`)                                | un orchestrateur limité croirait le pod mort → redémarrages en cascade |
| Rate-limit par IP     | avant contexte et scope (`http-kernel.ts#HttpKernel.onHttpRequest`)                     | un flood doit coûter une recherche en table, pas une allocation        |
| CORS                  | avant le routage (`firewall.ts#Firewall.isSecure`)                                      | un preflight n'a **pas** de route ; il ne s'authentifie pas            |
| En-têtes applicatifs  | après le routage (`http-kernel.ts#HttpKernel.routeHttpRequest`)                         | le CSP doit intégrer le `@Csp` de la route matchée                     |
| CSRF                  | après le routage, avant la session (`firewall.ts#Firewall.publishedProtectedResources`) | rejet précoce d'une mutation cross-site, avant tout coût d'auth        |
| Session               | avant le firewall (`http-kernel.ts#HttpKernel.publishRuntimePorts`)                     | l'authenticator de session lit la session reprise                      |
| Firewall              | juste avant l'action (`firewall.ts#Firewall.#transportHeaderState`)                     | la zone dépend de la route, donc du routage                            |
| Idempotence           | dans l'appel d'action (`Resolver.ts#Resolver.callController`)                           | seules les actions `@Idempotent` dévient — coût nul ailleurs           |
| Garde `@IsGranted`    | avant l'appel de la méthode (`Resolver.ts#Resolver`)                                    | un 403 ne doit pas exécuter une ligne de ton action                    |
| Origin WebSocket      | au handshake (`http-kernel.ts#HttpKernel.configureRateLimit`)                           | l'anti-CSWSH remplace le CORS, absent des WebSockets                   |

Détails : [Firewall](../../src/packages/@nodefony/security/docs/firewall.md) ·
[CSRF](../../src/packages/@nodefony/security/docs/csrf.md) ·
[CORS](../../src/packages/@nodefony/security/docs/cors.md) ·
[En-têtes](../../src/packages/@nodefony/security/docs/headers.md) ·
[Sessions](../../src/packages/@nodefony/http/docs/session.md) ·
[Idempotence](../../src/packages/@nodefony/framework/docs/idempotence.md).

## 📜 Normes appliquées

| Domaine                      | Norme             | Ancrage                                                                                      |
| ---------------------------- | ----------------- | -------------------------------------------------------------------------------------------- |
| Codes de fermeture WebSocket | RFC 6455 §7.4     | `toWsCloseCode()` (`WebsocketContext.ts#toWsCloseCode`)                                      |
| Hôte non autoritaire → 421   | RFC 9110 §15.5.20 | `HttpKernel.checkValidDomain()` (`http-kernel.ts#HttpKernel.checkValidDomain`)               |
| Message de statut US-ASCII   | RFC 9112 §4       | `Response.writeHead()` (`Response.ts#HttpResponse.writeHead`)                                |
| Valeurs d'en-tête sûres      | RFC 9110 §5.5     | `sanitizeRequestId()` (`requestId.ts#sanitizeRequestId`)                                     |
| IP client derrière un proxy  | RFC 7239          | `http-kernel.ts#HttpKernel.prepareFrontController`                                           |
| Contexte de trace distribuée | W3C Trace Context | `http-kernel.ts#HttpKernel.dispatchHttpRequest` · `Response.ts#HttpResponse.setFileMimeType` |
| Réponse au-delà du quota     | RFC 6585 (429)    | `http-kernel.ts#HttpKernel.prepareFrontController`                                           |
| Preflight cross-origine      | Fetch Standard    | `Firewall.handleCors()` (`firewall.ts#Firewall.handleCors`)                                  |

## ⚡ Performance & mémoire

Le pipeline est le chemin le plus chaud du framework : ce qui y est alloué l'est **par requête**. La
règle appliquée partout est la même — ne rien allouer tant que personne ne le lit.

- **Rejeter avant d'allouer** : probes, rate-limit et cap de connexions WS tranchent avant le
  contexte, le scope DI et l'ALS (`http-kernel.ts#HttpKernel.handle`, `http-kernel.ts#HttpKernel.startSession`).
- **Un seul listener de fin de réponse** : `on("close")` remplace l'ancien couple `finish`/`close`
  avec ses deux `removeListener` (`http-kernel.ts#HttpKernel.teardownHttp`).
- **Hooks tirés seulement s'ils ont un abonné** : `listenerCount` avant `fireAsync`
  (`http-kernel.ts#HttpKernel.dispatchHttpRequest`, `http-kernel.ts#HttpKernel.handleHttp`, `http-kernel.ts#HttpKernel.onRequestEnd`, `http-kernel.ts#HttpKernel.runFirewall`) — zéro microtâche sur une app sans module de sécurité.
- **Allocation paresseuse systématique** : le nonce CSP n'est calculé qu'à la première lecture
  (`Context.ts#Context.originUrl`), le signal d'abandon qu'au premier accès (`Context.ts#Context.constructor`), la liste des hooks
  d'après-réponse qu'au premier enregistrement (`Context.ts#Context.constructor`).
- **Phases coupées par défaut en production, durée mesurée partout** : sans les phases, `phases`
  est un tableau gelé partagé et `phaseStart`/`phaseEnd` sont des no-ops (`Context.ts#Context.phaseEnd`) ;
  la durée de la requête ne coûte que deux lectures d'horloge, à l'entrée et au `close`
  (`Context.ts#Context.stopClock`, règle `timingMode.ts#resolveTimingMode`).
- **Le délai d'inactivité est armé par socket, pas par requête** —
  `HttpContext.setTimeout()` (`HttpContext.ts#HttpContext.setTimeout`) : en keep-alive, ré-armer un minuteur à chaque
  requête coûtait pour une valeur constante. Son expiration est routée par UN écouteur du serveur
  (`HttpContext.ts#routeSocketTimeout`), jamais par un écouteur posé sur chaque connexion : Node y
  en pose déjà un, et le second faisait allouer un tableau d'écouteurs par connexion — site que V8
  finissait par allouer dans le vieux tas, en y entraînant le graphe de chaque requête.
- **Session paresseuse** : ni intention de route ni cookie entrant → aucune session, aucune écriture
  (`http-kernel.ts#HttpKernel.onError`).

Les seuils sont tenus par le gate mémoire (`memory.test.ts`, skill `nodefony-check-memory-health`) et
les bancs de charge (`tests/load/**`, skill `nodefony-load-test`). Un dépassement est bloquant, pas
indicatif.

## 📡 Observabilité — Studio

- **Suivi de requête** : le profileur collecte un instantané par requête au teardown
  (`http-kernel.ts#HttpKernel.onError`) — phases chronométrées, requêtes ORM, décision du firewall. Actif en
  développement seulement (`null` en production → zéro allocation).
- **Profil par trame WebSocket** : une connexion vit longtemps, donc chaque trame porte son propre
  profil, identifié `<requestId de la connexion>.<n° de trame>`
  (`WebsocketContext.beginFrame()`, `WebsocketContext.ts#WebsocketContext.beginFrame`).
- **Journal d'accès** : format remplaçable via `HttpKernel.setRequestLogger()`
  (`http-kernel.ts#HttpKernel.setRequestLogger`) — JSON d'audit, ligne lisible, ou le tien.
- **Détail phase par phase** dans les logs : opt-in `timing.verbose`
  (`Context.logPhasesVerbose()`, `Context.ts#Context.logPhasesVerbose`).

## ⚠️ Pièges

| Symptôme                                                                   | Cause                                                                                                     | Correction                                                                                                                                    |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Mon hook ne voit pas les fichiers statiques                                | Le statique est un repli du 404 : il court-circuite la suite du pipeline                                  | Servir l'actif par une route si une politique doit s'y appliquer                                                                              |
| Un fichier « privé » est accessible sans être connecté                     | Idem : le firewall n'est pas atteint sur un fichier servi                                                 | Sortir l'actif du dossier public, le streamer depuis un contrôleur protégé                                                                    |
| La requête pend puis meurt en 408                                          | L'action a retourné une valeur non rendable (instance de classe, `void`)                                  | Retourner un objet, une chaîne, un nombre, un `Buffer` — ou envoyer soi-même                                                                  |
| `initialize()` voit l'utilisateur d'une AUTRE requête                      | Singleton (défaut) : il ne tourne qu'une fois, pour la requête qui l'a créé                               | Lire l'identité dans l'action, ou déclarer `@Scope("request")`                                                                                |
| 499 dans les logs                                                          | Le client a coupé avant la réponse                                                                        | Normal ; jamais écrit sur le fil, uniquement observé                                                                                          |
| Mon handshake WebSocket reçoit 401/403 — `connect()` échoue sans ouverture | Pare-feu (zone protégée, anonyme), origine tierce (anti-CSWSH) ou garde de l'action, jugés AVANT le `101` | Se connecter, déclarer l'origine dans la politique WebSocket, ou donner le rôle ; la sonde de `NodefonySocket` dit lequel (notice `realtime`) |
| Mon handshake WebSocket reçoit 429                                         | Débit de handshakes ou nombre de connexions par IP au-delà du quota, refusé avant le `101`                | Réduire la reconnexion agressive côté client, ou relever `wsMaxConnectionsPerIp`                                                              |
| Un client reçoit 421 au lieu de 404                                        | L'en-tête `Host` n'est pas dans les hôtes de confiance (RFC 9110)                                         | Ajouter l'hôte à `trustedHosts`                                                                                                               |
| Mon `X-Request-Id` client est ignoré                                       | Valeur rejetée (trop longue, ou hors de l'alphabet sûr)                                                   | Se limiter à 128 caractères `A-Za-z0-9._-`                                                                                                    |
| Mes logs de trames WS n'ont plus de `requestId`                            | Un callback détaché de la bulle ALS                                                                       | Passer par les listeners du contexte — ils sont déjà liés à la bulle                                                                          |
| Le corps est vide alors que le client en envoie un                         | La route demande le flux brut → le parse est délibérément sauté                                           | Lire le `Readable` dans l'action, ou retirer la demande de flux                                                                               |
| Un `OPTIONS` renvoie 405 au lieu de 204                                    | Le module de sécurité n'est pas chargé — pas de CORS, donc pas de preflight                               | Charger `@nodefony/security` et déclarer la politique CORS                                                                                    |

## 🧪 Tests & couverture

Le pipeline est le chemin le plus éprouvé du dépôt — les **chiffres exacts vivent dans la carte de
l'aperçu** (régénérée par `gen-counters.mjs` depuis vitest, jamais figée ici) :

- **unitaires** — `wsCloseCode` (la table RFC 6455), `requestId` (l'assainissement Zero Trust),
  `Profiler`, `RequestLogger`, `PrettyRequestLogger`, `ErrorRenderer`, `trace` (traceparent W3C),
  `trustProxy`, `clientError` ;
- **intégration** — `httpKernel` (le pipeline de bout en bout), `static`, `errors`, `headers`,
  `health`, `host-misdirected` (le 421), `client-abort-499`, `timeout-abort`, `abort-cleanup`,
  `auto-json`, `body-limit`, `bodyStream`, `forward`, `traceparent`, `timing`, `request-context` et
  `request-context-ws` (la bulle ALS), `after-response` et `after-response-als`, `security-hooks`
  (les points d'accroche), `lifecycle-als`, `lifecycle-init-crash` ;
- **WebSocket** — `websocket`, `websocket-protocol`, `websocket-limits`, `websocket-fragmentation`,
  `websocket-origin` (anti-CSWSH), `websocket-session`, `websocket-w3c`,
  `websocket-binary-broadcast`, `websocket-trace-logging` ;
- **attaque** — `ws-data-plane-attack` (le plan de données WebSocket en conditions hostiles) ;
- **charge et mémoire** — `als-load`, `session-load`, `stream-load`, `ws-connections-load`,
  `ws-latency-load`, `ws-messages-load`, plus le gate `memory.test.ts`. C'est le différenciateur
  temps réel : il est éprouvé **sous charge**, pas seulement en unitaire.

Ce qui **manque** aujourd'hui, et qu'il faut savoir : il n'existe pas de banc d'attaque dédié au
pipeline **HTTP** lui-même (les cas hostiles sont couverts indirectement par `resilience` et par les
bancs des briques de sécurité).

Skills utiles : `nodefony-check-memory-health` (gate mémoire), `nodefony-load-test` (charge et
dimensionnement), `nodefony-security-review` (revue de sécurité).

Couverture : `npm run coverage` dans `@nodefony/http`.

## 🔗 Pour aller plus loin

- ⬆️ **Retour** : [Toute la documentation](../index.md)
- 🧭 **Pages sœurs** : [Vue d'ensemble](vue-ensemble.md) · [Cycle de boot du Kernel](cycle-boot-kernel.md) ·
  [Injection & portées](injection-portees.md) · [Configuration](configuration.md)

- Ce qui se passe **avant** la première requête → [Cycle de boot du Kernel](cycle-boot-kernel.md)
- Le scope DI ouvert et libéré par requête → [Injection & portées](injection-portees.md)
- Serveurs, contextes et transports en détail → [Le module HTTP — hub](../../src/packages/@nodefony/http/docs/index.md)
- Routeur, contrôleurs et décorateurs → [Le framework — hub](../../src/packages/@nodefony/framework/docs/index.md)
- Zones, authentification, autorisation → [Firewall](../../src/packages/@nodefony/security/docs/firewall.md)
- Sessions, cookies et stockage → [Sessions](../../src/packages/@nodefony/http/docs/session.md)
- Rejouer une mutation sans double effet → [Idempotence](../../src/packages/@nodefony/framework/docs/idempotence.md)
- La socket Nodefony, au-dessus de ce pipeline → [Socket Nodefony](realtime-socket-nodefony.md)
