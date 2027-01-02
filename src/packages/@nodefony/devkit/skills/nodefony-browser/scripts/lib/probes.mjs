/**
 * Grammaire de la ligne de commande des sondes — fonctions PURES, sans
 * navigateur, sans réseau, sans état.
 *
 * Extraites des scripts pour être éprouvées par des tests qui tournent
 * partout : une allowlist de familles qui laisse passer un nom inconnu, ou un
 * découpage de sélecteurs qui avale une entrée malformée, produit une mesure
 * FAUSSE en silence — exactement la classe de bug qu'une sonde ne peut pas se
 * permettre.
 */
import path from "node:path";
import { createHash } from "node:crypto";

/**
 * Les familles de sondes activables — l'allowlist, et sa documentation.
 *
 * Un nom absent d'ici est REFUSÉ (code 64), jamais ignoré : une famille
 * fautée en silence ferait croire qu'on a mesuré ce qu'on n'a pas mesuré.
 */
export const FAMILIES = Object.freeze({
  a11y: "accessibilité — étiquettes, noms accessibles, titres, cibles, arbre ARIA",
  axe: "audit WCAG complet par axe-core — une centaine de règles, dont le contraste de tout le texte",
  rendu:
    "rendu — débordement horizontal, éléments hors viewport, polices réellement chargées",
  reseau: "réseau — requêtes, échecs, ressources lourdes, temps de réponse",
  perf: "temps de rendu — TTFB, FCP, LCP, CLS, tâches longues",
  stockage: "cookies (attributs, jamais les valeurs) et Web Storage",
  responsive: "débordement horizontal à plusieurs largeurs d'écran",
  pli: "proportions — l'action principale visible sans défiler, la place du bloc principal dans l'écran",
  notifications:
    "notifications du navigateur — permission accordée, chaque `new Notification()` relevée (titre, corps, étiquette)",
  repos:
    "la page au REPOS — repeintes par seconde et éléments repeints (trace du moteur), animations actives hors compositeur, temps des fils de rendu",
});

/**
 * Écrans nommés pour `NF_BROWSER_VIEWPORT` — les tailles qu'on vérifie le plus
 * souvent, pour ne pas les réécrire (et les mal recopier) à chaque mesure.
 * `mobile-court` est l'écran qui révèle un formulaire trop haut : un téléphone
 * de 667 px de haut, encore courant.
 */
export const VIEWPORT_PRESETS = Object.freeze({
  mobile: { width: 390, height: 844 },
  "mobile-court": { width: 375, height: 667 },
  tablette: { width: 820, height: 1180 },
  bureau: { width: 1440, height: 900 },
  large: { width: 1920, height: 1080 },
  "tres-large": { width: 2560, height: 1440 },
});

/** En deçà de cette largeur, l'écran est émulé comme un TÉLÉPHONE (tactile, densité 2). */
export const MOBILE_MAX_WIDTH = 600;

/**
 * Analyse l'écran demandé (`NF_BROWSER_VIEWPORT`) : un nom de
 * {@link VIEWPORT_PRESETS} ou `LARGEURxHAUTEUR`. Absent = `bureau`, l'écran
 * historique de la sonde.
 *
 * Un écran étroit n'est pas qu'une fenêtre réduite : un téléphone annonce un
 * écran tactile et une densité de pixels, et certaines pages en dépendent
 * (`@media (pointer: coarse)`, `hover`). Sous {@link MOBILE_MAX_WIDTH}, la sonde
 * l'émule donc comme un téléphone.
 *
 * @param {string|undefined} raw - `mobile`, `390x844`…
 * @returns {{ name: string, width: number, height: number, mobile: boolean } | { error: string }}
 */
export function parseViewport(raw) {
  const value = (raw ?? "").trim().toLowerCase();
  const named = Object.hasOwn(VIEWPORT_PRESETS, value || "bureau")
    ? VIEWPORT_PRESETS[value || "bureau"]
    : null;
  let size = named;
  if (size === null) {
    const m = /^(\d{3,4})x(\d{3,4})$/.exec(value);
    const width = m ? Number(m[1]) : NaN;
    const height = m ? Number(m[2]) : NaN;
    if (!(width >= 240 && width <= 4000 && height >= 240 && height <= 4000)) {
      return {
        error:
          `écran « ${raw} » inconnu : ${Object.keys(VIEWPORT_PRESETS).join(", ")}, ` +
          "ou LARGEURxHAUTEUR (240 à 4000 px)",
      };
    }
    size = { width, height };
  }
  return {
    name: named ? value || "bureau" : `${size.width}x${size.height}`,
    width: size.width,
    height: size.height,
    mobile: size.width < MOBILE_MAX_WIDTH,
  };
}

/**
 * Analyse la liste de familles demandée (`NF_BROWSER_FAMILIES`).
 *
 * `Object.hasOwn` et non `in` : `"toString" in FAMILLES` est vrai par la chaîne
 * de prototypes, et une « famille » toString serait acceptée sans exister.
 *
 * @param {string|undefined} raw - valeur brute (`"a11y,perf"`, `"toutes"`, vide).
 * @param {string[]} [fallback] - familles retenues quand rien n'est demandé.
 * @returns {{ kept: string[], unknown: string[] }} les familles valides,
 *   et celles qui n'existent pas — à refuser, jamais à ignorer.
 */
export function parseFamilies(raw, fallback = []) {
  const requested = (raw ?? "").trim();
  if (!requested) return { kept: [...fallback], unknown: [] };
  if (requested === "toutes") {
    return { kept: Object.keys(FAMILIES), unknown: [] };
  }
  const kept = [];
  const unknown = [];
  for (const name of requested
    .split(",")
    .map((n) => n.trim())
    .filter(Boolean)) {
    if (Object.hasOwn(FAMILIES, name)) {
      if (!kept.includes(name)) kept.push(name);
    } else {
      unknown.push(name);
    }
  }
  return { kept, unknown };
}

