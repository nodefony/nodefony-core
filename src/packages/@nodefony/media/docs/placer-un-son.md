---
title: "Placer un son"
lang: fr
module: "@nodefony/media"
topic: media-placer-un-son
audience: [developer]
tags: [media, audio, mode d'emploi, placement, binaural]
tests: none
status: experimental
order: 50
updated: 2026-12-31
source: "web/spatial/ui"
---

# Placer un son

> Trois personnes parlent en même temps et tu ne comprends plus personne. Donne à chacune sa place : à gauche, à droite, devant.

📍 [Média](index.md) › Mode d'emploi › **Placer un son**

> [!NOTE]
> Les captures montrent la console de démonstration. Elle n'est pas encore livrée avec une application : vois [Installer et ouvrir](installer-et-ouvrir.md).

## Lexique

| Terme    | Sens                                                                          |
| -------- | ----------------------------------------------------------------------------- |
| Écoute   | Ce que tu as aux oreilles : stéréo, casque en binaural, enceintes 5.1 ou 7.1. |
| Azimut   | L'angle autour de toi : 0° devant, 90° à droite.                              |
| Palet    | Le rond d'une tranche sur le plan.                                            |
| Binaural | Un rendu au casque qui place les voix tout autour de la tête.                 |

## Qu'est-ce que tu fais, dans l'ordre ?

1. Choisis ton écoute avec le bouton « Écoute » : Stéréo, Binaural, 5.1 ou 7.1.
2. Sur la tranche, clique le petit rond de placement. La fenêtre s'ouvre.
3. Glisse le palet là où tu veux entendre la source.

![La fenêtre de placement : une tête vue de dessus, et les sources posées autour d'elle.](images/placement-1600.webp "La voix est à 40° à droite, à 1 m ; les autres tranches sont devant.")

Tu es la tête au centre, vue de dessus, le nez vers « DEVANT ». Les deux cercles sont à 1 m et 2 m. Deux anneaux à la couleur d'un palet disent que sa source joue en ce moment.

| Réglage            | Ce qu'il fait                                                |
| ------------------ | ------------------------------------------------------------ |
| Azimut             | Tourne la source autour de toi.                              |
| Distance           | L'éloigne : elle baisse.                                     |
| Hauteur            | La monte ou la descend, de −45° à +90°. Au casque seulement. |
| Ligne, Arc, Cercle | Range toutes les tranches d'un geste.                        |

Au clavier : les flèches gauche et droite tournent de 5° (1° avec Maj), haut et bas règlent la distance.

Ce que tu dois entendre : au casque, en binaural, la voix vient de l'avant droit. Deux voix écartées se comprennent mieux que deux voix au même endroit.

## La vision de la lib : l'écoute est déclarée

La console ne devine jamais si tu as un casque ou des enceintes : tu le dis. Le même placement est alors rendu pour ce que tu as.

| Écoute   | Ce que devient une voix placée                                  |
| -------- | --------------------------------------------------------------- |
| Stéréo   | Elle glisse entre la gauche et la droite.                       |
| Binaural | Elle fait le tour complet de la tête, avec distance et hauteur. |
| 5.1, 7.1 | Elle glisse entre les deux enceintes qui l'encadrent.           |

## Pièges

- Le binaural est fait pour le casque : sur des enceintes, les places ne tiennent pas.
- Une musique stéréo reste en balance gauche-droite, même en binaural.
- Un programme déjà mixé ne se place pas.
- En solo, une tranche placée s'écoute au centre.

## Pour aller plus loin

- ⬆️ **Retour** : [Accueil](index.md) · [Solo et duck](solo-et-duck.md) · [Changer d'image](changer-d-image.md)
- Comprendre : [Le binaural, par le dessin](binaural.md) · [Stéréo, multicanal, casque](stereo-multicanal-casque.md).
