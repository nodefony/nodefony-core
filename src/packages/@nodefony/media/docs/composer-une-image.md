---
title: "Composer une image"
lang: fr
module: "@nodefony/media"
topic: media-composer-une-image
audience: [developer]
tags: [media, image, composition, incrustation]
tests: none
status: experimental
order: 190
updated: 2026-12-31
source: "switcher/layouts"
---

# Composer une image

> « Je veux mes deux invités côte à côte, et la caméra large en petit dans un coin. » Une composition pose plusieurs sources dans la même image.

📍 [Média](index.md) › Image › **Composer une image**

## Lexique

| Terme        | Sens                                                        |
| ------------ | ----------------------------------------------------------- |
| Composition  | Une image faite de plusieurs sources, chacune dans sa case. |
| Calque       | Une source et sa place dans l'image.                        |
| Incrustation | Une petite image posée dans un coin de l'antenne.           |
| Zone sûre    | La marge à garder au bord de l'image : 3,5 % ici.           |

## Qu'est-ce qu'une composition ?

La lib calcule quatre dispositions. Le numéro d'une case est le rang de la source dans la liste que tu donnes.

![Quatre cadres 16:9 : deux images côte à côte ; quatre en grille 2 × 2 ; une grande à gauche et deux petites en colonne ; une image plein cadre et une petite dans le coin en bas à droite.](images/compose-layouts.light.svg "Les cases sont celles que la lib calcule, dessinées telles quelles.")

| Disposition | Ce qu'elle donne                                |
| ----------- | ----------------------------------------------- |
| `side`      | Les sources côte à côte.                        |
| `grid`      | Une grille. Une case sans source reste noire.   |
| `main`      | Une grande image, les autres en colonne.        |
| `corner`    | Une image plein cadre, une petite dans un coin. |

Une composition est une source comme une autre : tu la mets en PRÊT, puis à l'antenne par une coupe ou une transition.

Ce que tu dois voir : la composition entre d'un seul bloc, avec la transition choisie. Les cases ne s'allument pas une à une.

## La vision de la lib : une liste de calques

```ts
import { layoutLayers } from "@nodefony/media/switcher";
import type { IMixer } from "@nodefony/media/web/mixer";

export function showFour(mixer: IMixer): boolean {
  const layers = layoutLayers("grid", [
    "camera-1",
    "camera-2",
    "camera-3",
    null,
  ]);
  const refusal = mixer.compose("four", layers); // null : acceptée
  if (refusal !== null) return false; // la raison du refus, en un mot
  mixer.setPreview("four");
  mixer.auto();
  return true;
}
```

Un calque porte sa source, sa place (`rect`, en parts de l'image, de 0 à 1, origine en haut à gauche) et son opacité. `fit: "contain"` montre la source entière ; `"cover"` remplit la case et coupe ce qui dépasse.

Pour une incrustation, `cornerLayer(source, "br", 0.3)` rend le calque d'un coin ; tu le passes à `mixer.setLayers`.

## Pièges

- Composer sous un nom déjà pris remplace la composition tout de suite, même à l'antenne.
- Une composition ne peut pas contenir une autre composition : elle est refusée.
- Le son qui suit l'image est celui de la première case remplie.
- Une liste a 17 calques au plus : une grille de 4 × 4 et son fond.

## Pour aller plus loin

- ⬆️ **Retour** : [Accueil](index.md) · [La régie image](regie-image.md) · [Les sources](sources.md)
- La zone sûre : [UER R 95](https://tech.ebu.ch/docs/r/r095.pdf).
