/**
 * Les sorties vers un écran (ADR `0034-media-contrat.md`, D25, étape 4) : l'image
 * et le son ENSEMBLE vers un écran choisi (USB-C, HDMI).
 *
 * - `openScreens()` lit les écrans (W3C Window Management §3.2.1 ; Chromium
 *   seulement, sur permission) et tient les sorties ouvertes ;
 * - `screens.output(spec)` : UNE image en plein écran — l'ANTENNE, le PRÊT,
 *   ou l'image d'une tranche (le retour caméra, sans titres) — et son son ;
 * - `output.showMosaic(spec)` : la MÊME sortie passe en mosaïque, et revient
 *   à une image par `setImage` : sa fenêtre, son plein écran, son son et son
 *   calage restent (rouvrir une fenêtre perdrait le geste de la personne) ;
 * - `screens.multiview(spec)` : une fenêtre qui n'est QUE mosaïque — la
 *   grille de `grid.ts`, qu'une page pose aussi chez elle (`mountGrid`) ;
 * - le calage : `output.calibrate(écart mesuré)` pose le retard du son et
 *   `output.sync` dit le reste contre EBU R 37 (`sync.ts`).
 *
 * Aucun effet à l'import. Rien ne tourne tant qu'aucune sortie n'est ouverte.
 */
import { alignDelay, residualOf } from "./sync";
import type { IAvSync } from "./sync";
import { ScreenError } from "./types";
import type {
  IScreenDetailed,
  IScreenDetails,
  IScreenInfo,
  IScreenSound,
  IScreensHost,
  ScreenImage,
} from "./types";
import { SCREEN_TEXTS, openWindow } from "./window";
import type {
  IScreenTexts,
  IScreenWindow,
  IWindowCore,
  ScreenTally,
} from "./window";

/**
 * Où va le son d'une sortie vers un écran :
 * - `card` : des canaux de la carte (une sortie `context`), calés à
 *   l'échantillon sur la salle ;
 * - `screen` : l'écran lui-même (un écran HDMI ou USB-C est aussi un
 *   appareil audio), par un `<audio>` dirigé vers lui (`setSinkId`, W3C
 *   Audio Output Devices §3) — un autre quartz : NON calé ;
 * - `app` : un flux que l'application joue elle-même.
 */
export type ScreenSoundRoute = "card" | "screen" | "app";

/** Le son à envoyer avec l'image d'un écran. */
export interface IScreenSoundSpec {
  /** La sortie de la console qui porte le son (`console.addOutput`). */
  readonly output: IScreenSound;
  /**
   * L'appareil audio de l'écran (`deviceId` d'`enumerateDevices`). Sans
   * lui, une sortie en flux est laissée à l'application (`app`).
   */
  readonly sinkId?: string | undefined;
}

/** Le son d'une sortie, tel qu'il est branché. */
export interface IScreenSoundState {
  /** La sortie de la console. */
  readonly output: IScreenSound;
  /** Par où il passe. */
  readonly route: ScreenSoundRoute;
  /** L'appareil demandé ; `null` : aucun. */
  readonly sinkId: string | null;
  /** Calé à l'échantillon sur la salle (`card` seulement). */
  readonly aligned: boolean;
  /** L'appareil a refusé le son (`setSinkId`, `play`) ; `null` : il joue. */
  readonly error: string | null;
}

/** Une sortie image + son à ouvrir ({@link IScreens.output}). */
export interface IScreenOutputSpec {
  /** Identifiant, unique parmi les sorties ouvertes. */
  readonly id: string;
  /** Titre de la fenêtre ; à défaut, l'identifiant. */
  readonly label?: string | undefined;
  /** L'écran visé (`screens.list`) ; absent : la fenêtre s'ouvre où le navigateur veut, avec la consigne. */
  readonly screen?: IScreenInfo | undefined;
  /** L'image ; `null` : noir (une sortie ouverte d'avance). */
  readonly image: ScreenImage | null;
  /** Le son qui l'accompagne ; absent : image seule. */
  readonly sound?: IScreenSoundSpec | undefined;
}

