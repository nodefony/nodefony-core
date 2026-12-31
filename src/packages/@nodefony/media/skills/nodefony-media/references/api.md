# API — `@nodefony/media/model`, `…/format`, `…/format/core`, `…/format/mp4/demux`, `…/format/mp4/mux`, `…/web`, `…/web/video`, `…/web/spatial`, `…/web/spatial/ui`, `…/web/spatial/ku100`, `…/web/player`, `…/server`

> Référence chargée à la demande depuis le `SKILL.md`. Les signatures sont relevées sur le source
> de la lib : en cas de doute, lire le `.d.ts` du paquet installé (`node_modules/nodefony/`)
> plutôt que cette page. Un nom absent d'ici n'est pas pour autant absent de la lib ; un nom
> présent ici et absent du `.d.ts` est une erreur de cette page.

## `@nodefony/media/model` — le modèle (isomorphe, aucun DOM)

| Module          | Exports                                                                                                                                                                                                                                          | Sert à                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `types`         | `SourceKind` (`voice` · `music` · `broadcast`), `ChannelLayout`, `Gain`, `ILevel`, `IStereoLevel`, `ILoudness`, `ITrackDescriptor`, `TrackRole`, `IProgram`, `ILatencyReport`, `SessionState`, `LoudnessStatus`, `IDuckingSpec`, `IMixMinusSpec` | le vocabulaire échangé entre serveur, boîtier et navigateur (types seuls)        |
| `units`         | `dbToGain`, `gainToDb`, `powerToDb`, `clampDb`, `measureInto`, `peakOf`, `levelOf`, `meterFraction`, `formatDb`, `RAMP_TAU_S`, `METER_FLOOR_DBFS`, `CLIP_DBFS`, `ALIGNMENT_DBFS`, `PERMITTED_MAX_DBFS`                                           | conversions et repères d'échelle (dBFS, alignement, écrêtage)                    |
| `faderLaw`      | `faderToDb`, `dbToFader`, `FADER_MAX_DB`, `FADER_UNITY`, `FADER_MARKS`                                                                                                                                                                           | la loi d'un fader de console (course 0…1 ↔ dB)                                   |
| `policy`        | `POLICY`, `Treatment`, `allows`, `assertAllowed`, `MediaPolicyError`                                                                                                                                                                             | quel traitement est permis à quel `kind`                                         |
| `ballistics`    | `settle`, `settleInto`, `holdInto`, `RETURN_DB_PER_S`, `PEAK_HOLD_MS`                                                                                                                                                                            | la balistique d'un vumètre (retour, maintien de crête)                           |
| `bands`         | `bandLayout`, `mapBins`, `binsToBands`, `foldToOctaves`, `BLACKMAN_MEAN_SQUARE`, `BandResolution` (`octave` · `third`), `IBandLayout`                                                                                                            | regrouper une FFT en bandes de spectre                                           |
| `loudness`      | `loudnessKernel`, `LOUDNESS`, `TARGET_LUFS` (−23)                                                                                                                                                                                                | le calcul UIT-R BS.1770 (filtre K, portes), sans DOM                             |
| `voiceActivity` | `voiceActivityKernel`, `IVoiceActivityOptions`                                                                                                                                                                                                   | le noyau de détection de parole                                                  |
| `tracks`        | `canonicalLang`, `trackRole`, `trackLabel`, `preferredTrack`, `toProgram`, `IAudioTrackOption`, `IAudioTrackSelector`                                                                                                                            | nommer et choisir une piste son par sa langue et son rôle — jamais par son index |
| `programs`      | `listPrograms`, `findProgram`, `IProgramSource`                                                                                                                                                                                                  | regrouper des pistes en programmes, retrouver un choix d'une ouverture à l'autre |
| `hlsRenditions` | `parseAudioRenditions`, `IAudioRendition`                                                                                                                                                                                                        | lire les rendus audio d'un manifeste HLS principal (`EXT-X-MEDIA:TYPE=AUDIO`)    |
| `sync`          | `crossLag`, `driftStep`                                                                                                                                                                                                                          | mesurer un décalage entre deux signaux, corriger une dérive                      |
| `events`        | `fireMedia`, `listenMedia`, `IMediaEventMap`, `MediaEvent`, `IMediaBus`                                                                                                                                                                          | les événements typés du service média                                            |

Signatures qui se devinent mal :

- `ILevel` = `{ peak, rms, at }` en dBFS, `-Infinity` au silence. `rms` est la valeur efficace
  **brute** : un sinus pleine échelle y lit −3,01 dB (l'échelle de l'élément `level` de GStreamer),
  pas la convention AES17.
- `ILoudness` = `{ momentary, shortTerm, integrated, maxPeak, at }` (LUFS ; `maxPeak` en dBFS, crête
  d'échantillon, pas crête vraie).
- `trackLabel(option)` et `preferredTrack(tracks, langue | null)` prennent des `IAudioTrackOption`
  (`{ id, lang, label }`) ; `toProgram(id, label, tracks)` rend un `IProgram` dont chaque piste est
  `kind: "music"`, `layout: "stereo"`. `TrackRole` = `main` · `original` · `description` ·
  `alternate`. La table des langues est **française** : `fra` est `main`, `qaa` `original`, `qad`
  `description`, toute autre langue `alternate`, et les libellés par défaut sont en français.
- `canonicalLang("fr" | "fre" | "fr-FR")` → `"fra"` : comparer deux langues passe toujours par lui.
- Une audiodescription se reconnaît à sa langue `qad` : la source ne pose pas toujours
  `visual_impaired`, et hors programme audiodécrit la piste porte le son normal (constaté).
- `crossLag(a, b, maxLag)` → `{ lag, rho }` (décalage en échantillons qui fait coïncider `b` avec
  `a`, et sa corrélation normalisée) ; `driftStep(drift)` → `{ seek, rate }` (un saut au-delà de
  0,25 s, sinon une vitesse à ±2 %). Pour caler plusieurs lecteurs, une langue chacun : la dérive
  vient de l'horloge du flux, la preuve du son (`crossLag` sur un fond commun) ; on ne corrige
  jamais le lecteur écouté (`ffmpeg.md` § 2).
- `parseAudioRenditions(manifeste, adresseAbsolue)` → `{ name, lang, url, isDefault, autoselect }[]` ;
  un rendu sans `URI` (mêlé à la vidéo) est écarté. Fonction pure : aucun réseau.
- `meterFraction(db, plancher = METER_FLOOR_DBFS, sommet = 0)` → 0…1 ; `formatDb(-Infinity)` →
  `"coupé"`.

Événements (`IMediaEventMap`) : `onSessionState [state]`, `onSource [active]`,
`onLoudnessStatus [status]`, `onLoudness [reading, blocks]` (10 par seconde ; l'objet est
RÉUTILISÉ, ne pas le garder), `onNormalization [db]`, `onTrack [track]`. Les niveaux des vumètres
n'y passent pas : `media.meters.subscribe`.

## `@nodefony/media/format` — les formats, au niveau des octets (isomorphe)

Des `Uint8Array` et des chaînes en entrée et en sortie : ni DOM, ni module Node, ni fichier. Rien
n'est décodé. ⚠ = **réécrit son tampon en place**.

| Module          | Exports                                                                                                                                                                                                                               | Sert à                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `hls`           | `planSegments`, `vodPlaylist`, `eventPlaylist`, `IEventSegment`, `entryKeys`, `masterPlaylist`, `countSegments`, `nextSequence`, `DESCRIBES_VIDEO`, `IKeyframe`, `ISegment`, `IAudioRenditionSpec`, `IVariantSpec`                    | ÉCRIRE des manifestes (RFC 8216) et choisir où entrer ; la LECTURE des rendus est dans `@nodefony/media/model` |
| `mpegts`        | `psiOf`, `videoPidOf`, `pidOf`, `mapElementaryStream`, `elementaryStream`, `stripM2ts`, `prepareEntry` ⚠, `entrySegment` ⚠, `alignAdts` ⚠, `nullPacket` ⚠, `TS_PACKET` (188), `M2TS_PACKET` (192), `NULL_PID`, `IElementaryStreamMap` | MPEG-TS au niveau des paquets (ISO/IEC 13818-1) : tables, flux élémentaire, segment d'entrée                   |
| `h264`          | `splitNals`, `readSps`, `readPps`, `readSliceMarking`, `isCleanEntry`, `planEntry`, `patchedBytes`, `hasFieldPictures`, `NalBitReader`, `INal`, `ISps`, `IPps`, `ISliceMarking`, `IMmco`, `IEntryPlan`, `IBitPatch`                   | lire des en-têtes H.264 (ISO/IEC 14496-10) ; juger et réparer un point d'entrée                                |
| `paff`          | `readPaffTrack`, `mergePaffSegment`, `paffMerge`, `IPaffTrack`                                                                                                                                                                        | fondre les deux trames d'une image PAFF en UN échantillon fMP4 (ISO/IEC 14496-12), en réécrivant le `trun`     |
| `fragmentDates` | `repairFirstDate`                                                                                                                                                                                                                     | remettre à sa place la date de l'image clé en tête d'un segment fMP4 du muxeur HLS de ffmpeg                   |

Signatures qui se devinent mal :

- `IKeyframe` = `{ ms, offset }` : temps depuis le début de l'enregistrement, position en octets.
  L'index se donne **trié**, et c'est l'appelant qui le construit.
- `planSegments(index, size, targetMs, firstMs = targetMs)` → `ISegment[]` = `{ start, end, ms }`
  (octets du fichier, `end` exclu). Le premier segment commence à l'octet 0, les autres sur une
  image clé ; `firstMs` le raccourcit (démarrage rapide : moins d'octets avant la première image).
- `vodPlaylist(segments, uri)` : `uri(n)` rend l'adresse du segment `n`. Version 3, `EXT-X-ENDLIST`.
- `eventPlaylist(map, segments, { targetS, ended })` : le manifeste d'un enregistrement découpé
  (D17), relu **pendant** qu'il s'écrit — version 6, `EXT-X-MAP:URI="map"`, type
  `EVENT` ; `segments` = `IEventSegment[]` (`uri`, `durationS`, `date?` →
  `EXT-X-PROGRAM-DATE-TIME`) ; `ended` ajoute `EXT-X-ENDLIST`. `targetS` se déclare au départ
  (le `segmentSeconds` du découpage) : la durée cible ne change jamais (RFC 8216 §6.2.1).
  `new EventPlaylist(map, targetS)` le tient au fil de l'eau : `add(segment)` en O(1), `render(ended)`
  ne recompose que l'en-tête — pour un enregistrement sans fin.
- `masterPlaylist(rendus, variantes, version = 3)` : les valeurs ne sont **pas échappées** — ni
  guillemet ni fin de ligne dans un `name` ou une `uri`. Le rendu `isDefault` sort toujours
  `AUTOSELECT=YES` (RFC 8216 §4.3.4.1). `extra` recopie tels quels des attributs `X-…`.
- `nextSequence(manifeste)` → le numéro du prochain segment, ou `null` si le manifeste n'en liste
  aucun (sans `EXT-X-MEDIA-SEQUENCE`, la numérotation part de 0).
- `entryKeys(index, segment, atMs)` → positions **dans le fichier** des images clés du segment, de
  la meilleure à la pire ; `atMs` se compte depuis le début du segment. `prepareEntry` attend des
  rangs **dans le tampon** : retrancher `segment.start`.
- `psiOf(ts)` → PAT + PMT (2 × 188 octets) du PREMIER programme, ou `null`. Suppose chaque table
  dans un seul paquet. `videoPidOf(psi)` → le PID du H.264 (`stream_type` 0x1B), ou `null`.
- `prepareEntry(ts, videoPid, keys)` ⚠ → le rang de l'image clé retenue, ou `null` (tampon
  intact). `entrySegment(ts, videoPid, key)` ⚠ ne déplace aucun octet : ce qui précède l'entrée
  devient des paquets nuls, le premier PES audio est aligné sur une trame ADTS.
- `isCleanEntry(nals)` → `true` · `false` · `null` (les NAL s'arrêtent avant l'image clé
  suivante : donner plus d'octets). `planEntry(nals)` → `{ verdict, patches, drops, closed }` :
  `drops`, les tranches des images B de tête à retirer (type de NAL 30, ignoré) ; `closed`, le
  plan est complet (`false` : l'extrait finit trop tôt, donner plus d'octets).
  `patchedBytes(patch)` → `[rang dans le NAL, octet][]`, ou `null` si la réécriture toucherait un
  octet d'échappement. **Le rang peut valoir −1** : l'en-tête raccourci avance dans le NAL, le
  `01` du code de début avec lui. Pour une ENTRÉE seulement, jamais en lecture continue.
- `readSps`, `readPps`, `readSliceMarking` **lèvent `RangeError`** sur un NAL tronqué ou une
  syntaxe hors périmètre (FMO) ; `readSliceMarking` rend `null` tant que le SPS ou le PPS manque.
- `hasFieldPictures(flux)` (flux élémentaire H.264, `elementaryStream`) → `true` si une tranche
  porte `field_pic_flag = 1` sous un SPS à `frame_mbs_only_flag = 0` (PAFF ; ce SPS seul admet
  aussi le MBAFF, en images entières) ; `false` si le SPS n'admet que des images entières, ou si
  aucune tranche n'est une trame ; `null` si l'extrait ne permet pas de juger (pas de SPS, aucune
  tranche).
- `readPaffTrack(init)` → `IPaffTrack`, ou `null` si rien n'est à fondre (pas de H.264, flux
  progressif). `mergePaffSegment(piste, segment)` → une **copie** réécrite, ou `null` : servir
  alors le segment tel quel. N'accepte que la forme du muxeur HLS/fMP4 de ffmpeg (un `moof` + son
  `mdat`, un `trun` vidéo). `paffMerge(init, segment)` fait les deux d'un coup. **Pour WebKit en
  MSE seulement** : Chrome refuse le PAFF fusionné comme le PAFF séparé (`video.md`).
- `repairFirstDate(segment)` → une **copie** réparée, ou `null` : servir alors le segment tel
  quel. Pour des images ENTIÈRES : un segment en trames séparées non réassemblées a ses propres
  dates (`mergePaffSegment`). Le défaut et sa trace : `video.md`, « Diagnostiquer ».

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

const handle = await open(path, "r");
const demuxer = new Mp4Demuxer(await fileByteSource(handle));
const info = await demuxer.open(); // pistes, durée, étiquettes, notes
const audio = info.tracks.filter((t) => t.kind === "audio").map((t) => t.id);
for await (const sample of demuxer.samples({ tracks: audio })) {
  // sample.data : octets compressés ; sample.dts / pts en ticks de la piste
}
await demuxer.close();
await handle.close(); // le FileHandle reste à l'appelant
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
import { Mp4Muxer } from "@nodefony/media/format/mp4/mux";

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
  duration: 1024,
  key: true,
  data,
});
await muxer.finish(); // dernier fragment, mfra, durée (writeAt) ; puis sink.close()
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

### Les sous-titres — une piste texte (ADR `0034-media-contrat.md`, D15)

Une piste `ITextTrack` : `kind: "text"`, `codec` (`"tx3g"` : texte 3GPP, 3GPP TS 26.245 ;
`"wvtt"` : WebVTT dans un MP4, ISO/IEC 14496-30), `language` (ISO 639-2/T, `fra`, dans `mdhd`),
`label`, `role` (`{ scheme, value }` lu tel quel dans la boîte `kind`, ou `null`). Une phrase,
`ITextCue` : `start`, `end` (ticks de la piste), `text`, `settings?` (réglages WebVTT d'une phrase
`wvtt`, W3C WebVTT §4.4).

```ts
import { Mp4Demuxer, readTextSample } from "@nodefony/media/format/mp4/demux";
import { Mp4Muxer, textSamples } from "@nodefony/media/format/mp4/mux";

// Lire : chaque échantillon d'une piste texte donne ses phrases.
const texts = info.tracks.filter((t) => t.kind === "text");
for await (const sample of demuxer.samples({
  tracks: texts.map((t) => t.id),
})) {
  const track = texts.find((t) => t.id === sample.trackId);
  if (track) for (const cue of readTextSample(track, sample)) show(cue); // ticks de la piste
}

// Écrire : une piste tx3g, puis les phrases en échantillons (trous comblés).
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
for (const sample of textSamples(subs, [
  { start: 1000, end: 3000, text: "Bonjour" },
]))
  await muxer.write(sample); // entrelacés par dts avec l'image et le son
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

## `@nodefony/media/web/capture` — enregistrer en MP4 (WebCodecs)

Navigateur seul (ADR `0034-media-contrat.md`, D15, « Enregistrer en MP4 depuis la console ») : le son
d'un nœud Web Audio, l'image de la sortie (`<video>` ou canvas du Master image : ADR D16), des
phrases tapées pendant la prise, encodés par WebCodecs et écrits par `Mp4Muxer` (MP4 fragmenté) dans une `IByteSink`.
Budget : 4 Ko gzip au-dessus de `…/format/mp4/mux`.

```ts
import {
  createMp4Capture,
  fileSystemSink,
  memorySink,
} from "@nodefony/media/web/capture";

const out = desk.addOutput("rec-mp4", {
  source: "master",
  destination: { kind: "stream" },
  format: "stereo", // le mix tel qu'en stéréo
});
const handle = await window.showSaveFilePicker({ suggestedName: "prise.mp4" }); // à l'application
const capture = createMp4Capture({
  sink: await fileSystemSink(handle), // ou memorySink() → .blob()
  audio: { node: out.output, context: ctx },
  video, // facultatif : <video>, <canvas> ou OffscreenCanvas (la sortie, jamais une source du mélange)
  text: { language: "fra", label: "Français" }, // facultatif : une piste tx3g (+ role?, default?)
  soundDelayS: () => desk.delays.at("rec-mp4"), // facultatif : l'image attend les inserts
});
await capture.start();
capture.addCue("Bonjour"); // commence maintenant, dure jusqu'à la suivante, 4 s au plus
capture.setVideo(other); // change de source sans trou ; null : l'image s'arrête, le son continue
const { seconds, bytes, audioCodec, frames } = await capture.stop();
```

| Export                                                                                                                                 | Ce que c'est                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createMp4Capture(options)` → `IMp4Capture`                                                                                            | une prise ; rien ne démarre avant `start()`                                                                                                                                                                   |
| `IMp4Capture` : `start()`, `addCue(text, { at?, maxS? })`, `setVideo(src)`, `stop()`                                                   | `stop()` → `IMp4CaptureResult` (`seconds`, `bytes`, `audioCodec`, `videoCodec`, `frames`, `droppedFrames`, `restarts`, `repeatedFrames`, `cues`, `encoding`) ; `repeatedFrames` se lit aussi pendant la prise |
| `state`, `seconds`, `bytes`, `audioCodec`, `encoding` (`"worker"` \| `"page"`), `on("state" \| "error" \| "restart", fn)` → désabonner | `idle` → `starting` → `recording` → `stopping` → `stopped`, ou `error`                                                                                                                                        |
| `fileSystemSink(handle)` → `Promise<IByteSink>`                                                                                        | un `FileSystemFileHandle` : `createWritable()`, `writeAt` = `seek` + `write` (la durée réécrite à la fin)                                                                                                     |
| `memorySink({ maxBytes? })` → `IMemorySink` (`size`, `blob(type?)`)                                                                    | la mémoire, bornée (256 Mio par défaut) : au-delà, `FormatError` `limit`                                                                                                                                      |
| `CaptureError` (`reason` : `CaptureReason`)                                                                                            | `unsupported`, `video`, `origin`, `state`, `encoder`, `empty` — le message n'est pas du contrat                                                                                                               |
| `CaptureSource`                                                                                                                        | `HTMLVideoElement` \| `HTMLCanvasElement` \| `OffscreenCanvas`                                                                                                                                                |
| `captureWorkletMain`, `captureWorkletSource`, `CAPTURE_PROCESSOR`, `ICaptureScope`                                                     | le processeur de prise du son (texte chargé par `blob:`, comme les vumètres)                                                                                                                                  |

- **Une horloge, celle du contexte audio.** Le son est pris par un `AudioWorklet` (entrée
  `explicit` à `channels`, aucune sortie) qui date chaque paquet par `currentFrame` (Web Audio
  §1.32.3.1) : exact à la trame, sur tous les navigateurs — `MediaStreamTrackProcessor` n'est
  exposé qu'aux workers par sa spec et date sur une autre horloge. Une image affichée à
  `expectedDisplayTime` (WICG video-rvfc §2.2 ; un canvas : le temps de `requestAnimationFrame`)
  est datée par la trame que le graphe calcule à cet instant : `getOutputTimestamp()` (Web Audio
  §1.2.8) plus `baseLatency` + `outputLatency`. Mesuré au banc : une `<video>` dont le son passe
  par le graphe montre l'image quand ce son ENTRE dans le graphe ; dater par l'instant entendu
  décalait l'image de `outputLatency` (240 ms dans Chrome sans écran). Une phrase commence à la
  même horloge. Ce qui précède `start()` ou suit `stop()` est retiré à la trame près.
- **Son** : AAC-LC `mp4a.40.2` (registre AAC de WebCodecs, format `aac` : l'AudioSpecificConfig
  en `description`), **Opus** si `AudioEncoder.isConfigSupported` refuse (registre Opus : le
  `OpusHead`, pré-saut compris). L'amorçage d'un AAC n'est pas dans son flux (registre AAC §5) :
  2 112 trames, mesurées sur Chrome macOS, dites par la liste de montage (`elst`) [NV ailleurs].
