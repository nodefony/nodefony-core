/**
 * Les GESTES de la fenêtre de placement, sans framework (ADR
 * `0034-media-contrat.md`, D14 ; nodefony-core#1098). Le contrôleur s'attache à
 * des éléments que fournit l'application — le canvas, et jusqu'à trois
 * curseurs ARIA (direction, distance, hauteur) — et dessine par
 * {@link createPlacementPainter}.
 *
 * Il ÉMET des intentions et n'appelle jamais la console : `onPlace(id,
 * demande)` (l'application la passe à `channel.place`), `onSelect(id)`
 * (l'application change de tranche, puis rappelle `select`, et l'annonce
 * elle-même aux lecteurs d'écran si elle le souhaite). Il montre tout de
 * suite la place demandée ; si l'application la refuse, elle repose la vraie
 * par `setPosition`. Une PLACE se passe par `setPosition`, jamais par
 * `setSources` (réservé aux tranches : noms, couleurs, ordre).
 *
 *  - le geste PRINCIPAL : glisser le palet, au pointeur seul — souris,
 *    trackpad (appui maintenu, ou « tape puis glisse »), doigt, stylet
 *    (Pointer Events, pointeur capturé ; le canvas reçoit `touch-action:
 *    none`). Le palet ne part qu'au-delà de quelques pixels : un clic ne le
 *    déplace pas. Au casque l'éloignement donne la distance, sur enceintes et
 *    en stéréo le palet ne fait que tourner. Un seul pointeur à la fois ;
 *  - survol : un halo sur le palet visé, curseur `grab` sur la choisie
 *    (`grabbing` en glissant), `pointer` sur un point pâle ; le survol ne
 *    déplace aucune source et ne redessine que si la cible change. Option
 *    `hoverFocus` : le survol porte aussi le focus rouge (et la tranche) ;
 *  - clic sur un point pâle : `onSelect` ;
 *  - `front()` et `undo()` : à l'application d'en faire des boutons
 *    visibles (« Devant », « Annuler ») ; le double-clic (ou double toucher)
 *    sur le palet choisi n'est qu'un raccourci de `front()` ;
 *  - clavier, en complément : sur le PALET (le canvas), la table de D14 ou
 *    celle de l'application (télécommande) ; sur chacun des curseurs ARIA
 *    fournis, les touches règlent CE curseur (motif slider de l'ARIA APG :
 *    ←↓ moins, →↑ plus, Page grand pas, Origine/Fin les bornes). Une touche
 *    avec Ctrl, Alt ou Cmd reste à la page ;
 *  - pointeurs imprécis (télécommande gyroscopique) : `grabRadius` élargit
 *    la prise, `snapDegrees` aimante l'azimut du glisser ;
 *  - `role="slider"`, `aria-valuenow/min/max`, `aria-valuetext` en clair,
 *    hauteur `aria-disabled` hors du casque (valeur gardée), tout
 *    `aria-disabled` sans tranche choisie ;
 *  - focus visible (`:focus-visible`) : le palet passe en rouge plein ;
 *    `showFocus(true)` le force quand la navigation de l'application porte
 *    le focus ailleurs (jamais par défaut : un clic ne le montre pas) ;
 *  - `step(axe, signe, taille)` : un pas demandé par l'application (une
 *    table de touches à elle), comme une touche ; `setActive(id, oui)` : la
 *    source « parle » (deux anneaux), à chaque CHANGEMENT d'activité.
 *
 * Un GESTE, pour `undo()` et le rond pointillé : un glisser entier ; ou une
 * suite de touches ou de pas (palet, curseurs, `step`) sur la même
 * tranche, chacune moins de `stepPauseMs` après la précédente ; `front()`
 * (ou le double-clic) à lui seul.
 *
 * Coût : aucune boucle permanente ; un `requestAnimationFrame` au plus par
 * changement, les changements d'une même image fusionnés. Un mouvement du
 * pointeur ne crée aucun objet : la demande passée à `onPlace` est
 * RÉUTILISÉE (la copier pour la garder) ; les attributs ARIA, eux, suivent à
 * la fin du geste.
 */
