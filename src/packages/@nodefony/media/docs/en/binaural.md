---
title: "Binaural, in drawings"
navTitle: "Binaural"
description: "How ordinary headphones make you hear a sound in front, behind or to the side, in nine drawings."
lang: en
translationOf: ../binaural.md
sourceHash: 9f1d041ff654
module: "@nodefony/media"
topic: media-binaural
audience: [developer]
tags: [media, audio, binaural, headphones]
tests: none
status: experimental
order: 150
updated: 2026-12-31
source: "web/spatial"
---

# Binaural, in drawings

> How ordinary headphones make you hear a sound in front, behind or to the side, in nine drawings.
> For anyone who listens or mixes on headphones; almost no code.

📍 [Media](index.md) › Sound › **Binaural**

## Glossary

| Term                   | Meaning                                                                      |
| ---------------------- | ---------------------------------------------------------------------------- |
| Binaural               | One signal per ear, as each ear would receive it from a real source.         |
| Azimuth                | The angle of the source seen from above: 0° in front, positive to the right. |
| Pinna                  | The visible part of the ear.                                                 |
| Third-order Ambisonics | A sound scene described by 16 channels, whatever the output.                 |
| Decoder                | The filters that turn those 16 channels into two signals, left and right.    |
| L, R                   | Left ear (dashes, hatching), right ear (solid line).                         |

## What is binaural?

Your brain locates a sound with three cues: it reaches one ear earlier, it is louder there, and the pinna colors it according to its direction. Binaural builds these three cues for each ear of the headphones.

### 1. Two ears: a delay and a level

![A source to the right of a head seen from above: the sound reaches the right ear in a straight line and bends round the skull to the left.](../images/binaural-two-ears-en.light.svg "To scale: one square is 5 cm, one wavefront every 5 cm.")

1. The source, to the right, 30 cm from the center of the head.
2. The right ear (R): the sound arrives in a straight line.
3. The left ear (L), in the shadow of the head: the sound bends round the skull, 26 cm further, that is 0.76 ms.

![The two decoder responses for a source to the right: the right ear's is large, the left ear's is small and 0.77 ms late.](../images/binaural-impulse-90-en.light.svg "The responses of the library's decoder, source at 90°. Top: the full response; bottom: its low-frequency part, where the delay can be read.")

The library's decoder renders this difference well: at 90°, the left ear gets the sound 0.77 ms later and 14 dB lower (5 dB in the lows, 20 dB in the highs).

### 2. The pinna colors the sound by direction

![A head in profile and three sources at the same distance from the ear: in front, above, behind.](../images/binaural-pinna.light.svg "Three positions at equal distance from both ears: only the angle of arrival on the pinna changes.")

1. The source is in front.
2. The source is above.
3. The source is behind.

Neither delay nor level difference tells these three positions apart. Only the color of the highs does.

![Level received by the right ear from 250 Hz to 16 kHz, source in front, above and behind: the curves part above 1 kHz.](../images/binaural-pinna-response-en.light.svg "Computed with the library's decoder. Zero: the mean level from 250 Hz to 1 kHz, source in front.")

At 8 kHz: −6.4 dB in front, +3.6 dB above. At 16 kHz: −14.7 dB behind.

### 3. On headphones: inside the head, or around it

![Two heads wearing headphones: on the left the sounds are inside the head, between the ears; on the right they are around the head.](../images/binaural-inside-or-around-en.light.svg "The same head, the same headphones; only the position of the sounds changes.")

1. Ordinary stereo: the sounds stay inside the head, on a line between the ears.
2. Binaural: each ear receives what it would receive from a real source; the sounds are outside, all around.

### 4. Where the filters come from

![A dummy head on a turning stand, at the center of an arc of loudspeakers 1.2 m away, seen from the side.](../images/binaural-measurement-en.light.svg "To scale: the head is 22 cm, the arc has a 1.2 m radius; twelve elevations are drawn, from −75° to 90°.")

1. The dummy head, at the center of the arc, a microphone in each ear.
2. The loudspeakers, 1.2 m from the center of the head. The filled one is playing.
3. The head turns on its stand between two series: that is how the full circle is covered.

Each direction leaves a pair of responses, one per ear. The library computes its decoder from them: see [The dummy head](tete-artificielle.md).

## How the library does it: one scene, one decoder

### 5. The signal path

