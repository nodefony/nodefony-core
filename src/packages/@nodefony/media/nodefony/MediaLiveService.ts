/**
 * Le direct, en service Nodefony : un direct par clé, partagé entre ses
 * spectateurs, servi par `createHlsLiveRelay` (`server/`).
 *
 * - **Ouverture** : la première demande du manifeste d'entrée lance le
 *   producteur ; les suivantes le partagent.
 * - **Présence** : chaque requête prouve qu'un spectateur est là, une requête en
 *   attente aussi. Plus personne pendant `graceMs` : le direct s'arrête.
 * - **Places** : pleines, celle d'un direct que personne ne regarde plus est
 *   rendue ; sinon, 503.
 * - **Surveillance** : un producteur sorti ou muet est relancé, la numérotation
 *   continue ; après `maxFailures` échecs de suite, abandon avec sa raison.
 * - **Seconds formats** : nourris par la même réception, lancés à leur premier
 *   lecteur, arrêtés au dernier. Un format est un direct dépendant (`parent`) :
 *   mêmes lancements, même surveillance, mais aucune place à lui.
 *
 * Le service ne connaît pas le producteur (encodeur, réception directe) : il
 * est fourni par l'application ({@link IMediaLiveProducer}).
 */
import { Service, injectable, parseModuleConfig } from "nodefony";
import type { Module } from "nodefony";
import { countSegments, nextSequence } from "@nodefony/media/format";
import { LIVE_ENTRY, createHlsLiveRelay } from "@nodefony/media/server";
import type {
  HlsQuery,
  IHlsLiveRelay,
  IHlsReply,
  ILiveSource,
} from "@nodefony/media/server";
import { mediaLiveConfigSchema } from "./config";
import type { IMediaLiveConfig } from "./config";
import type {
  IMediaClock,
  IMediaLive,
  IMediaLiveEnd,
  IMediaLiveGroup,
  IMediaLiveOpenOptions,
  IMediaLiveOpening,
  IMediaLiveProcess,
  IMediaLiveProducer,
  IMediaLiveProgress,
  IMediaLiveRun,
  IMediaLiveStatus,
  MediaLiveClosing,
  MediaLiveEvent,
} from "./IMediaLive";
import { claimName, refusal } from "./refusal";

