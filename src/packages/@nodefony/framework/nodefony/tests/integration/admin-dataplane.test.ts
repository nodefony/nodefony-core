/// <reference types="node" />
/**
 * Integration — data plane admin (IAdminApi / AdminBroker) via HTTPS.
 *
 * P6 J3b : le data plane `/nodefony/<ns>/api` est désormais FERMÉ (aire
 * `nodefony-admin`, `authenticators: ["session"]`). Ce banc :
 *  - PROUVE la fermeture (anonyme → 401) — le trou comblé par J3b ;
 *  - vérifie la chaîne complète APRÈS login BFF (cookie de session) ;
 *  - couvre les régressions param `{name}` + enveloppe non double-wrappée.
 *
 * Requires: server on 5152 (HTTPS) + users `admin/secret-de-dev-42` (module test).
 * Start: /start-server
 */
import { expect } from "vitest";
import https from "node:https";

const HTTPS_BASE = {
  hostname: "localhost",
  port: 5152,
  rejectUnauthorized: false,
};

type Res = { status: number; headers: Record<string, unknown>; body: unknown };

function req(
  method: string,
  path: string,
  headers: Record<string, string> = {},
  payload?: unknown,
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const data =
      payload === undefined ? null : Buffer.from(JSON.stringify(payload));
    const r = https.request(
      {
        ...HTTPS_BASE,
        method,
        path,
        headers: {
          ...headers,
          ...(data
            ? {
                "content-type": "application/json",
                "content-length": String(data.length),
              }
            : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString();
          let body: unknown = raw;
          try {
            body = JSON.parse(raw);
          } catch {
            /* keep raw */
          }
          resolve({
            status: res.statusCode!,
            headers: res.headers,
            body,
          });
        });
      },
    );
    r.on("error", reject);
    if (data) r.write(data);
    r.end();
  });
}

// P6 J3b — cookie de session admin obtenu UNE fois (login BFF, route en bypass
// firewall). Toutes les requêtes data plane authentifiées le rejouent.
let cookie = "";
beforeAll(async () => {
  const res = await req(
    "POST",
    "/nodefony/security/api/auth/login",
    {},
    { username: "admin", password: "secret-de-dev-42" },
  );
  const setCookie = res.headers["set-cookie"];
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  cookie = typeof first === "string" ? (first.split(";")[0] ?? "") : "";
  if (!cookie) {
    throw new Error(
      `login admin a échoué (status ${res.status}) — user admin/secret-de-dev-42 requis (module test)`,
    );
  }
});
/** Header d'auth = cookie de session BFF. */
const auth = (): Record<string, string> => ({ cookie });

// ── PONT FERMÉ : le data plane refuse l'anonyme (cœur de J3b) ─────────────────

describe("Admin data plane — FERMÉ à l'anonyme (P6 J3b)", () => {
  for (const path of [
    "/nodefony/kernel/api/health",
    "/nodefony/kernel/api/modules",
    "/nodefony/kernel/api/info",
    "/nodefony/http/api/servers",
    "/nodefony/framework/api/routes",
    "/nodefony/syslog/api/info",
  ]) {
    it(`GET ${path} SANS session → 401`, async () => {
      const r = await req("GET", path);
      expect(r.status).to.equal(401);
    });
  }

  it("le 401 vient du firewall (zone nodefony-admin), pas d'un 404 de route", async () => {
    const r = await req("GET", "/nodefony/kernel/api/health");
    expect(r.status).to.equal(401);
    expect(JSON.stringify(r.body)).to.include("nodefony-admin");
  });

  it("login → data plane accessible (preuve que la fermeture est franchissable)", async () => {
    const r = await req("GET", "/nodefony/kernel/api/health", auth());
    expect(r.status).to.equal(200);
  });
});

// ── RBAC : un AUTHENTIFIÉ NON-ADMIN est REJETÉ (403) ──────────────────────────
// La zone firewall `nodefony-admin` n'exige que l'AUTHENTIFICATION (`["session"]`)
// → tout compte connecté ATTEINT le controller, qui doit trancher le RÔLE. Cette
// surface n'avait AUCUN test : le 403 était court-circuité pour un compte SANS
// rôle (`roles.length > 0 &&`, ex-fail-open). Logique pure verrouillée par
// `nodefony/tests/unit/adminRbac.test.ts` ; ici la preuve sur le WIRE réel.

/** Login BFF d'un compte arbitraire → cookie de session (vide si échec). */
async function loginCookie(
  username: string,
  password: string,
): Promise<string> {
  const res = await req(
    "POST",
    "/nodefony/security/api/auth/login",
    {},
    { username, password },
  );
  const setCookie = res.headers["set-cookie"];
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return typeof first === "string" ? (first.split(";")[0] ?? "") : "";
}

/**
 * Budget d'un parcours paginé complet. Sur Redis, `SCAN` balaie le keyspace
 * ENTIER par tranches : le nombre de pages dépend de toutes les clés de la
 * base (pas seulement des sessions), et une page peut revenir VIDE alors que
 * la session cherchée est plus loin. Un parcours se borne donc en temps.
 */
const PAGING_BUDGET_MS = 45_000;

/**
 * Parcourt un listing de sessions jusqu'au bout — curseur (Redis) ou offset
 * (SQL, mémoire) — et rend toutes les entrées, dédoublonnées par `ref`.
 */
async function allPages(
  path: string,
  options: Parameters<typeof req>[2],
): Promise<Array<Record<string, unknown> & { ref: string }>> {
  const byRef = new Map<string, Record<string, unknown> & { ref: string }>();
  let cursor: string | undefined;
  let offset = 0;
  const deadline = Date.now() + PAGING_BUDGET_MS;
  let complete = false;
  while (Date.now() < deadline) {
    const url = new URL(path, "https://x");
    url.searchParams.set("limit", "100");
    if (cursor) url.searchParams.set("cursor", cursor);
    else if (offset > 0) url.searchParams.set("offset", String(offset));
    const r = await req("GET", `${url.pathname}${url.search}`, options);
    expect(r.status, `listing ${url.pathname}`).to.equal(200);
    const page = r.body as {
      items?: Array<Record<string, unknown> & { ref: string }>;
      nextCursor?: string | null;
      total?: number;
    };
    const items = page.items ?? [];
    for (const it of items) byRef.set(it.ref, it);
    if (page.nextCursor) {
      cursor = page.nextCursor;
      continue;
    }
    offset += items.length;
    if (
      page.nextCursor === null ||
      items.length === 0 ||
      page.total === undefined ||
      offset >= page.total
    ) {
      complete = true;
      break;
    }
  }
  expect(complete, "parcours complet dans le budget").to.equal(true);
  return [...byRef.values()];
}

/**
 * TOUTES les pages de /sessions/mine — jamais la seule page 1 : sur un backend
 * à curseur (SCAN Redis, aucun tri), un serveur qui porte plus d'une page de
 * sessions rend une page 1 où MA session peut manquer ; le diff/`items[0]` sur
 * cette page conclut à tort (vécu : rouge probabiliste dès que le parc grossit).
 */
async function allMySessions(
  cookie: string,
): Promise<Array<Record<string, unknown> & { ref: string }>> {
  return allPages("/nodefony/http/api/sessions/mine", { cookie });
}

describe("Admin data plane — RBAC : authentifié NON-admin REJETÉ (403)", () => {
  // Un endpoint par producteur (rôle effectif = défaut broker ROLE_NODEFONY_ADMIN).
  const PROTECTED = [
    "/nodefony/kernel/api/info",
    "/nodefony/user/api/users",
    "/nodefony/http/api/sessions",
  ];

  it("compte `user` (ROLE_USER) franchit le firewall mais est refusé au RBAC", async () => {
    const userCookie = await loginCookie("user", "secret-de-dev-42");
    expect(
      userCookie,
      "login user/secret-de-dev-42 doit réussir (fixture dev)",
    ).to.not.equal("");
    for (const path of PROTECTED) {
      const r = await req("GET", path, { cookie: userCookie });
      expect(r.status, `GET ${path} en ROLE_USER doit être 403`).to.equal(403);
      expect((r.body as Record<string, unknown>).required).to.equal(
        "ROLE_NODEFONY_ADMIN",
      );
    }
  });

  it("compte SANS rôle (roles=[]) REFUSÉ — preuve wire de l'ex-fail-open comblé", async () => {
    const probe = "norole-rbac-probe";
    // Création via l'API admin (roles non fourni → []). Idempotent (409 → relit l'id).
    let id: string | null = null;
    const created = await req("POST", "/nodefony/user/api/users", auth(), {
      identifier: probe,
      plainPassword: "secret-probe",
    });
    if (created.status === 201) {
      id = (created.body as { id: string }).id;
    } else if (created.status === 409) {
      const list = await req(
        "GET",
        `/nodefony/user/api/users?q=${probe}`,
        auth(),
      );
      const items =
        (list.body as { items?: Array<{ id: string; identifier: string }> })
          .items ?? [];
      id = items.find((u) => u.identifier === probe)?.id ?? null;
    }
    expect(id, "le compte sonde doit exister").to.be.a("string");
    try {
      const probeCookie = await loginCookie(probe, "secret-probe");
      expect(
        probeCookie,
        "login du compte sonde doit réussir (credentials valides, rôle indifférent)",
      ).to.not.equal("");
      // AVANT le fix : 200 (le fail-open laissait passer roles=[]). APRÈS : 403.
      const r = await req("GET", "/nodefony/user/api/users", {
        cookie: probeCookie,
      });
      expect(
        r.status,
        "un authentifié SANS rôle ne doit JAMAIS atteindre le data plane admin",
      ).to.equal(403);
    } finally {
      if (id) await req("DELETE", `/nodefony/user/api/users/${id}`, auth());
    }
  });
});

