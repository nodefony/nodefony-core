/**
 * ┌──────────────────────────────────────────────────────────────────────────┐
 * │  nodefony.config.ts — CONFIGURATION DE L'APPLICATION (le point d'entrée)   │
 * └──────────────────────────────────────────────────────────────────────────┘
 *
 * Tout ce qui n'est PAS écrit ici prend le défaut du framework (`defaultAppConfig`,
 * deep-mergé au boot). Commencer minuscule, grandir par composition — jamais subir
 * le découpage. Forme fonction `(ctx) => …` pour différencier par environnement.
 *
 * `ctx` = { env, appEnv, runtimeEnv, isProd, isDev, isTest } — `ctx.env` est le
 * catalogue typé de `./env.ts`.
 *
 * ── 6 RECETTES (pour faire grandir cette config) ──────────────────────────────
 *  1. Ajouter un module        → ajouter son nom dans `modules`.
 *  2. Configurer un module      → `use("@nodefony/security", { firewalls: {…} })`.
 *  3. Module dev/conditionnel   → `{ name, policy: "dev" }` ou `use(n, c, { when })`.
 *  4. Réglage par-env           → tester `ctx.isProd` / `ctx.isDev` (déjà utilisé ci-dessous).
 *  5. Lire une var d'env        → la déclarer dans `./env.ts`, lire `ctx.env.X` (jamais `process.env`).
 *  6. Configurer un module      → un fichier `nodefony/config/<module>.ts` exportant
 *                                 `(ctx) => ({ … }) satisfies I<Module>ConfigInput`, importé ici.
 *                                 Le `satisfies` n'est PAS décoratif : sans lui, une clé inconnue
 *                                 compile, et seul le démarrage la refuse — `nodefony doctor`
 *                                 refuse un fragment qui s'en passe. Ce fichier-ci reste l'INDEX :
 *                                 quels modules, dans quel ordre, sous quelle politique.
 *
 * Voir toutes les options + défauts : onglet Configuration de Studio (`/nodefony`).
 */
import { defineConfig, use } from "nodefony";
import type { env } from "./env";
// Les blocs de configuration, un fichier par module — l'emplacement d'extraction
// du framework (recette 6 ci-dessus). Ce fichier reste l'INDEX ordonné : ce qui
// est monté, dans quel ordre, sous quelle politique.
import { httpConfig } from "./nodefony/config/http";
import { frameworkConfig } from "./nodefony/config/framework";
import { realtimeConfig } from "./nodefony/config/realtime";
import { securityConfig } from "./nodefony/config/security";
import { studioConfig } from "./nodefony/config/studio";
import { devkitConfig } from "./nodefony/config/devkit";
import { drizzleConfig } from "./nodefony/config/drizzle";

// ── Registre de config des modules — À GARDER ────────────────────────────────
// Ces ré-exports n'existent QUE pour faire entrer dans ce programme TypeScript
// l'augmentation `declare module "nodefony"` que chaque module publie. Sans
// elles, `use("@nodefony/x", { … })` retombe sur `Record<string, unknown>` :
// une clé mal orthographiée COMPILE, puis Zod la retire EN SILENCE au boot et
// le module démarre sur son défaut — le défaut `trustProxi` en grand.
//
// Pourquoi un ré-export et pas autre chose :
//  - `import type { X }` seul → TS6133 ici (`noUnusedLocals`) ; un ré-export
//    EST une utilisation, donc il passe partout, avec ou sans ce réglage.
//  - `import type {}` → refusé par `oxlint --deny-warnings`.
//  - `/// <reference types="…" />` → TS2688 sur les modules dont les types
//    pointent une source (`http`, `framework`, `security` dans ce dépôt).
// Le ré-export est le seul mécanisme qui vaut pour les DEUX mondes : ce dépôt
// et une application qui installe les paquets depuis npm.
//
// Y AJOUTER une ligne en montant un module dont on configure les clés.
export type { IHttpConfigInput } from "@nodefony/http";
export type { IFrameworkConfigInput } from "@nodefony/framework";
export type { ISecurityConfigInput } from "@nodefony/security";
export type { IDrizzleConfigInput } from "@nodefony/drizzle";
export type { IMongooseConfigInput } from "@nodefony/mongoose";
export type { IRealtimeConfigInput } from "@nodefony/realtime";
export type { IRedisConfigInput } from "@nodefony/redis";
export type { IFrontendConfigInput } from "@nodefony/frontend";
export type { IDocumentationConfigInput } from "@nodefony/documentation";
export type { IStudioConfigInput } from "@nodefony/studio";
export type { IDevkitConfigInput } from "@nodefony/devkit";
export type { IAiConfigInput } from "@nodefony/ai";
export type { ILangchainConfigInput } from "@nodefony/langchain";
export type { INotificationConfigInput } from "@nodefony/notification";
export type { ISmsFreeMobileConfigInput } from "sms-free-mobile";
export type { IMediaConfigInput } from "@nodefony/media";