/**
 * Analyse les sondes de style (`NF_BROWSER_PROBES`, forme `libellé=sélecteur`).
 *
 * Les entrées malformées sont RENDUES, pas avalées : une sonde qu'on croit
 * poser et qui n'existe pas est une mesure qui manque sans bruit.
 *
 * @param {string|undefined} raw - entrées séparées par des virgules.
 * @returns {{ probes: { label: string, sel: string }[], rejected: string[] }}
 */
export function parseProbes(raw) {
  const probes = [];
  const rejected = [];
  for (const chunk of (raw ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)) {
    const i = chunk.indexOf("=");
    const label = i > 0 ? chunk.slice(0, i).trim() : "";
    const sel = i > 0 ? chunk.slice(i + 1).trim() : "";
    if (label && sel) probes.push({ label, sel });
    else rejected.push(chunk);
  }
  return { probes, rejected };
}

/** Verbes qui prennent une VALEUR après la cible. Les autres n'en ont aucune. */
const VERBS_WITH_VALUE = new Set(["saisir", "choisir", "touche", "deposer"]);

/** Verbes reconnus d'une action, le premier étant celui par défaut. */
export const ACTION_VERBS = [
  "clic",
  "double",
  "droit",
  "survol",
  "saisir",
  "choisir",
  "deposer",
  "touche",
  "voir",
  "defiler",
  "molette",
  "attendre",
  "connecter",
  "aller",
];

/**
 * La séquence se connecte-t-elle EN COURS de route (`connecter:`) ?
 *
 * Alors la page doit s'ouvrir ANONYME — ni état d'authentification repris, ni
 * connexion préalable : c'est précisément le passage « sans session » →
 * « avec session », sans recharger, qu'on veut observer. Se connecter avant
 * aurait rendu l'action sans objet, et la mesure verte pour la mauvaise raison.
 *
 * @param actions - la séquence analysée par `parseActions`.
 * @returns `true` si une action `connecter` y figure.
 */
export function signsInMidway(actions) {
  return actions.some((a) => a.verb === "connecter");
}

/**
 * Analyse une séquence d'actions (`NF_BROWSER_ACTIONS`).
 *
 * Grammaire : `verbe:cible[=valeur]`, séquence séparée par `|`, verbe facultatif
 * (`clic` par défaut).
 *
 * ⚠️ Le signe `=` appartient AUSSI à la grammaire des sélecteurs CSS —
 * `[data-active=true]`, `input[type=search]`, `[aria-expanded="false"]`. Couper
 * la cible au premier `=` rencontré, ce que faisait la version précédente,
 * amputait ces sélecteurs : la cible devenait `[data-active` et la sonde
 * s'arrêtait en annonçant un élément introuvable, ce qui envoyait chercher un
 * défaut dans la page. D'où deux règles :
 *
 * 1. seuls les verbes qui PRENNENT une valeur (`saisir`, `choisir`, `touche`,
 *    `deposer`)
 *    découpent sur `=` ;
 *    pour tous les autres, la cible est le reste entier ;
 * 2. même pour ceux-là, la coupure ignore les `=` situés à l'intérieur de
 *    crochets — `saisir:input[name=q]=bonjour` saisit bien « bonjour » dans
 *    `input[name=q]`.
 *
 * @param raw - la valeur de la variable d'environnement, ou une chaîne vide.
 * @returns la liste des actions `{ verbe, cible, valeur }`, dans l'ordre.
 */
export function parseActions(raw) {
  const verbs = ACTION_VERBS.join("|");
  const header = new RegExp(`^(${verbs}):([\\s\\S]*)$`);
  return String(raw ?? "")
    .split("|")
    .map((a) => a.trim())
    .filter(Boolean)
    .map((entry) => {
      const m = header.exec(entry);
      const verb = m ? m[1] : "clic";
      const rest = m ? m[2] : entry;
      if (!VERBS_WITH_VALUE.has(verb)) {
        return { verb, target: rest.trim(), value: "" };
      }
      // Dernier `=` HORS crochets : la valeur est ce qui suit.
      let depth = 0;
      let cut = -1;
      for (let i = 0; i < rest.length; i += 1) {
        const c = rest[i];
        if (c === "[") depth += 1;
        else if (c === "]") depth = Math.max(0, depth - 1);
        else if (c === "=" && depth === 0) cut = i;
      }
      // `touche:Enter` SANS `=` : le reste est la TOUCHE, frappée sur
      // l'élément focalisé — pas un texte à chercher dans la page.
      if (cut === -1 && verb === "touche") {
        return { verb, target: "", value: rest.trim() };
      }
      return cut === -1
        ? { verb, target: rest.trim(), value: "" }
        : {
            verb,
            target: rest.slice(0, cut).trim(),
            value: rest.slice(cut + 1),
          };
    });
}

/**
 * Analyse le schéma de couleurs demandé (`NF_BROWSER_COLOR_SCHEME`).
 *
 * Les valeurs sont celles de la MÉDIA QUERY standard, jamais le vocabulaire
 * d'une bibliothèque : `prefers-color-scheme` est ce que tout moteur de rendu
 * comprend, quelle que soit la trousse d'interface au-dessus.
 *
 * Une valeur inconnue est REFUSÉE : silencieusement ignorée, elle ferait
 * mesurer le thème par défaut en croyant tenir l'autre — le faux vert dont un
 * défaut visible dans UN SEUL thème est le cas d'école.
 *
 * @param {string|undefined} raw - valeur brute (`"light"`, `"dark"`, vide).
 * @returns {{ schema: "light"|"dark"|"no-preference"|null, invalid: string|null }}
 *   `schema` à null quand rien n'est demandé (on ne force rien).
 */
export function parseColorScheme(raw) {
  const v = (raw ?? "").trim().toLowerCase();
  if (!v) return { schema: null, invalid: null };
  if (v === "light" || v === "dark" || v === "no-preference")
    return { schema: v, invalid: null };
  return { schema: null, invalid: v };
}

