import type { IComposedMessage } from "../../interfaces/IComposedMessage";
import { EMAIL_CLIENT_SUPPORT } from "./emailClientSupport";
import { stripCssComments } from "./inlineStyles";

/**
 * Ce que chaque messagerie ignore, réduit à ce que {@link checkEmail} consulte
 * (copie embarquée de caniemail.com, générée par
 * `tests/fixtures/caniemail/extract.mjs`).
 */
export interface IEmailClientSupport {
  readonly source: string;
  /** Licence et attribution des données — elles voyagent ensemble. */
  readonly license: string;
  readonly lastUpdate: string;
  /** Les plateformes relevées (`gmail/ios`…), dans l'ordre des masques. */
  readonly clients: readonly string[];
  /**
   * Entrées ignorées par au moins une plateforme : `[titre, masque]`, une
   * lettre du masque par plateforme de `clients` — `n` ignorée, `.` sinon.
   */
  readonly ignored: Readonly<Record<string, readonly [string, string]>>;
  /** Entrées prises par toutes les plateformes qui les relèvent. */
  readonly supported: readonly string[];
}

/** Ce qu'un verdict reproche au courriel. */
export type EmailCheckCode =
  /** Une propriété CSS ou un élément HTML ignoré par au moins une messagerie. */
  | "unsupported-feature"
  /** Une propriété CSS sans entrée dans les données ni famille connue. */
  | "unknown-property"
  /** Une couleur écrite par une fonction (`rgb()`, `hsl()`…) plutôt qu'en hexadécimal. */
  | "non-hex-color"
  /** `!important` collé à sa valeur. */
  | "glued-important"
  /** Les blocs `<style>` pèsent 16 Ko ou plus. */
  | "style-too-large"
  /** Le HTML pèse 102 Ko ou plus. */
  | "message-too-large"
  /** `<svg>`, `<video>`, `<audio>` ou `<script>`. */
  | "forbidden-element"
  /** Une image en `data:` (base64) dans le HTML. */
  | "embedded-image"
  /** Une image sans `alt`, `width` ou `height`. */
  | "image-attributes"
  /** Une table centrée par `align` qui porte une marge latérale. */
  | "centred-table-margin"
  /** Un lien ou une image à adresse relative. */
  | "relative-link"
  /** Le `<title>` du HTML diffère du sujet. */
  | "title-mismatch"
  /** Un HTML sans partie texte. */
  | "missing-text";

/** Un défaut relevé par {@link checkEmail}. */
export interface IEmailCheckVerdict {
  readonly code: EmailCheckCode;
  /** Le défaut et sa conséquence, en une phrase. */
  readonly message: string;
  /** Le passage fautif, tronqué à 120 caractères. */
  readonly excerpt: string;
  /**
   * Le nom sous lequel déclarer une dégradation qui l'excuse (titre de
   * l'entrée caniemail, nom de la propriété inconnue), ou `null` : ce défaut
   * ne s'excuse pas.
   */
  readonly feature: string | null;
  /** Les messageries qui ignorent la fonction en cause ; vide sinon. */
  readonly clients: readonly string[];
}

/** Options de {@link checkEmail}. */
export interface IEmailCheckOptions {
  /**
   * Les dégradations ACCEPTÉES : nom de la fonction (`feature` d'un verdict)
   * → pourquoi l'ignorer ne casse rien. La table ENTIÈRE, défaut
   * {@link EMAIL_DEGRADATIONS} ; une application étend celle du module
   * (`{ ...EMAIL_DEGRADATIONS, ...les siennes }`) — c'est ce que fait la
   * configuration `check.degradations`.
   */
  readonly degradations?: Readonly<Record<string, string>>;
  /** Les données de support ; défaut : la copie embarquée. */
  readonly support?: IEmailClientSupport;
}

/**
 * Ce que la mise en page du module (`@layout`, composants `nf-*`) emploie et
 * qu'au moins une messagerie IGNORE : nom de la fonction → pourquoi l'ignorer
 * ne casse rien. Les noms sont ceux qu'affiche le contrôle HTML de Mailpit
 * (même source) : une seule table pour le contrôle hors ligne et le banc
 * Mailpit. Le 100 % « pris partout » n'existe pas — mais chaque fonction
 * IGNORÉE quelque part se déclare ici, ou le contrôle la signale.
 */
