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
    info: "#0b4a80",
    infoBg: "#e7f1fa",
    success: "#1e5e33",
    successBg: "#e6f4ea",
    warning: "#7a4b00",
    warningBg: "#fdf3e1",
    danger: "#8f1d1d",
    dangerBg: "#fbe9e9",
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
    info: "#9cc8ee",
    infoBg: "#16283a",
    success: "#8fd3a5",
    successBg: "#15291c",
    warning: "#f0c674",
    warningBg: "#2e2412",
    danger: "#f19a9a",
    dangerBg: "#331a1a",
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
  ["info", "infoBg"],
  ["success", "successBg"],
  ["warning", "warningBg"],
  ["danger", "dangerBg"],
  ["success", "card"],
  ["danger", "card"],
  ["success", "soft"],
  ["danger", "soft"],
  ["link", "infoBg"],
] as const;

const L = LAYOUT_PALETTE.light;
const D = LAYOUT_PALETTE.dark;
const FONT =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

/**
 * Une règle de la feuille du layout : son sélecteur, ses déclarations en thème
 * clair (recopiées en ligne au rendu) et, si elle porte une couleur, celles du
 * thème sombre (surcouche `prefers-color-scheme`, passée en `!important`).
 */
interface ILayoutRule {
  readonly selector: string;
  readonly light: string;
  readonly dark?: string;
}

/**
 * Les règles du layout et de ses composants `nf-*`, dans l'ordre de la cascade.
 * Ce qu'elles respectent, relevé dans les données de caniemail.com (le banc
 * `tests/emailComponents.test.ts` le vérifie sur un extrait figé) :
 * - couleurs en hexadécimal seulement — Gmail retire TOUTE la feuille devant
 *   la syntaxe à espaces `rgb(0 128 0 / 1)`, Outlook Windows et Orange ignorent
 *   `rgba()` ;
 * - unités en `px` (`rem` ignoré par Outlook Windows, Yahoo, Orange) ;
 * - espacements des blocs portés par des CELLULES (`padding` qu'Outlook
 *   Windows ne lit pas sur un `div`) ; aucun `margin: auto` sur un composant ;
 * - ni ombre, ni dégradé, ni image de fond, ni flex, ni grille : ce qui se
 *   perd ailleurs (coins arrondis) n'est qu'un décor, déclaré au banc ;
 * - chaque couleur a sa version sombre — le banc tombe sinon.
 */
