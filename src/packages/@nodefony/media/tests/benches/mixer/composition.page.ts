// Les compositions toutes faites (ADR D16, « la mosaïque est une source ») :
// chaque disposition mise en PRÊT puis à l'antenne, et TOUTE l'image de sortie
// relue — la bonne source dans chaque case, du noir partout ailleurs, chaque
// bord au point pair. Puis le passage d'une composition à une autre (aucune
// image noire, aucune case sautée), le coût d'un dessin, les images rendues,
// et une prise MP4 que le lanceur relit (`composition.check.mjs`).
//
// Requête : worker=0 (rendu dans la page).
import {
  createMp4Capture,
  memorySink,
} from "../../../src/web/capture/index";
import {
  createMixer,
  fromTrack,
  fromVideo,
} from "../../../src/web/mixer/index";
import {
  SAFE_AREA,
  layoutCells,
  layoutLayers,
} from "../../../src/switcher/index";
import type {
  ILayoutOptions,
  LayoutKind,
} from "../../../src/switcher/index";
import { countedWorker, countFrames } from "./count";
import { nth } from "./nth";
import {
  playVideos,
  query,
  stageCanvas,
  start,
  step,
  wait,
  watchHidden,
} from "./page";

const W = 1920;
const H = 1080;
type Rgb = readonly [number, number, number];
type Box = readonly [number, number, number, number];

/** Quatre sources, chacune sa couleur et ses proportions (16:9, 4:3, debout, carrée). */
const SOURCES: Readonly<
  Partial<
    Record<
      string,
      { readonly w: number; readonly h: number; readonly rgb: Rgb }
    >
  >
> = {
  red: { w: 1280, h: 720, rgb: [208, 32, 32] },
  green: { w: 960, h: 720, rgb: [32, 168, 48] },
  blue: { w: 720, h: 1280, rgb: [40, 72, 216] },
  yellow: { w: 720, h: 720, rgb: [216, 192, 32] },
};

interface ICase {
  readonly name: string;
  readonly kind: LayoutKind;
  readonly ids: readonly (string | null)[];
  readonly options?: ILayoutOptions;
}
const all = ["red", "green", "blue", "yellow"];
const CASES: readonly ICase[] = [
  { name: "side", kind: "side", ids: ["red", "green"] },
  {
    name: "side, cover",
    kind: "side",
    ids: ["blue", "yellow"],
    options: { fit: "cover" },
  },
  { name: "grid", kind: "grid", ids: all },
  {
    name: "grid, gap, one empty",
    kind: "grid",
    ids: ["yellow", null, "red", "blue"],
    options: { fit: "cover", margin: SAFE_AREA.action, gap: 0.01 },
  },
  {
    name: "main",
    kind: "main",
    ids: ["green", "red", "blue"],
    options: { fit: "cover" },
  },
  { name: "corner br", kind: "corner", ids: ["red", "blue"] },
  {
    name: "corner tl",
    kind: "corner",
    ids: ["green", "red"],
    options: { corner: "tl", size: 0.2, fit: "cover" },
  },
];

const even = (v: number): number => 2 * Math.round(v / 2 + 1e-6);

/** Où chaque source doit être, en points ; calculé ici, pas par le rendu. */
const expected = (c: ICase): { id: string; box: Box }[] =>
  layoutCells(c.kind, c.ids.length, c.options).flatMap((r, i) => {
    const id = c.ids[i] ?? null;
    if (id === null) return [];
    const { w, h } = SOURCES[id] ?? { w: 1, h: 1 };
    const bw = r.w * W;
    const bh = r.h * H;
    const k = c.options?.fit === "cover" ? Infinity : Math.min(bw / w, bh / h);
    const iw = Math.min(bw, w * k);
    const ih = Math.min(bh, h * k);
    const corner = c.options?.corner ?? "br";
    const inCorner = c.kind === "corner" && i > 0;
    const ax = inCorner ? (corner.endsWith("r") ? 1 : 0) : 0.5;
    const ay = inCorner ? (corner.startsWith("b") ? 1 : 0) : 0.5;
    const x = r.x * W + (bw - iw) * ax;
    const y = r.y * H + (bh - ih) * ay;
    return [{ id, box: [even(x), even(y), even(x + iw), even(y + ih)] }];
  });

