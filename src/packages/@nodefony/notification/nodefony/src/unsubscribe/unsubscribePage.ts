import { LAYOUT_PALETTE } from "../templates/defaultLayout";
import { DEFAULT_UNSUBSCRIBE_TOPIC } from "./UnsubscribeLinks";
import {
  UNSUBSCRIBE_SCOPE_FIELD,
  type UnsubscribeState,
} from "./unsubscribeEndpoint";

/** Données de la page. */
export interface IUnsubscribePageView {
  readonly state: UnsubscribeState;
  /** Destinataire du jeton (`confirm`, `done`), sinon `null`. */
  readonly recipient: string | null;
  /** Sujet du jeton (`confirm`, `done`), sinon `null`. */
  readonly topic: string | null;
  /** `done` : tous les sujets ont été refusés. */
  readonly allTopics: boolean;
  /** Nonce CSP de la requête, posé sur la feuille en ligne. */
  readonly nonce: string;
  /** Nom de l'application, en titre. */
  readonly appName: string;
}

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Échappe une valeur pour le texte ET les attributs HTML. */
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

const { light, dark } = LAYOUT_PALETTE;

/** Feuille de la page, calculée une fois : mêmes couleurs que les courriels. */
const STYLE = `:root{color-scheme:light dark}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:${light.page};color:${light.text};font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{box-sizing:border-box;width:min(32rem,100% - 2rem);margin:1rem;padding:2rem;background:${light.card};border:1px solid ${light.border};border-radius:8px}
h1{margin:0 0 1rem;font-size:1.375rem}
p{margin:0 0 1rem}
.muted{color:${light.muted};font-size:.875rem}
form{display:flex;flex-wrap:wrap;gap:.75rem;margin:1.5rem 0 0}
button{font:inherit;padding:.625rem 1rem;border-radius:6px;border:1px solid ${light.button};cursor:pointer}
.primary{background:${light.button};color:${light.buttonText}}
.secondary{background:transparent;color:${light.link}}
button:focus-visible{outline:2px solid ${light.accent};outline-offset:2px}
@media (prefers-color-scheme:dark){body{background:${dark.page};color:${dark.text}}main{background:${dark.card};border-color:${dark.border}}.muted{color:${dark.muted}}button{border-color:${dark.button}}.primary{background:${dark.button};color:${dark.buttonText}}.secondary{color:${dark.link}}button:focus-visible{outline-color:${dark.accent}}}`;

/** « ces messages » pour le sujet par défaut, sinon le sujet nommé. */
function topicLabel(topic: string | null): string {
  return topic === null || topic === DEFAULT_UNSUBSCRIBE_TOPIC
    ? "ces messages"
    : `les messages « ${escapeHtml(topic)} »`;
}

function body(view: IUnsubscribePageView): { title: string; html: string } {
  const who =
    view.recipient === null
      ? ""
      : `<strong>${escapeHtml(view.recipient)}</strong>`;
  switch (view.state) {
    case "confirm":
      return {
        title: "Se désinscrire",
        html:
          `<p>Vous allez ne plus recevoir ${topicLabel(view.topic)} à l’adresse ${who}.</p>` +
          // Le GET ne désinscrit jamais (un analyseur de liens l'ouvre seul) :
          // seul un bouton envoie le POST, sur la même adresse (RFC 8058 §3.2).
          `<form method="post"><button class="primary" type="submit" name="${UNSUBSCRIBE_SCOPE_FIELD}" value="topic">Me désinscrire</button>` +
          `<button class="secondary" type="submit" name="${UNSUBSCRIBE_SCOPE_FIELD}" value="all">Ne plus rien recevoir</button></form>` +
          `<p class="muted">Les messages liés à votre compte (sécurité, commandes) continueront d’arriver.</p>`,
      };
    case "done":
      return {
        title: "Désinscription enregistrée",
        html:
          `<p>${who} ne recevra plus ${view.allTopics ? "aucun message promotionnel" : topicLabel(view.topic)}.</p>` +
          `<p class="muted">Les messages liés à votre compte (sécurité, commandes) continueront d’arriver.</p>`,
      };
    case "invalid":
      return {
        title: "Lien invalide",
        html: "<p>Ce lien de désinscription n’est pas reconnu. Utilisez le lien du message le plus récent.</p>",
      };
    case "unavailable":
      return {
        title: "Désinscription momentanément impossible",
        html: "<p>Votre demande n’a pas pu être enregistrée. Réessayez dans quelques instants.</p>",
      };
    case "bad-request":
      return {
        title: "Demande incomprise",
        html: "<p>Cette demande de désinscription ne se lit pas. Rouvrez le lien du message.</p>",
      };
  }
}

/**
 * Rend la page de désinscription (#989 D6) : HTML autonome, sans script, feuille
 * en ligne signée par le nonce CSP, toute valeur échappée.
 *
 * @returns le document HTML complet.
 */
export function renderUnsubscribePage(view: IUnsubscribePageView): string {
  const { title, html } = body(view);
  return (
    `<!doctype html><html lang="fr"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="robots" content="noindex">` +
    `<title>${escapeHtml(title)} — ${escapeHtml(view.appName)}</title>` +
    `<style nonce="${escapeHtml(view.nonce)}">${STYLE}</style></head>` +
    `<body><main><h1>${escapeHtml(title)}</h1>${html}</main></body></html>`
  );
}
