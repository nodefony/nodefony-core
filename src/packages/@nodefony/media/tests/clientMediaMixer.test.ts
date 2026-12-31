/**
 * Le cœur du mélangeur d'images (`media/web/mixer`, `core.ts`) : quand il fait
 * une image de sortie, et ce qu'il dessine — sans navigateur : horloge,
 * minuteur et rendu factices. Le rendu WebGL lui-même est éprouvé au banc
 * (Chrome, Safari).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMixerCore, FUTURE_MS } from "../src/web/mixer/core";
import type {
  ICoreImage,
  IMixerCoreHost,
  IMixerCoreOptions,
} from "../src/web/mixer/core";
import { fitRect, placeLayer } from "../src/web/mixer/place";
import {
  cornerLayer,
  gridLayers,
  layoutLayers,
} from "../src/switcher";
import type { ILayer } from "../src/switcher";
import type { IDraw } from "../src/web/mixer/gl";
import { createOutlets } from "../src/web/mixer/outlets";
import {
  PIPE_IN_FLIGHT,
  pipeReceiver,
  pipeSender,
} from "../src/web/engine/frames";
import { fromTrack, fromVideo } from "../src/web/mixer/sources";
import type {
  IArmedEnd,
  ISwitcherState,
  ITake,
} from "../src/switcher";

class FakeImage implements ICoreImage {
  closed = false;
  constructor(
    readonly name: string,
    readonly displayWidth = 1920,
    readonly displayHeight = 1080,
  ) {}
  close(): void {
    if (this.closed) throw new Error(`${this.name} fermée deux fois`);
    this.closed = true;
  }
}

/** Une horloge et un minuteur à la main, un rendu qui note tout. */
function bench(
  options: IMixerCoreOptions = {},
  jitter: () => number = () => 0,
  /** Un canvas de la page montre l'antenne (chaque sortie dessinée). */
  shown = true,
) {
  let now = 0;
  let timers: { at: number; fn: () => void; live: boolean; id: number }[] = [];
  let ids = 0;
  const uploads: string[] = [];
  const draws: IDraw[] = [];
  const outputs: number[] = [];
  const forgotten: string[] = [];
  /** Les sorties en passage direct : le nom de l'image reprise. */
  const direct: string[] = [];
  /** Les défauts dits par le cœur : `id:défaut@instant`. */
  const faults: string[] = [];
  /** Les cases comblées (la dernière image répétée). */
  const repeats: number[] = [];
  let wanted = false;
  const takes: ITake[] = [];
  const ends: IArmedEnd[] = [];
  /** Les états annoncés à la page. */
  const states: ISwitcherState[] = [];
  const host: IMixerCoreHost<FakeImage> = {
    get wanted() {
      return wanted;
    },
    renderer: {
      width: 1920,
      height: 1080,
      shown,
      upload: (id, image) => uploads.push(`${id}:${image.name}`),
      forget: (id) => forgotten.push(id),
      define: (kind, blend) =>
        blend.includes("blend") ? null : `refusé : ${kind}`,
      // Le cœur réutilise l'objet du dessin : on en garde une copie.
      draw: (d) => draws.push({ ...d }),
    },
    now: () => now,
    later(fn, ms) {
      const t = { at: now + ms + jitter(), fn, live: true, id: ++ids };
      timers.push(t);
      return t.id;
    },
    cancel(handle) {
      for (const t of timers) if (t.id === handle) t.live = false;
    },
    output(at, image, repeat) {
      outputs.push(at);
      if (repeat === true) repeats.push(at);
      if (image !== null) {
        // Reprise sur-le-champ : encore ouverte, le cœur la ferme ensuite.
        expect(image.closed).toBe(false);
        direct.push(image.name);
      }
    },
    state: (s) => {
      states.push(s);
    },
    take: (t) => takes.push(t),
    armed: (e) => ends.push(e),
    fault: (id, f) => faults.push(`${id}:${String(f)}@${String(now)}`),
  };
  const core = createMixerCore(host, options);
  /** Avance l'horloge jusqu'à `to` (ms), en jouant les minuteurs échus dans l'ordre. */
  const advance = (to: number): void => {
    for (;;) {
      const due = timers
        .filter((t) => t.live && t.at <= to)
        .toSorted((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      due.live = false;
      now = Math.max(now, due.at);
      due.fn();
    }
    timers = timers.filter((t) => t.live);
    now = to;
  };
  return {
    core,
    advance,
    uploads,
    draws,
    outputs,
    forgotten,
    direct,
    faults,
    repeats,
    /** Les prises d'antenne, la fin des gestes armés. */
    takes,
    ends,
    states,
    /** Quelqu'un lit la sortie (l'enregistreur). */
    want: (on: boolean) => {
      wanted = on;
    },
    at: () => now,
  };
}

describe("mélangeur — le passage direct", () => {
  it("une source seule à l'antenne, à la taille de la sortie : sa propre image EST la sortie — ni envoi au GPU, ni dessin ; chaque image vue, fermée à l'arrivée de la suivante", () => {
    const b = bench({}, () => 0, false);
    b.core.add("tv");
    b.advance(1);
    b.outputs.length = 0;
    b.draws.length = 0;
    const images: FakeImage[] = [];
    for (let i = 1; i <= 5; i++) {
      b.advance(i * 40 - 1);
      const img = new FakeImage(`f${i}`);
      images.push(img);
      b.core.frame("tv", img, i * 40);
    }
    expect(b.outputs).toEqual([40, 80, 120, 160, 200]);
    expect(b.direct).toEqual(["f1", "f2", "f3", "f4", "f5"]);
    expect(b.draws).toEqual([]);
    expect(b.uploads).toEqual([]);
    expect(images.slice(0, 4).every((f) => f.closed)).toBe(true);
    // La dernière est gardée (sa texture servira à une transition).
    expect(images[4]?.closed).toBe(false);
    expect(b.core.stats.direct).toBe(5);
    expect(b.core.stats.unseen).toBe(0);
    b.core.stop();
    expect(images[4]?.closed).toBe(true);
  });

  it("une source d'une AUTRE taille (1280 × 720 dans 1920 × 1080) : dessinée, mise au cadre", () => {
    const b = bench({}, () => 0, false);
    b.core.add("cam");
    b.advance(39);
    b.core.frame("cam", new FakeImage("c1", 1280, 720), 40);
    expect(b.direct).toEqual([]);
    expect(b.draws.at(-1)).toMatchObject({ a: "cam", b: null });
  });

  it("une transition part de l'image gardée : envoyée au GPU au premier dessin, puis plus de passage direct jusqu'à la fin", () => {
    const b = bench({ durationS: 0.2 }, () => 0, false);
    b.core.add("tv");
    b.core.add("cam");
    b.advance(39);
    b.core.frame("tv", new FakeImage("t1"), 40);
    expect(b.direct).toEqual(["t1"]);
    expect(b.uploads).toEqual([]);
    b.core.gesture({ g: "auto" });
    b.core.frame("cam", new FakeImage("c1"), 41);
    b.advance(80);
    expect(b.uploads).toContain("tv:t1");
    expect(b.draws.at(-1)).toMatchObject({ a: "tv", b: "cam" });
    const during = b.direct.length;
    b.advance(200);
    expect(b.direct.length).toBe(during);
    // Au bout : la nouvelle source seule, son image suivante passe directe.
    b.advance(279);
    b.core.frame("cam", new FakeImage("c9"), 280);
    expect(b.direct.at(-1)).toBe("c9");
  });

  it("un canvas de la page montre l'antenne : passage direct ET dessin (le moniteur), l'image envoyée au GPU après avoir été reprise", () => {
    const b = bench();
    b.core.add("tv");
    b.advance(39);
    b.core.frame("tv", new FakeImage("t1"), 40);
    expect(b.direct).toEqual(["t1"]);
    expect(b.uploads.at(-1)).toBe("tv:t1");
    expect(b.draws.at(-1)).toMatchObject({ a: "tv" });
  });

  it("au fondu au noir : dessiné (le noir n'est pas dans la source)", () => {
    const b = bench({ durationS: 1 }, () => 0, false);
    b.core.add("tv");
    b.advance(39);
    b.core.frame("tv", new FakeImage("t1"), 40);
    b.core.gesture({ g: "ftb" });
    b.advance(120);
    expect(b.draws.at(-1)?.black).toBeGreaterThan(0);
    expect(b.direct).toEqual(["t1"]);
  });
});

describe("mélangeur — le cœur", () => {
  it("la source à l'antenne mène : une sortie par image nouvelle, datée de l'instant où elle a été vue", () => {
    const b = bench();
    b.core.add("tv");
    b.outputs.length = 0;
    for (let i = 1; i <= 10; i++) {
      // L'image arrive à son instant, avant le tic du même instant.
      b.advance(i * 40 - 1);
      b.core.frame("tv", new FakeImage(`f${i}`), i * 40);
    }
    expect(b.outputs).toEqual([40, 80, 120, 160, 200, 240, 280, 320, 360, 400]);
    expect(b.uploads.at(-1)).toBe("tv:f10");
    expect(b.draws.at(-1)).toMatchObject({
      a: "tv",
      b: null,
      position: 0,
      black: 0,
    });
  });

  it("une source à 60 images/s donne une sortie à la cadence (25 i/s), images en trop fermées", () => {
    const b = bench();
    b.core.add("screen");
    b.outputs.length = 0;
    const images: FakeImage[] = [];
    for (let i = 1; i <= 60; i++) {
      const at = (i * 1000) / 60;
      b.advance(at);
      const img = new FakeImage(`s${i}`);
      images.push(img);
      b.core.frame("screen", img, at);
    }
    expect(b.outputs.length).toBeGreaterThanOrEqual(24);
    expect(b.outputs.length).toBeLessThanOrEqual(26);
    const gaps = b.outputs.slice(1).map((x, i) => x - (b.outputs[i] ?? 0));
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(30);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(51);
    // Toutes fermées, sauf la dernière gardée pour le prochain dessin.
    expect(images.filter((x) => !x.closed).length).toBeLessThanOrEqual(1);
  });

  it("une source à 30 images/s (un canvas sur un écran à 30 Hz) sort à 25 i/s : une image sur six passée", () => {
    const b = bench();
    b.core.add("board");
    b.outputs.length = 0;
    for (let i = 1; i <= 90; i++) {
      const at = (i * 1000) / 30;
      b.advance(at);
      b.core.frame("board", new FakeImage(`b${i}`), at);
    }
    expect(b.outputs.length).toBeGreaterThanOrEqual(74);
    expect(b.outputs.length).toBeLessThanOrEqual(76);
  });

  it("une source à 25 i/s qui tremble (± 6 ms) : une sortie par image, ni doublée ni sautée", () => {
    const b = bench();
    b.core.add("tv");
    // La première image avant le premier tic : la source mène dès le départ.
    b.core.frame("tv", new FakeImage("t0"), 0);
    b.outputs.length = 0;
    const jitter = [0, 6, -5, 3, -6, 5, -2, 6, -6, 1];
    for (let i = 1; i <= 100; i++) {
      const at = i * 40 + (jitter[i % jitter.length] ?? 0);
      b.advance(at - 1);
      b.core.frame("tv", new FakeImage(`t${i}`), at);
    }
    expect(b.outputs.length).toBe(100);
  });

  it("l'image d'une source ni à l'antenne ni PRÊTE garde sa texture fraîche : envoyée au GPU, fermée, sans dessin ni sortie", () => {
    const b = bench();
    b.core.add("tv");
    b.core.add("cam");
    b.core.add("file");
    b.advance(100);
    const draws = b.draws.length;
    const outputs = b.outputs.length;
    const img = new FakeImage("x");
    b.core.frame("file", img, 100);
    expect(img.closed).toBe(true);
    expect(b.uploads).toContain("file:x");
    expect(b.draws.length).toBe(draws);
    expect(b.outputs.length).toBe(outputs);
    expect(b.core.stats.warmed).toBe(1);
    // Un CUT direct vers elle : le dessin attend son image FRAÎCHE (sa
    // texture date peut-être d'une seconde), qui arrive.
    b.core.gesture({ g: "cutTo", id: "file" });
    b.advance(139);
    expect(b.draws.at(-1)).toMatchObject({ a: "tv" });
    b.core.frame("file", new FakeImage("fresh"), 139);
    expect(b.uploads.at(-1)).toBe("file:fresh");
    expect(b.draws.at(-1)).toMatchObject({ a: "file", b: null });
  });

  it("la PRÊTE hors transition n'est pas dans l'image : sa texture rafraîchie, fermée, aucune sortie", () => {
    const b = bench();
    b.core.add("tv");
    b.core.add("cam");
    b.advance(1000);
    b.outputs.length = 0;
    const cam = new FakeImage("c1");
    b.core.frame("cam", cam, 1000);
    b.advance(1200);
    expect(b.outputs).toEqual([]);
    expect(cam.closed).toBe(true);
    expect(b.uploads.at(-1)).toBe("cam:c1");
  });

  it("une coupe vers une source figée (aucune image fraîche) est dessinée au plus tard 2,5 périodes après", () => {
    const b = bench();
    b.core.add("tv");
    b.core.add("cam");
    b.core.frame("cam", new FakeImage("c0"), 0);
    b.advance(1000);
    b.core.gesture({ g: "cut" });
    b.advance(1061);
    expect(b.draws.at(-1)).not.toMatchObject({ a: "cam" });
    b.advance(1121);
    expect(b.draws.at(-1)).toMatchObject({ a: "cam", b: null });
  });

  it("AUTO : l'horloge du mélangeur mène, une sortie par période, l'avancement monte, puis l'échange", () => {
    const b = bench({ durationS: 0.4 });
    b.core.add("tv");
    b.core.add("cam");
    b.advance(1000);
    b.outputs.length = 0;
    b.draws.length = 0;
    expect(b.core.gesture({ g: "auto" })).toBe(true);
    // La source à l'antenne continue de donner ses images : elle ne mène plus.
    for (let t = 1000; t <= 1500; t += 40) {
      b.advance(t + 1);
      b.core.frame("tv", new FakeImage(`t${t}`), t);
      b.core.frame("cam", new FakeImage(`c${t}`), t);
    }
    const mid = b.draws.filter((d) => d.b === "cam");
    expect(mid.length).toBeGreaterThanOrEqual(8);
    const positions = mid.map((d) => d.position);
    expect(positions).toEqual(positions.toSorted((x, y) => x - y));
    expect(b.core.state.program).toBe("cam");
    expect(b.core.state.preview).toBe("tv");
    expect(b.draws.at(-1)).toMatchObject({ a: "cam", b: null, position: 0 });
    // Les sorties ne reculent jamais, ni ne se serrent : une par case de la grille.
    const gaps = b.outputs.slice(1).map((x, i) => x - (b.outputs[i] ?? 0));
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(20);
  });

  it("AUTO quand la source menait à une autre phase que les tics (qui tremblent de ± 3 ms) : une sortie à CHAQUE tic", () => {
    let k = 0;
    const b = bench({ durationS: 1 }, () => (k++ % 2 === 0 ? 3 : -3));
    b.core.add("tv");
    b.core.add("cam");
    // La source mène, ses images à mi-chemin entre deux tics (phase 20 ms).
    for (let t = 20; t <= 1020; t += 40) {
      b.advance(t);
      b.core.frame("tv", new FakeImage(`t${t}`), t);
    }
    b.outputs.length = 0;
    b.core.gesture({ g: "auto" });
    for (let t = 1060; t <= 1980; t += 40) {
      b.advance(t);
      b.core.frame("tv", new FakeImage(`t${t}`), t);
      b.core.frame("cam", new FakeImage(`c${t}`), t);
    }
    // 1 s de transition à 25 i/s : 23 tics dans la fenêtre, aucun sauté.
    expect(b.outputs.length).toBeGreaterThanOrEqual(23);
  });

  it("le levier : l'entrante est vue au prochain tic, à la part que dit le levier", () => {
    const b = bench();
    b.core.add("tv");
    b.core.add("cam");
    b.advance(200);
    b.core.gesture({ g: "lever", lever: 0.25 });
    b.advance(241);
    expect(b.draws.at(-1)).toMatchObject({ a: "tv", b: "cam", position: 0.25 });
  });

  it("une source qui ne donne plus d'image : l'horloge prend le relais pour un geste, puis plus rien tant que rien ne bouge", () => {
    const b = bench();
    b.core.add("tv");
    b.core.add("board"); // un canvas immobile : aucune image après la première
    b.core.frame("board", new FakeImage("b0"), 0);
    b.advance(500);
    b.core.gesture({ g: "cut" });
    b.outputs.length = 0;
    b.advance(600);
    expect(b.outputs.length).toBe(1);
    expect(b.draws.at(-1)).toMatchObject({ a: "board", b: null });
    b.advance(2000);
    expect(b.outputs.length).toBe(1);
  });

  it("le fondu au noir : mené par l'horloge jusqu'au noir, puis plus d'image", () => {
    const b = bench({ durationS: 0.2 });
    b.core.add("tv");
    b.advance(100);
    b.core.gesture({ g: "ftb" });
    for (let t = 100; t <= 600; t += 40) {
      b.advance(t + 1);
      b.core.frame("tv", new FakeImage(`t${t}`), t);
    }
    const blacks = b.draws.map((d) => d.black);
    expect(blacks.at(-1)).toBe(1);
    expect(blacks.filter((x) => x > 0 && x < 1).length).toBeGreaterThanOrEqual(
      3,
    );
    // Au noir, la source n'est plus dessinée image par image.
    const n = b.outputs.length;
    for (let t = 640; t <= 1000; t += 40) {
      b.advance(t + 1);
      b.core.frame("tv", new FakeImage(`t${t}`), t);
    }
    expect(b.outputs.length).toBe(n);
  });

  it("les minuteurs ne viennent plus (un fil occupé par ses messages) : le fondu et l'AUTO avancent avec les images", () => {
    let starved = false;
    const b = bench({ durationS: 0.4 }, () => (starved ? Infinity : 0));
    b.core.add("tv");
    b.core.add("cam");
    b.advance(1);
    starved = true;
    /** Une image par source toutes les 40 ms, jusqu'à `to`. */
    const feed = (to: number): void => {
      while (b.at() + 40 <= to) {
        b.advance(b.at() + 40);
        b.core.frame("tv", new FakeImage("t"), b.at());
        b.core.frame("cam", new FakeImage("c"), b.at());
      }
    };
    feed(200);
    b.core.gesture({ g: "ftb" });
    feed(440);
    expect(b.draws.at(-1)?.black).toBeGreaterThan(0.3);
    feed(800);
    expect(b.core.state.black).toBe(1);
    b.core.gesture({ g: "ftb" });
    feed(1400);
    expect(b.core.state.black).toBe(0);
    b.core.gesture({ g: "auto" });
    feed(2000);
    expect(b.core.state.program).toBe("cam");
    b.core.stop();
  });

  it("retirer une source : son image gardée est fermée, sa texture oubliée, le noir à l'antenne", () => {
    const b = bench();
    b.core.add("tv");
    b.advance(10);
    const img = new FakeImage("t");
    b.core.frame("tv", img, 0);
    const kept = new FakeImage("t2");
    b.advance(15);
    b.core.frame("tv", kept, 15); // dans la même case que la précédente : gardée
    expect(kept.closed).toBe(false);
    b.core.remove("tv");
    expect(kept.closed).toBe(true);
    expect(b.forgotten).toEqual(["tv"]);
    expect(b.core.state.program).toBeNull();
    b.advance(100);
    expect(b.draws.at(-1)).toMatchObject({ a: null, b: null });
  });

  it("arrêté : plus de tic, les images gardées fermées, une image qui arrive fermée", () => {
    const b = bench();
    b.core.add("tv");
    b.core.add("cam");
    b.advance(50);
    const cam = new FakeImage("c");
    b.core.frame("cam", cam, 50);
    b.core.stop();
    expect(cam.closed).toBe(true);
    const late = new FakeImage("late");
    b.core.frame("tv", late, 60);
    expect(late.closed).toBe(true);
    const n = b.draws.length;
    b.advance(1000);
    expect(b.draws.length).toBe(n);
  });

  it("une cadence invalide est refusée", () => {
    expect(() => bench({ rate: 0 })).toThrow(RangeError);
  });
});

describe("mélangeur — une transition à soi", () => {
  const spec = {
    glsl: "vec3 blend(vec3 a, vec3 b, vec2 uv, float p) { return mix(a, b, p); }",
    shares: [
      [0, 1, 0],
      [0.5, 1, 0.25],
      [1, 0, 1],
    ],
  } as const;

  it("ajoutée : choisie par son nom, dessinée, et la prise la nomme", () => {
    const b = bench();
    b.core.add("tv");
    b.core.add("cam");
    expect(b.core.define("iris", spec)).toBeNull();
    b.core.gesture({ g: "transition", kind: "iris" });
    b.core.gesture({ g: "lever", lever: 0.5 });
    b.advance(40);
    expect(b.draws.at(-1)).toMatchObject({ a: "tv", b: "cam", kind: "iris" });
    b.core.gesture({ g: "lever", lever: 1 });
    expect(b.takes.at(-1)?.by).toBe("iris");
    b.core.stop();
  });

  it("refusée (GLSL, nom, parts) : la raison est rendue, rien n'est ajouté", () => {
    const b = bench();
    expect(b.core.define("iris", { ...spec, glsl: "" })).toBe("refusé : iris");
    expect(b.core.define("cut", spec)).not.toBeNull();
    expect(b.core.define("", spec)).not.toBeNull();
    expect(
      b.core.define("iris", { ...spec, shares: [[0, 1, 0]] }),
    ).not.toBeNull();
    expect(() => b.core.gesture({ g: "transition", kind: "iris" })).toThrow(
      RangeError,
    );
    expect(b.core.state.transition).toBe("mix");
    b.core.stop();
  });
});

describe("mélangeur — les calques", () => {
  const cam = cornerLayer("cam", "br", 0.3);

  it("plus de passage direct tant qu'elle est là ; retirée : il reprend, et l'image gardée est rendue", () => {
    const b = bench({}, () => 0, false);
    b.core.add("tv");
    b.core.add("cam");
    b.advance(39);
    b.core.frame("tv", new FakeImage("t1"), 40);
    expect(b.direct).toEqual(["t1"]);
    b.core.gesture({ g: "layers", layers: [cam] });
    const c1 = new FakeImage("c1", 1280, 720);
    b.core.frame("cam", c1, 60);
    b.advance(80);
    b.core.frame("tv", new FakeImage("t2"), 80);
    expect(b.direct).toEqual(["t1"]);
    expect(b.draws.at(-1)).toMatchObject({
      a: "tv",
      b: null,
      layers: [cam],
    });
    expect(b.uploads).toContain("cam:c1");
    expect(c1.closed).toBe(true);
    const c2 = new FakeImage("c2", 1280, 720);
    b.core.frame("cam", c2, 100);
    expect(c2.closed).toBe(false);
    b.core.gesture({ g: "layers", layers: [] });
    expect(c2.closed).toBe(true);
    b.advance(120);
    b.core.frame("tv", new FakeImage("t3"), 120);
    expect(b.direct).toEqual(["t1", "t3"]);
    b.core.stop();
  });

  it("passage direct sans écran : l'antenne quittée — son image gardée est rendue dès que sa texture est plus fraîche qu'elle — avant, elle tient pour une transition de retour", () => {
    const b = bench({}, () => 0, false);
    b.core.add("tv");
    b.core.add("cam");
    b.advance(39);
    const t1 = new FakeImage("t1");
    b.core.frame("tv", t1, 40);
    expect(b.direct).toEqual(["t1"]);
    b.core.gesture({ g: "cut" });
    b.advance(79);
    b.core.frame("cam", new FakeImage("c1"), 80);
    // Jamais dessinée : sans elle, un AUTO de retour partirait du noir.
    expect(t1.closed).toBe(false);
    expect(b.uploads).toEqual([]);
    // L'image par seconde d'une source hors de l'image : sa texture, fraîche.
    const t2 = new FakeImage("t2");
    b.core.frame("tv", t2, 1000);
    expect(b.uploads).toEqual(["tv:t2"]);
    expect(t2.closed).toBe(true);
    expect(t1.closed).toBe(true);
    b.core.stop();
  });

  it("deux sources à 25 i/s, dont l'incrustée décalée : 25 sorties par seconde, pas 50", () => {
    const b = bench({}, () => 0, false);
    b.core.add("tv");
    b.core.add("cam");
    b.core.gesture({ g: "layers", layers: [cam] });
    for (let i = 1; i <= 25; i++) {
      b.advance(i * 40);
      b.core.frame("tv", new FakeImage(`t${i}`), i * 40);
      b.advance(i * 40 + 17);
      b.core.frame("cam", new FakeImage(`c${i}`), i * 40 + 17);
    }
    expect(b.outputs.filter((t) => t >= 40 && t < 1040).length).toBe(25);
    b.core.stop();
  });

  /** La place d'un calque dans une sortie 1080p, et le rectangle de son image. */
  const placed = (l: ILayer, w: number, h: number) => {
    const px: [number, number, number, number] = [0, 0, 0, 0];
    const r = new Float32Array(4);
    placeLayer(l, w, h, 1920, 1080, px, r);
    return { px, r: [...r].map((v) => Math.round(v * 1000) / 1000) };
  };

  it("dans un coin, à ses proportions, entière — une image debout aussi", () => {
    // Origine en bas à gauche ; marge de 4 % : 76,8 et 43,2 px, au bord pair.
    expect(placed(cam, 1280, 720)).toEqual({
      px: [1268, 44, 576, 324],
      r: [-0, -0, 1, 1],
    });
    expect(placed(cornerLayer("cam", "tl", 0.3), 1280, 720).px).toEqual([
      76, 712, 576, 324,
    ]);
    const [x, y, w, h] = placed(cornerLayer("cam", "tr", 0.3), 1080, 1920).px;
    // 182,25 px : chaque bord au point pair le plus proche.
    expect([w, h]).toEqual([184, 324]);
    expect([x + w + 76, y + h + 44]).toEqual([1920, 1080]);
    // Plein cadre : jamais hors de la sortie.
    expect(placed(cornerLayer("cam", "br", 1), 16, 9).px).toEqual([
      0, 0, 1920, 1080,
    ]);
  });

  it("une image coupée (`crop`, `cover`) : sa place entière, et la bonne part de l'image", () => {
    const full = { x: 0, y: 0, w: 1, h: 1 };
    const layer = { id: "a", source: "cam", rect: full, opacity: 1 };
    // La moitié droite du bas : l'image entière déborde à gauche et en haut.
    const part = { ...layer, crop: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 } };
    expect(placed(part, 1920, 1080)).toEqual({
      px: [0, 0, 1920, 1080],
      r: [-1, -1, 1, 1],
    });
    // Une image 4:3 qui remplit du 16:9 : coupée en haut et en bas, autant.
    const wide = placed({ ...layer, fit: "cover" }, 1440, 1080);
    expect(wide.px).toEqual([0, 0, 1920, 1080]);
    expect(wide.r).toEqual([-0, -0.167, 1, 1.167]);
    // Calée en haut : seul le bas est coupé.
    expect(
      placed({ ...layer, fit: "cover", align: { x: 0.5, y: 0 } }, 1440, 1080).r,
    ).toEqual([-0, -0, 1, 1.333]);
  });

  it("deux cases voisines d'une grille se touchent, sans trou ni chevauchement", () => {
    const px = gridLayers(
      ["a", "b", "c", "d", "e", "f", "g", "h", "i"],
      "cover",
    )
      .slice(1)
      .map((l) => placed(l, 641, 359).px);
    px.forEach(([x, y, w], i) => {
      if (i % 3 < 2) expect(px.at(i + 1)?.[0]).toBe(x + w);
      const below = i < 6 ? px.at(i + 3) : undefined;
      if (below !== undefined) expect(below[1] + below[3]).toBe(y);
    });
  });

  it("chaque bord tombe sur un point PAIR (4:2:0), à la taille réelle de la sortie, dans toutes les dispositions ; deux cases voisines se touchent sans espace", () => {
    const px: [number, number, number, number] = [0, 0, 0, 0];
    const r = new Float32Array(4);
    const kinds = ["side", "grid", "main", "corner"] as const;
    for (const [W, H] of [
      [1920, 1080],
      [1280, 720],
      [854, 480],
      [426, 240],
    ] as const)
      for (const kind of kinds)
        for (const n of [2, 3, 4])
          for (const margin of [0, 0.035, 0.05])
            for (const gap of [0, 0.01])
              for (const l of layoutLayers(
                kind,
                ["a", "b", "c", "d"].slice(0, n),
                { margin, gap, fit: "cover" },
              )) {
                placeLayer(l, 641, 359, W, H, px, r);
                expect(px.every((v) => v % 2 === 0)).toBe(true);
                expect(px[0] + px[2]).toBeLessThanOrEqual(W);
                expect(px[1] + px[3]).toBeLessThanOrEqual(H);
              }
    const at = (l: ILayer, W: number, H: number) => {
      placeLayer(l, 1, 1, W, H, px, r);
      return [...px];
    };
    for (const W of [1920, 1278, 854, 426]) {
      const [, a, b] = layoutLayers("side", ["a", "b"], { fit: "cover" });
      if (a === undefined || b === undefined) throw new Error("deux cases");
      const [ax = 0, , aw = 0] = at(a, W, 240);
      expect(at(b, W, 240)[0]).toBe(ax + aw);
    }
  });

  it("la même source sur deux calques, une autre invisible : une image envoyée une fois, l'invisible au repos", () => {
    const b = bench({}, () => 0, false);
    for (const id of ["tv", "cam", "film"]) b.core.add(id);
    const film: ILayer = { ...cam, id: "z", source: "film", opacity: 0 };
    b.core.gesture({ g: "layers", layers: [cam, { ...cam, id: "b" }, film] });
    b.core.frame("cam", new FakeImage("c1"), 10);
    b.core.frame("film", new FakeImage("f1"), 10);
    // Hors de l'image : sa texture est entretenue dès l'arrivée.
    expect(b.uploads).toEqual(["film:f1"]);
    b.advance(40);
    expect(b.uploads.filter((u) => u === "cam:c1")).toHaveLength(1);
    b.core.stop();
  });
});

describe("mélangeur — les compositions", () => {
  /** Quatre sources, et une composition des deux premières de `ids`. */
  const rig = (shown = false) => {
    const b = bench({ durationS: 0.2 }, () => 0, shown);
    for (const id of ["tv", "cam", "film", "guest"]) b.core.add(id);
    const compose = (id: string, ids: readonly string[]) =>
      b.core.gesture({ g: "compose", id, layers: layoutLayers("side", ids) });
    const images: FakeImage[] = [];
    /** Une image de chaque source à `at`. */
    const feed = (at: number, ids = ["tv", "cam", "film", "guest"]) => {
      b.advance(at);
      for (const id of ids) {
        const f = new FakeImage(`${id}${at}`);
        images.push(f);
        b.core.frame(id, f, at);
      }
    };
    return { ...b, compose, feed, images };
  };
  const sourcesOf = (layers: readonly ILayer[] | undefined) =>
    (layers ?? []).flatMap((l) => (l.source === null ? [] : [l.source]));

  it("mise à l'antenne d'une coupe : la première image attend une image FRAÎCHE de chacune de ses sources ; aucune case perdue", () => {
    const b = rig();
    b.want(true);
    for (let t = 40; t <= 200; t += 40) b.feed(t);
    b.advance(210);
    expect(b.compose("duo", ["cam", "film"])).toBe(true);
    b.core.gesture({ g: "cutTo", id: "duo" });
    const cutAt = b.draws.length;
    b.feed(240, ["cam"]);
    b.advance(279);
    // `film` manque encore : la composition n'est pas dessinée.
    expect(b.draws.slice(cutAt).some((d) => d.a === "duo")).toBe(false);
    b.feed(280, ["film", "cam"]);
    b.advance(320);
    const last = b.draws.at(-1);
    expect(last).toMatchObject({ a: "duo", b: null, position: 0 });
    expect(sourcesOf(last?.sceneA)).toEqual(["cam", "film"]);
    expect(b.uploads).toContain("cam:cam280");
    for (let t = 320; t <= 1000; t += 40) b.feed(t);
    const gaps = b.outputs.slice(1).map((x, i) => x - (b.outputs[i] ?? 0));
    expect(Math.max(...gaps)).toBeLessThanOrEqual(60);
    b.core.stop();
    expect(b.images.every((f) => f.closed)).toBe(true);
  });

  it("une source en panne dans la composition ne retient pas l'antenne plus de 2,5 cases", () => {
    const b = rig();
    b.want(true);
    b.feed(40);
    b.compose("duo", ["cam", "film"]);
    b.core.gesture({ g: "cutTo", id: "duo" });
    for (let t = 80; t <= 240; t += 40) b.feed(t, ["cam"]);
    expect(b.draws.at(-1)?.a).toBe("duo");
    b.core.stop();
  });

  it("d'une composition à une autre par une transition : les deux listes de calques à chaque dessin, une image par case, puis la seconde seule", () => {
    const b = rig();
    b.want(true);
    b.compose("a", ["tv", "cam"]);
    b.compose("b", ["film", "guest"]);
    b.core.gesture({ g: "cutTo", id: "a" });
    for (let t = 40; t <= 400; t += 40) b.feed(t);
    b.core.gesture({ g: "preview", id: "b" });
    b.draws.length = b.outputs.length = 0;
    b.core.gesture({ g: "auto" });
    for (let t = 440; t <= 800; t += 40) b.feed(t);
    const mixed = b.draws.filter((d) => d.b !== null);
    expect(mixed.length).toBeGreaterThanOrEqual(4);
    for (const d of mixed) {
      expect(sourcesOf(d.sceneA)).toEqual(["tv", "cam"]);
      expect(sourcesOf(d.sceneB)).toEqual(["film", "guest"]);
      expect(d.black).toBe(0);
    }
    expect(b.draws.at(-1)).toMatchObject({ a: "b", b: null });
    const gaps = b.outputs.slice(1).map((x, i) => x - (b.outputs[i] ?? 0));
    expect(Math.max(...gaps)).toBeLessThanOrEqual(60);
    b.core.stop();
    expect(b.images.every((f) => f.closed)).toBe(true);
  });

  it("l'écran PRÊT montre la composition : ses calques, redessiné une fois par tic, jamais une fois par source", () => {
    const b = rig();
    const shows: { id: string | null; ids: string[] }[] = [];
    const uploads: string[] = [];
    b.core.preview({
      upload: (id) => uploads.push(id),
      show: (id, scene) => shows.push({ id, ids: sourcesOf(scene) }),
      forget: () => undefined,
    });
    b.compose("quad", ["cam", "film", "guest"]);
    b.core.gesture({ g: "preview", id: "quad" });
    expect(shows.at(-1)).toEqual({
      id: "quad",
      ids: ["cam", "film", "guest"],
    });
    shows.length = uploads.length = 0;
    for (let t = 40; t <= 1000; t += 40) b.feed(t);
    expect(uploads.length).toBe(75);
    expect(shows.length).toBeGreaterThanOrEqual(24);
    expect(shows.length).toBeLessThanOrEqual(26);
    b.core.stop();
    expect(b.images.every((f) => f.closed)).toBe(true);
  });

  it("refusée : le nom d'une source, une source inconnue ; une source retirée laisse sa case vide", () => {
    const b = rig();
    expect(b.compose("tv", ["cam", "film"])).toBe(false);
    expect(b.compose("duo", ["cam", "nobody"])).toBe(false);
    expect(b.compose("duo", ["cam", "film"])).toBe(true);
    b.core.gesture({ g: "cutTo", id: "duo" });
    b.feed(40);
    b.core.remove("film");
    b.feed(80, ["cam"]);
    b.advance(200);
    expect(sourcesOf(b.draws.at(-1)?.sceneA)).toEqual(["cam"]);
    b.core.stop();
  });
});

describe("mélangeur — l'image posée entière dans la sortie", () => {
  it("16:9 dans 16:9 : pleine", () => {
    expect(fitRect(1920, 1080, 1920, 1080)).toEqual([0, 0, 1, 1]);
  });
  it("4:3 dans 16:9 : bandes à gauche et à droite", () => {
    const [x0, y0, x1, y1] = fitRect(1440, 1080, 1920, 1080);
    expect([y0, y1]).toEqual([0, 1]);
    expect(x0).toBeCloseTo(0.125, 6);
    expect(x1).toBeCloseTo(0.875, 6);
  });
  it("anamorphosée (affichée 1920 × 1080) : pleine — c'est la taille AFFICHÉE qui compte", () => {
    expect(fitRect(1920, 1080, 1920, 1080)).toEqual([0, 0, 1, 1]);
  });
  it("portrait (téléphone) : bandes sur les côtés", () => {
    const [x0, , x1] = fitRect(1080, 1920, 1920, 1080);
    expect(x1 - x0).toBeCloseTo((1080 / 1920) * (1080 / 1920), 6);
  });
  it("21:9 dans 16:9 : bandes en haut et en bas", () => {
    const [x0, y0, x1, y1] = fitRect(2560, 1080, 1920, 1080);
    expect([x0, x1]).toEqual([0, 1]);
    expect(y1 - y0).toBeCloseTo(1920 / 1080 / (2560 / 1080), 6);
  });
  it("une taille inconnue : pleine (rien à diviser par zéro)", () => {
    expect(fitRect(0, 0, 1920, 1080)).toEqual([0, 0, 1, 1]);
  });
});

/** Un objet factice tenu pour le type du navigateur qu'il imite. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- le type visé est le seul sens de l'appel
const as = <T>(fake: object): T => fake as unknown as T;

/** Une image partagée : ses copies (`clone`) et leurs fermetures sont comptées. */
class FakeFrame {
  closed = false;
  clones = 0;
  constructor(
    readonly name: string,
    readonly origin: FakeFrame | null = null,
  ) {}
  clone(): FakeFrame {
    (this.origin ?? this).clones++;
    return new FakeFrame(`${this.name}'`, this.origin ?? this);
  }
  close(): void {
    if (this.closed) throw new Error(`${this.name} fermée deux fois`);
    this.closed = true;
  }
}

type Listener = (e: { data: unknown }) => void;
interface IFakePort {
  readonly listeners: Set<Listener>;
  readonly sent: unknown[];
  closed: boolean;
}
/**
 * Deux ports reliés, comme ceux d'un `MessageChannel` : chaque message arrive
 * de l'autre côté à la tâche suivante ; un port fermé n'envoie ni ne reçoit.
 */
function channel() {
  const make = (): IFakePort => ({
    listeners: new Set(),
    sent: [],
    closed: false,
  });
  const a = make();
  const b = make();
  const link = (from: IFakePort, to: IFakePort) => ({
    postMessage(message: unknown) {
      if (from.closed) return;
      from.sent.push(message);
      setTimeout(() => {
        if (!to.closed) for (const l of to.listeners) l({ data: message });
      }, 0);
    },
    addEventListener: (_: string, l: Listener) => from.listeners.add(l),
    removeEventListener: (_: string, l: Listener) => from.listeners.delete(l),
    start() {},
    close() {
      from.closed = true;
    },
  });
  return {
    a,
    b,
    port1: as<MessagePort>(link(a, b)),
    port2: as<MessagePort>(link(b, a)),
  };
}
/**
 * Laisse passer les messages en route : chaque saut du faux port est UN tour
 * de minuteur (`setTimeout(0)`), un aller-retour (image, accusé) en fait
 * deux. Quatre tours successifs : déterministe quelle que soit la charge
 * (une attente de 5 ms tombait, sous charge, dans le même tour que le premier
 * saut : l'accusé arrivait après l'assertion).
 */
const tick = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};

