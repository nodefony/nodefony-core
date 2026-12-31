---
title: "The signal path"
description: "Where the sound is taken in the console, from the input of a channel strip to the outputs."
lang: en
translationOf: ../trajet-du-signal.md
sourceHash: 45d868128af9
module: "@nodefony/media"
topic: media-trajet-du-signal
audience: [developer]
tags: [media, audio, console, bus]
tests: none
status: experimental
order: 80
updated: 2026-12-31
source: "web/console"
---

# The signal path

> "I pull the fader down and the return goes down too. Why?" It all depends on where the sound is taken. This page follows the sound from input to output.

📍 [Media](index.md) › Sound › **Signal path**

## Glossary

| Term       | Meaning                                                           |
| ---------- | ----------------------------------------------------------------- |
| Bus        | A point where several sounds add up: master, subgroup, auxiliary. |
| Pre-fader  | Taken before the fader: the fader does not affect it.             |
| Post-fader | Taken after the fader and the mute: it follows the channel strip. |
| Send       | A copy of the channel strip to an auxiliary, with its own level.  |
| Solo       | A monitoring tap: it never changes what goes out.                 |

## What is the signal path?

> [!NOTE]
> The screenshots show the console in French.

![A whole console channel strip, from the input at the top to the fader and the meter at the bottom.](../images/strip-800.webp "The sound comes in at the top and goes out at the bottom.")

Inside a channel strip, the sound goes through the stages in this order:

```mermaid
flowchart LR
  in[Input and gain] --> cut[Low cut] --> eq[Equalizer] --> ins[Inserts] --> pan[Pan]
  pan --> fader[Fader] --> mute[Mute] --> place[Placement] --> bus[Bus]
  pan -. pre-fader .-> pre[PFL, pre send]
  fader -. after the fader .-> afl[AFL]
  mute -. post-fader .-> post[Post send, mix-minus]
```

Then the channel strips meet:

```mermaid
flowchart LR
  strip[Channel strips] --> group[Subgroup] --> master[Master]
  strip --> master
  master --> out[Outputs]
  strip -. sends .-> aux[Auxiliary] --> out
  strip -. solo .-> solo[Solo bus]
```

What to remember:

- A pre-fader send ignores the fader, not the mute.
- An auxiliary is connected to nothing: neither the master nor the loudspeakers. You make an output of it.
- Solo is a tap, like a meter: the master is never changed.

## How the library does it: the console does the wiring

```ts
import type { IConsole } from "@nodefony/media/web";

export function routeVoices(desk: IConsole): void {
  desk.addGroup("voices", "Voices"); // a subgroup, connected to the master
  desk.channel("host")?.assign("voices", true); // the channel strip fades into it
  desk.channel("host")?.assign("master", false); // and leaves the master
  desk.addAux("stage", "Stage return"); // connected to nothing
  desk.channel("host")?.send("stage", { db: -6, pre: true }); // before the fader
}
```

## Pitfalls

- Processing on a channel strip acts before the pan and the fader; on a bus, after its fader.
- A channel strip placed in space stays in the center in the solo, the sends and the mix-minus: placement is the last stage.
- A `broadcast` source has no channel strip: input and output are the same point, and only its level can be set.

## Going further

- ⬆️ **Back to the hub**: [Media](index.md)
- Next: [Monitoring and outputs](ecoutes-et-sorties.md) · [Processing the sound](traiter-le-son.md)
