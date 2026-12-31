---
title: "Aligning a delay speaker"
navTitle: "Delay speaker"
description: "Why a delay speaker must wait for the sound from the stage, and how to set its delay on a console output."
lang: en
translationOf: ../enceinte-de-rappel.md
sourceHash: f113a06a1f2d
module: "@nodefony/media"
topic: media-enceinte-de-rappel
audience: [developer]
tags: [media, audio, console, delay]
tests: none
status: experimental
order: 130
updated: 2026-12-31
source: "web/console"
---

# Aligning a delay speaker

> "At the back of the room, I hear everything twice." The delay speaker plays before the sound from the stage arrives: it has to be delayed. The library's console does it, output by output.

📍 [Media](index.md) › Sound › **Delay speaker**

## Glossary

| Term          | Meaning                                                            |
| ------------- | ------------------------------------------------------------------ |
| Delay speaker | A loudspeaker placed far from the stage, for the back of the room. |
| Delay         | How long an output is made to wait, in milliseconds.               |
| Output        | A destination of the console, with its fader and its delay.        |
| Wavefront     | The surface the sound reaches at the same instant.                 |

## What is there to align?

![Top view: a main loudspeaker, a delay speaker 40 m further, a listener 12 m beyond.](../images/delay-distances.light.svg "The signal reaches the delay speaker at once, through the cable; the sound from the stage takes time to travel the 40 m.")

1. The main loudspeaker, at the stage.
2. The delay speaker, 40 m further.
3. The listener: with no delay, they hear the delay speaker before the stage.

The delay to give the delay speaker is the distance between the two loudspeakers, divided by the speed of sound. That speed depends on temperature.

| Temperature    | 0 °C      | 20 °C     | 35 °C     |
| -------------- | --------- | --------- | --------- |
| Speed of sound | 331.3 m/s | 343.2 m/s | 351.9 m/s |
| Delay for 40 m | 120.7 ms  | 116.5 ms  | 113.7 ms  |

## How the library does it: one delay per output

Each console output has its own delay, from 0 to 1,000 ms (343 m at 20 °C), and its own fader. The delay can be changed while the show is running.

```ts
import type { IConsole } from "@nodefony/media/web";

export function delayFill(desk: IConsole, celsius: number): void {
  // Speed of sound in dry air, in m/s.
  const speed = 331.3 * Math.sqrt(1 + celsius / 273.15);
  const delayMs = (40 / speed) * 1000; // 116.5 ms at 20 °C
  const fill = desk.addOutput("fill", {
    source: "master",
    destination: { kind: "stream" },
    delayMs,
  });
  fill.fader(-3); // its level, in dB
  fill.delay(delayMs); // later, if the temperature changes
}
```

## Pitfalls

- Temperature: between 0 °C and 35 °C, the same delay moves by 7 ms.
- A stream output is played by another device, which adds its own delay. The library says so (`aligned` is `false`): measure that delay on site and subtract it.
- The calculation lines up the arrivals; fine tuning is done by measurement and by ear.

## What level for the delay speaker?

A single loudspeaker loses 6 dB each time the distance doubles. A line of loudspeakers loses about 3, up to a certain distance: so the level of the delay speaker depends on what is playing at the front.

![Side view of the sound field: at the top a single loudspeaker, with circular wavefronts, whose level drops fast; at the bottom a line of 16 loudspeakers, 6 m high, with almost straight wavefronts, whose level holds up to 13 m.](../images/delay-field.light.svg "Field computed at 250 Hz, to scale; the background shows the level. A wavefront that stops short enters an interference notch: the level there is too low for it to be drawn.")

1. A single loudspeaker: the sound spreads in width and in height.
2. A line of 16 loudspeakers, 6 m high: in front of it, the sound only spreads in width.
3. Around 13 m here, the wavefronts bend: the line gradually behaves like a single loudspeaker.

Source: Urban, Heil, Bauman, ["Wavefront Sculpture Technology", JAES, 2003](https://www.l-acoustics.com/wp-content/uploads/2026/04/Wavefront_Sculpture_Technology_jaes.pdf).

## Going further

- ⬆️ **Back to the hub**: [Media](index.md)
- Next: [Binaural, in drawings](binaural.md)
