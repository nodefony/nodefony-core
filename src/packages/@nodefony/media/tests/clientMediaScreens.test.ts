/**
 * Les sorties IMAGE + SON vers un écran (ADR `0034-media-contrat.md`, D25, étape
 * 4 ; `media/web/screens`). Sans navigateur : la page, les fenêtres, les
 * écrans et les images sont des faux STRICTS — ils comptent ce que la lib
 * prend (écouteurs, éléments, images, minuteurs d'affichage) et ce qu'elle
 * rend. Le vrai moteur a son banc (`clientMediaScreensChrome.test.ts`).
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { rolldown } from "rolldown";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "vitest";
import {
  R37_EARLY_MS,
  R37_LATE_MS,
  ScreenError,
  alignDelay,
  followPreview,
  judgeAvSync,
  openScreens,
} from "../src/web/screens/index";
import type {
  IScreenDetailed,
  IScreenDetails,
  IScreenSound,
  IScreenInfo,
  IScreens,
  IScreensHost,
  ScreenImage,
} from "../src/web/screens/index";
import { mountGrid } from "../src/web/screens/index";
import type { IPreviewSource } from "../src/web/screens/index";
import type { IFrameFeed } from "../src/web/engine/frames";
import type { IConsoleOutput } from "../src/web/index";
import type { IMixer } from "../src/web/mixer/index";

// ── Les faux ────────────────────────────────────────────────────────────────

type Listener = (...args: never[]) => void;

class FakeTarget {
  readonly listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, l: Listener): void {
    let set = this.listeners.get(type);
    if (set === undefined) this.listeners.set(type, (set = new Set()));
    set.add(l);
  }
  removeEventListener(type: string, l: Listener): void {
    this.listeners.get(type)?.delete(l);
  }
  fire(type: string): void {
    for (const l of Array.from(this.listeners.get(type) ?? []))
      (l as () => void)();
  }
  get listening(): number {
    let n = 0;
    for (const s of this.listeners.values()) n += s.size;
    return n;
  }
}

class FakeTrack {
  stopped = false;
  constructor(readonly kind: "audio" | "video") {}
  stop(): void {
    this.stopped = true;
  }
}

class FakeStream {
  constructor(readonly tracks: FakeTrack[] = []) {}
  getTracks(): FakeTrack[] {
    return this.tracks;
  }
  getAudioTracks(): FakeTrack[] {
    return this.tracks.filter((t) => t.kind === "audio");
  }
}

class FakeEl extends FakeTarget {
  readonly style: Record<string, string> = { cssText: "" };
  readonly children: FakeEl[] = [];
  parent: FakeEl | null = null;
  textContent = "";
  readonly dataset: Record<string, string> = {};
  /** Écritures de `className`. */
  classWrites = 0;
  #className = "";
  get className(): string {
    return this.#className;
  }
  set className(v: string) {
    this.#className = v;
    this.classWrites++;
  }
  get ownerDocument(): FakeDoc | null {
    return this.doc;
  }
  #width = 0;
  #height = 0;
  get width(): number {
    return this.#width;
  }
  set width(v: number) {
    this.#width = v;
    this.resizes++;
  }
  get height(): number {
    return this.#height;
  }
  set height(v: number) {
    this.#height = v;
    this.resizes++;
  }
  /** Changements de taille du canvas. */
  resizes = 0;
  draws = 0;
  muted = false;
  playsInline = false;
  autoplay = false;
  srcObject: unknown = null;
  playing = false;
  videoWidth = 1280;
  videoHeight = 720;
  /** Le rappel d'image en attente (`requestVideoFrameCallback`). */
  frameCallback: (() => void) | null = null;
  sink: string | null = null;
  setSinkId?: (id: string) => Promise<void>;
  captureStream?: () => FakeStream;
  requestFullscreen: (options?: { screen?: unknown }) => Promise<void> = () =>
    Promise.reject(new Error("pas de geste"));
  constructor(
    readonly tag: string,
    readonly doc: FakeDoc | null,
  ) {
    super();
    if (tag === "audio" && doc?.sinks !== false)
      this.setSinkId = (id) => {
        if (doc?.sinkFails === true)
          return Promise.reject(new Error("appareil absent"));
        this.sink = id;
        return Promise.resolve();
      };
  }
  append(...els: FakeEl[]): void {
    for (const el of els) {
      el.parent = this;
      this.children.push(el);
    }
  }
  prepend(el: FakeEl): void {
    el.parent = this;
    this.children.unshift(el);
  }
  remove(): void {
    const siblings = this.parent?.children;
    if (siblings !== undefined) siblings.splice(siblings.indexOf(this), 1);
    this.parent = null;
  }
  getContext(): unknown {
    if (this.doc?.canvas2d === false) return null;
    return {
      drawImage: (): void => {
        this.draws++;
      },
    };
  }
  play(): Promise<void> {
    this.playing = true;
    return Promise.resolve();
  }
  pause(): void {
    this.playing = false;
  }
  requestVideoFrameCallback(cb: () => void): number {
    this.frameCallback = cb;
    return 1;
  }
  cancelVideoFrameCallback(): void {
    this.frameCallback = null;
  }
  /** Tous les descendants. */
  all(): FakeEl[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
}
class FakeSheet {
  readonly rules: string[] = [];
  insertRule(rule: string): number {
    this.rules.push(rule);
    return 0;
  }
}

class FakeDoc extends FakeTarget {
  title = "";
  defaultView: FakeWin | null = null;
  /** `undefined` : un navigateur sans feuilles construites. */
  adoptedStyleSheets: FakeSheet[] | undefined = [];
  readonly body = new FakeEl("body", this);
  readonly documentElement = new FakeEl("html", this);
  fullscreenElement: FakeEl | null = null;
  readonly made: FakeEl[] = [];
  /** `false` : les `<audio>` n'ont pas `setSinkId`. */
  sinks = true;
  sinkFails = false;
  canvas2d = true;
  createElement(tag: string): FakeEl {
    const el = new FakeEl(tag, this);
    this.made.push(el);
    return el;
  }
}

