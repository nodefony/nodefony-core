// Le mélangeur d'images : écran PRÊT, page bloquée, contexte WebGL perdu.
import {
  colorBarsSource,
  createMixer,
  fromCanvas,
  fromVideo,
} from "../../../src/web/mixer/index";
import type { IMixer } from "../../../src/web/mixer/index";
import type { Case } from "./page";
import {
  check,
  note,
  reader,
  stageCanvas,
  stageVideo,
  until,
  wait,
} from "./page";

const W = 640;
const H = 360;

/** Une scène magenta où un trait blanc avance. */
function scene(): { canvas: HTMLCanvasElement; stop: () => void } {
  const canvas = stageCanvas(W, H);
  const g = canvas.getContext("2d");
  if (g === null) throw new Error("canvas 2D absent");
  let n = 0;
  const paint = (): void => {
    g.fillStyle = "#c0c";
    g.fillRect(0, 0, W, H);
    g.fillStyle = "#fff";
    g.fillRect((n++ * 8) % W, 120, 40, 120);
  };
  paint();
  const timer = setInterval(paint, 40);
  return {
    canvas,
    stop: () => {
      clearInterval(timer);
    },
  };
}

/** L'antenne relue : sorties reçues, et la plus claire des dernières images. */
function watch(mixer: IMixer): {
  count: number;
  light: number;
  magenta: boolean;
} {
  const g = reader(64, 36);
  const seen = { count: 0, light: 0, magenta: false };
  mixer.output.subscribe((frame) => {
    seen.count++;
    g.drawImage(frame, 0, 0, 64, 36);
    frame.close();
    const { data } = g.getImageData(0, 0, 64, 36);
    let light = 0;
    for (let i = 0; i < data.length; i += 4)
      light = Math.max(light, data[i] ?? 0);
    seen.light = light;
    // Un coin que le trait blanc ne touche pas.
    seen.magenta =
      (data[0] ?? 0) > 150 && (data[1] ?? 0) < 90 && (data[2] ?? 0) > 150;
  });
  return seen;
}

const preview =
  (worker: boolean): Case =>
  async () => {
    const a = scene();
    const mixer = await createMixer({ canvas: stageCanvas(W, H), worker });
    check("le fil demandé", mixer.inWorker === worker, mixer.inWorker);
    const faults: string[] = [];
    mixer.on("fault", (f) => faults.push(`${f.id}:${String(f.fault)}`));
    const seen = watch(mixer);
    mixer.add("a", fromCanvas(a.canvas));
    const b = scene();
    mixer.add("b", fromCanvas(b.canvas));
    await until(() => seen.count > 0, 5000);
    const during = async (ms: number): Promise<number> => {
      const from = seen.count;
      await wait(ms);
      return seen.count - from;
    };
    const before = await during(1500);
    let plugged = 0;
    let lit = 0;
    const g = reader(16, 9);
    for (let i = 0; i < 12; i++) {
      const screen = stageCanvas(160, 90);
      if (await mixer.showPreview(screen)) plugged++;
      // Relu dans le rafraîchissement : le tampon n'est pas gardé au-delà.
      const shown = await until(() => {
        g.drawImage(screen, 0, 0, 16, 9);
        return g
          .getImageData(0, 0, 16, 9)
          .data.some((v, k) => k % 4 !== 3 && v > 100);
      }, 1500);
      if (shown) lit++;
      await mixer.showPreview(null);
      screen.remove();
    }
    const after = await during(1500);
    check("douze écrans PRÊT branchés", plugged === 12, plugged);
    // Sur place, l'écran n'est lisible que dans l'instant de son dessin.
    if (worker) check("douze écrans PRÊT allumés", lit === 12, lit);
    else note("écrans vus allumés", lit);
    check("l'antenne vit encore", after >= before / 2 && after >= 10, {
      before,
      after,
    });
    check("la bonne image à l'antenne", seen.magenta, seen);
    check("aucun défaut", faults.length === 0, faults);
    a.stop();
    b.stop();
    mixer.close();
  };

/** La mire DESSINÉE (écran PRÊT), pas passée telle quelle : sa texture doit la porter. */
const bars: Case = async () => {
  const mixer = await createMixer({ canvas: stageCanvas(W, H), worker: true });
  mixer.add("air", colorBarsSource());
  mixer.add("next", colorBarsSource());
  const screen = stageCanvas(160, 90);
  await mixer.showPreview(screen);
  const g = reader(160, 90);
  let corner: number[] = [];
  const lit = await until(() => {
    g.drawImage(screen, 0, 0, 160, 90);
    // À un quart de l'image : la barre jaune.
    corner = [...g.getImageData(40, 22, 1, 1).data];
    return (corner[0] ?? 0) > 150 && (corner[1] ?? 0) > 150;
  }, 3000);
  check("l'écran PRÊT montre la barre jaune de la mire", lit, corner);
  mixer.close();
};

