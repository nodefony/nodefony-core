---
title: "Le lecteur"
lang: fr
module: "@nodefony/media"
topic: media-lecteur
audience: [developer]
tags: [media, lecteur, hls, video]
tests: none
status: experimental
order: 220
updated: 2026-12-31
source: "web/player"
---

# Le lecteur

> Tu veux montrer une vidéo ou un direct dans ta page, sans écrire un lecteur : une balise suffit.

📍 [Média](index.md) › Lecture › **Le lecteur**

## Lexique

| Terme  | Sens                                                                               |
| ------ | ---------------------------------------------------------------------------------- |
| HLS    | Une vidéo découpée en petits morceaux, listés dans un manifeste `.m3u8`.           |
| Direct | Une vidéo sans fin : le manifeste s'allonge pendant que tu regardes.               |
| Moteur | Ce qui charge la vidéo : hls.js, le HLS natif du navigateur, ou un simple fichier. |

## Qu'est-ce que le lecteur ?

C'est la balise `<nodefony-player>`. Elle lit un fichier MP4 ou un flux HLS, et se pilote comme une balise vidéo ordinaire : `play()`, `pause()`, `currentTime`, `volume`.

```html
<nodefony-player src="/media/intro.mp4" controls></nodefony-player>
<nodefony-player
  src="/api/live/stage/index.m3u8"
  live
  entry
  controls
></nodefony-player>
```

Tu dois voir l'image et les commandes. Sans `controls`, tu n'as que l'image : à toi de dessiner les boutons.

### En code

```ts
import { defineNodefonyPlayer } from "@nodefony/media/web/player/element";

defineNodefonyPlayer(); // déclare la balise, une fois ; l'import seul ne fait rien

export function show(host: HTMLElement, url: string): void {
  const player = document.createElement("nodefony-player");
  player.controls = true;
  player.src = url;
  player.addEventListener("error", (e) => console.warn(e.detail.reason));
  host.append(player);
}
```

Pour un flux HLS, tu n'as rien à installer : `hls.js` vient avec le module. La page ne le télécharge qu'au premier lecteur qui en a besoin.

## La vision de la lib : une balise, trois moteurs

```mermaid
flowchart LR
  A["Adresse<br/>de la vidéo"] --> B{"Manifeste<br/>HLS ?"}
  B -- non --> C["Moteur<br/>fichier"]
  B -- oui --> D{"hls.js<br/>possible ?"}
  D -- oui --> E["Moteur<br/>hls.js"]
  D -- non --> F["HLS natif<br/>du navigateur"]
```

Tu n'as rien à choisir. Safari sur Mac passe aussi par hls.js ; le HLS natif ne sert que là où hls.js ne peut pas tourner.

### Les réglages de la balise

| Attribut     | Effet                                                                           |
| ------------ | ------------------------------------------------------------------------------- |
| `live`       | La source est un direct.                                                        |
| `entry`      | Demande au serveur un premier morceau réparé, pour démarrer vite et proprement. |
| `autoplay`   | Essaie de démarrer seul. Le navigateur peut refuser.                            |
| `muted`      | Démarre sans le son.                                                            |
| `audio-lang` | La langue préférée, par exemple `fr`.                                           |
| `keep-frame` | Garde la dernière image pendant un changement d'adresse.                        |

### Démarrer sans être bloqué

Un navigateur refuse souvent un son que personne n'a demandé. Démarre alors en muet, et montre un bouton pour remettre le son.

```ts
import type { INodefonyPlayerElement } from "@nodefony/media/web/player/element";

export async function start(
  player: INodefonyPlayerElement,
  soundButton: HTMLButtonElement,
): Promise<void> {
  try {
    await player.play();
  } catch (e) {
    if (!(e instanceof DOMException && e.name === "NotAllowedError")) throw e;
    player.muted = true;
    soundButton.hidden = false;
    await player.play();
  }
}
```

### Langue, sous-titres, direct

- **Langue** : `player.setAudioTrack("fr")`. Le son se coupe environ 0,4 s, l'image continue. Les pistes sont dans `player.state?.audioTracks`.
- **Sous-titres** : `player.setTextTrack("fr")`, ou `null` pour les retirer. Seuls ceux d'un fichier MP4 sont lus, pas encore ceux d'un flux HLS.
- **Pause d'un direct** : `player.options = { timeshift: 60 }` avant `src` garde 60 s derrière toi, avec hls.js seulement.
- **Longue pause** : `suspend()` arrête de charger, `reload()` reprend. **Revenir au direct** : `seekToLive()`.

### Quand ça casse

Le lecteur réessaie seul, cinq fois par défaut, puis envoie `error` avec une raison.

| `reason`      | Ce que tu peux dire à la personne                                  |
| ------------- | ------------------------------------------------------------------ |
| `network`     | La vidéo ne se charge pas : réseau, adresse, ou hls.js pas chargé. |
| `unsupported` | Ce navigateur ne sait pas lire cette vidéo.                        |
| `decode`      | L'image ou le son est illisible.                                   |
| `no-picture`  | Le flux arrive, mais aucune image ne sort.                         |
| `stalled`     | La lecture n'avance plus.                                          |

Un bouton « Réessayer » appelle `player.reload()`.

## Pièges

- **Le son dans la console** : branche `player.video` après l'événement `firstframe`. Avec le HLS natif, le son ne peut pas passer par la console.
- **Une autre origine** : le serveur doit autoriser ta page (CORS), sur le manifeste et sur chaque morceau.
- **Pas pris en charge** : DASH et les vidéos protégées (DRM).
- **Pas essayé** : le plein écran et le son sur un iPhone à jour.

## Pour aller plus loin

- ⬆️ **Retour** : [Accueil](index.md) · [Une vidéo ne se lit pas](video-qui-ne-se-lit-pas.md) · [Servir un direct](servir-un-direct.md)
- Le format HLS : [RFC 8216](https://www.rfc-editor.org/info/rfc8216).
