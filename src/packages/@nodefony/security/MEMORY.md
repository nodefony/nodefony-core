# MEMORY.md — @nodefony/security (IA, concis)

## Purpose

Sécurité Nodefony (P6, refonte from scratch). Firewall + IAuthenticator + Zero Trust + config Zod.
Consomme `@nodefony/user`. Coupling http→security = **type-only** (`Firewall`/`Csrf`/`SecuredArea`).

## Core Components

- `Firewall` (service) : `isSecure(ctx)` = match zone, pose `context.security` (court-circuit si 0 zone).
  `handleSecurity(ctx)` = authenticate → `RequestContext.set("user")` → Zero Trust 401. `registerAuthenticator()`.
- **Radiographie `context.securityTrace`** (dev-only, contrat `ISecurityTrace` de `@nodefony/http`) :
  `#startTrace()` n'alloue QUE si `context.profiling` (témoin posé par le HttpKernel quand le Profiler
  dev tourne → **jamais en prod** : le hot-path nominal ne paie qu'une lecture de booléen).
  Remplie en 3 points : `#authenticate` (nom du maillon qui a résolu), sortie succès
  (`granted`/`anonymous` + `user` + `roles`), `#recordAuth` (refus : `denied`/`failure`/`throttled` +
  `reason`). Défaut fail-closed = `denied` (une trace tronquée ne se lit jamais « passée »).
  **Pourquoi** : le succès nominal n'émet AUCUN audit (le volume n'est pas un signal) → sans elle, une
  requête qui PASSE ne laisse aucune empreinte de sa zone. Lue par `Profiler.collect()` → Studio.
  Banc : `tests/unit/firewallSecurityTrace.test.ts` (7, dont 2 « prod = 0 alloc »).
