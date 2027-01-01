import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GAIN_MAX_DB, NEUTRAL_SETTINGS } from "../src/web/console/presets";
import { MediaRouteError } from "../src/web/engine/AudioEngine";
import { silentStereo } from "../src/web/engine/taps/LevelTap";
import { createPlayerAudio } from "../src/web/console/PlayerAudio";
import type { IPlayerAudio } from "../src/web/console/PlayerAudio";
import {
  asAudioContext,
  asAudioNode,
  asElement,
  fakeAudioContext,
  fakeElement,
  fakeNode,
  fakeWorkletNodeClass,
  recordingBus,
} from "./fixtures/fakeAudioContext";
import type {
  IFakeContext,
  IFakeContextOptions,
  IFakeNode,
} from "./fixtures/fakeAudioContext";

/*
 * Le son du lecteur, hors du chemin nominal : branchement refusé, source que
 * le navigateur refuse, module de mesure qui ne charge pas ou charge trop
 * tard, et ce qui reste après `detach`, `release`, `close` — en particulier,
 * plus AUCUN événement publié par une mesure qu'on a retirée.
 *
 * Contexte factice strict (cf `fixtures/fakeAudioContext.ts`), minuteries
 * factices : les seules attentes sont des micro-tâches, vidées par `settle()`.
 */

const METERS = {
  levelFft: 2048,
  spectrumFft: 2048,
  resolution: "third",
} as const;

/** Laisse aboutir les promesses déjà tenues (chargement du module, fermeture). */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

/** Un lecteur sur un contexte factice ; `unlock()` reste à la charge du test. */
function bench(options: IFakeContextOptions = {}) {
  const bus = recordingBus();
  const ctx: IFakeContext = fakeAudioContext(options);
  const tv = createPlayerAudio(bus, {
    createContext: () => asAudioContext(ctx),
  });
  return { bus, ctx, tv };
}

/** Un lecteur dont la session tourne et où un élément est branché. */
async function playing(options: IFakeContextOptions = {}) {
  const b = bench(options);
  await b.tv.engine.session.unlock();
  const video = fakeElement();
  b.tv.attach(asElement(video), "mse");
  return { ...b, video };
}

/** Pose un `AudioWorkletNode` factice sur `globalThis` (retiré par `afterEach`). */
function withWorklet() {
  const worklet = fakeWorkletNodeClass();
  vi.stubGlobal("AudioWorkletNode", worklet.Node);
  return worklet;
}

/** Une promesse que le test tient ou rompt quand il veut. */
function deferred() {
  let resolve: () => void = () => undefined;
  let reject: (e: Error) => void = () => undefined;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Un relevé du processeur : intégrée `i`, crête `p`, après `n` blocs. */
const message = (i: number, p: number, n: number) => ({
  m: i,
  s: i,
  i,
  p,
  n,
});

/** Les nœuds branchés sur un nœud de ce type (qui « écoute » encore). */
const feeding = (ctx: IFakeContext, type: string): IFakeNode[] =>
  ctx.nodes.filter((n) => n.to.some((t) => t.type === type));

const refusalOf = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    return e instanceof MediaRouteError ? e.reason : "autre";
  }
  return "accepté";
};

const statuses = (bus: ReturnType<typeof recordingBus>) =>
  bus.of("onLoudnessStatus").map(([s]) => s);

