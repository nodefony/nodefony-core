---
title: "A video won't play"
description: "Find out why a browser refuses a video, starting from the file, and fix it in the right place."
lang: en
translationOf: ../video-qui-ne-se-lit-pas.md
sourceHash: f6513b607796
module: "@nodefony/media"
topic: media-video-refusee
audience: [developer]
tags: [media, video, codec, troubleshooting]
tests: none
status: experimental
order: 230
updated: 2026-12-31
source: "web/player"
---

# A video won't play

> Black screen, sound without picture, or an error right at the start: find the cause by looking at the file first, not the player.

📍 [Media](index.md) › Playback › **A video won't play**

## Glossary

| Term       | Meaning                                                                             |
| ---------- | ----------------------------------------------------------------------------------- |
| Codec      | How the picture or the sound is compressed: H.264, AAC…                             |
| Container  | The wrapper that holds picture and sound: MP4, MPEG-TS.                             |
| Interlaced | A picture sent as two halves, every other line in each.                             |
| PAFF       | Interlaced video where each half, called a field, is coded as a picture of its own. |
| Keyframe   | A complete picture: playback can only start there.                                  |

## What stops a video from playing?

Three things: the browser does not know the codec, the stream is badly built, or the page is not allowed to read it. Start by probing the file.

```bash
node node_modules/@nodefony/media/skills/nodefony-media/scripts/probe.mjs video.ts
```

Read `warnings` in the output: an empty list means no known problem was found. The probe needs `ffmpeg` and `ffprobe`.

```mermaid
flowchart LR
  A["Probe<br/>the file"] --> B{"Any<br/>warning?"}
  B -- yes --> C["Fix<br/>the source"]
  B -- no --> D["Read the browser<br/>console"]
  D --> E["Permissions:<br/>CORS, CSP"]
  D --> F["Codec<br/>refused"]
```

## How the library does it: repair in the right place

| What you see                              | Likely cause                         | Fix                                               |
| ----------------------------------------- | ------------------------------------ | ------------------------------------------------- |
| Nothing in Chrome, all fine in Safari     | PAFF video                           | Re-encode on the server                           |
| Combing on anything that moves            | Interlaced video                     | Deinterlace, on the server or in the page         |
| Error on the very first audio segment     | HE-AAC in a fragmented MP4           | AAC-LC audio, 48 kHz, stereo                      |
| Sound without picture, in native HLS      | MPEG-TS stream with no true keyframe | Serve fragmented MP4                              |
| Broken picture when joining a live stream | You join between two keyframes       | The player's `entry` attribute                    |
| Network error although the address opens  | Another origin without CORS          | Allow your page, on the playlist and the segments |
| Black screen and a CSP message            | The page's security policy           | `media-src blob:`, and the host in `connect-src`  |

### In code: ask the browser

```ts
export function canPlay(codecs: string): boolean {
  return (
    "MediaSource" in globalThis &&
    MediaSource.isTypeSupported(`video/mp4; codecs="${codecs}"`)
  );
}

canPlay("avc1.640028, mp4a.40.2"); // H.264 and AAC-LC: the safest pair
```

A "yes" does not cover PAFF: it is H.264, which Chrome claims to play but does not display. Only a test with a real segment can tell.

```ts
import { probePaff } from "@nodefony/media/web/player";
import type { INodefonyPlayerElement } from "@nodefony/media/web/player/element";

export async function declarePaff(
  player: INodefonyPlayerElement,
  sample: { init: string; segment: string; mime: string }, // two addresses, one type
): Promise<void> {
  player.paff = await probePaff(sample); // set it before `src`
}
```

The player passes the answer on to the server, which picks the right version: see [Playing back recordings](relire-des-enregistrements.md).

### In code: deinterlace in the page

```ts
import { deinterlace } from "@nodefony/media/web/video";
import type { INodefonyPlayerElement } from "@nodefony/media/web/player/element";

export function smooth(player: INodefonyPlayerElement): void {
  player.canvasRenderer = (video, canvas) =>
    deinterlace(video, canvas, {
      onFailure: () => {
        player.canvasRenderer = null; // back to the original picture
      },
    });
}
```

You should see the combing disappear on fast motion. If the graphics card cannot keep up, `onFailure` is called: the code goes back to the original picture. Your page must be allowed to read the video (same origin, or CORS).

## Pitfalls

- **Judging from a single browser**: Safari plays streams that Chrome refuses.
- **Changing the file extension**: it changes neither the codec nor the container.
- **Testing without a user gesture**: a refusal to start by itself is not a fault in the video. See [The player](lecteur.md).
- **Not measured**: deinterlacing in Safari and on iPhone.

## Going further

- ⬆️ **Back**: [The player](lecteur.md) · [Troubleshooting](diagnostiquer.md) · [Formats and standards](formats-et-normes.md)
- A page's security rules: [CSP Level 3](https://www.w3.org/TR/CSP3/).
