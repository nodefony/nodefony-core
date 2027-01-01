---
title: "Servir un direct"
lang: fr
module: "@nodefony/media"
topic: media-servir-direct
audience: [developer]
tags: [media, serveur, direct, hls, ffmpeg]
tests: none
status: experimental
order: 240
updated: 2026-12-31
source: "nodefony/service"
---

# Servir un direct

> Une caméra ou un logiciel de diffusion envoie un flux à ton serveur, et tu veux le montrer dans une page, sans laisser tourner un encodeur que personne ne regarde.

📍 [Média](index.md) › Serveur › **Servir un direct**

## Lexique

| Terme          | Sens                                                                    |
| -------------- | ----------------------------------------------------------------------- |
| Producteur     | Ton code qui lance l'encodeur et dit où sont les morceaux.              |
| Groupe         | Une famille de directs qui partagent un producteur et une limite.       |
| Spectateur     | Une page qui lit, reconnue par un identifiant qu'elle tire elle-même.   |
| Délai de grâce | Le temps pendant lequel le direct reste ouvert après le dernier départ. |

## Qu'est-ce que le service des directs ?

Il ouvre un direct au premier spectateur, le partage entre tous, le relance s'il tombe, et le ferme quand plus personne ne regarde. **ffmpeg n'est pas livré** : tu l'installes, et c'est ton code qui le lance.

```mermaid
sequenceDiagram
  participant P as Page
  participant C as Ta route
  participant S as Service
  participant F as ffmpeg
  P->>C: index.m3u8
  C->>C: contrôle des droits
  C->>S: respond
  S->>F: start (1er spectateur)
  F-->>S: premiers morceaux
  S-->>P: manifeste
  P->>C: morceaux, en boucle
  Note over P,S: plus personne, 20 s
  S->>F: stop
```

## La vision de la lib : elle compte, tu décides

| La lib fait                        | Ton application fait                      |
| ---------------------------------- | ----------------------------------------- |
| Ouvrir, partager, relancer, fermer | Écrire la route                           |
| Compter les spectateurs            | Contrôler les droits, **avant** `respond` |
| Réécrire le manifeste              | Lancer et arrêter ffmpeg                  |
| Limiter le nombre de directs       | Choisir les sources permises              |

### 1. La configuration

```js
use("@nodefony/media", { live: { maxLives: 8, graceMs: 20000 } }),
```

Huit directs ouverts en tout et 20 s de grâce : ce sont les valeurs par défaut.

### 2. Le producteur

```ts
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IMediaLiveProcess, IMediaLiveRun } from "@nodefony/media";

export async function startEncoder(
  input: string,
  run: IMediaLiveRun,
): Promise<IMediaLiveProcess> {
  const dir = await mkdtemp(join(tmpdir(), "live-"));
  const encoder = spawn(
    "ffmpeg",
    [
      ...["-nostdin", "-loglevel", "warning", "-i", input, "-c", "copy"],
      ...["-f", "hls", "-hls_time", "2", "-hls_list_size", "6"],
      ...["-hls_flags", "delete_segments+omit_endlist+temp_file"],
      ...["-start_number", String(run.startNumber)],
      ...["-hls_segment_filename", join(dir, "seg_%05d.ts")],
      join(dir, "live.m3u8"),
    ],
    { stdio: "ignore" },
  );
  const exited = once(encoder, "exit").catch(() => undefined);
  void exited.then(() => run.end({ reason: "source interrompue" }));
  return {
    source: {
      playlist: "live.m3u8",
      read: (name) => readFile(join(dir, name)).catch(() => null),
    },
    stop: async () => {
      encoder.kill("SIGTERM");
      await exited;
    },
    clear: () => rm(dir, { recursive: true, force: true }),
  };
}
```

- `run.startNumber` : après une relance, les numéros continuent. Sans lui, le lecteur se bloque.
- `run.end` : dit que l'encodeur est sorti ; le service le relance, puis abandonne après quatre échecs.
- `stop` attend la vraie sortie, sinon la source reste occupée.

### 3. Le service

