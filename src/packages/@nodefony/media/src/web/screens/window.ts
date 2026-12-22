/**
 * La FENÊTRE d'une sortie vers un écran (ADR `0034-media-contrat.md`, D25,
 * étape 4) : une fenêtre du navigateur ouverte sur l'écran choisi, une grille
 * de cases, une vue par case (`view.ts`). Une sortie simple a une case ; le
 * multiview en a plusieurs — la même fenêtre, composée UNE fois par le
 * navigateur.
 *
 * Le placement : `window.open` lit `left` et `top` depuis l'origine commune
 * des écrans (W3C Window Management §3.2.8) ; sans la permission
 * « window-management » (§3.7), le navigateur ramène la fenêtre sur l'écran
 * courant (§3.8, §4). Le plein écran : `requestFullscreen({ screen })` est une
 * PRÉFÉRENCE (§3.5), et demande un geste de la personne (§4) — un clic dans
 * la fenêtre le donne partout ; la fenêtre affiche la consigne tant qu'elle
 * n'est pas en plein écran.
 */
import { ScreenError } from "./types";
import type {
  IScreenInfo,
  IScreenStats,
  IScreensHost,
  ScreenImage,
} from "./types";
import { createView } from "./view";
import type { IView } from "./view";

/** `open` : ouverte, pas en plein écran ; `fullscreen` ; `closed`. */
export type ScreenState = "open" | "fullscreen" | "closed";

/**
 * La consigne à donner tant que la fenêtre n'est pas en plein écran :
 * - `click` : elle est sur son écran, un clic dedans la met en plein écran ;
 * - `drag` : le navigateur ne place pas les fenêtres — la glisser sur
 *   l'écran voulu, puis cliquer dedans.
 */
export type ScreenHint = "click" | "drag" | null;

/** Le témoin d'une case du multiview. */
export type ScreenTally = "program" | "preview" | null;

/** Les textes de la consigne, affichés DANS la fenêtre. */
export interface IScreenTexts {
  readonly click: string;
  readonly drag: string;
}

export const SCREEN_TEXTS: IScreenTexts = {
  click: "Cliquez pour passer en plein écran",
  drag: "Glissez cette fenêtre sur l'écran voulu, puis cliquez pour passer en plein écran",
};

/** Ce qu'une sortie vers un écran et un multiview ont en commun. */
export interface IScreenWindow {
  readonly id: string;
  readonly label: string;
  /** L'écran demandé ; `null` : celui où le navigateur a ouvert la fenêtre. */
  readonly screen: IScreenInfo | null;
  /** La fenêtre a été ouverte SUR son écran (permission accordée, écran donné). */
  readonly placed: boolean;
  readonly state: ScreenState;
  readonly hint: ScreenHint;
  /** L'écran demandé a disparu (débranché) : une alarme pour la régie. */
  readonly lost: boolean;
  /** Ce que la lib a fait dans cette fenêtre — le même objet, tenu à jour. */
  readonly stats: Readonly<IScreenStats>;
  /**
   * Demande le plein écran sur l'écran de la sortie. À appeler dans un geste
   * de la personne ; sinon le navigateur refuse (faux), et la consigne reste.
   */
  fullscreen(): Promise<boolean>;
  /** Prévenu à chaque changement d'état (plein écran, écran perdu, son, fermeture). */
  on(listener: () => void): () => void;
  /** Ferme la fenêtre et rend tout ce qu'elle tenait. Sans effet si elle l'est déjà. */
  close(): void;
}

export interface IWindowOptions {
  readonly id: string;
  readonly label: string;
  readonly screen: IScreenInfo | null;
  /** Le navigateur place-t-il les fenêtres (permission accordée) ? */
  readonly placement: boolean;
  readonly texts: IScreenTexts;
  /** La fenêtre est fermée (par `close()` ou par la personne). */
  readonly onClosed: () => void;
}

/** Le dedans d'une fenêtre : ses cases. */
export interface IWindowCore extends IScreenWindow {
  /** Pose, remplace ou vide (`image` `null` : noir) la case `id`. */
  setTile(id: string, image: ScreenImage | null, label?: string): void;
  removeTile(id: string): void;
  readonly tiles: readonly string[];
  /** Par où passe l'image d'une case ; `null` : case vide ou absente. */
  via(id: string): IView["via"] | null;
  columns(n: number): void;
  tally(id: string, tally: ScreenTally): void;
  setLost(lost: boolean): void;
  notify(): void;
}

interface ICell {
  readonly box: HTMLElement;
  readonly caption: HTMLElement | null;
  view: IView | null;
}

/** `requestFullscreen({ screen })` (W3C Window Management §3.5) : absent de `lib.dom`. */
interface IScreenFullscreen {
  requestFullscreen(options?: {
    navigationUI?: "auto" | "hide" | "show";
    screen?: unknown;
  }): Promise<void>;
}

const TALLY_COLOR = { program: "#e02020", preview: "#20b040" } as const;

/**
 * Ouvre la fenêtre d'une sortie.
 *
 * @throws ScreenError `blocked` : le navigateur n'a pas ouvert la fenêtre
 */
