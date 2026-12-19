import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import Container from "../Container";
import Module from "../kernel/Module";
import type Kernel from "../kernel/Kernel";
import type { DefaultOptionsService } from "../Service";
import { nodefonyBin } from "../cli/nodefonyBin";
import { spawnsAsGroupLeader } from "../service/dev/devProcess";
import {
  clearRuntimeState,
  clearReadinessState,
  readRuntimeState,
  readinessStateFile,
  runtimeStateFile,
} from "../service/dev/devProcess";
import {
  stopChildTree,
  stopPidTree,
  type ISpareStopOptions,
  type SpareStopOutcome,
} from "./stopChildTree";
import { servedPort } from "./servedPort";
import {
  AUTH_LOGIN_PATH,
  AUTH_ME_PATH,
  replayHeaders,
} from "../runtime/authRoutes";
import { isSqliteUrl, testDatabaseUrl } from "../runtime/e2eDatabase";
import { appEnvironment } from "../kernel/checks/projectScope";

/**
 * Outillage de TEST publié — ce qu'il faut pour éprouver un service SEUL.
 *
 * ## Le problème que ce sous-chemin résout
 *
 * Un service Nodefony reçoit un `Module` (`super(nom, module.container,
 * module.notificationsCenter)`), et un `Module` réclame un `Kernel`. Éprouver
 * la logique d'un service — un calcul de taxe, une règle métier — demandait
 * donc de démarrer une application entière, ou de fabriquer soi-même un kernel
 * de fortune avec un `as unknown as Kernel` que les règles du projet
 * interdisent par ailleurs.
 *
 * Faute de cette porte, le réflexe observé est d'écrire un test de bout en bout
 * : on lance le serveur et on tape en HTTP. Il éprouve la chaîne complète, il
 * est lent, et il ne dit RIEN de l'isolation des responsabilités — la seule
 * chose qu'on voulait vérifier.
 *
 * ## Ce qu'il ne fait pas
 *
 * Ce module ne démarre aucun kernel, n'ouvre aucun port, ne lit aucune
 * configuration. Il rend un module JETABLE dont le seul rôle est de porter un
 * conteneur et un bus d'événements — ce dont un service a besoin pour exister.
 * Tout ce qui exige un kernel vivant (routes, firewall, ORM connecté) relève
 * d'un test d'intégration, et cette porte ne prétend pas le remplacer.
 *
 * ⚠️ **La résolution PAR LE CONTENEUR n'est pas de la partie**, et c'est
 * structurel : `@Inject("XService")` passe par le singleton `Nodefony.getKernel()`
 * (`injector.ts:169`), qui n'existe pas ici — l'injecteur fabriquerait alors un
 * second exemplaire sans argument, et le constructeur casserait sur
 * `module.container`. Ce n'est pas une limite gênante : **un test unitaire
 * donne lui-même la dépendance**, ce que l'injection par constructeur permet
 * précisément, et c'est ce qui autorise à y glisser un double.
 *
 * ```ts
 * const app = createTestModule();
 * const invoice = new InvoiceService(app, new TaxService(app));   // ✅
 * const invoice = await app.addService(InvoiceService);           // ❌ exige un kernel
 * ```
 *
 * @module
 */

// `nodefonyBin` vit désormais au CŒUR (`nodefony`), et non plus ici : elle
// résout le LANCEUR du framework, ce dont un shim de création d'application ou
// un script de déploiement ont autant besoin qu'un banc. Rangée sous le seul
// sous-chemin « testing », elle était inatteignable pour son usage principal.
// Ré-exportée ici : les suites qui l'importent de `nodefony/testing` ne bougent pas.
export { nodefonyBin } from "../cli/nodefonyBin";
export { openPage, parsePageReport } from "./openPage";
export type {
  ICspViolation,
  IFailedRequest,
  IOpenPageOptions,
  IPageReport,
} from "./openPage";
export type { ISpareStopOptions, SpareStopOutcome } from "./stopChildTree";

