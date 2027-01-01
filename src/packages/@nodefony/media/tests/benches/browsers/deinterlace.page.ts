// Le désentrelaceur : le shader contre son étalon, puis de vraies vidéos.
import {
  bwdifReference,
  createRenderer,
  deinterlace,
  keptParity,
} from "../../../src/web/video/deinterlace";
import type { IDeinterlaceHandle } from "../../../src/web/video/deinterlace";
import type { Case } from "./page";
import {
  check,
  note,
  readNumber,
  setVisibility,
  stageCanvas,
  stageVideo,
  until,
  wait,
} from "./page";

const W = 32;
const H = 32;

/** Trois images sans rapport : elles passent par toutes les branches du filtre. */
function picture(t: number): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(W * H * 4);
  let s = 17 + t;
  for (let i = 0; i < out.length; i++) {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
    out[i] = i % 4 === 3 ? 255 : s >>> 24;
  }
  return out;
}

const reference: Case = async () => {
  const frames = [picture(0), picture(1), picture(2)] as const;
  for (const webgl1 of [false, true]) {
    const canvas = stageCanvas(W, H);
    const options: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      preserveDrawingBuffer: true,
    };
    const gl = webgl1
      ? canvas.getContext("webgl", options)
      : canvas.getContext("webgl2", options);
    if (gl === null) throw new Error("pas de WebGL");
    const renderer = createRenderer(gl, !webgl1);
    if (renderer === null) throw new Error("le shader ne compile pas");
    renderer.resize(W, H);
    for (const f of frames) {
      renderer.upload(new ImageData(f, W, H), true);
      renderer.commit();
    }
    const raw = new Uint8Array(W * H * 4);
    let worst = 0;
    let wrong = 0;
    for (const order of ["tff", "bff"] as const)
      for (const second of [false, true])
        // 1 : avec l'image suivante ; 0 : sans attente.
        for (const age of [0, 1] as const) {
          const [prev, cur, next] =
            age === 1 ? frames : ([frames[1], frames[2], frames[2]] as const);
          const keep = keptParity(order, second);
          const want = bwdifReference(prev, cur, next, W, H, 4, keep, second);
          renderer.draw("bwdif", age, second, order, false);
          gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, raw);
          for (let y = 0; y < H; y++)
            for (let i = 0; i < W * 4; i++) {
              const got = raw[(H - 1 - y) * W * 4 + i] ?? 0;
              const gap = Math.abs(got - (want[y * W * 4 + i] ?? 0));
              if (gap > 0) wrong++;
              worst = Math.max(worst, gap);
            }
        }
    const name = webgl1 ? "WebGL 1" : "WebGL 2";
    check(`${name} : à l'octet près`, wrong === 0, { wrong, worst });
    check(`${name} : aucune erreur`, gl.getError() === 0, renderer.api);
    renderer.dispose();
  }
  await wait(0);
};

interface IPlay {
  video: HTMLVideoElement;
  canvas: HTMLCanvasElement;
  handle: IDeinterlaceHandle;
  failures: string[];
  /** Tours de boucle demandés par le pilote. */
  ticks: () => number;
}

async function play(name: string): Promise<IPlay> {
  const video = stageVideo(name);
  await video.play();
  const canvas = stageCanvas(W, H);
  // Le tampon gardé : la page le relit quand elle veut.
  canvas.getContext("webgl2", { alpha: false, preserveDrawingBuffer: true });
  let ticks = 0;
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) => {
    ticks++;
    return raf(callback);
  };
  const failures: string[] = [];
  const handle = deinterlace(video, canvas, {
    adaptive: false,
    onFailure: (why) => failures.push(why),
  });
  if (handle === null) throw new Error("pas de WebGL");
  await wait(2000);
  return { video, canvas, handle, failures, ticks: () => ticks };
}

const pause: Case = async () => {
  const p = await play("fields.mp4");
  const playing = p.handle.status();
  check(
    "les images passent",
    playing.frames >= 30 && playing.lit,
    playing.frames,
  );
  note("horloge", playing.clock);
  p.video.pause();
  await wait(700);
  const from = p.ticks();
  await wait(1000);
  check(
    "en pause, la boucle s'arrête",
    p.ticks() - from <= 2,
    p.ticks() - from,
  );
  p.video.currentTime = 4.5;
  await wait(1200);
  const n = readNumber(p.canvas);
  check("déplacement en pause : la bonne image", Math.abs(n - 112) <= 1, n);
  const again = p.ticks();
  await wait(700);
  check(
    "puis la boucle s'arrête encore",
    p.ticks() - again <= 2,
    p.ticks() - again,
  );
  const shown = p.handle.status().frames;
  await p.video.play();
  await wait(1500);
  const more = p.handle.status().frames - shown;
  check("la reprise relance les images", more >= 20, more);
  check("aucun échec", p.failures.length === 0, p.failures);
  p.handle.stop();
};

const zap: Case = async () => {
  const p = await play("fields.mp4");
  check("taille de départ", p.canvas.width === 640, [
    p.canvas.width,
    p.canvas.height,
  ]);
  const { frames } = p.handle.status();
  p.video.src = "/media/wide.mp4";
  await p.video.play();
  await wait(2000);
  const status = p.handle.status();
  check("le canvas suit la nouvelle source", p.canvas.height === 576, [
    p.canvas.width,
    p.canvas.height,
  ]);
  check(
    "les images passent",
    status.frames - frames >= 30,
    status.frames - frames,
  );
  check("horloge du navigateur", status.clock === "rvfc", status.clock);
  check("aucun échec", p.failures.length === 0, p.failures);
  p.handle.stop();
};

const hidden: Case = async () => {
  const p = await play("fields.mp4");
  const before = p.handle.status();
  await setVisibility("hidden");
  const from = p.ticks();
  await wait(3000);
  const away = p.ticks() - from;
  await setVisibility("visible");
  const back = p.handle.status();
  await until(() => !p.video.paused, 3000);
  await wait(4000);
  const status = p.handle.status();
  check("page cachée, la boucle se tait", away <= 2, away);
  check(
    "au retour, les images reprennent",
    status.frames - back.frames >= 60,
    status.frames - back.frames,
  );
  check("l'horloge n'a pas changé", status.clock === before.clock, [
    before.clock,
    status.clock,
  ]);
  check("l'image se lit", readNumber(p.canvas) >= 0, readNumber(p.canvas));
  check("aucun échec", p.failures.length === 0, p.failures);
  p.handle.stop();
};

export const cases = { reference, pause, zap, hidden };
