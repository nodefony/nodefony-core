---
title: "Premier son, première console"
navTitle: "Premier son"
lang: fr
module: "@nodefony/media"
topic: media-premier-son
audience: [developer]
tags: [media, audio, console]
tests: none
status: experimental
order: 90
updated: 2026-12-31
source: "web/console"
---

# Premier son, première console

> « J'ai branché mon micro et je n'entends rien. » Un navigateur ne joue aucun son avant un geste de l'utilisateur. Cette page va du clic au premier fader.

📍 [Média](index.md) › Son › **Premier son**

## Lexique

| Terme          | Sens                                                                              |
| -------------- | --------------------------------------------------------------------------------- |
| Geste          | Un clic ou un appui : le seul moment où le navigateur accepte de démarrer le son. |
| Tranche        | La voie d'une source dans la console, de son entrée à son fader.                  |
| Master         | Le bus où toutes les tranches se rejoignent : ce qui part.                        |
| Type de source | `voice`, `music` ou `broadcast` : il décide des réglages permis.                  |

## Qu'est-ce qu'une console ?

![La console entière : les tranches à gauche, le master image au milieu, les bus puis la tranche master à droite.](images/console-1600.webp "Une tranche par source, de gauche à droite ; le son finit dans le master, à droite.")

Une source entre dans une tranche, la tranche part au master, le master part aux haut-parleurs. La lib câble ce chemin pour toi : tu ajoutes des sources, tu règles des faders.

![Le fader d'une tranche et, à sa droite, le vumètre de sortie à deux barres.](images/strip-fader-n-800.webp "Le repère 0 est aux trois quarts de la course.")

1. Le fader : à 0 dB, le son passe tel qu'il est entré.
2. Le vumètre de sortie : ce qui sort après le fader.
3. Le niveau affiché, en dB.

Ce que tu dois voir et entendre : après le clic, tu parles, le vumètre bouge et ta voix sort.

## La vision de la lib : le geste, puis la console

```ts
import { composeMedia, createConsole } from "@nodefony/media/web";

const media = composeMedia(null); // un seul pour toute la page

export function openDesk(button: HTMLButtonElement, mic: MediaStream): void {
  button.addEventListener("click", async () => {
    const state = await media.audio.engine.session.unlock(); // dans le geste
    const graph = media.audio.engine.graph;
    if (state !== "running" || graph === null) return; // redemande un geste
    const desk = createConsole(graph);
    const voice = desk.addChannel("voice", { stream: mic, kind: "voice" });
    voice.fader(-6); // en dB, en rampe : jamais de clic
  });
}
```

Une source est un flux (`stream`), un élément de la page (`element`) ou un nœud audio (`node`). Son type (`kind`) est obligatoire.

## Pièges

- `unlock()` ne lève jamais d'erreur. Hors d'un geste, il rend un état qui n'est pas `"running"` : teste-le.
- Avant `unlock()`, `engine.graph` vaut `null` : la console se construit après.
- Une source `broadcast` est protégée : seuls son fader et son mute se règlent. Le reste lève `MediaPolicyError`.
- Aucun limiteur n'est posé d'office : un fader trop haut peut écrêter. Voir [Traiter le son](traiter-le-son.md).

## Pour aller plus loin

- ⬆️ **Retour au hub** : [Média](index.md)
- Ensuite : [Le trajet du signal](trajet-du-signal.md) · [Niveaux et vumètres](niveaux-et-vumetres.md)
- Norme : [Web Audio API 1.1](https://www.w3.org/TR/webaudio-1.1/).
