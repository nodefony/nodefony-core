---
name: nodefony-security-review
description: >
  Hub SÉCURITÉ de Nodefony, deux modes. REVIEW : conformité d'un diff AVANT commit (injection bindée,
  secrets hors logs, RFC HTTP/WS/cookies/CORS, Zero Trust 403, JWT, crypto mot de passe, zéro any).
  RED/BLUE-TEAM : campagne d'attaque sur une brique en 2 passes — threat-first (matrice depuis OWASP/RFC
  AVANT de lire le code, anti-biais) puis code-first (couvrir les branches restantes) — avec le cycle
  faille trouvée → corrigée → re-prouvée, et un rapport par vecteur. Conçoit des attaques propres à
  l'architecture (pipeline HTTP+WS partagé, token dans l'ALS, pont api.request, canaux WS, zones et
  bypass du firewall, scopes DI, trust-proxy, porte MCP, flux SSE, proxy inverse), référentiels IA
  compris (OWASP LLM, Agentic).
  Déclencheurs : "revue sécurité", "audit sécurité", "security review", "check sécurité avant commit",
  "c'est safe ?", "vérifie la sécurité", "red-team", "blue-team", "matrice d'attaque", "test d'attaque",
  "attaquer le framework", "attaquer cette brique", "durcir la sécurité", "pentest".
---

# nodefony-security-review

Hub sécurité **exigeant** de Nodefony — opérationnalise `feedback_security_rfc_rigor` (appliqué par
défaut, pas seulement en Phase 6). **Deux modes** :

- **REVIEW** (§1-3) — gate RÉACTIF sur un diff avant commit. Sortie = **verdict par catégorie**
  (✅ / ⚠️ finding `file:line` / ⛔ blocker) + correctifs.
- **RED/BLUE-TEAM** (§4) — campagne PROACTIVE : construire une matrice de tests d'attaque sur une
  brique sécurité (et corriger si faille). Sortie = `<brique>.attack.test.ts` + commit.

Zéro prose dans les deux cas.

## Quand

- **Avant CHAQUE commit** touchant : ORM/requêtes, auth/session/cookies, code protocolaire
  (http/http2/ws/cors), logs/profiler, crypto, gestion d'entrées externes.
- À la demande ("revue sécurité", "c'est safe ?").
- Hors scope d'une tâche : si je repère un écart en passant → **le signaler quand même**.

## 1. Cadrer le diff (ne scanner que le changé)

```bash
# src uniquement (ignore dist/généré) — diff propre, cf `nodefony-inspect` §6
git diff --name-only HEAD -- 'src/**/*.ts' | grep -v -E 'dist/|\.test\.ts$'
git diff HEAD -- 'src/**/*.ts'
```

Classer chaque fichier touché par **surface** (ORM / auth / protocole / logs / crypto / input) →
n'appliquer que les checks pertinents.

**Le premier passage est MÉCANIQUE — le script livré aux applications le fait, ici aussi :**

```bash
node src/packages/@nodefony/devkit/skills/nodefony-security-review/scripts/review-diff.mjs
node src/packages/@nodefony/devkit/skills/nodefony-security-review/scripts/review-diff.mjs --base origin/dev
```

Il lit les lignes AJOUTÉES (commentaires, tests, `*.selftest.*` et dossiers cachés écartés) et nomme,
`fichier:ligne`, ce qu'un motif tranche : SQL interpolé hors du tag `sql`, `sql.raw` sur une donnée,
exécution de code, secret écrit ou journalisé, `getUser()` brut, ouverture du pare-feu, CSRF coupé,
garde éteinte, redirection ouverte, chemin composé avec une entrée, outil MCP publié, porte MCP
ouverte, `.env` versionné. **Un seul exemplaire** : celui du paquet, que les applications reçoivent
— un faux positif ou un trou se corrige LÀ, test compris (`devkit/tests/security-review-diff.test.ts`),
et sert les deux publics le jour même.

Deux de ses règles sont des règles d'APPLICATION, à lire comme telles sur le framework :
`env-outside-envts` (une application lit son environnement dans `env.ts` seul ; le cœur, sa CLI et
ses bancs lisent `process.env` légitimement) et `route-open` (jugée contre les zones de l'application
de dev racine, `nodefony/config/`). Ce que le script ne voit pas — RFC, typage, crypto, profiler,
Zero Trust de la couche — reste la checklist ci-dessous.

## 2. Checklist (grep ciblé sur le diff, pas tout le repo)

### A. Injection — requêtes TOUJOURS paramétrées ⛔

