---
title: "Nodefony for real-time and AI-driven applications"
navTitle: Real-time and AI
description: "When to choose Nodefony: one pipeline for HTTP, WebSocket, SSE and gRPC, a built-in MCP server, binary real-time, and a dev supervisor built for coding agents."
lang: en
translationOf: ../temps-reel-et-ia.md
sourceHash: abc627eec65b
module: global
topic: temps-reel-et-ia
section: "Architecture"
audience: [developer, devops]
tags: [real-time, websocket, sse, grpc, cbor, mcp, agents, ai, choosing]
status: stable
tests: none
updated: 2026-11-29
source: "docs/architecture/en/temps-reel-et-ia.md"
---

# Nodefony for real-time and AI-driven applications

> Nodefony is a full-stack Node.js framework in strict TypeScript for applications that talk
> in real time AND that AI agents must be able to use. HTTP, WebSocket, Server-Sent Events and
> gRPC go through **one pipeline**, behind **one firewall**, with **one session**: the same
> controller class answers an HTTP request and a WebSocket frame. It ships a built-in MCP
> server, a binary real-time protocol, and a development supervisor that a coding agent can
> drive. This page says when to choose it, when not to, and shows the minimal code for each
> capability.

📍 [Documentation](../../index.md) › [Architecture](../README.md) › **Real-time and AI**

## Glossary

| Term          | What it means here                                                                                                         |
| ------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **MCP**       | _Model Context Protocol_: the protocol through which an AI agent discovers and calls an application's tools.               |
| **SSE**       | _Server-Sent Events_: a one-way HTTP stream, from the server to the browser.                                               |
| **gRPC**      | A service-call protocol over HTTP/2, described by a `.proto` contract.                                                     |
| **CBOR**      | _Concise Binary Object Representation_ (RFC 8949): the binary counterpart of JSON, which carries bytes without base64.     |
| **channel**   | A named logical stream (`chat:room-42`) carried by the socket; one connection carries several.                             |
| **backplane** | What relays a channel between several server instances: one process, the workers of one machine, or Redis across machines. |
| **MCP gate**  | An MCP entry point declared by the application, served by a controller action, hence behind its firewall.                  |

## The model: one pipeline for every transport

Think of a single front desk rather than four offices. In many stacks, WebSocket lives in a
second server with its own authentication and its own notion of a user; gRPC in a third; SSE
streams in a corner. Each one asks "who are you?" again and applies its own rules, and the gaps
and inconsistencies settle in between those offices.

Nodefony does the opposite: an HTTP request, a WebSocket opening, an SSE stream and a gRPC call
go through the **same pipeline** — same firewall zones, same roles, same session, same
`@IsGranted` decorators, same log. A route simply declares the transport it accepts. The details
of that path are in [the request pipeline](../pipeline-requete.md) (in French).

## When to choose Nodefony

It fits when an application needs several of these at once:

- **Real-time features next to a classic web app**: messaging, presence (who is online),
  dashboards shared by many screens, notifying one person on all their tabs and all servers,
  multiplayer game state, progress of a long task.
- **Industrial or IoT telemetry**: sensors push measurements, supervision screens receive them,
  and payloads stay binary end to end.
- **An application that AI agents must use**: expose business operations as MCP tools, with
  OAuth scopes, served by the application itself, under its firewall.
- **One security model for every transport**: HTTP, WebSocket frames, SSE streams and gRPC
  methods share firewall, roles, `@IsGranted` rules and session.
- **Several ways to deliver the same event**: WebSocket for interactive clients, SSE for a
  one-way stream, signed webhooks for third parties, gRPC for services.
- **Agent-assisted development**: a generated `AGENTS.md`, shipped skills, a development MCP gate
  that answers from the RUNNING application, and a supervisor that reloads the result in seconds.
- **Cloud-native deployment**: one process per container, health probes, two-phase shutdown,
  horizontal scaling with a Redis backplane.

## When not to choose it

The limits are written down, because a technical choice is made on them as much as on the rest:

