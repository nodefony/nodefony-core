import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import type { IMcpGateRequest, IMcpGateResponse } from "@nodefony/ai";
import { mcpGate } from "../nodefony/mcp/mcp-gate";
import { mcpTools } from "../nodefony/mcp/mcp-tools";
import { offlineWeatherFetch } from "./helpers/offlineWeather";

/**
 * La porte MCP `/langchain/mcp`, éprouvée SANS serveur : `gate.respond()` est la
 * mécanique que `gate.serve()` exécute derrière la route, sur une requête
 * décrite. Ce qui est vrai ici est vrai sur le réseau — les en-têtes en moins.
 */

/** Un message JSON-RPC envoyé depuis la machine locale. */
function local(
  body: unknown,
  extra: Partial<IMcpGateRequest> = {},
): IMcpGateRequest {
  return { body, remoteAddress: "127.0.0.1", ...extra };
}

/** Le corps d'une réponse JSON, sans présumer de sa forme. */
function json(response: IMcpGateResponse): unknown {
  return response.kind === "json" ? response.body : undefined;
}

const CALL_WEATHER = {
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name: "weather", arguments: { city: "Lyon" } },
};

describe("porte MCP /langchain/mcp", () => {
  // La porte sert l'outil de l'APPLICATION, qui lit le `fetch` global à
  // l'appel : on lui substitue le faux Open-Meteo — jamais de réseau ici.
  beforeAll(() => {
    vi.stubGlobal("fetch", offlineWeatherFetch);
  });
  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it("liste ses outils, et eux seuls", async () => {
    const response = await mcpGate.respond(
      local({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    );
    expect(response).toMatchObject({ kind: "json", status: 200 });
    expect(JSON.stringify(json(response))).toContain('"name":"weather"');
  });

  // Le SECOND consommateur de l'outil : un agent extérieur, par la porte. Le
  // premier — l'agent LangChain hébergé — est éprouvé par `agent.test.ts`.
  it("⭐ un agent extérieur appelle weather par la porte, et reçoit le relevé", async () => {
    const response = await mcpGate.respond(local(CALL_WEATHER));
    expect(response).toMatchObject({ kind: "json", status: 200 });
    expect(JSON.stringify(json(response))).toContain('\\"temperature\\":7');
  });

  it("refuse un appelant distant : la porte est locale", async () => {
    const response = await mcpGate.respond(
      local(CALL_WEATHER, { remoteAddress: "203.0.113.9" }),
    );
    expect(response).toMatchObject({ kind: "json", status: 403 });
  });

  it("refuse une page web (en-tête Origin étranger) — DNS rebinding", async () => {
    const response = await mcpGate.respond(
      local(CALL_WEATHER, { origin: "https://evil.example" }),
    );
    expect(response).toMatchObject({ kind: "json", status: 403 });
  });

  // Sans annotation, la spec MCP tient un outil pour une écriture destructive
  // vers l'extérieur : le client de l'agent demande confirmation à chaque
  // lecture, ou n'en demande jamais. Ce test refuse l'outil ajouté sans y
  // avoir réfléchi — guide : node_modules/@nodefony/ai/docs/mcp.md.
  it("chaque outil dit s'il lit ou s'il modifie (annotations MCP)", () => {
    for (const tool of mcpTools) {
      const hints = tool.annotations;
      expect(typeof hints?.readOnlyHint, `${tool.name} : readOnlyHint`).toBe(
        "boolean",
      );
      expect(typeof hints?.openWorldHint, `${tool.name} : openWorldHint`).toBe(
        "boolean",
      );
      // Un outil qui écrit dit en plus s'il peut effacer ou écraser.
      if (hints?.readOnlyHint === false) {
        expect(
          typeof hints.destructiveHint,
          `${tool.name} : destructiveHint`,
        ).toBe("boolean");
      }
    }
  });
});
