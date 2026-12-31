---
title: "Traiter le son"
lang: fr
module: "@nodefony/media"
topic: media-traiter-le-son
audience: [developer]
tags: [media, audio, égaliseur, compresseur, limiteur]
tests: none
status: experimental
order: 110
updated: 2026-12-31
source: "web/console"
---

# Traiter le son

> « La voix est sourde, et elle saute quand il parle fort. » Une tranche corrige le timbre ; un compresseur tient le niveau ; un limiteur protège la sortie.

📍 [Média](index.md) › Son › **Traiter le son**

## Lexique

| Terme       | Sens                                                                         |
| ----------- | ---------------------------------------------------------------------------- |
| Coupe-bas   | Un filtre qui retire le grave inutile : souffle, chocs, vent.                |
| Égaliseur   | Trois réglages de timbre : grave, médium, aigu.                              |
| Insert      | Un traitement posé sur le chemin du son : compresseur, limiteur, ou le tien. |
| Compresseur | Il baisse le son quand il dépasse un seuil.                                  |
| Limiteur    | Un plafond que le son ne dépasse pas.                                        |

## Qu'est-ce qu'on peut traiter ?

![Le haut d'une tranche : entrée, nom et type, crête d'entrée, gain, coupe-bas, mono, égaliseur et inserts.](images/strip-upper-n-800.webp "De l'entrée aux traitements, dans l'ordre où le son les traverse.")

1. L'entrée.
2. Le nom et le type de la source.
3. Les réglages permis à ce type.
4. La crête d'entrée.
5. Le gain, de −20 à +20 dB.
6. Le coupe-bas : 180 Hz, 12 dB par octave.
7. Le mono : gauche et droite additionnées.
8. La courbe de l'égaliseur ; la touche EQ le met en service.
9. Les inserts.

Le type de la source décide de ce qui est permis :

| Type        | Permis                                                                |
| ----------- | --------------------------------------------------------------------- |
| `voice`     | Tout, plus le placement dans l'espace.                                |
| `music`     | Tout, plus la baisse automatique sous une voix (duck).                |
| `broadcast` | Le fader et le mute seulement : un programme reçu ne se retouche pas. |

![La fenêtre de l'égaliseur d'une tranche : la courbe de réponse et ses trois bandes.](images/eq-n-1600.webp "La courbe montre ce que l'oreille va entendre. Ici : grave −6 dB, médium +4 dB à 2 kHz, aigu +2 dB.")

1. Le grave (G), en plateau, à 121 Hz.
2. Le médium (M), en cloche, réglable de 100 Hz à 8 kHz.
3. L'aigu (A), en plateau, à 8,9 kHz.

Chaque bande va de −15 à +15 dB.

![La fenêtre des inserts d'une tranche, avec un compresseur en service.](images/inserts-1600.webp "Les traitements se rangent dans l'ordre où le son les traverse.")

Ce que tu dois entendre : chaque réglage arrive en glissant, sans clic ; tout éteint, le son sort tel qu'il est entré.

## La vision de la lib : des réglages, puis des inserts

```ts
import { loadDynamics, type IConsole } from "@nodefony/media/web";

export async function treatVoice(desk: IConsole): Promise<void> {
  const voice = desk.channel("voice");
  voice?.lowCut(true);
  voice?.eq({ midDb: 4, midHz: 2000 });
  const { COMPRESSOR, LIMITER } = await loadDynamics(); // chargé à la demande
  await desk.inserts("voice").add("comp", COMPRESSOR, {
    settings: { thresholdDb: -24, ratio: 4 },
  });
  await desk.inserts("master").add("lim", LIMITER); // plafond : −1 dBTP
}
```

## Pièges

- Sans limiteur, rien ne borne la sortie. Pose-le en dernier, sur le master : un fader placé après lui peut repasser le plafond.
- Le limiteur retarde le son de 5,2 ms à 48 kHz. La lib fait attendre les autres chemins : tu n'as rien à faire.
- Le compresseur ne rattrape pas le niveau tout seul : son gain de sortie se règle à la main.
- Sur une source `broadcast`, tout traitement lève `MediaPolicyError`. Demande `allows()` avant d'offrir un bouton.
- Au casque en binaural, le plafond du limiteur du master ne borne pas ce qu'entendent les oreilles : le décodeur vient après.

## Pour aller plus loin

- ⬆️ **Retour au hub** : [Média](index.md)
- Ensuite : [Niveaux et vumètres](niveaux-et-vumetres.md) · [Le trajet du signal](trajet-du-signal.md)
- Plafond du limiteur : [UER R 128](https://tech.ebu.ch/docs/r/r128.pdf) · crête vraie : [UIT-R BS.1770](https://www.itu.int/rec/R-REC-BS.1770/en).
