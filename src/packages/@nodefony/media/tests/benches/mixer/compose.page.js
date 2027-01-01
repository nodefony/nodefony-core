// Où dessiner l'antenne : WebGL 2 dans un Worker (`mode=worker`, le choix de
// la lib), canvas 2D dans un Worker (`worker2d`), WebGL 2 dans la page
// (`main`) ; `emit=1` tire en plus une image de sortie à chaque tour. Deux
// vidéos 1080p en fondu à 25 i/s pendant 12 s : coût de chaque étape, retard
// de la cadence, régularité de la page (`requestAnimationFrame`).
import { createFader, pace } from "./fader";
import { playVideos, query, stageCanvas, start, wait } from "./page";
import { median, p95 } from "./stats";

const { VideoFrame, Worker, requestAnimationFrame } = globalThis;

const mode = query.get("mode") ?? "worker";
const emit = query.get("emit") === "1";

start(async () => {
  const videos = await playVideos("a.mp4", "b.mp4");
  const canvas = stageCanvas(1920, 1080);
  const m = { wrap: [], raf: [], up: [], draw: [], out: [], late: [] };
  let back = 0;
  let running = true;
  let last = 0;
  const raf = (t) => {
    if (last) m.raf.push(t - last);
    last = t;
    if (running) requestAnimationFrame(raf);
  };
  requestAnimationFrame(raf);
  let worker = null;
  let stop = () => undefined;
  if (mode === "main") {
    const fader = createFader(
      canvas.getContext("webgl2", { alpha: false, antialias: false }),
    );
    const fresh = [false, false];
    videos.forEach((v, i) => {
      const on = () => {
        fresh[i] = true;
        if (running) v.requestVideoFrameCallback(on);
      };
      v.requestVideoFrameCallback(on);
    });
    stop = pace((now) => {
      const t0 = performance.now();
      videos.forEach((v, i) => {
        if (!fresh[i]) return;
        fader.upload(i, v);
        fresh[i] = false;
      });
      const t1 = performance.now();
      fader.draw(0.5 + 0.5 * Math.sin(now / 1000));
      const t2 = performance.now();
      m.up.push(t1 - t0);
      m.draw.push(t2 - t1);
      if (emit) {
        const f = new VideoFrame(canvas, { timestamp: Math.round(now * 1000) });
        m.out.push(performance.now() - t2);
        f.close();
        back++;
      }
    }, m.late);
  } else {
    const offscreen = canvas.transferControlToOffscreen();
    worker = new Worker(new URL("./compose.worker.js", import.meta.url), {
      type: "module",
    });
    worker.addEventListener("message", ({ data }) => {
      if (data.frame === undefined) return;
      back++;
      data.frame.close();
    });
    worker.postMessage(
      {
        canvas: offscreen,
        emit,
        kind: mode === "worker2d" ? "2d" : "gl",
      },
      [offscreen],
    );
    videos.forEach((v, i) => {
      const on = () => {
        if (!running) return;
        const t0 = performance.now();
        const f = new VideoFrame(v);
        m.wrap.push(performance.now() - t0);
        worker.postMessage({ i, f }, [f]);
        v.requestVideoFrameCallback(on);
      };
      v.requestVideoFrameCallback(on);
    });
  }
  await wait(12_000);
  const inWorker =
    worker === null
      ? null
      : await new Promise((resolve) => {
          worker.addEventListener("message", ({ data }) => {
            if (data.stats !== undefined) resolve(data.stats);
          });
          worker.postMessage({ stats: true }, []);
        });
  running = false;
  stop();
  worker?.terminate();
  return {
    mode,
    emit,
    page: {
      wrapMs: median(m.wrap),
      rafMs: { med: median(m.raf), p95: p95(m.raf) },
      outputFrames: back,
      uploadMs: median(m.up),
      drawMs: median(m.draw),
      outputMs: median(m.out),
      lateP95Ms: p95(m.late),
    },
    worker: inWorker,
  };
});