import {
  DEFAULT_PLACEMENT_KEYMAP,
  PLACEMENT_LABELS_FR,
  PLACEMENT_MAX_ELEVATION,
  PLACEMENT_MIN_ELEVATION,
  azimuthAt,
  crowdText,
  distanceAt,
  distanceText,
  elevationActive,
  elevationText,
  foldFront,
  nearestPoint,
  neighbourId,
  placementKeyAction,
  placementGrip,
  placementLimits,
  placementSteps,
  placementText,
  pointOf,
  ringPair,
  sliderKeyAction,
  snapAzimuth,
  stepPlacement,
  stepSlider,
} from "../../../model/placement";
import { SpatialError, normalizeAzimuth } from "../../../model/spatial";
import type {
  IPlacementGeometryOptions,
  IPlacementGrip,
  IPlacementKeymap,
  IPlacementLabels,
  IPlacementPatch,
  IPlacementPoint,
  IPlacementSteps,
  PlacementAxis,
  PlacementBackdrop,
} from "../../../model/placement";
import type {
  ISourcePosition,
  ISpeaker,
  ListeningMode,
} from "../../../model/spatial";
import { createPlacementPainter } from "./PlacementPainter";
import type {
  IPlacementFrame,
  IPlacementPainter,
  IPlacementSprite,
  IPlacementTheme,
} from "./PlacementPainter";

/** Une tranche dans la fenêtre. */
export interface IPlacementSource extends IPlacementSprite {
  /** Celui de sa tranche, rendu à `onPlace` et `onSelect`. */
  readonly id: string;
  /** Sa place. */
  readonly position: ISourcePosition;
}

/** Les éléments de l'application. Sans `azimuth`, le canvas est lui-même le curseur de direction. */
export interface IPlacementElements {
  /** Où dessiner et saisir. */
  readonly canvas: HTMLCanvasElement;
  /** Curseur ARIA de direction. */
  readonly azimuth?: HTMLElement | undefined;
  /** Curseur ARIA de distance. */
  readonly distance?: HTMLElement | undefined;
  /** Curseur ARIA de hauteur. */
  readonly elevation?: HTMLElement | undefined;
}

/** Ce que montre la fenêtre, et où partent ses intentions. */
export interface IPlacementControllerOptions {
  /** Le mode d'écoute au départ : celui de `IConsole.listening`. */
  readonly mode: ListeningMode;
  /** Les tranches au départ. */
  readonly sources: readonly IPlacementSource[];
  /** La tranche choisie (son `id`). */
  readonly selected: string;
  /** La source `id` doit aller là. L'objet peut être réutilisé : le copier pour le garder. */
  readonly onPlace: (id: string, patch: IPlacementPatch) => void;
  /** Passer à la tranche `id` (point pâle, ou `previous`/`next` du clavier). */
  readonly onSelect?: ((id: string) => void) | undefined;
  /** Couleurs et police ; défaut : `PLACEMENT_THEME`. */
  readonly theme?: IPlacementTheme | undefined;
  /** Textes et noms accessibles ; défaut : `PLACEMENT_LABELS_FR`. */
  readonly labels?: IPlacementLabels | undefined;
  /** Table touche → intention du PALET ; défaut : {@link DEFAULT_PLACEMENT_KEYMAP} (D14). */
  readonly keymap?: IPlacementKeymap | undefined;
  /** Pas du clavier ; un pas nul, négatif ou non fini : `SpatialError` `option`. */
  readonly steps?: Partial<IPlacementSteps> | undefined;
  /** Tailles et bornes de distance. */
  readonly geometry?: IPlacementGeometryOptions | undefined;
  /** Densité de pixels la plus haute employée (défaut 2). */
  readonly maxPixelRatio?: number | undefined;
  /**
   * Le survol porte le focus (défaut `false`) : un point pâle survolé devient
   * la tranche (`onSelect`), et le palet survolé se montre en rouge, comme un
   * pavé de télécommande. Le survol ne déplace jamais une source.
   */
  readonly hoverFocus?: boolean | undefined;
  /**
   * Portée de prise (px CSS) autour de chaque palet, pour un pointeur
   * imprécis ; jamais moins que la portée ordinaire (défaut). Seul le plus
   * proche est pris. Négative ou non finie : `SpatialError` `option`.
   */
  readonly grabRadius?: number | undefined;
  /**
   * Aimant du glisser (degrés) : l'azimut émis tombe sur ses multiples
   * (défaut 0 : au degré). La distance n'est pas aimantée ; le clavier garde
   * ses pas. Négatif ou non fini : `SpatialError` `option`.
   */
  readonly snapDegrees?: number | undefined;
  /**
   * Pause (ms) qui clôt un geste fait de pas (défaut 1500) : un pas plus
   * tardif, ou sur une autre tranche, en ouvre un nouveau (sa place d'avant
   * devient le rond pointillé). Négative ou non finie : `SpatialError` `option`.
   */
  readonly stepPauseMs?: number | undefined;
  /** Pavés des enceintes : leur code (défaut) ou leur nom (`speakerMarks`). */
  readonly speakerLabels?: "code" | "name" | undefined;
  /** Défaut : `requestAnimationFrame` et `cancelAnimationFrame` de la page. */
  readonly requestFrame?: ((draw: () => void) => number) | undefined;
  /** Annule ce que `requestFrame` a demandé ; à donner avec lui. */
  readonly cancelFrame?: ((id: number) => void) | undefined;
}

