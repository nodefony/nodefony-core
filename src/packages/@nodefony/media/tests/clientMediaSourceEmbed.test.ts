/**
 * Le pilote `embed` côté console (ADR `0034-media-contrat.md`, D28), sur une
 * fausse scène : les adresses, chaque refus, les courses de l'ouverture, la
 * fermeture qui rend tout. La vraie scène est jugée à part
 * (`clientMediaSourceEmbedStage.dom.test.ts`), et les deux ensemble dans
 * Chrome (`clientMediaSourceEmbedChrome.test.ts`).
 */
import { OfflineAudioContext } from "node-web-audio-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSources,
  embedDriver,
  isSourceError,
  restrictionsOf,
  youtubeEmbed,
} from "../src/web/sources/index";
import type {
  IEmbedFault,
  IEmbedMedia,
  IEmbedStatus,
  SourcesHost,
} from "../src/web/sources/index";
import { parseYoutube } from "../src/web/sources/embed/youtube";
import { exampleEmbed } from "./clientMediaEmbedExample";
import { driverFaults } from "./sourceDriver";

const ORIGIN = "https://console.test";
const WATCH = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";

class FakeTrack extends EventTarget {
  readyState: "live" | "ended" = "live";
  muted = false;
  constructor(readonly kind: "audio" | "video") {
    super();
    tracks.add(this);
  }
  getSettings(): MediaTrackSettings {
    return { width: 1280, height: 720, frameRate: 30 };
  }
  stop(): void {
    this.readyState = "ended";
    tracks.delete(this);
  }
  /** Le bandeau du navigateur : la piste finit SANS `stop()`. */
  end(): void {
    this.stop();
    this.dispatchEvent(new Event("ended"));
  }
}
class FakeStream {
  constructor(private readonly list: readonly FakeTrack[]) {}
  getTracks() {
    return this.list;
  }
  getAudioTracks() {
    return this.list.filter((t) => t.kind === "audio");
  }
  getVideoTracks() {
    return this.list.filter((t) => t.kind === "video");
  }
}
const tracks = new Set<FakeTrack>();

type Said =
  | { type: "captured" | "status" | "fault" | "leaving" }
  | {
      type: "refused";
      why: "declined" | "surface" | "browser";
      message: string;
    };
/** Ce que la fausse scène fait une fois ouverte. */
interface IPlan {
  /** Annonce son port ; faux : la page reste muette. */
  announce: boolean;
  /** Ce qu'elle répond à la demande de capture ; `null` : elle attend. */
  answer: "grant" | "declined" | "surface" | null;
  sound: boolean;
}
let plan: IPlan;
const stages: FakeStage[] = [];
class FakeStage {
  closed = false;
  stream: FakeStream | null = null;
  status: IEmbedStatus = {
    state: "playing",
    positionS: 1,
    durationS: 60,
    live: null,
    title: null,
    ad: null,
  };
  fault: IEmbedFault | null = null;
  readonly loaded: IEmbedMedia[] = [];
  readonly runs = new Set<(event: Said) => void>();
  readonly request: { token: string; provider: string; media: IEmbedMedia };
  nodefonyEmbedStage: unknown = undefined;
  constructor(readonly url: string) {
    const raw = new URL(url).searchParams.get("embed");
    this.request = JSON.parse(raw ?? "null");
    stages.push(this);
    const mine = { ...plan };
    setTimeout(() => {
      if (this.closed || !mine.announce) return;
      const stage = this;
      this.nodefonyEmbedStage = {
        token: this.request.token,
        get stream() {
          return stage.stream;
        },
        get status() {
          return stage.status;
        },
        get fault() {
          return stage.fault;
        },
        controls: {
          play: () => undefined,
          pause: () => undefined,
          seek: null,
          load: (media: IEmbedMedia) => {
            stage.loaded.push(media);
          },
        },
        listen: (run: (event: Said) => void) => {
          stage.runs.add(run);
          return () => stage.runs.delete(run);
        },
      };
      bus.dispatchEvent(
        Object.assign(new Event("message"), {
          source: this,
          origin: ORIGIN,
          data: { nodefonyEmbedStage: this.request.token },
        }),
      );
      setTimeout(() => {
        if (this.closed || mine.answer === null) return;
        if (mine.answer === "grant") this.grant(mine.sound);
        else this.say({ type: "refused", why: mine.answer, message: "non" });
      }, 1);
    }, 1);
  }
  grant(sound = true): void {
    this.stream = new FakeStream([
      new FakeTrack("video"),
      ...(sound ? [new FakeTrack("audio")] : []),
    ]);
    this.say({ type: "captured" });
  }
  say(event: Said): void {
    for (const run of this.runs) run(event);
  }
  close(): void {
    this.closed = true;
  }
}

