import { expect } from "vitest";
import https from "node:https";
import http2 from "node:http2";
import WebSocket from "ws";
import {
  snapshotUploadDirs,
  purgeUploadResidue,
  type UploadSnapshot,
} from "../helpers/uploadResidue.js";
import { drainTo } from "../helpers/scopeDrain.js";
import { type IRetentionPlan } from "../helpers/heapSlope.js";
import {
  EXTERNAL_THRESHOLDS,
  THRESHOLDS,
  retention,
  serverMemory,
  setSyslogRing,
} from "../helpers/retention.js";
import { waitForPortHeadroom } from "../helpers/tcpPressure.js";

const BASE = { hostname: "localhost", port: 5152, rejectUnauthorized: false };
const WSS = "wss://localhost:5152";
const wsOpts = { rejectUnauthorized: false };

// Le test « 200 multipart uploads » dépose des `<uuid>.txt` dans le dossier
// d'upload du serveur. Le garde (dossiers visés + compte supprimé) vit dans
// `helpers/uploadResidue.ts` — une seule implémentation, cf upload.test.ts.

type MemStats = {
  rss: number;
  heapTotal: number;
  heapUsed: number;
  external: number;
};

function get(path: string): Promise<MemStats | Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const req = https.request({ ...BASE, path, method: "GET" }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString()));
        } catch {
          resolve({});
        }
      });
    });
    req.on("error", reject);
    req.end();
  });
}

async function liveScopes(): Promise<number> {
  const r = (await get("/nodefony/test/als-test/scopes")) as Record<
    string,
    unknown
  >;
  return r.requestScopes as number;
}

const REQUEST_SCOPE = "/nodefony/test/request-scope";

/**
 * Services `request` de la sonde (#485) encore vivants — et les scopes qui les
 * portaient —, après GC forcé. Compte exact, par `FinalizationRegistry`, depuis
 * la marque `/request-scope/instances/mark`.
 */
async function liveProbes(): Promise<{ alive: number; scopesAlive: number }> {
  const r = (await get(`${REQUEST_SCOPE}/instances`)) as Record<
    string,
    unknown
  >;
  return { alive: r.alive as number, scopesAlive: r.scopesAlive as number };
}

async function liveContexts(): Promise<number> {
  const r = (await get("/nodefony/test/als-test/contexts")) as Record<
    string,
    unknown
  >;
  return r.alive as number;
}

function openCloseWs(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, wsOpts);
    ws.once("open", () => ws.close());
    ws.once("close", () => resolve());
    ws.once("error", reject);
  });
}

// ── helpers ──────────────────────────────────────────────────────────────────

/** Chemin qu'aucune route ne sert : 404 SANS lecture du corps (#695, critère 51). */
const UNROUTED = "/nodefony/test/memory/unrouted";

/**
 * POST de `size` octets vers {@link UNROUTED}, en HTTP/1.1. Au plus 256 Kio :
 * Node vide le corps et garde la connexion ; au-delà : `connection: close` et
 * fermeture attardée (`HttpResponse.closeUnfinishedRequest`). Le client écrit
 * tout avant de lire — sans l'attente, il prendrait `EPIPE` et le scénario
 * rougirait.
 */
