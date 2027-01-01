/**
 * La tranche et sa SOURCE (ADR `0034-media-contrat.md`, D26) : une tranche de la
 * console dont on change la source en direct, comme on change le câble d'une
 * console. Les réglages restent ; ceux que le nouveau type interdit (D3) sont
 * retenus, et reviennent avec une source qui les permet.
 *
 * La console n'en sait rien : elle reçoit un nœud d'entrée qui ne change pas,
 * et chaque source y entre par sa PORTE (un gain).
 *
 *   source A ─ porte ─┐
 *                     ├─ entrée ─ tranche de la console
 *   source B ─ porte ─┘
 *
 * - Même type, même disposition : fondu enchaîné de 30 ms à puissance
 *   constante, la tranche n'est pas touchée — un programme protégé compris,
 *   que `replaceInput` refuse.
 * - Autre type ou autre disposition : la tranche de la console est refaite,
 *   porte fermée. Un court silence (≈ 0,2 s), jamais un clic.
 *
 * Rien ne tourne ici entre deux gestes.
 */
import type {
  ChannelLayout,
  IDuckingSpec,
  SourceKind,
} from "../../model/types";
import type {
  IChannelState,
  IConsole,
  IConsoleChannel,
} from "../console/Console";
import { tellAll } from "./lifecycle";
import { SourceError } from "./types";
import type {
  IChannelInput,
  IConsoleSource,
  IEmptyChannelSpec,
  ISourceTrack,
} from "./types";

/** Le fondu d'une source à l'autre (s). */
const FADE_S = 0.03;
/** Les réglages reposés sur une tranche refaite sont en rampe : on les laisse arriver, porte fermée (s). */
const SETTLE_S = 0.1;
/**
 * Un fondu part un peu APRÈS maintenant (s) : le rendu a pris de l'avance sur
 * `currentTime`, et une courbe commencée dans son passé saute (mesuré dans
 * Chrome, une fois sur six).
 */
const LEAD_S = 0.02;
/** Ce départ, plus une marge pour les minuteurs (s). */
const MARGIN_S = LEAD_S + 0.03;

const quarter = (at: (x: number) => number): Float32Array =>
  Float32Array.from({ length: 65 }, (_, i) => at((i / 64) * (Math.PI / 2)));
const UP = quarter(Math.sin);
const DOWN = quarter(Math.cos);

/**
 * Ce qui a changé : `input`, la source ou sa piste (à relire : `input`,
 * `track`, `label`) ; `channel`, la tranche de la console a été REFAITE —
 * reprendre `strip.channel`, et reposer ce que la console ne sait pas relire
 * (le son qui suit l'image, `afv`) ; un fait `input` le suit.
 */
export type StripFact = "input" | "channel";

/**
 * La SEULE poignée de cette tranche : `IConsole.channel(id)` rend celle de la
 * console, qu'un changement de type remplace ; ne la retirer ni ne changer son
 * entrée par là.
 */
export interface ISourceStrip {
  /** Celui de sa tranche dans la console. */
  readonly id: string;
  /** Le nom de sa source ; vide, celui donné à l'ouverture. */
  readonly label: string;
  /** La tranche de la console EN SERVICE : une autre après un fait `channel`. */
  readonly channel: IConsoleChannel;
  /** La source choisie ; `null` : tranche vide. */
  readonly input: IChannelInput | null;
  /** La piste entendue ; `null` : vide, source sans son, ou piste disparue. */
  readonly track: ISourceTrack | null;
  /** Prévenu de chaque changement ; rend de quoi se désabonner. */
  readonly onChange: (run: (fact: StripFact) => void) => () => void;
  /**
   * Change de source, ou débranche (`null`). La dernière demande gagne. Une
   * source que la console refuse : la tranche garde l'ancienne, et la
   * promesse est rejetée.
   *
   * `closed` : la source entre FERMÉE (un micro : larsen) — fader à zéro,
   * envois pré-fader coupés, solo retiré ; toujours par le court silence.
   */
  readonly setInput: (
    input: IChannelInput | null,
    options?: { readonly closed?: boolean },
  ) => Promise<"applied" | "superseded">;
  /** Se tait en fondu, puis quitte la console. La source reste à qui l'a ouverte. */
  readonly close: () => Promise<void>;
}

