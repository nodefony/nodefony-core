---
title: "La régie image"
navTitle: "Régie image"
lang: fr
module: "@nodefony/media"
topic: media-regie-image
audience: [developer]
tags: [media, image, régie, transition]
tests: none
status: experimental
order: 180
updated: 2026-12-31
source: "switcher"
---

# La régie image

> « Je veux passer d'une caméra à l'autre, sans saute, quand je le décide. » La régie image garde une image à l'antenne, une autre prête, et fait passer l'une à la place de l'autre.

📍 [Média](index.md) › Image › **Régie image**

## Lexique

| Terme      | Sens                                                       |
| ---------- | ---------------------------------------------------------- |
| ANTENNE    | L'image qui sort.                                          |
| PRÊT       | L'image préparée : la prochaine à sortir.                  |
| Coupe      | Le passage d'une image à l'autre, d'un coup.               |
| Transition | Le passage progressif : fondu, passage par le noir, volet. |
| Levier     | La commande qui fait avancer une transition à la main.     |

## Qu'est-ce qu'une régie image ?

![Le master image : l'écran PRÊT en haut, l'écran ANTENNE dessous, puis les transitions, CUT, AUTO et le levier.](images/tbar-regie-n-1600.webp "Tu prépares en haut, tu montres dessous.")

1. PRÊT : l'image préparée. Personne ne la voit que toi.
2. ANTENNE : l'image qui sort.
3. CUT : la coupe. AUTO, à sa droite : la transition, à la durée choisie.
4. Le levier : la transition à la main.

Avec la transition MIX, la part de chaque image suit la course du levier.

![Deux droites qui se croisent à mi-course : la part de l'image sortante descend de 100 à 0 %, celle de l'entrante monte de 0 à 100 %. Quatre points numérotés à 0, 33, 67 et 100 % de la course.](images/tbar-shares-fr.light.svg "Les points 1 à 4 sont les quatre captures de la page « Changer d'image ».")

Ce que tu dois voir : au bout de la course, PRÊT et ANTENNE échangent leurs images. Les gestes pas à pas sont dans [Changer d'image](changer-d-image.md).

## La vision de la lib : un état, des gestes, une horloge

`Switcher` ne dessine rien : il dit, à chaque instant, quelle part de l'antenne revient à chaque source. Tu lui donnes l'heure, en secondes d'une horloge qui ne recule jamais.

```ts
import { Switcher } from "@nodefony/media/switcher";

const vision = new Switcher({ transition: "mix" });
let now = 0; // secondes, d'une horloge monotone
vision.add("camera-1", now); // la première source va à l'antenne
vision.add("camera-2", now); // la seconde en PRÊT
vision.setLever(1 / 3, (now += 1));
vision.share("camera-2"); // 0,333… : la capture 2
vision.setLever(1, (now += 1)); // au bout : camera-2 est à l'antenne
```

`cut(now)` coupe, `auto(now)` lance la transition, `tick(now)` la fait avancer à chaque image. Pour l'image elle-même, `createMixer` de `@nodefony/media/web/mixer` porte ce même état et dessine la sortie dans un canvas.

| Transition | Bouton | Ce qu'elle fait                                                            |
| ---------- | ------ | -------------------------------------------------------------------------- |
| `mix`      | MIX    | Un fondu : les deux images se mélangent.                                   |
| `dip`      | NOIR   | La sortante s'éteint, puis l'entrante monte.                               |
| `wipe`     | VOLET  | Un bord traverse l'écran de gauche à droite et découvre la nouvelle image. |

Le son d'une source peut suivre son image : `afvGain(id)` donne son gain pendant la transition.

## Pièges

- Au bout de sa course, le levier reste où il est : la transition suivante se fait dans l'autre sens.
- Un levier ramené à son départ abandonne la transition : rien n'a changé à l'antenne.
- Sans appel à `tick(now)`, une transition AUTO n'avance pas.
- Retirer la source qui est à l'antenne met du noir : aucune autre ne monte toute seule.

## Pour aller plus loin

- ⬆️ **Retour** : [Accueil](index.md) · [Changer d'image](changer-d-image.md) · [Composer une image](composer-une-image.md)
- Ensuite : [Mire et PLUGE](mire-et-pluge.md) · [Enregistrer une prise](enregistrer-une-prise.md)
