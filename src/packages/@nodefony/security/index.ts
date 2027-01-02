import { Kernel, Module, services } from "nodefony";
import type { Container, IAdminRegistry } from "nodefony";
import { fileURLToPath } from "node:url";
import config from "./nodefony/config/config";
import Firewall from "./nodefony/service/firewall";
import AuthFlow from "./nodefony/service/authFlow";
import TokenService from "./nodefony/service/tokenService";
import AccessTokenVerifierService from "./nodefony/service/accessTokenVerifier";
import Authorization from "./nodefony/service/authorization";
import WebAuthnService from "./nodefony/service/webAuthn";
import OAuth2Service from "./nodefony/service/oauth2";
import ApiKeyService from "./nodefony/service/apiKeys";
import AuditService from "./nodefony/service/auditService";
import TotpService from "./nodefony/service/totp";
import WebhookService from "./nodefony/service/webhooks";
import KeycloakService from "./nodefony/service/keycloak";
import SecuritySecrets from "./nodefony/command/security-secrets";
import SecurityUserAdd from "./nodefony/command/security-user-add";
import SecurityUserList from "./nodefony/command/security-user-list";
import SecurityUserDelete from "./nodefony/command/security-user-delete";
import SecurityUserPassword from "./nodefony/command/security-user-password";
import { publicRoutesNotice } from "./nodefony/src/boot/publicRoutesNotice";
import SecurityMcpToken from "./nodefony/command/security-mcp-token";
import SecurityApiKey from "./nodefony/command/security-api-key";
import SecurityMcpKey from "./nodefony/command/security-mcp-key";
import SecurityKeycloakRealm from "./nodefony/keycloak/security-keycloak-realm";
import SecurityOAuthDoctor from "./nodefony/command/security-oauth-doctor";
import { registerSecurityAdminApi } from "./nodefony/src/admin/SecurityAdminApi";
import { registerUserAdminApi } from "@nodefony/user";
import {
  registerUserRevocationCascade,
  usersEventBusNotice,
} from "./nodefony/src/admin/userRevocationCascade";
import type { ISecurityConfigInput } from "./nodefony/config/defineModuleConfig";
import { securityConfigJsonSchema } from "./nodefony/config/defineModuleConfig";

// Augmente le registre du core (declaration merging) → `use("@nodefony/security", …)`
// propose les CLÉS (cors/csrf/headers/areas…) ET les VALEURS enum (coop, frameguard,
// referrerPolicy…) en complétion + validation de type. Sans ça : `Record<string, unknown>`
// (aucune complétion). Recette convention-frère @nodefony/drizzle / @nodefony/mongoose.
declare module "nodefony" {
  interface NodefonyModuleConfig {
    "@nodefony/security": ISecurityConfigInput;
  }
}

/**
 * `@nodefony/security` — couche de sécurité de Nodefony (refonte 2026, P6).
 *
 * Identité **hybride** : session serveur cookie opaque (BFF) par défaut web/Studio,
 * JWT réservé API/M2M/agents. Pattern **`IAuthenticator`** + registre de fabriques
 * (pluggable), **Zero Trust** par défaut, config type-safe `defineSecurityConfig()`
 * + Zod validée au boot (fail-closed si invalide). Consomme `@nodefony/user`
 * (IUser/IUserProvider/IPasswordVerifier) — jamais l'inverse.
 *
 * Livré : firewall (zones, mode first|all, challenge RFC 9110 §11), authenticators
 * `anonymous`/`userpassword` (Basic RFC 7617)/`session` (BFF, J3), flux
 * login/logout/me (`AuthFlow`, anti-fixation + throttling partagé).
 * Jwt/oauth2/mtls/apikey, CORS, CSRF, autorisation par décorateurs et data
 * plane Studio arrivent aux sessions suivantes (plan J0→J10).
 */
