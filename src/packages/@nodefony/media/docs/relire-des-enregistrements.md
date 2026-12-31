---
title: "Relire des enregistrements"
lang: fr
module: "@nodefony/media"
topic: media-relire-enregistrements
audience: [developer]
tags: [media, serveur, enregistrement, hls]
tests: none
status: experimental
order: 250
updated: 2026-12-31
source: "nodefony/service"
---

# Relire des enregistrements

> Tu as des heures de vidéo sur ton serveur, et tu veux y sauter n'importe où, tout de suite, sans les convertir.

📍 [Média](index.md) › Serveur › **Relire des enregistrements**

## Lexique

| Terme        | Sens                                                                    |
| ------------ | ----------------------------------------------------------------------- |
| MPEG-TS      | Le format `.ts` des enregistreurs et de la diffusion.                   |
| Index        | La liste des images clés : leur instant, et leur place dans le fichier. |
| Bibliothèque | Une famille d'enregistrements servie de la même façon.                  |

## Qu'est-ce que la relecture ?

Le service lit un seul gros fichier `.ts` et le présente au lecteur comme une suite de petits morceaux. Rien n'est converti ni copié sur le disque.

| Ton fichier      | Ce qu'il te faut                                                          |
| ---------------- | ------------------------------------------------------------------------- |
| `.ts` ou `.m2ts` | Le service de cette page, et un index.                                    |
| `.mp4`           | Rien de tout cela : dans ta route, `return this.renderMediaStream(file)`. |

```mermaid
sequenceDiagram
  participant P as Page
  participant C as Ta route
  participant S as Service
  participant F as Fichier
  P->>C: index.m3u8
  C->>C: contrôle des droits
  C->>S: respond
  S-->>P: liste des morceaux
  P->>C: saut : 420.ts
  C->>S: respond
  S->>F: lit ces octets
  S-->>P: le morceau
```

## La vision de la lib : le fichier reste entier

La lib découpe à la demande. Ton application dit où est le fichier, fournit l'index, écrit la route et contrôle les droits **avant** `respond`.

### 1. Fabriquer l'index

La lib ne le fabrique pas. Si ton enregistreur ne le donne pas, `ffprobe` (non livré) le tire du fichier ; fais-le une fois, puis garde le résultat.

```ts
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { IKeyframe } from "@nodefony/media/format";

export async function indexOf(path: string): Promise<IKeyframe[]> {
  const { stdout } = await promisify(execFile)(
    "ffprobe",
    [
      ...["-v", "error", "-select_streams", "v:0", "-of", "csv=p=0"],
      ...["-show_entries", "packet=pts_time,pos,flags", path],
    ],
    { maxBuffer: 1 << 28 },
  );
  const keys = stdout
    .split("\n")
    .map((line) => line.split(","))
    .filter((row) => row[2]?.startsWith("K"));
  const first = Number(keys[0]?.[0]);
  return keys.map(([time, pos]) => ({
    ms: Math.round((Number(time) - first) * 1000),
    offsetBytes: Number(pos),
  }));
}
```

### 2. Déclarer la bibliothèque

```ts
import { open } from "node:fs/promises";
import { Service, injectable } from "nodefony";
import type { Module } from "nodefony";
import type { IMediaRecordings } from "@nodefony/media";
import type { IKeyframe } from "@nodefony/media/format";
import { fileByteSource } from "@nodefony/media/server";
import type { HlsQuery, IHlsReply } from "@nodefony/media/server";

interface IRecording {
  readonly path: string;
  readonly keyframes: readonly IKeyframe[];
}

@injectable()
export class ArchiveService extends Service {
  readonly catalog = new Map<string, IRecording>();
  private recordings!: IMediaRecordings;

  constructor(private readonly module: Module) {
    super("archive", module.container ?? undefined, module.notificationsCenter);
  }

  init(): Promise<this> {
    // `onBoot` : l'application démarre, le service média est prêt.
    this.module.hookKernel("onBoot", () => {
      const recordings = this.get<IMediaRecordings>("mediaRecordings");
      if (!recordings) throw new Error("@nodefony/media n'est pas chargé");
      this.recordings = recordings;
      recordings.register("archive", {
        open: async (id) => {
          const recording = this.catalog.get(id);
          if (recording === undefined) return null; // 404
          const handle = await open(recording.path, "r");
          return {
            bytes: await fileByteSource(handle),
            keyframes: recording.keyframes,
            packet: 188, // 192 pour un .m2ts
            close: () => handle.close(),
          };
        },
      });
    });
    return Promise.resolve(this);
  }

  respond(id: string, file: string, query: HlsQuery): Promise<IHlsReply> {
    return this.recordings.respond("archive", id, file, query);
  }
}
```

La route est celle de [Servir un direct](servir-un-direct.md), sur `/api/archive` et sans `viewer`.

### 3. La page

```html
<nodefony-player
  src="/api/archive/42/index.m3u8"
  entry
  controls
></nodefony-player>
```

Tu dois voir la durée totale dès le départ, et l'image juste après un saut. Le premier morceau dure environ 2 s pour démarrer vite, les suivants environ 6 s ; ces durées se règlent :

```js
use("@nodefony/media", { recordings: { firstSegmentMs: 2000, segmentMs: 6000 } }),
```

### Une image que Chrome ne lit pas

Certains enregistrements de diffusion sont en PAFF, que Chrome n'affiche pas. Le service le détecte. Donne à `register` une fonction `reencode` qui rend la version convertie par **ton** ffmpeg : elle sert aux navigateurs qui en ont besoin, l'original aux autres. Sans elle, tous reçoivent l'original.

## Pièges

- **Oublier `close`** : chaque enregistrement lu laisserait un fichier ouvert sur ton serveur. Le service l'appelle quand plus personne ne lit.
- **Un index d'un autre fichier** : les sauts tombent à côté. Refais-le si le fichier change, puis appelle `forget("archive", id)`.
- **Réécrire les en-têtes de cache** : ceux de la réponse sont déjà les bons.
- **Un fichier effacé** : la page reçoit un 502, la vraie cause est dans le journal du serveur.
- **Des images clés trop rares** : un morceau ne peut commencer que sur l'une d'elles.

## Pour aller plus loin

- ⬆️ **Retour** : [Servir un direct](servir-un-direct.md) · [Le lecteur](lecteur.md) · [Une vidéo ne se lit pas](video-qui-ne-se-lit-pas.md)
- Le format MPEG-TS : [ISO/IEC 13818-1](https://www.iso.org/standard/91403.html).
