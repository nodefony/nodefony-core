// Le mélangeur de la lib de bout en bout : deux vidéos et un canvas, A seul
// (passage direct), AUTO vers B, CUT sur le canvas, fondu au noir, volet ;
// cadence et écarts de la sortie, une image lue par phase (contenu, taille),
// ce que le mélangeur a compté, et la prise si `rec=1`.
//
// Requête : worker=0 (rendu dans la page), rec=1 (enregistre), capworker=0
// (encodeur dans la page), nodisplay (aucun canvas qui montre l'antenne),
// nosub (personne ne lit la sortie, hors prise), nosample.
import {
  createMp4Capture,
  memorySink,
} from "../../../src/web/capture/index";
import {
  createMixer,
  fromCanvas,
  fromVideo,
} from "../../../src/web/mixer/index";
import { nth } from "./nth";
import { playVideos, query, stageCanvas, start, wait } from "./page";

interface ISpan {
  readonly n: number;
  readonly fps: number;
  readonly gapMin: number | null;
  readonly gapMed: number | null;
  readonly gapMax: number | null;
}

start(async () => {
  const videos = await playVideos("a.mp4", "b.mp4");
  const a = nth(videos, 0, "vidéos");
  const b = nth(videos, 1, "vidéos");
  // Une source canvas : rouge en haut, bleu en bas, un trait vert qui bouge.
  const src = stageCanvas(640, 360);
  const ctx = src.getContext("2d");
  if (ctx === null) throw new Error("canvas 2D absent");
  let x = 0;
  const paint = (): void => {
    ctx.fillStyle = "#f00";
    ctx.fillRect(0, 0, 640, 180);
    ctx.fillStyle = "#00f";
    ctx.fillRect(0, 180, 640, 180);
    ctx.fillStyle = "#0f0";
    ctx.fillRect(x % 640, 150, 20, 60);
    x += 8;
    requestAnimationFrame(paint);
  };
  paint();

  const mixer = await createMixer({
    ...(query.has("nodisplay") ? {} : { canvas: stageCanvas(320, 180) }),
    worker: query.get("worker") !== "0",
  });

  const outs: number[] = [];
  const latency: number[] = [];
  const samples: Record<string, string> = {};
  let phase = "start";
  const probe = new OffscreenCanvas(192, 108);
  const pctx = probe.getContext("2d", { willReadFrequently: true });
  let lastSample = 0;
  const pixel = (u: number, v: number): string => {
    const d = pctx?.getImageData(
      Math.floor(u * 191),
      Math.floor(v * 107),
      1,
      1,
    ).data;
    return d === undefined ? "" : `${d[0]},${d[1]},${d[2]}`;
  };
  if (!query.has("nosub"))
    mixer.output.subscribe((frame, at) => {
      outs.push(at);
      latency.push(performance.now() - at);
      if (!query.has("nosample") && at - lastSample > 300 && pctx !== null) {
        lastSample = at;
        pctx.drawImage(frame, 0, 0, 192, 108);
        samples[phase] =
          `top ${pixel(0.5, 0.1)} | bottom ${pixel(0.5, 0.9)} | ` +
          `${frame.displayWidth}×${frame.displayHeight}`;
      }
      frame.close();
    });
  const takes: string[] = [];
  mixer.on("take", (t) => takes.push(`${t.from}→${t.to} ${t.by}`));
  const span = (from: number, to: number): ISpan => {
    const xs = outs.filter((t) => t >= from && t < to);
    const gaps = xs.slice(1).map((t, i) => t - (xs[i] ?? t));
    const s = gaps.toSorted((p, q) => p - q);
    const r = (v: number | undefined): number | null =>
      v === undefined ? null : Math.round(v * 10) / 10;
    return {
      n: xs.length,
      fps: Math.round((xs.length / ((to - from) / 1000)) * 10) / 10,
      gapMin: r(s[0]),
      gapMed: r(s[s.length >> 1]),
      gapMax: r(s.at(-1)),
    };
  };
  const now = (): number => performance.now();

  mixer.add("a", fromVideo(a));
  mixer.add("b", fromVideo(b));
  mixer.add("c", fromCanvas(src));

  let rec: ReturnType<typeof createMp4Capture> | null = null;
  let context: AudioContext | null = null;
  /** Les états du contexte audio de la prise, datés (ms depuis le départ). */
  const audioStates: string[] = [];
  if (query.has("rec")) {
    context = new AudioContext();
    const audio = context;
    const t = performance.now();
    audioStates.push(`0 ${audio.state}`);
    audio.addEventListener("statechange", () =>
      audioStates.push(`${Math.round(performance.now() - t)} ${audio.state}`),
    );
    await audio.resume();
    const node = new OscillatorNode(audio, { frequency: 440 });
    node.start();
    rec = createMp4Capture({
      sink: memorySink(),
      audio: { node, context: audio },
      video: mixer.output,
      videoBitrate: 2_500_000,
      worker: query.get("capworker") !== "0",
    });
    await rec.start();
  }

  const P: Record<string, unknown> = {
    worker: mixer.inWorker,
    api: mixer.api,
  };
  let t0 = now();
  phase = "aAlone";
  await wait(3000);
  P.aAlone = span(t0 + 500, now());
  P.aAloneStats = await mixer.stats();
  phase = "auto";
  mixer.setDuration(1);
  t0 = now();
  mixer.auto();
  await wait(1000);
  P.auto = span(t0, now());
  await wait(300);
  phase = "bAlone";
  t0 = now();
  await wait(2000);
  P.bAlone = span(t0 + 300, now());
  phase = "canvas";
  mixer.cutTo("c");
  await wait(1500);
  P.canvas = span(now() - 1000, now());
  phase = "black";
  mixer.fadeToBlack();
  await wait(1500);
  const atBlack = outs.length;
  await wait(1000);
  P.outputsAtBlack = outs.length - atBlack;
  phase = "back";
  mixer.fadeToBlack();
  await wait(1500);
  phase = "wipe";
  mixer.setTransition("wipe");
  mixer.setPreview("a");
  await wait(200);
  mixer.setLever(0.5);
  await wait(600);
  const lat = latency.toSorted((p, q) => p - q);
  P.latencyMs = {
    med: Math.round((lat[lat.length >> 1] ?? 0) * 10) / 10,
    max: Math.round((lat.at(-1) ?? 0) * 10) / 10,
  };
  P.endStats = await mixer.stats();
  if (rec !== null) {
    // Ce que la prise et le son montraient à l'arrêt : si elle tombe
    // (`empty` : aucune piste n'a dit sa configuration, le son ou l'image),
    // l'erreur dit laquelle manquait au lieu d'un mot seul.
    const seen = {
      seconds: Math.round(rec.seconds * 1000) / 1000,
      bytes: rec.bytes,
      frames: rec.videoFrames,
      encoding: rec.encoding,
      contextState: context?.state,
      contextS: Math.round((context?.currentTime ?? 0) * 1000) / 1000,
      audioStates,
      mixerOutputs: mixer.outputs,
    };
    let r: Awaited<ReturnType<typeof rec.stop>>;
    try {
      r = await rec.stop();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      throw new Error(`${message} — à l'arrêt : ${JSON.stringify(seen)}`, {
        cause: e,
      });
    }
    P.take = {
      seconds: r.seconds,
      frames: r.frames,
      dropped: r.droppedFrames,
      fps: Math.round((r.frames / r.seconds) * 10) / 10,
    };
  }
  P.monotone = outs.slice(1).every((t, i) => t > (outs[i] ?? t));
  P.takes = takes;
  P.samples = samples;
  P.outputs = mixer.outputs;
  mixer.close();
  return P;
});
