/**
 * Le moteur de lecture (`media/web/player`, ADR `0035-media-lecteur-generique.md`, D0,
 * D1, D4) sous Node : une fausse `<video>`, un faux hls.js, une fausse
 * horloge. Ce qui se prouve ici : le choix du moteur, le contrat d'URL avec le
 * serveur, les relances bornées, le chien de garde, les déplacements réparés,
 * les pistes son par relance. La lecture réelle (décodage, PAFF, images à
 * l'écran) se prouve au banc Chrome.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PlayerError,
  createNativeEngine,
  createPlayer,
  entryUrl,
  forgetPaffProbes,
  hlsAudioRelay,
  manifestUrl,
  probePaff,
  withQuery,
} from "../src/web/player/index";
import type {
  HlsClass,
  IEngineHost,
  IPlayer,
  IPlayerClock,
  IPlayerEvents,
  IPlayerOptions,
  IPlayerState,
} from "../src/web/player/index";

// ── Faux décor ──

/** Des plages de temps (`buffered`, `seekable`). */
const ranges = (list: readonly (readonly [number, number])[]) => ({
  length: list.length,
  start: (i: number) => list[i]?.[0] ?? 0,
  end: (i: number) => list[i]?.[1] ?? 0,
});

class FakeVideo extends EventTarget {
  private source = "";
  currentTime = 0;
  playbackRate = 1;
  duration = Number.NaN;
  muted = false;
  paused = true;
  ended = false;
  readyState = 0;
  seeking = false;
  error: { code: number; message: string } | null = null;
  frames = 0;
  plays = 0;
  loads = 0;
  nativeType = "";
  seekable = ranges([]);
  buffered = ranges([]);
  frameCallbacks: (() => void)[] = [];
  getVideoPlaybackQuality: (() => { totalVideoFrames: number }) | undefined =
    () => ({ totalVideoFrames: this.frames });
  requestVideoFrameCallback: ((run: () => void) => number) | undefined =
    undefined;
  get src(): string {
    return this.source;
  }
  set src(url: string) {
    this.source = url;
    this.frames = 0;
  }
  canPlayType(): string {
    return this.nativeType;
  }
  hasAttribute(name: string): boolean {
    return name === "src" && this.source !== "";
  }
  removeAttribute(name: string): void {
    if (name === "src") this.source = "";
  }
  load(): void {
    this.loads++;
    this.frames = 0;
  }
  play(): Promise<void> {
    this.plays++;
    this.paused = false;
    this.fire("play");
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
    this.fire("pause");
  }
  fire(type: string): void {
    this.dispatchEvent(new Event(type));
  }
  /** Une image décodée et montrée. */
  draw(n = 1): void {
    this.frames += n;
    this.readyState = 4;
    for (const run of this.frameCallbacks.splice(0)) run();
    this.fire("timeupdate");
  }
}
const asVideo = (fake: FakeVideo) => fake as unknown as HTMLVideoElement;

/** Fin du vidage demandé par un déplacement : les images, depuis le segment visé (10 s). */
const OURS = { type: "video", start: 10, end: Number.POSITIVE_INFINITY };

/** Une horloge qu'on avance à la main. */
class FakeClock implements IPlayerClock {
  t = 0;
  private tasks: { at: number; run: () => void; live: boolean }[] = [];
  now = (): number => this.t;
  schedule = (run: () => void, ms: number): (() => void) => {
    const task = { at: this.t + ms, run, live: true };
    this.tasks.push(task);
    return () => {
      task.live = false;
    };
  };
  /** La machine dort : rien ne court, les tâches échues partent au réveil. */
  sleep(ms: number): void {
    this.t += ms;
    for (const task of this.tasks) task.at = Math.max(task.at, this.t);
  }
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      const next = this.tasks
        .filter((x) => x.live && x.at <= end)
        .reduce<{ at: number; run: () => void; live: boolean } | null>(
          (a, b) => (a === null || b.at < a.at ? b : a),
          null,
        );
      if (next === null) break;
      next.live = false;
      this.t = next.at;
      next.run();
    }
    this.t = end;
    this.tasks = this.tasks.filter((x) => x.live);
  }
}

type Handler = (event: string, data: unknown) => void;
interface ILoaderContextLike {
  url: string;
  frag: {
    sn: number | "initSegment";
    type: string;
    start?: number;
    duration?: number;
    tagList?: string[][];
    level?: number;
    cc?: number;
  };
}
interface IFakeLoader {
  load(context: ILoaderContextLike, config: object, callbacks: object): void;
}

class FakeLoader {
  static urls: string[] = [];
  stats = {};
  context = null;
  load(context: ILoaderContextLike): void {
    FakeLoader.urls.push(context.url);
  }
  abort(): void {}
  destroy(): void {}
}

class FakeHls {
  static instances: FakeHls[] = [];
  static supported = true;
  static isSupported(): boolean {
    return FakeHls.supported;
  }
  static Events = {
    ERROR: "hlsError",
    MANIFEST_PARSED: "hlsManifestParsed",
    LEVEL_LOADED: "hlsLevelLoaded",
    LEVEL_UPDATED: "hlsLevelUpdated",
    BUFFER_APPENDING: "hlsBufferAppending",
    BUFFER_APPENDED: "hlsBufferAppended",
    BUFFER_FLUSHING: "hlsBufferFlushing",
    BUFFER_FLUSHED: "hlsBufferFlushed",
    MEDIA_DETACHING: "hlsMediaDetaching",
    FRAG_LOADED: "hlsFragLoaded",
    FRAG_BUFFERED: "hlsFragBuffered",
    AUDIO_TRACKS_UPDATED: "hlsAudioTracksUpdated",
    AUDIO_TRACK_SWITCHING: "hlsAudioTrackSwitching",
    AUDIO_TRACK_SWITCHED: "hlsAudioTrackSwitched",
  };
  static ErrorTypes = {
    NETWORK_ERROR: "networkError",
    MEDIA_ERROR: "mediaError",
    MUX_ERROR: "muxError",
  };
  static DefaultConfig = { loader: FakeLoader };
  readonly handlers = new Map<string, Handler[]>();
  url = "";
  media: unknown = null;
  destroyed = false;
  recovered = 0;
  liveSyncPosition: number | null = null;
  latency = 0;
  /** La qualité gardée : au départ (`loadLevel`), puis à chaud (`nextLevel`). */
  loadLevel = -1;
  nextLevel = -1;
  /** Les pistes demandées par `hls.audioTrack = n`, dans l'ordre. */
  readonly audioTrackSets: number[] = [];
  set audioTrack(id: number) {
    this.audioTrackSets.push(id);
  }
  /** Les pistes son, avec la liste gardée de chacune (`details`). */
  audioTracks: {
    name: string;
    lang?: string;
    attrs: Record<string, string>;
    details?: { live: boolean };
  }[] = [];
  /** Évènements émis par le moteur lui-même (`hls.trigger`). */
  readonly triggered: string[] = [];
  trigger(event: string, data: unknown): void {
    this.triggered.push(event);
    this.emit(event, data);
  }
  /** Où hls.js vise tant qu'aucun tampon n'est là, puis `currentTime`. */
  startPosition: number;
  hasEnoughToStart = false;
  constructor(readonly config: Record<string, unknown>) {
    this.startPosition = Number(config["startPosition"] ?? -1);
    FakeHls.instances.push(this);
  }
  on(event: string, run: Handler): void {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), run]);
  }
  off(event: string, run: Handler): void {
    this.handlers.set(
      event,
      (this.handlers.get(event) ?? []).filter((h) => h !== run),
    );
  }
  emit(event: string, data: unknown): void {
    for (const run of this.handlers.get(event) ?? []) run(event, data);
  }
  loadSource(url: string): void {
    this.url = url;
  }
  attachMedia(media: unknown): void {
    this.media = media;
  }
  recoverMediaError(): void {
    this.recovered++;
  }
  stopped = 0;
  readonly startLoads: number[] = [];
  startLoad(t: number): void {
    this.startLoads.push(t);
  }
  stopLoad(): void {
    this.stopped++;
  }
  destroy(): void {
    this.destroyed = true;
    // Comme hls.js : la vidéo détachée est vidée, plus aucune image.
    if (this.media instanceof FakeVideo) this.media.readyState = 0;
  }
  /** Le chargeur de segments posé par le moteur. */
  loader(): IFakeLoader {
    const L = this.config["fLoader"] as new (config: object) => IFakeLoader;
    return new L(this.config);
  }
  fatal(type: string, details = "x"): void {
    this.emit(FakeHls.Events.ERROR, { fatal: true, type, details });
  }
  /** Les segments d'une VOD de segments de `d` secondes. */
  segments(count: number, d = 6): void {
    this.emit(FakeHls.Events.LEVEL_LOADED, {
      details: {
        fragments: [
          { sn: "initSegment", start: 0 },
          ...Array.from({ length: count }, (_, i) => ({ sn: i, start: i * d })),
        ],
      },
    });
  }
}
const lastHls = (): FakeHls => {
  const h = FakeHls.instances.at(-1);
  if (h === undefined) throw new Error("aucun hls.js créé");
  return h;
};

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

interface IRig {
  video: FakeVideo;
  clock: FakeClock;
  player: IPlayer;
  states: IPlayerState[];
  events: { type: keyof IPlayerEvents; event: unknown }[];
}

async function rig(
  options: Partial<IPlayerOptions> = {},
  setup: (video: FakeVideo) => void = () => undefined,
): Promise<IRig> {
  const video = new FakeVideo();
  setup(video);
  const clock = new FakeClock();
  const player = createPlayer(asVideo(video), {
    source: { url: "/hls/master.m3u8", live: false },
    loadHls: () => Promise.resolve(FakeHls as unknown as HlsClass),
    clock,
    ...options,
  });
  const states: IPlayerState[] = [];
  const events: IRig["events"] = [];
  player.subscribe((s) => states.push(s));
  player.on("error", (event) => events.push({ type: "error", event }));
  player.on("retry", (event) => events.push({ type: "retry", event }));
  player.on("firstframe", (event) =>
    events.push({ type: "firstframe", event }),
  );
  await flush();
  return { video, clock, player, states, events };
}

