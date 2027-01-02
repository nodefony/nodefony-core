/**
 * Ouvre une page dans le navigateur en conteneur, la MESURE et la capture.
 *
 * Pilote Playwright DIRECTEMENT (aucun protocole intermédiaire) : une commande,
 * un JSON en sortie, un code de retour. Rend les couleurs et tailles RÉELLEMENT
 * calculées par le moteur de rendu — ce qu'une capture d'écran ne dit pas.
 *
 * Le socle (thème, langue, titre, scripts servis, sondes de style, console,
 * erreurs non capturées, violations CSP, capture) sort toujours ; le reste est
 * découpé en FAMILLES activables — un mur de JSON que personne ne lit ne sert
 * à rien. La doc de chaque famille vit dans `references/sondes.md` du skill.
 *
 * `@usage` node skills/nodefony-browser/scripts/inspect.mjs /tableau-de-bord "Chiffre d'affaires"
 * `@env` NF_BROWSER_BASE origine à joindre (défaut CONSTATÉ : 127.0.0.1 en local, host.docker.internal en conteneur)
 * `@env` NF_BROWSER_OUT dossier des captures et de l'état d'authentification (défaut constaté de la même façon)
 * `@env` NF_BROWSER_PAGE chemin de la page à ouvrir (défaut /)
 * `@env` NF_BROWSER_EXPECT texte DISCRIMINANT attendu avant de mesurer (défaut : aucun, on mesure après domcontentloaded)
 * `@env` NF_BROWSER_FAMILIES familles de sondes à activer, séparées par des virgules (a11y, axe, rendu, reseau, perf, stockage, responsive, pli, notifications, repos — ou « toutes ») ; défaut : aucune, le socle seul
 * `@env` NF_BROWSER_AWAY `1` : la page se croit AILLEURS (onglet caché, autre application au premier plan) — pour mesurer ce qu'elle ne fait qu'en l'absence de la personne
 * `@env` NF_BROWSER_ENGINE navigateur imposé (chromium, chrome, msedge, firefox, webkit) ; sans lui, le premier qui répond
 * `@env` NF_BROWSER_COLOR_SCHEME schéma de couleurs émulé (light, dark, no-preference) — un défaut peut n'exister que dans UN thème
 * `@env` NF_BROWSER_REDUCED_MOTION préférence de mouvement émulée (reduce, no-preference) — `reduce` mesure au repos une page à fondus au défilement
 * `@env` NF_BROWSER_PASSKEYS `1` — authentificateur de passkeys virtuel branché sur la page (Chromium seulement)
 * `@env` NF_BROWSER_STORAGE entrées de stockage local posées AVANT chargement (`clé=valeur`) — pour une application qui MÉMORISE son thème
 * `@env` NF_BROWSER_LOGIN chemin du formulaire de connexion de TON application — requis dès qu'un identifiant est donné, aucun défaut n'est deviné
 * `@env` NF_BROWSER_USER identifiant de connexion ; si absent, aucune authentification n'est tentée
 * `@env` NF_BROWSER_PASSWORD mot de passe associé
 * `@env` NF_BROWSER_WAIT_MS délai d'attente de chaque action, en millisecondes (défaut 15000, bornes 1000–600000) — un écran qui attend un modèle de langage en demande souvent 60000
 * `@env` NF_BROWSER_ACTIONS séquence d'interactions AVANT mesure, séparées par `|` —
 *                        `verbe:cible[=valeur]` : clic (défaut), double, droit, survol,
 *                        saisir, choisir, deposer, touche, voir, defiler, molette, attendre. Un écran qui se déplie
 *                        au clic n'existe pas tant qu'on ne l'a pas ouvert.
 * `@env` NF_BROWSER_FULLPAGE 1 = capture la page ENTIÈRE (défaut : la fenêtre)
 * `@env` NF_BROWSER_FRAME sélecteur d'un `<iframe>` : la même mesure (thème, sondes, familles)
 *   est rejouée DANS son document et rendue sous `frame` — y compris un cadre `sandbox` à
 *   origine opaque, que la page ne peut pas lire. Cadre introuvable → code 65.
 * `@env` NF_BROWSER_PROBES sélecteurs CSS à sonder, séparés par des virgules (`libellé=sélecteur`) ;
 *                        `hôte >>> sélecteur` entre dans le Shadow DOM ouvert de l'hôte
 * `@env` NF_BROWSER_REST_MS durée d'observation de la famille repos, en millisecondes (défaut 3000, bornes 1000–60000)
 * `@env` NF_BROWSER_WIDTHS largeurs de la famille responsive (défaut 360,768,1280)
 * `@env` NF_BROWSER_VIEWPORT écran mesuré : mobile, mobile-court, tablette, bureau (défaut), large, tres-large, ou LARGEURxHAUTEUR — sous 600 px, émulé en téléphone (tactile, densité 2)
 * `@env` NF_BROWSER_PRIMARY sélecteur de l'action principale pour la famille pli (défaut : le plus grand bouton de validation visible)
 * `@env` NF_BROWSER_SEUIL_LOURD bytes au-delà desquels une ressource est « lourde » (défaut 512000)
 * `@env` NF_BROWSER_SEUIL_LENT millisecondes au-delà desquelles une réponse est « lente » (défaut 1000)
 * `@env` NF_BROWSER_EVAL expression JS évaluée DANS la page après les actions et les mesures (une forme fonction est appelée) ;
 *                        son résultat sérialisé sort dans `evaluated` — l'état propre à l'application (store, socket)
 * `@requires` conteneur du profil `browser` démarré · serveur joignable depuis le conteneur
 * `@output` un objet JSON sur stdout + une capture PNG horodatée dans /output
 * `@exit` 0 mesure rendue (le verdict est une DONNÉE, pas un code de retour) · 64 usage (famille inconnue, identifiant sans chemin de connexion) · 65 texte attendu jamais apparu
 */
import { existsSync, readFileSync } from "node:fs";
import { playActions } from "./lib/actions.mjs";
import path from "node:path";
import * as decor from "./lib/browser.mjs";
import { importDependency } from "./lib/dependencies.mjs";
import { open, goTo, LOGIN, OUTPUT } from "./lib/browser.mjs";
import { sourceWcag } from "./lib/wcag.mjs";
import {
  FAMILIES,
  captureSlug,
  parseActions,
  parseFamilies,
  signsInMidway,
  parseProbes,
  stampedName,
  parseWidths,
  pageExpression,
  parseRestMs,
  REST_TRACE_CATEGORIES,
  REST_TRACE_EVENTS,
  summarizeRestTrace,
  summarizeAxe,
  verdictGlobal,
} from "./lib/probes.mjs";

