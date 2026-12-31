---
title: "Stéréo, multicanal, casque"
lang: fr
module: "@nodefony/media"
topic: media-stereo-multicanal-casque
audience: [developer]
tags: [media, audio, stéréo, 5.1, 7.1, casque]
tests: none
status: experimental
order: 140
updated: 2026-12-31
source: "web/spatial"
---

# Stéréo, multicanal, casque

> « La salle a six enceintes, moi j'ai un casque. » La console a un mode d'écoute : stéréo, enceintes 5.1 ou 7.1, ou casque. Tu le déclares ; la lib ne le devine jamais.

📍 [Média](index.md) › Son › **Stéréo, multicanal, casque**

## Lexique

| Terme         | Sens                                                             |
| ------------- | ---------------------------------------------------------------- |
| Mode d'écoute | Ce sur quoi le master sort : `stereo`, `speakers` ou `binaural`. |
| Disposition   | La liste des enceintes et leur ordre : 5.1, 7.1.                 |
| LFE           | Le canal de grave du 5.1 et du 7.1.                              |
| Placer        | Donner à une tranche une direction autour de l'auditeur.         |
| Descente      | Ramener un son multicanal à deux canaux.                         |

## Qu'est-ce qu'un mode d'écoute ?

![La fenêtre de placement : une tête vue de dessus, et les sources posées autour d'elle.](images/placement-1600.webp "Chaque palet est une tranche : sa place autour de la tête est celle où l'on entend le son.")

Tu places une tranche une fois, par son angle : 0° devant, positif à droite. Le mode d'écoute décide comment cette place est rendue.

| Mode                   | Ce que la lib fait d'une voix placée                                         |
| ---------------------- | ---------------------------------------------------------------------------- |
| `stereo`               | Une balance entre gauche et droite.                                          |
| `speakers`, 5.1 ou 7.1 | Elle la répartit entre les deux enceintes voisines.                          |
| `binaural`             | Elle la rend autour de la tête, au casque : voir [Le binaural](binaural.md). |

L'ordre des canaux est fixe : 5.1 = L, R, C, LFE, SL, SR ; 7.1 = L, R, C, LFE, BL, BR, SL, SR.

Ce que tu dois entendre : au changement de mode, un creux de 80 ms, sans clic ; les places sont gardées.

## La vision de la lib : un mode déclaré

```ts
import { createConsole, type IAudioGraph } from "@nodefony/media/web";
import { consolePlacement } from "@nodefony/media/web/spatial";

export async function listenAround(
  graph: IAudioGraph,
  mic: MediaStream,
): Promise<void> {
  const desk = createConsole(graph, { spatial: consolePlacement });
  const voice = desk.addChannel("voice", { stream: mic, kind: "voice" });
  voice.place({ azimuth: 30 }); // 30° à droite, dans tous les modes
  desk.listen({ mode: "speakers", layout: "5.1" }); // lève si la carte n'a pas 6 sorties
  const { KU100 } = await import("@nodefony/media/web/spatial/ku100");
  desk.listen({ mode: "binaural" }, { decoder: KU100 }); // au casque
}
```

## Pièges

- Sans `spatial: consolePlacement`, la console est stéréo : `place` et `listen` vers un autre mode sont refusés.
- Si la carte son n'a pas assez de sorties, `listen` lève `SpatialError` (`channels`) et rien ne change : aucun repli silencieux.
- Une source 5.1 ou 7.1 déclare sa disposition (`layout`) : la lib ne la déduit pas du nombre de canaux.
- Une musique se place sur des enceintes ; au casque elle reste en balance. Une source `broadcast` ne se place jamais.
- Le canal LFE n'est pas rendu en stéréo ni au casque.
- Un enregistrement ou une sortie en flux ordinaire (mono, stéréo) reçoit le mix stéréo, quel que soit le mode d'écoute. Deux sorties suivent le mode : la sortie `format: "binaural"` (le casque de la régie pendant que la salle reste en enceintes) et un retour 5.1 ou 7.1 sur la carte son.
- Le binaural est fait pour un casque : sur des enceintes, le son est coloré.

## Pour aller plus loin

- ⬆️ **Retour au hub** : [Média](index.md)
- Ensuite : [Le binaural, par le dessin](binaural.md) · [Écoutes et sorties](ecoutes-et-sorties.md)
- Dispositions et descente en stéréo : [UIT-R BS.775](https://www.itu.int/rec/R-REC-BS.775/en).