export const EMAIL_DEGRADATIONS: Readonly<Record<string, string>> = {
  "<body> element":
    "le gabarit @layout repose sur la table centrale, pas sur <body>",
  "<style> element":
    "les styles sont recopiés en ligne ; <style> ne porte que le thème sombre et l'écran étroit",
  "@media":
    "thème sombre et repli étroit : un bonus, la version claire reste lisible",
  "@media (prefers-color-scheme)":
    "le thème clair, recopié en ligne, est lisible seul (contrastes WCAG mesurés)",
  "color-scheme CSS property":
    "indication au client ; sans elle, la version claire s'affiche telle quelle",
  "!important keyword":
    "ne sert que la surcouche sombre ; Orange ne refuse que le !important COLLÉ, toujours précédé d'une espace ici",
  "border-radius": "les coins restent carrés, rien ne disparaît",
  "max-width":
    "Outlook Windows reçoit la largeur par la table de son commentaire conditionnel",
  "height property":
    "barres, pastilles et avatars : Yahoo la lit en min-height, même rendu pour un bloc sans contenu",
  "white-space":
    "un montant long peut passer à la ligne dans Outlook Windows et Samsung, il reste lisible",
  "text-decoration":
    "SFR et ProtonMail sur iOS retirent le soulignement : le lien garde sa couleur, le bouton n'en portait pas",
  "word-break":
    "un lien long déborde dans Yahoo ; il reste cliquable et copiable",
  "HTML5 doctype":
    "retiré par ces messageries, qui insèrent le corps dans leur propre page : la mise en page en tables ne dépend pas du mode standard",
  "lang attribute":
    "indication aux lecteurs d'écran et à la césure ; sans elle le texte s'affiche à l'identique",
  "dir attribute":
    "GMX et WEB.DE sur ordinateur ; le sens par défaut est de gauche à droite, seule une langue écrite à droite y perd son alignement",
  "color-scheme meta tag":
    "indication au client, comme la propriété color-scheme ; sans elle, la version claire s'affiche telle quelle",
  "role attribute":
    'role="presentation" et role="article" renseignent les lecteurs d\'écran, sans effet à l\'écran',
  "aria-label attribute":
    "nom donné à la page pour les lecteurs d'écran ; sans lui, ils lisent le contenu",
  "width attribute":
    "HEY sur ordinateur seul ; les images portent aussi leurs dimensions en CSS en ligne",
  "height attribute":
    "HEY sur ordinateur seul ; les images portent aussi leurs dimensions en CSS en ligne",
};

/** Gmail sur ordinateur jette un `<style>` de cette taille ou plus. */
export const EMAIL_STYLE_LIMIT_BYTES = 16 * 1024;
/** Gmail tronque un message de cette taille ou plus. */
export const EMAIL_MESSAGE_LIMIT_BYTES = 102 * 1024;

const EXCERPT_LENGTH = 120;

/**
 * Propriétés sans entrée caniemail, prises par toutes les messageries : la
 * couleur du texte et la famille de police sont le socle de tout courriel.
 */
const UNIVERSAL_PROPERTIES = new Set(["color", "font-family"]);

/** Fonctions de couleur : Gmail jette toute la feuille sur `rgb(0 0 0 / 1)`. */
const COLOR_FUNCTION = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i;

/** Éléments à proscrire : jamais affichés, ou retirés, par une partie du parc. */
const FORBIDDEN_ELEMENTS: Readonly<Record<string, string | null>> = {
  svg: "html-svg",
  video: "html-video",
  audio: "html-audio",
  script: null,
};

/** Éléments de structure HTML5 (entrée `html-semantics`), comme Mailpit. */
const SEMANTIC_ELEMENTS = new Set([
  "article",
  "aside",
  "details",
  "figcaption",
  "figure",
  "footer",
  "header",
  "main",
  "mark",
  "nav",
  "section",
  "summary",
  "time",
]);

/**
 * Attributs de présentation qui portent aussi une propriété CSS, comme les
 * relève Mailpit : `bgcolor` vaut `background-color` pour une messagerie.
 */
const PRESENTATION_ATTRIBUTES: Readonly<Record<string, string>> = {
  bgcolor: "css-background-color",
  background: "css-background",
  border: "css-border",
  height: "css-height",
  padding: "css-padding",
  width: "css-width",
};

/** Extension d'une image → entrée caniemail de son format. */
const IMAGE_FORMATS: Readonly<Record<string, string>> = {
  apng: "image-apng",
  avif: "image-avif",
  bmp: "image-bmp",
  gif: "image-gif",
  hdr: "image-hdr",
  heif: "image-heif",
  ico: "image-ico",
  jpeg: "image-jpg",
  jpg: "image-jpg",
  mp4: "image-mp4",
  png: "image-png",
  svg: "image-svg",
  tif: "image-tiff",
  tiff: "image-tiff",
  webp: "image-webp",
};

