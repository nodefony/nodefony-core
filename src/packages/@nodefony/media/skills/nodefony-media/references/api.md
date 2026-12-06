# API — `nodefony/media`, `nodefony/media/format`, `nodefony/media/web`, `nodefony/media/web/video`

> Référence chargée à la demande depuis le `SKILL.md`. Les signatures sont relevées sur le source
> de la lib : en cas de doute, lire le `.d.ts` du paquet installé (`node_modules/nodefony/`)
> plutôt que cette page. Un nom absent d'ici n'est pas pour autant absent de la lib ; un nom
> présent ici et absent du `.d.ts` est une erreur de cette page.

## `nodefony/media` — le modèle (isomorphe, aucun DOM)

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
- `parseAudioRenditions(manifeste, adresseAbsolue)` → `{ name, lang, url, isDefault, autoselect }[]` ;
  un rendu sans `URI` (mêlé à la vidéo) est écarté. Fonction pure : aucun réseau.
- `meterFraction(db, plancher = METER_FLOOR_DBFS, sommet = 0)` → 0…1 ; `formatDb(-Infinity)` →
  `"coupé"`.

Événements (`IMediaEventMap`) : `onSessionState [state]`, `onSource [active]`,
`onLoudnessStatus [status]`, `onLoudness [reading, blocks]` (10 par seconde ; l'objet est
RÉUTILISÉ, ne pas le garder), `onNormalization [db]`, `onTrack [track]`. Les niveaux des vumètres
n'y passent pas : `media.meters.subscribe`.

## `nodefony/media/format` — les formats, au niveau des octets (isomorphe)

Des `Uint8Array` et des chaînes en entrée et en sortie : ni DOM, ni module Node, ni fichier. Rien
n'est décodé. ⚠ = **réécrit son tampon en place**.

| Module   | Exports                                                                                                                                                                                                                               | Sert à                                                                                                     |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `hls`    | `planSegments`, `vodPlaylist`, `entryKeys`, `masterPlaylist`, `countSegments`, `nextSequence`, `DESCRIBES_VIDEO`, `IKeyframe`, `ISegment`, `IAudioRenditionSpec`, `IVariantSpec`                                                      | ÉCRIRE des manifestes (RFC 8216) et choisir où entrer ; la LECTURE des rendus est dans `nodefony/media`    |
| `mpegts` | `psiOf`, `videoPidOf`, `pidOf`, `mapElementaryStream`, `elementaryStream`, `stripM2ts`, `prepareEntry` ⚠, `entrySegment` ⚠, `alignAdts` ⚠, `nullPacket` ⚠, `TS_PACKET` (188), `M2TS_PACKET` (192), `NULL_PID`, `IElementaryStreamMap` | MPEG-TS au niveau des paquets (ISO/IEC 13818-1) : tables, flux élémentaire, segment d'entrée               |
| `h264`   | `splitNals`, `readSps`, `readPps`, `readSliceMarking`, `isCleanEntry`, `planEntry`, `patchedBytes`, `NalBitReader`, `INal`, `ISps`, `IPps`, `ISliceMarking`, `IMmco`, `IEntryPlan`, `IBitPatch`                                       | lire des en-têtes H.264 (ISO/IEC 14496-10) ; juger et réparer un point d'entrée                            |
| `paff`   | `readPaffTrack`, `mergePaffSegment`, `paffMerge`, `IPaffTrack`                                                                                                                                                                        | fondre les deux trames d'une image PAFF en UN échantillon fMP4 (ISO/IEC 14496-12), en réécrivant le `trun` |

Signatures qui se devinent mal :

- `IKeyframe` = `{ ms, offset }` : temps depuis le début de l'enregistrement, position en octets.
  L'index se donne **trié**, et c'est l'appelant qui le construit.
- `planSegments(index, size, targetMs)` → `ISegment[]` = `{ start, end, ms }` (octets du fichier,
  `end` exclu). Le premier segment commence à l'octet 0, les autres sur une image clé.
- `vodPlaylist(segments, uri)` : `uri(n)` rend l'adresse du segment `n`. Version 3, `EXT-X-ENDLIST`.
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
  suivante : donner plus d'octets). `planEntry(nals)` → `{ verdict, patches }` ;
  `patchedBytes(patch)` → `[rang dans le NAL, octet][]`, ou `null` si la réécriture toucherait un
  octet d'échappement. Pour une ENTRÉE seulement, jamais en lecture continue.
- `readSps`, `readPps`, `readSliceMarking` **lèvent `RangeError`** sur un NAL tronqué ou une
  syntaxe hors périmètre (FMO) ; `readSliceMarking` rend `null` tant que le SPS ou le PPS manque.
