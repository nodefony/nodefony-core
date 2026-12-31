---
title: "Enregistrer"
lang: fr
module: "@nodefony/media"
topic: media-enregistrer
audience: [developer]
tags: [media, mode d'emploi, enregistrement, MP4]
tests: none
status: experimental
order: 70
updated: 2026-12-31
source: "web/capture"
---

# Enregistrer

> Ton mélange est bon. Tu veux le garder : le son seul, ou le son avec l'image de l'antenne.

📍 [Média](index.md) › Mode d'emploi › **Enregistrer**

> [!NOTE]
> Les captures montrent la console de démonstration. Elle n'est pas encore livrée avec une application : vois [Installer et ouvrir](installer-et-ouvrir.md).

## Lexique

| Terme  | Sens                                                                       |
| ------ | -------------------------------------------------------------------------- |
| Prise  | Un enregistrement, du départ à l'arrêt.                                    |
| MP4    | Le format du fichier : tous les lecteurs l'ouvrent.                        |
| Master | Ce qui part : c'est lui qu'on enregistre.                                  |
| Débit  | La quantité de données par seconde : plus haut, plus fidèle et plus lourd. |

## Qu'est-ce qui s'enregistre ?

Deux boutons, deux besoins.

| Bouton                | Où                    | Ce qu'il garde                                                                             |
| --------------------- | --------------------- | ------------------------------------------------------------------------------------------ |
| REC MP4               | Sous le master image. | L'image de l'antenne et le son du master, en stéréo. Sans image à l'antenne : le son seul. |
| Enregistrer le master | Page Sorties.         | Le son du master, en stéréo.                                                               |

![La console entière : les tranches à gauche, le master image au milieu, les bus puis la tranche master à droite.](images/console-1600.webp "REC MP4 est sous le levier, avec sa qualité.")

Avant de lancer REC MP4, choisis la qualité. « Haute » fait 3,5 Mbit/s, soit environ 1,6 Go par heure.

![La page Sorties : chaque appareil de sortie et ce qu'il joue.](images/outputs-1600.webp "« Enregistrer le master » est au milieu de la page Sorties.")

Ce que tu dois voir : pendant la prise, le bouton devient « Arrêter » et affiche la durée. À l'arrêt d'un enregistrement du master, un lien « Télécharger » apparaît.

« Copie sur ce poste » écrit la prise dans un fichier chez toi. Ton application peut aussi l'envoyer à ton serveur pendant qu'elle se fait : vois [Relire des enregistrements](relire-des-enregistrements.md).

## La vision de la lib : la sortie, rien d'autre

Une prise enregistre ce qui sort : l'antenne et le master. Elle ne prend jamais une source à part. Ce que tu vois dans l'écran ANTENNE et ce que montre le vumètre du master, c'est ce que tu retrouveras dans le fichier.

## Pièges

- Un solo ne change pas la prise : elle garde le master, pas ton écoute.
- « Copie sur ce poste » demande Chrome ou Edge.
- Changer d'image pendant la prise ne la coupe pas : la transition est dans le fichier.
- Vérifie la place libre avant une longue prise : une heure en « Haute » pèse 1,6 Go.

## Pour aller plus loin

- ⬆️ **Retour** : [Accueil](index.md) · [Changer d'image](changer-d-image.md)
- En code : [Enregistrer une prise](enregistrer-une-prise.md) · [Relire des enregistrements](relire-des-enregistrements.md).
