import type { Module } from "nodefony";
import type { ContextType } from "@nodefony/http";
import { Controller, Router, isDevelopment } from "@nodefony/framework";
import type NotificationService from "../service/NotificationService";
import { NotificationError } from "../src/errors/NotificationError";
import {
  PREVIEW_CSP,
  PREVIEW_PATH,
  readPreviewTheme,
  renderPreviewError,
  renderPreviewIndex,
  renderPreviewPage,
} from "../src/preview/previewPage";

/** Nom de la route de la liste des gabarits. */
export const PREVIEW_INDEX_ROUTE = "notification.preview";
/** Nom de la route de l'aperçu d'un gabarit. */
export const PREVIEW_TEMPLATE_ROUTE = "notification.preview.template";

/**
 * En-têtes de toute page d'aperçu : sa propre politique de sécurité (elle
 * prime sur celle de l'application), jamais en cache, jamais indexée.
 */
const PAGE_HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": PREVIEW_CSP,
  "content-type": "text/html; charset=utf-8",
  "x-robots-tag": "noindex",
} as const;

/**
 * Aperçu des gabarits de courriel, en DÉVELOPPEMENT seulement (#1090) : la
 * liste des gabarits trouvés, puis chacun rendu par `compose` — sujet, HTML
 * dans un cadre isolé, version texte — avec les données de son `preview.json`.
 *
 * Jamais monté hors développement ({@link mountPreviewRoutes}) : rendre un
 * gabarit avec des données arbitraires au nom du domaine servirait à fabriquer
 * des courriels d'hameçonnage.
 */
class PreviewController extends Controller {
  constructor(context: ContextType) {
    super("PreviewController", context);
  }

  /**
   * Liste les gabarits de l'application et des modules.
   *
   * @returns la page HTML de la liste.
   */
  async index() {
    const service = this.#service();
    const html = renderPreviewIndex({
      templates: service === null ? [] : await service.listTemplates(),
      appName: this.kernel?.projectName ?? "Nodefony",
    });
    return this.render(html, "utf8", 200, PAGE_HEADERS);
  }

  /**
   * Rend un gabarit dans la langue (`?locale=`) et le thème (`?theme=`)
   * demandés.
   *
   * @param template - `nom` ou `module:nom`, tel qu'il est dans l'URL.
   * @returns la page de l'aperçu ; 404 si le gabarit est introuvable, 422 si
   *   un fichier, `preview.json` ou le rendu est fautif — l'erreur s'affiche.
   */
  async show(template: string) {
    const appName = this.kernel?.projectName ?? "Nodefony";
    const service = this.#service();
    const locale = this.query.locale;
    let html: string;
    let status: number;
    try {
      if (service === null) {
        throw new NotificationError(
          "le service notification n'est pas chargé",
          "NOTIFICATION_TEMPLATE_NOT_FOUND",
        );
      }
      const preview = await service.previewTemplate(
        template,
        typeof locale === "string" ? locale : null,
      );
      html = renderPreviewPage({
        preview,
        theme: readPreviewTheme(this.query.theme),
        appName,
        // Le même contrôle que `notification:check`, sur le courriel montré.
        verdicts:
          preview.message === null
            ? null
            : service.checkMessage(preview.message),
      });
      status = preview.error === null ? 200 : 422;
    } catch (error) {
      if (!(error instanceof NotificationError)) throw error;
      status = error.code === "NOTIFICATION_TEMPLATE_NOT_FOUND" ? 404 : 422;
      html = renderPreviewError({ ref: template, error, appName });
    }
    return this.render(html, "utf8", status, PAGE_HEADERS);
  }

  #service(): NotificationService | null {
    return this.get<NotificationService>("notification") ?? null;
  }
}

/**
 * Monte l'aperçu des gabarits — en DÉVELOPPEMENT seulement : hors de lui, la
 * route n'existe pas (404), ce n'est pas l'action qui refuse. Sous le pare-feu
 * de l'application : une zone qui protège `/nodefony` protège aussi l'aperçu.
 *
 * @param module - module notification, qui porte le contrôleur.
 * @param environment - `kernel.environment`.
 * @returns `true` si les routes sont montées.
 */
export function mountPreviewRoutes(
  module: Module,
  environment: unknown,
): boolean {
  if (!isDevelopment(environment)) return false;
  // Une fois par processus : la liste des routes est globale.
  if (Router.getRoutesForController(PreviewController).length > 0) return true;
  Router.createRoute(PREVIEW_INDEX_ROUTE, {
    path: PREVIEW_PATH,
    constructor: PreviewController,
    classMethod: "index",
    requirements: { methods: ["GET", "HEAD"] },
  });
  Router.createRoute(PREVIEW_TEMPLATE_ROUTE, {
    path: `${PREVIEW_PATH}/{template}`,
    constructor: PreviewController,
    classMethod: "show",
    requirements: { methods: ["GET", "HEAD"] },
  });
  Router.setController(PreviewController, module);
  return true;
}

export default PreviewController;