- `readPaffTrack(init)` → `IPaffTrack`, ou `null` si rien n'est à fondre (pas de H.264, flux
  progressif). `mergePaffSegment(piste, segment)` → une **copie** réécrite, ou `null` : servir
  alors le segment tel quel. N'accepte que la forme du muxeur HLS/fMP4 de ffmpeg (un `moof` + son
  `mdat`, un `trun` vidéo). `paffMerge(init, segment)` fait les deux d'un coup.

## `nodefony/media/web/video` — le désentrelacement (WebGL)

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

## `nodefony/media/testing` — signaux de référence (isomorphe)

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

## `nodefony/media/web` — le navigateur (Web Audio)

### Service, session et moteur

| Fabrique                                   | Rend            | À savoir                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------ | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `composeMedia(kernel \| null, options?)`   | `MediaService`  | **le point d'entrée** : un service par kernel (rappelé, rend le même) ; `.audio` (`IPlayerAudio`), `.meters` (`IMeterFeed`), `.subscribe(event, handler)`, `.announceTrack(programId, tracks, id)`                                                                                                                            |
| `createAudioSession(bus, options?)`        | `IAudioSession` | `unlock()` (dans un geste, ne lève jamais, rend l'état), `suspend()`, `close()` (définitif), `state`, `latency`, `context` (`null` avant le premier `unlock()`)                                                                                                                                                               |
| `createAudioEngine(bus, options?)`         | `IAudioEngine`  | `session`, `attach(element, { kind, transport }, into)`, `refusal(element, { kind, transport })`, `detach()`, `release()`, `close()`, `attached`, `graph` (`null` avant `unlock()`), `speakers`, `attachSource(id, spec)`, `detachSource(id)`, `createBus(id, label?)`, `connect(from, to, options?)`, `disconnect(from, to)` |
| `createAudioGraph(ctx, options?)`          | `IAudioGraph`   | `attachSource`, `detachSource`, `createBus`, `removeBus`, `connect`, `disconnect`, `connected`, `isolate(id)`, `dump()` ; refuse doublon, inconnu, cycle (`MediaGraphError.fault`)                                                                                                                                            |
| `rampTo(ctx, param, target, tau?, delay?)` | —               | **le seul** moyen de changer un gain : jamais `.value =` ; `tau` vaut `RAMP_TAU_S` (10 ms) par défaut                                                                                                                                                                                                                         |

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
  idempotent. Une source `broadcast` n'a que des câbles directs : `gainDb` y est refusé.
- `IBus` : `fader(db)`, `mute(on)`, `faderDb`, `muted`, `input`, `output`, `postFader`.

### Lecteur

`createPlayerAudio(bus, options?)` → `IPlayerAudio` — ce que `MediaService.audio` porte :

| Membre                                                                        | À savoir                                                                                                                  |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `engine`, `active`, `settings`                                                | le moteur ; un élément traverse-t-il la tranche ; les réglages retenus                                                    |
| `attach(element, transport)`                                                  | branche en `kind: "music"` ; lève `MediaRouteError` (voir « Erreurs »)                                                    |
| `detach()`, `release()`, `close()`                                            | rendre le son direct ; l'élément disparaît (suspend) ; fermer (définitif) — les deux derniers sont des promesses          |
| `apply(settings)`                                                             | `IStripSettings` : `{ dialogue, night, lowCut, mono, normalize, gainDb }`, retenus même sans élément                      |
| `openMeters({ levelFft, spectrumFft, resolution })`, `closeMeters()`, `bands` | pose ou retire vumètre et spectre — `media.meters` le fait pour toi                                                       |
| `levels(out)`, `spectrum(out)`                                                | remplissent `out` (`IStereoLevel`, `Float32Array`) ; rendent `false` s'il n'y a rien à mesurer                            |
| `watchLoudness(on)`, `loudnessStatus`, `loudness`, `newProgram()`             | LUFS de l'ENTRÉE ; `off` · `loading` · `on` · `failed` ; `newProgram()` remet l'intégrée à zéro (changement de programme) |
| `normalizationDb`, `reduction()`                                              | correction d'intensité en place ; réduction du compresseur à l'instant (dB ≤ 0)                                           |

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

`createConsole(graph, { strips? })` → `IConsole` — `graph` est `engine.graph`, non nul après
`unlock()` :

- tranches : `addChannel(id, spec)` (une `SourceSpec`, envoyée au master), `removeChannel(id)`,
  `channel(id)` (ou `null`), `channels` ;
- bus : `master`, `addGroup(id, label?)`, `groups`, `addAux(id, label?)`, `removeAux(id)`, `auxes` ;
- écoute : `channel.solo(on)`, `setSoloMode("pfl" | "afl")`, `soloGroup(id, on)` (AFL d'un
  sous-groupe ou d'un auxiliaire), `setSoloRoute("speakers" | "separate")`, `soloBus`, `soloing`,
  `monitor` ;
- sorties : `addOutput(id, feed, { label?, layout? })` (un `IStreamOutput` qui copie `master`, un
  sous-groupe ou un auxiliaire — **mono par défaut**), `createMixMinus(id, { from, exclude },
options?)` (rend aussi `members` et `exclude(ids)`), `removeOutput(id)`, `outputs` ;
  `IStreamOutput.stream` est un `MediaStream`, ou `null` hors temps réel ;
- `dispose()` retire tout ce que la console a posé.

Une tranche (`IConsoleChannel`) : `gain(db)`, `lowCut(on)`, `mono(on)`, `eq(patch)`,
`send(auxId, { db?, pre?, muted? })`, `pan(-1…+1)`, `mute(on)`, `solo(on)`, `fader(db)`,
`assign(busId, on)`, `duck(spec | null)`, `allows(traitement)`, `state`, `locked`, `meterIn`,
`meterOut`. Sur une source `broadcast` (`locked`), seuls `fader`, `mute`, `solo`, `send` et `assign`
passent ; le reste lève `MediaPolicyError`.

`duck({ by, depthDb, attackMs?, releaseMs?, holdMs?, curve? })` est une **promesse** (elle attend
le worklet de détection) ; les contrôles sont faits avant, et lèvent tout de suite :
`MediaPolicyError` hors `music`, `MediaGraphError` `unknown` (voix inconnue) ou `unsupported`
(tranche qui n'est pas `voice`, profondeur non positive, liste vide).

Tranche seule : `createChannelStrip(ctx, kind, options?)` ; logique de solo : `soloFeeds`,
`monitorSource`.

### Points de mesure (taps)

Un point de mesure est une dérivation : `remove()` le retire sans changer un échantillon.

| Fabrique                                                 | Mesure                                                                                                |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `createLevelTap(ctx, from, fftSize?, buffer?)`           | crête et RMS par canal (`AnalyserNode`) : `read(out)`, `readPeak(out)` ; fenêtre de 2048 par défaut   |
| `await createPeakBank(ctx, every?)`                      | toutes les crêtes en UN `AudioWorkletNode` : `attach(node)` → `readPeak(out)` ; **lève** sans worklet |
| `createSpectrumTap(ctx, from, { resolution, fftSize })`  | spectre par bandes : `layout`, `read(out)`                                                            |
| `await createLoudnessTap(ctx, from)`                     | LUFS momentané, court terme, intégré : `reading`, `onReading`, `reset()` ; **lève** sans worklet      |
| `await createVoiceActivityTap(ctx, from, options?)`      | parole présente ou non : `speaking`, `onChange(speaking, at)` ; **lève** sans worklet                 |
| `createRecorderTap(ctx, from, { mimeType?, channels? })` | `start(timesliceMs?)`, `await stop()` → `Blob` ; `recordingType()` → `{ mimeType, ext }` ou `null`    |

Les worklets se chargent une fois par contexte (`loadLoudnessWorklet`, `loadVoiceActivityWorklet`),
depuis une adresse `blob:` : ils exigent un contexte sécurisé (HTTPS ou `localhost`) et une CSP qui
laisse passer ce module. `createRecorderTap` exige un `AudioContext` temps réel.

### Périphériques

| Fonction                                                | À savoir                                                                                               |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `canChooseOutput()`, `canChooseSpeakers(ctx)`           | la page peut-elle choisir une sortie (`setSinkId`, contexte sécurisé) ?                                |
| `await listAudioDevices("audioinput" \| "audiooutput")` | `{ devices: { id, label }[], hidden, defaultLabel }` ; libellés génériques sans permission             |
| `await revealDevices()`                                 | **ouvre le micro un instant** pour que le navigateur montre ses appareils ; `false` si refusé          |
| `inputConstraints(deviceId, channels?)`                 | contraintes d'une entrée de console : appareil exact, aucun traitement du navigateur, mono par défaut  |
| `await setSpeakersDevice(ctx, deviceId)`                | envoie la sortie du contexte vers un appareil ; `false` si le navigateur ne sait pas                   |
| `await createDeviceOutput(ctx, id, deviceId)`           | une sortie jouée sur un appareil (`input`, `stream`, `setDevice`, `dispose`) ; `DEFAULT_DEVICE` = `""` |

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
| `MediaGraphError`  | `.fault`               | `duplicate`, `unknown`, `cycle`, `unsupported`                                                   |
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
