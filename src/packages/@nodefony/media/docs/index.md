---
title: "@nodefony/media — le son et l'image du navigateur"
navTitle: media
lang: fr
module: "@nodefony/media"
topic: overview
audience: [developer]
tags: [module, média, audio, vidéo]
status: draft
updated: 2026-12-30
source: "src/packages/@nodefony/media/docs/index.md"
---

# media

> Le son et l'image dans le navigateur : console audio, sources, lecteur, enregistrement. Et la
> moitié serveur dont ils ont besoin.

Paquet **expérimental**, en construction. Il porte le socle : charger un Worker, un AudioWorklet et
du WebAssembly, et les autorisations que ces trois-là demandent. La bibliothèque média (console,
sources, lecteur, enregistrement) n'y est pas encore.

## Configuration

```ts
use("@nodefony/media", {}),
```

| Clé         | Défaut  | Rôle                                                                              |
| ----------- | ------- | --------------------------------------------------------------------------------- |
| `blobMedia` | `true`  | ajoute `media-src 'self' blob:` à la politique de contenu de l'application        |
| `wasm`      | `false` | ajoute `'wasm-unsafe-eval'` à `script-src` : la page peut compiler du WebAssembly |

Un lecteur HLS et un enregistrement relu dans la page passent par une URL `blob:`. Sans cette
autorisation, la politique par défaut la refuse et l'écran reste noir. `false` : l'application règle
`media-src` elle-même, par `headers.cspSources` de `@nodefony/security`.

## Charger du WebAssembly et un processeur audio

```ts
import { addProcessor, compileWasm } from "@nodefony/media/runtime";

const context = new AudioContext();
const module = await compileWasm(new URL("./filter.wasm", import.meta.url));
await addProcessor(context, new URL("./filter.processor.js", import.meta.url));
const node = new AudioWorkletNode(context, "filter", {
  processorOptions: { module },
});
```

| Fonction            | Où elle tourne | Rôle                                                                                    |
| ------------------- | -------------- | --------------------------------------------------------------------------------------- |
| `compileWasm`       | page, Worker   | télécharge et compile ; accepte une adresse, une réponse, des octets ou un module       |
| `addProcessor`      | page           | enregistre un processeur une seule fois par contexte, avec un repli en texte facultatif |
| `createAudioKernel` | AudioWorklet   | instancie un noyau audio et vérifie son contrat                                         |

Un AudioWorklet n'a pas de `fetch` : le module compilé lui arrive par `processorOptions`. Le fichier du
processeur doit tenir en un seul fichier JavaScript, car Vite le recopie sans suivre ses imports.

Un refus lève une `MediaRuntimeError`, dont `reason` nomme la cause : `insecure-context`,
`unreachable`, `wasm-blocked`, `wasm-invalid`, `kernel-incompatible`, `processor-refused`.
