/**
 * Le flux de son par adresse (ADR `0034-media-contrat.md`, D26, étape 4) : son
 * cycle de vie, sur un faux `<audio>`. Le vrai son est jugé dans Chrome
 * (`clientMediaSourcesChrome.test.ts`).
 */
import { OfflineAudioContext } from "node-web-audio-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSources,
  httpStreamDriver,
} from "../src/web/sources/index";
import type { SourcesHost } from "../src/web/sources/index";
import { driverFaults } from "./sourceDriver";

/** Les adresses qui ne répondent pas, et celles qui se taisent. */
const dead = new Set<string>();
const mute = new Set<string>();
/** Les `<audio>` qui tiennent encore une adresse. */
const alive = new Set<FakeAudio>();
class FakeAudio extends EventTarget {
  crossOrigin: string | null = null;
  preload = "";
  error: { code: number } | null = null;
  ended = false;
  currentTime = 1;
  #src = "";
  get src(): string {
    return this.#src;
  }
  set src(url: string) {
    this.#src = url;
    alive.add(this);
  }
  play(): Promise<void> {
    if (mute.has(this.#src)) return new Promise(() => undefined);
    if (!dead.has(this.#src)) return Promise.resolve();
    this.error = { code: 4 };
    return Promise.reject(new DOMException("rien", "NotSupportedError"));
  }
  pause(): void {
    this.dispatchEvent(new Event("pause"));
  }
  removeAttribute(): void {
    this.#src = "";
    alive.delete(this);
  }
  load(): void {
    this.error = null;
  }
}
const only = (): FakeAudio => {
  const [one, ...others] = alive;
  if (one === undefined || others.length > 0)
    throw new Error(`${String(alive.size)} éléments en vie`);
  return one;
};
const context = new OfflineAudioContext(2, 128, 48_000);
const host: SourcesHost = {
  context,
  element: () => context.createGain(),
  input: () => {
    throw new Error("aucun flux ici");
  },
};
const A = { url: "a", label: "A" };
const B = { url: "b", label: "B" };
const open = async () => {
  const sources = createSources(host, { radio: httpStreamDriver() });
  return { sources, radio: await sources.types.radio.open(A) };
};

beforeEach(() => {
  vi.stubGlobal("Audio", FakeAudio);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const s of [dead, mute, alive]) s.clear();
});

describe("un flux de son par adresse", () => {
  it("tient le contrat d'un pilote, 30 cycles, aucune connexion gardée", async () => {
    expect(
      await driverFaults(httpStreamDriver(), A, host, { cycles: 30 }),
    ).toEqual([]);
    expect(alive.size).toBe(0);
  });

  it("changer d'adresse garde le nœud, puis rend l'ancienne connexion", async () => {
    const { sources, radio } = await open();
    const node = radio.sound[0].node;
    const facts: string[] = [];
    radio.onChange((f) => facts.push(f));
    expect(await radio.load(B)).toBe("applied");
    expect([radio.label, radio.url, radio.kind]).toEqual([
      "B",
      "b",
      "broadcast",
    ]);
    expect(radio.sound[0].node).toBe(node);
    expect(facts).toContain("label");
    await vi.waitFor(() => {
      expect(only().src).toBe("b");
    });
    // L'adresse quittée est libre, la neuve est prise.
    expect(sources.types.radio.holder(A)).toBeNull();
    expect(sources.types.radio.holder(B)).toBe(radio);
    await sources.close();
    expect(alive.size).toBe(0);
  });

  it("une adresse morte : refus codé, l'ancienne joue toujours", async () => {
    const { sources, radio } = await open();
    dead.add("b");
    await expect(radio.load(B)).rejects.toMatchObject({ reason: "network" });
    expect([radio.label, radio.state.phase, only().src]).toEqual([
      "A",
      "ready",
      "a",
    ]);
    expect(sources.types.radio.holder(B)).toBeNull();
    await expect(sources.types.radio.open(B)).rejects.toMatchObject({
      reason: "network",
    });
    await sources.close();
  });

  it("trois demandes de suite : la dernière gagne, rien ne traîne", async () => {
    const { sources, radio } = await open();
    mute.add("b");
    const asked = [
      radio.load(B),
      radio.load({ url: "c", label: "C" }),
      radio.load(A),
    ];
    expect(await Promise.all(asked)).toEqual([
      "superseded",
      "superseded",
      "applied",
    ]);
    await vi.waitFor(() => {
      expect(only().src).toBe("a");
    });
    await sources.close();
    expect(await radio.load(B)).toBe("superseded");
    expect(alive.size).toBe(0);
  });

  it("perdu, il se reprend seul, de moins en moins souvent ; fermé, il n'essaie plus", async () => {
    vi.useFakeTimers();
    const { sources, radio } = await open();
    const phases: string[] = [];
    radio.onChange(() => phases.push(radio.state.phase));
    dead.add("a");
    only().dispatchEvent(new Event("ended"));
    expect(radio.state).toEqual({ phase: "lost", loss: "network" });
    await vi.advanceTimersByTimeAsync(3500);
    expect(radio.state.phase).toBe("lost");
    dead.clear();
    await vi.advanceTimersByTimeAsync(6000);
    expect(phases).toEqual(["lost", "ready"]);
    expect(only().src).toBe("a");
    dead.add("a");
    only().dispatchEvent(new Event("ended"));
    const closing = sources.close();
    await vi.advanceTimersByTimeAsync(200);
    await closing;
    expect(vi.getTimerCount()).toBe(0);
    expect(alive.size).toBe(0);
  });

  it("perdu pendant un changement qui échoue : l'ancienne adresse se reprend", async () => {
    vi.useFakeTimers();
    const { sources, radio } = await open();
    mute.add("b");
    const old = only();
    const asked = radio.load(B);
    const refused = expect(asked).rejects.toMatchObject({ reason: "network" });
    old.dispatchEvent(new Event("ended"));
    await vi.advanceTimersByTimeAsync(15_000);
    await refused;
    expect(radio.state.phase).toBe("lost");
    await vi.advanceTimersByTimeAsync(1100);
    expect([radio.state.phase, radio.url]).toEqual(["ready", "a"]);
    const closing = sources.close();
    await vi.advanceTimersByTimeAsync(200);
    await closing;
    expect(alive.size).toBe(0);
  });

  it("mise en pause par le système : elle repart", async () => {
    const { sources, radio } = await open();
    const play = vi.spyOn(only(), "play");
    only().pause();
    expect(play).toHaveBeenCalledOnce();
    expect(radio.state.phase).toBe("ready");
    await sources.close();
  });

  it("mise en pause en boucle : elle cède, puis se reprend", async () => {
    vi.useFakeTimers();
    const { sources, radio } = await open();
    const one = only();
    one.pause();
    one.pause();
    expect(radio.state).toEqual({ phase: "lost", loss: "gone" });
    await vi.advanceTimersByTimeAsync(1100);
    expect(radio.state.phase).toBe("ready");
    const closing = sources.close();
    await vi.advanceTimersByTimeAsync(200);
    await closing;
  });

  it("figée sans le dire : perdue après 15 s, puis reprise ; un simple trou ne compte pas", async () => {
    vi.useFakeTimers();
    const { sources, radio } = await open();
    const one = only();
    one.dispatchEvent(new Event("waiting"));
    await vi.advanceTimersByTimeAsync(5000);
    one.dispatchEvent(new Event("playing"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(radio.state.phase).toBe("ready");
    one.dispatchEvent(new Event("waiting"));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(radio.state).toEqual({ phase: "lost", loss: "network" });
    await vi.advanceTimersByTimeAsync(1100);
    expect(radio.state.phase).toBe("ready");
    one.dispatchEvent(new Event("waiting"));
    const closing = sources.close();
    await vi.advanceTimersByTimeAsync(200);
    await closing;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("une adresse qui répond sans jamais sonner : refusée, aucun minuteur ne reste", async () => {
    vi.useFakeTimers();
    // Un contexte qui tourne, et un élément dont l'heure n'avance pas.
    vi.spyOn(context, "state", "get").mockReturnValue("running");
    const { sources, radio } = await open();
    const born = vi
      .spyOn(FakeAudio.prototype, "play")
      .mockImplementation(function (this: FakeAudio) {
        this.currentTime = 0;
        return Promise.resolve();
      });
    const refused = expect(radio.load(B)).rejects.toMatchObject({
      reason: "network",
    });
    await vi.advanceTimersByTimeAsync(15_100);
    await refused;
    expect(vi.getTimerCount()).toBe(0);
    expect(only().src).toBe("a");
    born.mockRestore();
    const closing = sources.close();
    await vi.advanceTimersByTimeAsync(200);
    await closing;
  });
});
