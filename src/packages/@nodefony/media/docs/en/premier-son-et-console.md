---
title: "First sound, first console"
navTitle: "First sound"
description: "From the user gesture that unlocks audio in the browser to the first fader of a console."
lang: en
translationOf: ../premier-son-et-console.md
sourceHash: 2ed726f068af
module: "@nodefony/media"
topic: media-premier-son
audience: [developer]
tags: [media, audio, console]
tests: none
status: experimental
order: 90
updated: 2026-12-31
source: "web/console"
---

# First sound, first console

> "I plugged in my microphone and I hear nothing." A browser plays no sound before a user gesture. This page goes from the click to the first fader.

📍 [Media](index.md) › Sound › **First sound**

## Glossary

| Term          | Meaning                                                                  |
| ------------- | ------------------------------------------------------------------------ |
| Gesture       | A click or a tap: the only moment the browser agrees to start the sound. |
| Channel strip | The path of one source through the console, from its input to its fader. |
| Master        | The bus where all the channel strips meet: what goes out.                |
| Source kind   | `voice`, `music` or `broadcast`: it decides which settings are allowed.  |

## What is a console?

> [!NOTE]
> The screenshots show the console in French.

![The whole console: the channel strips on the left, the picture master in the middle, the buses then the master strip on the right.](../images/console-1600.webp "One channel strip per source, from left to right; the sound ends up in the master, on the right.")

A source enters a channel strip, the channel strip goes to the master, the master goes to the loudspeakers. The library wires this path for you: you add sources, you set faders.

![The fader of a channel strip and, to its right, the two-bar output meter.](../images/strip-fader-n-800.webp "The 0 mark is three quarters of the way up.")

1. The fader: at 0 dB, the sound passes as it came in.
2. The output meter: what goes out after the fader.
3. The level shown, in dB.

What you should see and hear: after the click, you speak, the meter moves and your voice comes out.

## How the library does it: the gesture, then the console

```ts
import { composeMedia, createConsole } from "@nodefony/media/web";

const media = composeMedia(null); // a single one for the whole page

export function openDesk(button: HTMLButtonElement, mic: MediaStream): void {
  button.addEventListener("click", async () => {
    const state = await media.audio.engine.session.unlock(); // inside the gesture
    const graph = media.audio.engine.graph;
    if (state !== "running" || graph === null) return; // ask for a gesture again
    const desk = createConsole(graph);
    const voice = desk.addChannel("voice", { stream: mic, kind: "voice" });
    voice.fader(-6); // in dB, as a ramp: never a click
  });
}
```

A source is a stream (`stream`), an element of the page (`element`) or an audio node (`node`). Its kind (`kind`) is required.

## Pitfalls

- `unlock()` never throws. Outside a gesture, it returns a state that is not `"running"`: test it.
- Before `unlock()`, `engine.graph` is `null`: build the console afterwards.
- A `broadcast` source is protected: only its fader and its mute can be set. Anything else throws `MediaPolicyError`.
- No limiter is inserted by default: a fader set too high can clip. See [Processing the sound](traiter-le-son.md).

## Going further

- ⬆️ **Back to the hub**: [Media](index.md)
- Next: [The signal path](trajet-du-signal.md) · [Levels and meters](niveaux-et-vumetres.md)
- Standard: [Web Audio API 1.1](https://www.w3.org/TR/webaudio-1.1/).