/** Une sortie image + son vers un écran. */
export interface IScreenOutput extends IScreenWindow {
  /** L'image montrée ; `null` : noir, ou une mosaïque. */
  readonly image: ScreenImage | null;
  /** Par où passe l'image : `stream` (aucun dessin de la lib), `canvas` ou `element`. */
  readonly via: "canvas" | "stream" | "element" | null;
  /**
   * Change l'image sans fermer la fenêtre (le PRÊT qui suit la régie, une
   * autre tranche). Refusée, l'ancienne reste.
   */
  setImage(image: ScreenImage | null): void;
  /** La mosaïque montrée ; `null` : une image seule. */
  readonly mosaic: IMosaic | null;
  /**
   * Montre une mosaïque à la place de l'image, dans la MÊME fenêtre. Une
   * case refusée : la sortie garde ce qu'elle montrait. `setImage` revient
   * à une image ; la mosaïque rendue ici est alors `closed`.
   */
  showMosaic(spec: IMosaicSpec): IMosaic;
  /** Le son tel qu'il est branché ; `null` : aucun. */
  readonly sound: IScreenSoundState | null;
  /**
   * Branche, change ou retire (`null`) le son de la sortie.
   *
   * @throws ScreenError `unsupported` : `sinkId` donné sans flux ou sans `setSinkId`
   */
  setSound(spec: IScreenSoundSpec | null): void;
  /**
   * Cale la sortie : `measuredMs` est l'écart son − image MESURÉ à l'écran,
   * au flash et au blip du décompte (positif : le blip avant le flash,
   * convention d'ITU-R BT.1359-1). Pose le retard du son et rend le reste.
   *
   * @throws ScreenError `unsupported` : la sortie n'a pas de son
   */
  calibrate(measuredMs: number): IAvSync;
  /**
   * Le calage : `null` tant que rien n'a été mesuré ; sinon le reste, jugé
   * contre EBU R 37, au retard présent de la sortie (un retard changé à la
   * main depuis déplace le reste d'autant).
   */
  readonly sync: IAvSync | null;
}

/** Une case d'une mosaïque. */
export interface IMultiviewTile {
  /** Celui de `setTile`, `tally` et `removeTile`. */
  readonly id: string;
  /** Le libellé écrit sur la case. */
  readonly label: string;
  /** L'image ; `null` : case noire. */
  readonly image: ScreenImage | null;
}

/** Une mosaïque à montrer. */
export interface IMosaicSpec {
  /** Les cases, dans l'ordre. */
  readonly tiles: readonly IMultiviewTile[];
  /** Colonnes de la mosaïque ; par défaut la plus petite grille carrée. */
  readonly columns?: number | undefined;
}

/** Une fenêtre de mosaïque à ouvrir ({@link IScreens.multiview}). */
export interface IMultiviewSpec extends IMosaicSpec {
  /** Identifiant, unique parmi les sorties ouvertes. */
  readonly id: string;
  /** Titre de la fenêtre ; à défaut, l'identifiant. */
  readonly label?: string | undefined;
  /** L'écran visé (`screens.list`) ; absent : où le navigateur veut. */
  readonly screen?: IScreenInfo | undefined;
}

/** Les cases d'une mosaïque. */
export interface IMosaic {
  /** Les identifiants des cases, dans l'ordre. */
  readonly tiles: readonly string[];
  /** Pose ou remplace une case (elle garde sa place). */
  setTile(tile: IMultiviewTile): void;
  /** Retire une case ; sans effet si elle est absente. */
  removeTile(id: string): void;
  /** Le témoin d'une case : un cadre rouge (antenne) ou vert (prêt) — une classe posée sur la case. Changé sur un geste, jamais par image. */
  tally(id: string, tally: ScreenTally): void;
  /** Par où passe l'image d'une case. */
  via(id: string): "canvas" | "stream" | "element" | null;
}

/** Une fenêtre qui n'est que mosaïque : plusieurs images dans UNE fenêtre. */
export interface IMultiview extends IScreenWindow, IMosaic {}

/** Réglages de {@link openScreens}. */
export interface IScreensOptions {
  /** `window` par défaut. */
  readonly host?: IScreensHost | undefined;
  /** Les textes de la consigne affichée dans une fenêtre. */
  readonly texts?: Partial<IScreenTexts> | undefined;
}

/**
 * Pourquoi la lib ne place pas les fenêtres : `unsupported` (le navigateur
 * n'a pas Window Management : Safari, Firefox) ou `denied` (permission
 * « window-management » refusée, §3.7) ; `null` : elle les place.
 */
export type PlacementFault = "unsupported" | "denied" | null;

