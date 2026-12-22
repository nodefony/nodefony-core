/**
 * Le terminal de `nodefony development`, côté superviseur — son SEUL
 * écrivain (ADR-0013 §1 et §5).
 *
 * Le serveur écrit dans des tubes ; le superviseur y verse aussi ses propres
 * lignes `[dev]` et son indicateur de build. Tout passe par
 * {@link DevTerminal.ingest}, qui fait deux choses de chaque paquet :
 *
 * - il l'**inscrit** dans l'historique (`DevTranscript`), qui nourrira le plein
 *   écran (#537), l'invite (#538) et la console d'administration ;
 * - il l'**affiche** sur la surface `inline` — le rendu de #533 : le texte part
 *   dans l'historique natif du terminal, et la barre d'état est redessinée en
 *   dernières lignes (`StatusLine`).
 *
 * Tout ce qui s'affiche est ASSAINI (`sanitizeTerminalText`) : une ligne de
 * journal ne pilote pas le terminal du développeur. Deux séquences gardent un
 * SENS : `ESC[2J` devient {@link DevTerminal.clear} (la page propre du serveur
 * prêt), et le retour en colonne 1 (`ESC[G`, ce qu'émet `readline.cursorTo`)
 * devient `\r`.
 *
 * Sur la surface `fullscreen` (ADR-0013 §2, #537), rien ne part dans
 * l'historique natif : l'écran alternatif est redessiné par IMAGES
 * (`renderFrame` → `diffFrame`), au plus une toutes les 16 ms, chacune en UNE
 * écriture. Le clavier passe en mode brut ; ses évènements traversent une
 * chaîne de foyers (§4) — défilement, puis global (Ctrl+C, Ctrl+D, Alt+1 à
 * Alt+9). L'écran montre un ONGLET à la fois (§11, #903) : `serveur` (tout
 * canal qu'aucun autre onglet ne retient), `vite` (`vite:*`), et ceux qu'un
 * producteur ouvre à la volée ({@link DevTerminal.addView}) ; la ligne
 * d'onglets n'apparaît que quand un second a quelque chose à montrer.
 */
import { StringDecoder } from "node:string_decoder";
import { BRAILLE_FRAMES, LINE_FRAMES } from "../../cli/progress";
import { isIncompleteControlSequence } from "../../runtime/textWidth";
import { redactSecrets } from "../../runtime/redact";
import { guardTerminal } from "../../runtime/terminalGuard";
import {
  StatusBarCache,
  diffFrame,
  diffFrameScrolled,
  frameJournalRows,
  renderFrame,
  scrollAnchor,
  topAnchor,
  type DevPhase,
  type IFrame,
  type IFrameModel,
  type IFramePrompt,
  type IFrameSize,
  type IFrameTabs,
  type IScrollAnchor,
} from "./devFrame";
import type { ITabPalette } from "./tabPalette";
import {
  extractSelection,
  invertColumns,
  wordBounds,
  zoneAt,
  selectionRange,
  type ISelection,
  type ISelectionPoint,
  type ISelectionRange,
  type SelectionUnit,
} from "./devSelection";
import {
  ESCAPE_TIMEOUT_MS,
  InputDecoder,
  type InputEvent,
} from "./inputDecoder";
import {
  TERMINAL_PROBE,
  interpretProbe,
  type IProbeResult,
} from "./terminalCapability";
import {
  channelKey,
  sanitizeTerminalText,
  type ITranscriptEntry,
} from "./devTranscript";
import { DevHistory, type IDevHistoryOptions } from "./devHistory";
import { DevView, type IDevViewHandle, type IDevViewSpec } from "./devView";
import { helpBand, screenGestures, type IDevBand } from "./devBand";
import { buildHelpPanel } from "./devHelpPanel";
import {
  PromptMenuBand,
  promptMenuStepsAside,
  type IPromptMenu,
} from "./devMenuBand";
import { HistorySearchBand } from "./devHistorySearch";
import {
  FilteredTranscript,
  type LogFilter,
  parseLogFilter,
} from "./devLogFilter";
import { LogFilterBand } from "./devLogFilterBand";
import { CompletionBand } from "./devCompletionBand";
import type { ICliManifest } from "../../cli/completion";
import { PanelCursor, type IPanelSpec } from "./devPanel";
import type { ProcessOutputStream } from "./heldChannel";
import { CLEAR_SCREEN, type DevPaint } from "./outputMode";
import {
  formatSeconds,
  renderStatusBar,
  type IRuntimeSample,
  type IStartupView,
  type IStatusContext,
  type ScreenCharset,
} from "./startupScreen";
import { StatusLine, type IStatusStream } from "./statusLine";
import { brandMiniMark } from "../../cli/brand";
import { LineEditor, type IPromptRenderOptions } from "./lineEditor";
import {
  handleQuestion,
  renderQuestion,
  type IConfirmQuestion,
  type IQuestion,
  type IQuestionOutcome,
  type QuestionPaint,
} from "../../cli/question";
import { PendingQuestion, QUESTION_CANCELLED } from "./devQuestion";
import {
  PROMPT_INTERRUPTED_CODE,
  PROMPT_NOT_STARTED_CODE,
} from "./promptLaunch";
import {
  PromptHistoryFile,
  describeHistorySkip,
  type PromptHistoryEntry,
} from "./promptHistory";
import {
  describeUnmatchedInput,
  PROMPT_COMMAND_PREFIX,
  PROMPT_FILTER_PREFIX,
  type IConfirmDecision,
  type IConfirmRequest,
  type IPromptAction,
  type PromptCompletion,
  type IPromptIO,
} from "./promptAction";

/** Un flux de sortie du terminal, injectable en test. */
export interface IDevTerminalStream extends IStatusStream {
  rows?: number | undefined;
  /**
   * Le flux a vidé son tampon : `write` avait rendu `false`. Absent (flux
   * de test), le plein écran ne retient jamais d'image.
   */
  once?(event: "drain", listener: () => void): unknown;
  removeListener?(event: "drain", listener: () => void): unknown;
}

/** Réglages du terminal de développement. */
export interface IDevTerminalOptions {
  /** La sortie standard du superviseur — elle porte la barre. */
  stdout: IDevTerminalStream;
  /** Sa sortie d'erreur ; la sortie standard si absente. */
  stderr?: IDevTerminalStream;
  /** Couleurs de la barre. */
  color: boolean;
  /** Jeu de caractères de la barre. */
  charset: ScreenCharset;
  /** Les lignes de la marque (`brandMark`). */
  mark: readonly string[];
  /** Plafonds de l'historique, global et par canal. */
  history?: Omit<IDevHistoryOptions, "onClear">;
  /**
   * Le nom du projet, pour la barre du plein écran AVANT que le serveur ait
   * donné son bilan : pendant un premier build, elle dit déjà la phase.
   */
  project?: string;
  /** Version du framework, pour la barre d'avant le premier bilan. */
  version?: string;
  /**
   * Le plein écran (écran alternatif, clavier en mode brut). Absent : surface
   * `inline`, le rendu de #533.
   */
  fullscreen?: IDevFullscreenOptions;
}

/** L'invite du plein écran (#538) : ce que {@link DevTerminal.attachPrompt} reçoit. */
export interface IDevPromptOptions {
  /** La racine du projet : l'historique y vit (`var/prompt-history.jsonl`). */
  readonly root: string;
  /** Les actions qu'Entrée sait lancer, essayées dans l'ordre. */
  readonly actions: readonly IPromptAction[];
  /**
   * Le manifeste des commandes du CLI, relu à chaque ouverture de l'aide
   * (`/help`, F1) : ses rubriques le RENDENT, jamais une copie (D10).
   */
  readonly cliManifest?: () => ICliManifest | null;
  /**
   * Le menu de la bande `/nodefony`, relu à chaque ouverture : la bande
   * s'ouvre dès qu'une saisie commence par `/` (D9, D10). Absent : pas de
   * bande.
   */
  readonly menu?: () => IPromptMenu;
}

/**
 * Une rafale de flèches identiques (↑ ou ↓, sans modificateur) dans UN
 * paquet : ce qu'envoie un cran de molette traduit par le terminal.
 *
 * @param events - les évènements d'un paquet.
 * @returns `true` pour au moins deux flèches identiques et rien d'autre.
 */
function isArrowBurst(events: readonly InputEvent[]): boolean {
  if (events.length < 2) return false;
  let key: string | null = null;
  for (const event of events) {
    if (
      event.kind !== "key" ||
      event.ctrl ||
      event.alt ||
      event.shift ||
      (event.key !== "up" && event.key !== "down") ||
      (key !== null && event.key !== key)
    ) {
      return false;
    }
    key = event.key;
  }
  return true;
}

/**
 * Lancements de l'invite qui tournent à la fois, chacun dans son onglet ; au
 * plafond, le plus ancien onglet fini se referme pour faire place.
 */
const PROMPT_RUN_MAX = 4;

/** L'état de l'invite branchée. Forme fixe, posée par `attachPrompt`. */
interface IPromptState {
  readonly history: PromptHistoryFile;
  readonly actions: readonly IPromptAction[];
  /** Un éditeur par onglet (ADR-0013 §11) : le brouillon survit au changement d'onglet. */
  readonly editors: Map<string, LineEditor>;
  readonly render: IPromptRenderOptions;
  /** La marque réduite (`brandMiniMark`) : la barre se resserre sous l'invite. */
  readonly mark: readonly string[];
  /** L'historique a été demandé — à la première frappe, jamais au démarrage. */
  loading: boolean;
  /** La suggestion grisée, calculée pour `suggestionOf` à sa version `suggestionVersion`. */
  suggestionOf: LineEditor | null;
  suggestionVersion: number;
  suggestion: string;
  /** L'image de l'invite, filet compris, tirée de `frameSource` à `frameWidth`. */
  frameSource: IFramePrompt | null;
  frame: IFramePrompt | null;
  frameWidth: number;
  /**
   * L'invite a le focus : ↑/↓ y parcourent l'historique. Au journal (clic,
   * molette, PgUp/PgDn), ils le font défiler ; la frappe le rend à l'invite.
   */
  focused: boolean;
  /** Le focus de l'image `frame`. */
  frameFocused: boolean;
}

/** Ce que le plein écran exige — rien n'y est deviné. */
export interface IDevFullscreenOptions {
  /** Le clavier : passé en mode brut, ses octets décodés. */
  input: IDevTerminalInput;
  /** La sonde a vu la sortie synchronisée (mode 2026). */
  synchronized: boolean;
  /**
   * Les voiles de la ligne d'onglets, calculés sur la couleur de fond que la
   * sonde a relevée (`tabPalette`) — absents : la ligne reste sans fond.
   */
  tabPalette?: ITabPalette | null;
  /**
   * Ctrl+C et Ctrl+D : en mode brut, ce ne sont plus des signaux mais des
   * touches. Le propriétaire du processus décide de l'arrêt.
   */
  onQuit: () => void;
  /**
   * Capture de la souris (`--mouse`) : la molette défile partout où la
   * souris est rapportée, glisser sélectionne et copie. Absente : la souris
   * reste au terminal (mode 1007 seul).
   */
  mouse?: boolean;
  /**
   * Copie le texte sélectionné (souris captée, au relâchement) ; rend le
   * message de la barre — « copié », « envoyé au terminal », ou l'échec.
   * Absente : la sélection se surligne, rien n'est copié.
   */
  copy?: (text: string) => Promise<string>;
  /**
   * Le terminal traduit Option+Maj+chiffre par la POSITION de la touche sur
   * un clavier AMÉRICAIN (`ESC !` pour 1) — celui de VS Code (xterm.js,
   * `macOptionIsMeta`). Absent : seul le chiffre désigne un onglet ; ailleurs,
   * `ESC &` est Option+1 d'un clavier français, pas l'onglet 7 (#1006).
   */
  usKeyPositions?: boolean;
  /**
   * Comment une image passe à l'écran : `"scroll"` (le défaut) fait défiler
   * la région du journal par le terminal (`DECSTBM` + `SU`/`SD`) et n'écrit
   * que les lignes neuves ; `"diff"` réécrit chaque ligne changée ;
   * `"full"` repeint toute l'image — là où les écritures positionnées
   * laissent des fragments (ConPTY, ADR-0013 D3).
   */
  paint?: DevPaint;
}

