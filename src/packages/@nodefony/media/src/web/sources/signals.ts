/**
 * Le calcul des signaux de réglage (`generated.ts`), chargé à la demande.
 *
 * - **Le son** : un tampon calculé une fois par contexte et par signal,
 *   partagé, lu EN BOUCLE (`AudioBufferSourceNode`) : aucun calcul par bloc.
 * - **L'image** : décrite au mélangeur, qui la fait lui-même ; pour un écran,
 *   faite dans la page au premier abonné et rendue au dernier.
 *
 * `kind` : `broadcast` pour la mire — un signal d'alignement traversé par un
 * traitement ne mesure plus rien (D3) ; `music` pour un bruit, qu'on place
 * vers une enceinte à la fois.
 */
import {
  ALIGNMENT_RMS_DBFS,
  EBU_R68_CREST,
  GenerateError,
  calibrationNoise,
  colorBars,
  lineup,
  pluge,
} from "../../generate/index";
import type { ILineupOptions, IYuvImage } from "../../generate/index";
import type { ChannelLayout } from "../../model/types";
import type { IFrameFeed } from "../engine/frames";
import type { IGeneratedFeed } from "../mixer/solo";
import { colorBarsSource, generatedFeed, plugeSource } from "../mixer/sources";
import type { IImageSource } from "../mixer/sources";
import type {
  BarsSound,
  IBarsAsk,
  IBarsSettings,
  IBarsSource,
  INoiseAsk,
  INoiseSettings,
  INoiseSource,
  IPlugeAsk,
  IPlugeSource,
} from "./generated";
import { sourceLife } from "./lifecycle";
import { patched } from "./patched";
import type { ISourceHost, ISourceImage, SourceTracks } from "./types";

const WIDTH = 1920;
const HEIGHT = 1080;
/** Fondu d'un signal à l'autre, et de sa sortie (s). */
const FADE_S = 0.03;

// ── Le son ──

/** Les tampons d'un contexte : rebrancher un signal ne recalcule rien. */
const buffers = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();
const bufferOf = (
  ctx: BaseAudioContext,
  key: string,
  make: () => readonly Float32Array[],
): AudioBuffer => {
  let known = buffers.get(ctx);
  if (known === undefined)
    buffers.set(ctx, (known = new Map<string, AudioBuffer>()));
  let buffer = known.get(key);
  if (buffer !== undefined) return buffer;
  const channels = make();
  buffer = ctx.createBuffer(
    channels.length,
    channels[0]?.length ?? 1,
    ctx.sampleRate,
  );
  for (const [i, data] of channels.entries())
    buffer.getChannelData(i).set(data);
  known.set(key, buffer);
  return buffer;
};

/** Un son en boucle derrière un nœud STABLE : le signal change, le nœud reste. */
interface ILoop {
  readonly node: GainNode;
  /** Passe à un autre signal, en fondu enchaîné. */
  play(buffer: AudioBuffer): void;
  /** Le gain linéaire, en rampe. */
  level(gain: number): void;
  /** Se tait en fondu puis rend tout (le nœud est remplacé par un autre). */
  retire(): void;
  /** Rend tout, maintenant. */
  stop(): void;
}
const loop = (ctx: BaseAudioContext, gain: number): ILoop => {
  const node = ctx.createGain();
  node.gain.value = gain;
  /** Les signaux branchés : un, ou deux le temps d'un fondu. */
  const voices = new Map<AudioBufferSourceNode, GainNode>();
  let current: AudioBufferSourceNode | null = null;
  const unplug = (source: AudioBufferSourceNode): void => {
    voices.get(source)?.disconnect();
    source.disconnect();
    voices.delete(source);
  };
  const fadeOut = (source: AudioBufferSourceNode, then: () => void): void => {
    const g = voices.get(source)?.gain;
    const end = ctx.currentTime + FADE_S;
    g?.setValueAtTime(1, ctx.currentTime);
    g?.linearRampToValueAtTime(0, end);
    source.addEventListener("ended", then, { once: true });
    source.stop(end);
  };
  return {
    node,
    play(buffer) {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      const fade = ctx.createGain();
      source.connect(fade).connect(node);
      voices.set(source, fade);
      const old = current;
      current = source;
      if (old !== null) {
        fade.gain.setValueAtTime(0, ctx.currentTime);
        fade.gain.linearRampToValueAtTime(1, ctx.currentTime + FADE_S);
        fadeOut(old, () => {
          unplug(old);
        });
      }
      source.start();
    },
    level: (g) => {
      node.gain.setTargetAtTime(g, ctx.currentTime, 0.01);
    },
    retire() {
      const last = current;
      current = null;
      if (last !== null)
        fadeOut(last, () => {
          unplug(last);
          node.disconnect();
        });
    },
    stop() {
      current = null;
      for (const source of voices.keys()) {
        source.stop();
        unplug(source);
      }
      node.disconnect();
    },
  };
};

