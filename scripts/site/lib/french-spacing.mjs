/**
 * Espaces insécables de la typographie française, posées au RENDU : l'auteur
 * écrit des espaces ordinaires, et un deux-points ne se retrouve jamais seul en
 * début de ligne.
 *
 * @usage importé par `build-docs-site.mjs` ; ne se lance pas seul.
 */

/** Espace avant une ponctuation haute, un guillemet fermant ou un pour cent. */
const BEFORE = / (?=(?:[:;!?]+|[»%])(?![\w:/]))/g;

/** Espace après un guillemet ouvrant. */
const AFTER = /« /g;

/**
 * Pose les espaces insécables d'un texte français.
 *
 * @param {string} text - texte brut, sans balise.
 * @returns {string} le même texte, dont ces espaces ne se coupent plus.
 */
export function frenchSpacing(text) {
  return text.replace(BEFORE, "\xa0").replace(AFTER, "«\xa0");
}

/**
 * Greffon markdown-it : la règle, sur le texte des pages rendues avec
 * "env.lang" à "fr". Le code n'est jamais touché : il a ses propres jetons.
 *
 * À greffer AVANT celui des images, qui lit la description et la légende.
 *
 * @param {import("markdown-it").default} md - le moteur à étendre.
 */
export function frenchSpacingPlugin(md) {
  md.core.ruler.push("nodefony_french_spacing", (state) => {
    if (state.env?.lang !== "fr") return;
    for (const block of state.tokens) {
      for (const token of block.children ?? []) {
        if (token.type === "text") token.content = frenchSpacing(token.content);
        else if (token.type === "image") {
          token.content = frenchSpacing(token.content);
          const title = token.attrGet("title");
          if (title) token.attrSet("title", frenchSpacing(title));
        }
      }
    }
  });
}
