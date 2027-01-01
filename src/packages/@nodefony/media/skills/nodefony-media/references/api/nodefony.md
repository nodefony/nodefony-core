# API — `@nodefony/media` : le module Nodefony et ses deux services

> Serveur (Node, Nodefony). Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées.
> Les signatures sont relevées sur le source : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/types/`) et cette page se corrige.

L'entrée `@nodefony/media` (sans sous-chemin) est la **moitié serveur** : un module Nodefony qui
range deux services dans le conteneur. C'est par eux qu'une application Nodefony sert un direct ou
relit un enregistrement — pas en réécrivant un service autour de `createHlsLiveRelay` ou de
`createHlsAssistant` (`@nodefony/media/server`, [`server.md`](server.md)), qui restent là pour un
serveur sans Nodefony.

| Service (classe)         | Nom dans le conteneur | Contrat            | Ce qu'il tient                                                                                           |
| ------------------------ | --------------------- | ------------------ | -------------------------------------------------------------------------------------------------------- |
| `MediaLiveService`       | `mediaLive`           | `IMediaLive`       | un direct par clé, partagé entre spectateurs : ouverture, présence, places, relance, abandon, arrêt      |
| `MediaRecordingsService` | `mediaRecordings`     | `IMediaRecordings` | la relecture HLS d'enregistrements MPEG-TS, par bibliothèques nommées, au contrat de `<nodefony-player>` |

Prends le service **au démarrage**, par son nom d'instance : `this.get<IMediaLive>("mediaLive")` (le
type vient de `@nodefony/media`, par `import type`). Une page n'importe JAMAIS `@nodefony/media` sans
sous-chemin : c'est du code serveur.

| Où tu l'écris                        | Ce qui est appelé au démarrage                           |
| ------------------------------------ | -------------------------------------------------------- |
| dans un service de l'application     | l'événement : `module.hookKernel("onBoot", () => { … })` |
| dans la classe de l'app ou du module | la méthode `onKernelBoot()` ; rends `this` à la fin      |

Une méthode nommée `onBoot` n'est jamais appelée, sans un message. Dans `init()` d'un service de
l'application, `get` peut encore rendre `null`. Il rend aussi `null` pour un nom de classe
(`get("MediaLiveService")`) : le code compile et tombe au démarrage.

## Qui fait quoi

| Le service du module                                                                                    | Ton application                                                            |
| ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| un direct par `(groupe, id)`, ouvert à la première demande, partagé ensuite                             | ce qui PRODUIT les fichiers : la commande de l'encodeur, la réception      |
| la présence d'un spectateur, prouvée par ses requêtes ; l'arrêt quand plus personne (`graceMs`)         | les droits : contrôlés dans le contrôleur AVANT `respond` ou `open`        |
| le nombre de directs à la fois (`maxLives`, par groupe et en tout), la place rendue d'un direct déserté | le nom des directs, leur liste                                             |
| l'encodeur sorti ou muet : relancé, numérotation continuée ; abandon après `maxFailures`, avec raison   | tout réglage d'une machine (cœurs, priorité, dossier)                      |
| l'arrêt de tout quand l'application s'arrête                                                            | où sont les enregistrements (`open`), leur version ré-encodée (`reencode`) |

Le service ne lance aucun programme, n'écrit aucun dossier, ne déclare aucune route.

## La configuration du module

Dans `nodefony.config.ts`, deux clés (toutes les valeurs ont un défaut ; les durées sont en ms) :

```js
use("@nodefony/media", {
  live: { maxLives: 8, graceMs: 20000 },
  recordings: { segmentMs: 6000 },
}),
```

| Clé `live`       | Défaut | Rôle                                                                                                 |
| ---------------- | ------ | ---------------------------------------------------------------------------------------------------- |
| `maxLives`       | 8      | directs ouverts à la fois, tous groupes compris                                                      |
| `graceMs`        | 20 000 | sans aucune requête depuis ce délai, un direct s'arrête                                              |
| `freshMs`        | 6 000  | un spectateur silencieux depuis ce délai ne retient plus sa place quand elles sont toutes prises     |
| `openingMs`      | 25 000 | un producteur sans premier segment après ce délai est relancé                                        |
| `silentMs`       | 5 000  | plus AUCUNE liste n'avance : relancé ; jamais plus tôt que 1,5 fois la durée cible (RFC 8216 §6.2.1) |
| `stallMs`        | 12 000 | la liste principale n'avance plus, les autres oui : relancé                                          |
| `maxFailures`    | 4      | échecs de suite tolérés ; au suivant, le direct est abandonné                                        |
| `restartDelayMs` | 1 000  | attente avant une relance, multipliée par le nombre d'échecs de suite                                |
| `stopMs`         | 5 000  | attente au plus de l'arrêt d'un producteur avant d'ouvrir le suivant                                 |
| `tickMs`         | 2 000  | intervalle de surveillance                                                                           |
| `readySegments`  | 2      | segments exigés avant la première réponse                                                            |
| `readyMs`        | 20 000 | attente au plus de cette première réponse                                                            |
| `pollMs`         | 250    | intervalle de relecture pendant cette attente                                                        |

Chaque durée se règle aussi **par groupe**, dans `register` (sauf `maxLives` global, `stopMs`,
`tickMs`). Clés de `recordings` (défauts de chaque bibliothèque) : `segmentMs` (6 000),
`firstSegmentMs` (2 000 : court, l'image vient plus vite), `keep` (4 relectures gardées ouvertes),
`prefetch` (`true` : lire d'avance le segment suivant). Les schémas : `mediaLiveConfigSchema`,
`mediaRecordingsConfigSchema` (types `IMediaLiveConfig`, `IMediaRecordingsConfig`). Une clé
inconnue est refusée au démarrage.

## Servir un direct : `MediaLiveService`

Un **groupe** par sorte de directs, déclaré une fois au démarrage ; l'application en fournit le
**producteur** : ce qui écrit les listes et les segments HLS (un encodeur, une réception).

```ts
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Service, injectable } from "nodefony";
import type { Module } from "nodefony";
import type {
  IMediaLive,
  IMediaLiveProcess,
  IMediaLiveProducer,
  IMediaLiveRun,
} from "@nodefony/media";
import type { HlsQuery, IHlsReply } from "@nodefony/media/server";

