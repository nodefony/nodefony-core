---
title: "La tête artificielle du décodeur"
navTitle: "Tête artificielle"
lang: fr
module: "@nodefony/media"
topic: media-tete-artificielle
audience: [developer]
tags: [media, audio, binaural, décodeur]
tests: none
status: experimental
order: 160
updated: 2026-12-31
source: "web/spatial"
---

# La tête artificielle du décodeur

> Le rendu au casque de la lib vient des mesures d'une tête artificielle. Cette page dit ce que la lib en garde, et comment mettre une autre tête.

📍 [Média](index.md) › Son › **Tête artificielle**

## Lexique

| Terme             | Sens                                                                                           |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| Tête artificielle | Une tête factice dont chaque oreille est un micro.                                             |
| Réponse           | Ce qu'un micro reçoit quand le haut-parleur émet un clic très bref.                            |
| AmbiX             | Le format des 16 canaux de la scène : ordre ACN, normalisation SN3D.                           |
| MagLS             | Une méthode de calcul du décodeur qui, dans l'aigu, ajuste le niveau et laisse la phase libre. |

## Qu'est-ce qu'une tête artificielle ?

Deux micros écartés de la largeur d'une tête ne suffisent pas : ce qui dit d'où vient un son, c'est ce que la tête et les pavillons lui font avant qu'il entre dans l'oreille. Une tête artificielle a la forme d'une tête, deux pavillons, et un micro dans chaque oreille.

![La tête artificielle de face, de profil et en coupe : un micro derrière chaque pavillon, au bout d'un court conduit.](images/binaural-dummy-head-fr.light.svg "À l'échelle des dimensions hors tout : 180 × 280 × 220 mm. L'intérieur est un schéma de principe.")

1. Le pavillon, moulé comme une oreille humaine. Il y en a deux.
2. Le conduit, derrière le pavillon.
3. Le micro : une capsule omnidirectionnelle, une par oreille.
4. Le socle.
5. Un filetage de pied de micro.

La mesure elle-même est le [dessin 4 du binaural](binaural.md) : un arc de haut-parleurs à 1,2 m, la tête qui tourne, une paire de réponses par direction.

## Le modèle : 16 filtres par oreille

![Les deux réponses du décodeur pour une source devant : elles se superposent presque.](images/binaural-impulse-0-fr.light.svg "Les réponses du décodeur de la lib, source devant : les deux oreilles reçoivent presque la même chose, au même instant.")

La lib n'embarque aucune réponse mesurée. Elle en garde un résumé : un filtre par canal de la scène et par oreille.

|            |                                                                                         |
| ---------- | --------------------------------------------------------------------------------------- |
| Forme      | 16 filtres par oreille, de 256 points à 48 kHz (5,3 ms).                                |
| Calcul     | Moindres carrés sur toutes les directions mesurées ; au-dessus de 2 kHz, méthode MagLS. |
| Chargement | À la demande, au premier passage au casque.                                             |

Les filtres sont des données : la lib accepte tout jeu de la même forme, une autre tête ou des mesures faites sur l'auditeur.

```ts
interface IBinauralFilters {
  readonly order: 1 | 2 | 3; // (order + 1)² filtres par oreille
  readonly sampleRate: number; // en Hz
  readonly left: readonly Float32Array[]; // un filtre par canal, ordre ACN
  readonly right: readonly Float32Array[]; // idem, tous de même longueur
}
```

```ts
import type { IConsole } from "@nodefony/media/web";
import type { IBinauralFilters } from "@nodefony/media/web/spatial";

export function listenWithOwnHead(
  desk: IConsole,
  filters: IBinauralFilters,
): void {
  desk.listen({ mode: "binaural" }, { decoder: filters });
}
```

## Pièges

- Ce n'est pas ta tête : tu peux confondre devant et derrière, ou entendre un son plus haut qu'il n'est placé.
- Seize canaux lissent : les creux de l'aigu sont moins profonds que sur la tête mesurée.
- Les canaux sont au format AmbiX. Un décodeur d'ordre 1 ou 2 ne lit que les premiers canaux.
- Si la fréquence des filtres n'est pas celle de la sortie audio, la lib les rééchantillonne. Un jeu mal formé est refusé par une erreur `SpatialError`.

## Pour aller plus loin

- ⬆️ **Retour au hub** : [Média](index.md)
- Ensuite : [Le binaural, par le dessin](binaural.md)
- Mesures : jeu SADIE II, version 2-2, AudioLab, University of York, licence Apache 2.0 : [doi:10.5281/zenodo.12092466](https://doi.org/10.5281/zenodo.12092466).
- Format des canaux : Nachbar, Zotter, Deleflie, Sontacchi, [« ambiX – A Suggested Ambisonics Format », Ambisonics Symposium 2011](https://ambisonics-symposium.org/proceedings-of-the-ambisonics-symposium-2011/ambix-a-suggested-ambisonics-format/view).
- KU 100 est un produit Neumann : [fiche du KU 100](https://www.neumann.com/en/products/microphones/ku-100/).
