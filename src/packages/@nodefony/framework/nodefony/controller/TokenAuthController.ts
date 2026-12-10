import type { Module } from "nodefony";
import type { ContextType, HTTPMethod } from "@nodefony/http";
import Router from "../service/router";
import SecurityApiController from "../src/SecurityApiController";

/**
 * Vue MINIMALE du service d'émission de jetons (`tokenService`, posé au container
 * par `@nodefony/security` P6 J4). Contrat structurel local : framework ne dépend
 * JAMAIS de security — couplage par nom de service (comme `authFlow`/`adminBroker`).
 */
export interface ITokenIssuer {
  /** `true` si l'émission JWT est opérationnelle (JWT activé + store prêt). */
  isEnabled(): boolean;
  /** Émet access+refresh après vérification d'un credential (grant M2M/CLI). */
  issueForCredentials(
    identifier: unknown,
    password: unknown,
    scopes?: string[],
    resource?: unknown,
    /** Requête porteuse — soumet le credential au refus du clair en production. */
    context?: ContextType,
  ): Promise<unknown>;
  /** Rotation d'un refresh token (nouveau couple, ancien révoqué). */
  refresh(rawRefresh: unknown, resource?: unknown): Promise<unknown>;
}

// Montage one-shot par process (même sémantique que `mountSessionAuthRoutes`).
let mounted = false;

/**
 * Date de dépréciation de l'échange identifiant/mot de passe, au format de
 * l'en-tête `Deprecation` (RFC 9745 §2.1 : `@` suivi de secondes Unix) :
 * le 10 décembre 2026 à 0 h UTC, jour de la décision (#1197).
 */
export const PASSWORD_GRANT_DEPRECATION = "@1796860800";

/** Où le client lit la dépréciation et ses remplaçants (RFC 9745 §3, relation `deprecation`). */
const PASSWORD_GRANT_DEPRECATION_LINK =
  '<https://github.com/nodefony/nodefony-core/blob/main/src/packages/@nodefony/security/docs/tokens.md>; rel="deprecation"; type="text/html"';

/** L'avertissement du journal : il nomme les remplaçants, pas seulement la faute. */
export const PASSWORD_GRANT_WARNING =
  "POST /nodefony/security/api/token : l'échange identifiant/mot de passe est " +
  "déprécié (RFC 9700 §2.4 l'interdit) et sera retiré en 11.0. Pour une machine : " +
  "une clé d'API, ou un jeton signé hors bande (security:mcp:token) ; pour l'humain " +
  "d'une application mobile : un fournisseur d'identité en PKCE (Keycloak, zone " +
  "external-jwt). Voir node_modules/@nodefony/security/docs/tokens.md.";

// Un avertissement par process : la route peut servir des milliers de fois,
// le journal n'a besoin de le dire qu'une.
let passwordGrantWarned = false;

/** Normalise le paramètre `scope` (string OAuth « a b c » ou tableau) → string[]. */
function parseScope(scope: unknown): string[] | undefined {
  if (typeof scope === "string" && scope.trim().length > 0) {
    return scope.trim().split(/\s+/);
  }
  if (Array.isArray(scope)) {
    return scope.filter((s): s is string => typeof s === "string");
  }
  return undefined;
}

/**
 * Endpoints HTTP d'émission/rotation de **JWT** — adaptateurs MINCES au-dessus du
 * service `tokenService` (`@nodefony/security`) :
 *
 *  - `POST /nodefony/security/api/token`         — body `{username, password, scope?}`
 *    (**déprécié**, RFC 9700 §2.4 — cf {@link TokenAuthController.token})
 *    → `{access_token, refresh_token, token_type, expires_in, scope}` (RFC 6749 §5.1)
 *  - `POST /nodefony/security/api/token/refresh` — body `{refresh_token}` → rotation
 *
 * Montés par le module framework UNIQUEMENT si le service `tokenService` existe
 * (module security chargé) — sans lui, les routes n'existent pas (404, zéro
 * surface). JWT désactivé ou store indisponible : les routes répondent 503.
 *
 * Le JWT part en **réponse JSON** (Bearer), JAMAIS en cookie ni en URL (anti
 * fuite / non-révocable). Erreurs mappées par DUCK-TYPING sur `code` (401/429) —
 * framework ne peut pas importer les classes d'erreur de security ; un 429
 * reporte le `Retry-After` (RFC 6585) du throttler NIST.
 *
 * @remarks Ces 401 portent le défi `Session realm="nodefony"` (RFC 9110
 * §15.5.2, posé par `SecurityApiController`) et non un `Bearer` : l'endpoint
 * d'émission n'est pas une ressource protégée par Bearer, il DÉLIVRE le Bearer.
 */
class TokenAuthController extends SecurityApiController {
  constructor(context: ContextType) {
    super("TokenAuthController", context);
  }