describe("mélangeur — le canal direct vers un autre fil", () => {
  it("chaque image passe TRANSFÉRÉE avec sa date, l'accusé revient ; rien de sauté", async () => {
    const ch = channel();
    const sender = pipeSender(ch.port1);
    const got: string[] = [];
    pipeReceiver(ch.port2, (frame, at, dropped) => {
      got.push(`${as<FakeFrame>(frame).name}@${at}/${dropped}`);
      frame.close();
    });
    for (let i = 1; i <= 6; i++) {
      expect(sender.send(as<VideoFrame>(new FakeFrame(`f${i}`)), i * 40)).toBe(
        true,
      );
      await tick();
    }
    expect(got).toEqual([
      "f1@40/0",
      "f2@80/0",
      "f3@120/0",
      "f4@160/0",
      "f5@200/0",
      "f6@240/0",
    ]);
    // La poignée est dans la liste de transfert (WHATWG HTML §9.4.3).
    expect(sender.dropped).toBe(0);
  });

  it(`le fil d'en face en retard : au-delà de ${PIPE_IN_FLIGHT} images sans accusé, l'image est FERMÉE ici et comptée — le compte part avec la suivante`, async () => {
    const ch = channel();
    const sender = pipeSender(ch.port1);
    const frames = Array.from(
      { length: PIPE_IN_FLIGHT + 2 },
      (_, i) => new FakeFrame(`f${i}`),
    );
    const kept = frames.map((_, i) => i < PIPE_IN_FLIGHT);
    // Personne ne reçoit encore : aucun accusé.
    const sent = frames.map((f) => sender.send(as<VideoFrame>(f), 0));
    expect(sent).toEqual(kept);
    expect(frames.map((f) => !f.closed)).toEqual(kept);
    expect(sender.dropped).toBe(2);
    const counts: number[] = [];
    pipeReceiver(ch.port2, (frame, _at, dropped) => {
      counts.push(dropped);
      frame.close();
    });
    await tick();
    // Celles en route arrivent (envoyées avant les pertes : 0) ; leurs
    // accusés rouvrent le canal, la suivante dit les 2 perdues.
    expect(counts).toEqual(Array.from({ length: PIPE_IN_FLIGHT }, () => 0));
    expect(sender.send(as<VideoFrame>(new FakeFrame("f")), 0)).toBe(true);
    await tick();
    expect(counts.at(-1)).toBe(2);
  });

  it("fermé : plus rien ne part, l'image est fermée (sans compter de perte)", () => {
    const ch = channel();
    const sender = pipeSender(ch.port1);
    sender.close();
    const f = new FakeFrame("f");
    expect(sender.send(as<VideoFrame>(f), 0)).toBe(false);
    expect(f.closed).toBe(true);
    expect(sender.dropped).toBe(0);
    expect(ch.a.closed).toBe(true);
  });
});

