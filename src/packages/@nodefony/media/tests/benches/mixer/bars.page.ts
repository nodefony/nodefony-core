// La mire et le PLUGE de la lib (ADR D19, étape 4) faits par le mélangeur,
// mesurés deux fois :
// - À LA SORTIE du mélangeur, avant tout encodage : une image de la mire
//   seule à l'antenne, puis du PLUGE seul, relue octet par octet
//   (`VideoFrame.copyTo`) contre `colorBars` / `pluge` — le passage direct
//   doit les rendre EXACTES ; une image du fondu entre les deux (rendue,
//   donc recalculée) ;
// - DANS LE FICHIER (la prise REC MP4, avec le son d'alignement R 49) :
//   déposé au lanceur (`PUT /upload/`), qui le relit par ffmpeg
//   (`bars.check.mjs`) aux points que cette page lui donne.
//
// Requête : worker=0 (mélangeur dans la page) ; from=fade : la prise
// commence PENDANT un fondu (des images dessinées d'abord), puis le PLUGE
// seul, un fondu retour, la mire seule.
import { colorBars, lineup, pluge } from "../../../src/generate/index";
import type { IYuvImage } from "../../../src/generate/index";
import {
  createMp4Capture,
  memorySink,
} from "../../../src/web/capture/index";
import {
  colorBarsSource,
  createMixer,
  plugeSource,
} from "../../../src/web/mixer/index";
import { query, stageCanvas, start, wait } from "./page";

const W = 1920;
const H = 1080;

interface IExact {
  readonly format: string | null;
  readonly size: string;
  /** Octets différents de l'attendu (Y, Cb, Cr), et le plus grand écart ; `null` : image non I420. */
  readonly differ: number | null;
  readonly maxDiff: number | null;
}

/**
 * Les points où la zone est UNIE autour (±8 colonnes, ±`dy` lignes) : là, un
 * encodeur n'a pas de bord à adoucir (à ±2 lignes du bord d'une bande du PLUGE,
 * il déborde de 3 niveaux ; à ±4, d'un seul).
 */
const flatPoints = (
  img: IYuvImage,
  dy: number,
): { x: number; y: number; Y: number; Cb: number; Cr: number }[] => {
  const d = img.data;
  const cw = W / 2;
  const cOff = W * H;
  const out: { x: number; y: number; Y: number; Cb: number; Cr: number }[] = [];
  for (let y = 16; y < H - 16; y += 18)
    for (let x = 16; x < W - 16; x += 24) {
      const v = d[y * W + x] ?? -1;
      let flat = true;
      for (let j = -dy; j <= dy && flat; j++)
        for (let i = -8; i <= 8 && flat; i += 2)
          flat = d[(y + j) * W + x + i] === v;
      if (!flat) continue;
      const c = (y >> 1) * cw + (x >> 1);
      out.push({
        x,
        y,
        Y: v,
        Cb: d[cOff + c] ?? -1,
        Cr: d[cOff + cOff / 4 + c] ?? -1,
      });
    }
  return out;
};

