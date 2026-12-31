/**
 * La scène du pilote `embed` (ADR `0034-media-contrat.md`, D28), montée dans une
 * page : ce qu'elle montre avant et après l'accord, chaque refus de la
 * capture, et ce qu'elle rend en partant.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STAGE_PORT, portOf } from "../src/web/sources/embed/port";
import type { StageEvent } from "../src/web/sources/embed/port";
import { mountStage } from "../src/web/sources/embed/stage";
import type {
  EmbedPlayerEvent,
  IEmbedProvider,
  IEmbedProviderEntry,
} from "../src/web/sources/index";

const TOKEN = "jeton-1";
interface IFake {
  readonly entry: IEmbedProviderEntry;
  readonly calls: string[];
  tell: (event: EmbedPlayerEvent) => void;
}
/** Un fournisseur qui note ce qu'on lui demande. `fails` : son lecteur ne se monte pas. */
const fake = (fails = false): IFake => {
  const calls: string[] = [];
  const out: IFake = {
    calls,
    tell: () => undefined,
    entry: {
      name: "fake",
      label: "Faux",
      restrictions: {
        noRecording: false,
        noRebroadcast: false,
        noProcessing: false,
        holder: "Faux",
        terms: "https://fake.example/terms",
      },
      load: () => Promise.resolve(provider),
    },
  };
  const provider: IEmbedProvider = {
    frameOrigins: [],
    minSize: { width: 200, height: 200 },
    parse: () => null,
    mount(media, box, tell) {
      if (fails) return Promise.reject(new Error("hors ligne"));
      out.tell = tell;
      const player = document.createElement("div");
      player.id = "player";
      box.append(player);
      calls.push(`mount:${media.id}`);
      return Promise.resolve({
        status: () => ({
          state: "playing",
          position: 3,
          duration: null,
          live: true,
          title: "Titre",
          ad: null,
        }),
        play: () => calls.push("play"),
        pause: null,
        seek: null,
        load: null,
        destroy: () => {
          calls.push("destroy");
          player.remove();
        },
      });
    },
  };
  return out;
};

class FakeTrack {
  readyState = "live";
  constructor(
    readonly kind: string,
    private readonly surface: string,
    private readonly handle: string | null,
  ) {}
  getSettings() {
    return { displaySurface: this.surface };
  }
  getCaptureHandle() {
    return this.handle === null ? null : { handle: this.handle };
  }
  stop() {
    this.readyState = "ended";
  }
}
const streamOf = (surface = "browser", handle: string | null = TOKEN) => {
  const tracks = [
    new FakeTrack("video", surface, handle),
    new FakeTrack("audio", surface, handle),
  ];
  return {
    tracks,
    getTracks: () => tracks,
    getVideoTracks: () => tracks.slice(0, 1),
    getAudioTracks: () => tracks.slice(1),
  };
};

let asked: unknown[] = [];
let answer: () => Promise<unknown>;
const desk = { closed: false, said: [] as unknown[] };
const said: StageEvent[] = [];
const happy = window as unknown as {
  happyDOM: { setURL: (url: string) => void };
};
const request = (provider = "fake"): string =>
  `https://console.test/stage?embed=${encodeURIComponent(JSON.stringify({ token: TOKEN, provider, media: { id: "abc", start: null } }))}`;
const opener = (value: unknown): void => {
  Object.defineProperty(window, "opener", { value, configurable: true });
};
const button = (): HTMLButtonElement | null => document.querySelector("button");
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
const listening = (): void => {
  portOf(window, TOKEN)?.listen((e) => said.push(e));
};

beforeEach(() => {
  asked = [];
  said.length = 0;
  desk.closed = false;
  desk.said = [];
  answer = () => Promise.resolve(streamOf());
  happy.happyDOM.setURL(request());
  opener({
    get closed() {
      return desk.closed;
    },
    postMessage: (data: unknown, origin: string) =>
      desk.said.push([data, origin]),
  });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      setCaptureHandleConfig: (config: unknown) => asked.push(config),
      getDisplayMedia: (options: unknown) => {
        asked.push(options);
        return answer();
      },
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
  Reflect.deleteProperty(window, STAGE_PORT);
});

