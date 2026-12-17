---
title: "Controller — le code de ta route"
lang: fr
module: "@nodefony/framework"
topic: controller
section: "Cœur runtime"
audience: [developer]
tags: [controller, resolver, action, contexte, websocket, als, reponse, erreurs]
version: "doc"
status: stable
updated: 2026-12-08
source: "src/packages/@nodefony/framework/docs/controller.md"
coverageModule: framework
coverageFiles: Controller.ts,Resolver.ts,byteRange.ts
---

# Controller — le code de ta route

> Une fois la route trouvée, quelqu'un doit **faire le travail** : c'est le contrôleur. Nodefony
> l'instancie (DI compris) — une fois par défaut, à chaque requête sous `@Scope("request")` —, appelle ton action, puis traduit ce que tu **retournes** en
> réponse HTTP ou en frame WebSocket. Cette page décrit ce qui se passe **dans** le contrôleur : de
> quoi il hérite, son cycle de vie réel (dont `initialize()`), d'où viennent `request`/`response`/
> `session`, comment répondre, comment échouer proprement. Tout est ancré sur le code.

📍 [Documentation](../../../../../docs/index.md) › [Framework](index.md) › **Controller**

## 🧠 Le modèle mental — du code partagé entre deux mondes

Par défaut, un contrôleur est un **singleton** : construit à sa première requête, puis partagé par
toutes les suivantes, concurrentes comprises. Il ne porte que du **code** ; l'état d'une requête
lui arrive par les arguments décorés et les helpers, qui retrouvent la requête EN COURS. Il vit entre deux mondes qu'il ne connaît pas :
le **transport** (le contexte HTTP ou WebSocket, fourni par `@nodefony/http`) et le **container**
(tes services, fournis par le DI).

```mermaid
flowchart LR
  RT["Router<br/>route trouvée"] --> RS["Resolver<br/>par requête"]
  RS -->|"instantiate + DI<br/>(une fois si singleton)"| CT["TON Controller<br/>extends Controller"]
  CT -->|"initialize()"| CT
  RS -->|"action(...args)"| CT
  CT -->|"return valeur"| RC["returnController<br/>traduit le retour"]
  RC --> OUT["réponse HTTP<br/>ou frame WS"]
  CTX["Context HTTP / WS"] -.->|"request · response · session"| CT
  DI["Container DI<br/>tes services"] -.->|"this.get() · @Inject"| CT
```

Trois idées à retenir :

1. **Tu hérites de `Service`** — `Controller` étend `Service` (`Controller.ts#ControllerScope`). Tu récupères
   donc gratuitement le container (`this.get()`), les logs (`this.log()`) et les événements.
2. **Tu ne construis rien toi-même** — le `Resolver` instancie ta classe via l'injecteur
   (`Resolver.newController()`, `Resolver.ts#Resolver.newController`), jamais un `new` direct.
3. **Ton `return` EST la réponse** — `Resolver.returnController()` (`Resolver.ts#Resolver.returnController`) traduit la
   valeur retournée : objet → JSON, string → corps brut, `void` → « j'ai répondu moi-même ».

## 📖 Lexique

| Terme              | Sens (dans cette page)                                                                              |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| Action             | La méthode de ton contrôleur associée à une route (`read()`, `create()`…).                          |
| Contexte           | L'objet transport de la requête courante (`HttpContext` ou `WebsocketContext`).                     |
| Resolver           | L'objet **par requête** qui trouve l'action, instancie le contrôleur et l'appelle.                  |
| DI                 | _Dependency Injection_ : le container qui fabrique et fournit tes services par leur nom.            |
| ALS                | _AsyncLocalStorage_ : le « porte-documents » Node qui suit une requête à travers tous ses `await`.  |
| Hot path           | Le chemin parcouru par **chaque** requête — ce qu'on y met est payé des millions de fois.           |
| Auto-JSON          | Le fait qu'un objet retourné par l'action devienne une réponse `application/json` sans le demander. |
| Handshake          | La poignée de main d'ouverture d'une connexion WebSocket (avant tout message).                      |
| Frame              | Un message WebSocket individuel, une fois la connexion ouverte.                                     |
| Scope (contrôleur) | `"singleton"` (une instance partagée, défaut) ou `"request"` (une instance par requête).            |
| `waitAsync`        | Drapeau posé quand le framework conclut « l'action enverra la réponse elle-même, plus tard ».       |

## 🚀 Démarrage rapide

Dans une app générée par `nodefony create app`, un contrôleur est une **classe décorée**. Voici un
contrôleur complet — il répond en JSON, consomme un service injecté et gère une erreur métier.

```typescript
// nodefony/controllers/CatalogController.ts
import {
  Controller,
  controller,
  Get,
  Post,
  Param,
  Body,
  HttpCode,
} from "@nodefony/framework";
import type { ContextType } from "@nodefony/http";
import { nodefonyError } from "nodefony";

/** Ton service métier, enregistré dans le container sous le nom "catalog". */
interface CatalogService {
  find(id: string): Promise<{ id: string; label: string } | null>;
  create(input: { label: string }): Promise<{ id: string; label: string }>;
}

@controller("/api/catalog")
class CatalogController extends Controller {
  // Posé UNE fois dans `initialize()` : le contrôleur est un singleton par défaut,
  // partagé par toutes les requêtes — ce champ ne doit plus changer ensuite.
  private catalog: CatalogService | null = null;

  // Le contexte de la requête est le SEUL argument obligatoire ; le nom passé à
  // `super()` est celui du service (il apparaît dans les logs).
  constructor(context: ContextType) {
    super("catalog", context);
  }

  // Hook optionnel, appelé UNE fois, à la création du singleton (à chaque requête
  // sous `@Scope("request")`). Voir « Le cycle de vie » : ni session ni
  // utilisateur n'y sont résolus.
  async initialize(): Promise<this> {
    this.catalog = this.get<CatalogService>("catalog");
    return this;
  }

  // `return item` suffit : un objet devient une réponse JSON (auto-JSON).
  @Get("/{id}")
  async read(@Param("id") id: string) {
    const item = await this.catalog?.find(id);
    if (!item) {
      // Une erreur levée est traduite en réponse : 404 JSON, jamais de fuite de stack en prod.
      throw new nodefonyError(`Article ${id} introuvable`, 404);
    }
    return item;
  }

  @Post("/")
  @HttpCode(201)
  async create(@Body("label") label: string) {
    if (!label) {
      throw new nodefonyError("Le champ `label` est requis", 422);
    }
    return this.catalog!.create({ label });
  }
}

export default CatalogController;
```

