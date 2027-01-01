// Voir output.page.js. 30 essais espacés de 40 ms, puis 10 rafales de trois.
import { mediansOf } from "./stats";

const { VideoFrame, addEventListener, createImageBitmap, postMessage } =
  globalThis;

const pause = () => new Promise((resolve) => setTimeout(resolve, 40));

async function onMessage({ data: { canvas } }) {
  const gl = canvas.getContext("webgl2");
  const r = {
    videoFrameMs: [],
    bitmapCallMs: [],
    bitmapTotalMs: [],
    videoFrameFromBitmapMs: [],
    threeBitmapsMs: [],
  };
  for (let i = 0; i < 30; i++) {
    gl.clearColor(Math.random(), 0.5, 0.2, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    let t = performance.now();
    const f = new VideoFrame(canvas, { timestamp: i });
    r.videoFrameMs.push(performance.now() - t);
    f.close();
    gl.clear(gl.COLOR_BUFFER_BIT);
    t = performance.now();
    const pending = createImageBitmap(canvas);
    r.bitmapCallMs.push(performance.now() - t);
    const bitmap = await pending;
    r.bitmapTotalMs.push(performance.now() - t);
    t = performance.now();
    const g = new VideoFrame(bitmap, { timestamp: i });
    r.videoFrameFromBitmapMs.push(performance.now() - t);
    g.close();
    bitmap.close();
    await pause();
  }
  // En flux : trois relectures lancées coup sur coup.
  for (let i = 0; i < 10; i++) {
    gl.clear(gl.COLOR_BUFFER_BIT);
    const t = performance.now();
    const bitmaps = await Promise.all([
      createImageBitmap(canvas),
      createImageBitmap(canvas),
      createImageBitmap(canvas),
    ]);
    r.threeBitmapsMs.push(performance.now() - t);
    for (const b of bitmaps) b.close();
    await pause();
  }
  postMessage(mediansOf(r));
}

addEventListener("message", (e) => void onMessage(e));
