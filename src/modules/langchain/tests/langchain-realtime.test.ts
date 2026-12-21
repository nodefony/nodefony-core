import { describe, it, expect, afterEach } from "vitest";
import { fakeModel, AIMessage, HumanMessage } from "langchain";
import { MemorySaver } from "@langchain/langgraph";
import { getRealtimeHub } from "@nodefony/realtime";
import { createRealtimeHarness } from "@nodefony/realtime/testing";
import type { IMcpCaller } from "nodefony";
import LangchainController from "../nodefony/controllers/LangchainController";
import { runAgent } from "../nodefony/src/runAgent";
import { offlineWeatherTool as weatherTool } from "./helpers/offlineWeather";
import type { ILangchainService } from "../nodefony/interfaces/ILangchainService";
import { LangchainError } from "../nodefony/src/errors/LangchainError";

/**
 * Un service réel en tout, sauf le modèle : `runAgent` + l'outil `weather` +
 * un VRAI checkpointer LangGraph, au modèle factice. Il retient l'appelant et
 * le fil reçus, et le nombre de questions que le modèle a vues — c'est ce qui
 * prouve que la mémoire tient.
 */
function fakeAgent(): ILangchainService & {
  callers: IMcpCaller[];
  threads: (string | undefined)[];
  seen: number[];
} {
  const callers: IMcpCaller[] = [];
  const threads: (string | undefined)[] = [];
  const seen: number[] = [];
  const checkpointer = new MemorySaver();
  return {
    callers,
    threads,
    seen,
    status: () => ({ ready: true, model: "factice" }),
    toolsFor: () => ["weather"],
    models: () =>
      Promise.resolve({
        models: [
          {
            id: "claude-code:haiku",
            provider: "claude-code",
            name: "haiku",
            label: "Claude Code · haiku",
          },
        ],
        current: "claude-code:haiku",
      }),
    ask: async (question, caller, onEvent, options = {}) => {
      const { threadId, signal } = options;
      // Le service réel refuse un modèle hors catalogue : le faux aussi.
      if (
        options.model !== undefined &&
        options.model !== "claude-code:haiku"
      ) {
        throw new LangchainError("hors catalogue", "UNKNOWN_MODEL");
      }
      callers.push(caller);
      threads.push(threadId);
      const model = fakeModel()
        .respondWithTools([{ name: "weather", args: { city: "Lyon" } }])
        .respond(new AIMessage("Il pleut à Lyon, 7 °C."));
      const answer = await runAgent({
        model,
        tools: [weatherTool],
        caller,
        systemPrompt: "",
        question,
        memory: threadId === undefined ? undefined : { checkpointer, threadId },
        onEvent,
        signal,
      });
      seen.push(
        (model.calls[0]?.messages ?? []).filter((m) =>
          HumanMessage.isInstance(m),
        ).length,
      );
      return answer;
    },
    forget: (threadId) => checkpointer.deleteThread(threadId),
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

    expect(answer).toMatchObject({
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

    // Questions vues par le modèle : la 2e voit la 1re ; après reset, plus rien.
    expect(agent.seen).toEqual([1, 2, 1]);
    // Un même fil pour la conversation, un fil NEUF après reset — tiré par
    // le serveur, jamais reçu du client.
    expect(agent.threads[0]).toBeTypeOf("string");
    expect(agent.threads[1]).toBe(agent.threads[0]);
    expect(agent.threads[2]).not.toBe(agent.threads[0]);
    h.dispose();
  });

  it("un modèle hors catalogue est REFUSÉ en faute de l'appelant, l'agent ne tourne pas", async () => {
    const agent = fakeAgent();
    const h = createRealtimeHarness(
      (ctx) => new LangchainController(ctx, agent),
    );
    await h.connect();
    const catalog = await h.call<{ current: string }>("langchain:models");
    expect(catalog.current).toBe("claude-code:haiku");
    await expect(
      h.call("langchain:ask", { question: "Météo ?", model: "ollama:inconnu" }),
    ).rejects.toThrow(/hors catalogue/u);
    await expect(
      h.call("langchain:ask", { question: "Météo ?", model: 42 }),
    ).rejects.toThrow(/model/u);
    expect(agent.seen).toHaveLength(0);
    h.dispose();
  });

  it("langchain:status dit le modèle en service, à l'anonyme aussi", async () => {
    const h = createRealtimeHarness(
      (ctx) => new LangchainController(ctx, fakeAgent()),
    );
    await h.connect();
    const status = await h.call<{ model: string }>("langchain:status");
    expect(status).toEqual({
      ready: true,
      model: "factice",
      tools: ["weather"],
    });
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

/**
 * Le client parti, l'agent s'arrête (#1377) : `ask` déclare l'appel en cours
 * et passe son signal au service — la fermeture de la connexion l'abat.
 */
describe("LangchainController — l'agent reçoit l'abandon du client", () => {
  afterEach(() => getRealtimeHub().clear());

  it("la connexion fermée pendant une question abat le signal passé à l'agent", async () => {
    const signals: AbortSignal[] = [];
    const agent: ILangchainService = {
      ...fakeAgent(),
      // Un agent qui ne rend la main qu'à l'abandon : ce que fait une boucle
      // sur un modèle qui reçoit le signal.
      ask: (_question, _caller, _onEvent, options = {}) => {
        const { signal } = options;
        if (signal === undefined)
          throw new Error("aucun signal passé à l'agent");
        signals.push(signal);
        return new Promise((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(new Error("question abandonnée")),
            {
              once: true,
            },
          );
        });
      },
    };
    const h = createRealtimeHarness(
      (ctx) => new LangchainController(ctx, agent),
    );
    await h.connect();
    const pending = h
      .call("langchain:ask", { question: "Une longue question ?" })
      .catch(() => undefined);
    await new Promise((r) => setTimeout(r, 0));
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);

    h.close();
    expect(signals[0]?.aborted, "la fermeture doit arrêter l'agent").toBe(true);
    await pending;
    h.dispose();
  });
});