- `SecuredArea` : `match(ctx)` = host (`ctx.domain`) puis pattern. Champs : pattern/security/stateless/authenticators/host/**resource**.
  `resource` = URI canonique de la ressource = **audience** exigée (RFC 8707 §2) ; s'ÉCRIT, jamais dérivée du `Host`.
- `IAuthenticator.validateArea?(area)` = **conditions d'emploi contrôlées AU BOOT**, appelé par
  `Firewall.#instantiateAuthenticators` pour CHAQUE zone qui liste le nom (même quand l'instance est
  partagée). L'authenticator dit ce qu'il exige ; le firewall ne connaît aucun nom en dur (un plugin
  tiers pose donc ses propres exigences). Throw → `#configError` + CRITIC → fail-closed.
- `RoleHierarchyWalker` : `hasRole(roles, required)` O(1) (flat précalc DFS), `#detectCycles` throw au boot.
- `AnonymousToken` : `getUser()=anonymousUser` (gelé, 0 alloc), `isAuthenticated()=false`, `getScopes()=[]`.
- `AuthFlow` (service "authFlow", J3) : login/logout/me session BFF. login = throttle partagé →
  verifier → `regenerateId()` INCONDITIONNEL + `storage.destroy(oldId)` (anti-fixation OWASP) +
  `save(identifier)`. Session stocke l'IDENTIFIANT seul ; me/SessionAuthenticator re-fetch provider
  à CHAQUE requête (`resolveSessionIdentity` — rôles frais, révocation immédiate). `ISafeUser`
  projection {id, identifier, roles} — JAMAIS l'entité (hash).
- `SessionAuthenticator` ("session", J3) : supports = `context.session?.user` non vide (session
  reprise par le pipeline AVANT firewall) ; pas de `challenge()` → le pare-feu pose `SESSION_AUTH_CHALLENGE` (`Session realm="nodefony"`, pas de popup).
  🔴 Session PÉRIMÉE (compte absent/verrouillé/désactivé, liaison rompue, blob vide) = `StaleSessionError`
  (⊂ `AuthenticationError`) → `onFailure` la DÉTRUIT serveur + cookie (`destroy(true)`, RFC 6265 §5.3)
  → en mode `first` le firewall CONTINUE la chaîne (anonyme admis = page servie ; zone fermée = « aucune
  preuve » → entryPoint/401). Seule exception à « credential présenté invalide = 401 sans repli » : une
  session est un ÉTAT, pas une preuve forgée. Sans purge : 401 à CHAQUE requête, sans issue (vécu). PANNE
  provider ≠ `AuthenticationError` → remonte, ne purge RIEN. `AuthFlow.me()` applique le même geste.
- Endpoints HTTP : `SessionAuthController` (@nodefony/framework) `/nodefony/security/api/auth/
{login,logout,me}` — montés à onKernelReady SI "authFlow" présent ; duck-typing code 401/429.
- **JWT (J4)** — `JwtAuthenticator` ("jwt") : Bearer (RFC 6750), jose **lazy import**, `jwtVerify`
  allowlist `["EdDSA"]`+issuer+audience+`typ:"at+jwt"` (RFC 8725 §3.1/3.8/3.9/3.11), denylist `jti` +
  `invalidBefore` (révocation), `loadUserByIdentifier(sub)` (sub revalidé §3.10), `challenge()="Bearer"`.
  Résout `jwtKeystore`/`tokenStore`/`users` LAZY du container. **UserToken réutilisé** (pas de JwtToken).
- **Jetons TIERS (P6.9)** — `RemoteJwtVerifier` (`src/token/RemoteJwtVerifier.ts`) : vérifie un jeton
  émis par un serveur d'autorisation EXTERNE (Keycloak/Auth0/Entra/agents), là où `JwtAuthenticator`
  ne connaît que le keyset LOCAL. `verify(token, audience)` = contrat `IAccessTokenVerifier` du cœur ;
  posé au conteneur sous **`accessTokenVerifier`** par le service homonyme (nom générique : le contrat
  prend l'audience en paramètre → 1 instance sert N ressources protégées, RFC 9728 §3.1). Consommé par
  toute porte MCP protégée (`defineMcpGate`, `@nodefony/ai`) et par `ExternalJwtAuthenticator`.
  ⭐ **Émetteur LOCAL toujours reconnu** (`service/accessTokenVerifier.ts`) : capacité `jwt.enabled` ⇒
  `JwtAuthenticator.verifyForResource(token, audience)` — MÊME `#verify` que la zone (EdDSA, `iss`,
  `typ: at+jwt`, `jti` denylist, `invalidBefore`, compte actif), audience = celle de la ressource.
  Aiguillage `peekIssuer(token) === jwt.issuer` (égalité EXACTE) → local ; sinon `RemoteJwtVerifier` ;
  inconnu → `null` sans requête. `issuers` invalide ⇒ AUCUN vérificateur (locaux compris).
  Contrat : refus = `null` ; panne store/keystore = throw (503) ; panne annuaire = `null` (lue comme
  compte absent — fail-closed). Banc : `tests/unit/accessTokenVerifier.attack.test.ts`.
  ⭐ **Résolveur de compte** posé À CÔTÉ, sous **`accessAccountResolver`** (`ACCESS_ACCOUNT_RESOLVER`,
  contrat cœur `IAccessAccountResolver`) — principal → `{ token, user }` pour un outil MCP `actsForUser`.
  Local → `JwtAuthenticator.resolveAccount` (émetteur canonique exact, `loadBoundAccount` sur `claims.uid`/`cv`) ;
  tiers → `ExternalSubjectResolver.resolve` (politique GLOBALE, pas de zone). Refus = `null`, panne = throw.
  Jeton = `UserToken("mcp")` SCOPABLE (hors `NON_SCOPABLE_TOKEN_TYPES`) : rôles = compte entier, scopes
  du jeton = attribut `scopes`. Banc : `tests/unit/accessAccountResolver.attack.test.ts`.
  - 🔴 **`loadBoundAccount`** (`accountBinding.ts`) = SEULE règle « ce jeton maison ouvre-t-il encore ce
    compte ? » (actif, non verrouillé, `isBoundToAccount`) — zone `jwt` ET résolveur. Jamais recopiée.
  - 🔴 **`rolesWithin`** (`src/rolesWithin.ts`) = SEULE règle « jouer un autre compte » : rôles de `target`
    (hiérarchie) ⊆ ceux de `owner`. Posée par le FIREWALL au boot sous **`ROLES_WITHIN`** (contrat cœur
    `IRolesWithin`), indépendante du vérificateur ; annuaire `users` résolu À L'APPEL. Fail-closed : annuaire
    absent, compte qui lève OU rend `null`, propriétaire sans compte local (sujet éphémère) → refus.
    Consommée par devkit (`nodefony_profile_route`, `as`). Banc : `tests/unit/rolesWithin.attack.test.ts`.
  - `iss` NON VÉRIFIÉ lu par `decodeJwt` → sert UNIQUEMENT à indexer une allowlist FERMÉE → émetteur
    inconnu = refus **sans aucune requête sortante** (pas de SSRF déclenchable par un anonyme).
  - Clés par `createRemoteJWKSet` (jamais `jku`/`jwk` d'en-tête, RFC 8725 §3.5) ; `fetch` INJECTABLE
    (symbole `jose.customFetch`) → toute la suite tourne sans réseau.
  - 🔴 **refus ⇒ `null` ; PANNE ⇒ `throw`.** Liste BLANCHE `TOKEN_FAULT_CODES` (7 codes jose), tout le
    reste = panne : un JWKS en `500`, un corps non-JSON ou un `fetch` qui rejette lèvent chez jose une
    erreur GÉNÉRIQUE (`ERR_JOSE_GENERIC`) ou SANS code — une liste noire les aurait rendues en « jeton
    invalide », envoyant le client renouveler un jeton parfaitement bon.
  - Découverte lazy au 1ᵉʳ jeton, mémorisée par PROMESSE (appels concurrents = 1 découverte), entrée
    retirée en cas d'échec (une panne passagère ne condamne pas l'émetteur pour la vie du process).
- **`ExternalJwtAuthenticator`** (nom de zone `external-jwt`) = le chaînon vérificateur → FIREWALL.
  Le vérificateur s'arrête à `{subject, scopes}` ; rattacher ce sujet à un `IUser` est une décision
  d'APPLICATION, portée par **`ExternalSubjectResolver`** (`recognizes` / `resolve`, options lues par
  `externalSubjectOptions(config)`) — partagé avec le résolveur de compte, jamais recopié.
  - **Audience = celle de la ZONE** (`area.resource`), transportée par `createToken` → attribut du token
    (`authenticate(token)` ne reçoit PAS le contexte). `validateArea` refuse au BOOT une zone sans
    `resource` ; zone sans resource au runtime ⇒ 503 (jamais une vérif sans audience).
  - 🔴 **ESPACE DE NOMS du sujet — `subjectMapping`, PAR ÉMETTEUR** (`trustedIssuerSchema`) :
    **`prefixed`** (défaut) ⇒ identifiant local = `` `${issuer}#${sub}` `` · **`subject`** ⇒ `sub` nu.
    Un `sub` n'est unique QUE chez son émetteur (OIDC Core §2) : l'identité est la paire `(iss, sub)`.
    🔴 **Lien de connexion AVANT l'espace de noms** : si l'émetteur (canonique) est celui d'un
    fournisseur `oauth2.providers.<nom>.issuer`, `ExternalSubjectResolver.resolve` cherche d'abord
    `loadUserByOAuth(<nom>, sub)` — le compte créé au login BFF — puis retombe sur la règle ci-dessous.
    Sans lui : login → `alice@…`, API → `<iss>#<sub>` (deux identités, ou 401). Émetteur revendiqué
    par DEUX fournisseurs ⇒ aucun lien (`linkProviders`). Fournisseur sans `issuer` (google/github) ⇒
    jamais lié. Politique `ephemeral` : non concernée.
    Avec `subject`, un annuaire où l'utilisateur CHOISIT son identifiant permet de présenter
    `sub: "admin"` et de recevoir le compte local `admin` — jeton valide, signature bonne, zéro anomalie.
    `subject` ne se justifie que si l'on PRODUIT l'espace de noms (l'app est son propre émetteur : décor
    `src/modules/test`, émetteur `https://localhost:5152`). Composition dans `localIdentifierFor`
    (`src/authenticator/externalSubject.ts`) — séparateur `#`, **injectif** car RFC 8414 §2 interdit le
    fragment dans un `issuer`. En `ephemeral`, TOUJOURS `prefixed`, quel que soit `subjectMapping`
    (qui ne règle que la recherche d'un compte, et aucun n'est cherché) : sinon deux annuaires
    homonymes se confondraient dans l'audit, les compteurs et les canaux realtime privés.
    Émetteur vérifié absent de la table ⇒ **503**, jamais un rattachement deviné.
  - `subjectPolicy` : **`require`** (défaut) = `loadUserByIdentifier(<identifiant composé>)`,
    absent/inactif/verrouillé ⇒ 401 ·
    **`ephemeral`** = `BaseUser` NON persisté (rôles = `ephemeralRoles`, vide par défaut
    ⇒ autorisé par SCOPES seulement). Défaut `require` : un jeton d'IdP d'entreprise vaut pour des milliers
    de comptes — l'accepter d'office ferait de l'IdP l'unique autorité d'accès, supprimant la 2ᵉ décision
    locale qui EST le firewall. JIT/provisioning = l'app pose son propre vérificateur (le contrat est une
    fonction) ou son `users` (`provisionOAuthUser` existe déjà côté `@nodefony/user`).
  - **Surcharge PAR ZONE** : `areas.<z>.subjectPolicy` / `ephemeralRoles` (schéma : `subjectPolicy`
    exige `external-jwt` dans la zone ; `ephemeralRoles` exige `ephemeral` écrit dans la MÊME zone).
    `SecuredArea` résout les rôles au boot (zone `ephemeral` muette ⇒ `[]`, jamais les globaux).
    Transport : `createToken` pose la zone sous l'attribut `subjectArea` SEULEMENT si elle surcharge
    (0 coût ailleurs) ; `ExternalSubjectResolver.resolve` lit `area?.subjectPolicy ?? global`.
  - 🔴 **La BORNE du jeton voyage avec l'identité** : `IAccessPrincipal` porte `expiresAt`/`issuedAt`
    (**secondes** epoch, comme les claims) + `tokenId`, que `RemoteJwtVerifier` remonte du payload
    vérifié et que l'authenticator repose sous les MÊMES noms que `JwtAuthenticator` (`claims`,
    `jti`). Sans elle, `FirewallRealtimeAuthenticator` ne trouve aucune borne : une socket WS
    ouverte au nom d'un jeton tiers ne peut JAMAIS être fermée (ni `exp`, ni `jti`, ni `invalidBefore`).
    Une requête HTTP finit avant que la question se pose — une connexion durable, non. Atteignable
    dès qu'une zone `external-jwt` garde `realtime` à son défaut, qui vaut **`true`**.
  - 🔴 Filet frère (`FirewallRealtimeAuthenticator`) : le fail-closed porte sur ce qu'on PEUT
    vérifier — `exp` absent **ET** (aucun store **OU** ni `jti` ni `iat`). Formulé « pas de borne ET
    pas de store », il ne mordait pas quand un store existait mais n'avait aucune prise : interrogé
    avec `jti = null`/`iat = null`, il ne peut répondre que « toujours valable ».
- ⭐ **`resource` (RFC 8707) sur le grant** : le client NOMME sa cible, l'audience cesse d'être un défaut
  de config. `jwt.audiences` = **liste BLANCHE de ressources demandables** (la 1ʳᵉ = défaut), complétée
  EN FIN par la `resource` de chaque zone (`jwtRuntime.ts#resolveJwtRuntime`, partagé émetteur + vérificateurs :
  un module apporte sa zone à jeton par `module-security` sans toucher `jwt.audiences`, que la fusion
  profonde écraserait par index). ⚠️ Liste d’ÉMISSION, pas d’acceptation : une zone `jwt` n’exige QUE sa
  `resource`, ou l’audience par défaut sans `resource` (`JwtAuthenticator.ts#JwtAuthenticator.authenticate`, RFC 9068 §4)
  — un jeton MCP n’ouvre pas une zone à jeton ; hors liste,
  multiple, non-URI ou fragment ⇒ **`InvalidTargetError` (400, `invalid_target`)**, jamais servi avec
  l'audience par défaut. Une seule ressource par jeton (§3 : plusieurs destinataires ⇒ chacun peut agir
  chez les autres). L'audience ACCORDÉE est stockée au record refresh et **rejouée à la rotation** —
  `resource` au refresh doit l'ÉGALER (§2.2), sinon 400 : sans quoi la rotation serait la porte dérobée
  vers une audience refusée à l'émission. 🔴 **L'ordre compte** : le credential est vérifié AVANT la
  ressource — inversé, le point de terminaison rendrait la carte des ressources protégées à un anonyme
  (400 vs 401). Verrouillé par banc.
- 🔴 **`peekIssuer(raw)`** (`src/authenticator/peekIssuer.ts`) = lecture NON vérifiée de `iss`, bornée à
  **8192 octets**, sans `jose` (`supports()` est SYNC). **AIGUILLAGE seul** : `jwt` et `external-jwt`
  reconnaissent le même `Bearer <jws>` → sans discriminant, en mode `first` le premier listé capture les
  DEUX familles et refuse la moitié des jetons ⇒ l'ORDRE de la config deviendrait une décision de sécurité.
  Chacun ne prend que SA famille (`jwt` : `iss === runtime.issuer` OU `iss` illisible ; `external-jwt` :
  `iss` ∈ allowlist). Banc : « l'ordre de la zone ne décide de RIEN ».
- 🔴 **`supports()` NE DOIT JAMAIS LEVER** : le firewall l'appelle **HORS** de son bloc de rattrapage →
  une exception = **500 provoquée par un anonyme** avec une simple chaîne dans `iss`. `canonicalIssuer`
  LÈVE sur tout ce qui n'est pas une URL https ⇒ égalité directe d'abord (0 alloc), normalisation GARDÉE
  par try/catch ensuite. Idem au constructeur : émetteur mal formé = ignoré (le vérificateur est l'autorité
  et loggue déjà CRITIC), pas fatal.
- 🔴 **`UnverifiableTokenError` (503) ≠ `AuthenticationError` (401).** Le firewall le laisse remonter TEL
  QUEL (cas spécial avant le fallback 401, comme `ThrottledError`/429) et ne pose **PAS** de
  `WWW-Authenticate` : ce n'est pas un défi, le porteur n'a rien à corriger. Un 401 sur panne enverrait le
  client renouveler en boucle un jeton bon et rangerait une panne d'infra dans la stat des échecs d'auth.
  **Message CONSTANT** (rendu au client, + pile d'appels en dev) ; la cause technique vit dans `detail`,
  journalisée par le firewall. Vécu : l'URL de l'émetteur défaillant fuyait dans le corps du 503.
- **RFC 8414 vit au CŒUR** (`nodefony` → `src/oauth/authorizationServer.ts`, PUR, 0 réseau) — security
  l'IMPORTE, ne le redéclare pas : `@nodefony/framework`, qui sert les routes de publication, n'importe
  jamais security, et le chemin bien connu doit rester écrit UNE fois. `canonicalIssuer` (https, ni requête ni fragment — RFC 8414 §2) ·
  `issuerMetadataUrls` (3 URL ordre NORMATIF : insertion oauth → insertion oidc → ajout oidc ; 2 si pas de
  chemin) · `validateIssuerMetadata` (**`issuer` du document ≡ celui demandé**, RFC 8414 §3.3 — sans quoi
  `attaquant.example` publie des clés au nom d'un émetteur légitime ; `jwks_uri` https mais PAS même-origine :
  Google sert `accounts.google.com` depuis `www.googleapis.com`) · `extractScopes` (`scope` string ET `scp`
  array — ignorer la 2ᵉ ferait paraître sans droits des jetons valides).
- ⭐ **La boucle complète s'éprouve SANS IdP tiers** : l'app de dev se déclare dans sa propre
  allowlist (`resourceServer.issuers += {issuer: "https://localhost:5152", algorithms: ["EdDSA"]}`),
  et un jeton émis par `/nodefony/security/api/token` entre par une zone `external-jwt`. ⚠️ Ce banc
  n'exerce PAS la découverte HTTP : un jeton à l'émetteur local est aiguillé vers la vérification
  LOCALE avant toute liste. La découverte RFC 8414 n'est éprouvée que par `remoteJwtVerifier.test.ts`
  (`fetch` injecté) et le banc Keycloak. Bancs live :
  `http/external-jwt-e2e.test.ts` (succès, 6) + `http/external-jwt.test.ts` (panne, 6).
  ⚠️ Le processus se joint en https : la CA de dev est posée parmi ses ancres par le service
  certificates de http (`addDefaultCaCertificate`, dev seulement, console comprise) ; une autorité
  d'ENTREPRISE passe par `http.certificates.extraCaFiles` (`NF_TLS_CA_FILE`). Sans confiance, la
  découverte échoue et la zone rend **503**.
  L'audience exigée par la zone vaut `https://localhost:5152` parce que `jwt.audiences` vide ⇒
  `[issuer]` (`resolveJwtRuntime`) : elle SUIT l'émetteur, elle ne se choisit pas.
- `JwtKeystore` (Ed25519) : source PRIORISÉE env (`keystore.keySetJson` ← `NF_JWT_KEYSET` de l'app) →
  fichier (`keystore.dir/keyset.json` chmod 600, création EXCLUSIVE `createSecretExclusive` : lien dur,
  `EEXIST` → relit la clé du gagnant ; workers de cluster = 1 seule clé) → mémoire+WARNING (éphémère).
  `kid`=thumbprint RFC 7638. `generateKeySet()` = SEULE génération (keystore, `security:secrets
--jwt-keyset`) ; `parseKeySet()` = SEULE lecture de forme (keystore + `refine` Zod de `keySetJson` :
  illisible → config refusée au boot, valeur jamais dans le message).
- 🔴 Prod + run qui SERT (`runProfile.servers`) + `jwt.enabled` + ni `keySetJson` ni `dir` →
  `BootConfigurationError` (`TokenService.#requireSharedSigningKey`, message multi-lignes : pourquoi +
  3 issues). Console (`orm:migrate`…) non concernée. Gotcha : un décor de prod qui SERT doit poser
  `NF_JWT_KEYSET` (CI `node.js.yml`, `production.yml.tpl`, `smoke-docker.sh`).
- `production.yml.tpl` job `image` (sans app installée) recopie le générateur en `node:crypto`
  (balises `nf-keyset:begin/end`) — `jwtKeystore.test.ts` EXÉCUTE la copie et la charge (garde de frontière).
  JWKS public via `createLocalJWKSet` (jamais `jku`/`jwk` header — §3.5) — JAMAIS `d`. Lazy async mémoïsé.
  ⚠️ jose v6 : `generateKeyPair("Ed25519",{extractable:true})` (pas `"EdDSA"`) ; header/verify = `"EdDSA"`.
- `TokenService` (service "tokenService", J4) : `issueForCredentials`(password grant → access JWT +
  refresh opaque **haché sha256** stocké), `refresh`(rotation + **reuse detection** RFC 9700 §4.14 →
  `revokeFamily`), downscoping (scopes ne montent jamais, REJUGÉS au refresh sur les rôles relus). **Orchestrateur du seam `ITokenStore.gc()`** :
  `runGc()` PUBLIC + timer `setInterval(base).unref()` à **phase jittérée** (`onBoot`/`onTerminate`) ;
  `gcIntervalS:0` délègue à un ordonnanceur externe (cron P5.0b). Pose `tokenStore`+`jwtKeystore` container.
- Endpoints JWT : `TokenAuthController` (@nodefony/framework) `/nodefony/security/api/token{,/refresh}`
  (`bypassFirewall`, montés si "tokenService"). Réponse RFC 6749 §5.1 (Bearer JSON, JAMAIS cookie/URL).
- **WebAuthn / Passkeys (J9)** — `WebAuthnService` (service "webauthn") : cérémonies FIDO2 (WebAuthn L3
  §7.1 registration / §7.2 authentication) déléguées à **`@simplewebauthn/server`** (lazy `import()`,
  externalisé rolldown, vendorless côté `/browser`). `generateRegistrationOptions`/`verifyRegistration`
  (stocke le credential) + `generateAuthenticationOptions`/`verifyAuthentication` (vérifie sig + counter
  anti-clone, MAJ état). RP de BASE au boot : `rpId` = config ?? kernel.domain, **IP→`localhost`** auto
  (le navigateur refuse une IP). RP PAR CÉRÉMONIE = `relyingPartyIdFor(host)` (dernier arg `host` des 4
  cérémonies, `Context.domain` passé par `WebAuthnController#host`) : pas d'hôte / IP / hôte = base ou
  SOUS la base → base (inchangé) ; autre hôte → lui-même en punycode SSI `HttpKernel.isTrustedHostname`
  (par NOM) ; sinon `WebAuthnError` **421** (corps constant au contrôleur), barrière absente = 421
  (fail-closed). Gotcha : `domainCheck` vaut `false` par défaut → aucun 421 avant routage, `Host` brut
  dans `context.domain` — le service est alors le SEUL juge. `#expectedOrigin(rpID)` = liste blanche
  config (vaut pour TOUS les hôtes), sinon **origine requête SI hostname===rpID** (dev localhost:port sûr). `authenticatorAttachment:"platform"` (défaut) = Touch ID/
  Hello **sans QR** ; `"cross-platform"`=clé/tél, `"any"`=les deux. Lazy import = règle gravée.
- `IWebAuthnCredential` (id b64url, **publicKey COSE** b64url, signCount, transports, BE/BS, userId,
  lastUsedAt) + `IWebAuthnCredentialStore` (findById/findByUser/**countByUser**/save/update/delete).
  ⚠️ `findByUser` **JAMAIS paginé** : `allowCredentials` est complet ou faux (le protocole n'a pas de
  « page 2 » — un authenticator absent de la liste ne peut pas répondre). Ce qui le borne = le
  **plafond** `passkeys.maxPerUser` (défaut 20), appliqué dans `verifyRegistration` APRÈS la vérif
  crypto et AVANT `save` (on peut poster `register/verify` sans passer par `register/options`) →
  `WebAuthnError` 409. Comptage **natif** (`COUNT`/`countDocuments`/`SCARD`), jamais `findByUser().length`.
  Sans ce plafond : `login/options` est `bypassFirewall` (par design) et prend un `username` → un
  anonyme force la lecture+sérialisation de N credentials d'autrui (amplification). SCARD Redis
  sur-compte les orphelins nettoyés paresseusement = **fail-closed assumé**. Store **pluggable**
  (`webAuthnCredentialStoreRegistry`, convention-frère tokenStore) : `memory` (volatile) + **`file`**
  (`FileWebAuthnCredentialStore` = Memory + persistance JSON **atomique** tmp+rename, flush coalescé +
  **`flushNow` à `onTerminate`** = 0 perte au restart). Driver = `config.passkeys.store` (`z.string()`
  pluggable, J9). **Adapters cluster ✅ J9** — AUTO-ENREGISTRÉS par LEUR module (`registerStores.ts`
  de drizzle/mongoose/redis, appelé à `onKernelRegister` ; sélection par nom, zéro câblage app) :
  `RedisWebAuthnCredentialStore` (HASH+SET, pas de TTL), `DrizzleWebAuthnCredentialStore` +
  `MongooseWebAuthnCredentialStore` (au-dessus de `IRepository`, mapping `Row↔contrat` car `nickname?`+
  readonly ; entité `webauthn_credential` `module:"security"`). Guards premier-arrivé : une app qui
  pose sa propre entité/fabrique AVANT garde la main.
