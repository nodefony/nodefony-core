/**
 * Ce que le mélangeur d'images REND quand quelque chose échoue : chaque image
 * fermée une fois, le minuteur toujours posé, l'accusé toujours envoyé, chaque
 * objet WebGL supprimé. Sans navigateur : rendu, Worker et WebGL factices.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMixerCore } from "../src/web/mixer/core";
import type { ICoreImage } from "../src/web/mixer/core";
import { createRenderer } from "../src/web/mixer/gl";
import { createMixer } from "../src/web/mixer/mixer";
import type { FromMixer, ToMixer } from "../src/web/mixer/protocol";
import type { IImageSource } from "../src/web/mixer/sources";
import { PIPE_IN_FLIGHT } from "../src/web/engine/frames";

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- le type visé est le seul sens de l'appel
const as = <T>(v: unknown): T => v as T;

class CountedImage implements ICoreImage {
  closes = 0;
  readonly displayWidth = 640;
  readonly displayHeight = 360;
  close(): void {
    this.closes++;
  }
}

/** Un cœur dont le rendu, l'écran PRÊT ou l'écouteur d'état échouent sur demande. */
function failingCore() {
  let now = 0;
  let timer: (() => void) | null = null;
  const fail = { upload: false, screen: false, state: false };
  const draws: number[] = [];
  const refuse = (on: boolean): void => {
    if (on) throw new Error("refus");
  };
  const core = createMixerCore<CountedImage>({
    renderer: {
      width: 1920,
      height: 1080,
      shown: true,
      upload: () => refuse(fail.upload),
      forget: () => undefined,
      define: () => null,
      draw: () => draws.push(now),
    },
    now: () => now,
    later(fn) {
      timer = fn;
      return 1;
    },
    cancel() {
      timer = null;
    },
    output: () => undefined,
    state: () => refuse(fail.state),
    take: () => undefined,
    fault: () => undefined,
  });
  return {
    core,
    fail,
    draws,
    armed: () => timer !== null,
    screen: () =>
      core.preview({
        upload: () => refuse(fail.screen),
        show: () => undefined,
        forget: () => undefined,
      }),
    /** Joue le minuteur posé, `ms` plus tard. */
    beat(ms = 40) {
      now += ms;
      const fn = timer;
      timer = null;
      fn?.();
    },
  };
}

describe("mélangeur — un envoi au GPU refusé", () => {
  it("à l'antenne : l'image est fermée une fois, la suivante est dessinée", () => {
    const b = failingCore();
    b.core.add("a");
    b.beat();
    b.beat();
    b.fail.upload = true;
    const refused = new CountedImage();
    expect(() => b.core.frame("a", refused, 80)).toThrow("refus");
    expect(refused.closes).toBe(1);
    b.fail.upload = false;
    b.beat();
    const before = b.draws.length;
    b.beat();
    const next = new CountedImage();
    b.core.frame("a", next, 160);
    expect(b.draws.length).toBeGreaterThan(before);
    expect(next.closes).toBe(1);
    expect(refused.closes).toBe(1);
  });

  it("hors de l'antenne, et vers l'écran PRÊT : fermée une fois", () => {
    const b = failingCore();
    b.core.add("a");
    b.core.add("b");
    b.fail.upload = true;
    const warm = new CountedImage();
    expect(() => b.core.frame("b", warm, 0)).toThrow("refus");
    expect(warm.closes).toBe(1);
    b.fail.upload = false;
    b.screen();
    b.fail.screen = true;
    const shown = new CountedImage();
    expect(() => b.core.frame("b", shown, 0)).toThrow("refus");
    expect(shown.closes).toBe(1);
  });

  it("pendant un tic : le minuteur est reposé, la transition va au bout", () => {
    const b = failingCore();
    b.core.add("a");
    b.core.add("b");
    b.beat();
    b.core.gesture({ g: "auto" });
    const entering = new CountedImage();
    b.core.frame("b", entering, 40);
    b.fail.upload = true;
    expect(() => b.beat()).toThrow("refus");
    expect(entering.closes).toBe(1);
    b.fail.upload = false;
    expect(b.armed()).toBe(true);
    for (let i = 0; i < 30; i++) b.beat();
    expect(b.core.state.program).toBe("b");
  });

  it("une image gardée d'avance, refusée à son instant : le minuteur est reposé", () => {
    const b = failingCore();
    b.core.add("a");
    b.beat();
    b.beat();
    const ahead = new CountedImage();
    b.core.frame("a", ahead, 90, Number.NaN);
    b.fail.upload = true;
    expect(() => b.beat(12)).toThrow("refus");
    expect(ahead.closes).toBe(1);
    expect(b.armed()).toBe(true);
  });

  it("le tic battu par une image échoue : cette image est fermée", () => {
    const b = failingCore();
    b.core.add("a");
    b.core.add("b");
    b.beat();
    b.core.gesture({ g: "cut" });
    b.core.frame("b", new CountedImage(), 40);
    b.core.gesture({ g: "ftb" });
    b.core.frame("b", new CountedImage(), 40);
    b.fail.upload = true;
    const late = new CountedImage();
    expect(() => b.core.frame("b", late, 200, undefined, 200)).toThrow("refus");
    expect(late.closes).toBe(1);
    expect(b.armed()).toBe(true);
  });

  it("l'écouteur de l'état échoue pendant un tic (sur place, celui de la page) : le minuteur est reposé", () => {
    const b = failingCore();
    b.core.add("a");
    b.core.add("b");
    b.beat();
    b.core.gesture({ g: "duration", s: 0.04 });
    b.core.gesture({ g: "auto" });
    b.fail.state = true;
    expect(() => b.beat(80)).toThrow("refus");
    b.fail.state = false;
    expect(b.armed()).toBe(true);
  });
});

