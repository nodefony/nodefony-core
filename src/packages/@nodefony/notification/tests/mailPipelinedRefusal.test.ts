import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MailChannel,
  nodemailerTransport,
  readMailConnection,
} from "../nodefony/src/channels/MailChannel";

/**
 * Serveur qui annonce PIPELINING (RFC 2920), refuse le destinataire en 550 puis
 * ferme SANS répondre au DATA déjà reçu dans le même paquet — le comportement
 * de relais réels qui coupent court après un refus.
 */
function refusingServer(): Promise<{
  port: number;
  close: () => Promise<void>;
}> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let buffer = "";
    socket.write("220 banc ESMTP\r\n");
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("latin1");
      for (
        let eol = buffer.indexOf("\r\n");
        eol !== -1;
        eol = buffer.indexOf("\r\n")
      ) {
        const verb = buffer.slice(0, eol).split(" ")[0]?.toUpperCase() ?? "";
        buffer = buffer.slice(eol + 2);
        if (verb === "EHLO") {
          socket.write("250-banc\r\n250-PIPELINING\r\n250 8BITMIME\r\n");
        } else if (verb === "MAIL") {
          socket.write("250 2.1.0 ok\r\n");
        } else if (verb === "RCPT") {
          socket.end("550 5.1.1 destinataire inconnu\r\n");
          return;
        } else {
          socket.write("250 ok\r\n");
        }
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        port: typeof address === "object" && address ? address.port : 0,
        close: () =>
          new Promise<void>((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

let smtp: Awaited<ReturnType<typeof refusingServer>>;
beforeAll(async () => {
  smtp = await refusingServer();
});
afterAll(async () => {
  await smtp.close();
});

/**
 * SENTINELLE d'un défaut AMONT. nodemailer 10.6.4 (#1937) rend le refus d'une
 * enveloppe pipelinée au lieu de `ECONNECTION` — mais seulement par l'API
 * `SMTPConnection`. Par `createTransport().sendMail()`, `SMTPTransport.send`
 * écoute `smtp.once("error", finish)`, et `SMTPConnection._onError` émet
 * `error` (ECONNECTION) AVANT de rappeler l'envoi avec le refus : le premier
 * gagne. Le message est donc classé `retry` et repart vers un destinataire que
 * le serveur a refusé. Signalé en amont :
 * https://github.com/nodemailer/nodemailer/issues/1942 (le pool n'est pas
 * touché). `it.fails` : le jour où l'amont corrige, ce test ROUGIT
 * — retirer alors `.fails`, la garde devient la nôtre.
 */
describe("Refus SMTP sur une connexion pipelinée (défaut amont nodemailer 10.6.4)", () => {
  it.fails(
    "550 au RCPT puis fermeture : échec DÉFINITIF, jamais un réessai pris pour une panne réseau",
    async () => {
      const logs: string[] = [];
      const mail = new MailChannel({
        from: "App <noreply@example.org>",
        unsubscribeMailto: null,
        transport: nodemailerTransport(
          readMailConnection(`smtp://127.0.0.1:${smtp.port}`).href,
        ),
        log: (line) => logs.push(line),
      });
      try {
        const outcome = await mail.deliver(
          {
            to: "inconnu@example.org",
            subject: "Bienvenue",
            text: "Votre compte est ouvert.",
          },
          { messageId: "pipe-1", attempt: 0, lastAttempt: false },
        );
        expect(outcome, logs.join("\n")).toBe("failed");
        expect(logs.join("\n")).toMatch(/550/);
      } finally {
        await mail.close();
      }
    },
  );
});