/** Les écouteurs posés sur la fenêtre de la console : aucun ne doit rester. */
const bus = new EventTarget();
const held = new Map<string, Set<unknown>>();
const listeners = (): number =>
  [...held.values()].reduce((n, s) => n + s.size, 0);
let popups = true;
let support = true;

const context = new OfflineAudioContext(2, 128, 48_000);
const host: SourcesHost = {
  context,
  element: () => {
    throw new Error("aucun élément ici");
  },
  input: () => context.createGain(),
};
const driver = (stageTimeoutMs = 2000) =>
  embedDriver({
    stageUrl: "/console/stage#embed-stage",
    providers: [youtubeEmbed, exampleEmbed("https://player.example/embed")],
    label: "Essai",
    stageTimeoutMs,
  });
const sourcesOf = (stageTimeoutMs?: number) =>
  createSources(host, { embed: driver(stageTimeoutMs) });
const beat = (ms = 10): Promise<void> =>
  new Promise((r) => {
    setTimeout(r, ms);
  });
const refusal = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
  } catch (e) {
    if (!isSourceError(e)) throw e;
    return `${e.reason}/${"detail" in e ? String(e.detail) : "-"}`;
  }
  return "ouverte";
};
const last = (): FakeStage => {
  const s = stages.at(-1);
  if (s === undefined) throw new Error("aucune scène ouverte");
  return s;
};

beforeEach(() => {
  plan = { announce: true, answer: "grant", sound: true };
  popups = true;
  support = true;
  stages.length = 0;
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getDisplayMedia: () =>
        Promise.reject(new Error("la console ne capture pas elle-même")),
      getSupportedConstraints: () =>
        support ? { suppressLocalAudioPlayback: true } : {},
    },
  });
  vi.stubGlobal("MediaStream", FakeStream);
  vi.stubGlobal("location", { href: `${ORIGIN}/#console`, origin: ORIGIN });
  vi.stubGlobal("window", {
    open: (url: string) => (popups ? new FakeStage(url) : null),
  });
  vi.stubGlobal("addEventListener", (type: string, run: EventListener) => {
    held.set(type, (held.get(type) ?? new Set()).add(run));
    bus.addEventListener(type, run);
  });
  vi.stubGlobal("removeEventListener", (type: string, run: EventListener) => {
    held.get(type)?.delete(run);
    bus.removeEventListener(type, run);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  // Rien ne reste : ni piste, ni écouteur, ni fenêtre.
  expect([...tracks].map((t) => t.kind)).toEqual([]);
  expect(listeners()).toBe(0);
  expect(stages.filter((s) => !s.closed).length).toBe(0);
  tracks.clear();
});