// ── kernel (authentifié) ─────────────────────────────────────────────────────

describe("Admin data plane — query (URL) séparée du corps", () => {
  it("POST avec corps : IAdminRequest.query ne porte que l'URL, plate", async () => {
    const r = await req(
      "POST",
      "/nodefony/test/api/idem-probe?a=url&nested[x]=1&list=1&list=2",
      auth(),
      { a: "body", extra: "body" },
    );
    expect(r.status).to.equal(200);
    const b = r.body as Record<string, unknown>;
    expect(b.echo).to.deep.equal({ a: "body", extra: "body" });
    // Aucun champ du corps, et la valeur imbriquée de `qs` écartée : le
    // contrat `Record<string, string | string[]>` est tenu à l'exécution.
    expect(b.query).to.deep.equal({ a: "url", list: ["1", "2"] });
  });
});

describe("Admin data plane — kernel", () => {
  it("GET /nodefony/kernel/api/health → 200 liveness", async () => {
    const r = await req("GET", "/nodefony/kernel/api/health", auth());
    expect(r.status).to.equal(200);
    const b = r.body as Record<string, unknown>;
    expect(b.status).to.be.a("string");
    expect(b.booted).to.equal(true);
    expect(b.uptime).to.be.a("number");
    expect(b.pid).to.be.a("number");
  });

  it("GET /nodefony/kernel/api/info → 200 runtime identity", async () => {
    const r = await req("GET", "/nodefony/kernel/api/info", auth());
    expect(r.status).to.equal(200);
    const b = r.body as Record<string, unknown>;
    expect(b.version).to.be.a("string");
    expect(b.environment).to.be.a("string");
    expect(b.modules).to.be.a("number");
  });

  it("GET /nodefony/kernel/api/modules → 200 array of modules", async () => {
    const r = await req("GET", "/nodefony/kernel/api/modules", auth());
    expect(r.status).to.equal(200);
    expect(r.body).to.be.an("array");
    expect((r.body as Array<Record<string, unknown>>)[0]!.key).to.be.a(
      "string",
    );
  });

  // ── REGRESSION: regexp param {name} + extraction ──────────────────────────
  it("GET /nodefony/kernel/api/module/{name} → 200, param extrait", async () => {
    const r = await req("GET", "/nodefony/kernel/api/module/http", auth());
    expect(r.status).to.equal(200);
    const b = r.body as Record<string, unknown>;
    expect(b.key).to.equal("http");
    expect(b.name).to.equal("@nodefony/http");
  });

  // ── REGRESSION: enveloppe non double-wrappée ──────────────────────────────
  it("module/{name} success n'est PAS double-wrappé (pas de .body imbriqué)", async () => {
    const r = await req("GET", "/nodefony/kernel/api/module/framework", auth());
    expect(r.body).to.not.have.property("body");
  });

  it("GET module/{inexistant} → 404 enveloppe IAdminResponse", async () => {
    const r = await req("GET", "/nodefony/kernel/api/module/zzz-nope", auth());
    expect(r.status).to.equal(404);
    const b = r.body as Record<string, unknown>;
    expect(b.error).to.be.a("string");
    expect(b.key).to.equal("zzz-nope");
  });

  it("réponse admin porte le header x-nodefony-instance (per-instance)", async () => {
    const r = await req("GET", "/nodefony/kernel/api/health", auth());
    expect(r.headers["x-nodefony-instance"]).to.be.a("string");
  });

  it("POST sur une route GET → 405 (RFC 9110 via Router, AVANT le firewall)", async () => {
    // Le Router résout (et détecte le method mismatch) dans handleFrontController,
    // AVANT handleSecurity → 405 prime sur 401, même sans session.
    const r = await req("POST", "/nodefony/kernel/api/health");
    expect(r.status).to.equal(405);
  });
});

// ── liveness/readiness PUBLIQUE graduée (zone nodefony-liveness) ──────────────
// /livez est le SEUL endpoint /nodefony/kernel/api/* atteignable SANS session :
// une zone dédiée plus spécifique (`["session","anonymous"]`) prime sur
// `nodefony-admin`. Anonyme (sonde k8s/Docker NON authentifiée) → minimum vital ;
// authentifié (cookie BFF) → détails runtime (pattern Actuator when-authorized).

describe("Admin data plane — liveness PUBLIQUE graduée (/livez)", () => {
  it("GET /livez SANS session → 200 (PAS 401) — sonde cloud-native", async () => {
    const r = await req("GET", "/nodefony/kernel/api/livez");
    expect(r.status).to.equal(200);
  });

  it("anonyme → minimum vital, SANS aucun détail runtime", async () => {
    const r = await req("GET", "/nodefony/kernel/api/livez");
    const b = r.body as Record<string, unknown>;
    expect(b.status).to.be.a("string");
    expect(b.booted).to.equal(true);
    expect(b.ready).to.equal(true);
    expect(b.uptime).to.be.a("number");
    expect(b.environment).to.be.a("string");
    // Fail-closed : aucune info détaillée ne fuite à l'anonyme.
    for (const leak of ["version", "node", "memory", "git", "modules", "pid"]) {
      expect(b, `anonyme ne doit PAS voir "${leak}"`).to.not.have.property(
        leak,
      );
    }
  });

  it("authentifié (session) → minimum vital + détails runtime", async () => {
    const r = await req("GET", "/nodefony/kernel/api/livez", auth());
    expect(r.status).to.equal(200);
    const b = r.body as Record<string, unknown>;
    expect(b.environment).to.be.a("string");
    expect(b.booted).to.equal(true);
    expect(b.version).to.be.a("string");
    expect(b.node).to.be.a("string");
    expect(b.modules).to.be.a("number");
    expect(b.memory).to.be.an("object");
    expect(b.git).to.be.an("object");
  });

  /**
   * UNE seule vérité sur la disponibilité. `livez.ready` et `/readyz` répondent
   * à la même question — « ce pod peut-il servir ? » — et doivent donc rendre le
   * même verdict, registre de disponibilité compris. Deux vérités enverraient
   * l'exploitant chercher au mauvais endroit : `ready:true` ici pendant que le
   * kubelet reçoit 503 là.
   *
   * Le CODE HTTP de `livez`, lui, ne bouge pas : il sert la chaîne de démarrage
   * (`probeBootDegraded`), et un pod volontairement retenu est bel et bien
   * DÉMARRÉ — le faire échouer au lancement serait faux.
   */
  it("livez.ready s'accorde avec /readyz quand un composant retient la mise en service", async () => {
    const hold = (state: "ready" | "blocked") =>
      req("GET", `/nodefony/test/readiness/set/banc:dataplane/${state}`);
    try {
      await hold("blocked");

      const anon = await req("GET", "/nodefony/kernel/api/livez");
      const b = anon.body as Record<string, unknown>;
      expect(anon.status, "le code HTTP reste piloté par le boot").to.equal(
        200,
      );
      expect(b.booted).to.equal(true);
      expect(b.ready, "le pod ne peut PAS servir").to.equal(false);
      expect(b.readinessBlocked).to.equal(1);
      // …et l'anonyme n'apprend pas QUI retient (même gradation que modulesSkipped).
      expect(b).to.not.have.property("readiness");

      const readyz = await req("GET", "/readyz");
      expect(readyz.status, "les deux sondes s'accordent").to.equal(503);

      const priv = await req("GET", "/nodefony/kernel/api/livez", auth());
      const pb = priv.body as Record<string, unknown>;
      const contributors = pb.readiness as { name: string; ready: boolean }[];
      expect(contributors.some((c) => c.name === "banc:dataplane")).to.equal(
        true,
      );
    } finally {
      await req("GET", "/nodefony/test/readiness/clear/banc:dataplane");
    }

    const back = await req("GET", "/nodefony/kernel/api/livez");
    expect((back.body as Record<string, unknown>).ready).to.equal(true);
    expect((await req("GET", "/readyz")).status).to.equal(200);
  });

  it("/livez seule est ouverte — /info reste 401 sans session", async () => {
    const open = await req("GET", "/nodefony/kernel/api/livez");
    const closed = await req("GET", "/nodefony/kernel/api/info");
    expect(open.status).to.equal(200);
    expect(closed.status).to.equal(401);
  });
});

// ── http ─────────────────────────────────────────────────────────────────────

