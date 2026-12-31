---
title: "Le trajet du signal"
lang: fr
module: "@nodefony/media"
topic: media-trajet-du-signal
audience: [developer]
tags: [media, audio, console, bus]
tests: none
status: experimental
order: 80
updated: 2026-12-31
source: "web/console"
---

# Le trajet du signal

> « Je baisse le fader et le retour baisse aussi. Pourquoi ? » Tout dépend de l'endroit où le son est pris. Cette page suit le son de l'entrée à la sortie.

📍 [Média](index.md) › Son › **Trajet du signal**

## Lexique

| Terme      | Sens                                                                         |
| ---------- | ---------------------------------------------------------------------------- |
| Bus        | Un point où plusieurs sons s'additionnent : master, sous-groupe, auxiliaire. |
| Pré-fader  | Pris avant le fader : le fader n'y change rien.                              |
| Post-fader | Pris après le fader et le mute : il suit la tranche.                         |
| Envoi      | Une copie de la tranche vers un auxiliaire, avec son propre niveau.          |
| Solo       | Une écoute de contrôle : elle ne change jamais ce qui part.                  |

## Qu'est-ce que le trajet du signal ?

![Une tranche de console entière, de l'entrée en haut au fader et au vumètre en bas.](images/strip-800.webp "Le son entre en haut et sort en bas.")

Dans une tranche, le son traverse les étages dans cet ordre :

```mermaid
flowchart LR
  in[Entrée et gain] --> cut[Coupe-bas] --> eq[Égaliseur] --> ins[Inserts] --> pan[Balance]
  pan --> fader[Fader] --> mute[Mute] --> place[Place] --> bus[Bus]
  pan -. pré-fader .-> pre[PFL, envoi pré]
  fader -. après le fader .-> afl[AFL]
  mute -. post-fader .-> post[Envoi post, N-1]
```

Puis les tranches se rejoignent :

```mermaid
flowchart LR
  strip[Tranches] --> group[Sous-groupe] --> master[Master]
  strip --> master
  master --> out[Sorties]
  strip -. envois .-> aux[Auxiliaire] --> out
  strip -. solo .-> solo[Bus de solo]
```

Ce que tu dois retenir :

- Un envoi pré-fader ignore le fader, pas le mute.
- Un auxiliaire n'est relié à rien : ni au master, ni aux haut-parleurs. Tu en fais une sortie.
- Le solo est une dérivation, comme un vumètre : le master n'est jamais modifié.

## La vision de la lib : la console câble pour toi

```ts
import type { IConsole } from "@nodefony/media/web";

export function routeVoices(desk: IConsole): void {
  desk.addGroup("voices", "Voix"); // un sous-groupe, relié au master
  desk.channel("host")?.assign("voices", true); // la tranche y entre, en fondu
  desk.channel("host")?.assign("master", false); // et quitte le master
  desk.addAux("stage", "Retour scène"); // relié à rien
  desk.channel("host")?.send("stage", { db: -6, pre: true }); // avant le fader
}
```

## Pièges

- Un traitement posé sur une tranche agit avant la balance et le fader ; posé sur un bus, après son fader.
- Une tranche placée dans l'espace reste au centre dans le solo, les envois et le N-1 : la place est le dernier étage.
- Une source `broadcast` n'a pas de tranche : entrée et sortie sont le même point, seul son niveau se règle.

## Pour aller plus loin

- ⬆️ **Retour au hub** : [Média](index.md)
- Ensuite : [Écoutes et sorties](ecoutes-et-sorties.md) · [Traiter le son](traiter-le-son.md)
