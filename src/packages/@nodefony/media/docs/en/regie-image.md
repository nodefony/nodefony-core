---
title: "The vision mixer"
navTitle: "Vision mixer"
lang: en
translationOf: ../regie-image.md
sourceHash: 4739f3084890
description: "Keep one picture on program, another on preview, and switch between them with a cut or a transition."
module: "@nodefony/media"
topic: media-regie-image
audience: [developer]
tags: [media, picture, vision mixer, transition]
tests: none
status: experimental
order: 180
updated: 2026-12-31
source: "switcher"
---

# The vision mixer

> "I want to go from one camera to the other, without a jump, when I decide." The vision mixer keeps one picture on program, another on preview, and puts one in place of the other.

📍 [Media](index.md) › Picture › **Vision mixer**

> [!NOTE]
> The screenshots show the console in French.

## Glossary

| Term       | Meaning                                                                  |
| ---------- | ------------------------------------------------------------------------ |
| Program    | The picture that goes out. The screen reads **ANTENNE**.                 |
| Preview    | The prepared picture: the next one to go out. The screen reads **PRÊT**. |
| Cut        | Going from one picture to the other at once.                             |
| Transition | The gradual change: mix, dip to black, wipe.                             |
| T-bar      | The control that moves a transition forward by hand.                     |

## What is a vision mixer?

![The picture master: the preview screen at the top, the program screen below, then the transitions, CUT, AUTO and the T-bar.](../images/tbar-regie-n-1600.webp "You prepare at the top, you show below.")

1. Preview: the prepared picture. Nobody sees it but you.
2. Program: the picture that goes out.
3. CUT: the cut. AUTO, to its right: the transition, at the chosen duration.
4. The T-bar: the transition by hand.

With the MIX transition, the share of each picture follows the travel of the T-bar.

![Two straight lines crossing at mid-travel: the share of the outgoing picture falls from 100 to 0%, that of the incoming one rises from 0 to 100%. Four numbered points at 0, 33, 67 and 100% of the travel.](../images/tbar-shares-en.light.svg "Points 1 to 4 are the four screenshots of the page Changing the picture.")

What you should see: at the end of the travel, preview and program swap their pictures. The step-by-step moves are in [Changing the picture](changer-d-image.md).

## How the library does it: a state, gestures, a clock

`Switcher` draws nothing: it says, at every instant, what share of program belongs to each source. You give it the time, in seconds of a clock that never goes backward.

```ts
import { Switcher } from "@nodefony/media/switcher";

const vision = new Switcher({ transition: "mix" });
let now = 0; // seconds, from a monotonic clock
vision.add("camera-1", now); // the first source goes to program
vision.add("camera-2", now); // the second to preview
vision.setLever(1 / 3, (now += 1));
vision.share("camera-2"); // 0.333…: screenshot 2
vision.setLever(1, (now += 1)); // at the end: camera-2 is on program
```

`cut(now)` cuts, `auto(now)` starts the transition, `tick(now)` moves it forward on every frame. For the picture itself, `createMixer` from `@nodefony/media/web/mixer` carries this same state and draws the output into a canvas.

| Transition | Button                  | What it does                                                               |
| ---------- | ----------------------- | -------------------------------------------------------------------------- |
| `mix`      | MIX                     | A mix: the two pictures blend.                                             |
| `dip`      | **NOIR** (dip to black) | The outgoing picture fades out, then the incoming one comes up.            |
| `wipe`     | **VOLET** (wipe)        | An edge crosses the screen from left to right and reveals the new picture. |

The sound of a source can follow its picture: `afvGain(id)` gives its gain during the transition.

## Pitfalls

- At the end of its travel, the T-bar stays where it is: the next transition runs the other way.
- A T-bar brought back to its start abandons the transition: nothing has changed on program.
- Without a call to `tick(now)`, an AUTO transition does not move.
- Removing the source that is on program puts black on air: no other source comes up by itself.

## Going further

- ⬆️ **Back**: [Home](index.md) · [Changing the picture](changer-d-image.md) · [Composing a picture](composer-une-image.md)
- Next: [Color bars and PLUGE](mire-et-pluge.md) · [Recording a take](enregistrer-une-prise.md)