function postUnrouted(size: number): Promise<void> {
  const body = Buffer.alloc(size, 0x78);
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        ...BASE,
        path: UNROUTED,
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": body.length,
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => {
          if (res.statusCode === 404) resolve();
          else reject(new Error(`404 attendu, reçu ${res.statusCode}`));
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

/**
 * Octets en mémoire servis par plages (`renderBytes`, #1146) : tour à tour la
 * représentation entière (200), une tranche (206) et un refus (416). Le statut
 * est VÉRIFIÉ — une boucle qui ne recevrait que des 404 mesurerait le routeur.
 */
const BYTE_RANGES = [undefined, "bytes=100-199", "bytes=-10", "bytes=5000-"];
const BYTE_STATUSES = [200, 206, 206, 416];
function byteRange(i: number): Promise<void> {
  const k = i % BYTE_RANGES.length;
  const range = BYTE_RANGES[k];
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        ...BASE,
        path: "/nodefony/test/bytes",
        method: "GET",
        headers: range === undefined ? {} : { range },
      },
      (res) => {
        res.resume();
        res.on("end", () =>
          res.statusCode === BYTE_STATUSES[k]
            ? resolve()
            : reject(
                new Error(
                  `renderBytes : ${res.statusCode} pour ${range ?? "sans Range"}`,
                ),
              ),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** Un upload multipart minimal (1 petit fichier) — pour le test de fuite. */
function uploadSmall(): Promise<void> {
  const boundary = "----nfMemBoundary";
  const body = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="m.txt"\r\nContent-Type: text/plain\r\n\r\nx\r\n--${boundary}--\r\n`,
  );
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        ...BASE,
        path: "/nodefony/test/html/upload",
        method: "POST",
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "Content-Length": body.length,
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve());
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

/**
 * Un GET RELAYÉ vers Vite par le proxy inverse (#528). Rejette si la réponse
 * n'a pas traversé le relais (pas de `Via`) : sans Vite, la requête suivrait
 * le routage et la boucle mesurerait un 404, en se croyant sur le proxy.
 */
function relayedGet(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = https.request({ ...BASE, path, method: "GET" }, (res) => {
      res.resume();
      res.on("end", () => {
        if (res.statusCode === 200 && res.headers.via) resolve();
        else
          reject(
            new Error(
              `${path} non relayé (HTTP ${res.statusCode}, via=${res.headers.via}) ` +
                "— Vite ne tourne pas, ou le montage /_vite/ est absent",
            ),
          );
      });
    });
    req.on("error", reject);
    req.end();
  });
}

const VITE = "/_vite/default";
let hmrToken: Promise<string> | null = null;

/** Jeton du socket HMR, lu UNE fois dans le client Vite (222 Ko). */
function viteHmrToken(): Promise<string> {
  hmrToken ??= new Promise((resolve, reject) => {
    https
      .get({ ...BASE, path: `${VITE}/@vite/client` }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const token = /const wsToken = "([^"]+)"/.exec(
            Buffer.concat(chunks).toString(),
          )?.[1];
          if (token) resolve(token);
          else reject(new Error("jeton HMR introuvable dans @vite/client"));
        });
      })
      .on("error", reject);
  });
  return hmrToken;
}

/** Socket HMR relayée : ouverte, premier message de Vite reçu, fermée. */
async function relayedHmr(): Promise<void> {
  const token = await viteHmrToken();
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(`${WSS}${VITE}/?token=${token}`, "vite-hmr", {
      ...wsOpts,
      origin: "https://localhost:5152",
    });
    ws.once("message", () => ws.close());
    ws.once("close", () => resolve());
    ws.once("error", reject);
    ws.once("unexpected-response", (_q, r) =>
      reject(new Error(`socket HMR non relayée (HTTP ${r.statusCode})`)),
    );
  });
}

// ── assertions ───────────────────────────────────────────────────────────────

/**
 * Asserte que la boucle n'a laissé AUCUN scope `request` ouvert — et PUBLIE le
 * relevé.
 *
 * Le tas ne voit pas une petite fuite de scopes ; le registre du conteneur, si
 * — chaque scope jamais libéré y reste compté. Le témoin `base >= 1` garantit
 * qu'on lit un vrai relevé : la sonde compte au moins le scope de sa propre
 * requête (une introspection cassée rendrait `-1` des deux côtés, et un écart
 * nul).
 */
const scopesDrained = async (quoi: string, base: number): Promise<void> => {
  expect(
    base,
    "témoin : la sonde voit au moins le scope de sa propre requête",
  ).to.be.at.least(1);
  const delta = await drainTo(liveScopes, base, 1);
  console.log(
    `[scopes] ${quoi} : ${delta} scope(s) résiduel(s) après drainage`,
  );
  expect(
    delta,
    `${quoi} : ${delta} scope(s) « request » de plus qu'avant la boucle — ` +
      "soit une fuite (un scope jamais refermé), soit un client EXTERNE " +
      "(navigateur, client MCP) qui s'est connecté pendant le run : " +
      "`lsof -nP -iTCP:5152 -sTCP:ESTABLISHED` les nomme.",
  ).to.be.at.most(0);
};

/**
 * Asserte qu'aucun contexte HTTP né depuis la marque (`/als-test/contexts/mark`)
 * n'est encore VIVANT — compte exact, par `FinalizationRegistry`.
 *
 * Voit ce que ni le registre des scopes ni le tas ne voient : UN contexte
 * retenu ailleurs (tableau, fermeture, cache) alors que son scope a bien été
 * refermé — un épinglé sur mille pèse 15 o par requête, invisible à la pente.
 * Seul le contexte de la sonde elle-même doit rester : d'où la base 1, qui
 * sert aussi de témoin — un traceur désarmé rendrait 0, donc un écart de −1.
 */
const contextsReleased = async (quoi: string): Promise<void> => {
  const delta = await drainTo(liveContexts, 1, 1);
  expect(
    delta,
    "témoin : le traceur est armé et voit le contexte de sa propre requête",
  ).to.be.at.least(0);
  console.log(`[contexts] ${quoi} : ${delta} contexte(s) encore vivant(s)`);
  // Détail relevé SEULEMENT sur un rouge — ce qu'un flake CI doit dire de
  // lui-même : `created` au-delà de la boucle = client extérieur ; plus d'un
  // socket côté client = un socket inactif qui garde son dernier contexte ;
  // `settled: false` = passe de nettoyage du GC non vue (relevé douteux).
  const detail = delta > 0 ? await contextsDetail() : "";
  expect(
    delta,
    `${quoi} : ${delta} contexte(s) HTTP de la boucle jamais réclamé(s) par ` +
      "le ramasse-miettes — soit une référence les retient après la réponse, " +
      "soit un client EXTERNE a requêté pendant le run (le traceur compte " +
      "TOUS les contextes nés depuis la marque : un client MCP qui sonde " +
      "`/nodefony/mcp` chaque seconde suffit, avec un compte qui varie d'un " +
      "run à l'autre). `lsof -nP -iTCP:5151 -sTCP:ESTABLISHED` et " +
      "`lsof -nP -iTCP:5152 -sTCP:ESTABLISHED` les nomment." +
      detail,
  ).to.be.at.most(0);
};

/** Relevé brut de la sonde + sockets du client, pour le message d'un rouge. */
async function contextsDetail(): Promise<string> {
  const r = await get("/nodefony/test/als-test/contexts");
  const count = (pool: NodeJS.ReadOnlyDict<unknown[]>): number =>
    Object.values(pool).reduce((n, list) => n + (list?.length ?? 0), 0);
  const agent = https.globalAgent;
  return (
    ` — sonde ${JSON.stringify(r)} · sockets client : ` +
    `${count(agent.sockets)} actif(s), ${count(agent.freeSockets)} libre(s)`
  );
}

/**
 * Asserte que les services `request` nés depuis la marque, ET les scopes qui
 * les portaient, ont été réclamés par le ramasse-miettes.
 *
 * Le registre des scopes dit qu'un scope a été REFERMÉ ; seul ce compte dit
 * qu'il a été LIBÉRÉ, avec ses services — un service retenu par une fermeture
 * épinglerait son scope entier. Base 1 : la sonde elle-même passe par un
 * contrôleur qui résout le service ; elle sert aussi de témoin (un traceur
 * muet rendrait 0, donc un écart de −1).
 */
const probesReleased = async (quoi: string): Promise<void> => {
  // Les deux comptes drainent ENSEMBLE : relus par une requête à part, celui
  // des scopes pourrait encore voir le scope de la lecture précédente.
  let last = { alive: 0, scopesAlive: 0 };
  await drainTo(
    async () => {
      last = await liveProbes();
      return Math.max(last.alive, last.scopesAlive);
    },
    1,
    1,
  );
  const delta = last.alive - 1;
  const scopes = last.scopesAlive - 1;
  expect(
    delta,
    "témoin : le traceur voit le service de sa propre requête",
  ).to.be.at.least(0);
  console.log(
    `[request-scope] ${quoi} : ${delta} service(s) et ${scopes} scope(s) encore vivant(s)`,
  );
  expect(
    delta,
    `${quoi} : ${delta} service(s) « request » jamais réclamé(s) — une ` +
      "référence les retient après la fermeture de leur scope.",
  ).to.be.at.most(0);
  expect(
    scopes,
    `${quoi} : ${scopes} scope(s) refermé(s) mais jamais réclamé(s).`,
  ).to.be.at.most(0);
};

/**
 * Un flux SSE lu jusqu'à sa fin (fermé par le serveur), ou abandonné par le
 * client dès son premier octet — HTTP/1.1 sur TLS, comme les autres boucles.
 */
function sseStream(path: string, leave: boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        ...BASE,
        path,
        method: "GET",
        headers: { Accept: "text/event-stream" },
      },
      (res) => {
        if (leave) res.once("data", () => req.destroy());
        else res.resume();
        res.once("end", () => resolve());
        res.once("close", () => resolve());
      },
    );
    req.once("error", (e) => (leave ? resolve() : reject(e)));
    req.end();
  });
}

