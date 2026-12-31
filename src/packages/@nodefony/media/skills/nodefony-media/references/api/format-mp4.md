# API — les conteneurs : `@nodefony/media/format/core`, `…/format/mp4/demux`, `…/format/mp4/mux`, `@nodefony/media/record`

> isomorphe (des octets ; `record` : ECMAScript + Fetch). Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées. Les
> signatures sont relevées sur le source de la lib : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/`) et cette page se corrige.

## Les conteneurs — `@nodefony/media/format/core`, `…/format/mp4/demux`, `…/format/mp4/mux` (isomorphes)

Un **conteneur** range des pistes dans un fichier (MP4, Matroska, WAV, Ogg…) ; un **codec**
compresse une piste (PCM, FLAC, Opus, AAC, H.264, AV1…). Ces entrées **ouvrent et fabriquent des
conteneurs, jamais un codec** : elles rendent, pour chaque piste, ses échantillons compressés
horodatés et la configuration de son décodeur, à la forme de WebCodecs (`AudioDecoderConfig`,
`VideoDecoderConfig`) ; décoder revient à WebCodecs (navigateur) ou à ffmpeg (serveur). Ni DOM, ni
module Node, ni `Buffer`. Trois entrées, pour ne payer que ce qu'on emploie : le socle
(`format/core`, 2,8 Ko), la lecture MP4 (`format/mp4/demux`, 7,7 Ko de plus), l'écriture MP4
(`format/mp4/mux`, 3,6 Ko de plus) — gzip −9, mesurés le 2026-12-11, sous-titres compris.

| Entrée               | Exports                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `…/format/core`      | le contrat : `IByteSource`, `IByteSink`, `IDemuxer`, `IMuxer`, `IMediaInfo`, `ITrack` (`IAudioTrack`, `IVideoTrack`, `IMetadataTrack`, `ITextTrack`), `ITrackRole`, `ITextCue`, `INewTrack`, `ISample`, `IAudioConfig`, `IVideoConfig`, `IVideoColorSpace`, `Speaker`, `ContainerFormat`, `FormatNote`, `FormatReason`, `IFormatLimits` ; `FormatError`, `DEFAULT_LIMITS`, `bytesSource`, `WINDOW_BYTES` (256 Kio) ; pour écrire un format : `ByteWindow`, `ChunkedMuxer`, `IChunkOptions`, les lectures bornées (`viewOf`, `within`, `bytesOf`, `u64`, `vint`, `fourcc`, `bounded`), les chaînes de codec (`avcCodec`, `hevcCodec`, `av1Codec`, `vp9Codec`, `aacConfig`, `opusHead`, `flacStreamInfo`, `pcmCodec`, `inWebCodecs`, `colorCodes`, `colorSpace`), les ordres de canaux (`flacChannelOrder`, `vorbisChannelOrder`, `isSpeaker`) |
| `…/format/mp4/demux` | `Mp4Demuxer`, `IMp4DemuxerOptions` — MP4 progressif ET fragmenté, `.mov` compris ; `readTextSample` (les phrases d'un échantillon de sous-titres)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `…/format/mp4/mux`   | `Mp4Muxer` (vers un `IByteSink` ou une `ISegmentSink`, D17), `IMp4MuxerOptions`, `textSamples` (des phrases en échantillons) — MP4 **fragmenté** seulement (le `moov` en tête d'un fichier fini : `ffmpeg -movflags +faststart`, côté serveur)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `…/server`           | `fileByteSource(handle)`, `fileByteSink(handle)`, `IFileHandle` : un `FileHandle` de `node:fs/promises` en source ou en cible ; réexporte `IByteSource`, `IByteSink`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

**Les octets.** `IByteSource` = `{ size, read(offset, length, signal?) }` : `size` vaut `null` pour
une source sans taille (direct, prise en cours : `seek` lève alors `seek`, et seules les structures
de tête sont lues) ; `read` rend **au plus** `length` octets, moins = fin de la source, et un
tableau **neuf** à chaque appel (le lecteur garde des vues dessus). `bytesSource(uint8array)` en
fait une d'un tampon en mémoire. `IByteSink` = `{ write(chunk), writeAt?(offset, chunk), close() }`
: sans `writeAt`, la durée totale (`mehd`) n'est pas réécrite à la fin.

```ts
import { open } from "node:fs/promises";
import { Mp4Demuxer } from "@nodefony/media/format/mp4/demux";
import { fileByteSource } from "@nodefony/media/server";

