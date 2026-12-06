import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { LAYOUT_PALETTE, MailChannel } from "../index";
import type {
  IMailEnvelope,
  IMailMessage,
  IMailTransport,
} from "../nodefony/interfaces";
import { TemplateComposer } from "../nodefony/src/templates/TemplateComposer";
import { FIXTURE_NOTIFICATIONS } from "./fixtures/showcase";
import {
  INVOICE,
  INVOICE_BRAND_CID,
  INVOICE_LOGO_CID,
  decodePng,
  formatEuro,
  invoiceAttachments,
  invoiceFilename,
  invoicePdf,
  invoiceTemplateData,
  invoiceView,
  pdfString,
  readLogo,
} from "./fixtures/invoice";

/*
 * Cas d'école : une facture envoyée par courriel. Le gabarit `invoice` reprend
 * le design de la page d'accueil, le logo part EN LIGNE (cid) et le PDF —
 * même palette — en pièce jointe. Le test suit le chemin réel du canal :
 * composition, dépôt (`validate`), forme rangée (`prepare`), remise
 * (`deliver`) — puis regarde ce que le transport a reçu.
 */

const composer = new TemplateComposer({
  defaultLocale: "fr",
  publicUrl: "https://app.example.org",
  cache: false,
  appDir: FIXTURE_NOTIFICATIONS,
  moduleDir: () => null,
});

const logo = readLogo();
const pdf = invoicePdf(INVOICE, logo);
const latin1 = Buffer.from(pdf).toString("latin1");

/** Courriel complet de la facture, tel que l'application le déposerait. */
async function invoiceMessage(): Promise<IMailMessage> {
  const { subject, text, html } = await composer.compose("invoice", {
    locale: "fr",
    data: invoiceTemplateData(INVOICE, pdf.length),
  });
  if (subject === undefined || text === undefined || html === undefined) {
    throw new Error("le gabarit invoice doit rendre sujet, texte ET HTML");
  }
  return {
    to: "ada@example.org",
    subject,
    text,
    html,
    attachments: invoiceAttachments(INVOICE, logo, pdf),
  };
}

/** Octets d'un objet `stream` du PDF, retrouvé par la table xref. */
function streamOf(objectNumber: number): Buffer {
  const xref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(latin1)?.[1]);
  const entry = latin1.slice(xref).split("\n")[2 + objectNumber] ?? "";
  const start = Number(entry.slice(0, 10));
  const head = latin1.slice(start, start + 400);
  const length = Number(/\/Length (\d+)/.exec(head)?.[1]);
  const data = start + head.indexOf("stream\n") + "stream\n".length;
  return Buffer.from(pdf.subarray(data, data + length));
}

/** Transport qui garde chaque enveloppe. */
function recordingTransport() {
  const sent: IMailEnvelope[] = [];
  const transport: IMailTransport = {
    sendMail(envelope) {
      sent.push(envelope);
      return Promise.resolve({});
    },
  };
  return { sent, factory: () => Promise.resolve(transport) };
}

