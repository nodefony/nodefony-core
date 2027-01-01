---
title: "Installer et ouvrir"
lang: fr
module: "@nodefony/media"
topic: media-installer-et-ouvrir
audience: [developer]
tags: [media, mode d'emploi, installation]
tests: none
status: experimental
order: 10
updated: 2026-12-31
source: "web/console"
---

# Installer et ouvrir

> Tu veux voir la console tourner avant de lire le reste. Cette page dit ce qui s'installe aujourd'hui, et ce qui n'est pas encore livré.

📍 [Média](index.md) › Mode d'emploi › **Installer et ouvrir**

> [!WARNING]
> Le module média est expérimental. La console de démonstration des captures n'est pas encore livrée avec une application générée : elle est à venir.

## Lexique

| Terme                        | Sens                                                                   |
| ---------------------------- | ---------------------------------------------------------------------- |
| Application de démonstration | Une application d'essai, à jeter, créée avec ses pages d'exemple.      |
| Console                      | La table de mixage dans la page : une tranche par source.              |
| Geste                        | Un clic ou un appui. Le navigateur n'accepte de jouer du son qu'après. |

## Qu'est-ce qui s'installe aujourd'hui ?

Une seule commande crée une application avec ses pages de démonstration.

```bash
nodefony create app essai --frontend react --demo
```

Lance l'application, puis ouvre la page `/demo` dans ton navigateur.

| Ce que tu cherches                      | Où c'est                                                            |
| --------------------------------------- | ------------------------------------------------------------------- |
| Les pages de démonstration du framework | Livrées : page `/demo`.                                             |
| La page média de la démonstration       | À venir.                                                            |
| La console complète des captures        | À venir.                                                            |
| La lib, pour ton propre code            | Disponible : commence par [Premier son](premier-son-et-console.md). |

## La vision de la lib : rien ne joue sans toi

La console s'ouvre son éteint, avec un bouton « Allumer le son ». C'est voulu : un navigateur refuse de jouer un son avant un geste.

Ce que tu dois voir après ce clic : les vumètres bougent dès qu'une source joue.

![La console entière : les tranches à gauche, le master image au milieu, les bus puis la tranche master à droite.](images/console-1600.webp "La console de démonstration, une fois le son allumé.")

Le navigateur te demandera aussi la permission d'utiliser le micro ou la caméra, la première fois que tu en branches un.

## Pièges

- `--demo` est refusé avec le préréglage `minimal` : garde le préréglage complet.
- Une application de démonstration sert à apprendre. Ne pars pas d'elle pour un vrai projet.
- Pas de son après le clic ? Regarde d'abord la sortie choisie par ton système, puis [Diagnostiquer](diagnostiquer.md).

## Pour aller plus loin

- ⬆️ **Retour** : [Accueil](index.md) · [Lire une tranche](lire-une-tranche.md) · [Brancher une source](brancher-une-source.md)
