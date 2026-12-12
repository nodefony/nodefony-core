import type { MaybePromise } from "nodefony";
import type { ContextType } from "../service/http-kernel";
import type { IRouteUploadOptions } from "./IUpload";

/**
 * Ce que le pipeline HTTP/WS lit d'une route résolue — et rien de plus.
 *
 * Le routage vit dans `@nodefony/framework`, qui dépend de `@nodefony/http` :
 * `http` ne peut donc pas nommer ses classes sans recréer un cycle. C'est le
 * LECTEUR qui définit le contrat ; `Route` (framework) le satisfait par
 * structure, et le typecheck de `framework` garantit l'alignement.
 */
export interface IResolvedRoute {
  /** Nom de la route (journalisation, diagnostic). */
  readonly name: string;
  /**
   * Gabarit de la route, préfixe compris (`/users/{id}`) — faible cardinalité,
   * publié comme `routePath` sur le canal `nodefony.http.request`.
   */
  readonly path?: string | undefined;
  /** Module propriétaire — il signe la ligne d'accès de la requête. */
  readonly module?: { readonly name: string } | undefined;
  /** Corps laissé en flux (`@Body({ stream: true })`) : le parse est sauté. */
  readonly bodyStream?: boolean | undefined;
  /**
   * Route servie par un point d'entrée gRPC (`markGrpcRoute`) : une requête
   * gRPC native n'est acceptée que sur une telle route (ADR-0026 D13 point 3).
   *
   * @experimental Surface gRPC, ADR-0026 D11.
   */
  readonly grpc?: boolean | undefined;
  /**
   * Délai de réponse propre à la route (ms) ; `null` ou absent = celui du
   * serveur. Ré-armé par `HttpContext.handle` une fois la route résolue.
   */
  readonly responseTimeout?: number | null | undefined;
  /**
   * Bornes d'envoi propres à la route (option `upload`), fusionnées sur celles
   * de la configuration à la lecture du corps ; `null` ou absent = celles de
   * la configuration.
   */
  readonly upload?: IRouteUploadOptions | null | undefined;
  /**
   * Taille maximale du corps propre à la route (option `maxBodySize`, octets ;
   * 0 = illimitée). Corps lu par le pipeline : remplace `maxBodySize` de la
   * configuration. Corps laissé en FLUX (`bodyStream`) : seule borne qui s'y
   * applique — 413 avant l'action sur un `Content-Length` trop grand, coupure
   * en cours de flux sans longueur annoncée. `null` ou absent = la
   * configuration pour un corps lu, aucune borne pour un flux.
   */
  readonly maxBodySize?: number | null | undefined;
}

/**
 * Ce que le pipeline HTTP/WS attend du résolveur d'une requête, posé sur
 * `context.resolver` par le routeur.
 *
 * Implémenté par `Resolver` (`@nodefony/framework`), qui l'étend de ses propres
 * membres — un code de `framework` qui a besoin de la classe entière la tient
 * de son routeur, pas de ce contrat.
 */
export interface IRouteResolver {
  /** Route matchée, `null` tant qu'aucune ne l'est. */
  readonly route: IResolvedRoute | null;
  /** `true` si une route a matché la requête. */
  resolve: boolean;
  /** Erreur levée pendant la résolution, relue par le pipeline. */
  exception?: Error | null | undefined;
  /** Classe du controller résolu — seul son nom est lu (erreurs, journal). */
  readonly controller?: { readonly name: string } | null | undefined;
  /** Nom de l'action résolue. */
  actionName?: string | undefined;
  /**
   * Ce que l'action a rendu sans que rien ne soit envoyé (`"null"`,
   * `"undefined"`, `"une instance de Book"`…), `null` sinon. Posé seulement
   * sur la branche « l'action répond elle-même » : lu au démontage pour dire,
   * en développement, POURQUOI une requête a attendu son délai d'expiration.
   */
  readonly unrendered?: string | null | undefined;

