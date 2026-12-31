---
title: "The player"
description: "Show a video or a live stream in your page with one tag, and handle autoplay, languages, subtitles and errors."
lang: en
translationOf: ../lecteur.md
sourceHash: b8aa56f6a8b7
module: "@nodefony/media"
topic: media-lecteur
audience: [developer]
tags: [media, player, hls, video]
tests: none
status: experimental
order: 220
updated: 2026-12-31
source: "web/player"
---

# The player

> You want to show a video or a live stream in your page without writing a player: one tag is enough.

📍 [Media](index.md) › Playback › **The player**

## Glossary

| Term        | Meaning                                                                  |
| ----------- | ------------------------------------------------------------------------ |
| HLS         | A video cut into small segments, listed in a `.m3u8` playlist.           |
| Live stream | A video with no end: the playlist grows while you watch.                 |
| Engine      | What loads the video: hls.js, the browser's native HLS, or a plain file. |

## What is the player?

It is the `<nodefony-player>` tag. It plays an MP4 file or an HLS stream, and you control it like any video tag: `play()`, `pause()`, `currentTime`, `volume`.

```html
<nodefony-player src="/media/intro.mp4" controls></nodefony-player>
<nodefony-player
  src="/api/live/stage/index.m3u8"
  live
  entry
  controls
></nodefony-player>
```

You should see the picture and the controls. Without `controls`, you only get the picture: drawing the buttons is up to you.

### In code

```ts
import { defineNodefonyPlayer } from "@nodefony/media/web/player/element";

defineNodefonyPlayer(); // declares the tag, once; the import alone does nothing

export function show(host: HTMLElement, url: string): void {
  const player = document.createElement("nodefony-player");
  player.controls = true;
  player.src = url;
  player.addEventListener("error", (e) => console.warn(e.detail.reason));
  host.append(player);
}
```

For an HLS stream, there is nothing to install: `hls.js` comes with the module. The page only downloads it for the first player that needs it.

## How the library does it: one tag, three engines

```mermaid
flowchart LR
  A["Video<br/>address"] --> B{"HLS<br/>playlist?"}
  B -- no --> C["File<br/>engine"]
  B -- yes --> D{"Can hls.js<br/>run?"}
  D -- yes --> E["hls.js<br/>engine"]
  D -- no --> F["The browser's<br/>native HLS"]
```

You have nothing to choose. Safari on Mac also goes through hls.js; native HLS is only used where hls.js cannot run.

### The tag's settings

| Attribute    | Effect                                                                    |
| ------------ | ------------------------------------------------------------------------- |
| `live`       | The source is a live stream.                                              |
| `entry`      | Asks the server for a repaired first segment, for a fast and clean start. |
| `autoplay`   | Tries to start by itself. The browser may refuse.                         |
| `muted`      | Starts with the sound off.                                                |
| `audio-lang` | The preferred language, for example `fr`.                                 |
| `keep-frame` | Keeps the last frame on screen while the address changes.                 |

### Start without being blocked

Browsers often refuse sound that nobody asked for. In that case, start muted and show a button to turn the sound back on.

```ts
import type { INodefonyPlayerElement } from "@nodefony/media/web/player/element";

export async function start(
  player: INodefonyPlayerElement,
  soundButton: HTMLButtonElement,
): Promise<void> {
  try {
    await player.play();
  } catch (e) {
    if (!(e instanceof DOMException && e.name === "NotAllowedError")) throw e;
    player.muted = true;
    soundButton.hidden = false;
    await player.play();
  }
}
```

### Language, subtitles, live

- **Language**: `player.setAudioTrack("fr")`. The sound drops out for about 0.4 s while the picture keeps going. The tracks are in `player.state?.audioTracks`.
- **Subtitles**: `player.setTextTrack("fr")`, or `null` to remove them. Only subtitles inside an MP4 file are supported, not yet those of an HLS stream.
- **Pausing a live stream**: setting `player.options = { timeshift: 60 }` before `src` keeps the last 60 s available, with hls.js only.
- **Long pause**: `suspend()` stops loading, `reload()` resumes. **Back to live**: `seekToLive()`.

### When it breaks

The player retries by itself, five times by default, then fires `error` with a reason.

| `reason`      | What you can tell the person                                     |
| ------------- | ---------------------------------------------------------------- |
| `network`     | The video does not load: network, address, or hls.js not loaded. |
| `unsupported` | This browser cannot play this video.                             |
| `decode`      | The picture or the sound cannot be decoded.                      |
| `no-picture`  | The stream arrives, but no picture comes out.                    |
| `stalled`     | Playback is stuck.                                               |

A "Try again" button calls `player.reload()`.

## Pitfalls

- **Sound in the console**: connect `player.video` after the `firstframe` event. With native HLS, the sound cannot go through the console.
- **Another origin**: the server must allow your page (CORS), on the playlist and on every segment.
- **Not supported**: DASH and protected videos (DRM).
- **Not tested**: full screen and sound on an up-to-date iPhone.

## Going further

- ⬆️ **Back**: [Home](index.md) · [A video won't play](video-qui-ne-se-lit-pas.md) · [Serving a live stream](servir-un-direct.md)
- The HLS format: [RFC 8216](https://www.rfc-editor.org/info/rfc8216).