/** Un WebGL 2 factice : il compte ce qui est créé, supprimé, perdu. */
function countedGl() {
  const count = { shaders: 0, programs: 0, textures: 0, buffers: 0, lost: 0 };
  const flags = { compiles: true, throws: false };
  class Gl {
    readonly COMPILE_STATUS = 1;
    readonly LINK_STATUS = 2;
    createShader() {
      count.shaders++;
      return {};
    }
    deleteShader() {
      count.shaders--;
    }
    createProgram() {
      count.programs++;
      return {};
    }
    deleteProgram() {
      count.programs--;
    }
    createTexture() {
      count.textures++;
      return {};
    }
    deleteTexture() {
      count.textures--;
    }
    createBuffer() {
      count.buffers++;
      return {};
    }
    deleteBuffer() {
      count.buffers--;
    }
    getShaderParameter() {
      return flags.compiles;
    }
    getProgramParameter() {
      return true;
    }
    getShaderInfoLog() {
      return "refusé";
    }
    getExtension() {
      return { loseContext: () => count.lost++ };
    }
    texImage2D(...args: readonly unknown[]) {
      // Six arguments : l'image d'une source (neuf : des points).
      if (flags.throws && args.length === 6) throw new Error("envoi refusé");
    }
  }
  const quiet = [
    "shaderSource compileShader attachShader bindAttribLocation linkProgram",
    "useProgram getUniformLocation uniform1i uniform1f uniform2f uniform4fv",
    "bindBuffer bufferData enableVertexAttribArray vertexAttribPointer",
    "blendFunc viewport bindTexture texParameteri activeTexture drawArrays deleteFramebuffer",
  ].flatMap((l) => l.split(" "));
  for (const name of quiet)
    Object.defineProperty(Gl.prototype, name, { value: () => null });
  class Canvas extends EventTarget {
    readonly width = 1920;
    readonly height = 1080;
    readonly #gl = new Gl();
    getContext() {
      return this.#gl;
    }
  }
  vi.stubGlobal("WebGL2RenderingContext", Gl);
  vi.stubGlobal("OffscreenCanvas", Canvas);
  return { count, flags, canvas: () => as<OffscreenCanvas>(new Canvas()) };
}

describe("mélangeur — ce que le rendu WebGL rend", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("une transition refusée par la carte graphique : aucun shader, aucun programme de plus", () => {
    const b = countedGl();
    const r = createRenderer(b.canvas());
    const before = { ...b.count };
    b.flags.compiles = false;
    for (let i = 0; i < 10; i++)
      expect(r?.define("mine", "")).toContain("refusé");
    expect(b.count).toEqual(before);
    expect(before.shaders).toBe(0);
  });

  it("détruit : tout est supprimé, et le contexte rendu sans attendre le ramasse-miettes", () => {
    const b = countedGl();
    const r = createRenderer(b.canvas());
    r?.upload("a", as<VideoFrame>({}), 640, 360);
    r?.destroy();
    expect(b.count).toEqual({
      shaders: 0,
      programs: 0,
      textures: 0,
      buffers: 0,
      lost: 1,
    });
  });

  it("un canvas de la page garde son contexte : rebranché, il sert encore", () => {
    const b = countedGl();
    const canvas = Object.assign(b.canvas(), { style: {} });
    createRenderer(canvas)?.destroy();
    expect(b.count.lost).toBe(0);
  });
});

