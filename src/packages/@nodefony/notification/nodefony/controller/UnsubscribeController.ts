import type { Module } from "nodefony";
import type { ContextType } from "@nodefony/http";
import { Controller, CsrfExempt, Router } from "@nodefony/framework";
import type NotificationService from "../service/NotificationService";
import {
  UNSUBSCRIBE_STATUS,
  handleUnsubscribe,
  type IUnsubscribeDeps,
} from "../src/unsubscribe/unsubscribeEndpoint";
import { renderUnsubscribePage } from "../src/unsubscribe/unsubscribePage";

/** Nom de la route, pour `nodefony inspect routes` et `generateUrl`. */
export const UNSUBSCRIBE_ROUTE = "notification.unsubscribe";

/**
 * En-têtes de toute réponse : jamais en cache (l'adresse du destinataire est
 * dans la page), jamais de `Referer` (le jeton est dans l'URL), jamais indexée.
 */
const PAGE_HEADERS = {
  "cache-control": "no-store",
  "content-type": "text/html; charset=utf-8",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex",
} as const;

/** Délai suggéré avant de réessayer quand le registre manque (secondes). */
const RETRY_AFTER_SECONDS = "300";

/**
 * Le service vu par la route : trois fonctions, rien de plus.
 *
 * @param service - le service `notification`, ou `null` s'il manque.
 */
export function unsubscribeDeps(
  service: NotificationService | null,
): IUnsubscribeDeps | null {
  if (service === null) return null;
  return {
    open: (token) => service.openUnsubscribeToken(token),
    available: () => service.status().unsubscribes,
    record: (claim, request) => service.recordUnsubscribe(claim, request),
  };
}

/**
 * Route publique de désinscription en un clic (RFC 8058, #989 D6), sur
 * `notification.unsubscribe.path` + `/{token}` :
 *
 * - `POST` range le refus et répond 200, jamais une redirection, sans cookie
 *   ni authentification, hors défense CSRF : le client de messagerie le poste
 *   depuis son serveur, et la page depuis le navigateur — c'est le jeton
 *   chiffré qui autorise ;
 * - `GET`/`HEAD` affiche une page de confirmation et ne désinscrit JAMAIS :
 *   un analyseur de liens ouvre tout seul ce qu'il trouve dans un courriel.
 *
 * Même adresse pour les deux (RFC 8058 §3.2). La règle vit dans
 * `handleUnsubscribe` ; ce contrôleur ne fait que la traduire en HTTP.
 */
class UnsubscribeController extends Controller {
  constructor(context: ContextType) {
    super("UnsubscribeController", context);
  }

  /**
   * Affiche la confirmation (`GET`/`HEAD`) ou range le refus (`POST`).
   *
   * @param token - jeton du lien, tel qu'il est dans l'URL.
   * @returns la page HTML de l'état atteint.
   */
  @CsrfExempt()
  async unsubscribe(token: string) {
    const service = this.get<NotificationService>("notification") ?? null;
    const result = await handleUnsubscribe(
      this.context?.method ?? "GET",
      token,
      this.request?.body,
      unsubscribeDeps(service),
    );
    if (result.error !== null) {
      this.log(`désinscription non enregistrée : ${result.error}`, "ERROR");
    }
    const status = UNSUBSCRIBE_STATUS[result.state];
    const html = renderUnsubscribePage({
      state: result.state,
      recipient: result.claim?.recipient ?? null,
      topic: result.claim?.topic ?? null,
      allTopics: result.allTopics,
      nonce: this.context?.cspNonce ?? "",
      appName: this.kernel?.projectName ?? "Nodefony",
    });
    return this.render(
      html,
      "utf8",
      status,
      status === 503
        ? { ...PAGE_HEADERS, "retry-after": RETRY_AFTER_SECONDS }
        : PAGE_HEADERS,
    );
  }
}

/**
 * Monte la route de désinscription sur `<path>/{token}` — appelé par le module
 * quand la clé de désinscription est posée : sans elle aucun lien n'existe, et
 * la route n'aurait rien à ouvrir.
 *
 * Hors pare-feu : le `POST` de RFC 8058 ne porte ni cookie ni authentification,
 * et une application qui protège `^/` ne doit pas exiger d'être connecté pour
 * se désinscrire.
 *
 * @param module - module notification, qui porte le contrôleur.
 * @param path - `notification.unsubscribe.path`.
 */
export function mountUnsubscribeRoute(module: Module, path: string): void {
  // Une fois par processus : la liste des routes est globale.
  if (Router.getRoutesForController(UnsubscribeController).length > 0) return;
  Router.createRoute(UNSUBSCRIBE_ROUTE, {
    path: `${path}/{token}`,
    constructor: UnsubscribeController,
    classMethod: "unsubscribe",
    requirements: { methods: ["GET", "HEAD", "POST"] },
    bypassFirewall: true,
  });
  Router.setController(UnsubscribeController, module);
}

export default UnsubscribeController;