/** Comment ouvrir une tranche à source. */
export interface IStripOptions {
  /** Le registre, pour compter qui tient la source (`ISources.hold`). */
  readonly sources?:
    | {
        readonly hold: (source: IConsoleSource, who: string) => () => void;
      }
    | undefined;
  /** La première source entre fermée, comme par `setInput` : un micro. */
  readonly closed?: boolean | undefined;
  /**
   * Attend `seconds` ; par défaut un minuteur, et rien hors temps réel : un
   * rendu qui change de source en route donne ici son horloge.
   */
  readonly after?: ((seconds: number) => Promise<void>) | undefined;
}

/** Ce qui oblige à refaire la tranche de la console. */
interface IShape {
  readonly kind: SourceKind;
  readonly layout: ChannelLayout;
}
const sameShape = (a: IShape, b: IShape): boolean =>
  a.kind === b.kind && a.layout === b.layout;

/** Une source branchée sur la tranche, par sa porte. */
interface IPlug {
  readonly input: IChannelInput;
  readonly track: ISourceTrack | null;
  readonly door: GainNode | null;
  readonly release: () => void;
}

const trackOf = ({ source, track }: IChannelInput): ISourceTrack | null =>
  source.sound === null
    ? null
    : track === undefined
      ? source.sound[0]
      : (source.sound.find((t) => t.id === track) ?? null);

const asError = (e: unknown): Error =>
  e instanceof Error ? e : new Error(String(e), { cause: e });

/** Tente un réglage : `false`, la tranche le refuse. */
const allowed = (act: () => void): boolean => {
  try {
    act();
    return true;
  } catch {
    return false;
  }
};

type Setting = Exclude<
  keyof IChannelState,
  "assigned" | "solo" | "muted" | "ducking"
>;

/** Les réglages d'une tranche, retenus d'une tranche de la console à l'autre. */
function settingsMemory(desk: IConsole) {
  let kept: IChannelState | null = null;
  /** Les réglages que la tranche en service a refusés : leur mémoire fait foi. */
  const asleep = new Set<Setting>();
  return {
    read(channel: IConsoleChannel, layout: ChannelLayout): void {
      const now: IChannelState = {
        ...channel.state,
        eq: { ...channel.state.eq },
        sends: { ...channel.state.sends },
        assigned: [...channel.state.assigned],
      };
      const was = kept;
      if (was !== null) {
        // Une scène multicanale ne sait que tourner (D21, point 10) : la
        // hauteur et la distance de la place restent en mémoire.
        if (
          (layout === "5.1" || layout === "7.1") &&
          was.position !== null &&
          now.position !== null
        )
          now.position = { ...was.position, azimuth: now.position.azimuth };
        for (const s of asleep) Object.assign(now, { [s]: was[s] });
      }
      kept = now;
    },
    write(channel: IConsoleChannel): void {
      const s = kept;
      if (s === null) return;
      asleep.clear();
      const put = (setting: Setting, act: () => void): void => {
        if (!allowed(act)) asleep.add(setting);
      };
      put("gainDb", () => {
        channel.gain(s.gainDb);
      });
      put("lowCut", () => {
        channel.lowCut(s.lowCut);
      });
      put("mono", () => {
        channel.mono(s.mono);
      });
      put("eq", () => {
        channel.eq(s.eq);
      });
      put("dialogue", () => {
        channel.dialogue(s.dialogue);
      });
      put("pan", () => {
        channel.pan(s.pan);
      });
      put("faderDb", () => {
        channel.fader(s.faderDb);
      });
      channel.mute(s.muted);
      // La place après la balance : placée, c'est elle qui compte.
      const { position, diffusion, matrix } = s;
      if (position !== null)
        put("position", () => {
          channel.place(position);
        });
      if (diffusion !== null)
        put("diffusion", () => {
          channel.diffuse(diffusion, matrix ?? undefined);
        });
      if (asleep.has("diffusion")) asleep.add("matrix");
      if (s.headphones !== "virtual")
        put("headphones", () => {
          channel.headphones(s.headphones);
        });
      if (s.lfeDb !== -Infinity)
        put("lfeDb", () => {
          channel.lfe(s.lfeDb);
        });
      for (const [aux, send] of Object.entries(s.sends))
        // Un auxiliaire retiré entre-temps : son envoi part avec lui.
        if (send !== undefined)
          allowed(() => {
            channel.send(aux, send);
          });
      if (!s.assigned.includes(desk.master.id))
        channel.assign(desk.master.id, false);
      for (const bus of s.assigned)
        allowed(() => {
          channel.assign(bus, true);
        });
      if (s.solo) channel.solo(true);
    },
  };
}

