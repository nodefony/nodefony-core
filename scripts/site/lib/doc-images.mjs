/**
 * Les images d'une page de documentation : ce qu'une page a le droit d'écrire, et
 * le HTML que le site en tire.
 *
 * Une page n'écrit qu'UNE ligne Markdown, vers la grande image claire ; le nom du
 * fichier dit le reste :
 *
 * - "nom-1600.light.webp" : capture à deux thèmes. Ses trois voisines sont
 *   exigées ("nom-800.light.webp", et les deux ".dark") ;
 * - "nom-1600.webp" : capture à un seul thème, avec "nom-800.webp" ;
 * - "nom.light.svg" (avec "nom.dark.svg") ou "nom.svg" : graphique.
 *
 * Le thème se lit dans le NOM, jamais dans l'absence d'un fichier : une capture
 * sombre oubliée passerait sinon pour un choix. Tout écart est un défaut nommé —
 * le générateur s'arrête dessus, et "doc-lint" le dit avant lui.
 *
 * Tout est PUR : la lecture des fichiers et leurs adresses s'injectent.
 *
 * @usage import { inspectDocImages, docImagesPlugin } from "./lib/doc-images.mjs"
 */

/** Poids au-delà duquel une image est refusée, en octets. */
export const MAX_IMAGE_BYTES = 150 * 1024;

/** Une image Markdown, légende facultative ; un guillemet ou un crochet échappé ne ferme rien. */
const MARKDOWN_IMAGE =
  /(?<!\\)!\[((?:\\.|[^\]\\\n])*)\]\(\s*([^)\s]+)(?:\s+"((?:\\.|[^"\\\n])*)")?\s*\)/g;