// ── actions ──────────────────────────────────────────────────────────────────

const MIXED_ROUTES = [
  "/nodefony/test/index",
  "/nodefony/test/context",
  "/nodefony/test/rest/session",
];

/** Une itération par scénario — partagées par l'échauffement et les mesures. */
// HTTP/2 en clair (servers.h2c) — le port d'un proxy inverse. `https.request`
// parle HTTP/1.1, même sur 5152 : sans ces scénarios, aucun chemin HTTP/2 du
// pipeline n'est mesuré.
const H2C = "http://localhost:5153";

/** Un GET h2c sur une session ouverte ; résout à la fin du flux. */
function h2cGet(
  session: http2.ClientHttp2Session,
  path: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const stream = session.request({ ":path": path });
    stream.on("error", reject);
    stream.on("end", () => resolve());
    stream.resume();
    stream.end();
  });
}

/** Session NEUVE par requête, fermée et attendue : son suivi par le drain se libère. */
async function h2cSessionGet(path: string): Promise<void> {
  const session = http2.connect(H2C);
  try {
    await h2cGet(session, path);
  } finally {
    await new Promise<void>((resolve) => session.close(() => resolve()));
  }
}

// Session PARTAGÉE, ouverte au premier usage et fermée en fin de fichier.
let h2cShared: http2.ClientHttp2Session | null = null;
function h2cSharedGet(path: string): Promise<void> {
  if (h2cShared === null || h2cShared.destroyed) h2cShared = http2.connect(H2C);
  return h2cGet(h2cShared, path);
}

// HTTP/2 sur TLS (5152, `createSecureServer` + `allowHTTP1`) — ce que parle un
// navigateur. Même pipeline que h2c une fois la session ouverte ; ce qui diffère
// est l'établissement : poignée de main TLS, choix du protocole par ALPN.
const H2 = "https://localhost:5152";
const H2_TLS = { rejectUnauthorized: false } as const;

/** Session TLS NEUVE par requête : une poignée de main et une négociation ALPN par itération. */
async function h2SessionGet(path: string): Promise<void> {
  const session = http2.connect(H2, H2_TLS);
  try {
    await h2cGet(session, path);
    // Sans `h2` négocié, le scénario ne mesurerait pas HTTP/2.
    if (session.alpnProtocol !== "h2") {
      throw new Error(
        `ALPN ${String(session.alpnProtocol)} négocié sur ${H2}, h2 attendu`,
      );
    }
  } finally {
    await new Promise<void>((resolve) => session.close(() => resolve()));
  }
}

/**
 * Session NEUVE fermée par le SERVEUR pour PING abusifs (#770, gRPC A8) : le
 * gestionnaire des connexions HTTP/2 la suit (état, écouteurs, minuteur du
 * keepalive), envoie le GOAWAY `ENHANCE_YOUR_CALM` que le client ferme — délai
 * d'inactivité désarmé d'abord (nodejs/node#66885). Tout doit être réclamé.
 * L'app de banc arme `http2.minPingInterval` (`nodefony/config/http.ts`).
 */
async function pingAbuseSession(url: string): Promise<void> {
  const session = http2.connect(url, url === H2 ? H2_TLS : {});
  session.on("error", () => {});
  await new Promise<void>((r) => session.once("remoteSettings", () => r()));
  let code = -1;
  session.once("goaway", (c: number) => (code = c));
  const closed = new Promise<void>((r) => session.once("close", () => r()));
  for (let i = 0; i < 4; i++) session.ping(() => {});
  await closed;
  if (code !== http2.constants.NGHTTP2_ENHANCE_YOUR_CALM) {
    throw new Error(`GOAWAY ${code} sur ${url}, ENHANCE_YOUR_CALM attendu`);
  }
}

let h2Shared: http2.ClientHttp2Session | null = null;
function h2SharedGet(path: string): Promise<void> {
  if (h2Shared === null || h2Shared.destroyed)
    h2Shared = http2.connect(H2, H2_TLS);
  return h2cGet(h2Shared, path);
}

/**
 * Un POST JSON sur la session HTTP/2 TLS partagée : le corps est LU par le
 * pipeline, donc la réception est suivie par l'échéance HTTP/2 (#765) — le
 * seul chemin qu'aucun GET n'exerce.
 */
function h2SharedPost(path: string, body: string): Promise<void> {
  if (h2Shared === null || h2Shared.destroyed)
    h2Shared = http2.connect(H2, H2_TLS);
  const session = h2Shared;
  return new Promise((resolve, reject) => {
    const stream = session.request({
      ":method": "POST",
      ":path": path,
      "content-type": "application/json",
    });
    stream.on("error", reject);
    stream.on("end", () => resolve());
    stream.resume();
    stream.end(body);
  });
}

/** GET relayé par le proxy interne, reçu en h2c : 200 et `via` exigés, comme `relayedGet`. */
/**
 * Un appel unaire gRPC binaire (`EchoService/Say` du module `test`, #695) sur
 * la session h2c partagée : enveloppe de 5 octets + `SayRequest{sentence:"x"}`
 * encodé à la main (champ 1, chaîne) — aucun code généré côté banc. Résolu à
 * la fin des TRAILERS, où vit le statut gRPC ; un statut non nul rompt.
 */
const GRPC_SAY = "/nodefony.test.v1.EchoService/Say";
const GRPC_SAY_FRAME = new Uint8Array([0, 0, 0, 0, 3, 0x0a, 0x01, 0x78]);
function h2cGrpcUnary(): Promise<void> {
  if (h2cShared === null || h2cShared.destroyed) h2cShared = http2.connect(H2C);
  const session = h2cShared;
  return new Promise((resolve, reject) => {
    const stream = session.request({
      ":method": "POST",
      ":path": GRPC_SAY,
      "content-type": "application/grpc",
      te: "trailers",
    });
    stream.on("error", reject);
    stream.on("trailers", (trailers) => {
      const status = trailers["grpc-status"];
      if (status !== "0") reject(new Error(`grpc-status ${String(status)}`));
    });
    stream.on("end", () => resolve());
    stream.resume();
    stream.end(GRPC_SAY_FRAME);
  });
}

