/**
 * Le cœur du mélangeur d'images : l'état (`Switcher`, `media/switcher`), les
 * dernières images des sources, et QUAND faire une image de sortie. Il tourne
 * dans un Worker ou sur place ; le rendu (`gl.ts`), l'horloge et le minuteur
 * lui sont donnés — d'où des essais sans navigateur.
 *
 * Quand une image de sortie :
 * - la source à l'antenne MÈNE : chaque image nouvelle d'elle en fait une,
 *   datée de l'instant où elle a été vue — l'accord avec le son de la prise
 *   est celui de la source, comme une prise faite sur elle seule ;
 * - l'horloge du mélangeur mène pendant une transition et un fondu au noir
 *   (leurs étapes, une par période), et quand la source à l'antenne ne donne
 *   plus d'image (un canvas immobile, une source figée, le noir) — datée de
 *   l'instant du tic.
 * Rien ne bouge : aucune image (l'enregistreur tient la dernière).
 *
 * Une image donnée D'AVANCE (un fichier connaît les siennes : `frame` avec
 * une date à venir, ADR D18) est GARDÉE jusqu'à son instant, puis traitée
 * comme si elle arrivait à cet instant — par le même minuteur que les tics.
 * Avec son instant exact sur le temps de régie (`when`, des échantillons du
 * son), sa case est celle des gestes : la première dont l'instant l'atteint
 * ({@link INSTANT_EPS}). L'image d'une case ne dépend alors ni du trajet
 * d'un message ni du retard d'un minuteur : un fichier parti sur une case
 * montre son image n à la case n, une transition calée sur sa fin finit sur
 * sa dernière image. Une image vue maintenant retire celles gardées pour le
 * même instant du son ou avant — toutes, si elle n'en porte pas (l'horloge
 * de la source a changé : pause, saut).
 *
 * Au plus UNE sortie par case d'une grille à la cadence, calée sur la source
 * qui mène (sa première image en ouvre une) : une source à 30, 50 ou 60
 * images/s sort à la cadence, sa gigue ne double ni ne saute une image (case
 * = instant arrondi), et un tic qui suit de près une image de la source
 * attend la case suivante.
 *
 * Images gardées : la dernière de la source à l'antenne et de l'entrante
 * d'une transition, envoyées au GPU au dessin puis fermées. Celle d'une
 * autre source (la PRÊTE hors transition comprise : elle n'est pas dans
 * l'image) part au GPU dès l'arrivée — sa texture reste fraîche — et est
 * fermée aussitôt : une `VideoFrame` tient un tampon de son décodeur. La
 * page n'en envoie qu'une par seconde.
 *
 * Le PASSAGE DIRECT : l'antenne n'est qu'une source, sans transition ni
 * noir, et son image a la taille de la sortie — la sortie EST son image (une
 * nouvelle `VideoFrame` sur les mêmes points : ni dessin, ni relecture du
 * GPU, ni copie). Le cas courant ne coûte rien ; le GPU ne sert qu'aux
 * transitions, au noir, aux sources d'une autre taille, et au canvas de la
 * page qui MONTRE l'antenne (`shown`). L'image reste gardée (sa texture
 * n'est pas envoyée) : une transition qui part d'elle l'enverra au GPU. Sortie
 * de l'antenne, elle tient jusqu'à l'image suivante de sa source.
 *
 * Une coupe attend l'image FRAÎCHE de la nouvelle source (au plus
 * {@link STALL_PERIODS} périodes) : sa texture peut dater d'une seconde, et
 * la montrer serait un retour en arrière visible. Une source qui n'a jamais
 * donné d'image, ou qui n'en donne plus, est dessinée tout de suite.
 *
 * Le SECOURS (ADR D16) : le cœur voit arriver chaque image de chaque source —
 * il tient le `Watchdog` (`media/switcher`) des sources surveillées (une
 * vidéo, une piste ; pas un canvas, immobile sans défaut) et dit quand l'une
 * est figée, ou revient. Aucune mesure de plus : l'arrivée des images suffit.
 *
 * L'écran PRÊT (`preview`) : un second rendu, que le cœur nourrit des images
 * de la source PRÊTE — la seule qu'il montre ; il la dessine à chaque image
 * d'elle (la page l'envoie alors à pleine cadence). Le rendu principal n'en
 * reçoit qu'une par seconde (sa texture reste fraîche pour une transition).
 */
import type { ILayer } from "../../switcher/layers";
import { validShares } from "../../switcher/transitions";
import type { ITransitionSpec } from "../../switcher/transitions";
import { INSTANT_EPS, Switcher } from "../../switcher/switcher";
import type {
  DatedGesture,
  IArmOptions,
  IArmedEnd,
  ISwitcherState,
  ITake,
  TransitionKind,
} from "../../switcher/switcher";
import { onAir, sceneOf, shows } from "../../switcher/view";
import type { IDraw } from "./gl";
import { Watchdog } from "../../switcher/watchdog";
import type { Fault } from "../../switcher/watchdog";

/** Ce que le cœur sait d'une image : sa taille affichée ; il la ferme. */
export interface ICoreImage {
  readonly displayWidth: number;
  readonly displayHeight: number;
  close(): void;
}

/**
 * Le rendu, vu du cœur. `draw` reçoit un objet que le cœur RÉUTILISE d'un
 * dessin à l'autre (aucune allocation par image) : à lire, jamais à garder.
 */
