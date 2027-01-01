# @nodefony/media

<!-- nf-en:begin — GÉNÉRÉ par scripts/generate/readmes.mjs depuis la description du package.json — ne pas éditer ici. -->

> **@nodefony/media** — Browser and server media for Nodefony (experimental): HLS and file player, audio console, video mixer, spatial audio, MP4 recording, live HLS service, WebAssembly and AudioWorklet loading under a strict CSP. Part of [Nodefony](https://nodefony.net/), the fullstack Node.js framework with HTTP and WebSocket in one context, binary CBOR realtime, gRPC and MCP for AI agents. [Documentation](https://nodefony.net/docs/modules/media/).

<!-- nf-en:end -->

Sound and picture for a Nodefony application, in the browser and on the server: an HLS and file player
(`<nodefony-player>`), an audio console with metering and loudness, 5.1, 7.1 and binaural rendering, a video
mixer, MP4 recording, output to a second screen, and two Nodefony services that serve live HLS and recordings.
No codec is bundled: the browser decodes and encodes, ffmpeg stays yours.

> 🧪 **Paquet expérimental**
> ([#1258](https://github.com/nodefony/nodefony-core/issues/1258)), première version : 10.1.0. Son API
> peut changer dans une version **mineure** de la série 10, toujours annoncé au changelog. Voir la
> [politique de compatibilité](https://github.com/nodefony/nodefony-core/blob/main/docs/guides/compatibilite.md#surfaces-expérimentales).

```ts
// nodefony.config.ts
use("@nodefony/media", {}),
```

## Configuration

- `blobMedia` (`boolean`, default `true`) — adds `media-src 'self' blob:` to the application's
  Content-Security-Policy. `<audio>` and `<video>` need it to play HLS or a recording made in the page.
  Set it to `false` to manage `media-src` yourself.
- `wasm` (`boolean`, default `false`) — adds `'wasm-unsafe-eval'` to `script-src`. Browsers refuse to
  compile WebAssembly without it.

- `live`, `recordings` — limits and delays of the two services below.

## In the page

```ts
import { defineNodefonyPlayer } from "@nodefony/media/web/player/element";

defineNodefonyPlayer(); // then: <nodefony-player src="/live/index.m3u8" live controls>
```

HLS playback uses `hls.js`, installed with this package and loaded on demand. Each need has its own entry (`/web`, `/web/player`, `/web/capture`, `/web/mixer`, `/web/spatial`,
`/format/mp4/demux`…): a page only pays for what it imports.

## On the server

- `MediaLiveService` (`mediaLive`) — one encoder shared by all viewers, restarted when it fails, stopped when
  nobody watches.
- `MediaRecordingsService` (`mediaRecordings`) — MPEG-TS recordings served as HLS, repaired for Chrome.

The application keeps what is its own: the encoder command, the access rights, the names.

The `nodefony-media` skill, shipped with this package, leads an agent (or you) from the need to the right entry,
with compiled recipes and diagnostic scripts.

## Runtime

`@nodefony/media/runtime` loads WebAssembly and audio worklets in the browser, and names the cause when
the browser refuses: `compileWasm`, `addProcessor`, `createAudioKernel`.

## Develop

```bash
npm run build
npm run typecheck
npm test                          # unit and dom; see tests/README.md for the Chrome benches
npm run test:browsers             # real Chrome and Firefox
npm run test:browsers -- safari   # real Safari, opens a tab
```

Rust kernels: [`native/README.md`](https://github.com/nodefony/nodefony-core/blob/dev/src/packages/%40nodefony/media/native/README.md).
