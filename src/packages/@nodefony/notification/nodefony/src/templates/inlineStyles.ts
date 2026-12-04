import type { Options } from "@css-inline/css-inline";
import { NotificationError } from "../errors/NotificationError";

/**
 * Réglages de l'inlining, choisis pour ce que lisent les messageries :
 * - `keepStyleTags` + `removeInlinedSelectors` : le `<style>` reste À SA PLACE
 *   (après `<meta charset>`, dans les 1 024 premiers octets) et ne garde que ce
 *   qui ne s'écrit pas en ligne ;
 * - `keepAtRules` : thème sombre (`prefers-color-scheme`) et écran étroit
 *   restent dans `<style>`, pour Apple Mail et Outlook récent — Gmail ignore
 *   `<style>` pour un compte non Google, il lit les styles en ligne ;
 * - `removeUnusedAtRules` : une règle d'at-rule qui ne vise rien ne voyage pas ;
 * - `resolveCssVariables` : `var(--x)` remplacé par sa valeur, que Gmail et
 *   Outlook ne savent pas lire ;
 * - `keepClasses` : les at-rules gardées visent ces classes ;
 * - `loadRemoteStylesheets: false` : jamais de requête réseau pendant un rendu.
 */
const OPTIONS: Options = {
  keepStyleTags: true,
  removeInlinedSelectors: true,
  keepAtRules: true,
  removeUnusedAtRules: true,
  resolveCssVariables: true,
  keepClasses: true,
  minifyCss: true,
  loadRemoteStylesheets: false,
};

type Inliner = (html: string, options: Options) => Promise<string>;

let inliner: Promise<Inliner> | null = null;

/** Charge le moteur au premier courriel HTML : une app qui n'en compose pas ne le paie pas. */
function loadInliner(): Promise<Inliner> {
  inliner ??= import("@css-inline/css-inline").then(
    (engine) => engine.inlineAsync,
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
 * Une balise telle que le sérialiseur l’écrit (valeurs toujours entre `"`,
 * aucune espace avant `>` : motif sans retour arrière quadratique), un `<style>` ou un
 * commentaire — ces deux derniers rendus tels quels : CSS et tables
 * conditionnelles d'Outlook ne sont pas des attributs.
 */
const MARKUP =
  /<style\b[^>]*>[\s\S]*?<\/style>|<!--[\s\S]*?-->|<[a-zA-Z][^\s/>]*(?:\s+[^\s"'>/=]+(?:="[^"]*")?)*>/g;
const ATTRIBUTE_VALUE = /="([^"]*)"/g;

/**
 * Échappe `<` et `>` dans les valeurs d'attribut. Le sérialiseur du moteur
 * les laisse en clair (`aria-label="<script>…"`) : valide et inerte, mais la
 * sérialisation WHATWG les échappe désormais contre les XSS par mutation — et
 * c'est ce que rendait Eta avant l'inlining.
 */
function escapeAttributeBrackets(html: string): string {
  return html.replace(MARKUP, (markup) =>
    markup.charCodeAt(1) === 33 /* ! */ || markup.startsWith("<style")
      ? markup
      : markup.replace(ATTRIBUTE_VALUE, (whole, value: string) =>
          value.includes("<") || value.includes(">")
            ? `="${value.replaceAll("<", "&lt;").replaceAll(">", "&gt;")}"`
            : whole,
        ),
  );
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
  const inline = await loadInliner();
  return escapeAttributeBrackets(await inline(html, OPTIONS));
}
