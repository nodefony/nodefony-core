// Ce que coûterait un mélange HORS du GPU (WebAssembly, JS) : sortir les
// points de deux images 1080p (`copyTo`), les mélanger naïvement en JS, en
// refaire une image — pendant qu'un encodeur 1080p tourne. Le chiffre qui a
// écarté WebAssembly pour le mélange (ADR D16, compositeur étape 2).
import { playVideos, start } from "./page";

const { VideoFrame, Worker } = globalThis;

start(async () => {
  const [a, b] = await playVideos("a.mp4", "b.mp4");
  const worker = new Worker(new URL("./copy.worker.js", import.meta.url), {
    type: "module",
  });
  const result = new Promise((resolve) =>
    worker.addEventListener("message", (e) => resolve(e.data), { once: true }),
  );
  let running = true;
  const on = (_now, meta) => {
    if (!running) return;
    const timestamp = Math.round(meta.mediaTime * 1e6);
    const fa = new VideoFrame(a, { timestamp });
    const fb = new VideoFrame(b, { timestamp });
    worker.postMessage({ fa, fb }, [fa, fb]);
    a.requestVideoFrameCallback(on);
  };
  a.requestVideoFrameCallback(on);
  const r = await result;
  running = false;
  worker.terminate();
  return r;
});
