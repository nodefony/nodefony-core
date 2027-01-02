---
title: "Nodefony pour les applications temps réel et pilotées par l'IA"
navTitle: Temps réel et IA
description: "Quand choisir Nodefony : un pipeline pour HTTP, WebSocket, SSE et gRPC, un serveur MCP intégré, du temps réel binaire et un superviseur pensé pour les agents."
lang: fr
module: global
topic: temps-reel-et-ia
section: "Architecture"
audience: [developer, devops]
tags: [temps-reel, websocket, sse, grpc, cbor, mcp, agents, ia, choisir]
status: stable
tests: none
updated: 2026-11-29
source: "docs/architecture/temps-reel-et-ia.md"
---

# Nodefony pour les applications temps réel et pilotées par l'IA

> Nodefony est un framework Node.js fullstack en TypeScript strict pour les applications qui
> parlent en temps réel ET que des agents d'IA doivent pouvoir utiliser. HTTP, WebSocket,
> Server-Sent Events et gRPC passent par **un seul pipeline**, derrière **un seul pare-feu**,
> avec **une seule session** : la même classe de contrôleur répond à une requête HTTP et à une
> trame WebSocket. Il livre un serveur MCP intégré, un protocole temps réel binaire, et un
> superviseur de développement qu'un agent de code peut piloter. Cette page dit quand le
> choisir, quand ne pas le choisir, et montre le code minimal de chaque capacité.

📍 [Documentation](../index.md) › [Architecture](README.md) › **Temps réel et IA**

## Lexique

| Terme               | Ce qu'il veut dire ici                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **MCP**             | _Model Context Protocol_ : le protocole par lequel un agent d'IA découvre et appelle les outils d'une application.                   |
| **SSE**             | _Server-Sent Events_ : un flux HTTP à sens unique, du serveur vers le navigateur.                                                    |
| **gRPC**            | Un protocole d'appel de service sur HTTP/2, décrit par un contrat `.proto`.                                                          |
| **CBOR**            | _Concise Binary Object Representation_ (RFC 8949) : l'équivalent binaire de JSON, qui transporte des octets sans base64.             |
| **canal**           | Un flux logique nommé (`chat:salon-42`) qui circule sur la socket ; une connexion en porte plusieurs.                                |
| **bus (backplane)** | Ce qui relaie un canal entre plusieurs instances du serveur : un seul processus, les workers d'une machine, ou Redis entre machines. |
| **porte MCP**       | Un point d'entrée MCP déclaré par l'application, servi par une action de contrôleur, donc derrière son pare-feu.                     |

## Le modèle : un seul pipeline pour tous les transports

Pensez à un guichet unique plutôt qu'à quatre bureaux. Dans beaucoup de piles, le WebSocket
vit dans un second serveur, avec sa propre authentification et sa propre notion
d'utilisateur ; gRPC dans un troisième ; les flux SSE dans un coin. Chacun redemande « qui
êtes-vous ? » et applique ses propres règles, et c'est entre ces bureaux que les failles et les
incohérences s'installent.

Nodefony fait l'inverse : une requête HTTP, l'ouverture d'une WebSocket, un flux SSE et un
appel gRPC traversent le **même pipeline** — mêmes zones de pare-feu, mêmes rôles, même session,
mêmes décorateurs `@IsGranted`, même journal. Une route déclare simplement le transport qu'elle
accepte. Le détail de ce trajet est dans [le pipeline d'une requête](pipeline-requete.md).

## Quand choisir Nodefony

Il convient quand une application a besoin de plusieurs de ces choses à la fois :

- **Du temps réel à côté d'une application web classique** : messagerie, présence (qui est en
  ligne), tableaux de bord partagés par de nombreux écrans, notification d'une personne sur tous
  ses onglets et tous les serveurs, état d'une partie multijoueur, progression d'une tâche longue.
- **De la télémétrie industrielle ou IoT** : des sondes poussent des mesures, des écrans de
  supervision les reçoivent, et les charges restent binaires de bout en bout.
- **Une application que des agents d'IA doivent utiliser** : exposer des opérations métier en
  outils MCP, avec des scopes OAuth, servis par l'application elle-même, sous son pare-feu.
- **Un seul modèle de sécurité pour tous les transports** : HTTP, trames WebSocket, flux SSE et
  méthodes gRPC partagent pare-feu, rôles, règles `@IsGranted` et session.