describe("la scène", () => {
  it("monte le lecteur, dit quoi faire DESSOUS, s'annonce à la console avec son jeton", async () => {
    const f = fake();
    const stage = await mountStage({ providers: [f.entry] });
    expect(f.calls).toEqual(["mount:abc"]);
    expect(desk.said).toEqual([[{ [STAGE_PORT]: TOKEN }, location.origin]]);
    const player = document.querySelector("#player");
    const start = button();
    expect(start?.textContent).toBe("Démarrer");
    // Rien par-dessus le lecteur : la barre est sa sœur suivante, pas sa fille.
    expect(player?.parentElement?.nextElementSibling?.contains(start)).toBe(
      true,
    );
    expect(player?.parentElement?.style.minWidth).toBe("200px");
    expect(document.activeElement).toBe(start);
    expect(document.querySelector("[role=status]")?.textContent).toContain(
      "CET onglet",
    );
    expect(portOf(window, TOKEN)?.stream).toBeNull();
    expect(portOf(window, "autre")).toBeNull();
    stage.close();
  });

  it("au clic : demande CET onglet, son brut et stéréo ; accordé, le lecteur reste seul et la lecture part", async () => {
    const f = fake();
    const stage = await mountStage({ providers: [f.entry] });
    listening();
    button()?.click();
    await flush();
    expect(asked).toEqual([
      { handle: TOKEN, permittedOrigins: [location.origin] },
      {
        video: {
          width: { max: 1920 },
          height: { max: 1080 },
          frameRate: { max: 30 },
        },
        audio: {
          suppressLocalAudioPlayback: true,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 2,
        },
        preferCurrentTab: true,
        selfBrowserSurface: "include",
        surfaceSwitching: "exclude",
        monitorTypeSurfaces: "exclude",
      },
    ]);
    expect(said).toEqual([{ type: "captured" }]);
    expect(button()).toBeNull();
    expect(document.querySelector("#player")).not.toBeNull();
    expect(f.calls).toEqual(["mount:abc", "play"]);
    const port = portOf(window, TOKEN);
    expect(port?.stream?.getTracks().length).toBe(2);
    expect(port?.status.title).toBe("Titre");
    expect([port?.controls.pause, port?.controls.seek]).toEqual([null, null]);
    stage.close();
  });

  it("deux clics : une seule demande", async () => {
    const stage = await mountStage({ providers: [fake().entry] });
    const start = button();
    start?.click();
    start?.click();
    await flush();
    expect(asked.length).toBe(2);
    stage.close();
  });

  it("partage refusé : dit à la console, et à la personne", async () => {
    answer = () => Promise.reject(new DOMException("non", "NotAllowedError"));
    const stage = await mountStage({ providers: [fake().entry] });
    listening();
    button()?.click();
    await flush();
    expect(said.map((e) => (e.type === "refused" ? e.why : e.type))).toEqual([
      "declined",
    ]);
    expect(document.querySelector("[role=status]")?.textContent).toContain(
      "refusé",
    );
    expect(portOf(window, TOKEN)?.stream).toBeNull();
    stage.close();
  });

  it.each([
    ["une fenêtre", "window", TOKEN],
    ["un écran", "monitor", TOKEN],
    ["un autre onglet", "browser", "autre-jeton"],
    ["un onglet sans poignée", "browser", null],
  ])(
    "%s choisi à la place : refusé, ses pistes rendues",
    async (_what, surface, handle) => {
      const got = streamOf(surface, handle);
      answer = () => Promise.resolve(got);
      const f = fake();
      const stage = await mountStage({ providers: [f.entry] });
      listening();
      button()?.click();
      await flush();
      expect(said.map((e) => (e.type === "refused" ? e.why : e.type))).toEqual([
        "surface",
      ]);
      expect(got.tracks.map((t) => t.readyState)).toEqual(["ended", "ended"]);
      expect(f.calls).toEqual(["mount:abc"]);
      stage.close();
    },
  );

  it("navigateur sans partage d'onglet : refusé au clic", async () => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {},
    });
    const stage = await mountStage({ providers: [fake().entry] });
    listening();
    button()?.click();
    expect(said.map((e) => (e.type === "refused" ? e.why : e.type))).toEqual([
      "browser",
    ]);
    stage.close();
  });

  it("relaie l'état et l'erreur du lecteur", async () => {
    const f = fake();
    const stage = await mountStage({ providers: [f.entry] });
    listening();
    f.tell({ type: "status" });
    f.tell({
      type: "fault",
      fault: { code: "150", loss: "origin", message: "interdit" },
    });
    expect(said).toEqual([{ type: "status" }, { type: "fault" }]);
    expect(portOf(window, TOKEN)?.fault?.code).toBe("150");
    f.tell({ type: "fault", fault: null });
    expect(portOf(window, TOKEN)?.fault).toBeNull();
    stage.close();
  });

  it("fermée : pistes arrêtées, lecteur détruit, port retiré, page vide, la console prévenue une fois", async () => {
    const got = streamOf();
    answer = () => Promise.resolve(got);
    const f = fake();
    const stage = await mountStage({ providers: [f.entry] });
    listening();
    button()?.click();
    await flush();
    stage.close();
    stage.close();
    expect(said).toEqual([{ type: "captured" }, { type: "leaving" }]);
    expect(got.tracks.map((t) => t.readyState)).toEqual(["ended", "ended"]);
    expect(f.calls).toEqual(["mount:abc", "play", "destroy"]);
    expect(Reflect.get(window, STAGE_PORT)).toBeUndefined();
    expect(document.body.childElementCount).toBe(0);
    // Le lecteur parle encore après : plus personne n'écoute.
    f.tell({ type: "status" });
    expect(said.length).toBe(2);
  });

  it("fermée pendant la question : un accord tardif est rendu, rien n'est annoncé", async () => {
    const got = streamOf();
    let grant: () => void = () => undefined;
    answer = () =>
      new Promise((resolve) => {
        grant = () => {
          resolve(got);
        };
      });
    const stage = await mountStage({ providers: [fake().entry] });
    listening();
    button()?.click();
    stage.close();
    grant();
    await flush();
    expect(got.tracks.map((t) => t.readyState)).toEqual(["ended", "ended"]);
    expect(said).toEqual([{ type: "leaving" }]);
  });

  it("la page quittée rend tout ; la console partie, la scène se ferme seule", async () => {
    const f = fake();
    await mountStage({ providers: [f.entry] });
    listening();
    window.dispatchEvent(new Event("pagehide"));
    expect(said).toEqual([{ type: "leaving" }]);
    expect(f.calls).toEqual(["mount:abc", "destroy"]);

    vi.useFakeTimers();
    const closing = vi
      .spyOn(window, "close")
      .mockImplementation(() => undefined);
    const g = fake();
    await mountStage({ providers: [g.entry] });
    desk.closed = true;
    vi.advanceTimersByTime(1100);
    expect(g.calls).toEqual(["mount:abc", "destroy"]);
    expect(closing).toHaveBeenCalledOnce();
    // Son guet est arrêté : rien ne tourne plus.
    expect(vi.getTimerCount()).toBe(0);
    closing.mockRestore();
  });

  it("le lecteur ne se monte pas : la raison est écrite, aucun port n'est annoncé", async () => {
    const stage = await mountStage({ providers: [fake(true).entry] });
    expect(document.querySelector("[role=status]")?.textContent).toBe(
      "Le lecteur ne s'est pas chargé : hors ligne",
    );
    expect([button(), desk.said.length]).toEqual([null, 0]);
    stage.close();
    expect(document.body.childElementCount).toBe(0);
  });

  it.each([
    ["sans demande", "https://console.test/stage", true],
    [
      "avec une demande illisible",
      "https://console.test/stage?embed=%7B",
      true,
    ],
    ["pour un fournisseur inconnu", request("inconnu"), true],
    ["sans console", request(), false],
  ])(
    "ouverte %s : elle le dit, et ne monte rien",
    async (_what, url, withDesk) => {
      happy.happyDOM.setURL(url);
      if (!withDesk) opener(null);
      const f = fake();
      const stage = await mountStage({ providers: [f.entry] });
      expect(document.querySelector("[role=status]")?.textContent).toContain(
        "« + Source »",
      );
      expect([f.calls.length, desk.said.length]).toEqual([0, 0]);
      stage.close();
      expect(document.body.childElementCount).toBe(0);
    },
  );
});
