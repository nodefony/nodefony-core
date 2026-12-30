# MEMORY.md — @nodefony/media

> Internals pour une IA. Vérité COURANTE, zéro date ; historique = `git log`.

## Core Components

- `index.ts#MediaModule` : moitié serveur. Valide la config, déclare `media-src` au pare-feu.
- `nodefony/config/config.ts#mediaConfigSchema` : schéma Zod, source unique des défauts.

## Config

- `blobMedia` (défaut `true`) : `media-src 'self' blob:`.

## Behaviors

- Contribution CSP à `onReady` (le pare-feu peut naître après ce module) ; sans security : rien.

## Gotchas

- rolldown n'émet PAS `new Worker(new URL("./x.worker.ts", import.meta.url))` : bâtir chaque Worker en
  entrée ET réécrire l'URL en `.js`, sinon il manque au paquet publié.
- `nodefonyInput` prend tout `nodefony/**/*.ts` pour Node ; `turbo.json` ne suit que `src/` et
  `nodefony/` → code navigateur sous `src/`.
- `size-check` ne compte pas le code d'un Worker.
