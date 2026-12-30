---
name: nodefony-media
metadata:
  version: 1.0.0
description: >
  Charge un Web Worker, un AudioWorklet ou un module WebAssembly dans une application Nodefony par
  `@nodefony/media` (expérimental) : `compileWasm`, `addProcessor`, `createAudioKernel`, options
  `blobMedia` et `wasm`, codes d'erreur. À charger AVANT d'écrire un processeur audio ou de charger
  un .wasm : la politique de contenu (CSP) par défaut les refuse. Déclencheurs : "AudioWorklet",
  "processeur audio", "charger un .wasm", "WebAssembly dans la page", "wasm-unsafe-eval", "blob:
  refusé par la CSP", "la vidéo HLS reste noire", "addModule échoue".
---

# media — Worker, AudioWorklet et WebAssembly dans une page

> **Paquet expérimental.** Ce qui existe : le socle de chargement (`@nodefony/media/runtime`) et sa
> moitié serveur. Il n'y a ni lecteur, ni console audio, ni enregistreur : ne pas en inventer l'API.

## 1. Quand m'utiliser

| Besoin                                           | Skill              |
| ------------------------------------------------ | ------------------ |
| Worker, AudioWorklet, WebAssembly, média `blob:` | **celui-ci**       |
| Constater un refus à l'écran ou en console       | `nodefony-browser` |
| Le reste du code de la page                      | `nodefony-client`  |

## 2. Le geste

```bash
npm install @nodefony/media
```

```ts
// nodefony.config.ts — `wasm: true` seulement si la page charge un .wasm
use("@nodefony/media", { wasm: true }),
```

```ts
// Dans la page
import { addProcessor, compileWasm } from "@nodefony/media/runtime";

const context = new AudioContext();
const module = await compileWasm(new URL("./filter.wasm", import.meta.url));
await addProcessor(context, new URL("./filter.processor.js", import.meta.url));
const node = new AudioWorkletNode(context, "filter", {
  processorOptions: { module },
});
```

- Un `fetch` n'existe pas dans un AudioWorklet : on compile dans la page, le module compilé passe par
  `processorOptions`, et le processeur l'instancie par `createAudioKernel`.
- Vite recopie le fichier du processeur SANS suivre ses imports : il tient en un seul fichier
  JavaScript, dépendances comprises.

## 3. Pièges

| Symptôme                          | Cause et geste                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------- |
| `wasm-blocked`                    | `wasm: true` absent de `use("@nodefony/media", …)`                                 |
| `processor-refused`               | fichier absent, erreur dans le processeur, ou `blob:` refusé sur une page statique |
| `insecure-context`                | AudioWorklet exige HTTPS ou `localhost`                                            |
| `kernel-incompatible`             | le .wasm ne suit pas le contrat des noyaux ; le message nomme l'écart              |
| `<audio>` ou `<video>` reste muet | `blobMedia: false`, ou `media-src` réécrit par l'application                       |
| Le contexte audio reste suspendu  | le créer, ou appeler `resume()`, dans un clic de l'utilisateur                     |

## 4. Fait quand

La page a été ouverte sur le **build de production**, console lue sans refus de CSP, dans Chrome,
Firefox **et** Safari. La réponse nomme les navigateurs qui n'ont pas été essayés.
