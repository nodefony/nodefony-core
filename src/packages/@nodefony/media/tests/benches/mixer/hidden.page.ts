// Le mélangeur page CACHÉE : ce que deviennent ses tics, ses sorties et le
// coût d'un dessin quand le navigateur cache la page (fenêtre réduite par le
// lanceur — Safari), le son de la page en route. Un AUTO long, entre deux
// images fixes données une fois : chaque case est dessinée par l'horloge du
// mélangeur, sans dépendre d'aucune source (cachée, une `<video>` muette
// s'arrête et un canvas n'a plus d'image d'affichage) ni d'un minuteur de la
// page (bridé).
//
// Requête : worker=0 (rendu dans la page) ; sound=0 (sans son).
import { createMixer } from "../../../src/web/mixer/index";
import type { IImageSource } from "../../../src/web/mixer/index";
import { query, R, stageCanvas, start, wait } from "./page";

const W = 1920;
const H = 1080;
/** Durée d'une mesure (ms) : plus de 200 dessins à 25 i/s — la médiane du mélangeur est alors celle de la phase. */
const SPAN = 9000;

start(async () => {
  // Une page qui joue du son (−50 dBFS) : le cas d'une régie en route.
  if (query.get("sound") !== "0") {
    const ctx = new AudioContext();
    const osc = new OscillatorNode(ctx, { frequency: 440 });
    osc.connect(new GainNode(ctx, { gain: 0.003 })).connect(ctx.destination);
    osc.start();
    await ctx.resume();
  }
  /** Une image fixe, donnée une fois (et quand le mélangeur la redemande). */
  const still = (color: string): IImageSource => {
    const canvas = stageCanvas(W, H);
    const ctx = canvas.getContext("2d");
    if (ctx === null) throw new Error("canvas 2D absent");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, W, H);
    let give: (() => void) | null = null;
    return {
      kind: "canvas",
      start(push) {
        give = () => {
          push(new VideoFrame(canvas, { timestamp: 0 }), performance.now());
        };
        give();
      },
      stop() {
        give = null;
      },
      refresh: () => give?.(),
    };
  };
  const mixer = await createMixer({
    canvas: stageCanvas(640, 360),
    worker: query.get("worker") !== "0",
  });
  let outputs = 0;
  mixer.output.subscribe((frame) => {
    outputs++;
    frame.close();
  });
  mixer.add("a", still("#04c"));
  mixer.add("b", still("#c0c"));
  // Un AUTO plus long que la mesure : il la couvre entière.
  mixer.setDuration(SPAN / 1000 + 2);
  await wait(1500);
  const measure = async (): Promise<Record<string, number | string | null>> => {
    mixer.auto();
    await wait(500);
    const from = await mixer.stats();
    const n = outputs;
    const t = performance.now();
    await wait(SPAN);
    const s = (performance.now() - t) / 1000;
    const to = await mixer.stats();
    const per = (k: "ticked" | "lateTicks"): number =>
      Math.round((((to?.[k] ?? 0) - (from?.[k] ?? 0)) / s) * 10) / 10;
    return {
      page: document.visibilityState,
      durationS: Math.round(s * 10) / 10,
      outputs: Math.round(((outputs - n) / s) * 10) / 10,
      ticks: per("ticked"),
      lateTicks: per("lateTicks"),
      drawMs: to?.drawMs ?? null,
      outputMs: to?.outputMs ?? null,
    };
  };
  const visible = await measure();
  R.hide = true;
  for (let i = 0; i < 20 && document.visibilityState !== "hidden"; i++)
    await wait(250);
  await wait(1000);
  // La fin du premier AUTO, vue ou non par un minuteur bridé.
  for (let i = 0; i < 40 && mixer.state.auto; i++) await wait(250);
  const hidden = await measure();
  const inWorker = mixer.inWorker;
  mixer.close();
  return { inWorker, visible, hidden };
});
