import type { CssInliner, InlineOptions } from "@css-inline/css-inline";
import { NotificationError } from "../errors/NotificationError";

/**
 * Réglages de l'inlining, choisis pour ce que lisent les messageries :
 * - `keepUninlinedCss: "all"` : le `<style>` reste À SA PLACE (après
 *   `<meta charset>`, dans les 1 024 premiers octets) et garde tout ce qui ne
 *   s'écrit pas en ligne : thème sombre (`prefers-color-scheme`) et écran
 *   étroit, pour Apple Mail et Outlook récent — Gmail ignore `<style>` pour un
 *   compte non Google, il lit les styles en ligne. `"used"` serait plus léger,
 *   mais retirerait SANS LE DIRE une règle qui vise ce que la messagerie pose
 *   elle-même à la réception (`[data-ogsc]`, thème sombre d'Outlook) ;
 * - `resolveCssVariables` : `var(--x)` remplacé par sa valeur, que Gmail et
 *   Outlook ne savent pas lire ;
 * - `keepClasses` : les at-rules gardées visent ces classes ;
 * - `cssToAttributes` : fond, largeur et alignement répétés en attributs HTML
 *   (`bgcolor`, `width`, `valign`), que lit le moteur Word d'Outlook classique ;
 * - `linkTags` n'est pas posé : son défaut `keep` laisse une `<link>` telle
 *   quelle — jamais de requête réseau pendant un rendu.
 */
const OPTIONS: InlineOptions = {
  keepUninlinedCss: "all",
  resolveCssVariables: true,
  keepClasses: true,
  minifyCss: true,
  cssToAttributes: true,
};

let inliner: Promise<CssInliner> | null = null;

/**
 * Charge le moteur au premier courriel HTML : une app qui n'en compose pas ne
 * le paie pas. Un seul `CssInliner`, qui garde ses options d'un courriel à
 * l'autre au lieu de les relire à chaque appel.
 */
function loadInliner(): Promise<CssInliner> {
  inliner ??= import("@css-inline/css-inline").then(
    (engine) => new engine.CssInliner(OPTIONS),
    (error: unknown) => {
      inliner = null;
      throw new NotificationError(
        `le moteur d'inlining CSS (@css-inline/css-inline) ne se charge pas sur ${process.platform}-${process.arch} : ${error instanceof Error ? error.message : String(error)}`,
        "NOTIFICATION_INLINER_UNAVAILABLE",
        { platform: process.platform, arch: process.arch },
      );
    },
  );
  return inliner;
}

/**
 * Éléments à texte brut : le sérialiseur WHATWG écrit leur contenu SANS
 * l'échapper (HTML § « Serializing HTML fragments »). Un `<` y est du CSS, du
 * script ou du texte, jamais une balise — il ne se touche pas.
 */
const RAW_TEXT_ELEMENTS = [
  "style",
  "script",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "noscript",
] as const;

/**
 * Un élément à texte brut entier, un commentaire, ou une balise ouvrante —
 * seule la dernière (groupe 1) voit ses attributs échappés. Écrit pour
 * TOUTE forme que l'HTML accepte, pas seulement celle que le sérialiseur
 * produit aujourd'hui : casse indifférente, balise fermante à espaces ou
 * attributs (`</style >`), commentaire fermé par `--!>` ou vide (`<!-->`,
 * `<!--->`). Une alternative par élément plutôt qu'une référence arrière
 * (`\1`), proscrite contre le ReDoS ; aucune n'a de retour arrière
 * quadratique : chaque contenu s'arrête à sa première fermeture.
 */
const MARKUP = new RegExp(
  [
    ...RAW_TEXT_ELEMENTS.map(
      (name) => `<${name}\\b[^>]*>[\\s\\S]*?<\\/${name}(?:[\\s/][^>]*)?>`,
    ),
    "<!--(?:>|->|[\\s\\S]*?--!?>)",
    `(<[a-z][^\\s/>]*(?:\\s+[^\\s"'>/=]+(?:="[^"]*")?)*>)`,
  ].join("|"),
  "gi",
);
const ATTRIBUTE_VALUE = /="([^"]*)"/g;

/**
 * Échappe `<` et `>` dans les valeurs d'attribut. Le sérialiseur du moteur
 * les laisse en clair (`aria-label="<script>…"`) : valide et inerte, mais la
 * sérialisation WHATWG les échappe désormais contre les XSS par mutation — et
 * c'est ce que rendait Eta avant l'inlining. Le contenu des éléments à texte
 * brut et des commentaires (CSS, tables conditionnelles d'Outlook) est rendu
 * tel quel.
 *
 * @internal exporté pour ses tests seuls.
 * @param html - document sérialisé
 * @returns le document, valeurs d'attribut échappées
 */
export function escapeAttributeBrackets(html: string): string {
  return html.replace(MARKUP, (markup, tag: string | undefined) =>
    tag === undefined
      ? markup
      : tag.replace(ATTRIBUTE_VALUE, (whole, value: string) =>
          value.includes("<") || value.includes(">")
            ? `="${value.replaceAll("<", "&lt;").replaceAll(">", "&gt;")}"`
            : whole,
        ),
  );
}

/**
 * Retire les commentaires d'une feuille. Le moteur d'inlining les laisse dans
 * le `<style>` gardé (thème sombre, écran étroit) : ils partiraient chez le
 * destinataire, alourdiraient le message, et GMX, WEB.DE et Orange les lisent
 * mal (caniemail « CSS comments »). Une chaîne entre guillemets est recopiée
 * telle quelle : `content: "/*"` n'ouvre pas de commentaire.
 *
 * @param css - feuille telle qu'écrite par l'application
 * @returns la feuille sans commentaires
 */
export function stripCssComments(css: string): string {
  if (!css.includes("/*")) return css;
  let out = "";
  let from = 0;
  let index = 0;
  while (index < css.length) {
    const char = css.charAt(index);
    if (char === '"' || char === "'") {
      const close = css.indexOf(char, index + 1);
      index = close < 0 ? css.length : close + 1;
    } else if (char === "/" && css.charAt(index + 1) === "*") {
      const close = css.indexOf("*/", index + 2);
      out += css.slice(from, index);
      index = close < 0 ? css.length : close + 2;
      from = index;
    } else {
      index++;
    }
  }
  return out + css.slice(from);
}

/**
 * Recopie les règles des `<style>` d'un courriel dans l'attribut `style` des
 * éléments qu'elles visent : le gabarit s'écrit avec des classes et une vraie
 * feuille, le courriel part avec des styles en ligne, seuls lus par Gmail et
 * Outlook classique. Un HTML sans `<style>` est rendu tel quel, sans rien
 * charger.
 *
 * Le travail se fait dans le pool de threads de libuv (`inlineAsync`) : ~0,1 ms
 * de boucle bloquée pour un message de 18 Ko, contre ~0,85 ms en synchrone.
 *
 * @param html - document rendu par le gabarit et son layout
 * @returns le document aux styles en ligne
 * @throws NotificationError `NOTIFICATION_INLINER_UNAVAILABLE` si le moteur
 *   natif manque pour la plateforme
 */
export async function inlineStyles(html: string): Promise<string> {
  if (!html.includes("<style")) return html;
  const engine = await loadInliner();
  return escapeAttributeBrackets(await engine.inlineAsync(html));
}
