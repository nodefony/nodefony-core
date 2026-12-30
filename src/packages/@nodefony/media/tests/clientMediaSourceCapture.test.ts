/**
 * Micro, caméra et partage comme sources (ADR `0034-media-contrat.md`, D26,
 * étape 5), sur de faux appareils. Les vrais flux sont jugés dans Chrome
 * (`clientMediaSourcesChrome.test.ts`).
 */
import { OfflineAudioContext } from "node-web-audio-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cameraDriver,
  createSources,
  micDriver,
  shareDriver,
} from "../src/web/sources/index";
import type { SourcesHost } from "../src/web/sources/index";
import { driverFaults } from "./sourceDriver";

class FakeTrack extends EventTarget {
  readyState: "live" | "ended" = "live";
  muted = false;
  constructor(
    readonly kind: "audio" | "video",
    readonly label: string,
    private readonly settings: MediaTrackSettings,
  ) {
    super();
    open.add(this);
  }
  getSettings(): MediaTrackSettings {
    return this.settings;
  }
  applyConstraints(): Promise<void> {
    return Promise.resolve();
  }
  stop(): void {
    this.readyState = "ended";
    open.delete(this);
  }
  /** L'appareil part : la piste finit SANS `stop()`. */
  unplug(): void {
    this.stop();
    this.dispatchEvent(new Event("ended"));
  }
}
class FakeStream {
  constructor(private readonly tracks: readonly FakeTrack[]) {}
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === "audio");
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === "video");
  }
}
/** Les pistes ouvertes : rien ne doit y rester. */
const open = new Set<FakeTrack>();
const kinds = (): string[] => [...open].map((t) => `${t.kind}:${t.label}`);
const the = (label: string): FakeTrack => {
  const t = [...open].find((x) => x.label === label);
  if (t === undefined) throw new Error(`${label} : pas ouvert`);
  return t;
};

interface IDevice {
  readonly kind: "audioinput" | "videoinput";
  readonly deviceId: string;
  readonly groupId: string;
}
const ALL: readonly IDevice[] = [
  { kind: "audioinput", deviceId: "m1", groupId: "g1" },
  { kind: "audioinput", deviceId: "m2", groupId: "g2" },
  { kind: "videoinput", deviceId: "c1", groupId: "g1" },
  { kind: "videoinput", deviceId: "c2", groupId: "g9" },
];
let plugged: readonly IDevice[] = ALL;
/** Ce que chaque ouverture attend avant de répondre : de quoi glisser un événement au milieu. */
let gate: Promise<void> | null = null;
const hold = (): (() => void) => {
  let go = (): void => undefined;
  gate = new Promise((r) => {
    go = r;
  });
  return () => {
    gate = null;
    go();
  };
};
const beat = (): Promise<void> =>
  new Promise((r) => {
    setTimeout(r, 5);
  });
let deny: string | null = null;
let shareSound = true;
class FakeDevices extends EventTarget {
  enumerateDevices() {
    return Promise.resolve(plugged.map((d) => ({ ...d, label: d.deviceId })));
  }
  getSupportedConstraints() {
    return { suppressLocalAudioPlayback: true };
  }
  async getUserMedia(c: MediaStreamConstraints): Promise<FakeStream> {
    const want = c.audio ?? c.video;
    const kind = c.audio === undefined ? "videoinput" : "audioinput";
    const id =
      typeof want === "object" &&
      typeof want.deviceId === "object" &&
      "exact" in want.deviceId
        ? String(want.deviceId.exact)
        : "";
    await Promise.resolve();
    await gate;
    if (deny === kind) throw new DOMException("non", "NotAllowedError");
    const d = plugged.find(
      (x) => x.kind === kind && (id === "" || x.deviceId === id),
    );
    if (d === undefined) throw new DOMException("absent", "NotFoundError");
    return new FakeStream([
      new FakeTrack(kind === "audioinput" ? "audio" : "video", d.deviceId, {
        deviceId: d.deviceId,
        groupId: d.groupId,
        width: 1280,
        height: 720,
      }),
    ]);
  }
  async getDisplayMedia(c: { audio?: unknown }): Promise<FakeStream> {
    await Promise.resolve();
    if (deny === "share") throw new DOMException("non", "NotAllowedError");
    if (deny === "slow")
      throw new DOMException("Timeout starting video source", "AbortError");
    return new FakeStream([
      new FakeTrack("video", "surface", { displaySurface: "browser" }),
      ...(shareSound && c.audio !== undefined
        ? [new FakeTrack("audio", "onglet", {})]
        : []),
    ]);
  }
}
let devices = new FakeDevices();
const replug = async (now: readonly IDevice[]): Promise<void> => {
  plugged = now;
  devices.dispatchEvent(new Event("devicechange"));
  await beat();
};

