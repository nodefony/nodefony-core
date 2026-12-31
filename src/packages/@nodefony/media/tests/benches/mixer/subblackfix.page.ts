// Diagnostic (ADR D19) : le contournement du défaut du codeur matériel de
// Chrome (des images I420 après une image RGB passent par du RGB). Chaque
// scénario est une suite de segments ; un segment ouvre un codeur neuf. Le
// flux (Annex B) est déposé au lanceur ; la description (`avcC`) de chaque
// codeur est rendue en hexadécimal, pour la comparer.
import { pluge } from "../../../src/generate/index";
import { start } from "./page";

const W = 1920;
const H = 1080;
/** I : le PLUGE en I420 ; R : une image RGB (BGRX) ; | : un codeur neuf. */
const ALL = ["I", "RI", "IRI", "IR|I", "R|I"];
// `?s=R|I&a=prefer-hardware` : un seul scénario (une page neuve chacun).
const q = new URLSearchParams(location.search);
const SCENARIOS = q.get("s")?.split(",") ?? ALL;
const ACCELS: readonly HardwareAcceleration[] =
  q.get("a") === "prefer-hardware"
    ? ["prefer-hardware"]
    : ["prefer-hardware", "prefer-software"];

const hex = (b: AllowSharedBufferSource | undefined): string => {
  if (b === undefined) return "";
  const u = ArrayBuffer.isView(b)
    ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength)
    : new Uint8Array(b);
  return Array.from(u, (x) => x.toString(16).padStart(2, "0")).join("");
};

start(async () => {
  const img = pluge({ width: W, height: H });
  const rgb = new Uint8Array(W * H * 4).fill(40);
  const frameOf = (kind: string, i: number): VideoFrame =>
    kind === "R"
      ? new VideoFrame(rgb, {
          format: "BGRX",
          codedWidth: W,
          codedHeight: H,
          timestamp: i * 40_000,
        })
      : new VideoFrame(img.data, {
          format: "I420",
          codedWidth: W,
          codedHeight: H,
          timestamp: i * 40_000,
          layout: [...img.layout],
          colorSpace: img.colorSpace,
        });
  const out: Record<string, unknown> = {};
  for (const accel of ACCELS) {
    for (const scenario of SCENARIOS) {
      const segments = scenario.split("|");
      const stream: Uint8Array<ArrayBuffer>[] = [];
      const descriptions: string[] = [];
      let i = 0;
      for (const seg of segments) {
        for (const format of ["annexb", "avc"] as const) {
          const enc = new VideoEncoder({
            output: (c, meta) => {
              if (format === "avc") {
                const d = hex(meta?.decoderConfig?.description);
                if (d !== "" && !descriptions.includes(d)) descriptions.push(d);
                return;
              }
              const b = new Uint8Array(c.byteLength);
              c.copyTo(b);
              stream.push(b);
            },
            error: (e) => {
              out[`${accel} ${scenario}`] = e.message;
            },
          });
          enc.configure({
            codec: "avc1.640028",
            width: W,
            height: H,
            bitrate: 8_000_000,
            framerate: 25,
            hardwareAcceleration: accel,
            avc: { format },
          });
          let j = i;
          // Chaque lettre du segment : 5 images.
          for (const kind of seg)
            for (let k = 0; k < 5; k++, j++) {
              const f = frameOf(kind, j);
              enc.encode(f, { keyFrame: j === i });
              f.close();
            }
          await enc.flush();
          enc.close();
          if (format === "avc") i = j;
        }
      }
      const name = `fix-${accel}-${scenario.replace("|", "_")}.h264`;
      const r = await fetch(`/upload/${name}`, {
        method: "PUT",
        body: new Blob(stream),
      });
      out[`${accel} ${scenario}`] = {
        file: r.ok ? name : r.status,
        descriptions,
      };
    }
  }
  return out;
});