- **Image** : H.264 High, Main puis Baseline (niveau 4.0 jusqu'à 1920 × 1088, 5.1 au-delà),
  format `avc` (registre AVC §5.2 : l'`avcC` en `description`), `latencyMode: "realtime"`, image
  clé chaque seconde (`keyFrame`, WebCodecs §7.13) ; plus de 12 images (0,5 s) en attente dans
  l'encodeur : l'image est sautée (`droppedFrames`) — sauf tant qu'il n'a rien rendu (il démarre). **Garde-fou** :
  rien rendu depuis 10 s, file pleine, ou une erreur — l'encodeur est relancé (fermé, recréé à la
  même configuration, image clé ; une fois par 10 s au plus ; `restarts`, évènement `restart`) ; une
  erreur moins de 10 s après la relance, ou une autre description que l'`avcC` écrit en tête :
  `CaptureError` `encoder`. Un encodeur lent qui rend encore n'est jamais relancé. Mesuré au Mac :
  des silences de l'encodeur matériel de 0,8 à 29 s rattrapés seuls, un autre jamais. **Source
  muette** (aucune image depuis `HOLD_S`, 0,5 s) : la dernière est répétée au battement du son
  (`repeatedFrames`) — la piste vidéo ne s'interrompt jamais ; `setVideo(null)` de même, jusqu'à
  l'arrêt. Taille et cadence de la source au départ ; une image
  d'une autre taille ensuite (changement de chaîne) est **mise au cadre de départ** par un
  `OffscreenCanvas`, proportions gardées, bandes noires : l'`avcC` est écrit une fois dans le
  `moov`, une autre taille exigerait une autre description dans la même piste.
- **D'où viennent les images d'une `<video>`** (`videoFrames`) : `"display"` — chaque image
  affichée (`requestVideoFrameCallback`) : chaque image de la source une fois, à son instant,
  mais elle s'arrête page cachée (autre onglet, fenêtre réduite ou entièrement recouverte) :
  l'image se fige ; `"stream"` — le flux décodé (`captureStream()` + `MediaStreamTrackProcessor`),
  qui continue page cachée, mais que Chrome échantillonne à son propre rythme : selon la phase,
  une image sur trois doublée et la suivante sautée (57 et 56 sur 150, une prise sur trois du banc
  « QUALITÉ ») ; **`"auto"`, le défaut** là où la page a les deux (Chrome) : l'affichage tant que
  la page est visible, le flux tant qu'elle est cachée (`visibilitychange`). Mesuré (banc « PAGE
  cachée », Chrome 158, 12/12) : 126 images posées sur 126 attendues pendant les passages
  cachés, 11 par l'affichage seul. Le flux redonnant la même image tant que la `<video>`
  n'avance plus, seule une image dont `currentTime` a changé est prise (une source qui cale
  reste comptée dans `repeatedFrames`) ; ses instants de capture (38,2 à 41,9 ms pour 40) sont
  ramenés sur la grille de la cadence. `capture.videoFrames` dit laquelle sert en ce moment.
  Safari et Firefox : `"display"` seul (l'image cachée de Firefox : nodefony-core#1274).
- **Réglages de l'encodeur vidéo** : `videoBitrate` (défaut : points CODÉS × 3 bit/s) et
  `videoEncoder` (`latencyMode`, `bitrateMode`, `hardwareAcceleration`, passés tels quels à
  WebCodecs). **Une source anamorphosée se code à sa taille** (SD 720×576 affichée 1024×576 :
  `displayWidth` à l'encodeur, `pasp` 64:45 au conteneur), jamais agrandie : 42 % de points en
  moins pour le même détail. Mesuré (banc « QUALITÉ », mire SD, Chrome 158, Mac, encodeur
  matériel annoncé, 12/12) : défaut 0,985 de SSIM pour 1,04 Mbit/s obtenus ; 3,5 Mbit/s visés :
  **0,998** pour 3,0 obtenus ; `latencyMode: "quality"` : 0,973 — plus bas, donc pas par défaut
  (la file tient 12 images avant de sauter, en temps réel comme en `quality` : un encodeur
  matériel a des hoquets de 100 à 500 ms quand la carte graphique compose aussi la page — à 3
  images, une prise HD perdait 10 % de ses images au banc, 70 à 90 % sur un Mac Intel, console
  visible ; à 12 : 0 en 1 min 28, mesuré le 12/12). Une prise d'une source
  déjà encodée est une SECONDE génération : son débit se choisit au moins égal à celui de la
  source (D17, « Qui a la meilleure qualité, selon la source »).
- **Encodée dans un Worker** (`encode.worker.ts`, option `worker`, `true` par défaut) : les
  encodeurs, l'écrivain, l'image tenue, la relance et les phrases tournent dans le **même cœur**
  (`encoder.ts`), dans le Worker ou sur place (`worker: false`, ou repli SILENCIEUX si le Worker
  ne démarre pas : `encoding` dit lequel). La page garde ce qui ne peut pas partir : la prise des
  images (`requestVideoFrameCallback`, `VideoFrame` d'une `<video>`), leur datation sur l'horloge
  du graphe, et la cible (une fonction ne passe pas d'un fil à l'autre). Le son va du processeur
  au Worker par un `MessageChannel` direct, sans passer par la page. Ce qui passe : l'image
  **transférée** (la poignée, pas les pixels), le paquet de son transféré, les octets rendus
  copiés une fois puis transférés. Mesuré au banc (Chrome, Mac, 640×360) : la prise coûte déjà peu au fil principal (de
  l'ordre de 1 %, dans le bruit de la mesure) ; sous blocs de 200 ms, l'image perd pareil dans
  les deux modes (sa PRISE reste sur la page). Gain attendu sur machine faible et grande image
  [NV]. Le Worker ne règle pas l'onglet caché : pour cela, décoder la source dans le Worker
  (étape 2, à concevoir).
- **L'enregistreur ne lit que la SORTIE** (D16 : sources → mélangeur d'images → Master image →
  enregistreur) : `CaptureSource` est une `<video>` (la chaîne, en attendant le mélangeur), lue
  par `requestVideoFrameCallback`, ou un canvas (`HTMLCanvasElement`, `OffscreenCanvas` : le
  Master image) lu à chaque `requestAnimationFrame`. Une piste (`getUserMedia`,
  `getDisplayMedia`, visio) n'est pas une source de l'enregistreur : elle entre par le mélangeur
  (`fromTrack`), où sa synchro se règle une fois. Une source non « origin-clean » (image d'une autre origine sans CORS) : `CaptureError`
  `origin` à `start()` (la prise ne part pas) et à `setVideo` (la prise continue) — WebCodecs
  §9.4.2 lève `SecurityError` ; un canvas qui le devient en cours de prise : l'image d'avant tient.
- **L'écart entre deux images d'une `<video>` est celui de leurs instants de média** (`new
VideoFrame(video)` sans `timestamp` : l'image à la position de lecture, WebCodecs §9.4.2) — 40 ms
  à 25 i/s, non la cadence de l'affichage ; une image déjà prise n'est pas reprise. L'ancrage reste
  l'horloge du contexte : l'écart (temps de la prise − instant de média) suit l'instant observé
  par 1/32 par image, et repart de lui sur un saut de plus de 0,1 s (chaîne, rattrapage du direct,
  recherche, pause). `start()` prend l'origine au premier paquet du processeur : le premier
  worklet d'un contexte fait passer le rendu sur son fil, et l'horloge du graphe y recule de 35 à
  65 ms (Chrome, mesuré) — prise avant, l'origine faussait les premières images.
- **Ni trou ni recul** : chaque image tient jusqu'à la suivante (durée de l'échantillon) ; un
  élément vidé (`emptied`, chaîne qui change) ne donne rien, l'image d'avant tient ; le rappel
  d'image tient à travers `load()` (mesuré au banc). `setVideo(null)` : la dernière image tient jusqu'à cet
  instant s'il n'en vient plus, le son continue ; `setVideo(src)` reprend. Une prise partie sans
  image n'en prend pas en route (`state`) : le `moov` est déjà écrit.
- **Phrases** : `addCue(texte)` clôt la précédente (à cet instant, `maxS` = 4 s au plus après son
  début) et ouvre la nouvelle ; `""` clôt sans rouvrir ; `at` (s depuis le départ) date
  autrement. Datée avant la précédente : `state` ; plus de 2 048 octets : `FormatError` `limit`.
  `textSamples` comble les trous ; rôle DASH `subtitle` (ou `caption`), `hdlr` `sbtl`. La piste
  texte avance AVEC les autres, à chaque échantillon d'image ou de son : la phrase qui a fait ses
  `maxS` est close sans attendre la suivante, le vide est écrit par pas d'1 s — une phrase n'est
  jamais écrite plus de `maxS` après son début. Un `traf` texte loin derrière l'image fige le
  demux MP4 fragmenté de VLC 3.0.24 (« buffer deadlock prevented », mesuré).
  `text.default: true` : la piste est marquée active (`tkhd` `track_enabled`, ISO/IEC 14496-12
  §8.3.2) — le lecteur l'affiche sans qu'on la choisisse ; `false` par défaut (`track_in_movie`
  seul).
- **L'onglet reste au premier plan** (mesuré par l'auteur au Mac, `chrome://media-internals`) :
  en arrière-plan, Chrome désélectionne la piste vidéo du `<video>` (`video_track_selected`
  « unset ») et n'en décode plus l'image — la prise garde le son et tient la dernière image.
- **Cibles** : `fileSystemSink` n'écrit rien sur le disque avant `close()` (WHATWG File System
  §2.5.1 : « No changes are written to the actual file on disk until the stream has been
  closed ») — une page fermée en pleine prise ne laisse rien. `memorySink` garde tout en
  mémoire jusqu'au téléchargement. `showSaveFilePicker` (WICG File System Access §3.4, Chrome et
  Edge) reste à l'application, appelé dans le geste.
- **Échec en cours de prise** (encodeur, cible pleine) : état `error`, événement `error`, la
  cible est fermée (les fragments déjà écrits se relisent), `stop()` rejette avec l'erreur.

## `@nodefony/media/web/container` — un fichier comme source de la console (WebCodecs)

Navigateur seul (ADR `0034-media-contrat.md`, D15, « Symbiose console ↔ conteneur ») : chaque piste
audio d'un MP4 devient un `AudioNode`, que l'application branche comme toute origine « nœud » de la
console. Le moteur de la console ne change pas. Budget : 5 Ko gzip au-dessus de
`…/format/mp4/demux` (4,42 Ko mesurés, 2026-12-12).

```ts
import { openContainerSource } from "@nodefony/media/web/container";

const src = await openContainerSource(file, { context: ctx }); // File, Blob ou IByteSource
for (const t of src.tracks)
  desk.addStrip(`f${t.id}`, {
    node: t.node,
    kind: "music", // le choix de l'application
    label: t.label ?? t.language ?? `piste ${t.id}`,
    layout: t.layout, // "mono", "stereo" ou le nombre de canaux
  });
src.play(); // fondu d'entrée, τ = 10 ms
await src.seek(61.5); // repart à la trame exacte ; rend l'instant atteint
src.pause(); // fondu de sortie (8 τ), puis arrêt
src.position; // l'instant joué, s — `timeAt(contextTime)` pour caler une image
await src.close();
```

| Export                                                                                                                     | Ce que c'est                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `openContainerSource(source, { context, aheadS?, tracks?, signal?, demuxer?, video?, videoFrames? })` → `IContainerSource` | ouvre, décode la première fenêtre (2 s par défaut), charge le processeur ; rien ne sonne avant `play()`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `IContainerSource` : `play(at?)`, `pause()`, `seek(s)`, `close()`, `timeAt(t)`, `contextTimeAt(s)`                         | `info`, `tracks`, `skipped` (pistes écartées), `video` (l'image, `video: true`, sinon `null`), `duration` (celle du film), `end` (la FIN de la présentation : la dernière image plus sa durée, bornée par la fin du son qui mène ; sans image, la fin du son ; `null` inconnue — ce sur quoi caler une sortie), `state`, `position`, `buffered`, `on("state" \| "error", fn)` ; `play(at)` : pas avant l'instant `at` du contexte (départ programmé, à l'ÉCHANTILLON : au milieu d'un quantum de rendu s'il le faut) ; `contextTimeAt(s)` : l'instant du contexte où l'instant `s` du fichier joue, NaN quand l'horloge ne court pas (un saut en lecture dit encore `playing`) |
| `IContainerTrack`                                                                                                          | `id`, `node`, `label?`, `language?` (tel que le fichier le dit), `layout`, `channels`, `sampleRate`, `codec`, `order`, `track`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `ContainerSourceState`                                                                                                     | `paused` → `waiting` (données en route) ↔ `playing` → `ended` ; `error`, `closed`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ContainerSourceError` (`reason`)                                                                                          | `unsupported` (pas de WebCodecs ou d'`AudioWorklet`, aucune piste décodable), `decoder`, `state`, `limit` — `FormatError` à part                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `blobByteSource(blob)` → `IByteSource`                                                                                     | un `Blob` ou un `File` lu par tranches (`slice`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `decodedOrder(track)` → `{ order, perm }`                                                                                  | l'ordre des canaux à la sortie du décodeur, et la permutation vers celui de Chromium                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `IContainerVideo` (`video: true`) : `image`, `width`, `height`, `track`, `thumbnail(canvas, everyMs?)`, `feed`, `failed`   | l'image du fichier sur l'horloge de son son : `mixer.add(id, src.video.image)` ; en pause, `image.refresh()` redonne l'image tenue au mélangeur qui la veut (PRÊT, antenne) ; une vignette de tête dessinée au plus 4 fois par s ; `failed` : le décodeur d'image en erreur, le son continue ; `feed` : la même image SEULE, en `IFrameFeed`, pour un écran (`screens.output`, voir `@nodefony/media/web/screens`) — donnée à son instant, pas d'avance                                                                                                                                                                                                                        |
| `containerWorkletMain`, `containerWorkletSource`, `CONTAINER_PROCESSOR`, `halfTaps`, `HALF_TAPS`                           | le processeur de lecture (texte chargé par `blob:`, comme les vumètres) ; le rayon du filtre                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

- **L'image du fichier (`video: true`), sur l'horloge de SON son.** La piste vidéo est lue par le
  MÊME lecteur que le son, décodée par `VideoDecoder` (W3C WebCodecs §4), et chaque image part au
  mélangeur à l'instant où le graphe calcule son son (`timeAt(graphTimeAt(ctx, now))`, l'heure dont
  la prise REC date ses images) : pas de `<video>`, pas de seconde horloge, l'image ne peut pas
  dériver du son. Au plus `videoFrames` (4) images décodées d'avance, anneau fixe, chaque
  `VideoFrame` fermée sur tous les chemins ; une image non voulue (ni antenne ni PRÊT) n'est pas
  poussée. Le saut montre l'image EXACTE (les images décodées depuis l'image clé, avant le point,
  fermées sans être montrées) ; à l'arrêt, la dernière image tient. Le début de présentation de la
  vidéo (`elst`, `IVideoTrack.startTicks`) est appliqué. Le code n'est chargé que si l'on demande
  l'image : une source son seul ne paie rien (budget de l'entrée inchangé). Mesuré au banc Chrome
  (H.264 à images B + AAC) : écart son rendu − image poussée de −2,7 à +10,7 ms, médiane 0. Pas
  encore : la rotation, le désentrelacement, un fichier sans aucune piste son.

  ```ts
  const src = await openContainerSource(file, { context: ctx, video: true });
  if (src.video !== null) mixer.add("fichier", src.video.image);
  src.video?.thumbnail(headCanvas); // la vignette de la tête de tranche
  ```

- **L'onde des pistes, pour les têtes de tranche.** Entrée à part,
  `@nodefony/media/web/container/waveform` (0,12 Ko ; le calcul chargé à la demande) :
  `computeWaveform(blob, { columns?, tracks?, share?, signal?, worker? })` → une `IWaveform` par piste
  audio décodable, `{ trackId, columns, durationS, low, mid, high }`, trois `Uint8Array` de crêtes
  0 … 255 (255 : le plus fort de la piste). Graves sous `LOW_HZ` (250 Hz), aigus au-dessus de
  `HIGH_HZ` (2,5 kHz), médiums entre, par deux passe-bas à un pôle (pentes de 6 dB/oct : la bonne
  couleur domine, les autres ne sont pas nulles). Calculée UNE fois, dans un Worker (sinon sur
  place), UNE lecture du fichier pour toutes les pistes, en ne prenant que `share` d'un cœur (0,5
  par défaut : un Pi qui joue sa console garde la main) ; dessinée une fois par l'application, le
  curseur de lecture en `transform`. Mesuré (Chrome, Mac) : une minute stéréo AAC en 174 à 225 ms à
  100 % d'un cœur, le double à 50 % ; dans l'application, par le Worker, le fil de la page jamais
  retenu plus de 2 ms.

  ```ts
  import { computeWaveform } from "@nodefony/media/web/container/waveform";
  const waves = await computeWaveform(file, { columns: 400 }); // une par piste
  ```

- **Un compteur commun.** UN `AudioWorklet` à N sorties (une par piste) lit toutes les pistes sur
  le compteur de trames du contexte, dans le même appel de `process` (Web Audio §1.32) : deux pistes
  d'un fichier ne s'écartent pas d'un échantillon. Mesuré au banc Chrome : une impulsion simultanée
  sur 4 pistes FLAC, PCM, Opus et AAC sort à la même trame ; de même à 48, 44,1, 96 et 22,05 kHz.
  Chaque piste sort d'un `GainNode` à 1 (la sortie `k` du processeur) : `addStrip` branche la
  sortie 0 d'un nœud.
- **Par blocs, jamais le fichier.** `Mp4Demuxer` lit par fenêtre ; `AudioDecoder` (W3C WebCodecs
  §3) décode sur le fil principal une fenêtre d'avance par piste (`aheadS`, 2 s) ; chaque bloc part
  au processeur par `postMessage`, transféré — aucun `SharedArrayBuffer` : la page n'a pas à être
  isolée (COOP/COEP). L'anneau d'une piste tient `aheadS` + 1 s. Mesuré sur 2 h virtuelles : le tas
  stable pendant la lecture, 1,3 Mio lus d'avance au plus.
- **Le temps de la présentation.** L'amorçage dit par le fichier (liste de montage, ISO/IEC 14496-12
  §8.6.6 ; `iTunSMPB`) est retiré, la fin (remplissage, durée de piste) coupée. Ce que le décodeur
  retire lui-même se lit au premier bloc rendu après chaque configuration : Chrome retire le
  pré-saut d'un Opus (`OpusHead`, RFC 7845 §4.2) à CHAQUE configuration, pas l'amorçage d'un AAC
  (mesuré, Chrome 158). Limite : un pré-saut plus long que le premier paquet n'est pas couvert.
- **Le saut** repart à la trame du contexte la plus proche : lecture depuis le point d'accès
  0,2 s plus tôt (RFC 7845 §4.6 : 80 ms au moins pour Opus), décodeurs neufs, trames antérieures
  jetées. Mesuré exact à la trame en FLAC, PCM, Opus, AAC et FLAC à 44,1 kHz rééchantillonné. Une
  source sans taille (`size: null`) ne saute pas : `FormatError` `seek`.
- **Aucun saut de gain (D5).** Lecture, pause, saut et manque de données passent par un gain commun
  mené comme `setTargetAtTime` (τ = 10 ms) ; « à zéro » à 8 τ. Données en retard : le fondu part
  AVANT d'en manquer, le compteur s'arrête (`waiting`), la reprise repart de la même trame.
  Dérivée seconde mesurée ≤ × 1,04 celle d'un sinus de 1 kHz (critère : × 1,44).
- **Rééchantillonnage** (piste ≠ contexte) dans le processeur : sinc fenêtré par Kaiser (β = 9),
  ±32 zéros de la fréquence la plus basse, polyphasé sur le rapport exact (compté en entiers),
  chaque phase ramenée à un gain continu de 1. THD+N mesuré (20 Hz – 20 kHz, sinus à −1 dBFS) :
  −110 dB de 44,1 à 48 kHz, −109 dB de 48 à 44,1, −152 dB de 96 à 48 ; −0,1 dB au plus jusqu'à
  19 kHz. La transition est centrée sur la Nyquist la plus basse : ce qui la passe ne retombe
  qu'au-dessus de 20 kHz (une image à 23,1 kHz d'une raie à 21 kHz : −23 dB). Coût : ≈ 210 ns par
  trame et par canal (4 pistes stéréo à 44,1 kHz : 8 % d'un cœur dans Chrome au Mac) ; à la même
  fréquence, une copie (0,9 %).
- **L'ordre des canaux** (`order`) : `chromium` = celui de Chromium à la sortie du nœud (5.1 :
  L R C LFE SL SR ; 7.1 : L R C LFE BL BR SL SR). FLAC et PCM : le décodeur rend l'ordre du
  conteneur, réordonné par sa table (RFC 9639 §9.1.3 ; `chnl`, ISO/IEC 23003-5) ; Opus et AAC en
  5.1 et 7.1 : le décodeur de Chrome rend DÉJÀ cet ordre (mesuré, Chrome 158). Tout le reste :
  `unknown`, rendu tel quel, jamais deviné.
- **Brancher avant de jouer** : le processeur ne tourne que tiré par la destination ; tant que
  les nœuds n'y mènent pas, `play()` reste en `waiting`.
- **Non essayé** : Safari, Firefox, l'iPhone ; un ordre de canaux hors 1, 2, 6 et 8 ; la vidéo du
  fichier (plus tard : le master image se calera sur `timeAt`).

### Le son d'un direct MSE — `openLiveAudio` (ADR `0034-media-contrat.md`, D15)

Entrée à part, `@nodefony/media/web/container/live` (2,39 Ko de plus que `web/container`) : une
page qui joue un fichier ne la paie pas.

Pour un navigateur où le son d'une `<video>` MSE n'entre pas dans Web Audio (WebKit : silence
absolu, `pieges.md`) : la lib relit les octets de son que le lecteur ajoute à son tampon, les
décode (la source ci-dessus) et les cale sur l'IMAGE de l'élément, rendu muet. Un réglage de
l'application, pas un défaut de la lib.

```ts
import { openLiveAudio } from "@nodefony/media/web/container/live";
import { createPlayer, hlsAudioFeed } from "@nodefony/media/web/player";