describe("mélangeur — les sorties (la page, les canaux directs)", () => {
  const outlets = () => {
    const page: string[] = [];
    const wants: boolean[] = [];
    /** Quelqu'un veut-il les répétitions, à chaque changement. */
    const reps: boolean[] = [];
    const o = createOutlets(
      (frame, at) => {
        page.push(`${as<FakeFrame>(frame).name}@${at}`);
        frame.close();
      },
      (at) => at + 1_000_000,
      (on, repeats) => {
        wants.push(on);
        reps.push(repeats);
      },
    );
    return { o, page, wants, reps };
  };

  it("personne : l'image est fermée, et le mélangeur n'en tire plus", () => {
    const { o, page, wants } = outlets();
    const f = new FakeFrame("f");
    o.send(as<VideoFrame>(f), 40);
    expect(f.closed).toBe(true);
    expect(page).toEqual([]);
    o.setPage(true, true);
    o.setPage(false, false);
    expect(wants).toEqual([true, false]);
  });

  it("la page seule : l'image elle-même, sans copie", () => {
    const { o, page } = outlets();
    o.setPage(true, true);
    const f = new FakeFrame("f");
    o.send(as<VideoFrame>(f), 40);
    expect(page).toEqual(["f@40"]);
    expect(f.clones).toBe(0);
  });

  it("la page et deux canaux : une copie de la poignée par canal, l'original à la page ; la date des canaux sur l'époque", async () => {
    const { o, page, wants } = outlets();
    o.setPage(true, true);
    const c1 = channel();
    const c2 = channel();
    o.pipe(1, c1.port1, true);
    o.pipe(2, c2.port1, true);
    expect(wants).toEqual([true, true, true]);
    const got: string[] = [];
    for (const c of [c1, c2])
      pipeReceiver(c.port2, (frame, at) => {
        got.push(`${as<FakeFrame>(frame).name}@${at}`);
        frame.close();
      });
    const f = new FakeFrame("f");
    o.send(as<VideoFrame>(f), 40);
    await tick();
    expect(page).toEqual(["f@40"]);
    expect(f.clones).toBe(2);
    expect(got).toEqual(["f'@1000040", "f'@1000040"]);
  });

  it("un canal seul : l'original y part (aucune copie) ; débranché, ses pertes restent comptées et le mélangeur s'arrête", () => {
    const { o, wants } = outlets();
    const c = channel();
    o.pipe(1, c.port1, true);
    const frames = Array.from(
      { length: PIPE_IN_FLIGHT + 2 },
      (_, i) => new FakeFrame(`f${i}`),
    );
    for (const f of frames) o.send(as<VideoFrame>(f), 0);
    expect(frames.every((f) => f.clones === 0)).toBe(true);
    // Personne au bout : la limite en route, 2 perdues.
    expect(o.dropped).toBe(2);
    o.unpipe(1);
    expect(o.dropped).toBe(2);
    expect(wants).toEqual([true, false]);
    expect(c.a.closed).toBe(true);
  });

  it("les répétitions ne vont qu'à qui les veut : l'enregistreur (sans) ne reçoit rien, le bus (avec) les reçoit ; personne n'en veut : le cœur n'en fait pas", async () => {
    const { o, page, reps } = outlets();
    const rec = channel();
    const bus = channel();
    o.pipe(1, rec.port1, false);
    expect(reps.at(-1)).toBe(false);
    o.pipe(2, bus.port1, true);
    expect(reps.at(-1)).toBe(true);
    const got: string[] = [];
    pipeReceiver(rec.port2, (frame) => {
      got.push(`rec:${as<FakeFrame>(frame).name}`);
      frame.close();
    });
    pipeReceiver(bus.port2, (frame) => {
      got.push(`bus:${as<FakeFrame>(frame).name}`);
      frame.close();
    });
    const fresh = new FakeFrame("neuve");
    const again = new FakeFrame("répétée");
    o.send(as<VideoFrame>(fresh), 40);
    o.send(as<VideoFrame>(again), 80, true);
    await tick();
    expect(got.toSorted()).toEqual(["bus:neuve", "bus:répétée", "rec:neuve'"]);
    // La répétition n'avait qu'un destinataire : l'original, sans copie.
    expect(again.clones).toBe(0);
    expect(page).toEqual([]);
    o.unpipe(2);
    expect(reps.at(-1)).toBe(false);
    // Plus personne n'en veut : une répétition est fermée sur place.
    const none = new FakeFrame("seule");
    o.send(as<VideoFrame>(none), 120, true);
    expect(none.closed).toBe(true);
  });
});

