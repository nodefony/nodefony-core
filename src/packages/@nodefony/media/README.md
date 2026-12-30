# @nodefony/media

<!-- nf-en:begin — GÉNÉRÉ par scripts/generate/readmes.mjs depuis la description du package.json — ne pas éditer ici. -->

> **@nodefony/media** — Browser media for Nodefony: audio console, sources, player, recording, and the server half they need. Part of [Nodefony](https://nodefony.net/), the fullstack Node.js framework with HTTP and WebSocket in one context, binary CBOR realtime, gRPC and MCP for AI agents. [Documentation](https://nodefony.net/docs/modules/media/).

<!-- nf-en:end -->

Browser media for Nodefony: audio console, sources, player, recording — and the server half they need.

> 🧪 **Paquet expérimental**, en construction : la bibliothèque du navigateur n'y est pas encore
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

## Develop

```bash
npm run build
npm run typecheck
npm test
```
