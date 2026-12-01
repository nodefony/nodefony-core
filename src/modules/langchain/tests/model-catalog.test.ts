import { describe, it, expect } from "vitest";
import {
  discoverOllamaChoices,
  parseModelId,
  type FetchLike,
} from "../nodefony/src/modelCatalog";

/** Un Ollama scripté : ses modèles installés, et la capacité de chacun. */
function fakeOllama(installed: Record<string, string[]>): FetchLike {
  return (url, init) => {
    const reply = (body: unknown) =>
      Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
    if (url.endsWith("/api/tags")) {
      return reply({
        models: Object.keys(installed).map((name) => ({ name })),
      });
    }
    const { model } = JSON.parse(init?.body ?? "{}") as { model: string };
    return reply({ capabilities: installed[model] ?? [] });
  };
}

describe("catalogue des modèles", () => {
  it("⭐ ne propose que les modèles Ollama qui savent appeler un outil — capacité CONSTATÉE", async () => {
    const choices = await discoverOllamaChoices(
      "http://ollama",
      fakeOllama({
        "llama3.2:latest": ["completion", "tools"],
        "moondream:latest": ["completion", "vision"],
      }),
    );
    expect(choices.map((choice) => choice.id)).toEqual([
      "ollama:llama3.2:latest",
    ]);
  });

  it("Ollama absent : aucun modèle, jamais une erreur", async () => {
    const down: FetchLike = () => Promise.reject(new Error("ECONNREFUSED"));
    await expect(discoverOllamaChoices("http://ollama", down)).resolves.toEqual(
      [],
    );
  });

  it("découpe l'identifiant au PREMIER « : » — un nom Ollama en porte un", () => {
    expect(parseModelId("ollama:llama3.2:latest")).toEqual({
      provider: "ollama",
      name: "llama3.2:latest",
    });
    expect(parseModelId("claude-code:haiku")).toEqual({
      provider: "claude-code",
      name: "haiku",
    });
    expect(parseModelId("openai:gpt")).toBeNull();
    expect(parseModelId("ollama:")).toBeNull();
  });
});
