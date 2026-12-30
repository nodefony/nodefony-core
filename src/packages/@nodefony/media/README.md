# @nodefony/media

<!-- nf-en:begin — GÉNÉRÉ par scripts/generate/readmes.mjs depuis la description du package.json — ne pas éditer ici. -->

> **@nodefony/media** — Browser media for Nodefony (experimental): load Web Workers, AudioWorklets and WebAssembly under a strict Content-Security-Policy. Part of [Nodefony](https://nodefony.net/), the fullstack Node.js framework with HTTP and WebSocket in one context, binary CBOR realtime, gRPC and MCP for AI agents. [Documentation](https://nodefony.net/docs/modules/media/).

<!-- nf-en:end -->

The foundation for browser media in Nodefony: load workers, audio worklets and WebAssembly, and declare
what they need to the Content-Security-Policy. The media library itself (console, player, recording) comes later.

> 🧪 **Paquet expérimental**, en construction : il porte le socle, pas encore la bibliothèque média
> ([#1258](https://github.com/nodefony/nodefony-core/issues/1258)), première version utilisable :
> 10.1.0. Son API peut changer dans une version **mineure** de la série 10, toujours annoncé au
> changelog. Voir la [politique de compatibilité](https://github.com/nodefony/nodefony-core/blob/main/docs/guides/compatibilite.md#surfaces-expérimentales).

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

## Runtime

`@nodefony/media/runtime` loads WebAssembly and audio worklets in the browser, and names the cause when
the browser refuses: `compileWasm`, `addProcessor`, `createAudioKernel`.

## Develop

```bash
npm run build
npm run typecheck
npm test
npm run test:browsers             # real Chrome and Firefox
npm run test:browsers -- safari   # real Safari, opens a tab
```

Rust kernels: [`native/README.md`](https://github.com/nodefony/nodefony-core/blob/dev/src/packages/%40nodefony/media/native/README.md).
