---
title: "Formats and standards"
description: "What the library reads, writes and measures, and the official text behind each rule."
lang: en
translationOf: ../formats-et-normes.md
sourceHash: be27c1209ad0
module: "@nodefony/media"
topic: media-formats-normes
audience: [developer]
tags: [media, formats, codecs, standards]
tests: none
status: experimental
order: 260
updated: 2026-12-31
source: "format"
---

# Formats and standards

> Before you choose a format or claim compliance, check what the library reads, writes and measures, and the official text behind it.

📍 [Media](index.md) › Reference › **Formats and standards**

## Glossary

| Term      | Meaning                                                |
| --------- | ------------------------------------------------------ |
| Container | The wrapper: it holds the tracks and their timestamps. |
| Codec     | How a track is compressed.                             |
| LUFS      | The unit of perceived loudness.                        |

## What does the library read and write?

The library opens and builds **containers**. It contains **no codec**: the browser, or your ffmpeg, does the compressing and decompressing.

| Container                | Read    | Write           |
| ------------------------ | ------- | --------------- |
| MP4, whole or fragmented | yes     | fragmented only |
| MPEG-TS, for HLS         | yes     | yes             |
| HLS playlist             | yes     | yes             |
| Matroska, WebM, WAV, Ogg | not yet | not yet         |

| Codec in an MP4           | Read the track | Write the track |
| ------------------------- | -------------- | --------------- |
| H.264, H.265, AV1, VP9    | yes            | yes             |
| AAC, Opus, FLAC, PCM      | yes            | yes             |
| MP3, AC-3, E-AC-3         | yes            | no              |
| `tx3g` subtitles          | yes            | yes             |
| WebVTT subtitles (`wvtt`) | yes            | no              |

"Read the track" means getting the compressed data out of it. Decoding it depends on the browser: AC-3 and E-AC-3, for example, are decoded on the server.

**Not supported**: DASH, low-latency HLS, protected videos (DRM).

### The safe choice

H.264 and AAC-LC, 48 kHz, stereo: in an MP4 for a file, in HLS for a live stream. To ask a specific browser, see [A video won't play](video-qui-ne-se-lit-pas.md).

## How the library does it: every rule has its text

ISO texts are sold; the IETF, W3C, ITU and EBU texts cited here are free to read.

| What you are doing              | The text                                                    |
| ------------------------------- | ----------------------------------------------------------- |
| Serving HLS                     | [RFC 8216](https://www.rfc-editor.org/info/rfc8216)         |
| Serving a file by byte ranges   | [RFC 9110](https://www.rfc-editor.org/info/rfc9110)         |
| Naming a codec (`avc1.640028`)  | [RFC 6381](https://www.rfc-editor.org/info/rfc6381)         |
| Naming a language (`fr`)        | [RFC 5646](https://www.rfc-editor.org/info/rfc5646)         |
| Reading or writing an MP4       | [ISO/IEC 14496-12](https://www.iso.org/standard/85596.html) |
| Segmenting an MPEG-TS           | [ISO/IEC 13818-1](https://www.iso.org/standard/91403.html)  |
| Understanding an H.264 picture  | [ITU-T H.264](https://www.itu.int/rec/T-REC-H.264/en)       |
| Measuring loudness              | [ITU-R BS.1770](https://www.itu.int/rec/R-REC-BS.1770/en)   |
| Aiming for −23 LUFS             | [EBU R 128](https://tech.ebu.ch/docs/r/r128.pdf)            |
| Reading a loudness meter        | [EBU Tech 3341](https://tech.ebu.ch/docs/tech/tech3341.pdf) |
| Downmixing 5.1 to stereo        | [ITU-R BS.775](https://www.itu.int/rec/R-REC-BS.775/en)     |
| Placing loudspeakers            | [ITU-R BS.2051](https://www.itu.int/rec/R-REC-BS.2051/en)   |
| Placing a sound between them    | [ITU-R BS.2127](https://www.itu.int/rec/R-REC-BS.2127/en)   |
| Lining up with color bars       | [SMPTE RP 219-1](https://pub.smpte.org/doc/rp219-1/)        |
| Setting the black level (PLUGE) | [ITU-R BT.814](https://www.itu.int/rec/R-REC-BT.814/en)     |
| Syncing sound to picture        | [EBU R 37](https://tech.ebu.ch/docs/r/r037.pdf)             |

### In code: name what a file contains

```ts
import { blobByteSource } from "@nodefony/media/web/container";
import { Mp4Demuxer } from "@nodefony/media/format/mp4/demux";

export async function describe(file: File): Promise<string[]> {
  const demuxer = new Mp4Demuxer(blobByteSource(file));
  const info = await demuxer.open();
  await demuxer.close();
  return info.tracks.map((track) =>
    track.kind === "audio" || track.kind === "video"
      ? `${track.kind} ${track.config.codec}`
      : track.kind,
  );
}
```

For a common MP4, you should read `video avc1.…` and `audio mp4a.40.2`. The file is not loaded in full.

## Pitfalls

- **Confusing container and codec**: an `.mp4` can hold video that your browser cannot play.
- **Trusting the extension**: the library looks at the first bytes, not at the name.
- **Loudness above 48 kHz**: the latest edition of BS.1770 (BS.1770-6) requires filtering out everything above 24 kHz, which the library's measurement does not do. At 48 kHz and below, nothing changes.
- **Aiming for −23 LUFS everywhere**: it is the target for European broadcasting, not a law of the web.

## Going further

- ⬆️ **Back**: [Home](index.md) · [A video won't play](video-qui-ne-se-lit-pas.md) · [Levels and meters](niveaux-et-vumetres.md)
- What a browser can encode and decode: [WebCodecs codec registry](https://www.w3.org/TR/webcodecs-codec-registry/).
