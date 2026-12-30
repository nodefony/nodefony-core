/**
 * Le mélangeur d'images — son ÉTAT, sans une image (ADR `0034-media-contrat.md`,
 * D16, maquette `maquettes/regie-tv.html`). Isomorphe : ni DOM, ni horloge ;
 * chaque geste reçoit l'instant `now` (secondes, une horloge monotone au choix
 * de l'appelant : dans la console, le temps de régie, battu par la carte son —
 * ADR D18). Le compositeur,
 * qui fait les images, LIT cet état ; l'interface le pilote ; un serveur peut
 * le tenir pour des témoins ou une télécommande.
 *
 * Le vocabulaire d'une régie : la source à l'ANTENNE (`program`), la source
 * PRÊTE (`preview`) ; une transition les échange. Le levier (T-bar) se tire
 * d'un bout à l'autre ; arrivé au bout, PRÊT et ANTENNE s'échangent et le
 * levier reste où il est — la transition suivante se tire dans l'autre sens.
 */
import { layersRefusal } from "./layers";
import type { ILayer, LayersRefusal } from "./layers";
import { TRANSITIONS, validShares } from "./transitions";
import type { TransitionShares } from "./transitions";
import { afvGainIn, clamp01, shareIn, tallyIn } from "./view";

export {
  AFV_POINTS,
  afvDefault,
  afvGainAt,
  afvLead,
  afvGainIn,
  blackAt,
  positionAt,
  shareIn,
  tallyIn,
} from "./view";
export type { ISwitcherMotion, ISwitcherView } from "./view";

/** Une transition, par son nom : fondu enchaîné, passage par le noir, volet, ou l'une des siennes ({@link Switcher.define}). */
export type TransitionKind =
  "mix" | "dip" | "wipe" | (string & Record<never, never>);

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
  /** L'instant de la prise : celui de la coupe ; la FIN d'une transition (son départ + sa durée), pas l'instant où elle a été vue. */
  readonly at: number;
  readonly by: TransitionKind | "cut";
}

/** Un geste daté (ADR D18) : une coupe ou un AUTO. */
export type DatedGesture = "cut" | "auto";

/**
 * Un geste ARMÉ (ADR D18, « Les gestes datés ») : il partira seul, sur la
 * première image dont l'instant atteint `at` — un état distinct d'un AUTO
 * qui joue (rien n'est bloqué en attendant).
 */
export interface IArmed {
  /** Son nom : unique — armer un nom déjà armé le remplace, sans bruit. */
  readonly name: string;
  readonly gesture: DatedGesture;
  /** La source qui passera à l'antenne, fixée à l'armement : un autre PRÊT ne la change pas. */
  readonly to: string;
  /** L'instant où il part (s). */
  readonly at: number;
  /**
   * Calé sur sa FIN (la sortie calée : la transition finit sur la dernière
   * image d'un fichier) : l'instant où elle finit — une autre durée d'AUTO
   * déplace `at`, jamais `end`. NaN : calé sur son départ.
   */
  readonly end: number;
}

export interface IArmOptions {
  /** La source visée ; la PRÊTE de l'instant par défaut. */
  readonly to?: string;
  /** L'instant donné est la FIN du geste (la sortie calée), pas son départ. */
  readonly end?: boolean;
}

/**
 * Comment un geste armé finit : `fired` (parti), `disarmed` (annulé),
 * `overridden` (une coupe, un AUTO, le levier à la main avant l'échéance),
 * `void` (sans objet à l'échéance : sa source retirée ou déjà à l'antenne,
 * un AUTO déjà en cours).
 */
export type ArmedOutcome = "fired" | "disarmed" | "overridden" | "void";

export interface IArmedEnd {
  readonly armed: IArmed;
  readonly outcome: ArmedOutcome;
  /** L'instant : celui de l'image où il est parti (son retard : `at − armed.at`), ou de sa fin. */
  readonly at: number;
}

/** Gestes armés au plus (ADR D18) : au-delà, l'armement est refusé. */
export const ARMED_MAX = 8;

