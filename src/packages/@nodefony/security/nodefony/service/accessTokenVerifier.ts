import {
  Service,
  Module,
  Container,
  ACCESS_ACCOUNT_RESOLVER,
  ACCESS_KEY_VERIFIER,
  ACCESS_TOKEN_VERIFIER,
} from "nodefony";
import type {
  IAccessAccount,
  IAccessAccountResolver,
  IAccessKeyVerifier,
  IAccessPrincipal,
  IAccessTokenVerifier,
} from "nodefony";
import type { IUser } from "@nodefony/user";
import {
  defineSecurityConfig,
  type ISecurityConfig,
  type ISecurityConfigInput,
} from "../config/defineModuleConfig";
import { RemoteJwtVerifier } from "../src/token/RemoteJwtVerifier";
import {
  API_KEY_ISSUER,
  ApiKeyAuthenticator,
} from "../src/authenticator/ApiKeyAuthenticator";
import { JwtAuthenticator } from "../src/authenticator/JwtAuthenticator";
import { peekIssuer } from "../src/authenticator/peekIssuer";
import { resolveJwtRuntime } from "../src/token/jwtRuntime";
import { ScopeGrantPolicy } from "../src/token/scopeGrants";
import { UserToken } from "../src/token/UserToken";
import {
  ExternalSubjectResolver,
  externalSubjectOptions,
} from "../src/authenticator/ExternalSubjectResolver";
import { AuthenticationError } from "../errors/AuthenticationError";

// Le nom du SERVICE Nodefony (journaux, introspection) et le nom du point de
// rendez-vous dans le conteneur sont un seul et même identifiant, importé du
// cœur : c'est là que vit le contrat, donc c'est là que vit son nom.
const serviceName = ACCESS_TOKEN_VERIFIER;

/**
 * Pose (ou non) le vérificateur de jetons d'accès dans le conteneur — celui
 * qu'une ressource protégée (porte MCP, zone `external-jwt`) interroge.
 *
 * Ce service est une **décision de câblage**, pas de la cryptographie : la
 * vérification d'un jeton TIERS vit dans {@link RemoteJwtVerifier}, celle d'un
 * jeton de CETTE application dans {@link JwtAuthenticator}, et la doctrine de
 * refus dans le cœur (`nodefony/src/oauth/`). Ici, on tranche deux questions :
 * l'application signe-t-elle ses jetons, et en accepte-t-elle d'ailleurs ?
 *
 * ⭐ **Un jeton signé par cette application est TOUJOURS vérifiable**, dès que
 * sa capacité JWT est active (`security.jwt.enabled`, le défaut) — sans rien
 * déclarer dans `resourceServer.issuers`. Une application qui émet un jeton
 * pour sa propre porte (`nodefony security:mcp:token --resource …`) doit pouvoir
 * le lire : sans cette règle, la porte refusait un jeton parfaitement valide,
 * et l'application était un serveur d'autorisation dont aucune ressource ne
 * reconnaissait la signature. Rien de nouveau ne devient valide : l'audience
 * reste exigée, et seules celles de `jwt.audiences` sont émises.
 *
 * 🔴 **Il est vérifié par les règles de l'authentificateur `jwt`, pas par son
 * jeu de clés seul** : révocation ciblée et en masse, compte encore actif. Lu
 * comme un jeton tiers, un jeton RÉVOQUÉ — ou celui d'un compte désactivé —
 * ouvrait encore la porte jusqu'à son expiration.
 *
 * L'aiguillage se fait sur l'émetteur revendiqué (`peekIssuer`), comme dans le
 * pare-feu : l'émetteur de l'application va à la vérification locale, tout
 * autre à la liste fermée des émetteurs tiers. Un émetteur inconnu est refusé
 * sans la moindre requête sortante.
 *
 * **Rien à vérifier = rien n'est posé** (capacité JWT coupée, aucun émetteur
 * tiers) : une porte protégée qui ne trouve pas de vérificateur refuse alors de
 * servir en le disant (503 + CRITIC), là où un vérificateur vide refuserait
 * chaque jeton un par un — même résultat pour l'appelant, diagnostic beaucoup
 * plus difficile pour l'exploitant.
 *
 * Il pose aussi, sous un nom SÉPARÉ (`ACCESS_KEY_VERIFIER`), le vérificateur de
 * clés d'API liées à une ressource — que seule une porte qui l'a écrit
 * (`authorization.apiKeys`) consulte.
 *
 * Le coût est nul tant qu'aucun jeton n'est présenté : aucune requête au
 * démarrage, clés locales lues au premier jeton, découverte d'un émetteur tiers
 * au premier jeton qui s'en réclame.
 */
