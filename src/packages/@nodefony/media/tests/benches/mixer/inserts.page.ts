// Les inserts de la console (ADR `socle-et-kits.md`, § 3.2) dans un VRAI
// contexte temps réel : un AudioWorklet posé, contourné, déplacé, retiré,
// puis qui tombe. Une source CONTINUE (0,4) rend le moindre clic visible :
// la plus grande marche entre deux échantillons, relevée à la sortie.
import {
  createAudioGraph,
  createConsole,
} from "../../../src/web/index";
import type { IInsertDriver } from "../../../src/web/index";
import { start, wait } from "./page";

const CODE = `
registerProcessor("half", class extends AudioWorkletProcessor {
  constructor(o) { super(); this.gain = o.processorOptions.gain; this.dead = false;
    this.stop = false;
    this.port.onmessage = ({ data }) => { if (data === "stop") this.stop = true; else this.dead = true; }; }
  process([input], [output]) {
    globalThis.calls = (globalThis.calls ?? 0) + 1;
    if (this.dead) throw new Error("panne voulue");
    input.forEach((x, c) => { for (let i = 0; i < x.length; i++) output[c][i] = x[i] * this.gain; });
    return !this.stop;
  }
});
registerProcessor("probe", class extends AudioWorkletProcessor {
  constructor() { super(); this.last = null; this.reset();
    this.port.onmessage = ({ data }) => {
      this.port.postMessage([this.last, this.step, this.min, this.max, this.low, globalThis.calls ?? 0, this.blocks]);
      this.reset(); this.floor = data; }; }
  reset() { this.step = 0; this.min = Infinity; this.max = -Infinity; this.low = 0; this.floor = 0; this.blocks = 0; globalThis.calls = 0; }
  process([input]) {
    const x = input[0];
    this.blocks++;
    if (x) for (const v of x) { this.min = Math.min(this.min, v); this.max = Math.max(this.max, v); if (v < this.floor) this.low++; if (this.last !== null) this.step = Math.max(this.step, Math.abs(v - this.last)); this.last = v; }
    return true;
  }
});`;

/** Ce que la sonde a vu depuis la lecture d'avant. */
interface IRead {
  readonly level: number;
  /** La plus grande marche entre deux échantillons. */
  readonly step: number;
  readonly min: number;
  readonly max: number;
  /** Le temps passé sous le seuil demandé, en ms. */
  readonly lowMs: number;
  /** Les appels à `process` de tous les inserts, et les blocs rendus. */
  readonly calls: number;
  readonly blocks: number;
}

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
  // `below` : le seuil des échantillons comptés dans la fenêtre SUIVANTE.
  const read = async (ms: number, below = 0): Promise<IRead> => {
    await wait(ms);
    const [level, step, min, max, low, calls, blocks] = await new Promise<
      [number, number, number, number, number, number, number]
    >((resolve) => {
      probe.port.addEventListener(
        "message",
        (
          e: MessageEvent<
            [number, number, number, number, number, number, number]
          >,
        ) => {
          resolve(e.data);
        },
        { once: true },
      );
      probe.port.start();
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
      probe.port.postMessage(below);
    });
    return {
      level: Number(level.toFixed(4)),
      step: Number(step.toFixed(6)),
      min: Number(min.toFixed(5)),
      max: Number(max.toFixed(5)),
      lowMs: Number(((low / ctx.sampleRate) * 1000).toFixed(1)),
      calls,
      blocks,
    };
  };
  let opened = 0;
  let closed = 0;
  let last: AudioWorkletNode | null;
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
          // Le contrat de `IInsert.close` : débrancher ne suffit pas.
          // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
          work.port.postMessage("stop");
          work.port.close();
          work.disconnect();
        },
      };
    },
  };
  const rack = desk.inserts("film");
  await read(600);
  const seen: Partial<Record<string, IRead>> = {};
  // Un traitement qui ne change RIEN (gain 1) : tout écart au niveau d'entrée
  // pendant ses fondus dit que les deux gains ne font pas une somme de 1.
  const unity = await rack.add("u", half, { settings: { gain: 1 } });
  await wait(500);
  for (const on of [false, true]) {
    unity.enable(on);
    await wait(500);
  }
  // Soixante bascules en pleine course : les deux ordres d'un croisement ne
  // tombent pas toujours dans le même bloc de son.
  for (let i = 0; i < 61; i++) {
    unity.enable(i % 2 === 1);
    await wait(23);
  }
  unity.enable(true);
  const constant = await read(700);
  // Contourné, le fondu fini : son `process` n'est plus appelé.
  await read(700);
  const bypassed = await read(300);
  rack.remove("u");
  await read(700);
  const slot = await rack.add("a", half);
  seen.placed = await read(700);
  slot.enable(false);
  seen.bypassed = await read(700);
  slot.enable(true);
  seen.restored = await read(700);
  await rack.add("b", half, { settings: { gain: 0.25 } });
  seen.two = await read(700);
  rack.move("a", 1);
  seen.moved = await read(1100);
  rack.remove("a");
  seen.removed = await read(700);
  // Bascules serrées : aucune ne se perd, aucun clic.
  const b = rack.list.at(0);
  for (let i = 0; i < 9; i++) {
    b?.enable(i % 2 === 0);
    await wait(35);
  }
  seen.rapid = await read(700);
  await desk.inserts("master").add("m", half);
  seen.master = await read(700);
  desk.inserts("master").remove("m");
  await read(700);
  // Il tombe : le trou du bloc perdu ne s'évite pas, le retour du direct si.
  last = null;
  const doomed = await rack.add("c", half);
  // Sous 90 % du son direct (0,1) : la durée du trou, retour compris.
  await read(700, 0.09);
  const before = await read(300, 0.09);
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
  (last as AudioWorkletNode | null)?.port.postMessage(0);
  const failed = await read(700);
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
  // Tout retiré, sauf « b » et « c » (tombé) : il ne reste qu'un traitement appelé.
  await read(700);
  const left = await read(300);
  rack.remove("b");
  rack.remove("c");
  await read(700);
  const none = await read(300);
  desk.removeChannel("film");
  await wait(700);
  await ctx.close();
  const want: Record<string, number> = {
    placed: 0.2,
    bypassed: 0.4,
    restored: 0.2,
    two: 0.05,
    moved: 0.05,
    removed: 0.1,
    rapid: 0.1,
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
      Math.abs(failed.level - 0.1) < 0.001 &&
      state === "failed" &&
      fader.step < 0.001 &&
      // Le trou de la panne : le fondu de retour, pas plus (90 % en 2,3 constantes).
      failed.lowMs < 100 &&
      // La somme des deux gains vaut 1 à chaque échantillon.
      Math.abs(constant.min - 0.4) < 0.0001 &&
      Math.abs(constant.max - 0.4) < 0.0001 &&
      constant.step < 0.0001 &&
      // Retirés, plus aucun traitement n'est appelé ; un seul (« b ») avant.
      left.calls === left.blocks &&
      none.calls === 0 &&
      opened === closed,
    faults: faults.map(([k]) => k),
    seen,
    failed,
    fader,
    state,
    constant,
    bypassed,
    before,
    left,
    none,
    opened,
    closed,
  };
});