/**
 * La fenêtre de placement en service : elle émet des intentions, l'application
 * les applique.
 */
export interface IPlacementController {
  /** Le mode d'écoute a changé. Disposition invalide : `SpatialError` (D11), rien ne change. */
  setMode(mode: ListeningMode): void;
  /** Les tranches (et la choisie) ont changé : noms, couleurs, ordre. */
  setSources(sources: readonly IPlacementSource[], selected: string): void;
  /** Une place a changé ailleurs (un champ, un refus, un rangement). */
  setPosition(id: string, position: ISourcePosition): void;
  /** Change de tranche ; la place d'avant le geste s'efface. */
  select(id: string): void;
  /**
   * À rappeler quand la taille CSS du canvas ou `devicePixelRatio` change
   * (zoom, autre écran). `false` : sans surface.
   */
  resize(): boolean;
  /** Le thème a changé (le décor est repeint). */
  setTheme(theme: IPlacementTheme): void;
  /** Ramène la tranche à sa place d'avant le geste (`onPlace`) ; `false` s'il n'y en a pas. */
  undo(): boolean;
  /** Tourne la tranche droit devant (`onPlace`, azimut seul) ; `false` si elle y est déjà ou s'il n'y en a pas. */
  front(): boolean;
  /**
   * Un pas de la tranche choisie sur `axis`, vers `sign`, comme une touche
   * (pas du clavier ; `"fine"` : le pas fin d'azimut ; `"large"` : le grand
   * pas) : `onPlace`, rond pointillé au premier pas d'un geste, annulable par
   * `undo()`. `false` : rien ne change (borne, hauteur grisée, aucune tranche).
   */
  step(axis: PlacementAxis, sign: 1 | -1, size?: "fine" | "large"): boolean;
  /**
   * La source `id` est active (elle parle) : deux anneaux à sa couleur. À
   * appeler à chaque CHANGEMENT (une image, rien d'autre de repeint).
   */
  setActive(id: string, active: boolean): void;
  /**
   * Montre le palet choisi en focus (rouge plein) même sans `:focus-visible`
   * — la navigation de l'application l'a sur lui. Défaut : `false`.
   */
  showFocus(on: boolean): void;
  /** `undo()` ferait quelque chose : pour griser le bouton. */
  readonly canUndo: boolean;
  /** L'`id` de la tranche choisie. */
  readonly selected: string;
  /** Son peintre : géométrie, enceintes dessinées. */
  readonly painter: IPlacementPainter;
  /** Retire tous les écouteurs et l'image en attente. Les attributs posés restent. */
  dispose(): void;
}

/** Deux appuis sur le palet choisi à moins de cet écart (ms, px) : un double-clic. */
const DOUBLE_MS = 400;
const DOUBLE_PX = 16;
/** Le palet ne part qu'au-delà de ce déplacement (px CSS) : un clic ne le bouge pas. */
const DRAG_PX = 4;

/** Une demande réutilisée d'un mouvement à l'autre. */
interface IMutablePatch {
  azimuth: number;
  distance: number;
}
interface IMutableAzimuth {
  azimuth: number;
}

/**
 * Attache la fenêtre aux éléments. `null` si le canvas n'a pas de contexte 2D.
 * Pas du clavier invalides : `SpatialError` `option`, avant toute attache.
 */
