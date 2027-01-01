---
title: "Troubleshooting"
description: "Start from what you see or hear, measure each step, and find out whether the file, the server or the page is at fault."
lang: en
translationOf: ../diagnostiquer.md
sourceHash: 730e63be1518
module: "@nodefony/media"
topic: media-diagnostiquer
audience: [developer]
tags: [media, troubleshooting, measurement]
tests: none
status: experimental
order: 270
updated: 2026-12-31
source: "skill/scripts"
---

# Troubleshooting

> It doesn't work, and you don't know whether the file, the server or the page is at fault: start from what you observe.

📍 [Media](index.md) › Reference › **Troubleshooting**

## Glossary

| Term    | Meaning                                                        |
| ------- | -------------------------------------------------------------- |
| Symptom | What you see or hear, not what you suspect.                    |
| CORS    | The permission another site gives your page to read its files. |
| CSP     | The list of what your own page is allowed to load.             |

## What makes a good diagnosis?

One measurement at each step, following the path: the file, then the server, then the page. The first step that fails is the culprit.

```mermaid
flowchart LR
  A["File<br/>probe"] --> B["Segments<br/>decode-check"]
  B --> C["Server<br/>hls-check"]
  C --> D["Page<br/>console"]
  D --> E["Levels<br/>levels"]
```

## How the library does it: measure before you fix

The tools come with the library, in a folder with a rather long path; put it in a variable.

```bash
S=node_modules/@nodefony/media/skills/nodefony-media/scripts
node $S/probe.mjs video.ts
node $S/decode-check.mjs segment.ts --strict
node $S/hls-check.mjs https://example.org/live/index.m3u8 --live 2 --origin https://app.example.org
node $S/levels.mjs take.mp4
```

| Tool               | What it tells you                                                  | What it needs   |
| ------------------ | ------------------------------------------------------------------ | --------------- |
| `probe.mjs`        | What the file contains, and what will trouble a browser            | ffmpeg, ffprobe |
| `decode-check.mjs` | Whether a segment really decodes                                   | ffmpeg, ffprobe |
| `hls-check.mjs`    | Whether the server serves correct HLS, access permissions included | nothing         |
| `levels.mjs`       | The loudness and the peaks                                         | ffmpeg          |

The exit code: `0` measured (read `warnings` anyway), `1` fault found, `2` wrong call or missing tool. If ffmpeg is not in your path, set `NF_FFMPEG_PATH` and `NF_FFPROBE_PATH`.

### No sound

| Check                                | What to do                                                           |
| ------------------------------------ | -------------------------------------------------------------------- |
| Is the sound unlocked?               | If not, call `unlock()` inside a click.                              |
| Is the connection refused?           | If so, read `reason`, below.                                         |
| Is the channel strip's meter moving? | Yes: look after the strip (fader, mute, output). No: look before it. |

```ts
import { MediaRouteError, composeMedia } from "@nodefony/media/web";

const media = composeMedia(null); // only once per page

export async function diagnose(video: HTMLVideoElement): Promise<string> {
  const session = await media.audio.engine.session.unlock(); // INSIDE a click
  if (session !== "running") return `sound blocked: ${session}`;
  try {
    media.audio.attach(video, "cors");
    return "connected";
  } catch (e) {
    if (e instanceof MediaRouteError) return e.reason;
    throw e;
  }
}
```

| `reason`     | Fix                                                                      |
| ------------ | ------------------------------------------------------------------------ |
| `not-cors`   | Allow your page on the video's server, and put `crossorigin` on the tag. |
| `native-hls` | Native HLS keeps its sound to itself: the console cannot take it.        |
| `not-ready`  | Wait for the first frame before connecting.                              |

### Black screen, frozen picture, live stream cut off

| Symptom                                     | First step                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Black screen right from the start           | `probe.mjs` on the source, then the CSP messages in the console.                                 |
| The picture freezes and so does the sound   | The audio context is suspended: `unlock()` inside a click.                                       |
| The picture freezes, page in the background | Normal: the browser is saving power.                                                             |
| The live stream closes during a pause       | The page no longer requests anything: `touch`, see [Serving a live stream](servir-un-direct.md). |
| Startup is slow                             | Read `player.state?.timeline`, below.                                                            |
| The LUFS measurement does not start         | It needs HTTPS (or `localhost`), and a CSP that lets its module load.                            |

`timeline` gives four times since the start, in milliseconds: `manifestMs`, `segmentMs`, `bufferedMs`, `firstFrameMs`. The largest jump between two of them points to the culprit: the server before `segmentMs`, decoding after `bufferedMs`.

## Pitfalls

- **Fixing before measuring**: change two things at once, and you no longer know which one mattered.
- **Reading a `0` exit code too fast**: it means "measured", not "perfect".
- **Testing without a real click**: a script that clicks for you does not always unlock the sound.
- **Testing on `localhost` only**: HTTPS, CORS and CSP do not behave there as they do online.

## Going further

- ⬆️ **Back**: [Home](index.md) · [A video won't play](video-qui-ne-se-lit-pas.md) · [Levels and meters](niveaux-et-vumetres.md)
- ffmpeg and ffprobe: [ffmpeg.org](https://ffmpeg.org/).
