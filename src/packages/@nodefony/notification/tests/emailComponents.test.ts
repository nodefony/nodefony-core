import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { LAYOUT_STYLESHEET } from "../nodefony/src/templates/defaultLayout";
import { TemplateComposer } from "../nodefony/src/templates/TemplateComposer";
import { INVOICE_BRAND_CID, INVOICE_LOGO_CID } from "./fixtures/invoice";
import { FIXTURE_NOTIFICATIONS } from "./fixtures/showcase";
import {
  cssFeatures,
  cssOfHtml,
  DEGRADES_GRACEFULLY,
  ignoredBy,
  readSupport,
  styleBlocks,
} from "./helpers/emailSupport";

const here = path.dirname(fileURLToPath(import.meta.url));
const DOC = readFileSync(path.join(here, "..", "docs", "index.md"), "utf8");
const support = readSupport();

/** Les règles d'un bloc CSS plat : sélecteur → déclarations. */
function rules(block: string): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  for (const [, selector = "", body = ""] of block.matchAll(
    /([^{}]+)\{([^{}]*)\}/g,
  )) {
    const declarations = new Map<string, string>();
    for (const declaration of body.split(";")) {
      const at = declaration.indexOf(":");
      if (at > 0) {
        declarations.set(
          declaration.slice(0, at).trim(),
          declaration.slice(at + 1).trim(),
        );
      }
    }
    out.set(selector.trim(), declarations);
  }
  return out;
}

