# API — `nodefony/media` et `nodefony/media/web`

> Référence chargée à la demande depuis le `SKILL.md`. Les signatures sont relevées sur le source
> de la version installée : en cas de doute, lire le `.d.ts` du paquet (`node_modules/nodefony/`)
> plutôt que cette page.

## `nodefony/media` — le modèle (isomorphe, aucun DOM)

| Module          | Exports                                                                                                                                                                                                | Sert à                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `types`         | `SourceKind` (`voice` · `music` · `broadcast`), `ITrackDescriptor`, `IProgram`, `ILevel`, `ILatencyReport`, `IMixMinusSpec`                                                                            | le vocabulaire échangé entre serveur, boîtier et navigateur                      |
| `units`         | `dbToGain`, `gainToDb`, `powerToDb`, `clampDb`, `measureInto`, `peakOf`, `levelOf`, `meterFraction`, `formatDb`, `RAMP_TAU_S`, `METER_FLOOR_DBFS`, `CLIP_DBFS`, `ALIGNMENT_DBFS`, `PERMITTED_MAX_DBFS` | conversions et repères d'échelle (dBFS, alignement, écrêtage)                    |
| `faderLaw`      | `faderToDb`, `dbToFader`, `FADER_MAX_DB`, `FADER_UNITY`, `FADER_MARKS`                                                                                                                                 | la loi d'un fader de console (course ↔ dB)                                       |
| `policy`        | `POLICY`, `allows`, `assertAllowed`, `MediaPolicyError`                                                                                                                                                | quel traitement est permis à quel `kind`                                         |
| `ballistics`    | `settle`, `settleInto`, `holdInto`, `RETURN_DB_PER_S`, `PEAK_HOLD_MS`                                                                                                                                  | la balistique d'un vumètre (retour, maintien de crête)                           |
| `bands`         | `bandLayout`, `mapBins`, `binsToBands`, `foldToOctaves`, `BLACKMAN_MEAN_SQUARE`                                                                                                                        | regrouper une FFT en bandes de spectre                                           |
| `loudness`      | `loudnessKernel`, `LOUDNESS`, `TARGET_LUFS`                                                                                                                                                            | le calcul ITU-R BS.1770 (filtre K, portes), sans DOM                             |
| `voiceActivity` | `voiceActivityKernel`                                                                                                                                                                                  | le noyau de détection de parole                                                  |
| `tracks`        | `canonicalLang`, `trackRole`, `trackLabel`, `preferredTrack`, `toProgram`                                                                                                                              | nommer et choisir une piste son par sa langue et son rôle — jamais par son index |
| `programs`      | `listPrograms`, `findProgram`                                                                                                                                                                          | regrouper des pistes en programmes                                               |
| `hlsRenditions` | `parseAudioRenditions`                                                                                                                                                                                 | lire les rendus audio d'un manifeste HLS principal (`EXT-X-MEDIA:TYPE=AUDIO`)    |
| `sync`          | `crossLag`, `driftStep`                                                                                                                                                                                | mesurer un décalage entre deux signaux, corriger une dérive                      |
| `events`        | `fireMedia`, `listenMedia`, `IMediaEventMap`                                                                                                                                                           | les événements typés du service média                                            |

## `nodefony/media/web` — le navigateur (Web Audio)

### Session et moteur

| Fabrique                                   | Rend            | À savoir                                                                                       |
| ------------------------------------------ | --------------- | ---------------------------------------------------------------------------------------------- |
| `composeMedia(kernel \| null, options?)`   | `MediaService`  | **le point d'entrée** : un service par kernel ; `.audio` (lecteur), `.meters`, `.subscribe()`  |
| `createAudioSession(bus, options?)`        | `IAudioSession` | `unlock()` (dans un geste, ne lève jamais), `suspend()`, `close()`, `state`, `latency`         |
| `createAudioEngine(bus, options?)`         | `IAudioEngine`  | `attach(element)`, `release()`, `attachSource(id, spec)`, `createBus`, `connect`, `disconnect` |
| `createAudioGraph(ctx, options?)`          | `IAudioGraph`   | sources, bus, connexions ; refuse doublon, inconnu, cycle (`MediaGraphError.fault`)            |
| `rampTo(ctx, param, target, tau?, delay?)` | —               | **le seul** moyen de changer un gain : jamais `.value =`                                       |

Options de session (`IAudioSessionOptions`) : `createContext` (fabrique du contexte, pour un test ou
un `latencyHint` différent ; défaut `"playback"`), `resumeTimeoutMs` (borne de `resume()`, défaut
1500 ms).

