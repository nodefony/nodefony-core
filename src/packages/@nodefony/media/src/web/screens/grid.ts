/**
 * La GRILLE : des cases qui montrent chacune une image, avec un libellé et un
 * témoin (ADR `0034-media-contrat.md`, D25, étape 4, « Le multiview et la
 * visio »). Une brique autonome, posable dans N'IMPORTE QUEL élément : la
 * fenêtre d'un écran (le multiview de la régie l'appelle) comme une page (une
 * galerie de visio, une case par participant).
 *
 * Ce qu'elle coûte :
 * - une image en piste ou en `<video>` : une `<video>` par case, composée
 *   par le navigateur — AUCUN dessin de la lib, aucun code par image ;
 * - une image en flux (`feed`) : un dessin par image neuve (`view.ts`) ;
 * - le témoin : UNE classe posée sur la case (`nf-tally-<nom>`), jamais un
 *   dessin. `program` (rouge) et `preview` (vert) ont leur règle ; tout
 *   autre nom (« parle ») est à l'application, par sa feuille de style ;
 * - les colonnes : une écriture de style quand leur nombre CHANGE.
 *
 * La règle des témoins est une feuille construite (`CSSStyleSheet()`, CSSOM
 * §6.2 ; `adoptedStyleSheets`, §6.11), une par document quel que soit le
 * nombre de grilles, rendue au dernier `unmount()`. Sans elle, un `<style>`
 * dans la grille.
 */
import { ScreenError } from "./types";
import type { IScreenStats, ScreenImage } from "./types";
import { createView } from "./view";
import type { IImageView } from "./view";

/** Une case : son identifiant, son libellé, son image. */
export interface IGridTile {
  /** Celui de `setTile`, `tally` et `removeTile`. */
  readonly id: string;
  /** Absent : le libellé de la case reste ce qu'il était (aucun au départ). */
  readonly label?: string | undefined;
  /** `null` : une case noire (un participant sans caméra, une source absente). */
  readonly image: ScreenImage | null;
}

/** Ce que montre la grille au départ. */
export interface IGridOptions {
  /** Les cases de départ, dans l'ordre. */
  readonly tiles?: readonly IGridTile[] | undefined;
  /** Colonnes ; absent ou `null` : la plus petite grille carrée qui tient les cases. */
  readonly columns?: number | null | undefined;
  /** Les compteurs à tenir (ceux d'une fenêtre d'écran) ; absents : ceux de la grille. */
  readonly stats?: IScreenStats | undefined;
}

/**
 * Une grille d'images posée dans un élément de la page, rendue par `mountGrid`.
 */
export interface IGrid {
  /** L'élément de la grille, posé dans le conteneur (`data-tile` sur chaque case : son identifiant). */
  readonly el: HTMLElement;
  /** Les identifiants des cases, dans l'ordre de la grille. */
  readonly tiles: readonly string[];
  /** Ce que la lib a fait dans cette grille — le même objet, tenu à jour. */
  readonly stats: Readonly<IScreenStats>;
  /**
   * Pose une case, ou remplace l'image et le libellé d'une case (elle garde
   * sa place). Une image refusée laisse l'ancienne.
   *
   * @throws ScreenError `closed` (grille retirée), `unsupported` (image sans vue possible)
   */
  setTile(tile: IGridTile): void;
  /** Retire une case et rend ce qu'elle tenait ; sans effet si elle est absente. */
  removeTile(id: string): void;
  /** Impose le nombre de colonnes ; `null` : la plus petite grille carrée. */
  columns(n: number | null): void;
  /** Le témoin d'une case : la classe `nf-tally-<nom>` ; `null` : aucun. Sur un geste ou un changement d'état, jamais par image. */
  tally(id: string, tally: string | null): void;
  /** Par où passe l'image d'une case ; `null` : case noire ou absente. */
  via(id: string): "canvas" | "stream" | "element" | null;
  /** Retire la grille du conteneur et rend tout : vues, flux, feuille de style. Sans effet si c'est fait. */
  unmount(): void;
}

interface ICell {
  readonly box: HTMLElement;
  caption: HTMLElement | null;
  view: IImageView | null;
}

const TALLY = "nf-tally-";
const RULES = [
  `.${TALLY}program{outline:4px solid #e02020;outline-offset:-4px}`,
  `.${TALLY}preview{outline:4px solid #20b040;outline-offset:-4px}`,
];

/** La feuille des témoins d'un document, et le nombre de grilles qui la tiennent. */
interface ISheet {
  readonly sheet: CSSStyleSheet;
  users: number;
}
const sheets = new WeakMap<Document, ISheet>();

