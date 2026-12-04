/**
 * Sécurité applicative — social login, rôles, jetons, 2FA, CSRF, webhooks.
 *
 * Fragment du manifeste de l'application : `nodefony.config.ts` l'importe et
 * passe le résultat à `use("@nodefony/security", …)`. Rien ne charge ce fichier
 * tout seul — c'est l'import du manifeste qui le monte, et lui seul.
 *
 * 🔴 `satisfies` n'est PAS décoratif. Écrit dans le manifeste, ce littéral
 * était vérifié au point d'appel : une clé inconnue y était refusée. Rendu par
 * une fonction, il ne l'est plus — la clé compile, puis Zod la retire EN
 * SILENCE au boot, et le module démarre sur son défaut. `satisfies` rétablit
 * ce contrôle, et `nodefony doctor` refuse un fragment qui s'en passe.
 *
 * @module
 */
import type { ConfigContext } from "nodefony";
import type { ISecurityConfigInput } from "@nodefony/security";
import type { env } from "../../env";

/** Les variables dont dépendent les adresses publiques ci-dessous. */
type IPublicUrlEnv = Pick<typeof env, "NF_JWT_ISSUER" | "NF_PORT_HTTPS">;

/**
 * L'adresse publique de l'application : `NF_JWT_ISSUER` quand il est posé
 * (en production, l'URL que voient les clients), sinon le serveur local.
 */
export const publicBaseUrl = (e: IPublicUrlEnv): string =>
  e.NF_JWT_ISSUER ?? `https://localhost:${e.NF_PORT_HTTPS ?? 5152}`;

/**
 * La ressource de l'API partenaire de la démo (RFC 8707), telle que le realm
 * Keycloak doit l'inscrire dans ses jetons. La zone `demo-partner` vit dans le
 * module de la démo (`src/demo`, rendu depuis `templates/demo/`), qui l'écrit
 * comme un CHEMIN rendu absolu contre `jwt.issuer` ; seul le realm en a besoin
 * ici, en absolu. Un écart se voit au test `oauth2-keycloak` (401).
 */
const demoPartnerResource = (e: IPublicUrlEnv): string =>
  `${publicBaseUrl(e)}/demo/api/partner`;

/**
 * Redirections et rôles communs à tous les fournisseurs OAuth de CETTE app.
 *
 * Posés par fournisseur plutôt qu'en global : le module test garde ainsi ses
 * propres valeurs pour le banc E2E `test-oidc`, sans collision. Ne dépend pas
 * de `ctx`, donc hors de la fonction de config.
 */
const oauthPerProvider = {
  successRedirect: "/nodefony",
  failureRedirect: "/nodefony/login?error=oauth",
  defaultRoles: ["ROLE_USER"],
};

/**
 * La configuration de `@nodefony/security` pour cette application.
 *
 * Zones (firewall) : chaque zone = motif d'URL + chaîne d'authenticators,
 * validées par Zod au boot — une configuration invalide ferme le firewall
 * (fail-closed), tout est rejeté. Les zones se déclarent au plus près de leurs
 * routes : un module porte la sienne via l'override `module-security` dans SA
 * config (ex. la zone `test-secure` du banc P6 vit dans
 * `src/modules/test/nodefony/config/config.ts`).
 */
