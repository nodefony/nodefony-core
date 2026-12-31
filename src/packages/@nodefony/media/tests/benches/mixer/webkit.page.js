// WebKit #335907 : l'image d'une `<video>`, enveloppée deux fois à des
// dates DIFFÉRENTES puis encodée, tue la page de Safari (27.2). Le témoin et
// les cas qui passent : `ts=once` (une enveloppe), `same` (deux, même date),
// `clone` (ce que fait la lib), `diff` (le plantage). 50 images encodées.
// Quand `diff` passe dans Safari, le bogue est corrigé.
// https://bugs.webkit.org/show_bug.cgi?id=335907
import { playVideos, query, start } from "./page";

const { VideoEncoder, VideoFrame } = globalThis;

const ts = query.get("ts") ?? "once";

start(async () => {
  const [video] = await playVideos("a.mp4");
  let encoded = 0;
  let error = null;
  const encoder = new VideoEncoder({
    output: () => encoded++,
    error: (e) => {
      error = String(e);
    },
  });
  encoder.configure({
    codec: "avc1.640028",
    width: video.videoWidth,
    height: video.videoHeight,
    bitrate: 2_000_000,
  });
  await new Promise((resolve) => {
    let n = 0;
    const on = () => {
      const original = new VideoFrame(video);
      const t = n * 40_000;
      const once = new VideoFrame(original, { timestamp: t });
      original.close();
      let frame = once;
      if (ts === "same") frame = new VideoFrame(once, { timestamp: t });
      else if (ts === "diff")
        frame = new VideoFrame(once, { timestamp: t + 1 });
      else if (ts === "clone") frame = once.clone();
      encoder.encode(frame);
      if (frame !== once) frame.close();
      once.close();
      if (++n < 50) video.requestVideoFrameCallback(on);
      else resolve();
    };
    video.requestVideoFrameCallback(on);
  });
  await encoder.flush();
  encoder.close();
  return { ts, encoded, error };
});
