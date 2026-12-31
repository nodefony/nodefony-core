/**
 * Le plan et l'index de recherche, confrontés page à page, langues comprises.
 *
 * Vécu : l'index a reçu les traductions, le contrôle ne lisait que `docs/` — la
 * construction complète du site échouait, et aucun test ne le voyait.
 */
import { describe, expect, it } from "vitest";
import { searchDisagreement } from "./lib/search-agreement.mjs";

describe("plan et index de recherche", () => {
  it("s'accordent quand chaque page est des deux côtés, traduction comprise", () => {
    expect(
      searchDisagreement(
        ["", "docs/", "docs/guides/x/", "en/docs/guides/x/", "performance/"],
        ["", "guides/x/", "../en/docs/guides/x/"],
      ),
    ).toEqual({ planOnly: [], indexOnly: [], count: 3 });
  });

  it("nomme une traduction rendue mais absente de l'index", () => {
    expect(
      searchDisagreement(["docs/a/", "en/docs/a/"], ["a/"]).planOnly,
    ).toEqual(["en/docs/a/"]);
  });

  it("nomme une page indexée que le site ne sert pas", () => {
    expect(
      searchDisagreement(["docs/a/"], ["a/", "../en/docs/a/"]).indexOnly,
    ).toEqual(["en/docs/a/"]);
  });
});
