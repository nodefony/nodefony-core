import { describe, expect, it } from "vitest";
import { RealtimeHub } from "../../src/server/RealtimeHub";
import type { ChannelFactory, ChannelSink } from "../../src/server/RealtimeHub";
import type { BackplaneHandler, IBackplane } from "../../interfaces/IBackplane";

/**
 * L'état courant d'un canal remis à l'arrivant, ENTRE DEUX PODS (#884) : deux
 * hubs reliés par un bus en mémoire (livraison en microtâche, comme un réseau)
 * et une source commune — la base d'une application réelle. Chaque pod répond
 * depuis cette source ; le direct publié par l'AUTRE pod, arrivé pendant la
 * lecture, est retenu puis livré APRÈS l'état.
 */

/** Réseau en mémoire : chaque publication est rendue à tous les AUTRES pairs. */
function network(): (originId: string) => IBackplane {
  const handlers = new Map<string, BackplaneHandler>();
  return (originId) => ({
    originId,
    start: () => {},
    stop: () => {
      handlers.delete(originId);
    },
    publish: (channel, payload) => {
      const copy = structuredClone(payload);
      for (const [id, handler] of handlers)
        if (id !== originId)
          queueMicrotask(() => handler({ channel, payload: copy, originId }));
    },
    onMessage: (handler) => {
      handlers.set(originId, handler);
    },
    describe: () => ({
      driver: "test-net",
      kind: "memory",
      originId,
      crossPod: true,
    }),
  });
}

function pod(peer: (originId: string) => IBackplane, id: string): RealtimeHub {
  const hub = new RealtimeHub();
  hub.markBroadcastChannel("machine:");
  hub.setBackplane(peer(id));
  return hub;
}

/** Une lecture que le test conclut lui-même. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Laisse passer toutes les microtâches (bus, rappels de Promise). */
const settled = (): Promise<void> =>
  new Promise((done) => {
    setImmediate(done);
  });

/** Un abonné et ce qu'il a reçu, dans l'ordre. */
function sinkOf(): { sink: ChannelSink; seen: unknown[] } {
  const seen: unknown[] = [];
  return { sink: (payload) => seen.push(payload), seen };
}

const CHANNEL = "machine:press-1";

describe("snapshot — entre deux pods (#884)", () => {
  it("🔴 l'arrivant sur B reçoit l'état lu à la source, PUIS le direct publié par A pendant la lecture", async () => {
    const peer = network();
    const a = pod(peer, "A");
    const b = pod(peer, "B");
    // La base partagée : chaque pod la lit, aucun ne garde de copie.
    const source = { state: "on" };
    let reading = deferred<object>();
    const factory: ChannelFactory = () => ({
      snapshot: () => reading.promise,
    });

    const alice = sinkOf();
    expect(a.subscribe(CHANNEL, alice.sink, factory)).toBe(true);
    const bob = sinkOf();
    expect(b.subscribe(CHANNEL, bob.sink, factory)).toBe(true);
    b.sendSnapshot(CHANNEL, bob.sink);

    // A change l'état pendant que B lit encore la source : le direct traverse
    // le bus et arrive chez B AVANT la fin de la lecture.
    source.state = "off";
    a.publish(CHANNEL, { state: "off" });
    await settled();
    expect(bob.seen).toEqual([]);

    reading.resolve({ state: "on" });
    await settled();
    expect(bob.seen).toEqual([{ state: "on" }, { state: "off" }]);
    expect(alice.seen).toEqual([{ state: "off" }]);

    // Rien n'est plus retenu : le direct suivant passe tel quel.
    a.publish(CHANNEL, { state: "on" });
    await settled();
    expect(bob.seen.at(-1)).toEqual({ state: "on" });

    // Redemander le canal tenu sur B relit la source (resynchronisation).
    reading = deferred<object>();
    b.sendSnapshot(CHANNEL, bob.sink);
    reading.resolve({ ...source });
    await settled();
    expect(bob.seen.at(-1)).toEqual({ state: "off" });
    expect(alice.seen).toEqual([{ state: "off" }, { state: "on" }]);
  });

  it("témoin : sans `snapshot`, l'arrivant sur B ne reçoit que le direct", async () => {
    const peer = network();
    const a = pod(peer, "A");
    const b = pod(peer, "B");
    const legacy: ChannelFactory = () => () => {};
    a.subscribe(CHANNEL, sinkOf().sink, legacy);
    const bob = sinkOf();
    b.subscribe(CHANNEL, bob.sink, legacy);
    b.sendSnapshot(CHANNEL, bob.sink);
    await settled();
    expect(bob.seen).toEqual([]);
    a.publish(CHANNEL, { state: "off" });
    await settled();
    expect(bob.seen).toEqual([{ state: "off" }]);
  });
});