const blocked: Case = async () => {
  const a = scene();
  const mixer = await createMixer({ canvas: stageCanvas(W, H) });
  check("dans le Worker", mixer.inWorker, mixer.inWorker);
  const got: { at: number; seen: number }[] = [];
  mixer.output.subscribe(
    (frame, at) => {
      got.push({ at, seen: performance.now() });
      frame.close();
    },
    { repeats: true },
  );
  mixer.add("a", fromCanvas(a.canvas));
  await until(() => got.length > 20, 5000);
  const from = performance.now();
  while (performance.now() - from < 4000);
  const free = performance.now();
  const count = got.length;
  await wait(1500);
  // Ce qui attendait la page (sans borne : une centaine). À une demi-seconde
  // de sa libération : l'image en cours, datée d'avant, n'en est pas.
  const queued = got.slice(count).filter((x) => x.at < free - 500).length;
  check("la file reste bornée (6 en route, 1 gardée)", queued <= 7, queued);
  const alive = got.filter((x) => x.at > free + 300).length;
  check("les sorties reprennent", alive >= 15, alive);
  a.stop();
  mixer.close();
};

interface IContextKeeper {
  lose: () => void;
  restore: () => void;
}

/** Le contexte d'un canvas de la page. */
function pageContext(canvas: HTMLCanvasElement): IContextKeeper {
  const ext = canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context");
  if (ext === null || ext === undefined)
    throw new Error("WEBGL_lose_context absent");
  return {
    lose: () => {
      ext.loseContext();
    },
    restore: () => {
      ext.restoreContext();
    },
  };
}

/** Le Worker de la lib, tel quel, avec de quoi perdre son contexte. */
function workerContext(): IContextKeeper {
  const Real = globalThis.Worker;
  const made: Worker[] = [];
  globalThis.Worker = class extends Real {
    constructor(url: string | URL, options?: WorkerOptions) {
      const text = `import ${JSON.stringify(new URL(url, location.href).href)};
        const real = OffscreenCanvas.prototype.getContext;
        let ext = null;
        OffscreenCanvas.prototype.getContext = function (...a) {
          const gl = real.apply(this, a);
          // Pas l'essai de 2 × 2 points du rendu (checkPlanes).
          if (this.width > 2) ext ??= gl?.getExtension?.("WEBGL_lose_context") ?? null;
          return gl;
        };
        addEventListener("message", (e) => {
          if (e.data?.t === "bench-lose") ext.loseContext();
          if (e.data?.t === "bench-restore") ext.restoreContext();
        });`;
      super(
        URL.createObjectURL(new Blob([text], { type: "text/javascript" })),
        options,
      );
      made.push(this);
    }
  };
  const tell = (t: string): void => {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `Worker` n'a pas d'origine cible
    for (const w of made) w.postMessage({ t });
  };
  return {
    lose: () => {
      tell("bench-lose");
    },
    restore: () => {
      tell("bench-restore");
    },
  };
}

const context =
  (worker: boolean): Case =>
  async () => {
    const video = stageVideo("numbered.mp4");
    await video.play();
    await wait(300);
    video.pause();
    const display = stageCanvas(W, H);
    let keeper = worker ? workerContext() : null;
    const mixer = await createMixer({ canvas: display, worker });
    check("le fil demandé", mixer.inWorker === worker, mixer.inWorker);
    keeper ??= pageContext(display);
    const seen = watch(mixer);
    mixer.add("still", fromVideo(video));
    mixer.add("bars", colorBarsSource());
    check(
      "la vidéo en pause est à l'antenne",
      await until(() => seen.light > 150, 4000),
      seen.light,
    );
    for (const id of ["still", "bars"]) {
      if (id === "bars") {
        mixer.cutTo("bars");
        await wait(500);
      }
      keeper.lose();
      await wait(500);
      seen.light = 0;
      const from = seen.count;
      keeper.restore();
      const back = await until(() => seen.light > 150, 4000);
      check(`contexte revenu, ${id} revient`, back, {
        light: seen.light,
        outputs: seen.count - from,
      });
    }
    mixer.close();
  };

export const cases = {
  "preview-worker": preview(true),
  "preview-page": preview(false),
  bars,
  blocked,
  "context-worker": context(true),
  "context-page": context(false),
};
