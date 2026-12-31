import { describe, expect, it } from "vitest";
import { judge, median, readReport } from "./lib/lighthouse-verdict.mjs";

const good = {
  accessibility: 100,
  "best-practices": 100,
  seo: 100,
  performance: 98,
  lcp: 1500,
  cls: 0,
};
const run = (values = {}, failures = []) => ({
  values: { ...good, ...values },
  failures,
});

/** Un rapport réduit à ce que le jugement lit. */
const report = ({ score = 1, lcp = 1500, runtimeError } = {}) => ({
  runtimeError,
  categories: {
    performance: { score: 0.98, auditRefs: [] },
    accessibility: {
      score,
      auditRefs: [
        { id: "image-alt", weight: 10 },
        { id: "manual", weight: 0 },
      ],
    },
    "best-practices": { score: 1, auditRefs: [] },
    seo: { score: 1, auditRefs: [] },
  },
  audits: {
    "largest-contentful-paint": { numericValue: lcp },
    "cumulative-layout-shift": { numericValue: 0 },
    "image-alt": { score, title: "Images sans description" },
    manual: { score: 0, title: "Sans poids" },
  },
});

describe("lighthouse-verdict", () => {
  it("médiane : un passage aberrant ne décide de rien", () => {
    expect(median([9000, 1500, 1600])).toBe(1600);
    expect(median([1, 3])).toBe(2);
    expect(judge([run({ lcp: 9000 }), run(), run()]).errors).toEqual([]);
  });

  it("une page conforme ne dit rien", () => {
    expect(judge([run()])).toEqual({ medians: good, errors: [], warnings: [] });
  });

  it.each([
    ["accessibility", 99],
    ["best-practices", 96],
    ["seo", 92],
    ["lcp", 2501],
    ["cls", 0.05],
  ])("%s hors seuil bloque", (key, value) => {
    expect(judge([run({ [key]: value })]).errors).toHaveLength(1);
  });

  it("la vitesse avertit sans bloquer", () => {
    const { errors, warnings } = judge([run({ performance: 80 })]);
    expect(errors).toEqual([]);
    expect(warnings).toEqual(["vitesse : 80, attendu 95 au moins"]);
  });

  it("nomme l'audit à corriger, une fois, et tait ceux sans poids", () => {
    const read = readReport(report({ score: 0.5 }));
    expect(read.failures).toEqual(["image-alt — Images sans description"]);
    expect(judge([read, read]).errors).toEqual([
      "accessibilité : 50, attendu 100 au moins",
      "  à corriger : image-alt — Images sans description",
    ]);
  });

  it("une page non mesurée lève, elle ne vaut pas zéro", () => {
    expect(() =>
      readReport(report({ runtimeError: { code: "NO_FCP", message: "rien" } })),
    ).toThrow("mesure impossible : rien");
    expect(() => readReport(report({ lcp: null }))).toThrow(
      "mesure absente : affichage",
    );
  });
});