/** Fait jouer la vidéo jusqu'à sa première image. */
function firstImage(r: IRig, after = 800): void {
  r.clock.advance(after);
  r.video.draw();
}

beforeEach(() => {
  FakeHls.instances = [];
  FakeHls.supported = true;
  FakeLoader.urls = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// ── Le contrat d'URL (ADR § d) ──

describe("player — contrat d'URL avec le serveur", () => {
  it("ajoute une requête avant le fragment, qu'il y en ait déjà une ou non", () => {
    expect(withQuery("/a.m3u8", "x=1")).toBe("/a.m3u8?x=1");
    expect(withQuery("/a.m3u8?v=2", "x=1")).toBe("/a.m3u8?v=2&x=1");
    expect(withQuery("/a.m3u8?v=2#t", "x=1")).toBe("/a.m3u8?v=2&x=1#t");
    expect(withQuery("/a.m3u8", "")).toBe("/a.m3u8");
  });

  it("déclare la capacité PAFF sur le manifeste, rien sans capacité", () => {
    expect(manifestUrl("/m.m3u8", "none")).toBe("/m.m3u8?paff=none");
    expect(manifestUrl("/m.m3u8?v=1", "native")).toBe(
      "/m.m3u8?v=1&paff=native",
    );
    expect(manifestUrl("/m.m3u8")).toBe("/m.m3u8");
  });

  it("le segment d'arrivée : `entry=1&at=<ms>` arrondi et jamais négatif, `entry=1` sans instant", () => {
    expect(entryUrl("/3.ts", 1234.6)).toBe("/3.ts?entry=1&at=1235");
    expect(entryUrl("/3.ts", -5)).toBe("/3.ts?entry=1&at=0");
    expect(entryUrl("/3.ts", null)).toBe("/3.ts?entry=1");
  });
});

// ── Choix du moteur ──

describe("player — choix du moteur", () => {
  it('`engine: "native"` : le HLS natif, manifeste avec la capacité PAFF, hls.js jamais chargé', async () => {
    let loaded = 0;
    const r = await rig(
      {
        paff: "native",
        engine: "native",
        loadHls: () => {
          loaded++;
          return Promise.resolve(FakeHls as unknown as HlsClass);
        },
      },
      (v) => {
        v.nativeType = "maybe";
      },
    );
    expect(r.player.state.engine).toBe("native");
    expect(r.video.src).toBe("/hls/master.m3u8?paff=native");
    expect(loaded).toBe(0);
    expect(r.video.plays).toBe(1);
  });

  it("MSE et HLS natif à la fois (Safari, Chrome récent) : hls.js, quel que soit le navigateur", async () => {
    vi.stubGlobal("navigator", { vendor: "Apple Computer, Inc." });
    const r = await rig({ paff: "native" }, (v) => {
      v.nativeType = "maybe";
    });
    expect(r.player.state.engine).toBe("hlsjs");
    expect(lastHls().url).toBe("/hls/master.m3u8?paff=native");
    expect(r.video.src).toBe("");
  });

  it("ailleurs : hls.js, langue préférée dès le départ, lecture lancée", async () => {
    const r = await rig({
      paff: "none",
      audioLang: "qaa",
      hlsConfig: { maxBufferLength: 12 },
    });
    const h = lastHls();
    expect(r.player.state.engine).toBe("hlsjs");
    expect(h.url).toBe("/hls/master.m3u8?paff=none");
    expect(h.media).toBe(r.video);
    expect(h.config).toMatchObject({
      startPosition: -1,
      maxBufferLength: 12,
      audioPreference: { lang: "qaa" },
    });
    expect(h.config["fLoader"]).toBeUndefined();
    expect(r.video.plays).toBe(1);
  });

  it("`hlsAttach` : branché sur chaque instance hls.js, débranché à sa destruction", async () => {
    const seen: unknown[] = [];
    let detached = 0;
    const r = await rig({
      hlsAttach: (hls) => {
        seen.push(hls);
        return () => {
          detached++;
        };
      },
    });
    expect(seen).toEqual([lastHls()]);
    r.player.reload();
    await Promise.resolve();
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(lastHls());
    expect(detached).toBe(1);
    r.player.destroy();
    expect(detached).toBe(2);
  });

  it("`hlsAudioRelay` : une cible branchée en cours de lecture reçoit l'initialisation, ce qui est gardé, puis la suite", async () => {
    const relay = hlsAudioRelay();
    const r = await rig({ hlsAttach: relay.attach });
    const box = (kind: string, n: number) =>
      Uint8Array.from([
        0,
        0,
        0,
        9,
        ...Array.from(kind, (c) => c.charCodeAt(0)),
        n,
      ]);
    const send = (kind: string, n: number, type = "audio") =>
      lastHls().emit(FakeHls.Events.BUFFER_APPENDING, {
        type,
        data: box(kind, n),
        offset: 2,
      });
    send("ftyp", 0);
    send("moof", 99, "video");
    for (let i = 1; i <= 60; i++) send("moof", i);
    const targets: { got: (number | undefined)[]; closed: boolean }[] = [];
    const make = () => {
      const t = { got: [] as (number | undefined)[], closed: false };
      targets.push(t);
      return {
        append: (b: Uint8Array, offset?: number) => {
          expect(offset).toBe(2);
          t.got.push(b[8]);
        },
        flush: () => t.got.push(-1),
        close: () => {
          t.closed = true;
        },
      };
    };
    r.video.playbackRate = 1.05;
    const stop = relay.connect(make);
    // L'initialisation, partie de la mémoire bornée, est tenue à part.
    expect(targets[0]?.got).toEqual([
      0,
      ...Array.from({ length: 40 }, (_, i) => 21 + i),
    ]);
    // La cible ne suit pas une vitesse ≠ 1.
    expect(lastHls().config["maxLiveSyncPlaybackRate"]).toBe(1);
    expect(r.video.playbackRate).toBe(1);
    send("moof", 61);
    expect(targets[0]?.got.at(-1)).toBe(61);
    // Un nouveau chargement : une cible neuve, sans les dates d'avant.
    r.player.reload();
    await Promise.resolve();
    expect(targets.map((t) => t.closed)).toEqual([true, false]);
    expect(targets[1]?.got).toEqual([]);
    send("ftyp", 7);
    expect(targets[1]?.got).toEqual([7]);
    stop();
    expect(targets[1]?.closed).toBe(true);
    send("moof", 8);
    expect(targets).toHaveLength(2);
    expect(targets[1]?.got).toEqual([7]);
  });

  it("`autoplay: false` ne lance pas la lecture", async () => {
    const r = await rig({ autoplay: false });
    expect(r.video.plays).toBe(0);
    expect(r.player.state.phase).toBe("loading");
  });

  it("ni MSE ni HLS natif : `unsupported`, sans relance", async () => {
    FakeHls.supported = false;
    const r = await rig();
    expect(r.player.state.phase).toBe("error");
    expect(r.player.state.error?.reason).toBe("unsupported");
    expect(r.events.map((e) => e.type)).toEqual(["error"]);
  });

  it("sans MSE mais avec un HLS natif (iPhone ancien, tout autre navigateur) : le natif", async () => {
    FakeHls.supported = false;
    const r = await rig({}, (v) => {
      v.nativeType = "maybe";
    });
    expect(r.player.state.engine).toBe("native");
  });

  it("hls.js introuvable (morceau non chargé) : erreur `network` définitive", async () => {
    const r = await rig({ loadHls: () => Promise.reject(new Error("chunk")) });
    expect(r.player.state.error?.reason).toBe("network");
    expect(r.player.state.error?.detail).toBe("engine-load");
  });
});

// ── Première image et chien de garde (D4) ──

describe("player — première image et chien de garde", () => {
  it("mesure le temps jusqu'à la première image, relances remises à zéro", async () => {
    const r = await rig();
    firstImage(r, 1200);
    expect(r.player.state.phase).toBe("playing");
    expect(r.player.state.firstFrameMs).toBe(1200);
    expect(r.events).toEqual([
      { type: "firstframe", event: expect.objectContaining({ ms: 1200 }) },
    ]);
  });

  it("préfère `requestVideoFrameCallback` quand le navigateur l'a", async () => {
    const r = await rig({}, (v) => {
      v.requestVideoFrameCallback = (run) => v.frameCallbacks.push(run);
    });
    r.clock.advance(700);
    for (const run of r.video.frameCallbacks.splice(0)) run();
    expect(r.player.state.firstFrameMs).toBe(700);
  });

  it("sans compteur d'images : `playing` fait foi", async () => {
    const r = await rig({}, (v) => {
      v.getVideoPlaybackQuality = undefined;
    });
    r.clock.advance(500);
    r.video.fire("playing");
    expect(r.player.state.firstFrameMs).toBe(500);
  });

  it("aucune image en 10 s : relance, 1 s × n, puis `no-picture` après 5 relances", async () => {
    const r = await rig();
    for (let n = 1; n <= 5; n++) {
      r.clock.advance(10_000);
      expect(r.player.state.phase).toBe("retrying");
      expect(r.events.at(-1)).toMatchObject({
        type: "retry",
        event: {
          attempt: n,
          delayMs: 1000 * n,
          cause: { reason: "no-picture" },
        },
      });
      r.clock.advance(1000 * n);
      expect(FakeHls.instances).toHaveLength(n + 1);
    }
    r.clock.advance(10_000);
    expect(r.player.state.phase).toBe("error");
    expect(r.player.state.error?.reason).toBe("no-picture");
    expect(lastHls().destroyed).toBe(true);
  });

  it("lecture refusée (pas de geste) : aucun délai de première image ne court", async () => {
    const r = await rig({}, (v) => {
      v.play = () => Promise.reject(new Error("NotAllowedError"));
    });
    r.clock.advance(60_000);
    expect(r.events).toEqual([]);
  });

  it("image montrée mais vidéo restée en pause sans pause demandée : la lecture est redemandée", async () => {
    const r = await rig();
    firstImage(r);
    r.video.paused = true; // le chargement a annulé `play()`, sans évènement
    const before = r.video.plays;
    r.clock.advance(1000);
    expect(r.video.plays).toBe(before + 1);
    expect(r.video.paused).toBe(false);
  });

  it("lecture redemandée trois fois au plus ; jamais après une vraie pause", async () => {
    const r = await rig();
    firstImage(r);
    let asked = 0;
    r.video.paused = true;
    r.video.play = () => {
      asked++;
      return Promise.reject(new Error("NotAllowedError"));
    };
    r.clock.advance(20_000);
    expect(asked).toBe(3);

    const p = await rig();
    firstImage(p);
    p.player.pause();
    const before = p.video.plays;
    p.clock.advance(20_000);
    expect(p.video.plays).toBe(before);
  });

  it("muette et page cachée : la pause est celle du navigateur, rien n'est redemandé avant le retour ; avec du son, si", async () => {
    const page = Object.assign(new EventTarget(), {
      visibilityState: "hidden",
    });
    vi.stubGlobal("document", page);
    const r = await rig({}, (v) => {
      v.muted = true;
    });
    firstImage(r);
    r.video.paused = true;
    const before = r.video.plays;
    r.clock.advance(20_000);
    expect(r.video.plays).toBe(before);
    page.visibilityState = "visible";
    r.clock.advance(1000);
    expect(r.video.plays).toBe(before + 1);

    page.visibilityState = "hidden";
    const heard = await rig();
    firstImage(heard);
    heard.video.paused = true;
    const once = heard.video.plays;
    heard.clock.advance(1000);
    expect(heard.video.plays).toBe(once + 1);
  });

  it("onglet caché : le délai ne court pas (Chrome y suspend l'image)", async () => {
    vi.stubGlobal(
      "document",
      Object.assign(new EventTarget(), { visibilityState: "hidden" }),
    );
    const r = await rig();
    r.clock.advance(60_000);
    expect(r.events).toEqual([]);
  });

  it("lecture figée 15 s (ni temps, ni image) : `stalled`, reprise à la position", async () => {
    const r = await rig();
    firstImage(r);
    r.video.currentTime = 42;
    r.clock.advance(14_000);
    expect(r.events.map((e) => e.type)).toEqual(["firstframe"]);
    r.clock.advance(2000);
    expect(r.events.at(-1)).toMatchObject({
      type: "retry",
      event: { cause: { reason: "stalled" } },
    });
    expect(r.player.state.currentTime).toBe(42);
    r.clock.advance(1000);
    expect(lastHls().config["startPosition"]).toBe(42);
  });

  it("`frames` : l'image vient d'ailleurs — son compteur fait la première image et nourrit le chien de garde", async () => {
    let shown = 7; // le compteur de l'application ne repart pas de zéro
    const r = await rig({ frames: () => shown });
    await r.player.play();
    r.video.readyState = 2;
    r.video.frames = 0; // la <video> ne reçoit que le son
    r.clock.advance(1000);
    expect(r.events.map((e) => e.type)).toEqual([]);
    shown++;
    r.clock.advance(1000);
    expect(r.events.map((e) => e.type)).toEqual(["firstframe"]);
    for (let s = 1; s <= 30; s++) {
      r.video.currentTime = s;
      shown += 25;
      r.clock.advance(1000);
    }
    expect(r.events.map((e) => e.type)).toEqual(["firstframe"]);
    for (let s = 31; s <= 47; s++) {
      r.video.currentTime = s;
      r.clock.advance(1000);
    }
    expect(r.events.at(-1)).toMatchObject({
      type: "retry",
      event: { cause: { reason: "no-picture", detail: "blind" } },
    });
  });

  it("le temps avance sans image 15 s (flux muet) : `no-picture`", async () => {
    const r = await rig();
    firstImage(r);
    for (let s = 1; s <= 16; s++) {
      r.video.currentTime = s;
      r.clock.advance(1000);
    }
    expect(r.events.at(-1)).toMatchObject({
      type: "retry",
      event: { cause: { reason: "no-picture", detail: "blind" } },
    });
  });

  it("des images qui avancent : aucune alerte, même temps figé", async () => {
    const r = await rig();
    firstImage(r);
    for (let s = 0; s < 30; s++) {
      r.video.frames += 25;
      r.clock.advance(1000);
    }
    expect(r.events.map((e) => e.type)).toEqual(["firstframe"]);
  });

  it("figée, elle saute de 3 s en 3 s, une image par saut : `stalled`, pas une lecture", async () => {
    const r = await rig({ source: { url: "/hls/live.m3u8", live: true } });
    firstImage(r);
    for (let s = 1; s <= 16; s++) {
      if (s % 3 === 0) {
        r.video.currentTime += 3;
        r.video.draw();
      }
      r.clock.advance(1000);
    }
    expect(r.events.at(-1)).toMatchObject({
      type: "retry",
      event: { cause: { reason: "stalled", detail: "jumping" } },
    });
  });

  it("lecture saine, rattrapée de temps en temps : aucune alerte en 10 min", async () => {
    const r = await rig({ source: { url: "/hls/live.m3u8", live: true } });
    firstImage(r);
    for (let s = 1; s <= 600; s++) {
      r.video.currentTime += s % 20 === 0 ? 4 : 1.1;
      r.video.draw(25);
      r.clock.advance(1000);
    }
    expect(r.events.map((e) => e.type)).toEqual(["firstframe"]);
  });

  it("une image puis un gel, à chaque essai : l'erreur après 5 relances, pas une boucle", async () => {
    const r = await rig();
    for (let n = 0; n < 12 && r.player.state.error === null; n++) {
      r.clock.advance(200);
      r.video.draw();
      r.clock.advance(25_000);
    }
    expect(r.events.filter((e) => e.type === "retry")).toHaveLength(5);
    expect(r.player.state.error?.reason).toBe("stalled");
  });

  it("30 s de vraie lecture : la panne suivante a de nouveau toutes ses relances", async () => {
    const r = await rig();
    r.clock.advance(11_000);
    expect(r.player.state.attempt).toBe(1);
    firstImage(r);
    expect(r.player.state.attempt).toBe(1);
    for (let s = 0; s < 32; s++) {
      r.video.currentTime += 1;
      r.video.draw(25);
      r.clock.advance(1000);
    }
    expect(r.player.state.attempt).toBe(0);
  });

  it("réveil après une veille d'une heure : aucune alerte", async () => {
    const r = await rig();
    firstImage(r);
    r.clock.sleep(3_600_000);
    r.clock.advance(1000);
    expect(r.events.map((e) => e.type)).toEqual(["firstframe"]);
  });

  it("en pause : rien ne court", async () => {
    const r = await rig();
    firstImage(r);
    r.player.pause();
    r.clock.advance(120_000);
    expect(r.player.state.phase).toBe("paused");
    expect(r.events.map((e) => e.type)).toEqual(["firstframe"]);
  });

  it("`retries: Infinity` (kiosque) : relance sans fin, attente plafonnée à 30 s", async () => {
    const r = await rig({ retries: Number.POSITIVE_INFINITY });
    for (let n = 1; n <= 35; n++)
      r.clock.advance(10_000 + Math.min(30_000, 1000 * n));
    expect(r.player.state.error).toBeNull();
    const last = r.events.at(-1);
    expect(last).toMatchObject({
      type: "retry",
      event: { attempt: 35, delayMs: 30_000 },
    });
  });

  it("une attente ne s'affiche qu'au-delà de 300 ms", async () => {
    const r = await rig();
    firstImage(r);
    r.video.fire("waiting");
    r.clock.advance(250);
    expect(r.player.state.phase).toBe("playing");
    r.clock.advance(100);
    expect(r.player.state.phase).toBe("waiting");
    expect(r.states.at(-1)?.phase).toBe("waiting");
    r.video.fire("playing");
    expect(r.player.state.phase).toBe("playing");
  });

  it("`reload` efface l'erreur et le compteur", async () => {
    const r = await rig({ retries: 0 });
    r.clock.advance(10_000);
    expect(r.player.state.phase).toBe("error");
    r.player.reload();
    expect(r.player.state.phase).toBe("loading");
    expect(r.player.state.attempt).toBe(0);
    expect(FakeHls.instances).toHaveLength(2);
  });
});

// ── Erreurs de hls.js ──

describe("player — erreurs de hls.js", () => {
  it("décodage : une reprise sur place, puis relance `decode`", async () => {
    const r = await rig();
    const h = lastHls();
    h.fatal(FakeHls.ErrorTypes.MEDIA_ERROR);
    expect(h.recovered).toBe(1);
    expect(r.events).toEqual([]);
    h.fatal(FakeHls.ErrorTypes.MEDIA_ERROR, "bufferAppendError");
    expect(r.events.at(-1)).toMatchObject({
      type: "retry",
      event: { cause: { reason: "decode", detail: "bufferAppendError" } },
    });
    expect(h.destroyed).toBe(true);
  });

  it("décodage avant toute image : une seule relance, puis l'erreur (un flux indécodable ne guérit pas)", async () => {
    const r = await rig();
    /** Une erreur de décodage qui résiste à la reprise sur place. */
    const decodeFails = () => {
      const h = lastHls();
      h.fatal(FakeHls.ErrorTypes.MEDIA_ERROR);
      h.fatal(FakeHls.ErrorTypes.MEDIA_ERROR, "bufferAppendError");
    };
    decodeFails();
    expect(r.player.state.phase).toBe("retrying");
    r.clock.advance(1000);
    decodeFails();
    expect(r.player.state.phase).toBe("error");
    expect(r.player.state.error?.reason).toBe("decode");
    expect(r.events.map((e) => e.type)).toEqual(["retry", "error"]);
  });

  it("décodage après une image : les relances ordinaires (5)", async () => {
    const r = await rig();
    firstImage(r);
    for (let n = 1; n <= 5; n++) {
      const h = lastHls();
      h.fatal(FakeHls.ErrorTypes.MEDIA_ERROR);
      h.fatal(FakeHls.ErrorTypes.MEDIA_ERROR, "bufferAppendError");
      expect(r.player.state.phase).toBe("retrying");
      r.clock.advance(1000 * n);
    }
    expect(r.events.filter((e) => e.type === "retry")).toHaveLength(5);
    expect(r.player.state.error).toBeNull();
  });

  it("réseau : relance `network` ; en direct, reprise au bord", async () => {
    const r = await rig({ source: { url: "/live.m3u8", live: true } });
    r.video.currentTime = 100;
    lastHls().fatal(FakeHls.ErrorTypes.NETWORK_ERROR, "manifestLoadError");
    expect(r.events.at(-1)).toMatchObject({
      type: "retry",
      event: { cause: { reason: "network" } },
    });
    r.clock.advance(1000);
    expect(lastHls().config["startPosition"]).toBe(-1);
  });

  it("réseau, panne dans les deux premières secondes d'une VOD : la vidéo VIDÉE (position 0, sans données) n'efface pas l'instant de reprise — une relance refusée repart du même endroit", async () => {
    const r = await rig();
    firstImage(r);
    r.video.currentTime = 1.5;
    lastHls().fatal(FakeHls.ErrorTypes.NETWORK_ERROR, "fragLoadError");
    // Le moteur a vidé la vidéo : elle lit 0, n'a plus de données, et le dit.
    r.video.currentTime = 0;
    r.video.readyState = 0;
    r.video.fire("timeupdate");
    r.clock.advance(1000);
    expect(lastHls().config["startPosition"]).toBe(1.5);
    // La relance est refusée à son tour : toujours 1,5 s, pas le début.
    lastHls().fatal(FakeHls.ErrorTypes.NETWORK_ERROR, "fragLoadError");
    r.video.fire("timeupdate");
    r.clock.advance(2000);
    expect(lastHls().config["startPosition"]).toBe(1.5);
    expect(r.player.state.currentTime).toBe(1.5);
  });

  it("erreur de la vidéo que hls.js tait (PAFF dans Chrome) : reprise sur place, puis `decode`", async () => {
    const r = await rig();
    const h = lastHls();
    r.video.error = {
      code: 3,
      message:
        "PipelineStatus::PIPELINE_ERROR_DECODE: Failed to send video packet for decoding",
    };
    r.video.fire("error");
    expect(h.recovered).toBe(1);
    expect(r.events).toEqual([]);
    r.video.fire("error");
    expect(r.events.at(-1)).toMatchObject({
      type: "retry",
      event: {
        cause: { reason: "decode", detail: "media:3 PIPELINE_ERROR_DECODE" },
      },
    });
    // Le lecteur neuf repart avec sa propre reprise ; l'ancien n'écoute plus.
    r.video.error = { code: 3, message: "autre" };
    r.clock.advance(1000);
    r.video.fire("error");
    expect(lastHls().recovered).toBe(1);
    expect(h.recovered).toBe(1);
  });

  it("une vidéo en erreur dont le moteur ne fait rien : relance `decode` après 2 s", async () => {
    const r = await rig();
    r.video.error = { code: 4, message: "" };
    r.clock.advance(1000);
    expect(r.events).toEqual([]);
    r.clock.advance(1000);
    expect(r.events.at(-1)).toMatchObject({
      type: "retry",
      event: { cause: { reason: "decode", detail: "media:4" } },
    });
  });

  it("une erreur non fatale est laissée à hls.js", async () => {
    const r = await rig();
    lastHls().emit(FakeHls.Events.ERROR, {
      fatal: false,
      type: "networkError",
      details: "fragLoadError",
    });
    expect(r.events).toEqual([]);
  });

  it("arrivée refusée sur une VOD réparée : reprise au segment suivant", async () => {
    const r = await rig({
      source: { url: "/vod.m3u8", live: false, entry: true },
    });
    const h = lastHls();
    h.segments(10);
    r.video.currentTime = 13;
    h.fatal(FakeHls.ErrorTypes.MEDIA_ERROR);
    h.fatal(FakeHls.ErrorTypes.MEDIA_ERROR);
    r.clock.advance(1000);
    expect(lastHls().config["startPosition"]).toBe(18);
  });
});

// ── Déplacements ──

describe("player — déplacements", () => {
  it("VOD réparée : lecteur neuf à l'instant visé, segment d'arrivée demandé avec `at`", async () => {
    const r = await rig({
      source: { url: "/vod.m3u8", live: false, entry: true },
    });
    lastHls().segments(10);
    firstImage(r);
    r.player.seek(20);
    const h = lastHls();
    expect(FakeHls.instances).toHaveLength(2);
    expect(h.config["startPosition"]).toBe(20);
    expect(r.player.state.currentTime).toBe(20);
    expect(r.player.state.phase).toBe("loading");
    // Le segment 3 (18–24 s) est l'arrivée, à 2 s de son début.
    h.loader().load(
      {
        url: "/seg/3.ts",
        frag: { sn: 3, type: "main", start: 18, duration: 6, tagList: [] },
      },
      {},
      {},
    );
    h.emit(FakeHls.Events.FRAG_LOADED, { frag: { sn: 3, type: "main" } });
    // Le suivant est une suite : URL intacte.
    h.loader().load(
      { url: "/seg/4.ts", frag: { sn: 4, type: "main" } },
      {},
      {},
    );
    // Un segment qui ne suit pas : une autre arrivée, sans instant.
    h.loader().load(
      { url: "/seg/7.ts", frag: { sn: 7, type: "main" } },
      {},
      {},
    );
    // Le segment d'initialisation n'est jamais touché.
    h.loader().load(
      { url: "/init.mp4", frag: { sn: "initSegment", type: "main" } },
      {},
      {},
    );
    // Les pistes son séparées ne sont ni des arrivées, ni des suites : le 4
    // reste une suite du 3 malgré le segment son 9 chargé entre-temps.
    h.loader().load(
      { url: "/fr/9.ts", frag: { sn: 9, type: "audio" } },
      {},
      {},
    );
    h.emit(FakeHls.Events.FRAG_LOADED, { frag: { sn: 9, type: "audio" } });
    h.loader().load(
      { url: "/seg/4.ts", frag: { sn: 4, type: "main" } },
      {},
      {},
    );
    expect(FakeLoader.urls).toEqual([
      "/seg/3.ts?entry=1&at=2000",
      "/seg/4.ts",
      "/seg/7.ts?entry=1",
      "/init.mp4",
      "/fr/9.ts",
      "/seg/4.ts",
    ]);
  });

  describe("arrivée : l'instant visé se lit dans hls.js au moment de charger", () => {
    const arrival = async (hlsConfig: object = {}) => {
      const r = await rig({
        source: { url: "/live.m3u8", live: true, entry: true },
        hlsConfig,
      });
      const h = lastHls();
      const loader = h.loader();
      const load = (sn: number, more: object = {}): string | undefined => {
        const frag = {
          sn,
          type: "main",
          start: sn * 2,
          duration: 2,
          level: 0,
          cc: 0,
          tagList: [],
          ...more,
        };
        loader.load({ url: `/${sn}.ts`, frag }, {}, {});
        h.emit(FakeHls.Events.FRAG_LOADED, {
          frag: { ...frag, stats: { loaded: 0 } },
        });
        return FakeLoader.urls.at(-1);
      };
      return { r, h, load };
    };

    it("direct : `at` depuis la position que hls.js vise, et la lecture part du début du tampon", async () => {
      const { h, load } = await arrival();
      expect(h.config["startPosition"]).toBe(-1);
      expect(h.config["startOnSegmentBoundary"]).toBe(true);
      h.startPosition = 11.25;
      expect(load(5)).toBe("/5.ts?entry=1&at=1250");
      expect(load(6)).toBe("/6.ts");
    });

    it("un réglage de l'application passe devant", async () => {
      const { h } = await arrival({ startOnSegmentBoundary: false });
      expect(h.config["startOnSegmentBoundary"]).toBe(false);
    });

    it("cible hors du segment : arrivée sans instant", async () => {
      const { h, load } = await arrival();
      h.startPosition = 30;
      expect(load(5)).toBe("/5.ts?entry=1");
    });

    it("tampon vidé (reprise après une erreur) : le segment suivant est une arrivée", async () => {
      const { h, load } = await arrival();
      h.startPosition = 10;
      load(5);
      h.emit(FakeHls.Events.MEDIA_DETACHING, {});
      h.startPosition = 12.5;
      expect(load(6)).toBe("/6.ts?entry=1&at=500");
    });

    it("même suite de numéros, autre qualité ou discontinuité : une arrivée", async () => {
      const { h, load } = await arrival();
      h.startPosition = 10;
      load(5);
      h.hasEnoughToStart = true;
      expect(load(6, { level: 1 })).toBe("/6.ts?entry=1");
      expect(load(7, { level: 1 })).toBe("/7.ts");
      expect(load(8, { level: 1, cc: 1 })).toBe("/8.ts?entry=1");
    });

    it("segment redemandé, recalé par hls.js sur sa première image : l'instant se compte depuis sa fin", async () => {
      const { h, load } = await arrival();
      h.startPosition = 11.5;
      // La liste l'écrit de 2 s (10–12 s) ; reçu, il commence à 11 s.
      const again = { start: 11, duration: 1, tagList: [["INF", "2.0"]] };
      expect(load(5, again)).toBe("/5.ts?entry=1&at=1500");
    });

    describe("déplacement dans le tampon : vidé d'abord, puis redemandé réparé", () => {
      const buffered = async () => {
        const a = await arrival();
        const { r, h } = a;
        h.hasEnoughToStart = true;
        h.liveSyncPosition = 17;
        h.config["liveMaxLatencyDuration"] = 6;
        const pictures = (list: [number, number][]) => {
          r.video.buffered = ranges(list);
          h.emit(FakeHls.Events.BUFFER_APPENDED, {
            timeRanges: { video: ranges(list) },
          });
        };
        pictures([[10, 20]]);
        r.video.currentTime = 12;
        const details = {
          targetduration: 2,
          startSN: 5,
          edge: 20,
          fragmentStart: 10,
          fragments: Array.from({ length: 5 }, (_, i) => ({
            sn: 5 + i,
            start: 10 + 2 * i,
            duration: 2,
          })),
        };
        const list = (edge: number) => {
          h.emit(FakeHls.Events.LEVEL_UPDATED, {
            details: { ...details, edge },
          });
          const limit = h.config["liveMaxLatencyDuration"];
          h.emit(FakeHls.Events.LEVEL_LOADED, { details });
          return limit;
        };
        const flushed = () => {
          r.video.buffered = ranges([[10, 14]]);
          h.emit(FakeHls.Events.BUFFER_FLUSHED, OURS);
        };
        return { ...a, list, flushed, pictures };
      };

      it("télécommande : la lecture ne bouge qu'une fois la suite vidée", async () => {
        const { r, h, list, flushed } = await buffered();
        list(18);
        r.player.seek(15);
        expect(h.triggered).toEqual([FakeHls.Events.BUFFER_FLUSHING]);
        expect(h.stopped).toBe(1);
        expect(r.video.currentTime).toBe(12);
        // Un second déplacement pendant le vidage : le dernier compte.
        r.player.seek(15.5);
        expect(h.triggered).toHaveLength(1);
        flushed();
        expect(r.video.currentTime).toBe(15.5);
        expect(h.startLoads).toEqual([15.5]);
        // Un second avis n'y change rien.
        h.emit(FakeHls.Events.BUFFER_FLUSHED, OURS);
        expect(h.startLoads).toEqual([15.5]);
      });

      it("un vidage du SON fini pendant le nôtre ne déplace pas la lecture", async () => {
        const { r, h, list } = await buffered();
        list(18);
        r.player.seek(15);
        h.emit(FakeHls.Events.BUFFER_FLUSHED, {
          type: "audio",
          start: 0,
          end: Number.POSITIVE_INFINITY,
        });
        expect(r.video.currentTime).toBe(12);
        expect(h.startLoads).toEqual([]);
      });
      it("un vidage d'images de hls.js (autre plage), fini avant le nôtre, ne déplace pas la lecture", async () => {
        const { r, h, list } = await buffered();
        list(18);
        r.player.seek(15);
        h.emit(FakeHls.Events.BUFFER_FLUSHED, {
          type: "video",
          start: 16.004,
          end: Number.POSITIVE_INFINITY,
        });
        expect(r.video.currentTime).toBe(12);
        h.emit(FakeHls.Events.BUFFER_FLUSHED, OURS);
        expect(r.video.currentTime).toBe(15);
      });

      it("au tout début du tampon : un déplacement simple", async () => {
        const { r, h, list } = await buffered();
        list(18);
        r.player.seek(10.05);
        expect(r.video.currentTime).toBe(10.05);
        expect(h.triggered).toEqual([]);
        expect(h.startLoads).toEqual([]);
      });

      it.each([11, 30])(
        "hors du tampon (%d s) : l'ancien est vidé, la lecture ne le rejoint jamais",
        async (t) => {
          const { r, h, list, flushed, pictures } = await buffered();
          list(18);
          pictures([[14, 20]]);
          r.player.seek(t);
          expect(h.triggered).toEqual([FakeHls.Events.BUFFER_FLUSHING]);
          flushed();
          expect(r.video.currentTime).toBe(t);
        },
      );

      it("ouverture, son en retard sur l'image : le segment est redemandé pour l'instant où la lecture part", async () => {
        const { r, h, list } = await buffered();
        list(18);
        h.hasEnoughToStart = false;
        // Images dès 10 s, son à 11,2 s : la lecture partirait de 11,2 s.
        r.video.buffered = ranges([[11.2, 13]]);
        h.emit(FakeHls.Events.BUFFER_APPENDED, {
          timeRanges: { video: ranges([[10, 14]]) },
        });
        expect(h.triggered).toEqual([FakeHls.Events.BUFFER_FLUSHING]);
        h.emit(FakeHls.Events.BUFFER_FLUSHED, OURS);
        expect(h.startLoads).toEqual([11.2]);
      });

      it("différé, segment sorti de la liste : le tampon est gardé", async () => {
        const { r, h, list, pictures } = await buffered();
        list(18);
        pictures([[2, 20]]);
        r.player.seek(5);
        expect(r.video.currentTime).toBe(5);
        expect(h.triggered).toEqual([]);
      });

      it("trop de retard : le rattrapage de hls.js est fait ici, sa limite rendue aussitôt", async () => {
        const { r, h, list, flushed } = await buffered();
        expect(list(18)).toBe(6); // 12 s, 6 s de retard : rien à faire
        expect(h.triggered).toEqual([]);
        expect(list(20)).toBe(Number.POSITIVE_INFINITY);
        expect(h.config["liveMaxLatencyDuration"]).toBe(6);
        r.video.buffered = ranges([[10, 16]]);
        flushed();
        expect(r.video.currentTime).toBe(17);
      });

      it("appareil lent à repartir : pas de nouveau saut avant qu'il joue, puis une limite à sa mesure", async () => {
        const { r, h, list, flushed } = await buffered();
        const time = vi.spyOn(performance, "now").mockReturnValue(1000);
        const jumps = () =>
          h.triggered.filter((e) => e === FakeHls.Events.BUFFER_FLUSHING)
            .length;
        r.video.paused = false;
        list(20);
        flushed();
        r.video.fire("seeking");
        expect(jumps()).toBe(1);
        // 3,5 s plus tard, une image à peine : en retard, mais pas reparti.
        time.mockReturnValue(4500);
        h.liveSyncPosition = 20.5;
        r.video.currentTime = 17.1;
        r.video.fire("timeupdate");
        list(23.5);
        expect(jumps()).toBe(1);
        expect(r.video.currentTime).toBe(17.1);
        expect(h.config["liveMaxLatencyDuration"]).toBe(6);
        // Reparti en 4 s : 3 s de synchronisation + 4 s + 1 s de marge.
        time.mockReturnValue(5000);
        r.video.currentTime = 17.6;
        r.video.fire("timeupdate");
        h.liveSyncPosition = 22;
        list(25);
        expect(jumps()).toBe(1);
        // Plus en retard que cela : le saut est fait.
        h.liveSyncPosition = 23;
        list(26);
        expect(r.video.currentTime).toBe(23);
        time.mockRestore();
      });
    });

    it("déplacement dans le segment qui suit : une arrivée ; tampon à sec sans déplacement : une suite", async () => {
      const { r, h, load } = await arrival();
      h.startPosition = 10;
      load(5);
      h.hasEnoughToStart = true;
      r.video.currentTime = 12.4;
      expect(load(6)).toBe("/6.ts");
      r.video.currentTime = 15;
      r.video.seeking = true;
      // 0,2 s de marge : une image clé au ras de la cible est la bonne.
      expect(load(7)).toBe("/7.ts?entry=1&at=1200");
    });
  });

  it("une reprise que la lecture a dépassée est finie : l'erreur suivante a la sienne", async () => {
    const r = await rig({
      source: { url: "/live.m3u8", live: true, entry: true },
    });
    const h = lastHls();
    r.video.currentTime = 5;
    h.fatal(FakeHls.ErrorTypes.MEDIA_ERROR);
    r.video.currentTime = 9;
    h.fatal(FakeHls.ErrorTypes.MEDIA_ERROR);
    expect(h.recovered).toBe(2);
    // Au même endroit : elle n'a rien réparé, le lecteur décide.
    h.fatal(FakeHls.ErrorTypes.MEDIA_ERROR);
    expect(h.recovered).toBe(2);
    expect(r.player.state.phase).toBe("retrying");
  });

  it("un déplacement en arrière après une reprise : l'erreur suivante a la sienne", async () => {
    const r = await rig({
      source: { url: "/live.m3u8", live: true, entry: true },
    });
    const h = lastHls();
    r.video.currentTime = 50;
    h.fatal(FakeHls.ErrorTypes.MEDIA_ERROR);
    r.video.currentTime = 20;
    h.fatal(FakeHls.ErrorTypes.MEDIA_ERROR);
    expect(h.recovered).toBe(2);
  });

  it("la position affichée reste sur la cible tant que la lecture n'y est pas", async () => {
    const r = await rig({
      source: { url: "/vod.m3u8", live: false, entry: true },
    });
    r.player.seek(300);
    r.video.currentTime = 0;
    r.video.fire("timeupdate");
    expect(r.player.state.currentTime).toBe(300);
    // Arrivée : la vidéo a des données à la position qu'elle lit.
    r.video.currentTime = 299;
    r.video.readyState = 2;
    r.video.fire("timeupdate");
    expect(r.player.state.currentTime).toBe(299);
  });

  it("le chargeur relaie les rappels avec le contexte du segment", async () => {
    const seen: string[] = [];
    class RelayLoader {
      stats = {};
      context = null;
      load(
        _c: unknown,
        _f: unknown,
        cb: Record<string, (...a: unknown[]) => void>,
      ): void {
        for (const name of [
          "onSuccess",
          "onError",
          "onTimeout",
          "onAbort",
          "onProgress",
        ]) {
          cb[name]?.("a", "b", "c", "d");
        }
      }
      abort(): void {
        seen.push("abort");
      }
      destroy(): void {
        seen.push("destroy");
      }
    }
    FakeHls.DefaultConfig = {
      loader: RelayLoader as unknown as typeof FakeLoader,
    };
    try {
      await rig({ source: { url: "/vod.m3u8", live: false, entry: true } });
      const l = lastHls().loader() as IFakeLoader & {
        abort(): void;
        destroy(): void;
      };
      const context = { url: "/seg/0.ts", frag: { sn: 0, type: "main" } };
      const relay =
        (name: string) =>
        (...args: unknown[]) =>
          seen.push(`${name}:${args.includes(context)}`);
      l.load(
        context,
        {},
        {
          onSuccess: relay("onSuccess"),
          onError: relay("onError"),
          onTimeout: relay("onTimeout"),
          onAbort: relay("onAbort"),
          onProgress: relay("onProgress"),
        },
      );
      l.abort();
      l.destroy();
    } finally {
      FakeHls.DefaultConfig = { loader: FakeLoader };
    }
    expect(seen).toEqual([
      "onSuccess:true",
      "onError:true",
      "onTimeout:true",
      "onAbort:true",
      "onProgress:true",
      "abort",
      "destroy",
    ]);
  });

  it("un segment d'arrivée commencé plus loin : on saute le trou", async () => {
    const r = await rig({
      source: { url: "/vod.m3u8", live: false, entry: true },
    });
    // L'arrivée est demandée : sans elle, un trou est l'affaire de hls.js.
    r.video.currentTime = 20;
    r.video.buffered = ranges([[21.5, 30]]);
    lastHls().emit(FakeHls.Events.FRAG_BUFFERED, {
      frag: { type: "main", sn: 0 },
    });
    expect(r.video.currentTime).toBe(20);
    lastHls()
      .loader()
      .load({ url: "/seg/0.ts", frag: { sn: 0, type: "main" } }, {}, {});
    lastHls().emit(FakeHls.Events.FRAG_BUFFERED, {
      frag: { type: "main", sn: 0 },
    });
    expect(r.video.currentTime).toBeCloseTo(21.55);
    // Déjà dans un tampon, ou trou trop grand : on ne touche à rien.
    r.video.buffered = ranges([[21.5, 30]]);
    lastHls().emit(FakeHls.Events.FRAG_BUFFERED, {
      frag: { type: "main", sn: 0 },
    });
    expect(r.video.currentTime).toBeCloseTo(21.55);
    r.video.currentTime = 0;
    r.video.buffered = ranges([[40, 50]]);
    lastHls().emit(FakeHls.Events.FRAG_BUFFERED, {
      frag: { type: "main", sn: 0 },
    });
    expect(r.video.currentTime).toBe(0);
  });

  it("source sans segment réparé : `currentTime`, pas de lecteur neuf", async () => {
    const r = await rig();
    r.player.seek(-3);
    expect(r.video.currentTime).toBe(0);
    r.player.seek(50);
    expect(r.video.currentTime).toBe(50);
    expect(FakeHls.instances).toHaveLength(1);
  });

  it("retour au direct : au point de synchronisation de hls.js", async () => {
    const r = await rig({ source: { url: "/live.m3u8", live: true } });
    lastHls().liveSyncPosition = 987;
    lastHls().latency = 4.5;
    r.player.seekToLive();
    expect(r.video.currentTime).toBe(987);
    expect(r.player.state.latency).toBe(4.5);
    expect(r.player.state.live).toBe(true);
  });
});

// ── Pistes son ──

describe("player — pistes son et qualités", () => {
  const TRACKS = {
    audioTracks: [
      { lang: "fr", name: "Français", attrs: {} },
      { lang: "qaa", name: "VO", attrs: {} },
      { name: "Sans langue", attrs: {} },
    ],
  };

  it("publie les pistes, la piste jouée et les qualités", async () => {
    const r = await rig();
    const h = lastHls();
    h.emit(FakeHls.Events.MANIFEST_PARSED, {
      levels: [{ height: 1080, bitrate: 8e6, other: 1 }],
    });
    h.emit(FakeHls.Events.AUDIO_TRACKS_UPDATED, TRACKS);
    h.emit(FakeHls.Events.AUDIO_TRACK_SWITCHED, { id: 1 });
    expect(r.player.state.levels).toEqual([{ height: 1080, bitrate: 8e6 }]);
    expect(r.player.state.audioTracks).toEqual([
      { id: "0", lang: "fr", label: "Français" },
      { id: "1", lang: "qaa", label: "VO" },
      { id: "2", lang: "", label: "Sans langue" },
    ]);
    expect(r.player.state.audioTrack).toBe("1");
    // Pistes relues (nouveau chargement) : le choix reste s'il existe encore.
    h.emit(FakeHls.Events.AUDIO_TRACKS_UPDATED, TRACKS);
    expect(r.player.state.audioTrack).toBe("1");
  });

  it("chronologie du chargement : manifeste, premier segment, tampon, première image — en ms depuis le chargement", async () => {
    const r = await rig({ source: { url: "/hls/live.m3u8", live: true } });
    const h = lastHls();
    const frames: unknown[] = [];
    r.player.on("firstframe", (e) => frames.push(e));
    expect(r.player.state.timeline).toEqual({
      manifestMs: null,
      segmentMs: null,
      bufferedMs: null,
      firstFrameMs: null,
    });
    r.clock.advance(300);
    h.emit(FakeHls.Events.LEVEL_LOADED, {
      details: { targetduration: 1, fragments: [] },
    });
    r.clock.advance(200);
    // Un segment son ne compte pas : la vidéo seule fait l'image.
    h.emit(FakeHls.Events.FRAG_LOADED, {
      frag: { type: "audio", sn: 0, duration: 1, stats: { loaded: 1 } },
    });
    r.clock.advance(100);
    h.emit(FakeHls.Events.FRAG_LOADED, {
      frag: { type: "main", sn: 0, duration: 1, stats: { loaded: 1 } },
    });
    r.clock.advance(150);
    h.emit(FakeHls.Events.FRAG_BUFFERED, { frag: { type: "main", sn: 0 } });
    // Les suivants ne déplacent rien.
    r.clock.advance(500);
    h.emit(FakeHls.Events.LEVEL_LOADED, {
      details: { targetduration: 1, fragments: [] },
    });
    firstImage(r, 50);
    const timeline = {
      manifestMs: 300,
      segmentMs: 600,
      bufferedMs: 750,
      firstFrameMs: 1300,
    };
    expect(r.player.state.timeline).toEqual(timeline);
    expect(frames).toEqual([{ ms: 1300, timeline }]);
    // Un nouveau chargement repart de zéro.
    r.player.reload();
    expect(r.player.state.timeline.manifestMs).toBeNull();
  });

  it("pistes : les attributs client (X-…) du manifeste sont rendus, les autres non", async () => {
    const r = await rig();
    lastHls().emit(FakeHls.Events.AUDIO_TRACKS_UPDATED, {
      audioTracks: [
        {
          lang: "fr",
          name: "Français",
          attrs: { LANGUAGE: "fr", "X-DEGRADED": "YES" },
        },
        { lang: "qaa", name: "VO", attrs: { LANGUAGE: "qaa" } },
      ],
    });
    expect(r.player.state.audioTracks).toEqual([
      {
        id: "0",
        lang: "fr",
        label: "Français",
        attributes: { "X-DEGRADED": "YES" },
      },
      { id: "1", lang: "qaa", label: "VO" },
    ]);
  });

  it("débit mesuré : segments vidéo seuls, moyenne glissante, remis à zéro au chargement", async () => {
    const r = await rig();
    const h = lastHls();
    expect(r.player.state.bitrate).toBeNull();
    const frag = (type: string, loaded: number) =>
      h.emit(FakeHls.Events.FRAG_LOADED, {
        frag: { type, sn: 1, duration: 2, stats: { loaded } },
      });
    frag("main", 1_000_000); // 4 Mb/s
    expect(r.player.state.bitrate).toBe(4_000_000);
    frag("audio", 10_000_000);
    expect(r.player.state.bitrate).toBe(4_000_000);
    frag("main", 2_000_000); // 8 Mb/s → 4 × 0,8 + 8 × 0,2
    expect(r.player.state.bitrate).toBeCloseTo(4_800_000);
    r.player.reload();
    expect(r.player.state.bitrate).toBeNull();
  });

  it("`suspend` : hls.js cesse de charger, sans vider ni relancer", async () => {
    const r = await rig();
    const h = lastHls();
    r.player.suspend();
    expect(h.stopped).toBe(1);
    expect(h.destroyed).toBe(false);
    expect(FakeHls.instances).toHaveLength(1);
  });

  it("direct en pause : hls.js ne recale pas au direct ; la limite revient à la reprise", async () => {
    const r = await rig({
      source: { url: "/hls/live.m3u8", live: true },
      hlsConfig: { liveMaxLatencyDuration: 30, liveSyncDuration: 6 },
    });
    const h = lastHls();
    expect(h.config["liveMaxLatencyDuration"]).toBe(30);
    await r.player.play();
    r.player.pause();
    expect(h.config["liveMaxLatencyDuration"]).toBe(Number.POSITIVE_INFINITY);
    await r.player.play();
    expect(h.config["liveMaxLatencyDuration"]).toBe(30);
  });

  it("direct en pause, limite en nombre de segments : levée en pause, rendue au compte à la reprise", async () => {
    const r = await rig({
      source: { url: "/hls/live.m3u8", live: true },
      hlsConfig: { liveSyncDurationCount: 3, liveMaxLatencyDurationCount: 6 },
    });
    const h = lastHls();
    await r.player.play();
    r.player.pause();
    expect(h.config["liveMaxLatencyDuration"]).toBe(Number.POSITIVE_INFINITY);
    await r.player.play();
    expect("liveMaxLatencyDuration" in h.config).toBe(false);
    expect(h.config["liveMaxLatencyDurationCount"]).toBe(6);
  });

  describe("différé du direct (`timeshift`)", () => {
    const LIVE = { url: "/hls/live.m3u8", live: true };
    const CONFIG = {
      liveSyncDurationCount: 3,
      liveMaxLatencyDurationCount: 6,
      maxBufferLength: 12,
      maxMaxBufferLength: 600,
      maxBufferSize: 60_000_000,
    };
    const live = async (timeshift: number) => {
      const r = await rig({ source: LIVE, hlsConfig: CONFIG, timeshift });
      const h = lastHls();
      h.emit(FakeHls.Events.LEVEL_LOADED, {
        details: { targetduration: 1, fragments: [] },
      });
      await r.player.play();
      return { r, h };
    };

    it("pause : la limite est levée, la suite se charge jusqu'au différé ; reprise sur place", async () => {
      const { r, h } = await live(60);
      r.player.pause();
      expect(h.config["liveMaxLatencyDuration"]).toBe(Number.POSITIVE_INFINITY);
      expect(h.config["maxBufferLength"]).toBe(72);
      // Aucun débit mesuré : 2 Mo/s × 72 s × 1,25.
      expect(h.config["maxBufferSize"]).toBe(180_000_000);
      h.latency = 40;
      await r.player.play();
      r.video.fire("timeupdate");
      // En différé, à 40 s du direct : rien n'est rendu.
      expect(h.config["liveMaxLatencyDuration"]).toBe(Number.POSITIVE_INFINITY);
      expect(h.config["maxBufferLength"]).toBe(72);
    });

    it("retour au direct demandé : limite et tampons rendus", async () => {
      const { r, h } = await live(60);
      r.player.pause();
      h.latency = 40;
      await r.player.play();
      h.latency = 3;
      r.video.fire("timeupdate");
      expect("liveMaxLatencyDuration" in h.config).toBe(false);
      expect(h.config["maxBufferLength"]).toBe(12);
      expect(h.config["maxBufferSize"]).toBe(60_000_000);
    });

    it("pause plus longue que le différé : limite rendue, hls.js recale au direct", async () => {
      const { r, h } = await live(60);
      r.player.pause();
      h.latency = 90;
      await r.player.play();
      r.video.fire("timeupdate");
      expect("liveMaxLatencyDuration" in h.config).toBe(false);
    });

    it("VOD : pas de différé, même demandé", async () => {
      const r = await rig({ hlsConfig: CONFIG, timeshift: 60 });
      const h = lastHls();
      await r.player.play();
      r.player.pause();
      expect(h.config["maxBufferLength"]).toBe(12);
    });
  });

  it("la piste choisie au départ est connue sans changement de piste", async () => {
    const r = await rig();
    const h = lastHls();
    // Ordre de hls.js : les pistes, puis le choix (SWITCHED peut ne pas venir).
    h.emit(FakeHls.Events.AUDIO_TRACKS_UPDATED, TRACKS);
    expect(r.player.state.audioTrack).toBeNull();
    h.emit(FakeHls.Events.AUDIO_TRACK_SWITCHING, { id: 0 });
    expect(r.player.state.audioTrack).toBe("0");
  });

  it("changer de langue bascule à chaud : même moteur, aucune relance", async () => {
    const r = await rig();
    const h = lastHls();
    h.emit(FakeHls.Events.AUDIO_TRACKS_UPDATED, TRACKS);
    h.emit(FakeHls.Events.AUDIO_TRACK_SWITCHED, { id: 0 });
    r.video.currentTime = 33;
    const loads = r.video.loads;
    r.player.setAudioTrack("qaa");
    expect(h.audioTrackSets).toEqual([1]);
    expect(h.destroyed).toBe(false);
    expect(FakeHls.instances).toHaveLength(1);
    expect(r.video.loads).toBe(loads);
    expect(r.video.currentTime).toBe(33);
    // hls.js annonce la bascule : l'état suit.
    h.emit(FakeHls.Events.AUDIO_TRACK_SWITCHING, { id: 1 });
    expect(r.player.state.audioTrack).toBe("1");
    // Même piste, ou piste inconnue : rien.
    r.player.setAudioTrack("1");
    r.player.setAudioTrack("de");
    expect(h.audioTrackSets).toEqual([1]);
  });

  it("direct : revenir sur une langue déjà écoutée oublie sa liste gardée et réannonce les pistes (hls.js 1.7.4, D5)", async () => {
    const r = await rig({ source: { url: "/live.m3u8", live: true } });
    const h = lastHls();
    h.emit(FakeHls.Events.AUDIO_TRACKS_UPDATED, TRACKS);
    h.emit(FakeHls.Events.AUDIO_TRACK_SWITCHED, { id: 0 });
    // fr déjà écoutée (liste de direct gardée), VO jamais écoutée.
    const fr = TRACKS.audioTracks.at(0);
    const vo = TRACKS.audioTracks.at(1);
    if (fr === undefined || vo === undefined)
      throw new Error("pistes absentes");
    h.audioTracks = [{ ...fr, details: { live: true } }, { ...vo }];
    r.player.setAudioTrack("qaa");
    expect(h.triggered).toEqual([]);
    h.emit(FakeHls.Events.AUDIO_TRACK_SWITCHING, { id: 1 });
    r.player.setAudioTrack("fr");
    expect(h.audioTracks[0]?.details).toBeUndefined();
    expect(h.triggered).toEqual([FakeHls.Events.AUDIO_TRACKS_UPDATED]);
    expect(h.audioTrackSets).toEqual([1, 0]);
    // La piste jouée reste connue pendant la réannonce.
    expect(r.player.state.audioTrack).toBe("1");
    // VOD : une liste complète se garde, rien n'est réannoncé.
    h.audioTracks = [
      { ...fr, details: { live: false } },
      { ...vo, details: { live: false } },
    ];
    h.emit(FakeHls.Events.AUDIO_TRACK_SWITCHING, { id: 0 });
    r.player.setAudioTrack("qaa");
    expect(h.audioTracks[1]?.details).toEqual({ live: false });
    expect(h.triggered).toHaveLength(1);
  });

  it("la langue choisie à chaud vaut pour la relance suivante", async () => {
    const r = await rig();
    const h = lastHls();
    h.emit(FakeHls.Events.AUDIO_TRACKS_UPDATED, TRACKS);
    h.emit(FakeHls.Events.AUDIO_TRACK_SWITCHED, { id: 0 });
    r.player.setAudioTrack("qaa");
    r.player.reload();
    expect(h.destroyed).toBe(true);
    expect(lastHls().config).toMatchObject({
      audioPreference: { lang: "qaa" },
    });
  });

  it("la qualité gardée : à chaud sans relance, reprise au chargement suivant, rendue au débit", async () => {
    const r = await rig();
    const parsed = {
      levels: [
        { height: 1080, bitrate: 8e6 },
        { height: 720, bitrate: 3e6 },
      ],
    };
    const h = lastHls();
    h.emit(FakeHls.Events.MANIFEST_PARSED, parsed);
    expect(h.loadLevel).toBe(-1);
    r.player.setLevel(1);
    expect([h.nextLevel, h.destroyed]).toEqual([1, false]);
    r.player.reload();
    const next = lastHls();
    expect(next).not.toBe(h);
    next.emit(FakeHls.Events.MANIFEST_PARSED, parsed);
    expect(next.loadLevel).toBe(1);
    r.player.setLevel(null);
    expect(next.nextLevel).toBe(-1);
  });
});

// ── Cycle de vie ──

describe("player — la vidéo va être vidée (`emptying`, D6)", () => {
  /** Les annonces, et si le moteur avait déjà vidé la vidéo à ce moment-là. */
  const watch = (r: IRig) => {
    const seen: { reason: string; emptied: boolean }[] = [];
    r.player.on("emptying", ({ reason }) =>
      seen.push({ reason, emptied: lastHls().destroyed }),
    );
    return seen;
  };

  it("annoncé AVANT de vider une vidéo qui montre une image : déplacement réparé, reprise, destroy ; jamais sur une vidéo vide", async () => {
    const r = await rig({
      source: { url: "/hls/master.m3u8", live: false, entry: true },
    });
    const seen = watch(r);
    // Rien n'est encore montré : rien à annoncer, même en relançant.
    r.player.seek(10);
    expect(seen).toEqual([]);
    firstImage(r);
    r.player.seek(30);
    expect(seen).toEqual([{ reason: "load", emptied: false }]);
    firstImage(r);
    lastHls().fatal(FakeHls.ErrorTypes.NETWORK_ERROR, "fragLoadError");
    expect(seen.at(-1)).toEqual({ reason: "retry", emptied: false });
    // La reprise repart d'une vidéo vide : pas de seconde annonce.
    r.clock.advance(1000);
    expect(seen).toHaveLength(2);
    firstImage(r);
    r.player.destroy();
    expect(seen.at(-1)).toEqual({ reason: "destroy", emptied: false });
    expect(seen).toHaveLength(3);
  });

  it("erreur définitive : `error`, annoncé avant de vider", async () => {
    const r = await rig({ retries: 0 });
    const seen = watch(r);
    firstImage(r);
    lastHls().fatal(FakeHls.ErrorTypes.NETWORK_ERROR, "fragLoadError");
    expect(seen).toEqual([{ reason: "error", emptied: false }]);
    expect(r.player.state.phase).toBe("error");
  });

  it("changer de langue (à chaud) ne vide rien", async () => {
    const r = await rig();
    const seen = watch(r);
    firstImage(r);
    lastHls().emit(FakeHls.Events.AUDIO_TRACKS_UPDATED, {
      audioTracks: [
        { lang: "fr", name: "Français", attrs: {} },
        { lang: "en", name: "English", attrs: {} },
      ],
    });
    r.player.setAudioTrack("en");
    expect(seen).toEqual([]);
  });
});

describe("player — branchements et destruction", () => {
  it("branche l'application sur la vidéo avec le moteur choisi, débranche à la fin", async () => {
    const stops: string[] = [];
    const seen: string[] = [];
    const r = await rig({
      attach: [
        (_v, engine) => {
          seen.push(engine);
          return { stop: () => stops.push("gpu") };
        },
        () => null,
      ],
    });
    expect(seen).toEqual(["hlsjs"]);
    const h = lastHls();
    r.player.destroy();
    r.player.destroy();
    expect(stops).toEqual(["gpu"]);
    expect(h.destroyed).toBe(true);
    // Plus rien ne court ni ne parle.
    const before = r.states.length;
    r.video.fire("timeupdate");
    r.clock.advance(60_000);
    expect(r.states.length).toBe(before);
    expect(r.events).toEqual([]);
  });

  it("détruit avant le choix du moteur : le moteur choisi est aussitôt rendu", async () => {
    const video = new FakeVideo();
    const player = createPlayer(asVideo(video), {
      source: { url: "/m.m3u8", live: false },
      loadHls: () => Promise.resolve(FakeHls as unknown as HlsClass),
      clock: new FakeClock(),
    });
    player.destroy();
    await flush();
    expect(FakeHls.instances).toEqual([]);
  });

  it("`on` et `subscribe` se désabonnent", async () => {
    const r = await rig();
    const got: number[] = [];
    const off = r.player.on("firstframe", (e) => got.push(e.ms));
    const unsub = r.player.subscribe(() => got.push(-1));
    off();
    unsub();
    got.length = 0;
    firstImage(r);
    expect(got).toEqual([]);
  });

  it("`play` et `pause` pilotent la vidéo", async () => {
    const r = await rig({ autoplay: false });
    await r.player.play();
    expect(r.video.paused).toBe(false);
    r.player.pause();
    expect(r.video.paused).toBe(true);
  });
});

// ── Retour du réseau, retour de la page ──

describe("player — retour du réseau et de la page", () => {
  /** Une page : fenêtre, document, réseau. */
  const page = () => {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), {
      visibilityState: "visible",
    });
    const nav = { onLine: true };
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("navigator", nav);
    const show = (persisted: boolean) =>
      win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted }));
    const visibility = (state: "visible" | "hidden") => {
      doc.visibilityState = state;
      doc.dispatchEvent(new Event("visibilitychange"));
    };
    return { win, doc, nav, show, visibility };
  };
  const made = () => FakeHls.instances.length;

  it("une relance en attente part aussitôt, une seule fois, quels que soient les signaux", async () => {
    const p = page();
    const r = await rig();
    firstImage(r);
    r.video.currentTime = 40;
    lastHls().fatal("networkError");
    expect(r.player.state.phase).toBe("retrying");
    p.visibility("hidden");
    p.show(false);
    expect(made()).toBe(1);
    p.visibility("visible");
    p.show(true);
    p.win.dispatchEvent(new Event("online"));
    expect(made()).toBe(2);
    expect(lastHls().config["startPosition"]).toBe(40);
    // Le minuteur d'avant est annulé : pas de second lecteur à son échéance.
    r.clock.advance(5000);
    expect(made()).toBe(2);
  });

  it("une lecture saine n'est pas touchée", async () => {
    const p = page();
    const r = await rig();
    firstImage(r);
    p.win.dispatchEvent(new Event("online"));
    p.show(true);
    p.visibility("visible");
    expect(made()).toBe(1);
    expect(r.video.plays).toBe(1);
  });

  it("mise en pause par la personne : la relance ne relit pas", async () => {
    const p = page();
    const r = await rig();
    firstImage(r);
    r.player.pause();
    lastHls().fatal("networkError");
    p.win.dispatchEvent(new Event("online"));
    expect(made()).toBe(2);
    expect(r.video.plays).toBe(1);
    expect(r.video.paused).toBe(true);
  });

  it("erreur définitive hors ligne : `online` l'efface et relit ; en ligne, ou avec `retries: 0`, elle reste", async () => {
    const p = page();
    const die = async (retries: number, onLine: boolean) => {
      const r = await rig({ retries });
      firstImage(r);
      p.nav.onLine = onLine;
      for (let i = 0; i <= retries; i++) {
        lastHls().fatal("networkError");
        r.clock.advance(1000 * (i + 1));
      }
      expect(r.player.state.phase).toBe("error");
      // La vidéo vidée peut dire `pause` : ce n'est pas la personne.
      r.video.pause();
      const { plays } = r.video;
      p.nav.onLine = true;
      p.win.dispatchEvent(new Event("online"));
      const again = r.video.plays - plays;
      const { phase } = r.player.state;
      r.player.destroy();
      return [phase, again];
    };
    expect(await die(2, false)).toEqual(["loading", 1]);
    expect(await die(2, true)).toEqual(["error", 0]);
    expect(await die(0, false)).toEqual(["error", 0]);
  });

  it("`destroy` retire tous les écouteurs de la page", async () => {
    const p = page();
    const count = (target: EventTarget) => {
      const live = new Set<string>();
      vi.spyOn(target, "addEventListener").mockImplementation((t) => {
        live.add(t);
      });
      vi.spyOn(target, "removeEventListener").mockImplementation((t) => {
        live.delete(t);
      });
      return live;
    };
    const [win, doc] = [count(p.win), count(p.doc)];
    const r = await rig();
    expect([...win, ...doc].toSorted()).toEqual([
      "online",
      "pageshow",
      "visibilitychange",
    ]);
    r.player.destroy();
    expect([...win, ...doc]).toEqual([]);
  });
});

