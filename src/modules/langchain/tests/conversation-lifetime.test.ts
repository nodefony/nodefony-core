import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Module } from "nodefony";
import { AIMessage, fakeModel, HumanMessage } from "langchain";
import { MemorySaver } from "@langchain/langgraph";
import { getRealtimeHub } from "@nodefony/realtime";
import { createRealtimeHarness } from "@nodefony/realtime/testing";
import LangchainController from "../nodefony/controllers/LangchainController";
import LangchainService from "../nodefony/service/LangchainService";

/** Ce que la boucle a vu, et de quoi la retenir en plein vol. */
interface ISeen {
  readonly checkpointers: Set<unknown>;
  readonly questions: number[];
  hold: Promise<void> | null;
}

/**
 * Un relevé NEUF par test : un appel garde celui du test qui l'a lancé, si bien
 * qu'un test abandonné en plein vol n'écrit pas dans le relevé du suivant.
 */
const state = vi.hoisted(() => {
  const fresh = (): ISeen => ({
    checkpointers: new Set(),
    questions: [],
    hold: null,
  });
  return { fresh, seen: fresh() };
});

// Tout est réel — service, contrôleur, mémoire LangGraph — sauf le modèle.
vi.mock("../nodefony/src/runAgent", async (original) => {
  const actual = await original<typeof import("../nodefony/src/runAgent")>();
  return {
    ...actual,
    runAgent: async (
      options: Parameters<typeof actual.runAgent>[0],
    ): ReturnType<typeof actual.runAgent> => {
      const { seen } = state;
      if (options.memory) seen.checkpointers.add(options.memory.checkpointer);
      const held = seen.hold;
      if (held !== null) await held;
      const model = fakeModel().respond(new AIMessage("noté"));
      const answer = await actual.runAgent({
        ...options,
        model,
        tools: [],
        // Retenu, il ignore l'abandon : le modèle qui n'écoute pas le signal.
        ...(held === null ? {} : { signal: undefined }),
      });
      seen.questions.push(
        (model.calls[0]?.messages ?? []).filter((m) =>
          HumanMessage.isInstance(m),
        ).length,
      );
      return answer;
    },
  };
});

function createService(): LangchainService {
  // Conversion ASSUMÉE (#573) — faux module réduit à ce que le service lit.
  return new LangchainService({
    name: "langchain",
    options: {},
  } as unknown as Module);
}

const open = (service: LangchainService) =>
  createRealtimeHarness((ctx) => new LangchainController(ctx, service), {
    resetHub: false,
  });

/** Les fils que la mémoire de l'agent garde encore. */
function keptThreads(): string[] {
  return [...state.seen.checkpointers].flatMap((saver) =>
    saver instanceof MemorySaver ? Object.keys(saver.storage) : [],
  );
}

describe("LangchainController — une conversation vit aussi longtemps que sa connexion (#1390)", () => {
  beforeEach(() => {
    state.seen = state.fresh();
  });
  afterEach(() => getRealtimeHub().clear());

  it("cent autres conversations n'effacent pas la première", async ({
    signal,
  }) => {
    const { seen } = state;
    const service = createService();
    const first = open(service);
    await first.connect();
    await first.call("langchain:ask", { question: "Je m'appelle Alice" });
    const others = [];
    for (let i = 0; i < 100; i++) {
      // Délai dépassé : la boucle s'arrête avec son test.
      signal.throwIfAborted();
      const other = open(service);
      await other.connect();
      await other.call("langchain:ask", { question: "Bonjour" });
      others.push(other);
    }

    await first.call("langchain:ask", { question: "Mon nom ?" });

    expect(seen.questions.at(-1), "la 1re question est encore connue").toBe(2);
    expect(keptThreads()).toHaveLength(101);
    for (const h of [first, ...others]) h.close();
    await vi.waitFor(() => expect(keptThreads()).toEqual([]));
    // 101 agents montés l'un après l'autre : plus de 5 s sur un poste lent.
  }, 60_000);

  it("la connexion fermée emporte sa conversation", async () => {
    const h = open(createService());
    await h.connect();
    await h.call("langchain:ask", { question: "Bonjour" });
    expect(keptThreads()).toHaveLength(1);

    h.close();

    await vi.waitFor(() => expect(keptThreads()).toEqual([]));
  });

  it.each([
    ["la connexion fermée", async (h: ReturnType<typeof open>) => h.close()],
    [
      "« Nouvelle conversation »",
      async (h: ReturnType<typeof open>) => {
        await h.call("langchain:reset");
      },
    ],
  ])(
    "%s pendant une question : la réponse tardive ne ressuscite pas le fil",
    async (_geste, leave) => {
      const { seen } = state;
      let release = (): void => {};
      seen.hold = new Promise((resolve) => (release = resolve));
      const h = open(createService());
      await h.connect();
      const pending = h
        .call("langchain:ask", { question: "Une longue question ?" })
        .catch(() => undefined);
      await vi.waitFor(() => expect(seen.checkpointers.size).toBe(1));

      await leave(h);
      release();

      // La boucle est allée à son terme : elle a bien écrit dans la mémoire.
      await vi.waitFor(() => expect(seen.questions).toHaveLength(1));
      await vi.waitFor(() => expect(keptThreads()).toEqual([]));
      await pending;
      h.close();
    },
  );
});
