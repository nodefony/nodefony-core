---
title: "Recording a take"
description: "Record the sound and picture you mix into an MP4 file, in memory, on disk or on a server."
lang: en
translationOf: ../enregistrer-une-prise.md
sourceHash: b5c86e0ef3f7
module: "@nodefony/media"
topic: media-enregistrer-prise
audience: [developer]
tags: [media, recording, mp4]
tests: none
status: experimental
order: 210
updated: 2026-12-31
source: "web/capture"
---

# Recording a take

> You want to keep what you mix, sound and picture, in an MP4 file that anyone can open.

📍 [Media](index.md) › Picture › **Recording a take**

## Glossary

| Term   | Meaning                                          |
| ------ | ------------------------------------------------ |
| Take   | One recording, from start to stop.               |
| Output | What the console sends out once the mix is done. |
| Sink   | Where the bytes go: a file, memory, a server.    |

## What is a take?

The library takes the sound from a console **output** and the picture from the vision mixer, compresses them in the browser, and writes an MP4. The picture is optional.

```mermaid
flowchart LR
  A["Console<br/>output"] -- sound --> C["Take"]
  B["Vision mixer<br/>picture"] -- picture --> C
  C --> D["File"]
  C --> E["Memory"]
  C --> F["Server,<br/>in segments"]
```

## How the library does it: record the output

You record what comes out of the mix, never a source going into it: the file then holds what your audience saw and heard.

### In code

```ts
import type { IConsole } from "@nodefony/media/web";
import { createMp4Capture, memorySink } from "@nodefony/media/web/capture";

export async function record(
  desk: IConsole,
  context: AudioContext,
  video: HTMLCanvasElement,
) {
  const out = desk.addOutput("take", {
    source: "master",
    destination: { kind: "stream" },
    format: "stereo",
  });
  const sink = memorySink();
  const capture = createMp4Capture({
    sink,
    audio: { node: out.output, context },
    video,
  });
  await capture.start();
  return async (): Promise<Blob> => {
    await capture.stop();
    return sink.blob();
  };
}
```

The `context` is `media.audio.engine.session.context`. The returned function stops the take and gives you the file. You should be able to open it in your usual player, with sound and picture in sync.

### Choose the sink

| Sink                      | For                          | Limit                                           |
| ------------------------- | ---------------------------- | ----------------------------------------------- |
| `memorySink()`            | A short take, in any browser | 256 MiB by default                              |
| `fileSystemSink(handle)`  | A longer take, on disk       | Chrome and Edge; nothing on disk until you stop |
| `segmentRecorder(target)` | A long take, sent as you go  | You need a server that accepts uploads          |

For the disk, ask for the location inside the gesture with `showSaveFilePicker`, then pass its handle to `fileSystemSink`. For the server:

```ts
import { httpTarget, segmentRecorder } from "@nodefony/media/record";
import { createMp4Capture } from "@nodefony/media/web/capture";

export function recordToServer(
  node: AudioNode,
  context: AudioContext,
  video: HTMLCanvasElement,
) {
  const sink = segmentRecorder(httpTarget("/api/takes/42"), {
    onState: (state) =>
      console.info(state.segments, state.sent, state.retrying),
  });
  return createMp4Capture({
    sink,
    segmentSeconds: 6,
    audio: { node, context },
    video,
  });
}
```

Each 6 s segment is sent with `PUT` as soon as it is complete. The recorder catches up after a network outage; closing the page only loses the end.

### During the take

- `capture.addCue("Bonjour")` adds a subtitle, if you passed `text: { language: "fra", label: "Français" }` at the start.
- `capture.setVideo(other)` changes the picture without a gap; `null` freezes it, and the sound continues.
- `capture.seconds` and `capture.bytes`: what you need to display a counter.

### Read the report

| Field of `stop()` | Good sign                                                      |
| ----------------- | -------------------------------------------------------------- |
| `droppedFrames`   | Zero, or close to it.                                          |
| `repeatedFrames`  | It does not climb while the picture is moving.                 |
| `restarts`        | Zero: the encoder was never restarted.                         |
| `audioCodec`      | `mp4a.40.2` (AAC), or `opus` if the browser cannot encode AAC. |

## Pitfalls

- **Closing the page**: to a file or to memory, the take is lost until you have called `stop()`.
- **Starting without a picture**: you cannot add one later.
- **Switching tabs**: in Firefox, the picture of a video freezes; Chrome keeps going.
- **Changing the picture size**: the new picture is fitted into the original frame, with black bars.
- **A refusal** throws `CaptureError`, with a `reason`: `unsupported`, `video`, `origin`, `state`, `encoder` or `empty`. `origin`: the picture comes from another site that does not allow your page.
- **A stuck disk**: beyond 200 MB waiting to be written, the take stops with a `FormatError` whose `reason` is `limit`. This is not a size limit: a sink that keeps up records without bound. With a file, nothing reaches the disk while the sink does not respond; for a long take, prefer segments.

## Going further

- ⬆️ **Back**: [Home](index.md) · [The vision mixer](regie-image.md) · [Monitoring and outputs](ecoutes-et-sorties.md)
- Encoding in the browser: [WebCodecs](https://www.w3.org/TR/webcodecs/).