const PAGE = process.argv[2] ?? process.env.NF_BROWSER_PAGE ?? "/";
const EXPECT = process.argv[3] ?? process.env.NF_BROWSER_EXPECT ?? "";
const EVAL = pageExpression(process.env.NF_BROWSER_EVAL);
/**
 * Ce qu'il faut FAIRE avant de mesurer — une séquence, pas un geste.
 *
 * Certaines pages ne sont pas un état mais un PARCOURS : le formulaire de
 * création d'application n'affiche ses questions qu'après le choix d'un type,
 * un menu ne s'ouvre qu'au survol, un panneau qu'au second clic. Sans ce
 * levier, on photographie l'écran d'accueil et l'on conclut « le champ n'y est
 * pas » — alors qu'on ne l'a jamais ouvert.
 *
 * Grammaire : `verbe:cible[=valeur]`, séparés par `|`. Le verbe est facultatif
 * (`clic` par défaut), et la cible est cherchée d'abord comme TEXTE visible —
 * ce que voit l'utilisateur — puis comme sélecteur CSS.
 *
 * | verbe      | ce qu'il fait                                             |
 * | ---------- | --------------------------------------------------------- |
 * | `clic`     | clic gauche (le défaut)                                   |
 * | `double`   | double-clic                                               |
 * | `droit`    | clic droit — ouvre un menu contextuel applicatif          |
 * | `survol`   | survol : révèle une infobulle, un menu déroulant          |
 * | `saisir`   | remplit un champ (`saisir:Nom=mon-app`)                   |
 * | `choisir`  | choisit une option d'une liste (`choisir:Habillage=dots`) |
 * | `deposer`  | joint un fichier à un champ, même caché (`deposer:input[type=file]=tmp/a.png`) |
 * | `touche`   | frappe une touche sur le focus (`touche:Escape`), ou sur une cible (`touche:#onglet=End`) |
 * | `voir`     | amène dans la vue SANS cliquer                            |
 * | `defiler`  | fait défiler de N pixels (`defiler:600`), page ou conteneur |
 * | `molette`  | une vraie molette de N pixels sous le pointeur (`survol:` avant) |
 * | `attendre` | attend qu'un texte APPARAISSE (après une action lente)    |
 * | `connecter` | se connecte dans un AUTRE onglet (`connecter:`), sans recharger |
 * | `aller`    | ouvre un autre chemin de l'application (`aller:/login`)    |
 *
 * 🔴 `voir` existe parce qu'un clic n'est pas neutre : sur un formulaire, le
 * texte d'une question est un `label` — cliquer dessus COCHE la case qu'il
 * décrit, et l'on observerait un écran que l'observation a modifié.
 *
 * ⚠️ Et `defiler` n'est pas `NF_BROWSER_FULLPAGE` : une application dont le
 * contenu défile dans un conteneur interne (toute console à barre latérale
 * fixe) ne GRANDIT pas — la capture « page entière » y rend exactement la
 * fenêtre, et l'on conclut que ce qui est plus bas n'existe pas. Vécu.
 */
const ACTIONS = parseActions(process.env.NF_BROWSER_ACTIONS);

const { kept, unknown } = parseFamilies(process.env.NF_BROWSER_FAMILIES);
if (unknown.length > 0) {
  // Refuser, jamais ignorer : une famille fautée en silence ferait croire
  // qu'on a mesuré ce qu'on n'a pas mesuré.
  console.error(
    `Famille(s) de sondes inconnue(s) : ${unknown.join(", ")}\n` +
      `Familles disponibles (ou « toutes ») :\n` +
      Object.entries(FAMILIES)
        .map(([name, description]) => `  ${name} — ${description}`)
        .join("\n"),
  );
  process.exit(64); // EX_USAGE
}
const active = new Set(kept);
const { restMs: REST_MS, invalid: invalidRestMs } = parseRestMs(
  process.env.NF_BROWSER_REST_MS,
);
if (invalidRestMs !== null) {
  console.error(
    `NF_BROWSER_REST_MS : « ${invalidRestMs} » — un entier de millisecondes entre 1000 et 60000`,
  );
  process.exit(64); // EX_USAGE
}
/** `NF_BROWSER_AWAY=1` : la page se croit cachée et sans le focus. */
const AWAY = process.env.NF_BROWSER_AWAY === "1";

/**
 * Sondes de style par défaut — surchargées par NF_BROWSER_PROBES.
 *
 * Ici, et SEULEMENT ici, les sélecteurs CSS sont le bon outil, alors que
 * Playwright les déconseille : la recommandation vise les tests, où l'on veut
 * atteindre ce que l'UTILISATEUR perçoit (rôle, libellé). Une sonde de style
 * fait l'inverse — elle mesure une IMPLÉMENTATION et doit viser la classe.
 * Le défaut vise des éléments que TOUTE page possède.
 */
const { probes: PROBES, rejected } = parseProbes(
  process.env.NF_BROWSER_PROBES ?? "titre principal=h1,corps de page=body",
);
if (rejected.length > 0) {
  console.error(
    `Sonde(s) ignorée(s), forme attendue « libellé=sélecteur » : ${rejected.join(" · ")}`,
  );
}

/**
 * Le code d'`axe-core`, quel que soit l'endroit d'où il est joignable.
 *
 * Trois voies, de la plus explicite à la plus commode — parce que le script
 * s'exécute DANS un conteneur où l'arborescence de l'application n'est pas
 * forcément montée, et qu'un « module introuvable » y est illisible.
 *
 * @returns {Promise<string>} le source complet, prêt à être évalué dans la page.
 * @throws Si aucune des trois voies n'aboutit — dire l'indisponibilité vaut
 *   toujours mieux que rendre un verdict sans avoir mesuré.
 */
async function axeSource() {
  const explicite = process.env.NF_BROWSER_AXE;
  if (explicite) return readFileSync(explicite, "utf8");
  const sibling = new URL("./axe.min.js", import.meta.url);
  if (existsSync(sibling)) return readFileSync(sibling, "utf8");
  const { default: axe } = await importDependency("axe-core");
  return axe.source;
}

// `connecter:` dans la séquence ⇒ la page s'ouvre ANONYME (cf signsInMidway).
const ANONYMOUS = signsInMidway(ACTIONS);
const { browser, ctx, page, reuse } = await open({
  anonymous: ANONYMOUS,
  permissions: active.has("notifications") ? ["notifications"] : [],
  // Un profil sur disque : Chrome refuse l'abonnement Web Push en navigation
  // privée, et une notification poussée n'arriverait jamais.
  persistent: active.has("notifications"),
});

// ── Collecteurs — posés AVANT toute navigation ──────────────────────────────
const consoleErrors = [];
const uncaughtErrors = [];
page.on("console", (m) => {
  if (m.type() === "error" && consoleErrors.length < 30)
    consoleErrors.push(m.text().slice(0, 300));
});
// `pageerror` et non seulement `console` : une exception non capturée qui tue
// l'application ne passe pas toujours par console.error.
page.on("pageerror", (e) => {
  if (uncaughtErrors.length < 20) uncaughtErrors.push(String(e).slice(0, 300));
});

