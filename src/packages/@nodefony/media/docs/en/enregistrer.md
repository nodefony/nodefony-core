---
title: "Recording"
lang: en
translationOf: ../enregistrer.md
sourceHash: 76e020056e37
description: "Keep your mix: the sound alone, or the sound with the program picture."
module: "@nodefony/media"
topic: media-enregistrer
audience: [developer]
tags: [media, user guide, recording, MP4]
tests: none
status: experimental
order: 70
updated: 2026-12-31
source: "web/capture"
---

# Recording

> Your mix is right. You want to keep it: the sound alone, or the sound with the program picture.

📍 [Media](index.md) › User guide › **Recording**

> [!NOTE]
> The screenshots show the console in French. It is the demo console, which does not ship with an application yet: see [Install and open](installer-et-ouvrir.md).

## Glossary

| Term    | Meaning                                                             |
| ------- | ------------------------------------------------------------------- |
| Take    | A recording, from start to stop.                                    |
| MP4     | The file format: every player opens it.                             |
| Master  | What goes out: it is what gets recorded.                            |
| Bitrate | The amount of data per second: higher is more faithful and heavier. |

## What gets recorded?

Two buttons, two needs.

| Button                                        | Where                           | What it keeps                                                                                     |
| --------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------- |
| REC MP4                                       | Under the picture master.       | The program picture and the master sound, in stereo. With no picture on program: the sound alone. |
| **Enregistrer le master** (record the master) | The **Sorties** (outputs) page. | The master sound, in stereo.                                                                      |

![The whole console: channel strips on the left, the picture master in the middle, the buses and then the master strip on the right.](../images/console-1600.webp "REC MP4 is under the T-bar, with its quality setting.")

Before you start REC MP4, choose the quality. **Haute** (high) is 3.5 Mbit/s, about 1.6 GB per hour.

![The outputs page: each output device and what it plays.](../images/outputs-1600.webp "The button to record the master is in the middle of the outputs page.")

What you should see: during the take, the button becomes **Arrêter** (stop) and shows the duration. When a master recording stops, a **Télécharger** (download) link appears.

**Copie sur ce poste** (copy to this computer) writes the take to a file on your machine. Your application can also send it to your server while it is being made: see [Playing back recordings](relire-des-enregistrements.md).

## How the library does it: the output, nothing else

A take records what goes out: program and master. It never takes a source on its own. What you see in the program screen and what the master meter shows is what you will find in the file.

## Pitfalls

- A solo does not change the take: it keeps the master, not your monitoring.
- The copy to this computer needs Chrome or Edge.
- Changing the picture during the take does not interrupt it: the transition is in the file.
- Check the free space before a long take: one hour at the high quality weighs 1.6 GB.

## Going further

- ⬆️ **Back**: [Home](index.md) · [Changing the picture](changer-d-image.md)
- In code: [Recording a take](enregistrer-une-prise.md) · [Playing back recordings](relire-des-enregistrements.md).