  /**
   * Émission : identifiant et mot de passe présentés → couple access/refresh.
   *
   * Chaque réponse porte `Deprecation` et `Link: …; rel="deprecation"`
   * (RFC 9745) ; la première émission réussie du process journalise un
   * avertissement qui nomme les remplaçants.
   *
   * @deprecated L'échange « mot de passe du propriétaire » (RFC 6749 §4.3) est
   * interdit par la RFC 9700 §2.4 ; retrait en 11.0 (#1197). Une machine
   * s'authentifie par une clé d'API (`security/docs/api-keys.md`) ou un jeton
   * signé hors bande (`security/docs/obtenir-un-jeton.md`) ; l'humain d'une
   * application mobile, par un fournisseur d'identité en PKCE dont les jetons
   * entrent par une zone `external-jwt` (`security/docs/external-jwt.md`).
   * La rotation (`/token/refresh`) n'est pas concernée.
   */
  async token() {
    const response = this.response;
    response?.setHeader("deprecation", PASSWORD_GRANT_DEPRECATION);
    response?.setHeader("link", PASSWORD_GRANT_DEPRECATION_LINK);
    const svc = this.#issuer();
    if (!svc || !svc.isEnabled()) {
      return this.renderJson({ error: "Token issuance unavailable" }, 503);
    }
    const post = this.body as Record<string, unknown> | undefined;
    const body = (post ?? {}) as {
      username?: unknown;
      password?: unknown;
      scope?: unknown;
      resource?: unknown;
    };
    try {
      const tokens = await svc.issueForCredentials(
        body.username,
        body.password,
        parseScope(body.scope),
        // `resource` passe TEL QUEL — y compris un tableau, que le service
        // refuse (RFC 8707 §3). Le normaliser ici transformerait une demande
        // ambiguë en demande implicite, et ferait décider la porte à la place
        // de l'autorité qui émet.
        body.resource,
        this.context,
      );
      if (!passwordGrantWarned) {
        passwordGrantWarned = true;
        this.log(PASSWORD_GRANT_WARNING, "WARNING");
      }
      return await this.renderJson(tokens);
    } catch (e) {
      return this.#renderAuthError(e);
    }
  }

  /** Rotation : refresh présenté → nouveau couple (ancien révoqué). */
  async refresh() {
    const svc = this.#issuer();
    if (!svc || !svc.isEnabled()) {
      return this.renderJson({ error: "Token issuance unavailable" }, 503);
    }
    const post = this.body as Record<string, unknown> | undefined;
    const body = (post ?? {}) as {
      refresh_token?: unknown;
      resource?: unknown;
    };
    try {
      // `resource` est TRANSMIS ici aussi (RFC 8707 §2.2). L'ignorer laisserait
      // un client croire qu'il vient de restreindre la portée de son jeton alors
      // qu'il a reçu l'ancienne — un paramètre accepté puis jeté est pire qu'un
      // refus : la faute ne se manifeste que chez la ressource.
      const tokens = await svc.refresh(body.refresh_token, body.resource);
      return await this.renderJson(tokens);
    } catch (e) {
      return this.#renderAuthError(e);
    }
  }

  #issuer(): ITokenIssuer | null {
    return this.get<ITokenIssuer>("tokenService") ?? null;
  }

  // 429 → Retry-After (RFC 6585) ; 400 → `invalid_target` (RFC 8707 §2) ;
  // 401 → message uniforme (anti-énumération) ; 403 → credential en clair ;
  // le reste → pipeline 500 (fail-closed, zéro fuite).
  #renderAuthError(e: unknown) {
    const code = (e as { code?: unknown }).code;
    if (code === 400) {
      // Forme RFC 6749 §5.2 : un client OAuth lit `error` (une CHAÎNE) puis
      // `error_description`. Le code d'erreur vient de l'erreur elle-même —
      // framework ne connaît pas les classes de security, il lit un contrat.
      const oauthError = (e as { oauthError?: unknown }).oauthError;
      return this.renderJson(
        {
          error:
            typeof oauthError === "string" ? oauthError : "invalid_request",
          error_description: (e as Error).message,
        },
        400,
      );
    }
    if (code === 429) {
      const retry = (e as { retryAfterS?: unknown }).retryAfterS;
      return this.renderJson({ error: "Too many attempts" }, 429, {
        "retry-after": String(typeof retry === "number" ? retry : 1),
      });
    }
    if (code === 401) {
      return this.renderJson({ error: "invalid_grant" }, 401);
    }
    if (code === 403) {
      // Credential reçu en clair en production (RFC 6749 §3.2 : l'endpoint de
      // jeton EXIGE TLS). Le message est une constante de security, sans
      // topologie — le relayer dit au client QUOI changer : le canal.
      const description = e instanceof Error ? e.message : "Forbidden";
      return this.renderJson(
        { error: "invalid_request", error_description: description },
        403,
      );
    }
    throw e;
  }
}

/**
 * Monte les routes d'émission/rotation JWT — appelé par le module framework à
 * `onKernelReady`, seulement si le service `tokenService` est présent.
 *
 * Routes nommées `security.token.*` (espace data plane `/nodefony/security/api/*`).
 * `bypassFirewall: true` : ces routes SONT le mécanisme d'émission — l'aire data
 * plane les matcherait sinon (obtenir un token exigerait d'être déjà authentifié,
 * deadlock).
 */
export function mountTokenAuthRoutes(frameworkModule: Module): void {
  if (mounted) return;
  const base = "/nodefony/security/api/token";
  const routes: Array<[string, string, HTTPMethod, string]> = [
    ["security.token.issue", base, "POST", "token"],
    ["security.token.refresh", `${base}/refresh`, "POST", "refresh"],
  ];
  for (const [name, path, method, classMethod] of routes) {
    Router.createRoute(name, {
      path,
      constructor: TokenAuthController,
      classMethod,
      requirements: { methods: [method] },
      bypassFirewall: true,
    });
  }
  if (
    !Object.prototype.hasOwnProperty.call(
      TokenAuthController.prototype,
      "module",
    )
  ) {
    Router.setController(TokenAuthController, frameworkModule);
  }
  mounted = true;
}

export default TokenAuthController;
