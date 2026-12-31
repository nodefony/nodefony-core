import { Service } from "nodefony/client";
import { describe, it, expect, expectTypeOf, vi } from "vitest";
import {
  FADER_MARKS,
  FADER_MAX_DB,
  FADER_UNITY,
  MediaPolicyError,
  allows,
  dbToFader,
  faderToDb,
} from "../src/index";
import type { SourceKind } from "../src/index";
import {
  MediaRouteError,
  createAudioEngine,
} from "../src/web/engine/AudioEngine";
import type { IAudioEngine } from "../src/web/engine/AudioEngine";
import {
  MediaGraphError,
  createAudioGraph,
} from "../src/web/engine/AudioGraph";
import type { SourceSpec } from "../src/web/engine/AudioGraph";
import { MASTER_BUS, createConsole } from "../src/web/console/Console";
import {
  DEFAULT_DEVICE,
  createDeviceOutput,
  inputConstraints,
  listAudioDevices,
  revealDevices,
  setSpeakersDevice,
} from "../src/web/engine/AudioOutputs";
import type {
  IDeviceDirectory,
  IDeviceInfo,
  ISinkElement,
} from "../src/web/engine/AudioOutputs";
import {
  EQ_GAIN_MAX_DB,
  EQ_MID_MAX_HZ,
  EQ_MID_MIN_HZ,
} from "../src/web/console/ChannelStrip";
import {
  monitorSource,
  soloFeeds,
} from "../src/web/console/SoloLogic";
import {
  ledThreshold,
  ledZone,
  litSegments,
  ledSignature,
  paintLedMeter,
} from "../src/web/ui/LedMeter";
import type { LedCanvas } from "../src/web/ui/LedMeter";
import type { ILevelFrame } from "../src/web/ui/LevelFeed";

/*
 * Sous-ticket 4 de l'epic nodefony-core#459 — ce qui se prouve SANS Web Audio :
 * la loi du fader, la politique, le solo, la tenue du graphe (qui crée quoi,
 * qui est relié à qui), le typage de `attachSource`. Le SON (somme sur un
 * bus, absence de clic, mono, broadcast bit pour bit, session) est prouvé dans
 * Chrome, hors temps réel (banc Playwright, cf le rapport).
 */

// ── Contexte factice : il compte les nœuds créés et retient les câbles ──

interface IFakeParam {
  value: number;
  /** Dernière cible demandée par une rampe. */
  target: number | null;
  cancelAndHoldAtTime(): void;
  cancelScheduledValues(): void;
  setValueAtTime(): void;
  setTargetAtTime(target: number): void;
  setValueCurveAtTime(values: Float32Array): void;
}
interface IFakeNode {
  type: string;
  to: IFakeNode[];
  channelCount: number;
  channelCountMode: string;
  channelInterpretation: string;
  gain: IFakeParam;
  pan: IFakeParam;
  frequency: IFakeParam;
  Q: IFakeParam;
  threshold: IFakeParam;
  knee: IFakeParam;
  ratio: IFakeParam;
  attack: IFakeParam;
  release: IFakeParam;
  reduction: number;
  connect(next: IFakeNode): IFakeNode;
  disconnect(next?: IFakeNode): void;
}

/** Rampes demandées à tous les paramètres factices (pour compter un réglage). */
let rampCount = 0;
const fakeParam = (value: number): IFakeParam => ({
  value,
  target: null,
  cancelAndHoldAtTime: () => undefined,
  cancelScheduledValues: () => undefined,
  setValueAtTime: () => undefined,
  setTargetAtTime(target) {
    rampCount++;
    this.target = target;
  },
  setValueCurveAtTime(values) {
    this.target = values.at(-1) ?? null;
  },
});

function fakeNode(type: string): IFakeNode {
  const node: IFakeNode = {
    type,
    to: [],
    channelCount: 2,
    channelCountMode: "max",
    channelInterpretation: "speakers",
    gain: fakeParam(1),
    pan: fakeParam(0),
    frequency: fakeParam(0),
    Q: fakeParam(0),
    threshold: fakeParam(0),
    knee: fakeParam(0),
    ratio: fakeParam(0),
    attack: fakeParam(0),
    release: fakeParam(0),
    reduction: 0,
    connect(next) {
      node.to.push(next);
      return next;
    },
    disconnect(next) {
      node.to = next === undefined ? [] : node.to.filter((n) => n !== next);
    },
  };
  return node;
}

function fakeGraphContext() {
  const created: string[] = [];
  const make = (type: string) => () => {
    created.push(type);
    return fakeNode(type);
  };
  return {
    created,
    currentTime: 0,
    state: "running",
    sampleRate: 48000,
    destination: fakeNode("destination"),
    createGain: make("gain"),
    createStereoPanner: make("panner"),
    createBiquadFilter: make("biquad"),
    createChannelSplitter: make("splitter"),
    createChannelMerger: make("merger"),
    createDynamicsCompressor: make("compressor"),
  };
}
type FakeGraphContext = ReturnType<typeof fakeGraphContext>;
/** Le graphe ne lit que la surface ci-dessus : le factice lui suffit. */
const asBase = (fake: FakeGraphContext) => fake as unknown as BaseAudioContext;
const asNode = (fake: IFakeNode) => fake as unknown as AudioNode;
const asFake = (node: AudioNode) => node as unknown as IFakeNode;

const source = (kind: SourceKind): SourceSpec => ({
  node: asNode(fakeNode("generator")),
  kind,
});

