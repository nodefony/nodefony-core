import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTransport } from "nodemailer";
import { beforeAll, describe, expect, it } from "vitest";
import { TemplateComposer } from "../nodefony/src/templates/TemplateComposer";
import { FIXTURE_NOTIFICATIONS, SHOWCASE_DATA } from "./fixtures/showcase";

/**
 * Un gabarit du volume d'une vraie lettre d'information — la page d'accueil de
 * l'application de dev, en publicité : bandeau, boîtes, icônes, logo — tient-il
 * les mêmes normes que le petit gabarit d'exemple ? La taille change ce qui
 * casse : Gmail tronque un message au-delà de 102 Ko, une image mal déclarée
 * disparaît ou déforme la page, et une couleur écrite en ligne sans sa classe
 * reste claire sur le fond sombre.
 */
const PUBLIC_URL = "https://mail.example.org";
let subject = "";
let text = "";
let html = "";
let raw = "";

beforeAll(async () => {
  const composer = new TemplateComposer({
    defaultLocale: "fr",
    publicUrl: PUBLIC_URL,
    cache: false,
    appDir: FIXTURE_NOTIFICATIONS,
    moduleDir: () => null,
  });
  const composed = await composer.compose("showcase", {
    locale: "fr",
    data: SHOWCASE_DATA,
  });
  subject = composed.subject ?? "";
  text = composed.text ?? "";
  html = composed.html ?? "";
  const info = await createTransport({
    streamTransport: true,
    buffer: true,
    newline: "windows",
  }).sendMail({
    from: "Nodefony <no-reply@example.org>",
    to: "ada@example.org",
    subject,
    text,
    html,
  });
  raw = Buffer.isBuffer(info.message) ? info.message.toString("utf8") : "";
  expect(raw).not.toBe("");
});

describe("Gabarit publicitaire de grande taille (showcase)", () => {
  it("rend sujet, texte et HTML, et toutes les sections de la page", () => {
    expect(subject).toContain(SHOWCASE_DATA.version);
    for (const block of [...SHOWCASE_DATA.features, ...SHOWCASE_DATA.agentic]) {
      expect(html).toContain(block.title);
      expect(text).toContain(block.title);
    }
    for (const demo of SHOWCASE_DATA.demos) expect(html).toContain(demo.name);
  });

  it("reste sous le seuil où Gmail tronque le message (102 Ko)", () => {
    expect(Buffer.byteLength(raw)).toBeLessThan(102 * 1024);
  });

  it("n'a ni lien, ni script, et son <title> est le sujet", () => {
    expect(html).not.toMatch(/<a\s|<script|<iframe/i);
    const escaped = subject
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    expect(html).toContain(`<title>${escaped}</title>`);
  });

  it("déclare chaque image : hébergée sous /mail/, versionnée, PNG, alt, largeur et hauteur", () => {
    const images = [...html.matchAll(/<img\s[^>]*>/gi)].map((m) => m[0]);
    expect(images.length).toBeGreaterThan(10);
    for (const img of images) {
      // Hébergée : Gmail refuse `data:`, et le SVG ne s'affiche ni dans Gmail
      // ni dans Outlook.
      // Sous `/mail/` : le seul préfixe que le CORP de l'application ouvre à
      // un webmail (`security.headers.corpByPath`) — ailleurs, l'image est
      // bloquée. Versionnée : le navigateur du destinataire garde une copie
      // 30 jours, et ne verrait sinon ni une image changée ni un en-tête neuf.
      expect(img).toMatch(
        new RegExp(`src="${PUBLIC_URL}/mail/[^"?]+\\.png\\?v=[^"&]+"`),
      );
      // `alt` toujours présent (vide = décorative, WCAG 2.2 §1.1.1) ; taille
      // déclarée, sinon la page saute quand l'image arrive — ou ne s'affiche
      // pas, quand le lecteur bloque les images distantes.
      expect(img).toMatch(/\salt="[^"]*"/);
      expect(img).toMatch(/\swidth="\d+"/);
      expect(img).toMatch(/\sheight="\d+"/);
    }
  });

  it("ne porte aucun style en ligne dans sa source : tout vient de style.css", () => {
    // Une couleur écrite en ligne ne change pas en thème sombre, et ne se
    // surcharge pas : le gabarit s'écrit en classes, le composeur recopie.
    const source = readFileSync(
      join(FIXTURE_NOTIFICATIONS, "showcase", "fr.html.eta"),
      "utf8",
    );
    const outsideOutlook = source.replaceAll(
      /<!--\[if mso\][\s\S]*?<!\[endif\]-->/g,
      "",
    );
    expect(outsideOutlook).not.toMatch(/\sstyle=/i);
  });

  it("part avec ses styles EN LIGNE ; le <style> ne garde que le thème sombre et l'écran étroit", () => {
    const sheets = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(
      (m) => m[1] ?? "",
    );
    // Un seul <style>, dans <head> (Gmail le refuse dans <body>).
    expect(sheets).toHaveLength(1);
    expect(html.indexOf("<style>")).toBeLessThan(html.indexOf("</head>"));
    const sheet = sheets[0] ?? "";
    expect(sheet).toContain("@media (prefers-color-scheme: dark)");
    expect(sheet).toContain("@media (max-width: 620px)");
    // Hors des @media, aucune règle du gabarit ne reste : elle est en ligne.
    const outsideMedia = sheet.replaceAll(
      /@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g,
      "",
    );
    expect(outsideMedia).not.toMatch(/\.sc-/);
    expect(html).not.toContain("var(");
    const cards = [...html.matchAll(/<div class="sc-card[^"]*"[^>]*>/g)].map(
      (m) => m[0],
    );
    expect(cards.length).toBeGreaterThan(9);
    for (const card of cards)
      expect(card).toMatch(/style="[^"]*background-color:#fff/);
  });

  it("prend la largeur demandée au layout, Outlook classique compris", () => {
    expect(html).toMatch(/class="nf-card" style="[^"]*max-width:\s*960px/);
    expect(html).toContain('<table role="presentation" width="960"');
  });

  it("part en multipart/alternative, texte avant HTML, CRLF et lignes ≤ 78", () => {
    expect(raw).toMatch(/Content-Type: multipart\/alternative/i);
    const textAt = raw.search(/Content-Type: text\/plain/i);
    const htmlAt = raw.search(/Content-Type: text\/html/i);
    expect(textAt).toBeGreaterThan(-1);
    expect(htmlAt).toBeGreaterThan(textAt);
    expect(raw.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
    const lines = raw.split("\r\n");
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(78);
  });
});