/** Les bases du décor e2e d'une application — cf {@link e2eDatabases}. */
export interface IE2eDatabases {
  /** La base que l'application CONFIGURE (`NF_DATABASE_URL`), ou `null` : SQLite local. */
  configured: string | null;
  /** La base de la suite e2e — jamais celle du développement. */
  e2e: string;
  /**
   * La base VIERGE de la suite de migrations, sur un moteur serveur ; `null`
   * en SQLite, où chaque cas se pose un fichier neuf.
   */
  scratch: string | null;
}

/**
 * Les bases du décor e2e, dérivées de la base que l'application CONFIGURE —
 * décidées à l'exécution, jamais figées à la création de l'application.
 *
 * Une application née en SQLite qui passe sur PostgreSQL (`NF_DATABASE_URL`
 * dans son `.env`) doit voir sa suite porter sur PostgreSQL : figée à la
 * naissance, elle restait verte sur SQLite — elle n'éprouvait plus le moteur
 * servi —, et la suite de migrations comparait un moteur à l'autre.
 *
 * - base serveur configurée : `<base>_e2e` et `<base>_e2e_scratch` sur le même
 *   serveur, que le décor FOURNIT (`CREATE DATABASE` est un privilège
 *   d'administration) ;
 * - SQLite, ou rien de configuré : `var/databases/e2e.db`, sans base vierge.
 *
 * La configuration se lit comme l'application la lit (`.env` compris, le shell
 * gagnant), sans toucher à `process.env`. Les surcharges
 * `NF_E2E_DATABASE_URL` / `NF_E2E_SCRATCH_DATABASE_URL` restent à l'appelant.
 *
 * @param fallback - la base de la CRÉATION, quand rien n'est configuré (un clone
 *   sans `.env`, la forge).
 * @param root - racine de l'application (défaut : le dossier courant).
 * @returns les trois URL.
 */
export function e2eDatabases(
  fallback?: string,
  root: string = process.cwd(),
): IE2eDatabases {
  const env = appEnvironment(root);
  const configured =
    env.NF_DATABASE_URL ?? env.DATABASE_URL ?? fallback ?? null;
  if (configured === null || isSqliteUrl(configured)) {
    return {
      configured,
      e2e: `sqlite:${path.resolve(root, "var/databases/e2e.db")}`,
      scratch: null,
    };
  }
  return {
    configured,
    e2e: testDatabaseUrl(configured, "e2e"),
    scratch: testDatabaseUrl(configured, "scratch"),
  };
}

/**
 * Mot de passe du compte administrateur JETABLE que le décor e2e d'une
 * application générée pose (`NF_ADMIN_PASSWORD`, pour la suite seule — la
 * production ne sème aucun compte sans mot de passe explicite).
 *
 * Il vit ICI, et non dans le décor de l'application, parce que les tests d'un
 * MODULE en ont besoin aussi : un module a son propre `rootDir`, il ne peut pas
 * importer un fichier de l'application (TS6059). Une seule source, donc.
 */
export const E2E_ADMIN_PASSWORD = "e2e-compte-jetable-42";

/**
 * Ouvre une session administrateur sur une application qui sert, et rend
 * l'en-tête `cookie` à rejouer.
 *
 * @example
 * ```ts
 * import { adminLogin, runningAppPort } from "nodefony/testing";
 *
 * const base = `http://127.0.0.1:${runningAppPort()}`;
 * const cookie = await adminLogin(base);
 * await fetch(`${base}/api/posts/1`, { method: "DELETE", headers: { cookie } });
 * ```
 *
 * @param baseUrl - adresse de l'application (`http://127.0.0.1:5151`).
 * @param password - mot de passe du compte ; celui du décor e2e par défaut.
 * @param username - identifiant du compte ; `admin` par défaut.
 * @returns l'en-tête `cookie` de la session ouverte.
 * @throws Quand la connexion ne rend pas 200 — en le disant : c'est le décor
 *   qui est en cause, pas la route que le test mesure.
 */
export async function adminLogin(
  baseUrl: string,
  password: string = E2E_ADMIN_PASSWORD,
  username = "admin",
): Promise<string> {
  return openSession(baseUrl, username, password, "admin");
}