describe("mélangeur — le secours (sources surveillées) et l'écran PRÊT", () => {
  it("une source surveillée sans image depuis 2 s est dite figée, une fois ; elle revient à sa première image", () => {
    const b = bench();
    b.core.add("tv");
    for (let i = 1; i <= 10; i++) {
      b.advance(i * 40 - 1);
      b.core.frame("tv", new FakeImage(`f${i}`), i * 40);
    }
    expect(b.faults).toEqual([]);
    b.advance(2400);
    expect(b.core.fault("tv")).toBe("stalled");
    b.advance(4000);
    expect(b.faults).toEqual([expect.stringMatching(/^tv:stalled@24\d\d$/)]);
    b.core.frame("tv", new FakeImage("back"), 4000);
    b.advance(4040);
    expect(b.core.fault("tv")).toBeNull();
    expect(b.faults.at(-1)).toMatch(/^tv:null@/);
    b.core.stop();
  });

  it("une source qui n'a JAMAIS donné d'image est en défaut (une webcam qui ne démarre pas) ; un canvas (non surveillé) jamais", () => {
    const b = bench();
    b.core.add("cam");
    b.core.add("scene", false);
    b.advance(3000);
    expect(b.core.fault("cam")).toBe("stalled");
    expect(b.core.fault("scene")).toBeNull();
    expect(b.faults.filter((f) => f.startsWith("scene"))).toEqual([]);
    b.core.stop();
  });

  it("retirée : plus surveillée, son défaut oublié", () => {
    const b = bench();
    b.core.add("cam");
    b.advance(3000);
    b.core.remove("cam");
    expect(b.core.fault("cam")).toBeNull();
    b.core.stop();
  });

  it("l'écran PRÊT montre la PRÊTE à chaque image d'elle, sans sortie ; le rendu principal n'en reçoit qu'une par seconde", () => {
    const b = bench();
    const shown: (string | null)[] = [];
    const up: string[] = [];
    b.core.add("tv");
    b.core.add("cam");
    b.core.preview({
      upload: (id, image) => up.push(`${id}:${image.name}`),
      show: (id) => shown.push(id),
      forget: () => undefined,
    });
    expect(shown).toEqual(["cam"]);
    // Le tic qui suit l'entrée des sources a dessiné (l'état a changé) : compter après lui.
    b.advance(39);
    b.uploads.length = 0;
    const outs = b.outputs.length;
    const imgs: FakeImage[] = [];
    for (let i = 1; i <= 30; i++) {
      b.advance(i * 40 - 1);
      const img = new FakeImage(`c${i}`, 1280, 720);
      imgs.push(img);
      b.core.frame("cam", img, i * 40);
    }
    expect(up).toHaveLength(30);
    expect(shown.filter((s) => s === "cam")).toHaveLength(31);
    // Une par seconde au rendu principal (40 ms, puis 1040 ms) ; aucune sortie (la TV n'envoie rien).
    expect(b.uploads).toEqual(["cam:c1", "cam:c26"]);
    // Seul le tic à 40 ms (l'entrée des sources a changé l'état) a sorti une image ; aucune ensuite.
    expect(b.outputs.slice(outs).filter((t) => t > 40)).toEqual([]);
    expect(imgs.every((f) => f.closed)).toBe(true);
    b.core.stop();
  });

  it("une autre PRÊTE : l'écran passe à elle aussitôt ; débranché, plus rien n'y va", () => {
    const b = bench();
    const shown: (string | null)[] = [];
    b.core.add("tv");
    b.core.add("cam");
    b.core.add("ecran");
    b.core.preview({
      upload: () => undefined,
      show: (id) => shown.push(id),
      forget: () => undefined,
    });
    b.core.gesture({ g: "preview", id: "ecran" });
    expect(shown).toEqual(["cam", "ecran"]);
    b.core.preview(null);
    b.core.gesture({ g: "preview", id: "cam" });
    b.advance(39);
    b.core.frame("cam", new FakeImage("c1"), 40);
    expect(shown).toEqual(["cam", "ecran"]);
    b.core.stop();
  });
});

