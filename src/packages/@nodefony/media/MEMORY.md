# MEMORY.md — @nodefony/media

> Internals pour une IA. Vérité COURANTE, zéro date ; historique = `git log`.

## Core Components

- `index.ts#MediaModule` : moitié serveur. Valide la config, déclare `media-src` au pare-feu.
- `nodefony/config/config.ts#mediaConfigSchema` : schéma Zod, source unique des défauts.
- `src/runtime/` : `compileWasm` (page, Worker), `addProcessor` (page), `createAudioKernel` (worklet), `MediaRuntimeError`.
- `build/clientBuild.ts` : une passe pour `src/`, puis une passe autonome par `*.processor.ts`.
- `native/` : noyaux Rust. `gain` = témoin de la chaîne, non livré.

## Config

- `blobMedia` (défaut `true`) : `media-src 'self' blob:`.
- `wasm` (défaut `false`) : `script-src 'wasm-unsafe-eval'`.

## Behaviors

- Contribution CSP à `onReady` (le pare-feu peut naître après ce module) ; sans security : rien.

## Gotchas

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
