// Un fichier lu par la lib : ses images, toutes, et aucune vivante à la fin.
import { openContainerSource } from "../../../src/web/container/index";
import { openLiveAudio } from "../../../src/web/container/live";
import { openLiveVideo } from "../../../src/web/container/liveVideo";
import type { Case } from "./page";
import {
  Skip,
  check,
  db,
  note,
  readNumber,
  stageVideo,
  until,
  wait,
} from "./page";

/** Compte les images vivantes : décodées ou copiées, pas encore fermées. */
function countFrames(): {
  live: Set<VideoFrame>;
  most: number;
  decoded: number;
} {
  const seen = { live: new Set<VideoFrame>(), most: 0, decoded: 0 };
  const born = (frame: VideoFrame): VideoFrame => {
    seen.live.add(frame);
    seen.most = Math.max(seen.most, seen.live.size);
    return frame;
  };
  const proto = VideoFrame.prototype;
  const clone = Reflect.get(proto, "clone") as () => VideoFrame;
  const close = Reflect.get(proto, "close") as () => void;
  proto.clone = function (this: VideoFrame) {
    return born(clone.call(this));
  };
  proto.close = function (this: VideoFrame) {
    seen.live.delete(this);
    close.call(this);
  };
  globalThis.VideoDecoder = class extends VideoDecoder {
    constructor(init: VideoDecoderInit) {
      super({
        ...init,
        output: (frame) => {
          seen.decoded++;
          init.output(born(frame));
        },
      });
    }
  };
  return seen;
}

const whole: Case = async () => {
  const ctx = new AudioContext({ sampleRate: 48_000 });
  await ctx.resume();
  const frames = countFrames();
  const blob = await (await fetch("/media/numbered.mp4")).blob();
  const src = await openContainerSource(blob, { context: ctx, video: true });
  if (src.video === null) throw new Error("aucune piste image lue");
  for (const t of src.tracks)
    t.node.connect(new GainNode(ctx, { gain: 0 })).connect(ctx.destination);
  const shown: number[] = [];
  let misread = 0;
  src.video.feed.subscribe((frame) => {
    const index = Math.round(frame.timestamp / 40_000);
    shown.push(index);
    // Une sur cinq relue aux pixels : la bonne image à la bonne date.
    if (index % 5 === 0 && readNumber(frame) !== index) misread++;
    frame.close();
  });
  src.play();
  const ended = await until(() => src.state === "ended", 12_000);
  check("lu jusqu'au bout", ended, src.state);
  const missing = Array.from({ length: 150 }, (_, i) => i).filter(
    (i) => !shown.includes(i),
  );
  check("les 150 images montrées", missing.length === 0, { missing });
  check(
    "dans l'ordre",
    shown.every((n, i) => i === 0 || n >= (shown[i - 1] ?? 0)),
    shown.length,
  );
  check("la bonne image à la bonne date", misread === 0, misread);
  await src.seek(2.52);
  await until(() => shown.at(-1) === 63, 3000);
  check("saut à l'arrêt : l'image exacte", shown.at(-1) === 63, shown.at(-1));
  await src.close();
  await wait(200);
  note("images", { decoded: frames.decoded, most: frames.most });
  check(
    "aucune image vivante à la fin",
    frames.live.size === 0,
    frames.live.size,
  );
  await ctx.close();
};

/** L'en-tête, puis chaque fragment (`moof` + `mdat`) d'un MP4 fragmenté. */
function pieces(file: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer>[] {
  const view = new DataView(file.buffer);
  const cuts: number[] = [];
  for (let at = 0; at + 8 <= file.length;) {
    const type = String.fromCharCode(...file.subarray(at + 4, at + 8));
    if (type === "moof" || type === "mfra") cuts.push(at);
    at += Math.max(8, view.getUint32(at));
  }
  return [0, ...cuts].map((from, i) =>
    file.slice(from, cuts[i] ?? file.length),
  );
}

const live: Case = async () => {
  if (typeof MediaSource === "undefined") throw new Skip("pas de MediaSource");
  const ctx = new AudioContext({ sampleRate: 48_000 });
  const video = document.createElement("video");
  video.playsInline = true;
  // Le son de l'élément est rendu muet par le pont ; muet d'abord, pour partir.
  video.muted = true;
  document.body.append(video);
  const source = new MediaSource();
  video.src = URL.createObjectURL(source);
  const playing = video.play();
  await ctx.resume();
  await until(() => source.readyState === "open", 5000);
  const buffer = source.addSourceBuffer(
    'video/mp4; codecs="avc1.64001f,mp4a.40.2"',
  );
  const frames = countFrames();
  const image = openLiveVideo({
    element: video,
    fallback: { kind: "video", start: () => undefined, stop: () => undefined },
  });
  const sound = openLiveAudio({ context: ctx, element: video });
  const meter = new AnalyserNode(ctx, { fftSize: 4096 });
  sound.node
    .connect(meter)
    .connect(new GainNode(ctx, { gain: 0 }))
    .connect(ctx.destination);
  const shown: number[] = [];
  image.image.start(
    (frame) => {
      shown.push(readNumber(frame));
      frame.close();
    },
    () => true,
  );
  const file = new Uint8Array(
    await (await fetch("/media/fragments.mp4")).arrayBuffer(),
  );
  const append = async (bytes: Uint8Array<ArrayBuffer>): Promise<void> => {
    buffer.appendBuffer(bytes);
    image.append(bytes);
    sound.append(bytes);
    await until(() => !buffer.updating, 3000);
  };
  // Un fragment d'une demi-seconde toutes les 400 ms : un direct un peu en avance.
  const parts = pieces(file);
  let loudest = 0;
  const wave = new Float32Array(meter.fftSize);
  for (const part of parts) {
    await append(part);
    await wait(400);
    meter.getFloatTimeDomainData(wave);
    loudest = Math.max(loudest, Math.hypot(...wave) / Math.sqrt(wave.length));
  }
  await playing;
  await until(() => video.currentTime > 5, 5000);
  check("l'élément joue", video.currentTime > 4, video.currentTime);
  check("l'image décodée par la lib", image.state === "playing", image.state);
  const known = new Set(shown.filter((n) => n >= 0));
  check("les images passent", known.size >= 90, {
    shown: shown.length,
    different: known.size,
  });
  check("le son décodé par la lib", db(loudest) > -40, db(loudest));
  note("son", sound.stats);
  image.image.stop();
  image.close();
  await sound.close();
  await wait(300);
  note("images", { decoded: frames.decoded, most: frames.most });
  check(
    "aucune image vivante à la fin",
    frames.live.size === 0,
    frames.live.size,
  );
  video.removeAttribute("src");
  video.load();
  await ctx.close();
};

export const cases = { whole, live };