describe("mélangeur — l'entrée d'une `<video>` (origine)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  /** Le `VideoFrame` de Safari 27.2 : « tainted » tant que le flux n'a pas d'image (mesuré le 2026-12-17). */
  const safariFrame = (tainted: boolean) =>
    class {
      constructor(el: { readyState: number }) {
        if (tainted || el.readyState < 2)
          throw new DOMException("Video element is tainted", "SecurityError");
      }
      close(): void {}
    };
  const video = (readyState: number) =>
    as<HTMLVideoElement>({
      readyState,
      videoWidth: 0,
      requestVideoFrameCallback: () => 1,
      cancelVideoFrameCallback: () => undefined,
    });

  it("un flux pas encore chargé (webcam, partage d'écran sous Safari) : accepté, l'image viendra", () => {
    vi.stubGlobal("VideoFrame", safariFrame(false));
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    const src = fromVideo(video(0), { mode: "display" });
    expect(() => {
      src.start(() => undefined);
    }).not.toThrow();
    src.stop();
  });

  it("une image d'une autre origine, chargée : refusée à l'entrée (`origin`)", () => {
    vi.stubGlobal("VideoFrame", safariFrame(true));
    const src = fromVideo(video(4), { mode: "display" });
    expect(() => {
      src.start(() => undefined);
    }).toThrow(/origin/);
  });

  it("devenue voulue (PRÊT, antenne), une source immobile donne son image MAINTENANT (`refresh`) — un écran partagé fixe n'en rappelle pas d'autre", () => {
    let made = 0;
    vi.stubGlobal(
      "VideoFrame",
      class {
        timestamp = 0;
        constructor() {
          made++;
        }
        close(): void {}
      },
    );
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    const el = as<HTMLVideoElement>({
      readyState: 4,
      videoWidth: 1920,
      videoHeight: 1080,
      requestVideoFrameCallback: () => 1,
      cancelVideoFrameCallback: () => undefined,
    });
    const src = fromVideo(el, { mode: "display" });
    const got: number[] = [];
    let want = false;
    src.start(
      (f, at) => {
        got.push(at);
        f.close();
      },
      () => want,
    );
    const checked = made; // le contrôle d'origine
    src.refresh?.();
    expect(got).toHaveLength(0); // pas voulue : pas même tirée
    expect(made).toBe(checked);
    want = true;
    src.refresh?.();
    expect(got).toHaveLength(1);
    src.stop();
    src.refresh?.();
    expect(got).toHaveLength(1); // arrêtée : plus rien
  });
});

describe("mélangeur — battu par le temps de régie (D18, étape 2b-2)", () => {
  /** Les instants des sorties menées par l'horloge (aucune source ne donne d'image). */
  const ticks = (
    b: ReturnType<typeof bench>,
    from: number,
    to: number,
  ): number[] => {
    b.outputs.length = 0;
    b.advance(to);
    return b.outputs.filter((t) => t > from);
  };

  it("sans régie : rien ne change (une période après l'autre, sur l'horloge du cœur)", () => {
    const b = bench();
    b.advance(1000);
    expect(b.core.stats).toMatchObject({ skipped: 0, held: 0 });
  });

  it("les tics tombent sur les cases de la régie, à sa phase et à sa dérive", () => {
    // Un fondu au noir de 30 s : l'horloge mène, chaque tic dessine.
    const b = bench({ durationS: 30 });
    b.core.add("a");
    b.core.gesture({ g: "ftb" }); // le fondu au noir : l'horloge mène, chaque tic dessine
    // La régie vaut 7,013 s à 0 ms, et sa carte son dérive de +100 ppm.
    b.core.clock(0, 7.013, 1.0001);
    const out = ticks(b, 0, 2000);
    // Case k (k / 25 s de régie) ↔ instant (k / 25 − 7,013) / 1,0001 s.
    for (const t of out.slice(1, 20)) {
      const k = Math.round((7.013 + (t / 1000) * 1.0001) * 25);
      expect(Math.abs(t - ((k / 25 - 7.013) / 1.0001) * 1000)).toBeLessThan(
        1e-6,
      );
    }
    expect(b.core.stats).toMatchObject({ skipped: 0, held: 0 });
  });

  it("une transition finit sur sa case : AUTO d'une seconde, la dernière image de mélange sur une case", () => {
    const b = bench({ durationS: 1 });
    b.core.add("a");
    b.core.add("b");
    b.core.clock(0, 3.017, 1);
    b.advance(100);
    b.core.gesture({ g: "auto" });
    b.draws.length = 0;
    b.advance(1500);
    const mixes = b.draws.filter((d) => d.b !== null).map((d) => d.position);
    // 25 images de mélange au plus, positions croissantes, la dernière à 1 ou presque.
    expect(mixes.length).toBeGreaterThanOrEqual(24);
    expect(mixes.length).toBeLessThanOrEqual(26);
    expect(mixes.every((p, i) => i === 0 || p > (mixes[i - 1] ?? 0))).toBe(
      true,
    );
  });

  it("un AUTO, un fondu au noir : deux états chacun (départ, fin), un dessin à chaque case entre les deux, plus rien après le noir arrivé (ADR D18, critère 7)", () => {
    const b = bench({ durationS: 1 });
    b.core.add("a");
    b.core.add("b");
    b.core.clock(0, 3.017, 1);
    b.advance(100);
    b.states.length = 0;
    b.draws.length = 0;
    b.core.gesture({ g: "auto" });
    b.advance(1500);
    expect(b.states).toHaveLength(2);
    expect(b.states.at(-1)?.program).toBe("b");
    expect(b.draws.filter((d) => d.b !== null).length).toBeGreaterThanOrEqual(
      24,
    );
    b.states.length = 0;
    b.core.gesture({ g: "ftb" });
    b.draws.length = 0;
    b.advance(2700);
    expect(b.states.map((s) => s.black)).toEqual([0, 1]);
    const blacks = b.draws.map((d) => d.black);
    expect(blacks.length).toBeGreaterThanOrEqual(24);
    expect(blacks.at(-1)).toBe(1);
    // Au noir complet, sans image nouvelle : aucun dessin.
    const drawn = b.draws.length;
    b.advance(3500);
    expect(b.draws.length).toBe(drawn);
  });

  it("le son perd 120 ms : le tic est tenu (l'image l'attend), jamais en arrière ; il gagne 120 ms : des cases sautées", () => {
    // Un fondu au noir de 30 s : l'horloge mène, chaque tic dessine.
    const b = bench({ durationS: 30 });
    b.core.add("a");
    b.core.gesture({ g: "ftb" });
    b.core.clock(0, 10, 1);
    b.advance(1000);
    // La droite recule de 120 ms (trois cases) : la prochaine case attend.
    b.core.clock(1000, 10.88, 1);
    const held = ticks(b, 1000, 1300);
    expect(held[0]).toBeGreaterThanOrEqual(1120);
    expect(b.core.stats.held).toBe(1);
    // Puis elle avance de 120 ms : trois cases sautées, une seule fois.
    b.core.clock(1300, 11.18 + 0.12, 1);
    b.advance(1600);
    // Trois cases de son gagné, quatre selon la phase de la case en attente.
    expect(b.core.stats.skipped).toBeGreaterThanOrEqual(3);
    expect(b.core.stats.skipped).toBeLessThanOrEqual(4);
  });

  it("un recul de plus d'une seconde : la grille repart au lieu de figer l'image", () => {
    // Un fondu au noir de 30 s : l'horloge mène, chaque tic dessine.
    const b = bench({ durationS: 30 });
    b.core.add("a");
    b.core.gesture({ g: "ftb" });
    b.core.clock(0, 10, 1);
    b.advance(1000);
    b.core.clock(1000, 8, 1);
    const out = ticks(b, 1000, 1200);
    expect(out.length).toBeGreaterThanOrEqual(4);
  });

  it("une nouvelle droite chaque seconde (le glissement du bruit) : ni case sautée, ni tenue", () => {
    // Un fondu au noir de 30 s : l'horloge mène, chaque tic dessine.
    const b = bench({ durationS: 30 });
    b.core.add("a");
    b.core.gesture({ g: "ftb" });
    for (let s = 0; s < 10; s++) {
      b.core.clock(s * 1000, 5 + s + (s % 2 ? 0.0004 : -0.0004), 1);
      b.advance((s + 1) * 1000);
    }
    const { skipped, held } = b.core.stats;
    expect({ skipped, held }).toEqual({ skipped: 0, held: 0 });
  });
});

