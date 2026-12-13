/**
 * Le mélangeur d'images — son ÉTAT, sans une image (ADR `0034-media-contrat.md`,
 * D16, maquette `maquettes/regie-tv.html`). Isomorphe : ni DOM, ni horloge ;
 * chaque geste reçoit l'instant `now` (secondes, une horloge monotone au choix
 * de l'appelant : celle du contexte audio dans la console). Le compositeur,
 * qui fait les images, LIT cet état ; l'interface le pilote ; un serveur peut
 * le tenir pour des témoins ou une télécommande.
 *
 * Le vocabulaire d'une régie : la source à l'ANTENNE (`program`), la source
 * PRÊTE (`preview`) ; une transition les échange. Le levier (T-bar) se tire
 * d'un bout à l'autre ; arrivé au bout, PRÊT et ANTENNE s'échangent et le
 * levier reste où il est — la transition suivante se tire dans l'autre sens.
 */
import type { SourceKind } from "../model/types";

/** La transition : fondu enchaîné, passage par le noir, volet. */
export type TransitionKind = "mix" | "dip" | "wipe";

/** Le témoin d'une source : à l'antenne, prête, ou rien. */
export type Tally = "program" | "preview" | null;

export interface ISwitcherOptions {
  /** La transition d'AUTO et du levier ; `mix` par défaut. */
  readonly transition?: TransitionKind;
  /** Durée d'AUTO et du fondu au noir, en s ; 1 par défaut. */
  readonly durationS?: number;
}

/** Une prise d'antenne : ce qui est passé à l'antenne, et comment. */
export interface ITake {
  readonly from: string | null;
  readonly to: string | null;
  readonly at: number;
  readonly by: TransitionKind | "cut";
}

/** Ce que l'état dit à un instant : de quoi peindre la régie sans rien recalculer. */
export interface ISwitcherState {
  readonly program: string | null;
  readonly preview: string | null;
  /** Avancement de la transition en cours, 0 … 1 (0 : aucune). */
  readonly position: number;
  /** Position du levier dans sa course, 0 (haut) … 1 (bas). */
  readonly lever: number;
  /** Le sens où le levier se tire : 1 vers le bas, −1 vers le haut. */
  readonly direction: 1 | -1;
  readonly transition: TransitionKind;
  readonly durationS: number;
  /** Un AUTO est en cours. */
  readonly auto: boolean;
  /** Le fondu au noir de tout l'écran, 0 … 1. */
  readonly black: number;
  /** Le fondu au noir va vers le noir (vrai) ou en revient (faux). */
  readonly toBlack: boolean;
  /** Depuis quand la source à l'antenne y est (instant de la dernière prise). */
  readonly programSince: number;
}

/**
 * Le son suit-il l'image par défaut ? Oui pour une source `broadcast` (une
 * chaîne, un fichier : son image et son son vont ensemble) ; non pour une
 * voix (on entend tous ceux qui parlent, quelle que soit l'image) ni pour une
 * musique (le fond reste). Un défaut, jamais une règle : chaque tranche le
 * règle (ADR D16, revu le 2026-12-13).
 */
export const afvDefault = (kind: SourceKind | null): boolean =>
  kind === "broadcast";

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/**
 * Ce qu'il faut lire pour la part, le gain et le témoin d'une source : un
 * état reçu (`ISwitcherState`) comme le `Switcher` lui-même, qui le donne par
 * ses accesseurs — sans copier son état à chaque lecture (elles se font à
 * chaque image).
 */
export type ISwitcherView = Pick<
  ISwitcherState,
  "program" | "preview" | "position" | "transition" | "black"
>;

/**
 * La part d'une source dans l'image de l'antenne, 0 … 1, avant le fondu au
 * noir, lue dans un état. Fondu enchaîné et volet : 1 − p pour la sortante,
 * p pour l'entrante (le volet en surface) ; passage par le noir : la
 * sortante s'éteint sur la première moitié, l'entrante s'allume sur la
 * seconde. Une fonction de l'état seul : l'état qu'un compositeur renvoie
 * d'un autre fil se lit comme celui du `Switcher`.
 */
export function shareIn(s: ISwitcherView, id: string): number {
  const p = s.position;
  const out = id === s.program;
  const inc = id === s.preview && p > 0;
  if (!out && !inc) return 0;
  if (p === 0) return out ? 1 : 0;
  if (s.transition === "dip")
    return out ? clamp01(1 - 2 * p) : clamp01(2 * p - 1);
  return out ? 1 - p : p;
}