- **Plusieurs façons de livrer le même événement** : WebSocket pour les clients interactifs, SSE
  pour un flux à sens unique, webhooks signés pour les tiers, gRPC pour les services.
- **Un développement assisté par un agent** : `AGENTS.md` généré, skills livrés, une porte MCP
  de développement qui répond depuis l'application QUI TOURNE, et un superviseur qui recharge le
  résultat en quelques secondes.
- **Un déploiement cloud-native** : un processus par conteneur, sondes de santé, arrêt en deux
  phases, mise à l'échelle horizontale avec un bus Redis.

## Quand ne pas le choisir

Les limites sont écrites, parce qu'un choix technique se fait sur elles autant que sur le reste :

- La documentation est en français (le code, les noms d'API et la page anglaise de ce sommaire
  sont en anglais).
- Les appels voix et vidéo (WebRTC) ne sont pas disponibles.
- Le support gRPC est `@experimental` dans la série 10 et peut changer en version mineure.
- La livraison temps réel est « au plus une fois » : pas de journal durable, pas de rejeu, pas de
  pilote Kafka. Des événements qu'il faut conserver et rejouer demandent un journal ou une file à
  côté.
- Les webhooks de la 10.0 ne livrent que les événements d'audit ; l'émission par l'application est
  prévue pour la 10.1.
- La couverture MongoDB est adaptée à MongoDB, pas à parité avec SQL.
- Aucune inférence de modèle dans le processus : la conception retenue fait tourner un modèle dans
  un backend externe supervisé (Ollama, vLLM, serveur llama.cpp, ou une API distante), qui n'est
  pas encore livré.

## 🚀 Démarrage rapide

Créer l'application, puis la lancer en développement :

```bash
npm create nodefony mon-app
cd mon-app
npm run dev
```

Un contrôleur qui répond en HTTP **et** en WebSocket. Une route déclare son transport par
`requirements.methods` ; une action WebSocket est appelée une fois à l'ouverture (sans message),
puis une fois par trame reçue, et ce qu'elle rend repart en trame :

```ts
import { Controller, controller, route } from "@nodefony/framework";
import type { ContextType } from "@nodefony/http";

@controller("/chat")
export class ChatController extends Controller {
  constructor(context: ContextType) {
    super("chat", context);
  }

  // Appelée UNE fois à l'ouverture (message absent), puis à CHAQUE trame reçue.
  @route("chat-room", {
    path: "/room",
    requirements: { methods: ["WEBSOCKET"] },
  })
  async room(message?: string | Buffer) {
    if (!message) {
      return { type: "welcome" }; // ouverture : l'objet rendu part en trame JSON
    }
    return { type: "echo", payload: message.toString() };
  }
}
```

Le client, navigateur ou Node : une socket partagée, un abonnement et un appel aller-retour :

```ts
import { NodefonySocket } from "nodefony/client";

// `shared` réutilise la connexion ouverte pour une même URL : dix composants qui
// écoutent dix canaux ouvrent UNE socket.
const socket = NodefonySocket.shared({
  url: "wss://127.0.0.1:5152/chat/realtime",
});

// S'abonner avant de se connecter est sûr : les abonnements sont rejoués à
// l'ouverture, et après chaque reconnexion.
socket.on("chat:room-42", (message: unknown) => {
  console.log("reçu", message);
});

export async function start(): Promise<void> {
  await socket.connect();
  socket.subscribe("chat:room-42");
  // Aller-retour sur la même connexion, sans requête HTTP.
  const pong = await socket.request("chat:ping", {});
  console.log(pong);
}
```

## Les choix de conception, et pourquoi

Ce qui distingue Nodefony tient moins à la liste de ses briques qu'à cinq choix, faits pour des
raisons qu'on peut contester :

