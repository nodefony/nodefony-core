/**
 * Le moteur `file` et les sous-titres d'un fichier (ADR
 * `0035-media-lecteur-generique.md`, D7) sous Node : une fausse `<video>` (pistes de
 * texte comprises), un faux `fetch` qui sert un MP4 sous-titré ÉCRIT PAR LA
 * LIB par plages (`Range` → `206`). Ce qui se prouve ici : le choix du
 * moteur par le type, la source HTTP à plages (requêtes bornées, refus), la
 * lecture des phrases en avançant avec la position, les déplacements,
 * `setTextTrack`. L'affichage réel (`activeCues`) se prouve au banc Chrome
 * (`clientMediaPlayerFileChrome.test.ts`).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  contentRangeSize,
  httpByteSource,
} from "../src/web/player/httpSource";
import {
  TEXT_AHEAD_S,
  TEXT_WINDOW_BYTES,
  readFileTexts,
} from "../src/web/player/fileText";
import type { IFileText } from "../src/web/player/fileText";
import { createPlayer, isHlsSource } from "../src/web/player/index";
import type {
  IPlayer,
  IPlayerState,
  IPlayerTextTrack,
} from "../src/web/player/index";
import { mp4Fixture } from "./fixtures/mp4/index";
import { subtitledMp4 } from "./fixtures/subtitles";
import type { ISecondsCue } from "./fixtures/subtitles";

// ── Faux décor ──

interface IFakeCue {
  readonly startTime: number;
  readonly endTime: number;
  readonly text: string;
}

class FakeTextTrack {
  mode: TextTrackMode = "hidden";
  readonly list: IFakeCue[] = [];
  constructor(
    readonly kind: TextTrackKind,
    readonly label: string,
    readonly language: string,
  ) {}
  get cues(): IFakeCue[] {
    return this.list;
  }
  addCue(cue: IFakeCue): void {
    this.list.push(cue);
  }
  removeCue(cue: IFakeCue): void {
    this.list.splice(this.list.indexOf(cue), 1);
  }
}

class FakeVideo extends EventTarget {
  private source = "";
  currentTime = 0;
  duration = Number.NaN;
  paused = true;
  ended = false;
  readyState = 0;
  error: { code: number } | null = null;
  seekable = { length: 0, start: () => 0, end: () => 0 };
  /** Une liste, et une cible d'événements, comme `TextTrackList`. */
  readonly textTracks = Object.assign([] as FakeTextTrack[], {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  querySelectorAll(): never[] {
    return [];
  }
  get src(): string {
    return this.source;
  }
  set src(url: string) {
    this.source = url;
  }
  canPlayType(): string {
    return "";
  }
  hasAttribute(name: string): boolean {
    return name === "src" && this.source !== "";
  }
  removeAttribute(name: string): void {
    if (name === "src") this.source = "";
  }
  load(): void {}
  play(): Promise<void> {
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
  addTextTrack(kind: TextTrackKind, label = "", language = ""): FakeTextTrack {
    const track = new FakeTextTrack(kind, label, language);
    this.textTracks.push(track);
    return track;
  }
  /** La lecture arrive à `t` (sans déplacement). */
  playTo(t: number): void {
    this.currentTime = t;
    this.dispatchEvent(new Event("timeupdate"));
  }
  /** Un déplacement à `t`. */
  seekTo(t: number): void {
    this.currentTime = t;
    this.dispatchEvent(new Event("seeking"));
  }
}
const asVideo = (fake: FakeVideo) => fake as unknown as HTMLVideoElement;

/** `VTTCue` n'existe pas sous Node : une phrase de la même forme. */
class FakeVTTCue implements IFakeCue {
  constructor(
    readonly startTime: number,
    readonly endTime: number,
    readonly text: string,
  ) {}
}

/** Un serveur de fichier à plages : ce qu'il a servi, et comment il répond. */
function rangeServer(
  file: Uint8Array,
  options: { readonly status?: number; readonly expose?: boolean } = {},
) {
  const bytes = Uint8Array.from(file);
  const requests: string[] = [];
  let cancelled = 0;
  const serve = (
    _url: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const range = new Headers(init?.headers).get("Range") ?? "";
    requests.push(range);
    const m = /^bytes=(\d+)-(\d+)$/u.exec(range);
    const status = options.status ?? (m === null ? 200 : 206);
    if (status !== 206 || m === null) {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytes);
        },
        cancel() {
          cancelled++;
        },
      });
      return Promise.resolve(new Response(body, { status }));
    }
    const from = Number(m[1]);
    const to = Math.min(Number(m[2]), bytes.length - 1);
    const headers = new Headers();
    if (options.expose !== false)
      headers.set("Content-Range", `bytes ${from}-${to}/${bytes.length}`);
    return Promise.resolve(
      new Response(bytes.slice(from, to + 1), { status: 206, headers }),
    );
  };
  return {
    fetch: serve as typeof fetch,
    requests,
    cancelled: () => cancelled,
  };
}