/**
 * Les consignes de ducking VOULUES, par console et par musique : la console
 * n'accepte que des voix présentes, on retient donc la consigne entière et on
 * pose ce qui en est possible. `set` : ce qu'on a posé ; autre chose en place,
 * quelqu'un l'a changée, et c'est elle qui compte.
 */
interface IWish {
  /** La tranche qui la porte : refaite par un autre sous ce nom, elle n'en hérite pas. */
  readonly channel: IConsoleChannel;
  readonly full: IDuckingSpec;
  readonly set: IDuckingSpec | null;
}
const wishes = new WeakMap<IConsole, Map<string, IWish>>();

function duckingMemory(desk: IConsole, id: string) {
  const all = wishes.get(desk) ?? new Map<string, IWish>();
  wishes.set(desk, all);
  return {
    /** À appeler AVANT de refaire la tranche `id`. */
    read(): void {
      for (const [known, { channel }] of all)
        if (desk.channel(known) !== channel) all.delete(known);
      for (const channel of desk.channels) {
        const music = channel.id;
        const now = channel.state.ducking;
        if ((all.get(music)?.set ?? null) === now) continue;
        if (now === null) all.delete(music);
        else all.set(music, { channel, full: now, set: now });
      }
    },
    /** Repose les consignes que `id` commande ou subit. */
    write(): void {
      const led = [...all].flatMap(([music, { full }]) => {
        const c = desk.channel(music);
        return c !== null && (music === id || full.by.includes(id))
          ? [{ c, full }]
          : [];
      });
      // Toutes lâchées d'abord : une détection partagée garderait l'ancienne entrée.
      for (const { c } of led)
        allowed(() => {
          void c.duck(null);
        });
      for (const { c, full } of led) {
        const by = full.by.filter((v) => desk.channel(v)?.kind === "voice");
        allowed(() => {
          void c.duck({ ...full, by });
        });
        all.set(c.id, { channel: c, full, set: c.state.ducking });
      }
    },
    forget(): void {
      all.delete(id);
    },
  };
}

/** Ce qu'une tranche refaite doit retrouver : ses réglages, et son ducking. */
export interface IChannelMemory {
  /** À appeler AVANT de retirer la tranche : relit ses réglages. */
  readonly keep: (channel: IConsoleChannel) => void;
  /** Les repose sur la tranche refaite ; ceux que son type refuse attendent le suivant. */
  readonly restore: (channel: IConsoleChannel) => void;
  /** La tranche est partie pour de bon. */
  readonly forget: () => void;
}

/**
 * La mémoire d'une tranche qu'on refait sous un autre type (`removeChannel`,
 * puis `addChannel` sous le même nom). `openStrip` en a une ; à prendre
 * seulement pour une tranche ouverte sans lui.
 */
export function channelMemory(desk: IConsole, id: string): IChannelMemory {
  const settings = settingsMemory(desk);
  const ducking = duckingMemory(desk, id);
  /** En direct (`IConsole.delays`) : la console l'oublie avec la tranche. */
  let live = false;
  return {
    keep(channel) {
      settings.read(channel, channel.source.layout.input);
      ducking.read();
      live = desk.delays.live.includes(id);
    },
    restore(channel) {
      settings.write(channel);
      ducking.write();
      if (live) desk.delays.setLive(id, true);
    },
    forget() {
      ducking.forget();
    },
  };
}

/**
 * Ouvre une tranche sur la console, avec sa source ou VIDE (elle dit alors ce
 * qu'elle attend, et ses réglages sont prêts avant sa source).
 *
 * @throws MediaGraphError, MediaPolicyError : ce que `IConsole.addChannel` refuse
 */