@services([
  Firewall,
  AuthFlow,
  TokenService,
  AccessTokenVerifierService,
  ApiKeyService,
  Authorization,
  WebAuthnService,
  OAuth2Service,
  AuditService,
  TotpService,
  WebhookService,
  KeycloakService,
])
// NOTE : PAS `extends Module<ISecurityConfig>` — security valide sa config de façon
// DÉCENTRALISÉE (defineSecurityConfig() appelé dans chacun des 8 @services, gardé en
// #config privé), jamais réassignée à this.options. `this.config` renverrait donc la
// config BRUTE non validée → on ne type pas le getter tant que la validation n'est pas
// centralisée en onKernelRegister (chantier séparé, cf tâche follow-up).
class Security extends Module {
  constructor(kernel: Kernel) {
    super("security", kernel, fileURLToPath(import.meta.url), config);
    this.addCommand(SecuritySecrets);
    this.addCommand(SecurityUserAdd);
    this.addCommand(SecurityUserList);
    this.addCommand(SecurityUserDelete);
    this.addCommand(SecurityUserPassword);
    this.addCommand(SecurityMcpToken);
    this.addCommand(SecurityMcpKey);
    this.addCommand(SecurityApiKey);
    this.addCommand(SecurityKeycloakRealm);
    this.addCommand(SecurityOAuthDoctor);
  }

  /**
   * JSON Schema de la config security → data plane admin (config riche Studio).
   * ⚠️ Les VALEURS effectives des secrets (csrf/jwt/oauth) sont redactées côté
   * serveur (`safeConfig`) AVANT envoi — le schéma ne décrit que la structure.
   */
  override configSchema(): unknown {
    return securityConfigJsonSchema();
  }

  /**
   * Enregistre les data planes admin **sécurité** (`/nodefony/security/api/*`,
   * P6.14) ET **utilisateur** (`/nodefony/user/api/*`, P6.15) auprès du broker
   * AVANT que framework ne monte les routes (`onReady`). Le data plane user est
   * DÉFINI dans `@nodefony/user` (propriétaire du domaine) mais monté ici, car
   * `@nodefony/user` est une lib pure non-bootable et `security` en dépend déjà.
   * No-op si le broker est absent (Studio non chargé) ou déjà enregistré.
   */
  override async onKernelBoot(): Promise<this> {
    const container = this.kernel?.container;
    const registry = container?.get("adminBroker") as
      IAdminRegistry | undefined;
    if (registry && container) {
      registerSecurityAdminApi(registry, container as Container);
      registerUserAdminApi(registry, container as Container);
    }
    // Cycle de vie des comptes (création, révocation) → sessions, jetons,
    // facteurs. Abonné ICI, au boot : avant tout compte créé, y compris ceux
    // que l'application sème à son `onKernelReady`. Indépendant du broker.
    const kernel = this.kernel;
    if (kernel && container) {
      registerUserRevocationCascade(kernel, container as Container);
      // `users` est posé par l'APPLICATION à son `onKernelReady`, dont l'ordre
      // face au nôtre n'est pas garanti : `onPostReady` le trouve toujours.
      kernel.once("onPostReady", () => {
        const notice = usersEventBusNotice(container, kernel);
        if (notice) kernel.reportBootNotice(notice);
      });
    }
    return this;
  }

  /**
   * Déclare au bilan de démarrage les routes métier laissées PUBLIQUES.
   *
   * `onReady` et pas `onBoot` : les zones sont compilées par le pare-feu à son
   * propre `onBoot`, posé APRÈS celui du module — à `onBoot` la liste est encore
   * vide. `onReady` précède l'écriture du bilan (`var/last-boot.json`).
   */
  override async onKernelReady(): Promise<this> {
    const firewall = this.kernel?.container?.get("firewall") as
      Firewall | undefined;
    if (!firewall) return this;
    const notice = publicRoutesNotice(firewall.describe().zones);
    if (notice) this.kernel?.reportBootNotice(notice);
    return this;
  }
}

