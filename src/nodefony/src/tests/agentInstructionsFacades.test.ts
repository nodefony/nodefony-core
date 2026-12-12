import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Le guide d'agent posé dans chaque application (`AGENTS.md`) NOMME les façades
 * de réponse du `Controller` (`this.renderStream(…)`, `this.streamFile(…)`…), et
 * la règle CSRF que le skill, le générateur et `csrf.md` appliquent. Ce sont des
 * COPIES — le gabarit est du texte, il n'importe rien. Vécu (#1269) : le bloc
 * des façades taisait `renderStream`, et l'agent d'une application a recomposé
 * une `Response` à la main pour relayer un flux ; `csrf.md` présentait
 * `@CsrfProtect` comme facultatif quand le guide l'exigeait sur toute écriture.
 */

const ROOT = path.join(import.meta.dirname, "..", "..", "..", "..");
const TEMPLATE = path.join(
  ROOT,
  "src",
  "nodefony",
  "templates",
  "app",
  "agent-instructions",
  "AGENTS.md.tpl",
);
const CONTROLLER = path.join(
  ROOT,
  "src",
  "packages",
  "@nodefony",
  "framework",
  "nodefony",
  "src",
  "Controller.ts",
);
const CSRF_DOC = path.join(
  ROOT,
  "src",
  "packages",
  "@nodefony",
  "security",
  "docs",
  "csrf.md",
);

/** Les façades `this.render…(` / `this.stream…(` que le gabarit nomme. */
function facadesOf(text: string): Set<string> {
  return new Set(
    [...text.matchAll(/this\.((?:render|stream)[A-Za-z]*)\(/g)].map(
      (m) => m[1] ?? "",
    ),
  );
}

/** Les méthodes déclarées au premier niveau de la classe `Controller`. */
function methodsOf(source: string): Set<string> {
  return new Set(
    [...source.matchAll(/^ {2}(?:async )?([A-Za-z]\w*)(?:<[^\n]*>)?\(/gm)].map(
      (m) => m[1] ?? "",
    ),
  );
}

describe("guide d'agent livré — façades de réponse et règle CSRF", () => {
  const template = readFileSync(TEMPLATE, "utf8");
  const facades = facadesOf(template);
  const methods = methodsOf(readFileSync(CONTROLLER, "utf8"));

  it("nomme la façade du relais d'un flux", () => {
    expect(facades.has("renderStream")).toBe(true);
  });

  it("chaque façade nommée est une méthode du Controller", () => {
    expect(facades.size).toBeGreaterThan(3);
    for (const facade of facades) {
      expect(
        methods.has(facade),
        `this.${facade}() absent de Controller.ts`,
      ).toBe(true);
    }
  });

  it("dit que la règle des dossiers vise la CRÉATION d'un fichier", () => {
    expect(template).toContain("vise la CRÉATION d'un fichier");
  });

  it("csrf.md exige `@CsrfProtect` sur toute écriture, comme le guide", () => {
    const doc = readFileSync(CSRF_DOC, "utf8");
    expect(template).toContain("une mutation exige `@CsrfProtect`");
    expect(doc).toContain("toute action qui écrit porte `@CsrfProtect`");
    expect(doc).not.toMatch(/opt-in|haute valeur/iu);
  });
});
