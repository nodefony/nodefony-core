import { canonicalIssuer } from "nodefony";
import type { Container, IAccessPrincipal } from "nodefony";
import type { ContextType } from "@nodefony/http";
import type { IUser, IUserProvider } from "@nodefony/user";
import type * as Jose from "jose";
import type { IAuthenticator } from "../../contracts/IAuthenticator";
import type { IToken } from "../../contracts/IToken";
import type { IJwtKeystore } from "../../contracts/IJwtKeystore";
import type { ITokenStore } from "../../contracts/ITokenStore";
import { AuthenticationError } from "../../errors/AuthenticationError";
import { UserToken } from "../token/UserToken";
import { issuedBeforeThreshold } from "../token/tokenStatus";
import { defaultAudience, type IJwtRuntime } from "../token/jwtRuntime";
import {
  CLOCK_TOLERANCE_S,
  REQUIRED_TIME_CLAIMS,
  isIssuedInFuture,
} from "../token/tokenTimeClaims";
import { refusedScopes, ScopeGrantPolicy } from "../token/scopeGrants";
import type { RoleHierarchyWalker } from "../RoleHierarchyWalker";
import { bearerToken } from "./bearer";
import { peekIssuer } from "./peekIssuer";
import {
  ACCOUNT_ID_CLAIM,
  CREDENTIALS_VERSION_CLAIM,
  loadBoundAccount,
} from "../accountBinding";

// Scheme Bearer (RFC 6750 §2.1), case-insensitive, capture le token.

// Structure JWS compacte (RFC 7515 §3.1 / RFC 7519 §3) : 3 segments base64url
// séparés par des points (3ᵉ vide toléré → `alg=none` reste routé vers jose qui
// le rejette). Discrimine un JWT d'un bearer opaque (clé API `<prefix>_…`, sans
// point) → JwtAuthenticator et ApiKeyAuthenticator cohabitent dans une zone.
const COMPACT_JWS = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;

// Message UNIFORME — la cause fine (expiré, aud, signature, sujet banni) part
// dans les logs d'audit, jamais au client (anti-énumération / anti-oracle).
const INVALID_TOKEN = "Invalid token";

// Attribut du token qui porte la ressource de la zone, de `createToken` à
// `authenticate`.
const AUDIENCE = "audience";

type GetKey = ReturnType<typeof Jose.createLocalJWKSet>;

/**
 * Authentification par **JWT Bearer** (RFC 6750) — réservée API service↔service /
 * agents (le web utilise la session BFF). Vérifie un access token EdDSA signé par
 * le {@link IJwtKeystore} du serveur.
 *
 * Défenses **dures** (RFC 8725 JWT BCP, prouvées en test) :
 *  - **allowlist d'algorithmes** côté serveur (`["EdDSA"]`) — l'algo n'est JAMAIS
 *    choisi d'après l'en-tête du token (§3.1) ; `alg=none` jamais accepté par jose.
 *  - **clé par `kid` depuis le keyset LOCAL** (`createLocalJWKSet`) — jamais
 *    `jku`/`jwk` de l'en-tête (injection de clé / SSRF, §3.5).
 *  - **`aud` (§3.9) + `iss` (§3.8) obligatoires** + `typ:"at+jwt"` (§3.11, sépare
 *    access et refresh) + `exp`/`nbf` (jose). L'audience est celle de la ZONE
 *    (`resource`, ou l'audience par défaut), jamais toute la liste `jwt.audiences`.
 *  - **révocation** : denylist `jti` + seuil `invalidBefore` par porteur (le JWT
 *    est auto-porté et non révocable sans état serveur).
 *  - **sujet revérifié** (§3.10) : `loadUserByIdentifier(sub)` → compte disparu,
 *    inactif ou verrouillé = rejet.
 *
 * Dépendances (keystore, store, userProvider) résolues **paresseusement** du
 * container au premier usage (cold path) ; jose importé **lazy** (dep lourde).
 */
export class JwtAuthenticator implements IAuthenticator {
  readonly name = "jwt";
  readonly #container: Container;
  readonly #runtime: IJwtRuntime;
  readonly #scopeGrants: ScopeGrantPolicy;
  #jose: typeof Jose | null = null;
  #getKey: GetKey | null = null;
  #keystore: IJwtKeystore | null = null;
  #store: ITokenStore | null = null;
  #userProvider: IUserProvider | null = null;

  /**
   * @param container - container DI (résolution lazy de `jwtKeystore`/`tokenStore`/`users`).
   * @param runtime - paramètres JWT effectifs (iss/aud/ttl) partagés avec l'émetteur.
   * @param scopeGrants - politique de `grantableScopes`, relue à chaque
   *   présentation du jeton à une ressource.
   */
  constructor(
    container: Container,
    runtime: IJwtRuntime,
    scopeGrants: ScopeGrantPolicy = new ScopeGrantPolicy(),
  ) {
    this.#container = container;
    this.#runtime = runtime;
    this.#scopeGrants = scopeGrants;
  }

