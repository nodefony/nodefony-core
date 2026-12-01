/// <reference types="node" />
import { expect } from "vitest";
import WebSocket from "ws";

/**
 * #1041 — une trame envoyée par le client DÈS l'ouverture est servie, même
 * quand un écouteur `onConnect` du contexte attend (route du module test dont
 * l'écouteur dort 150 ms). `ws` lit le flux dès l'acceptation : sans pause
 * jusqu'à la pose de l'écouteur `message`, la trame partait vers personne.
 */
const WSS = "wss://localhost:5152";
const ROUTE = "/nodefony/test/ws-early-frame";

describe("WEBSOCKET — trame envoyée dès l'ouverture (#1041, requires server)", () => {
  it("la première trame du client reçoit sa réponse malgré un onConnect qui attend", async () => {
    const ws = new WebSocket(`${WSS}${ROUTE}`, { rejectUnauthorized: false });
    try {
      const echoed = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("trame du client perdue : aucun écho")),
          3000,
        );
        ws.on("error", reject);
        // Envoyée dans le gestionnaire d'ouverture : la trame part au plus tôt.
        ws.once("open", () => ws.send("ping-precoce"));
        // `render` encode la réponse en JSON : l'écho arrive « "ping-precoce" ».
        ws.on("message", (raw: Buffer) => {
          const reply: unknown = JSON.parse(String(raw));
          if (reply === "ping-precoce") {
            clearTimeout(timer);
            resolve(reply);
          }
        });
      });
      expect(echoed).toBe("ping-precoce");
    } finally {
      ws.terminate();
    }
  });
});
