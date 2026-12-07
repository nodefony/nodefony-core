import type { NotificationError } from "../errors/NotificationError";
import { escapeHtml } from "../html/escapeHtml";
import type { IEmailCheckVerdict } from "../templates/checkEmail";
import type {
  ITemplatePreview,
  ITemplateSummary,
} from "../templates/TemplateComposer";

/** Chemin de l'aperçu des gabarits (convention `/nodefony/*` des outils du framework). */
export const PREVIEW_PATH = "/nodefony/notification/preview";

/** Thème imposé au rendu HTML : `auto` suit celui du système. */
export type PreviewTheme = "auto" | "light" | "dark";

const THEMES: readonly PreviewTheme[] = ["auto", "light", "dark"];

const THEME_LABELS: Record<PreviewTheme, string> = {
  auto: "Système",
  light: "Clair",
  dark: "Sombre",
};

/**
 * Politique de sécurité des pages d'aperçu, posée par la réponse (elle prime
 * sur celle de l'application). Aucun script, ni de la page ni du gabarit ;
 * styles en ligne permis, car le courriel n'est QUE styles en ligne, et le
 * document du cadre (`srcdoc`) hérite de cette politique ; images distantes
 * permises, comme dans une messagerie.
 */
export const PREVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src http: https: data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/**
 * Lit `?theme=` : une valeur inconnue retombe sur `auto`.
 *
 * @param value - valeur brute du paramètre.
 * @returns le thème.
 */
export function readPreviewTheme(value: unknown): PreviewTheme {
  return THEMES.find((theme) => theme === value) ?? "auto";
}

/** Adresse de l'aperçu d'un gabarit, avec langue et thème facultatifs. */
export function previewUrl(
  ref: string,
  locale?: string,
  theme: PreviewTheme = "auto",
): string {
  const params = new URLSearchParams();
  if (locale !== undefined) params.set("locale", locale);
  if (theme !== "auto") params.set("theme", theme);
  const query = params.toString();
  return `${PREVIEW_PATH}/${encodeURIComponent(ref)}${query === "" ? "" : `?${query}`}`;
}

/**
 * Feuille commune : couleurs SYSTÈME (`Canvas`, `CanvasText`), qui suivent
 * `color-scheme` — et le cadre du courriel hérite de `color-scheme`, ce qui
 * fait répondre `prefers-color-scheme` du gabarit au thème choisi.
 */
const STYLE = `:root{color-scheme:light dark;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
:root[data-theme=light]{color-scheme:light}
:root[data-theme=dark]{color-scheme:dark}
body{margin:0;background:Canvas;color:CanvasText}
header{display:flex;flex-wrap:wrap;align-items:baseline;gap:.5rem 1.5rem;padding:1rem 1.5rem;border-bottom:1px solid color-mix(in srgb,CanvasText 15%,transparent)}
header h1{margin:0;font-size:1.125rem}
main{padding:1.5rem;display:grid;gap:1.5rem}
a{color:LinkText}
h2{margin:0 0 .5rem;font-size:.8125rem;text-transform:uppercase;letter-spacing:.04em;color:color-mix(in srgb,CanvasText 65%,transparent)}
.muted{color:color-mix(in srgb,CanvasText 65%,transparent);font-size:.875rem}
.subject{font-size:1.25rem;font-weight:600;margin:0}
form{display:flex;flex-wrap:wrap;align-items:end;gap:.75rem}
label{display:grid;gap:.25rem;font-size:.875rem}
select,button{font:inherit;padding:.375rem .625rem;border-radius:6px}
:focus-visible{outline:2px solid Highlight;outline-offset:2px}
.panes{display:grid;grid-template-columns:minmax(0,680px) minmax(0,1fr);gap:1.5rem;align-items:start}
@media (max-width:1100px){.panes{grid-template-columns:minmax(0,1fr)}}
iframe{display:block;width:100%;height:80vh;border:1px solid color-mix(in srgb,CanvasText 15%,transparent);border-radius:6px}
pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.error{padding:1rem 1.25rem;border-left:4px solid #c62828;background:color-mix(in srgb,#c62828 8%,transparent)}
.error h2{color:inherit}
.check{padding:.75rem 1.25rem;border-left:4px solid}
.check.ok{border-color:#2e7d32;background:color-mix(in srgb,#2e7d32 8%,transparent)}
.check.ko{border-color:#b26a00;background:color-mix(in srgb,#b26a00 10%,transparent)}
.check h2{color:inherit}
.check p{margin:0}
.check ul{gap:.5rem;margin-bottom:.5rem}
ul{margin:0;padding:0;list-style:none;display:grid;gap:.75rem}
li{display:flex;flex-wrap:wrap;gap:.25rem .75rem;align-items:baseline}
code{font:13px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}`;

