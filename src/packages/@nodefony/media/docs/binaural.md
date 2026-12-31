---
title: "Le binaural, par le dessin"
navTitle: "Binaural"
lang: fr
module: "@nodefony/media"
topic: media-binaural
audience: [developer]
tags: [media, audio, binaural, casque]
tests: none
status: experimental
order: 150
updated: 2026-12-31
source: "web/spatial"
---

# Le binaural, par le dessin

> Comment un casque ordinaire fait entendre un son devant, derrière ou sur le côté, en neuf dessins.
> Pour qui écoute ou mixe au casque ; presque pas de code.

📍 [Média](index.md) › Son › **Binaural**

## Lexique

| Terme               | Sens                                                                            |
| ------------------- | ------------------------------------------------------------------------------- |
| Binaural            | Un signal par oreille, tel que chaque oreille le recevrait d'une source réelle. |
| Azimut              | L'angle de la source vu de dessus : 0° devant, positif à droite.                |
| Pavillon            | La partie visible de l'oreille.                                                 |
| Ambisonie d'ordre 3 | Une scène sonore décrite par 16 canaux, quelle que soit la sortie.              |
| Décodeur            | Les filtres qui font de ces 16 canaux deux signaux, gauche et droite.           |
| G, D                | Oreille gauche (tirets, hachures), oreille droite (trait plein).                |

## Qu'est-ce que le binaural ?

Ton cerveau situe un son avec trois indices : il arrive plus tôt à une oreille, il y est plus fort, et le pavillon le colore selon sa direction. Le binaural fabrique ces trois indices pour chaque oreille du casque.

### 1. Deux oreilles : un retard et un niveau

![Une source à droite d'une tête vue de dessus : le son atteint l'oreille droite en ligne droite et contourne le crâne vers la gauche.](images/binaural-two-ears-fr.light.svg "À l'échelle : un carreau pour 5 cm, un front d'onde tous les 5 cm.")

1. La source, à droite, à 30 cm du centre de la tête.
2. L'oreille droite (D) : le son y arrive en ligne droite.
3. L'oreille gauche (G), dans l'ombre de la tête : le son contourne le crâne, 26 cm de plus, soit 0,76 ms.

