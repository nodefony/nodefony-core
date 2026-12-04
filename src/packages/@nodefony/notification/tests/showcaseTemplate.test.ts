import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTransport } from "nodemailer";
import { beforeAll, describe, expect, it } from "vitest";
import { TemplateComposer } from "../nodefony/src/templates/TemplateComposer";
import { FIXTURE_NOTIFICATIONS, SHOWCASE_DATA } from "./fixtures/showcase";

/**
 * Un gabarit du volume d'une vraie lettre d'information — la page d'accueil de
 * l'application de dev, en publicité, sans liens ni images — tient-il les
 * mêmes normes que le petit gabarit d'exemple ? La taille change ce qui casse :
 * Gmail tronque un message au-delà de 102 Ko, la boucle de rendu multiplie les
 * blocs, et chaque style en ligne ajouté peut figer une couleur que le thème
 * sombre ne repeindra plus.
 */
let subject = "";
let text = "";
let html = "";
let raw = "";

beforeAll(async () => {
  const composer = new TemplateComposer({
    defaultLocale: "fr",
    publicUrl: null,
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

  it("n'a ni lien, ni image, ni script, et son <title> est le sujet", () => {
    expect(html).not.toMatch(/<a\s|<img\s|<script|<iframe/i);
    // Le sujet est échappé dans le <title> : comparer à sa forme HTML.
    const escaped = subject
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    expect(html).toContain(`<title>${escaped}</title>`);
  });

  it("ne fige aucune couleur de texte ni de fond : le thème sombre les repeint", () => {
    // Les couleurs de texte et de fond viennent des classes du layout, que la
    // requête `prefers-color-scheme: dark` surcharge ; une couleur en ligne dans
    // le gabarit resterait claire sur fond sombre (WCAG 2.2 §1.4.3).
    const source = readFileSync(
      join(FIXTURE_NOTIFICATIONS, "showcase", "fr.html.eta"),
      "utf8",
    );
    expect(source).not.toMatch(/(?<![-\w])color\s*:|background/i);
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
