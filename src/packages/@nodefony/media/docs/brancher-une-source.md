---
title: "Brancher une source"
lang: fr
module: "@nodefony/media"
topic: media-brancher-une-source
audience: [developer]
tags: [media, audio, mode d'emploi, source, niveau]
tests: none
status: experimental
order: 30
updated: 2026-12-31
source: "web/sources"
---

# Brancher une source

> Tu as un micro, une caméra ou un fichier. Tu veux l'entendre dans la console, ni trop faible ni saturé.

📍 [Média](index.md) › Mode d'emploi › **Brancher une source**

> [!NOTE]
> Les captures montrent la console de démonstration. Elle n'est pas encore livrée avec une application : vois [Installer et ouvrir](installer-et-ouvrir.md).

## Lexique

| Terme      | Sens                                                                                   |
| ---------- | -------------------------------------------------------------------------------------- |
| Source     | Ce qui entre dans une tranche : micro, caméra, fichier, écran partagé, signal d'essai. |
| Crête      | La plus haute valeur du son, à chaque instant.                                         |
| dBFS       | Des décibels comptés sous le maximum : 0 dBFS est le plafond.                          |
| Alignement | −18 dBFS : le niveau de travail.                                                       |

## Qu'est-ce que tu fais, dans l'ordre ?

1. Appuie sur « + Source » et choisis dans la liste : micros, caméras, partage d'écran, mires, bruits d'essai.
2. Accepte la demande du navigateur, s'il te la pose.
3. Dis ce qu'est la source : une voix, une musique ou un programme déjà mixé.
4. Fais jouer la source et règle le gain.
5. Monte le fader.

![La tête d'une tranche : l'entrée, le nom, le type de source, la crête d'entrée et le gain.](images/strip-head-n-800.webp "Le gain se règle en lisant la crête d'entrée, juste à sa gauche.")

1. L'entrée.
2. Le nom et le type.
3. La crête d'entrée.
4. Le gain.

Règle le gain pour que la crête d'entrée reste dans le vert et touche l'ambre sur les passages forts.

![Le fader d'une tranche et, à sa droite, le vumètre de sortie à deux barres.](images/strip-fader-n-800.webp "Fader à −4 dB : la crête de sortie est à −15,5 dBFS.")

1. Le fader. Au repère 0, le son passe tel qu'il est entré.
2. Le vumètre de sortie.
3. Le niveau du fader, en dB.

![Le vumètre déplié en trente segments de 2 dB : vert jusqu'à −18 dBFS, ambre ensuite, rouge à partir de −8 ; les segments pleins sont ceux qu'allume la capture, crête à −15,5.](images/meter-zones-fr.light.svg "Le premier segment ambre s'allume à −16 dBFS, le premier rouge à −8.")

Ce que tu dois voir : du vert presque tout le temps, de l'ambre sur les pointes, jamais de rouge.

## La vision de la lib : le gain d'abord, le fader ensuite

Le gain met la source à −18 dBFS environ. Le fader décide ensuite de sa place dans le mélange. Si tu inverses, tu corriges au fader un son trop faible, et tous les réglages entre les deux travaillent mal.

## Pièges

- Le vumètre de sortie reste vide ? Vérifie MUTE, le fader et l'affectation, dans cet ordre.
- La crête d'entrée est rouge : baisse le gain, pas le fader.
- Une caméra arrive fader fermé : son image est là, son micro attend que tu le montes.
- Un programme déjà mixé n'a pas de gain : seul son fader se règle.

## Pour aller plus loin

- ⬆️ **Retour** : [Accueil](index.md) · [Lire une tranche](lire-une-tranche.md) · [Solo et duck](solo-et-duck.md)
- En code : [Les sources](sources.md) · [Niveaux et vumètres](niveaux-et-vumetres.md).
- Le niveau d'alignement : [UER R 68](https://tech.ebu.ch/docs/r/r068.pdf).
