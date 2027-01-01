// Diagnostic (ADR D19) : un encodeur H.264 de WebCodecs garde-t-il le
// « sous le noir » (Y 12, le −2 % du PLUGE) ? Le PLUGE de la lib encodé tel
// quel, matériel puis logiciel, déposé au lanceur, relu par ffmpeg.
import { pluge } from "../../../src/generate/index";
import { start } from "./page";

const W = 1920;
const H = 1080;

start(async () => {
  const img = pluge({ width: W, height: H });
  const out: Record<string, unknown> = {};
  // Une image RGB (BGRX), comme un fondu dessiné par le mélangeur.
  const rgb = new Uint8Array(W * H * 4).fill(40);
  // L'ordre des images : I = le PLUGE en I420, R = une image RGB. « IRI » :
  // celui d'une prise (la mire, un fondu dessiné, le PLUGE).
  const cases = [
    ["prefer-hardware", "I"],
    ["prefer-software", "I"],
    ["prefer-hardware", "RI"],
    ["prefer-software", "RI"],
    ["prefer-hardware", "IRI"],
    ["prefer-software", "IRI"],
  ] as const;
  for (const [accel, order] of cases) {
    const isRgb = (i: number): boolean =>
      order === "RI" ? i < 5 : order === "IRI" ? i >= 5 && i < 10 : false;
    const tag = `${accel}-${order}`;
    const config: VideoEncoderConfig = {
      codec: "avc1.640028",
      width: W,
      height: H,
      bitrate: 8_000_000,
      framerate: 25,
      hardwareAcceleration: accel,
      avc: { format: "annexb" },
    };
    const support = await VideoEncoder.isConfigSupported(config);
    if (support.supported !== true) {
      out[tag] = "non pris en charge";
      continue;
    }
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    const enc = new VideoEncoder({
      output: (c) => {
        const b = new Uint8Array(c.byteLength);
        c.copyTo(b);
        chunks.push(b);
      },
      error: (e) => {
        out[tag] = e.message;
      },
    });
    enc.configure(config);
    for (let i = 0; i < 25; i++) {
      const f = isRgb(i)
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
      enc.encode(f, { keyFrame: i === 0 });
      f.close();
    }
    await enc.flush();
    enc.close();
    const name = `pluge-${tag}.h264`;
    const r = await fetch(`/upload/${name}`, {
      method: "PUT",
      body: new Blob(chunks),
    });
    out[name] = r.ok ? "déposé" : r.status;
  }
  return out;
});