const SYSTEM_CLOCK: IMediaClock = {
  now: () => Date.now(),
  after(ms, run) {
    const timer = setTimeout(run, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
  every(ms, run) {
    const timer = setInterval(run, ms);
    timer.unref();
    return () => clearInterval(timer);
  },
};

const PACKAGE = "@nodefony/media (live)";
/** Le même identifiant que celui du relais ; un autre compte comme anonyme. */
const VIEWER = /^[\w-]{1,64}$/;
/** Lecture de la dernière liste avant l'arrêt du producteur : au plus ce délai. */
const LAST_READ_MS = 1_000;
const STOPPED = "direct arrêté";
const BROKEN = "le direct s'interrompt sans cesse";
const NO_READER = "plus aucun lecteur";
const UNKNOWN_FORMAT = "format inconnu";

interface IViewer {
  at: number;
  /** Requêtes en cours : tant qu'il en reste, il est là. */
  pending: number;
}

/** Une liste suivie. */
interface IList {
  /** La liste principale (l'image), dont dépend la lecture. */
  readonly main: boolean;
  /** Le numéro qui suit son dernier segment ; `null` : encore aucun. */
  next: number | null;
  /** Quand on l'a vue avancer. */
  at: number;
  /** `EXT-X-TARGETDURATION`, en ms. */
  targetMs: number;
  /** `EXT-X-ENDLIST` : elle n'avancera plus, et c'est normal. */
  closed: boolean;
}

/** Un lancement du producteur. */
interface IRun {
  readonly abort: AbortController;
  readonly startNumber: number;
  readonly startedAt: number;
  /** Lancement, ou dernière étape franchie : `openingMs` se compte de là. */
  aliveAt: number;
  step: string | null;
  started: Promise<IMediaLiveProcess | "main" | null>;
  lists: Map<string, IList>;
  observing: boolean;
  watching: boolean;
  over: boolean;
}

interface IGroup {
  readonly name: string;
  readonly options: IMediaLiveGroup;
  readonly settings: IMediaLiveConfig;
  readonly maxLives: number;
  readonly within: IGroup | null;
  readonly relay: IHlsLiveRelay;
}

type IRefused = Extract<IMediaLiveOpening, { ok: false }>;

/** Fermé, et ce qu'on en dit à ceux qui attendaient. */
type IOver = Pick<IRefused, "status" | "reason"> & {
  readonly cause: MediaLiveClosing;
};

interface ILive {
  /** `groupe/id`, et `#format` pour un second format. */
  readonly key: string;
  readonly id: string;
  readonly group: IGroup;
  readonly producer: IMediaLiveProducer;
  /** Le direct qui nourrit ce second format ; `null` : c'est le direct. */
  readonly parent: ILive | null;
  readonly format: string | null;
  /** Le dernier direct de chaque second format, en cours ou fermé. */
  readonly formats: Map<string, ILive>;
  /** Formats que la sortie principale de CE lancement écrit déjà. */
  readonly included: Set<string>;
  readonly viewers: Map<string, IViewer>;
  /** Le même, fermé juste avant : ses fichiers s'effacent peut-être encore. */
  before: ILive | null;
  seenAt: number;
  /** Un lancement se prépare (il attend des arrêts). */
  launching: boolean;
  run: IRun | null;
  process: IMediaLiveProcess | null;
  /** Le lancement d'avant, servi tant que ses fichiers ne sont pas effacés. */
  previous: IMediaLiveProcess | null;
  /** Fin du dernier lancement arrêté. */
  closed: Promise<void>;
  /** Une fois fermé : tout est arrêté et effacé. */
  ended: Promise<void>;
  attempts: number;
  startNumber: number;
  failures: number;
  /** Relances voulues par le producteur, depuis le dernier segment. */
  restarts: number;
  cancelRestart: (() => void) | null;
  over: IOver | null;
}

const refused = (
  status: IRefused["status"],
  cause: IRefused["cause"],
  reason: string,
): IRefused => ({ ok: false, status, cause, reason });

/** Relus après une attente ou un événement : l'état a pu changer. */
const isOpen = (live: ILive): boolean => live.over === null;
const isOver = (run: IRun): boolean => run.over;

const isLive = (v: ILive | IRefused): v is ILive => "producer" in v;

/** L'identifiant d'un direct, ou d'un second format, auprès du relais. */
const relayId = (live: ILive): string =>
  live.format === null ? live.id : `${live.id}#${live.format}`;

/** Le direct qui écrit ce format : son parent, si la sortie principale le contient. */
const serving = (live: ILive): ILive =>
  live.over?.cause === "included" && live.parent !== null ? live.parent : live;

/** Ce qui se lit d'un direct : le lancement en cours, sinon ce qui reste du précédent. */
const readable = (live: ILive): ILiveSource | null =>
  (live.process ?? live.previous)?.source ?? null;

const errorText = (e: unknown): string =>
  e instanceof Error
    ? e.message
    : typeof e === "string"
      ? e
      : JSON.stringify(e);

/** Le nom de fichier d'une URI de liste, comme le relais le demandera. */
const baseName = (uri: string): string =>
  (uri.split(/[?#]/).at(0) ?? "").split("/").at(-1) ?? "";

/**
 * Les listes de médias d'un manifeste d'entrée (RFC 8216 §4.3.4) : la première
 * variante est la principale, puis les autres variantes et les rendus son.
 */
function mediaLists(entry: string, text: string): Map<string, boolean> {
  const lists = new Map<string, boolean>();
  if (!text.includes("#EXT-X-STREAM-INF")) return lists.set(entry, true);
  for (const line of text.split("\n").map((l) => l.trim()))
    if (line !== "" && !line.startsWith("#"))
      lists.set(baseName(line), lists.size === 0);
  for (const m of text.matchAll(
    /^#EXT-X-MEDIA:(?=[^\n]*TYPE=AUDIO)[^\n]*URI="([^"]+)"/gm,
  )) {
    const name = baseName(m.at(1) ?? "");
    if (!lists.has(name)) lists.set(name, false);
  }
  return lists;
}

async function readText(source: ILiveSource, name: string): Promise<string> {
  const bytes = await source.read(name);
  return bytes === null ? "" : new TextDecoder().decode(bytes);
}

/** Ce qu'un groupe déclare en plus de ses réglages. */
const NOT_SETTINGS: ReadonlySet<string> = new Set([
  "open",
  "maxLives",
  "oneLivePerViewer",
  "within",
]);

/** Les réglages propres à un groupe ; une clé inconnue reste, et sera refusée. */
const ownSettings = (options: IMediaLiveGroup): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(options).filter(
      ([key, value]) => value !== undefined && !NOT_SETTINGS.has(key),
    ),
  );

/**
 * Le service du direct, injectable : voir {@link IMediaLive}. Déclarer ses
 * groupes au démarrage (`register`), puis répondre depuis un contrôleur
 * (`respond`).
 */
@injectable()
export class MediaLiveService extends Service implements IMediaLive {
  /** Le module d'accueil : sa clé `live` configure le service. */
  readonly module: Module;
  /** Remplaçable par une sous-classe (tests). */
  protected readonly clock: IMediaClock = SYSTEM_CLOCK;
  readonly #groups = new Map<string, IGroup>();
  readonly #lives = new Map<string, ILive>();
  /** Directs fermés dont l'arrêt n'est pas fini, par clé. */
  readonly #endings = new Map<string, ILive>();
  /**
   * Arrêts en cours. Un lancement les attend tous : une source qui n'accepte
   * qu'un nombre limité de flux compterait encore celui qui se ferme.
   */
  readonly #closing = new Map<Promise<void>, ILive>();
  /** Ouvertures qui attendent `open` : un arrêt demandé les annule. */
  readonly #opening = new Set<{
    readonly group: string;
    readonly id: string;
    cancelled: boolean;
  }>();
  #config: IMediaLiveConfig | null = null;
  #cancelTicker: (() => void) | null = null;
  #terminated = false;

  constructor(module: Module) {
    super(
      "mediaLive",
      module.container ?? undefined,
      module.notificationsCenter,
    );
    this.module = module;
  }

  /** Aucun direct ne survit à l'arrêt de l'application, et aucun ne s'ouvre après. */
  init(): Promise<this> {
    this.module.hookKernel("onTerminate", () => {
      this.#terminated = true;
      return this.stopAll();
    });
    return Promise.resolve(this);
  }

  /** Lue à la première déclaration, et non au constructeur : le module a fini de la composer. */
  #settings(): IMediaLiveConfig {
    return (this.#config ??= parseModuleConfig(
      mediaLiveConfigSchema,
      this.module.options["live"] ?? {},
      PACKAGE,
    ));
  }

  register(group: string, options: IMediaLiveGroup): void {
    claimName(this.#groups, group);
    const base = this.#settings();
    const settings = parseModuleConfig(
      mediaLiveConfigSchema,
      { ...base, ...ownSettings(options) },
      PACKAGE,
    );
    const within =
      options.within === undefined ? null : this.#groups.get(options.within);
    if (within === undefined)
      throw new TypeError(`groupe inconnu : « ${options.within} »`);
    this.#groups.set(group, {
      name: group,
      options,
      settings,
      maxLives: options.maxLives ?? Number.POSITIVE_INFINITY,
      within,
      relay: createHlsLiveRelay({
        open: (key) =>
          Promise.resolve(this.#sourceOf(this.#relayed(group, key))),
        onError: (key, error) => {
          // Un direct fermé pendant une attente : la réponse dit déjà pourquoi.
          const live = this.#relayed(group, key);
          if (live === undefined) return;
          this.#tell(
            live,
            { type: "unreadable", error },
            `illisible : ${errorText(error)}`,
            "ERROR",
          );
        },
        readySegments: settings.readySegments,
        readyMs: settings.readyMs,
        pollMs: settings.pollMs,
        // Les directs et leurs seconds formats.
        keep: base.maxLives * 4,
      }),
    });
  }

  /** Le direct, ou le second format, que le relais connaît sous ce nom. */
  #relayed(group: string, key: string): ILive | undefined {
    const live = this.#lives.get(`${group}/${key}`);
    if (live !== undefined) return live;
    for (const l of this.#lives.values())
      if (l.group.name === group)
        for (const f of l.formats.values())
          if (f.over === null && relayId(f) === key) return f;
    return undefined;
  }

  async open(
    group: string,
    id: string,
    options: IMediaLiveOpenOptions = {},
  ): Promise<IMediaLiveOpening> {
    const g = this.#groups.get(group);
    if (g === undefined) return refused(404, "unknown", "groupe inconnu");
    const viewer = this.#viewerOf(options.viewer);
    const target = await this.#enter(g, id, viewer, options.format);
    if (!isLive(target)) return target;
    const leave = this.#attend(target, viewer);
    try {
      return await this.#untilReady(target, options);
    } finally {
      leave();
    }
  }

  async respond(
    group: string,
    id: string,
    file: string,
    query: HlsQuery = {},
    range?: string,
    format?: string,
  ): Promise<IHlsReply> {
    const g = this.#groups.get(group);
    if (g === undefined) return refusal(404, "groupe inconnu");
    const viewer = this.#viewerOf(query["viewer"]);
    const list = file.endsWith(".m3u8");
    // Seul le manifeste d'entrée ouvre : un lecteur oublié, qui relit encore
    // sa liste, ne rouvre pas un direct fermé.
    const target =
      file === LIVE_ENTRY
        ? await this.#enter(g, id, viewer, format)
        : this.#running(g, id, format);
    if (!isLive(target)) return refusal(target.status, target.reason);
    const leave = viewer === "" && !list ? null : this.#attend(target, viewer);
    try {
      if (list && file !== LIVE_ENTRY && readable(serving(target)) === null)
        // Un lecteur HLS réessaie sur un 5xx (RFC 9110 §15.6.4, §10.2.3).
        return refusal(503, "le direct reprend", { "retry-after": "1" });
      const reply = await g.relay.respond(
        relayId(serving(target)),
        file,
        query,
        range,
      );
      const { over } = serving(target);
      return over === null || reply.status < 400
        ? reply
        : refusal(over.status, over.reason);
    } finally {
      leave?.();
    }
  }

  touch(group: string, id: string, viewer?: string): boolean {
    const live = this.#lives.get(`${group}/${id}`);
    if (live === undefined) return false;
    this.#see(live, this.#viewerOf(viewer));
    return true;
  }

  lives(): IMediaLiveStatus[] {
    return [...this.#lives.values()].map((live) => ({
      group: live.group.name,
      id: live.id,
      state:
        live.run === null && live.attempts > 0
          ? "restarting"
          : live.run !== null && this.#hasStarted(live.run)
            ? "live"
            : "opening",
      viewers: live.viewers.size,
      present: this.#present(live),
      formats: [...live.formats.values()].flatMap((f) =>
        f.over === null && f.format !== null ? [f.format] : [],
      ),
      failures: live.failures,
      attempts: live.attempts,
    }));
  }

  async stop(group: string, id?: string, reason = STOPPED): Promise<void> {
    for (const o of this.#opening)
      if (o.group === group && (id ?? o.id) === o.id) o.cancelled = true;
    await Promise.all(
      [...this.#lives.values()]
        .filter((l) => l.group.name === group && (id ?? l.id) === l.id)
        .map((l) => this.#close(l, "stopped", reason)),
    );
  }

  async stopAll(): Promise<void> {
    for (const o of this.#opening) o.cancelled = true;
    for (const live of this.#lives.values())
      void this.#close(live, "stopped", STOPPED);
    // Aussi les arrêts commencés avant celui-ci.
    await Promise.all([...this.#endings.values()].map((l) => l.ended));
  }

  // ── Ouverture et présence ──

  /**
   * Le direct (ou son second format) que ce spectateur demande, ouvert au
   * besoin. Il quitte ce qu'il regardait d'autre.
   */
  async #enter(
    g: IGroup,
    id: string,
    viewer: string,
    format: string | undefined,
  ): Promise<ILive | IRefused> {
    const live =
      this.#lives.get(`${g.name}/${id}`) ?? (await this.#open(g, id, viewer));
    if (!isLive(live)) return live;
    this.#leaveOthers(live, viewer);
    this.#leaveFormats(live, viewer, format);
    return format === undefined ? live : this.#formatOf(live, format);
  }

  /** Ce qui est déjà ouvert, sans rien ouvrir. */
  #running(
    g: IGroup,
    id: string,
    format: string | undefined,
  ): ILive | IRefused {
    const live = this.#lives.get(`${g.name}/${id}`);
    if (live === undefined) return refused(404, "stopped", STOPPED);
    if (format === undefined || live.included.has(format)) return live;
    const known = live.formats.get(format);
    return known === undefined || serving(known).over !== null
      ? refused(404, "stopped", "fichier absent")
      : known;
  }

  /** Le second format d'un direct, lancé s'il ne l'est pas. */
  #formatOf(live: ILive, format: string): ILive | IRefused {
    if (live.included.has(format)) return live;
    const known = live.formats.get(format);
    if (known?.over === null) return known;
    if (live.producer.format === undefined)
      return refused(404, "unknown", UNKNOWN_FORMAT);
    const { group, id, producer } = live;
    const child = this.#create(group, id, producer, { live, format });
    child.before = known ?? null;
    live.formats.set(format, child);
    this.#tell(child, { type: "opened" }, "ouverture", "INFO");
    // Sinon, il part avec le lancement en cours (#launch).
    if (live.process !== null) void this.#launch(child);
    return child;
  }

  #create(
    group: IGroup,
    id: string,
    producer: IMediaLiveProducer,
    of?: { readonly live: ILive; readonly format: string },
  ): ILive {
    const key = `${group.name}/${id}`;
    return {
      key: of === undefined ? key : `${key}#${of.format}`,
      id,
      group,
      producer,
      parent: of?.live ?? null,
      format: of?.format ?? null,
      formats: new Map(),
      included: new Set(),
      viewers: new Map(),
      before: null,
      seenAt: this.clock.now(),
      launching: false,
      run: null,
      process: null,
      previous: null,
      closed: Promise.resolve(),
      ended: Promise.resolve(),
      attempts: 0,
      startNumber: 0,
      failures: 0,
      restarts: 0,
      cancelRestart: null,
      over: null,
    };
  }

  async #open(
    g: IGroup,
    id: string,
    viewer: string,
  ): Promise<ILive | IRefused> {
    const key = `${g.name}/${id}`;
    const opening = { group: g.name, id, cancelled: false };
    let producer: IMediaLiveProducer | null;
    this.#opening.add(opening);
    try {
      producer = await g.options.open(id);
    } catch (error) {
      this.log(`direct ${key} : ouverture — ${errorText(error)}`, "ERROR");
      return refused(502, "unreadable", "source illisible");
    } finally {
      this.#opening.delete(opening);
    }
    if (producer === null) return refused(404, "unknown", "direct inconnu");
    if (this.#terminated || opening.cancelled)
      return refused(503, "stopped", STOPPED);
    // Une autre demande l'a ouvert pendant l'attente : on le partage. À partir
    // d'ici, plus aucune attente avant l'inscription.
    const known = this.#lives.get(key);
    if (known !== undefined) return known;
    const live = this.#create(g, id, producer);
    this.#leaveOthers(live, viewer);
    const full = this.#makeRoomFor(g);
    if (full !== null) {
      this.#tell(
        live,
        { type: "full", ...full },
        `refusé, ${full.max} déjà regardé(s)`,
        "WARNING",
      );
      return {
        ...refused(
          503,
          "full",
          `déjà ${full.max} direct(s) regardé(s) : en fermer un`,
        ),
        full,
      };
    }
    this.#see(live, viewer);
    live.before = this.#endings.get(key) ?? null;
    this.#lives.set(key, live);
    this.#cancelTicker ??= this.clock.every(this.#settings().tickMs, () =>
      this.#tick(),
    );
    this.#tell(live, { type: "opened" }, "ouverture", "INFO");
    void this.#launch(live);
    return live;
  }

  /** Une place dans le groupe, dans ceux qui le contiennent, puis dans le service. */
  #makeRoomFor(g: IGroup): { group: string | null; max: number } | null {
    for (let at: IGroup | null = g; at !== null; at = at.within) {
      const { name, maxLives } = at;
      const inside = (l: ILive): boolean => {
        for (let x: IGroup | null = l.group; x !== null; x = x.within)
          if (x.name === name) return true;
        return false;
      };
      if (!this.#makeRoom(maxLives, inside))
        return { group: name, max: maxLives };
    }
    const { maxLives } = this.#settings();
    return this.#makeRoom(maxLives, () => true)
      ? null
      : { group: null, max: maxLives };
  }

  /** Libère une place parmi `among` si `max` est atteint ; `false` : impossible. */
  #makeRoom(max: number, among: (l: ILive) => boolean): boolean {
    const open = [...this.#lives.values()].filter(among);
    if (open.length < max) return true;
    let victim: ILive | null = null;
    for (const l of open)
      if (
        this.#present(l) === 0 &&
        (victim === null || l.seenAt < victim.seenAt)
      )
        victim = l;
    if (victim === null) return false;
    void this.#close(victim, "evicted", "place libérée");
    return true;
  }

  /** Attend que ce lecteur ait ses premiers segments, en le disant. */
  async #untilReady(
    target: ILive,
    options: IMediaLiveOpenOptions,
  ): Promise<IMediaLiveOpening> {
    const { readySegments, readyMs, pollMs } = target.group.settings;
    const need = Math.max(1, options.readySegments ?? readySegments);
    const from = this.clock.now();
    let said = "";
    for (;;) {
      // Relu à chaque tour : la sortie principale peut reprendre ce format.
      const live = serving(target);
      if (live.over !== null) return { ok: false, ...live.over };
      const source = readable(live);
      let segments = 0;
      if (source !== null) {
        const seen = await this.#count(source).catch(() => null);
        segments = seen?.segments ?? 0;
        if (seen !== null && segments >= need && seen.others)
          return { ok: true, playlist: seen.playlist, source };
      }
      const ms = this.clock.now() - from;
      if (options.onProgress !== undefined) {
        const step = live.run?.step ?? live.parent?.run?.step ?? null;
        const stage = this.#stageOf(live, segments);
        const now = `${stage}:${step}:${segments}`;
        if (now !== said)
          options.onProgress({ stage, step, segments, need, ms });
        said = now;
      }
      if (ms > readyMs) return refused(504, "late", "direct pas prêt");
      await new Promise<void>((resolve) => {
        this.clock.after(pollMs, resolve);
      });
    }
  }

  #stageOf(live: ILive, segments: number): IMediaLiveProgress["stage"] {
    if (segments > 0) return "buffering";
    const main = live.parent ?? live;
    if (main.process === null)
      for (const other of this.#closing.values())
        if (other !== main) return "waiting";
    return "opening";
  }

  /** Les segments de la liste principale ; `others` : chaque autre liste en a un. */
  async #count(
    source: ILiveSource,
  ): Promise<{ playlist: string; segments: number; others: boolean }> {
    const playlist = await readText(source, source.playlist);
    let segments = 0;
    let others = true;
    for (const [name, main] of mediaLists(source.playlist, playlist)) {
      const n = countSegments(
        name === source.playlist ? playlist : await readText(source, name),
      );
      if (main) segments = n;
      else others &&= n > 0;
    }
    return { playlist, segments, others };
  }

  /** Ce spectateur attend une réponse : il est là jusqu'à l'appel rendu. */
  #attend(target: ILive, viewer: string): () => void {
    const seen = [
      target,
      ...(target.parent === null ? [] : [target.parent]),
    ].map((live) => ({ live, presence: this.#see(live, viewer) }));
    for (const { presence } of seen) presence.pending++;
    return () => {
      for (const { live, presence } of seen) {
        presence.pending--;
        presence.at = this.clock.now();
        // Parti ailleurs entre-temps, il ne compte plus ici.
        if (live.viewers.get(viewer) === presence) live.seenAt = presence.at;
      }
    };
  }

  #viewerOf(asked: string | undefined): string {
    return asked !== undefined && VIEWER.test(asked) ? asked : "";
  }

  #see(live: ILive, viewer: string): IViewer {
    const now = this.clock.now();
    let presence = live.viewers.get(viewer);
    if (presence === undefined) {
      presence = { at: now, pending: 0 };
      live.viewers.set(viewer, presence);
    }
    presence.at = now;
    live.seenAt = now;
    return presence;
  }

  /** Combien de spectateurs se sont manifestés récemment. */
  #present(live: ILive): number {
    const now = this.clock.now();
    let n = 0;
    for (const v of live.viewers.values())
      if (v.pending > 0 || now - v.at < live.group.settings.freshMs) n++;
    return n;
  }

  /** Ce spectateur passe à `to` : ce qu'il quitte s'arrête si personne d'autre n'y est. */
  #leaveOthers(to: ILive, viewer: string): void {
    if (viewer === "" || to.group.options.oneLivePerViewer !== true) return;
    for (const live of this.#lives.values()) {
      if (live.key === to.key || live.group.options.oneLivePerViewer !== true)
        continue;
      if (!live.viewers.delete(viewer)) continue;
      if (this.#present(live) > 0) this.#leaveFormats(live, viewer);
      else void this.#close(live, "left", "quitté");
    }
  }

  /** Il ne lit plus les seconds formats de ce direct, sauf `kept`. */
  #leaveFormats(live: ILive, viewer: string, kept?: string): void {
    if (viewer === "" || live.group.options.oneLivePerViewer !== true) return;
    for (const f of live.formats.values())
      if (f.over === null && f.format !== kept && f.viewers.delete(viewer))
        if (f.viewers.size === 0) void this.#close(f, "left", NO_READER);
  }

  // ── Lancements ──

  /** Dit ce qui arrive : à l'application si elle écoute, sinon au journal. */
  #tell(
    live: ILive,
    event: MediaLiveEvent,
    line: string,
    severity: "INFO" | "WARNING" | "ERROR",
  ): void {
    const { producer, format } = live;
    if (producer.onEvent === undefined) {
      this.log(`direct ${live.key} : ${line}`, severity);
      return;
    }
    try {
      producer.onEvent(format === null ? event : { ...event, format });
    } catch (error) {
      this.log(`direct ${live.key} : onEvent — ${errorText(error)}`, "ERROR");
    }
  }

  /**
   * Ce que le relais lit : toujours le lancement EN COURS, pour qu'une attente
   * commencée avant une relance aboutisse après elle.
   */
  #sourceOf(target: ILive | undefined): ILiveSource | null {
    if (target === undefined) return null;
    return {
      playlist: LIVE_ENTRY,
      read: (name) => {
        const live = serving(target);
        // Fermé : l'attente du relais s'arrête là, sans aller à son terme.
        if (live.over !== null) return Promise.reject(new Error(STOPPED));
        const source = readable(live);
        return source === null
          ? Promise.resolve(null)
          : source.read(name === LIVE_ENTRY ? source.playlist : name);
      },
    };
  }

  /** Attend tous les arrêts en cours, y compris ceux qui commencent pendant l'attente. */
  async #allClosed(): Promise<void> {
    while (this.#closing.size > 0) await Promise.all(this.#closing.keys());
  }

  /** Ce qu'un lancement attend ; `false` : il n'a plus lieu d'être. */
  async #prepare(live: ILive): Promise<boolean> {
    if (live.parent !== null) {
      await live.closed;
      await live.before?.ended;
      // Jamais un numéro déjà vu : la suite du même format, fermé avant lui.
      live.startNumber = Math.max(
        live.startNumber,
        live.before?.startNumber ?? 0,
      );
      live.before = null;
      return live.over === null && live.parent.process !== null;
    }
    // Les seconds formats s'arrêtent avec le lancement qui les nourrissait.
    for (const f of live.formats.values()) {
      f.cancelRestart?.();
      f.cancelRestart = null;
      if (f.run !== null) this.#retire(f, f.run);
    }
    await Promise.all([
      this.#allClosed(),
      live.before?.ended,
      ...[...live.formats.values()].map((f) => f.closed),
    ]);
    live.before = null;
    if (!isOpen(live)) return false;
    if (live.previous !== null) {
      live.closed = this.#clear(live);
      await live.closed;
      live.group.relay.forget(live.id);
    }
    live.included.clear();
    await this.#allClosed();
    return isOpen(live);
  }

  async #launch(live: ILive): Promise<void> {
    if (live.launching || live.run !== null || live.over !== null) return;
    live.launching = true;
    try {
      if (!(await this.#prepare(live))) return;
    } finally {
      live.launching = false;
    }
    const abort = new AbortController();
    const now = this.clock.now();
    const run: IRun = {
      abort,
      startNumber: live.startNumber,
      startedAt: now,
      aliveAt: now,
      step: null,
      // Dans une promesse : une erreur levée tout de suite suit le même chemin.
      started: Promise.resolve().then(() => this.#start(live, handle)),
      lists: new Map(),
      observing: false,
      watching: false,
      over: false,
    };
    const handle: IMediaLiveRun = {
      id: live.id,
      attempt: ++live.attempts,
      startNumber: run.startNumber,
      get failures() {
        return live.failures;
      },
      signal: abort.signal,
      step: (name) => {
        run.step = name;
        run.aliveAt = this.clock.now();
      },
      end: (end = {}) => this.#ended(live, run, end),
    };
    live.run = run;
    try {
      const process = await run.started;
      if (run.over) return;
      if (process === "main" || process === null) {
        this.#withoutProcess(live, process);
        return;
      }
      live.process = process;
      for (const f of live.formats.values()) void this.#launch(f);
    } catch (error) {
      this.#ended(live, run, { detail: error });
    }
  }

  #start(
    live: ILive,
    run: IMediaLiveRun,
  ): Promise<IMediaLiveProcess | "main" | null> {
    const { producer, format } = live;
    return Promise.resolve(
      format === null
        ? producer.start(run)
        : (producer.format?.(format, run) ?? null),
    );
  }

  /** Un second format sans producteur : la sortie principale l'écrit, ou il n'existe pas. */
  #withoutProcess(live: ILive, why: "main" | null): void {
    const { parent, format } = live;
    if (parent === null || format === null) return;
    if (why === "main") {
      parent.included.add(format);
      void this.#close(live, "included", "écrit par la sortie principale");
    } else {
      // Pas gardé : son nom peut venir d'une adresse.
      parent.formats.delete(format);
      void this.#close(live, "unknown", UNKNOWN_FORMAT, 404);
    }
  }

  /** Un lancement est fini : relancé, ou abandonné avec sa raison. */
  #ended(live: ILive, run: IRun, end: IMediaLiveEnd): void {
    if (run.over) return;
    const { maxFailures, restartDelayMs } = live.group.settings;
    // Un producteur qui se relance sans jamais rien écrire finit en échec.
    const outcome =
      end.outcome === "restart" && live.restarts > maxFailures
        ? "failed"
        : (end.outcome ?? "failed");
    const detail =
      end.detail === undefined ? (end.reason ?? "") : errorText(end.detail);
    if (outcome === "restart") live.restarts++;
    else live.failures++;
    this.#tell(
      live,
      { type: "ended", outcome, failures: live.failures, detail },
      `${
        outcome === "refused"
          ? "refusé"
          : outcome === "restart"
            ? "relancé à sa demande"
            : `producteur arrêté (échec ${live.failures})`
      }${detail === "" ? "" : ` — ${detail}`}`,
      outcome === "restart" ? "INFO" : "WARNING",
    );
    // Fermé par l'application, en l'apprenant.
    if (isOver(run)) return;
    if (outcome === "refused") {
      void this.#close(
        live,
        "failed",
        end.reason ?? "direct indisponible",
        502,
      );
      return;
    }
    if (outcome === "failed" && live.failures > maxFailures) {
      void this.#close(live, "failed", end.reason ?? BROKEN, 502);
      return;
    }
    this.#retire(live, run);
    if (outcome === "restart") {
      void this.#launch(live);
      return;
    }
    live.cancelRestart = this.clock.after(
      end.delayMs ?? restartDelayMs * live.failures,
      () => {
        live.cancelRestart = null;
        void this.#launch(live);
      },
    );
  }

  /** Arrête un lancement ; `live.closed` tient sa fin. */
  #retire(live: ILive, run: IRun): void {
    run.over = true;
    if (live.process?.clear !== undefined) live.previous = live.process;
    live.run = null;
    live.process = null;
    run.abort.abort();
    // Autre lancement, autres segments : le relais rejuge tout.
    live.group.relay.forget(relayId(live));
    const closed = this.#bounded(live, this.#dispose(live, run));
    live.closed = closed;
    // Un second format ne tient pas la source : personne d'autre ne l'attend.
    if (live.parent !== null) return;
    this.#closing.set(closed, live);
    void closed.then(() => this.#closing.delete(closed));
  }

  async #dispose(live: ILive, run: IRun): Promise<void> {
    let process: IMediaLiveProcess | "main" | null;
    try {
      // Arrêté pendant son ouverture : on attend de l'avoir pour le fermer.
      process = await run.started;
    } catch {
      return; // jamais parti : rien à fermer
    }
    if (process === null || process === "main") return;
    const stays = process.clear !== undefined;
    if (stays) live.previous ??= process;
    // Un second format fermé peut revenir : il reprendra plus loin.
    const goesOn = (live.parent ?? live).over === null;
    try {
      if (goesOn && !stays) await this.#keepNumber(live, run, process.source);
      const next = await process.stop();
      if (typeof next === "number")
        live.startNumber = Math.max(live.startNumber, next);
      // Arrêté, il a fini d'écrire : la liste est la dernière.
      if (goesOn && stays) await this.#keepNumber(live, run, process.source);
    } catch (error) {
      this.log(`direct ${live.key} : arrêt — ${errorText(error)}`, "WARNING");
    }
  }

  /** Efface ce que le lancement d'avant a laissé. */
  async #clear(live: ILive): Promise<void> {
    const { previous } = live;
    live.previous = null;
    if (previous?.clear === undefined) return;
    try {
      await this.#bounded(live, Promise.resolve(previous.clear()));
    } catch (error) {
      this.log(
        `direct ${live.key} : effacement — ${errorText(error)}`,
        "WARNING",
      );
    }
  }

  /** Retient où en est la numérotation, avant que ses fichiers ne s'effacent. */
  async #keepNumber(
    live: ILive,
    run: IRun,
    source: ILiveSource,
  ): Promise<void> {
    let cancel = (): void => undefined;
    const late = new Promise<void>((resolve) => {
      cancel = this.clock.after(LAST_READ_MS, resolve);
    });
    // Une lecture qui échoue ou ne répond pas : ce que la surveillance a vu suffit.
    await Promise.race([
      this.#readLists(run, source).catch(() => undefined),
      late,
    ]);
    cancel();
    for (const { next } of run.lists.values())
      live.startNumber = Math.max(live.startNumber, next ?? 0);
  }

  /** Un arrêt qui ne finit pas ne bloque pas les autres directs. */
  async #bounded(live: ILive, work: Promise<void>): Promise<void> {
    const { stopMs } = this.#settings();
    let cancel = (): void => undefined;
    const late = new Promise<void>((resolve) => {
      cancel = this.clock.after(stopMs, () => {
        this.log(
          `direct ${live.key} : producteur pas arrêté après ${stopMs} ms`,
          "WARNING",
        );
        resolve();
      });
    });
    try {
      await Promise.race([work, late]);
    } finally {
      cancel();
    }
  }

  /** Ferme un direct ou un second format ; tenue quand tout est arrêté et effacé. */
  #close(
    live: ILive,
    cause: MediaLiveClosing,
    reason: string,
    status: IOver["status"] = 503,
  ): Promise<void> {
    if (live.over !== null) return live.ended;
    this.#halt(live, { status, cause, reason });
    if (live.parent === null) {
      this.#lives.delete(live.key);
      this.#endings.set(live.key, live);
      for (const f of live.formats.values())
        if (f.over === null) this.#halt(f, { status, cause, reason });
      if (this.#lives.size === 0) {
        this.#cancelTicker?.();
        this.#cancelTicker = null;
      }
      live.ended = this.#finish(live);
    } else live.ended = live.closed;
    this.#tell(
      live,
      { type: "closed", cause, reason },
      `fermé (${reason})`,
      "INFO",
    );
    return live.ended;
  }

  #halt(live: ILive, over: IOver): void {
    live.over = over;
    live.cancelRestart?.();
    live.cancelRestart = null;
    if (live.run !== null) this.#retire(live, live.run);
    live.group.relay.forget(relayId(live));
  }

  async #finish(live: ILive): Promise<void> {
    await Promise.all([
      live.before?.ended,
      live.closed,
      ...[...live.formats.values()].map((f) => f.closed),
    ]);
    live.before = null;
    await this.#clear(live);
    if (this.#endings.get(live.key) === live) this.#endings.delete(live.key);
  }

  // ── Surveillance ──

  #tick(): void {
    const now = this.clock.now();
    for (const live of this.#lives.values()) {
      const { graceMs } = live.group.settings;
      this.#forgetAbsent(live, now);
      if (now - live.seenAt >= graceMs) {
        void this.#close(live, "idle", "plus aucun spectateur");
        continue;
      }
      for (const f of live.formats.values()) {
        if (f.over !== null) continue;
        this.#forgetAbsent(f, now);
        if (f.viewers.size === 0) void this.#close(f, "idle", NO_READER);
        else this.#supervise(f, now);
      }
      this.#supervise(live, now);
    }
  }

  #forgetAbsent(live: ILive, now: number): void {
    for (const [name, v] of live.viewers) {
      if (v.pending > 0) live.seenAt = now;
      else if (now - v.at >= live.group.settings.graceMs)
        live.viewers.delete(name);
    }
  }

  #supervise(live: ILive, now: number): void {
    const { run, process } = live;
    if (run === null) return;
    // Jugé AVANT de relire, et sans attendre la lecture : une source qui ne
    // répond plus est muette elle aussi.
    const why =
      process?.watch === undefined ? this.#silence(live, run, now) : null;
    if (why !== null) {
      this.#ended(live, run, { reason: BROKEN, detail: why });
      return;
    }
    if (process === null) return;
    void this.#observe(live, run, process.source);
    void this.#watch(live, run, process);
  }

  async #watch(
    live: ILive,
    run: IRun,
    process: IMediaLiveProcess,
  ): Promise<void> {
    if (run.watching || process.watch === undefined) return;
    run.watching = true;
    try {
      await process.watch();
    } catch (error) {
      this.log(
        `direct ${live.key} : surveillance — ${errorText(error)}`,
        "WARNING",
      );
    } finally {
      run.watching = false;
    }
  }

  #hasStarted(run: IRun): boolean {
    for (const l of run.lists.values())
      if (l.main && l.next !== null) return true;
    return false;
  }

  /** Pourquoi ce lancement est à refaire ; `null` : il avance. */
  #silence(live: ILive, run: IRun, now: number): string | null {
    const { openingMs, silentMs, stallMs, tickMs } = live.group.settings;
    if (!this.#hasStarted(run))
      return now - run.aliveAt > openingMs
        ? `aucun segment après ${openingMs} ms`
        : null;
    // Une liste a 1,5 fois sa durée cible pour gagner un segment (RFC 8216
    // §6.2.1) ; on ne la relit que tous les `tickMs`.
    const patience = (limit: number, l: IList): number =>
      Math.max(limit, 1.5 * l.targetMs + tickMs);
    const open = [...run.lists.values()].filter((l) => !l.closed);
    if (open.length === 0) return null;
    if (open.every((l) => now - l.at > patience(silentMs, l)))
      return "plus aucune liste n'avance";
    if (open.some((l) => l.main && now - l.at > patience(stallMs, l)))
      return "la liste principale n'avance plus";
    return null;
  }

  /** Relève les listes ; une seule relève à la fois par lancement. */
  async #observe(live: ILive, run: IRun, source: ILiveSource): Promise<void> {
    if (run.observing) return;
    run.observing = true;
    try {
      const started = this.#hasStarted(run);
      const advanced = await this.#readLists(run, source);
      if (run.over || !advanced) return;
      live.failures = 0;
      live.restarts = 0;
      if (!started) {
        const ms = this.clock.now() - run.startedAt;
        this.#tell(live, { type: "ready", ms }, `prêt en ${ms} ms`, "INFO");
      }
    } catch (error) {
      this.log(`direct ${live.key} : relève — ${errorText(error)}`, "DEBUG");
    } finally {
      run.observing = false;
    }
  }

  /** Relit les listes du lancement ; `true` : la principale a avancé. */
  async #readLists(run: IRun, source: ILiveSource): Promise<boolean> {
    const entry = await readText(source, source.playlist);
    if (entry === "") return false;
    const names = [...mediaLists(source.playlist, entry)];
    const texts = await Promise.all(
      names.map(async ([name]) =>
        name === source.playlist ? entry : readText(source, name),
      ),
    );
    const now = this.clock.now();
    const lists = new Map<string, IList>();
    let advanced = false;
    for (const [i, [name, main]] of names.entries()) {
      const text = texts[i] ?? "";
      const known = run.lists.get(name);
      const list: IList = known ?? {
        main,
        next: null,
        at: run.startedAt,
        targetMs: 0,
        closed: false,
      };
      const next = nextSequence(text);
      // Le numéro de départ, tel quel : la liste d'un lancement précédent,
      // pas encore effacée.
      if (next !== null && next !== (list.next ?? run.startNumber)) {
        list.next = next;
        list.at = now;
        advanced ||= main;
      }
      const target = /^#EXT-X-TARGETDURATION:(\d+)/m.exec(text)?.[1];
      if (target !== undefined) list.targetMs = Number(target) * 1000;
      list.closed = /^#EXT-X-ENDLIST/m.test(text);
      lists.set(name, list);
    }
    run.lists = lists;
    return advanced;
  }
}