/** Ce qui commence comme une image. */
const IMAGE_START = /(?<!\\)!\[[^\n]*/g;

/** "nom-1600.light.webp" → base, largeur, thème. */
const PHOTO_NAME = /^(.*\/)?([a-z0-9][a-z0-9-]*)-(\d+)(\.light|\.dark)?\.webp$/;

/** "nom.light.svg" → base, thème. */
const VECTOR_NAME = /^(.*\/)?([a-z0-9][a-z0-9-]*)(\.light|\.dark)?\.svg$/;

/**
 * Efface le contenu du code (blocs clôturés, accents graves) sans changer la
 * position d'aucun caractère : une page qui ENSEIGNE la syntaxe n'est pas punie
 * pour ses exemples.
 *
 * @param {string} markdown - corps de la page.
 * @returns {string} même longueur, code remplacé par des espaces.
 */
function blankCode(markdown) {
  const blank = (/** @type {string} */ s) => s.replace(/[^\n]/g, " ");
  return markdown
    .replace(
      /^[ \t>]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t>]*\1[^\n]*$|(?![\s\S]))/gm,
      blank,
    )
    .replace(/`[^`\n]*`/g, blank);
}

/**
 * Dimensions d'un fichier WebP, lues dans son en-tête.
 *
 * @param {Uint8Array} bytes - contenu du fichier.
 * @returns {{ width: number, height: number } | null} null si ce n'en est pas un.
 */
function webpSize(bytes) {
  if (bytes.length < 30) return null;
  const tag = (/** @type {number} */ at) =>
    String.fromCharCode(...bytes.subarray(at, at + 4));
  if (tag(0) !== "RIFF" || tag(8) !== "WEBP") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  switch (tag(12)) {
    case "VP8 ":
      return {
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      };
    case "VP8L": {
      const bits = view.getUint32(21, true);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >>> 14) & 0x3fff) + 1,
      };
    }
    case "VP8X":
      return {
        width: (view.getUint32(24, true) & 0xffffff) + 1,
        height: (view.getUint32(26, true) >>> 8) + 1,
      };
    default:
      return null;
  }
}

/**
 * Dimensions d'un SVG : "width" et "height" de sa racine, sinon son "viewBox".
 *
 * @param {string} svg - source du fichier.
 * @returns {{ width: number, height: number } | null} null si elles manquent.
 */
function svgSize(svg) {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0];
  if (root === undefined) return null;
  const side = (/** @type {string} */ name) =>
    Number(new RegExp(`\\s${name}="([\\d.]+)(?:px)?"`, "i").exec(root)?.[1]);
  const width = side("width");
  const height = side("height");
  if (width > 0 && height > 0) return { width, height };
  const box =
    /\sviewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(
      root,
    );
  if (box === null) return null;
  const size = { width: Number(box[1]), height: Number(box[2]) };
  return size.width > 0 && size.height > 0 ? size : null;
}

/** Ce qu'un SVG de documentation ne porte jamais : du code, ou une ressource d'ailleurs. */
const SVG_FOREIGN =
  /<script\b|\son\w+\s*=|(?:href|src)\s*=\s*["'](?:https?:)?\/\/|url\(\s*["']?(?:https?:)?\/\/|@import/i;

/**
 * Une image résolue : ses fichiers, relatifs à la page, et ses dimensions.
 *
 * @typedef {object} DocImageSide
 * @property {string} large - la grande, ou l'unique (SVG).
 * @property {string | null} small - la petite ; null pour un SVG.
 *
 * @typedef {object} DocImage
 * @property {number} width - largeur de la grande.
 * @property {number} height - hauteur de la grande.
 * @property {boolean} vector - graphique SVG.
 * @property {DocImageSide} light - thème clair, ou l'unique.
 * @property {DocImageSide | null} dark - null : la même image dans les deux thèmes.
 */

/**
 * Les fichiers qu'annonce le nom d'une image.
 *
 * @param {string} target - cible écrite dans la page.
 * @returns {{ vector: boolean, largeWidth: number, light: DocImageSide, dark: DocImageSide | null } | string}
 *   les fichiers attendus, ou le défaut du nom.
 */
function filesOf(target) {
  const photo = PHOTO_NAME.exec(target);
  if (photo !== null) {
    const [, dir = "", name, width, theme] = photo;
    if (theme === ".dark") return "vise la version sombre : écrire la claire";
    const large = Number(width);
    if (large % 2 !== 0) return "largeur impaire : la petite en fait la moitié";
    const side = (/** @type {string} */ t) => ({
      large: `${dir}${name}-${large}${t}.webp`,
      small: `${dir}${name}-${large / 2}${t}.webp`,
    });
    return {
      vector: false,
      largeWidth: large,
      light: side(theme ?? ""),
      dark: theme === undefined ? null : side(".dark"),
    };
  }
  const vector = VECTOR_NAME.exec(target);
  if (vector !== null) {
    const [, dir = "", name, theme] = vector;
    if (theme === ".dark") return "vise la version sombre : écrire la claire";
    const side = (/** @type {string} */ t) => ({
      large: `${dir}${name}${t}.svg`,
      small: null,
    });
    return {
      vector: true,
      largeWidth: 0,
      light: side(theme ?? ""),
      dark: theme === undefined ? null : side(".dark"),
    };
  }
  return "nom non reconnu — attendu nom-1600.light.webp, nom-1600.webp, nom.light.svg ou nom.svg";
}

/**
 * Contrôle et résout toutes les images d'une page.
 *
 * @param {string} markdown - corps de la page.
 * @param {(target: string) => Uint8Array | null} read - contenu d'un fichier
 *   désigné relativement à la page, null s'il n'existe pas.
 * @returns {{ images: Map<string, DocImage>, defects: string[] }} les images par
 *   cible telle qu'écrite, et ce qui les rend impubliables.
 */
export function inspectDocImages(markdown, read) {
  /** @type {Map<string, DocImage>} */
  const images = new Map();
  /** @type {string[]} */
  const defects = [];
  const text = blankCode(markdown);
  // Une image que la règle ne reconnaît pas disparaîtrait de la page sans un mot.
  const leftover = text.replace(MARKDOWN_IMAGE, "");
  for (const [start] of leftover.matchAll(IMAGE_START))
    defects.push(
      `image non reconnue, attendu ![description](fichier "légende") : ${start.slice(0, 120)}`,
    );
  for (const m of text.matchAll(MARKDOWN_IMAGE)) {
    const [whole, alt = "", target = ""] = m;
    const fail = (/** @type {string} */ why) =>
      defects.push(`image ${target} : ${why}`);
    if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(target)) {
      fail("adresse distante ou absolue — l'image se range à côté de la page");
      continue;
    }
    if (alt.trim() === "") fail("description vide");
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + whole.length);
    if (
      !/(?:^|\n[ \t]*\n)[ \t]*$/.test(before) ||
      !/^[ \t]*(?:$|\n[ \t]*(?:\n|$))/.test(after)
    )
      fail("à écrire seule, une ligne vide avant et après");
    if (images.has(target)) continue;

    const files = filesOf(target);
    if (typeof files === "string") {
      fail(files);
      continue;
    }
    /** @type {{ width: number, height: number } | null} */
    let reference = null;
    let sound = true;
    const check = (/** @type {string} */ file, /** @type {number} */ width) => {
      const refuse = (/** @type {string} */ why) => {
        sound = false;
        fail(`${file} ${why}`);
      };
      const bytes = read(file);
      if (bytes === null) {
        refuse("manque");
        return;
      }
      if (bytes.length > MAX_IMAGE_BYTES)
        refuse(
          `pèse ${Math.ceil(bytes.length / 1024)} Ko (${MAX_IMAGE_BYTES / 1024} au plus)`,
        );
      const source = files.vector ? new TextDecoder().decode(bytes) : "";
      if (SVG_FOREIGN.test(source))
        refuse("contient du code ou une ressource externe");
      const size = files.vector ? svgSize(source) : webpSize(bytes);
      if (size === null) {
        refuse("illisible, ou sans dimensions");
        return;
      }
      if (!files.vector && size.width !== width) {
        refuse(`fait ${size.width} px de large, pas ${width}`);
        return;
      }
      if (reference === null) {
        reference = size;
        return;
      }
      // Une petite de même proportion, à un pixel d'arrondi près.
      const expected = (reference.height * size.width) / reference.width;
      if (Math.abs(expected - size.height) > 1)
        refuse("n'a pas les proportions de la grande image claire");
    };
    for (const side of [files.light, files.dark]) {
      if (side === null) continue;
      check(side.large, files.largeWidth);
      if (side.small !== null) check(side.small, files.largeWidth / 2);
    }
    if (!sound || reference === null) continue;
    const { width, height } = /** @type {{ width: number, height: number }} */ (
      reference
    );
    images.set(target, {
      width: Math.round(width),
      height: Math.round(height),
      vector: files.vector,
      light: files.light,
      dark: files.dark,
    });
  }
  return { images, defects };
}

/**
 * Réécrit la cible des images d'une page, sans toucher au code qui en cite.
 *
 * @param {string} markdown - corps de la page.
 * @param {(target: string) => string | null} map - nouvelle cible, null pour la garder.
 * @returns {string} la page réécrite.
 */
export function rewriteImageTargets(markdown, map) {
  const text = blankCode(markdown);
  let out = "";
  let from = 0;
  for (const m of text.matchAll(MARKDOWN_IMAGE)) {
    const target = m[2] ?? "";
    const next = map(target);
    if (next === null) continue;
    const at = m.index + m[0].indexOf(target, m[0].indexOf("]("));
    out += markdown.slice(from, at) + next;
    from = at + target.length;
  }
  return out + markdown.slice(from);
}

const escapeAttribute = (/** @type {string} */ s) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/**
 * Le HTML d'une image : une figure, deux largeurs, et une image par thème que la
 * feuille de style bascule comme les schémas ("d-light", "d-dark").
 *
 * Toutes sont en chargement différé : celle du thème masqué n'est ainsi jamais
 * téléchargée. La grande s'ouvre d'un clic — une capture réduite à la colonne
 * n'est pas toujours lisible.
 *
 * @param {DocImage} image - image résolue ; ses fichiers sont des adresses.
 * @param {string} alt - description, lue par une synthèse vocale.
 * @param {string} caption - légende affichée, vide s'il n'y en a pas.
 * @returns {string} la figure.
 */
export function renderDocImage(image, alt, caption) {
  // Affichée à la moitié de la grande : nette sur un écran dense, et la petite
  // suffit à un écran ordinaire.
  const shown = image.vector ? image.width : image.width / 2;
  const height = image.vector ? image.height : Math.round(image.height / 2);
  const side = (/** @type {DocImageSide} */ s, /** @type {string} */ cls) => {
    const srcset =
      s.small === null
        ? ""
        : ` srcset="${escapeAttribute(s.small)} ${shown}w, ${escapeAttribute(s.large)} ${image.width}w" sizes="(max-width: ${shown}px) 100vw, ${shown}px"`;
    return (
      `<a class="shot-zoom${cls}" href="${escapeAttribute(s.large)}"><img src="${escapeAttribute(s.small ?? s.large)}"${srcset} ` +
      `width="${shown}" height="${height}" loading="lazy" decoding="async" alt="${escapeAttribute(alt)}"></a>`
    );
  };
  return (
    '<figure class="shot">' +
    (image.dark === null
      ? side(image.light, "")
      : side(image.light, " d-light") + side(image.dark, " d-dark")) +
    (caption === ""
      ? ""
      : `<figcaption>${escapeAttribute(caption)}</figcaption>`) +
    "</figure>\n"
  );
}

/** Style des figures — la bascule de thème appartient à la feuille du site. */
export const DOC_IMAGE_CSS = `
.shot { margin:1.5rem 0; }
.shot img { display:block; max-width:100%; height:auto; margin:0 auto; border-radius:10px;
  border:1px solid var(--line); }
