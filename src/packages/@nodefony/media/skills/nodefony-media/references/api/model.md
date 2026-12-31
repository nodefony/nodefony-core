# API — `@nodefony/media/model`

> isomorphe (ECMAScript seul, 0 DOM, 0 Node). Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées. Les
> signatures sont relevées sur le source de la lib : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/`) et cette page se corrige.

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

- `ILevel` = `{ peak, rms, atMs }` en dBFS, `-Infinity` au silence. `rms` est la valeur efficace
  **brute** : un sinus pleine échelle y lit −3,01 dB (l'échelle de l'élément `level` de GStreamer),
  pas la convention AES17.
- `ILoudness` = `{ momentary, shortTerm, integrated, maxPeak, atMs }` (LUFS ; `maxPeak` en dBFS, crête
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
  `a`, et sa corrélation normalisée) ; `driftStep(drift)` → `{ seek, playbackRate }` (un saut au-delà de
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

## Autres exports

Ce que les sections ci-dessus ne nomment pas : une ligne par export, la première phrase de sa
documentation. La signature est dans le `.d.ts` installé.

### `@nodefony/media/model`

| Export                   | Nature    | Ce que c'est                                                                                                                                      |
| ------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AFV_POINTS`             | constante | Points d'une courbe du son qui suit, posée d'avance (ADR D18, F7)                                                                                 |
| `afvLead`                | fonction  | L'avance d'une pose sur le temps du contexte (s)                                                                                                  |
| `IBandMap`               | interface | Table raies → bandes, calculée une fois par (fréquence d'échantillonnage, taille de FFT).                                                         |
| `IBiquadCoefficients`    | interface | Intensité perçue (LUFS) — UIT-R BS.1770-4 (filtre K, carré moyen, portes) et EBU Tech 3341 (fenêtres « momentary » 400 ms et « short-term » 3 s). |
| `ICrossLag`              | interface | Caler plusieurs lecteurs d'une même source — nodefony-core#1099.                                                                                  |
| `IDriftStep`             | interface | La correction à appliquer à un lecteur ({@link driftStep})                                                                                        |
| `IKWeighting`            | interface | Le filtre K de l'UIT-R BS.1770-4                                                                                                                  |
| `ILoudnessKernel`        | interface | Le calcul d'intensité, sans rien d'extérieur                                                                                                      |
| `ILoudnessMeter`         | interface | Un mesureur d'intensité                                                                                                                           |
| `IVoiceActivityDetector` | interface | Un détecteur de parole                                                                                                                            |
| `IVoiceActivityKernel`   | interface | La détection de parole, sans rien d'extérieur                                                                                                     |
| `VoiceEnvelope`          | type      | Les réglages qu'on peut changer à chaud ({@link IVoiceActivityDetector.configure}).                                                               |
