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
 *
 * Le service ne connaît pas le producteur (encodeur, réception directe) : il
 * est fourni par l'application ({@link IMediaLiveProducer}).
 */
import { Service, injectable, parseModuleConfig } from "nodefony";
import type { Module } from "nodefony";
import { nextSequence } from "../format/index";
import { LIVE_ENTRY, createHlsLiveRelay } from "../server/index";
import type {
  HlsQuery,
  IHlsLiveRelay,
  IHlsReply,
  ILiveSource,
} from "../server/index";
import { mediaLiveConfigSchema } from "./config";
import type { IMediaLiveConfig } from "./config";
import type {
  IMediaClock,
  IMediaLive,
  IMediaLiveEnd,
  IMediaLiveGroup,
  IMediaLiveProcess,
  IMediaLiveProducer,
  IMediaLiveStatus,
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
  started: Promise<IMediaLiveProcess>;
  lists: Map<string, IList>;
  observing: boolean;
  over: boolean;
}

interface IGroup {
  readonly name: string;
  readonly options: IMediaLiveGroup;
  readonly settings: IMediaLiveConfig;
  readonly maxLives: number;
  readonly relay: IHlsLiveRelay;
}

interface ILive {
  readonly key: string;
  readonly id: string;
  readonly group: IGroup;
  readonly producer: IMediaLiveProducer;
  readonly viewers: Map<string, IViewer>;
  seenAt: number;
  run: IRun | null;
  process: IMediaLiveProcess | null;
  /** Fin du dernier lancement arrêté. */
  closed: Promise<void>;
  attempts: number;
  startNumber: number;
  failures: number;
  /** Relances voulues par le producteur, depuis le dernier segment. */
  restarts: number;
  cancelRestart: (() => void) | null;
  /** Fermé, et ce qu'on en dit à ceux qui attendaient. */
  over: { readonly status: number; readonly reason: string } | null;
}

const isLive = (v: ILive | IHlsReply): v is ILive => "producer" in v;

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
]);

/** Les réglages propres à un groupe ; une clé inconnue reste, et sera refusée. */
const ownSettings = (options: IMediaLiveGroup): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(options).filter(
      ([key, value]) => value !== undefined && !NOT_SETTINGS.has(key),
    ),
  );

