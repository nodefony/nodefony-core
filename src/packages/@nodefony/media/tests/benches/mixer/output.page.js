// Tirer l'image de sortie d'un canvas WebGL 1080p, dans un Worker :
// `new VideoFrame(canvas)` (ce que fait le mélangeur) contre
// `createImageBitmap`. Mesure la part BLOQUANTE de chaque appel.
import { stageCanvas, start } from "./page";

const { Worker } = globalThis;

start(async () => {
  const offscreen = stageCanvas(1920, 1080).transferControlToOffscreen();
  const worker = new Worker(new URL("./output.worker.js", import.meta.url), {
    type: "module",
  });
  worker.postMessage({ canvas: offscreen }, [offscreen]);
  const r = await new Promise((resolve) =>
    worker.addEventListener("message", (e) => resolve(e.data), { once: true }),
  );
  worker.terminate();
  return r;
});
