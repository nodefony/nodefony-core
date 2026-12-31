/**
 * Le JUGEMENT d'un relevé Lighthouse : médiane des passages, seuils, et ce qui
 * bloque ou avertit. Aucune mesure ici — `check-site-lighthouse.mjs` la fait.
 *
 * @usage import { judge, readReport, THRESHOLDS } from "./lib/lighthouse-verdict.mjs"
 */

/**
 * Seuils du site public. `blocking` : une note qui ne dépend que de la page.
 * La note de vitesse, elle, suit aussi la charge de la machine qui mesure : elle
 * avertit. Le temps d'affichage et la stabilité, calculés sur un réseau simulé,
 * restent bloquants — ce sont eux qui voient une page alourdie. Stabilité : aucune
 * page du site ne bouge ; 0,05 était un sélecteur qui repoussait tout le texte.
 */
export const THRESHOLDS = [
  { key: "accessibility", label: "accessibilité", min: 100, blocking: true },
  {
    key: "best-practices",
    label: "bonnes pratiques",
    min: 100,
    blocking: true,
  },
  { key: "seo", label: "référencement", min: 100, blocking: true },
  { key: "performance", label: "vitesse", min: 95, blocking: false },
  { key: "lcp", label: "affichage (ms)", max: 2500, blocking: true },
  { key: "cls", label: "stabilité", max: 0.02, blocking: true },
];

/** Audits qui portent une catégorie sous 100, nommés pour qu'on sache quoi corriger. */
const JUDGED_CATEGORIES = ["accessibility", "best-practices", "seo"];

/**
 * Médiane d'une liste non vide.
 *
 * @param {number[]} values - mesures, dans n'importe quel ordre.
 * @returns {number} la valeur centrale, ou la moyenne des deux centrales.
 */
export function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Ce qu'on retient d'un rapport Lighthouse.
 *
 * @param {any} report - rapport JSON d'un passage.
 * @returns {{values: Record<string, number>, failures: string[]}} les mesures et
 *   les audits en défaut des catégories bloquantes.
 * @throws {Error} quand la page n'a pas pu être mesurée : une note absente ne
 *   vaut ni zéro ni cent.
 */
export function readReport(report) {
  if (report.runtimeError?.code && report.runtimeError.code !== "NO_ERROR")
    throw new Error(`mesure impossible : ${report.runtimeError.message}`);
  /** @type {Record<string, number>} */
  const values = {
    lcp: report.audits["largest-contentful-paint"]?.numericValue,
    cls: report.audits["cumulative-layout-shift"]?.numericValue,
  };
  for (const [id, category] of Object.entries(report.categories))
    values[id] =
      typeof category.score === "number"
        ? Math.round(category.score * 100)
        : Number.NaN;
  for (const { key, label } of THRESHOLDS)
    if (!Number.isFinite(values[key]))
      throw new Error(`mesure absente : ${label}`);
  const failures = new Set();
  for (const id of JUDGED_CATEGORIES)
    for (const { id: audit, weight } of report.categories[id].auditRefs) {
      const { score, title } = report.audits[audit];
      if (weight > 0 && score !== null && score < 1)
        failures.add(`${audit} — ${title}`);
    }
  return { values, failures: [...failures] };
}

/**
 * Le verdict d'une page sur ses passages.
 *
 * @param {{values: Record<string, number>, failures: string[]}[]} runs - relevés d'une même page.
 * @returns {{medians: Record<string, number>, errors: string[], warnings: string[]}}
 *   les médianes, ce qui bloque, ce qui avertit.
 */
export function judge(runs) {
  /** @type {Record<string, number>} */
  const medians = {};
  const errors = [];
  const warnings = [];
  for (const { key, label, min, max, blocking } of THRESHOLDS) {
    const value = median(runs.map((run) => run.values[key]));
    medians[key] = value;
    const defect =
      min !== undefined && value < min
        ? `${label} : ${value}, attendu ${min} au moins`
        : max !== undefined && value > max
          ? `${label} : ${Math.round(value * 1000) / 1000}, attendu ${max} au plus`
          : null;
    if (defect !== null) (blocking ? errors : warnings).push(defect);
  }
  if (errors.length > 0)
    for (const failure of new Set(runs.flatMap((run) => run.failures)))
      errors.push(`  à corriger : ${failure}`);
  return { medians, errors, warnings };
}
