/**
 * Couleurs du gabarit de mise en page par défaut, thème clair et thème sombre.
 * SEULE source : la feuille du gabarit en est tirée, et le banc de contraste
 * (`tests/templateLayout.test.ts`) les vérifie contre WCAG 2.2 §1.4.3 (4,5:1
 * pour le texte) — un filtre antispam pénalise aussi un texte trop proche de
 * son fond (SpamAssassin `HTML_FONT_LOW_CONTRAST`).
 *
 * Le thème CLAIR est celui des styles en ligne : c'est le seul que voient les
 * clients qui ignorent `prefers-color-scheme` (Gmail, Yahoo, Outlook classique),
 * et c'est sur lui que Gmail applique sa propre inversion en mode sombre.
 *
 * Mêmes couleurs que l'enveloppe des courriels Keycloak du thème `nodefony`
 * (`@nodefony/security`, `keycloak/themes/nodefony/email/html/template.ftl`) :
 * un utilisateur reçoit la même identité, que le message parte de Keycloak ou
 * de l'application.
 */
export const LAYOUT_PALETTE = {
  light: {
    page: "#f1f3f5",
    card: "#ffffff",
    text: "#343a40",
    muted: "#5c636a",
    link: "#0067ba",
    border: "#dee2e6",
    accent: "#0067ba",
    buttonText: "#ffffff",
    button: "#0067ba",
    soft: "#f1f5fa",
    code: "#1b2130",
    codeText: "#e9ecef",
  },
  dark: {
    page: "#1a1b1e",
    card: "#242424",
    text: "#c9c9c9",
    muted: "#8f8f8f",
    link: "#74b3e3",
    border: "#424242",
    accent: "#4792cd",
    buttonText: "#1a1b1e",
    button: "#74b3e3",
    soft: "#1c1d20",
    code: "#141517",
    codeText: "#e9ecef",
  },
} as const;

/** Couples texte / fond que le gabarit affiche — ceux que le banc mesure. */
export const LAYOUT_CONTRAST_PAIRS = [
  ["text", "card"],
  ["muted", "card"],
  ["link", "card"],
  ["text", "page"],
  ["muted", "page"],
  ["buttonText", "button"],
  ["text", "soft"],
  ["muted", "soft"],
  ["link", "soft"],
  ["codeText", "code"],
] as const;

const L = LAYOUT_PALETTE.light;
const D = LAYOUT_PALETTE.dark;
const FONT =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/**
 * Gabarit de mise en page HTML par défaut d'un courriel, au format Eta. Un
 * gabarit l'appelle par `<% layout("@layout") %>` et n'écrit que son contenu ;
 * l'application le remplace en posant `nodefony/notifications/_layout.html.eta`.
 *
 * Ce qu'il tient, et pourquoi :
 * - document HTML complet et VALIDE (WHATWG) : `<!DOCTYPE html>`, `lang` et
 *   `dir` de la langue retenue, `<meta charset="utf-8">`, `<title>` égal au
 *   sujet (SpamAssassin `HTML_TITLE_SUBJ_DIFF`) ;
 * - styles en FEUILLE, jamais en ligne : le composeur les recopie en ligne au
 *   rendu (`inlineStyles`), donc une feuille venue après — celle de
 *   l'application (`_layout.css`), puis celle du gabarit (`style.css`), reçues
 *   en `css` — les surcharge par la seule cascade ;
 * - thèmes : `<meta name="color-scheme" content="light dark">` et la
 *   propriété sur la racine (CSS Color Adjustment 1 §2), surcouche sombre par
 *   `@media (prefers-color-scheme: dark)` (Media Queries 5 §12.5), en
 *   `!important` pour l'emporter sur le style recopié en ligne ;
 * - colonne de 600 px au plus, ou la largeur que le gabarit demande
 *   (`layout("@layout", { width: 960 })`) ; Outlook classique, qui ignore
 *   `max-width`, la reçoit d'une table placée dans un commentaire conditionnel
 *   — un commentaire pour tout autre lecteur, donc HTML valide. Sa cellule
 *   porte aussi fond, bordure et marges de la carte : ce moteur n'applique
 *   `padding` qu'aux cellules (relevé caniemail par le `html-check` de Mailpit) ;
 * - classes de composants à surcharge sombre — `nf-soft` (boîte), `nf-line`
 *   (bordure), `nf-code`, `nf-accent` (bandeau), `nf-muted`, `nf-button`,
 *   `nf-col` (colonne étirée sur un écran étroit) ;
 * - aucune image dans le layout, aucun script, aucun texte caché : rien de ce
 *   qu'un filtre antispam lit comme de l'obscurcissement ;
 * - liens soulignés (WCAG 2.2 §1.4.1 : pas la couleur seule), texte à 16 px et
 *   interligne 1,5 (§1.4.12).
 */
export const DEFAULT_HTML_LAYOUT = `<% const width = Number(it.width) > 0 ? Number(it.width) : 600 %>
<!DOCTYPE html>
<html lang="<%= locale %>" dir="<%= dir %>">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title><%= subject %></title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; padding: 0; background-color: ${L.page}; color: ${L.text}; }
.nf-page { padding: 24px 12px; background-color: ${L.page}; color: ${L.text};
  font-family: ${FONT}; font-size: 16px; line-height: 1.5; }
.nf-card { margin: 0 auto; padding: 32px 24px; background-color: ${L.card};
  color: ${L.text}; border: 1px solid ${L.border};
  border-top: 3px solid ${L.accent}; border-radius: 8px; }
a { color: ${L.link}; text-decoration: underline; }
.nf-button { display: inline-block; padding: 12px 24px;
  border-radius: 6px; background-color: ${L.button};
  color: ${L.buttonText}; font-weight: 600; text-decoration: none; }
.nf-muted { color: ${L.muted}; font-size: 14px; }
.nf-soft { background-color: ${L.soft}; }
.nf-line { border-color: ${L.border}; }
.nf-code { background-color: ${L.code}; color: ${L.codeText}; }
.nf-accent { background-color: ${L.button}; color: ${L.buttonText}; }
@media (max-width: 620px) {
  .nf-col { max-width: 100% !important; }
}
@media (prefers-color-scheme: dark) {
  body, .nf-page { background-color: ${D.page} !important;
    color: ${D.text} !important; }
  .nf-card { background-color: ${D.card} !important;
    border-color: ${D.border} !important; color: ${D.text} !important;
    border-top-color: ${D.accent} !important; }
  a { color: ${D.link} !important; }
  .nf-button { background-color: ${D.button} !important;
    color: ${D.buttonText} !important; }
  .nf-muted { color: ${D.muted} !important; }
  .nf-soft { background-color: ${D.soft} !important; }
  .nf-line { border-color: ${D.border} !important; }
  .nf-code { background-color: ${D.code} !important;
    color: ${D.codeText} !important; }
  .nf-accent { background-color: ${D.button} !important;
    color: ${D.buttonText} !important; }
}
<%~ css %>
</style>
</head>
<body>
<div role="article" aria-roledescription="email" aria-label="<%= subject %>"
  lang="<%= locale %>" dir="<%= dir %>" class="nf-page">
<!--[if mso]>
<table role="presentation" width="<%= width %>" align="center" cellpadding="0"
  cellspacing="0" border="0"><tr><td style="padding: 32px 24px;
  background-color: ${L.card}; border: 1px solid ${L.border};
  border-top: 3px solid ${L.accent};">
<![endif]-->
<div class="nf-card" style="max-width: <%= width %>px;">
<%~ body %>
</div>
<!--[if mso]>
</td></tr></table>
<![endif]-->
</div>
</body>
</html>
`;