function documentOf(
  title: string,
  appName: string,
  theme: PreviewTheme,
  body: string,
): string {
  const scheme = theme === "auto" ? "" : ` data-theme="${theme}"`;
  return (
    `<!doctype html><html lang="fr"${scheme}><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="robots" content="noindex">` +
    `<title>${escapeHtml(title)} — ${escapeHtml(appName)}</title>` +
    `<style>${STYLE}</style></head><body>${body}</body></html>`
  );
}

function headerOf(title: string, appName: string, back: boolean): string {
  return (
    `<header><h1>${escapeHtml(title)}</h1>` +
    `<span class="muted">${escapeHtml(appName)} · aperçu des courriels, développement seulement</span>` +
    (back ? `<a href="${PREVIEW_PATH}">Tous les gabarits</a>` : "") +
    `</header>`
  );
}

/** Bloc d'erreur : code machine, message (ligne fautive d'Eta comprise), fichier. */
function errorBlock(error: NotificationError): string {
  const file = error.context?.file;
  return (
    `<section class="error" role="alert"><h2>${escapeHtml(error.code)}</h2>` +
    `<pre>${escapeHtml(error.message)}</pre>` +
    (typeof file === "string"
      ? `<p class="muted">Fichier : <code>${escapeHtml(file)}</code></p>`
      : "") +
    `</section>`
  );
}

/** Données de la liste des gabarits. */
export interface IPreviewIndexView {
  readonly templates: readonly ITemplateSummary[];
  readonly appName: string;
}

/**
 * Rend la liste des gabarits : un lien par gabarit et par langue, et l'erreur
 * de ceux qui ne se chargent pas.
 *
 * @returns le document HTML complet.
 */
export function renderPreviewIndex(view: IPreviewIndexView): string {
  const items = view.templates.map((template) => {
    const ref = escapeHtml(template.ref);
    if (template.error !== null) {
      return `<li><code>${ref}</code> <span class="muted">${escapeHtml(template.error.code)}</span> <a href="${escapeHtml(previewUrl(template.ref))}">voir l’erreur</a></li>`;
    }
    const locales = template.locales
      .map(
        (locale) =>
          `<a href="${escapeHtml(previewUrl(template.ref, locale))}" hreflang="${escapeHtml(locale)}">${escapeHtml(locale)}</a>`,
      )
      .join(" ");
    return `<li><a href="${escapeHtml(previewUrl(template.ref))}"><code>${ref}</code></a> <span class="muted">${locales}</span></li>`;
  });
  const body =
    items.length === 0
      ? `<p>Aucun gabarit trouvé. Un gabarit se range dans <code>nodefony/notifications/&lt;nom&gt;/&lt;langue&gt;.{subject,text,html}.eta</code>.</p>`
      : `<ul>${items.join("")}</ul>`;
  return documentOf(
    "Gabarits de courriel",
    view.appName,
    "auto",
    `${headerOf("Gabarits de courriel", view.appName, false)}<main>${body}</main>`,
  );
}

/** Données de l'aperçu d'un gabarit. */
export interface IPreviewPageView {
  readonly preview: ITemplatePreview;
  readonly theme: PreviewTheme;
  readonly appName: string;
  /** Défauts du courriel rendu (`checkEmail`) ; `null` si rien n'a été rendu. */
  readonly verdicts: readonly IEmailCheckVerdict[] | null;
}

/**
 * Bandeau du contrôle hors ligne : rien à redire, ou chaque défaut avec son
 * code, sa conséquence et le passage fautif. Couleurs du système, comme le
 * reste de la page : lisible en clair comme en sombre.
 */