class AccessTokenVerifierService extends Service {
  #verifier: IAccessTokenVerifier | null = null;

  constructor(public module: Module) {
    super(
      serviceName,
      module.container as Container,
      module.notificationsCenter,
      module.options,
    );
    this.kernel?.once("onBoot", () => this.#build());
  }

  /** Le vérificateur posé, ou `null` si rien n'est vérifiable. */
  get verifier(): IAccessTokenVerifier | null {
    return this.#verifier;
  }

  #build(): void {
    let config: ISecurityConfig;
    try {
      config = defineSecurityConfig(this.options as ISecurityConfigInput);
    } catch {
      // Config invalide : le firewall logge CRITIC + fail-closed. On s'efface —
      // aucun vérificateur posé, donc toute porte protégée refuse de servir.
      return;
    }

    // Les jetons de CETTE application — vérifiés par l'authentificateur `jwt`
    // lui-même, ses dépendances (clés, révocation, annuaire) résolues au premier
    // jeton : l'ordre des services au démarrage n'a pas à être garanti.
    const runtime = config.jwt.enabled
      ? resolveJwtRuntime(config.jwt, config.areas)
      : null;
    const scopeGrants = new ScopeGrantPolicy(config.grantableScopes);
    const local =
      runtime === null
        ? null
        : new JwtAuthenticator(
            this.container as Container,
            runtime,
            scopeGrants,
          );

    // Les clés d'API de l'application — vérifiées par l'authentificateur
    // `apikey` lui-même, pour la même raison.
    const keys = config.apiKeys.enabled
      ? new ApiKeyAuthenticator(this.container as Container, {
          prefix: config.apiKeys.prefix,
          lastUsedThrottleS: config.apiKeys.lastUsedThrottleS,
          scopeGrants,
          log: (message) => this.log(message, "WARNING"),
        })
      : null;

    const { issuers, ...tuning } = config.resourceServer;
    let remote: RemoteJwtVerifier | null = null;
    if (issuers.length > 0) {
      try {
        remote = new RemoteJwtVerifier({
          issuers,
          timeoutMs: tuning.timeoutMs,
          cooldownMs: tuning.cooldownMs,
          cacheMaxAgeMs: tuning.cacheMaxAgeMs,
          clockToleranceS: tuning.clockToleranceS,
          log: (message) => this.log(message, "DEBUG"),
        });
      } catch (error) {
        // Émetteur mal formé, dupliqué, ou algorithme à secret partagé : la
        // configuration ne peut pas exister. Fail-closed ANNONCÉ — AUCUN
        // vérificateur, jetons locaux compris : une configuration fausse ne se
        // sert pas à moitié. La cause est nommée (elle n'a rien de secret).
        this.log(
          `vérificateur de jetons non armé — ${(error as Error).message}`,
          "CRITIC",
        );
        return;
      }
    }

    if (keys !== null) {
      const keyVerifier: IAccessKeyVerifier = {
        recognizes: (token) => keys.recognizes(token),
        verify: (key, audiences, usage) =>
          keys.verifyForResource(key, audiences, usage),
      };
      this.container?.set(ACCESS_KEY_VERIFIER, keyVerifier);
    }
    if (local !== null || remote !== null || keys !== null) {
      this.container?.set(
        ACCESS_ACCOUNT_RESOLVER,
        accountResolver(
          local,
          issuers.length > 0
            ? new ExternalSubjectResolver(
                this.container,
                externalSubjectOptions(config),
              )
            : null,
          keys,
        ),
      );
    }

    if (local === null && remote === null) {
      this.log(
        "rien à vérifier — capacité JWT coupée (security.jwt.enabled) et aucun " +
          "émetteur tiers (security.resourceServer.issuers) : une porte protégée " +
          "refusera de servir.",
        "DEBUG",
      );
      return;
    }

    const localIssuer = runtime?.issuer ?? null;
    // Posé comme FONCTION : le contrat du cœur (`IAccessTokenVerifier`) en est
    // une, ce qui laisse une application fournir la sienne — un jeton opaque
    // introspecté (RFC 7662), un vérificateur maison — sans rien réimplémenter
    // de la porte.
    const verify: IAccessTokenVerifier = (
      token: string,
      audience: string,
    ): Promise<IAccessPrincipal | null> => {
      if (local !== null && peekIssuer(token) === localIssuer) {
        return local.verifyForResource(token, audience);
      }
      return remote === null
        ? Promise.resolve(null)
        : remote.verify(token, audience);
    };
    this.#verifier = verify;
    this.container?.set(serviceName, verify);
    const trusted = [
      ...(localIssuer === null ? [] : [`${localIssuer} (cette application)`]),
      ...issuers.map((i) => i.issuer),
    ];
    this.log(
      `vérificateur de jetons armé — ${trusted.length} émetteur(s) de confiance : ` +
        trusted.join(", "),
      "INFO",
    );
  }
}