- The documentation is in French (the code, the API names and this page are in English).
- Voice and video calls (WebRTC) are not available.
- gRPC support is `@experimental` in the 10.x series and may change in a minor version.
- Real-time delivery is "at most once": no durable log, no replay, no Kafka driver. Events that
  must be stored and replayed need a log or a queue next to it.
- Webhooks in 10.0 deliver audit events only; application-emitted webhooks are planned for 10.1.
- MongoDB coverage is adapted to MongoDB, not at parity with SQL.
- No model inference in the process: the chosen design runs a model in an external supervised
  backend (Ollama, vLLM, llama.cpp server, or a remote API), which is not shipped yet.

## 🚀 Quick start

Create the application, then run it in development:

```bash
npm create nodefony my-app
cd my-app
npm run dev
```

A controller that answers over HTTP **and** WebSocket. A route declares its transport with
`requirements.methods`; a WebSocket action is called once at the opening (no message), then once
per received frame, and what it returns goes back as a frame:

```ts
import { Controller, controller, route } from "@nodefony/framework";
import type { ContextType } from "@nodefony/http";

@controller("/chat")
export class ChatController extends Controller {
  constructor(context: ContextType) {
    super("chat", context);
  }

  // Called ONCE at the opening (no message), then for EACH received frame.
  @route("chat-room", {
    path: "/room",
    requirements: { methods: ["WEBSOCKET"] },
  })
  async room(message?: string | Buffer) {
    if (!message) {
      return { type: "welcome" }; // opening: the returned object leaves as a JSON frame
    }
    return { type: "echo", payload: message.toString() };
  }
}
```

The client, browser or Node: one shared socket, a subscription and a round trip:

```ts
import { NodefonySocket } from "nodefony/client";

// `shared` reuses the open connection for the same URL: ten components that
// listen to ten channels open ONE socket.
const socket = NodefonySocket.shared({
  url: "wss://127.0.0.1:5152/chat/realtime",
});

// Subscribing before connecting is safe: subscriptions are replayed on open
// and after every reconnection.
socket.on("chat:room-42", (message: unknown) => {
  console.log("received", message);
});

export async function start(): Promise<void> {
  await socket.connect();
  socket.subscribe("chat:room-42");
  // Round trip on the same connection, no HTTP request.
  const pong = await socket.request("chat:ping", {});
  console.log(pong);
}
```

## Design choices, and why

What sets Nodefony apart is less its list of features than five choices, made for reasons that
can be challenged:

