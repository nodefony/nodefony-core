/**
 * La page des bancs de sources (ADR `0034-media-contrat.md`, D26) : un graphe, une
 * console, un registre de sources, et une oreille à la sortie du master. Pas
 * un test : `clientMediaSourcesChrome` et `clientMediaSourceHlsChrome` s'en
 * servent.
 */
export const SR = 48_000;

/** Dans la page : le graphe, la console, les sources, et l'oreille du banc. */
/** `drivers` : les types du banc, écrits dans la page (`Sources` y est la lib). */
export const benchSources = (origin: string, drivers: string): string => `
(async () => {
  const ctx = new AudioContext({ sampleRate: ${String(SR)} });
  await ctx.resume();
  const graph = Media.createAudioGraph(ctx);
  const desk = Media.createConsole(graph);
  const sources = Sources.createSources({
    context: ctx,
    element: (element) => ctx.createMediaElementSource(element),
    input: (i) => graph.inputNode(i),
  }, ${drivers});
  for (const t of Object.values(sources.types)) await t.prepare();
  let heard = null;
  // Dans le fil audio : une page occupée ne fait perdre aucun échantillon.
  const code = "registerProcessor('ear', class extends AudioWorkletProcessor {" +
    " process([i]) { this.port.postMessage(i[0] ? i[0].slice() : new Float32Array(128)); return true; } })";
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: "text/javascript" })));
  const ear = new AudioWorkletNode(ctx, "ear", { channelCount: 2, channelCountMode: "explicit" });
  ear.port.onmessage = (e) => { heard?.push(e.data); };
  desk.master.output.connect(ear);
  ear.connect(ctx.destination);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  globalThis.bench = {
    ctx, desk, sources, wait,
    at: (hz, more = "") => ({ url: "${origin}/" + hz + more, label: String(hz) }),
    /** Écoute pendant \`act\` : le plus grand écart, le plus faible niveau sur 10 ms, la crête. */
    async listen(act, after = 400) {
      heard = [];
      await act();
      await wait(after);
      const parts = heard; heard = null;
      const all = new Float32Array(parts.length * 128);
      parts.forEach((p, i) => all.set(p, i * 128));
      let step = 0, low = Infinity, peak = 0;
      for (let i = 1; i < all.length; i++) step = Math.max(step, Math.abs(all[i] - all[i - 1]));
      for (let i = 0; i + 480 <= all.length; i += 480) {
        let m = 0;
        for (let k = i; k < i + 480; k++) m = Math.max(m, Math.abs(all[k]));
        low = Math.min(low, m); peak = Math.max(peak, m);
      }
      return { step, low, peak, seconds: all.length / ctx.sampleRate };
    },
    fault: (p) => p.then(() => "ouverte", (e) => e.reason ?? String(e)),
  };
  return ctx.sampleRate;
})()
`;

export interface IHeard {
  readonly step: number;
  readonly low: number;
  readonly peak: number;
  readonly seconds: number;
}