describe("les adresses YouTube", () => {
  it.each([
    ["https://www.youtube.com/watch?v=aqz-KE-bpKQ", "aqz-KE-bpKQ", null],
    [
      "https://youtube.com/watch?v=aqz-KE-bpKQ&list=PLx&t=90",
      "aqz-KE-bpKQ",
      90,
    ],
    ["https://m.youtube.com/watch?v=aqz-KE-bpKQ&t=1m30s", "aqz-KE-bpKQ", 90],
    ["https://music.youtube.com/watch?v=aqz-KE-bpKQ", "aqz-KE-bpKQ", null],
    ["https://youtu.be/aqz-KE-bpKQ?t=1h2m3s", "aqz-KE-bpKQ", 3723],
    ["youtu.be/aqz-KE-bpKQ", "aqz-KE-bpKQ", null],
    [
      "  https://www.youtube.com/live/aqz-KE-bpKQ?si=abc  ",
      "aqz-KE-bpKQ",
      null,
    ],
    ["https://www.youtube.com/shorts/aqz-KE-bpKQ", "aqz-KE-bpKQ", null],
    ["https://www.youtube.com/embed/aqz-KE-bpKQ?start=12", "aqz-KE-bpKQ", 12],
    ["https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ", "aqz-KE-bpKQ", null],
    ["https://www.youtube.com/watch?v=aqz-KE-bpKQ#t=45s", "aqz-KE-bpKQ", 45],
    ["https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=abc", "aqz-KE-bpKQ", null],
  ])("%s", (url, id, start) => {
    expect(parseYoutube(url)).toEqual({ id, startS: start });
  });
  it.each([
    "",
    "bonjour",
    "https://www.youtube.com/",
    "https://www.youtube.com/watch?v=trop-court",
    "https://www.youtube.com/watch?v=aqz-KE-bpKQQ",
    "https://www.youtube.com/@BlenderOfficial",
    "https://www.youtube.com/playlist?list=PLx",
    "https://youtube.com.evil.example/watch?v=aqz-KE-bpKQ",
    "https://evil.example/?u=https://youtu.be/aqz-KE-bpKQ",
    "javascript:alert(1)//youtu.be/aqz-KE-bpKQ",
    "ftp://youtu.be/aqz-KE-bpKQ",
  ])("refusée : « %s »", (url) => {
    expect(parseYoutube(url)).toBeNull();
  });
});

describe("conformité", () => {
  it("50 ouvertures et fermetures : rien ne reste", async () => {
    expect(
      await driverFaults(driver(), { url: WATCH }, host, { cycles: 50 }),
    ).toEqual([]);
    expect(stages.length).toBeGreaterThanOrEqual(50);
  }, 20_000);
});

describe("l'ouverture", () => {
  it("rend une tranche image + son, en broadcast, avec ses conditions", async () => {
    const s = sourcesOf();
    await s.types.embed.prepare();
    const source = await s.types.embed.open({
      url: `${WATCH}&t=30`,
      kind: "music",
    });
    expect(last().request).toMatchObject({
      provider: "youtube",
      media: { id: "aqz-KE-bpKQ", startS: 30 },
    });
    expect(new URL(last().url).hash).toBe("#embed-stage");
    // YouTube interdit de transformer : `broadcast`, quoi qu'on demande.
    expect([source.kind, source.provider, source.transport]).toEqual([
      "broadcast",
      "youtube",
      null,
    ]);
    expect(source.sound?.map((t) => [t.id, t.layout])).toEqual([
      ["main", "stereo"],
    ]);
    expect(source.sound?.[0]?.node.channelCount).toBe(2);
    expect([source.image.width, source.image.height]).toEqual([1280, 720]);
    expect(restrictionsOf(source)).toMatchObject({
      noRecording: true,
      noRebroadcast: true,
      noProcessing: true,
      holder: "YouTube",
    });
    expect(source.status.state).toBe("playing");
    expect(source.controls.seek).toBeNull();
    expect(source.controls.play).not.toBeNull();
    await s.close();
  });

  it("un autre fournisseur, sans rien changer au pilote : son type demandé, aucune condition", async () => {
    const s = sourcesOf();
    await s.types.embed.prepare();
    const source = await s.types.embed.open({
      url: "https://player.example/v/abc",
      kind: "music",
    });
    expect([source.kind, source.provider, last().request.provider]).toEqual([
      "music",
      "example",
      "example",
    ]);
    expect(restrictionsOf(source)?.noRecording).toBe(false);
    await s.close();
  });

  it("sans le son de l'onglet : l'image seule, `sound` nul", async () => {
    plan.sound = false;
    const s = sourcesOf();
    await s.types.embed.prepare();
    const source = await s.types.embed.open({ url: WATCH });
    expect(source.sound).toBeNull();
    await s.close();
  });

  it("le même média sous deux adresses : déjà ouvert", async () => {
    const s = sourcesOf();
    await s.types.embed.prepare();
    await s.types.embed.open({ url: WATCH });
    expect(
      await refusal(
        s.types.embed.open({ url: "https://youtu.be/aqz-KE-bpKQ" }),
      ),
    ).toBe("busy/-");
    expect(stages.length).toBe(1);
    await s.close();
  });
});

