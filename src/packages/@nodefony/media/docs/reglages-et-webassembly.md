---
title: "Réglages et WebAssembly"
lang: fr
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

# Réglages et WebAssembly

> Écran noir sans message, ou calcul audio refusé par le navigateur : la cause est souvent une autorisation. Voici les réglages du module, et comment charger ton propre calcul.

📍 [Média](index.md) › Référence › **Réglages et WebAssembly**

## Lexique

| Terme                      | Sens                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------ |
| Politique de contenu (CSP) | La liste de ce que ta page a le droit de charger. Le serveur l'envoie, le navigateur l'applique. |
| Adresse `blob:`            | Une adresse fabriquée dans la page, qui désigne des données en mémoire.                          |
| WebAssembly                | Du code compilé (Rust, C) qui tourne dans le navigateur.                                         |
| AudioWorklet               | Un calcul audio à toi, dans le fil du son.                                                       |

## Quels sont les réglages ?

Tous ont une valeur par défaut. N'écris que ce que tu changes, dans `nodefony.config.ts` :

```js
use("@nodefony/media", { wasm: true, live: { maxLives: 4 } }),
```

| Clé                    | Défaut  | Ce qu'elle fait                                        |
| ---------------------- | ------- | ------------------------------------------------------ |
| `blobMedia`            | `true`  | Autorise les adresses `blob:` pour le son et la vidéo. |
| `wasm`                 | `false` | Autorise la page à compiler du WebAssembly.            |
| `live.maxLives`        | `8`     | Directs ouverts en même temps.                         |
| `live.graceMs`         | `20000` | Sans spectateur depuis ce délai, un direct s'arrête.   |
| `live.maxFailures`     | `4`     | Échecs de suite tolérés avant d'abandonner.            |
| `recordings.segmentMs` | `6000`  | Durée visée d'un morceau.                              |
| `recordings.keep`      | `4`     | Relectures gardées ouvertes.                           |

Les autres délais des directs sont décrits dans ton éditeur, sur chaque clé. Une clé mal écrite est refusée au démarrage.

Le lecteur HLS et une prise relue dans la page passent par une adresse `blob:`. Sans `blobMedia`, l'écran reste noir. Mets `false` seulement si ton application règle `media-src` elle-même.

## La vision de la lib : le calcul lourd reste une option

La lib n'embarque pas de WebAssembly : le navigateur fait déjà le son et l'image en code natif. Si tu as ton propre calcul, l'entrée `@nodefony/media/runtime` le charge et nomme la cause d'un refus.

```js
import { addProcessor, compileWasm } from "@nodefony/media/runtime";

const context = new AudioContext();
const module = await compileWasm(new URL("./filter.wasm", import.meta.url));
await addProcessor(context, new URL("./filter.processor.js", import.meta.url)); // une fois par contexte
const node = new AudioWorkletNode(context, "filter", {
  processorOptions: { module },
}); // AudioWorklet : pas de `fetch`
```

| Fonction            | Où           | Ce qu'elle fait                                        |
| ------------------- | ------------ | ------------------------------------------------------ |
| `compileWasm`       | page, Worker | Télécharge et compile.                                 |
| `addProcessor`      | page         | Enregistre un processeur, une seule fois par contexte. |
| `createAudioKernel` | AudioWorklet | Démarre ton calcul audio et vérifie son contrat.       |

| `reason` du refus     | Quoi faire                                                            |
| --------------------- | --------------------------------------------------------------------- |
| `insecure-context`    | Servir la page en HTTPS, ou sur `localhost`.                          |
| `unreachable`         | Vérifier l'adresse du fichier et `connect-src`.                       |
| `wasm-blocked`        | Mettre `wasm: true`.                                                  |
| `wasm-invalid`        | Le fichier reçu n'est pas du WebAssembly : souvent une page d'erreur. |
| `kernel-incompatible` | Le module ne suit pas le contrat des calculs audio.                   |
| `processor-refused`   | Ni le fichier du processeur ni son repli n'ont pu être chargés.       |

## Pièges

- **Laisser `wasm: true` sans s'en servir** : c'est une autorisation de plus pour rien.
- **Télécharger depuis un AudioWorklet** : il n'a pas de `fetch`. Compile dans la page, et passe le module par `processorOptions`.
- **Découper le processeur en plusieurs fichiers** : il doit tenir en un seul, car ses imports ne sont pas suivis.

## Pour aller plus loin

- ⬆️ **Retour** : [Accueil](index.md) · [La carte des entrées](api.md) · [Diagnostiquer](diagnostiquer.md)
- Les autorisations d'une page : [Content Security Policy](https://www.w3.org/TR/CSP3/).
- Le calcul audio à toi : [AudioWorklet](https://www.w3.org/TR/webaudio-1.1/#AudioWorklet).
