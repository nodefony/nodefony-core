import { describe, it, expect, beforeEach } from "vitest";
import "reflect-metadata";
import type { IRpcCall } from "nodefony";
import type { ContextType } from "@nodefony/http";
import { Body } from "@nodefony/framework";
import { RealtimeController } from "../../src/server/RealtimeController.js";
import { getRealtimeHub } from "../../src/server/RealtimeHub.js";
import { RealtimeAction } from "../../decorators/realtimeDecorators.js";
import { NodefonySocket } from "../../../../../../nodefony/src/client/realtime/NodefonySocket.js";
import {
  LoopbackClientTransport,
  LoopbackWire,
  loopbackServerContext,
} from "../helpers/loopback.js";

/**
 * Annulation des actions temps réel (#1377, ADR-0033 D2) — VRAI `NodefonySocket`
 * ↔ VRAI `RealtimeController`, sur le câble loopback.
 *
 * Le défaut : une `@RealtimeAction` était posée par `register`, la variante non
 * annulable du pair — une action longue allait à son terme pour un client
 * parti. Une action qui DÉCLARE l'appel en cours le reçoit désormais, et son
 * `signal` tombe à l'abandon comme à la fermeture. Une action à un paramètre
 * reste hors suivi : sa réponse part comme avant, sans rien payer de plus.
 */

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** Une action en cours, telle que le contrôleur l'a vue. */
interface IRunning {
  readonly signal: AbortSignal | null;
  readonly finish: (value: string) => void;
}

class CancelRt extends RealtimeController {
  /** Appels reçus, dans l'ordre. */
  readonly runs: IRunning[] = [];
  /** Valeurs lues par `@Body("label")`. */
  readonly labels: unknown[] = [];

  constructor(ctx: ContextType) {
    super("cancel-rt", ctx);
  }

  /** Annulable : déclare l'appel, rend la main quand le test la libère. */
  @RealtimeAction("job:long", { authenticated: false })
  long(_params: unknown, call: IRpcCall): Promise<string> {
    return new Promise((finish) => {
      this.runs.push({ signal: call.signal, finish });
    });
  }

  /** Annulable, et émet un flux avant de répondre. */
  @RealtimeAction("job:steps", { authenticated: false })
  steps(_params: unknown, call: IRpcCall): string {
    call.progress({ progress: 1, message: "étape 1" });
    call.progress({ progress: 2, message: "étape 2" });
    return "fini";
  }

  /** NON annulable : un seul paramètre, aucun suivi. */
  @RealtimeAction("job:plain", { authenticated: false })
  plain(_params: unknown): Promise<string> {
    return new Promise((finish) => {
      this.runs.push({ signal: null, finish });
    });
  }

  /** Paramètres DÉCORÉS + l'appel en dernier, nu : annulable aussi. */
  @RealtimeAction("job:decorated", { authenticated: false })
  decorated(@Body("label") label: unknown, call: IRpcCall): Promise<string> {
    this.labels.push(label);
    return new Promise((finish) => {
      this.runs.push({ signal: call.signal, finish });
    });
  }

  /** Paramètres décorés SEULS : aucun suivi, comme la forme à un paramètre. */
  @RealtimeAction("job:decoratedPlain", { authenticated: false })
  decoratedPlain(@Body("label") label: unknown): Promise<string> {
    this.labels.push(label);
    return new Promise((finish) => {
      this.runs.push({ signal: null, finish });
    });
  }

  /** Pont test : la route WS appelle normalement `handleRealtime`. */
  feed(raw: string | Uint8Array | null): void {
    this.handleRealtime(raw);
  }
}

/** Trame JSON-RPC lue sur le fil, côté serveur → client. */
interface IWireFrame {
  readonly id?: unknown;
  readonly result?: unknown;
  readonly error?: { readonly code: number };
}

async function connect(): Promise<{
  client: NodefonySocket;
  rt: CancelRt;
  fireFinish: () => void;
  closeServer: (code?: number, reason?: string) => void;
  /** Réponses (trames à `id`) émises par le serveur, dans l'ordre. */
  replies: IWireFrame[];
}> {
  const wire = new LoopbackWire();
  const replies: IWireFrame[] = [];
  const deliver = wire.deliverToClient.bind(wire);
  wire.deliverToClient = (raw) => {
    if (typeof raw === "string") {
      const frame: unknown = JSON.parse(raw);
      if (typeof frame === "object" && frame !== null && "id" in frame)
        replies.push(frame);
    }
    deliver(raw);
  };
  const { ctx, fireFinish, closeServer } = loopbackServerContext(wire);
  const rt = new CancelRt(ctx);
  wire.feedServer = (raw) => rt.feed(raw);
  const transport = new LoopbackClientTransport(wire);
  const client = new NodefonySocket(
    { url: "ws://loopback/realtime", autoReconnect: false },
    () => transport,
  );
  await client.connect();
  await flush();
  return { client, rt, fireFinish, closeServer, replies };
}