/** Phrases étalées sur 100 s : de quoi voir la lecture avancer avec la position. */
const LONG: readonly ISecondsCue[] = [
  { start: 5, end: 7, text: "à 5 s" },
  { start: 40, end: 42, text: "à 40 s" },
  { start: 80, end: 82, text: "à 80 s & <80>" },
];

let SUBTITLED: Uint8Array = new Uint8Array(0);
beforeAll(async () => {
  SUBTITLED = await subtitledMp4(mp4Fixture("avc-aac-progressive.mp4"), LONG);
});

afterEach(() => vi.unstubAllGlobals());

/** Laisse filer les promesses (fetch simulé, lecture des phrases). */
const settle = async (): Promise<void> => {
  for (let k = 0; k < 50; k++) await new Promise((r) => setTimeout(r, 0));
};

const textsOf = (v: FakeVideo, i = 0): string[] =>
  (v.textTracks[i]?.cues ?? []).map((c) => c.text);

// ── Les tests ──

describe("player — le moteur se choisit par le type de la source (D7)", () => {
  it.each([
    [{ url: "/a/master.m3u8" }, true],
    [{ url: "/a/index.M3U8?paff=merged#t=3" }, true],
    [{ url: "/a/list.m3u" }, true],
    [{ url: "/a/enregistrement.mp4" }, false],
    [{ url: "/a/flux" }, false],
    [{ url: "/a/flux", type: "application/vnd.apple.mpegurl" }, true],
    [{ url: "/a/flux", type: "audio/mpegurl" }, true],
    [{ url: "/a/master.m3u8", type: "video/mp4" }, false],
    [{ url: "/a/x", type: "video/mp4; codecs=avc1.64001f" }, false],
  ])("%j → HLS : %s (RFC 8216 §4)", (source, hls) => {
    expect(isHlsSource({ ...source, live: false })).toBe(hls);
  });

  it("un fichier : moteur `file`, la `<video>` lit l'URL telle quelle (ni `paff`, ni hls.js)", async () => {
    const v = new FakeVideo();
    const loadHls = vi.fn();
    const player = createPlayer(asVideo(v), {
      source: { url: "/rec/1.mp4", live: false },
      paff: "merged",
      loadHls,
      texts: false,
    });
    await settle();
    expect(player.state.engine).toBe("file");
    expect(v.src).toBe("/rec/1.mp4");
    expect(loadHls).not.toHaveBeenCalled();
    player.destroy();
    expect(v.src).toBe("");
  });

  it('`engine: "file"` impose le moteur, même sur un chemin `.m3u8`', async () => {
    const v = new FakeVideo();
    const player = createPlayer(asVideo(v), {
      source: { url: "/x.m3u8", live: false },
      engine: "file",
      texts: false,
    });
    await settle();
    expect(player.state.engine).toBe("file");
    player.destroy();
  });
});

