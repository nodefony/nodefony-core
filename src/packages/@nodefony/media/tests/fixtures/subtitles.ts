/**
 * Un MP4 sous-titré ÉCRIT PAR LA LIB, pour les tests des sous-titres (ADR
 * `0034-media-contrat.md`, D15) et le banc du lecteur (ADR `0035-media-lecteur-generique.md`,
 * D7) : les pistes d'un fichier existant (vidéo, son), plus une piste `tx3g`
 * faite de phrases, le tout réécrit par `Mp4Muxer`.
 */
import { bytesSource } from "../../src/format/core/index";
import type {
  INewTrack,
  ISample,
  ITextCue,
  ITrack,
  ITrackRole,
} from "../../src/format/core/index";
import { Mp4Demuxer } from "../../src/format/mp4/demux";
import { Mp4Muxer, textSamples } from "../../src/format/mp4/mux";
import { MemorySink } from "./formatFuzz";

/** Une phrase en secondes (plus lisible dans un test que des ticks). */
export interface ISecondsCue {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface ISubtitledOptions {
  /** `hdlr` des sous-titres ; `sbtl` par défaut (celui de l'écrivain). */
  readonly handler?: "sbtl" | "text";
  readonly language?: string;
  readonly label?: string;
  readonly role?: ITrackRole | null;
  /** Ticks par seconde de la piste texte ; 1 000 par défaut. */
  readonly timescale?: number;
  /** Durée d'un fragment ; 1 s par défaut. */
  readonly chunkSeconds?: number;
  /** Piste activée (`tkhd`) : montrée sans qu'on la choisisse ; non par défaut. */
  readonly isDefault?: boolean;
}

/** La piste telle que `addTrack` la reçoit : sans ce que l'écrivain attribue. */
export const asNew = (track: ITrack): INewTrack => {
  const { id: _, durationTicks: __, ...rest } = track;
  return rest;
};

/** Les phrases en ticks. */
export const inTicks = (
  cues: readonly ISecondsCue[],
  timescale: number,
): ITextCue[] =>
  cues.map((c) => ({
    startTicks: Math.round(c.start * timescale),
    endTicks: Math.round(c.end * timescale),
    text: c.text,
  }));

/** Une phrase lue (ticks de la piste) en millisecondes, réglages gardés. */
export function cueInMs(cue: ITextCue, timescale: number): ITextCue {
  const ms = (t: number): number => Math.round((t * 1000) / timescale);
  const out = {
    startTicks: ms(cue.startTicks),
    endTicks: ms(cue.endTicks),
    text: cue.text,
  };
  return cue.settings === undefined
    ? out
    : Object.assign(out, { settings: cue.settings });
}

/**
 * `source` (un MP4) réécrit avec une piste de sous-titres en plus, la
 * dernière. Les échantillons sont entrelacés dans le temps.
 */
export async function subtitledMp4(
  source: Uint8Array,
  cues: readonly ISecondsCue[],
  options: ISubtitledOptions = {},
): Promise<Uint8Array> {
  const demuxer = new Mp4Demuxer(bytesSource(source));
  const info = await demuxer.open();
  const samples: ISample[] = [];
  for await (const s of demuxer.samples()) samples.push(s);
  await demuxer.close();
  const sink = new MemorySink();
  const muxer = new Mp4Muxer(sink, {
    chunkSeconds: options.chunkSeconds ?? 1,
    ...(options.handler === undefined ? {} : { textHandler: options.handler }),
  });
  const ids = new Map<number, number>();
  const scale = new Map<number, number>();
  for (const t of info.tracks) {
    const id = muxer.addTrack(asNew(t));
    ids.set(t.id, id);
    scale.set(id, t.timescale);
  }
  const timescale = options.timescale ?? 1000;
  const text = muxer.addTrack({
    kind: "text",
    codec: "tx3g",
    timescale,
    isDefault: options.isDefault ?? false,
    webCodecs: false,
    language: options.language ?? "fra",
    label: options.label ?? "Français",
    role:
      options.role === undefined
        ? { scheme: "urn:mpeg:dash:role:2011", value: "subtitle" }
        : options.role,
  });
  scale.set(text, timescale);
  const all = [
    ...samples.map((s) =>
      Object.assign({}, s, { trackId: ids.get(s.trackId) ?? 0 }),
    ),
    ...textSamples(text, inTicks(cues, timescale)),
  ];
  const at = (s: ISample): number => (s.dts ?? 0) / (scale.get(s.trackId) ?? 1);
  // Tri stable : dans chaque piste, l'ordre de décodage reste.
  all.sort((a, b) => at(a) - at(b));
  await muxer.start();
  for (const s of all) await muxer.write(s);
  await muxer.finish();
  return sink.bytes();
}
