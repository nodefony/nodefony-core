import { describe, it, expect } from "vitest";
import { PassThrough } from "node:stream";
import { ADMIN_SCOPE_READ, ADMIN_SCOPE_WRITE } from "nodefony";
import type { IAccessTokenVerifier, IMcpTool } from "nodefony";
import { defineMcpGate, mcpText, serveMcpStdio } from "../index";
import type {
  IMcpGateRequest,
  IMcpGateRuntime,
  McpGateSeverity,
} from "../index";
import { boundLogText } from "../nodefony/mcp/audit";

/**
 * La trace d'un appel d'outil : chaque `tools/call` servi par une porte — HTTP
 * comme stdio — écrit UNE ligne `INFO` qui nomme l'outil, l'issue, la durée, le
 * client DÉCLARÉ et l'appelant. L'identité déclarée est une donnée NON FIABLE
 * (spec MCP `2026-07-28`, `_meta`) : bornée, purgée, et sans effet sur le
 * service.
 */

const CLIENT_INFO = "io.modelcontextprotocol/clientInfo";
const RESOURCE = "https://app.example/nodefony/mcp";

function tool(name: string, extra: Partial<IMcpTool> = {}): IMcpTool {
  return {
    name,
    description: `outil ${name}`,
    inputSchema: { type: "object", properties: {} },
    handler: () => mcpText(`réponse de ${name}`),
    ...extra,
  };
}

interface ILogged {
  message: string;
  severity: McpGateSeverity;
}

/** Un environnement de porte qui garde son journal. */
function journal(extra: Partial<IMcpGateRuntime> = {}) {
  const lines: ILogged[] = [];
  const runtime: IMcpGateRuntime = {
    serverInfo: { name: "banc", version: "0.0.0" },
    log: (message, severity) => lines.push({ message, severity }),
    ...extra,
  };
  const infos = () =>
    lines.filter((l) => l.severity === "INFO").map((l) => l.message);
  return { runtime, lines, infos };
}

function callOf(
  name: string,
  meta?: Record<string, unknown>,
  id: number = 1,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: {}, ...(meta ? { _meta: meta } : {}) },
  };
}

/** Les caractères de contrôle restés dans une ligne (codes), pour un message lisible. */
function unsafeCodes(line: string): number[] {
  const found: number[] = [];
  for (let i = 0; i < line.length; i++) {
    const code = line.charCodeAt(i);
    if (
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0x2028 && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      found.push(code);
    }
  }
  return found;
}

function request(
  body: unknown,
  extra: Partial<IMcpGateRequest> = {},
): IMcpGateRequest {
  return { body, remoteAddress: "127.0.0.1", ...extra };
}