**Le câblage** tient en une ligne dans le `index.ts` de l'app : `@controllers([CatalogController])`
sur ta classe `Module` — c'est ce décorateur qui enregistre les routes au boot du kernel
(`nodefony create controller` l'ajoute pour toi). Le service `catalog`, lui, se déclare avec
`@services([CatalogService])` sur ce même module.

### Ce qu'on observe

```bash
# 1) Lecture d'un article existant → auto-JSON, 200, application/json SANS charset (RFC 8259 §11)
curl -si http://localhost:5151/api/catalog/42
# HTTP/1.1 200 OK
# Content-Type: application/json
# {"id":"42","label":"Cordage 12mm"}

# 2) Article absent → l'erreur levée devient une réponse structurée
curl -s http://localhost:5151/api/catalog/999 | head -c 120
# {"code":404,"message":"Article 999 introuvable","result":null,"error":{…},"nodefony":{…}}

# 3) Création → le 201 vient de @HttpCode, le corps de ton `return`
curl -si -X POST -H 'Content-Type: application/json' \
  -d '{"label":"Bosse d amarrage"}' http://localhost:5151/api/catalog/
# HTTP/1.1 201 Created
```

> [!TIP]
> Tu n'as écrit **aucun** appel d'envoi : ni `res.json()`, ni `send()`. Le contrat de Nodefony est
> « retourne une valeur, le framework la rend ». Les helpers `render*` restent disponibles quand tu
> veux piloter l'envoi toi-même (fichiers, flux, vues) — voir plus bas.

## 🏗️ Le cycle de vie d'une action — l'ordre RÉEL

C'est la section à lire en entier : elle dit **quand** ton contrôleur naît, donc ce que tu as le
droit d'écrire dans `initialize()`.

```mermaid
sequenceDiagram
  participant K as HttpKernel
  participant R as Resolver
  participant C as TON Controller
  K->>R: router.resolve() — appariement URL → route
  K->>K: applySecurityHeaders (CSP…)
  K->>K: parse du corps
  K->>R: prepareFrontController() — arme la route, N'INSTANCIE PAS
  K->>K: enforceCsrf()
  K->>K: startSession()
  K->>K: firewall.handleSecurity() — authentification
  K->>R: context.handle() → callController()
  R->>R: @IsGranted — autorisation
  rect rgb(214, 245, 224)
    R->>C: constructor (DI) + initialize()
  end
  R->>C: action(...args)
  C-->>R: valeur retournée
  R->>K: returnController() → réponse
```

Le tableau ci-dessous donne la séquence exacte, avec l'ancre qui la prouve :

| #   | Étape                                   | Où                                                                              |
| --- | --------------------------------------- | ------------------------------------------------------------------------------- |
| 1   | Appariement de la route                 | `router.resolve()` (`http-kernel.ts#HttpKernel.routeHttpRequest`)               |
| 2   | En-têtes de sécurité applicatifs        | `applySecurityHeaders()` (`http-kernel.ts#HttpKernel.routeHttpRequest`)         |
| 3   | Parse du corps (sauf `@Body({stream})`) | `http-kernel.ts#HttpKernel.routeHttpRequest`                                    |
| 4   | Armement de la route (sans instance)    | `prepareFrontController()` (`http-kernel.ts#HttpKernel.prepareFrontController`) |
| 5   | CSRF                                    | `firewall.enforceCsrf()` (`http-kernel.ts#HttpKernel.armAndGuard`)              |
| 6   | Session (reprise ou ouverture)          | `HttpKernel.startSession()` (`http-kernel.ts#HttpKernel.startSession`)          |
| 7   | Firewall — **authentification**         | `firewall.handleSecurity()` (`http-kernel.ts#HttpKernel.armAndGuard`)           |
| 8   | Autorisation `@IsGranted`               | `Resolver.executeAction()` (`Resolver.ts#Resolver.executeAction`)               |
| 9   | **Instanciation DI + `initialize()`**   | `Resolver.executeAction()` (`Resolver.ts#Resolver.executeAction`)               |
| 10  | **Ton action**                          | `controller[methodKey]()` (`Resolver.ts#Resolver._createController`)            |

> [!IMPORTANT]
> **Rien de ton contrôleur ne s'exécute pour une requête qui sera refusée.** L'appariement de route
> est précoce — il pose l'intention de session et l'exemption de firewall que les étapes 5 à 7
> lisent — mais l'**instanciation** attend l'étape 9 : après CSRF, session, authentification et
> autorisation. Un appelant qui repart en **401** ou en **403** ne fait donc payer ni la résolution
> DI ni ton `initialize()`. Verrouillé par `pipeline-order.test.ts` (`@nodefony/http`), qui frappe
> une zone protégée en anonyme puis avec un rôle insuffisant, et exige un mouchard resté à zéro.

### `initialize()` — le constructeur asynchrone de ton contrôleur

C'est **sa raison d'être** : un `constructor` ne peut pas être `async`, et la résolution DI est
synchrone. Tout ce qui demande un `await` à la mise en place de l'instance n'a pas d'autre endroit
où aller. Le hook est **optionnel** — le Resolver ne l'appelle que s'il existe
(`Resolver._createController()`, `Resolver.ts#Resolver._createController`). Son contrat est décrit par
`ControllerWithInitialize` (`Resolver.ts#ControllerWithInitialize`) : aucun argument, retour `Promise<this>`.

> [!IMPORTANT]
> **Sur un contrôleur singleton — le défaut —, `initialize()` tourne UNE fois**, à la création, dans
> le contexte de la requête qui l'a déclenchée ; l'instance sert ensuite toutes les autres. Tout ce
> qui dépend de LA requête (identité, cookie, mode de rendu) y serait figé pour tout le monde : sa
> place est dans l'action. Sous `@Scope("request")`, le hook retrouve sa sémantique par requête.

```typescript
async initialize(): Promise<this> {
  this.catalog = this.get<CatalogService>("catalog");      // service résolu une fois
  this.defaults = await this.get<Prefs>("prefs").loadDefaults(); // préchauffage partagé
  return this;                                             // toujours rendre `this`
}
```

| Dans `initialize()` d'un singleton, tu peux…                                                       | Ce qui n'a rien à y faire                                                                                                  |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Un `await` de mise en place : ouvrir une ressource, précalculer, préchauffer                       | Une **décision d'autorisation** — c'est `@IsGranted`, évalué avant, et un 403 n'arrive jamais jusqu'ici                    |
| Résoudre des services (`this.get("catalog")`)                                                      | Lire l'identité, poser un cookie, choisir un mode de rendu : c'est l'état d'UNE requête → l'action, ou `@Scope("request")` |
| Poser des champs de démarrage sur `this` — le filet de développement ne les garde qu'APRÈS le hook | Écrire sur `this` ensuite : en développement, l'écriture lève (l'état fuirait vers la requête suivante)                    |
| —                                                                                                  | Une écriture longue qui bloque : la phase `initialize` est chronométrée, elle apparaîtra dans la debug bar                 |

> [!NOTE]
> **La session ne s'ouvre pas ici.** Nodefony a un point d'activation **unique**
> (`HttpKernel.startSession()`, étape 6), piloté par l'intention posée au match depuis `@UseSession`
> ou un paramètre `@Session`. Pour « une session sur tout ce contrôleur », décore la **classe** —
> l'appeler à la main dans `initialize()` doublerait le mécanisme, et le ferait avant le CSRF.

### Une erreur dans `initialize()` ne pend pas

Si ton `initialize()` lève, l'exception remonte le pipeline et sort en réponse d'erreur cohérente :
**500 JSON**, serveur toujours sain. C'est prouvé par une sonde dédiée du dépôt
(`LifecycleController.initialize()`, `LifecycleController.ts#LifecycleController.initialize`, exercée par
`lifecycle-init-crash.test.ts`). Aucune requête pendue, aucun timeout muet. Pour un singleton,
une création en échec ne reste pas en cache : la requête suivante recrée l'instance
(`Router.getSingletonController()`, `router.ts#Router.getSingletonController`) — une base pas encore prête au premier appel ne
tue pas le contrôleur jusqu'au redémarrage.

### Les phases mesurées

Chaque étape est chronométrée sous le nom d'une **phase**, lisible dans la debug bar et le profileur :
`resolve` · `initialize` (DI + ton hook) · `parse` · `firewall` · `action` · `render` · `send`.
La phase `initialize` existe précisément pour que le temps passé dans ton hook et dans la résolution
DI **soit imputé à quelqu'un** au lieu de disparaître dans le bloc `action` (`Resolver.ts#Resolver.action`).

## 🔌 HTTP et WebSocket — le même contrôleur

C'est le différenciateur de Nodefony : **une classe, deux transports, les mêmes décorateurs**. Une
route WS se déclare avec `requirements: { methods: ["WEBSOCKET"] }` ; l'action est une méthode
ordinaire du même contrôleur.

```typescript
@controller("/chat")
class ChatController extends Controller {
  constructor(context: ContextType) {
    super("chat", context);
  }

  // Appelée UNE fois au handshake (message absent), puis à CHAQUE frame reçue.
  @route("chat-room", {
    path: "/room",
    requirements: { methods: ["WEBSOCKET"] },
  })
  async room(message?: string | Buffer) {
    if (!message) {
      return { type: "welcome" }; // handshake : l'objet retourné part en frame JSON
    }
    return { type: "echo", payload: message.toString() };
  }
}
```

### Ce qui change entre les deux transports

<!-- prettier-ignore -->
| Aspect | HTTP | WebSocket |
| --- | --- | --- |
| Durée de vie du contexte | Une requête | **Toute la connexion** |
| Instance du contrôleur | Singleton (défaut) : **la même** pour toutes les requêtes · `@Scope("request")` : une par requête | Singleton : **la même** pour toutes les connexions · `@Scope("request")` : **une par connexion**, réutilisée à chaque frame |
| Nombre d'appels d'action | 1 | 1 au handshake (`WebsocketContext.handle()`, `WebsocketContext.ts#WebsocketContext.handle`) + 1 par frame (`handleMessage()`, `WebsocketContext.ts#WebsocketContext.handleMessage`) |
| Argument de l'action | Variables de route (ou paramètres décorés) | Idem + **le message** en dernier argument (`WebsocketContext.ts#WebsocketContext.handleMessage`) |
| Rendu d'un `return` | Corps de la réponse | Frame envoyée sur la socket |
| Échec | Statut HTTP + corps d'erreur | **Au handshake** : une garde refusée répond par un **statut HTTP** (401/403) **avant l'ouverture** (`Resolver.authorizeAction()`, `Resolver.ts#Resolver.authorizeAction`), chemin sans route WebSocket → **404** ; **après l'ouverture** : un **code de fermeture** RFC 6455 (401/403 → 1008, 5xx → 1011, autre → 4004) |
| `initialize()` | Singleton : **une fois**, à la création · `@Scope("request")` : à chaque requête | Singleton : une fois, à la création · `@Scope("request")` : **une fois par connexion**, au handshake |

La réutilisation de l'instance vient du cache posé sur le container du contexte
(`Resolver.newController()`, `Resolver.ts#Resolver.newController`) : le contexte WS étant partagé par la connexion, le
contrôleur l'est aussi. Un garde-fou vérifie que l'instance cachée est bien de la classe de la route
courante et la reconstruit sinon (`Resolver.ts#Resolver._pinController`) — sans quoi un message invoquant une autre
action se tromperait d'objet.

> [!WARNING]
> **Sur une connexion WS, `this` survit aux frames.** Un champ écrit à la frame 1 est encore là à la
> frame 2 — pratique pour un état de conversation, piège si tu comptais sur une instance neuve. Sous
> `@Scope("request")`, chaque requête HTTP repart d'une instance neuve ; un singleton, lui, refuse
> tout état de requête sur `this`.

Côté WebSocket, l'ordre est encore plus marqué : `HttpKernel.onConnect()` (`http-kernel.ts#HttpKernel.onConnect`)
appelle `handleFrontController()` (donc `initialize()`) **avant** `startSession()`
(`http-kernel.ts#HttpKernel.startSession`), avant l'acceptation de la socket, et avant le firewall
(`http-kernel.ts#HttpKernel.failTeardownHttp`).

## 🧠 D'où viennent `request`, `response`, `session`

Ton contrôleur expose des raccourcis vers le transport. Ils ne sont **pas** des copies figées : ce
sont des accesseurs qui dérivent du contexte **vivant**, selon le motif `champ ?? dérivation`.

| Raccourci       | Ce que tu obtiens                                  | Ancre                               |
| --------------- | -------------------------------------------------- | ----------------------------------- |
| `this.context`  | Le contexte transport de la requête courante       | `Controller.ts#Controller.context`  |
| `this.route`    | La route matchée                                   | `Controller.ts#Controller.route`    |
| `this.request`  | La requête (HTTP, HTTP/2 ou WS)                    | `Controller.ts#Controller.request`  |
| `this.response` | La réponse du transport                            | `Controller.ts#Controller.response` |
| `this.method`   | La méthode HTTP (ou `WEBSOCKET`)                   | `Controller.ts#Controller.method`   |
| `this.query`    | Les paramètres d'URL — **jamais** le corps         | `Controller.ts#Controller.query`    |
| `this.body`     | Le corps parsé — **jamais** un paramètre d'URL     | `Controller.ts#Controller.body`     |
| `this.files`    | Les fichiers uploadés                              | `Controller.ts#Controller.files`    |
| `this.session`  | La session **ou `null`** si elle n'est pas activée | `Controller.ts#Controller.session`  |

Pourquoi des accesseurs plutôt que des champs recopiés au constructeur : **la fraîcheur et le coût**.
Une valeur recopiée vieillit dès que le pipeline modifie le contexte, et recopier quatre structures
par requête, c'est quatre allocations payées sur le hot path. L'accesseur lit la source de vérité,
gratuitement.

### La session est **lazy** — elle n'existe que si tu la demandes

`this.session` est un simple getter sur `context.session` (`Controller.ts#Controller.session`). Il n'y a **pas** de
`startSession()` à appeler depuis un contrôleur : l'activation se déclare sur la route, avec
`@UseSession()` (ou un paramètre `@Session()`, qui vaut déclaration implicite), et le pipeline
l'exécute à son point unique. Sans déclaration et sans cookie de session entrant, **aucune session
n'est créée** — donc aucun coût de stockage.

Deux corollaires :

- Dans `initialize()`, `this.session` vaut `null` (l'activation vient plus tard — étape 6 du cycle).
- `this.getSession()` (`Controller.ts#Controller.getSession`) ne « démarre » rien : il retourne la session existante,
  ou `undefined`.

Les messages flash s'appuient dessus : sans session active, `getFlashBag()` (`Controller.ts#Controller.getFlashBag`)
journalise une **erreur** et retourne `null`, et `setFlashBag()`/`addFlash()` (`Controller.ts#Controller.addFlash`)
retournent `null` sans rien journaliser — pas de crash, mais rien n'est mémorisé.

### Contrôleur singleton — le défaut : `this` n'est pas à toi

Par défaut, `Controller.scope` vaut `"singleton"` (`Controller.ts#Controller.constructor`) : UNE instance par classe,
construite à sa première requête puis partagée par toutes les suivantes, concurrentes comprises.

- **une seule instance** pour tout le process, liée au container du **kernel**, pas à celui de la
  requête (`Controller.ts#Controller`) — capturer le container de requête serait fatal, il est nettoyé
  à la fin de la requête ;
- **`initialize()` n'est appelé qu'une fois**, à la création (sémantique « démarrage ») ;
- le contexte n'est pas posé sur l'objet : `this.context` **lit l'ALS**
  (`RequestContext.getContext()`, `Controller.ts#Controller.#assertPerRequest`) et retrouve donc la requête réellement en
  cours, jamais celle d'une requête concurrente — y compris la route et la query d'un appel du pont
  `api.request` (`Controller.ts#Controller.route`).

Deux filets rendent visible l'état de requête posé sur `this` : les accesseurs (`this.query = …`,
`setRoute()`…) **lèvent** dans tous les environnements, et **en développement** toute écriture sur
un champ lève aussi, en nommant le contrôleur, le champ et le remède.

> [!WARNING]
> Ce que les filets ne voient pas — un champ `#privé`, un objet muté (`this.cache.set(…)`) — reste
> une **fuite de données entre utilisateurs** silencieuse. Et un callback qui s'exécute HORS de la
> bulle de la requête (écouteur d'un émetteur, minuteur armé ailleurs) n'y retrouve pas
> `this.context` : lire le contexte AVANT, dans une variable.

Besoin d'une instance **par requête** — injecter un service de portée `request`, préparer chaque
requête dans `initialize()`, garder un état sur `this` ? Déclarer la classe `@Scope("request")` :

```typescript
@Scope("request")
@controller("/api/me")
class MeController extends Controller {
  /* … */
}
```

## 🧰 Répondre — ce que ton `return` déclenche

Le traducteur unique est `Resolver.returnController()` (`Resolver.ts#Resolver.returnController`). Il regarde le **type**
de ce que tu as retourné — dans l'ordre de fréquence : la promesse, puis le tableau et l'objet simple,
le cas courant, qui ne paient aucun test de plus que nécessaire (`Resolver.ts#Resolver.returnObject`) :

<!-- prettier-ignore -->
| Tu retournes… | Ce qui se passe | Ancre |
| --- | --- | --- |
| Une `Promise` / un thenable | Déballée puis re-traitée (récursif) | `Resolver.ts#Resolver.returnController` |
| Une `string` | Envoyée telle quelle en corps | `Resolver.ts#Resolver.returnController` |
| Un objet simple ou un tableau | **Auto-JSON** : `application/json` + sérialisation | `Resolver.ts#Resolver.returnObject` |
| Un `number` / un `boolean` | Auto-JSON scalaire (RFC 8259 §2 : `42`, `true` sont des documents valides) | `Resolver.ts#Resolver.returnController` |
| Un `Buffer` | Envoyé brut | `Resolver.ts#Resolver.returnObject` |
| Une réponse Nodefony (rendue par un `render*`) | Retournée telle quelle — l'envoi a déjà eu lieu | `Resolver.ts#Resolver.returnObject` |
| Une **`Response` Web standard** — `fetch()`, `new Response(…)`, `Response.json(…)` | **Envoyée en flux** : son statut, ses en-têtes, son corps (HTTP seulement) — détail ci-dessous | `HttpContext.openWebResponse()` (`HttpContext.ts#HttpContext.openWebResponse`, `@nodefony/http`) |
| Un **flux d'octets nu** — `Readable` Node, `ReadableStream` Web | **Envoyé en flux**, comme `this.renderStream(source)` sans option (HTTP seulement) | `Resolver.ts#Resolver.returnObject` |
| `void`/`null` **et** statut 204/205/304 | Réponse **vide envoyée** (RFC 9110 : ces statuts n'ont pas de corps) | `isContentlessStatus` (`Response.ts#isContentlessStatus`, `@nodefony/http`) |
| `void`/`null` avec tout autre statut | `waitAsync` : « l'action enverra plus tard » | `Resolver.ts#Resolver.returnNothing` |
| Une `Date`, une `RegExp`, une `Error` | Comme `void` : rien à rendre | `Resolver.ts#Resolver.returnNothing` |
| Une instance de classe (entité ORM, DTO) | **Non sérialisée** → `waitAsync` (le teardown avertit du blocage) | `Resolver.ts#Resolver.returnObject` |

> [!WARNING]
> **Le piège n° 1 : `return null` sur un statut à corps.** Le framework l'interprète comme « je
> répondrai moi-même » et attend — jusqu'au timeout. La distinction se fait sur le **statut** :
> `isContentlessStatus` (`Response.ts#isContentlessStatus`, liste unique de `@nodefony/http`) rend vrai pour 204, 205 et 304. Donc un `@Delete` qui fait
> `@HttpCode(204)` puis `return null` répond bien 204 vide ; le même `return null` sans `@HttpCode`
> laisse la requête pendue.

Même règle pour une **instance de classe** (une entité ORM renvoyée telle quelle) : elle n'est
volontairement pas passée à `JSON.stringify`. Retourne un objet simple — ou appelle `renderJson()`.

### Renvoyer une `Response` Web ou un flux

La `Response` est l'objet standard que rend `fetch()` — dans le navigateur, et dans Node depuis la
version 18. Beaucoup de bibliothèques en produisent une toute prête (un kit d'IA qui rend son texte
en flux, un client d'API). Ton action peut la **renvoyer telle quelle** : le framework envoie son
statut, ses en-têtes et son corps EN FLUX, sans le lire d'avance.

```ts
import { Readable } from "node:stream";
import { Controller, controller, route } from "@nodefony/framework";
import type { Context } from "@nodefony/http";

@controller("/examples")
export class ExamplesController extends Controller {
  constructor(context: Context) {
    super("ExamplesController", context);
  }

  /** Relayer une API tierce : sa réponse, telle quelle. */
  @route("weather", { path: "/weather" })
  weather() {
    // Le signal coupe l'appel amont si le client s'en va.
    return fetch("https://api.exemple.org/meteo", {
      signal: this.context?.signal ?? null,
    });
  }

  /** Une réponse construite : statut, en-têtes et cookie à toi. */
  @route("export", { path: "/export.csv" })
  export() {
    return new Response("id;libellé\n1;Cordage\n", {
      status: 200,
      headers: [
        ["content-type", "text/csv; charset=utf-8"],
        ["content-disposition", 'attachment; filename="export.csv"'],
        ["set-cookie", "export=fait; Path=/; HttpOnly"],
      ],
    });
  }

  /** Un flux d'octets renvoyé nu. */
  @route("lines", { path: "/lines" })
  lines() {
    return Readable.from(["une\n", "deux\n"], { objectMode: false });
  }
}
```

Ce que le framework fait de la réponse (`webResponse.ts#webResponseParts`, `@nodefony/http`) :

| Origine de la `Response`                                                           | En-têtes envoyés                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Construite** par ton code (`new Response`, `Response.json`, `Response.redirect`) | tous les siens, **cookies compris**                                                                                                                                                                                                |
| **Relayée** — rendue par `fetch()`                                                 | les siens, **sauf** `content-encoding` et `content-length` (`fetch` a déjà décompressé le corps : ils décriraient des octets qui ne sont plus là) et `set-cookie` (les cookies d'un service tiers seraient posés sous TON domaine) |

Dans les deux cas, les en-têtes de connexion (`connection`, `keep-alive`, `transfer-encoding`,
`upgrade`… — RFC 9110 §7.6.1) ne partent jamais : ils décrivent un saut, et HTTP/2 les refuse.
La différence se lit sur `response.type` : `"default"` pour une réponse construite, `"basic"` ou
`"cors"` pour une réponse de `fetch`.

> [!TIP]
> **Quand préférer `this.renderStream()`** : dès qu'il faut des options — délai de silence
> (`idleTimeout`), durée maximale (`maxDuration`), écouteur de fin (`onClose`), ou ne recopier que
> certains en-têtes de l'amont. `return response` est le geste court du cas courant ;
> `renderStream` est le réglage fin. Les deux passent par la même tuyauterie
> (`HttpContext.ts#HttpContext.openStream`) : contre-pression, arrêt au départ du client, `HEAD` sans
> lire le corps.

> [!WARNING]
>
> - **`Response.error()`** ne porte aucune réponse (statut 0) : le client reçoit un **502**.
> - **WebSocket** : une `Response` ou un flux renvoyé par une action de message n'est pas envoyé — une
>   trame n'a ni statut ni en-têtes. Renvoie un objet (envoyé en trame JSON) ou un `Buffer`.
> - **Réponse déjà partie** (tu as appelé `render*` ou `streamFile` ET renvoyé une `Response`) : rien
>   n'est réécrit, et le corps de la `Response` est annulé pour libérer l'amont.

### Les helpers de rendu

Quand tu veux piloter l'envoi plutôt que retourner une valeur :

| Helper                                       | Pour…                                                    | Ancre                                     |
| -------------------------------------------- | -------------------------------------------------------- | ----------------------------------------- |
| `renderJson(obj, status?, headers?)`         | JSON explicite avec statut/en-têtes                      | `Controller.ts#Controller.renderJson`     |
| `render(data, encoding?, status?, headers?)` | Envoyer un corps quelconque via le contexte              | `Controller.ts#Controller.render`         |
| `renderView(path, params, status?)`          | Rendre un template **Eta** (avec les helpers frontend)   | `Controller.ts#Controller.renderView`     |
| `renderResponse(data, encoding?, …)`         | Poser statut + en-têtes, puis envoyer                    | `Controller.ts#Controller.renderResponse` |
| `renderBytes(body, headers?)`                | Des octets en mémoire, servis par plages (200/206/416)   | `Controller.ts#Controller.renderBytes`    |
| `redirect(url, status?, headers?)`           | Rediriger                                                | `Controller.ts#Controller.redirect`       |
| `forward("module:controller:action")`        | Déléguer à une autre action **sans** aller-retour réseau | `Controller.ts#Controller.forward`        |
| `setContextJson()` / `setContextHtml()`      | Choisir le type de contenu avant d'envoyer               | `Controller.ts#Controller.setContextHtml` |

`renderView()` mesure sa propre phase `render` et injecte automatiquement les aides frontend
(`frontendTags`, `frontendDocument`, `asset`) dans les variables du template
(`withFrontendLocals()`, `Controller.ts#Controller.withFrontendLocals`) — tes propres valeurs restent prioritaires.

`forward()` re-résout un contrôleur sur le **même** contexte et rappelle son action
(`Controller.ts#Controller.forward`) : c'est une délégation interne, la requête cliente reste unique.

> [!TIP]
> **Redirection : le code par défaut est 302** (Found), pas 301. Un statut absent ou hors de la liste
> RFC 9110 §15.4 (301, 302, 303, 307, 308) retombe sur 302 avec un log d'avertissement
> (`Response.redirect()`, `Response.ts#HttpResponse.redirect`). Un 301 par défaut piégeait : les navigateurs le mettent
> en cache de façon quasi irréversible.

## 📁 Servir un fichier ou des octets — téléchargement, flux média, plages

Trois besoins distincts, trois helpers : un fichier à télécharger, un fichier à lire en continu
(vidéo, audio), et des octets **déjà en mémoire** qu'un lecteur demande par morceaux.

### Téléchargement — `renderFileDownload()`

`renderFileDownload(file, options?, headers?)` (`Controller.ts#Controller.renderFileDownload`) pose
`Content-Disposition: attachment`, `Content-Length`, le type MIME du fichier et un `Expires` déjà
passé, puis délègue au moteur de flux. Un nom de fichier accentué ou porteur de `"` part en
`filename*` UTF-8, précédé d'un repli ASCII (RFC 6266 §4.3, RFC 8187) — un nom quelconque ne fait
jamais lever la réponse. Le fichier est résolu **sans bloquer l'event loop** (`getFileAsync()`, `Controller.ts#Controller.getFileAsync`) ;
la variante synchrone `getFile()` existe encore mais est marquée obsolète — elle appelle `lstatSync`
et gèle le process le temps du stat.

### Lecture en continu — `renderMediaStream()`

`renderMediaStream(file, headers?, options?)` (`Controller.ts#Controller.renderMediaStream`) implémente les **requêtes par
plage** (RFC 9110 §14), ce qui permet à un lecteur vidéo de sauter dans le flux :

| Le client envoie…                                | Réponse                                                         |
| ------------------------------------------------ | --------------------------------------------------------------- |
| Pas de `Range`                                   | 200 + fichier complet, `Accept-Ranges: bytes`                   |
| `Range: bytes=0-499`                             | **206** + `Content-Range`, bornes clampées à la taille réelle   |
| `Range: bytes=-500` (suffixe)                    | 206 sur les 500 derniers octets                                 |
| Plage hors fichier                               | **416** + `Content-Range: bytes */<taille>` (RFC 9110 §15.5.17) |
| Syntaxe invalide, multi-plage, unité inconnue    | En-tête **ignoré** → 200 complet (jamais un 500)                |
| `HEAD` avec `Range`                              | `Range` **ignoré** : en-têtes du GET complet (RFC 9110 §14.2)   |
| `If-Range` égal à l'`ETag` ou au `Last-Modified` | 206 : la reprise est sûre, le fichier n'a pas changé            |
| `If-Range` différent, ou étiquette faible        | `Range` **ignoré** → 200 complet (RFC 9110 §13.1.5)             |

Une condition `If-Range` fausse sert le fichier entier — plutôt qu'une plage d'un fichier qui a
changé, que le client recollerait à l'ancienne. Seuls un `ETag` FORTEMENT égal, ou une date égale
à un `Last-Modified` vieux d'au moins une seconde, autorisent la reprise.

Cette table est une seule règle, écrite une seule fois : `selectByteRange()`
(`byteRange.ts#selectByteRange`) décide « 200, 206 ou 416 » — GET seul, puis `If-Range`, puis la
syntaxe confiée à `parseByteRange()` (`byteRange.ts#parseByteRange`). `renderMediaStream()` et
`renderBytes()` (ci-dessous) l'appellent toutes deux ; un test de parité rejoue chaque ligne de la
table sur un fichier et sur les mêmes octets en mémoire, et exige la même réponse.

### Des octets en mémoire — `renderBytes()`

Un contenu qui n'existe pas sur disque se sert par plages lui aussi : un segment vidéo réassemblé
par un relais **HLS** (le streaming d'Apple : une vidéo découpée en segments de quelques secondes,
listés par une playlist `.m3u8`), un fichier produit à la volée, une entrée de cache. La pile média
d'Apple (Safari, iPhone) demande ces segments par `Range` et exige un **206** exact : sans lui, la
lecture échoue. `renderBytes(body, headers?)` (`Controller.ts#Controller.renderBytes`) applique la
table ci-dessus à un `Uint8Array` :

```typescript
import { Controller, controller, route } from "@nodefony/framework";
import { HttpError } from "@nodefony/http";
import type { ContextType } from "@nodefony/http";

@controller("/live")
class LiveController extends Controller {
  constructor(context: ContextType) {
    super("live", context);
  }

  /** Un segment HLS réassemblé en mémoire par le relais. */
  @route("live-segment", { path: "/{name}.ts" })
  segment(name: string) {
    const bytes = segments.get(name); // Map<string, Uint8Array> tenue par ton service
    if (!bytes) throw new HttpError("Segment inconnu", 404, this.context);
    return this.renderBytes(bytes, {
      "Content-Type": "video/mp2t",
      ETag: `"${name}"`, // un segment ne change plus : son nom suffit comme étiquette
    });
  }
}
```

```bash
curl -si -H 'Range: bytes=0-99' https://localhost:5152/live/seg-42.ts
# HTTP/1.1 206 Partial Content
# Content-Type: video/mp2t
# Content-Range: bytes 0-99/188000
# Content-Length: 100
# Accept-Ranges: bytes
```

Ce qui change par rapport à un fichier :

| Sujet                    | Fichier (`renderMediaStream`)                       | Octets en mémoire (`renderBytes`)                                                         |
| ------------------------ | --------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `ETag`, `Last-Modified`  | **calculés** depuis la taille et la date du fichier | **fournis** par l'action dans `headers` — rien n'est calculé, le corps n'est jamais haché |
| `If-Range` par étiquette | reprise si l'`ETag` est fortement égale             | idem, avec l'`ETag` fournie ; **sans `ETag`, jamais de reprise** → 200 entier             |
| `If-Range` par date      | reprise si la date est un validateur fort           | **jamais** : une date fournie ne prouve pas que le contenu n'a pas changé dans la seconde |
| `Cache-Control`          | `private, no-cache` par défaut (`fileServing`)      | **aucun** par défaut : à toi de le poser (un segment HLS est immuable, une playlist non)  |
| `Content-Type`           | le type MIME du fichier                             | celui passé dans `headers`, sinon `application/octet-stream`                              |
| Corps envoyé             | lu par un flux, borné à la taille relevée           | le `Uint8Array` lui-même ; une tranche part en **vue** (`subarray`), **aucune copie**     |
| 304, 412                 | rend `null`, le fichier n'est pas ouvert            | rend `null`                                                                               |

`Content-Length`, `Content-Range` et `Accept-Ranges` sont toujours posés par la méthode : une valeur
passée dans `headers` sous ces noms est remplacée. Sur une WebSocket, `renderBytes()` lève une
`HttpError` 500 — une trame n'a ni statut ni plage.

> [!TIP]
> **Pourquoi l'étiquette est à toi.** Hacher le corps à chaque réponse coûterait un calcul par
> requête pour un validateur que l'application connaît déjà (un nom de segment, un numéro de
> version, un hachage calculé une fois à l'assemblage). Sans `ETag`, tout reste correct : la plage
> demandée est servie, seule la **reprise conditionnelle** (`If-Range`) retombe sur le corps entier,
> comme l'exige RFC 9110 §13.1.5.

**Hors d'un contrôleur** (un relais écrit au-dessus du transport), l'analyseur de `Range` est
publié seul :

```typescript
import { parseByteRange } from "@nodefony/framework";

parseByteRange("bytes=0-99", 1000); // { start: 0, end: 99 }
parseByteRange("bytes=-100", 1000); // { start: 900, end: 999 } — les 100 derniers
parseByteRange("bytes=5000-", 1000); // "unsatisfiable" → répondre 416
parseByteRange("bytes=0-1,5-9", 1000); // null — à ignorer → 200 entier
```

Il ne juge que la syntaxe et les bornes. La méthode (`Range` n'a de sens que sur un GET) et
`If-Range` restent à la charge de l'appelant ; dans un contrôleur, `renderBytes()` les traite pour
toi.

### Ce que `streamFile()` garantit

`streamFile()` (`Controller.ts#Controller.streamFile`) est le moteur commun, et il repose sur le
même cycle de vie que `renderStream()` ci-dessous (`HttpContext.openStream`) :

- **la réponse est prise à l'appel**, les en-têtes partent au premier morceau ;
- **un client qui raccroche détruit le flux**, donc ferme le descripteur : un téléchargement
  interrompu ne retient rien ;
- **un fichier illisible à l'ouverture** (`EACCES`) rend la page d'erreur ordinaire, 500 ; une
  lecture qui échoue en route coupe la connexion, jamais une fin propre ;
- **la longueur annoncée est tenue** : la lecture est bornée à la taille relevée (un fichier qui
  grossit pendant l'envoi n'envoie pas plus que `Content-Length`), et un extrait `start`/`end`
  annonce sa propre longueur ;
- **un fichier n'est pas un flux vivant** : ni `X-Accel-Buffering: no`, ni délai d'inactivité.

### Requêtes conditionnelles — 304, 412, reprise

Les trois helpers posent sur le fichier ENTIER une `ETag` forte et un `Last-Modified`, tirés de sa
taille et de sa date de modification, sans le lire. Les préconditions sont évaluées dans l'ordre de
RFC 9110 §13.2.2, AVANT d'ouvrir le fichier (`conditionalRequest.ts#evaluatePreconditions`) :

| Le client envoie…                                            | Réponse                                     |
| ------------------------------------------------------------ | ------------------------------------------- |
| `If-None-Match` égal (comparaison faible), ou `*`            | **304** en GET/HEAD, sans corps ; 412 sinon |
| `If-Modified-Since` ≥ date du fichier (sans `If-None-Match`) | **304** en GET/HEAD                         |
| `If-Match` différent (comparaison forte)                     | **412** `Precondition Failed`               |
| `If-Unmodified-Since` < date du fichier (sans `If-Match`)    | **412**                                     |

Le 304 porte ce qu'aurait porté le 200 : `ETag`, `Last-Modified`, `Cache-Control`, `Expires`,
`Vary` (RFC 9110 §15.4.5). Le helper rend alors `null` : aucun fichier n'a été ouvert.

**`Cache-Control: private, no-cache` par défaut.** Sans lui, `Last-Modified` rendrait la réponse
« heuristiquement cacheable » (RFC 9111 §4.2.2) : un cache partagé pourrait garder le fichier et le
resservir sans redemander — or un fichier servi par une action est le plus souvent protégé.
`private` ferme les caches partagés, `no-cache` fait revalider avant chaque réutilisation, ce qui
ne coûte qu'un 304. Un fichier public fixe le sien :

```ts
return this.renderMediaStream(file, {
  "Cache-Control": "public, max-age=3600",
});
```

Une `ETag` ou un `Last-Modified` passés dans les en-têtes (un hachage du contenu, une version)
remplacent ceux du fichier ET servent à la comparaison. Un extrait `streamFile(f, h, { start, end })`
n'est pas la représentation entière : il ne reçoit ni validateur ni évaluation.

**Ce que l'application peut changer** :

| Besoin                                                | Geste                                                                      |
| ----------------------------------------------------- | -------------------------------------------------------------------------- |
| Un autre `Cache-Control` (fichier public, `no-store`) | le passer dans les en-têtes, ou `@Header("Cache-Control", …)` sur l'action |
| Sa propre `ETag` (hachage du contenu, version)        | la passer dans les en-têtes, ou `@Header("ETag", …)` — elle sert au 304    |
| Aucun validateur, aucun 304, aucun `Cache-Control`    | `{ validators: false }` dans les options                                   |
| Le défaut de toute l'application                      | la section `fileServing` de la config du module (ci-dessous)               |

Un en-tête posé AVANT l'appel (`@Header`, `this.response.setHeader`) est respecté comme s'il était
passé en argument.

**Pour toute l'application**, la section `fileServing` de la config du module fixe le défaut
(`config.ts#fileServingSchema`) ; un appel le remplace toujours :

```ts
use("@nodefony/framework", {
  fileServing: {
    validators: true, // false : aucun validateur, aucun 304, aucun Cache-Control par défaut
    cacheControl: "private, no-cache", // null : n'en poser aucun
  },
});
```

`cacheControl` est validé au démarrage : une valeur porteuse d'un retour à la ligne (qui forgerait
un en-tête de plus) l'interrompt en nommant la clé. `{ validators: true }` dans les options d'un
appel rétablit les validateurs quand la config les a coupés.

⚠️ **La date d'un fichier n'est pas toujours fiable.** Une archive décompressée ou un build
reproductible donne la même date à tous les fichiers : deux contenus de même taille portent alors
la même `ETag`, et le client garde l'ancien sur un 304 sans que rien ne le signale. Pour ces
fichiers, passer une `ETag` tirée du contenu — le 304 reste juste — ou couper les validateurs :

```ts
// le 304 garde son sens : l'étiquette suit le contenu
return this.renderMediaStream(file, { ETag: `"${hash}"` });
// ou : aucune requête conditionnelle, le fichier part toujours entier
return this.renderMediaStream(file, {}, { validators: false });
```

### Une source qui n'est pas un fichier — `renderStream()`

La sortie d'un processus (ffmpeg, `tar`), le corps d'un `fetch()` relayé, une archive construite à
la volée : `renderStream(source, options?)` (`Controller.ts#Controller.renderStream`) répond par
ce flux d'octets, en HTTP/1.1 comme en HTTP/2. La réponse est prise à l'appel, ses en-têtes partent
au premier morceau, et la source est **détruite** à la fin quelle qu'en soit la raison. La promesse
ne rejette jamais : elle rend `{ reason, bytes }`.

```typescript
const ff = spawn("ffmpeg", args, {
  stdio: ["ignore", "pipe", "ignore"],
  windowsHide: true,
});
try {
  await this.renderStream(ff.stdout, {
    headers: { "content-type": "video/mp4" },
  });
} finally {
  ff.kill("SIGKILL"); // le flux est fini, quelle qu'en soit la raison
}
```

Page complète — options, raisons de fin, erreurs avant et après le premier octet, relais `fetch`,
pièges : [Flux d'octets](../../http/docs/byte-stream.md). Pour des **événements texte** lus par
`EventSource`, voir [Flux SSE](../../http/docs/sse.md).

## ⚠️ Erreurs — lever, rendre, observer

La règle est simple : **on lève, on ne rend pas d'erreur à la main.**

```typescript
import { nodefonyError } from "nodefony";
import { HttpError } from "@nodefony/http";

throw new nodefonyError("Article introuvable", 404); // statut porté par l'erreur
throw new HttpError("Not Found", 404, this.context); // variante enrichie du contexte
```

L'exception remonte jusqu'à `HttpKernel.onError()` (`http-kernel.ts#HttpKernel.onError`), qui délègue la mise en
forme au rendeur d'erreurs. Ce qui en sort :

- **statut normalisé** — un code absent (ou l'ancien quirk `200`) devient **500**
  (`normalizeHttpStatus()`, `error-renderer.ts#DefaultErrorRenderer.normalizeHttpStatus`) ;
- **corps structuré** : `{ code, message, result: null, error: {…}, nodefony: {…} }`, l'enveloppe
  `nodefony` portant l'environnement, l'URL et l'**identifiant de requête** — de quoi retrouver la
  trace complète dans les logs ;
- **course gérée** : si le client est déjà parti (contexte terminé ou réponse envoyée), le framework
  ne tente pas de rendre — il journalise et s'arrête (`http-kernel.ts#HttpKernel.applyRequestLoggerFromConfig`).

En **WebSocket**, il n'y a pas de statut : l'erreur devient un **code de fermeture** RFC 6455
(`renderWebsocket()`, `error-renderer.ts#DefaultErrorRenderer.renderWebsocket`) — 401/403 → 1008 (violation de politique),
5xx → 1011 (erreur interne), le reste → 4004 (plage privée). Si la socket n'est pas encore acceptée,
c'est un **rejet** de handshake. Un chemin qu'aucune route WebSocket ne sert n'atteint jamais ton
contrôleur : il reçoit un **404 HTTP** avant l'ouverture (RFC 6455 §4.2.2), le client ne voit donc
jamais d'`open`.

> [!NOTE]
> Les erreurs de ton action remontent **seules** : le Resolver n'enveloppe pas l'appel dans un
> `try/catch` inutile (`Resolver.ts#Resolver.callController`). Inutile d'attraper pour re-lever — sauf si tu veux
> vraiment traduire l'erreur en un autre statut.

## 🧩 Services injectés — trois façons

Un contrôleur étant un `Service`, il a accès au container. Trois styles, du plus simple au plus
explicite :

### 1. Résolution par nom — `this.get()`

```typescript
const catalog = this.get<CatalogService>("catalog"); // null si absent ou container nettoyé
```

`Service.get()` (`Service.ts#Service.get`) est une **façade sûre** : elle retourne `null` au lieu de lever si
le container a déjà été détaché. C'est le style à privilégier dans `initialize()`.

### 2. Injection par le constructeur — `@Inject`

```typescript
import { Inject, Fetch } from "nodefony";

@controller("/demo")
class DemoController extends Controller {
  constructor(
    context: ContextType,
    @Inject("Fetch") private fetchService: Fetch,
  ) {
    super("DemoController", context);
  }
}
```

L'injecteur lit les noms déclarés par `@Inject` et résout chaque dépendance dans le container avant
de construire (`Injector._instantiateWithStack()`, `injector.ts#Injector._instantiateWithStack`). Le **contexte n'est pas une
dépendance** : il est passé en argument par le Resolver, et les paramètres non annotés le reçoivent
dans l'ordre (`injector.ts#Injector._resolveWithStack`). Les **dépendances circulaires sont détectées** et signalées avec le
chemin complet (`injector.ts#Injector._resolveWithStack`), jamais silencieusement.

### 3. Depuis le contexte — pour un service optionnel

```typescript
const svc = this.context?.container?.get("frontend");
```

Utile quand le service peut légitimement être absent (module non chargé) et que tu veux dégrader
proprement plutôt que d'échouer à la construction.

## ⚡ Performance & mémoire

Un contrôleur est sur le **hot path** : ce qu'il alloue est multiplié par le nombre de requêtes. Le
code du framework applique — et attend de toi — les règles suivantes :

- **Zéro recopie au constructeur** : l'état per-requête vit en champs privés `null` par défaut, et
  les accesseurs dérivent du contexte (`Controller.ts#Controller.query`). Quatre allocations par requête ont
  disparu de cette façon.
- **Zéro écouteur résiduel** : plus aucun `once("onRequestEnd")` n'est posé pour ré-échantillonner
  l'état. Le seul écouteur restant est celui du flux de fichiers, explicitement retiré
  (`Controller.ts#Controller.renderView`).
- **Métadonnées d'action figées** : `@HttpCode`, `@Header`, les paramètres décorés et l'intention de
  session sont calculés **une fois** par route puis mémorisés, au lieu d'être relus par `Reflect` à
  chaque requête (`resolveActionMeta()` appelé en `Resolver.ts#Resolver.executeAction`).
- **Gardes payées seulement si présentes** : sans `@IsGranted`, la vérification d'autorisation est
  un test de nullité (`Resolver.ts#Resolver._enforceSecurity`) — 0 lookup, 0 `await`, 0 allocation.
- **Ta part du contrat** : pas de structure allouée « au cas où » dans le constructeur ni dans
  `initialize()`. Une valeur utile à 5 % des requêtes s'alloue à la demande.

## 📜 Normes appliquées

| Domaine                           | Norme                            | Comment le code s'y conforme                                                          |
| --------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------- |
| Statuts sans corps (204/205/304)  | RFC 9110 §15.3.5/§15.3.6/§15.4.5 | `isContentlessStatus` (`Response.ts#isContentlessStatus`) — aucun corps ne part       |
| Requêtes par plage                | RFC 9110 §14.1.2, §14.2          | `parseByteRange()` (`byteRange.ts#parseByteRange`)                                    |
| Plage insatisfiable → 416         | RFC 9110 §14.4, §15.5.17         | `Content-Range: bytes */<len>` (`byteRange.ts#contentRange`)                          |
| `Range` hors GET, sous `If-Range` | RFC 9110 §14.2, §13.1.5          | `selectByteRange()` (`byteRange.ts#selectByteRange`), fichier ET mémoire              |
| Validateurs d'un fichier          | RFC 9110 §8.8.2, §8.8.3          | `fileValidators()` (`conditionalRequest.ts#fileValidators`)                           |
| Ordre des préconditions → 304/412 | RFC 9110 §13.1, §13.2.2          | `evaluatePreconditions()` (`conditionalRequest.ts#evaluatePreconditions`)             |
| Cache d'un fichier protégé        | RFC 9111 §4.2.2, §5.2.2          | `Cache-Control: private, no-cache` par défaut (`Controller.ts#Controller.streamFile`) |
| Nom de fichier téléchargé         | RFC 6266 §4.3, RFC 8187          | `contentDisposition()` (`Controller.ts#contentDisposition`)                           |
| Longueur du corps tenue           | RFC 9112 §6.3, RFC 9113 §8.1.1   | `streamFile()` (`Controller.ts#Controller.streamFile`) + `ByteStream.ts#ByteStream`   |
| Redirections                      | RFC 9110 §15.4                   | Liste blanche + repli 302 (`Response.ts#HttpResponse.send`)                           |
| Média JSON sans `charset`         | RFC 8259 §11                     | Auto-JSON (`Resolver.ts#Resolver.returnController`), vérifié par le banc `auto-json`  |
| Scalaire JSON de premier niveau   | RFC 8259 §2                      | `number`/`boolean` rendus (`Resolver.ts#Resolver._callWithIdempotency`)               |
| Codes de fermeture WebSocket      | RFC 6455 §7.4                    | `renderWebsocket()` (`error-renderer.ts#DefaultErrorRenderer.renderWebsocket`)        |

## 📡 Observabilité — Studio

- **Playground** (`/nodefony/playground`, développement uniquement) : la liste de tes contrôleurs et
  de leurs actions, avec formulaire d'appel généré — transports acceptés, paramètres décorés, gardes
  (`@IsGranted`, `@Idempotent`, CSRF, intention de session). Aucun code à écrire pour essayer une
  route.
- **Routes** : le dump du routeur (data plane `GET /nodefony/framework/api/routes`).
- **Debug bar** : les phases d'une requête (`resolve`, `initialize`, `parse`, `firewall`, `action`,
  `render`, `send`) — c'est là qu'on voit si le temps part dans ton `initialize()` ou dans le rendu.

## ⚠️ Pièges (symptôme → cause → correction)

<!-- prettier-ignore -->
| Symptôme | Cause (dans le code) | Correction |
| --- | --- | --- |
| La requête pend puis expire, alors que l'action a bien tourné | `return null`/`undefined` avec un statut à corps → `waitAsync` (`Resolver.ts#Resolver.returnController`) | Retourner une valeur, ou poser `@HttpCode(204)` |
| Réponse vide alors qu'on retourne une entité ORM | Instance de classe **non** sérialisée → `waitAsync` (`Resolver.ts#Resolver.returnController`) | Retourner un objet simple, ou `renderJson(entity.toJSON())` |
| `Route Action not found` | L'action porte un nom déjà utilisé par un membre de `Controller` | Renommer : `session`, `request`, `response`, `context`, `route`, `method`, `query*`, `get`, `set`, `render*`, `redirect`, `forward` sont réservés |
| `this.session` est `null` dans `initialize()` | La session est activée **après** (`http-kernel.ts#HttpKernel.serveHttpRequest`) | Lire la session dans l'action, pas dans le hook |
| Effet de bord exécuté pour une requête finalement 401 | `initialize()` tourne avant `firewall.handleSecurity()` (`http-kernel.ts#HttpKernel.armAndGuard`) | Déplacer l'effet de bord dans l'action |
| Redirection permanente non voulue | Un statut invalide retombe sur 302, un `301` explicite reste 301 | Passer le code voulu : `this.redirect(url, 302)` |
| WS : l'état d'une frame « bave » sur la suivante | L'instance est partagée — par TOUTES les connexions en singleton (le défaut), par toute la connexion en `@Scope("request")` (`Resolver.ts#Resolver._buildParamArgs`) | Porter l'état par message, ou sur le contexte de la connexion |
| WS : l'action n'est jamais appelée | Route sans transport `WEBSOCKET` déclaré | `requirements: { methods: ["WEBSOCKET"] }` |
| Contrôleur singleton : données d'un autre utilisateur | État muté que les filets ne voient pas (`#privé`, objet muté) sur l'instance partagée | Passer par les arguments décorés, ou déclarer `@Scope("request")` |
| « Contrôleur … : écriture de « this.x » refusée » | Un état de requête écrit sur un singleton (le défaut) | Argument décoré, service `request`, ou `@Scope("request")` sur la classe |
| Event loop figé sur une route de fichier | `getFile()` synchrone (`lstatSync`, `Controller.ts#Controller.forward`) | Utiliser `getFileAsync()` (`Controller.ts#Controller.getFileAsync`) |

## 🧪 Tester une action sans serveur — `@nodefony/framework/testing`

`createHttpHarness` (`nodefony/testing/index.ts#createHttpHarness`) démarre l'APPLICATION dans le
process du test, en profil console (aucun port), et lui fait servir de vraies requêtes HTTP/1.1. Le
transport est un `http.Server` jamais mis en écoute, à qui l'on remet une connexion en mémoire
(`duplexPair` de `node:stream`) ; la requête entre par la porte des vrais serveurs
(`HttpKernel.onHttpRequest`). Routage, schémas, pare-feu, idempotence, `HEAD`, `Content-Length`,
plages d'octets : rien n'est simulé.

```ts
import { afterAll, beforeAll, expect, it } from "vitest";
import { createHttpHarness } from "@nodefony/framework/testing";
import type { IHttpHarness } from "@nodefony/framework/testing";

let app: IHttpHarness;
beforeAll(async () => {
  app = await createHttpHarness({ externalServices: false });
}, 60_000);
afterAll(async () => {
  await app.close();
});

it("rend 206 et Content-Range pour une plage", async () => {
  const res = await app.request("GET", "/media/clip", {
    headers: { range: "bytes=0-99" },
  });
  expect(res.status).toBe(206);
  expect(res.headers["content-range"]).toMatch(/^bytes 0-99\//u);
});
```

| Option / méthode                              | Ce qu'elle fait                                                                                                                 |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `externalServices`                            | `true` (défaut) : connexions ouvertes comme par le serveur. `false` : aucune, stockages du framework en mémoire.                |
| `root`                                        | racine de l'application ; défaut : le premier dossier qui porte `nodefony.config.ts` en remontant depuis le répertoire courant. |
| `env`                                         | variables posées AVANT le démarrage (elles priment sur le `.env`), rendues à leur valeur d'avant par `close()`.                 |
| `signIn(identifiant, mot de passe)`           | ouvre une session comme un client et rend les en-têtes à rejouer : `cookie` et `x-csrf-token`.                                  |
| `csrfHeaders(cookie?)`                        | sème le jeton anti-CSRF (`GET` de `/me`) ; sans argument, un anonyme qui porte le jeton.                                        |
| `request(méthode, chemin, { headers, body })` | rend `status`, `headers`, `body` (`Uint8Array`), `text()`, `json()`. En-tête `host` posé par défaut.                            |
| `close()`                                     | arrête le noyau sans terminer le process du test (`Kernel.ownsProcess`), rend le répertoire courant.                            |

Ce qu'il faut savoir :

- **Il charge le build** (`dist/`), comme le serveur. Un `dist` absent ou plus ancien que les
  sources est refusé à la création, par la règle de `doctor` (`checkFreshness`) — jamais un 404
  qu'on attribuerait au contrôleur. Le `dist` d'un module local n'est pas contrôlé.
- **Un harnais par fichier de test** : le noyau est un singleton du process (`Nodefony.getKernel()`),
  un second est refusé en le disant. Vitest isole chaque fichier dans son worker.
- **Le moteur est celui de la PRODUCTION** (le lanceur de tests pose `NODE_ENV=test`) : une zone
  du pare-feu exige une session, une écriture sous `@CsrfProtect()` le jeton. Le test
  s'authentifie donc comme un client, jamais par une exception dans le pare-feu :

  ```ts
  import { randomBytes } from "node:crypto";
  import { E2E_ADMIN_PASSWORD } from "nodefony/testing";

  app = await createHttpHarness({
    externalServices: false,
    env: {
      NF_ADMIN_PASSWORD: E2E_ADMIN_PASSWORD, // la production ne sème aucun compte sans lui
      NF_CSRF_SECRET: randomBytes(32).toString("base64"), // exigé par env.ts, absent d'un clone
      NF__SECURITY__ALLOWINSECURECREDENTIALS: "true", // la socket en mémoire n'a pas de TLS
    },
  });
  const admin = await app.signIn("admin", E2E_ADMIN_PASSWORD);
  await app.request("DELETE", "/api/items/42", { headers: admin });
  ```

  Une garde de RÔLE ne se prouve qu'avec un compte connecté SANS le rôle : le test généré en crée
  un par `users.createUser`. Fusion des cookies et rejeu du jeton : `replayHeaders` (cœur), la
  même règle que `csrfHeaders` de `nodefony/testing`.

- **HTTP/1.1 seul, pas de jar de cookies général** : `set-cookie` est rendu brut, hors `signIn`
  et `csrfHeaders`.
- `nodefony create controller --kind rest` génère ce test (`tests/<route>-http.test.ts`).

## 🧪 Tests & couverture

Trois familles couvrent la brique — les **chiffres exacts vivent dans la carte de tests** de la page
(régénérée depuis vitest, jamais figée dans le texte) :

- **unitaires** — `Controller.test.ts` : chaque helper isolé (`setContext`, `renderJson`, `render`,
  `renderResponse`, `renderView`, `setRoute`/`getSession`, getter `session`, `redirect`, messages
  flash, `forward`, `getFile`/`getFileAsync`, `renderFileDownload`, `renderMediaStream`,
  `renderBytes`), plus une table de **parité** qui exige la même réponse d'un fichier et des mêmes
  octets en mémoire pour chaque cas de plage ; `selectByteRange.test.ts` et `parseByteRange.test.ts` :
  la règle de plage, sans serveur ;
  `controller-als.test.ts` : le repli sur l'ALS quand le contexte n'est pas porté par l'instance ;
  `Resolver.test.ts` : le hook `initialize()`, la traduction des retours (HTTP **et** WS), les
  statuts sans corps, la résolution `module:controller:action`.
- **intégration** (serveur réel) — `auto-json.test.ts` (conformité du retour automatique : statut,
  type de média sans `charset`, longueur en octets), `errors.test.ts` (forme du corps d'erreur),
  `body-content-types.test.ts` (corps parsé selon le type de contenu), `fileStream.test.ts` (flux et
  plages, dont 416 et le repli sur 200 ; octets en mémoire en HTTP/1.1 et HTTP/2, vérifiés octet par
  octet).
- **sondes de cycle de vie** — `lifecycle-init-crash.test.ts` : un `initialize()` qui lève donne un
  500 cohérent et laisse le serveur sain.

Ce qui **manque** aujourd'hui : aucun banc de charge ni de mémoire dédié au contrôleur seul (le coût
est mesuré au niveau du pipeline complet, via `memory.test.ts` de `@nodefony/http` et les suites de
charge). Pour ces axes, voir les skills `nodefony-load-test` et `nodefony-check-memory-health`.

Couverture : `npm run coverage` dans `@nodefony/framework`.

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Framework — vue d'ensemble](index.md) · [Toute la documentation](../../../../../docs/index.md)
- 🧭 **Pages sœurs** : [Routage](routing.md) (comment l'URL trouve ta route) · [Décorateurs](decorateurs.md) (`@Get`, `@Body`, `@IsGranted`…) · [Idempotence](idempotence.md) (mutations rejouées)
- Où le contrôleur s'insère dans le pipeline → [pipeline de requête](../../../../../docs/architecture/pipeline-requete.md)
- Qui authentifie avant ton action → [Firewall](../../security/docs/firewall.md)
- Signatures exactes des membres publics → graphe symbolique `.ai/symbols.json`
