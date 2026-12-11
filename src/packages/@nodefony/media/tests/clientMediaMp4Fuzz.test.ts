/**
 * `media/format/mp4` au banc de robustesse commun (D15) : les fixtures de
 * `fixtures/mp4/` (ffmpeg sur signaux de synthèse, commandes dans
 * `fixtures/mp4/index.ts`), tronquées à toutes les longueurs et abîmées
 * 10 000 fois. Le banc est dans `fixtures/formatFuzz.ts` ; ici, seulement ce
 * qui branche le MP4.
 */
import { Mp4Demuxer } from "../src/format/mp4/demux";
import { describeFormatFuzz } from "./fixtures/formatFuzz";
import { mp4Fixture } from "./fixtures/mp4/index";

describeFormatFuzz({
  name: "mp4",
  open: (source, limits) => new Mp4Demuxer(source, { limits }),
  chunked: [
    "avc-aac-fragmented.mp4",
    "avc-aac-sidx.mp4",
    "avc-aac-noindex.mp4",
    "pcm-s24-fragmented.mp4",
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
    ].map((name) => [name, mp4Fixture(name)]),
  ),
});
