---
title: "Lire une tranche"
lang: fr
module: "@nodefony/media"
topic: media-lire-une-tranche
audience: [developer]
tags: [media, audio, mode d'emploi, tranche]
tests: none
status: experimental
order: 20
updated: 2026-12-31
source: "web/console"
---

# Lire une tranche

> Tu ouvres la console et tu vois vingt boutons par colonne. Cette page les nomme, de haut en bas : le son suit ce même chemin.

📍 [Média](index.md) › Mode d'emploi › **Lire une tranche**

> [!NOTE]
> Les captures montrent la console de démonstration. Elle n'est pas encore livrée avec une application : vois [Installer et ouvrir](installer-et-ouvrir.md).

## Lexique

| Terme   | Sens                                                                     |
| ------- | ------------------------------------------------------------------------ |
| Tranche | La colonne d'une source, de son entrée à son fader.                      |
| Gain    | Le niveau d'entrée : il met la source au bon niveau avant tout le reste. |
| Fader   | Le niveau de la tranche dans le mélange.                                 |
| Bus     | Un point où plusieurs tranches s'additionnent.                           |
| Master  | Le dernier bus : ce qui part.                                            |

## Qu'est-ce qu'une tranche ?

Une tranche est une source et tout ce que tu peux lui faire. Le son entre en haut et sort en bas.

![Le haut d'une tranche : entrée, nom et type, crête d'entrée, gain, coupe-bas, mono, égaliseur et inserts.](images/strip-upper-n-800.webp "Le haut : mettre la source au bon niveau, puis la corriger.")

1. L'entrée : d'où vient la source.
2. Le nom et le type : voix, musique ou programme déjà mixé.
3. Ce que le type permet de régler.
4. La crête d'entrée, avec ses repères −18 et −9.
5. Le gain d'entrée.
6. Le coupe-bas : il retire le grave inutile sous 180 Hz.
7. Mono : la même chose à gauche et à droite.
8. L'égaliseur et sa courbe.
9. Les inserts : compresseur, limiteur.

![Le bas d'une tranche : envois auxiliaires, envoi LFE, balance, affectation, mute, solo, duck, N-1, fader et vumètre.](images/strip-lower-n-800.webp "Le bas : où part le son, et à quel niveau.")

1. Les envois auxiliaires : une copie de la tranche vers un autre mélange, un retour par exemple.
2. L'envoi au caisson de basses.
3. La balance, entre gauche et droite.
4. L'affectation : vers un sous-groupe (G1, G2) ou droit au master (MIX).
5. MUTE : couper la tranche.
6. SOLO : l'écouter seule.
7. DUCK : la baisser quand une voix parle.
8. N-1 : la retirer du retour de l'invité.
9. Le fader et le vumètre de sortie.

Ce que tu dois voir : quand la source joue, la crête d'entrée (4) bouge d'abord, puis le vumètre de sortie (9). Si le premier bouge et pas le second, cherche entre les deux : MUTE, fader, affectation.

## La vision de la lib : le type décide

Le type de la source dit ce que tu as le droit de lui faire.

| Type        | Ce que c'est             | Ce qui est permis                            |
| ----------- | ------------------------ | -------------------------------------------- |
| `voice`     | Un micro.                | Tout.                                        |
| `music`     | Une musique, un fichier. | Niveau, balance, coupe-bas, égaliseur, DUCK. |
| `broadcast` | Un programme déjà mixé.  | Le niveau seul : fader, mute, solo, envois.  |

## Pièges

- Une tranche affectée nulle part ne s'entend pas.
- Affectée à un groupe et au master à la fois, elle s'entend deux fois : 6 dB de trop.
- Une source faible se remonte au gain, pas au fader.
- Sur un programme déjà mixé, les boutons de correction sont grisés : c'est voulu.

## Pour aller plus loin

- ⬆️ **Retour** : [Accueil](index.md) · [Brancher une source](brancher-une-source.md) · [Solo et duck](solo-et-duck.md)
- Le détail du chemin : [Le trajet du signal](trajet-du-signal.md).
