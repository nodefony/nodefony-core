---
title: "Caler une enceinte de rappel"
navTitle: "Enceinte de rappel"
lang: fr
module: "@nodefony/media"
topic: media-enceinte-de-rappel
audience: [developer]
tags: [media, audio, console, retard]
tests: none
status: experimental
order: 130
updated: 2026-12-31
source: "web/console"
---

# Caler une enceinte de rappel

> « Au fond de la salle, j'entends deux fois. » L'enceinte de rappel joue avant que le son de la scène arrive : il faut la retarder. La console de la lib le fait, sortie par sortie.

📍 [Média](index.md) › Son › **Enceinte de rappel**

## Lexique

| Terme              | Sens                                                            |
| ------------------ | --------------------------------------------------------------- |
| Enceinte de rappel | Une enceinte placée loin de la scène, pour le fond de la salle. |
| Retard             | Le temps dont on fait attendre une sortie, en millisecondes.    |
| Sortie             | Une destination de la console, avec son fader et son retard.    |
| Front d'onde       | La surface que le son atteint au même instant.                  |

## Qu'est-ce qu'un rappel à caler ?

![Vue de dessus : une enceinte principale, une enceinte de rappel 40 m plus loin, un auditeur 12 m après.](images/delay-distances.light.svg "Le signal arrive au rappel tout de suite, par le câble ; le son de la scène met du temps à parcourir les 40 m.")

1. L'enceinte principale, à la scène.
2. L'enceinte de rappel, 40 m plus loin.
3. L'auditeur : sans retard, il entend le rappel avant la scène.

Le retard à donner au rappel est la distance entre les deux enceintes, divisée par la vitesse du son. Celle-ci dépend de la température.

| Température      | 0 °C      | 20 °C     | 35 °C     |
| ---------------- | --------- | --------- | --------- |
| Vitesse du son   | 331,3 m/s | 343,2 m/s | 351,9 m/s |
| Retard pour 40 m | 120,7 ms  | 116,5 ms  | 113,7 ms  |

## La vision de la lib : un retard par sortie

Chaque sortie de la console porte son retard, de 0 à 1 000 ms (343 m à 20 °C), et son fader. Le retard se change en cours de jeu.

```ts
import type { IConsole } from "@nodefony/media/web";

export function delayFill(desk: IConsole, celsius: number): void {
  // Vitesse du son dans l'air sec, en m/s.
  const speed = 331.3 * Math.sqrt(1 + celsius / 273.15);
  const delayMs = (40 / speed) * 1000; // 116,5 ms à 20 °C
  const fill = desk.addOutput("fill", {
    source: "master",
    destination: { kind: "stream" },
    delayMs,
  });
  fill.fader(-3); // son niveau, en dB
  fill.delay(delayMs); // plus tard, si la température change
}
```

## Pièges

- La température : entre 0 °C et 35 °C, le même rappel bouge de 7 ms.
- Une sortie en flux est jouée par un autre appareil, qui ajoute son propre retard. La lib le dit (`aligned` vaut `false`) : mesure ce retard sur place et retranche-le.
- Le calcul aligne les arrivées ; le réglage fin se fait à la mesure et à l'oreille.

## Quel niveau pour le rappel ?

Une enceinte seule perd 6 dB quand la distance double. Une ligne d'enceintes en perd environ 3 jusqu'à une certaine distance : le niveau du rappel se règle donc selon ce qui joue devant.

![Vue de côté du champ sonore : en haut une enceinte seule, aux fronts d'onde circulaires, dont le niveau baisse vite ; en bas une ligne de 16 enceintes haute de 6 m, aux fronts presque droits, dont le niveau tient jusqu'à 13 m.](images/delay-field.light.svg "Champ calculé à 250 Hz, à l'échelle ; le fond donne le niveau. Un front qui s'arrête net entre dans un creux d'interférence : le niveau y est trop bas pour que le front soit tracé.")

1. Une enceinte seule : le son s'étale en largeur et en hauteur.
2. Une ligne de 16 enceintes, haute de 6 m : devant elle, le son ne s'étale qu'en largeur.
3. Vers 13 m ici, les fronts se courbent : la ligne se comporte peu à peu comme une enceinte seule.

Source : Urban, Heil, Bauman, [« Wavefront Sculpture Technology », JAES, 2003](https://www.l-acoustics.com/wp-content/uploads/2026/04/Wavefront_Sculpture_Technology_jaes.pdf).

## Pour aller plus loin

- ⬆️ **Retour au hub** : [Média](index.md)
- Ensuite : [Le binaural, par le dessin](binaural.md)