/** Les écrans de la machine et les sorties ouvertes dessus. */
export interface IScreens {
  /** La lib ouvre-t-elle chaque fenêtre SUR son écran ? */
  readonly placement: boolean;
  /** Pourquoi `placement` est faux. */
  readonly placementFault: PlacementFault;
  /** Les écrans, à jour (vide sans placement) ; un tableau neuf à chaque changement. */
  readonly list: readonly IScreenInfo[];
  /** Les sorties ouvertes, multiviews compris. */
  readonly outputs: readonly IScreenWindow[];
  /**
   * Ouvre une fenêtre d'image, avec son son. À appeler dans un geste.
   *
   * @throws ScreenError `duplicate`, `blocked`, `unsupported`, `closed`
   */
  output(spec: IScreenOutputSpec): IScreenOutput;
  /**
   * Ouvre une fenêtre de mosaïque. À appeler dans un geste.
   *
   * @throws ScreenError `duplicate`, `blocked`, `unsupported`, `closed`
   */
  multiview(spec: IMultiviewSpec): IMultiview;
  /** Prévenu quand un écran est branché ou débranché (§3.3.3). */
  on(listener: () => void): () => void;
  /** Ferme toutes les sorties et cesse d'écouter les écrans. */
  close(): void;
}

const infoOf = (d: IScreenDetailed, current: IScreenDetailed): IScreenInfo => ({
  id: `${d.label}@${d.left},${d.top},${d.width}×${d.height}`,
  label: d.label,
  left: d.left,
  top: d.top,
  width: d.width,
  height: d.height,
  isPrimary: d.isPrimary,
  isInternal: d.isInternal,
  current: d === current,
  detailed: d,
});

/** `setSinkId` (W3C Audio Output Devices §3) : absent de `lib.dom` selon sa version. */
interface ISinkElement {
  setSinkId(id: string): Promise<void>;
}
const sinkable = (
  el: HTMLAudioElement,
): el is HTMLAudioElement & ISinkElement =>
  "setSinkId" in el && typeof el.setSinkId === "function";

/** La case d'une image seule. */
const SOLO = "image";

interface IPlayed {
  readonly state: IScreenSoundState;
  stop(): void;
}

function playSound(
  host: IScreensHost,
  spec: IScreenSoundSpec,
  changed: () => void,
): IPlayed {
  const { output, sinkId } = spec;
  if (output.aligned || sinkId === undefined) {
    const state: IScreenSoundState = {
      output,
      route: output.aligned ? "card" : "app",
      sinkId: null,
      aligned: output.aligned,
      error: null,
    };
    return { state, stop: () => undefined };
  }
  const stream = output.stream;
  if (stream === null)
    throw new ScreenError(
      "unsupported",
      `écran : la sortie « ${output.id} » n'a pas de flux à jouer`,
    );
  const el = host.document.createElement("audio");
  if (!sinkable(el))
    throw new ScreenError(
      "unsupported",
      "écran : ce navigateur ne dirige pas un son vers un appareil (setSinkId)",
    );
  let error: string | null = null;
  let stopped = false;
  el.srcObject = stream;
  el.setSinkId(sinkId)
    .then(() => (stopped ? undefined : el.play()))
    .catch((e: unknown) => {
      if (stopped) return;
      error = e instanceof Error ? e.message : "refusé";
      changed();
    });
  return {
    state: {
      output,
      route: "screen",
      sinkId,
      aligned: false,
      get error() {
        return error;
      },
    },
    stop() {
      stopped = true;
      el.pause();
      el.srcObject = null;
    },
  };
}

/**
 * Ouvre le gestionnaire des sorties vers un écran. Là où le navigateur a
 * Window Management, il demande la permission « window-management » : à
 * appeler dans un geste de la personne. Refusée ou absente, les sorties
 * marchent quand même — la fenêtre s'ouvre sur l'écran de la régie, avec la
 * consigne de la glisser.
 */