/** Les directs de TON application : d'où vient chacun (`null` : inconnu). */
const INPUTS: Readonly<Record<string, string>> = {
  stage: "rtmp://127.0.0.1:1935/live/stage",
};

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

  /** Une fois, au démarrage : le groupe et son producteur. */
  init(): Promise<this> {
    this.module.hookKernel("onBoot", () => {
      const live = this.get<IMediaLive>("mediaLive");
      if (!live) throw new Error("@nodefony/media n'est pas chargé");
      this.live = live;
      live.register("stage", {
        open: (id) => this.#producer(id), // null : 404 ; ne lance rien
        maxLives: 2,
      });
    });
    return Promise.resolve(this);
  }

  /** Pour le contrôleur, APRÈS le contrôle des droits. */
  respond(id: string, file: string, query: HlsQuery): Promise<IHlsReply> {
    return this.live.respond("stage", id, file, query);
  }

  #producer(id: string): IMediaLiveProducer | null {
    const input = INPUTS[id];
    if (input === undefined) return null;
    return { start: (run) => this.#start(input, run) };
  }

  async #start(input: string, run: IMediaLiveRun): Promise<IMediaLiveProcess> {
    const dir = await mkdtemp(join(tmpdir(), "live-"));
    // La commande est à TOI (`references/ffmpeg.md` § 1 et § 7) ; le contrat : écrire à partir de
    // `run.startNumber` (RFC 8216 §6.2.2 : la numérotation ne recule jamais), dire sa fin.
    const encoder = spawn(
      "ffmpeg",
      [
        ...["-nostdin", "-hide_banner", "-loglevel", "warning", "-i", input],
        ...["-c", "copy", "-f", "hls", "-hls_time", "2", "-hls_list_size", "6"],
        ...["-hls_flags", "delete_segments+omit_endlist+temp_file"],
        ...["-start_number", String(run.startNumber)],
        ...["-hls_segment_filename", join(dir, "seg_%05d.ts")],
        join(dir, "live.m3u8"),
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    let stderr = "";
    encoder.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    const exited = new Promise<void>((resolve) => {
      encoder.once("exit", () => {
        resolve();
      });
      encoder.once("error", () => {
        resolve();
      });
    });
    // Sorti de lui-même : un échec, relancé puis abandonné. `detail` ne va qu'au journal.
    void exited.then(() => {
      run.end({ reason: "source interrompue", detail: stderr });
    });
    return {
      source: {
        playlist: "live.m3u8",
        read: (name) => readFile(join(dir, name)).catch(() => null), // absent : null
      },
      // SIGTERM d'abord : l'encodeur ferme sa session ; tenue quand il est vraiment sorti.
      stop: async () => {
        encoder.kill("SIGTERM");
        await exited;
      },
      clear: () => rm(dir, { recursive: true, force: true }),
    };
  }
}
```

`run.signal` est levé quand ce lancement n'est plus voulu, même pendant `start` : à regarder si
l'ouverture est LONGUE (négocier une session, attendre une source). Ici `start` rend la main tout de
suite, et le service appelle `stop` : rien à faire.

Le contrôleur ne reçoit pas la `Request` Fetch : il passe ses paramètres à `respond` et rend la
réponse. Les octets passent par `renderBytes` : le framework y applique `Range`, `If-Range` et
`HEAD` (RFC 9110 §14), ce qu'exige la pile média d'Apple.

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

/** Le service de l'application (ci-dessus), vu du contrôleur. */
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
    // Les droits se contrôlent ICI, avant d'ouvrir quoi que ce soit (`nodefony-protect-route`).
    const reply = await this.lives.respond(id, file, {
      viewer, // tiré une fois par la page (`crypto.randomUUID()`) ; mal formé : ignoré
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

Côté page : `<nodefony-player src="/api/live/stage/index.m3u8?viewer=…" live entry>`
([`web-player.md`](web-player.md)). Le nom `index.m3u8` est celui du service (`LIVE_ENTRY` de
`@nodefony/media/server`), quel que soit le nom de la liste de l'encodeur.

### Ce que `respond` et `open` font

| Geste                                                            | Effet                                                                                                                                                                                                                             |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `respond(group, id, "index.m3u8", query)`                        | ouvre le direct s'il ne l'est pas, attend `readySegments` segments, rend le manifeste                                                                                                                                             |
| `respond(group, id, file, query, range?, format?)`               | une liste ou un segment ; toute requête prouve la présence de `query.viewer`                                                                                                                                                      |
| `open(group, id, { viewer, format, readySegments, onProgress })` | ouvre et attend SANS passer par le manifeste du relais : pour composer le sien, ou raconter l'ouverture (`IMediaLiveProgress` : `waiting`, `opening`, `buffering`) ; rend `IMediaLiveOpening`                                     |
| `touch(group, id, viewer?)`                                      | un spectateur est là sans rien demander (pause) ; `false` : direct fermé                                                                                                                                                          |
| `lives()`                                                        | l'état de chaque direct ouvert (`IMediaLiveStatus` : `state`, `viewers` : comptés, délai de grâce compris ; `present` : ceux qui ont demandé depuis moins de `freshMs`, le nombre à AFFICHER ; `formats`, `failures`, `attempts`) |
| `stop(group, id?, reason?)`, `stopAll()`                         | ferme un direct, un groupe, tout ; tenue quand les producteurs sont arrêtés                                                                                                                                                       |

Un refus de `open` porte `status` (404, 502, 503, 504) et `cause` : une valeur de
`MediaLiveClosing` (`left`, `evicted`, `idle`, `stopped`, `failed`, `included`, `unknown`), ou
`unreadable`, `full` (avec la limite atteinte), `late` (pas prêt à temps).

### Le producteur (`IMediaLiveProducer`)

| Membre                                          | Rôle                                                                                                                                                                                   |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start(run)`                                    | lance ; rend un `IMediaLiveProcess`. Un refus de la promesse compte comme un échec                                                                                                     |
| `format?(name, run)`                            | un second format nourri par la MÊME réception (lancé à son premier lecteur, arrêté au dernier) ; `"main"` : la sortie principale l'écrit déjà ; `null` : inconnu (404)                 |
| `onEvent?(event)`                               | la vie du direct (`MediaLiveEvent` : `opened`, `full`, `ready`, `ended`, `unreadable`, `closed`) : donnée, le service se tait au journal et l'application la dit avec ses mots         |
| `run.startNumber`                               | le numéro du premier segment à écrire                                                                                                                                                  |
| `run.signal`                                    | levé quand ce lancement n'est plus voulu, même pendant `start`                                                                                                                         |
| `run.step(name)`                                | une étape de l'ouverture est franchie : dite à ceux qui attendent, et `openingMs` repart de là                                                                                         |
| `run.end({ outcome, reason, detail, delayMs })` | le producteur s'est arrêté : `failed` (défaut : relancé, puis abandonné), `restart` (voulu, sans échec compté), `refused` (définitif) ; `reason` va au SPECTATEUR, `detail` au journal |
| `process.stop()`                                | arrête ; appelée UNE fois par lancement, même s'il est sorti seul ; peut rendre le numéro qui suit son dernier segment                                                                 |
| `process.clear?()`                              | efface ce qu'il a écrit ; donnée, ses segments restent servis entre deux lancements                                                                                                    |
| `process.watch?()`                              | sa propre surveillance, à chaque tour : REMPLACE le jugement du silence par les listes                                                                                                 |