export interface ICoreRenderer<F extends ICoreImage> {
  /** La taille de la sortie. */
  readonly width: number;
  readonly height: number;
  /** Un canvas de la page montre l'antenne : toute sortie y est dessinée. */
  readonly shown: boolean;
  upload(id: string, image: F, width: number, height: number): void;
  forget(id: string): void;
  /** Voir `IRenderer.define`. */
  define(kind: string, blend: string): string | null;
  draw(d: IDraw): void;
}

/**
 * L'écran PRÊT, vu du cœur : un rendu à part, qui ne montre qu'une source.
 * `upload` ne ferme pas l'image (le cœur s'en charge).
 */
export interface ICorePreview<F extends ICoreImage> {
  upload(id: string, image: F, width: number, height: number): void;
  /** Montre la texture de `id` (noir sans texture, ou `null`), ou les calques de cette composition. */
  show(id: string | null, scene: readonly ILayer[]): void;
  forget(id: string): void;
}

/** Un geste de la régie, tel qu'il passe d'un fil à l'autre. */
export type MixerGesture =
  | { readonly g: "cut" }
  | { readonly g: "cutTo"; readonly id: string }
  | { readonly g: "auto" }
  | { readonly g: "lever"; readonly lever: number }
  | { readonly g: "ftb" }
  | { readonly g: "preview"; readonly id: string }
  | { readonly g: "layers"; readonly layers: readonly ILayer[] }
  /** Une composition, posée ou remplacée ; `null` : retirée. */
  | {
      readonly g: "compose";
      readonly id: string;
      readonly layers: readonly ILayer[] | null;
    }
  | { readonly g: "transition"; readonly kind: TransitionKind }
  /** Durée d'AUTO et du fondu au noir, en secondes. */
  | { readonly g: "duration"; readonly s: number }
  /** Un geste daté (ADR D18) : `at` en secondes de régie ; refusé sans régie (`clock`). */
  | {
      readonly g: "arm";
      readonly name: string;
      readonly gesture: DatedGesture;
      /** L'instant du geste, en secondes de régie. */
      readonly atS: number;
      readonly options: IArmOptions;
    }
  /** Désarme le geste `name` (`null` : tous). */
  | { readonly g: "disarm"; readonly name: string | null };

export interface IMixerCoreOptions {
  /** Cadence de la sortie, images/s ; 25 par défaut. */
  readonly rate?: number;
  readonly transition?: TransitionKind;
  readonly durationS?: number;
  /** Une source surveillée sans image depuis tant de s : figée ; 2 par défaut (`Watchdog`). */
  readonly stallS?: number;
}

export interface IMixerCoreHost<F extends ICoreImage> {
  readonly renderer: ICoreRenderer<F>;
  /** L'horloge, en ms (la même que la date des images). */
  now(): number;
  /** Rappelle `fn` dans `ms` ; rend une poignée (un nombre, rien à allouer par tic). */
  later(fn: () => void, ms: number): number;
  cancel(handle: number): void;
  /**
   * L'image de sortie, datée `at` (ms) : le dessin fait, ou `direct` — l'image
   * d'une source qui EST la sortie (passage direct), à reprendre sans la
   * garder (le cœur la ferme).
   */
  output(at: number, direct: F | null, repeat?: boolean): void;
  /**
   * Quelqu'un lit la sortie : chaque case sans image neuve est comblée — la
   * dernière répétée (`output` avec `repeat` : `direct`, l'image de la source
   * en passage direct, sinon l'hôte ressort sa dernière sortie). Une antenne
   * sort sa cadence quoi qu'il arrive (ADR D18 : image répétée, comme un
   * synchroniseur d'images). Absent : faux.
   */
  readonly wanted?: boolean;
  /** L'état a changé. */
  state(s: ISwitcherState): void;
  /** Une prise d'antenne. */
  take(t: ITake): void;
  /** La fin d'un geste armé (parti, désarmé, débordé, sans objet). Absent : non dite. */
  armed?(e: IArmedEnd): void;
  /** Une source surveillée entre en défaut (`stalled`), ou en sort (`null`). */
  fault(id: string, fault: Fault): void;
}

/**
 * Le frame sync d'une source (ADR D18, « La voir ») : ce que le cœur a fait
 * de ses images depuis son entrée.
 */
export interface IMixerSourceStats {
  /** Images reçues. */
  readonly received: number;
  /** Images remplacées par la suivante avant d'être vues (la source va plus vite que la grille). */
  readonly unseen: number;
  /** Cases de l'antenne comblées par la dernière image, elle à l'antenne (la source va moins vite). */
  readonly repeated: number;
}

/** Ce que le cœur a fait depuis son départ. */
export interface IMixerCoreStats {
  /** Images reçues, par source. */
  readonly received: Readonly<Record<string, number>>;
  /** Le frame sync de chaque source présente. */
  readonly sources: Readonly<Record<string, IMixerSourceStats>>;
  /** Images fermées sans être vues : remplacées avant le dessin, ou arrivées le cœur arrêté. */
  readonly unseen: number;
  /** Images de sources hors écran envoyées au GPU pour garder leur texture fraîche. */
  readonly warmed: number;
  /** Sorties en passage direct (ni dessin, ni relecture). */
  readonly direct: number;
  /** Sorties menées par une source, par l'horloge. */
  readonly led: number;
  /** Sorties menées par l'horloge du mélangeur. */
  readonly ticked: number;
  /** Tics en retard de plus d'une demi-période. */
  readonly lateTicks: number;
  /** Battu par le temps de régie : cases sautées (le son a gagné du temps, ou un tic très en retard). */
  readonly skipped: number;
  /** Battu par le temps de régie : tics tenus (le son a perdu du temps, l'image l'attend). */
  readonly held: number;
  /** Cases comblées par la dernière image (aucune image neuve), sortie lue. */
  readonly repeated: number;
}

