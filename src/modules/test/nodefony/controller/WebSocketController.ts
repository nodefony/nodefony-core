import { resolve } from "node:path";
import { Controller, route, controller, UseSession } from "@nodefony/framework";
import { Context } from "@nodefony/http";
import type { WebsocketContext } from "@nodefony/http";
//import { Inject, Fetch, Error } from "nodefony";

@controller("/nodefony/test/ws")
class WebsocketController extends Controller {
  constructor(context: Context) {
    super("WebsocketController", context);
  }

  /** Contexte courant typé WebSocket — toutes les routes ici sont `methods: ["WEBSOCKET"]`. */
  private get ws(): WebsocketContext | undefined {
    return this.context as WebsocketContext | undefined;
  }

  // Aucun `initialize()` : un cookie posé ici n'atteindrait jamais le client
  // (`WebsocketResponse.setCookie` est vide), et la session n'est ouverte que
  // par la route qui l'exerce (`/cookie`).

  @route("route-websocket-index", {
    path: "",
    requirements: { methods: ["WEBSOCKET"], protocol: "" },
  })
  async index(message: string | Buffer | null) {
    if (message) {
      return this.render(message.toString());
    }

    const view = resolve(
      this.module?.path as string,
      "nodefony",
      "views",
      "websocket.json.eta",
    );
    return this.renderView(view, {
      name: this.kernel?.name,
      query: this.query,
      ...this.context?.metaData,
    }).catch((e: unknown) => {
      return this.renderJson({
        error: e,
        ...this.context?.metaData,
      });
    });
  }

  @route("route-websocket-echo", {
    path: "/echo",
    requirements: { methods: ["WEBSOCKET"] },
  })
  async echo(message: string | Buffer | null) {
    if (!message) {
      return this.renderJson({ handshake: true });
    }
    try {
      return await this.renderJson(JSON.parse(message.toString()));
    } catch {
      return this.render(message.toString());
    }
  }

  /**
   * Action WS qui ÉCHOUE sur commande (#1153) : `sync` lève, `async` rejette,
   * `ping` répond `pong`. Décor du gate mémoire : l'erreur d'une action ne
   * ferme pas la socket, et ne doit rien retenir côté serveur.
   *
   * @param message - la trame reçue, `null` au handshake.
   * @returns l'accueil au handshake, `pong` sur `ping`.
   */
  @route("route-websocket-action-error", {
    path: "/action-error",
    requirements: { methods: ["WEBSOCKET"] },
  })
  actionError(message: string | Buffer | null) {
    if (!message) return this.renderJson({ handshake: true });
    const text = message.toString();
    if (text === "ping") return this.render("pong");
    if (text === "async") {
      return Promise.reject(new Error("action WS rompue (async)"));
    }
    throw new Error("action WS rompue (sync)");
  }

  @route("route-websocket-echo-proto", {
    path: "/echo/proto",
    requirements: { methods: ["WEBSOCKET"], protocol: "echo-protocol" },
  })
  async proto(message: string | Buffer | null) {
    if (message) {
      try {
        return await this.renderJson(JSON.parse(message.toString()));
      } catch {
        return this.render(message.toString());
      }
    } else {
      return this.renderJson({ handshake: true, ...this.context?.metaData });
    }
  }

  @route("route-websocket-route-var", {
    path: "/routes/{ele}",
    requirements: { methods: ["WEBSOCKET"] },
  })
  async routage(ele: string, message: string | Buffer | null) {
    if (message) {
      try {
        return await this.renderJson(JSON.parse(message.toString()));
      } catch {
        return this.render(message.toString());
      }
    } else {
      return this.renderJson({ variables: ele, ...this.context?.metaData });
    }
  }

  @route("route-websocket-route-var2", {
    path: "/routes/{var1}/route2/{var2}",
    requirements: { methods: ["WEBSOCKET"] },
  })
  async routage2(var1: string, var2: string, message: string | Buffer | null) {
    if (message) {
      return this.renderJson({
        ...this.context?.metaData,
        result: message.toString(),
      });
    } else {
      return this.renderJson({
        ...this.context?.metaData,
        variables: { var1, var2 },
      });
    }
  }

  @route("route-websocket-proto-reflect", {
    path: "/proto/reflect",
    requirements: { methods: ["WEBSOCKET"], protocol: "" },
  })
  async protoReflect(message: string | Buffer | null) {
    const protocol = this.ws?.acceptedProtocol ?? null;
    if (!message) {
      return this.renderJson({ handshake: true, acceptedProtocol: protocol });
    }
    return this.renderJson({
      echo: message.toString(),
      acceptedProtocol: protocol,
    });
  }

  @route("route-websocket-proto-json", {
    path: "/proto/json",
    requirements: { methods: ["WEBSOCKET"], protocol: "json-protocol" },
  })
  async protoJson(message: string | Buffer | null) {
    if (!message) {
      return this.renderJson({ handshake: true, protocol: "json-protocol" });
    }
    try {
      return await this.renderJson(JSON.parse(message.toString()));
    } catch {
      return this.renderJson({
        error: "invalid json",
        raw: message.toString(),
      });
    }
  }

  @route("route-websocket-binary", {
    path: "/binary",
    requirements: { methods: ["WEBSOCKET"] },
  })
  async binary(message: string | Buffer | null) {
    if (!message) {
      return this.renderJson({ handshake: true, binary: true });
    }
    const buf = Buffer.isBuffer(message) ? message : Buffer.from(message);
    return this.ws?.send(buf, "binary");
  }

  @route("route-websocket-broadcast", {
    path: "/broadcast",
    requirements: { methods: ["WEBSOCKET"] },
  })
  async broadcastMsg(message: string | Buffer | null) {
    if (!message) {
      return this.renderJson({ handshake: true });
    }
    this.ws?.broadcast(message.toString());
    return undefined;
  }

  // R4 — broadcast BINAIRE : le Buffer doit repartir en frame binary (opcode
  // 0x2) chez TOUS les clients, octets intacts (pas de toString forcé).
  @route("route-websocket-broadcast-binary", {
    path: "/broadcast-binary",
    requirements: { methods: ["WEBSOCKET"] },
  })
  async broadcastBinary(message: string | Buffer | null) {
    if (!message) {
      return this.renderJson({ handshake: true, binary: true });
    }
    const buf = Buffer.isBuffer(message) ? message : Buffer.from(message);
    this.ws?.broadcast(buf, "binary");
    return undefined;
  }

  @route("route-websocket-cookie", {
    path: "/cookie",
    requirements: { methods: ["WEBSOCKET"] },
  })
  @UseSession() // seule route WS qui exerce la session
  async cookie(message: string | Buffer | null) {
    switch (this.ws?.webSocketState) {
      case "connected":
        return this.renderJson({
          ...this.context?.metaData,
        });
      // Tous les autres états (dont l'absence de socket) rendent la même
      // réponse : les énumérer ne fait que prouver qu'aucun n'est oublié.
      case "handshake":
      case "message":
      case "closed":
      case "error":
      case null:
      case undefined:
      default:
        return this.renderJson({
          ...this.context?.metaData,
          result: message?.toString(),
        });
    }
  }
}

export default WebsocketController;
