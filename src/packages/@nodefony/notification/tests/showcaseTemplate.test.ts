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

  it("déclare chaque image : hébergée sous publicUrl, PNG, alt, largeur et hauteur", () => {
    const images = [...html.matchAll(/<img\s[^>]*>/gi)].map((m) => m[0]);
    expect(images.length).toBeGreaterThan(10);
    for (const img of images) {
      // Hébergée : Gmail refuse `data:`, et le SVG ne s'affiche ni dans Gmail
      // ni dans Outlook.
      expect(img).toMatch(new RegExp(`src="${PUBLIC_URL}/[^"]+\\.png"`));
      // `alt` toujours présent (vide = décorative, WCAG 2.2 §1.1.1) ; taille
      // déclarée, sinon la page saute quand l'image arrive — ou ne s'affiche
      // pas, quand le lecteur bloque les images distantes.
      expect(img).toMatch(/\salt="[^"]*"/);
      expect(img).toMatch(/\swidth="\d+"/);
      expect(img).toMatch(/\sheight="\d+"/);
    }
  });

  it("ne pose de couleur en ligne que tirée de `theme`, sur un élément à classe nf-*", () => {
    // Une couleur en ligne ne change pas en thème sombre : seules les classes du
    // layout (`nf-soft`, `nf-code`, `nf-accent`…) portent la surcharge sombre.
    // Les contrastes de ces couples sont mesurés par `templateLayout.test.ts`.
    const source = readFileSync(
      join(FIXTURE_NOTIFICATIONS, "showcase", "fr.html.eta"),
      "utf8",
    );
    const tags = [
      ...source.matchAll(/<[a-z]+\s[^>]*style="[^"]*"[^>]*>/gi),
    ].map((m) => m[0]);
    let colored = 0;
    for (const tag of tags) {
      const values = [
        ...tag.matchAll(/(?<![-\w])(?:background-)?color\s*:\s*([^;"]+)/gi),
      ].map((m) => m[1]?.trim() ?? "");
      if (values.length === 0) continue;
      colored += 1;
      for (const value of values) expect(value).toMatch(/^<%= theme\.\w+ %>$/);
      expect(tag).toMatch(/class="[^"]*\bnf-[a-z]+/);
    }
    expect(colored).toBeGreaterThan(0);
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