/**
 * Un instant à moins de tant (s) APRÈS celui d'une image est sur elle (ADR
 * D18) : un geste, l'image d'un fichier y tombent, pas sur la suivante. C'est
 * la finesse de l'horloge du son, pas une marge — un fichier programmé part à
 * l'échantillon le plus proche (½ échantillon : 10 µs à 48 kHz, 62 µs à
 * 8 kHz), et l'instant d'une image (`k / cadence`), celui d'un geste
 * (`fin − durée`) se calculent par des chemins différents.
 */
export const INSTANT_EPS = 1e-4;

/** Ce que l'état dit à un instant : de quoi peindre la régie sans rien recalculer. */
export interface ISwitcherState {
  readonly program: string | null;
  readonly preview: string | null;
  /** Les calques posés sur l'antenne, du dessous vers le dessus ; un tableau neuf à chaque changement. */
  readonly layers: readonly ILayer[];
  /** Avancement de la transition en cours, 0 … 1 (0 : aucune). */
  readonly position: number;
  /** Position du levier dans sa course, 0 (haut) … 1 (bas). */
  readonly lever: number;
  /** Le sens où le levier se tire : 1 vers le bas, −1 vers le haut. */
  readonly direction: 1 | -1;
  readonly transition: TransitionKind;
  /** Les parts de cette transition : de quoi calculer la part d'une source sans la connaître. */
  readonly shares: TransitionShares;
  readonly durationS: number;
  /** Un AUTO est en cours. */
  readonly auto: boolean;
  /**
   * L'AUTO en cours : la position d'où il est parti, et son instant (NaN
   * sans AUTO). Avec `durationS`, de quoi dire sa position à tout instant
   * sans attendre l'état suivant : {@link positionAt} (ADR D18, F7).
   */
  readonly autoFrom: number;
  readonly autoSince: number;
  /** Le fondu au noir de tout l'écran, 0 … 1. */
  readonly black: number;
  /** Le fondu au noir va vers le noir (vrai) ou en revient (faux). */
  readonly toBlack: boolean;
  /**
   * Le dernier départ du fondu au noir : sa valeur et son instant — arrivé,
   * il ne bouge plus. Avec `toBlack` et `durationS` : {@link blackAt}.
   */
  readonly blackFrom: number;
  readonly blackSince: number;
  /** Depuis quand la source à l'antenne y est (instant de la dernière prise). */
  readonly programSince: number;
  /**
   * Les gestes armés, par instant de départ. Un tableau neuf à chaque
   * changement de la file (armer, désarmer, partir), jamais à chaque image.
   */
  readonly armed: readonly IArmed[];
}

export class Switcher {
  #program: string | null = null;
  #preview: string | null = null;
  #layers: readonly ILayer[] = [];
  #position = 0;
  #direction: 1 | -1 = 1;
  /** AUTO : l'avancement au départ et son instant (NaN : aucun AUTO). */
  #autoFrom = 0;
  #autoSince = Number.NaN;
  #black = 0;
  #toBlack = false;
  #blackSince = 0;
  #blackFrom = 0;
  #since = 0;
  #transition: TransitionKind;
  #shares: TransitionShares;
  readonly #known = new Map(TRANSITIONS);
  #durationS: number;
  /** Les gestes armés, par départ : remplacée (jamais modifiée) à chaque changement. */
  #armed: readonly IArmed[] = [];
  readonly #sources = new Set<string>();
  readonly #changes = new Set<(s: ISwitcherState) => void>();
  readonly #takes = new Set<(t: ITake) => void>();
  readonly #ends = new Set<(e: IArmedEnd) => void>();

