/**
 * Un lecteur en thème sombre imprime une page CLAIRE, figures comprises.
 *
 * Une figure porte ses couleurs en dur et existe en deux exemplaires : le CSS
 * d'impression repeignait la page en blanc et laissait l'exemplaire sombre. Ce banc
 * joue le script réellement servi par `doc()`, et non une copie.
 */
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { STYLE_GRAPHES } from "../../.claude/skills/nodefony-html-report/lib/echarts.mjs";
import { doc } from "../../.claude/skills/nodefony-html-report/lib/report.mjs";

/** Charge le crochet d'impression de la page, sur une racine au thème donné. */
function printHooks(theme) {
  const script = [
    ...doc({ title: "t", sections: [] }).matchAll(
      /<script>([\s\S]*?)<\/script>/g,
    ),
  ]
    .map((match) => match[1])
    .join("\n");
  const from = script.indexOf("let _printRestore");
  expect(from).toBeGreaterThan(-1);
  const end = script.indexOf("});", script.indexOf('"afterprint"', from)) + 3;
  const dataset = theme === undefined ? {} : { theme };
  const hooks = {};
  runInNewContext(script.slice(from, end), {
    addEventListener: (name, hook) => (hooks[name] = hook),
    document: { documentElement: { dataset }, querySelectorAll: () => [] },
  });
  return { dataset, hooks };
}

describe("impression depuis un thème sombre", () => {
  it("la page passe en clair avant l'impression, puis rend le thème choisi", () => {
    const { dataset, hooks } = printHooks("dark");
    hooks.beforeprint();
    expect(dataset.theme).toBe("light");
    hooks.afterprint();
    expect(dataset.theme).toBe("dark");
  });

  it("un lecteur qui suit son système ne se retrouve pas avec un thème figé", () => {
    const { dataset, hooks } = printHooks(undefined);
    hooks.beforeprint();
    expect(dataset.theme).toBe("light");
    hooks.afterprint();
    expect("theme" in dataset).toBe(false);
  });

  it("deux annonces d'impression de suite ne perdent pas le thème du lecteur", () => {
    const { dataset, hooks } = printHooks("dark");
    hooks.beforeprint();
    hooks.beforeprint();
    hooks.afterprint();
    expect(dataset.theme).toBe("dark");
  });

  it("sans script, le style des figures impose l'exemplaire clair", () => {
    const print = STYLE_GRAPHES.slice(STYLE_GRAPHES.indexOf("@media print"));
    expect(STYLE_GRAPHES).toContain("@media print");
    expect(print).toMatch(/\.g-clair\{display:block!important\}/);
    expect(print).toMatch(/\.g-sombre\{display:none!important\}/);
  });
});