describe("player — source HTTP à plages (RFC 9110 §14)", () => {
  it("`Content-Range: bytes a-b/taille` → la taille (§14.4) ; `*` ou illisible → inconnue", () => {
    expect(contentRangeSize("bytes 0-99/1234")).toBe(1234);
    expect(contentRangeSize("bytes 0-99/*")).toBeNull();
    expect(contentRangeSize(null)).toBeNull();
  });

  it("des requêtes bornées : la première sert aussi les lectures qui y tiennent", async () => {
    const server = rangeServer(SUBTITLED);
    const source = await httpByteSource("/f.mp4", {
      fetch: server.fetch,
      headBytes: 1000,
    });
    expect(source.size).toBe(SUBTITLED.length);
    expect(await source.read(10, 20)).toEqual(SUBTITLED.subarray(10, 30));
    expect(server.requests).toEqual(["bytes=0-999"]);
    expect(await source.read(5000, 100)).toEqual(
      SUBTITLED.subarray(5000, 5100),
    );
    expect(await source.read(SUBTITLED.length - 4, 100)).toEqual(
      SUBTITLED.subarray(SUBTITLED.length - 4),
    );
    expect(server.requests).toEqual([
      "bytes=0-999",
      "bytes=5000-5099",
      `bytes=${SUBTITLED.length - 4}-${SUBTITLED.length - 1}`,
    ]);
  });

  it("un serveur qui ignore les plages (`200`) : refusé, le corps (le fichier entier) abandonné", async () => {
    const server = rangeServer(SUBTITLED, { status: 200 });
    await expect(
      httpByteSource("/f.mp4", { fetch: server.fetch }),
    ).rejects.toThrow(/plages HTTP refusées \(200\)/u);
    expect(server.cancelled()).toBe(1);
  });

  it("`Content-Range` non exposé (CORS sans `Access-Control-Expose-Headers`) : refusé", async () => {
    const server = rangeServer(SUBTITLED, { expose: false });
    await expect(
      httpByteSource("/f.mp4", { fetch: server.fetch }),
    ).rejects.toThrow(/Content-Range illisible/u);
  });
});

