---
title: "Placing a sound"
lang: en
translationOf: ../placer-un-son.md
sourceHash: 5cc9b6bf3e3b
description: "Give each voice its own place around the listener, on headphones or speakers."
module: "@nodefony/media"
topic: media-placer-un-son
audience: [developer]
tags: [media, audio, user guide, placement, binaural]
tests: none
status: experimental
order: 50
updated: 2026-12-31
source: "web/spatial/ui"
---

# Placing a sound

> Three people talk at once and you no longer understand anyone. Give each of them a place: left, right, front.

📍 [Media](index.md) › User guide › **Placing a sound**

> [!NOTE]
> The screenshots show the console in French. It is the demo console, which does not ship with an application yet: see [Install and open](installer-et-ouvrir.md).

## Glossary

| Term       | Meaning                                                                  |
| ---------- | ------------------------------------------------------------------------ |
| Monitoring | What you listen on: stereo, headphones in binaural, 5.1 or 7.1 speakers. |
| Azimuth    | The angle around you: 0° in front, 90° to the right.                     |
| Puck       | The disc of a strip on the map.                                          |
| Binaural   | A headphone rendering that places voices all around the head.            |

## What do you do, in order?

1. Choose your monitoring with the **Écoute** (monitoring) button: Stéréo, Binaural, 5.1 or 7.1.
2. On the strip, click the small placement disc. The window opens.
3. Drag the puck to where you want to hear the source.

![The placement window: a head seen from above, and the sources set around it.](../images/placement-1600.webp "The voice is 40° to the right, at 1 m; the other strips are in front.")

You are the head in the center, seen from above, nose toward **DEVANT** (front). The two circles are at 1 m and 2 m. Two rings in a puck's color mean its source is playing right now.

| Setting                                            | What it does                                             |
| -------------------------------------------------- | -------------------------------------------------------- |
| **Azimut** (azimuth)                               | Turns the source around you.                             |
| Distance                                           | Moves it away: it gets quieter.                          |
| **Hauteur** (height)                               | Raises or lowers it, from −45° to +90°. Headphones only. |
| **Ligne**, **Arc**, **Cercle** (line, arc, circle) | Arranges all the strips in one move.                     |

On the keyboard: the left and right arrows turn by 5° (1° with Shift, shown as **Maj**), up and down set the distance.

What you should hear: on headphones, in binaural, the voice comes from the front right. Two voices set apart are easier to follow than two voices in the same place.

## How the library does it: monitoring is declared

The console never guesses whether you have headphones or speakers: you say so. The same placement is then rendered for what you have.

| Monitoring | What a placed voice becomes                                    |
| ---------- | -------------------------------------------------------------- |
| Stereo     | It slides between left and right.                              |
| Binaural   | It goes all the way around the head, with distance and height. |
| 5.1, 7.1   | It slides between the two speakers on either side of it.       |

## Pitfalls

- Binaural is made for headphones: on speakers, the places do not hold.
- Stereo music stays in left-right balance, even in binaural.
- An already mixed program cannot be placed.
- In solo, a placed strip is heard in the center.

## Going further

- ⬆️ **Back**: [Home](index.md) · [Solo and duck](solo-et-duck.md) · [Changing the picture](changer-d-image.md)
- Understand: [Binaural, in drawings](binaural.md) · [Stereo, multichannel, headphones](stereo-multicanal-casque.md).