export default Security;

// ─── Services / classes runtime ──────────────────────────────────────────────
export { Firewall };
export { AuthFlow };
export { TokenService };
export { AccessTokenVerifierService };
// `ACCESS_TOKEN_VERIFIER` n'est PAS ré-exporté ici : il vit dans `nodefony`,
// avec le contrat qu'il nomme. Le ré-exporter en ferait une seconde source.
export { RemoteJwtVerifier } from "./nodefony/src/token/RemoteJwtVerifier";
export type {
  ITrustedIssuer,
  IRemoteJwtVerifierOptions,
} from "./nodefony/src/token/RemoteJwtVerifier";
// La découverte RFC 8414 (`canonicalIssuer`, `issuerMetadataUrls`,
// `validateIssuerMetadata`, `extractScopes`, `IIssuerMetadata`) n'est PAS
// ré-exportée ici : elle vit dans `nodefony`, avec la face qui PUBLIE les
// mêmes chemins. Même motif que `ACCESS_TOKEN_VERIFIER` ci-dessus — un second
// point d'export en ferait une seconde source.
export { ApiKeyService };
export { Authorization };
export { WebAuthnService };
export { OAuth2Service };
export { AuditService };
export { TotpService };
export { WebhookService };
export { KeycloakService };
export type {
  IKeycloakRealmPlan,
  IKeycloakRealmRequest,
} from "./nodefony/service/keycloak";
export type {
  IWebhookRegisterInput,
  IWebhookSecretReveal,
  IWebhookDeliveryPolicy,
} from "./nodefony/service/webhooks";
export type { ISafeUser, ILoginOutcome } from "./nodefony/service/authFlow";
export { amrForFactor } from "./nodefony/src/sessionAuthentication";
export type { ITokenResponse } from "./nodefony/service/tokenService";
export type {
  IApiKeyView,
  IApiKeyCreated,
  IApiKeyCapabilities,
  ICreateApiKeyOptions,
} from "./nodefony/contracts/IApiKey";
export { ApiKeyError } from "./nodefony/errors/ApiKeyError";
export { SecuredArea } from "./nodefony/src/SecuredArea";
export { Csrf } from "./nodefony/service/csrf";
export { CsrfTokenManager } from "./nodefony/src/csrfToken";
export { Cors } from "./nodefony/service/cors";
export { SecurityHeaders } from "./nodefony/service/securityHeaders";
export { RoleHierarchyWalker } from "./nodefony/src/RoleHierarchyWalker";
export { AnonymousToken } from "./nodefony/src/token/AnonymousToken";
export { UserToken } from "./nodefony/src/token/UserToken";

// ─── Autorisation (niveau C : voters + service) — registre pluggable ─────────
export { RoleVoter } from "./nodefony/src/voter/RoleVoter";
export { ScopeVoter } from "./nodefony/src/voter/ScopeVoter";
export {
  registerVoterFactory,
  listVoterFactories,
} from "./nodefony/src/voter/voterRegistry";
export type {
  VoterFactory,
  IVoterFactoryContext,
} from "./nodefony/src/voter/voterRegistry";