// Aucune horloge réelle : le délai de `resume()` et le débranchement différé
// du compresseur passent par des minuteries factices.
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("lecteur — branchement", () => {
  it("session non démarrée : MediaRouteError not-running, rien n'est construit ni publié", async () => {
    const { tv, ctx, bus } = bench({
      resume: () => Promise.reject(new Error("pas de geste")),
    });
    await tv.engine.session.unlock();
    expect(refusalOf(() => tv.attach(asElement(fakeElement()), "mse"))).toBe(
      "not-running",
    );
    expect(tv.active).toBe(false);
    expect(ctx.created).toEqual([]);
    expect(bus.events).toEqual([]);
  });

  it("HLS natif : refusé avant de toucher à l'élément", async () => {
    const { tv, ctx } = bench();
    await tv.engine.session.unlock();
    expect(refusalOf(() => tv.attach(asElement(fakeElement()), "native"))).toBe(
      "native-hls",
    );
    expect(ctx.elementSources.size).toBe(0);
    expect(tv.active).toBe(false);
  });

  it("branché : actif, publié une fois, la tranche sort sur les haut-parleurs", async () => {
    const { tv, ctx, bus, video } = await playing();
    expect(tv.active).toBe(true);
    expect(tv.engine.attached).toBe(video);
    expect(bus.of("onSource")).toEqual([[true]]);
    expect(feeding(ctx, "destination").length).toBe(1);
    // L'élément n'atteint les haut-parleurs que par la tranche.
    expect(ctx.elementSources.get(video)?.to).not.toContain(ctx.destination);
  });

  it("un second élément prend la place : toujours actif, rien de republié, le premier s'entend en direct", async () => {
    const { tv, ctx, bus, video } = await playing();
    const next = fakeElement("blob:https://media.example/ch2");
    const before = ctx.created.length;
    tv.attach(asElement(next), "mse");
    expect(tv.engine.attached).toBe(next);
    expect(bus.of("onSource")).toEqual([[true]]);
    expect(ctx.elementSources.get(video)?.to).toEqual([ctx.destination]);
    // La tranche est la même : seul le nœud du nouvel élément a été créé.
    expect(ctx.created.slice(before)).toEqual(["element"]);
  });

  it("les réglages demandés AVANT le branchement s'appliquent à la tranche dès qu'elle existe", async () => {
    const { tv, ctx } = bench();
    await tv.engine.session.unlock();
    tv.apply({ ...NEUTRAL_SETTINGS, night: true, gainDb: 40 });
    // Le fader demandé hors bornes est retenu borné.
    expect(tv.settings.gainDb).toBe(GAIN_MAX_DB);
    expect(tv.reduction()).toBe(0);
    // Le débranchement après fondu n'a lieu qu'en temps réel (`instanceof
    // AudioContext`) : le contexte factice s'y fait passer, comme dans une page.
    vi.stubGlobal(
      "AudioContext",
      class {
        static [Symbol.hasInstance](x: unknown): boolean {
          return x === ctx;
        }
      },
    );
    tv.attach(asElement(fakeElement()), "mse");
    for (const n of ctx.nodes) if (n.type === "compressor") n.reduction = -4;
    // Mode nuit : le compresseur est dans le chemin, sa réduction se lit.
    expect(tv.reduction()).toBe(-4);
    // Mode nuit éteint : le compresseur sort du chemin une fois le fondu fini.
    tv.apply(NEUTRAL_SETTINGS);
    vi.runAllTimers();
    expect(tv.reduction()).toBe(0);
  });

  it("le navigateur refuse la source de l'élément : « element-bound », le lecteur reste inactif et muet d'événements, un autre élément passe ensuite", async () => {
    const { tv, ctx, bus } = bench();
    await tv.engine.session.unlock();
    const bound = fakeElement("blob:https://media.example/ch1");
    ctx.refused.add(bound);
    expect(refusalOf(() => tv.attach(asElement(bound), "mse"))).toBe(
      "element-bound",
    );
    expect(tv.active).toBe(false);
    expect(bus.of("onSource")).toEqual([]);
    expect(tv.levels(silentStereo())).toBe(false);
    tv.attach(asElement(fakeElement("blob:https://media.example/ch2")), "mse");
    expect(tv.active).toBe(true);
    expect(bus.of("onSource")).toEqual([[true]]);
  });
});