async function countAudioSamples(path: string): Promise<number> {
  const handle = await open(path, "r");
  const demuxer = new Mp4Demuxer(await fileByteSource(handle));
  const info = await demuxer.open(); // pistes, durée, étiquettes, notes
  const audio = info.tracks.filter((t) => t.kind === "audio").map((t) => t.id);
  let count = 0;
  for await (const sample of demuxer.samples({ tracks: audio })) {
    // sample.data : octets compressés ; sample.dts / pts en ticks de la piste
    if (sample.data.length > 0) count++;
  }
  await demuxer.close();
  await handle.close(); // le FileHandle reste à l'appelant
  return count;
}
```

`new Mp4Demuxer(source, { limits?, windowBytes? })` :

| Membre                              | À savoir                                                                                                                                                                                                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open(signal?)` → `IMediaInfo`      | `{ format, durationS, tracks, tags, seekable, notes }` ; idempotent. Un `moov` en fin de fichier derrière un `mdat` de plusieurs Gio : 3 lectures, l'`mdat` est sauté par sa taille                                                                                     |
| `samples({ tracks?, signal? })`     | dans l'ordre du FICHIER, qui est celui de **décodage** (images B : `dts` ≠ `pts`), toutes pistes entrelacées ; `tracks` filtre. `data` est une **vue** sur la fenêtre de lecture (zéro copie) : la garder retient toute sa fenêtre — `slice()` ce qu'on garde longtemps |
| `seek(seconds, signal?)` → secondes | se place sur la **dernière image clé ≤ t** et rend l'instant réel ; le `samples()` suivant repart de là. Fragmenté : par `mfra`/`sidx` s'il y en a, sinon par parcours des `moof`                                                                                       |
| `close()`                           | tout appel ensuite lève `state` ; ne ferme pas la source                                                                                                                                                                                                                |
| `reads`                             | nombre de lectures faites à la source                                                                                                                                                                                                                                   |

Une piste (`ITrack`) : `id`, `timescale` (ticks par seconde), `durationTicks`, `language` (tel que
le fichier le dit : ISO 639-2 `fra` dans un MP4), `label`, `isDefault`, `webCodecs` (`false` :
codec hors du registre WebCodecs — AC-3, E-AC-3, MPEG-2, MPEG-4 partie 2, PCM gros-boutiste —
décrit et lu, à décoder sur le serveur). Audio : `config` (`codec`, `sampleRate`,
`numberOfChannels`, `description?`), `channelOrder` (`Speaker[]`, l'ordre **du fichier**, jamais
réordonné ; `null` s'il ne dit rien, ou s'il le dit par un `chnl` de version 1, non lu), `delay` (`primingFrames`, `paddingFrames` : **rendus, jamais
appliqués**, c'est à l'appelant de jeter l'amorçage d'Opus ou d'AAC). Vidéo : `config` (`codec`,
`description?`, `codedWidth`, `codedHeight`, `displayAspectWidth?`, `displayAspectHeight?`,
`colorSpace?`), `rotation` (0, 90, 180, 270, sens horaire), `interlaced`, `startTicks?` (le début
de la présentation, `elst` : rendu, jamais appliqué), `endS?` (la FIN de la présentation, en s
depuis `startTicks` : la dernière image montrée plus sa durée — montage d'un segment, sinon fin des
échantillons + décalage de composition du premier, ou `max(cts + durée)` du dernier fragment ;
absent : inconnue, un fragmenté sans index). Métadonnées (`mett`) :
`mime`. Texte (sous-titres, `kind: "text"`) : `codec` (`"tx3g"` · `"wvtt"`), `role` — voir « Les
sous-titres » plus bas.

**Pistes ignorées** (absentes de `tracks`, sans note) : pistes d'indication (`rtp `, `rrtp`,
`rtcp`), flux MPEG-4 système (`mp4s`), sous-titres TTML et texte simple (`stpp`, `stxt`),
métadonnées texte (`metx`).

**Écrire** — `new Mp4Muxer(sink, { chunkSeconds = 1, maxChunkBytes = 16 Mio })` :

```ts
import type { IByteSink } from "@nodefony/media/format/core";
import { Mp4Muxer } from "@nodefony/media/format/mp4/mux";

// `data` : un échantillon PCM 24 bits mono déjà prêt (1 024 trames).
async function writeVoice(sink: IByteSink, data: Uint8Array): Promise<void> {
  const muxer = new Mp4Muxer(sink);
  const voice = muxer.addTrack({
    kind: "audio",
    timescale: 48000,
    isDefault: true,
    webCodecs: true,
    config: { codec: "pcm-s24", sampleRate: 48000, numberOfChannels: 1 },
    channelOrder: null,
    delay: null,
  });
  await muxer.start(); // ftyp + moov
  await muxer.write({
    trackId: voice,
    dts: 0,
    pts: 0,
    durationTicks: 1024,
    key: true,
    data,
  });
  await muxer.finish(); // dernier fragment, mfra, durée (writeAt) ; puis sink.close()
}
```