/** Le clavier du terminal, injectable en test. */
export interface IDevTerminalInput {
  setRawMode?: (mode: boolean) => unknown;
  on(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  removeListener(
    event: "data",
    listener: (chunk: Buffer | string) => void,
  ): unknown;
  resume(): unknown;
  pause(): unknown;
}

/** Un foyer de la chaîne de touches (ADR-0013 §4). */
export interface IInputFocus {
  /**
   * @param event - l'évènement décodé.
   * @returns `true` s'il est consommé : la chaîne s'arrête.
   */
  handle(event: InputEvent): boolean;
}

/** La surface d'affichage du terminal. */
export type DevSurface = "inline" | "fullscreen";

/** Le filtre d'un onglet sans canal (un panneau). */
const noChannel = (): boolean => false;

/** Effacement d'écran : la seule séquence retirée qui garde un sens. */
const CLEAR = "\x1b[2J";

/** Au plus une image toutes les 16 ms (ADR-0013 §9). */
const FRAME_INTERVAL_MS = 16;

/**
 * Sans geste depuis ce délai, le suivant réécrit l'image entière : le terminal
 * a pu effacer l'écran sans nous (⌘K). Lu sur l'horloge À LA FRAPPE, jamais
 * par un minuteur — un Deck qu'on ne touche pas n'en paie rien, et une frappe
 * continue garde le dessin par différence.
 */
const REPAINT_PAUSE_MS = 2000;

/**
 * Délai dans lequel un SECOND Ctrl+C, sur une invite vide, arrête le
 * superviseur. Le premier ne fait que prévenir : un Ctrl+C réflexe — pour
 * couper une commande déjà finie, ou deux fois par habitude — ne tue plus le
 * serveur et tout ce qui tourne. Sans invite branchée, Ctrl+C arrête tout de
 * suite, comme partout.
 */
const QUIT_CONFIRM_MS = 2000;

/**
 * Entrée en plein écran : écran alternatif, défilement alterné (mode 1007),
 * collage entre crochets, curseur masqué, page vierge.
 *
 * Le mode 1007 est TOUJOURS posé : le terminal traduit la molette en flèches.
 * Là où la souris est rapportée, la capture (`MOUSE_CAPTURE`) l'emporte sur
 * lui ; là où un réglage la refuse (iTerm2, Terminal.app, Warp), la molette
 * arrive encore — en flèches. Sans capture (`--no-mouse`, le défaut), la
 * souris reste au terminal et la sélection native marche sans touche.
 */
const ENTER_FULLSCREEN =
  "\x1b[?1049h\x1b[?1007h\x1b[?2004h\x1b[?25l\x1b[H\x1b[2J";

/**
 * Capture de la souris : clics (1000), glisser bouton enfoncé (1002),
 * coordonnées SGR (1006). Jamais 1003 (tout mouvement : une inondation) ni
 * 1004 (focus).
 */
const MOUSE_CAPTURE = "\x1b[?1000h\x1b[?1002h\x1b[?1006h";

/**
 * Sortie : tout l'inverse, curseur rendu, écran d'avant restauré. Les modes
 * de souris sont coupés même s'ils n'ont pas été posés — un mode qu'on n'a
 * pas posé se coupe sans effet, un mode oublié laisse le shell recevoir des
 * séquences à chaque clic.
 */
const LEAVE_FULLSCREEN =
  "\x1b[r\x1b[?1006l\x1b[?1002l\x1b[?1000l\x1b[?2004l\x1b[?1007l\x1b[?25h\x1b[?1049l";

/**
 * Lignes par cran de molette captée : ce qu'envoie un cran traduit par le
 * terminal en mode 1007 (trois flèches) — capturée ou non, la molette défile
 * pareil.
 */
const WHEEL_LINES = 3;

/** Cadence du tourniquet de la barre — celle de l'indicateur du superviseur. */
const SPIN_INTERVAL_MS = 80;

/**
 * L'image courante du tourniquet, tirée de l'horloge : aucun compteur à
 * tenir, et deux images d'une même seconde concordent. Les jeux d'images
 * sont ceux de `cli/progress.ts`.
 */
function spinnerFrame(charset: ScreenCharset): string {
  const frames = charset === "ascii" ? LINE_FRAMES : BRAILLE_FRAMES;
  return (
    frames[Math.floor(Date.now() / SPIN_INTERVAL_MS) % frames.length] ?? ""
  );
}

/**
 * Le rang d'onglet (1 à 9) qu'une touche tapée avec Alt désigne, ou 0.
 *
 * Le chiffre — et, si le terminal traduit par POSITION (`usKeyPositions`),
 * son symbole avec Maj sur un clavier AMÉRICAIN (`!` à `(`) : avec
 * `macOptionIsMeta`, le terminal de VS Code (xterm.js) envoie `ESC !` pour
 * Maj+Option+1 d'un clavier français, quand Terminal.app et iTerm2 envoient
 * `ESC 1`. Hors VS Code, ces symboles sont des touches d'un AUTRE clavier :
 * Option+1 d'un AZERTY y arrive en `ESC &`, qui menait au 7ᵉ onglet (#1006).
 *
 * @param key - la touche tapée avec Alt.
 * @param usKeyPositions - le terminal traduit par position (VS Code).
 * @returns le rang, ou 0.
 */
function tabRank(key: string, usKeyPositions: boolean): number {
  if (key.length !== 1) return 0;
  const digit = TAB_DIGITS.indexOf(key);
  if (digit >= 0) return digit + 1;
  return usKeyPositions ? TAB_SHIFTED_DIGITS.indexOf(key) + 1 : 0;
}

/** Les chiffres des onglets, et leurs symboles avec Maj (clavier américain). */
const TAB_DIGITS = "123456789";
const TAB_SHIFTED_DIGITS = "!@#$%^&*(";

/** Délai entre deux clics au même endroit pour un double (ou triple) clic. */
const MULTI_CLICK_MS = 400;

/** Simple, double, triple clic. */
const CLICK_UNITS: readonly SelectionUnit[] = ["char", "word", "line"];

/** Glisser au bord du journal : lignes par pas, et cadence (patron Textual). */
const EDGE_LINES = 3;
const EDGE_INTERVAL_MS = 60;

/** Durée d'affichage d'un message passager dans la barre. */
const NOTICE_MS = 3000;

/**
 * La dernière ligne de la barre sur l'onglet d'une commande : la règle de
 * fermeture, dite là où l'on regarde et tant qu'on y est — un message
 * passager s'efface avant qu'on revienne sur l'onglet. Des constantes : la
 * barre retenue se compare champ à champ, une chaîne neuve par image la
 * ferait recomposer.
 */
const RUN_HINT_RUNNING =
  "commande en cours · Ctrl+C l'interrompt · l'onglet reste ouvert après";

/**
 * Délai avant que le tourniquet d'un onglet paraisse : une commande plus
 * rapide (`/clear`, `/status`) ne fait pas sauter la ligne d'onglets.
 */
const RUN_SPIN_DELAY_MS = 150;
const RUN_HINT_DONE = "terminée · Échap ou /close ferme cet onglet";
/** Ce que dit `&` ou Ctrl+F sur un panneau, qui n'a pas de journal (#1059). */
const FILTER_NO_JOURNAL =
  "un panneau n'a pas de journal à filtrer — Échap le ferme";
/** Longueur au plus du filtre dans un titre d'onglet : la ligne d'onglets tient. */
const TAB_FILTER_MAX = 16;
/**
 * L'issue d'une action ratée, telle que son onglet la dit : interrompue
 * (Ctrl+C, 130), non lancée (build en échec, programme introuvable, 127), ou
 * l'échec et son code.
 *
 * @param code - le code de sortie, non nul.
 * @returns le verdict, sans marque.
 */
function describeFailure(code: number): string {
  if (code === PROMPT_INTERRUPTED_CODE) return "interrompue";
  if (code === PROMPT_NOT_STARTED_CODE) return "non lancée";
  return `échec (code ${code})`;
}

/** Une question attend : la répondre, ou l'annuler — la commande s'arrête alors. */
const RUN_HINT_ASKING =
  "question · Entrée répond · Échap ou Ctrl+C l'annule et arrête la commande";

/** La marque d'un onglet où une question attend (`?`, cf `IFrameTab.asking`). */
const ASKING_TAB = Object.freeze({ asking: true as const });

/** Lignes au plus d'une question dans l'invite : le journal reste visible. */
const QUESTION_MAX_ROWS = 12;

/** Les tons d'une question dans l'invite — ceux du pied de terminal. */
const QUESTION_PAINT: QuestionPaint = (tone, text) =>
  tone === "accent"
    ? `\x1b[36m${text}\x1b[39m`
    : tone === "error"
      ? `\x1b[31m${text}\x1b[39m`
      : `\x1b[90m${text}\x1b[39m`;
const RUN_HINT_FAILED = "échec · Échap ou /close ferme cet onglet";
/** Suffixe au plafond : le lancement suivant refermera le plus ancien fini. */
const RUN_HINT_CAP = ` · ${PROMPT_RUN_MAX} ouverts : le prochain lancement ferme le plus ancien fini`;
const RUN_HINT_DONE_CAP = RUN_HINT_DONE + RUN_HINT_CAP;
const RUN_HINT_FAILED_CAP = RUN_HINT_FAILED + RUN_HINT_CAP;

/** Dimensions de repli d'un flux qui n'en déclare pas. */
const FALLBACK_SIZE: IFrameSize = { columns: 80, rows: 24 };

/** Retour en colonne 1 (`CHA`) : un `\r` qui ne dit pas son nom. */
const COLUMN_ONE = /\x1b\[[01]?G/g;

/**
 * Au-delà, une séquence qui ne se termine pas n'en est pas une : elle est
 * rendue telle quelle (et l'assainissement la retire) au lieu d'être retenue
 * indéfiniment. Couvre un hyperlien OSC 8 à l'URL longue.
 */
const MAX_PENDING_SEQUENCE = 4096;

/**
 * Délai d'attente de la sonde. Un terminal local répond en quelques
 * millisecondes ; au-delà, il est déclaré muet. ⚠️ Une réponse arrivée APRÈS
 * le délai tombe sur un clavier repassé en mode cuit, qui l'affiche : le
 * délai doit couvrir une session distante, pas seulement le poste.
 */
export const PROBE_TIMEOUT_MS = 500;

/**
 * Interroge le terminal : passe le clavier en mode brut, envoie
 * `TERMINAL_PROBE`, lit les réponses jusqu'à la sentinelle (position du
 * curseur) ou au délai, puis rend le clavier tel qu'il était. Le mode brut
 * est gardé par `guardTerminal` le temps de la sonde.
 *
 * @param input - le clavier.
 * @param output - le terminal.
 * @param timeoutMs - délai au-delà duquel le terminal est déclaré muet.
 * @returns ce que la sonde a établi.
 */
export async function probeTerminal(
  input: IDevTerminalInput,
  output: { write(chunk: string): unknown },
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<IProbeResult> {
  const decoder = new InputDecoder();
  const events: InputEvent[] = [];
  const cooked = (): void => {
    input.setRawMode?.(false);
  };
  const release = guardTerminal(cooked);
  input.setRawMode?.(true);
  try {
    return await new Promise<IProbeResult>((resolve) => {
      const finish = (): void => {
        clearTimeout(timer);
        input.removeListener("data", onData);
        input.pause();
        resolve(interpretProbe(events));
      };
      const onData = (chunk: Buffer | string): void => {
        events.push(...decoder.feed(chunk));
        if (interpretProbe(events).complete) finish();
      };
      const timer = setTimeout(finish, timeoutMs);
      input.on("data", onData);
      input.resume();
      output.write(TERMINAL_PROBE);
    });
  } finally {
    release();
    cooked();
  }
}

/** Ce que possède le plein écran, de l'entrée à la restauration. */
/**
 * Une sélection dans l'invite : ses bornes en UNITÉS de l'éditeur (graphème
 * ou pièce jointe), valables pour une version du tampon — la frappe suivante
 * la rend caduque. La tête est incluse : on sélectionne ce qu'on survole.
 */
class PromptSelection {
  /** Un glisser commencé sur un simple clic : rien ne se copie s'il ne bouge pas. */
  moved = false;
  /** Le bouton est encore enfoncé. */
  dragging = true;

  constructor(
    readonly editor: LineEditor,
    readonly version: number,
    readonly unit: SelectionUnit,
    readonly anchor: number,
    public head: number,
  ) {}

  get from(): number {
    return Math.min(this.anchor, this.head);
  }

  get to(): number {
    return Math.min(Math.max(this.anchor, this.head) + 1, this.editor.length);
  }
}

interface IFullscreenState {
  input: IDevTerminalInput;
  synchronized: boolean;
  readonly tabPalette: ITabPalette | null;
  /** Les symboles de la rangée des chiffres valent un rang (VS Code). */
  readonly usKeyPositions: boolean;
  paint: DevPaint;
  /**
   * `write` a rendu `false` : aucune image ne part avant `drain`. Les
   * changements s'accumulent dans le modèle ; l'image d'après les rend tous.
   */
  awaitingDrain: boolean;
  /** L'unique écouteur `drain`, posé une fois par attente, retiré à la sortie. */
  onDrain: () => void;
  mouse: boolean;
  copy: ((text: string) => Promise<string>) | null;
  /** La sélection à la souris — `null` sans sélection. */
  selection: ISelection | null;
  /** La sélection DANS l'invite — `null` sans sélection. */
  promptSelection: PromptSelection | null;
  /** Le bouton est tenu depuis un `press` dans le journal. */
  selecting: boolean;
  /** La souris a bougé depuis le `press` : un simple clic ne sélectionne rien. */
  dragged: boolean;
  /** Le dernier `press`, pour reconnaître double et triple clic. */
  lastPress: { at: number; row: number; column: number; clicks: number } | null;
  /** Message passager de la barre (résultat d'une copie). */
  notice: string | null;
  noticeTimer: NodeJS.Timeout | null;
  /** Glisser au bord du journal : sens (1 = remonter) et point du bord. */
  edge: { direction: 1 | -1; row: number; column: number } | null;
  edgeTimer: NodeJS.Timeout | null;
  /** Anime le tourniquet de la barre pendant une phase active. */
  spinTimer: NodeJS.Timeout | null;
  /** Ligne du dernier évènement du glisser — le bord haut s'arme à l'ARRIVÉE. */
  dragRow: number;
  /**
   * Les copies, l'une après l'autre : un triple clic suit toujours un double
   * clic qui a déjà copié le mot — en parallèle, le presse-papiers garderait
   * celui qui finit le dernier, et deux OSC 52 partiraient en rafale.
   */
  copying: Promise<void>;
  /** La sélection normalisée, calculée une fois par sélection. */
  range: { of: ISelection; value: ISelectionRange | null } | null;
  onQuit: () => void;
  onData: (chunk: Buffer | string) => void;
  decoder: InputDecoder;
  escapeTimer: NodeJS.Timeout | null;
  /** Instant (`Date.now`) du Ctrl+C qui a demandé l'arrêt, ou 0. */
  quitArmedAt: number;
  frameTimer: NodeJS.Timeout | null;
  lastFrameAt: number;
  /** L'image à l'écran — `null` : tout redessiner. */
  frame: IFrame | null;
  /**
   * L'écran a pu être effacé sans nous : la prochaine image réécrit toutes ses
   * lignes, SANS vider l'écran d'abord — rien ne clignote.
   */
  repaint: boolean;
  /** Instant (`Date.now`) du dernier geste reçu — cf {@link REPAINT_PAUSE_MS}. */
  lastInputAt: number;
  /** Les onglets de la ligne à l'écran, dans son ordre — ce qu'un clic vise. */
  tabViews: readonly DevView[];
  statusBar: StatusBarCache;
  /** La chaîne de foyers, du premier servi au dernier. */
  foci: IInputFocus[];
  /**
   * Le paquet en cours est une RAFALE de flèches identiques : un cran de
   * molette que le terminal a traduit (mode 1007, souris non captée) — une
   * touche, même répétée, arrive une par paquet.
   */
  wheelBurst: boolean;
  /**
   * Ce que le terminal a montré de la souris : `reported` dès qu'un
   * évènement souris arrive ; `refused` quand, capture demandée, la molette
   * arrive traduite en flèches — le terminal ne rapporte pas la souris.
   */
  mouseState: "unknown" | "reported" | "refused";
  releaseGuard: () => void;
  /**
   * Le terminal est PRÊTÉ (`suspend`) : ni image ni clavier, l'ingestion
   * continue. La valeur reprend la main tout de suite — l'arrêt n'attend pas
   * la touche du retour. `null` : le terminal est à nous.
   */
  lent: (() => void) | null;
}

/**
 * Le curseur après le dessin : sur l'invite quand elle existe (visible),
 * masqué sinon.
 */
function cursorSequence(frame: IFrame): string {
  if (frame.cursor === null) return "";
  return `\x1b[${frame.cursor.row + 1};${frame.cursor.column + 1}H\x1b[?25h`;
}

/**
 * Hauteur du journal dans l'image affichée : jusqu'à sa dernière ligne
 * d'origine connue — en dessous, indicateur, invite et barre.
 */
function journalRowsOf(frame: IFrame | null): number {
  const origins = frame?.origins;
  if (origins === undefined) return 0;
  for (let i = origins.length - 1; i >= 0; i--) {
    if (origins[i] !== null) return i + 1;
  }
  return 0;
}

/** Ce qui reste d'un paquet, par couple (canal, flux), pour le suivant. */
interface IEchoState {
  decoder: StringDecoder;
  /** Une séquence de contrôle coupée par la fin du paquet. */
  carry: string;
}

/** Les services Vite : leur onglet (ADR-0013 §11, N4). */
function isVite(channel: string): boolean {
  return channel.startsWith("vite:");
}

/**
 * Le terminal de développement : historique + surface `inline` + barre
 * d'état, sous un seul propriétaire.
 */
export class DevTerminal {
  readonly #stdout: IDevTerminalStream;
  readonly #stderr: IDevTerminalStream;
  readonly #color: boolean;
  readonly #charset: ScreenCharset;
  readonly #mark: readonly string[];
  readonly #project: string | null;
  readonly #version: string | null;
  /** L'historique, un anneau par canal. */
  readonly #history: DevHistory;
  /** Les onglets, dans leur ordre ; le premier (`serveur`) est toujours montré. */
  readonly #views: DevView[];
  /**
   * L'onglet `serveur` : tout canal qu'aucun autre ne retient — serveur,
   * superviseur, autres services portés. Aucun canal ne reste sans onglet.
   */
  readonly #server: DevView;
  /** L'onglet à l'écran. */
  #active: DevView;
  /** Les onglets montrés, rebâtis seulement quand leur ensemble change. */
  #shown: readonly DevView[] = [];
  /** Les bandes ouvertes ; la dernière est à l'écran et reçoit les évènements. */
  readonly #bands: IDevBand[] = [];
  /** La fermeture de l'aide (`?`), `null` quand elle est fermée. */
  #closeHelp: (() => void) | null = null;
  readonly #status: StatusLine;
  /** États d'affichage par couple (canal, flux) — une dizaine de clés au plus. */
  readonly #echo: Record<string, IEchoState> = Object.create(null) as Record<
    string,
    IEchoState
  >;
  #view: IStartupView | null = null;
  #context: IStatusContext | null = null;
  #phase: DevPhase = "booting";
  /** Début de la phase courante — la durée affichée en part. */
  #phaseSince = Date.now();
  /** L'étape de la phase en cours et sa progression (build, démarrage). */
  #step: string | null = null;
  #progress: { done: number; total: number } | null = null;
  /** Un problème qui persiste serveur prêt (build en échec, serveur conservé). */
  #issue: string | null = null;
  /**
   * Les commandes qui attendent la fin du build en cours (`pendingBuild`) :
   * `null` tant qu'aucune n'attend — un `Set`, car une commande interrompue
   * s'en retire seule. La limite d'onglets `run` en borne la taille.
   */
  #buildWaiters: Set<(built: boolean) => void> | null = null;
  /** Le dernier échantillon runtime du serveur — `null` hors serveur prêt. */
  #runtime: IRuntimeSample | null = null;
  #closed = false;
  #surface: DevSurface = "inline";
  /** Tout ce que le plein écran possède — `null` sur la surface `inline`. */
  #full: IFullscreenState | null = null;

  /** L'invite, une fois branchée (`attachPrompt`) — `null` sinon. */
  #prompt: IPromptState | null = null;
  /** Numéro du dernier onglet `run:<n>` ouvert par l'invite. */
  #runSeq = 0;
  /** Numéro de la dernière confirmation demandée (`IConfirmDecision.id`). */
  #confirmSeq = 0;
  /** Le foyer de la bande : l'invite se pose JUSTE APRÈS lui (D9). */
  #bandHandle: IInputFocus | null = null;
  /** Le foyer du panneau (#538, D9) — l'invite se range APRÈS lui. */
  #panelHandle: IInputFocus | null = null;
  /** Le lecteur du manifeste du CLI, posé par `attachPrompt`. */
  #cliManifest: (() => ICliManifest | null) | null = null;
  /** Le menu de la bande `/nodefony` — `null` : pas de bande. */
  #menuSource: (() => IPromptMenu) | null = null;
  /** La bande `/nodefony` ouverte, et sa fermeture. */
  #menu: { readonly band: PromptMenuBand; readonly close: () => void } | null =
    null;
  /** L'éditeur dont la bande a été retirée par Échap, jusqu'à une saisie hors `/`. */
  #menuDismissed: LineEditor | null = null;
  /**
   * Le menu lu à l'entrée sous `/`, gardé tant que la saisie y reste : le
   * manifeste ne se relit pas à chaque frappe.
   */
  #menuData: IPromptMenu | null = null;
  /** Les propositions de Tab ouvertes, et leur fermeture. */
  #completion: {
    readonly band: CompletionBand;
    readonly close: () => void;
  } | null = null;
  /** La recherche Ctrl+R ouverte, et sa fermeture. */
  #search: {
    readonly band: HistorySearchBand;
    readonly close: () => void;
  } | null = null;
  /** Le filtre Ctrl+F ouvert (#1059), et sa fermeture. */
  #filterBand: {
    readonly band: LogFilterBand;
    readonly close: () => void;
  } | null = null;