describe("lecteur — vumètre et spectre", () => {
  it("sans élément branché : openMeters ne pose rien, les lectures rendent false", async () => {
    const { tv, ctx } = bench();
    tv.openMeters(METERS);
    await tv.engine.session.unlock();
    tv.openMeters(METERS);
    expect(tv.bands).toBeNull();
    expect(tv.levels(silentStereo())).toBe(false);
    expect(tv.spectrum(new Float32Array(31))).toBe(false);
    expect(ctx.created).not.toContain("analyser");
  });

  it("posés : le niveau lu est celui du signal en sortie de tranche, daté par l'horloge du contexte", async () => {
    const { tv, ctx } = await playing();
    tv.openMeters(METERS);
    ctx.signal.sample = 0.5;
    ctx.signal.binDb = -30;
    ctx.currentTime = 2.5;
    const out = silentStereo();
    expect(tv.levels(out)).toBe(true);
    // 0,5 en continu : crête et efficace à 20·log10(0,5) = −6,02 dBFS.
    const db = 20 * Math.log10(0.5);
    expect(out.left.peak).toBeCloseTo(db, 9);
    expect(out.left.rms).toBeCloseTo(db, 9);
    expect(out.right.peak).toBeCloseTo(db, 9);
    expect(out.left.atMs).toBe(2500);
    const layout = tv.bands;
    expect(layout).not.toBeNull();
    const bands = new Float32Array(64).fill(Number.NaN);
    expect(tv.spectrum(bands)).toBe(true);
    expect(Number.isNaN(bands[0])).toBe(false);
  });

  it("closeMeters : plus rien n'est branché sur la sortie pour mesurer, les lectures rendent false", async () => {
    const { tv, ctx } = await playing();
    tv.openMeters(METERS);
    expect(feeding(ctx, "analyser").length).toBeGreaterThan(0);
    tv.closeMeters();
    expect(feeding(ctx, "analyser")).toEqual([]);
    expect(feeding(ctx, "splitter").filter((n) => n.to.length > 1)).toEqual([]);
    expect(tv.bands).toBeNull();
    expect(tv.levels(silentStereo())).toBe(false);
    expect(tv.spectrum(new Float32Array(31))).toBe(false);
    // Rappelé : sans effet (un second disconnect d'un câble absent lèverait).
    expect(() => {
      tv.closeMeters();
    }).not.toThrow();
    expect(tv.active).toBe(true);
  });

  it("openMeters rappelé : les anciens points de mesure sont retirés, pas empilés", async () => {
    const { tv, ctx } = await playing();
    tv.openMeters(METERS);
    const once = feeding(ctx, "analyser").length;
    tv.openMeters({ ...METERS, resolution: "octave" });
    tv.openMeters(METERS);
    expect(feeding(ctx, "analyser").length).toBe(once);
  });

  it("élément débranché par le moteur lui-même, points de mesure encore posés : les lectures rendent false (rien ne traverse la tranche)", async () => {
    const { tv } = await playing();
    tv.openMeters(METERS);
    tv.engine.detach();
    expect(tv.bands).not.toBeNull();
    expect(tv.levels(silentStereo())).toBe(false);
    expect(tv.spectrum(new Float32Array(31))).toBe(false);
  });

  it("detach : les mesures sont retirées avec l'élément", async () => {
    const { tv, ctx } = await playing();
    tv.openMeters(METERS);
    tv.detach();
    expect(tv.bands).toBeNull();
    expect(tv.levels(silentStereo())).toBe(false);
    expect(feeding(ctx, "analyser")).toEqual([]);
  });
});