describe("mélangeur — une image en plans (I420) que le navigateur lit mal", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  /** Un rendu, dans un navigateur qui lit les plans ou les rend noirs (Safari). */
  const reading = async (planes: boolean) => {
    const b = countedGl();
    const sent: unknown[] = [];
    const canvas = b.canvas();
    Object.assign(as<object>(canvas.getContext("webgl2")), {
      texImage2D: (...args: readonly unknown[]) => {
        if (args.length === 6) sent.push(args[5]);
      },
    });
    const drawn: unknown[] = [];
    const probes: string[] = [];
    /** Le contexte de l'essai. */
    const probe = {
      createTexture: () => ({}),
      bindTexture: () => undefined,
      texImage2D: () => undefined,
      createFramebuffer: () => ({}),
      bindFramebuffer: () => undefined,
      framebufferTexture2D: () => undefined,
      readPixels: (...args: readonly unknown[]) => {
        probes.push("read");
        as<Uint8Array>(args[6]).fill(planes ? 255 : 0);
      },
      isContextLost: () => false,
      getExtension: () => ({ loseContext: () => probes.push("lost") }),
    };
    class Flat {
      constructor(
        readonly width: number,
        readonly height: number,
      ) {}
      getContext(id: string) {
        return id === "webgl"
          ? probe
          : { canvas: this, drawImage: (i: unknown) => drawn.push(i) };
      }
    }
    vi.stubGlobal("OffscreenCanvas", Flat);
    const made = countedFrames();
    vi.resetModules();
    const fresh = await import("../src/web/mixer/gl");
    const r = fresh.createRenderer(canvas);
    // Un deuxième écran : l'essai n'est pas refait.
    fresh.createRenderer(b.canvas());
    return { r, sent, probes, drawn, made, Flat };
  };
  const image = (format: string) =>
    as<VideoFrame>(Object.assign(new CountedImage(), { format }));

  it("mal lue : elle passe par un canvas, à sa taille ; les autres formats vont droit ; un seul essai, son image fermée et son contexte rendu", async () => {
    const { r, sent, probes, drawn, made, Flat } = await reading(false);
    expect(probes).toEqual(["read", "lost"]);
    expect(made.map((f) => f.closes)).toEqual([1]);
    const decoded = image("NV12");
    r?.upload("a", decoded, 640, 360);
    const bars = image("I420");
    r?.upload("b", bars, 640, 360);
    r?.upload("b", bars, 640, 360);
    expect(drawn).toEqual([bars, bars]);
    expect(sent[0]).toBe(decoded);
    expect(sent[1]).toBeInstanceOf(Flat);
    expect(sent[1]).toMatchObject({ width: 640, height: 360 });
    expect(sent[2]).toBe(sent[1]);
  });

  it("bien lue (Chrome, Firefox) : aucun détour", async () => {
    const { r, sent, drawn } = await reading(true);
    const bars = image("I420");
    r?.upload("b", bars, 640, 360);
    expect(sent).toEqual([bars]);
    expect(drawn).toEqual([]);
  });
});

