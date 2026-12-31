---
title: "Serving a live stream"
description: "Receive a stream on your server, share one encoder between all viewers, and stop it when nobody is watching."
lang: en
translationOf: ../servir-un-direct.md
sourceHash: 2960d5a8d086
module: "@nodefony/media"
topic: media-servir-direct
audience: [developer]
tags: [media, server, live, hls, ffmpeg]
tests: none
status: experimental
order: 240
updated: 2026-12-31
source: "nodefony/service"
---

# Serving a live stream

> A camera or a piece of streaming software sends a stream to your server, and you want to show it in a page without leaving an encoder running that nobody is watching.

📍 [Media](index.md) › Server › **Serving a live stream**

## Glossary

| Term         | Meaning                                                                  |
| ------------ | ------------------------------------------------------------------------ |
| Producer     | Your code, which starts the encoder and says where the segments are.     |
| Group        | A family of live streams that share a producer and a limit.              |
| Viewer       | A page that is playing, recognized by an identifier it generates itself. |
| Grace period | How long the live stream stays open after the last viewer leaves.        |

## What is the live service?

It opens a live stream for the first viewer, shares it between all of them, restarts it if it goes down, and closes it when nobody is watching anymore. **ffmpeg is not included**: you install it, and your code starts it.

```mermaid
sequenceDiagram
  participant P as Page
  participant C as Your route
  participant S as Service
  participant F as ffmpeg
  P->>C: index.m3u8
  C->>C: check permissions
  C->>S: respond
  S->>F: start (1st viewer)
  F-->>S: first segments
  S-->>P: playlist
  P->>C: segments, in a loop
  Note over P,S: nobody left, 20 s
  S->>F: stop
```

## How the library does it: it counts, you decide

| The library does                 | Your application does                   |
| -------------------------------- | --------------------------------------- |
| Open, share, restart, close      | Write the route                         |
| Count the viewers                | Check permissions, **before** `respond` |
| Rewrite the playlist             | Start and stop ffmpeg                   |
| Limit the number of live streams | Choose the allowed sources              |

### 1. The configuration

```js
use("@nodefony/media", { live: { maxLives: 8, graceMs: 20000 } }),
```

Eight live streams open in total and a 20 s grace period: these are the defaults.

### 2. The producer

```ts
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IMediaLiveProcess, IMediaLiveRun } from "@nodefony/media";

export async function startEncoder(
  input: string,
  run: IMediaLiveRun,
): Promise<IMediaLiveProcess> {
  const dir = await mkdtemp(join(tmpdir(), "live-"));
  const encoder = spawn(
    "ffmpeg",
    [
      ...["-nostdin", "-loglevel", "warning", "-i", input, "-c", "copy"],
      ...["-f", "hls", "-hls_time", "2", "-hls_list_size", "6"],
      ...["-hls_flags", "delete_segments+omit_endlist+temp_file"],
      ...["-start_number", String(run.startNumber)],
      ...["-hls_segment_filename", join(dir, "seg_%05d.ts")],
      join(dir, "live.m3u8"),
    ],
    { stdio: "ignore" },
  );
  const exited = once(encoder, "exit").catch(() => undefined);
  void exited.then(() => run.end({ reason: "source interrupted" }));
  return {
    source: {
      playlist: "live.m3u8",
      read: (name) => readFile(join(dir, name)).catch(() => null),
    },
    stop: async () => {
      encoder.kill("SIGTERM");
      await exited;
    },
    clear: () => rm(dir, { recursive: true, force: true }),
  };
}
```

- `run.startNumber`: after a restart, the numbering continues. Without it, the player gets stuck.
- `run.end`: says that the encoder has exited; the service restarts it, then gives up after four failures.
- `stop` waits for the encoder to really exit, otherwise the source stays busy.

### 3. The service

