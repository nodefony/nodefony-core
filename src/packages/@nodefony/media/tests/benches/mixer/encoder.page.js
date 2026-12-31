// Le débit d'un encodeur H.264 1080p dans un Worker, selon d'où viennent les
// images, 10 s : `src=gl` (canvas WebGL du Worker), `2d`, `cpu` (un tampon
// I420), `video` (une `<video>` enveloppée dans la page), `relay` (un Worker
// les fait, la PAGE les relaie à l'encodeur — le chemin d'avant le canal
// direct). `cap=1` : chaque image enveloppée par l'encodeur pour la dater,
// comme l'enregistreur (à la MÊME date : WebKit #335907).
import { playVideos, query, start } from "./page";

const { OffscreenCanvas, VideoFrame, Worker } = globalThis;

const W = Number(query.get("w") ?? 1920);
const H = Number(query.get("h") ?? 1080);
const src = query.get("src") ?? "gl";
const cap = query.get("cap") === "1";

const spawn = () =>
  new Worker(new URL("./encoder.worker.js", import.meta.url), {
    type: "module",
  });

start(async () => {
  const encoder = spawn();
  const result = new Promise((resolve) =>
    encoder.addEventListener("message", ({ data }) => {
      if (data.done) resolve(data);
    }),
  );
  const others = [];
  if (src === "video") {
    const [v] = await playVideos("a.mp4");
    encoder.postMessage({ role: "encode", src, W, H, cap }, []);
    let running = true;
    void result.then(() => (running = false));
    const on = (_now, meta) => {
      if (!running) return;
      const f = new VideoFrame(v, {
        timestamp: Math.round(meta.mediaTime * 1e6),
      });
      encoder.postMessage({ frame: f }, [f]);
      v.requestVideoFrameCallback(on);
    };
    v.requestVideoFrameCallback(on);
  } else if (src === "relay") {
    const maker = spawn();
    others.push(maker);
    encoder.postMessage({ role: "encode", src, W, H, cap }, []);
    maker.addEventListener("message", ({ data }) => {
      if (data.made !== undefined)
        encoder.postMessage({ frame: data.made }, [data.made]);
    });
    const canvas = new OffscreenCanvas(W, H);
    maker.postMessage({ role: "make", W, H, canvas }, [canvas]);
  } else {
    const canvas = new OffscreenCanvas(W, H);
    encoder.postMessage({ role: "encode", src, W, H, cap, canvas }, [canvas]);
  }
  const r = await result;
  for (const w of [encoder, ...others]) w.terminate();
  return r;
});