.shot-zoom:focus-visible { outline:2px solid var(--accent); outline-offset:3px; }
.shot figcaption { margin-top:.5rem; color:var(--dim); font-size:.875rem; text-align:center; }
`;

/**
 * Greffon markdown-it : une image seule dans son paragraphe devient une figure.
 *
 * Les images résolues se donnent à chaque rendu, par "env.docImages" (adresse →
 * image). Une adresse inconnue garde le rendu ordinaire.
 *
 * @param {import("markdown-it").default} md - le moteur à étendre.
 */
export function docImagesPlugin(md) {
  md.core.ruler.push("nodefony_doc_images", (state) => {
    /** @type {Map<string, DocImage> | undefined} */
    const images = state.env?.docImages;
    if (images === undefined || images.size === 0) return;
    const { tokens } = state;
    for (let i = 1; i < tokens.length - 1; i++) {
      const children = tokens[i]?.children;
      if (tokens[i]?.type !== "inline" || children?.length !== 1) continue;
      if (tokens[i - 1]?.type !== "paragraph_open") continue;
      const token = children[0];
      if (token?.type !== "image") continue;
      const image = images.get(token.attrGet("src") ?? "");
      if (image === undefined) continue;
      const figure = new state.Token("html_block", "", 0);
      figure.content = renderDocImage(
        image,
        token.content,
        token.attrGet("title") ?? "",
      );
      tokens.splice(i - 1, 3, figure);
    }
  });
}
