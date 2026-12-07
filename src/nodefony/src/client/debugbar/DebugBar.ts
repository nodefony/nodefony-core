/**
 * DebugBar — toolbar de debug par-page type Symfony WDT, **dev-only**, pensée
 * comme une **vitrine du realtime Nodefony** (on doit *voir* le framework
 * respirer en direct).
 *
 * 2ᵉ consommateur navigateur du Core isomorphe après Studio : MÊME backbone
 * realtime (WS JSON-RPC 2.0, canaux `nodefony:supervision` / `nodefony:syslog`) via
 * {@link NodefonySocket}. Aucun rendu serveur splicé dans le body : le serveur
 * *collecte*, le client *rend*.
 *
 * UI : **onglets** (Realtime / Requêtes / Perf / Nodefony client / Runtime) —
 * un seul pane rendu/visible à la fois (≠ grid fourre-tout) + **poignée de
 * resize** (hauteur persistée). Vanilla TS + **Shadow DOM** + sparklines **SVG
 * maison** — 0 dep UI.
 *
 * Perf scroll (critique) : fond OPAQUE sur le panneau (le `backdrop-filter:blur`
 * sur le conteneur scrollable recompositait à chaque frame), `contain:content`
 * par pane, et le flux des requêtes FENÊTRÉ (quelques dizaines de nœuds
 * recyclés, jamais de rebuild `innerHTML` → le clic n'est plus perdu, le scroll
 * ne saute plus).
 *
 * Onglet **Requêtes** (dev-only) : intercepte `fetch`/`XHR` (header-only,
 * défensif, réversible) → une ligne par appel, qui se déplie sur les lignes que
 * le serveur a écrites pour lui (même `X-Request-Id`) ; les lignes serveur sans
 * appel du navigateur restent dans le même flux. Clic sur un appel → profil
 * serveur (`/nodefony/profiler/api/{requestId}`) → **waterfall des phases** du
 * pipeline. SPA-first : on profile les appels, pas la page. Le `traceparent`
 * W3C (RFC-propre) est aussi remonté.
 */
import { NodefonySocket } from "../realtime/NodefonySocket";
import {
  codecBadges,
  describeCodec,
  describeLosses,
  describePresence,
  describePresenceVersion,
  describeSocket,
  describeState,
  PRESENCE_NONE,
  shortenIds,
  socketSnapshot,
  type SocketSnapshot,
} from "../realtime/snapshot";
import { pageSockets, type InspectableSocket } from "../announce";
import { RpcError } from "../../realtime/JsonRpcPeer";
import { REALTIME_PRESENCE_METHOD } from "../../realtime/RealtimeEventMap";
import { frameLinks, frameMeaning } from "./frames";
import type { NodefonyNotice } from "../realtime/notice";
import type { RealtimeFrame } from "../realtime/NodefonySocket";
import { AUTH_ME_PATH } from "../../runtime/authRoutes";
import { adoptStyles } from "../cspStyles";
import {
  DebugBarModel,
  type DebugBarView,
  type FeedLog,
  type StatsPayload,
} from "./model";
import {
  fmtClock,
  formatBytes,
  formatUptime,
  gauge,
  sparklinePoints,
} from "./format";
import { observeViteHmr, type HmrEvent } from "./hmr";
import { FeedView } from "./feedView";
import {
  flowKey,
  logMatchesQuery,
  pageItems,
  recordToLine,
  serverItems,
  type FlowItem,
  type FlowView,
  type IRequestItem,
  type LinesState,
} from "./requests";
import type { ILogRecord } from "../../syslog/drivers/ILogDriver";
import { SEVERITY_NAMES } from "../../syslog/Pdu";
import {
  accessStatusFamily,
  findAccessLine,
  isToolingRequestId,
  pduIsModuleExcluded,
  TOOLING_REQUEST_ID_PREFIX,
} from "../../syslog/drivers/pduConsole";
import {
  exposedKernels,
  isDevBuild,
  isVerbose,
  KERNEL_PROBE_EVENT,
  serverEnvironment,
  type IKernelProbe,
} from "../announce";
import type {
  NodefonyKernelEvent,
  NodefonyKernelIdentity,
} from "../INodefonyKernel";
import {
  installNetworkInterceptor,
  toPath,
  type INetStream,
  type NetEntry,
} from "./network";
import {
  NetworkModel,
  computeWaterfall,
  isError as isNetError,
  isToolingCall,
  missingProfileCause,
  type MissingProfileCause,
  type ProfileEntry,
  type ProfileSummary,
} from "./profile";
import { frameIndexOf } from "../../runtime/frameRequestId";
import { ownField } from "../../runtime/ownField";
import { runtimeMode } from "../../runtime/runtimeMode";
import {
  PLATFORM_CHANNELS,
  PLATFORM_EVENTS,
  PLATFORM_METHODS,
} from "../../realtime/platformChannels";

/** Canaux realtime consommés (figés, alignés sur les providers Studio). */
const CHANNELS = {
  // Canal DÉDIÉ à la debug bar (≠ `nodefony:supervision`, réservé à la page
  // Supervision) : mêmes sondes process, ticker séparé côté serveur → la barre,
  // présente en permanence en dev, ne maintient PAS le canal supervision actif.
  stats: PLATFORM_CHANNELS.debugbar,
  syslog: PLATFORM_CHANNELS.syslog,
} as const;

/** Endpoint WS realtime par défaut (porté par Studio aujourd'hui, RealtimeService demain). */
const DEFAULT_PATH = "/nodefony/studio/api/realtime";
/** Base du data-plane profiler (data-plane admin `IAdminApi` namespace `profiler`). */
const DEFAULT_PROFILER_BASE = "/nodefony/profiler/api";

/**
 * Pourquoi un profil manque, dit à l'utilisateur. Le profileur ne garde ses
 * profils qu'en mémoire : un redémarrage du serveur — une sauvegarde de fichier
 * source suffit en développement — les perd tous, sans rien d'évincé.
 */
const MISSING_PROFILE_TEXT: Readonly<Record<MissingProfileCause, string>> = {
  restarted:
    "profil perdu : le serveur a redémarré depuis cette requête (une sauvegarde de fichier source suffit en développement) — le profileur ne garde ses profils qu'en mémoire.",
  cleared:
    "profil perdu : le tampon du profileur a été vidé depuis cette requête.",
  unknown:
    "profil introuvable : évincé du tampon, ou requête que le profileur ne mesure pas (outillage, hors <code>timing.tooling</code>).",
};

/** Champ numérique d'un corps JSON non typé, `null` s'il manque ou n'est pas un nombre. */
function numberField(body: unknown, key: string): number | null {
  if (typeof body !== "object" || body === null) return null;
  const value: unknown = Reflect.get(body, key);
  return typeof value === "number" ? value : null;
}
/** La recherche des Journaux de la console — le back que la vue Journaux réutilise. */
const SYSLOG_SEARCH = "/nodefony/syslog/api/logs/search";
/**
 * Ce que l'onglet Runtime lit à son ouverture — les sources mêmes de la page
 * Runtime de la console : noyau, santé, Vite, process.
 */
const RUNTIME_READS = [
  "/nodefony/kernel/api/info",
  "/nodefony/realtime/api/health",
  "/nodefony/frontend/api/vite",
  "/nodefony/kernel/api/processes",
] as const;
const HOST_ID = "nodefony-debugbar";

/** Dimensions des sparklines (unités viewBox SVG). */
const MINI_W = 58;
const MINI_H = 20;
const CHART_W = 260;
const CHART_H = 90;
const RT_POINTS = 60;

/** Borne basse de hauteur du panneau (px). */
const PANEL_H_MIN = 140;
/**
 * Hauteur par défaut = **fraction de l'écran** (≈48 % du viewport) — gros écran
 * → grand panneau, petit écran → panneau modeste. Bornée [300, 640] pour rester
 * raisonnable aux extrêmes.
 */
function defaultPanelH(): number {
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  return Math.min(640, Math.max(300, Math.round(vh * 0.48)));
}
/** Hauteur mini à l'ouverture d'un profil (waterfall confortable) ≈55 % écran. */
function detailPanelH(): number {
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  return Math.min(680, Math.max(360, Math.round(vh * 0.55)));
}

/** Onglets disponibles (ordre d'affichage). */
type TabId =
  "realtime" | "socket" | "sse" | "requests" | "perf" | "kernel" | "runtime";
const TAB_IDS: readonly string[] = [
  "realtime",
  "socket",
  "sse",
  "requests",
  "perf",
  "kernel",
  "runtime",
] satisfies TabId[];

/** Vrai si la valeur (relue du `localStorage`, donc quelconque) nomme un onglet. */
function isTabId(value: string): value is TabId {
  return TAB_IDS.includes(value);
}

/**
 * Élément le plus proche de la cible d'un événement qui répond au sélecteur.
 *
 * La cible n'est pas toujours un `Element` : un nœud texte, le document ou la
 * fenêtre n'ont pas de `closest`.
 */
function closestFrom(
  target: EventTarget | null,
  selector: string,
): HTMLElement | null {
  return target instanceof Element
    ? target.closest<HTMLElement>(selector)
    : null;
}

/** Contexte frontend injecté par le builder Vite (@nodefony/frontend) en dev. */
export interface DebugBarFrontend {
  /** Type de preset : `react19` | `vue3` | `angular` | `vanilla`. */
  framework?: string;
  /** Nom logique de l'entrée frontend (bundle). */
  name?: string;
  /**
   * Préfixe des URLs servies par Vite, reconnu par simple inclusion : le
   * chemin relayé `/_vite/<famille>` (même origine que la page), ou une
   * origine complète pour un serveur Vite joint directement.
   */
  viteOrigin?: string;
}

export interface DebugBarOptions {
  /** URL/chemin du WS realtime. Défaut : `/nodefony/studio/api/realtime`. */
  url?: string;
  /** Client realtime injectable (partage / tests). Sinon créé en interne. */
  client?: NodefonySocket;
  /** Position verticale du widget. Défaut `bottom`. */
  position?: "bottom" | "top";
  /**
   * Ouvre le panneau au montage. Défaut : l'état laissé par l'utilisateur
   * (persisté, un rafraîchissement le retrouve), fermé la première fois. Une
   * valeur explicite l'emporte.
   */
  open?: boolean;
  /** Contexte frontend (active la carte Frontend + la sonde HMR Vite). */
  frontend?: DebugBarFrontend;
  /**
   * Active le panneau Network (intercepte `fetch`/`XHR`). Défaut `true`.
   * `false` → aucun monkey-patch des globals (opt-out total).
   */
  network?: boolean;
  /** Base du data-plane profiler. Défaut `/nodefony/profiler/api`. */
  profilerBase?: string;
  /**
   * Environnement du serveur, connu AU RENDU de la page (`development`…).
   * Affiché tout de suite, sans attendre la socket — qui ne s'ouvre qu'avec le
   * panneau. Les mesures du serveur le remplacent dès qu'elles arrivent.
   */
  env?: string;
  /**
   * La requête qui a rendu la page, quand le serveur la connaît. Sa navigation
   * n'est ni `fetch` ni XHR : sans cet identifiant, la barre la liste sans
   * pouvoir en ouvrir le profil serveur.
   */
  page?: { requestId?: string };
}

/**
 * L'explication de chaque valeur de l'onglet Noyau — courte, au survol et au
 * focus. Une seule table : le libellé affiché est la clé.
 */
const KERNEL_HELP: ReadonlyMap<string, string> = new Map([
  [
    "bundle",
    "Lu dans le bundle (import.meta.env.DEV, posé par le bundler de l'application) — jamais deviné. Sans preuve de développement : production.",
  ],
  [
    "serveur",
    "Le mode que le serveur annonce à l'accueil de la socket. Il ne l'annonce qu'hors production : son silence vaut production.",
  ],
  [
    "console",
    "Détaillée quand le bundle est de développement OU que le serveur annonce un mode hors production : badge, détail replié, raccourcis nodefony.*. Sinon une ligne.",
  ],
  [
    "réseau",
    "navigator.onLine. Hors ligne, la socket attend le retour du réseau pour se reconnecter.",
  ],
  [
    "page",
    "L'origine de la page : celle que portent ses cookies et ses requêtes.",
  ],
  [
    "compte",
    "Reconnu par le SERVEUR à l'accueil de la socket (realtime:welcome), d'après la session ou le jeton — le navigateur ne le décide jamais.",
  ],
  ["rôles", "Les rôles de ce compte, tels que le serveur les a résolus."],
  [
    "peut",
    "Ce que le serveur offre à CE compte : canaux à écouter, actions à appeler. Un abonnement hors de cette liste est refusé.",
  ],
  ["vu par", "La socket dont l'accueil a été lu."],
  [
    "clé de session",
    "Donnée par l'application (kernel.setIdentity). La changer coupe et rouvre la socket : rien ne part avec le jeton du compte précédent.",
  ],
  [
    "application",
    "Nom donné au noyau (option name) ; « CLIENT KERNEL » si l'application n'en donne pas.",
  ],
  [
    "état",
    "créé → démarrage (boot) → prêt → terminé. Prêt : l'application peut s'afficher, socket ouverte ou non.",
  ],
  ["démarrée à", "Appel à boot()."],
  [
    "prête en",
    "Délai de boot() à prêt — inclut l'ouverture de la socket quand elle s'ouvre au démarrage.",
  ],
  ["terminée à", "terminate() : départ de la page, ou appel de l'application."],
  [
    "annonce",
    "Badge et détail replié dans la console du navigateur (option banner).",
  ],
  ["services", "Services composés par le noyau — kernel.get(nom)."],
  [
    "socket",
    "État de la socket du noyau. Le bouton « Mesures » de la barre règle le FLUX, pas la connexion.",
  ],
  [
    "s'ouvre",
    "Option connectOnBoot. false : socket authentifiée, elle attend setIdentity — jamais anonyme.",
  ],
  [
    "origine",
    "Option realtime : socket créée par le noyau, fournie par l'application, ou aucune.",
  ],
  [
    "sockets",
    "Les sockets temps réel ouvertes par la page — la barre compte la sienne.",
  ],
  [
    "flux SSE",
    "Les flux Server-Sent Events vus par l'intercepteur réseau de la barre.",
  ],
  [
    "noyaux",
    "Les NodefonyKernel publiés par la page. Plus d'un : la barre montre le plus récent.",
  ],
]);

/**
 * Le libellé d'une ligne clé/valeur, avec son explication en bulle quand il en
 * a une — atteignable au clavier (`tabindex`), pas seulement au survol.
 */
function helpLabel(label: string, help?: string): string {
  return help
    ? `<span class="k help" tabindex="0" data-tip="${escapeHtml(help)}">${escapeHtml(label)}</span>`
    : `<span class="k">${escapeHtml(label)}</span>`;
}

/** `n` suivi du mot, au pluriel au-delà de 1 (0 et 1 au singulier, en français). */
function counted(n: number, word: string): string {
  return `${n} ${word}${n > 1 ? "s" : ""}`;
}

/**
 * Lignes de `describeSocket` que la carte Socket montre AILLEURS : l'adresse,
 * l'état et le format dans son en-tête, les canaux dans leur tableau.
 */
const SOCKET_ROWS_SHOWN_ELSEWHERE: ReadonlySet<string> = new Set([
  "adresse",
  "état",
  "format",
  "canaux tenus",
]);

/** Une ligne clé/valeur échappée — la même mise en forme dans chaque onglet. */
function kvHtml(
  label: string,
  value: string,
  help?: string,
  cls = "",
  full = "",
): string {
  const title = full ? ` title="${escapeHtml(full)}"` : "";
  return `<div class="kv">${helpLabel(label, help)}<span class="v ${cls}"${title}>${escapeHtml(value)}</span></div>`;
}

/** Une lecture de l'onglet Runtime : les quatre réponses, telles que reçues. */
interface IServerRead {
  state: "loading" | "ok" | "denied" | "error";
  info: unknown;
  health: unknown;
  vite: unknown;
  procs: unknown;
  /** Heure de la lecture (ms depuis l'époque). */
  at: number;
}

/** La charge d'une réponse lue — le noyau HTTP l'enveloppe parfois en `{ result }`. */
function settled(r: PromiseSettledResult<unknown> | undefined): unknown {
  if (r?.status !== "fulfilled") return null;
  return ownField(r.value, "result") ?? r.value;
}

/** Un champ texte d'une réponse (un nombre s'écrit), `""` s'il manque. */
function str(v: unknown, key: string): string {
  const x = ownField(v, key);
  return typeof x === "string" ? x : typeof x === "number" ? String(x) : "";
}

/** Un champ numérique d'une réponse, 0 s'il manque. */
function num(v: unknown, key: string): number {
  const x = ownField(v, key);
  return typeof x === "number" ? x : 0;
}

/** Un champ liste d'une réponse, vide s'il manque. */
function fieldList(v: unknown, key: string): unknown[] {
  const x = ownField(v, key);
  return Array.isArray(x) ? x : [];
}

/** La moyenne d'une série, arrondie à `digits` décimales ; 0 si vide. */
function mean(series: number[], digits: number): number {
  if (series.length === 0) return 0;
  let sum = 0;
  for (const x of series) sum += x;
  const k = 10 ** digits;
  return Math.round((sum / series.length) * k) / k;
}

/** Paliers orange / rouge des jauges de l'onglet Perf : CPU et tas en %. */
const PCT_WARN = 70;
const PCT_CRIT = 90;
/** Paliers de la boucle d'évènements, en ms. */
const LOOP_WARN = 50;
const LOOP_CRIT = 200;

/**
 * La ligne « seuils » d'une carte, tirée des MÊMES paliers que la couleur de
 * sa jauge : le texte ne peut plus dire autre chose que ce que l'écran colore.
 */
function thresholdsHtml(warn: number, crit: number, unit: string): string {
  return kvHtml(
    "seuils",
    `${warn} · ${crit} ${unit}`,
    `Orange à partir de ${warn} ${unit}, rouge à ${crit} ${unit}.`,
  );
}

/**
 * Ce que le navigateur sait du chargement de cette page (Navigation Timing) —
 * lu, jamais mesuré : la barre n'ajoute aucun observateur.
 */
function pageTimingHtml(): string {
  // Les classes manquent hors navigateur (jsdom) : un `instanceof` sur un nom
  // absent LÈVE, d'où la garde `typeof` AVANT de les nommer.
  const none = noteHtml("Ce navigateur ne rend pas le minutage de la page.");
  if (
    typeof performance === "undefined" ||
    typeof PerformanceNavigationTiming === "undefined" ||
    typeof PerformanceResourceTiming === "undefined"
  )
    return none;
  const nav = performance.getEntriesByType("navigation")[0];
  if (!(nav instanceof PerformanceNavigationTiming)) return none;
  const ms = (x: number): string => `${Math.round(x)} ms`;
  let bytes = 0;
  const res = performance.getEntriesByType("resource");
  for (const r of res)
    if (r instanceof PerformanceResourceTiming) bytes += r.transferSize;
  return [
    kvHtml(
      "réponse",
      ms(nav.responseStart - nav.startTime),
      "Du départ de la navigation au premier octet de la réponse.",
    ),
    kvHtml(
      "DOM prêt",
      nav.domContentLoadedEventEnd > 0
        ? ms(nav.domContentLoadedEventEnd - nav.startTime)
        : "en cours",
      "DOMContentLoaded : le document est analysé, ses scripts différés ont tourné.",
    ),
    kvHtml(
      "chargée",
      nav.loadEventEnd > 0 ? ms(nav.loadEventEnd - nav.startTime) : "en cours",
      "Évènement load : feuilles, images et scripts de la page reçus.",
    ),
    kvHtml(
      "ressources",
      `${res.length} · ${formatBytes(bytes)}`,
      "Fichiers chargés depuis l'ouverture de la page, et leur poids transféré — 0 octet pour un fichier pris dans le cache.",
    ),
  ].join("");
}

/** La carte « Noyau » d'une page qui n'en compose pas — et la ligne pour en avoir un. */
const NO_KERNEL = `<p class="rnote">Cette page ne compose pas de noyau client : elle emploie ses briques seules, ce qui est permis.</p><p class="rnote">Pour le composer : <code>new NodefonyKernel({ realtime: { url } })</code>, passé au fournisseur du front (<code>kernel={…}</code>). Il démarre l'application, porte le compte et tient la socket.</p>`;

/** Une phrase d'état à la place d'un contenu absent. */
function noteHtml(text: string): string {
  return `<p class="rnote">${escapeHtml(text)}</p>`;
}

/** Les rôles des process de développement, en français. */
const ROLE_LABEL: Record<string, string> = {
  supervisor: "superviseur",
  server: "serveur",
  vite: "vite",
  master: "master",
  worker: "worker",
};

/** Ce que dit chaque préférence de la barre — la clé seule ne parle à personne. */
const LS_LABEL: Record<string, string> = {
  version: "format",
  visible: "barre affichée",
  min: "barre réduite",
  side: "côté de la pastille",
  open: "panneau ouvert",
  tab: "onglet ouvert",
  h: "hauteur du panneau",
  live: "temps réel",
};

/** Les préférences gardées, une ligne chacune, valeur relue à l'instant. */
function prefRows(): string {
  return Object.entries(LS)
    .map(([k, key]) => kvHtml(LS_LABEL[k] ?? k, lsGet(key, "—"), key))
    .join("");
}

/** La carte « Ce serveur » : le mode, puis l'identité lue du noyau. */
function serverHtml(info: unknown, health: unknown, since: number): string {
  const env = str(info, "environment");
  const mode = runtimeMode(
    env,
    ownField(health, "cluster") === true ? num(health, "instanceCount") : null,
  );
  const git = ownField(info, "git");
  return [
    `<div class="rmode"><span class="dot ok" aria-hidden="true"></span>${escapeHtml(mode.label)}${mode.vite ? " · Vite / HMR" : ""}</div>`,
    `<div class="rsub">${escapeHtml(mode.role)}</div>`,
    kvHtml(
      "environnement",
      ownField(info, "debug") === true ? `${env} · debug` : env,
    ),
    kvHtml("version", str(info, "version")),
    kvHtml("node", `${str(info, "node")} · ${str(info, "platform")}`),
    kvHtml(
      "pid",
      `${str(info, "pid")} · depuis ${formatUptime(num(info, "uptime") + since)}`,
    ),
    kvHtml("domaine", str(info, "domain")),
    kvHtml(
      "git",
      `${str(git, "branch") || "?"} @ ${str(git, "commit") || "?"}`,
    ),
    kvHtml("modules", str(info, "modules"), "Modules chargés par le noyau."),
  ].join("");
}

/** La carte « Process » : la topologie de développement, comme `nodefony status`. */
function procsHtml(report: unknown, procs: unknown[]): string {
  if (report === null) return noteHtml("Lecture des process indisponible.");
  if (ownField(report, "supported") === false)
    return noteHtml("Ce système ne permet pas de lister les process.");
  if (ownField(report, "devMode") === false)
    return noteHtml(
      "Production : un process unique, ni superviseur ni Vite. La topologie multi-process se lit dans la page Cluster de la console.",
    );
  if (procs.length === 0)
    return noteHtml("Aucun process de développement détecté.");
  const rows = procs
    .map(
      (p) =>
        `<tr><td>${escapeHtml(ROLE_LABEL[str(p, "role")] ?? str(p, "role"))}</td><td>${str(p, "pid")}</td><td>${formatBytes(num(p, "rssKb") * 1024)}</td><td>${num(p, "cpu")} %</td><td>${formatUptime(num(p, "uptimeSec"))}</td><td class="d">${escapeHtml(str(p, "detail"))}</td></tr>`,
    )
    .join("");
  const ports = fieldList(report, "ports")
    .map(
      (x) =>
        `<span><span class="dot ${ownField(x, "listening") === true ? "ok" : ""}" aria-hidden="true"></span>${str(x, "port")}</span>`,
    )
    .join("");
  const warnings = fieldList(report, "warnings")
    .map(
      (w) =>
        `<div class="tag">⚠ ${escapeHtml(typeof w === "string" ? w : str(w, "message"))}</div>`,
    )
    .join("");
  return `<table class="rtab"><thead><tr><th>rôle</th><th>pid</th><th>mémoire</th><th>cpu</th><th>depuis</th><th>détail</th></tr></thead><tbody>${rows}</tbody></table><div class="rports"><span class="k">ports</span>${ports}</div>${warnings}`;
}

/** La carte « Vite » : un serveur par famille de plugins, et ce qu'il sert. */
function viteHtml(report: unknown, bundles: unknown[]): string {
  if (bundles.length === 0)
    return noteHtml(
      "Pas de Vite : l'interface vient du bundle compilé (manifest.json).",
    );
  const rows = bundles
    .map((b) => {
      const entries = fieldList(b, "entries");
      const kinds = new Map<string, number>();
      for (const e of entries) {
        const t = str(e, "type");
        kinds.set(t, (kinds.get(t) ?? 0) + 1);
      }
      const served = [...kinds]
        .map(([t, n]) => (n > 1 ? `${t} ×${n}` : t))
        .join(" · ");
      const restarts = num(b, "restartCount");
      return `<div class="vrow" tabindex="0" data-tip="${escapeHtml(entries.map((e) => str(e, "entryName")).join(", "))}"><span class="dot ${str(b, "state") === "ready" ? "ok" : "warn"}" aria-hidden="true"></span><b>${escapeHtml(str(b, "family"))}</b><span>${escapeHtml(str(b, "origin"))}</span><span>${escapeHtml(served)}${restarts > 0 ? ` · ${restarts} redémarrage(s)` : ""}</span></div>`;
    })
    .join("");
  return `${rows}<div class="tag">Vite ${escapeHtml(str(report, "vite"))} — un serveur par famille de plugins ; le navigateur y prend les assets et le HMR.</div>`;
}

/** Un onglet de connexion : pastille d'état et chemin ; l'adresse en bulle. */
function connTab(
  key: string,
  label: string,
  state: "ok" | "warn" | "",
  selected: string,
  title: string,
): string {
  return `<button type="button" data-conn="${escapeHtml(key)}" aria-pressed="${key === selected}" data-tip="${escapeHtml(title)}"><span class="dot ${state}" aria-hidden="true"></span>${escapeHtml(label)}</button>`;
}

