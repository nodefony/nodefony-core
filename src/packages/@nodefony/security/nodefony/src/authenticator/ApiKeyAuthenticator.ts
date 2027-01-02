import type { Container, IAccessKeyUsage, IAccessPrincipal } from "nodefony";
import type { ContextType } from "@nodefony/http";
import { canonicalResourceUri } from "nodefony";
import type { IUser, IUserProvider } from "@nodefony/user";
import type { IAuthenticator } from "../../contracts/IAuthenticator";
import type { IToken } from "../../contracts/IToken";
import type {
  IAccessTokenRecord,
  ITokenStore,
} from "../../contracts/ITokenStore";
import { AuthenticationError } from "../../errors/AuthenticationError";
import type { RoleHierarchyWalker } from "../RoleHierarchyWalker";
import {
  ACCOUNT_ID_CLAIM,
  ACCOUNT_ID_KEY,
  CREDENTIALS_VERSION_CLAIM,
  CREDENTIALS_VERSION_KEY,
  loadBoundAccount,
} from "../accountBinding";
import { ScopeGrantPolicy, refusedScopes } from "../token/scopeGrants";
import { UserToken } from "../token/UserToken";
import { issuedBeforeThreshold } from "../token/tokenStatus";
import { looksLikeApiKey, parseApiKey } from "../apikey/apiKeyFormat";
import { bearerToken } from "./bearer";

// Message UNIFORME (anti-énumération) — la cause fine (forme, inconnue, révoquée,
// expirée, sujet banni) part en log d'audit, jamais au client (RFC 6750 §3.1 :
// `invalid_token` → 401, posé par le firewall).
const INVALID_TOKEN = "Invalid token";

/**
 * Marqueur interne posé par `authenticate()` et consommé par `onSuccess()` :
 * l'horodatage à inscrire, quand la fenêtre de throttle est dépassée. Il ne
 * traverse jamais le pipeline — l'attribut vit sur le token de la requête.
 */
const MARK_USED_AT = "apiKeyMarkUsedAt";

/**
 * Émetteur des principaux établis par une clé d'API.
 *
 * Une clé n'a pas d'`iss` : elle est lue dans le registre de l'application. Un
 * nom PROPRE, distinct de l'émetteur des jetons, garde la paire `(iss, sub)`
 * parlante dans l'audit et aiguille la résolution du compte — sans jamais
 * confondre une clé et un jeton du même sujet.
 */
export const API_KEY_ISSUER = "urn:nodefony:api-key";

/** Paramètres effectifs d'un {@link ApiKeyAuthenticator} (dérivés de la config). */
export interface IApiKeyAuthenticatorRuntime {
  /** Marque des clés (`apiKeys.prefix`) — discrimine un PAT d'un JWT. */
  prefix: string;
  /** Coalescence d'écriture `lastUsedAt` (s) — 0 = écrit à chaque usage. */
  lastUsedThrottleS: number;
  /**
   * Politique `grantableScopes` compilée — rejouée à chaque présentation d'une
   * clé à une ressource protégée. Absente : seule la règle d'administration du
   * framework s'applique.
   */
  scopeGrants?: ScopeGrantPolicy;
  /** Journal d'une trace d'usage perdue hors d'une requête de zone. */
  log?: (message: string) => void;
}

/** Une clé qui vient d'être vérifiée, et le compte qu'elle ouvre. */
interface IVerifiedKey {
  readonly record: IAccessTokenRecord;
  readonly user: IUser;
  /** Horodatage à inscrire comme dernier usage, ou `null` (fenêtre en cours). */
  readonly markUsedAt: number | null;
}

/**
 * Authentification par **clé API personnelle (PAT, P6.12)** présentée en
 * `Authorization: Bearer <prefix>_…` (RFC 6750). Réservée API/CI/scripts — le web
 * utilise la session BFF.
 *
 * Un PAT est un **bearer opaque** (≠ JWT auto-porté) : sa vérité vit côté serveur
 * (`ITokenStore`), donc il est **révocable immédiatement**. Discrimination du
 * JWT : le PAT porte le préfixe `<prefix>_` (le JWT a la structure compacte
 * `a.b.c`) → les deux authenticators cohabitent dans une même zone.
 *
 * Défenses :
 *  - **forme + CRC validés AVANT tout accès au store** ({@link parseApiKey}) →
 *    une valeur malformée n'atteint jamais la base (anti-DoS) ;
 *  - lookup par **hash** (`sha256`) — le secret n'existe nulle part au repos ;
 *  - **révocation** immédiate (`revokedAt`) + **expiration** (`expiresAt`) +
 *    **ban en masse** du porteur (`invalidBefore` vs `createdAt`) ;
 *  - **sujet revérifié** à chaque requête (`loadUserByIdentifier` → disparu/
 *    inactif/verrouillé = rejet) — rôles **frais** (révocation effective) ;
 *  - message d'échec **uniforme** (anti-énumération).
 *
 * Dépendances (store, userProvider) résolues **paresseusement** du container.
 */
