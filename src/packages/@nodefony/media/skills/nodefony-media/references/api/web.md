# API — `@nodefony/media/web` — service, moteur, mesure

> navigateur seul (Web Audio). Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées. Les
> signatures sont relevées sur le source de la lib : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/`) et cette page se corrige.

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
  type IConsole,
} from "@nodefony/media/web";
import { fromTrack, type IMixer } from "@nodefony/media/web/mixer";

/** Écouter un autre micro avant de le prendre, puis le prendre sur la tranche `mic`. */
async function swapMic(
  desk: IConsole,
  current: MediaStream, // le flux du micro en service
  deviceId: string, // le candidat choisi dans la liste
  confirmed: Promise<boolean>, // l'utilisateur dit « Prendre », ou renonce
): Promise<void> {
  const { devices } = await listAudioDevices("audioinput");
  const [track] = current.getAudioTracks();
  if (track === undefined) return;
  console.log(deviceOf(track, devices)); // le micro en service (peut être « default »)
  // Un candidat : ouvert pour son vumètre et sa qualité (JAMAIS sous Safari, ni un Bluetooth d'office).
  if (exclusiveCapture()) return;
  const candidate = await navigator.mediaDevices.getUserMedia(
    inputConstraints(deviceId),
  );
  const [heard] = candidate.getAudioTracks();
  if (heard !== undefined) console.log(inputQuality(heard)); // 48 kHz · mono ? mode téléphone ?
  desk.audition({ stream: candidate }); // au bus de solo, comme un PFL : le programme ne l'entend pas
  const take = await confirmed;
  desk.audition(null);
  if (!take) {
    for (const t of candidate.getTracks()) t.stop();
    return;
  }
  await desk.channel("mic")?.replaceInput({ stream: candidate }); // fondu 30 ms, la tranche reste
  for (const t of current.getTracks()) t.stop(); // APRÈS la promesse
}

/** Une autre caméra : la nouvelle remplace l'ancienne, dont la dernière image tient jusque-là. */
async function swapCamera(
  mixer: IMixer,
  previous: MediaStreamTrack,
  onEnded: () => void, // l'écouteur posé sur l'ancienne piste
  deviceId: string,
): Promise<void> {
  const [camera] = (await openCamera(deviceId)).getVideoTracks();
  if (camera === undefined) return;
  mixer.add("cam", fromTrack(camera));
  previous.removeEventListener("ended", onEnded); // stop() ne déclenche pas « ended » (§4.3.1.2)…
  previous.stop(); // … mais un écouteur oublié retient la piste
}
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

## `@nodefony/media/runtime` — WebAssembly et processeurs audio (navigateur, expérimental)

Le socle sur lequel la lib charge ses propres worklets, offert à qui en écrit un sous une politique
de contenu stricte. Marqué `@experimental` : la forme peut changer.

| Export                                 | Rôle                                                                                                                                                                                             |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `compileWasm(source, options?)`        | compile un module WebAssembly (adresse, réponse, octets), dans la page ou un Worker ; le module se transmet tel quel à un AudioWorklet (`processorOptions`)                                      |
| `addProcessor(context, url, fallback)` | charge un processeur audio UNE fois par adresse : le FICHIER d'abord, sinon un texte chargé par `blob:`                                                                                          |
| `createAudioKernel(source, options)`   | instancie un noyau audio WebAssembly DANS l'AudioWorklet (synchrone, sans chargement) ; `options` : `channels`, `maxFrames` (`IAudioKernelOptions`) → `IAudioKernel`                             |
| `AUDIO_KERNEL_ABI`                     | la version du contrat entre JavaScript et un noyau                                                                                                                                               |
| `MediaRuntimeError`                    | le refus, sa cause d'origine dans `cause` ; `reason` (`MediaRuntimeErrorReason`) : `insecure-context`, `unreachable`, `wasm-blocked`, `wasm-invalid`, `kernel-incompatible`, `processor-refused` |
| `WasmSource`                           | ce que `compileWasm` accepte                                                                                                                                                                     |

Ce qui rate : une page en HTTP hors `localhost` n'a pas d'AudioWorklet (`insecure-context`) ; une
politique `script-src 'self'` sans `'strict-dynamic'` refuse le repli `blob:` — servir le fichier
du processeur ; compiler du WebAssembly demande `'wasm-unsafe-eval'` (`wasm-blocked`).

## Autres exports

Ce que les sections ci-dessus ne nomment pas : une ligne par export, la première phrase de sa
documentation. La signature est dans le `.d.ts` installé.

### `@nodefony/media/web`

| Export                       | Nature    | Ce que c'est                                                                                                                   |
| ---------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `AFV_POINTS`                 | constante | Points d'une courbe du son qui suit, posée d'avance (ADR D18, F7)                                                              |
| `afvBetween`                 | fonction  | Le gain AFV inséré entre `prev` et `next` (fader et mute) au premier usage, débranché au repos                                 |
| `AudioDeviceKind`            | type      | Le sens d'un appareil audio.                                                                                                   |
| `BANK_INPUTS`                | constante | Entrées par nœud de la banque.                                                                                                 |
| `CardFormat`                 | type      | Celui d'un retour sur la carte                                                                                                 |
| `CARRIER_DBFS`               | constante | Le niveau de la porteuse                                                                                                       |
| `clampGainDb`                | fonction  | Borne un gain de lecteur, en dB, entre {@link GAIN_MIN_DB} et {@link * GAIN_MAX_DB}                                            |
| `CLOSED_SEND`                | constante | Envoi fermé, prise post-fader                                                                                                  |
| `createAfv`                  | fonction  | Le gain AFV sur le paramètre que donne `host`.                                                                                 |
| `createChannelLevels`        | fonction  | Pose une mesure canal par canal sur `from`.                                                                                    |
| `createVoiceActivityNode`    | fonction  | Crée le processeur, sans le brancher.                                                                                          |
| `CROSSFADE_TAU_S`            | constante | Fondu entre deux voies qui n'ont pas le même retard                                                                            |
| `CrossfadeLaw`               | type      | Loi d'un fondu : `power` entre programmes indépendants, `amplitude` entre programmes qui partagent leur matière.               |
| `DeliveryState`              | type      | `opening` : une liaison s'ouvre                                                                                                |
| `EQ_GAIN_MAX_DB`             | constante | Égaliseur 3 bandes : correction maximale de chaque bande, en dB (±).                                                           |
| `EQ_MID_MAX_HZ`              | constante | Le médium de l'égaliseur ne monte pas plus haut, en Hz.                                                                        |
| `EQ_MID_MIN_HZ`              | constante | Course de la fréquence du médium, en Hz.                                                                                       |
| `EQ_MID_Q`                   | constante | Largeur de la cloche du médium                                                                                                 |
| `FLAT_EQ`                    | constante | Égaliseur à plat : en service, les trois bandes à 0 dB, médium à 1 kHz.                                                        |
| `GAIN_STEP_DB`               | constante | Le pas du réglage de volume d'un lecteur, en dB.                                                                               |
| `GraphReason`                | type      | Pourquoi le graphe refuse                                                                                                      |
| `GraphRole`                  | type      | Ce qu'est un point du graphe.                                                                                                  |
| `hasAudioContext`            | fonction  | Ce navigateur a-t-il Web Audio ?                                                                                               |
| `IAfv`                       | interface | Le gain d'une tranche qui suit l'image                                                                                         |
| `IAfvHost`                   | interface | Ce que la tranche donne au gain AFV.                                                                                           |
| `IAudioGraphOptions`         | interface | Réglages du graphe.                                                                                                            |
| `IAudioSessionOptions`       | interface | Réglages de la session                                                                                                         |
| `IBusBirth`                  | interface | Le fader et le mute d'un bus à sa naissance (0 dB, ouvert).                                                                    |
| `ICameraOpener`              | interface | Ce que `openCamera` demande à `navigator.mediaDevices`.                                                                        |
| `ICameraSize`                | interface | La taille et la cadence d'une caméra.                                                                                          |
| `ICardDestination`           | interface | Des canaux de la carte, pour un retour ({@link ICardOutputSpec}).                                                              |
| `IChannelState`              | interface | Les réglages d'une tranche de console, tels qu'ils sont en place.                                                              |
| `IChannelStrip`              | interface | Une tranche : tous ses réglages glissent, aucun ne claque.                                                                     |
| `IChannelStripOptions`       | interface | Ce qu'une fabrique de tranche reçoit.                                                                                          |
| `ICompressorPreset`          | interface | Les réglages d'un `DynamicsCompressorNode`, et sa correction de niveau.                                                        |
| `IConnectOptions`            | interface | Réglages d'un câble (`connect`).                                                                                               |
| `IConsoleOptions`            | interface | Options de {@link createConsole}.                                                                                              |
| `IConsoleStage`              | interface | Un étage de nœuds du placement (fabriqué par le kit `spatial`).                                                                |
| `IContextOutputSpec`         | interface | La sortie PROGRAMME à ouvrir                                                                                                   |
| `IDeliveryHost`              | interface | Ce que la diffusion donne au pilote à chaque ouverture.                                                                        |
| `IDeliveryLink`              | interface | Une liaison ouverte.                                                                                                           |
| `IDeliveryOptions`           | interface | Réglages d'une diffusion.                                                                                                      |
| `IDeviceDirectory`           | interface | Ce que ce module lit de `navigator.mediaDevices` — rien de plus, pour qu'un faux s'écrive sans transtypage.                    |
| `IDeviceEvents`              | interface | Ce que `watchDevices` écoute (`navigator.mediaDevices` l'est).                                                                 |
| `IDeviceInfo`                | interface | Ce que ce module lit d'un appareil (`MediaDeviceInfo` y suffit).                                                               |
| `IDeviceList`                | interface | Une liste d'appareils ({@link listAudioDevices}), et si le navigateur en cache.                                                |
| `IDeviceLister`              | interface | Ce que `listVideoDevices` lit de `navigator.mediaDevices`.                                                                     |
| `IDeviceOutput`              | interface | Une sortie en flux : un point d'entrée du graphe, joué sur un appareil.                                                        |
| `IDialoguePreset`            | interface | Les réglages de l'effet dialogue                                                                                               |
| `IElementPort`               | interface | Ce que le graphe demande au moteur pour un élément média (cf `AudioEngine`).                                                   |
| `IElementSource`             | interface | Un `<audio>` / `<video>` (une fois par élément, pour toujours                                                                  |
| `IEqSettings`                | interface | Les réglages de l'égaliseur d'une tranche.                                                                                     |
| `IGraphDump`                 | interface | L'état du graphe, pour le dessiner (schéma du signal, debugbar).                                                               |
| `IGraphEdge`                 | interface | Un câble, dans la photo de {@link IGraphDump}.                                                                                 |
| `IGraphFollower`             | interface | Ce qui se glisse au bout des câbles (l'attente d'un chemin en avance).                                                         |
| `IGraphNode`                 | interface | Un point du graphe, dans la photo de {@link IGraphDump}.                                                                       |
| `IGraphWire`                 | interface | Un câble posé ; `live` faux                                                                                                    |
| `IInlet`                     | interface | Ce qui reçoit du son                                                                                                           |
| `IInputQuality`              | interface | Ce qu'un micro donne vraiment, lu sur sa piste.                                                                                |
| `IInsert`                    | interface | Un traitement ouvert.                                                                                                          |
| `IInsertOptions`             | interface | Comment poser un insert.                                                                                                       |
| `IInsertPlace`               | interface | Où l'insert est posé.                                                                                                          |
| `IInsertRack`                | interface | Les inserts d'une tranche, d'un bus ou du master, dans l'ordre où le son les traverse.                                         |
| `IInsertSlot`                | interface | Un insert posé.                                                                                                                |
| `ILedTheme`                  | interface | Les couleurs CSS d'un vumètre à LED.                                                                                           |
| `ILevelFeed`                 | interface | Une seule boucle de mesure pour tous les vumètres d'une console.                                                               |
| `ILevelFeedOptions`          | interface | Réglages de la boucle de mesure.                                                                                               |
| `ILevelFrame`                | interface | Ce qu'un vumètre affiche.                                                                                                      |
| `ILevelsProcessorOptions`    | interface | Ce que le nœud passe au processeur (`processorOptions`).                                                                       |
| `ILevelsScope`               | interface | Ce que le processeur lit de l'`AudioWorkletGlobalScope` (Web Audio API §1.32.2).                                               |
| `ILevelTap`                  | interface | Un vumètre stéréo posé sur un nœud.                                                                                            |
| `ILoudnessMessage`           | interface | Relevé envoyé au fil principal, un par bloc de 100 ms.                                                                         |
| `ILoudnessProcessorOptions`  | interface | Ce que le nœud passe au processeur (`processorOptions`).                                                                       |
| `IMeterFrame`                | interface | Ce qu'une image affiche.                                                                                                       |
| `IMeterOptions`              | interface | La finesse des mesures d'un lecteur.                                                                                           |
| `IMeterPainter`              | interface | Le dessin du vumètre et du barre-graphe d'un lecteur sur un canvas.                                                            |
| `IMeterPainterOptions`       | interface | Ce que dessine le peintre.                                                                                                     |
| `IMeterProfile`              | interface | La finesse et la cadence des mesures d'un lecteur.                                                                             |
| `IMeterStats`                | interface | Coût de la mesure et du dessin, pour le diagnostic (lu par le panneau).                                                        |
| `IMeterTheme`                | interface | Les couleurs CSS et la police du vumètre et du barre-graphe.                                                                   |
| `IMonitorOptions`            | interface | Réglages du contrôle                                                                                                           |
| `IMonitorProgram`            | interface | Un programme à contrôler                                                                                                       |
| `INodeSource`                | interface | Un nœud du même contexte                                                                                                       |
| `INormalizerPreset`          | interface | Les réglages de l'égalisation d'intensité entre programmes.                                                                    |
| `InsertRanges`               | type      | Les bornes de chaque réglage                                                                                                   |
| `InsertState`                | type      | `failed` : tombé, ou refusé à cette place                                                                                      |
| `IOutlet`                    | interface | Ce qui sort du son : une source, un bus, une tranche.                                                                          |
| `IOutputDevice`              | interface | Un appareil de sortie, tel que le navigateur le nomme.                                                                         |
| `IOutputFault`               | interface | Une sortie en défaut.                                                                                                          |
| `IOutputMeterOptions`        | interface | Ce qu'on ouvre de la mesure d'une sortie.                                                                                      |
| `IOutputWatch`               | interface | La surveillance des sorties, rendue par {@link watchOutputs}.                                                                  |
| `IOutputWatchOptions`        | interface | Réglages de {@link watchOutputs}.                                                                                              |
| `IPeakBank`                  | interface | Les points de mesure d'une console, tenus par un seul processeur du fil audio.                                                 |
| `IPeakReader`                | interface | Un point de mesure : ce que `LevelFeed` lit à chaque image.                                                                    |
| `IProbeTrack`                | interface | Une piste ouverte le temps de l'accès au micro.                                                                                |
| `IProgramSelectorOptions`    | interface | Réglages du sélecteur.                                                                                                         |
| `IRecorderOptions`           | interface | Réglages d'une prise.                                                                                                          |
| `IRecorderTap`               | interface | Une prise de son par `MediaRecorder`, posée sur un nœud.                                                                       |
| `IRecordingDevice`           | interface | Ce que le point de mesure demande à un enregistreur                                                                            |
| `IRouteProbe`                | interface | Ce que `routeRefusal` regarde d'un élément média.                                                                              |
| `ISendState`                 | interface | Un envoi d'une tranche vers un auxiliaire.                                                                                     |
| `ISinkElement`               | interface | Ce que ce module demande à un élément `<audio>` (un faux, en test).                                                            |
| `ISoloPoint`                 | interface | Logique du solo — epic §9 `console/SoloLogic.ts`, §12 « sémantique piégeuse », isolée et pure pour être testée sans Web Audio. |
| `ISource`                    | interface | Une source branchée, rendue par `attachSource`.                                                                                |
| `ISourceLayout`              | interface | Les canaux d'une source                                                                                                        |
| `ISourceOptions`             | interface | Un élément branché par `attach()` (le chemin du lecteur).                                                                      |
| `ISpatialKit`                | interface | Le placement que la console reçoit (`consolePlacement` de `media/web/spatial`)                                                 |
| `ISpeakers`                  | interface | La sortie physique du contexte                                                                                                 |
| `ISpectrumOptions`           | interface | La finesse du barre-graphe et de son analyse.                                                                                  |
| `ISpectrumTap`               | interface | Un barre-graphe spectral posé sur un nœud.                                                                                     |
| `IStreamContext`             | interface | Ce que ce module demande au contexte pour une sortie en flux.                                                                  |
| `IStreamOutputSpec`          | interface | Une sortie en flux à ouvrir.                                                                                                   |
| `IStreamSource`              | interface | Un flux (micro, WebRTC, `captureStream()`).                                                                                    |
| `ITap`                       | interface | Point d'écoute — epic §3 « Vumètre                                                                                             |
| `ITrackSource`               | interface | Une piste audio seule (consumer WebRTC).                                                                                       |
| `ITunedInsertSlot`           | interface | Le même, tel que `add` le rend                                                                                                 |
| `IVoiceActivityMessage`      | interface | Message envoyé au fil principal à chaque changement d'état.                                                                    |
| `IVoiceActivityTap`          | interface | Une détection de parole posée sur un nœud.                                                                                     |
| `IVoiceWorkletScope`         | interface | Ce que le processeur lit de l'`AudioWorkletGlobalScope` (Web Audio API §1.32.2).                                               |
| `IWatchedContext`            | interface | Ce que la surveillance lit du contexte (un `AudioContext` y suffit).                                                           |
| `IWorkletProcessor`          | interface | Un processeur, tel que la lib s'en sert                                                                                        |
| `IWorkletScope`              | interface | Ce que le processeur lit de l'`AudioWorkletGlobalScope` (Web Audio API §1.32.2).                                               |
| `latencyOf`                  | fonction  | Latences du contexte, en ms au dixième                                                                                         |
| `LedCanvas`                  | type      | Ce que le dessin demande au canvas (un faux, en test).                                                                         |
| `ledSignature`               | fonction  | Ce que `paintLedMeter` dessinerait, réduit à un nombre                                                                         |
| `ledThreshold`               | fonction  | Le niveau, en dBFS, à partir duquel le segment `index` (0 = en bas) s'allume.                                                  |
| `LedZone`                    | type      | La zone d'un segment                                                                                                           |
| `LevelListener`              | type      | Reçoit chaque mesure.                                                                                                          |
| `LEVELS_PROCESSOR`           | constante | Le nom du processeur des vumètres auprès de l'`AudioWorklet`.                                                                  |
| `levelsWorkletMain`          | fonction  | Le programme du fil audio pour les crêtes                                                                                      |
| `levelsWorkletSource`        | fonction  | Le texte du module à charger par `audioWorklet.addModule()`.                                                                   |
| `loadWorklet`                | fonction  | Charge un module dans ce contexte, une seule fois par `name`.                                                                  |
| `LOUDNESS_PROCESSOR`         | constante | Le nom du processeur LUFS auprès de l'`AudioWorklet`.                                                                          |
| `loudnessWorkletMain`        | fonction  | Le programme du fil audio pour les LUFS                                                                                        |
| `loudnessWorkletSource`      | fonction  | Le texte du module à charger par `audioWorklet.addModule()`.                                                                   |
| `MASTER_BUS`                 | constante | L'identifiant du bus master                                                                                                    |
| `MEDIA_SERVICE`              | constante | Nom du service dans le registre du kernel et dans les journaux.                                                                |
| `MediaTransport`             | type      | Comment un `<audio>`/`<video>` est nourri, tel que le lecteur le nomme                                                         |
| `MeterChannels`              | type      | Colonnes d'un vumètre                                                                                                          |
| `MeterListener`              | type      | Reçoit chaque image de mesure, et si le son écrête.                                                                            |
| `MixMinusOptions`            | type      | Les options d'un mix-minus ({@link IConsole.createMixMinus})                                                                   |
| `MonitorSource`              | type      | Ce que les haut-parleurs écoutent.                                                                                             |
| `nextEq`                     | fonction  | Fusionne une demande partielle dans les réglages en place, bornée.                                                             |
| `OneOrigin`                  | type      | `T` d'origine `K`, et d'aucune autre                                                                                           |
| `OutputDestination`          | type      | Où part une sortie (ADR D25, décision 4)                                                                                       |
| `OutputFaultReason`          | type      | Pourquoi une sortie ne sonne plus (ou plus entière)                                                                            |
| `OutputFormat`               | type      | Le format de ce qui sort.                                                                                                      |
| `OutputSource`               | type      | Ce qu'une sortie prend                                                                                                         |
| `OutputSpec`                 | type      | Une sortie à ouvrir ({@link IConsole.addOutput}).                                                                              |
| `RefusalCode`                | type      | Pourquoi le son d'un élément ne peut pas entrer                                                                                |
| `SEND_MAX_DB`                | constante | Niveau d'envoi maximal, en dB                                                                                                  |
| `silentStereo`               | fonction  | Un `IStereoLevel` au silence, à remplir par `read()`.                                                                          |
| `SOLO_BUS`                   | constante | L'identifiant du bus de solo, réservé.                                                                                         |
| `SoloMode`                   | type      | Où le solo d'une TRANCHE prend son écoute (commutateur de la section moniteur)                                                 |
| `SoloRoute`                  | type      | Où part le bus de solo                                                                                                         |
| `SourceInput`                | type      | Une nouvelle entrée pour une source déjà branchée (`replaceInput`)                                                             |
| `SourceOrigin`               | type      | D'où vient une source                                                                                                          |
| `SPECTRUM_FLOOR_DB`          | constante | Le bas de l'échelle du barre-graphe, en dBFS.                                                                                  |
| `SPECTRUM_TOP_DB`            | constante | Échelle du spectre : les bandes d'un programme vivent bien sous sa crête.                                                      |
| `startCarrier`               | fonction  | La porteuse inaudible (ADR D18, « Le banc refait »)                                                                            |
| `StreamFormat`               | type      | Le format qu'on demande à une sortie en flux.                                                                                  |
| `StripFactory`               | type      | Fabrique une tranche                                                                                                           |
| `TapPoint`                   | type      | Où mesurer : avant tout traitement, ou après le fader (ce qu'on entend).                                                       |
| `TRIM_MAX_DB`                | constante | Le gain d'entrée se règle de −20 à +20 dB.                                                                                     |
| `TRIM_MIN_DB`                | constante | Bornes du gain d'entrée (« trim »), en dB.                                                                                     |
| `VOICE_ACTIVITY_PROCESSOR`   | constante | Le nom du processeur de détection de parole auprès de l'`AudioWorklet`.                                                        |
| `voiceActivityWorkletMain`   | fonction  | Le programme du fil audio pour la détection de parole                                                                          |
| `voiceActivityWorkletSource` | fonction  | Le texte du module à charger par `audioWorklet.addModule()`.                                                                   |
