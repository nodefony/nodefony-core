---
title: "Solo and duck"
lang: en
translationOf: ../solo-et-duck.md
sourceHash: 9c99064db7a4
description: "Listen to one channel strip alone without changing the mix, and let music drop under a voice."
module: "@nodefony/media"
topic: media-solo-et-duck
audience: [developer]
tags: [media, audio, user guide, solo, ducking]
tests: none
status: experimental
order: 40
updated: 2026-12-31
source: "web/console"
---

# Solo and duck

> You want to listen to a single strip without the audience hearing any change. And you want the music to drop by itself when someone speaks.

📍 [Media](index.md) › User guide › **Solo and duck**

> [!NOTE]
> The screenshots show the console in French. It is the demo console, which does not ship with an application yet: see [Install and open](installer-et-ouvrir.md).

## Glossary

| Term      | Meaning                                                                                 |
| --------- | --------------------------------------------------------------------------------------- |
| Solo      | Listening to one strip alone. The mix that goes out does not change.                    |
| PFL       | Solo taken before the fader: the source as it comes in.                                 |
| AFL       | Solo taken after the fader: the source at its level in the mix.                         |
| Duck      | The music drops while a voice speaks, then comes back up.                               |
| Mix-minus | What a remote guest hears: everything except their own voice. The button reads **N-1**. |

## What is solo?

![The keys of a channel strip: bus assignment, MUTE, SOLO, DUCK and N-1.](../images/strip-mute-solo-n-800.webp "SOLO changes what you listen to, never what goes out.")

1. The assignment.
2. MUTE.
3. SOLO.
4. DUCK.
5. N-1 (mix-minus).

SOLO copies the strip to your monitoring. Your speakers play that copy instead of the master, for as long as a solo is on. The master itself carries on as before.

The PFL / AFL switch is at the bottom of the console.

What you should hear: the strip alone. What you should see: the master meter moves exactly as it did before.

## How the library does it: the voice is designated

DUCK goes on a music strip. The voice strips control it. The **PARLE** (talking) indicator of a voice strip lights when it speaks: that is what lowers the music.

| Setting | Starting value | What it does                  |
| ------- | -------------- | ----------------------------- |
| Depth   | 12 dB          | How far the music drops.      |
| Attack  | 150 ms         | The time to drop.             |
| Hold    | 400 ms         | The wait after the last word. |
| Release | 800 ms         | The time to come back up.     |

What you should hear: the music drops on the first word, stays low between two close sentences, then comes back up.

## Pitfalls

- MUTE does not prevent solo: a muted strip can still be listened to.
- A voice silenced by MUTE no longer lowers the music.
- DUCK exists only on music: a voice strip does not have this button.
- Only one guest at a time carries the mix-minus.

## Going further

- ⬆️ **Back**: [Home](index.md) · [Reading a channel strip](lire-une-tranche.md) · [Placing a sound](placer-un-son.md)
- In code: [Monitoring and outputs](ecoutes-et-sorties.md) · [Processing the sound](traiter-le-son.md).