/**
 * Lit la préférence de mouvement à émuler (`NF_BROWSER_REDUCED_MOTION`) — les
 * valeurs de la média query standard `prefers-reduced-motion`.
 *
 * Pourquoi : une page qui fait apparaître ses sections au défilement (fondu lié
 * à `animation-timeline: view()`) laisse hors de la vue des textes à demi
 * transparents. `axe` mesure alors un contraste que personne ne lira jamais à
 * l'écran — des rouges qui envoient chercher un défaut de palette. `reduce`
 * coupe ces animations quand la page respecte la préférence, et la mesure
 * porte alors sur le texte au repos.
 *
 * @param {string|undefined} raw - la valeur brute de la variable.
 * @returns {{ motion: "reduce"|"no-preference"|null, invalid: string|null }}
 */
export function parseReducedMotion(raw) {
  const v = (raw ?? "").trim().toLowerCase();
  if (!v) return { motion: null, invalid: null };
  if (v === "reduce" || v === "no-preference")
    return { motion: v, invalid: null };
  return { motion: null, invalid: v };
}

/**
 * Rend une expression JS fournie par l'utilisateur ÉVALUABLE dans la page —
 * une forme fonction (`() => x`, `function`, `async`) y est APPELÉE.
 *
 * Le piège est réel : `page.evaluate` et `waitForFunction` évaluent une chaîne
 * comme une EXPRESSION. Donner « () => x » y définit une fonction sans jamais
 * l'appeler : l'objet fonction est truthy (une attente réussit TOUJOURS) et ne
 * se sérialise pas (une lecture rend `undefined`). Faux vert vécu, découvert
 * seulement en éprouvant le sens négatif.
 *
 * @param {string|undefined} raw - expression brute (`NF_BROWSER_UNTIL`, `NF_BROWSER_EVAL`).
 * @returns {string} l'expression à évaluer, vide si rien n'est demandé.
 */