describe("les refus", () => {
  const open = async (url = WATCH, ms?: number) => {
    const s = sourcesOf(ms);
    await s.types.embed.prepare();
    return { s, asked: s.types.embed.open({ url }) };
  };
  it("adresse inconnue : aucune fenêtre", async () => {
    const { asked } = await open("https://example.org/video");
    expect(await refusal(asked)).toBe("missing/address");
    expect(stages.length).toBe(0);
  });
  it("navigateur sans son d'onglet : aucune fenêtre", async () => {
    support = false;
    const { asked } = await open();
    expect(await refusal(asked)).toBe("unsupported/browser");
    expect(stages.length).toBe(0);
  });
  it("fenêtre bloquée", async () => {
    popups = false;
    const { asked } = await open();
    expect(await refusal(asked)).toBe("denied/blocked");
  });
  it("page de scène muette : refus au bout du délai, fenêtre refermée", async () => {
    plan.announce = false;
    const { asked } = await open(WATCH, 30);
    expect(await refusal(asked)).toBe("failed/silent");
    expect(last().closed).toBe(true);
  });
  it("scène fermée avant de répondre", async () => {
    plan.announce = false;
    const { asked } = await open();
    last().close();
    expect(await refusal(asked)).toBe("aborted/closed");
  });
  it("scène fermée pendant la question du navigateur", async () => {
    plan.answer = null;
    const { asked } = await open();
    await beat();
    last().close();
    expect(await refusal(asked)).toBe("aborted/closed");
  });
  it("la page de la scène s'en va pendant la question", async () => {
    plan.answer = null;
    const { asked } = await open();
    await beat();
    last().say({ type: "leaving" });
    expect(await refusal(asked)).toBe("aborted/closed");
    expect(last().closed).toBe(true);
  });
  it("partage refusé", async () => {
    plan.answer = "declined";
    const { asked } = await open();
    expect(await refusal(asked)).toBe("denied/declined");
    expect(last().closed).toBe(true);
  });
  it("un autre onglet choisi", async () => {
    plan.answer = "surface";
    const { asked } = await open();
    expect(await refusal(asked)).toBe("denied/surface");
    expect(last().closed).toBe(true);
  });
  it("annulée pendant la question : la fenêtre se referme, un accord tardif est rendu", async () => {
    plan.answer = null;
    const { s, asked } = await open();
    await beat();
    const [pending] = s.opening;
    pending?.cancel();
    expect(await refusal(asked)).toBe("aborted/-");
    const stage = last();
    expect(stage.closed).toBe(true);
    // La scène n'écoute plus personne : rien ne retient la console.
    expect(stage.runs.size).toBe(0);
  });
  it("deux ouvertures à la fois : deux scènes, chacune la sienne", async () => {
    const s = sourcesOf();
    await s.types.embed.prepare();
    const [a, b] = await Promise.all([
      s.types.embed.open({ url: WATCH }),
      s.types.embed.open({ url: "https://player.example/v/abc" }),
    ]);
    expect([a.provider, b.provider]).toEqual(["youtube", "example"]);
    expect(stages.length).toBe(2);
    await a.close();
    expect(stages.map((x) => x.closed)).toEqual([true, false]);
    expect(b.state.phase).toBe("ready");
    await s.close();
  });
});

