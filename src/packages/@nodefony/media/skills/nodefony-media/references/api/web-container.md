# API — `@nodefony/media/web/container`, `…/container/live`, `…/container/waveform`

> navigateur seul (WebCodecs, MSE). Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées. Les
> signatures sont relevées sur le source de la lib : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/`) et cette page se corrige.

## `@nodefony/media/web/container` — un fichier comme source de la console (WebCodecs)

Navigateur seul (ADR média, D15, « Symbiose console ↔ conteneur ») : chaque piste
audio d'un MP4 devient un `AudioNode`, que l'application branche comme toute origine « nœud » de la
console. Le moteur de la console ne change pas. Budget : 5 Ko gzip au-dessus de
`…/format/mp4/demux` (4,42 Ko mesurés, 2026-12-12).

```ts
import type { IConsole } from "@nodefony/media/web";
import {
  openContainerSource,
  type IContainerSource,
} from "@nodefony/media/web/container";

async function addFile(
  desk: IConsole,
  context: AudioContext,
  file: File, // File, Blob ou IByteSource
): Promise<IContainerSource> {
  const source = await openContainerSource(file, { context });
  for (const t of source.tracks)
    desk.addChannel(`f${String(t.id)}`, {
      node: t.node,
      kind: "music", // le choix de l'application
      label: t.label ?? t.language ?? `track ${String(t.id)}`,
      layout: t.layout, // "mono", "stereo", "5.1", "7.1" ou le nombre de canaux
    });
  source.play(); // fondu d'entrée, τ = 10 ms
  await source.seek(61.5); // repart à la trame exacte ; rend l'instant atteint
  source.pause(); // fondu de sortie (8 τ), puis arrêt
  console.log(source.positionS); // l'instant joué, s — `timeAt(contextTime)` pour caler une image
  return source; // à la fin : await source.close()
}
```

| Export                                                                                                                     | Ce que c'est                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openContainerSource(source, { context, aheadS?, tracks?, signal?, demuxer?, video?, videoFrames? })` → `IContainerSource` | ouvre, décode la première fenêtre (2 s par défaut), charge le processeur ; rien ne sonne avant `play()`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `IContainerSource` : `play(at?)`, `pause()`, `seek(s)`, `close()`, `timeAt(t)`, `contextTimeAt(s)`                         | `info`, `tracks`, `skipped` (pistes écartées), `video` (l'image, `video: true`, sinon `null`), `durationS` (celle du film), `endS` (la FIN de la présentation : la dernière image plus sa durée, bornée par la fin du son qui mène ; sans image, la fin du son ; `null` inconnue — ce sur quoi caler une sortie), `state`, `positionS`, `buffered`, `on("state" \| "error", fn)` ; `play(at)` : pas avant l'instant `at` du contexte (départ programmé, à l'ÉCHANTILLON : au milieu d'un quantum de rendu s'il le faut) ; `contextTimeAt(s)` : l'instant du contexte où l'instant `s` du fichier joue, NaN quand l'horloge ne court pas (un saut en lecture dit encore `playing`) |
| `IContainerTrack`                                                                                                          | `id`, `node`, `label?`, `language?` (tel que le fichier le dit), `layout`, `channels`, `sampleRate`, `codec`, `order`, `track`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `ContainerSourceState`                                                                                                     | `paused` → `waiting` (données en route) ↔ `playing` → `ended` ; `error`, `closed`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `ContainerSourceError` (`reason`)                                                                                          | `unsupported` (pas de WebCodecs ou d'`AudioWorklet`, aucune piste décodable), `decoder`, `state`, `limit` — `FormatError` à part                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `blobByteSource(blob)` → `IByteSource`                                                                                     | un `Blob` ou un `File` lu par tranches (`slice`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `decodedOrder(track)` → `{ order, perm }`                                                                                  | l'ordre des canaux à la sortie du décodeur, et la permutation vers celui de Chromium                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `IContainerVideo` (`video: true`) : `image`, `width`, `height`, `track`, `thumbnail(canvas, everyMs?)`, `feed`, `failed`   | l'image du fichier sur l'horloge de son son : `mixer.add(id, src.video.image)` ; en pause, `image.refresh()` redonne l'image tenue au mélangeur qui la veut (PRÊT, antenne) ; une vignette de tête dessinée au plus 4 fois par s ; `failed` : le décodeur d'image en erreur, le son continue ; `feed` : la même image SEULE, en `IFrameFeed`, pour un écran (`screens.output`, voir `@nodefony/media/web/screens`) — donnée à son instant, pas d'avance                                                                                                                                                                                                                           |
| `containerWorkletMain`, `containerWorkletSource`, `CONTAINER_PROCESSOR`, `halfTaps`, `HALF_TAPS`                           | le processeur de lecture (texte chargé par `blob:`, comme les vumètres) ; le rayon du filtre                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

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
  import { openContainerSource } from "@nodefony/media/web/container";
  import type { IMixer } from "@nodefony/media/web/mixer";

  async function addFileImage(
    file: File,
    context: AudioContext,
    mixer: IMixer,
    head: HTMLCanvasElement, // la vignette de la tête de tranche
  ): Promise<void> {
    const source = await openContainerSource(file, { context, video: true });
    if (source.video !== null) mixer.add("file", source.video.image);
    source.video?.thumbnail(head);
  }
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

  // Une onde par piste.
  export const wavesOf = (file: File) =>
    computeWaveform(file, { columns: 400 });
  ```

- **Un compteur commun.** UN `AudioWorklet` à N sorties (une par piste) lit toutes les pistes sur
  le compteur de trames du contexte, dans le même appel de `process` (Web Audio §1.32) : deux pistes
  d'un fichier ne s'écartent pas d'un échantillon. Mesuré au banc Chrome : une impulsion simultanée
  sur 4 pistes FLAC, PCM, Opus et AAC sort à la même trame ; de même à 48, 44,1, 96 et 22,05 kHz.
  Chaque piste sort d'un `GainNode` à 1 (la sortie `k` du processeur) : `addChannel` branche la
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
- **Non essayé** : ouvrir un FICHIER dans Safari, Firefox ou sur l'iPhone (dans Safari, le même
  chemin sert déjà le son d'un direct, `openLiveAudio`) ; un ordre de canaux hors 1, 2, 6 et 8 ; la vidéo du
  fichier (plus tard : le master image se calera sur `timeAt`).

### Le son d'un direct MSE — `openLiveAudio` (ADR média, D15)

Entrée à part, `@nodefony/media/web/container/live` (2,39 Ko de plus que `web/container`) : une
page qui joue un fichier ne la paie pas.

Pour un navigateur où le son d'une `<video>` MSE n'entre pas dans Web Audio (WebKit : silence
absolu, `pieges.md`) : la lib relit les octets de son que le lecteur ajoute à son tampon, les
décode (la source ci-dessus) et les cale sur l'IMAGE de l'élément, rendu muet. Un réglage de
l'application, pas un défaut de la lib.

```ts
import type { IConsole } from "@nodefony/media/web";
import { openLiveAudio } from "@nodefony/media/web/container/live";
import { createPlayer, hlsAudioFeed } from "@nodefony/media/web/player";

function playLive(
  desk: IConsole,
  context: AudioContext,
  video: HTMLVideoElement,
  url: string,
): () => Promise<void> {
  const live = openLiveAudio({ context, element: video }); // l'élément devient muet
  desk.addChannel("tv", {
    node: live.node,
    kind: "music",
    label: "TV",
    layout: "stereo",
  });
  const player = createPlayer(video, {
    source: { url, live: true },
    hlsAttach: hlsAudioFeed(live),
  });
  return async () => {
    player.destroy();
    await live.close(); // rend à l'élément son `muted` d'avant
  };
}
```

| Export                                                                                                | Ce que c'est                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openLiveAudio({ context, element, aheadS?, retainS?, toleranceS?, mute?, everyMs? })` → `ILiveAudio` | le pont ; `node` branchable tout de suite, le même jusqu'à `close()`                                                                                                            |
| `ILiveAudio`                                                                                          | `node`, `state`, `stats` (`driftMs`, `resyncs`, `leadMs`, `reopens`), `append(octets, offsetS?)`, `flush(from, to)`, `heardAt(perfMs)`, `close()`, `on("state" \| "error", fn)` |
| `LiveAudioState`                                                                                      | `opening` → `paused` (l'élément ne joue pas) ↔ `waiting` (recalage) ↔ `playing` ; `error`, `closed`                                                                             |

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
REMPLACE (W3C MSE §3.5.8), `flush(from, to)` comme `SourceBuffer.remove`, `retainS` (30 s derrière `playedS`,
l'instant joué ; ce qui reste à jouer n'est jamais oublié), `keep`
(les pistes gardées), `base` (l'instant de l'élément qui vaut 0), `span` ; `samples()` attend les
ajouts jusqu'à `close()`.

### L'image d'un direct MSE — `openLiveVideo` (ADR média, D27)

En pratique, une option de la source HLS — l'élément est le défaut :

```ts
import { hlsDriver } from "@nodefony/media/web/sources";

// Tient sa cadence page cachée (Firefox : 0,2 → 25 images/s).
export const hls = hlsDriver({ image: "decode" });
```

Le morceau (`web/container/liveVideo`) est chargé à la demande ; il n'a pas d'entrée du paquet.

| Export                                                            | Ce que c'est                                                                                                                                                           |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openLiveVideo({ element, fallback, maxFrames? })` → `ILiveVideo` | `image` (à donner au mélangeur, la même pour toute la vie du pont), `state`, `append(octets, offsetS?)`, `flush(from, to)`, `restart()` (une autre lecture), `close()` |
| `LiveVideoState`                                                  | `opening` (l'image de `fallback`) ↔ `playing` ; `error` (5 erreurs par minute : `fallback` jusqu'à `restart()`), `closed`                                              |
| `hlsVideoFeed(cible)` → `HlsAttach`                               | recopie les ajouts et les vidages d'hls.js qui portent de l'image                                                                                                      |
| `createWake(fn)` → `IWake` (`web/container/wake`)                 | un réveil à l'heure page cachée (`set(ms)`, `off()`) : un Worker, ouvert seulement page cachée                                                                         |

Ce qu'il coûte, ce qu'il ne fait pas : ADR D27.

## Autres exports

Ce que les sections ci-dessus ne nomment pas : une ligne par export, la première phrase de sa
documentation. La signature est dans le `.d.ts` installé.

### `@nodefony/media/web/container`

| Export                    | Nature    | Ce que c'est                                                                     |
| ------------------------- | --------- | -------------------------------------------------------------------------------- |
| `ContainerSourceReason`   | type      | Les refus d'une source — seul le code fait partie du contrat (D11)               |
| `IContainerScope`         | interface | Ce que le processeur lit de l'`AudioWorkletGlobalScope` (Web Audio API §1.32.2). |
| `IContainerSourceEvents`  | interface | Les événements d'une source.                                                     |
| `IContainerSourceOptions` | interface | Ce qu'il faut à {@link openContainerSource}                                      |
| `IContainerTrackOptions`  | interface | Une piste, telle que le processeur la reçoit (`processorOptions.tracks`).        |
| `IVideoDecoderConfig`     | interface | `VideoDecoderConfig`, avec TOUS les noms de couleur de WebCodecs                 |
| `IVideoDecoderLike`       | interface | La surface d'un `VideoDecoder` dont la lib se sert (un faux, au banc Node).      |
| `PREROLL_S`               | constante | Décodage commencé cette durée avant l'instant visé (s).                          |
| `SKEW_S`                  | constante | Écart toléré entre pistes dans le fichier, au-delà de la fenêtre (s).            |

### `@nodefony/media/web/container/live`

| Export              | Nature    | Ce que c'est                      |
| ------------------- | --------- | --------------------------------- |
| `ILiveAudioEvents`  | interface | Les événements du pont            |
| `ILiveAudioOptions` | interface | Réglages de {@link openLiveAudio} |
| `ILiveAudioStats`   | interface | Ce que le pilote a vu             |

### `@nodefony/media/web/container/waveform`

| Export             | Nature    | Ce que c'est                  |
| ------------------ | --------- | ----------------------------- |
| `IWaveformOptions` | interface | Réglages du calcul d'une onde |
