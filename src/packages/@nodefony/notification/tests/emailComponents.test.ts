import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { LAYOUT_STYLESHEET } from "../nodefony/src/templates/defaultLayout";
import { TemplateComposer } from "../nodefony/src/templates/TemplateComposer";
import {
  checkEmail,
  EMAIL_STYLE_LIMIT_BYTES,
} from "../nodefony/src/templates/checkEmail";
import type { IComposedMessage } from "../nodefony/interfaces/IComposedMessage";
import { INVOICE_BRAND_CID, INVOICE_LOGO_CID } from "./fixtures/invoice";
import { FIXTURE_NOTIFICATIONS } from "./fixtures/showcase";

const here = path.dirname(fileURLToPath(import.meta.url));
// Le catalogue des classes vit dans la page des composants, pas dans le hub.
const DOC = readFileSync(
  path.join(here, "..", "docs", "email-components.md"),
  "utf8",
);

/** Le contenu des blocs `<style>` d'un courriel rendu. */
function styleBlocks(html: string): string {
  return [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
    .map((m) => m[1] ?? "")
    .join("\n");
}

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
let composed: IComposedMessage = {};

beforeAll(async () => {
  const composer = new TemplateComposer({
    defaultLocale: "fr",
    publicUrl: "https://app.example.org",
    cache: false,
    appDir: FIXTURE_NOTIFICATIONS,
    moduleDir: () => null,
  });
  composed = await composer.compose("catalog", {
    locale: "fr",
    data: {
      name: "Ada Lovelace",
      brandCid: INVOICE_BRAND_CID,
      logoCid: INVOICE_LOGO_CID,
    },
  });
  catalog = composed.html ?? "";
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

  it("passe le contrôle hors ligne : aucune propriété ignorée sans dégradation déclarée, aucune inconnue", () => {
    expect(
      checkEmail({ html: `<style>${LAYOUT_STYLESHEET}</style>`, text: "x" }),
    ).toEqual([]);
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

  it("passe le contrôle hors ligne — styles recopiés en ligne, <style> < 16 Ko, !important précédé d'une espace, aucune marge sur une table centrée", () => {
    expect(checkEmail(composed)).toEqual([]);
  });

  it("garde le thème sombre dans <style>, et la feuille entière sous 16 Ko avant l'inlining", () => {
    const style = styleBlocks(catalog);
    expect(style).toContain("prefers-color-scheme: dark");
    expect(style).toMatch(/ !important/);
    // Borne haute : la feuille entière, avant que l'inlining n'en retire rien.
    expect(Buffer.byteLength(LAYOUT_STYLESHEET)).toBeLessThan(
      EMAIL_STYLE_LIMIT_BYTES,
    );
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

  it("centre des tables par align — le contrôle de leur marge porte sur un cas réel", () => {
    expect(catalog).toMatch(/<table\b[^>]*\salign="center"/);
  });
});