const darkStart = LAYOUT_STYLESHEET.indexOf(
  "@media (prefers-color-scheme: dark)",
);
const LIGHT = rules(
  LAYOUT_STYLESHEET.slice(0, LAYOUT_STYLESHEET.indexOf("@media")),
);
const DARK = rules(LAYOUT_STYLESHEET.slice(darkStart).replace(/^[^{]*\{/, ""));

/** Les classes `nf-*` que la feuille définit. */
const CLASSES = [
  ...new Set(
    [...LAYOUT_STYLESHEET.matchAll(/\.(nf-[a-z-]+)/g)].map((m) => m[1] ?? ""),
  ),
].sort();

let catalog = "";

beforeAll(async () => {
  const composer = new TemplateComposer({
    defaultLocale: "fr",
    publicUrl: "https://app.example.org",
    cache: false,
    appDir: FIXTURE_NOTIFICATIONS,
    moduleDir: () => null,
  });
  const { html } = await composer.compose("catalog", {
    locale: "fr",
    data: {
      name: "Ada Lovelace",
      brandCid: INVOICE_BRAND_CID,
      logoCid: INVOICE_LOGO_CID,
    },
  });
  catalog = html ?? "";
});

describe("composants de courriel nf-* — feuille du layout", () => {
  it("chaque couleur du thème clair a sa version sombre", () => {
    const missing: string[] = [];
    for (const [selector, declarations] of LIGHT) {
      const dark = DARK.get(selector);
      for (const [property, value] of declarations) {
        if (!/#[0-9a-f]{6}\b/i.test(value)) continue;
        // Une bordure colorée se surcharge par sa couleur, quel que soit le côté.
        const covered =
          dark !== undefined &&
          (property.startsWith("border")
            ? [...dark.keys()].some(
                (key) => key.startsWith("border") && key.endsWith("color"),
              )
            : dark.has(property));
        if (!covered) missing.push(`${selector} → ${property}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("n'écrit ses couleurs qu'en hexadécimal — la syntaxe à espaces fait retirer toute la feuille par Gmail", () => {
    expect(LAYOUT_STYLESHEET).not.toMatch(
      /\b(?:rgba?|hsla?|hwb|lab|lch|oklch|color)\(/,
    );
    for (const [, value = ""] of LAYOUT_STYLESHEET.matchAll(
      /#([0-9a-z]+)\b/gi,
    )) {
      expect(value).toMatch(/^[0-9a-f]{6}$/);
    }
  });

  it("aucune propriété ignorée par une messagerie sans dégradation déclarée (extrait caniemail figé)", () => {
    const used = cssFeatures(LAYOUT_STYLESHEET, support);
    expect([...used].filter((slug) => slug.startsWith("inconnue:"))).toEqual(
      [],
    );
    const undeclared = [...used]
      .filter((slug) => ignoredBy(slug, support).length > 0)
      .map((slug) => support.features[slug]?.title ?? slug)
      .filter((title) => !Object.hasOwn(DEGRADES_GRACEFULLY, title));
    expect(undeclared).toEqual([]);
  });

  it("chaque classe est documentée dans la doc du module", () => {
    expect(CLASSES.filter((name) => !DOC.includes(`\`${name}\``))).toEqual([]);
  });
});

describe("composants de courriel nf-* — le courriel rendu (gabarit catalog)", () => {
  it("emploie chaque classe de la feuille — le banc voit tous les composants", () => {
    expect(
      CLASSES.filter(
        (name) => !new RegExp(`class="[^"]*\\b${name}\\b`).test(catalog),
      ),
    ).toEqual([]);
  });

  it("aucune propriété ignorée sans dégradation déclarée, styles recopiés en ligne compris", () => {
    const used = cssFeatures(cssOfHtml(catalog), support);
    expect([...used].filter((slug) => slug.startsWith("inconnue:"))).toEqual(
      [],
    );
    const undeclared = [...used]
      .filter((slug) => ignoredBy(slug, support).length > 0)
      .map((slug) => support.features[slug]?.title ?? slug)
      .filter((title) => !Object.hasOwn(DEGRADES_GRACEFULLY, title));
    expect(undeclared).toEqual([]);
  });

  it("garde un <style> sous 16 Ko — Gmail ordinateur jette un <style> plus gros", () => {
    const style = styleBlocks(catalog);
    expect(style).toContain("prefers-color-scheme: dark");
    expect(Buffer.byteLength(style)).toBeLessThan(16 * 1024);
    // Borne haute : la feuille entière, avant que l'inlining n'en retire rien.
    expect(Buffer.byteLength(LAYOUT_STYLESHEET)).toBeLessThan(16 * 1024);
  });

  it("précède toujours !important d'une espace — Orange supprime une déclaration au !important collé", () => {
    const style = styleBlocks(catalog);
    expect(style).toMatch(/ !important/);
    expect(style).not.toMatch(/[^\s]!important/);
  });

  it("centre par l'attribut align et aligne les montants à droite par align, lus partout", () => {
    expect(catalog).toMatch(
      /<td[^>]*class="nf-hero"[^>]*align="center"|<td[^>]*align="center"[^>]*class="nf-hero"/,
    );
    expect(catalog).toMatch(
      /<td[^>]*class="[^"]*\bnf-num\b[^"]*"[^>]*align="right"/,
    );
    // Aucun composant ne centre par `margin: auto`. Seule la carte du layout le
    // garde : caniemail ne le dit ignoré que d'Outlook Windows, qui reçoit la
    // carte par la table centrée de son commentaire conditionnel.
    const centredByMargin = [...LIGHT]
      .filter(
        ([selector, declarations]) =>
          selector !== ".nf-card" &&
          /\bauto\b/.test(declarations.get("margin") ?? ""),
      )
      .map(([selector]) => selector);
    expect(centredByMargin).toEqual([]);
  });

  it("ne pose aucune marge latérale sur une table centrée par align — elle annulerait le centrage", () => {
    const centred = [
      ...catalog.matchAll(/<table\b[^>]*\salign="center"[^>]*>/g),
    ].map((m) => m[0]);
    expect(centred.length).toBeGreaterThan(0);
    expect(
      centred.filter((tag) =>
        /style="[^"]*\bmargin(?:-left|-right)?\s*:/.test(tag),
      ),
    ).toEqual([]);
  });
});