function h2cRelayedGet(path: string): Promise<void> {
  if (h2cShared === null || h2cShared.destroyed) h2cShared = http2.connect(H2C);
  const session = h2cShared;
  return new Promise((resolve, reject) => {
    const stream = session.request({ ":path": path });
    let status = 0;
    let via: string | string[] | undefined;
    stream.on("response", (h) => {
      status = Number(h[":status"]);
      via = h.via;
    });
    stream.on("error", reject);
    stream.on("end", () => {
      if (status === 200 && via) resolve();
      else
        reject(
          new Error(
            `${path} non relayé en h2c (HTTP ${status}, via=${String(via)})`,
          ),
        );
    });
    stream.resume();
    stream.end();
  });
}

const ACTIONS = {
  get: () => get("/nodefony/test/index"),
  crashSync: () => get("/nodefony/test/crash/sync"),
  crashAsync: () => get("/nodefony/test/crash/async"),
  crashNative: () => get("/nodefony/test/crash/native"),
  mixed: (i: number) => get(MIXED_ROUTES[i % MIXED_ROUTES.length]!),
  upload: () => uploadSmall(),
  byteRange: (i: number) => byteRange(i),
  wsOpenClose: () => openCloseWs(`${WSS}/nodefony/test/ws`),
  wsEcho: () =>
    new Promise<void>((resolve, reject) => {
      // Chaque connexion crée une session (startSession) → allocations plus lourdes.
      const ws = new WebSocket(`${WSS}/nodefony/test/ws/echo`, wsOpts);
      ws.once("open", () => ws.send("ping"));
      ws.once("message", () => ws.close());
      ws.once("close", () => resolve());
      ws.once("error", reject);
    }),
  // Deux services `request` résolus par requête (contrôleur + consommateur).
  requestService: () => get(`${REQUEST_SCOPE}/probe`),
  h2cSession: () => h2cSessionGet("/nodefony/test/index"),
  h2cStream: () => h2cSharedGet("/nodefony/test/index"),
  h2Session: () => h2SessionGet("/nodefony/test/index"),
  h2cPingAbuse: () => pingAbuseSession(H2C),
  h2PingAbuse: () => pingAbuseSession(H2),
  h2Stream: () => h2SharedGet("/nodefony/test/index"),
  h2StreamPost: () =>
    h2SharedPost("/nodefony/test/decorators/body", '{"n":1,"ok":true}'),
  // 404 sans lecture du corps (#695) : corps vidé par Node, connexion gardée ;
  // puis au-delà de 256 Kio, `connection: close` et fermeture attardée ; puis
  // en HTTP/2, flux fermé en `NO_ERROR` (écouteur `finish` posé puis parti).
  unroutedPost: () => postUnrouted(200),
  unroutedPostClose: () => postUnrouted(300 * 1024),
  h2StreamPostUnrouted: () => h2SharedPost(UNROUTED, '{"n":1,"ok":true}'),
  // gRPC (#695) : l'adaptateur Connect reçoit la requête brute du pipeline.
  grpcUnary: () => h2cGrpcUnary(),
  connectUnary: () => h2SharedPost(GRPC_SAY, '{"sentence":"x"}'),
  // Dix messages dont l'action échoue (cinq levées, cinq rejets), puis un
  // `ping` : le `pong` prouve que la socket est restée ouverte et que les dix
  // erreurs ont été traitées avant lui (#1153).
  wsActionError: () =>
    new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${WSS}/nodefony/test/ws/action-error`, wsOpts);
      ws.once("open", () => {
        for (let i = 0; i < 5; i++) ws.send("sync");
        for (let i = 0; i < 5; i++) ws.send("async");
        ws.send("ping");
      });
      ws.on("message", (raw: Buffer) => {
        // `render("pong")` part sérialisé en JSON : `"pong"`.
        if (raw.toString() === JSON.stringify("pong")) ws.close();
      });
      ws.once("close", () => resolve());
      ws.once("error", reject);
    }),
  // Le service `request` d'une connexion, résolu au handshake puis à un message.
  wsRequestService: () =>
    new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${WSS}${REQUEST_SCOPE}/ws`, wsOpts);
      let replies = 0;
      ws.on("message", () => {
        if (++replies === 1) ws.send("ping");
        else ws.close();
      });
      ws.once("close", () => resolve());
      ws.once("error", reject);
    }),
  // Le pair JSON-RPC du temps réel (#545) : les scénarios WS ci-dessus font de
  // l'écho BRUT et ne traversent jamais `JsonRpcPeer`. Celui-ci passe par les
  // trois voies du pair — notification émise (l'accueil), requête entrante
  // refusée en `-32601`, notification entrante — sur une socket anonyme.
  // Plus un abonnement ACQUITTÉ (#610) : `startChannel` inscrit un sink au hub
  // et pousse `realtime:subscribed` ; la fermeture doit tout désinscrire. La
  // socket ne se ferme qu'après les DEUX réponses — sans acquittement, le
  // scénario expire et le gate rougit au lieu de mesurer un chemin non suivi.
  wsJsonRpc: () =>
    new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${WSS}/api/live/realtime`, wsOpts);
      let pending = 2;
      const done = (): void => {
        if (--pending === 0) ws.close();
      };
      ws.on("message", (raw: Buffer) => {
        const frame = JSON.parse(raw.toString()) as {
          id?: unknown;
          method?: unknown;
        };
        if (frame.method === "realtime:welcome") {
          ws.send(
            '{"jsonrpc":"2.0","method":"subscribe","params":{"channel":"live:salon"}}',
          );
          ws.send('{"jsonrpc":"2.0","method":"live:say","params":{"text":""}}');
          ws.send('{"jsonrpc":"2.0","id":1,"method":"bench.absent"}');
        } else if (frame.method === "realtime:subscribed") done();
        else if (frame.id === 1) done();
      });
      ws.once("close", () => resolve());
      ws.once("error", reject);
    }),
  // Une socket par ZONE (#1299, ADR-0022 §11) : la porte `/api/live/realtime`
  // (LiveSalonController) demande un canal et une action servis par l'AUTRE
  // contrôleur de la zone `^/api/live/` (LiveCodecController). Il est créé
  // pour CETTE connexion au premier usage, gardé sur son état, et doit partir
  // avec elle. Une erreur (nom refusé) rompt le scénario : le gate rougit au
  // lieu de mesurer un chemin qui n'a pas été suivi.
  wsZoneSibling: () =>
    new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${WSS}/api/live/realtime`, wsOpts);
      let pending = 2;
      const done = (): void => {
        if (--pending === 0) ws.close();
      };
      ws.on("message", (raw: Buffer) => {
        const frame = JSON.parse(raw.toString()) as {
          id?: unknown;
          method?: unknown;
          error?: unknown;
        };
        if (frame.method === "realtime:welcome") {
          ws.send(
            '{"jsonrpc":"2.0","method":"subscribe","params":{"channel":"codec:tick"}}',
          );
          ws.send('{"jsonrpc":"2.0","id":1,"method":"codec:echo","params":{}}');
        } else if (frame.method === "realtime:subscribed") done();
        else if (frame.method === "realtime:denied") {
          ws.terminate();
          reject(new Error("codec:tick refusé : la zone n'est pas partagée"));
        } else if (frame.id === 1) {
          if (frame.error !== undefined) {
            ws.terminate();
            reject(new Error("codec:echo refusé : la zone n'est pas partagée"));
          } else done();
        }
      });
      ws.once("close", () => resolve());
      ws.once("error", reject);
    }),
  // Proxy inverse (#528) : relayés AVANT le routage, vers le Vite de la console.
  proxyGet: () => relayedGet(`${VITE}/@vite/env`),
  // Le même relais, reçu en HTTP/2 : traduction h2 → HTTP/1.1 vers l'amont.
  h2cProxyGet: () => h2cRelayedGet(`${VITE}/@vite/env`),
  proxyWs: () => relayedHmr(),
  // Flux d'événements serveur (#559) : fermé par le serveur, puis abandonné
  // par le client — minuteur de battement, écouteurs et attente de `drain`
  // doivent tous être libérés.
  sseServerClose: () => sseStream("/nodefony/test/sse/three", false),
  sseClientLeave: () => sseStream("/nodefony/test/sse/hold", true),
  // Flux d'OCTETS (#724) : même cycle de vie que le SSE, source Node dans le
  // processus — finie (fin propre), ou tenue jusqu'au départ du client.
  streamServerEnd: () => sseStream("/nodefony/test/stream/end", false),
  streamClientLeave: () => sseStream("/nodefony/test/stream/hold", true),
  // Handshake REFUSÉ avant le 101 (#596) : un anonyme sur la zone protégée
  // reçoit 401 sans qu'aucune socket s'ouvre. C'est le chemin qu'un flot
  // d'anonymes martèle : contexte, scope, session et pare-feu y naissent puis
  // doivent disparaître sans la fermeture qui, avant, les libérait.
  wsRefused: () =>
    new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${WSS}/nodefony/studio/api/realtime`, wsOpts);
      ws.once("unexpected-response", (_req, res) => {
        res.resume();
        ws.terminate();
        if (res.statusCode === 401) resolve();
        else reject(new Error(`refus attendu 401, reçu ${res.statusCode}`));
      });
      ws.once("open", () => {
        ws.terminate();
        reject(new Error("handshake anonyme OUVERT sur la zone protégée"));
      });
      ws.once("error", () => undefined);
    }),
  // La SONDE du client (#596) : GET HTTP anonyme sur l'adresse de la socket,
  // jugé par le pare-feu avant le 426 différé du routeur.
  wsProbe: () =>
    new Promise<void>((resolve, reject) => {
      https
        .get({ ...BASE, path: "/nodefony/studio/api/realtime" }, (res) => {
          res.resume();
          res.on("end", () => {
            if (res.statusCode === 401) resolve();
            else
              reject(new Error(`sonde : 401 attendu, reçu ${res.statusCode}`));
          });
        })
        .on("error", reject);
    }),
} satisfies Record<string, (i: number) => Promise<unknown>>;

/**
 * Itérations d'échauffement par scénario, jouées UNE fois en tête de suite.
 *
 * Un serveur neuf n'est pas au régime : V8 compile et optimise les chemins
 * chauds (code et retours de type comptent dans `heapUsed`), les caches
 * paresseux se remplissent. Mesuré sur un serveur neuf, ring du syslog coupé :
 * +3 Mo sur les ~1 000 premières requêtes GET, puis plat (~40 o/requête sur
 * les 4 000 suivantes) ; les chemins WebSocket plafonnent après quelques
 * centaines de connexions. Mesurer avant ce plateau, c'est publier
 * l'échauffement comme une fuite — c'est ce que faisait l'ancien écart sur
 * 1 000 requêtes, 2,45 Mo sur les trois systèmes de la CI.
 */
const WARMUP = {
  get: 1500,
  crashSync: 200,
  crashAsync: 200,
  crashNative: 200,
  mixed: 450,
  upload: 200,
  byteRange: 450,
  wsOpenClose: 400,
  wsEcho: 400,
  wsActionError: 300,
  requestService: 450,
  wsRequestService: 400,
  wsJsonRpc: 400,
  wsZoneSibling: 400,
  proxyGet: 450,
  h2cProxyGet: 450,
  proxyWs: 300,
  sseServerClose: 400,
  sseClientLeave: 300,
  streamServerEnd: 400,
  streamClientLeave: 300,
  // Sessions HTTP/2 neuves : échauffées DANS leur test (`SESSION_WARMUP`), pas
  // ici. Une rétention bornée au délai de session (30 s, cf `http2Limits.ts`)
  // ne se voit que si tout le scénario tient dans ce délai : échauffées en tête
  // de suite, ces sessions expiraient PENDANT la mesure, ~30 s plus tard, et
  // leur libération retranchait la pente — 0,99 Ko au lieu de 2,50 Ko, vert
  // avec le contournement retiré.
  h2cSession: 0,
  h2cStream: 1500,
  h2Session: 0,
  h2cPingAbuse: 0,
  h2PingAbuse: 0,
  h2Stream: 1500,
  h2StreamPost: 1500,
  unroutedPost: 1500,
  // Une connexion TLS neuve par itération (`connection: close`), 300 Kio
  // envoyés : plateau comme l'upload.
  unroutedPostClose: 200,
  h2StreamPostUnrouted: 1500,
  grpcUnary: 1500,
  connectUnary: 1500,
  wsRefused: 400,
  // Chemin HTTP complet (session, pare-feu, audit du refus) : même plateau
  // que `get`. Mesuré hors gate, échauffement 1 500 / paliers de 300 :
  // 0,02-0,04 Ko par sonde, comme un 401 HTTP ordinaire (0,05) ; avec 450, le
  // gate publiait l'échauffement (0,37).
  wsProbe: 1500,
} satisfies Record<keyof typeof ACTIONS, number>;

/** Itérations jetées en tête des scénarios de session HTTP/2 neuve, absents de `WARMUP`. */
const SESSION_WARMUP = 450;

/**
 * Plan de mesure d'un scénario : un palier jeté (reprise après le scénario
 * précédent, `warmup` itérations), puis `batches` paliers de `batch` itérations.
 */
const plan = (
  key: keyof typeof ACTIONS,
  batch: number,
  batches = 6,
  warmup = batch,
): IRetentionPlan => ({
  probe: serverMemory,
  act: async (i) => {
    await ACTIONS[key](i);
  },
  warmup,
  batch,
  batches,
});

// ── suites ───────────────────────────────────────────────────────────────────

// Le ring de relecture du syslog (2 000 Pdu en développement) est coupé pendant
// la mesure : borné, mais re-rempli à chaque scénario par des Pdu d'une autre
// taille, il fabrique plusieurs Ko de pente par requête — 2,45 Mo sur les
// 1 000 premières requêtes d'un serveur neuf, identiques sur les trois systèmes
// de la CI. Ce n'est pas une rétention du pipeline, c'est un tampon qui se
// remplit. Rétabli à la fin, quoi qu'il arrive. Puis chaque chemin est amené à
// son plateau (`WARMUP`).
//
// Hygiène des uploads : la photo des dossiers de dépôt est prise AVANT
// l'échauffement, qui poste lui-même des fichiers (`WARMUP.upload`). Prise
// dans la suite HTTP, après lui, elle comptait ces 200 fichiers comme
// préexistants — ils restaient à chaque passe (des dizaines de milliers
// accumulés), et seule la garde de passe `uploadResidue.global.ts` l'a vu.
// Supprime UNIQUEMENT ce que le fichier a créé. Même pattern que upload.test.ts.
let snapshot: UploadSnapshot;
beforeAll(async () => {
  snapshot = await snapshotUploadDirs();
  await setSyslogRing(false);
  for (const key of Object.keys(WARMUP) as (keyof typeof WARMUP)[]) {
    for (let i = 0; i < WARMUP[key]; i++) await ACTIONS[key](i);
  }
}, 120_000);
afterAll(async () => {
  h2cShared?.close();
  h2Shared?.close();
  await setSyslogRing(true);
  // Le serveur efface lui-même les temporaires que l'action n'a pas déplacés
  // (`Request.ts#HttpRequest.createFileUpload`) : les uploads du banc ne
  // doivent plus rien laisser.
  const removed = await purgeUploadResidue(snapshot);
  expect(removed, "le serveur a laissé des temporaires d'upload").to.equal(0);
});