- `addTrack` → l'`id` de la piste ; un codec que l'écrivain ne sait pas porter lève
  `unsupported` **ici**, jamais un fichier faux. `write` dans l'ordre de décodage par piste (un
  `dts` qui recule : `order`) ; les pistes s'entrelacent seules. Les octets d'un échantillon sont
  lus à la **fermeture de son fragment** : ne pas réutiliser son tampon avant.
- Un fragment dure `chunkSeconds` ; avec de la vidéo, il ne se ferme que sur une image clé de la
  première piste vidéo (chaque fragment se décode seul) — sauf tampon plein (`maxChunkBytes`).
  Une coupure ne perd que le fragment en cours. Aucune limite de 4 Gio ; un fragment ≥ 2 Gio :
  `limit`.

**Écrire en segments** (ADR D17) — `new Mp4Muxer(target, { segmentSeconds = 6, …options })`, où
`target` est une `ISegmentSink` (`segment(s)`, `close()`) au lieu d'un `IByteSink`. Le découpage
vit dans le socle (`ChunkedMuxer`, `format/core`) : tout écrivain par morceaux l'a sans rien
écrire. La même écriture, livrée en **segments fermés** — une taille connue, plus jamais modifiés, la forme que
tout support accepte (fichier, stockage objet, dépôt HTTP). `start` donne la section
d'initialisation (`kind: "init"`, `sequence: 0`, `ftyp` + `moov`, sans `mehd`) ; chaque segment
(`kind: "media"`, `sequence` 1, 2, …) regroupe des fragments `moof` + `mdat` (RFC 8216 §3.3) ;
`finish` donne le dernier, sans `mfra`, puis `target.close()`. Chaque segment dit `startS`,
`durationS` et `independent` (ouvert sur un point d'accès de la piste pilote : la vidéo, sinon la
première). Un segment se ferme **avant** le fragment qui dépasserait `segmentSeconds` : aucun ne la
dépasse si les images clés sont plus serrées que le segment. Bout à bout, ils forment un MP4
fragmenté que `Mp4Demuxer` et ffmpeg relisent.

**Ranger les segments** (`@nodefony/media/record`, D17) — `segmentRecorder(target, options)` est
une `ISegmentSink` : à donner au découpage (ou à `createMp4Capture({ sink })`). Il dépose sur
`target` (`IRecordingTarget` : `put(key, bytes, type)`, remplace l'objet existant ; `httpTarget(base)`
= `PUT base/key`) la section d'initialisation, chaque segment, puis l'index — un dépôt à la fois,
dans l'ordre : l'index ne nomme jamais un segment absent. `layout` (`IRecordingLayout` : `init`,
`segmentType`, `segmentKey(n)`, `index()` ou `null`) est un réglage ; `hlsLayout(targetS)` par
défaut (`init.mp4`, `000001.m4s`…, `index.m3u8` type `EVENT`). File bornée (`maxQueueBytes`,
64 Mio) : pleine → `RecordError` `queue-full` ; support injoignable → réessai, délai doublé
(`retryMs` 1 s → `maxRetryMs` 30 s) ; `RecordError` `refused` (4xx hors 408/429) → arrêt ;
`abort()` → `aborted`. `state` / `onState` : `segments`, `sent`, `queuedBytes`, `sentBytes`,
`retrying`, `done`. Coût constant par segment : file à indice, index rendu une fois au départ.

| Codec (`config.codec`)                     | Lu                                    | Écrit                                 | WebCodecs                                          |
| ------------------------------------------ | ------------------------------------- | ------------------------------------- | -------------------------------------------------- |
| `pcm-s16`, `pcm-s24`, `pcm-s32`, `pcm-f32` | `ipcm`/`fpcm`, `lpcm`, `sowt`, `twos` | `ipcm`/`fpcm` petit-boutiste + `chnl` | oui (lire le PCM sans `AudioDecoder` : SKILL § 5)  |
| `flac`                                     | `fLaC`                                | `fLaC` + `chnl`                       | oui                                                |
| `opus`                                     | `Opus`                                | `Opus`, amorçage par `elst` et `roll` | oui ; `description` (OpusHead) au-delà de 2 canaux |
| `mp4a.40.*` (AAC), `mp3`                   | `mp4a`                                | `mp4a.40.*` seulement                 | oui                                                |
| `ac-3`, `ec-3`                             | `ac-3`, `ec-3`                        | non                                   | non : serveur                                      |
| `tx3g`, `wvtt` (sous-titres)               | oui                                   | `tx3g` seulement                      | sans objet : `readTextSample`                      |
| `avc1.*`, `avc3.*` (H.264)                 | oui                                   | oui (avec `description` : avcC)       | oui                                                |
| `hvc1.*`, `hev1.*` (H.265)                 | oui                                   | oui                                   | oui (selon la plateforme)                          |
| `av01.*` (AV1), `vp09.*`, `vp8`            | oui                                   | oui                                   | oui                                                |
| `mp4v.*` (MPEG-4 partie 2, MPEG-2)         | oui                                   | non                                   | non : serveur                                      |