/**
 * Identifiant du compte SANS privilège que le décor e2e d'une application
 * générée sème à côté de l'admin (rôle `ROLE_USER` seul).
 *
 * Il existe pour une seule raison : prouver qu'une garde de RÔLE mord. Avec
 * l'anonyme pour seul refus, retirer `@IsGranted("ROLE_ADMIN")` ne fait tomber
 * aucun test — l'anonyme reste refusé par l'authentification, l'admin passe
 * dans les deux cas. Seul un compte connecté SANS le rôle voit la différence.
 */
export const E2E_USER_IDENTIFIER = "e2e-member";

/**
 * Mot de passe du compte {@link E2E_USER_IDENTIFIER}. Il passe la politique de
 * mot de passe (10 caractères, ne reprend pas l'identifiant) : un semis refusé
 * ferait accuser la garde au lieu du décor.
 */
export const E2E_USER_PASSWORD = "membre-sans-privilege-42";

/**
 * Ouvre une session sur le compte SANS privilège du décor e2e, et rend l'en-tête
 * `cookie` à rejouer.
 *
 * @example
 * ```ts
 * import { csrfHeaders, userLogin, runningAppPort } from "nodefony/testing";
 *
 * const base = `http://127.0.0.1:${runningAppPort()}`;
 * const member = await csrfHeaders(base, await userLogin(base));
 * const res = await fetch(`${base}/api/posts/1`, { method: "DELETE", headers: member });
 * expect(res.status).toBe(403);
 * ```
 *
 * @param baseUrl - adresse de l'application (`http://127.0.0.1:5151`).
 * @param password - mot de passe du compte ; celui du décor e2e par défaut.
 * @param username - identifiant du compte ; {@link E2E_USER_IDENTIFIER} par défaut.
 * @returns l'en-tête `cookie` de la session ouverte.
 * @throws Quand la connexion ne rend pas 200 — le compte n'a pas été semé, ce
 *   qui est une faute du décor, pas de la garde mesurée.
 */
export async function userLogin(
  baseUrl: string,
  password: string = E2E_USER_PASSWORD,
  username: string = E2E_USER_IDENTIFIER,
): Promise<string> {
  return openSession(baseUrl, username, password, "sans privilège");
}

/**
 * Complète une identité avec le jeton anti-CSRF, et rend les en-têtes à rejouer
 * sur CHAQUE requête : `cookie` (session + `csrf-token`) et `x-csrf-token`.
 *
 * ## Pourquoi tout test l'utilise, protection posée ou non
 *
 * Toute écriture porte `@CsrfProtect()` (le générateur d'entité la pose) ; une
 * route écrite à la main peut l'oublier puis la recevoir. Un test qui
 * n'apporte pas de jeton punit cette garde : la mutation rend 403, et le réflexe le moins
 * coûteux devient de retirer la protection. Rejouer le jeton sans condition
 * rend la suite indifférente à cette décision — et une suite indifférente ne
 * pousse jamais à désarmer une garde.
 *
 * Le jeton est semé par `GET /nodefony/security/api/auth/me`, la seule requête
 * sûre que toute application à sécurité sert. Quand la défense est désactivée,
 * aucun cookie n'est posé et seul `cookie` revient : il n'y a rien à rejouer.
 *
 * @example
 * ```ts
 * import { adminLogin, csrfHeaders, runningAppPort } from "nodefony/testing";
 *
 * const base = `http://127.0.0.1:${runningAppPort()}`;
 * const auth = await csrfHeaders(base, await adminLogin(base));
 * await fetch(`${base}/api/posts`, {
 *   method: "POST",
 *   headers: { "content-type": "application/json", ...auth },
 *   body: JSON.stringify({ title: "Bonjour" }),
 * });
 * ```
 *
 * @param baseUrl - adresse de l'application (`http://127.0.0.1:5151`).
 * @param cookie - en-tête `cookie` d'une session (`adminLogin`, `userLogin`),
 *   ou chaîne vide pour un anonyme.
 * @returns les en-têtes `cookie` et, si la défense est active, `x-csrf-token`.
 * @throws Quand la route d'identité ne rend pas 200 — l'application ne sert pas
 *   `@nodefony/security`, ou ce n'est pas elle qui répond.
 */