const live = openLiveAudio({ context: ctx, element: video }); // l'élément devient muet
desk.addStrip("tv", {
  node: live.node,
  kind: "music",
  label: "TV",
  layout: "stereo",
});
const player = createPlayer(video, {
  source: { url, live: true },
  hlsAttach: hlsAudioFeed(live),
});
// …
player.destroy();
await live.close(); // rend à l'élément son `muted` d'avant
```

| Export                                                                                                | Ce que c'est                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openLiveAudio({ context, element, aheadS?, retainS?, toleranceS?, mute?, everyMs? })` → `ILiveAudio` | le pont ; `node` branchable tout de suite, le même jusqu'à `close()`                                                                                                         |
| `ILiveAudio`                                                                                          | `node`, `state`, `stats` (`driftMs`, `resyncs`, `leadMs`, `reopens`), `append(octets, offsetS?)`, `flush(de, à)`, `heardAt(perfMs)`, `close()`, `on("state" \| "error", fn)` |
| `LiveAudioState`                                                                                      | `opening` → `paused` (l'élément ne joue pas) ↔ `waiting` (recalage) ↔ `playing` ; `error`, `closed`                                                                          |

- **L'heure** : à chaque image montrée (`requestVideoFrameCallback`), le son que le graphe calcule
  à cet instant contre l'image — la même heure que celle dont `createMp4Capture` date ses images :
  une prise garde l'accord qu'on entend. Au-delà de `toleranceS` (45 ms, médiane de 9 images), un
  recalage : fondu, saut, départ programmé (`play(at)`) à la trame où l'image atteint la cible.
- **Mesuré** (TV HD, 40 s) : Safari 27.2, son − image +15 à +24 ms puis −6 à +6, un seul recalage
  (le départ) ; Chrome 158, marches d'une image (40 ms) de l'horloge de la `<video>` muette, un
  recalage toutes les ~30 s — d'où le réglage : Chrome garde `createMediaElementSource`.
- **Ne fait pas** : une vitesse ≠ 1 (chaque écart recale) ; le HLS natif sans MSE (aucun octet
  à relire). Une réouverture suit une initialisation qui change de configuration, ou une erreur
  du décodeur (5 par minute au plus, puis `error`).

Le lecteur, isomorphe : `LiveMp4Demuxer` (`…/format/mp4/live`, `IDemuxer`) — `append(octets,
offsetS?)` rend `init`, `same-init`, `reconfigure`, `media` ou `skipped` ; un fragment qui recouvre
REMPLACE (W3C MSE §3.5.8), `flush(de, à)` comme `SourceBuffer.remove`, `retainS` (30 s derrière `playedS`,
l'instant joué ; ce qui reste à jouer n'est jamais oublié), `keep`
(les pistes gardées), `base` (l'instant de l'élément qui vaut 0), `span` ; `samples()` attend les
ajouts jusqu'à `close()`.

## `@nodefony/media/switcher` — le mélangeur d'images, son état (isomorphe)

L'état d'une régie, sans une image (ADR `0034-media-contrat.md`, D16, maquette
`adr/maquettes/regie-tv.html`) : ni DOM, ni horloge — chaque geste reçoit `now` (s, une horloge
monotone de l'appelant ; dans la console, celle du contexte audio). Le compositeur le LIT,
l'interface le pilote, un serveur peut le tenir (témoins, télécommande).

```ts
import {
  Director,
  Switcher,
  Watchdog,
  afvDefault,
} from "@nodefony/media/switcher";

const sw = new Switcher({ transition: "mix", durationS: 1 });
sw.add("tv", now); // la première à l'antenne
sw.add("cam", now); // la seconde en PRÊT
sw.setLever(0.5, now); // la T-bar à mi-course : les deux à l'antenne
sw.auto(now); // finit seule à la durée réglée
// à chaque image du compositeur :
sw.tick(now);
const gain = sw.afvGain("tv"); // le son qui suit l'image, à puissance constante
```

| Export                                                                                                     | Ce que c'est                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Switcher({ transition?, durationS? })`                                                                    | `add`, `remove`, `setPreview`, `setLayers(calques)` (la liste remplace la précédente ; `null`, ou la raison du refus — « Les calques », plus bas), `compose(id, calques, now)` (« Les compositions », plus bas), `cut`, `cutTo`, `auto`, `setLever(0…1)`, `fadeToBlack`, `tick` (un `setLever` qui ne déplace rien n'est pas un geste : rien n'est désarmé) ; gestes datés : `arm(nom, "cut" \| "auto", at, { to?, end? })`, `disarm(nom \| null, now)`, `armed`, `rebase(ds)` ; `program`, `preview`, `transitioning`, `moving` (AUTO ou noir en route : redessiner), `autoSince`, `state`, `share(id)`, `afvGain(id)`, `tally(id)` ; `onChange`, `onTake`, `onArmedEnd` |
| `ISwitcherState`                                                                                           | `program`, `preview`, `position` (0…1), `lever` (0 haut … 1 bas), `direction`, `transition`, `durationS`, `auto`, `scenes` (les compositions, par nom), `autoFrom` et `autoSince` (le départ de l'AUTO, NaN sans AUTO), `black`, `toBlack`, `blackFrom` et `blackSince` (le dernier départ du noir), `programSince`, `armed` (les gestes armés, par départ)                                                                                                                                                                                                                                                                                                               |
| `shareIn`, `afvGainIn`, `tallyIn` (état) ; `positionAt`, `blackAt`, `shareAt`, `afvGainAt` (état, instant) | des fonctions de l'état seul (`switcher/view.ts`) : une page qui lit l'état reçu de son Worker ne charge pas la classe. Les secondes disent la position, le noir et le gain du son qui suit à TOUT instant, depuis les départs de l'état — le calcul même du `Switcher` à chaque image (ADR D18, F7)                                                                                                                                                                                                                                                                                                                                                                      |
| `IArmed`, `IArmedEnd`, `ARMED_MAX` (8)                                                                     | un geste armé `{ name, gesture, to, at, end }` (`end` NaN : calé sur son départ) ; sa fin `{ armed, outcome, at }`, `outcome` `fired` \| `disarmed` \| `overridden` \| `void`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `TransitionKind`, `Tally`, `ITake`                                                                         | `mix` \| `dip` \| `wipe` ; `program` \| `preview` \| `null` ; `{ from, to, at, by }` (`at` : l'instant de la coupe, la FIN d'une transition)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `afvDefault(kind)`                                                                                         | le son suit l'image par défaut : `broadcast` oui, `voice` et `music` non (un défaut, réglable par tranche)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `Director({ speakS?, minShotS?, pauseS?, wide? })`                                                         | la régie auto : `voice(id, parle, now)`, `forget`, `manual(now)`, `decide(vue, now)` → `IDirectorDecision` (`reason`, `preview`, `take`, `speakers`, `waitS`) ; une décision, jamais un geste                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `Watchdog({ stallS?, blackS? })`                                                                           | le secours : `watch`, `unwatch`, `frame(id, now, noire?)`, `fault(id, now)` → `stalled` \| `black` \| `null`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

- **Le levier** : tiré au bout, PRÊT et ANTENNE s'échangent et il RESTE au bout ; la suivante se
  tire dans l'autre sens (`direction`). Ramené à son départ, la transition est abandonnée. Un CUT
  ne le bouge pas.
- **Les témoins** : pendant une transition, les DEUX sources sont `program` (les deux sont vues) ;
  une source vue dans un calque aussi.
- **Les calques** (`ILayer[]`, du dessous vers le dessus, posés sur l'antenne et sous le fondu au
  noir) : `{ id, source, rect, crop?, fit?, align?, opacity, yields? }`. `rect` et `crop` en part de
  l'image, 0 … 1, l'origine en HAUT à gauche ; `source: null` : du noir, le fond d'une composition ;
  `fit` : `contain` (entière, sans bandes) ou `cover` (coupée) ; `align` : où elle se tient dans sa
  place. La même source peut être sur deux calques. Ils survivent à un autre PRÊT et à une coupe ;
  un calque part avec sa source, ou, avec `yields`, quand elle passe plein écran. Son son qui suit
  l'image reste coupé : le son est celui de l'image principale.
- **Les préréglages** : `cornerLayer(source, "tl" | "tr" | "bl" | "br", taille)` (l'incrustation),
  `gridLayers(sources, fit?)` (deux : côte à côte ; quatre : 2 × 2 ; neuf : 3 × 3), des fonctions
  pures à passer à `setLayers`. `layersRefusal(calques, connue, antenne)` rend la raison d'un refus
  (`LayersRefusal`) : `count` (plus de `LAYERS_MAX`, 17), `id`, `source`, `on-air`, `rect`, `crop`,
  `align`, `opacity` ; une liste refusée ne change rien.
- **Les compositions** : `compose(id, calques, now)` fait d'une liste de calques une SOURCE — en
  PRÊT, coupée, fondue, armée comme une autre (`mixer.compose(id, calques)`, sans l'instant).
  Redonner le même `id` remplace ses calques aussitôt, même à l'antenne : pour passer d'une
  disposition à l'autre par une transition, composer la seconde sous un AUTRE nom, puis AUTO.
  `null` la retire. Une source qui part laisse sa case noire. Refus : ceux des calques, et `id`
  pour un nom vide ou celui d'une source ; une composition dans une autre est refusée (`source`).
  Le son qui suit l'image est celui de la PREMIÈRE case remplie.
- **Les dispositions** : `layoutLayers(genre, sources, options?)` rend ces calques, sur un fond noir
  (`null` : une case vide, qui garde sa place) ; `layoutCells(genre, nombre, options?)`, les seuls
  rectangles. `genre` : `side` (côte à côte), `grid` (2 × 2 pour quatre), `main` (une grande à
  gauche, les autres en colonne), `corner` (une plein cadre, les autres dans un coin). Options :
  `fit`, `margin`, `gap` (part de la largeur, le même à l'œil en hauteur), `aspect` (celui de la
  sortie, 16/9), `corner`, `size`. `SAFE_AREA` : l'action à 3,5 % de chaque bord, le texte à 5 %
  (UER R 95 v1.1, note 5) ; `corner` prend l'action par défaut, les autres vont au bord.

  ```ts
  mixer.compose("quatre", layoutLayers("grid", ["tv", "cam", "ecran", null]));
  mixer.setPreview("quatre");
  mixer.auto();
  ```

- **Une transition à soi** : `mixer.addTransition(nom, { glsl, shares })`, puis
  `setTransition(nom)`. `glsl` (GLSL ES 1.00) :
  `vec3 blend(vec3 a, vec3 b, vec2 uv, float p)` — `a` la sortante, `b` l'entrante, `uv` l'origine en
  HAUT à gauche, `p` l'avancement, `size` la taille de la sortie en pixels. `shares` : des points
  `[avancement, part de la sortante, part de l'entrante]`, de `[0, 1, 0]` à `[1, 0, 1]` — le son qui
  suit l'image les suit. Compilée à l'ajout, sur la vraie carte : refusée, `MixerError`
  `transition`, le détail en `cause`, l'antenne intacte. Sans image (`Switcher` seul) :
  `define(nom, shares)`. L'état porte `transition` (le nom) et `shares`.
- **Les parts** : fondu et volet linéaires (1 − p, p) ; passage par le noir en deux moitiés.
  `afvGain` : sin / cos de la part (−3 dB chacune à mi-fondu, niveau perçu constant pour deux
  sources sans rapport), puis le fondu au noir.
- **Une source qui part** : à l'antenne, le noir la remplace — rien ne monte tout seul.
- **Les gestes datés** (ADR D18) : `arm(nom, geste, at, { to, end })` arme une coupe ou un AUTO
  qui part seul au premier `tick(now)` où `now ≥ at` — la coupe tombe sur cette image, l'AUTO
  compte sa position depuis `at` (juste dès la première image, même vue en retard). Un état
  distinct d'un AUTO qui joue : rien n'est bloqué en attendant. La cible (`to`, la PRÊTE par
  défaut) est fixée à l'armement : changer le PRÊT ne la change pas. `end` : `at` est la FIN
  (la sortie calée) — une autre durée d'AUTO déplace le départ, jamais la fin. Un nom déjà
  armé est remplacé ; 8 au plus. Une coupe, un AUTO, le levier à la main désarment tout
  (`overridden`) ; le fondu au noir et le PRÊT, non. Sans objet à l'échéance (source retirée
  ou à l'antenne, un AUTO déjà en cours) : `void`. Un AUTO parti est une transition dès son
  instant, même à la position 0 : PRÊT refusé, une coupe le finit. « Atteint » s'entend à
  `INSTANT_EPS` près (0,1 ms, exporté) : un instant né d'un compte d'échantillons ne manque
  pas sa case d'un arrondi ; la fin d'un AUTO aussi.
- **Défauts** (réglables) : une voix compte après 1 s, un plan tient 3 s, un geste suspend la régie
  auto 10 s ; figée après 2 s sans image nouvelle, noire après 5 s. Seules les sources
  surveillées comptent (un canvas immobile n'est pas en défaut).

### L'image d'un direct MSE — `openLiveVideo` (ADR `0034-media-contrat.md`, D27)

En pratique, une option de la source HLS — l'élément est le défaut :

```ts
import { hlsDriver } from "@nodefony/media/web/sources";
hlsDriver({ image: "decode" }); // tient sa cadence page cachée (Firefox : 0,2 → 25 images/s)
```

Le morceau (`web/container/liveVideo`) est chargé à la demande ; il n'a pas d'entrée du paquet.

| Export                                                            | Ce que c'est                                                                                                                                                        |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openLiveVideo({ element, fallback, maxFrames? })` → `ILiveVideo` | `image` (à donner au mélangeur, la même pour toute la vie du pont), `state`, `append(octets, offsetS?)`, `flush(de, à)`, `restart()` (une autre lecture), `close()` |
| `LiveVideoState`                                                  | `opening` (l'image de `fallback`) ↔ `playing` ; `error` (5 erreurs par minute : `fallback` jusqu'à `restart()`), `closed`                                           |
| `hlsVideoFeed(cible)` → `HlsAttach`                               | recopie les ajouts et les vidages d'hls.js qui portent de l'image                                                                                                   |
| `createWake(fn)` → `IWake` (`web/container/wake`)                 | un réveil à l'heure page cachée (`set(ms)`, `off()`) : un Worker, ouvert seulement page cachée                                                                      |

Ce qu'il coûte, ce qu'il ne fait pas : ADR D27.

### Le son suit l'image (AFV) : le mélangeur mène la tranche

Le mélangeur d'images calcule le gain (`afvGain(id)`), la console le porte (`channel.afv(gain)`).
La lib ne sait pas QUELLE tranche suit QUELLE image : l'application le dit, par le même `id`
pour la tranche et l'image. `followImage` (`@nodefony/media/web/mixer`) fait la liaison : à
chaque état, chaque tranche qui suit reçoit son gain, et seulement s'il a changé. Avec une
horloge du son (`clock` : `createRegie(ctx)` de `@nodefony/media/web/clock`), un AUTO et un fondu
au noir — à la main ou armés — sont **posés d'avance** en une courbe (`afvCurve`) : le son
bascule à l'échantillon, avec l'image (ADR D18, F7).

```ts
import { afvDefault } from "@nodefony/media/switcher";
import { followImage } from "@nodefony/media/web/mixer";

// Par tranche à image : suit-elle l'image ? Un défaut par type, réglable (ADR D16).
const follow = followImage(mixer, (id) => desk.channel(id), [
  ["tv", afvDefault("broadcast")],
  ["cam", afvDefault("voice")],
]);
follow.set("cam", true); // la webcam suit aussi
follow.set("tv", false); // ne plus suivre : le son revient (afv(1)), le fader ne bouge pas
follow.forget("cam"); // image retirée : sa tranche retrouve son son si elle suivait
follow.stop(); // mélangeur fermé : chaque tranche menée retrouve son son

// Programmé : le temps de régie et son contexte ; recalé quand la régie change d'état.
follow.clock(regie);
regie.onState(() => follow.resync());
```

`followImage(mixer, channel, initial?, clock?)` ne demande au mélangeur que `state`,
`now()` et `on("state")` (`IFollowSource`), et à la tranche que `afv(gain, at?)` et, pour le
programmé, `afvCurve(values, at, durationS)` (`IFollowTarget`) ; à l'horloge, `context` et
`offset` (régie − contexte ; NaN en roue libre : la courbe se pose sur un décalage pris à
l'instant, `mixer.now() − currentTime`) — `IRegie` l'est. Sans horloge, ou pour une tranche
sans `afvCurve`, par messages : le gain à l'instant, relu toutes les 40 ms
(`AFV_MESSAGE_MS`) tant qu'un AUTO ou un fondu au noir dure. `channel(id)` peut rendre `null`
(pas de tranche : rien n'est appelé).

L'état n'est PAS émis à chaque image : un AUTO, un fondu au noir disent leur départ et leur
fin (deux états par geste, ADR D18 critère 7). `state.position` et `state.black` sont ceux
de l'instant de l'état ; maintenant : `positionAt(mixer.state, mixer.now())`,
`blackAt(…)` — `mixer.tally`, `share`, `afvGain` lisent déjà à `now()`. Une animation
de page (levier, voyants) se fait en CSS à partir de l'état reçu, pas à chaque image.

- **Le gain** : 1 à l'antenne, 0 hors antenne ; pendant une transition, sin / cos de la part
  (−3 dB chacune à mi-fondu, niveau perçu constant) ; le fondu au noir y est compris. Une image
  retirée du mélangeur donne 0 : sa tranche se tait si elle suit.
- **Le défaut** : `afvDefault(kind)` — `broadcast` suit (une chaîne, un fichier : image et son
  vont ensemble) ; `voice` et `music` non (on entend qui parle quelle que soit l'image ; le fond
  reste). Un défaut, jamais une règle : chaque tranche se règle. Une tranche sans image (son seul)
  ne suit rien : ne pas l'appeler.
- **Ce qui ne bouge pas** : le fader (sa position reste celle de l'opérateur). L'AFV a son gain à
  lui, entre le fader et le mute, BRANCHÉ seulement hors du repos (≠ 1) : une tranche à l'antenne
  ou qui ne suit pas n'en paie pas le nœud ; sur la banque WebAssembly, c'est le gain de sortie de
  l'emplacement (aucun nœud). Le **mute l'emporte** : un gain à part, le produit des deux.
- **Le programmé** (`createAfv`, `AFV_POINTS` = 65, `afvLead`) : une seule recette de pose —
  `cancelScheduledValues(0)`, `setValueAtTime(valeur calculée, maintenant)`, puis la courbe ou la
  rampe ; jamais de courbe dans le passé (avance `max(20 ms, baseLatency + 256/sr)`). Un geste
  armé est posé 2 s avant son départ (`AFV_HORIZON_S`), pas avant. Limites : une coupe armée qui
  tombe pendant un mouvement n'est pas posée d'avance (l'état de son départ la fait) ; une
  courbe interrompue en route laisse une marche d'au plus pente × avance / 2 (≈ 0,8 % sur un
  AUTO d'une seconde).
- **Ce qui le suit** : tout ce qui part de la sortie de la tranche — le mix, les envois post-fader,
  les mix-minus. **Ce qui l'ignore** : les écoutes PFL et AFL et les envois pré-fader (un retour de
  scène ne se coupe pas quand la caméra change de plan), comme sur une console dont le fader est
  commandé par le mélangeur vidéo ; le mute, lui, ferme toujours un envoi pré-fader.
- **Permis au programme protégé** (`broadcast`, `locked`) : une décision d'antenne, pas un
  traitement.
- **Sans clic** : chaque appel est une rampe (`RAMP_TAU_S`) ; 25 appels par seconde pendant une
  transition suivent la course — mesuré au rendu réel (`tests/clientMediaRender.test.ts`).
  N'appeler que si la valeur change : hors transition, l'état ne bouge pas et rien ne part au fil
  audio.
- **Le fil** : `mixer.on("state")` arrive dans la page ; aucune boucle à tenir (pas de
  `requestAnimationFrame`), donc rien ne tourne quand rien ne change. Preuves :
  `tests/clientMediaFollowImage.test.ts`.

## `@nodefony/media/generate` — les sources générées (isomorphe)

La mire, le PLUGE, le son d'alignement, le bruit de réglage et le blip de l'amorce (ADR
`0034-media-contrat.md`, D19) : des tableaux typés calculés UNE fois, rien du DOM — la page, le
Worker du mélangeur ou un serveur les emploient de même. Chaque choix cite sa norme
(`references/normes.md`) ; ce que la norme ne dit pas est marqué [A] dans le code.

```ts
import { colorBars, lineup, EBU_R68_CREST } from "@nodefony/media/generate";

// L'image : trois plans I420 décrits pour WebCodecs.
const bars = colorBars({ width: 1920, height: 1080 }); // RP 219-1, 8 bits
const frame = new VideoFrame(bars.data, {
  format: bars.format,
  codedWidth: bars.width,
  codedHeight: bars.height,
  layout: [...bars.layout],
  colorSpace: bars.colorSpace,
  timestamp: 0,
});

// Le son : un tampon à lire EN BOUCLE (phase continue d'un tour à l'autre).
const l = lineup({ sampleRate: ctx.sampleRate, channels: "7.1" }); // séquence UER
const buffer = new AudioBuffer({
  numberOfChannels: l.channels.length,
  length: l.channels[0].length,
  sampleRate: l.sampleRate,
});
l.channels.forEach((c, i) => buffer.copyToChannel(c, i));
const src = new AudioBufferSourceNode(ctx, { buffer, loop: true });
// l.crest (1/8 par défaut, EBU_R68_CREST) se DÉCLARE avec le signal (UIT-R BS.1726).
```

| Fonction                                                                                | Rend                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `colorBars({ width, height, bits?, sampleRateHz?, …IColorBarsLook })`                   | `IYuvImage` : la mire en Y'CbCr — SMPTE RP 219-1 (défaut) ou les barres UER 100/0/75/0 (`pattern: "ebu"`). Calculée en Y'CbCr et non dessinée en RGB : le PLUGE −2 % et les options sous le noir / au-dessus du blanc sont hors de ce qu'un RGB 0–255 porte. Taille paire ; 8 (défaut), 10 ou 12 bits. `sampleRateHz` : 74,25 MHz pour 1920 et 1280 de large, la forme des fronts en dépend                                        |
| `IColorBarsLook`                                                                        | l'allure, sans la taille : `pattern` (`rp219` \| `ebu`), `gray1` (40 %), `gray4` (15 %), `chroma` (`white75` \| `white100` \| `+I` \| `-I`, ce dernier met +Q en `*3`), `extremes` (sous-motifs `*5` et `*6` ensemble), `riseNs` (55). `checkColorBarsLook(look)` la vérifie SANS le calcul (le mélangeur refuse dans la page, calcule dans son Worker)                                                                            |
| `pluge({ width, height, bits? })`                                                       | `IYuvImage` : le PLUGE de UIT-R BT.814-4 (annexe 2) — fond noir, carré blanc 100 %, plages et fines bandes à ±2 % du noir                                                                                                                                                                                                                                                                                                          |
| `yuvImage(width, height, bits, data)`                                                   | `IYuvImage` : décrit pour WebCodecs (`format`, `layout` en octets, `colorSpace` BT.709 plage réduite) trois plans I420 qu'on a calculés soi-même                                                                                                                                                                                                                                                                                   |
| `lineup({ sampleRate, channels?, sequence?, crest? })`                                  | `ILineup` (`channels: Float32Array[]`, `seconds` d'un tour, `crest`) : mono 1 kHz (R 49 Table 1) ; stéréo, la gauche coupée 0,25 s toutes les 3 s (R 49 Table 2, en fin de période : Tech 3304 Figure 1) ; 5.1 BLITS (Tech 3304 §4.1, défaut) ou `sequence: "ebu"` ; 7.1 la séquence UER (§4.2 : L, C, R, SR, BR, BL, SL ; LFE 80 Hz). Les voies dans l'ordre de la lib (D14). Toutes les coupures tombent sur un passage par zéro |
| `calibrationNoise({ sampleRate, color?, rmsDbfs?, channels?, lowHz?, highHz?, seed? })` | `INoise` : bruit rose (défaut) ou blanc, ST 2095-1 Table 1 ; voies DÉCORRÉLÉES ; périodique (la période est le tampon, ≥ 10 s : la boucle n'a pas de jointure) ; déterministe (même `seed`, même signal)                                                                                                                                                                                                                           |
| `blip({ sampleRate, rate?, crest? })`                                                   | le blip de l'amorce : voir « L'amorce » sous `web/mixer`                                                                                                                                                                                                                                                                                                                                                                           |

| Constante                                         | Valeur, source                                                                           |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `EBU_R68_CREST`                                   | 1/8 de la pleine échelle en crête, −18,06 dBFS (UER R 68, Table 1 et note 2)             |
| `SMPTE_RP155_CREST`                               | 0,1, −20 dBFS (SMPTE RP 155 §2.1)                                                        |
| `ST2095_RMS_DBFS`                                 | −21,5 dBFS RMS, le bruit rose de ST 2095-1                                               |
| `ALIGNMENT_RMS_DBFS`                              | −18 dBFS RMS, le niveau d'alignement de l'écoute de référence (Tech 3276 §2.5) [A : RMS] |
| `LEADER_S`, `LEADER_FLASH_S`, `LEADER_LAST_DIGIT` | 10, 2, 3 : l'amorce de R 49 (8 s d'appel, 2 s de noir), le dernier chiffre affiché       |

**Erreurs** : `GenerateError`, `reason` `"size"` (taille impaire, nulle, trop grande) ou
`"option"` (réglage hors bornes, BLITS demandé hors 5.1). Le type ne protège pas un appelant
JavaScript ni un message reçu : chaque entrée est revérifiée.

**Pièges** :

- un `IYuvImage` en 10 ou 12 bits est un `Uint16Array` au boutisme de la machine — ce
  qu'attend `VideoFrame` (`I420P10`, `I420P12`) ;
- la mire n'est EXACTE qu'en passage direct : une mise à l'échelle, un fondu ou un encodeur
  RGB l'abîment (le sous-noir de Chrome sur macOS : `references/pieges.md` « Sources générées ») ;
- le niveau d'alignement est une CRÊTE (R 68, RP 155), le bruit une valeur EFFICACE (ST 2095-1) :
  à −18 dBFS de crête, un sinus est à −21 dBFS RMS.

## `@nodefony/media/web/mixer` — le compositeur d'images (WebGL, Worker)

Des sources d'images mélangées en UNE sortie d'antenne (ADR `0034-media-contrat.md`, D16), l'état
étant celui du `Switcher`. Le rendu tourne en WebGL dans un Worker (`OffscreenCanvas`), dans la
page s'il ne démarre pas. La sortie est un `IFrameFeed` que l'enregistreur prend tel quel.

```ts
import { createMixer, fromCanvas, fromVideo } from "@nodefony/media/web/mixer";
import { createMp4Capture } from "@nodefony/media/web/capture";

const mixer = await createMixer({ canvas: pgm }); // `canvas` : montre l'antenne (facultatif)
mixer.add("tv", fromVideo(video)); // la première à l'antenne
mixer.add("scene", fromCanvas(scene3d)); // la suivante en PRÊT
mixer.auto(); // fondu à la durée réglée
const rec = createMp4Capture({ sink, audio, video: mixer.output }); // images par le canal direct
await rec.start();
// …
mixer.close(); // rend Worker, contexte WebGL, images tenues
```

| Export                                                                       | Ce que c'est                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createMixer(options?)`                                                      | `width`, `height` (1920 × 1080), `rate` (25), `transition`, `durationS`, `canvas`, `worker` (`true`), `webgl1`, `stallS` (2 : le secours) ; `MixerError` `unsupported` sans WebCodecs, `webgl`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `IMixer`                                                                     | `add(id, source)` (un `id` présent : la source est REMPLACÉE, la dernière image tient), `remove`, gestes du `Switcher` (dont `setLayers` : des images posées sur l'antenne, refusées dès la page ; plus de passage direct tant qu'il y en a ; `compose(id, calques)` : une composition), `arm(nom, geste, at, options?)` / `disarm(nom?)` (gestes datés en secondes de RÉGIE, exécutés dans le Worker ; rien d'armé sans `clock` ; un armement refusé est dit par `armed`, issue `void`), `state` (ses instants en secondes de régie une fois `clock` reçu ; deux états par AUTO ou fondu au noir, jamais un par image), `clock(perfMs, regieS, rate, offset?)` (la droite de régie : la brancher sur `regie.onLine`, ses quatre nombres tels quels — `offset`, régie − contexte, cale l'image d'un fichier à l'échantillon), `now()` (l'horloge des gestes vue de la page), `tally`, `share`, `afvGain` (à `now()`), `fault(id)`, `resting(id)` (hors de l'image : une image par seconde VOULUE, pas un défaut), `showPreview(canvas)`, `on` (`state`, `take`, `armed`, `fault`), `stats()`, `close()` |
| `mixer.output` (`IFrameFeed`)                                                | `width`, `height`, `subscribe(listener(frame, at))` (l'abonné FERME l'image ; `at` en ms de la page), `pipe(port)` (le canal direct vers un autre fil)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `fromVideo(video)`, `fromTrack(track)`, `fromCanvas(canvas)`                 | les sources ; une source non « origin-clean » est refusée à `add` ; une source à soi (`IImageSource`) : `start(push(frame, at, contextS?), wants?)` — `at` peut être À VENIR (image donnée d'avance, gardée jusque-là, 4 au plus), `contextS` l'instant du contexte audio où elle doit paraître (NaN : image tenue, retire ce qui était donné)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `generatedFeed(source, { width?, height?, rate?, now? })` → `IGeneratedFeed` | une source générée (mire, PLUGE, amorce) SEULE, en `IFrameFeed`, pour un écran sans passer par l'antenne (`@nodefony/media/web/screens`, « Toute tranche à image ») ; faite dans la page par le même code, chargé à la demande ; à FERMER (`close()`) ; `failed` : l'image n'a pu être faite                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `pipeSender(port)`, `pipeReceiver(port, onFrame)` (`engine/frames`, interne) | le protocole du canal direct : images TRANSFÉRÉES, 3 sans accusé au plus, dates en ms de l'époque Unix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `IMixerStats`                                                                | `drawMs`, `outputMs`, `inMs`, `received` (par source), `sources[id]` (`IMixerSourceStats` — le frame sync de chaque source : `received`, `unseen` remplacées avant d'être vues, `repeated` cases comblées par sa dernière image, elle à l'antenne), `unseen`, `warmed`, `direct` (sorties en passage direct), `led`, `ticked`, `lateTicks` (tics en retard d'une demi-case), `skipped` / `held` (cases sautées / tenues, battues par la régie), `repeated`, `pageDropped`, `pipeDropped`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

### L'image d'un fichier tombe sur les cases de la régie

`openContainerSource(…, { video: true }).video.image` donne ses images **d'avance** (100 ms au
plus), chacune avec l'instant du contexte audio où son son joue. Avec la régie branchée
(`regie.onLine((at, s, rate, offset) => mixer.clock(at, s, rate, offset))`), le mélangeur la
montre à SA case : celle des gestes datés. Une sortie calée sur la fin du fichier
(`arm(…, contextTimeAt(end) + offset, { end: true })`) montre donc la dernière image, puis la
cible, sans image tenue ni sautée ; un fichier programmé (`play(at − offset)`) sur une coupe
armée à `at` montre son image 0 à la case de la coupe. Sans `offset` (ou en roue libre) : à
sa date, au bruit d'un relevé d'horloge près. Rien à faire côté application que passer les
quatre nombres (ADR D18, amendement du 2026-12-20 ; banc `calee`).

### La mire et le PLUGE : `colorBarsSource`, `plugeSource` (ADR D19)

```ts
import { colorBarsSource, plugeSource } from "@nodefony/media/web/mixer";

mixer.add("mire", colorBarsSource()); // RP 219-1, à la taille de la sortie
mixer.add("mire", colorBarsSource({ pattern: "ebu" })); // barres UER 100/0/75/0
mixer.add("pluge", plugeSource()); // BT.814-4 : régler le noir, puis le blanc
```

| Fonction                 | Rend                                                                                                                                                                                                                                                              |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `colorBarsSource(look?)` | une `IImageSource` générée : la mire faite par le mélangeur DANS SON WORKER, à la taille de sa sortie, en I420 8 bits. `look` est vérifié dans la page (`checkColorBarsLook` : `GenerateError` `option`) et COPIÉ : changer l'objet ensuite ne change pas l'image |
| `plugeSource()`          | la même chose pour le PLUGE                                                                                                                                                                                                                                       |

- **Exactes seules à l'antenne** : le mélangeur sort alors l'image en passage direct, ses
  codes intacts jusqu'à l'encodeur (le PLUGE −2 % compris). Dans un fondu, une incrustation
  ou une mosaïque, elles sont composées comme toute image.
- **Images fixes** : jamais en défaut, le secours ne les surveille pas.
- **Le son de la mire est à part** : `lineup` (`media/generate`), joué par la page — la
  console le choisit d'après le master (stéréo R 49, 5.1 BLITS, 7.1 la séquence UER).

### L'amorce : `countdownSource`, `blip`, et un timecode saisi (ADR D19, étape 5)

Une horloge de décompte FAITE PAR LE MÉLANGEUR, là où il tourne — comme la mire
(`colorBarsSource`, `plugeSource`), mais qui bouge. Elle ne coupe rien : entrer à l'antenne et
en sortir sont deux gestes armés de l'application.

```ts
import { countdownSource, createMixer } from "@nodefony/media/web/mixer";
import { blip, LEADER_FLASH_S, LEADER_S } from "@nodefony/media/generate";
import { timecodeToSeconds } from "@nodefony/media/web/clock";

mixer.add("amorce", countdownSource({ ident: "Sujet 3" })); // à l'arrêt : « 10 » et l'identification
const zero = timecodeToSeconds("00:15:00:00", 25); // un instant de régie (NaN : illisible)
mixer.add("amorce", countdownSource({ zero, ident: "Sujet 3" })); // lancée : la même entrée, recalée
mixer.arm("amorce", "cut", zero - LEADER_S, { to: "amorce" }); // l'entrée
mixer.arm("zero", "cut", zero, { to: "sujet" }); // le 0
// Le blip : un tampon d'UNE image, à poser à l'échantillon sur le début de la case du flash.
const data = blip({ sampleRate: ctx.sampleRate, rate: 25 });
const t =
  Math.round((zero - LEADER_FLASH_S - regie.offset) * ctx.sampleRate) /
  ctx.sampleRate;
source.start(t); // un AudioBufferSourceNode par décompte (il est à usage unique)
mixer.add("amorce", countdownSource()); // arrêter : de nouveau à l'arrêt
```

| Export                                                   | Ce que c'est                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `countdownSource({ zero?, ident? })` (`web/mixer`)       | une `IImageSource` générée. Sans `zero` : « 10 » et `ident`. Avec `zero` (s de régie, `mixer.now()`) : un chiffre par seconde de 9 à 3, chacun sur SA case ; à `zero − 2`, UNE image de blanc 100 % (Y 235, le flash) ; puis le noir (Y 16), jusqu'au 0 et après. Lancer, recaler, arrêter : `mixer.add` de nouveau sous le même `id`. Image seule ; jamais en défaut (le secours ne la surveille pas) |
| `blip({ sampleRate, rate?, crest? })` (`media/generate`) | `Float32Array` : 1 kHz pendant une image (`rate` : 25), phase 0 au premier échantillon, crête 1/8 (`EBU_R68_CREST`). À 25 et 50 i/s, un nombre entier de périodes : il finit sur un zéro. `GenerateError` `option` hors bornes                                                                                                                                                                         |
| `LEADER_S`, `LEADER_FLASH_S`, `LEADER_LAST_DIGIT`        | 10, 2, 3 : la durée de l'amorce, le flash compté avant le 0, le dernier chiffre montré                                                                                                                                                                                                                                                                                                                 |
| `timecodeToSeconds(text, fps = 25)` (`web/clock`)        | `hh:mm:ss:ii` → secondes de régie ; NaN si illisible ou hors bornes. L'inverse de `timecodeOf`                                                                                                                                                                                                                                                                                                         |

- **Chaque image porte son instant** : le mélangeur la fait 1,5 s d'avance et la garde jusqu'à sa
  case, comme l'image d'un fichier (voir plus haut). Le flash tombe sur la case de `zero − 2`
  sans dépendre d'un minuteur ni d'un message entre fils. Une image et un réveil par seconde ;
  rien par image.
- **La règle de l'instant du blip** : `round((zero − 2 − offset) × fréquence) / fréquence`, en
  secondes du contexte — `offset` est `regie.offset` (régie − contexte). Arrondir soi-même à
  l'échantillon : ne pas dépendre de ce que fait le navigateur d'un départ entre deux
  échantillons. À reprogrammer si `offset` change (`onLine`) ; sans `offset` (roue libre) :
  aucun blip plutôt qu'un blip à côté.
- **L'entrée et la sortie sont à l'application** : `countdownSource` n'arme rien. Entrer à
  `zero − LEADER_S` par une coupe armée — l'image d'attente EST le « 10 », rien à synchroniser
  pour la première case.
- **Exactitude** : le flash et le noir sont des aplats I420 (plage réduite), exacts seuls à
  l'antenne ; les chiffres sont dessinés (un canvas), police sans empattement du système.
- Preuves : `tests/clientMediaMixerGenerated.test.ts` « l'amorce faite par le cœur »,
  `tests/clientMediaGenerate.test.ts` « le blip de l'amorce » ; banc `synchro`
  (`references/mesures.md`).

### Le secours et l'écran PRÊT : le mélangeur les tient

- **Le secours** : chaque source d'image (vidéo, piste) est surveillée par un `Watchdog`
  (`@nodefony/media/switcher`) DANS le mélangeur — là où les images arrivent, sans un message
  de plus. Pas d'image depuis `stallS` (2 s ; une source qui n'en a JAMAIS donné aussi, une
  webcam qui ne démarre pas) : `on("fault", { id, fault: "stalled", cause })`, une fois ; à la
  première image revenue, `fault: null`. `mixer.fault(id)` rend l'état. `cause` (et
  `mixer.cause(id)`, lue à l'instant) : `"hidden"` quand la `<video>` de la source est en pause
  page CACHÉE — le navigateur l'a suspendue (Safari : toute vidéo muette, la webcam comprise),
  elle reprendra seule ; `null` sinon. Une source à soi le dit par `suspended()`. Un `fromCanvas`
  n'est pas surveillé (une scène peut ne rien redessiner sans être en panne), ni l'image d'un
  fichier (`video.image` : en pause, elle TIENT son image ; sa panne est `video.failed`). Retirée : oubliée.
- **L'écran PRÊT** : `await mixer.showPreview(canvas)` confie un 2ᵉ canvas au mélangeur, qui y
  dessine la source en PRÊT à chaque image d'elle (le canvas est transféré au Worker : il ne
  revient pas ; un canvas neuf pour un mélangeur neuf). `false` : pas de WebGL de plus —
  l'application montre la source elle-même. `showPreview(null)` le rend. Coût : la PRÊTE est
  décodée de toute façon (elle peut passer à l'antenne à tout instant) ; le rendu principal n'en
  reçoit alors qu'une image par seconde (de quoi couper net), au lieu de chaque image.
- Preuves : `tests/clientMediaMixer.test.ts` « le secours (sources surveillées) et l'écran PRÊT ».

## `@nodefony/media/web/screens` — l'image et le son vers un écran (DOM, WebCodecs)

Navigateur seul (ADR `0034-media-contrat.md`, D25, étape 4) : l'antenne, le PRÊT ou l'image d'une
tranche en plein écran sur un écran choisi (USB-C, HDMI), avec son son ; un multiview ; une grille
posable dans une page. Entrée à part, à charger À LA DEMANDE : `@nodefony/media/web` n'en porte
rien. Budget : 5 Ko gzip (4,22 Ko mesurés, 2026-12-22).

```ts
const { openScreens, followPreview } =
  await import("@nodefony/media/web/screens");

const screens = await openScreens(); // dans un geste : demande la permission « window-management »
const hdmi = screens.list.find((s) => !s.current);
const out = screens.output({
  id: "antenne",
  label: "ANTENNE",
  screen: hdmi, // absent : la fenêtre s'ouvre où le navigateur veut, avec la consigne
  image: { kind: "feed", feed: mixer.output },
  sound: { output: desk.addOutput("hdmi", spec), sinkId }, // une sortie de la console
});
out.on(() => render(out.state, out.hint, out.lost, out.sound?.error));
out.calibrate(+35); // l'écart son − image MESURÉ à l'écran (ms) ; pose le retard du son
out.sync; // { delayMs, residualMs, verdict: "in" | "audio-early" | "audio-late", imageDelayMs }
screens.close(); // ferme toutes les fenêtres, rend tout
```

| Export                                                                                | Ce que c'est                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openScreens({ host?, texts? })` → `IScreens`                                         | `placement` (la lib ouvre-t-elle chaque fenêtre SUR son écran), `placementFault` (`unsupported` : pas de Window Management ; `denied` : permission refusée ; `null`), `list` (`IScreenInfo` : `id`, `label`, `left`, `top`, `width`, `height`, `isPrimary`, `isInternal`, `current`), `outputs`, `output(spec)`, `multiview(spec)`, `on(fn)` (écran branché ou débranché), `close()`         |
| `screens.output({ id, label?, screen?, image, sound? })` → `IScreenOutput`            | UNE image en plein écran et son son ; `image`, `via` (`stream` : aucun dessin de la lib ; `canvas` ; `element`), `setImage(image \| null)` (refusée, l'ancienne reste), `sound`, `showMosaic({ tiles, columns? })` → `IMosaic` (la MÊME fenêtre passe en mosaïque : plein écran, son et calage restent ; `setImage` en revient), `mosaic`, `setSound(spec \| null)`, `calibrate(ms)`, `sync` |
| `screens.multiview({ id, label?, screen?, tiles, columns? })` → `IMultiview`          | une mosaïque dans UNE fenêtre : `tiles`, `setTile({ id, label, image })`, `removeTile(id)`, `tally(id, "program" \| "preview" \| null)`, `via(id)`                                                                                                                                                                                                                                           |
| toute sortie (`IScreenWindow`)                                                        | `id`, `label`, `screen`, `placed`, `state` (`open`, `fullscreen`, `closed`), `hint` (`click`, `drag`, `null` : la consigne affichée dans la fenêtre), `lost` (l'écran visé a disparu), `stats` (`frames`, `draws`, `skipped`), `fullscreen()` (dans un geste), `on(fn)`, `close()`                                                                                                           |
| `ScreenImage`                                                                         | `{ kind: "feed", feed }` (un `IFrameFeed`), `{ kind: "track", track }` (une piste vidéo), `{ kind: "video", element }` (une `<video>`)                                                                                                                                                                                                                                                       |
| `followPreview(output, mixer, imageOf)`                                               | le PRÊT sur un écran : la sortie montre l'image de la source PRÊTE et la suit ; `imageOf(id)` rend sa `ScreenImage` ; rend de quoi arrêter. L'image de la SOURCE, sans titres                                                                                                                                                                                                                |
| `mountGrid(conteneur, { tiles?, columns?, stats? })` → `IGrid`                        | la grille seule, dans N'IMPORTE QUEL élément (une page, une fenêtre) : `el`, `tiles`, `stats`, `setTile({ id, label?, image })`, `removeTile(id)`, `columns(n \| null)`, `tally(id, nom \| null)`, `via(id)`, `unmount()`                                                                                                                                                                    |
| `alignDelay(retardPrésent, écartMesuré, max?)`, `residualOf(…)`, `judgeAvSync(écart)` | le calage, en calcul pur (`IAvSync`) ; `R37_EARLY_MS` (40), `R37_LATE_MS` (60), `SYNC_DELAY_MAX_MS` (1 000)                                                                                                                                                                                                                                                                                  |
| `ScreenError` (`reason`)                                                              | `blocked` (fenêtre non ouverte), `duplicate`, `unsupported` (pas de `setSinkId`, pas de flux, pas de canvas 2D, conteneur hors de toute fenêtre), `closed`. Une sortie refusée ne laisse rien                                                                                                                                                                                                |
| `SCREEN_TEXTS`, `IScreenTexts`                                                        | les deux consignes (`click`, `drag`), remplaçables par `openScreens({ texts })`                                                                                                                                                                                                                                                                                                              |

### Toute tranche à image va sur un écran

Chaque sorte de source a sa forme de `ScreenImage`, sans passer par l'antenne (D25, étape 4,
décision 3). Toutes vont dans `screens.output`, une case de `multiview` ou de `mountGrid`.

| La source                                                            | Son image pour un écran                                                                 | Ce que la lib fait par image                                                               |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| l'antenne                                                            | `{ kind: "feed", feed: mixer.output }`                                                  | un dessin (canvas 2D de la fenêtre) par image neuve                                        |
| une webcam, un partage d'écran, un participant                       | `{ kind: "track", track }`                                                              | RIEN : une `<video>` de la fenêtre, composée par le navigateur                             |
| une `<video>` (un direct, un fichier joué par elle)                  | `{ kind: "video", element }`                                                            | rien là où `captureStream()` existe ; sinon un dessin par image montrée                    |
| un fichier lu par la lib (`openContainerSource(…, { video: true })`) | `{ kind: "feed", feed: source.video.feed }`                                             | un dessin par image MONTRÉE, à son instant sur l'horloge du son                            |
| une mire, un PLUGE, une amorce                                       | `{ kind: "feed", feed: await generatedFeed(colorBarsSource(look), { width, height }) }` | mire et PLUGE : UN dessin, puis rien ; amorce : un dessin par seconde, le flash et le noir |

```ts
import {
  colorBarsSource,
  countdownSource,
  generatedFeed,
} from "@nodefony/media/web/mixer";

// L'image d'un fichier, seule sur un écran : le fichier n'a pas besoin d'être dans le mélangeur.
const clip = screens.output({
  id: "clip",
  image: { kind: "feed", feed: source.video.feed },
});

// La mire seule : faite dans la page, à FERMER.
const bars = await generatedFeed(colorBarsSource(), {
  width: 1920,
  height: 1080,
});
const lineup = screens.output({
  id: "mire",
  image: { kind: "feed", feed: bars },
});
lineup.close();
bars.close();

// L'amorce lancée : `now` est le temps de régie (s) qui situe son 0.
const leader = await generatedFeed(countdownSource({ zero, ident }), {
  rate: 25,
  now: mixer.now,
});
```

- **`source.video.feed`** (`IContainerVideo`, `@nodefony/media/web/container`) : un `IFrameFeed`.
  Chaque abonné reçoit une copie de la POIGNÉE (`clone()`, mêmes points) de chaque image
  montrée, et la FERME ; il reçoit d'abord l'image tenue (un fichier en pause montre la sienne ;
  un saut à l'arrêt en donne UNE, l'exacte). Sans abonné, rien. Le mélangeur n'en sait rien :
  `video.image` et `video.feed` vivent côte à côte.
- **`generatedFeed(source, { width?, height?, rate?, now? })`** → `IGeneratedFeed` (un
  `IFrameFeed`, plus `failed` et `close()`). Taille paire (4:2:0), 1920 × 1080 par défaut.
  Le code est celui de la mire du mélangeur, chargé à la demande dans la page. `MixerError`
  `state` pour une source qui n'est pas générée ; `RangeError` pour une amorce lancée sans `now`.
- **L'image seule est l'image de la SOURCE** : sans transition, sans titres, hors de la grille
  des cases de la régie. Une amorce seule tombe à son instant au minuteur et au rafraîchissement
  de l'écran près ; à l'antenne, elle tombe sur sa case.

### La grille : `mountGrid`

Le multiview de la régie et une galerie de visio sont le même objet : des cases, une image, un
libellé et un témoin par case (ADR D25, « Le multiview et la visio »).

```ts
const { mountGrid } = await import("@nodefony/media/web/screens");

const grid = mountGrid(galerie); // `galerie` : un élément qui a une hauteur
grid.setTile({
  id: peer.id,
  label: peer.name,
  image: { kind: "track", track },
}); // il arrive
grid.setTile({ id: peer.id, image: null }); // caméra coupée : case noire, le libellé reste
grid.tally(peer.id, "speaking"); // la classe `nf-tally-speaking` sur la case
grid.removeTile(peer.id); // il repart
grid.unmount(); // rend vues, flux, feuille de style
```

- **Coût** : une piste = une `<video>`, AUCUN dessin de la lib, aucun code par image. Le témoin est
  UNE classe posée sur la case (`nf-tally-<nom>`), écrite seulement quand elle change. Les
  colonnes (`columns(n)`, ou la plus petite grille carrée) ne sont écrites que quand leur nombre
  change.
- **Les témoins** : `program` (rouge) et `preview` (vert) ont leur règle, dans une feuille de
  style construite (`adoptedStyleSheets`), une par document quel que soit le nombre de grilles,
  rendue au dernier `unmount()`. Tout autre nom est à l'application :
  `.nf-tally-speaking { outline: 3px solid … }`.
- **Chaque case porte `data-tile`** (son identifiant) : un seul écouteur sur `grid.el` suffit
  pour épingler ou choisir (`event.target.closest("[data-tile]")`).
- **Ce que la grille ne fait pas** : enregistrer ou diffuser la mosaïque comme UNE image (c'est
  une composition du mélangeur, D16), détecter qui parle, paginer. Ces choix sont à l'application.

### Le son et le calage

- **`sound: { output, sinkId? }`** : `output` est une sortie de la console (`addOutput`). Trois
  routes, dites par `out.sound.route` : `card` (des canaux de la carte : calé à l'échantillon),
  `screen` (l'écran lui-même, par un `<audio>` dirigé vers son appareil, `setSinkId` : un autre
  quartz, NON calé), `app` (un flux sans appareil, que l'application joue). `sound.error` dit un
  appareil qui refuse.
- **`calibrate(écart)`** : l'écart son − image mesuré À L'ÉCRAN, au flash et au blip de l'amorce
  (positif : le blip avant le flash). La lib pose le retard du son (arrondi à la ms, 0 à 1 000)
  et rend le reste. `sync` le juge de bout en bout : `in`, `audio-early` (plus de 40 ms
  d'avance), `audio-late` (plus de 60 ms de retard) — les seuils d'EBU R 37, repris de la veille
  du 2026-12-21 (texte non relu ici).
- **Pas de retard d'IMAGE** : un son en retard qui n'a plus de retard à retirer reste en retard ;
  `sync.imageDelayMs` dit de combien l'image devrait attendre.
- Preuves : `tests/clientMediaScreens.test.ts` (faux stricts, 200 cycles),
  `tests/clientMediaScreensChrome.test.ts` et `tests/clientMediaContainerChrome.test.ts` (Chrome :
  dessins comptés, images fermées). Pièges : `pieges.md`, « Sorties vers un écran ».

## `@nodefony/media/web/sources` — les sources de la console (navigateur)

Navigateur seul (ADR `0034-media-contrat.md`, D26). Une source est un OBJET (son, image, lecture, état),
un type de source est un PILOTE, et un registre les ouvre toutes de la même façon. Le code de chaque
pilote se charge à la demande. Budget : 5 Ko gzip (4,64 Ko mesurés, 2026-12-22).

```ts
import {
  createSources,
  httpStreamDriver,
  isSourceError,
  micDriver,
  openStrip,
} from "@nodefony/media/web/sources";

const sources = createSources(
  {
    context: graph.context,
    element: (element, transport) => graph.elementNode({ element, transport }),
    input: (input) => graph.inputNode(input),
  },
  {
    radio: httpStreamDriver({ label: "Radios", offers: async () => stations }),
    mic: micDriver("Micros"),
  },
);

await sources.types.radio.prepare(); // à l'ouverture du choix, AVANT le geste
button.onclick = async () => {
  try {
    const radio = await sources.types.radio.open({ url, label }); // DANS le geste
    const strip = openStrip(desk, "radio", { source: radio }, { sources });
    await radio.load({ url: other, label: "Une autre" }); // même source, en fondu
    await strip.setInput({ source: mic }, { closed: true }); // une autre source, même tranche
  } catch (e) {
    if (isSourceError(e)) show(e.reason); // le code seul est du contrat
  }
};
```

### Le registre et la source

| Export                                                               | Ce que c'est                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createSources(host, drivers)` → `ISources`                          | `types` (une étagère par type : `label`, `room()`, `offers`, `onOffers(fn)` (la liste a changé : la redemander), `prepare()`, `holder(ask)`, `open(ask, signal?)`), `list`, `opening` (`id`, `type`, `cancel()`), `hold(source, who)`, `holders(source)`, `onChange(fn)`, `close()`. Il COMPTE qui tient une source, il n'en ferme aucune |
| `IConsoleSource`                                                     | `id`, `type`, `label`, `kind` (fixe), `sound` (pistes, ou `null`), `image` (`mixer`, `screen`, `thumbnail`, ou `null`), `transport` (un fichier, ou `null`), `state`, `onChange(fn)`, `close()`                                                                                                                                           |
| `state.phase`                                                        | `ready`, `waiting`, `lost` (`loss` : `gone`, `network`, `format`, `origin`), `closed`. Perdue, une source en direct ou un appareil se reprend seul                                                                                                                                                                                        |
| `onChange(fact)`                                                     | `state`, `label`, `sound`, `image`, `transport`, `settings`, `stream` : ce qu'il faut relire                                                                                                                                                                                                                                              |
| `ITunable` : `settings`, `tune(patch)` ; `IReloadable` : `load(ask)` | régler à chaud ; changer de matière dans la MÊME source. Rendent `applied` ou `superseded` (la dernière demande gagne)                                                                                                                                                                                                                    |
| `SourceError` (`reason`), `isSourceError(e)`                         | `denied`, `missing`, `limit`, `busy` (déjà ouverte : `holder(ask)` la rend), `unsupported`, `format`, `network`, `aborted`, `failed`                                                                                                                                                                                                      |

Les listes de mots peuvent s'allonger : garder un cas par défaut.

### Les pilotes

| Pilote                                                    | La demande                                           | Ce que sa source ajoute                                                                                                                   |
| --------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `httpStreamDriver({ label?, offers?, sound? })`           | `{ url, label, kind? }` ; `broadcast` par défaut     | un son sans fin (radio) : `load`. `sound` : `auto`, `element`, `decode` (AAC en ADTS et MP3 décodés par la lib ; choisi seul sous WebKit) |
| `hlsDriver({ label?, offers?, sound?, entry?, player? })` | `{ url, label, kind? }` ; `music` par défaut         | un flux HLS (RFC 8216), image et son : `variants`, `audioRenditions`, `playlistType`, `endList` ; `tune({ variant, audio })`              |
| `micDriver(label?)`                                       | `{ label?, kind?, layout?, settings? }`              | `track` ; `tune({ device, echoCancellation, noiseSuppression, autoGainControl })`                                                         |
| `cameraDriver(label?)`                                    | `{ label?, kind?, settings? }`                       | l'image et son micro : `soundRefusal`, `micTrack` ; `tune({ device, sound, width, height, frameRate })`                                   |
| `shareDriver(label?)`                                     | `{ label?, kind?, sound? }`                          | `surface`. Arrêté par la personne, il est FERMÉ                                                                                           |
| `fileDriver(label?)`                                      | `{ media, label?, kind? }` (`Blob` ou `IByteSource`) | `transport` (lecture, pause, saut), `content` ; une piste de source par piste son                                                         |
| `barsDriver`, `plugeDriver`, `noiseDriver`                | tout est facultatif                                  | mire et son d'alignement, PLUGE (sans son), bruit rose ou blanc                                                                           |

- **Un pilote à soi** : `lazyDriver({ label, load, keyOf?, room?, offers?, onOffers? })` ; dedans,
  `sourceLife(undo)` tient l'état et la fermeture, `settleOnAbort` rend ce que le navigateur donne
  trop tard.
- **Un fournisseur au-dessus du HLS** (les chaînes d'un boîtier) COMPOSE : `hlsParts(options)` rend
  `openHls(ask, host)` → `{ source, load }` et `extendSource`. La norme reste dans la lib, le
  fournisseur dans l'application.

### Le lecteur embarqué d'un site : le pilote `embed`

Le lecteur OFFICIEL d'un site (YouTube) comme source : image et son dans une tranche (ADR
`0034-media-contrat.md`, D28). Il vit seul dans une page de l'application, la SCÈNE, ouverte dans une
fenêtre à part ; cette page capture son propre onglet. Rien n'est extrait du site. Chrome et Edge
sur ordinateur.

```ts
import {
  embedDriver,
  embedSupported,
  mountEmbedStage,
  restrictionsOf,
  youtubeEmbed,
} from "@nodefony/media/web/sources";

// La console : un type de source de plus.
const sources = createSources(host, {
  video: embedDriver({ stageUrl: "/stage", providers: [youtubeEmbed] }),
});
if (embedSupported()) await sources.types.video.prepare(); // AVANT le geste
button.onclick = async () => {
  const source = await sources.types.video.open({ url }); // DANS le geste : ouvre la scène
  source.controls.pause?.(); // `null` : ce lecteur ne sait pas
  if (restrictionsOf(source)?.noRecording === true) refuseRecording();
};

// La page de scène (`/stage`, même origine), rien d'autre dedans :
await mountEmbedStage({ providers: [youtubeEmbed] });
```

| Export                                                          | Ce que c'est                                                                                                                                                                                                                                           |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `embedDriver({ stageUrl, providers, label?, stageTimeoutMs? })` | le pilote. Demande : `{ url, label?, kind? }`. `prepare()` charge aussi les fournisseurs : sans lui, `open` ne part pas dans le geste et la fenêtre est bloquée                                                                                        |
| `IEmbedSource`                                                  | une tranche image + son : `provider`, `media`, `status` (`state`, `position`, `duration`, `live`, `title`, `ad` ; `null` : le lecteur ne le dit pas), `controls` (`play`, `pause`, `seek`, chacun ou `null`), `fault`, `restrictions`, `load({ url })` |
| `mountEmbedStage({ providers, root?, texts? })`                 | monte la scène dans SA page ; rend `close()`. Les mêmes fournisseurs que le pilote                                                                                                                                                                     |
| `youtubeEmbed`                                                  | le fournisseur YouTube (IFrame Player API). Adresses : `watch?v=`, `youtu.be/`, `/live/`, `/shorts/`, `/embed/`, début `t=`                                                                                                                            |
| `restrictionsOf(source)` → `ISourceRestrictions` ou `null`      | ce que les conditions du site interdisent : `noRecording`, `noRebroadcast`, `noProcessing`, `holder`, `terms`. La source DÉCLARE, l'application décide                                                                                                 |
| `embedSupported()`                                              | ce navigateur capture un onglet avec son son                                                                                                                                                                                                           |

- **Les refus** : `reason`, et `detail` plus fin — `address` (`missing`), `browser`
  (`unsupported`), `blocked`, `declined`, `surface` (`denied`), `closed` (`aborted`), `silent`
  (`failed`). Ouverte : une erreur du lecteur la met en `lost` (`fault.code` est le code du site) ;
  le partage arrêté ou la scène fermée la FERMENT.
- **`noProcessing`** fait naître la source en `broadcast`, quoi qu'on demande.
- **Un autre site** : une fiche `IEmbedProviderEntry` (`name`, `label`, `restrictions`, `load`) et
  son code `IEmbedProvider` (`parse(url)`, `mount(media, box, tell)` → `IEmbedPlayer`,
  `frameOrigins`, `minSize`). Ce que son lecteur ne sait pas vaut `null`. Ni le pilote ni la scène
  ne changent.
- **La page de scène** autorise en cadre les `frameOrigins` de ses fournisseurs, et rien d'autre
  (`frame-src`).

### Une source à soi, dans l'application

L'application écrit un pilote et le range dans SA table ; rien à toucher dans la lib. Une source qui
parle déjà une norme (HTTP, HLS) n'en a pas besoin : donner ses adresses à `httpStreamDriver` ou
`hlsDriver` par `offers`. Cet exemple est compilé et éprouvé (`tests/clientMediaExampleSource.test.ts`).

```ts
/** Une source à soi : un son calculé. L'exemple du skill (`references/api.md`), éprouvé ici. */
import {
  createSources,
  lazyDriver,
  sourceLife,
} from "@nodefony/media/web/sources";
import type {
  IConsoleSource,
  ISourceHost,
  SourcesHost,
  SourceTracks,
} from "@nodefony/media/web/sources";

/** Ce qu'on demande pour l'ouvrir. */
interface IToneAsk {
  readonly hz: number;
}
/** Ce qu'elle a de plus que toute source. */
interface IToneSource extends IConsoleSource {
  readonly hz: number;
}

const openTone = async (
  { hz }: IToneAsk,
  { id, type, context }: ISourceHost,
): Promise<IToneSource> => {
  const node = new OscillatorNode(context, { frequency: hz });
  node.start();
  // Ce que la source tient, rendu une seule fois, à sa fermeture.
  const life = sourceLife(() => {
    node.stop();
    node.disconnect();
  });
  const sound: SourceTracks = [
    { id: "tone", label: "Son", lang: null, layout: "mono", node },
  ];
  return {
    id,
    type,
    label: `${String(hz)} Hz`,
    kind: "music", // réglable ; "broadcast" interdit l'égaliseur
    hz,
    sound,
    image: null,
    transport: null,
    // Un getter : `...life` figerait la phase.
    get state() {
      return life.state;
    },
    onChange: life.onChange,
    close: life.close,
  };
};

/** Les sources de l'application : un type de plus, une ligne de plus. */
export const openSources = (host: SourcesHost) =>
  createSources(host, {
    tone: lazyDriver({
      label: "Sons",
      keyOf: ({ hz }: IToneAsk) => String(hz), // la même demande ne s'ouvre pas deux fois
      offers: async () => [
        { label: "La 440", detail: "mono", ask: { hz: 440 } },
      ],
      // Un gros code va dans son fichier : `(await import("./tone")).openTone`.
      load: async () => openTone,
    }),
  });
```

Ensuite `sources.types.tone.open({ hz: 440 })` est typé, et la tranche se branche comme toute autre :
`openStrip(desk, "tone", { source })`. L'écran de choix est à l'application : `label`, `offers`, `room`
lui donnent de quoi l'écrire.

### La tranche : `openStrip`

`openStrip(desk, id, input, { sources?, closed?, after? })` → `ISourceStrip` : `channel` (la tranche
de la console EN SERVICE), `input`, `track`, `label`, `setInput(input | null, { closed? })`,
`onChange(fn)`, `close()`. `input` est `{ source, track? }`, ou `{ expects: { kind, layout } }` pour une
tranche vide.

- Même `kind`, même disposition : fondu de 30 ms, la tranche n'est pas touchée. Sinon elle est
  refaite, avec un silence d'environ 0,2 s ; les réglages interdits sont retenus et reviennent.
- Après un fait `channel`, reprendre `strip.channel` : l'ancienne poignée n'est plus en service.
- Une tranche ouverte par `desk.addChannel`, sans `openStrip`, à refaire sous un autre `kind` :
  `const memory = channelMemory(desk, id)` (`IChannelMemory`), gardée d'une fois à l'autre ;
  `memory.keep(channel)`, `removeChannel`, `addChannel`, puis `memory.restore(channel)`. Tout revient
  (gain, égaliseur, envois, LFE, ducking, place, diffusion, bus, solo) ; ce que le type interdit
  attend le suivant. `memory.forget()` quand la tranche part. Les inserts n'y sont pas.

## `@nodefony/media/web/video` — le désentrelacement (WebGL)

| Exports                                                                                                                                                                        | Sert à                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `deinterlace`, `IDeinterlaceOptions`, `IDeinterlaceHandle`, `IDeinterlaceStatus`, `TDeinterlaceFailure`, `TDeinterlaceAlgorithm`, `TFieldOrder`, `TFrameClock`, `TActiveClock` | brancher le désentrelacement d'une `<video>` sur un canvas               |
| `createRenderer`, `IDeinterlaceRenderer`, `TFrameSource`                                                                                                                       | le rendu seul, sans horloge : pousser des images, dessiner des sorties   |
| `bwdifReference`, `BWDIF`, `keptParity`, `lumaCoefficients`                                                                                                                    | l'étalon `bwdif` en entiers (identique à ffmpeg), pour vérifier un rendu |

- `deinterlace(video, canvas, options?)` → `IDeinterlaceHandle | null` (`null` : pas de WebGL).
  `options.onFailure(why)` est appelé **une fois** : `"black"` (5 s sans image allumée) ou
  `"frozen"` (2 s de lecture sans image neuve) — masquer le canvas, appeler `stop()`.
- `IDeinterlaceOptions` (tout facultatif) : `fieldOrder` (`"tff"` · `"bff"`, défaut `tff`),
  `algorithm` (`"bwdif"` · `"bob"` · `"blend"`), `lookahead` (défaut `true` : exact, une image de
  retard), `chroma` (défaut `true`), `adaptive` (défaut `true` : descend d'un cran si l'écran ne
  suit pas, ne remonte jamais), `clock` et `webgl1` (essais), `onFailure` (ci-dessus).
- `IDeinterlaceHandle` = `{ stop(), status(), setFieldOrder(order) }`. Un mouvement qui tremble
  d'avant en arrière = mauvais ordre des trames : `setFieldOrder`.
- `status()` : `algorithm` et `rate` réellement appliqués, `clock` (`rvfc` · `pixels` · `ticks`),
  `api` (`webgl2` · `webgl1`), `fps` mesuré, `cpuMs` par passe, `skipped`, `lost` (contextes
  perdus), `half` (flux PAFF reçu trame par trame), `error`.
- Le canvas est redimensionné à la taille de l'image livrée au GPU ; la `<video>` doit être
  lisible par WebGL (même origine, ou CORS).

Les fonctions marquées `@internal` dans les sources (décisions de cadence du désentrelaceur,
appariement des trames PAFF, `ueBits`) servent aux tests de la lib et ne sont pas publiées.

## `@nodefony/media/web/spatial` — la spatialisation (Web Audio ; géométrie pure)

| Exports                                                                                                                                                                                                                                 | Sert à                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `createSpatializer`, `ISpatializer`, `ISpatializerOptions`, `SPATIAL_GLIDE_S`, `SPATIAL_SPEED_DEG_S`                                                                                                                                    | placer UNE source dans un mode d'écoute, et la déplacer (`place`)                                                           |
| `createDiffusion`, `IDiffusion`, `Diffusion`, `IMatrixOptions`                                                                                                                                                                          | diffuser une tranche stéréo sur des enceintes : `front`, `matrix`, `all`                                                    |
| `ListeningMode`, `ISourcePosition`, `ISpeaker`, `SpeakerLayoutName`, `SPEAKER_LAYOUTS`, `FRONT`                                                                                                                                         | le vocabulaire : mode déclaré, position, disposition                                                                        |
| `vbapPanner`, `vbapGains`, `activePair`, `frontPair`, `stereoPan`, `distanceGain`, `toCartesian`, `layoutPreset`, `LayoutPreset`, `ILayoutPresetOptions`                                                                                | la géométrie, pure (serveur compris)                                                                                        |
| `LFE_CUTOFF_HZ`, `LFE_BUTTERWORTH_Q_DB`, `LFE_SEND_DB`, `lfeChannel`                                                                                                                                                                    | l'envoi LFE d'une tranche (D24) : coupure 120 Hz, `Q` Butterworth en dB, niveau proposé −10 dB, canal LFE d'un mode         |
| `decorrelationFilters`, `decorrelationFilter`, `IDecorrelationFilter`, `bs2051Name`, `DECORRELATION_SIZE`, `DECORRELATION_DELAY`                                                                                                        | la part diffuse : les filtres de décorrélation de l'ITU-R BS.2127 §7.4 (D23 bis), purs                                      |
| `bs2127Panner`, `IBs2127Panner`, `extentMod`, `admDistance`, `BS2127_LAYER_ELEVATION`, `MAX_EXTENT`                                                                                                                                     | la hauteur et l'étendue sur les enceintes : le rendu des objets de l'ITU-R BS.2127 (D23), pur                               |
| `resolveLayout`, `layoutChannels`, `modeChannels`, `assertChannels`, `SpatialError`, `SpatialReason`                                                                                                                                    | vérifier une disposition ou une sortie, refus codés (D11)                                                                   |
| `stereoPair`, `downmixMatrix`, `loudnessWeights`, `SURROUND_WEIGHT`, `matrixSettings`, `IMatrixSettings`, `carriesDiffusion`                                                                                                            | paire stéréo, repli ITU-R BS.775, poids BS.1770-4 : purs (serveur compris)                                                  |
| `discreteRoute`, `IDiscreteRoute`, `centreChannel`, `HeadphonesRender`, `createDiscrete`, `createScene`                                                                                                                                 | une source multicanale 5.1/7.1 (D21) : sa matrice vers le mode, son canal central, son rendu au casque, sa scène qui tourne |
| `createBinauralDecoder`, `IBinauralDecoder`, `createVirtualSpeakers`, `IVirtualSpeakers`, `IBinauralFilters`, `binauralFiltersAt`, `sphericalHarmonics`, `AMBISONIC_ORDER`, `busChannels`, `HEADPHONE_DIRECT`, `HEADPHONE_BUS_CHANNELS` | le binaural (D22) : encodeur ambisonique d'ordre 3, bus casque, décodeur                                                    |
| `consolePlacement`, `createStereoRoute`, `meterChannels`, `IChannelMeters`, `IAudioStage`, `IPlacementStage`, `IPlacementSpec`, `StageShape`                                                                                            | le placement de la console (injecté), routage d'une stéréo, vumètres par canal                                              |
| `normalizeAzimuth`, `fromItuAzimuth`, `toItuAzimuth`, `nextPosition`, `isPlaneSpeaker`, `HEIGHT_ELEVATION`, `MAX_CHANNELS`, `REFERENCE_DISTANCE_M`, `DEFAULT_STEREO_WIDTH`, `FRONT_SECTOR`, `SIDE_SECTOR`                               | conventions et bornes                                                                                                       |

- **Hauteur et étendue sur les enceintes** (D23, [`bs2127.md`](bs2127.md)) : `ISourcePosition`
  porte `width` et `height` (degrés, 0 … 360, absents : source ponctuelle). Sur une disposition
  dont la couche fait le tour (5.1, 7.1), l'élévation et l'étendue sont rendues par l'ITU-R
  BS.2127 ; au zénith, toutes les enceintes à 1/√n ; 360 × 360, toutes les enceintes ; en deçà
  de `REFERENCE_DISTANCE_M`, la source s'élargit (§7.3.8.2.1). Ailleurs (une paire seule), le
  VBAP à deux dimensions, hauteur et étendue ignorées. En stéréo et au casque, l'étendue est
  ignorée (au casque, l'élévation est rendue par l'ambisonie, D22).
  `channel.lfe(db)` (D24) : l'envoi LFE, après le fader et le mute, ½(G + D) d'une stéréo,
  Linkwitz-Riley 120 Hz, vers le LFE du mode par les mêmes bus ; `-Infinity` (défaut) fermé,
  `LFE_SEND_DB` (−10 dB) proposé à l'ouverture ; jeté en stéréo et au casque (retenu) ;
  refusé à une source multicanale.
  `diffuse` (0 … 1, D23 bis, BS.2127 §7.4) : la part décorrélée, enceinte par enceinte ;
  `createSpatializer(…, { diffuse: true })` construit les filtres (un `ConvolverNode` de 512
  points par enceinte) et retarde le direct de `DECORRELATION_DELAY` (255) échantillons ; la
  console le fait d'elle-même pour une place qui déclare `diffuse` (étage `place-diffuse`).
  `bs2127Panner(layout)` → `{ channels, point(x, y, z, out), extent(x, y, z, width, height, out) }`
  ou `null` (x à droite, y devant, z en haut ; la longueur du vecteur est la distance ADM, 1 aux
  enceintes) ; préparé une fois par disposition, sans allocation par appel.
- Le mode est **déclaré**, jamais deviné : `{ mode: "stereo" }`, `{ mode: "binaural" }` (casque),
  `{ mode: "speakers", layout: "5.1" | "7.1" | ISpeaker[] }`. Azimut en degrés, 0 devant,
  **positif à droite** (l'ITU compte à gauche : `fromItuAzimuth`).
- `createSpatializer(ctx, kind, mode, { channels?, position?, width?, decoder? })` : `input` (où
  brancher la source), `output` (2 canaux, ou ceux de la disposition ; au casque, voir « Binaural »), `place(patch)` (la source y glisse, sans
  saut), `disconnect()` (le câble amont et le fondu avant retrait restent à l'appelant).
- En mode enceintes, brancher `output` sur une destination réglée **`channelCount` = canaux de la
  disposition, `channelInterpretation = "discrete"`** : au-delà du 5.1, la spécification ne définit
  aucun mixage, et l'ordre est celui de Chromium (7.1 : L R C LFE BL BR SL SR).
- Politique : `voice` partout ; `music` placée sur enceintes, en balance au casque (jamais
  spatialisée) ; `broadcast` jamais. `createDiffusion` : `front` permis à tous, `matrix` et `all`
  à `music` seule.
- Refus `SpatialError.reason` : `empty`, `channel`, `duplicate`, `azimuth`, `coincident`,
  `channels` (sortie trop étroite pour la disposition), `front`, `option`.
- Fonctions pures, déduites de la disposition (1 à 32 canaux) :
  - `stereoPair(layout)` → `[gauche, droite]` : la paire avant (`frontPair`), sinon les enceintes
    de placement les plus proches de −30° et +30° (à égalité, la première déclarée) ; 5.1 et 7.1 :
    `[0, 1]` ;
  - `downmixMatrix(layout)` → `Float64Array(2·N)` (gauche puis droite) : la paire à 1, l'axe (0°,
    180°) à √½ des deux côtés, toute autre enceinte à √½ de son côté, LFE omis ; sur 5.1,
    exactement ITU-R BS.775-3 tableau 2 (BS.775 ne définit pas le 7.1 : la règle du surround y
    est étendue) ; **aucune normalisation** (une scène pleine peut dépasser
    0 dBFS une fois repliée) ; une fonction pure, que la console n'emploie pas (ses sorties prennent
    le rendu stéréo parallèle) ;
  - `loudnessWeights(layout)` → poids BS.1770-4 (tableau 3) : 1,41 entre 60° et 120° d'azimut sous
    30° d'élévation, 1 ailleurs, 0 au LFE. À passer à `createLoudnessTap(ctx, from, weights)` ;
  - `matrixSettings(matrix, sampleRate)` → réglages de `matrix` résolus (défauts −6 dB, 12 ms,
    18 ms, 7 kHz) ; hors bornes : `SpatialError` `option` ;
  - `carriesDiffusion(layout)` → la disposition a-t-elle une paire avant (`frontPair`) ?
- **Console** : `createConsole(graph, { spatial: consolePlacement })` (cf `media/web`, Console).
  `meterChannels(bank, ctx, console.masterOutput, mode)` pose un vumètre par canal du mode
  (`readPeaks(out)`, `count`, `remove()`) ; le LFE reste vide ; à reposer après `listen()` —
  `masterOutput`, pas `master.output` : au casque, le master porte les 18 canaux du bus, et
  seule la sortie du décodeur est ce qu'on entend.

### Binaural — le casque (ADR `0034-media-contrat.md`, D22)

- **Le rendu** : chaque voix est encodée en ambisonie d'ordre `AMBISONIC_ORDER` (3), au format
  AmbiX (ordre ACN, normalisation SN3D, sans phase de Condon-Shortley ; `sphericalHarmonics`) —
  16 gains, rien d'autre par source. Elle part sur un **bus casque** de `HEADPHONE_BUS_CHANNELS`
  (18) canaux : `HEADPHONE_DIRECT` (2) directs, une stéréo non placée (une `music` en balance,
  le solo), puis les 16 canaux ambisoniques. Un décodeur **fixe** rend les deux oreilles, une
  fois pour toutes les sources : `createBinauralDecoder(ctx, filtres)` → `IBinauralDecoder`
  (`input` : le bus, 18 canaux `discrete` ; `output` : 2 canaux ; `disconnect()`), un
  `ConvolverNode` par canal et par oreille. Toute la sphère : hauteur −90° … +90°.
  `busChannels(mode)` : les canaux des bus d'un mode (18 au casque, ceux de la sortie ailleurs).
- **Les filtres** : `IBinauralFilters` = `{ order: 1 | 2 | 3, rate, left, right }`, (N + 1)²
  filtres par oreille, un par canal ACN, tous de même longueur. Ceux de la tête Neumann KU100
  (calculés depuis SADIE II, Apache 2.0, attribution dans `NOTICE`) sont l'entrée
  `@nodefony/media/web/spatial/ku100` (`KU100`, 48 kHz, 17,3 Ko gzip) : à charger À LA DEMANDE,
  au premier passage au casque — `const { KU100 } = await import("@nodefony/media/web/spatial/ku100")`.
  Tout jeu de même forme la remplace : une autre tête, des HRTF mesurées sur l'auditeur. Un
  décodeur d'ordre plus bas ne lit que les premiers canaux du bus (l'encodeur reste d'ordre 3).
- **Les enceintes virtuelles** (D25) : `createVirtualSpeakers(ctx, filtres, disposition)` →
  `IVirtualSpeakers` (`input` : les N canaux de la disposition, `discrete` ; `output` : 2
  canaux ; `disconnect()`). Le mix d'une disposition d'enceintes rendu au casque : la matrice
  statique « canal → son enceinte dans le bus ambisonique » et le décodeur fixe, multipliés une
  fois — un `ConvolverNode` stéréo par enceinte de placement (5 en 5.1, 7 en 7.1), LFE omis,
  enceintes hautes sans filtre. C'est l'étage d'une sortie `binaural` de la console.
- `binauralFiltersAt(filtres, rate)` : le jeu à la fréquence du contexte (lui-même, ou sa copie
  rééchantillonnée, calculée une fois par jeu et par fréquence) ; le même retard à toute
  fréquence (0,02 dB au pire tiers d'octave à 44,1 et 96 kHz). Jeu mal formé : `SpatialError`
  `option`. `createBinauralDecoder` l'appelle.
- `createSpatializer(…, { decoder })` en mode `binaural` : avec `decoder`, la sortie est stéréo ;
  sans, elle est le bus casque (18 canaux), à décoder plus loin, une fois pour toutes (ce que
  fait la console).
- **Un casque, obligatoirement** : chaque oreille doit recevoir son seul canal. Sur des
  enceintes, chaque oreille entend les deux et l'effet disparaît (le son reste coloré).
- **Ce que le bus casque admet** : seul du linéaire identique sur tous les canaux (gain, fader,
  mute). Un compresseur ou un limiteur se pose APRÈS le décodeur (`DynamicsCompressorNode`
  plafonne d'ailleurs à 2 canaux). Le chemin ambisonique a 1,27 ms de retard de groupe, le
  chemin direct aucun : un même signal par les deux (un auxiliaire « sec » renvoyé avec sa voix
  placée) fait un peigne (≈ 394 Hz).

## `@nodefony/media/web/spatial/ui` — la fenêtre de placement (canvas 2D ; géométrie pure)

La lib fournit le **dessin** et les **gestes**, sans framework ; l'application fournit la fenêtre
(dialogue), le canvas, les curseurs et les champs numériques, et relie les intentions à sa console.

```ts
const ui = createPlacementController(
  { canvas, distance: distanceSlider, elevation: elevationSlider }, // azimut : le canvas
  {
    mode: { mode: "speakers", layout: "7.1" },
    sources: strips.map((s) => ({
      id: s.id,
      name: s.name,
      color: s.color,
      position: s.position,
    })),
    selected: "guitare",
    onPlace: (id, patch) => mixer.channel(id)?.place(patch), // l'application relie
    onSelect: (id) => ui?.select(id), // ou change de tranche chez elle, puis select()
    // grabRadius: 40, snapDegrees: 5, // pointeur imprécis (télécommande gyroscopique)
    // speakerLabels: "name", // pavés : « Latéral droit » plutôt que « SR » (écran lu de loin)
  },
);
new ResizeObserver(() => ui?.resize()).observe(canvas); // et au changement de devicePixelRatio
frontButton.onclick = () => ui?.front(); // boutons visibles : le double-clic n'est qu'un raccourci
undoButton.onclick = () => ui?.undo();
// une place qui change ailleurs : ui?.setPosition(id, position) — jamais setSources
// une table de touches à l'application : ui?.step("azimuth", +1) (rond pointillé, undo)
// témoin de parole : onChange = (on) => ui?.setActive(id, on) — au changement, pas par image
// sa navigation a le focus sur le palet : ui?.showFocus(true) (rouge plein)
// fermeture : ui?.dispose()
```

| Exports                                                                                                                                                                                                                      | Sert à                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `createPlacementController(elements, options)` → `IPlacementController \| null`                                                                                                                                              | attacher la fenêtre : gestes, clavier, ARIA ; `null` sans contexte 2D                                                 |
| `setMode`, `setSources(sources, selected)`, `setPosition(id, pos)`, `select(id)`, `resize()`, `setTheme`                                                                                                                     | tenir la fenêtre à jour (un refus de la console : reposer la vraie place par `setPosition`)                           |
| `front()`, `undo()`, `canUndo`, `selected`, `painter`, `dispose()`                                                                                                                                                           | devant ; annuler le geste (rond pointillé) ; retirer tous les écouteurs                                               |
| `step(axis, sign, size?)` → `boolean` ; `axis` : `"azimuth" \| "distance" \| "elevation"`, `sign` : `1 \| -1`, `size` : `"fine" \| "large"`                                                                                  | un pas demandé par l'application (sa table de touches) : `onPlace`, rond pointillé, `undo()`                          |
| `setActive(id, active)`, `showFocus(on)`                                                                                                                                                                                     | la source parle (deux anneaux) ; le palet choisi en focus sans `:focus-visible`                                       |
| `createPlacementPainter(canvas, { theme?, labels?, geometry?, maxPixelRatio?, speakerLabels? })` → `IPlacementPainter \| null`                                                                                               | le peintre seul : `resize()`, `setMode`, `setSources`, `setTheme`, `paint(frame)`, `ring`                             |
| `PLACEMENT_THEME`, `readPlacementTheme(el)`, `IPlacementTheme`                                                                                                                                                               | thème (`--media-place-active`, `--media-place-focus`, `--media-text`, police de l'élément)                            |
| `placementGeometry`, `pointOf`, `radiusOf`, `azimuthAt`, `distanceAt`, `nearestPoint`, `foldFront`, `groupPoints`                                                                                                            | conversions écran ↔ azimut et distance, proximité d'un palet, repli stéréo, groupes de palets (purs)                  |
| `IPlacementPoint`, `IPlacementPatch`, `IPlacementLimits`, `placementLimits`                                                                                                                                                  | un point (réutilisé), une demande partielle, les bornes de distance                                                   |
| `sliderKeyAction`, `stepSlider`, `PlacementAxis`, `PlacementSliderAction`                                                                                                                                                    | les curseurs ARIA, chacun à son axe (motif slider de l'APG) (purs)                                                    |
| `placementGrip`, `snapAzimuth`, `DEFAULT_PLACEMENT_GRIP`, `IPlacementGrip`                                                                                                                                                   | pointeurs imprécis : prise élargie, aimant d'azimut (purs, vérifiés)                                                  |
| `prepareSpeakerRing`, `ringPair`                                                                                                                                                                                             | la paire active (celle d'`activePair`), sans allocation                                                               |
| `DEFAULT_PLACEMENT_KEYMAP`, `placementKeyAction`, `stepPlacement`, `neighbourId`, `DEFAULT_PLACEMENT_STEPS`, `placementSteps`                                                                                                | clavier du palet : table touche → intention (remplaçable), pas vérifiés, tranche voisine (purs)                       |
| `PLACEMENT_LABELS_FR`, `placementText(pos, labels, pair?, layout?)`, `azimuthText`, `distanceText`, `elevationText`, `speakerName(s, labels, layout?)`, `speakerMark(s, labels, layout?)`, `crowdText(name, others, labels)` | textes en clair (« 30° à droite, 1,5 m »), noms des enceintes (phrase, pavé), palets confondus, libellés remplaçables |
| `arrangePlacement(preset, positions, options?)`                                                                                                                                                                              | « Ligne », « Arc », « Cercle » : les places de `layoutPreset`, hauteurs gardées                                       |

- **Intentions, jamais la console** : `onPlace(id, patch)` reçoit une demande partielle, comme
  `channel.place` ; pendant un glisser, c'est **le même objet**, réutilisé (le copier pour le
  garder). Le contrôleur montre tout de suite la place demandée.
- **Selon le mode** : casque (`binaural`), tout le cercle, l'éloignement donne la distance, hauteur
  −90° … +90° (toute la sphère, D22) ; enceintes, celles de la disposition, la paire active en blanc, LFE en pointillé,
  le palet **tourne** juste à l'extérieur du cercle (la distance passe par un champ), hauteur
  grisée et gardée ; stéréo, l'arc avant (un point derrière se replie à la même balance),
  hauteur grisée. Une `music` au casque reste en balance : l'application lui passe
  `{ mode: "stereo" }`.
- **Le pointeur d'abord** : glisser le palet (souris, trackpad — « tape puis glisse » compris —,
  doigt, stylet) ; il ne part qu'au-delà de 4 px (un clic ne le bouge pas), sans sauter sous le
  pointeur ; un pointeur à la fois. Survol (jamais au doigt) : halo sur le palet visé, curseur
  `grab` / `grabbing` / `pointer` (point pâle), une image seulement si la cible change ; il ne
  déplace rien. `hoverFocus: true` : le survol porte la tranche et le focus rouge (pavé de
  télécommande). Double-clic sur le palet choisi = `front()`.
- **Pointeurs imprécis** : `grabRadius` (px CSS) élargit la prise — seul le plus proche est pris ;
  `snapDegrees` aimante l'azimut du glisser (pas la distance, pas le clavier). Négatif ou non
  fini, comme un pas nul : `SpatialError` `option` à la création.
- **Clavier du palet** (le canvas, D14) : ←/→ azimut ±5° (Maj ±1°), ↑/↓ distance ±0,1 m, Page
  préc./suiv. hauteur ±5°, Origine devant. Une table d'application la remplace entière
  (`{ ArrowUp: "previous", ArrowDown: "next", Enter: "front", … }`). **Sur chaque curseur
  fourni** (`azimuth`, `distance`, `elevation`), les touches règlent CE curseur (APG) : ←/↓
  moins, →/↑ plus, Page grand pas (45°, 0,5 m, 15° : `largeAzimuth`…), Origine/Fin les bornes (direction sur un cercle : Origine devant, Fin derrière).
  Une touche sans effet, ou avec Ctrl/Alt/Cmd, n'est pas retenue. En stéréo, une source
  derrière est repliée sur l'avant avant le pas.
- **ARIA** : `role="slider"`, `tabindex="0"`, `aria-label` (s'il manque), `aria-valuemin/max/now`,
  `aria-valuetext` en clair (sur enceintes, avec la paire : « …, entre avant droit et latéral
  droit »), hauteur `aria-disabled` hors du casque ; sans tranche choisie, curseurs vidés et
  `aria-disabled` ; bornes de distance de `geometry` ; sans curseur de hauteur, au casque, la
  hauteur dans le texte. Mis à jour à chaque touche, à `setPosition` et à la FIN d'un glisser.
  Focus visible (`:focus-visible`) : le palet passe en rouge plein, bord blanc. Annoncer le
  changement de tranche revient à l'application.
- **Noms des tranches, par groupe** : un palet à moins d'un diamètre du premier palet d'un groupe
  (une scène multipiste non placée : onze au même endroit) en est (`groupPoints`, pur) — un
  groupe tient dans un palet, jamais une chaîne (une rangée serrée fait des paires).
  Chaque palet reste peint à SA place, la choisie dessus ; le groupe n'a qu'UN nom — celui de la
  tranche choisie si elle en est, sinon du premier — suivi de « +N » (les autres, préparés dans
  l'atlas), à la place d'un nom seul (de côté, au-dessus devant, au-dessous derrière), jamais
  coupé. Deux noms de groupes voisins qui se touchent : le second se pose une ligne au-delà,
  vers l'extérieur (une ligne et demie au plus, dans le canvas, jamais à travers la tête), sinon
  ils se chevauchent — un nom ne quitte jamais sa place. `aria-valuetext` le dit : « Basse et 10
  autres au même endroit, … » (libellés `crowd`, `crowdOne`, `crowdText`) ;
  `painter.crowd(frame, i)` compte les autres. Groupes et places des noms ne se recalculent que
  si une place, la choisie, la taille ou le mode change ; tableaux typés préparés à `setSources`.
- **Noms des enceintes** : `speakerLabels: "name"` écrit sur les pavés `speakerMarks` des
  libellés (« Avant gauche », « Surround droit » en 5.1, « Latéral droit » en 7.1, « Caisson »,
  enceintes hautes `TFL`…), `\n` passant à la ligne, un peu plus petit ; défaut `"code"`
  (« SR »). Clé `disposition/code` (`"5.1/SL"`) d'abord, pour une disposition NOMMÉE, puis le
  code, puis le code lui-même ; même règle pour `speakers` (`aria-valuetext` : « entre avant
  droit et surround droit » en 5.1). Un pavé reste entier dans le canvas.
- **La source parle** : `setActive(id, true)` pose deux anneaux à sa couleur sous les palets ;
  une image, ni décor ni vignettes repeints ; gardé par `setSources` (par `id`). À appeler au
  CHANGEMENT (témoin de parole `onChange`), jamais par image ; aucune animation (pas de boucle).
  Au peintre seul : `frame.active` (`Uint8Array`, 1 = parle).
- **Un geste**, pour le rond pointillé et `undo()` : un glisser entier ; `front()` (ou le
  double-clic) à lui seul ; une suite de touches ou de pas (`step`, palet, curseurs) sur la
  même tranche, chacun moins de `stepPauseMs` (1500 ms) après le précédent. Une pause plus
  longue, une autre tranche ou un glisser ouvrent un geste : sa place d'avant devient le rond
  pointillé. `stepPauseMs` négatif ou non fini : `SpatialError` `option`.
- **Focus montré par l'application** : `showFocus(true)` dessine le focus rouge du palet choisi
  même sans `:focus-visible` (sa propre navigation, une télécommande, a le focus sur lui) ;
  `false` par défaut : au pointeur, pas de rouge.
- **Coût** : décor et vignettes peints hors écran par changement (même taille et densité :
  rien ; vignettes refaites seulement si un nom, une couleur ou une initiale change ; un mode :
  le décor seul) ; une image sans texte ni objet créé ; noms jamais hors du canvas, tronqués
  par « … », copiés au pixel ; densité bornée à `maxPixelRatio` (2) ; un `requestAnimationFrame` au plus par changement (injectable : `requestFrame`,
  `cancelFrame`). Le canvas reçoit `touch-action: none`. Mesuré (Chrome sans écran, Mac,
  onze palets, 7.1, confondus ou en arc) : une image 0,017 à 0,027 ms, groupes compris (0,026
  à 0,030 ms avant les retouches, même banc) ; `setActive` et `showFocus` = une image.
- **Refus** : une disposition invalide lève `SpatialError` (D11) dans `setMode`, et rien ne change.

## Lecteur vidéo — `@nodefony/media/web/player` (navigateur)

| Exports                                                                                                                                                                                   | Sert à                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `createPlayer`, `IPlayer`, `IPlayerOptions`, `PlayerAttach`                                                                                                                               | lire un HLS ou un fichier dans une `<video>` à soi                                                                                                                                                                 |
| `IPlayerSource`, `IPlayerState`, `PlayerPhase`, `IPlayerTimeline`, `PlayerStage`, `IPlayerAudioTrack`, `IPlayerTextTrack`, `IPlayerLevel`, `PlayerEngineKind`, `IPlayerEvents`            | l'état et les événements                                                                                                                                                                                           |
| `PlayerError`, `PlayerErrorCode`                                                                                                                                                          | l'erreur codée                                                                                                                                                                                                     |
| `probePaff`, `IPaffSample`, `PaffCapability`                                                                                                                                              | essayer le décodage PAFF de ce navigateur                                                                                                                                                                          |
| `manifestUrl`, `entryUrl`, `withQuery`, `isHlsSource`                                                                                                                                     | le contrat d'URL avec le serveur ; HLS ou fichier                                                                                                                                                                  |
| `IStreamEngine`, `IEngineLoad`, `IEngineHost`, `createHlsEngine`, `createNativeEngine`, `createFileEngine`, `IFileEngineOptions`, `IFileTextModule`, `loadHls`, `HlsClass`, `HlsSettings` | les moteurs (hls.js, HLS natif, fichier) : écrire un autre moteur, ou tester                                                                                                                                       |
| `hlsAudioRelay()` → `IHlsAudioRelay` (`attach`, `connect(make)` → arrêt)                                                                                                                  | le même son pour une cible branchée EN COURS de lecture (un panneau qu'on ouvre) : initialisation et 40 derniers ajouts rejoués, une cible neuve par chargement ; tant qu'il sert, la lecture reste à la vitesse 1 |
| `hlsAudioFeed(cible)` → `HlsAttach`, `IAudioAppendTarget`                                                                                                                                 | recopier le son qu'hls.js ajoute à son tampon (avec son `timestampOffset`) vers `openLiveAudio`                                                                                                                    |

`createPlayer(video, options)` → `IPlayer`. Le moteur est choisi aussitôt, de façon asynchrone.
D'abord, HLS ou fichier (`isHlsSource`, ADR lecteur D7) : par `source.type` s'il est donné
(`application/vnd.apple.mpegurl` ou `audio/mpegurl` : HLS ; tout autre, `video/mp4`… : fichier),
sinon par le chemin de l'URL (`.m3u8`, `.m3u` : HLS, RFC 8216 §4 ; tout autre : fichier). Un
fichier prend le moteur `file` : la `<video>` le lit elle-même (`src`), la lib n'en lit que les
sous-titres. Un HLS : par la capacité, jamais par le nom du navigateur — hls.js (chargé à la
demande) si `Hls.isSupported()` (MSE, ou MMS sur l'iPhone récent), sinon le HLS natif si
l'élément le lit ; rien → erreur `unsupported`. `engine: "native"` impose le natif sans charger
hls.js ; `engine: "file"` impose le moteur fichier.

| Option (`IPlayerOptions`) | Sens                                                                                                                                                                                                                                  | Défaut                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `source`                  | `{ url, live, entry?, type? }` — obligatoire. `type` : type MIME, comme `<source type>`. `entry` : le serveur répare le segment d'arrivée ; un déplacement repart d'un lecteur neuf (hls.js)                                          | —                                    |
| `paff`                    | capacité PAFF déclarée au serveur (`paff=` sur l'URL du manifeste)                                                                                                                                                                    | absente : le serveur choisit         |
| `engine`                  | `"auto"` · `"hlsjs"` · `"native"` · `"file"`                                                                                                                                                                                          | `"auto"`                             |
| `textLang`                | sous-titres montrés dès le départ (`id` ou langue, `fra`) ; fichier seulement                                                                                                                                                         | aucun                                |
| `texts`                   | lire les sous-titres d'un fichier ; `false` : rien n'est chargé ni lu                                                                                                                                                                 | `true`                               |
| `audioLang`               | langue son prise dès le départ (`fr`, `qaa`…)                                                                                                                                                                                         | celle du manifeste                   |
| `autoplay`                | lancer au chargement — un refus du navigateur est avalé (vidéo en pause, aucune erreur)                                                                                                                                               | `true`                               |
| `timeshift`               | différé du direct, en secondes : pendant la pause, la suite se charge, la reprise repart où l'image s'est arrêtée ; hls.js seulement                                                                                                  | `0`                                  |
| `retries`                 | relances avant l'erreur définitive ; `Infinity` pour une borne sans personne                                                                                                                                                          | `5`                                  |
| `firstFrameMs`            | délai de la première image                                                                                                                                                                                                            | `10000`                              |
| `stallMs`                 | lecture demandée qui n'avance plus (ni temps ni image), ou temps qui avance sans image                                                                                                                                                | `15000`                              |
| `loadHls`                 | charger hls.js autrement                                                                                                                                                                                                              | `import("hls.js")`, version complète |
| `hlsConfig`               | réglages hls.js (`Partial<HlsConfig>`) : latence du direct, tampons, politiques de chargement                                                                                                                                         | `{}`                                 |
| `hlsAttach`               | `(hls, Hls) => (() => void) \| void`, appelé sur CHAQUE instance hls.js créée (une par chargement) : écouter ses événements (`Hls.Events.INIT_PTS_FOUND`…, la classe en second argument : rien à importer) ; sa fin, à la destruction | —                                    |
| `frames`                  | `() => number \| null` : images montrées par l'application quand l'image ne vient pas de la `<video>` (décodeur logiciel) ; remplace son compteur pour la première image et le chien de garde                                         | compteur de la `<video>`             |
| `attach`                  | `PlayerAttach[]` = `(video, engine) => { stop() } \| null`, appelés quand le moteur est choisi — AVANT que la source soit posée —, arrêtés par `destroy`                                                                              | —                                    |

- **Relances** : attente de 1 s × n, plafonnée à 30 s ; compteur remis à zéro à chaque première
  image. Un `decode` avant toute image de la source n'a droit qu'à UNE relance. `unsupported`
  n'est jamais relancé. Un direct reprend au bord ; une VOD à sa position, ou au segment suivant
  après un `decode` sur une source `entry`.
- **Retour du réseau ou de la page** : une relance en attente part tout de suite à `online` (compteur
  à zéro), à `pageshow` d'une page gardée en mémoire (`persisted`), ou quand l'onglet redevient
  visible. Une erreur définitive survenue hors ligne est effacée par `online`, sauf avec
  `retries: 0` (l'application relance elle-même). Une vidéo en pause le reste. Un navigateur qui met
  la vidéo en pause en cachant la page n'est pas distingué de la personne : pas de reprise d'office.
- **Tampon derrière la lecture** (hls.js) : 30 s, ou le différé s'il est plus long (hls.js garde
  tout par défaut) ; `hlsConfig.backBufferLength` le change, `Infinity` compris.
- **Chien de garde** (une fois par seconde) : il ne compte ni la pause, ni l'onglet caché. Une
  `<video>` en erreur depuis 2 s devient un `decode`.

`IPlayer` :

| Membre                    | À savoir                                                                                                                   |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `video`, `state`          | la `<video>` ; un instantané de l'état, recalculé à chaque lecture                                                         |
| `play()`, `pause()`       | `play()` rend la promesse de la `<video>` : son rejet (`NotAllowedError`) est à toi                                        |
| `seek(t)`                 | en secondes ; source `entry` sous hls.js : un lecteur neuf à l'instant visé ; sinon `currentTime`                          |
| `seekToLive()`            | revenir au bord du direct (HLS natif : 3 s en deçà)                                                                        |
| `suspend()`               | pause longue du direct : plus rien ne se charge, la dernière image reste ; `reload()` reprend. Sans effet en HLS natif     |
| `setAudioTrack(idOrLang)` | par `id` ou par langue : bascule à chaud (image continue, son coupé ~0,4 s) ; retenue pour les relances ; hls.js seulement |
| `setTextTrack(idOrLang)`  | sous-titres montrés, par `id` ou par langue ; `null` : aucun ; retenu pour les relances ; fichier seulement                |
| `reload()`                | relancer, erreur et compteur effacés (« Réessayer »)                                                                       |
| `subscribe(listener)`     | appelé tout de suite avec l'état courant, puis à chaque changement ; rend de quoi se désabonner                            |
| `on(type, listener)`      | `error`, `retry`, `emptying`, `firstframe` ; rend de quoi se désabonner                                                    |
| `destroy()`               | arrête tout, branchements `attach` compris                                                                                 |

`IPlayerState` :

| Champ                              | Sens                                                                                                                                                                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `phase`                            | `loading` · `playing` · `waiting` (seulement après 300 ms d'attente) · `paused` · `ended` · `retrying` · `error`                                                                                                                                  |
| `engine`                           | `"hlsjs"` · `"native"` · `"file"`, `null` tant qu'il n'est pas choisi                                                                                                                                                                             |
| `live`, `paused`, `duration`       | `duration` vaut `0` tant qu'elle n'est pas connue                                                                                                                                                                                                 |
| `currentTime`                      | pendant un déplacement, l'instant visé                                                                                                                                                                                                            |
| `audioTracks`, `audioTrack`        | `{ id, lang, label, attributes? }[]` (`attributes` : les attributs `X-…` du rendu `EXT-X-MEDIA`) ; l'`id` choisi. Vide en HLS natif                                                                                                               |
| `textTracks`, `textTrack`          | `{ id, lang, label, role }[]` (`role` : la valeur de la boîte `kind`, `subtitle`…, ou `null`) ; l'`id` montré ou `null`. Vide hors fichier                                                                                                        |
| `levels`                           | `{ height, bitrate }[]` du manifeste                                                                                                                                                                                                              |
| `latency`                          | retard sur le bord du direct, en secondes ; `null` hors direct                                                                                                                                                                                    |
| `bitrate`                          | débit vidéo mesuré, en bits par seconde de média ; `null` avant le premier segment et en HLS natif                                                                                                                                                |
| `attempt`, `firstFrameMs`, `error` | relances depuis la dernière image ; ms jusqu'à la première image du dernier chargement ; l'erreur définitive ou `null`                                                                                                                            |
| `timeline`                         | `{ manifestMs, segmentMs, bufferedMs, firstFrameMs }`, en ms depuis l'appel au moteur, pour le dernier chargement ; `null` tant que l'étape n'est pas passée. Le HLS natif ne rapporte que `manifestMs` (liste lue) et `bufferedMs` (image prête) |

Événements (`on`) : `error` (`PlayerError`, définitive), `retry` (`{ attempt, delayMs, cause }`),
`emptying` (`{ reason: "load" | "retry" | "error" | "destroy" }` : la vidéo, qui montre une image,
va être vidée — émis AVANT, de façon synchrone, l'image se lit encore par `drawImage` ; jamais sur
une vidéo vide, ni pour un changement de langue), `firstframe` (`{ ms, timeline }`, à chaque
chargement : démarrage, relance, déplacement réparé).

| `PlayerError.reason` | Quand                                                                                         |
| -------------------- | --------------------------------------------------------------------------------------------- |
| `unsupported`        | ni MSE ni HLS natif ; jamais relancé                                                          |
| `network`            | manifeste ou segments injoignables après les réessais du moteur ; hls.js qui ne se charge pas |
| `decode`             | le décodeur refuse le flux, après une reprise sur place                                       |
| `no-picture`         | aucune image en `firstFrameMs`, ou le temps avance sans image (le PAFF dans Chrome)           |
| `stalled`            | rien n'avance plus pendant `stallMs`, ou la lecture saute sans jouer (moins d'un tiers)       |

`PlayerError.detail` porte le détail du moteur pour le diagnostic (`details` de hls.js,
`media:<code>` suivi du code `PIPELINE_ERROR_…` de Chrome, `first-frame`, `stall`, `jumping`, `blind`) ; le
message est en français et ne fait pas contrat. C'est `.reason`, pas `.code`.

**Les sous-titres d'un fichier** (moteur `file`, ADR lecteur D7). Chrome ne montre pas seul une
piste `tx3g` d'un MP4 (mesuré au banc : aucune `TextTrack` sur une `<video>` nue). Le moteur charge
alors **à la demande** (`import()`) un module de 11,8 Ko gzip — le lecteur MP4 de la lib et une
source HTTP à plages — qu'une page HLS ne charge jamais. Il lit les pistes texte par des requêtes
`Range` bornées (RFC 9110 §14 ; ouverture de 64 Kio, puis fenêtres de 4 Kio), les phrases
jusqu'à 30 s devant la position (`TEXT_AHEAD_S`), et repart d'un déplacement. Chaque piste devient
une `TextTrack` de la `<video>` (`addTextTrack`) : `subtitles`, ou `captions` pour le rôle DASH
`caption` (W3C, « Sourcing In-band Media Resource Tracks », §2.3) ; chaque phrase un `VTTCue`
(W3C WebVTT §9.1), le texte `tx3g` échappé (`&`, `<` : §4.2.2). Le serveur doit répondre `206`
avec `Content-Range` ; hors origine, l'exposer (`Access-Control-Expose-Headers: Content-Range`)
— sinon pas de sous-titres (`state.textTracks` vide), sans erreur : l'image et le son n'en
dépendent pas. HLS (`EXT-X-MEDIA TYPE=SUBTITLES`) : pas encore.

`probePaff(sample, timeoutMs = 4000)` → `Promise<PaffCapability>` (`native` · `merged` · `software`
· `none`). `sample` = `{ init, segment, mime }` : les URL d'un segment d'initialisation et d'un
segment fMP4 **réellement** PAFF, servis par l'application (aucun encodeur libre n'en produit :
un extrait de la source), et leur type MSE codec compris (`video/mp4; codecs="avc1.640028"`).
L'essai pousse la séquence dans MSE d'une `<video>` hors du document : une image décodée →
`native` ; une erreur, un type refusé ou rien dans le délai → `none`. Retenu par séquence et par
page. `merged` et `software` ne sortent jamais de l'essai : l'application les déclare elle-même.

Le contrat d'URL — deux paramètres, rien d'autre :

| Paramètre         | Posé sur                                                                  | Par             | Sens                                                                                       |
| ----------------- | ------------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------ |
| `paff=<capacité>` | l'URL du manifeste (`manifestUrl(url, paff?)`)                            | hls.js et natif | le serveur sert la copie, la copie réassemblée ou le ré-encodage ; absent, il choisit seul |
| `entry=1&at=<ms>` | le segment où tombe l'instant visé, VOD et direct (`entryUrl(url, atMs)`) | hls.js seul     | réparer à partir de l'image clé juste avant `at`, compté depuis le début du segment        |
| `entry=1`         | toute autre arrivée (`entryUrl(url, null)`)                               | hls.js seul     | réparer à partir de la première image clé                                                  |

## L'élément — `@nodefony/media/web/player/element` (navigateur)

`defineNodefonyPlayer(tag = "nodefony-player")` → `CustomElementConstructor` : déclare l'élément
et rend sa classe. Idempotent (un second appel rend la classe déjà déclarée sous ce nom) ; rien
n'est déclaré à l'import. Autres exports : `NODEFONY_PLAYER_TAG`, `NODEFONY_PLAYER_ATTRIBUTES`,
`NODEFONY_PLAYER_EVENTS`, `NODEFONY_PLAYER_MEDIA_EVENTS`, `NODEFONY_PLAYER_PARTS`,
`NODEFONY_PLAYER_LABELS`, `INodefonyPlayerElement`, `INodefonyPlayerEventMap`,
`INodefonyPlayerOptions`, `INodefonyPlayerLabels`, `NodefonyCanvasRenderer`, `playerKeyAction`,
`PlayerKeyAction`, `PlayerKeyZone`, `IPlayerKeyContext`, `clock`.

| Attribut     | Propriété   | Sens                                                                                  |
| ------------ | ----------- | ------------------------------------------------------------------------------------- |
| `src`        | `src`       | URL du manifeste ou du fichier ; vide : aucun lecteur                                 |
| `type`       | `type`      | type MIME de la source (`video/mp4`…) ; absent : déduit du chemin (`isHlsSource`)     |
| `live`       | `live`      | un direct                                                                             |
| `entry`      | `entry`     | VOD au segment d'arrivée réparé par le serveur (hls.js)                               |
| `paff`       | `paff`      | `native` · `merged` · `software` · `none` ; `""` ou toute autre valeur : non déclarée |
| `audio-lang` | `audioLang` | langue son de départ                                                                  |
| `autoplay`   | `autoplay`  | **absent : rien ne se lance** ; présent : lancé, un refus avalé                       |
| `muted`      | —           | posé sur la `<video>` ; la propriété `muted` est celle de la `<video>`, non reflétée  |
| `controls`   | `controls`  | la barre de commandes de secours                                                      |
| `keep-frame` | `keepFrame` | la dernière image reste quand la vidéo se vide (zap, reprise, déplacement réparé)     |
| `no-rotate`  | —           | tourner le téléphone ne met plus la vidéo en plein écran                              |
| `no-idle`    | —           | les commandes ne s'effacent plus d'elles-mêmes : l'application s'en charge            |

Tout attribut changé — sauf `muted`, `controls`, `keep-frame`, `no-rotate` et `no-idle` — reconstruit le lecteur au microtâche suivant ;
la propriété `options` aussi. `load()` reconstruit tout de suite et annule la reconstruction
programmée : après `src = …`, `load()` puis `play()` trouve le lecteur.

- **Contrat `HTMLVideoElement`** : `currentTime` (écrit : `seek`), `duration`, `paused`, `ended`,
  `muted`, `volume` (borné à 0…1), `playbackRate`, `readyState`, `buffered`, `seekable`,
  `videoWidth`, `videoHeight`, `error` (la `MediaError` de la `<video>`), `play()`, `pause()`,
  `load()`, `canPlayType()`, `requestPictureInPicture()`.
- **Le lecteur** : `video`, `canvas`, `player` (`IPlayer | null`), `state` (`IPlayerState |
null`), `options` (`INodefonyPlayerOptions` = `IPlayerOptions` sans `source`, `paff`,
  `autoplay`, `audioLang`), `labels` (`Partial<INodefonyPlayerLabels>`, posé par-dessus ceux de
  la langue de la page), `canvasRenderer` (`(video, canvas) => { stop() } | null` : le canvas est
  montré s'il rend une poignée), `setAudioTrack(idOrLang)`, `setTextTrack(idOrLang | null)`,
  `textTracks` (ceux de la `<video>` : les sous-titres d'un fichier y sont posés), `seekToLive()`, `suspend()`,
  `reload()`, `toggleFullscreen()` (l'élément entier ; sans l'API ou refusé — iPhone — il remplit
  lui-même la fenêtre, `data-fill`, avec ses commandes), `fullscreen` (vrai dans les deux cas ;
  `fullscreenchange` bulle dans les deux cas).
- **Événements** : ceux de la `<video>` (`NODEFONY_PLAYER_MEDIA_EVENTS` : `play`, `pause`,
  `playing`, `waiting`, `timeupdate`, `volumechange`, `ended`…) relayés tels quels, SANS bulle ;
  `statechange` (`CustomEvent<IPlayerState>`), `retry`, `firstframe` en `bubbles` + `composed` ;
  `error` (`CustomEvent<PlayerError>`, l'erreur définitive du lecteur) SANS bulle, comme celle
  d'une `<video>` — l'`error` de la `<video>` n'est pas relayé : lire `el.error`.
- **`keep-frame`** (ADR lecteur, D6) : à `emptying`, l'image affichée est copiée dans
  `part="still"` à la taille où elle s'affiche (boîte × `devicePixelRatio`) — ou tenue par le
  canvas du désentrelaceur, sans copie — jusqu'à la première image suivante ; l'hôte porte
  `data-frame-kept` pendant ce temps (pour un voile translucide, par ex.). Noir en erreur
  définitive, au départ de l'élément, ou `keep-frame` retiré. Sans lui : noir, comme une
  `<video>`, canvas du désentrelaceur compris. Mesuré au banc Chrome : changement de source
  ≈ 2 ms dans la page, copie comprise.
- **Habillage** : `::part(screen | video | canvas | still | spinner | message | retry | controls | play |
seek | time | live | mute | volume | rate | text | audio | pip | fullscreen)` ; `--nodefony-player-aspect` force le format
  du canvas — un NOMBRE (`1.7778`), pas `16/9` ; l'hôte est en `aspect-ratio: 16/9` par défaut ;
  `data-idle` posé après 3 s sans geste pendant la lecture (commandes effacées). Feuille adoptée,
  aucun `style` dans le gabarit : une CSP stricte ne la refuse pas. Pictogrammes en SVG, sans
  police (un système sans émojis, comme le Chromium d'un Raspberry Pi, les montre) : `play`,
  `mute` et `fullscreen` portent leurs deux icônes et `data-on` quand l'état est actif (en
  lecture, muet, en plein écran). Un navigateur qui ignore les pixels non carrés (Chromium du
  Pi) : `--nodefony-player-aspect: 1.7778` et `::part(video) { object-fit: fill }`.
- **Langue** : le `lang` le plus proche dans la page choisit les textes à l'insertion
  (`playerLabels(lang)` : `fr-CA` → français ; inconnue → anglais ; pas de `lang` → français).
  Une langue de plus : `NODEFONY_PLAYER_LANGUAGES.set("de", { … })` avant de poser le lecteur.
- **Au doigt** : un toucher montre ou cache les commandes, et n'actionne jamais un bouton effacé ;
  deux touchers sur un côté : ±10 s (VOD), au milieu : plein écran. À la souris : clic, lecture ou
  pause ; double clic, plein écran. **Tourner un téléphone** pendant la lecture : plein écran, et
  retour en le redressant (`fullscreenOnRotate({ playing, fullscreen, toggle })` → l'arrêt, exporté
  pour un lecteur à toi).
- **Largeur** (`@container`, sur la barre) : sous 44 em, volume et vitesse s'effacent ; 27 em, la
  durée et l'image dans l'image ; 19 em, langue et sous-titres ; 13 em, le muet. Les touches
  restent. Rien ne déborde de 160 px à 1280 px, texte à 200 % compris.
- **Plein écran de repli** : le reste de la page est `inert`, Échap sort où que soit le focus, la
  page revient où elle était. Sans `popover` (iOS 16), un ancêtre `transform` ou
  `backdrop-filter` l'enferme encore.
- **Déplacé dans la page** (`append` ailleurs), il garde son lecteur et sa position.
- **Slots `start` et `end`** : TES boutons dans la barre de la lib — après la lecture, et avant l'image
  dans l'image. Les flèches les parcourent avec les autres (sauf un `role` ou un bouton désactivé) ; une
  touche que ton bouton traite (`preventDefault`) n'agit pas deux fois. À préférer à une barre refaite :
  taille au doigt, plein écran d'iPhone, langues et focus y sont déjà réglés. **Slot `overlay`** : ce qui
  se pose entre l'image et la barre (titre, attente, panneau).
- **`fullscreenHost`** (`{ active, toggle() } | null`) : quand c'est un cadre à toi qui passe en plein
  écran (la vidéo et son guide), le bouton, `f` et le double toucher y mènent. Repose l'objet quand
  `active` change.
- **Retard sur le direct** : le bouton dit « Direct −12 s » quand on a pris plus de 6 s sur le plus
  court retard atteint depuis le chargement ; le toucher y ramène. Le retard NORMAL d'un flux (trois
  segments d'ordinaire, RFC 8216 § 6.3.3) n'est pas affiché : ce n'est pas un retard de la personne.
- **Slot `controls`** : tes commandes y remplacent la barre de secours. Leur nom accessible
  contient le texte visible (WCAG 2.5.3 ; axe `label-content-name-mismatch`).
- **Sans `controls` ni slot rempli, l'élément est une surface** : ni `tabindex`, ni touches, ni
  clic. Avec : `tabindex="0"` (sauf s'il vient de l'application), `role="region"`, `aria-label`
  (`labels.player`), `aria-keyshortcuts` ; un clic sur l'image lit ou met en pause — un panneau
  posé dessus arrête la propagation de ses clics.

Touches (`playerKeyAction(key, context)`, pure ; ignorées avec Ctrl, Méta ou Alt) :

| Où                         | Touches                                                                                                                                                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| partout                    | `MediaPlayPause`, `MediaPlay`, `MediaPause`/`MediaStop` ; `m` muet ; `f` plein écran ; `a` langue suivante ; `c` sous-titres suivants, puis aucun ; `+`/`-` volume ; Échap, `GoBack`, `BrowserBack` : quitter le plein écran (hors plein écran, laissées à l'application) |
| l'écran (focus sur l'hôte) | Entrée, Espace, `k` : lire ou mettre en pause ; ← `j` / → `l` : −10 s / +10 s (VOD seulement) ; ↓ : vers les commandes                                                                                                                                                    |
| un bouton                  | ← / → : commande précédente ou suivante ; ↑ : vers l'écran ; Entrée, Espace : le clic du bouton                                                                                                                                                                           |
| la barre de position       | ← / → : −10 s / +10 s ; ↑ : vers l'écran ; ↓ : vers les boutons (volume : ← / → au curseur)                                                                                                                                                                               |

Typage : la balise est déclarée dans `HTMLElementTagNameMap` (`querySelector("nodefony-player")`
rend un `INodefonyPlayerElement`). `INodefonyPlayerEventMap` étend
`Omit<HTMLMediaElementEventMap, "error">` : l'`error` y est un `CustomEvent<PlayerError>`. Pour
un gabarit Svelte, l'application déclare la balise elle-même :

```ts
import type { HTMLAttributes } from "svelte/elements";
import type {
  INodefonyPlayerElement,
  INodefonyPlayerEventMap,
} from "@nodefony/media/web/player/element";

declare module "svelte/elements" {
  interface SvelteHTMLElements {
    "nodefony-player": Omit<
      HTMLAttributes<INodefonyPlayerElement>,
      "onerror"
    > & {
      src?: string;
      live?: boolean;
      entry?: boolean;
      controls?: boolean;
      onerror?: (e: INodefonyPlayerEventMap["error"]) => void;
      onstatechange?: (e: INodefonyPlayerEventMap["statechange"]) => void;
    };
  }
}
```

**Dans chaque front** — la balise est du HTML standard (Custom Elements, HTML « Custom
elements ») : tout front qui affiche du HTML l'affiche. La lib ne livre **aucun** adaptateur de
framework, et c'est voulu (ADR du lecteur, D1-D2) : toute l'intelligence est dans le moteur, une
correction vaut pour tous les fronts.

| Front    | Ce qu'il faut                                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------------------------------- |
| HTML, JS | `defineNodefonyPlayer()` une fois, puis la balise                                                                               |
| Svelte 5 | rien de plus ; pour le typage du gabarit, la déclaration ci-dessus (l'application de l'application d'origine s'en sert)                     |
| React 19 | rien de plus (React 19 gère les éléments personnalisés) ; typage : déclarer la balise dans `JSX.IntrinsicElements`              |
| Vue 3    | dire au compilateur que la balise vient du navigateur : `compilerOptions.isCustomElement: (tag) => tag.startsWith("nodefony-")` |
| Angular  | `schemas: [CUSTOM_ELEMENTS_SCHEMA]` sur le composant qui l'emploie                                                              |

Seule l'application Svelte est essayée ; React, Vue et Angular suivent leur documentation, sans
essai dans ce dépôt. Sans la balise, `createPlayer(video, { source })` pilote une `<video>`
ordinaire pour des commandes à soi. Un petit adaptateur (hook React, composable Vue, une vingtaine
de lignes qui relaient `subscribe` dans l'état du framework) ne s'écrit **qu'à la demande d'une
application** (ADR du lecteur, D3), sur le modèle de `nodefony/react` ou `nodefony/vue`.

## L'assistant serveur — `@nodefony/media/server` (isomorphe)

ECMAScript et Fetch seuls : aucun module Node, aucun fichier ouvert, aucun processus lancé. Les
octets, l'index des images clés et un éventuel ré-encodage viennent de l'application.

| Exports                                                                                                                                                    | Sert à                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `createHlsAssistant`, `IHlsAssistant`, `IHlsAssistantOptions`, `IHlsReply`, `HlsQuery`, `PaffCapability`                                                   | servir manifeste et segments au contrat du lecteur                                     |
| `openTsVod`, `readTsVodSegment`, `tsVodSegment`, `ITsVod`, `ITsVodSource`, `ITsVodOptions`, `DEFAULT_SEGMENT_MS` (6000), `DEFAULT_FIRST_SEGMENT_MS` (2000) | la VOD seule, sans l'assistant                                                         |
| `fileByteSource`, `fileByteSink`, `IFileHandle`, `IByteSource`, `IByteSink`                                                                                | un `FileHandle` de `node:fs/promises` en source ou en cible d'octets (conteneurs, VOD) |
| `createHlsLiveRelay`, `IHlsLiveRelay`, `IHlsLiveRelayOptions`, `ILiveSource`, `LIVE_ENTRY` (`"index.m3u8"`)                                                | relayer le direct qu'un encodeur écrit                                                 |
| `createTsLive`, `ITsLive`, `ITsLiveOptions`, `ITsLiveNames`, `ITsLiveSound`, `ITsLiveSoundLayout`, `ITsStream`                                             | découper en HLS un direct TS reçu, sans encodeur                                       |
| `createRtpOrder`, `IRtpOrderOptions`                                                                                                                       | remettre dans l'ordre les paquets RTP d'une réception                                  |
| `relayPlaylist`, `liveFieldCoded`, `liveEntrySegment`                                                                                                      | les mêmes gestes, sans le relais                                                       |

`createHlsAssistant(options)` → `IHlsAssistant` :

| Option (`IHlsAssistantOptions`) | Sens                                                                                                                                                                           | Défaut |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ |
| `open(id)`                      | `Promise<ITsVodSource \| null>` ; `null` : inconnu (404). Appelée une fois par identifiant tant qu'il reste parmi les `keep` derniers ; un échec ou un `null` n'est pas retenu | —      |
| `reencode?(id, original)`       | la variante sans trames séparées d'une source PAFF (`Promise<ITsVodSource \| null>`) ; `null` : pas (encore) prête, la copie est servie                                        | —      |
| `keep`                          | relectures gardées ouvertes ; au-delà, la plus ancienne est oubliée                                                                                                            | `4`    |
| `prefetch`                      | lire d'avance le segment suivant pendant que le courant part                                                                                                                   | `true` |
| `onError?(id, error)`           | une source a échoué (réponse `502`, au texte fixe) : l'erreur entière, pour le journal                                                                                         | —      |
| `segmentMs`                     | durée visée d'un segment, en ms                                                                                                                                                | `6000` |
| `firstSegmentMs`                | durée visée du PREMIER segment (borné à `segmentMs`)                                                                                                                           | `2000` |

`ITsVodSource` = `{ bytes, keyframes, packet }` : `bytes` est l'`IByteSource` commun aux
conteneurs (`read(offset, length)`, ci-dessus « Les conteneurs »), de taille **connue** (`size`
nombre : une VOD est un fichier) — `await fileByteSource(handle)` en donne une ; `keyframes` les
`IKeyframe` (`{ ms, offset }`, croissants, positions alignées sur les paquets) ; `packet` `188`
(TS) ou `192` (M2TS).

| Méthode                             | À savoir                                                                                                                                                                                                                                                                           |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `respond(id, file, query?, range?)` | → `Promise<IHlsReply>` = `{ status, headers, body }` (`body` : `Uint8Array` ou chaîne). `file` : `index.m3u8`, ou `{n}.ts` (1 à 6 chiffres). `query` (`HlsQuery`) : `paff`, `v` (`o`/`r`, posé par le manifeste), `entry` (`"1"`), `at` (ms dans le segment) ; le reste est ignoré |
| `handle(request)`                   | → `Promise<Response \| null>` aux normes Fetch : répond si le chemin finit par `/{id}/index.m3u8` ou `/{id}/{n}.ts` (`id` décodé), sinon `null`                                                                                                                                    |
| `forget(id?)`                       | oublie un identifiant et sa variante (enregistrement effacé ou modifié), ou tout                                                                                                                                                                                                   |

- **Le manifeste** recopie `?paff=` sur l'adresse de chaque segment (le HLS natif n'ajoute rien à
  ses requêtes), et y nomme la source choisie : `v=o` (la copie) ou `v=r` (la variante). Un
  segment suit ce nom, pas l'état du moment : une variante devenue prête en cours de lecture ne
  change pas la source d'une lecture commencée, et le cache du navigateur ne confond pas les
  segments des deux (même numéro, autre découpage). `v=r` sans variante → 404. Le dernier
  segment servi est gardé : une pile qui le demande par plages ne le fait pas relire sur la source. Chaque segment part PAT/PMT devant ; un segment demandé avec `entry=1` est
  réparé à l'image clé lisible juste avant `at`.
- **La variante** : source PAFF (`fieldCoded === true`), capacité `none` ou absente, et
  `reencode` fourni → la variante si elle est prête, sinon la copie. `native`, `merged`,
  `software` → la copie.

| Réponse                                                             | Statut, en-têtes                                                                                   |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| manifeste                                                           | `200`, `application/vnd.apple.mpegurl`, `cache-control: no-cache` (la variante peut devenir prête) |
| segment                                                             | `200`, `video/mp2t`, `cache-control: private, max-age=3600`                                        |
| segment d'arrivée (`entry=1`)                                       | `200`, `video/mp2t`, `cache-control: no-store` (il dépend de `at`)                                 |
| fichier, source ou segment inconnu                                  | `404`, JSON `{ error }`                                                                            |
| source illisible (`open` qui lève, ni PAT ni PMT, lecture en échec) | `502`, JSON `{ error }`                                                                            |
| `handle` : identifiant mal encodé (`%` mal formé)                   | `400`, JSON `{ error }`                                                                            |

### Un direct TS découpé en HLS — `createTsLive(options)` → `ITsLive`

Une diffusion reçue (box, clé TNT, IPTV : `references/reception.md`) découpée au fil de l'eau : les
paquets de la vidéo sont copiés tels quels, l'AAC est recousu trame par trame, chaque piste a sa
liste et ses segments. Ni réseau, ni fichier, ni processus : l'application pousse des paquets, et
écrit ce qui sort. Le manifeste principal est à elle (`masterPlaylist`).

| Option (`ITsLiveOptions`)                           | Sens                                                                                                                                                       | Défaut            |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `video`                                             | `ITsLiveNames` = `{ list, segment(n) }` : les noms de ses fichiers                                                                                         | —                 |
| `sounds(streams)`                                   | choisit les pistes de son parmi les `ITsStream` (`{ type, pid, lang? }`) en AAC ADTS du programme → `ITsLiveSound[]` (`{ pid, names }`) ; appelée une fois | —                 |
| `onFile(name, content)`                             | un fichier à écrire : le segment, **puis** la liste qui le nomme — les écrire dans cet ordre                                                               | —                 |
| `onExpired(name)`                                   | un segment sorti de la liste depuis `keep` segments : à effacer                                                                                            | —                 |
| `onEnd(raison)`                                     | `unsupported` (pas de H.264 ni d'AAC ADTS) ou `changed` (d'autres pistes) : plus rien ne sort, en ouvrir un autre ou passer à un encodeur                  | —                 |
| `onLayout?(pid, { sampleRate, channels })`          | la première trame d'une piste ; mono à 24 kHz ou moins : sans doute du HE-AAC v2                                                                           | —                 |
| `onDamage?()`                                       | une image ou du son abîmé à la réception, écarté entier                                                                                                    | —                 |
| `startNumber`                                       | numéro du premier segment ; au-delà de 0, une discontinuité l'annonce (relance)                                                                            | `0`               |
| `firstSegmentMs`, `startSegmentMs`, `startSegments` | un premier segment minuscule, puis des courts : le décodeur se réveille plus tôt                                                                           | `120`, `400`, `4` |
| `segmentMs`                                         | durée visée ensuite, coupée sur une image clé                                                                                                              | `1000`            |
| `soundLeadMs`                                       | son gardé d'avant la première image                                                                                                                        | `500`             |
| `listSize`, `keep`                                  | segments listés ; gardés après leur sortie                                                                                                                 | `10`, `3`         |
| `now`                                               | l'heure du premier échantillon (`EXT-X-PROGRAM-DATE-TIME`)                                                                                                 | `Date.now`        |

`push(ts)` : des paquets de 188 octets entiers, dans l'ordre, **gardés sans copie** jusqu'au segment —
ne pas réutiliser le tampon. Seul le premier programme de la PAT est lu.

`createRtpOrder({ onPayload, onLoss? })` → une fonction à appeler par paquet RTP (RFC 3550) : charge
utile dans l'ordre, doublons ignorés, 32 paquets d'attente avant de déclarer une perte.

### Le relais du direct — `createHlsLiveRelay(options)` → `IHlsLiveRelay`

`ILiveSource` = `{ playlist, read(name) }` : `playlist` est le nom du manifeste d'entrée
(principal, ou une seule liste de médias) ; `read(name)` → `Promise<Uint8Array | null>`, un
fichier de l'encodeur par son nom, sans dossier (`null` : pas, ou plus, là).

| Option (`IHlsLiveRelayOptions`) | Sens                                                                                                                                  | Défaut  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `open(id)`                      | `Promise<ILiveSource \| null>` ; `null` : inconnu (404). Gardée jusqu'à `forget(id)` ; un échec ou un `null` n'est pas retenu         | —       |
| `reencode?(id, original)`       | la variante sans trames séparées d'un direct PAFF (`Promise<ILiveSource \| null>`) ; `null` : pas (encore) prête, la copie est servie | —       |
| `onError?(id, error)`           | une source a échoué (réponse `502`, au texte fixe) : l'erreur entière, pour le journal                                                | —       |
| `readySegments`                 | segments vidéo exigés avant le premier manifeste (chaque langue : 1)                                                                  | `2`     |
| `readyMs`                       | attente au plus du premier manifeste, puis `504`                                                                                      | `20000` |
| `pollMs`                        | relecture des listes pendant l'attente                                                                                                | `250`   |
| `keep`                          | sources gardées (directs et variantes) ; au-delà, la moins demandée est oubliée                                                       | `32`    |

| Méthode                             | À savoir                                                                                                                                                                                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `respond(id, file, query?, range?)` | `file` : `index.m3u8` (le manifeste d'entrée, quel que soit son nom), une autre liste ou un segment, par son nom (`[\w-][\w.-]*`, types `m3u8`, `ts`, `m4s`, `mp4`, `aac`, `vtt`). `query` : `paff`, `entry` (`"1"`), `at`, `viewer` (64 au plus, `[\w-]` ; sinon ignoré) |
| `handle(request)`                   | → `Promise<Response \| null>` : répond si le chemin finit par `/{id}/{fichier}` (nom valide), sinon `null`                                                                                                                                                                |
| `forget(id?)`                       | oublie un direct et sa variante (encodeur relancé : il renumérote depuis 0), ou tous                                                                                                                                                                                      |

- **Les listes** : chaque URI (segments, listes, `URI="…"`) est réduite à son nom, suivie de
  `?paff=` et `viewer=` si le lecteur les a donnés : l'application sait ainsi qui est encore là. Le relais ne sert rien hors du dossier ; une clé (`#EXT-X-KEY`, URL absolue, `skd://`, `data:`) reste intacte.
- **Une liste absente** d'un direct connu (l'encodeur repart) : `503` et `Retry-After: 1` — hls.js
  abandonne sur un 4xx. Un segment absent : `404`.
- **Un segment de son AAC seul** part toujours d'une trame entière : le premier d'un lancement peut
  s'ouvrir au milieu d'une trame, et hls.js le refuserait.
- **Le premier manifeste** attend que la vidéo ait `readySegments` segments et chaque langue
  un ; les listes et segments suivants répondent sans attendre.
- **La variante** : PAFF lu une fois, sur le premier segment vidéo — TS, ou fMP4 avec l'`init`
  de son `#EXT-X-MAP` (`liveFieldCoded(segment, init?)`) ; capacité `none` ou absente et
  `reencode` fourni → la variante, demandée une fois (redemandée tant qu'elle rend `null`).
- **`merged`** (fMP4 PAFF) : la copie servie réassemblée (`mergePaffSegment`), les 8 derniers
  segments gardés par direct ; le son et l'`init.mp4` passent tels quels.
- **Les dates** (fMP4, images entières) : l'image clé de tête remise à sa place
  (`repairFirstDate`), sur une copie.
- **L'arrivée** (`entry=1&at=<ms>`, segment TS ; `liveEntrySegment(bytes, atMs?)`) : intacte,
  sans copie, si l'on entre par l'IDR de tête ; sinon réparée, sur une copie, à l'image clé que
  le flux signale (`random_access_indicator`, à défaut une IDR) juste avant `at`, la première
  sans `at`. **Une seule** image clé est réparée : le lecteur doit partir d'elle. `createPlayer`
  le fait (`startOnSegmentBoundary` de hls.js, réglable par `hlsConfig`) ; un autre lecteur MSE
  place sa lecture au début du tampon.

| Réponse                               | Statut, en-têtes                                                  |
| ------------------------------------- | ----------------------------------------------------------------- |
| liste                                 | `200`, `application/vnd.apple.mpegurl`, `cache-control: no-cache` |
| segment                               | `200`, son type (`video/mp2t`, `video/iso.segment`…), `no-store`  |
| direct pas prêt au bout de `readyMs`  | `504`, JSON `{ error }`                                           |
| nom refusé, direct ou fichier inconnu | `404`, JSON `{ error }`                                           |
| `open` ou `read` qui lève             | `502`, JSON `{ error }`                                           |

### Plages — `Range` (assistant et relais)

La pile média d'Apple (Safari, iPhone) demande ses segments par plages (`Range: bytes=0-1`
d'abord). `respond(…, range)` et `handle(request)` les honorent : toute réponse d'octets annonce
`accept-ranges: bytes` ; une plage → `206` et `content-range` ; hors du corps → `416`
(`content-range: bytes */taille`) ; plusieurs plages, autre unité ou syntaxe invalide → la
réponse entière (RFC 9110 §14.2). Une liste n'est jamais découpée. Un contrôleur Nodefony passe
`@Headers("range")` à `respond`.

`openTsVod(source, options?)` → `Promise<ITsVod>` = `{ source, segments, psi, videoPid,
fieldCoded }` : lit le début du fichier (PAT/PMT, PID vidéo, PAFF par `hasFieldPictures` —
`fieldCoded` `null` : pas su) et découpe ; lève si ni PAT ni PMT. `readTsVodSegment(vod, n)` →
les octets du segment en paquets de 188 (M2TS converti), sans PAT/PMT ; `tsVodSegment(vod, n, raw,
entry)` ⚠ réécrit `raw` et rend PAT/PMT + paquets, entrée réparée si `entry` (ms) n'est pas
`null`. Les deux lèvent `RangeError` pour un segment inconnu.

## `@nodefony/media/testing` — signaux de référence (isomorphe)

Pour tester une chaîne de son SANS fichier audio : des signaux reproductibles et deux mesures. Purs,
sous Node comme dans un `OfflineAudioContext`.

| Export                                            | Rend                                                                                    |
| ------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `sine(hz, dbfs, seconds, sampleRate)`             | un sinus de crête `dbfs` (`Float32Array`)                                               |
| `noise(amplitude, seconds, sampleRate, seed = 1)` | un bruit blanc DÉTERMINISTE d'amplitude linéaire : même graine, mêmes échantillons      |
| `concat(...parts)`                                | les signaux bout à bout                                                                 |
| `maxStep(samples)`                                | le plus grand écart entre deux échantillons voisins — un clic, un saut de gain s'y voit |
| `maxDifference(a, b)`                             | le plus grand écart entre deux signaux, échantillon par échantillon                     |

Un fondu sans clic se prouve par `maxStep` du rendu : pas plus grand que la pente du signal seul
(un sinus de fréquence `f` à `a` de crête : `2π·f·a / sampleRate`).

## `@nodefony/media/web` — le navigateur (Web Audio)

### Service, session et moteur

| Fabrique                                   | Rend            | À savoir                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------ | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `composeMedia(kernel \| null, options?)`   | `MediaService`  | **le point d'entrée** : un service par kernel (rappelé, rend le même) ; `.audio` (`IPlayerAudio`), `.meters` (`IMeterFeed`), `.subscribe(event, handler)`, `.announceTrack(programId, tracks, id)`                                                                                                                                                                                                                                                 |
| `createAudioSession(bus, options?)`        | `IAudioSession` | `unlock()` (dans un geste, ne lève jamais, rend l'état), `suspend()`, `close()` (définitif), `state`, `latency`, `context` (`null` avant le premier `unlock()`), `wanted` (vrai une fois en marche, faux après `suspend()` ou `close()` : distingue une veille demandée d'un arrêt subi)                                                                                                                                                           |
| `createAudioEngine(bus, options?)`         | `IAudioEngine`  | `session`, `attach(element, { kind, transport }, into)`, `refusal(element, { kind, transport })`, `detach()`, `release()`, `close()`, `attached`, `graph` (`null` avant `unlock()`), `speakers`, `attachSource(id, spec)`, `detachSource(id)`, `createBus(id, label?)`, `connect(from, to, options?)`, `disconnect(from, to)`                                                                                                                      |
| `createAudioGraph(ctx, options?)`          | `IAudioGraph`   | `attachSource`, `detachSource`, `createBus`, `removeBus`, `connect`, `disconnect`, `connected`, `isolate(id)`, `patchSpeakers(map)` (brassage de sortie : un `ChannelSplitter` et un `ChannelMerger` devant la destination, aucun nœud à l'identité ; `checkPatch` le vérifie), `wires` (les câbles posés), `follow(suiveur)` (prévenu quand un câble change, pour y mettre un retard) ; refuse doublon, inconnu, cycle (`MediaGraphError.reason`) |
| `rampTo(ctx, param, target, tau?, delay?)` | —               | **le seul** moyen de changer un gain : jamais `.value =` ; `tau` vaut `RAMP_TAU_S` (10 ms) par défaut                                                                                                                                                                                                                                                                                                                                              |
| `rampAt(param, target, at, tau?)`          | —               | `rampTo` à un instant `at` déjà lu (temps du contexte) : plusieurs paramètres menés ensemble lisent l'horloge une fois                                                                                                                                                                                                                                                                                                                             |

- `bus` (`IMediaBus`) est ce qui publie les événements : un `Service` Nodefony, ou tout objet à
  `fire` / `on` / `off`. `composeMedia` le fournit ; ne construis session et moteur à la main que
  pour un test ou un routage sans lecteur.
- Options (`IMediaServiceOptions`) : `profile` (profil de mesure, défaut `FULL_PROFILE`), et celles
  de la session — `createContext` (fabrique du contexte, pour un test ou un `latencyHint`
  différent ; défaut `new AudioContext({ latencyHint: "playback" })`), `resumeTimeoutMs` (borne de
  `resume()`, défaut 1500 ms).
- `SessionState` = `suspended` · `running` · `interrupted` · `closed`. Après un `unlock()` sans
  geste (rejet ou délai) : `suspended`. `interrupted` est RELAYÉ du navigateur, jamais déduit.
  `deriveSessionState(native)` fait cette correspondance.
- `engine.release()` débranche l'élément ET **suspend** le contexte (l'élément va disparaître) ;
  `engine.detach()` rend l'élément au son direct, contexte en marche. `composeMedia` ferme le
  contexte quand le kernel se termine (`onTerminate`).
- Une source (`SourceSpec`) est exactement l'une de : `{ element, transport }`, `{ stream }`,
  `{ track }`, `{ node }`, **toujours avec `kind`** (et `label`, `layout` facultatifs — `layout:
"mono"` somme vraiment en mono un micro que le navigateur ouvre en stéréo).
- `connect(from, to, { gainDb?, fixed? })` rend une `IConnection` (`gain(db)` en rampe) ; il est
  idempotent. Une source `broadcast` n'a que des câbles directs : `gainDb` y est refusé, et son
  câble se branche et se débranche d'un coup (pas de rampe : prévoir le fondu en aval).
- Passer en mono par `channelCount = 1` bascule d'un coup (un clic) : la tranche le fait par une
  rampe sur les côtés (`mono(on)`, `½(G + D)` sur les deux canaux).
- `IBus` : `fader(db)`, `mute(on)`, `faderDb`, `muted`, `input`, `output`, `postFader`,
  `channels`, `setChannels(n)` (au-delà de 2 : « discrete », sans mixage implicite), `dip(holdS)`
  (creux de niveau programmé : vers zéro, retour après `holdS`), `twin` / `openTwin()` /
  `closeTwin()` (`IBusTwin` : une seconde somme stéréo qui suit le fader et le mute du bus, mais
  ni ses creux ni ses canaux ; `postFader` comme le bus).

### Lecteur

`createPlayerAudio(bus, options?)` → `IPlayerAudio` — ce que `MediaService.audio` porte :

| Membre                                                                        | À savoir                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `engine`, `active`, `settings`                                                | le moteur ; un élément traverse-t-il la tranche ; les réglages retenus                                                                                                                                                                                          |
| `attach(element, transport, sound?)`                                          | `sound` : le son de l'élément décodé à côté (`openLiveAudio` en `mute: false`, par `hlsAudioRelay`), à passer sous WebKit pour du MSE ; l'élément est tu, son volume et son muet suivis. Branche en `kind: "music"` ; lève `MediaRouteError` (voir « Erreurs ») |
| `detach()`, `release()`, `close()`                                            | rendre le son direct ; l'élément disparaît (suspend) ; fermer (définitif) — les deux derniers sont des promesses                                                                                                                                                |
| `apply(settings)`                                                             | `IStripSettings` : `{ dialogue, night, lowCut, mono, normalize, gainDb }`, retenus même sans élément                                                                                                                                                            |
| `openMeters({ levelFft, spectrumFft, resolution })`, `closeMeters()`, `bands` | pose ou retire vumètre et spectre — `media.meters` le fait pour toi                                                                                                                                                                                             |
| `levels(out)`, `spectrum(out)`                                                | remplissent `out` (`IStereoLevel`, `Float32Array`) ; rendent `false` s'il n'y a rien à mesurer                                                                                                                                                                  |
| `watchLoudness(on)`, `loudnessStatus`, `loudness`, `newProgram()`             | LUFS de l'ENTRÉE ; `off` · `loading` · `on` · `failed` ; `newProgram()` remet l'intégrée à zéro (changement de programme)                                                                                                                                       |
| `normalizationDb`, `reduction()`                                              | correction d'intensité en place ; réduction du compresseur à l'instant (dB ≤ 0)                                                                                                                                                                                 |

Réglages : `NEUTRAL_SETTINGS`, `sanitizeSettings(brut)` (relit un stockage : tout ce qui est douteux
retombe au neutre), `isNeutral(s)` (rien n'est demandé : le son peut rester hors de Web Audio),
`normalizerGain(reading, blocks, current, preset?)`, bornes `GAIN_MIN_DB` (−24) et `GAIN_MAX_DB`
(+6), préréglages `NIGHT_MODE`, `DIALOGUE`, `LOW_CUT`, `NORMALIZER`.

### Programmes et écoute de contrôle

| Fabrique                                        | Rend               | À savoir                                                                                                                                                                                                          |
| ----------------------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createProgramSelector(ctx, { fadeMs?, law? })` | `IProgramSelector` | `add(id, node, group?)` (le premier est choisi d'office), `select(id)`, `remove(id)`, `output`, `programs`, `selected`, `dispose()` ; fondu croisé de 40 ms                                                       |
| `createMonitor(ctx, programs?, options?)`       | `IMonitor`         | `output` (à brancher où l'on écoute), `selector`, `programs`, `latency`, `read(id, out)` (niveau de chaque programme, écouté ou non), `add({ id, label, node, group? })`, `remove(id)`, `dispose()` ; aucun micro |

`group` désigne des programmes qui partagent leur matière (les langues d'un même programme) : le
fondu entre eux est à amplitude constante, sinon à puissance constante (`law` force l'un ou
l'autre). `add` d'un identifiant pris et `select` d'un inconnu lèvent `MediaGraphError`
(`duplicate`, `unknown`). Un lecteur qui ne décode qu'UNE piste à la fois (hls.js, `audioTracks`)
n'a qu'un nœud : changer de langue y relance le lecteur, le sélecteur ne s'y applique pas.

### Console

`createConsole(graph, { strips?, spatial? })` → `IConsole` — `graph` est `engine.graph`, non nul
après `unlock()` :

- tranches : `addChannel(id, spec)` (une `SourceSpec`, envoyée au master), `removeChannel(id)`,
  `channel(id)` (ou `null`), `channels` ;
- bus : `master`, `addGroup(id, label?)`, `groups`, `addAux(id, label?)`, `removeAux(id)`, `auxes` ;
- écoute : `channel.solo(on)`, `setSoloMode("pfl" | "afl")`, `soloGroup(id, on)` (AFL d'un
  sous-groupe ou d'un auxiliaire), `audition(entrée | null)` (écouter avant de prendre), `setSoloRoute("speakers" | "separate")`, `soloBus`, `soloing`,
  `soloMode`, `soloRoute`, `soloedGroups`, `auditioning` (l'état de l'écoute),
  `monitor` ;
- sorties (ADR D25) : `addOutput(id, spec)` rend une `IConsoleOutput`, `removeOutput(id)` la
  démonte en entier, `outputs` les liste ;
  - `spec` : `{ source, destination, label?, format?, delayMs? }`. `destination:
{ kind: "stream" }` : un `MediaStream` qui copie un bus (`source` : `master`, un sous-groupe, un
    auxiliaire) ou porte un mix-minus (`source: { from, exclude }`) ; `format` `mono` (le
    défaut, RFC 7587) ou `stereo`. `destination: { kind: "context" }`, `source: "master"` : la
    sortie PROGRAMME, une seule — le chemin du master vers la sortie du contexte audio ; son
    format est celui du mode d'écoute ;
  - `IConsoleOutput` : `id`, `label`, `source`, `destination`, `format`, `channels`,
    `delayMs` et `delay(ms)` (0 à `OUTPUT_DELAY_MAX_MS`, 1 000 ms ; arrondi à l'échantillon ;
    aucun `DelayNode` à 0), `faderDb` et `fader(db)`, `muted` et `mute(on)` (en fondu),
    `output` (le point STABLE d'où dériver ce qui sort, après le retard : le même nœud malgré
    `delay` et `listen`, posé à la première lecture, rendu au retrait), `stream` (un `MediaStream` ;
    `null` pour le programme et hors temps réel), `meter` et `openMeter({ loudness?, weights?,
fftSize?, buffer? })` ;
  - sortie BINAURALE (`IBinauralOutputSpec`, D25 décision 2) : `{ source: "master" | "monitor",
destination: { kind: "stream" }, format: "binaural", decoder?, label?, delayMs? }` — le
    casque de la régie pendant que la salle reste en enceintes. En mode `speakers`, le master y
    est rendu par ses ENCEINTES VIRTUELLES (chaque canal à l'angle de son enceinte, filtres du
    `decoder` ; LFE omis ; un filtre stéréo par enceinte, posé UNE fois derrière le master :
    aucun nœud par tranche). Elle suit `listen` au fond du creux : en `stereo`, la stéréo telle
    quelle ; en `binaural`, ce que rend le décodeur du master. `source: "monitor"`
    (`MONITOR_SOURCE`) : l'écoute de la régie — le bus de solo (PFL, AFL, `audition`) remplace
    le master en fondu tant qu'un solo est actif, quel que soit `soloRoute`, sans filtre (au
    centre de la tête) ; `source: "master"` : le mix, toujours. Elle rend une `IBinauralOutput` :
    une `IConsoleOutput` plus le repli du LFE — `lfeDb`, `lfe(db)` et le témoin `lfeUnrendered`.
    Le LFE est OMIS par défaut (BS.775-4, annexe 4 ; Web Audio §4.5) ; `lfe(db)` (ou `lfeDb`
    dans la spec) replie le canal LFE de l'écoute dans les deux oreilles, en rampe : `db` est le
    gain du canal tel qu'il est sur le master (0 dB : au niveau des autres canaux ; +10 dB : le
    gain de bande qu'une chaîne d'écoute lui donne, BS.775-4 ; `-Infinity` : coupé). Un
    `GainNode` au plus, posé à la première ouverture. `lfeUnrendered` vaut vrai quand l'écoute a
    un LFE et que le repli est coupé : à afficher (« LFE non restitué »), à relire après `listen`
    et `lfe` (aucun événement). `decoder` absent : les filtres
    du mode casque en service, sinon `SpatialError` `option`. Deux canaux ; retard, fader,
    mute, mesure et `.stream` comme toute sortie en flux. Exige `spatial: consolePlacement` ;
  - `openMeter()` rend (promesse) une `IOutputMeter` : `read(out)`, `readPeak(out)` (sans
    allocation), `loudness` (un `ILoudnessTap`, ou `null` avec `loudness: false`), `remove()`.
    Elle mesure ce qui SORT : après le retard, le fader et le mute. Fermée, elle ne pose aucun
    nœud ;
  - changer un retard ne claque pas : une sortie en flux se tait le temps de vider l'ancienne
    ligne et de remplir la nouvelle ; le programme passe d'un câble à l'autre en fondu croisé ;
  - la sortie programme ne pose aucun nœud sans retard : son fader et son mute sont le niveau du
    câble du master vers les haut-parleurs. Un solo écouté sur les haut-parleurs la remplace le
    temps du solo ; sans sortie programme, le master sort tel quel ;
  - RETOUR sur la carte (`ICardOutputSpec`, D25 étape 3) : `{ source, destination: { kind:
"context", channels: [a, b] }, format?: "mono" | "stereo", delayMs?, label? }` — un bus
    (auxiliaire, sous-groupe, `master`) ou un mix-minus vers des canaux de la sortie du contexte,
    comptés depuis 0 : calé à l'échantillon sur le programme. Une sortie `binaural` et
    `createMixMinus(id, spec, { destination })` prennent la même destination. Un retour de source
    `master` est le programme sur SES canaux : un solo sur les haut-parleurs ne le remplace pas.
    Refus codés (`unsupported`) : canal absent de la carte (`destination.maxChannelCount`), tenu
    par l'écoute, tenu par un autre retour, nombre de canaux différent du format ; `listen(mode)`
    est refusé si le mode prend un canal qu'un retour tient. Coût : un nœud d'entrée par retour
    (deux en stéréo), une baie commune, rien par tranche ;
  - NAISSANCE : `faderDb?` et `muted?` d'une sortie en flux ou sur la carte. Réglés après
    l'ouverture, ils partent en rampe depuis 0 dB, et une sortie voulue muette s'entend ;
    ouverte `muted: true` puis `mute(false)`, elle entre en fondu, sans saut. Même chose pour un
    bus : `createBus(id, label?, { faderDb, muted })` ;
  - témoins : `output.aligned` (vrai : sortie `context`, une seule horloge ; faux : un flux, non
    calé) et `console.cardChannels` (par canal de la carte : `"monitor"`, l'identifiant d'un
    retour, ou `null` ; un tableau neuf à chaque lecture, à lire sur un geste) ;
  - `createMixMinus(id, { from, exclude }, { label?, format?, delayMs?, destination? })` : le mix-minus en
    flux, typé `IMixMinus` (rend aussi `spec`, `members` et `exclude(ids)`) ;
  - refus codés (`MediaGraphError`) : `unknown` (bus absent), `duplicate` (identifiant pris),
    `unsupported` (retard hors bornes, format d'un flux autre que mono ou stéréo, destination
    inconnue, seconde sortie programme ou programme d'une autre source que `master`, sonie
    refusée par le contexte, sortie binaurale d'une autre source que `master` ou `monitor` ou
    d'une console sans `spatial`) ;
- placement (D14), seulement avec `spatial: consolePlacement` (de `media/web/spatial`) ; sans lui,
  la console est la console stéréo, et `place`, `diffuse`, `listen` autre que `stereo` lèvent
  `MediaGraphError` `unsupported` :
  - `listen(mode, { decoder? })` (`ListeningMode`, `IListenOptions`), `listening` (une copie gelée) : creux du master et du bus de
    solo (`LISTEN_DIP_S`, 80 ms = 8 τ, −69,5 dB au fond, puis la remontée), étages refaits, master et sous-groupes aux N
    canaux du mode (`IBus.channels`), destination changée au fond du creux ; places gardées ; une
    diffusion que la disposition ne porte pas (sans paire avant) retombe sur la place.
    Vérifié AVANT tout changement : `SpatialError` `channels` si `destination.maxChannelCount` ne
    suffit pas (aucun repli silencieux), ou le code d'une disposition fausse ;
  - au casque (`binaural`, D22) : `decoder` (un `IBinauralFilters`, `KU100` par exemple) ; sans
    lui, le décodeur en service est repris ; aucun en service : `SpatialError` `option`, rien ne
    change. Master et sous-groupes portent alors les 18 canaux du bus casque, le décodeur est
    posé derrière le master (son entrée monte en rampe) ;
  - `masterOutput` : ce que les haut-parleurs reçoivent — le master, ou au casque la sortie du
    décodeur. Change à chaque `listen`, sans événement : vumètre et sonie posés dessus se
    reposent après chaque changement de mode ;
  - **retour multicanal** (D25) : `addOutput(id, { source, format: "5.1" | "7.1", destination: {
kind: "context", channels } })`, 6 ou 8 prises dans l'ordre de `SPEAKER_LAYOUTS`. Source `master`
    ou sous-groupe, format = celui de l'écoute en service, sinon `unsupported`. Tant qu'il est
    ouvert, `listen` vers un autre mode est refusé. `openMeter()` y ajoute `channels`
    (`IChannelLevels`, chargé à la demande) : crête et RMS par canal, `read(peak, rms)` ;
  - `patch(jacks | null, mode?)` : le **patch de sortie** de l'écoute, un par mode — `jacks[c]` est la
    prise du canal `c` (sens INVERSE de `speakerPatch`, sur lequel il l'emporte). 2, 6 ou 8 prises,
    partout sur la carte. Prise absente, double ou tenue : `unsupported`, rien ne change.
    `patchStandard` faux : afficher « ordre non standard, vérifiez le câblage » ;
  - `speakerPatch(map | null)` : le **brassage de sortie** (la baie de la régie) — `map[k]` est
    le canal de la console qui sort sur le canal `k` de la sortie. Il vaut en mode `speakers` dont
    la disposition a `map.length` canaux ; ailleurs, la sortie va droit. Retenu d'un mode à
    l'autre, posé au fond d'un creux (D5), et seulement s'il change ce qui est en service.
    Corrige un câblage aux canaux inversés (test des enceintes) sans toucher au système ; ce
    qui joue sur `ctx.destination` en direct (une sonde de test) n'y passe pas. Refus codé
    `MediaGraphError` `unsupported` si `map` n'est pas une permutation. Coût : aucun nœud sans brassage ; sinon un `ChannelSplitter` et un `ChannelMerger` ;
  - le mode est celui du **master** : un master envoyé aux haut-parleurs d'une salle en
    `binaural` y porte un rendu fait pour un casque. Un choix binaural par sortie (auxiliaire,
    solo) n'existe pas encore (chantier des sorties) ;
  - aux, bus de solo, sorties en flux et mix-minus restent stéréo ; le solo et une tranche non
    placée sortent sur `stereoPair` de la disposition ; mix-minus et sorties d'auxiliaire sont
    pris avant la place : ils ne dépendent pas du mode ;
  - les rendez-vous du creux (destination, canaux rendus, retour des sorties au bus) sont pris
    sur l'horloge AUDIO : un minuteur arrivé trop tôt se réarme (10 ms au moins) ; un contexte
    suspendu les fait attendre sa reprise (`statechange`), sans minuteur ; un mode plus récent,
    `dispose()` ou un contexte fermé les annulent, minuteurs compris ;
  - **enregistrement et sorties en flux** (du master ou d'un sous-groupe) : le mix TEL QU'IL
    SONNERAIT EN MODE STÉRÉO, quel que soit le mode — le rendu stéréo parallèle (chaque tranche
    par sa balance du mode stéréo, diffusions ignorées, jusqu'aux jumeaux des bus). Il n'existe
    que hors du mode stéréo et tant qu'une telle sortie (ou l'écoute AFL d'un sous-groupe, qui
    le prend aussi) est ouverte ; il ne subit pas le creux du changement de mode ; en stéréo,
    les sorties prennent les bus, sans un nœud de plus ;
  - hors ligne (`OfflineAudioContext`), aucun minuteur : un mode qui demande moins de canaux laisse
    les canaux en trop au master, muets ;
- `dispose()` retire tout ce que la console a posé, et rend à la destination ses canaux. (`IConsoleChannel`) : `gain(db)`, `lowCut(on)`, `mono(on)`, `eq(patch)`,
  `send(auxId, { db?, pre?, muted? })`, `pan(-1…+1)`, `mute(on)`, `afv(0…1)`, `replaceInput(entrée)`, `solo(on)`, `fader(db)`,
  `assign(busId, on)`, `duck(spec | null)`, `dialogue(on)` (le dialogue en avant : présence sur
  ½(G + D) d'une stéréo, sur C d'une multicanale), `place(patch)`, `diffuse(diffusion | null, matrix?)`,
  `headphones("virtual" | "downmix")` (une tranche multicanale au casque, D21 : enceintes
  virtuelles ou descente stéréo ; `MediaPolicyError` `channels` hors multicanal),
  `allows(traitement)`, `state` (dont `position`, `diffusion`), `locked`, `meterIn`, `meterOut` ;
  `id`, `label`, `kind`, `source`, `strip` (`null` sur une `broadcast` : rien n'y est inséré). Sur une source `broadcast` (`locked`), seuls `fader`, `mute`, `afv`, `solo`, `send` et `assign`
  passent ; le reste lève `MediaPolicyError`.
- `afv(gain, at?)` : le son qui suit l'image (D16) — le gain `afvGain(id)` du mélangeur, 0 … 1, en
  rampe (`at` : posée d'avance) ; `afvCurve(values, at, durationS)` : la courbe d'un AUTO ou d'un
  fondu au noir, posée d'avance (D18, F7). Un gain à lui entre le fader et le mute, branché hors du
  repos seulement ; le fader garde sa position ; l'écoute AFL et les envois pré-fader l'ignorent.

- `eq` : grave en plateau (repère `EQ_LOW_HZ`, 80 Hz), médium en cloche (100 Hz à 8 kHz), aigu en
  plateau (repère `EQ_HIGH_HZ`, 12 kHz), ±15 dB. Pour Web Audio, la fréquence d'un plateau est le
  MILIEU de sa pente : posé à 80 Hz, il n'y fait que +7,5 dB sur +15. Les filtres sont donc posés
  à `EQ_LOW_SHELF_HZ` (121 Hz) et `EQ_HIGH_SHELF_HZ` (8,9 kHz) — à faire de même dans un
  égaliseur à toi.
- `pan` est un `StereoPannerNode` : sur une source stéréo, le côté visé MONTE (jusqu'à +6 dB ;
  +5,5 dB à `0.7`).
- Aucun limiteur sur le chemin : un fader haut et le réglage `dialogue` peuvent écrêter.
- `place({ azimuth?, elevation?, distance? })` : le DERNIER étage, après le mute, dans TOUS les
  modes (D14, « 3b ») — PFL, AFL de tranche, envois et mix-minus ne le voient pas : une tranche
  placée y est au centre, en stéréo aussi. En `stereo` (et pour une `music` au casque) : un étage
  `sin(azimut)` plus la distance en gain, qui sonne comme `pan(sin(azimut))` (à l'arrondi près) ;
  la balance de la tranche n'y est pour rien (centrée une fois, à la première place, si elle
  était tournée ; cette première place part de l'azimut `asin(pan)`) ; voix au casque : l'encodeur ambisonique (16 gains), rendu par le décodeur du master ;
  enceintes : VBAP (une source déclarée `mono` est un
  point, une stéréo deux canaux à ±30°). Refusé à `broadcast` (`MediaPolicyError`, `placement`).
- `diffuse("front" | "matrix" | "all" | null, matrix?)` : une stéréo `music` sur les enceintes
  (`upmix`, refusé à `voice` et `broadcast` ; `unsupported` sur une source mono) ; `null` revient
  à la place. Les réglages de `matrix` sont vérifiés à l'appel, quel que soit le mode
  (`SpatialError` `option`).
- `pan(v)` sur une tranche placée ≡ `place({ azimuth: asin(v) })` (arc avant), dans tous les
  modes ; `state.pan` y vaut `sin(azimut)`, l'arrière replié. L'arrière ne se restaure donc pas
  par `pan(state.pan)` : par `place(state.position)`. Une tranche non placée : sa balance, comme
  avant.

`duck({ by, depthDb, attackMs?, releaseMs?, holdMs?, curve? })` est une **promesse** (elle attend
le worklet de détection) ; les contrôles sont faits avant, et lèvent tout de suite :
`MediaPolicyError` hors `music`, `MediaGraphError` `unknown` (voix inconnue) ou `unsupported`
(tranche qui n'est pas `voice`, profondeur non positive, liste vide).

Tranche seule : `createChannelStrip(ctx, kind, options?)` ; logique de solo : `soloFeeds`,
`monitorSource`.

### Diffuser ou enregistrer ailleurs : `loadDelivery` (ADR `socle-et-kits.md`, § 3.5)

Un pilote de l'application ou d'un kit envoie le son et l'image où il veut. Il ouvre une liaison et la
ferme ; l'état, la reprise et l'ordre des fermetures sont à la lib.

```ts
import { loadDelivery, type IDeliveryDriver } from "@nodefony/media/web";

const driver: IDeliveryDriver<{ sent: number }> = {
  label: "Enregistreur distant",
  async open(feed, host) {
    // Lever ici : l'ouverture a échoué. host.signal : on n'en veut plus.
    const link = await connect(url, feed.audio, feed.video, host.signal);
    link.onclose = () => host.lost(new Error("coupé")); // la lib ferme, attend, rouvre
    return {
      replace: (next) => link.swap(next), // facultatif : changer d'image sans couper
      stats: () => ({ sent: link.bytes }), // facultatif
      close: () => link.finish(), // attendue avant toute réouverture
    };
  },
};

const out = desk.addOutput("air", {
  source: "master",
  destination: { kind: "stream" },
  label: "Antenne",
  format: "stereo",
});
const { openDelivery } = await loadDelivery(); // un morceau à part
const live = openDelivery(
  driver,
  { audio: out.stream?.getAudioTracks()[0] ?? null, video: imageTrack },
  { onChange: (state) => show(state, live.failure) },
);
// opening → live ; coupé : waiting → opening → live ; retry() réessaie tout de suite
await live.close();
```

- `retry: (attempt, cause) => ms | null` décide de la reprise ; `null` : `failed`. Un refus définitif
  (clé fausse) se reconnaît à `cause`.
- Une piste finie (`ended`) donne `failed` : appeler `replace` avec une piste neuve.
- Ne jamais arrêter les pistes dans `close` : elles servent ailleurs.

### Un traitement à soi : les inserts (ADR `socle-et-kits.md`, § 3.2)

`console.inserts(id)` rend les inserts d'une tranche, d'un sous-groupe, d'un auxiliaire ou du
`"master"`. Sur une tranche, le traitement est avant la balance et le fader ; sur un bus, **après le
fader**.

```ts
import type { IInsertDriver } from "@nodefony/media/web";

const limiter: IInsertDriver<{ threshold: number }> = {
  label: "Limiteur",
  defaults: { threshold: -3 },
  // prepare: (ctx) => ctx.audioWorklet.addModule(url), // si c'est un AudioWorklet
  clamp: (s) => ({ threshold: Math.min(0, Math.max(-40, s.threshold)) }),
  open: ({ context }, s) => {
    const node = new DynamicsCompressorNode(context, {
      ratio: 20,
      knee: 0,
      ...s,
    });
    return {
      input: node,
      output: node,
      latencyS: 0.006, // celui de ce nœud : les autres chemins l'attendront
      tune: ({ threshold }) =>
        node.threshold.setTargetAtTime(threshold, context.currentTime, 0.01),
      close: () => node.disconnect(),
    };
  },
};

const slot = await desk.inserts("voix").add("limiteur", limiter);
slot.tune({ threshold: -6 });
slot.enable(false); // contourné en fondu, puis débranché
desk.inserts("voix").remove("limiteur");
```

- **La liste** : `list` (chaque insert : `id`, `label`, `settings`, `state`, `failure`, `latencyS`,
  `reductionDb`, `enable(on)`), `latencyS` (la somme), `add(id, driver, { settings, at, on })`, `move(id, at)`,
  `remove(id)`, `onChange(fn)`.
- **`state`** : `on`, `off`, ou `failed` — tombé ou refusé à cette place ; le son direct passe, et
  `enable(true)` réessaie. Un AudioWorklet dit sa chute par `onFail` (`processorerror`).
- **`close` d'un AudioWorklet** : le débrancher ne l'arrête pas. Lui poster « stop », après quoi son
  `process` rend `false` ; jamais `false` avant (`references/pieges.md`, « Un AudioWorklet »).
- **`open` est rappelé** quand l'écoute change de format (`channels`, `bed`). Sur un lit
  `"ambisonic"`, un traitement doit agir pareil sur tous les canaux, sinon les directions bougent.
- **Refus** : source `broadcast` (`MediaPolicyError`) ; point inconnu, nom déjà pris, fabrique de
  tranches qui ne les porte pas (`MediaGraphError` : `unknown`, `duplicate`, `unsupported`) ; plus
  de 100 ms de retard sur un chemin (`delay`).

#### Un insert qui retarde : qui attend qui

Rien à faire : quand un insert annonce un `latencyS`, tous les chemins qui se rejoignent (master,
sous-groupe, auxiliaire, N-1, solo) y arrivent ensemble, à l'échantillon. Contourner un insert ne
change pas son retard. Un changement s'installe en glissant, en 1 à 2 secondes, sans clic.

```ts
desk.delays.setLive("micro", true); // je m'écoute en parlant : jamais d'attente
desk.delays.returnOf("retour-reverb", "reverb"); // cette tranche ramène cet auxiliaire
desk.delays.at("master"); // le retard du son à cette sortie, en s : à donner à l'image
desk.delays.enable(false); // plus personne n'attend
```

- **`IInsertDelays`** : `on`, `enable(on)`, `live`, `setLive(id, on)`, `returnOf(id, auxId | null)`,
  `at(id)`, `onChange(fn)`.
- **`at(id)`** : une tranche, un bus, `"master"` ou une sortie (son `delayMs` compris) ; il donne
  l'arrivée, pas le glissement en cours. 0 pour un point inconnu.
- **L'image** : un enregistrement prend `soundDelayS: () => desk.delays.at("rec-mp4")`
  (`createMp4Capture`), relu à chaque image. Ne pas l'ajouter si la source date déjà ses images avec
  ce retard. L'écran d'antenne (`createMixer`) et ses sorties n'attendent PAS : le son y suit l'image
  de `at("master")`, 5 ms avec le limiteur livré, 100 ms au plus (`delay`). Au-delà d'une image
  (40 ms à 25 images/s), préférer un insert moins long.
- **`setLive`** : la tranche n'attend personne et personne ne l'attend. Dans un sous-groupe mêlé, elle
  attend avec lui : l'envoyer droit au master.
- **`returnOf`** : la console ne voit pas le branchement d'un retour d'effet ; sans cette ligne, le
  direct ne l'attend pas.

#### Deux inserts prêts : compresseur et limiteur

```ts
import { loadDynamics } from "@nodefony/media/web";

const { COMPRESSOR, LIMITER } = await loadDynamics(); // un morceau à part, chargé une fois
const comp = await desk.inserts("voix").add("comp", COMPRESSOR, {
  settings: { thresholdDb: -24, ratio: 4 },
});
await desk.inserts("master").add("lim", LIMITER); // −1 dBTP
comp.reductionDb; // la réduction en ce moment, en dB (≤ 0) : à lire à chaque image
```

- **Compresseur** (`ICompressorSettings`) : `thresholdDb` −20, `ratio` 3, `kneeDb` 6 (le coude
  commence AU seuil, il est au-dessus), `attackMs` 10, `releaseMs` 150 (63 % du chemin),
  `gainDb` 0. Aucun retard. Il mesure la crête, tenue 12,5 ms. Le gain de sortie se règle à la
  main, jamais tout seul.
- **Limiteur** (`ILimiterSettings`) : `ceilingDbtp` −1 (EBU R 128-2023, recommandation m, en
  production ; un diffuseur peut demander moins), `releaseMs` 100. Retard fixe, annoncé par
  `latencyS` : 249 échantillons à 48 kHz, 5,2 ms. La crête vraie est celle de l'UIT-R BS.1770-4,
  annexe 2 : suréchantillonnée 4 fois. Cette mesure peut lire jusqu'à 0,55 dB trop bas pour un son
  à 0,45 fois la fréquence d'échantillonnage (même annexe, appendice 1).
- **Bornes** : `COMPRESSOR_RANGES`, `LIMITER_RANGES`, dans le même morceau ; hors bornes, la valeur
  y est ramenée. `compressorReduction(niveau, réglages)` donne la courbe à dessiner.
- **Un seul gain pour tous les canaux** : ni l'image stéréo, ni une scène 5.1, ni les directions au
  casque ne bougent. Au casque, le canal W seul commande le compresseur.
- **Rien à réduire** : les échantillons sortent identiques, au retard près pour le limiteur.
- **Le plafond vaut à la SORTIE de l'insert.** Après lui, un fader ou des tranches qui
  s'additionnent peuvent le repasser : pour borner ce qui sort, le poser en dernier sur le master.
  Au casque, le master porte un champ que le décodeur binaural transforme ensuite : le plafond n'y
  borne pas ce qu'entendent les oreilles.
- **Pas `DynamicsCompressorNode`** (Web Audio API §1.19) : deux canaux au plus, un gain de
  rattrapage ajouté d'office, 6 ms de pré-retard, un coude laissé au navigateur.

### La tranche multicanale — 5.1, 7.1 (ADR D21)

```ts
// Un fichier 5.1 : le conteneur NOMME la disposition quand l'ordre des canaux est établi.
desk.addChannel("film", {
  node: piste.node,
  kind: "music",
  label: "Film",
  layout: "5.1",
});
desk.channel("film")?.place({ azimuth: 90 }); // toute la scène tourne de 90° (le LFE ne tourne pas)
desk.channel("film")?.dialogue(true); // présence sur C, les autres canaux baissés
desk.channel("film")?.headphones("downmix"); // au casque : la descente stéréo plutôt que les enceintes virtuelles
```

- **La disposition se DÉCLARE** (`layout: "5.1" | "7.1"` dans la `SourceSpec`), jamais devinée du
  nombre de canaux. Les canaux sont dans l'ordre de la lib (`SPEAKER_LAYOUTS`, D14) : 5.1 = L, R,
  C, LFE, SL, SR ; 7.1 = L, R, C, LFE, BL, BR, SL, SR. `openContainerSource` nomme une piste
  dont l'ordre est établi ; un ordre inconnu reste un NOMBRE de canaux, et passe par la descente.
- **Qui peut être multicanal** : `music` et `broadcast` (la mire). Une `voice` nommée est
  refusée (`MediaPolicyError` `channels`) : une voix est un point.
- **La tranche à N canaux** : entrée, coupe-bas, intensité, égaliseur, pré-fader, fader, mute, son
  qui suit l'image, envois et dialogue — chaque nœud à N canaux `explicit` `discrete`, mêmes
  rampes et mêmes bornes que la stéréo. Les écoutes PFL / AFL et les envois passent par la
  descente stéréo. Un vumètre par canal (`meterChannels`).
- **Refusés à N canaux** (`MediaPolicyError` `channels`, un refus codé) : la balance et le mono
  (des formules de paire ; `StereoPannerNode` borné à 2 canaux), la nuit (`DynamicsCompressorNode`
  aussi ; un compresseur LIÉ sur N canaux demande un `AudioWorklet`, chantier à part), la
  diffusion, et le dialogue d'une disposition sans C. **`allows(traitement)` le dit avant** :
  l'interface grise le bouton au lieu d'attraper l'erreur.
- **Ce que devient la source selon l'écoute** :

  | Écoute                       | Sans `place`                                                                                                                                                                                    | Avec `place({ azimuth })`                                                                                       |
  | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
  | enceintes, MÊME disposition  | l'identité : aucun nœud                                                                                                                                                                         | la scène tourne : chaque canal principal à l'angle de son enceinte + la rotation, en VBAP à puissance constante |
  | enceintes, autre disposition | une matrice fixe (VBAP, LFE au LFE)                                                                                                                                                             | idem                                                                                                            |
  | stéréo                       | la descente ITU-R BS.775 (`downmixMatrix`)                                                                                                                                                      | sans effet                                                                                                      |
  | casque (`binaural`)          | `headphones("virtual")` (défaut) : chaque canal principal encodé à l'angle de son enceinte dans le bus ambisonique, rendu par le décodeur du master (D22), LFE omis ; `"downmix"` : la descente | la rotation tourne les enceintes virtuelles ; sans effet en descente                                            |

- **La rotation** ne prend que l'azimut (ni hauteur ni distance) ; elle glisse comme une voix
  (D14 : puissance constante pendant le trajet — des rampes gain par gain perdraient 0,4 dB sur un
  pas de 15°). Le LFE ne tourne jamais.
- **Ne jamais laisser le navigateur convertir** : au-delà du 5.1, `channelInterpretation`
  `"speakers"` retombe sur `"discrete"` (la spécification ne définit rien d'autre) ; la lib pose
  ses propres matrices, en `discrete`.
- **`broadcast` multicanal** (la mire, BLITS, la séquence UER) : câbles directs, fader et mute
  seulement, comme toute `broadcast`.
- Preuves : `tests/clientMediaSpatialConsole.test.ts`
  (hors ligne : 5.1 sur 5.1 à 0 dB, 5.1 ↔ 7.1 à puissance constante, coefficients de la descente,
  aucun saut aux changements de mode, rotation de 0° et 360°) ; banc `clientMediaMultichannelChrome`.

### Points de mesure (taps)

Un point de mesure est une dérivation : `remove()` le retire sans changer un échantillon.

| Fabrique                                                 | Mesure                                                                                                                                                                              |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createLevelTap(ctx, from, fftSize?, buffer?)`           | crête et RMS par canal (`AnalyserNode`) : `read(out)`, `readPeak(out)` ; fenêtre de 2048 par défaut                                                                                 |
| `await createPeakBank(ctx, every?)`                      | toutes les crêtes en UN `AudioWorkletNode` : `attach(node)` → `readPeak(out)` ; **lève** sans worklet                                                                               |
| `createSpectrumTap(ctx, from, { resolution, fftSize })`  | spectre par bandes, sur la somme mono (une opposition de phase s'y annule) : `layout`, `read(out)`                                                                                  |
| `await createLoudnessTap(ctx, from, weights?)`           | LUFS momentané, court terme, intégré : `reading`, `onReading`, `reset()` ; **lève** sans worklet ; `weights` : un poids par canal (`loudnessWeights`), sinon deux canaux de poids 1 |
| `await createVoiceActivityTap(ctx, from, options?)`      | parole présente ou non : `speaking`, `onChange(speaking, at)` ; **lève** sans worklet                                                                                               |
| `createRecorderTap(ctx, from, { mimeType?, channels? })` | `start(timesliceMs?)`, `await stop()` → `Blob` ; `recordingType()` → `{ mimeType, ext }` ou `null`                                                                                  |

Les worklets se chargent une fois par contexte (`loadLoudnessWorklet`, `loadVoiceActivityWorklet`),
depuis une adresse `blob:` : ils exigent un contexte sécurisé (HTTPS ou `localhost`) et une CSP qui
laisse passer ce module. `createRecorderTap` exige un `AudioContext` temps réel, PAS un contexte
sécurisé : ne cache pas l'enregistrement derrière `canChooseOutput()`. `recordingType()` essaie,
dans l'ordre, Opus en MP4 (`audio/mp4;codecs=opus`, `.m4a` — WebKit d'iOS relit en saccades le
WebM de `MediaRecorder`, pas ce MP4), MP4 au codec du navigateur, puis Opus en WebM.

### Périphériques

| `await listVideoDevices()` | les caméras, même forme : `{ devices, hidden, defaultLabel: "" }` ; `hidden` tant que la caméra n'est pas accordée ; un nom tu devient « Caméra n » |
| `device.groupId` | le même appareil physique (W3C Media Capture §9.3) : le micro d'une webcam, l'entrée et la sortie d'un casque ; absent si le navigateur le tait |
| `deviceOf(piste, devices)` | l'appareil RÉEL derrière une piste ouverte : son `deviceId` s'il est listé, sinon celui du même `groupId` (Chrome ouvre `"default"` quand on demande l'appareil par défaut) ; `null` : introuvable — montrer la piste elle-même |
| `watchDevices(onChange)` | `devicechange` (§9.5) : un casque, une webcam branchés ou retirés en direct ; rend de quoi cesser d'écouter |
| `exclusiveCapture()` | `true` sous WebKit (`navigator.vendor`, HTML §8.10.1.1) : UNE capture par type — ouvrir un 2ᵉ micro termine ou coupe le premier (WebKit bugs 179964, 235713, 180748). N'y ouvrir aucun candidat pendant qu'un micro sert |
| `inputQuality(piste)` | `{ sampleRate, channels, telephone, bluetooth }` lus sur la piste (`getSettings()`, §4.3.8) ; `telephone` : 16 kHz ou moins (profil mains libres d'un casque Bluetooth) ; `bluetooth` : le nom le dit (indice de Chrome, pas une norme) ; `null` quand le navigateur se tait |
| `cameraConstraints(id, size?, strict?)`, `await openCamera(id, size?)` | une caméra à la taille et à la cadence voulues AU PLUS (défaut 1280 × 720, 25 i/s ; bornes `max`), l'offre la plus proche si l'appareil n'a rien dessous (`OverconstrainedError`) ; les autres refus remontent |

#### Changer de micro ou de caméra en direct, écouter avant de prendre

La régie d'une webcam (ADR D16) : l'intervenant arrive avec son casque, ou un micro de prise de son
sérieux — on le change **sur la tranche, à l'antenne**, sans clic, sans rien perdre des réglages.

```ts
import {
  deviceOf,
  exclusiveCapture,
  inputConstraints,
  inputQuality,
  listAudioDevices,
  openCamera,
} from "@nodefony/media/web";
import { fromTrack } from "@nodefony/media/web/mixer";

const { devices } = await listAudioDevices("audioinput");
const live = deviceOf(micTrack, devices); // le micro en service (peut être « default »)
// Un candidat : ouvert pour son vumètre et sa qualité (JAMAIS sous Safari, ni un Bluetooth d'office).
if (!exclusiveCapture()) {
  const cand = await navigator.mediaDevices.getUserMedia(inputConstraints(id));
  const q = inputQuality(cand.getAudioTracks()[0]); // 48 kHz · mono ? mode téléphone ?
  desk.audition({ stream: cand }); // au bus de solo, comme un PFL : le programme ne l'entend pas
  // … « Prendre » :
  desk.audition(null);
  await desk.channel("cam").replaceInput({ stream: cand }); // fondu 30 ms, la tranche reste
  for (const t of oldStream.getTracks()) t.stop(); // APRÈS la promesse
}
// Une autre caméra : la nouvelle remplace l'ancienne, dont la dernière image tient jusque-là.
const [cam] = (await openCamera(camId)).getVideoTracks();
mixer.add("cam", fromTrack(cam));
oldCam.removeEventListener("ended", onEnded); // stop() ne déclenche pas « ended » (§4.3.1.2)…
oldCam.stop(); // … mais un écouteur oublié retient la piste
```

- **`channel.replaceInput({ stream | track | node })`** : fondu enchaîné de 30 ms à puissance
  constante (`INPUT_SWAP_S`), puis la nouvelle entrée est branchée en direct — **aucun nœud ne
  reste**. Fader, EQ, AFV, envois, mute, place : inchangés. Deux appels s'enchaînent. Refusé à un
  élément média et à un `broadcast` (la source y est sa propre sortie). Hors ligne, la promesse
  se résout tout de suite (les gains du fondu restent, à l'identité).
- **`desk.audition(entrée | null, { layout? })`** : l'entrée part sur le bus de solo, brute, mono
  par défaut (somme ½(G + D)), en rampe ; un autre appel la remplace, `null` l'arrête ;
  `desk.auditioning`. La régie bascule comme pour un PFL : en solo `speakers`, elle quitte le
  master le temps de l'écoute — pour écouter au casque sans priver la salle, solo `separate` et
  une sortie casque.
- **Coût** : rien d'ouvert hors du choix ; les vumètres des candidats prennent chacun un point de la
  banque commune (`createPeakBank`), pas d'analyseur ni de boucle à eux ; les courbes du fondu
  sont calculées une fois pour le module (le navigateur en fait sa copie, Web Audio API,
  `setValueCurveAtTime`).
- Preuves : `tests/clientMediaInputSwap.test.ts` (rendu réel : aucun saut, à mi-fondu −3 dB
  chacun, enchaînement, retrait en plein fondu, tranche intacte, écoute sur le solo seul, retour
  de la régie), `tests/clientMediaDevices.test.ts`.

| Fonction                                                       | À savoir                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `canChooseOutput()`, `canChooseSpeakers(ctx)`                  | la page peut-elle choisir une sortie (`setSinkId`, contexte sécurisé) ?                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `await listAudioDevices("audioinput" \| "audiooutput")`        | `{ devices: { id, label }[], hidden, defaultLabel }` ; sans permission micro, Chrome cache les APPAREILS eux-mêmes, pas que leurs noms (`hidden: true`) ; ses pseudo-appareils (`""`, `"default"`, `"communications"`) sont retirés ; un nom tu devient « Entrée n » / « Sortie n »                                                                                                                                                                                                                                                                                                                     |
| `await revealDevices()`                                        | **ouvre le micro un instant** pour que le navigateur montre ses appareils ; `false` si refusé — un casque Bluetooth bascule en mode appel dès que le micro s'ouvre                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `inputConstraints(deviceId, channels?)`                        | contraintes d'une entrée de console : appareil exact, aucun traitement du navigateur, mono par défaut                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `watchOutputs(ctx, { outputs?, wanted?, onChange?, holdMs? })` | surveille les sorties : `faults` (état lisible : `{ id, deviceId, reason }`, `id` = `CONTEXT_OUTPUT` pour la sortie du contexte), `onChange(faults)` quand la liste change, `check()` (à appeler après un changement d'appareil), `stop()`. Raisons : `device` (l'appareil choisi n'est plus dans la liste), `error`, `interrupted`, `stopped`, `channels` (la carte a moins de canaux que la destination). Une panne tient `OUTPUT_HOLD_MS` (500 ms) avant d'être dite. **Aucune sortie de secours** : rien n'est changé d'appareil ; le contexte n'est relancé que si le MÊME appareil choisi revient |
| `await setSpeakersDevice(ctx, deviceId)`                       | envoie la sortie du contexte vers un appareil ; `false` si le navigateur ne sait pas                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `await createDeviceOutput(ctx, id, deviceId)`                  | une sortie jouée sur un appareil (`input`, `stream`, `setDevice`, `dispose`) ; `DEFAULT_DEVICE` = `""`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

### Vumètres

| Fabrique                                                           | À savoir                                                                                                                                      |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `createMeterFeed(audio, profile)`                                  | la boucle du lecteur (`media.meters`) : `subscribe((frame, clipping) => …)`, `layout` (`null` tant que rien n'est ouvert), `stats`, `profile` |
| `createLevelFeed(ctx, { everyMs?, rms?, peaks? })`                 | la boucle d'une console, plusieurs points : `watch(node, listener)` rend de quoi retirer le point ; `size`, `engine`                          |
| `await createPeakLevelFeed(ctx, { everyMs? })`                     | la même, crête seule, sur la banque de crêtes — et, si le worklet manque, sur des analyseurs (`engine` dit lequel)                            |
| `createMeterPainter(canvas, { layout, theme, mini?, segmentPx? })` | `resize()`, `draw(frame)`, `clear()` ; rend `null` sans contexte 2D                                                                           |
| `readTheme(el)`                                                    | lit `--media-ok`, `--media-warn`, `--media-bad`, `--media-band`, `--media-text` (toutes facultatives)                                         |
| `paintLedMeter`, `litSegments`, `ledZone`, `LED_THEME`             | un vumètre à LED (crête seule) pour une tranche de console                                                                                    |

Les boucles ne tournent qu'avec un abonné et un onglet visible ; les tableaux d'une image
(`frame.peak`, `frame.rms`, `frame.peakHold`, `frame.bands`, `frame.bandHold`) sont **réutilisés**
d'une image à l'autre. Profils : `FULL_PROFILE` (tiers d'octave, chaque image), `LITE_PROFILE`
(octaves, 12 mesures par seconde), `CALM_PROFILE` (5 mesures par seconde).

### Erreurs

| Erreur             | Code                   | Valeurs                                                                                          |
| ------------------ | ---------------------- | ------------------------------------------------------------------------------------------------ |
| `MediaRouteError`  | `.reason`              | `native-hls`, `no-web-audio`, `not-ready`, `not-mse`, `not-cors`, `not-running`, `element-bound` |
| `MediaGraphError`  | `.reason`              | `duplicate`, `unknown`, `cycle`, `unsupported`, `delay`                                          |
| `MediaPolicyError` | `.kind` + `.treatment` | un traitement refusé à ce `kind`                                                                 |

Quand `MediaRouteError` sort (`routeRefusal(probe)` rend la même décision sans rien brancher) :

| `reason`        | Condition, dans l'ordre où elle est testée                                                                                                                                                                 |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `native-hls`    | `transport: "native"`                                                                                                                                                                                      |
| `no-web-audio`  | le navigateur n'a pas `AudioContext`                                                                                                                                                                       |
| `not-ready`     | l'élément n'a encore ni `currentSrc` ni `src`                                                                                                                                                              |
| `not-cors`      | `transport: "cors"` et `element.crossOrigin` nul                                                                                                                                                           |
| `not-mse`       | `transport: "mse"` et une source qui ne commence pas par `blob:`                                                                                                                                           |
| `not-running`   | pas de contexte, ou session hors `running` : `unlock()` dans un geste                                                                                                                                      |
| `element-bound` | le navigateur refuse la source : l'élément en a déjà une, dans un AUTRE contexte (`InvalidStateError` en `cause`). Constaté au branchement seulement : `refusal()` et `routeRefusal()` ne le prévoient pas |

Les messages sont en français ; **seuls les codes font contrat** (pour traduire, tester, journaliser).