// Les violations CSP ne sont visibles QUE depuis la page : le réseau montre la
// requête absente, jamais la raison. L'init script est réinjecté à chaque
// navigation — c'est l'état de la DERNIÈRE page qu'on lit, celle qu'on mesure.
// Famille notifications : chaque `new Notification()` est RELEVÉE, puis
// créée pour de vrai — la page garde son comportement, on lit ce qu'elle a
// levé. Le pilote n'affiche aucune notification : sans ce relevé, une
// notification réussie et une notification jamais levée se ressemblent.
if (active.has("notifications")) {
  await page.addInitScript(() => {
    window.__nfNotifications = [];
    const Native = window.Notification;
    if (typeof Native !== "function") return;
    class Recorded extends Native {
      constructor(title, options) {
        super(title, options);
        if (window.__nfNotifications.length < 20)
          window.__nfNotifications.push({
            title: String(title).slice(0, 140),
            body: String(options?.body ?? "").slice(0, 140),
            tag: options?.tag ?? null,
          });
      }
    }
    window.Notification = Recorded;
  });
}
// `NF_BROWSER_AWAY=1` : la personne est AILLEURS — onglet caché, autre
// application au premier plan. Une page qui ne notifie qu'en son absence ne
// se mesure pas autrement : la fenêtre pilotée est toujours au premier plan.
if (AWAY) {
  await page.addInitScript(() => {
    Object.defineProperty(document, "visibilityState", { get: () => "hidden" });
    Object.defineProperty(document, "hidden", { get: () => true });
    document.hasFocus = () => false;
  });
}
await page.addInitScript(() => {
  window.__nfCsp = [];
  document.addEventListener("securitypolicyviolation", (e) => {
    if (window.__nfCsp.length < 20)
      window.__nfCsp.push({
        directive: e.violatedDirective,
        blocked: (e.blockedURI ?? "").slice(0, 140),
        source: (e.sourceFile ?? "").slice(0, 140),
        line: e.lineNumber,
      });
  });
});

if (active.has("perf")) {
  // LCP et CLS n'existent qu'en OBSERVANT pendant le chargement : les lire
  // après coup rend null. `buffered: true` rattrape ce qui s'est produit entre
  // l'injection et l'observation ; le try par type, car un navigateur qui
  // ignore un type d'entrée lève — et tuerait les deux autres mesures.
  await page.addInitScript(() => {
    window.__nfPerf = { lcpMs: null, cls: 0, longTasks: 0 };
    try {
      new PerformanceObserver((l) => {
        const e = l.getEntries().pop();
        if (e) window.__nfPerf.lcpMs = e.startTime;
      }).observe({ type: "largest-contentful-paint", buffered: true });
    } catch {}
    try {
      new PerformanceObserver((l) => {
        for (const e of l.getEntries())
          if (!e.hadRecentInput) window.__nfPerf.cls += e.value;
      }).observe({ type: "layout-shift", buffered: true });
    } catch {}
    try {
      new PerformanceObserver((l) => {
        window.__nfPerf.longTasks += l.getEntries().length;
      }).observe({ type: "longtask", buffered: true });
    } catch {}
  });
}

const finishedRequests = [];
const networkFailures = [];
if (active.has("reseau")) {
  page.on("requestfinished", (rq) => {
    if (finishedRequests.length < 300) finishedRequests.push(rq);
  });
  page.on("requestfailed", (rq) => {
    if (networkFailures.length < 40)
      networkFailures.push({
        url: rq.url().slice(0, 140),
        type: rq.resourceType(),
        error: rq.failure()?.errorText ?? "?",
      });
  });
  page.on("response", (r) => {
    if (r.status() >= 400 && networkFailures.length < 40)
      networkFailures.push({
        url: r.url().slice(0, 140),
        type: r.request().resourceType(),
        status: r.status(),
      });
  });
}

await goTo(page, ctx, PAGE, reuse, { anonymous: ANONYMOUS });

// Attendre un texte DISCRIMINANT, jamais `networkidle` : une application qui se
// monte puis demande ses données passe par un état « réseau calme » où l'écran
// est encore vide. Mesurer là rend des sondes absentes et des 401 encore en vol
// — on décrit alors un écran qui n'existe déjà plus. Vécu.
if (EXPECT) {
  try {
    await page.getByText(EXPECT).first().waitFor({ timeout: 20000 });
  } catch {
    // La cause la plus fréquente n'est pas « le texte n'existe pas » mais
    // « on n'est pas sur la page qu'on croit » — identifiants refusés, session
    // expirée, route protégée. On le CONSTATE avant de rendre la main.
    console.error(
      `Texte attendu jamais apparu : « ${EXPECT} »\n` +
        `Page réellement ouverte : ${page.url()}\n` +
        (LOGIN && new URL(page.url()).pathname.endsWith(LOGIN)
          ? "→ on est resté sur le formulaire de connexion : identifiants refusés, ou la page demandée est protégée et NF_BROWSER_USER n'a pas été fourni."
          : "→ la page est bien ouverte : le texte attendu est absent, ou il n'est pas encore rendu.") +
        // La cause la plus fréquente d'une page VIDE : un composant qui lève au
        // montage. Sans ces lignes, le refus dit « absent » et tait pourquoi.
        (uncaughtErrors.length > 0
          ? `\nErreurs JavaScript non rattrapées :\n${uncaughtErrors.map((e) => `  ${e}`).join("\n")}`
          : ""),
    );
    await browser.close();
    process.exit(65); // EX_DATAERR
  }
}

// Jouer la séquence — après le texte discriminant (la page est montée), avant
// toute mesure. Une action qui ne trouve pas sa cible ARRÊTE la sonde : la
// mesure qui suivrait porterait sur un écran qu'on n'a pas ouvert, et rien ne
// le dirait.
{
  const failed = await playActions(page, ACTIONS);
  if (failed !== null) {
    console.error(failed.message);
    await browser.close();
    process.exit(failed.code);
  }
}

// ── Les fonctions qui voyagent vers la page ─────────────────────────────────
// Elles sont AUTOSUFFISANTES (aucune fermeture sur ce module) : la sonde les
// injecte par leur code source dans une expression unique. C'est ce qui permet
// aux calculs WCAG d'avoir UNE seule implémentation, importée par les tests et
// exécutée par le navigateur.

/**
 * Décrit un élément en une ligne courte — pour des exemples lisibles, jamais
 * un dump de DOM.
 */
function describeElement(el) {
  const t = el.tagName.toLowerCase();
  const id = el.id ? `#${el.id}` : "";
  const cls = !id && el.classList.length ? `.${el.classList[0]}` : "";
  const text = (el.textContent ?? "").trim().slice(0, 30);
  return `${t}${id}${cls}${text ? ` « ${text} »` : ""}`.slice(0, 90);
}

/** Un élément participe-t-il au rendu — filtre commun des sondes. */
function isVisible(el) {
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return false;
  const cs = getComputedStyle(el);
  return cs.display !== "none" && cs.visibility !== "hidden";
}

/**
 * Le fond RÉELLEMENT perçu derrière un élément — toutes couches EMPILÉES.
 *
 * Deux erreurs classiques, qui font toutes deux conclure faux :
 *
 *  • lire `backgroundColor` sur l'élément seul rend `rgba(0, 0, 0, 0)` presque
 *    toujours, et le contraste calculé contre du transparent n'a aucun sens ;
 *  • s'arrêter à la première couche NON transparente traite un voile à 13 %
 *    comme un aplat plein — c'est-à-dire comme une couleur que personne ne voit.
 *
 * On empile donc les couches translucides jusqu'à la première opaque, puis on
 * les compose de bas en haut, exactement comme le fait le moteur de rendu.
 *
 * @param {Element} el - l'élément dont on cherche le fond perçu.
 * @returns {string} une couleur `rgb()` opaque, telle qu'elle est PERÇUE.
 */
