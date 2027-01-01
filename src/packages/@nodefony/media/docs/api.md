---
title: "La carte des entrées"
lang: fr
module: "@nodefony/media"
topic: media-api
audience: [developer]
tags: [media, api, reference]
tests: none
status: experimental
order: 280
updated: 2026-12-31
source: "nodefony"
---

# La carte des entrées

> Tu sais ce que tu veux faire, mais pas quoi importer : trouve l'entrée, copie l'exemple, puis laisse ton éditeur montrer le reste.

📍 [Média](index.md) › Référence › **La carte des entrées**

## Lexique

| Terme   | Sens                                                        |
| ------- | ----------------------------------------------------------- |
| Entrée  | Une adresse d'import publique, comme `@nodefony/media/web`. |
| Partout | Marche dans la page et sur le serveur.                      |

## Qu'est-ce qu'une entrée ?

La lib est coupée en petites portes, pour que ta page ne charge que ce dont elle se sert. Les signatures complètes sont dans les types installés : ton éditeur les affiche.

| Tu veux…                              | Entrée                                                                 | Où      |
| ------------------------------------- | ---------------------------------------------------------------------- | ------- |
| Mixer du son                          | `/web`                                                                 | page    |
| Lire une vidéo                        | `/web/player/element`                                                  | page    |
| Ouvrir micro, caméra, fichier         | `/web/sources`                                                         | page    |
| Mélanger des images                   | `/web/mixer`                                                           | page    |
| Enregistrer                           | `/web/capture`                                                         | page    |
| Servir un direct ou un enregistrement | `@nodefony/media`                                                      | serveur |
| Lire ou écrire un MP4                 | `/format/mp4/demux`, `/format/mp4/mux`                                 | partout |
| Charger du WebAssembly à toi          | `/runtime`, voir [Réglages et WebAssembly](reglages-et-webassembly.md) | page    |

## La vision de la lib : payer ce qu'on emploie

Trois familles : la page (`/web…`), le serveur (`@nodefony/media` et `/server`), et ce qui marche partout. Un import du serveur ne va jamais dans la page.

## Dans la page

### `@nodefony/media/web`

La console : tranches, bus, sorties, vumètres. Voir [Premier son et console](premier-son-et-console.md).

```ts
import { composeMedia, createConsole } from "@nodefony/media/web";

const media = composeMedia(null); // une fois par page
export const desk = () => {
  const { graph } = media.audio.engine; // `null` avant `unlock()`
  return graph === null ? null : createConsole(graph);
};
```

### `@nodefony/media/web/spatial`

Placer un son autour de l'auditeur. Voir [Placer un son](placer-un-son.md).

```ts
import { createConsole, type IAudioGraph } from "@nodefony/media/web";
import { consolePlacement } from "@nodefony/media/web/spatial";

export const desk = (graph: IAudioGraph) =>
  createConsole(graph, { spatial: consolePlacement });
```

### `@nodefony/media/web/spatial/ku100`

Les filtres du casque, à charger seulement si on écoute en [binaural](binaural.md).

```ts
export const loadDecoder = async () =>
  (await import("@nodefony/media/web/spatial/ku100")).KU100;
```

### `@nodefony/media/web/spatial/ui`

La carte où l'on déplace les sons à la souris ou au clavier.

```ts
import { createPlacementController } from "@nodefony/media/web/spatial/ui";

export const map = (canvas: HTMLCanvasElement) =>
  createPlacementController(
    { canvas },
    {
      mode: { mode: "binaural" },
      sources: [],
      selected: "",
      onPlace: (id, patch) => console.info(id, patch),
    },
  );
```

### `@nodefony/media/web/sources`

Ouvrir micro, caméra, radio, fichier de la même façon. Voir [Les sources](sources.md).

```ts
import { micDriver } from "@nodefony/media/web/sources";

export const drivers = { mic: micDriver("Micros") }; // à donner à `createSources`
```

### `@nodefony/media/web/player/element`

La balise du lecteur. Voir [Le lecteur](lecteur.md).

```ts
import { defineNodefonyPlayer } from "@nodefony/media/web/player/element";

defineNodefonyPlayer();
```

### `@nodefony/media/web/player`

Le même lecteur sans la balise, sur ta propre `<video>`.

```ts
import { createPlayer } from "@nodefony/media/web/player";

export const play = (video: HTMLVideoElement, url: string) =>
  createPlayer(video, { source: { url, live: false } });
```

### `@nodefony/media/web/video`

Désentrelacer une image de diffusion.

```ts
import { deinterlace } from "@nodefony/media/web/video";

export const smooth = (video: HTMLVideoElement, canvas: HTMLCanvasElement) =>
  deinterlace(video, canvas);
```

### `@nodefony/media/web/mixer`

La régie image : couper, fondre, incruster. Voir [La régie image](regie-image.md).

```ts
import { colorBarsSource, createMixer } from "@nodefony/media/web/mixer";

const mixer = await createMixer();
mixer.add("bars", colorBarsSource());
mixer.cutTo("bars");
```

### `@nodefony/media/web/screens`

Envoyer une image sur un autre écran, ou en montrer plusieurs en grille.

```ts
import { openScreens } from "@nodefony/media/web/screens";

export const screens = () => openScreens(); // dans un clic : le navigateur demande l'accord
```

### `@nodefony/media/web/capture`

Enregistrer en MP4. Voir [Enregistrer une prise](enregistrer-une-prise.md).