Une source (`SourceSpec`) est l'une de : `{ element, transport }`, `{ stream }`, `{ track }`,
`{ node }`, **toujours avec `kind`** (et `label`, canaux facultatifs).

### Lecteur

`createPlayerAudio(bus, options?)` → `IPlayerAudio` — ce que `MediaService.audio` porte :
`attach(video, transport)`, `detach()`, `release()`, `apply(settings)` (préréglages d'écoute,
normalisation), `openMeters()`, `closeMeters()`, `levels(out)`, `spectrum(out)`,
`watchLoudness(on)`, `loudness`, `newProgram()`, `normalizationDb`, `reduction()`.

Réglages : `sanitizeSettings(raw)` (valide une saisie), `isNeutral(s)`, `normalizerGain(...)`.

### Programmes et écoute de contrôle

| Fabrique                                  | Rend               | À savoir                                                                                             |
| ----------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------- |
| `createProgramSelector(ctx, { fadeMs? })` | `IProgramSelector` | bascule entre programmes par fondu croisé (défaut 40 ms)                                             |
| `createMonitor(ctx, programs?, options?)` | `IMonitor`         | `output`, `read(id, out)` (niveau de chaque programme, écouté ou non), `add`, `remove` ; aucun micro |

### Console

`createConsole(graph, { strips? })` → `IConsole` :

- tranches : `addChannel(id, spec)`, `removeChannel`, `channel(id)`, `channels` ;
- bus : `addGroup(id)`, `addAux(id)`, `removeAux`, `master` ;
- écoute : solo PFL/AFL par tranche, `soloGroup(id, on)` (AFL d'un sous-groupe ou d'un auxiliaire) ;
- sorties : `addOutput(id, feed, { layout? })` (un `MediaStream` qui copie `master`, un
  sous-groupe ou un auxiliaire), `createMixMinus(id, { from, exclude })`, `removeOutput` ;
- `dispose()` retire tout ce que la console a posé.

Tranche seule : `createChannelStrip(ctx, kind)` ; logique de solo : `soloFeeds`, `monitorSource`.

### Points de mesure (taps)

| Fabrique                                      | Mesure                                                                      |
| --------------------------------------------- | --------------------------------------------------------------------------- |
| `createLevelTap(ctx, from, fftSize?)`         | crête et RMS par canal (`AnalyserNode`)                                     |
| `createPeakBank(ctx, every?)`                 | toutes les crêtes en UN `AudioWorkletNode` (repli : `LevelTap`)             |
| `createSpectrumTap(ctx, from, options)`       | spectre par bandes                                                          |
| `createLoudnessTap(ctx, from)`                | LUFS momentané, court terme, intégré (worklet)                              |
| `createVoiceActivityTap(ctx, from, options?)` | parole présente ou non (worklet)                                            |
| `createRecorderTap(ctx, from, options?)`      | enregistrement (`MediaRecorder`) ; `recordingType()` dit le format possible |

Les worklets se chargent une fois par contexte (`loadLoudnessWorklet`, `loadVoiceActivityWorklet`).

### Périphériques

`canChooseOutput()`, `canChooseSpeakers(ctx)`, `listAudioDevices(kind)`, `revealDevices()`
(demande la permission qui rend les libellés lisibles), `inputConstraints(deviceId, channels?)`,
`setSpeakersDevice(ctx, deviceId)`, `createDeviceOutput(ctx, id, deviceId)`.

### Vumètres

`createMeterFeed(audio, profile)` (une boucle partagée), `createLevelFeed(ctx, options?)`,
`createPeakLevelFeed(ctx, options?)`, `createMeterPainter(canvas, options)` (rend `null` sans
contexte 2D), `readTheme(el)`. Profils : `FULL_PROFILE`, `LITE_PROFILE`, `CALM_PROFILE`.
Thème CSS facultatif : `--media-ok`, `--media-warn`, `--media-bad`, `--media-band`, `--media-text`.

### Erreurs

| Erreur             | Code                   | Valeurs                                                                         |
| ------------------ | ---------------------- | ------------------------------------------------------------------------------- |
| `MediaRouteError`  | `.reason`              | `native-hls`, `no-web-audio`, `not-ready`, `not-mse`, `not-cors`, `not-running` |
| `MediaGraphError`  | `.fault`               | `duplicate`, `unknown`, `cycle`, `unsupported`                                  |
| `MediaPolicyError` | `.kind` + `.treatment` | un traitement refusé à ce `kind`                                                |

Les messages sont en français ; **seuls les codes font contrat** (pour traduire, tester, journaliser).
