---
title: "Levels and meters"
description: "How to read the peak meter and the LUFS loudness reading, and which marks to aim for."
lang: en
translationOf: ../niveaux-et-vumetres.md
sourceHash: fe8780af90f9
module: "@nodefony/media"
topic: media-niveaux-et-vumetres
audience: [developer]
tags: [media, audio, meter, LUFS]
tests: none
status: experimental
order: 100
updated: 2026-12-31
source: "model"
---

# Levels and meters

> "Is it too loud, or not loud enough?" Two measurements answer: the peak, so that you do not clip, and the loudness in LUFS, for the level the ear perceives.

📍 [Media](index.md) › Sound › **Levels and meters**

## Glossary

| Term            | Meaning                                                    |
| --------------- | ---------------------------------------------------------- |
| dBFS            | Decibels below the digital maximum: 0 dBFS is the ceiling. |
| Peak            | The highest instantaneous value of the signal.             |
| LUFS            | Perceived loudness, measured according to ITU-R BS.1770.   |
| Alignment level | −18 dBFS: the common reference of the equipment.           |
| Clipping        | The signal hits the ceiling and distorts.                  |

## What is a good level?

> [!NOTE]
> The screenshots show the console in French.

![The head of a channel strip: the input, the name, the source kind, the input peak and the gain.](../images/strip-head-n-800.webp "The input peak tells you whether the gain is too high.")

1. The input.
2. The name and the kind of the source.
3. The input peak (IN), before any setting: marks at −18 and −9, the PK light at the top.
4. The input gain, from −20 to +20 dB.

Set the gain first, reading the input peak. Then the fader, reading the output meter.

| Mark                   | Value     | What it says                      |
| ---------------------- | --------- | --------------------------------- |
| Bottom of the scale    | −60 dBFS  | Below it, nothing is shown.       |
| Alignment              | −18 dBFS  | The working level.                |
| Permitted maximum peak | −9 dBFS   | A program should not go above it. |
| Clipping               | −0.3 dBFS | Above it, the library flags it.   |

The meter is green below −18 dBFS, amber up to −9 dBFS, red above. It rises at once and falls back slowly: 20 dB in 1.7 s. The peak stays on display for 1.5 s.

![The master strip: the loudness reading in LUFS, the fader and the program meter.](../images/master-n-800.webp "The master is what goes out: read its LUFS values before anything else.")

1. Loudness, in LUFS: momentary (400 ms), short-term (3 s), integrated (since the start).
2. The master inserts.
3. The mute.
4. The fader.

The target for a program is −23 LUFS integrated.

## How the library does it: measure what goes out

```ts
import { TARGET_LUFS } from "@nodefony/media/model";
import type { IConsole } from "@nodefony/media/web";

export async function watchProgram(desk: IConsole): Promise<() => string> {
  const program = desk.addOutput("program", {
    source: "master",
    destination: { kind: "context" },
  });
  const meter = await program.openMeter(); // after the delay, the fader and the mute
  const peak = new Float32Array(2); // left, right, in dBFS
  return () => {
    meter.readPeak(peak);
    const gap = (meter.loudness?.reading.integrated ?? -Infinity) - TARGET_LUFS;
    return `peak ${Math.max(peak[0] ?? -Infinity, peak[1] ?? -Infinity).toFixed(1)} dBFS, gap ${gap.toFixed(1)} LU`;
  };
}
```

## Pitfalls

- In silence, the readings are `-Infinity`: test before you display.
- The RMS value (`rms`) is raw: a full-scale sine reads −3 dB.
- The meter peak is a sample peak, not a true peak. The limiter that ships with the library does measure true peak.
- The LUFS measurement needs HTTPS (or `localhost`): without it, it is unavailable, and the library says so.
- A metering loop only runs if a display listens to it and the tab is visible.

## Going further

- ⬆️ **Back to the hub**: [Media](index.md)
- Next: [Processing the sound](traiter-le-son.md) · [Monitoring and outputs](ecoutes-et-sorties.md)
- Alignment and permitted peak: [EBU R 68](https://tech.ebu.ch/docs/r/r068.pdf).
- Loudness: [ITU-R BS.1770](https://www.itu.int/rec/R-REC-BS.1770/en) · [EBU R 128](https://tech.ebu.ch/docs/r/r128.pdf) · [EBU Tech 3341](https://tech.ebu.ch/docs/tech/tech3341.pdf).
- Meter return time: [IEC 60268-10](https://webstore.iec.ch/en/publication/1205).
