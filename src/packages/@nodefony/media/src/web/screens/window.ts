/**
 * La FENÊTRE d'une sortie vers un écran (ADR `0034-media-contrat.md`, D25,
 * étape 4) : une fenêtre du navigateur ouverte sur l'écran choisi, et dedans
 * la grille (`grid.ts`), la même brique qu'une page peut poser chez elle.
 * Une sortie simple a une case ; le multiview en a plusieurs — la même
 * fenêtre, composée UNE fois par le navigateur.
 *
 * Le placement : `window.open` lit `left` et `top` depuis l'origine commune
 * des écrans (W3C Window Management §3.2.8) ; sans la permission
 * « window-management » (§3.7), le navigateur ramène la fenêtre sur l'écran
 * courant (§3.8, §4). Le plein écran : `requestFullscreen({ screen })` est une
 * PRÉFÉRENCE (§3.5), et demande un geste de la personne (§4) — un clic dans
 * la fenêtre le donne partout. Un clic dans la RÉGIE ne vaut pas pour une
 * autre fenêtre : il lui est délégué (WICG Capability Delegation,
 * `postMessage(…, { delegate: "fullscreen" })`, Chromium). La fenêtre affiche
 * la consigne tant qu'elle n'est pas en plein écran.
 */
import { mountGrid } from "./grid";
import type { IGrid } from "./grid";
import { ScreenError } from "./types";
import type { IScreenInfo, IScreenStats, IScreensHost } from "./types";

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
  /** La fenêtre est sur son écran : il reste à cliquer. */
  readonly click: string;
  /** Le navigateur n'a pas pu la placer : à glisser d'abord. */
  readonly drag: string;
}

/** Les consignes françaises. */
export const SCREEN_TEXTS: IScreenTexts = {
  click: "Cliquez pour passer en plein écran",
  drag: "Glissez cette fenêtre sur l'écran voulu, puis cliquez pour passer en plein écran",
};

/** Ce qu'une sortie vers un écran et un multiview ont en commun. */
export interface IScreenWindow {
  /** Celui donné à l'ouverture. */
  readonly id: string;
  /** Le titre de la fenêtre. */
  readonly label: string;
  /** L'écran demandé ; `null` : celui où le navigateur a ouvert la fenêtre. */
  readonly screen: IScreenInfo | null;
  /** La fenêtre a été ouverte SUR son écran (permission accordée, écran donné). */
  readonly placed: boolean;
  /** Fenêtrée, plein écran ou fermée. */
  readonly state: ScreenState;
  /** La consigne affichée en ce moment. */
  readonly hint: ScreenHint;
  /** L'écran demandé a disparu (débranché) : une alarme pour la régie. */
  readonly lost: boolean;
  /** Ce que la lib a fait dans cette fenêtre — le même objet, tenu à jour. */
  readonly stats: Readonly<IScreenStats>;
  /**
   * Demande le plein écran sur l'écran de la sortie. À appeler dans un geste
   * de la personne, dans la page de la régie (le geste est délégué, Chromium)
   * ou dans la fenêtre ; sinon le navigateur refuse (faux), et la consigne
   * reste. L'ouverture d'une fenêtre consomme le geste : il en faut un autre.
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

/** Le dedans d'une fenêtre : sa grille. */
export interface IWindowCore extends IScreenWindow {
  /** Les cases de la fenêtre ; retirée avec elle. */
  readonly grid: IGrid;
  setLost(lost: boolean): void;
  notify(): void;
}

/** `requestFullscreen({ screen })` (W3C Window Management §3.5) : absent de `lib.dom`. */
interface IScreenFullscreen {
  requestFullscreen(options?: {
    navigationUI?: "auto" | "hide" | "show";
    screen?: unknown;
  }): Promise<void>;
}

/** `delegate` (WICG Capability Delegation) : absent de `lib.dom`. */
interface IDelegateOptions extends WindowPostMessageOptions {
  readonly delegate: "fullscreen";
}
/** Le message qui porte le geste de la régie à la fenêtre. */
const DELEGATED = "nodefony-screen-fullscreen";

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
  doc.body.style.cssText =
    "margin:0;height:100vh;background:#000;overflow:hidden";
  const stats: IScreenStats = { frames: 0, draws: 0, skipped: 0 };
  const grid = mountGrid(doc.body, { stats });
  const note = doc.createElement("div");
  note.style.cssText =
    "position:fixed;left:0;right:0;bottom:8%;text-align:center;font:600 20px system-ui,sans-serif;color:#fff;text-shadow:0 0 6px #000;pointer-events:none";
  doc.body.append(note);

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
  /** Une demande déléguée en attente de sa réponse. */
  let answer: ((ok: boolean | Promise<boolean>) => void) | null = null;
  const request = async (): Promise<boolean> => {
    if (state === "closed") return false;
    if (state === "fullscreen") return true;
    try {
      const el: IScreenFullscreen = doc.documentElement;
      await el.requestFullscreen(d === null ? undefined : { screen: d });
      // La promesse peut être tenue avant `fullscreenchange` : l'état d'abord.
      onFullscreen();
      return true;
    } catch {
      // Refusé (pas de geste dans cette fenêtre) : la consigne reste.
      return false;
    }
  };
  const onMessage = (e: MessageEvent<unknown>): void => {
    if (e.data !== DELEGATED || answer === null) return;
    const reply = answer;
    answer = null;
    reply(request());
  };
  const goFullscreen = (): Promise<boolean> => {
    if (state !== "open") return request();
    answer?.(false);
    const asked = new Promise<boolean>((resolve) => {
      answer = resolve;
    });
    try {
      const gesture: IDelegateOptions = {
        targetOrigin: win.origin,
        delegate: "fullscreen",
      };
      win.postMessage(DELEGATED, gesture);
    } catch {
      // Pas de geste à déléguer dans la régie : reste celui de la fenêtre.
      answer = null;
      return request();
    }
    return asked;
  };
  const onFullscreen = (): void => {
    if (state === "closed") return;
    const next = doc.fullscreenElement === null ? "open" : "fullscreen";
    if (next === state) return;
    state = next;
    refresh();
  };
  const onClick = (): void => {
    void request();
  };
  const close = (): void => {
    if (state === "closed") return;
    state = "closed";
    answer?.(false);
    answer = null;
    win.removeEventListener("pagehide", close);
    win.removeEventListener("message", onMessage);
    doc.removeEventListener("fullscreenchange", onFullscreen);
    doc.removeEventListener("click", onClick);
    grid.unmount();
    note.remove();
    win.close();
    options.onClosed();
    notify();
    listeners.clear();
  };
  // La personne ferme la fenêtre : tout est rendu, comme par `close()`.
  win.addEventListener("pagehide", close);
  win.addEventListener("message", onMessage);
  doc.addEventListener("fullscreenchange", onFullscreen);
  doc.addEventListener("click", onClick);
  note.textContent = texts[d === null ? "drag" : "click"];
  // Sans geste dans la fenêtre, le navigateur refuse le plus souvent : tenté
  // quand même (un seul clic peut ouvrir une fenêtre après un plein écran
  // sur un autre écran, §3.2.9).
  void request();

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
    grid,
    fullscreen: goFullscreen,
    on(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close,
    setLost(on) {
      if (lost === on) return;
      lost = on;
      notify();
    },
    notify,
  };
}