/** Le chemin d'une adresse de socket — l'hôte est le même pour toutes. */
function socketPath(url: string | null): string {
  if (url === null) return "?";
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/** Clé STABLE d'une trame du journal — survit à la reconstruction de la liste. */
function frameKey(f: RealtimeFrame): string {
  return `${f.ts}:${f.dir}:${f.id ?? ""}:${f.kind}`;
}

/** La charge d'une trame, mise en forme — au dépliage seulement. */
function payloadText(f: RealtimeFrame): string {
  return f.payload === undefined ? "—" : JSON.stringify(f.payload, null, 2);
}

function kernelHelp(label: string): string | undefined {
  return KERNEL_HELP.get(label);
}

/** L'état du noyau, en français — le code (`ready`…) reste dans l'infobulle des outils. */
const KERNEL_STATE_LABEL: Readonly<Record<string, string>> = {
  created: "créé",
  booting: "démarrage",
  ready: "prêt",
  terminated: "terminé",
};

/** Les événements du noyau, dits en clair — le nom d'API reste en infobulle. */
const KERNEL_EVENT_LABEL: Readonly<Record<string, string>> = {
  onBoot: "démarrage",
  onReady: "prêt",
  onIdentityChange: "compte",
  onVisibility: "à l'écran",
  onOnline: "réseau",
  onTerminate: "terminé",
};

/**
 * Le logo Nodefony (`src/nodefony/assets/nodefony-logo.svg`), en ligne :
 * coordonnées arrondies au dixième — invisible à 18 px, et plus léger dans
 * le bundle de chaque application qui monte la barre.
 */
const NODEFONY_LOGO = `<svg class="nflogo" viewBox="0 0 107 170.4" aria-hidden="true"><path fill="#0067ba" d="M0 85.2C0 42.7 52.7 13.6 86.7 0C90.8 0.4 94.8 1.8 98.3 3.9C79.8 12.7 61.7 21.2 45.8 34.1C30 47 16.4 64.3 16.4 85.2C16.4 106.1 30 123.4 45.8 136.3C61.7 149.2 79.8 157.7 98.3 166.5C94.8 168.6 90.8 170 86.7 170.4C52.7 156.8 0 127.7 0 85.2Z"/><path fill="#448438" d="M33.1 85.2C33.1 56 68 35.3 91.7 25.6C95.2 26.7 99.3 28.3 102.6 30.2C81.3 40 49.3 58.1 49.3 85.2C49.3 112.3 81.3 130.4 102.6 140.2C99.3 142.1 95.2 143.8 91.7 144.9C68 135.1 33.1 114.4 33.1 85.2Z"/><path fill="#00a0f2" d="M64.7 85.2C64.7 68.7 82.2 57.6 95.7 51.6C99.6 52.5 103.4 54.6 107 56.4C101.4 60.1 95.3 63 90.3 67.6C85.2 72.2 81.3 78.5 81.3 85.2C81.3 91.9 85.2 98.2 90.3 102.8C95.3 107.4 101.4 110.3 107 114C103.4 115.8 99.6 117.9 95.7 118.8C82.2 112.8 64.7 101.7 64.7 85.2Z"/></svg>`;

/** Une clé de compte abrégée pour l'œil (souvent un UUID) — la complète va en infobulle. */
function shortKey(key: string): string {
  return key.length > 14 ? `${key.slice(0, 6)}…${key.slice(-5)}` : key;
}

/** Le nom de l'environnement, en français — le code reste dans l'infobulle. */
const ENV_LABEL: Readonly<Record<string, string>> = {
  development: "développement",
  production: "production",
  test: "test",
  staging: "pré-production",
};

/** Métadonnées d'affichage par framework (couleur de marque officielle). */
const FRAMEWORKS: Record<string, { label: string; color: string }> = {
  react19: { label: "React 19", color: "#61dafb" },
  react: { label: "React", color: "#61dafb" },
  vue3: { label: "Vue 3", color: "#42b883" },
  vue: { label: "Vue", color: "#42b883" },
  angular: { label: "Angular", color: "#dd0031" },
  vanilla: { label: "Vanilla", color: "#f7df1e" },
};

/**
 * Feuille de la barre, adoptée dans son Shadow DOM par `adoptStyles`.
 *
 * Exportée pour les tests seulement : le sous-chemin `nodefony/debugbar` ne la
 * réexporte pas. Un navigateur à feuilles construites (jsdom compris) ne garde
 * de ce texte que les règles VALIDES — seul le texte source dit si un `//`
 * glissé dans la chaîne a fait sauter la règle suivante.
 */
export const STYLES =
  `
:host { all: initial; --ui: system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  --blue:#0067ba; --blue2:#3aa0ff; --orange:#ff8a3d; --ok:#36b37e; --warn:#ffab00;
  --crit:#ff5630; --info:#4c9aff; --muted:#8a9099; --line:#2a2e36; --card:#1c1f26; }
* { box-sizing: border-box; }
` +
  // Un élément [hidden] se cache, quelle que soit la règle d'affichage de sa
  // classe : une seule règle au lieu d'une par composant.
  `
[hidden] { display: none !important; }
.bar {
  position: fixed; left: 0; right: 0; z-index: 2147483000;
  font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #e8eaed;
  ` +
  // Fond OPAQUE (pas de backdrop-filter sur le conteneur scrollable : il
  // recompositait le blur à chaque frame de scroll → lag). Blur seulement sur
  // .strip (fin, non scrollé).
  `
  background: #14161a;
  box-shadow: 0 -8px 40px rgba(0,0,0,.5);
}
.bar.bottom { bottom: 0; }
.bar.top { top: 0; }
.bar::before {
  content:""; position:absolute; left:0; right:0; height:2px;
  background: linear-gradient(90deg, var(--blue), var(--blue2), var(--orange)); opacity:.9;
}
` +
  // Le filet est IMMOBILE au repos : une animation infinie de
  // `background-position` faisait repeindre la page 60 fois par seconde,
  // sans rien à montrer (#1108). Il ne balaie que pendant une activité
  // (`markActivity`), et seulement par `transform` et `opacity`, que le
  // compositeur anime sans repeindre. Le balayage reste dans la barre :
  // `scaleX` ne déborde pas, une translation aurait débordé de l'écran.
  `
.bar.flowing::after {
  content:""; position:absolute; left:0; right:0; height:2px; pointer-events:none;
  background: linear-gradient(90deg, transparent, rgba(255,255,255,.85) 75%, transparent);
  transform-origin: left center; transform: scaleX(0);
  animation: nf-sweep 1.2s ease-out infinite;
}
.bar.bottom::before, .bar.bottom::after { top:0; }
.bar.top::before, .bar.top::after { bottom:0; }
@keyframes nf-sweep { from { transform: scaleX(0); opacity:1; } to { transform: scaleX(1); opacity:0; } }
@media (prefers-reduced-motion: reduce) { .bar.flowing::after { animation: none; display: none; } }

` +
  // Strip responsive : police (et tout le contenu en em) scale avec la largeur
  // d'écran, bornée 12→15px. Padding scale aussi.
  `
.strip { display: flex; align-items: center; gap: clamp(12px,1.1vw,20px);
  padding: clamp(8px,1vh,13px) clamp(14px,1.4vw,26px); cursor: pointer;
  font-size: clamp(12px, 0.35vw + 8px, 16px); flex-wrap: nowrap; overflow: hidden;
  background: rgba(20,22,26,.6); backdrop-filter: blur(14px) saturate(140%); }
.strip:hover { background: rgba(255,255,255,.03); }
.brand { display:flex; align-items:center; gap:8px; font-weight:800; letter-spacing:.2px; flex:none; }
.brand .logo, .minbar .mlogo { display:flex; align-items:center; flex:none; }
.nflogo { display:block; height:18px; width:auto; }
.brand .name, .minbar .mname { background: linear-gradient(90deg,#5fa04e,#3aa0ff); -webkit-background-clip:text;
  background-clip:text; -webkit-text-fill-color:transparent; }

.dot { position: relative; width: 8px; height: 8px; border-radius: 50%; background: var(--muted); flex: none; color: var(--muted); }
.dot.connected { background: var(--ok); color: var(--ok); }
.dot.connected::after, .rt.live .rt-dot::after { content:""; position:absolute; inset:0; border-radius:50%;
  background: currentColor; pointer-events:none; animation: nf-ring 2s ease-out infinite; }
@keyframes nf-ring { 0% { transform: scale(1); opacity:.6; } 70%, 100% { transform: scale(2.4); opacity:0; } }
@media (prefers-reduced-motion: reduce) { .dot.connected::after { animation: none; display: none; } }
.dot.connecting, .dot.reconnecting { background: var(--warn); color: var(--warn); }
.dot.error { background: var(--crit); color: var(--crit); }
` +
  // Fermée n'est pas en panne : une socket qu'on n'a pas encore ouverte (elle s'ouvre
  // avec le panneau) reste neutre. Le rouge est réservé à l'erreur.
  `
.dot.disconnected { background: var(--muted); color: var(--muted); }

.metric { display: flex; align-items: center; gap: 6px; white-space: nowrap; flex:none; }
.metric .k { color: var(--muted); text-transform: uppercase; font-size: .76em; letter-spacing:.5px; }
.metric .v { font-weight: 700; min-width: 2.6em; font-size: 1em; }
.mini { width: 3.8em; height: 1.35em; display:block; }
.mini polyline { fill:none; stroke-width:1.5; vector-effect:non-scaling-stroke; }
.chip { display:flex; align-items:center; gap:6px; padding:.2em .7em; border-radius:11px; flex:none;
  background:#22262e; font-weight:700; font-size:.92em; white-space:nowrap; }
.chip .k { color: var(--muted); font-size:.82em; text-transform:uppercase; }
.chip .hmrv { color: var(--orange); }
.spacer { flex: 1 1 auto; min-width: 8px; }
.card > .ttl.sk-head { font-size:12px; color:#e6e9ee; margin-bottom:11px; padding-bottom:8px; border-bottom:1px solid var(--line); }
.fmts { display:inline-flex; gap:6px; }
.sk-head { gap:8px; } .sk-url { font-weight:700; text-transform:none; letter-spacing:0; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.sk-state { text-transform:none; letter-spacing:0; font-weight:700; white-space:nowrap; }
.sk-ch { width:100%; table-layout:fixed; border-collapse:collapse; margin-top:8px; }
.sk-ch th { text-align:left; font-weight:400; color:var(--muted); padding:4px 6px 4px 0; border-bottom:1px solid var(--line); }
.sk-ch th:first-child { width:38%; } .sk-ch th:last-child { width:5.5em; text-align:right; padding-right:0; }
.sk-ch th .k { color:inherit; } .sk-ch th .muted { margin-left:4px; }
.sk-ch td { padding:3px 6px 3px 0; vertical-align:baseline; border-bottom:1px solid color-mix(in srgb, var(--line) 55%, transparent); }
.sk-ch td.c { font:11px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.sk-ch td.p { font-weight:600; overflow-wrap:anywhere; } .sk-ch td.p.muted { font-weight:400; }
.sk-ch td.ver { color:var(--muted); text-align:right; white-space:nowrap; padding-right:0; font-size:.92em; }
.sk-ch tr:last-child td { border-bottom:0; }
.fmt { display:inline-flex; align-items:center; padding:.15em .65em; border-radius:9px; border:1px solid; font-size:10.5px; font-weight:800; letter-spacing:.4px; text-transform:lowercase; }
.fmt.bin { color:var(--blue2); border-color:rgba(58,160,255,.5); background:rgba(58,160,255,.12); }
.fmt.txt { color:#c9ced6; border-color:var(--line); background:#22262e; }
.fmt.codec { color:#c4b5fd; border-color:rgba(167,139,250,.5); background:rgba(167,139,250,.12); }
.fmt.pres { color:var(--ok); border-color:color-mix(in srgb, var(--ok) 50%, transparent); background:color-mix(in srgb, var(--ok) 12%, transparent); padding:0 .5em; font-size:9.5px; }
.ok{color:var(--ok)} .warn{color:var(--warn)} .crit{color:var(--crit)} .info{color:var(--info)} .muted{color:var(--muted)} .blue{color:var(--blue2)}
.spark.ok{stroke:var(--ok)} .spark.warn{stroke:var(--warn)} .spark.crit{stroke:var(--crit)} .spark.rt{stroke:var(--blue2)}
.area.ok{fill:rgba(54,179,126,.12)} .area.warn{fill:rgba(255,171,0,.14)} .area.crit{fill:rgba(255,86,48,.16)} .area.rt{fill:rgba(58,160,255,.16)}

` +
  // ── Panneau : resize + onglets + panes ────────────────────────────────────
  `
.panelwrap { display:none; flex-direction:column; border-top:1px solid var(--line); }
.bar.open .panelwrap { display:flex; }
.resize { height:8px; cursor:ns-resize; display:flex; align-items:center; justify-content:center;
  flex:none; background:rgba(255,255,255,.015); }
.resize::after { content:""; width:42px; height:3px; border-radius:2px; background:var(--line); transition:background .15s; }
.resize:hover::after { background:var(--blue2); }
.tabs { display:flex; gap:2px; padding:0 8px; flex:none; border-bottom:1px solid var(--line);
  overflow-x:auto; scrollbar-width:none; }
.tabs::-webkit-scrollbar { display:none; }
.tab { padding:7px 12px; font:inherit; font-size:11px; font-weight:700; color:var(--muted);
  cursor:pointer; border:0; background:none; border-bottom:2px solid transparent;
  text-transform:uppercase; letter-spacing:.4px; white-space:nowrap; display:flex; align-items:center; gap:5px; }
.tab:hover { color:#fff; }
.tab.active { color:#fff; border-bottom-color:var(--blue2); }
.tab .tcount { font-size:9px; padding:0 5px; border-radius:8px; background:#22262e; color:var(--muted); }
.tab.active .tcount { background:rgba(58,160,255,.25); color:#fff; }
.tab .tcount.crit { background:rgba(255,86,48,.3); color:#fff; }
.panes { overflow:hidden; }
.pane { display:none; height:100%; overflow:auto; padding:14px; contain:content; }
.pane.active { display:block; }
.cards { display:grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap:14px; align-items:start; }
.card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:11px 13px; }
.card.hero { border-color: rgba(58,160,255,.35);
  background: linear-gradient(160deg, rgba(0,103,186,.16), rgba(28,31,38,.7) 60%); }
` +
  // Intitulés de carte, PAS des titres : la barre se superpose à une page qui a son
  // propre plan (h1, h2…) ; des <h4> s'y inséraient en sautant des niveaux (axe :
  // heading-order). Un outil superposé ne touche pas au plan de l'application.
  `
.card > .ttl { margin:0 0 9px; font-size:10px; letter-spacing:1px; text-transform:uppercase; color:var(--muted); font-weight:800; display:flex; gap:6px; align-items:center; }

.hero .big { font-size:30px; font-weight:800; line-height:1; letter-spacing:-.5px;
  background:linear-gradient(90deg,var(--blue2),var(--orange)); -webkit-background-clip:text; background-clip:text; -webkit-text-fill-color:transparent; }
.hero .big small { font-size:12px; -webkit-text-fill-color:var(--muted); color:var(--muted); font-weight:700; margin-left:4px; }
.hero svg { width:100%; height:38px; display:block; margin:6px 0 8px; }
.hero polyline { fill:none; stroke-width:1.75; vector-effect:non-scaling-stroke; }
.tag { margin-top:9px; padding-top:8px; border-top:1px solid var(--line); color:var(--muted);
  font-size:10px; line-height:1.5; }
.tag b { color:#cfd3d8; }

.chart { margin-bottom:10px; } .chart:last-child { margin-bottom:0; }
.chart .hd { display:flex; justify-content:space-between; align-items:baseline; margin-bottom:2px; }
.chart .val { font-weight:700; font-size:13px; }
.chart .peak { color:var(--muted); font-size:9px; }
.chart svg { width:100%; height:${CHART_H}px; display:block; }
.chart polyline { fill:none; stroke-width:1.5; vector-effect:non-scaling-stroke; }

.kv { display:flex; justify-content:space-between; gap:8px; padding:2px 0; }
.kv .k { color:var(--muted); } .kv .v { font-weight:600; text-align:right; overflow:hidden; text-overflow:ellipsis; }

` +
  // ── Barre d'outils de l'onglet Requêtes ──────────────────────────────────
  // AUCUN style à elle : une puce y est le badge du bandeau (« développement »,
  // « client · prêt ») — fond, filet, rayon, police capitale, point d'état de
  // 6 px. Un filtre allumé a le point vert et le texte vert du badge
  // « développement » ; éteint, le point et le texte gris. Les outils (pause,
  // copie, vider) et la recherche sont le contrôle segmenté du bandeau.
  // Le SURVOL doit se voir d'un coup d'œil : fond nettement éclairci ET filet
  // clair, pas une nuance de gris sur du gris. Focus clavier : anneau vert.
  // Cible de 24 px au moins (WCAG 2.5.8).
  `
.counts { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px; }
.counts .spacer { flex:1 1 auto; }
.counts .chip { display:flex; align-items:center; gap:6px; min-height:24px; padding:.25em .7em; border-radius:11px;
  font:700 10.5px/1 var(--ui); letter-spacing:.5px; text-transform:uppercase;
  color:#c4c9d1; background:#22262e; border:1px solid var(--line); margin:0; }
.counts .chip .k { color:#a3aab4; font-size:inherit; text-transform:inherit; font-weight:600; }
.chip.sevf { cursor:pointer; color:#a3aab4; transition: border-color .12s, background .12s, color .12s; }
.chip.sevf::before { content:""; width:6px; height:6px; border-radius:50%; background:#5b6270; flex:none; }
.chip.sevf:hover { background:#323844; border-color:#7a8291; color:#fff; }
.chip.sevf:active { background:#3b4250; }
.chip.sevf.on { color:#7fd3ac; }
.chip.sevf.on::before { background:var(--ok); }
.chip.sevf.on:hover { color:#a6e6c8; border-color:#5fbf93; }
.chip.sevf:focus-visible { outline:2px solid var(--ok); outline-offset:2px; }
.filterhint { color:#a3aab4; font:500 11px/1 var(--ui); }
.search { font:500 12px/1 var(--ui); color:#e8eaed; background:#1a1d23;
  border:1px solid var(--line); border-radius:8px; padding:0 10px; height:28px; min-width:140px; max-width:240px;
  transition: border-color .12s, background .12s; }
.search:hover { border-color:#7a8291; background:#20242b; }
.search:focus-visible { outline:2px solid var(--ok); outline-offset:1px; }
.search::placeholder { color:#a3aab4; }
.toolbtn { font:600 13px/1 var(--ui); color:#b8bec8; background:#1a1d23;
  border:1px solid var(--line); border-radius:8px; min-width:28px; height:28px; padding:0 8px; cursor:pointer;
  display:inline-flex; align-items:center; justify-content:center;
  transition: border-color .12s, background .12s, color .12s; }
.toolbtn:hover { color:#fff; background:#323844; border-color:#7a8291; }
.toolbtn:active { background:#3b4250; }
.toolbtn.on, .toolbtn[aria-pressed="true"] { color:#7fd3ac; border-color:#5fbf93; background:rgba(54,179,126,.14); }
@media (prefers-reduced-motion: reduce) { .chip.sevf, .toolbtn, .search { transition:none; } }
.pane .counts .toolbtn[data-tip]::after { left:auto; right:0; }
.vseg { display:flex; align-items:stretch; flex:none; border:1px solid var(--line); border-radius:8px; background:#1a1d23; overflow:hidden; }
.vseg button { font:600 12px/1 var(--ui); color:#b8bec8; background:transparent; border:0; margin:0;
  height:28px; padding:0 12px; cursor:pointer; transition: background .12s, color .12s; }
.vseg button + button { border-left:1px solid var(--line); }
.vseg button:hover { background:#323844; color:#fff; }
.vseg button[aria-pressed="true"] { color:#fff; background:rgba(58,160,255,.22); }
.vseg button:focus-visible { outline:2px solid var(--ok); outline-offset:-2px; }
.req.srv .path { color:#c4c9d1; }
` +
  // ── Flux fenêtré (feedView.ts) ───────────────────────────────────────────
  // Lignes de hauteur FIXE (24 px) : c'est ce qui rend le fenêtrage exact, et
  // c'est la cible minimale d'un pointeur. Positionnées par transform — aucune
  // mise en page. Une requête : chevron, méthode, chemin, statut, durée, nombre
  // de lignes serveur ; dépliée, ses lignes suivent EN RETRAIT, sous un filet
  // qui les rattache à elle. Une ligne orpheline garde le format du journal.
  `
.pane.logp.active { display:flex; flex-direction:column; padding:10px 14px 12px; overflow-x:hidden; }
.logbody { flex:1; min-height:0; display:flex; gap:10px; }
.feedbox { position:relative; flex:1; min-width:0;
  display:flex; flex-direction:column; border:1px solid var(--line); border-radius:8px; overflow:hidden; background:#111317; }
.feedscroll { position:relative; flex:1; min-height:0; overflow-y:auto; overflow-x:hidden;
  contain:strict; overscroll-behavior:contain; outline:none; }
.feedscroll:focus-visible { box-shadow: inset 0 0 0 2px var(--ok); }
.feedspacer { width:1px; }
.feedlayer { position:absolute; top:0; left:0; right:0; }
.row { position:absolute; top:0; left:0; right:0; height:24px; display:grid;
  gap:10px; align-items:center; padding:0 10px; border-left:2px solid transparent; cursor:pointer;
  font-size:11.5px; line-height:24px; }
.row.odd { background:rgba(255,255,255,.022); }
.row:hover { background:rgba(255,255,255,.07); }
.row.sel { background:rgba(58,160,255,.18); }
.row:focus-visible { outline:2px solid var(--ok); outline-offset:-2px; }
.req { grid-template-columns: 24px 52px minmax(0,1fr) 44px 64px 70px; padding-left:4px; font-weight:600; }
.req.err .path { color:#ffb4a6; }
.req .chev { width:24px; height:24px; display:flex; align-items:center; justify-content:center; border-radius:5px;
  color:#c4c9d1; font-size:15px; transition: transform .12s ease; }
.req .chev:hover { background:#2a2f38; color:#fff; }
.req .chev.open { transform: rotate(90deg); }
.req .chev.none { pointer-events:none; }
.req .method { text-align:center; font-weight:800; font-size:9.5px; line-height:16px;
  border-radius:5px; text-transform:uppercase; color:#0b0d10; background:var(--muted); }
.req .method.get { background:var(--blue2); } .req .method.post { background:var(--ok); }
.req .method.put, .req .method.patch { background:var(--orange); }
.req .method.delete { background:#ff7452; }
.req .method.ws { background:#b48cff; }
.req .path { color:#e8eaed; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.req .status { text-align:center; font-weight:800; font-size:10.5px; }
.req .status.s2 { color:var(--ok); } .req .status.s3 { color:var(--info); }
.req .status.s4 { color:var(--warn); } .req .status.s5 { color:#ff7452; }
.req .status.sp { color:#a3aab4; }
.req .dur { text-align:right; color:#a3aab4; font-size:10.5px; font-variant-numeric:tabular-nums; }
.req .count { text-align:right; color:#9ecbff; font-size:10.5px; font-weight:400; }
.log { grid-template-columns: 88px 62px 120px minmax(0,1fr) 70px; }
.log.child { padding-left:34px; background:rgba(58,160,255,.035);
  background-image: linear-gradient(#3a404b,#3a404b); background-size:1px 100%; background-position:15px 0; background-repeat:no-repeat; }
.log.child.sel { background-color:rgba(58,160,255,.18); }
.log.t-crit { border-left-color:var(--crit); }
.log.t-warn { border-left-color:var(--warn); }
.log .ts { color:#a3aab4; font-variant-numeric:tabular-nums; }
.log .sev { font:700 9.5px/1 var(--ui); letter-spacing:.4px; text-transform:uppercase; }
.log .sev.muted { color:#a3aab4; }
.log .sev.crit { color:#ff7452; }
.log .mod { color:#a3aab4; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.log .txt { color:#e8eaed; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.log .rid { color:#a3aab4; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; text-align:right; }
.feedjump { position:absolute; top:8px; left:50%; transform:translateX(-50%); z-index:2; height:28px; padding:0 12px; border-radius:999px;
  font:600 12px/1 var(--ui); color:#fff; cursor:pointer;
  background:#0067ba; border:1px solid #3aa0ff; box-shadow:0 4px 16px rgba(0,0,0,.45); }
.feedjump:hover { background:#0a78d1; }
.feedjump:focus-visible { outline:2px solid var(--ok); outline-offset:2px; }
.feedempty { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; padding:0 16px; text-align:center;
  color:#a3aab4; pointer-events:none; }
.logside { width:380px; flex:none; overflow:auto; padding:10px 12px; border:1px solid var(--line);
  border-radius:8px; background:#16191e; }
.logside .logdetail { margin-bottom:10px; }
.logside.wide { width:min(56%, 760px); }
.logside .empty { color:#a3aab4; padding:6px 0; }
.sidehead { display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;
  font:600 11px/1 var(--ui); text-transform:uppercase; letter-spacing:.5px; color:#a3aab4; }
@media (max-width: 900px) { .logside { width:260px; } .log { grid-template-columns: 78px 54px 90px minmax(0,1fr) 0; } .req { grid-template-columns: 24px 48px minmax(0,1fr) 40px 56px 0; } }
@media (prefers-reduced-motion: reduce) { .req .chev { transition:none; } }
` +
  // ── Onglet Noyau ──
  `
.kv .k.help { cursor:help; text-decoration: underline dotted rgba(138,144,153,.6); text-underline-offset:3px; }
.kv .k.help:focus-visible { outline:2px solid var(--ok); outline-offset:2px; border-radius:3px; }
.tab .tdot { display:inline-block; width:6px; height:6px; border-radius:50%; background:var(--ok); margin-left:4px; vertical-align:middle; }
.strip .kchip { gap:6px; padding:.25em .7em; border:1px solid var(--line); color:#c4c9d1; }
.kchip::before { content:""; width:6px; height:6px; border-radius:50%; background:var(--muted); flex:none; }
.kchip.st-ready::before { background:var(--ok); } .kchip.st-ready .kstate { color:#7fd3ac; }
.kchip.st-booting::before { background:var(--warn); } .kchip.st-booting .kstate { color:#ffcf66; }
.kchip.st-terminated::before { background:var(--crit); } .kchip.st-terminated .kstate { color:#ff8f75; }
.kchip .word + .word::before { content:"·"; margin-right:5px; color:#4a5160; }
.chip .word { font:600 12px/1 var(--ui); letter-spacing:0; }
.strip .env-badge { font:600 11.5px/1 var(--ui); text-transform:none; letter-spacing:0; }
.kintro { margin:0 0 12px; color:#c4c9d1; font:400 12.5px/1.5 var(--ui); }
.kv .v[title] { cursor:default; }
.card code { color:#9ecbff; }
.kgrid { display:grid; gap:14px; grid-template-columns:repeat(3,minmax(0,1fr)); }
.k-con { grid-column:span 2; } .k-ev { grid-column:1 / -1; }
.kcon { display:grid; grid-template-columns:13em minmax(0,1fr) auto; gap:10px; align-items:center; padding:3px 0; }
@media (max-width:960px) { .kgrid { grid-template-columns:1fr; } .k-con { grid-column:auto; } }
.sgrid { display:grid; gap:14px; align-items:stretch;
  grid-template-columns: minmax(340px,1.2fr) minmax(0,1fr) minmax(0,1fr);
  grid-template-rows: minmax(0,1fr) auto;
  grid-template-areas: "id log log" "id st inc"; }
.sgrid.ssev { grid-template-columns:repeat(auto-fit,minmax(340px,1fr)); grid-template-rows:none; grid-template-areas:none; }
.ctabs { display:flex; flex-wrap:wrap; gap:6px; margin:0 0 12px; }
.ctabs button { display:flex; align-items:center; gap:7px; padding:6px 12px; border:1px solid var(--line); border-radius:8px;
  background:var(--card); color:#cfd3d8; font:600 12px/1.2 var(--ui); cursor:pointer; }
.ctabs button:hover { border-color:#5b6270; color:#fff; }
.ctabs button[aria-pressed="true"] { border-color:var(--blue2); background:rgba(58,160,255,.14); color:#fff; }
.ctabs button:focus-visible { outline:2px solid var(--ok); outline-offset:2px; }
.pane .dot { display:inline-block; width:7px; height:7px; background:#5b6270; }
.dot.ok { background:var(--ok); } .dot.warn { background:var(--warn); }
.rgrid { display:grid; gap:14px; align-items:stretch; grid-template-columns:minmax(300px,1fr) minmax(0,2fr);
  grid-template-areas:"srv proc" "load vite"; }
.r-srv { grid-area:srv; } .r-proc { grid-area:proc; } .r-load { grid-area:load; } .r-vite { grid-area:vite; }
` +
  // Les panneaux en cartes alignent libellé et valeur en deux colonnes ; seule
  // la largeur du libellé change d'un onglet à l'autre (--kw).
  `
.rtp .kv, .pfp .kv, .sockp .kv { display:grid; grid-template-columns:var(--kw,10em) minmax(0,1fr); gap:10px; align-items:baseline; padding:3px 0; }
.rtp .kv .k, .pfp .kv .k, .sockp .kv .k { white-space:nowrap; }
.rtp .kv .v, .pfp .kv .v, .sockp .kv .v { text-align:left; white-space:normal; overflow-wrap:anywhere; }
.sockp { --kw:13em; }
.pgrid { display:grid; gap:14px; grid-template-columns:repeat(3,minmax(0,1fr)); }
.pgrid.stale .chart { opacity:.45; }
.pfstate { display:flex; align-items:center; gap:10px; margin:0 0 12px; color:#c4c9d1; }
.pfp .chart .val { font-size:20px; }
.pf-page { margin-top:14px; }
.pfrow { display:grid; grid-template-columns:repeat(auto-fit,minmax(230px,1fr)); column-gap:24px; }
@media (max-width:960px) { .pgrid { grid-template-columns:1fr; } }
.rtp .ttl .toolbtn { text-transform:none; letter-spacing:0; }
.rtp .r-pref { margin-top:14px; }
.rtp a.toolbtn { text-decoration:none; }
.rmode { display:flex; align-items:center; gap:8px; color:#fff; font-size:15px; font-weight:700; }
.rsub, .rnote { margin:2px 0 8px; color:var(--muted); }
.rtab { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; }
.rtab th { text-align:left; color:var(--muted); font-weight:600; padding:0 10px 4px 0; }
.rtab td { padding:3px 10px 3px 0; border-top:1px solid var(--line); white-space:nowrap; }
.rtab td.d { white-space:normal; overflow-wrap:anywhere; color:var(--muted); }
.rports { display:flex; flex-wrap:wrap; gap:12px; align-items:center; margin-top:8px; }
.rports span { display:inline-flex; align-items:center; gap:5px; }
.vrow { display:grid; grid-template-columns:auto 6em minmax(0,13em) minmax(0,1fr); gap:10px; align-items:center; padding:4px 0; border-top:1px solid var(--line); }
.vrow:first-child { border-top:0; }
.rpref { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
.rtp details summary { margin-top:8px; color:var(--muted); cursor:pointer; }
@media (max-width:960px) { .rgrid { grid-template-columns:1fr; grid-template-areas:"srv" "proc" "load" "vite"; } }
.sk-log { display:flex; flex-direction:column; }
.sockp .sk-log .rtlog { flex:1 1 0; min-height:180px; max-height:none; }

.sk-id { grid-area:id; } .sk-log { grid-area:log; min-width:0; } .sk-st { grid-area:st; } .sk-inc { grid-area:inc; }
.sk-st, .sk-inc { max-height:200px; overflow:auto; }

@media (max-width:960px) { .sgrid { grid-template-columns:1fr; grid-template-areas:"id" "log" "st" "inc"; } }
.sk-st .kv { grid-template-columns:minmax(0,1fr) auto; } .sk-inc .kv { grid-template-columns:auto minmax(0,1fr); }
.sk-st .kv .v { text-align:right; }
.rtlog { max-height:300px; overflow:auto; font:11px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace; }
.rtlog summary { cursor:pointer; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.rtlog summary:focus-visible { outline:2px solid var(--ok); outline-offset:-2px; }
.rtlog pre { margin:2px 0 6px 16px; white-space:pre-wrap; word-break:break-all; color:#c4c9d0; }
.rtlog .in { color:var(--ok); } .rtlog .out { color:var(--blue2); }
.rtlog .fmean, .rtlog .flink { display:block; white-space:normal; margin-left:16px; font-family:system-ui,sans-serif; }
.rtlog .flink { color:var(--muted); }
.kev { display:grid; grid-template-columns: 96px 150px minmax(0,1fr); gap:10px; padding:3px 0; border-bottom:1px solid rgba(255,255,255,.04); }
.kev .ts { color:var(--muted); font-variant-numeric:tabular-nums; }
.kev .kn { color:#9ecbff; }
.kev .kd { color:#e8eaed; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.drow { display:flex; gap:8px; padding:1px 0; }
.drow .dk { color:var(--muted); min-width:92px; flex:none; }
.drow .dv { word-break:break-word; }

.card.fe { border-color: rgba(255,138,61,.3);
  background: linear-gradient(160deg, rgba(255,138,61,.12), rgba(28,31,38,.7) 60%); }
.fw { display:flex; align-items:center; gap:9px; margin-bottom:9px; }
.fw .badge { padding:2px 10px; border-radius:7px; font-weight:800; font-size:11px; color:#0b0d10; }
.fw .name { color:var(--muted); }
.fe .hd { display:flex; justify-content:space-between; align-items:baseline; margin-bottom:2px; }
.fe .lbl { color:var(--muted); font-size:10px; text-transform:uppercase; letter-spacing:.5px; }
.hmr-big { font-size:26px; font-weight:800; line-height:1; transition: color .2s; }
.hmr-big.hmr-flash { color: var(--orange); text-shadow: 0 0 14px rgba(255,138,61,.7); }
.fe svg { width:100%; height:34px; display:block; margin:6px 0 8px; }
.fe polyline { fill:none; stroke-width:1.75; vector-effect:non-scaling-stroke; }
.spark.fe { stroke:var(--orange); } .area.fe { fill:rgba(255,138,61,.16); }

` +
  // Badge d'environnement : une puce SOMBRE comme ses voisines, la couleur portée
  // par un point et par le texte. Un aplat vert vif tranchait sur toute la bande
  // et attirait l'œil sur l'information la moins changeante de l'écran.
  `
.env-badge { display:flex; align-items:center; gap:6px; padding:.25em .7em; border-radius:11px; flex:none;
  font-size:.76em; font-weight:700; letter-spacing:.5px; text-transform:uppercase;
  color:#c4c9d1; background:#22262e; border:1px solid var(--line); }
.env-badge::before { content:""; width:6px; height:6px; border-radius:50%; background:var(--muted); flex:none; }
.env-badge.dev::before { background:var(--ok); } .env-badge.dev { color:#7fd3ac; }
.env-badge.prod::before { background:var(--crit); } .env-badge.prod { color:#ff8f75; border-color:rgba(255,86,48,.45); }
.env-badge.test::before { background:var(--warn); } .env-badge.test { color:#ffcf66; }
.env-badge.staging::before { background:#a06bff; } .env-badge.staging { color:#c7a6ff; }
` +
  // La branche : une puce sombre comme celle de l'environnement — l'icône dit
  // « git », le nom se lit en police d'interface ; le mot « branche » est dans
  // l'infobulle. Une étiquette en majuscules + un nom en chasse fixe juraient.
  `.branch { display:flex; align-items:center; gap:6px; padding:.25em .7em; border-radius:11px; flex:none;
  max-width:220px; background:#22262e; border:1px solid var(--line); color:#c4c9d1;
  font:600 11.5px/1 var(--ui); }
.branch .ico { width:14px; height:14px; color:var(--blue2); }
.branch span:last-child { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
` +
  // Les contrôles et les indicateurs du bandeau sont de VRAIS <button> : ils
  // s'atteignent au clavier et s'annoncent. Ce bloc leur retire l'apparence
  // native que le navigateur leur donne, sans leur retirer leur nature.
  `
.strip button { font: inherit; color: inherit; background: none; border: 0; margin: 0; padding: 0; cursor: pointer; }
.strip button:focus-visible, .tab:focus-visible, .toolbtn:focus-visible {
  outline: 2px solid var(--ok); outline-offset: 2px; border-radius: 4px; }
.goto:hover .v, .goto:hover .k { color: #fff; }

` +
  // ── Infobulles ────────────────────────────────────────────────────────────
  // Maison, et non l'attribut « title » du navigateur : celui-là met environ une
  // seconde à venir, ne se style pas, et surtout n'apparaît JAMAIS au focus
  // clavier — l'aide restait donc inaccessible à qui n'utilise pas la souris.
  // Celle-ci s'ouvre au survol ET au focus, ce qui la rend utilisable par tout le
  // monde. En CSS pur : aucun script, aucun écouteur, rien à libérer.
  `
[data-tip] { position: relative; }
[data-tip]::after {
  content: attr(data-tip);
  position: absolute; bottom: calc(100% + 9px); left: 50%; transform: translateX(-50%);
  width: max-content; max-width: 280px; white-space: normal; text-align: left;
  background: #0b0b0d; color: #f2f2f2; border: 1px solid var(--line);
  border-radius: 6px; padding: 6px 9px; font-size: 11px; line-height: 1.45;
  font-weight: 400; text-transform: none; letter-spacing: 0;
  box-shadow: 0 6px 20px rgba(0,0,0,.5);
  opacity: 0; visibility: hidden; transition: opacity .12s ease; pointer-events: none; z-index: 20;
}
[data-tip]:hover::after, [data-tip]:focus-visible::after { opacity: 1; visibility: visible; }
` +
  // Barre ancrée en haut : l'infobulle bascule dessous, sinon elle sort de l'écran.
  `
.bar.top [data-tip]::after { bottom: auto; top: calc(100% + 9px); }
` +
  // Dans un panneau défilant, une infobulle ouverte AU-DESSUS est rognée par le
  // bord : elle s'ouvre dessous, alignée sur le libellé.
  `
.pane [data-tip]::after { bottom: auto; top: calc(100% + 6px); left: 0; transform: none; }
` +
  // Les bords : l'infobulle se recale pour ne pas déborder de la fenêtre.
  `
.strip > :first-child[data-tip]::after { left: 0; transform: none; }
.strip > :last-child[data-tip]::after { left: auto; right: 0; transform: none; }
@media (prefers-reduced-motion: reduce) { [data-tip]::after { transition: none; } }

` +
  // Contrôles de la barre. Trois choix, chacun contre un défaut vu à l'écran :
  // — une police d'INTERFACE, pas le monospace des mesures : un libellé de bouton
  // se lit, il ne s'aligne pas en colonne ;
  // — des icônes TRACÉES (SVG, 16 px, trait 1,6) : les glyphes de police (▴, ▁, ⇄)
  // changent de taille et de graisse d'une police à l'autre, et lisaient
  // « grossier » ;
  // — une hiérarchie : « Réduire » et « Ouvrir » sont un seul contrôle segmenté,
  // discret ; seul « Ouvrir » porte l'accent, en couleur de texte, pas en aplat.
  // Cible : 28 px de haut, au-delà des 24 px de WCAG 2.5.8.
  `
.strip button.ui, .strip .ui button { font: 600 12px/1 var(--ui); letter-spacing: 0; }
.ico { width: 16px; height: 16px; flex: none; display: block; }
.ico path { fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.seg { display: flex; align-items: stretch; flex: none; border: 1px solid var(--line);
  border-radius: 8px; background: #1a1d23; overflow: hidden; }
.strip .seg button { display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 11px;
  color: #b8bec8; transition: background .15s, color .15s; }
.strip .seg button + button { border-left: 1px solid var(--line); }
.strip .seg button:hover { background: #242933; color: #fff; }
.strip .seg button:focus-visible { outline-offset: -2px; }
.strip .seg button.toggle { color: var(--blue2); }
.strip .seg button.toggle:hover { color: #fff; background: rgba(0,103,186,.35); }
.toggle .chev { transition: transform .2s ease; }
.bar.open .toggle .chev { transform: rotate(180deg); }
` +
  // « Mesures » : UN contrôle, qui dit l'état ET le bascule. Il y en avait
  // deux — une pastille « REALTIME » (la connexion) et un interrupteur « Direct »
  // (l'abonnement) — et personne ne savait lequel lire. L'état est écrit en
  // toutes lettres à côté du nom ; la couleur ne fait que le confirmer.
  `
.strip button.rt { display:flex; align-items:center; gap:8px; height:28px; padding:0 12px 0 10px; flex:none;
  border:1px solid var(--line); border-radius:999px; background:#1a1d23; color:#b8bec8;
  transition: border-color .15s, background .15s, color .15s; }
.strip button.rt:hover { border-color:#4a5160; color:#fff; }
.rt .rt-dot { width:8px; height:8px; border-radius:50%; background:#5b6270; flex:none; }
.rt .rt-name { color:#e8eaed; }
.rt .rt-state { color:var(--muted); font-weight:500; }
.rt .rt-state::before { content:"·"; margin-right:6px; color:#4a5160; }
.strip button.rt.live { border-color:rgba(54,179,126,.55); background:rgba(54,179,126,.1); }
.rt.live .rt-dot { position:relative; background:var(--ok); color:var(--ok); }
.rt.live .rt-state { color:var(--ok); }
.strip button.rt.wait { border-color:rgba(255,171,0,.5); }
.rt.wait .rt-dot { background:var(--warn); }
.rt.wait .rt-state { color:var(--warn); }
.rt.paused .rt-dot { background:var(--blue2); }
.strip button.rt.refused { border-color:rgba(255,86,48,.55); background:rgba(255,86,48,.08); }
.rt.refused .rt-dot { background:var(--crit); }
.rt.refused .rt-state { color:var(--crit); }
.strip button.brand { display:flex; align-items:center; gap:8px; font-weight:800; letter-spacing:.2px; border-radius:7px; padding:4px 8px; margin:-4px -8px; }
.strip button.brand:hover { background:rgba(58,160,255,.12); }
@media (prefers-reduced-motion: reduce) { .toggle .chev { transition: none; } .rt.live .rt-dot::after { animation: none; display: none; } }
` +
  // Écran étroit : les libellés se replient, l'icône et le nom accessible restent.
  `
@media (max-width: 1100px) { .seg .lbl { display: none; } .strip .seg button { padding: 0 8px; } }
@media (max-width: 1440px) { .strip .mini { display: none; } }

.minbar { position:fixed; z-index:2147483000; display:none; align-items:center; gap:9px;
  min-height:36px; padding:7px 9px 7px 14px; border-radius:22px; cursor:pointer; margin:0;
  font:13px/1 ui-monospace, SFMono-Regular, Menlo, monospace; color:#e8eaed;
  background:rgba(18,20,25,.92); backdrop-filter:blur(12px);
  border:1px solid rgba(58,160,255,.45); box-shadow:0 4px 20px rgba(0,0,0,.5); }
.minbar:hover { border-color:var(--blue2); box-shadow:0 4px 26px rgba(58,160,255,.4); }
.minbar.bottom { bottom:14px; } .minbar.top { top:14px; }
.minbar.dock-left { left:14px; } .minbar.dock-right { right:14px; }
.minbar .dot.connected::after { animation:none; display:none; }
.minbar .mlogo { color:var(--orange); } .minbar .mrate { font-weight:800; }
.minbar .mbadge { font:600 11.5px/1 var(--ui); color:#c4c9d1; }
.minbar .mbadge.dev { color:#7fd3ac; } .minbar .mbadge.prod { color:#ff8f75; }
.minbar .mbadge.test { color:#ffcf66; } .minbar .mbadge.staging { color:#c7a6ff; }
.minbar .mname { font-weight:800; }
.minbar .mopen { display:flex; align-items:center; gap:4px; font:600 12px/1 var(--ui);
  color:var(--blue2); padding:4px 6px 4px 10px; border-left:1px solid var(--line); }
.minbar:hover .mopen { color:#fff; }
.minbar:focus-visible { outline:2px solid var(--ok); outline-offset:2px; }

` +
  // ── Profil serveur d'une requête (panneau latéral) ─────────────────────
  `
.det-grid { display:grid; grid-template-columns: repeat(auto-fit, minmax(160px,1fr)); gap:2px 14px; margin-bottom:10px; }
.wf { display:flex; flex-direction:column; gap:3px; }
.wf-title { color:var(--muted); font-size:10px; text-transform:uppercase; letter-spacing:.5px; margin-bottom:4px; }
.wf-row { display:flex; align-items:center; gap:8px; }
.wf-name { flex:none; width:74px; text-align:right; color:#cfd3d8; font-size:10px; }
.wf-track { flex:1; position:relative; height:14px; background:rgba(255,255,255,.04); border-radius:3px; }
.wf-bar { position:absolute; top:0; bottom:0; border-radius:3px; min-width:2px;
  box-shadow: inset 0 0 0 1px rgba(255,255,255,.12); }
.wf-ms { flex:none; width:62px; text-align:right; color:var(--muted); font-size:10px; }
.wf-bar.parse { background:#4c9aff; } .wf-bar.resolve { background:#3aa0ff; }
.wf-bar.firewall { background:#ff8a3d; } .wf-bar.init { background:#a06bff; }
.wf-bar.action { background:#36b37e; } .wf-bar.render { background:#ffab00; }
.wf-bar.send { background:#00b8d9; } .wf-bar.other { background:#8a9099; }
.wf-bar.identity { background:#ff5c8a; }
.det-loading,.det-err { color:var(--muted); padding:6px 0; } .det-err { color:var(--crit); }
.q-title { margin-top:12px; }
.det-call { margin-bottom:10px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; color:#e8eaed; }
.det-callmeta { color:#a3aab4; }
.q-list { display:flex; flex-direction:column; }
.q-row { display:flex; align-items:center; gap:10px; min-height:24px; padding:3px 0; border-bottom:1px solid rgba(255,255,255,.05); }
.q-row.frame { width:100%; background:none; border-width:0 0 1px; font:inherit; color:inherit; text-align:left; cursor:pointer; }
.q-row.frame:hover, .q-row.frame.sel { background:#323844; }
.q-sql { flex:1; min-width:0; color:#e8eaed; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-size:11px; }
.q-conn { flex:none; color:#9ecbff; font-size:10px; }
.q-meta { flex:none; color:#a3aab4; font-size:10.5px; font-variant-numeric:tabular-nums; text-align:right; min-width:52px; }
`;

function pushCap(arr: number[], v: number, cap: number): void {
  arr.push(v);
  if (arr.length > cap) arr.shift();
}

function clampH(h: number): number {
  const max = typeof window !== "undefined" ? window.innerHeight * 0.85 : 700;
  if (h < PANEL_H_MIN) return PANEL_H_MIN;
  if (h > max) return Math.round(max);
  return Math.round(h);
}

/**
 * Version du format de l'état persisté.
 *
 * Elle existe pour une raison précise : ces clés survivent aux mises à jour du
 * framework, dans un navigateur que personne ne nettoie. Le jour où l'une change
 * de sens, une valeur écrite par une version d'avant est lue comme si elle
 * disait la même chose — et la barre s'ouvre dans un état incohérent que
 * l'utilisateur ne sait pas défaire. Au changement de version, tout est purgé :
 * on perd une préférence d'affichage, ce qui ne coûte rien, plutôt que de
 * charger un état dont on ne sait rien.
 */
const LS_VERSION = "1";

/** Clés de persistance localStorage (état chrome de la barre). */
const LS = {
  /** Version du format — jamais purgée, c'est elle qui décide de la purge. */
  version: "nf.debugbar.v",
  visible: "nf.debugbar.visible",
  min: "nf.debugbar.min",
  side: "nf.debugbar.side",
  // Panneau déplié : un rafraîchissement de la page le retrouve tel quel.
  open: "nf.debugbar.open",
  tab: "nf.debugbar.tab",
  h: "nf.debugbar.h",
  // Mesures en direct OFF par défaut (perf) : opt-in via le bouton de la barre — sinon
  // la barre maintiendrait les tickers (stats + syslog) en permanence en dev.
  live: "nf.debugbar.live",
} as const;

/**
 * Toutes les clés que la barre écrit sur CE navigateur.
 *
 * Cette liste n'est pas décorative : elle est ce que la barre AFFICHE dans son
 * onglet Runtime et ce que sa purge efface. Trois choses qui doivent rester
 * d'accord, donc une seule source.
 */
function lsKeys(): string[] {
  return Object.values(LS);
}

/** Efface l'état persisté de la barre — et rien d'autre du stockage de l'app. */
function lsPurge(): void {
  try {
    for (const k of lsKeys()) localStorage.removeItem(k);
  } catch {
    /* private mode / SSR */
  }
}

/**
 * Purge l'état si le format a changé depuis la dernière visite.
 *
 * Appelée avant toute lecture — sinon on lirait justement les valeurs qu'on
 * s'apprête à jeter.
 */
function lsMigrate(): void {
  try {
    if (localStorage.getItem(LS.version) === LS_VERSION) return;
    lsPurge();
    localStorage.setItem(LS.version, LS_VERSION);
  } catch {
    /* private mode / SSR */
  }
}

function lsGet(key: string, def: string): string {
  try {
    return localStorage.getItem(key) ?? def;
  } catch {
    return def;
  }
}
function lsSet(key: string, val: string): void {
  try {
    localStorage.setItem(key, val);
  } catch {
    /* private mode / SSR */
  }
}

/**
 * Handle global exposé sur `window.__NODEFONY_DEBUGBAR__` — permet à une app
 * (ex. Studio) de piloter la visibilité de la barre auto-injectée sans la
 * remonter. Bridge entre le widget (Core) et un store applicatif.
 */
export interface DebugBarHandle {
  isVisible(): boolean;
  setVisible(v: boolean): void;
  toggle(): void;
  minimize(): void;
  restore(): void;
}

const GLOBAL_KEY = "__NODEFONY_DEBUGBAR__";

/**
 * Widget DOM. Lazy : ne construit le Shadow DOM qu'au `mount()`. Idempotent
 * (un seul `#nodefony-debugbar` par page).
 */
export class DebugBar {
  private readonly client: NodefonySocket;
  private readonly model = new DebugBarModel();
  private readonly url: string;
  private readonly position: "bottom" | "top";
  private readonly startOpen: boolean;
  private readonly ownClient: boolean;
  private readonly frontend: DebugBarFrontend | null;

  private host: HTMLElement | null = null;
  private bar: HTMLElement | null = null;
  // Chrome persistant (localStorage) : visible / réduit en chip / côté du dock.
  private visible: boolean;
  private minimized: boolean;
  private side: "left" | "right";
  private activeTab: TabId;
  private panelH: number;
  // Mesures en direct (abonnements stats+syslog) — OFF par défaut (perf), opt-in bouton.
  private live: boolean;
  /** dispose des abonnements realtime (null quand OFF). */
  private liveOff: (() => void) | null = null;
  private rafPending = false;
  /**
   * Filtres des lignes serveur — les MÊMES que le Direct de la console : INFO et plus
   * grave à l'ouverture (DEBUG à un clic), trafic de la console et de Vite
   * masqué, lignes du framework visibles.
   */
  private readonly feedSevs = new Set<number>([0, 1, 2, 3, 4, 5, 6]);
  private feedHideConsole = true;
  private feedHideFramework = false;
  /** Recherche courante, déjà en minuscules (comparée telle quelle). */
  private feedQuery = "";
  /**
   * Affichage suspendu. Les entrées continuent d'arriver dans le modèle : à la
   * reprise, la liste se reconstruit complète — mettre en pause ne fait pas
   * perdre ce qui s'est passé pendant, ce qui serait le pire des deux mondes.
   */
  private feedPaused = false;
  /**
   * Le requestId que la barre pose sur SES appels (`X-Request-Id`) : ses lignes
   * se reconnaissent avant même que le serveur ne les écrive. Sans lui, chaque
   * relecture des Journaux faisait écrire des lignes qui relançaient une
   * relecture — toutes les 1,5 s, sans fin.
   */
  private readonly ownId = `${TOOLING_REQUEST_ID_PREFIX}${Math.random().toString(36).slice(2, 8)}-`;
  private ownSeq = 0;
  /**
   * Ce que la pause fige : les appels et le dernier rang des lignes reçues au
   * moment de la pause. La pause gèle ce qui ARRIVE, jamais ce que l'on fait —
   * déplier, vider, filtrer, chercher s'appliquent sur cet instantané. `null`
   * hors pause (rien d'alloué).
   */
  private frozen: { net: NetEntry[]; seq: number } | null = null;
  /** Le jeu affiché est REMPLACÉ (filtre, recherche, vider) : la vue revient au flux. */
  private feedDirty = false;
  /** Le flux a changé sans être remplacé (requête mise à jour, ligne dépliée). */
  private flowChanged = false;
  // Pouls realtime — débit msg/s dérivé du compteur de frames du client.
  private prevFrames = 0;
  // La socket dont le débit est échantillonné — changée, la courbe repart.
  private rtSource: InspectableSocket | null = null;
  private rtRate = 0;
  private rtPeak = 0;
  private readonly rtSeries: number[] = [];
  // ── Détail de la socket (onglet Realtime) — rien n'est lu panneau fermé ──
  /** Aller-retour mis en mots ; mesuré à l'ouverture de l'onglet et au bouton, JAMAIS en boucle (D1). */
  private rtRtt = "—";
  /**
   * Le ton de l'aller-retour : une mesure, une ABSENCE de mesure (grisée —
   * méthode non offerte, réservée, socket fermée), ou une vraie panne (orange).
   * Lire « échec » sur une simple absence faisait croire à une erreur.
   */
  private rtRttTone: "" | "muted" | "warn" = "";
  /** L'aller-retour a été demandé pour cette ouverture de l'onglet. */
  private rttAsked = false;
  /** Socket affichée (son adresse) ; `null` = la première. */
  private connKey: string | null = null;
  /** Flux SSE affiché (son id réseau) ; `null` = le premier. */
  private sseKey: number | null = null;
  /** Incidents par socket, les plus récents d'abord — alloués au premier. */
  private sockIncidents: Map<InspectableSocket, NodefonyNotice[]> | null = null;
  /** Sockets de la page dont on écoute déjà les incidents (hors celle de la barre). */
  private sockWatched: Set<InspectableSocket> | null = null;
  /** Sockets dont CE panneau a allumé le journal, et quand : ce qui précède n'y est pas (D5). */
  private rtLogMine: Map<InspectableSocket, number> | null = null;
  private rtLogPaused = false;
  private rtLogQuery = "";
  /** Trames affichées, pour bâtir une charge à son dépliage seulement. */
  private rtShown: RealtimeFrame[] = [];
  /** Clés des trames dépliées — survivent à la reconstruction de la liste. */
  private rtOpen: Set<string> | null = null;
  /** Dernier HTML posé par zone : on ne réécrit que ce qui a changé (focus, sélection). */
  private readonly rtHtml = new Map<string, string>();
  // Pouls HMR Vite — observé via `observeViteHmr` (window CustomEvent, 0 socket).
  private viteConnected = false;
  private hmrCount = 0;
  private hmrPrev = 0;
  private hmrRate = 0;
  private hmrLast = "—";
  private readonly hmrSeries: number[] = [];
  private flashTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Une activité est arrivée pendant le balayage en cours du filet : le tour
   * suivant est reconduit. Sinon la classe `flowing` tombe à la fin du tour,
   * et plus rien n'anime — aucun minuteur, la fin d'un tour en tient lieu.
   */
  private flowAgain = false;
  private readonly disposers: Array<() => void> = [];
  private readonly el = Object.create(null) as Partial<Record<string, Element>>;
  // Network — modèle + corrélation profiler serveur.
  private readonly networkEnabled: boolean;
  private readonly profilerBase: string;
  /** Chemin de la socket de la barre — ses appels de diagnostic ne sont pas ceux de la page. */
  private readonly socketPath: string;
  private readonly net = new NetworkModel();
  /** Observe la barre → publie sa hauteur (var CSS) pour l'app hôte. */
  private ro: ResizeObserver | null = null;
  /** La ligne choisie dans l'onglet Requêtes — son détail occupe le panneau latéral. */
  private selected: FlowItem | null = null;
  /** `requestId` de la requête choisie, quand elle en a un : clé de son profil serveur. */
  private selectedRid: string | null = null;
  /**
   * Les appels passés par une socket — les frames du pont, chacune profilée —
   * par requestId de la connexion. Alloué au premier WebSocket choisi, borné.
   */
  private frames: Map<string, ProfileSummary[] | "loading" | "error"> | null =
    null;
  /** L'appel choisi dans le volet d'une socket : son profil s'y affiche. */
  private selectedFrame: string | null = null;
  /** Clés des requêtes dépliées — alloué au premier dépliage. */
  private expanded: Set<string> | null = null;
  /** Vue de l'onglet Requêtes : Page (défaut), Direct ou Journaux. */
  private flowView: FlowView = "page";
  /** Lignes relues des requêtes dépliées, par `requestId` (cache borné). */
  private readonly lines = new Map<string, LinesState>();
  /** Ce que l'onglet Runtime a lu du serveur ; `null` : rien encore. */
  private srv: IServerRead | null = null;
  /** La lecture de l'ouverture est-elle faite ? Remis à faux onglet fermé. */
  private srvAsked = false;
  /** La carte « Cette page » de l'onglet Perf est-elle lue ? Idem. */
  private pageAsked = false;
  /** L'évènement `load` de la page est-il déjà écouté (une fois au plus) ? */
  private pageLoadHooked = false;
  /** Dernière réponse de la recherche des Journaux (`null` : jamais lue). */
  private serverRows: ILogRecord[] | null = null;
  private serverState: "idle" | "loading" | "error" | "denied" = "idle";
  /** La recherche des Journaux est à refaire avant le prochain rendu de la vue. */
  private serverStale = true;
  private serverTimer: ReturnType<typeof setTimeout> | null = null;
  /** Horodatage à partir duquel les Journaux sont relus (« vider »). */
  private serverFrom = 0;
  /** Le requestId du document a-t-il déjà été cherché dans les Journaux ? */
  private documentTried = false;
  /**
   * Recherche du requestId d'un flux (WebSocket, `EventSource`), par id local :
   * le navigateur ne lit pas ses en-têtes. Alloué au premier flux choisi.
   */
  private streamLookups: Map<number, "loading" | "missing"> | null = null;
  /** Le flux fenêtré (null tant que la barre n'est pas montée). */
  private feedView: FeedView<FlowItem> | null = null;
  /** Dernière séquence remise à la vue — ce qui la dépasse est neuf. */
  private feedSeen = 0;
  /** Séquence à laquelle « vider » a été demandé : rien d'antérieur ne s'affiche. */
  private feedCleared = 0;
  // ── Noyau client (onglet « Noyau ») ──
  /** La sonde du noyau observé — gardée après sa mort, pour montrer « terminé ». */
  private kprobe: IKernelProbe | null = null;
  private kstate = "";
  private kident: NodefonyKernelIdentity | null = null;
  /** Journal des événements du noyau, le plus récent en premier, borné. */
  private kevents: Array<{ t: number; name: string; detail: string }> = [];
  private koff: (() => void) | null = null;
  /**
   * Pas de session administrateur : constaté AVANT de tenter (lecture
   * d'identité, `hasSession`), ou refus du serveur (401/403 au handshake,
   * 1008 à l'ouverture).
   */
  private refused = false;
  /**
   * La lecture d'identité de la page : celle EN VOL, ou un OUI mémorisé —
   * `null` sinon (jamais lue au montage : seulement quand la barre veut des
   * données). Un NON n'y reste pas, cf. `hasSession`.
   */
  private sessionCheck: Promise<boolean> | null = null;
  /** La dernière lecture d'identité a dit NON — le OUI suivant rouvre la socket. */
  private sessionDenied = false;
  /** Environnement transmis au montage — en attendant celui des mesures. */
  private readonly initialEnv: string;
  /** `requestId` de la requête qui a rendu la page (option `page`). */
  private readonly pageRequestId: string | null;
  private detailVersion = 0;
  private detailRendered = -1;

  constructor(opts: DebugBarOptions = {}) {
    this.url = opts.url ?? DEFAULT_PATH;
    this.position = opts.position ?? "bottom";
    this.startOpen = opts.open ?? lsGet(LS.open, "0") === "1";
    this.initialEnv = opts.env ?? "";
    this.pageRequestId = opts.page?.requestId ?? null;
    // Client TOUJOURS partagé : `opts.client` explicite OU le singleton par URL
    // (`NodefonySocket.shared`) → mutualise la socket avec l'app hôte (Studio).
    // Jamais « possédé » → la barre ne déconnecte JAMAIS au démontage.
    this.ownClient = false;
    this.frontend = opts.frontend ?? null;
    this.networkEnabled = opts.network !== false;
    this.profilerBase = (opts.profilerBase ?? DEFAULT_PROFILER_BASE).replace(
      /\/$/,
      "",
    );
    this.socketPath = toPath(this.url);
    this.client = opts.client ?? NodefonySocket.shared({ url: this.url });
    // AVANT la première lecture : un état écrit par un format précédent est
    // jeté ici, pas interprété plus bas.
    lsMigrate();
    this.visible = lsGet(LS.visible, "1") !== "0";
    this.minimized = lsGet(LS.min, "0") === "1";
    this.side = lsGet(LS.side, "right") === "left" ? "left" : "right";
    // Network et Logs ne font plus qu'un onglet : qui avait laissé l'un des deux
    // ouvert retrouve celui qui les réunit.
    const stored = lsGet(LS.tab, "realtime");
    const tab = stored === "network" || stored === "logs" ? "requests" : stored;
    this.activeTab = isTabId(tab) ? tab : "realtime";
    this.panelH = clampH(
      parseInt(lsGet(LS.h, String(defaultPanelH())), 10) || defaultPanelH(),
    );
    this.live = lsGet(LS.live, "0") === "1";
  }

  /** Construit le DOM, branche le realtime et ouvre la connexion. No-op si déjà monté. */
  mount(): this {
    if (typeof document === "undefined") return this;
    if (document.getElementById(HOST_ID)) return this;
    this.buildDom();
    this.wireRealtime();
    this.wireHmr();
    this.wireNetwork();
    this.wireKernel();
    this.applyChrome();
    this.registerHandle();
    // Pas de connexion au montage : la socket est PARTAGÉE avec l'application
    // hôte, et c'est elle qui décide quand l'ouvrir. La console d'administration
    // garde la sienne fermée jusqu'au login — l'ouvrir ici partait sans session,
    // et le serveur la refusait (1008) à chaque affichage de l'écran de
    // connexion. La barre se connecte quand on lui demande des données : panneau
    // ouvert, ou direct activé (y compris retrouvé actif au rechargement).
    if (this.startOpen || this.live) this.ensureConnected();
    this.render();
    return this;
  }

  /** Détache listeners, ferme la connexion (si propriétaire) et retire le DOM. */
  unmount(): void {
    for (const d of this.disposers) d();
    this.disposers.length = 0;
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.flashTimer = null;
    if (this.ownClient) this.client.disconnect();
    this.unregisterHandle();
    this.ro?.disconnect();
    this.ro = null;
    try {
      document.documentElement.style.removeProperty(
        "--nodefony-debugbar-height",
      );
    } catch {
      /* noop */
    }
    this.host?.remove();
    this.host = null;
    this.bar = null;
  }

  // ── Chrome (visibilité / réduction / dock / onglet / hauteur) ────────────

  /** Affiche/masque la barre (pilotable depuis une app via le handle global). */
  setVisible(v: boolean): void {
    this.visible = v;
    lsSet(LS.visible, v ? "1" : "0");
    this.applyChrome();
  }

  private setMinimized(v: boolean): void {
    this.minimized = v;
    lsSet(LS.min, v ? "1" : "0");
    this.applyChrome();
  }

  private setSide(side: "left" | "right"): void {
    this.side = side;
    lsSet(LS.side, side);
    this.applyChrome();
  }

  /**
   * Déplie ou replie le panneau — le SEUL endroit qui bascule cet état.
   *
   * Il porte aussi ce qu'un lecteur d'écran doit entendre : `aria-expanded` sur
   * le bouton qui commande, et un nom qui dit l'action à venir (« Déplier » /
   * « Replier »), pas l'état courant — un nom qui décrit l'état laisse
   * l'utilisateur deviner ce que le bouton va faire.
   */
  private setOpen(open: boolean): void {
    const bar = this.bar;
    if (!bar) return;
    bar.classList.toggle("open", open);
    lsSet(LS.open, open ? "1" : "0");
    const verb = open ? "Fermer" : "Ouvrir";
    const btn = this.el.btnToggle;
    if (btn) {
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      btn.setAttribute("aria-label", `${verb} le panneau de débogage`);
      btn.setAttribute(
        "data-tip",
        `${verb} le panneau : temps réel, réseau, performances, journaux`,
      );
    }
    this.text("toggleLbl", verb);
    this.el.btnBrand?.setAttribute("aria-expanded", open ? "true" : "false");
    // Le panneau ouvert est une DEMANDE de données : c'est là, et non au
    // montage, que la connexion s'ouvre. Une lecture d'identité qui disait
    // « pas de session » se refait : on a pu se connecter depuis.
    if (open) {
      if (this.refused) {
        this.sessionCheck = null;
        this.refused = false;
      }
      this.ensureConnected();
    }
    this.render();
  }

  private setTab(tab: TabId): void {
    this.activeTab = tab;
    lsSet(LS.tab, tab);
    this.applyTab();
    this.render();
  }

  private setPanelH(h: number): void {
    this.panelH = clampH(h);
    const panes = this.el.panes as HTMLElement | undefined;
    if (panes) panes.style.height = `${this.panelH}px`;
  }

  /** Reflète l'onglet actif sur les boutons + panes. */
  private applyTab(): void {
    const tabs = this.bar?.querySelectorAll(".tab");
    tabs?.forEach((t) =>
      t.classList.toggle(
        "active",
        t.getAttribute("data-tab") === this.activeTab,
      ),
    );
    const panes = this.bar?.querySelectorAll(".pane");
    panes?.forEach((p) =>
      p.classList.toggle(
        "active",
        p.getAttribute("data-pane") === this.activeTab,
      ),
    );
  }

  /** Applique l'état chrome au DOM (display + classes de dock + hauteur). */
  private applyChrome(): void {
    if (!this.host || !this.bar) return;
    this.host.style.display = this.visible ? "" : "none";
    this.bar.style.display = this.minimized ? "none" : "";
    const min = this.el.minbar as HTMLElement | undefined;
    if (min) {
      min.style.display = this.minimized ? "flex" : "none";
      min.setAttribute("class", `minbar ${this.position} dock-${this.side}`);
    }
    this.el.btnSideLeft?.setAttribute(
      "aria-pressed",
      this.side === "left" ? "true" : "false",
    );
    this.el.btnSideRight?.setAttribute(
      "aria-pressed",
      this.side === "right" ? "true" : "false",
    );
    this.setPanelH(this.panelH);
    this.applyTab();
    this.publishHeight();
  }

  /**
   * Publie la hauteur occupée par la barre (dock bas, visible, dépliée) en
   * variable CSS `--nodefony-debugbar-height` sur `:root`. L'app hôte (Studio)
   * la réserve en `padding-bottom` → le contenu n'est jamais masqué. `0px` si
   * masquée / réduite (chip flottante) / dockée en haut.
   */
  private publishHeight(): void {
    if (typeof document === "undefined") return;
    const h =
      this.visible && !this.minimized && this.position === "bottom" && this.bar
        ? this.bar.offsetHeight
        : 0;
    document.documentElement.style.setProperty(
      "--nodefony-debugbar-height",
      `${h}px`,
    );
  }

  /**
   * Détecte le noyau client de la page — à tout moment : il peut naître avant
   * la barre, ou après (le registre et son événement vivent sur le global, la
   * barre étant servie par une autre instance du module que l'application).
   */
  private wireKernel(): void {
    const pick = (): void => {
      const list = exposedKernels();
      const probe = list[list.length - 1] ?? null;
      // Un noyau retiré du registre (terminé) reste affiché : l'onglet dit
      // « terminé » au lieu de disparaître sous les yeux.
      if (probe && probe !== this.kprobe) this.attachKernel(probe);
      this.scheduleRender();
    };
    pick();
    const target = globalThis as {
      addEventListener?: (t: string, h: () => void) => void;
      removeEventListener?: (t: string, h: () => void) => void;
    };
    target.addEventListener?.(KERNEL_PROBE_EVENT, pick);
    this.disposers.push(() => {
      target.removeEventListener?.(KERNEL_PROBE_EVENT, pick);
      this.koff?.();
      this.koff = null;
    });
  }

  /** S'abonne au noyau — par les MÊMES briques que les liaisons de vue. */
  private attachKernel(probe: IKernelProbe): void {
    this.koff?.();
    this.kprobe = probe;
    // Amorce : ce que le noyau a daté AVANT l'arrivée de la barre.
    const tl = probe.timeline();
    this.kevents = (
      [
        ["onBoot", tl.booting],
        ["onReady", tl.ready],
      ] as const
    )
      .filter(
        (e): e is readonly ["onBoot" | "onReady", number] => e[1] !== undefined,
      )
      .map(([name, t]) => ({ t, name, detail: "" }))
      .reverse();
    const k = probe.kernel;
    const offs: Array<() => void> = [];
    // L'état et l'identité se lisent SUR les événements du noyau, auxquels la
    // barre s'abonne de toute façon pour son journal : un second abonnement
    // (`observeKernel*`) ne dirait rien de plus et pèserait dans le bundle.
    this.kstate = k.state;
    this.kident = k.identity;
    const events: NodefonyKernelEvent[] = [
      "onBoot",
      "onReady",
      "onIdentityChange",
      "onVisibility",
      "onOnline",
      "onTerminate",
    ];
    for (const name of events) {
      const handler = (...args: unknown[]): void => {
        this.kstate = k.state;
        if (name === "onIdentityChange") {
          this.kident = k.identity;
        }
        this.logKernelEvent(name, args);
      };
      k.on(name, handler);
      offs.push(() => k.off(name, handler));
    }
    this.koff = () => {
      for (const off of offs) off();
    };
  }

  /** Une ligne du journal des événements — ce que l'événement a dit, en clair. */
  private logKernelEvent(name: NodefonyKernelEvent, args: unknown[]): void {
    // Le noyau ne connaît pas d'« anonyme » : avant le premier setIdentity(),
    // il n'a AUCUN compte déclaré (null). Le journal dit le geste — connexion,
    // déconnexion, changement — pas un état qui n'existe pas.
    const keyOf = (v: unknown): string | null =>
      v && typeof v === "object" && "key" in v ? String(v.key) : null;
    let detail = "";
    if (name === "onIdentityChange") {
      const next = keyOf(args[0]);
      const prev = keyOf(args[1]);
      detail =
        prev === null && next !== null
          ? `connexion de ${shortKey(next)}`
          : next === null && prev !== null
            ? `déconnexion de ${shortKey(prev)}`
            : `changement de compte : ${shortKey(prev ?? "")} → ${shortKey(next ?? "")}`;
    } else if (name === "onVisibility")
      // `visibilitychange` du navigateur : l'application peut suspendre son
      // travail quand personne ne regarde.
      detail = args[0]
        ? "la page est de nouveau à l'écran"
        : "la page n'est plus à l'écran (autre onglet du navigateur, fenêtre réduite)";
    else if (name === "onOnline")
      detail = args[0]
        ? "connexion internet rétablie"
        : "connexion internet perdue (hors ligne)";
    this.kevents.unshift({ t: Date.now(), name, detail });
    if (this.kevents.length > 100) this.kevents.length = 100;
    this.scheduleRender();
  }

  /**
   * L'onglet « Nodefony client » — tout Nodefony dans ce navigateur, noyau ou
   * pas : le bundle et la console, le compte que le serveur a reconnu et ce
   * qu'il lui offre, le noyau, les briques de la page, les raccourcis de la
   * console. Chaque carte n'est réécrite que si son contenu a changé.
   */
  private renderKernel(): void {
    const kv = (k: string, v: string, cls = "", full = ""): string =>
      kvHtml(k, v, kernelHelp(k), cls, full);
    const probe = this.kprobe;
    const kernel = probe?.kernel ?? null;
    const sockets = this.pageSockets();
    // La socket de l'APPLICATION : celle du noyau, sinon la première qui
    // n'est pas celle de la barre ; à défaut, celle de la barre.
    const sock =
      kernel?.get("realtime") ??
      sockets.find((x) => x !== this.client) ??
      this.client;

    // Ce navigateur — pourquoi la console est muette, ou bavarde.
    const env = serverEnvironment();
    const online = typeof navigator === "undefined" || navigator.onLine;
    this.setHtml(
      "kNav",
      [
        kv("bundle", isDevBuild() ? "développement" : "production"),
        kv("serveur", env ?? "production (rien d'annoncé)"),
        kv(
          "console",
          isVerbose()
            ? "détaillée — raccourcis nodefony.*"
            : "sobre — une ligne",
        ),
        kv("réseau", online ? "en ligne" : "hors ligne", online ? "" : "crit"),
        kv("page", typeof location === "undefined" ? "—" : location.origin),
      ].join(""),
    );

    // Compte connecté — ce que le SERVEUR a reconnu, et ce qu'il offre.
    const id = sock.identity;
    const ch = sock.serverChannels;
    const me = sock.serverMethods;
    const ident = this.kident;
    this.setHtml(
      "kAcc",
      [
        kv(
          "compte",
          id === null
            ? "— (avant l'accueil de la socket)"
            : id.authenticated
              ? [id.userIdentifier || "authentifié", id.type]
                  .filter(Boolean)
                  .join(" · ")
              : "anonyme",
          id?.authenticated ? "ok" : "muted",
        ),
        kv("rôles", id?.roles.join(", ") || "aucun"),
        kv(
          "peut",
          ch === null || me === null
            ? "—"
            : `${ch.length} ${ch.length > 1 ? "canaux" : "canal"} · ${me.length} action${me.length > 1 ? "s" : ""}`,
          "",
          ch === null || me === null
            ? ""
            : `canaux : ${ch.join(", ")}\nactions : ${me.join(", ")}`,
        ),
        kv(
          "vu par",
          `${socketPath(sock.url)}${sock !== this.client ? "" : kernel ? " · partagée avec la barre" : " · celle de la barre"}`,
        ),
        kernel
          ? kv(
              "clé de session",
              ident
                ? shortKey(ident.key)
                : "aucune — l'application n'a pas appelé setIdentity()",
              ident ? "" : "muted",
              ident?.key ?? "",
            )
          : "",
      ].join(""),
    );

    this.setHtml("kCore", probe ? this.kernelCoreHtml(probe, kv) : NO_KERNEL);

    // Briques — ce que Nodefony fait tourner ici, et où le lire.
    const goto = (tab: TabId, label: string): string =>
      ` <button type="button" class="toolbtn" data-goto="${tab}">↗ ${label}</button>`;
    const brick = (label: string, value: string, link: string): string =>
      `<div class="kv">${helpLabel(label, kernelHelp(label))}<span class="v">${value}${link}</span></div>`;
    this.setHtml(
      "kBricks",
      [
        brick(
          "sockets",
          String(sockets.length),
          goto("socket", "Nodefony Socket"),
        ),
        brick(
          "flux SSE",
          this.networkEnabled
            ? String(this.sseStreams().length)
            : "non observés",
          goto("sse", "Nodefony SSE"),
        ),
        brick("noyaux", String(exposedKernels().length), ""),
      ].join(""),
    );

    // La console — les raccourcis qu'elle imprime dans un groupe replié.
    const shortcuts: Array<[string, string]> = [
      ["nodefony.socket", "la première socket de la page"],
      ["nodefony.sockets()", "toutes, avec adresse et état"],
      ["nodefony.identity()", "le compte — du noyau, sinon de la socket"],
    ];
    if (kernel) shortcuts.push(["nodefony.kernel", "le noyau"]);
    this.setHtml(
      "kCon",
      ownField(globalThis, "nodefony") === undefined
        ? noteHtml(
            "Pas de raccourcis : la console n'est détaillée qu'en développement (bundle de développement, ou serveur qui annonce un mode hors production).",
          )
        : shortcuts
            .map(
              ([expr, what]) =>
                `<div class="kcon"><code>${expr}</code><span>${what}</span><button type="button" class="toolbtn" data-copy="${expr}" aria-label="Copier ${expr}">copier</button></div>`,
            )
            .join("") +
            `<div class="tag">requestId : la même valeur relie un clic de cette page à sa route, à sa base et à sa réponse dans le journal du serveur (onglet Requêtes).</div>`,
    );

    // Événements du noyau.
    this.text("kEvN", probe ? String(this.kevents.length) : "");
    this.setHtml(
      "kEv",
      !probe
        ? noteHtml("Les événements sont ceux du noyau : cette page n'en a pas.")
        : (this.kevents
            .map(
              (e) =>
                `<div class="kev"><span class="ts">${fmtClock(e.t)}</span><span class="kn" data-tip="${escapeHtml(e.name)}" tabindex="0">${escapeHtml(KERNEL_EVENT_LABEL[e.name] ?? e.name)}</span><span class="kd">${escapeHtml(e.detail)}</span></div>`,
            )
            .join("") ||
            noteHtml("Aucun événement depuis l'ouverture de la barre.")) +
            `<div class="tag">${
              probe.options.browserEvents === "false"
                ? "Navigateur non relayé (browserEvents: false)."
                : "Le noyau relaie aussi le navigateur : page à l'écran ou non, connexion internet, fermeture de la page."
            }</div>`,
    );
  }

  /** La carte « Noyau » : son cycle, ses services, sa socket — l'état normal se dit, l'anomalie aussi. */
  private kernelCoreHtml(
    probe: IKernelProbe,
    kv: (k: string, v: string, cls?: string, full?: string) => string,
  ): string {
    const at = (t: number | undefined): string => (t ? fmtClock(t) : "—");
    const k = probe.kernel;
    const tl = probe.timeline();
    const opts = probe.options;
    const state = this.kstate;
    const stateText =
      state === "created"
        ? "créé — pas démarré"
        : state === "booting"
          ? "démarrage…"
          : (KERNEL_STATE_LABEL[state] ?? state);
    const services = probe
      .rows()
      .filter(([label]) => label.startsWith("service · "))
      .map(([label]) => label.slice("service · ".length))
      .join(", ");
    const socket = k.get("realtime");
    const sockState = socket?.state ?? "";
    const opensAtLogin = opts.connectOnBoot === "false";
    let sockText = "aucune";
    let sockCls = "muted";
    if (socket) {
      if (sockState === "connected") {
        sockText = "ouverte";
        sockCls = "ok";
      } else if (sockState === "connecting" || sockState === "reconnecting") {
        sockText = sockState === "connecting" ? "connexion…" : "reconnexion…";
        sockCls = "warn";
      } else if (this.refused) {
        sockText =
          "pas de session administrateur — se connecter à la console (/nodefony)";
        sockCls = "crit";
      } else if (this.kident) {
        sockText = "fermée alors qu'un compte est déclaré — voir la console";
        sockCls = "crit";
      } else if (opensAtLogin) {
        sockText =
          "fermée — volontairement : s'ouvrira à la déclaration du compte";
      } else if (state === "ready") {
        sockText = "le démarrage n'a pas pu l'ouvrir — reconnexion automatique";
        sockCls = "warn";
      } else {
        sockText = sockState === "error" ? "en erreur" : "fermée";
        sockCls = sockState === "error" ? "crit" : "muted";
      }
    }
    return [
      kv("application", probe.name),
      kv(
        "état",
        stateText,
        state === "ready" ? "ok" : state === "terminated" ? "crit" : "warn",
      ),
      kv("démarrée à", at(tl.booting)),
      kv(
        "prête en",
        tl.ready !== undefined && tl.booting !== undefined
          ? `${Math.max(0, tl.ready - tl.booting)} ms`
          : "—",
      ),
      tl.terminated ? kv("terminée à", at(tl.terminated), "crit") : "",
      services ? kv("services", services) : "",
      kv("socket", sockText, sockCls),
      kv(
        "s'ouvre",
        opensAtLogin
          ? "à la déclaration du compte (login)"
          : "au démarrage (boot)",
      ),
      kv(
        "origine",
        opts.realtime === "aucun"
          ? "aucune — realtime: false"
          : opts.realtime === "socket fournie"
            ? "fournie par l'application"
            : "créée par le noyau",
      ),
      kv(
        "annonce",
        opts.banner === "false"
          ? "aucune"
          : opts.banner === "true"
            ? "forcée"
            : "auto — détaillée en développement",
        "muted",
      ),
    ].join("");
  }

  private registerHandle(): void {
    const handle: DebugBarHandle = {
      isVisible: () => this.visible,
      setVisible: (v) => this.setVisible(v),
      toggle: () => this.setVisible(!this.visible),
      minimize: () => this.setMinimized(true),
      restore: () => this.setMinimized(false),
    };
    (globalThis as unknown as Record<string, DebugBarHandle>)[GLOBAL_KEY] =
      handle;
  }

  private unregisterHandle(): void {
    try {
      delete (globalThis as unknown as Record<string, unknown>)[GLOBAL_KEY];
    } catch {
      /* noop */
    }
  }

  // ── DOM ───────────────────────────────────────────────────────────────

  private buildDom(): void {
    const host = document.createElement("div");
    host.id = HOST_ID;
    // Un REPÈRE de page, pas un `div` anonyme. Tout ce que la barre affiche vit
    // dans son Shadow DOM, et un audit d'accessibilité le voit : sans repère,
    // chacun de ses libellés est compté « hors de tout point de repère »
    // (règle `region` d'axe — seize occurrences mesurées sur une page de la
    // console d'administration, toutes venant d'ici). `complementary` est le
    // rôle juste : un contenu d'appoint, séparable du contenu principal.
    host.setAttribute("role", "complementary");
    host.setAttribute("aria-label", "Barre de débogage Nodefony");
    const shadow = host.attachShadow({ mode: "open" });
    // Feuille CONSTRUITE (ADR-0024 §C2) : un `<style>` sans nonce, même dans le
    // Shadow DOM, serait bloqué par `style-src` — la barre s'injecte dans des
    // pages qu'elle n'a pas rendues.
    adoptStyles(STYLES, shadow);
    const bar = document.createElement("div");
    bar.className = `bar ${this.position}${this.startOpen ? " open" : ""}`;
    bar.innerHTML = this.template();
    // Un BOUTON, pas une division : la pastille est le seul chemin de retour vers
    // la barre, et une division n'est atteignable ni au clavier ni par un lecteur
    // d'écran. Son libellé dit ce que fait le clic.
    const minbar = document.createElement("button");
    minbar.type = "button";
    minbar.className = `minbar ${this.position} dock-${this.side}`;
    minbar.setAttribute("aria-label", "Afficher la barre de débogage Nodefony");
    minbar.innerHTML = `<span class="dot" data-el="mdot"></span><span class="mlogo">${NODEFONY_LOGO}</span><span class="mname">nodefony</span><span class="mrate" data-el="mrate">0/s</span><span class="mbadge" data-el="mEnv"></span><span class="mopen">Ouvrir<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 10l4-4 4 4"/></svg></span>`;
    shadow.append(bar, minbar);
    document.body.appendChild(host);
    this.host = host;
    this.bar = bar;
    const onSweep = (e: AnimationEvent): void => {
      // Les animations de la barre remontent jusqu'ici (point du direct…).
      if (e.target !== bar || e.animationName !== "nf-sweep") return;
      if (this.flowAgain) this.flowAgain = false;
      else bar.classList.remove("flowing");
    };
    bar.addEventListener("animationiteration", onSweep);
    this.disposers.push(() =>
      bar.removeEventListener("animationiteration", onSweep),
    );
    this.el.minbar = minbar;
    // Publie la hauteur occupée (dock bas) en var CSS `:root` → l'app hôte
    // (Studio) réserve un padding-bottom et n'est jamais masquée. Le
    // ResizeObserver couvre déplier/replier/resize/réduire/masquer en une fois.
    if (typeof ResizeObserver !== "undefined") {
      this.ro = new ResizeObserver(() => this.publishHeight());
      this.ro.observe(bar);
    }
    shadow.querySelectorAll("[data-el]").forEach((node) => {
      const key = node.getAttribute("data-el");
      if (key) this.el[key] = node;
    });
    // ── Replier / déplier ──────────────────────────────────────────────────
    //
    // 🔴 Un BOUTON DÉDIÉ, et lui seul. Le bandeau entier écoutait le clic :
    // lire une métrique, sélectionner le nom de l'application ou viser une puce
    // refermait le panneau, et les trois contrôles devaient arrêter la
    // propagation pour y survivre — un `stopPropagation` par contrôle ajouté est
    // le signe qu'on lutte contre son propre écouteur. Le bandeau ne bascule
    // plus rien ; ce qu'il porte est cliquable pour ce que ça fait.
    const strip = bar.querySelector(".strip");
    if (!strip) throw new Error("DebugBar : gabarit sans bandeau `.strip`");
    this.wireBtn("btnToggle", () =>
      this.setOpen(!bar.classList.contains("open")),
    );
    // Chaque indicateur MÈNE à l'onglet qui le détaille (et déplie au passage).
    const onGoto = (ev: Event): void => {
      const t = closestFrom(ev.target, ".goto");
      const id = t?.getAttribute("data-goto") ?? "";
      if (!isTabId(id)) return;
      this.setOpen(true);
      this.setTab(id);
    };
    strip.addEventListener("click", onGoto);
    this.disposers.push(() => strip.removeEventListener("click", onGoto));
    // Contrôles de fenêtre. Plus de `stopPropagation` : plus rien au-dessus
    // d'eux n'écoute le clic.
    // Le logo bascule le panneau : c'est là que l'œil et la souris vont en
    // premier. Lui SEUL — la bande entière ne bascule toujours rien.
    this.wireBtn("btnBrand", () =>
      this.setOpen(!bar.classList.contains("open")),
    );
    this.wireBtn("btnMin", () => this.setMinimized(true));
    this.wireBtn("btnSideLeft", () => this.setSide("left"));
    this.wireBtn("btnSideRight", () => this.setSide("right"));
    this.wireBtn("btnLive", () => this.setLive(!this.live));
    this.updateLiveBtn();
    // Onglets.
    const tabsBar = bar.querySelector(".tabs");
    if (tabsBar) {
      const onTab = (ev: Event): void => {
        const t = closestFrom(ev.target, ".tab");
        const id = t?.getAttribute("data-tab") ?? "";
        if (isTabId(id)) this.setTab(id);
      };
      tabsBar.addEventListener("click", onTab);
      this.disposers.push(() => tabsBar.removeEventListener("click", onTab));
    }
    // Poignée de resize.
    const resize = this.el.resize as HTMLElement | undefined;
    if (resize) {
      const onDown = (e: PointerEvent): void => this.startResize(e);
      resize.addEventListener("pointerdown", onDown);
      this.disposers.push(() =>
        resize.removeEventListener("pointerdown", onDown),
      );
    }
    // ── Barre d'outils du journal ──────────────────────────────────────────
    const filters = this.el.feedFilters;
    if (filters) {
      const onFilter = (ev: Event): void => {
        const t = closestFrom(ev.target, ".sevf");
        if (!t) return;
        let on: boolean;
        const sevAttr = t.getAttribute("data-sevn");
        const view = t.getAttribute("data-view");
        if (sevAttr !== null) {
          const sev = Number(sevAttr);
          on = !this.feedSevs.has(sev);
          if (on) this.feedSevs.add(sev);
          else this.feedSevs.delete(sev);
        } else if (view === "console") {
          on = this.feedHideConsole = !this.feedHideConsole;
        } else if (view === "framework") {
          on = this.feedHideFramework = !this.feedHideFramework;
        } else return;
        t.classList.toggle("on", on);
        t.setAttribute("aria-pressed", String(on));
        this.markServerStale();
        this.feedDirty = true;
        this.render();
      };
      filters.addEventListener("click", onFilter);
      this.disposers.push(() => filters.removeEventListener("click", onFilter));
    }
    const flowSeg = this.el.flowSeg;
    if (flowSeg) {
      const onFlow = (ev: Event): void => {
        const v = closestFrom(ev.target, "[data-flow]")?.getAttribute(
          "data-flow",
        );
        if (v === "page" || v === "live" || v === "server") this.setFlowView(v);
      };
      flowSeg.addEventListener("click", onFlow);
      this.disposers.push(() => flowSeg.removeEventListener("click", onFlow));
    }
    const search = this.el.logSearch;
    if (search instanceof HTMLInputElement) {
      const onSearch = (): void => {
        this.feedQuery = search.value.trim().toLowerCase();
        this.markServerStale();
        this.feedDirty = true;
        this.render();
      };
      search.addEventListener("input", onSearch);
      this.disposers.push(() => search.removeEventListener("input", onSearch));
    }
    this.wireBtn("btnPause", () => {
      this.feedPaused = !this.feedPaused;
      this.frozen = this.feedPaused
        ? {
            net: this.net.entries(),
            seq: this.model.view.feed.at(-1)?.seq ?? 0,
          }
        : null;
      this.pauseBtn(
        "btnPause",
        this.feedPaused,
        "Reprendre l'affichage — la liste se recompose avec ce qui est arrivé pendant la pause",
        "Suspendre l'affichage — les requêtes et les lignes continuent d'arriver et se rattrapent à la reprise",
      );
      // À la reprise, on refait la liste : le tampon a bougé pendant la pause,
      // et les Journaux qu'elle n'a pas relus le sont maintenant.
      if (!this.feedPaused) {
        this.markServerStale();
        this.feedDirty = true;
        this.render();
      }
    });
    this.wireBtn("btnCopy", () => {
      // Tout le jeu affiché, une ligne par ligne — l'écran ne porte qu'une
      // fenêtre, copier le DOM ne rendrait que quelques lignes.
      const text = (this.feedView?.shown ?? []).map(copyLine).join("\n");
      // Absent hors contexte sécurisé (HTTP autre que localhost) malgré lib.dom.
      void (navigator.clipboard as Clipboard | undefined)?.writeText(text).then(
        () => this.flashBtn("btnCopy", "✓"),
        // Le presse-papiers peut être refusé (contexte non sécurisé, permission) :
        // le dire vaut mieux qu'un bouton qui ne réagit pas.
        () => this.flashBtn("btnCopy", "✗"),
      );
    });
    this.wireBtn("btnClearFeed", () => {
      // La barre n'efface rien côté serveur. On oublie les requêtes vues par
      // le navigateur, et on retient seulement OÙ la liste a été vidée — tout
      // ce qui arrive ensuite s'affiche.
      const feed = this.model.view.feed;
      this.feedCleared = feed.at(-1)?.seq ?? 0;
      this.net.clear();
      // En pause, vider vide aussi ce que la pause montre — tout de suite.
      if (this.frozen !== null)
        this.frozen = { net: [], seq: this.feedCleared };
      this.streamLookups = null;
      this.lines.clear();
      this.frames = null;
      this.expanded = null;
      this.serverFrom = Date.now();
      this.serverRows = null;
      this.markServerStale();
      this.feedView?.select(null);
      this.feedDirty = true;
      this.render();
    });
    // Le flux : une vue FENÊTRÉE (quelques dizaines de nœuds recyclés, quel
    // que soit le tampon). Le détail s'ouvre dans un volet À CÔTÉ — l'ouvrir
    // dans la liste poussait les lignes sous l'œil.
    const feedBox = this.el.feedBox;
    if (feedBox instanceof HTMLElement) {
      const view = new FeedView<FlowItem>(
        feedBox,
        {
          keyOf: flowKey,
          fill: (row, item) => fillFlowRow(row, item),
          onSelect: (item) => this.selectItem(item),
          onAction: (item, act) => this.toggleItem(item, act),
        },
        "Requêtes et lignes du serveur",
      );
      this.feedView = view;
      this.disposers.push(() => {
        view.destroy();
        this.feedView = null;
      });
    }
    const side = this.el.logSide;
    if (side instanceof HTMLElement) {
      const onSide = (ev: Event): void => {
        if (closestFrom(ev.target, "[data-act='close']"))
          this.feedView?.select(null);
        const frame = closestFrom(ev.target, "[data-frame]")?.dataset.frame;
        if (frame) this.selectFrame(frame);
      };
      side.addEventListener("click", onSide);
      this.disposers.push(() => side.removeEventListener("click", onSide));
    }

    this.wireBtn("btnRtRead", () => this.readRuntime());
    const kBody = this.el.kBody;
    if (kBody) {
      const onK = (ev: Event): void => {
        const go = closestFrom(ev.target, "[data-goto]")?.getAttribute(
          "data-goto",
        );
        if (go && isTabId(go)) return this.setTab(go);
        const btn = closestFrom(ev.target, "[data-copy]");
        const expr = btn?.getAttribute("data-copy");
        if (!btn || !expr) return;
        // Absent hors contexte sécurisé, malgré lib.dom.
        void (navigator.clipboard as Clipboard | undefined)
          ?.writeText(expr)
          .then(
            () => (btn.textContent = "copié ✓"),
            () => (btn.textContent = "refusé"),
          );
      };
      kBody.addEventListener("click", onK);
      this.disposers.push(() => kBody.removeEventListener("click", onK));
    }
    this.wireBtn("btnPfLive", () => this.setLive(true));
    this.wireBtn("btnPurge", () => {
      lsPurge();
      this.flashBtn("btnPurge", "état effacé ✓");
      // La purge ne remet pas la barre à zéro sous les doigts de l'utilisateur :
      // ce qui est effacé, c'est ce qu'on RELIRA au prochain chargement. Refermer
      // la barre ou la déplacer maintenant serait un effet de bord surprenant.
    });

    // Chip réduit → restaure la barre complète.
    const onMin = (): void => this.setMinimized(false);
    minbar.addEventListener("click", onMin);
    this.disposers.push(() => minbar.removeEventListener("click", onMin));
    // Resize fenêtre → re-clamp la hauteur (jamais > 85vh, ne déborde pas sur
    // un écran réduit). Throttle léger via rAF.
    let resizePending = false;
    const onWinResize = (): void => {
      if (resizePending) return;
      resizePending = true;
      requestAnimationFrame(() => {
        resizePending = false;
        this.setPanelH(this.panelH);
      });
    };
    window.addEventListener("resize", onWinResize);
    this.disposers.push(() =>
      window.removeEventListener("resize", onWinResize),
    );
  }

  private startResize(ev: PointerEvent): void {
    ev.preventDefault();
    const startY = ev.clientY;
    const startH = this.panelH;
    const onMove = (e: PointerEvent): void => {
      const delta =
        this.position === "bottom" ? startY - e.clientY : e.clientY - startY;
      this.setPanelH(startH + delta);
    };
    const onUp = (): void => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      lsSet(LS.h, String(this.panelH));
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
  }

  /**
   * Retour visuel bref sur un bouton d'action.
   *
   * Une copie réussie ne change rien à l'écran : sans ce clin d'œil, on ne sait
   * pas si le clic a porté, et on reclique.
   */
  private flashBtn(key: string, glyph: string): void {
    const b = this.el[key];
    if (!b) return;
    const before = b.textContent;
    b.textContent = glyph;
    const t = setTimeout(() => {
      b.textContent = before;
    }, 900);
    // Un widget démonté avant la fin du délai ne doit pas écrire dans un DOM
    // détaché : le minuteur est libéré comme tout le reste.
    this.disposers.push(() => clearTimeout(t));
  }

  /** Reflète l'état d'un bouton pause : glyphe, état pressé, nom et bulle. */
  private pauseBtn(
    key: string,
    paused: boolean,
    resumeTip: string,
    pauseTip: string,
  ): void {
    const b = this.el[key];
    if (!b) return;
    b.setAttribute("aria-pressed", String(paused));
    b.classList.toggle("on", paused);
    b.textContent = paused ? "▶" : "⏸";
    b.setAttribute("data-tip", paused ? resumeTip : pauseTip);
    b.setAttribute(
      "aria-label",
      paused ? "Reprendre l'affichage" : "Suspendre l'affichage",
    );
  }

  private wireBtn(key: string, handler: (e: Event) => void): void {
    const node = this.el[key];
    if (!node) return;
    node.addEventListener("click", handler);
    this.disposers.push(() => node.removeEventListener("click", handler));
  }

  private template(): string {
    return `
      <div class="strip">
        <button type="button" class="brand" data-el="btnBrand" aria-controls="nf-db-panel" aria-expanded="${this.startOpen}" data-tip="Barre de débogage Nodefony (développement uniquement) — cliquer pour ouvrir ou fermer le panneau"><span class="logo">${NODEFONY_LOGO}</span><span class="name">nodefony</span></button>
        <span class="env-badge" data-el="envBadge" data-tip="Environnement dans lequel tourne l'application">env</span>
        <span class="branch" data-el="branch" data-tip="Branche git de la copie de travail" hidden><svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 2.5v11M5 13.5a1.5 1.5 0 1 0 0-.01M11 5.5a1.5 1.5 0 1 0 0-.01M11 7c0 3.5-6 2.5-6 5"/></svg><span data-el="branchName"></span></span>
        <button type="button" class="rt ui" data-el="btnLive" aria-pressed="false" data-tip="Mesures"><span class="rt-dot" aria-hidden="true"></span><span class="rt-name">Mesures</span><span class="rt-state" data-el="rtCtlState">arrêté</span></button>
        ${this.miniMetric("rt", "rt", "rtMini", "0/s", "realtime", "Messages temps réel reçus par seconde — cliquer pour ouvrir l'onglet Realtime")}
        ${this.miniMetric("cpu", "cpu", "cpuMini", "0%", "perf", "Charge processeur du serveur — cliquer pour ouvrir l'onglet Perf")}
        ${this.miniMetric("mem", "mem", "memMini", "0%", "perf", "Mémoire utilisée par le serveur — cliquer pour ouvrir l'onglet Perf")}
        <span class="spacer"></span>
        ${this.networkEnabled ? `<button type="button" class="chip goto" data-goto="requests" data-tip="Requêtes réseau observées — cliquer pour ouvrir l'onglet Requêtes"><span class="k">net</span><span class="blue" data-el="netChip">0</span></button>` : ""}
        <button type="button" class="chip goto kchip" data-goto="kernel" data-el="kChip" data-tip="Nodefony client de la page (NodefonyKernel) — cliquer pour ouvrir l'onglet" hidden><span class="word">client</span><span class="word kstate" data-el="kChipState"></span></button>
        ${this.frontend ? `<button type="button" class="chip goto" data-goto="realtime" data-tip="Mises à jour à chaud (HMR) appliquées depuis le chargement de la page — cliquer pour ouvrir le détail"><span class="k">hmr</span><span class="hmrv" data-el="hmrChip">0</span></button>` : ""}
        <button type="button" class="chip goto" data-goto="requests" data-tip="Lignes de journal reçues du serveur — cliquer pour ouvrir l'onglet Requêtes"><span class="k">logs</span><span data-el="logs">0</span></button>
        <button type="button" class="chip goto" data-goto="requests" data-tip="Lignes d'erreur reçues du serveur — cliquer pour ouvrir l'onglet Requêtes"><span class="k">err</span><span class="crit" data-el="err">0</span></button>
        <div class="seg ui">
          <button type="button" data-el="btnMin" aria-label="Réduire la barre en pastille" data-tip="Réduire la barre en une pastille, dans un coin de l'écran"><svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 11.5h9"/></svg><span class="lbl">Réduire</span></button>
          <button type="button" class="toggle" data-el="btnToggle" aria-expanded="${this.startOpen}" aria-controls="nf-db-panel" aria-label="${this.startOpen ? "Fermer" : "Ouvrir"} le panneau de débogage" data-tip="${this.startOpen ? "Fermer" : "Ouvrir"} le panneau : temps réel, réseau, performances, journaux"><span class="lbl" data-el="toggleLbl">${this.startOpen ? "Fermer" : "Ouvrir"}</span><svg class="ico chev" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 10l4-4 4 4"/></svg></button>
        </div>
      </div>
      <div class="panelwrap" id="nf-db-panel">
        <div class="resize" data-el="resize" title="Redimensionner"></div>
        <div class="tabs">
          <button class="tab" data-tab="realtime">Realtime</button>
          <button class="tab" data-tab="socket" data-tip="Les sockets temps réel de la page (NodefonySocket)">Nodefony Socket <span class="tcount" data-el="sockTab">0</span></button>
          <button class="tab" data-tab="sse" data-tip="Les flux Server-Sent Events de la page, tels que le réseau les voit (NodefonySse, EventSource, fetch)">Nodefony SSE <span class="tcount" data-el="sseTab">0</span></button>
          <button class="tab" data-tab="requests">Requêtes <span class="tcount" data-el="reqTab">0</span></button>
          <button class="tab" data-tab="perf">Perf</button>
          <button class="tab" data-tab="kernel" data-tip="Tout Nodefony dans ce navigateur : le bundle, le compte reconnu, le noyau (NodefonyKernel), les briques de la page, les raccourcis de la console">Nodefony client <span class="tdot" data-el="kTabDot" hidden></span></button>
          <button class="tab" data-tab="runtime">Runtime</button>
        </div>
        <div class="panes" data-el="panes">
          ${this.realtimePane()}
          ${this.socketPane()}
          ${this.ssePane()}
          ${this.requestsPane()}
          ${this.perfPane()}
          <div class="pane rtp" data-pane="kernel"><div class="kgrid" data-el="kBody">
            <div class="card"><div class="ttl">Ce navigateur</div><div data-el="kNav"></div></div>
            <div class="card"><div class="ttl">Compte connecté</div><div data-el="kAcc"></div></div>
            <div class="card hero"><div class="ttl">Noyau · NodefonyKernel</div><div data-el="kCore"></div></div>
            <div class="card"><div class="ttl">Briques sur la page</div><div data-el="kBricks"></div></div>
            <div class="card k-con"><div class="ttl">Depuis la console du navigateur</div><div data-el="kCon"></div></div>
            <div class="card k-ev"><div class="ttl">Événements du noyau <span data-el="kEvN"></span></div><div data-el="kEv"></div></div>
          </div></div>
          ${this.runtimePane()}
        </div>
      </div>`;
  }

  private realtimePane(): string {
    return `<div class="pane" data-pane="realtime"><div class="cards">
      <div class="card hero">
        <div class="ttl"><span class="blue">⚡</span> Realtime</div>
        <div class="big"><span data-el="rtBig">0</span><small>msg/s</small></div>
        <svg viewBox="0 0 ${CHART_W} 38" preserveAspectRatio="none">
          <polygon class="area rt" data-el="rtArea" points=""/>
          <polyline class="spark rt" data-el="rtLine" points=""/>
        </svg>
        ${this.kv("socket", "rtSock")}
        ${this.kv("transport", "rtTransport")}
        ${this.kv("protocole", "rtProto")}
        ${this.kv("état", "rtState")}
        ${this.kv("notifications reçues", "rtFrames")}
        ${this.kv("pic", "rtPeak")}
        <div class="tag"><b>HTTP &amp; WebSocket, même contexte.</b> Push natif, <b>0 polling</b> — chaque chiffre arrive en temps réel par le Core isomorphe.</div>
      </div>
      ${this.frontendCard()}
    </div></div>`;
  }

  /**
   * L'onglet Sockets — ce que chaque socket de la page sait d'elle-même :
   * identité, canaux, pertes, journal des trames, incidents. Tout est LOCAL :
   * le lire n'émet aucune trame, sauf la mesure d'aller-retour, demandée.
   */
  private socketPane(): string {
    return `<div class="pane sockp" data-pane="socket">
      <div class="ctabs" data-el="connTabs" role="group" aria-label="Socket affichée"></div>
      <div class="sgrid" data-el="wsView">
      <div class="card hero sk-id">
        <div class="ttl sk-head">Socket <span class="sk-url" data-el="skUrl"></span><span class="sk-state" data-el="skState"></span><span class="spacer"></span><span class="fmts" data-el="rtFormat"></span></div>
        <div data-el="skRows"></div>
        <div class="kv">${helpLabel("aller-retour", "Mesuré par nodefony:kernel:ping à l'ouverture de l'onglet et au bouton, jamais en boucle : chaque mesure écrit deux trames dans le journal qu'on lit pour diagnostiquer.")}<span class="v"><span data-el="rtRtt">—</span> <button type="button" class="toolbtn" data-el="btnRtt" aria-label="Mesurer l'aller-retour">mesurer</button></span></div>
        <table class="sk-ch" aria-label="Canaux tenus et leur présence">
          <thead><tr><th scope="col">${helpLabel("canal", "Abonnements comptés par référence : dix composants sur le même canal, un seul abonnement réseau.")}<span class="muted" data-el="skChN"></span></th><th scope="col">${helpLabel("présence", "Qui est là sur le canal (ADR-0025) : les comptes nommés, sinon leur nombre, puis les anonymes. « non suivie par la page » : le serveur en envoie, mais aucun écran ne la lit.")}</th><th scope="col">vue</th></tr></thead>
          <tbody data-el="skChannels"></tbody>
        </table>
      </div>
      <div class="card sk-st"><div class="ttl">Notifications par méthode</div><div data-el="rtStats"></div></div>
      <div class="card sk-inc"><div class="ttl">Incidents</div><div data-el="rtInc"></div></div>
      <div class="card sk-log">
        <div class="ttl">Trames <span data-el="rtLogN"></span><span class="spacer"></span>
          <input class="search" data-el="rtLogQ" type="search" placeholder="filtrer…" aria-label="Filtrer les trames sur la méthode ou le canal" />
          <button type="button" class="toolbtn" data-el="btnRtPause" aria-pressed="false" aria-label="Suspendre l'affichage" data-tip="Suspendre l'affichage — les trames continuent d'être retenues">⏸</button>
        </div>
        <div class="rtlog" data-el="rtLog"></div>
      </div>
    </div></div>`;
  }

  /**
   * L'onglet Nodefony SSE — chaque flux Server-Sent Events de la page, tel que
   * l'intercepteur réseau le voit : ce qu'il est, et son cycle de vie.
   */
  private ssePane(): string {
    return `<div class="pane sockp" data-pane="sse">
      <div class="ctabs" data-el="sseTabs" role="group" aria-label="Flux affiché"></div>
      <div class="sgrid ssev" data-el="sseView">
        <div class="card hero"><div class="ttl">Flux</div><div data-el="sseFlow"></div></div>
        <div class="card"><div class="ttl">Cycle de vie</div><div data-el="sseLife"></div></div>
      </div>
      <p class="kintro" data-el="sseEmpty" hidden></p>
    </div>`;
  }

  /**
   * L'onglet Perf — une carte par mesure du process serveur (60 dernières
   * secondes, « Mesures » allumé), et ce que le navigateur sait du
   * chargement de cette page.
   */
  private perfPane(): string {
    return `<div class="pane pfp" data-pane="perf">
      <div class="pfstate" data-el="pfOff">Les courbes avancent avec « Mesures », éteint : les dernières valeurs restent affichées. <button type="button" class="toolbtn" data-el="btnPfLive">Allumer</button></div>
      <p class="pfstate" data-el="pfOn" hidden><span class="dot ok" aria-hidden="true"></span>Mesures en direct · 60 dernières secondes</p>
      <div class="pgrid" data-el="pGrid">
        <div class="card">${this.chart(helpLabel("CPU", "Temps CPU du process serveur, en % d'un cœur."), "cpuVal", "cpuPeak", "cpuLine", "cpuArea")}<div data-el="cpuRows"></div></div>
        <div class="card">${this.chart(helpLabel("Mémoire (heap)", "Tas JavaScript utilisé, en % de sa limite."), "heapVal", "heapPeak", "heapLine", "heapArea")}<div data-el="heapRows"></div></div>
        <div class="card">${this.chart(helpLabel("Boucle d'évènements", "Retard de la boucle : ce qu'attend un rappel prêt avant de s'exécuter. Au-delà de quelques millisecondes, chaque requête l'attend aussi."), "loopVal", "loopPeak", "loopLine", "loopArea")}<div data-el="loopRows"></div></div>
      </div>
      <div class="card pf-page"><div class="ttl">Cette page · navigateur</div><div class="pfrow" data-el="pfPage"></div></div>
    </div>`;
  }

  /**
   * L'onglet Requêtes — une petite console de lecture, pas une liste qui défile.
   *
   * Une ligne par requête vue par le navigateur, qui se déplie sur les lignes
   * que le serveur a écrites pour elle : les deux moitiés d'une même requête se
   * lisent ensemble, sans comparer des identifiants à l'œil. Ce qu'il porte, et
   * pourquoi : un FILTRE par sévérité et une RECHERCHE (sans quoi on lit le
   * bruit au lieu de son incident) ; une PAUSE (sans quoi la ligne qu'on essaie
   * de lire s'en va) ; une COPIE (une trace se colle dans un ticket) ; et un
   * seul panneau de DÉTAIL — le profil serveur d'une requête, ou une ligne.
   */
  private requestsPane(): string {
    const net = this.networkEnabled ? "" : " hidden";
    return `<div class="pane logp" data-pane="requests">
      <div class="counts">
        <div class="vseg" data-el="flowSeg" role="group" aria-label="Vue de l'onglet">
          <button type="button" data-flow="page" aria-pressed="true" data-tip="Les requêtes de cette page et leurs lignes serveur">Page</button>
          <button type="button" data-flow="live" aria-pressed="false" data-tip="Les lignes du serveur en temps réel">Direct</button>
          <button type="button" data-flow="server" aria-pressed="false" data-tip="Les journaux du serveur, une ligne par requête">Journaux</button>
        </div>
        <span class="chip"${net} data-tip="Requêtes observées par le navigateur depuis l'ouverture de la page"><span class="k">requêtes</span><span data-el="cReq">0</span></span>
        <span class="chip" data-el="cErrChip" data-tip="Requêtes en échec et lignes d'erreur du serveur"><span class="k">erreurs</span><span class="crit" data-el="cErr">0</span></span>
        <span class="chip"${net} data-tip="Requêtes envoyées dont la réponse n'est pas encore arrivée"><span class="k">en attente</span><span data-el="cPend">0</span></span>
        <span class="chip" data-tip="Lignes de journal reçues du serveur"><span class="k">lignes serveur</span><span data-el="cTotal">0</span></span>
        <span class="chip" data-tip="Lignes écartées par le serveur faute de place dans le tampon — le flux était plus rapide que l'envoi"><span class="k">écartées</span><span data-el="cDrop">0</span></span>
        <span class="spacer"></span>
        <input class="search" data-el="logSearch" type="search" placeholder="rechercher…"
               aria-label="Filtrer sur la méthode, le chemin, le statut, le texte, le module ou la requête" />
        <button type="button" class="toolbtn" data-el="btnPause" aria-pressed="false" aria-label="Suspendre l'affichage" data-tip="Suspendre l'affichage — les requêtes et les lignes continuent d'arriver et se rattrapent à la reprise">⏸</button>
        <button type="button" class="toolbtn" data-el="btnCopy" aria-label="Copier la liste" data-tip="Copier la liste affichée (tout le jeu filtré, pas seulement l'écran) dans le presse-papiers">⧉</button>
        <button type="button" class="toolbtn" data-el="btnClearFeed" aria-label="Vider la liste" data-tip="Vider la liste affichée (n'efface rien côté serveur)">⌫</button>
      </div>
      <div class="counts feedfilters" data-el="feedFilters">
        ${SEVERITY_NAMES.map((name, sev) => `<button type="button" class="chip sevf${this.feedSevs.has(sev) ? " on" : ""}" data-sevn="${sev}" aria-pressed="${this.feedSevs.has(sev)}" data-tip="Afficher ou masquer les lignes serveur ${name}">${name.toLowerCase()}</button>`).join("")}
        <button type="button" data-el="consoleChip" class="chip sevf${this.feedHideConsole ? " on" : ""}" data-view="console" aria-pressed="${this.feedHideConsole}" data-tip="Masquer l'outillage — la console, ses données, le profileur, les journaux, Vite et la socket de la barre : ce qui sert à regarder l'application, pas l'application. La même règle partout.">console et Vite masqués<span data-el="consoleN"></span></button>
        <button type="button" class="chip sevf${this.feedHideFramework ? " on" : ""}" data-view="framework" aria-pressed="${this.feedHideFramework}" data-tip="Masquer ce que le framework écrit pour lui-même ; les lignes de requête restent">NODEFONY masqué</button>
        <span class="filterhint">les niveaux filtrent les lignes serveur</span>
      </div>
      <div class="logbody">
        <div class="feedbox" data-el="feedBox"></div>
        <aside class="logside" data-el="logSide" aria-label="Détail de la ligne choisie" hidden></aside>
      </div>
    </div>`;
  }

  /**
   * Ce que la barre garde sur CE navigateur — écrit noir sur blanc, replié.
   *
   * Une console de développement qui écrit dans le stockage local sans le dire
   * est exactement ce qu'on reproche aux autres. La liste est dérivée des clés
   * réelles, donc elle ne peut pas mentir par oubli, et le bouton efface
   * précisément celles-là — jamais le stockage de l'application hôte.
   */
  private storageCard(): string {
    return `<div class="card r-pref">
      <div class="ttl">Barre de debug · ce navigateur</div>
      <div class="rpref">
        <span class="k">pastille réduite</span>
        <button type="button" class="toolbtn" data-el="btnSideLeft" aria-pressed="false">◧ À gauche</button>
        <button type="button" class="toolbtn" data-el="btnSideRight" aria-pressed="false">◨ À droite</button>
        <span class="spacer"></span>
        <button type="button" class="toolbtn" data-el="btnPurge" data-tip="Effacer les préférences de la barre sur ce navigateur — l'application n'est pas touchée">Purger les préférences</button>
      </div>
      <details><summary>Ce que la barre garde dans ce navigateur — ${lsKeys().length} préférences, qui ne quittent jamais la page</summary><div data-el="rPref"></div></details>
    </div>`;
  }

  /**
   * L'onglet Runtime — le résumé de la page « Runtime & Lancement » de la
   * console : ce serveur, ses process, sa charge, ses serveurs Vite.
   */
  private runtimePane(): string {
    return `<div class="pane rtp" data-pane="runtime">
      <p class="kintro" data-el="rDenied" hidden>Réservé à une session administrateur : ces lectures sont celles de la page Runtime de la console. <a href="/nodefony">Se connecter</a></p>
      <div class="rgrid" data-el="rGrid">
        <div class="card hero r-srv"><div class="ttl">Ce serveur<span class="spacer"></span><a class="toolbtn" href="/nodefony/runtime" target="_blank" rel="noopener noreferrer" data-tip="La page complète dans la console : topologie, Vite, et comment Nodefony fait tourner les fronts">↗ Studio</a><button type="button" class="toolbtn" data-el="btnRtRead" aria-label="Relire le serveur" data-tip="Relire — une lecture à la demande, jamais en boucle : la liste des process interroge le système">⟳</button></div><div data-el="rSrv"></div></div>
        <div class="card r-proc"><div class="ttl">Process <span data-el="rProcN"></span></div><div data-el="rProc"></div></div>
        <div class="card r-load"><div class="ttl">Charge</div><div data-el="rLoad"></div></div>
        <div class="card r-vite"><div class="ttl">Vite <span data-el="rViteN"></span></div><div data-el="rVite"></div></div>
      </div>
      ${this.storageCard()}
    </div>`;
  }

  /**
   * Un indicateur du bandeau — et un RACCOURCI vers l'onglet qui le détaille.
   *
   * C'est un `<button>` et non un `<span>` : le bandeau ne se replie plus au
   * clic (c'était le défaut principal — lire une valeur refermait le panneau),
   * donc chaque indicateur peut faire quelque chose d'utile de son propre clic.
   * Mener à l'onglet qui explique le chiffre est ce que l'utilisateur attend,
   * et un bouton l'annonce et s'atteint au clavier.
   */
  private miniMetric(
    label: string,
    valKey: string,
    sparkKey: string,
    init: string,
    goto: TabId,
    tip: string,
  ): string {
    return `<button type="button" class="metric goto" data-goto="${goto}" data-tip="${escapeHtml(tip)}">
      <span class="k">${label}</span>
      <span class="v" data-el="${valKey}">${init}</span>
      <svg class="mini" viewBox="0 0 ${MINI_W} ${MINI_H}" preserveAspectRatio="none">
        <polyline class="spark ok" data-el="${sparkKey}" points=""/>
      </svg>
    </button>`;
  }

  private chart(
    title: string,
    valKey: string,
    peakKey: string,
    lineKey: string,
    areaKey: string,
  ): string {
    return `<div class="ttl">${title}</div><div class="chart">
      <div class="hd">
        <span class="val" data-el="${valKey}">—</span>
        <span class="peak" data-el="${peakKey}"></span>
      </div>
      <svg viewBox="0 0 ${CHART_W} ${CHART_H}" preserveAspectRatio="none" aria-hidden="true">
        <polygon class="area ok" data-el="${areaKey}" points=""/>
        <polyline class="spark ok" data-el="${lineKey}" points=""/>
      </svg>
    </div>`;
  }

  private kv(label: string, key: string): string {
    return `<div class="kv"><span class="k">${label}</span><span class="v" data-el="${key}">—</span></div>`;
  }

  /** Carte Frontend / HMR — affichée seulement si un contexte frontend est fourni. */
  private frontendCard(): string {
    if (!this.frontend) return "";
    const fw = FRAMEWORKS[this.frontend.framework ?? ""] ?? {
      label: this.frontend.framework ?? "Frontend",
      color: "#3aa0ff",
    };
    return `<div class="card fe">
      <div class="ttl"><span style="color:${fw.color}">●</span> Frontend</div>
      <div class="fw">
        <span class="badge" style="background:${fw.color}">${escapeHtml(fw.label)}</span>
        <span class="name">${escapeHtml(this.frontend.name ?? "")}</span>
      </div>
      <div class="hd"><span class="lbl">HMR hot updates</span><span class="hmr-big" data-el="hmrBig">0</span></div>
      <svg viewBox="0 0 ${CHART_W} 34" preserveAspectRatio="none">
        <polygon class="area fe" data-el="hmrArea" points=""/>
        <polyline class="spark fe" data-el="hmrLine" points=""/>
      </svg>
      ${this.kv("bundler", "feVite")}
      ${this.kv("dernier module", "hmrLast")}
      <div class="tag"><b>Backend &amp; frontend, un seul process.</b> HMR Vite branché au runtime — sauvegarde un composant, la barre pulse.</div>
    </div>`;
  }

  // ── Realtime ──────────────────────────────────────────────────────────

  private wireRealtime(): void {
    // Listeners TOUJOURS branchés (gratuit : `.on` ne génère aucun trafic réseau ;
    // les handlers ne firent que si un canal est abonné). L'état + le pouls de
    // frames restent vivants même OFF (la socket est partagée avec l'app hôte).
    const offState = this.client.onState((state) => {
      this.model.setState(state);
      if (state === "connected") this.refused = false;
      this.scheduleRender();
    });
    // Un refus d'accès (1008) ne doit pas se lire comme une panne : la barre lit
    // les données d'ADMINISTRATION, et sans session administrateur le serveur
    // ferme la socket. On le dit, avec le geste qui le lève.
    // Le refus arrive en statut HTTP depuis que le handshake se juge AVANT le
    // 101 (sonde : 401/403) ; 1008 reste celui d'une fermeture après coup.
    const offNotice = this.client.onNotice((notice) => {
      // Tout incident de la socket se garde pour l'onglet (les 20 derniers) —
      // alloué au premier : une page saine n'en produit aucun.
      this.noteIncident(this.client, notice);
      if (
        notice.source === "realtime" &&
        (notice.code === 401 || notice.code === 403 || notice.code === 1008)
      )
        this.refused = true;
      this.scheduleRender();
    });
    this.disposers.push(offNotice);
    const offTick = this.client.onStats(() => {
      // OFF → on N'ÉCHANTILLONNE PAS : le compteur de frames est GLOBAL au client
      // partagé (frames des autres consommateurs, ex. Studio) → sinon le graphe
      // « frames/s » continuerait de bouger alors que la barre est désactivée.
      // L'onglet Sockets ouvert se rafraîchit aussi hors direct : ses chiffres
      // sont LOCAUX (aucune trame), seul le graphe reste gaté.
      if (this.live) this.sampleThroughput();
      if (this.live || this.tabOpen("socket") || this.tabOpen("sse"))
        this.scheduleRender();
    });
    this.wireBtn("btnRtt", () => void this.measureRtt());
    const seg = this.el.connTabs;
    if (seg) {
      const onSeg = (ev: Event): void => {
        const key = closestFrom(ev.target, "[data-conn]")?.getAttribute(
          "data-conn",
        );
        if (key === undefined || key === null || key === this.connKey) return;
        this.connKey = key;
        // Une autre socket : son aller-retour se remesure, ses dépliés repartent de zéro.
        this.rtRtt = "—";
        this.rttAsked = false;
        this.rtOpen = null;
        // L'onglet Realtime la suit : son débit repart de zéro, pas au tick suivant.
        this.followRtSocket(this.rtSocket());
        this.scheduleRender();
      };
      seg.addEventListener("click", onSeg);
      this.disposers.push(() => seg.removeEventListener("click", onSeg));
    }
    const sseTabs = this.el.sseTabs;
    if (sseTabs) {
      const onSse = (ev: Event): void => {
        const key = closestFrom(ev.target, "[data-conn]")?.getAttribute(
          "data-conn",
        );
        if (key === undefined || key === null) return;
        this.sseKey = Number(key);
        this.scheduleRender();
      };
      sseTabs.addEventListener("click", onSse);
      this.disposers.push(() => sseTabs.removeEventListener("click", onSse));
    }
    this.wireBtn("btnRtPause", () => {
      this.rtLogPaused = !this.rtLogPaused;
      this.pauseBtn(
        "btnRtPause",
        this.rtLogPaused,
        "Reprendre l'affichage — le journal se recompose avec ce qui est arrivé pendant la pause",
        "Suspendre l'affichage — les trames continuent d'être retenues",
      );
      this.scheduleRender();
    });
    const q = this.el.rtLogQ;
    if (q instanceof HTMLInputElement) {
      const onQ = (): void => {
        this.rtLogQuery = q.value.trim().toLowerCase();
        this.scheduleRender();
      };
      q.addEventListener("input", onQ);
      this.disposers.push(() => q.removeEventListener("input", onQ));
    }
    // `toggle` ne remonte pas : écouté en CAPTURE sur la liste. La charge d'une
    // trame ne se met en forme qu'au dépliage — cent `JSON.stringify` par
    // seconde pour des blocs repliés serait du travail jeté.
    const log = this.el.rtLog;
    if (log) {
      const onToggle = (ev: Event): void => {
        const d = ev.target;
        if (!(d instanceof HTMLDetailsElement)) return;
        const k = d.dataset.k ?? "";
        const open = (this.rtOpen ??= new Set<string>());
        if (d.open) {
          open.add(k);
          const pre = d.querySelector("pre");
          const fr = this.rtShown.find((x) => frameKey(x) === k);
          if (pre && fr) pre.textContent = payloadText(fr);
        } else open.delete(k);
      };
      log.addEventListener("toggle", onToggle, true);
      this.disposers.push(() =>
        log.removeEventListener("toggle", onToggle, true),
      );
    }
    const offStats = this.client.on(CHANNELS.stats, (...a) => {
      const p = a[0];
      if (p && typeof p === "object") this.model.ingestStats(p as StatsPayload);
      this.scheduleRender();
    });
    const offSyslog = this.client.on(CHANNELS.syslog, (...a) => {
      const p = a[0];
      // Seules les lignes de l'APPLICATION relancent les Journaux : celles des
      // appels de la barre n'entrent pas (sinon elle se relirait sans fin).
      if (!p || typeof p !== "object") return;
      if (this.model.ingestSyslog(p) > 0) this.scheduleServer(1500);
      this.scheduleRender();
    });
    this.model.setState(this.client.state);
    this.disposers.push(offState, offTick, offStats, offSyslog, () => {
      this.stopLive();
    });
    // Abonnements (tickers serveur) gérés par le bouton « Mesures » — OFF par
    // défaut (perf). Si la préférence persistée est ON, on démarre au montage.
    if (this.live) this.startLive();
  }

  /**
   * Démarre les abonnements realtime (tickers serveur stats+syslog). REF-COMPTÉ
   * (UNE fois) sur le client PARTAGÉ : un canal reste actif tant qu'un
   * consommateur le veut ; le client ré-abonne seul au reconnect. Idempotent.
   */
  private startLive(): void {
    if (this.liveOff) return;
    this.client.subscribe(CHANNELS.stats);
    this.client.subscribe(CHANNELS.syslog);
    this.liveOff = () => {
      this.client.unsubscribe(CHANNELS.stats);
      this.client.unsubscribe(CHANNELS.syslog);
    };
  }

  /**
   * Ouvre la connexion partagée — à la DEMANDE (panneau ouvert, direct activé),
   * jamais au montage. `connect()` sans argument : il réutilise l'adresse déjà
   * portée par la socket partagée (repasser `this.url`, relative, écraserait la
   * clé), et il est sans effet si l'hôte l'a déjà ouverte.
   */
  private ensureConnected(): void {
    void this.hasSession().then((ok) => {
      if (!ok) {
        // Le serveur refuserait : ne pas tenter, c'est l'échec que le
        // navigateur écrirait dans la console de la page.
        this.refused = true;
        this.scheduleRender();
        return;
      }
      this.client.connect().catch(() => {
        /* la reconnexion et l'état se lisent par `onState` / `onNotice` */
      });
    });
  }

  /**
   * La page a-t-elle une session pour lire les données d'administration ?
   *
   * Socket, journaux et profileur vivent dans la zone d'administration : sans
   * session, chacun répond 401, et le navigateur écrit chaque échec dans la
   * console de la PAGE — qu'aucun code ne peut taire. Une lecture d'identité
   * (`AUTH_ME_PATH`, 200 dans tous les cas) le sait d'avance. `false` sur la
   * seule réponse certaine `{ user: null }` ; toute autre (application sans
   * module de sécurité : 404) laisse tenter, comme avant.
   *
   * Seul le OUI se mémorise ; un NON se relit au prochain besoin : une
   * connexion faite entre-temps (console, autre onglet, serveur redémarré) se
   * voit sans recharger la page. Une seule lecture en vol à la fois. Le coût
   * reste borné — sans session, la socket ne s'ouvre pas, et les Journaux ne
   * se relisent qu'à l'écran, une fois par rafale (`scheduleServer`).
   */
  private hasSession(): Promise<boolean> {
    if (typeof fetch === "undefined") return Promise.resolve(true);
    if (this.sessionCheck !== null) return this.sessionCheck;
    const check = fetch(AUTH_ME_PATH, {
      credentials: "same-origin",
      headers: {
        accept: "application/json",
        "x-request-id": `${this.ownId}${++this.ownSeq}`,
      },
    })
      .then(async (res) => {
        if (res.status !== 200) return true;
        const body: unknown = await res.json();
        return !(
          typeof body === "object" &&
          body !== null &&
          "user" in body &&
          body.user === null
        );
      })
      .catch(() => true)
      .then((ok) => {
        if (!ok) {
          if (this.sessionCheck === check) this.sessionCheck = null;
          this.sessionDenied = true;
        } else if (this.sessionDenied) {
          this.sessionDenied = false;
          this.onSessionGranted();
        }
        return ok;
      });
    this.sessionCheck = check;
    return check;
  }

  /**
   * Une session est apparue après un NON : les requestId cherchés dans les
   * Journaux se recherchent, le profil affiché, s'il avait été refusé, se relit ; le refus que la barre s'était dit à elle-même tombe, et
   * la socket s'ouvre si le panneau ou le direct la veut — sans attendre qu'on
   * replie puis rouvre le panneau.
   */
  private onSessionGranted(): void {
    // Les requestId cherchés dans les Journaux SANS session (document, flux)
    // n'ont rien pu trouver : la recherche se refait, une fois de plus.
    this.documentTried = false;
    this.streamLookups = null;
    this.flowChanged = true; // la vue Page relance la recherche du document
    const sel = this.selected;
    if (
      this.selectedRid === null &&
      sel !== null &&
      "kind" in sel &&
      sel.kind === "request" &&
      sel.net
    )
      this.resolveStream(sel.net);
    // Le profil affiché avait été refusé : il se relit sans qu'on le rechoisisse.
    for (const rid of [this.selectedRid, this.selectedFrame]) {
      if (rid === null) continue;
      const st = this.net.profileState(rid);
      if (st?.status === "error" && st.denied === true) this.fetchProfile(rid);
    }
    if (this.refused) {
      this.refused = false;
      if (this.live || this.bar?.classList.contains("open") === true)
        this.ensureConnected();
    }
    this.scheduleRender();
  }

  /** Arrête les abonnements realtime (relâche la réf de la barre). Idempotent. */
  private stopLive(): void {
    if (!this.liveOff) return;
    this.liveOff();
    this.liveOff = null;
  }

  /** Active/désactive le temps réel (bouton de la barre) + persiste la préférence. */
  setLive(v: boolean): void {
    if (v === this.live && !!this.liveOff === v) return;
    this.live = v;
    lsSet(LS.live, v ? "1" : "0");
    if (v) {
      // Recale la base du compteur GLOBAL → pas de pic « frames/s » au 1ᵉʳ tick.
      this.followRtSocket(this.rtSocket());
      this.ensureConnected();
      this.startLive();
    } else {
      this.stopLive();
      // Fige le graphe « frames/s » à 0 (sinon il resterait sur sa dernière valeur).
      this.rtRate = 0;
      pushCap(this.rtSeries, 0, RT_POINTS);
    }
    this.updateLiveBtn();
    this.scheduleRender();
  }

  /** Met à jour l'aspect du bouton « Mesures » selon l'état. */
  private updateLiveBtn(): void {
    this.renderRealtimeControl(this.model.view.state);
  }

  /**
   * Le contrôle « Mesures » — UN état lisible, tiré de deux faits : la
   * connexion (partagée avec l'hôte) et l'abonnement de la barre (le direct).
   *
   * | direct | connexion          | affiché            |
   * | ------ | ------------------ | ------------------ |
   * | —      | refusée (1008)     | accès refusé       |
   * | oui    | ouverte            | en direct          |
   * | oui    | pas encore ouverte | connexion…         |
   * | non    | ouverte            | en pause           |
   * | non    | fermée             | arrêté             |
   */
  private renderRealtimeControl(state: string): void {
    const btn = this.el.btnLive;
    if (!(btn instanceof HTMLElement)) return;
    const connected = state === "connected";
    let mode: "refused" | "live" | "wait" | "paused" | "off";
    if (this.refused && !connected) mode = "refused";
    else if (this.live && connected) mode = "live";
    // Direct demandé mais socket pas (encore) ouverte : c'est une attente, pas
    // un arrêt — afficher « arrêté » démentirait le clic qu'on vient de faire.
    else if (this.live) mode = "wait";
    else if (connected) mode = "paused";
    else mode = "off";
    const label = {
      refused: "accès refusé",
      live: "en direct",
      wait: "connexion…",
      paused: "en pause",
      off: "arrêté",
    }[mode];
    const tip = {
      refused:
        "Accès refusé : la barre lit les données d'administration. Connecte-toi à la console (/nodefony) avec un compte administrateur, puis réessaie.",
      live: "Mesures et journaux poussés en direct par le serveur — cliquer pour arrêter.",
      wait: "Connexion au serveur en cours — cliquer pour arrêter.",
      paused:
        "Connecté, mais rien n'est poussé — cliquer pour recevoir mesures et journaux en direct.",
      off: "Arrêté : rien n'est poussé — cliquer pour démarrer. Coupé par défaut : le direct maintient des compteurs côté serveur.",
    }[mode];
    this.text("rtCtlState", label);
    btn.setAttribute("class", `rt ui ${mode}`);
    btn.setAttribute("data-tip", tip);
    btn.setAttribute("aria-pressed", this.live ? "true" : "false");
    // Pas d'`aria-label` : le texte VISIBLE (« Mesures arrêté ») est le nom.
    // Un nom réécrit qui ne le reprend pas mot pour mot viole WCAG 2.5.3 — et
    // trompe qui pilote à la voix en lisant l'écran.
  }

  private sampleThroughput(): void {
    const src = this.rtSocket();
    if (src !== this.rtSource) this.followRtSocket(src);
    const total = src.framesReceived;
    this.rtRate = Math.max(0, total - this.prevFrames);
    this.prevFrames = total;
    if (this.rtRate > this.rtPeak) this.rtPeak = this.rtRate;
    pushCap(this.rtSeries, this.rtRate, RT_POINTS);
    this.hmrRate = Math.max(0, this.hmrCount - this.hmrPrev);
    this.hmrPrev = this.hmrCount;
    pushCap(this.hmrSeries, this.hmrRate, RT_POINTS);
  }

  // ── HMR Vite ──────────────────────────────────────────────────────────

  private wireHmr(): void {
    // Observe le HMR via l'événement window `nodefony:hmr` (pont createHotContext
    // injecté côté page) — AUCUNE connexion WebSocket ouverte (≠ ancienne sonde).
    if (!this.frontend) return;
    const dispose = observeViteHmr((e) => this.onHmr(e));
    this.disposers.push(dispose);
  }

  private onHmr(e: HmrEvent): void {
    if (e.kind === "connected") {
      this.viteConnected = true;
    } else if (e.kind === "update") {
      this.hmrCount++;
      this.hmrLast = e.path ?? "(module)";
      this.flashHmr();
    } else if (e.kind === "full-reload") {
      this.hmrCount++;
      this.hmrLast = e.path ?? "full reload";
      this.flashHmr();
    }
    this.scheduleRender();
  }

  /**
   * Signale une activité (requête, mise à jour HMR) : le filet balaie tant
   * qu'il en arrive, puis s'immobilise à la fin du tour en cours.
   */
  private markActivity(): void {
    const bar = this.bar;
    if (bar === null) return;
    if (bar.classList.contains("flowing")) this.flowAgain = true;
    else bar.classList.add("flowing");
  }

  private flashHmr(): void {
    this.markActivity();
    const node = this.el.hmrBig;
    if (!node) return;
    node.setAttribute("class", "hmr-big hmr-flash");
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => {
      node.setAttribute("class", "hmr-big");
    }, 600);
  }

  // ── Network ─────────────────────────────────────────────────────────────

  private wireNetwork(): void {
    if (!this.networkEnabled) return;
    // Préfixe du dev server Vite (modules ESM + HMR, relayés sous `/_vite/`) — ces appels
    // n'ont pas de X-Request-Id et ne sont pas des requêtes Nodefony → on les
    // exclut du panneau (sinon il est noyé de bruit non profilable).
    const viteOrigin = this.frontend?.viteOrigin ?? "";
    const uninstall = installNetworkInterceptor({
      onChange: (e) => this.onNetEntry(e),
      ignore: (url, kind) =>
        url.includes(this.profilerBase) ||
        url.includes(SYSLOG_SEARCH) ||
        // Le diagnostic de la socket de la barre (un GET sur son adresse quand
        // la connexion échoue) : la plomberie de la barre, pas une requête de
        // la page. La socket elle-même, partagée avec la page, reste visible.
        (kind === "http" && toPath(url) === this.socketPath) ||
        url.includes("/@vite/") ||
        url.includes("/@fs/") ||
        url.includes("/node_modules/.vite/") ||
        (viteOrigin !== "" && url.includes(viteOrigin)),
    });
    this.disposers.push(uninstall);
    this.ingestDocument();
  }

  /**
   * La page elle-même, en première requête du flux : sa navigation n'est ni
   * `fetch` ni XHR, l'intercepteur ne la voit pas. Statut et durée viennent
   * de la Navigation Timing (`responseStatus` manque à certains moteurs :
   * le statut reste alors inconnu, jamais deviné) ; l'identifiant, du serveur
   * qui a rendu la page.
   */
  private ingestDocument(): void {
    if (typeof location === "undefined" || typeof performance === "undefined")
      return;
    const nav =
      typeof performance.getEntriesByType === "function"
        ? performance.getEntriesByType("navigation")[0]
        : undefined;
    const raw =
      nav !== undefined && "responseStatus" in nav ? nav.responseStatus : 0;
    const status = typeof raw === "number" && raw > 0 ? raw : null;
    const end = nav !== undefined && "responseEnd" in nav ? nav.responseEnd : 0;
    this.net.ingest({
      id: 0,
      method: "GET",
      url: location.href,
      path: location.pathname,
      status,
      ok: status === null || status < 400,
      durationMs:
        typeof end === "number" && end > 0 ? Math.round(end * 10) / 10 : null,
      startedAt: 0,
      requestId: this.pageRequestId,
      traceparent: null,
      // La réponse de la page elle-même : ses en-têtes ne sont pas lisibles en JS.
      serverDate: null,
      pending: false,
      error: null,
    });
    this.flowChanged = true;
  }

  private onNetEntry(e: NetEntry): void {
    this.net.ingest(e);
    this.markActivity();
    this.flowChanged = true;
    const sel = this.selected;
    if (
      sel !== null &&
      "kind" in sel &&
      sel.kind === "request" &&
      sel.net?.id === e.id
    ) {
      // La requête choisie en attente vient de recevoir sa réponse : son
      // `requestId` est enfin lisible, son profil peut se demander.
      // Un flux SSE choisi ouvert repasse ici à sa fermeture : c'est alors
      // seulement que son profil existe (`wantProfile` ne demande qu'une fois).
      if (
        e.requestId !== null &&
        (this.selectedRid === null || e.stream?.kind === "sse")
      ) {
        this.selectedRid = e.requestId;
        this.wantProfile(e, e.requestId);
      } else if (e.requestId === null) this.resolveStream(e);
      this.detailVersion++;
    }
    if (!e.pending) this.scheduleServer(1500);
    this.scheduleRender();
  }

  /**
   * Une ligne a été choisie (`null` : la sélection est levée). Une requête
   * ouvre son profil serveur dans le panneau latéral ; une ligne serveur, son
   * détail. Un seul panneau pour les trois vues.
   */
  private selectItem(item: FlowItem | null): void {
    this.selected = item;
    this.selectedFrame = null;
    this.selectedRid = requestIdOf(item);
    this.detailVersion++;
    const rid = this.selectedRid;
    if (
      rid === null &&
      item !== null &&
      "kind" in item &&
      item.kind === "request" &&
      item.net
    ) {
      this.resolveStream(item.net);
    }
    if (rid && item !== null && "kind" in item && item.kind === "request") {
      // Garantit une hauteur de panneau suffisante pour voir le waterfall.
      // Transitoire (non persisté → ne piétine pas la hauteur choisie par
      // l'utilisateur au resize).
      const minDetail = detailPanelH();
      if (this.panelH < minDetail) this.setPanelH(minDetail);
      this.wantProfile(item.net, rid);
      this.announceSelection(rid);
    }
    this.scheduleRender();
  }

  /**
   * Demande le profil serveur d'un appel, une fois. Jamais pour une connexion
   * WebSocket : le profileur ne mesure que chacune de ses frames du pont
   * (`<requestId>.<n>`), la demander rendrait toujours 404. Ni pour un flux
   * SSE encore ouvert : le serveur prend un profil à la FIN de la requête,
   * la demande repart à sa fermeture (`onNetEntry`).
   */
  private wantProfile(e: NetEntry | null | undefined, rid: string): void {
    const s = e?.stream;
    if (s?.kind === "ws") this.fetchFrames(rid);
    else if (s?.kind === "sse" && s.state !== "closed") return;
    else if (this.profileWanted(rid)) this.fetchProfile(rid);
  }

  /**
   * Faut-il (re)demander ce profil ? Jamais demandé, ou REFUSÉ : comme la
   * lecture d'identité (`hasSession`), un refus ne se mémorise pas — une
   * session a pu s'ouvrir depuis.
   */
  private profileWanted(rid: string): boolean {
    const st = this.net.profileState(rid);
    return st === undefined || (st.status === "error" && st.denied === true);
  }

  /**
   * Les appels passés par une socket : `recent?connection=` du profileur, qui ne
   * rend QUE ses frames, cherchées sur tout l'anneau. Relu à chaque choix — la
   * liste grandit tant que la socket vit ; l'ancienne reste affichée d'ici là.
   */
  private fetchFrames(rid: string): void {
    const frames = (this.frames ??= new Map());
    if (typeof fetch === "undefined" || frames.get(rid) === "loading") return;
    if (!frames.has(rid)) {
      if (frames.size >= 32) frames.clear();
      frames.set(rid, "loading");
    }
    this.ownFetch(
      `${this.profilerBase}/recent?connection=${encodeURIComponent(rid)}&limit=200`,
    )
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status));
        return res.json();
      })
      .then(
        // Rangées par rang, une fois : le profileur les rend dans l'ordre où
        // elles ont FINI, un appel lent après un rapide lancé plus tard.
        (body: unknown) =>
          frames.set(
            rid,
            summaryRows(body).sort(
              (a, b) =>
                (frameIndexOf(b.requestId, rid) ?? 0) -
                (frameIndexOf(a.requestId, rid) ?? 0),
            ),
          ),
        () => frames.set(rid, "error"),
      )
      .finally(() => {
        if (rid === this.selectedRid) this.detailVersion++;
        this.scheduleRender();
      });
  }

  /** Choisit (ou relâche) un appel de la socket : son profil s'affiche sous la liste. */
  private selectFrame(id: string): void {
    this.selectedFrame = id === this.selectedFrame ? null : id;
    if (this.selectedFrame !== null && this.profileWanted(id))
      this.fetchProfile(id);
    this.detailVersion++;
    this.scheduleRender();
  }

  /** Les appels d'une socket, puis le profil de celui choisi. */
  private framesHtml(rid: string): string {
    const st = this.frames?.get(rid);
    const n = Array.isArray(st) ? ` (${st.length})` : "";
    let out = `<div class="wf-title">appels passés par la socket${n} — chacun a son profil</div>`;
    if (st === undefined || st === "loading")
      return out + `<div class="det-loading">lecture du profileur…</div>`;
    if (st === "error")
      return out + `<div class="det-err">profileur injoignable.</div>`;
    // L'outillage passé par la socket (la console qui lit ses données) n'est
    // pas l'application : masqué comme dans la liste.
    const shown = this.feedHideConsole
      ? st.filter((f) => !isToolingCall({ path: f.url }))
      : st;
    const masked = st.length - shown.length;
    if (masked > 0)
      out += `<div class="empty">${masked} appel${masked > 1 ? "s" : ""} de l'outillage masqué${masked > 1 ? "s" : ""}.</div>`;
    if (shown.length === 0)
      return (
        out +
        `<div class="empty">aucun appel du pont (api.request) par cette socket — dépliez la ligne pour ses journaux.</div>`
      );
    out += `<div class="q-list">`;
    for (const f of shown) {
      out +=
        `<button type="button" class="q-row frame${f.requestId === this.selectedFrame ? " sel" : ""}" data-frame="${escapeHtml(f.requestId)}">` +
        `<span class="q-meta">#${frameIndexOf(f.requestId, rid) ?? "?"}</span>` +
        `<span class="q-sql">${escapeHtml(`${f.method ?? ""} ${f.route ?? f.url}`)}</span>` +
        `<span class="q-meta s${statusFamily(f.status)}">${f.status ?? "—"}</span>` +
        `<span class="q-meta">${f.durationMs === null ? "—" : `${f.durationMs} ms`}</span>` +
        `</button>`;
    }
    out += `</div>`;
    const sel = this.selectedFrame;
    if (sel === null) return out;
    const ps = this.net.profileState(sel);
    return (
      out +
      (!ps || ps.status === "loading"
        ? `<div class="det-loading">profil de l'appel — chargement…</div>`
        : ps.status === "ready"
          ? this.profileHtml(ps.profile)
          : `<div class="det-err">profil de l'appel introuvable (évincé du tampon ?).</div>`)
    );
  }

  /**
   * Pont vers une app hôte (ex. Studio) : un clic sur une requête ouvre le même
   * requestId dans son Suivi de requête — qui reconstitue aussi le cycle d'un
   * WebSocket. CustomEvent → 0 couplage (no-op si aucun listener).
   */
  private announceSelection(rid: string): void {
    if (typeof window === "undefined") return;
    try {
      window.dispatchEvent(
        new CustomEvent(PLATFORM_EVENTS.debugbarSelect, {
          detail: { requestId: rid },
        }),
      );
    } catch {
      /* CustomEvent indispo (très vieux env) → ignore */
    }
  }

  /**
   * Déplie ou replie une requête — chevron, ou `→` / `←` au clavier. Déplier
   * relit ses lignes au serveur (la recherche des Journaux, `scope=trace`) :
   * à la demande, jamais en tâche de fond.
   */
  private toggleItem(item: FlowItem, act: string): void {
    if (!("kind" in item) || item.kind !== "request" || !item.requestId) return;
    const open =
      act === "expand" ? true : act === "collapse" ? false : !item.expanded;
    if (open === item.expanded) return;
    if (open) {
      (this.expanded ??= new Set()).add(item.key);
      this.fetchLines(item.requestId);
    } else this.expanded?.delete(item.key);
    this.flowChanged = true;
    this.render();
  }

  /** Change de vue : Page, Direct ou Journaux. */
  private setFlowView(view: FlowView): void {
    this.flowView = view;
    this.bar
      ?.querySelectorAll("[data-flow]")
      .forEach((b) =>
        b.setAttribute(
          "aria-pressed",
          String(b.getAttribute("data-flow") === view),
        ),
      );
    // Les requêtes de la page ne sont jamais masquées : le filtre console
    // n'a de sens qu'en Direct et dans les Journaux.
    this.el.consoleChip?.toggleAttribute("hidden", false);
    this.feedView?.select(null);
    this.markServerStale();
    this.feedDirty = true;
    this.render();
  }

  /** La recherche des Journaux est à refaire (filtre, vue, vider). */
  private markServerStale(): void {
    this.serverStale = true;
  }

  /**
   * Redemande la liste des Journaux après un délai — regroupe une rafale
   * (lignes en direct, appels qui se terminent) en UNE requête. Rien tant que
   * la vue n'est pas à l'écran.
   */
  private scheduleServer(delayMs: number): void {
    // En pause, ce qui arrive n'est pas relu : la reprise relit les Journaux.
    if (this.frozen !== null) return;
    this.serverStale = true;
    if (this.serverTimer !== null || this.flowView !== "server") return;
    this.serverTimer = setTimeout(() => {
      this.serverTimer = null;
      this.scheduleRender();
    }, delayMs);
  }

  /**
   * Lit la recherche des Journaux de la console (`/nodefony/syslog/api/logs/
   * search`) — le back du Studio, mêmes paramètres. Rend les lignes, ou lève
   * avec le statut HTTP en message.
   */
  private async searchLogs(params: URLSearchParams): Promise<ILogRecord[]> {
    const res = await this.ownFetch(`${SYSLOG_SEARCH}?${params.toString()}`, {
      credentials: "same-origin",
    });
    if (!res.ok) throw new Error(String(res.status));
    const rows = logRows(await res.json());
    if (rows === null) throw new Error("réponse illisible");
    return rows;
  }

  /** Recherche groupée par requête, filtres de la barre — la vue Journaux. */
  private fetchServer(): void {
    if (typeof fetch === "undefined" || this.serverState === "loading") return;
    this.serverStale = false;
    this.serverState = "loading";
    const p = new URLSearchParams({
      groupByRequest: "true",
      order: "timeStamp:DESC",
      limit: "200",
    });
    if (this.feedSevs.size !== SEVERITY_NAMES.length)
      for (const s of this.feedSevs)
        p.append("severity", SEVERITY_NAMES[s] ?? "");
    if (this.feedHideConsole) p.set("hideConsole", "true");
    if (this.feedHideFramework) p.set("excludeModule", "nodefony");
    if (this.feedQuery !== "") p.set("q", this.feedQuery);
    if (this.serverFrom > 0) p.set("from", String(this.serverFrom));
    this.searchLogs(p)
      .then(
        (rows) => {
          // Les relectures de la barre elle-même : jamais montrées, même
          // l'outillage affiché — ce n'est pas ce que fait l'application.
          this.serverRows = rows.filter(
            (r) => !isToolingRequestId(r.requestId),
          );
          this.serverState = "idle";
        },
        (err: unknown) => {
          const status = err instanceof Error ? err.message : "";
          this.serverState =
            status === "401" || status === "403" ? "denied" : "error";
        },
      )
      .finally(() => {
        this.flowChanged = true;
        this.scheduleRender();
      });
  }

  /** Relit les lignes d'une requête — la lecture du Suivi de requête du Studio. */
  private fetchLines(rid: string): void {
    if (typeof fetch === "undefined") return;
    // Borné : un cache de dépliages, pas une copie des journaux.
    if (this.lines.size >= 64) this.lines.clear();
    this.lines.set(rid, "loading");
    const p = new URLSearchParams({
      requestId: rid,
      order: "timeStamp:ASC",
      limit: "300",
      scope: "trace",
    });
    this.searchLogs(p)
      .then(
        (rows) => this.lines.set(rid, rows.map(recordToLine)),
        () => this.lines.set(rid, "error"),
      )
      .finally(() => {
        this.flowChanged = true;
        this.scheduleRender();
      });
  }

  /**
   * Le document n'est ni `fetch` ni XHR : son `requestId` vient du serveur
   * qui l'a rendu (option `page`), sinon de SA ligne d'accès dans les
   * Journaux — même méthode, même chemin, au moment du chargement. Une seule
   * tentative.
   */
  private resolveDocument(): void {
    const doc = this.net.get(0);
    if (
      this.documentTried ||
      doc === undefined ||
      doc.requestId !== null ||
      typeof fetch === "undefined" ||
      typeof performance === "undefined"
    )
      return;
    this.documentTried = true;
    void this.resolveAccess(
      doc,
      "GET",
      location.pathname + location.search,
      Math.round(performance.timeOrigin),
    );
  }

  /**
   * Cherche le requestId d'un flux choisi : un WebSocket par sa ligne d'accès,
   * écrite à l'ouverture ; un flux SSE quand il est fermé, le serveur
   * n'écrivant la sienne qu'à la fin. Une seule recherche par flux.
   */
  private resolveStream(e: NetEntry): void {
    const s = e.stream;
    if (
      s === undefined ||
      e.requestId !== null ||
      e.pending ||
      e.error !== null ||
      (s.kind === "sse" && s.state !== "closed") ||
      this.streamLookups?.has(e.id) === true ||
      typeof performance === "undefined"
    )
      return;
    (this.streamLookups ??= new Map()).set(e.id, "loading");
    const at = s.kind === "ws" ? e.startedAt : (s.closedAt ?? e.startedAt);
    void this.resolveAccess(
      e,
      s.kind === "ws" ? "WS" : "GET",
      pathAndQuery(e.url),
      Math.round(performance.timeOrigin + at),
    ).then((found) => {
      if (found) this.streamLookups?.delete(e.id);
      else this.streamLookups?.set(e.id, "missing");
      this.detailVersion++;
      this.scheduleRender();
    });
  }

  /**
   * Donne à un appel le requestId que le navigateur n'a pas pu lire (document,
   * WebSocket, `EventSource`) : sa ligne d'accès dans les Journaux, par la
   * règle du cœur {@link findAccessLine}. Si l'appel est choisi, son profil
   * se demande et l'hôte est prévenu.
   *
   * @returns `true` quand la ligne a été trouvée
   */
  private resolveAccess(
    e: NetEntry,
    method: string,
    path: string,
    at: number,
  ): Promise<boolean> {
    // Les SEULES lignes d'accès de ce chemin : une recherche groupée sur la
    // fenêtre rendait toutes les lignes du démarrage de la page, et la limite
    // tombait avant la bonne (vécu : la socket du Studio « introuvable »).
    const q = path.split("?")[0] ?? path;
    const p = new URLSearchParams({
      msgid: "req",
      q,
      order: "timeStamp:ASC",
      limit: "50",
      from: String(at - 2000),
      to: String(at + 60000),
    });
    return this.searchLogs(p).then(
      (rows) => {
        const rid = findAccessLine(rows, method, path, at)?.requestId;
        const live = this.net.get(e.id);
        if (!rid || live === undefined) return false;
        // L'intercepteur ne lit jamais cet identifiant pour ces appels : le
        // poser sur l'entrée vivante survit à ses mises à jour suivantes.
        live.requestId = rid;
        this.net.ingest(live);
        this.flowChanged = true;
        const sel = this.selected;
        if (
          sel !== null &&
          "kind" in sel &&
          sel.kind === "request" &&
          sel.net?.id === e.id
        ) {
          this.selectedRid = rid;
          this.detailVersion++;
          this.wantProfile(live, rid);
          this.announceSelection(rid);
        }
        this.scheduleRender();
        return true;
      },
      () => false,
    );
  }

  /**
   * Un appel de la barre elle-même : JSON, et marqué par son requestId (`ownId`)
   * — le serveur l'adopte, et ses lignes ne relancent ni ne s'affichent.
   */
  private ownFetch(url: string, init: RequestInit = {}): Promise<Response> {
    // Sans session, le 401 se fabrique ICI : les appelants le lisent comme
    // avant (« réservé à une session administrateur »), et la console de la
    // page n'en voit rien.
    return this.hasSession().then((ok) =>
      ok
        ? fetch(url, {
            ...init,
            headers: {
              accept: "application/json",
              "x-request-id": `${this.ownId}${++this.ownSeq}`,
            },
          })
        : new Response(null, { status: 401 }),
    );
  }

  /** Fetch `/{profilerBase}/{requestId}` (ignoré par l'intercepteur). */
  private fetchProfile(requestId: string): void {
    if (typeof fetch === "undefined") return;
    this.net.setProfileState(requestId, { status: "loading" });
    this.ownFetch(`${this.profilerBase}/${encodeURIComponent(requestId)}`)
      .then(async (res) => {
        if (res.status === 404) {
          // Le 404 dit depuis quand l'anneau sait quelque chose : de quoi
          // distinguer un redémarrage d'une éviction (`missingProfileCause`).
          const body: unknown = await res.json().catch(() => null);
          this.net.setProfileState(requestId, {
            status: "missing",
            startedAt: numberField(body, "startedAt"),
            clearedAt: numberField(body, "clearedAt"),
          });
          return;
        }
        if (res.status === 401 || res.status === 403) {
          this.net.setProfileState(requestId, {
            status: "error",
            message: `HTTP ${res.status} — réservé à une session administrateur`,
            denied: true,
          });
          return;
        }
        const ct = res.headers.get("content-type") ?? "";
        if (!res.ok || !ct.includes("application/json")) {
          // Réponse non-JSON = souvent le fallback SPA de Vite (path
          // `/nodefony/profiler/api` non proxifié) → message actionnable.
          this.net.setProfileState(requestId, {
            status: "error",
            message: res.ok
              ? "réponse non-JSON (path profiler non proxifié par Vite ?)"
              : `HTTP ${res.status}`,
          });
          return;
        }
        const profile = (await res.json()) as ProfileEntry;
        this.net.setProfileState(requestId, { status: "ready", profile });
      })
      .catch((err: unknown) => {
        this.net.setProfileState(requestId, {
          status: "error",
          message: err instanceof Error ? err.message : "fetch failed",
        });
      })
      .finally(() => {
        if (requestId === this.selectedRid || requestId === this.selectedFrame)
          this.detailVersion++;
        this.scheduleRender();
      });
  }

  // ── Rendu ─────────────────────────────────────────────────────────────

  private scheduleRender(): void {
    if (typeof requestAnimationFrame === "undefined") {
      this.render();
      return;
    }
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this.render();
    });
  }

  private text(key: string, value: string): void {
    const node = this.el[key];
    if (node) node.textContent = value;
  }

  /** className safe pour HTML *et* SVG (SVGElement.className n'est pas une string). */
  private cls(key: string, value: string): void {
    this.el[key]?.setAttribute("class", value);
  }

  private setPoints(
    lineKey: string,
    areaKey: string | null,
    series: number[],
    tier: string,
    height: number,
    max?: number,
  ): void {
    const pts = sparklinePoints(series, CHART_W, height, max);
    this.el[lineKey]?.setAttribute("points", pts);
    this.el[lineKey]?.setAttribute("class", `spark ${tier}`);
    if (areaKey) {
      const area = this.el[areaKey];
      if (area) {
        area.setAttribute(
          "points",
          pts ? `${pts} ${CHART_W},${height} 0,${height}` : "",
        );
        area.setAttribute("class", `area ${tier}`);
      }
    }
  }

  private render(): void {
    if (!this.bar) return;
    const v = this.model.view;
    this.renderStrip(v);
    // L'aller-retour se remesure à CHAQUE ouverture de l'onglet (D1).
    if (!this.tabOpen("socket")) this.rttAsked = false;
    if (!this.tabOpen("runtime")) this.srvAsked = false;
    if (!this.tabOpen("perf")) this.pageAsked = false;
    if (!this.bar.classList.contains("open")) return; // panneau fermé → stop
    this.text("sockTab", String(this.pageSockets().length));
    this.text("sseTab", String(this.sseStreams().length));
    switch (this.activeTab) {
      case "realtime":
        this.renderRealtimePane();
        break;
      case "socket":
        this.renderSocketPane();
        break;
      case "sse":
        this.renderSsePane();
        break;
      case "requests":
        this.renderRequestsPane(v);
        break;
      case "perf":
        this.renderPerf(v);
        break;
      case "kernel":
        this.renderKernel();
        break;
      case "runtime":
        this.renderRuntime(v);
        break;
    }
  }

  /** Bandeau toujours visible (chips + pouls) — léger. */
  private renderStrip(v: DebugBarView): void {
    const cpuT = gauge(v.cpuPercent, PCT_WARN, PCT_CRIT);
    const memT = gauge(v.heapPercent, PCT_WARN, PCT_CRIT);
    // env + branche
    // Ce qu'on ne sait pas ne s'affiche pas : un badge « env » ou une branche
    // « — » se lisent comme des valeurs, et ne disent rien.
    const env = v.env || this.initialEnv;
    this.text("envBadge", ENV_LABEL[env] ?? env);
    this.cls("envBadge", `env-badge ${envClass(env)}`);
    this.el.envBadge?.toggleAttribute("hidden", !env);
    this.el.envBadge?.setAttribute(
      "data-tip",
      `Environnement du serveur : ${env}`,
    );
    this.text("branchName", v.branch);
    this.el.branch?.toggleAttribute("hidden", !v.branch);
    this.el.branch?.setAttribute(
      "data-tip",
      `Branche git de la copie de travail : ${v.branch}`,
    );
    // La pastille dit l'environnement comme la bande : même mot, même couleur.
    this.text("mEnv", ENV_LABEL[env] ?? env);
    this.cls("mEnv", `mbadge ${envClass(env)}`);
    this.cls("mdot", `dot ${v.state}`);
    this.text("mrate", `${this.rtRate}/s`);
    this.renderRealtimeControl(v.state);
    this.text("hmrChip", String(this.hmrCount));
    const kchip = this.el.kChip;
    if (kchip instanceof HTMLElement) {
      kchip.hidden = this.kprobe === null;
      kchip.setAttribute("class", `chip goto kchip st-${this.kstate}`);
      this.text("kChipState", KERNEL_STATE_LABEL[this.kstate] ?? this.kstate);
    }
    const kdot = this.el.kTabDot;
    if (kdot instanceof HTMLElement) kdot.hidden = this.kprobe === null;
    this.text("rt", `${this.rtRate}/s`);
    this.cls("rt", "v blue");
    this.el.rtMini?.setAttribute(
      "points",
      sparklinePoints(this.rtSeries, MINI_W, MINI_H),
    );
    this.el.rtMini?.setAttribute("class", "spark rt");
    // mini cpu / mem / loop
    this.text("cpu", `${v.cpuPercent}%`);
    this.cls("cpu", `v ${cpuT}`);
    this.text("mem", `${v.heapPercent}%`);
    this.cls("mem", `v ${memT}`);
    this.el.cpuMini?.setAttribute(
      "points",
      sparklinePoints(v.cpuSeries, MINI_W, MINI_H, 100),
    );
    this.el.cpuMini?.setAttribute("class", `spark ${cpuT}`);
    this.el.memMini?.setAttribute(
      "points",
      sparklinePoints(v.heapSeries, MINI_W, MINI_H, 100),
    );
    this.el.memMini?.setAttribute("class", `spark ${memT}`);
    // chips
    if (this.networkEnabled) {
      const all = !this.feedHideConsole;
      this.text("netChip", String(this.net.totalOf(all)));
      this.cls("netChip", this.net.errorsOf(all) > 0 ? "crit" : "blue");
    }
    this.text("logs", String(v.logTotal));
    this.text("err", String(v.errorCount));
    // L'onglet compte ce qu'il liste en premier : les requêtes, ou à défaut
    // (intercepteur coupé) les lignes du serveur.
    const tooling = !this.feedHideConsole;
    this.text(
      "reqTab",
      String(this.networkEnabled ? this.net.totalOf(tooling) : v.logTotal),
    );
    this.cls(
      "reqTab",
      this.net.errorsOf(tooling) > 0 || v.errorCount > 0
        ? "tcount crit"
        : "tcount",
    );
  }

  /** Cet onglet est-il à l'écran ? Rien du détail ne se lit sinon. */
  private tabOpen(id: TabId): boolean {
    return (
      this.activeTab === id && this.bar?.classList.contains("open") === true
    );
  }

  /**
   * Mesure l'aller-retour (`nodefony:kernel:ping`) — à l'ouverture de l'onglet et
   * au bouton, jamais en boucle (D1) : chaque mesure écrit deux trames dans le
   * journal qu'on lit pour diagnostiquer.
   */
  private async measureRtt(): Promise<void> {
    const c = this.shownSocket();
    if (c === null) return;
    const methods = c.serverMethods;
    this.rtRttTone = "muted";
    if (c.state !== "connected") this.rtRtt = "socket non connectée";
    else if (methods !== null && !methods.includes(PLATFORM_METHODS.ping))
      this.rtRtt = "non offert par ce serveur";
    else {
      this.rtRtt = "mesure…";
      this.scheduleRender();
      try {
        const r = await c.ping(3000);
        this.rtRtt = `${r.rtt} ms à ${fmtClock(Date.now())}`;
        this.rtRttTone = "";
      } catch (e) {
        // Refus de la politique de la méthode (-32001) : réservée à un autre
        // rôle — la connexion va bien, c'est la mesure qui n'est pas permise.
        if (e instanceof RpcError && e.code === -32001) {
          this.rtRtt = "non permis pour ce rôle";
        } else {
          this.rtRtt = `échec — ${e instanceof Error ? e.message : String(e)}`;
          this.rtRttTone = "warn";
        }
      }
    }
    this.scheduleRender();
  }

  /** Pose `html` dans la zone `key` seulement s'il a changé — un focus clavier survit. */
  private setHtml(key: string, html: string): void {
    const node = this.el[key];
    if (!node || this.rtHtml.get(key) === html) return;
    this.rtHtml.set(key, html);
    node.innerHTML = html;
  }

  private renderRealtimePane(): void {
    // La socket choisie dans l'onglet Socket — celle de l'application d'abord,
    // jamais d'office celle de la barre, qui ne mesurerait qu'elle-même.
    const s = this.rtSocket();
    const live = s.state === "connected";
    this.text("rtBig", String(this.rtRate));
    this.setPoints("rtLine", "rtArea", this.rtSeries, "rt", 38);
    this.text(
      "rtSock",
      `${socketPath(s.url)}${s === this.client ? " · barre de debug" : ""}`,
    );
    this.text("rtTransport", "WebSocket");
    this.text("rtProto", describeCodec(s.codec));
    this.text("rtState", s.state);
    this.cls("rtState", `v ${live ? "ok" : "warn"}`);
    this.text("rtFrames", String(s.framesReceived));
    this.text("rtPeak", `${this.rtPeak}/s`);
    if (this.frontend) {
      this.text("hmrBig", String(this.hmrCount));
      this.setPoints("hmrLine", "hmrArea", this.hmrSeries, "fe", 34);
      this.text("feVite", this.viteConnected ? "Vite · connecté" : "Vite · …");
      this.cls("feVite", `v ${this.viteConnected ? "ok" : "warn"}`);
      this.text("hmrLast", this.hmrLast);
    }
  }

  /**
   * Les sockets de la page — partagées (`NodefonySocket.shared()`) ET privées
   * connectées (`new NodefonySocket`, `fromContract()`) —, celles de
   * l'application d'abord, celle de la barre en dernier.
   */
  private pageSockets(): InspectableSocket[] {
    return [...pageSockets().filter((x) => x !== this.client), this.client];
  }

  /** La socket que mesure l'onglet Realtime : la socket affichée, sinon la barre. */
  private rtSocket(): InspectableSocket {
    return this.shownSocket() ?? this.client;
  }

  /**
   * Le débit suit une AUTRE socket : sa courbe et son pic repartent de zéro,
   * et la base du compteur est recalée — sinon le premier échantillon serait
   * l'écart entre deux compteurs qui n'ont rien à voir.
   */
  private followRtSocket(src: InspectableSocket): void {
    this.rtSource = src;
    this.prevFrames = src.framesReceived;
    this.rtRate = 0;
    this.rtPeak = 0;
    this.rtSeries.length = 0;
  }

  /** La socket affichée : celle choisie, sinon la première de la page. */
  private shownSocket(): InspectableSocket | null {
    const list = this.pageSockets();
    return list.find((x) => x.url === this.connKey) ?? list[0] ?? null;
  }

  /**
   * Les flux SSE de la page, tels que l'intercepteur réseau les voit — quelle
   * que soit la bibliothèque qui les ouvre (EventSource, fetch, NodefonySse).
   */
  private sseStreams(): NetEntry[] {
    const out: NetEntry[] = [];
    if (this.networkEnabled)
      for (const e of this.net.entries())
        if (e.stream?.kind === "sse") out.push(e);
    return out;
  }

  private renderSsePane(): void {
    const streams = this.sseStreams();
    const shown = streams.find((e) => e.id === this.sseKey) ?? streams[0];
    this.setHtml(
      "sseTabs",
      streams
        .map((e) =>
          connTab(
            String(e.id),
            `${e.method} ${e.path}`,
            e.stream?.state === "open"
              ? "ok"
              : e.stream?.state === "connecting"
                ? "warn"
                : "",
            String(shown?.id ?? ""),
            e.url,
          ),
        )
        .join(""),
    );
    this.el.sseView?.toggleAttribute("hidden", shown === undefined);
    const empty = this.el.sseEmpty;
    if (empty) {
      empty.toggleAttribute("hidden", shown !== undefined);
      empty.textContent = this.networkEnabled
        ? "Aucun flux SSE sur cette page."
        : "Observation réseau coupée (option network: false) : les flux SSE ne sont pas vus.";
    }
    if (shown !== undefined) this.renderSseView(shown);
  }

  /** Retient un incident d'une socket (les 20 derniers). */
  private noteIncident(sock: InspectableSocket, notice: NodefonyNotice): void {
    const map = (this.sockIncidents ??= new Map<
      InspectableSocket,
      NodefonyNotice[]
    >());
    let inc = map.get(sock);
    if (inc === undefined) map.set(sock, (inc = []));
    inc.unshift(notice);
    if (inc.length > 20) inc.pop();
  }

  /**
   * La carte d'identité de la socket montrée : en-tête (adresse, état, format),
   * lignes clé/valeur du cœur, puis le tableau des canaux tenus et de leur
   * présence — serrée pour la hauteur bornée du panneau.
   */
  private renderSocketCard(snap: SocketSnapshot): void {
    const url = snap.url ?? "—";
    this.setHtml(
      "skUrl",
      `<span title="${escapeHtml(url)}">${escapeHtml(socketPath(snap.url))}</span>`,
    );
    const tone =
      snap.state === "connected"
        ? "ok"
        : snap.state === "connecting" || snap.state === "reconnecting"
          ? "warn"
          : "crit";
    this.setHtml(
      "skState",
      `<span class="${tone}">● ${escapeHtml(describeState(snap))}</span>`,
    );
    // Les lignes du CŒUR (celles de la console) : la barre ne retire que ce que
    // son en-tête et son tableau des canaux montrent déjà, et serre l'identité.
    const id = snap.identity;
    this.setHtml(
      "skRows",
      describeSocket(snap)
        .filter((r) => !SOCKET_ROWS_SHOWN_ELSEWHERE.has(r.label))
        .map((r) => {
          if (r.label === "identité" && id?.authenticated === true) {
            const who = [id.userIdentifier || "authentifié", id.type]
              .filter(Boolean)
              .join(" · ");
            return id.roles.length === 0
              ? kvHtml(r.label, who, r.hint)
              : kvHtml(
                  r.label,
                  `${who} · ${counted(id.roles.length, "rôle")}`,
                  `Rôles : ${id.roles.join(", ")}. ${r.hint}`,
                );
          }
          if (r.label === "trames perdues")
            return kvHtml(
              r.label,
              r.value,
              r.hint,
              describeLosses(snap).lost ? "warn" : "",
            );
          return kvHtml(r.label, r.value, r.hint);
        })
        .join(""),
    );
    this.text("skChN", `(${snap.channels.length})`);
    // Le lecteur se reconnaît dans la liste : son identifiant devient son nom.
    const reader =
      id?.authenticated === true && id.id
        ? { id: id.id, name: id.userIdentifier || id.id }
        : undefined;
    this.setHtml(
      "skChannels",
      snap.channels.length === 0
        ? `<tr><td class="c muted" colspan="3">aucun</td></tr>`
        : snap.channels
            .map((ch, i) => {
              const status = snap.presence[i] ?? PRESENCE_NONE;
              const quiet = status.kind !== "followed";
              return `<tr><td class="c" title="${escapeHtml(ch)}">${escapeHtml(shortenIds(ch))}</td><td class="p${quiet ? " muted" : ""}">${escapeHtml(describePresence(status, reader))}</td><td class="ver">${escapeHtml(describePresenceVersion(status))}</td></tr>`;
            })
            .join(""),
    );
  }

  private renderSocketPane(): void {
    const list = this.pageSockets();
    const c = this.shownSocket();
    this.setHtml(
      "connTabs",
      list
        .map((x) =>
          connTab(
            x.url ?? "",
            `${socketPath(x.url)}${x === this.client ? " · barre de debug" : ""} · ${codecBadges(x.codec).codec}`,
            x.state === "connected"
              ? "ok"
              : x.state === "connecting" || x.state === "reconnecting"
                ? "warn"
                : "",
            c?.url ?? "",
            x.url ?? "",
          ),
        )
        .join(""),
    );
    if (c === null) return;
    // Une autre socket de la page : on écoute ses incidents dès qu'on la montre.
    if (c !== this.client && this.sockWatched?.has(c) !== true) {
      (this.sockWatched ??= new Set<InspectableSocket>()).add(c);
      const off = c.onNotice((n) => {
        this.noteIncident(c, n);
        this.scheduleRender();
      });
      this.disposers.push(off);
      // Ses trames aussi : sans cet écouteur, le journal ne se redessinait
      // qu'aux trames de la barre — la requête d'une socket d'application, CBOR
      // ou texte, était retenue mais restait invisible. Un rendu par image au
      // plus (`scheduleRender`), et seulement onglet ouvert.
      const offFrames = c.onFrame(() => {
        if (
          !this.rtLogPaused &&
          (this.tabOpen("socket") || this.tabOpen("realtime"))
        )
          this.scheduleRender();
      });
      this.disposers.push(offFrames);
    }
    // Mesuré une fois l'ACCUEIL reçu : ouverte ne suffit pas — le ping partait
    // avant que le serveur ait dit ses méthodes, et un serveur qui ne l'offre
    // pas répondait une erreur… inscrite au journal de l'APPLICATION.
    if (!this.rttAsked && c.state === "connected" && c.serverMethods !== null) {
      this.rttAsked = true;
      void this.measureRtt();
    }
    this.text("rtRtt", this.rtRtt);
    this.cls("rtRtt", this.rtRttTone);
    // Rien à mesurer chez un serveur qui n'offre pas le ping : pas de bouton.
    const btnRtt = this.el.btnRtt;
    if (btnRtt instanceof HTMLElement)
      btnRtt.hidden =
        c.serverMethods !== null &&
        !c.serverMethods.includes(PLATFORM_METHODS.ping);
    // En tête du panneau, le format en deux pastilles : ce que l'on cherche
    // d'abord sur une socket binaire, sans lire la ligne « format ».
    const fmt = codecBadges(c.codec);
    this.setHtml(
      "rtFormat",
      `<span class="fmt ${fmt.nature === "binaire" ? "bin" : "txt"}">${fmt.nature}</span><span class="fmt codec">${escapeHtml(fmt.codec)}</span>`,
    );
    // Les MÊMES règles que la console et les vitrines (le cœur met en mots) ;
    // la barre n'en fait que la mise en page, serrée pour sa hauteur bornée.
    this.renderSocketCard(socketSnapshot(c));
    const stats = c.getStats();
    this.setHtml(
      "rtStats",
      stats.length === 0
        ? `<div class="kv"><span class="k">aucune</span></div>`
        : stats
            .map((st) => kvHtml(st.method, `${st.msgCount} · ${st.rate}/s`))
            .join(""),
    );
    const inc = this.sockIncidents?.get(c) ?? null;
    this.setHtml(
      "rtInc",
      inc === null
        ? `<div class="kv"><span class="k">aucun</span></div>`
        : inc
            .map((n) =>
              kvHtml(
                `${fmtClock(n.ts)} ${n.level}`,
                `${n.title ? `${n.title} — ` : ""}${n.message}${n.code === undefined ? "" : ` (${n.code})`}`,
                undefined,
                n.level === "error" ? "crit" : "warn",
              ),
            )
            .join(""),
    );
    if (!this.rtLogPaused) this.renderFrameLog(c);
  }

  /**
   * Un flux SSE de la page, tel que l'intercepteur réseau l'a vu : ce qu'il est,
   * et son cycle de vie. Ses ÉVÉNEMENTS ne passent pas par l'intercepteur — ils
   * se lisent là où la page les consomme.
   */
  private renderSseView(e: NetEntry): void {
    const st = e.stream;
    if (st === undefined) return;
    const life =
      st.state === "open"
        ? `ouvert depuis ${fmtLife(performance.now() - e.startedAt)}`
        : st.state === "closed" && st.closedAt !== null
          ? fmtLife(st.closedAt - e.startedAt)
          : "—";
    this.setHtml(
      "sseFlow",
      [
        kvHtml(
          "type",
          "Server-Sent Events — text/event-stream",
          "Une requête HTTP dont la réponse ne se termine pas : le serveur y écrit ses événements. EventSource n'émet que des GET ; un client fetch (NodefonySse) peut envoyer un POST avec un corps.",
        ),
        kvHtml("méthode", e.method),
        kvHtml("adresse", e.url),
        kvHtml("statut", e.status === null ? "—" : String(e.status)),
        kvHtml(
          "requête",
          e.requestId ?? "—",
          "X-Request-Id de la réponse : la clé de son profil et de ses lignes de journal (onglet Requêtes).",
        ),
        ...(e.traceparent ? [kvHtml("traceparent", e.traceparent)] : []),
      ].join(""),
    );
    this.setHtml(
      "sseLife",
      [
        kvHtml(
          "état",
          st.state === "open"
            ? "ouvert"
            : st.state === "connecting"
              ? st.reconnects > 0
                ? "reconnexion…"
                : "connexion…"
              : `fermé${st.code === null ? "" : ` ${st.code}`}${st.reason ? ` « ${st.reason} »` : ""}`,
          undefined,
          st.state === "open" ? "ok" : st.state === "connecting" ? "warn" : "",
        ),
        kvHtml(
          "ouverture",
          e.durationMs === null ? "—" : `${e.durationMs} ms`,
          "Du départ de la requête à l'arrivée de ses en-têtes.",
        ),
        kvHtml("durée de vie", life),
        kvHtml(
          "reconnexions",
          String(st.reconnects),
          "Relancées seules par EventSource, au délai retry: annoncé par le serveur.",
        ),
        kvHtml("erreur", e.error ?? "aucune", undefined, e.error ? "crit" : ""),
        kvHtml(
          "événements",
          "non observés",
          "L'intercepteur voit le cycle du flux, pas son contenu : les événements se lisent là où la page les consomme (observeSse, useNodefonySse).",
        ),
      ].join(""),
    );
  }

  /**
   * Le journal des trames : les 100 dernières (D2), filtrées, les plus récentes
   * en tête ; la charge d'une trame ne se met en forme qu'à son dépliage.
   */
  private renderFrameLog(c: InspectableSocket): void {
    // Lire le journal l'ALLUME s'il était éteint : seul l'onglet ouvert le lit,
    // et il dit alors que ce qui précède n'y est pas (D5).
    if (c.frameLogSince === null)
      (this.rtLogMine ??= new Map<InspectableSocket, number>()).set(
        c,
        Date.now(),
      );
    const all = c.frameLog;
    const query = this.rtLogQuery;
    // Les liens se calculent sur TOUT le journal : une réponse affichée doit
    // retrouver sa requête même quand le filtre ou la fenêtre la cachent.
    const links = frameLinks(all);
    const picked: number[] = [];
    for (let i = all.length - 1; i >= 0 && picked.length < 100; i--) {
      const fr = all.at(i);
      if (fr === undefined) continue;
      if (
        !query ||
        `${fr.kind} ${fr.channel ?? ""} ${frameMeaning(fr)}`
          .toLowerCase()
          .includes(query)
      )
        picked.push(i);
    }
    const shown = picked.flatMap((i) => {
      const fr = all.at(i);
      return fr === undefined ? [] : [fr];
    });
    this.rtShown = shown;
    this.text(
      "rtLogN",
      `${shown.length}${query ? ` / ${all.length}` : ""} — les 100 dernières`,
    );
    const open = this.rtOpen;
    const mine = this.rtLogMine?.get(c);
    const note =
      mine === undefined
        ? ""
        : `<p class="kwarn">Journal allumé par ce panneau à ${fmtClock(mine)} : les trames antérieures n'ont pas été retenues.</p>`;
    this.setHtml(
      "rtLog",
      note +
        (shown.length === 0
          ? `<div class="kv"><span class="k">aucune trame${query ? " pour ce filtre" : ""}</span></div>`
          : shown
              .map((fr, n) => {
                const k = frameKey(fr);
                const isOpen = open?.has(k) === true;
                const link = links.get(picked.at(n) ?? -1);
                return `<details data-k="${escapeHtml(k)}"${isOpen ? " open" : ""}><summary><span class="${fr.dir}">${fr.dir === "in" ? "↓" : "↑"}</span> ${fmtClock(fr.ts)} <b>${escapeHtml(fr.kind)}</b>${fr.kind === REALTIME_PRESENCE_METHOD ? ` <span class="fmt pres">présence</span>` : ""}${fr.id === undefined ? "" : ` #${fr.id}`}${fr.channel ? ` · ${escapeHtml(fr.channel)}` : ""} · ${fr.size === 0 ? "taille inconnue" : `${fr.size} ${fr.binary ? "octets" : "car."}`} · ${fr.binary ? "binaire" : "texte"}<span class="fmean">${escapeHtml(frameMeaning(fr))}</span>${link === undefined ? "" : `<span class="flink">↳ ${escapeHtml(link)}</span>`}</summary><pre>${isOpen ? escapeHtml(payloadText(fr)) : ""}</pre></details>`;
              })
              .join("")),
    );
  }

  /**
   * La carte « Cette page », lue à l'ouverture de l'onglet. Ouverte pendant
   * que la page charge encore, elle se relit à son évènement `load` — une
   * fois, l'écouteur rendu au démontage.
   */
  private readPageTiming(): void {
    this.pageAsked = true;
    this.setHtml("pfPage", pageTimingHtml());
    if (this.pageLoadHooked || document.readyState === "complete") return;
    this.pageLoadHooked = true;
    const onLoad = (): void => {
      this.pageAsked = false;
      this.scheduleRender();
    };
    window.addEventListener("load", onLoad, { once: true });
    this.disposers.push(() => window.removeEventListener("load", onLoad));
  }

  private renderPerf(v: DebugBarView): void {
    this.el.pfOff?.toggleAttribute("hidden", this.live);
    this.el.pfOn?.toggleAttribute("hidden", !this.live);
    this.el.pGrid?.classList.toggle("stale", !this.live);
    if (!this.pageAsked) this.readPageTiming();
    // Aucune mesure reçue : « — », jamais un zéro qui passerait pour une mesure.
    const has = v.cpuSeries.length > 0;
    const val = (x: string): string => (has ? x : "—");
    const cpuT = gauge(v.cpuPercent, PCT_WARN, PCT_CRIT);
    const memT = gauge(v.heapPercent, PCT_WARN, PCT_CRIT);
    const loopT = gauge(v.eventLoopMs, LOOP_WARN, LOOP_CRIT);
    const pct = thresholdsHtml(PCT_WARN, PCT_CRIT, "%");
    this.text("cpuVal", val(`${v.cpuPercent} %`));
    this.text("cpuPeak", v.cpuPeak ? `pic ${v.cpuPeak} %` : "");
    this.cls("cpuVal", `val ${cpuT}`);
    this.setPoints("cpuLine", "cpuArea", v.cpuSeries, cpuT, CHART_H, 100);
    this.setHtml(
      "cpuRows",
      kvHtml("moyenne", val(`${mean(v.cpuSeries, 0)} %`)) + pct,
    );
    this.text("heapVal", val(`${v.heapPercent} %`));
    this.text("heapPeak", v.heapPeak ? `pic ${v.heapPeak} %` : "");
    this.cls("heapVal", `val ${memT}`);
    this.setPoints("heapLine", "heapArea", v.heapSeries, memT, CHART_H, 100);
    this.setHtml(
      "heapRows",
      kvHtml(
        "utilisé",
        val(`${formatBytes(v.heapUsed)} / ${formatBytes(v.heapTotal)}`),
        "Tas utilisé / réservé par le moteur.",
      ) +
        kvHtml(
          "limite",
          val(formatBytes(v.heapLimit)),
          "Le pourcentage se rapporte à cette limite.",
        ) +
        pct,
    );
    this.text("loopVal", val(`${v.eventLoopMs} ms`));
    this.text("loopPeak", v.eventLoopPeak ? `pic ${v.eventLoopPeak} ms` : "");
    this.cls("loopVal", `val ${loopT}`);
    this.setPoints("loopLine", "loopArea", v.loopSeries, loopT, CHART_H);
    this.setHtml(
      "loopRows",
      kvHtml("moyenne", val(`${mean(v.loopSeries, 2)} ms`)) +
        thresholdsHtml(LOOP_WARN, LOOP_CRIT, "ms"),
    );
  }

  /**
   * Lit, une fois, ce que lit la page Runtime de la console. À l'ouverture de
   * l'onglet et au bouton — jamais en boucle : la liste des process interroge
   * le système.
   */
  private readRuntime(): void {
    this.srvAsked = true;
    if (typeof fetch === "undefined" || this.srv?.state === "loading") return;
    const prev = this.srv;
    this.srv = {
      state: "loading",
      info: prev?.info ?? null,
      health: prev?.health ?? null,
      vite: prev?.vite ?? null,
      procs: prev?.procs ?? null,
      at: prev?.at ?? Date.now(),
    };
    void Promise.allSettled(
      RUNTIME_READS.map((url) =>
        this.ownFetch(url).then((res): Promise<unknown> => {
          if (!res.ok) throw new Error(String(res.status));
          return res.json();
        }),
      ),
    ).then(([info, health, vite, procs]) => {
      const why =
        info?.status === "rejected" && info.reason instanceof Error
          ? info.reason.message
          : "";
      this.srv = {
        state:
          why === "401" || why === "403"
            ? "denied"
            : info?.status === "fulfilled"
              ? "ok"
              : "error",
        info: settled(info),
        health: settled(health),
        vite: settled(vite),
        procs: settled(procs),
        at: Date.now(),
      };
      this.scheduleRender();
    });
  }

  private renderRuntime(v: DebugBarView): void {
    if (!this.srvAsked) this.readRuntime();
    const s = this.srv;
    const denied = s?.state === "denied";
    this.el.rGrid?.toggleAttribute("hidden", denied);
    this.el.rDenied?.toggleAttribute("hidden", !denied);
    this.setHtml("rPref", prefRows());
    if (s === null || denied) return;
    const { info, health } = s;
    this.setHtml(
      "rSrv",
      info === null
        ? noteHtml(
            s.state === "loading" ? "Lecture…" : "Le noyau n'a pas répondu.",
          )
        : serverHtml(info, health, (Date.now() - s.at) / 1000),
    );
    const procs = fieldList(s.procs, "processes");
    this.text("rProcN", procs.length > 0 ? String(procs.length) : "");
    this.setHtml("rProc", procsHtml(s.procs, procs));
    const bundles =
      ownField(s.vite, "available") === true
        ? fieldList(s.vite, "bundles")
        : [];
    this.text("rViteN", bundles.length > 0 ? String(bundles.length) : "");
    this.setHtml("rVite", viteHtml(s.vite, bundles));
    // Mesures en direct allumées : la charge suit le flux. Éteint : le relevé de
    // l'ouverture, daté — jamais un « 0 » qui passerait pour une mesure.
    const p = ownField(health, "process");
    const live = this.live && v.pid > 0;
    this.setHtml(
      "rLoad",
      !live && p === undefined
        ? noteHtml("La santé du serveur n'a pas répondu.")
        : [
            kvHtml(
              "cpu",
              `${live ? v.cpuPercent : num(p, "cpuPercent")} %`,
              "Temps CPU du process serveur, en % d'un cœur.",
            ),
            kvHtml(
              "boucle",
              live
                ? `${v.eventLoopMs} ms`
                : `${num(p, "eventLoopMs")} ms · pic ${num(p, "eventLoopMaxMs")} ms`,
              "Retard de la boucle d'évènements : ce qu'attend un rappel prêt avant de s'exécuter.",
            ),
            kvHtml(
              "mémoire",
              formatBytes(live ? v.rss : num(p, "rss")),
              "Mémoire résidente du process (rss).",
            ),
            kvHtml(
              "heap",
              `${formatBytes(live ? v.heapUsed : num(p, "heapUsed"))} / ${formatBytes(live ? v.heapTotal : num(p, "heapTotal"))}`,
              `Tas JavaScript utilisé / réservé — limite ${formatBytes(live ? v.heapLimit : num(p, "heapLimit"))}.`,
            ),
            kvHtml(
              "external",
              formatBytes(live ? v.external : num(p, "external")),
              "Mémoire hors tas tenue par des objets JavaScript (tampons).",
            ),
            `<div class="tag">${
              live
                ? "Suivie en continu (Mesures en direct)."
                : `Relevée à ${new Date(s.at).toLocaleTimeString("fr-FR")} — « Mesures » la suit en continu.`
            }</div>`,
          ].join(""),
    );
  }

  private renderRequestsPane(v: DebugBarView): void {
    // Les compteurs disent ce que la liste montre : l'outillage masqué n'y
    // compte pas (vécu : « requêtes 2 » pour une liste vide).
    const tooling = !this.feedHideConsole;
    const errors = this.net.errorsOf(tooling);
    this.text("cReq", String(this.net.totalOf(tooling)));
    this.text("cErr", String(errors + v.errorCount));
    this.el.cErrChip?.setAttribute(
      "data-tip",
      `${errors} requête${errors > 1 ? "s" : ""} en échec (réseau ou statut ≥ 400), ${v.errorCount} ligne${v.errorCount > 1 ? "s" : ""} d'erreur du serveur`,
    );
    this.text("cPend", String(this.net.pendingOf(tooling)));
    // Jamais masqué en silence : la puce dit combien elle cache.
    const masked = tooling
      ? 0
      : this.net.totalOf(true) - this.net.totalOf(false);
    this.text("consoleN", masked > 0 ? ` · ${masked}` : "");
    this.text("cTotal", String(v.logTotal));
    this.text("cDrop", String(v.dropped));
    this.renderFeed(v.feed);
    if (this.detailVersion !== this.detailRendered) {
      this.detailRendered = this.detailVersion;
      this.renderDetail();
    }
  }

  /**
   * La ligne serveur passe-t-elle les filtres en cours (vue Direct) ? Les
   * règles « console » et « module exclu » sont celles du cœur, partagées
   * avec la console d'administration — jamais recopiées.
   */
  private feedMatch(l: FeedLog): boolean {
    if (!this.feedSevs.has(l.severity)) return false;
    if (
      this.feedHideConsole &&
      (l.console ||
        (l.requestId !== undefined &&
          this.model.consoleRequestIds?.has(l.requestId) === true))
    )
      return false;
    return !this.frameworkExcluded(l);
  }

  /** Ligne écrite par le framework pour lui-même, quand « NODEFONY masqué » est posé. */
  private frameworkExcluded(l: FeedLog): boolean {
    return (
      this.feedHideFramework &&
      pduIsModuleExcluded(
        { moduleName: l.module, msgid: l.msgid, payload: l.text },
        "nodefony",
      )
    );
  }

  /** Le détail d'une ligne serveur — ce qu'on colle dans un ticket. */
  private feedDetail(l: FeedLog): string {
    const row = (k: string, v: string): string =>
      `<div class="drow"><span class="dk">${k}</span><span class="dv">${escapeHtml(v)}</span></div>`;
    return `<div class="logdetail">
      ${row("horodatage", new Date(l.ts).toISOString())}
      ${row("sévérité", `${l.name} (${l.severity})`)}
      ${row("module", l.module)}
      ${l.msgid ? row("catégorie", l.msgid) : ""}
      ${l.pid ? row("worker (pid)", String(l.pid)) : ""}
      ${row("séquence", String(l.uid))}
      ${l.requestId ? row("requête", l.requestId) : ""}
      ${row("message", l.text)}
    </div>`;
  }

  /**
   * Rendu de l'onglet Requêtes — la vue fenêtrée reçoit le jeu, elle ne peint
   * que l'écran. Rien n'est recalculé sans changement, et rien du tout panneau
   * fermé ou onglet caché (`render`).
   *
   * - Direct : le tampon tel quel, lu à l'envers sans copie ; filtré seulement
   *   quand un filtre ou une recherche est posé.
   * - Page : les appels de la page (80 au plus), et les lignes relues des
   *   requêtes dépliées.
   * - Journaux : la dernière réponse du serveur ; redemandée quand elle est
   *   périmée (filtre, vue, rafale regroupée par `scheduleServer`).
   */
  private renderFeed(feed: FeedLog[]): void {
    const view = this.feedView;
    if (!view) return;
    const reset = this.feedDirty;
    const frozen = this.frozen;
    const narrowing =
      this.feedSevs.size !== SEVERITY_NAMES.length ||
      (this.feedHideConsole && this.flowView !== "page") ||
      this.feedHideFramework ||
      this.feedQuery !== "";
    if (this.flowView === "live") {
      const last = frozen?.seq ?? feed.at(-1)?.seq ?? 0;
      if (!reset && last === this.feedSeen) return;
      this.feedSeen = last;
      this.feedDirty = false;
      const q = this.feedQuery;
      const list =
        narrowing || this.feedCleared > 0 || frozen !== null
          ? feed.filter(
              (l) =>
                l.seq > this.feedCleared &&
                (frozen === null || l.seq <= frozen.seq) &&
                this.feedMatch(l) &&
                (q === "" || logMatchesQuery(l, q)),
            )
          : feed;
      view.setEntries(
        list,
        reset,
        feed.length === 0
          ? "en attente de lignes du serveur — démarrer le temps réel pour les recevoir."
          : "aucune ligne ne correspond au filtre.",
        true,
      );
      return;
    }
    if (this.flowView === "server" && this.serverStale) this.fetchServer();
    if (!reset && !this.flowChanged) return;
    this.feedDirty = false;
    this.flowChanged = false;
    const opts = {
      expanded: this.expanded,
      lines: this.lines,
      keep: (l: FeedLog): boolean =>
        this.feedSevs.has(l.severity) && !this.frameworkExcluded(l),
    };
    let items: FlowItem[];
    let emptyText: string;
    if (this.flowView === "page") {
      this.resolveDocument();
      // En pause, les appels figés — ceux qui arrivent attendent la reprise.
      const entries = frozen?.net ?? this.net.entries();
      items = pageItems(entries, this.feedQuery, opts, this.feedHideConsole);
      const masked =
        items.length === 0 && this.feedHideConsole
          ? entries.filter(isToolingCall).length
          : 0;
      emptyText = !this.networkEnabled
        ? "interception réseau désactivée (network: false)."
        : masked > 0
          ? `aucune requête de l'application — ${masked} de l'outillage masquée${masked > 1 ? "s" : ""} (console, Vite) : la puce « console et Vite masqués » les montre.`
          : "en attente des requêtes de la page (fetch / XHR, WebSocket, SSE)…";
    } else {
      items = serverItems(this.serverRows ?? [], this.net.entries(), opts);
      emptyText =
        this.serverState === "loading" && this.serverRows === null
          ? "lecture des journaux du serveur…"
          : this.serverState === "denied"
            ? "journaux du serveur réservés à une session administrateur."
            : this.serverState === "error"
              ? "journaux du serveur indisponibles."
              : "aucune requête ne correspond au filtre.";
    }
    // La ligne choisie a pu changer (réponse arrivée, lignes relues) : le
    // détail se lit sur sa version courante.
    const sel = this.selected;
    if (sel !== null) {
      const key = flowKey(sel);
      const fresh = items.find((i) => flowKey(i) === key);
      if (fresh !== undefined) this.selected = fresh;
    }
    view.setEntries(items, reset, emptyText);
  }

  /**
   * Le panneau latéral : le profil serveur de la requête choisie, ou le détail
   * de la ligne serveur choisie. Rien de choisi : il se referme.
   */
  private renderDetail(): void {
    const side = this.el.logSide;
    if (!(side instanceof HTMLElement)) return;
    const sel = this.selected;
    side.hidden = sel === null;
    const req = sel !== null && "kind" in sel && sel.kind === "request";
    // Un profil (phases, requêtes SQL) se lit en largeur ; une ligne, non.
    side.classList.toggle("wide", req);
    if (sel === null) {
      side.innerHTML = "";
      return;
    }
    const head = `<div class="sidehead"><span>${req ? "Requête" : "Ligne serveur"}</span><button type="button" class="toolbtn" data-act="close" aria-label="Fermer le détail">✕</button></div>`;
    side.innerHTML =
      head +
      ("kind" in sel
        ? sel.kind === "request"
          ? this.requestDetail(sel)
          : this.feedDetail(sel.log)
        : this.feedDetail(sel));
  }

  /**
   * Le volet d'un flux tant que son profil ne peut pas se lire — connexion en
   * cours, refus, requestId encore inconnu — sinon `null` (profil ordinaire).
   */
  private streamBody(
    e: NetEntry,
    s: INetStream,
    rid: string | null,
  ): string | null {
    if (e.pending) return `<div class="det-loading">connexion en cours…</div>`;
    if (e.error)
      return s.kind === "ws"
        ? `<div class="det-err">refusée ou coupée avant l'ouverture — le navigateur en tait la cause (RFC 6455) ; si elle a atteint le serveur, sa ligne est dans les Journaux.</div>`
        : `<div class="det-err">flux refusé : statut ≠ 200 ou type ≠ text/event-stream.</div>`;
    if (rid && s.kind === "sse" && s.state !== "closed")
      return `<div class="det-loading">flux ouvert : le serveur prend son profil à la fermeture.</div>`;
    if (rid) return s.kind === "ws" ? this.framesHtml(rid) : null;
    if (s.kind === "sse" && s.state !== "closed")
      return `<div class="det-loading">le serveur écrit la ligne d'un flux à sa fermeture : son requestId se lira alors.</div>`;
    return this.streamLookups?.get(e.id) === "missing"
      ? `<div class="det-err">ligne d'accès introuvable dans les journaux (évincée du tampon ?).</div>`
      : `<div class="det-loading">recherche de sa ligne d'accès…</div>`;
  }

  /** Le détail d'une requête : ce que le navigateur ou le serveur en a vu, puis son profil. */
  private requestDetail(item: IRequestItem): string {
    const e =
      item.net === null ? null : (this.net.get(item.net.id) ?? item.net);
    const a = item.access;
    const method = methodOf(e) ?? a?.method ?? "—";
    const url = e?.url ?? a?.path ?? "";
    const s = e?.stream;
    const status =
      e && s
        ? streamMeta(e, s)
        : e?.pending
          ? "en attente"
          : e?.error
            ? `échec réseau : ${e.error}`
            : String(e?.status ?? a?.status ?? "—");
    const dur = s
      ? ""
      : e && e.durationMs !== null
        ? ` · ${e.durationMs} ms côté navigateur`
        : a?.duration
          ? ` · ${a.duration} côté serveur`
          : "";
    // L'appel tient sur UNE ligne : la liste montre déjà méthode, chemin,
    // statut et durée ; le volet garde sa hauteur pour les phases et le SQL.
    const seen = `<div class="det-call" title="${escapeHtml(url)}"><b>${escapeHtml(method)}</b> ${escapeHtml(url)}<span class="det-callmeta"> · ${escapeHtml(status)}${dur}</span></div>`;
    const rid = item.requestId ?? e?.requestId ?? null;
    let body: string;
    const waiting = e && s ? this.streamBody(e, s, rid) : null;
    if (waiting !== null) {
      body = waiting;
    } else if (e?.pending) {
      body = `<div class="det-loading">réponse attendue — le profil serveur viendra avec elle.</div>`;
    } else if (e?.error) {
      // Aucune réponse : pas d'en-tête à lire, et le serveur ne l'a peut-être
      // jamais reçue. Parler d'un en-tête manquant égarerait la recherche.
      body = `<div class="det-err">aucune réponse reçue (serveur injoignable, appel annulé ou refusé) : pas de profil serveur.</div>`;
    } else if (!rid) {
      body = `<div class="det-err">requestId inconnu : réponse sans en-tête <b>X-Request-Id</b>, ou ligne d'accès absente des journaux.</div>`;
    } else {
      const st = this.net.profileState(rid);
      if (!st || st.status === "loading") {
        body = `<div class="det-loading">profil <b>${escapeHtml(shortId(rid))}</b> — chargement…</div>`;
      } else if (st.status === "missing") {
        body = `<div class="det-err">${MISSING_PROFILE_TEXT[missingProfileCause(e?.serverDate ?? null, st.startedAt, st.clearedAt)]}</div>`;
      } else if (st.status === "error") {
        body = `<div class="det-err">erreur du profileur : ${escapeHtml(st.message)}</div>`;
      } else {
        body = this.profileHtml(st.profile);
      }
    }
    return seen + body;
  }

  /** Rend le détail d'un profil serveur (méta + waterfall des phases). */
  private profileHtml(p: ProfileEntry): string {
    const bars = computeWaterfall(p.phases);
    const total = p.durationMs === null ? "—" : `${p.durationMs}ms`;
    const kv = (k: string, val: string): string =>
      `<div class="kv"><span class="k">${k}</span><span class="v">${val}</span></div>`;
    const meta =
      `<div class="det-grid">` +
      kv("route", escapeHtml(p.route ?? "—")) +
      kv(
        "controller",
        escapeHtml(p.controller ? `${p.controller}.${p.action ?? "?"}` : "—"),
      ) +
      kv("status", `${p.status ?? "—"}`) +
      kv("total serveur", total) +
      kv("user", escapeHtml(p.user ?? "anonyme")) +
      kv("kind", p.kind) +
      kv("requestId", escapeHtml(shortId(p.requestId))) +
      kv("traceparent", escapeHtml(traceId(p))) +
      (p.error
        ? kv("erreur", `<span class="crit">${escapeHtml(p.error)}</span>`)
        : "") +
      `</div>`;
    let wf;
    if (bars.length === 0) {
      wf = `<div class="empty">aucune phase mesurée (timing désactivé ?).</div>`;
    } else {
      wf = `<div class="wf-title">timeline des phases (serveur)</div><div class="wf">`;
      for (const b of bars) {
        wf +=
          `<div class="wf-row">` +
          `<span class="wf-name">${escapeHtml(b.name)}</span>` +
          `<div class="wf-track"><div class="wf-bar ${b.tier}" style="left:${b.leftPct}%;width:${b.widthPct}%"></div></div>` +
          `<span class="wf-ms">${b.durationMs}ms</span>` +
          `</div>`;
      }
      wf += `</div>`;
    }
    return meta + wf + this.queriesHtml(p.queries);
  }

  /** Rend les requêtes ORM de la requête — rien quand aucun adaptateur n'en a poussé. */
  private queriesHtml(queries: ProfileEntry["queries"]): string {
    if (!queries || queries.length === 0) return "";
    let out = `<div class="wf-title q-title">requêtes ORM (${queries.length})</div><div class="q-list">`;
    for (const q of queries) {
      out +=
        `<div class="q-row">` +
        `<span class="q-sql" title="${escapeHtml(q.sql)}">${escapeHtml(q.sql)}</span>` +
        (q.connector
          ? `<span class="q-conn">${escapeHtml(q.connector)}</span>`
          : "") +
        (typeof q.rows === "number"
          ? `<span class="q-meta">${q.rows} lignes</span>`
          : "") +
        `<span class="q-meta">${Math.round(q.durationMs * 100) / 100} ms</span>` +
        `</div>`;
    }
    out += `</div>`;
    return out;
  }
}