describe("loi du fader — 0 dB aux trois quarts, −∞ en bas", () => {
  it("place les repères d'une console", () => {
    expect(faderToDb(1)).toBe(FADER_MAX_DB);
    expect(faderToDb(FADER_UNITY)).toBe(0);
    expect(faderToDb(0.5)).toBe(-10);
    expect(faderToDb(0)).toBe(-Infinity);
    expect(dbToFader(0)).toBe(0.75);
    expect(dbToFader(10)).toBe(1);
    expect(dbToFader(-Infinity)).toBe(0);
  });

  it("est croissante, et s'inverse sans perte", () => {
    let before = -Infinity;
    for (let p = 0.01; p <= 1; p += 0.01) {
      const db = faderToDb(p);
      expect(db).toBeGreaterThan(before);
      before = db;
      expect(dbToFader(db)).toBeCloseTo(p, 10);
    }
  });

  it("borne ce qui sort de la course", () => {
    expect(faderToDb(2)).toBe(FADER_MAX_DB);
    expect(faderToDb(-1)).toBe(-Infinity);
    expect(faderToDb(NaN)).toBe(-Infinity);
    expect(dbToFader(40)).toBe(1);
    expect(dbToFader(-120)).toBe(0);
  });

  it("chaque graduation tombe sur la course", () => {
    for (const mark of FADER_MARKS) {
      const p = dbToFader(mark);
      expect(p).toBeGreaterThanOrEqual(0);
      expect(p).toBeLessThanOrEqual(1);
    }
  });
});

describe("politique — la console (sous-ticket 4)", () => {
  it("la balance n'est pas la spatialisation : voice et music, jamais broadcast", () => {
    expect(allows("voice", "pan")).toBe(true);
    expect(allows("music", "pan")).toBe(true);
    expect(allows("music", "spatial")).toBe(false);
    expect(allows("broadcast", "pan")).toBe(false);
  });

  it("une voix peut être sommée en mono et recevoir un coupe-bas", () => {
    expect(allows("voice", "channels")).toBe(true);
    expect(allows("voice", "insert")).toBe(true);
  });
});

describe("solo — une écoute de contrôle sur un bus à part", () => {
  const p = (id: string, solo = false) => ({ id, solo });

  it("sans solo, la régie écoute le master et rien ne part sur le bus de solo", () => {
    expect(monitorSource([p("a"), p("b")])).toBe("master");
    expect(soloFeeds([p("a"), p("b")])).toEqual([]);
    expect(monitorSource([])).toBe("master");
  });

  it("un solo suffit à basculer la régie sur le bus de solo", () => {
    expect(monitorSource([p("a", true), p("b"), p("c")])).toBe("solo");
    expect(soloFeeds([p("a", true), p("b"), p("c")])).toEqual(["a"]);
  });

  it("plusieurs solos se cumulent sur le bus", () => {
    expect(soloFeeds([p("a", true), p("g1", true), p("c")])).toEqual([
      "a",
      "g1",
    ]);
  });
});

describe("graphe — sources typées, bus, connexions", () => {
  it("une source broadcast ne crée AUCUN nœud, ni à l'entrée ni au câblage", () => {
    const fake = fakeGraphContext();
    const graph = createAudioGraph(asBase(fake));
    const bus = graph.createBus("room");
    const before = fake.created.length;
    const spec = source("broadcast");
    const concert = graph.attachSource("concert", spec);
    const cable = graph.connect(concert, bus);
    expect(fake.created.length).toBe(before);
    expect(concert.output).toBe("node" in spec ? spec.node : null);
    expect(cable.direct).toBe(true);
    // Le câble va droit du nœud reçu au bus.
    expect(asFake(concert.output).to).toEqual([asFake(bus.input)]);
  });

  it("broadcast : ni gain sur le câble, ni conversion de canaux", () => {
    const graph = createAudioGraph(asBase(fakeGraphContext()));
    const bus = graph.createBus("room");
    const concert = graph.attachSource("concert", source("broadcast"));
    expect(() => graph.connect(concert, bus, { gainDb: -3 })).toThrow(
      MediaPolicyError,
    );
    expect(() => graph.connect(concert, bus).gain(-3)).toThrow(
      MediaPolicyError,
    );
    expect(() => {
      concert.layout.output = "mono";
    }).toThrow(MediaPolicyError);
  });

  it("une source music a sa sortie stéréo, et son câble part de zéro vers 0 dB", () => {
    const fake = fakeGraphContext();
    const graph = createAudioGraph(asBase(fake));
    const bus = graph.createBus("room");
    const before = fake.created.length;
    const film = graph.attachSource("film", source("music"));
    const cable = graph.connect(film, bus);
    expect(fake.created.slice(before)).toEqual(["gain", "gain"]);
    expect(cable.direct).toBe(false);
    const wire = asFake(film.output).to[0];
    expect(wire?.gain.value).toBe(0);
    expect(wire?.gain.target).toBe(1);
    cable.gain(-6);
    expect(wire?.gain.target).toBeCloseTo(0.5012, 4);
  });

  it("mono à la sortie d'une source : un seul canal explicite (½(G+D))", () => {
    const graph = createAudioGraph(asBase(fakeGraphContext()));
    const film = graph.attachSource("film", source("music"));
    expect(film.layout.output).toBe("stereo");
    expect(asFake(film.output).channelCountMode).toBe("explicit");
    film.layout.output = "mono";
    expect(asFake(film.output).channelCount).toBe(1);
    film.layout.output = "stereo";
    expect(asFake(film.output).channelCount).toBe(2);
    // Le type le refuse déjà ; sans typage, c'est l'exécution.
    const { layout } = film;
    expect(() => Reflect.set(layout, "output", 6)).toThrow(MediaGraphError);
  });

  it("le bus : une sommation avec son fader, puis son mute — et le point AFL entre les deux", () => {
    const graph = createAudioGraph(asBase(fakeGraphContext()));
    const bus = graph.createBus("room");
    expect(bus.postFader).toBe(bus.input);
    expect(asFake(bus.input).to).toEqual([asFake(bus.output)]);
    bus.fader(-20);
    expect(asFake(bus.postFader).gain.target).toBeCloseTo(0.1, 10);
    bus.mute(true);
    // Le mute ne touche pas au fader : le point AFL reste au niveau du bus.
    expect(asFake(bus.output).gain.target).toBe(0);
    expect(asFake(bus.postFader).gain.target).toBeCloseTo(0.1, 10);
    bus.mute(false);
    expect(asFake(bus.output).gain.target).toBe(1);
    expect(bus.faderDb).toBe(-20);
  });

  it("débrancher mène le câble à zéro ; rebrancher le ranime", () => {
    const graph = createAudioGraph(asBase(fakeGraphContext()));
    const bus = graph.createBus("room");
    const film = graph.attachSource("film", source("music"));
    graph.connect(film, bus);
    const wire = asFake(film.output).to[0];
    graph.disconnect(film, bus);
    expect(wire?.gain.target).toBe(0);
    expect(graph.connected(film, bus)).toBe(false);
    expect(graph.dump().edges).toEqual([]);
    graph.connect(film, bus);
    expect(wire?.gain.target).toBe(1);
    expect(graph.connected(film, bus)).toBe(true);
    // Le même câble : rien n'a été recréé.
    expect(asFake(film.output).to).toEqual([wire]);
  });

  it("refuse une boucle et un identifiant déjà pris", () => {
    const graph = createAudioGraph(asBase(fakeGraphContext()));
    const a = graph.createBus("a");
    const b = graph.createBus("b");
    graph.connect(a, b);
    const fault = (f: () => unknown) => {
      try {
        f();
      } catch (e) {
        return e instanceof MediaGraphError ? e.reason : "autre";
      }
      return "accepté";
    };
    expect(fault(() => graph.connect(b, a))).toBe("cycle");
    expect(fault(() => graph.connect(a, a))).toBe("cycle");
    expect(fault(() => graph.createBus("a"))).toBe("duplicate");
    expect(fault(() => graph.attachSource("b", source("voice")))).toBe(
      "duplicate",
    );
    expect(fault(() => graph.attachSource("speakers", source("voice")))).toBe(
      "duplicate",
    );
  });

  it("hors temps réel, un flux ou un élément est refusé — pas un nœud", () => {
    const graph = createAudioGraph(asBase(fakeGraphContext()));
    const stream = {} as unknown as MediaStream;
    const element = {} as unknown as HTMLMediaElement;
    expect(() => graph.attachSource("mic", { stream, kind: "voice" })).toThrow(
      MediaGraphError,
    );
    expect(() =>
      graph.attachSource("tv", { element, transport: "mse", kind: "music" }),
    ).toThrow(MediaGraphError);
    expect(graph.sources).toEqual([]);
  });

  it("dump() décrit ce qui est branché", () => {
    const graph = createAudioGraph(asBase(fakeGraphContext()));
    const room = graph.createBus("room", "Salon");
    graph.connect(room, graph.speakers);
    graph.connect(graph.attachSource("alice", source("voice")), room);
    const dump = graph.dump();
    expect(dump.nodes).toEqual([
      { id: "alice", role: "source", label: "alice", kind: "voice" },
      { id: "room", role: "bus", label: "Salon" },
      { id: "speakers", role: "speakers", label: "haut-parleurs" },
    ]);
    expect(dump.edges.map((e) => `${e.from}>${e.to}`)).toEqual([
      "room>speakers",
      "alice>room",
    ]);
    graph.detachSource("alice");
    expect(graph.dump().edges.map((e) => `${e.from}>${e.to}`)).toEqual([
      "room>speakers",
    ]);
  });
});

