/**
 * Des durées gardées pour leur médiane : les `size` dernières (ms), dans un
 * anneau de nombres (`Float64Array`) — ajouter ne déplace ni n'alloue rien ;
 * seule la lecture de la médiane, rare, trie une copie.
 */
export interface ITimings {
  add(ms: number): void;
  readonly median: number | null;
}

export function timings(size = 200): ITimings {
  const ring = new Float64Array(size);
  let count = 0;
  let at = 0;
  return {
    add(ms) {
      ring[at] = ms;
      at = at + 1 === size ? 0 : at + 1;
      if (count < size) count++;
    },
    get median() {
      if (count === 0) return null;
      // `Float64Array.prototype.sort` trie en nombres (pas en chaînes) ; sur une
      // copie (`toSorted` est ES2023, hors de la lib du paquet).
      // oxlint-disable-next-line unicorn/no-array-sort -- copie triée, ES2022
      const sorted = ring.slice(0, count).sort();
      return Math.round((sorted[count >> 1] ?? 0) * 100) / 100;
    },
  };
}