const context = new OfflineAudioContext(2, 128, 48_000);
const host: SourcesHost = {
  context,
  element: () => {
    throw new Error("aucun élément ici");
  },
  input: () => context.createGain(),
};
const sourcesOf = () =>
  createSources(host, {
    mic: micDriver(),
    camera: cameraDriver(),
    share: shareDriver(),
  });

const browser = (vendor: string): void => {
  devices = new FakeDevices();
  vi.stubGlobal("navigator", { mediaDevices: devices, vendor });
  vi.stubGlobal("MediaStream", FakeStream);
};
beforeEach(() => {
  plugged = ALL;
  deny = null;
  shareSound = true;
  gate = null;
  browser("Google Inc.");
});
afterEach(() => {
  vi.unstubAllGlobals();
  expect(kinds()).toEqual([]);
  open.clear();
});

describe("conformité", () => {
  it.each(["Google Inc.", "Apple Computer, Inc."])(
    "micro, caméra, partage : 20 cycles, rien ne reste ouvert (%s)",
    async (vendor) => {
      browser(vendor);
      const cycles = { cycles: 20 };
      expect(await driverFaults(micDriver(), {}, host, cycles)).toEqual([]);
      expect(await driverFaults(cameraDriver(), {}, host, cycles)).toEqual([]);
      expect(await driverFaults(shareDriver(), {}, host, cycles)).toEqual([]);
    },
    20_000,
  );
});

describe("le micro", () => {
  it("change d'appareil derrière le même nœud ; l'ancien est rendu", async () => {
    const s = sourcesOf();
    const mic = await s.types.mic.open({ settings: { device: "m1" } });
    const node = mic.sound[0].node;
    expect([mic.label, mic.kind, mic.sound[0].layout]).toEqual([
      "m1",
      "voice",
      "mono",
    ]);
    expect(await mic.tune({ device: "m2" })).toBe("applied");
    expect([mic.label, mic.settings.device]).toEqual(["m2", "m2"]);
    expect(mic.sound[0].node).toBe(node);
    expect(s.types.mic.holder({ settings: { device: "m1" } })).toBeNull();
    await vi.waitFor(() => {
      expect(kinds()).toEqual(["audio:m2"]);
    });
    await s.close();
  });

  it("deux réglages de suite s'ajoutent ; refusé, rien n'a changé", async () => {
    const s = sourcesOf();
    const mic = await s.types.mic.open({ settings: { device: "m1" } });
    expect(
      await Promise.all([
        mic.tune({ device: "m2" }),
        mic.tune({ echoCancellation: true }),
      ]),
    ).toEqual(["superseded", "applied"]);
    expect(mic.settings).toMatchObject({
      device: "m2",
      echoCancellation: true,
    });
    await expect(mic.tune({ device: "absent" })).rejects.toMatchObject({
      reason: "missing",
    });
    expect([mic.settings.device, mic.state.phase]).toEqual(["m2", "ready"]);
    const other = await s.types.mic.open({ settings: { device: "m1" } });
    await expect(mic.tune({ device: "m1" })).rejects.toMatchObject({
      reason: "busy",
    });
    expect(await mic.tune({ noiseSuppression: true })).toBe("applied");
    expect(mic.settings.device).toBe("m2");
    await other.close();
    await s.close();
  });

  it("débranché : perdu ; rebranché : repris ; un autre appareil ne le réveille pas", async () => {
    const s = sourcesOf();
    const mic = await s.types.mic.open({ settings: { device: "m2" } });
    the("m2").unplug();
    expect(mic.state).toEqual({ phase: "lost", loss: "gone" });
    await replug(ALL.filter((d) => d.deviceId !== "m2"));
    expect(mic.state.phase).toBe("lost");
    await replug(ALL);
    expect(mic.state.phase).toBe("ready");
    expect(mic.track.readyState).toBe("live");
    await s.close();
  });

  it("Safari : un seul micro à la fois, dit avant d'ouvrir ; la caméra garde son image", async () => {
    browser("Apple Computer, Inc.");
    const s = sourcesOf();
    expect(s.types.mic.room()).toBe(1);
    const mic = await s.types.mic.open({});
    expect(s.types.mic.room()).toBe(0);
    await expect(
      s.types.mic.open({ settings: { device: "m2" } }),
    ).rejects.toMatchObject({ reason: "limit" });
    const cam = await s.types.camera.open({});
    expect([cam.sound, cam.soundRefusal]).toEqual([null, "limit"]);
    expect(await mic.tune({ device: "m2" })).toBe("applied");
    await mic.close();
    expect(await cam.tune({ sound: { device: "m1" } })).toBe("applied");
    expect(cam.soundRefusal).toBeNull();
    // Le sien ne compte pas contre lui-même.
    expect(await cam.tune({ sound: { device: "m2" } })).toBe("applied");
    expect(cam.soundRefusal).toBeNull();
    await s.close();
    expect(s.types.mic.room()).toBe(1);
  });

  it("les choix : celui du système d'abord", async () => {
    const offers = await sourcesOf().types.mic.offers?.(
      new AbortController().signal,
    );
    expect(offers?.map((o) => [o.label, o.ask.settings?.device])).toEqual([
      ["Micro du système", ""],
      ["m1", "m1"],
      ["m2", "m2"],
    ]);
  });

  it("un appareil branché ou débranché : la liste est dite changée, jusqu'à ce qu'on cesse d'écouter", async () => {
    const s = sourcesOf();
    let told = 0;
    const off = s.types.mic.onOffers(() => told++);
    await replug(ALL.filter((d) => d.deviceId !== "m2"));
    expect(told).toBe(1);
    const offers = await s.types.mic.offers?.(new AbortController().signal);
    expect(offers?.map((o) => o.label)).toEqual(["Micro du système", "m1"]);
    off();
    await replug(ALL);
    expect(told).toBe(1);
    // Un type dont la liste ne bouge pas : écouter ne coûte rien.
    s.types.share.onOffers(() => told++)();
    vi.stubGlobal("navigator", { vendor: "" });
    s.types.camera.onOffers(() => told++)();
  });
});