function effectiveBackground(el) {
  const layers = [];
  let opaqueLayer = null;
  // Un élément posé à la racine d'un Shadow DOM n'a pas de parent : son fond
  // est celui de l'HÔTE, et la remontée continue de l'autre côté.
  const up = (n) => {
    if (n.parentElement) return n.parentElement;
    const root = n.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };
  for (let n = el; n; n = up(n)) {
    const bg = getComputedStyle(n).backgroundColor;
    if (!bg || bg.includes("transparent")) continue;
    const { a } = parseColor(bg);
    if (a === 0) continue;
    if (a >= 1) {
      opaqueLayer = bg;
      break;
    }
    layers.push(bg);
  }
  // Faute de couche opaque rencontrée, le fond de la page fait socle — et à
  // défaut le blanc, qui est ce qu'un navigateur peint sous un document nu.
  if (opaqueLayer === null) {
    const rootBackground = getComputedStyle(
      document.documentElement,
    ).backgroundColor;
    opaqueLayer =
      rootBackground && parseColor(rootBackground).a >= 1
        ? rootBackground
        : "rgb(255, 255, 255)";
  }
  // De la plus basse à la plus haute : chacune se compose sur le résultat
  // précédent, jamais sur le socle seul.
  let perceived = opaqueLayer;
  for (let i = layers.length - 1; i >= 0; i--)
    perceived = compose(layers[i], perceived);
  return perceived;
}

/**
 * Famille a11y — ce qu'un lecteur d'écran ou un clavier rencontrent VRAIMENT.
 * Chaque règle rend un compte et 3 exemples, jamais la liste entière.
 */
function probeA11y() {
  const block = (list) => ({
    total: list.length,
    examples: list.slice(0, 3).map(describeElement),
  });
  // Nom accessible SIMPLIFIÉ (aria-label → aria-labelledby → texte → title →
  // alt d'une image fille). L'algorithme complet de la norme fait plus ; le
  // simplifié suffit à attraper un bouton-icône muet — le cas réel.
  const accessibleName = (el) => {
    const aria = el.getAttribute("aria-label");
    if (aria?.trim()) return aria.trim();
    const refs = el.getAttribute("aria-labelledby");
    if (refs) {
      const t = refs
        .split(/\s+/)
        .map((i) => document.getElementById(i)?.textContent ?? "")
        .join(" ")
        .trim();
      if (t) return t;
    }
    const text = (el.textContent ?? "").trim();
    if (text) return text;
    if (el.getAttribute("title")) return el.getAttribute("title");
    const img = el.querySelector("img[alt]");
    if (img?.getAttribute("alt")?.trim()) return img.getAttribute("alt").trim();
    return "";
  };
  const withoutAlt = [...document.querySelectorAll("img")]
    .filter(isVisible)
    .filter((i) => !i.hasAttribute("alt"));
  const withoutLabel = [
    ...document.querySelectorAll("input:not([type=hidden]), select, textarea"),
  ]
    .filter(isVisible)
    .filter((c) => {
      if (
        c.getAttribute("aria-label") ||
        c.getAttribute("aria-labelledby") ||
        c.getAttribute("title")
      )
        return false;
      if (c.id && document.querySelector(`label[for="${CSS.escape(c.id)}"]`))
        return false;
      return !c.closest("label");
    });
  const withoutName = [
    ...document.querySelectorAll("button, a[href], [role=button]"),
  ]
    .filter(isVisible)
    .filter((c) => !accessibleName(c));
  // Hiérarchie des titres : les niveaux dans l'ordre du document, et les sauts
  // (h2→h4) qui cassent la table des matières d'un lecteur d'écran.
  const headings = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")]
    .filter(isVisible)
    .map((h) => Number(h.tagName[1]));
  const skips = [];
  for (let i = 1; i < headings.length; i++)
    if (headings[i] > headings[i - 1] + 1)
      skips.push(`h${headings[i - 1]}→h${headings[i]}`);
  const h1 = headings.filter((n) => n === 1).length;
  // Cibles < 24×24 (WCAG 2.5.8). Les liens DANS le texte (display inline) sont
  // exemptés par le critère lui-même — les compter noierait le signal.
  const interactive = [
    ...document.querySelectorAll(
      "button, a[href], input:not([type=hidden]), select, textarea, [role=button]",
    ),
  ].filter(isVisible);
  const small = [];
  for (const el of interactive) {
    if (el.tagName === "A" && getComputedStyle(el).display === "inline")
      continue;
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 24)
      small.push({
        element: describeElement(el),
        size: `${Math.round(r.width)}×${Math.round(r.height)}`,
      });
    if (small.length >= 40) break;
  }
  // Un tabindex POSITIF impose un ordre de focus manuel qui diverge du DOM —
  // l'anti-pattern classique d'un parcours clavier incompréhensible.
  const positiveTabIndexes = [
    ...document.querySelectorAll("[tabindex]"),
  ].filter((el) => Number(el.getAttribute("tabindex")) > 0);
  const lang = document.documentElement.lang || null;
  const alerts =
    withoutAlt.length +
    withoutLabel.length +
    withoutName.length +
    small.length +
    positiveTabIndexes.length +
    skips.length +
    (h1 === 1 ? 0 : 1) +
    (lang ? 0 : 1);
  return {
    verdict: alerts === 0 ? "OK" : "ALERTE",
    lang,
    headings: { h1, order: headings.join(","), skips },
    imagesWithoutAlt: block(withoutAlt),
    fieldsWithoutLabel: block(withoutLabel),
    controlsWithoutName: block(withoutName),
    targetsTooSmall: {
      total: small.length,
      threshold: "24×24",
      // Regroupées par FAMILLE, pas listées une à une. Trente-six cibles trop
      // petites, c'est presque toujours un composant réutilisé trente-six fois :
      // trois exemples bruts font croire à trente-six corrections, quand il n'y
      // en a qu'une. Le compte par famille dit ce qu'il faut corriger, et
      // combien d'écrans en profiteront.
      families: Object.entries(
        small.reduce((acc, p) => {
          // Le texte distingue deux boutons du même composant : on l'enlève.
          const key = `${p.element.replace(/ «[\s\S]*$/, "")} ${p.size}`;
          acc[key] = (acc[key] ?? 0) + 1;
          return acc;
        }, Object.create(null)),
      )
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([what, n]) => ({ what, occurrences: n })),
      examples: small.slice(0, 3),
    },
    positiveTabIndexValues: block(positiveTabIndexes),
    visibleFocusables: interactive.length,
  };
}

