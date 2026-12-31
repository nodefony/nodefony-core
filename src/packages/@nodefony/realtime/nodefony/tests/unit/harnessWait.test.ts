import { afterEach, describe, expect, it } from "vitest";
import "reflect-metadata";
import type { ContextType } from "@nodefony/http";
import {
  RealtimeAction,
  RealtimeChannel,
} from "../../decorators/realtimeDecorators";
import { RealtimeController } from "../../src/server/RealtimeController";
import { getRealtimeHub } from "../../src/server/RealtimeHub";
import type { IRealtimeAuthenticator } from "../../interfaces/IRealtimeAuthenticator";
import { ANONYMOUS_REALTIME_TOKEN } from "../../src/server/AnonymousRealtimeToken";
import { createRealtimeHarness } from "../../testing/index";

/**
 * Le harnais attend en TEMPS, pas en tours de boucle : une base ou un agent
 * lents ne font pas échouer un test juste. Et il rend la main dès qu'aucune
 * réponse ne peut plus venir.
 */
const SLOW_MS = 200;
const slowly = <T>(value: T): Promise<T> =>
  new Promise((resolve) => setTimeout(resolve, SLOW_MS, value));

class SlowRealtime extends RealtimeController {
  constructor(context: ContextType) {
    super("SlowRealtime", context);
  }
  @RealtimeChannel("slow:feed", { allow: () => slowly(true), anonymous: true })
  feed(): () => void {
    return () => {};
  }
  @RealtimeAction("slow:ask")
  ask(): Promise<string> {
    return slowly("prête");
  }
  @RealtimeAction("slow:never")
  never(): Promise<string> {
    return new Promise(() => {});
  }
}

const open = (resetHub = true) =>
  createRealtimeHarness((ctx) => new SlowRealtime(ctx), { resetHub });

const elapsed = async (run: () => Promise<unknown>): Promise<number> => {
  const from = performance.now();
  await run();
  return performance.now() - from;
};

describe("harnais — l'attente d'une réponse", () => {
  afterEach(() => getRealtimeHub().clear());

  it("une action lente est attendue", async () => {
    const h = open();
    await h.connect();
    expect(await h.call("slow:ask")).toBe("prête");
  });

  it("un abonnement tranché lentement est attendu", async () => {
    const h = open();
    await h.connect();
    await h.subscribe("slow:feed");
    expect(h.subscriptions()).toEqual(["slow:feed"]);
  });

  it("une authentification lente est attendue", async () => {
    const authenticator: IRealtimeAuthenticator = {
      name: "slow",
      supports: () => true,
      authenticate: () => slowly(ANONYMOUS_REALTIME_TOKEN),
    };
    getRealtimeHub().clear();
    getRealtimeHub().useAuthenticator({ pattern: /.*/u }, authenticator);
    const welcome = await open(false).connect();
    expect(welcome.method).toBe("realtime:welcome");
  });

  it("connexion fermée en cours d'appel : la main est rendue tout de suite", async () => {
    const h = open();
    await h.connect();
    const failure = expect(h.call("slow:never")).rejects.toThrow(
      /aucune réponse à l'action "slow:never"/u,
    );
    const waited = await elapsed(async () => {
      h.close();
      await failure;
    });
    expect(waited).toBeLessThan(1_000);
  });

  it("sans réponse, l'erreur du harnais tombe avant le délai du test", async () => {
    const h = open();
    await h.connect();
    await expect(h.call("slow:never")).rejects.toThrow(/aucune réponse/u);
  });
});
