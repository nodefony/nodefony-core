/**
 * L'onde des pistes audio d'un fichier (`computeWaveform`) : le lecteur MP4
 * lit, `AudioDecoder` (W3C WebCodecs §3) décode, `createPeaks` résume. Tourne
 * dans un Worker (par défaut) ou sur place ; UNE lecture du fichier pour
 * toutes les pistes demandées.
 *
 * Jamais au détriment du son en direct : le travail est découpé en tranches
 * de {@link SLICE_MS} et ne prend qu'une part d'un cœur (`share`, 0,5 par
 * défaut) — un Pi 3 qui joue sa console garde la main. Les décodeurs ont au
 * plus {@link QUEUE} morceaux en attente : la mémoire ne suit pas la taille
 * du fichier.
 */
import type {
  IAudioTrack,
  IByteSource,
  IDemuxer,
} from "../../format/core/types";
import { Mp4Demuxer } from "../../format/mp4/demux";
import { createPeaks } from "./peaks";
import type { IPeaks, IWaveform } from "./peaks";

/** Réglages du calcul d'une onde ; tous facultatifs. */
export interface IWaveformOptions {
  /** Les pistes (`id`) ; absent : toutes les pistes audio décodables. */
  readonly tracks?: readonly number[] | undefined;
  /** Colonnes par piste ; 1 024 par défaut (une tête de tranche en montre 150 à 400). */
  readonly columns?: number | undefined;
  /** La part d'un cœur prise au plus, 0 … 1 ; 0,5 par défaut. */
  readonly share?: number | undefined;
  /** Annule le calcul. */
  readonly signal?: AbortSignal | undefined;
}

export const SLICE_MS = 8;
export const QUEUE = 16;

interface ILane {
  readonly t: IAudioTrack;
  readonly dec: AudioDecoder;
  readonly peaks: IPeaks;
  readonly scale: number;
  readonly prim: number;
  planes: Float32Array[];
}

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

export async function analyseWaveforms(
  bytes: IByteSource,
  options: IWaveformOptions = {},
  demux: (s: IByteSource) => IDemuxer = (s) => new Mp4Demuxer(s),
): Promise<IWaveform[]> {
  const columns = options.columns ?? 1024;
  const share = Math.min(1, Math.max(0.05, options.share ?? 0.5));
  const rest = SLICE_MS * (1 / share - 1);
  const signal = options.signal;
  const demuxer = demux(bytes);
  const lanes = new Map<number, ILane>();
  /** L'erreur d'un décodeur (posée par son rappel) : la lecture s'arrête. */
  const failures: unknown[] = [];
  try {
    const info = await demuxer.open(signal);
    for (const t of info.tracks) {
      if (t.kind !== "audio" || !t.webCodecs) continue;
      if (options.tracks !== undefined && !options.tracks.includes(t.id))
        continue;
      const { codec, sampleRate, numberOfChannels, description } = t.config;
      const cfg: AudioDecoderConfig = {
        codec,
        sampleRate,
        numberOfChannels,
        ...(description === undefined ? {} : { description }),
      };
      const ok =
        (await AudioDecoder.isConfigSupported(cfg).catch(() => null))
          ?.supported === true;
      const seconds =
        t.durationTicks === null
          ? info.durationS
          : t.durationTicks / t.timescale;
      if (!ok || seconds === null || !(seconds > 0)) continue;
      const peaks = createPeaks(
        sampleRate,
        columns,
        Math.round(seconds * sampleRate),
      );
      const prim = t.delay?.primingFrames ?? 0;
      const lane: ILane = {
        t,
        peaks,
        scale: 1e6 / t.timescale,
        prim,
        planes: [],
        dec: new AudioDecoder({
          output: (a) => {
            try {
              const n = a.numberOfFrames;
              const ch = a.numberOfChannels;
              // Les plans réutilisés : agrandis au plus grand bloc vu, jamais par bloc.
              if (
                lane.planes.length !== ch ||
                (lane.planes[0]?.length ?? 0) < n
              )
                lane.planes = Array.from(
                  { length: ch },
                  () => new Float32Array(n),
                );
              for (let c = 0; c < ch; c++) {
                const p = lane.planes.at(c);
                if (p !== undefined)
                  a.copyTo(p, { planeIndex: c, format: "f32-planar" });
              }
              const at =
                Math.round((a.timestamp * a.sampleRate) / 1e6) - lane.prim;
              lane.peaks.push(lane.planes, ch, n, at);
            } finally {
              a.close();
            }
          },
          error: (e) => {
            failures.push(e);
          },
        }),
      };
      lane.dec.configure(cfg);
      lanes.set(t.id, lane);
    }
    if (lanes.size === 0) return [];
    let slice = performance.now();
    for await (const s of demuxer.samples({
      tracks: [...lanes.keys()],
      ...(signal ? { signal } : {}),
    })) {
      if (failures.length > 0) break;
      const lane = lanes.get(s.trackId);
      if (lane === undefined) continue;
      const pts = s.pts ?? s.dts ?? 0;
      lane.dec.decode(
        new EncodedAudioChunk({
          type: "key",
          timestamp: Math.round(pts * lane.scale),
          duration: Math.round(s.durationTicks * lane.scale),
          data: s.data,
        }),
      );
      while (lane.dec.decodeQueueSize > QUEUE && failures.length === 0)
        await new Promise<void>((r) => {
          lane.dec.addEventListener("dequeue", () => r(), { once: true });
        });
      // La part du cœur : une tranche de travail, puis du repos à proportion.
      const now = performance.now();
      if (now - slice >= SLICE_MS) {
        if (rest > 0) await sleep(rest);
        slice = performance.now();
      }
    }
    signal?.throwIfAborted();
    await Promise.all(
      [...lanes.values()].map((l) =>
        l.dec.flush().catch((e: unknown) => {
          failures.push(e);
        }),
      ),
    );
    const bad = failures.at(0);
    if (bad !== undefined)
      throw bad instanceof Error ? bad : new Error("container : decoder");
    return [...lanes.values()].map((l) => l.peaks.result(l.t.id));
  } finally {
    for (const l of lanes.values()) if (l.dec.state !== "closed") l.dec.close();
    await demuxer.close().catch(() => undefined);
  }
}