Chaînes de codec et descriptions vérifiées le 2026-12-11 : chaque piste lue des fixtures se
décode par WebCodecs dans Chrome 158 (macOS) à partir de ce que rend le lecteur.

**Refus** : `FormatError` (`reason`, `format`, `offset`) — seuls les codes font partie du contrat.

| `reason`      | Quand                                                                                                                                                                                                                                                                                                                                     |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `signature`   | ce n'est pas ce format (premiers octets) — l'extension du fichier n'est jamais lue                                                                                                                                                                                                                                                        |
| `truncated`   | la source finit au milieu d'une structure                                                                                                                                                                                                                                                                                                 |
| `corrupt`     | structure incohérente (taille qui déborde, table impossible)                                                                                                                                                                                                                                                                              |
| `unsupported` | conforme mais non pris en charge : contenu chiffré, échantillons dans un autre fichier (`dref` sans `same-file-media`), source séquentielle sur un fichier qui exige de sauter ; à l'écriture, un codec hors table, AV1 sans `colr` ni en-tête de séquence, VP9 profil 1 ou 3 sans sous-échantillonnage de chroma, AVC sans `description` |
| `limit`       | une borne de `IFormatLimits` franchie (`moov` > 64 Mio, échantillon > 64 Mio…) ; une phrase de sous-titre > 2048 octets UTF-8                                                                                                                                                                                                             |
| `seek`        | saut demandé à une source sans taille                                                                                                                                                                                                                                                                                                     |
| `order`       | écriture : `dts` qui recule dans une piste ; des phrases qui se chevauchent ou reculent (`textSamples`)                                                                                                                                                                                                                                   |
| `state`       | appel hors cycle de vie (lire après `close`, écrire après `finish`)                                                                                                                                                                                                                                                                       |
| `aborted`     | `AbortSignal` déclenché                                                                                                                                                                                                                                                                                                                   |

Les anomalies **tolérées** ne lèvent pas : elles s'ajoutent à `info.notes` (`size-unknown`,
`no-index`, `edit-list`, `duration-estimated`, `tag-skipped`…). Refuser ces fichiers refuserait la
moitié des fichiers réels.

### Les sous-titres — une piste texte (ADR média, D15)

Une piste `ITextTrack` : `kind: "text"`, `codec` (`"tx3g"` : texte 3GPP, 3GPP TS 26.245 ;
`"wvtt"` : WebVTT dans un MP4, ISO/IEC 14496-30), `language` (ISO 639-2/T, `fra`, dans `mdhd`),
`label`, `role` (`{ scheme, value }` lu tel quel dans la boîte `kind`, ou `null`). Une phrase,
`ITextCue` : `startTicks`, `endTicks` (ticks de la piste), `text`, `settings?` (réglages WebVTT d'une phrase
`wvtt`, W3C WebVTT §4.4).

```ts
import type {
  IByteSink,
  IByteSource,
  ITextCue,
} from "@nodefony/media/format/core";
import { Mp4Demuxer, readTextSample } from "@nodefony/media/format/mp4/demux";
import { Mp4Muxer, textSamples } from "@nodefony/media/format/mp4/mux";

// Lire : chaque échantillon d'une piste texte donne ses phrases (en ticks de la piste).
async function readCues(source: IByteSource): Promise<ITextCue[]> {
  const demuxer = new Mp4Demuxer(source);
  const info = await demuxer.open();
  const texts = info.tracks.filter((t) => t.kind === "text");
  const cues: ITextCue[] = [];
  for await (const sample of demuxer.samples({
    tracks: texts.map((t) => t.id),
  })) {
    const track = texts.find((t) => t.id === sample.trackId);
    if (track) cues.push(...readTextSample(track, sample));
  }
  await demuxer.close();
  return cues;
}

// Écrire : une piste tx3g, puis les phrases en échantillons (trous comblés).
async function writeCues(sink: IByteSink): Promise<void> {
  const muxer = new Mp4Muxer(sink); // { textHandler: "text" } : la norme 3GPP stricte
  const subs = muxer.addTrack({
    kind: "text",
    codec: "tx3g",
    timescale: 1000,
    language: "fra",
    label: "Français",
    isDefault: false,
    webCodecs: false,
    role: { scheme: "urn:mpeg:dash:role:2011", value: "subtitle" }, // ou null
  });
  await muxer.start();
  for (const sample of textSamples(subs, [
    { startTicks: 1000, endTicks: 3000, text: "Bonjour" },
  ]))
    await muxer.write(sample); // entrelacés par dts avec l'image et le son
  await muxer.finish();
}
```