/**
 * Ports éphémères exigés avant un lot de scénarios, et taille du lot (#1266).
 *
 * Sous Windows, chaque connexion fermée garde son port local 120 s en
 * `TIME_WAIT`, sur une plage de 16 384 : ce fichier, qui ouvre des centaines de
 * connexions neuves par scénario, épuisait la plage À L'INTÉRIEUR de lui-même
 * — le dernier scénario tombait en `connect EADDRINUSE`, et la garde par
 * fichier (`portHeadroom.setup.ts`) ne voit que son début. Le plus gros
 * scénario en ouvre 1 750 (250 × 7 paliers) : 2 000 par scénario, mesurés une
 * fois pour `PORT_BATCH` scénarios — la mesure coûte une seconde de `netstat`
 * sous Windows, et un port rendu entre deux mesures ne fait qu'ajouter de la
 * marge. `PORT_RESERVE` couvre l'écart entre le relevé et la plage réellement
 * disponible : la forge a refusé un `connect` avec ~5 300 ports nominalement
 * libres (plages réservées par le système, que le relevé ne retranche pas).
 */
const PORT_BATCH = 2;
const PORT_RESERVE = 4_000;
const PORTS_NEEDED = PORT_BATCH * 2_000 + PORT_RESERVE;
let scenariosSinceMeasure = PORT_BATCH;

