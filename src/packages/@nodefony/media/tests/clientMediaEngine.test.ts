import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MediaRouteError,
  createAudioEngine,
} from "../src/web/engine/AudioEngine";
import type { IAudioEngine } from "../src/web/engine/AudioEngine";
import {
  asAudioContext,
  asAudioNode,
  asElement,
  fakeAudioContext,
  fakeElement,
  fakeNode,
  recordingBus,
} from "./fixtures/fakeAudioContext";
import type {
  IFakeContext,
  IFakeContextOptions,
  IFakeElement,
} from "./fixtures/fakeAudioContext";

/*
 * Le moteur, hors du chemin nominal : ce qui se passe quand le contexte est
 * refusé, suspendu, interrompu ou fermé, quand le navigateur refuse la source
 * d'un élément, et ce qui reste (ou non) après `detach`, `release`, `close`.
 *
 * Le contexte est un factice STRICT (cf `fixtures/fakeAudioContext.ts`) : il
 * lève comme Chrome sur un second `createMediaElementSource` et sur un
 * `disconnect(cible)` sans câble. Ces tests prouvent donc aussi que le moteur
 * ne commet ni l'un ni l'autre.
 */

const MUSIC = { kind: "music", transport: "mse" } as const;

/** Un moteur sur un contexte factice ; `unlock()` reste à la charge du test. */
function bench(options: IFakeContextOptions = {}) {
  const bus = recordingBus();
  const ctx: IFakeContext = fakeAudioContext(options);
  let created = 0;
  const engine = createAudioEngine(bus, {
    createContext: () => {
      created++;
      return asAudioContext(ctx);
    },
  });
  return { bus, ctx, engine, contexts: () => created };
}

/** Le code du refus levé par `f`, `"autre"` pour toute autre erreur, `"accepté"` sinon. */
const reason = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    return e instanceof MediaRouteError ? e.reason : "autre";
  }
  return "accepté";
};

const attach = (engine: IAudioEngine, element: IFakeElement, into = "strip") =>
  engine.attach(asElement(element), MUSIC, asAudioNode(fakeNode(into)));

// Aucune horloge réelle : le délai de `resume()` et les fondus du graphe
// passent par des minuteries factices.
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("moteur — refus avant tout branchement", () => {
  it("sans Web Audio ni contexte : no-web-audio, et l'élément n'est pas touché", () => {
    expect(typeof globalThis.AudioContext).toBe("undefined");
    const engine = createAudioEngine(recordingBus());
    const video = fakeElement();
    expect(engine.refusal(asElement(video), MUSIC)?.reason).toBe(
      "no-web-audio",
    );
    expect(reason(() => attach(engine, video))).toBe("no-web-audio");
    expect(engine.attached).toBeNull();
  });

  it("Web Audio présent mais aucun unlock() : not-running", () => {
    vi.stubGlobal("AudioContext", function AudioContext() {
      throw new Error("le moteur ne doit pas créer de contexte sans unlock()");
    });
    const engine = createAudioEngine(recordingBus());
    expect(engine.refusal(asElement(fakeElement()), MUSIC)?.reason).toBe(
      "not-running",
    );
    expect(engine.session.context).toBeNull();
  });

  it("l'adresse lue est currentSrc, à défaut src ; vide : not-ready", async () => {
    const { engine } = bench();
    await engine.session.unlock();
    const video = fakeElement("");
    expect(engine.refusal(asElement(video), MUSIC)?.reason).toBe("not-ready");
    video.src = "https://media.example/ch1/live.m3u8";
    expect(engine.refusal(asElement(video), MUSIC)?.reason).toBe("not-mse");
    video.src = "blob:https://media.example/ch1";
    expect(engine.refusal(asElement(video), MUSIC)).toBeNull();
  });

  it("resume() rejeté : not-running, et la source de l'élément n'est PAS créée (il resterait lié à un contexte muet)", async () => {
    const { engine, ctx, bus } = bench({
      resume: () => Promise.reject(new Error("pas de geste")),
    });
    expect(await engine.session.unlock()).toBe("suspended");
    const video = fakeElement();
    expect(reason(() => attach(engine, video))).toBe("not-running");
    expect(engine.attached).toBeNull();
    expect(ctx.elementSources.size).toBe(0);
    // L'état n'a pas changé : rien n'est publié.
    expect(bus.of("onSessionState")).toEqual([]);
  });

  it("resume() sans réponse : la main revient après le délai, toujours not-running", async () => {
    const bus = recordingBus();
    const ctx = fakeAudioContext({
      resume: () => new Promise<void>(() => undefined),
    });
    const engine = createAudioEngine(bus, {
      createContext: () => asAudioContext(ctx),
      resumeTimeoutMs: 200,
    });
    const states: string[] = [];
    const unlocking = (async () => {
      states.push(await engine.session.unlock());
    })();
    await vi.advanceTimersByTimeAsync(199);
    expect(states).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await unlocking;
    expect(states).toEqual(["suspended"]);
    expect(reason(() => attach(engine, fakeElement()))).toBe("not-running");
  });
});