- SQL/NoSQL via **bindings**, jamais de concat/template dans la requête.
- `db.all(sql\`... ${x}\`)`(drizzle, **tag`sql`**) = bindé ✅. Risque = un template
  **brut\*\* (sans tag) ou une concat passé à un appel db.

Contrôle porté par le script du §1 (règle `sql-interpolated`) : template brut interpolé, chaîne
assemblée par `+`, `sql.raw` sur autre chose qu'un littéral — y compris une requête ouverte quelques
lignes plus haut. Le tag ``sql`…${x}` `` (drizzle) bind les `${}` → **sûr**, et le script le sait.

- Critère portable orm-core : passer par `Criteria`/`FieldOperators` (déjà bindés), pas du SQL maison.

### B. Secrets & credentials — jamais en clair, jamais loggés ⛔

- Pas de `password`/`token`/`secret`/`apiKey`/clé privée dans un `log()/console`/exception/réponse.

Le journal et le secret écrit en dur : script du §1 (règles `secret-logged`, `secret-hardcoded`).
Une exception ou une RÉPONSE qui embarque un secret reste à relire à la main.

- ⚠️ **Dette connue** : le **profiler** (`@nodefony/http`) capture le SQL → un INSERT/UPDATE User
  contient le hash. Si la modif alimente `profiler.queries` ou un logger ORM → **redacter** les
  valeurs sensibles (au minimum les colonnes `password`/token). Vérifier la redaction.
- Mots de passe : **hash** (`BcryptEncoder`/argon2), jamais MD5/SHA1, jamais stocké en clair.
- Comparaisons credential = **constant-time** (le leurre anti-timing de `UserService.authenticate`).
- ⛔ **Chemins & infra — pas d'info-leak FS dans une réponse data plane** : jamais de **chemin
  absolu** serveur (révèle le home, l'arborescence, l'OS) ni d'**URI de connexion avec credential**.
  → relativiser le chemin à la racine du process (`path.relative(process.cwd(), p)`, basename si hors
  projet) ; rédacter le `password` d'une URI (`postgres://user:***@host/db`). Vécu 2026-05-22 :
  `DrizzleOrm.describeConnection` renvoyait le `filename` **absolu** dans `/nodefony/orm/api/orms`
  (dashboard ORM) → corrigé en chemin relatif (`#safeTarget`). Tout adapter exposant une cible de
  connexion DOIT appliquer la même règle.

```bash
# Chemin absolu (home/tmp/var) ou URI avec credential dans une valeur renvoyée
git diff HEAD -- 'src/**/*.ts' | grep -nE '^\+' \
  | grep -E '(target|path|file|uri|url|dsn|connection)\s*[:=].*("|`)/(Users|home|var|tmp|opt|etc)/|//[^/]+:[^@/]+@'
