/**
 * `@nodefony/framework/testing` — **harnais de test HTTP d'une application**.
 *
 * Éprouver une action de contrôleur HTTP exigeait jusqu'ici un serveur démarré
 * et un port ouvert. Ce harnais démarre le NOYAU de l'application dans le
 * process du test — sans écouter le moindre port — et lui fait servir des
 * requêtes HTTP/1.1 RÉELLES : le client et le serveur sont ceux de `node:http`,
 * reliés par une paire de flux en mémoire (`duplexPair`). La requête traverse
 * donc le vrai pipeline — pare-feu, résolveur, décorateurs (`@IsGranted`,
 * `@Body`…), rendu — et la réponse est celle que verrait un navigateur :
 * `HEAD` sans corps, `Content-Length`, plages d'octets, en-têtes de sécurité.
 *
 * ```ts
 * import { createHttpHarness, type IHttpHarness } from "@nodefony/framework/testing";
 *
 * let app: IHttpHarness;
 * beforeAll(async () => {
 *   app = await createHttpHarness();
 * });
 * afterAll(() => app.close());
 *
 * it("liste les articles", async () => {
 *   const res = await app.request("GET", "/api/items");
 *   expect(res.status).toBe(200);
 *   expect(res.json()).toEqual([]);
 * });
 * ```
 *
 * Le noyau charge le BUILD de l'application (`dist/`), comme le serveur :
 * `npm run build` avant les tests. Un `dist` absent ou plus ancien que les
 * sources est refusé à la création du harnais, en le disant.
 *
 * Ce que le harnais ne fait PAS (v1) : HTTP/2, WebSocket (le temps réel a le
 * sien, `@nodefony/realtime/testing`), jar de cookies général (`set-cookie` est
 * rendu brut ; `signIn` et `csrfHeaders` rendent les en-têtes d'une session),
 * délais d'inactivité (la socket en mémoire n'arme aucun minuteur).
 *
 * @packageDocumentation
 */
import http from "node:http";
import { fileURLToPath } from "node:url";
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from "node:http";
import { duplexPair } from "node:stream";
import {
  AUTH_LOGIN_PATH,
  AUTH_ME_PATH,
  Kernel,
  CONSOLE_DATA_RUN_PROFILE,
  CONSOLE_RUN_PROFILE,
  checkFreshness,
  findProjectRoot,
  replayHeaders,
} from "nodefony";
import { HttpKernel } from "@nodefony/http";
import { alignRootWithLoader } from "./loaderRoot.js";

/** Adresse que le pipeline lit pour le client : celle d'un appel local. */
const LOOPBACK = "127.0.0.1";

/** Décodeur partagé du corps des réponses (UTF-8, sans état entre appels). */
const UTF8 = new TextDecoder();

/** Écart au décor par défaut du harnais. */
export interface IHttpHarnessOptions {
  /**
   * Ouvrir les connexions de l'application — base de données, cache,
   * courtier (défaut `true`), comme le ferait le serveur. À `false`, rien
   * ne se connecte et les stockages du framework (sessions, jetons, audit)
   * restent en mémoire le temps du test : le profil d'une action qui ne lit
   * aucune donnée, sans toucher à la base de l'application.
   */
  readonly externalServices?: boolean;
  /**
   * Racine de l'application à démarrer. Par défaut, le premier dossier qui
   * porte `nodefony.config.ts` en remontant depuis le répertoire courant :
   * un test rangé dans un module (`modules/<nom>/tests/`) démarre ainsi
   * l'application qui le charge. Le répertoire courant y est placé le temps du
   * harnais, puis rendu par `close()`.
   */
  readonly root?: string;
  /**
   * Variables d'environnement posées AVANT le démarrage, et rendues à leur
   * valeur d'avant par `close()`. Elles priment sur le `.env` de
   * l'application (le shell gagne toujours) : c'est le décor d'un démarrage de
   * production — `NF_ADMIN_PASSWORD` pour semer le compte d'administration,
   * un secret exigé par `env.ts` qu'un clone n'a pas.
   */
  readonly env?: Readonly<Record<string, string>>;
}