- Endpoints WebAuthn : `WebAuthnController` (@nodefony/framework) `/nodefony/security/api/webauthn/
{register,login}/{options,verify}` (`bypassFirewall`, montés si "webauthn"). **register exige session**
  (me() → 401, Zero Trust) ; **login démarre une session ANONYME** (`AuthFlow.ensureSession`) pour porter
  le **challenge anti-replay** (`session.set`+**`save()` explicite** = persistance storage, sinon « No
  challenge » au verify déconnecté — bug clé) ; challenge à **usage unique** (lu→`set(null)`+save).
  login/verify OK → `AuthFlow.establishSessionFor` (session BFF, **anti-fixation regenerateId**, revalide
  actif/locked). Front Studio : bouton « Passkey/empreinte » au login + « Enregistrer une empreinte »
  (menu user), `@simplewebauthn/browser` `startAuthentication`/`startRegistration`.
- **Listing paginé (data plane)** — `listPage(IWebAuthnListQuery)`/`countCredentials` au contrat +
  `GET /nodefony/security/api/webauthn/list` RBAC `ROLE_NODEFONY_ADMIN` (`?userId&backedUp&q&limit&offset`,
  cap 200, service absent → `enabled:false` jamais 503). Vue `IWebAuthnCredentialSummary` **sans
  `publicKey`** (pas un secret, mais 0 valeur d'exploitation en console) ; porte `backupState` (passkey non
  sauvegardée = meurt avec l'appareil) et `signCount` (anti-clone §6.1.1). Ordre `createdAt` DESC + `id` ASC.
  Backends : offset natif (mémoire/Drizzle ×3 dialectes/Mongoose via `paginate` orm-core) · **curseur SCAN
  composite `skip:cursor`** en Redis (`COUNT` = indice d'effort, PAS un plafond → on mémorise les clés
  consommées) avec `countCredentials` = **-1** (capacité réduite assumée). Banc de contrat UNIQUE :
  `security/tests/support/webauthnPaginationContract.ts`, importé en relatif par les 3 adapters ; le banc
  Redis tourne en **double backend** (fake par défaut, vrai serveur si `NF_REDIS_TEST_URL`, base 10).
  ⚠️ Ce listing ne remplace JAMAIS `users/{id}/passkeys` ni `findByUser` (chemin chaud du login).
- Contrats : `IToken` (getUser/isAuthenticated/getRoles/getCredentials/**getScopes**/get-setAttribute),
  `IAuthenticator` (supports/createToken/authenticate/onSuccess/onFailure), `ISecuredArea`, `IFirewall`,
  `IAccessVoter` + `VoterVote` (GRANT/DENY/ABSTAIN).
- **OAuth2 social login (J9)** — `OAuth2Service` (service "oauth2") : flux Authorization Code **BFF**,
  **ZÉRO dépendance tierce**. Client interne `OAuth2Client` (`src/oauth/oauth2Client.ts`) : `generateState`
  / `generateCodeVerifier` (32 o base64url = 43 car., RFC 7636 §4.1), `createCodeChallenge` S256,
  `createAuthorizationURL(IAuthorizationRequest)`, `validateAuthorizationCode(ITokenRequest)` — les deux
  prennent un OBJET, et `additionalParameters` y verse ce qui n'est pas encore livré (`resource` RFC 8707,
  `nonce`) sans rupture ; une clé du protocole y est REFUSÉE en la nommant. `clientAuthMethod` REQUIS
  (`client_secret_basic` | `client_secret_post` | `none`) — plus de déduction sur la vacuité du secret.
  `postTokenRequest(ITokenEndpointClient, body)` = SEULE implémentation de l'authentification client +
  lecture de réponse (échange de code ET `client_credentials`). `requestClientCredentialsToken({ issuer,
clientId, clientSecret, clientAuthMethod?, scopes?, resource? })` (`src/oauth/clientCredentials.ts`,
  RFC 6749 §4.4) : découverte RFC 8414 → grant ; secret vide refusé AVANT réseau ; `none` exclu du type.
  Keycloak : `sub` du compte de service = UUID tiré à l'import ⇒ zone réceptrice en `ephemeral`.
  (POST form, Basic RFC 6749 §2.3.1 percent-encodé
  AVANT base64 ; `none` ⇒ `client_id` seul dans le corps, `client_secret_post` ⇒ les deux ;
  `Accept: application/json` sinon
  GitHub répond en form-urlencoded ; refus lu sur le champ `error` MÊME en HTTP 200 — cas GitHub).
  `OAuth2Tokens` = enveloppe, un champ absent LÈVE en le nommant. Corps JSON lu BORNÉ **pendant** le flux
  (`readJsonObjectBounded`, `src/oauth/httpJson.ts`) — une borne posée après `text()` ne protège rien ;
  `redirect: "error"` sur les 3 appels sortants (un POST redirigé est rejoué en GET, et `Authorization`
  porte le secret) ; `fetch` INJECTABLE (option) — c'est la voie pour éprouver sans réseau, jamais
  remplacer le `fetch` du processus. `createAuthorization` (state + code_verifier + URL) /
  `exchangeAndProvision` (valide **iss** RFC 9207 → `validateAuthorizationCode` → `fetchProfile` →
  provisionne) ; fournisseur résolu en **single-flight** (la PROMESSE est mémoïsée, retirée si échec).
  🔴 **`iss` (RFC 9207) = règle à TROIS états**, portée par `IOAuthProvider.issuerPolicy`
  (`{issuer, requireIssParameter}` | `null`) : annoncé+absent ⇒ REFUS · présent+discordant ⇒ REFUS ·
  non annoncé+absent ⇒ ON CONTINUE. §2.4 dit « if the parameter is present », §2.3 fait ANNONCER le
  support (`authorization_response_iss_parameter_supported`, lu par la découverte) — exiger `iss`
  d'un serveur qui ne l'a pas promis refuse un serveur CONFORME (Entra). La défense anti-mix-up
  PRINCIPALE est ailleurs : redirectUri par fournisseur + contrôle du fournisseur de retour
  (RFC 9700 §4.4.2.2) ; `iss` est la seconde ceinture. `null` pour un non-OIDC (github).
  🔴 **Découverte RFC 8414 = `src/oauth/metadata.ts`, qui n'en réimplémente RIEN** : `canonicalIssuer`,
  `issuerMetadataUrls` (3 URL, ordre NORMATIF §3.1 : insertion oauth → insertion oidc → ajout oidc) et
  `validateIssuerMetadata` (égalité §3.3, sur les formes CANONIQUES des deux côtés) viennent de `nodefony`
  — la même implémentation PUBLIE nos métadonnées et LIT celles d'autrui. metadata.ts n'ajoute que le
  transport. `issuer` discordant ⇒ REFUS **sans repli** sur l'URL suivante ; émetteur `http` refusé
  PARTOUT (injecter `fetch` pour tester, pas affaiblir la règle) ; `code_challenge_methods_supported`
  sans `S256` ⇒ refus.
  **`discoveryUrl`** (fournisseur `oauth2.providers.<p>`, émetteur `resourceServer.issuers[]`,
  `requestClientCredentialsToken`) : LIEU de lecture seul (`metadataCandidateUrls`, cœur) — l'égalité
  §3.3 ne bouge pas. `http` admis UNIQUEMENT pour `token_endpoint` + `jwks_uri` sur l'origine EXACTE de
  `discoveryUrl` (`isBackChannelTransportAllowed`, cœur) ; `authorization_endpoint`/`end_session_endpoint`
  (navigateur) restent https. Validée au boot (Zod `discoveryUrlSchema` + ctor `RemoteJwtVerifier`).
  Cas réel = Keycloak `KC_HOSTNAME` (URL) + `KC_HOSTNAME_BACKCHANNEL_DYNAMIC=true` (constaté 26.8 :
  jeton/clés/userinfo suivent l'adresse interrogée, autorisation/déconnexion restent publiques).
  Type rendu = `IDiscoveredAuthorizationServer` (à NE PAS confondre avec
  `IAuthorizationServerMetadata` du cœur, qui décrit le document PUBLIÉ). Registry pluggable
  `registerOAuthProvider` (fabrique **sync ou async** — découvrir = construire) — builtins
  **google/keycloak/oidc/github** : les trois premiers via `createDiscoveredOidcProvider` (émetteur seul,
  `decodeJwt` de `jose` LAZY — signature non vérifiée, canal TLS direct, OIDC Core §3.1.3.7 ; mais les
  AUTRES exigences du même § sont contrôlées : `iss` ≡ émetteur, `aud` contient le `client_id`, `exp`
  non périmé, `sub` non vide — `assertIdTokenClaims`). ⚠️ **Entra `common`/`organizations` ne se
  découvre PAS** : son document publie `issuer` avec le gabarit littéral `{tenantid}`, que l'égalité
  §3.3 refuse — mono-locataire OK, multi-locataire = adaptateur dédié. github =
  endpoints en dur + mapping non-OIDC (`/user`+`/user/emails`). Provisioning délégué au service `users` SI capability
  `IOAuthUserProvisioner` (duck-type, **fail-closed** sinon). Le social login produit une **session BFF**, PAS
  d'authenticator firewall (calque WebAuthn login). Décision identité : [[project_oauth2_social_identity]].
- Endpoints OAuth2 : `OAuth2Controller` (@nodefony/framework, dans `nodefony/controller/`) `/nodefony/security/
api/oauth2/{provider}/{authorize,callback}` (`bypassFirewall`, montés si service "oauth2") : authorize pose
  state+verifier en **session anonyme** → 302 fournisseur ; callback **compare state** (anti-CSRF, usage unique)
  → `exchangeAndProvision` → `AuthFlow.establishSessionFor` (anti-fixation) → 302 successRedirect (échec →
  failureRedirect). Banc E2E réel `oauth2-flow` 6/6 (@nodefony/http).
- **Déconnexion fédérée, deux sens.** RP-Initiated : `rememberLogout` pose l'indice (fournisseur, ID token,
  sid) en ATTRIBUT `oauth2:logout` (lu par `logoutUrlFor` → `logoutUrl`). Back-Channel : `POST …/{provider}/
backchannel-logout` (`bypassFirewall`, 0 session, 0 CSRF — la signature authentifie) → `backchannelLogout()`
  : `IOAuthProvider.verifyLogoutToken?` (OIDC découvert : `RemoteJwtVerifier.verifyClaims`, aud=clientId,
  algos ID token SANS `HS*`, iat/exp/jti/events exigés) → `readLogoutTokenClaims` (sub|sid, `events`, PAS de
  `nonce`) → anti-rejeu `jti` par process (borné) → `sessions.destroyWhere(filtre, prédicat)`.
  🔴 L'énumération des sessions REDACTE `Attributes` (tous stores) : l'index du canal arrière vit en
  MÉTADONNÉE `oauth2:federation` {provider, sid} (`setMetaBag`), jamais l'ID token. Ne ferme que les sessions
  ouvertes par CE fournisseur. Réponses : 200 / 400 `invalid_request` (refus ET panne) / 404 / 501, `no-store`.
  WS fermées au tick du hub (≤ 30 s). Keycloak : _Front channel logout_ ON ⇒ il n'appelle PAS le canal arrière.