/**
 * Le gain du son d'une source qui suit l'image : sa part, à puissance
 * constante (deux sources sans rapport l'une avec l'autre gardent le même
 * niveau perçu au milieu d'un fondu : sin et cos, −3 dB chacune), puis le
 * fondu au noir.
 */
export function afvGainIn(s: ISwitcherView, id: string): number {
  return Math.sin((shareIn(s, id) * Math.PI) / 2) * (1 - s.black);
}

/** Le témoin : à l'antenne pour les DEUX sources d'une transition (les deux sont vues). */
export function tallyIn(s: ISwitcherView, id: string): Tally {
  if (id === s.program) return "program";
  if (id === s.preview) return s.position > 0 ? "program" : "preview";
  return null;
}

export class Switcher {
  #program: string | null = null;
  #preview: string | null = null;
  #position = 0;
  #direction: 1 | -1 = 1;
  /** AUTO : l'avancement au départ et son instant. */
  #auto: { readonly from: number; readonly at: number } | null = null;
  #black = 0;
  #toBlack = false;
  #blackAt = 0;
  #blackFrom = 0;
  #since = 0;
  #transition: TransitionKind;
  #durationS: number;
  readonly #sources = new Set<string>();
  readonly #changes = new Set<(s: ISwitcherState) => void>();
  readonly #takes = new Set<(t: ITake) => void>();

  constructor(options: ISwitcherOptions = {}) {
    this.#transition = options.transition ?? "mix";
    this.#durationS = Switcher.#duration(options.durationS ?? 1);
  }

