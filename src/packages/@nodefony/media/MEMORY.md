# MEMORY.md — @nodefony/media

> Internals pour une IA. Vérité COURANTE, zéro date ; historique = `git log`.

## Core Components

- `index.ts#MediaModule` : moitié serveur. Valide la config, déclare `media-src` au pare-feu.
- `nodefony/config/config.ts#mediaConfigSchema` : schéma Zod, source unique des défauts.
- `src/runtime/` : `compileWasm` (page, Worker), `addProcessor` (page), `createAudioKernel` (worklet), `MediaRuntimeError`.
- `src/index.ts` + `src/model/` : entrée `./model`, vocabulaire partagé, calculs purs.
- `src/format/`, `src/record/`, `src/server/`, `src/switcher/`, `src/generate/` : isomorphes, octets et états.
- `src/web/` : navigateur. `engine/` (session, graphe, worklets), `console/`, `player/` (+ `element/`), `capture/`,
  `container/`, `mixer/` (compositeur WebGL en Worker), `clock/`, `screens/`, `sources/`, `spatial/`, `video/`.
- `nodefony/` : `MediaLiveService` (`mediaLive`), `MediaRecordingsService` (`mediaRecordings`), sur `src/server/`.
- `skills/nodefony-media/` : index des façades, recettes compilées, pièges, outils ; copies de normes NON modifiées.
- `build/clientBuild.ts` : une passe pour `src/`, puis une passe autonome par `*.processor.ts`.
- `native/` : noyaux Rust. `gain` = témoin de la chaîne, non livré.

## Config

- `blobMedia` (défaut `true`) : `media-src 'self' blob:`.
- `wasm` (défaut `false`) : `script-src 'wasm-unsafe-eval'`.
- `live`, `recordings` : schémas de `nodefony/config.ts`, source unique de leurs défauts.

## Behaviors

- Contribution CSP à `onReady` (le pare-feu peut naître après ce module) ; sans security : rien.
- `hls.js` : seule dépendance, chargée par `import()` ; les morceaux à la demande sont hors budget d'entrée.

## Gotchas

- Un élément média n'a qu'UN `MediaElementAudioSourceNode` dans sa vie : un second contexte le rend muet.
- Un banc temps réel lancé à côté d'un autre rougit pour rien : projet `bench`, un fichier à la fois.
- `node-web-audio-api` : ne jamais lire un rendu par `getChannelData()` (`tests/README.md`).
- rolldown n'émet PAS `new Worker(new URL("./x.worker.ts", import.meta.url))` : bâtir chaque Worker en
  entrée ET réécrire l'URL en `.js`, sinon il manque au paquet publié.
- Vite recopie un processeur comme une ressource : un import restant pointe dans le vide → fichier autonome.
- `addModule("blob:…")` : accepté sous nonce + `'strict-dynamic'`, refusé sur une page servie en fichier.
- Un Worker chargé par URL suit la politique de SA réponse, pas celle de la page.
- Un `.wasm` < 4 Ko recopié en `data:` serait refusé par `connect-src` : `@nodefony/frontend` l'en empêche.
- Le type de l'erreur d'un WebAssembly refusé varie selon le navigateur → `compileWasm` essaie un module vide.
- `nodefonyInput` prend tout `nodefony/**/*.ts` pour Node ; `turbo.json` ne suit que `src/` et
  `nodefony/` → code navigateur sous `src/`.
- `size-check` ne compte pas le code d'un Worker.
