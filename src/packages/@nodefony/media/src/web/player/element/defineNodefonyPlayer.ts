/**
 * `<nodefony-player>` — le Web Component qui présente le moteur (ADR
 * `0035-media-lecteur-generique.md`, D2).
 *
 * - **Contrat `HTMLVideoElement`** : `play()`, `pause()`, `currentTime`,
 *   `duration`, `paused`, `muted`, `volume`… et les événements média,
 *   relayés sur l'élément tels que la `<video>` les émet (sans bulle). Une
 *   interface tierce « élément média » se pose dessus.
 * - **Shadow DOM minimal** (`template.ts`) : la `<video>`, le canvas, l'attente,
 *   l'erreur ; une barre de commandes de secours dans le slot `controls`,
 *   montrée par l'attribut `controls`, remplacée par celle de l'application.
 * - **Événements du lecteur en minuscules**, `bubbles` et `composed` :
 *   `statechange`, `retry`, `firstframe`. L'erreur définitive arrive en `error`
 *   (`CustomEvent<PlayerError>`), sans bulle, comme celle d'une `<video>`.
 * - **Scalaires en attributs reflétés** (`src`, `type`, `live`, `entry`, `paff`,
 *   `autoplay`, `muted`, `controls`, `audio-lang`, `keep-frame`), **données riches en
 *   propriétés** (`options`, `labels`, `canvasRenderer`).
 *
 * - **`keep-frame`** (D6) : quand la vidéo se vide (zap, reprise,
 *   déplacement réparé), la dernière image reste — copiée dans `part="still"`,
 *   ou tenue par le canvas du désentrelaceur — jusqu'à l'image suivante ;
 *   noir en erreur définitive. Sans lui : noir, comme une `<video>`. Tant
 *   qu'une image est gardée, l'hôte porte `data-frame-kept` (habillage).
 *
 * La classe est créée **dans** `defineNodefonyPlayer()` : l'entrée se charge
 * sans DOM (garde 5) et n'a aucun effet à l'import. L'appel est idempotent.
 */
import { createPlayer } from "../createPlayer";
import type { IPlayer, IPlayerOptions } from "../createPlayer";
import type {
  IPlayerEvents,
  IPlayerState,
  PaffCapability,
  PlayerError,
} from "../types";
import { playerKeyAction } from "./keys";
import type { PlayerKeyAction, PlayerKeyZone } from "./keys";
import { NODEFONY_PLAYER_LABELS, clock } from "./labels";
import type { INodefonyPlayerLabels } from "./labels";
import { STYLE, TEMPLATE } from "./template";

/** Le nom de balise par défaut. */
export const NODEFONY_PLAYER_TAG = "nodefony-player";

/** Les attributs observés : le contrat déclaratif. */
export const NODEFONY_PLAYER_ATTRIBUTES = [
  "src",
  "type",
  "live",
  "entry",
  "paff",
  "autoplay",
  "muted",
  "controls",
  "audio-lang",
  "keep-frame",
] as const;

/** Les événements de la `<video>`, relayés sur l'élément sans changer de forme. */
export const NODEFONY_PLAYER_MEDIA_EVENTS = [
  "loadstart",
  "loadedmetadata",
  "loadeddata",
  "canplay",
  "canplaythrough",
  "play",
  "pause",
  "playing",
  "waiting",
  "seeking",
  "seeked",
  "timeupdate",
  "durationchange",
  "ratechange",
  "volumechange",
  "ended",
  "progress",
  "emptied",
  "resize",
] as const;

/** Les événements propres au lecteur, en minuscules, `bubbles` et `composed`. */
export const NODEFONY_PLAYER_EVENTS = [
  "statechange",
  "retry",
  "firstframe",
] as const;

/** Les réglages du moteur passés en propriété ; la source vient des attributs. */
export type INodefonyPlayerOptions = Omit<
  IPlayerOptions,
  "source" | "paff" | "autoplay" | "audioLang"
>;

/** Ce qui dessine dans le canvas de l'élément (le désentrelaceur, `deinterlace`). */
export type NodefonyCanvasRenderer = (
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
) => { stop(): void } | null;

export interface INodefonyPlayerEventMap extends Omit<
  HTMLMediaElementEventMap,
  "error"
> {
  /** Erreur définitive du lecteur, sans bulle (comme celle d'une `<video>`). */
  error: CustomEvent<PlayerError>;
  statechange: CustomEvent<IPlayerState>;
  retry: CustomEvent<IPlayerEvents["retry"]>;
  firstframe: CustomEvent<IPlayerEvents["firstframe"]>;
}

