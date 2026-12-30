// Les inserts de la console (ADR `socle-et-kits.md`, § 3.2) dans un VRAI
// contexte temps réel : un AudioWorklet posé, contourné, déplacé, retiré,
// puis qui tombe. Une source CONTINUE (0,4) rend le moindre clic visible :
// la plus grande marche entre deux échantillons, relevée à la sortie.
import { createAudioGraph, createConsole } from "#media/web";
import type { IInsertDriver } from "#media/web";
import { start, wait } from "./page";

const CODE = `
registerProcessor("half", class extends AudioWorkletProcessor {
  constructor(o) { super(); this.gain = o.processorOptions.gain; this.dead = false;
    this.port.onmessage = () => { this.dead = true; }; }
  process([input], [output]) {
    if (this.dead) throw new Error("panne voulue");
    input.forEach((x, c) => { for (let i = 0; i < x.length; i++) output[c][i] = x[i] * this.gain; });
    return true;
  }
});
registerProcessor("probe", class extends AudioWorkletProcessor {
  constructor() { super(); this.last = null; this.step = 0;
    this.port.onmessage = () => { this.port.postMessage([this.last, this.step]); this.step = 0; }; }
  process([input]) {
    const x = input[0];
    if (x) for (const v of x) { if (this.last !== null) this.step = Math.max(this.step, Math.abs(v - this.last)); this.last = v; }
    return true;
  }
});`;

start(async () => {
  const ctx = new AudioContext();
  await ctx.resume();
  await ctx.audioWorklet.addModule(
    URL.createObjectURL(new Blob([CODE], { type: "text/javascript" })),
  );
  const desk = createConsole(createAudioGraph(ctx));
  const node = new ConstantSourceNode(ctx, { offset: 0.4 });
  node.start();
  desk.addChannel("film", { kind: "music", node });
  const probe = new AudioWorkletNode(ctx, "probe", { numberOfOutputs: 0 });
  desk.master.output.connect(probe);
  const read = async (ms: number): Promise<{ level: number; step: number }> => {
    await wait(ms);
    const [level, step] = await new Promise<[number, number]>((resolve) => {
      probe.port.addEventListener(
        "message",
        (e: MessageEvent<[number, number]>) => {
          resolve(e.data);
        },
        { once: true },
      );
      probe.port.start();
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
      probe.port.postMessage(0);
    });
    return { level: Number(level.toFixed(4)), step: Number(step.toFixed(6)) };
  };
  let opened = 0;
  let closed = 0;
  let last: AudioWorkletNode | null = null;
  const half: IInsertDriver<{ gain: number }> = {
    label: "Moitié",
    defaults: { gain: 0.5 },
    open: (place, { gain }) => {
      opened++;
      const work = new AudioWorkletNode(place.context, "half", {
        channelCount: place.channels,
        outputChannelCount: [place.channels],
        processorOptions: { gain },
      });
      last = work;
      return {
        input: work,
        output: work,
        latencyS: 0,
        tune: () => undefined,
        onFail: (run) => {
          work.addEventListener("processorerror", run);
          return () => {
            work.removeEventListener("processorerror", run);
          };
        },
        close: () => {
          closed++;
          work.disconnect();
        },
      };
    },
  };
  const rack = desk.inserts("film");
  await read(600);
  const seen: Partial<Record<string, { level: number; step: number }>> = {};
  const slot = await rack.add("a", half);
  seen.pose = await read(700);
  slot.enable(false);
  seen.contourne = await read(700);
  slot.enable(true);
  seen.remis = await read(700);
  await rack.add("b", half, { settings: { gain: 0.25 } });
  seen.deux = await read(700);
  rack.move("a", 1);
  seen.deplace = await read(1100);
  rack.remove("a");
  seen.retire = await read(700);
  // Bascules serrées : aucune ne se perd, aucun clic.
  const b = rack.list.at(0);
  for (let i = 0; i < 9; i++) {
    b?.enable(i % 2 === 0);
    await wait(35);
  }
  seen.serre = await read(700);
  await desk.inserts("master").add("m", half);
  seen.master = await read(700);
  desk.inserts("master").remove("m");
  await read(700);
  // Il tombe : le trou du bloc perdu ne s'évite pas, le retour du direct si.
  last = null;
  const doomed = await rack.add("c", half);
  await read(700);
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
  (last as AudioWorkletNode | null)?.port.postMessage(0);
  const tombe = await read(700);
  const state = doomed.state;
  // La rampe commune, interrompue en route : le fader d'une tranche.
  await read(300);
  for (let i = 0; i < 12; i++) {
    desk.channel("film")?.fader(i % 2 === 0 ? -20 : 0);
    await wait(12);
  }
  desk.channel("film")?.fader(0);
  const fader = await read(500);
  // Vingt poses et retraits : tout ce qui s'ouvre se ferme.
  for (let i = 0; i < 20; i++) {
    await rack.add("x", half);
    rack.remove("x");
  }
  desk.removeChannel("film");
  await wait(700);
  await ctx.close();
  const want: Record<string, number> = {
    pose: 0.2,
    contourne: 0.4,
    remis: 0.2,
    deux: 0.05,
    deplace: 0.05,
    retire: 0.1,
    serre: 0.1,
    master: 0.05,
  };
  const faults = Object.entries(want).filter(([k, level]) => {
    const s = seen[k];
    return (
      s === undefined || Math.abs(s.level - level) > 0.001 || s.step > 0.001
    );
  });
  return {
    ok:
      faults.length === 0 &&
      Math.abs(tombe.level - 0.1) < 0.001 &&
      state === "failed" &&
      fader.step < 0.001 &&
      opened === closed,
    faults: faults.map(([k]) => k),
    seen,
    tombe,
    fader,
    state,
    opened,
    closed,
  };
});