  /**
   * @param options - flux, rendu de la barre, plafonds de l'historique, et
   *   le plein écran s'il est demandé.
   */
  constructor(options: IDevTerminalOptions) {
    this.#stdout = options.stdout;
    this.#stderr = options.stderr ?? options.stdout;
    this.#color = options.color;
    this.#charset = options.charset;
    this.#mark = options.mark;
    this.#project = options.project ?? null;
    this.#version = options.version ?? null;
    this.#history = new DevHistory(options.history);
    const server = new DevView(
      this.#history,
      "server",
      "serveur",
      (channel) => !this.#claimed(channel),
    );
    this.#server = server;
    this.#views = [server, new DevView(this.#history, "vite", "vite", isVite)];
    this.#active = server;
    // Les DEUX flux sont surveillés : une écriture sur la sortie d'erreur
    // efface aussi la barre avant elle, sinon elle s'y collerait.
    this.#status = new StatusLine(
      this.#stderr === this.#stdout
        ? [this.#stdout]
        : [this.#stdout, this.#stderr],
    );
    if (options.fullscreen) this.#enterFullscreen(options.fullscreen);
  }

  /** L'historique par canal, en lecture. */
  get history(): DevHistory {
    return this.#history;
  }

  /** La surface courante — `inline` après la sortie du plein écran. */
  get surface(): DevSurface {
    return this.#surface;
  }

  /** L'ancre du journal de l'onglet à l'écran, `null` en direct. */
  get anchor(): IScrollAnchor | null {
    return this.#full === null ? null : this.#active.anchor;
  }

  /** L'onglet à l'écran (`server`, `vite`, ou celui d'un onglet ouvert à la volée). */
  get activeView(): string {
    return this.#active.id;
  }

  /** La phase courante du serveur. */
  get phase(): DevPhase {
    return this.#phase;
  }

  /**
   * Verse un paquet d'un canal : inscrit dans l'historique, affiché sur la
   * surface `inline`. Une séquence coupée entre deux paquets attend la suite.
   *
   * @param channel - le canal qui écrit (`server`, `supervisor`,
   *   `vite:<nom>`…) : chacun garde son reste de séquence et sa ligne en
   *   cours, sans quoi la fin coupée de l'un se collerait à la ligne de l'autre.
   * @param stream - sur quel flux.
   * @param chunk - le paquet, octets bruts ou texte.
   */
  ingest(
    channel: string,
    stream: ProcessOutputStream,
    chunk: Buffer | Uint8Array | string,
  ): void {
    if (this.#closed) return;
    const state = this.#echoOf(channel, stream);
    let text =
      state.carry +
      (typeof chunk === "string"
        ? chunk
        : state.decoder.write(
            Buffer.isBuffer(chunk)
              ? chunk
              : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength),
          ));
    state.carry = "";
    const cut = incompleteTail(text);
    if (cut !== -1) {
      state.carry = text.slice(cut);
      text = text.slice(0, cut);
    }
    if (text.length === 0) return;
    text = text.replace(COLUMN_ONE, "\r");
    const target = stream === "err" ? this.#stderr : this.#stdout;
    // Seul le SERVEUR tourne la page (ADR-0030 §D6) : un service porté, une
    // commande lancée, n'effacent pas ce que le développeur est en train de
    // lire — la séquence est retirée, jamais exécutée ni recopiée.
    if (channel !== "server") {
      if (text.includes(CLEAR)) text = text.replaceAll(CLEAR, "");
      this.#show(channel, stream, target, text);
      return;
    }
    let start = 0;
    let clear = text.indexOf(CLEAR);
    while (clear !== -1) {
      this.#show(channel, stream, target, text.slice(start, clear));
      this.clear();
      start = clear + CLEAR.length;
      clear = text.indexOf(CLEAR, start);
    }
    this.#show(channel, stream, target, text.slice(start));
  }

  /**
   * Un canal se tait (le serveur s'est arrêté) : sa ligne en cours entre
   * dans l'historique, et ce qu'il retenait est oublié — le prochain
   * serveur repart d'un décodeur neuf.
   *
   * @param channel - le canal qui s'arrête.
   */
  flush(channel: string): void {
    this.#history.flush(channel);
    // Clés exactes : un préfixe `vite:` effacerait aussi `vite:admin`.
    Reflect.deleteProperty(this.#echo, channelKey(channel, "out"));
    Reflect.deleteProperty(this.#echo, channelKey(channel, "err"));
  }

  /**
   * Le bilan du serveur et la phase. La barre ne s'affiche que serveur prêt,
   * avec un bilan : pendant un build ou un redémarrage, elle n'aurait rien de
   * vrai à dire, et le rendu de #533 n'en montrait pas.
   *
   * @param view - le bilan, ou `null` (le serveur n'a rien dit).
   * @param context - projet, heure, rechargements, ou `null`.
   * @param phase - où en est le serveur.
   */
  setStatus(
    view: IStartupView | null,
    context: IStatusContext | null,
    phase: DevPhase,
  ): void {
    this.#view = view;
    this.#context = context;
    this.setPhase(phase);
  }

  /**
   * Change la phase en gardant le dernier bilan.
   *
   * Quitter `building` libère les commandes qui attendaient la fin du build :
   * elles partent, sauf si le superviseur dit que le build a échoué.
   *
   * @param phase - où en est le serveur.
   * @param end - en quittant `building` : `{ buildFailed: true }` quand le
   *   build a échoué — les commandes en attente ne partent pas.
   */
  setPhase(phase: DevPhase, end?: { readonly buildFailed: boolean }): void {
    if (phase !== this.#phase) {
      if (this.#phase === "building") {
        this.#settleBuild(end?.buildFailed !== true);
      }
      this.#phaseSince = Date.now();
      this.#step = null;
      this.#progress = null;
      // Les mesures d'un serveur qui s'arrête ne disent plus rien de vrai.
      if (phase !== "ready") this.#runtime = null;
    }
    this.#phase = phase;
    this.#syncSpinner();
    this.#renderStatus();
  }

  /**
   * L'étape en cours de la phase — ce que la partie centrale de la barre
   * dit, avec sa progression quand elle est connue (étapes du noyau, bundles
   * Vite). Remise à zéro par un changement de phase.
   *
   * @param step - le libellé, ou `null` pour l'effacer.
   * @param progress - unités faites sur le total, si on le sait.
   */
  setActivity(
    step: string | null,
    progress?: { done: number; total: number },
  ): void {
    this.#step = step;
    this.#progress = progress ?? null;
    if (this.#full) this.#scheduleFrame();
  }

  /**
   * Le dernier échantillon runtime du serveur prêt (mémoire, CPU, boucle) —
   * la barre du plein écran le montre ; la surface `inline` l'ignore, pour ne
   * pas réécrire ses dernières lignes toutes les deux secondes.
   *
   * @param sample - l'échantillon.
   */
  setRuntime(sample: IRuntimeSample): void {
    if (this.#phase !== "ready") return;
    this.#runtime = sample;
    if (this.#full) this.#scheduleFrame();
  }

  /**
   * Un problème qui PERSISTE serveur prêt — un build en échec, le serveur
   * précédent conservé : la ligne d'état le dit au lieu de « prêt ».
   *
   * @param issue - le message, ou `null` quand il est levé.
   */
  setIssue(issue: string | null): void {
    if (issue === this.#issue) return;
    this.#issue = issue;
    this.#renderStatus();
  }

  /**
   * Le build en cours, pour une commande qui ne doit pas partir pendant qu'il
   * réécrit le `dist` (cf `IPromptIO.pendingBuild`). `null` hors de la phase
   * `building` : rien n'est alloué, rien n'est attendu.
   *
   * @param signal - l'interruption de la commande : elle se retire de
   *   l'attente, et son écouteur est retiré à toute issue.
   * @returns la promesse de l'issue du build, ou `null`.
   */
  #pendingBuild(signal: AbortSignal): Promise<boolean> | null {
    if (this.#phase !== "building" || this.#closed) return null;
    if (signal.aborted) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const settle = (built: boolean): void => {
        signal.removeEventListener("abort", onAbort);
        this.#buildWaiters?.delete(settle);
        resolve(built);
      };
      const onAbort = (): void => settle(false);
      signal.addEventListener("abort", onAbort, { once: true });
      (this.#buildWaiters ??= new Set()).add(settle);
    });
  }

  /**
   * Libère les commandes qui attendaient le build : `built` dit si elles
   * partent. L'ensemble est détaché AVANT de les prévenir — aucune ne le
   * modifie pendant qu'on le parcourt.
   *
   * @param built - le build a réussi.
   */
  #settleBuild(built: boolean): void {
    const waiters = this.#buildWaiters;
    if (waiters === null) return;
    this.#buildWaiters = null;
    for (const settle of waiters) settle(built);
  }

  /**
   * Le tourniquet de la barre n'anime que pendant une phase ACTIVE, en plein
   * écran : une image toutes les 80 ms, aucun minuteur serveur prêt.
   */
  #syncSpinner(): void {
    const full = this.#full;
    if (!full) return;
    // Une action en cours anime aussi : son onglet et sa ligne de règle
    // disent qu'elle travaille — le démarrage d'un kernel est muet.
    // Terminal prêté : aucune image ne part, le tourniquet n'a rien à animer.
    const busy =
      full.lent === null &&
      (this.#phase === "building" ||
        this.#phase === "booting" ||
        this.#phase === "restarting" ||
        this.#views.some((view) => view.running !== null));
    if (busy && full.spinTimer === null) {
      full.spinTimer = setInterval(
        () => this.#scheduleFrame(),
        SPIN_INTERVAL_MS,
      );
      full.spinTimer.unref();
    } else if (!busy && full.spinTimer !== null) {
      clearInterval(full.spinTimer);
      full.spinTimer = null;
    }
  }

  /**
   * Le terminal a changé de taille : la barre est recomposée ; en plein
   * écran, l'image entière est redessinée (hauteurs repliées invalidées par
   * la nouvelle largeur), la fenêtre restant ancrée sur la même entrée.
   */
  resize(): void {
    if (this.#full) {
      this.#full.frame = null;
      this.#scheduleFrame();
      return;
    }
    this.#renderStatus();
  }

  /**
   * Réécrit l'image entière à la prochaine occasion, sans vider l'écran : le
   * terminal a pu effacer ce que le dessin par différence croit affiché.
   * Hors plein écran : sans effet.
   */
  repaint(): void {
    if (!this.#full) return;
    this.#full.repaint = true;
    this.#scheduleFrame();
  }

  /**
   * Le sens de `ESC[2J` : sur la surface `inline`, l'écran visible est remis
   * à zéro (l'historique du terminal reste) — la page propre de #533. En
   * plein écran, le direct ne montre plus rien d'antérieur ; remonter le
   * journal le retrouve.
   */
  clear(): void {
    if (this.#closed) return;
    if (this.#full) {
      // La page propre est celle de l'onglet qui montre le serveur.
      for (const view of this.#views) {
        if (view.match("server")) view.floorSeq = view.transcript.lastSeq;
      }
      this.#scheduleFrame();
      return;
    }
    this.#stdout.write(CLEAR_SCREEN);
  }

  /**
   * Insère un foyer EN TÊTE de la chaîne : il voit les touches avant la
   * bande, l'invite, le défilement et l'arrêt. L'invite, elle, passe par
   * {@link DevTerminal.attachPrompt}, qui la pose après la bande.
   *
   * @param focus - le foyer.
   * @returns son retrait.
   */
  addFocus(focus: IInputFocus): () => void {
    const full = this.#full;
    if (!full) return () => {};
    full.foci.unshift(focus);
    return () => {
      const index = full.foci.indexOf(focus);
      if (index !== -1) full.foci.splice(index, 1);
    };
  }

  /**
   * Branche l'invite (#538) : un éditeur par onglet, l'historique du projet,
   * et les actions qu'Entrée lance. Son foyer passe APRÈS celui de la bande
   * (une bande ouverte garde le clavier, D9) et avant le défilement ; la
   * barre se resserre sous elle. Sans plein écran : rien — aucun clavier
   * n'est lu en surface `inline`.
   *
   * @param options - racine du projet et actions.
   * @returns son retrait.
   */
  attachPrompt(options: IDevPromptOptions): () => void {
    const full = this.#full;
    if (!full || this.#prompt !== null) return () => {};
    const state: IPromptState = {
      history: new PromptHistoryFile(options.root, (error) =>
        this.#notify(
          full,
          `historique de l'invite non écrit : ${error instanceof Error ? error.message : String(error)}`,
        ),
      ),
      actions: options.actions,
      editors: new Map(),
      render: {
        sigil: this.#charset === "ascii" ? "> " : "❯ ",
        // Rien d’écrit sous le curseur : l’invite vide ne montre que lui.
        placeholder: "",
        color: this.#color,
      },
      mark: brandMiniMark(this.#charset, this.#color),
      loading: false,
      suggestionOf: null,
      suggestionVersion: -1,
      suggestion: "",
      frameSource: null,
      frame: null,
      frameWidth: -1,
      focused: true,
      frameFocused: true,
    };
    this.#prompt = state;
    this.#cliManifest = options.cliManifest ?? null;
    this.#menuSource = options.menu ?? null;
    const focus = this.#promptFocus(full, state);
    // Après la bande ET le panneau : une bande ouverte garde le clavier
    // (D9), et le panneau de l'onglet affiché prend ses touches avant elle.
    const before = this.#panelHandle ?? this.#bandHandle;
    const at = before === null ? -1 : full.foci.indexOf(before);
    full.foci.splice(at + 1, 0, focus);
    this.#scheduleFrame();
    return () => {
      if (this.#prompt !== state) return;
      for (const view of this.#views) view.running?.abort();
      this.#prompt = null;
      this.#cliManifest = null;
      this.#menuSource = null;
      this.#menu?.close();
      this.#menu = null;
      this.#menuDismissed = null;
      this.#menuData = null;
      this.#search?.close();
      this.#search = null;
      this.#filterBand?.close();
      this.#filterBand = null;
      this.#completion?.close();
      this.#completion = null;
      const index = full.foci.indexOf(focus);
      if (index !== -1) full.foci.splice(index, 1);
      this.#scheduleFrame();
    };
  }

  /**
   * La fin des écritures de l'historique de l'invite — à attendre avant de
   * quitter.
   *
   * @returns la promesse de la dernière écriture.
   */
  flushPrompt(): Promise<void> {
    return this.#prompt?.history.flush() ?? Promise.resolve();
  }

  /**
   * Vide l'onglet AFFICHÉ (le verbe `clear`) : le direct ne montre plus rien
   * d'antérieur ; remonter le journal le retrouve, comme après `ESC[2J`.
   */
  clearView(): void {
    if (this.#closed || !this.#full) return;
    this.#active.floorSeq = this.#active.transcript.lastSeq;
    this.#scheduleFrame();
  }

  /**
   * Ferme l'onglet AFFICHÉ (le verbe `close`) s'il est de ceux qui se
   * referment — une commande lancée depuis l'invite, un panneau — et rend
   * l'onglet `serveur`. Une commande qui tourne encore n'arrive pas ici :
   * l'invite refuse toute saisie dans son onglet tant qu'elle vit.
   *
   * @returns `false` si l'onglet affiché ne se ferme pas (`serveur`, un
   *   journal), ou hors plein écran.
   */
  closeView(): boolean {
    if (this.#closed || !this.#full) return false;
    const view = this.#active;
    if (view.kind === "log") return false;
    this.#removeView(view);
    return true;
  }

  /**
   * Ouvre un panneau à rubriques dans un onglet à la volée (#538, D9) et le
   * montre. Déjà ouvert sous ce même identifiant : son contenu est remplacé
   * — `/status` relancé montre l'état du moment — et la rubrique affichée
   * est gardée si elle existe encore. Échap le referme. Sans plein écran :
   * rien, aucun clavier n'est lu en surface `inline`.
   *
   * @param spec - identifiant, libellé et rubriques.
   */
  openPanel(spec: IPanelSpec): void {
    const full = this.#full;
    if (!full) return;
    const cursor = new PanelCursor(spec, {
      color: this.#color,
      charset: this.#charset,
    });
    let view = this.#views.find((candidate) => candidate.id === spec.id);
    if (view === undefined) {
      // Aucun canal : l'onglet ne montre que son panneau.
      view = new DevView(
        this.#history,
        spec.id,
        spec.label,
        noChannel,
        true,
        "panel",
      );
      this.#views.push(view);
    } else if (view.kind === "panel") {
      if (view.panel !== null) {
        cursor.page = Math.min(view.panel.page, spec.pages.length - 1);
      }
    } else {
      throw new Error(`onglet déjà ouvert sans panneau : ${spec.id}`);
    }
    view.panel = cursor;
    this.#selectView(full, view);
    this.#scheduleFrame();
  }

  /**
   * Ouvre l'aide (`/help`, F1). Invite branchée : l'aide COMPLÈTE en
   * panneau à rubriques — l'invite, ses gestes, puis le CLI ; sinon la bande
   * des gestes. `?` sur une invite vide garde la bande, l'aide-mémoire.
   */
  showHelp(): void {
    const full = this.#full;
    if (!full) return;
    if (this.#prompt === null) {
      this.#openHelp(full);
      return;
    }
    this.openPanel(
      buildHelpPanel({
        gestures: screenGestures({
          charset: this.#charset,
          mouse: full.mouse,
          prompt: true,
        }),
        manifest: this.#cliManifest?.() ?? null,
      }),
    );
  }

  /**
   * Ouvre un onglet à la volée — un sous-agent, une commande (ADR-0013 §11,
   * N8). Il montre les canaux qu'il retient, que l'onglet `serveur` lui
   * cède, et paraît dès son ouverture, même vide.
   *
   * @param spec - identifiant, libellé, canaux.
   * @returns sa poignée : `finish` marque l'issue (✓ / ✗), `close` le
   *   referme et libère l'historique de ses canaux. Un producteur qui écrit
   *   encore après la fermeture rouvre son canal, dans l'onglet `serveur`.
   * @throws Si l'identifiant est déjà pris.
   */
  addView(spec: IDevViewSpec): IDevViewHandle {
    return this.#openView(spec).handle;
  }

  /** {@link DevTerminal.addView}, l'onglet compris — l'invite le garde. */
  #openView(spec: IDevViewSpec): { view: DevView; handle: IDevViewHandle } {
    if (this.#views.some((view) => view.id === spec.id)) {
      throw new Error(`onglet déjà ouvert : ${spec.id}`);
    }
    const only = spec.channels ?? spec.id;
    // Un filtre garde aussi le canal à son nom : celui où écrit la poignée.
    const channel = typeof only === "string" ? only : spec.id;
    const view = new DevView(
      this.#history,
      spec.id,
      spec.title,
      typeof only === "string"
        ? (candidate) => candidate === only
        : (candidate) => candidate === channel || only(candidate),
      true,
      spec.kind ?? "log",
    );
    this.#views.push(view);
    this.#server.transcript.refresh();
    this.#scheduleFrame();
    let closed = false;
    const handle: IDevViewHandle = {
      channel,
      write: (text, stream = "out") => {
        if (!closed) this.ingest(channel, stream, text);
      },
      finish: (outcome) => {
        if (closed) return;
        view.outcome = outcome;
        this.#scheduleFrame();
      },
      close: () => {
        if (closed) return;
        closed = true;
        this.#removeView(view);
      },
    };
    return { view, handle };
  }

  /**
   * Fait traverser la chaîne de foyers à un évènement — atteignable hors
   * clavier : une entrée venue d'ailleurs y entre sans rien rouvrir.
   *
   * @param event - l'évènement décodé.
   * @returns `true` si un foyer l'a consommé.
   */
  dispatch(event: InputEvent): boolean {
    const full = this.#full;
    if (!full) return false;
    // Ctrl+L redessine, quel que soit le foyer : question, panneau, bande.
    if (
      event.kind === "key" &&
      event.ctrl &&
      !event.alt &&
      !event.shift &&
      event.key === "l"
    ) {
      this.repaint();
      return true;
    }
    for (const focus of full.foci) {
      if (focus.handle(event)) return true;
    }
    return false;
  }

  /**
   * Quitte le plein écran : le terminal est rendu (écran d'avant, mode cuit,
   * défilement alterné et collage coupés, curseur visible), puis les dernières lignes du
   * journal y sont recopiées — l'erreur lue avant Ctrl+C reste dans
   * l'historique du shell. La suite s'affiche en `inline`. Idempotent.
   */
  leaveFullscreen(): void {
    const full = this.#full;
    if (!full) return;
    // L'arrêt emporte les commandes de l'invite : chefs de leur groupe, elles
    // survivraient au superviseur — et celle qui tient le terminal prêté le
    // disputerait au shell. `SIGTERM` part ici, synchrone.
    for (const view of this.#views) view.running?.abort();
    full.releaseGuard();
    const size = this.#size();
    const live = { ...this.#model(full), anchor: null };
    const journal = renderFrame(live, size).lines.slice(
      0,
      frameJournalRows(live, size),
    );
    this.#restoreTerminal(full);
    // Le remplissage n'est pas du journal : ni en tête (remonté), ni en fin
    // (page en direct alignée en haut) il ne part dans l'historique du shell.
    while (journal.length > 0 && journal[0] === "") journal.shift();
    while (journal.length > 0 && journal.at(-1) === "") journal.pop();
    if (journal.length > 0) this.#stdout.write(`${journal.join("\n")}\n`);
    this.#renderStatus();
  }

  /**
   * Écrit une séquence brute sur le terminal — en plein écran SEULEMENT :
   * hors de lui, la barre `inline` intercepte les écritures, et une séquence
   * sans fin de ligne l'effacerait jusqu'au prochain `\n`. Sert l'OSC 52 du
   * presse-papiers.
   *
   * @param sequence - la séquence, déjà formée.
   * @returns `false` si le plein écran est quitté ou le terminal prêté (rien
   *   n'est écrit).
   */
  writeRaw(sequence: string): boolean {
    // Absent (`undefined`) ou prêté : rien n'est écrit.
    if (this.#full?.lent !== null) return false;
    this.#stdout.write(sequence);
    return true;
  }

  /**
   * Les entrées postérieures à `seq` — cf `DevTranscript.since`.
   *
   * @param seq - le dernier numéro déjà lu.
   * @param limit - nombre maximal d'entrées.
   * @returns une copie bornée.
   */
  since(seq: number, limit?: number): ITranscriptEntry[] {
    return this.#history.since(seq, limit);
  }

  /**
   * Rend le terminal : la barre est retirée, les flux retrouvent leur
   * `write`. Idempotent — appelé à l'arrêt puis à `exit`, en filet.
   */
  close(): void {
    if (this.#closed) return;
    this.leaveFullscreen();
    this.#closed = true;
    this.#settleBuild(false);
    this.#history.flush();
    this.#status.release();
  }

  /** Inscrit et affiche un segment sans `ESC[2J`. */
  #show(
    channel: string,
    stream: ProcessOutputStream,
    target: IDevTerminalStream,
    segment: string,
  ): void {
    if (segment.length === 0) return;
    this.#history.ingest(channel, stream, segment);
    if (this.#full) {
      // Une erreur dans un onglet caché : son compteur passe au rouge.
      if (stream === "err") {
        for (const view of this.#views) {
          if (view !== this.#active && view.match(channel)) view.alert = true;
        }
      }
      this.#scheduleFrame();
      return;
    }
    const safe = sanitizeTerminalText(segment);
    if (safe.length > 0) target.write(safe);
  }

  /** Dessine ou retire la barre selon la phase. */
  #renderStatus(): void {
    if (this.#closed) return;
    if (this.#full) {
      this.#scheduleFrame();
      return;
    }
    if (
      this.#phase !== "ready" ||
      this.#view === null ||
      this.#context === null
    ) {
      this.#status.hide();
      return;
    }
    this.#status.show(
      renderStatusBar(
        this.#view,
        this.#context,
        {
          color: this.#color,
          columns: this.#stdout.columns,
          rows: this.#stdout.rows,
          charset: this.#charset,
        },
        this.#mark,
      ),
    );
  }

  /**
   * Passe en plein écran : séquences d'entrée, clavier en mode brut, garde
   * de restauration posée AVANT tout dessin — un terminal dans cet état doit
   * être rendu sur tous les chemins de sortie.
   */
  #enterFullscreen(options: IDevFullscreenOptions): void {
    const full: IFullscreenState = {
      input: options.input,
      synchronized: options.synchronized,
      tabPalette: options.tabPalette ?? null,
      usKeyPositions: options.usKeyPositions === true,
      paint: options.paint ?? "scroll",
      awaitingDrain: false,
      onDrain: () => {
        full.awaitingDrain = false;
        // Fermé entre-temps : `#scheduleFrame` ne trouve plus de plein écran.
        this.#scheduleFrame();
      },
      mouse: options.mouse === true,
      copy: options.copy ?? null,
      selection: null,
      promptSelection: null,
      selecting: false,
      dragged: false,
      lastPress: null,
      edge: null,
      edgeTimer: null,
      spinTimer: null,
      dragRow: 0,
      copying: Promise.resolve(),
      range: null,
      notice: null,
      noticeTimer: null,
      onQuit: options.onQuit,
      onData: (chunk) => this.#onInput(chunk),
      decoder: new InputDecoder(),
      escapeTimer: null,
      quitArmedAt: 0,
      frameTimer: null,
      lastFrameAt: 0,
      frame: null,
      repaint: false,
      lastInputAt: Date.now(),
      tabViews: [],
      statusBar: new StatusBarCache(),
      foci: [],
      wheelBurst: false,
      mouseState: "unknown",
      releaseGuard: () => {},
      lent: null,
    };
    if (full.mouse) full.foci.push(this.#mouseFocus(full));
    full.foci.push(this.#scrollFocus(full), this.#globalFocus(full));
    const band = this.#bandFocus(full);
    this.#bandHandle = band;
    const panel = this.#panelFocus();
    this.#panelHandle = panel;
    full.foci.unshift(band, panel, this.#finishedRunFocus());
    this.#full = full;
    this.#surface = "fullscreen";
    full.releaseGuard = guardTerminal(() => this.#restoreTerminal(full));
    this.#stdout.write(
      full.mouse ? ENTER_FULLSCREEN + MOUSE_CAPTURE : ENTER_FULLSCREEN,
    );
    full.input.setRawMode?.(true);
    full.input.on("data", full.onData);
    full.input.resume();
    this.#syncSpinner();
    this.#scheduleFrame();
  }

  /**
   * Le terminal est-il prêté à un programme interactif (`suspend`) ? Le
   * superviseur absorbe alors le Ctrl+C du terminal : il est pour le programme.
   */
  get lent(): boolean {
    return (this.#full?.lent ?? null) !== null;
  }

  /**
   * Prête le terminal à `task` — un programme qui en hérite (`/term vim`) —
   * puis le reprend (ADR-0013 §5). Le plein écran est quitté : mode cuit,
   * écran d'avant, souris et collage coupés, clavier rendu, garde de
   * restauration retirée (c'est au programme de tenir le terminal). Le rendu
   * s'arrête, l'ingestion continue — bornée par l'historique. `task` finie, une
   * ligne demande une touche : sans elle, la dernière sortie du programme (une
   * erreur, un résumé) disparaîtrait avec l'écran d'avant. La touche ne va
   * nulle part ailleurs ; le plein écran revient, redessiné en entier.
   *
   * Hors plein écran, ou déjà prêté : `task` tourne telle quelle. L'arrêt
   * pendant le prêt (`leaveFullscreen`) n'attend pas la touche.
   *
   * L'écran d'avant garde ce qu'on y écrit : un en-tête y nomme le programme
   * prêté, et la ligne de la touche s'en efface au retour. Restée, elle
   * s'affichait au prêt SUIVANT, programme en marche — la touche partait
   * alors au programme, et l'on croyait l'écran figé (#1007).
   *
   * @param task - le programme, lancé pendant le prêt.
   * @param title - ce qui est prêté, tel que l'en-tête le nomme (la ligne
   *   tapée, secrets masqués) ; absent, l'en-tête dit « terminal prêté ».
   * @returns ce que rend `task`.
   */
  async suspend<T>(task: () => Promise<T>, title?: string): Promise<T> {
    const full = this.#full;
    // Hors plein écran (`undefined`) ou déjà prêté.
    if (full?.lent !== null) return task();
    this.#lend(full, title);
    try {
      return await task();
    } finally {
      await this.#awaitReturn(full);
      this.#reclaim(full);
    }
  }

  /**
   * Rend le terminal au programme : l'inverse de `#enterFullscreen`, état
   * gardé. Une ligne d'en-tête, sur l'écran d'avant, dit ce qui le tient.
   */
  #lend(full: IFullscreenState, title?: string): void {
    full.lent = () => {};
    if (full.frameTimer) clearTimeout(full.frameTimer);
    full.frameTimer = null;
    if (full.escapeTimer) clearTimeout(full.escapeTimer);
    full.escapeTimer = null;
    this.#syncSpinner();
    // Le programme tient le terminal : notre garde le remettrait en plein
    // écran sous lui, et compterait le Ctrl+C qui lui est destiné.
    full.releaseGuard();
    full.releaseGuard = () => {};
    full.input.removeListener("data", full.onData);
    full.input.setRawMode?.(false);
    full.input.pause();
    const ascii = this.#charset === "ascii";
    const text =
      `${ascii ? "--" : "──"} ${title ?? "terminal prêté"}` +
      `${ascii ? " - " : " · "}retour à nodefony à la fin du programme`;
    this.#stdout.write(
      `${LEAVE_FULLSCREEN}${this.#color ? `\x1b[2m${text}\x1b[22m` : text}\n`,
    );
  }

  /**
   * Le programme fini : une ligne, puis la première touche — en mode brut, le
   * temps de la lire. L'arrêt (`#restoreTerminal`) la devance.
   */
  #awaitReturn(full: IFullscreenState): Promise<void> {
    if (this.#full !== full) return Promise.resolve();
    const ascii = this.#charset === "ascii";
    const text = `${ascii ? "--" : "──"} une touche pour revenir à nodefony`;
    this.#stdout.write(`\n${this.#color ? `\x1b[2m${text}\x1b[22m` : text}`);
    return new Promise<void>((resolve) => {
      const done = (): void => {
        full.input.removeListener("data", done);
        // La ligne n'a plus rien à dire : restée sur l'écran d'avant, elle
        // reparaîtrait au prêt suivant, programme en marche.
        this.#stdout.write("\r\x1b[2K");
        full.lent = () => {};
        resolve();
      };
      full.lent = done;
      full.input.setRawMode?.(true);
      full.input.on("data", done);
      full.input.resume();
    });
  }

  /** Reprend le terminal : plein écran, clavier, garde, image entière. */
  #reclaim(full: IFullscreenState): void {
    if (this.#full !== full) return;
    full.lent = null;
    // Une séquence à moitié reçue avant le prêt ne se recolle pas à la suite.
    full.decoder = new InputDecoder();
    full.releaseGuard = guardTerminal(() => this.#restoreTerminal(full));
    this.#stdout.write(
      full.mouse ? ENTER_FULLSCREEN + MOUSE_CAPTURE : ENTER_FULLSCREEN,
    );
    full.input.setRawMode?.(true);
    full.input.on("data", full.onData);
    full.input.resume();
    // La taille a pu changer pendant le prêt : tout se recompose.
    full.frame = null;
    this.#syncSpinner();
    this.#scheduleFrame();
  }

  /** Rend le terminal — idempotent, appelé par l'arrêt OU par la garde. */
  #restoreTerminal(full: IFullscreenState): void {
    if (this.#full !== full) return;
    this.#full = null;
    this.#surface = "inline";
    // Prêté : l'écran d'avant est déjà là, le programme le tient — on
    // n'attend plus la touche du retour, on ne quitte pas un plein écran
    // qu'on n'occupe plus.
    const lent = full.lent;
    full.lent = null;
    lent?.();
    if (full.frameTimer) clearTimeout(full.frameTimer);
    if (full.escapeTimer) clearTimeout(full.escapeTimer);
    if (full.noticeTimer) clearTimeout(full.noticeTimer);
    if (full.edgeTimer) clearInterval(full.edgeTimer);
    if (full.spinTimer) clearInterval(full.spinTimer);
    if (full.awaitingDrain) {
      full.awaitingDrain = false;
      this.#stdout.removeListener?.("drain", full.onDrain);
    }
    full.input.removeListener("data", full.onData);
    full.input.setRawMode?.(false);
    full.input.pause();
    if (lent === null) this.#stdout.write(LEAVE_FULLSCREEN);
  }

  /**
   * CONSTATE si le terminal rapporte la souris (une capacité ne se déduit
   * pas) : capture demandée mais molette reçue en flèches — un réglage du
   * terminal l'a refusée (iTerm2 : « Enable mouse reporting »). Dit une fois,
   * pour qu'un clic d'onglet sans effet ait son explication.
   */
  #observeMouse(full: IFullscreenState, events: readonly InputEvent[]): void {
    if (full.mouseState !== "unknown" || !full.mouse) return;
    for (const event of events) {
      if (event.kind === "mouse" || event.kind === "wheel") {
        full.mouseState = "reported";
        return;
      }
    }
    if (!full.wheelBurst) return;
    full.mouseState = "refused";
    this.#notify(
      full,
      "le terminal ne rapporte pas la souris : clic d'onglet indisponible — Alt+1…9 (iTerm2 : Profiles › Terminal › Enable mouse reporting)",
    );
  }

  /** Octets du clavier → évènements → chaîne de foyers. */
  #onInput(chunk: Buffer | string): void {
    const full = this.#full;
    if (!full) return;
    if (full.escapeTimer) {
      clearTimeout(full.escapeTimer);
      full.escapeTimer = null;
    }
    const events = full.decoder.feed(chunk);
    full.wheelBurst = isArrowBurst(events);
    this.#observeMouse(full, events);
    // Le premier geste après une pause répare un écran effacé sans nous.
    const now = Date.now();
    if (now - full.lastInputAt >= REPAINT_PAUSE_MS) this.repaint();
    full.lastInputAt = now;
    for (const event of events) this.dispatch(event);
    full.wheelBurst = false;
    // Un Échap seul est indiscernable d'un début de séquence : il attend un
    // court instant sans octet avant d'être rendu.
    if (full.decoder.pending) {
      full.escapeTimer = setTimeout(() => {
        full.escapeTimer = null;
        for (const event of full.decoder.flush()) this.dispatch(event);
      }, ESCAPE_TIMEOUT_MS);
    }
  }

  /**
   * Foyer de la souris captée : enfoncer le bouton gauche dans le journal
   * pose l'ancre, glisser étend, relâcher copie. Double clic = mot, triple
   * = ligne. Un simple clic efface la sélection sans rien copier ; Échap
   * l'efface aussi. Hors du journal, un clic sur une zone (une adresse de la
   * barre) la copie — cf {@link #clickZone}. Les autres boutons sont avalés :
   * la souris est à nous.
   */
  #mouseFocus(full: IFullscreenState): IInputFocus {
    return {
      handle: (event) => {
        if (event.kind === "key") {
          if (event.key !== "escape") return false;
          if (this.#livePromptSelection(full) !== null) {
            full.promptSelection = null;
            this.#scheduleFrame();
            return true;
          }
          if (full.selection === null) return false;
          this.#setSelection(full, null);
          return true;
        }
        if (event.kind !== "mouse") return false;
        if (event.button !== 0) return true;
        if (event.action === "press") {
          const tab = this.#tabAt(full, event.row, event.column);
          if (tab !== null) {
            this.#selectView(full, tab);
            return true;
          }
          // Un clic hors du journal (barre, indicateur) ne vise aucune ligne.
          const point = this.#pointAt(full, event.row, event.column, true);
          const now = Date.now();
          const last = full.lastPress;
          const clicks =
            last !== null &&
            now - last.at < MULTI_CLICK_MS &&
            last.row === event.row &&
            last.column === event.column
              ? (last.clicks % 3) + 1
              : 1;
          full.lastPress = {
            at: now,
            row: event.row,
            column: event.column,
            clicks,
          };
          if (this.#pressPrompt(full, event.row, event.column, clicks)) {
            return true;
          }
          if (full.promptSelection !== null) {
            full.promptSelection = null;
            this.#scheduleFrame();
          }
          full.selecting = point !== null;
          full.dragged = false;
          full.dragRow = event.row;
          if (point === null && clicks === 1) {
            this.#clickZone(full, event.row, event.column);
          }
          this.#setSelection(
            full,
            point === null
              ? null
              : {
                  anchor: point,
                  head: point,
                  unit: CLICK_UNITS[clicks - 1] ?? "char",
                },
          );
          return true;
        }
        const marked = full.promptSelection;
        if (marked?.dragging === true) {
          if (event.action === "drag") {
            this.#dragPrompt(full, marked, event.row, event.column);
          } else if (event.action === "release") {
            marked.dragging = false;
            this.#finishPromptSelection(full, marked);
          }
          return true;
        }
        if (!full.selecting || full.selection === null) return true;
        if (event.action === "drag") {
          this.#followEdge(full, event.row, event.column);
          const head = this.#pointAt(full, event.row, event.column);
          if (head !== null) {
            full.dragged = true;
            this.#setSelection(full, { ...full.selection, head });
          }
          return true;
        }
        if (event.action === "release") {
          full.selecting = false;
          this.#stopEdge(full);
          this.#finishSelection(full);
        }
        return true;
      },
    };
  }

  /**
   * La ligne SAISIE de l'invite sous une ligne de l'écran (depuis 1), comptée
   * dans les lignes rendues de l'éditeur — `null` hors de la saisie.
   */
  #promptLineAt(full: IFullscreenState, row: number): number | null {
    const top = full.frame?.promptRow ?? -1;
    const shown = this.#prompt?.frame ?? null;
    // Une question à l'écran n'est pas la saisie : rien à y sélectionner.
    if (top < 0 || shown === null || this.#shownQuestion() !== null) {
      return null;
    }
    const line = row - 1 - top;
    return line >= 0 && line < shown.lines.length - 1 ? line : null;
  }

  /**
   * Un clic dans la saisie de l'invite : il pose la sélection de l'éditeur
   * affiché — un caractère, un mot (double clic, la règle du journal), la
   * saisie entière (triple). `false` : le clic n'y était pas.
   */
  #pressPrompt(
    full: IFullscreenState,
    row: number,
    column: number,
    clicks: number,
  ): boolean {
    const state = this.#prompt;
    const line = this.#promptLineAt(full, row);
    if (state === null || line === null) return false;
    this.#setSelection(full, null);
    const editor = this.#editorOf(state);
    full.promptSelection = null;
    if (editor.length > 0) {
      const at = Math.max(0, column - 1);
      let anchor = editor.indexAt(line, at);
      let head = anchor;
      if (clicks === 3) {
        anchor = 0;
        head = editor.length - 1;
      } else if (clicks === 2) {
        const [start, end] = wordBounds(state.frame?.lines[line + 1] ?? "", at);
        if (end > start) {
          anchor = editor.indexAt(line, start);
          head = editor.indexAt(line, end - 1);
        }
      }
      full.promptSelection = new PromptSelection(
        editor,
        editor.version,
        CLICK_UNITS[clicks - 1] ?? "char",
        anchor,
        head,
      );
    }
    this.#scheduleFrame();
    return true;
  }

  /** Glisser dans l'invite : la tête suit, bornée à la saisie. */
  #dragPrompt(
    full: IFullscreenState,
    marked: PromptSelection,
    row: number,
    column: number,
  ): void {
    const shown = this.#prompt?.frame ?? null;
    const top = full.frame?.promptRow ?? -1;
    if (shown === null || top < 0) return;
    const last = shown.lines.length - 2;
    const line = row - 1 - top;
    const head =
      line < 0
        ? 0
        : line > last
          ? marked.editor.length - 1
          : marked.editor.indexAt(line, Math.max(0, column - 1));
    marked.head = Math.min(head, marked.editor.length - 1);
    marked.moved = true;
    this.#scheduleFrame();
  }

  /**
   * Relâché dans l'invite : un simple clic ne laisse rien ; une vraie
   * sélection reste surlignée et part au presse-papiers — le texte saisi,
   * une pièce jointe par son contenu.
   */
  #finishPromptSelection(
    full: IFullscreenState,
    marked: PromptSelection,
  ): void {
    if (this.#livePromptSelection(full) !== marked) return;
    if (marked.unit === "char" && !marked.moved) {
      full.promptSelection = null;
      this.#scheduleFrame();
      return;
    }
    const text = marked.editor.textOf(marked.from, marked.to);
    if (text.length > 0) this.#copyText(full, text);
  }

  /**
   * La sélection de l'invite si elle vaut encore — même éditeur, même
   * version du tampon ; caduque, elle est retirée.
   */
  #livePromptSelection(full: IFullscreenState): PromptSelection | null {
    const marked = full.promptSelection;
    if (marked === null) return null;
    const state = this.#prompt;
    if (
      state !== null &&
      marked.editor === this.#editorOf(state) &&
      marked.version === marked.editor.version
    ) {
      return marked;
    }
    full.promptSelection = null;
    return null;
  }

  /**
   * Fin du glisser : un simple clic ne laisse rien ; une vraie sélection
   * reste surlignée et part au presse-papiers.
   */
  #finishSelection(full: IFullscreenState): void {
    const selection = full.selection;
    if (selection === null) return;
    if (selection.unit === "char" && !full.dragged) {
      this.#setSelection(full, null);
      return;
    }
    const range = this.#range(full);
    if (range === null) return;
    const text = extractSelection(this.#active.reader, range);
    if (text.length === 0) return;
    this.#copyText(full, text);
  }

  /**
   * Clic hors du journal (barre d'état, indicateur) : une zone sous le
   * pointeur — une adresse — part au presse-papiers, comme une sélection. La
   * souris reste captée : la molette et le glisser du journal sont intacts.
   *
   * @param full - l'état du plein écran.
   * @param row - ligne du clic, depuis 1.
   * @param column - colonne du clic, depuis 1.
   */
  #clickZone(full: IFullscreenState, row: number, column: number): void {
    const frame = full.frame;
    const text = frame?.lines[row - 1];
    if (frame === null || text === undefined) return;
    // Une ligne du journal se sélectionne, elle ne se clique pas.
    if ((frame.origins?.[row - 1] ?? null) !== null) return;
    const zone = zoneAt(text, column - 1);
    if (zone === null) return;
    if (zone.truncated) {
      this.#notify(full, "adresse raccourcie à l'écran — élargis le terminal");
      return;
    }
    this.#copyText(full, zone.value);
  }

  /**
   * Envoie un texte au presse-papiers, les copies l'une après l'autre, et
   * dit le résultat dans la barre.
   */
  #copyText(full: IFullscreenState, text: string): void {
    const copy = full.copy;
    if (copy === null) return;
    // Dans la chaîne, un `copy` qui lèverait SYNCHRONEMENT est rattrapé aussi.
    full.copying = full.copying
      .then(() => copy(text))
      .then(
        (message) => this.#notify(full, message),
        () => this.#notify(full, "copie impossible"),
      );
  }

  /** Affiche un message passager à la place de l'aide de la barre. */
  #notify(full: IFullscreenState, message: string): void {
    if (this.#full !== full) return;
    if (full.noticeTimer) clearTimeout(full.noticeTimer);
    full.notice = message;
    full.noticeTimer = setTimeout(() => {
      full.noticeTimer = null;
      full.notice = null;
      this.#scheduleFrame();
    }, NOTICE_MS);
    this.#scheduleFrame();
  }

  #setSelection(full: IFullscreenState, selection: ISelection | null): void {
    if (full.selection === null && selection === null) return;
    full.selection = selection;
    this.#scheduleFrame();
  }

  /**
   * La cellule de l'historique sous un point de l'écran (coordonnées du
   * terminal, depuis 1), lue sur l'image AFFICHÉE. Hors du journal, la
   * cellule est ramenée au bord le plus proche : glisser jusque dans la
   * barre sélectionne jusqu'au bout de la dernière ligne.
   */
  #pointAt(
    full: IFullscreenState,
    row: number,
    column: number,
    strict = false,
    origins = full.frame?.origins,
  ): ISelectionPoint | null {
    if (origins === undefined) return null;
    const index = Math.min(Math.max(row - 1, 0), origins.length - 1);
    const origin = origins[index] ?? null;
    if (strict && (origin === null || row - 1 !== index)) return null;
    if (origin !== null) {
      return {
        seq: origin.seq,
        column: origin.column + Math.max(0, column - 1),
      };
    }
    for (let i = index - 1; i >= 0; i--) {
      const above = origins[i];
      if (above) return { seq: above.seq, column: Number.MAX_SAFE_INTEGER - 1 };
    }
    for (let i = index + 1; i < origins.length; i++) {
      const below = origins[i];
      if (below) return { seq: below.seq, column: below.column };
    }
    return null;
  }

  /**
   * Glisser sur la première ligne, ou sous le journal (indicateur, barre) :
   * le journal défile tout seul, `EDGE_LINES` lignes toutes les
   * `EDGE_INTERVAL_MS`, et la tête suit le bord — la sélection dépasse
   * l'écran. Revenir dans le journal l'arrête.
   */
  #followEdge(full: IFullscreenState, row: number, column: number): void {
    const rows = journalRowsOf(full.frame);
    // La ligne 1 est DANS le journal : le bord haut ne s'arme que si le
    // pointeur y ARRIVE d'en dessous (ou y reste, déjà armé) — un glisser
    // commencé sur la ligne 1 sélectionne cette ligne, il ne la fait pas fuir.
    const previous = full.dragRow;
    full.dragRow = row;
    const up = row <= 1 && (previous > 1 || full.edge?.direction === 1);
    const direction = up ? 1 : row > rows ? -1 : 0;
    if (direction === 0 || rows === 0) {
      this.#stopEdge(full);
      return;
    }
    full.edge = { direction, row: direction === 1 ? 1 : rows, column };
    full.edgeTimer ??= setInterval(
      () => this.#edgeStep(full),
      EDGE_INTERVAL_MS,
    );
  }

  /** Un pas du défilement au bord : défiler, puis ramener la tête au bord. */
  #edgeStep(full: IFullscreenState): void {
    const edge = full.edge;
    if (this.#full !== full || edge === null || full.selection === null) {
      this.#stopEdge(full);
      return;
    }
    const view = this.#active;
    const before = view.anchor;
    this.#scrollBy(full, edge.direction * EDGE_LINES);
    if (view.anchor === before) {
      // Bout de l'historique : plus rien à faire défiler. Le prochain
      // glisser au bord réarme.
      this.#stopEdge(full);
      return;
    }
    // La tête se lit sur l'image À VENIR : celle à l'écran est d'avant le pas.
    const origins = renderFrame(this.#model(full), this.#size()).origins;
    const head = this.#pointAt(full, edge.row, edge.column, false, origins);
    if (head !== null) this.#setSelection(full, { ...full.selection, head });
  }

  #stopEdge(full: IFullscreenState): void {
    if (full.edgeTimer) clearInterval(full.edgeTimer);
    full.edgeTimer = null;
    full.edge = null;
  }

  /**
   * Foyer de défilement : molette captée, flèches (la molette en envoie en
   * mode 1007), PgUp, PgDn, Début, Fin. Invite branchée, ↑/↓ lui reviennent
   * (l'historique) : la molette captée — le défaut sous macOS et Linux —
   * arrive en `wheel`, jamais en flèche ; souris laissée au terminal, une
   * flèche venue de la molette est indiscernable d'une flèche tapée.
   */
  #scrollFocus(full: IFullscreenState): IInputFocus {
    return {
      handle: (event) => {
        if (event.kind === "wheel") {
          this.#scrollBy(
            full,
            event.direction === "up" ? WHEEL_LINES : -WHEEL_LINES,
          );
          return true;
        }
        if (event.kind !== "key" || event.ctrl || event.alt) return false;
        const size = this.#size();
        const page = Math.max(1, frameJournalRows(this.#model(full), size) - 1);
        if (event.key === "up") this.#scrollBy(full, 1);
        else if (event.key === "down") this.#scrollBy(full, -1);
        else if (event.key === "pageup") this.#scrollBy(full, page);
        else if (event.key === "pagedown") this.#scrollBy(full, -page);
        else if (event.key === "home") {
          this.#setAnchor(topAnchor(this.#model(full), size));
        } else if (event.key === "end") this.#setAnchor(null);
        else return false;
        return true;
      },
    };
  }

  /**
   * Foyer global : Ctrl+D demande l'arrêt au propriétaire, Ctrl+C aussi —
   * mais, invite branchée, au SECOND appui dans {@link QUIT_CONFIRM_MS} ;
   * `?` et F1 ouvrent l'aide des gestes ; Alt+1 à Alt+9 montrent l'onglet
   * de ce rang (`Ctrl+Tab` n'atteint pas
   * l'application dans la plupart des terminaux).
   */
  #globalFocus(full: IFullscreenState): IInputFocus {
    return {
      handle: (event) => {
        if (event.kind === "text" && event.text === "?") {
          this.#openHelp(full);
          return true;
        }
        if (event.kind !== "key") return false;
        if (event.ctrl && event.key === "c" && this.#prompt !== null) {
          // Invite branchée : le premier Ctrl+C prévient, le second arrête.
          // Celui qui interrompt une commande ne compte pas : l'invite l'a
          // déjà pris avant ce foyer.
          const now = Date.now();
          if (now - full.quitArmedAt <= QUIT_CONFIRM_MS) {
            full.quitArmedAt = 0;
            full.onQuit();
          } else {
            full.quitArmedAt = now;
            this.#notify(full, "Ctrl+C encore pour arrêter le serveur");
          }
          return true;
        }
        if (event.ctrl && (event.key === "c" || event.key === "d")) {
          full.onQuit();
          return true;
        }
        if (event.key === "f1" && !event.ctrl && !event.alt) {
          this.showHelp();
          return true;
        }
        const rank =
          event.alt && !event.ctrl
            ? tabRank(event.key, full.usKeyPositions)
            : 0;
        if (rank > 0) {
          const view = this.#shownViews()[rank - 1];
          if (view !== undefined) this.#selectView(full, view);
          return true;
        }
        return false;
      },
    };
  }

  /**
   * Ouvre une bande modale entre la ligne d'onglets et l'invite — menu,
   * complétion, confirmation, aide (ADR-0013 §11). La dernière ouverte est
   * à l'écran et reçoit le clavier avant le défilement ; un clic sur elle ne
   * traverse pas.
   *
   * @param band - la bande.
   * @returns sa fermeture, sans effet la 2ᵉ fois.
   */
  openBand(band: IDevBand): () => void {
    this.#bands.push(band);
    this.#scheduleFrame();
    return () => {
      const index = this.#bands.indexOf(band);
      if (index === -1) return;
      this.#bands.splice(index, 1);
      this.#scheduleFrame();
    };
  }

  /** La bande à l'écran, ou `null`. */
  get band(): IDevBand | null {
    return this.#bands.at(-1) ?? null;
  }

  /** L'éditeur de l'onglet affiché — alloué à sa première frappe ou image. */
  #editorOf(state: IPromptState): LineEditor {
    const id = this.#active.id;
    let editor = state.editors.get(id);
    if (editor === undefined) {
      editor = new LineEditor();
      state.editors.set(id, editor);
    }
    return editor;
  }