/**
 * Famille rendu — la page tient-elle dans son viewport, ses polices sont-elles
 * VRAIMENT arrivées. Les éléments hors viewport sont une INFO, pas le verdict :
 * carrousels et textes pour lecteurs d'écran en produisent légitimement.
 *
 * Le débordement se cherche AUSSI dans les Shadow DOM ouverts, et dans chaque
 * conteneur défilant : un widget isolé (une barre de débogage) peut porter sa
 * propre barre de défilement horizontale sans que la page, elle, déborde d'un
 * pixel — la mesure du document seul la déclarait saine.
 */
function probeRendering() {
  const doc = document.scrollingElement ?? document.documentElement;
  const overflowPx = Math.max(0, doc.scrollWidth - window.innerWidth);
  const outsideViewport = [];
  let totalOutside = 0;
  const scrollersX = [];
  let totalScrollersX = 0;
  const all = (root, out) => {
    for (const el of root.querySelectorAll("*")) {
      out.push(el);
      if (el.shadowRoot) all(el.shadowRoot, out);
    }
    return out;
  };
  for (const el of all(document.body, [])) {
    const r = el.getBoundingClientRect();
    if (r.width === 0) continue;
    if (r.right > window.innerWidth + 1 && totalOutside < 200) {
      totalOutside += 1;
      if (outsideViewport.length < 3) outsideViewport.push(describeElement(el));
    }
    const ox = getComputedStyle(el).overflowX;
    if (
      (ox === "auto" || ox === "scroll") &&
      el.scrollWidth > el.clientWidth + 1
    ) {
      totalScrollersX += 1;
      if (scrollersX.length < 3)
        scrollersX.push({
          element: describeElement(el),
          overflowPx: el.scrollWidth - el.clientWidth,
        });
    }
  }
  const families = {};
  let failedFonts = 0;
  for (const f of document.fonts) {
    families[`${f.family} ${f.weight}`] = f.status;
    if (f.status === "error") failedFonts += 1;
  }
  return {
    verdict:
      overflowPx > 0 || totalScrollersX > 0 || failedFonts > 0
        ? "ALERTE"
        : "OK",
    horizontalOverflow: { present: overflowPx > 0, overflowPx },
    horizontalScrollers: { total: totalScrollersX, examples: scrollersX },
    elementsOutsideViewport: { total: totalOutside, examples: outsideViewport },
    fonts: {
      status: document.fonts.status,
      failed: failedFonts,
      families,
    },
  };
}

/** Famille stockage, volet page — tailles et clés, JAMAIS les valeurs. */
function probeWebStorage() {
  // Les valeurs ne sortent pas : un jeton de session imprimé dans un JSON de
  // sonde finit dans un terminal, un log de CI, un rapport — il a fuité.
  const inventory = (store) => {
    const keys = [];
    let bytes = 0;
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      // ×2 : les chaînes JavaScript comptent en unités UTF-16.
      const size = (store.getItem(key) ?? "").length * 2;
      bytes += size;
      keys.push({ key, bytes: size });
    }
    keys.sort((a, b) => b.bytes - a.bytes);
    return { keys: keys.length, bytes, largest: keys.slice(0, 5) };
  };
  return {
    localStorage: inventory(window.localStorage),
    sessionStorage: inventory(window.sessionStorage),
  };
}

/** Famille perf — lit ce que les observateurs injectés AVANT navigation ont vu. */
function readPerf() {
  const round = (v) => (v == null || Number.isNaN(v) ? null : Math.round(v));
  const nav = performance.getEntriesByType("navigation")[0];
  const fcp = performance.getEntriesByName("first-contentful-paint")[0];
  const p = window.__nfPerf ?? {};
  const lcpMs = round(p.lcpMs);
  const cls =
    typeof p.cls === "number" ? Math.round(p.cls * 1000) / 1000 : null;
  return {
    // Seuils « bons » de l'initiative Web Vitals — au-delà, l'utilisateur
    // attend ou voit la page bouger sous son doigt.
    verdict:
      (lcpMs != null && lcpMs > 2500) || (cls != null && cls > 0.1)
        ? "ALERTE"
        : "OK",
    ttfbMs: nav ? round(nav.responseStart) : null,
    domContentLoadedMs: nav ? round(nav.domContentLoadedEventEnd) : null,
    loadCompleteMs: nav ? round(nav.loadEventEnd) : null,
    fcpMs: fcp ? round(fcp.startTime) : null,
    lcpMs,
    cls,
    longTasks: typeof p.longTasks === "number" ? p.longTasks : null,
    thresholds: { lcpGoodMs: 2500, clsGood: 0.1 },
  };
}

/**
 * La mesure principale, composée puis évaluée en UNE expression dans la page.
 * Async : les polices se constatent après `document.fonts.ready` (borné — une
 * police qui ne finit jamais ne doit pas suspendre la sonde).
 */
async function measurePage(args) {
  const root = document.documentElement;
  if (args.families.includes("rendu")) {
    await Promise.race([
      document.fonts.ready,
      new Promise((r) => setTimeout(r, 2000)),
    ]);
  }
  const base = {
    // Le thème clair/sombre se lit sur ce qui est STANDARD, jamais sur
    // l'attribut d'une bibliothèque en particulier : `color-scheme` est la
    // valeur que le moteur de rendu APPLIQUE, et `data-theme` la convention
    // du CSS nu. Autre marquage → le sonder soi-même (NF_BROWSER_PROBES).
    theme: getComputedStyle(root).colorScheme || (root.dataset.theme ?? "?"),
    lang: root.lang,
    title: document.title,
    // Les scripts RÉELLEMENT servis — c'est ce qui permet de vérifier que le
    // bundle observé est bien celui qu'on vient de bâtir.
    scripts: [...document.querySelectorAll("script[src]")].map((s) =>
      s.getAttribute("src"),
    ),
    probes: args.probes.map(({ label, sel }) => {
      // `hôte >>> sélecteur` traverse un Shadow DOM ouvert (un widget isolé,
      // une barre de débogage) : chaque segment se cherche dans la racine
      // fantôme de l'élément trouvé par le précédent.
      let el = null;
      let scope = document;
      for (const part of sel.split(">>>")) {
        el = scope?.querySelector(part.trim()) ?? null;
        scope = el?.shadowRoot ?? null;
        if (el === null) break;
      }
      if (!el) return { label, absent: true, selector: sel };
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const px = parseFloat(cs.fontSize);
      const bold = Number(cs.fontWeight) >= 700;
      const common = {
        label,
        text: (el.textContent ?? "").trim().slice(0, 40),
        color: cs.color,
        font: `${cs.fontSize}${bold ? " gras" : ""}`,
        size: `${Math.round(r.width)}×${Math.round(r.height)}`,
      };
      // `parseColor` REFUSE une notation qu'il ne sait pas lire, au lieu de
      // rendre du noir et un contraste plausible et faux. Certains moteurs
      // sérialisent `oklch()`, `lab()` ou `color-mix()` tels quels dans
      // `getComputedStyle` : la sonde le DIT alors pour cette sonde-là, et les
      // autres mesures de la page restent rendues. Laisser l'exception
      // remonter ferait perdre l'écran entier pour une seule couleur.
      try {
        const background = effectiveBackground(el);
        const contrast = contrastRatio(
          compose(cs.color, background),
          background,
        );
        return {
          ...common,
          background,
          contrast,
          wcag: verdictWcag(contrast, px, bold),
        };
      } catch (e) {
        return {
          ...common,
          contrast: null,
          wcag: "NON MESURÉ",
          unmeasured: e instanceof Error ? e.message : String(e),
        };
      }
    }),
    violationsCSP: window.__nfCsp ?? [],
  };
  if (args.families.includes("a11y")) base.a11y = probeA11y();
  if (args.families.includes("rendu")) base.rendu = probeRendering();
  if (args.families.includes("stockage")) base.stockageWeb = probeWebStorage();
  if (args.families.includes("perf")) base.perf = readPerf();
  return base;
}