describe("trace d'un appel d'outil — porte HTTP", () => {
  it("client déclaré : UNE ligne INFO — outil, issue, durée, client, appelant", async () => {
    const { runtime, infos } = journal();
    const gate = defineMcpGate({ tools: [tool("shop_stock")] });
    await gate.respond(
      request(
        callOf("shop_stock", {
          [CLIENT_INFO]: { name: "claude-code", version: "2.1.0" },
        }),
      ),
      runtime,
    );
    const lines = infos();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /^MCP — outil « shop_stock » réussi en \d+\.\d ms · client claude-code 2\.1\.0 · appelant 127\.0\.0\.1$/,
    );
  });

  it("client sans `_meta` : « client non déclaré »", async () => {
    const { runtime, infos } = journal();
    const gate = defineMcpGate({ tools: [tool("shop_stock")] });
    await gate.respond(request(callOf("shop_stock")), runtime);
    expect(infos()[0]).toContain("· client non déclaré ·");
  });

  it("client de la révision PRÉCÉDENTE : présenté à `initialize` seulement, ses appels disent « non déclaré »", async () => {
    const { runtime, infos } = journal();
    const gate = defineMcpGate({ tools: [tool("shop_stock")] });
    await gate.respond(
      request({
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "sdk-1x", version: "1.0.0" },
        },
      }),
      runtime,
    );
    // Sans session, rien ne relie l'appel à la poignée de main.
    await gate.respond(request(callOf("shop_stock")), runtime);
    const lines = infos();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("· client non déclaré ·");
    expect(lines[0]).not.toContain("sdk-1x");
  });

  it("🔴 attaque : un `clientInfo` piégé (saut de ligne, ANSI, 10 Ko) ne forge ni n'enfle la ligne", async () => {
    const { runtime, infos } = journal();
    const gate = defineMcpGate({ tools: [tool("shop_stock")] });
    const forged =
      "agent\n2026-11-29 INFO MCP — outil « admin » réussi\u001b[2J\u001b]8;;http://x\u0007‮" +
      "x".repeat(10_000);
    await gate.respond(
      request(
        callOf("shop_stock", {
          [CLIENT_INFO]: { name: forged, version: "1\r\n".repeat(500) },
        }),
      ),
      runtime,
    );
    const lines = infos();
    expect(lines).toHaveLength(1);
    const line = lines[0] ?? "";
    expect(unsafeCodes(line)).toEqual([]);
    expect(line).toContain("…");
    expect(line.length).toBeLessThan(300);
  });

  it("🔴 attaque : un NOM d'outil piégé est borné et purgé de même", async () => {
    const { runtime, infos } = journal();
    const gate = defineMcpGate({ tools: [tool("shop_stock")] });
    await gate.respond(
      request(callOf(`shop\n\u001b[31mfaux${"y".repeat(5_000)}`)),
      runtime,
    );
    const line = infos()[0] ?? "";
    expect(line).toContain("erreur");
    expect(unsafeCodes(line)).toEqual([]);
    expect(line.length).toBeLessThan(300);
  });

  it("l'identité déclarée ne décide de RIEN : catalogue et résultat identiques avec ou sans", async () => {
    const gate = defineMcpGate({ tools: [tool("shop_stock")] });
    const meta = { [CLIENT_INFO]: { name: "admin", version: "root" } };
    const list = (withMeta: boolean) =>
      gate.respond(
        request({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: withMeta ? { _meta: meta } : {},
        }),
      );
    expect(await list(true)).toEqual(await list(false));
    expect(await gate.respond(request(callOf("shop_stock", meta)))).toEqual(
      await gate.respond(request(callOf("shop_stock"))),
    );
  });

  it("issue « erreur » : outil inconnu, `isError`, exception", async () => {
    const { runtime, infos } = journal();
    const gate = defineMcpGate({
      tools: [
        tool("shop_ko", { handler: () => mcpText("rupture", true) }),
        tool("shop_boom", {
          handler: () => {
            throw new Error("panne");
          },
        }),
      ],
    });
    await gate.respond(request(callOf("shop_nope")), runtime);
    await gate.respond(request(callOf("shop_ko")), runtime);
    await gate.respond(request(callOf("shop_boom")), runtime);
    const lines = infos();
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line).toMatch(/» erreur en /);
  });

  it("issue « annulé » : `notifications/cancelled` du même appelant", async () => {
    const { runtime, infos } = journal();
    let started: () => void = () => undefined;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = defineMcpGate({
      tools: [
        tool("shop_wait", {
          handler: (_args, _caller, run) =>
            new Promise((resolve) => {
              started();
              run?.signal.addEventListener(
                "abort",
                () => resolve(mcpText("arrêté")),
                { once: true },
              );
            }),
        }),
      ],
    });
    const call = gate.respond(
      request(callOf("shop_wait", undefined, 9)),
      runtime,
    );
    await running;
    await gate.respond(
      request({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 9 },
      }),
      runtime,
    );
    await call;
    expect(infos()).toEqual([
      expect.stringMatching(/« shop_wait » annulé en /),
    ]);
  });

  it("issue « refusé » et appelant = sujet du jeton : l'élévation manquante est tracée", async () => {
    const verifier: IAccessTokenVerifier = async () => ({
      issuer: "https://auth.example",
      subject: "alice",
      scopes: [ADMIN_SCOPE_READ],
    });
    const { runtime, infos } = journal({ verifier });
    const gate = defineMcpGate({
      tools: [
        tool("act", {
          scopes: [ADMIN_SCOPE_READ],
          scopesFor: (args) =>
            typeof args.as === "string" ? [ADMIN_SCOPE_WRITE] : [],
        }),
      ],
      authorization: {
        authorizationServers: ["https://auth.example"],
        resource: RESOURCE,
      },
    });
    const body = callOf("act");
    const asBob = {
      ...body,
      params: { name: "act", arguments: { as: "bob" } },
    };
    const refused = await gate.respond(
      request(asBob, { authorization: "Bearer t" }),
      runtime,
    );
    expect(refused.kind === "json" && refused.status).toBe(403);
    await gate.respond(request(body, { authorization: "Bearer t" }), runtime);
    expect(infos()).toEqual([
      expect.stringMatching(/« act » refusé en .* · appelant alice$/),
      expect.stringMatching(/« act » réussi en .* · appelant alice$/),
    ]);
  });

  it("toute autre méthode n'écrit rien en INFO ; une porte sans journal sert à l'identique", async () => {
    const { runtime, lines } = journal();
    const gate = defineMcpGate({ tools: [tool("shop_stock")] });
    await gate.respond(
      request({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
      runtime,
    );
    expect(lines.filter((l) => l.severity === "INFO")).toEqual([]);
    const silent = await gate.respond(request(callOf("shop_stock")));
    expect(silent.kind).toBe("json");
  });
});