export function createPlacementController(
  elements: IPlacementElements,
  options: IPlacementControllerOptions,
): IPlacementController | null {
  const steps = placementSteps(options.steps);
  const gripIn: { -readonly [K in keyof IPlacementGrip]?: number } = {};
  if (options.grabRadius !== undefined) gripIn.grabRadius = options.grabRadius;
  if (options.snapDegrees !== undefined)
    gripIn.snapDegrees = options.snapDegrees;
  const grip = placementGrip(gripIn);
  const pause = options.stepPauseMs ?? 1500;
  if (!(pause >= 0) || !Number.isFinite(pause))
    throw new SpatialError("option", `stepPauseMs invalide : ${pause}`);
  const limits = placementLimits(options.geometry);
  const { canvas } = elements;
  const painter = createPlacementPainter(canvas, {
    theme: options.theme,
    labels: options.labels,
    geometry: options.geometry,
    maxPixelRatio: options.maxPixelRatio,
    speakerLabels: options.speakerLabels,
  });
  if (painter === null) return null;
  const labels = options.labels ?? PLACEMENT_LABELS_FR;
  const keymap = options.keymap ?? DEFAULT_PLACEMENT_KEYMAP;
  const hoverFocus = options.hoverFocus === true;
  const azEl = elements.azimuth ?? canvas;
  const sliders: HTMLElement[] = [azEl];
  if (elements.distance !== undefined && !sliders.includes(elements.distance))
    sliders.push(elements.distance);
  if (elements.elevation !== undefined && !sliders.includes(elements.elevation))
    sliders.push(elements.elevation);

  // ── L'état : une tranche par case, en tableaux typés ──
  let ids: string[] = [];
  /** Les noms des tranches, pour les dire (palets confondus). */
  let titles: string[] = [];
  /** Combien d'autres partagent la place de la choisie, au dernier ARIA. */
  let told = 0;
  let elevation = new Float64Array(0);
  let px = new Float64Array(0);
  let py = new Float64Array(0);
  let frame: IPlacementFrame = makeFrame(0);
  let selectedId = "";
  let backdrop: PlacementBackdrop = options.mode.mode;
  /** La disposition d'enceintes (D23 : rend-elle la hauteur ?) ; `undefined` ailleurs. */
  let layout =
    options.mode.mode === "speakers" ? options.mode.layout : undefined;
  const nameOf = (mode: ListeningMode) =>
    mode.mode === "speakers" && typeof mode.layout === "string"
      ? mode.layout
      : "";
  let layoutName = nameOf(options.mode);
  let ghostElevation = 0;
  let focused = false;
  let keyboardFocus = false;
  let forcedFocus = false;
  // Le dernier pas (instant, tranche) : un geste fait de pas.
  let stepAt = -Infinity;
  let stepOf = -1;
  const speaking = new Set<string>();
  let pointerActive = false;
  let pending = false;
  let frameId = 0;
  let disposed = false;
  // Le geste en cours.
  let dragId = -1;
  let moved = false;
  let touchDrag = false;
  let startX = 0;
  let startY = 0;
  let grabX = 0;
  let grabY = 0;
  let rectLeft = 0;
  let rectTop = 0;
  let rectStale = true;
  let hovered = -1;
  let lastDown = -Infinity;
  let lastX = 0;
  let lastY = 0;
  const pairOut = new Int32Array(2);
  const at: IPlacementPoint = { x: 0, y: 0 };
  const dragPatch: IMutablePatch = { azimuth: 0, distance: 0 };
  const turnPatch: IMutableAzimuth = { azimuth: 0 };

  function makeFrame(capacity: number): IPlacementFrame {
    return {
      azimuth: new Float64Array(capacity),
      distance: new Float64Array(capacity),
      active: new Uint8Array(capacity),
      count: 0,
      selected: -1,
      focused: false,
      hovered: -1,
      ghost: false,
      ghostAzimuth: 0,
      ghostDistance: 0,
    };
  }

  const draw = () => {
    pending = false;
    if (disposed) return;
    frame.focused =
      forcedFocus ||
      (focused && keyboardFocus) ||
      (hoverFocus && hovered >= 0 && hovered === frame.selected);
    frame.hovered = hovered;
    painter.paint(frame);
  };
  const request =
    options.requestFrame ?? ((cb: () => void) => requestAnimationFrame(cb));
  const cancel =
    options.cancelFrame ?? ((id: number) => cancelAnimationFrame(id));
  /** Une image au plus par changement ; les changements d'une même image fusionnés. */
  const schedule = () => {
    if (pending || disposed) return;
    pending = true;
    frameId = request(draw);
  };

  const indexOf = (id: string) => ids.indexOf(id);
  const selectedIndex = () => frame.selected;
  /** L'azimut tel que la fenêtre le montre : replié sur l'avant en stéréo. */
  const shown = (azimuth: number) =>
    backdrop === "stereo" ? foldFront(azimuth) : azimuth;

  const positionOf = (i: number): ISourcePosition => ({
    azimuth: frame.azimuth[i] ?? 0,
    elevation: elevation[i] ?? 0,
    distance: frame.distance[i] ?? 0,
  });

  /** Pose une demande dans l'état local (bornes de `nextPosition`, sans objet créé). */
  const applyLocal = (i: number, patch: IPlacementPatch) => {
    if (patch.azimuth !== undefined && Number.isFinite(patch.azimuth))
      frame.azimuth[i] = normalizeAzimuth(patch.azimuth);
    if (patch.distance !== undefined && Number.isFinite(patch.distance))
      frame.distance[i] = Math.max(0, patch.distance);
    if (patch.elevation !== undefined && Number.isFinite(patch.elevation))
      elevation[i] = Math.min(90, Math.max(-90, patch.elevation));
  };

  /** Garde la place d'avant le geste, si aucune n'est gardée. */
  const keepGhost = (i: number) => {
    if (frame.ghost) return;
    frame.ghost = true;
    frame.ghostAzimuth = frame.azimuth[i] ?? 0;
    frame.ghostDistance = frame.distance[i] ?? 0;
    ghostElevation = elevation[i] ?? 0;
  };

  const emit = (i: number, patch: IPlacementPatch) => {
    applyLocal(i, patch);
    schedule();
    options.onPlace(ids[i] ?? "", patch);
  };

  /**
   * Un pas (clavier, curseur, `step`) : il continue le geste s'il suit le
   * précédent, sur la même tranche, de moins de `stepPauseMs` ; sinon il en
   * ouvre un (la place d'avant devient le rond pointillé).
   */
  const stepBy = (i: number, patch: IPlacementPatch) => {
    const now = performance.now();
    if (now - stepAt > pause || stepOf !== i) frame.ghost = false;
    stepAt = now;
    stepOf = i;
    keepGhost(i);
    emit(i, patch);
    syncAria();
  };

  // ── ARIA ──
  const set = (el: HTMLElement, name: string, value: string) => {
    if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  };
  const syncAria = () => {
    const i = selectedIndex();
    if (i < 0) {
      // Aucune tranche : des curseurs sans valeur, désactivés.
      for (const el of sliders) {
        set(el, "aria-disabled", "true");
        el.removeAttribute("aria-valuenow");
        el.removeAttribute("aria-valuetext");
      }
      return;
    }
    const pos = positionOf(i);
    const az = shown(pos.azimuth);
    let pair: readonly [ISpeaker, ISpeaker] | undefined;
    if (backdrop === "speakers" && ringPair(painter.ring, az, pairOut) >= 0) {
      const a = painter.speakers.at(pairOut.at(0) ?? 0);
      const b = painter.speakers.at(pairOut.at(1) ?? 0);
      if (a !== undefined && b !== undefined) pair = [a, b];
    }
    const stereo = backdrop === "stereo";
    const eEl = elements.elevation;
    const withElevation = eEl !== undefined && eEl !== azEl;
    let text = placementText(
      { azimuth: az, elevation: pos.elevation, distance: pos.distance },
      labels,
      pair,
      layoutName,
    );
    // Sans curseur de hauteur, la direction la dit (au casque, où elle compte).
    if (!withElevation && elevationActive(backdrop, layout))
      text = `${text}, ${elevationText(pos.elevation, labels)}`;
    // Palets confondus : qui d'autre est là (un seul nom est peint).
    told = painter.crowd(frame, i);
    const crowd = crowdText(titles[i] ?? "", told, labels);
    if (crowd !== "") text = `${crowd}, ${text}`;
    set(azEl, "aria-disabled", "false");
    set(azEl, "aria-valuemin", stereo ? "-90" : "-180");
    set(azEl, "aria-valuemax", stereo ? "90" : "180");
    set(azEl, "aria-valuenow", String(Math.round(az)));
    set(azEl, "aria-valuetext", text);
    const dEl = elements.distance;
    if (dEl !== undefined && dEl !== azEl) {
      set(dEl, "aria-disabled", "false");
      set(dEl, "aria-valuemin", String(limits.minDistance));
      set(dEl, "aria-valuemax", String(limits.maxDistance));
      set(dEl, "aria-valuenow", String(Math.round(pos.distance * 100) / 100));
      set(dEl, "aria-valuetext", distanceText(pos.distance, labels));
    }
    if (withElevation) {
      set(eEl, "aria-valuemin", String(PLACEMENT_MIN_ELEVATION));
      set(eEl, "aria-valuemax", String(PLACEMENT_MAX_ELEVATION));
      set(eEl, "aria-valuenow", String(Math.round(pos.elevation)));
      set(eEl, "aria-valuetext", elevationText(pos.elevation, labels));
      set(eEl, "aria-orientation", "vertical");
      set(
        eEl,
        "aria-disabled",
        elevationActive(backdrop, layout) ? "false" : "true",
      );
    }
  };

  // ── Gestes du pointeur ──
  const readRect = () => {
    const rect = canvas.getBoundingClientRect();
    rectLeft = rect.left;
    rectTop = rect.top;
    rectStale = false;
  };
  /** La page a défilé : le canvas a bougé sous le pointeur. */
  const onScroll = () => {
    if (dragId >= 0) readRect();
    else rectStale = true;
  };
  const setCursor = (c: string) => {
    if (canvas.style.cursor !== c) canvas.style.cursor = c;
  };
  const cursorOf = (hit: number) =>
    hit < 0 ? "" : hit === frame.selected ? "grab" : "pointer";

  /** Le palet le plus proche de (x, y), dans la portée ; −1 : aucun. Sans objet créé. */
  const hitAt = (x: number, y: number, touch: boolean): number => {
    const geo = painter.geometry;
    if (geo === null) return -1;
    const n = frame.count;
    for (let i = 0; i < n; i++) {
      pointOf(geo, shown(frame.azimuth[i] ?? 0), frame.distance[i] ?? 0, at);
      px[i] = at.x;
      py[i] = at.y;
    }
    const reach = geo.puck + geo.font * (touch ? 1.2 : 0.4);
    return nearestPoint(
      x,
      y,
      px,
      py,
      n,
      Math.max(reach, grip.grabRadius),
      frame.selected,
      reach,
    );
  };

  /** Survol : ne redessine que si la cible change ; ne déplace rien. */
  const hover = (hit: number) => {
    if (hit === hovered) return;
    hovered = hit;
    setCursor(cursorOf(hit));
    schedule();
    if (hoverFocus && hit >= 0 && hit !== frame.selected)
      options.onSelect?.(ids[hit] ?? "");
  };

  const endDrag = () => {
    if (dragId < 0) return;
    const id = dragId;
    dragId = -1;
    pointerActive = false;
    try {
      if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    } catch {
      // Déjà relâché.
    }
    // Au doigt, pas de survol après le geste ; sinon le pointeur est sur le palet.
    hovered = touchDrag ? -1 : frame.selected;
    setCursor(cursorOf(hovered));
    syncAria();
    schedule();
  };

  const onPointerDown = (e: PointerEvent) => {
    // Un seul pointeur à la fois : un second doigt ne vole pas le geste.
    if (dragId >= 0) return;
    if (painter.geometry === null) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    pointerActive = true;
    keyboardFocus = false;
    readRect();
    const x = e.clientX - rectLeft;
    const y = e.clientY - rectTop;
    const sel = selectedIndex();
    const touch = e.pointerType === "touch";
    const hit = hitAt(x, y, touch);
    if (hit < 0) {
      // Dans le vide : rien, et pas de double-clic à cheval.
      lastDown = -Infinity;
      return;
    }
    e.preventDefault();
    if (hit !== sel) {
      // Un point pâle : l'application change de tranche.
      lastDown = -Infinity;
      options.onSelect?.(ids[hit] ?? "");
      return;
    }
    // Double-clic, ou double toucher, sur le palet choisi : `front()`.
    if (
      e.timeStamp - lastDown < DOUBLE_MS &&
      Math.abs(x - lastX) < DOUBLE_PX &&
      Math.abs(y - lastY) < DOUBLE_PX
    ) {
      lastDown = -Infinity;
      front();
      return;
    }
    lastDown = e.timeStamp;
    lastX = x;
    lastY = y;
    dragId = e.pointerId;
    touchDrag = touch;
    moved = false;
    startX = x;
    startY = y;
    // Le décalage d'appui est gardé : le palet ne saute pas sous le pointeur.
    grabX = (px[sel] ?? x) - x;
    grabY = (py[sel] ?? y) - y;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Pointeur déjà relâché : le geste finira par `pointerup` sur le canvas.
    }
    setCursor("grabbing");
    azEl.focus({ preventScroll: true });
    schedule();
  };

  /** Le premier mouvement d'un glisser garde la place d'avant (un simple clic, non). */
  const dragTo = (i: number, patch: IPlacementPatch) => {
    if (!moved) {
      moved = true;
      frame.ghost = false;
      stepAt = -Infinity;
      keepGhost(i);
    }
    emit(i, patch);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (dragId < 0) {
      // Survol (souris, trackpad, stylet) : jamais au doigt.
      if (e.pointerType === "touch" || painter.geometry === null) return;
      if (rectStale) readRect();
      hover(hitAt(e.clientX - rectLeft, e.clientY - rectTop, false));
      return;
    }
    if (e.pointerId !== dragId) return;
    // Bouton relâché sans `pointerup` (fenêtre quittée, capture perdue) : fin.
    if (e.buttons === 0) {
      endDrag();
      return;
    }
    const geo = painter.geometry;
    const i = selectedIndex();
    if (geo === null || i < 0) return;
    const lx = e.clientX - rectLeft;
    const ly = e.clientY - rectTop;
    if (!moved) {
      const dx = lx - startX;
      const dy = ly - startY;
      if (dx * dx + dy * dy < DRAG_PX * DRAG_PX) return;
    }
    const x = lx + grabX;
    const y = ly + grabY;
    const az = snapAzimuth(azimuthAt(geo, x, y), grip.snapDegrees);
    if (backdrop === "binaural") {
      const d = Math.round(distanceAt(geo, x, y) * 100) / 100;
      if (az === frame.azimuth[i] && d === frame.distance[i]) return;
      dragPatch.azimuth = az;
      dragPatch.distance = d;
      dragTo(i, dragPatch);
      return;
    }
    // Sur enceintes et en stéréo, le palet tourne ; la distance passe par un champ.
    if (az === shown(frame.azimuth[i] ?? 0)) return;
    turnPatch.azimuth = az;
    dragTo(i, turnPatch);
  };

  const onPointerEnd = (e: PointerEvent) => {
    if (e.pointerId === dragId) endDrag();
    else if (dragId < 0) pointerActive = false;
  };

  const onPointerEnter = () => {
    rectStale = true;
  };
  const onPointerLeave = () => {
    if (dragId < 0) hover(-1);
  };

  /** Droit devant ; aussi le double-clic. */
  const front = (): boolean => {
    const i = selectedIndex();
    if (i < 0 || (frame.azimuth[i] ?? 0) === 0) return false;
    frame.ghost = false;
    stepAt = -Infinity;
    keepGhost(i);
    turnPatch.azimuth = 0;
    emit(i, turnPatch);
    syncAria();
    return true;
  };

  // ── Clavier ──
  /** Un curseur ARIA : ses touches règlent son axe (motif slider de l'APG). */
  const onSliderKey = (axis: PlacementAxis) => (e: KeyboardEvent) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const action = sliderKeyAction(e.key, e.shiftKey);
    if (action === null) return;
    keyboardFocus = true;
    pointerActive = false;
    schedule();
    const i = selectedIndex();
    if (i < 0) return;
    const patch = stepSlider(
      axis,
      action,
      positionOf(i),
      backdrop,
      steps,
      limits,
      layout,
    );
    if (patch === null) return;
    e.preventDefault();
    stepBy(i, patch);
  };

  /** Le palet (le canvas) : la table de D14, ou celle de l'application. */
  const onKeyDown = (e: KeyboardEvent) => {
    // Un raccourci de la page ou du système : jamais retenu ici.
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const action = placementKeyAction(keymap, e.key, e.shiftKey);
    if (action === null) return;
    keyboardFocus = true;
    pointerActive = false;
    const i = selectedIndex();
    if (action === "previous" || action === "next") {
      const id = neighbourId(ids, selectedId, action);
      schedule();
      if (id === null) return;
      e.preventDefault();
      options.onSelect?.(id);
      return;
    }
    if (i < 0) return;
    const patch = stepPlacement(
      action,
      positionOf(i),
      backdrop,
      steps,
      limits,
      layout,
    );
    schedule();
    if (patch === null) return;
    e.preventDefault();
    stepBy(i, patch);
  };

  /** Le focus vient-il du clavier ? `:focus-visible` ; à défaut, pas d'un appui. */
  const focusVisible = (el: HTMLElement): boolean => {
    try {
      return el.matches(":focus-visible");
    } catch {
      return !pointerActive;
    }
  };
  const onFocusOf = (el: HTMLElement) => () => {
    focused = true;
    keyboardFocus = focusVisible(el);
    schedule();
  };
  const onBlur = () => {
    focused = false;
    keyboardFocus = false;
    schedule();
  };

  // ── Branchement ──
  const removers: (() => void)[] = [];
  const listen = <K extends keyof HTMLElementEventMap>(
    el: HTMLElement,
    type: K,
    fn: (e: HTMLElementEventMap[K]) => void,
  ) => {
    el.addEventListener(type, fn);
    removers.push(() => el.removeEventListener(type, fn));
  };
  listen(canvas, "pointerdown", onPointerDown);
  listen(canvas, "pointermove", onPointerMove);
  listen(canvas, "pointerup", onPointerEnd);
  listen(canvas, "pointercancel", onPointerEnd);
  listen(canvas, "lostpointercapture", onPointerEnd);
  listen(canvas, "pointerenter", onPointerEnter);
  listen(canvas, "pointerleave", onPointerLeave);
  // Le défilement de la page (toute boîte : capture) rend le rectangle caduc.
  const doc = canvas.ownerDocument;
  doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
  removers.push(() => doc.removeEventListener("scroll", onScroll, true));
  canvas.style.touchAction = "none";
  const names = [labels.azimuthName, labels.distanceName, labels.elevationName];
  for (const el of sliders) {
    if (el.getAttribute("role") === null) el.setAttribute("role", "slider");
    if (el.getAttribute("tabindex") === null && el.tabIndex < 0)
      el.setAttribute("tabindex", "0");
    if (
      el.getAttribute("aria-label") === null &&
      el.getAttribute("aria-labelledby") === null
    ) {
      const k = el === azEl ? 0 : el === elements.distance ? 1 : 2;
      el.setAttribute("aria-label", names[k] ?? "");
    }
    listen(
      el,
      "keydown",
      el === canvas
        ? onKeyDown
        : onSliderKey(
            el === elements.azimuth
              ? "azimuth"
              : el === elements.distance
                ? "distance"
                : "elevation",
          ),
    );
    listen(el, "focus", onFocusOf(el));
    listen(el, "blur", onBlur);
  }
  // Un curseur de direction à part : le palet garde la table, s'il prend le focus.
  if (azEl !== canvas) {
    listen(canvas, "keydown", onKeyDown);
    listen(canvas, "focus", onFocusOf(canvas));
    listen(canvas, "blur", onBlur);
  }

  // ── API ──
  const setMode = (mode: ListeningMode) => {
    painter.setMode(mode); // vérifie la disposition d'abord (SpatialError)
    backdrop = mode.mode;
    layout = mode.mode === "speakers" ? mode.layout : undefined;
    layoutName = nameOf(mode);
    syncAria();
    schedule();
  };

  const setSources = (
    sources: readonly IPlacementSource[],
    selected: string,
  ) => {
    const n = sources.length;
    if (frame.azimuth.length < n) {
      const next = makeFrame(n);
      next.ghost = frame.ghost;
      next.ghostAzimuth = frame.ghostAzimuth;
      next.ghostDistance = frame.ghostDistance;
      frame = next;
      elevation = new Float64Array(n);
      px = new Float64Array(n);
      py = new Float64Array(n);
    }
    ids = [];
    titles = [];
    for (let i = 0; i < n; i++) {
      const s = sources.at(i);
      if (s === undefined) continue;
      titles.push(s.name);
      if (frame.active !== undefined)
        frame.active[ids.length] = speaking.has(s.id) ? 1 : 0;
      ids.push(s.id);
      frame.azimuth[i] = normalizeAzimuth(s.position.azimuth);
      frame.distance[i] = s.position.distance;
      elevation[i] = s.position.elevation;
    }
    frame.count = ids.length;
    painter.setSources(sources);
    select(selected);
  };

  const select = (id: string) => {
    if (id !== selectedId) frame.ghost = false;
    selectedId = id;
    frame.selected = indexOf(id);
    if (hovered >= 0 && dragId < 0) setCursor(cursorOf(hovered));
    syncAria();
    schedule();
  };

  painter.setMode(options.mode);
  painter.resize();
  setSources(options.sources, options.selected);

  return {
    get canUndo() {
      return frame.ghost && frame.selected >= 0;
    },
    get selected() {
      return selectedId;
    },
    painter,
    setMode,
    setSources,
    select,
    setPosition(id, position) {
      const i = indexOf(id);
      if (i < 0) return;
      applyLocal(i, position);
      // Une autre tranche rejoint (ou quitte) la place de la choisie : à redire.
      if (
        i === frame.selected ||
        (frame.selected >= 0 && painter.crowd(frame, frame.selected) !== told)
      )
        syncAria();
      schedule();
    },
    front,
    step(axis, sign, size) {
      const i = frame.selected;
      if (i < 0) return false;
      const patch = stepSlider(
        axis,
        size === "large"
          ? sign > 0
            ? "increaseLarge"
            : "decreaseLarge"
          : size === "fine"
            ? sign > 0
              ? "increaseFine"
              : "decreaseFine"
            : sign > 0
              ? "increase"
              : "decrease",
        positionOf(i),
        backdrop,
        steps,
        limits,
        layout,
      );
      if (patch === null) return false;
      stepBy(i, patch);
      return true;
    },
    setActive(id, active) {
      if (speaking.has(id) === active) return;
      if (active) speaking.add(id);
      else speaking.delete(id);
      const i = indexOf(id);
      if (i < 0 || frame.active === undefined) return;
      frame.active[i] = active ? 1 : 0;
      schedule();
    },
    showFocus(on) {
      if (forcedFocus === on) return;
      forcedFocus = on;
      schedule();
    },
    resize() {
      rectStale = true;
      const ok = painter.resize();
      syncAria();
      schedule();
      return ok;
    },
    setTheme(theme) {
      painter.setTheme(theme);
      schedule();
    },
    undo() {
      const i = frame.selected;
      if (!frame.ghost || i < 0) return false;
      frame.ghost = false;
      emit(i, {
        azimuth: frame.ghostAzimuth,
        distance: frame.ghostDistance,
        elevation: ghostElevation,
      });
      syncAria();
      return true;
    },
    dispose() {
      if (disposed) return;
      endDrag();
      disposed = true;
      for (const remove of removers) remove();
      removers.length = 0;
      if (pending) cancel(frameId);
      pending = false;
    },
  };
}