describe("player — tampon derrière la lecture (hls.js)", () => {
  it("30 s par défaut ; au moins le différé ; l'application garde le dernier mot", async () => {
    const back = async (o: Partial<IPlayerOptions>) => {
      await rig(o);
      return lastHls().config["backBufferLength"];
    };
    const live = { url: "/l.m3u8", live: true };
    expect(await back({})).toBe(30);
    expect(await back({ source: live, timeshift: 60 })).toBe(60);
    expect(await back({ hlsConfig: { backBufferLength: 10 } })).toBe(10);
    expect(
      await back({ hlsConfig: { backBufferLength: Number.POSITIVE_INFINITY } }),
    ).toBe(Number.POSITIVE_INFINITY);
  });
});

// ── L'adaptateur natif ──

describe("player — adaptateur natif", () => {
  const host = () => {
    const faults: PlayerError[] = [];
    const tracks: unknown[] = [];
    const stages: string[] = [];
    const h: IEngineHost = {
      tracks: (list) => tracks.push(list),
      texts: () => undefined,
      levels: () => undefined,
      fatal: (e) => faults.push(e),
      stage: (s) => stages.push(s),
    };
    return { h, faults, tracks, stages };
  };

  it("chronologie : la liste lue (loadedmetadata), puis l'image prête (loadeddata) ; rien des segments", () => {
    const v = new FakeVideo();
    const { h, stages } = host();
    createNativeEngine(asVideo(v), h);
    v.fire("loadedmetadata");
    v.fire("loadeddata");
    expect(stages).toEqual(["manifest", "buffered"]);
  });

  it("charge, se place à l'instant de départ, rapporte les erreurs codées", () => {
    const v = new FakeVideo();
    const { h, faults, tracks } = host();
    const e = createNativeEngine(asVideo(v), h);
    e.load({
      url: "/vod.m3u8",
      startAt: 90,
      entry: false,
      audioLang: null,
      level: null,
      text: null,
      timeshift: 0,
    });
    expect(v.src).toBe("/vod.m3u8");
    expect(tracks).toEqual([[]]);
    v.fire("loadedmetadata");
    expect(v.currentTime).toBe(90);
    v.error = { code: 3, message: "" };
    v.fire("error");
    v.error = { code: 2, message: "" };
    v.fire("error");
    expect(faults.map((f) => [f.reason, f.detail])).toEqual([
      ["decode", "media:3"],
      ["network", "media:2"],
    ]);
    expect(e.nextSegment(10)).toBeNull();
  });

  it("bord du direct à 3 s du bout, retard mesuré ; rien sans plage", () => {
    const v = new FakeVideo();
    const e = createNativeEngine(asVideo(v), host().h);
    expect(e.liveEdge()).toBeNull();
    expect(e.latency()).toBeNull();
    v.seekable = ranges([[100, 160]]);
    v.currentTime = 150;
    expect(e.liveEdge()).toBe(157);
    expect(e.latency()).toBe(10);
    // Avant sa première liste, Safari donne au direct une fin infinie.
    v.seekable = ranges([[0, Infinity]]);
    expect(e.latency()).toBeNull();
  });

  it("déchargé ou détruit : plus de source, plus d'erreur rapportée", () => {
    const v = new FakeVideo();
    const { h, faults } = host();
    const e = createNativeEngine(asVideo(v), h);
    e.load({
      url: "/vod.m3u8",
      startAt: 30,
      entry: false,
      audioLang: null,
      level: null,
      text: null,
      timeshift: 0,
    });
    e.unload();
    expect(v.src).toBe("");
    v.fire("loadedmetadata");
    expect(v.currentTime).toBe(0);
    v.fire("error");
    e.load({
      url: "/vod.m3u8",
      startAt: -1,
      entry: false,
      audioLang: null,
      level: null,
      text: null,
      timeshift: 0,
    });
    e.destroy();
    v.fire("error");
    expect(faults).toEqual([]);
    expect(v.loads).toBe(2);
  });
});

