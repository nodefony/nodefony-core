/// <reference types="node" />
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  ADMIN_DEFAULT_ROLE,
  ADMIN_SCOPE_APIKEYS_WRITE,
  ADMIN_SCOPE_LOGS_WRITE,
  ADMIN_SCOPE_READ,
  ADMIN_SCOPE_SESSIONS_WRITE,
  ADMIN_SCOPE_USERS_WRITE,
  ADMIN_SCOPE_WEBHOOKS_WRITE,
  ADMIN_SCOPE_WRITE,
  ADMIN_WRITE_SCOPES,
  type IAdminApi,
  type IAdminRequest,
  type IMcpCaller,
} from "nodefony";
import { callMcpTool, collectMcpTools } from "@nodefony/ai";
import { selectBuiltinMcpTools } from "../nodefony/mcp/tools";

/**
 * RED-TEAM — les outils d'ÉCRITURE de la porte MCP.
 *
 * Un agent peut se tromper, ou obéir à un texte piégé qu'il vient de lire. Ce
 * que la suite garde : il ne voit que les pouvoirs cochés sur sa clé, et un
 * pouvoir coché ne fait RIEN de plus que ce que son nom dit.
 */

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const TOOL_KEYS = [
  "user_state",
  "session_revoke",
  "apikey_revoke",
  "webhook_toggle",
  "log_level",
];

/** L'outil de chaque droit — la carte que l'auteur a approuvée. */
const TOOL_OF: Readonly<Record<string, string>> = {
  [ADMIN_SCOPE_USERS_WRITE]: "nodefony_user_state",
  [ADMIN_SCOPE_SESSIONS_WRITE]: "nodefony_session_revoke",
  [ADMIN_SCOPE_APIKEYS_WRITE]: "nodefony_apikey_revoke",
  [ADMIN_SCOPE_WEBHOOKS_WRITE]: "nodefony_webhook_toggle",
  [ADMIN_SCOPE_LOGS_WRITE]: "nodefony_log_level",
};

interface ICall {
  route: string;
  params: IAdminRequest["params"];
  body: unknown;
  user: unknown;
}

let calls: ICall[] = [];

/** Un plan d'administration qui note ce qu'il reçoit, et répond comme le vrai. */
function api(
  namespace: string,
  endpoints: readonly [
    method: "GET" | "POST" | "PATCH",
    path: string,
    reply: (request: IAdminRequest) => unknown,
  ][],
): IAdminApi {
  return {
    adminNamespace: namespace,
    adminDescriptor: () => ({ label: namespace }),
    adminEndpoints: () =>
      endpoints.map(([method, route, reply]) => ({
        path: route,
        method,
        summary: route,
        handler: (request: IAdminRequest) => {
          calls.push({
            route: `${method} ${namespace}/${route}`,
            params: request.params,
            body: request.body,
            user: request.user,
          });
          return reply(request);
        },
      })),
  };
}

const account = {
  id: "7",
  identifier: "bob",
  roles: ["ROLE_USER"],
  enabled: false,
  locked: false,
  email: "bob@example.test",
};

const broker = {
  list: () => [
    api("user", [
      ["GET", "users/{id}", () => account],
      [
        "PATCH",
        "users/{id}",
        (request) =>
          // La garde du vrai producteur : `id` de l'acteur face à la cible.
          (request.user as { id?: string } | null)?.id === request.params.id
            ? { status: 409, body: { error: "cannot disable own account" } }
            : account,
      ],
    ]),
    api("http", [
      ["POST", "sessions/{ref}/revoke", () => ({ ok: true })],
      ["POST", "sessions/revoke-user/{identifier}", () => ({ count: 3 })],
    ]),
    api("security", [
      [
        "POST",
        "apikeys/{id}/revoke",
        (request) =>
          request.params.id === "k1"
            ? { key: { id: "k1", name: "robot", subject: "bob" } }
            : { status: 404, body: { error: "not found" } },
      ],
      [
        "PATCH",
        "webhooks/{id}",
        () => ({ id: "w1", enabled: false, url: "https://interne.test/x" }),
      ],
    ]),
    api("kernel", [["PATCH", "log/level", () => ({ level: "DEBUG" })]]),
  ],
};

const modules = {
  devkit: {
    getModuleName: () => "@nodefony/devkit",
    getMcpTools: () =>
      selectBuiltinMcpTools(TOOL_KEYS, {
        broker,
        commands: () => [],
        projectRoot: REPO_ROOT,
        getProfiler: () => undefined,
      }),
  },
};