export interface IMixerCore<F extends ICoreImage> {
  /** `watched` : surveillée par le secours (une vidéo, une piste) ; vrai par défaut. */
  add(id: string, watched?: boolean): void;
  remove(id: string): void;
  /**
   * Une image d'une source, vue à `at` (ms). Le cœur la ferme. `when` donné
   * (une source qui date ses images d'avance, un fichier) : son instant
   * exact sur le temps de régie (s), NaN si elle n'en a pas — alors une date
   * `at` à venir est GARDÉE jusque-là ({@link AHEAD} au plus par source).
   * Sans `when` : une image vue maintenant — une date à plus de
   * {@link FUTURE_MS} dans l'avenir n'est pas de l'horloge du cœur, l'image
   * est datée de `seen` (l'instant où le cœur la reçoit ; absent : lu sur
   * son horloge).
   */
  frame(id: string, image: F, at: number, when?: number, seen?: number): void;
  gesture(g: MixerGesture): boolean;
  /** Ajoute une transition ; `null`, ou la raison du refus (rien n'est ajouté). */
  define(kind: string, spec: ITransitionSpec): string | null;
  /** L'écran PRÊT branché, ou débranché (`null`). */
  preview(screen: ICorePreview<F> | null): void;
  /** Le défaut d'une source (`null` : aucun, ou non surveillée). */
  fault(id: string): Fault;
  /**
   * La droite du temps de régie (ADR D18, `createRegie` de `web/clock`) :
   * `régie(t) = regieS + (t − at) / 1000 × rate`, `at` sur l'horloge du cœur
   * (ms). Les tics tombent alors sur les cases de la régie (`k / cadence`),
   * et une transition se calcule à l'instant de sa case. `at` NaN : l'horloge
   * du cœur seule, comme sans régie.
   *
   * L'état (`Switcher`) vit alors sur le temps de régie : l'instant d'une
   * transition, d'une prise, d'un geste armé sont des secondes de régie (sans
   * régie : les secondes de l'horloge du cœur). Au changement d'horloge, ce
   * qui joue continue là où il en était (`Switcher.rebase`).
   */
  clock(at: number, regieS: number, rate: number): void;
  /**
   * Un lecteur arrive (un enregistreur qu'on lance) : la prochaine case
   * ressort l'image tenue — en passage direct, la poignée de la source, sans
   * dessin. Sans cela, une antenne immobile (la mire, un écran fixe) ne
   * sortait plus rien et la prise restait sans image jusqu'au changement
   * suivant.
   */
  renew(): void;
  readonly state: ISwitcherState;
  /** Images de sortie faites. */
  readonly outputs: number;
  readonly stats: IMixerCoreStats;
  stop(): void;
}

interface ISlot<F> {
  pending: F | null;
  /** `pending` est déjà sorti en passage direct (gardée pour sa texture). */
  out: boolean;
  /** Instant de la dernière image reçue (ms), `-Infinity` : aucune. */
  lastAt: number;
  /** Images reçues. */
  received: number;
  /** Images remplacées avant d'être vues. */
  unseen: number;
  /** Cases comblées par sa dernière image, elle à l'antenne. */
  repeated: number;
  /** Dernier envoi au rendu principal d'une image hors de l'antenne (ms). */
  warmAt: number;
  /** Les images données d'avance, par date : l'image, sa date (ms), son instant de régie (s ; NaN : la date seule). */
  readonly qf: F[];
  readonly qa: number[];
  readonly qw: number[];
}

/**
 * Une image VUE maintenant, datée à plus de tant de ms dans l'avenir : sa
 * date n'est pas sur l'horloge du cœur (la borne de `SANE_CLOCK_MS`,
 * `engine/frames` : dix fois le saut qu'un datage régulier absorbe, 100 ms,
 * et la moitié du délai du secours). Admise telle quelle, elle gelait la
 * sortie sans défaut jusqu'à cette date — aucune sortie ne recule
 * (`lastOut`), le secours la croit fraîche : mesuré sous Safari 27.2 le
 * 2026-12-22, l'image d'un flux datée de l'horloge de la machine, 8 jours
 * trop loin.
 */
export const FUTURE_MS = 1000;

/** Images gardées d'avance par source au plus : au-delà, la plus ancienne cède. */
export const AHEAD = 4;

/**
 * Une source hors de l'antenne envoie une image au rendu principal par tant
 * de ms au plus (la PRÊTE, montrée à pleine cadence sur l'écran PRÊT,
 * comprise) : sa texture reste fraîche, sans 25 envois par seconde.
 */
const WARM_MS = 1000;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * Au-delà de tant de périodes sans image, la source à l'antenne ne mène plus :
 * l'horloge du mélangeur prend le relais.
 */
const STALL_PERIODS = 2.5;

/** Un tic tenu (le son a perdu du temps) au plus tant de ms : au-delà, la grille de régie repart. */
const HOLD_MAX_MS = 1000;