1. **One pipeline rather than one server per protocol.** An application's security is decided in
   ONE place; two places diverge. The price: every transport goes through the same firewall
   stage, and that cost is measured rather than hidden
   ([Where the time goes](https://nodefony.net/performance/analyses/)).
2. **"At most once", repaired by state.** Guaranteeing every frame costs a log,
   acknowledgements and latency. State channels republish the full state: a lost frame is
   replaced by the next one, and presence is repaired at the next heartbeat. What truly must be
   kept belongs to another tool, and this page says so.
3. **Negotiated binary, no base64.** The codec is chosen when the socket opens (`negotiateFrameCodec`,
   `src/nodefony/src/realtime/frameCodecNegotiation.ts#negotiateFrameCodec`): JSON to read frames
   by eye, CBOR (`src/nodefony/src/realtime/codec/index.ts#CBOR_PROTOCOL`) to carry bytes as they
   are. The CBOR codec is the framework's own, with no dependency.
4. **The MCP gate is a route, not a process.** MCP revision `2026-07-28` has no session any more:
   a `POST` is enough. Served by a controller, the gate inherits the firewall, roles and scopes,
   and has nothing to restart when the development server reloads.
5. **The agent queries the running application, not its sources.** An agent that reads code
   guesses; the development tools answer from the started process: mounted routes, effective
   configuration with the origin of each value, the measured profile of a route.

## Real-time

One WebSocket connection carries N logical channels in both directions (`@nodefony/realtime`):

- **JSON-RPC 2.0 envelope**: a notification has no `id`, a request has one, a response carries
  `result` or `error`, never both.
- **Codec negotiated** by subprotocol: `nodefony.jsonrpc.v1` (JSON) or `nodefony.jsonrpc.cbor.v1`
  (CBOR); server side `use("@nodefony/realtime", { codec: "cbor" })`.
- **Channels**: `@RealtimeChannel(name)` declares a producer, started on the first subscriber and
  stopped after the last one; one producer per channel, fanned out by the hub
  (`src/packages/@nodefony/realtime/nodefony/src/server/RealtimeHub.ts#RealtimeHub`).
- **Actions**: `@RealtimeAction(name)`, a dynamic table `realtimeActions()`, or a complete typed
  contract `ContractRealtimeController<C>`. **Inbound pushes**: `@RealtimeInbound`.
- **Across processes**: `@RealtimeBroadcast(...prefixes)` puts channels on the backplane —
  `loopback`, `cluster` or `redis`
  (`src/packages/@nodefony/realtime/nodefony/src/backplane/RedisBackplane.ts#RedisBackplane`); a
  secret seals backplane messages. Redis unreachable at startup: the hub stays local and the
  application starts.
- **Admission per channel** (`allow`), **frame lock** (actions are closed by default; a refused
  request returns error `-32001`), **presence carried by the channel itself**.
- **Back-pressure**: bounded send queue (`websocket.maxBackpressure`, 4 MiB by default); a client
  that stops reading is closed with 1013; the size of an inbound frame is bounded
  (`websocket.maxPayload`, 1 MiB, close 1009).
- **Close codes**: 1013 try again later · 4001 identity revoked · 4003 origin refused · 4005
  rights changed, reconnect · 4006 token expired · 4007 browser-side back-pressure
  (`src/nodefony/src/realtime/closeCodes.ts#BACKPRESSURE_CLOSE_CODE`).
- **Guarantees**: at most once; order held per stream and per emitter, never across emitters or
  instances; a dropped frame leaves a gap, never a reordering.

The server: a controller that owns a socket, one action and one channel.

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

Client side, the bindings of each engine: `nodefony/react` (`useNodefonyChannel`,
`useNodefonyChannelData`, `useNodefonyAdaptiveChannel`, `useNodefonyLogin`…), `nodefony/vue`,
`nodefony/svelte`, `nodefony/angular`.

## Binary: CBOR

The framework's own CBOR encoder and decoder (`nodefony/cbor`), used by the socket and usable
directly — preferred serialization, UTF-8 and duplicate keys refused, bounds against hostile
input:

```ts
import { encodeCbor, decodeCbor, CborError } from "nodefony/cbor";

const bytes = encodeCbor({
  jsonrpc: "2.0",
  method: "sensor:measures",
  params: { seq: 42, at: new Date(0), data: new Uint8Array([1, 2, 255]) },
});

const message = decodeCbor(bytes);
console.log(message);

try {
  decodeCbor(new Uint8Array([0xc1, 0x00])); // a tag: outside the profile
} catch (error) {
  if (error instanceof CborError) console.log(error.message, error.position);
}
```

## Server-Sent Events

An action opens a stream with `this.renderSse()`
(`src/packages/@nodefony/http/nodefony/src/context/http/SseStream.ts#SseStream`); the client class
`NodefonySse` reads like `EventSource`. The same route can answer SSE or JSON depending on
negotiation, and an `event` or `id` field containing CR, LF or NUL is refused:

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
    for (const step of ["read", "compute", "write"]) {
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
sse.addEventListener("error", () => sse.close()); // end of stream: do not reconnect
```

## gRPC

A gRPC service is a controller declared by a module and served by the HTTP pipeline: no second
server, no new port. The same method answers gRPC (HTTP/2, port 5152), gRPC-Web and Connect; the
firewall and `@IsGranted` apply; unary calls, server streaming and bidirectional streaming.
Refusals become 16 UNAUTHENTICATED (no identity) or 7 PERMISSION_DENIED (identified caller).
Contract and code generated by `buf`, then:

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
    return { greeting: `Hello, ${request.name}!` };
  }
}
```

The controller is then declared with the others: `@controllers([HomeController, GreetController])`.

## Signed webhooks

Outgoing webhooks follow Standard Webhooks v1: headers `webhook-id`, `webhook-timestamp`,
`webhook-signature` (`v1,<base64 HMAC-SHA256>`). Subscriptions are created through the
administration API with event patterns (`*`, `login.*`). Retries wait 5 s × 2^attempt (300 s at
most, 5 retries by default); an endpoint is disabled after 20 consecutive failures. SSRF
protection applies at registration AND at each delivery, and the secret is encrypted at rest
(AES-256-GCM, HKDF-SHA256 key). Delivery is neither ordered nor guaranteed: the receiver
deduplicates by `webhook-id`.

## Idempotent writes

`@Idempotent()` makes a mutation safe to retry with an `Idempotency-Key` header (IETF draft): a
replay returns the stored response without executing again, a concurrent duplicate gets 409, a
key reused with a different body gets 422. The key is bound to the caller's identity; it is
stored in memory, in Redis, in SQL or in MongoDB. Over WebSocket, the guard is always strict.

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

## MCP: opening the application to agents

`@nodefony/ai` is a core module that serves the Model Context Protocol: revision `2026-07-28`,
plus 2025-11-25, 2025-06-18, 2025-03-26 and 2024-11-05 (the server answers in the revision the
client asks for). Transports: streamable HTTP and stdio. It mounts no route: the application
declares a gate with `defineMcpGate` and serves it from an action, hence behind its own firewall:

```ts ignore
import { Controller, route, controller, Body } from "@nodefony/framework";
import { defineMcpGate } from "@nodefony/ai";
import { stockTool, orderTool } from "./tools";

// Defined ONCE and validated at load: a misspelled key, an unknown revision or
// a malformed tool stops the startup and names it.
const shopGate = defineMcpGate({
  name: "shop", // the name the agent sees
  instructions: "Shop stock and orders.", // WHEN the agent should use it
  tools: [stockTool, orderTool], // what the agent may call
});

@controller("/api")
export class ShopMcpController extends Controller {
  // POST serves the message; GET and DELETE answer 405 (removed by the spec).
  @route("shop-mcp", {
    path: "/mcp",
    requirements: { methods: ["POST", "GET", "DELETE"] },
  })
  mcp(@Body() body: unknown) {
    return shopGate.serve(this, body);
  }
}
```

Any module can also publish its tools; they are collected on every request:

```ts
import { Module, type IMcpTool } from "nodefony";
import { mcpText } from "@nodefony/ai";

export class Shop extends Module {
  getMcpTools(): IMcpTool[] {
    return [
      {
        name: "shop_stock",
        // The description TRIGGERS the tool: say what it returns AND when to use it.
        description:
          "Real stock of a product reference. Use it before proposing an " +
          "order: the answer comes from the database, not from a cache.",
        inputSchema: {
          type: "object",
          properties: { sku: { type: "string", description: "Reference" } },
          required: ["sku"],
        },
        // It READS and stays inside the application: say so, otherwise the spec
        // treats it as destructive and the agent asks for confirmation every time.
        annotations: { readOnlyHint: true, openWorldHint: false },
        handler: (args) => mcpText(`stock of ${String(args.sku)}: 12`),
      },
    ];
  }
}
```

A tool (`IMcpTool`) carries `name`, `description`, `inputSchema`, `annotations`, `scopes`,
`requiresAuth`, `scopesFor(args)` for per-call scopes, `actsForUser: true` to act on behalf of the
token owner, progress and cancellation through `run.progress()` and `run.signal`. A business
failure returns `mcpText(msg, true)`, never an exception. A tool whose scopes the caller lacks is
absent from `tools/list`, and refused as unknown when named.

Authorization: configured with its `authorizationServers` and its `resource`, a gate becomes an
OAuth 2.1 resource server; token verification is delegated to the application's
`accessTokenVerifier` service. It publishes its RFC 9728 metadata under
`/.well-known/oauth-protected-resource/<gate path>`, answers 401 with a `WWW-Authenticate`
challenge carrying `resource_metadata`, 403 with the missing scopes, and accepts bearer tokens
(RFC 6750) bound to their audience (RFC 8707). Scaffold:
`npx nodefony create controller <name> --kind mcp [--expose local|oauth|mixte]`; desktop agent:
`npx nodefony ai:stdio`.

## Built for coding agents

- **Development MCP gate** (`@nodefony/devkit`, loaded with `policy: "dev"`, absent in production)
  at `/nodefony/mcp`; `npx nodefony ai:mcp` writes the project's `.mcp.json`. Every read command
  is a tool there (`src/packages/@nodefony/ai/nodefony/mcp/commandTools.ts#commandMcpTools`),
  your application's own included: `nodefony_card`, `nodefony_inspect` (routes, modules, services,
  effective configuration and the origin of each value), `nodefony_env`… Built-in tools
  (`src/packages/@nodefony/devkit/nodefony/mcp/tools.ts#BUILTIN_MCP_TOOL_KEYS`) come on top. All
  answer from the RUNNING application: `nodefony_check`, `nodefony_symbols`,
  `nodefony_docs`, `nodefony_admin_list`, `nodefony_admin_call`, `nodefony_observe` (measures the
  traffic you generate) read only, and `nodefony_profile_route`, which fires N requests at a path
  and returns its profile, SQL included.
- **A generated `AGENTS.md`** in every new application, refreshed by `nodefony upgrade`.
- **Fifteen skills** in the Agent Skills format, shipped by `@nodefony/devkit` and linked into
  `.agents/skills/` by `npx nodefony ai:sync` — from CRUD to a gRPC service, from presence to
  bytes on the socket, from a security review to a version upgrade.
- **A CLI an agent can read**: `npx nodefony card` (`-j` for JSON),
  `nodefony inspect routes|modules|services|config --json`, `nodefony doctor`, `nodefony symbols`,
  `nodefony see` (drives a browser and measures a page); every generator is a command
  (`nodefony create app|module|controller|entity|frontend`).
- **The development supervisor**: `npm run dev` watches the server code and restarts the server on
  every change, drives Vite for front-end hot module replacement, and owns the terminal — the log
  scrolls above, a status bar stays at the bottom, and a prompt runs framework commands without
  stopping the server, each in its own tab with its history. Supervisor and server talk over one
  typed IPC channel, designed to host an integrated assistant. With an agent editing the code, the
  result appears on screen within seconds, front end and back end.

## Security, data, operations

- **Firewall by zones**, Zero Trust (401 without a valid identity), the same for HTTP and
  WebSocket. Authenticators `session`, `userpassword`, `jwt`, `external-jwt`, `apikey`,
  `anonymous`, `firewall-realtime`; authorization by role hierarchy, scopes and voters.
- **Identity**: OAuth2/OIDC login (PKCE, RFC 9700 posture, back-channel logout), Keycloak,
  passkeys (WebAuthn level 3), TOTP two-factor with recovery codes, revocable API keys, JWT access
  tokens (Ed25519, JWKS, RFC 9068) with rotating refresh tokens. No token reaches the browser:
  login creates a BFF session (cookie `__Host-`, `HttpOnly`, `Secure`, `SameSite=Lax`).
- **Web hardening**: CSRF (Fetch Metadata + signed double submit), CORS per the Fetch Standard,
  CSP level 3 with a per-request nonce, HSTS, COOP/COEP/CORP, rate limiting with 429 and
  `Retry-After` (WebSocket opening included), append-only audit log.
- **Transport**: HTTP/1.1, HTTP/2 over TLS, optional h2c behind a proxy, permessage-deflate, a
  built-in reverse proxy (HTTP and WebSocket, loop detection), `trustProxy` / `trustedHosts`.
- **Data**: portable repositories (`IRepository`, `@nodefony/orm-core`); Drizzle by default
  (SQLite, PostgreSQL, MySQL/MariaDB); the same business code runs on SQL or MongoDB. Sessions,
  users, tokens, passkeys, two-factor, audit, webhooks and idempotency keys are persisted without
  wiring; `store: "auto"` picks from `NF_DATABASE_URL`.
- **Observability**: one log line per request, `requestId`, W3C Trace Context, OpenTelemetry HTTP
  and RPC conventions, `node:diagnostics_channel` events that cost nothing when nobody listens.
- **Operations**: one foreground process per container, `/livez` and `/readyz` probes, two-phase
  shutdown (`onDrain` then `onTerminate`, one 15 s deadline), `nodefony production --workers N`
  on one machine, pod identity from `NF_POD_NAME` on Kubernetes.

## What the measurements say

A published campaign (Node 26.13.1, 15 November 2026) measured Nodefony against witnesses
equipped to produce the same observable result: throughput stays in the same range, and 90
minutes under load showed no leak (flat heap, stable resources). Each number carries its setup,
its caveats and the command that replays it:
[Can Nodefony go to production?](https://nodefony.net/performance/10.0.0/) and
[the measurement method](https://nodefony.net/performance/protocole/).

## Standards followed

RFC 6455 (WebSocket), JSON-RPC 2.0, RFC 8949 (CBOR), WHATWG Server-Sent Events, gRPC over HTTP/2,
gRPC-Web, Connect, Model Context Protocol 2026-07-28, RFC 9728, RFC 6750, RFC 8707, OAuth 2.1 /
RFC 9700, OpenID Connect, WebAuthn level 3, RFC 6238, Standard Webhooks v1, IETF Idempotency-Key
draft, RFC 9110 / 9112 / 9113, RFC 7692, RFC 7239, CSP level 3, OpenTelemetry semantic
conventions, Agent Skills, AGENTS.md.

## Pitfalls

- **Expecting a delivery guarantee from the socket.** It delivers at most once: a channel where
  every message counts must republish its state, or go through durable storage next to it.
- **Forgetting `@RealtimeBroadcast` on several instances.** A channel stays local by default:
  without the declaration, a subscriber connected to another pod receives nothing.
- **Writing an MCP tool without annotations.** The spec then treats it as destructive, and the
  agent asks for confirmation on every read: state `readOnlyHint` and `openWorldHint`.
- **Mounting the development gate in production.** `@nodefony/devkit` is `policy: "dev"`: a
  production gate is declared with `defineMcpGate` in a controller of the application.
- **Building durable logic on gRPC in 10.x.** The surface is `@experimental`: it may change in a
  minor version, announced in the changelog.

## Further reading

All the pages below are in French.

- ⬆️ **Back**: [architecture](../README.md) · [documentation](../../index.md)
- The socket: [@nodefony/realtime](../../../src/packages/@nodefony/realtime/docs/index.md) ·
  [its protocol](../../../src/packages/@nodefony/realtime/docs/protocole.md) ·
  [its use cases](../../../src/packages/@nodefony/realtime/docs/cas-d-usage.md)
- The client: [`NodefonySocket` and `NodefonySse`](../../../src/nodefony/docs/client.md) ·
  [React hooks](../../../src/nodefony/docs/react-hooks.md) ·
  [the CBOR codec](../../../src/nodefony/docs/cbor.md)
- Streams: [Server-Sent Events](../../../src/packages/@nodefony/http/docs/sse.md) ·
  [gRPC](../../../src/packages/@nodefony/framework/docs/grpc.md) ·
  [webhooks](../../../src/packages/@nodefony/security/docs/webhooks.md) ·
  [idempotency](../../../src/packages/@nodefony/framework/docs/idempotence.md)
- Agents: [MCP gates](../../../src/packages/@nodefony/ai/docs/mcp.md) ·
  [devkit](../../../src/packages/@nodefony/devkit/docs/index.md)
- Operating: [Docker, cloud-native](../../guides/docker-cloud-native.md) ·
  [Kubernetes](../../guides/kubernetes.md)