/** `take=1` : la prise seule (`noreader=1` : la page ne lit pas la sortie pendant elle). */
const only = query.has("take");

start(async () => {
  const frames = countFrames();
  const workerOpen = countedWorker(
    () =>
      new Worker(new URL("./count.worker.ts", import.meta.url), {
        type: "module",
        name: "nodefony-mixer",
      }),
  );
  const hidden = watchHidden();
  const videos = await playVideos("a.mp4", "b.mp4");
  const film = nth(videos, 0, "vidéos");
  const other = nth(videos, 1, "vidéos");
  const paints: (() => void)[] = [];
  const tracks = new Map<string, MediaStreamTrack>();
  for (const [id, s] of Object.entries(SOURCES)) {
    if (s === undefined) continue;
    const canvas = stageCanvas(s.w, s.h);
    const g = canvas.getContext("2d");
    if (g === null) throw new Error("canvas 2D absent");
    g.fillStyle = `rgb(${s.rgb.join(",")})`;
    paints.push(() => g.fillRect(0, 0, s.w, s.h));
    const track = canvas.captureStream(25).getVideoTracks().at(0);
    if (track === undefined) throw new Error("piste absente");
    tracks.set(id, track);
  }
  const painting = setInterval(() => {
    for (const paint of paints) paint();
  }, 40);

  const context = new AudioContext();
  const silence = new GainNode(context);
  const mixer = await createMixer({
    canvas: stageCanvas(640, 360),
    worker: query.get("worker") !== "0",
  });
  const ready = stageCanvas(640, 360);
  const previewed = await mixer.showPreview(ready);
  const canvasOf = (w: number, h: number) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true });
    if (g === null) throw new Error("canvas 2D absent");
    return g;
  };
  const full = canvasOf(W, H);
  const mini = canvasOf(160, 90);
  let ask: ((d: Uint8ClampedArray) => void) | null = null;
  /** Le passage d'une composition à l'autre, suivi image par image. */
  let watch: { ats: number[]; darkest: number } | null = null;
  const unread = mixer.output.subscribe(
    (frame, at) => {
      if (watch !== null) {
        watch.ats.push(at);
        mini.drawImage(frame, 0, 0, 160, 90);
        const d = mini.getImageData(0, 0, 160, 90).data;
        // Le point le plus sombre de la sortie : noir, s'il en manquait un morceau.
        for (let i = 0; i < d.length; i += 4)
          watch.darkest = Math.min(
            watch.darkest,
            Math.max(d[i] ?? 0, d[i + 1] ?? 0, d[i + 2] ?? 0),
          );
      }
      const done = ask;
      if (done !== null) {
        ask = null;
        full.drawImage(frame, 0, 0, W, H);
        done(full.getImageData(0, 0, W, H).data);
      }
      frame.close();
    },
    { repeats: true },
  );
  const grab = (): Promise<Uint8ClampedArray> =>
    new Promise((resolve, reject) => {
      const none = setTimeout(
        () => reject(new Error("aucune sortie en 3 s")),
        3000,
      );
      ask = (d) => {
        clearTimeout(none);
        resolve(d);
      };
    });
  const isBlack = (d: Uint8ClampedArray, i: number): boolean =>
    (d[i] ?? 0) + (d[i + 1] ?? 0) + (d[i + 2] ?? 0) < 24;
  const isRgb = (d: Uint8ClampedArray, i: number, rgb: Rgb): boolean =>
    rgb.every((v, k) => Math.abs((d[i + k] ?? 0) - v) <= 12);

  /** Toute l'image, un point sur deux dans chaque sens : combien ne montrent pas ce qu'il faut. */
  const judge = (
    d: Uint8ClampedArray,
    c: ICase,
  ): { read: number; bad: number; example?: string } => {
    const boxes = expected(c);
    let read = 0;
    let bad = 0;
    let example: string | undefined;
    for (let y = 0; y < H; y += 2)
      for (let x = 0; x < W; x += 2) {
        const on = boxes.findLast(
          ({ box: [l, t, r, b] }) => x >= l && x < r && y >= t && y < b,
        );
        read++;
        const i = (y * W + x) * 4;
        const good =
          on === undefined
            ? isBlack(d, i)
            : isRgb(d, i, SOURCES[on.id]?.rgb ?? [0, 0, 0]);
        if (good) continue;
        bad++;
        example ??= `${String(x)},${String(y)} : ${String(d[i])},${String(d[i + 1])},${String(d[i + 2])} (attendu ${on?.id ?? "black"})`;
      }
    return { read, bad, ...(example === undefined ? {} : { example }) };
  };

  // `films=1` : de vraies vidéos à la place des aplats (dans Safari, un canvas filmé coûte dix fois plus).
  const films = query.has("films");
  for (const [id, track] of tracks)
    mixer.add(
      id,
      films
        ? fromVideo(id === "red" || id === "blue" ? film : other)
        : fromTrack(track),
    );
  if (films) clearInterval(painting);
  await wait(1200);
  let bank = 0;
  const put = (c: ICase): void => {
    const name = `bench-${String((bank = 1 - bank))}`;
    const refusal = mixer.compose(name, layoutLayers(c.kind, c.ids, c.options));
    if (refusal !== null) throw new Error(`${c.name} : ${refusal}`);
    mixer.setPreview(name);
  };

  // 1. Chaque disposition : l'écran PRÊT, puis toute l'antenne.
  const cells: Record<string, unknown> = {};
  let wrong = 0;
  for (const c of only ? [] : CASES) {
    step(c.name);
    put(c);
    await wait(500);
    // Au milieu de ce qu'on voit de chaque case (la petite recouvre la grande).
    const boxes = expected(c);
    // Rendu dans la page, l'écran ne se lit qu'entre son dessin et son affichage : plusieurs essais.
    let readyCells = 0;
    for (let turn = 0; turn < 30 && readyCells < boxes.length; turn++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      full.drawImage(ready, 0, 0, W, H);
      const d = full.getImageData(0, 0, W, H).data;
      readyCells = boxes.filter(({ id, box: [l, t, r, b] }, k) => {
        const x = Math.round(
          k === 0 && c.kind === "corner" ? W / 2 : (l + r) / 2,
        );
        const y = Math.round((t + b) / 2);
        return isRgb(d, (y * W + x) * 4, SOURCES[id]?.rgb ?? [0, 0, 0]);
      }).length;
    }
    mixer.cut();
    await wait(400);
    const seen = judge(await grab(), c);
    wrong += seen.bad + (previewed ? boxes.length - readyCells : 0);
    cells[c.name] = {
      ...seen,
      readyCells: `${String(readyCells)}/${String(boxes.length)}`,
    };
  }

  // 2. D'une composition pleine à une autre : coupe, fondu, volet.
  const solid = (kind: LayoutKind, ids: readonly string[]): ICase => ({
    name: kind,
    kind,
    ids,
    options: { fit: "cover" },
  });
  const pass: Record<
    string,
    { outputs: number; maxGapMs: number; darkest: number }
  > = {};
  mixer.setDuration(1);
  put(solid("side", ["red", "green"]));
  await wait(300);
  mixer.cut();
  await wait(500);
  const next = [
    solid("grid", all),
    solid("side", ["blue", "yellow"]),
    solid("main", ["green", "red", "blue"]),
    solid("grid", all),
  ];
  // Les témoins : rien ne change, puis une coupe entre deux sources simples.
  const HOWS = ["cut", "mix", "wipe", "idle", "plain cut"] as const;
  for (const [i, how] of (only ? [] : HOWS).entries()) {
    step(`passage ${how}`);
    if (how === "plain cut") {
      mixer.cutTo("red");
      mixer.setPreview("green");
    } else put(next[i] ?? solid("grid", all));
    await wait(500);
    const seen = { ats: [] as number[], darkest: 255 };
    watch = seen;
    await wait(200);
    if (how === "cut" || how === "plain cut") mixer.cut();
    else if (how !== "idle") {
      mixer.setTransition(how);
      mixer.auto();
    }
    await wait(1400);
    watch = null;
    const gaps = seen.ats.slice(1).map((t, k) => t - (seen.ats[k] ?? t));
    pass[how] = {
      outputs: seen.ats.length,
      maxGapMs: Math.round(Math.max(...gaps) * 10) / 10,
      darkest: seen.darkest,
    };
  }
  mixer.setTransition("mix");

  if (query.has("noreader")) unread();
  // 3. La prise : chaque disposition deux secondes, un fondu entre les deux premières.
  step("prise");
  await context.resume();
  const sink = memorySink();
  const probed: unknown[] = [];
  new BroadcastChannel("probe").addEventListener("message", (e) =>
    probed.push(e.data),
  );
  const rec = createMp4Capture({
    sink,
    audio: { node: silence, context },
    video: mixer.output,
    videoBitrate: 8_000_000,
  });
  const shots = CASES.filter((_, i) => i !== 1 && i !== 6);
  put(nth(shots, 0, "dispositions de la prise"));
  await wait(500);
  mixer.cut();
  await wait(500);
  await rec.start();
  const t0 = performance.now();
  const toCheck: {
    t: number;
    name: string;
    points: { x: number; y: number; rgb: Rgb }[];
  }[] = [];
  for (const [i, c] of shots.entries()) {
    if (i > 0) {
      put(c);
      await wait(400);
      if (i === 1) {
        mixer.auto();
        await wait(1200);
      } else mixer.cut();
      await wait(300);
    }
    await wait(700);
    const boxes = expected(c);
    if (!films)
      toCheck.push({
        t: Math.round(performance.now() - t0) / 1000,
        name: c.name,
        points: boxes.map(({ id, box: [l, t, r, b] }, k) => ({
          x: Math.round(k === 0 && c.kind === "corner" ? W / 2 : (l + r) / 2),
          y: Math.round((t + b) / 2),
          rgb: SOURCES[id]?.rgb ?? [0, 0, 0],
        })),
      });
    await wait(700);
  }
  const r = await rec.stop();
  const file = `composition-${query.get("worker") === "0" ? "page" : "worker"}.mp4`;
  const sent = await fetch(`/upload/${file}`, {
    method: "PUT",
    body: sink.blob(),
  });

  // 4. Le coût, sur deux vidéos 1080p et deux aplats : 200 dessins par mesure.
  mixer.add("film", fromVideo(film));
  mixer.add("other", fromVideo(other));
  const cost: Record<string, unknown> = {};
  const measure = async (name: string): Promise<void> => {
    step(`coût ${name}`);
    await wait(600);
    const from = mixer.outputs;
    const t = performance.now();
    await wait(8200);
    const s = await mixer.stats();
    cost[name] = {
      outputsPerS:
        Math.round(
          ((mixer.outputs - from) * 10_000) / (performance.now() - t),
        ) / 10,
      drawMs: s?.drawMs ?? null,
      outputMs: s?.outputMs ?? null,
    };
  };
  if (!only) {
    mixer.cutTo("film");
    await measure("one source");
  }
  for (const c of only
    ? []
    : [
        solid("side", ["film", "other"]),
        solid("grid", ["film", "other", "red", "green"]),
      ]) {
    put(c);
    await wait(300);
    mixer.cut();
    await measure(`${c.kind}, ${String(c.ids.length)} sources`);
  }

  // 5. Tout rendu : aucune image ouverte.
  step("images rendues");
  clearInterval(painting);
  // Un lecteur à répétitions fait garder la dernière sortie : il part d'abord.
  unread();
  for (const id of [...tracks.keys(), "film", "other"]) mixer.remove(id);
  await wait(500);
  const end = { page: frames.open(), worker: await workerOpen() };
  const { inWorker, api } = mixer;
  mixer.close();
  await context.close();
  await wait(300);
  const closed = frames.open();

  return {
    ok:
      wrong === 0 &&
      sent.ok &&
      end.page === 0 &&
      end.worker === 0 &&
      closed === 0 &&
      // Une source simple en 4:3 a ses bandes noires : seul son écart compte.
      Object.entries(pass).every(
        ([how, p]) =>
          (how === "plain cut" || p.darkest >= 100) && p.maxGapMs <= 85,
      ),
    ...hidden(),
    inWorker,
    api,
    previewed,
    cells,
    passes: pass,
    probed,
    take: {
      frames: r.frames,
      dropped: r.droppedFrames,
      droppedBy: r.droppedBy,
      repeated: r.repeatedFrames,
      seconds: r.seconds,
    },
    cost,
    open: { end, afterClose: closed },
    file,
    toCheck,
  };
});
