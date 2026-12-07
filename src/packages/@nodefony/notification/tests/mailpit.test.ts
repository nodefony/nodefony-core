import { randomBytes, randomUUID } from "node:crypto";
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
import { TemplateComposer } from "../nodefony/src/templates/TemplateComposer";
import {
  INVOICE,
  INVOICE_BRAND_CID,
  INVOICE_LOGO_CID,
  invoiceAttachments,
  invoiceFilename,
  invoicePdf,
  invoiceTemplateData,
  readLogo,
} from "./fixtures/invoice";
import { FIXTURE_NOTIFICATIONS } from "./fixtures/showcase";
import {
  checkEmail,
  EMAIL_DEGRADATIONS,
} from "../nodefony/src/templates/checkEmail";
import type { IComposedMessage } from "../nodefony/interfaces/IComposedMessage";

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

/** Titres des propriétés que le contrôle HTML de Mailpit dit ignorées quelque part. */
function unsupportedFeatures(check: unknown): string[] {
  if (typeof check !== "object" || check === null || !("Warnings" in check)) {
    return [];
  }
  const warnings: unknown = Reflect.get(check, "Warnings");
  return Array.isArray(warnings)
    ? warnings.flatMap((w: unknown) => {
        if (typeof w !== "object" || w === null || !("Title" in w)) return [];
        const score: unknown = "Score" in w ? w.Score : null;
        const unsupported: unknown =
          typeof score === "object" && score !== null && "Unsupported" in score
            ? score.Unsupported
            : 0;
        return typeof unsupported === "number" && unsupported > 0
          ? [String(w.Title)]
          : [];
      })
    : [];
}

/**
 * Le contrôle HTML de Mailpit et le contrôle hors ligne jugent pareil : rien
 * d'ignoré sans dégradation déclarée (table commune), et chaque fonction que
 * Mailpit dit ignorée, le contrôle hors ligne l'a vue aussi — sinon il serait
 * plus permissif que lui, et un vert hors Docker ne dirait rien.
 */
function expectSameJudgement(check: unknown, message: IComposedMessage): void {
  const mailpit = unsupportedFeatures(check);
  expect(
    mailpit.filter((title) => !Object.hasOwn(EMAIL_DEGRADATIONS, title)),
  ).toEqual([]);
  const offline = new Set(
    checkEmail(message, { degradations: {} }).map((verdict) => verdict.feature),
  );
  expect(mailpit.filter((title) => !offline.has(title))).toEqual([]);
}

