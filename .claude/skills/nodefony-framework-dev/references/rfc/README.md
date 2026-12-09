# Normes & RFC implémentées par Nodefony (bundle OFFLINE)

> Chargé à la demande par `SKILL.md`. **Cheatsheet normatif** : pour chaque norme que le cœur Nodefony
> implémente — le n°, les **sections exactes** utilisées, la **règle concrète** appliquée, et l'**ancrage
> code**. But : coder/auditer la conformité **sans réseau** et **sans re-fetch** (une RFC est IMMUABLE →
> 0 dérive). **Full-text des RFC IETF = bundlé OFFLINE** dans `ietf/rfcNNNN.txt` (55 fichiers, ~4,4 Mo) —
> 🔴 **corpus UNIQUE du dépôt** : aucun autre skill n'héberge de full-text RFC (`nodefony-rfc` en avait
> gardé deux copies byte-identiques, que rien ne resynchronisait) —
> `grep`/`awk` la section exacte **sans réseau**. Normes **non-RFC** (W3C WebAuthn/Trace Context, WHATWG
> Fetch/URL, OWASP, NIST, Standard Webhooks) → skill `nodefony-rfc` (raw GitHub + proxy `https://r.jina.ai/`,
> JAMAIS les sites HTML lourds). Inventaire vérifié : **41 RFC code + 25 delta mémoires**, 0 norme fantôme.
> Mettre à jour = éditer en place (pas de journal).

## 0. Fichiers PRÉSENTS offline (~5,6 Mo — `grep`/`awk` sans réseau)