describe("moteur — le routage attend le contexte", () => {
  const bus = () => new Service("media-console-test");

  it("avant unlock() : pas de graphe, attachSource et createBus lèvent not-running", () => {
    const engine = createAudioEngine(bus());
    expect(engine.graph).toBeNull();
    const reason = (f: () => unknown) => {
      try {
        f();
      } catch (e) {
        return e instanceof MediaRouteError ? e.reason : "autre";
      }
      return "accepté";
    };
    expect(reason(() => engine.createBus("room"))).toBe("not-running");
    expect(reason(() => engine.attachSource("a", source("voice")))).toBe(
      "not-running",
    );
    expect(reason(() => engine.speakers)).toBe("not-running");
  });

  it("après unlock() : sources, bus et câbles passent par le moteur", async () => {
    const fake = {
      ...fakeGraphContext(),
      addEventListener: () => undefined,
      resume: () => Promise.resolve(),
    };
    const engine = createAudioEngine(bus(), {
      createContext: () => fake as unknown as AudioContext,
    });
    expect(await engine.session.unlock()).toBe("running");
    const room = engine.createBus("room");
    const alice = engine.attachSource("alice", source("voice"));
    engine.connect(alice, room);
    engine.connect(room, engine.speakers);
    expect(engine.graph?.dump().edges.length).toBe(2);
    // Un élément en HLS natif reste refusé, par la même porte que `attach()`.
    const video = {
      currentSrc: "blob:x",
      src: "",
    } as unknown as HTMLVideoElement;
    expect(() =>
      engine.attachSource("tv", {
        element: video,
        transport: "native",
        kind: "music",
      }),
    ).toThrow(MediaRouteError);
    engine.detachSource("alice");
    expect(engine.graph?.sources).toEqual([]);
  });

  it("`kind` est obligatoire : le COMPILATEUR refuse attachSource sans lui", () => {
    type Spec = Parameters<IAudioEngine["attachSource"]>[1];
    // Aucune origine n'est acceptée sans `kind`…
    expectTypeOf<{ track: MediaStreamTrack }>().not.toExtend<Spec>();
    expectTypeOf<{ stream: MediaStream }>().not.toExtend<Spec>();
    expectTypeOf<{ node: AudioNode }>().not.toExtend<Spec>();
    expectTypeOf<{
      element: HTMLMediaElement;
      transport: "mse";
    }>().not.toExtend<Spec>();
    // … ni avec un `kind` facultatif ou hors vocabulaire.
    expectTypeOf<{
      track: MediaStreamTrack;
      kind?: SourceKind;
    }>().not.toExtend<Spec>();
    expectTypeOf<{ node: AudioNode; kind: "podcast" }>().not.toExtend<Spec>();
    // Avec lui, chacune passe ; et il n'a pas de défaut (jamais `undefined`).
    expectTypeOf<{ track: MediaStreamTrack; kind: "voice" }>().toExtend<Spec>();
    expectTypeOf<{ node: AudioNode; kind: "broadcast" }>().toExtend<Spec>();
    expectTypeOf<Spec["kind"]>().toEqualTypeOf<SourceKind>();
    expect(true).toBe(true);
  });
});

