---
title: "Niveaux et vumètres"
lang: fr
module: "@nodefony/media"
topic: media-niveaux-et-vumetres
audience: [developer]
tags: [media, audio, vumètre, LUFS]
tests: none
status: experimental
order: 100
updated: 2026-12-31
source: "model"
---

# Niveaux et vumètres

> « C'est trop fort ou pas assez ? » Deux mesures répondent : la crête, pour ne pas écrêter, et l'intensité en LUFS, pour le niveau que l'oreille perçoit.

📍 [Média](index.md) › Son › **Niveaux et vumètres**

## Lexique

| Terme               | Sens                                                        |
| ------------------- | ----------------------------------------------------------- |
| dBFS                | Décibels sous le maximum numérique : 0 dBFS est le plafond. |
| Crête               | La plus haute valeur instantanée du signal.                 |
| LUFS                | L'intensité perçue, mesurée selon l'UIT-R BS.1770.          |
| Niveau d'alignement | −18 dBFS : le repère commun des équipements.                |
| Écrêtage            | Le signal touche le plafond et se déforme.                  |

## Qu'est-ce qu'un bon niveau ?

![La tête d'une tranche : l'entrée, le nom, le type de source, la crête d'entrée et le gain.](images/strip-head-n-800.webp "La crête d'entrée dit si le gain est trop haut.")

1. L'entrée.
2. Le nom et le type de la source.
3. La crête d'entrée (IN), avant tout réglage : repères −18 et −9, témoin PK en haut.
4. Le gain d'entrée, de −20 à +20 dB.

Règle d'abord le gain, en lisant la crête d'entrée. Puis le fader, en lisant le vumètre de sortie.

| Repère                 | Valeur    | Ce qu'il dit                             |
| ---------------------- | --------- | ---------------------------------------- |
| Bas de l'échelle       | −60 dBFS  | En dessous, rien n'est affiché.          |
| Alignement             | −18 dBFS  | Le niveau de travail.                    |
| Crête maximale permise | −9 dBFS   | Un programme ne devrait pas la dépasser. |
| Écrêtage               | −0,3 dBFS | Au-delà, la lib le signale.              |

Le vumètre est vert sous −18 dBFS, ambre jusqu'à −9 dBFS, rouge au-delà. Il monte tout de suite et retombe lentement : 20 dB en 1,7 s. La crête reste affichée 1,5 s.

![La tranche master : la mesure d'intensité en LUFS, le fader et le vumètre du programme.](images/master-n-800.webp "Le master est ce qui part : ses valeurs LUFS se lisent avant tout le reste.")

1. L'intensité, en LUFS : momentanée (400 ms), court terme (3 s), intégrée (depuis le début).
2. Les inserts du master.
3. Le mute.
4. Le fader.

La cible d'un programme est −23 LUFS en intégré.

## La vision de la lib : mesurer ce qui sort

```ts
import { TARGET_LUFS } from "@nodefony/media/model";
import type { IConsole } from "@nodefony/media/web";

export async function watchProgram(desk: IConsole): Promise<() => string> {
  const program = desk.addOutput("program", {
    source: "master",
    destination: { kind: "context" },
  });
  const meter = await program.openMeter(); // après le retard, le fader et le mute
  const peak = new Float32Array(2); // gauche, droite, en dBFS
  return () => {
    meter.readPeak(peak);
    const gap = (meter.loudness?.reading.integrated ?? -Infinity) - TARGET_LUFS;
    return `crête ${Math.max(peak[0] ?? -Infinity, peak[1] ?? -Infinity).toFixed(1)} dBFS, écart ${gap.toFixed(1)} LU`;
  };
}
```

## Pièges

- Dans le silence, les mesures valent `-Infinity` : teste avant d'afficher.
- La valeur efficace (`rms`) est brute : un sinus à pleine échelle y lit −3 dB.
- La crête des vumètres est une crête d'échantillon, pas une crête vraie. Le limiteur livré, lui, mesure la crête vraie.
- La mesure en LUFS demande HTTPS (ou `localhost`) : sans cela elle est indisponible, et la lib le dit.
- Une boucle de mesure ne tourne que si un afficheur l'écoute et que l'onglet est visible.

## Pour aller plus loin

- ⬆️ **Retour au hub** : [Média](index.md)
- Ensuite : [Traiter le son](traiter-le-son.md) · [Écoutes et sorties](ecoutes-et-sorties.md)
- Alignement et crête permise : [UER R 68](https://tech.ebu.ch/docs/r/r068.pdf).
- Intensité : [UIT-R BS.1770](https://www.itu.int/rec/R-REC-BS.1770/en) · [UER R 128](https://tech.ebu.ch/docs/r/r128.pdf) · [UER Tech 3341](https://tech.ebu.ch/docs/tech/tech3341.pdf).
- Retombée du vumètre : [CEI 60268-10](https://webstore.iec.ch/en/publication/1205).