const LAYOUT_RULES: readonly ILayoutRule[] = [
  {
    selector: "body",
    light: `margin: 0; padding: 0; background-color: ${L.page}; color: ${L.text}`,
    dark: `background-color: ${D.page}; color: ${D.text}`,
  },
  {
    selector: ".nf-page",
    light: `padding: 24px 12px; background-color: ${L.page}; color: ${L.text}; font-family: ${FONT}; font-size: 16px; line-height: 1.5`,
    dark: `background-color: ${D.page}; color: ${D.text}`,
  },
  {
    selector: ".nf-card",
    light: `margin: 0 auto; padding: 32px 24px; background-color: ${L.card}; color: ${L.text}; border: 1px solid ${L.border}; border-top: 3px solid ${L.accent}; border-radius: 8px`,
    dark: `background-color: ${D.card}; border-color: ${D.border}; color: ${D.text}; border-top-color: ${D.accent}`,
  },
  {
    selector: "a",
    light: `color: ${L.link}; text-decoration: underline`,
    dark: `color: ${D.link}`,
  },
  // Utilitaires.
  {
    selector: ".nf-muted",
    light: `color: ${L.muted}; font-size: 14px`,
    dark: `color: ${D.muted}`,
  },
  {
    selector: ".nf-soft",
    light: `background-color: ${L.soft}`,
    dark: `background-color: ${D.soft}`,
  },
  {
    selector: ".nf-line",
    light: `border-color: ${L.border}`,
    dark: `border-color: ${D.border}`,
  },
  {
    selector: ".nf-code",
    light: `background-color: ${L.code}; color: ${L.codeText}`,
    dark: `background-color: ${D.code}; color: ${D.codeText}`,
  },
  {
    selector: ".nf-accent",
    light: `background-color: ${L.button}; color: ${L.buttonText}`,
    dark: `background-color: ${D.button}; color: ${D.buttonText}`,
  },
  {
    selector: ".nf-positive",
    light: `color: ${L.success}`,
    dark: `color: ${D.success}`,
  },
  {
    selector: ".nf-negative",
    light: `color: ${L.danger}`,
    dark: `color: ${D.danger}`,
  },
  // Structure.
  {
    // Espace la table qui enveloppe un composant (alerte, carte, bandeau…) :
    // la marge d'une table est lue partout, celle d'une cellule nulle part.
    selector: ".nf-block",
    light: "margin-bottom: 16px",
  },
  {
    selector: ".nf-brand",
    light: `padding: 12px 0; border-bottom: 1px solid ${L.border}; color: ${L.text}; font-size: 17px; font-weight: 700; line-height: 30px`,
    dark: `border-color: ${D.border}; color: ${D.text}`,
  },
  {
    selector: ".nf-brand img",
    light: "border: 0; vertical-align: middle",
  },
  {
    selector: ".nf-hero",
    light: "padding: 28px 8px 24px; text-align: center",
  },
  {
    selector: ".nf-hero h1",
    light: `margin: 0 0 8px; color: ${L.text}; font-size: 30px; line-height: 1.15`,
    dark: `color: ${D.text}`,
  },
  {
    selector: ".nf-hero p",
    light: `margin: 0 0 8px; color: ${L.muted}`,
    dark: `color: ${D.muted}`,
  },
  {
    selector: ".nf-kicker",
    light: `margin: 0 0 4px; color: ${L.link}; font-size: 12px; font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase`,
    dark: `color: ${D.link}`,
  },
  {
    // Un tableau posé dans une carte ne double pas son retrait.
    selector: ".nf-panel table",
    light: "margin-bottom: 0",
  },
  {
    selector: ".nf-panel",
    light: `padding: 16px 18px; border-radius: 8px; background-color: ${L.soft}`,
    dark: `background-color: ${D.soft}`,
  },
  {
    selector: ".nf-column",
    light: "padding: 0 8px; vertical-align: top",
  },
  {
    selector: ".nf-legal",
    light: `padding: 14px 0 0; border-top: 1px solid ${L.border}; color: ${L.muted}; font-size: 13px`,
    dark: `border-color: ${D.border}; color: ${D.muted}`,
  },
  {
    selector: ".nf-legal p",
    light: "margin: 0 0 8px",
  },
  // Action.
  {
    selector: ".nf-button-cell",
    light: `border-radius: 6px; background-color: ${L.button}`,
    dark: `background-color: ${D.button}`,
  },
  {
    selector: ".nf-button",
    light: `display: inline-block; padding: 12px 24px; border-radius: 6px; background-color: ${L.button}; color: ${L.buttonText}; font-weight: 600; text-decoration: none`,
    dark: `background-color: ${D.button}; color: ${D.buttonText}`,
  },
  {
    selector: ".nf-url",
    light: `color: ${L.link}; font-family: ${MONO}; font-size: 13px; word-break: break-all`,
    dark: `color: ${D.link}`,
  },
  // Données.
  {
    selector: ".nf-amounts",
    light:
      "margin-bottom: 16px; width: 100%; border-collapse: collapse; font-size: 15px",
  },
  {
    selector: ".nf-table",
    light:
      "margin-bottom: 16px; width: 100%; border-collapse: collapse; font-size: 13px",
  },
  {
    selector: ".nf-th",
    light: `padding: 10px 8px 8px 0; border-bottom: 2px solid ${L.border}; color: ${L.link}; font-size: 11px; font-weight: 700; letter-spacing: 0.16em; text-align: left; text-transform: uppercase`,
    dark: `border-color: ${D.border}; color: ${D.link}`,
  },
  {
    selector: ".nf-td",
    light: `padding: 12px 8px 12px 0; border-bottom: 1px solid ${L.border}; color: ${L.text}; vertical-align: top`,
    dark: `border-color: ${D.border}; color: ${D.text}`,
  },
  {
    selector: ".nf-num",
    light: "padding-left: 16px; text-align: right; white-space: nowrap",
  },
  {
    selector: ".nf-subtotal",
    light: `padding: 8px 8px 0 0; color: ${L.muted}; font-size: 14px`,
    dark: `color: ${D.muted}`,
  },
  {
    selector: ".nf-total",
    light: `padding: 12px 8px 10px 0; color: ${L.text}; font-size: 17px; font-weight: 700`,
    dark: `color: ${D.text}`,
  },
  {
    selector: ".nf-facts",
    light:
      "margin-bottom: 16px; width: 100%; border-collapse: collapse; font-size: 14px",
  },
  {
    selector: ".nf-fact-key",
    light: `padding: 7px 16px 7px 0; border-bottom: 1px solid ${L.border}; color: ${L.muted}; vertical-align: top`,
    dark: `border-color: ${D.border}; color: ${D.muted}`,
  },
  {
    selector: ".nf-fact-value",
    light: `padding: 7px 0; border-bottom: 1px solid ${L.border}; color: ${L.text}; font-weight: 600; vertical-align: top`,
    dark: `border-color: ${D.border}; color: ${D.text}`,
  },
  {
    selector: ".nf-metric",
    light: "padding: 12px 12px 12px 0; vertical-align: top",
  },
  {
    selector: ".nf-metric-label",
    light: `margin: 0; color: ${L.muted}; font-size: 11px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase`,
    dark: `color: ${D.muted}`,
  },
  {
    selector: ".nf-metric-value",
    light: `margin: 2px 0; color: ${L.text}; font-size: 26px; font-weight: 700; line-height: 1.2`,
    dark: `color: ${D.text}`,
  },
  {
    selector: ".nf-bars",
    light:
      "margin-bottom: 16px; width: 100%; border-collapse: collapse; font-size: 13px",
  },
  {
    selector: ".nf-bar",
    light: `height: 14px; border-radius: 3px; background-color: ${L.accent}; font-size: 1px; line-height: 14px`,
    dark: `background-color: ${D.accent}`,
  },
  {
    selector: ".nf-range",
    light: "margin-bottom: 16px; width: 100%; border-collapse: collapse",
  },
  {
    selector: ".nf-range-segment",
    light: `height: 8px; background-color: ${L.border}; font-size: 1px; line-height: 8px`,
    dark: `background-color: ${D.border}`,
  },
  {
    selector: ".nf-range-in",
    light: `background-color: ${L.accent}`,
    dark: `background-color: ${D.accent}`,
  },
  {
    selector: ".nf-range-out",
    light: `background-color: ${L.danger}`,
    dark: `background-color: ${D.danger}`,
  },
  {
    selector: ".nf-otp",
    light: `padding: 14px 28px; border: 1px solid ${L.border}; border-radius: 8px; background-color: ${L.soft}; color: ${L.text}; font-family: ${MONO}; font-size: 32px; font-weight: 700; letter-spacing: 0.3em; text-align: center`,
    dark: `border-color: ${D.border}; background-color: ${D.soft}; color: ${D.text}`,
  },
  // Messages.
  {
    selector: ".nf-alert",
    light: `padding: 10px 14px; border-radius: 6px; background-color: ${L.infoBg}; color: ${L.info}; font-size: 14px`,
    dark: `background-color: ${D.infoBg}; color: ${D.info}`,
  },
  {
    selector: ".nf-alert-success",
    light: `background-color: ${L.successBg}; color: ${L.success}`,
    dark: `background-color: ${D.successBg}; color: ${D.success}`,
  },
  {
    selector: ".nf-alert-warning",
    light: `background-color: ${L.warningBg}; color: ${L.warning}`,
    dark: `background-color: ${D.warningBg}; color: ${D.warning}`,
  },
  {
    selector: ".nf-alert-danger",
    light: `background-color: ${L.dangerBg}; color: ${L.danger}`,
    dark: `background-color: ${D.dangerBg}; color: ${D.danger}`,
  },
  {
    selector: ".nf-avatar",
    light: `display: inline-block; width: 40px; height: 40px; border-radius: 20px; background-color: ${L.button}; color: ${L.buttonText}; font-size: 15px; font-weight: 700; line-height: 40px; text-align: center`,
    dark: `background-color: ${D.button}; color: ${D.buttonText}`,
  },
  {
    selector: ".nf-quote",
    light: `padding: 10px 14px; border-radius: 6px; background-color: ${L.soft}; color: ${L.text}; font-size: 14px`,
    dark: `background-color: ${D.soft}; color: ${D.text}`,
  },
  {
    selector: ".nf-chip",
    light: `display: inline-block; padding: 4px 14px; border: 1px solid ${L.border}; border-radius: 999px; background-color: ${L.soft}; color: ${L.text}; font-size: 14px; line-height: 1.5`,
    dark: `border-color: ${D.border}; background-color: ${D.soft}; color: ${D.text}`,
  },
  {
    selector: ".nf-steps",
    light:
      "margin-bottom: 16px; width: 100%; border-collapse: collapse; font-size: 14px",
  },
  {
    selector: ".nf-step-mark",
    light: `display: inline-block; width: 24px; height: 24px; border: 1px solid ${L.accent}; border-radius: 12px; background-color: ${L.card}; color: ${L.text}; font-size: 12px; font-weight: 700; line-height: 24px; text-align: center`,
    dark: `border-color: ${D.accent}; background-color: ${D.card}; color: ${D.text}`,
  },
  {
    selector: ".nf-step-done",
    light: `border-color: ${L.button}; background-color: ${L.button}; color: ${L.buttonText}`,
    dark: `border-color: ${D.button}; background-color: ${D.button}; color: ${D.buttonText}`,
  },
  // Médias.
  {
    selector: ".nf-image",
    light: "display: block; max-width: 100%; height: auto; border: 0",
  },
  {
    selector: ".nf-video",
    light: "padding: 0 0 8px; text-align: center",
  },
  {
    // En ligne, l'image se centre par l'attribut align de sa cellule ; en bloc,
    // il lui faudrait margin: auto, que Gmail ne garantit pas.
    selector: ".nf-video img",
    light: "max-width: 100%; height: auto; border: 0",
  },
  {
    selector: ".nf-gallery",
    light: "margin-bottom: 16px; width: 100%; border-collapse: collapse",
  },
  {
    selector: ".nf-gallery td",
    light: "padding: 0 4px; vertical-align: top",
  },
  {
    selector: ".nf-file-type",
    light: `display: inline-block; padding: 9px 8px; border-radius: 8px; background-color: ${L.soft}; color: ${L.link}; font-size: 12px; font-weight: 700; letter-spacing: 0.08em`,
    dark: `background-color: ${D.soft}; color: ${D.link}`,
  },
];