export class ApiKeyAuthenticator implements IAuthenticator {
  readonly name = "apikey";
  readonly #container: Container;
  readonly #prefix: string;
  readonly #throttleMs: number;
  readonly #scopeGrants: ScopeGrantPolicy;
  readonly #log: ((message: string) => void) | null;
  #store: ITokenStore | null = null;
  #userProvider: IUserProvider | null = null;

  /**
   * @param container - container DI (résolution lazy de `tokenStore`/`users`).
   * @param runtime - préfixe + throttle effectifs (dérivés de `config.apiKeys`).
   */
  constructor(container: Container, runtime: IApiKeyAuthenticatorRuntime) {
    this.#container = container;
    this.#prefix = runtime.prefix;
    this.#throttleMs = Math.max(0, runtime.lastUsedThrottleS) * 1000;
    this.#scopeGrants = runtime.scopeGrants ?? new ScopeGrantPolicy();
    this.#log = runtime.log ?? null;
  }

  /** Cette valeur a-t-elle la forme d'une clé de l'application ? (sans lecture du store) */
  recognizes(token: string): boolean {
    return looksLikeApiKey(token, this.#prefix);
  }

  /** La requête porte-t-elle un `Authorization: Bearer <prefix>_…` ? (test bon marché) */
  supports(context: ContextType): boolean {
    const auth = context.request?.headers.authorization;
    if (typeof auth !== "string") return false;
    const token = bearerToken(auth);
    return token !== null && looksLikeApiKey(token, this.#prefix);
  }

  /** Extrait la valeur brute (non vérifiée) → portée par un `UserToken` type `"apikey"`. */
  createToken(context: ContextType): Promise<IToken> {
    const auth = context.request?.headers.authorization;
    return Promise.resolve(new UserToken("apikey", bearerToken(auth) ?? ""));
  }

  /**
   * Valide la clé (forme+CRC, puis store) et résout le sujet — ou lève un 401 au
   * message uniforme.
   *
   * Une clé liée à une ressource protégée n'ouvre AUCUNE zone : elle a été
   * donnée à un agent pour une porte, pas pour l'API entière.
   *
   * @throws AuthenticationError (401) — clé malformée/inconnue/révoquée/expirée,
   *   ou sujet disparu/banni.
   * @throws Error (câblage : store/users absents) — loggée ERROR par le firewall
   *   puis 401 fail-closed (rien ne fuite au client).
   */
  async authenticate(token: IToken): Promise<IToken> {
    const raw = token.getCredentials();
    if (typeof raw !== "string" || raw.length === 0) {
      throw new AuthenticationError(INVALID_TOKEN);
    }
    const { record, user, markUsedAt } = await this.#verify(raw, null);
    // « Last used » : la DÉCISION est prise à la lecture du record, l'ÉCRITURE
    // part dans `onSuccess`, seul endroit qui reçoit le contexte — donc l'IP et
    // l'agent. Écrire ici forçait `markUsed(id, { at })`, qui remet ces deux
    // colonnes à `null`.
    if (markUsedAt !== null) token.setAttribute(MARK_USED_AT, markUsedAt);

    const ut = token as UserToken;
    ut.promote(user);
    ut.setAttribute("scopes", [...record.scopes]);
    ut.setAttribute("apiKeyId", record.id);
    ut.setAttribute("tenantId", record.tenantId);
    return ut;
  }

  /**
   * Vérifie une clé présentée à une ressource protégée — une porte MCP, pas une
   * zone.
   *
   * Les MÊMES règles que {@link authenticate}, par la même fonction ; seule la
   * liaison diffère : la clé doit avoir été émise pour CETTE ressource
   * (RFC 8707). Une clé sans ressource, ou liée à une autre, est refusée.
   *
   * 🔴 Les scopes sont REJUGÉS sur les rôles actuels du compte. Dans une zone,
   * les rôles restent ceux du compte et le scope ne fait que borner ; à une
   * porte, le scope est la SEULE autorité. Une clé vit des mois : sans ce
   * contrôle, un compte rétrogradé garderait le pouvoir qu'il avait à
   * l'émission.
   *
   * @param raw - la clé présentée, brute
   * @param audiences - les URI de la ressource qui la reçoit
   * @param usage - provenance de l'appel, inscrite comme dernier usage
   * @returns le principal établi, ou `null` pour tout refus
   * @throws Error si le câblage manque (store, annuaire) — la porte le traduit
   *   en `503`, jamais en clé acceptée
   */
  async verifyForResource(
    raw: string,
    audiences: readonly string[],
    usage?: IAccessKeyUsage,
  ): Promise<IAccessPrincipal | null> {
    let verified: IVerifiedKey;
    try {
      verified = await this.#verify(raw, audiences);
    } catch (error) {
      if (error instanceof AuthenticationError) return null;
      throw error;
    }
    const { record, user, markUsedAt } = verified;
    if (markUsedAt !== null) {
      try {
        await this.#resolveStore().markUsed(record.id, {
          at: markUsedAt,
          ip: usage?.ip,
          userAgent: usage?.userAgent,
        });
      } catch (error) {
        // Une trace perdue ne retire pas un accès légitime, mais elle se dit.
        this.#log?.(
          `apikey: trace d'usage non enregistrée (${record.id}) — ${String(error)}`,
        );
      }
    }
    const refused = refusedScopes(
      record.scopes,
      user.roles,
      this.#scopeGrants,
      this.#container.get<RoleHierarchyWalker>("roleHierarchy") ?? null,
    );
    return {
      issuer: API_KEY_ISSUER,
      subject: record.subjectId,
      scopes: record.scopes.filter(
        (scope) => !refused.some((refusal) => refusal.scope === scope),
      ),
      expiresAt:
        record.expiresAt === null
          ? undefined
          : Math.floor(record.expiresAt / 1000),
      issuedAt: Math.floor(record.createdAt / 1000),
      tokenId: record.id,
      claims: {
        [ACCOUNT_ID_CLAIM]: record.metadata[ACCOUNT_ID_KEY],
        [CREDENTIALS_VERSION_CLAIM]: record.metadata[CREDENTIALS_VERSION_KEY],
      },
    };
  }

  /**
   * Recharge le compte d'un principal établi par {@link verifyForResource} —
   * pour un outil qui agit au nom du titulaire de la clé.
   *
   * @param principal - principal d'une clé de cette application
   * @returns le compte, ou `null` s'il n'est pas (ou plus) celui de la clé
   * @throws Error si l'annuaire des comptes n'est pas câblé
   */
  resolveAccount(principal: IAccessPrincipal): Promise<IUser | null> {
    if (principal.issuer !== API_KEY_ISSUER || !principal.subject) {
      return Promise.resolve(null);
    }
    return loadBoundAccount(
      this.#resolveUserProvider(),
      principal.subject,
      principal.claims?.[ACCOUNT_ID_CLAIM],
      principal.claims?.[CREDENTIALS_VERSION_CLAIM],
    );
  }

  /**
   * Les règles communes à une zone et à une ressource protégée.
   *
   * @param raw - la clé brute
   * @param audiences - la ressource qui la reçoit, ou `null` pour une zone
   * @throws AuthenticationError — tout refus, au message uniforme
   */
  async #verify(
    raw: string,
    audiences: readonly string[] | null,
  ): Promise<IVerifiedKey> {
    // Forme + checksum AVANT le store (anti-DoS) — null = malformée/CRC invalide.
    const parsed = parseApiKey(raw, this.#prefix);
    if (parsed === null) {
      throw new AuthenticationError(INVALID_TOKEN);
    }

    const store = this.#resolveStore();
    const record = await store.findByHash(parsed.secretHash);
    const now = Date.now();
    if (
      record?.kind !== "pat" ||
      record.revokedAt !== null ||
      (record.expiresAt !== null && record.expiresAt <= now)
    ) {
      throw new AuthenticationError(INVALID_TOKEN);
    }
    // Liaison à une ressource (RFC 8707), dans les DEUX sens : une clé de porte
    // n'ouvre pas une zone, une clé de zone n'ouvre pas une porte. La clé porte
    // la forme canonique ; la porte peut écrire la sienne avec une barre finale.
    if (
      audiences === null
        ? record.audience.length > 0
        : !audiences.some((uri) =>
            record.audience.includes(canonicalResourceUri(uri)),
          )
    ) {
      throw new AuthenticationError(INVALID_TOKEN);
    }
    // Ban en masse du porteur (logout global) : une clé émise avant le seuil est
    // rejetée sans attendre son expiration.
    const invalidBefore = await store.getInvalidBefore(record.subjectId);
    if (issuedBeforeThreshold(record.createdAt, invalidBefore)) {
      throw new AuthenticationError(INVALID_TOKEN);
    }

    // Sujet revérifié (rôles frais) — disparu, inactif, verrouillé, ou simple
    // homonyme d'un ancien titulaire = rejet.
    const user = await loadBoundAccount(
      this.#resolveUserProvider(),
      record.subjectId,
      record.metadata[ACCOUNT_ID_KEY],
      record.metadata[CREDENTIALS_VERSION_KEY],
    );
    if (user === null) throw new AuthenticationError(INVALID_TOKEN);

    // Aucune écriture sur le chemin chaud tant que la fenêtre n'est pas dépassée.
    const last = record.lastUsedAt;
    const due =
      this.#throttleMs === 0 || last === null || now - last >= this.#throttleMs;
    return { record, user, markUsedAt: due ? now : null };
  }

  /**
   * Inscrit la trace d'usage de la clé — horodatage, IP et agent.
   *
   * C'est ici, et pas dans `authenticate()`, parce que c'est ici qu'on reçoit
   * le contexte. La provenance se lit par les ACCESSEURS proxy-aware des
   * contextes concrets (`getRemoteAddress()` dépouille `X-Forwarded-For` selon
   * `trustProxy`), absents du type de base — duck-typing optionnel, même
   * approche que `AuthFlow.#openSession()`.
   *
   * Rien n'est écrit si `authenticate()` n'a pas posé le marqueur : la fenêtre
   * de throttle n'était pas dépassée, et le hot path reste sans écriture.
   */
  async onSuccess(context: ContextType, token: IToken): Promise<void> {
    const at = token.getAttribute<number>(MARK_USED_AT);
    if (at === undefined) {
      return;
    }
    const id = token.getAttribute<string>("apiKeyId");
    if (id === undefined) {
      return;
    }
    const provenance = context as {
      getRemoteAddress?: () => string | null | undefined;
      getUserAgent?: () => string | undefined;
    };
    let ip: string | undefined;
    let userAgent: string | undefined;
    try {
      ip = provenance.getRemoteAddress?.() ?? undefined;
      userAgent = provenance.getUserAgent?.();
    } catch {
      /* best-effort : la traçabilité ne fait jamais échouer une authentification */
    }
    try {
      await this.#resolveStore().markUsed(id, { at, ip, userAgent });
    } catch (e) {
      // Une trace d'audit perdue ne doit pas retirer un accès légitime — mais
      // elle ne disparaît pas en silence (fail-soft ANNONCÉ). Le journal passe
      // par le contexte, qui est un Service ; l'authenticator n'en est pas un.
      context.log(
        `apikey: trace d'usage non enregistrée (${id}) — ${String(e)}`,
        "WARNING",
      );
    }
  }

  /** Slot audit (P6.14) — le 401 + challenge sont posés par le firewall. */
  onFailure(_context: ContextType, _error: Error): Promise<void> {
    return Promise.resolve();
  }

  /** Challenge RFC 6750/7235 posé par le firewall sur les 401 de la zone. */
  challenge(): string {
    return "Bearer";
  }

  #resolveStore(): ITokenStore {
    if (this.#store === null) {
      const store = this.#container.get<ITokenStore>("tokenStore");
      if (!store) {
        throw new Error(
          "ApiKeyAuthenticator: service 'tokenStore' absent du container — " +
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
          "ApiKeyAuthenticator: aucun service 'users' (IUserProvider) dans le " +
            "container — enregistrer un UserService au boot de l'application.",
        );
      }
      this.#userProvider = provider;
    }
    return this.#userProvider;
  }
}

export default ApiKeyAuthenticator;