describe("lecteur — mesure d'intensité (LUFS)", () => {
  it("demandée sans élément : reste off, aucun module chargé ; elle démarre au branchement", async () => {
    const worklet = withWorklet();
    const { tv, ctx, bus } = bench();
    await tv.engine.session.unlock();
    tv.watchLoudness(true);
    expect(tv.loudnessStatus).toBe("off");
    expect(ctx.calls.addModule).toBe(0);
    tv.attach(asElement(fakeElement()), "mse");
    expect(tv.loudnessStatus).toBe("loading");
    await settle();
    expect(tv.loudnessStatus).toBe("on");
    expect(statuses(bus)).toEqual(["loading", "on"]);
    expect(worklet.instances.length).toBe(1);
    expect(worklet.instances.at(0)?.port.started).toBe(true);
    expect(feeding(ctx, "worklet").length).toBe(1);
  });

  it("un relevé est publié et lisible ; la normalisation ne bouge pas tant qu'elle n'est pas demandée", async () => {
    const worklet = withWorklet();
    const { tv, ctx, bus } = await playing();
    tv.watchLoudness(true);
    await settle();
    ctx.currentTime = 4;
    worklet.instances.at(0)?.port.deliver(message(-17, -1, 60));
    expect(bus.of("onLoudness").length).toBe(1);
    expect(bus.of("onLoudness").at(0)?.at(1)).toBe(60);
    expect(tv.loudness).toEqual({
      momentary: -17,
      shortTerm: -17,
      integrated: -17,
      maxPeak: -1,
      atMs: 4000,
    });
    expect(tv.normalizationDb).toBe(0);
    expect(bus.of("onNormalization")).toEqual([]);
    // Redemander ce qui tourne déjà ne recharge rien et ne change pas l'état.
    tv.watchLoudness(true);
    tv.apply(NEUTRAL_SETTINGS);
    await settle();
    expect(tv.loudnessStatus).toBe("on");
    expect(statuses(bus)).toEqual(["loading", "on"]);
    expect(worklet.instances.length).toBe(1);
  });

  it("un message étranger sur le port est ignoré", async () => {
    const worklet = withWorklet();
    const { tv, bus } = await playing();
    tv.watchLoudness(true);
    await settle();
    worklet.instances.at(0)?.port.deliver("bonjour");
    worklet.instances.at(0)?.port.deliver(null);
    worklet.instances.at(0)?.port.deliver({ m: 0 });
    expect(bus.of("onLoudness")).toEqual([]);
  });

  it("normalisation : elle demande la mesure d'elle-même, corrige vers −23 LUFS, publie chaque changement une fois, et rend la main quand on l'éteint", async () => {
    const worklet = withWorklet();
    const { tv, bus } = await playing();
    tv.apply({ ...NEUTRAL_SETTINGS, normalize: true });
    expect(tv.loudnessStatus).toBe("loading");
    await settle();
    const port = worklet.instances.at(0)?.port;
    // Moins de 3 s de mesure : pas encore de correction.
    port?.deliver(message(-17, -1, 29));
    expect(tv.normalizationDb).toBe(0);
    // −17 LUFS mesurés : −6 dB pour atteindre −23.
    port?.deliver(message(-17, -1, 60));
    expect(tv.normalizationDb).toBe(-6);
    port?.deliver(message(-17, -1, 61));
    expect(bus.of("onNormalization")).toEqual([[-6]]);
    // Éteinte, et personne ne regarde les LUFS : la mesure s'arrête, la correction retombe.
    tv.apply(NEUTRAL_SETTINGS);
    expect(tv.normalizationDb).toBe(0);
    expect(tv.loudnessStatus).toBe("off");
    expect(tv.loudness).toBeNull();
  });

  it("plus personne ne la demande : le processeur est débranché, et un relevé tardif n'est PAS publié", async () => {
    const worklet = withWorklet();
    const { tv, ctx, bus } = await playing();
    tv.watchLoudness(true);
    await settle();
    tv.watchLoudness(false);
    expect(tv.loudnessStatus).toBe("off");
    expect(feeding(ctx, "worklet")).toEqual([]);
    worklet.instances.at(0)?.port.deliver(message(-17, -1, 60));
    expect(bus.of("onLoudness")).toEqual([]);
    expect(statuses(bus)).toEqual(["loading", "on", "off"]);
  });

  it("newProgram : l'intégrée repart de zéro (ordre envoyé au processeur) ; sans mesure, sans effet", async () => {
    const worklet = withWorklet();
    const { tv } = await playing();
    expect(() => {
      tv.newProgram();
    }).not.toThrow();
    tv.watchLoudness(true);
    await settle();
    const port = worklet.instances.at(0)?.port;
    port?.deliver(message(-17, -1, 60));
    tv.newProgram();
    expect(port?.posted).toEqual(["reset"]);
    expect(tv.loudness?.integrated).toBe(-Infinity);
    expect(tv.loudness?.maxPeak).toBe(-Infinity);
  });

  it("le module ne charge pas (CSP, HTTP) : failed, publié une fois, sans relance à chaque demande", async () => {
    withWorklet();
    const { tv, ctx, bus, video } = await playing({
      addModule: () => Promise.reject(new Error("refusé par la CSP")),
    });
    tv.watchLoudness(true);
    await settle();
    expect(tv.loudnessStatus).toBe("failed");
    expect(tv.loudness).toBeNull();
    // Ni l'arrêt ni une nouvelle demande n'effacent l'échec, ni ne rechargent.
    tv.watchLoudness(false);
    tv.watchLoudness(true);
    tv.detach();
    tv.attach(asElement(video), "mse");
    await tv.release();
    await settle();
    expect(tv.loudnessStatus).toBe("failed");
    expect(statuses(bus)).toEqual(["loading", "failed"]);
    // Un seul chargement : le texte, puis l'adresse du fichier.
    expect(ctx.calls.addModule).toBe(2);
    // Le son, lui, n'a rien perdu.
    expect(bus.of("onSource")).toEqual([[true], [false], [true], [false]]);
  });

  it("AudioWorkletNode absent du navigateur : failed, sans exception non rattrapée", async () => {
    expect(typeof globalThis.AudioWorkletNode).toBe("undefined");
    const { tv } = await playing();
    tv.watchLoudness(true);
    await settle();
    expect(tv.loudnessStatus).toBe("failed");
    expect(tv.active).toBe(true);
  });

  it("élément retiré PENDANT le chargement du module : la mesure ne démarre pas (ni « on » publié, ni processeur à l'écoute)", async () => {
    const worklet = withWorklet();
    const loading = deferred();
    const { tv, ctx, bus } = await playing({
      addModule: () => loading.promise,
    });
    tv.watchLoudness(true);
    tv.detach();
    expect(tv.loudnessStatus).toBe("off");
    loading.resolve();
    await settle();
    expect(tv.loudnessStatus).toBe("off");
    expect(statuses(bus)).toEqual(["loading", "off"]);
    expect(feeding(ctx, "worklet")).toEqual([]);
    // Pas même un processeur créé pour être aussitôt jeté.
    expect(worklet.instances.length).toBe(0);
    for (const node of worklet.instances)
      node.port.deliver(message(-17, -1, 60));
    expect(bus.of("onLoudness")).toEqual([]);
  });

  it("élément retiré puis rebranché PENDANT le chargement : UN seul processeur mesure (un relevé = une publication)", async () => {
    const worklet = withWorklet();
    const loading = deferred();
    const { tv, ctx, bus, video } = await playing({
      addModule: () => loading.promise,
    });
    tv.watchLoudness(true);
    tv.detach();
    tv.attach(asElement(video), "mse");
    loading.resolve();
    await settle();
    expect(tv.loudnessStatus).toBe("on");
    expect(statuses(bus)).toEqual(["loading", "off", "loading", "on"]);
    // Un seul chargement, un seul processeur : le second n'a jamais existé.
    expect(ctx.calls.addModule).toBe(1);
    expect(worklet.instances.length).toBe(1);
    const wired = feeding(ctx, "worklet")
      .flatMap((n) => n.to)
      .filter((n) => n.type === "worklet");
    expect(wired.length).toBe(1);
    const listening = worklet.instances.filter(
      (n) => n.port.listeners.size > 0,
    );
    expect(listening.length).toBe(1);
    // Chaque processeur créé émet : un seul doit être entendu.
    for (const node of worklet.instances)
      node.port.deliver(message(-17, -1, 60));
    expect(bus.of("onLoudness").length).toBe(1);
  });

  it("release() PENDANT le chargement : la mesure ne démarre pas après coup", async () => {
    const worklet = withWorklet();
    const loading = deferred();
    const { tv, ctx, bus } = await playing({
      addModule: () => loading.promise,
    });
    tv.watchLoudness(true);
    await tv.release();
    loading.resolve();
    await settle();
    expect(tv.loudnessStatus).toBe("off");
    expect(statuses(bus)).toEqual(["loading", "off"]);
    expect(feeding(ctx, "worklet")).toEqual([]);
    expect(worklet.instances.every((n) => n.port.listeners.size === 0)).toBe(
      true,
    );
  });
});