/** Ce qu'une requête porte en plus de sa méthode et de son chemin. */
export interface IHttpHarnessRequestInit {
  /** En-têtes de la requête. `host` vaut `localhost` s'il n'est pas donné. */
  readonly headers?: OutgoingHttpHeaders;
  /** Corps de la requête ; sa longueur part en `Content-Length`. */
  readonly body?: string | Uint8Array;
}

/** Réponse reçue par le client, entière. */
export interface IHttpHarnessResponse {
  /** Code de statut HTTP. */
  readonly status: number;
  /** Message de statut (`OK`, `Not Found`…). */
  readonly statusText: string;
  /** En-têtes reçus, noms en minuscules (forme `node:http`). */
  readonly headers: IncomingHttpHeaders;
  /** Corps reçu, octet pour octet — vide pour un `HEAD`. */
  readonly body: Uint8Array;
  /** Le corps décodé en UTF-8. */
  text(): string;
  /**
   * Le corps lu comme du JSON.
   *
   * @throws Si le corps n'est pas du JSON — le message cite le début du corps.
   */
  json(): unknown;
}

/** L'application démarrée en processus, prête à servir des requêtes. */
export interface IHttpHarness {
  /** Le noyau de l'application — pour lire un service ou la configuration. */
  readonly kernel: Kernel;
  /**
   * Envoie une requête à l'application et attend sa réponse entière.
   *
   * @param method - méthode HTTP (`GET`, `POST`, `HEAD`…).
   * @param url - chemin et requête (`/api/items?page=2`).
   * @param init - en-têtes et corps.
   * @returns la réponse, corps compris.
   */
  request(
    method: string,
    url: string,
    init?: IHttpHarnessRequestInit,
  ): Promise<IHttpHarnessResponse>;
  /**
   * Sème le jeton anti-CSRF (`GET` de la route d'identité de
   * `@nodefony/security`) et rend les en-têtes à rejouer : `cookie` et
   * `x-csrf-token`. Sans argument : un ANONYME qui porte le jeton — de quoi
   * prouver qu'un refus vient de l'identité, pas de la défense anti-CSRF.
   *
   * @param cookie - en-tête `cookie` d'une session déjà ouverte.
   * @returns les en-têtes à rejouer sur chaque requête.
   * @throws Si la route d'identité ne rend pas 200 (`@nodefony/security` absent).
   */
  csrfHeaders(cookie?: string): Promise<Record<string, string>>;
  /**
   * Ouvre une session par mot de passe, comme un client, et rend les en-têtes
   * à rejouer — cookie de session ET jeton anti-CSRF.
   *
   * En production le mot de passe reçu en clair est refusé (403) : la socket du
   * harnais n'a pas de TLS. Le décor le pose, et l'écrit :
   * `env: { NF__SECURITY__ALLOWINSECURECREDENTIALS: "true" }`.
   *
   * @param username - identifiant du compte.
   * @param password - son mot de passe.
   * @returns les en-têtes de la session.
   * @throws Si la connexion ne rend pas 200 — le message porte la réponse : c'est
   *   le décor qui est en cause, pas la route que le test mesure.
   */
  signIn(username: string, password: string): Promise<Record<string, string>>;
  /**
   * Arrête l'application — le même arrêt que celui d'un serveur (connexions
   * fermées, services nettoyés) — sans terminer le process du test — puis rend
   * le répertoire courant et l'environnement d'avant.
   */
  close(): Promise<void>;
}

/**
 * Un harnais existe déjà dans ce process : le noyau est un singleton
 * (`Nodefony.getKernel()`) et la table des routes est partagée — un second
 * noyau y inscrirait ses routes par-dessus les premières.
 */
let harnessCreated = false;