describe("moteur — une source par élément, pour toujours", () => {
  it("attach : l'élément entre dans le nœud reçu, et nulle part ailleurs", async () => {
    const { engine, ctx } = bench();
    await engine.session.unlock();
    const video = fakeElement();
    const strip = fakeNode("strip");
    engine.attach(asElement(video), MUSIC, asAudioNode(strip));
    expect(engine.attached).toBe(video);
    expect(ctx.elementSources.get(video)?.to).toEqual([strip]);
  });

  it("attach du même élément : sans effet (ni seconde source, ni second câble)", async () => {
    const { engine, ctx } = bench();
    await engine.session.unlock();
    const video = fakeElement();
    const strip = fakeNode("strip");
    engine.attach(asElement(video), MUSIC, asAudioNode(strip));
    engine.attach(asElement(video), MUSIC, asAudioNode(strip));
    expect(ctx.created.filter((t) => t === "element")).toEqual(["element"]);
    expect(ctx.elementSources.get(video)?.to).toEqual([strip]);
    // Pas même débranché puis rebranché : la coupure s'entendrait.
    expect(ctx.elementSources.get(video)?.disconnects).toBe(0);
  });

  it("attach du même élément vers une AUTRE entrée : le son y passe, et quitte la première", async () => {
    const { engine, ctx } = bench();
    await engine.session.unlock();
    const video = fakeElement();
    const first = fakeNode("strip");
    const second = fakeNode("strip");
    engine.attach(asElement(video), MUSIC, asAudioNode(first));
    engine.attach(asElement(video), MUSIC, asAudioNode(second));
    expect(engine.attached).toBe(video);
    expect(ctx.elementSources.get(video)?.to).toEqual([second]);
    expect(ctx.created.filter((t) => t === "element")).toEqual(["element"]);
  });

  it("detach : le son repart en direct, le contexte tourne toujours", async () => {
    const { engine, ctx } = bench();
    await engine.session.unlock();
    const video = fakeElement();
    attach(engine, video);
    engine.detach();
    expect(engine.attached).toBeNull();
    expect(ctx.elementSources.get(video)?.to).toEqual([ctx.destination]);
    expect(ctx.state).toBe("running");
    expect(ctx.calls.suspend).toBe(0);
    // Rappelé sans élément : rien, et surtout aucune erreur.
    engine.detach();
    expect(ctx.elementSources.get(video)?.to).toEqual([ctx.destination]);
  });

  it("detach puis attach : la source est REPRISE (un second createMediaElementSource lèverait), et quitte le direct", async () => {
    const { engine, ctx } = bench();
    await engine.session.unlock();
    const video = fakeElement();
    attach(engine, video);
    engine.detach();
    const strip = fakeNode("strip");
    engine.attach(asElement(video), MUSIC, asAudioNode(strip));
    expect(ctx.created.filter((t) => t === "element")).toEqual(["element"]);
    // Plus de câble direct : le son ne s'entendrait pas en double.
    expect(ctx.elementSources.get(video)?.to).toEqual([strip]);
  });

  it("attach d'un autre élément : le précédent est rendu au son direct", async () => {
    const { engine, ctx } = bench();
    await engine.session.unlock();
    const first = fakeElement("blob:https://media.example/ch1");
    const second = fakeElement("blob:https://media.example/ch2");
    const strip = fakeNode("strip");
    engine.attach(asElement(first), MUSIC, asAudioNode(strip));
    engine.attach(asElement(second), MUSIC, asAudioNode(strip));
    expect(engine.attached).toBe(second);
    expect(ctx.elementSources.get(first)?.to).toEqual([ctx.destination]);
    expect(ctx.elementSources.get(second)?.to).toEqual([strip]);
  });

  it("createMediaElementSource qui lève : MediaRouteError « element-bound », l'erreur du navigateur en cause, rien n'est retenu, et l'élément passe ensuite", async () => {
    const { engine, ctx } = bench();
    await engine.session.unlock();
    const bound = fakeElement("blob:https://media.example/ch1");
    ctx.refused.add(bound);
    let thrown: unknown = null;
    try {
      attach(engine, bound);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(MediaRouteError);
    expect((thrown as MediaRouteError).reason).toBe("element-bound");
    const cause = (thrown as MediaRouteError).cause;
    expect(cause).toBeInstanceOf(DOMException);
    expect((cause as DOMException).name).toBe("InvalidStateError");
    expect(engine.attached).toBeNull();
    // L'échec n'est pas gardé : si le navigateur accepte plus tard, l'élément passe.
    ctx.refused.delete(bound);
    const strip = fakeNode("strip");
    engine.attach(asElement(bound), MUSIC, asAudioNode(strip));
    expect(engine.attached).toBe(bound);
    expect(ctx.elementSources.get(bound)?.to).toEqual([strip]);
  });

  it("createMediaElementSource qui lève pour le SUIVANT : le précédent n'est plus dit branché, et s'entend en direct", async () => {
    const { engine, ctx } = bench();
    await engine.session.unlock();
    const first = fakeElement("blob:https://media.example/ch1");
    const second = fakeElement("blob:https://media.example/ch2");
    attach(engine, first);
    ctx.refused.add(second);
    expect(reason(() => attach(engine, second))).toBe("element-bound");
    expect(engine.attached).toBeNull();
    expect(ctx.elementSources.get(first)?.to).toEqual([ctx.destination]);
  });
});

describe("moteur — changements d'état du contexte", () => {
  it("interrupted (relayé du navigateur) : publié, attach refusé ; de retour à running : accepté", async () => {
    const { engine, ctx, bus } = bench();
    await engine.session.unlock();
    const video = fakeElement();
    ctx.emit("interrupted");
    expect(engine.session.state).toBe("interrupted");
    expect(reason(() => attach(engine, video))).toBe("not-running");
    expect(ctx.elementSources.size).toBe(0);
    ctx.emit("running");
    expect(reason(() => attach(engine, video))).toBe("accepté");
    expect(bus.of("onSessionState")).toEqual([
      ["running"],
      ["interrupted"],
      ["running"],
    ]);
  });

  it("un statechange sans changement d'état ne publie rien", async () => {
    const { engine, ctx, bus } = bench();
    await engine.session.unlock();
    ctx.emit("running");
    ctx.emit("running");
    expect(bus.of("onSessionState")).toEqual([["running"]]);
  });

  it("contexte suspendu par le navigateur : l'élément reste dit branché (il reprendra avec le contexte), un nouveau est refusé", async () => {
    const { engine, ctx } = bench();
    await engine.session.unlock();
    const video = fakeElement();
    const strip = fakeNode("strip");
    engine.attach(asElement(video), MUSIC, asAudioNode(strip));
    ctx.emit("suspended");
    expect(engine.attached).toBe(video);
    expect(ctx.elementSources.get(video)?.to).toEqual([strip]);
    expect(
      reason(() => attach(engine, fakeElement("blob:https://media.example/2"))),
    ).toBe("not-running");
    // Le refus n'a pas débranché l'élément en place.
    expect(engine.attached).toBe(video);
  });
});

describe("moteur — release : l'élément s'en va", () => {
  it("débranche la source de tout (pas de retour au direct) et suspend le contexte", async () => {
    const { engine, ctx, bus } = bench();
    await engine.session.unlock();
    const video = fakeElement();
    attach(engine, video);
    await engine.release();
    expect(engine.attached).toBeNull();
    expect(ctx.elementSources.get(video)?.to).toEqual([]);
    expect(ctx.state).toBe("suspended");
    expect(bus.of("onSessionState")).toEqual([["running"], ["suspended"]]);
  });

  it("sans contexte, sans élément, ou rappelé : se tient, sans erreur", async () => {
    const cold = createAudioEngine(recordingBus());
    await expect(cold.release()).resolves.toBeUndefined();
    const { engine, ctx } = bench();
    await engine.session.unlock();
    await engine.release();
    await engine.release();
    // Le second appel trouve le contexte déjà suspendu : il ne le re-suspend pas.
    expect(ctx.calls.suspend).toBe(1);
    expect(ctx.state).toBe("suspended");
  });

  it("suspend() rejeté par le navigateur : release() ne lève pas, l'élément est quand même lâché", async () => {
    const { engine, ctx } = bench({
      suspend: () => Promise.reject(new Error("refusé")),
    });
    await engine.session.unlock();
    const video = fakeElement();
    attach(engine, video);
    await expect(engine.release()).resolves.toBeUndefined();
    expect(engine.attached).toBeNull();
    expect(ctx.elementSources.get(video)?.to).toEqual([]);
  });

  it("après release : unlock() puis attach() rebranchent le même élément, sans seconde source", async () => {
    const { engine, ctx } = bench();
    await engine.session.unlock();
    const video = fakeElement();
    attach(engine, video);
    await engine.release();
    expect(reason(() => attach(engine, video))).toBe("not-running");
    expect(await engine.session.unlock()).toBe("running");
    const strip = fakeNode("strip");
    engine.attach(asElement(video), MUSIC, asAudioNode(strip));
    expect(ctx.created.filter((t) => t === "element")).toEqual(["element"]);
    expect(ctx.elementSources.get(video)?.to).toEqual([strip]);
  });
});

describe("moteur — close : définitif", () => {
  it("ferme le contexte, oublie l'élément, publie closed", async () => {
    const { engine, ctx, bus } = bench();
    await engine.session.unlock();
    attach(engine, fakeElement());
    await engine.close();
    expect(ctx.state).toBe("closed");
    expect(engine.session.state).toBe("closed");
    expect(engine.attached).toBeNull();
    expect(bus.of("onSessionState").at(-1)).toEqual(["closed"]);
  });

  it("rappelé : le contexte n'est fermé qu'une fois (un second close() natif rejetterait)", async () => {
    const { engine, ctx, bus } = bench();
    await engine.session.unlock();
    await engine.close();
    await engine.close();
    expect(ctx.calls.close).toBe(1);
    expect(bus.of("onSessionState").filter(([s]) => s === "closed")).toEqual([
      ["closed"],
    ]);
  });

  it("sans contexte : se tient, et ne crée rien", async () => {
    const { engine, contexts } = bench();
    await expect(engine.close()).resolves.toBeUndefined();
    expect(contexts()).toBe(0);
    expect(engine.session.context).toBeNull();
  });

  it("après close : plus de graphe, tout branchement lève not-running, tout démontage est sans effet", async () => {
    const { engine, ctx } = bench();
    await engine.session.unlock();
    const room = engine.createBus("room");
    const video = fakeElement();
    attach(engine, video);
    await engine.close();
    expect(engine.graph).toBeNull();
    expect(reason(() => engine.speakers)).toBe("not-running");
    expect(reason(() => engine.createBus("other"))).toBe("not-running");
    expect(
      reason(() =>
        engine.attachSource("gen", {
          node: asAudioNode(fakeNode("generator")),
          kind: "music",
        }),
      ),
    ).toBe("not-running");
    expect(reason(() => attach(engine, video))).toBe("not-running");
    expect(reason(() => engine.connect(room, room))).toBe("not-running");
    // Démontages : silencieux.
    const wires = [...(ctx.elementSources.get(video)?.to ?? [])];
    expect(() => {
      engine.detach();
      engine.detachSource("gen");
      engine.disconnect(room, room);
    }).not.toThrow();
    await expect(engine.release()).resolves.toBeUndefined();
    // Aucun nœud d'un contexte fermé n'est recâblé.
    expect(ctx.elementSources.get(video)?.to).toEqual(wires);
    expect(ctx.calls.suspend).toBe(0);
  });

  it("après close : unlock() rend closed sans recréer de contexte", async () => {
    const { engine, contexts } = bench();
    await engine.session.unlock();
    await engine.close();
    expect(await engine.session.unlock()).toBe("closed");
    expect(contexts()).toBe(1);
  });

  it("contexte fermé PAR LE NAVIGATEUR, élément branché : detach() et release() oublient l'élément sans toucher aux nœuds", async () => {
    const { engine, ctx } = bench();
    await engine.session.unlock();
    const video = fakeElement();
    const strip = fakeNode("strip");
    engine.attach(asElement(video), MUSIC, asAudioNode(strip));
    ctx.emit("closed");
    engine.detach();
    expect(engine.attached).toBeNull();
    expect(ctx.elementSources.get(video)?.to).toEqual([strip]);
    // Même chose par release(), sur un autre moteur.
    const other = bench();
    await other.engine.session.unlock();
    const video2 = fakeElement();
    other.engine.attach(asElement(video2), MUSIC, asAudioNode(strip));
    other.ctx.emit("closed");
    await other.engine.release();
    expect(other.engine.attached).toBeNull();
    expect(other.ctx.elementSources.get(video2)?.to).toEqual([strip]);
    expect(other.ctx.calls.suspend).toBe(0);
  });

  it("close() natif rejeté : l'erreur sort, mais le moteur a déjà lâché l'élément", async () => {
    const { engine } = bench({
      close: () => Promise.reject(new Error("fermeture refusée")),
    });
    await engine.session.unlock();
    attach(engine, fakeElement());
    await expect(engine.close()).rejects.toThrow("fermeture refusée");
    expect(engine.attached).toBeNull();
  });
});

describe("moteur — un élément dans le graphe (attachSource)", () => {
  it("le graphe est le même d'un appel à l'autre, tant que le contexte vit", async () => {
    const { engine } = bench();
    expect(engine.graph).toBeNull();
    await engine.session.unlock();
    const graph = engine.graph;
    expect(graph).not.toBeNull();
    expect(engine.graph).toBe(graph);
  });

  it("session hors running : l'élément est refusé par la même porte qu'attach(), et rien n'entre au graphe", async () => {
    const { engine, ctx } = bench();
    await engine.session.unlock();
    ctx.emit("suspended");
    const video = fakeElement();
    expect(
      reason(() =>
        engine.attachSource("tv", { element: asElement(video), ...MUSIC }),
      ),
    ).toBe("not-running");
    expect(engine.graph?.sources).toEqual([]);
    expect(ctx.elementSources.size).toBe(0);
  });

  it("élément déjà lié à un autre contexte : « element-bound » aussi par le graphe, et rien n'y entre", async () => {
    const { engine, ctx } = bench();
    await engine.session.unlock();
    const video = fakeElement();
    ctx.refused.add(video);
    expect(
      reason(() =>
        engine.attachSource("tv", { element: asElement(video), ...MUSIC }),
      ),
    ).toBe("element-bound");
    expect(engine.graph?.sources).toEqual([]);
  });

  it("detachSource : l'élément est rendu au son direct ; rattaché, sa source est reprise", async () => {
    const { engine, ctx } = bench();
    await engine.session.unlock();
    const video = fakeElement();
    const spec = { element: asElement(video), ...MUSIC };
    const tv = engine.attachSource("tv", spec);
    engine.connect(tv, engine.speakers);
    engine.detachSource("tv");
    expect(engine.graph?.sources).toEqual([]);
    expect(ctx.elementSources.get(video)?.to).toEqual([ctx.destination]);
    engine.attachSource("tv", spec);
    expect(ctx.created.filter((t) => t === "element")).toEqual(["element"]);
    expect(ctx.elementSources.get(video)?.to).not.toContain(ctx.destination);
    // Identifiant inconnu : sans effet.
    expect(() => {
      engine.detachSource("inconnu");
    }).not.toThrow();
  });
});