/** Type du catalogue d'env → `ctx.env` typé + auto-complété dans la fonction de config. */
type Env = typeof env;

export default defineConfig<Env>((ctx) => ({
  // ── Identité de l'application (affichée dans la CLI et les logs d'init) ──────
  App: {
    projectYear: "2024",
    authorName: "Camensuli Christophe",
    authorMail: "ccamensuli@gmail.com",
  },

  // ── Réseau ──────────────────────────────────────────────────────────────────
  // Domaine d'écoute (un seul, pas de vhost). Prod = toutes interfaces (0.0.0.0,
  // derrière l'ingress) ; dev = loopback. `NF_BIND_ALL=1` (dev) force 0.0.0.0 pour
  // exposer le serveur au banc reverse-proxy Docker (conteneurs).
  domain: ctx.isProd || ctx.env.NF_BIND_ALL ? "0.0.0.0" : "127.0.0.1",
  // Active la barrière Host kernel-level (anti Host-header injection) : un Host
  // entrant doit matcher la liste `trustedHosts` du module http. (`domainAlias`
  // legacy retiré — `trustedHosts` est l'unique allowlist consommée.)
  domainCheck: true,

  // ── Ports d'écoute ──────────────────────────────────────────────────────────
  // Les clés ne sont émises QUE si l'environnement les déclare : sans elles, les
  // défauts du framework s'appliquent (HTTP 5151, HTTPS 5152 en HTTP/2) — on ne
  // retape jamais un défaut, sinon il existe à deux endroits et diverge.
  //
  // POURQUOI passer par l'env plutôt que d'écrire un port en dur ici : le port est
  // une propriété du DÉPLOIEMENT, pas du code. En PaaS (Cloud Run, Heroku, Railway)
  // la plateforme IMPOSE son port via `PORT` — un port en dur = pod qui écoute là où
  // personne n'appelle. En dev on ne déclare rien : `portPolicy` vaut `auto` (défaut
  // hors prod/test) → deux apps Nodefony cohabitent, le décalage de port est ANNONCÉ
  // et publié pour `nodefony status`/`stop`. En prod/test, `portPolicy` vaut `strict` :
  // un port occupé est un échec franc (le port est un CONTRAT : service, ingress, sonde).
  // Forcer la politique : `servers: { portPolicy: "strict" }`.
  servers: {
    // `!== undefined`, jamais un test de vérité : `0` est un port LÉGITIME — le
    // noyau en attribue un libre (exemplaire jetable d'une suite, `startSpareApp`).
    // Un `NF_PORT=0` avalé retombait sur 5151 en silence : le port même qu'on fuyait.
    // Même règle que le gabarit d'application (`nodefony.config.ts.tpl`).
    ...(ctx.env.NF_PORT !== undefined || ctx.env.PORT !== undefined
      ? { http: { port: ctx.env.NF_PORT ?? ctx.env.PORT } }
      : {}),
    ...(ctx.env.NF_PORT_HTTPS !== undefined
      ? { https: { port: ctx.env.NF_PORT_HTTPS } }
      : {}),
    // HTTP/2 en clair (5153) hors production : le dépôt éprouve le chemin que
    // prend un proxy inverse HTTP/2 (`curl --http2-prior-knowledge`). En
    // production, c'est le déploiement qui l'active, derrière son proxy.
    ...(ctx.isProd ? {} : { h2c: { enabled: true } }),
  },

  // ── Observabilité ─────────────────────────────────────────────────────────
  log: {
    // dev : tout en DEBUG ; prod : aucun DEBUG (INFO+ seulement).
    debug: ctx.isProd ? [] : "*",
    // Sink d'écriture + relecture du backplane — pilotés par l'environnement (./env).
    driver: ctx.env.NF_LOG_DRIVER,
    // `json` : une ligne = un enregistrement, ce qu'un collecteur transporte.
    format: ctx.env.NF_LOG_FORMAT,
    file: { sync: ctx.env.NF_LOG_FILE_SYNC },
    queryDriver: ctx.env.NF_LOG_QUERY_DRIVER,
    // Destinations PROD (LB.4) : montées seulement si l'URL est fournie ET que
    // `queryDriver` vaut leur nom (sinon fallback "memory" au boot, jamais de crash).
    // `NF_LOG_PUSH` non posée : envoi en développement, relecture seule en
    // production (un collecteur envoie) ; `true`/`false` forcent le choix.
    ...(ctx.env.NF_LOKI_URL
      ? {
          loki: {
            url: ctx.env.NF_LOKI_URL,
            ...(ctx.env.NF_LOG_PUSH === undefined
              ? {}
              : { write: ctx.env.NF_LOG_PUSH }),
          },
        }
      : {}),
    ...(ctx.env.NF_OPENSEARCH_URL
      ? {
          opensearch: {
            url: ctx.env.NF_OPENSEARCH_URL,
            ...(ctx.env.NF_LOG_PUSH === undefined
              ? {}
              : { write: ctx.env.NF_LOG_PUSH }),
          },
        }
      : {}),
  },

  // ── Topologie / cluster (cloud-native, sans PM2) ────────────────────────────
  // La topologie (nombre de workers) vit dans `nodefony/config/cluster/cluster.config.ts`
  // (fichier kernel-free) : le process MASTER le lit STANDALONE, AVANT de booter le
  // moindre Kernel, pour décider du fork. Le Kernel booté ne lit pas ce champ → inutile
  // de le dupliquer ici. Override runtime : CLI `--workers` > `NF_WORKERS` > ce fichier.

  // ── Modules de l'application ────────────────────────────────────────────────
  // ⚠️ L'ORDRE = ordre (priorité) de chargement. Invariants réels — ne pas réordonner :
  //   - realtime APRÈS framework (se greffe via AdminBroker avant mountAll)
  //   - frontend AVANT ses consumers (mediasoup, test-frontend-*)
  //   - documentation AVANT studio (le front Studio consomme /nodefony/documentation/api/*)
  // Policies : `mandatory` (socle, jamais gaté) · `optional` (défaut, gaté par `when`)
  //          · `dev` (chargé hors production). `use(name, config, opts)` colocalise
  // la config d'un module avec son chargement (typage par module via le registre).
  modules: [
    // ── ORM — Drizzle (SQL) par défaut. Le gating par driver (when c.orm?.driver)
    //    arrivera avec la suite du virage ORM (Mongoose refait sur le modèle Service).
    use("@nodefony/drizzle", drizzleConfig(ctx)),

    // ── ORM NoSQL Mongoose — chargé par la DÉCLARATION de l'infra, exactement
    //    comme redis plus bas : `NF_DATABASE_URL=mongodb://…` ⇔ module chargé.
    //    Un seul signal, pas de variable dédiée à retenir, et surtout pas de
    //    connexion implicite vers un `localhost` que personne n'a demandé. Le
    //    module lit l'URL tout seul (`defineMongooseConfig`) → rien à écrire ici.
    //
    // 🔴 SA PLACE ICI EST UNE CONTRAINTE, PAS UN STYLE — et c'est la raison
    //    pour laquelle drizzle est en tête, lui aussi. `@nodefony/security`
    //    fabrique ses stores à son propre boot ; un ORM chargé APRÈS lui n'est
    //    pas encore enregistré, et chaque brique durable tombe en fail-soft avec
    //    « ORM "nodefony" introuvable ». Le serveur démarre quand même, répond
    //    200, et a perdu ses jetons, ses passkeys, son audit et son 2FA —
    //    constaté en bootant réellement sur Mongo, ce qu'aucun banc ne faisait.
    //
    //    Drizzle reste chargé à côté : les deux cohabitent sur des connecteurs
    //    distincts (`default` / `nodefony`), et c'est `resolveAutoStore` qui
    //    tranche — il préfère `mongoose` dès que l'infra déclarée est mongo.
    use("@nodefony/mongoose", undefined, {
      when: () => ctx.infra.database?.family === "mongo",
    }),

    // ── Socle serveur — toujours présent (web + routing + sécurité).
    use("@nodefony/http", httpConfig(ctx), { policy: "mandatory" }),
    // Routeur, contrôleurs, plan d'administration — socle, comme http.
    use("@nodefony/framework", frameworkConfig(ctx), { policy: "mandatory" }),

    // Realtime APRÈS framework : il se greffe via l'AdminBroker avant `mountAll`.
    use("@nodefony/realtime", realtimeConfig()),

    // Sécurité applicative (P6) — requise dès qu'on sert du trafic.
    use("@nodefony/security", securityConfig(ctx), { policy: "mandatory" }),

    // ── Démo / tests d'intégration — hors production.
    { name: "@nodefony/test", policy: "dev" },
    // La démo que reçoit `create app --demo` (#747), chargée par son CHEMIN :
    // rendue à chaque build depuis `src/nodefony/templates/demo/`
    // (`scripts/repo/render-demo.mjs`), elle n'est ni versionnée ni un
    // workspace — un workspace gitignoré entrerait dans `package-lock.json`.
    { name: "./src/demo", policy: "dev" },

    // Frontend AVANT ses consumers. Vite écoute sur la boucle locale ; le
    // navigateur ne le joint jamais directement : Nodefony le relaie sur
    // l'origine de la page (`/_vite/<famille>/`, proxy inverse). Le poste, un
    // navigateur en conteneur et un téléphone du réseau local chargent la même
    // page en même temps, sans rien à configurer.
    { name: "@nodefony/frontend" },
    { name: "@nodefony/test-frontend-react", policy: "dev" },
    { name: "@nodefony/test-frontend-vue", policy: "dev" },
    { name: "@nodefony/test-frontend-angular", policy: "dev" },
    { name: "@nodefony/test-frontend-svelte", policy: "dev" },
    { name: "@nodefony/mediasoup", policy: "dev" },

    // ── Doc transverse AVANT Studio.
    { name: "@nodefony/documentation", policy: "dev" },

    // Studio admin — console d'administration du framework.
    use("@nodefony/studio", studioConfig(ctx), { policy: "mandatory" }),

    // ── Accès Redis générique — chargé par la DÉCLARATION de l'infra cache :
    //    `NF_REDIS_URL` présente ⇔ module chargé (un seul signal, pas de magie
    //    localhost). Consommateurs cross-pod : backplane realtime `redis`,
    //    stores `redis` (idempotence, sessions, tokens). Demander un store
    //    `redis` SANS déclarer `NF_REDIS_URL` = échec franc à la résolution
    //    (fail-loud), jamais de connexion implicite.
    use("@nodefony/redis", undefined, {
      when: () => !!ctx.infra.cache,
    }),

    // Socle IA (boîte MCP, puis services de la couche agentique) — `mandatory`,
    // comme http et framework : devkit et tout module qui déclare des outils en
    // dépendent. Placé AVANT devkit, qui le consomme.
    use("@nodefony/ai", {}, { policy: "mandatory" }),
    /**
     * Outillage de DÉVELOPPEMENT : carte de visite de l'application et portes de
     * découverte pour un agent.
     *
     * `policy: "dev"` — ce qu'il expose (modules chargés, chemins de doc, verbes
     * à lancer) aide pendant le développement et n'est, en production, qu'une
     * divulgation. Un module non chargé n'est même pas importé : coût nul.
     */
    use("@nodefony/devkit", devkitConfig(ctx), { policy: "dev" }),

    // Module local du projet (src/modules/) — créé par `nodefony create module`.
    // Démonstration d'un agent LangChain : `dev` seulement — son action est
    // ouverte à l'anonyme, et son modèle (Claude Code ici, `claude -p` du
    // poste) consomme l'abonnement de qui le lance.
    // `tools` : le 2ᵉ temps de la démo — « Quelles routes expose cette
    // application ? » par l'outil du devkit (développement seulement).
    use(
      "@nodefony/langchain",
      { provider: "claude-code", tools: ["nodefony_inspect"] },
      { policy: "dev" },
    ),

    // Module local du projet (src/packages/@nodefony/) — créé par `nodefony create module`.
    // `publicUrl` = base des liens des courriels (`link()` des gabarits de
    // nodefony/notifications/) ; en production, NF_NOTIFICATION_PUBLIC_URL.
    use(
      "@nodefony/notification",
      ctx.isProd ? {} : { publicUrl: "https://localhost:5152" },
    ),

    // Fournisseur du canal `sms` (module LOCAL, src/modules/) : alerte vers la
    // ligne de l'abonné Free Mobile. S'inscrit auprès de notification à
    // onKernelBoot — ordre libre, les services naissent avant. Inerte sans NF_SMS_FREE_MOBILE_USER / _KEY / _OWNER.
    use("sms-free-mobile", {}),

    // Média du navigateur : sa moitié serveur (autorise `media-src blob:`).
    use("@nodefony/media", {}),
  ],
}));
