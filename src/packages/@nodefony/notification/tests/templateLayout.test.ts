import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTransport } from "nodemailer";
import {
  LAYOUT_CONTRAST_PAIRS,
  LAYOUT_PALETTE,
} from "../nodefony/src/templates/defaultLayout";
import { TemplateComposer } from "../nodefony/src/templates/TemplateComposer";

/** Luminance relative WCAG 2.2 (définition « relative luminance »). */
function luminance(hex: string): number {
  const channel = (offset: number): number => {
    const c = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** Rapport de contraste WCAG 2.2 : (L1 + 0,05) / (L2 + 0,05). */
function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe("gabarit de mise en page : contrastes (WCAG 2.2 §1.4.3)", () => {
  for (const theme of ["light", "dark"] as const) {
    for (const [fg, bg] of LAYOUT_CONTRAST_PAIRS) {
      it(`${theme} : ${fg} sur ${bg} ≥ 4,5:1`, () => {
        const palette = LAYOUT_PALETTE[theme];
        expect(contrast(palette[fg], palette[bg])).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it("le calcul est juste sur les bornes connues (noir/blanc = 21:1)", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#ffffff")).toBeLessThan(4.5);
  });
});

describe("message brut : ce que nodemailer met sur le fil (RFC 5322, RFC 2046)", () => {
  let root = "";
  let raw = "";

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "nf-notif-raw-"));
    const dir = path.join(root, "welcome");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "fr.subject.eta"), "Bienvenue <%= name %>");
    await writeFile(
      path.join(dir, "fr.text.eta"),
      "<% layout('@layout') %>Bonjour <%= name %>,\n\nVotre compte est prêt : <%= link('/compte') %>\n",
    );
    await writeFile(
      path.join(dir, "fr.html.eta"),
      "<% layout('@layout') %><p>Bonjour <%= name %>,</p>\n<p>Votre compte est prêt : <a href=\"<%= link('/compte') %>\">ouvrir mon compte</a>.</p>\n",
    );
    const composed = await new TemplateComposer({
      defaultLocale: "fr",
      publicUrl: "https://app.example.org",
      cache: false,
      appDir: root,
      moduleDir: () => null,
    }).compose("welcome", { data: { name: "Zoë O'Brien" } });
    const transport = createTransport({
      streamTransport: true,
      buffer: true,
      newline: "windows",
    });
    const info = await transport.sendMail({
      from: "App <noreply@example.org>",
      to: "zoe@example.org",
      messageId: "<test-85@example.org>",
      ...composed,
    });
    raw = Buffer.isBuffer(info.message) ? info.message.toString("utf8") : "";
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("multipart/alternative, le texte AVANT le HTML (RFC 2046 §5.1.4)", () => {
    expect(raw).toMatch(/Content-Type: multipart\/alternative;/);
    const plain = raw.indexOf("Content-Type: text/plain");
    const html = raw.indexOf("Content-Type: text/html");
    expect(plain).toBeGreaterThan(-1);
    expect(html).toBeGreaterThan(plain);
  });

  it("CRLF seul, et aucune ligne au-delà de 78 caractères (RFC 5322 §2.3, §2.1.1)", () => {
    // `newline: "windows"` : le transport SMTP réécrit tout en CRLF ; le flux
    // de test garde sinon les LF des gabarits, que le fil ne verra jamais.
    expect(raw.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
    const lines = raw.split("\r\n");
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(78);
  });

  it("en-têtes requis : Date, From, Message-ID, MIME-Version, charset UTF-8", () => {
    expect(raw).toMatch(/^Date: /m);
    expect(raw).toMatch(/^From: App <noreply@example\.org>/m);
    expect(raw).toMatch(/^Message-ID: <test-85@example\.org>/m);
    expect(raw).toMatch(/^MIME-Version: 1\.0/m);
    expect(raw).toMatch(/Content-Type: text\/html; charset=utf-8/);
  });

  it("sujet non ASCII encodé en mot MIME (RFC 2047), jamais en 8 bits brut", () => {
    const subject = /^Subject: (.*)$/m.exec(raw)?.[1] ?? "";
    expect(subject).toMatch(/^=\?UTF-8\?[QB]\?/);
  });
});
