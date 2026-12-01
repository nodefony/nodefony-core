import { describe, it, expect } from "vitest";
import type { IMcpCaller } from "nodefony";
import {
  ClaudeCodeChatModel,
  parseClaudeTurn,
  type ClaudeRunner,
} from "../nodefony/src/ClaudeCodeChatModel";
import { runAgent } from "../nodefony/src/runAgent";
import { offlineWeatherTool as weatherTool } from "./helpers/offlineWeather";

const ANONYMOUS: IMcpCaller = { authenticated: false, scopes: [], roles: [] };

/** Ce que `claude -p --output-format json` rend, réduit à ce qu'on lit. */
function claudeOutput(structured: unknown): string {
  return JSON.stringify({
    type: "result",
    is_error: false,
    structured_output: structured,
  });
}

/** Un `claude` scripté : rend ses réponses dans l'ordre, retient ses appels. */
function scriptedClaude(outputs: string[]) {
  const calls: { args: readonly string[]; prompt: string }[] = [];
  const runner: ClaudeRunner = (_command, args, prompt) => {
    calls.push({ args, prompt });
    const next = outputs[calls.length - 1];
    return next === undefined
      ? Promise.reject(new Error("aucune réponse scriptée"))
      : Promise.resolve(next);
  };
  return { runner, calls };
}

/**
 * Le modèle Claude Code, SANS Claude Code : l'exécuteur est remplacé par un
 * script. Ce qui est éprouvé est NOTRE traduction — la conversation qui part,
 * la décision qui revient en `tool_calls`, et la boucle de l'agent qui tourne
 * dessus comme sur n'importe quel modèle.
 */
describe("ClaudeCodeChatModel", () => {
  it("⭐ la boucle de l'agent tourne : weather appelé, son résultat renvoyé à Claude, réponse rendue", async () => {
    const claude = scriptedClaude([
      claudeOutput({
        kind: "tool_calls",
        calls: [{ name: "weather", args: { city: "Lyon" } }],
      }),
      claudeOutput({ kind: "answer", text: "Il pleut à Lyon, 7 °C." }),
    ]);
    const model = new ClaudeCodeChatModel({
      model: "haiku",
      runner: claude.runner,
    });

    const answer = await runAgent({
      model,
      tools: [weatherTool],
      caller: ANONYMOUS,
      systemPrompt: "Réponds en français.",
      question: "Quel temps fait-il à Lyon ?",
      onEvent: () => {},
    });

    expect(answer).toMatchObject({
      text: "Il pleut à Lyon, 7 °C.",
      tools: ["weather"],
    });
    expect(claude.calls).toHaveLength(2);
    // 1er tour : l'outil est décrit à Claude, la question aussi.
    expect(claude.calls[0]?.prompt).toContain('"name":"weather"');
    expect(claude.calls[0]?.prompt).toContain("Quel temps fait-il à Lyon ?");
    // 2e tour : Claude relit le relevé que NOTRE outil a rendu.
    expect(claude.calls[1]?.prompt).toContain("L'agent a exécuté weather");
    // Le schéma n'accepte QUE les fonctions réelles : un nom libre laissait le
    // modèle tenter l'appel en natif (2 essais sur 8, mesuré).
    const args = claude.calls[0]?.args ?? [];
    expect(args[args.indexOf("--json-schema") + 1]).toContain(
      '"enum":["weather"]',
    );
    expect(claude.calls[1]?.prompt).toContain('"temperature":7');
  });

  it("coupe les outils et le MCP de Claude Code, impose le schéma, garde la consigne", async () => {
    const claude = scriptedClaude([
      claudeOutput({ kind: "answer", text: "ok" }),
    ]);
    const model = new ClaudeCodeChatModel({
      model: "sonnet",
      runner: claude.runner,
    });

    await runAgent({
      model,
      tools: [],
      caller: ANONYMOUS,
      systemPrompt: "Consigne de l'application.",
      question: "bonjour",
      onEvent: () => {},
    });

    const args = claude.calls[0]?.args ?? [];
    // `--tools ""` : sans lui, Claude Code exécuterait LUI-MÊME ses outils.
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args).toContain("--strict-mcp-config");
    expect(args).toContain("--json-schema");
    expect(args[args.indexOf("--model") + 1]).toBe("sonnet");
    expect(args[args.indexOf("--system-prompt") + 1]).toContain(
      "Consigne de l'application.",
    );
  });

  it("lit le compte de jetons (cache compris) et la fenêtre du modèle", () => {
    const stdout = JSON.stringify({
      type: "result",
      is_error: false,
      structured_output: { kind: "answer", text: "ok" },
      usage: {
        input_tokens: 2,
        cache_creation_input_tokens: 4178,
        cache_read_input_tokens: 649,
        output_tokens: 4,
      },
      modelUsage: { "claude-haiku": { contextWindow: 1_000_000 } },
    });
    const message = parseClaudeTurn(stdout, 1);
    expect(message.usage_metadata).toEqual({
      input_tokens: 4829,
      output_tokens: 4,
      total_tokens: 4833,
    });
    expect(message.response_metadata.context_window).toBe(1_000_000);
  });

  it("une erreur signalée par Claude Code remonte, jamais une réponse vide", () => {
    const stdout = JSON.stringify({ is_error: true, result: "quota atteint" });
    expect(() => parseClaudeTurn(stdout, 1)).toThrow(/quota atteint/u);
  });
});
