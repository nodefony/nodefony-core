---
title: "Reading a channel strip"
lang: en
translationOf: ../lire-une-tranche.md
sourceHash: 00608bc85ba0
description: "Every control on a channel strip, named from top to bottom, in the order the sound travels."
module: "@nodefony/media"
topic: media-lire-une-tranche
audience: [developer]
tags: [media, audio, user guide, channel strip]
tests: none
status: experimental
order: 20
updated: 2026-12-31
source: "web/console"
---

# Reading a channel strip

> You open the console and see twenty buttons per column. This page names them, from top to bottom: the sound follows the same path.

📍 [Media](index.md) › User guide › **Reading a channel strip**

> [!NOTE]
> The screenshots show the console in French. It is the demo console, which does not ship with an application yet: see [Install and open](installer-et-ouvrir.md).

## Glossary

| Term          | Meaning                                                                        |
| ------------- | ------------------------------------------------------------------------------ |
| Channel strip | The column of one source, from its input to its fader.                         |
| Gain          | The input level: it brings the source to the right level before anything else. |
| Fader         | The level of the strip in the mix.                                             |
| Bus           | A point where several strips are summed.                                       |
| Master        | The last bus: what goes out.                                                   |

## What is a channel strip?

A channel strip is one source and everything you can do to it. Sound enters at the top and leaves at the bottom.

![The top of a channel strip: input, name and type, input peak, gain, low cut, mono, equalizer and inserts.](../images/strip-upper-n-800.webp "The top: bring the source to the right level, then correct it.")

1. The input: where the source comes from.
2. The name and the type: voice, music, or an already mixed program.
3. What the type lets you adjust.
4. The input peak, with its −18 and −9 marks.
5. The input gain.
6. The low cut (**COUPE-BAS** on screen): it removes unwanted low end below 180 Hz.
7. Mono: the same signal on left and right.
8. The equalizer and its curve.
9. The inserts: compressor, limiter.

![The bottom of a channel strip: aux sends, LFE send, pan, bus assignment, mute, solo, duck, mix-minus, fader and meter.](../images/strip-lower-n-800.webp "The bottom: where the sound goes, and at what level.")

1. The aux sends: a copy of the strip to another mix, a return for example.
2. The LFE send.
3. The pan, between left and right.
4. The assignment: to a subgroup (G1, G2) or straight to the master (MIX).
5. MUTE: silence the strip.
6. SOLO: listen to it alone.
7. DUCK: lower it when a voice speaks.
8. **N-1** (mix-minus): remove it from the guest's return.
9. The fader and the output meter.

What you should see: when the source plays, the input peak (4) moves first, then the output meter (9). If the first moves and not the second, look between the two: MUTE, fader, assignment.

## How the library does it: the type decides

The type of the source says what you are allowed to do to it.

| Type        | What it is                | What is allowed                       |
| ----------- | ------------------------- | ------------------------------------- |
| `voice`     | A microphone.             | Everything.                           |
| `music`     | Music, a file.            | Level, pan, low cut, equalizer, DUCK. |
| `broadcast` | An already mixed program. | Level only: fader, mute, solo, sends. |

## Pitfalls

- A strip assigned nowhere is not heard.
- Assigned to a group and to the master at once, it is heard twice: 6 dB too loud.
- Raise a weak source with the gain, not with the fader.
- On an already mixed program, the correction buttons are grayed out: this is deliberate.

## Going further

- ⬆️ **Back**: [Home](index.md) · [Connecting a source](brancher-une-source.md) · [Solo and duck](solo-et-duck.md)
- The path in detail: [The signal path](trajet-du-signal.md).