```

### C. Conformité RFC (si code protocolaire) ⚠️→⛔

- Toucher status/headers/méthodes/cookies/CORS/WS/JWT → **vérifier la RFC** (skill `nodefony-rfc`)
  AVANT, et **citer la RFC** dans le commit.
- Headers : casse + séparateurs `\r\n` ; sanitize `statusMessage` (`[^\x20-\x7E]`) avant `writeHead`.
- HTTP/2 : `x-request-id` + `traceparent` posés AUSSI sur le chemin `stream.respond` (gotcha connu).
- Cookies : RFC 6265 — `HttpOnly; Secure; SameSite`. JWT : RFC 7519/7515 (jose, EdDSA/RS256).
- `traceparent` W3C, `X-Request-Id` (RFC 6648 grandfather).

### D. Auth / AuthZ — Zero Trust par défaut ⛔

- **Session côté SERVEUR** : le cookie ne porte qu'un identifiant opaque (32 octets CSPRNG), l'état
  vit dans le store (`session.store`, défaut `auto` : redis > base > sqlite local > repli mémoire —
  `http/nodefony/config/config.ts`). ⛔ toute modif qui met de l'état d'authentification DANS le
  cookie, ou rend l'identifiant prévisible. Les JWT sont la voie des PROGRAMMES (zones `jwt`,
  `external-jwt`), pas celle du navigateur.
- **Zero Trust par ZONE, pas par route** : une route HORS de toute zone n'a aucune identité et
  répond à tous (avis de démarrage `FIREWALL_PUBLIC_ROUTES`, `security/…/boot/publicRoutesNotice.ts`) ;
  une garde (`@IsGranted`) posée hors zone refuse au contraire tout le monde (aucun jeton = refus).
  Une zone qui liste `anonymous` laisse passer l'anonyme jusqu'à la garde. Où tombe une route
  neuve → script du §1 (`route-open`).
- **CORS** : jamais `Access-Control-Allow-Origin: *` **avec** `credentials` (whitelist stricte).
- CSRF : `SameSite` + Origin check par défaut ; `@CsrfProtect` (HMAC double-submit) pour routes critiques.
- En-têtes sécurité : CSP stricte (`default-src 'self'` + nonces), HSTS, X-Content-Type-Options,
  X-Frame-Options.

### E. Typage = garde-fou ⛔

```bash
git diff HEAD -- 'src/**/*.ts' | grep -nE ':\s*any\b|as any|@ts-ignore|@ts-nocheck|\brequire\('
```

- Zéro `any` / `@ts-ignore` / `require()`. Contrats credential **typés** (`IPasswordAuthenticatedUser`),
  jamais de downcast pour atteindre le hash.

### F. Entrées externes & erreurs ⚠️

- Valider les entrées aux frontières (Zod au boot config ; payloads requête typés/validés).
- Pas de fuite de stack/détails internes au client en prod (errorRenderer).
- Uploads : limites taille/type. WS : limites taille/séquence de frames.

### G. Agentic — porte MCP, outils, jetons d'agent ⚠️→⛔

La mécanique MCP existe (`src/packages/@nodefony/ai/nodefony/mcp/` : `server.ts`, `guard.ts`,
`tools.ts`, `gate.ts`) et chaque porte se déclare par un controller (`defineMcpGate`) : ce n'est
plus une surface future. Auditer CHAQUE porte déclarée — celle de devkit (`policy: "dev"`) et
celles de l'application, qui peuvent vivre en production.

- **Jeton** : audience liée à CE serveur (RFC 8707, RFC 9728) — un jeton émis pour un autre
  service est REFUSÉ, jamais relayé en aval (« token passthrough » interdit, _confused deputy_).
  Source : `nodefony-rfc` → `references/mcp-2026-07-28/spec/basic/authorization/security-considerations.mdx`.
- **Outil** : moindre privilège (un scope par outil, ASI02/ASI03), aucune exécution arbitraire
  (ASI05), sortie d'outil traitée comme DONNÉE non fiable — jamais réinjectée comme instruction
  (LLM01, ASI01 détournement d'objectif par injection indirecte).
- **Consommation** : délai, quota et taille bornés par appel et par jeton (LLM10).
- **Traçabilité** : qui (sujet du jeton), quel outil, quels arguments rédactés (AI Act).

### H. Dépendances vulnérables (si `package.json`/lockfile touché) ⚠️→⛔

- Toute dep runtime **ajoutée/bumpée** → vérifier qu'elle n'est pas vulnérable (bases OSV/GHSA, §5).

```bash
# Vulns des dépendances (consomme la GitHub Advisory DB / OSV). high|critical = ⛔.
npm audit --omit=dev 2>/dev/null | grep -E "vulnerabilit|high|critical|severity" | head
```

- Peser toute nouvelle dep (règle CLAUDE.md : bundle + mémoire + surface). Préférer le natif `node:`.
  Une dep transitive vulnérable sans patch dispo = ⛔ (chercher une alternative ou pin sûr).

## 3. Verdict (format de sortie)

```
SECURITY REVIEW — <n> fichiers
A injection      ✅ | ⚠️ <file:line> | ⛔ <file:line + raison>
B secrets        ...
C RFC            ✅ (RFC 9110 citée) | ⚠️ ...
D auth/authz     ...
E typage         ...
F input/erreurs  ...
G agentic        ...
H deps (audit)   ✅ 0 vuln | ⚠️ <pkg@ver CVE/GHSA> | ⛔ high|critical
VERDICT : ✅ commit OK | ⛔ corriger d'abord : <liste>
```

- **⛔ = blocker** : ne pas committer avant correction (comme un seuil mémoire qui saute).
- ⚠️ = à traiter ou justifier explicitement.

## 4. Mode RED/BLUE-TEAM — campagne de tests d'attaque sur une brique

> REVIEW (§1-3) gate un DIFF. RED/BLUE-TEAM **attaque une brique** (auth, session, JWT, CSRF/CORS,
> autorisation, crypto token…) pour PROUVER sa solidité ou TROUVER une faille. Directive user
> (`feedback_redteam_threat_first`). Une brique = une session courte. Nommage : `<brique>.attack.test.ts`.

### 4.1 La MÉTHODE 2 PASSES (cœur — ordre impératif)

1. **Passe 1 — threat-first (black-box), AVANT de lire la logique du code.**
   - **Pourquoi** : lire l'implémentation d'abord = **biais de confirmation** → on teste _ce que le
     code fait_ (« je prouve qu'il est sain »), pas _ce qu'il DEVRAIT résister_. L'angle mort = la
     faille. Un test d'attaque n'a de valeur que s'il **peut virer au rouge** sur une implé vulnérable.
   - Écrire la matrice de MENACE : attaques **conçues** depuis l'architecture (§4.4) + attaques
     canoniques OWASP/RFC (§4.5) + verdict attendu (403 / `null` / `false` / throw). Lancer.
     **Rouge = vraie faille trouvée sans biais** ; vert = résiste.
   - Seul le **CÂBLAGE** vient du code (format de token, noms de zones/routes, signature de méthode —
     sinon le test ne tape pas la bonne surface). Les **attaques** = menace pure.
2. **Passe 2 — code-first (white-box), APRÈS.**
   - **Pourquoi** : la menace générique ne couvre pas toutes les **branches** (cas limites propres au
     code, états internes, `if`). La passe 2 **maximise la couverture**.
   - Lire le code, mesurer (`vitest --coverage` ciblé) → **couvrir le reste** : chaque branche/condition
     non atteinte par la passe 1 (vécu CSRF : `#originFromReferer` catch Referer illisible → asymétrie).