describe("la source en service", () => {
  const opened = async () => {
    const s = sourcesOf();
    await s.types.embed.prepare();
    const source = await s.types.embed.open({ url: WATCH });
    const facts: string[] = [];
    source.onChange((fact) => facts.push(`${fact}:${source.state.phase}`));
    return { s, source, stage: last(), facts };
  };
  const video = (): FakeTrack => {
    const t = [...tracks].find((x) => x.kind === "video");
    if (t === undefined) throw new Error("pas d'image");
    return t;
  };
  it("le partage arrêté dans le navigateur la ferme, et referme la scène", async () => {
    const { source, stage, facts } = await opened();
    video().end();
    await beat();
    expect(source.state.phase).toBe("closed");
    expect(facts).toEqual(["state:closed"]);
    expect(stage.closed).toBe(true);
  });
  it("la scène fermée par la personne la ferme", async () => {
    const { source, stage } = await opened();
    stage.close();
    await beat(400);
    expect(source.state.phase).toBe("closed");
  });
  it("la page de la scène qui s'en va la ferme tout de suite", async () => {
    const { source, stage } = await opened();
    stage.say({ type: "leaving" });
    await beat();
    expect(source.state.phase).toBe("closed");
  });
  it("la console quittée : la scène ne reste pas ouverte", async () => {
    const { s, stage } = await opened();
    bus.dispatchEvent(new Event("pagehide"));
    expect(stage.closed).toBe(true);
    await s.close();
  });
  it("erreur du lecteur : perdue, avec le code du site ; la lecture qui repart la rend", async () => {
    const { s, source, stage, facts } = await opened();
    stage.fault = { code: "150", loss: "origin", message: "interdit" };
    stage.say({ type: "fault" });
    expect(source.state).toEqual({ phase: "lost", loss: "origin" });
    expect(source.fault?.code).toBe("150");
    stage.fault = null;
    stage.say({ type: "fault" });
    expect(source.state.phase).toBe("ready");
    expect(facts).toEqual(["state:lost", "state:ready"]);
    await s.close();
  });
  it("le lecteur qui tamponne : en attente ; chaque changement est annoncé", async () => {
    const { s, source, stage, facts } = await opened();
    stage.status = { ...stage.status, state: "buffering" };
    stage.say({ type: "status" });
    expect(source.state.phase).toBe("waiting");
    stage.status = { ...stage.status, state: "paused", title: "Un titre" };
    stage.say({ type: "status" });
    expect([source.state.phase, source.label, source.status.state]).toEqual([
      "ready",
      "Un titre",
      "paused",
    ]);
    expect(facts).toEqual([
      "transport:ready",
      "state:waiting",
      "label:waiting",
      "transport:waiting",
      "state:ready",
    ]);
    await s.close();
  });
  it("`load` change de média dans la même scène, et tient la place du neuf", async () => {
    const { s, source, stage } = await opened();
    expect(await source.load({ url: "https://youtu.be/dQw4w9WgXcQ?t=5" })).toBe(
      "applied",
    );
    expect(stage.loaded).toEqual([{ id: "dQw4w9WgXcQ", startS: 5 }]);
    expect(source.media.id).toBe("dQw4w9WgXcQ");
    expect(stages.length).toBe(1);
    expect(
      s.types.embed.holder({
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      }),
    ).toBe(source);
    expect(s.types.embed.holder({ url: WATCH })).toBeNull();
    expect(
      await refusal(source.load({ url: "https://player.example/v/abc" })),
    ).toBe("missing/address");
    await s.close();
    expect(await refusal(source.load({ url: WATCH }))).toBe("aborted/-");
  });
  it("fermée : la scène n'est plus écoutée, la piste est rendue", async () => {
    const { source, stage } = await opened();
    await source.close();
    expect(stage.runs.size).toBe(0);
    expect(stage.closed).toBe(true);
    // Un port qui ne répond plus (fenêtre partie) ne casse pas la lecture de l'état.
    Object.defineProperty(stage, "status", {
      get: () => {
        throw new Error("fenêtre partie");
      },
    });
    expect(source.status.state).toBe("idle");
  });
});
