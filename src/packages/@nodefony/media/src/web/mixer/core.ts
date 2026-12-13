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
 * n'est pas envoyée) : une transition qui part d'elle l'enverra au GPU.
 *
 * Une coupe attend l'image FRAÎCHE de la nouvelle source (au plus
 * {@link STALL_PERIODS} périodes) : sa texture peut dater d'une seconde, et
 * la montrer serait un retour en arrière visible. Une source qui n'a jamais
 * donné d'image, ou qui n'en donne plus, est dessinée tout de suite.
 */
import { Switcher } from "../../switcher/switcher";
import type {
  ISwitcherState,
  ITake,
  TransitionKind,
} from "../../switcher/switcher";
import type { IDraw } from "./gl";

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
  draw(d: IDraw): void;
}

/** Un geste de la régie, tel qu'il passe d'un fil à l'autre. */
export type MixerGesture =
  | { readonly g: "cut" }
  | { readonly g: "cutTo"; readonly id: string }
  | { readonly g: "auto" }
  | { readonly g: "lever"; readonly lever: number }
  | { readonly g: "ftb" }
  | { readonly g: "preview"; readonly id: string }
  | { readonly g: "transition"; readonly kind: TransitionKind }
  | { readonly g: "duration"; readonly s: number };

export interface IMixerCoreOptions {
  /** Cadence de la sortie, images/s ; 25 par défaut. */
  readonly rate?: number;
  readonly transition?: TransitionKind;
  readonly durationS?: number;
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
  output(at: number, direct: F | null): void;
  /** L'état a changé. */
  state(s: ISwitcherState): void;
  /** Une prise d'antenne. */
  take(t: ITake): void;
}

/** Ce que le cœur a fait depuis son départ. */
export interface IMixerCoreStats {
  /** Images reçues, par source. */
  readonly received: Readonly<Record<string, number>>;
  /** Images fermées sans être vues : remplacées avant le dessin, ou arrivées le cœur arrêté. */
  readonly unseen: number;
  /** Images de sources hors écran envoyées au GPU pour garder leur texture fraîche. */
  readonly warmed: number;
  /** Sorties en passage direct (ni dessin, ni relecture). */
  readonly direct: number;
  /** Sorties menées par une source, par l'horloge. */
  readonly led: number;
  readonly ticked: number;
  /** Tics en retard de plus d'une demi-période. */
  readonly lateTicks: number;
}