/**
 * Complète la socket en mémoire de ce que le pipeline lit sur une socket TCP :
 * l'adresse du client (journal, limitation de débit, `X-Forwarded-For`), et
 * les réglages de délai et de tampon, sans effet ici.
 */
function asLoopbackSocket<S extends object>(side: S) {
  return Object.assign(side, {
    remoteAddress: LOOPBACK,
    remotePort: 0,
    remoteFamily: "IPv4",
    localAddress: LOOPBACK,
    localPort: 0,
    timeout: 0,
    setTimeout(ms: number) {
      this.timeout = ms;
      return this;
    },
    setNoDelay() {
      return this;
    },
    setKeepAlive() {
      return this;
    },
  });
}

/**
 * Démarre l'application du dossier courant dans le process du test et rend de
 * quoi lui envoyer des requêtes, sans ouvrir aucun port.
 *
 * Le noyau démarre jusqu'à `onPostReady`, comme un serveur, avec le profil
 * d'une commande console : aucun port, et les connexions de l'application
 * selon `externalServices`. Le mode du moteur suit `NODE_ENV` comme pour
 * toute commande — sous un lanceur de tests (`NODE_ENV=test`), c'est celui de
 * la production : les modules `policy: "dev"` ne sont pas chargés.
 *
 * Un harnais par process : le créer dans un `beforeAll`, le partager entre les
 * cas du fichier, le fermer dans un `afterAll`. Le lanceur isole chaque
 * fichier de test dans son process.
 *
 * @param options - écarts au décor par défaut.
 * @returns le harnais, application démarrée.
 * @throws Si un harnais a déjà été créé dans ce process, si l'application ne
 *   démarre pas (l'erreur du démarrage, inchangée), ou si elle ne charge pas
 *   `@nodefony/http`.
 */
