// Quand un AudioWorkletNode cesse-t-il de coûter ? Ce que fait le navigateur
// d'un `process` qui rend `true` ou `false`, son nœud branché, débranché,
// rebranché, puis lâché : les appels par bloc, et le son qui passe ou non.
import { nth } from "./nth";
import { start, wait } from "./page";

const CODE = `
registerProcessor("pass", class extends AudioWorkletProcessor {
  constructor(o) { super(); this.keep = o.processorOptions.keep; this.stop = false; this.calls = 0;
    this.port.onmessage = ({ data }) => {
      if (data === "stop") { this.stop = true; return; }
      this.port.postMessage([this.calls, currentFrame]); }; }
  process([input], [output]) {
    this.calls++;
    input.forEach((x, c) => output[c]?.set(x));
    return this.stop ? false : this.keep === "always" || input.length > 0;
  }
});`;

start(async () => {
  const ctx = new AudioContext();
  await ctx.resume();
  await ctx.audioWorklet.addModule(
    URL.createObjectURL(new Blob([CODE], { type: "text/javascript" })),
  );
  const source = new ConstantSourceNode(ctx, { offset: 0.4 });
  source.start();
  const mute = new GainNode(ctx, { gain: 0 });
  mute.connect(ctx.destination);
  const run = async (
    keep: "always" | "input",
    bornAlone: boolean,
  ): Promise<Record<string, string>> => {
    const node = new AudioWorkletNode(ctx, "pass", {
      channelCount: 1,
      channelCountMode: "explicit",
      outputChannelCount: [1],
      processorOptions: { keep },
    });
    const look = new AnalyserNode(ctx, { fftSize: 32 });
    look.connect(mute);
    const wave = new Float32Array(32);
    const ask = (): Promise<[number, number]> =>
      new Promise((resolve) => {
        node.port.addEventListener(
          "message",
          (e: MessageEvent<[number, number]>) => {
            resolve(e.data);
          },
          { once: true },
        );
        node.port.start();
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
        node.port.postMessage("read");
      });
    /** Les appels par bloc de 128, et le niveau en sortie. */
    const rate = async (): Promise<string> => {
      await wait(300);
      const [a, from] = await ask();
      await wait(300);
      const [b, to] = await ask();
      look.getFloatTimeDomainData(wave);
      return `${(((b - a) * 128) / (to - from)).toFixed(2)} appel/bloc, son ${nth(wave, 0, "onde").toFixed(2)}`;
    };
    const plug = (): void => {
      source.connect(node);
      node.connect(look);
    };
    const unplug = (): void => {
      source.disconnect(node);
      node.disconnect(look);
    };
    const seen: Record<string, string> = {};
    if (bornAlone) seen.aloneFirst = await rate();
    plug();
    seen.plugged = await rate();
    unplug();
    seen.unplugged = await rate();
    plug();
    seen.replugged = await rate();
    unplug();
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
    node.port.postMessage("stop");
    seen.stopped = await rate();
    look.disconnect();
    return seen;
  };
  const result = {
    alwaysTrue: await run("always", false),
    falseWithoutInput: await run("input", false),
    falseWithoutInputBornAlone: await run("input", true),
  };
  await ctx.close();
  return result;
});