class FakeWin extends FakeTarget {
  readonly document = new FakeDoc();
  closed = false;
  /** Les rappels d'affichage en attente. */
  readonly rafs = new Map<number, () => void>();
  readonly rafCallbacks = new Set<() => void>();
  #n = 0;
  readonly CSSStyleSheet = FakeSheet;
  readonly origin = "https://regie.test";
  /** Les gestes délégués à la fenêtre ; `gesture` faux : la régie n'en a pas à donner. */
  readonly delegated: unknown[] = [];
  gesture = true;
  postMessage(data: unknown, options: { delegate?: string }): void {
    if (!this.gesture) throw new Error("NotAllowedError");
    this.delegated.push(options.delegate);
    for (const l of Array.from(this.listeners.get("message") ?? []))
      (l as (e: { data: unknown }) => void)({ data });
  }
  constructor(readonly features: string) {
    super();
    this.document.defaultView = this;
  }
  requestAnimationFrame(cb: () => void): number {
    this.rafs.set(++this.#n, cb);
    this.rafCallbacks.add(cb);
    return this.#n;
  }
  cancelAnimationFrame(n: number): void {
    this.rafs.delete(n);
  }
  /** Un rafraîchissement de l'écran. */
  refresh(): void {
    const due = [...this.rafs.values()];
    this.rafs.clear();
    for (const cb of due) cb();
  }
  close(): void {
    this.closed = true;
  }
  /** La personne met la fenêtre en plein écran (ou en sort). */
  setFullscreen(on: boolean): void {
    this.document.fullscreenElement = on ? this.document.documentElement : null;
    this.document.fire("fullscreenchange");
  }
}

class FakeFrame {
  closed = 0;
  constructor(
    readonly displayWidth = 1920,
    readonly displayHeight = 1080,
  ) {}
  close(): void {
    this.closed++;
  }
}

class FakeFeed {
  readonly width = 1920;
  readonly height = 1080;
  readonly subscribers = new Set<(frame: VideoFrame, at: number) => void>();
  readonly given: FakeFrame[] = [];
  subscribe(l: (frame: VideoFrame, at: number) => void): () => void {
    this.subscribers.add(l);
    return () => {
      this.subscribers.delete(l);
    };
  }
  emit(frame = new FakeFrame()): FakeFrame {
    this.given.push(frame);
    for (const l of this.subscribers) l(frame as unknown as VideoFrame, 0);
    return frame;
  }
  get feed(): IFrameFeed {
    return this;
  }
}

class FakeScreens extends FakeTarget implements IScreenDetails {
  screens: IScreenDetailed[];
  currentScreen: IScreenDetailed;
  constructor(screens: IScreenDetailed[]) {
    super();
    this.screens = screens;
    this.currentScreen = screens[0] as IScreenDetailed;
  }
}

const display = (
  label: string,
  left: number,
  isInternal = false,
): IScreenDetailed => ({
  label,
  left,
  top: 0,
  width: 1920,
  height: 1080,
  availLeft: left,
  availTop: 25,
  availWidth: 1920,
  availHeight: 1055,
  isPrimary: left === 0,
  isInternal,
  devicePixelRatio: 1,
});

class FakeHost extends FakeTarget {
  readonly document = new FakeDoc();
  readonly windows: FakeWin[] = [];
  blocked = false;
  /** Posé avant chaque ouverture : le plein écran sans geste est-il accordé ? */
  grantsFullscreen = false;
  readonly fullscreenAsked: unknown[] = [];
  getScreenDetails?: () => Promise<IScreenDetails>;
  open(_url?: string, _target?: string, features = ""): FakeWin | null {
    if (this.blocked) return null;
    const win = new FakeWin(features);
    win.document.documentElement.requestFullscreen = (options) => {
      this.fullscreenAsked.push(options?.screen ?? null);
      if (!this.grantsFullscreen)
        return Promise.reject(new Error("pas de geste"));
      win.setFullscreen(true);
      return Promise.resolve();
    };
    this.windows.push(win);
    return win;
  }
  get host(): IScreensHost {
    return this as unknown as IScreensHost;
  }
  get last(): FakeWin {
    return this.windows.at(-1) as FakeWin;
  }
}

class FakeSound implements IScreenSound {
  delayMs = 0;
  readonly stream: MediaStream | null;
  constructor(
    readonly id: string,
    readonly aligned: boolean,
    stream = true,
  ) {
    this.stream =
      aligned || !stream ? null : (new FakeStream() as unknown as MediaStream);
  }
  delay(ms: number): void {
    this.delayMs = ms;
  }
}

const feedImage = (f: FakeFeed): ScreenImage => ({
  kind: "feed",
  feed: f.feed,
});
const trackImage = (t: FakeTrack): ScreenImage => ({
  kind: "track",
  track: t as unknown as MediaStreamTrack,
});
const videoImage = (el: FakeEl): ScreenImage => ({
  kind: "video",
  element: el as unknown as HTMLVideoElement,
});
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

async function twoScreens(): Promise<{
  host: FakeHost;
  details: FakeScreens;
  screens: IScreens;
}> {
  const host = new FakeHost();
  const details = new FakeScreens([
    display("Interne", 0, true),
    display("HDMI", 1920),
  ]);
  host.getScreenDetails = () => Promise.resolve(details);
  return { host, details, screens: await openScreens({ host: host.host }) };
}

/** L'écran externe de `twoScreens`. */
function external(screens: IScreens): IScreenInfo {
  const hdmi = screens.list.at(1);
  if (hdmi === undefined) throw new Error("écran externe absent");
  return hdmi;
}

beforeEach(() => {
  vi.stubGlobal("MediaStream", FakeStream);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// ── Le calage ───────────────────────────────────────────────────────────────

describe("écrans — le calage son/image (EBU R 37)", () => {
  it("la cible : 40 ms d'avance, 60 ms de retard, bornes comprises", () => {
    expect([R37_EARLY_MS, R37_LATE_MS]).toEqual([40, 60]);
    expect(judgeAvSync(40)).toBe("in");
    expect(judgeAvSync(40.1)).toBe("audio-early");
    expect(judgeAvSync(-60)).toBe("in");
    expect(judgeAvSync(-60.1)).toBe("audio-late");
    expect(judgeAvSync(0)).toBe("in");
  });

  it("un son en avance : le retard de la sortie l'annule, arrondi à la ms", () => {
    expect(alignDelay(0, 82.4)).toEqual({
      delayMs: 82,
      residualMs: expect.closeTo(0.4, 9) as number,
      verdict: "in",
      imageDelayMs: 0,
    });
    // Mesuré avec 30 ms déjà posés : le retard s'AJOUTE.
    expect(alignDelay(30, 50).delayMs).toBe(80);
  });

  it("un son en retard : le retard descend jusqu'à 0, le reste est dit, et ce que l'image devrait attendre", () => {
    expect(alignDelay(100, -40)).toMatchObject({ delayMs: 60, residualMs: 0 });
    const bluetooth = alignDelay(20, -250);
    expect(bluetooth).toEqual({
      delayMs: 0,
      residualMs: -230,
      verdict: "audio-late",
      imageDelayMs: 230,
    });
    // Dans la cible sans retard possible : dit « dans la cible », l'image aurait 30 ms à attendre.
    expect(alignDelay(0, -30)).toMatchObject({
      verdict: "in",
      imageDelayMs: 30,
    });
  });

  it("au-delà de 1 000 ms, le retard plafonne et le reste est une avance", () => {
    expect(alignDelay(0, 1200)).toEqual({
      delayMs: 1000,
      residualMs: 200,
      verdict: "audio-early",
      imageDelayMs: 0,
    });
  });

  it("une mesure qui n'est pas un nombre est refusée", () => {
    expect(() => alignDelay(0, Number.NaN)).toThrow(RangeError);
    expect(() => alignDelay(Number.POSITIVE_INFINITY, 0)).toThrow(RangeError);
  });
});

// ── Les écrans ──────────────────────────────────────────────────────────────

describe("écrans — la liste et le placement", () => {
  it("sans Window Management (Safari, Firefox) : pas de placement, dit « unsupported », aucune liste", async () => {
    const host = new FakeHost();
    const screens = await openScreens({ host: host.host });
    expect(screens.placement).toBe(false);
    expect(screens.placementFault).toBe("unsupported");
    expect(screens.list).toEqual([]);
  });

  it("permission refusée : dit « denied », les sorties marchent quand même", async () => {
    const host = new FakeHost();
    host.getScreenDetails = () => Promise.reject(new Error("NotAllowedError"));
    const screens = await openScreens({ host: host.host });
    expect(screens.placementFault).toBe("denied");
    const out = screens.output({ id: "a", image: null });
    expect(out.placed).toBe(false);
    expect(out.hint).toBe("drag");
    expect(host.last.features).toBe("popup,width=960,height=540");
    screens.close();
  });

  it("permission accordée : les écrans, leur clé, celui de la régie", async () => {
    const { screens, details } = await twoScreens();
    expect(screens.placement).toBe(true);
    expect(screens.placementFault).toBeNull();
    expect(screens.list.map((s) => [s.id, s.current, s.isInternal])).toEqual([
      ["Interne@0,0,1920×1080", true, true],
      ["HDMI@1920,0,1920×1080", false, false],
    ]);
    expect(screens.list[1]?.detailed).toBe(details.screens[1]);
    screens.close();
    expect(details.listening).toBe(0);
  });

  it("un écran branché ou débranché : la liste suit, la sortie qui le visait est dite perdue", async () => {
    const { screens, details } = await twoScreens();
    const hdmi = external(screens);
    const out = screens.output({ id: "a", screen: hdmi, image: null });
    let changes = 0;
    let told = 0;
    screens.on(() => changes++);
    out.on(() => told++);
    details.screens = [details.screens[0] as IScreenDetailed];
    details.fire("screenschange");
    expect(screens.list).toHaveLength(1);
    expect(out.lost).toBe(true);
    expect([changes, told]).toEqual([1, 1]);
    details.screens = [
      details.screens[0] as IScreenDetailed,
      display("HDMI", 1920),
    ];
    details.fire("screenschange");
    expect(out.lost).toBe(false);
    screens.close();
  });
});

// ── Une sortie ──────────────────────────────────────────────────────────────

describe("écrans — une sortie : la fenêtre", () => {
  it("s'ouvre SUR son écran (zone utile), titrée, avec la consigne du clic", async () => {
    const { host, screens } = await twoScreens();
    const out = screens.output({
      id: "antenne",
      label: "ANTENNE",
      screen: external(screens),
      image: null,
    });
    expect(host.last.features).toBe(
      "popup,left=1920,top=25,width=1920,height=1055",
    );
    expect(host.last.document.title).toBe("ANTENNE");
    expect(out.placed).toBe(true);
    await settle();
    // Tenté sans geste, avec l'écran en préférence ; refusé : la consigne reste.
    expect(host.fullscreenAsked).toEqual([screens.list[1]?.detailed]);
    expect([out.state, out.hint]).toEqual(["open", "click"]);
    expect(host.last.document.body.all().map((e) => e.textContent)).toContain(
      "Cliquez pour passer en plein écran",
    );
    screens.close();
  });

  it("un clic dans la fenêtre la met en plein écran : la consigne s'efface, l'application est prévenue", async () => {
    const { host, screens } = await twoScreens();
    const out = screens.output({
      id: "a",
      screen: external(screens),
      image: null,
    });
    let told = 0;
    out.on(() => told++);
    await settle();
    host.grantsFullscreen = true;
    host.last.document.fire("click");
    await settle();
    expect([out.state, out.hint]).toEqual(["fullscreen", null]);
    expect(told).toBe(1);
    expect(
      host.last.document.body.all().every((e) => e.textContent === ""),
    ).toBe(true);
    // La personne sort du plein écran (Échap) : la consigne revient.
    host.last.setFullscreen(false);
    expect([out.state, out.hint]).toEqual(["open", "click"]);
    expect(await out.fullscreen()).toBe(true);
    screens.close();
  });

  it("le plein écran accordé à l'ouverture (un seul geste) : aucune consigne", async () => {
    const { host, screens } = await twoScreens();
    host.grantsFullscreen = true;
    const out = screens.output({
      id: "a",
      screen: external(screens),
      image: null,
    });
    await settle();
    expect([out.state, out.hint]).toEqual(["fullscreen", null]);
    screens.close();
  });

  it("textes de la consigne remplaçables", async () => {
    const host = new FakeHost();
    const screens = await openScreens({
      host: host.host,
      texts: { drag: "Drag me" },
    });
    screens.output({ id: "a", image: null });
    expect(host.last.document.body.all().map((e) => e.textContent)).toContain(
      "Drag me",
    );
    screens.close();
  });

  it("refus codés : fenêtre bloquée, identifiant en double, gestionnaire fermé", async () => {
    const { host, screens } = await twoScreens();
    host.blocked = true;
    expect(() => screens.output({ id: "a", image: null })).toThrow(
      expect.objectContaining({ reason: "blocked" }) as ScreenError,
    );
    expect(screens.outputs).toEqual([]);
    host.blocked = false;
    screens.output({ id: "a", image: null });
    expect(() => screens.multiview({ id: "a", tiles: [] })).toThrow(
      expect.objectContaining({ reason: "duplicate" }) as ScreenError,
    );
    screens.close();
    expect(() => screens.output({ id: "b", image: null })).toThrow(
      expect.objectContaining({ reason: "closed" }) as ScreenError,
    );
  });

  it("la personne ferme la fenêtre : tout est rendu, la sortie quitte la liste", async () => {
    const { host, screens } = await twoScreens();
    const feed = new FakeFeed();
    const sound = new FakeSound("aux", false);
    const out = screens.output({
      id: "a",
      image: feedImage(feed),
      sound: { output: sound, sinkId: "hdmi" },
    });
    let told = 0;
    out.on(() => told++);
    const win = host.last;
    const audio = host.document.made[0] as FakeEl;
    await settle();
    expect(audio.playing).toBe(true);
    win.fire("pagehide");
    expect(out.state).toBe("closed");
    expect(told).toBe(1);
    expect(screens.outputs).toEqual([]);
    expect(feed.subscribers.size).toBe(0);
    expect([audio.playing, audio.srcObject]).toEqual([false, null]);
    expect(win.listening + win.document.listening).toBe(0);
    screens.close();
  });
});

describe("écrans — le départ de la régie, et son plein écran", () => {
  it("page rechargée ou quittée (pagehide) : chaque fenêtre se ferme, le flux est rendu", async () => {
    const { host, screens } = await twoScreens();
    const feed = new FakeFeed();
    screens.output({ id: "a", image: feedImage(feed) });
    screens.multiview({ id: "b", tiles: [] });
    expect(host.listening).toBe(1);
    host.fire("pagehide");
    expect(host.windows.map((w) => w.closed)).toEqual([true, true]);
    expect(host.windows.map((w) => w.listening)).toEqual([0, 0]);
    expect(feed.subscribers.size).toBe(0);
    expect(screens.outputs).toEqual([]);
    // Rendue par le cache d'historique, la page peut rouvrir ses écrans.
    screens.output({ id: "a", image: null });
    expect(host.last.closed).toBe(false);
    screens.close();
    expect([host.last.closed, host.listening]).toEqual([true, 0]);
  });

  it("le clic de la régie est délégué à la fenêtre, qui passe en plein écran sur SON écran", async () => {
    const { host, screens } = await twoScreens();
    const out = screens.output({
      id: "a",
      screen: external(screens),
      image: null,
    });
    await settle();
    expect(out.state).toBe("open");
    host.grantsFullscreen = true;
    expect(await out.fullscreen()).toBe(true);
    expect(host.last.delegated).toEqual(["fullscreen"]);
    expect(host.fullscreenAsked.at(-1)).toBe(screens.list[1]?.detailed);
    expect(out.state).toBe("fullscreen");
    // Déjà en plein écran : rien à déléguer.
    expect(await out.fullscreen()).toBe(true);
    expect(host.last.delegated).toHaveLength(1);
  });

  it("image → mosaïque → image : la MÊME fenêtre, toujours en plein écran", async () => {
    const { host, screens } = await twoScreens();
    const out = screens.output({
      id: "a",
      screen: external(screens),
      image: null,
    });
    host.grantsFullscreen = true;
    expect(await out.fullscreen()).toBe(true);
    const feed = new FakeFeed();
    const solo = new FakeFeed();
    const mosaic = out.showMosaic({
      tiles: [
        { id: "antenne", label: "ANTENNE", image: feedImage(feed) },
        { id: "cam", label: "Caméra", image: null },
      ],
    });
    expect([out.mosaic, out.image, out.via]).toEqual([mosaic, null, null]);
    expect(mosaic.tiles).toEqual(["antenne", "cam"]);
    out.setImage(feedImage(solo));
    expect([out.mosaic, out.via]).toEqual([null, "canvas"]);
    expect([feed.subscribers.size, solo.subscribers.size]).toEqual([0, 1]);
    // La mosaïque quittée ne touche plus la fenêtre.
    expect(mosaic.tiles).toEqual([]);
    expect(() => {
      mosaic.setTile({ id: "cam", label: "Caméra", image: null });
    }).toThrow(expect.objectContaining({ reason: "closed" }));
    expect([host.windows.length, out.state]).toEqual([1, "fullscreen"]);
    out.close();
    expect(solo.subscribers.size).toBe(0);
  });

  it("sans geste à déléguer, ou refusé : faux, la consigne reste", async () => {
    const { host, screens } = await twoScreens();
    const out = screens.output({
      id: "a",
      screen: external(screens),
      image: null,
    });
    expect(await out.fullscreen()).toBe(false);
    host.last.gesture = false;
    expect(await out.fullscreen()).toBe(false);
    expect([out.state, out.hint]).toEqual(["open", "click"]);
  });
});

describe("écrans — une sortie : l'image", () => {
  it("l'ANTENNE (un flux d'images) : un dessin par image neuve, au rafraîchissement de la fenêtre ; l'image est fermée", async () => {
    const { host, screens } = await twoScreens();
    const feed = new FakeFeed();
    const out = screens.output({
      id: "a",
      screen: external(screens),
      image: feedImage(feed),
    });
    const win = host.last;
    const canvas = win.document.made.find((e) => e.tag === "canvas") as FakeEl;
    expect(out.via).toBe("canvas");
    expect(feed.subscribers.size).toBe(1);
    // Rien n'arrive : rien n'est demandé à l'écran, rien n'est dessiné.
    expect(win.rafs.size).toBe(0);
    win.refresh();
    expect(out.stats).toEqual({ frames: 0, draws: 0, skipped: 0 });

    const a = feed.emit();
    expect([canvas.draws, a.closed, win.rafs.size]).toEqual([0, 0, 1]);
    win.refresh();
    expect([canvas.draws, a.closed, win.rafs.size]).toEqual([1, 1, 0]);
    expect([canvas.width, canvas.height]).toEqual([1920, 1080]);

    // Un rafraîchissement sans image neuve : aucun dessin.
    win.refresh();
    expect(canvas.draws).toBe(1);

    for (let i = 0; i < 50; i++) {
      feed.emit();
      win.refresh();
    }
    expect(out.stats).toEqual({ frames: 51, draws: 51, skipped: 0 });
    expect(feed.given.every((f) => f.closed === 1)).toBe(true);
    // La taille du canvas n'est posée qu'une fois (deux écritures : largeur, hauteur).
    expect(canvas.resizes).toBe(2);
    // Chemin chaud sans allocation de fonction : le même rappel d'affichage à chaque image.
    expect(win.rafCallbacks.size).toBe(1);
    screens.close();
  });

  it("deux images dans le même rafraîchissement : UN dessin, la première fermée sans être dessinée", async () => {
    const { host, screens } = await twoScreens();
    const feed = new FakeFeed();
    const out = screens.output({ id: "a", image: feedImage(feed) });
    const a = feed.emit();
    const b = feed.emit();
    expect([a.closed, b.closed, host.last.rafs.size]).toEqual([1, 0, 1]);
    host.last.refresh();
    expect(out.stats).toEqual({ frames: 2, draws: 1, skipped: 1 });
    expect(b.closed).toBe(1);
    screens.close();
  });

  it("fenêtre cachée (aucun rafraîchissement) : aucune image ne s'empile, la dernière seule est tenue puis fermée à la fermeture", async () => {
    const { screens } = await twoScreens();
    const feed = new FakeFeed();
    const out = screens.output({ id: "a", image: feedImage(feed) });
    for (let i = 0; i < 100; i++) feed.emit();
    expect(feed.given.filter((f) => f.closed === 0)).toHaveLength(1);
    expect(out.stats).toEqual({ frames: 100, draws: 0, skipped: 99 });
    out.close();
    expect(feed.given.every((f) => f.closed === 1)).toBe(true);
    // Une image arrivée après la fermeture (déjà en route) est fermée aussitôt.
    screens.close();
  });

  it("une image de taille nouvelle : le canvas suit", async () => {
    const { host, screens } = await twoScreens();
    const feed = new FakeFeed();
    screens.output({ id: "a", image: feedImage(feed) });
    feed.emit();
    host.last.refresh();
    feed.emit(new FakeFrame(1280, 720));
    host.last.refresh();
    const canvas = host.last.document.made.find(
      (e) => e.tag === "canvas",
    ) as FakeEl;
    expect([canvas.width, canvas.height, canvas.resizes]).toEqual([
      1280, 720, 4,
    ]);
    screens.close();
  });

  it("une tranche en piste (webcam, partage) : une <video> de la fenêtre, AUCUN dessin de la lib ; la piste n'est pas arrêtée", async () => {
    const { host, screens } = await twoScreens();
    const track = new FakeTrack("video");
    const out = screens.output({ id: "cam", image: trackImage(track) });
    const win = host.last;
    const video = win.document.made.find((e) => e.tag === "video") as FakeEl;
    expect(out.via).toBe("stream");
    expect([video.muted, video.playing]).toEqual([true, true]);
    expect((video.srcObject as FakeStream).tracks).toEqual([track]);
    expect(win.rafs.size).toBe(0);
    out.close();
    expect([video.playing, video.srcObject, track.stopped]).toEqual([
      false,
      null,
      false,
    ]);
    expect(out.stats).toEqual({ frames: 0, draws: 0, skipped: 0 });
    screens.close();
  });

  it("une tranche en <video> (la TV) : son flux dans une <video> de la fenêtre, sans son ; rendu à la fermeture", async () => {
    const { host, screens } = await twoScreens();
    const source = new FakeEl("video", null);
    const captured = new FakeStream([
      new FakeTrack("video"),
      new FakeTrack("audio"),
    ]);
    source.captureStream = () => captured;
    const out = screens.output({ id: "tv", image: videoImage(source) });
    expect(out.via).toBe("stream");
    expect(captured.tracks.map((t) => t.stopped)).toEqual([false, true]);
    expect(source.frameCallback).toBeNull();
    out.close();
    expect(captured.tracks.every((t) => t.stopped)).toBe(true);
    expect(host.last.closed).toBe(true);
    screens.close();
  });

  it("une <video> sans captureStream (Safari), ou qui le refuse : dessinée à chaque image qu'elle MONTRE, pas plus", async () => {
    const { host, screens } = await twoScreens();
    const source = new FakeEl("video", null);
    source.captureStream = () => {
      throw new Error("SecurityError");
    };
    const out = screens.output({ id: "tv", image: videoImage(source) });
    const canvas = host.last.document.made.find(
      (e) => e.tag === "canvas",
    ) as FakeEl;
    expect(out.via).toBe("element");
    expect(canvas.draws).toBe(0);
    for (let i = 0; i < 3; i++) source.frameCallback?.();
    expect([canvas.draws, canvas.width, canvas.height]).toEqual([3, 1280, 720]);
    expect(out.stats.draws).toBe(3);
    // Sans image encore (taille nulle) : rien.
    source.videoWidth = 0;
    source.frameCallback?.();
    expect(canvas.draws).toBe(3);
    out.close();
    expect(source.frameCallback).toBeNull();
    screens.close();
  });

  it("setImage change l'image sans rouvrir la fenêtre ; l'ancienne vue est rendue ; null : noir", async () => {
    const { host, screens } = await twoScreens();
    const feed = new FakeFeed();
    const out = screens.output({ id: "a", image: feedImage(feed) });
    const held = feed.emit();
    const track = new FakeTrack("video");
    out.setImage(trackImage(track));
    expect([feed.subscribers.size, held.closed, host.last.rafs.size]).toEqual([
      0, 1, 0,
    ]);
    expect([out.via, host.windows.length]).toEqual(["stream", 1]);
    expect(
      host.last.document.body.all().filter((e) => e.tag === "canvas"),
    ).toEqual([]);
    out.setImage(null);
    expect([out.via, out.image]).toEqual([null, null]);
    expect(
      host.last.document.body.all().filter((e) => e.tag === "video"),
    ).toEqual([]);
    screens.close();
  });

  it("une image refusée (pas de canvas 2D) : l'ancienne reste ; à l'ouverture, rien ne reste", async () => {
    const { host, screens } = await twoScreens();
    const track = new FakeTrack("video");
    const out = screens.output({ id: "a", image: trackImage(track) });
    host.last.document.canvas2d = false;
    expect(() => {
      out.setImage(feedImage(new FakeFeed()));
    }).toThrow(
      expect.objectContaining({ reason: "unsupported" }) as ScreenError,
    );
    expect(out.via).toBe("stream");
    out.close();
    // À l'ouverture : la fenêtre est refermée, la sortie n'existe pas.
    const open = host.open.bind(host);
    host.open = (...args) => {
      const win = open(...args);
      if (win !== null) win.document.canvas2d = false;
      return win;
    };
    expect(() =>
      screens.output({ id: "b", image: feedImage(new FakeFeed()) }),
    ).toThrow(ScreenError);
    expect(host.last.closed).toBe(true);
    expect(screens.outputs).toEqual([]);
    screens.close();
  });

  it("le PRÊT suit la régie : l'image change au changement de PRÊT seulement", async () => {
    const { screens } = await twoScreens();
    const out = screens.output({ id: "pret", image: null });
    const set = vi.spyOn(out, "setImage");
    const listeners = new Set<(s: { preview: string | null }) => void>();
    const mixer = {
      state: { preview: "cam" as string | null },
      on(_type: "state", l: (s: { preview: string | null }) => void) {
        listeners.add(l);
        return () => {
          listeners.delete(l);
        };
      },
    };
    const images: Record<string, ScreenImage> = {
      cam: trackImage(new FakeTrack("video")),
      tv: trackImage(new FakeTrack("video")),
    };
    const off = followPreview(out, mixer, (id) => images[id] ?? null);
    expect(out.image).toBe(images.cam);
    // Un état qui ne change pas le PRÊT (une transition) : rien.
    for (const l of listeners) l({ preview: "cam" });
    expect(set).toHaveBeenCalledTimes(1);
    for (const l of listeners) l({ preview: "tv" });
    expect(out.image).toBe(images.tv);
    for (const l of listeners) l({ preview: null });
    expect(out.image).toBeNull();
    off();
    expect(listeners.size).toBe(0);
    screens.close();
  });
});

describe("écrans — une sortie : le son et le calage", () => {
  it("vers des canaux de la carte : calé, rien à jouer", async () => {
    const { host, screens } = await twoScreens();
    const out = screens.output({
      id: "a",
      image: null,
      sound: { output: new FakeSound("aux", true) },
    });
    expect(out.sound).toMatchObject({
      route: "card",
      aligned: true,
      sinkId: null,
      error: null,
    });
    expect(host.document.made).toEqual([]);
    screens.close();
  });

  it("vers l'écran lui-même : un <audio> dirigé vers son appareil — NON calé", async () => {
    const { host, screens } = await twoScreens();
    const sound = new FakeSound("aux", false);
    const out = screens.output({
      id: "a",
      image: null,
      sound: { output: sound, sinkId: "hdmi-1" },
    });
    await settle();
    const audio = host.document.made[0] as FakeEl;
    expect([audio.tag, audio.sink, audio.playing, audio.srcObject]).toEqual([
      "audio",
      "hdmi-1",
      true,
      sound.stream,
    ]);
    expect(out.sound).toMatchObject({
      route: "screen",
      aligned: false,
      sinkId: "hdmi-1",
      error: null,
    });
    // Sans appareil : le flux est laissé à l'application.
    out.setSound({ output: sound });
    expect(out.sound?.route).toBe("app");
    expect([audio.playing, audio.srcObject]).toEqual([false, null]);
    out.setSound(null);
    expect(out.sound).toBeNull();
    screens.close();
  });

  it("refus codés : pas de setSinkId, pas de flux — l'ancien son reste", async () => {
    const { host, screens } = await twoScreens();
    const card = new FakeSound("carte", true);
    const out = screens.output({
      id: "a",
      image: null,
      sound: { output: card },
    });
    host.document.sinks = false;
    expect(() => {
      out.setSound({ output: new FakeSound("aux", false), sinkId: "x" });
    }).toThrow(
      expect.objectContaining({ reason: "unsupported" }) as ScreenError,
    );
    expect(() => {
      out.setSound({
        output: new FakeSound("hors-ligne", false, false),
        sinkId: "x",
      });
    }).toThrow(
      expect.objectContaining({ reason: "unsupported" }) as ScreenError,
    );
    expect(out.sound?.output).toBe(card);
    // À l'ouverture : la fenêtre est refermée.
    expect(() =>
      screens.output({
        id: "b",
        image: null,
        sound: { output: new FakeSound("aux", false), sinkId: "x" },
      }),
    ).toThrow(ScreenError);
    expect(host.last.closed).toBe(true);
    expect(screens.outputs).toHaveLength(1);
    screens.close();
  });

  it("l'appareil refuse le son : dit dans `sound.error`, l'application est prévenue", async () => {
    const { host, screens } = await twoScreens();
    host.document.sinkFails = true;
    const out = screens.output({
      id: "a",
      image: null,
      sound: { output: new FakeSound("aux", false), sinkId: "parti" },
    });
    let told = 0;
    out.on(() => told++);
    await settle();
    expect(out.sound?.error).toBe("appareil absent");
    expect(told).toBe(1);
    screens.close();
  });

  it("calibrate pose le retard du son, et `sync` dit le reste contre EBU R 37", async () => {
    const { screens } = await twoScreens();
    const sound = new FakeSound("aux", false);
    const out = screens.output({
      id: "a",
      image: null,
      sound: { output: sound, sinkId: "hdmi" },
    });
    expect(out.sync).toBeNull();
    // L'écran a 85 ms de latence : le blip s'entend 85 ms avant le flash.
    expect(out.calibrate(85)).toMatchObject({
      delayMs: 85,
      residualMs: 0,
      verdict: "in",
    });
    expect(sound.delayMs).toBe(85);
    expect(out.sync).toMatchObject({
      residualMs: 0,
      verdict: "in",
      imageDelayMs: 0,
    });
    // Le retard est changé à la main depuis : le reste suit, hors cible dit.
    sound.delay(0);
    expect(out.sync).toMatchObject({ residualMs: 85, verdict: "audio-early" });
    sound.delay(85 + 70);
    expect(out.sync).toMatchObject({ residualMs: -70, verdict: "audio-late" });
    // Seconde mesure, faite au retard présent : elle s'y ajoute.
    expect(out.calibrate(-70).delayMs).toBe(85);
    // Un son en retard sans retard à retirer : l'image devrait attendre — la lib ne le fait pas, elle le dit.
    sound.delay(0);
    expect(out.calibrate(-250)).toMatchObject({
      delayMs: 0,
      verdict: "audio-late",
      imageDelayMs: 250,
    });
    expect(out.sync?.imageDelayMs).toBe(250);
    // Un autre son : la mesure ne vaut plus.
    out.setSound({ output: new FakeSound("autre", true) });
    expect(out.sync).toBeNull();
    screens.close();
  });

  it("caler une sortie sans son est refusé", async () => {
    const { screens } = await twoScreens();
    const out = screens.output({ id: "a", image: null });
    expect(() => out.calibrate(10)).toThrow(
      expect.objectContaining({ reason: "unsupported" }) as ScreenError,
    );
    screens.close();
  });
});

describe("écrans — ce que l'application y branche, par sa forme", () => {
  it("une sortie de la console est le son d'un écran ; le mélangeur d'images mène le PRÊT ; son antenne est une image", () => {
    expectTypeOf<IConsoleOutput>().toExtend<IScreenSound>();
    expectTypeOf<IMixer>().toExtend<IPreviewSource>();
    expectTypeOf<{
      kind: "feed";
      feed: IMixer["output"];
    }>().toExtend<ScreenImage>();
  });
});

describe("écrans — une entrée à part, chargée à la demande", () => {
  it(
    "`media/web` n'en porte rien ; sa taille est mesurée (gzip −9, minifiée)",
    { timeout: 60_000 },
    async () => {
      const media = join(
        dirname(fileURLToPath(import.meta.url)),
        "../src",
      );
      const bundled = async (entry: string): Promise<string> => {
        const bundle = await rolldown({
          input: join(media, entry),
          logLevel: "silent",
          external: (id) => !/^[./#]/u.test(id) && !id.startsWith(media),
        });
        const { output } = await bundle.generate({
          format: "esm",
          minify: true,
        });
        await bundle.close();
        return output.map((o) => (o.type === "chunk" ? o.code : "")).join("");
      };
      const screens = await bundled("web/screens/index.ts");
      // La marque de l'entrée : le nom de ses fenêtres.
      expect(screens).toContain("nodefony-screen-");
      expect(await bundled("web/index.ts")).not.toContain("nodefony-screen-");
      const kb = gzipSync(screens, { level: 9 }).length / 1024;
      console.info(`media/web/screens : ${kb.toFixed(2)} Ko gzip`);
      // Le budget se décide dans .size-budgets.json ; ici, un garde-fou large.
      expect(kb).toBeLessThan(8);
    },
  );
});

// ── Le multiview ────────────────────────────────────────────────────────────

describe("écrans — le multiview", () => {
  it("UNE fenêtre pour toutes les cases ; la lib ne dessine que les flux d'images, une fois par image", async () => {
    const { host, screens } = await twoScreens();
    const feed = new FakeFeed();
    const tracks = [
      new FakeTrack("video"),
      new FakeTrack("video"),
      new FakeTrack("video"),
    ];
    const view = screens.multiview({
      id: "mv",
      label: "MULTIVIEW",
      screen: external(screens),
      tiles: [
        { id: "antenne", label: "ANTENNE", image: feedImage(feed) },
        ...tracks.map((t, i) => ({
          id: `cam${i}`,
          label: `CAM ${i + 1}`,
          image: trackImage(t),
        })),
      ],
    });
    expect(host.windows).toHaveLength(1);
    expect(view.tiles).toEqual(["antenne", "cam0", "cam1", "cam2"]);
    expect(view.tiles.map((id) => view.via(id))).toEqual([
      "canvas",
      "stream",
      "stream",
      "stream",
    ]);
    const win = host.last;
    const root = win.document.body.children[0] as FakeEl;
    // Quatre cases : une grille de deux colonnes.
    expect(root.style.gridTemplateColumns).toBe("repeat(2,1fr)");
    expect(root.children).toHaveLength(4);
    expect(
      root
        .all()
        .map((e) => e.textContent)
        .filter((t) => t !== ""),
    ).toEqual(["ANTENNE", "CAM 1", "CAM 2", "CAM 3"]);
    // 25 images d'antenne : 25 dessins en tout, quel que soit le nombre de cases.
    for (let i = 0; i < 25; i++) {
      feed.emit();
      win.refresh();
    }
    expect(view.stats).toEqual({ frames: 25, draws: 25, skipped: 0 });
    // Un seul rappel d'affichage demandé à la fois pour la fenêtre.
    expect(win.rafCallbacks.size).toBe(1);
    screens.close();
    expect(tracks.every((t) => !t.stopped)).toBe(true);
  });

  it("cases posées, remplacées, retirées : la grille suit, chaque vue est rendue", async () => {
    const { host, screens } = await twoScreens();
    const view = screens.multiview({ id: "mv", tiles: [] });
    const root = host.last.document.body.children[0] as FakeEl;
    expect(root.style.gridTemplateColumns).toBe("repeat(1,1fr)");
    const feed = new FakeFeed();
    for (let i = 0; i < 5; i++)
      view.setTile({
        id: `t${i}`,
        label: `T${i}`,
        image: i === 0 ? feedImage(feed) : null,
      });
    expect(root.style.gridTemplateColumns).toBe("repeat(3,1fr)");
    // Remplacée : même place, l'ancien flux rendu, le libellé à jour.
    view.setTile({
      id: "t0",
      label: "ZÉRO",
      image: trackImage(new FakeTrack("video")),
    });
    expect(feed.subscribers.size).toBe(0);
    expect(view.tiles[0]).toBe("t0");
    expect(
      (root.children[0] as FakeEl).all().map((e) => e.textContent),
    ).toContain("ZÉRO");
    view.removeTile("t4");
    view.removeTile("absente");
    expect([view.tiles.length, root.children.length]).toEqual([4, 4]);
    expect(root.style.gridTemplateColumns).toBe("repeat(2,1fr)");
    screens.close();
  });

  it("colonnes imposées, et le témoin d'une case (rouge : antenne ; vert : prêt)", async () => {
    const { host, screens } = await twoScreens();
    const view = screens.multiview({
      id: "mv",
      columns: 4,
      tiles: [
        { id: "a", label: "A", image: null },
        { id: "b", label: "B", image: null },
      ],
    });
    const root = host.last.document.body.children[0] as FakeEl;
    expect(root.style.gridTemplateColumns).toBe("repeat(4,1fr)");
    const [a, b] = root.children as [FakeEl, FakeEl];
    view.tally("a", "program");
    view.tally("b", "preview");
    view.tally("absente", "program");
    // Le témoin est UNE classe : aucun style écrit, aucun dessin.
    expect([a.className, b.className]).toEqual([
      "nf-tally-program",
      "nf-tally-preview",
    ]);
    const sheets = host.last.document.adoptedStyleSheets ?? [];
    expect(sheets).toHaveLength(1);
    expect(sheets[0]?.rules.join("")).toMatch(
      /\.nf-tally-program\{[^}]*#e02020.*\.nf-tally-preview\{[^}]*#20b040/u,
    );
    view.tally("a", null);
    expect(a.className).toBe("");
    screens.close();
    expect(host.last.document.adoptedStyleSheets).toEqual([]);
  });
});

// ── La grille, brique autonome ──────────────────────────────────────────────

/** Une page : sa fenêtre et un conteneur dans son `<body>`. */
const pageOf = (): { win: FakeWin; container: FakeEl } => {
  const win = new FakeWin("");
  const container = win.document.createElement("section");
  win.document.body.append(container);
  return { win, container };
};
const el = (e: FakeEl): HTMLElement => e as unknown as HTMLElement;

describe("écrans — la grille, posable dans n'importe quel élément (la future galerie de visio)", () => {
  it("dans une PAGE, sans fenêtre d'écran ni gestionnaire : une case par piste, une <video> chacune, AUCUN dessin de la lib", () => {
    const { win, container } = pageOf();
    const tracks = [0, 1, 2, 3, 4].map(() => new FakeTrack("video"));
    const grid = mountGrid(el(container), {
      tiles: tracks.map((t, i) => ({
        id: `p${i}`,
        label: `Participant ${i + 1}`,
        image: trackImage(t),
      })),
    });
    const root = container.children[0] as FakeEl;
    expect(grid.el).toBe(root);
    expect(grid.tiles).toEqual(["p0", "p1", "p2", "p3", "p4"]);
    expect(root.children.map((c) => c.dataset.tile)).toEqual(grid.tiles);
    expect(root.style.gridTemplateColumns).toBe("repeat(3,1fr)");
    expect(grid.tiles.map((id) => grid.via(id))).toEqual(
      Array.from({ length: 5 }, () => "stream"),
    );
    const videos = root.all().filter((e) => e.tag === "video");
    expect(videos).toHaveLength(5);
    expect(videos.every((v) => v.muted && v.playing)).toBe(true);
    // Rien par image : aucun rappel d'affichage, aucun canvas, aucun dessin.
    for (let i = 0; i < 10; i++) win.refresh();
    expect(win.rafCallbacks.size).toBe(0);
    expect(root.all().filter((e) => e.tag === "canvas")).toHaveLength(0);
    expect(grid.stats).toEqual({ frames: 0, draws: 0, skipped: 0 });
    grid.unmount();
    expect(container.children).toHaveLength(0);
    expect(tracks.every((t) => !t.stopped)).toBe(true);
    expect(videos.every((v) => !v.playing && v.srcObject === null)).toBe(true);
  });

  it("un participant arrive, change de nom, coupe sa caméra, repart : la case garde sa place, les colonnes ne sont écrites que quand leur nombre change", () => {
    const { container } = pageOf();
    const grid = mountGrid(el(container));
    const root = container.children[0] as FakeEl;
    let writes = 0;
    let columns = root.style.gridTemplateColumns ?? "";
    Object.defineProperty(root.style, "gridTemplateColumns", {
      get: () => columns,
      set: (v: string) => {
        columns = v;
        writes++;
      },
    });
    const cam = new FakeTrack("video");
    grid.setTile({ id: "a", image: trackImage(cam) });
    // Sans libellé : aucun élément de libellé.
    expect((root.children[0] as FakeEl).children.map((c) => c.tag)).toEqual([
      "video",
    ]);
    grid.setTile({ id: "b", label: "B", image: null });
    grid.setTile({ id: "c", label: "C", image: null });
    grid.setTile({ id: "d", label: "D", image: null });
    expect(columns).toBe("repeat(2,1fr)");
    // 1 → 2 colonnes : une seule écriture pour quatre cases posées.
    expect(writes).toBe(1);
    // Le nom arrive après : le libellé est créé, la case garde sa place et son image.
    grid.setTile({ id: "a", label: "Alice", image: trackImage(cam) });
    expect(grid.tiles[0]).toBe("a");
    expect(
      (root.children[0] as FakeEl).children.map((c) => c.textContent),
    ).toEqual(["", "Alice"]);
    // Caméra coupée : case noire, le libellé reste (non redonné).
    grid.setTile({ id: "a", image: null });
    expect(grid.via("a")).toBeNull();
    expect(
      (root.children[0] as FakeEl).children.map((c) => c.textContent),
    ).toEqual(["Alice"]);
    grid.removeTile("d");
    grid.removeTile("absente");
    expect(grid.tiles).toEqual(["a", "b", "c"]);
    // 3 cases tiennent encore en 2 colonnes : rien n'est écrit.
    expect(writes).toBe(1);
    grid.columns(3);
    grid.columns(3);
    expect([columns, writes]).toEqual(["repeat(3,1fr)", 2]);
    grid.columns(null);
    expect([columns, writes]).toEqual(["repeat(2,1fr)", 3]);
    grid.unmount();
    grid.unmount();
    expect(cam.stopped).toBe(false);
    // Retirée : refus codé, rien de posé.
    expect(() => {
      grid.setTile({ id: "z", image: null });
    }).toThrow(expect.objectContaining({ reason: "closed" }));
    expect(grid.tiles).toEqual([]);
  });

  it("le témoin est une classe au nom libre (« parle ») : une écriture par changement, aucune quand il ne change pas", () => {
    const { container } = pageOf();
    const grid = mountGrid(el(container), {
      tiles: [
        { id: "a", image: null },
        { id: "b", image: null },
      ],
    });
    const [a, b] = (container.children[0] as FakeEl).children as [
      FakeEl,
      FakeEl,
    ];
    grid.tally("a", "speaking");
    grid.tally("a", "speaking");
    grid.tally("b", null);
    grid.tally("absente", "speaking");
    expect([a.className, a.classWrites]).toEqual(["nf-tally-speaking", 1]);
    expect(b.classWrites).toBe(0);
    grid.tally("a", null);
    expect([a.className, a.classWrites]).toEqual(["", 2]);
    grid.unmount();
  });

  it("la feuille des témoins : UNE par document quel que soit le nombre de grilles, rendue à la dernière ; sans feuilles construites, un <style> dans la grille", () => {
    const { win, container } = pageOf();
    const doc = win.document;
    const one = mountGrid(el(container));
    const two = mountGrid(el(container));
    expect(doc.adoptedStyleSheets).toHaveLength(1);
    one.unmount();
    expect(doc.adoptedStyleSheets).toHaveLength(1);
    two.unmount();
    expect(doc.adoptedStyleSheets).toEqual([]);
    // Une grille reposée ensuite retrouve sa feuille.
    const three = mountGrid(el(container));
    expect(doc.adoptedStyleSheets).toHaveLength(1);
    three.unmount();
    doc.adoptedStyleSheets = undefined;
    const old = mountGrid(el(container));
    const style = (container.children[0] as FakeEl).children[0] as FakeEl;
    expect([style.tag, style.textContent]).toEqual([
      "style",
      expect.stringContaining(".nf-tally-program{"),
    ]);
    old.unmount();
    expect(container.all()).toHaveLength(0);
  });

  it("refus codés : un conteneur hors de toute fenêtre ; une image refusée au montage ne laisse rien, à la pose elle laisse la case comme elle était", () => {
    const orphan = new FakeDoc().createElement("div");
    expect(() => mountGrid(el(orphan))).toThrow(
      expect.objectContaining({ reason: "unsupported" }),
    );
    const { win, container } = pageOf();
    const feed = new FakeFeed();
    win.document.canvas2d = false;
    expect(() =>
      mountGrid(el(container), {
        tiles: [
          { id: "cam", image: trackImage(new FakeTrack("video")) },
          { id: "antenne", image: feedImage(feed) },
        ],
      }),
    ).toThrow(expect.objectContaining({ reason: "unsupported" }));
    expect(container.all()).toHaveLength(0);
    expect(win.document.adoptedStyleSheets).toEqual([]);
    expect(feed.subscribers.size).toBe(0);
    const grid = mountGrid(el(container), {
      tiles: [{ id: "a", label: "A", image: null }],
    });
    expect(() => {
      grid.setTile({ id: "a", label: "AUTRE", image: feedImage(feed) });
    }).toThrow(expect.objectContaining({ reason: "unsupported" }));
    expect(() => {
      grid.setTile({ id: "neuve", image: feedImage(feed) });
    }).toThrow(expect.objectContaining({ reason: "unsupported" }));
    expect(grid.tiles).toEqual(["a"]);
    expect(
      (container.children[0] as FakeEl).all().map((e) => e.textContent),
    ).toEqual(["", "A"]);
    grid.unmount();
  });

  it("mémoire : 200 cycles poser / retirer dans une page (flux, piste, <video>, image en attente, témoin) ne laissent rien", () => {
    const { win, container } = pageOf();
    const doc = win.document;
    const feed = new FakeFeed();
    const cam = new FakeTrack("video");
    const tv = new FakeEl("video", null);
    const captures: FakeStream[] = [];
    tv.captureStream = () => {
      const s = new FakeStream([
        new FakeTrack("video"),
        new FakeTrack("audio"),
      ]);
      captures.push(s);
      return s;
    };
    const safari = new FakeEl("video", null);
    const madeByCycle: number[] = [];
    for (let i = 0; i < 200; i++) {
      const before = doc.made.length;
      const grid = mountGrid(el(container), {
        tiles: [
          { id: "antenne", label: "ANTENNE", image: feedImage(feed) },
          { id: "cam", label: "CAM", image: trackImage(cam) },
          { id: "tv", label: "TV", image: videoImage(tv) },
          { id: "safari", label: "S", image: videoImage(safari) },
        ],
      });
      feed.emit();
      win.refresh();
      grid.tally("cam", "speaking");
      // Des gestes en cours au retrait : une case remplacée, une retirée, une image en attente.
      grid.setTile({ id: "cam", image: feedImage(feed) });
      feed.emit();
      if (i % 2 === 0) grid.removeTile("antenne");
      grid.unmount();
      madeByCycle.push(doc.made.length - before);
    }
    expect(container.all()).toHaveLength(0);
    expect(doc.adoptedStyleSheets).toEqual([]);
    expect(win.rafs.size).toBe(0);
    expect(win.listening + doc.listening).toBe(0);
    expect(feed.subscribers.size).toBe(0);
    // Chaque image est fermée par chaque abonné qui l'a reçue : une fois la première, deux fois la seconde.
    expect(feed.given).toHaveLength(400);
    expect(feed.given.map((f) => f.closed)).toEqual(
      Array.from({ length: 400 }, (_, n) => (n % 2) + 1),
    );
    expect(captures).toHaveLength(200);
    expect(captures.every((s) => s.tracks.every((t) => t.stopped))).toBe(true);
    expect(cam.stopped).toBe(false);
    expect(safari.frameCallback).toBeNull();
    expect(new Set(madeByCycle).size).toBe(1);
  });
});

// ── La mémoire ──────────────────────────────────────────────────────────────

describe("écrans — mémoire : 200 cycles ouvrir / fermer", () => {
  it("fenêtres, écouteurs, vues, images, flux, <audio> : tout est rendu, le 200e cycle comme le premier", async () => {
    const { host, details, screens } = await twoScreens();
    const feed = new FakeFeed();
    const cam = new FakeTrack("video");
    const tv = new FakeEl("video", null);
    const captures: FakeStream[] = [];
    tv.captureStream = () => {
      const s = new FakeStream([
        new FakeTrack("video"),
        new FakeTrack("audio"),
      ]);
      captures.push(s);
      return s;
    };
    const safari = new FakeEl("video", null);
    const sound = new FakeSound("aux", false);
    const madeByCycle: number[] = [];
    for (let i = 0; i < 200; i++) {
      const before = host.windows.length;
      const audioBefore = host.document.made.length;
      const antenne = screens.output({
        id: "antenne",
        screen: external(screens),
        image: feedImage(feed),
        sound: { output: sound, sinkId: "hdmi" },
      });
      const retour = screens.output({ id: "retour", image: videoImage(tv) });
      const view = screens.multiview({
        id: "mv",
        tiles: [
          { id: "antenne", label: "ANTENNE", image: feedImage(feed) },
          { id: "cam", label: "CAM", image: trackImage(cam) },
          { id: "tv", label: "TV", image: videoImage(safari) },
        ],
      });
      const offs = [antenne.on(() => undefined), view.on(() => undefined)];
      feed.emit();
      for (const w of host.windows.slice(before)) w.refresh();
      // Des gestes en cours au retrait : une image en attente, un calage, un changement d'image.
      feed.emit();
      antenne.calibrate(40);
      retour.setImage(trackImage(cam));
      view.tally("cam", "program");
      if (i % 2 === 0) {
        antenne.close();
        retour.close();
        view.close();
      } else {
        // La personne ferme les fenêtres elle-même.
        for (const w of host.windows.slice(before)) w.fire("pagehide");
      }
      for (const off of offs) off();
      expect(screens.outputs).toEqual([]);
      madeByCycle.push(
        host.windows
          .slice(before)
          .reduce((n, w) => n + w.document.made.length, 0) +
          host.document.made.length -
          audioBefore,
      );
    }
    await settle();
    expect(host.windows).toHaveLength(600);
    expect(host.windows.every((w) => w.closed)).toBe(true);
    // Aucun écouteur, aucun rappel d'affichage, aucun élément laissé dans une fenêtre.
    expect(
      host.windows.reduce((n, w) => n + w.listening + w.document.listening, 0),
    ).toBe(0);
    expect(host.windows.reduce((n, w) => n + w.rafs.size, 0)).toBe(0);
    expect(
      host.windows.reduce((n, w) => n + w.document.body.all().length, 0),
    ).toBe(0);
    // Chaque image donnée est fermée une fois, par chaque abonné qui l'a reçue (ici la même, deux abonnés).
    expect(feed.subscribers.size).toBe(0);
    expect(feed.given).toHaveLength(400);
    expect(feed.given.every((f) => f.closed === 2)).toBe(true);
    // Les flux tirés de la <video> sont arrêtés ; la piste de la webcam ne l'est jamais.
    expect(captures).toHaveLength(200);
    expect(captures.every((s) => s.tracks.every((t) => t.stopped))).toBe(true);
    expect(cam.stopped).toBe(false);
    expect(safari.frameCallback).toBeNull();
    // Les <audio> : un par cycle, tous arrêtés et vidés.
    expect(host.document.made).toHaveLength(200);
    expect(
      host.document.made.every((a) => !a.playing && a.srcObject === null),
    ).toBe(true);
    // Autant d'éléments fabriqués au 200e cycle qu'au premier.
    expect(new Set(madeByCycle).size).toBe(1);
    // Le gestionnaire n'écoute les écrans qu'une fois, et le rend.
    expect(details.listening).toBe(1);
    screens.close();
    expect(details.listening).toBe(0);
  });
});
