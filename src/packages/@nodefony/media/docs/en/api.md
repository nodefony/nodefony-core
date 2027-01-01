---
title: "The entry map"
description: "Every public entry point of the library, where it runs, and a short example to copy."
lang: en
translationOf: ../api.md
sourceHash: 281634af3c40
module: "@nodefony/media"
topic: media-api
audience: [developer]
tags: [media, api, reference]
tests: none
status: experimental
order: 280
updated: 2026-12-31
source: "nodefony"
---

# The entry map

> You know what you want to do, but not what to import: find the entry point, copy the example, then let your editor show the rest.

📍 [Media](index.md) › Reference › **The entry map**

## Glossary

| Term        | Meaning                                              |
| ----------- | ---------------------------------------------------- |
| Entry point | A public import path, such as `@nodefony/media/web`. |
| Anywhere    | Works in the page and on the server.                 |

## What is an entry point?

The library is split into small doors, so that your page only loads what it uses. The full signatures are in the installed types: your editor displays them.

| You want to…                        | Entry point                                                            | Where    |
| ----------------------------------- | ---------------------------------------------------------------------- | -------- |
| Mix sound                           | `/web`                                                                 | page     |
| Play a video                        | `/web/player/element`                                                  | page     |
| Open a microphone, a camera, a file | `/web/sources`                                                         | page     |
| Mix pictures                        | `/web/mixer`                                                           | page     |
| Record                              | `/web/capture`                                                         | page     |
| Serve a live stream or a recording  | `@nodefony/media`                                                      | server   |
| Read or write an MP4                | `/format/mp4/demux`, `/format/mp4/mux`                                 | anywhere |
| Load your own WebAssembly           | `/runtime`, see [Settings and WebAssembly](reglages-et-webassembly.md) | page     |

## How the library does it: pay for what you use

Three families: the page (`/web…`), the server (`@nodefony/media` and `/server`), and what works anywhere. A server import never goes in the page.

## In the page

### `@nodefony/media/web`

The console: channel strips, buses, outputs, meters. See [First sound, first console](premier-son-et-console.md).

```ts
import { composeMedia, createConsole } from "@nodefony/media/web";

const media = composeMedia(null); // once per page
export const desk = () => {
  const { graph } = media.audio.engine; // `null` before `unlock()`
  return graph === null ? null : createConsole(graph);
};
```

### `@nodefony/media/web/spatial`

Place a sound around the listener. See [Placing a sound](placer-un-son.md).

```ts
import { createConsole, type IAudioGraph } from "@nodefony/media/web";
import { consolePlacement } from "@nodefony/media/web/spatial";

export const desk = (graph: IAudioGraph) =>
  createConsole(graph, { spatial: consolePlacement });
```

### `@nodefony/media/web/spatial/ku100`

The headphone filters, to load only for [binaural](binaural.md) listening.

```ts
export const loadDecoder = async () =>
  (await import("@nodefony/media/web/spatial/ku100")).KU100;
```

### `@nodefony/media/web/spatial/ui`

The map where you move sounds with the mouse or the keyboard.

```ts
import { createPlacementController } from "@nodefony/media/web/spatial/ui";

export const map = (canvas: HTMLCanvasElement) =>
  createPlacementController(
    { canvas },
    {
      mode: { mode: "binaural" },
      sources: [],
      selected: "",
      onPlace: (id, patch) => console.info(id, patch),
    },
  );
```

### `@nodefony/media/web/sources`

Open a microphone, a camera, a radio or a file the same way. See [Sources](sources.md).

```ts
import { micDriver } from "@nodefony/media/web/sources";

export const drivers = { mic: micDriver("Microphones") }; // pass it to `createSources`
```

### `@nodefony/media/web/player/element`

The player tag. See [The player](lecteur.md).

```ts
import { defineNodefonyPlayer } from "@nodefony/media/web/player/element";

defineNodefonyPlayer();
```

### `@nodefony/media/web/player`

The same player without the tag, on your own `<video>`.

```ts
import { createPlayer } from "@nodefony/media/web/player";

export const play = (video: HTMLVideoElement, url: string) =>
  createPlayer(video, { source: { url, live: false } });
```

### `@nodefony/media/web/video`

Deinterlace broadcast video.

```ts
import { deinterlace } from "@nodefony/media/web/video";

export const smooth = (video: HTMLVideoElement, canvas: HTMLCanvasElement) =>
  deinterlace(video, canvas);
```

### `@nodefony/media/web/mixer`

The vision mixer: cut, mix, key. See [The vision mixer](regie-image.md).

```ts
import { colorBarsSource, createMixer } from "@nodefony/media/web/mixer";

const mixer = await createMixer();
mixer.add("bars", colorBarsSource());
mixer.cutTo("bars");
```

### `@nodefony/media/web/screens`

Send a picture to another screen, or show several in a grid.

```ts
import { openScreens } from "@nodefony/media/web/screens";

export const screens = () => openScreens(); // inside a click: the browser asks for permission
```

### `@nodefony/media/web/capture`

Record to MP4. See [Recording a take](enregistrer-une-prise.md).

