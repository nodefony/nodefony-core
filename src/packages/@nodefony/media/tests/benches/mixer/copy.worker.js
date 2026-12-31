// Voir copy.page.js. 8 s de mesures, puis le résultat.
import { median, p95 } from "./stats";

const { VideoEncoder, VideoFrame, addEventListener, postMessage } = globalThis;

const T = { copyA: [], copyB: [], blend: [], make: [] };
let encoder = null;
let encoded = 0;
let frames = 0;
let skipped = 0;
let busy = false;
let t0 = 0;
let bufA = null;
let bufB = null;
let first = null;
let transferred = null;
let maxQueue = 0;

async function onMessage({ data: { fa, fb } }) {
  if (busy) {
    // Une copie déjà en cours : l'image est perdue, comptée.
    fa.close();
    fb.close();
    skipped++;
    return;
  }
  busy = true;
  if (t0 === 0) t0 = performance.now();
  first ??= {
    format: fa.format,
    coded: `${fa.codedWidth}×${fa.codedHeight}`,
    display: `${fa.displayWidth}×${fa.displayHeight}`,
    bytes: fa.allocationSize(),
  };
  // 1. Les points en mémoire centrale, au format natif de l'image.
  let t = performance.now();
  bufA ??= new Uint8Array(fa.allocationSize());
  const layout = await fa.copyTo(bufA);
  T.copyA.push(performance.now() - t);
  t = performance.now();
  bufB ??= new Uint8Array(fb.allocationSize());
  await fb.copyTo(bufB);
  T.copyB.push(performance.now() - t);
  // 2. Un fondu à 50 % en JS (borne haute ; du SIMD ferait mieux).
  t = performance.now();
  const out = new Uint8Array(bufA.length);
  const n = Math.min(bufA.length, bufB.length);
  for (let i = 0; i < n; i++) out[i] = (bufA[i] + bufB[i]) >> 1;
  T.blend.push(performance.now() - t);
  // 3. L'image de sortie, le tampon TRANSFÉRÉ (aucune copie).
  t = performance.now();
  const init = {
    format: fa.format,
    codedWidth: fa.codedWidth,
    codedHeight: fa.codedHeight,
    layout,
    timestamp: fa.timestamp,
  };
  let made;
  try {
    made = new VideoFrame(out, { ...init, transfer: [out.buffer] });
  } catch {
    made = new VideoFrame(out, init);
  }
  T.make.push(performance.now() - t);
  transferred = out.byteLength === 0;
  // 4. La charge d'à côté : un encodeur 1080p qui reçoit la source.
  if (encoder === null) {
    encoder = new VideoEncoder({
      output: () => encoded++,
      error: () => undefined,
    });
    encoder.configure({
      codec: "avc1.640028",
      width: fa.displayWidth,
      height: fa.displayHeight,
      bitrate: 2_500_000,
      latencyMode: "realtime",
      avc: { format: "avc" },
    });
  }
  maxQueue = Math.max(maxQueue, encoder.encodeQueueSize);
  // clone(), pas `new VideoFrame(fa, { timestamp })` : WebKit #335907.
  const direct = fa.clone();
  if (encoder.encodeQueueSize <= 12)
    encoder.encode(direct, { keyFrame: frames % 25 === 0 });
  direct.close();
  made.close();
  fa.close();
  fb.close();
  frames++;
  busy = false;
  if (performance.now() - t0 > 8000) {
    await encoder.flush().catch(() => undefined);
    const s = (performance.now() - t0) / 1000;
    postMessage({
      frames,
      dropped: skipped,
      fps: Math.round((frames / s) * 10) / 10,
      encoded,
      source: first,
      copyToMs: { med: median(T.copyA), p95: p95(T.copyA) },
      copyToBMs: median(T.copyB),
      blendJsMs: median(T.blend),
      frameMs: median(T.make),
      transferred,
      encoderQueueMax: maxQueue,
    });
    busy = true;
  }
}

addEventListener("message", (e) => void onMessage(e));
