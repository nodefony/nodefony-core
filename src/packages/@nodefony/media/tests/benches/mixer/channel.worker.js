// Voir channel.page.js. Rôle `send` : 100 images 1080p (canvas 2D) à 25 i/s,
// datées de l'époque (µs). Rôle `recv` : les compte et mesure la latence.
import { median } from "./stats";

const { OffscreenCanvas, VideoFrame, addEventListener, postMessage } =
  globalThis;

const N = 100;
const latency = [];
let received = 0;

function send(port, via, mode) {
  const canvas = new OffscreenCanvas(1920, 1080);
  const g = canvas.getContext("2d");
  const t0 = performance.now();
  let n = 0;
  const tick = () => {
    if (n >= N) {
      postMessage({
        report: { sent: n, ms: Math.round(performance.now() - t0) },
      });
      return;
    }
    g.fillStyle = `hsl(${n},50%,50%)`;
    g.fillRect(0, 0, 1920, 1080);
    const timestamp = Math.round(
      (performance.timeOrigin + performance.now()) * 1000,
    );
    let f = new VideoFrame(canvas, { timestamp });
    if (mode === "clone") {
      const c = f.clone();
      f.close();
      f = c;
    } else if (mode === "reframe") {
      const c = new VideoFrame(f, { timestamp });
      f.close();
      f = c;
    } else if (mode === "buffer") {
      f.close();
      f = new VideoFrame(new Uint8Array(1920 * 1080 * 4), {
        format: "RGBX",
        codedWidth: 1920,
        codedHeight: 1080,
        timestamp,
      });
    }
    if (via === "self") postMessage({ frame: f }, [f]);
    else port.postMessage({ frame: f }, [f]);
    n++;
    setTimeout(tick, Math.max(0, t0 + n * 40 - performance.now()));
  };
  tick();
}

function take(frame) {
  received++;
  latency.push(
    performance.timeOrigin + performance.now() - frame.timestamp / 1000,
  );
  frame.close();
}

addEventListener("message", ({ data }) => {
  if (data.role === "send") send(data.port, data.via, data.mode);
  else if (data.role === "recv") {
    data.port.addEventListener("message", (e) => take(e.data.frame));
    data.port.start();
  } else if (data.role === "report")
    postMessage({
      received: {
        count: received,
        latencyMs: {
          med: median(latency),
          max: Math.round(Math.max(0, ...latency) * 10) / 10,
        },
      },
    });
  else if (data.frame !== undefined) take(data.frame);
});