describe("la caméra", () => {
  it("prend le micro du même appareil ; une autre caméra change les deux", async () => {
    const s = sourcesOf();
    const cam = await s.types.camera.open({ settings: { device: "c1" } });
    expect(kinds()).toEqual(["video:c1", "audio:m1"]);
    expect([cam.image.width, cam.image.height]).toEqual([1280, 720]);
    const facts: string[] = [];
    cam.onChange((f) => facts.push(f));
    const { image } = cam;
    // `c2` n'a pas de micro : celui du système.
    await cam.tune({ device: "c2" });
    expect(cam.image).not.toBe(image);
    expect(facts).toEqual(
      expect.arrayContaining(["image", "label", "sound", "settings"]),
    );
    await vi.waitFor(() => {
      expect(kinds()).toEqual(["video:c2", "audio:m1"]);
    });
    await s.close();
  });

  it("changer de micro ne touche pas à l'image ; sans micro, aucun son", async () => {
    const s = sourcesOf();
    const cam = await s.types.camera.open({ settings: { device: "c1" } });
    const { image } = cam;
    await cam.tune({ sound: { device: "m2" } });
    expect(cam.image).toBe(image);
    await cam.tune({ sound: "none" });
    expect(cam.sound).toBeNull();
    await vi.waitFor(() => {
      expect(kinds()).toEqual(["video:c1"]);
    });
    await s.close();
  });

  it("micro refusé : l'image est là, et la source le dit", async () => {
    deny = "audioinput";
    const s = sourcesOf();
    const cam = await s.types.camera.open({});
    expect([cam.sound, cam.soundRefusal, cam.state.phase]).toEqual([
      null,
      "denied",
      "ready",
    ]);
    deny = null;
    expect(await cam.tune({ sound: "own" })).toBe("applied");
    expect([cam.sound?.length, cam.soundRefusal]).toEqual([1, null]);
    await s.close();
  });

  it("son micro débranché : l'image continue, le son revient avec lui", async () => {
    const s = sourcesOf();
    const cam = await s.types.camera.open({
      settings: { sound: { device: "m2" } },
    });
    the("m2").unplug();
    expect([cam.sound, cam.soundRefusal, cam.state.phase]).toEqual([
      null,
      "missing",
      "ready",
    ]);
    await replug(ALL);
    expect([cam.sound?.length, cam.soundRefusal]).toEqual([1, null]);
    the("c1").unplug();
    expect(cam.state.phase).toBe("lost");
    await replug(ALL);
    expect(cam.state.phase).toBe("ready");
    await s.close();
  });
});