// Composition : les sources des fonctions pures + les sondes + l'appel, en une
// expression unique. Passer par une chaîne évite `eval` DANS la page (que la
// CSP de l'application refuserait à bon droit) : c'est le pilote qui évalue.
const expression = `((args) => {
${sourceWcag()}
${describeElement.toString()}
${isVisible.toString()}
${effectiveBackground.toString()}
${probeA11y.toString()}
${probeRendering.toString()}
${probeWebStorage.toString()}
${readPerf.toString()}
return (${measurePage.toString()})(args);
})(${JSON.stringify({ probes: PROBES, families: [...active] })})`;

const measured = await page.evaluate(expression);

// `NF_BROWSER_FRAME` : un cadre `sandbox` sans `allow-same-origin` a une origine
// OPAQUE — la page ne peut pas lire son document, donc aucun sélecteur ne le
// traverse. Le pilote, lui, évalue dans n'importe quel cadre : la même
// expression y est rejouée, et le thème, les sondes et les familles sont ceux
// que le cadre CALCULE (un courriel dont `prefers-color-scheme` suit le
// `color-scheme` de l'élément qui l'embarque, par exemple).
const FRAME = process.env.NF_BROWSER_FRAME ?? "";
if (FRAME !== "") {
  const handle = await page.$(FRAME);
  const frame = (await handle?.contentFrame()) ?? null;
  if (frame === null) {
    console.error(
      `NF_BROWSER_FRAME : aucun <iframe> chargé ne répond à « ${FRAME} » sur ${page.url()}`,
    );
    await browser.close();
    process.exit(65); // EX_DATAERR
  }
  measured.frame = { selector: FRAME, ...(await frame.evaluate(expression)) };
}

// ── Famille axe — l'audit d'accessibilité par un moteur dont c'est le métier ─
//
// Pourquoi une dépendance plutôt qu'un calcul maison : les règles WCAG sont
// pleines de cas particuliers qu'on ne devine pas — canaux en 0–1 des couleurs
// modernes, fonds semi-transparents à composer, texte peint par une police en
// couleurs, éléments masqués aux seules techniques d'assistance. Une sonde
// écrite à la main les rate, rend des échecs inventés qui NOIENT les vrais, et
// donne le pire des résultats : un rapport qu'on cesse de lire. `axe-core` est
// le moteur qu'embarque Lighthouse pour ce volet ; on l'appelle directement.
//
// Il est ÉVALUÉ par le pilote, jamais ajouté en `<script>` : la politique de
// sécurité de contenu d'une application sérieuse refuserait l'injection — et
// elle aurait raison.
if (active.has("axe")) {
  try {
    const axeCode = await axeSource();
    const report = await page.evaluate(async (source) => {
      // Le code d'axe-core est une CHAÎNE à exécuter dans la page : c'est le seul
      // moyen de l'y charger sans `<script>` injecté, que la CSP refuserait.
      // oxlint-disable-next-line no-new-func, typescript/no-implied-eval -- évalué par le pilote, hors CSP
      new Function(source)();
      return await window.axe.run(document, {
        resultTypes: ["violations", "incomplete"],
        // La capture d'un nœud fautif suffit à le corriger ; l'inventaire
        // complet gonfle la sortie sans rien apprendre.
        elementRef: false,
      });
    }, axeCode);
    measured.axe = summarizeAxe(report);
  } catch (e) {
    // Dire l'indisponibilité, ne JAMAIS rendre un verdict OK sans avoir mesuré.
    measured.axe = {
      verdict: "INDISPONIBLE",
      reason: String(e).slice(0, 200),
      remedy:
        "Copier axe.min.js à côté des sondes (docker cp node_modules/axe-core/axe.min.js <conteneur>:/app/see-screen/axe.min.js), ou donner son chemin dans NF_BROWSER_AXE.",
    };
  }
}

// ── Arbre d'accessibilité — la voie Playwright, hors page ───────────────────
if (active.has("a11y") && measured.a11y) {
  try {
    // L'arbre ARIA tel que Playwright le calcule : ce que perçoit une
    // technologie d'assistance, rôles et noms compris. Tronqué : il dit la
    // STRUCTURE, pas l'inventaire.
    const yaml = await page.locator("body").ariaSnapshot();
    const lines = yaml.split("\n");
    measured.a11y.tree = {
      lines: lines.slice(0, 80),
      totalLines: lines.length,
      truncated: lines.length > 80,
    };
  } catch (e) {
    measured.a11y.tree = { unavailable: String(e).slice(0, 140) };
  }
}

// ── Famille réseau — bilan des collecteurs ──────────────────────────────────
if (active.has("reseau")) {
  const heavyThreshold = Number(process.env.NF_BROWSER_SEUIL_LOURD ?? 512000);
  const slowThreshold = Number(process.env.NF_BROWSER_SEUIL_LENT ?? 1000);
  const items = await Promise.all(
    finishedRequests.map(async (rq) => {
      let bytes;
      try {
        // `sizes()` rend la taille RÉELLEMENT transférée ; l'en-tête
        // content-length manque sur les réponses en flux.
        bytes = (await rq.sizes()).responseBodySize;
      } catch {
        const r = await rq.response().catch(() => null);
        const raw = r ? Number(r.headers()["content-length"]) : NaN;
        bytes = Number.isFinite(raw) ? raw : null;
      }
      const t = rq.timing();
      const ms =
        t && typeof t.responseEnd === "number" && t.responseEnd >= 0
          ? Math.round(t.responseEnd)
          : null;
      return { url: rq.url(), type: rq.resourceType(), bytes, ms };
    }),
  );
  const byType = {};
  let totalBytes = 0;
  let unknownBytes = 0;
  for (const i of items) {
    byType[i.type] = (byType[i.type] ?? 0) + 1;
    if (i.bytes != null && i.bytes >= 0) totalBytes += i.bytes;
    else unknownBytes += 1;
  }
  const compact = (i) => ({
    url: i.url.slice(0, 140),
    type: i.type,
    bytes: i.bytes,
    ms: i.ms,
  });
  const heavy = items
    .filter((i) => (i.bytes ?? 0) > heavyThreshold)
    .sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0))
    .slice(0, 10)
    .map(compact);
  const slow = items
    .filter((i) => (i.ms ?? 0) > slowThreshold)
    .sort((a, b) => (b.ms ?? 0) - (a.ms ?? 0))
    .slice(0, 10)
    .map(compact);
  measured.reseau = {
    verdict: networkFailures.length > 0 || heavy.length > 0 ? "ALERTE" : "OK",
    total: items.length,
    byType,
    totalBytes,
    unknownBytes,
    failures: networkFailures,
    heavy: { bytesThreshold: heavyThreshold, resources: heavy },
    slow: { msThreshold: slowThreshold, resources: slow },
  };
}

