import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  checkEmail,
  EMAIL_DEGRADATIONS,
  EMAIL_MESSAGE_LIMIT_BYTES,
  EMAIL_STYLE_LIMIT_BYTES,
  type EmailCheckCode,
  type IEmailCheckVerdict,
} from "../nodefony/src/templates/checkEmail";
import { EMAIL_CLIENT_SUPPORT } from "../nodefony/src/templates/emailClientSupport";
import { stripCssComments } from "../nodefony/src/templates/inlineStyles";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Un courriel sain, à dégrader d'un seul défaut par cas. */
function email(
  body: string,
  head = "",
): { subject: string; text: string; html: string } {
  return {
    subject: "Bienvenue",
    text: "Bienvenue.\n",
    html:
      `<html><head><meta charset="utf-8"><title>Bienvenue</title>${head}</head>` +
      `<body><table align="center" width="600"><tr><td style="color:#1a1b1e;padding:16px">${body}</td></tr></table></body></html>`,
  };
}

function codes(verdicts: readonly IEmailCheckVerdict[]): EmailCheckCode[] {
  return verdicts.map((verdict) => verdict.code);
}

describe("checkEmail — un courriel sain ne relève rien", () => {
  it("couleurs hexadécimales, image décrite, lien absolu, titre = sujet, texte présent", () => {
    const verdicts = checkEmail(
      email(
        '<a href="https://app.example.org/x" style="color:#0b57d0">Ouvrir</a>' +
          '<img src="https://app.example.org/logo.png" alt="Logo" width="50" height="80" style="width:50px;height:80px">' +
          '<img src="cid:logo@nodefony" alt="" width="19" height="30">',
      ),
    );
    expect(verdicts).toEqual([]);
  });
});

describe("checkEmail — chaque garde, vue rouge puis verte", () => {
  it("couleur écrite par une fonction (syntaxe à espaces de Gmail)", () => {
    const red = checkEmail(email('<p style="color:rgb(0 0 0 / 1)">x</p>'));
    expect(codes(red)).toContain("non-hex-color");
    expect(red.find((v) => v.code === "non-hex-color")?.excerpt).toBe(
      "color: rgb(0 0 0 / 1)",
    );
    expect(
      codes(checkEmail(email('<p style="color:#000000">x</p>'))),
    ).not.toContain("non-hex-color");
  });

  it("!important collé à sa valeur", () => {
    const head = (rule: string) =>
      `<style>@media (prefers-color-scheme: dark){.x{${rule}}}</style>`;
    expect(
      codes(checkEmail(email("x", head("color:#fff!important")))),
    ).toContain("glued-important");
    expect(
      codes(checkEmail(email("x", head("color:#fff !important")))),
    ).not.toContain("glued-important");
  });

  it("<style> de 16 Ko ou plus, HTML de 102 Ko ou plus", () => {
    const rule = ".a{color:#000000}";
    const big = rule.repeat(Math.ceil(EMAIL_STYLE_LIMIT_BYTES / rule.length));
    expect(codes(checkEmail(email("x", `<style>${big}</style>`)))).toContain(
      "style-too-large",
    );
    const small = rule.repeat(
      Math.floor((EMAIL_STYLE_LIMIT_BYTES - 1) / rule.length),
    );
    expect(
      codes(checkEmail(email("x", `<style>${small}</style>`))),
    ).not.toContain("style-too-large");
    const filler = "<p>x</p>".repeat(EMAIL_MESSAGE_LIMIT_BYTES / 8);
    expect(codes(checkEmail(email(filler)))).toContain("message-too-large");
    expect(codes(checkEmail(email("<p>x</p>")))).not.toContain(
      "message-too-large",
    );
  });

  it("<svg>, <video>, <audio>, <script> : un verdict dédié, nommé comme caniemail, sans doublon", () => {
    const red = checkEmail(email('<svg width="10" height="10"></svg>'));
    expect(red.map((v) => [v.code, v.feature])).toEqual([
      ["forbidden-element", "Embedded <svg> image"],
    ]);
    expect(red[0]?.clients.length).toBeGreaterThan(0);
    for (const tag of ["video", "audio", "script"]) {
      expect(codes(checkEmail(email(`<${tag}></${tag}>`)))).toContain(
        "forbidden-element",
      );
    }
  });

  it("image en base64", () => {
    const red = checkEmail(
      email(
        '<img src="data:image/png;base64,iVBORw0KGgo=" alt="" width="1" height="1">',
      ),
    );
    expect(codes(red)).toContain("embedded-image");
  });

  it("image sans alt, width ou height — chacun nommé", () => {
    const verdict = checkEmail(
      email('<img src="https://app.example.org/a.png" width="10">'),
    ).find((v) => v.code === "image-attributes");
    expect(verdict?.message).toMatch(/^image sans alt, height/);
    expect(
      codes(
        checkEmail(
          email(
            '<img src="https://app.example.org/a.png" alt="" width="10" height="10">',
          ),
        ),
      ),
    ).not.toContain("image-attributes");
  });

  it("table centrée par align qui porte une marge latérale", () => {
    const table = (style: string) =>
      `<table align="center" style="${style}"><tr><td>x</td></tr></table>`;
    for (const style of [
      "margin:0 24px",
      "margin-left:8px",
      "margin:0 0 0 4px",
    ]) {
      expect(codes(checkEmail(email(table(style)))), style).toContain(
        "centred-table-margin",
      );
    }
    for (const style of [
      "margin:0 auto",
      "margin-bottom:24px",
      "margin:0 0 24px",
    ]) {
      expect(codes(checkEmail(email(table(style)))), style).not.toContain(
        "centred-table-margin",
      );
    }
  });

  it("lien ou image à adresse relative", () => {
    expect(codes(checkEmail(email('<a href="/compte">x</a>')))).toContain(
      "relative-link",
    );
    expect(
      codes(
        checkEmail(email('<img src="logo.png" alt="" width="1" height="1">')),
      ),
    ).toContain("relative-link");
    // Une ancre n'est pas relative — mais 16 messageries l'ignorent.
    const anchor = checkEmail(email('<a href="#haut">haut</a>'), {
      degradations: {},
    });
    expect(codes(anchor)).not.toContain("relative-link");
    expect(anchor.map((v) => v.feature)).toContain("Local anchors");
  });

  it("<title> différent du sujet ; entités décodées avant de comparer", () => {
    const message = email("x");
    expect(codes(checkEmail({ ...message, subject: "Autre chose" }))).toContain(
      "title-mismatch",
    );
    expect(
      codes(
        checkEmail({
          ...message,
          subject: "Ada & Cie",
          html: message.html.replace(
            "Bienvenue</title>",
            "Ada &amp; Cie</title>",
          ),
        }),
      ),
    ).not.toContain("title-mismatch");
  });

  it("HTML sans partie texte", () => {
    const { subject, html } = email("x");
    expect(codes(checkEmail({ subject, html }))).toContain("missing-text");
    expect(codes(checkEmail({ subject, html, text: "  \n" }))).toContain(
      "missing-text",
    );
  });
});

