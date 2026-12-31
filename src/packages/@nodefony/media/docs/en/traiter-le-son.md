---
title: "Processing the sound"
description: "What a channel strip can correct, and how to insert a compressor and a limiter."
lang: en
translationOf: ../traiter-le-son.md
sourceHash: 9c750ea7d7a5
module: "@nodefony/media"
topic: media-traiter-le-son
audience: [developer]
tags: [media, audio, equalizer, compressor, limiter]
tests: none
status: experimental
order: 110
updated: 2026-12-31
source: "web/console"
---

# Processing the sound

> "The voice is dull, and it jumps when he speaks loudly." A channel strip corrects the tone; a compressor holds the level; a limiter protects the output.

📍 [Media](index.md) › Sound › **Processing the sound**

## Glossary

| Term       | Meaning                                                           |
| ---------- | ----------------------------------------------------------------- |
| Low cut    | A filter that removes useless lows: rumble, bumps, wind.          |
| Equalizer  | Three tone settings: low, mid, high.                              |
| Insert     | A processor in the signal path: compressor, limiter, or your own. |
| Compressor | It turns the sound down when it goes above a threshold.           |
| Limiter    | A ceiling the sound does not go above.                            |

## What can be processed?

> [!NOTE]
> The screenshots show the console in French.

![The top of a channel strip: input, name and kind, input peak, gain, low cut, mono, equalizer and inserts.](../images/strip-upper-n-800.webp "From the input to the processing, in the order the sound goes through it.")

1. The input.
2. The name and the kind of the source.
3. **RÉGLAGES PERMIS** (allowed settings): what this kind allows.
4. The input peak.
5. The gain, from −20 to +20 dB.
6. **COUPE-BAS** (low cut): 180 Hz, 12 dB per octave.
7. Mono: left and right summed.
8. The equalizer curve; the EQ button switches it on.
9. The inserts.

The source kind decides what is allowed:

| Kind        | Allowed                                                         |
| ----------- | --------------------------------------------------------------- |
| `voice`     | Everything, plus placement in space.                            |
| `music`     | Everything, plus automatic ducking under a voice.               |
| `broadcast` | The fader and the mute only: a received program is not altered. |

![The equalizer window of a channel strip: the response curve and its three bands.](../images/eq-n-1600.webp "The curve shows what the ear will hear. Here: low −6 dB, mid +4 dB at 2 kHz, high +2 dB.")

1. **GRAVE** (low), handle G: a shelf, at 121 Hz.
2. **MÉDIUM** (mid), handle M: a bell, adjustable from 100 Hz to 8 kHz.
3. **AIGU** (high), handle A: a shelf, at 8.9 kHz.

Each band goes from −15 to +15 dB.

![The inserts window of a channel strip, with a compressor switched on.](../images/inserts-1600.webp "The inserts are listed in the order the sound goes through them.")

What you should hear: each setting glides in, with no click; with everything off, the sound comes out as it came in.

## How the library does it: settings, then inserts

```ts
import { loadDynamics, type IConsole } from "@nodefony/media/web";

export async function treatVoice(desk: IConsole): Promise<void> {
  const voice = desk.channel("voice");
  voice?.lowCut(true);
  voice?.eq({ midDb: 4, midHz: 2000 });
  const { COMPRESSOR, LIMITER } = await loadDynamics(); // loaded on demand
  await desk.inserts("voice").add("comp", COMPRESSOR, {
    settings: { thresholdDb: -24, ratio: 4 },
  });
  await desk.inserts("master").add("lim", LIMITER); // ceiling: −1 dBTP
}
```

## Pitfalls

- Without a limiter, nothing bounds the output. Put it last, on the master: a fader placed after it can go back above the ceiling.
- The limiter delays the sound by 5.2 ms at 48 kHz. The library makes the other paths wait: you have nothing to do.
- The compressor does not make up the level by itself: its output gain is set by hand.
- On a `broadcast` source, any processing throws `MediaPolicyError`. Call `allows()` before you offer a button.
- On headphones in binaural, the ceiling of the master limiter does not bound what the ears hear: the decoder comes after it.

## Going further

- ⬆️ **Back to the hub**: [Media](index.md)
- Next: [Levels and meters](niveaux-et-vumetres.md) · [The signal path](trajet-du-signal.md)
- Limiter ceiling: [EBU R 128](https://tech.ebu.ch/docs/r/r128.pdf) · true peak: [ITU-R BS.1770](https://www.itu.int/rec/R-REC-BS.1770/en).
