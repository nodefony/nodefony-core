---
title: "Diagnostiquer"
lang: fr
module: "@nodefony/media"
topic: media-diagnostiquer
audience: [developer]
tags: [media, depannage, mesure]
tests: none
status: experimental
order: 270
updated: 2026-12-31
source: "skill/scripts"
---

# Diagnostiquer

> Ça ne marche pas, et tu ne sais pas si la faute est au fichier, au serveur ou à la page : pars de ce que tu constates.

📍 [Média](index.md) › Référence › **Diagnostiquer**

## Lexique

| Terme    | Sens                                                              |
| -------- | ----------------------------------------------------------------- |
| Symptôme | Ce que tu vois ou entends, pas ce que tu supposes.                |
| CORS     | L'accord qu'un autre site donne à ta page pour lire ses fichiers. |
| CSP      | La liste de ce que ta propre page a le droit de charger.          |

## Qu'est-ce qu'un bon diagnostic ?

Une mesure à chaque étape, dans l'ordre du trajet : le fichier, puis le serveur, puis la page. La première étape fausse est la bonne.

```mermaid
flowchart LR
  A["Fichier<br/>probe"] --> B["Morceaux<br/>decode-check"]
  B --> C["Serveur<br/>hls-check"]
  C --> D["Page<br/>console"]
  D --> E["Niveaux<br/>levels"]
```

## La vision de la lib : mesurer avant de corriger

Les outils sont livrés avec la lib, dans un dossier un peu long ; range-le dans une variable.

```bash
S=node_modules/@nodefony/media/skills/nodefony-media/scripts
node $S/probe.mjs video.ts
node $S/decode-check.mjs segment.ts --strict
node $S/hls-check.mjs https://example.org/live/index.m3u8 --live 2 --origin https://app.example.org
node $S/levels.mjs prise.mp4
```

| Outil              | Il dit                                                     | Il lui faut     |
| ------------------ | ---------------------------------------------------------- | --------------- |
| `probe.mjs`        | Ce que contient le fichier, et ce qui gênera un navigateur | ffmpeg, ffprobe |
| `decode-check.mjs` | Si un morceau se décode vraiment                           | ffmpeg, ffprobe |
| `hls-check.mjs`    | Si le serveur sert un HLS correct, droits d'accès compris  | rien            |
| `levels.mjs`       | L'intensité et les crêtes                                  | ffmpeg          |

Le code de sortie : `0` mesuré (lis quand même `warnings`), `1` défaut trouvé, `2` mauvais appel ou outil absent. Si ffmpeg n'est pas dans le chemin, donne `NF_FFMPEG_PATH` et `NF_FFPROBE_PATH`.

### Pas de son

| Vérifie                               | Si c'est ça                                                                   |
| ------------------------------------- | ----------------------------------------------------------------------------- |
| Le son est-il débloqué ?              | Appelle `unlock()` dans un clic.                                              |
| Le branchement est-il refusé ?        | Lis `reason`, ci-dessous.                                                     |
| Le vumètre de la tranche bouge-t-il ? | Oui : cherche après la tranche (fader, coupure, sortie). Non : cherche avant. |

```ts
import { MediaRouteError, composeMedia } from "@nodefony/media/web";

const media = composeMedia(null); // une seule fois par page

export async function diagnose(video: HTMLVideoElement): Promise<string> {
  const session = await media.audio.engine.session.unlock(); // DANS un clic
  if (session !== "running") return `son bloqué : ${session}`;
  try {
    media.audio.attach(video, "cors");
    return "branché";
  } catch (e) {
    if (e instanceof MediaRouteError) return e.reason;
    throw e;
  }
}
```

| `reason`     | Remède                                                                            |
| ------------ | --------------------------------------------------------------------------------- |
| `not-cors`   | Autorise ta page sur le serveur de la vidéo, et mets `crossorigin` sur la balise. |
| `native-hls` | Le HLS natif garde son son : la console ne peut pas le prendre.                   |
| `not-ready`  | Attends la première image avant de brancher.                                      |

### Écran noir, image figée, direct coupé

| Symptôme                              | Premier geste                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------- |
| Écran noir dès le départ              | `probe.mjs` sur la source, puis les messages CSP de la console.                       |
| L'image se fige et le son aussi       | Le contexte audio est suspendu : `unlock()` dans un clic.                             |
| L'image se fige, page en arrière-plan | Normal : le navigateur économise.                                                     |
| Le direct se ferme pendant une pause  | La page ne demande plus rien : `touch`, voir [Servir un direct](servir-un-direct.md). |
| Le démarrage est lent                 | Lis `player.state?.timeline`, ci-dessous.                                             |
| La mesure LUFS ne démarre pas         | Il faut HTTPS (ou `localhost`), et une CSP qui laisse charger son module.             |

`timeline` donne quatre temps depuis le départ, en millisecondes : `manifestMs`, `segmentMs`, `bufferedMs`, `firstFrameMs`. Le plus grand saut entre deux désigne le coupable : le serveur avant `segmentMs`, le décodage après `bufferedMs`.

## Pièges

- **Corriger avant de mesurer** : deux changements à la fois, et tu ne sais plus lequel a compté.
- **Une sortie `0` lue trop vite** : elle veut dire « mesuré », pas « parfait ».
- **Tester sans vrai clic** : un script qui clique à ta place ne débloque pas toujours le son.
- **Essayer sur `localhost` seulement** : HTTPS, CORS et CSP ne s'y comportent pas comme en ligne.

## Pour aller plus loin

- ⬆️ **Retour** : [Accueil](index.md) · [Une vidéo ne se lit pas](video-qui-ne-se-lit-pas.md) · [Niveaux et vumètres](niveaux-et-vumetres.md)
- ffmpeg et ffprobe : [ffmpeg.org](https://ffmpeg.org/).
