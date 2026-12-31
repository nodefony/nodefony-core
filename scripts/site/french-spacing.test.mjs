import MarkdownIt from "markdown-it";
import { describe, expect, it } from "vitest";
import { frenchSpacing, frenchSpacingPlugin } from "./lib/french-spacing.mjs";

describe("espaces insécables — au rendu, en français seulement", () => {
  it("avant la ponctuation haute, dans les guillemets, avant le pour cent", () => {
    expect(frenchSpacing("Quoi ? Oui ! Voici : « un mot » ; 50 %.")).toBe(
      "Quoi\xa0? Oui\xa0! Voici\xa0: «\xa0un mot\xa0»\xa0; 50\xa0%.",
    );
  });

  it("laisse ce qui n'est pas de la ponctuation", () => {
    for (const text of ["a b", "un :hover", "le %s", "x ::before", "12:30"])
      expect(frenchSpacing(text)).toBe(text);
  });

  it("ni le code, ni une page anglaise ; la ponctuation qui suit du code, si", () => {
    const md = new MarkdownIt();
    md.use(frenchSpacingPlugin);
    const page = "`a ? b : c` : oui\n\n    x ? y : z\n";
    const french = md.render(page, { lang: "fr" });
    expect(french).toContain("<code>a ? b : c</code>\xa0: oui");
    expect(french).toContain("x ? y : z");
    expect(md.render(page, { lang: "en" })).not.toContain("\xa0");
  });
});
