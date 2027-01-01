---
title: "Solo et duck"
lang: fr
module: "@nodefony/media"
topic: media-solo-et-duck
audience: [developer]
tags: [media, audio, mode d'emploi, solo, ducking]
tests: none
status: experimental
order: 40
updated: 2026-12-31
source: "web/console"
---

# Solo et duck

> Tu veux écouter une seule tranche sans que le public l'entende changer. Et tu veux que la musique baisse toute seule quand quelqu'un parle.

📍 [Média](index.md) › Mode d'emploi › **Solo et duck**

> [!NOTE]
> Les captures montrent la console de démonstration. Elle n'est pas encore livrée avec une application : vois [Installer et ouvrir](installer-et-ouvrir.md).

## Lexique

| Terme | Sens                                                               |
| ----- | ------------------------------------------------------------------ |
| Solo  | Écouter une tranche seule. Le mélange qui part ne change pas.      |
| PFL   | Solo pris avant le fader : la source telle qu'elle entre.          |
| AFL   | Solo pris après le fader : la source à son niveau dans le mélange. |
| Duck  | La musique baisse tant qu'une voix parle, puis remonte.            |
| N-1   | Ce qu'entend un invité à distance : tout, sauf sa propre voix.     |

## Qu'est-ce que le solo ?

![Les touches d'une tranche : affectation aux bus, MUTE, SOLO, DUCK et N-1.](images/strip-mute-solo-n-800.webp "SOLO change ce que tu écoutes, jamais ce qui part.")

1. L'affectation.
2. MUTE.
3. SOLO.
4. DUCK.
5. N-1.

SOLO copie la tranche vers ton écoute. Tes haut-parleurs jouent cette copie à la place du master, tant qu'un solo est allumé. Le master, lui, continue comme avant.

Le commutateur PFL / AFL est en bas de la console.

Ce que tu dois entendre : la tranche seule. Ce que tu dois voir : le vumètre du master ne bouge pas autrement qu'avant.

## La vision de la lib : la voix est désignée

DUCK se met sur une tranche de musique. Ce sont les tranches de voix qui la commandent. Le témoin « PARLE » d'une tranche de voix s'allume quand elle parle : c'est lui qui fait baisser la musique.

| Réglage    | Valeur au départ | Ce qu'il fait                   |
| ---------- | ---------------- | ------------------------------- |
| Profondeur | 12 dB            | De combien la musique baisse.   |
| Attaque    | 150 ms           | Le temps pour baisser.          |
| Tenue      | 400 ms           | L'attente après le dernier mot. |
| Retour     | 800 ms           | Le temps pour remonter.         |

Ce que tu dois entendre : la musique baisse au premier mot, reste basse entre deux phrases proches, puis remonte.

## Pièges

- MUTE n'empêche pas le solo : une tranche coupée s'écoute quand même.
- Une voix coupée par MUTE ne fait plus baisser la musique.
- DUCK n'existe que sur une musique : une tranche de voix n'a pas ce bouton.
- Un seul invité à la fois porte le N-1.

## Pour aller plus loin

- ⬆️ **Retour** : [Accueil](index.md) · [Lire une tranche](lire-une-tranche.md) · [Placer un son](placer-un-son.md)
- En code : [Écoutes et sorties](ecoutes-et-sorties.md) · [Traiter le son](traiter-le-son.md).