- **`readTextSample(track, sample)` → `ITextCue[]`** : un tableau, une phrase `tx3g` ou zéro (un
  échantillon vide est un moment sans texte) ; une par `vttc` pour `wvtt` (un échantillon peut en
  porter plusieurs). Texte UTF-8, ou UTF-16 marqué de `FE FF` (TS 26.245 §5.1, §5.2) ; les boîtes
  de style qui suivent le texte (`styl`, `hlit`, `krok`…) sont sautées (§5.17) ; texte `wvtt`
  rendu tel quel (balises `<v>`, `<i>` comprises). Longueur qui déborde : `corrupt`.
- **`textSamples(trackId, cues, from = 0)` → `ISample[]`** : un échantillon par phrase, un
  échantillon vide (2 octets) pour chaque trou, dans l'ordre. Phrases qui reculent, se
  chevauchent ou de durée nulle : `order` ; texte > 2048 octets UTF-8 : `limit` (§5.17).
- **Ce qui est écrit** : `hdlr` `sbtl` par défaut (QuickTime ne propose que lui : essai D15),
  `text` par `textHandler: "text"` (§5.13) ; lus tous deux, avec `subt`. En-tête `nmhd` (§5.14).
  Une entrée `tx3g` (§5.16) : fond transparent, texte centré en bas, blanc, police `Sans-Serif`
  déclarée par `ftab` (§5.4), corps 5 % de la hauteur vidéo (12 au moins) ; aucune boîte de
  style. Région (`tkhd`) : largeur de la vidéo, 15 % de sa hauteur, posée en bas (« Subtitle
  track header size and placement », QuickTime File Format), calque −1 (§5.7). `role` non nul :
  boîte `udta`/`kind`.
- **Ignorés** : `stpp` (TTML) et `stxt` — hors contrat.

## Autres exports

Ce que les sections ci-dessus ne nomment pas : une ligne par export, la première phrase de sa
documentation. La signature est dans le `.d.ts` installé.

### `@nodefony/media/format/core`

| Export             | Nature    | Ce que c'est                                                                        |
| ------------------ | --------- | ----------------------------------------------------------------------------------- |
| `IMuxSample`       | interface | Un échantillon accepté                                                              |
| `IMuxTrack`        | interface | Une piste en cours d'écriture.                                                      |
| `IRecordedSegment` | interface | Un segment fermé d'un enregistrement découpé (D17)                                  |
| `ITrackBase`       | interface | Ce que toute piste d'un conteneur dit d'elle.                                       |
| `VideoMatrix`      | type      | Les matrices qui y ont un nom (`VideoMatrixCoefficients`).                          |
| `VideoPrimaries`   | type      | Les primaires qui ont un nom dans WebCodecs (W3C WebCodecs, `VideoColorPrimaries`). |
| `VideoTransfer`    | type      | Les fonctions de transfert qui y ont un nom (`VideoTransferCharacteristics`).       |

### `@nodefony/media/record`

| Export                    | Nature    | Ce que c'est                                                                                            |
| ------------------------- | --------- | ------------------------------------------------------------------------------------------------------- |
| `IHttpTargetOptions`      | interface | Réglages du dépôt HTTP.                                                                                 |
| `IRecorderState`          | interface | Où en est le dépôt.                                                                                     |
| `IRecordingIndex`         | interface | L'index d'un enregistrement (un manifeste)                                                              |
| `ISegmentRecorder`        | interface | L'enregistreur : une cible de segments à donner à `createMp4Capture`, qui les dépose et réessaie seule. |
| `ISegmentRecorderOptions` | interface | Réglages de `segmentRecorder`                                                                           |
| `RECORDING_INDEX`         | constante | Les noms des objets d'un enregistrement HLS + fMP4, et leur type (RFC 8216 §4                           |
| `RECORDING_INIT`          | constante | Le nom de la section d'initialisation.                                                                  |
| `RecordReason`            | type      | Les refus codés de l'enregistreur (D11)                                                                 |