describe("Admin data plane — http", () => {
  it("GET /nodefony/http/api/servers → liste serveurs + ports", async () => {
    const r = await req("GET", "/nodefony/http/api/servers", auth());
    expect(r.status).to.equal(200);
    const servers = r.body as Array<Record<string, unknown>>;
    expect(servers.some((s) => s.service === "server-http" && s.port === 5151))
      .to.be.true;
  });

  it("GET /nodefony/http/api/info → résumé serveurs prêts", async () => {
    const r = await req("GET", "/nodefony/http/api/info", auth());
    expect(r.status).to.equal(200);
    expect((r.body as Record<string, unknown>).serversReady).to.be.a("number");
  });

  it("GET /nodefony/http/api/sessions → état du sous-système (driver + storage + révocation)", async () => {
    const r = await req("GET", "/nodefony/http/api/sessions", auth());
    expect(r.status).to.equal(200);
    const b = r.body as Record<string, unknown>;
    // Contrat aligné sur `HttpAdminApi` (refonte 91403f01 : `deprecated` retiré,
    // remplacé par driver/storage/revocationHardened — « où on écrit »).
    expect(b.enabled).to.equal(true);
    expect(b.storage, "classe du store réel").to.be.a("string");
    expect(
      b.driver === null || typeof b.driver === "string",
      "driver = backend config (drizzle/files/redis/mongo) ou null",
    ).to.be.true;
    // Garde-fou anti-résurrection (révocation effective, fix 2026-06-21) : le store
    // actif DOIT être décoré → la révocation déconnecte vraiment.
    expect(
      b.revocationHardened,
      "store décoré (révocation effective)",
    ).to.equal(true);
    expect(b.active === null || typeof b.active === "number").to.be.true;
  });
});

// ── http : self-service « MES sessions » (public:true sous firewall + anti-IDOR) ─
// `sessions/mine` est `public: true` (broker sans contrainte de RÔLE) MAIS sous la
// zone `nodefony-admin` (auth `["session"]`) → anonyme 401, tout AUTHENTIFIÉ (même
// ROLE_USER) 200. Le périmètre = l'identité ALS serveur : un user ne voit/révoque
// QUE ses sessions. Preuve WIRE du modèle (la logique pure est dans
// http/tests/unit/SessionsAdmin.test.ts).

/**
 * Compte JETABLE propre à CE fichier — jamais le compte partagé `user`.
 *
 * Tout cas qui RÉVOQUE doit posséder le compte qu'il vise : les fichiers de test
 * tournent en parallèle d'un paquet à l'autre (turbo), contre le MÊME serveur,
 * et `fileParallelism: false` ne borne que l'intérieur d'un paquet. Une session
 * révoquée sur `user` est donc peut-être celle d'un banc voisin.
 *
 * Idempotent : `409` = créé par une passe précédente, cas normal dès la seconde
 * exécution contre un serveur vivant.
 */
const JETABLE = "admin-dataplane-probe";
const JETABLE_MDP = "secret-probe";

async function assurerCompteJetable(): Promise<void> {
  const cree = await req("POST", "/nodefony/user/api/users", auth(), {
    identifier: JETABLE,
    plainPassword: JETABLE_MDP,
    roles: ["ROLE_USER"],
  });
  expect(
    [201, 409],
    `création du compte jetable (statut ${cree.status})`,
  ).to.include(cree.status);
}

describe("Admin data plane — http self-service /sessions/mine", () => {
  it("anonyme → 401 (la zone firewall couvre AUSSI la route self-service)", async () => {
    const r = await req("GET", "/nodefony/http/api/sessions/mine");
    expect(r.status).to.equal(401);
  });

  it("ROLE_USER → 200 sur /sessions/mine MAIS 403 sur l'admin /sessions/list", async () => {
    const userCookie = await loginCookie("user", "secret-de-dev-42");
    expect(
      userCookie,
      "login user/secret-de-dev-42 (fixture dev)",
    ).to.not.equal("");
    const mine = await req("GET", "/nodefony/http/api/sessions/mine", {
      cookie: userCookie,
    });
    expect(mine.status, "self-service ouvert à tout authentifié").to.equal(200);
    const list = await req("GET", "/nodefony/http/api/sessions/list", {
      cookie: userCookie,
    });
    expect(list.status, "énumération GLOBALE = admin only").to.equal(403);
  });

  it("ne renvoie QUE mes sessions + DTO redacté (jamais id/Attributes)", async () => {
    const userCookie = await loginCookie("user", "secret-de-dev-42");
    const items = await allMySessions(userCookie);
    expect(items.length, "au moins la session courante").to.be.greaterThan(0);
    items.forEach((s) => {
      expect(s.user, "scope identité — jamais la session d'autrui").to.equal(
        "user",
      );
      expect(s, "pas d'id de session brut").to.not.have.property("id");
      expect(s, "pas d'Attributes (secrets)").to.not.have.property(
        "Attributes",
      );
      expect(s.ref, "ref HMAC public").to.match(/^sess_/);
    });
  });

  it("ANTI-IDOR : un ROLE_USER ne peut PAS révoquer la session d'AUTRUI via son ref", async () => {
    // ref RÉEL d'une session admin (énumération admin).
    // Toutes les pages : sur Redis, la page 1 peut être vide (cf `allPages`).
    const adminItems = await allPages(
      "/nodefony/http/api/sessions/list?user=admin",
      auth(),
    );
    expect(adminItems.length, "admin a ≥ 1 session").to.be.greaterThan(0);
    const adminRef = adminItems[0]!.ref;
    // user présente le ref d'admin (qui EXISTE) → hors de SON périmètre → 404
    // (pas 403 : la ressource est simplement introuvable dans son scope).
    const userCookie = await loginCookie("user", "secret-de-dev-42");
    const attempt = await req(
      "POST",
      `/nodefony/http/api/sessions/mine/${adminRef}/revoke`,
      { cookie: userCookie },
    );
    expect(
      attempt.status,
      "ref d'autrui = introuvable dans mon scope",
    ).to.equal(404);
    // La session d'admin a SURVÉCU (l'IDOR est bien fermé).
    const survived = (
      await allPages("/nodefony/http/api/sessions/list?user=admin", auth())
    ).some((s) => s.ref === adminRef);
    expect(survived, "la session d'admin n'a PAS été révoquée").to.equal(true);
  });

  it("je révoque MON appareil — celui que le serveur désigne, pas le premier de la liste", async () => {
    // Compte JETABLE : ce cas RÉVOQUE. Joué sur le compte partagé `user`, il
    // tue une session que d'autres bancs sont en train d'utiliser — c'est ce
    // qui est arrivé en forge (passe 33090827337) : un banc WebSocket s'est vu
    // fermer son handshake en 1008 « Authentication required » quelques
    // millisecondes après avoir obtenu un cookie valide.
    await assurerCompteJetable();
    // L'ordre de `sessions/mine` n'est PAS un contrat — `allMySessions` le dit
    // en toutes lettres : le backend à curseur balaie sans trier. Ce cas
    // supposait pourtant « le témoin ouvre après, donc il est en tête », et
    // tombait sur son propre garde-fou dès que les deux connexions sortaient
    // dans l'autre ordre (rouge intermittent en suite complète, vert isolé).
    //
    // Ce qu'il faut n'est pas un ordre : c'est une session courante qui ne soit
    // PAS `items[0]`, sans quoi le cas ne discriminerait plus rien — révoquer
    // « le premier de la liste » passerait aussi. Et cela se CONSTATE : les deux
    // connexions voient la MÊME liste, seul le drapeau `current` diffère, donc
    // l'une des deux a forcément sa courante hors tête.
    const a = await loginCookie(JETABLE, JETABLE_MDP);
    const b = await loginCookie(JETABLE, JETABLE_MDP);
    expect(a, "login du compte jetable").to.not.equal("");
    expect(b, "login du témoin").to.not.equal("");

    const vueDe = async (cookie: string) => {
      const items = await allMySessions(cookie);
      const current = items.filter((s) => s.current === true);
      expect(
        current.length,
        "le serveur désigne EXACTEMENT une session courante",
      ).to.equal(1);
      return { cookie, items, current: current[0] };
    };
    const vueA = await vueDe(a);
    const vueB = await vueDe(b);
    const mienne = vueA.current!.ref !== vueA.items[0]!.ref ? vueA : vueB;
    const temoin = mienne === vueA ? b : a;
    expect(
      mienne.current!.ref,
      "la session courante n'est pas la première de la liste",
    ).to.not.equal(mienne.items[0]!.ref);

    const revoke = await req(
      "POST",
      `/nodefony/http/api/sessions/mine/${mienne.current!.ref}/revoke`,
      { cookie: mienne.cookie },
    );
    expect(revoke.status, "je révoque ma propre session").to.equal(200);

    // J'ai révoqué LA MIENNE : je suis déconnecté…
    const apres = await req("GET", "/nodefony/user/api/me", {
      cookie: mienne.cookie,
    });
    expect(apres.status, "ma session est bien tombée").to.equal(401);
    // …et le témoin a survécu. C'est la sentinelle du défaut : révoquer « une
    // session au hasard du compte » l'emporterait, et un banc voisin avec elle.
    const survivant = await req("GET", "/nodefony/user/api/me", {
      cookie: temoin,
    });
    expect(
      survivant.status,
      "je n'ai révoqué QUE la mienne (aucune autre session du compte)",
    ).to.equal(200);
  });
});

