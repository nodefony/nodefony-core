/**
 * Ctrl+F dans l'invite vide (#1059, D3) : le filtre du journal en bande,
 * appliqué à chaque touche — le journal de l'onglet se réduit pendant qu'on
 * tape. Entrée garde le filtre, Échap rend celui d'avant.
 *
 * Même grammaire que `&` dans l'invite (`devLogFilter.ts#parseLogFilter`) :
 * la bande n'est qu'une autre façon de la taper.
 *
 * Pur : ni terminal, ni horloge. `DevTerminal` lui prête l'onglet filtré.
 */
import {
  fitToWidth,
  visibleWidth,
  withoutLastGrapheme,
} from "../../runtime/textWidth";
import type { IDevBand } from "./devBand";
import type { IRegion } from "./devLayout";
import { LOG_FILTER_MAX } from "./devLogFilter";
import type { InputEvent } from "./inputDecoder";
import type { ScreenCharset } from "./startupScreen";

/** Ce que la bande demande à l'onglet. */
export interface ILogFilterBandHooks {
  /**
   * Applique le filtre tapé à l'onglet affiché.
   *
   * @param term - le filtre, sans `&` ; vide = aucun filtre.
   * @returns l'erreur de lecture à montrer, `null` s'il est appliqué.
   */
  apply(term: string): string | null;
  /** Le compte à montrer (`8/775`), vide sans filtre. */
  count(): string;
  /**
   * Referme la bande.
   *
   * @param keep - `true` (Entrée) garde le filtre en place ; `false` (Échap)
   *   rend le filtre d'avant l'ouverture.
   */
  close(keep: boolean): void;
}

/**
 * La bande du filtre ouverte. La frappe écrit le filtre et l'applique ;
 * Entrée le garde ; Échap, Ctrl+C ou Ctrl+G rendent celui d'avant ; PgUp et
 * PgDn défilent le journal filtré.
 */
export class LogFilterBand implements IDevBand {
  #term: string;
  #error: string | null = null;

  /**
   * @param paint - couleur et jeu de caractères de l'écran.
   * @param hooks - l'onglet filtré.
   * @param term - le filtre déjà posé, que la frappe prolonge.
   */
  constructor(
    readonly paint: {
      readonly color: boolean;
      readonly charset: ScreenCharset;
    },
    readonly hooks: ILogFilterBandHooks,
    term = "",
  ) {
    this.#term = term;
  }

  /** Le filtre tapé. */
  get term(): string {
    return this.#term;
  }

  height(width: number): number {
    void width;
    return 2;
  }

  render(region: IRegion): readonly string[] {
    const width = region.width;
    const ascii = this.paint.charset === "ascii";
    const ellipsis = ascii ? "~" : "…";
    const paint = (code: string, text: string): string =>
      this.paint.color ? `\x1b[${code}m${text}\x1b[0m` : text;
    const rule = ascii ? "-" : "─";
    const head = `${rule}${rule} Ctrl+F filtre · mot -mot /regex/ · Entrée garder · Échap annuler `;
    const count = this.#error === null ? this.hooks.count() : "";
    const input = `  & ${this.#term}${ascii ? "_" : "▏"}`;
    const foot =
      this.#error !== null
        ? `${input}  ${paint("31", this.#error)}`
        : count === ""
          ? input
          : `${input}  ${paint("2", count)}`;
    const out = [
      paint(
        "2",
        fitToWidth(
          head + rule.repeat(Math.max(0, width - visibleWidth(head))),
          width,
          ellipsis,
        ),
      ),
      fitToWidth(foot, width, ellipsis),
    ];
    return out.slice(0, region.height);
  }

  handle(event: InputEvent): boolean {
    if (event.kind === "text" || event.kind === "paste") {
      // Le filtre tient sur une ligne : un collage n'en garde que la première.
      const text = event.text.split(/\r?\n/, 1)[0] ?? "";
      this.#set((this.#term + text).slice(0, LOG_FILTER_MAX));
      return true;
    }
    // La molette et la souris restent au journal : on lit ce qu'on filtre.
    if (event.kind === "wheel" || event.kind === "mouse") return false;
    if (event.kind !== "key") return false;
    const { key, ctrl, alt } = event;
    if (alt) return false;
    if (ctrl) {
      if (key === "c" || key === "g") {
        this.hooks.close(false);
        return true;
      }
      if (key === "u") {
        this.#set("");
        return true;
      }
      return true;
    }
    if (key === "escape") {
      this.hooks.close(false);
      return true;
    }
    if (key === "enter") {
      // Un filtre illisible ne se garde pas : la bande reste, l'erreur dite.
      if (this.#error === null) this.hooks.close(true);
      return true;
    }
    if (key === "backspace") {
      this.#set(withoutLastGrapheme(this.#term));
      return true;
    }
    if (key === "space") {
      this.#set((this.#term + " ").slice(0, LOG_FILTER_MAX));
      return true;
    }
    // PgUp/PgDn, ↑↓, Début/Fin : le défilement du journal filtré.
    return !(
      key === "pageup" ||
      key === "pagedown" ||
      key === "up" ||
      key === "down" ||
      key === "home" ||
      key === "end"
    );
  }

  /** Change le filtre tapé et l'applique ; une expression inachevée attend. */
  #set(term: string): void {
    if (term === this.#term && this.#error === null) return;
    this.#term = term;
    this.#error = this.hooks.apply(term);
  }
}