  /**
   * Foyer de l'onglet d'une commande FINIE : Échap, sur une saisie vide, le
   * referme et rend l'onglet `serveur` — le geste qui referme un panneau.
   * Sans lui, un onglet de lancement ne se fermait qu'au-delà du plafond, et
   * l'on restait devant une commande terminée sans moyen de la retirer.
   * Pendant qu'elle tourne, Échap ne fait rien : Ctrl+C l'interrompt. Une
   * saisie en cours n'est jamais effacée par Échap : la barre dit le geste
   * (Ctrl+C l'efface), au lieu d'un Échap muet.
   */
  #finishedRunFocus(): IInputFocus {
    return {
      handle: (event) => {
        const view = this.#active;
        if (view.kind !== "run" || view.running !== null) return false;
        if (event.kind !== "key" || event.key !== "escape") return false;
        if (event.ctrl || event.alt || event.shift) return false;
        if (!this.#activeDraftEmpty()) {
          const full = this.#full;
          if (full !== null) {
            this.#notify(
              full,
              "saisie en cours — Ctrl+C l'efface, puis Échap ferme l'onglet",
            );
          }
          return true;
        }
        this.#removeView(view);
        return true;
      },
    };
  }

  /**
   * Foyer du panneau de l'onglet affiché : ←→ rubrique, ↑↓ PgUp PgDn Début
   * Fin et la molette défilent, Échap referme — tant que la saisie de
   * l'onglet est VIDE. Dès qu'on tape, les flèches reviennent à l'éditeur
   * (le même partage que Début/Fin, D4) ; l'historique reste à Ctrl+P/N.
   */
  #panelFocus(): IInputFocus {
    return {
      handle: (event) => {
        const view = this.#active;
        const panel = view.panel;
        if (panel === null) return false;
        if (event.kind !== "wheel" && !this.#activeDraftEmpty()) return false;
        const verdict = panel.handle(event);
        if (verdict === "pass") return false;
        if (verdict === "close") this.#removeView(view);
        else this.#scheduleFrame();
        return true;
      },
    };
  }

  /**
   * Tab sur l'invite (D12) : les actions proposent les saisies entières qui
   * prolongent la saisie — un seul candidat la remplace, plusieurs la
   * prolongent de leur début commun, sinon la barre les nomme. Une action
   * peut répondre plus tard (promesse) : sa réponse ne s'applique que si la
   * saisie n'a pas bougé entre-temps. Curseur ailleurs qu'en fin, saisie sur
   * plusieurs lignes ou pièce jointe : rien.
   */
  #complete(full: IFullscreenState, state: IPromptState): void {
    const editor = this.#editorOf(state);
    const prefix = editor.text;
    if (editor.hasAttachment || !editor.atEnd || prefix.includes("\n")) return;
    // Tab parcourt déjà la liste de la bande : il continue.
    const menu = this.#menu?.band ?? null;
    if (menu?.cycling(prefix) === true) {
      menu.cycle(1);
      this.#scheduleFrame();
      return;
    }
    const version = editor.version;
    const answers: (
      readonly PromptCompletion[] | Promise<readonly PromptCompletion[]>
    )[] = [];
    let pending = false;
    for (const action of state.actions) {
      const answer = action.complete?.(prefix);
      if (answer === undefined) continue;
      if (answer instanceof Promise) pending = true;
      answers.push(answer);
    }
    const apply = (lists: readonly (readonly PromptCompletion[])[]): void => {
      if (
        this.#prompt !== state ||
        this.#editorOf(state) !== editor ||
        editor.version !== version
      ) {
        return;
      }
      const seen = new Set<string>();
      // Le détail d'une proposition (« posée ») : alloué au premier qui en porte.
      let details: Map<string, string> | null = null;
      for (const list of lists) {
        for (const c of list) {
          const text = typeof c === "string" ? c : c.text;
          if (seen.has(text)) continue;
          seen.add(text);
          if (typeof c !== "string" && c.detail !== undefined) {
            (details ??= new Map()).set(text, c.detail);
          }
        }
      }
      const candidates = [...seen];
      const only = candidates.length === 1 ? candidates[0] : undefined;
      if (only !== undefined) {
        editor.setText(only.endsWith(" ") ? only : `${only} `);
      } else if (candidates.length === 0) {
        this.#notify(full, "Tab : rien à compléter");
        return;
      } else {
        // Mot en cours vide (`/nodefony build `) : rien à prolonger, on
        // MONTRE ; sinon le début commun s'écrit s'il avance.
        const common =
          /\s$/.test(prefix) || prefix === ""
            ? prefix
            : commonPrefix(candidates);
        if (common.length > prefix.length) editor.setText(common);
        else {
          // La bande `/nodefony` est ouverte : Tab parcourt SA liste, au lieu
          // d'en ouvrir une seconde.
          if (this.#menu?.band.cycle(1) === true) {
            this.#scheduleFrame();
            return;
          }
          this.#openCompletion(full, state, candidates, details);
          return;
        }
      }
      this.#scheduleFrame();
      this.#syncMenu(full, state);
    };
    if (!pending) {
      const lists: (readonly PromptCompletion[])[] = [];
      for (const answer of answers)
        if (!(answer instanceof Promise)) lists.push(answer);
      apply(lists);
      return;
    }
    Promise.all(answers.map((answer) => Promise.resolve(answer))).then(
      apply,
      (error: unknown) =>
        this.#notify(
          full,
          `complétion impossible : ${error instanceof Error ? error.message : String(error)}`,
        ),
    );
  }

  /**
   * Les propositions de Tab en bande : plusieurs saisies prolongent l'invite
   * et leur début commun n'avance pas. Elle se referme quand la frappe n'en
   * laisse plus aucune ({@link DevTerminal.#syncCompletion}).
   */
  #openCompletion(
    full: IFullscreenState,
    state: IPromptState,
    candidates: readonly string[],
    details: ReadonlyMap<string, string> | null = null,
  ): void {
    this.#completion?.close();
    const band = new CompletionBand(
      candidates,
      { color: this.#color, charset: this.#charset, details },
      {
        draft: () => this.#editorOf(state).text,
        fill: (text) => {
          this.#editorOf(state).setText(text);
          this.#scheduleFrame();
          this.#syncMenu(full, state);
        },
        close: () => {
          this.#completion?.close();
          this.#completion = null;
        },
      },
    );
    this.#completion = { band, close: this.openBand(band) };
  }

  /** Referme les propositions de Tab que la saisie ne prolonge plus. */
  #syncCompletion(): void {
    if (this.#completion?.band.shown().length === 0) {
      this.#completion.close();
      this.#completion = null;
    }
  }

  /**
   * Ctrl+R (D11) : la recherche dans l'historique, en bande au-dessus de
   * l'invite. Entrée reprend l'entrée choisie dans la saisie de l'onglet
   * affiché, sans l'envoyer.
   */
  #openSearch(full: IFullscreenState, state: IPromptState): void {
    if (this.#search !== null) return;
    const band = new HistorySearchBand(
      { color: this.#color, charset: this.#charset },
      {
        search: (term) => state.history.history.search(term, Date.now()),
        revision: () => state.history.history.length,
        pick: (text) => {
          this.#editorOf(state).setText(text);
          this.#setPromptFocus(state, true);
          this.#scheduleFrame();
          this.#syncMenu(full, state);
        },
        close: () => {
          this.#search?.close();
          this.#search = null;
        },
      },
    );
    this.#search = { band, close: this.openBand(band) };
  }

  /**
   * Pose le filtre d'un onglet (#1059) — `null` le retire. Rien n'est jeté :
   * la vue filtrée relit l'historique, qui reste entier. L'onglet repart au
   * direct : une ancre prise dans l'autre vue n'y désigne plus rien.
   */
  #setFilter(view: DevView, filter: LogFilter | null): void {
    view.filtered =
      filter === null ? null : new FilteredTranscript(view.transcript, filter);
    view.anchor = null;
    this.#scheduleFrame();
  }

  /** Garde un filtre dans l'historique de l'invite : ↑ le rappelle. */
  #rememberFilter(state: IPromptState, view: DevView, text: string): void {
    const kept = state.history.remember(
      text,
      this.#historyKey(view),
      Date.now(),
    );
    if (kept.kept) state.history.settle(kept.entry, 0, null);
  }

  /**
   * `&vite -route` validé dans l'invite : le filtre de l'onglet affiché, sans
   * écho dans le journal qu'il filtre. Illisible (expression non fermée), il
   * reste dans la saisie et l'erreur s'affiche dans la barre.
   */
  #submitFilter(
    full: IFullscreenState,
    state: IPromptState,
    editor: LineEditor,
    text: string,
  ): void {
    const view = this.#active;
    if (view.kind === "panel") {
      this.#notify(full, FILTER_NO_JOURNAL);
      return;
    }
    const parsed = parseLogFilter(
      text.trimStart().slice(PROMPT_FILTER_PREFIX.length),
    );
    if (!parsed.ok) {
      this.#notify(full, parsed.error);
      return;
    }
    editor.take();
    this.#rememberFilter(state, view, text);
    this.#setFilter(view, parsed.filter);
  }

  /**
   * Ctrl+F sur une invite vide (D3) : le filtre en bande, appliqué à chaque
   * touche. Entrée le garde (et l'ajoute à l'historique), Échap rend celui
   * d'avant l'ouverture.
   */
  #openFilter(full: IFullscreenState, state: IPromptState): void {
    if (this.#filterBand !== null) return;
    const view = this.#active;
    if (view.kind === "panel") {
      this.#notify(full, FILTER_NO_JOURNAL);
      return;
    }
    const before = view.filtered;
    const band = new LogFilterBand(
      { color: this.#color, charset: this.#charset },
      {
        apply: (term) => {
          const parsed = parseLogFilter(term);
          if (!parsed.ok) return parsed.error;
          this.#setFilter(view, parsed.filter);
          return null;
        },
        count: () =>
          view.filtered === null
            ? ""
            : `${view.filtered.length}/${view.filtered.total}`,
        close: (keep) => {
          this.#filterBand?.close();
          this.#filterBand = null;
          if (!keep) {
            view.filtered = before;
            view.anchor = null;
          } else if (view.filtered !== null) {
            this.#rememberFilter(
              state,
              view,
              `${PROMPT_FILTER_PREFIX}${view.filtered.filter.source}`,
            );
          }
          this.#scheduleFrame();
        },
      },
      before?.filter.source ?? "",
    );
    this.#filterBand = { band, close: this.openBand(band) };
  }

  /**
   * Ouvre ou referme la bande `/nodefony` selon la saisie de l'onglet
   * affiché : ouverte tant qu'elle commence par `/`, sur une ligne et sans
   * pièce jointe, sauf retirée par Échap — jusqu'à ce que la saisie quitte
   * le `/`.
   */
  #syncMenu(full: IFullscreenState, state: IPromptState): void {
    const source = this.#menuSource;
    if (source === null) return;
    const editor = this.#editorOf(state);
    const text = editor.text;
    const under =
      text.trimStart().startsWith(PROMPT_COMMAND_PREFIX) &&
      !text.includes("\n") &&
      !editor.hasAttachment;
    if (!under) {
      if (this.#menuDismissed === editor) this.#menuDismissed = null;
      this.#menuData = null;
    } else {
      this.#menuData ??= source();
    }
    const menu = this.#menuData;
    // Passé la commande (`/nodefony build `), la ligne est à Tab.
    const open =
      menu !== null &&
      this.#menuDismissed !== editor &&
      !promptMenuStepsAside(menu, text);
    if (open && this.#menu === null) {
      const band = new PromptMenuBand(
        menu,
        { color: this.#color, charset: this.#charset },
        {
          draft: () => this.#editorOf(state).text,
          fill: (value) => {
            this.#editorOf(state).setText(value);
            this.#scheduleFrame();
            this.#syncMenu(full, state);
          },
          submit: () => {
            this.#submit(full, state, this.#editorOf(state));
            this.#syncMenu(full, state);
          },
          dismiss: () => {
            this.#menuDismissed = this.#editorOf(state);
            this.#syncMenu(full, state);
          },
        },
      );
      this.#menu = { band, close: this.openBand(band) };
    } else if (!open && this.#menu !== null) {
      this.#menu.close();
      this.#menu = null;
    }
  }

  /** La saisie de l'onglet affiché est vide (ou l'invite absente). */
  /**
   * La clé d'historique d'un onglet, lue à l'ENREGISTREMENT comme au RAPPEL —
   * une seule règle. Un onglet `run` est refermé tôt ou tard, ses saisies
   * avec lui : il range et rappelle sous `serveur`, l'onglet qui dure.
   */
  #historyKey(view: DevView): string {
    return view.kind === "run" ? this.#server.id : view.id;
  }

  #activeDraftEmpty(): boolean {
    const editor = this.#prompt?.editors.get(this.#active.id);
    return editor === undefined || editor.empty;
  }

  /**
   * Foyer de l'invite : la frappe, le collage et les touches d'édition vont à
   * l'éditeur de l'onglet affiché. ↑/↓ et Ctrl+P/Ctrl+N restent à l'invite
   * — l'historique — même sans rien à rappeler : la molette captée arrive en
   * évènement `wheel`, jamais en flèche. Le reste passe : PgUp/PgDn au
   * défilement, Ctrl+C/Ctrl+D sur une invite vide à l'arrêt, `?` sur une
   * invite vide à l'aide.
   */
  #promptFocus(full: IFullscreenState, state: IPromptState): IInputFocus {
    return {
      handle: (event) => {
        // La souris décide du focus, sans rien consommer : le clic sélectionne
        // ou montre un onglet comme avant, la molette défile.
        if (event.kind === "wheel") {
          this.#setPromptFocus(state, false);
          return false;
        }
        if (event.kind === "mouse") {
          if (event.action === "press" && event.button === 0) {
            const origin = full.frame?.origins?.[event.row - 1] ?? null;
            this.#setPromptFocus(state, origin === null);
          }
          return false;
        }
        if (
          event.kind !== "text" &&
          event.kind !== "paste" &&
          event.kind !== "key"
        ) {
          return false;
        }
        if (event.kind === "key" && !event.ctrl && !event.alt) {
          const arrow = event.key === "up" || event.key === "down";
          if (arrow && (full.wheelBurst || !state.focused)) {
            // Un cran de molette traduit, ou le focus au journal : il défile.
            this.#setPromptFocus(state, false);
            return false;
          }
          if (event.key === "pageup" || event.key === "pagedown") {
            this.#setPromptFocus(state, false);
            return false;
          }
        }
        // Une question à l'écran prend la saisie (D7).
        const pending = this.#shownQuestion();
        if (pending !== null)
          return this.#answerQuestion(state, pending, event);
        // Ctrl+C interrompt l'action de l'onglet AFFICHÉ, pas une autre.
        const running = this.#active.running;
        if (
          event.kind === "key" &&
          event.ctrl &&
          !event.alt &&
          event.key === "c" &&
          running !== null &&
          // Un second Ctrl+C retombe sur l'éditeur puis l'arrêt : une action
          // qui ignore le signal ne prend pas le terminal en otage.
          !running.signal.aborted
        ) {
          running.abort();
          return true;
        }
        if (!state.loading) {
          state.loading = true;
          void this.#loadPromptHistory(state);
        }
        if (
          event.kind === "key" &&
          event.key === "tab" &&
          event.shift &&
          !event.ctrl &&
          !event.alt
        ) {
          // Maj+Tab : revenir dans la liste que Tab parcourt.
          const band = this.#menu?.band ?? null;
          if (band?.cycling(this.#editorOf(state).text) === true) {
            band.cycle(-1);
            this.#scheduleFrame();
          }
          return true;
        }
        if (event.kind === "key" && !event.alt && !event.shift) {
          if (event.ctrl && event.key === "r") {
            this.#openSearch(full, state);
            return true;
          }
          // Ctrl+F filtre sur une invite VIDE ; sinon il avance le curseur
          // (readline), comme Ctrl+D efface ou arrête selon la saisie (D3).
          if (
            event.ctrl &&
            event.key === "f" &&
            this.#editorOf(state).text === ""
          ) {
            this.#openFilter(full, state);
            return true;
          }
          if (!event.ctrl && event.key === "tab") {
            this.#setPromptFocus(state, true);
            this.#complete(full, state);
            return true;
          }
        }
        const editor = this.#editorOf(state);
        const result = editor.handle(
          event,
          state.history.history.source(this.#historyKey(this.#active)),
        );
        if (result === "submit") {
          this.#completion?.close();
          this.#completion = null;
          this.#setPromptFocus(state, true);
          this.#submit(full, state, editor);
          this.#syncMenu(full, state);
          return true;
        }
        if (result === "changed") {
          this.#setPromptFocus(state, true);
          this.#scheduleFrame();
          this.#syncCompletion();
          this.#syncMenu(full, state);
          return true;
        }
        // Début/Fin sur une invite vide : la navigation du journal.
        if (
          event.kind === "key" &&
          (event.key === "home" || event.key === "end")
        ) {
          this.#setPromptFocus(state, false);
        }
        return (
          event.kind === "key" &&
          !event.alt &&
          !event.shift &&
          (event.ctrl
            ? event.key === "p" || event.key === "n"
            : event.key === "up" || event.key === "down")
        );
      },
    };
  }

  /** Donne le focus à l'invite (`true`) ou au journal ; l'image suit. */
  #setPromptFocus(state: IPromptState, focused: boolean): void {
    if (state.focused === focused) return;
    state.focused = focused;
    this.#scheduleFrame();
  }

  /** L'historique lu (première frappe) : la suggestion est à recalculer. */
  async #loadPromptHistory(state: IPromptState): Promise<void> {
    await state.history.load();
    state.suggestionVersion = -1;
    this.#scheduleFrame();
  }

  /**
   * Entrée : la saisie part — écho dans le journal, historique, puis l'action
   * qui la reconnaît. Envoyer ramène le journal au direct. Une action par
   * onglet : la saisie reste dans le tampon tant qu'une autre tourne dans
   * celui où elle irait. Une action qui a son onglet (`tabTitle`) en ouvre
   * un, ou relance dans l'onglet `run` fini de la même commande — l'affiché
   * d'abord, sinon le plus récent : sa sortie d'avant reste au-dessus.
   */
  #submit(
    full: IFullscreenState,
    state: IPromptState,
    editor: LineEditor,
  ): void {
    const text = editor.text;
    if (
      !text.includes("\n") &&
      text.trimStart().startsWith(PROMPT_FILTER_PREFIX)
    ) {
      this.#submitFilter(full, state, editor, text);
      return;
    }
    const action =
      text.trim() === ""
        ? undefined
        : state.actions.find((candidate) => candidate.matches(text));
    // L'écho et la sortie restent dans l'onglet qui a le focus À L'ENVOI :
    // une commande longue y écrit encore si l'on change d'onglet entre-temps.
    // Un panneau ne montre pas de journal : son écho va au serveur.
    const here = this.#active.kind === "panel" ? this.#server : this.#active;
    const title = action?.tabTitle?.(text) ?? null;
    const ownTab = title !== null;
    // `null` : un onglet neuf. Un onglet `run` fini ne relance que SA
    // commande : une autre n'y écrit jamais sous un titre qui n'est pas le sien.
    const reused = title !== null ? this.#runViewFor(here, title) : here;
    if (reused !== null && reused.running !== null) {
      this.#notify(
        full,
        "une commande tourne encore dans cet onglet — Ctrl+C l'interrompt",
      );
      return;
    }
    if (reused === null && this.#runViews(true) >= PROMPT_RUN_MAX) {
      this.#notify(
        full,
        `${PROMPT_RUN_MAX} commandes tournent déjà — Ctrl+C dans leur onglet en interrompt une`,
      );
      return;
    }
    const shown = editor.display;
    editor.take();
    this.#setAnchor(null);
    this.#scheduleFrame();
    if (text.trim() === "") return;
    let view = reused;
    if (view === null && title !== null) {
      view = this.#openRunView(full, title);
    } else if (view !== null && ownTab) {
      // Relance dans l'onglet fini : la sortie précédente reste au-dessus.
      view.outcome = null;
      if (this.#active !== view) this.#selectView(full, view);
      this.ingest(view.id, "out", "\n");
    }
    const target = view ?? here;
    const write = (chunk: string, stream: "out" | "err" = "out"): void =>
      this.ingest(
        target.kind === "run" ? target.id : target.promptChannel,
        stream,
        chunk,
      );
    // L'écho reste à l'écran : un secret tapé en drapeau (`--password x`)
    // n'y apparaît pas en clair — la règle est celle des journaux.
    write(`${state.render.sigil}${redactSecrets(shown)}\n`);
    const kept = state.history.remember(
      text,
      this.#historyKey(this.#active),
      Date.now(),
    );
    if (!kept.kept && kept.reason !== "empty") {
      this.#notify(full, describeHistorySkip(kept.reason));
    }
    if (action === undefined) {
      // 127 : « commande introuvable », la convention des shells.
      if (kept.kept) state.history.settle(kept.entry, 127, null);
      write(describeUnmatchedInput(text), "err");
      return;
    }
    const controller = new AbortController();
    target.running = controller;
    target.runSince = Date.now();
    this.#syncSpinner();
    void this.#runAction(
      state,
      action,
      text,
      target,
      write,
      controller,
      kept.kept ? kept.entry : null,
    );
  }

  /**
   * Les onglets `run` ouverts, ou ceux dont l'action tourne encore.
   *
   * @param runningOnly - ne compter que ceux qui tournent.
   */
  #runViews(runningOnly: boolean): number {
    let count = 0;
    for (const view of this.#views) {
      if (view.kind === "run" && (!runningOnly || view.running !== null)) {
        count++;
      }
    }
    return count;
  }

  /**
   * Ouvre l'onglet `run:<n>` d'un lancement et le montre. Au plafond, le plus
   * ancien onglet FINI est refermé d'abord : sa sortie libère l'historique
   * qu'une commande bavarde aurait sinon évincé chez les autres. Un titre déjà
   * pris est suffixé (`build 2`).
   */
  /**
   * L'onglet `run` où relancer `title` : l'affiché s'il est le sien (même en
   * cours — l'envoi le refusera en le disant), sinon le plus récent FINI.
   * `null` : aucun, un onglet neuf s'ouvrira.
   */
  #runViewFor(here: DevView, title: string): DevView | null {
    if (here.kind === "run" && here.launch === title) return here;
    for (let i = this.#views.length - 1; i > 0; i--) {
      const view = this.#views[i];
      if (
        view?.kind === "run" &&
        view.launch === title &&
        view.running === null
      ) {
        return view;
      }
    }
    return null;
  }

  #openRunView(full: IFullscreenState, title: string): DevView {
    if (this.#runViews(false) >= PROMPT_RUN_MAX) {
      const oldest = this.#views.find(
        (view) => view.kind === "run" && view.running === null,
      );
      if (oldest !== undefined) this.#removeView(oldest);
    }
    let label = title;
    for (let n = 2; this.#views.some((view) => view.title === label); n++) {
      label = `${title} ${n}`;
    }
    const { view } = this.#openView({
      id: `run:${++this.#runSeq}`,
      title: label,
      kind: "run",
    });
    view.launch = title;
    this.#selectView(full, view);
    return view;
  }

  /**
   * Lance une action ; son code et sa durée rejoignent l'entrée d'historique.
   * Sa sortie va au canal d'invite de l'onglet d'où elle est partie.
   *
   * Une action qui a SON onglet (commande du CLI, et demain toute commande
   * lancée par l'invite) y laisse, finie, une ligne de fin — issue, durée,
   * geste qui ferme l'onglet — au bas de sa sortie, là où l'œil se trouve :
   * ✓/✗ du titre et message passager de la barre ne s'y voyaient pas.
   */
  async #runAction(
    state: IPromptState,
    action: IPromptAction,
    text: string,
    view: DevView,
    write: (chunk: string, stream?: "out" | "err") => void,
    controller: AbortController,
    entry: PromptHistoryEntry | null,
  ): Promise<void> {
    const started = performance.now();
    // Un champ, pas une variable : posé dans un rappel, le compilateur ne le
    // verrait jamais changer.
    const loan = { lent: false };
    const io: IPromptIO = {
      write,
      confirm: (request) =>
        this.#confirmInView(view, request, controller.signal, write),
      suspend: (task, title) => {
        loan.lent = true;
        return this.suspend(task, title);
      },
      ask: (question, signal) => this.#askInView(view, question, signal, write),
      columns: this.#size().columns,
      pendingBuild: (signal) => this.#pendingBuild(signal),
    };
    let code = 1;
    try {
      code = await action.run(text, io, controller.signal);
    } catch (error) {
      write(
        `${action.id} : ${error instanceof Error ? error.message : String(error)}\n`,
        "err",
      );
    } finally {
      if (view.running === controller) {
        view.running = null;
        view.runSince = 0;
      }
      this.#syncSpinner();
    }
    // L'issue se lit sur l'onglet du lancement, tant qu'il est ouvert.
    if (view.kind === "run" && this.#views.includes(view)) {
      view.outcome = code === 0 ? "ok" : "failed";
      // Ce que la commande a laissé sans fin de ligne — sur l'un ou l'autre
      // flux (un `Password:` sur la sortie d'erreur, puis Ctrl+C) — entre au
      // journal : la ligne de fin commence ainsi une ligne, et rien ne reste
      // « en cours » sous elle une fois la commande morte.
      this.#history.flush(view.id);
      write(`${this.#endLine(code, performance.now() - started)}\n`, "out");
      // Le geste qui retire l'onglet se dit là où l'on regarde.
      const full = this.#full;
      if (full !== null && this.#active === view) {
        this.#notify(
          full,
          `${code === 0 ? "terminée" : describeFailure(code)} — Échap ferme cet onglet`,
        );
      }
      this.#scheduleFrame();
    } else if (loan.lent && this.#views.includes(view)) {
      // Le programme a écrit dans le vrai terminal : son issue, elle, reste
      // dans l'onglet d'où il est parti — qui ne se ferme pas pour autant.
      write(
        `${this.#endLine(code, performance.now() - started, false)}\n`,
        "out",
      );
    }
    if (entry !== null) {
      state.history.settle(
        entry,
        code,
        Math.round(performance.now() - started),
      );
    }
  }

  /**
   * La ligne de fin d'une action dans son onglet : `── ✓ terminée · 2,4 s ·
   * Échap ferme cet onglet`, en vert ; échec et interruption en rouge.
   *
   * @param code - le code de sortie.
   * @param elapsedMs - la durée de l'action.
   * @param closable - l'action a son onglet, qu'Échap ferme.
   * @returns la ligne, sans saut final.
   */
  #endLine(code: number, elapsedMs: number, closable = true): string {
    const ascii = this.#charset === "ascii";
    const rule = ascii ? "--" : "──";
    const verdict =
      code === 0
        ? `${ascii ? "+" : "✓"} terminée`
        : `${ascii ? "x" : "✗"} ${describeFailure(code)}`;
    const tail = ` · ${formatSeconds(Math.round(elapsedMs))}${closable ? " · Échap ferme cet onglet" : ""}`;
    if (!this.#color) return `${rule} ${verdict}${tail}`;
    const tone = code === 0 ? "32" : "31";
    return `\x1b[2m${rule}\x1b[22m \x1b[${tone}m${verdict}\x1b[39m\x1b[2m${tail}\x1b[22m`;
  }

  /**
   * Pose une question dans un onglet (#538, lot 2b-2, D6-D7) : elle prend la
   * place de la ligne d'édition quand l'onglet est à l'écran, attend sinon —
   * l'onglet porte alors un `?`. `signal` la retire sans réponse.
   *
   * @param view - l'onglet de l'action qui demande.
   * @param question - la question, donnée pure.
   * @param signal - commande finie ou interrompue.
   * @param write - l'historique de l'onglet, où la question réglée laisse sa
   *   ligne (un secret n'y figure jamais).
   * @returns l'issue : `accept` et la valeur, ou `cancel`.
   */
  #askInView(
    view: DevView,
    question: IQuestion,
    signal: AbortSignal,
    write: (chunk: string, stream?: "out" | "err") => void,
  ): Promise<IQuestionOutcome> {
    if (
      signal.aborted ||
      this.#prompt === null ||
      !this.#views.includes(view)
    ) {
      return Promise.resolve(QUESTION_CANCELLED);
    }
    return new Promise<IQuestionOutcome>((resolve) => {
      const onAbort = (): void =>
        this.#settleQuestion(view, pending, QUESTION_CANCELLED);
      const pending = new PendingQuestion(
        question,
        resolve,
        () => signal.removeEventListener("abort", onAbort),
        (line) => write(line, "out"),
      );
      signal.addEventListener("abort", onAbort, { once: true });
      if (view.asking === null) view.asking = [pending];
      else view.asking.push(pending);
      const full = this.#full;
      if (this.#active === view) {
        // La saisie cède la place : ni complétion ni sélection ne la survivent.
        this.#completion?.close();
        this.#completion = null;
        if (full !== null) full.promptSelection = null;
      } else if (full !== null) {
        this.#notify(full, `« ${view.title} » attend une réponse`);
      }
      this.#scheduleFrame();
    });
  }

  /** Retire une question de son onglet et rend son issue (celle du moteur par défaut). */
  #settleQuestion(
    view: DevView,
    pending: PendingQuestion,
    outcome?: IQuestionOutcome,
  ): void {
    const queue = view.asking;
    if (queue !== null) {
      const index = queue.indexOf(pending);
      if (index !== -1) queue.splice(index, 1);
      if (queue.length === 0) view.asking = null;
    }
    pending.settle(outcome);
    this.#scheduleFrame();
  }

  /**
   * La confirmation d'une action de l'invite (D8) : une question oui/non dans
   * son onglet, par le même moteur que celles des commandes. « Non » est le
   * défaut dès que l'action écrit.
   */
  #confirmInView(
    view: DevView,
    request: IConfirmRequest,
    signal: AbortSignal,
    write: (chunk: string, stream?: "out" | "err") => void,
  ): Promise<IConfirmDecision> {
    const question: IConfirmQuestion = {
      kind: "confirm",
      key: "confirm",
      message: request.title,
      ...(request.detail === undefined ? {} : { note: request.detail }),
      default: request.risk === "read",
    };
    return this.#askInView(view, question, signal, write).then((outcome) => {
      this.#confirmSeq += 1;
      return {
        action:
          outcome.action !== "accept"
            ? "cancel"
            : outcome.value === true
              ? "accept"
              : "decline",
        id: `confirm-${this.#confirmSeq}`,
        at: Date.now(),
      };
    });
  }

  /** La question à l'écran : la première de l'onglet affiché. */
  #shownQuestion(): PendingQuestion | null {
    return this.#active.asking?.[0] ?? null;
  }

  /**
   * Le clavier d'une question à l'écran : tout va au moteur, sauf Alt (les
   * onglets) — Échap et Ctrl+C l'annulent, et la commande sort en 130.
   */
  #answerQuestion(
    state: IPromptState,
    pending: PendingQuestion,
    event: InputEvent,
  ): boolean {
    if (event.kind === "key" && event.alt) return false;
    this.#setPromptFocus(state, true);
    if (handleQuestion(pending.state, event)) pending.invalidate();
    if (pending.state.outcome !== null) {
      this.#settleQuestion(this.#active, pending);
    }
    this.#scheduleFrame();
    return true;
  }

  /**
   * La question à l'écran, à la place de la ligne d'édition (D7), son filet
   * au-dessus. Un secret s'y montre en `•` (le moteur) ; rien de la saisie
   * n'entre dans l'historique de l'invite. Rejouée tant que ni l'état, ni la
   * largeur, ni le focus n'ont bougé.
   */
  #questionFrame(state: IPromptState, pending: PendingQuestion): IFramePrompt {
    const { columns, rows } = this.#size();
    const width = Math.max(1, columns - 1);
    if (
      pending.frame !== null &&
      pending.frameWidth === width &&
      pending.frameFocused === state.focused
    ) {
      return pending.frame;
    }
    const view = renderQuestion(
      pending.state,
      width,
      Math.max(3, Math.min(QUESTION_MAX_ROWS, rows - 8)),
      state.render.color ? QUESTION_PAINT : undefined,
    );
    const rule = "─".repeat(width);
    const lines = [state.render.color ? `\x1b[2m${rule}\x1b[0m` : rule];
    for (const line of view.lines) lines.push(line);
    pending.frame = {
      lines,
      ruled: true,
      cursor:
        view.cursor === null
          ? { row: lines.length - 1, column: 0 }
          : { row: view.cursor.row + 1, column: view.cursor.column },
      hidden: view.cursor === null || !state.focused,
    };
    pending.frameWidth = width;
    pending.frameFocused = state.focused;
    return pending.frame;
  }

  /**
   * L'image de l'invite de l'onglet affiché, son filet au-dessus — `null`
   * sans invite. Rejouée tant que ni l'éditeur ni la largeur n'ont bougé :
   * `#model` la redemande à chaque image.
   */
  #promptFrame(): IFramePrompt | null {
    const state = this.#prompt;
    if (state === null) return null;
    const pending = this.#shownQuestion();
    if (pending !== null) return this.#questionFrame(state, pending);
    const editor = this.#editorOf(state);
    if (
      state.suggestionOf !== editor ||
      state.suggestionVersion !== editor.version
    ) {
      state.suggestionOf = editor;
      state.suggestionVersion = editor.version;
      state.suggestion = editor.suggestion(
        state.history.history.source(this.#historyKey(this.#active)),
      );
    }
    const width = Math.max(1, this.#size().columns - 1);
    const drawn = editor.render(width, state.render, state.suggestion);
    if (
      state.frame !== null &&
      state.frameSource === drawn &&
      state.frameWidth === width &&
      state.frameFocused === state.focused
    ) {
      return this.#markPrompt(state.frame, editor, width);
    }
    const rule = "─".repeat(width);
    // Le même objet tant que rien ne change : `renderFrame` ne le réajuste
    // qu'une fois (`fittedPromptLines`).
    const lines = [state.render.color ? `\x1b[2m${rule}\x1b[0m` : rule];
    for (const line of drawn.lines) lines.push(line);
    state.frame = {
      lines,
      ruled: true,
      cursor: { row: drawn.cursor.row + 1, column: drawn.cursor.column },
      hidden: !state.focused,
    };
    state.frameSource = drawn;
    state.frameWidth = width;
    state.frameFocused = state.focused;
    return this.#markPrompt(state.frame, editor, width);
  }

  /**
   * L'invite surlignée par sa sélection — une image neuve tant qu'elle dure
   * seulement ; sans sélection, l'image retenue telle quelle.
   */
  #markPrompt(
    frame: IFramePrompt,
    editor: LineEditor,
    width: number,
  ): IFramePrompt {
    const full = this.#full;
    const marked = full === null ? null : this.#livePromptSelection(full);
    if (marked === null || marked.editor !== editor) return frame;
    const start = editor.positionOf(marked.from);
    const end = editor.positionOf(marked.to);
    const lines = frame.lines.map((text, index) => {
      const line = index - 1;
      if (index === 0 || line < start.row || line > end.row) return text;
      const from =
        line === start.row
          ? start.column
          : editor.positionOf(editor.indexAt(line, 0)).column;
      return invertColumns(text, from, line === end.row ? end.column : width);
    });
    return { ...frame, lines };
  }

  /**
   * Foyer de la bande, en tête de chaîne : le clavier va à la bande ouverte,
   * sauf Ctrl+C et Ctrl+D ; la souris seulement sur son rectangle, en
   * coordonnées locales, et jamais plus loin. Un évènement qu'elle prend
   * demande une image : son état a pu changer (un choix, un terme), et rien
   * d'autre ne la redessinerait avant l'évènement suivant.
   */
  #bandFocus(full: IFullscreenState): IInputFocus {
    return {
      handle: (event) => {
        const band = this.#bands.at(-1);
        if (band === undefined) return false;
        if (event.kind === "mouse" || event.kind === "wheel") {
          const region = full.frame?.band;
          const row = event.row - 1 - (region?.row ?? 0);
          if (region === undefined || row < 0 || row >= region.height) {
            return false;
          }
          band.handle({ ...event, row: row + 1 });
          this.#scheduleFrame();
          return true;
        }
        if (
          event.kind === "key" &&
          event.ctrl &&
          (event.key === "c" || event.key === "d")
        ) {
          return false;
        }
        const taken = band.handle(event);
        if (taken) this.#scheduleFrame();
        return taken;
      },
    };
  }

  /**
   * Ouvre l'aide des gestes. Ouverte, elle reçoit `?` et F1 avant ce foyer
   * et se referme elle-même ; sous une autre bande, elle n'est pas rouverte.
   */
  #openHelp(full: IFullscreenState): void {
    if (this.#closeHelp !== null) return;
    const close = this.openBand(
      helpBand({
        charset: this.#charset,
        color: this.#color,
        mouse: full.mouse,
        prompt: this.#prompt !== null,
        close: () => this.#closeHelp?.(),
      }),
    );
    this.#closeHelp = () => {
      this.#closeHelp = null;
      close();
    };
  }

  /** Un autre onglet que `serveur` retient ce canal. */
  #claimed(channel: string): boolean {
    for (let i = 1; i < this.#views.length; i++) {
      if (this.#views[i]?.match(channel) === true) return true;
    }
    return false;
  }

  /**
   * Retire un onglet et libère les canaux que plus aucun autre ne retient ;
   * s'il était à l'écran, `serveur` le remplace.
   */
  #removeView(view: DevView): void {
    const index = this.#views.indexOf(view);
    if (index <= 0) return;
    this.#views.splice(index, 1);
    // Ses questions partent sans réponse : personne ne les verrait plus.
    while (view.asking !== null) {
      const pending = view.asking[0];
      if (pending === undefined) break;
      this.#settleQuestion(view, pending, QUESTION_CANCELLED);
    }
    // Son brouillon part avec lui.
    this.#prompt?.editors.delete(view.id);
    this.#prompt?.history.history.forget(view.id);
    for (const channel of this.#history.channels()) {
      if (view.match(channel) && !this.#claimed(channel)) {
        this.#history.drop(channel);
      }
    }
    this.#server.transcript.refresh();
    if (this.#active === view) {
      const full = this.#full;
      if (full) this.#selectView(full, this.#server);
      else this.#active = this.#server;
    }
    this.#scheduleFrame();
  }

  /**
   * Montre un onglet. Celui qu'on quitte garde sa position de lecture et
   * compte ce que sa dernière image n'a pas montré ; la sélection, faite sur
   * l'autre texte, est effacée.
   */
  #selectView(full: IFullscreenState, view: DevView): void {
    // Un clic lu sur l'image précédente peut viser un onglet refermé depuis.
    if (view === this.#active || !this.#views.includes(view)) return;
    this.#active = view;
    if (this.#prompt !== null) this.#syncMenu(full, this.#prompt);
    full.selecting = false;
    this.#stopEdge(full);
    full.selection = null;
    full.range = null;
    this.#scheduleFrame();
  }

  /** L'onglet sous un point de l'écran (depuis 1), lu sur l'image affichée. */
  #tabAt(full: IFullscreenState, row: number, column: number): DevView | null {
    const tabs = full.frame?.tabs;
    if (tabs?.row !== row - 1) return null;
    for (const span of tabs.spans) {
      if (column - 1 >= span.start && column - 1 < span.end) {
        return full.tabViews[span.index] ?? null;
      }
    }
    return null;
  }

  /**
   * Les onglets montrés : `serveur` toujours, l'actif, un onglet ouvert à la
   * volée, et tout onglet qui a quelque chose à montrer. Le tableau n'est
   * rebâti que quand cet ensemble change — une image le lit, une touche de
   * défilement aussi ; une image passée garde le sien (ce qu'un clic vise).
   */
  #shownViews(): readonly DevView[] {
    const shown = this.#shown;
    let count = 0;
    let same = true;
    for (let i = 0; i < this.#views.length; i++) {
      const view = this.#views[i];
      if (view === undefined || !this.#isShown(view, i)) continue;
      if (shown[count] !== view) same = false;
      count++;
    }
    if (same && count === shown.length) return shown;
    this.#shown = this.#views.filter((view, i) => this.#isShown(view, i));
    return this.#shown;
  }

  /** Un onglet a sa place sur la ligne. */
  #isShown(view: DevView, index: number): boolean {
    return (
      index === 0 ||
      view === this.#active ||
      view.alwaysShown ||
      view.transcript.length > 0
    );
  }

  /** Le tourniquet d'un onglet dont l'action dure, passé le délai d'apparition. */
  #busyOf(view: DevView): { busy: string } | typeof ASKING_TAB | null {
    if (view.asking !== null) return ASKING_TAB;
    return view.running !== null &&
      Date.now() - view.runSince >= RUN_SPIN_DELAY_MS
      ? { busy: spinnerFrame(this.#charset) }
      : null;
  }

  /** La ligne d'onglets de l'image — `null` quand un seul est montré. */
  #tabs(views: readonly DevView[]): IFrameTabs | null {
    if (views.length < 2) return null;
    const active = this.#active;
    return {
      active: views.indexOf(active),
      items: views.map((view) =>
        view === active
          ? {
              title: this.#tabTitle(view),
              unseen: 0,
              alert: false,
              outcome: view.outcome,
              adHoc: view.alwaysShown,
              ...this.#busyOf(view),
            }
          : {
              title: this.#tabTitle(view),
              unseen: view.unseen,
              alert: view.alert,
              outcome: view.outcome,
              adHoc: view.alwaysShown,
              ...this.#busyOf(view),
            },
      ),
    };
  }

  /** Défile de `delta` lignes d'écran (positif = remonter). */
  #scrollBy(full: IFullscreenState, delta: number): void {
    this.#setAnchor(scrollAnchor(this.#model(full), this.#size(), delta));
  }

  #setAnchor(anchor: IScrollAnchor | null): void {
    const view = this.#active;
    const before = view.anchor;
    if (
      before === anchor ||
      (before !== null &&
        anchor !== null &&
        before.seq === anchor.seq &&
        before.below === anchor.below)
    ) {
      return;
    }
    view.anchor = anchor;
    this.#scheduleFrame();
  }

  /** Le libellé d'un onglet, marqué de son filtre (`serveur ⧩ vite`). */
  #tabTitle(view: DevView): string {
    const filtered = view.filtered;
    if (filtered === null) return view.title;
    const source = filtered.filter.source;
    const shown =
      source.length > TAB_FILTER_MAX
        ? `${source.slice(0, TAB_FILTER_MAX - 1)}${this.#charset === "ascii" ? "~" : "…"}`
        : source;
    return `${view.title} ${this.#charset === "ascii" ? "&" : "⧩"} ${shown}`;
  }

  /**
   * Le filtre de l'onglet affiché, pour la dernière ligne de la barre — le
   * compte, ou qu'aucune ligne ne passe (un onglet filtré et muet
   * ressemblerait à un serveur muet). `null` sans filtre.
   */
  #filterHint(view: DevView): string | null {
    const filtered = view.filtered;
    if (filtered === null) return null;
    const source = filtered.filter.source;
    return filtered.length === 0
      ? `aucune ligne ne correspond à « ${source} » — ${PROMPT_FILTER_PREFIX} pour tout revoir`
      : `filtre « ${source} » : ${filtered.length}/${filtered.total} lignes — ${PROMPT_FILTER_PREFIX} pour tout revoir`;
  }

  /**
   * La règle de fermeture de l'onglet de commande affiché, pour la dernière
   * ligne de la barre — `null` sur un autre onglet.
   */
  #runHint(view: DevView): string | null {
    if (view.kind !== "run") return null;
    if (view.asking !== null) return RUN_HINT_ASKING;
    if (view.running !== null) {
      const elapsed = Date.now() - view.runSince;
      // Animée pendant l'action seulement : au repos, la règle reste une
      // constante que la barre retenue compare sans recomposer.
      return elapsed < RUN_SPIN_DELAY_MS
        ? RUN_HINT_RUNNING
        : `${spinnerFrame(this.#charset)} ${RUN_HINT_RUNNING} · ${formatSeconds(elapsed)}`;
    }
    const atCap = this.#runViews(false) >= PROMPT_RUN_MAX;
    if (view.outcome === "failed") {
      return atCap ? RUN_HINT_FAILED_CAP : RUN_HINT_FAILED;
    }
    return atCap ? RUN_HINT_DONE_CAP : RUN_HINT_DONE;
  }

  /**
   * La ligne en cours qu'un onglet montre sous son journal : celle du canal
   * où écrit sa commande (onglet `run`), celle du superviseur pour l'onglet
   * qui le lit — aucune ailleurs.
   */
  #partialOf(view: DevView): string {
    const channel =
      view.kind === "run"
        ? view.id
        : view.match("supervisor")
          ? "supervisor"
          : null;
    return channel === null
      ? ""
      : (this.#history.channel(channel)?.partial(channel) ?? "");
  }

  /** Ce que l'image lit : l'onglet à l'écran, la barre, la ligne d'onglets. */
  #model(
    full: IFullscreenState,
    views: readonly DevView[] = this.#shownViews(),
  ): IFrameModel {
    const view = this.#active;
    const help = full.notice ?? this.#filterHint(view) ?? this.#runHint(view);
    const partial = this.#partialOf(view);
    // Avant le premier bilan du serveur (un build peut durer), la barre dit
    // déjà la phase : un écran alternatif vide ressemble à un programme figé.
    const context =
      this.#context ??
      (this.#project === null
        ? null
        : {
            project: this.#project,
            readyAt: "",
            reloads: 0,
            ...(this.#version === null ? {} : { version: this.#version }),
          });
    return {
      // Filtré, l'onglet montre ses lignes retenues (#1059).
      transcript: view.reader,
      anchor: view.anchor,
      status:
        context === null
          ? null
          : {
              view: this.#view,
              context: {
                ...context,
                ...(this.#runtime === null ? {} : { runtime: this.#runtime }),
                // La dernière ligne du bloc : un message passager, sinon la
                // règle de fermeture de l'onglet de commande affiché.
                ...(help === null ? {} : { help }),
              },
              phase: this.#phase,
              notice: full.notice,
              activity: {
                ...(this.#step === null ? {} : { step: this.#step }),
                ...(this.#progress === null
                  ? {}
                  : { progress: this.#progress }),
                ...(this.#issue === null ? {} : { issue: this.#issue }),
                elapsedMs: Date.now() - this.#phaseSince,
                frame: spinnerFrame(this.#charset),
              },
            },
      color: this.#color,
      charset: this.#charset,
      // Sous l'invite, la barre se resserre : la marque réduite le lui dit.
      mark: this.#prompt?.mark ?? this.#mark,
      heights: view.heights,
      statusBar: full.statusBar,
      ...(view.floorSeq === undefined ? {} : { floorSeq: view.floorSeq }),
      // La ligne en cours, sans fin de ligne : l'indicateur de build du
      // superviseur (sans lui, un long build laissait l'écran figé), et dans
      // l'onglet d'une commande un `Password:` ou un tourniquet — invisibles
      // sinon tant que la commande ne passe pas à la ligne.
      // Sous un filtre, la ligne en cours ne paraît que si elle passe.
      partial:
        partial === "" ||
        view.filtered === null ||
        view.filtered.filter.test(partial)
          ? partial
          : "",
      tabs: this.#tabs(views),
      tabPalette: full.tabPalette,
      band: this.#bands.at(-1) ?? null,
      panel: view.panel,
      prompt: this.#promptFrame(),
      selection:
        full.selection === null ||
        (full.selection.unit === "char" && !full.dragged)
          ? null
          : this.#range(full),
    };
  }

  /**
   * La sélection normalisée — recalculée seulement quand la sélection
   * change : en mot, elle relit deux entrées, et l'image se redessine à
   * chaque ligne qui arrive.
   */
  #range(full: IFullscreenState): ISelectionRange | null {
    const selection = full.selection;
    if (selection === null) return null;
    if (full.range?.of !== selection) {
      full.range = {
        of: selection,
        value: selectionRange(selection, this.#active.reader),
      };
    }
    return full.range.value;
  }

  /** Dimensions du terminal, repli 80×24 pour un flux qui ne les déclare pas. */
  #size(): IFrameSize {
    const { columns, rows } = this.#stdout;
    return columns && rows && columns > 0 && rows > 0
      ? { columns, rows }
      : FALLBACK_SIZE;
  }

  /**
   * Programme une image : au plus une toutes les 16 ms. Une rafale de
   * lignes entre deux images n'en coûte qu'une.
   */
  #scheduleFrame(): void {
    const full = this.#full;
    // Prêté : le modèle avance, l'image du retour rendra tout d'un coup.
    if (full?.frameTimer !== null || full.awaitingDrain || full.lent !== null)
      return;
    const wait = Math.max(
      0,
      FRAME_INTERVAL_MS - (Date.now() - full.lastFrameAt),
    );
    full.frameTimer = setTimeout(() => {
      full.frameTimer = null;
      this.#drawFrame(full);
    }, wait);
  }

  /**
   * Dessine l'image : seules les lignes changées, en UNE écriture, curseur
   * masqué pendant le dessin, encadrée par la sortie synchronisée quand la
   * sonde l'a vue — jamais d'image à moitié peinte entre deux appels système.
   */
  #drawFrame(full: IFullscreenState): void {
    if (this.#full !== full) return;
    full.lastFrameAt = Date.now();
    const views = this.#shownViews();
    const frame = renderFrame(this.#model(full, views), this.#size());
    const previous = full.frame;
    const { shift, changes } =
      full.paint === "scroll" && !full.repaint
        ? diffFrameScrolled(previous, frame)
        : {
            shift: 0,
            changes: diffFrame(
              full.paint === "full" || full.repaint ? null : previous,
              frame,
            ),
          };
    full.repaint = false;
    full.frame = frame;
    full.tabViews = views;
    this.#active.markSeen();
    const sameCursor =
      previous !== null &&
      (previous.cursor === frame.cursor ||
        (previous.cursor !== null &&
          frame.cursor !== null &&
          previous.cursor.row === frame.cursor.row &&
          previous.cursor.column === frame.cursor.column));
    if (changes.length === 0 && shift === 0 && sameCursor) return;
    let out = full.synchronized ? "\x1b[?2026h\x1b[?25l" : "\x1b[?25l";
    if (previous === null) out += "\x1b[H\x1b[2J";
    else if (shift !== 0) {
      // Attributs remis AVANT : les lignes libérées prennent le fond par
      // défaut, celui que le diff leur suppose. Les marges ne survivent pas
      // à l'image — aucun état laissé au terminal entre deux écritures.
      const rows = frame.journalRows ?? 0;
      out += `\x1b[0m\x1b[1;${rows}r\x1b[${shift > 0 ? `${shift}S` : `${-shift}T`}\x1b[r`;
    }
    for (const { row, text } of changes) {
      // Un lien qu'une ligne ouvre sans le fermer ne déborde ni sur les
      // lignes suivantes ni sur ce qu'écrira le shell après nous.
      const close = text.includes("\x1b]8;") ? "\x1b]8;;\x1b\\" : "";
      out += `\x1b[${row + 1};1H${text}${close}\x1b[0m\x1b[K`;
    }
    out += cursorSequence(frame);
    if (full.synchronized) out += "\x1b[?2026l";
    // Le terminal ne suit pas (SSH lent, console Windows) : l'image est
    // partie dans le tampon, les suivantes attendent qu'il se vide — le relais
    // des enfants reste vivant, au lieu d'empiler des images que personne ne
    // verra (ADR-0013, D6).
    if (!this.#stdout.write(out) && this.#stdout.once !== undefined) {
      full.awaitingDrain = true;
      this.#stdout.once("drain", full.onDrain);
    }
  }

  /** L'état d'affichage d'un couple (canal, flux), créé au premier paquet. */
  #echoOf(channel: string, stream: ProcessOutputStream): IEchoState {
    const key = channelKey(channel, stream);
    let state = this.#echo[key];
    if (state === undefined) {
      state = { decoder: new StringDecoder("utf8"), carry: "" };
      this.#echo[key] = state;
    }
    return state;
  }
}

/**
 * Position de la première séquence de contrôle COUPÉE par la fin du texte.
 *
 * @param text - le texte reçu.
 * @returns sa position, ou `-1` si le texte se termine proprement.
 */
/** Le plus long début commun à des saisies (au moins une). */
function commonPrefix(texts: readonly string[]): string {
  let common = texts[0] ?? "";
  for (const text of texts) {
    let i = 0;
    while (i < common.length && i < text.length && common[i] === text[i]) i++;
    common = common.slice(0, i);
  }
  return common;
}

function incompleteTail(text: string): number {
  let esc = text.indexOf(
    "\x1b",
    Math.max(0, text.length - MAX_PENDING_SEQUENCE),
  );
  while (esc !== -1) {
    if (isIncompleteControlSequence(text, esc)) return esc;
    esc = text.indexOf("\x1b", esc + 1);
  }
  return -1;
}