// ── user : self-service « MON profil » (public:true, lecture redactée) ────────

describe("Admin data plane — user self-service /me (profil)", () => {
  it("anonyme → 401 (la zone firewall couvre la route self)", async () => {
    const r = await req("GET", "/nodefony/user/api/me");
    expect(r.status).to.equal(401);
  });

  it("ROLE_USER → 200, MON profil redacté (identifier = moi, jamais de hash)", async () => {
    const c = await loginCookie("user", "secret-de-dev-42");
    expect(c, "login user/secret-de-dev-42 (fixture dev)").to.not.equal("");
    const r = await req("GET", "/nodefony/user/api/me", { cookie: c });
    expect(r.status).to.equal(200);
    const me = r.body as { identifier: string; roles: string[] };
    expect(me.identifier, "scope sur l'identité serveur").to.equal("user");
    expect(me.roles).to.be.an("array");
    // DTO redacté : ni champ password, ni hash bcrypt sérialisé
    expect(me).to.not.have.property("password");
    expect(JSON.stringify(me)).to.not.match(/\$2[aby]\$/);
  });
});

// ── user : self-service « changer MON mot de passe » (public:true + re-auth) ──
// `me/password` est `public: true` (broker sans contrainte de RÔLE) MAIS sous la
// zone `nodefony-admin` (auth `["session"]`) → anonyme 401, tout AUTHENTIFIÉ peut
// changer SON mot de passe. Re-auth du mot de passe ACTUEL obligatoire (403 sinon).
// Anti-IDOR : la cible est l'identité ALS serveur, jamais un param client. On opère
// sur un compte SONDE (jamais la fixture `user/secret-de-dev-42`, partagée par les autres bancs).

describe("Admin data plane — user self-service /me/password", () => {
  const probe = "selfpw-probe";
  const pw0 = "probe-secret-0";
  let id: string | null = null;

  beforeAll(async () => {
    const created = await req("POST", "/nodefony/user/api/users", auth(), {
      identifier: probe,
      plainPassword: pw0,
      roles: ["ROLE_USER"],
    });
    if (created.status === 201) {
      id = (created.body as { id: string }).id;
    } else {
      const list = await req(
        "GET",
        `/nodefony/user/api/users?q=${probe}`,
        auth(),
      );
      const items =
        (list.body as { items?: Array<{ id: string; identifier: string }> })
          .items ?? [];
      id = items.find((u) => u.identifier === probe)?.id ?? null;
    }
    // État initial DÉTERMINISTE : le compte peut survivre à un run précédent
    // interrompu (mdp déjà tourné) → on le force à `pw0` via l'endpoint admin.
    if (id) {
      await req("POST", `/nodefony/user/api/users/${id}/password`, auth(), {
        plainPassword: pw0,
      });
    }
  });

  afterAll(async () => {
    if (id) await req("DELETE", `/nodefony/user/api/users/${id}`, auth());
  });

  it("anonyme → 401 (la zone firewall couvre AUSSI la route self-service)", async () => {
    const r = await req(
      "POST",
      "/nodefony/user/api/me/password",
      {},
      { currentPassword: pw0, newPassword: "whatever-123" },
    );
    expect(r.status).to.equal(401);
  });

  it("mauvais mot de passe actuel → 403 (re-auth), mdp inchangé", async () => {
    const c = await loginCookie(probe, pw0);
    expect(c, "login du compte sonde").to.not.equal("");
    const r = await req(
      "POST",
      "/nodefony/user/api/me/password",
      { cookie: c },
      { currentPassword: "WRONG-current", newPassword: "brand-new-456" },
    );
    expect(r.status).to.equal(403);
    // le mdp n'a PAS changé : pw0 authentifie toujours
    expect(await loginCookie(probe, pw0), "mdp préservé").to.not.equal("");
  });

  it("bon mot de passe actuel → 200 ; le nouveau mdp marche, l'ancien non", async () => {
    const c = await loginCookie(probe, pw0);
    const pw1 = "rotated-secret-1";
    const r = await req(
      "POST",
      "/nodefony/user/api/me/password",
      { cookie: c },
      { currentPassword: pw0, newPassword: pw1 },
    );
    expect(r.status, "changement self-service accepté").to.equal(200);
    // le NOUVEAU mot de passe authentifie ; l'ANCIEN ne marche plus
    expect(await loginCookie(probe, pw1), "nouveau mdp valide").to.not.equal(
      "",
    );
    expect(await loginCookie(probe, pw0), "ancien mdp révoqué").to.equal("");
  });
});

// ── user admin : PATCH parse bien le CORPS (régression — PATCH était absent de
// la table `parse` du Request → body vide → patch {} → UPDATE vide = 500). Preuve
// wire que `request.body` est parsé sur PATCH (pas seulement POST/PUT).

describe("Admin data plane — user PATCH (corps parsé)", () => {
  const probe = "patch-body-probe";
  let id: string | null = null;

  beforeAll(async () => {
    const created = await req("POST", "/nodefony/user/api/users", auth(), {
      identifier: probe,
      plainPassword: "secret-probe",
      roles: ["ROLE_USER", "ROLE_NODEFONY_ADMIN"],
    });
    if (created.status === 201) {
      id = (created.body as { id: string }).id;
    } else {
      const list = await req(
        "GET",
        `/nodefony/user/api/users?q=${probe}`,
        auth(),
      );
      id =
        (
          (list.body as { items?: Array<{ id: string; identifier: string }> })
            .items ?? []
        ).find((u) => u.identifier === probe)?.id ?? null;
    }
  });

  afterAll(async () => {
    if (id) await req("DELETE", `/nodefony/user/api/users/${id}`, auth());
  });

  it("PATCH {roles} applique les rôles (corps parsé, ≠ 500/400)", async () => {
    expect(id, "compte sonde créé").to.be.a("string");
    // retire ADMIN → un autre admin existe (admin/secret-de-dev-42) → pas le dernier → 200
    const patch = await req("PATCH", `/nodefony/user/api/users/${id}`, auth(), {
      roles: ["ROLE_USER"],
    });
    expect(patch.status, "PATCH accepté (corps bien parsé)").to.equal(200);
    expect((patch.body as { roles: string[] }).roles).to.deep.equal([
      "ROLE_USER",
    ]);
    // re-lecture : la mutation a persisté
    const after = await req("GET", `/nodefony/user/api/users/${id}`, auth());
    expect((after.body as { roles: string[] }).roles).to.deep.equal([
      "ROLE_USER",
    ]);
  });

  it("PATCH {} (corps vide) → 400, jamais 500 (garde anti-UPDATE-vide)", async () => {
    const r = await req("PATCH", `/nodefony/user/api/users/${id}`, auth(), {});
    expect(r.status).to.equal(400);
  });
});

// ── framework ──────────────────────────────────────────────────────────────

describe("Admin data plane — framework", () => {
  it("GET /nodefony/framework/api/routes → dump contient les routes admin", async () => {
    const r = await req("GET", "/nodefony/framework/api/routes", auth());
    expect(r.status).to.equal(200);
    const routes = r.body as Array<Record<string, unknown>>;
    expect(routes.some((x) => x.path === "/nodefony/kernel/api/health")).to.be
      .true;
  });

  it("GET /nodefony/framework/api/info → routesTotal > 0", async () => {
    const r = await req("GET", "/nodefony/framework/api/info", auth());
    expect(r.status).to.equal(200);
    expect((r.body as Record<string, unknown>).routesTotal).to.be.a("number");
  });

  it("GET /nodefony/framework/api/admin → catalogue des 4 producteurs", async () => {
    const r = await req("GET", "/nodefony/framework/api/admin", auth());
    expect(r.status).to.equal(200);
    const producers = (r.body as { producers: Array<Record<string, unknown>> })
      .producers;
    const namespaces = producers.map((p) => p.namespace);
    expect(namespaces).to.include.members([
      "kernel",
      "http",
      "framework",
      "syslog",
    ]);
    const kernel = producers.find((p) => p.namespace === "kernel")!;
    expect(kernel.label).to.equal("Kernel");
    expect(kernel.endpoints).to.be.an("array");
    const eps = kernel.endpoints as Array<Record<string, unknown>>;
    expect(eps.some((e) => e.path === "/nodefony/kernel/api/health")).to.be
      .true;
    const orders = producers.map((p) => p.order as number);
    expect(orders).to.deep.equal([...orders].sort((a, b) => a - b));
  });
});

// ── syslog ───────────────────────────────────────────────────────────────────