- **`ietf/rfc<N>.txt`** — 55 RFC full-text : 1918 2778 2779 3856 3863 4226 4479 4648 5262 5263 5280 5424 5737 5789 5842 6121 6238 6265 6455 6585 6665 6749 6750 6797 6890 7009 7118 7239 7301 7519 7617 7636 7638 7692 8030 8188 8259 8291 8292 8414 8707 8725 9106 9110 9111 9112 9113 9207 9449 9457 9525 9651 9700 9728 9931.
  - **Web Push** (ADR-0031 N9, #990) : 8030 (envoi : `TTL` obligatoire, 201 accepté, 404 abonnement expiré §7.3, ≤ 4 096 o acceptés §7.2), 8188 (`aes128gcm`), 8291 (chiffrement, vecteur annexe A — son `Content-Length: 145` du §5 est faux, le corps fait 144 o), 8292 (VAPID ES256, `aud` = origine, `exp` ≤ 24 h, clés de signature et d'échange DISTINCTES §3.2) — code : `notification/…/channels/webPushCrypto.ts`.
  - **Présence** (ADR-0025, #760) : 2778 2779 4479 (modèle), 3863 5262 (PIDF complet / partiel), 3856 5263 6665 (notification SIP), 6121 (XMPP) — règles tirées : § 23.
  - 🔴 **Obsolètes RETIRÉES du corpus** (le dépôt cite la REMPLAÇANTE, jamais l'ancienne) : 2818 → **9110 §4.2.2** · 6125 → **9525** · 7230 → **9110/9112** · 7235 → **9110 §11** · 7807 → **9457** · 8941 → **9651**. RFC **9931** (2026) met à jour 9112 : sécurité des transitions de protocole optimistes (`Upgrade`, donc WebSocket et proxy inverse).
  - **Fraîcheur** : `npm run refs:check` (volet `nodefony-rfc/scripts/check-rfc-status.mjs`) — obsolescence et mises à jour d'après l'éditeur des RFC, révision courante d'un brouillon d'après le datatracker (0 à jour · 3 dépassé · 78 réseau).
- **`specs/` (non-RFC)** :
  - Cloud-native : `cloud-12factor.md`, `cloud-k8s-pod-lifecycle.md`, `cloud-k8s-probes.md`.
  - OWASP cheat sheets : `owasp-{authentication,authorization,csp,csrf,jwt,mfa,password-storage,rest-security,security-headers,session-management,ssrf-prevention,tls,xss-prevention}.md`.
  - `standard-webhooks.md` (Standard Webhooks v1), `draft-idempotency-key-header-08.txt` (IETF draft, révision courante ; rédactionnelle sur la 06 hormis le rejeu après complétion, assoupli en « réponse conforme à l’intention de l’utilisateur » — rejouer la réponse mémorisée reste conforme)..
  - Brouillons OAuth cités par la spec MCP 2026-07-28 (qui cite des révisions plus anciennes) : `draft-ietf-oauth-v2-1-16.txt` (OAuth 2.1 — la 16 retire PKCE `plain` et rend `iss` obligatoire côté serveur d'autorisation ; Nodefony envoie déjà S256 seul et vérifie `iss`, RFC 9207) · `draft-ietf-oauth-client-id-metadata-document-02.txt` (CIMD, `client_id` = URL ; non implémenté par Nodefony, qui n'est que serveur de ressources MCP). Révisions courantes posées à côté (`draft-ietf-oauth-v2-1-17.txt`, `draft-ietf-oauth-client-id-metadata-document-03.txt`) ; leur relecture contre le code, puis le retrait des anciennes : #738.
  - `xep-0045-multi-user-chat.xml` (XSF, XMPP — présence d'un salon, version 1.35.5) et `matrix-presence.md` (`matrix-org/matrix-spec`, module présence client-serveur) — présence, § 23.
  - `whatwg-sse.md` — WHATWG HTML §9.2 Server-sent events (format `text/event-stream`, `EventSource`, `Last-Event-ID`) ; SSE n'a PAS de RFC, la norme est cette section.
- **`specs/nodejs/*.md`** — 17 docs API Node.js **v26.11.1** (`doc/api/` du tag, passés à prettier — comparer à format égal) : `async_context` (ALS), `http`, `http2`, `https`, `net`, `dgram`, `tls`, `stream`, `worker_threads`, `cluster`, `crypto`, `events`, `process`, `perf_hooks`, `buffer`, `fs`, `globals` (`fetch`, `WebSocket`, `EventSource`).

> Manquant ici (HTML-only, fetch on-demand via `nodefony-rfc`/proxy) : W3C WebAuthn/Trace-Context/CSP, WHATWG Fetch/URL, NIST SP 800-63B, OWASP ASVS/WSTG/Top10. Les **règles** qu'on en tire sont déjà dans ce README (§1-22).

## Sommaire

1. HTTP core & sémantique · 2. WebSocket · 3. Cookies & sessions · 4. Proxy / trust / SSRF ·
2. CORS & Fetch Metadata · 6. CSRF · 7. Auth (challenge / Basic / Bearer) · 8. JWT/JWS ·
3. OAuth2 / social · 10. 2FA / TOTP · 11. Password hashing & crypto · 12. Certificats & TLS ·
4. En-têtes de sécurité · 14. Syslog & trace · 15. WebAuthn / FIDO2 · 16. Idempotence ·
5. Webhooks · 18. Throttling (NIST) · 19. Supply-chain

---

## 1. HTTP core & sémantique

- **RFC 9110 (HTTP Semantics)** — §15.4 redirections (whitelist `{301,302,303,307,308}`, défaut 302) · §15.5.21 (422) · §6.4.1 (204/304 sans corps) · §15.5.6 (405 + en-tête `Allow`) · §9.3.2 (HEAD sans corps) · §9.2.1 (méthodes sûres GET/HEAD/OPTIONS/TRACE → jamais 403 CSRF) · §8.3 Content-Type · §8.6 Content-Length exact. → `http-kernel.ts`, `Response.ts`, `ErrorRenderer.ts`.
- **RFC 9111 (HTTP Caching)** — §5.2.2 directives de réponse (`no-store`, `no-cache`, `private`, `max-age`, `must-revalidate`) · §4.2 fraîcheur · §5.3 `Expires` (ignoré quand `max-age` est là) · §4.4 invalidation après une méthode non sûre. Le framework POSE `Cache-Control` sans être un cache : ce qui l’oblige est ce qu’un cache en aval fera de ses réponses. → `Response.ts`, `ByteStream.ts`, `SseStream.ts`, `Controller.ts`, `firewall.ts`, `reverse-proxy.ts`.
- **RFC 9112 (HTTP/1.1)** — §7.1 chunked Transfer-Encoding (backpressure `highWaterMark`, resolve sur drain, pas de Content-Length avec chunked). → `src/context/http/Response.ts`.
- **RFC 9113 (HTTP/2)** — frames + pseudo-headers, serveur natif `node:http2`.
- **RFC 7301 (ALPN)** — négociation `h2` dans la poignée de main TLS (port 5152) ; le h2c (5153) s’en passe par connaissance préalable (RFC 9113 §3.3). Pour gRPC : un client TLS exige `h2` en ALPN, faute de quoi il refuse la connexion.
- **RFC 9112 §4** — reason-phrase US-ASCII imprimable · **RFC 9110 §5.6.4** quoted-string. → `forwarded.ts`, `tests/integration/http-rfc-errors.test.ts`.
- **RFC 6585** — 429 Too Many Requests + `Retry-After` (posé par le throttler). **RFC 6797** — HSTS (TLS-only, `max-age`+`includeSubDomains`). **RFC 9457** — Problem Details = OPTION (Nodefony diverge : champ `code`, pas `status`).

## 2. WebSocket

- **RFC 6455** — §7.4 close codes (1000/1001 going-away au shutdown gracieux AVANT cut TCP / 1009 Message Too Big) · §5.3 masking · §5.5.2-3 ping/pong (autoPong) · §8.1 validation UTF-8 (optionnelle, config) · §5.4 fragmentation réassemblée · `maxPayload` → 1009. → `WebsocketContext.ts`, `tests/unit/wsCloseCode.test.ts`. Helper pur `toWsCloseCode` (4xx→4004, jamais un code inventé).
- **RFC 7692** — permessage-deflate (défaut `false` ; `maxPayload` borne la décompression = anti zip-bomb). → `config/schema.ts`.

## 3. Cookies & sessions

- **RFC 6265 / 6265bis** — §8.8.1 SameSite (`Strict` dev / `Lax` prod) · préfixe `__Host-` si HTTPS (X-Forwarded-Proto honoré) · `HttpOnly` + `Secure` par défaut · `Max-Age`. Session `regenerateId()` anti-fixation (OWASP). → `src/context/Cookie.ts`, `tests/unit/Cookie.test.ts`.

## 4. Proxy / trust / SSRF

- **RFC 7239 (Forwarded)** — §4 syntaxe · §8.1 trust boundary stricte · §8.2 anti info-leak (jamais recopier la topologie interne en réponse) ; prioritaire sur `X-Forwarded-*`. → `src/context/forwarded.ts:parseForwarded()`, `trustProxy.ts`.
- **Proxy inverse embarqué** (`ReverseProxy`, service `reverse-proxy`) — chaque règle a son test réseau (`http/nodefony/tests/unit/reverseProxy.test.ts`) :
  - **RFC 9110 §7.6.1** — en-têtes de CONNEXION jamais relayés (`Connection` et ceux qu'il nomme, `Keep-Alive`, `TE`, `Trailer`, `Transfer-Encoding`, `Upgrade`, `Proxy-*`), dans les deux sens. **§7.6.3** — `Via` posé sur la requête ET la réponse (pseudonyme aléatoire par processus) ; **§7.6** « MUST NOT forward a message to itself » → un `Via` qui porte déjà notre pseudonyme = boucle. **§7.6.2** `Max-Forwards` : NON traité (TRACE/OPTIONS seulement, jugé de confort).
  - **RFC 5842 §7.2** — `508 Loop Detected` : défini pour WebDAV (`Depth: infinity`) ; emprunté faute de code de boucle de proxy dans RFC 9110 — le plus proche du registre IANA, à dire tel quel.
  - **RFC 9112 §6.1/§6.3** — cadrage du corps recalculé vers l'amont (TE l'emporte, `Content-Length` retiré) : un GET avec `Content-Length` transmet son corps, un DELETE chunked reste chunked. CL+TE ensemble = 400 par le parseur Node AVANT le proxy (prouvé). **§11.2** request smuggling. **§3.2.2** absolute-form : ne commence pas par le préfixe → jamais relayé.
  - **RFC 9113 §8.2.2** — en-têtes de connexion INTERDITS en HTTP/2 : une réponse amont HTTP/1.1 recopiée telle quelle fait lever `writeHead` (`ERR_HTTP2_INVALID_CONNECTION_HEADERS`). **§8.3.1** pseudo-en-têtes jamais transmis à l'amont ; `:authority` → `Host`. **§8.2.3** cookies recollés en `; ` par l'API compat (doc Node).
  - **RFC 7239 §8.1** — `Forwarded`/`X-Forwarded-*`/`X-Real-IP` crus d'un relais de confiance (`trustProxy`) seulement ; d'un pair direct, écartés et recommencés.
  - **RFC 6455 §4.2.1** — seul un handshake conforme est relayé (GET, `Upgrade: websocket`, `Connection: upgrade`, version 13, clé de 16 octets) : un `Upgrade: h2c` raccordé octet pour octet serait un tunnel non inspecté. **§10.2** — `Origin` par la MÊME règle que le serveur WebSocket (`HttpKernel.isWebsocketOriginAllowed`) → 403.
  - **RFC 5737** — `192.0.2.0/24` (TEST-NET-1), jamais routé : la cible du test de délai de connexion.
  - Pratiques des proxys spécialisés reprises : chemins ambigus (`..`, `%2e`, `%2f`, `%5c`, `%00`, `%25`) refusés en 400 (défaut Traefik) ; pool keep-alive DÉDIÉ par montage (l'agent global suit `HTTP_PROXY` sous `NODE_USE_ENV_PROXY`) ; délai de connexion distinct de l'inactivité (nginx `proxy_connect_timeout`) ; `Location` ramené sous le préfixe quand il est retiré (nginx `proxy_redirect default`) + `X-Forwarded-Prefix` (Traefik).
- **RFC 1918 / 6890** — plages privées + réservées (loopback, link-local) bloquées par le SSRF guard. → `security/src/net/ssrfGuard.ts`. **OWASP SSRF / CAPEC-664** (tricks IPv6) couverts e2e (`webhookSsrf.attack.test.ts`).

## 5. CORS & Fetch Metadata

- **Fetch Standard (WHATWG)** — preflight OPTIONS court-circuité AVANT routing → 204 ; `Access-Control-Allow-Origin` reflète l'origine (ou `*`, jamais ambigu) ; `Vary: Origin`. → `security/service/cors.ts` (logique pure), `http-kernel.ts`.
- **Fetch Metadata (OWASP 2025)** — `Sec-Fetch-Site` PRIMAIRE (same-site OK / cross-site→403), repli `Origin`/`Referer` HOST-only, inconnu→no-op (W3C « SHOULD »). → `security/service/csrf.ts`.

## 6. CSRF

- **RFC 9110 §9.2.1** — CSRF seulement sur POST/PUT/PATCH/DELETE. **OWASP CSRF Cheat Sheet** — double-submit signé : token = `nonce.HMAC-SHA256(secret, nonce)` base64url, **stateless**. → `security/src/csrfToken.ts`.

## 7. Auth — challenge / Basic / Bearer

- **RFC 9110 §11** — §11.1 scheme case-insensitive · §15.5.2 tout **401 DOIT porter** `WWW-Authenticate: <scheme> realm="…"`. → `firewall.ts:#setChallenge()`.
- **RFC 7617 (Basic)** — base64(user:pass), charset UTF-8, split au **1er** `:`. → `UserPasswordAuthenticator.ts`.
- **RFC 6750 (Bearer)** — `Authorization: Bearer <token>`, scheme case-insensitive, §3.1 jamais exposer le secret en erreur. → `JwtAuthenticator.ts`, `ApiKeyAuthenticator.ts`.

## 8. JWT / JWS

- **RFC 7519** — claims std (iss/sub/aud/exp/nbf/iat/jti). **RFC 8725 (JWT BCP)** — §3.1 **allowlist `["EdDSA"]`** (jamais HS256/`none`) · §3.8 iss obligatoire · §3.10 aud validé · §3.11 `typ=at+jwt`. → `JwtAuthenticator.ts:32-39`, `tests/unit/jwtAuthenticator.test.ts`.

## 9. OAuth2 / social

- **RFC 6749** — §5.1 token response JSON snake_case (Bearer), jamais cookie/URL. **RFC 7636 (PKCE)** — S256 systématique, `code_verifier` obligatoire. **RFC 9700 (OAuth BCP)** — §4.14 rotation refresh + détection de rejeu (famille coupée), state anti-CSRF comparé session, callback URL **exact string match**. **RFC 9207** — `iss` anti-mix-up. **RFC 8707** — `aud` validé côté resource. → `security/service/oauth2.ts`, `tokenService.ts`, `src/oauth/providers/oidc.ts`.
- **RFC 9728 (ressource protégée)** — `/.well-known/oauth-protected-resource` composé par **insertion** du chemin (§3.1, plusieurs ressources par hôte), `authorization_servers` non vide sinon le document ne mène nulle part, `WWW-Authenticate: Bearer resource_metadata="…"` (§5.1) — refuser en DISANT où aller. **RFC 6750** — `401 invalid_token` / `403 insufficient_scope`, jeton en en-tête seul. → `nodefony/src/oauth/protectedResource.ts`, `devkit/controllers/OAuthMetadataController.ts`.
- **RFC 8414 (métadonnées d'émetteur)** — identifiant en **https sans requête ni fragment** (§2) ; suffixe bien connu **inséré** avant le chemin (§3.1) ; côté lecteur, **égalité stricte** du champ `issuer` reçu (§3.3 — sans elle, un document servi par un attaquant fait vérifier des jetons avec SES clés) ; `response_types_supported` REQUIS et `grant_types_supported` omis vaut `["authorization_code","implicit"]` → publier **vide** quand aucun flux n'existe. 🔴 La **publication** fait autorité, la lecture en dérive (un seul littéral de chemin). → `nodefony/src/oauth/authorizationServer.ts`, `framework/controller/IssuerMetadataController.ts`, `security/src/token/RemoteJwtVerifier.ts`.

## 10. 2FA / TOTP

- **RFC 6238 (TOTP)** — T = floor((unixtime−T0)/30), drift ±1 pas (§5.2), vecteurs officiels App.B passants. **RFC 4226 (HOTP)** — §5.3 troncature dynamique. **RFC 4648** — base32 sans padding (tolérant espaces/minuscules). → `security/src/totp/totpCrypto.ts`, `tests/unit/totpCrypto.test.ts`.

## 11. Password hashing & crypto

- **RFC 9106 (Argon2id)** — défaut m=19 MiB (≥ min OWASP), t=3 (> min OWASP 2), p=1 ; validé Zod (jamais hardcodé). → `@nodefony/user/src/encoders/Argon2idEncoder.ts`, `defineSecurityConfig.ts`. **bcrypt** = legacy supporté (72 octets max), déprécié au profit d'Argon2id (`MigratingEncoder` au login).

## 12. Certificats & TLS

- **RFC 5280 (X.509)** — §4.1.2.2 serial aléatoire **128 bits** unique (jamais fixe) · §4.2.1.2 SKI · §4.2.1.6 SAN. **RFC 9525** — hostname via **SAN** (CN ignoré), wildcard 1 label, IP littérale en `iPAddress`. → `http/service/certificates.ts`, `test/unit/certificates.test.ts`.

## 13. En-têtes de sécurité

- **RFC 9651 (Structured Fields, §3.3.6)** — `Origin-Agent-Cluster: ?1` (booléen structuré). → `security/service/securityHeaders.ts`. (+ COOP/COEP/CORP, Referrer-Policy, Permissions-Policy, CSP nonce/statique.)

## 14. Syslog & trace

- **RFC 5424** — syslog structuré, sévérités 0-7 (−1 SPINNER = extension), `procid`=PID. → `src/nodefony/src/syslog/{Syslog,Pdu}.ts`.
- **W3C Trace Context** — `traceparent` (version+traceId+spanId+sampled), génère un spanId frais, propage traceId bout-en-bout, rejette les IDs tout-zéro. → `http/service/trace.ts`.

## 15. WebAuthn / FIDO2

- **W3C WebAuthn L3** — §6.1 cérémonie · §7.2 vérif assertion ; clé publique COSE base64url ; store `IWebAuthnCredentialStore`. **FIDO2** — passkeys (MFA phishing-resistant, NIST AAL2), synced par défaut, `webauthn.enabled` opt-in. → `@nodefony/security`.

## 16. Idempotence

- **draft-ietf-httpapi-idempotency-key-header-08** — §2.6 clé absente→**400** · §2.7 rejeu concurrent→**409** / rejeu post-complétion→réponse mémorisée / **payload différent→422** (fingerprint SHA-256, RFC 9110 §15.5.21). → `nodefony/src/types/IIdempotencyStore.ts`, `framework/src/idempotency.ts:evaluateIdempotency()`.

## 17. Webhooks

- **Standard Webhooks v1** — signature `v1,base64(HMAC-SHA256)`, en-têtes `webhook-id`/`webhook-signature`/`webhook-timestamp`, fenêtre anti-replay configurable, secret chiffré au repos (AES-256-GCM). → `security/src/webhook/webhookSignature.ts`.

## 18. Throttling (brute-force)

- **NIST SP 800-63B** — §5.2.2 throttling login : backoff progressif par identifiant (**jamais** lockout dur admin), 429 + `Retry-After`, compteur **partagé** JSON+Basic. → `security/src/auth/LoginThrottler.ts`.

## 19. Supply-chain

- **OWASP A06 (Vulnerable & Outdated Components)** — `npm audit` avant commit, 0 CVE publiée tolérée.

## 20. Compléments (issus des mémoires IA — conformité implémentée)

- **RFC 8259 (JSON) §11** — `application/json` **sans** `; charset=utf-8`. → §1 (la règle y est, voici le n° exact).
- **RFC 5789 (HTTP PATCH)** — PATCH porte un corps (comme POST/PUT) → DOIT figurer dans la table `parse` de `Request.ts` (cf `gotchas.md`). → `@nodefony/http`.
- **RFC 7638 (JWK Thumbprint)** — `kid` = thumbprint de la clé publique (JWKS, rotation Ed25519). → keystore JWT `@nodefony/security`.
- **RFC 7009 (OAuth Token Revocation)** — révocation des access/refresh (+ denylist `jti` côté JWT). → `tokenService.ts`.
- **W3C CSP Level 3 §3** — CSP par-route additive (merge), **nonce** par requête. → `securityHeaders.ts` + `@Csp` (framework). Complète §13.
- **WHATWG URL Standard** — parsing d'URL robuste pour la comparaison **host EXACT** (anti origin-spoofing : suffixe/préfixe/sous-domaine/userinfo `app.com@evil.com`/port → 403). → repli CSRF/CORS + `checkWebsocketOrigin`. Complète §5/§6.
- **OWASP WSTG-CLNT-10 (CSWSH)** — anti Cross-Site WebSocket Hijacking : `HttpKernel.checkWebsocketOrigin` valide l'Origin au handshake WS. Complète §2.
- **draft-ietf-oauth-browser-based-apps (BFF)** — pattern n°1 = **Backend-For-Frontend** : session serveur cookie opaque côté web/Studio, jamais le token dans le navigateur (anti-XSS). → architecture session (cf §3).
- **NIST SP 800-63B-4 §session** + **AAL2/AAL3** — niveaux d'assurance : AAL2 (passkeys synced tolérés), AAL3 (haute sécu : idle ≤ 15 min / absolu ≤ 12 h). Complète §18 (throttling + modèle session — chantier timeout NIST).
- **OWASP A01 (Broken Access Control)** — IDOR / fuite cross-tenant : scoper par identité ALS serveur (anti-IDOR), jamais un id client. → RBAC `@IsGranted` + data plane.

## 21. Registres de gouvernance vuln (CONSULTER — pas « implémentés »)

Pour une revue/veille sécurité → skill **`nodefony-security-review`** (mode RED/BLUE-team). Référentiels :
**ANSSI** (FR), **CWE** (MITRE, faiblesses), **CAPEC** (MITRE, patterns d'attaque), **OSV** (vulns OSS),
**GHSA** (advisories npm/GitHub), **CISA-KEV** (CVE activement exploitées), **OWASP Top 10** (2025) +
**OWASP ASVS V3** (critères de vérif) + cheat sheets (CSRF, Session Management).

## 22. Normes PRÉVUES (non encore implémentées — pour coder la suite)

> Citées dans la vision (auth agents IA / realtime). Les implémenter = nouveau code ; ici pour ne pas les réinventer.

- **WHATWG HTML §9.2 — Server-sent events** (`specs/whatwg-sse.md`, #559) — §9.2.5 : `text/event-stream`, **UTF-8 seul**, fins de ligne CRLF/CR/LF toutes trois admises (le serveur émet LF), BOM initial ignoré. §9.2.6 : ligne vide = dispatch ; ligne `:` = commentaire ignoré ; champs comparés SANS repli de casse ; `data` multiples joints par LF ; `id` contenant NUL ignoré, `id` VIDE remet l'identifiant à zéro (plus de `Last-Event-ID`) ; `retry` = chiffres ASCII seuls, sinon ignoré ; un champ inconnu est ignoré ; **un bloc non terminé par une ligne vide n'est jamais dispatché**. §9.2.3 : statut ≠ 200 ou type ≠ `text/event-stream` → échec SANS reconnexion ; **204 = « cesse de te reconnecter »** ; erreur réseau → reconnexion après le délai `retry`, avec `Last-Event-ID`. §9.2.7 : commentaire de garde ~15 s contre les proxys qui coupent ; plafond de connexions par serveur côté navigateur en HTTP/1.1 (pas en HTTP/2, RFC 9113 : un flux du multiplexage). Côté transport : RFC 9112 §7.1 chunked en HTTP/1.1 ; RFC 9113 §8.2.2 `Transfer-Encoding` INTERDIT en HTTP/2. Node 26 : `EventSource` global seulement sous `--experimental-eventsource` (`specs/nodejs/globals.md`) → client bâti sur `fetch`.
- **RFC 8693 (OAuth Token Exchange)** — délégation « on-behalf-of » (agents IA / MCP). **RFC 9449 (DPoP)** — token sender-constrained (anti-vol/replay, service-to-service). **RFC 8707 (Resource Indicators)** — `aud` ciblée (déjà partiellement, cf §9). **RFC 7118 / SIP** — bridge VoIP/RTC futur (P15, `PlainTransport` RTP).

## 23. Présence d'un canal (ADR-0025, #760 — PRÉVUE)

> Aucune interopérabilité visée : on reprend les PROBLÈMES résolus, pas le format. Détail source par source, et ce dont on s'écarte : ADR-0025 § « Normes et antériorités ».

- **XEP-0045** (`specs/xep-0045-multi-user-chat.xml`) — §5.1.1 être dans le salon donne la présence ; §7.2.2 liste complète à l'entrée ; **§17.3 point 3** : une seconde demande d'entrée = « full synchronization request » → le re-`subscribe` renvoie TOUJOURS la liste ; §7.2.8 plusieurs sessions d'une identité ; §4.2 salon semi-anonyme (= seuil 0) ; §11 codes de départ 307 / 332 / 333 ; §14.6 attaques (rafales de changements, usurpation de pseudo).
- **RFC 6121 §4** — §4.5.2 le serveur fabrique le départ d'un présent mort (« MUST NOT depend on receiving unavailable presence ») ; §4.3 _presence probe_ = demande d'état ; §4.3.2 réponse déterministe ; §4.4.1 la présence ne porte que la disponibilité (la frappe passe ailleurs).
- **RFC 5263 §4.4-4.5 / RFC 5262** — liste complète puis changements numérotés ; trois issues d'un numéro (+1 → appliquer ; plus loin → perdu, resynchroniser ; ≤ → jeter) = `applied` / `gap` / `stale` ; liste envoyée quand les changements pèsent plus (RFC 5262 §4).
- **RFC 6665** — §4.2.1.2 état initial à l'abonnement ; §5.3.2 changement ignoré mais numéro retenu ; §3.1.1 la durée ANNONCÉE fait foi (→ `interval` dans la preuve de vie) ; §5.4.10 débit maximal des notifications ; §4.1.2.4 état neutre avant la première notification.
- **RFC 2778 / 4479 / 3863** — observateur ≠ présent, _fetch_ ; personne → services / appareils (= identité → onglets) ; `id` de chaque _tuple_ (RFC 3863 §4.1.2 → référence d'onglet).
- **Hors norme (état de l'art)** — Lifeguard : le récepteur lent est la 1ʳᵉ cause de faux positifs → réarmer les délais après un tic en retard ; Phoenix Tracker : délai d'oubli ≥ 2 intervalles refusé au démarrage, incarnation par l'horloge (`vsn`). Sources non figées ici (code et articles) : URL dans ADR-0025.