  constructor(options: ISwitcherOptions = {}) {
    this.#transition = options.transition ?? "mix";
    this.#shares = this.#sharesOf(this.#transition);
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
    // Un AUTO parti est une transition dès son instant, même à la position 0.
    if (involved && (this.#position > 0 || this.#autoOn())) this.#reset();
    if (this.#program === id) {
      this.#program = null;
      this.#since = now;
    }
    if (this.#preview === id) this.#preview = null;
    this.#unlay((l) => l.source === id);
    this.#drop((a) => a.to === id, "void", now);
    this.#emit();
  }

  get sources(): readonly string[] {
    return [...this.#sources];
  }

  // ── Les gestes ──────────────────────────────────────────────

  /** Met une source en PRÊT. Refusé pendant une transition, et pour la source à l'antenne. */
  setPreview(id: string): boolean {
    // Un AUTO parti est une transition dès son instant, même à la position 0.
    if (
      !this.#sources.has(id) ||
      id === this.#program ||
      this.#position > 0 ||
      this.#autoOn()
    )
      return false;
    if (this.#preview === id) return true;
    this.#preview = id;
    this.#emit();
    return true;
  }

  /**
   * Pose des calques sur l'antenne, du dessous vers le dessus ; la liste
   * REMPLACE la précédente, vide elle les retire tous. Ils restent quand PRÊT
   * ou l'antenne changent ; un calque part avec sa source, ou quand elle passe
   * plein écran s'il lui cède la place (`yields`). Une liste refusée ne
   * change rien, et sa raison est rendue ; acceptée : `null`.
   */
  setLayers(layers: readonly ILayer[]): LayersRefusal | null {
    const refusal = layersRefusal(
      layers,
      (id) => this.#sources.has(id),
      this.#program,
    );
    if (refusal !== null) return refusal;
    if (layers.length === 0 && this.#layers.length === 0) return null;
    this.#layers = [...layers];
    this.#emit();
    return null;
  }

  /**
   * CUT : PRÊT passe à l'antenne d'un coup, l'ancienne source va en PRÊT.
   * Pendant une transition, la termine aussitôt. Le levier ne bouge pas.
   */
  cut(now: number): boolean {
    if (this.#preview === null) return false;
    this.#override(now);
    this.#swap(now, "cut");
    return true;
  }

  /** CUT direct sur une source : PRÊT, puis CUT. */
  cutTo(id: string, now: number): boolean {
    if (id === this.#program || !this.#sources.has(id)) return false;
    this.#override(now);
    if (this.#position > 0 || this.#autoOn()) this.cut(now);
    return this.setPreview(id) && this.cut(now);
  }

  /** AUTO : la transition se joue seule, depuis où en est le levier, à la durée réglée. */
  auto(now: number): boolean {
    if (this.#autoOn() || this.#preview === null) return false;
    this.#override(now);
    this.#autoFrom = this.#position;
    this.#autoSince = now;
    this.#emit();
    return true;
  }

  /**
   * Le levier, tiré à la main, à `lever` (0 haut … 1 bas). Arrivé au bout de
   * sa course, la transition est prise ; ramené à son départ, elle est
   * abandonnée. Ignoré pendant un AUTO. Un levier qui ne déplace rien (saisi
   * au repos, relâché où il était) n'est pas un geste : rien n'est désarmé.
   */
  setLever(lever: number, now: number): void {
    if (this.#autoOn() || this.#preview === null) return;
    const l = clamp01(lever);
    const position = this.#direction === 1 ? l : 1 - l;
    if (position === this.#position) return;
    this.#override(now);
    this.#position = position;
    if (this.#position >= 1) this.#swap(now, this.#transition);
    else this.#emit();
  }

  /** FONDU AU NOIR : tout l'écran va au noir, ou en revient, à la durée réglée. */
  fadeToBlack(now: number): void {
    this.#settleBlack(now);
    this.#toBlack = !this.#toBlack;
    this.#blackFrom = this.#black;
    this.#blackSince = now;
    this.#emit();
  }

  /**
   * Ajoute une transition à soi. `RangeError` : un nom vide ou déjà pris, des
   * parts qui ne vont pas de `[0, 1, 0]` à `[1, 0, 1]`.
   */
  define(kind: string, shares: TransitionShares): void {
    if (kind === "" || kind === "cut" || this.#known.has(kind))
      throw new RangeError(`nom de transition pris : « ${kind} »`);
    if (!validShares(shares))
      throw new RangeError(`parts de transition invalides : « ${kind} »`);
    this.#known.set(kind, shares);
  }

  #sharesOf(kind: TransitionKind): TransitionShares {
    const shares = this.#known.get(kind);
    if (shares === undefined)
      throw new RangeError(`transition inconnue : « ${kind} »`);
    return shares;
  }

  /** La transition d'AUTO et du levier ; `RangeError` si elle est inconnue. */
  set transition(kind: TransitionKind) {
    if (kind === this.#transition) return;
    this.#shares = this.#sharesOf(kind);
    this.#transition = kind;
    this.#emit();
  }
  get transition(): TransitionKind {
    return this.#transition;
  }
  /** Les parts de la transition choisie. */
  get shares(): TransitionShares {
    return this.#shares;
  }

  /** Une autre durée : un geste calé sur sa fin part plus tôt ou plus tard, sa fin ne bouge pas. */
  set durationS(s: number) {
    this.#durationS = Switcher.#duration(s);
    if (this.#armed.some((a) => !Number.isNaN(a.end)))
      this.#armed = this.#armed.reduce<readonly IArmed[]>(
        (list, a) =>
          Switcher.#insert(
            list,
            Number.isNaN(a.end)
              ? a
              : { ...a, at: this.#startOf(a.gesture, a.end) },
          ),
        [],
      );
    this.#emit();
  }
  get durationS(): number {
    return this.#durationS;
  }

  /**
   * Fait avancer ce qui se joue seul (AUTO, fondu au noir) jusqu'à `now` :
   * à appeler à chaque image du compositeur. Rien ne change entre deux appels.
   * Le mouvement lui-même n'est PAS annoncé (ADR D18, F7, critère 7) : l'état
   * de son départ le dit à tout instant (`positionAt`, `blackAt`) ; seuls
   * sont annoncés un geste armé parti, la prise, le noir arrivé à son bout —
   * deux états par geste, jamais un par image.
   */
  tick(now: number): void {
    let changed = this.#tickBlack(now);
    // Les gestes armés échus partent ici : sur l'instant de CETTE image (la
    // coupe tombe entre deux images), un AUTO depuis son propre instant.
    const first = this.#armed.at(0);
    if (first !== undefined && first.at <= now + INSTANT_EPS)
      changed = this.#fire(now) || changed;
    if (this.#autoOn()) {
      const from = this.#autoFrom;
      const end = this.#autoSince + (1 - from) * this.#durationS;
      // La prise annonce l'état entier, fondu au noir compris ; datée de la
      // fin de la transition, pas de l'image qui l'a vue. Elle tombe sur
      // l'image de sa fin comme un geste sur celle de son instant.
      if (now + INSTANT_EPS >= end) return this.#swap(end, this.#transition);
      this.#position = clamp01(
        from + (now - this.#autoSince) / this.#durationS,
      );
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
  /** Les calques posés sur l'antenne, du dessous vers le dessus. */
  get layers(): readonly ILayer[] {
    return this.#layers;
  }
  /** Avancement de la transition en cours, 0 … 1. */
  get position(): number {
    return this.#position;
  }
  /** Le fondu au noir de l'écran, 0 … 1. */
  get black(): number {
    return this.#black;
  }
  /** L'instant de départ de l'AUTO en cours ; NaN sans AUTO. */
  get autoSince(): number {
    return this.#autoSince;
  }
  /**
   * Quelque chose avance seul : un AUTO, ou le noir pas encore à son bout.
   * Le compositeur redessine à chaque image tant que c'est vrai — aucun état
   * ne le lui dit plus pendant le mouvement.
   */
  get moving(): boolean {
    return this.#autoOn() || this.#black !== (this.#toBlack ? 1 : 0);
  }
  /** Une transition est en cours (levier entre ses bouts, ou AUTO). */
  get transitioning(): boolean {
    return this.#autoOn() || (this.#position > 0 && this.#position < 1);
  }

  // ── Les gestes datés (ADR D18) ──────────────────────────────

  /**
   * Arme `gesture` à l'instant `at` (sur l'horloge des gestes), vers `to`
   * (la PRÊTE de l'instant par défaut) ; `end` : `at` est la FIN du geste.
   * Il part sur la première image dont l'instant atteint son départ — même
   * dans le passé : à la prochaine image, son retard dit. Refusé (faux) :
   * instant non fini, aucune source visée, source inconnue ou déjà à
   * l'antenne, {@link ARMED_MAX} gestes déjà armés. Un nom déjà armé est
   * remplacé.
   */
  arm(
    name: string,
    gesture: DatedGesture,
    at: number,
    options: IArmOptions = {},
  ): boolean {
    const to = options.to ?? this.#preview;
    if (
      !Number.isFinite(at) ||
      to === null ||
      !this.#sources.has(to) ||
      to === this.#program
    )
      return false;
    const others = this.#armed.filter((a) => a.name !== name);
    if (others.length >= ARMED_MAX) return false;
    const end = options.end === true ? at : Number.NaN;
    this.#armed = Switcher.#insert(others, {
      name,
      gesture,
      to,
      at: Number.isNaN(end) ? at : this.#startOf(gesture, end),
      end,
    });
    this.#emit();
    return true;
  }

  /** Désarme le geste `name` (`null` : tous) ; faux s'il n'y en avait pas. */
  disarm(name: string | null, now: number): boolean {
    const n = this.#drop(
      (a) => name === null || a.name === name,
      "disarmed",
      now,
    );
    if (n > 0) this.#emit();
    return n > 0;
  }

  /** Les gestes armés, par départ. */
  get armed(): readonly IArmed[] {
    return this.#armed;
  }

  /**
   * L'horloge des gestes change d'origine (un mélangeur qui reçoit le temps
   * de régie après l'horloge du système) : tout instant gardé est décalé de
   * `ds` — une transition, un fondu au noir, un geste armé continuent là où
   * ils en étaient. Annoncé : les instants de l'état ont changé.
   */
  rebase(ds: number): void {
    if (!Number.isFinite(ds) || ds === 0) return;
    this.#autoSince += ds;
    this.#blackSince += ds;
    this.#since += ds;
    this.#armed = this.#armed.map((a) => ({
      ...a,
      at: a.at + ds,
      end: a.end + ds,
    }));
    this.#emit();
  }

  get state(): ISwitcherState {
    return {
      program: this.#program,
      preview: this.#preview,
      layers: this.#layers,
      position: this.#position,
      lever: this.#direction === 1 ? this.#position : 1 - this.#position,
      direction: this.#direction,
      transition: this.#transition,
      shares: this.#shares,
      durationS: this.#durationS,
      auto: this.#autoOn(),
      autoFrom: this.#autoFrom,
      autoSince: this.#autoSince,
      black: this.#black,
      toBlack: this.#toBlack,
      blackFrom: this.#blackFrom,
      blackSince: this.#blackSince,
      programSince: this.#since,
      armed: this.#armed,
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

  /** La fin de chaque geste armé (parti, désarmé, débordé, sans objet) ; rend de quoi se désabonner. */
  onArmedEnd(listener: (e: IArmedEnd) => void): () => void {
    this.#ends.add(listener);
    return () => this.#ends.delete(listener);
  }

  // ── Le dedans ───────────────────────────────────────────────

  #swap(now: number, by: TransitionKind | "cut"): void {
    const from = this.#program;
    this.#program = this.#preview;
    this.#unlay((l) => l.yields === true && l.source === this.#program);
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

  /** Retire les calques que `which` désigne. */
  #unlay(which: (l: ILayer) => boolean): void {
    if (this.#layers.some(which))
      this.#layers = this.#layers.filter((l) => !which(l));
  }

  #reset(): void {
    this.#position = 0;
    this.#autoSince = Number.NaN;
  }

  #autoOn(): boolean {
    return !Number.isNaN(this.#autoSince);
  }

  /** Le départ d'un geste calé sur sa fin : un AUTO dure ce qu'il dure, une coupe est instantanée. */
  #startOf(gesture: DatedGesture, end: number): number {
    return gesture === "auto" ? end - this.#durationS : end;
  }

  /** La file avec `a` à sa place (par départ ; à départ égal, après les autres). */
  static #insert(list: readonly IArmed[], a: IArmed): readonly IArmed[] {
    let i = list.length;
    while (i > 0 && (list.at(i - 1)?.at ?? -Infinity) > a.at) i--;
    return [...list.slice(0, i), a, ...list.slice(i)];
  }

  /** Retire les gestes armés que `which` désigne ; dit leur fin ; rend leur nombre. */
  #drop(
    which: (a: IArmed) => boolean,
    outcome: ArmedOutcome,
    now: number,
  ): number {
    if (this.#armed.length === 0) return 0;
    const gone = this.#armed.filter(which);
    if (gone.length === 0) return 0;
    this.#armed = this.#armed.filter((a) => !which(a));
    for (const a of gone) this.#ended(a, outcome, now);
    return gone.length;
  }

  /** Un geste à la main (coupe, AUTO, levier) : tout geste armé est débordé. */
  #override(now: number): void {
    this.#drop(() => true, "overridden", now);
  }

  #ended(armed: IArmed, outcome: ArmedOutcome, at: number): void {
    if (this.#ends.size === 0) return;
    const e: IArmedEnd = { armed, outcome, at };
    for (const l of this.#ends) l(e);
  }

  /**
   * Les gestes échus à `now` partent, dans l'ordre. Une coupe finit d'abord
   * la transition en cours (comme `cutTo`) ; un AUTO part de son instant
   * (`at`, pas celui de l'image : la position est juste dès la première),
   * ou est sans objet si une transition joue déjà. Rend vrai si l'état a
   * changé (l'appelant l'annonce).
   */
  #fire(now: number): boolean {
    let changed = false;
    for (
      let a = this.#armed.at(0);
      a !== undefined && a.at <= now + INSTANT_EPS;
      a = this.#armed.at(0)
    ) {
      this.#armed = this.#armed.slice(1);
      changed = true;
      let fired = false;
      if (a.gesture === "cut") {
        if ((this.#position > 0 || this.#autoOn()) && this.#preview !== null)
          this.#swap(now, "cut");
        if (a.to !== this.#program && this.#sources.has(a.to)) {
          this.#preview = a.to;
          this.#swap(now, "cut");
          fired = true;
        }
      } else if (
        !this.#autoOn() &&
        this.#position === 0 &&
        a.to !== this.#program &&
        this.#sources.has(a.to)
      ) {
        this.#preview = a.to;
        this.#autoFrom = 0;
        this.#autoSince = a.at;
        fired = true;
      }
      this.#ended(a, fired ? "fired" : "void", now);
    }
    return changed;
  }

  #settleBlack(now: number): void {
    const p = clamp01((now - this.#blackSince) / this.#durationS);
    // Arrivé : le bout exact (`moving`, l'annonce de l'arrivée le comparent).
    if (p >= 1) this.#black = this.#toBlack ? 1 : 0;
    else
      this.#black = this.#toBlack
        ? this.#blackFrom + (1 - this.#blackFrom) * p
        : this.#blackFrom * (1 - p);
  }

  /** Rend vrai si le noir vient d'ARRIVER à son bout (en route, rien à annoncer). */
  #tickBlack(now: number): boolean {
    const before = this.#black;
    this.#settleBlack(now);
    return this.#black !== before && this.#black === (this.#toBlack ? 1 : 0);
  }

  #emit(): void {
    if (this.#changes.size === 0) return;
    const s = this.state;
    for (const l of this.#changes) l(s);
  }
}