describe("Admin data plane — syslog", () => {
  it("GET /nodefony/syslog/api/info → compteurs", async () => {
    const r = await req("GET", "/nodefony/syslog/api/info", auth());
    expect(r.status).to.equal(200);
    expect((r.body as Record<string, unknown>).valid).to.be.a("number");
  });

  it("GET /nodefony/syslog/api/logs?limit=3 → ≤ 3 entrées", async () => {
    const r = await req("GET", "/nodefony/syslog/api/logs?limit=3", auth());
    expect(r.status).to.equal(200);
    expect(r.body).to.be.an("array");
    expect((r.body as unknown[]).length).to.be.at.most(3);
  });
});

// ── SPA fallback ne masque PAS les vraies routes /nodefony/* (régression) ──────
// La coquille SPA `/nodefony/<page>` reste PUBLIQUE (hors aire data plane : pas
// de `/api`) — on protège les DONNÉES, pas la page (l'AuthGuard front redirige).
// Le fallback deep-link doit utiliser un préfixe LITTÉRAL (`/modules/{name}`),
// pas un générique `/{section}/{page}` : sinon il masque les routes des autres
// modules sous `/nodefony/<x>/<y>`. Régression 2026-05-20 (21 échecs http).

describe("Admin data plane — SPA fallback vs vraies routes (non-shadow)", () => {
  it("GET /nodefony/modules/core → 200 HTML (coquille SPA publique, fallback littéral)", async () => {
    const r = await req("GET", "/nodefony/modules/core");
    expect(r.status).to.equal(200);
    expect(r.body, "le SPA renvoie du HTML brut, pas du JSON").to.be.a(
      "string",
    );
    // Casse libre : la coquille vient de Vite en dev (`<!doctype html>`) et du
    // build publish en static (`<!DOCTYPE html>`) — le doctype est insensible à la casse.
    expect((r.body as string).toUpperCase()).to.include("<!DOCTYPE");
  });

  it("GET /nodefony/kernel/api/info (authentifié) → 200 JSON (route ≥3 seg NON masquée)", async () => {
    const r = await req("GET", "/nodefony/kernel/api/info", auth());
    expect(r.status).to.equal(200);
    expect(r.body, "la route data plane gagne → JSON").to.be.an("object");
    expect((r.body as Record<string, unknown>).version).to.be.a("string");
  });

  it("GET /nodefony/test/index → JSON (route 2-seg d'un AUTRE module, hors aire, NON masquée)", async () => {
    const r = await req("GET", "/nodefony/test/index");
    expect(r.status).to.equal(200);
    expect(r.body, "le module test gagne → JSON, pas le HTML du SPA").to.be.an(
      "object",
    );
  });
});

// ── mode de pagination invalide → 400 (mapping PaginationModeError au data plane) ─
// Preuve WIRE du maillon `assertPageQuery` (store) → `AdminApiController.runAdmin`
// (mapping 4xx) → HTTP. Le contrat IPage pose offset/cursor mutuellement exclusifs ;
// un store qui reçoit le mauvais mode lève `PaginationModeError` (code 400), et le
// data plane doit la restituer telle quelle — PAS la maquiller en 500 générique.
// L'endpoint apikeys est le SEUL qui parse `cursor` ET l'envoie à un store OFFSET
// (token store memory/drizzle en dev) → la garde mord. Avant ce commit : silence
// (cursor avalé, page 1 en boucle). Après : 400 explicite.

describe("Admin data plane — mode de pagination invalide → 400", () => {
  it("GET /nodefony/security/api/apikeys?cursor=zzz (store token offset) → 400, jamais 500", async () => {
    const r = await req(
      "GET",
      "/nodefony/security/api/apikeys?cursor=zzz",
      auth(),
    );
    expect(
      r.status,
      "un curseur envoyé à un store offset = faute CLIENT (400), pas une panne serveur (500)",
    ).to.equal(400);
    expect(
      JSON.stringify(r.body),
      "le message de PaginationModeError doit remonter au client",
    ).to.match(/pagination mode/i);
  });

  it("le MÊME endpoint sans cursor → 200 (la garde ne mord QUE le mauvais mode)", async () => {
    const r = await req(
      "GET",
      "/nodefony/security/api/apikeys?limit=5",
      auth(),
    );
    expect(r.status, "cas nominal offset intact").to.equal(200);
  });
});

// ── CONTRAT DE PAGE sur le wire — `routes/page` parle IPageQuery ──────────────
// Cet endpoint portait le SECOND dialecte de pagination du dépôt
// (`page`/`pageSize`/`sort`/`dir`, réponse `{rows,total}`) et n'avait AUCUN
// test. Il consomme désormais `parsePageQuery` et rend un `IPage`, comme tout
// le reste. Ce banc verrouille les deux bouts de la traduction.

describe("Admin data plane — routes/page parle le contrat IPageQuery", () => {
  it("rend un IPage (items/limit/offset/hasNext), plus `rows`", async () => {
    const r = await req(
      "GET",
      "/nodefony/framework/api/routes/page?limit=5",
      auth(),
    );
    expect(r.status).to.equal(200);
    const page = r.body as {
      items?: unknown[];
      rows?: unknown[];
      total?: number;
      limit?: number;
      offset?: number;
      hasNext?: boolean;
    };
    expect(page.items, "le contrat nomme la collection `items`").to.be.an(
      "array",
    );
    expect(
      page.rows,
      "`rows` était le dialecte — il ne doit plus exister",
    ).to.equal(undefined);
    expect(page.items!.length).to.be.at.most(5);
    expect(page.limit).to.equal(5);
    expect(page.offset).to.equal(0);
    expect(page.hasNext, "le dépôt a plus de 5 routes").to.equal(true);
    expect(page.total).to.be.a("number");
  });

  it("`offset` décale la fenêtre (deux pages disjointes)", async () => {
    const first = (
      await req("GET", "/nodefony/framework/api/routes/page?limit=3", auth())
    ).body as { items: { name: string }[] };
    const second = (
      await req(
        "GET",
        "/nodefony/framework/api/routes/page?limit=3&offset=3",
        auth(),
      )
    ).body as { items: { name: string }[] };
    const firstNames = first.items.map((r) => r.name);
    for (const row of second.items) {
      expect(firstNames, "page 2 ne rejoue pas la page 1").to.not.include(
        row.name,
      );
    }
  });

  it("`order=path:DESC` trie — et l'inverse de `path:ASC`", async () => {
    const asc = (
      await req(
        "GET",
        "/nodefony/framework/api/routes/page?limit=10&order=path:ASC",
        auth(),
      )
    ).body as { items: { path: string | null }[] };
    const desc = (
      await req(
        "GET",
        "/nodefony/framework/api/routes/page?limit=10&order=path:DESC",
        auth(),
      )
    ).body as { items: { path: string | null }[] };
    expect(asc.items[0]?.path).to.not.equal(desc.items[0]?.path);
    const paths = asc.items.map((r) => r.path ?? "");
    expect(paths, "ASC = ordre lexicographique croissant").to.deep.equal(
      [...paths].sort((a, b) => a.localeCompare(b)),
    );
  });

  it("un champ de tri HORS allowlist → 400, jamais un tri silencieusement inerte", async () => {
    const r = await req(
      "GET",
      "/nodefony/framework/api/routes/page?order=secretColumn:ASC",
      auth(),
    );
    expect(r.status).to.equal(400);
    expect(JSON.stringify(r.body)).to.match(/sortable|secretColumn/i);
  });

  it("`limit` au-delà du cap est ramené, jamais refusé", async () => {
    const r = await req(
      "GET",
      "/nodefony/framework/api/routes/page?limit=99999",
      auth(),
    );
    expect(r.status).to.equal(200);
    expect((r.body as { limit: number }).limit).to.equal(200);
  });

  it("`q` filtre, et `total` reflète le filtre (pas le dump entier)", async () => {
    const all = (
      await req("GET", "/nodefony/framework/api/routes/page?limit=1", auth())
    ).body as { total: number };
    const filtered = (
      await req(
        "GET",
        "/nodefony/framework/api/routes/page?limit=100&q=nodefony",
        auth(),
      )
    ).body as { total: number; items: { path: string | null }[] };
    expect(filtered.total).to.be.below(all.total);
    expect(filtered.items.length).to.be.above(0);
  });
});

// ── Filtre MULTI-SÉLECTION (opérateur `in`) sur routes/page ───────────────────
// La colonne « Méthodes » est multi-valeur (`GET,POST`) : « est l'un de » doit
// matcher par INTERSECTION, pas par égalité de chaîne. Le miroir client de cette
// règle vit dans `matchFilter` (DataGrid) — les deux doivent filtrer pareil.

