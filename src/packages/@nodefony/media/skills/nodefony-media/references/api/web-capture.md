# API — `@nodefony/media/web/capture`

> navigateur seul (WebCodecs). Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées. Les
> signatures sont relevées sur le source de la lib : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/`) et cette page se corrige.

## `@nodefony/media/web/capture` — enregistrer en MP4 (WebCodecs)

Navigateur seul (ADR média, D15, « Enregistrer en MP4 depuis la console ») : le son
d'un nœud Web Audio, l'image de la sortie (`<video>` ou canvas du Master image : ADR D16), des
phrases tapées pendant la prise, encodés par WebCodecs et écrits par `Mp4Muxer` (MP4 fragmenté) dans une `IByteSink`.
Budget : 4 Ko gzip au-dessus de `…/format/mp4/mux`.

```ts
import type { IConsole } from "@nodefony/media/web";
import {
  createMp4Capture,
  fileSystemSink,
  type CaptureSource,
  type IMp4Capture,
  type IWritableFileHandle,
} from "@nodefony/media/web/capture";

async function startTake(
  desk: IConsole,
  context: AudioContext, // `media.audio.engine.session.context` ; `graph.context` n'est typé que `BaseAudioContext`
  // `await showSaveFilePicker({ suggestedName: "take.mp4" })` dans un geste (Chrome, Edge) ;
  // ailleurs : `memorySink()` à la place de `fileSystemSink`, puis `.blob()`.
  handle: IWritableFileHandle,
  video: CaptureSource, // <video>, <canvas>, OffscreenCanvas ou `mixer.output` : la SORTIE, jamais une source du mélange
): Promise<IMp4Capture> {
  const out = desk.addOutput("rec-mp4", {
    source: "master",
    destination: { kind: "stream" },
    format: "stereo", // le mix tel qu'en stéréo
  });
  const capture = createMp4Capture({
    sink: await fileSystemSink(handle),
    audio: { node: out.output, context },
    video, // facultatif : sans elle, le son seul
    text: { language: "fra", label: "Français" }, // facultatif : une piste tx3g (+ role?, default?)
    soundDelayS: () => desk.delays.at("rec-mp4"), // facultatif : l'image attend les inserts
  });
  await capture.start();
  capture.addCue("Bonjour"); // commence maintenant, dure jusqu'à la suivante, 4 s au plus
  // capture.setVideo(other) change de source sans trou ; null : l'image s'arrête, le son continue
  return capture; // à la fin : const { seconds, bytes, audioCodec, frames } = await capture.stop()
}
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
- **Cible bloquée** : plus de 200 Mo encodés en attente d'écriture : même échec, `FormatError`
  `limit`. La taille de la prise n'est pas bornée, seul le retard l'est. `fileSystemSink` : si
  l'écriture en cours n'aboutit jamais, sa fermeture non plus, et le fichier n'apparaît pas.
  `segmentRecorder` a sa propre file (64 Mio, `maxQueueBytes`, `RecordError` `queue-full`).

## Autres exports

Ce que les sections ci-dessus ne nomment pas : une ligne par export, la première phrase de sa
documentation. La signature est dans le `.d.ts` installé.

### `@nodefony/media/web/capture`

| Export               | Nature    | Ce que c'est                                                  |
| -------------------- | --------- | ------------------------------------------------------------- |
| `CaptureState`       | type      | `idle` → `starting` → `recording` → `stopping` → `stopped`    |
| `ICaptureEvents`     | interface | Les événements d'une prise.                                   |
| `ICaptureText`       | interface | La piste des phrases, telle que la prise la déclare.          |
| `IDroppedFrames`     | interface | Les images sautées d'une prise, par cause.                    |
| `IMp4CaptureOptions` | interface | Ce qu'une prise enregistre, et où ({@link createMp4Capture}). |