**Toujours** : ≥1 **contrôle positif** (sinon « tout bloquer » est trivialement vert) + honnêteté sur
les **limites documentées** (ex. repli CSRF host-only OWASP : http même-hôte passe — couvert ailleurs).

**Briques à crypto DÉLÉGUÉE à une lib auditée** (réplicable — vécu WebAuthn `705b3111`) : quand
déclencher un vecteur exige un secret matériel impossible à forger en test (signature FIDO2 d'un
authenticator, attestation matérielle) — bref un **input crypto-valide** que le black-box ne peut
fabriquer sans simulateur lourd —, NE PAS reconstruire l'authenticator (= tester la lib auditée, pas
Nodefony). Posture :

1. **Prouver le CÂBLAGE** que Nodefony alimente AUTOUR de la lib, sans crypto valide : challenge à
   **usage unique** (rejoue un input bidon 2× → le 1ᵉʳ consomme, le 2ᵉ est rejeté), origine/host
   transmise, **prevCounter** stocké passé à la lib, userId résolu hors body, message uniforme à
   l'échec. (ex. WebAuthn : un `verify` bidon échoue 401 puis rejoue → 400 « challenge consommé ».)
2. **Lire la délégation** (passe 2) : la lib fait-elle VRAIMENT la garde ? (vérifié : `@simplewebauthn`
   rejette `counter <= prev`.) Confirmer que Nodefony lui passe les bons paramètres (allowlist
   d'origines en prod, pas le header ; rpID figé ; prevCounter du store).
3. **Documenter la limite assumée** dans le rapport (§4.7 « Limites documentées ») : « assertions
   crypto-valides non forgées — vérif signature déléguée à <lib auditée>, prouvée par lecture +
   câblage ». Une brique reste « SAINE » si câblage prouvé + délégation lue, même sans rouge-test
   de la signature elle-même. NB : le **compteur anti-DoS** du gabarit §4.3 ne s'applique qu'aux
   briques à **lookup coûteux** (hash mdp/clé) — un store mémoire (WebAuthn) n'en a pas.

### 4.2 Le cycle RED → BLUE

- **RED** trouve (test rouge) → **BLUE** corrige le code → **re-prouve** : le test rouge devient vert
  = preuve de fermeture (vécu Password : oracle de timing trouvé → `consumeDummy()` → re-prouvé).
- **Anti-oracle** (leçon réplicable) : tout chemin d'échec doit consommer le **MÊME coût** — un
  `fail()` direct qui court-circuite le hash/lookup fuit l'existence. Prouver par **COMPTAGE**
  d'opérations (encodeur/store instrumenté), pas au chronomètre (déterministe). Chercher ce motif partout.

### 4.3 Gabarit de test d'attaque (Nodefony)

- **Unit matrice `reject(input)`** sur un **VRAI** store/provider/service (JAMAIS un stub de la logique
  testée) : (a) bonne classe d'erreur + `code`, (b) **message UNIFORME** (anti-énumération : cause fine
  jamais au client), (c) **compteur anti-DoS** — instrumenter le store → prouver qu'une entrée malformée
  n'atteint JAMAIS la couche coûteuse (forme/CRC validés avant le lookup).