export function createMixerCore<F extends ICoreImage>(
  host: IMixerCoreHost<F>,
  options: IMixerCoreOptions = {},
): IMixerCore<F> {
  const rate = options.rate ?? 25;
  if (!Number.isFinite(rate) || rate <= 0)
    throw new RangeError(`cadence invalide : ${String(rate)}`);
  const period = 1000 / rate;
  const sw = new Switcher(options);
  const slots = new Map<string, ISlot<F>>();
  const watchdog = new Watchdog(options);
  /** Le dernier défaut dit de chaque source surveillée. */
  const faults = new Map<string, Fault>();
  let screen: ICorePreview<F> | null = null;
  let shownPreview: string | null = null;
  /** L'écran PRÊT montre une composition, dont une image est arrivée : redessiné au tic, une fois pour toutes. */
  let screenStale = false;
  let laid: readonly ILayer[] = [];
  let staged = laid;
  let shownScene = laid;
  let dirty = true;
  let lastOut = -Infinity;
  /** La grille des sorties : son origine (ms) et la dernière case servie. */
  let origin = NaN;
  let lastCell = -1;
  /** La source qui a mené la dernière sortie. */
  let leader: string | null = null;
  let unseen = 0;
  let warmed = 0;
  let direct = 0;
  let led = 0;
  let ticked = 0;
  let lateTicks = 0;
  let outputs = 0;
  let stopped = false;
  let next = host.now();
  let timer = -1;
  // La droite du temps de régie (`clock`) ; NaN : sans régie.
  let lineAt = Number.NaN;
  let lineS = 0;
  let lineRate = 1;
  /** La dernière case de régie servie par un tic. */
  let cellK = -Infinity;
  /** L'instant donné à l'état au dernier tic (s) : la case en cours. */
  let caseS = -Infinity;
  /** Dans `sw.tick` : une prise y est celle d'un geste daté ou d'un AUTO. */
  let ticking = false;
  let skipped = 0;
  let held = 0;
  let repeated = 0;
  /** Le dessin, réutilisé (voir `ICoreRenderer`). */
  const scene: Mutable<IDraw> = {
    a: null,
    b: null,
    kind: "mix",
    position: 0,
    black: 0,
    sceneA: laid,
    sceneB: laid,
    layers: laid,
  };

  /** Des calques retirés : l'image gardée de chaque source sortie de l'antenne est rendue (elle tient un tampon de son décodeur), sa texture reste fraîche. */
  const release = (was: readonly ILayer[]): void => {
    for (const l of was)
      if (l.source !== null && !onAir(sw, l.source)) upload(l.source);
  };
  const showPreview = (): void => {
    screenStale = false;
    shownPreview = sw.preview;
    shownScene = sceneOf(sw, shownPreview);
    screen?.show(shownPreview, shownScene);
  };

  const offState = sw.onChange((s) => {
    dirty = true;
    if (s.program !== lastProgram) {
      lastProgram = s.program;
      changedAt = host.now();
    }
    // Une autre source PRÊTE : sa texture si l'écran l'a déjà, sinon le noir
    // jusqu'à sa prochaine image (au plus une période, la page l'envoie).
    if (
      screen !== null &&
      (s.preview !== shownPreview || sceneOf(s, s.preview) !== shownScene)
    )
      showPreview();
    if (laid !== s.layers) release(laid);
    laid = s.layers;
    const stage = sceneOf(s, s.program);
    if (staged !== stage) release(staged);
    staged = stage;
    host.state(s);
  });
  const offTake = sw.onTake((t) => {
    // Un geste daté, la fin d'un AUTO : la source qui entre était attendue
    // (voulue à pleine cadence par la page, ou déjà dans l'image) — son
    // image est fraîche, la case de la prise la montre sans l'attendre.
    if (ticking) changedAt = -Infinity;
    host.take(t);
  });
  const offArmed = sw.onArmedEnd((e) => host.armed?.(e));

  const sec = (ms: number): number => ms / 1000;
  /** L'instant `ms` (horloge du cœur) en temps de régie (s) ; sans régie, en s du cœur. */
  const regieAt = (ms: number): number =>
    Number.isNaN(lineAt)
      ? ms / 1000
      : lineS + ((ms - lineAt) / 1000) * lineRate;
  /** Le dernier instant donné au `Switcher` (s) : son temps ne recule jamais. */
  let swT = -Infinity;
  const swNow = (s: number): number => (s > swT ? (swT = s) : swT);
  /** Quand la source à l'antenne a changé pour la dernière fois (ms). */
  let changedAt = -Infinity;
  let lastProgram: string | null = null;
  /**
   * Le tic dessine-t-il ? Pendant une transition, du noir, ou sans source :
   * oui. Juste après une coupe : quand l'image fraîche de la nouvelle source
   * se fait attendre trop longtemps. Sinon : quand la source ne mène plus.
   */
  const tickDraws = (now: number): boolean => {
    const program = sw.program;
    if (program === null || sw.position > 0 || sw.black > 0) return true;
    if (program !== leader) {
      if (now - changedAt >= STALL_PERIODS * period) return true;
      // Une composition : l'image fraîche de CHACUNE de ses sources.
      for (const l of staged) {
        const s = slots.get(l.source ?? "");
        if (s !== undefined && s.received > 0 && s.lastAt < changedAt)
          return false;
      }
      const slot = slots.get(program);
      return slot === undefined || slot.received === 0;
    }
    return !leads(now);
  };
  /**
   * La source à l'antenne mène-t-elle les sorties à `now` ? Non pendant une
   * transition, ni dès qu'il y a du noir (le fondu, puis le noir complet, où
   * ses images ne changent rien à l'écran) : l'horloge mène.
   */
  const leads = (now: number): boolean => {
    // Les accesseurs du `Switcher`, pas `state` : il copierait l'état à chaque image.
    const program = sw.program;
    if (program === null || sw.position > 0 || sw.black > 0) return false;
    const slot = slots.get(program);
    return slot !== undefined && now - slot.lastAt <= STALL_PERIODS * period;
  };

  /**
   * `at` à moins d'une demi-période de la dernière sortie — à l'instant près
   * ({@link INSTANT_EPS}) : une demi-case juste (une source calée à mi-case
   * de la régie) passe, toujours.
   */
  const tooSoon = (at: number): boolean =>
    at - lastOut < period / 2 - INSTANT_EPS * 1000;
  /** La case d'un instant ; la grille se cale ici si elle n'a pas d'origine. */
  const cellOf = (at: number): number => {
    if (Number.isNaN(origin)) origin = at - (lastCell + 1) * period;
    return Math.round((at - origin) / period);
  };
  /**
   * Recale la grille pour que `at` ouvre la case suivante — ou, à moins
   * d'une demi-période de la dernière sortie, tombe dans la case servie (son
   * image sortira à la suivante) : jamais deux dates à moins d'une demi-case.
   */
  const anchor = (at: number): void => {
    origin = at - (lastCell + (tooSoon(at) ? 0 : 1)) * period;
  };

  /** Une image part à un rendu ; refusée, elle est fermée avant que l'erreur ne remonte. */
  const send = (
    to: Pick<ICorePreview<F>, "upload">,
    id: string,
    image: F,
  ): void => {
    try {
      to.upload(id, image, image.displayWidth, image.displayHeight);
    } catch (e) {
      image.close();
      throw e;
    }
  };
  /** L'image gardée d'une source part au GPU, puis est fermée. */
  const upload = (id: string | null): void => {
    if (id === null) return;
    const slot = slots.get(id);
    const img = slot === undefined ? null : slot.pending;
    if (slot === undefined || img === null) return;
    slot.pending = null;
    slot.out = false;
    send(host.renderer, id, img);
    img.close();
  };
  const uploadAll = (layers: readonly ILayer[]): void => {
    for (const l of layers) upload(l.source);
  };
  /** L'image de la source à l'antenne, si elle peut ÊTRE la sortie. */
  const passable = (): F | null => {
    const program = sw.program;
    if (
      program === null ||
      sw.position > 0 ||
      sw.black > 0 ||
      sw.layers.length > 0
    )
      return null;
    const img = slots.get(program)?.pending ?? null;
    const r = host.renderer;
    return img !== null &&
      img.displayWidth === r.width &&
      img.displayHeight === r.height
      ? img
      : null;
  };

  /** Retire la plus ancienne image gardée d'une source, jamais vue. */
  const shift = (slot: ISlot<F>): void => {
    slot.qf.shift()?.close();
    slot.qa.shift();
    slot.qw.shift();
    unseen++;
    slot.unseen++;
  };
  /**
   * Les images gardées d'une source dont l'instant est venu, dans l'ordre :
   * celle d'une case de régie servie (`when`, exact) ; sinon celle dont la
   * date est passée — sans devancer sa case.
   */
  let ripeAt = 0;
  const ripen = (slot: ISlot<F>, id: string): void => {
    for (;;) {
      const image = slot.qf.at(0);
      const at = slot.qa.at(0);
      if (image === undefined || at === undefined) return;
      const w = Number.isNaN(lineAt) ? Number.NaN : (slot.qw[0] ?? Number.NaN);
      if (
        !(w <= caseS + INSTANT_EPS) &&
        (at > ripeAt || w > caseS + 1 / rate + INSTANT_EPS)
      )
        return;
      slot.qf.shift();
      slot.qa.shift();
      slot.qw.shift();
      accept(id, slot, image, at);
    }
  };

  /**
   * Comble la case `cell` (à `at`) sans dessin : `img`, l'image de la source
   * en passage direct, sinon (`null`) la dernière sortie, que l'hôte garde.
   */
  const repeat = (cell: number, at: number, img: F | null): void => {
    lastCell = cell;
    const stamp = Math.max(at, lastOut + 1);
    lastOut = stamp;
    outputs++;
    // Une image de la source jamais sortie n'est pas une répétition : arrivée
    // dans une case déjà servie (la fin d'un fondu, une coupe), elle sort
    // pour TOUS — sinon un lecteur sans répétitions (l'enregistreur) garde la
    // dernière image dessinée, et une source immobile (la mire) ne lui
    // arrive jamais.
    let fresh = false;
    const slot = slots.get(sw.program ?? "");
    if (img !== null && slot !== undefined) {
      fresh = !slot.out;
      slot.out = true;
    }
    if (fresh) {
      direct++;
      dirty = false;
    } else {
      repeated++;
      if (slot !== undefined) slot.repeated++;
    }
    host.output(stamp, img, !fresh);
  };

  /** Comble les cases vides jusqu'à `to` (trois au plus : au-delà, un trou assumé, pas une rafale). */
  const fill = (to: number, img: F | null): void => {
    for (let j = Math.max(lastCell + 1, to - 2); j <= to; j++)
      repeat(j, origin + j * period, img);
  };

  /** Dessine et sort, si la case de `at` n'est pas déjà servie ; rend vrai s'il l'a fait. */
  const render = (at: number): boolean => {
    // Jamais deux sorties à moins d'une demi-période, d'où qu'elles viennent
    // (un tic, puis la source qui reprend la main et recale la grille).
    if (tooSoon(at)) return false;
    const cell = cellOf(at);
    if (cell <= lastCell) return false;
    lastCell = cell;
    // Une sortie ne recule jamais : 1 ms au moins après la précédente.
    const stamp = Math.max(at, lastOut + 1);
    lastOut = stamp;
    dirty = false;
    outputs++;
    const program = sw.program;
    const pass = passable();
    if (pass !== null) {
      // L'image de la source EST la sortie : reprise avant tout envoi au GPU
      // (qui la fermerait), puis gardée pour sa texture.
      host.output(stamp, pass);
      direct++;
      const slot = slots.get(program ?? "");
      if (slot !== undefined) slot.out = true;
      if (!host.renderer.shown) return true;
    }
    const preview = sw.preview;
    const position = sw.position;
    upload(program);
    upload(preview);
    scene.layers = sw.layers;
    scene.sceneA = sceneOf(sw, program);
    scene.sceneB = sceneOf(sw, position > 0 ? preview : null);
    uploadAll(scene.layers);
    uploadAll(scene.sceneA);
    uploadAll(scene.sceneB);
    scene.a = program;
    scene.b = position > 0 ? preview : null;
    scene.kind = sw.transition;
    scene.position = position;
    scene.black = sw.black;
    host.renderer.draw(scene);
    if (pass === null) host.output(stamp, null);
    return true;
  };

  /**
   * Les défauts des sources surveillées, dits quand ils changent. À chaque
   * tic, sans allocation : un rappel posé une fois (`forEach`), l'instant
   * dans une variable.
   */
  let watchedAt = 0;
  const check = (_slot: ISlot<F>, id: string): void => {
    const f = watchdog.fault(id, watchedAt);
    if (f === (faults.get(id) ?? null)) return;
    faults.set(id, f);
    host.fault(id, f);
  };
  const watch = (now: number): void => {
    watchedAt = sec(now);
    slots.forEach(check);
  };

  /** L'instant (ms, horloge du cœur) de la case `k` de la régie. */
  const cell = (k: number): number =>
    lineAt + ((k / rate - lineS) / lineRate) * 1000;
  /**
   * Le prochain tic : sur la case suivante de la régie (une case passée de
   * moins d'une demi-période compte encore : le glissement d'une droite au
   * ras d'une case ne la saute pas), ou une période plus loin sans régie. Une
   * case ne recule jamais (le son a perdu du temps : le tic est TENU, l'image
   * répétée — au plus {@link HOLD_MAX_MS}, au-delà la grille repart) ; un
   * retard ne se rattrape pas en rafale (cases sautées).
   */
  const plan = (now: number): void => {
    if (Number.isNaN(lineAt)) {
      next += period;
      if (now - next > period) next = now + period;
      return;
    }
    let k =
      Math.floor((lineS + ((now - lineAt) / 1000) * lineRate) * rate - 0.5) + 1;
    if (k <= cellK) {
      const wait = cell(cellK + 1) - now;
      if (wait <= HOLD_MAX_MS) k = cellK + 1;
      else {
        // La régie a reculé de plus d'une seconde (`createRegie` ne le fait
        // jamais : un défaut) : la grille repart, l'état avec elle — une
        // transition, un fondu continuent au lieu de geler.
        const ds = (k - 1 - cellK) / rate;
        sw.rebase(ds);
        swT += ds;
      }
      // Plus d'une case et demie d'attente : vraiment tenu.
      if (wait > 1.5 * period) held++;
    } else if (cellK > -Infinity) skipped += k - cellK - 1;
    cellK = k;
    next = cell(k);
  };

  /** Une image d'une source, à son instant `at` (ms) : arrivée, ou gardée jusque-là. */
  const accept = (id: string, slot: ISlot<F>, image: F, at: number): void => {
    watchdog.frame(id, sec(at));
    const ready = screen !== null && shows(sw, sw.preview, id);
    if (screen !== null && ready) {
      // L'écran PRÊT la montre à chaque image (pendant une transition aussi :
      // il montre l'entrante, comme un moniteur PRÊT de régie).
      send(screen, id, image);
      if (id === sw.preview) showPreview();
      else screenStale = true;
    }
    if (!onAir(sw, id)) {
      // Hors de l'image (la page n'en envoie qu'une par seconde, sauf à
      // l'écran PRÊT) : sa texture reste fraîche, une transition vers elle
      // ne part pas du noir.
      slot.lastAt = at;
      // La PRÊTE montrée à pleine cadence : une image par seconde au rendu principal.
      if (ready && at - slot.warmAt < WARM_MS) {
        image.close();
        return;
      }
      slot.warmAt = at;
      send(host.renderer, id, image);
      image.close();
      warmed++;
      // Sortie de l'antenne en passage direct, sa dernière image y était
      // restée gardée (jamais dessinée) : la texture est plus fraîche qu'elle.
      if (slot.pending !== null) {
        slot.pending.close();
        slot.pending = null;
        slot.out = false;
      }
      return;
    }
    if (slot.pending !== null) {
      // Sortie en passage direct, elle a été vue.
      if (!slot.out) {
        unseen++;
        slot.unseen++;
      }
      slot.pending.close();
    }
    slot.pending = image;
    slot.out = false;
    slot.lastAt = at;
    // Au noir complet, une image de source ne change rien à l'écran : gardée, sans dessin.
    if (sw.black >= 1) return;
    if (id !== sw.program) {
      // L'entrante d'une transition, un calque : vue au prochain dessin.
      dirty = true;
      return;
    }
    dirty = true;
    if (!leads(at)) return;
    // Une coupe armée tombe à moins d'une demi-case après cette image : la
    // case est à la source qui entre (jamais deux sorties à moins d'une
    // demi-case — celle-ci écarterait la première image de l'autre).
    const cut = sw.armed.at(0);
    if (cut?.gesture === "cut" && (cut.atS - regieAt(at)) * 1000 < period / 2)
      return;
    // La source reprend la main (nouvelle source à l'antenne, retour après
    // un silence) : la grille se cale sur elle.
    // Les cases restées vides depuis la sortie précédente (une source plus
    // lente que la cadence, entre deux tics), sur la grille d'avant : la
    // dernière sortie d'abord — l'image neuve a déjà pris la place.
    if (host.wanted === true && !Number.isNaN(origin))
      fill(cellOf(at) - 1, null);
    if (leader !== id || at - lastOut > STALL_PERIODS * period) anchor(at);
    leader = id;
    if (render(at)) led++;
  };

  /**
   * Le réveil : le tic de la case, ou — avant lui — l'instant d'une image
   * gardée (une source qui mène hors des cases de la régie sort à SA date).
   */
  const tick = (): void => {
    if (stopped) return;
    // Aucun minuteur posé tant que le tic court : `arm` le repose à la fin —
    // même après une erreur, sinon l'horloge ne repartait jamais.
    timer = -1;
    const now = (ripeAt = host.now());
    const early = now < next - 0.5;
    try {
      if (early) slots.forEach(ripen);
      else serve(now);
    } finally {
      ticking = false;
      if (!early) plan(now);
      arm(now);
    }
  };

  /** Ce qu'un tic fait de sa case : l'état avance, les images venues, un dessin au plus. */
  function serve(now: number): void {
    const late = now - next > period / 2;
    if (late) lateTicks++;
    // L'instant de la case (battu par la régie), sauf tic très en retard.
    const free = Number.isNaN(lineAt) || late;
    const at = free ? now : next;
    // L'état avance au temps de régie de la case — exact (`k / cadence`) :
    // un geste armé y part, une transition s'y calcule.
    caseS = swNow(free ? regieAt(at) : cellK / rate);
    ticking = true;
    sw.tick(caseS);
    ticking = false;
    // Les images gardées dont la case est venue, avant tout dessin.
    slots.forEach(ripen);
    // Le mouvement n'est plus annoncé à chaque image (ADR D18, critère 7) :
    // tant qu'il dure, chaque tic redessine.
    if (sw.moving) dirty = true;
    watch(now);
    if (screenStale) showPreview();
    let served = false;
    if (dirty && tickDraws(at)) {
      // L'horloge reprend la main (d'une source, ou après un long silence) :
      // la grille se cale sur ses tics — calée sur la phase de la source, un
      // tic près d'une demi-case retomberait dans la case servie (sauté).
      if (leader !== null || at - lastOut > STALL_PERIODS * period) {
        // Avant de recaler, les cases de l'ancienne grille passées d'une
        // demi-période au moins reçoivent la dernière sortie : un recalage
        // ne fait jamais disparaître de case (un seul écart, au plus une case
        // et demie), seulement si quelqu'un veut les répétitions.
        if (host.wanted === true && !Number.isNaN(origin))
          fill(Math.floor((at - origin) / period - 0.5), null);
        anchor(at);
      }
      leader = null;
      if (render(at)) {
        ticked++;
        served = true;
      }
    }
    if (!served && host.wanted === true && !Number.isNaN(origin)) {
      const c = Math.floor((at - origin) / period);
      if (tickDraws(at)) {
        // L'horloge mène, rien de neuf : les cases passées reçoivent la
        // dernière image, sur la grille de la source qui menait — gardée
        // (`leader` inchangé) : à son retour, ni trou ni case en double.
        fill(c, passable());
      } else {
        // La source mène (lente, ou figée depuis moins de 2,5 cases) : la
        // dernière case finie depuis une demi-période au moins, restée sans
        // sortie, est comblée — une image en retard de transport y a eu sa
        // chance ; la case courante reste à la source.
        fill(c - 1, passable());
      }
    }
  }

  /** Le minuteur, UN seul : au prochain tic, ou à la première image gardée si elle vient avant. */
  let soon = 0;
  const sooner = (slot: ISlot<F>): void => {
    const a = slot.qa.at(0);
    if (a !== undefined && a < soon) soon = a;
  };
  function arm(now: number): void {
    if (stopped) return;
    soon = next;
    slots.forEach(sooner);
    timer = host.later(tick, Math.max(0, soon - now));
  }

  const close = (slot: ISlot<F>): void => {
    slot.pending?.close();
    slot.pending = null;
    slot.out = false;
    while (slot.qf.length > 0) shift(slot);
  };

  tick();

  return {
    add(id, watched = true) {
      if (stopped || slots.has(id)) return;
      slots.set(id, {
        pending: null,
        out: false,
        lastAt: -Infinity,
        received: 0,
        unseen: 0,
        repeated: 0,
        warmAt: -Infinity,
        qf: [],
        qa: [],
        qw: [],
      });
      // Surveillée dès son entrée : une source qui ne donne jamais d'image est en défaut.
      if (watched) watchdog.watch(id, sec(host.now()));
      sw.add(id, swNow(regieAt(host.now())));
    },
    remove(id) {
      const slot = slots.get(id);
      if (slot === undefined) return;
      close(slot);
      slots.delete(id);
      watchdog.unwatch(id);
      faults.delete(id);
      host.renderer.forget(id);
      screen?.forget(id);
      sw.remove(id, swNow(regieAt(host.now())));
    },
    frame(id, image, at, when, seen = host.now()) {
      const slot = slots.get(id);
      if (slot !== undefined) slot.received++;
      if (stopped || slot === undefined) {
        unseen++;
        image.close();
        return;
      }
      // Le minuteur n'est pas venu : un fil dont le dessin dépasse la case ne
      // fait plus que ses messages (Safari 27.2 : 70 minuteurs sur 300), et la
      // transition ou le fondu en cours restait gelé. L'image bat le tic dû.
      if (timer !== -1 && seen - next > period / 2) {
        host.cancel(timer);
        try {
          tick();
        } catch (e) {
          image.close();
          throw e;
        }
      }
      if (when === undefined) {
        accept(id, slot, image, at - seen > FUTURE_MS ? seen : at);
        return;
      }
      // Son instant de régie connu : sa date est CELLE-LÀ, sur la droite des
      // tics (`cell`) — pas un relevé d'horloge de la page.
      if (!Number.isNaN(when - lineAt))
        at = lineAt + ((when - lineS) / lineRate) * 1000;
      const { qf, qa, qw } = slot;
      const now = host.now();
      if (at > now) {
        // D'avance : gardée à sa place (une date redonnée remplace les suivantes).
        while (qf.length > 0 && (qa.at(-1) ?? 0) >= at) {
          qf.pop()?.close();
          qa.pop();
          qw.pop();
          unseen++;
          slot.unseen++;
        }
        if (qf.length === AHEAD) shift(slot);
        qf.push(image);
        qa.push(at);
        qw.push(when);
        // Avant le réveil prévu : le minuteur se replace.
        if (timer !== -1 && at < soon) {
          host.cancel(timer);
          arm(now);
        }
        return;
      }
      // Vue maintenant : ce qui était gardé pour cet instant du son ou avant
      // ne vaut plus — tout, si elle n'en porte pas.
      while (qf.length > 0 && !((qw[0] ?? Number.NaN) > when)) shift(slot);
      accept(id, slot, image, at);
    },
    gesture(g) {
      if (stopped) return false;
      const now = swNow(regieAt(host.now()));
      switch (g.g) {
        case "cut":
          return sw.cut(now);
        case "cutTo":
          return sw.cutTo(g.id, now);
        case "auto":
          return sw.auto(now);
        case "lever":
          sw.setLever(g.lever, now);
          return true;
        case "ftb":
          sw.fadeToBlack(now);
          return true;
        case "preview":
          return sw.setPreview(g.id);
        case "layers":
          return sw.setLayers(g.layers) === null;
        case "compose":
          return sw.compose(g.id, g.layers, now) === null;
        case "transition":
          sw.transition = g.kind;
          return true;
        case "duration":
          sw.durationS = g.s;
          return true;
        case "arm": {
          // En secondes de régie : sans elle, l'instant ne voudrait rien dire.
          const ok =
            !Number.isNaN(lineAt) &&
            sw.arm(g.name, g.gesture, g.atS, g.options);
          // Un refus se DIT (sa fin `void`) : la page qui a armé ne voit pas
          // ce retour, et a pu préparer autre chose sur cet instant (un
          // fichier programmé pour partir).
          if (!ok)
            host.armed?.({
              armed: {
                name: g.name,
                gesture: g.gesture,
                to: g.options.to ?? sw.preview ?? "",
                atS: g.atS,
                endS: g.options.end === true ? g.atS : Number.NaN,
              },
              outcome: "void",
              atS: now,
            });
          return ok;
        }
        case "disarm":
          return sw.disarm(g.name, now);
        default:
          return false;
      }
    },
    define(kind, spec) {
      if (stopped) return "arrêté";
      // Les parts d'abord : un programme ajouté ne se retire pas.
      if (kind === "" || kind === "cut" || !validShares(spec.shares))
        return "nom ou parts invalides";
      const refusal = host.renderer.define(kind, spec.glsl);
      if (refusal === null) sw.define(kind, spec.shares);
      return refusal;
    },
    preview(target) {
      if (stopped) return;
      screen = target;
      showPreview();
    },
    fault: (id) => faults.get(id) ?? null,
    renew() {
      dirty = true;
    },
    clock(at, regieS, k) {
      if (stopped) return;
      const was = Number.isNaN(lineAt);
      const before = regieAt(host.now());
      lineAt = at;
      lineS = regieS;
      lineRate = k;
      if (was !== Number.isNaN(lineAt)) {
        // L'état change d'horloge (le système ↔ la régie) : ce qui joue
        // continue là où il en était.
        const ds = regieAt(host.now()) - before;
        sw.rebase(ds);
        swT += ds;
      }
      if (timer === -1) return;
      // Le tic en attente se replace sur la nouvelle droite : sa case servie
      // plus tôt, plus tard (tenue), ou sautée.
      host.cancel(timer);
      const now = host.now();
      cellK--;
      plan(now);
      arm(now);
    },
    get state() {
      return sw.state;
    },
    get outputs() {
      return outputs;
    },
    get stats() {
      const received: Record<string, number> = {};
      const sources: Record<string, IMixerSourceStats> = {};
      for (const [id, slot] of slots) {
        received[id] = slot.received;
        sources[id] = {
          received: slot.received,
          unseen: slot.unseen,
          repeated: slot.repeated,
        };
      }
      return {
        received,
        sources,
        unseen,
        warmed,
        direct,
        led,
        ticked,
        lateTicks,
        skipped,
        held,
        repeated,
      };
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== -1) host.cancel(timer);
      offState();
      offTake();
      offArmed();
      // La file des gestes armés est vidée à l'arrêt (ADR D18).
      sw.disarm(null, swT);
      for (const slot of slots.values()) close(slot);
      slots.clear();
      screen = null;
    },
  };
}
