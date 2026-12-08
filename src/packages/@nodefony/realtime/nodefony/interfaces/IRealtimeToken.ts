import type { ISubscriberIdentity, TokenStatus } from "nodefony";
/**
 * Jeton realtime — surface MINIMALE de l'identité d'une connexion WebSocket.
 *
 * Sous-ensemble STRICT de `@nodefony/security`'s `IToken` (TypeScript structural
 * typing → toute classe `Token` security l'implémente gratuitement). Le module
 * `@nodefony/realtime` reste ainsi **pur** (zéro dépendance security runtime
 * ni type-only), tout en exposant un contrat partageable.
 *
 * Posé par un {@link IRealtimeAuthenticator} au handshake WS et cacheable côté
 * `RealtimeHub` via la map `peer → token` — les hot-paths (`beforeDispatch`,
 * `onFrameAudit`) le lisent en O(1) sans recalculer l'auth par frame.
 *
 * Zero Trust : un visiteur non authentifié reçoit toujours un token (Anonymous,
 * `isAuthenticated() === false`), jamais `null`.
 *
 * @see IRealtimeAuthenticator
 */
export interface IRealtimeToken {
  /** Type du token (`"anonymous"`, `"jwt"`, `"apikey"`, …) — discriminator stable. */
  readonly type: string;

  /** Identifiant logique de l'utilisateur (`"anonymous"`, `"user-42"`, …). */
  getUserIdentifier(): string;

  /** `true` si l'authentification a réussi (≠ anonyme). */
  isAuthenticated(): boolean;

  /** Rôles **plats** (sans hiérarchie résolue) — utilisés par les voters P6. */
  getRoles(): string[];

  /**
   * Scopes accordés (clés API / OAuth) — axe **distinct** des rôles RBAC.
   * Ex. `["chat:write", "presence:read"]`. `[]` si aucun.
   */
  getScopes(): string[];

  /** Lecture d'un attribut arbitraire (claims JWT, `tenantId`, providerId…). */
  // Contrat PUBLIC, jumeau de `IToken.getAttribute` (@nodefony/security) : les
  // appelants écrivent `getAttribute<string>("jti")`. Retirer `T` casserait leur
  // compilation — c'est une rupture d'API, réservée à une majeure.
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- accesseur typé par l'appelant : retirer `T` casserait l'API publique
  getAttribute<T = unknown>(key: string): T | undefined;

  /**
   * Re-valide l'identité À L'USAGE (Zero Trust) : `true` si le token est encore
   * légitime, `false` s'il est PÉRIMÉ (session détruite, ou un AUTRE compte s'est
   * connecté depuis sur la même socket partagée). Optionnel — un token qui porte
   * sa propre validité (Anonyme, JWT à `exp`) n'en a pas besoin (**absent =
   * considéré valide**).
   *
   * Appelé par le pont `api.request` AVANT toute action data plane : une
   * WebSocket survit à sa session (le token est figé au handshake), donc une
   * identité périmée ne doit JAMAIS servir une requête data plane sensible.
   * Async (peut relire un store de session) ; gardé HORS du hot-path temps réel
   * (publish/subscribe), payé seulement sur `api.request`.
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
   * Le COMPTE qui a ouvert la socket existe-t-il toujours, actif, et est-ce
   * bien le même ? `false` si le compte a disparu, a été désactivé ou
   * verrouillé, ou si un AUTRE compte a repris son identifiant (suppression
   * hors framework puis recréation). Optionnel — absent = considéré confirmé.
   *
   * Distinct d'{@link isValid} parce que son coût l'est : il relit l'annuaire
   * des comptes (une lecture, comme une requête HTTP en zone), là où
   * `isValid` ne lit qu'un store de jetons ou de sessions. Appelé par le pont
   * `api.request` SEULEMENT, jamais par la re-validation périodique du hub —
   * qui le paierait pour chaque socket ouverte, à chaque tour.
   */
  confirmAccount?(): Promise<boolean>;

  /**
   * Identité d'ADMISSION de la connexion — la donnée plate que reçoit la règle `allow` d'un canal, construite UNE fois et gelée.
   *
   * Rend toujours la MÊME référence : elle est lue au `welcome` puis à chaque
   * admission, jamais recalculée. Optionnelle pour un authentificateur tiers ;
   * absente, la connexion n'entre sur AUCUN canal qui déclare `allow` (refus
   * `forbidden` et une ligne de journal) — jamais un `id` déduit de
   * {@link getUserIdentifier}, qui est un login et se réattribue
   * (ADR-0021 §S10).
   */
  getIdentity?(): ISubscriberIdentity;
}