describe("mélangeur — le Worker répond toujours", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("une image refusée par le GPU, un écran PRÊT sans rendu : l'accusé et la réponse partent", async () => {
    vi.useFakeTimers();
    const b = countedGl();
    const sent: string[] = [];
    let hear: (e: { data: ToMixer }) => void = () => undefined;
    vi.stubGlobal("self", {
      addEventListener: (_: string, fn: typeof hear) => {
        hear = fn;
      },
      postMessage: (m: { t: string; ok?: boolean }) =>
        sent.push(m.ok === undefined ? m.t : `${m.t}:${String(m.ok)}`),
      close: () => undefined,
    });
    await import("../src/web/mixer/mixer.worker");
    const tell = (data: ToMixer): void => hear({ data });
    tell({
      t: "start",
      canvas: b.canvas(),
      options: {},
      webgl1: false,
      shown: true,
    });
    tell({ t: "add", id: "a", watched: false });
    tell({ t: "add", id: "b", watched: false });
    b.flags.throws = true;
    const image = new CountedImage();
    expect(() =>
      tell({
        t: "frame",
        id: "b",
        frame: as<VideoFrame>(image),
        at: 0,
        sent: 0,
        when: undefined,
      }),
    ).toThrow("envoi refusé");
    expect(image.closes).toBe(1);
    expect(sent.at(-1)).toBe("took");
    b.flags.compiles = false;
    expect(() => tell({ t: "preview", canvas: b.canvas() })).toThrow("refusé");
    expect(sent.at(-1)).toBe("previewed:false");
    tell({ t: "stop" });
  });
});

/** Une `VideoFrame` factice : chaque image faite, et ses fermetures. */
function countedFrames() {
  const made: CountedImage[] = [];
  vi.stubGlobal(
    "VideoFrame",
    class extends CountedImage {
      constructor() {
        super();
        made.push(this);
      }
      clone(): CountedImage {
        return new VideoFrame(as<VideoFrame>(this)) as unknown as CountedImage;
      }
    },
  );
  return made;
}

describe("mélangeur — la page bloquée ne laisse pas les sorties s'empiler", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  /** Le Worker du mélangeur, deux sources, un AUTO d'une seconde : 25 images/s. */
  const playing = async (repeats = false) => {
    vi.useFakeTimers();
    const b = countedGl();
    const made = countedFrames();
    const out: Extract<FromMixer, { t: "output" }>[] = [];
    let hear: (e: { data: ToMixer }) => void = () => undefined;
    vi.stubGlobal("self", {
      addEventListener: (_: string, fn: typeof hear) => {
        hear = fn;
      },
      postMessage: (m: FromMixer) => {
        if (m.t === "output") out.push(m);
      },
      close: () => undefined,
    });
    await import("../src/web/mixer/mixer.worker");
    const tell = (data: ToMixer): void => hear({ data });
    tell({
      t: "start",
      canvas: b.canvas(),
      options: { durationS: 1 },
      webgl1: false,
      shown: true,
    });
    // L'image de l'essai du rendu n'est pas une sortie.
    made.length = 0;
    tell({ t: "add", id: "a", watched: false });
    tell({ t: "add", id: "b", watched: false });
    vi.advanceTimersByTime(200);
    tell({ t: "want", on: true, repeats, joined: true });
    if (!repeats) tell({ t: "gesture", n: 1, gesture: { g: "auto" } });
    return { made, out, tell };
  };

  it("sans accusé : six images en route, puis la plus récente au premier accusé ; les sautées fermées une fois", async () => {
    const { made, out, tell } = await playing();
    vi.advanceTimersByTime(800);
    expect(made.length).toBeGreaterThan(15);
    expect(out).toHaveLength(PIPE_IN_FLIGHT);
    const skipped = made.slice(PIPE_IN_FLIGHT, -1);
    expect(skipped.every((f) => f.closes === 1)).toBe(true);
    tell({ t: "got" });
    expect(out).toHaveLength(PIPE_IN_FLIGHT + 1);
    expect(out.at(-1)?.frame).toBe(made.at(-1));
    // Partie : elle est à la page, plus au Worker.
    expect(made.at(-1)?.closes).toBe(0);
    const dates = out.map((m) => m.at);
    expect(dates).toEqual(dates.toSorted((x, y) => x - y));
    tell({ t: "stop" });
  });

  it("accusées à mesure : chaque image part, aucune fermée par le Worker", async () => {
    const { made, out, tell } = await playing();
    let acked = 0;
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(40);
      for (; acked < out.length; acked++) tell({ t: "got" });
    }
    expect(out.length).toBe(made.length);
    expect(made.every((f) => f.closes === 0)).toBe(true);
    tell({ t: "stop" });
  });

  it("arrêté page bloquée : l'image qui attendait est fermée", async () => {
    const { made, tell } = await playing();
    vi.advanceTimersByTime(800);
    tell({ t: "stop" });
    expect(made.slice(PIPE_IN_FLIGHT).every((f) => f.closes === 1)).toBe(true);
  });

  it("une image neuve qui attend n'est pas remplacée par sa répétition : elle doit aller aux abonnés qui n'en veulent pas", async () => {
    const { out, tell } = await playing(true);
    vi.advanceTimersByTime(400);
    expect(out).toHaveLength(PIPE_IN_FLIGHT);
    // Une coupe : une image neuve, que ses répétitions suivent.
    tell({ t: "gesture", n: 2, gesture: { g: "cut" } });
    vi.advanceTimersByTime(400);
    tell({ t: "got" });
    expect(out.at(-1)?.repeat).toBe(false);
    tell({ t: "stop" });
  });
});

