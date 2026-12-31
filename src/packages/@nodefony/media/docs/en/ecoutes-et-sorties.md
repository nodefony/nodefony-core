---
title: "Monitoring and outputs"
description: "Solo, auxiliary sends, outputs and mix-minus: what you listen to, and what you send to others."
lang: en
translationOf: ../ecoutes-et-sorties.md
sourceHash: cb811c860e12
module: "@nodefony/media"
topic: media-ecoutes-et-sorties
audience: [developer]
tags: [media, audio, solo, auxiliary, output, mix-minus]
tests: none
status: experimental
order: 120
updated: 2026-12-31
source: "web/console"
---

# Monitoring and outputs

> "I want to listen to one channel strip without the program hearing it, and send the guest everything except their own voice." Solo is for you; outputs are for everyone else.

📍 [Media](index.md) › Sound › **Monitoring and outputs**

## Glossary

| Term      | Meaning                                                                |
| --------- | ---------------------------------------------------------------------- |
| Solo      | Listening to one point of the console, without touching what goes out. |
| PFL       | Solo taken before the fader.                                           |
| AFL       | Solo taken after the fader.                                            |
| Auxiliary | A separate bus, fed by the sends of the channel strips.                |
| Mix-minus | A mix of everything except one source (N-1): a guest's return.         |
| Output    | A source (a bus or a mix-minus), a destination, a delay, a fader.      |

## What is monitoring, what is an output?

> [!NOTE]
> The screenshots show the console in French.

![The buttons of a channel strip: bus assignment, MUTE, SOLO, DUCK and N-1.](../images/strip-mute-solo-n-800.webp "SOLO changes what you listen to, never what goes out.")

1. Assignment: which buses the channel strip goes to.
2. Mute: the channel strip goes silent everywhere, with a fade.
3. Solo: you listen to it alone.
4. Duck: this music goes down when a voice speaks.
5. **N-1** (mix-minus): this channel strip is removed from its own return.

![The sends of a channel strip: two auxiliary knobs with their PRE and M buttons, and the LFE send.](../images/strip-sends-n-800.webp "A send copies the channel strip to a bus.")

1. The auxiliary sends, each with its own level.
2. PRE: the copy is taken before the fader.
3. M: mute this send only.
4. The send to the low-frequency channel (LFE).

![The Sorties (outputs) page: each output device and what it plays.](../images/outputs-1600.webp "An output is a device and what you send to it: the program, a monitoring feed, an auxiliary.")

An output takes a bus and sends it somewhere:

| Destination                             | What it is                                           |
| --------------------------------------- | ---------------------------------------------------- |
| `{ kind: "context" }`                   | The program: the master to the sound card. Only one. |
| `{ kind: "context", channels: [2, 3] }` | A return on other jacks of the same card.            |
| `{ kind: "stream" }`                    | A stream, for a recorder or a link.                  |

What you should hear: in solo, your monitoring changes and the master meter does not move.

## How the library does it: an output is an object

```ts
import type { IConsole } from "@nodefony/media/web";

export function openReturns(desk: IConsole): MediaStream | null {
  desk.setSoloMode("pfl"); // or "afl"
  desk.channel("guest")?.solo(true); // for you alone
  desk.addAux("stage", "Stage return");
  desk.channel("host")?.send("stage", { db: -6, pre: true });
  const stage = desk.addOutput("stage-out", {
    source: "stage",
    destination: { kind: "context", channels: [2, 3] },
    format: "stereo",
  });
  stage.fader(-3);
  // The guest's return: the whole master, except the guest.
  return desk.createMixMinus("guest-return", {
    from: "master",
    exclude: ["guest"],
  }).stream;
}
```

## Pitfalls

- A stream output is mono by default: ask for `format: "stereo"`.
- A pre-fader send ignores the fader, not the mute.
- An auxiliary is heard nowhere until you make an output of it.
- A stream output is not sample-aligned with the program: `aligned` is `false`. See [Aligning a delay speaker](enceinte-de-rappel.md).
- One mix-minus per guest is expensive: N guests, N × (N − 1) sends.
- A jack of the card that is already taken, or missing, is refused with a `MediaGraphError` (`unsupported`).

## Going further

- ⬆️ **Back to the hub**: [Media](index.md)
- Next: [Stereo, multichannel, headphones](stereo-multicanal-casque.md) · [The signal path](trajet-du-signal.md)
- Mono default of a stream: [RFC 7587](https://www.rfc-editor.org/info/rfc7587).
