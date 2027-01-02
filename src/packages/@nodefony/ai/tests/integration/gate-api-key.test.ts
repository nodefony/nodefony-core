/// <reference types="node" />
import https from "node:https";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Une clé d'API ouvre UNE porte MCP (#1063) — sur un SERVEUR RÉEL.
 *
 * La clé naît comme la console la crée (session de navigateur, puis
 * `POST …/keys` avec `audience`) et se présente à la porte protégée du module
 * `test`, qui refuse l'anonyme : un refus y est un 401, jamais un service
 * dégradé. Chaque clé émise est révoquée en fin de suite.
 *
 * Décor : le serveur de développement. Absent, la suite se saute en le DISANT.
 */

const HOST = { hostname: "127.0.0.1", port: 5152, rejectUnauthorized: false };
const GATE_PATH = "/nodefony/test/mcp-gate/secure";
const GATE = `http://localhost:5151${GATE_PATH}`;
const OTHER_GATE = "http://localhost:5151/nodefony/mcp";
const KEYS = "/nodefony/security/api/keys";

interface IReply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
}

function request(
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: unknown,
): Promise<IReply> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = https.request(
      {
        ...HOST,
        path,
        method,
        headers: {
          accept: "application/json, text/event-stream",
          ...(payload === undefined
            ? {}
            : {
                "content-type": "application/json",
                "content-length": String(Buffer.byteLength(payload)),
              }),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    req.setTimeout(8000, () => req.destroy(new Error("délai dépassé")));
    req.end(payload);
  });
}

/** Le cookie de session d'`admin`, ou la raison de son absence. */
async function login(): Promise<{ cookie: string } | { reason: string }> {
  try {
    const reply = await request(
      "POST",
      "/nodefony/security/api/auth/login",
      {},
      { username: "admin", password: "secret-de-dev-42" },
    );
    const cookie = reply.headers["set-cookie"]?.[0]?.split(";")[0];
    return cookie === undefined
      ? { reason: `connexion refusée (statut ${reply.status})` }
      : { cookie };
  } catch (error) {
    return {
      reason: `serveur injoignable : ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

const session = await login();
const reason = "reason" in session ? session.reason : null;
if (reason !== null) {
  process.stderr.write(
    `\n[ai gate-api-key] SUITE SAUTÉE — le décor manque :\n  - ${reason}\n\n`,
  );
}
const cookie = "cookie" in session ? session.cookie : "";
const issued: string[] = [];

interface ICreatedKey {
  id: string;
  token: string;
  audience: string[];
}

async function createKey(body: Record<string, unknown>): Promise<ICreatedKey> {
  const reply = await request("POST", KEYS, { cookie }, body);
  expect(reply.status, reply.text).toBe(201);
  const key: ICreatedKey = JSON.parse(reply.text);
  issued.push(key.id);
  return key;
}

const revoke = (id: string) => request("DELETE", `${KEYS}/${id}`, { cookie });

const callTool = (key: string, name = "gate_whoami") =>
  request(
    "POST",
    GATE_PATH,
    { authorization: `Bearer ${key}` },
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: {} },
    },
  );

function expectChallenge(reply: IReply): void {
  expect(reply.status, reply.text).toBe(401);
  expect(reply.headers["www-authenticate"]).toContain(
    `/.well-known/oauth-protected-resource${GATE_PATH}`,
  );
}

describe.skipIf(reason !== null)("porte MCP protégée — clé d'API", () => {
  let bound: ICreatedKey;

  beforeAll(async () => {
    bound = await createKey({
      name: "banc porte mcp",
      scopes: ["admin:read"],
      audience: GATE,
      expiresInDays: 1,
    });
  });

  afterAll(async () => {
    for (const id of issued) await revoke(id);
  });

  it("🔴 la clé liée à la porte appelle un outil, au nom de son porteur", async () => {
    expect(bound.audience).toEqual([GATE]);
    const reply = await callTool(bound.token);
    expect(reply.status, reply.text).toBe(200);
    const text: string = JSON.parse(reply.text).result.content[0].text;
    const seen = JSON.parse(text);
    expect(seen.caller.subject).toBe("admin");
    expect(seen.handler.identifier).toBe("admin");
    expect(seen.service.scopeGranted).toBe(true);
    // Le compte est administrateur, la clé ne porte que la lecture.
    expect(seen.service.writeGranted).toBe(false);
  });

  it("🔴 elle n'ouvre pas la zone `apikey` ordinaire de l'application", async () => {
    const reply = await request("GET", "/nodefony/test/m2m/whoami", {
      authorization: `Bearer ${bound.token}`,
    });
    expect(reply.status).toBe(401);
  });

  it("🔴 la clé d'une autre porte est refusée, avec le défi", async () => {
    const other = await createKey({
      name: "banc autre porte",
      scopes: ["admin:read"],
      audience: OTHER_GATE,
    });
    expectChallenge(await callTool(other.token));
  });

  it("🔴 une clé ordinaire est refusée, avec le défi", async () => {
    const plain = await createKey({
      name: "banc clé ordinaire",
      scopes: ["admin:read"],
    });
    expectChallenge(await callTool(plain.token));
  });

  it("🔴 une clé forgée est refusée, avec le défi", async () => {
    expectChallenge(await callTool(`${bound.token.slice(0, -4)}AAAA`));
  });

  it("🔴 une clé sans le scope de l'outil ne l'exécute pas", async () => {
    const weak = await createKey({
      name: "banc sans scope",
      scopes: ["orders:read"],
      audience: GATE,
    });
    const reply = await callTool(weak.token);
    expect(reply.text).not.toContain("handler");
  });

  it("🔴 révoquée, elle est refusée à l'appel suivant", async () => {
    const key = await createKey({
      name: "banc révocation",
      scopes: ["admin:read"],
      audience: GATE,
    });
    expect((await callTool(key.token)).status).toBe(200);
    expect((await revoke(key.id)).status).toBe(200);
    expectChallenge(await callTool(key.token));
  });
});