// ── Essai de capacité PAFF ──

describe("player — essai PAFF", () => {
  it("sans MSE (Node, vieux navigateur) : `none`, et l'essai est retenu", async () => {
    forgetPaffProbes();
    const sample = {
      init: "/p/init.mp4",
      segment: "/p/0.m4s",
      mime: 'video/mp4; codecs="avc1.640028"',
    };
    const first = probePaff(sample);
    expect(await first).toBe("none");
    expect(probePaff(sample)).toBe(first);
    forgetPaffProbes();
    expect(probePaff(sample)).not.toBe(first);
  });

  it("type refusé par MSE : `none` sans rien télécharger", async () => {
    forgetPaffProbes();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("document", {});
    vi.stubGlobal("MediaSource", { isTypeSupported: () => false });
    expect(
      await probePaff({ init: "/i", segment: "/s", mime: "video/x" }),
    ).toBe("none");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("séquence injoignable : `none` (le serveur ré-encode)", async () => {
    forgetPaffProbes();
    vi.stubGlobal("fetch", () => Promise.resolve({ ok: false, status: 404 }));
    vi.stubGlobal("document", {});
    vi.stubGlobal("MediaSource", { isTypeSupported: () => true });
    expect(
      await probePaff({ init: "/i", segment: "/s", mime: "video/mp4" }),
    ).toBe("none");
  });
});
