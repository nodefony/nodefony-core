---
title: "Une vidéo ne se lit pas"
lang: fr
module: "@nodefony/media"
topic: media-video-refusee
audience: [developer]
tags: [media, video, codec, depannage]
tests: none
status: experimental
order: 230
updated: 2026-12-31
source: "web/player"
---

# Une vidéo ne se lit pas

> Écran noir, son sans image, ou erreur dès le départ : trouve la cause en regardant d'abord le fichier, pas le lecteur.

📍 [Média](index.md) › Lecture › **Une vidéo ne se lit pas**

## Lexique

| Terme     | Sens                                                              |
| --------- | ----------------------------------------------------------------- |
| Codec     | La façon dont l'image ou le son est compressé : H.264, AAC…       |
| Conteneur | L'emballage qui range image et son : MP4, MPEG-TS.                |
| Entrelacé | Une image envoyée en deux moitiés, une ligne sur deux.            |
| PAFF      | De l'entrelacé où chaque moitié est codée comme une image à part. |
| Image clé | Une image complète : on ne peut commencer à lire que là.          |

## Qu'est-ce qui bloque une vidéo ?

Trois choses : le navigateur ne connaît pas le codec, le flux est mal construit, ou la page n'a pas le droit de le lire. Commence par sonder le fichier.

```bash
node node_modules/@nodefony/media/skills/nodefony-media/scripts/probe.mjs video.ts
```

Lis `warnings` dans la réponse : une liste vide veut dire que rien de connu ne gêne. La sonde a besoin de `ffmpeg` et `ffprobe`.

```mermaid
flowchart LR
  A["Sonder<br/>le fichier"] --> B{"Un<br/>avertissement ?"}
  B -- oui --> C["Corriger<br/>la source"]
  B -- non --> D["Lire la console<br/>du navigateur"]
  D --> E["Droits :<br/>CORS, CSP"]
  D --> F["Codec<br/>refusé"]
```

## La vision de la lib : réparer au bon endroit

| Ce que tu vois                            | Cause probable                    | Remède                                         |
| ----------------------------------------- | --------------------------------- | ---------------------------------------------- |
| Rien dans Chrome, tout va dans Safari     | Image en PAFF                     | Ré-encoder sur le serveur                      |
| Des peignes sur ce qui bouge              | Image entrelacée                  | Désentrelacer, sur le serveur ou dans la page  |
| Erreur dès le premier morceau de son      | HE-AAC dans un MP4 découpé        | Son en AAC-LC, 48 kHz, stéréo                  |
| Le son sans l'image, dans le HLS natif    | Flux MPEG-TS sans vraie image clé | Servir du MP4 découpé                          |
| Image abîmée au départ d'un direct        | On arrive entre deux images clés  | L'attribut `entry` du lecteur                  |
| Erreur réseau alors que l'adresse s'ouvre | Autre origine sans CORS           | Autoriser ta page, manifeste et morceaux       |
| Écran noir et message CSP                 | Règle de sécurité de la page      | `media-src blob:` et l'hôte dans `connect-src` |

### En code : demander au navigateur

```ts
export function canPlay(codecs: string): boolean {
  return (
    "MediaSource" in globalThis &&
    MediaSource.isTypeSupported(`video/mp4; codecs="${codecs}"`)
  );
}

canPlay("avc1.640028, mp4a.40.2"); // H.264 et AAC-LC : le couple le plus sûr
```

Un « oui » ne couvre pas le PAFF : c'est du H.264, que Chrome annonce lire et n'affiche pas. Seul un essai le dit, avec un vrai morceau.

```ts
import { probePaff } from "@nodefony/media/web/player";
import type { INodefonyPlayerElement } from "@nodefony/media/web/player/element";

export async function declarePaff(
  player: INodefonyPlayerElement,
  sample: { init: string; segment: string; mime: string }, // deux adresses, un type
): Promise<void> {
  player.paff = await probePaff(sample); // à poser avant `src`
}
```

Le lecteur transmet la réponse au serveur, qui choisit la bonne version : voir [Relire des enregistrements](relire-des-enregistrements.md).

### En code : désentrelacer dans la page

```ts
import { deinterlace } from "@nodefony/media/web/video";
import type { INodefonyPlayerElement } from "@nodefony/media/web/player/element";

export function smooth(player: INodefonyPlayerElement): void {
  player.canvasRenderer = (video, canvas) =>
    deinterlace(video, canvas, {
      onFailure: () => {
        player.canvasRenderer = null; // retour à l'image d'origine
      },
    });
}
```

Tu dois voir les peignes disparaître sur un mouvement rapide. Si la carte graphique ne suit pas, `onFailure` est appelée : le code revient à l'image d'origine. La vidéo doit être lisible par ta page (même origine, ou CORS).

## Pièges

- **Juger sur un seul navigateur** : Safari lit des flux que Chrome refuse.
- **Changer l'extension** : elle ne change ni le codec ni le conteneur.
- **Un essai sans geste** : le refus de démarrer seul n'est pas une panne de la vidéo. Voir [Le lecteur](lecteur.md).
- **Pas mesuré** : le désentrelacement dans Safari et sur iPhone.

## Pour aller plus loin

- ⬆️ **Retour** : [Le lecteur](lecteur.md) · [Diagnostiquer](diagnostiquer.md) · [Formats et normes](formats-et-normes.md)
- Les règles de sécurité d'une page : [CSP niveau 3](https://www.w3.org/TR/CSP3/).