export function openStrip(
  desk: IConsole,
  id: string,
  first: IChannelInput | IEmptyChannelSpec,
  options: IStripOptions = {},
): ISourceStrip {
  const ctx = desk.graph.context;
  const after =
    options.after ??
    ("createMediaStreamSource" in ctx
      ? (seconds: number) =>
          new Promise<void>((resolve) => {
            setTimeout(resolve, seconds * 1000);
          })
      : () => Promise.resolve());
  const runs = new Set<(fact: StripFact) => void>();
  const tell = (fact: StripFact): void => {
    tellAll(runs, fact);
  };
  const memory = channelMemory(desk, id);
  const name = "source" in first ? id : (first.label ?? id);

  /** Fait la tranche de la console à cette forme. */
  const build = (
    shape: IShape,
    label: string,
  ): { shape: IShape; inlet: GainNode; channel: IConsoleChannel } => {
    const inlet = ctx.createGain();
    const free = desk.channel(id) === null;
    try {
      const channel = desk.addChannel(id, {
        node: inlet,
        kind: shape.kind,
        label,
        layout: shape.layout,
      });
      return { shape, inlet, channel };
    } catch (e) {
      // Refusée au dernier moment (le mode d'écoute) : rien ne reste à moitié.
      if (free) desk.removeChannel(id);
      throw e;
    }
  };

  // ── Les portes ──
  const doorOf = (track: ISourceTrack, inlet: AudioNode): GainNode => {
    const door = ctx.createGain();
    door.gain.value = 0;
    track.node.connect(door);
    door.connect(inlet);
    return door;
  };
  const swing = (p: IPlug | null, curve: Float32Array): void => {
    const door = p?.door ?? null;
    if (door === null) return;
    // Contexte suspendu : l'heure n'avance pas, le fondu d'avant est encore là
    // et deux courbes ne se chevauchent pas.
    door.gain.cancelScheduledValues(ctx.currentTime);
    door.gain.setValueCurveAtTime(curve, ctx.currentTime + LEAD_S, FADE_S);
  };
  const unplug = (p: IPlug | null): void => {
    if (p === null) return;
    p.release();
    const { door, track } = p;
    if (door === null) return;
    // La source a pu débrancher son nœud elle-même en se fermant.
    allowed(() => {
      track?.node.disconnect(door);
    });
    door.disconnect();
  };

  const shapeOf = (input: IChannelInput, now: IShape | null): IShape => ({
    kind: input.source.kind,
    layout: trackOf(input)?.layout ?? now?.layout ?? "stereo",
  });
  /** Vide, ou sans rien à entendre : la tranche garde sa forme et ses réglages. */
  const shapeFor = (input: IChannelInput | null): IShape =>
    input === null || trackOf(input) === null
      ? live.shape
      : shapeOf(input, live.shape);

  let plug: IPlug | null = null;
  let live = build(
    "source" in first ? shapeOf(first, null) : first.expects,
    "source" in first ? first.source.label : name,
  );

  /** Ce que la tranche entend est-il encore ce que cette entrée donne ? */
  const hears = (p: IPlug, input: IChannelInput): boolean => {
    const track = trackOf(input);
    return (
      p.input.source === input.source &&
      p.track?.node === track?.node &&
      p.track?.id === track?.id
    );
  };
  /** La source a bougé d'elle-même (fermée, piste changée) : de quoi suivre. */
  const drift = (): IRequest | null => {
    if (plug === null || leaving !== null) return null;
    const { input } = plug;
    const gone = input.source.state.phase === "closed";
    return gone || !hears(plug, input)
      ? {
          input: gone ? null : input,
          closed: false,
          settle: () => undefined,
          // Ce qu'elle donne maintenant n'est pas prenable : la tranche se vide,
          // et le dit. Elle n'est donc jamais relue sans fin.
          refuse: () => change(null, false).catch(() => undefined),
        }
      : null;
  };

  /** Tient la source et suit ce qui lui arrive. */
  const follow = ({ source }: IChannelInput): (() => void) => {
    const letGo = options.sources?.hold(source, id);
    const off = source.onChange((fact) => {
      if (plug?.input.source !== source) return;
      if (fact === "label") tell("input");
      // Un changement en cours : il regarde lui-même, à la fin, ce qui a bougé.
      else working ??= drift() === null ? null : work();
    });
    return () => {
      off();
      letGo?.();
    };
  };
  const plugIn = (input: IChannelInput): IPlug => {
    const track = trackOf(input);
    const door = track === null ? null : doorOf(track, live.inlet);
    try {
      return { input, track, door, release: follow(input) };
    } catch (e) {
      door?.disconnect();
      throw e;
    }
  };

  /** Ferme tout ce par quoi un micro qui entre s'entendrait. */
  const shut = (): void => {
    const { channel } = live;
    channel.fader(-Infinity);
    channel.solo(false);
    for (const [aux, send] of Object.entries(channel.state.sends))
      if (send?.pre === true) channel.send(aux, { muted: true });
  };

  /** Refait la tranche, porte fermée ; refusée, l'ancienne est remise, et la faute rendue. */
  const rebuild = (shape: IShape, label: string): Error | null => {
    memory.keep(live.channel);
    const was = live;
    let refusal: Error | null = null;
    desk.removeChannel(id);
    was.inlet.disconnect();
    try {
      live = build(shape, label);
    } catch (e) {
      refusal = asError(e);
      live = build(was.shape, was.channel.label);
    }
    memory.restore(live.channel);
    return refusal;
  };

  const change = async (
    input: IChannelInput | null,
    closed: boolean,
  ): Promise<void> => {
    if (input?.source.state.phase === "closed")
      throw new SourceError("missing", `« ${input.source.label} » : fermée`);
    const old = plug;
    if (input === null ? old === null : old !== null && hears(old, input)) {
      // La même chose : rien à refaire.
      if (closed) shut();
      return;
    }
    if (!closed && sameShape(shapeFor(input), live.shape)) {
      plug = input === null ? null : plugIn(input);
      swing(old, DOWN);
      swing(plug, UP);
      tell("input");
      await after(FADE_S + MARGIN_S);
      unplug(old);
      return;
    }
    swing(old, DOWN);
    await after(FADE_S + MARGIN_S);
    // Relue après l'attente : la source a pu changer de piste.
    const shape = shapeFor(input);
    const same = sameShape(shape, live.shape);
    let refusal = same ? null : rebuild(shape, input?.source.label ?? name);
    // L'ancienne porte menait à l'ancienne entrée : refusée, on la refait.
    const back = refusal === null ? input : (old?.input ?? null);
    if (refusal === null && closed) shut();
    plug = null;
    try {
      if (back !== null) plug = plugIn(back);
    } catch (e) {
      // Un nœud qui ne se branche pas : la tranche finit vide, et le dit.
      refusal ??= asError(e);
    }
    unplug(old);
    if (!same) tell("channel");
    tell("input");
    await after(SETTLE_S);
    swing(plug, UP);
    await after(FADE_S + MARGIN_S);
    if (refusal !== null) throw refusal;
  };

  // ── Une demande à la fois, la dernière gagne ──
  interface IRequest {
    readonly input: IChannelInput | null;
    readonly closed: boolean;
    readonly settle: (how: "applied" | "superseded") => void;
    readonly refuse: (e: unknown) => void | Promise<void>;
  }
  let wanted: IRequest | null = null;
  let working: Promise<void> | null = null;
  let leaving: Promise<void> | null = null;
  const next = (): IRequest | null => wanted ?? drift();
  const work = async (): Promise<void> => {
    // Jamais dans l'appel même : `working` est posé avant que rien ne bouge.
    await Promise.resolve();
    for (let r = next(); r !== null; r = next()) {
      wanted = null;
      try {
        await change(r.input, r.closed);
        r.settle("applied");
      } catch (e) {
        await r.refuse(e);
      }
    }
    working = null;
  };
  const request = (
    input: IChannelInput | null,
    closed: boolean,
  ): Promise<"applied" | "superseded"> =>
    new Promise((settle, refuse) => {
      wanted?.settle("superseded");
      wanted = { input, closed, settle, refuse };
      working ??= work();
    });

  /** La première source entre ; une demande qui arrive pendant ce temps l'attend. */
  const enter = async (): Promise<void> => {
    if (options.closed === true) {
      shut();
      await after(SETTLE_S);
    }
    swing(plug, UP);
    await after(FADE_S + MARGIN_S);
    await work();
  };
  if ("source" in first) {
    plug = plugIn(first);
    working = enter();
  }

  const leave = async (): Promise<void> => {
    wanted?.settle("superseded");
    wanted = null;
    await working;
    const last = plug;
    swing(last, DOWN);
    await after(FADE_S + MARGIN_S);
    desk.removeChannel(id);
    memory.forget();
    plug = null;
    unplug(last);
    live.inlet.disconnect();
    runs.clear();
  };

  return {
    id,
    get label() {
      return plug?.input.source.label ?? name;
    },
    get channel() {
      return live.channel;
    },
    get input() {
      return plug?.input ?? null;
    },
    get track() {
      return plug?.track ?? null;
    },
    onChange(run) {
      runs.add(run);
      return () => {
        runs.delete(run);
      };
    },
    setInput: (input, { closed = false } = {}) =>
      leaving === null ? request(input, closed) : Promise.resolve("superseded"),
    close: () => (leaving ??= leave()),
  };
}