```ts
import { Service, injectable } from "nodefony";
import type { Module } from "nodefony";
import type {
  IMediaLive,
  IMediaLiveProcess,
  IMediaLiveRun,
} from "@nodefony/media";
import type { HlsQuery, IHlsReply } from "@nodefony/media/server";

declare function startEncoder(
  input: string,
  run: IMediaLiveRun,
): Promise<IMediaLiveProcess>; // étape 2

const INPUTS = new Map([["stage", "rtmp://127.0.0.1:1935/live/stage"]]);

@injectable()
export class StageLiveService extends Service {
  private live!: IMediaLive;

  constructor(private readonly module: Module) {
    super(
      "stageLive",
      module.container ?? undefined,
      module.notificationsCenter,
    );
  }

  init(): Promise<this> {
    // `onBoot` : l'application démarre, le service média est prêt.
    this.module.hookKernel("onBoot", () => {
      const live = this.get<IMediaLive>("mediaLive");
      if (!live) throw new Error("@nodefony/media n'est pas chargé");
      this.live = live;
      live.register("stage", {
        open: (id) => {
          const input = INPUTS.get(id); // jamais une adresse venue de la page
          return input === undefined
            ? null // 404
            : { start: (run) => startEncoder(input, run) };
        },
      });
    });
    return Promise.resolve(this);
  }

  respond(id: string, file: string, query: HlsQuery): Promise<IHlsReply> {
    return this.live.respond("stage", id, file, query);
  }
}
```

### 4. La route

```ts
import {
  Controller,
  Param,
  Query,
  controller,
  route,
} from "@nodefony/framework";
import type { ContextType } from "@nodefony/http";
import { Inject } from "nodefony";
import type { HlsQuery, IHlsReply } from "@nodefony/media/server";

interface IStageLive {
  respond(id: string, file: string, query: HlsQuery): Promise<IHlsReply>;
}

@controller("/api/live")
export class StageLiveController extends Controller {
  constructor(
    context: ContextType,
    @Inject("StageLiveService") private readonly lives: IStageLive,
  ) {
    super("stage-live", context);
  }

  @route("stage-live-hls", { path: "/{id}/{file}", method: "GET" })
  async hls(
    @Param("id") id: string,
    @Param("file") file: string,
    @Query("viewer") viewer?: string,
    @Query("paff") paff?: string,
    @Query("entry") entry?: string,
    @Query("at") at?: string,
  ) {
    // Contrôle les droits ICI : la ligne suivante peut lancer un encodeur.
    const reply = await this.lives.respond(id, file, {
      viewer,
      paff,
      entry,
      at,
    });
    if (reply.status === 200 && typeof reply.body !== "string")
      return this.renderBytes(reply.body, reply.headers);
    return new Response(reply.body, {
      status: reply.status,
      headers: reply.headers,
    });
  }
}
```

### 5. La page

```ts
import type { INodefonyPlayerElement } from "@nodefony/media/web/player/element";

export function watchStage(player: INodefonyPlayerElement): void {
  player.live = true;
  player.entry = true;
  player.src = `/api/live/stage/index.m3u8?viewer=${crypto.randomUUID()}`;
}
```

Tu dois voir l'image après environ cinq secondes, le temps que deux morceaux de 2 s soient prêts. Ouvre une seconde page : elle rejoint le même encodeur. Tue ffmpeg : la page garde ses derniers morceaux, un autre encodeur part, et la numérotation continue. Ferme tout : ffmpeg s'arrête une vingtaine de secondes plus tard.

### Ce que ta route répond

| Code | Sens                                                                 |
| ---- | -------------------------------------------------------------------- |
| 404  | Direct inconnu : `open` a rendu `null`.                              |
| 502  | Abandonné : la source a échoué trop de fois.                         |
| 503  | Complet, ou relance sans rien encore à servir : le lecteur réessaie. |
| 504  | Pas prêt à temps.                                                    |

`lives()` rend l'état de chaque direct ouvert ; affiche `present`, le nombre de spectateurs réellement là.

## Pièges

- **Prendre le service trop tôt** : prends-le au démarrage par `this.get`, dans l'événement `onBoot`, comme à l'étape 3. Une méthode nommée `onBoot` n'est jamais appelée ; dans la classe de l'application, c'est `onKernelBoot`.
- **Oublier `viewer`** : le service ne sait plus qui regarde ; un morceau demandé ne compte plus comme une présence, seul le manifeste compte.
- **Une adresse de source prise dans la requête** : n'importe qui ferait ouvrir n'importe quoi à ton serveur. Garde une liste.
- **`-c copy` ne répare rien** : si la source ne se lit pas, voir [Une vidéo ne se lit pas](video-qui-ne-se-lit-pas.md).
- **Un spectateur en longue pause** ne demande plus rien : appelle `touch` pour lui, ou accepte la fermeture.
- **Pas fourni** : la réception du flux elle-même (ffmpeg ou ton serveur de diffusion s'en charge), et le HLS à faible latence.

## Pour aller plus loin

- ⬆️ **Retour** : [Le lecteur](lecteur.md) · [Relire des enregistrements](relire-des-enregistrements.md) · [Diagnostiquer](diagnostiquer.md)
- Le format HLS : [RFC 8216](https://www.rfc-editor.org/info/rfc8216).