export async function createHttpHarness(
  options: IHttpHarnessOptions = {},
): Promise<IHttpHarness> {
  // Le noyau charge le BUILD de l'application, pas ses sources : un `dist`
  // absent ou plus ancien qu'une source ferait servir l'ancien code — une route
  // neuve répondrait 404 et le test accuserait le contrôleur. La règle est
  // celle de `doctor`, jamais une copie.
  const found = options.root ?? findProjectRoot(process.cwd());
  if (found === null) {
    throw new Error(
      `createHttpHarness : aucune application Nodefony ici (nodefony.config.ts introuvable en remontant depuis ${process.cwd()}) — passer { root }.`,
    );
  }
  // La racine s'écrit comme le chemin d'où vient le framework : sinon le noyau
  // importe le build de l'application sous une autre URL (nom court 8.3 de
  // Windows), qui charge une seconde copie de `nodefony`.
  const root = alignRootWithLoader(found, fileURLToPath(import.meta.url));
  const unbuilt = checkFreshness(root).findings.find(
    (finding) =>
      finding.kind === "dist-missing" || finding.kind === "dist-stale",
  );
  if (unbuilt !== undefined) {
    throw new Error(`createHttpHarness : ${unbuilt.message}`);
  }

  if (harnessCreated) {
    throw new Error(
      "createHttpHarness : un harnais existe déjà dans ce process — le créer UNE fois par fichier de test (beforeAll) et le partager entre les cas.",
    );
  }
  harnessCreated = true;

  // Le noyau lit sa racine dans le répertoire courant (`Kernel.path`, `tmp/`,
  // manifeste) : on l'y place, et `close()` le rend.
  const previousCwd = process.cwd();
  process.chdir(root);
  // L'environnement d'avant, rendu à la fermeture : `undefined` = absente.
  const previousEnv = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(options.env ?? {})) {
    previousEnv.set(name, process.env[name]);
    process.env[name] = value;
  }
  const restore = (): void => {
    process.chdir(previousCwd);
    for (const [name, value] of previousEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };

  const kernel = new Kernel("production", null);
  // Le process est celui du lanceur de tests : l'arrêt du noyau ne doit pas
  // le terminer.
  kernel.ownsProcess = false;
  kernel.runProfile = {
    ...(options.externalServices === false
      ? CONSOLE_RUN_PROFILE
      : CONSOLE_DATA_RUN_PROFILE),
  };
  try {
    await kernel.start();
  } catch (cause) {
    restore();
    throw cause;
  }

  const httpKernel = kernel.get<unknown>("HttpKernel");
  if (!(httpKernel instanceof HttpKernel)) {
    await kernel.terminate(0);
    restore();
    throw new Error(
      "createHttpHarness : l'application ne charge pas @nodefony/http — aucun pipeline HTTP à éprouver.",
    );
  }

  // Le serveur des vrais serveurs, jamais mis en écoute : il ne reçoit que les
  // connexions qu'on lui remet.
  const server = http.createServer();
  server.on("request", (request, response) => {
    void httpKernel.onHttpRequest(request, response, "http");
  });

  const request = (
    method: string,
    url: string,
    init: IHttpHarnessRequestInit = {},
  ): Promise<IHttpHarnessResponse> =>
    new Promise((resolve, reject) => {
      const [clientSide, serverSide] = duplexPair();
      server.emit("connection", asLoopbackSocket(serverSide));
      const req = http.request(
        {
          method,
          path: url,
          headers: { host: "localhost", ...init.headers },
          createConnection: () => clientSide,
        },
        (res) => {
          const chunks: Uint8Array[] = [];
          let size = 0;
          res.on("data", (chunk: Uint8Array) => {
            chunks.push(chunk);
            size += chunk.byteLength;
          });
          res.on("error", reject);
          res.on("end", () => {
            const body = new Uint8Array(size);
            let offset = 0;
            for (const chunk of chunks) {
              body.set(chunk, offset);
              offset += chunk.byteLength;
            }
            resolve(toResponse(res, body));
          });
        },
      );
      req.on("error", reject);
      if (init.body === undefined) req.end();
      else req.end(init.body);
    });

  const setCookieOf = (res: IHttpHarnessResponse): string[] =>
    res.headers["set-cookie"] ?? [];

  const csrfHeaders = async (cookie = ""): Promise<Record<string, string>> => {
    const res = await request(
      "GET",
      AUTH_ME_PATH,
      cookie ? { headers: { cookie } } : {},
    );
    if (res.status !== 200) {
      throw new Error(
        `createHttpHarness : ${AUTH_ME_PATH} a rendu ${res.status} — l'application sert-elle @nodefony/security ?`,
      );
    }
    return replayHeaders(cookie, setCookieOf(res));
  };

  return {
    kernel,
    request,
    csrfHeaders,
    async signIn(username, password): Promise<Record<string, string>> {
      const res = await request("POST", AUTH_LOGIN_PATH, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      if (res.status !== 200) {
        throw new Error(
          `createHttpHarness : connexion « ${username} » refusée (${res.status}) — ${res.text().slice(0, 300)}`,
        );
      }
      return csrfHeaders(replayHeaders("", setCookieOf(res)).cookie ?? "");
    },
    async close(): Promise<void> {
      server.removeAllListeners("request");
      await kernel.terminate(0);
      restore();
    },
  };
}

/** La réponse reçue, sous la forme rendue au test. */
function toResponse(
  res: http.IncomingMessage,
  body: Uint8Array,
): IHttpHarnessResponse {
  return {
    status: res.statusCode ?? 0,
    statusText: res.statusMessage ?? "",
    headers: res.headers,
    body,
    text(): string {
      return UTF8.decode(body);
    },
    json(): unknown {
      const text = UTF8.decode(body);
      try {
        const value: unknown = JSON.parse(text);
        return value;
      } catch {
        throw new Error(
          `createHttpHarness : corps non JSON (${String(res.statusCode)}) — ${text.slice(0, 120)}`,
        );
      }
    },
  };
}