/** Unités de longueur relevées par caniemail. */
const UNITS = new Set([
  "ch",
  "cm",
  "em",
  "ex",
  "in",
  "mm",
  "pc",
  "pt",
  "px",
  "rem",
  "vh",
  "vmax",
  "vmin",
  "vw",
]);

/** Fonctions CSS qui ont leur entrée. */
const CSS_FUNCTIONS: Readonly<Record<string, string>> = {
  calc: "css-unit-calc",
  clamp: "css-function-clamp",
  "conic-gradient": "css-conic-gradient",
  hsl: "css-modern-color",
  hsla: "css-modern-color",
  hwb: "css-modern-color",
  lab: "css-modern-color",
  lch: "css-modern-color",
  "light-dark": "css-function-light-dark",
  "linear-gradient": "css-linear-gradient",
  max: "css-function-max",
  min: "css-function-min",
  oklab: "css-modern-color",
  oklch: "css-modern-color",
  "radial-gradient": "css-radial-gradient",
  "repeating-conic-gradient": "css-conic-gradient",
  "repeating-linear-gradient": "css-linear-gradient",
  "repeating-radial-gradient": "css-radial-gradient",
  rgb: "css-rgb",
  rgba: "css-rgba",
  var: "css-variables",
};

/** Requêtes média qui ont leur entrée. */
const MEDIA_FEATURES: readonly (readonly [RegExp, string])[] = [
  [/prefers-color-scheme/, "css-at-media-prefers-color-scheme"],
  [/prefers-reduced-motion/, "css-at-media-prefers-reduced-motion"],
  [/orientation/, "css-at-media-orientation"],
  [/\bhover\b/, "css-at-media-hover"],
  [/device-pixel-ratio|resolution/, "css-at-media-device-pixel-ratio"],
];

/** Une fonction employée, et le premier passage qui l'emploie. */
class Usage {
  constructor(
    readonly slug: string,
    readonly excerpt: string,
  ) {}
}

/** Le relevé d'un courriel : fonctions employées, défauts déjà constatés. */
class Scan {
  readonly usages = new Map<string, Usage>();
  readonly unknown = new Map<string, string>();
  readonly verdicts: IEmailCheckVerdict[] = [];
  /** Entrées dont un verdict dédié porte déjà le défaut. */
  readonly covered = new Set<string>();
  readonly support: IEmailClientSupport;
  readonly #supported: Set<string>;

  constructor(support: IEmailClientSupport) {
    this.support = support;
    this.#supported = new Set(support.supported);
  }

  /** Note une entrée employée, si les données la connaissent. */
  use(slug: string, excerpt: string): void {
    if (!this.has(slug) || this.usages.has(slug)) return;
    this.usages.set(slug, new Usage(slug, excerpt));
  }

  has(slug: string): boolean {
    return (
      Object.hasOwn(this.support.ignored, slug) || this.#supported.has(slug)
    );
  }

  /** Les messageries qui ignorent une entrée ; vide si aucune. */
  ignoredBy(slug: string): string[] {
    const mask = this.support.ignored[slug]?.[1] ?? "";
    return this.support.clients.filter(
      (_, index) => mask.charAt(index) === "n",
    );
  }

  fault(
    code: EmailCheckCode,
    message: string,
    excerpt: string,
    feature: string | null = null,
    clients: readonly string[] = [],
  ): void {
    this.verdicts.push({
      code,
      message,
      excerpt: clip(excerpt),
      feature,
      clients,
    });
  }
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= EXCERPT_LENGTH
    ? flat
    : `${flat.slice(0, EXCERPT_LENGTH - 1)}…`;
}

/*
 * LINÉARITÉ — le contrôle lit un HTML qu'il ne maîtrise pas (`checkEmail` est
 * public) : aucune expression ne suit une classe sans borne d'un terminateur
 * OBLIGATOIRE (`[^{}]*\{`, `[^>]*>`, `[\s\S]*?-->`). Sans terminateur, chaque
 * position de départ reparcourt la fin du texte : coût quadratique, la boucle
 * d'événements bloquée des minutes sur un `<style>` sans accolade fermante.
 * On cherche le DÉBUT par une expression sans terminateur, la fin par
 * `indexOf` — et un début sans fin après lui arrête la recherche : aucun début
 * plus loin n'en aurait. Banc : `checkEmail.test.ts` « coût linéaire ».
 */

/**
 * Retire chaque passage qui va d'un début (`start`, expression GLOBALE) au
 * premier `end` qui le suit, `end` compris.
 */
