// L'incrustation (ADR D16) : une source en petit sur l'antenne, relue AUX
// PIXELS de la sortie du mélangeur — sa place dans chaque coin, l'antenne
// intacte autour, le fondu au noir par-dessus, sa disparition quand elle passe
// plein écran — puis les autres calques (côte à côte, translucide, image
// coupée) — et la cadence, sans et avec elle.
//
// Requête : worker=0 (rendu dans la page).
import {
  createMixer,
  fromTrack,
  fromVideo,
} from "../../../src/web/mixer/index";
import { cornerLayer, gridLayers } from "../../../src/switcher/index";
import type { LayerCorner } from "../../../src/switcher/index";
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

start(async () => {
  const frames = countFrames();
  const open = (): number => frames.open();
  // Le Worker du mélangeur, remplacé par son double qui compte ses images.
  const workerOpen = countedWorker(
    () =>
      new Worker(new URL("./count.worker.ts", import.meta.url), {
        type: "module",
        name: "nodefony-mixer",
      }),
  );
  // La page cachée pendant la mesure : le navigateur peut arrêter les vidéos.
  const hidden = watchHidden();
  // La cadence se mesure sur de vraies vidéos : un canvas repeint par un
  // minuteur de la page ne tient pas 25 images/s, même sans incrustation.
  const videos = await playVideos("a.mp4", "b.mp4");
  const film = nth(videos, 0, "vidéos");
  const insetVideo = nth(videos, 1, "vidéos");
  // Les pixels, sur des aplats, pas la mire : elle contient toutes les couleurs.
  const tvScene = stageCanvas(W, H);
  const scene = stageCanvas(640, 360);
  const tvCtx = tvScene.getContext("2d");
  const ctx = scene.getContext("2d");
  const small = document.createElement("canvas");
  small.width = W;
  small.height = H;
  const look = small.getContext("2d", { willReadFrequently: true });
  if (tvCtx === null || ctx === null || look === null)
    throw new Error("canvas 2D absent");
  let n = 0;
  const painting = setInterval(() => {
    tvCtx.fillStyle = "#04c";
    tvCtx.fillRect(0, 0, W, H);
    tvCtx.fillStyle = "#fff";
    tvCtx.fillRect((n * 8) % W, H / 2, 20, 20);
    ctx.fillStyle = "#c0c";
    ctx.fillRect(0, 0, 640, 360);
    // Un point qui bouge, loin du centre : l'image change à chaque fois.
    ctx.fillStyle = "#fff";
    ctx.fillRect((n++ * 8) % 640, 0, 20, 20);
    // Une bande en BAS : ce que `crop` doit trouver là.
    ctx.fillStyle = "#0c0";
    ctx.fillRect(0, 324, 640, 36);
  }, 40);
  const tv = tvScene.captureStream(25).getVideoTracks().at(0);
  const track = scene.captureStream(25).getVideoTracks().at(0);
  if (tv === undefined || track === undefined)
    throw new Error("piste du canvas absente");

  step("mélangeur");
  const mixer = await createMixer({
    canvas: stageCanvas(640, 360),
    worker: query.get("worker") !== "0",
  });
  const faults: string[] = [];
  mixer.on("fault", (f) =>
    faults.push(`${f.id}:${String(f.fault)}:${String(f.cause)}`),
  );
  let outputs = 0;
  let ask: ((px: string[]) => void) | null = null;
  let points: readonly (readonly [number, number])[] = [];
  mixer.output.subscribe((frame) => {
    outputs++;
    const done = ask;
    if (done !== null) {
      ask = null;
      look.drawImage(frame, 0, 0, W, H);
      done(
        points.map(([x, y]) => {
          const [r = 0, g = 0, b = 0] = look.getImageData(x, y, 1, 1).data;
          if (r > 150 && b > 150 && g < 70) return "cam";
          if (r + g + b < 30) return "black";
          if (g > 150 && r < 90 && b < 90) return "green";
          if (r > 70 && r < 135 && b > 150 && g < 70) return "mixed";
          return b > 150 && r < 70 ? "tv" : `${r},${g},${b}`;
        }),
      );
    }
    frame.close();
  });
  /** Ce que montrent ces points de la prochaine sortie. */
  let asked = 0;
  const at = (...p: (readonly [number, number])[]): Promise<string> =>
    new Promise((resolve) => {
      step(`lecture ${String(++asked)}`);
      points = p;
      const none = setTimeout(() => {
        ask = null;
        resolve("aucune sortie");
      }, 3000);
      ask = (px) => {
        clearTimeout(none);
        resolve(px.join(" "));
      };
    });
  const rate = async (ms: number): Promise<number> => {
    const from = outputs;
    const t = performance.now();
    await wait(ms);
    return ((outputs - from) * 1000) / (performance.now() - t);
  };

  mixer.add("tv", fromTrack(tv));
  mixer.add("cam", fromTrack(track));
  await wait(1500);

  // Le milieu de sa place dans chaque coin (30 %, marge de 4 %), et juste dehors.
  const x = { l: 77 + 288, r: W - 77 - 288 };
  const y = { t: 43 + 162, b: H - 43 - 162 };
  const middle: Readonly<Record<LayerCorner, readonly [number, number]>> = {
    tl: [x.l, y.t],
    tr: [x.r, y.t],
    bl: [x.l, y.b],
    br: [x.r, y.b],
  };
  const seen: Record<string, string> = {};
  const fps: Record<string, number> = {};
  const all = [middle.tl, middle.tr, middle.bl, middle.br] as const;
  seen.without = await at(...all);
  const order = ["tl", "tr", "bl", "br"] as const;
  for (const corner of order) {
    mixer.setLayers([cornerLayer("cam", corner, 0.3)]);
    await wait(400);
    seen[corner] = await at(...all);
  }
  // Ses bords : 10 px dedans, 10 px dehors, à gauche et en haut du coin bas droit.
  seen.edges = await at(
    [W - 77 - 576 + 10, y.b],
    [W - 77 - 576 - 10, y.b],
    [x.r, H - 43 - 324 + 10],
    [x.r, H - 43 - 324 - 10],
  );
  const resting = mixer.resting("cam");
  // Au noir complet, plus rien ne sort (rien ne change) : la dernière image lue.
  mixer.fadeToBlack();
  const sinceBlack = performance.now();
  let endless: unknown;
  for (let more = true; more;) {
    const px = await at(...all);
    more = px !== "aucune sortie";
    if (more) seen.black = px;
    // Il doit s'arrêter : des sorties sans fin sont un défaut, dit avec l'état.
    if (performance.now() - sinceBlack > 10_000) {
      endless = { px, state: mixer.state, stats: await mixer.stats() };
      break;
    }
  }
  mixer.fadeToBlack();
  await wait(1400);
  mixer.cut();
  await wait(400);
  seen.fullScreen = await at(...all);
  const cleared = mixer.state.layers.length === 0;
  mixer.cut();
  await wait(400);
  seen.back = await at(...all);
  // Côte à côte : la moitié gauche, la droite, le fond noir au-dessus.
  mixer.setLayers(gridLayers(["tv", "cam"]));
  await wait(400);
  seen.sideBySide = await at([480, 400], [1440, 540], [480, 100], [1440, 1000]);
  const whole = { x: 0, y: 0, w: 1, h: 1 };
  const layer = { id: "a", source: "cam", rect: whole, opacity: 1 };
  mixer.setLayers([{ ...layer, opacity: 0.5 }]);
  await wait(400);
  seen.translucent = await at(...all);
  mixer.setLayers([
    { ...layer, crop: { x: 0, y: 0.92, w: 1, h: 0.06 }, fit: "cover" },
  ]);
  await wait(400);
  seen.cropped = await at(...all);
  mixer.setLayers([]);
  await wait(400);
  seen.removed = await at(...all);
  // La cadence, sur les vidéos.
  step("cadence sans");
  clearInterval(painting);
  mixer.remove("cam");
  mixer.add("film", fromVideo(film));
  mixer.add("inset", fromVideo(insetVideo));
  mixer.setPreview("film");
  mixer.cut();
  mixer.remove("tv");
  await wait(1500);
  // Ce que le navigateur montre des vidéos : si lui s'arrête, le mélangeur n'y est pour rien.
  const shown = [0, 0];
  videos.forEach((v, i) => {
    const count = (): void => {
      shown[i] = (shown[i] ?? 0) + 1;
      v.requestVideoFrameCallback(count);
    };
    v.requestVideoFrameCallback(count);
  });
  const played = performance.now();
  const first = await mixer.stats();
  /** La cadence de la sortie, et ce que le navigateur montre de la vidéo d'antenne pendant ce temps. */
  const cadence = async (): Promise<readonly [number, number]> => {
    const from = shown[0] ?? 0;
    const t = performance.now();
    const out = await rate(6000);
    const seenFps = (((shown[0] ?? 0) - from) * 1000) / (performance.now() - t);
    return [out, Math.round(seenFps * 10) / 10];
  };
  const onAir = { without: 0, with: 0 };
  [fps.without, onAir.without] = await cadence();
  step("comptes sans");
  const alone = await mixer.stats();
  step("cadence avec");
  mixer.setLayers([cornerLayer("inset", "br", 0.3)]);
  await wait(1000);
  const before = await mixer.stats();
  const held = { page: 0, worker: 0 };
  const holding = setInterval(() => {
    held.page = Math.max(held.page, open());
    void workerOpen().then((w) => {
      held.worker = Math.max(held.worker, w);
    });
  }, 200);
  [fps.with, onAir.with] = await cadence();
  clearInterval(holding);
  const after = await mixer.stats();
  const span = (performance.now() - played) / 1000;
  const ids = ["film", "inset"];
  // Montrées par le navigateur, puis REÇUES par le mélangeur (par seconde) :
  // montrées sans être reçues, c'est la lib ; ni l'un ni l'autre, la vidéo.
  const perVideo = videos.map((v, i) => ({
    shown: Math.round(((shown[i] ?? 0) / span) * 10) / 10,
    received:
      Math.round(
        (((after?.received[ids[i] ?? ""] ?? 0) -
          (first?.received[ids[i] ?? ""] ?? 0)) /
          span) *
          10,
      ) / 10,
    paused: v.paused,
    timeS: Math.round(v.currentTime * 10) / 10,
  }));
  const inWorker = mixer.inWorker;
  // Les images ouvertes, dans la page et dans le Worker : pendant (l'antenne
  // et l'incrustée gardées, la sortie en route), puis toutes les sources
  // retirées — aucune (le Worker se ferme avec le mélangeur : compté avant).
  step("images rendues");
  mixer.remove("film");
  mixer.remove("inset");
  await wait(500);
  const images = {
    during: held,
    end: { page: open(), worker: await workerOpen() },
  };
  mixer.close();
  await wait(300);
  const closed = open();

  const expected: Readonly<Record<string, string>> = {
    without: "tv tv tv tv",
    tl: "cam tv tv tv",
    tr: "tv cam tv tv",
    bl: "tv tv cam tv",
    br: "tv tv tv cam",
    edges: "cam tv cam tv",
    black: "black black black black",
    fullScreen: "cam cam cam cam",
    back: "tv tv tv tv",
    sideBySide: "tv cam black black",
    translucent: "mixed mixed mixed mixed",
    cropped: "green green green green",
    removed: "tv tv tv tv",
  };
  const wrong = Object.entries(expected).filter(([k, v]) => seen[k] !== v);
  return {
    ok:
      wrong.length === 0 &&
      endless === undefined &&
      cleared &&
      !resting &&
      // Ce qu'elle coûte : la cadence avec elle contre la cadence sans.
      fps.with > fps.without - 1.5 &&
      fps.without > 20 &&
      images.end.page === 0 &&
      images.end.worker === 0 &&
      closed === 0,
    // Cachée, le navigateur arrête les vidéos : le passage ne dit rien du mélangeur.
    ...hidden(),
    ...(endless === undefined ? {} : { endlessBlack: endless }),
    inWorker,
    wrong: wrong.map(([k, v]) => `${k} : ${seen[k] ?? "?"} (attendu ${v})`),
    fps,
    // La vidéo d'antenne, montrée par le navigateur dans les mêmes fenêtres.
    programShownFps: onAir,
    drawMs: { without: alone?.drawMs ?? null, with: after?.drawMs ?? null },
    // L'image de sortie tirée du canvas, et le trajet d'une image de la page au cœur.
    outputMs: {
      without: alone?.outputMs ?? null,
      with: after?.outputMs ?? null,
    },
    inMs: after?.inMs ?? null,
    videos: perVideo,
    images,
    faults,
    direct: (after?.direct ?? 0) - (before?.direct ?? 0),
  };
});