describe("checkEmail — fonctions ignorées et dégradations", () => {
  it("une propriété ignorée quelque part, sauf dégradation déclarée", () => {
    const message = email('<p style="border-radius:4px">x</p>');
    const red = checkEmail(message, { degradations: {} });
    const verdict = red.find((v) => v.feature === "border-radius");
    expect(verdict?.code).toBe("unsupported-feature");
    expect(verdict?.clients.length).toBeGreaterThan(0);
    // La table du module la déclare.
    expect(checkEmail(message)).toEqual([]);
  });

  it("une propriété préfixée suit sa propriété de base", () => {
    const red = checkEmail(
      email('<p style="-webkit-border-radius:4px">x</p>'),
      {
        degradations: {},
      },
    );
    expect(red.map((v) => v.feature)).toContain("border-radius");
  });

  it("une propriété inconnue des données est signalée, pas ignorée — et se déclare par son nom", () => {
    const message = email('<p style="frobnicate:1">x</p>');
    const [verdict] = checkEmail(message);
    expect(verdict).toMatchObject({
      code: "unknown-property",
      feature: "frobnicate",
    });
    expect(
      checkEmail(message, {
        degradations: {
          ...EMAIL_DEGRADATIONS,
          frobnicate: "essayée dans Mailpit",
        },
      }),
    ).toEqual([]);
  });

  it("lit les sélecteurs d'une feuille (pseudo-classes) et les requêtes média", () => {
    const red = checkEmail(
      email(
        "x",
        "<style>a:hover{color:#ff0000}@media (prefers-reduced-motion: reduce){.a{color:#000000}}</style>",
      ),
      { degradations: {} },
    );
    expect(red.map((v) => v.feature)).toEqual(
      expect.arrayContaining([":hover", "<style> element"]),
    );
  });

  it("le contenu d'un commentaire conditionnel d'Outlook n'est pas relevé", () => {
    expect(
      codes(
        checkEmail(
          email(
            '<!--[if mso]><svg></svg><table style="color:rgb(0,0,0)"><![endif]-->x',
          ),
        ),
      ),
    ).toEqual([]);
  });

  it("les propriétés de Outlook (mso-*) et la couleur du texte ne sont jamais relevées", () => {
    expect(
      checkEmail(
        email(
          '<p style="mso-line-height-rule:exactly;color:#000000;font-family:Arial">x</p>',
        ),
      ),
    ).toEqual([]);
  });
});

