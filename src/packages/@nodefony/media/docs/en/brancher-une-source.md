---
title: "Connecting a source"
lang: en
translationOf: ../brancher-une-source.md
sourceHash: 4ea32629dae7
description: "Bring a microphone, a camera or a file into the console at the right level."
module: "@nodefony/media"
topic: media-brancher-une-source
audience: [developer]
tags: [media, audio, user guide, source, level]
tests: none
status: experimental
order: 30
updated: 2026-12-31
source: "web/sources"
---

# Connecting a source

> You have a microphone, a camera or a file. You want to hear it in the console, neither too quiet nor clipped.

📍 [Media](index.md) › User guide › **Connecting a source**

> [!NOTE]
> The screenshots show the console in French. It is the demo console, which does not ship with an application yet: see [Install and open](installer-et-ouvrir.md).

## Glossary

| Term      | Meaning                                                                            |
| --------- | ---------------------------------------------------------------------------------- |
| Source    | What enters a channel strip: microphone, camera, file, shared screen, test signal. |
| Peak      | The highest value of the sound, at each instant.                                   |
| dBFS      | Decibels counted below the maximum: 0 dBFS is the ceiling.                         |
| Alignment | −18 dBFS: the working level.                                                       |

## What do you do, in order?

1. Press "+ Source" and choose from the list: microphones, cameras, screen sharing, color bars, test noises.
2. Accept the browser's request, if it asks.
3. Say what the source is: a voice, music, or an already mixed program.
4. Play the source and set the gain.
5. Raise the fader.

![The head of a channel strip: the input, the name, the source type, the input peak and the gain.](../images/strip-head-n-800.webp "Set the gain while reading the input peak, just to its left.")

1. The input.
2. The name and the type.
3. The input peak.
4. The gain.

Set the gain so that the input peak stays in the green and touches amber on loud passages.

![The fader of a channel strip and, to its right, the two-bar output meter.](../images/strip-fader-n-800.webp "Fader at −4 dB: the output peak reads −15.5 dBFS, shown as −15,5 on the French screen.")

1. The fader. At the 0 mark, the sound passes as it came in.
2. The output meter.
3. The fader level, in dB.

![The meter laid out as thirty 2 dB segments: green up to −18 dBFS, amber next, red from −8; the filled segments are those lit in the screenshot, peak at −15.5.](../images/meter-zones-en.light.svg "The first amber segment lights at −16 dBFS, the first red one at −8.")

What you should see: green almost all the time, amber on the peaks, never red.

## How the library does it: gain first, fader second

The gain brings the source to about −18 dBFS. The fader then decides its place in the mix. If you do it the other way round, you correct a weak sound with the fader, and every control between the two works badly.

## Pitfalls

- The output meter stays empty? Check MUTE, the fader and the assignment, in that order.
- The input peak is red: lower the gain, not the fader.
- A camera arrives with its fader closed: its picture is there, its microphone waits for you to raise it.
- An already mixed program has no gain: only its fader can be set.

## Going further

- ⬆️ **Back**: [Home](index.md) · [Reading a channel strip](lire-une-tranche.md) · [Solo and duck](solo-et-duck.md)
- In code: [Sources](sources.md) · [Levels and meters](niveaux-et-vumetres.md).
- The alignment level: [EBU R 68](https://tech.ebu.ch/docs/r/r068.pdf).
