---
title: "Sources"
description: "Open a microphone, a camera, a radio, a file or a shared screen the same way, and swap one for another."
lang: en
translationOf: ../sources.md
sourceHash: c6abedff1be9
module: "@nodefony/media"
topic: media-sources
audience: [developer]
tags: [media, sources, microphone, camera, file]
tests: none
status: experimental
order: 170
updated: 2026-12-31
source: "web/sources"
---

# Sources

> Microphone, camera, radio, file, shared screen: you want to open them all the same way, and replace one with another without touching the rest.

📍 [Media](index.md) › Picture › **Sources**

## Glossary

| Term          | Meaning                                                                         |
| ------------- | ------------------------------------------------------------------------------- |
| Source        | Whatever brings in sound, a picture, or both.                                   |
| Driver        | What knows how to open one type of source.                                      |
| Registry      | The object that opens sources and knows who is using them.                      |
| Channel strip | The console channel the source feeds.                                           |
| Gesture       | A click or a key press: the browser requires one for a microphone or for sound. |

## What is a source?

An object with sound, a picture, a state, and sometimes a transport (a file can be paused, a radio cannot). A camera with its microphone is **one** source, so a single channel strip.

```mermaid
flowchart LR
  A["Microphone<br/>driver"] --> D["Registry"]
  B["Camera<br/>driver"] --> D
  C["File<br/>driver"] --> D
  D --> E["Open<br/>source"]
  E -- sound --> F["Channel<br/>strip"]
  E -- picture --> G["Vision<br/>mixer"]
```

![The top of a channel strip: the input, the name, the source type, the input peak and the gain.](../images/strip-head-n-800.webp "A console built with the library: the source type decides which settings are allowed.")

> [!NOTE]
> The screenshots show the console in French.

1. The input: the source connected to the channel strip.
2. The name, and the source type.
3. The input peak: it moves as soon as the source delivers sound.
4. The gain, to turn down if the peak goes into the red.

## How the library does it: one driver per type

| Driver                                     | Opens                                                           | Tested                          |
| ------------------------------------------ | --------------------------------------------------------------- | ------------------------------- |
| `micDriver`                                | A microphone, with no browser processing                        | Chrome; never Firefox           |
| `cameraDriver`                             | A camera and its microphone, 1280 × 720 at 25 frames per second | Chrome, Safari; never Firefox   |
| `shareDriver`                              | A screen, a window or a tab                                     | Chrome; Safari refuses a window |
| `httpStreamDriver`                         | A web radio                                                     | Chrome, Safari                  |
| `hlsDriver`                                | An HLS stream, sound and picture                                | Chrome                          |
| `fileDriver`                               | A local file, one source per audio track                        | Chrome                          |
| `barsDriver`, `plugeDriver`, `noiseDriver` | Color bars, black level setup, noise                            | Chrome                          |

### In code

```ts
import type { IAudioGraph, IConsole } from "@nodefony/media/web";
import {
  cameraDriver,
  createSources,
  isSourceError,
  micDriver,
  openStrip,
} from "@nodefony/media/web/sources";

export async function wireMic(
  graph: IAudioGraph,
  desk: IConsole,
  button: HTMLButtonElement,
): Promise<void> {
  const sources = createSources(
    {
      context: graph.context,
      element: (element, transport) =>
        graph.elementNode({ element, transport }),
      input: (input) => graph.inputNode(input),
    },
    { mic: micDriver("Microphones"), camera: cameraDriver("Cameras") },
  );
  await sources.types.mic.prepare(); // BEFORE the gesture
  button.onclick = async () => {
    try {
      const mic = await sources.types.mic.open({}); // INSIDE the gesture
      openStrip(desk, "voice", { source: mic }, { sources, closed: true });
    } catch (e) {
      if (!isSourceError(e)) throw e;
      console.warn(e.reason);
    }
  };
}
```

The browser asks for access to the microphone. The channel strip opens closed (`closed`), with its fader down: raise the fader, and you should see the meter move, then hear yourself.

### Change source without changing channel strip

```ts
import type { IConsoleSource, ISourceStrip } from "@nodefony/media/web/sources";

export async function swap(
  strip: ISourceStrip,
  next: IConsoleSource,
): Promise<void> {
  await strip.setInput({ source: next }, { closed: true });
}
```

Between two sources of the same kind, the change is a 30 ms crossfade. Otherwise the channel strip is rebuilt, with about 0.2 s of silence.

### Know what state a source is in

| `state.phase` | What is happening                                                      |
| ------------- | ---------------------------------------------------------------------- |
| `ready`       | It is delivering.                                                      |
| `waiting`     | It is waiting: network, busy device.                                   |
| `lost`        | Lost. A live stream or a device recovers by itself when it comes back. |
| `closed`      | Finished. A screen share stopped by the person ends up here.           |

| `reason` for a refusal | What to say                                      |
| ---------------------- | ------------------------------------------------ |
| `denied`               | Access was denied, or there was no user gesture. |
| `missing`              | No device found.                                 |
| `busy`                 | Already open here: reuse that one.               |
| `unsupported`          | This browser cannot do it.                       |

Other reasons exist (`limit`, `format`, `network`, `aborted`, `failed`) and the list may grow: keep a default message.

## Pitfalls

- **Calling `prepare()` inside the gesture**: the loading time can make the browser forget the gesture. Call it when you show the choice.
- **Thinking the registry closes sources**: it counts, it closes nothing. Call `source.close()` to turn off a microphone.
- **A microphone and loudspeakers**: the microphone has no echo cancellation by default. Wear headphones, or turn on `echoCancellation` with `tune`.
- **Safari** only holds one capture of each type: opening a second microphone cuts off the first.
- **A web radio** cannot be processed: meter, fader and mute only.

## Going further

- ⬆️ **Back**: [Home](index.md) · [Connecting a source](brancher-une-source.md) · [The vision mixer](regie-image.md)
- Access to microphones and cameras: [Media Capture and Streams](https://www.w3.org/TR/mediacapture-streams/).