export async function csrfHeaders(
  baseUrl: string,
  cookie: string,
): Promise<Record<string, string>> {
  const res = await fetch(`${baseUrl}${AUTH_ME_PATH}`, {
    headers: cookie ? { cookie } : {},
  });
  await res.body?.cancel();
  if (res.status !== 200) {
    throw new Error(
      `jeton anti-CSRF introuvable : ${AUTH_ME_PATH} a rendu ${res.status} — ` +
        `l'application sert-elle @nodefony/security ? (le décor de test, pas la route mesurée)`,
    );
  }
  // La règle de fusion est celle du harnais HTTP en processus : une seule.
  return replayHeaders(cookie, res.headers.getSetCookie());
}

/** Connexion par mot de passe : rend l'en-tête `cookie`, ou lève en nommant le compte. */
async function openSession(
  baseUrl: string,
  username: string,
  password: string,
  who: string,
): Promise<string> {
  const res = await fetch(`${baseUrl}${AUTH_LOGIN_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  await res.body?.cancel();
  if (res.status !== 200) {
    throw new Error(
      `connexion ${who} « ${username} » impossible (${res.status}) — le décor de test, pas la route mesurée`,
    );
  }
  const cookies = res.headers.getSetCookie();
  return cookies.map((c) => c.split(";")[0]).join("; ");
}

/**
 * Port de l'application DÉMARRÉE, ou une erreur qui dit pourquoi on l'ignore.
 *
 * ## Pourquoi ce n'est pas `?? 5151`
 *
 * Un port de repli semble anodin — il ne l'est pas. Quand l'état d'exécution
 * est illisible (l'application n'a pas démarré, elle a démarré ailleurs, le
 * répertoire courant n'est pas sa racine), le repli envoie la suite interroger
 * **le premier serveur qui traîne sur cette machine**. Constaté : un serveur de
 * développement laissé ouvert par un autre projet a répondu `404` à tous les
 * cas, et la suite a accusé les routes de l'application au lieu de son décor.
 *
 * Un test qui parle au mauvais serveur ne se contente pas d'échouer : il rend
 * un verdict FAUX, et on cherche le défaut dans le code mesuré.
 *
 * Le port ne se devine donc pas. Il se lit — ou la suite s'arrête en disant
 * quoi vérifier.
 *
 * ```ts
 * import { runningAppPort } from "nodefony/testing";
 *
 * const res = await fetch(`http://127.0.0.1:${runningAppPort()}/livez`);
 * ```
 *
 * @param root - racine de l'application ; le répertoire courant par défaut,
 *   ce qui convient à une suite lancée depuis la racine du projet.
 * @returns le premier port sur lequel l'application écoute.
 * @throws Quand aucun état d'exécution n'est lisible, ou qu'il n'annonce aucun
 *   port — jamais un repli silencieux.
 */
export function runningAppPort(root: string = process.cwd()): number {
  const state = readRuntimeState(root);
  const port = state?.ports.at(0);
  if (typeof port !== "number") {
    throw new Error(
      `aucune application Nodefony démarrée sous « ${root} » : ` +
        `l'état d'exécution est illisible ou n'annonce aucun port. ` +
        `Vérifie que le décor a bien lancé « nodefony production --detach --wait », ` +
        `et que la suite tourne depuis la racine de l'application. ` +
        `(Un port de repli ferait interroger un serveur ÉTRANGER, et le ` +
        `verdict porterait sur lui.)`,
    );
  }
  return port;
}

/**
 * Dossier d'état de la suite de bout en bout, relatif à la racine de
 * l'application — à poser dans `NF_RUNTIME_STATE_DIR` AVANT tout démarrage.
 *
 * Le serveur de la suite y publie ses ports ; celui du développement garde le
 * sien. C'est ce qui permet de lancer `npm run test:e2e` sans arrêter
 * `nodefony development` : chacun lit l'état du serveur que SON environnement
 * désigne, et la suite n'interroge jamais celui de l'autre — même si le serveur
 * de développement se recharge pendant le run.
 */
