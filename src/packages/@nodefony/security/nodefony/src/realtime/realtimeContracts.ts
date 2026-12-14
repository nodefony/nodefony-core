import type {
  IChannelPolicies,
  IChannelPolicy,
  ISubscriberIdentity,
  TokenStatus,
} from "nodefony";
import type { ISecurityZone } from "@nodefony/http";
/**
 * Miroirs STRUCTURELS des contrats `@nodefony/realtime` — **zéro import** du
 * module realtime (ni runtime ni type-only).
 *
 * POURQUOI : `@nodefony/security` et `@nodefony/realtime` **ne se dépendent pas**
 * (deux `package.json` disjoints, vérifié). Le câblage du verrou WS se fait par
 * **nom de service** (`container.get("realtimeService")`), pas par import — donc
 * security décrit localement la SURFACE qu'il consomme. Le typage structurel de
 * TypeScript fait le pont : un objet security (authenticator, token) dont la forme
 * coïncide est accepté à l'exécution par realtime (duck typing). Convention-frère :
 * `ISessionAuthFlow` (framework décrit la surface http) et le seam realtime↔security
 * côté realtime (`IRealtimeToken` y est déjà décrit comme « sous-ensemble de IToken »).
 *
 * ⚠️ Ces interfaces DOIVENT rester alignées sur celles de
 * `@nodefony/realtime/nodefony/interfaces/*` — toute dérive de forme casserait le
 * pont silencieusement (test de compat dans le banc realtime du verrou).
 */

/**
 * Jeton realtime — identité minimale d'une connexion WS (miroir de
 * `IRealtimeToken`). Posé au handshake, lu en O(1) par le verrou de frame.
 */
export interface IRealtimeToken {
  readonly type: string;
  getUserIdentifier(): string;
  isAuthenticated(): boolean;
  getRoles(): string[];
  getScopes(): string[];
  // Accesseur typé par l'appelant, par construction : retirer `T` casserait
  // `getAttribute<…>()` chez chaque consommateur (rupture d'API publique).
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- accesseur typé par l'appelant : retirer `T` casserait l'API publique
  getAttribute<T = unknown>(key: string): T | undefined;
  /**
   * Re-validation Zero Trust à l'usage (miroir de `IRealtimeToken` realtime) —
   * `false` = identité périmée (session morte / compte changé). Optionnel
   * (absent = valide). Appelé par le pont `api.request` avant l'action data plane.
   */
  isValid?(nowMs?: number): boolean | Promise<boolean>;
  /**
   * La CAUSE de l'état de l'identité, quand elle est connaissable : `active`,
   * `expired` (jeton porteur arrivé à `exp`) ou `revoked` (révoqué l'emporte sur
   * expiré). Le hub en tire le code de fermeture d'une socket ouverte : `expired` →
   * `TOKEN_EXPIRED_CLOSE_CODE` (4006), sinon `IDENTITY_DEAD_CLOSE_CODE` (4001) —
   * ADR-0021 §S11. Optionnel : absent, `isValid` décide et son `false` vaut 4001
   * (une session ne sait pas dire si elle a expiré ou été détruite).
   */
  status?(nowMs?: number): TokenStatus | Promise<TokenStatus>;
  /**
   * Le compte de la socket existe-t-il toujours, actif, sous le même `id` ?
   * (miroir de `IRealtimeToken.confirmAccount` realtime). Optionnel (absent =
   * confirmé). Relit l'annuaire : payé sur `api.request` seul, jamais au tick.
   */
  confirmAccount?(): Promise<boolean>;
  /**
   * Identité d'admission gelée de la connexion (miroir de
   * `IRealtimeToken.getIdentity` realtime) — ce que reçoit la règle `allow`
   * d'un canal. Absente, la connexion n'entre sur aucun canal à `allow`.
   */
  getIdentity?(): ISubscriberIdentity;
}

/**
 * Données de handshake WS (miroir de `IRealtimeHandshake`) — DTO neutre passé à
 * un authenticator. Cookies déjà parsés en `Map<name, value>`.
 */
export interface IRealtimeHandshake {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly cookies: ReadonlyMap<string, string>;
  readonly url: string;
  readonly remoteAddress: string;
  readonly origin?: string;
  readonly protocols: readonly string[];
}

/**
 * Stratégie d'auth au handshake WS (miroir de `IRealtimeAuthenticator`,
 * pattern Symfony `supports/authenticate`).
 */
export interface IRealtimeAuthenticator {
  readonly name: string;
  supports(handshake: IRealtimeHandshake): boolean;
  authenticate(handshake: IRealtimeHandshake): Promise<IRealtimeToken>;
  onSuccess?(handshake: IRealtimeHandshake, token: IRealtimeToken): void;
  onFailure?(handshake: IRealtimeHandshake, error: Error): void;
}

/**
 * Sélecteur de zone WS (miroir de `IRealtimeAuthenticatorMatcher`) — pattern
 * d'URL (string|RegExp) + vhost optionnel. Parité avec `ISecuredArea.host`.
 */
export interface IRealtimeAuthenticatorMatcher {
  readonly pattern: string | RegExp;
  readonly host?: string;
}