describe("Admin data plane — routes/page filtre `in` (multi-sélection)", () => {
  /** Construit l'URL d'un filtre colonne tel que le DataGrid le sérialise. */
  const withFilter = (key: string, op: string, value: string) =>
    `/nodefony/framework/api/routes/page?limit=200&filters=${encodeURIComponent(
      JSON.stringify([{ key, op, value }]),
    )}`;

  it("`in` avec une seule méthode ne rend que des routes qui la portent", async () => {
    const r = await req("GET", withFilter("methods", "in", "POST"), auth());
    expect(r.status).to.equal(200);
    const { items } = r.body as { items: { methods: string[] }[] };
    expect(items.length, "le dépôt expose des routes POST").to.be.above(0);
    for (const row of items) {
      expect(row.methods).to.include("POST");
    }
  });

  it("`in` avec deux méthodes rend l'UNION (jamais l'intersection)", async () => {
    const only = (m: string) =>
      req("GET", withFilter("methods", "in", m), auth()).then(
        (r) => (r.body as { total: number }).total,
      );
    const [get, post, both] = await Promise.all([
      only("GET"),
      only("POST"),
      req("GET", withFilter("methods", "in", "GET,POST"), auth()).then(
        (r) => (r.body as { total: number }).total,
      ),
    ]);
    expect(both).to.be.at.least(Math.max(get, post));
    expect(
      both,
      "union ≤ somme (une route peut porter les deux)",
    ).to.be.at.most(get + post);
  });

  it("une route MULTI-méthode matche via UNE seule des valeurs choisies", async () => {
    const all = await req(
      "GET",
      "/nodefony/framework/api/routes/page?limit=200",
      auth(),
    );
    const multi = (all.body as { items: { methods: string[] }[] }).items.find(
      (r) => r.methods.length > 1,
    );
    if (!multi) return; // aucune route multi-méthode montée : rien à prouver
    const one = multi.methods[0];
    const r = await req("GET", withFilter("methods", "in", one!), auth());
    const names = (r.body as { items: { methods: string[] }[] }).items;
    expect(
      names.some((x) => x.methods.join(",") === multi.methods.join(",")),
      `une route ${multi.methods.join(",")} doit sortir sur ?in=${one}`,
    ).to.equal(true);
  });

  it("`in` vide ne filtre RIEN (pas de page vide sur un filtre non renseigné)", async () => {
    const total = (
      await req("GET", "/nodefony/framework/api/routes/page?limit=1", auth())
    ).body as { total: number };
    const r = await req("GET", withFilter("methods", "in", ""), auth());
    expect((r.body as { total: number }).total).to.equal(total.total);
  });
});

// ── TRI des UTILISATEURS : la capacité déclarée par le backend fait foi ───────
// Le tri était déjà implémenté par les trois repositories, mais le data plane ne
// le laissait pas passer. Ce banc prouve la chaîne `?order=` → repository, et le
// refus explicite d'un champ hors capacité.

describe("Admin data plane — le tri des utilisateurs traverse", () => {
  const USERS = "/nodefony/user/api/users";

  it("`identifier` ASC et DESC rendent des ordres exactement inverses", async () => {
    const asc = (
      await req("GET", `${USERS}?limit=50&order=identifier:ASC`, auth())
    ).body as { items: { identifier: string }[] };
    const desc = (
      await req("GET", `${USERS}?limit=50&order=identifier:DESC`, auth())
    ).body as { items: { identifier: string }[] };
    expect(asc.items.length).to.be.above(1);
    // Jugé sur les comptes présents dans les DEUX lectures : les fichiers de
    // cette suite tournent en parallèle contre le même serveur, et un compte
    // créé entre les deux (vécu : `totp-binding-status`, Windows) rendait le
    // test rouge sans que le tri y soit pour rien. L'inversion se prouve sur
    // ce qui n'a pas bougé.
    const ascIds = asc.items.map((u) => u.identifier);
    const descIds = desc.items.map((u) => u.identifier);
    const communs = new Set(ascIds.filter((id) => descIds.includes(id)));
    expect(communs.size).to.be.above(1);
    expect(ascIds.filter((id) => communs.has(id))).to.deep.equal(
      descIds.filter((id) => communs.has(id)).reverse(),
    );
  });

  it("le tri par défaut reste `identifier` ASC (sans `order`)", async () => {
    const page = (await req("GET", `${USERS}?limit=50`, auth())).body as {
      items: { identifier: string }[];
    };
    const ids = page.items.map((u) => u.identifier);
    expect(ids).to.deep.equal([...ids].sort((a, b) => a.localeCompare(b)));
  });

  it("un champ HORS capacité est refusé (400) et la réponse NOMME les champs valides", async () => {
    const r = await req("GET", `${USERS}?order=password:ASC`, auth());
    expect(r.status, "jamais un tri silencieux sur un champ interdit").to.equal(
      400,
    );
    const body = JSON.stringify(r.body);
    expect(body).to.match(/password/);
    // Un refus utile dit ce qui EST permis — sinon l'appelant devine.
    expect(body).to.match(/identifier/);
  });

  it("le tri s'applique AVANT la pagination (page 2 prolonge page 1)", async () => {
    const p1 = (
      await req("GET", `${USERS}?limit=2&offset=0&order=identifier:ASC`, auth())
    ).body as { items: { identifier: string }[]; total: number };
    if (p1.total < 3) return; // trop peu de comptes pour deux pages
    const p2 = (
      await req("GET", `${USERS}?limit=2&offset=2&order=identifier:ASC`, auth())
    ).body as { items: { identifier: string }[] };
    const seq = [...p1.items, ...p2.items].map((u) => u.identifier);
    expect(seq).to.deep.equal([...seq].sort((a, b) => a.localeCompare(b)));
  });
});

// ── CAPACITÉS PUBLIÉES — ce que le catalogue annonce, l'endpoint l'HONORE ─────
// La console lit ces capacités pour décider quelles colonnes sont cliquables et
// si une barre de recherche existe. Une capacité publiée mais refusée par le
// handler produit le pire symptôme possible : un en-tête qui répond 400 au
// premier clic, sur un écran d'administration. Ce banc est GÉNÉRIQUE — il
// parcourt le catalogue, donc il couvre les endpoints qui n'existent pas encore.

interface CatalogPage {
  sortable: string[];
  filters: Record<string, unknown>;
  search: boolean;
  facets: Record<string, unknown>;
}
interface CatalogEndpoint {
  method: string;
  path: string;
  page?: CatalogPage;
}