describe("mélangeur — les images données d'avance (un fichier, D18)", () => {
  /** La régie vaut 10 s à 0 ms : ses cases tombent sur les multiples de 40 ms. */
  const R0 = 10;
  const regie = (ms: number): number => R0 + ms / 1000;
  /** `f` à l'antenne, `g` à côté, sans canvas (passage direct). */
  const rig = (durationS = 0.2) => {
    const b = bench({ durationS }, () => 0, false);
    b.core.add("f");
    b.core.add("g");
    b.core.clock(0, R0, 1);
    b.advance(1);
    return b;
  };

  it("gardée jusqu'à son instant, elle sort à SA date — celle du son, pas le relevé d'horloge de la page ; une source à mi-case mène sur sa grille", () => {
    const b = rig();
    b.advance(45);
    b.outputs.length = 0;
    b.direct.length = 0;
    for (let i = 1; i <= 5; i++) {
      // 80 ms d'avance ; la date de la page se trompe de 0,3 ms.
      b.advance(i * 40 - 60);
      const t = i * 40 + 20;
      b.core.frame("f", new FakeImage(`f${i}`), t + 0.3, regie(t));
      // Gardée : rien ne sort à l'arrivée.
      expect(b.direct).not.toContain(`f${i}`);
    }
    b.advance(230);
    expect(b.direct).toEqual(["f1", "f2", "f3", "f4", "f5"]);
    expect(b.outputs.map((o) => Math.round(o * 1e6) / 1e6)).toEqual([
      60, 100, 140, 180, 220,
    ]);
    expect(b.core.stats.unseen).toBe(0);
  });

  it("une demi-case juste après un tic (source calée à mi-case de la régie) : elle passe, à 5 µs près dans un sens ou l'autre", () => {
    for (const d of [-0.005, 0, 0.005]) {
      const b = rig();
      // Le tic de la case 40 dessine (rien ne mène), l'image vient 20 ms après.
      b.advance(41);
      const before = b.outputs.length;
      b.core.frame("f", new FakeImage("f1"), 60, regie(60 + d));
      b.advance(61);
      expect(b.direct).toEqual(["f1"]);
      expect(b.outputs.length).toBe(before + 1);
    }
  });

  it("pendant une transition l'horloge mène : l'image d'une case y est dessinée, même datée un demi-échantillon après elle", () => {
    const b = bench({ durationS: 0.4 });
    b.core.add("g");
    b.core.add("f");
    b.core.clock(0, R0, 1);
    b.advance(1);
    b.core.frame("g", new FakeImage("g0"), 1);
    b.core.gesture({ g: "auto" });
    for (let k = 2; k <= 8; k++) {
      b.advance(k * 40 - 79);
      b.core.frame(
        "f",
        new FakeImage(`f${k}`),
        k * 40 + 0.4,
        regie(k * 40 + 0.01),
      );
      // (la case, à une erreur d'arrondi près)
      b.advance(k * 40 - 40 + 0.001);
      if (k > 2) expect(b.uploads.at(-1)).toBe(`f:f${k - 1}`);
    }
    expect(b.core.stats.sources.f?.unseen).toBe(0);
  });

  it("l'image tenue d'un arrêt (sans instant de régie) retire ce qui était donné d'avance ; `AHEAD` images gardées au plus", () => {
    const b = rig();
    const ahead = [1, 2, 3, 4, 5].map((i) => new FakeImage(`a${i}`));
    ahead.forEach((img, i) =>
      b.core.frame("f", img, 100 + i * 40, regie(100 + i * 40)),
    );
    // La cinquième pousse la plus ancienne dehors.
    expect(ahead.map((a) => a.closed)).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
    b.advance(50);
    b.direct.length = 0;
    b.core.frame("f", new FakeImage("tenue"), 50, Number.NaN);
    expect(ahead.every((a) => a.closed)).toBe(true);
    b.advance(400);
    expect(b.direct).toEqual(["tenue"]);
    expect(b.core.stats.sources.f?.unseen).toBe(5);
  });

  it("une date redonnée remplace celles qui la suivent (un saut, un nouveau départ)", () => {
    const b = rig();
    const old = [140, 180].map((t) => new FakeImage(`o${t}`));
    old.forEach((img, i) =>
      b.core.frame("f", img, 140 + i * 40, regie(140 + i * 40)),
    );
    b.core.frame("f", new FakeImage("n140"), 140, regie(140));
    expect(old.every((o) => o.closed)).toBe(true);
    b.direct.length = 0;
    b.advance(200);
    expect(b.direct).toEqual(["n140"]);
  });

  it("sans régie, elle sort à sa date ; sans `when`, une image est vue maintenant quelle que soit sa date", () => {
    const b = bench({}, () => 0, false);
    b.core.add("f");
    b.advance(41);
    b.outputs.length = 0;
    b.core.frame("f", new FakeImage("f1"), 75, Number.NaN);
    b.advance(74);
    expect(b.direct).toEqual([]);
    b.advance(76);
    expect(b.direct).toEqual(["f1"]);
    expect(b.outputs).toEqual([75]);
    b.core.frame("f", new FakeImage("f2"), 115);
    expect(b.direct).toEqual(["f1", "f2"]);
  });

  it("LANCER : une coupe armée sur une case — la sortie de l'ancienne source à moins d'une demi-case avant est retenue, la case de la coupe montre la première image de l'entrante", () => {
    const b = bench({}, () => 0, false);
    b.core.add("g");
    b.core.add("f");
    b.core.clock(0, R0, 1);
    b.advance(1);
    // `g` mène à 60 i/s environ, hors des cases.
    let n = 0;
    const g = (to: number): void => {
      for (; n * 16.7 + 5 <= to; n++) {
        b.advance(n * 16.7 + 5);
        b.core.frame("g", new FakeImage(`g${n}`), n * 16.7 + 5);
      }
    };
    g(100);
    expect(
      b.core.gesture({
        g: "arm",
        name: "lancer",
        gesture: "cut",
        atS: regie(200),
        options: { to: "f" },
      }),
    ).toBe(true);
    g(150);
    for (let i = 0; i < 3; i++)
      b.core.frame(
        "f",
        new FakeImage(`f${i}`),
        200.2 + i * 40,
        regie(200 + i * 40),
      );
    g(199);
    b.advance(199.9);
    const last = b.outputs.at(-1) ?? 0;
    // La dernière sortie de `g` : une demi-case au moins avant la coupe.
    expect(200 - last).toBeGreaterThanOrEqual(20);
    b.direct.length = 0;
    b.outputs.length = 0;
    b.advance(290);
    expect(b.direct).toEqual(["f0", "f1", "f2"]);
    expect(b.outputs.map((o) => Math.round(o * 1e6) / 1e6)).toEqual([
      200, 240, 280,
    ]);
    expect(b.ends).toMatchObject([{ outcome: "fired", atS: regie(200) }]);
  });
});