  static #duration(s: number): number {
    if (!Number.isFinite(s) || s <= 0)
      throw new RangeError(`durée de transition invalide : ${String(s)}`);
    return s;
  }

  // ── Les sources ─────────────────────────────────────────────

  /** Une source entre au mélangeur. La première va à l'antenne, la seconde en PRÊT. */
  add(id: string, now: number): void {
    if (this.#sources.has(id)) return;
    this.#sources.add(id);
    if (this.#program === null && this.#preview !== id) {
      this.#program = id;
      this.#since = now;
    } else if (this.#preview === null && this.#program !== id)
      this.#preview = id;
    this.#emit();
  }

  /**
   * Une source quitte le mélangeur. À l'antenne : le noir la remplace (rien
   * ne monte tout seul) ; en PRÊT : PRÊT se vide. Une transition qui la
   * concerne s'arrête là.
   */
  remove(id: string, now: number): void {
    if (!this.#sources.delete(id)) return;
    const involved = this.#program === id || this.#preview === id;
    if (involved && this.#position > 0) this.#reset();
    if (this.#program === id) {
      this.#program = null;
      this.#since = now;
    }
    if (this.#preview === id) this.#preview = null;
    this.#emit();
  }

  get sources(): readonly string[] {
    return [...this.#sources];
  }

  // ── Les gestes ──────────────────────────────────────────────

  /** Met une source en PRÊT. Refusé pendant une transition, et pour la source à l'antenne. */
  setPreview(id: string): boolean {
    if (!this.#sources.has(id) || id === this.#program || this.#position > 0)
      return false;
    if (this.#preview === id) return true;
    this.#preview = id;
    this.#emit();
    return true;
  }

  /**
   * CUT : PRÊT passe à l'antenne d'un coup, l'ancienne source va en PRÊT.
   * Pendant une transition, la termine aussitôt. Le levier ne bouge pas.
   */
  cut(now: number): boolean {
    if (this.#preview === null) return false;
    this.#swap(now, "cut");
    return true;
  }

  /** CUT direct sur une source : PRÊT, puis CUT. */
  cutTo(id: string, now: number): boolean {
    if (id === this.#program) return false;
    if (this.#position > 0) this.cut(now);
    return this.setPreview(id) && this.cut(now);
  }

  /** AUTO : la transition se joue seule, depuis où en est le levier, à la durée réglée. */
  auto(now: number): boolean {
    if (this.#auto !== null || this.#preview === null) return false;
    this.#auto = { from: this.#position, at: now };
    this.#emit();
    return true;
  }

  /**
   * Le levier, tiré à la main, à `lever` (0 haut … 1 bas). Arrivé au bout de
   * sa course, la transition est prise ; ramené à son départ, elle est
   * abandonnée. Ignoré pendant un AUTO.
   */
  setLever(lever: number, now: number): void {
    if (this.#auto !== null || this.#preview === null) return;
    const l = clamp01(lever);
    this.#position = this.#direction === 1 ? l : 1 - l;
    if (this.#position >= 1) this.#swap(now, this.#transition);
    else this.#emit();
  }

  /** FONDU AU NOIR : tout l'écran va au noir, ou en revient, à la durée réglée. */
  fadeToBlack(now: number): void {
    this.#settleBlack(now);
    this.#toBlack = !this.#toBlack;
    this.#blackFrom = this.#black;
    this.#blackAt = now;
    this.#emit();
  }

  set transition(kind: TransitionKind) {
    if (kind === this.#transition) return;
    this.#transition = kind;
    this.#emit();
  }
  get transition(): TransitionKind {
    return this.#transition;
  }

  set durationS(s: number) {
    this.#durationS = Switcher.#duration(s);
    this.#emit();
  }
  get durationS(): number {
    return this.#durationS;
  }

  /**
   * Fait avancer ce qui se joue seul (AUTO, fondu au noir) jusqu'à `now` :
   * à appeler à chaque image du compositeur. Rien ne change entre deux appels.
   */
  tick(now: number): void {
    let changed = this.#tickBlack(now);
    if (this.#auto !== null) {
      const p = clamp01(
        this.#auto.from + (now - this.#auto.at) / this.#durationS,
      );
      // La prise annonce l'état entier, fondu au noir compris.
      if (p >= 1) return this.#swap(now, this.#transition);
      this.#position = p;
      changed = true;
    }
    if (changed) this.#emit();
  }

  // ── La lecture ──────────────────────────────────────────────

  get program(): string | null {
    return this.#program;
  }
  get preview(): string | null {
    return this.#preview;
  }
  /** Avancement de la transition en cours, 0 … 1. */
  get position(): number {
    return this.#position;
  }
  /** Le fondu au noir de l'écran, 0 … 1. */
  get black(): number {
    return this.#black;
  }
  /** Une transition est en cours (levier entre ses bouts, ou AUTO). */
  get transitioning(): boolean {
    return this.#position > 0 && this.#position < 1;
  }

  get state(): ISwitcherState {
    return {
      program: this.#program,
      preview: this.#preview,
      position: this.#position,
      lever: this.#direction === 1 ? this.#position : 1 - this.#position,
      direction: this.#direction,
      transition: this.#transition,
      durationS: this.#durationS,
      auto: this.#auto !== null,
      black: this.#black,
      toBlack: this.#toBlack,
      programSince: this.#since,
    };
  }

  /** La part d'une source dans l'image de l'antenne : {@link shareIn}. */
  share(id: string): number {
    return shareIn(this, id);
  }

  /** Le gain du son qui suit l'image : {@link afvGainIn}. */
  afvGain(id: string): number {
    return afvGainIn(this, id);
  }

  /** Le témoin : {@link tallyIn}. */
  tally(id: string): Tally {
    return tallyIn(this, id);
  }

  // ── Les abonnements ─────────────────────────────────────────

  /** Chaque changement d'état ; rend de quoi se désabonner. */
  onChange(listener: (s: ISwitcherState) => void): () => void {
    this.#changes.add(listener);
    return () => this.#changes.delete(listener);
  }

  /** Chaque prise d'antenne ; rend de quoi se désabonner. */
  onTake(listener: (t: ITake) => void): () => void {
    this.#takes.add(listener);
    return () => this.#takes.delete(listener);
  }

  // ── Le dedans ───────────────────────────────────────────────

  #swap(now: number, by: TransitionKind | "cut"): void {
    const from = this.#program;
    this.#program = this.#preview;
    this.#preview = from !== null && this.#sources.has(from) ? from : null;
    // Une transition finit le levier au bout de sa course : il y reste, le
    // sens s'inverse. Un CUT ne bouge pas le levier : la course suivante
    // repart du même bout.
    if (by !== "cut") this.#direction = this.#direction === 1 ? -1 : 1;
    this.#reset();
    this.#since = now;
    this.#emit();
    const take: ITake = { from, to: this.#program, at: now, by };
    for (const l of this.#takes) l(take);
  }

  #reset(): void {
    this.#position = 0;
    this.#auto = null;
  }

  #settleBlack(now: number): void {
    const p = clamp01((now - this.#blackAt) / this.#durationS);
    this.#black = this.#toBlack
      ? this.#blackFrom + (1 - this.#blackFrom) * p
      : this.#blackFrom * (1 - p);
  }

  /** Rend vrai si le noir a bougé. */
  #tickBlack(now: number): boolean {
    const before = this.#black;
    this.#settleBlack(now);
    return this.#black !== before;
  }

  #emit(): void {
    if (this.#changes.size === 0) return;
    const s = this.state;
    for (const l of this.#changes) l(s);
  }
}