describe("Admin data plane — une capacité PUBLIÉE est une capacité HONORÉE", () => {
  let paged: CatalogEndpoint[] = [];

  beforeAll(async () => {
    const r = await req("GET", "/nodefony/framework/api/admin", auth());
    const body = r.body as { producers: { endpoints: CatalogEndpoint[] }[] };
    paged = body.producers
      .flatMap((p) => p.endpoints)
      .filter((e) => e.page !== undefined && e.method === "GET");
  });

  it("le catalogue publie des capacités de page (sinon ce banc ne teste RIEN)", () => {
    // Garde anti-banc-vide : sans elle, une régression qui SUPPRIME toute
    // publication rendrait les tests suivants verts sur zéro itération.
    expect(paged.length, "aucun endpoint paginé publié").to.be.greaterThan(3);
    expect(
      paged.map((e) => e.path),
      "routes/page doit publier ses capacités",
    ).to.include("/nodefony/framework/api/routes/page");
    expect(
      paged.map((e) => e.path),
      "le journal doit publier les siennes",
    ).to.include("/nodefony/syslog/api/logs/search");
  });

  it("CHAQUE champ annoncé `sortable` est accepté par son endpoint", async () => {
    const failures: string[] = [];
    for (const endpoint of paged) {
      for (const field of endpoint.page!.sortable) {
        const r = await req(
          "GET",
          `${endpoint.path}?limit=1&order=${encodeURIComponent(field)}:ASC`,
          auth(),
        );
        if (r.status !== 200) {
          failures.push(`${endpoint.path} order=${field} → ${r.status}`);
        }
      }
    }
    expect(failures, "capacité annoncée puis refusée").to.deep.equal([]);
  });

  it("un champ NON annoncé est refusé — l'allowlist est close", async () => {
    const failures: string[] = [];
    // Seuls les endpoints qui ANNONCENT un tri en ont un à refuser. Un endpoint
    // de comptage n'a pas d'ordre du tout : `order` n'y change pas le nombre
    // rendu, donc l'ignorer ne ment sur rien — contrairement à `?q=`, testé
    // juste après, qui changerait la population comptée.
    for (const endpoint of paged.filter((e) => e.page!.sortable.length > 0)) {
      const r = await req(
        "GET",
        `${endpoint.path}?limit=1&order=__inexistant__:ASC`,
        auth(),
      );
      if (r.status !== 400) failures.push(`${endpoint.path} → ${r.status}`);
    }
    expect(failures, "tri arbitraire accepté").to.deep.equal([]);
  });

  it("`search:false` et `?q=` sont cohérents dans les DEUX sens", async () => {
    const failures: string[] = [];
    for (const endpoint of paged) {
      const r = await req("GET", `${endpoint.path}?limit=1&q=zz`, auth());
      const expected = endpoint.page!.search ? 200 : 400;
      if (r.status !== expected) {
        failures.push(
          `${endpoint.path} publie search=${endpoint.page!.search} et répond ${r.status}`,
        );
      }
    }
    expect(failures, "capacité de recherche incohérente").to.deep.equal([]);
  });

  // Une ressource se lit à DEUX endpoints : sa liste, et ses compteurs de tête.
  // Que l'un cherche et pas l'autre est le pire cas de la console : taper dans
  // la barre filtre le tableau et FIGE les cartes au-dessus, qui continuent de
  // décrire la collection entière — deux vérités contradictoires côte à côte.
  // Convention de nommage du dépôt : les compteurs de `P` vivent en `P/stats`,
  // et sa liste est `P` ou `P/list`.
  const statsOf = (
    all: CatalogEndpoint[],
  ): Array<[CatalogEndpoint, CatalogEndpoint | undefined]> =>
    all
      .filter((e) => e.path.endsWith("/stats"))
      .map((stats) => {
        const base = stats.path.slice(0, -"/stats".length);
        return [
          stats,
          all.find((e) => e.path === base) ??
            all.find((e) => e.path === `${base}/list`),
        ];
      });

  it("une ressource qui CHERCHE dans sa liste cherche aussi dans ses compteurs", () => {
    const failures: string[] = [];
    const pairs = statsOf(paged);
    for (const [stats, list] of pairs) {
      if (!list) {
        failures.push(
          `${stats.path} : aucune liste appariée (attendu ${stats.path.slice(0, -6)} ou …/list)`,
        );
        continue;
      }
      if (list.page!.search && !stats.page!.search) {
        failures.push(
          `${list.path} cherche, ${stats.path} non — la barre filtrerait le tableau en figeant les cartes`,
        );
      }
    }
    expect(failures, "liste et compteurs désaccordés").to.deep.equal([]);
    // Garde anti-banc-vide : sans elle, une régression qui casse l'appariement
    // rendrait ce test vert sur zéro itération.
    expect(
      pairs.length,
      "aucun endpoint de compteurs publié",
    ).to.be.greaterThan(3);
  });

  it("la RECHERCHE déplace les compteurs — un `q` accepté n'est jamais JETÉ", async () => {
    // Le test précédent vérifie la DÉCLARATION, celui-ci l'EFFET : un endpoint
    // peut publier `search: true`, répondre 200 et jeter le terme. Un terme sans
    // correspondance doit vider les compteurs, pas les laisser inchangés.
    const IMPROBABLE = "zzz-aucune-correspondance-zzz";
    const failures: string[] = [];
    let proven = 0;
    for (const endpoint of paged) {
      if (!endpoint.page!.search) continue;
      if (Object.keys(endpoint.page!.facets).length === 0) continue;
      const before = await req("GET", endpoint.path, auth());
      const total = (before.body as { total?: number | null })?.total;
      // Ressource vide, ou backend qui ne sait pas compter (`null`) : rien à
      // prouver ici — le comptage n'a pas de valeur à faire bouger.
      if (before.status !== 200 || typeof total !== "number" || total === 0) {
        continue;
      }
      const after = await req(
        "GET",
        `${endpoint.path}?q=${IMPROBABLE}`,
        auth(),
      );
      if (after.status !== 200) {
        failures.push(
          `${endpoint.path} publie search=true et répond ${after.status}`,
        );
        continue;
      }
      const counts = after.body as Record<string, number | null>;
      // `null` = « ce backend ne sait pas compter » — une réponse honnête, pas
      // un compteur sourd. Seul un nombre non nul dénonce un terme jeté.
      const restants = Object.entries(counts).filter(
        ([, v]) => v !== 0 && v !== null,
      );
      if (restants.length > 0) {
        failures.push(
          `${endpoint.path} : ${total} avant, et ${restants
            .map(([k, v]) => `${k}=${v}`)
            .join(", ")} sur un terme sans correspondance`,
        );
        continue;
      }
      proven += 1;
    }
    expect(failures, "compteurs sourds à la recherche").to.deep.equal([]);
    expect(
      proven,
      "aucun endpoint de compteurs n'a pu être ÉPROUVÉ (collections vides ?) — " +
        "ce test ne prouve alors rien",
    ).to.be.greaterThan(0);
  });
});

// ── LE JOURNAL — un critère invalide se REFUSE, il ne rend pas TOUT ───────────
// `SyslogAdminApi` était le dernier data plane à lire sa query à la main. Chaque
// valeur qu'il ne comprenait pas laissait le critère vide : `?severity=CRITICAL`
// (au lieu de `CRITIC`) rendait le journal ENTIER sous un 200 — la réponse qu'un
// exploitant lit comme « aucune erreur critique ».

describe("Data plane syslog — le vocabulaire est clos", () => {
  const SEARCH = "/nodefony/syslog/api/logs/search";

  const cases: [string, string][] = [
    ["severty=ERROR", "un paramètre que personne ne lit"],
    ["severity=CRITICAL", "CRITIC, jamais CRITICAL"],
    ["protocol=grpc", "hors énumération"],
    ["flow=nimporte", "étape inconnue"],
    ["from=hier", "borne non entière"],
    ["order=payload:ASC", "champ non triable"],
  ];
  for (const [query, why] of cases) {
    it(`refuse \`?${query}\` (${why})`, async () => {
      const r = await req("GET", `${SEARCH}?limit=5&${query}`, auth());
      expect(r.status).to.equal(400);
    });
  }

  it("TÉMOIN : la même lecture sans le critère fautif rend une page", async () => {
    // Sans ce témoin, les refus ci-dessus passeraient aussi si l'endpoint était
    // simplement cassé.
    const r = await req("GET", `${SEARCH}?limit=5`, auth());
    expect(r.status).to.equal(200);
    expect((r.body as { rows: unknown[] }).rows.length).to.be.greaterThan(0);
  });

  it("multi-valeurs : les DEUX sévérités comptent, pas seulement la première", async () => {
    // Le défaut nommé du chantier : `parseFilters` ne lisait que la première
    // valeur. Un seul total ne le prouve pas — il faut comparer.
    //
    // ⚠️ Les deux sévérités sont DÉCOUVERTES dans le journal, jamais supposées.
    // La version qui exigeait `INFO` et `DEBUG` en dur comptait sur des entrées
    // écrites INCIDEMMENT par les autres cas de la suite : en développement il y
    // en a, en PRODUCTION le niveau de journal n'émet aucun `DEBUG`. Le job
    // « Tests intégration (Node 26.x / production) » est resté rouge SEPT runs
    // d'affilée sur cette seule ligne — invisible à côté de seize jobs verts, ce
    // qui en faisait un gate que plus personne ne lisait. Un test ne se fonde
    // pas sur une donnée qu'il ne produit pas et ne constate pas.
    const total = async (q: string): Promise<number> => {
      const r = await req("GET", `${SEARCH}?limit=1&${q}`, auth());
      expect(r.status, `?${q}`).to.equal(200);
      return (r.body as { total: number }).total;
    };
    const page = await req("GET", `${SEARCH}?limit=100`, auth());
    expect(page.status).to.equal(200);
    const presentes = [
      ...new Set(
        (page.body as { rows: { severityName: string }[] }).rows.map(
          (r) => r.severityName,
        ),
      ),
    ];
    // Moins de deux sévérités distinctes : le OU n'a rien à unir, et un vert
    // n'aurait rien mesuré. On ÉCHOUE en nommant ce qu'on a trouvé — un décor
    // muet se diagnostique, il ne se contourne pas.
    expect(
      presentes.length,
      `le OU exige deux sévérités distinctes ; trouvé : ${presentes.join(", ") || "aucune"}`,
    ).to.be.at.least(2);
    const [a, b] = presentes as [string, string];
    const info = await total(`severity=${a}`);
    const debug = await total(`severity=${b}`);
    const both = await total(`severity=${a}&severity=${b}`);
    expect(info, `le journal doit contenir des ${a}`).to.be.greaterThan(0);
    expect(debug, `le journal doit contenir des ${b}`).to.be.greaterThan(0);
    // Le journal VIT (chaque requête en écrit) : on ne peut pas exiger l'égalité
    // stricte de la somme, seulement que le OU dépasse chaque terme.
    expect(both, "le OU doit dépasser chaque sévérité seule").to.be.greaterThan(
      Math.max(info, debug),
    );
  });

  it("un filtre honoré RESTREINT — sinon il ne filtre rien", async () => {
    const all = await req("GET", `${SEARCH}?limit=1`, auth());
    const filtered = await req("GET", `${SEARCH}?limit=1&flow=ws-open`, auth());
    expect(filtered.status).to.equal(200);
    expect(
      (filtered.body as { total: number }).total,
      "un filtre qui rend autant que la collection entière ne filtre pas",
    ).to.be.lessThan((all.body as { total: number }).total);
  });

  it("l'ordre est HONORÉ : ASC et DESC ne commencent pas au même log", async () => {
    const first = async (dir: string): Promise<number> => {
      const r = await req(
        "GET",
        `${SEARCH}?limit=1&order=timeStamp:${dir}`,
        auth(),
      );
      expect(r.status).to.equal(200);
      return (r.body as { rows: { uid: number }[] }).rows[0]!.uid;
    };
    const asc = await first("ASC");
    const desc = await first("DESC");
    expect(asc, "ASC doit partir du log le plus ANCIEN").to.be.lessThan(desc);
  });
});

