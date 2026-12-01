import { describe, it, expect } from "vitest";
import { fakeModel, AIMessage, ToolMessage } from "langchain";
import type { IMcpCaller, IMcpTool } from "nodefony";
import { mcpText } from "@nodefony/ai";
import { runAgent } from "../nodefony/src/runAgent";
import { offlineWeatherTool as weatherTool } from "./helpers/offlineWeather";
import type { IAgentEvent } from "../nodefony/interfaces/IAgentEvent";

const ANONYMOUS: IMcpCaller = { authenticated: false, scopes: [], roles: [] };

/**
 * La boucle de l'agent, au modèle FACTICE : sans Ollama, sans réseau, sans clé.
 *
 * Ce qui est éprouvé n'est pas l'intelligence du modèle — ses réponses sont
 * écrites d'avance — mais NOTRE code : l'outil de l'application est-il
 * vraiment exécuté, son résultat revient-il au modèle, la page en est-elle
 * informée au fil de l'eau ?
 */
describe("runAgent — modèle factice", () => {
  it("⭐ la question fait appeler l'outil weather, et la réponse arrive", async () => {
    const model = fakeModel()
      .respondWithTools([{ name: "weather", args: { city: "Lyon" } }])
      .respond(new AIMessage("Il pleut à Lyon, 7 °C."));
    const events: IAgentEvent[] = [];

    const answer = await runAgent({
      model,
      tools: [weatherTool],
      caller: ANONYMOUS,
      systemPrompt: "Réponds en français.",
      question: "Quel temps fait-il à Lyon ?",
      onEvent: (event) => events.push(event),
    });

    expect(answer).toMatchObject({
      text: "Il pleut à Lyon, 7 °C.",
      tools: ["weather"],
    });
    // Question, appel d'outil, résultat, réponse : quatre messages. Le modèle
    // factice ne compte pas ses jetons, donc ils sont ESTIMÉS, et le disent.
    expect(answer.context).toMatchObject({
      messages: 4,
      estimated: true,
      window: null,
    });
    expect(answer.context.tokens).toBeGreaterThan(0);
    // L'outil a tourné : son résultat est celui de NOTRE code, pas du modèle.
    expect(events).toContainEqual({
      type: "tool-call",
      name: "weather",
      args: { city: "Lyon" },
    });
    const result = events.find((event) => event.type === "tool-result");
    expect(result).toMatchObject({ name: "weather", isError: false });
    expect(result?.type === "tool-result" ? result.text : "").toContain(
      '"temperature":7',
    );
    // Le modèle a été réinterrogé AVEC le relevé sous les yeux.
    expect(model.callCount).toBe(2);
    expect(model.calls[1]?.messages.some((m) => m instanceof ToolMessage)).toBe(
      true,
    );
  });

  it("le compte du fournisseur prime sur l'estimation, fenêtre comprise", async () => {
    const reply = new AIMessage("Bonjour.");
    Object.assign(reply, {
      usage_metadata: {
        input_tokens: 4829,
        output_tokens: 3,
        total_tokens: 4832,
      },
    });
    Object.assign(reply.response_metadata, { context_window: 1_000_000 });
    const model = fakeModel().respond(reply);
    const answer = await runAgent({
      model,
      tools: [],
      caller: ANONYMOUS,
      systemPrompt: "Réponds en français.",
      question: "Bonjour ?",
      onEvent: () => undefined,
    });
    expect(answer.context).toEqual({
      messages: 2,
      tokens: 4829,
      estimated: false,
      window: 1_000_000,
    });
  });

  it("un échec métier de l'outil revient au modèle en texte, marqué erreur", async () => {
    const model = fakeModel()
      .respondWithTools([{ name: "weather", args: { city: "Tombouctou" } }])
      .respond(new AIMessage("Je n'ai pas de relevé pour Tombouctou."));
    const events: IAgentEvent[] = [];

    await runAgent({
      model,
      tools: [weatherTool],
      caller: ANONYMOUS,
      systemPrompt: "",
      question: "Météo à Tombouctou ?",
      onEvent: (event) => events.push(event),
    });

    const result = events.find((event) => event.type === "tool-result");
    expect(result).toMatchObject({ name: "weather", isError: true });
    expect(result?.type === "tool-result" ? result.text : "").toContain(
      "Ville introuvable : « Tombouctou »",
    );
  });

  it("l'exécution passe par callMcpTool : un argument inconnu est refusé, le handler ne tourne pas", async () => {
    let ran = false;
    const probe: IMcpTool = {
      name: "probe",
      description: "Sonde de test.",
      inputSchema: { type: "object", properties: {} },
      handler: () => {
        ran = true;
        return mcpText("ok");
      },
    };
    const model = fakeModel()
      .respondWithTools([{ name: "probe", args: { intrus: 1 } }])
      .respond(new AIMessage("fin"));
    const events: IAgentEvent[] = [];

    await runAgent({
      model,
      tools: [probe],
      caller: ANONYMOUS,
      systemPrompt: "",
      question: "sonde",
      onEvent: (event) => events.push(event),
    });

    expect(ran).toBe(false);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool-result",
        name: "probe",
        isError: true,
      }),
    );
  });
});