export async function openScreens(
  options: IScreensOptions = {},
): Promise<IScreens> {
  const host: IScreensHost = options.host ?? window;
  const texts: IScreenTexts = { ...SCREEN_TEXTS, ...options.texts };
  let details: IScreenDetails | null = null;
  let fault: PlacementFault = "unsupported";
  if (typeof host.getScreenDetails === "function") {
    try {
      details = await host.getScreenDetails();
      fault = null;
    } catch {
      // §3.2.1 : « NotAllowedError » — permission refusée, ou politique du document.
      fault = "denied";
    }
  }
  const windows = new Map<string, IWindowCore>();
  const stops = new Map<string, () => void>();
  const listeners = new Set<() => void>();
  let closed = false;
  let list: readonly IScreenInfo[] = [];
  const read = (): void => {
    if (details === null) return;
    const current = details.currentScreen;
    list = details.screens.map((d) => infoOf(d, current));
  };
  const onScreens = (): void => {
    read();
    for (const w of windows.values())
      if (w.screen !== null)
        w.setLost(!list.some((s) => s.id === w.screen?.id));
    for (const l of listeners) l();
  };
  read();
  details?.addEventListener("screenschange", onScreens);
  // Une fenêtre d'écran survit à la page qui l'a ouverte : la régie rechargée
  // (F5) ou quittée laissait sa dernière image figée sur l'écran, sans plus
  // personne pour la fermer. `pagehide` (HTML, « unloading documents ») est le
  // dernier moment où la page peut encore le faire.
  const closeAll = (): void => {
    // Une fenêtre fermée se retire de la table : la parcourir reste sûr (ECMA-262, Map).
    for (const w of windows.values()) w.close();
  };
  host.addEventListener("pagehide", closeAll);

  const open = (
    id: string,
    label: string | undefined,
    screen: IScreenInfo | undefined,
  ): IWindowCore => {
    if (closed) throw new ScreenError("closed", "écrans : fermé");
    if (windows.has(id))
      throw new ScreenError("duplicate", `écran « ${id} » : déjà ouvert`);
    const core = openWindow(host, {
      id,
      label: label ?? id,
      screen: screen ?? null,
      placement: details !== null,
      texts,
      onClosed: () => {
        stops.get(id)?.();
        stops.delete(id);
        windows.delete(id);
      },
    });
    windows.set(id, core);
    return core;
  };

  return {
    placement: details !== null,
    placementFault: fault,
    get list() {
      return list;
    },
    get outputs() {
      return [...windows.values()];
    },
    on(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    output(spec) {
      const core = open(spec.id, spec.label, spec.screen);
      const grid = core.grid;
      let image: ScreenImage | null = null;
      let mosaic: IMosaic | null = null;
      let played: IPlayed | null = null;
      /** Le retard auquel le reste est connu, et ce reste ; NaN : rien de mesuré. */
      let refDelay = Number.NaN;
      let refResidual = Number.NaN;
      const setSound = (s: IScreenSoundSpec | null): void => {
        // Le son neuf d'abord : refusé, l'ancien reste.
        const next =
          s === null
            ? null
            : playSound(host, s, () => {
                core.notify();
              });
        played?.stop();
        played = next;
        refDelay = Number.NaN;
        refResidual = Number.NaN;
      };
      stops.set(spec.id, () => {
        played?.stop();
        played = null;
      });
      const out: IScreenOutput = {
        id: core.id,
        label: core.label,
        screen: core.screen,
        placed: core.placed,
        stats: core.stats,
        get state() {
          return core.state;
        },
        get hint() {
          return core.hint;
        },
        get lost() {
          return core.lost;
        },
        fullscreen: () => core.fullscreen(),
        on: (listener) => core.on(listener),
        close: () => {
          core.close();
        },
        get image() {
          return image;
        },
        get via() {
          return mosaic === null ? grid.via(SOLO) : null;
        },
        setImage(next) {
          // Une case de la mosaïque peut porter ce nom : son libellé part avec elle.
          if (mosaic !== null) grid.removeTile(SOLO);
          grid.setTile({ id: SOLO, image: next });
          image = next;
          if (mosaic === null) return;
          mosaic = null;
          for (const id of grid.tiles) if (id !== SOLO) grid.removeTile(id);
          grid.columns(null);
        },
        get mosaic() {
          return mosaic;
        },
        showMosaic(m) {
          const before = new Set(grid.tiles);
          const wanted = new Set(m.tiles.map((t) => t.id));
          try {
            for (const t of m.tiles) grid.setTile(t);
          } catch (e) {
            // Les cases neuves repartent : la sortie garde ce qu'elle montrait.
            for (const id of grid.tiles)
              if (!before.has(id)) grid.removeTile(id);
            throw e;
          }
          for (const id of before) if (!wanted.has(id)) grid.removeTile(id);
          grid.columns(m.columns ?? null);
          image = null;
          const guard = (): void => {
            if (mosaic !== shown)
              throw new ScreenError(
                "closed",
                `écran « ${spec.id} » : cette mosaïque n'est plus montrée`,
              );
          };
          const shown: IMosaic = {
            get tiles() {
              return mosaic === shown ? grid.tiles : [];
            },
            setTile(t) {
              guard();
              grid.setTile(t);
            },
            removeTile(id) {
              if (mosaic === shown) grid.removeTile(id);
            },
            tally(id, tally) {
              if (mosaic === shown) grid.tally(id, tally);
            },
            via: (id) => (mosaic === shown ? grid.via(id) : null),
          };
          mosaic = shown;
          return shown;
        },
        get sound() {
          return played?.state ?? null;
        },
        setSound(s) {
          setSound(s);
          core.notify();
        },
        calibrate(measuredMs) {
          const sound = played?.state.output;
          if (sound === undefined)
            throw new ScreenError(
              "unsupported",
              `écran « ${spec.id} » : pas de son à caler`,
            );
          const s = alignDelay(sound.delayMs, measuredMs);
          sound.delay(s.delayMs);
          refDelay = s.delayMs;
          refResidual = s.residualMs;
          core.notify();
          return s;
        },
        get sync() {
          const sound = played?.state.output;
          return sound === undefined || Number.isNaN(refDelay)
            ? null
            : residualOf(refDelay, refResidual, sound.delayMs);
        },
      };
      try {
        out.setImage(spec.image);
        if (spec.sound !== undefined) setSound(spec.sound);
      } catch (e) {
        core.close();
        throw e;
      }
      return out;
    },
    multiview(spec) {
      const core = open(spec.id, spec.label, spec.screen);
      const grid = core.grid;
      try {
        grid.columns(spec.columns ?? null);
        for (const t of spec.tiles) grid.setTile(t);
      } catch (e) {
        core.close();
        throw e;
      }
      return {
        id: core.id,
        label: core.label,
        screen: core.screen,
        placed: core.placed,
        stats: core.stats,
        get state() {
          return core.state;
        },
        get hint() {
          return core.hint;
        },
        get lost() {
          return core.lost;
        },
        fullscreen: () => core.fullscreen(),
        on: (listener) => core.on(listener),
        close: () => {
          core.close();
        },
        get tiles() {
          return grid.tiles;
        },
        setTile: (t) => {
          grid.setTile(t);
        },
        removeTile: (id) => {
          grid.removeTile(id);
        },
        tally: (id, tally) => {
          grid.tally(id, tally);
        },
        via: (id) => grid.via(id),
      };
    },
    close() {
      if (closed) return;
      closed = true;
      details?.removeEventListener("screenschange", onScreens);
      host.removeEventListener("pagehide", closeAll);
      closeAll();
      listeners.clear();
    },
  };
}

/** Ce que {@link followPreview} lit du mélangeur d'images (`IMixer`, par sa forme). */
export interface IPreviewSource {
  /** `preview` : la source prête à passer ; `null` : aucune. */
  readonly state: { readonly preview: string | null };
  /** Prévenu quand l'état change ; rend de quoi se désabonner. */
  on(
    type: "state",
    listener: (state: { readonly preview: string | null }) => void,
  ): () => void;
}

/**
 * Le PRÊT sur un écran : la sortie montre l'image de la source PRÊTE et la
 * suit quand la régie en change. `imageOf` rend l'image d'une source (sa
 * piste, sa `<video>`), ou `null` (noir). L'image ne change qu'à un
 * changement de PRÊT — rien par image. Rend de quoi arrêter.
 */
export function followPreview(
  output: Pick<IScreenOutput, "setImage">,
  mixer: IPreviewSource,
  imageOf: (id: string) => ScreenImage | null,
): () => void {
  let shown: string | null | undefined;
  const show = (id: string | null): void => {
    if (id === shown) return;
    shown = id;
    try {
      output.setImage(id === null ? null : imageOf(id));
    } catch {
      // Une image refusée (ou la sortie fermée) : l'écran garde ce qu'il montre.
    }
  };
  show(mixer.state.preview);
  return mixer.on("state", (s) => {
    show(s.preview);
  });
}
