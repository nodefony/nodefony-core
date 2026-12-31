// Voir encoder.page.js. Rôle `make` : fait des images WebGL à 25 i/s et les
// rend à la page. Rôle `encode` : les fait lui-même (gl, 2d, cpu) ou les
// reçoit, et les encode.
import { median } from "./stats";

const { VideoEncoder, VideoFrame, addEventListener, postMessage } = globalThis;

const SECONDS = 10;
let encoder = null;
let sent = 0;
let out = 0;
let maxQueue = 0;
let dropped = 0;
let t0 = 0;
let cap = false;
let finished = false;
const makeMs = [];
const encodeMs = [];

/** 25 i/s calées sur l'horloge (un retard ne s'accumule pas). */
function every40(step) {
  const t = performance.now();
  let next = t;
  const tick = () => {
    if (performance.now() - t > SECONDS * 1000 + 500) return;
    step();
    next += 40;
    setTimeout(tick, Math.max(0, next - performance.now()));
  };
  tick();
}

function encode(frame) {
  let f = frame;
  if (cap) {
    f = new VideoFrame(frame, { timestamp: frame.timestamp });
    frame.close();
  }
  maxQueue = Math.max(maxQueue, encoder.encodeQueueSize);
  if (encoder.encodeQueueSize > 12) {
    f.close();
    dropped++;
    return;
  }
  const a = performance.now();
  encoder.encode(f, { keyFrame: sent % 25 === 0 });
  encodeMs.push(performance.now() - a);
  f.close();
  sent++;
}

async function finish(src, W, H) {
  if (finished) return;
  finished = true;
  const s = (performance.now() - t0) / 1000;
  await encoder.flush().catch(() => undefined);
  postMessage({
    done: true,
    src,
    size: `${W}×${H}`,
    sentFps: Math.round((sent / s) * 10) / 10,
    outputFps: Math.round((out / s) * 10) / 10,
    dropped,
    queueMax: maxQueue,
    frameMs: median(makeMs),
    encodeCallMs: median(encodeMs),
  });
}

async function onMessage({ data: m }) {
  if (m.role === "make") {
    const gl = m.canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
    });
    let n = 0;
    every40(() => {
      n++;
      gl.clearColor((n % 25) / 25, 0.3, 0.6, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const made = new VideoFrame(m.canvas, { timestamp: n * 40_000 });
      postMessage({ made }, [made]);
    });
    return;
  }
  if (m.role === "encode") {
    const { src, W, H, canvas } = m;
    cap = m.cap;
    encoder = new VideoEncoder({
      output: () => out++,
      error: (e) => postMessage({ error: String(e) }),
    });
    encoder.configure({
      codec: "avc1.640028",
      width: W,
      height: H,
      bitrate: Math.round(W * H * 3),
      latencyMode: "realtime",
      avc: { format: "avc" },
    });
    t0 = performance.now();
    if (src === "video" || src === "relay") {
      setTimeout(() => void finish(src, W, H), SECONDS * 1000);
      return;
    }
    const ctx =
      src === "gl"
        ? canvas.getContext("webgl2", { alpha: false, antialias: false })
        : src === "2d"
          ? canvas.getContext("2d")
          : null;
    let n = 0;
    every40(() => {
      if (performance.now() - t0 > SECONDS * 1000) {
        void finish(src, W, H);
        return;
      }
      n++;
      if (src === "gl") {
        ctx.clearColor((n % 25) / 25, 0.3, 0.6, 1);
        ctx.clear(ctx.COLOR_BUFFER_BIT);
      } else if (src === "2d") {
        ctx.fillStyle = `hsl(${n * 7},60%,50%)`;
        ctx.fillRect(0, 0, W, H);
      }
      const a = performance.now();
      const f =
        src === "cpu"
          ? new VideoFrame(new Uint8Array((W * H * 3) / 2).fill(n & 255), {
              format: "I420",
              codedWidth: W,
              codedHeight: H,
              timestamp: n * 40_000,
            })
          : new VideoFrame(canvas, { timestamp: n * 40_000 });
      makeMs.push(performance.now() - a);
      encode(f);
    });
    return;
  }
  if (m.frame !== undefined) {
    if (finished) m.frame.close();
    else encode(m.frame);
  }
}

addEventListener("message", (e) => void onMessage(e));