@injectable()
export class MediaLiveService extends Service implements IMediaLive {
  readonly module: Module;
  /** Remplaçable par une sous-classe (tests). */
  protected readonly clock: IMediaClock = SYSTEM_CLOCK;
  readonly #groups = new Map<string, IGroup>();
  readonly #lives = new Map<string, ILive>();
  /**
   * Arrêts en cours. Un lancement les attend tous : une source qui n'accepte
   * qu'un nombre limité de flux compterait encore celui qui se ferme.
   */
  readonly #closing = new Set<Promise<void>>();
  #config: IMediaLiveConfig | null = null;
  #cancelTicker: (() => void) | null = null;
  /** Avance à chaque arrêt demandé : une ouverture commencée avant y renonce. */
  #epoch = 0;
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
    this.#groups.set(group, {
      name: group,
      options,
      settings,
      maxLives: options.maxLives ?? Number.POSITIVE_INFINITY,
      relay: createHlsLiveRelay({
        open: (id) =>
          Promise.resolve(this.#sourceOf(this.#lives.get(`${group}/${id}`))),
        onError: (id, error) => {
          // Un direct fermé pendant une attente : la réponse dit déjà pourquoi.
          if (!this.#lives.has(`${group}/${id}`)) return;
          this.log(
            `direct ${group}/${id} illisible : ${errorText(error)}`,
            "ERROR",
          );
        },
        readySegments: settings.readySegments,
        readyMs: settings.readyMs,
        pollMs: settings.pollMs,
        keep: base.maxLives * 2,
      }),
    });
  }

  async respond(
    group: string,
    id: string,
    file: string,
    query: HlsQuery = {},
    range?: string,
  ): Promise<IHlsReply> {
    const g = this.#groups.get(group);
    if (g === undefined) return refusal(404, "groupe inconnu");
    const viewer = this.#viewerOf(query["viewer"]);
    let live = this.#lives.get(`${group}/${id}`);
    if (live === undefined) {
      // Seul le manifeste d'entrée ouvre : un lecteur oublié, qui relit encore
      // sa liste, ne rouvre pas un direct fermé.
      if (file !== LIVE_ENTRY) return refusal(404, STOPPED);
      const opened = await this.#open(g, id, viewer);
      if (!isLive(opened)) return opened;
      live = opened;
    } else if (file === LIVE_ENTRY) this.#leaveOthers(live, viewer);

    const presence = this.#see(live, viewer);
    presence.pending++;
    try {
      if (live.process === null && file !== LIVE_ENTRY)
        // Un lecteur HLS réessaie sur un 5xx (RFC 9110 §15.6.4, §10.2.3).
        return refusal(503, "le direct reprend", { "retry-after": "1" });
      const reply = await g.relay.respond(id, file, query, range);
      return live.over === null || reply.status < 400
        ? reply
        : refusal(live.over.status, live.over.reason);
    } finally {
      presence.pending--;
      presence.at = this.clock.now();
      // Parti ailleurs entre-temps, il ne compte plus ici.
      if (live.viewers.get(viewer) === presence) live.seenAt = presence.at;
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
      failures: live.failures,
      attempts: live.attempts,
    }));
  }

  async stop(group: string, id?: string): Promise<void> {
    this.#epoch++;
    await Promise.all(
      [...this.#lives.values()]
        .filter((l) => l.group.name === group && (id ?? l.id) === l.id)
        .map((l) => this.#close(l, STOPPED)),
    );
  }

  async stopAll(): Promise<void> {
    this.#epoch++;
    for (const live of this.#lives.values()) void this.#close(live, STOPPED);
    // Aussi les arrêts commencés avant celui-ci.
    await this.#allClosed();
  }

  // ── Ouverture et présence ──

  async #open(
    g: IGroup,
    id: string,
    viewer: string,
  ): Promise<ILive | IHlsReply> {
    const epoch = this.#epoch;
    const key = `${g.name}/${id}`;
    let producer: IMediaLiveProducer | null;
    try {
      producer = await g.options.open(id);
    } catch (error) {
      this.log(`direct ${key} : ouverture — ${errorText(error)}`, "ERROR");
      return refusal(502, "source illisible");
    }
    if (producer === null) return refusal(404, "direct inconnu");
    if (this.#terminated || epoch !== this.#epoch) return refusal(503, STOPPED);
    // Une autre demande l'a ouvert pendant l'attente : on le partage. À partir
    // d'ici, plus aucune attente avant l'inscription.
    const known = this.#lives.get(key);
    if (known !== undefined) return known;
    this.#leaveOthers({ key, group: g }, viewer);
    const inGroup = (l: ILive): boolean => l.group === g;
    const full =
      this.#makeRoom(g.maxLives, inGroup) ??
      this.#makeRoom(this.#settings().maxLives, () => true);
    if (full !== null) {
      this.log(`direct ${key} : refusé, ${full} déjà regardé(s)`, "WARNING");
      return refusal(503, `déjà ${full} direct(s) regardé(s) : en fermer un`);
    }
    const now = this.clock.now();
    const live: ILive = {
      key,
      id,
      group: g,
      producer,
      viewers: new Map([[viewer, { at: now, pending: 0 }]]),
      seenAt: now,
      run: null,
      process: null,
      closed: Promise.resolve(),
      attempts: 0,
      startNumber: 0,
      failures: 0,
      restarts: 0,
      cancelRestart: null,
      over: null,
    };
    this.#lives.set(key, live);
    this.#cancelTicker ??= this.clock.every(this.#settings().tickMs, () =>
      this.#tick(),
    );
    this.log(`direct ${key} : ouverture`, "INFO");
    void this.#launch(live);
    return live;
  }

  /** Libère une place parmi `among` si `max` est atteint ; rend `max` si c'est impossible. */
  #makeRoom(max: number, among: (l: ILive) => boolean): number | null {
    const open = [...this.#lives.values()].filter(among);
    if (open.length < max) return null;
    let victim: ILive | null = null;
    for (const l of open)
      if (!this.#watched(l) && (victim === null || l.seenAt < victim.seenAt))
        victim = l;
    if (victim === null) return max;
    void this.#close(victim, "place libérée");
    return null;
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

  #watched(live: ILive): boolean {
    const now = this.clock.now();
    for (const v of live.viewers.values())
      if (v.pending > 0 || now - v.at < live.group.settings.freshMs)
        return true;
    return false;
  }

  /** Ce spectateur passe à `to` : ce qu'il quitte s'arrête si personne d'autre n'y est. */
  #leaveOthers(to: Pick<ILive, "key" | "group">, viewer: string): void {
    if (viewer === "" || to.group.options.oneLivePerViewer !== true) return;
    for (const live of this.#lives.values()) {
      if (live.key === to.key || live.group.options.oneLivePerViewer !== true)
        continue;
      if (live.viewers.delete(viewer) && !this.#watched(live))
        void this.#close(live, "quitté");
    }
  }

  // ── Lancements ──

  /**
   * Ce que le relais lit : toujours le lancement EN COURS, pour qu'une attente
   * commencée avant une relance aboutisse après elle.
   */
  #sourceOf(live: ILive | undefined): ILiveSource | null {
    if (live === undefined) return null;
    return {
      playlist: LIVE_ENTRY,
      read: (name) => {
        // Fermé : l'attente du relais s'arrête là, sans aller à son terme.
        if (live.over !== null) return Promise.reject(new Error(STOPPED));
        const source = live.process?.source;
        return source === undefined
          ? Promise.resolve(null)
          : source.read(name === LIVE_ENTRY ? source.playlist : name);
      },
    };
  }

  /** Attend tous les arrêts en cours, y compris ceux qui commencent pendant l'attente. */
  async #allClosed(): Promise<void> {
    while (this.#closing.size > 0) await Promise.all(this.#closing);
  }

  async #launch(live: ILive): Promise<void> {
    await this.#allClosed();
    if (live.over !== null) return;
    const { startNumber } = live;
    const abort = new AbortController();
    const attempt = ++live.attempts;
    const run: IRun = {
      abort,
      startNumber,
      startedAt: this.clock.now(),
      // Dans une promesse : une erreur levée tout de suite suit le même chemin.
      started: Promise.resolve().then(() =>
        live.producer.start({
          id: live.id,
          attempt,
          startNumber,
          signal: abort.signal,
          end: (end = {}) => this.#ended(live, run, end),
        }),
      ),
      lists: new Map(),
      observing: false,
      over: false,
    };
    live.run = run;
    try {
      const process = await run.started;
      if (!run.over) live.process = process;
    } catch (error) {
      this.#ended(live, run, { detail: error });
    }
  }

  /** Un lancement est fini : relancé, ou abandonné avec sa raison. */
  #ended(live: ILive, run: IRun, end: IMediaLiveEnd): void {
    if (run.over) return;
    const { maxFailures, restartDelayMs } = live.group.settings;
    const outcome = end.outcome ?? "failed";
    const detail =
      end.detail === undefined ? (end.reason ?? "") : errorText(end.detail);
    const said = detail === "" ? "" : ` — ${detail}`;
    if (outcome === "refused") {
      this.log(`direct ${live.key} : refusé${said}`, "WARNING");
      void this.#close(live, end.reason ?? "direct indisponible", 502);
      return;
    }
    // Un producteur qui se relance sans jamais rien écrire finit en échec.
    if (outcome === "restart" && live.restarts <= maxFailures) {
      live.restarts++;
      this.log(`direct ${live.key} : relancé à sa demande${said}`, "INFO");
      this.#retire(live, run);
      void this.#launch(live);
      return;
    }
    live.failures++;
    this.log(
      `direct ${live.key} : producteur arrêté (échec ${live.failures})${said}`,
      "WARNING",
    );
    if (live.failures > maxFailures) {
      void this.#close(live, end.reason ?? BROKEN, 502);
      return;
    }
    this.#retire(live, run);
    live.cancelRestart = this.clock.after(
      restartDelayMs * live.failures,
      () => {
        live.cancelRestart = null;
        void this.#launch(live);
      },
    );
  }

  /** Arrête un lancement ; `live.closed` tient sa fin. */
  #retire(live: ILive, run: IRun): void {
    run.over = true;
    live.run = null;
    live.process = null;
    run.abort.abort();
    // Autre lancement, autres segments : le relais rejuge tout.
    live.group.relay.forget(live.id);
    const closed = this.#bounded(live, this.#dispose(live, run));
    live.closed = closed;
    this.#closing.add(closed);
    void closed.then(() => this.#closing.delete(closed));
  }

  async #dispose(live: ILive, run: IRun): Promise<void> {
    let process: IMediaLiveProcess;
    try {
      // Arrêté pendant son ouverture : on attend de l'avoir pour le fermer.
      process = await run.started;
    } catch {
      return; // jamais parti : rien à fermer
    }
    try {
      if (live.over === null) await this.#keepNumber(live, run, process.source);
      await process.stop();
    } catch (error) {
      this.log(`direct ${live.key} : arrêt — ${errorText(error)}`, "WARNING");
    }
  }

  /** Retient où en est la numérotation, avant que le producteur n'efface ses fichiers. */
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
    await Promise.race([work, late]);
    cancel();
  }

  /** Ferme un direct ; tenue quand son producteur est arrêté. */
  #close(live: ILive, reason: string, status = 503): Promise<void> {
    if (live.over !== null) return live.closed;
    live.over = { status, reason };
    this.#lives.delete(live.key);
    live.cancelRestart?.();
    live.cancelRestart = null;
    if (live.run !== null) this.#retire(live, live.run);
    live.group.relay.forget(live.id);
    if (this.#lives.size === 0) {
      this.#cancelTicker?.();
      this.#cancelTicker = null;
    }
    this.log(`direct ${live.key} : fermé (${reason})`, "INFO");
    return live.closed;
  }

  // ── Surveillance ──

  #tick(): void {
    const now = this.clock.now();
    for (const live of this.#lives.values()) {
      const { graceMs } = live.group.settings;
      for (const [name, v] of live.viewers) {
        if (v.pending > 0) live.seenAt = now;
        else if (now - v.at >= graceMs) live.viewers.delete(name);
      }
      if (now - live.seenAt >= graceMs) {
        void this.#close(live, "plus aucun spectateur");
        continue;
      }
      const { run, process } = live;
      if (run === null) continue;
      // Jugé AVANT de relire, et sans attendre la lecture : une source qui ne
      // répond plus est muette elle aussi.
      const why = this.#silence(live, run, now);
      if (why === null) {
        if (process !== null) void this.#observe(live, run, process.source);
      } else this.#ended(live, run, { reason: BROKEN, detail: why });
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
      return now - run.startedAt > openingMs
        ? `aucun segment ${openingMs} ms après son lancement`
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
      if (!started)
        this.log(
          `direct ${live.key} : prêt en ${this.clock.now() - run.startedAt} ms`,
          "INFO",
        );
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
