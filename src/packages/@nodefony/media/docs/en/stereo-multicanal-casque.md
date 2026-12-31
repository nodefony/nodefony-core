---
title: "Stereo, multichannel, headphones"
description: "The console has one declared monitoring mode: stereo, 5.1 or 7.1 loudspeakers, or headphones."
lang: en
translationOf: ../stereo-multicanal-casque.md
sourceHash: 2adaddd9dcfa
module: "@nodefony/media"
topic: media-stereo-multicanal-casque
audience: [developer]
tags: [media, audio, stereo, 5.1, 7.1, headphones]
tests: none
status: experimental
order: 140
updated: 2026-12-31
source: "web/spatial"
---

# Stereo, multichannel, headphones

> "The room has six loudspeakers, and I have headphones." The console has a monitoring mode: stereo, 5.1 or 7.1 loudspeakers, or headphones. You declare it; the library never guesses.

📍 [Media](index.md) › Sound › **Stereo, multichannel, headphones**

## Glossary

| Term            | Meaning                                                          |
| --------------- | ---------------------------------------------------------------- |
| Monitoring mode | What the master goes out on: `stereo`, `speakers` or `binaural`. |
| Layout          | The list of loudspeakers and their order: 5.1, 7.1.              |
| LFE             | The low-frequency channel of 5.1 and 7.1.                        |
| Placing         | Giving a channel strip a direction around the listener.          |
| Downmix         | Bringing a multichannel sound down to two channels.              |

## What is a monitoring mode?

> [!NOTE]
> The screenshots show the console in French.

![The placement window: a head seen from above, and the sources set around it.](../images/placement-1600.webp "Each puck is a channel strip: its position around the head is where you hear the sound.")

You place a channel strip once, by its angle: 0° in front, positive to the right. The monitoring mode decides how that position is rendered.

| Mode                   | What the library does with a placed voice                                  |
| ---------------------- | -------------------------------------------------------------------------- |
| `stereo`               | A pan between left and right.                                              |
| `speakers`, 5.1 or 7.1 | It shares it between the two nearest loudspeakers.                         |
| `binaural`             | It renders it around the head, on headphones: see [Binaural](binaural.md). |

The channel order is fixed: 5.1 = L, R, C, LFE, SL, SR; 7.1 = L, R, C, LFE, BL, BR, SL, SR.

What you should hear: when the mode changes, an 80 ms dip, with no click; the positions are kept.

## How the library does it: a declared mode

```ts
import { createConsole, type IAudioGraph } from "@nodefony/media/web";
import { consolePlacement } from "@nodefony/media/web/spatial";

export async function listenAround(
  graph: IAudioGraph,
  mic: MediaStream,
): Promise<void> {
  const desk = createConsole(graph, { spatial: consolePlacement });
  const voice = desk.addChannel("voice", { stream: mic, kind: "voice" });
  voice.place({ azimuth: 30 }); // 30° to the right, in every mode
  desk.listen({ mode: "speakers", layout: "5.1" }); // throws if the card does not have 6 outputs
  const { KU100 } = await import("@nodefony/media/web/spatial/ku100");
  desk.listen({ mode: "binaural" }, { decoder: KU100 }); // on headphones
}
```

## Pitfalls

- Without `spatial: consolePlacement`, the console is stereo: `place`, and `listen` to another mode, are refused.
- If the sound card does not have enough outputs, `listen` throws `SpatialError` (`channels`) and nothing changes: there is no silent fallback.
- A 5.1 or 7.1 source declares its layout (`layout`): the library does not infer it from the channel count.
- Music is placed on loudspeakers; on headphones it stays panned. A `broadcast` source is never placed.
- The LFE channel is not rendered in stereo or on headphones.
- A recording or an ordinary stream output (mono, stereo) receives the stereo mix, whatever the monitoring mode. Two outputs follow the mode: the `format: "binaural"` output (the control-room headphones while the room stays on loudspeakers) and a 5.1 or 7.1 return on the sound card.
- Binaural is made for headphones: on loudspeakers, the sound is colored.

## Going further

- ⬆️ **Back to the hub**: [Media](index.md)
- Next: [Binaural, in drawings](binaural.md) · [Monitoring and outputs](ecoutes-et-sorties.md)
- Layouts and stereo downmix: [ITU-R BS.775](https://www.itu.int/rec/R-REC-BS.775/en).