export function openWindow(
  host: IScreensHost,
  options: IWindowOptions,
): IWindowCore {
  const { id, label, screen, texts } = options;
  const d = options.placement ? (screen?.detailed ?? null) : null;
  const features =
    d === null
      ? "popup,width=960,height=540"
      : `popup,left=${d.availLeft},top=${d.availTop},width=${d.availWidth},height=${d.availHeight}`;
  const win = host.open("", `nodefony-screen-${id}`, features);
  if (win === null)
    throw new ScreenError(
      "blocked",
      `écran « ${id} » : le navigateur n'a pas ouvert la fenêtre (bloqueur, ou pas de geste)`,
    );
  const doc = win.document;
  doc.title = label;
  doc.body.style.cssText = "margin:0;background:#000;overflow:hidden";
  const root = doc.createElement("div");
  root.style.cssText =
    "position:fixed;inset:0;display:grid;grid-auto-rows:1fr;gap:2px;grid-template-columns:1fr";
  const note = doc.createElement("div");
  note.style.cssText =
    "position:fixed;left:0;right:0;bottom:8%;text-align:center;font:600 20px system-ui,sans-serif;color:#fff;text-shadow:0 0 6px #000;pointer-events:none";
  doc.body.append(root, note);

  const stats: IScreenStats = { frames: 0, draws: 0, skipped: 0 };
  const cells = new Map<string, ICell>();
  const listeners = new Set<() => void>();
  let state: ScreenState = "open";
  let lost = false;

  const hint = (): "click" | "drag" | null =>
    state !== "open" ? null : d === null ? "drag" : "click";
  const notify = (): void => {
    for (const l of listeners) l();
  };
  const refresh = (): void => {
    const h = hint();
    note.textContent = h === null ? "" : texts[h];
    notify();
  };
  const goFullscreen = async (): Promise<boolean> => {
    if (state === "closed") return false;
    if (state === "fullscreen") return true;
    try {
      const el: IScreenFullscreen = doc.documentElement;
      await el.requestFullscreen(d === null ? undefined : { screen: d });
      return true;
    } catch {
      // Refusé (pas de geste dans cette fenêtre) : la consigne reste.
      return false;
    }
  };
  const onFullscreen = (): void => {
    if (state === "closed") return;
    state = doc.fullscreenElement === null ? "open" : "fullscreen";
    refresh();
  };
  const onClick = (): void => {
    void goFullscreen();
  };
  const drop = (cell: ICell): void => {
    cell.view?.stop();
    cell.view?.el.remove();
    cell.view = null;
  };
  const close = (): void => {
    if (state === "closed") return;
    state = "closed";
    win.removeEventListener("pagehide", close);
    doc.removeEventListener("fullscreenchange", onFullscreen);
    doc.removeEventListener("click", onClick);
    for (const cell of cells.values()) drop(cell);
    cells.clear();
    root.remove();
    note.remove();
    win.close();
    options.onClosed();
    notify();
    listeners.clear();
  };
  // La personne ferme la fenêtre : tout est rendu, comme par `close()`.
  win.addEventListener("pagehide", close);
  doc.addEventListener("fullscreenchange", onFullscreen);
  doc.addEventListener("click", onClick);
  note.textContent = texts[d === null ? "drag" : "click"];
  // Sans geste dans la fenêtre, le navigateur refuse le plus souvent : tenté
  // quand même (un seul clic peut ouvrir une fenêtre après un plein écran
  // sur un autre écran, §3.2.9).
  void goFullscreen();

  return {
    id,
    label,
    screen,
    placed: d !== null,
    stats,
    get state() {
      return state;
    },
    get hint() {
      return hint();
    },
    get lost() {
      return lost;
    },
    get tiles() {
      return [...cells.keys()];
    },
    fullscreen: goFullscreen,
    on(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close,
    setTile(tile, image, caption) {
      if (state === "closed")
        throw new ScreenError("closed", `écran « ${id} » : fermé`);
      let cell = cells.get(tile);
      if (cell === undefined) {
        const box = doc.createElement("div");
        box.style.cssText =
          "position:relative;overflow:hidden;background:#000;outline:0 solid transparent;outline-offset:-4px";
        let text: HTMLElement | null = null;
        if (caption !== undefined) {
          text = doc.createElement("div");
          text.style.cssText =
            "position:absolute;left:0;bottom:0;z-index:1;padding:2px 8px;font:600 14px system-ui,sans-serif;color:#fff;background:rgba(0,0,0,.6)";
          box.append(text);
        }
        root.append(box);
        cell = { box, caption: text, view: null };
        cells.set(tile, cell);
      }
      if (cell.caption !== null && caption !== undefined)
        cell.caption.textContent = caption;
      // La vue neuve d'abord : refusée, l'ancienne image reste.
      const view = image === null ? null : createView(win, image, stats);
      drop(cell);
      cell.view = view;
      if (view !== null) cell.box.prepend(view.el);
    },
    removeTile(tile) {
      const cell = cells.get(tile);
      if (cell === undefined) return;
      drop(cell);
      cell.box.remove();
      cells.delete(tile);
    },
    via(tile) {
      return cells.get(tile)?.view?.via ?? null;
    },
    columns(n) {
      root.style.gridTemplateColumns = `repeat(${Math.max(1, Math.round(n))},1fr)`;
    },
    tally(tile, tally) {
      const box = cells.get(tile)?.box;
      if (box === undefined) return;
      box.style.outlineWidth = tally === null ? "0" : "4px";
      box.style.outlineColor =
        tally === null ? "transparent" : TALLY_COLOR[tally];
    },
    setLost(on) {
      if (lost === on) return;
      lost = on;
      notify();
    },
    notify,
  };
}
