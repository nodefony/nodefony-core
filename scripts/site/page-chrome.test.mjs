// Le bouton de langue ne se montre que sur une page RÉELLEMENT traduite, et
// l'habillage d'une page parle sa langue.
import { describe, expect, it } from "vitest";
import { decorateAdmonitions } from "./lib/admonitions.mjs";
import {
  CHROME,
  chromeOf,
  languageName,
  languageSwitch,
} from "./lib/page-chrome.mjs";
import { translationGroups } from "./lib/translations.mjs";

const SITE = "https://x.test";
const fr = { repoRel: "docs/a.md", url: `${SITE}/docs/a/`, meta: {} };
const en = {
  repoRel: "docs/en/a.md",
  url: `${SITE}/en/docs/a/`,
  meta: { lang: "en", translationOf: "../a.md" },
};
const alone = { repoRel: "docs/b.md", url: `${SITE}/docs/b/`, meta: {} };
const groups = translationGroups([fr, en, alone], { siteUrl: SITE });
const switchOf = (page, lang) =>
  languageSwitch(groups.get(page.url) ?? [], lang, (u) => u.slice(SITE.length));

describe("page-chrome — le bouton de langue", () => {
  it("une page traduite mène à son autre version, dans les deux sens", () => {
    expect(switchOf(fr, "fr")).toContain('hreflang="en" href="/en/docs/a/"');
    expect(switchOf(fr, "fr")).toContain('<span lang="en">English</span>');
    expect(switchOf(en, "en")).toContain('hreflang="fr" href="/docs/a/"');
    expect(switchOf(en, "en")).toContain('<span lang="fr">Français</span>');
  });

  it("ne propose jamais la langue de la page elle-même", () => {
    expect(switchOf(fr, "fr").match(/<a /g)).toHaveLength(1);
    expect(switchOf(fr, "fr")).not.toContain('hreflang="fr"');
  });

  it("une page NON traduite n'a aucun bouton", () => {
    expect(switchOf(alone, "fr")).toBe("");
  });

  it("nomme une langue dans sa propre langue", () => {
    expect(languageName("fr")).toBe("Français");
    expect(languageName("de")).toBe("Deutsch");
    expect(switchOf(fr, "fr")).toContain('title="Lire cette page en anglais"');
    expect(switchOf(en, "en")).toContain('title="Read this page in French"');
  });
});

describe("page-chrome — les textes", () => {
  it("chaque langue porte les mêmes textes que le français", () => {
    for (const [lang, texts] of Object.entries(CHROME)) {
      expect(Object.keys(texts).sort(), lang).toEqual(
        Object.keys(CHROME.fr).sort(),
      );
      expect(Object.keys(texts.search).sort(), lang).toEqual(
        Object.keys(CHROME.fr.search).sort(),
      );
    }
  });

  it("une variante régionale prend sa langue, une langue sans textes prend l'anglais", () => {
    expect(chromeOf("fr-CA")).toBe(CHROME.fr);
    expect(chromeOf("ja")).toBe(CHROME.en);
  });

  it("un encart porte le titre de la langue de la page", () => {
    const quote = "<blockquote>\n<p>[!WARNING]\nX</p></blockquote>";
    expect(decorateAdmonitions(quote)).toContain("⚠️ Attention");
    expect(decorateAdmonitions(quote, CHROME.en.admonitions)).toContain(
      "⚠️ Warning",
    );
  });
});