function checkBlock(verdicts: readonly IEmailCheckVerdict[]): string {
  if (verdicts.length === 0) {
    return (
      `<section class="check ok" role="status"><h2>Contrôle hors ligne</h2>` +
      `<p>Rien à redire : 48 messageries, couleurs, tailles, images, liens.</p></section>`
    );
  }
  const items = verdicts
    .map(
      (verdict) =>
        `<li><code>${escapeHtml(verdict.code)}</code> <span>${escapeHtml(verdict.message)}</span>` +
        (verdict.excerpt === ""
          ? ""
          : ` <code class="muted">${escapeHtml(verdict.excerpt)}</code>`) +
        `</li>`,
    )
    .join("");
  return (
    `<section class="check ko" role="status"><h2>Contrôle hors ligne — ${verdicts.length} défaut(s)</h2>` +
    `<ul>${items}</ul>` +
    `<p class="muted">Une fonction ignorée sans conséquence se déclare dans <code>notification.check.degradations</code>. Même contrôle : <code>nodefony notification:check</code>.</p></section>`
  );
}

function controls(preview: ITemplatePreview, theme: PreviewTheme): string {
  const locales = preview.locales
    .map(
      (locale) =>
        `<option value="${escapeHtml(locale)}"${locale === preview.locale ? " selected" : ""}>${escapeHtml(locale)}</option>`,
    )
    .join("");
  const themes = THEMES.map(
    (value) =>
      `<option value="${value}"${value === theme ? " selected" : ""}>${THEME_LABELS[value]}</option>`,
  ).join("");
  return (
    `<form method="get"><label>Langue<select name="locale">${locales}</select></label>` +
    `<label>Thème<select name="theme">${themes}</select></label>` +
    `<button type="submit">Afficher</button></form>`
  );
}

function dataBlock(preview: ITemplatePreview): string {
  if (preview.dataFile === null) {
    return `<p class="muted">Données : aucun <code>preview.json</code> à côté du gabarit — objet vide, une variable absente lève une erreur.</p>`;
  }
  return (
    `<details><summary class="muted">Données : <code>${escapeHtml(preview.dataFile)}</code></summary>` +
    `<pre>${escapeHtml(JSON.stringify(preview.data, null, 2))}</pre></details>`
  );
}

/**
 * Rend l'aperçu d'un gabarit : sujet, HTML dans un cadre isolé (`sandbox`,
 * aucun script), version texte à côté ; ou l'erreur de composition.
 *
 * @returns le document HTML complet.
 */
export function renderPreviewPage(view: IPreviewPageView): string {
  const { preview, theme } = view;
  const title = `${preview.ref} (${preview.locale})`;
  let content: string;
  if (preview.message === null) {
    content = preview.error === null ? "" : errorBlock(preview.error);
  } else {
    const { subject, text, html } = preview.message;
    content =
      (view.verdicts === null ? "" : checkBlock(view.verdicts)) +
      `<section><h2>Sujet</h2><p class="subject">${subject === undefined ? `<span class="muted">aucun sujet</span>` : escapeHtml(subject)}</p></section>` +
      `<div class="panes"><section><h2>HTML</h2>` +
      (html === undefined
        ? `<p class="muted">Ce gabarit n’a pas de version HTML.</p>`
        : // `sandbox` sans `allow-scripts` ni `allow-same-origin` : origine
          // opaque, aucun script du gabarit ne s'exécute.
          `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox" title="Rendu HTML du courriel" srcdoc="${escapeHtml(html)}"></iframe>`) +
      `</section><section><h2>Texte</h2>` +
      (text === undefined
        ? `<p class="muted">Ce gabarit n’a pas de version texte.</p>`
        : `<pre>${escapeHtml(text)}</pre>`) +
      `</section></div>`;
  }
  return documentOf(
    title,
    view.appName,
    theme,
    `${headerOf(title, view.appName, true)}<main>${controls(preview, theme)}${dataBlock(preview)}${content}</main>`,
  );
}

/** Données de la page d'un gabarit qui ne se charge pas. */
export interface IPreviewErrorView {
  readonly ref: string;
  readonly error: NotificationError;
  readonly appName: string;
}

/**
 * Rend la page d'un gabarit introuvable ou illisible (fichier mal nommé,
 * `preview.json` invalide) : l'erreur, jamais une page 500 nue.
 *
 * @returns le document HTML complet.
 */
export function renderPreviewError(view: IPreviewErrorView): string {
  return documentOf(
    view.ref,
    view.appName,
    "auto",
    `${headerOf(view.ref, view.appName, true)}<main>${errorBlock(view.error)}</main>`,
  );
}