/**
 * Le résolveur de compte posé à côté du vérificateur : il retrouve, pour un
 * principal que celui-ci vient d'établir, le compte de l'application qui agit.
 *
 * Aiguillé par l'émetteur, comme le vérificateur : un jeton maison rejoue la
 * règle de la zone `jwt` (`JwtAuthenticator.resolveAccount`), un jeton tiers
 * celle de la zone `external-jwt` (`ExternalSubjectResolver`), une clé d'API
 * celle de la zone `apikey`. Aucune n'est recopiée ici. Un refus rend `null` ; une panne (annuaire non câblé,
 * émetteur absent de la table de rattachement) traverse.
 *
 * Le jeton rendu est un `UserToken` de type `"mcp"` — hors des types humains
 * que le voteur de scopes laisse passer : les scopes du jeton bornent les
 * attributs `api:action`, et les rôles restent ceux du compte, comme dans une
 * zone `jwt`.
 */
function accountResolver(
  local: JwtAuthenticator | null,
  external: ExternalSubjectResolver | null,
  keys: ApiKeyAuthenticator | null,
): IAccessAccountResolver {
  return async (
    principal: IAccessPrincipal,
  ): Promise<IAccessAccount | null> => {
    let user: IUser | null = null;
    if (principal.issuer === API_KEY_ISSUER) {
      // Aucun autre résolveur ne sait lire une clé — ni ne doit essayer.
      user = keys === null ? null : await keys.resolveAccount(principal);
      if (user === null) return null;
    }
    if (user === null && local !== null) {
      user = await local.resolveAccount(principal);
    }
    if (user === null && external !== null && principal.subject) {
      if (!external.recognizes(principal.issuer)) return null;
      try {
        user = await external.resolve(
          principal.issuer,
          principal.subject,
          principal.claims,
        );
      } catch (error) {
        if (error instanceof AuthenticationError) return null;
        throw error;
      }
    }
    if (user === null) return null;
    const token = new UserToken("mcp").promote(user);
    token.setAttribute("scopes", [...principal.scopes]);
    token.setAttribute("issuer", principal.issuer);
    token.setAttribute("subject", principal.subject);
    if (principal.tokenId !== undefined) {
      token.setAttribute("jti", principal.tokenId);
    }
    if (principal.claims !== undefined) {
      token.setAttribute("claims", principal.claims);
    }
    return { token, user };
  };
}

export default AccessTokenVerifierService;
export { AccessTokenVerifierService };