describe("mélangeur — la page et son Worker", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** La page du mélangeur devant un Worker factice, qui note ce qu'il reçoit. */
  const facing = async () => {
    const heard: ToMixer[] = [];
    const flags = { refuses: false };
    let say: (m: FromMixer) => void = () => undefined;
    vi.stubGlobal("VideoFrame", CountedImage);
    vi.stubGlobal("OffscreenCanvas", class {});
    vi.stubGlobal(
      "Worker",
      class {
        addEventListener(type: string, fn: (e: { data: FromMixer }) => void) {
          if (type === "message") say = (data) => fn({ data });
        }
        postMessage(m: ToMixer) {
          if (m.t === "frame" && flags.refuses) throw new Error("image fermée");
          heard.push(m);
          if (m.t === "start") say({ t: "ready", api: "webgl2" });
        }
        terminate() {
          /* rien à rendre */
        }
      },
    );
    const mixer = await createMixer();
    const count = (t: ToMixer["t"]): number =>
      heard.filter((m) => m.t === t).length;
    return { mixer, flags, count, heard, say: (m: FromMixer) => say(m) };
  };

  it("une image que `postMessage` refuse : fermée, et la source continue d'envoyer", async () => {
    const b = await facing();
    let push: (frame: VideoFrame, at: number) => void = () => undefined;
    b.mixer.add("a", {
      kind: "video",
      start: (p) => {
        push = p;
      },
      stop: () => undefined,
    });
    b.flags.refuses = true;
    for (let i = 0; i < 5; i++) {
      const refused = new CountedImage();
      expect(() => push(as<VideoFrame>(refused), i)).toThrow("image fermée");
      expect(refused.closes).toBe(1);
    }
    b.flags.refuses = false;
    push(as<VideoFrame>(new CountedImage()), 9);
    expect(b.count("frame")).toBe(1);
    b.mixer.close();
  });

  it("l'accusé d'une sortie part toujours : sans abonné, ou quand l'abonné échoue", async () => {
    const b = await facing();
    const output = (): void =>
      b.say({
        t: "output",
        frame: as<VideoFrame>(new CountedImage()),
        at: 0,
        repeat: false,
      });
    output();
    expect(b.count("got")).toBe(1);
    b.mixer.output.subscribe(() => {
      throw new Error("abonné");
    });
    expect(output).toThrow("abonné");
    expect(b.count("got")).toBe(2);
    b.mixer.close();
  });

  it("le contexte WebGL revenu : la source visible redonne son image, l'image générée est refaite — pas une amorce lancée", async () => {
    const b = await facing();
    let refreshed = 0;
    const still = (more: Partial<IImageSource>): IImageSource => ({
      kind: "video",
      start: () => undefined,
      stop: () => undefined,
      ...more,
    });
    const leader = (zeroS: number): NonNullable<IImageSource["generated"]> => ({
      type: "countdown",
      zeroS,
      zeroAtMs: Number.NaN,
      fps: 0,
      ident: "",
    });
    b.mixer.add("video", still({ refresh: () => refreshed++ }));
    b.mixer.add("bars", still({ generated: { type: "pluge" } }));
    b.mixer.add("ready", still({ generated: leader(Number.NaN) }));
    b.mixer.add("running", still({ generated: leader(1e9) }));
    b.say({
      t: "state",
      state: { ...b.mixer.state, program: "video", preview: "bars" },
    });
    b.heard.length = 0;
    const before = refreshed;
    b.say({ t: "restored" });
    expect(refreshed).toBe(before + 1);
    expect(b.heard.map((m) => (m.t === "generate" ? m.id : m.t))).toEqual([
      "bars",
      "ready",
    ]);
    b.mixer.close();
    b.say({ t: "restored" });
    expect(refreshed).toBe(before + 1);
  });
});