// ─── Authenticators + registre de fabriques (pluggable) ─────────────────────
export { AnonymousAuthenticator } from "./nodefony/src/authenticator/AnonymousAuthenticator";
export { UserPasswordAuthenticator } from "./nodefony/src/authenticator/UserPasswordAuthenticator";
export { SessionAuthenticator } from "./nodefony/src/authenticator/SessionAuthenticator";
export { JwtAuthenticator } from "./nodefony/src/authenticator/JwtAuthenticator";
export { ApiKeyAuthenticator } from "./nodefony/src/authenticator/ApiKeyAuthenticator";
export type { IApiKeyAuthenticatorRuntime } from "./nodefony/src/authenticator/ApiKeyAuthenticator";
export { ExternalJwtAuthenticator } from "./nodefony/src/authenticator/ExternalJwtAuthenticator";
export type {
  ExternalSubjectPolicy,
  IExternalJwtAuthenticatorOptions,
} from "./nodefony/src/authenticator/ExternalJwtAuthenticator";
export { peekIssuer } from "./nodefony/src/authenticator/peekIssuer";
export {
  generateApiKey,
  parseApiKey,
  hashApiKey,
  looksLikeApiKey,
} from "./nodefony/src/apikey/apiKeyFormat";
export type {
  IGeneratedApiKey,
  IParsedApiKey,
} from "./nodefony/src/apikey/apiKeyFormat";
export {
  registerAuthenticatorFactory,
  getAuthenticatorFactory,
  listAuthenticatorFactories,
} from "./nodefony/src/authenticator/authenticatorRegistry";
export type {
  AuthenticatorFactory,
  IAuthenticatorFactoryContext,
} from "./nodefony/src/authenticator/authenticatorRegistry";

// ─── Store de jetons (PAT / refresh / denylist) + registre pluggable ─────────
export { MemoryTokenStore } from "./nodefony/src/token/MemoryTokenStore";
export type { TokenStoreSnapshot } from "./nodefony/src/token/MemoryTokenStore";
// Vocabulaire de tri PUBLIC des jetons — importé par les adapters (drizzle,
// mongoose) au lieu d'y être recopié : une seule liste, donc aucune divergence.
export {
  TOKEN_SORTABLE_FIELDS,
  TOKEN_DEFAULT_ORDER,
} from "./nodefony/src/token/tokenSort";
// Traduction de l'état de vie d'un jeton — partagée par les adapters SQL et
// Mongo, pour la même raison que le vocabulaire de tri : deux écritures de
// « révoqué l'emporte sur expiré » divergeraient sans que rien ne le signale.
export { tokenStatusCriteria } from "./nodefony/src/token/tokenCriteria";
export {
  tokenStatusOf,
  matchesTokenStatus,
} from "./nodefony/src/token/tokenStatus";
export type { ITokenLifetime } from "./nodefony/src/token/tokenStatus";
export { TOKEN_FACETS } from "./nodefony/src/token/tokenFilters";
export type { ITokenCounts } from "./nodefony/src/token/tokenFilters";
export { JwtKeystore } from "./nodefony/src/token/JwtKeystore";
export { resolveJwtRuntime } from "./nodefony/src/token/jwtRuntime";
export type { IJwtRuntime } from "./nodefony/src/token/jwtRuntime";
export {
  registerTokenStore,
  getTokenStoreFactory,
  listTokenStores,
} from "./nodefony/src/token/tokenStoreRegistry";
export type {
  TokenStoreFactory,
  ITokenStoreFactoryContext,
} from "./nodefony/src/token/tokenStoreRegistry";

// ─── WebAuthn / Passkeys (P6 J9) — credentials + store pluggable ─────────────
export { MemoryWebAuthnCredentialStore } from "./nodefony/src/webauthn/MemoryWebAuthnCredentialStore";
export type { WebAuthnStoreSnapshot } from "./nodefony/src/webauthn/MemoryWebAuthnCredentialStore";
export {
  registerWebAuthnStore,
  getWebAuthnStoreFactory,
  listWebAuthnStores,
} from "./nodefony/src/webauthn/webAuthnCredentialStoreRegistry";
export type {
  WebAuthnStoreFactory,
  IWebAuthnStoreFactoryContext,
} from "./nodefony/src/webauthn/webAuthnCredentialStoreRegistry";
export type {
  IWebAuthnUser,
  IWebAuthnAssertionResult,
} from "./nodefony/service/webAuthn";
export type { IWebAuthnCredential } from "./nodefony/contracts/IWebAuthnCredential";
export type {
  IWebAuthnCredentialStore,
  IWebAuthnCredentialSummary,
  IWebAuthnListQuery,
  WebAuthnAuthUpdate,
} from "./nodefony/contracts/IWebAuthnCredentialStore";