/** Prend la feuille des témoins pour `root` ; rend de quoi la rendre. */
function tallySheet(
  win: Window & typeof globalThis,
  root: HTMLElement,
): () => void {
  const doc = win.document;
  // Absent de Safari avant 16.4 : lu comme une propriété qui peut manquer.
  const adopting: { adoptedStyleSheets?: readonly CSSStyleSheet[] } = doc;
  if (adopting.adoptedStyleSheets === undefined) {
    // Un `<style>` n'est pas une case : il n'est pas affiché (HTML, « Hidden elements »).
    const style = doc.createElement("style");
    style.textContent = RULES.join("");
    root.append(style);
    return () => undefined;
  }
  let held = sheets.get(doc);
  if (held === undefined) {
    const sheet = new win.CSSStyleSheet();
    for (const rule of RULES) sheet.insertRule(rule);
    // Par affectation : la liste n'est modifiable en place que depuis peu.
    doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
    sheets.set(doc, (held = { sheet, users: 0 }));
  }
  held.users++;
  const mine = held;
  return () => {
    if (--mine.users > 0) return;
    sheets.delete(doc);
    doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(
      (s) => s !== mine.sheet,
    );
  };
}

/**
 * Pose une grille dans `container` (un élément d'une page, ou le `<body>`
 * d'une fenêtre). Elle prend toute la place du conteneur, qui doit avoir une
 * hauteur.
 *
 * @throws ScreenError `unsupported` : le conteneur n'est dans aucune fenêtre, ou une image sans vue possible
 */
export function mountGrid(
  container: HTMLElement,
  options: IGridOptions = {},
): IGrid {
  const doc = container.ownerDocument;
  const win = doc.defaultView;
  if (win === null)
    throw new ScreenError(
      "unsupported",
      "grille : le conteneur n'est dans aucune fenêtre",
    );
  const root = doc.createElement("div");
  root.style.cssText =
    "display:grid;grid-auto-rows:1fr;gap:2px;width:100%;height:100%;background:#000";
  const stats: IScreenStats = options.stats ?? {
    frames: 0,
    draws: 0,
    skipped: 0,
  };
  const cells = new Map<string, ICell>();
  /** Colonnes imposées ; 0 : la plus petite grille carrée. */
  let forced = 0;
  /** Colonnes écrites dans le style ; 0 : rien d'écrit. */
  let written = 0;
  let mounted = true;
  const fit = (): void => {
    const n = forced > 0 ? forced : Math.ceil(Math.sqrt(cells.size)) || 1;
    if (n === written) return;
    written = n;
    root.style.gridTemplateColumns = `repeat(${n},1fr)`;
  };
  const drop = (cell: ICell): void => {
    const view = cell.view;
    if (view === null) return;
    cell.view = null;
    view.stop();
    view.el.remove();
  };
  const setTile = (tile: IGridTile): void => {
    if (!mounted) throw new ScreenError("closed", "grille : retirée");
    const { id, label, image } = tile;
    // La vue neuve d'abord : refusée, rien n'a changé (ni case, ni image, ni libellé).
    const view = image === null ? null : createView(win, image, stats);
    let cell = cells.get(id);
    if (cell === undefined) {
      const box = doc.createElement("div");
      box.style.cssText = "position:relative;overflow:hidden;background:#000";
      box.dataset.tile = id;
      root.append(box);
      cells.set(id, (cell = { box, caption: null, view: null }));
      fit();
    } else drop(cell);
    if (label !== undefined) {
      let caption = cell.caption;
      if (caption === null) {
        caption = cell.caption = doc.createElement("div");
        caption.style.cssText =
          "position:absolute;left:0;bottom:0;z-index:1;padding:2px 8px;font:600 14px system-ui,sans-serif;color:#fff;background:rgba(0,0,0,.6)";
        cell.box.append(caption);
      }
      if (caption.textContent !== label) caption.textContent = label;
    }
    cell.view = view;
    if (view !== null) cell.box.prepend(view.el);
  };
  const release = tallySheet(win, root);
  const unmount = (): void => {
    if (!mounted) return;
    mounted = false;
    for (const cell of cells.values()) drop(cell);
    cells.clear();
    root.remove();
    release();
  };
  const grid: IGrid = {
    el: root,
    stats,
    get tiles() {
      return [...cells.keys()];
    },
    setTile,
    removeTile(id) {
      const cell = cells.get(id);
      if (cell === undefined) return;
      drop(cell);
      cell.box.remove();
      cells.delete(id);
      fit();
    },
    columns(n) {
      forced = n === null ? 0 : Math.max(1, Math.round(n));
      fit();
    },
    tally(id, tally) {
      const box = cells.get(id)?.box;
      if (box === undefined) return;
      const name = tally === null ? "" : TALLY + tally;
      if (box.className !== name) box.className = name;
    },
    via(id) {
      return cells.get(id)?.view?.via ?? null;
    },
    unmount,
  };
  try {
    if (options.columns != null) grid.columns(options.columns);
    else fit();
    if (options.tiles !== undefined) for (const t of options.tiles) setTile(t);
  } catch (e) {
    unmount();
    throw e;
  }
  container.append(root);
  return grid;
}