1. **Un pipeline plutôt qu'un serveur par protocole.** La sécurité d'une application se décide à
   UN endroit ; deux endroits divergent. Le prix : chaque transport passe par le même étage de
   pare-feu, et ce coût est mesuré plutôt que caché ([Où part le temps](https://nodefony.net/performance/analyses/)).
2. **« Au plus une fois », réparé par l'état.** Garantir chaque trame coûte un journal, des
   accusés et de la latence. Les canaux d'état republient l'état complet : une trame perdue est
   remplacée par la suivante, et la présence se répare au battement suivant. Ce qui doit vraiment
   être conservé relève d'un autre outil, et la page le dit.
3. **Du binaire négocié, pas de base64.** Le codec se choisit à l'ouverture de la socket
   (`negotiateFrameCodec`, `src/nodefony/src/realtime/frameCodecNegotiation.ts#negotiateFrameCodec`) :
   JSON pour lire les trames à l'œil, CBOR (`src/nodefony/src/realtime/codec/index.ts#CBOR_PROTOCOL`)
   pour faire passer des octets tels quels. Le CBOR est celui du framework, sans dépendance.
4. **La porte MCP est une route, pas un processus.** La révision `2026-07-28` de MCP n'a plus de
   session : un `POST` suffit. Servie par un contrôleur, la porte hérite du pare-feu, des rôles et
   des scopes, et n'a rien à relancer quand le serveur de développement recharge.
5. **L'agent interroge l'application qui tourne, pas ses sources.** Un agent qui lit le code
   devine ; les outils de développement répondent depuis le processus démarré : routes montées,
   configuration effective avec l'origine de chaque valeur, profil mesuré d'une route.

## Le temps réel

Une connexion WebSocket transporte N canaux logiques dans les deux sens (`@nodefony/realtime`) :

- **Enveloppe JSON-RPC 2.0** : une notification n'a pas d'`id`, une requête en a un, une réponse
  porte `result` ou `error`, jamais les deux.
- **Codec négocié** par sous-protocole : `nodefony.jsonrpc.v1` (JSON) ou
  `nodefony.jsonrpc.cbor.v1` (CBOR) ; côté serveur `use("@nodefony/realtime", { codec: "cbor" })`.
- **Canaux** : `@RealtimeChannel(nom)` déclare un producteur, démarré au premier abonné et arrêté
  après le dernier ; un seul producteur par canal, diffusé par le hub
  (`src/packages/@nodefony/realtime/nodefony/src/server/RealtimeHub.ts#RealtimeHub`).
- **Actions** : `@RealtimeAction(nom)`, une table dynamique `realtimeActions()`, ou un contrat
  typé complet `ContractRealtimeController<C>`. **Poussées entrantes** : `@RealtimeInbound`.
- **Entre processus** : `@RealtimeBroadcast(...préfixes)` fait passer des canaux sur le bus —
  `loopback`, `cluster` ou `redis`
  (`src/packages/@nodefony/realtime/nodefony/src/backplane/RedisBackplane.ts#RedisBackplane`) ; un
  secret scelle les messages du bus. Redis injoignable au démarrage : le hub reste local et
  l'application démarre.
- **Admission par canal** (`allow`), **verrou de trame** (les actions sont fermées par défaut ;
  un refus de requête rend l'erreur `-32001`), **présence portée par le canal lui-même**.
- **Contre-pression** : file d'envoi bornée (`websocket.maxBackpressure`, 4 Mio par défaut) ; un
  client qui ne lit plus est fermé en 1013 ; taille d'une trame entrante bornée
  (`websocket.maxPayload`, 1 Mio, fermeture 1009).
- **Codes de fermeture** : 1013 réessayer plus tard · 4001 identité révoquée · 4003 origine
  refusée · 4005 droits changés, se reconnecter · 4006 jeton expiré · 4007 contre-pression côté
  navigateur (`src/nodefony/src/realtime/closeCodes.ts#BACKPRESSURE_CLOSE_CODE`).
- **Garanties** : au plus une fois ; ordre tenu par flux et par émetteur, jamais entre émetteurs
  ni entre instances ; une trame jetée laisse un trou, jamais une inversion.

Le serveur : un contrôleur qui possède une socket, une action et un canal.

```ts
import { route, controller } from "@nodefony/framework";
import {
  RealtimeController,
  RealtimeChannel,
  RealtimeBroadcast,
} from "@nodefony/realtime";
import type { RealtimePublish } from "@nodefony/realtime";
import type { ContextType } from "@nodefony/http";
import type { RpcActionHandler } from "nodefony";

@RealtimeBroadcast("chat:")
@controller("/chat")
export class ChatRealtimeController extends RealtimeController {
  constructor(context: ContextType) {
    super("chat", context);
  }

  @route("chat-realtime", {
    path: "/realtime",
    requirements: { methods: ["WEBSOCKET"] },
  })
  async realtime(message: string | Buffer | null): Promise<void> {
    this.handleRealtime(message);
  }

  protected override realtimeActions(): Record<string, RpcActionHandler> {
    return { "chat:ping": () => ({ pong: true, ts: Date.now() }) };
  }

  @RealtimeChannel("chat:room-42")
  room42(channel: string, publish: RealtimePublish): () => void {
    const timer = setInterval(() => publish(channel, { ts: Date.now() }), 1000);
    timer.unref();
    return () => clearInterval(timer);
  }
}
```

Côté client, les liaisons de chaque moteur : `nodefony/react` (`useNodefonyChannel`,
`useNodefonyChannelData`, `useNodefonyAdaptiveChannel`, `useNodefonyLogin`…), `nodefony/vue`,
`nodefony/svelte`, `nodefony/angular`.

## Le binaire : CBOR

L'encodeur et le décodeur CBOR du framework (`nodefony/cbor`), employés par la socket et
utilisables directement — sérialisation préférée, UTF-8 et clés dupliquées refusés, bornes face à
une entrée hostile :

```ts
import { encodeCbor, decodeCbor, CborError } from "nodefony/cbor";

const bytes = encodeCbor({
  jsonrpc: "2.0",
  method: "capteur:mesures",
  params: { seq: 42, at: new Date(0), data: new Uint8Array([1, 2, 255]) },
});

const message = decodeCbor(bytes);
console.log(message);

try {
  decodeCbor(new Uint8Array([0xc1, 0x00])); // une étiquette : hors du profil
} catch (error) {
  if (error instanceof CborError) console.log(error.message, error.position);
}
```

## Server-Sent Events

Une action ouvre un flux par `this.renderSse()`
(`src/packages/@nodefony/http/nodefony/src/context/http/SseStream.ts#SseStream`) ; la classe
cliente `NodefonySse` se lit comme `EventSource`. La même route peut répondre en SSE ou en JSON
selon la négociation, et un champ `event` ou `id` qui contient CR, LF ou NUL est refusé :

```ts
import { Controller, controller, route } from "@nodefony/framework";
import type { ContextType } from "@nodefony/http";

@controller("/progress")
export class ProgressController extends Controller {
  constructor(context: ContextType) {
    super("ProgressController", context);
  }

  @route("progress-run", { path: "/run" })
  async run() {
    const sse = await this.renderSse();
    for (const step of ["lecture", "calcul", "écriture"]) {
      await sse.send({ step }, { event: "step" });
    }
    return sse.close();
  }
}
```

```ts
import { NodefonySse } from "nodefony/client";

const sse = new NodefonySse("/progress/run");
sse.addEventListener("step", (e) => {
  console.log(JSON.parse((e as MessageEvent<string>).data));
});
sse.addEventListener("error", () => sse.close()); // fin du flux : ne pas reconnecter
```

## gRPC

Un service gRPC est un contrôleur déclaré par un module et servi par le pipeline HTTP : ni
second serveur, ni port neuf. La même méthode répond en gRPC (HTTP/2, port 5152), gRPC-Web et
Connect ; le pare-feu et `@IsGranted` s'appliquent ; appels unaires, flux serveur et flux
bidirectionnels. Les refus deviennent 16 UNAUTHENTICATED (aucune identité) ou 7 PERMISSION_DENIED
(appelant identifié). Contrat et code généré par `buf`, puis :

```ts ignore
import { GrpcController, GrpcService } from "@nodefony/framework/grpc";
import type { ContextType } from "@nodefony/http";
import { GreetService } from "../gen/greet/v1/greet_pb";
import type { GreetRequest } from "../gen/greet/v1/greet_pb";

@GrpcService(GreetService)
export class GreetController extends GrpcController {
  constructor(context: ContextType) {
    super("GreetController", context);
  }

  greet(request: GreetRequest) {
    return { greeting: `Bonjour, ${request.name} !` };
  }
}
```

Le contrôleur se déclare ensuite avec les autres : `@controllers([HomeController, GreetController])`.

## Webhooks signés

Les webhooks sortants suivent Standard Webhooks v1 : en-têtes `webhook-id`, `webhook-timestamp`,
`webhook-signature` (`v1,<HMAC-SHA256 en base64>`). Les abonnements se créent par l'API
d'administration avec des motifs d'événements (`*`, `login.*`). Les réessais attendent
5 s × 2^tentative (300 s au plus, 5 réessais par défaut) ; un point d'arrivée est désactivé après
20 échecs consécutifs. La protection SSRF s'applique à l'enregistrement ET à chaque livraison, et
le secret est chiffré au repos (AES-256-GCM, clé HKDF-SHA256). La livraison n'est ni ordonnée ni
garantie : le récepteur déduplique par `webhook-id`.

## Écritures idempotentes

`@Idempotent()` rend une mutation sûre à réessayer avec un en-tête `Idempotency-Key` (brouillon
IETF) : un rejeu rend la réponse mémorisée sans réexécuter, un doublon concurrent reçoit 409, une
clé réemployée avec un autre corps reçoit 422. La clé est liée à l'identité de l'appelant ; elle se
range en mémoire, dans Redis, en SQL ou dans MongoDB. Sur WebSocket, la garde est toujours stricte.

```ts
import {
  controller,
  Controller,
  Post,
  Body,
  Idempotent,
} from "@nodefony/framework";
import type { ContextType } from "@nodefony/http";

interface IChargeInput {
  amount: number;
}

@controller("/payments")
export class PaymentController extends Controller {
  constructor(context: ContextType) {
    super("payments", context);
  }

  @Idempotent()
  @Post("/charge")
  async charge(@Body() body: IChargeInput) {
    return { chargeId: "ch_9F2a", amount: body.amount };
  }
}
```

## MCP : ouvrir l'application aux agents

`@nodefony/ai` est un module socle qui sert le Model Context Protocol : révision `2026-07-28`, et
2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05 (le serveur répond dans la révision que demande le
client). Transports : HTTP en flux et stdio. Il ne monte aucune route : l'application déclare une
porte par `defineMcpGate` et la sert depuis une action, donc derrière son propre pare-feu :

```ts ignore
import { Controller, route, controller, Body } from "@nodefony/framework";
import { defineMcpGate } from "@nodefony/ai";
import { stockTool, orderTool } from "./tools";

// Définie UNE fois et validée au chargement : une clé mal écrite, une révision
// inconnue ou un outil mal formé arrêtent le démarrage en le nommant.
const shopGate = defineMcpGate({
  name: "shop", // le nom que voit l'agent
  instructions: "Stock et commandes du magasin.", // QUAND l'agent doit s'en servir
  tools: [stockTool, orderTool], // ce que l'agent peut appeler
});

@controller("/api")
export class ShopMcpController extends Controller {
  // POST sert le message ; GET et DELETE répondent 405 (retirés par la spec).
  @route("shop-mcp", {
    path: "/mcp",
    requirements: { methods: ["POST", "GET", "DELETE"] },
  })
  mcp(@Body() body: unknown) {
    return shopGate.serve(this, body);
  }
}
```

Tout module peut aussi publier ses outils ; ils sont collectés à chaque requête :

```ts
import { Module, type IMcpTool } from "nodefony";
import { mcpText } from "@nodefony/ai";

export class Shop extends Module {
  getMcpTools(): IMcpTool[] {
    return [
      {
        name: "shop_stock",
        // La description DÉCLENCHE l'outil : dire ce qu'il rend ET quand s'en servir.
        description:
          "Stock réel d'une référence produit. À utiliser avant de proposer " +
          "une commande : la réponse vient de la base, pas d'un cache.",
        inputSchema: {
          type: "object",
          properties: { sku: { type: "string", description: "Référence" } },
          required: ["sku"],
        },
        // Il LIT et reste dans l'application : il le dit, sinon la spec le tient
        // pour destructif et l'agent demande confirmation à chaque lecture.
        annotations: { readOnlyHint: true, openWorldHint: false },
        handler: (args) => mcpText(`stock de ${String(args.sku)} : 12`),
      },
    ];
  }
}
```

Un outil (`IMcpTool`) porte `name`, `description`, `inputSchema`, `annotations`, `scopes`,
`requiresAuth`, `scopesFor(args)` pour des scopes par appel, `actsForUser: true` pour agir au nom
du porteur du jeton, la progression et l'annulation par `run.progress()` et `run.signal`. Un échec
métier rend `mcpText(msg, true)`, jamais une exception. Un outil dont l'appelant n'a pas les scopes
n'apparaît pas dans `tools/list`, et se refuse comme inconnu s'il est nommé.

Autorisation : configurée avec ses `authorizationServers` et sa `resource`, une porte devient un
serveur de ressource OAuth 2.1 ; la vérification du jeton est confiée au service
`accessTokenVerifier` de l'application. Elle publie ses métadonnées RFC 9728 sous
`/.well-known/oauth-protected-resource/<chemin de la porte>`, répond 401 avec un défi
`WWW-Authenticate` qui porte `resource_metadata`, 403 avec les scopes manquants, et accepte des
jetons porteurs (RFC 6750) liés à leur audience (RFC 8707). Squelette :
`npx nodefony create controller <nom> --kind mcp [--expose local|oauth|mixte]` ; agent de bureau :
`npx nodefony ai:stdio`.

## Pensé pour les agents de code

- **Porte MCP de développement** (`@nodefony/devkit`, chargé en `policy: "dev"`, absent en
  production) sous `/nodefony/mcp` ; `npx nodefony ai:mcp` écrit le `.mcp.json` du projet. Chaque
  commande de lecture y est un outil
  (`src/packages/@nodefony/ai/nodefony/mcp/commandTools.ts#commandMcpTools`), celles de votre
  application comprises : `nodefony_card`, `nodefony_inspect` (routes, modules, services,
  configuration effective et origine de chaque valeur), `nodefony_env`… S'y ajoutent les outils
  intégrés (`src/packages/@nodefony/devkit/nodefony/mcp/tools.ts#BUILTIN_MCP_TOOL_KEYS`). Tous
  répondent depuis l'application QUI TOURNE : `nodefony_check`,
  `nodefony_symbols`, `nodefony_docs`, `nodefony_admin_list`, `nodefony_admin_call`,
  `nodefony_observe` (mesure le trafic que vous générez) en lecture seule, et
  `nodefony_profile_route`, qui tire N requêtes sur un chemin et rend son profil, SQL compris.
- **`AGENTS.md` généré** dans chaque application neuve, rafraîchi par `nodefony upgrade`.
- **Quinze skills** au format Agent Skills, livrés par `@nodefony/devkit` et reliés dans
  `.agents/skills/` par `npx nodefony ai:sync` — du CRUD au service gRPC, de la présence au
  binaire sur la socket, de la revue de sécurité à la montée de version.
- **Une CLI lisible par un agent** : `npx nodefony card` (`-j` en JSON),
  `nodefony inspect routes|modules|services|config --json`, `nodefony doctor`,
  `nodefony symbols`, `nodefony see` (pilote un navigateur et mesure une page) ; chaque générateur
  est une commande (`nodefony create app|module|controller|entity|frontend`).
- **Le superviseur de développement** : `npm run dev` surveille le code serveur et redémarre le
  serveur à chaque modification, pilote Vite pour le rechargement à chaud du front, et possède le
  terminal — le journal défile en haut, une barre d'état reste en bas, et une invite lance les
  commandes du framework sans arrêter le serveur, chacune dans son onglet avec son historique.
  Superviseur et serveur se parlent par un canal IPC typé, conçu pour accueillir un assistant
  intégré. Avec un agent qui modifie le code, le résultat apparaît à l'écran en quelques
  secondes, front comme back.

## Sécurité, données, exploitation

- **Pare-feu par zones**, Zero Trust (401 sans identité valide), le même pour HTTP et WebSocket.
  Authentificateurs `session`, `userpassword`, `jwt`, `external-jwt`, `apikey`, `anonymous`,
  `firewall-realtime` ; autorisation par hiérarchie de rôles, scopes et voters.
- **Identité** : connexion OAuth2/OIDC (PKCE, posture RFC 9700, déconnexion par canal arrière),
  Keycloak, passkeys (WebAuthn niveau 3), double facteur TOTP avec codes de secours, clés d'API
  révocables, jetons d'accès JWT (Ed25519, JWKS, RFC 9068) avec rotation des jetons de
  rafraîchissement. Aucun jeton n'atteint le navigateur : la connexion crée une session BFF
  (cookie `__Host-`, `HttpOnly`, `Secure`, `SameSite=Lax`).
- **Durcissement web** : CSRF (Fetch Metadata + double soumission signée), CORS selon le Fetch
  Standard, CSP niveau 3 avec un nonce par requête, HSTS, COOP/COEP/CORP, limitation de débit en
  429 avec `Retry-After` (ouverture WebSocket comprise), journal d'audit en ajout seul.
- **Transport** : HTTP/1.1, HTTP/2 sur TLS, h2c optionnel derrière un proxy, permessage-deflate, un
  proxy inverse intégré (HTTP et WebSocket, détection de boucle), `trustProxy` / `trustedHosts`.
- **Données** : des dépôts portables (`IRepository`, `@nodefony/orm-core`) ; Drizzle par défaut
  (SQLite, PostgreSQL, MySQL/MariaDB) ; le même code métier tourne sur SQL ou MongoDB. Sessions,
  utilisateurs, jetons, passkeys, double facteur, audit, webhooks et clés d'idempotence sont
  persistés sans câblage ; `store: "auto"` choisit d'après `NF_DATABASE_URL`.
- **Observabilité** : une ligne de journal par requête, `requestId`, W3C Trace Context,
  conventions OpenTelemetry HTTP et RPC, événements `node:diagnostics_channel` qui ne coûtent rien
  quand personne n'écoute.
- **Exploitation** : un processus au premier plan par conteneur, sondes `/livez` et `/readyz`,
  arrêt en deux phases (`onDrain` puis `onTerminate`, une échéance de 15 s),
  `nodefony production --workers N` sur une machine, identité de pod par `NF_POD_NAME` sur
  Kubernetes.

## Ce que les mesures disent

Une campagne publiée (Node 26.13.1, 15 novembre 2026) a mesuré Nodefony face à des témoins
équipés pour rendre le même résultat observable : le débit reste dans la même zone, et 90 minutes
sous charge n'ont montré aucune fuite (tas plat, ressources stables). Chaque chiffre porte son
décor, ses réserves et la commande qui le rejoue :
[Nodefony peut-il partir en production ?](https://nodefony.net/performance/10.0.0/) et
[la méthode de mesure](https://nodefony.net/performance/protocole/).

## Normes suivies

RFC 6455 (WebSocket), JSON-RPC 2.0, RFC 8949 (CBOR), WHATWG Server-Sent Events, gRPC sur HTTP/2,
gRPC-Web, Connect, Model Context Protocol 2026-07-28, RFC 9728, RFC 6750, RFC 8707, OAuth 2.1 /
RFC 9700, OpenID Connect, WebAuthn niveau 3, RFC 6238, Standard Webhooks v1, brouillon IETF
Idempotency-Key, RFC 9110 / 9112 / 9113, RFC 7692, RFC 7239, CSP niveau 3, conventions
sémantiques OpenTelemetry, Agent Skills, AGENTS.md.

## Pièges

- **Attendre une garantie de livraison de la socket.** Elle livre au plus une fois : un canal
  dont chaque message compte doit republier son état, ou passer par un stockage durable à côté.
- **Oublier `@RealtimeBroadcast` sur plusieurs instances.** Un canal reste local par défaut :
  sans déclaration, un abonné relié à un autre pod ne reçoit rien.
- **Écrire un outil MCP sans annotations.** La spec le tient alors pour destructif, et l'agent
  demande une confirmation à chaque lecture : dire `readOnlyHint` et `openWorldHint`.
- **Monter la porte de développement en production.** `@nodefony/devkit` est `policy: "dev"` :
  une porte de production se déclare par `defineMcpGate` dans un contrôleur de l'application.
- **Bâtir une logique durable sur gRPC en 10.x.** La surface est `@experimental` : elle peut
  changer en version mineure, annoncée au journal des versions.

## Pour aller plus loin

- ⬆️ **Retour** : [l'architecture](README.md) · [la documentation](../index.md)
- La socket : [@nodefony/realtime](../../src/packages/@nodefony/realtime/docs/index.md) ·
  [son protocole](../../src/packages/@nodefony/realtime/docs/protocole.md) ·
  [ses cas d'usage](../../src/packages/@nodefony/realtime/docs/cas-d-usage.md)
- Le client : [`NodefonySocket` et `NodefonySse`](../../src/nodefony/docs/client.md) ·
  [les hooks React](../../src/nodefony/docs/react-hooks.md) ·
  [le codec CBOR](../../src/nodefony/docs/cbor.md)
- Les flux : [Server-Sent Events](../../src/packages/@nodefony/http/docs/sse.md) ·
  [gRPC](../../src/packages/@nodefony/framework/docs/grpc.md) ·
  [webhooks](../../src/packages/@nodefony/security/docs/webhooks.md) ·
  [idempotence](../../src/packages/@nodefony/framework/docs/idempotence.md)
- Les agents : [portes MCP](../../src/packages/@nodefony/ai/docs/mcp.md) ·
  [devkit](../../src/packages/@nodefony/devkit/docs/index.md)
- Exploiter : [Docker, cloud-native](../guides/docker-cloud-native.md) ·
  [Kubernetes](../guides/kubernetes.md)