// ── Famille notifications — ce que la page a levé ──────────────────────────
if (active.has("notifications")) {
  const raised = await page.evaluate(async () => {
    // Celles d'un SERVICE WORKER (`showNotification`, la voie du Web Push)
    // ne passent pas par `new Notification()` : on les lit sur chaque
    // enregistrement, avec l'ORIGINE de l'abonnement push — jamais ses clés.
    const worker = [];
    const subscriptions = [];
    const registrations =
      (await navigator.serviceWorker?.getRegistrations?.()) ?? [];
    for (const registration of registrations) {
      for (const shown of await registration.getNotifications()) {
        if (worker.length < 20)
          worker.push({
            title: shown.title.slice(0, 140),
            body: shown.body.slice(0, 140),
            tag: shown.tag || null,
          });
      }
      const subscription = await registration.pushManager
        ?.getSubscription()
        .catch(() => null);
      if (subscription)
        subscriptions.push(new URL(subscription.endpoint).origin);
    }
    return {
      permission:
        typeof Notification === "function"
          ? Notification.permission
          : "absente",
      list: window.__nfNotifications ?? [],
      worker,
      subscriptions,
    };
  });
  const count = raised.list.length + raised.worker.length;
  measured.notifications = {
    // Une DONNÉE, pas un jugement : aucune notification peut être le bon
    // résultat (la personne était là).
    verdict: count > 0 ? "LEVÉES" : "AUCUNE",
    permission: raised.permission,
    away: AWAY,
    count,
    list: raised.list.slice(0, 3),
    serviceWorker: raised.worker.slice(0, 3),
    pushSubscriptions: raised.subscriptions,
  };
}

// ── Famille stockage — volet cookies, lu hors page ──────────────────────────
if (active.has("stockage")) {
  const cookies = await ctx.cookies();
  const overHttps = page.url().startsWith("https");
  const insecure = cookies.filter((c) => !c.secure).length;
  measured.stockage = {
    // Un cookie sans Secure sur une origine https voyagera aussi en clair.
    verdict: overHttps && insecure > 0 ? "ALERTE" : "OK",
    cookies: cookies.map((c) => ({
      name: c.name,
      domain: c.domain,
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: c.sameSite,
      expired:
        c.expires === -1 ? "session" : new Date(c.expires * 1000).toISOString(),
    })),
    ...measured.stockageWeb,
  };
  delete measured.stockageWeb;
}

// ── Famille pli — les proportions, sur l'écran DEMANDÉ ──────────────────────
// Deux questions qu'aucune autre famille ne pose : faut-il défiler pour AGIR
// (l'action principale est-elle au-dessus du bas de l'écran ?), et quelle place
// le bloc qui la porte prend-il dans l'écran ? Le défilement seul ne tranche
// pas : un pied de page sous le pli est normal, un bouton sous le pli ne l'est
// pas. Mesurée AVANT la famille responsive, qui redimensionne la fenêtre.
if (active.has("pli")) {
  const primarySelector = process.env.NF_BROWSER_PRIMARY ?? "";
  measured.pli = await page.evaluate((selector) => {
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && st.visibility !== "hidden";
    };
    let primary = null;
    if (selector) {
      primary = [...document.querySelectorAll(selector)].find(visible) ?? null;
    } else {
      // Le plus GRAND bouton de validation visible : un bouton « retour » est
      // aussi de type submit, mais jamais le plus large.
      let best = 0;
      for (const el of document.querySelectorAll(
        'button[type="submit"], input[type="submit"], button:not([type])',
      )) {
        if (!visible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width * r.height > best) {
          best = r.width * r.height;
          primary = el;
        }
      }
    }
    const doc = document.scrollingElement ?? document.documentElement;
    const view = { width: innerWidth, height: innerHeight };
    const out = {
      view: `${view.width}×${view.height}`,
      pageHeight: doc.scrollHeight,
      scrollPx: Math.max(0, doc.scrollHeight - view.height),
      overflowXPx: Math.max(0, doc.scrollWidth - view.width),
    };
    if (primary === null) {
      return {
        ...out,
        verdict: "ALERTE",
        reason: "aucune action principale trouvée (NF_BROWSER_PRIMARY)",
      };
    }
    const r = primary.getBoundingClientRect();
    const bottom = Math.round(r.bottom + scrollY);
    // Le BLOC principal : le plus grand ancêtre de l'action qui reste plus
    // étroit que l'écran — une carte, une colonne de formulaire.
    let frame = null;
    for (
      let el = primary.parentElement;
      el && el !== document.body;
      el = el.parentElement
    ) {
      const fr = el.getBoundingClientRect();
      if (fr.width < view.width * 0.96) frame = el;
    }
    const fr = frame?.getBoundingClientRect();
    const label = (primary.innerText || primary.value || "")
      .trim()
      .slice(0, 40);
    const marginPx = view.height - bottom;
    return {
      ...out,
      primary: { label, bottom, marginPx },
      frame: fr
        ? {
            size: `${Math.round(fr.width)}×${Math.round(fr.height)}`,
            widthShare: Math.round((fr.width / view.width) * 100),
            heightShare: Math.round((fr.height / view.height) * 100),
          }
        : null,
      verdict: marginPx < 0 || out.overflowXPx > 0 ? "ALERTE" : "OK",
      ...(marginPx < 0
        ? { reason: `défiler ${-marginPx} px pour atteindre « ${label} »` }
        : out.overflowXPx > 0
          ? { reason: `la page déborde de ${out.overflowXPx} px en largeur` }
          : {}),
    };
  }, primarySelector);
}