describe("console — tranches, sous-groupes, master", () => {
  const desk = () => {
    const fake = fakeGraphContext();
    return { fake, desk: createConsole(createAudioGraph(asBase(fake))) };
  };
  const edges = (d: ReturnType<typeof createConsole>) =>
    d.graph.dump().edges.map((e) => `${e.from}>${e.to}`);

  it("câble le master aux haut-parleurs, et chaque tranche au master", () => {
    const { desk: d } = desk();
    d.addChannel("alice", source("voice"));
    expect(edges(d)).toEqual([
      "master>speakers",
      "alice>alice:tranche",
      "alice:tranche>master",
    ]);
    expect(d.channel("alice")?.state.assigned).toEqual([MASTER_BUS]);
  });

  it("un sous-groupe additionne des tranches avant le master", () => {
    const { desk: d } = desk();
    const alice = d.addChannel("alice", source("voice"));
    d.addGroup("voix", "Voix");
    alice.assign("voix", true);
    alice.assign(MASTER_BUS, false);
    expect(edges(d)).toEqual([
      "master>speakers",
      "alice>alice:tranche",
      "voix>master",
      "alice:tranche>voix",
    ]);
    expect(alice.state.assigned).toEqual(["voix"]);
    expect(() => alice.assign("inconnu", true)).toThrow(MediaGraphError);
  });

  it("broadcast : programme protégé — son niveau (fader puis mute), aucun traitement", () => {
    const { desk: d, fake } = desk();
    d.addGroup("régie");
    const before = fake.created.length;
    const concert = d.addChannel("concert", source("broadcast"));
    // Son fader, son mute, et le câble (à gain) vers le master : rien d'autre.
    expect(fake.created.slice(before)).toEqual(["gain", "gain", "gain"]);
    expect(concert.strip).toBeNull();
    expect(concert.locked).toBe(true);
    expect(concert.meterIn).toBe(concert.source.output);
    expect(concert.meterOut).not.toBe(concert.source.output);
    // À 0 dB, le nœud de niveau est à 1 : jamais réglé, donc l'identité.
    const level = asFake(concert.source.output).to[0] ?? fakeNode("x");
    expect(level.to).toEqual([asFake(concert.meterOut)]);
    expect(level.gain.value).toBe(1);
    expect(asFake(concert.meterOut).gain.value).toBe(1);
    expect(level.gain.target).toBeNull();
    for (const refused of [
      () => concert.gain(3),
      () => concert.mono(true),
      () => concert.pan(0.5),
      () => concert.lowCut(true),
    ])
      expect(refused).toThrow(MediaPolicyError);
    concert.fader(-6);
    expect(concert.state.faderDb).toBe(-6);
    expect(level.gain.target).toBeCloseTo(0.5012, 4);
    concert.mute(true);
    expect(asFake(concert.meterOut).gain.target).toBe(0);
    concert.mute(false);
    expect(asFake(concert.meterOut).gain.target).toBe(1);
    // Le mute est après le fader : il ne l'a pas touché (c'est là que l'AFL se prend).
    expect(level.gain.target).toBeCloseTo(0.5012, 4);
    concert.fader(40);
    expect(concert.state.faderDb).toBe(FADER_MAX_DB);
    concert.assign("régie", true);
    expect(edges(d)).toContain("concert:tranche>régie");
  });

  it("solo d'une tranche : PFL vers le bus de solo, la régie bascule, le mix ne bouge pas", () => {
    const { desk: d } = desk();
    const alice = d.addChannel("alice", source("voice"));
    const film = d.addChannel("film", source("music"));
    film.fader(-6);
    alice.mute(true);
    const before = edges(d).filter((e) => !e.endsWith(">speakers"));
    const out = (id: string) =>
      asFake(d.channel(id)?.strip?.postFader ?? asNode(fakeNode("x"))).gain
        .target;
    expect(d.monitor).toBe("master");
    alice.solo(true);
    expect(d.monitor).toBe("solo");
    // Le PFL part d'AVANT le fader : pas du nœud de sortie de la tranche.
    expect(alice.strip?.preFader).not.toBe(alice.strip?.output);
    expect(edges(d)).toContain("alice:pfl>solo");
    expect(edges(d)).toContain("solo>speakers");
    expect(edges(d)).not.toContain("master>speakers");
    // Rien du mix n'a changé : ni le fader des autres, ni le mute de la soloée, ni un câble.
    expect(out("film")).toBeCloseTo(0.5012, 4);
    expect(asFake(alice.meterOut).gain.target).toBe(0);
    expect(
      edges(d).filter((e) => !e.endsWith(">speakers") && !e.endsWith(">solo")),
    ).toEqual(before);
    film.solo(true);
    alice.solo(false);
    expect(d.monitor).toBe("solo");
    expect(edges(d)).not.toContain("alice:pfl>solo");
    film.solo(false);
    expect(d.monitor).toBe("master");
    expect(edges(d)).toContain("master>speakers");
    expect(edges(d)).not.toContain("solo>speakers");
  });

  it("solo d'une source broadcast : PFL pris à la source, avant son niveau", () => {
    const { desk: d } = desk();
    const concert = d.addChannel("concert", source("broadcast"));
    concert.mute(true);
    concert.solo(true);
    expect(edges(d)).toContain("concert:pfl>solo");
    // Le câble d'écoute part de la source, pas du nœud de niveau (coupé).
    expect(asFake(concert.source.output).to.length).toBe(2);
    // Le solo d'une AUTRE ne retire rien du mix.
    concert.solo(false);
    d.addChannel("alice", source("voice")).solo(true);
    expect(edges(d)).toContain("concert:tranche>master");
  });

  it("mode de solo des tranches : PFL avant le fader, AFL après — jamais après le mute", () => {
    const { desk: d } = desk();
    const film = d.addChannel("film", source("music"));
    const concert = d.addChannel("concert", source("broadcast"));
    expect(d.soloMode).toBe("pfl");
    film.solo(true);
    expect(edges(d)).toContain("film:pfl>solo");
    // Bascule pendant un solo : la prise change, en fondu (l'ancien câble va à 0).
    d.setSoloMode("afl");
    expect(d.soloMode).toBe("afl");
    expect(edges(d)).toContain("film:afl>solo");
    expect(edges(d)).not.toContain("film:pfl>solo");
    expect(d.monitor).toBe("solo");
    // La prise AFL est le nœud du fader : avant le nœud de mute (la sortie
    // de la tranche). Après le mute, le gain du ducking (une tranche music),
    // où se lit le vumètre de sortie : il voit la musique baissée.
    const muteNode = film.strip?.output ?? asNode(fakeNode("x"));
    expect(film.strip?.postFader).not.toBe(muteNode);
    expect(asFake(film.strip?.postFader ?? asNode(fakeNode("x"))).to).toContain(
      asFake(muteNode),
    );
    expect(asFake(muteNode).to).toContain(asFake(film.meterOut));
    // Un solo pris en AFL part de la prise AFL ; un broadcast suit le même mode.
    concert.solo(true);
    expect(edges(d)).toContain("concert:afl>solo");
    film.solo(false);
    expect(edges(d)).not.toContain("film:afl>solo");
    d.setSoloMode("pfl");
    expect(edges(d)).toContain("concert:pfl>solo");
    expect(edges(d)).not.toContain("film:pfl>solo");
  });

  it("solo d'un sous-groupe : AFL, après son fader et avant son mute", () => {
    const { desk: d } = desk();
    const voix = d.addGroup("voix");
    voix.mute(true);
    d.soloGroup("voix", true);
    expect(d.soloedGroups).toEqual(["voix"]);
    expect(d.monitor).toBe("solo");
    expect(edges(d)).toContain("voix:afl>solo");
    expect(voix.muted).toBe(true);
    d.soloGroup("voix", false);
    expect(d.monitor).toBe("master");
    expect(() => d.soloGroup("master", true)).toThrow(MediaGraphError);
  });

  it("retirer la tranche en solo rend la régie au master", () => {
    const { desk: d } = desk();
    d.addChannel("alice", source("voice")).solo(true);
    d.removeChannel("alice");
    expect(d.monitor).toBe("master");
    expect(edges(d)).toEqual(["master>speakers"]);
  });

  it("gain d'entrée borné, balance bornée, mute sans perdre le fader", () => {
    const { desk: d } = desk();
    const film = d.addChannel("film", source("music"));
    film.gain(60);
    expect(film.state.gainDb).toBe(20);
    film.pan(3);
    expect(film.state.pan).toBe(1);
    film.fader(40);
    expect(film.state.faderDb).toBe(FADER_MAX_DB);
    film.fader(-Infinity);
    expect(film.state.faderDb).toBe(-Infinity);
    film.fader(-10);
    // Le mute est le nœud de sortie de la tranche (le ducking vient après).
    const muteNode = film.strip?.output ?? asNode(fakeNode("x"));
    film.mute(true);
    expect(asFake(muteNode).gain.target).toBe(0);
    film.mute(false);
    expect(asFake(muteNode).gain.target).toBe(1);
    expect(
      asFake(film.strip?.postFader ?? asNode(fakeNode("x"))).gain.target,
    ).toBeCloseTo(0.3162, 4);
  });

  it("la balance n'insère son nœud qu'à la première demande", () => {
    const { desk: d, fake } = desk();
    const film = d.addChannel("film", source("music"));
    const count = () => fake.created.filter((t) => t === "panner").length;
    film.pan(0);
    expect(count()).toBe(0);
    film.pan(-0.4);
    film.pan(0.2);
    expect(count()).toBe(1);
  });

  it("retirer une tranche, puis la console, ne laisse rien dans le graphe", () => {
    const { desk: d } = desk();
    d.addChannel("alice", source("voice"));
    d.addChannel("concert", source("broadcast"));
    d.addGroup("voix");
    d.removeChannel("alice");
    expect(edges(d)).toEqual([
      "master>speakers",
      "concert>concert:tranche",
      "concert:tranche>master",
      "voix>master",
    ]);
    d.dispose();
    expect(d.graph.dump().edges).toEqual([]);
    expect(d.graph.sources).toEqual([]);
    expect(d.graph.buses).toEqual([]);
  });
});

