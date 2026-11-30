import { describe, it, expect, afterEach } from "vitest";
import { fakeModel, AIMessage } from "langchain";
import { getRealtimeHub } from "@nodefony/realtime";
import { createRealtimeHarness } from "@nodefony/realtime/testing";
import type { IMcpCaller } from "nodefony";
import LangchainController from "../nodefony/controllers/LangchainController";
import { runAgent } from "../nodefony/src/runAgent";
import { weatherTool } from "../nodefony/mcp/mcp-tools";
import type { ILangchainService } from "../nodefony/interfaces/ILangchainService";
import type { IAgentTurn } from "../nodefony/interfaces/IAgentEvent";

/**
 * Un service réel en tout, sauf le modèle : `runAgent` + l'outil `weather`,
 * au modèle factice. Il retient l'appelant reçu, pour qu'un test puisse
 * affirmer ce que la connexion a établi.
 */
function fakeAgent(): ILangchainService & {
  callers: IMcpCaller[];
  histories: IAgentTurn[][];
} {
  const callers: IMcpCaller[] = [];
  const histories: IAgentTurn[][] = [];
  return {
    callers,
    histories,
    status: () => ({ ready: true, model: "factice" }),
    ask: (question, caller, onEvent, signal, history) => {
      callers.push(caller);
      // Copie : le contrôleur continue de remplir SA liste après l'appel.
      histories.push([...(history ?? [])]);
      return runAgent({
        model: fakeModel()
          .respondWithTools([{ name: "weather", args: { city: "Lyon" } }])
          .respond(new AIMessage("Il pleut à Lyon, 7 °C.")),
        tools: [weatherTool],
        caller,
        systemPrompt: "",
        question,
        history,
        onEvent,
        signal,
      });
    },
  };
}

/** Lit un champ d'une valeur reçue du réseau, sans présumer de sa forme. */
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value
    ? Reflect.get(value, key)
    : undefined;
}

/**
 * La socket de l'agent, sans serveur ni navigateur : `createRealtimeHarness`
 * monte le contrôleur sur une fausse connexion et parle son protocole.
 */
describe("LangchainController — socket de l'agent", () => {
  afterEach(() => getRealtimeHub().clear());

  it("annonce ses actions au client qui se connecte", async () => {
    const h = createRealtimeHarness(
      (ctx) => new LangchainController(ctx, fakeAgent()),
    );
    const welcome = await h.connect();
    const methods = field(welcome.params, "methods");
    expect(methods).toContain("langchain:ping");
    expect(methods).toContain("langchain:ask");
    h.dispose();
  });

  it("⭐ une question : l'outil est appelé, son travail arrive en direct, puis la réponse", async () => {
    const agent = fakeAgent();
    const h = createRealtimeHarness(
      (ctx) => new LangchainController(ctx, agent),
    );
    await h.connect();

    const answer = await h.call("langchain:ask", {
      question: "Météo à Lyon ?",
    });

    expect(answer).toEqual({
      text: "Il pleut à Lyon, 7 °C.",
      tools: ["weather"],
    });
    const live = h.received
      .filter((frame) => frame.method === "langchain:agent")
      .map((frame) => field(frame.params, "type"));
    expect(live).toEqual(expect.arrayContaining(["tool-call", "tool-result"]));
    // Une connexion sans session est un appelant anonyme — jamais un opérateur.
    expect(agent.callers).toEqual([
      { authenticated: false, scopes: [], roles: [] },
    ]);
    h.dispose();
  });

  it("une question vide ou démesurée est refusée, l'agent n'est pas appelé", async () => {
    const agent = fakeAgent();
    const h = createRealtimeHarness(
      (ctx) => new LangchainController(ctx, agent),
    );
    await h.connect();

    await expect(h.call("langchain:ask", { question: "  " })).rejects.toThrow(
      /question/u,
    );
    await expect(
      h.call("langchain:ask", { question: "x".repeat(2001) }),
    ).rejects.toThrow(/question/u);
    expect(agent.callers).toHaveLength(0);
    h.dispose();
  });

  it("la conversation se SUIT : la 2e question reçoit la 1re et sa réponse ; reset oublie", async () => {
    const agent = fakeAgent();
    const h = createRealtimeHarness(
      (ctx) => new LangchainController(ctx, agent),
    );
    await h.connect();

    await h.call("langchain:ask", { question: "Météo à Lyon ?" });
    await h.call("langchain:ask", { question: "Et à Paris ?" });
    await h.call("langchain:reset");
    await h.call("langchain:ask", { question: "Bonjour" });

    expect(agent.histories[0]).toEqual([]);
    expect(agent.histories[1]).toEqual([
      { role: "user", content: "Météo à Lyon ?" },
      { role: "assistant", content: "Il pleut à Lyon, 7 °C." },
    ]);
    expect(agent.histories[2]).toEqual([]);
    h.dispose();
  });

  it("langchain:status dit le modèle en service, à l'anonyme aussi", async () => {
    const h = createRealtimeHarness(
      (ctx) => new LangchainController(ctx, fakeAgent()),
    );
    await h.connect();
    const status = await h.call<{ model: string }>("langchain:status");
    expect(status).toEqual({ ready: true, model: "factice" });
    h.dispose();
  });

  it("répond à l'action langchain:ping", async () => {
    const h = createRealtimeHarness(
      (ctx) => new LangchainController(ctx, fakeAgent()),
    );
    await h.connect();
    const pong = await h.call<{ pong: boolean }>("langchain:ping");
    expect(pong.pong).toBe(true);
    h.dispose();
  });
});