// Attendre le FAIT (des ports rendus), jamais un délai fixe — avant le
// scénario, donc hors de la fenêtre mesurée.
beforeEach(async () => {
  if (scenariosSinceMeasure < PORT_BATCH) {
    scenariosSinceMeasure++;
    return;
  }
  scenariosSinceMeasure = 1;
  // Relevé imprimé à chaque mesure : le journal de la CI prouve que la garde a
  // tourné, et dit la marge restante.
  console.log(await waitForPortHeadroom(5152, PORTS_NEEDED));
}, 160_000);

describe("Memory leaks — HTTP (requires server)", function () {
  beforeAll(async () => {
    const r = (await get("/nodefony/test/als-test/contexts/arm")) as Record<
      string,
      unknown
    >;
    expect(r.armed, "traceur de contextes non armé").to.equal(true);
  });
  afterAll(async () => {
    await get("/nodefony/test/als-test/contexts/disarm");
  });

  /** Une boucle HTTP : pente de tas, puis scopes et contextes drainés. */
  const httpLoop = async (
    quoi: string,
    p: IRetentionPlan,
    seuil: number,
    externalSeuil?: number,
  ): Promise<void> => {
    await get("/nodefony/test/als-test/contexts/mark");
    const scopesBefore = await liveScopes();
    const assertRetention = await retention(quoi, p, seuil, externalSeuil);
    await scopesDrained(quoi, scopesBefore);
    await contextsReleased(quoi);
    assertRetention();
  };

  it("sequential GET requests — retains nothing per request", async () => {
    await httpLoop("sequential GET requests", plan("get", 250), THRESHOLDS.get);
  });

  it("consecutive sync crashes — retains nothing per crash", async () => {
    await httpLoop(
      "consecutive sync crashes",
      plan("crashSync", 50),
      THRESHOLDS.crashSync,
    );
  });

  it("consecutive async crashes — retains nothing per crash", async () => {
    await httpLoop(
      "consecutive async crashes",
      plan("crashAsync", 50),
      THRESHOLDS.crashAsync,
    );
  });

  it("consecutive native TypeError crashes — retains nothing per crash", async () => {
    await httpLoop(
      "consecutive native TypeError crashes",
      plan("crashNative", 50),
      THRESHOLDS.crashNative,
    );
  });

  it("mixed requests (index + context + session) — retains nothing per request", async () => {
    await httpLoop(
      "mixed requests (index + context + session)",
      plan("mixed", 150),
      THRESHOLDS.mixed,
    );
  });

  it("byte ranges from memory (200 / 206 / 416) — retains nothing per request", async () => {
    // `renderBytes` (#1146) : une tranche est une VUE du corps (`subarray`),
    // jamais une copie — rien ne doit survivre à la réponse.
    await httpLoop(
      "byte ranges from memory",
      plan("byteRange", 250),
      THRESHOLDS.byteRange,
    );
  });

  it("sequential multipart uploads — retains nothing per upload", async () => {
    // Hot path busboy : valide que streamMultipart (listeners file/field +
    // WriteStream + busboy par requête) ne fuit pas. Fichier minuscule → la
    // pente mesure les listeners/buffers, pas le contenu.
    await httpLoop(
      "sequential multipart uploads",
      plan("upload", 100),
      THRESHOLDS.upload,
    );
  });

  it("GET resolving request-scoped services — retains nothing per request", async () => {
    // Deux services `request` par requête (#485) : créés au 1ᵉʳ besoin, rangés
    // sur le scope, nettoyés à sa fermeture — puis réclamés, scope compris.
    await get(`${REQUEST_SCOPE}/instances/mark`);
    await httpLoop(
      "GET resolving request-scoped services",
      plan("requestService", 250),
      THRESHOLDS.requestService,
    );
    await probesReleased("GET resolving request-scoped services");
  });

  it("GET relayed by the reverse proxy — retains nothing per request", async () => {
    // Relais HTTP (#528) : écouteurs posés sur la requête entrante, la requête
    // amont et la réponse amont, socket rendue au pool du montage.
    await httpLoop(
      "GET relayed by the reverse proxy",
      plan("proxyGet", 150),
      THRESHOLDS.proxyGet,
    );
  });

  it("SSE streams closed by the server — retains nothing per stream", async () => {
    await httpLoop(
      "SSE streams closed by the server",
      plan("sseServerClose", 150),
      THRESHOLDS.sseServerClose,
    );
  });

  it("SSE streams left by the client — retains nothing per stream", async () => {
    await httpLoop(
      "SSE streams left by the client",
      plan("sseClientLeave", 100),
      THRESHOLDS.sseClientLeave,
    );
  });

  it("byte streams ended by their source — retains nothing per stream", async () => {
    await httpLoop(
      "byte streams ended by their source",
      plan("streamServerEnd", 150),
      THRESHOLDS.streamServerEnd,
    );
  });

  it("byte streams left by the client — retains nothing per stream", async () => {
    await httpLoop(
      "byte streams left by the client",
      plan("streamClientLeave", 100),
      THRESHOLDS.streamClientLeave,
    );
  });

  it("h2c GET relayed by the reverse proxy — retains nothing per request", async () => {
    // Le proxy interne reçoit une requête HTTP/2 et parle HTTP/1.1 à l'amont :
    // sans ce scénario, seule sa forme HTTP/1.1 était mesurée.
    await httpLoop(
      "h2c GET relayed by the reverse proxy",
      plan("h2cProxyGet", 150),
      THRESHOLDS.h2cProxyGet,
    );
  });

  it("h2c GET on a fresh session — retains nothing per session", async () => {
    // Session ouverte puis fermée à chaque requête : le pipeline, ET le suivi
    // des sessions par le drain (`serverShutdown.ts`), qui doit l'oublier.
    await httpLoop(
      "h2c GET on a fresh session",
      plan("h2cSession", 150, 6, SESSION_WARMUP),
      THRESHOLDS.h2cSession,
    );
  });

  it("h2c GET streams on a shared session — retains nothing per stream", async () => {
    await httpLoop(
      "h2c GET streams on a shared session",
      plan("h2cStream", 250),
      THRESHOLDS.h2cStream,
    );
  });

  it("HTTP/2 TLS GET on a fresh session — retains nothing per session", async () => {
    // Une poignée de main TLS + ALPN par itération : `TLSSocket`, session et
    // son suivi par le drain doivent tous être réclamés.
    await httpLoop(
      "HTTP/2 TLS GET on a fresh session",
      plan("h2Session", 150, 6, SESSION_WARMUP),
      THRESHOLDS.h2Session,
    );
  });

  it("h2c session closed for too many pings — retains nothing per session", async () => {
    // Le serveur ferme lui-même (#770) : état du gestionnaire, écouteurs de
    // la session et minuteur d'inactivité doivent tous être libérés.
    await httpLoop(
      "h2c session closed for too many pings",
      plan("h2cPingAbuse", 150, 6, SESSION_WARMUP),
      THRESHOLDS.h2cPingAbuse,
    );
  });

  it("HTTP/2 TLS session closed for too many pings — retains nothing per session", async () => {
    await httpLoop(
      "HTTP/2 TLS session closed for too many pings",
      plan("h2PingAbuse", 150, 6, SESSION_WARMUP),
      THRESHOLDS.h2PingAbuse,
    );
  });

  it("HTTP/2 TLS GET streams on a shared session — retains nothing per stream", async () => {
    await httpLoop(
      "HTTP/2 TLS GET streams on a shared session",
      plan("h2Stream", 250),
      THRESHOLDS.h2Stream,
    );
  });

  it("HTTP/2 TLS POST bodies on a shared session — retains nothing per stream", async () => {
    // Corps lu par le pipeline : la réception est suivie puis libérée par
    // l'échéance HTTP/2 (#765). Même unité que le GET : un flux.
    await httpLoop(
      "HTTP/2 TLS POST bodies on a shared session",
      plan("h2StreamPost", 250),
      THRESHOLDS.h2Stream,
    );
  });

  it("POST to an unknown route (404, body not read) — retains nothing per request", async () => {
    // #695, critère 51 : le corps n'est pas lu, Node le vide (≤ 256 Kio) et
    // garde la connexion. Même unité que le GET : une requête.
    await httpLoop(
      "POST to an unknown route",
      plan("unroutedPost", 250),
      THRESHOLDS.get,
    );
  });

  it("POST over 256 KiB to an unknown route (connection: close) — retains nothing per connection", async () => {
    // Fermeture attardée : `destroySoon` remplacé sur la socket, minuteur de
    // silence armé — tout doit partir avec la connexion.
    await httpLoop(
      "POST over 256 KiB to an unknown route",
      plan("unroutedPostClose", 100),
      THRESHOLDS.upload,
      EXTERNAL_THRESHOLDS.unroutedLargeBody,
    );
  });

  it("gRPC unary calls on a shared h2c session — retains nothing per call", async () => {
    // #695 : fiche d'appel, contexte d'en-têtes et contrôleur d'abandon de
    // Connect, écouteurs `close` de l'adaptateur — rien ne doit survivre à l'appel.
    await httpLoop(
      "gRPC unary calls on a shared h2c session",
      plan("grpcUnary", 250),
      THRESHOLDS.h2cStream,
    );
  });

  it("Connect JSON unary calls on a shared HTTP/2 TLS session — retains nothing per call", async () => {
    await httpLoop(
      "Connect JSON unary calls on a shared HTTP/2 TLS session",
      plan("connectUnary", 250),
      THRESHOLDS.h2Stream,
    );
  });

  it("HTTP/2 TLS POST to an unknown route on a shared session — retains nothing per stream", async () => {
    // Le flux est fermé en `NO_ERROR` après la réponse : l'écouteur `finish`
    // posé par `closeUnfinishedRequest` doit partir avec lui.
    await httpLoop(
      "HTTP/2 TLS POST to an unknown route on a shared session",
      plan("h2StreamPostUnrouted", 250),
      THRESHOLDS.h2Stream,
    );
  });

  it("idle keep-alive connections retain no context", async () => {
    // Vécu : la table socket → contexte actif (`HttpContext`, routage du
    // délai d'inactivité) n'était jamais vidée — chaque connexion persistante
    // INACTIVE gardait le contexte entier de sa dernière requête jusqu'à sa
    // fermeture. Sous Windows le serveur voit la fermeture tard : le compte des
    // contextes rougissait par intermittence (#561). Derrière un répartiteur
    // qui garde ses connexions, c'est un contexte par connexion, en permanence.
    const N = 8;
    const idle = new https.Agent({ keepAlive: true, maxSockets: N });
    const fetchOn = (): Promise<void> =>
      new Promise((resolve, reject) => {
        https
          .get(
            { ...BASE, path: "/nodefony/test/index", agent: idle },
            (res) => {
              res.resume();
              res.on("end", resolve);
            },
          )
          .on("error", reject);
      });
    try {
      await get("/nodefony/test/als-test/contexts/mark");
      await Promise.all(Array.from({ length: N }, fetchOn));
      // Attente bornée BIEN SOUS `keepAliveTimeout` (5 s) : passé ce délai le
      // serveur ferme les connexions inactives et le défaut ne se voit plus.
      const delta = await drainTo(liveContexts, 1, 1, 2000);
      const openIdle = Object.values(idle.freeSockets).reduce(
        (n, list) => n + (list?.length ?? 0),
        0,
      );
      expect(openIdle, "décor : les connexions sont restées ouvertes").to.equal(
        N,
      );
      console.log(
        `[contexts] ${N} connexions inactives : ${delta} contexte(s) retenu(s)`,
      );
      expect(
        delta,
        `${delta} contexte(s) retenu(s) par ${N} connexions persistantes inactives`,
      ).to.be.at.most(0);
    } finally {
      idle.destroy();
    }
  });

  it("server is alive after load — /index returns 200", async () => {
    const req = https.request({
      ...BASE,
      path: "/nodefony/test/index",
      method: "GET",
    });
    const status = await new Promise<number>((resolve, reject) => {
      req.on("response", (res) => {
        res.resume();
        resolve(res.statusCode!);
      });
      req.on("error", reject);
      req.end();
    });
    expect(status).to.equal(200);
  });
});