export const E2E_RUNTIME_STATE_DIR = "node_modules/.cache/nodefony/e2e";

/**
 * Arrête l'application démarrée sous `root` — et SEULEMENT elle.
 *
 * `nodefony stop` arrête tous les process du projet : appelé en fin de suite,
 * il emportait le serveur de développement lancé depuis le même dossier. Ici
 * l'arrêt vise le pid que l'état d'exécution désigne (celui que
 * `NF_RUNTIME_STATE_DIR` choisit), puis efface cet état.
 *
 * ```ts
 * // tests/e2e.setup.ts
 * export async function teardown() {
 *   await stopRunningApp();
 * }
 * ```
 *
 * @param root - racine de l'application (défaut : le répertoire courant).
 * @param options - arrêt gracieux par défaut (`SIGTERM`, puis `SIGKILL`
 *   après `graceMs`) : un serveur de production ferme ses bases proprement.
 * @returns le verdict ; `already-exited` quand rien n'était publié ou que
 *   le process ne vivait plus.
 */
export async function stopRunningApp(
  root: string = process.cwd(),
  options: ISpareStopOptions = { graceful: true },
): Promise<SpareStopOutcome> {
  const state = readRuntimeState(root);
  const outcome =
    state !== null && state.pid > 0
      ? await stopPidTree(state.pid, options)
      : "already-exited";
  clearRuntimeState(root);
  clearReadinessState(root);
  return outcome;
}

/** Réponse d'une {@link navigate} : ce qu'un navigateur aurait vu AVANT de suivre. */
export interface INavigationResponse {
  /** Statut HTTP (`302` quand la zone conduit à la connexion). */
  status: number;
  /** En-tête `Location`, s'il y en a un — la redirection n'est jamais suivie. */
  location: string | undefined;
  /** Tous les en-têtes de la réponse, tels que reçus. */
  headers: Record<string, string | string[] | undefined>;
}

/**
 * Joue une NAVIGATION de navigateur vers une page : `GET` avec
 * `Accept: text/html` et `Sec-Fetch-Mode: navigate`, sans suivre la redirection.
 *
 * ## Pourquoi pas `fetch()`
 *
 * Le `fetch()` de Node RÉÉCRIT `Sec-Fetch-Mode` en `cors` sur le fil, quelle
 * que soit la valeur passée — c'est ce que la norme Fetch impose à un client
 * programmatique. Le pare-feu lit donc toute requête `fetch()` comme un appel
 * d'API, et une zone à `entryPoint` lui répond `401` : le BON comportement pour
 * un script, mais pas le cas qu'on veut éprouver. Un test écrit avec `fetch()`
 * pour vérifier « l'anonyme est conduit à la connexion » échoue donc sur un
 * code juste. Constaté au banc de découvrabilité : un agent y a dépensé quinze
 * tours, jusqu'à monter un serveur d'écho pour voir l'en-tête réécrit.
 *
 * Cette fonction passe par `node:http`, qui envoie les en-têtes tels quels.
 *
 * @example
 * ```ts
 * import { navigate, runningAppPort } from "nodefony/testing";
 *
 * const base = `http://127.0.0.1:${runningAppPort()}`;
 * const res = await navigate(`${base}/account`);
 * expect(res.status).toBe(302);
 * expect(res.location).toMatch(/\/login\?from=%2Faccount$/u);
 * ```
 *
 * @param url - adresse complète de la page (`http://127.0.0.1:5151/account`).
 * @param headers - en-têtes en plus ou à la place des défauts (`cookie`…).
 * @returns le statut, l'en-tête `Location` et les en-têtes reçus.
 * @throws Quand la connexion échoue (serveur absent, certificat refusé).
 */