/** Règles de l'écran étroit : colonnes empilées, titre resserré. */
const NARROW_RULES: readonly ILayoutRule[] = [
  { selector: ".nf-col", light: "max-width: 100%" },
  {
    selector: ".nf-column",
    light: "display: block; width: 100%; padding: 0 0 16px",
  },
  { selector: ".nf-hero h1", light: "font-size: 24px" },
];

/**
 * Passe une liste de déclarations en `!important`, TOUJOURS précédé d'une
 * espace : Orange supprime une déclaration dont le `!important` est collé.
 */
function important(declarations: string): string {
  return declarations
    .split(";")
    .map((declaration) => declaration.trim())
    .filter((declaration) => declaration !== "")
    .map((declaration) => `${declaration} !important`)
    .join("; ");
}

/**
 * La feuille du layout par défaut et de ses composants `nf-*` : thème clair
 * (recopié en ligne au rendu), écran étroit, surcouche sombre. Une
 * application qui remplace `_layout.html.eta` la reprend dans son `<style>`
 * pour garder les composants.
 */
export const LAYOUT_STYLESHEET = [
  ":root { color-scheme: light dark; }",
  ...LAYOUT_RULES.map((rule) => `${rule.selector} { ${rule.light}; }`),
  "@media (max-width: 620px) {",
  ...NARROW_RULES.map(
    (rule) => `  ${rule.selector} { ${important(rule.light)}; }`,
  ),
  "}",
  "@media (prefers-color-scheme: dark) {",
  ...LAYOUT_RULES.flatMap((rule) =>
    rule.dark === undefined
      ? []
      : [`  ${rule.selector} { ${important(rule.dark)}; }`],
  ),
  "}",
].join("\n");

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
 * - la feuille `LAYOUT_STYLESHEET` : les composants `nf-*` (barre de marque,
 *   bandeau, carte, tableaux, alertes, code, étapes, médias…), chacun avec sa
 *   version sombre — catalogue et extraits dans la doc du module ;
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
${LAYOUT_STYLESHEET}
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