describe("Memory leaks — WebSocket (requires server)", function () {
  const wsLoop = async (
    quoi: string,
    p: IRetentionPlan,
    seuil: number,
  ): Promise<void> => {
    const scopesBefore = await liveScopes();
    const assertRetention = await retention(quoi, p, seuil);
    await scopesDrained(quoi, scopesBefore);
    assertRetention();
  };

  it("WS connections open/close — retains nothing per connection", async () => {
    await wsLoop(
      "WS connections open/close",
      plan("wsOpenClose", 100),
      THRESHOLDS.wsOpenClose,
    );
  });

  it("WS echo round-trips open/send/close — retains nothing per connection", async () => {
    await wsLoop(
      "WS echo round-trips open/send/close",
      plan("wsEcho", 50),
      THRESHOLDS.wsEcho,
    );
  });

  it("WS messages whose action fails — retain nothing, socket stays open", async () => {
    await wsLoop(
      "WS messages whose action fails",
      plan("wsActionError", 50),
      THRESHOLDS.wsActionError,
    );
  });

  it("WS connections resolving a request-scoped service — retains nothing per connection", async () => {
    // Le scope d'une connexion porte son service `request` jusqu'à la
    // fermeture (#485) : ni lui ni son scope ne doivent lui survivre.
    await get(`${REQUEST_SCOPE}/instances/mark`);
    await wsLoop(
      "WS connections resolving a request-scoped service",
      plan("wsRequestService", 50),
      THRESHOLDS.wsRequestService,
    );
    await probesReleased("WS connections resolving a request-scoped service");
  });

  it("WS zone sibling (#1299) — the other controller of the zone, created per connection, leaves with it", async () => {
    await wsLoop(
      "WS zone sibling",
      plan("wsZoneSibling", 50),
      THRESHOLDS.wsZoneSibling,
    );
  });

  it("WS JSON-RPC peer round-trips (welcome, -32601, inbound notification) — retains nothing per connection", async () => {
    await wsLoop(
      "WS JSON-RPC peer round-trips",
      plan("wsJsonRpc", 50),
      THRESHOLDS.wsJsonRpc,
    );
  });

  it("WS handshakes refused before the 101 (anonymous → 401) — retain nothing per refusal", async () => {
    await wsLoop(
      "WS handshakes refused before the 101",
      plan("wsRefused", 50),
      THRESHOLDS.wsRefused,
    );
  });

  it("probe of a refused handshake (anonymous GET → 401) — retains nothing per probe", async () => {
    await wsLoop(
      "probe of a refused handshake",
      plan("wsProbe", 250),
      THRESHOLDS.wsProbe,
    );
  });

  it("WS upgrade relayed by the reverse proxy — retains nothing per connection", async () => {
    // Relais d'upgrade (#528) : deux sockets raccordées, détruites ensemble.
    await wsLoop(
      "WS upgrade relayed by the reverse proxy",
      plan("proxyWs", 50),
      THRESHOLDS.proxyWs,
    );
  });
});
