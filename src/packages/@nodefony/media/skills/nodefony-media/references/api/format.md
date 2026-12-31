# API — `@nodefony/media/format`

> isomorphe (des octets, 0 DOM, 0 Node). Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées. Les
> signatures sont relevées sur le source de la lib : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/`) et cette page se corrige.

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

- `IKeyframe` = `{ ms, offsetBytes }` : temps depuis le début de l'enregistrement, position en octets.
  L'index se donne **trié**, et c'est l'appelant qui le construit.
- `planSegments(index, size, targetMs, firstMs = targetMs)` → `ISegment[]` = `{ startByte, endByte, ms }`
  (octets du fichier, `endByte` exclu). Le premier segment commence à l'octet 0, les autres sur une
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
  rangs **dans le tampon** : retrancher `segment.startByte`.
- `psiOf(ts)` → PAT + PMT (2 × 188 octets) du PREMIER programme, ou `null`. Suppose chaque table
  dans un seul paquet. `videoPidOf(psi)` → le PID du H.264 (`stream_type` 0x1B), ou `null`.
- `prepareEntry(ts, videoPid, keys)` ⚠ → le rang de l'image clé retenue, ou `null` (tampon
  intact). `entrySegment(ts, videoPid, key)` ⚠ ne déplace aucun octet : ce qui précède l'entrée
  devient des paquets nuls, le premier PES audio est aligné sur une trame ADTS.
- `isCleanEntry(nals)` → `true` · `false` · `null` (les NAL s'arrêtent avant l'image clé
  suivante : donner plus d'octets). `planEntry(nals)` → `{ verdict, patches, drops, closed }` :
  `drops`, les tranches des images B de tête à retirer (elles passent au type de NAL 12, du remplissage, qu'un décodeur saute) ; `closed`, le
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

## Autres exports

Ce que les sections ci-dessus ne nomment pas : une ligne par export, la première phrase de sa
documentation. La signature est dans le `.d.ts` installé.

### `@nodefony/media/format`

| Export                   | Nature              | Ce que c'est                                                                                                                  |
| ------------------------ | ------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `fieldPresentationTimes` | fonction (interne)  | Instants d'affichage, recalés sur le compteur d'ordre des images.                                                             |
| `findEntry`              | fonction (interne)  | La première des images clés `keys` qui peut être rendue lisible, et les octets à changer pour cela (cf {@link prepareEntry}). |
| `IEntryFix`              | interface (interne) | Une image clé où entrer, et les octets à y changer.                                                                           |
| `isAdtsOnly`             | fonction (interne)  | Un segment de son AAC seul                                                                                                    |
| `isFieldPair`            | fonction (interne)  | Deux trames qui se suivent forment-elles UNE image ?                                                                          |
| `ISliceInfo`             | interface (interne) | Ce que l'en-tête de la première tranche d'un échantillon dit de lui.                                                          |
| `isoBoxes`               | fonction (interne)  | Les boîtes ISO BMFF (ISO/IEC 14496-12 §4.2) contenues entre `from` et `to`.                                                   |
| `ITsStream`              | interface           | Un flux déclaré par la PMT (ISO/IEC 13818-1 §2.4.4.8).                                                                        |
| `mapNalHeads`            | fonction (interne)  | Le flux élémentaire d'un PID réduit au DÉBUT de chaque NAL                                                                    |
| `payloadAt`              | fonction (interne)  | Où commence la charge utile du paquet `i`, champ d'adaptation passé                                                           |
| `pesTimes`               | fonction (interne)  | Les dates du PES qui s'ouvre dans le paquet `i` (§2.4.3.7)                                                                    |
| `pmtPidOf`               | fonction (interne)  | Le PID de la PMT du premier programme de la PAT qui s'ouvre au début du paquet `p` (§2.4.4.3)                                 |
| `ptsGap`                 | fonction (interne)  | `a − b` en unités de 90 kHz, tour de compteur compris                                                                         |
| `readSliceInfo`          | fonction (interne)  | En-tête de la première tranche d'un échantillon (ISO/IEC 14496-10 §7.3.3)                                                     |
| `streamsOf`              | fonction (interne)  | Les flux que la PMT de {@link psiOf} déclare (§2.4.4.8), dans son ordre.                                                      |
| `u16`                    | fonction (interne)  | Deux octets, poids fort d'abord.                                                                                              |
| `u8`                     | fonction (interne)  | L'octet `i`, 0 au-delà de la fin.                                                                                             |
| `ueBits`                 | fonction (interne)  | Le code ue(v) de `v`, bit à bit.                                                                                              |