export const securityConfig = (ctx: ConfigContext<typeof env>) =>
  ({
    // Page de connexion servie par le framework : l'habillage, et la photo de
    // l'application posée par sa propre feuille (`public/brand/`) — le
    // framework n'en fournit aucune. Les neuf habillages :
    //
    //   frontispiece (défaut) · ledger · horizon · console · blueprint
    //   dots · minimal · enterprise · photo-card
    //
    // L'éditeur les complète (la valeur est typée), et en développement
    // `/login?skin=horizon` (puis `&layout=card|split|bare`) en montre un sans
    // redémarrer. Usage de chacun : `@nodefony/security`, docs/login-page.md.
    // L'accueil (`/` et `/app`) affiche qui est connecté. Mode "first" : la
    // session identifie qui en a une — le contrôleur la lit par `this.user` —
    // et l'anonyme passe toujours. Les deux pages SEULEMENT : une zone lit la
    // session à chaque requête, ce que ni `/app/debugbar.js` ni la
    // déconnexion n'ont besoin de payer.
    // L'API entre programmes (jeton d'accès, `/demo/api/partner`) n'est pas
    // ici : sa zone `demo-partner` arrive avec le module de la démo, par sa
    // surcharge `module-security` (`src/demo/nodefony/config/security.ts`).
    // ⚠️ Le realm Keycloak n'y est émetteur de confiance que par le module
    // `test` (`resourceServer.issuers`) : sans les modules de développement,
    // seule la voie `--issuer nodefony` de `demo:partner:call` ouvre.
    areas: {
      "app-pages": {
        pattern: "^/(app)?$",
        authenticators: ["session", "anonymous"],
      },
    },
    loginPage: {
      skin: "frontispiece",
      stylesheet: "/brand/login.css",
      // Sélecteur d'habillage et de mise en page sur la page — en
      // développement seulement : ce dépôt sert à les comparer. Chaque choix
      // prévient `AppController` (`/app/keycloak/theme`), qui fait suivre
      // l'habillage à la page de connexion de Keycloak.
      previewPicker: true,
      previewHook: "/app/keycloak/theme",
    },
    // Social login OAuth 2.0 — un fournisseur n'est monté que si SES deux
    // secrets sont présents (spread conditionnel) : pas de bouton mort sur
    // l'écran de connexion. Les secrets viennent d'`env.ts`, seul lecteur de
    // `process.env`, et ne sont JAMAIS journalisés.
    //
    // OAuth = AUTHENTIFICATION, JAMAIS autorisation : se connecter via
    // Google/GitHub ne rend JAMAIS administrateur — ni en dev, ni en prod. Le
    // compte social provisionné (JIT « Shadow User ») reçoit `ROLE_USER` seul.
    // L'accès admin passe par un compte seedé (`provisionUsers`) ou une
    // élévation explicite côté base.
    //
    // Les redirections et rôles sont posés PAR FOURNISSEUR : le module test
    // garde ainsi ses propres valeurs globales pour le banc E2E `test-oidc`,
    // sans collision. Pour retirer un bouton SANS fermer le flux (fixture,
    // fournisseur réservé à un autre point d'entrée) : `hidden: true`.
    oauth2: {
      enabled: true,
      providers: {
        ...(ctx.env.GITHUB_CLIENT_ID && ctx.env.GITHUB_CLIENT_SECRET
          ? {
              github: {
                clientId: ctx.env.GITHUB_CLIENT_ID,
                clientSecret: ctx.env.GITHUB_CLIENT_SECRET,
                redirectUri: `${ctx.env.NF_OAUTH_REDIRECT_BASE}/nodefony/security/api/oauth2/github/callback`,
                ...oauthPerProvider,
              },
            }
          : {}),
        ...(ctx.env.GOOGLE_CLIENT_ID && ctx.env.GOOGLE_CLIENT_SECRET
          ? {
              google: {
                clientId: ctx.env.GOOGLE_CLIENT_ID,
                clientSecret: ctx.env.GOOGLE_CLIENT_SECRET,
                redirectUri: `${ctx.env.NF_OAUTH_REDIRECT_BASE}/nodefony/security/api/oauth2/google/callback`,
                ...oauthPerProvider,
              },
            }
          : {}),
        // Keycloak auto-hébergé : l'émetteur (URL du realm) sert à la fois à
        // DÉCOUVRIR les points d'entrée et à valider l'`iss` reçu. Il doit être
        // en https — même en dev (décor : profil `keycloak` du compose).
        ...(ctx.env.NF_KEYCLOAK_ISSUER &&
        ctx.env.NF_KEYCLOAK_CLIENT_ID &&
        ctx.env.NF_KEYCLOAK_CLIENT_SECRET
          ? {
              keycloak: {
                issuer: ctx.env.NF_KEYCLOAK_ISSUER,
                // Kubernetes : adresse INTERNE où lire les métadonnées ; le
                // navigateur et l'`iss` restent sur NF_KEYCLOAK_ISSUER.
                discoveryUrl: ctx.env.NF_KEYCLOAK_DISCOVERY_URL,
                clientId: ctx.env.NF_KEYCLOAK_CLIENT_ID,
                clientSecret: ctx.env.NF_KEYCLOAK_CLIENT_SECRET,
                redirectUri: `${ctx.env.NF_OAUTH_REDIRECT_BASE}/nodefony/security/api/oauth2/keycloak/callback`,
                // Compte administrateur : DÉVELOPPEMENT seulement, pour poser
                // le thème de connexion (`security:keycloak:realm --apply`).
                ...(ctx.isDev
                  ? {
                      admin: {
                        username: ctx.env.NF_KEYCLOAK_ADMIN_USERNAME,
                        password: ctx.env.NF_KEYCLOAK_ADMIN_PASSWORD,
                      },
                    }
                  : {}),
                // Rôles CLIENT du realm → rôles de l'app, recalculés à chaque
                // connexion et à chaque jeton. `admin` : bob et cci ;
                // `admin-nodefony` : cci seul.
                roleMapping: {
                  admin: "ROLE_ADMIN",
                  "admin-nodefony": "ROLE_NODEFONY_ADMIN",
                },
                // Ouverture ÉCRITE : sans elle, un rôle de plateforme dans la
                // table refuse le démarrage. Décor de DÉVELOPPEMENT seulement —
                // l'administrateur du Keycloak de dev administre cette instance.
                allowPlatformRoles: true,
                // Les jetons de ce realm ne valent QUE pour la zone `test-keycloak`
                // du module test. Sans cette liste, l'audience se déduirait de
                // TOUTES les zones external-jwt — dont `test-foreign-audience`,
                // qui existe pour refuser un jeton délivré pour un autre service.
                // Lue par `security:keycloak:realm`, qui en écrit les mappers.
                // La seconde : l'API partenaire de la démo (zone
                // `demo-partner`), ouverte à l'appelant machine.
                audiences: [
                  "https://localhost:5152/nodefony/test/keycloak",
                  demoPartnerResource(ctx.env),
                ],
                ...oauthPerProvider,
              },
            }
          : {}),
      },
    },
    // Images des courriels (`public/mail/`) : un webmail lu dans un navigateur
    // les charge depuis SA page, une inclusion cross-origin que CORP
    // `same-origin` bloque — le courriel arriverait sans images. Ne ranger
    // sous `/mail/` que des ressources publiques.
    headers: {
      corpByPath: { "/mail/": "cross-origin" },
    },
    // Hiérarchie de rôles (RBAC, niveau A de l'autorisation) — ROLE_X hérite
    // des rôles listés (résolu au boot en DFS ; cycle → throw). Additif :
    // un rôle gagne les droits des rôles couverts, jamais l'inverse.
    // Surfacé dans Studio → /nodefony/roles (Hiérarchie + Graphe).
    //
    // DEUX ÉCHELLES — frontière = convention de NOM (multi-tenant-ready) :
    //  • PLATEFORME `ROLE_NODEFONY_*` — l'OPÉRATEUR de l'instance (hébergeur
    //    SaaS, le « landlord »). GLOBAL, cross-tenant, JAMAIS scopé ni
    //    assigné à un client. Le SEUL à transcender l'isolation tenant
    //    (opt-out du scope auto). NE confondez JAMAIS avec un « admin de
    //    tenant » (= ROLE_ADMIN, scopé à son organisation).
    //  • TENANT `ROLE_*` — exercés DANS le tenant de l'acteur. Mono-tenant
    //    aujourd'hui = rôles plats (`user.roles`). En multi-tenant (P17), ils
    //    viendront du membership user×tenant, PAS de `user.roles` global
    //    (modif INTERNE de UserToken.getRoles, additive — cf
    //    project_multitenant_chantier_kit §2bis). La hiérarchie ci-dessous
    //    reste valable : seule la SOURCE des rôles tenant changera.
    roleHierarchy: {
      // PLATEFORME — couvre tous les rôles métier (et, transitivement, USER)
      // → un seul rôle pour « voit/fait tout » sur l'instance entière.
      ROLE_NODEFONY_ADMIN: [
        "ROLE_ADMIN",
        "ROLE_SECURITY_AUDITOR",
        "ROLE_DEV",
        "ROLE_SUPERVISOR",
      ],
      // TENANT (scopables) — chacun couvre l'utilisateur de base.
      ROLE_ADMIN: ["ROLE_USER"], // admin applicatif (gestion des utilisateurs)
      ROLE_SECURITY_AUDITOR: ["ROLE_USER"], // audit sécurité (journal, firewall lecture)
      ROLE_DEV: ["ROLE_USER"], // développeur (ORM, modules, routes, doc technique)
      ROLE_SUPERVISOR: ["ROLE_USER"], // exploitant / SRE (supervision, cluster, logs)
    },
    // Rôle ÉMETTEUR (RFC 8414) — l'URL publique sous laquelle cette app
    // signe ses jetons. Elle ne se devine PAS (derrière un relais, `Host`
    // vient du client) : c'est l'exploitant qui l'écrit. Renseignée, elle
    // ouvre `/.well-known/oauth-authorization-server` et
    // `/.well-known/jwks.json` — sans quoi aucun tiers ne peut vérifier une
    // signature émise ici. En dev, l'adresse publique EST connue — et sous
    // le BANC (`ctx.devModules`, que la marche `production` de la forge
    // charge) aussi : elle suit la même règle que `audiences` ci-dessous.
    // Sans elle, l'émetteur retombait sur « nodefony » quand l'audience par
    // défaut valait déjà `https://localhost:5152`, et la zone de la démo — sa
    // ressource est un CHEMIN, rendu absolu contre l'émetteur — refusait le
    // démarrage de tout banc de production sans `NF_JWT_ISSUER`. Une
    // production réelle, sans modules de développement, n'en reçoit aucun.
    jwt: {
      issuer:
        ctx.env.NF_JWT_ISSUER ??
        (ctx.isProd && !ctx.devModules ? undefined : "https://localhost:5152"),
      // Clés de signature PERSISTANTES (dossier gitignoré, chmod 600).
      //
      // 🔴 Sans elles, chaque process génère la sienne au démarrage : un
      // jeton émis par la CLI (`nodefony security:mcp:token`) porte un `kid`
      // que le serveur en marche ne connaît pas, et il est refusé en
      // « autorisation requise ». Mesuré : trois `kid` distincts pour la
      // même application, un par process et un de plus après redémarrage.
      // Elles survivent aussi aux redémarrages — les jetons en vol ne sont
      // plus invalidés à chaque rebuild du serveur de développement.
      //
      // En PRODUCTION, une vraie application n'a pas de dossier (pods
      // jetables, système de fichiers éphémère) : la clé vient de
      // `NF_JWT_KEYSET`, la MÊME pour tous les pods et workers. Présente,
      // elle l'emporte sur le dossier dans tous les environnements.
      //
      // L'application de CE dépôt, elle, ne tourne en production que sur
      // UNE machine (bancs, forge, workers d'un même runner) : le dossier y
      // est la bonne source — création exclusive entre workers. Sans source,
      // un exemplaire qui sert refuse de démarrer (`jwt.keystore`). C'est un
      // réglage, pas un secret : il vit ici, jamais dans un fichier `.env`.
      keystore: {
        keySetJson: ctx.env.NF_JWT_KEYSET,
        dir: "var/keys",
      },
      // Les ressources qu'un client peut NOMMER en demandant un jeton
      // (`resource`, RFC 8707) — une liste BLANCHE, décidée par
      // l'APPLICATION. La première est l'audience par défaut : garder
      // l'émetteur en tête laisse inchangé tout jeton demandé sans
      // `resource`.
      //
      // 🔴 Ces quatre lignes vivaient dans le module `test`, et c'était un
      // défaut de placement aux conséquences invisibles : le dépôt savait
      // émettre un jeton pour sa porte MCP grâce à un module de BANC, si
      // bien qu'aucun essai ici ne pouvait montrer qu'une application
      // générée, elle, se voyait refuser le jeton de sa propre porte.
      //
      // Elles suivent la présence du BANC (`ctx.devModules`), jamais
      // `isProd` : la marche `production` de la forge charge le banc
      // (`NF_WITH_DEV_MODULES=1`), et sans ses audiences elle ne pouvait
      // qu'éviter les preuves de jetons — une production réelle, sans
      // modules de développement, garde la liste vide (→ `[issuer]`).
      audiences: !ctx.devModules
        ? []
        : [
            ctx.env.NF_JWT_ISSUER ?? "https://localhost:5152",
            // Audience du banc : la zone `test-foreign-audience` du module
            // `test` l'exige, pour prouver qu'un jeton n'ouvre QUE la porte
            // pour laquelle il a été demandé.
            "https://api.foreign.example/v1",
            // La porte MCP, en clair et en TLS : la même ressource répond
            // sur les deux serveurs, et un jeton demandé pour l'une était
            // refusé sur l'autre — la liaison d'audience faisant son
            // travail. Ces valeurs s'ÉCRIVENT, jamais ne se dérivent du
            // `Host`.
            "http://localhost:5151/nodefony/mcp",
            "https://localhost:5152/nodefony/mcp",
            // La porte MCP PROTÉGÉE du module `test` (#648) : une porte
            // d'APPLICATION qui exige un jeton, distincte de celle de devkit.
            "http://localhost:5151/nodefony/test/mcp-gate/secure",
            "https://localhost:5152/nodefony/test/mcp-gate/secure",
            // L'API partenaire de la démo n'a pas à figurer ici : la
            // ressource d'une zone est émettable d'office.
          ],
    },
    // 2FA TOTP (P6) — secret 2FA chiffré au repos (AES-256-GCM). Clé prod via
    // env (absente en prod = 2FA OFF, fail-safe : un secret chiffré par une clé
    // éphémère serait illisible après redémarrage / sur les autres pods ; dev =
    // clé éphémère + warning). MÊME pont env que les webhooks.
    totp: {
      encryptionKey: ctx.env.NF_TOTP_KEY,
    },
    // Jetons anti-CSRF (synchronizer) — le secret DOIT être partagé entre
    // les process : en cluster, un secret par pod ferait rejeter un jeton
    // émis par un autre pod. Absent en dev = secret éphémère + warning,
    // comme les deux clés voisines. `npx nodefony security:secrets`.
    csrf: {
      secret: ctx.env.NF_CSRF_SECRET,
    },
    // Webhooks sortants (P6.13) — secret de signature chiffré au repos. Clé
    // prod via env (absente en prod = webhooks OFF, fail-safe ; dev = clé
    // éphémère + warning). `enabled`/SSRF/livraison gardent leurs défauts.
    webhooks: {
      encryptionKey: ctx.env.NF_WEBHOOK_KEY,
      // Backend du registre : memory (défaut) | drizzle (durable). Le câblage
      // de la fabrique + l'entité vit dans `nodefony/security/webhookStore.ts`.
      store: ctx.env.NF_WEBHOOK_STORE,
      // DEV : autorise les cibles localhost + http:// pour le récepteur de
      // test local (module test → /test/webhooks/sink). PROD : SSRF strict
      // (défauts) — un webhook prod ne doit JAMAIS viser une IP privée/du http.
      denyPrivateIps: ctx.isProd,
      allowHttp: !ctx.isProd,
    },
  }) satisfies ISecurityConfigInput;