describe("lecteur — fin de vie", () => {
  /** L'état d'un lecteur qui ne produit plus rien. */
  const expectSilent = (tv: IPlayerAudio) => {
    expect(tv.active).toBe(false);
    expect(tv.bands).toBeNull();
    expect(tv.loudness).toBeNull();
    expect(tv.levels(silentStereo())).toBe(false);
    expect(tv.spectrum(new Float32Array(31))).toBe(false);
  };

  it("detach : son direct, inactif, publié une fois même rappelé ; le contexte tourne", async () => {
    const { tv, ctx, bus, video } = await playing();
    tv.detach();
    tv.detach();
    expectSilent(tv);
    expect(bus.of("onSource")).toEqual([[true], [false]]);
    expect(ctx.elementSources.get(video)?.to).toEqual([ctx.destination]);
    expect(ctx.state).toBe("running");
  });

  it("detach avant tout branchement, et avant tout contexte : sans effet", () => {
    const { tv, bus } = bench();
    expect(() => {
      tv.detach();
      tv.closeMeters();
      tv.newProgram();
      tv.watchLoudness(false);
    }).not.toThrow();
    expect(bus.events).toEqual([]);
  });

  it("release : mesures retirées, contexte suspendu, tout est publié ; plus aucun relevé ensuite", async () => {
    const worklet = withWorklet();
    const { tv, ctx, bus, video } = await playing();
    tv.openMeters(METERS);
    tv.watchLoudness(true);
    await settle();
    await tv.release();
    expectSilent(tv);
    expect(tv.loudnessStatus).toBe("off");
    expect(ctx.state).toBe("suspended");
    expect(ctx.elementSources.get(video)?.to).toEqual([]);
    expect(feeding(ctx, "analyser")).toEqual([]);
    expect(feeding(ctx, "worklet")).toEqual([]);
    expect(bus.of("onSource")).toEqual([[true], [false]]);
    expect(bus.of("onSessionState").at(-1)).toEqual(["suspended"]);
    worklet.instances.at(0)?.port.deliver(message(-17, -1, 60));
    expect(bus.of("onLoudness")).toEqual([]);
  });

  it("release rappelé, ou sans rien de branché : se tient, sans rien publier de plus", async () => {
    const { tv, bus } = await playing();
    await tv.release();
    const count = bus.events.length;
    await expect(tv.release()).resolves.toBeUndefined();
    expect(bus.events.length).toBe(count);
    const cold = bench();
    await expect(cold.tv.release()).resolves.toBeUndefined();
    expect(cold.bus.events).toEqual([]);
  });

  it("après release : unlock() puis attach() rendent le son à la MÊME tranche, la mesure demandée repart", async () => {
    const worklet = withWorklet();
    const { tv, ctx, bus, video } = await playing();
    tv.watchLoudness(true);
    await settle();
    await tv.release();
    expect(refusalOf(() => tv.attach(asElement(video), "mse"))).toBe(
      "not-running",
    );
    await tv.engine.session.unlock();
    const before = ctx.created.length;
    tv.attach(asElement(video), "mse");
    await settle();
    expect(tv.active).toBe(true);
    // Ni seconde tranche, ni seconde source d'élément.
    expect(ctx.created.slice(before)).toEqual([]);
    expect(tv.loudnessStatus).toBe("on");
    expect(worklet.instances.length).toBe(2);
    expect(bus.of("onSource")).toEqual([[true], [false], [true]]);
  });

  it("close : contexte fermé, lecteur inactif, mesure d'intensité éteinte — et publiée comme telle", async () => {
    withWorklet();
    const { tv, ctx, bus } = await playing();
    tv.openMeters(METERS);
    tv.watchLoudness(true);
    await settle();
    await tv.close();
    expectSilent(tv);
    expect(ctx.state).toBe("closed");
    expect(tv.loudnessStatus).toBe("off");
    expect(statuses(bus)).toEqual(["loading", "on", "off"]);
    expect(bus.of("onSource")).toEqual([[true], [false]]);
    expect(bus.of("onSessionState").at(-1)).toEqual(["closed"]);
    expect(tv.normalizationDb).toBe(0);
    expect(tv.reduction()).toBe(0);
  });

  it("après close : un relevé resté en file dans le port n'est plus publié", async () => {
    const worklet = withWorklet();
    const { tv, bus } = await playing();
    tv.apply({ ...NEUTRAL_SETTINGS, normalize: true });
    await settle();
    await tv.close();
    const count = bus.events.length;
    worklet.instances.at(0)?.port.deliver(message(-17, -1, 60));
    expect(bus.of("onLoudness")).toEqual([]);
    expect(bus.of("onNormalization")).toEqual([]);
    expect(bus.events.length).toBe(count);
    expect(worklet.instances.at(0)?.port.listeners.size).toBe(0);
  });

  it("close() PENDANT le chargement du module : rien ne démarre après coup", async () => {
    const worklet = withWorklet();
    const loading = deferred();
    const { tv, bus } = await playing({ addModule: () => loading.promise });
    tv.watchLoudness(true);
    await tv.close();
    loading.resolve();
    await settle();
    expect(tv.loudnessStatus).toBe("off");
    expect(statuses(bus)).toEqual(["loading", "off"]);
    expect(worklet.instances.every((n) => n.port.listeners.size === 0)).toBe(
      true,
    );
  });

  it("après close : tout appel se tient — attach refuse not-running, le reste est sans effet, les réglages restent retenus", async () => {
    const { tv, ctx, bus } = await playing();
    await tv.close();
    const count = bus.events.length;
    const nodes = ctx.created.length;
    expect(refusalOf(() => tv.attach(asElement(fakeElement()), "mse"))).toBe(
      "not-running",
    );
    expect(() => {
      tv.detach();
      tv.openMeters(METERS);
      tv.closeMeters();
      tv.watchLoudness(true);
      tv.newProgram();
      tv.apply({ ...NEUTRAL_SETTINGS, mono: true, normalize: true });
    }).not.toThrow();
    await expect(tv.release()).resolves.toBeUndefined();
    await expect(tv.close()).resolves.toBeUndefined();
    expect(tv.settings.mono).toBe(true);
    expect(tv.loudnessStatus).toBe("off");
    expect(ctx.calls.close).toBe(1);
    expect(ctx.calls.addModule).toBe(0);
    // Rien de créé dans un contexte fermé, rien de publié.
    expect(ctx.created.length).toBe(nodes);
    expect(bus.events.length).toBe(count);
  });

  it("close() natif rejeté : l'erreur sort, mais le lecteur est bien dit inactif (onSource false publié)", async () => {
    const { tv, bus } = await playing({
      close: () => Promise.reject(new Error("fermeture refusée")),
    });
    await expect(tv.close()).rejects.toThrow("fermeture refusée");
    expect(tv.active).toBe(false);
    expect(bus.of("onSource")).toEqual([[true], [false]]);
  });

  it("close sans jamais avoir rien branché : se tient, sans rien publier", async () => {
    const { tv, bus } = bench();
    await expect(tv.close()).resolves.toBeUndefined();
    expect(bus.events).toEqual([]);
  });
});