![Signal path: voices encoded into a 16-channel scene, 2 direct channels, one fixed decoder, then the headphones.](../images/binaural-signal-path.light.svg "The numbers on the lines are channel counts.")

1. A placed voice (two here).
2. Its encoder: 16 gains, set by its direction.
3. The shared scene: 16 channels where all the voices add up.
4. Stereo music that is not placed: it takes 2 direct channels. So the bus has 18 channels.
5. The decoder, fixed, a single one at the output: 16 filters per ear render the scene; the 2 direct channels pass through unchanged.
6. The headphones: left and right.
7. The control: moving a voice only changes its 16 gains, as a ramp. No filter moves, so there is no click.

```ts
import type { IConsole } from "@nodefony/media/web";

export async function listenOnHeadphones(desk: IConsole): Promise<void> {
  const { KU100 } = await import("@nodefony/media/web/spatial/ku100");
  desk.listen({ mode: "binaural" }, { decoder: KU100 });
}
```

The decoder is loaded on demand, the first time you switch to headphones.

### 6. Top view: the source turns

![A source at 60° on a protractor, around a head seen from above: the right ear sees it, the sound bends round the head to the left.](../images/binaural-top-view-en.light.svg "0° in front, positive angles to the right, one tick every 5°.")

1. The source, here at 60°.

To the side, the difference between the ears is large. In front and behind, they receive almost the same thing: that is why these two positions get confused.

![Polar plot of the level received by each ear against the azimuth of the source: each ear receives more from its own side.](../images/binaural-polar-en.light.svg "Computed with the library's decoder. Zero: source in front.")

Source at 60°: +4.4 dB on the right, −11.7 dB on the left. The delay between the ears goes from 7 µs in front to 776 µs at 90°.

### 7. When to use it, and when not

![Binaural: yes on headphones, no on loudspeakers; the same mix goes out in 5.1 to the room and in binaural to the headphones.](../images/binaural-when-en.light.svg "Binaural is the format of an output, not a mode of the whole console.")

1. On headphones, yes: each ear receives only its own channel.
2. On loudspeakers, no: each ear also hears the opposite loudspeaker (red lines); the sound is colored.
3. The console mix.
4. A "room" output, in 5.1: the room keeps its loudspeakers.
5. A "headphones" output, in binaural, at the same time.

The room is the console's monitoring mode (`listen`); the headphones are one more output (`format: "binaural"`), fed by the master or by the control-room monitoring. See [Stereo, multichannel, headphones](stereo-multicanal-casque.md).

## Pitfalls

### 8. Its limits

![Four limits: front and back confused, uncertain height, a measured head that is not yours, no head tracking.](../images/binaural-limits.light.svg "Four limits to know before you mix.")

1. Front or back? The two positions are sometimes confused.
2. Height is unreliable: up and down are hard to tell.
3. The measured head is not yours: your ears color the sound differently. The decoder can be replaced.
4. No head tracking: when you turn your head, the whole scene turns with you.

| Normal                                     | Not normal                                  |
| ------------------------------------------ | ------------------------------------------- |
| The voice turns with no step and no click. | A click during a move.                      |
| Front and back are sometimes confused.     | Left and right swapped.                     |
| On loudspeakers, the sound is colored.     | A muffled or hollow sound on one side only. |

### 9. Listen for yourself

![Headphones the right way round, then four things to listen to: a voice in front, a voice that turns, a round table of five voices, a 7.1 scene that turns.](../images/binaural-listening-en.light.svg "Four things to listen to, from the simplest to the richest.")

1. First: headphones, the right side on the right ear.
2. A voice in front.
3. A voice that turns around you.
4. A round table, five voices.
5. A 7.1 scene that turns.

## Going further

- ⬆️ **Back to the hub**: [Media](index.md)
- Next: [The dummy head](tete-artificielle.md) · [Aligning a delay speaker](enceinte-de-rappel.md)
- Decoder filters: SADIE II database, version 2-2, AudioLab, University of York, Apache 2.0 license: [doi:10.5281/zenodo.12092466](https://doi.org/10.5281/zenodo.12092466).
- Decoder method: Schörkhuber, Zaunschirm, Höldrich, ["Binaural Rendering of Ambisonic Signals via Magnitude Least Squares", DAGA 2018](https://pub.dega-akustik.de/DAGA_2018/data/articles/000301.pdf).