/**
 * Famille de statut (2/3/4/5) → classe de couleur, code de fermeture WS compris
 * (règle du cœur, {@link accessStatusFamily}). `null` → 5 (inconnu).
 */
function statusFamily(status: number | null): number {
  return accessStatusFamily(status) ?? 5;
}

/** Méthode HTTP → classe de couleur du chip. */
function methodClass(method: string): string {
  const m = method.toLowerCase();
  if (
    m === "get" ||
    m === "post" ||
    m === "put" ||
    m === "patch" ||
    m === "delete"
  )
    return m;
  return "ws";
}

/** Raccourci d'un id (1er bloc UUID, ou 8 chars). */
function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id;
}

/** Classe de couleur d'une ligne serveur, dérivée de sa sévérité RFC 5424. */
function severityTier(severity: number): string {
  if (severity <= 3) return "crit";
  if (severity === 4) return "warn";
  if (severity === 7) return "muted";
  return "info";
}

/** Le statut d'un appel tel qu'il s'affiche et se copie — code de fermeture d'un WebSocket fermé. */
function statusText(e: NetEntry): string {
  if (e.pending) return "···";
  if (e.error) return "ERR";
  const code = e.stream?.code ?? e.status;
  return code === null ? "—" : String(code);
}

/** Le verbe affiché : `WS` / `SSE` pour un flux, sinon la méthode HTTP. */
function methodOf(e: NetEntry | null): string | null {
  if (e === null) return null;
  if (e.stream?.kind === "sse") return "SSE";
  return e.method;
}