describe("console — égaliseur 3 bandes et auxiliaires", () => {
  const desk = () => {
    const fake = fakeGraphContext();
    return { fake, desk: createConsole(createAudioGraph(asBase(fake))) };
  };
  const edges = (d: ReturnType<typeof createConsole>) =>
    d.graph.dump().edges.map((e) => `${e.from}>${e.to}`);

  it("un cran d'égaliseur ne mène qu'un paramètre", () => {
    const { desk: d } = desk();
    const film = d.addChannel("film", source("music"));
    film.eq({ midDb: 3 });
    const ramps = (f: () => void) => {
      const before = rampCount;
      f();
      return rampCount - before;
    };
    expect(ramps(() => film.eq({ highDb: 2 }))).toBe(1);
    expect(ramps(() => film.eq({ midHz: 3000 }))).toBe(1);
    expect(ramps(() => film.eq({ highDb: 2 }))).toBe(0);
    // Éteindre : les trois gains reviennent à 0, la fréquence ne bouge pas.
    expect(ramps(() => film.eq({ on: false }))).toBe(2);
  });

  it("un cran d'envoi règle le câble posé : une rampe, aucun câble de plus", () => {
    const { desk: d } = desk();
    const film = d.addChannel("film", source("music"));
    d.addAux("aux1", "Aux 1");
    film.send("aux1", { db: -6 });
    const wires = d.graph.dump().edges.length;
    const before = rampCount;
    film.send("aux1", { db: -5.5 });
    expect(rampCount - before).toBe(1);
    expect(d.graph.dump().edges).toHaveLength(wires);
    expect(film.state.sends.aux1?.db).toBe(-5.5);
    // Pré ⇄ post : toujours un seul câble vivant vers l'auxiliaire.
    film.send("aux1", { pre: true });
    film.send("aux1", { db: -4 });
    expect(edges(d).filter((e) => e.endsWith(">aux1"))).toHaveLength(1);
  });

  it("l'égaliseur n'insère ses trois filtres qu'à la première correction", () => {
    const { desk: d, fake } = desk();
    const film = d.addChannel("film", source("music"));
    const biquads = () => fake.created.filter((t) => t === "biquad").length;
    const before = biquads();
    film.eq({ lowDb: 0, midHz: 2000 });
    film.eq({ on: false });
    expect(biquads()).toBe(before);
    film.eq({ on: true, midDb: 4 });
    film.eq({ highDb: -3 });
    expect(biquads()).toBe(before + 3);
    expect(film.state.eq).toEqual({
      on: true,
      lowDb: 0,
      midDb: 4,
      midHz: 2000,
      highDb: -3,
    });
  });

  it("l'égaliseur borne ses réglages ; un NaN garde la valeur en place", () => {
    const { desk: d } = desk();
    const alice = d.addChannel("alice", source("voice"));
    alice.eq({ lowDb: 40, midDb: -40, midHz: 20, highDb: 3 });
    expect(alice.state.eq).toMatchObject({
      lowDb: EQ_GAIN_MAX_DB,
      midDb: -EQ_GAIN_MAX_DB,
      midHz: EQ_MID_MIN_HZ,
    });
    alice.eq({ midHz: 50_000, highDb: Number.NaN });
    expect(alice.state.eq.midHz).toBe(EQ_MID_MAX_HZ);
    expect(alice.state.eq.highDb).toBe(3);
  });

  it("broadcast : l'égaliseur est refusé, les envois sont permis", () => {
    const { desk: d } = desk();
    d.addAux("x1");
    const concert = d.addChannel("concert", source("broadcast"));
    expect(concert.allows("insert")).toBe(false);
    expect(() => concert.eq({ lowDb: 3 })).toThrow(MediaPolicyError);
    concert.send("x1", { db: 0 });
    expect(edges(d)).toContain("concert:tranche>x1");
  });

  it("un auxiliaire n'est relié à rien ; un rotatif fermé ne pose aucun câble", () => {
    const { desk: d } = desk();
    const alice = d.addChannel("alice", source("voice"));
    d.addAux("x1", "Aux 1");
    expect(d.auxes.map((a) => a.id)).toEqual(["x1"]);
    alice.send("x1", { pre: true });
    expect(edges(d).filter((e) => e.includes("x1"))).toEqual([]);
    expect(alice.state.sends).toEqual({
      x1: { db: -Infinity, pre: true, muted: false },
    });
    expect(() => alice.send("inconnu", { db: 0 })).toThrow(MediaGraphError);
  });

  it("post-fader part de la sortie de la tranche, pré-fader de la prise PFL", () => {
    const { desk: d } = desk();
    const alice = d.addChannel("alice", source("voice"));
    d.addAux("x1");
    alice.send("x1", { db: -6 });
    expect(edges(d)).toContain("alice:tranche>x1");
    alice.send("x1", { pre: true });
    expect(edges(d)).toContain("alice:pfl>x1");
    expect(edges(d)).not.toContain("alice:tranche>x1");
    const wire = d.graph.dump().edges.find((e) => e.to === "x1");
    expect(wire?.gainDb).toBe(-6);
  });

  it("pré-fader : couper la tranche ferme le câble, la rouvrir le rend", () => {
    const { desk: d } = desk();
    const alice = d.addChannel("alice", source("voice"));
    d.addAux("x1");
    alice.send("x1", { db: -3, pre: true });
    alice.mute(true);
    const gain = () => d.graph.dump().edges.find((e) => e.to === "x1")?.gainDb;
    expect(gain()).toBe(-Infinity);
    expect(alice.state.sends.x1?.db).toBe(-3);
    alice.mute(false);
    expect(gain()).toBe(-3);
  });

  it("AFV : l'envoi pré-fader l'ignore (le câble garde son niveau), le mute le ferme toujours", () => {
    const { desk: d } = desk();
    const alice = d.addChannel("alice", source("voice"));
    d.addAux("x1");
    alice.send("x1", { db: -3, pre: true });
    const gain = () => d.graph.dump().edges.find((e) => e.to === "x1")?.gainDb;
    alice.afv(0);
    expect(gain()).toBe(-3);
    alice.mute(true);
    expect(gain()).toBe(-Infinity);
    alice.mute(false);
    expect(gain()).toBe(-3);
  });

  it("AFV d'un programme protégé : son débranchement en attente est rendu au retrait de la tranche", () => {
    const { desk: d } = desk();
    const tv = d.addChannel("tv", source("broadcast"));
    vi.useFakeTimers();
    // Le contexte factice passe pour un contexte temps réel : le gain AFV
    // revenu à 1 se débranche par un minuteur.
    vi.stubGlobal("AudioContext", { [Symbol.hasInstance]: () => true });
    try {
      tv.afv(0);
      tv.afv(1);
      const armed = vi.getTimerCount();
      expect(armed).toBeGreaterThan(0);
      d.removeChannel("tv");
      expect(vi.getTimerCount()).toBe(armed - 1);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("le mute d'un envoi ferme son câble et garde le niveau du rotatif", () => {
    const { desk: d } = desk();
    const alice = d.addChannel("alice", source("voice"));
    d.addAux("x1");
    d.addAux("x2");
    alice.send("x1", { db: -3 });
    alice.send("x2", { db: -9, pre: true });
    alice.send("x1", { muted: true });
    const gain = (aux: string) =>
      d.graph.dump().edges.find((e) => e.to === aux)?.gainDb;
    expect(gain("x1")).toBe(-Infinity);
    expect(gain("x2")).toBe(-9);
    expect(alice.state.sends.x1).toEqual({ db: -3, pre: false, muted: true });
    alice.send("x1", { muted: false });
    expect(gain("x1")).toBe(-3);
  });

  it("solo AFL d'un auxiliaire ; le retirer efface ses envois et rend la régie au master", () => {
    const { desk: d } = desk();
    const alice = d.addChannel("alice", source("voice"));
    d.addAux("x1");
    alice.send("x1", { db: 0 });
    d.soloGroup("x1", true);
    expect(d.monitor).toBe("solo");
    expect(edges(d)).toContain("x1:afl>solo");
    d.removeAux("x1");
    expect(d.monitor).toBe("master");
    expect(d.auxes).toEqual([]);
    expect(alice.state.sends).toEqual({});
    expect(edges(d).filter((e) => e.includes("x1"))).toEqual([]);
  });

  it("dispose() retire aussi les auxiliaires", () => {
    const { desk: d } = desk();
    const alice = d.addChannel("alice", source("voice"));
    d.addAux("x1");
    alice.send("x1", { db: 0, pre: true });
    d.dispose();
    expect(d.graph.dump().edges).toEqual([]);
    expect(d.graph.buses).toEqual([]);
  });
});

describe("sorties physiques — choix de l'appareil", () => {
  const out = (deviceId: string, label = ""): IDeviceInfo => ({
    deviceId,
    kind: "audiooutput",
    label,
  });
  /** Un annuaire d'appareils factice : il note les pistes refermées. */
  const directory = (
    devices: readonly IDeviceInfo[],
    granted = true,
  ): IDeviceDirectory & { stopped: number } => {
    const dir = {
      stopped: 0,
      enumerateDevices: () => Promise.resolve(devices),
      getUserMedia: () =>
        granted
          ? Promise.resolve({
              getTracks: () => [
                {
                  stop: () => {
                    dir.stopped++;
                  },
                },
              ],
            })
          : Promise.reject(new Error("NotAllowedError")),
    };
    return dir;
  };

  it("accès accordé : les sorties réelles, le nom de l'appareil par défaut", async () => {
    // Ce que Chrome rend, constaté sur macOS, micro accordé.
    const list = await listAudioDevices(
      "audiooutput",
      directory([
        out("default", "Par défaut - OpenRun by Shokz (Bluetooth)"),
        out("e9c54be655", "Haut-parleurs MacBook Pro (Built-in)"),
        out("0569df2f77", "OpenRun by Shokz (Bluetooth)"),
        { deviceId: "m1", kind: "audioinput", label: "Micro MacBook Pro" },
      ]),
    );
    expect(list.devices).toEqual([
      { id: "e9c54be655", label: "Haut-parleurs MacBook Pro (Built-in)" },
      { id: "0569df2f77", label: "OpenRun by Shokz (Bluetooth)" },
    ]);
    expect(list.hidden).toBe(false);
    expect(list.defaultLabel).toBe("OpenRun by Shokz (Bluetooth)");
  });

  it("accès non accordé : Chrome cache les appareils eux-mêmes", async () => {
    // Constaté : une seule entrée anonyme, sans identifiant, par sens.
    const list = await listAudioDevices("audiooutput", directory([out("")]));
    expect(list.devices).toEqual([]);
    expect(list.hidden).toBe(true);
    expect(list.defaultLabel).toBe("");
  });

  it("les entrées se listent de même, « Entrée n » si le nom manque", async () => {
    const list = await listAudioDevices(
      "audioinput",
      directory([
        { deviceId: "m1", kind: "audioinput", label: "" },
        out("a1", "Haut-parleurs"),
      ]),
    );
    expect(list.devices).toEqual([{ id: "m1", label: "Entrée 1" }]);
  });

  it("révéler ouvre le micro et le referme aussitôt ; un refus rend false", async () => {
    const yes = directory([]);
    expect(await revealDevices(yes)).toBe(true);
    expect(yes.stopped).toBe(1);
    expect(await revealDevices(directory([], false))).toBe(false);
  });

  it("une entrée de console : l'appareil exact, sans traitement de visio", () => {
    const raw = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };
    const mono = { channelCount: { ideal: 1 } };
    expect(inputConstraints("m2")).toEqual({
      audio: { deviceId: { exact: "m2" }, ...mono, ...raw },
    });
    expect(inputConstraints(DEFAULT_DEVICE)).toEqual({
      audio: { ...mono, ...raw },
    });
    expect(inputConstraints("m2", 2)).toMatchObject({
      audio: { channelCount: { ideal: 2 } },
    });
  });

  it("la régie change d'appareil par setSinkId, si le contexte le sait", async () => {
    const asked: string[] = [];
    const able = {
      setSinkId: (id: string) => {
        asked.push(id);
        return Promise.resolve();
      },
    };
    expect(await setSpeakersDevice(asBase(fakeGraphContext()), "a1")).toBe(
      false,
    );
    const ctx = Object.assign(fakeGraphContext(), able);
    expect(await setSpeakersDevice(asBase(ctx), "b2")).toBe(true);
    expect(asked).toEqual(["b2"]);
  });

  it("une sortie en flux joue le flux sur l'appareil, en change, puis s'arrête", async () => {
    const stream = { id: "flux" };
    const node = Object.assign(fakeNode("stream-destination"), { stream });
    const ctx = {
      createMediaStreamDestination: () =>
        node as unknown as MediaStreamAudioDestinationNode,
    };
    const log: string[] = [];
    const player: ISinkElement = {
      srcObject: null,
      setSinkId: (id) => {
        log.push(`sink:${id}`);
        return Promise.resolve();
      },
      play: () => {
        log.push("play");
        return Promise.resolve();
      },
      pause: () => log.push("pause"),
    };
    const o = await createDeviceOutput(ctx, "sortie:aux1", "b2", () => player);
    expect(o.id).toBe("sortie:aux1");
    expect(o.deviceId).toBe("b2");
    expect(player.srcObject).toBe(o.stream);
    await o.setDevice("b2");
    await o.setDevice(DEFAULT_DEVICE);
    expect(o.deviceId).toBe(DEFAULT_DEVICE);
    o.dispose();
    expect(log).toEqual(["sink:b2", "play", "sink:", "pause"]);
    expect(player.srcObject).toBeNull();
  });
});

describe("console — aiguillage du solo", () => {
  const desk = () =>
    createConsole(createAudioGraph(asBase(fakeGraphContext())));
  const toSpeakers = (d: ReturnType<typeof createConsole>) =>
    d.graph
      .dump()
      .edges.filter((e) => e.to === "speakers")
      .map((e) => e.from);

  it("par défaut, le solo remplace le master aux haut-parleurs", () => {
    const d = desk();
    const a = d.addChannel("a", source("music"));
    a.solo(true);
    expect(d.soloing).toBe(true);
    expect(d.monitor).toBe("solo");
  });

  it("solo à part : le master ne quitte jamais les haut-parleurs", () => {
    const d = desk();
    const a = d.addChannel("a", source("music"));
    d.setSoloRoute("separate");
    a.solo(true);
    expect(d.soloing).toBe(true);
    expect(d.monitor).toBe("master");
    expect(toSpeakers(d)).toEqual(["master"]);
  });

  it("changer d'aiguillage pendant un solo bascule la régie", () => {
    const d = desk();
    const a = d.addChannel("a", source("music"));
    a.solo(true);
    d.setSoloRoute("separate");
    expect(d.monitor).toBe("master");
    d.setSoloRoute("speakers");
    expect(d.monitor).toBe("solo");
    a.solo(false);
    expect(d.soloing).toBe(false);
    expect(d.monitor).toBe("master");
  });
});

describe("vumètre à LED — échelle", () => {
  it("30 segments de 2 dB : la mire à −20 dBFS en allume 20, tous verts", () => {
    expect(litSegments(-20, 30)).toBe(20);
    expect(ledThreshold(19, 30)).toBe(-20);
    expect(ledZone(ledThreshold(19, 30))).toBe("ok");
  });

  it("ambre au-dessus de −18 dBFS, rouge au-dessus de −9", () => {
    expect(ledZone(-18)).toBe("ok");
    expect(ledZone(-16)).toBe("warn");
    expect(ledZone(-9)).toBe("warn");
    expect(ledZone(-8)).toBe("bad");
    expect(ledZone(0)).toBe("bad");
  });

  /** Un canvas factice : il note chaque segment peint (x, largeur, couleur). */
  const canvas = () => {
    const rects: { x: number; w: number; color: string }[] = [];
    const g: LedCanvas & { rects: typeof rects } = {
      rects,
      fillStyle: "",
      clearRect: () => undefined,
      fillRect(x, _y, w) {
        rects.push({
          x,
          w,
          color: typeof g.fillStyle === "string" ? g.fillStyle : "motif",
        });
      },
    };
    return g;
  };
  const THEME = { ok: "ok", warn: "warn", bad: "bad", off: "off" };
  /** G à −20 dBFS, D à −40 : une source mono poussée à gauche par la balance. */
  const frame = (): ILevelFrame => ({
    peak: Float32Array.of(-20, -40),
    rms: Float32Array.of(-23, -43),
    hold: Float32Array.of(-20, -40),
    clip: false,
  });
  const lit = (g: ReturnType<typeof canvas>, x: number) =>
    g.rects.filter((r) => r.x === x && r.color !== "off").length;

  it("stéréo : deux colonnes séparées, chacune son canal", () => {
    const g = canvas();
    paintLedMeter(g, 20, 310, frame(), 30, THEME, 2);
    const xs = [...new Set(g.rects.map((r) => r.x))];
    expect(xs).toHaveLength(2);
    const [left = 0, right = 0] = xs;
    expect(right - left).toBeGreaterThan(g.rects[0]?.w ?? 0);
    expect(lit(g, left)).toBe(20);
    expect(lit(g, right)).toBe(10);
  });

  it("mono : une colonne pleine largeur, la plus forte des deux crêtes", () => {
    const g = canvas();
    paintLedMeter(g, 10, 310, frame(), 30, THEME, 1);
    expect(new Set(g.rects.map((r) => r.x))).toEqual(new Set([0]));
    expect(g.rects[0]?.w).toBe(10);
    expect(lit(g, 0)).toBe(20);
  });

  it("signature : même dessin, même nombre ; un segment ou l'écrêtage la change", () => {
    const a = frame();
    expect(ledSignature(a, 30, 2)).toBe(ledSignature(frame(), 30, 2));
    // −21,5 et −20,5 dBFS : même segment (2 dB chacun, bord à −20).
    const at = (db: number) => ({ ...frame(), peak: Float32Array.of(db, -40) });
    expect(ledSignature(at(-21.5), 30, 2)).toBe(ledSignature(at(-20.5), 30, 2));
    const louder = { ...frame(), peak: Float32Array.of(-14, -40) };
    expect(ledSignature(louder, 30, 2)).not.toBe(ledSignature(a, 30, 2));
    const right = { ...frame(), hold: Float32Array.of(-20, -30) };
    expect(ledSignature(right, 30, 2)).not.toBe(ledSignature(a, 30, 2));
    expect(ledSignature({ ...frame(), clip: true }, 30, 2)).not.toBe(
      ledSignature(a, 30, 2),
    );
    // Mono : D plus fort que G ne change rien tant que la plus forte est la même.
    const swapped = {
      ...frame(),
      peak: Float32Array.of(-40, -20),
      hold: Float32Array.of(-40, -20),
    };
    expect(ledSignature(swapped, 30, 1)).toBe(ledSignature(a, 30, 1));
    expect(ledSignature(null, 30, 2)).not.toBe(ledSignature(a, 30, 2));
  });

  it("silence et hors échelle", () => {
    expect(litSegments(-Infinity, 30)).toBe(0);
    expect(litSegments(NaN, 30)).toBe(0);
    expect(litSegments(-60, 30)).toBe(0);
    expect(litSegments(3, 30)).toBe(30);
  });
});