/** La dernière action reçue — le test échoue en la nommant si rien n'est arrivé. */
function lastRun(rt: CancelRt): IRunning {
  const run = rt.runs.at(-1);
  if (run === undefined) throw new Error("aucune action n'a été appelée");
  return run;
}

describe("@RealtimeAction — annulation livrée à l'action (#1377)", () => {
  beforeEach(() => getRealtimeHub().clear());

  it("le client abandonne sa requête : le signal de l'action tombe, la réponse est -32800", async () => {
    const { client, rt, replies } = await connect();
    const abandon = new AbortController();
    const pending = client.request("job:long", {}, { signal: abandon.signal });
    await flush();
    const run = lastRun(rt);
    expect(run.signal?.aborted).toBe(false);

    abandon.abort();
    await expect(pending).rejects.toThrow();
    await flush();
    expect(run.signal?.aborted, "le signal de l'action doit tomber").toBe(true);
    expect(replies.map((f) => f.error?.code)).toEqual([-32800]);

    // Ce que l'action rend APRÈS l'annulation est jeté : aucune seconde réponse.
    run.finish("trop tard");
    await flush();
    expect(replies).toHaveLength(1);
    client.disconnect();
  });

  it("la connexion se ferme pendant l'action : son signal tombe aussi", async () => {
    const { client, rt, fireFinish } = await connect();
    void client.request("job:long", {}).catch(() => undefined);
    await flush();
    const run = lastRun(rt);
    expect(run.signal?.aborted).toBe(false);

    fireFinish();
    expect(run.signal?.aborted, "la fermeture doit abattre le signal").toBe(
      true,
    );
    client.disconnect();
  });

  it("l'arrêt de l'application (1001) abat le signal d'une action en cours", async () => {
    const { client, rt, fireFinish, closeServer } = await connect();
    void client.request("job:long", {}).catch(() => undefined);
    await flush();
    const run = lastRun(rt);
    // Phase 1 de l'arrêt (ADR-0027) : la socket est congédiée en 1001, puis la
    // fermeture passe par `onFinish` — le même chemin qu'une fermeture subie.
    closeServer(1001, "server shutting down");
    fireFinish();
    expect(run.signal?.aborted).toBe(true);
    expect(run.signal?.reason).toBeInstanceOf(Error);
    client.disconnect();
  });

  it("une action annulable qui va à son terme répond normalement", async () => {
    const { client, rt } = await connect();
    const pending = client.request("job:long", {});
    await flush();
    const run = lastRun(rt);
    run.finish("ok");
    expect(await pending).toBe("ok");
    expect(run.signal?.aborted).toBe(false);
    client.disconnect();
  });

  it("l'appel en cours porte aussi le flux : progress arrive avant la réponse", async () => {
    const { client } = await connect();
    const seen: unknown[] = [];
    const result = await client.request(
      "job:steps",
      {},
      { onProgress: (value) => seen.push(value.message) },
    );
    expect(result).toBe("fini");
    expect(seen).toEqual(["étape 1", "étape 2"]);
    client.disconnect();
  });

  it("une action à paramètres DÉCORÉS reçoit l'appel en dernier : @Body lu, signal abattu à l'abandon", async () => {
    const { client, rt, replies } = await connect();
    const abandon = new AbortController();
    const pending = client.request(
      "job:decorated",
      { label: "export" },
      { signal: abandon.signal },
    );
    await flush();
    const run = lastRun(rt);
    expect(rt.labels).toEqual(["export"]);
    expect(run.signal?.aborted).toBe(false);

    abandon.abort();
    await expect(pending).rejects.toThrow();
    await flush();
    expect(run.signal?.aborted).toBe(true);
    expect(replies.map((f) => f.error?.code)).toEqual([-32800]);
    client.disconnect();
  });

  it("une action à paramètres décorés SANS l'appel n'est pas suivie : elle répond quand même", async () => {
    const { client, rt, replies } = await connect();
    const abandon = new AbortController();
    const pending = client.request(
      "job:decoratedPlain",
      { label: "seul" },
      { signal: abandon.signal },
    );
    await flush();
    abandon.abort();
    await expect(pending).rejects.toThrow();
    await flush();
    expect(rt.labels).toEqual(["seul"]);
    expect(replies).toHaveLength(0);
    lastRun(rt).finish("servie");
    await flush();
    expect(replies.map((f) => f.result)).toEqual(["servie"]);
    client.disconnect();
  });

  it("une action à UN paramètre n'est pas suivie : abandonnée, elle répond quand même", async () => {
    const { client, rt, replies } = await connect();
    const abandon = new AbortController();
    const pending = client.request("job:plain", {}, { signal: abandon.signal });
    await flush();
    abandon.abort();
    await expect(pending).rejects.toThrow();
    await flush();
    // Aucun -32800 : l'action n'est pas annulable, et rien ne l'a suivie.
    expect(replies).toHaveLength(0);
    lastRun(rt).finish("servie");
    await flush();
    expect(replies.map((f) => f.result)).toEqual(["servie"]);
    client.disconnect();
  });
});
