import { describe, expect, it } from "vitest";
import {
  escapeAttributeBrackets,
  inlineStyles,
} from "../nodefony/src/templates/inlineStyles";

describe("escapeAttributeBrackets — échapper < et > dans les attributs, rien d'autre", () => {
  it("échappe une valeur d'attribut, jamais le texte", () => {
    expect(escapeAttributeBrackets('<p title="<b>x</b>">a &lt; b</p>')).toBe(
      '<p title="&lt;b&gt;x&lt;/b&gt;">a &lt; b</p>',
    );
  });

  it("laisse le contenu d'un <style> intact, quelle que soit la casse ou la forme de sa fermeture", () => {
    for (const html of [
      '<style>/* <a b="<c>"> */</style>',
      '<STYLE>/* <a b="<c>"> */</STYLE>',
      '<style>/* <a b="<c>"> */</style >',
      '<style>/* <a b="<c>"> */</style\n>',
      '<style media="all">/* <a b="<c>"> */</Style foo="1">',
    ]) {
      expect(escapeAttributeBrackets(html)).toBe(html);
    }
  });

  it("laisse intact le contenu de TOUT élément à texte brut, pas seulement <style>", () => {
    for (const name of [
      "script",
      "xmp",
      "iframe",
      "noembed",
      "noframes",
      "noscript",
    ]) {
      const html = `<${name}>x = '<a b="<c>">';</${name}>`;
      expect(escapeAttributeBrackets(html)).toBe(html);
    }
  });

  it("une fermeture d'un AUTRE élément ne clôt pas le texte brut", () => {
    const html = '<style>/* </script> <a b="<c>"> */</style>';
    expect(escapeAttributeBrackets(html)).toBe(html);
  });

  it("laisse un commentaire intact, fermé par --> ou --!>", () => {
    for (const html of [
      '<!-- <a b="<c>"> -->',
      '<!-- <a b="<c>"> --!>',
      '<!--[if mso]><table title="<x>"><![endif]-->',
    ]) {
      expect(escapeAttributeBrackets(html)).toBe(html);
    }
  });

  it("un commentaire vide (<!--> ou <!--->) ne s'étend pas sur la suite", () => {
    expect(escapeAttributeBrackets('<!--><p title="<x>">')).toBe(
      '<!--><p title="&lt;x&gt;">',
    );
    expect(escapeAttributeBrackets('<!---><p title="<x>">')).toBe(
      '<!---><p title="&lt;x&gt;">',
    );
  });

  it("une balise en majuscules voit aussi ses attributs échappés", () => {
    expect(escapeAttributeBrackets('<P TITLE="<x>">')).toBe(
      '<P TITLE="&lt;x&gt;">',
    );
  });
});

describe("inlineStyles — ce que le moteur garde ou ajoute", () => {
  const page = (css: string, body: string): string =>
    `<html><head><style>${css}</style></head><body>${body}</body></html>`;

  it("garde une règle qui vise ce que la MESSAGERIE pose (thème sombre d'Outlook)", async () => {
    const out = await inlineStyles(
      page(".a{color:red}[data-ogsc] .a{color:#fff}", '<p class="a">x</p>'),
    );
    expect(out).toContain("[data-ogsc] .a");
    expect(out).toContain('style="color:red"');
  });

  it("répète fond et largeur en attributs, que lit Outlook classique", async () => {
    const out = await inlineStyles(
      page(
        ".t{background-color:#eeeeee;width:600px}",
        '<table class="t"><tr><td>x</td></tr></table>',
      ),
    );
    expect(out).toMatch(/<table[^>]* width="600"/);
    expect(out).toMatch(/<table[^>]* bgcolor="#eeeeee"/);
  });
});

describe("inlineStyles — de bout en bout", () => {
  it("recopie la règle en ligne et échappe l'attribut que le moteur laisse en clair", async () => {
    const out = await inlineStyles(
      '<html><head><style>p{color:red}</style></head><body><p aria-label="<script>">x</p></body></html>',
    );
    expect(out).toMatch(/<p[^>]*style="color:\s*red;?"/);
    expect(out).toContain('aria-label="&lt;script&gt;"');
    expect(out).not.toContain('aria-label="<script>"');
  });
});