```ts
import { Service, injectable } from "nodefony";
import type { Module } from "nodefony";
import type {
  IMediaLive,
  IMediaLiveProcess,
  IMediaLiveRun,
} from "@nodefony/media";
import type { HlsQuery, IHlsReply } from "@nodefony/media/server";

declare function startEncoder(
  input: string,
  run: IMediaLiveRun,
): Promise<IMediaLiveProcess>; // step 2

const INPUTS = new Map([["stage", "rtmp://127.0.0.1:1935/live/stage"]]);

@injectable()
export class StageLiveService extends Service {
  private live!: IMediaLive;

  constructor(private readonly module: Module) {
    super(
      "stageLive",
      module.container ?? undefined,
      module.notificationsCenter,
    );
  }

  init(): Promise<this> {
    // `onBoot`: the application is starting, the media service is ready.
    this.module.hookKernel("onBoot", () => {
      const live = this.get<IMediaLive>("mediaLive");
      if (!live) throw new Error("@nodefony/media is not loaded");
      this.live = live;
      live.register("stage", {
        open: (id) => {
          const input = INPUTS.get(id); // never an address coming from the page
          return input === undefined
            ? null // 404
            : { start: (run) => startEncoder(input, run) };
        },
      });
    });
    return Promise.resolve(this);
  }

  respond(id: string, file: string, query: HlsQuery): Promise<IHlsReply> {
    return this.live.respond("stage", id, file, query);
  }
}
```

### 4. The route

```ts
import {
  Controller,
  Param,
  Query,
  controller,
  route,
} from "@nodefony/framework";
import type { ContextType } from "@nodefony/http";
import { Inject } from "nodefony";
import type { HlsQuery, IHlsReply } from "@nodefony/media/server";

interface IStageLive {
  respond(id: string, file: string, query: HlsQuery): Promise<IHlsReply>;
}

@controller("/api/live")
export class StageLiveController extends Controller {
  constructor(
    context: ContextType,
    @Inject("StageLiveService") private readonly lives: IStageLive,
  ) {
    super("stage-live", context);
  }

  @route("stage-live-hls", { path: "/{id}/{file}", method: "GET" })
  async hls(
    @Param("id") id: string,
    @Param("file") file: string,
    @Query("viewer") viewer?: string,
    @Query("paff") paff?: string,
    @Query("entry") entry?: string,
    @Query("at") at?: string,
  ) {
    // Check permissions HERE: the next line may start an encoder.
    const reply = await this.lives.respond(id, file, {
      viewer,
      paff,
      entry,
      at,
    });
    if (reply.status === 200 && typeof reply.body !== "string")
      return this.renderBytes(reply.body, reply.headers);
    return new Response(reply.body, {
      status: reply.status,
      headers: reply.headers,
    });
  }
}
```

### 5. The page

```ts
import type { INodefonyPlayerElement } from "@nodefony/media/web/player/element";

export function watchStage(player: INodefonyPlayerElement): void {
  player.live = true;
  player.entry = true;
  player.src = `/api/live/stage/index.m3u8?viewer=${crypto.randomUUID()}`;
}
```

You should see the picture after about five seconds, the time it takes for two 2 s segments to be ready. Open a second page: it joins the same encoder. Kill ffmpeg: the page keeps its last segments, another encoder starts, and the numbering continues. Close everything: ffmpeg stops about twenty seconds later.

### What your route answers

| Code | Meaning                                                            |
| ---- | ------------------------------------------------------------------ |
| 404  | Unknown live stream: `open` returned `null`.                       |
| 502  | Given up: the source failed too many times.                        |
| 503  | Full, or restarting with nothing to serve yet: the player retries. |
| 504  | Not ready in time.                                                 |

`lives()` returns the state of each open live stream; display `present`, the number of viewers who are really there.

## Pitfalls

- **Getting the service too early**: get it at startup with `this.get`, in the `onBoot` event, as in step 3. A method named `onBoot` is never called; in the application class, use `onKernelBoot`.
- **Forgetting `viewer`**: the service no longer knows who is watching; requesting a segment no longer counts as being present, only requesting the playlist does.
- **Taking a source address from the request**: anyone could make your server open anything. Keep a list.
- **`-c copy` repairs nothing**: if the source won't play, see [A video won't play](video-qui-ne-se-lit-pas.md).
- **A viewer on a long pause** no longer requests anything: call `touch` for them, or accept that the stream closes.
- **Not provided**: receiving the stream itself (ffmpeg or your streaming server does that), and low-latency HLS.

## Going further

- ⬆️ **Back**: [The player](lecteur.md) · [Playing back recordings](relire-des-enregistrements.md) · [Troubleshooting](diagnostiquer.md)
- The HLS format: [RFC 8216](https://www.rfc-editor.org/info/rfc8216).