// ─── OAuth2 social login (P6 J9) — fournisseurs + registre pluggable ─────────
export type { IOAuthAuthorization } from "./nodefony/service/oauth2";
export type {
  IOAuthProvider,
  IIssuerPolicy,
  ILogoutRequest,
  ILogoutTokenClaims,
} from "./nodefony/contracts/IOAuthProvider";
export {
  registerOAuthProvider,
  getOAuthProviderFactory,
  listOAuthProviders,
  oauthProviderRequiresIssuer,
} from "./nodefony/src/oauth/oauthProviderRegistry";
export type {
  OAuthProviderFactory,
  IOAuthProviderContext,
  IOAuthProviderRegistration,
} from "./nodefony/src/oauth/oauthProviderRegistry";
// Client OAuth 2.0 du module (remplace toute dépendance tierce) : un fournisseur
// maison le réutilise tel quel, un fournisseur OIDC se décrit par son seul émetteur.
export {
  OAuth2Client,
  OAuth2Tokens,
  OAuth2RequestError,
  generateState,
  generateCodeVerifier,
  createCodeChallenge,
} from "./nodefony/src/oauth/oauth2Client";
export type { IOAuth2ClientOptions } from "./nodefony/src/oauth/oauth2Client";
export { discoverAuthorizationServer } from "./nodefony/src/oauth/metadata";
// Jeton d'un PROGRAMME en son nom (RFC 6749 §4.4) — script, partenaire, agent.
export { requestClientCredentialsToken } from "./nodefony/src/oauth/clientCredentials";
export type { IClientCredentialsRequest } from "./nodefony/src/oauth/clientCredentials";
// Diagnostic sans connexion humaine — le même que `security:oauth:doctor`,
// `doctor --live` et l'endpoint `security/oauth/diagnosis`.
export { diagnoseOAuthProvider } from "./nodefony/src/oauth/providerDiagnosis";
export type {
  IOAuthDiagnosis,
  IOAuthDiagnosisInput,
  IOAuthCheck,
  OAuthCheckName,
  OAuthCheckStatus,
  OAuthFailureKind,
} from "./nodefony/src/oauth/providerDiagnosis";
// API d'administration de Keycloak — un client, que le service `keycloak`
// (toutes les actions Keycloak) rend par `admin()`.
export {
  KeycloakAdminClient,
  KeycloakAdminError,
  keycloakAdminTarget,
  keycloakLoginThemeCheck,
  readKeycloakLoginTheme,
} from "./nodefony/keycloak/keycloakAdmin";
export type {
  IKeycloakAdminClientOptions,
  IKeycloakAdminCredentials,
  IKeycloakAdminTarget,
  IKeycloakLoginThemeResult,
  KeycloakLoginThemeOutcome,
} from "./nodefony/keycloak/keycloakAdmin";
export type {
  IDiscoveredAuthorizationServer,
  IDiscoveryOptions,
} from "./nodefony/src/oauth/metadata";
export {
  createOidcProvider,
  createDiscoveredOidcProvider,
  readLogoutTokenClaims,
} from "./nodefony/src/oauth/providers/oidc";
export type {
  IOidcPkceClient,
  IOidcProviderOptions,
} from "./nodefony/src/oauth/providers/oidc";
export { createGithubProvider } from "./nodefony/src/oauth/providers/github";