export interface IMixerCore<F extends ICoreImage> {
  add(id: string): void;
  remove(id: string): void;
  /** Une image d'une source, vue à `at` (ms). Le cœur la ferme. */
  frame(id: string, image: F, at: number): void;
  gesture(g: MixerGesture): boolean;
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
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * Au-delà de tant de périodes sans image, la source à l'antenne ne mène plus :
 * l'horloge du mélangeur prend le relais.
 */
const STALL_PERIODS = 2.5;

export function createMixerCore<F extends ICoreImage>(
  host: IMixerCoreHost<F>,
  options: IMixerCoreOptions = {},
): IMixerCore<F> {
  const rate = options.rate ?? 25;
  if (!Number.isFinite(rate) || rate <= 0)
    throw new RangeError(`cadence invalide : ${String(rate)}`);
  const period = 1000 / rate;
  const sw = new Switcher({
    ...(options.transition === undefined
      ? {}
      : { transition: options.transition }),
    ...(options.durationS === undefined
      ? {}
      : { durationS: options.durationS }),
  });
  const slots = new Map<string, ISlot<F>>();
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
  /** Le dessin, réutilisé (voir `ICoreRenderer`). */
  const scene: Mutable<IDraw> = {
    a: null,
    b: null,
    kind: "mix",
    position: 0,
    black: 0,
  };

  const offState = sw.onChange((s) => {
    dirty = true;
    if (s.program !== lastProgram) {
      lastProgram = s.program;
      changedAt = host.now();
    }
    host.state(s);
  });
  const offTake = sw.onTake((t) => host.take(t));

  const sec = (ms: number): number => ms / 1000;
  /** Dans l'image de l'antenne : la source à l'antenne, l'entrante d'une transition. */
  const onScreen = (id: string): boolean =>
    id === sw.program || (id === sw.preview && sw.position > 0);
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
      const slot = slots.get(program);
      return (
        slot === undefined ||
        slot.received === 0 ||
        now - changedAt >= STALL_PERIODS * period
      );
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

  /** La case d'un instant ; la grille se cale ici si elle n'a pas d'origine. */
  const cellOf = (at: number): number => {
    if (Number.isNaN(origin)) origin = at - (lastCell + 1) * period;
    return Math.round((at - origin) / period);
  };
  /** Recale la grille pour que `at` ouvre la case suivante. */
  const anchor = (at: number): void => {
    origin = at - (lastCell + 1) * period;
  };

  /** L'image gardée d'une source part au GPU, puis est fermée. */
  const upload = (id: string | null): void => {
    if (id === null) return;
    const slot = slots.get(id);
    const img = slot === undefined ? null : slot.pending;
    if (slot === undefined || img === null) return;
    host.renderer.upload(id, img, img.displayWidth, img.displayHeight);
    img.close();
    slot.pending = null;
    slot.out = false;
  };
  /** L'image de la source à l'antenne, si elle peut ÊTRE la sortie. */
  const passable = (): F | null => {
    const program = sw.program;
    if (program === null || sw.position > 0 || sw.black > 0) return null;
    const img = slots.get(program)?.pending ?? null;
    const r = host.renderer;
    return img !== null &&
      img.displayWidth === r.width &&
      img.displayHeight === r.height
      ? img
      : null;
  };

  /** Dessine et sort, si la case de `at` n'est pas déjà servie ; rend vrai s'il l'a fait. */
  const render = (at: number): boolean => {
    // Jamais deux sorties à moins d'une demi-période, d'où qu'elles viennent
    // (un tic, puis la source qui reprend la main et recale la grille).
    if (at - lastOut < period / 2) return false;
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
    scene.a = program;
    scene.b = position > 0 ? preview : null;
    scene.kind = sw.transition;
    scene.position = position;
    scene.black = sw.black;
    host.renderer.draw(scene);
    if (pass === null) host.output(stamp, null);
    return true;
  };

  const tick = (): void => {
    if (stopped) return;
    const now = host.now();
    if (now - next > period / 2) lateTicks++;
    sw.tick(sec(now));
    if (dirty && tickDraws(now)) {
      // L'horloge reprend la main (d'une source, ou après un long silence) :
      // la grille se cale sur ses tics — calée sur la phase de la source, un
      // tic près d'une demi-case retomberait dans la case servie (sauté).
      if (leader !== null || now - lastOut > STALL_PERIODS * period)
        anchor(now);
      leader = null;
      if (render(now)) ticked++;
    }
    // Le tic suivant, sur la grille de la cadence ; un retard de plus d'une
    // période (fil occupé, onglet bridé) ne se rattrape pas en rafale.
    next += period;
    if (now - next > period) next = now + period;
    timer = host.later(tick, Math.max(0, next - now));
  };

  const close = (slot: ISlot<F>): void => {
    slot.pending?.close();
    slot.pending = null;
    slot.out = false;
  };

  tick();

  return {
    add(id) {
      if (stopped || slots.has(id)) return;
      slots.set(id, {
        pending: null,
        out: false,
        lastAt: -Infinity,
        received: 0,
      });
      sw.add(id, sec(host.now()));
    },
    remove(id) {
      const slot = slots.get(id);
      if (slot === undefined) return;
      close(slot);
      slots.delete(id);
      host.renderer.forget(id);
      sw.remove(id, sec(host.now()));
    },
    frame(id, image, at) {
      const slot = slots.get(id);
      if (slot !== undefined) slot.received++;
      if (stopped || slot === undefined) {
        unseen++;
        image.close();
        return;
      }
      if (!onScreen(id)) {
        // Hors de l'image (la page n'en envoie qu'une par seconde) : sa
        // texture reste fraîche, une transition vers elle ne part pas du noir.
        slot.lastAt = at;
        host.renderer.upload(
          id,
          image,
          image.displayWidth,
          image.displayHeight,
        );
        image.close();
        warmed++;
        return;
      }
      if (slot.pending !== null) {
        // Sortie en passage direct, elle a été vue.
        if (!slot.out) unseen++;
        slot.pending.close();
      }
      slot.pending = image;
      slot.out = false;
      slot.lastAt = at;
      // Au noir complet, une image de source ne change rien à l'écran : gardée, sans dessin.
      if (sw.black >= 1) return;
      if (id !== sw.program) {
        // L'entrante d'une transition : vue au prochain tic.
        if (sw.position > 0) dirty = true;
        return;
      }
      dirty = true;
      if (!leads(at)) return;
      // La source reprend la main (nouvelle source à l'antenne, retour après
      // un silence) : la grille se cale sur elle.
      if (leader !== id || at - lastOut > STALL_PERIODS * period) anchor(at);
      leader = id;
      if (render(at)) led++;
    },
    gesture(g) {
      if (stopped) return false;
      const now = sec(host.now());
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
        case "transition":
          sw.transition = g.kind;
          return true;
        case "duration":
          sw.durationS = g.s;
          return true;
        default:
          return false;
      }
    },
    get state() {
      return sw.state;
    },
    get outputs() {
      return outputs;
    },
    get stats() {
      const received: Record<string, number> = {};
      for (const [id, slot] of slots) received[id] = slot.received;
      return { received, unseen, warmed, direct, led, ticked, lateTicks };
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== -1) host.cancel(timer);
      offState();
      offTake();
      for (const slot of slots.values()) close(slot);
      slots.clear();
    },
  };
}