const bearer = (
  scopes: readonly string[],
  subject = "alice",
  roles: readonly string[] = [],
): IMcpCaller => ({ authenticated: true, subject, scopes, roles });

const visible = (caller: IMcpCaller): string[] =>
  collectMcpTools({ modules, caller }).map((tool) => tool.name);

async function call(
  name: string,
  args: Record<string, unknown>,
  caller: IMcpCaller,
): Promise<{ served: boolean; isError: boolean; text: string }> {
  const result = await callMcpTool(
    name,
    args,
    collectMcpTools({ modules, caller }),
    caller,
  );
  const first = result?.content[0];
  return {
    served: result !== null,
    isError: result?.isError === true,
    text: first !== undefined && "text" in first ? first.text : "",
  };
}

beforeEach(() => {
  calls = [];
});

describe("qui VOIT un outil d'écriture", () => {
  it("CONTRÔLE POSITIF — chaque droit montre son outil, et lui seul", () => {
    expect(Object.keys(TOOL_OF).sort()).toEqual([...ADMIN_WRITE_SCOPES].sort());
    for (const [scope, tool] of Object.entries(TOOL_OF)) {
      expect(visible(bearer([scope])), scope).toEqual([tool]);
    }
  });

  it.each([
    [
      "une clé d'AVANT (lecture et « admin:write »), administrateur compris",
      bearer([ADMIN_SCOPE_READ, ADMIN_SCOPE_WRITE], "alice", [
        ADMIN_DEFAULT_ROLE,
      ]),
    ],
    [
      "l'opérateur d'une porte non protégée",
      { authenticated: false, scopes: [], roles: [ADMIN_DEFAULT_ROLE] },
    ],
    ["un anonyme", { authenticated: false, scopes: [], roles: [] }],
    [
      "un anonyme qui porterait tous les droits",
      { authenticated: false, scopes: ADMIN_WRITE_SCOPES, roles: [] },
    ],
  ] as const)("🔴 %s n'en voit aucun", (_, caller) => {
    expect(visible(caller)).toEqual([]);
  });

  it("🔴 viser par son nom l'outil d'un AUTRE droit ne l'exécute pas", async () => {
    const reply = await call(
      "nodefony_user_state",
      { id: "7", action: "disable" },
      bearer([ADMIN_SCOPE_WEBHOOKS_WRITE]),
    );
    expect(reply.served).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("nodefony_user_state — l'état du compte, rien d'autre", () => {
  const caller = bearer([ADMIN_SCOPE_USERS_WRITE]);

  it.each([
    ["enable", { enabled: true }],
    ["disable", { enabled: false }],
    ["lock", { locked: true }],
    ["unlock", { locked: false }],
  ])(
    "%s envoie exactement %j, et rend l'état sans le reste",
    async (action, body) => {
      const reply = await call(
        "nodefony_user_state",
        { id: "7", action },
        caller,
      );
      expect(reply.isError).toBe(false);
      expect(calls.at(-1)).toMatchObject({
        route: "PATCH user/users/{id}",
        params: { id: "7" },
      });
      expect(calls.at(-1)?.body).toEqual(body);
      expect(JSON.parse(reply.text)).toEqual({
        id: "7",
        identifier: "bob",
        enabled: false,
        locked: false,
      });
    },
  );

  it.each([
    ["un rôle", { roles: [ADMIN_DEFAULT_ROLE] }],
    ["un mot de passe", { password: "x" }],
    ["une identité", { identifier: "root" }],
  ])(
    "🔴 %s glissé dans l'appel : refusé, rien n'est modifié",
    async (_, extra) => {
      const reply = await call(
        "nodefony_user_state",
        { id: "7", action: "enable", ...extra },
        caller,
      );
      expect(reply.isError).toBe(true);
      expect(calls).toEqual([]);
    },
  );

  it.each([["delete"], ["__proto__"], ["constructor"], [["disable"]], [null]])(
    "🔴 une action hors liste (%j) : refusée avant tout appel",
    async (action) => {
      const reply = await call(
        "nodefony_user_state",
        { id: "7", action },
        caller,
      );
      expect(reply.isError).toBe(true);
      expect(calls).toEqual([]);
    },
  );

  it("🔴 le compte propriétaire de la clé ne peut pas se couper lui-même", async () => {
    // Le jeton nomme « bob » ; le plan compare des `id`. Sans la
    // correspondance, la garde du producteur ne verrait rien.
    const reply = await call(
      "nodefony_user_state",
      { id: "7", action: "disable" },
      bearer([ADMIN_SCOPE_USERS_WRITE], "bob"),
    );
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("409");
  });

  it("la trace nomme le porteur de la clé", async () => {
    await call("nodefony_user_state", { id: "7", action: "lock" }, caller);
    expect(calls.at(-1)?.user).toMatchObject({ identifier: "alice" });
  });
});

describe("nodefony_session_revoke", () => {
  const caller = bearer([ADMIN_SCOPE_SESSIONS_WRITE]);

  it("une session, ou toutes celles d'un compte", async () => {
    const one = await call(
      "nodefony_session_revoke",
      { ref: "sess_a" },
      caller,
    );
    expect(JSON.parse(one.text)).toEqual({ ref: "sess_a", revoked: true });
    const all = await call(
      "nodefony_session_revoke",
      { identifier: "bob" },
      caller,
    );
    expect(JSON.parse(all.text)).toEqual({ identifier: "bob", revoked: 3 });
    expect(calls.map((c) => [c.route, c.params])).toEqual([
      ["POST http/sessions/{ref}/revoke", { ref: "sess_a" }],
      ["POST http/sessions/revoke-user/{identifier}", { identifier: "bob" }],
    ]);
  });

  it.each([
    [{}],
    [{ ref: "a", identifier: "bob" }],
    [{ ref: "" }],
    [{ ref: 3 }],
  ])("🔴 %j : ambigu ou vide, rien n'est fermé", async (args) => {
    const reply = await call("nodefony_session_revoke", args, caller);
    expect(reply.isError).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe("nodefony_apikey_revoke", () => {
  const caller = bearer([ADMIN_SCOPE_APIKEYS_WRITE]);

  it("révoque la clé nommée par son identifiant", async () => {
    const reply = await call("nodefony_apikey_revoke", { id: "k1" }, caller);
    expect(JSON.parse(reply.text)).toEqual({ id: "k1", revoked: true });
  });

  it("🔴 la clé elle-même, collée à la place de l'identifiant, n'est pas répétée", async () => {
    const reply = await call(
      "nodefony_apikey_revoke",
      { id: "nf_FAUSSE_CLE_DE_TEST" },
      caller,
    );
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("404");
    expect(reply.text).not.toContain("nf_FAUSSE");
  });
});

describe("nodefony_webhook_toggle", () => {
  const caller = bearer([ADMIN_SCOPE_WEBHOOKS_WRITE]);

  it("n'envoie que `enabled`, et ne rend pas l'adresse", async () => {
    const reply = await call(
      "nodefony_webhook_toggle",
      { id: "w1", enabled: false },
      caller,
    );
    expect(calls[0]?.body).toEqual({ enabled: false });
    expect(JSON.parse(reply.text)).toEqual({ id: "w1", enabled: false });
  });

  it.each([
    [{ id: "w1", enabled: "false" }],
    [{ id: "w1" }],
    [{ id: "w1", enabled: true, url: "https://pirate.test" }],
  ])("🔴 %j : refusé, rien n'est modifié", async (args) => {
    const reply = await call("nodefony_webhook_toggle", args, caller);
    expect(reply.isError).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe("nodefony_log_level", () => {
  const caller = bearer([ADMIN_SCOPE_LOGS_WRITE]);

  it("traduit les minutes, et laisse le défaut au producteur", async () => {
    await call(
      "nodefony_log_level",
      { module: "firewall", level: "DEBUG", minutes: 5 },
      caller,
    );
    await call(
      "nodefony_log_level",
      { module: "firewall", level: "off" },
      caller,
    );
    expect(calls.map((c) => c.body)).toEqual([
      { module: "firewall", level: "DEBUG", ttlMs: 300_000 },
      { module: "firewall", level: "off" },
    ]);
  });

  it.each([[0], [61], [1.5], ["5"], [Number.POSITIVE_INFINITY]])(
    "🔴 une durée de %j minutes : refusée",
    async (minutes) => {
      const reply = await call(
        "nodefony_log_level",
        { module: "firewall", level: "DEBUG", minutes },
        caller,
      );
      expect(reply.isError).toBe(true);
      expect(calls).toEqual([]);
    },
  );
});