// ─── Audit de sécurité (P6.14) — journal append-only + sink ──────────────────
export { MemoryAuditStore } from "./nodefony/src/audit/MemoryAuditStore";
export type { AuditStoreSnapshot } from "./nodefony/src/audit/MemoryAuditStore";
export type {
  IAuditEvent,
  IAuditEventDraft,
  IAuditEventFlags,
  AuditCategory,
  AuditOutcome,
} from "./nodefony/contracts/IAuditEvent";
export type {
  IAuditStore,
  IAuditSink,
  IAuditListQuery,
} from "./nodefony/contracts/IAuditStore";
export {
  registerAuditStore,
  getAuditStoreFactory,
  listAuditStores,
} from "./nodefony/src/audit/auditStoreRegistry";
export type {
  AuditStoreFactory,
  IAuditStoreFactoryContext,
} from "./nodefony/src/audit/auditStoreRegistry";
export { recordAudit } from "./nodefony/src/audit/recordAudit";
export { readAuditContext } from "./nodefony/src/audit/readAuditContext";
export type { AuditContextInfo } from "./nodefony/src/audit/readAuditContext";
export {
  createSecurityAdminApi,
  registerSecurityAdminApi,
  parseAuditQuery,
} from "./nodefony/src/admin/SecurityAdminApi";

// ─── 2FA TOTP (P6.17, RFC 6238) — secret chiffré + store pluggable ───────────
export { MemoryTotpSecretStore } from "./nodefony/src/totp/MemoryTotpSecretStore";
export type { TotpStoreSnapshot } from "./nodefony/src/totp/MemoryTotpSecretStore";
export {
  registerTotpStore,
  getTotpStoreFactory,
  listTotpStores,
} from "./nodefony/src/totp/totpSecretStoreRegistry";
export type {
  TotpStoreFactory,
  ITotpStoreFactoryContext,
} from "./nodefony/src/totp/totpSecretStoreRegistry";
export type { ITotpSecret } from "./nodefony/contracts/ITotpSecret";
export type {
  ITotpSecretStore,
  ITotpEnrollmentSummary,
  ITotpListQuery,
  TotpSecretUpdate,
} from "./nodefony/contracts/ITotpSecretStore";
export type {
  ITotpEnrollment,
  ITotpActivation,
  ITotpStatus,
  ITotpLoginResult,
} from "./nodefony/src/totp/totpOperations";
// Primitives TOTP **pures** (store injecté) — le cœur réutilisé par `TotpService`
// (coquille) ET par un banc e2e (ex. valider un adapter de store sur le vrai flux
// 2FA enrôlement→confirmation→login anti-rejeu, sans monter le service).
export {
  beginTotpEnrollment,
  confirmTotpEnrollment,
  verifyTotpLogin,
  disableTotp,
  totpStatus,
} from "./nodefony/src/totp/totpOperations";
export type { ITotpDeps } from "./nodefony/src/totp/totpOperations";
// Primitives cryptographiques RFC 6238 (côté « authenticator » : dériver la clé de
// chiffrement, décoder le secret base32, calculer le code d'une fenêtre).
export { totpCode, base32Decode } from "./nodefony/src/totp/totpCrypto";
export { deriveTotpKey } from "./nodefony/src/totp/totpCipher";

