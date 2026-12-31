---
title: "The dummy head behind the decoder"
navTitle: "Dummy head"
description: "What the library keeps from the measurements of a dummy head, and how to use another head."
lang: en
translationOf: ../tete-artificielle.md
sourceHash: e73396d10e49
module: "@nodefony/media"
topic: media-tete-artificielle
audience: [developer]
tags: [media, audio, binaural, decoder]
tests: none
status: experimental
order: 160
updated: 2026-12-31
source: "web/spatial"
---

# The dummy head behind the decoder

> The library's headphone rendering comes from the measurements of a dummy head. This page says what the library keeps from them, and how to use another head.

📍 [Media](index.md) › Sound › **Dummy head**

## Glossary

| Term       | Meaning                                                                                    |
| ---------- | ------------------------------------------------------------------------------------------ |
| Dummy head | An artificial head in which each ear is a microphone.                                      |
| Response   | What a microphone receives when the loudspeaker plays a very short click.                  |
| AmbiX      | The format of the 16 channels of the scene: ACN ordering, SN3D normalization.              |
| MagLS      | A way to compute the decoder that, in the highs, fits the level and leaves the phase free. |

## What is a dummy head?

Two microphones spaced a head's width apart are not enough: what tells you where a sound comes from is what the head and the pinnae do to it before it enters the ear. A dummy head has the shape of a head, two pinnae, and a microphone in each ear.

![The dummy head from the front, in profile and in section: a microphone behind each pinna, at the end of a short canal.](../images/binaural-dummy-head-en.light.svg "To the scale of the overall dimensions: 180 × 280 × 220 mm. The inside is a sketch of the principle.")

1. The pinna, molded like a human ear. There are two.
2. The canal, behind the pinna.
3. The microphone: an omnidirectional capsule, one per ear.
4. The base.
5. A microphone-stand thread.

The measurement itself is [drawing 4 of the binaural page](binaural.md): an arc of loudspeakers at 1.2 m, the head turning, one pair of responses per direction.

## The model: 16 filters per ear

![The two decoder responses for a source in front: they almost overlap.](../images/binaural-impulse-0-en.light.svg "The responses of the library's decoder, source in front: both ears receive almost the same thing, at the same time.")

The library ships no measured response. It keeps a summary of them: one filter per scene channel and per ear.

|             |                                                                                |
| ----------- | ------------------------------------------------------------------------------ |
| Shape       | 16 filters per ear, 256 taps at 48 kHz (5.3 ms).                               |
| Computation | Least squares over all the measured directions; above 2 kHz, the MagLS method. |
| Loading     | On demand, the first time you switch to headphones.                            |

The filters are data: the library accepts any set of the same shape, another head or measurements made on the listener.

```ts
interface IBinauralFilters {
  readonly order: 1 | 2 | 3; // (order + 1)² filters per ear
  readonly sampleRate: number; // in Hz
  readonly left: readonly Float32Array[]; // one filter per channel, ACN order
  readonly right: readonly Float32Array[]; // same, all of the same length
}
```

```ts
import type { IConsole } from "@nodefony/media/web";
import type { IBinauralFilters } from "@nodefony/media/web/spatial";

export function listenWithOwnHead(
  desk: IConsole,
  filters: IBinauralFilters,
): void {
  desk.listen({ mode: "binaural" }, { decoder: filters });
}
```

## Pitfalls

- It is not your head: you may confuse front and back, or hear a sound higher than it is placed.
- Sixteen channels smooth things out: the notches in the highs are shallower than on the measured head.
- The channels are in AmbiX format. A first- or second-order decoder only reads the first channels.
- If the sample rate of the filters is not that of the audio output, the library resamples them. A malformed set is refused with a `SpatialError`.

## Going further

- ⬆️ **Back to the hub**: [Media](index.md)
- Next: [Binaural, in drawings](binaural.md)
- Measurements: SADIE II database, version 2-2, AudioLab, University of York, Apache 2.0 license: [doi:10.5281/zenodo.12092466](https://doi.org/10.5281/zenodo.12092466).
- Channel format: Nachbar, Zotter, Deleflie, Sontacchi, ["ambiX – A Suggested Ambisonics Format", Ambisonics Symposium 2011](https://ambisonics-symposium.org/proceedings-of-the-ambisonics-symposium-2011/ambix-a-suggested-ambisonics-format/view).
- KU 100 is a Neumann product: [KU 100 product page](https://www.neumann.com/en/products/microphones/ku-100/).