```ts
import { createMp4Capture, memorySink } from "@nodefony/media/web/capture";

export const take = (node: AudioNode, context: AudioContext) =>
  createMp4Capture({ sink: memorySink(), audio: { node, context } });
```

### `@nodefony/media/web/container`

Play a local file track by track, without a video tag.

```ts
import { openContainerSource } from "@nodefony/media/web/container";

export const tracks = async (file: File, context: AudioContext) =>
  (await openContainerSource(file, { context })).tracks;
```

### `@nodefony/media/web/container/live`

Follow the sound of a live stream played by a tag, to feed it to the audio graph.

```ts
import { openLiveAudio } from "@nodefony/media/web/container/live";

export const follow = (element: HTMLVideoElement, context: AudioContext) =>
  openLiveAudio({ context, element });
```

### `@nodefony/media/web/container/waveform`

The waveform of a file, in three bands.

```ts
import { computeWaveform } from "@nodefony/media/web/container/waveform";

export const wave = (file: File) => computeWaveform(file, { columns: 800 });
```

### `@nodefony/media/web/clock`

A clock shared by sound and picture, and its display in hours, minutes, seconds, frames.

```ts
import { createRegie, timecodeOf } from "@nodefony/media/web/clock";

export const clock = (context: AudioContext) =>
  timecodeOf(createRegie(context).now(), 25);
```

## On the server

### `@nodefony/media`

The two services: [serving a live stream](servir-un-direct.md), [playing back recordings](relire-des-enregistrements.md).

```ts
import type { IMediaLive } from "@nodefony/media";

export const audience = (live: IMediaLive) =>
  live.lives().map((l) => l.present);
```

### `@nodefony/media/server`

The same building blocks without Nodefony: HLS assistant and relay, writing a live stream, reading a file from disk.

```ts
import { open } from "node:fs/promises";
import { fileByteSource } from "@nodefony/media/server";

export const bytes = async (path: string) =>
  fileByteSource(await open(path, "r"));
```

## Anywhere

### `@nodefony/media/model`

The math for sound and tracks: decibels, targets, language names.

```ts
import { TARGET_LUFS, dbToGain } from "@nodefony/media/model";

dbToGain(-6); // about 0.5
TARGET_LUFS; // -23
```

### `@nodefony/media/format`

Segment an MPEG-TS and write HLS playlists.

```ts
import { planSegments, vodPlaylist } from "@nodefony/media/format";

const cuts = planSegments(
  [
    { ms: 0, offsetBytes: 0 },
    { ms: 6000, offsetBytes: 940_000 },
  ],
  1_880_000,
  6000,
);
vodPlaylist(cuts, (n) => `${n}.ts`);
```

### `@nodefony/media/format/core`

The contract all containers share: a byte source, a sink, tracks.

```ts
import { bytesSource } from "@nodefony/media/format/core";

export const source = (bytes: Uint8Array) => bytesSource(bytes);
```

### `@nodefony/media/format/mp4/demux`

Read an MP4: tracks, duration, samples. See [Formats and standards](formats-et-normes.md).

```ts
import type { IByteSource } from "@nodefony/media/format/core";
import { Mp4Demuxer } from "@nodefony/media/format/mp4/demux";

export const duration = async (source: IByteSource) =>
  (await new Mp4Demuxer(source).open()).durationS;
```

### `@nodefony/media/format/mp4/mux`

Write a fragmented MP4 from data that is already compressed.

```ts
import type { IByteSink } from "@nodefony/media/format/core";
import { Mp4Muxer } from "@nodefony/media/format/mp4/mux";

export const writer = (sink: IByteSink) => new Mp4Muxer(sink); // addTrack, start, write, finish
```

### `@nodefony/media/record`

Upload a recording to a server segment by segment, and resume after an outage.

```ts
import { httpTarget, segmentRecorder } from "@nodefony/media/record";

export const recorder = segmentRecorder(httpTarget("/api/takes/42"));
```

### `@nodefony/media/switcher`

The vision mixer's logic without any picture: useful for testing it.

```ts
import { Switcher } from "@nodefony/media/switcher";

const switcher = new Switcher();
switcher.add("camera", 0);
switcher.cutTo("camera", 1);
```

### `@nodefony/media/generate`

Generate color bars, noise and test signals. See [Color bars and PLUGE](mire-et-pluge.md).

```ts
import { colorBars } from "@nodefony/media/generate";

export const bars = colorBars({ width: 1920, height: 1080 });
```

### `@nodefony/media/testing`

Signals and measurements for your own tests.

```ts
import { maxStep, sine } from "@nodefony/media/testing";

maxStep(sine(440, -20, 1, 48_000)); // the largest jump between two samples
```

## Pitfalls

- **Importing `/server` or `@nodefony/media` in the page**: these entry points are made for Node.
- **Calling `composeMedia` twice**: a page has only one sound engine.
- **Importing an internal file of the library**: only the entry points on this page are public, the rest may change.

## Going further

- ⬆️ **Back**: [Home](index.md) · [Install and open](installer-et-ouvrir.md) · [The signal path](trajet-du-signal.md)
