import { metaString, type Frontmatter } from "./frontmatter";

/** Rang d'une page sans `order:` — la même valeur que l'onglet Docs d'un module. */
const DEFAULT_ORDER = 100;

/** Ce qu'il faut connaître d'une page pour la ranger. */
export interface OrderablePage {
  /** Chemin relatif POSIX au dossier de documentation. */
  relPath: string;
  /** Libellé affiché dans le menu. */
  navTitle: string;
  /** Frontmatter de la page. */
  meta: Frontmatter;
}

/**
 * Dit quelles pages sont l'accueil de leur section : `index.md`, sinon `README.md`.
 *
 * Le `README.md` n'est qu'un repli : `docs/` porte les DEUX fichiers, et les
 * traiter à égalité donnerait deux accueils concurrents à la même section.
 *
 * @param pages - les pages d'une section.
 * @returns les pages d'accueil.
 */
export function sectionHubs<T extends OrderablePage>(
  pages: readonly T[],
): Set<T> {
  const hubs = pages.filter((p) => /(^|\/)index\.md$/i.test(p.relPath));
  if (hubs.length > 0) return new Set(hubs);
  const readme = pages.find((p) => /(^|\/)readme\.md$/i.test(p.relPath));
  return new Set(readme === undefined ? [] : [readme]);
}

/**
 * Range les pages d'une section : l'accueil, puis le rang `order:`, puis le libellé.
 *
 * Seule règle de tri des menus : le portail de la console et le site public
 * l'appellent tous les deux, pour montrer le même corpus dans le même ordre. Le
 * départage se fait sur le libellé AFFICHÉ : trier sur autre chose que ce qu'on
 * voit donne un ordre qui paraît tiré au sort.
 *
 * @param pages - les pages d'une section, dans un ordre quelconque.
 * @returns une nouvelle liste, rangée.
 */
export function orderPages<T extends OrderablePage>(pages: readonly T[]): T[] {
  const hubs = sectionHubs(pages);
  const rank = (page: T): number => {
    if (hubs.has(page)) return -Infinity;
    const declared = metaString(page.meta, "order")?.trim();
    const order = declared ? Number(declared) : DEFAULT_ORDER;
    return Number.isFinite(order) ? order : DEFAULT_ORDER;
  };
  // Le rang se lit une fois par page, pas à chaque comparaison.
  const ranks = new Map(pages.map((page) => [page, rank(page)]));
  return [...pages].sort((a, b) => {
    const left = ranks.get(a) ?? DEFAULT_ORDER;
    const right = ranks.get(b) ?? DEFAULT_ORDER;
    if (left !== right) return left < right ? -1 : 1;
    return a.navTitle.localeCompare(b.navTitle, "fr");
  });
}
