/**
 * Les calques du mélangeur d'images (ADR `socle-et-kits.md`, § 3.3) : des
 * images posées par-dessus l'antenne, dans l'ordre d'une liste. L'incrustation,
 * le côte à côte et la grille n'en sont que des préréglages : des fonctions
 * pures qui rendent une liste de calques. Isomorphe, sans une image.
 */

/** Un rectangle en part d'une image, 0 … 1 ; l'origine en HAUT à gauche. */
export interface IRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Une image posée sur l'antenne. */
export interface ILayer {
  /** Son nom, unique dans la liste. */
  readonly id: string;
  /** La source montrée (la même peut l'être par plusieurs calques) ; `null` : du noir, le fond d'une composition. */
  readonly source: string | null;
  /** Sa place, en part de l'image de sortie. */
  readonly rect: IRect;
  /** Ce qu'on garde de la source, en part de son image ; absent : tout. */
  readonly crop?: IRect;
  /** `contain` (par défaut) : l'image entière dans sa place, sans bandes ; `cover` : la place remplie, l'image coupée. */
  readonly fit?: "contain" | "cover";
  /** Où l'image se tient dans sa place quand elle n'a pas ses proportions : 0 (gauche, haut) … 1 (droite, bas) ; centrée par défaut. */
  readonly align?: { readonly x: number; readonly y: number };
  /** 0 (invisible) … 1. */
  readonly opacity: number;
  /** Se retire quand sa source passe elle-même à l'antenne (une incrustation) ; faux par défaut. */
  readonly yields?: boolean;
}

/** Calques au plus dans une liste : une grille de 4 × 4 et son fond. Une borne contre l'emballement, pas une promesse de cadence. */
export const LAYERS_MAX = 17;

/**
 * Pourquoi une liste de calques est refusée, ENTIÈRE : trop de calques
 * (`count`), un nom vide ou en double (`id`), une source inconnue du
 * mélangeur (`source`) ou déjà à l'antenne alors que le calque lui cède la
 * place (`on-air`), un rectangle hors de 0 … 1 (`rect`, `crop`, `align`),
 * une opacité hors de 0 … 1 (`opacity`).
 */
export type LayersRefusal =
  "count" | "id" | "source" | "on-air" | "rect" | "crop" | "align" | "opacity";

const unit = (v: number): boolean => v >= 0 && v <= 1;
/** Une somme de parts arrondies (1/3 + 2/3) peut dépasser 1 d'un rien. */
const inside = (r: IRect): boolean =>
  r.x >= 0 &&
  r.y >= 0 &&
  r.w > 0 &&
  r.h > 0 &&
  r.x + r.w <= 1 + 1e-9 &&
  r.y + r.h <= 1 + 1e-9;

/** La liste est-elle montrable ? `null` : oui ; sinon la première raison. */
export function layersRefusal(
  layers: readonly ILayer[],
  known: (source: string) => boolean,
  program: string | null,
): LayersRefusal | null {
  if (layers.length > LAYERS_MAX) return "count";
  const ids = new Set<string>();
  for (const l of layers) {
    if (l.id === "" || ids.has(l.id)) return "id";
    ids.add(l.id);
    if (l.source !== null) {
      if (!known(l.source)) return "source";
      if (l.yields === true && l.source === program) return "on-air";
    }
    if (!inside(l.rect)) return "rect";
    if (l.crop !== undefined && !inside(l.crop)) return "crop";
    if (l.align !== undefined && !(unit(l.align.x) && unit(l.align.y)))
      return "align";
    if (!unit(l.opacity)) return "opacity";
  }
  return null;
}

/** La source est-elle VUE dans un calque ? Lu à chaque image : une boucle, rien d'alloué. */
export function layered(layers: readonly ILayer[], source: string): boolean {
  for (const l of layers) if (l.source === source && l.opacity > 0) return true;
  return false;
}

// ── Les préréglages ───────────────────────────────────────────

/** Le coin d'une incrustation : haut ou bas, gauche ou droite. */
export type LayerCorner = "tl" | "tr" | "bl" | "br";

/** Marge d'une incrustation au bord de la sortie, en part de sa taille (un choix, pas une norme). */
const CORNER_MARGIN = 0.04;

/**
 * L'incrustation : une source en petit, entière, collée à un coin de
 * l'antenne ; elle se retire quand elle passe elle-même plein écran.
 *
 * @param size - sa place, en part de la largeur et de la hauteur de la sortie
 */
export function cornerLayer(
  source: string,
  corner: LayerCorner,
  size: number,
): ILayer {
  const margin = Math.min(CORNER_MARGIN, 1 - size);
  const right = corner === "tr" || corner === "br";
  const bottom = corner === "bl" || corner === "br";
  return {
    id: "corner",
    source,
    rect: {
      x: right ? 1 - size - margin : margin,
      y: bottom ? 1 - size - margin : margin,
      w: size,
      h: size,
    },
    align: { x: right ? 1 : 0, y: bottom ? 1 : 0 },
    opacity: 1,
    yields: true,
  };
}

/**
 * Une grille : les sources rangées ligne par ligne sur un fond noir, chacune
 * entière dans sa case. Deux sources : côte à côte ; quatre : 2 × 2 ; neuf :
 * 3 × 3. Une dernière ligne incomplète est centrée. Vide : aucun calque.
 */
export function gridLayers(
  sources: readonly string[],
  fit: "contain" | "cover" = "contain",
): readonly ILayer[] {
  const n = sources.length;
  if (n === 0) return [];
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  return [
    { id: "back", source: null, rect: { x: 0, y: 0, w: 1, h: 1 }, opacity: 1 },
    ...sources.map((source, i): ILayer => {
      const row = Math.floor(i / cols);
      const inRow = Math.min(cols, n - row * cols);
      return {
        id: `cell-${i}`,
        source,
        rect: {
          x: ((i % cols) + (cols - inRow) / 2) / cols,
          y: row / rows,
          w: 1 / cols,
          h: 1 / rows,
        },
        fit,
        opacity: 1,
      };
    }),
  ];
}
