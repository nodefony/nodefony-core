import {
  BENCH_ORM,
  BENCH_ORM_CONNECTOR,
  benchOrmConnector,
} from "../entity/benchOrm";

export default {
  // Banc du cycle ORM (opt-in `NF_BENCH_ORM=1`) : son connecteur DÉDIÉ, déclaré
  // par le module qui le consomme. `ddl: "auto"` — ses tables (corpus `erp`)
  // ne figurent dans aucune migration, et le régime de l'application
  // (`migrate`, `none` en production) ne les créerait jamais. Cible (base
  // serveur de l'application, sinon SQLite à part) : `benchOrmConnector`.
  ...(BENCH_ORM
    ? {
        "module-drizzle": {
          connectors: { [BENCH_ORM_CONNECTOR]: benchOrmConnector() },
        },
      }
    : {}),

  "module-http": {
    // Plus de racine statique `test` : le `public/` du module est auto-monté
    // sous le préfixe natif `/test/` par server-static (`mountModulePublics`).
    // Les fichiers vivent désormais à la racine de `public/` (pas `public/test/`).
    // Fixture de test : seuils d'upload BAS pour exercer les 413 (maxFileSize /
    // maxTotalFileSize) sans envoyer 500 MB. Les uploads réels des tests
    // (config.ts ~quelques Ko) restent largement sous ces limites.
    upload: {
      maxFileSize: 1048576, // 1 MB par fichier
      maxTotalFileSize: 1572864, // 1,5 MB cumulé / requête
    },
  },

  // Banc d'intégration P6 : la zone sécurisée vit AVEC le module qui la consomme
  // (override inter-modules `module-<nom>`, appliqué par le Kernel AVANT la
  // validation Zod du firewall). Le module test étant `policy: "dev"`, la zone
  // disparaît d'elle-même en production — pas besoin de `ctx.isDev`.
  "module-security": {
    // P6 J3 — pont config.encoders : consommé par le firewall au boot
    // (`container.set("passwordEncoder", ...)`) puis par le UserService du banc
    // (index.ts). 1re entrée = principal (argon2id), suivantes = legacy lecture
    // seule (bcrypt) → les comptes du banc naissent en bcrypt et migrent au
    // 1er login (même chaîne que J2, désormais PILOTÉE PAR LA CONFIG).
    encoders: {
      default: { type: "argon2id" },
      legacy: { type: "bcrypt", rounds: 10 },
    },
    areas: {
      // La socket des quatre vitrines (`/api/live/realtime`). Sans zone, la
      // poignée de main ne lisait JAMAIS la session : la socket restait
      // anonyme même connecté à la console, et la remontée des incidents
      // (canal montant réservé aux connexions authentifiées) ne pouvait pas
      // marcher. Mode "first" : la session identifie qui en a une, l'anonyme
      // passe toujours — une vitrine s'affiche sans compte (patron de la zone
      // `nodefony-liveness` du framework).
      "test-live": {
        pattern: "^/api/live/",
        authenticators: ["session", "anonymous"],
      },
      // #547 — la page de connexion par défaut DERRIÈRE une zone fermée : le
      // cas de l'application qui protège `^/`. La page et ses fichiers doivent
      // rester joignables sans session, sinon il faudrait être connecté pour se
      // connecter. Banc : `framework/nodefony/tests/integration/login-page.test.ts`.
      "test-login-guarded": {
        pattern:
          "^/(login$|nodefony/security/login/|nodefony/test/login-guarded$)",
        authenticators: ["session"],
        // Comptes OAuth créés à la volée (`oauth2.allowSignup`) : le rôle écrit
        // l'intention — tout compte le reçoit, la garde du firewall se tait.
        roles: ["ROLE_USER"],
      },
      // #548 — une PAGE protégée qui conduit le visiteur anonyme à la page de
      // connexion (`entryPoint`) quand il navigue ; 401 pour tout autre client.
      // Banc : `framework/nodefony/tests/integration/entry-point.test.ts`.
      "test-pages": {
        pattern: "^/nodefony/test/page-guarded$",
        authenticators: ["session"],
        roles: ["ROLE_USER"],
        entryPoint: "/login",
      },
      // dossier = préfixe = nom de zone : capture les routes de `secure/`.
      // mode "first" : session BFF (cookie, J3) OU Basic (RFC 7617) — la
      // session est tentée d'abord (cookie repris AVANT le firewall) ; sans
      // preuve → 401 + WWW-Authenticate (RFC 9110 §11, challenge Basic).
      "test-secure": {
        pattern: "^/nodefony/test/secure",
        authenticators: ["session", "userpassword"],
        roles: ["ROLE_USER"],
        // défauts : security: true (Zero Trust), mode: "first",
        // stateless: false (session BFF).
      },
      // P6 J4/P6.12 — zone API M2M : JWT Bearer (RFC 6750) ET clé API (PAT)
      // cohabitent. Un access token s'obtient via POST /nodefony/security/api/token
      // (grant credential) ; une clé API via POST /nodefony/security/api/keys (depuis
      // une session). Les deux se présentent en `Authorization: Bearer <…>` — la
      // discrimination se fait par FORME (JWT = `a.b.c`, PAT = `nf_…`), donc les deux
      // authenticators coexistent SANS ambiguïté (supports() mutuellement exclusifs).
      // #695 lot 3 — refus gRPC au format du protocole (ADR-0026 D5). Les deux
      // chemins sont DISJOINTS : aucun ordre de zone n'entre en jeu.
      // `Member` : JWT seul — sans jeton, le pare-feu refuse (16). `Follow` et
      // `Relay` (lot 5, D6) : flux sous une identité révocable.
      "test-grpc-member": {
        pattern:
          "^/nodefony\\.test\\.v1\\.GuardedEchoService/(Member|Follow|Relay)$",
        authenticators: ["jwt"],
        stateless: true,
      },
      // `Admin` : JWT, sinon l'anonyme passe — `@IsGranted("ROLE_ADMIN")` décide
      // (anonyme → 16, identifié sans le rôle → 7).
      "test-grpc": {
        pattern: "^/nodefony\\.test\\.v1\\.GuardedEchoService/Admin$",
        authenticators: ["jwt", "anonymous"],
        stateless: true,
      },
      "test-api": {
        pattern: "^/nodefony/test/m2m",
        authenticators: ["jwt", "apikey"],
        stateless: true, // stateless : pas de session, identité 100 % portée par le bearer.
        // realtime: armé par DÉFAUT (zone protégée → WS fermé, Zero Trust) → le
        // handshake WS JWT sous /m2m est authentifié sans flag (P6 J8 volet b).
      },
      // P6.9 — zone SERVEUR DE RESSOURCE : jetons émis par un serveur
      // d'autorisation TIERS. `resource` est l'audience exigée (RFC 8707 §2) ;
      // sans elle, `external-jwt` refuse de démarrer — ce que le banc vérifie
      // en la retirant. L'émetteur déclaré plus bas est INJOIGNABLE par
      // construction : c'est ce qui permet d'éprouver sur le fil la seule chose
      // qu'aucun test unitaire ne peut montrer — qu'une panne de vérification
      // ressort en 503, et pas en 401.
      "test-external": {
        pattern: "^/nodefony/test/external",
        authenticators: ["external-jwt"],
        stateless: true,
        realtime: false,
        resource: "https://app.test.invalid/nodefony/test/external",
      },
      // P6.9 — zone du chemin du SUCCÈS. Elle exige l'audience que CETTE
      // application inscrit réellement dans ses jetons : `security.jwt.audiences`
      // est vide en dev, donc l'audience vaut l'émetteur (`resolveJwtRuntime`),
      // soit l'URL publique déclarée par `nodefony.config.ts`. Le banc le
      // CONSTATE au lieu de le supposer — il lit le document publié avant de
      // conclure quoi que ce soit.
      "test-self-external": {
        pattern: "^/nodefony/test/self-external",
        authenticators: ["external-jwt"],
        stateless: true,
        realtime: false,
        resource: "https://localhost:5152",
      },
      // P6.9 — la MÊME porte, une AUTRE ressource. Son unique raison d'exister
      // est de recevoir un jeton parfaitement valide — bon émetteur, bonne
      // signature, bon sujet, non expiré — et de le REFUSER, parce qu'il n'a pas
      // été délivré pour elle (RFC 8707 §2). C'est la seule garde qui empêche de
      // rejouer d'un service à l'autre le jeton d'un porteur légitime, et elle ne
      // se prouve qu'avec deux zones : une seule ne peut pas montrer un refus qui
      // ne tient QU'à l'audience.
      "test-foreign-audience": {
        pattern: "^/nodefony/test/foreign-audience",
        authenticators: ["external-jwt"],
        stateless: true,
        realtime: false,
        resource: "https://api.foreign.example/v1",
      },
      // #269 — jetons d'un VRAI Keycloak (profil `keycloak` du compose). La
      // ressource est l'audience que le realm inscrit par mapper sur ses deux
      // clients (`docker/keycloak/import/realm-nodefony.json`). Le banc y vérifie
      // que la personne connectée par le navigateur retrouve SON compte en
      // présentant son jeton à l'API — pas un second.
      // `realtime` reste armé (défaut) : le banc #525 y ouvre une socket avec
      // ce même jeton, et prouve qu'elle se ferme quand il expire.
      "test-keycloak": {
        pattern: "^/nodefony/test/keycloak",
        authenticators: ["external-jwt"],
        stateless: true,
        resource: "https://localhost:5152/nodefony/test/keycloak",
      },
    },
    // 🔴 `jwt.audiences` a QUITTÉ ce fichier — il vit dans `nodefony.config.ts`,
    // à la racine. Une audience est une liste blanche de ressources que
    // l'APPLICATION accepte de nommer dans ses jetons : c'est une décision
    // d'application, jamais d'un module — et surtout pas d'un module de BANC.
    // Le défaut que cela cachait : le dépôt émettait des jetons pour sa porte
    // MCP grâce à ce module, donc une application GÉNÉRÉE — qui ne l'a pas —
    // se voyait refuser le jeton de sa propre porte (`invalid_target`), sans
    // que rien dans le dépôt ne puisse le montrer.
    // P6.9 — DEUX émetteurs, pour les deux moitiés du contrat.
    //
    // 1. `.invalid` : un émetteur qui n'existe pas et ne peut pas exister (RFC
    //    2606 réserve le domaine). Le jeu de clés est déclaré pour supprimer la
    //    découverte, et le délai est court : c'est le décor de la PANNE, dont le
    //    banc vérifie qu'elle ressort en 503 et jamais en 401.
    // 2. `https://localhost:5152` : cette application elle-même. Nodefony publie
    //    ses métadonnées RFC 8414 et son JWKS depuis la session 08-09g, donc elle
    //    est découvrable — y compris par elle-même. C'est ce qui rend le chemin du
    //    SUCCÈS jouable sur un vrai serveur sans démarrer d'IdP tiers.
    //    `jwksUri` est VOLONTAIREMENT absent : le déclarer supprimerait la
    //    découverte, c'est-à-dire précisément ce que ce décor doit éprouver.
    //    ⚠️ Le processus doit faire confiance au certificat de développement pour
    //    se joindre en https (`NODE_EXTRA_CA_CERTS`, posé par `start.sh`) — sans
    //    quoi la découverte échoue et la zone rend 503.
    resourceServer: {
      issuers: [
        {
          issuer: "https://auth.test.invalid/realms/nodefony",
          jwksUri: "https://auth.test.invalid/keys",
          algorithms: ["ES256"],
        },
        {
          issuer: "https://localhost:5152",
          algorithms: ["EdDSA"],
          // Cet émetteur EST cette application : ses `sub` sortent déjà de
          // l'annuaire local (`admin`), ils n'ont pas à être requalifiés. C'est
          // le seul cas où « subject » se justifie — on maîtrise l'espace de
          // noms parce qu'on le produit. Pour l'émetteur `.invalid` ci-dessus,
          // le défaut « prefixed » s'applique, et c'est lui qui empêche un
          // annuaire tiers de réclamer un compte local homonyme.
          subjectMapping: "subject",
        },
        // 3. Le realm du profil `keycloak` (port `KEYCLOAK_PORT`, 8444 par
        //    défaut). Ici et pas dans l'application : `extend` fusionne les
        //    tableaux case par case, une entrée `issuers` de l'app serait écrasée
        //    par celles de ce module. Découverte paresseuse — sans Keycloak en
        //    marche, rien n'est joint tant qu'aucun jeton ne s'en réclame.
        {
          issuer: "https://localhost:8444/realms/nodefony",
          algorithms: ["RS256"],
        },
      ],
      timeoutMs: 1000,
    },
    // P6 J5 — CORS : une origine de confiance déterministe pour le banc
    // d'intégration `http/cors.test.ts` (preflight reflété + requête réelle).
    // `credentials:false` → reste compatible avec `origins` non-wildcard.
    cors: {
      origins: ["https://trusted.example"],
      // #1358 — la sonde /readyz lisible par l'origine de confiance, pour le
      // banc live `http/health.test.ts` (refus, 503, /livez fermé, TLS).
      readiness: { enabled: true },
    },
    // P6 J5 — en-têtes de sécurité APPLICATIFS : avancés opt-in activés pour le
    // banc `http/security-headers.test.ts` (COOP/CORP/Permissions — PAS COEP
    // `require-corp` qui casserait les assets tiers du front en dev).
    headers: {
      coop: "same-origin",
      corp: "same-origin",
      // `public/shared/` : ressources publiques, incluables par toute origine
      // (cas des images d'un courriel lues par un webmail) — banc corpByPath.
      corpByPath: { "/test/shared/": "cross-origin" },
      permissionsPolicy: "camera=(), microphone=(), geolocation=()",
    },
    // P6 J9 — passkeys WebAuthn : store `auto` → suit l'infra ; sans infra déclarée
    // mais @nodefony/drizzle chargé → sqlite local (les credentials persistent au
    // redémarrage). Multi-nœud → déclarer NF_DATABASE_URL. Le store fichier JSON a
    // été retiré (sqlite couvre la persistance mono-nœud).
    passkeys: {
      store: "auto",
    },
    // P6 J9 — banc social login OAuth2 : un provider de TEST déterministe (zéro
    // réseau, enregistré dans secure/oauthTestProvider.ts) prouve le flux complet
    // authorize→callback→session BFF + provisioning Shadow User. DEV uniquement.
    oauth2: {
      successRedirect: "/oauth-success",
      failureRedirect: "/oauth-failure",
      providers: {
        "test-oidc": {
          clientId: "test-client",
          clientSecret: "test-secret",
          redirectUri:
            "https://127.0.0.1:5152/nodefony/security/api/oauth2/test-oidc/callback",
          // Le flux reste OUVERT (les bancs E2E l'exercent de bout en bout),
          // mais aucun bouton ne l'offre : l'émetteur est fictif
          // (`test-idp.local`), donc le bouton serait mort pour un humain.
          // C'est ICI que le masquage se déclare, à côté de sa raison — l'écran
          // de connexion, lui, montre tout ce qu'on lui donne.
          hidden: true,
        },
      },
    },
  },
};