function removeThrough(text: string, start: RegExp, end: string): string {
  let out = "";
  let from = 0;
  start.lastIndex = 0;
  for (let match = start.exec(text); match !== null; match = start.exec(text)) {
    const stop = text.indexOf(end, start.lastIndex);
    if (stop === -1) break;
    out += text.slice(from, match.index);
    from = stop + end.length;
    start.lastIndex = from;
  }
  return out + text.slice(from);
}

/**
 * Le passage qui suit le premier `open` (expression GLOBALE, jusqu'à son `>`)
 * et précède le `close` suivant (expression GLOBALE) ; `null` sans l'un d'eux.
 */
function elementBody(
  text: string,
  open: RegExp,
  close: RegExp,
  from: number,
): {
  readonly start: number;
  readonly head: number;
  readonly end: number;
  readonly after: number;
} | null {
  open.lastIndex = from;
  const match = open.exec(text);
  if (match === null) return null;
  const head = text.indexOf(">", open.lastIndex);
  if (head === -1) return null;
  close.lastIndex = head + 1;
  const end = close.exec(text);
  if (end === null) return null;
  return { start: match.index, head, end: end.index, after: close.lastIndex };
}

/** Entités nommées qu'un sérialiseur HTML écrit dans un attribut ou un titre. */
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  quot: '"',
  apos: "'",
  amp: "&",
  lt: "<",
  gt: ">",
  nbsp: " ",
};

/** Décode les entités qu'un attribut ou un `<title>` peut porter. */
function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|(quot|apos|amp|lt|gt|nbsp));/gi,
    (whole, dec?: string, hex?: string, name?: string) => {
      const code =
        dec !== undefined
          ? Number(dec)
          : hex !== undefined
            ? parseInt(hex, 16)
            : null;
      // Hors de l'Unicode, `fromCodePoint` lève : l'entité reste écrite.
      if (code !== null)
        return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      return NAMED_ENTITIES[name?.toLowerCase() ?? ""] ?? whole;
    },
  );
}

/** Les attributs d'une balise ouvrante : nom en minuscules → valeur décodée. */
function attributesOf(source: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [, name = "", dq, sq, bare] of source.matchAll(
    /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g,
  )) {
    const key = name.toLowerCase();
    if (!out.has(key)) out.set(key, decodeEntities(dq ?? sq ?? bare ?? ""));
  }
  return out;
}

/**
 * L'entrée caniemail d'une propriété : la sienne, sinon celle de sa famille ;
 * `null` pour une propriété prise partout ou propre à Outlook (`mso-*`) ;
 * `undefined` pour une propriété que rien ne couvre.
 */
function propertySlug(property: string, scan: Scan): string | null | undefined {
  if (UNIVERSAL_PROPERTIES.has(property) || property.startsWith("mso-")) {
    return null;
  }
  // Préfixe d'éditeur : la propriété de base décide.
  const base = property.replace(/^-(?:webkit|moz|ms|o)-/, "");
  if (base !== property) return propertySlug(base, scan);
  if (scan.has(`css-${base}`)) return `css-${base}`;
  if (/^border-.*radius$/.test(base)) return "css-border-radius";
  const logical = /^(margin|padding)-(inline|block)(-start|-end)?$/.exec(base);
  if (logical !== null) {
    return logical[3] === undefined
      ? `css-${logical[1]}-inline-block`
      : `css-${logical[1]}-${logical[2]}-start-end`;
  }
  const border = /^border-(?:inline|block)(-start|-end)?(-[a-z]+)?$/.exec(base);
  if (border !== null) {
    if (border[2] !== undefined) return "css-border-inline-block-longhand";
    return border[1] === undefined
      ? "css-border-inline-block"
      : "css-border-inline-block-individual";
  }
  if (/^(?:top|right|bottom|left)$/.test(base)) {
    return "css-left-right-top-bottom";
  }
  if (/^(?:columns|column-.+)$/.test(base)) {
    return "css-column-layout-properties";
  }
  // Famille : `border-top-color` → `border`, `background-attachment` →
  // `background`. La police n'en a pas : `font` est le RACCOURCI, et une
  // longue comme `font-style` n'a pas son support.
  if (!base.startsWith("font-")) {
    for (
      let at = base.lastIndexOf("-");
      at > 0;
      at = base.lastIndexOf("-", at - 1)
    ) {
      const family = `css-${base.slice(0, at)}`;
      if (scan.has(family)) return family;
    }
  }
  return undefined;
}

