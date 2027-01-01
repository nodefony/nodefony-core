---
title: "Playing back recordings"
description: "Serve hours of MPEG-TS recordings and jump anywhere at once, without converting them."
lang: en
translationOf: ../relire-des-enregistrements.md
sourceHash: 29a477c1825c
module: "@nodefony/media"
topic: media-relire-enregistrements
audience: [developer]
tags: [media, server, recording, hls]
tests: none
status: experimental
order: 250
updated: 2026-12-31
source: "nodefony/service"
---

# Playing back recordings

> You have hours of video on your server, and you want to jump anywhere in it, right away, without converting it.

📍 [Media](index.md) › Server › **Playing back recordings**

## Glossary

| Term    | Meaning                                                            |
| ------- | ------------------------------------------------------------------ |
| MPEG-TS | The `.ts` format used by recorders and broadcasting.               |
| Index   | The list of keyframes: their time, and their position in the file. |
| Library | A family of recordings served the same way.                        |

## What is recording playback?

The service reads a single large `.ts` file and presents it to the player as a series of small segments. Nothing is converted or copied to disk.

| Your file        | What you need                                                       |
| ---------------- | ------------------------------------------------------------------- |
| `.ts` or `.m2ts` | The service on this page, and an index.                             |
| `.mp4`           | None of this: in your route, `return this.renderMediaStream(file)`. |

```mermaid
sequenceDiagram
  participant P as Page
  participant C as Your route
  participant S as Service
  participant F as File
  P->>C: index.m3u8
  C->>C: check permissions
  C->>S: respond
  S-->>P: list of segments
  P->>C: jump: 420.ts
  C->>S: respond
  S->>F: reads those bytes
  S-->>P: the segment
```

## How the library does it: the file stays whole

The media library cuts segments on demand. Your application says where the file is, provides the index, writes the route and checks permissions **before** `respond`.

### 1. Build the index

The media library does not build it. If your recorder does not provide one, `ffprobe` (not included) extracts it from the file; do it once, then keep the result.

```ts
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { IKeyframe } from "@nodefony/media/format";

export async function indexOf(path: string): Promise<IKeyframe[]> {
  const { stdout } = await promisify(execFile)(
    "ffprobe",
    [
      ...["-v", "error", "-select_streams", "v:0", "-of", "csv=p=0"],
      ...["-show_entries", "packet=pts_time,pos,flags", path],
    ],
    { maxBuffer: 1 << 28 },
  );
  const keys = stdout
    .split("\n")
    .map((line) => line.split(","))
    .filter((row) => row[2]?.startsWith("K"));
  const first = Number(keys[0]?.[0]);
  return keys.map(([time, pos]) => ({
    ms: Math.round((Number(time) - first) * 1000),
    offsetBytes: Number(pos),
  }));
}
```

### 2. Register the library

```ts
import { open } from "node:fs/promises";
import { Service, injectable } from "nodefony";
import type { Module } from "nodefony";
import type { IMediaRecordings } from "@nodefony/media";
import type { IKeyframe } from "@nodefony/media/format";
import { fileByteSource } from "@nodefony/media/server";
import type { HlsQuery, IHlsReply } from "@nodefony/media/server";

interface IRecording {
  readonly path: string;
  readonly keyframes: readonly IKeyframe[];
}

@injectable()
export class ArchiveService extends Service {
  readonly catalog = new Map<string, IRecording>();
  private recordings!: IMediaRecordings;

  constructor(private readonly module: Module) {
    super("archive", module.container ?? undefined, module.notificationsCenter);
  }

  init(): Promise<this> {
    // `onBoot`: the application is starting, the media service is ready.
    this.module.hookKernel("onBoot", () => {
      const recordings = this.get<IMediaRecordings>("mediaRecordings");
      if (!recordings) throw new Error("@nodefony/media is not loaded");
      this.recordings = recordings;
      recordings.register("archive", {
        open: async (id) => {
          const recording = this.catalog.get(id);
          if (recording === undefined) return null; // 404
          const handle = await open(recording.path, "r");
          return {
            bytes: await fileByteSource(handle),
            keyframes: recording.keyframes,
            packet: 188, // 192 for an .m2ts
            close: () => handle.close(),
          };
        },
      });
    });
    return Promise.resolve(this);
  }

  respond(id: string, file: string, query: HlsQuery): Promise<IHlsReply> {
    return this.recordings.respond("archive", id, file, query);
  }
}
```

The route is the one from [Serving a live stream](servir-un-direct.md), on `/api/archive` and without `viewer`.

### 3. The page

```html
<nodefony-player
  src="/api/archive/42/index.m3u8"
  entry
  controls
></nodefony-player>
```

You should see the total duration right from the start, and the picture just after a jump. The first segment lasts about 2 s for a fast start, the following ones about 6 s; you can change these durations:

```js
use("@nodefony/media", { recordings: { firstSegmentMs: 2000, segmentMs: 6000 } }),
```

### Video that Chrome cannot play

Some broadcast recordings are in PAFF, which Chrome does not display. The service detects it. Give `register` a `reencode` function that returns the version converted by **your** ffmpeg: browsers that need it get that version, the others get the original. Without it, they all get the original.

## Pitfalls

- **Forgetting `close`**: every recording played would leave a file open on your server. The service calls it when nobody is watching anymore.
- **Using another file's index**: jumps land in the wrong place. Rebuild it if the file changes, then call `forget("archive", id)`.
- **Rewriting the cache headers**: those of the response are already right.
- **A deleted file**: the page gets a 502; the real cause is in the server log.
- **Keyframes too far apart**: a segment can only start on one of them.

## Going further

- ⬆️ **Back**: [Serving a live stream](servir-un-direct.md) · [The player](lecteur.md) · [A video won't play](video-qui-ne-se-lit-pas.md)
- The MPEG-TS format: [ISO/IEC 13818-1](https://www.iso.org/standard/91403.html).