// ── FILET DE ZONE — la zone d'administration exige un rôle PAR DÉFAUT ────────
//
// La zone `nodefony-admin` n'exigeait qu'une SESSION : toute route qu'elle
// couvre et que personne n'avait pensé à garder était servie à n'importe quel
// compte authentifié. Mesuré sur le wire avant le correctif, en `ROLE_USER` :
// `GET /nodefony/studio/api/realtime/info` → **200**.
//
// Le filet applique le rôle de la zone à ce qui ne décide PAS de sa propre
// autorisation. Les trois dispenses — garde d'action, pont du plan
// d'administration (rôle par point d'entrée), court-circuit du firewall — sont
// ce qui laisse exister un point d'entrée ouvert à son propriétaire dans une
// zone par ailleurs fermée. Logique pure : `unit/areaAuthorizationDefault.test.ts`.

/** Le plan d'administration : `/nodefony/<ns>/api(/…)`, le pattern de la zone. */
const PLAN_ADMIN = /^\/nodefony\/[^/]+\/api(\/|$)/u;

/**
 * Chemins qu'un compte SANS rôle d'administration doit malgré tout atteindre,
 * et que l'inventaire ne suffit pas à reconnaître.
 *
 * Ce qui court-circuite le firewall (`bypassFirewall`) est écarté par le
 * filtre : l'inventaire le PORTE, donc c'est dérivé du code et ça ne peut pas
 * diverger — c'est ainsi que `security/api/auth/me` (« ces routes SONT le
 * mécanisme d'auth ») et `security/api/oauth2/providers` (« découverte
 * publique », l'écran de connexion liste les fournisseurs avant toute
 * connexion) sortent d'eux-mêmes.
 *
 * Restent ceux que rien ne distingue de l'extérieur : le self-service du plan
 * d'administration, dont le rôle résolu est vide (`public: true`), et la
 * vivacité, qui a sa propre zone anonyme. Chaque entrée est une déclaration du
 * code — jamais une tolérance ajoutée pour faire passer le test.
 */
const JOIGNABLES_SANS_ROLE = new Set([
  "/nodefony/kernel/api/livez", // vivacité — zone anonyme dédiée (sondes k8s)
  "/nodefony/user/api/me", // self — mon compte
  "/nodefony/http/api/sessions/mine", // self — mes sessions
  "/nodefony/security/api/keys", // self — mes clés personnelles (porteur courant)
  "/nodefony/security/api/keys/capabilities", // self — les scopes que je peux demander
  "/nodefony/security/api/totp/status", // self — l'état de MON second facteur
  "/nodefony/security/api/webauthn/credentials", // self — mes passkeys (porteur courant)
]);
// Les trois autres routes TOTP (`enroll`, `confirm`, `disable`) n'y figurent pas
// parce qu'elles sont en POST : le balayage ne frappe que les lectures. Elles
// portent la même dispense de zone, pour la même raison — le sujet est toujours
// l'utilisateur courant, jamais un paramètre.
// `user/api/me/profile` n'y figure pas : c'est une MUTATION (405 en GET), et le
// balayage ci-dessous ne frappe que les lectures. L'y avoir écrit par symétrie
// a été attrapé par la garde qui suit, à sa toute première exécution.

interface RouteMontee {
  path: string;
  methods: string[];
  bypassFirewall: boolean;
}

describe("Plan d'administration — rôle exigé PAR DÉFAUT (filet de zone)", () => {
  let userCookie = "";
  let routes: RouteMontee[] = [];

  beforeAll(async () => {
    userCookie = await loginCookie("user", "secret-de-dev-42");
    expect(userCookie, "login user (fixture dev) doit réussir").to.not.equal(
      "",
    );
    // L'inventaire vient du SERVEUR : les routes réellement montées, pas une
    // liste écrite ici — qui se périmerait au premier module ajouté.
    const r = await req("GET", "/nodefony/framework/api/routes", auth());
    expect(r.status, "inventaire des routes montées").to.equal(200);
    const brut = r.body as RouteMontee[] | { rows?: RouteMontee[] };
    routes = Array.isArray(brut) ? brut : (brut.rows ?? []);
    expect(
      routes.length,
      "l'inventaire ne doit pas être vide",
    ).to.be.greaterThan(0);
  });

  it("l'inventaire contient bien des routes du plan d'administration", () => {
    const duPlan = routes.filter((r) => PLAN_ADMIN.test(r.path));
    // Sans cette borne, un inventaire vide ou mal filtré rendrait le test
    // suivant VERT sans avoir rien frappé — le faux vert le plus courant.
    expect(
      duPlan.length,
      "routes du plan d'administration montées",
    ).to.be.greaterThan(10);
  });

  it("AUCUNE route du plan n'est servie à un compte sans rôle d'administration", async () => {
    const cibles = routes.filter(
      (r) =>
        PLAN_ADMIN.test(r.path) &&
        r.methods.includes("GET") &&
        !r.path.includes("{") && // pas de paramètre à inventer
        !r.bypassFirewall && // déclaré hors firewall par le code lui-même
        !JOIGNABLES_SANS_ROLE.has(r.path),
    );
    expect(cibles.length, "cibles à frapper").to.be.greaterThan(5);
    const servies: string[] = [];
    for (const route of cibles) {
      const r = await req("GET", route.path, { cookie: userCookie });
      // 401 (pas d'identité reconnue) et 403 (identité sans droits) sont deux
      // refus ; 404 aussi (la route existe mais rend vide) — ce qui est refusé
      // ici, c'est qu'un contenu d'administration SORTE.
      if (r.status === 200) servies.push(`${route.path} → 200`);
    }
    expect(
      servies,
      `routes d'administration ouvertes à un ROLE_USER :\n${servies.join("\n")}`,
    ).to.deep.equal([]);
  });

  // Une liste d'exceptions écrite à la main pourrit : une entrée y survit à la
  // route qu'elle désignait, et personne ne s'en aperçoit — l'exception se met
  // alors à couvrir autre chose, ou plus rien. Le serveur tranche.
  it("chaque exception écrite à la main désigne une route montée ET joignable", async () => {
    const montees = new Set(routes.map((r) => r.path));
    for (const path of JOIGNABLES_SANS_ROLE) {
      expect(
        montees.has(path),
        `exception périmée : ${path} n'est plus montée`,
      ).to.equal(true);
      const r = await req("GET", path, { cookie: userCookie });
      expect(
        r.status,
        `exception injustifiée : ${path} n'est PAS joignable sans rôle`,
      ).to.equal(200);
    }
  });

  it("le refus est un 403 — authentifié, mais pas autorisé (jamais un 401)", async () => {
    const r = await req("GET", "/nodefony/studio/api/realtime/info", {
      cookie: userCookie,
    });
    expect(r.status).to.equal(403);
  });

  // Le self-service survit à la fermeture : c'est la DISPENSE du pont
  // d'administration. Sans elle, un utilisateur ne pourrait plus voir son
  // propre compte ni ses propres sessions dans une zone fermée.
  it("le self-service reste joignable en ROLE_USER (dispense du pont)", async () => {
    for (const path of [
      "/nodefony/user/api/me",
      "/nodefony/http/api/sessions/mine",
    ]) {
      const r = await req("GET", path, { cookie: userCookie });
      expect(r.status, `GET ${path} en ROLE_USER`).to.equal(200);
    }
  });

  // Et la garde d'action survit aussi : `/nodefony/studio/api/stats` est
  // réservée à l'exploitant (`ROLE_SUPERVISOR`), pas à l'administrateur de la
  // plateforme. Si la zone écrasait cette garde, la page de supervision
  // deviendrait inatteignable pour qui elle a été écrite.
  it("une garde d'action garde la main : ROLE_SUPERVISOR seul atteint /stats", async () => {
    const identifiant = "supervisor-zone-probe";
    const cree = await req("POST", "/nodefony/user/api/users", auth(), {
      identifier: identifiant,
      plainPassword: "secret-probe",
      roles: ["ROLE_SUPERVISOR"],
    });
    expect(
      [201, 409],
      `création du compte de sonde (status ${cree.status})`,
    ).to.include(cree.status);
    const cookieSup = await loginCookie(identifiant, "secret-probe");
    expect(cookieSup, "login du compte de sonde").to.not.equal("");
    const stats = await req("GET", "/nodefony/studio/api/stats", {
      cookie: cookieSup,
    });
    expect(
      stats.status,
      "un ROLE_SUPERVISOR sans ROLE_NODEFONY_ADMIN doit atteindre /stats",
    ).to.equal(200);
    // Contrôle jumeau : le MÊME compte reste refusé là où la zone s'applique.
    const info = await req("GET", "/nodefony/studio/api/realtime/info", {
      cookie: cookieSup,
    });
    expect(
      info.status,
      "le même compte n'atteint PAS une route non gardée de la zone",
    ).to.equal(403);
  });

  // Le flux de connexion vit DANS la zone qu'il sert : s'il en héritait le
  // rôle, il faudrait être connecté pour pouvoir se connecter.
  it("la connexion reste possible — le flux d'auth n'hérite pas du rôle", async () => {
    const frais = await loginCookie("user", "secret-de-dev-42");
    expect(
      frais,
      "un compte sans rôle d'administration peut se connecter",
    ).to.not.equal("");
  });
});