describe("mélangeur — les gestes datés (D18, étape 3)", () => {
  /** Deux sources, l'horloge mène (aucune image), battu par une régie qui vaut `r0` à 0 ms. */
  const rig = (r0: number, durationS = 1) => {
    const b = bench({ durationS });
    b.core.add("a");
    b.core.add("b");
    b.core.clock(0, r0, 1);
    return b;
  };

  it("sans temps de régie, rien n'est armé : l'instant ne voudrait rien dire", () => {
    const b = bench();
    b.core.add("a");
    b.core.add("b");
    expect(
      b.core.gesture({
        g: "arm",
        name: "x",
        gesture: "auto",
        atS: 5,
        options: {},
      }),
    ).toBe(false);
    expect(b.core.state.armed).toEqual([]);
    // Le refus est DIT : la page qui a armé ne voit pas le retour du Worker.
    expect(b.ends).toMatchObject([
      { outcome: "void", armed: { name: "x", gesture: "auto", atS: 5 } },
    ]);
  });

  it("un armement refusé par le Switcher (vers la source à l'antenne) est dit, sa fin `void`", () => {
    const b = rig(3.017);
    expect(
      b.core.gesture({
        g: "arm",
        name: "y",
        gesture: "cut",
        atS: 4,
        options: { to: "a", end: true },
      }),
    ).toBe(false);
    expect(b.ends).toMatchObject([
      { outcome: "void", armed: { name: "y", to: "a", atS: 4, endS: 4 } },
    ]);
  });

  it("l'état vit sur le temps de régie : une coupe à la main est datée en secondes de régie", () => {
    const b = rig(3.017);
    b.advance(500);
    b.core.gesture({ g: "cut" });
    expect(b.takes[0]?.atS).toBeCloseTo(3.517, 6);
    expect(b.core.state.programSince).toBeCloseTo(3.517, 6);
  });

  it("un AUTO armé à 4,000 s part sur la case de 4,000 : 24 images de mélange, chacune à la position de SA case (k / 25 − 4), la prise datée 5,000", () => {
    const b = rig(3.017);
    expect(
      b.core.gesture({
        g: "arm",
        name: "x",
        gesture: "auto",
        atS: 4,
        options: {},
      }),
    ).toBe(true);
    expect(b.core.state.armed).toMatchObject([
      { name: "x", gesture: "auto", to: "b", atS: 4 },
    ]);
    b.advance(2500);
    const mixes = b.draws.filter((d) => d.b !== null).map((d) => d.position);
    expect(mixes).toHaveLength(24);
    mixes.forEach((p, i) => expect(p).toBeCloseTo((i + 1) * 0.04, 9));
    expect(b.ends).toMatchObject([{ outcome: "fired", armed: { name: "x" } }]);
    expect(b.ends[0]?.atS).toBeCloseTo(4, 9);
    expect(b.takes).toMatchObject([{ from: "a", to: "b", by: "mix" }]);
    expect(b.takes[0]?.atS).toBeCloseTo(5, 9);
    expect(b.core.state.armed).toEqual([]);
  });

  it("une coupe armée entre deux cases tombe sur la première case qui suit (comme au point de commutation)", () => {
    const b = rig(0);
    b.core.gesture({
      g: "arm",
      name: "c",
      gesture: "cut",
      atS: 1.003,
      options: {},
    });
    b.advance(1500);
    expect(b.takes).toMatchObject([{ to: "b", by: "cut" }]);
    expect(b.takes[0]?.atS).toBeCloseTo(1.04, 9);
  });

  it("la droite change (le glissement d'une seconde à l'autre) : le geste part toujours sur sa case de régie", () => {
    const b = rig(10);
    b.core.gesture({
      g: "arm",
      name: "c",
      gesture: "cut",
      atS: 12,
      options: {},
    });
    b.advance(1000);
    b.core.clock(1000, 11.0004, 1.00002);
    b.advance(3000);
    expect(b.takes[0]?.atS).toBeCloseTo(12, 9);
  });

  it("l'horloge du cœur, puis la régie : un fondu au noir en cours continue là où il en était", () => {
    const b = bench({ durationS: 2 });
    b.core.add("a");
    b.advance(1000);
    b.core.gesture({ g: "ftb" });
    b.advance(1500);
    const before = b.core.state.black;
    b.core.clock(1500, 42, 1);
    b.advance(1540);
    expect(b.core.state.black).toBeGreaterThanOrEqual(before);
    expect(b.core.state.black - before).toBeLessThan(0.05);
  });

  it("arrêté : la file est vidée, sans rien dire (plus personne n'écoute)", () => {
    const b = rig(0);
    b.core.gesture({
      g: "arm",
      name: "x",
      gesture: "auto",
      atS: 9,
      options: {},
    });
    b.core.stop();
    expect(b.ends).toMatchObject([]);
    expect(b.core.state.armed).toEqual([]);
  });
});

describe("mélangeur — une antenne sort sa cadence (cases comblées, sortie lue)", () => {
  /** Une source à l'antenne à `fps` images/s (gigue `jit` ms), de 0 à `toMs`. */
  const feed = (fps: number, toMs: number, want = true, jit = 0) => {
    const b = bench({}, () => 0, false);
    b.want(want);
    b.core.add("s");
    b.advance(1);
    const images: FakeImage[] = [];
    let i = 0;
    for (let t = 5; t < toMs; t += 1000 / fps) {
      const at = t + (i % 2 === 0 ? jit : -jit);
      b.advance(at);
      const img = new FakeImage(`f${String(i++)}`);
      images.push(img);
      b.core.frame("s", img, at);
    }
    b.advance(toMs);
    return { b, images };
  };
  const gaps = (outs: number[]): number[] =>
    outs.slice(1).map((t, i) => t - (outs[i] ?? 0));

  for (const fps of [2, 10, 15, 20]) {
    it(`une source à ${String(fps)} i/s : 25 sorties par seconde, dates croissantes, jamais deux cases d'écart`, () => {
      const { b } = feed(fps, 5000);
      const outs = b.outputs.filter((t) => t >= 1000 && t < 5000);
      expect(outs.length).toBeGreaterThanOrEqual(99);
      expect(outs.length).toBeLessThanOrEqual(101);
      const g = gaps(outs);
      expect(Math.min(...g)).toBeGreaterThan(0);
      // Une sortie menée par la source garde sa date (l'instant de son
      // image, au plus une demi-case de sa case) : jamais deux cases d'écart.
      expect(Math.max(...g)).toBeLessThan(80);
      expect(b.core.stats.repeated).toBeGreaterThan(0);
    });
  }

  it("une source à 25 i/s, même avec 8 ms de gigue : aucune case comblée (passé la mise en route)", () => {
    const { b } = feed(25, 5000, true, 8);
    expect(b.repeats.filter((t) => t > 200)).toEqual([]);
  });

  it("le frame sync par source : une source lente à l'antenne porte ses cases comblées", () => {
    const { b } = feed(10, 5000);
    const s = b.core.stats.sources.s;
    expect(s?.received).toBe(b.core.stats.received.s);
    expect(s?.repeated).toBeGreaterThan(0);
    // Seule à l'antenne : toutes les cases comblées sont les siennes.
    expect(s?.repeated).toBe(b.core.stats.repeated);
    expect(s?.unseen).toBe(b.core.stats.unseen);
  });

  it("le frame sync par source : une source plus rapide que la grille perd des images, comptées chez elle", () => {
    const { b } = feed(50, 3000);
    const s = b.core.stats.sources.s;
    expect(s?.unseen).toBeGreaterThan(0);
    expect(s?.unseen).toBe(b.core.stats.unseen);
    expect(s?.repeated).toBe(0);
  });

  it("le frame sync par source : une source retirée n'est plus dans les stats", () => {
    const { b } = feed(10, 1000);
    b.core.remove("s");
    expect(b.core.stats.sources).toEqual({});
  });

  it("personne ne lit la sortie : rien de répété (la source seule)", () => {
    const { b } = feed(2, 5000, false);
    expect(b.core.stats.repeated).toBe(0);
    expect(b.repeats).toEqual([]);
  });

  it("chaque image rendue : la dernière gardée tant que la source vit, fermée à l'arrêt", () => {
    const { b, images } = feed(2, 3000);
    expect(images.slice(0, -1).every((f) => f.closed)).toBe(true);
    b.core.stop();
    expect(images.every((f) => f.closed)).toBe(true);
  });

  it("au noir complet : les cases comblées sans dessin", () => {
    const b = bench({ durationS: 0.2 });
    b.want(true);
    b.core.add("s");
    b.core.frame("s", new FakeImage("x"), 1);
    b.core.gesture({ g: "ftb" });
    b.advance(1000);
    const drawn = b.draws.length;
    const outs = b.outputs.length;
    b.advance(2000);
    expect(b.outputs.length - outs).toBeGreaterThanOrEqual(24);
    expect(b.draws.length).toBe(drawn);
    b.core.stop();
  });

  it("une source qui revient après 10 s : son image sort en deux cases au plus", () => {
    const { b } = feed(25, 1000);
    b.advance(11000);
    const before = b.outputs.length;
    const img = new FakeImage("retour");
    b.core.frame("s", img, 11000);
    b.advance(11085);
    expect(b.outputs.length).toBeGreaterThan(before);
    expect(b.direct.includes("retour")).toBe(true);
    b.core.stop();
  });

  it("battu par la régie : la source figée, les cases comblées tombent sur la grille, sans recul", () => {
    const b = bench({}, () => 0, false);
    b.want(true);
    b.core.add("s");
    b.core.clock(0, 7.013, 1.0001);
    b.core.frame("s", new FakeImage("seule"), 2);
    b.advance(3000);
    const outs = b.outputs.filter((t) => t > 500);
    const g = gaps(outs);
    expect(Math.min(...g)).toBeGreaterThan(0);
    expect(Math.max(...g)).toBeLessThanOrEqual(41);
    expect(outs.length).toBeGreaterThanOrEqual(62);
    b.core.stop();
  });
});

describe("mélangeur — aucune case perdue quand la grille se recale (sortie lue avec répétitions)", () => {
  /** Les écarts entre sorties successives, et les sorties de [from, to). */
  const check = (outs: number[], from: number, to: number) => {
    const o = outs.filter((t) => t >= from && t < to);
    const g = o.slice(1).map((t, i) => t - (o[i] ?? 0));
    return { n: o.length, max: Math.max(...g), min: Math.min(...g) };
  };

  it("une fenêtre partagée DESSINÉE (plus petite que la sortie) toutes les 503,7 ms, à toutes les phases : jamais plus d'une case et demie, le bon compte, jamais deux dates à moins d'une demi-case", () => {
    for (let phase = 0; phase < 40; phase += 3) {
      const b = bench({}, () => 0, false);
      b.want(true);
      b.core.add("win");
      b.core.clock(0, 0, 1);
      b.advance(1);
      for (let t = 5 + phase; t < 6000; t += 503.7) {
        b.advance(t);
        b.core.frame("win", new FakeImage("w", 1280, 720), t);
      }
      b.advance(6000);
      const r = check(b.outputs, 1000, 5000);
      expect(r.max, `phase ${String(phase)}`).toBeLessThanOrEqual(60);
      expect(r.min, `phase ${String(phase)}`).toBeGreaterThanOrEqual(20);
      expect(Math.abs(r.n - 100), `phase ${String(phase)}`).toBeLessThanOrEqual(
        1,
      );
      b.core.stop();
    }
  });

  it("un CUT vers une webcam dont l'image fraîche arrive 150 ms après (une image tiède par seconde avant) : ni trou, ni deux dates à moins d'une demi-case", () => {
    for (let late = 100; late <= 160; late += 15) {
      const b = bench({}, () => 0, false);
      b.want(true);
      b.core.add("tv");
      b.core.add("cam");
      b.core.clock(0, 0, 1);
      b.advance(1);
      for (let t = 7; t < 4000; t += 40) {
        b.advance(t);
        b.core.frame("tv", new FakeImage("tv"), t);
        // La webcam, hors antenne : une image par seconde (sa texture reste fraîche).
        if (Math.floor(t / 1000) !== Math.floor((t - 40) / 1000))
          b.core.frame("cam", new FakeImage("cam"), t + 13);
        if (t >= 2000) break;
      }
      b.core.gesture({ g: "cutTo", id: "cam" });
      const cutAt = b.at();
      for (let t = cutAt + late; t < 4000; t += 40) {
        b.advance(t);
        b.core.frame("cam", new FakeImage("cam"), t);
      }
      b.advance(4000);
      const r = check(b.outputs, 1000, 4000);
      expect(r.max, `fraîche à +${String(late)} ms`).toBeLessThanOrEqual(60);
      expect(r.min, `fraîche à +${String(late)} ms`).toBeGreaterThanOrEqual(20);
      b.core.stop();
    }
  });
});