  /**
   * Rejoue le match d'une route sur un contexte (WS : handshake puis frames).
   *
   * @param route - la route à matcher, lue sur {@link IRouteResolver.route}
   * @param context - le contexte courant
   * @param cleanPath - chemin imposé (pont WS-RPC), sinon l'URL du contexte
   */
  match(
    route: IResolvedRoute,
    context: ContextType,
    cleanPath?: string,
  ): unknown;
  /**
   * Instancie le controller résolu — le pipeline ne fait que le transmettre.
   *
   * @param context - le contexte de la requête
   * @returns l'instance du controller — directement quand elle existe déjà ou
   *   se construit sans rien attendre, sinon la promesse de sa création
   */
  newController(context?: ContextType): MaybePromise<object>;
  /**
   * Exécute l'action résolue, puis rend sa valeur sur le transport.
   *
   * @param data - arguments supplémentaires de l'action
   * @param reload - rejouer depuis l'instance en cache (forward)
   * @returns le résultat du rendu — synchrone quand ni l'action ni le rendu
   *   n'attendent, sinon sa promesse
   */
  callController(data?: unknown[], reload?: boolean): MaybePromise<unknown>;
  /**
   * Juge les gardes de l'action résolue (`@IsGranted`, `@RequireScope`,
   * step-up, rôle de la zone) SANS l'exécuter — le pipeline WebSocket l'appelle
   * avant d'accepter le handshake, pour qu'un refus parte en statut HTTP. Un
   * verdict favorable vaut pour la PROCHAINE exécution, qui ne le rejuge pas.
   *
   * @returns `undefined` quand l'action n'est pas gardée ; sinon la promesse du
   *   verdict, rompue par un refus (401/403)
   */
  authorizeAction(): Promise<void> | undefined;
}

/**
 * Ce que le pipeline HTTP/WS attend du service `router` — implémenté par
 * `Router` (`@nodefony/framework`).
 */
export interface IRequestRouter {
  /**
   * Résout la route d'un contexte.
   *
   * @param context - le contexte HTTP/WS courant
   * @param cleanPathOverride - chemin porté par un message (pont WS-RPC)
   * @param methodOverride - méthode logique exigée en plus du transport WS
   * @returns le résolveur (`resolve === true` si une route a matché)
   */
  resolve(
    context: ContextType,
    cleanPathOverride?: string,
    methodOverride?: string,
  ): IRouteResolver;
  /**
   * Dit si au moins une route déclare le transport `WEBSOCKET` pour ce chemin.
   *
   * Lu AVANT le `101` : une socket vers un chemin sans route se refuse par un
   * statut HTTP (RFC 6455 §4.2.2), jamais par une ouverture suivie d'une
   * fermeture — un client qui sonde par une ouverture conclurait que le
   * serveur l'a acceptée. La réponse est un SUR-ENSEMBLE de ce que
   * {@link IRequestRouter.resolve} acceptera : l'hôte (`@Domain`), le
   * sous-protocole et les exigences de variables ne sont pas jugés ici, ils
   * restent des fermetures après ouverture — refuser à tort coûterait une
   * connexion légitime.
   *
   * @param pathname - chemin de l'URL d'upgrade (WHATWG), barres finales comprises
   * @returns `false` si aucune route WebSocket ne peut répondre à ce chemin
   */
  servesWebsocket(pathname: string): boolean;
  /**
   * Instance partagée d'un controller `scope: "singleton"`, créée une seule fois.
   *
   * @param ctor - la classe du controller (clé du cache)
   * @param create - fabrique exécutée au premier appel
   * @returns l'instance partagée une fois créée ; la promesse de sa création
   *   tant qu'elle est en cours
   */
  getSingletonController<T extends object>(
    // `never[]` : toute classe, quels que soient ses paramètres, s'y assigne.
    ctor: new (...args: never[]) => T,
    create: () => MaybePromise<T>,
  ): MaybePromise<T>;
}