const track = (
  label: string,
  layout: ChannelLayout,
  node: AudioNode,
): SourceTracks => [{ id: "signal", label, lang: null, layout, node }];

const LAYOUT: Readonly<Record<BarsSound, "stereo" | "5.1" | "7.1">> = {
  r49: "stereo",
  blits: "5.1",
  ebu51: "5.1",
  ebu71: "7.1",
};
const SEQUENCE: Readonly<Record<BarsSound, Pick<ILineupOptions, "sequence">>> =
  {
    r49: {},
    blits: { sequence: "blits" },
    ebu51: { sequence: "ebu" },
    ebu71: { sequence: "ebu" },
  };

// ── L'image ──

/** L'image pour les écrans : faite au premier abonné, rendue au dernier. */
const onDemand = (
  source: IImageSource,
): { readonly feed: IFrameFeed; readonly close: () => void } => {
  let making: Promise<IGeneratedFeed> | null = null;
  let users = 0;
  let closed = false;
  const drop = (): void => {
    const last = making;
    making = null;
    // Pas faite (code non chargé) : rien à rendre.
    last?.then(
      (made) => {
        made.close();
      },
      () => undefined,
    );
  };
  return {
    feed: {
      width: WIDTH,
      height: HEIGHT,
      subscribe(listener) {
        if (closed) return () => undefined;
        const mine = (making ??= generatedFeed(source, {
          width: WIDTH,
          height: HEIGHT,
        }));
        users++;
        let on = true;
        let off: (() => void) | null = null;
        mine.then(
          (made) => {
            if (on && !closed) off = made.subscribe(listener);
          },
          () => {
            // Le prochain abonné réessaie.
            if (making === mine) making = null;
          },
        );
        return () => {
          if (!on) return;
          on = false;
          off?.();
          if (--users === 0) drop();
        };
      },
    },
    close() {
      closed = true;
      drop();
    },
  };
};

/** Dessine une image Y'CbCr dans un canvas (le navigateur convertit, BT.709). */
const draw = (canvas: HTMLCanvasElement, img: IYuvImage): void => {
  const c = canvas.getContext("2d");
  if (c === null) return;
  const frame = new VideoFrame(img.data, {
    format: "I420",
    codedWidth: img.width,
    codedHeight: img.height,
    timestamp: 0,
    layout: [...img.layout],
    colorSpace: img.colorSpace,
  });
  try {
    c.drawImage(frame, 0, 0, canvas.width, canvas.height);
  } finally {
    frame.close();
  }
};

const imageOf = (
  mixer: IImageSource,
  feed: IFrameFeed,
  paint: (size: { width: number; height: number }) => IYuvImage,
): ISourceImage => ({
  width: WIDTH,
  height: HEIGHT,
  // Une image fixe n'a pas de cadence.
  frameRate: null,
  mixer,
  screen: { kind: "feed", feed },
  thumbnail(canvas) {
    if (canvas !== null)
      draw(canvas, paint({ width: canvas.width, height: canvas.height }));
  },
});

// ── Les sources ──

const checkCrest = (crest: number): void => {
  if (!(crest > 0 && crest <= 1))
    throw new GenerateError("option", "mire : crête hors de 0 à 1");
};