start(async () => {
  const context = new AudioContext();
  await context.resume();
  const tone = lineup({ sampleRate: context.sampleRate, channels: "stereo" });
  const buffer = context.createBuffer(
    2,
    tone.channels[0]?.length ?? 1,
    tone.sampleRate,
  );
  tone.channels.forEach((c, i) => {
    buffer.getChannelData(i).set(c);
  });
  const player = new AudioBufferSourceNode(context, { buffer, loop: true });
  const gain = new GainNode(context);
  player.connect(gain);

  const mixer = await createMixer({
    canvas: stageCanvas(320, 180),
    worker: query.get("worker") !== "0",
  });
  const bars = colorBars({ width: W, height: H });
  const plugeImg = pluge({ width: W, height: H });

  // Une image de la sortie, relue contre l'attendue. Avec les répétitions :
  // une source générée ne sort qu'une image à sa naissance (passage direct),
  // les cases suivantes la répètent.
  let want: { expected: IYuvImage | null; done: (r: IExact) => void } | null =
    null;
  mixer.output.subscribe(
    (frame) => {
      const w = want;
      if (w === null) {
        frame.close();
        return;
      }
      want = null;
      const size = `${String(frame.codedWidth)}×${String(frame.codedHeight)}`;
      const format = frame.format;
      if (
        w.expected === null ||
        format !== "I420" ||
        frame.codedWidth !== W ||
        frame.codedHeight !== H
      ) {
        frame.close();
        w.done({ format, size, differ: null, maxDiff: null });
        return;
      }
      const exp = w.expected.data;
      const got = new Uint8Array(frame.allocationSize());
      void frame
        .copyTo(got)
        .then(() => {
          let differ = 0;
          let maxDiff = 0;
          for (let i = 0; i < exp.length; i++) {
            const e = Math.abs((got[i] ?? 0) - (exp[i] ?? 0));
            if (e > 0) differ++;
            if (e > maxDiff) maxDiff = e;
          }
          w.done({ format, size, differ, maxDiff });
        })
        .finally(() => {
          frame.close();
        });
    },
    { repeats: true },
  );
  const grab = (expected: IYuvImage | null): Promise<IExact> =>
    new Promise((done) => {
      want = { expected, done };
    });

  mixer.add("bars", colorBarsSource());
  mixer.add("pluge", plugeSource());
  const sink = memorySink();
  const rec = createMp4Capture({
    sink,
    audio: { node: gain, context },
    video: mixer.output,
    videoBitrate: 8_000_000,
  });
  const fromFade = query.get("from") === "fade";
  mixer.setDuration(2);
  if (fromFade) {
    // Mire → PLUGE en cours : la prise commence sur des images dessinées.
    await wait(1000);
    mixer.auto();
    await wait(500);
  }
  await rec.start();
  player.start();
  const t0 = performance.now();
  const at = (): number => Math.round(performance.now() - t0) / 1000;

  const P: Record<string, unknown> = {
    worker: mixer.inWorker,
    api: mixer.api,
    from: fromFade ? "fade" : "bars",
  };
  let barsAt: number;
  let plugeAt: number;
  if (!fromFade) {
    await wait(2000);
    barsAt = at();
    P.barsOutput = await grab(bars);
    await wait(2000);
    mixer.auto();
    await wait(1000);
    P.fadeOutput = await grab(null);
    await wait(3200);
    plugeAt = at();
    P.plugeOutput = await grab(plugeImg);
    await wait(1500);
  } else {
    await wait(500);
    P.fadeOutput = await grab(null);
    await wait(3000);
    plugeAt = at();
    P.plugeOutput = await grab(plugeImg);
    await wait(500);
    mixer.auto();
    await wait(4200);
    barsAt = at();
    P.barsOutput = await grab(bars);
    await wait(1500);
  }
  P.stats = await mixer.stats();
  const r = await rec.stop();
  player.stop();
  P.take = {
    seconds: r.seconds,
    droppedBy: r.droppedBy,
    repeated: r.repeatedFrames,
    frames: r.frames,
    dropped: r.droppedFrames,
    codecs: [r.videoCodec, r.audioCodec],
  };
  const name = `bars-${query.get("worker") === "0" ? "page" : "worker"}${fromFade ? "-fade" : ""}-${navigator.userAgent.includes("Chrome") ? "chrome" : "safari"}.mp4`;
  const put = await fetch(`/upload/${name}`, {
    method: "PUT",
    body: sink.blob(),
  });
  P.file = put.ok ? name : `dépôt refusé (${String(put.status)})`;
  // Ce que le lanceur vérifie dans le fichier (temps depuis le départ de la prise, s).
  P.toCheck = {
    barsAt,
    plugeAt,
    barsPoints: flatPoints(bars, 4),
    plugePoints: flatPoints(plugeImg, 4),
    crest: tone.crest,
  };
  await context.close();
  mixer.close();
  return P;
});
