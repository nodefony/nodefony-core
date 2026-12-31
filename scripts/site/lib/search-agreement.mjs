/**
 * Le plan du site et l'index de recherche décrivent-ils le MÊME corpus ?
 *
 * Ce sont deux sorties du même générateur, produites par deux chemins différents :
 * l'index vient du scan des sources, le plan du balayage de l'artefact. Une page
 * écartée d'un côté et pas de l'autre est un défaut de périmètre qui ne se voit
 * nulle part — la page reste trouvable par la recherche et absente du plan, ou
 * l'inverse.
 *
 * @usage import { searchDisagreement } from "./lib/search-agreement.mjs"
 */
import path from "node:path";

/** La documentation, et ses traductions rangées sous leur langue (`en/docs/`). */
const DOCUMENTATION = /^(?:[a-z]{2,3}(?:-[A-Za-z0-9]+)*\/)?docs\//;

/**
 * Les pages présentes d'un seul côté.
 *
 * @param {string[]} urlPaths - adresses des pages rendues, depuis la racine du site.
 * @param {string[]} indexPaths - adresses de l'index, relatives à `docs/` — une
 *   traduction y remonte donc d'un cran (`../en/docs/x/`).
 * @returns {{ planOnly: string[], indexOnly: string[], count: number }} les écarts,
 *   en adresses depuis la racine, et le nombre de pages indexées.
 */
export function searchDisagreement(urlPaths, indexPaths) {
  const planned = new Set(urlPaths.filter((url) => DOCUMENTATION.test(url)));
  const indexed = new Set(
    indexPaths.map((entry) => path.posix.join("docs/", entry)),
  );
  return {
    planOnly: [...planned].filter((url) => !indexed.has(url)),
    indexOnly: [...indexed].filter((url) => !planned.has(url)),
    count: indexed.size,
  };
}