export async function openBars(
  ask: IBarsAsk,
  host: ISourceHost,
): Promise<IBarsSource> {
  const ctx = host.context;
  const label = ask.label ?? "Mire";
  let settings: IBarsSettings = {
    look: {},
    sound: "r49",
    crest: EBU_R68_CREST,
    ...ask.settings,
  };
  checkCrest(settings.crest);
  const feeds = new Set<{ readonly close: () => void }>();
  const picture = (look: IBarsSettings["look"]): ISourceImage => {
    // Refuse ici, codée, une allure hors de ses bornes.
    const mixer = colorBarsSource(look);
    const screen = onDemand(mixer);
    feeds.add(screen);
    return imageOf(mixer, screen.feed, (size) =>
      colorBars({ ...look, ...size }),
    );
  };
  const signal = (sound: BarsSound): AudioBuffer =>
    bufferOf(
      ctx,
      `lineup/${sound}`,
      () =>
        lineup({
          sampleRate: ctx.sampleRate,
          channels: LAYOUT[sound],
          ...SEQUENCE[sound],
        }).channels,
    );
  // Le tampon est à la crête R 68 ; un gain linéaire passe à une autre.
  const gainOf = (crest: number): number => crest / EBU_R68_CREST;

  let image = picture(settings.look);
  const first = signal(settings.sound);
  let out = loop(ctx, gainOf(settings.crest));
  out.play(first);
  let sound = track(label, LAYOUT[settings.sound], out.node);

  const life = sourceLife(() => {
    out.stop();
    for (const f of feeds) f.close();
  });
  return {
    id: host.id,
    type: host.type,
    label,
    kind: "broadcast",
    transport: null,
    get sound() {
      return sound;
    },
    get image() {
      return image;
    },
    get settings() {
      return settings;
    },
    get state() {
      return life.state;
    },
    onChange: life.onChange,
    close: life.close,
    async tune(patch) {
      if (life.state.phase === "closed") return "superseded";
      const next = patched(settings, patch);
      checkCrest(next.crest);
      // Ce qui peut être refusé d'abord : refusé, rien n'a changé.
      const seen = patch.look === undefined ? null : picture(next.look);
      const heard = next.sound === settings.sound ? null : signal(next.sound);
      const moved = LAYOUT[next.sound] !== LAYOUT[settings.sound];
      settings = next;
      if (moved && heard !== null) {
        // Une autre disposition : un autre nœud, l'ancien se tait en fondu.
        out.retire();
        out = loop(ctx, gainOf(next.crest));
        out.play(heard);
        sound = track(label, LAYOUT[next.sound], out.node);
      } else {
        if (heard !== null) out.play(heard);
        if (patch.crest !== undefined) out.level(gainOf(next.crest));
      }
      if (seen !== null) image = seen;
      life.tell("settings");
      if (moved) life.tell("sound");
      if (seen !== null) life.tell("image");
      return "applied";
    },
  };
}

export async function openPluge(
  ask: IPlugeAsk,
  host: ISourceHost,
): Promise<IPlugeSource> {
  const mixer = plugeSource();
  const screen = onDemand(mixer);
  const life = sourceLife(screen.close);
  return {
    id: host.id,
    type: host.type,
    label: ask.label ?? "PLUGE",
    kind: "broadcast",
    sound: null,
    image: imageOf(mixer, screen.feed, pluge),
    transport: null,
    get state() {
      return life.state;
    },
    onChange: life.onChange,
    close: life.close,
  };
}

export async function openNoise(
  ask: INoiseAsk,
  host: ISourceHost,
): Promise<INoiseSource> {
  const ctx = host.context;
  const label = ask.label ?? "Bruit";
  let settings: INoiseSettings = {
    color: "pink",
    rmsDbfs: ALIGNMENT_RMS_DBFS,
    ...ask.settings,
  };
  const check = ({ rmsDbfs }: INoiseSettings): void => {
    // Facteur de crête de 12 dB (ST 2095-1, Table 1) : au-delà, il écrête.
    if (!(rmsDbfs <= -12 && rmsDbfs >= -80))
      throw new GenerateError(
        "option",
        "bruit : niveau hors de −80 à −12 dBFS",
      );
  };
  check(settings);
  const signal = (color: INoiseSettings["color"]): AudioBuffer =>
    bufferOf(
      ctx,
      `noise/${color}`,
      () =>
        calibrationNoise({
          sampleRate: ctx.sampleRate,
          color,
          rmsDbfs: ALIGNMENT_RMS_DBFS,
        }).channels,
    );
  const gainOf = (rms: number): number =>
    10 ** ((rms - ALIGNMENT_RMS_DBFS) / 20);
  const first = signal(settings.color);
  const out = loop(ctx, gainOf(settings.rmsDbfs));
  out.play(first);
  const life = sourceLife(() => {
    out.stop();
  });
  return {
    id: host.id,
    type: host.type,
    label,
    // Placé et réglé comme un son : on l'envoie vers UNE enceinte.
    kind: "music",
    sound: track(label, "mono", out.node),
    image: null,
    transport: null,
    get settings() {
      return settings;
    },
    get state() {
      return life.state;
    },
    onChange: life.onChange,
    close: life.close,
    async tune(patch) {
      if (life.state.phase === "closed") return "superseded";
      const next = patched(settings, patch);
      check(next);
      if (next.color !== settings.color) out.play(signal(next.color));
      if (next.rmsDbfs !== settings.rmsDbfs) out.level(gainOf(next.rmsDbfs));
      settings = next;
      life.tell("settings");
      return "applied";
    },
  };
}
