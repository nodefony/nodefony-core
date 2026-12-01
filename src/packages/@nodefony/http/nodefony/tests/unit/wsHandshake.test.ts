/// <reference types="node" />
/**
 * L'aide `handshake` (tests/helpers/wsHandshake) ne perd pas une trame envoyée
 * DÈS l'ouverture.
 *
 * `ws` remet en tête du flux les octets arrivés avec la réponse 101
 * (`WebSocket.setSocket` → `socket.unshift(head)`), puis émet `open` : une trame
 * du même paquet est délivrée au tick suivant, AVANT que l'`await handshake()`
 * de l'appelant reprenne la main et pose son écouteur. Le welcome du temps réel
 * se perdait ainsi au hasard (`ws-handshake-refusal`, « pas de welcome »).
 */
import { WebSocketServer } from "ws";
import { handshake } from "../helpers/wsHandshake";

describe("handshake — une trame envoyée dès l'ouverture n'est pas perdue", () => {
  it("le premier message atteint un écouteur posé APRÈS l'await", async () => {
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((resolve) => wss.once("listening", resolve));
    wss.on("connection", (socket) => socket.send("welcome"));
    const address = wss.address();
    if (address === null || typeof address === "string") {
      throw new Error("serveur sans port");
    }
    try {
      // Plusieurs essais : la trame ne voyage pas TOUJOURS dans le paquet du 101.
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const outcome = await handshake(`ws://127.0.0.1:${address.port}/`);
        if (outcome.kind !== "open") throw new Error("handshake refusé");
        const first = await new Promise<string>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error(`trame perdue (essai ${attempt})`)),
            2000,
          );
          outcome.ws.once("message", (raw: Buffer) => {
            clearTimeout(timer);
            resolve(String(raw));
          });
        });
        expect(first).toBe("welcome");
        outcome.ws.close();
      }
    } finally {
      // Une connexion restée ouverte bloquerait la fermeture, et masquerait l’erreur.
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  }, 60_000);
});
