---
title: "Changer d'image"
lang: fr
module: "@nodefony/media"
topic: media-changer-d-image
audience: [developer]
tags: [media, image, mode d'emploi, transition]
tests: none
status: experimental
order: 60
updated: 2026-12-31
source: "web/mixer"
---

# Changer d'image

> Tu as deux caméras. Tu veux passer de l'une à l'autre proprement, d'un coup ou en fondu.

📍 [Média](index.md) › Mode d'emploi › **Changer d'image**

> [!NOTE]
> Les captures montrent la console de démonstration. Elle n'est pas encore livrée avec une application : vois [Installer et ouvrir](installer-et-ouvrir.md).

## Lexique

| Terme   | Sens                                                    |
| ------- | ------------------------------------------------------- |
| ANTENNE | L'image qui sort. Son cadre est rouge.                  |
| PRÊT    | La prochaine image. Son cadre est vert.                 |
| CUT     | Passer à l'image prête, d'un coup.                      |
| AUTO    | Y passer par la transition choisie, à la durée choisie. |

## Qu'est-ce que tu fais, dans l'ordre ?

1. Sur la tranche de la source voulue, appuie sur PRÊT. Elle apparaît dans l'écran du haut.
2. Regarde-la : c'est le moment de vérifier le cadre.
3. Appuie sur CUT (touche Espace) pour couper, ou sur AUTO (touche Entrée) pour une transition.

Tu peux aussi tirer le levier. L'image change à ta vitesse.

![L'écran ANTENNE et, à sa droite, le levier au départ.](images/tbar-1-1600.webp "Levier au départ : Caméra 1 est seule à l'antenne.")

![L'écran ANTENNE et, à sa droite, le levier au tiers de sa course.](images/tbar-2-1600.webp "Au tiers : Caméra 2 commence à paraître.")

![L'écran ANTENNE et, à sa droite, le levier aux deux tiers de sa course.](images/tbar-3-1600.webp "Aux deux tiers : Caméra 2 domine.")

![L'écran ANTENNE et, à sa droite, le levier au bout.](images/tbar-4-1600.webp "Au bout : Caméra 2 est seule à l'antenne.")

Ce que tu dois voir : les témoins s'allument le long du levier à mesure qu'il avance. Au bout, les deux écrans échangent leurs images : Caméra 1 est maintenant en PRÊT.

Trois transitions se choisissent au-dessus de CUT.

| Bouton | Ce que tu vois à mi-course                                                                          |
| ------ | --------------------------------------------------------------------------------------------------- |
| MIX    | Les deux images mélangées.                                                                          |
| NOIR   | Du noir : la première s'est éteinte, la seconde n'est pas encore montée.                            |
| VOLET  | La nouvelle image à gauche, l'ancienne à droite : un bord traverse l'écran et découvre la nouvelle. |

![L'écran ANTENNE au milieu d'une transition NOIR : l'écran est noir, entre les deux images.](images/transition-dip-1600.webp "NOIR, à mi-course.")

![L'écran ANTENNE au milieu d'une transition VOLET : la nouvelle image occupe la moitié gauche, l'ancienne la moitié droite.](images/transition-wipe-1600.webp "VOLET, à mi-course : le bord est au milieu de l'écran.")

La durée se lit en secondes et images, à 25 images par seconde : 0:12 est une demi-seconde, 1:00 une seconde, 2:00 deux secondes.

## Pièges

- Le levier reste au bout de sa course. La fois suivante, tu le tires dans l'autre sens : c'est normal.
- Si tu ramènes le levier à son départ, la transition est abandonnée.
- Une tranche marquée « AFV · suit l'image » ne s'entend que quand son image est à l'antenne.
- FONDU AU NOIR éteint l'antenne entière. Un second appui la rallume.

## Pour aller plus loin

- ⬆️ **Retour** : [Accueil](index.md) · [Brancher une source](brancher-une-source.md) · [Enregistrer](enregistrer.md)
- En code : [La régie image](regie-image.md).
