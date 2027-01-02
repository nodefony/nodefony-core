import { describe, expect, it } from "vitest";
import {
  ADMIN_SCOPE_READ,
  ADMIN_SCOPE_WRITE,
  BootConfigurationError,
  type IAccessKeyVerifier,
  type IAccessPrincipal,
} from "nodefony";
import { defineMcpGate, mcpText } from "../index";
import type { IMcpGateResponse, IMcpGateRuntime } from "../index";

/**
 * Une clé d'API à la porte MCP (#1063) — refusée par défaut, jugée par le
 * registre des clés et par lui seul, jamais écrite dans le journal.
 */

const RESOURCE = "https://app.example/nodefony/mcp";
const KEY = "nf_SECRET_DE_LA_CLE";

const gate = (apiKeys?: boolean, anonymous = false) =>
  defineMcpGate({
    authorization: {
      authorizationServers: ["https://auth.example"],
      resource: RESOURCE,
      anonymous,
      ...(apiKeys === undefined ? {} : { apiKeys }),
    },
    tools: [
      {
        name: "lire",
        description: "lecture",
        inputSchema: { type: "object", properties: {} },
        scopes: [ADMIN_SCOPE_READ],
        handler: () => mcpText("lu"),
      },
      {
        name: "ecrire",
        description: "écriture",
        inputSchema: { type: "object", properties: {} },
        scopes: [ADMIN_SCOPE_WRITE],
        handler: () => mcpText("écrit"),
      },
    ],
  });

interface IDecor {
  runtime: IMcpGateRuntime;
  /** Ce que chaque vérificateur a reçu. */
  keys: unknown[][];
  tokens: unknown[][];
  lines: string[];
}

function decor(
  verdict: IAccessPrincipal | null | Error = {
    issuer: "nodefony:apikey",
    subject: "admin",
    scopes: [ADMIN_SCOPE_READ],
  },
): IDecor {
  const keys: unknown[][] = [];
  const tokens: unknown[][] = [];
  const lines: string[] = [];
  const keyVerifier: IAccessKeyVerifier = {
    recognizes: (value) => value.startsWith("nf_"),
    verify: async (...args) => {
      keys.push(args);
      if (verdict instanceof Error) throw verdict;
      return verdict;
    },
  };
  return {
    keys,
    tokens,
    lines,
    runtime: {
      keyVerifier,
      verifier: async (...args) => {
        tokens.push(args);
        return null;
      },
      log: (message, severity) => lines.push(`${severity} ${message}`),
    },
  };
}

const call = (name: string, credential: string) => ({
  body: {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: {} },
  },
  remoteAddress: "127.0.0.1",
  userAgent: "robot/1",
  authorization: `Bearer ${credential}`,
});

const statusOf = (r: IMcpGateResponse): number =>
  r.kind === "stream" ? 0 : r.status;