describe("mélangeur — la santé d'un écran partagé", () => {
  /** Une piste à la surface de `MediaStreamTrack` qu'on lit : réglages, état, évènements. */
  class FakeTrack extends EventTarget {
    readonly kind = "video";
    readyState: "live" | "ended" = "live";
    muted = false;
    constructor(readonly settings: { displaySurface?: string }) {
      super();
    }
    getSettings(): { displaySurface?: string } {
      return this.settings;
    }
    set(change: "mute" | "unmute" | "ended"): void {
      if (change === "ended") this.readyState = "ended";
      else this.muted = change === "mute";
      this.dispatchEvent(new Event(change));
    }
  }

  it("un écran partagé (`displaySurface`) dit sa santé par sa piste — muette ou arrêtée : en défaut ; immobile : jamais ; débranché : plus rien", () => {
    const track = new FakeTrack({ displaySurface: "window" });
    const source = fromTrack(as<MediaStreamTrack>(track));
    const said: (string | null)[] = [];
    const off = source.health?.((f) => said.push(f));
    expect(off).toBeTypeOf("function");
    expect(said).toEqual([null]);
    track.set("mute");
    track.set("unmute");
    track.set("ended");
    expect(said).toEqual([null, "stalled", null, "stalled"]);
    off?.();
    track.set("mute");
    expect(said).toHaveLength(4);
  });

  it("une webcam (sans `displaySurface`) : jugée au rythme de ses images, pas de santé dite", () => {
    const source = fromTrack(as<MediaStreamTrack>(new FakeTrack({})));
    expect(source.health).toBeUndefined();
  });
});

describe("mélangeur — une date d'image hors de l'horloge (Safari 27.2, 2026-12-22 : l'antenne figée sans défaut)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("le cœur : une image VUE maintenant, datée des jours trop loin, est datée de son arrivée — quitter cette source ne gèle pas l'antenne, et figée, elle se dit", () => {
    const b = bench();
    b.core.add("cam");
    b.core.add("tv");
    /** L'horloge de la machine prise pour celle de la page : 8,8 jours d'avance. */
    const AHEAD = 760_012_000;
    for (let i = 1; i <= 25; i++) {
      b.advance(i * 40 - 1);
      b.core.frame("cam", new FakeImage(`c${i}`), i * 40 + AHEAD);
      b.core.frame("tv", new FakeImage(`t${i}`), i * 40);
    }
    // La webcam mène : ses sorties sont datées de l'horloge du cœur.
    expect(b.outputs.every((at) => at <= 1000 + 1)).toBe(true);
    b.core.gesture({ g: "cutTo", id: "tv" });
    const before = b.outputs.length;
    for (let i = 26; i <= 50; i++) {
      b.advance(i * 40 - 1);
      b.core.frame("tv", new FakeImage(`t${i}`), i * 40);
    }
    // La TV sort à sa cadence, et c'est elle qu'on dessine.
    expect(b.outputs.length - before).toBeGreaterThanOrEqual(24);
    expect(b.draws.at(-1)?.a).toBe("tv");
    // La webcam ne donne plus rien (en pause, page cachée) : dite figée à 2 s, pas dans 8 jours.
    b.advance(3100);
    expect(b.core.fault("cam")).toBe("stalled");
    expect(b.core.fault("tv")).toBeNull();
    b.core.stop();
  });

  it("le cœur : une date à moins d'une seconde devant (l'affichage attendu, la gigue) est gardée telle quelle ; l'instant d'arrivée donné par l'hôte sert de borne", () => {
    const b = bench();
    b.core.add("tv");
    b.advance(39);
    b.core.frame("tv", new FakeImage("t1"), 40 + FUTURE_MS - 100);
    expect(b.outputs.at(-1)).toBe(40 + FUTURE_MS - 100);
    // L'hôte dit l'instant où il la voit (un seul relevé par image, `host.ts`).
    b.advance(1200);
    b.core.frame("tv", new FakeImage("t2"), 99_000, undefined, 1200);
    expect(b.outputs.at(-1)).toBe(1200);
    b.core.stop();
  });

  /** Une `<video>` factice : ses rappels d'image, joués à la main. */
  const fakeVideo = () => {
    let cb: VideoFrameRequestCallback | null = null;
    const listeners = new Map<string, Set<(e: Event) => void>>();
    const el = {
      readyState: 4,
      videoWidth: 1280,
      videoHeight: 720,
      requestVideoFrameCallback(fn: VideoFrameRequestCallback) {
        cb = fn;
        return 1;
      },
      cancelVideoFrameCallback: () => {
        cb = null;
      },
      addEventListener(type: string, fn: (e: Event) => void) {
        let set = listeners.get(type);
        if (set === undefined) listeners.set(type, (set = new Set()));
        set.add(fn);
      },
      removeEventListener(type: string, fn: (e: Event) => void) {
        listeners.get(type)?.delete(fn);
      },
    };
    return {
      el: as<HTMLVideoElement>(el),
      /** Le navigateur présente une image : `now` (ms), l'instant du rappel (s), son rang. */
      present(now: number, mediaTime: number, presentedFrames: number): void {
        const fn = cb;
        cb = null;
        fn?.(
          now,
          as<VideoFrameCallbackMetadata>({
            mediaTime,
            presentedFrames,
            expectedDisplayTime: now,
          }),
        );
      },
      emit(type: string): void {
        for (const fn of listeners.get(type) ?? []) fn(as<Event>({ type }));
      },
      listening: () =>
        [...listeners.values()].reduce((n, set) => n + set.size, 0),
      pending: () => cb !== null,
    };
  };
  /** `VideoFrame` factice : son `timestamp` (µs) est celui que le « navigateur » donne à l'image suivante. */
  const stubFrames = (): { next: number; open: number } => {
    const state = { next: 0, open: 0 };
    vi.stubGlobal(
      "VideoFrame",
      class {
        readonly timestamp = state.next;
        constructor() {
          state.open++;
        }
        close(): void {
          state.open--;
        }
      },
    );
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    return state;
  };

  it("Safari, un flux en direct (webcam, visio) : l'image datée de l'horloge de la machine quand le rappel dit 0 — elle sort à l'instant où elle est vue, à sa cadence", () => {
    const frames = stubFrames();
    const v = fakeVideo();
    const src = fromVideo(v.el, { mode: "display" });
    const got: number[] = [];
    src.start((f, at) => {
      got.push(at);
      f.close();
    });
    for (let i = 0; i < 50; i++) {
      // 760 012 s d'horloge machine, une image toutes les 40 ms, vues avec 3 ms de gigue.
      frames.next = 760_012_000_000 + i * 40_000;
      v.present(5000 + i * 40 + (i % 2) * 3, 0, i + 1);
    }
    expect(got).toHaveLength(50);
    // À l'heure de la page (pas des jours plus loin), et régulières (les instants de l'image).
    expect(Math.abs((got[0] ?? 0) - 5000)).toBeLessThan(1);
    const steps = got.slice(1).map((at, i) => at - (got[i] ?? 0));
    expect(Math.max(...steps) - Math.min(...steps)).toBeLessThan(0.5);
    expect(Math.abs((got.at(-1) ?? 0) - (5000 + 49 * 40))).toBeLessThan(5);
    src.stop();
    expect(frames.open).toBe(0);
  });

  it("Firefox, un direct : l'image datée en SECONDES entières — chacune passe, à sa cadence ; la même image redite, une fois", () => {
    const frames = stubFrames();
    const v = fakeVideo();
    const src = fromVideo(v.el, { mode: "display" });
    const got: number[] = [];
    src.start((f, at) => {
      got.push(at);
      f.close();
    });
    // Dès le début (0 s), et en passant d'une seconde à l'autre.
    for (let i = 0; i < 75; i++) {
      const media = i * 0.04;
      frames.next = Math.floor(media);
      v.present(5000 + i * 40, media, i + 1);
    }
    expect(got).toHaveLength(75);
    const steps = got.slice(1).map((at, i) => at - (got[i] ?? 0));
    expect(Math.min(...steps)).toBeCloseTo(40, 3);
    expect(Math.max(...steps)).toBeCloseTo(40, 3);
    v.present(8000, 74 * 0.04, 75);
    expect(got).toHaveLength(75);
    src.stop();
    expect(frames.open).toBe(0);
  });

  it("Safari, un flux sans dates (`captureStream` d'un canvas) : rappel et image à 0 — chaque image COMPTÉE par le navigateur passe, datée de l'instant où elle est vue ; la même image redite, une fois", () => {
    const frames = stubFrames();
    const v = fakeVideo();
    const src = fromVideo(v.el, { mode: "display" });
    const got: number[] = [];
    src.start((f, at) => {
      got.push(at);
      f.close();
    });
    frames.next = 0;
    for (let i = 0; i < 10; i++) v.present(1000 + i * 40, 0, i + 1);
    expect(got).toEqual([...Array(10).keys()].map((i) => 1000 + i * 40));
    // Le même rang, le même instant : la même image.
    v.present(1400, 0, 10);
    expect(got).toHaveLength(10);
    // Sans rang (un navigateur qui ne compte pas) : le même instant reste la même image.
    v.present(1440, 0, Number.NaN);
    expect(got).toHaveLength(10);
    expect(v.pending()).toBe(true);
    src.stop();
    expect(frames.open).toBe(0);
  });

  it("un fichier, une chaîne : l'instant de l'image et celui du rappel sur la même ligne — datée de leur écart, comme avant (un rappel en retard d'une image compris)", () => {
    const frames = stubFrames();
    const v = fakeVideo();
    const src = fromVideo(v.el, { mode: "display" });
    const got: number[] = [];
    src.start((f, at) => {
      got.push(at);
      f.close();
    });
    for (let i = 0; i < 20; i++) {
      // L'image 7 : le rappel est en retard, l'image prise est déjà la suivante.
      frames.next = (i === 7 ? i + 1 : i) * 40_000 + 12_000_000;
      v.present(2000 + i * 40, 12 + i * 0.04, i + 1);
    }
    // L'image 8, déjà prise au rappel de la 7, n'est pas donnée deux fois.
    expect(got).toHaveLength(19);
    // Celle prise en avance porte SA date : 40 ms après l'instant du rappel.
    expect((got[7] ?? 0) - (got[6] ?? 0)).toBeCloseTo(80, 3);
    expect((got[8] ?? 0) - (got[7] ?? 0)).toBeCloseTo(40, 3);
    src.stop();
  });

  it("suspendue : une `<video>` en pause page CACHÉE (le navigateur) ; en pause page visible, ou qui joue page cachée : non", () => {
    const v = fakeVideo();
    const el = Object.assign(v.el, { paused: false });
    const doc = { visibilityState: "visible" };
    vi.stubGlobal("document", doc);
    const src = fromVideo(el, { mode: "display" });
    expect(src.suspended?.()).toBe(false);
    el.paused = true;
    expect(src.suspended?.()).toBe(false);
    doc.visibilityState = "hidden";
    expect(src.suspended?.()).toBe(true);
    el.paused = false;
    expect(src.suspended?.()).toBe(false);
    // Rien n'est écouté : rien à débrancher.
    expect(v.listening()).toBe(0);
  });

  it("une piste : suspendue comme la `<video>` que la lib crée pour elle (Safari) ; sans cette `<video>` (pas lancée, ou lue par son flux), jamais", () => {
    stubFrames();
    const v = fakeVideo();
    const el = Object.assign(v.el, {
      paused: true,
      play: () => Promise.resolve(),
      pause: () => undefined,
    });
    vi.stubGlobal("document", {
      visibilityState: "hidden",
      createElement: () => el,
    });
    vi.stubGlobal("MediaStream", class {});
    const track = as<MediaStreamTrack>({
      kind: "video",
      getSettings: () => ({}),
    });
    const src = fromTrack(track);
    expect(src.suspended?.()).toBe(false);
    src.start(() => undefined);
    expect(src.suspended?.()).toBe(true);
    src.stop();
    expect(src.suspended?.()).toBe(false);
  });
});