describe("player — les sous-titres d'un fichier, en avançant avec la lecture", () => {
  const open = (
    v: FakeVideo,
    bytes = SUBTITLED,
    select: string | null = null,
    headBytes?: number,
  ) => {
    const server = rangeServer(bytes);
    const reports: [readonly IPlayerTextTrack[], string | null][] = [];
    vi.stubGlobal("VTTCue", FakeVTTCue);
    const texts: IFileText = readFileTexts(asVideo(v), "/f.mp4", {
      select,
      fetch: server.fetch,
      ...(headBytes === undefined ? {} : { headBytes }),
      report: (list, selected) => reports.push([list, selected]),
    });
    return { texts, reports, server };
  };

  it("une piste `subtitles` posée, décrite dans l'état ; rien de montré par défaut", async () => {
    const v = new FakeVideo();
    const { texts, reports } = await (async () => {
      const r = open(v);
      await settle();
      return r;
    })();
    expect(
      v.textTracks.map((t) => [t.kind, t.label, t.language, t.mode]),
    ).toEqual([["subtitles", "Français", "fra", "disabled"]]);
    expect(reports.at(-1)).toEqual([
      [{ id: "3", lang: "fra", label: "Français", role: "subtitle" }],
      null,
    ]);
    texts.stop();
  });

  it(`${TEXT_AHEAD_S} s d'avance : les phrases plus loin attendent que la lecture approche`, async () => {
    const v = new FakeVideo();
    const { texts } = open(v);
    await settle();
    expect(textsOf(v)).toEqual(["à 5 s"]);
    v.playTo(15);
    await settle();
    expect(textsOf(v)).toEqual(["à 5 s", "à 40 s"]);
    v.playTo(55);
    await settle();
    // Texte brut d'un `tx3g` : `&` et `<` échappés (W3C WebVTT §4.2.2).
    expect(textsOf(v)).toEqual(["à 5 s", "à 40 s", "à 80 s &amp; &lt;80>"]);
    const cues = v.textTracks[0]?.cues ?? [];
    expect(cues.map((c) => [c.startTime, c.endTime])).toEqual([
      [5, 7],
      [40, 42],
      [80, 82],
    ]);
    texts.stop();
    await texts.done;
  });

  it("un déplacement au-delà de ce qui est lu repart de là (`seek` du lecteur MP4) ; aucune phrase en double", async () => {
    const v = new FakeVideo();
    const { texts } = open(v);
    await settle();
    v.seekTo(81);
    await settle();
    // Sans lire jusque-là en avançant : la phrase de 80 s est posée.
    expect(textsOf(v)).toContain("à 80 s &amp; &lt;80>");
    v.seekTo(20);
    await settle();
    v.playTo(60);
    await settle();
    expect(textsOf(v).toSorted()).toEqual(
      ["à 5 s", "à 40 s", "à 80 s &amp; &lt;80>"].toSorted(),
    );
    texts.stop();
  });

  it("`select` (id ou langue) montre une piste, `null` coupe ; `stop` vide et coupe, la piste est reprise au chargement suivant", async () => {
    const v = new FakeVideo();
    const first = open(v, SUBTITLED, "fra");
    await settle();
    expect(v.textTracks[0]?.mode).toBe("showing");
    expect(first.reports.at(-1)?.[1]).toBe("3");
    first.texts.select(null);
    expect(v.textTracks[0]?.mode).toBe("disabled");
    expect(first.reports.at(-1)?.[1]).toBeNull();
    first.texts.select("3");
    expect(v.textTracks[0]?.mode).toBe("showing");
    first.texts.stop();
    expect(v.textTracks[0]?.mode).toBe("disabled");
    expect(textsOf(v)).toEqual([]);
    // HTML ne retire pas une `TextTrack` : la même sert au chargement suivant.
    const second = open(v);
    await settle();
    expect(v.textTracks).toHaveLength(1);
    expect(textsOf(v)).toEqual(["à 5 s"]);
    second.texts.stop();
  });

  it("sans choix (`undefined`), la piste activée du fichier (`tkhd`, le `default` de `web/capture`) est montrée ; une piste non activée, non", async () => {
    const shown = await subtitledMp4(
      mp4Fixture("avc-aac-progressive.mp4"),
      LONG,
      { isDefault: true },
    );
    // Pas par `open` : un `undefined` y prendrait la valeur par défaut (`null`).
    const unchosen = (v: FakeVideo, bytes: Uint8Array) => {
      const reports: (string | null)[] = [];
      vi.stubGlobal("VTTCue", FakeVTTCue);
      const texts = readFileTexts(asVideo(v), "/f.mp4", {
        select: undefined,
        fetch: rangeServer(bytes).fetch,
        report: (_, selected) => reports.push(selected),
      });
      return { texts, reports };
    };
    const v = new FakeVideo();
    const first = unchosen(v, shown);
    await settle();
    expect(v.textTracks[0]?.mode).toBe("showing");
    expect(first.reports.at(-1)).toBe("3");
    first.texts.stop();
    // `null` explicite : rien, même activée.
    const second = open(v, shown, null);
    await settle();
    expect(v.textTracks[0]?.mode).toBe("disabled");
    second.texts.stop();
    const v2 = new FakeVideo();
    const third = unchosen(v2, SUBTITLED);
    await settle();
    expect(v2.textTracks[0]?.mode).toBe("disabled");
    expect(third.reports.at(-1)).toBeNull();
    third.texts.stop();
  });

  it("le rôle DASH `caption` donne une piste `captions` (W3C, « Sourcing In-band Media Resource Tracks », §2.3)", async () => {
    const bytes = await subtitledMp4(
      mp4Fixture("avc-aac-progressive.mp4"),
      LONG,
      {
        role: { scheme: "urn:mpeg:dash:role:2011", value: "caption" },
      },
    );
    const v = new FakeVideo();
    const { texts } = open(v, bytes);
    await settle();
    expect(v.textTracks[0]?.kind).toBe("captions");
    texts.stop();
  });

  it("un fichier sans sous-titres : aucune piste, rien de posé", async () => {
    const v = new FakeVideo();
    const { texts, reports } = open(v, mp4Fixture("avc-aac-progressive.mp4"));
    await texts.done;
    expect(v.textTracks).toHaveLength(0);
    expect(reports).toEqual([]);
  });

  it("un serveur sans plages : pas de sous-titres, l'état le dit (liste vide)", async () => {
    const v = new FakeVideo();
    vi.stubGlobal("VTTCue", FakeVTTCue);
    const server = rangeServer(SUBTITLED, { status: 200 });
    const reports: unknown[] = [];
    const texts = readFileTexts(asVideo(v), "/f.mp4", {
      select: null,
      fetch: server.fetch,
      report: (list, selected) => reports.push([list, selected]),
    });
    await texts.done;
    expect(reports).toEqual([[[], null]]);
    expect(server.requests).toHaveLength(1);
  });

  it("lectures bornées : l'ouverture puis des fenêtres de `TEXT_WINDOW_BYTES`, jamais le fichier entier", async () => {
    const v = new FakeVideo();
    // Une ouverture de 2 Kio : le fichier de test (~30 Ko) ne tient pas dedans.
    const { texts, server } = open(v, SUBTITLED, null, 2048);
    v.playTo(60);
    await settle();
    texts.stop();
    const sizes = server.requests.map((r) => {
      const [a, b] = r.replace("bytes=", "").split("-").map(Number);
      return (b ?? 0) - (a ?? 0) + 1;
    });
    // L'ouverture, puis des fenêtres de `TEXT_WINDOW_BYTES` au plus (mesuré :
    // 2048, 4096, 16, 153, 4096, 192, 4096, 153) : la moitié du fichier.
    expect(sizes[0]).toBe(2048);
    expect(sizes.length).toBeGreaterThan(2);
    expect(Math.max(...sizes.slice(1))).toBeLessThanOrEqual(TEXT_WINDOW_BYTES);
    expect(sizes.reduce((a, b) => a + b, 0)).toBeLessThan(SUBTITLED.length);
  });
});