- **Boot OAuth2** : `checkProviderIssuer` (oauth2.ts) → `BootConfigurationError` (fatal dev+prod) si `issuer`
  mal formé (`canonicalIssuer` du cœur, https RFC 8414) OU absent quand la fabrique a déclaré
  `registerOAuthProvider(n, f, { requiresIssuer: true })` (builtins keycloak/oidc). Run `servers: true` →
  `#probe` construit chaque fournisseur au boot SANS attendre ; échec = WARNING + `#unreachable[nom]`
  (lazy, `Object.create(null)`) → retiré de `listDisplayProviders` (PAS de `listProviders` : authorize
  reste ouvert) ; retry ≥ 30 s (`UNREACHABLE_RETRY_MS`) déclenché par l'affichage. Console = 0 réseau.
- **`IOAuthUserProvisioner` / `IOAuthProfile`** (@nodefony/user) : capability de provisioning **Shadow User JIT**
  (find-or-create). `UserService.provisionOAuthUser(profile, {defaultRoles, allowSignup})` = défaut : crée
  `password:null` + rôles `policy.defaultRoles` (ROLE_USER) + `addSocialProvider` ; **zéro liaison-email auto**
  (anti account-takeover). OAuth = authn pas authz (rôles à la création, base=vérité) SAUF `roleMapping` déclaré.
  user n'importe RIEN de security.
- **Rôles gérés par l'annuaire** : `providers.<n>.roleMapping` (rôle IdP → rôle app) + `rolesSource`
  (`client` défaut = `resource_access.<clientId>.roles`, `realm`, `groups`). Logique PURE unique
  `src/oauth/providerRoles.ts` (`compileProviderRoleMapping`/`mapProviderRoles`) — connexion ET API.
  Connexion : claims du JETON D'ACCÈS (`decodeJwt`, canal TLS direct ; Keycloak n'y met les rôles que là)
  ∪ `profile.raw` → `policy.providerRoles`. API : `IAccessPrincipal.claims` (vérifiés) →
  `syncOAuthRoles(provider, sub, roles)` (duck-type sur `users`) au lieu de `loadUserByOAuth`. Côté user :
  `roles` = ensemble EFFECTIF, trace `metadata.providerRoles.<provider>` ; recalcul = (roles − trace) ∪
  accordés ; écriture seulement si changé. Rôle absent de la table = ignoré. `ROLE_NODEFONY_*` en valeur
  → refus Zod au boot (`BootConfigurationError`). Jeton d'accès opaque → aucun rôle géré (fail-closed).