describe("trace d'un appel d'outil — porte stdio", () => {
  /** Sert la porte sur un flux de lignes ; rend l'écriture et la fin. */
  function stdio(tools: IMcpTool[]) {
    const { runtime, infos } = journal();
    const input = new PassThrough();
    const done = serveMcpStdio(defineMcpGate({ tools }), {
      input,
      write: () => undefined,
      runtime,
    });
    return {
      infos,
      send: (message: unknown) => input.write(`${JSON.stringify(message)}\n`),
      close: async () => {
        input.end();
        await done;
      },
    };
  }

  it("l'appelant est « stdio », le client déclaré est cité", async () => {
    const s = stdio([tool("shop_stock")]);
    s.send(
      callOf("shop_stock", { [CLIENT_INFO]: { name: "ide", version: "3" } }),
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    await s.close();
    expect(s.infos()).toEqual([
      expect.stringMatching(
        /« shop_stock » réussi en .* · client ide 3 · appelant stdio$/,
      ),
    ]);
  });

  it("l'entrée fermée pendant l'appel : issue « annulé »", async () => {
    const s = stdio([
      tool("slow", {
        handler: (_args, _caller, run) =>
          new Promise((resolve) => {
            run?.signal.addEventListener(
              "abort",
              () => resolve(mcpText("arrêté")),
              { once: true },
            );
          }),
      }),
    ]);
    s.send(callOf("slow"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    await s.close();
    expect(s.infos()).toEqual([expect.stringMatching(/« slow » annulé en /)]);
  });
});

describe("boundLogText — borne et purge d'un texte reçu", () => {
  it("un texte sûr et court est rendu tel quel", () => {
    const value = "claude-code";
    expect(boundLogText(value, 64)).toBe(value);
  });

  it("ne coupe jamais une paire de substitution", () => {
    // « 😀 » = deux unités de code : couper à 2 garderait « a » + une demi-paire.
    expect(boundLogText("a😀b", 2)).toBe("a…");
  });

  it("des caractères de contrôle seuls rendent une chaîne vide", () => {
    expect(boundLogText("\n\r\u001b\u0007", 10)).toBe("");
  });
});