/** Pièces d'un message Mailpit, sous la clé `Inline` ou `Attachments`. */
function mailpitParts(
  detail: unknown,
  key: "Inline" | "Attachments",
): { part: string; name: string; cid: string }[] {
  if (typeof detail !== "object" || detail === null || !(key in detail)) {
    return [];
  }
  const list: unknown = Reflect.get(detail, key);
  return Array.isArray(list)
    ? list.flatMap((a: unknown) =>
        typeof a === "object" && a !== null && "PartID" in a && "FileName" in a
          ? [
              {
                part: String(a.PartID),
                name: String(a.FileName),
                cid: "ContentID" in a ? String(a.ContentID) : "",
              },
            ]
          : [],
      )
    : [];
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

    it("une facture PDF au nom accentué et une invitation de calendrier arrivent intactes (N13)", async () => {
      const connection = readMailConnection(SMTP ?? "");
      const mail = new MailChannel({
        from: "Nodefony <noreply@example.org>",
        transport: nodemailerTransport(connection.href),
        log: () => {},
      });
      const id = randomUUID();
      const pdf = new Uint8Array(randomBytes(3000));
      pdf.set([37, 80, 68, 70, 45, 49, 46, 55, 0, 255]); // « %PDF-1.7 », un octet nul, un octet haut
      const ics = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//nodefony//test//FR",
        "METHOD:REQUEST",
        "BEGIN:VEVENT",
        `UID:${id}@example.org`,
        "DTSTAMP:20261205T090000Z",
        "DTSTART:20261210T090000Z",
        "SUMMARY:Rendez-vous facture",
        "END:VEVENT",
        "END:VCALENDAR",
        "",
      ].join("\r\n");
      const filename = "Facture été n°1042 — Société Générale.pdf";
      try {
        // Le chemin réel : forme rangée par `prepare`, comme la file et la base.
        const stored = mail.prepare({
          to: "ada@example.org",
          subject: `Facture ${id}`,
          text: "Vous trouverez votre facture en pièce jointe.",
          attachments: [
            { filename, content: pdf, contentType: "application/pdf" },
            {
              filename: "invitation.ics",
              content: ics,
              contentType: "text/calendar; method=REQUEST",
            },
          ],
        });
        const outcome = await mail.deliver(stored, {
          messageId: id,
          attempt: 0,
          lastAttempt: false,
        });
        expect(outcome).toBe("sent");
        const summary = await waitForMessage(API ?? "", id);
        const detail: unknown = await (
          await fetch(`${API ?? ""}/api/v1/message/${summary.ID}`)
        ).json();
        const parts =
          typeof detail === "object" &&
          detail !== null &&
          "Attachments" in detail &&
          Array.isArray(detail.Attachments)
            ? detail.Attachments.flatMap((a: unknown) =>
                typeof a === "object" &&
                a !== null &&
                "PartID" in a &&
                "FileName" in a &&
                "ContentType" in a
                  ? [
                      {
                        part: String(a.PartID),
                        name: String(a.FileName),
                        type: String(a.ContentType),
                      },
                    ]
                  : [],
              )
            : [];
        expect(parts.map((p) => p.name)).toEqual([filename, "invitation.ics"]);
        const body = async (part: string): Promise<Buffer> =>
          Buffer.from(
            await (
              await fetch(
                `${API ?? ""}/api/v1/message/${summary.ID}/part/${part}`,
              )
            ).arrayBuffer(),
          );
        expect(
          (await body(parts[0]?.part ?? "")).equals(Buffer.from(pdf)),
        ).toBe(true);
        expect((await body(parts[1]?.part ?? "")).toString("utf8")).toBe(ics);
        expect(parts[1]?.type).toMatch(/^text\/calendar/);
        const raw = await (
          await fetch(`${API ?? ""}/api/v1/message/${summary.ID}/raw`)
        ).text();
        expect(raw).toMatch(/Content-Type: text\/calendar; ?method=REQUEST/i);
        await fetch(`${API ?? ""}/api/v1/messages`, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ IDs: [summary.ID] }),
        });
      } finally {
        await mail.close();
      }
    });

    it("cas d'école : la facture au design de l'accueil arrive, logo en ligne sous son cid, PDF intact", async () => {
      const connection = readMailConnection(SMTP ?? "");
      const mail = new MailChannel({
        from: "Nodefony Cloud <factures@example.org>",
        transport: nodemailerTransport(connection.href),
        log: () => {},
      });
      const composer = new TemplateComposer({
        defaultLocale: "fr",
        publicUrl: "https://app.example.org",
        cache: false,
        appDir: FIXTURE_NOTIFICATIONS,
        moduleDir: () => null,
      });
      const logo = readLogo();
      const pdf = invoicePdf(INVOICE, logo);
      const { subject, text, html } = await composer.compose("invoice", {
        locale: "fr",
        data: invoiceTemplateData(INVOICE, pdf.length),
      });
      if (subject === undefined || text === undefined || html === undefined) {
        throw new Error("le gabarit invoice doit rendre sujet, texte ET HTML");
      }
      const id = randomUUID();
      try {
        const outcome = await mail.deliver(
          mail.prepare({
            to: "ada@example.org",
            subject,
            text,
            html,
            attachments: invoiceAttachments(INVOICE, logo, pdf),
          }),
          { messageId: id, attempt: 0, lastAttempt: true },
        );
        expect(outcome).toBe("sent");
        const summary = await waitForMessage(API ?? "", id);
        expect(summary.Subject).toBe(subject);
        const base = `${API ?? ""}/api/v1/message/${summary.ID}`;
        const detail: unknown = await (await fetch(base)).json();
        const inline = mailpitParts(detail, "Inline");
        const joined = mailpitParts(detail, "Attachments");
        // Le logo est une partie LIÉE au HTML (multipart/related), pas une pièce à part.
        expect(inline.map((p) => p.cid).sort()).toEqual(
          [INVOICE_BRAND_CID, INVOICE_LOGO_CID].sort(),
        );
        expect(joined.map((p) => p.name)).toEqual([invoiceFilename(INVOICE)]);
        const bytes = async (part: string): Promise<Buffer> =>
          Buffer.from(
            await (await fetch(`${base}/part/${part}`)).arrayBuffer(),
          );
        for (const part of inline) {
          expect((await bytes(part.part)).equals(Buffer.from(logo))).toBe(true);
        }
        expect(
          (await bytes(joined[0]?.part ?? "")).equals(Buffer.from(pdf)),
        ).toBe(true);
        const check: unknown = await (await fetch(`${base}/html-check`)).json();
        expectSameJudgement(check, { subject, text, html });
        await fetch(`${API ?? ""}/api/v1/messages`, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ IDs: [summary.ID] }),
        });
      } finally {
        await mail.close();
      }
    });

    it("le catalogue des composants nf-* passe le contrôle HTML de Mailpit sans propriété ignorée non déclarée", async () => {
      const connection = readMailConnection(SMTP ?? "");
      const mail = new MailChannel({
        from: "Nodefony Cloud <securite@example.org>",
        transport: nodemailerTransport(connection.href),
        log: () => {},
      });
      const composer = new TemplateComposer({
        defaultLocale: "fr",
        publicUrl: "https://app.example.org",
        cache: false,
        appDir: FIXTURE_NOTIFICATIONS,
        moduleDir: () => null,
      });
      const { subject, text, html } = await composer.compose("catalog", {
        locale: "fr",
        data: {
          name: "Ada Lovelace",
          brandCid: INVOICE_BRAND_CID,
          logoCid: INVOICE_LOGO_CID,
        },
      });
      if (subject === undefined || text === undefined || html === undefined) {
        throw new Error("le gabarit catalog doit rendre sujet, texte ET HTML");
      }
      const id = randomUUID();
      try {
        const outcome = await mail.deliver(
          mail.prepare({ to: "ada@example.org", subject, text, html }),
          { messageId: id, attempt: 0, lastAttempt: true },
        );
        expect(outcome).toBe("sent");
        const summary = await waitForMessage(API ?? "", id);
        const base = `${API ?? ""}/api/v1/message/${summary.ID}`;
        const check: unknown = await (await fetch(`${base}/html-check`)).json();
        expectSameJudgement(check, { subject, text, html });
        await fetch(`${API ?? ""}/api/v1/messages`, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ IDs: [summary.ID] }),
        });
      } finally {
        await mail.close();
      }
    });
  },
);