- **E2E wire** (si pertinent) : banc `@nodefony/http` réel (serveur up), `login → action légitime
(200) → variantes d'attaque`. Prouve le VRAI pipeline (firewall+zone+authenticator+controller).
- Référence : `security/tests/unit/{jwtAuthenticator,authorization,csrf,cors}.attack?.test.ts`,
  e2e `http/.../{apikey,oauth2}-flow.test.ts`. Boussole : `project_p6_redteam_attack_tests_kit`.

### 4.4 CONCEVOIR des attaques propres au framework (au-delà d'OWASP générique)

> Les listes OWASP (§4.5) couvrent les briques classiques. Le **différenciateur Nodefony** (HTTP+WS
> même pipeline, identité dans l'ALS, pont souverain `api.request`, channels, firewall à zones) crée
> des surfaces d'attaque qu'aucune cheat-sheet ne décrit → il faut les **concevoir**. Méthode =
> `feedback_security_audit_surface_matrix` (matrice **actif × chemin**) muée en générateur d'attaques.
>
> **C'est la défense anti-0-day** (faille « premier jour ») : un vrai zero-day n'est dans AUCUNE base
> (§5 ne liste que le connu). Le seul moyen de le trouver dans Nodefony AVANT l'attaquant = concevoir
> des attaques **non répertoriées** + tenir une posture (fail-closed, least-privilege, surface minimale).

**Algorithme de conception** (à dérouler AVANT de lire la logique) :

1. **Lister les PONTS / TRANSPORTS / SEAMS** : tout endroit où une identité, une garde ou une donnée
   **traverse une frontière** (HTTP→WS, handshake→frame, REST→`api.request`, controller→channel,
   requête→ALS, proxy→app, décorateur→meta, requête→controller singleton).
2. **Pour chaque pont, poser LA question** : « quelle protection existe sur le chemin A (souvent HTTP)
   et est-elle **REJOUÉE à l'identique** sur le chemin B ? » Une garde présente d'un côté, absente sur
   le pont = **attaque conçue** (= le trou `api.request`/channels raté par 3 audits, révélé 06-13).
3. **Appliquer 2 invariants** : « **1 garde = N transports** » (la MÊME garde doit décider sur tous
   les transports) et « **seam vide ≠ ✅** » (un point d'extension non câblé est une attaque potentielle).
4. **Écrire l'attaque** : pour chaque pont, un test qui rejoue l'accès légitime du chemin A sur le
   chemin B SANS la preuve → exiger le même refus.

**Surfaces architecturales Nodefony à attaquer** (table de conception) :

| Surface (pont/seam)                                                               | Attaque à CONCEVOIR                                                                                                                                                                                                                                                                                                                                           | Invariant à prouver                                                                                                  |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Pipeline **HTTP+WS partagé**                                                      | une garde `@IsGranted` testée en HTTP est-elle rejouée au **handshake WS** ET à la **frame** ?                                                                                                                                                                                                                                                                | 1 garde = N transports                                                                                               |
| **Token dans l'ALS** (handshake→messages)                                         | le token est-il **figé** au handshake et **non re-trustable** par une frame suivante ? identité forgée dans un message ?                                                                                                                                                                                                                                      | ALS = source de vérité, 0 re-trust par frame                                                                         |
| Pont **`api.request`** (souverain)                                                | une route REST gardée (ou `> GET`) est-elle contournable via `api.request` WS ? fuite `nodefony:syslog` ?                                                                                                                                                                                                                                                     | `api.request` ≤ GET REST, MÊME firewall                                                                              |
| **Socket par zone** (ADR-0022 §11)                                                | une socket entrée par un contrôleur de la zone atteint-elle un voisin GARDÉ (`@IsGranted` de classe ou de route) ? un nom d'une AUTRE zone (même canal vivant) ? une ENTRÉE admise d'office ouvre-t-elle l'ACTION voisine du même nom (raccourci `admitted`) ? la zone constatée ≠ la zone calculée au boot (hôte, reconfiguration) ouvre-t-elle le partage ? | voisin gardé exclu ; `unknown` hors zone ; requête toujours jugée ; vue `null` si la zone diffère                    |
| **Channels WS** subscribe/publish                                                 | RBAC par canal ? un user s'abonne-t-il à un namespace réservé (`admin`/`syslog`) ? plancher système ROLE_ADMIN contournable par config ?                                                                                                                                                                                                                      | deny par défaut + plancher système non affaiblissable                                                                |
| **Firewall zones + `bypassFirewall`**                                             | une route en bypass (login/liveness) expose-t-elle des données ? une zone est-elle mal matchée (préfixe/casse d'URL) → mauvaise zone ?                                                                                                                                                                                                                        | bypass = surface minimale ; match de zone exact                                                                      |
| **Décorateurs → meta**                                                            | `@Anonymous` méthode neutralise-t-il un `@IsGranted` de classe à tort ? un `forward` re-vérifie-t-il l'autz ? la meta gelée est-elle mutable ?                                                                                                                                                                                                                | fusion classe+méthode = AND ; forward re-check ; meta `Object.freeze`                                                |
| **Scopes DI** (`@Scope("singleton")`)                                             | un controller singleton **capture-t-il** un état per-request (user/session) → **fuite inter-utilisateur** ?                                                                                                                                                                                                                                                   | singleton = stateless ; contexte via ALS uniquement                                                                  |
| **Trust-proxy / `Forwarded`**                                                     | un `X-Forwarded-For`/`Forwarded` spoofé → fausse IP client (bypass allowlist IP, faux audit, throttle contourné) ?                                                                                                                                                                                                                                            | trustProxy CIDR strict, hop count                                                                                    |
| **Porte MCP** (JSON-RPC sur HTTP)                                                 | un outil gardé par un scope est-il appelable par `tools/call` avec un jeton d'une AUTRE audience, ou par le pont `api.request` ? une erreur d'outil fuit-elle un secret ? `Origin` contrôlé (DNS rebinding) ?                                                                                                                                                 |
| **Flux SSE** (réponse qui ne finit pas)                                           | un saut de ligne dans `event`/`id` forge-t-il un événement ? le jeton expiré en cours de flux coupe-t-il le flux ? un lecteur lent fait-il gonfler la mémoire ? N flux ouverts épuisent-ils les connexions ? `Last-Event-ID` énorme ?                                                                                                                         |
| **Proxy inverse embarqué**                                                        | contrebande de requête (TE/CL, RFC 9112 §11.2), transition `Upgrade` optimiste (RFC 9931), en-têtes de connexion relayés, boucle `Via`, `Forwarded` d'un pair non fiable                                                                                                                                                                                      |
| **Réception des rapports CSP** (porte publique, `bypassFirewall` + `@CsrfExempt`) | corps > 8 Ko annoncé ou en flux, rafale d'une adresse (quota) et d'adresses tournantes (borne mémoire), JSON imbriqué, lot `reports+json` de N violations distinctes, URL avec jeton en requête, extrait ou User-Agent porteurs de contrôles (journal forgé), lecture `csp-reports` en anonyme                                                                | 413 sans garder ; 204 sans oracle ; mémoire et journal bornés ; URL expurgées ; extrait jamais gardé ; lecture ADMIN |
| **Multi-`Set-Cookie`**                                                            | un cookie (csrf/session) **écrase-t-il** l'autre dans la réponse ?                                                                                                                                                                                                                                                                                            | `setCookies` multi (bug latent corrigé)                                                                              |

### 4.5 Sources de menace OWASP/RFC par brique (attaques canoniques)

| Brique                      | Réf menace                                                           | Attaques canoniques                                                                                                                                                                     |
| --------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Password/login              | OWASP ASVS, NIST 800-63B                                             | anti-énum (message uniforme), throttle 429+backoff, timing-leurre (comptage), credential incomplet                                                                                      |
| Session BFF                 | OWASP Session Mgmt, RFC 6265bis                                      | fixation **closure** (ancien cookie rejoué post-login), id forgé, `__Host-`/Secure/SameSite, révocation immédiate                                                                       |
| JWT                         | **RFC 8725**, 7519/8037                                              | alg=none, confusion HS/RS, aud/iss/exp/nbf, kid inconnu, sig falsifiée, jti denylist, typ refresh-as-access                                                                             |
| Clés API/PAT                | OWASP                                                                | forge/CRC/longueur (0 store = anti-DoS), révoquée/expirée/ban, IDOR (404), secret jamais ré-exposé                                                                                      |
| Origin (CSRF/CORS)          | OWASP CSRF/CORS, Fetch Std                                           | spoofing **suffixe/préfixe/sous-domaine/userinfo/scheme/port/casse** (match EXACT), `null` origin, token HMAC splicing/parsing                                                          |
| Autorisation                | OWASP Access Control                                                 | escalade verticale (hiérarchie unidirectionnelle), confusion d'attribut, IDOR/ownership, DoS cycle hiérarchie, default-DENY                                                             |
| WebAuthn                    | W3C WebAuthn L3                                                      | challenge usage unique (replay), counter anti-clone régressif, rpId/origin mismatch, register sans session                                                                              |
| Serveur de ressources (MCP) | RFC 9728/8707/6750, spec MCP                                         | jeton d'une autre audience, `resource` absent, scope insuffisant → 403 `insufficient_scope`, métadonnées `/.well-known/oauth-protected-resource` cohérentes                             |
| Agent / outil               | OWASP LLM Top 10 2025, OWASP Agentic Top 10 2026 (ASI01-ASI10)       | injection indirecte via sortie d'outil, outil hors scope, consommation non bornée, identité d'agent réemployée                                                                          |
| Flux SSE                    | WHATWG HTML §9.2, RFC 9112 §7.1, RFC 9113 §8.2.2                     | injection CR/LF dans `event`/`id`/`data`, flux sans fin côté client (tampon non borné), `Transfer-Encoding` posé en HTTP/2, fermeture lue sur la requête au lieu de la réponse          |
| Rapports CSP                | CSP Level 3 §5, W3C Reporting API (« Strip URL for use in reports ») | porte non authentifiée = injection de données dans la console d'administration (XSS stockée si affichées en HTML), fuite de jetons par l'URL du document, épuisement mémoire et journal |
| OAuth2                      | RFC 6749/7636/9207                                                   | state anti-CSRF, PKCE S256, iss, account-takeover (0 liaison-email auto), replay du code                                                                                                |

### 4.6 Procédure

1. Choisir la brique ; repérer le **câblage** (format/noms/signatures) **sans lire la logique**.
2. **Passe 1** : composer la matrice = attaques **conçues** (§4.4) + attaques canoniques (§4.5) →
   `<brique>.attack.test.ts` → lancer → trier rouge=faille.
3. Si faille → **BLUE** : corriger le code + re-prouver (le rouge devient vert). Commit `fix(security):`.
4. **Passe 2** : lire le code + `vitest run --coverage` ciblé → **couvrir le reste** des branches.
5. **⚠️ Vérifier que l'artefact existe AVANT de le tester** (la confiance n'exclut pas le contrôle) —
   un kit peut nommer un décorateur/seam aspirationnel (vécu : `@RequireScope` jamais codé). Ancrages
   `fichier:ligne`, pas le kit.
6. Gates (build/typecheck/tests ; memory.test si pipeline touché) → commit `test(security): red-team <brique>`.
   MAJ `project_p6_redteam_attack_tests_kit` (état brique) + le ticket concerné.

### 4.7 Rapport RED/BLUE-TEAM (format de sortie précis)

```
RED-TEAM — <brique> (<commit>)
Surface : <transports/ponts couverts>  | Sources : <OWASP/RFC réf>
Passe 1 (threat-first) — <N> vecteurs :
  <vecteur d'attaque>            attendu <403|null|false|throw> / obtenu <…>   [✅ résiste | ⛔ FAILLE]
  …
Faille(s) : aucune | <desc + file:line + impact>
BLUE (si faille) : <fix file:line> → re-test <rouge ➜ vert>  (preuve de fermeture)
Passe 2 (couverture) : <fichier.ts> <%avant ➜ %après> ; branches couvertes : <ligne(s)/cas>
Limites documentées (assumées) : <ex. repli host-only OWASP — couvert par X>
Conception framework : <ponts testés : HTTP+WS / api.request / ALS / …>  | <vide si N/A>
Gates : tests <n/n> ; couverture <x%> ; tsc <ok> ; memory.test <ok|N/A>
VERDICT : ✅ brique SAINE prouvée par attaque | ⛔ faille OUVERTE : <liste>
```

- Le rapport est **factuel par vecteur** (pas « ça a l'air sain ») : chaque ligne = une attaque + son
  verdict observé. Une brique n'est « SAINE » que si **toutes** les attaques conçues ont résisté ET
  la couverture est complète (passe 2).

## 5. Référentiels & sources de menace (ouverts)

> Sources publiques alimentant la conception d'attaques (§4.4/§4.5) et la revue (§2). **Règle de
> chargement** : ne PAS charger les sites HTML lourds en session. RFC → skill `nodefony-rfc` (raw +
> proxy). ANSSI (PDF) / CWE-CAPEC / KEV → s'appuyer sur la connaissance ; **WebSearch ciblé** pour
> vérifier une réf précise (CVE, n° CWE/CAPEC, version d'un guide). Citer la source dans le commit.

### A. Recommandations normatives (le « doit faire »)

- **RFC IETF** (HTTP/WS/cookies/CORS/JWT) → skill `nodefony-rfc`. **W3C** (Fetch Metadata, CSP, WebAuthn).
- **OWASP** : Top 10, **ASVS** (exigences vérifiables), **Cheat Sheets** (CSRF/Session/Auth…).
- **NIST** 800-63B (auth/mots de passe), 800-52 (TLS).
- **ANSSI** (réf francophone, libre — `cyber.gouv.fr`/`messervices.cyber.gouv.fr`) : « Recommandations
  pour la mise en œuvre d'un site web — maîtriser les standards de sécurité côté navigateur »
  (ANSSI‑PA‑009, CSP/cookies/headers), « Recommandations de sécurité relatives à TLS » (v1.2),
  « Authentification multifacteur et mots de passe » (ANSSI‑PG‑078), Guide d'hygiène (42 mesures).

### B. Catalogues de faiblesses & patterns (le « concevoir / classer » — §4.4)

- **CWE** (`cwe.mitre.org`) — types de faiblesses (CWE Top 25). Classer chaque finding (ex. CWE‑352
  CSRF, CWE‑639 IDOR, CWE‑384 fixation, CWE‑285 authz).
- **CAPEC** (`capec.mitre.org`) — **patterns d'attaque** réutilisables (mécanique + conditions +
  impact). Source #1 pour CONCEVOIR des vecteurs au-delà d'OWASP.
- **MITRE ATT&CK** — tactiques/techniques adversaires (plutôt infra/post-exploitation).
- **IA / agents** : **OWASP Top 10 for LLM Applications 2025** (LLM01 injection de prompt … LLM10
  consommation non bornée) et **OWASP Top 10 for Agentic Applications 2026** (ASI01 détournement
  d'objectif · ASI02 mésusage d'outil · ASI03 abus d'identité et de privilège · ASI04 chaîne
  d'approvisionnement · ASI05 exécution de code · ASI06 empoisonnement de mémoire · ASI07
  communication inter-agents · ASI08 défaillances en cascade · ASI09 exploitation de la confiance
  humaine · ASI10 agents hors politique), tous deux du projet OWASP GenAI Security. **MITRE ATLAS**
  pour les techniques d'attaque propres aux modèles. La spec MCP porte ses propres considérations de
  sécurité, hors ligne dans `nodefony-rfc`.

### C. Bases de vulnérabilités — du n-day au 0-day (le « connu exploité »)

- **CVE** (`cve.org`) / **NVD** (`nvd.nist.gov`) — vulnérabilités publiées (baseline).
- **OSV** (`osv.dev`) + **GHSA** (`github.com/advisories`) — **dépendances** (npm) ; consommées par
  `npm audit` (check §2.H). C'est l'annuaire actionnable pour le code (deps vulnérables).
- **CISA KEV** — vulnérabilités **activement exploitées** « in the wild » (priorité de patch).
- **CERT-FR** (`cert.ssi.gouv.fr`, ANSSI) — alertes/avis FR (souvent 0-day exploité).
- **Google Project Zero** (tracker « 0day In the Wild ») + **ZDI** — recherche 0-day. **EPSS**
  (`first.org/epss`) — probabilité d'exploitation (priorisation).
- ⚠️ **0-day (« faille premier jour »)** : par définition **absent de ces bases**. La défense ≠ une
  base → c'est le **mode RED/BLUE-TEAM de conception** (§4.4) + la posture Zero Trust (fail-closed,
  least-privilege, surface minimale). Concevoir l'attaque non répertoriée = trouver le 0-day soi-même.

## Anti-patterns

- Scanner tout le repo — **uniquement le diff** (REVIEW).
- « ça a l'air raisonnable » sans vérifier la RFC → charger la source (`nodefony-rfc`).
- Valider un diff ORM sans vérifier que les requêtes sont bindées.
- Oublier la redaction des credentials quand on ajoute un logger/profiler.
- **RED-TEAM** : lire la logique du code AVANT la passe 1 (biais) · **stuber** le store/provider testé
  (ne prouve rien) · « tout bloquer » sans contrôle positif · inventer un test pour un artefact absent
  · s'arrêter à la passe 1 (laisser des branches non couvertes) · oublier le cycle blue (faille trouvée
  mais non re-prouvée fermée).

## Liens

- Directives : `feedback_security_rfc_rigor` (exigence sécu), `feedback_redteam_threat_first`
  (2 passes), `feedback_security_audit_surface_matrix` (matrice actif × chemin = générateur d'attaques).
- Red-team : boussole `project_p6_redteam_attack_tests_kit` (état par brique + gabarit). RFC : `nodefony-rfc`.
- Décisions : `project_security_module_design`, `project_security_stateless_http_decision`,
  `project_security_authorization_pending`, `project_studio_debugbar` (profiler/redaction).
