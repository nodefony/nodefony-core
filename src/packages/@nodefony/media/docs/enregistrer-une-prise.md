---
title: "Enregistrer une prise"
lang: fr
module: "@nodefony/media"
topic: media-enregistrer-prise
audience: [developer]
tags: [media, enregistrement, mp4]
tests: none
status: experimental
order: 210
updated: 2026-12-31
source: "web/capture"
---

# Enregistrer une prise

> Tu veux garder ce que tu mixes, son et image, dans un fichier MP4 que tout le monde sait ouvrir.

📍 [Média](index.md) › Image › **Enregistrer une prise**

## Lexique

| Terme  | Sens                                                               |
| ------ | ------------------------------------------------------------------ |
| Prise  | Un enregistrement, du départ à l'arrêt.                            |
| Sortie | Ce que la console envoie dehors, une fois le mélange fait.         |
| Cible  | L'endroit où vont les octets : un fichier, la mémoire, un serveur. |

## Qu'est-ce qu'une prise ?

La lib prend le son d'une **sortie** de la console et l'image de la régie, les compresse dans le navigateur, et écrit un MP4. L'image est facultative.

```mermaid
flowchart LR
  A["Sortie<br/>console"] -- son --> C["Prise"]
  B["Image<br/>régie"] -- image --> C
  C --> D["Fichier"]
  C --> E["Mémoire"]
  C --> F["Serveur,<br/>par morceaux"]
```

## La vision de la lib : on enregistre la sortie

Tu enregistres ce qui sort du mélange, jamais une source qui y entre : le fichier contient alors ce que ton public a vu et entendu.

### En code

```ts
import type { IConsole } from "@nodefony/media/web";
import { createMp4Capture, memorySink } from "@nodefony/media/web/capture";

export async function record(
  desk: IConsole,
  context: AudioContext,
  video: HTMLCanvasElement,
) {
  const out = desk.addOutput("take", {
    source: "master",
    destination: { kind: "stream" },
    format: "stereo",
  });
  const sink = memorySink();
  const capture = createMp4Capture({
    sink,
    audio: { node: out.output, context },
    video,
  });
  await capture.start();
  return async (): Promise<Blob> => {
    await capture.stop();
    return sink.blob();
  };
}
```

Le `context` est `media.audio.engine.session.context`. La fonction rendue arrête la prise et donne le fichier. Tu dois pouvoir l'ouvrir dans ton lecteur habituel, son et image calés.

### Choisir la cible

| Cible                     | Pour                                         | Limite                                            |
| ------------------------- | -------------------------------------------- | ------------------------------------------------- |
| `memorySink()`            | Une prise courte, partout                    | 256 Mio par défaut                                |
| `fileSystemSink(handle)`  | Une prise plus longue, sur le disque         | Chrome et Edge ; rien sur le disque avant l'arrêt |
| `segmentRecorder(target)` | Une prise longue, envoyée au fur et à mesure | Il te faut un serveur qui accepte les dépôts      |

Pour le disque, demande l'emplacement dans le geste avec `showSaveFilePicker`, puis passe sa poignée à `fileSystemSink`. Pour le serveur :

```ts
import { httpTarget, segmentRecorder } from "@nodefony/media/record";
import { createMp4Capture } from "@nodefony/media/web/capture";

export function recordToServer(
  node: AudioNode,
  context: AudioContext,
  video: HTMLCanvasElement,
) {
  const sink = segmentRecorder(httpTarget("/api/takes/42"), {
    onState: (state) =>
      console.info(state.segments, state.sent, state.retrying),
  });
  return createMp4Capture({
    sink,
    segmentSeconds: 6,
    audio: { node, context },
    video,
  });
}
```

Chaque morceau de 6 s part en `PUT` dès qu'il est fermé. Une coupure du réseau est rattrapée ; une page fermée ne perd que la fin.

### Pendant la prise

- `capture.addCue("Bonjour")` ajoute un sous-titre, si tu as donné `text: { language: "fra", label: "Français" }` au départ.
- `capture.setVideo(other)` change d'image sans trou ; `null` la fige, le son continue.
- `capture.seconds` et `capture.bytes` : de quoi afficher un compteur.

### Lire le bilan

| Champ de `stop()` | Bon signe                                                         |
| ----------------- | ----------------------------------------------------------------- |
| `droppedFrames`   | Zéro, ou presque.                                                 |
| `repeatedFrames`  | Il ne monte pas pendant que l'image bouge.                        |
| `restarts`        | Zéro : l'encodeur n'a pas été relancé.                            |
| `audioCodec`      | `mp4a.40.2` (AAC), ou `opus` si le navigateur n'encode pas l'AAC. |

## Pièges

- **Fermer la page** : vers un fichier ou la mémoire, la prise est perdue tant que tu n'as pas appelé `stop()`.
- **Partir sans image** : on ne peut plus en ajouter ensuite.
- **Changer d'onglet** : dans Firefox, l'image d'une vidéo se fige ; Chrome continue.
- **Changer de taille d'image** : la nouvelle est mise au cadre de départ, avec des bandes noires.
- **Un refus** lève `CaptureError`, avec `reason` : `unsupported`, `video`, `origin`, `state`, `encoder` ou `empty`. `origin` : l'image vient d'un autre site qui n'autorise pas ta page.
- **Un disque bloqué** : au-delà de 200 Mo en attente d'écriture, la prise s'arrête avec une `FormatError`, `reason` `limit`. Ce n'est pas une limite de taille : une cible qui suit enregistre sans borne. Vers un fichier, rien n'est sur le disque tant que la cible ne répond pas ; pour une longue prise, préfère les segments.

## Pour aller plus loin

- ⬆️ **Retour** : [Accueil](index.md) · [La régie image](regie-image.md) · [Écoutes et sorties](ecoutes-et-sorties.md)
- L'encodage dans le navigateur : [WebCodecs](https://www.w3.org/TR/webcodecs/).
