---
title: "Settings and WebAssembly"
description: "The settings of the media module, and how to load your own WebAssembly or audio processor."
lang: en
translationOf: ../reglages-et-webassembly.md
sourceHash: 090049e8241e
module: "@nodefony/media"
topic: media-reglages-webassembly
audience: [developer]
tags: [media, configuration, webassembly, audioworklet]
tests: none
status: experimental
order: 290
updated: 2026-12-31
source: "nodefony/config.ts"
---

# Settings and WebAssembly

> A black screen with no message, or audio code the browser refuses: the cause is often a permission. Here are the module's settings, and how to load your own code.

📍 [Media](index.md) › Reference › **Settings and WebAssembly**

## Glossary

| Term                          | Meaning                                                                                      |
| ----------------------------- | -------------------------------------------------------------------------------------------- |
| Content Security Policy (CSP) | The list of what your page is allowed to load. The server sends it, the browser enforces it. |
| `blob:` address               | An address made in the page, which points to data in memory.                                 |
| WebAssembly                   | Compiled code (Rust, C) that runs in the browser.                                            |
| AudioWorklet                  | Your own audio code, running in the audio thread.                                            |

## What are the settings?

They all have a default value. Only write what you change, in `nodefony.config.ts`:

```js
use("@nodefony/media", { wasm: true, live: { maxLives: 4 } }),
```

| Key                    | Default | What it does                                       |
| ---------------------- | ------- | -------------------------------------------------- |
| `blobMedia`            | `true`  | Allows `blob:` addresses for sound and video.      |
| `wasm`                 | `false` | Allows the page to compile WebAssembly.            |
| `live.maxLives`        | `8`     | Live streams open at the same time.                |
| `live.graceMs`         | `20000` | With no viewer for this long, a live stream stops. |
| `live.maxFailures`     | `4`     | Failures in a row tolerated before giving up.      |
| `recordings.segmentMs` | `6000`  | Target duration of a segment.                      |
| `recordings.keep`      | `4`     | Playbacks kept open.                               |

The other delays of the live streams are described in your editor, on each key. A misspelled key is refused at startup.

The HLS player, and a take played back in the page, go through a `blob:` address. Without `blobMedia`, the screen stays black. Set it to `false` only if your application manages `media-src` itself.

## How the library does it: heavy computing stays optional

The library ships no WebAssembly: the browser already handles sound and pictures in native code. If you have your own code, the `@nodefony/media/runtime` entry loads it and names the cause of a refusal.

```js
import { addProcessor, compileWasm } from "@nodefony/media/runtime";

const context = new AudioContext();
const module = await compileWasm(new URL("./filter.wasm", import.meta.url));
await addProcessor(context, new URL("./filter.processor.js", import.meta.url)); // once per context
const node = new AudioWorkletNode(context, "filter", {
  processorOptions: { module },
}); // an AudioWorklet has no `fetch`
```

| Function            | Where        | What it does                                    |
| ------------------- | ------------ | ----------------------------------------------- |
| `compileWasm`       | page, Worker | Downloads and compiles.                         |
| `addProcessor`      | page         | Registers a processor, only once per context.   |
| `createAudioKernel` | AudioWorklet | Starts your audio code and checks its contract. |

| `reason` for a refusal | What to do                                                   |
| ---------------------- | ------------------------------------------------------------ |
| `insecure-context`     | Serve the page over HTTPS, or on `localhost`.                |
| `unreachable`          | Check the address of the file, and `connect-src`.            |
| `wasm-blocked`         | Set `wasm: true`.                                            |
| `wasm-invalid`         | The file received is not WebAssembly: often an error page.   |
| `kernel-incompatible`  | The module does not follow the contract for audio code.      |
| `processor-refused`    | Neither the processor file nor its fallback could be loaded. |

## Pitfalls

- **Leaving `wasm: true` without using it**: one more permission for nothing.
- **Downloading from an AudioWorklet**: it has no `fetch`. Compile in the page, and pass the module through `processorOptions`.
- **Splitting the processor into several files**: it must fit in one, because its imports are not followed.

## Going further

- ⬆️ **Back**: [Home](index.md) · [The entry map](api.md) · [Troubleshooting](diagnostiquer.md)
- What a page is allowed to load: [Content Security Policy](https://www.w3.org/TR/CSP3/).
- Your own audio code: [AudioWorklet](https://www.w3.org/TR/webaudio-1.1/#AudioWorklet).
