// Voir compose.page.js.
import { createFader, pace } from "./fader";
import { median, p95 } from "./stats";

const { VideoFrame, addEventListener, postMessage } = globalThis;

const s = { got: 0, up: [], draw: [], out: [], late: [], err: [] };
const latest = [null, null];
const fresh = [false, false];

function run(canvas, kind, emit) {
  let t0 = 0;
  let draw;
  if (kind === "2d") {
    const ctx = canvas.getContext("2d", { alpha: false });
    draw = (mix) => {
      const [a, b] = latest;
      if (a !== null) {
        ctx.globalAlpha = 1;
        ctx.drawImage(a, 0, 0, canvas.width, canvas.height);
      }
      if (b !== null) {
        ctx.globalAlpha = mix;
        ctx.drawImage(b, 0, 0, canvas.width, canvas.height);
      }
    };
  } else {
    const fader = createFader(
      canvas.getContext("webgl2", { alpha: false, antialias: false }),
    );
    draw = (mix) => {
      for (let i = 0; i < 2; i++) {
        if (!fresh[i] || latest[i] === null) continue;
        fader.upload(i, latest[i]);
        fresh[i] = false;
      }
      s.up.push(performance.now() - t0);
      fader.draw(mix);
    };
  }
  pace((now) => {
    t0 = performance.now();
    draw(0.5 + 0.5 * Math.sin(now / 1000));
    const t2 = performance.now();
    s.draw.push(t2 - t0);
    if (!emit) return;
    try {
      const frame = new VideoFrame(canvas, {
        timestamp: Math.round(now * 1000),
      });
      s.out.push(performance.now() - t2);
      postMessage({ frame }, [frame]);
    } catch (e) {
      if (s.err.length < 5) s.err.push(String(e));
    }
  }, s.late);
}

addEventListener("message", ({ data }) => {
  if (data.canvas !== undefined) run(data.canvas, data.kind, data.emit);
  else if (data.f !== undefined) {
    s.got++;
    latest[data.i]?.close();
    latest[data.i] = data.f;
    fresh[data.i] = true;
  } else if (data.stats)
    postMessage({
      stats: {
        receivedFrames: s.got,
        uploadMs: median(s.up),
        drawMs: median(s.draw),
        outputMs: median(s.out),
        lateP95Ms: p95(s.late),
        lateMaxMs: Math.round(Math.max(0, ...s.late) * 10) / 10,
        sizes: latest.map(
          (f) =>
            f &&
            `${f.codedWidth}×${f.codedHeight} → ${f.displayWidth}×${f.displayHeight}`,
        ),
        errors: s.err,
      },
    });
});