// ── Famille repos — ce que la page COÛTE quand rien ne bouge ────────────────
// Une animation qui repeint à chaque image ne se voit sur aucune capture et ne
// laisse aucune erreur : elle occupe le fil principal ET le processus GPU, et
// fausse toute mesure prise à côté. Seule une TRACE du moteur la montre — le
// nombre de `Paint` par seconde et le nœud repeint. Protocole Chromium : un
// autre moteur rend « INDISPONIBLE », jamais un « OK » non mesuré.
// Mesurée APRÈS les autres familles (rien ne bouge plus) et avant la capture.
if (active.has("repos")) {
  try {
    // Laisser retomber ce que le chargement et les mesures ont déclenché.
    await page.waitForTimeout(1000);
    const animations = await page.evaluate(() => {
      // `document.getAnimations()` ne voit pas les Shadow DOM : on les parcourt.
      const roots = [document];
      for (let i = 0; i < roots.length; i++)
        for (const el of roots[i].querySelectorAll("*"))
          if (el.shadowRoot) roots.push(el.shadowRoot);
      const out = [];
      for (const root of roots)
        for (const a of root.getAnimations()) {
          if (a.playState !== "running" || out.length >= 50) continue;
          const effect = a.effect;
          const target = effect?.target;
          const properties = new Set();
          for (const frame of effect?.getKeyframes?.() ?? [])
            for (const p of Object.keys(frame))
              if (
                !["offset", "computedOffset", "easing", "composite"].includes(p)
              )
                properties.add(
                  p.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`),
                );
          const cls = target?.classList?.length
            ? `.${[...target.classList].join(".")}`
            : "";
          out.push({
            name: a.animationName ?? a.id ?? "?",
            target:
              `${target?.tagName?.toLowerCase() ?? "?"}${cls}${effect?.pseudoElement ?? ""}`.slice(
                0,
                90,
              ),
            infinite: effect?.getTiming?.().iterations === Infinity,
            properties: [...properties],
          });
        }
      return out;
    });
    const cdp = await ctx.newCDPSession(page);
    const frames = new Set();
    const walk = (node) => {
      frames.add(node.frame.id);
      for (const child of node.childFrames ?? []) walk(child);
    };
    walk((await cdp.send("Page.getFrameTree")).frameTree);
    const events = [];
    cdp.on("Tracing.dataCollected", ({ value }) => {
      for (const e of value) if (REST_TRACE_EVENTS.has(e.name)) events.push(e);
    });
    const complete = new Promise((resolve) =>
      cdp.once("Tracing.tracingComplete", resolve),
    );
    await cdp.send("Tracing.start", {
      transferMode: "ReportEvents",
      traceConfig: { includedCategories: [...REST_TRACE_CATEGORIES] },
    });
    const started = performance.now();
    await page.waitForTimeout(REST_MS);
    await cdp.send("Tracing.end");
    const windowMs = Math.round(performance.now() - started);
    await complete;
    await cdp.detach();
    measured.repos = summarizeRestTrace(events, windowMs, animations, frames);
  } catch (e) {
    measured.repos = {
      verdict: "INDISPONIBLE",
      reason: String(e).slice(0, 200),
      remedy:
        "La trace du moteur passe par le protocole Chromium : NF_BROWSER_ENGINE=chromium (ou chrome, msedge).",
    };
  }
}

// ── Lire un ÉTAT de l'application — `NF_BROWSER_EVAL` ───────────────────────
// Ce qu'aucune famille ne mesure parce que c'est propre à l'application : l'état
// d'un store, l'instantané d'une socket, une valeur calculée par la page. Évalué
// APRÈS les actions et les mesures, sur l'écran qu'on décrit. Une expression qui
// lève rend son erreur, jamais un champ absent : un « rien » se lirait comme
// « la page n'a pas cet état ».
if (EVAL) {
  try {
    measured.evaluated = await page.evaluate(EVAL);
  } catch (e) {
    measured.evaluated = { error: String(e).slice(0, 300) };
  }
}

// ── Capture — AVANT la famille responsive, qui déforme le viewport ──────────
const slug = captureSlug(PAGE);
const shot = path.join(
  OUTPUT,
  stampedName(slug, new Date(), process.pid, "png"),
);
// `NF_BROWSER_FULLPAGE=1` : la page ENTIÈRE, pas la fenêtre. Un formulaire long
// (ou une page qu'on vient de déplier) a l'essentiel SOUS la ligne de flottaison
// — la capture par défaut laisse alors conclure « ce n'est pas là ».
//
// La console se FIGE avant la capture : sous WebKit, le pilote injecte un
// `<style>` pour capturer, et une politique de sécurité du contenu stricte le
// refuse. Ce refus appartient à l'instrument, pas à la page — compté, il ferait
// accuser l'application d'une violation qu'elle ne commet pas. (Le rapport, lui,
// part quand même vers le serveur : une collecte de rapports sous WebKit doit
// écarter les `style-src-elem` `inline` émis à l'instant de la capture.)
const consoleFrozen = consoleErrors.slice();
await page.screenshot({
  path: shot,
  fullPage: process.env.NF_BROWSER_FULLPAGE === "1",
});

if (active.has("responsive")) {
  const { widths, invalidWidths: invalid } = parseWidths(
    process.env.NF_BROWSER_WIDTHS ?? "360,768,1280",
  );
  if (invalid.length > 0)
    console.error(
      `Largeur(s) ignorée(s) (entier entre 240 et 4000) : ${invalid.join(", ")}`,
    );
  const byWidth = [];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    // Laisser les media queries et le reflow se produire — mesurer dans la
    // même frame que le resize rend l'ANCIENNE géométrie.
    await page.waitForTimeout(300);
    const r = await page.evaluate(() => {
      const doc = document.scrollingElement ?? document.documentElement;
      const overflowPx = Math.max(0, doc.scrollWidth - window.innerWidth);
      let overflowing = 0;
      const examples = [];
      if (overflowPx > 0) {
        for (const el of document.querySelectorAll("body *")) {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.right > window.innerWidth + 1) {
            overflowing += 1;
            if (examples.length < 3) {
              const id = el.id ? `#${el.id}` : "";
              const cls =
                !id && el.classList.length ? `.${el.classList[0]}` : "";
              examples.push(`${el.tagName.toLowerCase()}${id}${cls}`);
            }
            if (overflowing >= 200) break;
          }
        }
      }
      return { overflowPx, overflowingElements: overflowing, examples };
    });
    byWidth.push({
      width,
      ...r,
      verdict: r.overflowPx > 0 ? "ALERTE" : "OK",
    });
  }
  measured.responsive = {
    verdict: verdictGlobal(byWidth.map((l) => l.verdict)),
    byWidth,
  };
}

// ── Sortie ──────────────────────────────────────────────────────────────────
const verdicts = [...active]
  .map((f) => measured[f]?.verdict)
  .filter((v) => typeof v === "string");
const pageVerdict = verdictGlobal(verdicts);
console.log(
  JSON.stringify(
    {
      url: page.url(),
      // Le navigateur qui a produit ces chiffres — un Chrome de système et le
      // Chromium du pilote n'ont pas la même version.
      browserName: decor.browserUsed,
      // L'écran mesuré : une proportion sans son écran ne conclut rien.
      viewport: `${decor.VIEWPORT.name}${decor.VIEWPORT.mobile ? " (téléphone)" : ""}`,
      ...measured,
      consoleErrors: consoleFrozen,
      uncaughtErrors,
      // Le chemin RENDU est celui où l'appelant trouvera l'image. Dans un
      // conteneur, `/output` est un volume monté et ne veut rien dire au
      // dehors : on le retraduit en son point de montage habituel. En local,
      // le chemin est déjà le bon.
      capture:
        OUTPUT === "/output" ? shot.replace("/output", "tmp/browser") : shot,
      // Le verdict agrège les FAMILLES active — les erreurs de console et les
      // violations CSP restent des données : un parcours de connexion produit
      // des 401 légitimes, et trancher ici les ferait passer pour des pannes.
      ...(pageVerdict === null ? {} : { verdict: pageVerdict }),
    },
    null,
    2,
  ),
);
await browser.close();