describe("player — `setTextTrack` et `state.textTracks` (D7)", () => {
  it("le lecteur publie les pistes, montre celle demandée (id ou langue), `null` coupe", async () => {
    vi.stubGlobal("VTTCue", FakeVTTCue);
    const server = rangeServer(SUBTITLED);
    const v = new FakeVideo();
    const seen: IPlayerState[] = [];
    const player: IPlayer = createPlayer(asVideo(v), {
      source: { url: "/rec/1.mp4", live: false },
      autoplay: false,
      textLang: "fra",
      loadFileTexts: async () => {
        const module = await import("../src/web/player/fileText");
        return {
          readFileTexts: (video, url, options) =>
            module.readFileTexts(video, url, {
              ...options,
              fetch: server.fetch,
            }),
        };
      },
    });
    player.subscribe((s) => seen.push(s));
    await settle();
    expect(player.state.textTracks).toEqual([
      { id: "3", lang: "fra", label: "Français", role: "subtitle" },
    ]);
    expect(player.state.textTrack).toBe("3");
    expect(v.textTracks[0]?.mode).toBe("showing");
    player.setTextTrack(null);
    expect(player.state.textTrack).toBeNull();
    expect(v.textTracks[0]?.mode).toBe("disabled");
    player.setTextTrack("fra");
    expect(player.state.textTrack).toBe("3");
    player.destroy();
    expect(v.textTracks[0]?.mode).toBe("disabled");
    expect(seen.length).toBeGreaterThan(0);
  });
});