  /**
   * La requête porte-t-elle un `Authorization: Bearer <jws>` émis par NOUS ?
   *
   * L'émetteur revendiqué est lu sans être vérifié ({@link peekIssuer}) et sert
   * uniquement à AIGUILLER : `ExternalJwtAuthenticator` reconnaît la même forme
   * de credential pour les jetons d'un serveur d'autorisation tiers. Sans ce
   * discriminant, en mode `first`, le premier des deux listés dans la zone
   * capturerait les deux familles et refuserait la moitié des jetons — l'ordre
   * de la configuration deviendrait une décision de sécurité, dont l'erreur ne
   * se verrait qu'en production.
   *
   * Un jeton dont l'émetteur est illisible reste pris en charge ici : c'est un
   * jeton maison malformé, que la vérification refusera en le disant, plutôt
   * qu'un credential qui disparaîtrait sans laisser de trace.
   */
  supports(context: ContextType): boolean {
    const auth = context.request?.headers.authorization;
    if (typeof auth !== "string") return false;
    const token = bearerToken(auth);
    if (token === null || !COMPACT_JWS.test(token)) return false;
    const issuer = peekIssuer(token);
    return issuer === null || issuer === this.#runtime.issuer;
  }

  /**
   * Extrait le token brut (non vérifié) → porté par un `UserToken` type `"jwt"`,
   * avec la ressource de la zone quand elle en déclare une.
   *
   * L'audience transite par le token parce que `authenticate()` ne reçoit pas
   * le contexte (même patron que `ExternalJwtAuthenticator`). Rien n'est posé
   * pour une zone sans ressource : l'audience par défaut s'y applique.
   */
  createToken(context: ContextType): Promise<IToken> {
    const auth = context.request?.headers.authorization;
    const token = new UserToken("jwt", bearerToken(auth) ?? "");
    // Le contexte ne connaît que `ISecurityZone` (contrat de http) ; la
    // ressource est un champ de la zone de security, vérifié et non affirmé.
    const zone = context.security;
    if (
      zone &&
      "resource" in zone &&
      typeof zone.resource === "string" &&
      zone.resource.length > 0
    ) {
      token.setAttribute(AUDIENCE, zone.resource);
    }
    return Promise.resolve(token);
  }