describe("lecteur — le son décodé à côté de l'élément (WebKit)", () => {
  it("lui seul entre dans la tranche, au volume et au muet de l'élément ; le départ débranche tout", async () => {
    const { ctx, tv } = bench();
    await tv.engine.session.unlock();
    const video = Object.assign(new EventTarget(), fakeElement(), {
      muted: false,
      volume: 0.5,
    });
    const sound = fakeNode("decoded");
    const other = fakeNode("decoded");
    const attach = (node: IFakeNode) =>
      tv.attach(asElement(video), "mse", asAudioNode(node));
    attach(sound);
    expect(tv.active).toBe(true);
    const level = sound.to[0];
    expect(level?.gain.value).toBe(0.5);
    expect(level?.to).toHaveLength(1);
    video.muted = true;
    video.dispatchEvent(new Event("volumechange"));
    expect(level?.gain.value).toBe(0);
    // L'élément reste tiré (son image avance), mais à zéro.
    const source = ctx.nodes.find((n) => n.type === "element");
    expect(source?.to[0]?.gain.value).toBe(0);
    // Un second branchement remplace le premier.
    attach(other);
    expect(sound.to).toHaveLength(0);
    tv.detach();
    expect(other.to).toHaveLength(0);
    expect(tv.active).toBe(false);
    video.muted = false;
    video.dispatchEvent(new Event("volumechange"));
    expect(level?.gain.value).toBe(0);
  });
});
