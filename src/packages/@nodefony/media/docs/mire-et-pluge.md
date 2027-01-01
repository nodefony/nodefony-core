---
title: "Mire et PLUGE"
lang: fr
module: "@nodefony/media"
topic: media-mire-et-pluge
audience: [developer]
tags: [media, image, mire, PLUGE]
tests: none
status: experimental
order: 200
updated: 2026-12-31
source: "generate"
---

# Mire et PLUGE

> « L'image est-elle trop sombre, ou est-ce mon écran ? » Avant de juger une image, il faut un signal dont tu connais chaque valeur. La lib en calcule deux : la mire de barres et le PLUGE.

📍 [Média](index.md) › Image › **Mire et PLUGE**

## Lexique

| Terme          | Sens                                                                  |
| -------------- | --------------------------------------------------------------------- |
| Mire de barres | Une image fixe de couleurs connues, pour vérifier une chaîne d'image. |
| PLUGE          | Une image presque noire, pour régler la luminosité d'un écran.        |
| 75 %           | Des barres aux trois quarts du niveau maximal.                        |
| BT.709         | La norme des couleurs de la haute définition.                         |

## Qu'est-ce qu'une mire ?

Une mire est une image dont chaque zone a une valeur écrite dans une norme. Si elle sort changée, la faute est dans la chaîne, pas dans la source.

![La mire de barres SMPTE RP 219-1 calculée par la lib : sept barres de couleur entre deux bords gris, puis trois rangées de contrôle.](images/bars-n-1600.webp "La mire est calculée, pas lue dans un fichier : chaque valeur est celle de la norme.")

1. Sept barres à 75 % : blanc, jaune, cyan, vert, magenta, rouge, bleu.
2. Les bords : gris à 40 %.
3. Cyan à 100 %, blanc à 75 %, bleu à 100 %.
4. Jaune à 100 %, une rampe du noir au blanc, rouge à 100 %.
5. Un blanc à 100 %.
6. Le PLUGE de la mire : −2 %, 0, +2 %, 0, +4 %.

![Deux courbes de luminance le long de la mire : à travers les barres, des marches qui descendent de 75 % à 5 % entre deux paliers à 40 % ; à travers la rangée du bas, un palier à 100 % puis les petites marches du PLUGE autour de 0.](images/bars-profile-fr.light.svg "La luminance des barres descend de gauche à droite : c'est l'ordre de la norme.")

Ce que tu dois voir : des marches nettes, qui descendent. Une marche arrondie ou un ordre changé dit que la chaîne a touché à l'image.

Le PLUGE sert à régler l'écran, pas la chaîne.

![Le PLUGE calculé par la lib : un fond noir, un carré blanc au centre, et des plages presque invisibles à gauche et à droite.](images/pluge-1600.webp "Sur un écran bien réglé, tu vois le carré blanc et, à peine, les plages un peu plus claires que le noir.")

Monte la luminosité de l'écran jusqu'à voir la bande plus claire que le noir, puis baisse-la jusqu'à ce que la bande plus sombre que le noir disparaisse.

![Le même PLUGE, éclairci seize fois pour la documentation : les bandes fines à gauche et les deux plages à droite deviennent visibles.](images/pluge-lifted-1600.webp "Image éclaircie pour cette page : ce n'est pas ce que montre un écran.")

## La vision de la lib : des valeurs calculées

`colorBars` rend des plans Y, Cb, Cr aux valeurs de la norme, en BT.709. Sans option, c'est la mire SMPTE RP 219-1 ; `pattern: "ebu"` donne la mire UER 100/0/75/0. `pluge` rend le signal de l'UIT-R BT.814.

```ts
import { colorBars } from "@nodefony/media/generate";

const bars = colorBars({ width: 1920, height: 1080 }); // SMPTE RP 219-1
if (bars.format === "I420") {
  const frame = new VideoFrame(bars.data, {
    format: bars.format,
    codedWidth: bars.width,
    codedHeight: bars.height,
    layout: [...bars.layout],
    colorSpace: bars.colorSpace,
    timestamp: 0,
  });
  frame.close(); // une image se ferme toujours
}
```

Dans la régie image, `colorBarsSource()` et `plugeSource()` de `@nodefony/media/web/mixer` en font deux sources prêtes à ajouter.

## Pièges

- La mire n'est exacte que seule à l'antenne. Dans une transition ou une composition, ses valeurs sont mélangées.
- Une capture d'écran ou un fichier compressé d'une mire n'est plus une référence.
- Règle l'écran dans la lumière où il servira : le réglage change avec l'éclairage de la pièce.
- Les captures de cette page sont des images WebP : elles montrent la forme de la mire, pas ses valeurs.

## Pour aller plus loin

- ⬆️ **Retour** : [Accueil](index.md) · [La régie image](regie-image.md) · [Formats et normes](formats-et-normes.md)
- La mire HD : [SMPTE RP 219-1](https://pub.smpte.org/doc/rp219-1/).
- La mire UER : [UIT-R BT.471](https://www.itu.int/rec/R-REC-BT.471/en).
- Le PLUGE : [UIT-R BT.814](https://www.itu.int/rec/R-REC-BT.814/en).
- Les couleurs de la haute définition : [UIT-R BT.709](https://www.itu.int/rec/R-REC-BT.709/en).