- **API Keys / PAT (P6.12)** — clé = bearer **opaque** `nf_<pubid(8)><secret(43)><crc(6)>` (base64url
  positionnel, 1 seul `_`). `apiKeyFormat.ts` (PUR) : `generateApiKey`/`parseApiKey`/`hashApiKey`/
  `looksLikeApiKey` + **CRC32 local** (checksum PUBLIC : rejet O(1) sans store = anti-DoS + secret-scanning).
  Repos = `sha256(token entier)` (secret 256 bits → pas de pepper/argon2, raison : non brute-forçable).
  `ApiKeyAuthenticator` (`apikey`) : `supports`=Bearer+préfixe `nf_` ; `authenticate`=`parseApiKey` (forme+CRC
  AVANT store) → `findByHash` → checks `kind:"pat"`/révoqué/expiré/**ban `invalidBefore`** → `loadUserByIdentifier`
  (rôles frais) → `markUsed` **throttlé** (`lastUsedThrottleS`, 0 write hot path) → promote + `scopes`/`apiKeyId`
  en attribut ; 401 **uniforme** (anti-énum). **Discrimination JWT/PAT par FORME** : `JwtAuthenticator.supports()`
  resserré à `a.b.c` (JWS compact, 3ᵉ `*` → `alg=none` reste routé jose) → les deux cohabitent dans une zone.
  `ApiKeyService` (`apiKeys`) : `createForSubject`/`listForSubject`/`revokeForSubject`/**`listPagePat`** sur le **même `ITokenStore`**
  que JWT (record `kind:"pat"`, secret affiché **1×**) ; cap `maxPerSubject`→409, scopes ⊆ `allowedScopes`→400, scope non obtenable→403 (4ᵉ arg `roles`, omis = aucun rôle),
  `tenantId` rempli→400 (multi-tenant inexistant, personne ne cloisonne dessus ; même règle que `WebhookService.register`),
  expiry `defaultExpiryDays`, IDOR→`false`. **TokenService possède le store+gc** : boot étendu `jwt.enabled ‖
apiKeys.enabled` (keystore JWT seulement si jwt) ; `isEnabled()`=capacité JWT (keystore). Endpoints =
  `ApiKeyController` (@nodefony/framework, couplé par nom `apiKeys`+`authFlow`) `/nodefony/security/api/keys`
  POST/GET/DELETE — **PAS `bypassFirewall`** (zone data plane session BFF ; porteur = `authFlow.me`, jamais autrui ;
  DELETE clé d'autrui→**404** anti-énum). Builtin `registerAuthenticatorFactory("apikey", …)`. Banc : 44 unit + e2e
  `http/apikey-flow.test.ts` (8, matrice d'attaques + IDOR + coexistence JWT/PAT). RFC 6750/7009/6749.
- **Clé liée à une porte MCP** : `IAccessTokenRecord.audience` non vide = UNE ressource (RFC 8707, forme
  canonique). Liaison dans les DEUX sens, dans `ApiKeyAuthenticator.#verify(raw, audiences|null)` : clé de porte
  refusée en zone, clé de zone refusée à une porte. `verifyForResource` REJUGE les scopes sur les rôles actuels
  (à une porte, le scope est la seule autorité) — `JwtAuthenticator.verifyForResource` fait de même pour un
  jeton de l'application ; un jeton d'émetteur tiers garde les scopes que cet émetteur accorde. Émetteur du principal = `API_KEY_ISSUER`. Posé sous
  `ACCESS_KEY_VERIFIER` (cœur) par le service `accessTokenVerifier`, consulté par la seule porte qui écrit
  `authorization.apiKeys`. Commandes `security:mcp:token` / `security:mcp:key` = base commune
  `command/mcpCredentialCommand.ts`, elle-même sur `command/credentialCommand.ts` (partagée avec
  `security:api:key` = clé de ZONE, compte requis en script, droits lus par nom au service
  `apiScopeCatalog` posé par framework) : question ssi valeur absente ET `mayAsk` (`canAsk()` du cœur, jamais sous
  `--json`) ; tout se choisit AVANT d'émettre. Les deux lisent les portes de TOUS les modules →
  `nodefony.loadAllModulesFor`.
- **Journal d'audit (P6.14)** — événements de sécurité = **transitions d'état** (≠ trafic `JsonAuditLogger`
  P3.1). `AuditService` (`auditService`, `IAuditSink`) : `record` **no-op coût NUL si off** (`audit.enabled`,
  ON défaut OWASP A09), stamp `id`+`ts` centralisé, fan-out live **lazy** (`subscribe`, lot 4), `gc` rétention
  `unref` ; pose `auditStore`. **Store PLUGGABLE** (`audit.store`, défaut `memory`) résolu par
  `auditStoreRegistry` (`registerAuditStore`/`getAuditStoreFactory`/`listAuditStores`, calque
  `tokenStoreRegistry` ; driver inconnu → WARNING + audit désactivé, jamais de crash) : builtin `memory`
  (`MemoryAuditStore` FIFO borné, `listPage` curseur récent→ancien) ; `drizzle` = `DrizzleAuditStore` persistant
  append-only (P6.18, auto-enregistré par le module drizzle — sélection `audit.store:"drizzle"` seule). **Secret jamais dans l'event** → presence-only `flags`. **Émission EXPLICITE par point** (pas EventEmitter firewall : Token/
  ApiKey/OAuth émettent hors chaîne). Helpers `recordAudit(container, draft)` (résout `auditService`, no-op si
  absent) + `readAuditContext(ctx)` (ip/ua/requestId+flags). **Agrégation des REFUS** (`audit.aggregate`, ON par
  défaut, `AuditRefusalAggregator` pur, horloge passée) : clé = catégorie+action+issue+motif+ressource+IP (IP
  `trustProxy`, non forgeable ; acteur HORS clé → bourrage d'identifiants = 1 source). Par fenêtre (`windowMs` 60 s,
  ouverte au 1er refus) : `burst` (10) écrits tels quels, la suite COMPTÉE (ni écrite ni diffusée), 1 ligne de
  synthèse `metadata.aggregated {count,firstTs,lastTs,windowMs}`, `actor: null`. `maxKeys` (10 000) → repli IP `*`.
  Balayage `setInterval` unref armé au 1er refus, coupé à vide ; `#shutdown` flush AVANT de lâcher le store.
  Succès JAMAIS agrégés. **Lot 2** (cold) : `AuthFlow` login.success/
  failure/throttled/logout ; `Authorization` access.denied (`#auditDeny`). **Lot 2b** (HOT-PATH, succès MUET) :
  `Firewall.handleSecurity` auth.failure/throttled/denied (helper `#recordAuth`, 4 sorties d'échec seulement) ;
  verrou WS `frame.denied` (`buildFrameAuthorizer({onDeny})` tiré sur refus only → 0 alloc hot-path ; câblé
  `#wireRealtime`) ; `TokenService` token.issued/reuse_detected + login.failure/throttled (grant) ;
  🔴 identifiant SAISI jamais recopié dans `actor` sans passer par `auditedIdentity()` (compte existant → nommé,
  sinon `null` + `metadata.identityUnresolved` : ce peut être un mot de passe tapé au mauvais champ) ; provenance
  (IP, requestId) absente du brouillon → complétée par `auditService.record` depuis l'ALS ;
  `ApiKeyService` apikey.created/revoked. **Pagination native jetons (standard core `IPage`/`IPageQuery`)** :
  `ITokenStore.listPage(ITokenListQuery{subjectId,kind,revoked})` + `countTokens` — filtres PORTABLES → helper
  `paginate()` orm-core côté SQL/Mongo (offset+total, tri createdAt DESC), curseur SCAN côté Redis (`nextCursor`,
  countTokens=-1, capacité réduite annoncée), mémoire = slice. `listAll()` GARDÉ = dump incident (cold-path).
  Façade `ApiKeyService.listPagePat`, `SecurityAdminApi GET apikeys` paginé serveur (fin du listAll O(N)). Banc de
  contrat UNIQUE `tests/support/tokenPaginationContract.ts` (modes offset/cursor), cross-package : prouvé mémoire +
  Drizzle sqlite/pg/mariadb/mysql + Mongoose + Redis.
  **TRI = le store DÉCLARE, le data plane DEMANDE** : `ITokenStore.sortableFields` (vocabulaire PUBLIC
  `TOKEN_SORTABLE_FIELDS` = `createdAt|name|subjectId|id`, `src/token/tokenSort.ts` — source unique importée par
  drizzle/mongoose, jamais recopiée) → `ApiKeyService.sortableFields()` → `parseTokenListQuery(query, sortable)`
  passe l'allowlist à `parsePageQuery` ⇒ le refus 400 d'un champ non déclaré est GRATUIT (garde du core). Redis ne
  déclare RIEN (`SCAN` sans ordre global) ⇒ tout `order` y est refusé, pas ignoré. Mémoire trie par `compareByOrder`
  (core), Mongo traduit `id`→`_id` (`translateTokenOrderMongo` — le jti EST le `_id`, aucun champ `id` au repos :
  sans traduction Mongo trie sur un champ absent SANS erreur). Nullables (`lastUsedAt`/`expiresAt`/`revokedAt`) HORS
  vocabulaire : placement des NULL divergent PG (tête en DESC) vs SQLite/MySQL/mémoire (queue) — à ouvrir quand le
  helper de pagination normalisera « absents en queue ». **Pagination native du JOURNAL (même standard)** :
  `IAuditStore.listPage(IAuditListQuery extends IPageQuery)` → `IPage<IAuditEvent>` — **curseur EXCLUSIVEMENT**
  (un journal reçoit des écritures pendant qu'on le parcourt : un `offset` glisserait). Curseur **composite
  auto-portant `<ts>:<id>`** (séparateur `:` = convention des curseurs Redis frères), donc : 0 SELECT de
  résolution côté SQL, et une page reste juste même si l'événement du curseur a été purgé par `gc` (un
  curseur-id, lui, rembobinait EN SILENCE à la page 1 → boucle côté console). Ordre total `(ts DESC, id DESC)`
  — l'ordre d'insertion ne suffit pas, une rafale à la même ms se départage par `id`. `total` refusable
  (`withTotal:false` → pas de `COUNT` sur une rétention longue) ; `hasNext` fiable dans les deux cas. Plafond
  de page DANS chaque store (défaut 100, max 500). Banc de contrat UNIQUE
  `tests/support/auditPaginationContract.ts` : mémoire + Drizzle sqlite/pg/mysql. **Data plane lot 3** :
  `SecurityAdminApi` (`IAdminApi` ns "security") `GET /nodefony/security/api/audit/events`
  (`?…&limit&cursor`) RBAC `ROLE_NODEFONY_ADMIN`, 503 si off ; `parseAuditQuery` pose TOUJOURS un `limit`
  (le contrat de page n'admet pas « tout »). Table actions = README §Audit. **Stream live lot 4** : canal WS `nodefony:audit` (`createAuditBridge` calque `createSyslogBridge`,
  coalescé `{events,dropped}` ring borné, **lazy** : s'abonne à `AuditService.subscribe` au 1ᵉʳ auditeur,
  détache au dernier). Gardé **ROLE_NODEFONY_ADMIN** (plancher `security:` ajouté à `frameAuthorizer`,
  `SECURITY_CHANNEL_POLICY`, 1 cran au-dessus de `SYSTEM_CHANNEL_POLICY`). Enregistré comme **canal système**
  sur le hub (`RealtimeHub.registerSystemChannel` + `RealtimeService.registerSystemChannel` — fallback dans
  `subscribe` quand la factory du controller → null → servable par TOUT endpoint, ZÉRO couplage Studio). Câblé
  `Firewall.#wireRealtime` (couplé au verrou : jamais de canal d'audit non gardé). Seam multi-tenant : event
  portera `tenantId` (futur). Bancs : `auditService`/`auditEmission`/`auditEmissionHotPath`/`auditBridge` (25,
  dont 0-émission-succès + câblage WS bout-en-bout + bridge lazy/coalescing + garde super-admin). memory 9/9.
  ➡️ Console auditeur Studio P6.15 LIVRÉE.
- **Introspection firewall (data plane P6.15)** — `Firewall.describe()` + `describeRoleHierarchy()` (contrat
  `IFirewall`, DTO `contracts/IFirewallDescription.ts`) projettent l'état **RUNTIME** (zones montées /
  authenticators registre∪montés / défenses CSRF-CORS-headers-throttle résolues / hiérarchie transitive),
  PAS un re-parse de config. **Secret CSRF jamais exposé** (présence `synchronizerToken`, pas la valeur — règle
  audit). `SecurityAdminApi` ajoute `GET /nodefony/security/api/{firewall,roleHierarchy}` RBAC
  `ROLE_NODEFONY_ADMIN`, 503 sans service. ⚠️ 401 via curl = gate broker AVANT le handler → test
  `firewallIntrospection.test.ts` (10) prouve le handler lui-même + redaction secret. Conso = Studio page Firewall.
- **Zone ouverte à toute inscription** — `findZonesOpenToSignup(config)` (`src/openToSignup.ts`, PURE, SEULE
  implémentation) : zone `security` + `session` + sans `anonymous` + `roles` vide, ET `oauth2` actif + ≥1
  fournisseur + `allowSignup`. Rend constat + 2 gestes rédigés. Consommée par `#build` (1 `WARNING` par zone,
  au boot) et `describe()` (`roles`, `openToSignup`, `openToSignupNotice`) ; `doctor --live` LIT ces champs
  (kind `firewall-zone-open-to-signup`, informatif : orange, ne compte pas). Remède = `roles: ["ROLE_USER"]`
  (déclaration, comportement inchangé) ou `allowSignup: false`. Jamais par requête.
- **CSRF (J5)** — `Csrf` (`service/csrf.ts`, logique PURE sync, testable sans serveur) : défense **Fetch
  Metadata d'abord** (modèle Go 1.25 / OWASP 2025) + repli `Origin`/`Referer`. `enforce(req)` sur méthode
  state-changing (RFC 9110 §9.2.1 ; GET/HEAD/OPTIONS/TRACE = no-op) ; chaîne : (1) origine de confiance
  (`trustedOrigins` ∪ `cors.origins`) → OK même cross-site ; (2) `Sec-Fetch-Site` same-origin/none → OK,
  same-site → OK sauf `strictSameSite`, **cross-site → `CsrfError` 403**, inconnu → repli (W3C "SHOULD
  ignore") ; (3) repli : ni Origin ni Referer → OK (non-navigateur), sinon same-host requis. `Csrf.isStateChanging()`
  static = court-circuit hot-path. **`Firewall.enforceCsrf(ctx)`** : `#csrf` lazy (null si désactivé), court-circuit
  GET AVANT toute lecture d'en-tête, exempte `resolver.bypassFirewall` (calque OAuth), Host **brut avec port**
  (`headers.host`/`:authority`, PAS `ctx.domain` sans port). Câblé http-kernel **1 point** (après resolver,
  avant session/auth = rejet précoce). `CsrfError(403)` (RFC 9110 §15.5.4). Différé : `@CsrfProtect`/`@CsrfExempt`.
- **CORS (J5)** — `Cors` (`service/cors.ts`, pure, Fetch Standard) : `preflightHeaders(origin)` (Allow-Methods/
  Headers/Max-Age) / `actualHeaders(origin)` (Expose-Headers) → `null` si origine non whitelistée (0 en-tête =
  réponse non partageable). `*` SEULEMENT si `!credentials` ; sinon **reflète l'origine** + `Vary: Origin`
  (`reflectsOrigin()`). **`Firewall.handleCors(ctx): number|undefined`** : pose les en-têtes, **204** si preflight
  (`OPTIONS` + `Access-Control-Request-Method`). **⚠️ Câblé EN TÊTE de `handleHttp`, AVANT le routing** (un
  preflight n'a pas de route → le router lèverait 405 au pré-match → handleCors jamais atteint ; PROUVÉ par log).
  Donc PAS dans `handleFrontController` (bonus : le WS n'a pas de CORS). Court-circuit 204 = `writeHead(204)+end()`,
  ni parse ni firewall (preflight jamais authentifié, Fetch). **`*`+credentials INTERDIT au boot** (refine Zod fail-fast).
- **En-têtes de sécurité (J5, étape A)** — **SÉPARATION transport/applicatif** : le **socle transport**
  (nosniff/X-Frame-Options/HSTS) reste dans `@nodefony/http` (`onHttpRequest`, AVANT le pipeline → couvre statics
  - erreurs + serveur nu = secure-by-default) ; security ne le ré-émet PAS (1 source/en-tête, raison vérifiée par
    log). `SecurityHeaders` (`service/securityHeaders.ts`, pure) émet l'**applicatif** : CSP (statique ; nonce =
    étape B), Referrer-Policy, COOP/COEP/CORP, Origin-Agent-Cluster (`?1` RFC 9651), Permissions-Policy — table figée
    pré-calculée au boot. **`Firewall.applySecurityHeaders(ctx, contentType?, servedAsFile?)`** : ARMÉ sur la réponse au routage
    (`response.headerPolicy`), APPELÉ par `HttpResponse.writeHead` (h1/h2) ou `commitHeaders` (statique : type =
    extension, `/` final = inconnu) → **portée ADR-0024 §C11** : `responseKindOf` → document = HTML + tout XML
    (`text/xml`, `application/xml`, `*+xml` — sinon `form-action`/`base-uri` perdus) (CSP complète + nonce, tous en-têtes) ·
    script (CSP sans nonce, Referrer/COEP/CORP) · other (`default-src 'none'` + `frame-ancestors` de la complète,
    Referrer/CORP) ; `contentType` omis = document ; `null` = sans contenu → other ; 304 du pipeline → rien (côté http) ; 304 statique = politique du 200 (posée avant que send sache la copie fraîche, sans effet). Tables
    figées au boot (`headersForResource`). **§C1** : défaut `script-src 'nonce-{{nonce}}' 'strict-dynamic' 'self'` ;
    3ᵉ arg `servedAsFile` (posé par `commitHeaders` : statique + relais) → document = `headersForServedFile` (sans
    nonce NI `'strict-dynamic'`, tous en-têtes doc). `purgeNonceForDocument` = SEUL retrait du nonce d'un document
    (`cspNonces:false`, servi tel quel, `@Csp` sans nonce) : `'strict-dynamic'` part si la directive n'a plus ni
    nonce ni hash ; politique sans marqueur jamais retouchée ; table `script` (worker) GARDE `'strict-dynamic'`
    (`purgeNoncePlaceholder` seul). Pose par `setDefaultHeader` → valeur écrite par l'app GAGNE. `hasNonce`
    (politique non vide + `cspNonces` + marqueur) ⇒ AUSSI `Cache-Control: private, no-cache`
    (`NONCED_DOCUMENT_CACHE_CONTROL`, §C2 : cache partagé = nonce partagé ; `no-store` écarté = bfcache) ; app gagne
    (`/login` = `no-store`). `csp: ""` ⇒ ni CSP ni ce défaut (recette « CSP au proxy »). Route `@Csp`
    = sa politique quel que soit le type. ⚠️ un lecteur de la CSP AVANT l'envoi ne la voit plus (dev-warning
    `Controller.#warnUnsignedTags` lit après l'envoi). `headers.{hsts,frameguard,noSniff}` = délégués transport (describe). `hidePoweredBy` =
    no-op (Nodefony n'émet pas X-Powered-By). `referrerPolicy` = **enum W3C** (complétion+validation).
- **Contributions CSP des modules** (`Firewall.registerCspOrigins`, contrat `IFirewallGate` de http) : reçue AVANT
  `#build` (onBoot) = validée + RANGÉE, fusionnée à la composition (l'ordre des écouteurs ne décide de rien).
  Défaut `img-src 'self' data: blob:` — **0 hôte tiers** (ADR-0024 §C4) : avatars déclarés par le fournisseur
  OAuth CONFIGURÉ (`registerOAuthProvider(…, { imageSources })` → `OAuth2Service.#build`, contributeur `oauth2`),
  Gravatar par Studio via `@Csp` sur SES pages seulement, socket d'une autre origine par realtime
  (`realtime.publicOrigin`). Directive ABSENTE de la base = créée avec les sources de son REPLI
  (`csp.ts#FALLBACKS`, CSP3) + les ajouts, sinon `script-src-elem` perd le nonce ; `'none'` seul = durcit, 0 héritage ;
  `'unsafe-inline'` demandé = sans nonce/empreinte/`'strict-dynamic'` hérités. Base + `cspSources` +
  modules + `@Csp` se fusionnent ENSEMBLE (`Firewall.#cspParts` → `ICspParts` lu par `SecurityHeaders.#composeExtra`),
  jamais sur une politique déjà composée : l'héritage s'y figerait. `csp: ""` = aucune contribution de module. App : `headers.cspSources` = contributions NOMMÉES (pas par directive : `extend`
  fusionne les tableaux case par case), validées une fois (`#validatedAppCspSources`), fusionnées dans `#composeCspBase`.
- **Rapports de violation (ADR-0024 §C7)** : `headers.cspReport` (`true` défaut · URL app · `false`), lu par
  `Firewall.#validatedCspReportUrl` (URL invalide = RETIRÉE + ERROR, `csp.ts#reportUrlProblem`). `#composeCspBase`
  ajoute EN DERNIER `report-uri <url>; report-to nodefony-csp` (`csp.ts#withViolationReports`) sauf si la politique
  en déclare déjà → `#reportingEndpoints` posé seulement si ajouté → `Reporting-Endpoints` dans les tables document
  - script + fichier (jamais la politique étroite). Collecteur `cspReports` (`src/cspReports.ts#CspReportCollector`)
    posé au conteneur SEULEMENT si l'URL = `CSP_REPORT_PATH` (cœur) ; route publique montée par framework
    (`CspReportController.ts`, `bypassFirewall` + `@CsrfExempt` + `@Body({stream})` borné 8 Ko → 413). Collecteur :
    quota/IP `MemoryRateLimitStore` (http) 120/min, types `application/csp-report` + `application/reports+json`,
    URL sans identifiants/requête/fragment (non-HTTP(S) → schéma), extrait JAMAIS gardé, `Map` bornée 200 (moins
    récemment vue évincée), journal 1 ligne par violation neuve, 20/min + résumé. Lecture admin `csp-reports`
    (`SecurityAdminApi`), `{enabled:false…}` sans collecteur. Contrat `ICspViolation`/`ICspReportsSnapshot` au cœur.
- **DX config (J5)** — security **augmente `NodefonyModuleConfig`** (`declare module "nodefony"`, recette frère
  drizzle/mongoose) → `use("@nodefony/security", {…})` complète CLÉS + VALEURS enum + valide les types (sinon
  `Record<string,unknown>`). Enums complétés : coop/coep/corp/frameguard/referrerPolicy/sameSite/jwt.alg.

## Config

- `defineSecurityConfig(input={})` → Zod parse → `Object.freeze`. 18 sections : encoders, roleHierarchy,
  areas, cors, csrf, headers, rateLimit, jwt, **oauth2** (J9), apiKeys, webhooks, audit, studio (+ tokenStore/
  passkeys/totp/tokenExchange/realtimeChannels). Tout `enabled` (désactivable). `oauth2` : `{enabled, defaultRoles:
["ROLE_USER"], allowSignup, successRedirect, failureRedirect, providers:{<name>:{clientId, clientSecret,
redirectUri, issuer?, scopes}}}` — `issuer` requis pour keycloak (URL realm).
- `loginPage` (ADR-0015) : `{enabled:true, path:LOGIN_PAGE_PATH (cœur), title?, logo?, template?, password:true,
skin:"frontispiece" (LOGIN_PAGE_SKINS, cœur), layout?:"split"|"card"|"bare" (LOGIN_PAGE_LAYOUTS ; omis =
`LOGIN_PAGE_SKIN_SPECS[skin].layout`, résolu dans `describeLoginPage`)}` ; `path` = chemin local sans `?`/`#` (`safeRedirectPath`).
  Lue par `authFlow.describeLoginPage()` → `ILoginPageDescription | null` (type AU CŒUR, consommé par framework sans
  importer security) ; `null` = désactivée ou config invalide → 404. Fournisseurs relus à chaque appel, réduits à
  `{name,label}`. `oauth2.failureRedirect` OPTIONNEL : omis = `loginPage.path` (`getRedirects`), donc aussi le retour
  de déconnexion fédérée.
- `resourceServer` = **jetons émis AILLEURS** (≠ `jwt`, qui décrit ceux que Nodefony émet) :
  `{issuers:[{issuer, jwksUri?, algorithms:["RS256","ES256","EdDSA"], typ?, requiredClaims:[],
subjectMapping:"prefixed"|"subject"}],
subjectPolicy:"require"|"ephemeral", ephemeralRoles:[],
timeoutMs:5000, cooldownMs:30000, cacheMaxAgeMs:600000, clockToleranceS:5}`. `issuers` VIDE =
  aucun émetteur TIERS — le service `accessTokenVerifier` reste posé si `jwt.enabled` (émetteur
  local), absent sinon (pas de drapeau `enabled` propre).
  `algorithms` = enum ASYMÉTRIQUE seulement : les clés viennent d'un jeu public, `HS*` y ferait
  de la clé publique un secret de signature (RFC 8725 §2.1). Refus AU BOOT, pas à la vérif.
- `securityConfigJsonSchema()` = `z.toJSONSchema(schema)` → **Studio génère son formulaire**.
- `config.ts` = défauts SÛRS ENTIÈREMENT commentés (réf humaine). Zones : champ `host?` (vhost).
- `tokenStore` (J4) : `{store:"auto", gcIntervalS:600, gcJitter:true, retentionRevokedDays:30}` —
  store de jetons pluggable. `jwt.{issuer?, keystore:{keySetJson?,dir?}}` (issuer omis → `"nodefony"`).
- **Rôle ÉMETTEUR (RFC 8414)** : `TokenService.publishedIssuer()` = émetteur canonique publiable, ou
  `null` — vrai SEULEMENT si `jwt.enabled ∧ jwt.jwks ∧ canonicalIssuer(issuer)` passe (URL https).
  C'est LUI que `@nodefony/framework` interroge pour monter `/.well-known/oauth-authorization-server`
  - `/.well-known/jwks.json` (`IssuerMetadataController`) ; `null` ⇒ 404 + WARNING au boot. L'URL
    ne se DEVINE pas (`Host`/`X-Forwarded-*` viennent du client) → elle s'écrit (`NF_JWT_ISSUER`).
    Protocole RFC 8414 (les DEUX faces, lecture + publication) au CŒUR : `nodefony` →
    `src/oauth/authorizationServer.ts`. `JwtKeystore.publicJwk` = liste BLANCHE `kty/crv/x/kid/use/alg`
    (un spread laissait fuir `createdAt` dans le document PUBLIC).
- **Rôle SERVEUR DE RESSOURCE (RFC 9728)** : `Firewall.publishedProtectedResources()` rend une entrée
  par `area.resource` déclarée — la MÊME donnée que celle du défi `WWW-Authenticate`, donc le
  pointeur et le document ne peuvent pas diverger. `authorization_servers` = les émetteurs de
  `resourceServer.issuers`, jamais une seconde liste : publier autre chose enverrait le client
  demander un jeton à un émetteur dont on refuse ensuite la signature. Aucun émetteur, ou aucune
  zone à ressource ⇒ **rien** (un document sans `authorization_servers` est interdit par la RFC
  comme par la spécification MCP). Deux zones sur la même ressource (HTTP + WebSocket) ⇒ une seule
  entrée. Le MONTAGE appartient à `@nodefony/framework`, qui balaie le conteneur — d'autres modules
  déclarent aussi leurs ressources.
- Défauts : Zero Trust, CORS strict (jamais `*`+credentials), headers natifs (avancés COOP/COEP/CORP optionnels),
  Studio `enabled:false`/`exposure:localhost`.

## Commandes CLI

- `security:secrets` (`--json`, `--write`) : génère les clés attendues (NF_TOTP_KEY,
  NF_WEBHOOK_KEY, NF_CSRF_SECRET — 32 octets base64) + guide le câblage 3 fichiers
  `.env` → `env.ts` → `use()`. Détection PAR CLÉ de l'existant (✓ / lignes
  manquantes seules). `--write` = append des clés ABSENTES dans `.env` (`ENV_FILE`
  du cœur ; refus si `.env` tracké git).
  Référencée par les 3 warnings « clé ÉPHÉMÈRE » (totp/webhooks/csrf).
  Alerte « clé au repos absente » (totp/webhooks `#resolveKey`) : sévérité par
  `missingKeySeverity` (`src/crypto/secretCipher.ts`) — CRITIC/WARNING si le run SERT
  (`runWillServeTraffic`), DEBUG sinon ; la clé rendue ne dépend PAS du run (dev =
  éphémère, prod = null). Sans elle, la commande qui fabrique les clés criait CRITIC.
  JWT hors scope (keystore.dir/keySetJson = persistance, pas un secret à coller).
  ⚠️ commande SANS arg positionnel → `generate(opts)` : les options commander arrivent
  en PREMIER argument (pas `(arg, opts)`).
- `security:user:add <identifier>` (`--password`, `--roles` CSV, `--admin` =
  ROLE_ADMIN+ROLE_NODEFONY_ADMIN) : crée un compte via `container.get("users")`
  (hash par `UserService.createUser`). Prompt MASQUÉ en TTY (readline output muet).
  `kernelEvent: "onPostReady"` OBLIGATOIRE : le service users est posé par l'app à
  `onReady` → un kernelEvent onReady serait une course entre listeners du même event.
  Le retour console one-shot à onPostReady = `Kernel.finishOrPark` (fix : avant, le
  process ne se terminait jamais) ; erreurs métier via `process.exitCode = 1` (préservé).
  Le login HTTP attend `{ username, password }` (pas `identifier`).
- `security:user:password <identifier>` (`--password`) : change le mot de passe via
  `UserService.changePassword(user.id, clair)` — vise l'id INTERNE (deux comptes peuvent
  partager un identifiant), hash Argon2id, liste d'interdits appliquée (`WeakPasswordError`
  → message, jamais de pile). Prompt MASQUÉ + confirmation en TTY ; hors TTY, `--password`
  exigé. `changePassword` émet `USER_REVOKED_EVENT` (`reason: "password_changed"`) → la cascade
  (`userRevocationCascade.ts`) éjecte sessions et jetons : ce n'est PAS une option, un mot
  de passe change parce qu'il est perdu ou compromis. L'union `reason` du contrat
  `IUserRevokedEvent` porte donc quatre valeurs (`deleted`/`disabled`/`locked`/
  `password_changed`) ; la cascade ne la lit pas — elle est pour les abonnés (webhooks).
  ⚠️ `onPasswordChanged` (émis par `UserService`) n'est écouté par PERSONNE : ce n'est pas
  lui qui révoque, et s'y fier laisserait les sessions ouvertes.
- `security:user:list` / `security:user:delete` : liste et suppression. La suppression
  REFUSE le dernier administrateur actif (`countActiveAdmins`) — sans lui, plus personne
  n'administre l'app et le seul recours est une écriture directe en base.
- `security:oauth:doctor` (`-p <nom>`, `--json`) : diagnostic SANS connexion humaine,
  `OAuth2Service.diagnose()` → `diagnoseOAuthProvider` (`src/oauth/providerDiagnosis.ts`). Trois
  sondes : découverte (`IssuerMismatchError` du cœur → `issuer-mismatch`), point d'autorisation
  (`redirect: "manual"` ; 400 dont la page NOMME `redirect_uri` → `redirect-uri-rejected` — le
  nom du paramètre ne se traduit pas, la phrase si), point de jeton (code inventé :
  `invalid_grant` = secret accepté). Un `401`/`invalid_client` n'accuse le SECRET que si la
  sonde d'autorisation a prouvé le client connu ; sinon `client-rejected`. Keycloak 26.8 :
  secret faux = `unauthorized_client` 401, client inconnu = `invalid_client` 401 (d'où le statut
  porté par `OAuth2RequestError.status`). GitHub : codes propres traduits à la source
  (`providers/github.ts`, `bad_verification_code` → `invalid_grant`, `incorrect_client_credentials`
  → `invalid_client`). Fournisseur construit à NEUF (hors mémoïsation du login : un échec ne
  retire pas le bouton). Exit 1 = une sonde échoue, 78 = rien à diagnostiquer. Mêmes données :
  endpoint admin `security/oauth/diagnosis` et famille `oauth` de `doctor --live` (échecs seuls).
  ⚠️ La sonde d'autorisation passe par le `fetch` GLOBAL : un fournisseur à transport injecté
  (fixture `test-oidc`) y est vu injoignable — c'est vrai, son IdP n'existe pas.
- **Kit Keycloak = un dossier de code + un dossier d'assets** : `nodefony/keycloak/` (`keycloakRealm.ts`
  construit/fusionne, `keycloakRealmInput.ts` dérive de la config, `security-keycloak-realm.ts`
  commande, `scaffold.ts` contribution realm + thème) et `keycloak/themes/` à la racine du paquet
  (publié, `files`). Tout le reste d'OAuth est GÉNÉRIQUE OIDC (`src/oauth/`) ; `keycloak` n'y est qu'un
  fournisseur préréglé (`oauthProviderRegistry.ts`). `scaffold/contribute.ts` = point d'entrée
  générique du paquet (`nodefony.contribute`), il délègue à `contributeKeycloak`.
- Thème Keycloak (`keycloak/themes/nodefony/`) : 5 types — `login` (parent `keycloak.v2`), `account`
  (`keycloak.v3`), `admin` (`keycloak.v2`), `email` (`keycloak`, seule `html/template.ftl`),
  `welcome` (`keycloak`, choisi par le SERVEUR `KC_SPI_THEME__WELCOME_THEME`). Consoles : propriétés
  `logo=/img/logo.png` (barre INITIALE : la console admin concatène sans séparateur → 404 sinon),
  `favIcon`, `styles` = variables PatternFly 5 seules ; `nodefony.css` en DEUX exemplaires
  identiques (account/admin — un type ne lit que SES ressources ; test `scaffoldContribute`).
  Sombre : `:root.pf-v5-theme-dark` redéfinit les liens en brand-4 (brand-6 sur #1b1d21 = 2,93:1).
  Courriel : tableaux + styles en ligne, image en `url.resourcesUrl` (absolue).
- **Login Keycloak = jumeau de la page /login** : `template.ftl` pose le balisage de
  `nodefony/login.css` (`nf-layout`/`nf-hero`/`nf-stage`/`nf-card`, racine `.nf-kc` — pas
  `.nf-body`, classe du corps de carte de login.css) ; `resources/css/login.css` = COPIE À L'OCTET
  (test `loginStylesheet.test.ts` du cœur), `nodefony.css` = adaptation PatternFly → `--nf-login-*`
  seulement, aucune couleur en dur. Mise en page = `nfLayout` (theme.properties, split|card|bare),
  surchargée par un thème ENFANT. Habillages : 8 thèmes enfants LIVRÉS `keycloak/themes/nodefony-<skin>/login`
  (`parent=nodefony`, `styles` + `css/skins/<skin>.css`, `nfSkin` → `<body data-skin>`, `nfLayout` =
  `LOGIN_PAGE_SKIN_SPECS`) ; feuilles = COPIES À L'OCTET de `nodefony/assets/login/skins/` (test
  `loginSkins.test.ts` du cœur). `loginTheme` dérivé de `loginPage.skin` (`keycloakLoginTheme`) SEULEMENT si le
  realm a déjà un thème `nodefony*` (`currentLoginTheme`), sinon avertissement. Compose : dossier `themes/`
  ENTIER monté. `nodefony.css` repose taille/position du fond (le parent `keycloak.v2` le met en `cover` →
  motif étiré) ; page `login-login-config-totp` en 2 colonnes ≥ 960 px (`--nf-login-card-width: 820px`). Thème :
  `data-theme` posé sur <html> d'après la décision de Keycloak (`darkMode` du realm, classe
  `pf-v5-theme-dark`) ; `nf_theme` (`KEYCLOAK_THEME_PARAMETER`, posé par `withKeycloakThemeHint`
  depuis `IAuthorizationRequest.theme`, lui-même `?theme=` sur `/authorize`) le force pour tout le
  flux (sessionStorage) — Keycloak SEUL le reçoit. Pièges : `backdrop-filter` de `.nf-card` fait
  un bloc conteneur (sélecteur de langue) → `none` ; PatternFly met 64 px de marge au-dessus de
  l'en-tête. Login : nom du realm
  en TEXTE (`displayName`/`name`), jamais `displayNameHtml` (celui de `master` porte le logo
  Keycloak). Copies du logo déclarées dans `brandAssets.test.ts` (`keycloakThemeCopies`).
- Comptes importés : `realmRoles: [default-roles-<realm>]` (`keycloakDefaultRole`) — l'import
  n'accorde que les rôles listés ; sans lui la console du compte rend 401.
- **Service `keycloak`** (`KeycloakService`, `service/keycloak.ts`) = TOUTES les actions Keycloak
  sur une app VIVANTE : `realmPlan()`/`writeRealm()` (realm d'import dérivé + fusionné),
  `admin(provider)` → `KeycloakAdminClient` (`keycloak/keycloakAdmin.ts` ; jeton `admin-cli` du realm
  `master` GARDÉ jusqu'à expiration −10 s, 1 renouvellement sur 401 ; `request()`/`getRealm()`/
  `updateRealm()` PUT partiel), `applyLoginTheme({provider?, skin?})`. Garde AU CONSTRUCTEUR du
  client : `environment !== "development"` → `KeycloakAdminError`, émetteur non https refusé.
  Compte = `oauth2.providers.<p>.admin` (`{username,password}`), passé par l'app en `ctx.isDev`
  seulement (`NF_KEYCLOAK_ADMIN_USERNAME`/`_PASSWORD`). Thème hors `nodefony`/`nodefony-*` (ou
  absent) → `unmanaged`, jamais écrit. Les commandes et routes de dev passent par le service ; la
  contribution de scaffold (`create app`, `scaffold:sync` standalone, ZÉRO boot) appelle les
  fonctions pures — pas de conteneur à ce moment-là. Realm = `context.write` (SEMENCE, jamais
  rafraîchie : UUID par app, évolue par `--write`) ; thème = `copyTree` (copie SUIVIE, empreintes
  dans `scaffold.lock.json`, rafraîchie par `scaffold:sync --update` si intacte).
- Sonde `theme` du diagnostic OAuth : `IOAuthDiagnosisInput.pageCheck` (générique) ; `oauth2.diagnose`
  y branche `keycloakLoginThemeCheck(loginPage.skin)` → lit `/resources/<v>/login/<thème>/` dans la
  page d'autorisation (sans identifiant), `failed`/`login-theme-mismatch` si écart. Libellé côté
  cœur : `OAUTH_CHECK_LABELS` (`kernel/checks/live.ts`), confronté au producteur par `doctorLive.test.ts`.
- `security:keycloak:realm` (`--write [f]`, `--check [f]`, `--apply`, `--provider`, `--machine`,
  `--backchannel-origin`) : coquille d'affichage sur le service `keycloak`. Realm d'import DÉRIVÉ de la config effective
  (`deriveKeycloakRealmInput`, `keycloak/keycloakRealmInput.ts` — PUR) puis construit et
  FUSIONNÉ (`buildKeycloakRealm`/`mergeKeycloakRealm`, `keycloak/keycloakRealm.ts` — le même
  constructeur que la contribution `keycloak/scaffold.ts`). Fichier défaut = l'UNIQUE `.json` de `docker/keycloak/import/`, sinon
  `realm.json`. `onReady`, sans profil de données (aucune base lue). Exit 1 = `--check`
  désaccordé, 78 = fournisseur absent / émetteur sans `/realms/<nom>`.
  Audience = `oauth2.providers.<p>.audiences`, sinon la `resource` de TOUTES les zones
  `external-jwt` (+ avertissement s'il y en a plusieurs). La clé n'a AUCUN effet sur la
  vérification (la `resource` de la zone la porte seule) — elle ne sert qu'à écrire le realm.
  Hôte des URL de retour = celui de `redirectUri`, JAMAIS `kernel.domain` (adresse
  d'ÉCOUTE : `127.0.0.1` en dev). Production : ni secret ni adresse locale.
  ⚠️ Keycloak n'importe qu'à la CRÉATION du realm : mise à jour = import partiel (clients
  en Overwrite), jamais `down -v` sur le realm du dépôt (TOTP de `cci`).

## Behaviors

- `areas: {}` (défaut) → firewall = no-op (perf max). Zone protégée + anonyme → 401.
- `areas.<z>.entryPoint` (chemin de l'origine, refusé au boot sinon) : anonyme SANS preuve qui NAVIGUE
  (`GET`/`HEAD`, `Accept` text/html, `Sec-Fetch-Mode` navigate ou absent, contexte qui a `redirect`) →
  `302 <entryPoint>?from=<chemin>` (`src/entryPoint.ts`, `loginPagePath` + `safeRedirectPath` du cœur), pas de
  défi. API/fetch/POST/WS → 401 inchangé. Toujours un refus : audit `auth.denied/no_credentials` + l'erreur
  remonte (`onAuthFailure`) ; http `onError` envoie tel quel un 401 dont la réponse est `isRedirect`. Requête
  sur l'`entryPoint` lui-même → 401 (pas de boucle). Banc : `framework/…/integration/entry-point.test.ts`.
- `authenticators` = schéma OUVERT (`z.string()`) → plugins (apikey/ldap) sans éditer le core ; validés au runtime.
- En-têtes = **natif** (pas helmet). JWT = jose **(J4 ✅, EdDSA)**, OAuth = client interne (0 dep), bcrypt = `@nodefony/user`.
- **CSRF GLOBAL** (J5) : appliqué à TOUTE requête mutante (zone ou non) — défense gratuite sur GET (court-circuit
  méthode). `csrf.{enabled, fetchMetadata, sameSite(cookie), checkOrigin, strictSameSite:false, trustedOrigins:[]}`.
  `strictSameSite` (≠ attribut cookie `sameSite`) : same-site → 403 si true (multi-tenant). `trustedOrigins` (≠
  `cors.origins`) = alias multi-domaine, n'ouvre PAS la lecture CORS des réponses.

## Gotchas

- **Rôles de ZONE sur le temps réel** (`frameAuthorizer.ts#authorizeChannel`, 3ᵉ arg `zone` de `FrameAuthorizer`) : la poignée de main WS est dispensée des rôles de zone (`Resolver._areaSecurity`), donc le verrou de trames les applique — à toute trame non système dont la politique n'a pas de clause `roles` non vide (`roles: []` ne tranche rien), miroir de `hasRoleClause` HTTP. Le verrou ne devine PAS le protocole : c'est le hub qui retient la zone pour les notifications `ping`/`unsubscribe` et la requête `api.request` (jugée par la zone de SA route) — déduire « protocole » de « nom non déclaré » laissait passer une entrée déclarée sans politique. Namespace système = seul juge. Zone fournie par le hub (`RealtimeHub.setZoneForPeer`, posée seulement si la zone exige des rôles → 0 coût ailleurs). Étape SÉPARÉE d'`authorizeChannel` (restée identique : sans zone, un test de plus — mesuré dans le bruit) : `zoneAllows` lit d'abord le mémo FAVORABLE par jeton (`WeakMap<IRealtimeToken, ISecurityZone>`, ~+18 ns par appel en zone à rôles) ; `nameDecidesRole` (le nom tranche-t-il le rôle ?) n'est lu que sur le chemin du refus. `getRoles()` copie, jamais par trame ; refus non retenu. Ne PAS refondre la zone DANS `authorizeChannel` : retours précoces perdus + `const` de module = +8 ns pour TOUTES les applications (mesuré). Raison d'audit `zone_roles`. Preuves : `tests/unit/realtimeZoneRoles.test.ts` (dont PERF : 1 lecture de rôles pour 1000 trames) + `realtime/…/realtimeFirewallWiring.e2e.test.ts`.
- **Sous-chemin publié `@nodefony/security/testing`** (`nodefony/testing/index.ts`) : `createTestIdentity({ identifier, roles, scopes, user })` (jeton authentifié, `user` rendu à `@CurrentUser`) + `createTestFrameAuthorizer(hub, { roleHierarchy })` = le VRAI `buildFrameAuthorizer` (hiérarchie via `RoleHierarchyWalker`, `DEFAULT_SYSTEM_RULES`, aucune zone → `api.request` hors zone, pas d'audit). Pour le harnais `@nodefony/realtime/testing` : sans lui, les applications recopiaient un verrou `isAuthenticated()` qui laissait vert un canal mal protégé. `buildFrameAuthorizer` lui-même reste HORS `exports` (pièce interne du pare-feu). Aucun import de `@nodefony/realtime` (paquets disjoints) : le hub est reçu en paramètre, typé `IChannelPolicyResolver`. Gabarit `create controller --kind realtime` : paire refus ROLE_USER / accord ROLE_ADMIN sur `<canal>:snapshot`.

- **`grantableScopes` = qui OBTIENT un scope** (`src/token/scopeGrants.ts`) : `ScopeGrantPolicy` (exact > famille `préfixe:*` la plus longue, ordre des clés indifférent) + `refusedScopes(requested, roles, policy, hierarchy)` = SEUL juge des deux familles (`refusedAdminScopes` du cœur, rôles PLATS ; politique app, hiérarchie via `container.get("roleHierarchy")`). Appelé par `TokenService.#grantableScopes` (retire, RFC 6749 §3.3) ET `ApiKeyService.createForSubject` (403). Non déclaré = accordé. Clés `admin:read|write|*` refusées au boot — jugées dans `superRefine` du RECORD (Zod remplace le message d'une clé refusée par « Invalid key in record »). Ne borne PAS un jeton d'émetteur tiers. ≠ `@RequireScope` (contrôle d'USAGE).
- **Jeton porteur : `exp` + `iat` EXIGÉS, `iat` futur refusé** (`src/token/tokenTimeClaims.ts` : `REQUIRED_TIME_CLAIMS`, `isIssuedInFuture`, `CLOCK_TOLERANCE_S` 5 s) — UNE règle, deux appelants : `JwtAuthenticator.#verify` (maison) et `RemoteJwtVerifier.verifyClaims` (tiers, `requiredClaims` de l'émetteur s'y AJOUTENT). RFC 9068 §2.2. Pourquoi : sans `exp`, une socket ouverte par jeton n'a plus de borne ; jose ne contrôle `iat` que sous `maxTokenAge` (non posé), et un `iat` futur échappe à `invalidBefore` (`iat < seuil`). Gardé par `remoteJwtVerifier.test.ts` + `jwt.attack.test.ts`.
- **Zod v4** : `.default(()=>S.parse({}))` sur sections objet (`.default({})` refusé : TS2769).
- **Build** : `cd <pkg> && npm run build` (pas `npx rolldown -c` direct, flaky). zod + @nodefony/user en `external`.
- **Câblage http-kernel FAIT (J1)** : `handleSecurity` appelé HTTP + WS ; `startSession` AVANT le
  firewall (J3) — lazy inchangé. Hooks `beforeResolve`/`afterAuth`/`onAuthFailure` existent (P1.7).
- **Pont container (firewall `#provisionSharedServices`, au boot)** : `passwordEncoder`
  (= `encoderFromConfig(Object.values(config.encoders))`, 1re entrée = primary) + `loginThrottler`
  (UNE instance pour TOUTES les portes — Basic + JSON, même compteur NIST) + `credentialTransport`
  (`CredentialTransportPolicy`, toujours posée ; `enforce` = production && !`allowInsecureCredentials`).
  L'app résout `passwordEncoder` pour construire son UserService.
- **Secret en clair refusé en prod (403, avant throttle/verifier)** : 4 portes appellent
  `credentialTransport.assert(context, porte)` — `AuthFlow.login`, `AuthFlow.completeMfaLogin`,
  `UserPasswordAuthenticator.createToken`, `TokenService.issueForCredentials` (5ᵉ arg `context` :
  absent = CLI, pas de transport ; un endpoint HTTP DOIT le passer). Décision sur `context.scheme`
  (https/wss), jamais le transport → proxy TLS = `trustProxy`. Firewall : `InsecureTransportError`
  SANS challenge. Message = `INSECURE_TRANSPORT_MESSAGE` (cœur, `runtime/authRoutes.ts`), reconnu
  par login.js. Résolution de la politique : jamais figer un `null` (`??=` re-résout tant qu'absente).
  Plan d'admin : endpoint `credentials: true` → `executeAdminEndpoint` appelle
  `assertCredentialTransport` (fourni par `AdminApiController`) AVANT RBAC/handler — `UserAdminApi`
  marque `POST users`, `users/{id}/password`, `me/password`. Banc live prod :
  `CliIntegration.test.ts` (`NF_RUN_CLI_BOOT=1`). Hors périmètre : refresh token, Bearer, clé API.
- **Clé de sujet = `IUser.identifier`, JAMAIS `IUser.id`** : session, jetons/PAT/clés d'API
  (`subjectId`), secret TOTP, passkeys. Immuable. Le plan d'admin adresse par `{id}` → traduire
  d'abord par `resolveSubject` (`SecurityAdminApi.ts`, 503 sans service `users`). Les deux sont des
  `string` : passer l'`id` vise une clé vide et rend un SUCCÈS sans rien
  toucher. Un faux `users.findById` de test rend `identifier ≠ id`, sinon complaisant.
- **`UserService` = SEUL émetteur du cycle de vie d'un compte**, sur le bus du KERNEL, par
  `emitAsyncGuarded` (attendu ; un abonné qui lève est journalisé, les suivants passent, le geste
  écrit ne rejette pas). `create` → `USER_CREATED_EVENT` ; `USER_REVOKED_EVENT` ← `delete` (par
  `id`, un événement par compte effectivement supprimé), `updateOne` (`enabled:false` → `disabled`,
  `locked:true` → `locked`, `password` → `password_changed`), `changePassword`. Aucun transport
  (plan d'admin, CLI, contrôleur) n'émet : en ajouter un = double cascade. Security s'abonne UNE
  fois au kernel à `onKernelBoot` (`registerUserRevocationCascade`), avant tout compte — semés au
  boot (`onKernelReady` de l'app) compris. La cascade éjecte sessions + jetons
  (`revokeAccessArtifacts`, seule implémentation) et, pour `deleted` SEULEMENT, retire TOTP +
  passkeys (`removeAccountFactors`). La CRÉATION purge les trois (`purgeInheritedAccess`) : un
  compte neuf n'a rien émis ni enrôlé, tout artefact sous son identifier est hérité. Seuil de
  création tronqué à la SECONDE (`iat` JWT en secondes : à la ms, le premier jeton du nouveau
  titulaire tombait). Jamais de tri par `createdAt` (un import le remet à zéro).
- **Tout artefact d'accès est LIÉ à l'`id` immuable du compte** (`src/accountBinding.ts` :
  `isBoundToAccount`, seule règle de comparaison) — l'`identifier` est un nom qu'un compte recréé
  HORS framework (`DELETE` SQL, restauration, import) reprend sans émettre aucun événement. Où vit
  la liaison : access JWT = claim `uid` (`ACCOUNT_ID_CLAIM`) ; refresh + clé d'API =
  `record.metadata.accountId` (aucun schéma touché, `metadata` round-trip prouvé par le contrat
  des 4 stores) ; session = `metaBag.accountId` (`ACCOUNT_ID_KEY`, posé par `#openSession`). Relue
  par `JwtAuthenticator.#verify` (zone ET `verifyForResource`), `ApiKeyAuthenticator`,
  `TokenService.refresh`, `resolveBoundSessionIdentity` (SessionAuthenticator + `me()`). Artefact
  SANS liaison = refusé (message uniforme). **Même règle, même passe : la VERSION des
  identifiants** (`IUser.credentialsVersion`, `null` ≡ 0, incrémentée par `changePassword` et
  `updateOne({ password })`, jamais par le re-hachage) — claim `cv` (`CREDENTIALS_VERSION_CLAIM`),
  `metadata`/`metaBag.credentialsVersion` (`CREDENTIALS_VERSION_KEY`), écrite par
  `credentialsVersionOf(user)` à l'émission ; 3ᵉ paramètre OBLIGATOIRE de `isBoundToAccount`
  (aucune porte ne l'oublie). Artefact sans version ≡ 0 (déploiement sans déconnexion) ; type
  autre qu'un nombre = refusé. C'est ELLE qui garantit la coupure au changement de mot de passe —
  la cascade (`destroyByUser`, `revokeAllForSubject`) n'est qu'un nettoyage best-effort. Coût :
  une lecture de metaBag + une comparaison d'entiers, 0 alloc. `ApiKeyService.createForSubject` lit l'`id` dans
  l'annuaire `users` (jamais reçu de l'appelant) → 503 sans annuaire, 403 sujet inconnu. Pas de
  clé étrangère : `User` appartient à l'app, sessions/jetons vivent aussi hors SQL, un JWT n'est
  pas une ligne. Socket WS : identité figée au handshake (liaison contrôlée là) ; ensuite
  `UserRealtimeToken.confirmAccount` relit le compte (existe, actif, même `id`) avant chaque
  `api.request` SEULEMENT, pour `session`/`jwt`/`apikey` (`external-jwt` peut être éphémère, sans
  compte local). Bancs : `userRecreation.attack.test.ts` + vecteurs 🔴 de `jwt.attack`,
  `apiKeyAuthenticator`, `sessionAuthenticator`, `tokenService`, `realtimeIdentityRevalidation` ;
  live `framework/…/account-lifecycle-revocation.test.ts` (DELETE + INSERT SQL réels, SQLite du
  décor de dev, sauté en le nommant hors de ce décor).
- **`users` construit SANS container n'atteint pas le kernel** : ses événements partent sur son
  propre bus, personne n'écoute → avis de boot `USERS_SERVICE_WITHOUT_KERNEL`
  (`usersEventBusNotice`, à `onPostReady`). `provisionUsers` (app + gabarit) passe le container.
- **Changer son PROPRE mot de passe ferme aussi la session courante** : le service ne connaît pas
  le transport (`IAdminRequest` ne porte ni contexte ni session). ASVS 5.0 §7.4.3 exige au moins
  les autres. Banc live : `framework/…/integration/account-lifecycle-revocation.test.ts`.
- **userHandle WebAuthn = `IUser.id` (UUID)**, champ `IWebAuthnUser.handle`, repli SHA-256 de l'id
  (`userHandleBytes`) — WebAuthn L3 §4 : opaque, ≤ 64 octets, sans donnée personnelle. Jamais relu :
  l'authentification résout par l'id du credential stocké.
- **Résurrection de session** : `session.destroy()` pose `mutated=false` (sinon le saveSession de
  fin de requête RE-CRÉE le blob détruit — vu au banc logout J3). `AuthFlow.logout` pose aussi
  `context.session = null`.
- **macOS case-insensitif** : `securedArea.ts`→`SecuredArea.ts` via `git mv` (sinon casse Linux CI).
- 9 slots anti-refonte + plan S1-S6 + vision Studio : mémoire `project_p6_security_kit`.

## Compteurs de tête (facettes) — clés d'API & webhooks

- **Endpoints** : `GET apikeys/stats` (`{total,active,expired,revoked}`) · `GET webhooks/stats`
  (`{total,active,disabled,failing}`). **SÉPARÉS de la liste** : ces nombres ne dépendent ni de la
  fenêtre ni de l'ordre — les embarquer dans la page rejouerait N `COUNT` à chaque tour de page.
  `null` = le backend ne sait pas compter (Redis) ou la brique est coupée ; la console rend « — »,
  jamais `0` (un zéro se lit « aucun », pas « je ne sais pas »).
- 🔴 **Un endpoint de compteurs NE FILTRE PAS la dimension qu'il décompose** (`facetDimensions`,
  cœur). `stats?status=active` rendait `{total:5 … revoked:538}` : la facette écrasait le filtre du
  même nom. D'où `TOKEN_STATS_FILTERS` / `WEBHOOK_STATS_FILTERS` = le vocabulaire de la liste MOINS
  ces clés (`role`/`event`/`subjectId` restent : ils découpent une AUTRE dimension). Test par ressource.
- **`ITokenListQuery.status`** (`active|expired|revoked`) REMPLACE `revoked` : un booléen ne
  distinguait pas une clé utilisable d'une clé échue. Partition exhaustive, **révoqué l'emporte sur
  expiré**. Traduction unique `tokenStatusCriteria` (partagée SQL+Mongo, s'appuie sur `Criteria.$or`
  d'orm-core) ; Redis la duplique inline (frontière de paquet — il n'importe rien de `security` au
  runtime) et le banc de contrat garantit l'équivalence.
- **`IWebhookListQuery.failing`** (`failureCount > 0`) au contrat : la question d'exploitation la
  plus fréquente, et la carte qui l'affiche doit pouvoir filtrer le tableau sur la même population.
  Les facettes webhook se **RECOUPENT** (actif ET en échec) ⇒ aucune n'est déduite par soustraction.

## Webhooks — motifs d'abonnement et corps livré

- **Grammaire = celle des canaux** (ADR-0023 W2) : `matchesSubscription` appelle `compileChannelPattern` du CŒUR (security et realtime ne se connaissent pas). `*` = toute suite, reste littéral, ancré, 3 `*` max. Compilé UNE fois par tableau `events` (`WeakMap` clé = le tableau ; `update` pose un tableau neuf → recompilé). Au-delà de 3 `*` : `assertSubscriptionPatterns` lève dans `register` ET `update` ; un motif ancien resté en base ne désigne rien.
- **Corps** = `IWebhookPayload<T>` (`contracts/IWebhookPayload.ts`, exporté `export type`) : `id` = `webhook-id` (stable entre réessais), `timestamp` = heure de la TENTATIVE (l'heure de l'événement est dans `data.ts`), `type` = action d'audit. `#process` le construit sous ce type.
- **Sans `tenantId`** = périmètre PLATEFORME : reçoit tout, y compris ce qu'une version ultérieure rattachera à un locataire (W2). Noms de l'audit RÉSERVÉS pour l'émission applicative à venir (W3).
- **Cause de la mort d'une identité realtime** : `FirewallRealtimeAuthenticator.#buildBearerStatus` rend `TokenStatus` (store interrogé AVANT `exp`, puis `tokenStatusOf` — révoqué l'emporte) ; `UserRealtimeToken.status()` le relaie (session : dérivé de `isValid`, `false` = `revoked`). `isValid` = `status === "active"` (`toValidity`). `TokenStatus` vit au CŒUR, réexporté par `contracts/ITokenStore.ts`.

## Requêtes sortantes — `fetchPublic` (SSRF)

- **Primitive unique** `net/fetchPublic.ts#fetchPublic(url, options)` → `{ status, headers, body: Uint8Array, truncated, url, redirects }`. Jamais `fetch(urlUtilisateur)`. La règle de CIBLE reste `ssrfGuard.ts#assertPublicUrl` (appelée à CHAQUE saut, jamais recopiée).
- Connexion ÉPINGLÉE sur l'IP vérifiée (`lookup` ne propose que les IP jugées) ; un hôte déjà jugé dans l'appel n'est PAS re-résolu (même hôte en redirection = mêmes IP). `vettedAddresses` = IP déjà jugées par l'appelant pour l'adresse de DÉPART (webhooks) ; vide = ignorée.
- `maxRedirects` défaut 0 (un 3xx est rendu tel quel) ; `Location` relative résolue, chaque cible revérifiée (`SsrfError`) ; `cookie`/`authorization`/`proxy-authorization`/`host` retirés à chaque saut ; 303 (et 301/302 sur POST) → GET sans corps.
- `timeoutMs` = délai TOTAL (DNS + sauts + lecture), un seul minuteur ; `maxBytes` coupe la lecture ET détruit la connexion ; `accept-encoding: identity`, corps jamais décodé (pas de bombe).
- Erreurs : `SsrfError` (422, cible interdite, redirection comprise) ; `FetchPublicError` (`reason` = `timeout` 504 · `too-many-redirects` · `network`, 502). Un 3xx/4xx/5xx n'est PAS une erreur : c'est `status`.
- `webhookDelivery.ts#deliverWebhook` passe par elle (POST, `maxBytes` 2048, sans redirection). Banc d'attaque : `tests/unit/fetchPublic.attack.test.ts`.
