/*
 * L'envoi LFE d'une tranche (ADR `0034-media-contrat.md`, D24) : passe-bas
 * Linkwitz-Riley à 120 Hz vers le canal LFE du mode, après le fader et le
 * mute, par les mêmes bus ; jeté en stéréo et au casque. Rendu réel sous Node.
 */
import { OfflineAudioContext } from "node-web-audio-api";
import { describe, expect, it, vi } from "vitest";
import {
  LFE_BUTTERWORTH_Q_DB,
  LFE_SEND_DB,
  lfeChannel,
} from "../src/model/spatial";
import type { ListeningMode } from "../src/model/spatial";
import { createConsole } from "../src/web/console/Console";
import type { IConsoleChannel } from "../src/web/console/Console";
import {
  MediaGraphError,
  createAudioGraph,
} from "../src/web/engine/AudioGraph";
import { consolePlacement } from "../src/web/spatial/ConsolePlacement";
import { sine } from "../src/web/testing/signals";

vi.setConfig({ testTimeout: 60_000 });

const SR = 48_000;
const SECONDS = 1;
const FIVE_ONE: ListeningMode = { mode: "speakers", layout: "5.1" };
const SEVEN_ONE: ListeningMode = { mode: "speakers", layout: "7.1" };
const STEREO: ListeningMode = { mode: "stereo" };
const FROM = 0.3;

const db = (x: number): number => (x > 0 ? 20 * Math.log10(x) : -Infinity);
function rms(a: Float32Array | undefined): number {
  if (a === undefined) return 0;
  let s = 0;
  const start = Math.round(FROM * SR);
  for (let i = start; i < a.length; i++) s += (a[i] ?? 0) ** 2;
  return Math.sqrt(s / (a.length - start));
}

/** Une console à 8 canaux, une tranche (sinus `hz`, mono ou stéréo identique) ; `set` la règle. */
async function render(
  mode: ListeningMode,
  hz: number,
  set: (c: IConsoleChannel) => void,
  stereo = false,
): Promise<Float32Array[]> {
  const ctx = new OfflineAudioContext(8, SR * SECONDS, SR);
  const desk = createConsole(createAudioGraph(ctx), {
    spatial: consolePlacement,
  });
  if (mode.mode === "speakers") desk.listen(mode);
  const tone = sine(hz, -20, SECONDS, SR);
  const buffer = ctx.createBuffer(stereo ? 2 : 1, tone.length, SR);
  buffer.getChannelData(0).set(tone);
  if (stereo) buffer.getChannelData(1).set(tone);
  const node = ctx.createBufferSource();
  node.buffer = buffer;
  node.start();
  const c = desk.addChannel("a", {
    node,
    kind: "music",
    ...(stereo ? {} : { layout: "mono" as const }),
  });
  set(c);
  const out = await ctx.startRendering();
  return Array.from({ length: out.numberOfChannels }, (_, i) =>
    out.getChannelData(i),
  );
}

/** Le sinus d'entrée, en RMS. */
const IN = rms(sine(1000, -20, SECONDS, SR));

describe("envoi LFE par tranche (D24)", () => {
  it("constantes : Butterworth en dB (−3,01), −10 dB proposé, canal LFE du mode", () => {
    expect(LFE_BUTTERWORTH_Q_DB).toBeCloseTo(-3.0103, 4);
    expect(LFE_SEND_DB).toBe(-10);
    expect(lfeChannel(FIVE_ONE)).toBe(3);
    expect(lfeChannel(SEVEN_ONE)).toBe(3);
    expect(lfeChannel(STEREO)).toBe(-1);
    expect(lfeChannel({ mode: "binaural" })).toBe(-1);
  });

  it("fermé par défaut : rien au LFE", async () => {
    const out = await render(FIVE_ONE, 60, () => undefined);
    expect(rms(out[3])).toBe(0);
  });

  it("Linkwitz-Riley 120 Hz : 60 Hz passe (−0,5 dB), 120 Hz à −6 dB, 1 kHz sous −70 dB", async () => {
    const at = async (hz: number): Promise<number> => {
      const out = await render(FIVE_ONE, hz, (c) => c.lfe(0));
      return db(rms(out[3]) / IN);
    };
    expect(await at(60)).toBeCloseTo(-0.53, 1);
    expect(await at(120)).toBeCloseTo(-6.02, 1);
    expect(await at(1000)).toBeLessThan(-70);
  });

  it("le niveau de l'envoi, et les enceintes principales inchangées", async () => {
    const without = await render(FIVE_ONE, 60, () => undefined);
    const sent = await render(FIVE_ONE, 60, (c) => c.lfe(LFE_SEND_DB));
    expect(db(rms(sent[3]) / IN)).toBeCloseTo(-10.53, 1);
    for (const ch of [0, 1, 2, 4, 5])
      expect(rms(sent[ch])).toBeCloseTo(rms(without[ch]), 6);
  });

  it("une stéréo : ½(G + D), pas +6 dB", async () => {
    const out = await render(FIVE_ONE, 60, (c) => c.lfe(0), true);
    expect(db(rms(out[3]) / IN)).toBeCloseTo(-0.53, 1);
  });

  it("après le fader et le mute", async () => {
    const fader = await render(FIVE_ONE, 60, (c) => {
      c.lfe(0);
      c.fader(-12);
    });
    expect(db(rms(fader[3]) / IN)).toBeCloseTo(-12.53, 1);
    const muted = await render(FIVE_ONE, 60, (c) => {
      c.lfe(0);
      c.mute(true);
    });
    expect(rms(muted[3])).toBeLessThan(1e-6);
  });

  it("7.1, et une tranche placée : le LFE suit, la place n'y change rien", async () => {
    const out = await render(SEVEN_ONE, 60, (c) => {
      c.place({ azimuth: 110 });
      c.lfe(0);
    });
    expect(db(rms(out[3]) / IN)).toBeCloseTo(-0.53, 1);
  });

  it("en stéréo : jeté, et retenu pour le prochain mode qui le porte", async () => {
    let state = -Infinity;
    const out = await render(STEREO, 60, (c) => {
      c.lfe(-6);
      state = c.state.lfeDb;
    });
    expect(state).toBe(-6);
    for (const ch of out.slice(2)) expect(rms(ch)).toBe(0);
  });

  it("refusé à une source multicanale et à une console sans placement", () => {
    const ctx = new OfflineAudioContext(8, SR, SR);
    const desk = createConsole(createAudioGraph(ctx), {
      spatial: consolePlacement,
    });
    desk.listen(FIVE_ONE);
    const multi = desk.addChannel("m", {
      node: ctx.createConstantSource(),
      kind: "music",
      layout: "5.1",
    });
    expect(() => multi.lfe(0)).toThrow(MediaGraphError);
    const bare = createConsole(createAudioGraph(ctx)).addChannel("b", {
      node: ctx.createConstantSource(),
      kind: "music",
    });
    expect(() => bare.lfe(0)).toThrow(MediaGraphError);
  });
});