  /**
   * Vérifie la signature + les claims du JWT, applique la révocation et résout le
   * sujet — ou lève un 401 au message uniforme.
   *
   * L'audience exigée est celle de la ZONE, jamais la liste blanche d'émission
   * entière (RFC 8707, RFC 9068 §4) : la `resource` de la zone si elle en
   * déclare une, sinon l'audience par défaut — l'application elle-même. Un
   * jeton émis pour la porte MCP, ou pour la ressource d'une autre zone, figure
   * dans `jwt.audiences` sans pour autant ouvrir celle-ci.
   *
   * @throws AuthenticationError (401) — token absent/invalide/expiré/révoqué, ou
   *   sujet disparu/banni.
   * @throws Error (câblage : keystore/store/users absents) — logguée ERROR par le
   *   firewall puis 401 fail-closed (rien ne fuite au client).
   */
  async authenticate(token: IToken): Promise<IToken> {
    const raw = token.getCredentials();
    if (typeof raw !== "string" || raw.length === 0) {
      throw new AuthenticationError(INVALID_TOKEN);
    }
    const audience =
      token.getAttribute<string>(AUDIENCE) ?? defaultAudience(this.#runtime);
    const { user, payload } = await this.#verify(raw, audience);
    return this.#promote(token, user, payload);
  }

  /**
   * Vérifie un jeton émis par CETTE application pour une ressource protégée
   * nommée par l'appelant — la porte d'une ressource (RFC 8707), pas une zone.
   *
   * Les MÊMES règles que {@link authenticate}, appliquées par la même fonction :
   * signature par le keyset local, `iss`, `typ: at+jwt`, révocation ciblée
   * (`jti`) et en masse (`invalidBefore`), compte encore actif. Seule
   * l'audience diffère : c'est celle de la ressource qui appelle, et elle est
   * exigée. Un jeton révoqué, ou celui d'un compte désactivé, n'ouvre donc pas
   * plus une porte MCP qu'une route — ce que la vérification par le seul jeu de
   * clés publiques laissait passer jusqu'à l'expiration.
   *
   * 🔴 Les scopes sont REJUGÉS sur les rôles actuels du compte, comme pour une
   * clé d'API ({@link refusedScopes}) : à une porte, le scope est la SEULE
   * autorité, et un compte rétrogradé garderait sinon ses droits jusqu'à
   * l'expiration du jeton.
   *
   * @param raw - le jeton présenté, brut
   * @param audience - l'URI canonique de la ressource qui le reçoit
   * @returns le principal établi, ou `null` pour tout refus (contrat
   *   `IAccessTokenVerifier` : un refus n'est jamais une exception)
   * @throws Error si le câblage manque (keystore, store, annuaire) — la porte
   *   le traduit en `503`, jamais en jeton accepté
   */
  async verifyForResource(
    raw: string,
    audience: string,
  ): Promise<IAccessPrincipal | null> {
    let verified: { user: IUser; payload: Jose.JWTPayload };
    try {
      verified = await this.#verify(raw, audience);
    } catch (error) {
      if (error instanceof AuthenticationError) return null;
      throw error;
    }
    const { payload, user } = verified;
    const scope = payload.scope;
    const signed =
      typeof scope === "string" && scope.length > 0 ? scope.split(" ") : [];
    const refused = refusedScopes(
      signed,
      user.roles,
      this.#scopeGrants,
      this.#container.get<RoleHierarchyWalker>("roleHierarchy") ?? null,
    );
    return {
      issuer: this.#resourceIssuer(),
      subject: payload.sub,
      scopes:
        refused.length === 0
          ? signed
          : signed.filter(
              (name) => !refused.some((refusal) => refusal.scope === name),
            ),
      expiresAt: payload.exp,
      issuedAt: payload.iat,
      tokenId: payload.jti,
      claims: payload,
    };
  }

  /**
   * La vérification entière d'un jeton maison — UNE implémentation, pour la
   * zone ({@link authenticate}) comme pour la ressource
   * ({@link verifyForResource}).
   *
   * @throws AuthenticationError pour tout refus (message uniforme)
   * @throws Error si le câblage manque
   */
  async #verify(
    raw: string,
    audience: string | string[],
  ): Promise<{ user: IUser; payload: Jose.JWTPayload }> {
    const jose = (this.#jose ??= await import("jose"));
    // Résolution du keyset HORS du try crypto : une absence de câblage doit
    // remonter en Error (loggée ERROR), pas être masquée en « token invalide ».
    const getKey = await this.#ensureGetKey(jose);

    let payload: Jose.JWTPayload;
    try {
      const result = await jose.jwtVerify(raw, getKey, {
        algorithms: ["EdDSA"], // allowlist (RFC 8725 §3.1) — alg=none/confusion rejetés
        issuer: this.#runtime.issuer, // §3.8
        audience, // §3.9 (MUST)
        typ: "at+jwt", // §3.11 — un refresh présenté comme access est rejeté
        requiredClaims: [...REQUIRED_TIME_CLAIMS], // RFC 9068 §2.2
      });
      payload = result.payload;
    } catch {
      // Signature, alg, exp, nbf, aud/iss, typ, kid inconnu → 401 uniforme.
      throw new AuthenticationError(INVALID_TOKEN);
    }
    // Un `iat` futur échapperait à `invalidBefore`. La tolérance couvre l'écart
    // d'horloge entre l'exemplaire qui a signé et celui qui vérifie.
    if (
      isIssuedInFuture(
        payload,
        Math.floor(Date.now() / 1000),
        CLOCK_TOLERANCE_S,
      )
    ) {
      throw new AuthenticationError(INVALID_TOKEN);
    }

    const sub = payload.sub;
    const jti = payload.jti;
    if (typeof sub !== "string" || typeof jti !== "string") {
      throw new AuthenticationError(INVALID_TOKEN);
    }

    // Révocation : ciblée (denylist jti) + en masse (logout global / ban du sujet).
    const store = this.#resolveStore();
    if (await store.isJtiDenied(jti)) {
      throw new AuthenticationError(INVALID_TOKEN);
    }
    const invalidBefore = await store.getInvalidBefore(sub);
    if (
      issuedBeforeThreshold(
        typeof payload.iat === "number" ? payload.iat * 1000 : null,
        invalidBefore,
      )
    ) {
      throw new AuthenticationError(INVALID_TOKEN);
    }

    // Sujet valide à la réception (RFC 8725 §3.10) — disparu, inactif,
    // verrouillé, ou jeton émis pour un autre compte du même nom = rejet.
    const user = await loadBoundAccount(
      this.#resolveUserProvider(),
      sub,
      payload[ACCOUNT_ID_CLAIM],
      payload[CREDENTIALS_VERSION_CLAIM],
    );
    if (user === null) throw new AuthenticationError(INVALID_TOKEN);
    return { user, payload };
  }

  /**
   * Recharge le compte que désigne un principal établi par
   * {@link verifyForResource} — pour une ressource protégée qui fait agir un
   * outil au nom du propriétaire du jeton.
   *
   * La MÊME règle que la zone ({@link loadBoundAccount}), rejouée sur les
   * revendications du principal : le vérificateur ne garde pas le compte qu'il
   * a lu, et une seconde lecture de l'annuaire est le coût accepté d'un outil
   * qui la demande — les autres ne la paient pas.
   *
   * @param principal - principal d'un jeton émis par CETTE application
   * @returns le compte, ou `null` s'il n'est pas (ou plus) celui du jeton
   * @throws Error si l'annuaire des comptes n'est pas câblé
   */
  resolveAccount(principal: IAccessPrincipal): Promise<IUser | null> {
    const subject = principal.subject;
    if (
      principal.issuer !== this.#resourceIssuer() ||
      typeof subject !== "string" ||
      subject.length === 0
    ) {
      return Promise.resolve(null);
    }
    return loadBoundAccount(
      this.#resolveUserProvider(),
      subject,
      principal.claims?.[ACCOUNT_ID_CLAIM],
      principal.claims?.[CREDENTIALS_VERSION_CLAIM],
    );
  }

  /** Slot audit (J4b). */
  onSuccess(_context: ContextType, _token: IToken): Promise<void> {
    return Promise.resolve();
  }

  /** Slot audit (J4b) — le 401 + challenge sont posés par le firewall. */
  onFailure(_context: ContextType, _error: Error): Promise<void> {
    return Promise.resolve();
  }

  /** Challenge RFC 6750/7235 posé par le firewall sur les 401 de la zone. */
  challenge(): string {
    return "Bearer";
  }

  /**
   * L'émetteur que portent les principaux de {@link verifyForResource} — et
   * donc celui qu'un principal doit porter pour être un jeton maison.
   */
  #resourceIssuer(): string {
    try {
      return canonicalIssuer(this.#runtime.issuer);
    } catch {
      // Émetteur par défaut (`"nodefony"`) : pas une URL, donc pas de forme
      // canonique — il reste l'identifiant contre lequel la signature a été
      // vérifiée, ce que le contrat exige.
      return this.#runtime.issuer;
    }
  }

  /** Construit (une fois) le résolveur de clé par `kid` depuis le JWKS public. */
  async #ensureGetKey(jose: typeof Jose): Promise<GetKey> {
    if (this.#getKey !== null) return this.#getKey;
    const jwks = await this.#resolveKeystore().getPublicJWKS();
    return (this.#getKey = jose.createLocalJWKSet(jwks));
  }

  /** Promeut le token : utilisateur vérifié + scopes/claims posés en attributs. */
  #promote(token: IToken, user: IUser, payload: Jose.JWTPayload): IToken {
    const ut = token as UserToken;
    ut.promote(user);
    const scope = payload.scope;
    const scopes =
      typeof scope === "string" && scope.length > 0 ? scope.split(" ") : [];
    ut.setAttribute("scopes", scopes);
    ut.setAttribute("jti", payload.jti);
    ut.setAttribute("claims", payload);
    // Même attribut que `ExternalJwtAuthenticator` : une route servie par une
    // zone `["jwt", "external-jwt"]` lit `issuer` sans savoir lequel a parlé.
    ut.setAttribute("issuer", payload.iss);
    return ut;
  }

  #resolveKeystore(): IJwtKeystore {
    if (this.#keystore === null) {
      const ks = this.#container.get<IJwtKeystore>("jwtKeystore");
      if (!ks) {
        throw new Error(
          "JwtAuthenticator: service 'jwtKeystore' absent du container — " +
            "le TokenService de @nodefony/security doit être chargé.",
        );
      }
      this.#keystore = ks;
    }
    return this.#keystore;
  }

  #resolveStore(): ITokenStore {
    if (this.#store === null) {
      const store = this.#container.get<ITokenStore>("tokenStore");
      if (!store) {
        throw new Error(
          "JwtAuthenticator: service 'tokenStore' absent du container — " +
            "le TokenService de @nodefony/security doit être chargé.",
        );
      }
      this.#store = store;
    }
    return this.#store;
  }

  #resolveUserProvider(): IUserProvider {
    if (this.#userProvider === null) {
      const provider = this.#container.get<IUserProvider>("users");
      if (!provider) {
        throw new Error(
          "JwtAuthenticator: aucun service 'users' (IUserProvider) dans le " +
            "container — enregistrer un UserService au boot de l'application.",
        );
      }
      this.#userProvider = provider;
    }
    return this.#userProvider;
  }
}

export default JwtAuthenticator;
