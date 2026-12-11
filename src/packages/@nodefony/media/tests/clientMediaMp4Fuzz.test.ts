/**
 * `media/format/mp4` au banc de robustesse commun (D15) : les fixtures de
 * `fixtures/mp4/` (ffmpeg sur signaux de synthèse, commandes dans
 * `fixtures/mp4/index.ts`), tronquées à toutes les longueurs et abîmées
 * 10 000 fois. Le banc est dans `fixtures/formatFuzz.ts` ; ici, seulement ce
 * qui branche le MP4. Les échantillons des pistes de sous-titres passent en
 * plus par `readTextSample` : une phrase abîmée ne lève, elle aussi, que
 * `FormatError`.
 */
import type {
  IByteSource,
  IDemuxer,
  IFormatLimits,
  IMediaInfo,
  ISample,
} from "../src/format/core/index";
import { Mp4Demuxer, readTextSample } from "../src/format/mp4/demux";
import { describeFormatFuzz } from "./fixtures/formatFuzz";
import { mp4Fixture } from "./fixtures/mp4/index";

/** Le lecteur MP4, qui lit aussi les phrases de chaque échantillon texte. */
class TextReadingDemuxer implements IDemuxer {
  readonly #inner: Mp4Demuxer;
  #info: IMediaInfo | null = null;
  constructor(source: IByteSource, limits: IFormatLimits) {
    this.#inner = new Mp4Demuxer(source, { limits });
  }
  async open(signal?: AbortSignal): Promise<IMediaInfo> {
    this.#info = await this.#inner.open(signal);
    return this.#info;
  }
  async *samples(
    options?: Parameters<IDemuxer["samples"]>[0],
  ): AsyncIterableIterator<ISample> {
    for await (const s of this.#inner.samples(options)) {
      const track = this.#info?.tracks.find((t) => t.id === s.trackId);
      if (track?.kind === "text") readTextSample(track, s);
      yield s;
    }
  }
  seek(seconds: number, signal?: AbortSignal): Promise<number> {
    return this.#inner.seek(seconds, signal);
  }
  close(): Promise<void> {
    return this.#inner.close();
  }
}

describeFormatFuzz({
  name: "mp4",
  open: (source, limits) => new TextReadingDemuxer(source, limits),
  chunked: [
    "avc-aac-fragmented.mp4",
    "avc-aac-sidx.mp4",
    "avc-aac-noindex.mp4",
    "pcm-s24-fragmented.mp4",
    "movtext-fragmented.mp4",
  ],
  // Les deux premières passent toutes leurs longueurs : `moov` en tête puis
  // échantillons (progressif), et fragments.
  fixtures: Object.fromEntries(
    [
      "avc-aac-faststart.mp4",
      "avc-aac-fragmented.mp4",
      "avc-aac-progressive.mp4",
      "avc-aac-sidx.mp4",
      "avc-aac-noindex.mp4",
      "pcm-s24-fragmented.mp4",
      "pcm-s16.mp4",
      "opus-51.mp4",
      "flac-71.mp4",
      "hevc-hvc1.mp4",
      "av1.mp4",
      "pcm-lpcm.mov",
      "avc-aac-movtext.mp4",
      "movtext-fragmented.mp4",
    ].map((name) => [name, mp4Fixture(name)]),
  ),
});