describe("porte MCP — clé d'API", () => {
  it("🔴 une clé liée à la porte est servie, avec sa provenance pour l'audit", async () => {
    const d = decor();
    const res = await gate(true).respond(call("lire", KEY), d.runtime);
    expect(statusOf(res)).toBe(200);
    expect(JSON.stringify(res)).toContain("lu");
    expect(d.keys).toEqual([
      [KEY, [RESOURCE], { ip: "127.0.0.1", userAgent: "robot/1" }],
    ]);
    // Une clé ne part jamais vers un émetteur de jetons.
    expect(d.tokens).toEqual([]);
  });

  it("🔴 par défaut la porte n'accepte AUCUNE clé : le registre n'est pas consulté", async () => {
    const d = decor();
    const res = await gate().respond(call("lire", KEY), d.runtime);
    expect(statusOf(res)).toBe(401);
    expect(d.keys).toEqual([]);
  });

  it("🔴 une clé refusée reçoit le 401 et le défi RFC 9728", async () => {
    const res = await gate(true).respond(
      call("lire", KEY),
      decor(null).runtime,
    );
    expect(statusOf(res)).toBe(401);
    expect(
      res.kind === "json" ? res.headers?.["WWW-Authenticate"] : "",
    ).toContain("/.well-known/oauth-protected-resource/nodefony/mcp");
  });

  it("🔴 un outil hors de ses scopes n'est pas servi", async () => {
    const res = await gate(true).respond(call("ecrire", KEY), decor().runtime);
    expect(JSON.stringify(res)).not.toContain("écrit");
  });

  it("un jeton garde son chemin : le registre des clés n'est pas lu", async () => {
    const d = decor();
    await gate(true).respond(call("lire", "eyJ.a.b"), d.runtime);
    expect(d.keys).toEqual([]);
    expect(d.tokens).toHaveLength(1);
  });

  it("🔴 registre en panne : 503, jamais un accès ni un « clé refusée »", async () => {
    const res = await gate(true).respond(
      call("lire", KEY),
      decor(new Error("base injoignable")).runtime,
    );
    expect(statusOf(res)).toBe(503);
  });

  it("🔴 ni la clé ni son préfixe n'entrent au journal, dans aucun verdict", async () => {
    for (const verdict of [undefined, null, new Error("panne")]) {
      for (const anonymous of [false, true]) {
        const d = decor(verdict);
        await gate(true, anonymous).respond(call("lire", KEY), d.runtime);
        expect(d.lines.join("\n")).not.toContain("nf_");
      }
    }
  });

  it("🔴 aucun registre de clés posé : dit une fois, et la clé est refusée", async () => {
    const d = decor();
    const runtime = { ...d.runtime, keyVerifier: undefined };
    const subject = gate(true);
    const res = await subject.respond(call("lire", KEY), runtime);
    await subject.respond(call("lire", KEY), runtime);
    expect(statusOf(res)).toBe(401);
    expect(
      d.lines.filter((l) => l.startsWith("WARNING") && l.includes("apiKeys")),
    ).toHaveLength(1);
  });

  it("🔴 une clé refusée ne coûte qu'UNE lecture, même sur plusieurs adresses", async () => {
    const d = decor(null);
    const other = "https://app.example/mcp";
    const subject = defineMcpGate({
      authorization: {
        authorizationServers: ["https://auth.example"],
        resource: RESOURCE,
        additionalResources: [other],
        apiKeys: true,
      },
      tools: [],
    });
    const res = await subject.respond(call("lire", KEY), d.runtime);
    expect(statusOf(res)).toBe(401);
    expect(d.keys.map((args) => args[1])).toEqual([[RESOURCE, other]]);
  });

  it("🔴 porte à clés seules : un autre porteur reçoit 401, pas 503 ni CRITIC", async () => {
    const d = decor();
    const runtime = { ...d.runtime, verifier: undefined };
    const res = await gate(true).respond(call("lire", "eyJ.a.b"), runtime);
    expect(statusOf(res)).toBe(401);
    expect(d.lines.join("\n")).not.toContain("CRITIC");
    expect(statusOf(await gate(true).respond(call("lire", KEY), runtime))).toBe(
      200,
    );
  });

  it("🔴 la trace d'un appel nomme la clé qui a servi, sans sa valeur", async () => {
    const d = decor({
      issuer: "nodefony:apikey",
      subject: "admin",
      scopes: [ADMIN_SCOPE_READ],
      tokenId: "id-de-la-cle",
    });
    await gate(true).respond(call("lire", KEY), d.runtime);
    const trace = d.lines.find((l) => l.startsWith("INFO"));
    expect(trace).toContain("appelant admin · justificatif id-de-la-cle");
    expect(trace).not.toContain(KEY);
  });

  it("la porte publie qu'elle accepte les clés — ce que lit la commande", () => {
    expect(gate(true).protectedResources()[0]?.acceptsAccessKeys).toBe(true);
    expect(gate().protectedResources()[0]?.acceptsAccessKeys).toBe(false);
  });

  it("🔴 la porte publie ses adresses secondaires — ce que lit l'avertissement « en clair »", () => {
    const subject = defineMcpGate({
      tools: [],
      authorization: {
        authorizationServers: ["https://auth.example"],
        resource: RESOURCE,
        additionalResources: ["http://app.example/mcp"],
      },
    });
    expect(subject.protectedResources()[0]?.additionalResources).toEqual([
      "http://app.example/mcp",
    ]);
  });

  it("🔴 `apiKeys: true` sur une porte non protégée arrête le démarrage", () => {
    expect(() =>
      defineMcpGate({ tools: [], authorization: { apiKeys: true } }),
    ).toThrow(BootConfigurationError);
  });
});
