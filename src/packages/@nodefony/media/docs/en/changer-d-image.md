---
title: "Changing the picture"
lang: en
translationOf: ../changer-d-image.md
sourceHash: dc47f1a01ffa
description: "Go from one camera to another, with a cut or a transition, using preview, program and the T-bar."
module: "@nodefony/media"
topic: media-changer-d-image
audience: [developer]
tags: [media, picture, user guide, transition]
tests: none
status: experimental
order: 60
updated: 2026-12-31
source: "web/mixer"
---

# Changing the picture

> You have two cameras. You want to go from one to the other cleanly, with a cut or a mix.

📍 [Media](index.md) › User guide › **Changing the picture**

> [!NOTE]
> The screenshots show the console in French. It is the demo console, which does not ship with an application yet: see [Install and open](installer-et-ouvrir.md).

## Glossary

| Term                  | Meaning                                                      |
| --------------------- | ------------------------------------------------------------ |
| **ANTENNE** (program) | The picture that goes out. Its frame is red.                 |
| **PRÊT** (preview)    | The next picture. Its frame is green.                        |
| CUT                   | Go to the preview picture at once.                           |
| AUTO                  | Go to it with the chosen transition, at the chosen duration. |

## What do you do, in order?

1. On the strip of the source you want, press **PRÊT**. It appears in the top screen.
2. Look at it: this is the time to check the framing.
3. Press CUT (Space key) for a cut, or AUTO (Enter key) for a transition.

You can also pull the T-bar. The picture changes at your speed.

![The program screen and, to its right, the T-bar at its start.](../images/tbar-1-1600.webp "T-bar at its start: Camera 1 is alone on program.")

![The program screen and, to its right, the T-bar a third of the way.](../images/tbar-2-1600.webp "A third of the way: Camera 2 starts to show.")

![The program screen and, to its right, the T-bar two thirds of the way.](../images/tbar-3-1600.webp "Two thirds of the way: Camera 2 dominates.")

![The program screen and, to its right, the T-bar at the end.](../images/tbar-4-1600.webp "At the end: Camera 2 is alone on program.")

What you should see: the indicators light along the T-bar as it travels. At the end, the two screens swap their pictures: Camera 1 is now on preview.

Three transitions can be chosen above CUT.

| Button                  | What you see halfway                                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| MIX                     | The two pictures blended.                                                                                  |
| **NOIR** (dip to black) | Black: the first picture has faded out, the second has not come up yet.                                    |
| **VOLET** (wipe)        | The new picture on the left, the old one on the right: an edge crosses the screen and reveals the new one. |

![The program screen halfway through a dip to black: the screen is black, between the two pictures.](../images/transition-dip-1600.webp "Dip to black, halfway.")

![The program screen halfway through a wipe: the new picture fills the left half, the old one the right half.](../images/transition-wipe-1600.webp "Wipe, halfway: the edge is in the middle of the screen.")

The duration reads in seconds and frames, at 25 frames per second: 0:12 is half a second, 1:00 one second, 2:00 two seconds.

## Pitfalls

- The T-bar stays at the end of its travel. Next time, you pull it the other way: this is normal.
- If you bring the T-bar back to its start, the transition is abandoned.
- A strip marked "AFV · suit l'image" (audio follows video) is heard only when its picture is on program.
- **FONDU AU NOIR** (fade to black) turns the whole program off. A second press brings it back.

## Going further

- ⬆️ **Back**: [Home](index.md) · [Connecting a source](brancher-une-source.md) · [Recording](enregistrer.md)
- In code: [The vision mixer](regie-image.md).