describe("ce qui arrive au milieu d'un réglage", () => {
  it("la caméra part pendant un changement de micro : perdue, puis reprise", async () => {
    const s = sourcesOf();
    const cam = await s.types.camera.open({ settings: { device: "c1" } });
    const go = hold();
    const tuned = cam.tune({ sound: { device: "m2" } });
    await beat();
    plugged = ALL.filter((d) => d.deviceId !== "c1");
    the("c1").unplug();
    go();
    await tuned;
    await beat();
    expect(cam.state).toEqual({ phase: "lost", loss: "gone" });
    await replug(ALL);
    expect(cam.state.phase).toBe("ready");
    await s.close();
  });

  it("son micro part pendant un changement de caméra : dit, puis repris", async () => {
    const s = sourcesOf();
    const cam = await s.types.camera.open({
      settings: { device: "c1", sound: { device: "m2" } },
    });
    const go = hold();
    const tuned = cam.tune({ device: "c2" });
    await beat();
    plugged = ALL.filter((d) => d.deviceId !== "m2");
    the("m2").unplug();
    go();
    expect(await tuned).toBe("applied");
    await beat();
    expect([cam.sound, cam.soundRefusal]).toEqual([null, "missing"]);
    await replug(ALL);
    expect([cam.sound?.length, cam.soundRefusal]).toEqual([1, null]);
    await s.close();
  });

  it("le micro finit pendant deux réglages dont le dernier est refusé : perdu, puis repris", async () => {
    const s = sourcesOf();
    const mic = await s.types.mic.open({ settings: { device: "m1" } });
    const go = hold();
    const both = Promise.allSettled([
      mic.tune({ device: "m2" }),
      mic.tune({ device: "absent" }),
    ]);
    await beat();
    plugged = ALL.filter((d) => d.deviceId !== "m1");
    the("m1").unplug();
    go();
    expect((await both).map((r) => r.status)).toEqual([
      "fulfilled",
      "rejected",
    ]);
    await beat();
    expect(mic.state.phase).toBe("lost");
    await replug(ALL);
    expect([mic.state.phase, mic.track.label]).toEqual(["ready", "m1"]);
    await s.close();
  });

  it("Safari : deux micros demandés de suite à une caméra, le dernier s'ouvre", async () => {
    browser("Apple Computer, Inc.");
    const s = sourcesOf();
    const cam = await s.types.camera.open({ settings: { sound: "none" } });
    expect(
      await Promise.all([
        cam.tune({ sound: { device: "m2" } }),
        cam.tune({ sound: { device: "m1" } }),
      ]),
    ).toEqual(["superseded", "applied"]);
    expect([cam.sound?.length, cam.soundRefusal]).toEqual([1, null]);
    await s.close();
    expect([s.types.mic.room(), s.types.camera.room()]).toEqual([1, 1]);
  });

  it("ouverture annulée après le départ de la caméra : rien ne se rouvre", async () => {
    browser("Apple Computer, Inc.");
    const s = sourcesOf();
    await s.types.camera.prepare();
    const stop = new AbortController();
    const opened = s.types.camera.open(
      { settings: { device: "c1" } },
      stop.signal,
    );
    while (open.size === 0) await Promise.resolve();
    const go = hold();
    await beat();
    the("c1").unplug();
    stop.abort();
    await expect(opened).rejects.toMatchObject({ reason: "aborted" });
    go();
    await replug(ALL);
    expect(kinds()).toEqual([]);
    expect([s.types.mic.room(), s.types.camera.room()]).toEqual([1, 1]);
    await s.close();
  });

  it("un micro de caméra absent dès l'ouverture arrive une fois branché", async () => {
    plugged = ALL.filter((d) => d.deviceId !== "m2");
    const s = sourcesOf();
    const cam = await s.types.camera.open({
      settings: { sound: { device: "m2" } },
    });
    expect(cam.soundRefusal).toBe("missing");
    await replug(ALL);
    expect([cam.sound?.length, cam.soundRefusal]).toEqual([1, null]);
    await s.close();
  });

  it("micro du système : le branchement dit AVANT la fin de la piste, il reprend l'autre", async () => {
    const s = sourcesOf();
    const mic = await s.types.mic.open({});
    await replug(ALL.filter((d) => d.deviceId !== "m1"));
    the("m1").unplug();
    await beat();
    expect([mic.state.phase, mic.track.label]).toEqual(["ready", "m2"]);
    await s.close();
  });

  it("micro refusé à une caméra : dit, et l'ancien continue", async () => {
    const s = sourcesOf();
    const cam = await s.types.camera.open({});
    deny = "audioinput";
    await expect(cam.tune({ sound: { device: "m2" } })).rejects.toMatchObject({
      reason: "denied",
    });
    expect([cam.sound?.length, cam.soundRefusal, cam.settings.sound]).toEqual([
      1,
      null,
      "own",
    ]);
    await s.close();
  });

  it("un appareil qui meurt sitôt rouvert : une reprise, puis un vrai branchement", async () => {
    const s = sourcesOf();
    const mic = await s.types.mic.open({});
    let states = 0;
    mic.onChange((f) => {
      if (f !== "state") return;
      states++;
      if (mic.state.phase === "ready")
        queueMicrotask(() => {
          for (const t of open) t.unplug();
        });
    });
    the("m1").unplug();
    for (let i = 0; i < 10; i++) await beat();
    expect(mic.state.phase).toBe("lost");
    expect(states).toBeLessThanOrEqual(3);
    await s.close();
  });

  it("fermée pendant qu'un réglage attend le navigateur : le suivant se règle tout de suite", async () => {
    const s = sourcesOf();
    const mic = await s.types.mic.open({ settings: { device: "m1" } });
    const go = hold();
    const first = mic.tune({ device: "m2" });
    const second = mic.tune({ echoCancellation: true });
    await mic.close();
    expect(await second).toBe("superseded");
    go();
    expect(await first).toBe("superseded");
    await s.close();
  });

  it("un réglage `undefined` ne change rien ; l'appel part dans le geste", async () => {
    const s = sourcesOf();
    const mic = await s.types.mic.open({ settings: { device: "m2" } });
    const asked = vi.spyOn(devices, "getUserMedia");
    const patch: { device?: string } = {};
    const tuned = mic.tune({ ...patch, noiseSuppression: true });
    expect(asked).toHaveBeenCalledTimes(1);
    await tuned;
    expect(mic.settings.device).toBe("m2");
    await s.close();
  });

  it("coupé par le système puis rendu ; branchements en rafale : une seule reprise", async () => {
    const s = sourcesOf();
    const mic = await s.types.mic.open({ settings: { device: "m2" } });
    const track = the("m2");
    track.muted = true;
    track.dispatchEvent(new Event("mute"));
    expect(mic.state.phase).toBe("waiting");
    track.muted = false;
    track.dispatchEvent(new Event("unmute"));
    expect(mic.state.phase).toBe("ready");
    plugged = [];
    track.unplug();
    await beat();
    let labels = 0;
    mic.onChange((f) => {
      if (f === "label") labels++;
    });
    plugged = ALL;
    for (let i = 0; i < 5; i++)
      devices.dispatchEvent(new Event("devicechange"));
    await beat();
    expect([mic.state.phase, labels]).toEqual(["ready", 1]);
    await s.close();
  });
});

describe("le partage", () => {
  it("un onglet et son son ; arrêté par la personne, il se ferme", async () => {
    const s = sourcesOf();
    const share = await s.types.share.open({});
    expect([share.label, share.surface, share.sound?.length]).toEqual([
      "Onglet",
      "browser",
      1,
    ]);
    the("surface").unplug();
    expect(share.state.phase).toBe("closed");
    expect(s.list).toEqual([]);
    await s.close();
  });

  it("sans son demandé, sans son ; annulé : refus codé", async () => {
    const s = sourcesOf();
    const share = await s.types.share.open({ sound: false });
    expect(share.sound).toBeNull();
    deny = "share";
    await expect(s.types.share.open({})).rejects.toMatchObject({
      reason: "denied",
    });
    // Choisi, mais jamais démarré : dit autrement qu'une annulation.
    deny = "slow";
    await expect(s.types.share.open({})).rejects.toMatchObject({
      reason: "failed",
      message: expect.stringContaining("autorisation"),
    });
    await s.close();
  });
});