describe("cas d'école — une facture par courriel, logo intégré, PDF joint", () => {
  describe("les montants", () => {
    it("se calculent en centimes, une fois : 49 + 2 × 15 + 19 = 98 € HT, 19,60 € de TVA, 117,60 € TTC", () => {
      const view = invoiceView(INVOICE);
      expect(view.subtotalCents).toBe(9800);
      expect(view.vatCents).toBe(1960);
      expect(view.totalCents).toBe(11760);
      expect(view.total).toBe("117,60 €");
      expect(view.lines.map((l) => l.amount)).toEqual([
        "49,00 €",
        "30,00 €",
        "19,00 €",
      ]);
    });

    it("s'écrivent à la française, espaces insécables — jamais l'espace fine d'Intl, absente du PDF", () => {
      expect(formatEuro(123456789)).toBe("1 234 567,89 €");
      expect(formatEuro(5)).toBe("0,05 €");
      expect(formatEuro(-1250)).toBe("-12,50 €");
      expect(formatEuro(9800)).not.toContain(" ");
    });
  });

  describe("le PDF joint", () => {
    it("est un document valide : en-tête, fin, et chaque entrée xref désigne son objet", () => {
      expect(latin1.startsWith("%PDF-1.4\n")).toBe(true);
      expect(latin1.endsWith("%%EOF\n")).toBe(true);
      const xref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(latin1)?.[1]);
      expect(latin1.slice(xref, xref + 5)).toBe("xref\n");
      const lines = latin1.slice(xref).split("\n");
      const count = Number(lines[1]?.split(" ")[1]);
      expect(count).toBe(10);
      for (let n = 1; n < count; n++) {
        const offset = Number(lines[2 + n]?.slice(0, 10));
        expect(latin1.slice(offset, offset + `${n} 0 obj`.length)).toBe(
          `${n} 0 obj`,
        );
      }
    });

    it("porte le logo en image RVB avec son masque alpha, pixels décodés du PNG", () => {
      const png = decodePng(logo);
      expect([png.width, png.height]).toEqual([161, 256]);
      expect(inflateSync(streamOf(7)).equals(Buffer.from(png.rgb))).toBe(true);
      expect(inflateSync(streamOf(8)).equals(Buffer.from(png.alpha))).toBe(
        true,
      );
      // Témoins indépendants du décodeur : un logo détouré a ses quatre coins
      // transparents, et l'empreinte du fichier compte ses pixels opaques et
      // transparents (à relever si le logo du cœur change).
      const corners = [
        0,
        png.width - 1,
        (png.height - 1) * png.width,
        png.width * png.height - 1,
      ];
      expect(corners.map((i) => png.alpha[i])).toEqual([0, 0, 0, 0]);
      expect(png.alpha.filter((a) => a === 255).length).toBe(13171);
      expect(png.alpha.filter((a) => a === 0).length).toBe(26206);
    });

    it("écrit chaque ligne et le total en WinAnsi : l'euro en \\200, accents en octal", () => {
      const content = inflateSync(streamOf(4)).toString("latin1");
      const view = invoiceView(INVOICE);
      for (const line of view.lines) {
        expect(content).toContain(pdfString(line.label));
        expect(content).toContain(pdfString(line.amount));
      }
      expect(content).toContain(pdfString(view.total));
      expect(pdfString(view.total)).toBe("(117,60\\240\\200)");
      expect(pdfString("Émise")).toBe("(\\311mise)");
    });

    it("refuse un caractère que la table WinAnsi n'a pas, au lieu d'imprimer du charabia", () => {
      expect(() => pdfString("total €")).toThrow(/hors WinAnsi/);
      expect(() => pdfString("🧾")).toThrow(/hors WinAnsi/);
    });

    it("est déterministe — aucune date de génération — donc comparable octet pour octet", () => {
      expect(
        Buffer.from(invoicePdf(INVOICE, logo)).equals(Buffer.from(pdf)),
      ).toBe(true);
    });
  });

  describe("le courriel", () => {
    it("s'écrit avec les seuls composants nf-* du layout, sans feuille propre, en thème clair et sombre", async () => {
      const { html } = await invoiceMessage();
      expect(html).toMatch(/^<!DOCTYPE html>/);
      expect(html).toContain('lang="fr"');
      expect(
        existsSync(join(FIXTURE_NOTIFICATIONS, "invoice", "style.css")),
      ).toBe(false);
      // Palette du layout recopiée en ligne sur les composants.
      const { light } = LAYOUT_PALETTE;
      expect(html).toMatch(
        new RegExp(
          `class="nf-brand"[^>]*style="[^"]*border-bottom: ?1px solid ${light.border}`,
        ),
      );
      expect(html).toMatch(
        new RegExp(
          `class="nf-panel"[^>]*style="[^"]*background-color: ?${light.soft}`,
        ),
      );
      expect(html).toMatch(
        new RegExp(`class="nf-total nf-num"[^>]*style="[^"]*font-weight: ?700`),
      );
      expect(html).not.toMatch(/class="[^"]*\b(?:sc|iv)-/);
      expect(html).toContain("prefers-color-scheme: dark");
      expect(html).not.toMatch(/<script/i);
    });

    it("porte le petit logo de la barre et le grand logo centré par l'attribut align, chacun sous SON cid, taillé en CSS", async () => {
      const { html } = await invoiceMessage();
      const images = [...(html ?? "").matchAll(/<img[^>]*>/g)].map((m) => m[0]);
      // Une partie liée PAR image, aucune image distante : Apple Mail perd les
      // dimensions d'une partie citée deux fois, et affichait deux grands logos.
      expect(images.map((tag) => /\ssrc="([^"]*)"/.exec(tag)?.[1])).toEqual([
        `cid:${INVOICE_BRAND_CID}`,
        `cid:${INVOICE_LOGO_CID}`,
      ]);
      // La taille vit AUSSI en CSS, que Mail lit quand il ignore l'attribut.
      expect(
        images.map((tag) =>
          /\sstyle="[^"]*width: ?(\d+)px[^"]*height: ?(\d+)px/
            .exec(tag)
            ?.slice(1),
        ),
      ).toEqual([
        ["19", "30"],
        ["40", "64"],
      ]);
      expect(html).toMatch(/class="nf-brand"[^>]*>\s*<img[^>]*\salt=""/);
      // Le grand logo est centré par l'attribut HTML d'une cellule, que toutes
      // les messageries lisent : Gmail ne garantit pas `margin: auto`, et il
      // tombait à gauche, sous celui de la barre de marque — vu en double.
      expect(html).toMatch(
        new RegExp(
          `<td[^>]*\\salign="center"[^>]*>\\s*<img[^>]*src="cid:${INVOICE_LOGO_CID}"`,
        ),
      );
      // Chaque image a son texte de remplacement (vide = décorative).
      expect(html).not.toMatch(/<img(?![^>]*\salt=)[^>]*>/);
    });

    it("dit la même chose en texte et en HTML : lignes, total, nom du PDF", async () => {
      const { subject, text, html } = await invoiceMessage();
      const view = invoiceView(INVOICE);
      expect(subject).toBe(`Votre facture n°${INVOICE.number} — ${view.total}`);
      // Le HTML sérialise l'espace insécable en entité.
      const asHtml = (value: string) => value.replaceAll("\u00a0", "&nbsp;");
      for (const [part, form] of [
        [text, (value: string) => value],
        [html, asHtml],
      ] as const) {
        for (const line of view.lines) {
          expect(part).toContain(form(line.amount));
        }
        expect(part).toContain(form(view.total));
        expect(part).toContain(form(view.vat));
      }
      // Le nom de fichier contient « — », que l'échappement HTML garde tel quel.
      expect(text).toContain(invoiceFilename(INVOICE));
      // Une LIGNE par article et par total : le moteur texte les collait.
      const rows = (text ?? "").split("\n");
      for (const line of view.lines) {
        expect(rows).toContain(
          `- ${line.label} — ${line.quantity} × ${line.unit} : ${line.amount}`,
        );
      }
      expect(rows).toContain(`Total TTC : ${view.total}`);
      expect(rows).toContain(`${view.vatLabel} : ${view.vat}`);
      expect(html).toContain(invoiceFilename(INVOICE));
    });
  });

  describe("du dépôt au transport", () => {
    it("les deux logos partent en ligne sous leur cid, le PDF octet pour octet sous son nom accentué", async () => {
      const { sent, factory } = recordingTransport();
      const mail = new MailChannel({
        from: "Nodefony Cloud <factures@example.org>",
        transport: factory,
        log: () => {},
      });
      const message = await invoiceMessage();
      expect(() => mail.validate(message)).not.toThrow();
      const outcome = await mail.deliver(mail.prepare(message), {
        messageId: randomUUID(),
        attempt: 0,
        lastAttempt: true,
      });
      expect(outcome).toBe("sent");
      const attachments = sent[0]?.attachments ?? [];
      expect(attachments).toHaveLength(3);
      const [inline, brand, joined] = attachments;
      expect([inline?.cid, brand?.cid]).toEqual([
        INVOICE_LOGO_CID,
        INVOICE_BRAND_CID,
      ]);
      for (const part of [inline, brand]) {
        expect(part?.contentType).toBe("image/png");
        expect(Buffer.from(part?.content ?? []).equals(Buffer.from(logo))).toBe(
          true,
        );
      }
      expect(joined?.cid).toBeUndefined();
      expect(joined?.filename).toBe(
        "Facture n°2026-1042 — Atelier Lumière SARL.pdf",
      );
      expect(joined?.contentType).toBe("application/pdf");
      expect(Buffer.from(joined?.content ?? []).equals(Buffer.from(pdf))).toBe(
        true,
      );
      expect(sent[0]?.html).toContain(`cid:${INVOICE_LOGO_CID}`);
      expect(sent[0]?.html).toContain(`cid:${INVOICE_BRAND_CID}`);
    });

    it("la facture entière tient dans la borne des octets en ligne (256 Kio)", () => {
      expect(2 * logo.length + pdf.length).toBeLessThan(256 * 1024);
    });
  });
});