export function pageExpression(raw) {
  const v = (raw ?? "").trim();
  if (!v) return "";
  return /^(\(|function\b|async\b)/.test(v) ? `(${v})()` : v;
}

/**
 * Analyse une coupure réseau demandée (`NF_BROWSER_CUT`), au format
 * `<début>:<durée>` en millisecondes — `4000:3000` coupe le réseau 4 s après
 * l'ouverture de la page et le rétablit 3 s plus tard.
 *
 * La coupure existe pour éprouver une REPRISE : un flux temps réel qui revient
 * après une perte de réseau ne se constate sur aucune capture. Une valeur
 * malformée est REFUSÉE : ignorée, elle ferait observer une page jamais coupée
 * en croyant avoir éprouvé sa reprise.
 *
 * @param {string|undefined} raw - valeur brute (`"4000:3000"`, vide).
 * @returns {{ cut: { at: number, duration: number }|null, invalid: string|null }}
 *   `cut` à null quand rien n'est demandé.
 */
export function parseCut(raw) {
  const v = (raw ?? "").trim();
  if (!v) return { cut: null, invalid: null };
  const m = /^(\d+):(\d+)$/.exec(v);
  if (!m || Number(m[2]) === 0) return { cut: null, invalid: v };
  return { cut: { at: Number(m[1]), duration: Number(m[2]) }, invalid: null };
}

/**
 * Ramène un code de fermeture WebSocket à un code qu'un NAVIGATEUR peut
 * émettre : 1000, ou 3000 à 4999 — tout autre lève `InvalidAccessError`.
 *
 * 🔴 Le côté serveur d'une route Playwright est un vrai WebSocket de page.
 * Fermé avec 1001 ou 1006, il refuse, Playwright avale l'erreur et rend « ok » :
 * la connexion réelle reste ouverte et le serveur continue de pousser vers un
 * socket que la sonde dit fermé. Mesuré : 47 s sans fermeture côté serveur.
 *
 * @param {number} code - le code voulu.
 * @returns {number} ce code s'il est émissible, 1000 sinon.
 */
export function sendableCloseCode(code) {
  return code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000;
}

/**
 * Arguments de lancement qui imposent le schéma de couleurs AU MOTEUR.
 *
 * L'émulation du pilote (`colorScheme` d'un contexte) ne vaut que pour les
 * pages qu'il ouvre lui-même. Lighthouse ouvre son onglet par le protocole de
 * débogage : sans ce réglage, l'audit mesure le thème du SYSTÈME, sans le dire.
 * Blink connaît deux valeurs (`0` sombre, `1` clair) — `no-preference` n'en a
 * pas, et ne pose donc rien.
 *
 * @param {string|null} schema - schéma rendu par `parseColorScheme`.
 * @returns {string[]} arguments à ajouter au lancement du navigateur.
 */
export function colorSchemeLaunchArgs(schema) {
  if (schema === "dark") return ["--blink-settings=preferredColorScheme=0"];
  if (schema === "light") return ["--blink-settings=preferredColorScheme=1"];
  return [];
}

/**
 * Analyse les entrées de stockage à poser avant chargement (`NF_BROWSER_STORAGE`).
 *
 * Pourquoi ce détour plutôt qu'un réglage de thème tout fait : une application
 * qui MÉMORISE son thème ne suit plus `prefers-color-scheme`, et la clé qu'elle
 * emploie lui appartient. Chaque trousse d'interface a la sienne, et elles
 * changent d'une version à l'autre ; en coder une rendrait la sonde juste pour
 * cette trousse-là et faussement rassurante pour toutes les autres. La
 * précision vit donc dans l'ARGUMENT, jamais dans le code — c'est celui qui
 * connaît son application qui donne la clé.
 *
 * Forme `clé=valeur`, séparées par des virgules. Une valeur peut contenir `=`
 * (jeton, JSON) : seul le PREMIER `=` sépare.
 *
 * @param {string|undefined} raw - entrées séparées par des virgules.
 * @returns {{ entries: { key: string, value: string }[], rejected: string[] }}
 */
export function parseStorage(raw) {
  const entries = [];
  const rejected = [];
  for (const chunk of (raw ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)) {
    const i = chunk.indexOf("=");
    const key = i > 0 ? chunk.slice(0, i).trim() : "";
    const value = i > 0 ? chunk.slice(i + 1).trim() : "";
    if (key && value) entries.push({ key, value });
    else rejected.push(chunk);
  }
  return { entries, rejected };
}

/**
 * Les deux réglages qui dépendent de l'ENDROIT d'où la sonde s'exécute.
 *
 * Le navigateur tourne soit sur la machine du développeur, soit dans un
 * conteneur — et les deux ne voient pas le même monde : `127.0.0.1` désigne le
 * CONTENEUR lui-même quand on y est enfermé, et le dossier de sortie n'est un
 * volume monté que là-bas.
 *
 * Le verdict est INJECTÉ, jamais déduit d'une plateforme ni lu ici : c'est ce
 * qui rend cette fonction éprouvable des deux côtés sans conteneur, et ce qui
 * évite de faire dire à `process.platform` une chose qu'il ne sait pas. Une
 * capacité se constate ; c'est l'appelant qui constate, cette fonction décide.
 *
 * Le dossier de sortie local s'ancre à la RACINE de l'application (`root`,
 * constatée par l'appelant) : relatif au dossier courant, il semait un
 * `tmp/browser/` dans chaque sous-dossier d'où l'on lançait la sonde.
 *
 * @param {{inContainer: boolean, base?: string, out?: string, root?: string | null}} stage
 *   le constat, et les valeurs explicites qui l'emportent toujours.
 * @returns {{ base: string, out: string }} origine à joindre, dossier de sortie.
 */
export function environmentDefaults({ inContainer, base, out, root } = {}) {
  return {
    base:
      base ||
      (inContainer
        ? "https://host.docker.internal:5152"
        : "https://127.0.0.1:5152"),
    out:
      out ||
      (inContainer
        ? "/output"
        : root
          ? path.join(root, "tmp", "browser")
          : "tmp/browser"),
  };
}

/**
 * Verdict sur une session REPRISE, d'après le statut du point « qui suis-je ».
 *
 * Une session se PROUVE, elle ne se déduit pas : l'absence de renvoi vers le
 * formulaire de connexion ne dit rien sur une page publique, qui se sert aussi
 * bien à un anonyme. Vécu — après un redémarrage du serveur, la sonde mesurait
 * une page en anonyme, sans un mot, avec un état de session mort.
 *
 * Un point « qui suis-je » peut répondre `200` à un anonyme en le DISANT dans
 * son corps (`{ user: null }`) — c'est le contrat des bibliothèques qui livrent
 * aussi le client de connexion. Juger au seul statut ferait alors reprendre une
 * session morte, et mesurer en anonyme sans le dire.
 *
 * @param {number} status - statut HTTP rendu par `NF_BROWSER_WHOAMI`.
 * @param {unknown} [body] - corps JSON de la réponse, s'il a pu être lu.
 * @returns {"alive"|"dead"|"unproven"} `alive` (2xx sans `user: null`), `dead`
 *   (401/403, ou 2xx dont le corps porte `user: null`), sinon `unproven` — le
 *   point ne répond pas comme attendu, et une session qu'on ne sait pas
 *   prouver ne se réutilise pas.
 */
export function sessionVerdict(status, body) {
  if (status >= 200 && status < 300) {
    const anonymous =
      body !== null &&
      typeof body === "object" &&
      Object.hasOwn(body, "user") &&
      body.user === null;
    return anonymous ? "dead" : "alive";
  }
  if (status === 401 || status === 403) return "dead";
  return "unproven";
}

/**
 * Nom du fichier d'état d'authentification, DÉRIVÉ de l'identifiant.
 *
 * Un état sauvegardé est réutilisé pour éviter de rejouer le parcours de
 * connexion à chaque sonde. Tant qu'il porte un nom unique, il est repris quel
 * que soit l'utilisateur demandé : on réclame une mesure sous un compte de
 * moindre privilège et l'on obtient celle de l'administrateur, sans un mot.
 * Vécu ici — un canal refusé au compte demandé s'ouvrait sous l'identité de la
 * sonde précédente. Une session appartient à quelqu'un ; son fichier le dit.
 *
 * Deux parties, deux rôles : un fragment LISIBLE, pour qu'un humain reconnaisse
 * ses fichiers dans le dossier de sortie, et une EMPREINTE de l'identifiant
 * complet, parce que deux identifiants distincts peuvent s'assainir en un même
 * fragment (`a@b` et `a-b`) — et une collision de nom rouvrirait exactement le
 * trou qu'on ferme.
 *
 * L'ORIGINE entre dans l'empreinte : le même identifiant sur deux
 * applications n'est pas la même session. Vécu — `admin` de la console
 * d'administration (port 5152) et `admin` de Keycloak (port 8444) partageaient
 * un fichier : la sonde reprenait l'un sur l'autre, retombait sur l'écran de
 * connexion et le mesurait à la place de la page demandée.
 *
 * @param {string|undefined} login - l'identifiant de connexion demandé.
 * @param {string} [origin] - l'origine visée (`NF_BROWSER_BASE`).
 * @returns {string} le nom de fichier, sans dossier.
 */
export function authStateName(login, origin = "") {
  const raw = login ?? "";
  const readable =
    raw.replace(/[^A-Za-z0-9._-]/gu, "_").slice(0, 40) || "anonyme";
  const fingerprint = createHash("sha256")
    .update(`${origin}\n${raw}`)
    .digest("hex")
    .slice(0, 8);
  return `.auth-state-${readable}-${fingerprint}.json`;
}

/**
 * Nom de fichier d'une capture ou d'un rapport, DÉRIVÉ de la page visée.
 *
 * Le chemin donne un fragment LISIBLE ; la requête et le fragment d'URL n'y
 * entrent jamais tels quels : une page d'autorisation OAuth en porte plusieurs
 * centaines de caractères (`ENAMETOOLONG`), et `?`, `&`, `%` ou `:` sont
 * refusés par certains systèmes de fichiers (Windows). Une requête présente
 * laisse une EMPREINTE, pour que deux variantes d'une même page (`?ui_locales=fr`
 * et `?ui_locales=en`) ne s'écrasent pas.
 *
 * @param {string} page - chemin demandé, requête comprise.
 * @returns {string} le fragment de nom, sans dossier ni extension (≤ 80 caractères).
 */
export function captureSlug(page) {
  const cut = page.search(/[?#]/u);
  const pathname = cut === -1 ? page : page.slice(0, cut);
  const readable =
    pathname
      .replace(/[^A-Za-z0-9._-]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 70) || "racine";
  if (cut === -1) return readable;
  const fingerprint = createHash("sha256")
    .update(page.slice(cut))
    .digest("hex")
    .slice(0, 8);
  return `${readable}-${fingerprint}`;
}

/**
 * Analyse les largeurs d'écran de la famille `responsive` (`NF_BROWSER_WIDTHS`).
 *
 * Bornes 240–4000 : en deçà aucun navigateur réel, au-delà on ne mesure plus un
 * écran mais un mur d'affichage — et un zéro ou un négatif ferait échouer le
 * redimensionnement avec un message qui n'incrimine pas la vraie cause.
 *
 * @param {string|undefined} raw - largeurs en pixels, séparées par des virgules.
 * @returns {{ widths: number[], invalidWidths: string[] }}
 */
export function parseWidths(raw) {
  const widths = [];
  const invalidWidths = [];
  for (const chunk of (raw ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)) {
    const n = Number(chunk);
    if (Number.isInteger(n) && n >= 240 && n <= 4000) {
      if (!widths.includes(n)) widths.push(n);
    } else {
      invalidWidths.push(chunk);
    }
  }
  return { widths, invalidWidths };
}

/** Délai d'attente d'une action, en millisecondes, quand rien n'est réglé. */
export const DEFAULT_WAIT_MS = 15_000;

/**
 * Analyse le délai d'attente de chaque action (`NF_BROWSER_WAIT_MS`).
 *
 * Bornes 1 000–600 000 ms : en deçà une page ordinaire n'a pas le temps de se
 * rendre, au-delà une sonde bloquée ne rend plus la main. Une valeur malformée
 * ou hors bornes est RENDUE invalide, jamais remplacée en silence par le
 * défaut : on croirait attendre 60 s quand on en attend 15.
 *
 * @param {string|undefined} raw - délai en millisecondes ; absent ou vide = défaut.
 * @returns {{ waitMs: number, invalid: string | null }}
 */
export function parseWaitMs(raw) {
  const text = (raw ?? "").trim();
  if (text === "") return { waitMs: DEFAULT_WAIT_MS, invalid: null };
  const n = Number(text);
  return Number.isInteger(n) && n >= 1000 && n <= 600_000
    ? { waitMs: n, invalid: null }
    : { waitMs: DEFAULT_WAIT_MS, invalid: text };
}

/**
 * Verdicts qui sont des DONNÉES, pas des jugements : « aucune notification »
 * peut être le bon résultat. Ils n'entrent pas dans l'agrégat — sinon activer
 * la famille seule rendrait toujours « ALERTE ». Liste FERMÉE : un verdict
 * inconnu reste un doute, donc une alerte.
 */
export const DATA_VERDICTS = new Set(["LEVÉES", "AUCUNE"]);

/**
 * Agrège les verdicts des familles mesurées en un verdict de page.
 *
 * « OK » seulement si TOUT est OK : un verdict global qui moyenne cache
 * précisément l'alerte qu'on cherchait.
 *
 * @param {string[]} verdicts - les verdicts des familles actives.
 * @returns {"OK"|"ALERTE"|null} l'état le plus défavorable rencontré ; `null`
 *   quand aucune famille ne juge (seulement des données) — pas de verdict.
 */
export function verdictGlobal(verdicts) {
  const judged = verdicts.filter((v) => !DATA_VERDICTS.has(v));
  if (judged.length === 0) return null;
  return judged.every((v) => v === "OK") ? "OK" : "ALERTE";
}

/**
 * Médiane d'une série de mesures — la statistique d'un RTT, jamais la moyenne.
 *
 * Une moyenne est déplacée par un seul aller-retour aberrant (GC, réveil de
 * connexion) ; la médiane dit ce qu'un appel TYPIQUE coûte.
 *
 * @param {number[]} values - mesures en millisecondes.
 * @returns {number|null} la médiane, ou null si la série est vide.
 */
export function median(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}

/**
 * Arrondit une durée au centième de milliseconde — la précision d'un RTT local.
 *
 * Un arrondi à la milliseconde entière rend 0 pour tout aller-retour sous
 * 0,5 ms : sur une même machine, la sonde annonçait une latence nulle. Le
 * centième reste sous la résolution de `performance.now()` côté navigateur
 * (~0,1 ms hors isolation), donc ne fabrique aucune précision qui n'existe pas.
 *
 * @param {number} ms - durée brute en millisecondes.
 * @returns {number} la durée arrondie à 0,01 ms.
 */
export function roundMs(ms) {
  return Math.round(ms * 100) / 100;
}
/**
 * Résume un rapport axe-core en un bloc lisible — le tri éditorial, pas la mesure.
 *
 * Rendue à part et PURE pour être éprouvée sans navigateur : c'est la seule
 * partie qu'on écrit soi-même, donc la seule qui puisse être fausse.
 *
 * @param {{violations: object[], passes?: object[], incomplete?: object[]}} report
 *   ce que rend `axe.run()`.
 * @returns {object} verdict, comptes par gravité, et les manquements les plus
 *   graves avec un exemple de cible chacun.
 */
export function summarizeAxe(report) {
  const violations = report.violations ?? [];
  const bySeverity = { critical: 0, serious: 0, moderate: 0, minor: 0 };
  for (const v of violations)
    if (Object.hasOwn(bySeverity, v.impact ?? "")) bySeverity[v.impact] += 1;
  const rank = { critical: 0, serious: 1, moderate: 2, minor: 3 };
  const sortedBySeverity = [...violations].sort(
    (a, b) => (rank[a.impact] ?? 9) - (rank[b.impact] ?? 9),
  );
  return {
    // Un manquement AVÉRÉ vaut alerte ; `incomplete` ne suffit pas — ce sont
    // les cas qu'axe refuse de trancher seul (fond en image, par exemple), pas
    // des défauts. Les compter comme tels ferait crier la sonde à tort.
    verdict: violations.length === 0 ? "OK" : "ALERTE",
    engine: `axe-core ${report.testEngine?.version ?? "?"}`,
    rulesRun:
      violations.length +
      (report.passes?.length ?? 0) +
      (report.incomplete?.length ?? 0),
    passed: report.passes?.length ?? 0,
    failures: { total: violations.length, bySeverity },
    // À trancher à la main — axe dit qu'il ne peut pas conclure, il ne dit pas
    // que c'est bon.
    toReview: (report.incomplete ?? []).slice(0, 5).map((v) => ({
      rule: v.id,
      description: v.help,
      targets: v.nodes.length,
    })),
    worst: sortedBySeverity.slice(0, 8).map((v) => ({
      rule: v.id,
      severity: v.impact,
      description: v.help,
      criteria: (v.tags ?? []).filter((t) => /^wcag\d|^best-practice$/.test(t)),
      targets: v.nodes.length,
      // Jusqu'à CINQ cibles par règle, pas une seule : une même règle couvre
      // des défauts DISTINCTS à des endroits distincts — huit contrastes ratés
      // dans huit composants différents ne se corrigent pas d'un seul geste.
      // N'en montrer qu'un ferait croire le travail fini après le premier.
      examples: v.nodes.slice(0, 5).map((n) => ({
        target: n.target?.join(" ") ?? "",
        // Le « pourquoi » calculé par axe : contraste mesuré, rôle attendu…
        reason: (
          n.any?.[0]?.message ??
          n.all?.[0]?.message ??
          n.failureSummary ??
          ""
        )
          .replace(/\s+/g, " ")
          .slice(0, 200),
        snippet: (n.html ?? "").slice(0, 120),
      })),
      otherTargets: Math.max(0, v.nodes.length - 5),
      documentation: v.helpUrl,
    })),
  };
}

/** Durée d'observation de la famille `repos`, en millisecondes, quand rien n'est réglé. */
export const DEFAULT_REST_MS = 3000;

/**
 * Repeintes par seconde au-delà desquelles une page au repos est en ALERTE.
 *
 * Une page immobile peut repeindre légitimement : un curseur de saisie qui
 * clignote (~2/s), une horloge à la seconde. Au-delà de 10, ce n'est plus un
 * contenu qui change, c'est une ANIMATION qui repeint à chaque image (60/s) —
 * le coût qu'on cherche, et qui fausse toute mesure faite à côté.
 */
export const REST_PAINTS_ALERT_PER_S = 10;

/**
 * Catégories de trace demandées au moteur : `Paint` (et le nœud repeint) vit
 * dans `devtools.timeline`, les tâches de chaque fil dans `toplevel`, et les
 * noms des fils dans les métadonnées.
 */
export const REST_TRACE_CATEGORIES = Object.freeze([
  "devtools.timeline",
  "disabled-by-default-devtools.timeline",
  "toplevel",
  "__metadata",
]);

/**
 * Événements de trace que la famille `repos` garde ; le reste est jeté à
 * l'arrivée — une trace de quelques secondes en compte des centaines de milliers.
 */
export const REST_TRACE_EVENTS = new Set([
  "Paint",
  "thread_name",
  "RunTask",
  "ThreadControllerImpl::RunTask",
  "ThreadPool_RunTask",
]);

/**
 * Propriétés que le compositeur anime SANS repeindre. Une animation qui en
 * écrit une autre (`background-position`, `width`, `color`…) repeint son
 * élément à chaque image.
 */
const COMPOSITOR_PROPERTIES = new Set([
  "transform",
  "opacity",
  "translate",
  "rotate",
  "scale",
]);

/**
 * Analyse la durée d'observation de la famille `repos` (`NF_BROWSER_REST_MS`).
 *
 * Bornes 1 000–60 000 ms : en deçà une animation lente ne fait pas un tour, au-delà
 * la sonde ne rend plus la main. Malformée ou hors bornes, la valeur est RENDUE
 * invalide, jamais remplacée en silence par le défaut.
 *
 * @param {string|undefined} raw - durée en millisecondes ; absente ou vide = défaut.
 * @returns {{ restMs: number, invalid: string | null }}
 */
export function parseRestMs(raw) {
  const text = (raw ?? "").trim();
  if (text === "") return { restMs: DEFAULT_REST_MS, invalid: null };
  const n = Number(text);
  return Number.isInteger(n) && n >= 1000 && n <= 60_000
    ? { restMs: n, invalid: null }
    : { restMs: DEFAULT_REST_MS, invalid: text };
}

/**
 * Résume une trace du moteur de rendu prise sur une page AU REPOS.
 *
 * Rendue PURE pour être éprouvée sans navigateur. Trois constats : combien de
 * fois la page repeint par seconde et QUEL élément (le nœud que nomme le
 * moteur), quelles animations tournent hors compositeur, et la part de chaque
 * fil occupée — le fil GPU compris, que rien d'autre ne montre.
 *
 * @param {object[]} events - événements de trace (`name`, `ph`, `ts`, `dur` en µs, `pid`, `tid`, `args`).
 * @param {number} windowMs - durée RÉELLEMENT observée.
 * @param {{name: string, target: string, infinite: boolean, properties: string[]}[]} [animations]
 *   animations actives relevées dans la page.
 * @param {Set<string>|null} [frames] - cadres de la page mesurée ; une repeinte
 *   d'un autre onglet n'est pas comptée. `null` = tout compter.
 * @returns {object} verdict, repeintes, animations hors compositeur, fils les plus occupés.
 */
export function summarizeRestTrace(
  events,
  windowMs,
  animations = [],
  frames = null,
) {
  const seconds = Math.max(windowMs, 1) / 1000;
  const threadNames = new Map();
  const tasksByThread = new Map();
  const paintedBy = new Map();
  let paints = 0;
  for (const e of events) {
    if (e.ph === "M" && e.name === "thread_name") {
      threadNames.set(`${e.pid}:${e.tid}`, e.args?.name ?? "?");
    } else if (e.name === "Paint") {
      const data = e.args?.data ?? {};
      if (frames !== null && data.frame && !frames.has(data.frame)) continue;
      paints += 1;
      const node =
        data.nodeName ??
        (data.nodeId == null ? "document" : `nœud ${data.nodeId}`);
      paintedBy.set(node, (paintedBy.get(node) ?? 0) + 1);
    } else if (e.ph === "X" && typeof e.dur === "number") {
      const key = `${e.pid}:${e.tid}`;
      let list = tasksByThread.get(key);
      if (list === undefined) tasksByThread.set(key, (list = []));
      list.push([e.ts, e.ts + e.dur]);
    }
  }
  // Les noms de tâche s'imbriquent (`ThreadControllerImpl::RunTask` contient
  // `RunTask`) : seul l'intervalle le plus EXTÉRIEUR compte, sinon le même
  // temps serait compté deux fois.
  const threads = [];
  for (const [key, spans] of tasksByThread) {
    spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    let busy = 0;
    let end = -Infinity;
    for (const [start, stop] of spans) {
      if (stop <= end) continue;
      busy += stop - Math.max(start, end);
      end = stop;
    }
    threads.push({
      thread: threadNames.get(key) ?? key,
      busyPct: Math.round((busy / 1000 / Math.max(windowMs, 1)) * 1000) / 10,
    });
  }
  threads.sort((a, b) => b.busyPct - a.busyPct);
  const offCompositor = animations.filter((a) =>
    a.properties.some((p) => !COMPOSITOR_PROPERTIES.has(p)),
  );
  const paintsPerSecond = Math.round((paints / seconds) * 10) / 10;
  return {
    verdict:
      paintsPerSecond > REST_PAINTS_ALERT_PER_S ||
      offCompositor.some((a) => a.infinite)
        ? "ALERTE"
        : "OK",
    windowMs,
    paints: {
      total: paints,
      perSecond: paintsPerSecond,
      alertAbovePerSecond: REST_PAINTS_ALERT_PER_S,
      elements: [...paintedBy]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([element, count]) => ({
          element: element.slice(0, 120),
          count,
        })),
    },
    animations: {
      running: animations.length,
      infinite: animations.filter((a) => a.infinite).length,
      offCompositor: offCompositor.slice(0, 5),
    },
    threads: threads.slice(0, 6),
  };
}

/**
 * Résume un rapport Lighthouse — le tri éditorial, pas la mesure.
 *
 * Un rapport brut pèse près d'un mégaoctet : le rendre tel quel, c'est garantir
 * que personne ne le lise. On en tire les scores par catégorie et les audits
 * RATÉS, du plus lourd au plus léger, avec ce qui les explique.
 *
 * Deux pièges de lecture, encodés ici :
 *  • un audit dont le score est `null` n'a PAS échoué — il ne s'applique pas
 *    (rien à mesurer) ou n'est qu'informatif. Le compter en échec ferait crier
 *    le rapport sur des pages saines ;
 *  • un score de catégorie est une moyenne pondérée : il peut rester flatteur
 *    alors qu'un audit important est au plus bas. On rend donc les DEUX.
 *
 * @param {object} lhr - le rapport (`runnerResult.lhr`).
 * @param {number} [threshold] - score en deçà duquel un audit est retenu (0–1).
 * @returns {object} scores par catégorie, audits ratés, et le décor de mesure.
 */
export function summarizeLighthouse(lhr, threshold = 0.9) {
  const audits = lhr?.audits ?? {};
  const categories = Object.values(lhr?.categories ?? {});
  const scores = {};
  for (const c of categories) {
    // `null` se distingue de 0 : « pas de score » n'est pas « score nul ».
    scores[c.id] =
      c.score === null || c.score === undefined
        ? null
        : +(c.score * 100).toFixed(0);
  }
  const failed = [];
  for (const c of categories) {
    for (const ref of c.auditRefs ?? []) {
      const a = audits[ref.id];
      if (a?.score == null) continue;
      if (a.score >= threshold) continue;
      failed.push({
        category: c.id,
        audit: ref.id,
        title: a.title,
        score: +(a.score * 100).toFixed(0),
        // Le poids dans la note : un audit à 0 qui pèse 0 ne coûte rien, et
        // c'est ce qui explique un score élevé malgré des rouges.
        weight: ref.weight ?? 0,
        value: a.displayValue ?? null,
        details: (a.description ?? "")
          .replace(/\s*\[.*?\]\(.*?\)/gu, "")
          .trim()
          .slice(0, 180),
      });
    }
  }
  // Trié par poids décroissant puis score croissant : ce qui coûte le plus, en
  // premier — un tri par score seul remonterait des broutilles sans influence.
  failed.sort((a, b) => b.weight - a.weight || a.score - b.score);
  return {
    verdict: failed.length === 0 ? "OK" : "ALERTE",
    engine: `lighthouse ${lhr?.lighthouseVersion ?? "?"}`,
    url: lhr?.finalDisplayedUrl ?? lhr?.finalUrl ?? null,
    // Le DÉCOR fait partie de la mesure : un score de performance n'a aucun
    // sens sans savoir quel appareil et quel réseau ont été simulés.
    stage: {
      device: lhr?.configSettings?.formFactor ?? "?",
      throttling: lhr?.configSettings?.throttlingMethod ?? "?",
    },
    scores,
    // Les catégories SANS score sont dites : elles n'ont pas été évaluées, ce
    // qui n'est pas la même chose qu'un score parfait.
    unscored: Object.entries(scores)
      .filter(([, v]) => v === null)
      .map(([k]) => k),
    failedAudits: { total: failed.length, examples: failed.slice(0, 12) },
  };
}

/**
 * L'ordre dans lequel essayer les navigateurs — et pourquoi celui-là.
 *
 * ⚠️ Ne pas confondre avec le CANAL d'un socket applicatif (`NF_BROWSER_CHANNEL`),
 * qui désigne tout autre chose : le mot « canal » est celui du pilote pour
 * nommer une variante de navigateur, et le réutiliser ici a déjà provoqué une
 * collision — un nom de canal temps réel interprété comme un navigateur.
 *
 * Le but est de **ne rien télécharger quand ce n'est pas nécessaire**. Un poste
 * de développement a presque toujours un navigateur ; sous Windows, Edge est
 * même préinstallé. Exiger cent mégaoctets avant de pouvoir regarder un écran
 * est une barrière que rien ne justifie.
 *
 * L'ordre place quand même `chromium` en tête : c'est celui que le pilote
 * installe et dont il connaît la version, donc le plus reproductible. Les
 * navigateurs du système sont un repli — parfaitement bon pour REGARDER, moins
 * pour COMPARER une mesure dans le temps, puisque leur version bouge sans
 * prévenir. C'est la même distinction que local / conteneur.
 *
 * Un navigateur demandé EXPLICITEMENT n'est jamais complété par un repli : se
 * rabattre en silence sur un autre navigateur que celui exigé rendrait une
 * mesure attribuée au mauvais moteur.
 *
 * @param {string|undefined} explicit - navigateur imposé (`NF_BROWSER_ENGINE`).
 * @returns {string[]} les navigateurs à essayer, dans l'ordre.
 */
export function browserOrder(explicit) {
  const v = (explicit ?? "").trim();
  if (v) return [v];
  return ["chromium", "chrome", "msedge"];
}

/**
 * Traduit un nom de navigateur en MOTEUR du pilote et, pour Chromium, en canal.
 *
 * Un comportement que dicte une norme — la politique de sécurité du contenu, le
 * rapport de violation, un cookie `SameSite` — diverge d'un moteur à l'autre :
 * le constater sous Chromium seul ne dit rien de Firefox ni de Safari. `firefox`
 * et `webkit` désignent donc les moteurs que le pilote installe lui-même
 * (`npx playwright install firefox`) ; tout autre nom reste un canal de
 * Chromium (`chrome`, `msedge`, `chrome-beta`…), comme avant.
 *
 * @param {string} name - un nom rendu par `browserOrder`.
 * @returns {{ engine: "chromium"|"firefox"|"webkit", channel: string|undefined }}
 *   le moteur à lancer, et le canal Chromium (absent pour les deux autres).
 */
export function browserEngine(name) {
  const v = name.trim().toLowerCase();
  if (v === "firefox" || v === "webkit")
    return { engine: v, channel: undefined };
  return { engine: "chromium", channel: name.trim() };
}

/**
 * Le nom d'un fichier produit par une sonde : préfixe, instant à la seconde,
 * puis le numéro du processus — deux sondes lancées dans la même seconde
 * (mesures en parallèle) écrivaient le MÊME fichier, et la seconde capture
 * effaçait la première sans un mot.
 *
 * @param {string} prefix - ce que montre le fichier (`demo-chat`, `lighthouse-…`)
 * @param {Date} at - l'instant de la mesure
 * @param {number} pid - le processus qui écrit
 * @param {string} ext - l'extension, sans point
 * @returns {string}
 */
export function stampedName(prefix, at, pid, ext) {
  const stamp = at.toISOString().replace(/[:.]/gu, "-").slice(0, 19);
  return `${prefix}-${stamp}-${pid}.${ext}`;
}

/**
 * Témoin réseau d'une page : requêtes restées EN VOL, requêtes en échec avec
 * leur motif, erreurs de console et de page — de quoi dire pourquoi une
 * application n'a jamais démarré quand le serveur, lui, n'en sait rien (une
 * requête refusée avant d'atteindre l'application n'y laisse aucune trace).
 *
 * Une `Map` keyée par la requête : l'entrée part dès qu'elle aboutit, il ne
 * reste à la fin que ce qui n'a jamais abouti. Les échecs et erreurs ne
 * s'allouent qu'au premier.
 *
 * @param page - la page à observer.
 * @returns `report()` (texte à joindre au diagnostic, vide si rien à dire) et
 *   `stop()` (retire les écouteurs, à appeler dès que le parcours a réussi).
 */
export function watchNetwork(page) {
  /** @type {Map<{ method(): string, url(): string }, number>} */
  const inFlight = new Map();
  /** @type {string[] | null} */
  let failed = null;
  /** @type {string[] | null} */
  let errors = null;
  const t0 = Date.now();
  const onRequest = (r) => inFlight.set(r, Date.now() - t0);
  const onDone = (r) => inFlight.delete(r);
  const onFailed = (r) => {
    inFlight.delete(r);
    failed ??= [];
    failed.push(`${r.url()} — ${r.failure()?.errorText ?? "échec sans motif"}`);
  };
  const onConsole = (m) => {
    if (m.type() !== "error") return;
    errors ??= [];
    errors.push(`console : ${m.text().slice(0, 300)}`);
  };
  const onPageError = (e) => {
    errors ??= [];
    errors.push(`page : ${String(e).slice(0, 300)}`);
  };
  page.on("request", onRequest);
  page.on("requestfinished", onDone);
  page.on("requestfailed", onFailed);
  page.on("console", onConsole);
  page.on("pageerror", onPageError);
  const stop = () => {
    page.off("request", onRequest);
    page.off("requestfinished", onDone);
    page.off("requestfailed", onFailed);
    page.off("console", onConsole);
    page.off("pageerror", onPageError);
  };
  const report = () => {
    stop();
    const lines = [];
    if (inFlight.size > 0) {
      lines.push(
        `\n\nRequêtes émises par le navigateur, JAMAIS abouties (${inFlight.size}) :`,
      );
      for (const [r, at] of inFlight) {
        lines.push(`  +${at} ms  ${r.method()} ${r.url()}`);
      }
    }
    if (failed !== null) {
      lines.push(`\n\nRequêtes en échec (${failed.length}) :`);
      for (const f of failed) lines.push(`  ${f}`);
    }
    if (errors !== null) {
      lines.push(`\n\nErreurs de la page (${errors.length}) :`);
      for (const e of errors) lines.push(`  ${e}`);
    }
    return lines.join("\n");
  };
  return { report, stop };
}
