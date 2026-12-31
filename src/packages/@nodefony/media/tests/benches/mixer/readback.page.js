// La scène réelle (deux vidéos 1080p envoyées au GPU, un fondu) dans un
// Worker, et trois façons d'en tirer l'image : `new VideoFrame(canvas)`,
// `readPixels` bloquant, relecture ASYNCHRONE par tampons de pixels (anneau
// de 3, `fenceSync`) — l'option écartée (ADR D16, retirée de la lib en
// e7ffb48). 60 images par façon.
import { playVideos, stageCanvas, start } from "./page";

const { VideoFrame, Worker } = globalThis;

start(async () => {
  const videos = await playVideos("a.mp4", "b.mp4");
  const offscreen = stageCanvas(1920, 1080).transferControlToOffscreen();
  const worker = new Worker(new URL("./readback.worker.js", import.meta.url), {
    type: "module",
  });
  worker.postMessage({ canvas: offscreen }, [offscreen]);
  let running = true;
  videos.forEach((v, i) => {
    const on = () => {
      if (!running) return;
      const f = new VideoFrame(v, { timestamp: 0 });
      worker.postMessage({ i, f }, [f]);
      v.requestVideoFrameCallback(on);
    };
    v.requestVideoFrameCallback(on);
  });
  const r = await new Promise((resolve) =>
    worker.addEventListener("message", (e) => resolve(e.data), { once: true }),
  );
  running = false;
  worker.terminate();
  return r;
});
