// La prise MP4 : enregistrer, relire par la lib, et une prise qui échoue.
import { createMp4Capture, memorySink } from "../../../src/web/capture/index";
import { openContainerSource } from "../../../src/web/container/index";
import type { Case } from "./page";
import { check, note, stageVideo, until, upload, wait } from "./page";

const take =
  (worker: boolean): Case =>
  async () => {
    // Le contexte et la lecture naissent dans le geste (Safari).
    const ctx = new AudioContext({ sampleRate: 48_000 });
    const video = stageVideo("flash.mp4");
    video.muted = false;
    const fader = ctx.createGain();
    ctx.createMediaElementSource(video).connect(fader);
    // La prise entend le son ; la machine, non.
    fader.connect(new GainNode(ctx, { gain: 0 })).connect(ctx.destination);
    await Promise.all([ctx.resume(), video.play()]);
    await until(() => video.currentTime > 0.3, 5000);
    const sink = memorySink();
    const capture = createMp4Capture({
      sink,
      audio: { node: fader, context: ctx },
      video,
      worker,
    });
    await capture.start();
    await wait(5000);
    const result = await capture.stop();
    video.pause();
    note("prise", result);
    check(
      "encodée là où on l'a demandé",
      result.encoding === (worker ? "worker" : "page"),
      result.encoding,
    );
    check(
      "une image H.264",
      result.videoCodec?.startsWith("avc1") === true,
      result.videoCodec,
    );
    check("les images y sont", result.frames >= 110, result.frames);
    const blob = sink.blob();
    await upload("take.mp4", blob);

    // Relue par la lib : chaque image écrite ressort.
    const src = await openContainerSource(blob, { context: ctx, video: true });
    check(
      "une piste son relue",
      src.tracks.length === 1,
      src.tracks.map((t) => t.codec),
    );
    for (const t of src.tracks)
      t.node.connect(new GainNode(ctx, { gain: 0 })).connect(ctx.destination);
    const seen = new Set<number>();
    src.video?.feed.subscribe((frame) => {
      seen.add(frame.timestamp);
      frame.close();
    });
    src.play();
    const ended = await until(() => src.state === "ended", 12_000);
    check("relue jusqu'au bout", ended, src.state);
    check("les images relues par la lib", seen.size === result.frames, {
      written: result.frames,
      read: seen.size,
    });
    await src.close();
    await ctx.close();
  };

/** Compte, sur le fil du son, les appels du processeur de prise. */
const COUNTING = `
  const real = registerProcessor;
  let calls = 0;
  globalThis.registerProcessor = (name, P) =>
    real(name, class extends P { process(i, o, p) { calls++; return super.process(i, o, p); } });
  real("bench-calls", class extends AudioWorkletProcessor {
    constructor() { super(); this.port.onmessage = () => this.port.postMessage(calls); }
    process() { return true; }
  });`;

const failure: Case = async () => {
  for (const worker of [false, true]) {
    const where = worker ? "Worker" : "page";
    const ctx = new AudioContext({ sampleRate: 48_000 });
    await ctx.resume();
    const url = URL.createObjectURL(
      new Blob([COUNTING], { type: "text/javascript" }),
    );
    await ctx.audioWorklet.addModule(url);
    const probe = new AudioWorkletNode(ctx, "bench-calls");
    const calls = (): Promise<unknown> =>
      new Promise((resolve) => {
        // oxlint-disable-next-line unicorn/prefer-add-event-listener -- `onmessage` démarre le port
        probe.port.onmessage = (e) => {
          resolve(e.data);
        };
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
        probe.port.postMessage("calls");
      });
    const tone = new OscillatorNode(ctx);
    tone.start();
    const capture = createMp4Capture({
      sink: memorySink({ maxBytes: 2000 }),
      audio: { node: tone, context: ctx },
      worker,
    });
    await capture.start();
    const failed = await until(() => capture.state === "error", 8000);
    check(`${where} : la prise échoue (cible pleine)`, failed, capture.state);
    await wait(300);
    const before = Number(await calls());
    await wait(1000);
    const more = Number(await calls()) - before;
    check(`${where} : le processeur a tourné`, before > 0, before);
    check(`${where} : puis s'arrête`, more === 0, more);
    await ctx.close();
  }
};

export const cases = { worker: take(true), page: take(false), failure };
