/**
 * Les dispositions toutes faites (ADR `0034-media-contrat.md`, D16 ; `socle-et-kits.md`,
 * § 3.3) : où va chaque image de N sources, en part de l'image de sortie. Des
 * fonctions pures, à donner à `compose` (une composition, mise en PRÊT comme
 * une source) ou à `setLayers` (posées sur l'antenne). Isomorphe.
 *
 * Des parts de la sortie, sans sa taille : c'est le rendu qui pose chaque bord
 * sur un pixel PAIR (`placeLayer`, `web/mixer`), à la taille réelle. Deux cases
 * voisines ont le même bord, donc le même pixel : ni trait noir, ni recouvrement.
 */
import { BACK, cornerAlign } from "./layers";
import type { ILayer, IRect, LayerCorner } from "./layers";

/** Côte à côte, une grille (2 × 2 pour quatre), une grande et des petites à droite, une petite dans un coin d'une plein cadre. */
export type LayoutKind = "side" | "grid" | "main" | "corner";

/**
 * Les marges des zones sûres du 16:9, en part de l'image (UER R 95 v1.1,
 * juin 2017, note 5) : l'action à 3,5 % de chaque bord, le texte à 5 %.
 */
export const SAFE_AREA = { action: 0.035, graphics: 0.05 } as const;

/** Réglages d'une disposition ; tous facultatifs. */
export interface ILayoutOptions {
  /** La largeur de la sortie sur sa hauteur, pour un espace égal dans les deux sens ; 16/9 par défaut. */
  readonly aspect?: number | undefined;
  /**
   * Le bord laissé libre, en part de la largeur et de la hauteur
   * ({@link SAFE_AREA}) ; 0 par défaut, l'action sûre pour `corner` (dont la
   * grande image, elle, reste plein cadre).
   */
  readonly margin?: number | undefined;
  /** L'espace entre deux images, en part de la largeur (le même en hauteur) ; 0 par défaut. */
  readonly gap?: number | undefined;
  /** `contain` (par défaut) : chaque image entière ; `cover` : sa case remplie. Ses proportions sont gardées dans les deux cas. */
  readonly fit?: "contain" | "cover" | undefined;
  /** `corner` : le coin (`br` par défaut) et la taille de la petite, en part de la sortie (0,3). */
  readonly corner?: LayerCorner | undefined;
  /** Voir `corner`. */
  readonly size?: number | undefined;
}

/**
 * Les cases de `count` images : côte à côte, autant de front ; en grille, une
 * image plein cadre, deux côte à côte, trois ou quatre en 2 × 2, neuf en 3 × 3,
 * la dernière ligne centrée ; une grande et `count − 1` petites. Des réglages
 * qui ne laissent plus de place rendent des cases que `layersRefusal` refuse
 * (`rect`).
 */
export function layoutCells(
  kind: LayoutKind,
  count: number,
  options: ILayoutOptions = {},
): readonly IRect[] {
  const {
    aspect = 16 / 9,
    margin = kind === "corner" ? SAFE_AREA.action : 0,
    gap = 0,
    corner = "br",
    size = 0.3,
  } = options;
  const cells: IRect[] = [];
  /** Un pavage de `n` cases, `cols` de front, dans un rectangle de la sortie. */
  const tile = (
    x: number,
    y: number,
    width: number,
    height: number,
    cols: number,
    n: number,
  ): void => {
    const gapY = gap * aspect;
    const w = (width + gap) / cols - gap;
    const h = (height + gapY) / Math.ceil(n / cols) - gapY;
    for (let i = 0; i < n; i++) {
      const r = Math.floor(i / cols);
      // La dernière ligne, incomplète, est centrée.
      const c = (i % cols) + Math.max(0, cols - n + r * cols) / 2;
      cells.push({ x: x + c * (w + gap), y: y + r * (h + gapY), w, h });
    }
  };
  const m = count - 1;
  const inner = 1 - 2 * margin;
  if (kind === "corner") {
    const w = m * (size + gap) - gap;
    const { x, y } = cornerAlign(corner);
    tile(0, 0, 1, 1, 1, 1);
    tile(margin + x * (inner - w), margin + y * (inner - size), w, size, m, m);
  } else if (kind === "main") {
    // Les petites : un tiers de la largeur, la colonne sur toute la hauteur.
    const w = (inner - gap) / 3;
    tile(margin, margin, 2 * w, inner, 1, 1);
    tile(1 - margin - w, margin, w, inner, 1, m);
  } else {
    const cols = kind === "side" ? count : Math.ceil(Math.sqrt(count));
    tile(margin, margin, inner, inner, cols, count);
  }
  return cells;
}

/**
 * Les calques d'une disposition, sur un fond noir : la source `i` dans la case
 * `i` ; `null`, une case vide, qui garde sa place.
 */
export function layoutLayers(
  kind: LayoutKind,
  sources: readonly (string | null)[],
  options: ILayoutOptions = {},
): readonly ILayer[] {
  const { fit = "contain", corner = "br" } = options;
  const layers: ILayer[] = [BACK];
  layoutCells(kind, sources.length, options).forEach((rect, i) => {
    const source = sources[i] ?? null;
    // La petite d'un coin, entière, reste collée à son coin.
    const align =
      kind === "corner" && i > 0 ? cornerAlign(corner) : { x: 0.5, y: 0.5 };
    if (source !== null)
      layers.push({ ...BACK, id: `cell-${i}`, source, rect, fit, align });
  });
  return layers;
}

/**
 * Une grille : les sources rangées ligne par ligne sur un fond noir, chacune
 * entière dans sa case. Deux sources : côte à côte ; quatre : 2 × 2 ; neuf :
 * 3 × 3. Une dernière ligne incomplète est centrée. Vide : aucun calque.
 */
export const gridLayers = (
  sources: readonly string[],
  fit: "contain" | "cover" = "contain",
): readonly ILayer[] =>
  sources.length === 0 ? [] : layoutLayers("grid", sources, { fit });