export interface INodefonyPlayerElement extends HTMLElement {
  // ── Attributs reflétés ──
  src: string;
  /** Type MIME de la source, comme `<source type>` ; vide : déduit du chemin (D7). */
  type: string;
  live: boolean;
  entry: boolean;
  paff: PaffCapability | "";
  autoplay: boolean;
  controls: boolean;
  audioLang: string;
  /** Garder la dernière image quand la vidéo se vide (zap, reprise, déplacement) ; D6. */
  keepFrame: boolean;
  // ── Contrat HTMLVideoElement ──
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly ended: boolean;
  muted: boolean;
  volume: number;
  playbackRate: number;
  readonly readyState: number;
  readonly buffered: TimeRanges;
  readonly seekable: TimeRanges;
  readonly videoWidth: number;
  readonly videoHeight: number;
  readonly error: MediaError | null;
  /** Les pistes de texte de la `<video>` : les sous-titres d'un fichier y sont posés (D7). */
  readonly textTracks: TextTrackList;
  play(): Promise<void>;
  pause(): void;
  load(): void;
  canPlayType(type: string): CanPlayTypeResult;
  requestPictureInPicture(): Promise<PictureInPictureWindow>;
  // ── Le lecteur ──
  readonly video: HTMLVideoElement;
  readonly canvas: HTMLCanvasElement;
  readonly player: IPlayer | null;
  readonly state: IPlayerState | null;
  options: INodefonyPlayerOptions;
  labels: Partial<INodefonyPlayerLabels>;
  canvasRenderer: NodefonyCanvasRenderer | null;
  setAudioTrack(idOrLang: string): void;
  /** Sous-titres montrés, par `id` ou par langue ; `null` : aucun. */
  setTextTrack(idOrLang: string | null): void;
  seekToLive(): void;
  /** En direct, pause longue : cesse de charger, la dernière image reste ; `reload()` reprend. */
  suspend(): void;
  reload(): void;
  /** L'élément remplit l'écran, par le navigateur ou par lui-même. */
  readonly fullscreen: boolean;
  toggleFullscreen(): Promise<void>;
  addEventListener<K extends keyof INodefonyPlayerEventMap>(
    type: K,
    listener: (
      this: INodefonyPlayerElement,
      event: INodefonyPlayerEventMap[K],
    ) => unknown,
    options?: boolean | AddEventListenerOptions,
  ): void;
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener<K extends keyof INodefonyPlayerEventMap>(
    type: K,
    listener: (
      this: INodefonyPlayerElement,
      event: INodefonyPlayerEventMap[K],
    ) => unknown,
    options?: boolean | EventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void;
}

declare global {
  interface HTMLElementTagNameMap {
    "nodefony-player": INodefonyPlayerElement;
  }
}

const PAFF: ReadonlySet<string> = new Set([
  "native",
  "merged",
  "software",
  "none",
]);
const SEEK_STEP_S = 10;
const VOLUME_STEP = 0.1;
/** Sans geste pendant ce temps, en lecture, les commandes s'effacent. */
const IDLE_MS = 3000;
/** Les commandes parcourues par gauche et droite (la barre de position garde ses flèches). */
const ROVING = ["play", "live", "mute", "audio", "fullscreen"] as const;

/** Les pièces du Shadow DOM, trouvées une fois. */
interface IParts {
  video: HTMLVideoElement;
  canvas: HTMLCanvasElement;
  /** La dernière image, gardée pendant que la vidéo se vide (`keep-frame`). */
  still: HTMLCanvasElement;
  spinner: HTMLElement;
  spinnerText: HTMLElement;
  message: HTMLElement;
  messageText: HTMLElement;
  retry: HTMLButtonElement;
  controls: HTMLElement;
  play: HTMLButtonElement;
  seek: HTMLInputElement;
  time: HTMLElement;
  live: HTMLButtonElement;
  mute: HTMLButtonElement;
  audio: HTMLButtonElement;
  fullscreen: HTMLButtonElement;
  /** Le slot des commandes : celles de l'application, s'il en reçoit. */
  slot: HTMLSlotElement;
}

function find<T extends Element>(
  root: ShadowRoot,
  part: string,
  type: abstract new () => T,
): T {
  const el = root.querySelector(`[part="${part}"]`);
  if (!(el instanceof type)) throw new Error(`part « ${part} » absent`);
  return el;
}

function slotOf(root: ShadowRoot): HTMLSlotElement {
  const el = root.querySelector('slot[name="controls"]');
  if (!(el instanceof HTMLSlotElement))
    throw new Error("slot « controls » absent");
  return el;
}

/** Le premier élément atteignable au clavier dans `root` (lui compris). */
function focusable(root: Element): HTMLElement | null {
  const sel =
    'button,input,select,textarea,a[href],[tabindex]:not([tabindex="-1"])';
  if (root.matches(sel) && root instanceof HTMLElement) return root;
  const el = root.querySelector(sel);
  return el instanceof HTMLElement ? el : null;
}

function inner(parent: Element, selector: string): HTMLElement {
  const el = parent.querySelector(selector);
  if (!(el instanceof HTMLElement)) throw new Error(`« ${selector} » absent`);
  return el;
}

const isPaff = (v: string): v is PaffCapability => PAFF.has(v);

/** La feuille partagée par toutes les instances (construite au premier élément). */
let sheet: CSSStyleSheet | null = null;

/**
 * Déclare `<nodefony-player>` (ou `tag`) et rend sa classe. Idempotent : un
 * second appel rend la classe déjà déclarée sous ce nom.
 */
export function defineNodefonyPlayer(
  tag: string = NODEFONY_PLAYER_TAG,
): CustomElementConstructor {
  const existing = customElements.get(tag);
  if (existing !== undefined) return existing;

  class NodefonyPlayerElement
    extends HTMLElement
    implements INodefonyPlayerElement
  {
    static get observedAttributes(): readonly string[] {
      return NODEFONY_PLAYER_ATTRIBUTES;
    }

    readonly #parts: IParts;
    #player: IPlayer | null = null;
    #options: INodefonyPlayerOptions = {};
    #labels: INodefonyPlayerLabels = NODEFONY_PLAYER_LABELS;
    #renderer: NodefonyCanvasRenderer | null = null;
    #drawing: { stop(): void } | null = null;
    #rebuildQueued = false;
    /** `tabindex` posé par l'élément (pas par l'application) : il le tient à jour. */
    #ownsTabindex = false;
    #dragging = false;
    #idleTimer: ReturnType<typeof setTimeout> | null = null;
    /** Une image d'une source vidée est à l'écran (calque ou canvas du rendu). */
    #stale = false;
    readonly #onFullscreen = (): void => this.#render();

    constructor() {
      super();
      const root = this.attachShadow({ mode: "open" });
      root.innerHTML = TEMPLATE;
      if ("adoptedStyleSheets" in root) {
        if (sheet === null) {
          sheet = new CSSStyleSheet();
          sheet.replaceSync(STYLE);
        }
        root.adoptedStyleSheets = [sheet];
      }
      const p: IParts = {
        video: find(root, "video", HTMLVideoElement),
        canvas: find(root, "canvas", HTMLCanvasElement),
        still: find(root, "still", HTMLCanvasElement),
        spinner: find(root, "spinner", HTMLElement),
        spinnerText: inner(find(root, "spinner", HTMLElement), ".sr"),
        message: find(root, "message", HTMLElement),
        messageText: inner(find(root, "message", HTMLElement), "p"),
        retry: find(root, "retry", HTMLButtonElement),
        controls: find(root, "controls", HTMLElement),
        play: find(root, "play", HTMLButtonElement),
        seek: find(root, "seek", HTMLInputElement),
        time: find(root, "time", HTMLElement),
        live: find(root, "live", HTMLButtonElement),
        mute: find(root, "mute", HTMLButtonElement),
        audio: find(root, "audio", HTMLButtonElement),
        fullscreen: find(root, "fullscreen", HTMLButtonElement),
        slot: slotOf(root),
      };
      this.#parts = p;
      for (const type of NODEFONY_PLAYER_MEDIA_EVENTS)
        p.video.addEventListener(type, () => {
          this.dispatchEvent(new Event(type));
          if (type === "volumechange" || type === "play" || type === "pause")
            this.#render();
        });
      p.play.addEventListener("click", () => this.#act("toggle"));
      // Un clic sur l'image lit ou met en pause (pas sur le message d'erreur) —
      // avec des commandes seulement : sans elles, les gestes sont à l'application.
      const tap = (): void => {
        if (this.#interactive()) this.#act("toggle");
      };
      p.video.addEventListener("click", tap);
      p.canvas.addEventListener("click", tap);
      p.still.addEventListener("click", tap);
      // Le canvas a la taille de l'image CODÉE (1440 × 1080, 720 × 576 : pixels
      // non carrés) ; il s'affiche au format de la vidéo, que le navigateur
      // annonce en `videoWidth × videoHeight` — sinon `contain` le montrait en
      // 4:3, la <video> visible de part et d'autre.
      const aspect = (): void => {
        const { videoWidth: w, videoHeight: h } = p.video;
        if (w > 0 && h > 0)
          for (const c of [p.canvas, p.still])
            c.style.setProperty("--np-ar", String(w / h));
      };
      p.video.addEventListener("loadedmetadata", aspect);
      p.video.addEventListener("resize", aspect);
      p.slot.addEventListener("slotchange", () => this.#syncFocus());
      p.mute.addEventListener("click", () => this.#act("mute"));
      p.fullscreen.addEventListener("click", () => this.#act("fullscreen"));
      p.audio.addEventListener("click", () => this.#act("next-audio"));
      p.live.addEventListener("click", () => this.seekToLive());
      p.retry.addEventListener("click", () => this.reload());
      p.seek.addEventListener("input", () => {
        this.#dragging = true;
        this.#renderTime(Number(p.seek.value));
      });
      p.seek.addEventListener("change", () => {
        this.#dragging = false;
        this.currentTime = Number(p.seek.value);
      });
      this.addEventListener("keydown", (e) => this.#onKey(e));
      for (const type of ["pointermove", "pointerdown", "keydown", "focusin"])
        this.addEventListener(type, () => this.#wake());
    }

    // ── Cycle de vie ──

    connectedCallback(): void {
      this.#ownsTabindex = !this.hasAttribute("tabindex") || this.#ownsTabindex;
      this.#syncFocus();
      if (!this.hasAttribute("role")) this.setAttribute("role", "region");
      this.#applyLabels();
      document.addEventListener("fullscreenchange", this.#onFullscreen);
      this.#startCanvas();
      this.#queueRebuild();
    }

    disconnectedCallback(): void {
      document.removeEventListener("fullscreenchange", this.#onFullscreen);
      if (this.#filling) this.#fill(false);
      this.#stopCanvas();
      this.#teardown();
      this.#release();
      if (this.#idleTimer !== null) clearTimeout(this.#idleTimer);
    }

    attributeChangedCallback(
      name: string,
      before: string | null,
      after: string | null,
    ): void {
      if (before === after) return;
      if (name === "controls") {
        this.#syncFocus();
        this.#render();
        return;
      }
      if (name === "muted") {
        this.#parts.video.muted = after !== null;
        return;
      }
      if (name === "keep-frame") {
        if (after === null) this.#release();
        return;
      }
      this.#queueRebuild();
    }

    // ── Attributs reflétés ──

    get src(): string {
      return this.getAttribute("src") ?? "";
    }
    set src(value: string) {
      this.setAttribute("src", value);
    }
    get type(): string {
      return this.getAttribute("type") ?? "";
    }
    set type(value: string) {
      if (value === "") this.removeAttribute("type");
      else this.setAttribute("type", value);
    }
    get live(): boolean {
      return this.hasAttribute("live");
    }
    set live(value: boolean) {
      this.toggleAttribute("live", value);
    }
    get entry(): boolean {
      return this.hasAttribute("entry");
    }
    set entry(value: boolean) {
      this.toggleAttribute("entry", value);
    }
    get paff(): PaffCapability | "" {
      const v = this.getAttribute("paff") ?? "";
      return isPaff(v) ? v : "";
    }
    set paff(value: PaffCapability | "") {
      if (value === "") this.removeAttribute("paff");
      else this.setAttribute("paff", value);
    }
    get autoplay(): boolean {
      return this.hasAttribute("autoplay");
    }
    set autoplay(value: boolean) {
      this.toggleAttribute("autoplay", value);
    }
    get controls(): boolean {
      return this.hasAttribute("controls");
    }
    set controls(value: boolean) {
      this.toggleAttribute("controls", value);
    }
    get keepFrame(): boolean {
      return this.hasAttribute("keep-frame");
    }
    set keepFrame(value: boolean) {
      this.toggleAttribute("keep-frame", value);
    }
    get audioLang(): string {
      return this.getAttribute("audio-lang") ?? "";
    }
    set audioLang(value: string) {
      if (value === "") this.removeAttribute("audio-lang");
      else this.setAttribute("audio-lang", value);
    }

    // ── Contrat HTMLVideoElement ──

    get currentTime(): number {
      return this.#player?.state.currentTime ?? this.#parts.video.currentTime;
    }
    set currentTime(t: number) {
      if (this.#player === null) this.#parts.video.currentTime = t;
      else this.#player.seek(t);
    }
    get duration(): number {
      return this.#parts.video.duration;
    }
    get paused(): boolean {
      return this.#parts.video.paused;
    }
    get ended(): boolean {
      return this.#parts.video.ended;
    }
    get muted(): boolean {
      return this.#parts.video.muted;
    }
    set muted(value: boolean) {
      this.#parts.video.muted = value;
    }
    get volume(): number {
      return this.#parts.video.volume;
    }
    set volume(value: number) {
      this.#parts.video.volume = Math.min(1, Math.max(0, value));
    }
    get playbackRate(): number {
      return this.#parts.video.playbackRate;
    }
    set playbackRate(value: number) {
      this.#parts.video.playbackRate = value;
    }
    get readyState(): number {
      return this.#parts.video.readyState;
    }
    get buffered(): TimeRanges {
      return this.#parts.video.buffered;
    }
    get seekable(): TimeRanges {
      return this.#parts.video.seekable;
    }
    get videoWidth(): number {
      return this.#parts.video.videoWidth;
    }
    get videoHeight(): number {
      return this.#parts.video.videoHeight;
    }
    get textTracks(): TextTrackList {
      return this.#parts.video.textTracks;
    }
    get error(): MediaError | null {
      return this.#parts.video.error;
    }
    play(): Promise<void> {
      return this.#player === null
        ? this.#parts.video.play()
        : this.#player.play();
    }
    pause(): void {
      if (this.#player === null) this.#parts.video.pause();
      else this.#player.pause();
    }
    load(): void {
      this.#rebuild();
    }
    canPlayType(type: string): CanPlayTypeResult {
      return this.#parts.video.canPlayType(type);
    }
    requestPictureInPicture(): Promise<PictureInPictureWindow> {
      return this.#parts.video.requestPictureInPicture();
    }

    // ── Le lecteur ──

    get video(): HTMLVideoElement {
      return this.#parts.video;
    }
    get canvas(): HTMLCanvasElement {
      return this.#parts.canvas;
    }
    get player(): IPlayer | null {
      return this.#player;
    }
    get state(): IPlayerState | null {
      return this.#player?.state ?? null;
    }
    get options(): INodefonyPlayerOptions {
      return this.#options;
    }
    set options(value: INodefonyPlayerOptions) {
      this.#options = value;
      this.#queueRebuild();
    }
    get labels(): Partial<INodefonyPlayerLabels> {
      return this.#labels;
    }
    set labels(value: Partial<INodefonyPlayerLabels>) {
      this.#labels = { ...NODEFONY_PLAYER_LABELS, ...value };
      this.#applyLabels();
      this.#render();
    }
    get canvasRenderer(): NodefonyCanvasRenderer | null {
      return this.#renderer;
    }
    set canvasRenderer(value: NodefonyCanvasRenderer | null) {
      this.#stopCanvas();
      this.#renderer = value;
      if (this.isConnected) this.#startCanvas();
    }
    setAudioTrack(idOrLang: string): void {
      this.#player?.setAudioTrack(idOrLang);
    }
    setTextTrack(idOrLang: string | null): void {
      this.#player?.setTextTrack(idOrLang);
    }
    suspend(): void {
      this.#player?.suspend();
    }
    seekToLive(): void {
      this.#player?.seekToLive();
    }
    reload(): void {
      if (this.#player === null) this.#rebuild();
      else this.#player.reload();
    }
    get fullscreen(): boolean {
      return this.#filling || document.fullscreenElement === this;
    }
    async toggleFullscreen(): Promise<void> {
      if (this.#filling) {
        this.#fill(false);
        return;
      }
      if (document.fullscreenElement === this) {
        await document.exitFullscreen();
        return;
      }
      // iPhone : l'API n'existe que pour la `<video>` nue, qui perdrait le
      // canvas, les sous-titres et les commandes, et que Safari refuse tant
      // qu'elle n'est pas chargée. L'élément remplit alors la fenêtre lui-même.
      try {
        if (document.fullscreenEnabled) {
          await this.requestFullscreen();
          return;
        }
      } catch {
        // Refusé (cadre sans autorisation, pas de geste) : le repli.
      }
      if (this.isConnected) this.#fill(true);
    }

    // ── Interne ──

    /** L'élément remplit la fenêtre sans l'API plein écran. */
    #filling = false;

    /**
     * Remplit la fenêtre, ou la rend. `popover` le met dans la couche du
     * dessus (HTML, « top layer ») : ni un ancêtre `transform`, ni un
     * `z-index` de la page ne l'enferment. Sans lui, `position: fixed` seul.
     */
    #fill(on: boolean): void {
      this.#filling = on;
      this.toggleAttribute("data-fill", on);
      if (typeof this.showPopover === "function") {
        if (on) {
          this.setAttribute("popover", "manual");
          this.showPopover();
        } else this.removeAttribute("popover");
      }
      // Le même nom que le navigateur : la page n'écoute qu'un événement.
      this.dispatchEvent(new Event("fullscreenchange", { bubbles: true, composed: true })); // prettier-ignore
      this.#render();
    }

    #queueRebuild(): void {
      if (this.#rebuildQueued) return;
      this.#rebuildQueued = true;
      queueMicrotask(() => {
        // Déjà fait entre-temps (`load()`) : rien à refaire.
        if (this.#rebuildQueued) this.#rebuild();
      });
    }

    #teardown(): void {
      this.#player?.destroy();
      this.#player = null;
    }

    #rebuild(): void {
      this.#rebuildQueued = false;
      this.#teardown();
      if (!this.isConnected || this.src === "") {
        this.#render();
        return;
      }
      const options: IPlayerOptions = {
        ...this.#options,
        source: {
          url: this.src,
          live: this.live,
          entry: this.entry,
          ...(this.type === "" ? {} : { type: this.type }),
        },
        autoplay: this.autoplay,
      };
      const paff = this.paff;
      const lang = this.audioLang;
      const player = createPlayer(this.#parts.video, {
        ...options,
        ...(paff === "" ? {} : { paff }),
        ...(lang === "" ? {} : { audioLang: lang }),
      });
      this.#player = player;
      player.on("emptying", ({ reason }) => this.#hold(reason === "error"));
      // L'image neuve est là : le calque part ; le rendu, lui, la dessine déjà.
      player.on("firstframe", () => {
        this.#keep(false);
        this.#dropStill();
      });
      for (const type of ["retry", "firstframe"] as const)
        player.on(type, (detail) =>
          this.dispatchEvent(
            new CustomEvent(type, { detail, bubbles: true, composed: true }),
          ),
        );
      player.on("error", (detail) =>
        this.dispatchEvent(new CustomEvent("error", { detail })),
      );
      player.subscribe((state) => {
        this.#render(state);
        this.dispatchEvent(
          new CustomEvent("statechange", {
            detail: state,
            bubbles: true,
            composed: true,
          }),
        );
      });
    }

    /**
     * La vidéo va se vider (D6) : garder son image si `keep-frame`, sinon
     * — ou en erreur — noir, canvas du rendu compris.
     */
    #hold(failed: boolean): void {
      // Hors du document (départ de l'élément) : rien à garder.
      if (!this.keepFrame || failed || !this.isConnected) {
        this.#keep(true);
        this.#release();
        return;
      }
      if (this.#stale) return; // déjà gardée : la vidéo n'a rien montré depuis
      const p = this.#parts;
      // Le canvas du rendu (désentrelaceur) tient déjà l'image : il ne
      // dessine plus tant qu'aucune image neuve n'arrive.
      if (this.#drawing !== null && !p.canvas.hidden) {
        this.#keep(true);
        return;
      }
      const video = p.video;
      if (video.videoWidth === 0 || video.videoHeight === 0) return;
      const still = p.still;
      still.hidden = false;
      // À la taille où l'image s'affiche, pas à la taille codée.
      const box = still.getBoundingClientRect();
      const ratio = globalThis.devicePixelRatio || 1;
      const w = Math.round(box.width * ratio);
      const h = Math.round(box.height * ratio);
      const ctx = w > 0 && h > 0 ? still.getContext("2d") : null;
      if (ctx === null) {
        this.#dropStill();
        return;
      }
      still.width = w;
      still.height = h;
      try {
        ctx.drawImage(video, 0, 0, w, h);
      } catch {
        this.#dropStill();
        return;
      }
      this.#keep(true);
    }

    /** L'image gardée part sans image neuve (erreur, `keep-frame` retiré, départ) : noir. */
    #release(): void {
      if (!this.#stale) return;
      this.#keep(false);
      this.#dropStill();
      if (this.#drawing !== null) {
        // Réaffecter la taille réinitialise le tampon de dessin (WebGL compris).
        const c = this.#parts.canvas;
        const w = c.width;
        c.width = 0;
        c.width = w;
      }
    }

    /** Une image d'une source vidée est à l'écran : `data-frame-kept` sur l'hôte, pour l'habillage. */
    #keep(on: boolean): void {
      this.#stale = on;
      this.toggleAttribute("data-frame-kept", on);
    }

    #dropStill(): void {
      const still = this.#parts.still;
      still.hidden = true;
      still.width = still.height = 0;
    }

    #startCanvas(): void {
      if (this.#renderer === null || this.#drawing !== null) return;
      this.#drawing = this.#renderer(this.#parts.video, this.#parts.canvas);
      this.#parts.canvas.hidden = this.#drawing === null;
    }

    #stopCanvas(): void {
      this.#drawing?.stop();
      this.#drawing = null;
      this.#parts.canvas.hidden = true;
    }

    #applyLabels(): void {
      const l = this.#labels;
      this.setAttribute("aria-label", l.player);
      const p = this.#parts;
      p.controls.setAttribute("aria-label", l.controls);
      p.seek.setAttribute("aria-label", l.seek);
      p.live.textContent = l.live;
      p.live.setAttribute("aria-label", l.goLive);
      p.retry.textContent = l.retry;
    }

    #render(state: IPlayerState | null = this.state): void {
      const p = this.#parts;
      const l = this.#labels;
      const video = p.video;
      p.controls.hidden = !this.controls;
      // Lecture.
      const playing = !video.paused;
      p.play.setAttribute("aria-label", playing ? l.pause : l.play);
      p.play.toggleAttribute("data-on", playing);
      // Son.
      p.mute.setAttribute("aria-label", video.muted ? l.unmute : l.mute);
      p.mute.toggleAttribute("data-on", video.muted);
      // Plein écran.
      const full = this.fullscreen;
      p.fullscreen.setAttribute(
        "aria-label",
        full ? l.exitFullscreen : l.fullscreen,
      );
      p.fullscreen.toggleAttribute("data-on", full);
      if (state === null) {
        p.spinner.hidden = p.message.hidden = true;
        return;
      }
      // Attente et erreur.
      const busy =
        state.phase === "loading" ||
        state.phase === "waiting" ||
        state.phase === "retrying";
      p.spinner.hidden = !busy;
      p.spinnerText.textContent =
        state.phase === "retrying" ? l.retrying : l.loading;
      p.message.hidden = state.error === null;
      // Erreur définitive : jamais l'image d'une source qui ne joue plus (D6).
      if (state.error !== null) this.#release();
      if (state.error !== null)
        p.messageText.textContent = l.errors[state.error.reason];
      // Position ou direct.
      const vod =
        !state.live && Number.isFinite(state.duration) && state.duration > 0;
      p.seek.hidden = !vod;
      p.live.hidden = !state.live;
      if (vod) {
        p.seek.max = String(state.duration);
        if (!this.#dragging) p.seek.value = String(state.currentTime);
      }
      if (!this.#dragging) this.#renderTime(state.currentTime, state);
      // Langue.
      const current = state.audioTracks.find((t) => t.id === state.audioTrack);
      p.audio.hidden = state.audioTracks.length < 2;
      const code = (current?.lang ?? "").slice(0, 3).toUpperCase();
      p.audio.textContent = code || "♪";
      // Le nom accessible contient le texte visible (WCAG 2.5.3, axe-core).
      const name = current?.label ?? "—";
      p.audio.setAttribute(
        "aria-label",
        `${l.audio} : ${code === "" ? name : `${code} (${name})`}`,
      );
    }

    #renderTime(t: number, state: IPlayerState | null = this.state): void {
      const p = this.#parts;
      if (state?.live === true) {
        p.time.textContent = this.#labels.live;
        return;
      }
      const d = state?.duration ?? Number.NaN;
      p.time.textContent = `${clock(t)} / ${clock(d)}`;
      p.seek.setAttribute(
        "aria-valuetext",
        this.#labels.position
          .replace("{current}", clock(t))
          .replace("{duration}", clock(d)),
      );
    }

    #zone(target: EventTarget | undefined): PlayerKeyZone | null {
      if (target === this) return "screen";
      if (target === this.#parts.seek) return "seek";
      if (
        target instanceof HTMLButtonElement &&
        this.shadowRoot?.contains(target) === true
      )
        return "button";
      return null;
    }

    #onKey(e: KeyboardEvent): void {
      if (e.ctrlKey || e.metaKey || e.altKey || !this.#interactive()) return;
      const zone = this.#zone(e.composedPath()[0]);
      if (zone === null) return;
      const action = playerKeyAction(e.key, {
        zone,
        live: this.live,
        controls: this.controls || this.#slotted() !== null,
        fullscreen: this.fullscreen,
      });
      if (action === null) return;
      e.preventDefault();
      this.#act(action);
    }

    #act(action: PlayerKeyAction): void {
      const video = this.#parts.video;
      switch (action) {
        case "toggle":
          if (video.paused) this.play().catch(() => undefined);
          else this.pause();
          return;
        case "play":
          this.play().catch(() => undefined);
          return;
        case "pause":
          this.pause();
          return;
        case "back":
          this.currentTime = Math.max(0, this.currentTime - SEEK_STEP_S);
          return;
        case "forward":
          this.currentTime = Math.min(
            Number.isFinite(this.duration)
              ? this.duration
              : Number.POSITIVE_INFINITY,
            this.currentTime + SEEK_STEP_S,
          );
          return;
        case "volume-up":
          this.volume += VOLUME_STEP;
          return;
        case "volume-down":
          this.volume -= VOLUME_STEP;
          return;
        case "mute":
          video.muted = !video.muted;
          return;
        case "fullscreen":
          this.toggleFullscreen().catch(() => undefined);
          return;
        case "exit-fullscreen":
          this.toggleFullscreen().catch(() => undefined);
          return;
        case "next-audio": {
          const state = this.state;
          if (state === null || state.audioTracks.length < 2) return;
          const i = state.audioTracks.findIndex(
            (t) => t.id === state.audioTrack,
          );
          const next = state.audioTracks.at((i + 1) % state.audioTracks.length);
          if (next !== undefined) this.setAudioTrack(next.id);
          return;
        }
        case "focus-controls": {
          // Les commandes de l'application si elle en a posé, sinon les nôtres.
          const slotted = this.#slotted();
          const first =
            slotted === null ? this.#roving()[0] : focusable(slotted);
          first?.focus();
          return;
        }
        case "focus-screen":
          this.focus();
          return;
        case "focus-previous":
        case "focus-next": {
          const list = this.#roving();
          const at = list.findIndex(
            (b) => b === this.shadowRoot?.activeElement,
          );
          const step = action === "focus-next" ? 1 : -1;
          list[(at + step + list.length) % list.length]?.focus();
          return;
        }
      }
    }

    /**
     * Des commandes sont montrées (les nôtres ou celles du slot) : l'élément
     * prend alors le focus, le clavier et le clic. Sans elles, comme une
     * `<video>` sans `controls`, il n'est qu'une surface.
     */
    #interactive(): boolean {
      return this.controls || this.#slotted() !== null;
    }

    #syncFocus(): void {
      const on = this.#interactive();
      if (this.#ownsTabindex) {
        if (on) this.setAttribute("tabindex", "0");
        else this.removeAttribute("tabindex");
      }
      if (on)
        this.setAttribute(
          "aria-keyshortcuts",
          "Enter Space ArrowLeft ArrowRight ArrowDown m f a",
        );
      else this.removeAttribute("aria-keyshortcuts");
    }

    /** Les commandes posées par l'application dans le slot, s'il y en a. */
    #slotted(): Element | null {
      return this.#parts.slot.assignedElements()[0] ?? null;
    }

    /** Les commandes visibles que parcourent gauche et droite. */
    #roving(): HTMLButtonElement[] {
      return ROVING.map((part) => this.#parts[part]).filter((b) => !b.hidden);
    }

    #wake(): void {
      this.removeAttribute("data-idle");
      if (this.#idleTimer !== null) clearTimeout(this.#idleTimer);
      this.#idleTimer = setTimeout(() => {
        // Le focus sur une commande (la nôtre, ou celle de l'application
        // dans le slot) : la barre reste, sinon le focus serait invisible.
        const focused = document.activeElement;
        const inside =
          (this.shadowRoot?.activeElement ?? null) !== null ||
          (focused !== this && this.contains(focused));
        if (!this.#parts.video.paused && !inside)
          this.setAttribute("data-idle", "");
      }, IDLE_MS);
    }
  }

  customElements.define(tag, NodefonyPlayerElement);
  return NodefonyPlayerElement;
}
