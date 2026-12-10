/// <reference types="node" />
import { describe, it, expect, afterAll } from "vitest";
import Ws, { WebSocketServer } from "ws";
import {
  broadcastGroupOf,
  broadcastKeyOf,
  joinBroadcastGroup,
} from "../../src/context/websocket/wsBroadcastGroups.js";

// Serveurs sans port : le registre ne lit que leur identité.
const serveurA = new WebSocketServer({ noServer: true });
const serveurB = new WebSocketServer({ noServer: true });
afterAll(() => {
  serveurA.close();
  serveurB.close();
});

/** Une socket jamais connectée : le registre ne lit que son identité. */
function socket(): Ws {
  return Object.create(Ws.prototype) as Ws;
}

const url = new URL("wss://hote/chat/salon-1");

describe("groupes de diffusion WebSocket (#1199)", () => {
  it("la clé est le nom de la route, sinon le chemin", () => {
    expect(broadcastKeyOf({ name: "chat" }, url)).toBe("chat");
    expect(broadcastKeyOf(null, url)).toBe("/chat/salon-1");
    expect(broadcastKeyOf(undefined, url)).toBe("/chat/salon-1");
  });

  it("deux routes du même serveur ont deux groupes distincts", () => {
    const a = socket();
    const b = socket();
    const chat = joinBroadcastGroup(serveurA, "chat", a);
    const rpc = joinBroadcastGroup(serveurA, "rpc", b);
    expect(chat).not.toBe(rpc);
    expect([...chat.peers]).toEqual([a]);
    expect([...rpc.peers]).toEqual([b]);
    chat.leave(a);
    rpc.leave(b);
  });

  it("deux sockets de la même route partagent LE MÊME groupe", () => {
    const a = socket();
    const b = socket();
    const g1 = joinBroadcastGroup(serveurA, "chat", a);
    const g2 = joinBroadcastGroup(serveurA, "chat", b);
    expect(g1).toBe(g2);
    expect(g1.peers.size).toBe(2);
    g1.leave(a);
    g2.leave(b);
  });

  it("la même route sur deux serveurs reste séparée", () => {
    const a = socket();
    const g = joinBroadcastGroup(serveurA, "chat", a);
    expect(broadcastGroupOf(serveurB, "chat")).toBeUndefined();
    g.leave(a);
  });

  it("un groupe vidé sort de sa table : rien n'est retenu après la dernière fermeture", () => {
    const a = socket();
    const b = socket();
    const g = joinBroadcastGroup(serveurA, "chat", a);
    joinBroadcastGroup(serveurA, "chat", b);
    g.leave(a);
    expect(broadcastGroupOf(serveurA, "chat")?.peers.size).toBe(1);
    g.leave(b);
    expect(broadcastGroupOf(serveurA, "chat")).toBeUndefined();
  });

  it("un groupe vidé puis rouvert est un groupe NEUF ; l'ancien ne retire pas le neuf", () => {
    const a = socket();
    const ancien = joinBroadcastGroup(serveurA, "chat", a);
    ancien.leave(a);
    const b = socket();
    const neuf = joinBroadcastGroup(serveurA, "chat", b);
    expect(neuf).not.toBe(ancien);
    ancien.leave(a);
    expect(broadcastGroupOf(serveurA, "chat")).toBe(neuf);
    neuf.leave(b);
  });
});