/** Une durée de vie lisible d'un coup d'œil : `850 ms`, `4.2 s`, `12 min`. */
function fmtLife(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.round(ms / 60000)} min`;
}

/** La colonne durée d'un flux : ouvert, en reconnexion, ou sa durée de vie. */
function streamLife(e: NetEntry, s: INetStream): string {
  if (s.state === "open") return "ouvert";
  if (s.state === "connecting") return s.reconnects > 0 ? "reconnexion" : "";
  return s.closedAt === null ? "" : fmtLife(s.closedAt - e.startedAt);
}

/** L'état d'un flux dans son volet : ouverture, fermeture (code, motif), reconnexions. */
function streamMeta(e: NetEntry, s: INetStream): string {
  const parts: string[] = [];
  if (s.state === "connecting")
    parts.push(s.reconnects > 0 ? "reconnexion…" : "connexion…");
  else if (s.state === "open") parts.push("ouvert");
  else
    parts.push(
      `fermé${s.code === null ? "" : ` ${s.code}`}${s.reason ? ` « ${s.reason} »` : ""}`,
    );
  if (e.error) parts.push(e.error);
  else if (e.durationMs !== null) parts.push(`ouverture ${e.durationMs} ms`);
  if (s.state === "closed" && s.closedAt !== null && !e.error)
    parts.push(`ouvert ${fmtLife(s.closedAt - e.startedAt)}`);
  if (s.reconnects > 0)
    parts.push(`${s.reconnects} reconnexion${s.reconnects > 1 ? "s" : ""}`);
  return parts.join(" · ");
}

/** Chemin et requête d'une URL, comme une ligne d'accès les écrit. */
function pathAndQuery(url: string): string {
  try {
    const u = new URL(url, location.href);
    return u.pathname + u.search;
  } catch {
    return url;
  }
}

/** Le `requestId` d'une ligne du flux : celui de la requête, ou de la ligne serveur. */
function requestIdOf(item: FlowItem | null): string | null {
  if (item === null) return null;
  if (!("kind" in item)) return item.requestId ?? null;
  if (item.kind === "child") return item.log.requestId ?? null;
  return item.requestId ?? item.net?.requestId ?? null;
}

/** Une entrée de `recent` lisible : son requestId, au moins — le reste s'affiche tel quel. */
function isSummary(x: unknown): x is ProfileSummary {
  return (
    x !== null &&
    typeof x === "object" &&
    "requestId" in x &&
    typeof x.requestId === "string"
  );
}

/** Les appels d'une socket dans la réponse de `recent` — même enveloppe `{ result }` que les Journaux. */
function summaryRows(body: unknown): ProfileSummary[] {
  const v =
    body !== null && typeof body === "object" && "result" in body
      ? body.result
      : body;
  return v !== null &&
    typeof v === "object" &&
    "entries" in v &&
    Array.isArray(v.entries)
    ? v.entries.filter(isSummary)
    : [];
}

/**
 * Les lignes d'une réponse de la recherche des Journaux. Le noyau HTTP
 * enveloppe parfois le JSON en `{ result }` — la même lecture que le client
 * de la console.
 */
function logRows(body: unknown): ILogRecord[] | null {
  const v =
    body !== null && typeof body === "object" && "result" in body
      ? body.result
      : body;
  return v !== null &&
    typeof v === "object" &&
    "rows" in v &&
    Array.isArray(v.rows)
    ? v.rows
    : null;
}

/** Cellules d'une ligne de requête, puis d'une ligne serveur — dans l'ordre. */
const REQUEST_CELLS = 6;
const LOG_CELLS = 5;

/** Écrit une cellule de ligne : texte et classe, jamais de HTML. */
function setCell(row: HTMLElement, i: number, text: string, cls: string): void {
  const cell = row.children.item(i);
  if (cell === null) return;
  cell.textContent = text;
  cell.className = cls;
}

/** Recrée les cellules quand la ligne change de nature (requête ↔ ligne serveur). */
function shapeRow(row: HTMLDivElement, kind: "request" | "log"): void {
  if (row.dataset.kind === kind) return;
  row.dataset.kind = kind;
  const doc = row.ownerDocument;
  const n = kind === "request" ? REQUEST_CELLS : LOG_CELLS;
  const cells: HTMLSpanElement[] = [];
  for (let i = 0; i < n; i++) cells.push(doc.createElement("span"));
  row.replaceChildren(...cells);
  if (kind === "request") {
    cells[0]?.setAttribute("data-act", "toggle");
    cells[0]?.setAttribute("aria-hidden", "true");
  }
}

/**
 * Remplit une ligne recyclée du flux — texte et classes, jamais de HTML. Le
 * chevron est un repère VISUEL (`aria-hidden`) : au clavier, `→` et `←`
 * déplient, et l'état se lit sur `aria-expanded`.
 */
function fillFlowRow(row: HTMLDivElement, item: FlowItem): void {
  if ("kind" in item && item.kind === "request") {
    shapeRow(row, "request");
    const e = item.net;
    const a = item.access;
    const open = item.requestId !== null && item.count !== 0;
    row.className = `req${(e !== null && isNetError(e)) || (a?.status ?? 0) >= 400 ? " err" : ""}${e === null ? " srv" : ""}`;
    row.setAttribute("aria-level", "1");
    if (open) row.setAttribute("aria-expanded", String(item.expanded));
    else row.removeAttribute("aria-expanded");
    setCell(
      row,
      0,
      open ? "›" : "",
      `chev${item.expanded ? " open" : ""}${open ? "" : " none"}`,
    );
    const method = methodOf(e) ?? a?.method ?? "—";
    setCell(row, 1, method, `method ${methodClass(method)}`);
    setCell(
      row,
      2,
      e?.path ??
        a?.path ??
        (item.requestId ? `requête ${shortId(item.requestId)}` : ""),
      "path",
    );
    row.children.item(2)?.setAttribute("title", e?.url ?? a?.path ?? "");
    const status = e?.stream?.code ?? e?.status ?? a?.status ?? null;
    setCell(
      row,
      3,
      e !== null ? statusText(e) : status === null ? "—" : String(status),
      `status ${e?.pending ? "sp" : e?.error ? "s5" : `s${statusFamily(status)}`}`,
    );
    setCell(
      row,
      4,
      e?.stream
        ? streamLife(e, e.stream)
        : e !== null && e.durationMs !== null
          ? `${e.durationMs} ms`
          : (a?.duration ?? ""),
      "dur",
    );
    const n = item.count;
    setCell(row, 5, n === null ? "" : `${n} ligne${n > 1 ? "s" : ""}`, "count");
    return;
  }
  shapeRow(row, "log");
  const child = "kind" in item;
  const l = child ? item.log : item;
  const tier = severityTier(l.severity);
  row.className = `log t-${tier}${child ? " child" : ""}`;
  row.setAttribute("aria-level", child ? "2" : "1");
  row.removeAttribute("aria-expanded");
  setCell(row, 0, fmtClock(l.ts), "ts");
  setCell(row, 1, l.name, `sev ${tier}`);
  setCell(row, 2, l.module, "mod");
  setCell(row, 3, l.text, "txt");
  row.children.item(3)?.setAttribute("title", l.text);
  setCell(row, 4, l.requestId ? shortId(l.requestId) : "", "rid");
}

/** Une ligne du flux telle qu'elle se colle dans un ticket. */
function copyLine(item: FlowItem): string {
  if ("kind" in item && item.kind === "request") {
    const e = item.net;
    const a = item.access;
    const status = e !== null ? statusText(e) : String(a?.status ?? "—");
    const dur =
      e !== null && e.durationMs !== null
        ? ` ${e.durationMs}ms`
        : a?.duration
          ? ` ${a.duration}`
          : "";
    return `${e?.method ?? a?.method ?? "—"} ${e?.path ?? a?.path ?? ""} ${status}${dur}${item.requestId ? ` [${item.requestId}]` : ""}`;
  }
  const child = "kind" in item;
  const l = child ? item.log : item;
  return `${child ? "  " : ""}${fmtClock(l.ts)} ${l.name} ${l.module} ${l.text}${l.requestId ? ` [${l.requestId}]` : ""}`;
}

/** Extrait le trace-id (2ᵉ segment) d'un `traceparent` W3C, raccourci. */
function traceId(p: { traceparent: string | null }): string {
  if (!p.traceparent) return "—";
  const seg = p.traceparent.split("-");
  const tid = seg.at(1) ?? p.traceparent;
  if (!tid) return "—";
  return tid.length > 12 ? tid.slice(0, 12) + "…" : tid;
}

/** Mappe un nom d'environnement vers une classe de couleur du badge. */
function envClass(env: string): string {
  const e = env.toLowerCase();
  if (e.startsWith("prod")) return "prod";
  if (e.startsWith("dev")) return "dev";
  if (e.startsWith("test")) return "test";
  if (e.startsWith("stag")) return "staging";
  return "";
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export default DebugBar;