describe("checkEmail — coût linéaire sur un HTML qu'il ne maîtrise pas", () => {
  // Chaque entrée répète un DÉBUT sans sa FIN : une expression à terminateur
  // obligatoire y reparcourt la fin du texte depuis chaque position (35 s
  // mesurées pour un <style> de 200 Ko sans accolade fermante). Linéaire, la
  // même entrée se lit en quelques millisecondes : la borne de 2 s laisse un
  // facteur mille, ce n'est pas un banc de performance.
  const N = 40_000;
  const cases: Record<string, string> = {
    "<style> sans accolade fermante": `<style>.a{${"x:".repeat(N)}</style>`,
    "<style> fait d'espaces": `<style>${" ".repeat(N * 5)}</style>`,
    "@import sans point-virgule": `<style>${"@import".repeat(N)}</style>`,
    "@font-face sans accolade": `<style>${"@font-face".repeat(N)}</style>`,
    "@media sans accolade": `<style>${"@media".repeat(N)}</style>`,
    "!important dans une feuille": `<style>${"!important".repeat(N)}</style>`,
    "url( sans parenthèse fermante": `<p style="background:${"url(".repeat(N)}">x</p>`,
    "chiffres sans unité": `<p style="width: ${"1".repeat(N * 5)}">x</p>`,
    "balise jamais fermée": "<a ".repeat(N),
    "attributs à guillemet ouvert": '<a b="'.repeat(N),
    "commentaires jamais fermés": "<!--".repeat(N),
    "<style> jamais fermé": "<style>".repeat(N),
    "<title> jamais fermé": "<title>".repeat(N),
    "table centrée à marge": "<td align=center style=margin:".repeat(N),
  };
  for (const [label, html] of Object.entries(cases)) {
    it(label, () => {
      const started = performance.now();
      checkEmail({ subject: "s", text: "t", html });
      expect(performance.now() - started).toBeLessThan(2000);
    });
  }

  it("une entité hors de l'Unicode ne fait pas lever le contrôle", () => {
    const message = email("x");
    expect(() =>
      checkEmail({
        ...message,
        html: message.html.replace("Bienvenue</title>", "&#99999999;</title>"),
      }),
    ).not.toThrow();
  });
});

describe("checkEmail — lecture du HTML", () => {
  it("un commentaire jamais fermé court jusqu'à la fin : rien n'y est relevé", () => {
    expect(
      codes(checkEmail(email('x<!-- <svg></svg><img src="a.png">'))),
    ).toEqual([]);
  });

  it("le contenu d'un <style> est une feuille, pas du balisage — même avec un « < » dedans", () => {
    const verdicts = checkEmail(
      email("x", '<style>.a::after{content:"<svg>"}</style>'),
      { degradations: {} },
    );
    expect(codes(verdicts)).not.toContain("forbidden-element");
    expect(verdicts.map((v) => v.feature)).toContain("<style> element");
  });
});

describe("stripCssComments — une feuille d'application part sans commentaires", () => {
  it("retire les commentaires, garde les chaînes qui en ont l'air", () => {
    expect(
      stripCssComments(
        '/* tête */\n.a{color:#000/* x */}\n.b::before{content:"/* pas un commentaire */"}',
      ),
    ).toBe('\n.a{color:#000}\n.b::before{content:"/* pas un commentaire */"}');
    expect(stripCssComments(".a{}")).toBe(".a{}");
  });
});

describe("copie embarquée des données de support", () => {
  const extract: {
    clients: string[];
    features: Record<string, { title: string; verdicts: string }>;
  } = JSON.parse(
    readFileSync(
      path.join(here, "fixtures", "caniemail", "support.json"),
      "utf8",
    ),
  );

  it("garde les 48 plateformes de l'extrait — un extrait réduit laissait passer text-decoration", () => {
    expect(EMAIL_CLIENT_SUPPORT.clients).toEqual(extract.clients);
    expect(EMAIL_CLIENT_SUPPORT.clients).toHaveLength(48);
  });

  it("ne perd rien de ce que le contrôle consulte : chaque entrée, son titre si ignorée, ses messageries", () => {
    const embedded = new Set([
      ...Object.keys(EMAIL_CLIENT_SUPPORT.ignored),
      ...EMAIL_CLIENT_SUPPORT.supported,
    ]);
    expect([...embedded].sort()).toEqual(Object.keys(extract.features).sort());
    for (const [slug, { title, verdicts }] of Object.entries(
      extract.features,
    )) {
      const entry = EMAIL_CLIENT_SUPPORT.ignored[slug];
      if (!verdicts.includes("n")) {
        expect(entry, slug).toBeUndefined();
        continue;
      }
      expect(entry?.[0], slug).toBe(title);
      for (let index = 0; index < verdicts.length; index++) {
        expect(
          entry?.[1].charAt(index) === "n",
          `${slug} ${extract.clients[index]}`,
        ).toBe(verdicts.charAt(index) === "n");
      }
    }
  });

  it("porte la licence et l'attribution des données", () => {
    expect(EMAIL_CLIENT_SUPPORT.license).toMatch(/MIT.*Rémi Parmentier/);
  });
});