// ─── Webhooks sortants (P6.13) — endpoints chiffrés + store pluggable ────────
export { MemoryWebhookStore } from "./nodefony/src/webhook/MemoryWebhookStore";
// Classement d'une réponse HTTP sortante (2xx / réessayable / définitif) — la
// règle des webhooks, appelée telle quelle par tout envoi HTTP sortant (ADR-0031
// N6) ; la file et ses réessais vivent au cœur (`DeliveryQueue`).
export { classifyDelivery } from "./nodefony/src/webhook/WebhookDispatcher";
export type { IDeliveryResult } from "./nodefony/src/webhook/webhookDelivery";
// Vocabulaire de tri PUBLIC des endpoints — importé par les adapters (drizzle,
// mongoose) au lieu d'y être recopié. Côté SQL il sert AUSSI de garde : le nom
// de colonne est concaténé dans le `ORDER BY`, aucun paramètre ne le lie.
export {
  WEBHOOK_SORTABLE_FIELDS,
  WEBHOOK_DEFAULT_ORDER,
} from "./nodefony/src/webhook/webhookSort";
// Références LOGIQUES des tables de sécurité (porteur sans clé étrangère) —
// jointes par les adapters à l'enregistrement, lues par le graphe ORM.
export {
  SECURITY_LOGICAL_REFERENCES,
  withSecurityReferences,
} from "./nodefony/contracts/logicalReferences";
export type { ISecurityLogicalReference } from "./nodefony/contracts/logicalReferences";
export {
  registerWebhookStore,
  getWebhookStoreFactory,
  listWebhookStores,
} from "./nodefony/src/webhook/webhookStoreRegistry";
export type {
  WebhookStoreFactory,
  IWebhookStoreFactoryContext,
} from "./nodefony/src/webhook/webhookStoreRegistry";
export type {
  IWebhookEndpoint,
  WebhookEndpointUpdate,
  WebhookEndpointSummary,
} from "./nodefony/contracts/IWebhookEndpoint";
export type { IWebhookPayload } from "./nodefony/contracts/IWebhookPayload";
export type {
  IWebhookListQuery,
  IWebhookStore,
} from "./nodefony/contracts/IWebhookStore";

// ─── Briques génériques réutilisables (SSRF + chiffrement de secret) ─────────
export {
  assertPublicUrl,
  isBlockedAddress,
} from "./nodefony/src/net/ssrfGuard";
export type {
  IAssertPublicUrlOptions,
  IPublicUrlResult,
  DnsResolver,
} from "./nodefony/src/net/ssrfGuard";
export { fetchPublic } from "./nodefony/src/net/fetchPublic";
export type {
  IFetchPublicOptions,
  IFetchPublicResult,
} from "./nodefony/src/net/fetchPublic";
export {
  deriveKey,
  encryptSecret,
  decryptSecret,
  generateEphemeralKey,
} from "./nodefony/src/crypto/secretCipher";
export type { IKeyDerivation } from "./nodefony/src/crypto/secretCipher";

// ─── Config builder (type-safe + Zod) ────────────────────────────────────────
export {
  defineSecurityConfig,
  securityConfigJsonSchema,
} from "./nodefony/config/defineModuleConfig";
export type {
  ISecurityConfig,
  ISecurityConfigInput,
  ISecurityAreaConfig,
} from "./nodefony/config/defineModuleConfig";

// ─── Throttling login (NIST SP 800-63B) ──────────────────────────────────────
export { LoginThrottler } from "./nodefony/src/throttle/LoginThrottler";
export type { ILoginThrottleOptions } from "./nodefony/src/throttle/LoginThrottler";

// ─── Transport des secrets de connexion (refus du clair en production) ───────
export {
  CredentialTransportPolicy,
  shouldEnforceCredentialTransport,
} from "./nodefony/src/transport/CredentialTransportPolicy";
export type {
  ICredentialTransportContext,
  ICredentialTransportPolicyOptions,
} from "./nodefony/src/transport/CredentialTransportPolicy";

// ─── Erreurs typées ──────────────────────────────────────────────────────────
export {
  AuthenticationError,
  AccessDeniedError,
  ThrottledError,
  UnverifiableTokenError,
  InvalidTargetError,
  CsrfError,
  SsrfError,
  FetchPublicError,
  InsecureTransportError,
} from "./nodefony/errors";
export type { FetchPublicFailure } from "./nodefony/errors";

// ─── Contrats ────────────────────────────────────────────────────────────────
export { VoterVote } from "./nodefony/contracts";
export type {
  IToken,
  IAuthenticator,
  ISecuredArea,
  IFirewall,
  IAccessVoter,
  IAuthorizationService,
  IAccessTokenRecord,
  ITokenStore,
  ITokenListQuery,
  ITokenUsage,
  IResourcePermission,
  TokenRevokeReason,
  TokenStatus,
  IJwtKeystore,
  IJwtSigningKey,
} from "./nodefony/contracts";
