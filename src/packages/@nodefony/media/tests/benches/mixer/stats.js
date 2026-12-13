// Médiane et 95e centile, pour les Workers des bancs (sans le DOM de page.ts).
const at = (xs, i) => {
  const x = xs.toSorted((a, b) => a - b)[i];
  return x === undefined ? null : Math.round(x * 100) / 100;
};
export const median = (xs) => at(xs, xs.length >> 1);
export const p95 = (xs) => at(xs, Math.floor(xs.length * 0.95));
export const mediansOf = (record) =>
  Object.fromEntries(Object.entries(record).map(([k, v]) => [k, median(v)]));
