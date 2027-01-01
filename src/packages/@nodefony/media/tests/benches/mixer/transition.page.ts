// Les transitions (ADR `socle-et-kits.md`, § 3.4), relues AUX PIXELS de la
// sortie : les trois livrées, une à soi (un cercle qui s'ouvre), et un GLSL
// refusé — l'antenne n'en est pas touchée. Puis la cadence d'un AUTO de cette
// transition entre deux vidéos 1080p, un GLSL refusé pendant ce temps.
//
// Requête : worker=0 (rendu dans la page), webgl1=1.
import {
  MixerError,
  createMixer,
  fromCanvas,
  fromVideo,
} from "../../../src/web/mixer/index";
import {
  playVideos,
  query,
  stageCanvas,
  start,
  step,
  wait,
  watchHidden,
} from "./page";

const W = 1280;
const H = 720;

/** La cadence d'une transition entre deux vidéos 1080p. */
interface IPace {
  readonly fps: number;
  readonly gapMaxMs: number;
  readonly drawMs: number | null;
  readonly outputMs: number | null;
  /** Les tics du mélangeur partis en retard d'une demi-case. */
  readonly lateTicks: number;
  readonly refusedMs: number;
  readonly refused: boolean;
  readonly arrived: boolean;
}

start(async () => {
  const hidden = watchHidden();
  // Dans le geste du clic : Safari ne lirait pas plus tard.
  const videos = await playVideos("a.mp4", "b.mp4");
  step("pixels");
  const flat = (color: string): HTMLCanvasElement => {
    const c = stageCanvas(W, H);
    const ctx = c.getContext("2d");
    if (ctx === null) throw new Error("canvas 2D absent");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, W, H);
    return c;
  };
  const look = document.createElement("canvas").getContext("2d", {
    willReadFrequently: true,
  });
  if (look === null) throw new Error("canvas 2D absent");
  look.canvas.width = W;
  look.canvas.height = H;
  const mixer = await createMixer({
    width: W,
    height: H,
    canvas: stageCanvas(640, 360),
    worker: query.get("worker") !== "0",
    webgl1: query.get("webgl1") === "1",
  });
  let last: VideoFrame | null = null;
  mixer.output.subscribe((f) => {
    last?.close();
    last = f;
  });
  mixer.add("a", fromCanvas(flat("#c80000")));
  mixer.add("b", fromCanvas(flat("#0000c8")));
  await wait(800);
  /** Le rouge et le bleu de ces points, au levier `p` de cette transition. */
  const at = async (
    kind: string,
    p: number,
    ...points: (readonly [number, number])[]
  ): Promise<number[][]> => {
    mixer.setTransition(kind);
    mixer.setLever(p);
    await wait(300);
    if (last === null) throw new Error("aucune sortie");
    look.drawImage(last, 0, 0, W, H);
    const seen = points.map(([x, y]) => {
      const [r = 0, , b = 0] = look.getImageData(x, y, 1, 1).data;
      return [r, b];
    });
    mixer.setLever(0);
    await wait(150);
    return seen;
  };
  const reason = async (
    name: string,
    glsl: string,
    on = mixer,
  ): Promise<{ reason: string; cause: string }> => {
    try {
      await on.addTransition(name, {
        glsl,
        shares: [
          [0, 1, 0],
          [1, 0, 1],
        ],
      });
      return { reason: "accepted", cause: "" };
    } catch (e) {
      return e instanceof MixerError
        ? { reason: e.reason, cause: String(e.cause) }
        : { reason: String(e), cause: "" };
    }
  };
  // Un cercle qui s'ouvre du centre, décalé vers le HAUT : `uv` y a son origine.
  const IRIS = `vec3 blend(vec3 a, vec3 b, vec2 uv, float p) {
      vec2 d = (uv - vec2(0.5, 0.25)) * size / size.y;
      return p < 1.0 && length(d) > p * 2.0 ? a : b;
    }`;
  const iris = await reason("iris", IRIS);
  const wrong = await reason("broken", "vec3 blend(vec3 a) { return a; }");
  const taken = await reason("mix", "vec3 blend(vec3 a) { return a; }");
  const mid = [W / 2, H / 2] as const;
  const seen = {
    mix: await at("mix", 0.25, mid),
    dip: [...(await at("dip", 0.25, mid)), ...(await at("dip", 0.75, mid))],
    wipe: await at("wipe", 0.5, [200, 360], [1080, 360]),
    // Rayon 0,1 × 2 = 0,2 hauteur autour de (640, 180) : dedans, dessous, à côté.
    iris: await at("iris", 0.1, [640, 180], [640, 540], [760, 180], [800, 180]),
    after: await at("mix", 0, mid),
  };
  const red = [200, 0];
  const blue = [0, 200];
  const expected: typeof seen = {
    mix: [[150, 50]],
    dip: [
      [100, 0],
      [0, 100],
    ],
    wipe: [blue, red],
    iris: [blue, red, blue, red],
    after: [red],
  };
  // 4 pas de 8 bits : l'aller-retour 4:2:0 de l'image relue.
  const close = (x: number[][], y: number[][]): boolean =>
    x.length === y.length &&
    x.every((v, i) => v.every((c, k) => Math.abs(c - (y[i]?.[k] ?? -99)) <= 4));
  const { inWorker, api } = mixer;
  mixer.close();
  (last as VideoFrame | null)?.close();

  step("cadence");
  const air = await createMixer({
    canvas: stageCanvas(640, 360),
    worker: query.get("worker") !== "0",
    webgl1: query.get("webgl1") === "1",
  });
  const faults: string[] = [];
  air.on("fault", (f) =>
    faults.push(`${f.id}:${String(f.fault)}:${String(f.cause)}`),
  );
  const outs: number[] = [];
  air.output.subscribe((f) => {
    outs.push(performance.now());
    f.close();
  });
  videos.forEach((v, i) => {
    air.add(i === 0 ? "a" : "b", fromVideo(v));
  });
  await reason("iris", IRIS, air);
  await wait(1500);
  /** Un AUTO de 5 s : sa cadence, et le temps d'un GLSL refusé en pleine transition. */
  const auto = async (kind: string, to: string): Promise<IPace> => {
    air.setTransition(kind);
    air.setPreview(to);
    air.setDuration(5);
    await wait(300);
    const before = await air.stats();
    const t0 = performance.now();
    air.auto();
    await wait(2300);
    const asked = performance.now();
    const live = await reason(
      "broken",
      "vec3 blend(vec3 a) { return a; }",
      air,
    );
    const refusedMs = Math.round((performance.now() - asked) * 10) / 10;
    await wait(2300);
    const span = outs.filter((t) => t > t0 + 200);
    const gaps = span.slice(1).map((t, i) => t - (span[i] ?? t));
    const stats = await air.stats();
    await wait(1000);
    return {
      fps:
        Math.round(
          ((span.length - 1) * 10_000) / ((span.at(-1) ?? 0) - (span[0] ?? 0)),
        ) / 10,
      gapMaxMs: Math.round(Math.max(...gaps) * 10) / 10,
      drawMs: stats?.drawMs ?? null,
      outputMs: stats?.outputMs ?? null,
      lateTicks: (stats?.lateTicks ?? 0) - (before?.lateTicks ?? 0),
      refusedMs,
      refused: live.reason === "transition",
      arrived: air.state.program === to,
    };
  };
  // La livrée d'abord : le témoin de ce que la machine tient à ce moment-là.
  const cadence = {
    mix: await auto("mix", "b"),
    iris: await auto("iris", "a"),
  };
  air.close();
  const refused =
    iris.reason === "accepted" &&
    wrong.reason === "transition" &&
    wrong.cause.length > 20 &&
    taken.reason === "transition";
  return {
    ok:
      refused &&
      close(seen.mix, expected.mix) &&
      close(seen.dip, expected.dip) &&
      close(seen.wipe, expected.wipe) &&
      close(seen.iris, expected.iris) &&
      close(seen.after, expected.after) &&
      faults.length === 0 &&
      [cadence.mix, cadence.iris].every(
        (c) => c.refused && c.arrived && c.fps > 20 && c.gapMaxMs < 120,
      ) &&
      // Ce que coûte la sienne : sa cadence contre celle d'une livrée.
      cadence.iris.fps > cadence.mix.fps - 1.5,
    ...hidden(),
    cadence,
    faults,
    inWorker,
    api,
    seen,
    iris,
    wrong,
    taken,
  };
});