![Les deux réponses du décodeur pour une source à droite : celle de l'oreille droite est grande, celle de la gauche petite et en retard de 0,77 ms.](images/binaural-impulse-90-fr.light.svg "Les réponses du décodeur de la lib, source à 90°. En haut, la réponse entière ; en bas, sa part grave, où se lit le retard.")

Le décodeur de la lib rend bien cet écart : à 90°, la gauche arrive 0,77 ms plus tard et 14 dB plus bas (5 dB dans le grave, 20 dB dans l'aigu).

### 2. Le pavillon colore selon la direction

![Une tête de profil et trois sources à la même distance de l'oreille : devant, au-dessus, derrière.](images/binaural-pinna.light.svg "Trois places à égale distance des deux oreilles : seul l'angle d'arrivée sur le pavillon change.")

1. La source est devant.
2. La source est au-dessus.
3. La source est derrière.

Ni retard ni écart de niveau ne distingue ces trois places. Seule la couleur de l'aigu le fait.

![Courbes du niveau reçu par l'oreille droite de 250 Hz à 16 kHz, source devant, au-dessus et derrière : elles se séparent au-dessus de 1 kHz.](images/binaural-pinna-response-fr.light.svg "Calculé avec le décodeur de la lib. Zéro : le niveau moyen de 250 Hz à 1 kHz, source devant.")

À 8 kHz : −6,4 dB devant, +3,6 dB au-dessus. À 16 kHz : −14,7 dB derrière.

### 3. Au casque : dans la tête, ou autour

![Deux têtes au casque : à gauche les sons sont dans la tête, entre les oreilles ; à droite ils sont autour de la tête.](images/binaural-inside-or-around-fr.light.svg "La même tête, le même casque ; seule la place des sons change.")

1. Stéréo ordinaire : les sons restent dans la tête, sur une ligne entre les oreilles.
2. Binaural : chaque oreille reçoit ce qu'elle recevrait d'une source réelle ; les sons sont dehors, tout autour.

### 4. D'où viennent les filtres

![Une tête artificielle sur un pied tournant, au centre d'un arc de haut-parleurs placés à 1,2 m, vue de côté.](images/binaural-measurement-fr.light.svg "À l'échelle : la tête fait 22 cm, l'arc 1,2 m de rayon ; douze hauteurs sont dessinées, de −75° à 90°.")

1. La tête artificielle, au centre de l'arc, un micro dans chaque oreille.
2. Les haut-parleurs, à 1,2 m du centre de la tête. Celui qui est plein sonne.
3. La tête tourne sur son pied entre deux séries : c'est ainsi qu'on fait le tour.

Chaque direction laisse une paire de réponses, une par oreille. La lib en calcule son décodeur : voir [La tête artificielle](tete-artificielle.md).

## La vision de la lib : une scène, un décodeur

### 5. Le chemin du signal

![Trajet du signal : des voix encodées dans une scène de 16 canaux, 2 canaux directs, un décodeur fixe, puis le casque.](images/binaural-signal-path.light.svg "Les nombres posés sur les traits sont des nombres de canaux.")

1. Une voix placée (ici deux).
2. Son encodeur : 16 gains, fixés par sa direction.
3. La scène commune : 16 canaux où toutes les voix s'additionnent.
4. Une musique stéréo non placée : elle prend 2 canaux directs. Le bus fait donc 18 canaux.
5. Le décodeur, fixe, un seul à la sortie : 16 filtres par oreille rendent la scène ; les 2 canaux directs passent tels quels.
6. Le casque : gauche (G) et droite (D).
7. La commande : déplacer une voix ne change que ses 16 gains, en rampe. Aucun filtre ne bouge, donc aucun clic.

```ts
import type { IConsole } from "@nodefony/media/web";

export async function listenOnHeadphones(desk: IConsole): Promise<void> {
  const { KU100 } = await import("@nodefony/media/web/spatial/ku100");
  desk.listen({ mode: "binaural" }, { decoder: KU100 });
}
```

Le décodeur est chargé à la demande, au premier passage au casque.

### 6. Vue de dessus : la source tourne

![Une source à 60° sur un rapporteur, autour d'une tête vue de dessus : l'oreille droite la voit, le son contourne la tête vers la gauche.](images/binaural-top-view-fr.light.svg "0° devant, les angles positifs à droite, une graduation tous les 5°.")

1. La source, ici à 60°.

Sur le côté, l'écart entre les oreilles est grand. Devant et derrière, elles reçoivent presque la même chose : c'est pourquoi ces deux places se confondent.

![Diagramme polaire du niveau reçu par chaque oreille selon l'azimut de la source : chaque oreille reçoit plus fort de son côté.](images/binaural-polar-fr.light.svg "Calculé avec le décodeur de la lib. Zéro : source devant.")

Source à 60° : +4,4 dB à droite, −11,7 dB à gauche. Le retard entre les oreilles va de 7 µs devant à 776 µs à 90°.

### 7. Quand l'employer, quand non

![Binaural : oui au casque, non sur des enceintes ; un même mix sort en 5.1 vers la salle et en binaural vers le casque.](images/binaural-when-fr.light.svg "Le binaural est le format d'une sortie, pas un mode de toute la console.")

1. Au casque, oui : chaque oreille ne reçoit que son canal.
2. Sur des enceintes, non : chaque oreille entend aussi l'enceinte d'en face (traits rouges) ; le son est coloré.
3. Le mix de la console.
4. Une sortie « salle », au format 5.1 : la salle garde ses enceintes.
5. Une sortie « casque », au format binaural, en même temps.

La salle est le mode d'écoute de la console (`listen`) ; le casque est une sortie de plus (`format: "binaural"`), du master ou de l'écoute de la régie. Voir [Stéréo, multicanal, casque](stereo-multicanal-casque.md).

## Pièges

### 8. Ses limites

![Quatre limites : devant et derrière confondus, hauteur floue, tête mesurée différente de la tienne, pas de suivi de la tête.](images/binaural-limits.light.svg "Quatre limites, à connaître avant de mixer.")

1. Devant ou derrière ? Les deux places se confondent parfois.
2. La hauteur est peu sûre : haut et bas se devinent mal.
3. La tête mesurée n'est pas la tienne : tes oreilles colorent autrement. Le décodeur se remplace.
4. Pas de suivi de la tête : tu la tournes, toute la scène tourne avec toi.

| Normal                                    | Pas normal                              |
| ----------------------------------------- | --------------------------------------- |
| La voix tourne sans marche ni claquement. | Un clic pendant un mouvement.           |
| Devant et derrière se confondent parfois. | La gauche et la droite inversées.       |
| Sur des enceintes, le son est coloré.     | Un son étouffé ou creux d'un seul côté. |

### 9. Écoute toi-même

![Un casque bien orienté, puis quatre écoutes : voix de face, voix qui tourne, table ronde de cinq voix, scène 7.1 qui tourne.](images/binaural-listening-fr.light.svg "Quatre écoutes, de la plus simple à la plus riche.")

1. D'abord : un casque, le bon côté sur la bonne oreille.
2. Une voix de face.
3. Une voix qui tourne autour de toi.
4. Une table ronde, cinq voix.
5. Une scène 7.1 qui tourne.

## Pour aller plus loin

- ⬆️ **Retour au hub** : [Média](index.md)
- Ensuite : [La tête artificielle](tete-artificielle.md) · [Caler une enceinte de rappel](enceinte-de-rappel.md)
- Filtres du décodeur : jeu SADIE II, version 2-2, AudioLab, University of York, licence Apache 2.0 : [doi:10.5281/zenodo.12092466](https://doi.org/10.5281/zenodo.12092466).
- Méthode du décodeur : Schörkhuber, Zaunschirm, Höldrich, [« Binaural Rendering of Ambisonic Signals via Magnitude Least Squares », DAGA 2018](https://pub.dega-akustik.de/DAGA_2018/data/articles/000301.pdf).