/**
 * Verrou de frame (miroir de `FrameAuthorizer`) — SYNC : `true` = frame
 * autorisée. Lit le token déjà résolu au handshake (0 lecture base par frame).
 *
 * `judgesWrite` : le verrou juge l'écriture distincte d'un canal (ADR-0022 §6,
 * décision 1 quater) ; un hub refuse de démarrer face à un verrou qui ne le
 * déclare pas dès qu'une telle écriture est inscrite.
 *
 * `explain` : la phrase qui dit pourquoi une trame a été refusée, ou `null` —
 * lue par le hub après un refus seulement (chemin froid).
 *
 * `zone` : la zone par laquelle la connexion est entrée, quand elle exige des
 * rôles ; `null` sinon. Ses rôles valent pour tout canal ou action qui ne
 * décide pas lui-même du rôle — comme une route HTTP de la zone. Le hub ne la
 * remet qu'aux trames qui nomment un accès de l'application (jamais `ping`,
 * `unsubscribe`, `api.request`, ce dernier jugé par la zone de SA route).
 *
 * `roleDecidedBy` : qui tranche le rôle d'un nom — règle système (`system`),
 * clause `roles` du nom (`name`), sinon les rôles de la zone (`zone`). Lu
 * par l'introspection seulement (`nodefony inspect realtime`).
 */
export type FrameAuthorizer = ((
  frame: unknown,
  token: IRealtimeToken,
  zone?: ISecurityZone | null,
) => boolean) & {
  readonly judgesWrite?: true;
  readonly explain?: (frame: unknown, token: IRealtimeToken) => string | null;
  readonly roleDecidedBy?: (
    name: string,
    writing: boolean,
  ) => "system" | "name" | "zone";
};

/**
 * Politique d'autorisation d'un canal — déclaration UNIQUE au cœur (`nodefony`), que le
 * hub realtime transporte et que ce module juge. Plus de miroir structurel : la
 * copie dérivait en silence, chacune passant ses propres tests.
 *
 * Résolue au `subscribe`/inbound (chemin froid), comparée au jeton déjà chargé
 * à la poignée de main → 0 lecture base. Deux origines : déclaration MÉTIER
 * (`@RealtimeChannel(nom, politique)`, portée par le hub) et PLATEFORME
 * (`defineSecurityConfig().realtimeChannels` + namespaces système réservés —
 * cf {@link buildFrameAuthorizer}).
 */
export type { IChannelPolicy, IChannelPolicies };

/**
 * Surface consommée du `realtimeService` (miroir partiel de `RealtimeService`) —
 * seulement les seams que security câble/lit au boot et au dispatch. Résolu par
 * nom via le container (`container.get<IRealtimeService>("realtimeService")`).
 */
export interface IRealtimeService {
  /** Seam #2/#3 — enregistre un authenticator pour les handshakes WS matchés. */
  useAuthenticator(
    matcher: IRealtimeAuthenticatorMatcher,
    authenticator: IRealtimeAuthenticator,
  ): void;
  /**
   * Seam #1 — pose le verrou de frame (hot-path `beforeDispatch`).
   *
   * `options.silentProbe` porte la MÊME décision sans rapporter de refus : le
   * `realtime:welcome` interroge N canaux à chaque connexion pour n'annoncer que
   * ce qui est obtenable, et passer par le verrou y écrirait N refus au journal
   * d'audit pour des demandes que personne n'a faites. Optionnel côté appelé :
   * un module realtime d'une version antérieure l'ignore, et l'annonce reste
   * alors ce qu'elle était — jamais une erreur.
   */
  setFrameAuthorizer(
    authorizer: FrameAuthorizer | null,
    options?: { readonly silentProbe?: FrameAuthorizer | null },
  ): void;
  /**
   * Seam #1b — politique de canal **déclarée côté métier** (`@RealtimeChannel`),
   * agrégée par le hub. `null`/absent = aucune politique métier pour ce canal
   * (security retombe alors sur sa politique plateforme/système). Optionnel : un
   * hub d'une version antérieure ne l'expose pas → traité comme `undefined`.
   */
  resolveChannelPolicy?(channel: string): IChannelPolicy | null;
  /**
   * Seam #1b — lecture ET écriture distincte d'un nom, en une résolution
   * (ADR-0022 §6, décision 1 quater). Optionnel : un hub d'une version
   * antérieure ne l'expose pas, et ne porte alors aucune écriture distincte.
   */
  resolveChannelPolicies?(channel: string): IChannelPolicies | null;
  /**
   * Namespaces de canaux **réservés à la plateforme**, tels que le hub les connaît
   * (`syslog:`, `orm:`, `kernel:`…). Le firewall y accroche ses politiques au lieu
   * d'en tenir un second inventaire : deux listes auraient divergé au premier
   * namespace ajouté côté realtime, et le namespace neuf serait resté **sans
   * politique** — un trou silencieux. Le hub possède la liste, la sécurité possède
   * les rôles.
   *
   * Optionnel : un hub d'une version antérieure ne l'expose pas → repli sur la
   * liste locale ({@link RESERVED_FLOOR_PREFIXES}).
   */
  reservedSystemPrefixes?(): readonly string[];
  /**
   * Seam canal SYSTÈME (P6.14 lot 4) — enregistre la factory d'un canal plateforme
   * (`nodefony:audit`) sur le hub, sans qu'aucun controller ne le connaisse. Lazy :
   * le provider est créé au 1ᵉʳ abonné, `dispose` au dernier. Optionnel : un hub
   * d'une version antérieure ne l'expose pas → security s'abstient (canal absent).
   */
  registerSystemChannel?(
    channel: string,
    factory: (
      channel: string,
      publish: (channel: string, payload: unknown) => void,
    ) => (() => void) | null,
  ): void;
}