/** Relève une liste de déclarations (`a: b; c: d`). */
function scanDeclarations(declarations: string, scan: Scan): void {
  for (const declaration of declarations.split(";")) {
    const at = declaration.indexOf(":");
    if (at <= 0) continue;
    const property = declaration.slice(0, at).trim().toLowerCase();
    const value = declaration.slice(at + 1).trim();
    if (property === "" || value === "") continue;
    const excerpt = `${property}: ${value}`;
    if (property.startsWith("--")) {
      scan.use("css-variables", excerpt);
    } else {
      const slug = propertySlug(property, scan);
      if (slug === undefined) {
        if (!scan.unknown.has(property)) scan.unknown.set(property, excerpt);
      } else if (slug !== null) {
        scan.use(slug, excerpt);
      }
    }
    scanValue(property, value, excerpt, scan);
  }
}

/** Relève ce qu'une valeur emploie : unités, fonctions, mots-clés. */
function scanValue(
  property: string,
  value: string,
  excerpt: string,
  scan: Scan,
): void {
  if (/!\s*important/i.test(value)) {
    scan.use("css-important", excerpt);
    if (/\S!\s*important/i.test(value)) {
      scan.fault(
        "glued-important",
        "!important collé à sa valeur : Orange supprime la déclaration entière — écrire « valeur !important »",
        excerpt,
      );
    }
  }
  if (COLOR_FUNCTION.test(value)) {
    scan.fault(
      "non-hex-color",
      "couleur écrite par une fonction : Gmail retire toute la feuille sur la syntaxe à espaces (rgb(0 0 0 / 1)) — écrire #rrggbb",
      excerpt,
    );
  }
  // Sans les adresses ni les couleurs hexadécimales (`#1e2` n'est pas une unité).
  const plain = removeThrough(value, /url\(/gi, ")").replace(
    /#[0-9a-f]{3,8}\b/gi,
    "",
  );
  for (const [, name = ""] of plain.matchAll(/([a-z-]+)\(/gi)) {
    const slug = CSS_FUNCTIONS[name.toLowerCase()];
    if (slug !== undefined) scan.use(slug, excerpt);
  }
  for (const [, unit = ""] of plain.matchAll(
    /(?:^|[^\w.-])(?:\d+(?:\.\d*)?|\.\d+)([a-z]+|%)/gi,
  )) {
    const lower = unit.toLowerCase();
    if (lower === "%") scan.use("css-unit-percent", excerpt);
    else if (UNITS.has(lower)) scan.use(`css-unit-${lower}`, excerpt);
  }
  if (/(?:^|\s)initial\b/i.test(plain)) scan.use("css-unit-initial", excerpt);
  if (/\bsystem-ui\b/i.test(plain)) scan.use("css-sytem-ui", excerpt);
  if (property === "display") {
    const shown = plain.trim().toLowerCase();
    if (shown === "none") scan.use("css-display-none", excerpt);
    else if (/^(?:inline-)?flex\b/.test(shown))
      scan.use("css-display-flex", excerpt);
    else if (/^(?:inline-)?grid\b/.test(shown))
      scan.use("css-display-grid", excerpt);
  }
}

/** Retire les blocs d'une règle `@nom` (accolades imbriquées comprises). */
function withoutAtBlocks(css: string, name: string): string {
  const pattern = new RegExp(`@${name}\\b`, "gi");
  let out = "";
  let from = 0;
  for (
    let match = pattern.exec(css);
    match !== null;
    match = pattern.exec(css)
  ) {
    const brace = css.indexOf("{", pattern.lastIndex);
    if (brace === -1) break;
    out += css.slice(from, match.index);
    let depth = 1;
    let index = brace + 1;
    while (index < css.length && depth > 0) {
      const char = css.charAt(index);
      if (char === "{") depth++;
      else if (char === "}") depth--;
      index++;
    }
    from = index;
    pattern.lastIndex = index;
  }
  return out + css.slice(from);
}

/**
 * Les règles `sélecteur { déclarations }` d'une feuille sans préludes `@`, en
 * UN parcours : un bloc sans accolade fermante n'est pas une règle, et ce qui
 * précède une seconde `{` ouverte n'est pas son sélecteur.
 */
function rulesOf(css: string): [string, string][] {
  const rules: [string, string][] = [];
  let selectorStart = 0;
  let open = -1;
  for (let index = 0; index < css.length; index++) {
    const char = css.charCodeAt(index);
    if (char === 123 /* { */) {
      if (open !== -1) selectorStart = open + 1;
      open = index;
    } else if (char === 125 /* } */) {
      if (open !== -1) {
        rules.push([
          css.slice(selectorStart, open),
          css.slice(open + 1, index),
        ]);
      }
      open = -1;
      selectorStart = index + 1;
    }
  }
  return rules;
}

/**
 * Le HTML sans ses commentaires. Un commentaire jamais fermé court jusqu'à la
 * fin du document, comme le lit un navigateur (WHATWG HTML).
 */
function withoutHtmlComments(html: string): string {
  let out = "";
  let from = 0;
  for (
    let at = html.indexOf("<!--");
    at !== -1;
    at = html.indexOf("<!--", from)
  ) {
    out += html.slice(from, at);
    const end = html.indexOf("-->", at + 4);
    if (end === -1) return out;
    from = end + 3;
  }
  return out + html.slice(from);
}

/** Relève une feuille (`<style>`) : règles `@`, sélecteurs, déclarations. */
function scanStylesheet(raw: string, scan: Scan): void {
  let css = stripCssComments(raw);
  if (css.length !== raw.length) scan.use("css-comments", "/* … */");
  for (const [whole, name = "", prelude = ""] of css.matchAll(
    /@([a-z-]+)([^{;]*)/gi,
  )) {
    const at = name.toLowerCase();
    scan.use(`css-at-${at}`, whole.trim());
    if (at === "media") {
      for (const [pattern, slug] of MEDIA_FEATURES) {
        if (pattern.test(prelude)) scan.use(slug, whole.trim());
      }
    }
  }
  // Ce que déclarent @font-face et @keyframes ne s'applique à aucun élément.
  css = withoutAtBlocks(withoutAtBlocks(css, "font-face"), "keyframes");
  css = removeThrough(css, /@import/gi, ";");
  // Préludes des règles `@` : il reste les règles et leurs déclarations.
  css = removeThrough(css, /@[a-z-]+/gi, "{");
  for (const [selector, body] of rulesOf(css)) {
    for (const [pseudo, colons = "", name = ""] of selector.matchAll(
      /(::?)([a-z-]+)/gi,
    )) {
      const lower = name.toLowerCase();
      const element =
        colons === "::" || lower === "before" || lower === "after";
      scan.use(
        `css-pseudo-${element ? "element" : "class"}-${lower}`,
        `${selector.trim()} (${pseudo})`,
      );
    }
    scanDeclarations(body, scan);
  }
}

/** Relève une adresse : relative = ni schéma, ni ancre. */
function checkAddress(address: string, tag: string, scan: Scan): void {
  const trimmed = address.trim();
  if (trimmed.startsWith("#")) return;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return;
  scan.fault(
    "relative-link",
    "adresse relative : une messagerie n'a pas d'origine où la résoudre — construire le lien par link(\"/chemin\")",
    tag,
  );
}

/** Relève une balise ouvrante. */
function scanTag(
  name: string,
  tag: string,
  attrs: Map<string, string>,
  scan: Scan,
): void {
  if (Object.hasOwn(FORBIDDEN_ELEMENTS, name)) {
    const slug = FORBIDDEN_ELEMENTS[name] ?? null;
    // `<script>` n'a pas d'entrée : aucune messagerie ne l'exécute (titre de Mailpit).
    const title =
      slug === null
        ? "<script> element"
        : (scan.support.ignored[slug]?.[0] ?? `<${name}>`);
    scan.fault(
      "forbidden-element",
      `<${name}> : retiré ou jamais affiché par une partie des messageries — une image PNG hébergée, ou un lien`,
      tag,
      title,
      slug === null ? scan.support.clients : scan.ignoredBy(slug),
    );
    if (slug !== null) scan.covered.add(slug);
  } else if (/^h[1-6]$/.test(name)) {
    scan.use("html-h1-h6", tag);
  } else if (name === "ul" || name === "ol" || name === "dl") {
    scan.use("html-lists", tag);
  } else if (SEMANTIC_ELEMENTS.has(name)) {
    scan.use("html-semantics", tag);
  } else if (name === "input") {
    scan.use(`html-input-${(attrs.get("type") ?? "text").toLowerCase()}`, tag);
  } else if (name === "button") {
    // Sans `type`, un bouton est `submit` (HTML).
    scan.use(
      `html-button-${(attrs.get("type") ?? "submit").toLowerCase()}`,
      tag,
    );
  } else if (name === "embed") {
    scan.use("html-object", tag);
  } else if (name === "map") {
    scan.use("html-image-maps", tag);
  } else if (name === "meta") {
    if ((attrs.get("name") ?? "").toLowerCase() === "color-scheme") {
      scan.use("html-meta-color-scheme", tag);
    }
  } else {
    scan.use(`html-${name}`, tag);
  }
  for (const [attribute, value] of attrs) {
    if (attribute === "style") {
      scanDeclarations(value, scan);
      continue;
    }
    if (attribute === "sizes") scan.use("html-srcset", tag);
    else if (attribute === "commandfor")
      scan.use("html-command-attribute", tag);
    else if (attribute === "inert") scan.use("css-inert-attribute", tag);
    else if (attribute === "usemap") scan.use("html-image-maps", tag);
    else scan.use(`html-${attribute}`, tag);
    const css = PRESENTATION_ATTRIBUTES[attribute];
    if (css !== undefined) scan.use(css, tag);
  }
  if (name === "a") {
    const href = attrs.get("href");
    if (href !== undefined) {
      if (href.trim().startsWith("#")) scan.use("html-anchor-links", tag);
      else if (/^mailto:/i.test(href.trim()))
        scan.use("html-mailto-links", tag);
      checkAddress(href, tag, scan);
    }
  } else if (name === "img") {
    scanImage(tag, attrs, scan);
  } else if (name === "table") {
    if (
      (attrs.get("align") ?? "").toLowerCase() === "center" &&
      hasSideMargin(attrs.get("style") ?? "")
    ) {
      scan.fault(
        "centred-table-margin",
        "table centrée par align qui porte une marge latérale : la marge annule le centrage — margin-bottom seule",
        tag,
      );
    }
  }
}

/**
 * Une déclaration en ligne pose-t-elle une marge latérale qui déplace la
 * table ? `0` et `auto` laissent le centrage intact ; toute autre valeur à
 * gauche ou à droite l'annule.
 */
function hasSideMargin(style: string): boolean {
  const moves = (value: string | undefined): boolean =>
    value !== undefined && !/^(?:0(?:[a-z%]+)?|auto)$/i.test(value);
  for (const declaration of style.split(";")) {
    const at = declaration.indexOf(":");
    if (at <= 0) continue;
    const property = declaration.slice(0, at).trim().toLowerCase();
    const value = declaration
      .slice(at + 1)
      .replace(/!\s*important/i, "")
      .trim();
    if (property === "margin-left" || property === "margin-right") {
      if (moves(value)) return true;
    } else if (property === "margin") {
      const [top, right = top, , left = right] = value.split(/\s+/);
      if (moves(right) || moves(left)) return true;
    }
  }
  return false;
}

function scanImage(tag: string, attrs: Map<string, string>, scan: Scan): void {
  const src = (attrs.get("src") ?? "").trim();
  if (/^data:image\//i.test(src)) {
    scan.use("image-base64", tag);
    scan.fault(
      "embedded-image",
      "image en base64 dans le HTML : bloquée par Gmail et Outlook, et elle alourdit le message — une image hébergée ou une pièce liée (cid:)",
      tag,
    );
  } else if (src !== "") {
    const extension = /\.([a-z0-9]+)(?:[?#].*)?$/i
      .exec(src)?.[1]
      ?.toLowerCase();
    const slug = extension === undefined ? undefined : IMAGE_FORMATS[extension];
    if (slug !== undefined) scan.use(slug, tag);
    checkAddress(src, tag, scan);
  }
  const missing = ["alt", "width", "height"].filter((name) => !attrs.has(name));
  if (missing.length > 0) {
    scan.fault(
      "image-attributes",
      `image sans ${missing.join(", ")} : sans alt elle disparaît quand les images sont bloquées, sans dimensions la mise en page saute à leur chargement`,
      tag,
    );
  }
}

/**
 * Contrôle un courriel HORS LIGNE contre ce que les messageries prennent en
 * charge (données caniemail.com, 48 plateformes, comme le contrôle HTML de
 * Mailpit) et contre les règles qui font qu'un courriel s'affiche : couleurs
 * en hexadécimal, `<style>` sous 16 Ko, images hébergées et décrites, liens
 * absolus, partie texte présente.
 *
 * Les propriétés se lisent dans la CSS RENDUE — styles recopiés en ligne
 * compris —, jamais dans une liste écrite à la main ; une propriété que les
 * données ne couvrent pas est signalée (`unknown-property`), pas ignorée.
 * PUR : ne lève rien, ne lit aucun fichier.
 *
 * @param message - le courriel composé : sujet, texte, HTML.
 * @param options - dégradations acceptées, données de support.
 * @returns les défauts, dans l'ordre où ils se lisent ; vide = rien à redire.
 */
export function checkEmail(
  message: IComposedMessage,
  options: IEmailCheckOptions = {},
): IEmailCheckVerdict[] {
  const support = options.support ?? EMAIL_CLIENT_SUPPORT;
  const degradations = options.degradations ?? EMAIL_DEGRADATIONS;
  const scan = new Scan(support);
  const { subject, text, html } = message;
  if (html !== undefined) {
    if (text === undefined || text.trim() === "") {
      scan.fault(
        "missing-text",
        "HTML sans partie texte : les messageries en texte seul n'affichent rien, et les filtres l'écartent (RFC 2046)",
        "",
      );
    }
    scanHtml(html, subject, scan);
  }
  const verdicts: IEmailCheckVerdict[] = [];
  for (const usage of scan.usages.values()) {
    const title = support.ignored[usage.slug]?.[0];
    if (title === undefined || scan.covered.has(usage.slug)) continue;
    const clients = scan.ignoredBy(usage.slug);
    verdicts.push({
      code: "unsupported-feature",
      message: `${title} : ignoré par ${clients.length} messagerie(s) sur ${support.clients.length} — à retirer, ou à déclarer comme dégradation acceptée`,
      excerpt: clip(usage.excerpt),
      feature: title,
      clients,
    });
  }
  for (const [property, excerpt] of scan.unknown) {
    verdicts.push({
      code: "unknown-property",
      message: `propriété « ${property} » inconnue des données de support : l'éprouver dans Mailpit, puis la déclarer comme dégradation acceptée`,
      excerpt: clip(excerpt),
      feature: property,
      clients: [],
    });
  }
  return [...scan.verdicts, ...verdicts].filter(
    (verdict) =>
      verdict.feature === null || !Object.hasOwn(degradations, verdict.feature),
  );
}

const TAG_OPEN = /<([a-zA-Z][a-zA-Z0-9-]*)/g;
const STYLE_OPEN = /<style\b/gi;
const STYLE_CLOSE = /<\/style\s*>/gi;
const TITLE_OPEN = /<title\b/gi;
const TITLE_CLOSE = /<\/title\s*>/gi;

/** Relève le HTML : balises, feuilles, tailles, titre. */
function scanHtml(html: string, subject: string | undefined, scan: Scan): void {
  if (/<!doctype\s+html\s*>/i.test(html))
    scan.use("html-doctype", "<!doctype html>");
  if (html.includes("<!--")) scan.use("html-comments", "<!-- … -->");
  // Le contenu des commentaires (conditionnels d'Outlook compris) ne s'affiche
  // que dans le client qu'il vise : il n'est pas relevé, comme chez Mailpit.
  const visible = withoutHtmlComments(html);
  // Le contenu des `<style>` part à la feuille ; la balise reste au balisage.
  const styles: string[] = [];
  let markup = "";
  let from = 0;
  for (
    let block = elementBody(visible, STYLE_OPEN, STYLE_CLOSE, 0);
    block !== null;
    block = elementBody(visible, STYLE_OPEN, STYLE_CLOSE, from)
  ) {
    styles.push(visible.slice(block.head + 1, block.end));
    markup += `${visible.slice(from, block.head + 1)}</style>`;
    from = block.after;
  }
  markup += visible.slice(from);
  TAG_OPEN.lastIndex = 0;
  for (
    let match = TAG_OPEN.exec(markup);
    match !== null;
    match = TAG_OPEN.exec(markup)
  ) {
    const close = markup.indexOf(">", TAG_OPEN.lastIndex);
    if (close === -1) break;
    scanTag(
      (match[1] ?? "").toLowerCase(),
      markup.slice(match.index, close + 1),
      attributesOf(markup.slice(TAG_OPEN.lastIndex, close)),
      scan,
    );
    TAG_OPEN.lastIndex = close + 1;
  }
  for (const block of styles) scanStylesheet(block, scan);
  const styleBytes = styles.reduce(
    (sum, block) => sum + Buffer.byteLength(block),
    0,
  );
  if (styleBytes >= EMAIL_STYLE_LIMIT_BYTES) {
    scan.fault(
      "style-too-large",
      `<style> de ${Math.ceil(styleBytes / 1024)} Ko : Gmail sur ordinateur jette un <style> de 16 Ko ou plus`,
      "<style>",
    );
  }
  const htmlBytes = Buffer.byteLength(html);
  if (htmlBytes >= EMAIL_MESSAGE_LIMIT_BYTES) {
    scan.fault(
      "message-too-large",
      `HTML de ${Math.ceil(htmlBytes / 1024)} Ko : Gmail tronque un message de 102 Ko ou plus`,
      "<html>",
    );
  }
  const block = elementBody(visible, TITLE_OPEN, TITLE_CLOSE, 0);
  const title =
    block === null ? undefined : visible.slice(block.head + 1, block.end);
  if (title !== undefined && subject !== undefined) {
    const shown = decodeEntities(title).replace(/\s+/g, " ").trim();
    if (shown !== subject.replace(/\s+/g, " ").trim()) {
      scan.fault(
        "title-mismatch",
        "le <title> du HTML diffère du sujet : certaines messageries l'affichent à sa place",
        `<title>${shown}</title>`,
      );
    }
  }
}