```ts
import { createMp4Capture, memorySink } from "@nodefony/media/web/capture";

export const take = (node: AudioNode, context: AudioContext) =>
  createMp4Capture({ sink: memorySink(), audio: { node, context } });
```

### `@nodefony/media/web/container`

Jouer un fichier local piste par piste, sans balise vidéo.

```ts
import { openContainerSource } from "@nodefony/media/web/container";

export const tracks = async (file: File, context: AudioContext) =>
  (await openContainerSource(file, { context })).tracks;
```

### `@nodefony/media/web/container/live`

Suivre le son d'un direct lu par une balise, pour le passer au graphe audio.

```ts
import { openLiveAudio } from "@nodefony/media/web/container/live";

export const follow = (element: HTMLVideoElement, context: AudioContext) =>
  openLiveAudio({ context, element });
```

### `@nodefony/media/web/container/waveform`

La forme d'onde d'un fichier, en trois bandes.

```ts
import { computeWaveform } from "@nodefony/media/web/container/waveform";

export const wave = (file: File) => computeWaveform(file, { columns: 800 });
```

### `@nodefony/media/web/clock`

Une horloge commune au son et à l'image, et son affichage en heures, minutes, secondes, images.

```ts
import { createRegie, timecodeOf } from "@nodefony/media/web/clock";

export const clock = (context: AudioContext) =>
  timecodeOf(createRegie(context).now(), 25);
```

## Sur le serveur

### `@nodefony/media`

Les deux services : [servir un direct](servir-un-direct.md), [relire des enregistrements](relire-des-enregistrements.md).

```ts
import type { IMediaLive } from "@nodefony/media";

export const audience = (live: IMediaLive) =>
  live.lives().map((l) => l.present);
```

### `@nodefony/media/server`

Les mêmes briques sans Nodefony : assistant et relais HLS, écriture d'un direct, lecture d'un fichier du disque.

```ts
import { open } from "node:fs/promises";
import { fileByteSource } from "@nodefony/media/server";

export const bytes = async (path: string) =>
  fileByteSource(await open(path, "r"));
```

## Partout

### `@nodefony/media/model`

Les calculs du son et des pistes : décibels, cibles, noms de langues.

```ts
import { TARGET_LUFS, dbToGain } from "@nodefony/media/model";

dbToGain(-6); // environ 0,5
TARGET_LUFS; // -23
```

### `@nodefony/media/format`

Découper un MPEG-TS et écrire des manifestes HLS.

```ts
import { planSegments, vodPlaylist } from "@nodefony/media/format";

const cuts = planSegments(
  [
    { ms: 0, offsetBytes: 0 },
    { ms: 6000, offsetBytes: 940_000 },
  ],
  1_880_000,
  6000,
);
vodPlaylist(cuts, (n) => `${n}.ts`);
```

### `@nodefony/media/format/core`

Le contrat commun des conteneurs : une source d'octets, une cible, des pistes.

```ts
import { bytesSource } from "@nodefony/media/format/core";

export const source = (bytes: Uint8Array) => bytesSource(bytes);
```

### `@nodefony/media/format/mp4/demux`

Lire un MP4 : pistes, durée, échantillons. Voir [Formats et normes](formats-et-normes.md).

```ts
import type { IByteSource } from "@nodefony/media/format/core";
import { Mp4Demuxer } from "@nodefony/media/format/mp4/demux";

export const duration = async (source: IByteSource) =>
  (await new Mp4Demuxer(source).open()).durationS;
```

### `@nodefony/media/format/mp4/mux`

Écrire un MP4 découpé, à partir de données déjà compressées.

```ts
import type { IByteSink } from "@nodefony/media/format/core";
import { Mp4Muxer } from "@nodefony/media/format/mp4/mux";

export const writer = (sink: IByteSink) => new Mp4Muxer(sink); // addTrack, start, write, finish
```

### `@nodefony/media/record`

Déposer un enregistrement par morceaux sur un serveur, avec reprise.

```ts
import { httpTarget, segmentRecorder } from "@nodefony/media/record";

export const recorder = segmentRecorder(httpTarget("/api/takes/42"));
```

### `@nodefony/media/switcher`

La logique de la régie image sans aucune image : utile pour la tester.

```ts
import { Switcher } from "@nodefony/media/switcher";

const switcher = new Switcher();
switcher.add("camera", 0);
switcher.cutTo("camera", 1);
```

### `@nodefony/media/generate`

Fabriquer mires, bruits et signaux de réglage. Voir [Mire et PLUGE](mire-et-pluge.md).

```ts
import { colorBars } from "@nodefony/media/generate";

export const bars = colorBars({ width: 1920, height: 1080 });
```

### `@nodefony/media/testing`

Des signaux et des mesures pour tes propres tests.

```ts
import { maxStep, sine } from "@nodefony/media/testing";

maxStep(sine(440, -20, 1, 48_000)); // le plus grand saut entre deux échantillons
```

## Pièges

- **Importer `/server` ou `@nodefony/media` dans la page** : ces entrées sont faites pour Node.
- **Appeler `composeMedia` deux fois** : une page n'a qu'un moteur de son.
- **Importer un fichier interne de la lib** : seules les entrées de cette page sont publiques, le reste peut bouger.

## Pour aller plus loin

- ⬆️ **Retour** : [Accueil](index.md) · [Installer et ouvrir](installer-et-ouvrir.md) · [Le trajet du signal](trajet-du-signal.md)
