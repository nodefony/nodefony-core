# @nodefony/realtime

<!-- nf-en:begin — GÉNÉRÉ par scripts/generate/readmes.mjs depuis la description du package.json — ne pas éditer ici. -->

> **@nodefony/realtime** — Nodefony realtime server: channels, presence, bidirectional JSON-RPC 2.0 calls in JSON or binary CBOR, backpressure, multi-instance fan-out. Part of [Nodefony](https://nodefony.net/), the fullstack Node.js framework with HTTP and WebSocket in one context, binary CBOR realtime, gRPC and MCP for AI agents. [Documentation](https://nodefony.net/docs/modules/realtime/).

<!-- nf-en:end -->

Couche realtime serveur Nodefony — **la Socket Nodefony** : hub WebSocket fan-out, protocole
JSON-RPC 2.0 (peer isomorphe partagé avec le client du cœur) et backplane cluster interchangeable
(`loopback`, `cluster` IPC, `redis`) ouvert aux drivers écrits par l'application.

> 📖 **La doc complète est dans [`docs/`](./docs/)** — vulgarisée, avec analogies physiques,
> schémas et exemples. Lis-la dans Studio (`/nodefony/documentation` → section Realtime) pour le
> rendu Mermaid + admonitions + blocs de code copiables.

## Installation

Workspace npm — déjà inclus dans `nodefony-core`. Dans une application, le module se déclare dans
le manifeste `modules` de `nodefony.config.ts` :

```typescript
import { defineConfig, use } from "nodefony";

export default defineConfig(() => ({
  modules: [
    "@nodefony/http",
    "@nodefony/framework",
    use("@nodefony/realtime", { backplane: { driver: "loopback" } }),
  ],
}));
```

## Usage côté client

Le client navigateur **n'est pas dans ce module** : il vit dans le cœur, importable sans dépendre
du serveur (isomorphisme). Le subpath est **`nodefony/client`**.

```typescript
import { NodefonySocket } from "nodefony/client";

const socket = NodefonySocket.shared({ url: "wss://app.com/realtime" });

await socket.subscribe("chat:room");
socket.on("chat:room", (msg) => console.log(msg));

// RPC bidirectionnel
const pong = await socket.request("nodefony:kernel:ping");
```

En React, les hooks sont sous `nodefony/react` (`useNodefony`, `useNodefonyChannel`…).

## Usage côté serveur

Un controller realtime est un controller Nodefony ordinaire qui étend la classe abstraite
`RealtimeController`. Le protocole (poignée de main, découpage des frames, abonnements, nettoyage)
est porté par la base ; le controller ne déclare que son métier.

```typescript
import { controller, route } from "@nodefony/framework";
import {
  RealtimeController,
  RealtimeChannel,
  RealtimeInbound,
} from "@nodefony/realtime";
import type { RealtimePublish } from "@nodefony/realtime";
import type { ContextType } from "@nodefony/http";

@controller("/chat")
class ChatController extends RealtimeController {
  constructor(context: ContextType) {
    super("chat", context);
  }

  /** La porte : l'URL WebSocket que le navigateur ouvre. */
  @route("chat-realtime", {
    path: "/realtime",
    requirements: { methods: ["WEBSOCKET"] },
  })
  async realtime(message: string | Buffer | null): Promise<void> {
    this.handleRealtime(message);
  }

  /** Un canal sortant : appelé au PREMIER abonné, rend sa fonction de nettoyage. */
  @RealtimeChannel("chat:room", { authenticated: true })
  room(_channel: string, _publish: RealtimePublish): () => void {
    return () => {};
  }

  /** Un canal entrant : le client pousse vers le serveur. Rien n'est ouvert par défaut. */
  @RealtimeInbound("chat:send", { authenticated: true })
  onSend(params: unknown, reply: (payload: unknown) => void): void {
    // `params` vient du réseau : le valider avant toute chose.
    reply({ ok: true });
  }
}
```

Les trois décorateurs prennent `(nom, policy?)` — la politique déclare qui a le droit
(`authenticated`, `roles`). Une action sans politique reste fermée par défaut.

Recette complète (salon, présence, historique, upload) : [`docs/cookbook-chat.md`](./docs/cookbook-chat.md).

### Typer les deux bouts — un contrat

Un **contrat** déclare UNE fois ce qui circule, dans un fichier de types seuls partagé par le
navigateur et le serveur ; le compilateur vérifie alors les deux bouts — une action oubliée, une
charge de forme fausse ou un nom de politique mal orthographié ne compilent plus.

```typescript
// shared/chat.ts
import type { IRealtimeContract } from "nodefony/client";
export interface ChatContract extends IRealtimeContract {
  serverToClient: { "chat:room": { from: string; text: string } };
  serverMethods: { "chat:send": { in: { text: string }; out: { id: string } } };
}

// navigateur
const socket = NodefonySocket.fromContract<ChatContract>({
  url: "/chat/realtime",
});

// serveur
@RealtimePolicy({ "chat:send": { roles: ["ROLE_USER"] } })
class ChatRt extends ContractRealtimeController<ChatContract> {
  protected realtimeActions() {
    return {
      "chat:send": (p: { text: string }) => ({ id: String(p.text.length) }),
    };
  }
}
```

Ce que chaque bout reçoit (`Jsonify`), ce que le compilateur refuse, et le flux SSE typé par la
même carte : [`docs/actions.md`](./docs/actions.md#-un-contrat-pour-les-deux-bouts).

## Backplane

Le backplane est le fond de panier qui relie les pods entre eux. Trois drivers sont livrés avec le
module, et le registre est ouvert : une application peut brancher le sien.

| Driver              | Usage                                                            |
| ------------------- | ---------------------------------------------------------------- |
| `loopback` (défaut) | mono-process — aucun transport, fan-out local                    |
| `cluster`           | multi-worker sur une machine (IPC Node, `nodefony cluster -w N`) |
| `redis`             | multi-hôte (pub/sub cross-pod, enveloppe scellée HMAC)           |

```typescript
import { registerBackplaneDriver } from "@nodefony/realtime";

registerBackplaneDriver("nats", (config) => new MyNatsBackplane(config));
```

Un bus fourni par l'application (service `realtimeBackplane`) s'arrête à la charge de
l'application : `await shutdownRealtime(getRealtimeHub(), bus)` dans son `onTerminate`, pour que
la fin de la présence parte avant la sortie du processus.

Détail des réglages : [`docs/configuration.md`](./docs/configuration.md).

## API

<!-- prettier-ignore -->
| Symbole | Type | Rôle |
| --- | --- | --- |
| `RealtimeController` | class | Base abstraite des controllers WebSocket |
| `RealtimeHub` / `getRealtimeHub` | class / fn | Broker fan-out serveur |
| `RealtimeService` | class | Service injectable (authenticators, cycle de vie) |
| `ServerRealtimeSocket` / `serverSocket` | class / fn | Façade « la socket » côté serveur |
| `@RealtimeChannel` / `@RealtimeInbound` / `@RealtimeAction` | decorators | Canal sortant · canal entrant · action RPC |
| `@RealtimeBroadcast` | decorator | Déclare les préfixes propagés au cluster |
| `@RealtimeSubscribed` | decorator | Appelée à chaque client admis sur un canal (« page montée », « joueur arrivé ») |
| `defineRealtimeConfig` / `realtimeConfigJsonSchema` | functions | Builder de config + JSON Schema (Studio) |
| `LoopbackBackplane` / `ClusterBackplane` / `RedisBackplane` | classes | Les 3 drivers natifs |
| `registerBackplaneDriver` / `getBackplaneDriver` / `listBackplaneDrivers` | functions | Registre ouvert de drivers |
| `IBackplane` | interface | Contrat d'un fond de panier |
| `shutdownRealtime` / `BACKPLANE_STOP_TIMEOUT_MS` | fn / const | Arrêt propre : fin de la présence annoncée aux pairs, puis arrêt du bus en laissant partir ce qui est émis (borné). Appelé par le module pour le bus qu'il crée ; à appeler soi-même pour un bus fourni (`realtimeBackplane`) |
| `ContractRealtimeController<C>` | classe | Base d'un contrôleur qui implémente un contrat (`realtimeActions()` complète si le contrat déclare des `serverMethods`, rien sinon) |
| `getRealtimeHub<C>()` | fonction | Le hub lu par le contrat (`IContractRealtimeHub<C>`) : `publish` d'un service vérifié ; sans paramètre, le hub libre |
| `ContractRealtimePublish<C>` | type | Le `publish` d'une fabrique de canal, typé par le contrat |
| `RealtimePolicy` | décorateur | Politiques d'accès par nom, posées sur la classe ; noms vérifiés contre le contrat |
| `IRealtimeAuthenticator` / `IRealtimeToken` / `IRealtimeHandshake` | interfaces | Seams sécurité du handshake |
| `ANONYMOUS_REALTIME_TOKEN` | const | Jeton anonyme gelé — fallback Zero Trust |

## Tester un controller — `@nodefony/realtime/testing`

Un controller temps réel s'éprouve **sans serveur ni navigateur**. Le harnais le monte sur
une fausse connexion et parle son protocole : il envoie les frames JSON-RPC qu'un client
enverrait, et rend celles qui sortent.

```ts
import { describe, it, expect, afterEach } from "vitest";
import { getRealtimeHub } from "@nodefony/realtime";
import { createRealtimeHarness } from "@nodefony/realtime/testing";
import ChatController from "../nodefony/controllers/ChatController";

describe("ChatController — socket", () => {
  afterEach(() => getRealtimeHub().clear());

  it("pousse sur son canal, et répond à son action", async () => {
    const h = createRealtimeHarness((ctx) => new ChatController(ctx));
    await h.connect(); // handshake → realtime:welcome
    await h.subscribe("chat:ticker");
    expect(h.messages("chat:ticker")).not.toHaveLength(0);
    expect(await h.call("chat:ping")).toEqual({ pong: true });
    h.dispose(); // dispose les providers + vide le hub
  });
});
```

Pour éprouver un canal ou une action **protégés**, il faut les deux : l'identité qu'un
authenticator aurait résolue, et le verrou de frame que `@nodefony/security` pose au boot.
Sans verrou, une `policy` déclarée n'est appliquée par personne — c'est vrai en test comme
en production, `@nodefony/realtime` ne connaissant pas `@nodefony/security`.

Les deux sont fournis par `@nodefony/security/testing` — le verrou est celui du pare-feu, pas
une copie :

```ts
import {
  createTestFrameAuthorizer,
  createTestIdentity,
} from "@nodefony/security/testing";

// `chat:room` exige une connexion authentifiée. Sans `identity`, le harnais
// pose le jeton anonyme, comme le repli du runtime : le canal est refusé.
const anonyme = createRealtimeHarness((ctx) => new ChatController(ctx), {
  frameAuthorizer: createTestFrameAuthorizer(getRealtimeHub()),
});
await anonyme.connect();
await anonyme.subscribe("chat:room");
expect(anonyme.denials().map((d) => d.channel)).toEqual(["chat:room"]);
anonyme.dispose();

// Avec une identité, le même canal est accordé.
const alice = createRealtimeHarness((ctx) => new ChatController(ctx), {
  identity: createTestIdentity({ identifier: "alice", roles: ["ROLE_USER"] }),
  frameAuthorizer: createTestFrameAuthorizer(getRealtimeHub()),
});
await alice.connect();
await alice.subscribe("chat:room");
expect(alice.denials()).toHaveLength(0);
alice.dispose();
```

Les deux cas vont ensemble : le refus seul passerait aussi avec un canal fermé à tous, l'accord
seul avec un canal ouvert à tous.

| Membre                                      | Rôle                                                            |
| ------------------------------------------- | --------------------------------------------------------------- |
| `connect()`                                 | Handshake ; rend le `realtime:welcome`, jette s'il n'arrive pas |
| `subscribe(c)` / `unsubscribe(c)`           | Demande / rend un canal                                         |
| `call(m, p?)` / `notify(m, p?)` / `send(f)` | Action RPC · notification entrante · frame brute                |
| `messages(c)` / `denials()` / `received`    | Ce qui est sorti : par canal · refus · toutes les frames        |
| `closes` / `notices`                        | Fermetures serveur (4003…) · avertissements de plateforme       |
| `close()` / `dispose()`                     | Ferme la socket · ferme puis remet le hub à zéro                |

Un canal gardé par une **classe d'admission** (`@RealtimeChannel("room:*", { allow: RoomAdmission })`)
se résout au démarrage, dans le conteneur du noyau — que le harnais n'a pas. Le test la construit
avec le MÊME service que le controller, et la passe par `admissions` ; sans elle, `connect()` jette
(code 1011), comme un démarrage qui ne la trouverait pas :

```ts
const members = new RoomService(createTestModule());
const alice = createRealtimeHarness((ctx) => new RoomRealtime(ctx, members), {
  identity: createTestIdentity({ identifier: "alice" }),
  admissions: [new RoomAdmission(members)],
});
```

`nodefony create controller --kind realtime` pose ce test à côté du controller qu'il génère.

## Doc complète

| Page                                               | Description                                   |
| -------------------------------------------------- | --------------------------------------------- |
| [`docs/index.md`](./docs/index.md)                 | Vue d'ensemble + promesse DX                  |
| [`docs/vocabulaire.md`](./docs/vocabulaire.md)     | 12 mots avec analogies physiques              |
| [`docs/architecture.md`](./docs/architecture.md)   | Pile 5 étages + trajet d'une frame en cluster |
| [`docs/protocole.md`](./docs/protocole.md)         | Grammaire des frames, codes d'erreur réels    |
| [`docs/actions.md`](./docs/actions.md)             | RPC : appeler et savoir si ça a marché        |
| [`docs/configuration.md`](./docs/configuration.md) | Les 3 backplanes + driver custom              |
| [`docs/securite.md`](./docs/securite.md)           | Autorisation des canaux, zones, plafonds      |
| [`docs/observabilite.md`](./docs/observabilite.md) | Sonde, canaux de santé, écrans                |
| [`docs/cookbook-chat.md`](./docs/cookbook-chat.md) | Exemple de chat de bout en bout               |

## Licence

Apache 2.0 — Christophe CAMENSULI.