Un groupe (`IMediaLiveGroup`) ajoute : `maxLives` (pour CE groupe), `oneLivePerViewer` (changer de
direct ferme celui qu'on quitte, si personne d'autre n'y est ; `false` par défaut : un mur d'images
en ouvre plusieurs), `within` (ses directs comptent aussi dans la limite d'un autre groupe : « deux
en tout, dont un ré-encodé »).

### Ce qui rate sans un message

- **Un segment demandé sans `viewer` ne prouve aucune présence** (un segment ne dit pas qui le
  lit) : sans identifiant, seules les listes retiennent le direct. La page joint le sien au
  manifeste (`?viewer=`, lettres, chiffres, `_` et `-`, 64 au plus : un UUID y tient) ; le relais le
  recopie dans chaque adresse qu'il écrit.
- **Encodeur relancé : 503, jamais 404.** Le service répond `503` pendant une relance ; hls.js ne
  réessaie jamais un 4xx.
- **Un `stop()` qui rend avant la sortie réelle de l'encodeur** : le direct suivant s'ouvre sur une
  source encore tenue (quota de flux d'une source RTSP : `453`). Tenir la promesse jusqu'à la sortie.
- **Un second format se demande par le CHEMIN de la route** (dernier argument de `respond`) : les
  adresses d'une liste sont relatives, un paramètre de requête ne les suit pas.

## Relire des enregistrements : `MediaRecordingsService`

Une **bibliothèque** par sorte d'enregistrements ; l'application dit où sont les octets et l'index
des images clés. Les options de `register` sont celles de `createHlsAssistant`
(`IHlsAssistantOptions`, [`server.md`](server.md)).

```ts
import { open } from "node:fs/promises";
import { Service, injectable } from "nodefony";
import type { Module } from "nodefony";
import type { IMediaRecordings } from "@nodefony/media";
import type { IKeyframe } from "@nodefony/media/format";
import type { HlsQuery, IHlsReply } from "@nodefony/media/server";

/** Ce que TON application sait d'un enregistrement MPEG-TS. */
interface IRecording {
  readonly path: string;
  readonly size: number;
  /** `{ ms, offsetBytes }` croissants : l'index de l'enregistreur, ou celui de `ffprobe`. */
  readonly keyframes: readonly IKeyframe[];
}

@injectable()
export class ArchiveService extends Service {
  readonly #catalog = new Map<string, IRecording>();
  private recordings!: IMediaRecordings;

  constructor(private readonly module: Module) {
    super("archive", module.container ?? undefined, module.notificationsCenter);
  }

  init(): Promise<this> {
    this.module.hookKernel("onBoot", () => {
      const recordings = this.get<IMediaRecordings>("mediaRecordings");
      if (!recordings) throw new Error("@nodefony/media n'est pas chargé");
      this.recordings = recordings;
      recordings.register("archive", {
        // `null` : inconnu (404). Appelée une fois par identifiant tant qu'il reste ouvert.
        open: async (id) => {
          const recording = this.#catalog.get(id);
          if (recording === undefined) return null;
          const handle = await open(recording.path, "r");
          return {
            bytes: {
              size: recording.size,
              // Le second nombre est une LONGUEUR, pas une fin.
              read: async (offset, length) => {
                const buffer = new Uint8Array(length);
                const { bytesRead } = await handle.read(
                  buffer,
                  0,
                  length,
                  offset,
                );
                return buffer.subarray(0, bytesRead);
              },
            },
            keyframes: recording.keyframes,
            packet: 188, // 192 pour un M2TS
            close: () => handle.close(), // appelé quand plus rien ne lit
          };
        },
      });
    });
    return Promise.resolve(this);
  }

  /** Pour le contrôleur, APRÈS le contrôle des droits ; `file` : `index.m3u8` ou `{n}.ts`. */
  respond(id: string, file: string, query: HlsQuery): Promise<IHlsReply> {
    return this.recordings.respond("archive", id, file, query);
  }

  /** Fichier effacé ou modifié : oublier ce qui en est retenu. */
  drop(id: string): void {
    this.#catalog.delete(id);
    this.recordings.forget("archive", id);
  }
}
```

Le contrôleur est celui du direct, sans `viewer` : `@Query("paff")`, `@Query("entry")`,
`@Query("at")` passés à `respond`, puis `renderBytes` pour les octets. Côté page :
`<nodefony-player src="/api/archive/42/index.m3u8" entry controls>`.

- **PAFF** (trames séparées, que Chrome ne décode pas) : détecté sur le début du fichier. Un
  navigateur qui déclare `paff=none` (ou rien) reçoit la variante ré-encodée si l'application la
  fournit (`reencode`, son processus à elle : `references/ffmpeg.md` § 3), sinon la copie.
- **Cache** : posé par l'assistant (manifeste `no-cache`, segment `private, max-age=3600`, segment
  d'arrivée `no-store`) — ne pas le réécrire.
- **Une source illisible** va au journal, et à `onError` s'il est donné ; le client reçoit `502` et
  un texte fixe.
- **L'index des images clés ne vient pas de la lib** : de ton enregistreur, ou de `ffprobe`
  (`references/ffmpeg.md` § 5).

## Autres exports

Ce que les sections ci-dessus ne nomment pas : une ligne par export, la première phrase de sa
documentation. La signature est dans le `.d.ts` installé.

### `@nodefony/media`

| Export                  | Nature    | Ce que c'est                        |
| ----------------------- | --------- | ----------------------------------- |
| `IMediaClock`           | interface | L'horloge du service                |
| `IMediaLiveEnd`         | interface | Comment un lancement a fini.        |
| `IMediaLiveOpenOptions` | interface | Qui ouvre, et à quelles conditions. |
