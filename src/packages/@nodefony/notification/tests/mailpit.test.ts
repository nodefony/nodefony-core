import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  gateValue,
  MAILPIT_GATE,
} from "../../../../../scripts/test/vitest/gates.ts";
import { MailChannel } from "../index";
import {
  nodemailerTransport,
  readMailConnection,
} from "../nodefony/src/channels/MailChannel";

const SMTP = gateValue(MAILPIT_GATE, "NF_MAILPIT_SMTP_TEST_URL");
const API = gateValue(MAILPIT_GATE, "NF_MAILPIT_TEST_URL");

/** Résumé d'un message dans la recherche de Mailpit (`/api/v1/search`). */
interface IMailpitSummary {
  ID: string;
  MessageID: string;
  Subject: string;
  To: Array<{ Address: string }>;
}

/**
 * Attend que Mailpit ait rangé le message — un FAIT, pas une durée : la
 * recherche `message-id:` (`internal/storage/search.go`) est relue jusqu'à ce
 * qu'elle le rende, dans une limite large.
 */
async function waitForMessage(
  api: string,
  messageId: string,
): Promise<IMailpitSummary> {
  const url = `${api}/api/v1/search?query=${encodeURIComponent(`message-id:${messageId}`)}`;
  const deadline = Date.now() + 10_000;
  for (;;) {
    const response = await fetch(url);
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    const messages =
      typeof body === "object" && body !== null && "messages" in body
        ? body.messages
        : null;
    if (Array.isArray(messages) && messages.length > 0) {
      const [first]: unknown[] = messages;
      if (typeof first === "object" && first !== null && "MessageID" in first) {
        const summary: IMailpitSummary = {
          ID: "ID" in first && typeof first.ID === "string" ? first.ID : "",
          MessageID: String(first.MessageID),
          Subject:
            "Subject" in first && typeof first.Subject === "string"
              ? first.Subject
              : "",
          To:
            "To" in first && Array.isArray(first.To)
              ? first.To.filter(
                  (a): a is { Address: string } =>
                    typeof a === "object" &&
                    a !== null &&
                    "Address" in a &&
                    typeof a.Address === "string",
                )
              : [],
        };
        return summary;
      }
    }
    if (Date.now() > deadline) {
      throw new Error(`message ${messageId} absent de Mailpit après 10 s`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe.skipIf(SMTP === undefined || API === undefined)(
  "Canal courriel — Mailpit réel",
  () => {
    it("un courriel remis par le canal arrive, sous le Message-ID dérivé de l'identifiant stable", async () => {
      const connection = readMailConnection(SMTP ?? "");
      const mail = new MailChannel({
        from: "Nodefony <noreply@example.org>",
        transport: nodemailerTransport(connection.href),
        log: () => {},
      });
      const id = randomUUID();
      const subject = `Bienvenue ${id}`;
      try {
        const outcome = await mail.deliver(
          { to: "ada@example.org", subject, text: "Votre compte est ouvert." },
          { messageId: id, attempt: 0, lastAttempt: false },
        );
        expect(outcome).toBe("sent");
        // Mailpit range le Message-ID sans ses chevrons (`messages.go`,
        // `strings.Trim(…, "<>")`).
        const stored = await waitForMessage(API ?? "", id);
        expect(stored.MessageID).toBe(`${id}@example.org`);
        expect(stored.Subject).toBe(subject);
        expect(stored.To.map((a) => a.Address)).toEqual(["ada@example.org"]);
        // Le banc range derrière lui : la boîte ne garde pas ses messages.
        const removed = await fetch(`${API ?? ""}/api/v1/messages`, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ IDs: [stored.ID] }),
        });
        expect(removed.status).toBe(200);
      } finally {
        await mail.close();
      }
    });
  },
);