export function navigate(
  url: string,
  headers: Record<string, string> = {},
): Promise<INavigationResponse> {
  const target = new URL(url);
  const transport = target.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.request(
      target,
      {
        method: "GET",
        headers: {
          accept: "text/html",
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "document",
          ...headers,
        },
      },
      (res) => {
        res.resume();
        resolve({
          status: res.statusCode ?? 0,
          location: res.headers.location,
          headers: res.headers,
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** Réglages d'un module de test — tous facultatifs. */
export interface ITestModuleOptions {
  /** Nom du module (défaut `"test"`) — n'apparaît que dans les journaux. */
  name?: string;
  /**
   * Racine du module. Doit contenir un `package.json` : `Module` le lit pour
   * se situer. Défaut `process.cwd()`, qui convient à une suite lancée depuis
   * la racine d'une application.
   */
  path?: string;
  /**
   * Options passées au module (`syslog`, `events`…).
   *
   * Rien n'est imposé par défaut : un module de test ne branche aucun
   * transport, donc son journal reste muet sans qu'on ait à l'éteindre.
   */
  options?: DefaultOptionsService;
  /**
   * Conteneur à partager. Deux services construits sur le MÊME module partagent
   * déjà le sien ; ne le passer que pour réutiliser un conteneur préparé
   * (services simulés enregistrés à la main, par exemple).
   */
  container?: Container;
}

/**
 * Un module JETABLE, prêt à porter un service dans un test.
 *
 * ```ts
 * import { createTestModule } from "nodefony/testing";
 * import TaxService from "../nodefony/service/TaxService";
 *
 * const tax = new TaxService(createTestModule());
 * expect(tax.rate()).toBe(0.2);
 * ```
 *
 * Deux services qui doivent se voir prennent le MÊME module : ils partagent
 * alors son conteneur, et `container.get("…")` résout comme à l'exécution.
 *
 * ```ts
 * const app = createTestModule();
 * const tax = new TaxService(app);
 * const invoice = new InvoiceService(app, tax);
 * ```
 *
 * @param settings - réglages facultatifs (cf {@link ITestModuleOptions}).
 * @returns un module utilisable comme argument de constructeur d'un service.
 */
export function createTestModule(settings: ITestModuleOptions = {}): Module {
  const container = settings.container ?? new Container();
  // 🔴 LE cast vit ICI, et nulle part ailleurs. `Module` ne lit que
  // `kernel.container` de son kernel (`Module.ts:125`) ; construire un vrai
  // `Kernel` pour un test coûterait un inventaire des interfaces réseau et un
  // injecteur, sans rien apporter. L'encapsuler est tout l'intérêt de cette
  // porte : sans elle, c'est l'UTILISATEUR qui écrit ce cast dans son test —
  // et il l'écrit sans savoir que seul `container` est lu.
  const kernel = { container } as unknown as Kernel;
  return new Module(
    settings.name ?? "test",
    kernel,
    settings.path ?? process.cwd(),
    settings.options ?? {},
  );
}

/** Réglages d'un exemplaire JETABLE — le port est le seul obligatoire. */
export interface ISpareAppOptions {
  /**
   * Port HTTP de l'exemplaire — **imposé ou attribué, jamais deviné**.
   *
   * L'exemplaire déjà démarré par le décor tient le port de l'application ;
   * celui-ci doit en prendre un autre, et la sonde doit savoir à qui elle
   * parle. Un port découvert après coup ferait retomber le test sur le premier
   * serveur venu, exactement ce que {@link runningAppPort} refuse de faire.
   *
   * `0` (recommandé) : le noyau attribue un port libre, et le port se LIT dans
   * l'état que CET exemplaire publie — reconnu à son pid, jamais celui de la
   * suite. Aucune course possible. Un port tiré d'avance (`listen(0)` puis
   * `close`) peut être repris par un autre avant le démarrage, et deux tirages
   * successifs peuvent rendre le MÊME numéro : l'exemplaire mourait alors sur
   * son propre port HTTP au moment d'ouvrir le HTTPS.
   *
   * Un port imposé et déjà pris fait glisser l'exemplaire de développement au
   * suivant : le port RENDU est alors celui qu'il sert, lu dans l'état qu'il
   * publie — jamais celui qu'on a demandé.
   */
  port: number;
  /** Port HTTPS, quand la configuration en ouvre un — même raison, `0` compris. */
  httpsPort?: number;
  /** Variables ajoutées à l'environnement de l'exemplaire. */
  env?: NodeJS.ProcessEnv;
  /** Racine de l'application ; le répertoire courant par défaut. */
  root?: string;
  /** Délai maximal d'attente de la première réponse, en ms (défaut 60 000). */
  timeoutMs?: number;
  /**
   * Mode de démarrage (défaut `"production"`).
   *
   * `"development"` sert à éprouver un module `policy: "dev"` — la démo,
   * un outil de développement —, que la production RETIRE : le décor e2e de
   * l'application, démarré en production, ne le charge pas. L'exemplaire part
   * sans superviseur (`--no-watch`) : un seul processus, aucune relance sur
   * une modification de fichier pendant que le test lui parle.
   */
  command?: "production" | "development";
}

/** Un exemplaire jetable, démarré et joignable. */
export interface ISpareApp {
  /** Port HTTP sur lequel il répond — celui demandé, ou celui que le noyau a attribué (`port: 0`). */
  port: number;
  /** Tout ce qu'il a écrit sur ses deux flux jusqu'ici. */
  output(): string;
  /**
   * L'arrête et REND à l'application son état d'exécution.
   *
   * N'arrête QUE cet exemplaire — jamais `nodefony stop`, qui arrête TOUS
   * les process du projet, serveur de développement compris. Pour que ses
   * crochets de sortie tournent (profil `--cpu-prof` écrit), passer
   * `{ graceful: true }` : `SIGTERM`, puis `SIGKILL` après le délai de grâce.
   *
   * @param options - arrêt gracieux ou non (défaut : `SIGKILL` d'emblée).
   * @returns comment il s'est arrêté — `graceful` seulement s'il est sorti
   * de lui-même ; Windows, sans arrêt gracieux d'arbre, rend `forced`.
   */
  stop(options?: ISpareStopOptions): Promise<SpareStopOutcome>;
}

/**
 * Démarre un exemplaire JETABLE de l'application, dans un état choisi.
 *
 * ## À quoi ça sert
 *
 * Certaines choses ne s'observent que sur un processus qui démarre dans un état
 * précis : un schéma en retard qui retient la mise en service (`/readyz` rend
 * 503), une dépendance absente, un refus de démarrage. Le décor de la suite,
 * lui, a démarré l'application dans l'état NORMAL — et c'est ce qu'on veut : les
 * autres cas mesurent le fonctionnement.
 *
 * ## 🔴 Ce qu'il faut savoir, et qui ne se voit pas
 *
 * Un exemplaire Nodefony **publie ses ports** dans l'état d'exécution du projet
 * (`node_modules/.cache/nodefony/`), et cet état est un fichier UNIQUE par
 * racine d'application. Un second exemplaire lancé depuis le même dossier
 * l'écrase donc, et {@link runningAppPort} — que tous les autres cas
 * utilisent — se met à désigner le jetable, puis à lever une fois qu'il est
 * mort. Le défaut n'apparaît pas dans le cas qui l'a créé : il tombe sur le
 * SUIVANT, et accuse une route qui n'a rien fait.
 *
 * `stop()` restaure donc l'état d'exécution tel qu'il était avant le démarrage.
 * C'est la raison d'être de cette fonction, bien plus que le `spawn` qu'elle
 * fait à votre place.
 *
 * ```ts
 * const jetable = await startSpareApp({
 *   port: 0,
 *   env: { NODE_ENV: "production", NF_DATABASE_URL: "sqlite:/tmp/vierge.db" },
 * });
 * try {
 *   const res = await fetch(`http://127.0.0.1:${jetable.port}/readyz`);
 *   assert.equal(res.status, 503);
 * } finally {
 *   await jetable.stop();
 * }
 * ```
 *
 * @param options - port imposé, environnement, racine.
 * @returns l'exemplaire, une fois qu'il répond.
 * @throws Si le processus meurt avant de répondre, ou si le délai expire — avec
 * ce qu'il a écrit, parce que c'est là que se trouve la cause.
 */
export async function startSpareApp(
  options: ISpareAppOptions,
): Promise<ISpareApp> {
  const root = options.root ?? process.cwd();
  const timeoutMs = options.timeoutMs ?? 60_000;
  // L'état d'exécution est relevé AVANT le spawn : c'est la seule photo fidèle.
  const state = readStateFiles(root);

  const args =
    options.command === "development"
      ? ["development", "--no-watch"]
      : ["production"];
  const child = spawn(process.execPath, [nodefonyBin(), ...args], {
    cwd: root,
    // Chef de son groupe : c'est ce qui permet d'emporter l'arbre à l'arrêt.
    // Sous Windows, où les groupes n'existent pas, `signalProcessGroup` passe
    // par le programme de kill d'arbre — la règle a UNE implémentation.
    detached: spawnsAsGroupLeader(),
    env: {
      ...process.env,
      NF_PORT: String(options.port),
      ...(options.httpsPort === undefined
        ? {}
        : { NF_PORT_HTTPS: String(options.httpsPort) }),
      ...options.env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  child.stdout.on("data", (c: Buffer) => (output += c.toString()));
  child.stderr.on("data", (c: Buffer) => (output += c.toString()));
  // Posé par le callback `exit` : `as` empêche le compilateur de le figer à `null`.
  let exitCode = null as number | null;
  child.on("exit", (code: number | null) => (exitCode = code ?? -1));

  const stop = async (
    stopOptions?: ISpareStopOptions,
  ): Promise<SpareStopOutcome> => {
    // Déjà sorti (crash) : `stopChildTree` le constate sans attendre un
    // `exit` PASSÉ — l'état d'exécution est restauré dans tous les cas.
    const outcome = await stopChildTree(child, stopOptions);
    restoreStateFiles(state);
    return outcome;
  };

  const deadline = Date.now() + timeoutMs;
  // Le port qu'il SERT, lu dans l'état qu'il publie — attribué (`0`) ou
  // glissé parce que le port demandé était pris : voir {@link servedPort}.
  let port = options.port;
  for (;;) {
    port = servedPort(
      port,
      readRuntimeState(root, { purgeStale: false }),
      child.pid,
    );
    if (exitCode !== null) {
      restoreStateFiles(state);
      throw new Error(
        `l'exemplaire jetable est mort avant de répondre (code ${String(exitCode)}) :\n${output.slice(-2000)}`,
      );
    }
    // `/livez` et non `/readyz` : on attend qu'il SERVE, pas qu'il soit prêt —
    // un exemplaire dont la mise en service est retenue répond quand même.
    const alive =
      port !== 0 &&
      (await fetch(`http://127.0.0.1:${port}/livez`)
        .then((r) => r.ok)
        .catch(() => false));
    if (alive) {
      break;
    }
    if (Date.now() > deadline) {
      await stop();
      throw new Error(
        `l'exemplaire jetable n'a pas répondu sur le port ${port === 0 ? "(pas encore publié)" : port} en ${timeoutMs} ms :\n${output.slice(-2000)}`,
      );
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  return { port, output: () => output, stop: stop };
}

/** Contenu brut des fichiers d'état, ou `null` quand le fichier n'existe pas. */
type StateFiles = ReadonlyArray<{ file: string; content: string | null }>;

/** Relève les fichiers d'état qu'un exemplaire écrase en démarrant. */
function readStateFiles(root: string): StateFiles {
  return [runtimeStateFile(root), readinessStateFile(root)].map((file) => {
    try {
      return { file, content: readFileSync(file, "utf8") };
    } catch {
      return { file, content: null };
    }
  });
}

/** Rend les fichiers d'état à ce qu'ils étaient — y compris leur absence. */
function restoreStateFiles(state: StateFiles): void {
  for (const { file, content } of state) {
    try {
      if (content === null) {
        rmSync(file, { force: true });
      } else {
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, content, "utf8");
      }
    } catch {
      /* best-effort : ne jamais faire échouer un arrêt sur un ménage */
    }
  }
}
