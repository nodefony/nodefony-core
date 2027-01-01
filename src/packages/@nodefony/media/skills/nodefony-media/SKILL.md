---
name: nodefony-media
metadata:
  version: 1.0.0
description: >
  Son, image et conteneurs d'une application Nodefony, au navigateur et au serveur, par
  `@nodefony/media` plutôt qu'hls.js, un AudioContext, un relais HLS ou un MP4 écrits à la main.
  À charger AVANT de brancher un son, un lecteur, une console ou une piste, avant de servir un
  direct ou un enregistrement (services `MediaLiveService`, `MediaRecordingsService`), avant
  d'enregistrer une prise, d'envoyer l'image vers un écran ou de recevoir la télévision. Mène par
  BESOIN à la bonne façade, donne des recettes compilées, ce qui rate sans un message (geste,
  autoplay, CORS, CSP, PAFF) et l'outil qui le prouve. Déclencheurs : "pas de son", "vumètre",
  "langue audio", "console de mixage", "mix-minus", "lecteur vidéo", "nodefony-player",
  "hls.js", "servir un direct", "compter les spectateurs", "relire un
  enregistrement", "la vidéo ne se lit pas", "zap lent", "PAFF", "AudioContext", "binaural", 
  "conteneur MP4", "sous-titres", "codec audio", "prise MP4", "second écran",
  "multiview", "mélangeur d'images", "RTSP", "clé TNT".
---

# nodefony-media — le son, l'image et les conteneurs par `@nodefony/media`

> 🧭 **Arrivé ici directement ? Charge aussi `nodefony-dev`** (la conduite commune). Le reste de
> la lib cliente (noyau client, socket, connexion) : `nodefony-client`. Pour VOIR et mesurer
> l'écran qui joue : `nodefony-browser`.

> **Maintenance** : vérité courante, jamais un journal ; éditer en place, l'historique est dans
> `git log`. Cette page est un INDEX : le détail vit dans `references/`, une seule fois. Chaque
> bloc `ts` du skill est compilé par la suite du module, chaque nom d'API cité y est confronté au
> code. En cas d'écart, les types installés (`node_modules/@nodefony/media/dist/`, fichiers
> `.d.ts`) gagnent, et la page se corrige.

## 1. Où tu es — deux lecteurs

| Tu es…                                                    | Tu as                                                                  | Les outils                                                             |
| --------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| dans une **application** qui a installé `@nodefony/media` | les types (`dist/*.d.ts`), ce skill, ses scripts — **pas** les sources | `node_modules/@nodefony/media/skills/nodefony-media/scripts/`          |
| dans le **module** lui-même (tu développes la lib)        | les sources, `tests/`, les bancs                                       | les mêmes, plus ceux de `tests/` ([`outils.md`](references/outils.md)) |

Vérifie d'abord que le module est installé et déclare ses entrées (`exports` de
`node_modules/@nodefony/media/package.json`) : sans lui, ce skill décrit une lib que l'application
n'a pas — l'installer, ou monter le framework (`nodefony-upgrade`), avant d'écrire une ligne.

Les pages pour les PERSONNES (mode d'emploi, son, image, serveur) sont dans
`node_modules/@nodefony/media/docs/`, en anglais sous `docs/en/`, sans leurs images : à citer quand on
te demande une explication, ce skill restant ta référence pour écrire le code.

Vérifie aussi le `tsconfig.json` : `moduleResolution: "Bundler"`, celui des applications générées. Sous
`NodeNext`, les types des paquets Nodefony ne se résolvent pas et, avec `skipLibCheck`, toute l'API
devient `any` **sans erreur** : le code « compile » sans être vérifié. Ne redéclare jamais les types
de la lib à la main pour contourner.

## 2. Quand m'utiliser — et quand passer la main

| Besoin                                                                  | Où                              |
| ----------------------------------------------------------------------- | ------------------------------- |
| brancher, mesurer, mixer du son dans le navigateur                      | **ici** (§ 4, § 5, § 6)         |
| lire un HLS ou un MP4 : relances, langue, différé, sous-titres          | **ici** (§ 4 « Lire »)          |
| servir un direct ou un enregistrement sans qu'un lecteur le refuse      | **ici** (§ 4 « Servir »)        |
| mélanger des images, enregistrer une prise, sortir sur un écran         | **ici** (§ 4 « L'image »)       |
| vérifier un fichier, un segment, un manifeste, une source RTSP          | **ici** (§ 7, § 8)              |
| le noyau client, la socket, la connexion, les liaisons React/Vue/Svelte | `nodefony-client`               |
| ouvrir l'écran dans un navigateur piloté, lire sa console, le mesurer   | `nodefony-browser`              |
| faire passer des octets audio sur la socket                             | `nodefony-add-realtime-binary`  |
| un canal temps réel pour piloter la lecture à distance                  | `nodefony-add-realtime-channel` |
| réserver un flux aux personnes habilitées                               | `nodefony-protect-route`        |
| un symptôme sans cause connue (404, 403, erreur au journal)             | `nodefony-troubleshoot`         |

## 3. Les entrées — chacune ne pèse que ce qu'elle contient

Toutes sous `@nodefony/media/…`. **Isomorphe** : Node ET navigateur, ni DOM ni Node. Détail de
chaque export : la page indiquée, sous `references/api/` (index : [`api.md`](references/api.md)).

| Entrée                                                        | Nature                      | Contient                                                                                                   | Page                       |
| ------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------- |
| `@nodefony/media` (racine)                                    | serveur Nodefony            | le module, `MediaLiveService`, `MediaRecordingsService`                                                    | `nodefony.md`              |
| `…/model`                                                     | isomorphe                   | types, unités, loi des faders, politique par `kind`, LUFS, pistes et langues                               | `model.md`                 |
| `…/format`                                                    | isomorphe, octets           | manifestes HLS, MPEG-TS, segment d'entrée, en-têtes H.264, PAFF                                            | `format.md`                |
| `…/format/core`, `…/format/mp4/demux`, `…/format/mp4/mux`     | isomorphe, octets           | le contrat des conteneurs (`IByteSource`), `Mp4Demuxer`, `Mp4Muxer`                                        | `format-mp4.md`            |
| `…/record`                                                    | isomorphe + Fetch           | `segmentRecorder` : segments et manifeste HLS déposés ailleurs                                             | `format-mp4.md`            |
| `…/server`                                                    | isomorphe + Fetch           | `createHlsAssistant`, `createHlsLiveRelay`, `createTsLive`, `openTsVod`                                    | `server.md`                |
| `…/web`                                                       | navigateur                  | service, session, moteur, console, points de mesure, périphériques, vumètres                               | `web.md`, `web-console.md` |
| `…/web/player`, `…/web/player/element`                        | navigateur                  | `createPlayer`, `<nodefony-player>`                                                                        | `web-player.md`            |
| `…/web/video`                                                 | navigateur (WebGL)          | `deinterlace` : désentrelacement `bwdif` sur le GPU                                                        | `web-video.md`             |
| `…/web/spatial`, `…/spatial/ui`, `…/spatial/ku100`            | navigateur ; géométrie pure | placement, binaural, 5.1/7.1 ; la fenêtre de placement ; le décodeur `KU100`                               | `web-spatial.md`           |
| `…/web/capture`                                               | navigateur (WebCodecs)      | `createMp4Capture` : une prise MP4 (son, image, sous-titres)                                               | `web-capture.md`           |
| `…/web/container`, `…/container/live`, `…/container/waveform` | navigateur (WebCodecs)      | un fichier comme source, le son d'un direct MSE décodé, l'onde                                             | `web-container.md`         |
| `…/web/mixer`, `…/web/clock`                                  | navigateur (WebGL)          | `createMixer` : le compositeur d'images ; `createRegie` : le temps de la régie                             | `web-mixer.md`             |
| `…/web/screens`                                               | navigateur                  | `openScreens` : l'image et le son vers un écran, multiview, grille                                         | `web-screens.md`           |
| `…/web/sources`                                               | navigateur                  | `createSources` : radio, HLS, micro, caméra, partage, fichier, lecteur embarqué                            | `web-sources.md`           |
| `…/switcher`                                                  | isomorphe                   | l'état d'une régie d'images : `Switcher`, `Director`, le son qui suit l'image                              | `switcher.md`              |
| `…/generate`                                                  | isomorphe                   | mire, PLUGE, son d'alignement, bruits, amorce                                                              | `generate.md`              |
| `…/testing`                                                   | isomorphe                   | signaux de référence et mesures, pour les tests                                                            | `testing.md`               |
| `…/runtime`                                                   | navigateur, expérimental    | `compileWasm`, `addProcessor`, `createAudioKernel` : WebAssembly et processeurs audio sous une CSP stricte | `web.md`                   |

- **Le serveur n'importe jamais `…/web`, `…/web/video` ni `…/web/player`** ; `…/model` lui donne
  le même vocabulaire que le navigateur, `…/web/spatial` se charge sans DOM pour vérifier une scène.
- **Ne réexporte pas les entrées d'un module commun** : un lecteur audio paierait le compositeur.
  `hls.js` s'installe avec le module (dépendance `^1.7.4`) et n'est chargé qu'au premier lecteur
  qui en a besoin : ne l'installe pas, ne l'importe pas toi-même.
- **`…/format` travaille sur des `Uint8Array`**, jamais un `Buffer` ni un fichier. Plusieurs
  fonctions **réécrivent leur tampon en place** (`prepareEntry`, `entrySegment`, `alignAdts`,
  `nullPacket`) : leur donner une copie si l'original doit rester intact.
- **Aucun framework d'interface** : `<nodefony-player>` est un Web Component, la même balise dans
  tous les fronts ([`api/web-player.md`](references/api/web-player.md) « Dans chaque front »).

## 4. Quel besoin → quelle façade

**Tu vas écrire du code : ouvre d'abord [`recettes.md`](references/recettes.md)**, sa table mène à la
recette compilée la plus proche ; copie-la, puis adapte. Sinon, trouve ta ligne et ouvre SA page, pas
les autres. Une page de la colonne est dans `references/api/`,
sauf `recettes.md`, `lecteur.md`, `video.md`, `reception.md` et `pieges.md`, dans `references/`.

### Le son du navigateur — `…/web`

| Tu veux…                                                                | La façade                                                                                        | Page                |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------- |
| le son d'un `<video>`/`<audio>` : vumètre, spectre, LUFS, normalisation | `composeMedia(kernel)` → `media.audio`, `media.meters` (§ 5)                                     | `web.md`            |
| l'intensité en LUFS d'un élément                                        | `media.audio.watchLoudness(true)`, événements `onLoudness` et `onLoudnessStatus`                 | `web.md`            |
| proposer les langues (VF, VO, audiodescription)                         | `trackLabel`, `preferredTrack`, `parseAudioRenditions`                                           | `model.md`          |
| basculer entre programmes en fondu ; écouter en contrôle                | `createProgramSelector` ; `createMonitor`                                                        | `web.md`            |
| savoir si quelqu'un parle ; enregistrer un mix                          | `createVoiceActivityTap` ; `createRecorderTap`                                                   | `web.md`            |
| lister micros et caméras, en changer en direct, écouter avant           | `listVideoDevices`, `watchDevices`, `openCamera` ; `channel.replaceInput`, `desk.audition`       | `web.md`            |
| un routage à toi                                                        | `createAudioEngine` → `attachSource`, `createBus`, `connect`                                     | `web.md`            |
| une console : tranches, sous-groupes, auxiliaires, solo PFL/AFL         | `createConsole(graph)` → `addChannel(id, { node, kind })`                                        | `web-console.md`    |
| un retour sans sa propre voix (N-1)                                     | `desk.createMixMinus(id, { from, exclude })`                                                     | `web-console.md`    |
| envoyer le mix ailleurs (WebRTC, enregistreur)                          | `desk.addOutput(id, { source: "master", destination: { kind: "stream" }, format: "stereo" })`    | `web-console.md`    |
| retarder, couper, mesurer le programme                                  | `addOutput` vers `{ kind: "context" }` → `delay`, `fader`, `mute`, `openMeter`                   | `web-console.md`    |
| un retour sur des canaux de la carte, calé                              | `addOutput` vers `{ kind: "context", channels: [2, 3] }` → `aligned`                             | `web-console.md`    |
| baisser la musique quand quelqu'un parle                                | `await desk.channel(id).duck({ by: ["mic"], depthDb: 12 })` — tranche `music`, `depthDb` positif | `web-console.md`    |
| diffuser ou enregistrer ailleurs (WHIP, un service à toi)               | `loadDelivery`                                                                                   | `web-console.md`    |
| un traitement à toi dans une tranche ; compresseur, limiteur            | les inserts ; `loadDynamics`                                                                     | `web-console.md`    |
| accélérer un calcul en WebAssembly (wasm, Rust, SIMD)                   | presque toujours **non**, mesuré : lis la page avant d'écrire                                    | `../webassembly.md` |
| une source 5.1 ou 7.1 qui garde ses canaux                              | `addChannel(id, { node, kind: "music", layout: "5.1" })`                                         | `web-console.md`    |
| une console spatialisée (casque, 5.1, 7.1)                              | `createConsole(graph, { spatial: consolePlacement })` → `listen`                                 | `web-spatial.md`    |
| placer une tranche autour de l'auditeur, au-dessus, étendue             | `channel.place({ azimuth, elevation, width })` ; `channel.diffuse`                               | `web-spatial.md`    |
| le casque en binaural                                                   | `listen({ mode: "binaural" }, { decoder: KU100 })` — `KU100` par `import()`                      | `web-spatial.md`    |
| le casque de la régie pendant que la salle reste en enceintes           | `addOutput(id, { source: "monitor", format: "binaural", decoder: KU100, … })` — une SORTIE       | `web-spatial.md`    |
| la fenêtre où l'on glisse les sources                                   | `createPlacementController`                                                                      | `web-spatial.md`    |
| brancher radio, HLS, micro, caméra, partage, fichier, lecteur d'un site | `createSources(host, { … })` → `openStrip` ; `embedDriver`                                       | `web-sources.md`    |
| changer la source d'une tranche sans perdre ses réglages                | `strip.setInput({ source })` ; `source.load(ask)`                                                | `web-sources.md`    |
| un fichier MP4 comme source (chaque piste une tranche), son onde        | `openContainerSource` ; `computeWaveform`                                                        | `web-container.md`  |
| le son d'un direct MSE décodé à côté de l'élément (Safari)              | `openLiveAudio`                                                                                  | `web-container.md`  |

### Lire — `…/web/player`, `…/web/video`

| Tu veux…                                                            | La façade                                                                                  | Page / détail                            |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------- |
| lire un HLS (direct, VOD) ou un MP4 : relances, langue, plein écran | `defineNodefonyPlayer()` puis `<nodefony-player src live>` ; sans élément : `createPlayer` | `recettes.md` § 2, `lecteur.md` « Lire » |
| mettre le direct en pause sans qu'il reparte au direct              | `options = { timeshift: 60 }`                                                              | `lecteur.md` « Lire »                    |
| savoir où passe le temps d'un zap ; pas d'écran noir au zap         | `state.timeline` ; attribut `keep-frame`                                                   | `lecteur.md`, `video.md` « Le direct »   |
| des sous-titres : les montrer, les écrire                           | `state.textTracks`, `setTextTrack` ; à l'écriture : la piste texte du `Mp4Muxer`           | `web-player.md`, `format-mp4.md`         |
| dire au serveur si ce navigateur décode le PAFF                     | `probePaff({ init, segment, mime })` → attribut `paff`                                     | `web-player.md`                          |
| désentrelacer une `<video>` à l'écran                               | `deinterlace(video, canvas, { onFailure })` ; `el.canvasRenderer`                          | `web-video.md`                           |
| un guide, un menu par-dessus le lecteur (télécommande)              | —                                                                                          | `lecteur.md` « Par-dessus le lecteur »   |

### Servir — le module, `…/server`, `…/format`

| Tu veux…                                                           | La façade                                                                         | Page                        |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------- | --------------------------- |
| **servir un direct** : relance, spectateurs comptés, arrêt à vide  | `MediaLiveService` — `respond`, `open`, `touch`, `lives`, `stop`                  | `nodefony.md`               |
| **relire des enregistrements TS** en HLS, réparés pour Chrome      | `MediaRecordingsService` — `respond`                                              | `nodefony.md`               |
| les mêmes, hors Nodefony ou à la main                              | `createHlsLiveRelay`, `createHlsAssistant` → `respond` ou `handle(request)`       | `server.md`                 |
| servir une diffusion TV reçue en TS, sans ffmpeg                   | `createRtpOrder` puis `createTsLive`                                              | `server.md`, `reception.md` |
| un fichier du serveur comme source ou cible d'octets               | `fileByteSource`, `fileByteSink`                                                  | `server.md`                 |
| déposer segments et manifeste ailleurs (stockage objet)            | `segmentRecorder`                                                                 | `format-mp4.md`             |
| le manifeste principal : langues, audiodescription, variantes      | `masterPlaylist` ; `DESCRIBES_VIDEO`                                              | `format.md`                 |
| relire un TS sans le remuxer                                       | `planSegments` → `vodPlaylist`                                                    | `format.md`                 |
| relancer un encodeur sans casser la numérotation                   | `nextSequence`, `countSegments`                                                   | `format.md`                 |
| entrer dans un enregistrement après un déplacement                 | `entryKeys` → `prepareEntry` → `entrySegment`                                     | `format.md`                 |
| rendre un segment TS décodable seul ; juger une image I            | `psiOf`, `videoPidOf` ; `isCleanEntry(splitNals(…))`, `planEntry`, `patchedBytes` | `format.md`                 |
| savoir si un flux est en trames séparées (PAFF) ; fMP4 pour WebKit | `hasFieldPictures` ; `readPaffTrack`, `mergePaffSegment` (**pas** Chrome)         | `format.md`                 |
| réparer la saccade des segments fMP4 d'ffmpeg                      | `repairFirstDate` (`createHlsLiveRelay` le fait déjà)                             | `format.md`                 |

Un fichier média entier se sert par `this.renderMediaStream(file)` du contrôleur (plages → `206`),
jamais par un flux écrit à la main. Et **sonde la source AVANT d'écrire la commande d'encodage**
(`probe.mjs`, § 8) : chaque refus se détecte en une commande, et coûte une demi-journée sinon.

### Les conteneurs — `…/format/core`, `…/format/mp4/*`

Un **conteneur MP4** range des pistes ; un **codec audio** ou vidéo les compresse. Ces entrées ouvrent
et fabriquent des conteneurs, jamais un codec.

| Tu veux…                                                       | La façade                                                                      | Page            |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------ | --------------- |
| savoir ce que contient un MP4 (pistes, codecs, durée, langues) | `await new Mp4Demuxer(source).open()` → `tracks`, `durationS`, `tags`, `notes` | `format-mp4.md` |
| les échantillons d'une piste, à donner à WebCodecs             | `demuxer.samples({ tracks: [id] })` ; `track.config` → `decoder.configure()`   | `format-mp4.md` |
| se placer à un instant                                         | `await demuxer.seek(s)`                                                        | `format-mp4.md` |
| un tampon en mémoire comme source                              | `bytesSource(bytes)`                                                           | `format-mp4.md` |
| écrire un MP4 fragmenté (prise, export)                        | `new Mp4Muxer(sink)` → `addTrack`, `start`, `write`, `finish`                  | `format-mp4.md` |

### L'image — `…/web/mixer`, `…/switcher`, `…/generate`, `…/web/capture`, `…/web/screens`

| Tu veux…                                                                | La façade                                                                          | Page                                            |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------- |
| mélanger des sources d'images en une antenne (CUT, AUTO, volet)         | `createMixer` ; l'état : `Switcher`, `Director`                                    | `web-mixer.md`, `switcher.md`                   |
| plusieurs sources dans une image (cases, incrustation)                  | `layoutLayers`, `compose`                                                          | `web-mixer.md`                                  |
| le son qui suit l'image (AFV)                                           | `followImage`, `afvDefault`                                                        | `switcher.md`                                   |
| une source d'image figée (le secours), l'écran PRÊT                     | `mixer.on("fault")`, `mixer.showPreview(canvas)`                                   | `web-mixer.md`                                  |
| une mire et son son d'alignement ; régler un écran ; un bruit           | `colorBarsSource`, `lineup` ; `plugeSource` ; `calibrationNoise`                   | `generate.md`, `pieges.md` « Sources générées » |
| une amorce 10 → 0 vers un instant (flash + blip)                        | `countdownSource`, `blip`, `mixer.arm`                                             | `web-mixer.md`                                  |
| le temps de la régie, à l'image près                                    | `createRegie`                                                                      | `web-mixer.md`                                  |
| enregistrer une prise MP4 : son, image, sous-titres                     | `createMp4Capture`                                                                 | `web-capture.md`                                |
| l'antenne ou le PRÊT en plein écran sur un écran, avec son son          | `openScreens()` → `screens.output({ id, screen, image, sound })` ; `followPreview` | `web-screens.md`                                |
| une tranche seule sur un écran ; un multiview ; une grille dans la page | `screens.output` ; `screens.multiview` ; `mountGrid`                               | `web-screens.md`                                |
| caler le son d'un écran sur son image                                   | `out.calibrate(ms)` → `out.sync`                                                   | `web-screens.md`                                |

## 5. Le geste — tout commence là

```ts
import { MediaRouteError, composeMedia } from "@nodefony/media/web";

// UN service par page, dans un module partagé (ou `composeMedia(kernel)` avec le kernel client).
export const media = composeMedia(null);

/** À appeler DANS un gestionnaire de clic : hors geste, le contexte reste suspendu. */
export async function attachSound(
  video: HTMLVideoElement,
): Promise<string | null> {
  const state = await media.audio.engine.session.unlock(); // ne lève jamais
  if (state !== "running") return state; // pas de son : redemander un geste
  try {
    media.audio.attach(video, "mse"); // APRÈS que le lecteur a posé sa source
    return null;
  } catch (e) {
    if (e instanceof MediaRouteError) return e.reason; // le son reste direct, sans mesure
    throw e;
  }
}
```

La recette entière (invite, vumètre, démontage), les transports `"mse"`, `"cors"`, `"native"` et
chaque refus : [`references/recettes.md`](references/recettes.md) § 1. Les règles que le compilateur
ne dit pas :

- **Ne crée jamais ton propre `AudioContext`.** Un élément n'a qu'UNE source Web Audio dans sa
  vie : un second contexte le rend muet. Le contexte est `media.audio.engine.session.context`.
- **`composeMedia(null)` crée un service NEUF à chaque appel** : une fois, dans un module, et
  `await media.audio.close()` en quittant. Avec un kernel, il rend toujours le même.
- **`engine.graph` vaut `null` avant le premier `unlock()`** : `createConsole(graph)` se
  construit DANS le geste, jamais au chargement du module.
- **`kind` est obligatoire** (`"voice" | "music" | "broadcast"`) et décide des traitements permis ;
  `broadcast` n'accepte que mesure, fader et mute (`MediaPolicyError` sinon).
- **Une sortie en flux est MONO par défaut** : demander `format: "stereo"`.
- **Les points de mesure à worklet sont asynchrones et peuvent lever** (`createLoudnessTap`,
  `createVoiceActivityTap`, `createPeakBank`) : `await`, et un `try` qui laisse l'écran vivre.
- **`<nodefony-player>` ne lance rien sans `autoplay`**, et avec lui un refus du navigateur est
  avalé : quand le son compte, appeler `play()` soi-même (`recettes.md` § 2).
- **`IByteSource.read(offset, length)`** : le second nombre est une LONGUEUR, pas une fin.

Les autres règles (sorties, casque de la régie, horloge, libellés de piste) :
[`references/pieges.md`](references/pieges.md) « Service, console et sorties son ».

## 6. Ce qui rate SANS UN MESSAGE

Les plus fréquents ; la table entière et chaque domaine : [`references/pieges.md`](references/pieges.md).

| Symptôme                                               | Cause                                                                   | Le geste                                                                                 |
| ------------------------------------------------------ | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| silence, aucune erreur                                 | source d'une autre origine sans CORS                                    | `crossOrigin = "anonymous"` AVANT `src`, en-têtes CORS au serveur, transport `"cors"`    |
| écran noir avec un lecteur MSE                         | CSP : `media-src` sans `blob:`                                          | ajouter `blob:` à `media-src`                                                            |
| muet ou vide en production seulement                   | CSP : hôte du flux absent de `media-src` ou de `connect-src`            | ajouter l'hôte ; lire le refus dans la console du navigateur                             |
| LUFS en `failed`, vumètres en repli                    | worklet refusé : page HTTP hors `localhost`, ou CSP                     | servir en HTTPS ; lire la directive refusée dans la console                              |
| **image figée** après « activer le son »               | Chrome met en PAUSE une vidéo dont le son est rendu sans geste RÉEL     | `play()` soi-même ; sur `NotAllowedError` : muet, puis un bouton (`recettes.md` § 2)     |
| `autoplay` posé, rien ne joue                          | le lecteur avale le refus                                               | appeler `play()` soi-même                                                                |
| **l'image se fige**, `paused === false`                | contexte suspendu alors qu'une vidéo y est branchée                     | ne jamais `suspend()` un contexte qui porte une vidéo affichée                           |
| élément muet après `release()`                         | `release()` suspend le contexte                                         | `unlock()` puis `attach()` ; pour rendre le son direct sans suspendre : `detach()`       |
| pas de vumètre avec le lecteur natif                   | HLS natif (Safari) : son hors de portée de Web Audio                    | transport `"native"`, attraper `native-hls` ; ou `openLiveAudio` (`web-container.md`)    |
| la vidéo ne se lit pas dans Chrome                     | PAFF en fMP4, HE-AAC, pas d'image IDR                                   | `probe.mjs` sur la source (§ 7), puis `lecteur.md` « Ce que les lecteurs refusent »      |
| le direct se coupe après quelques dizaines de secondes | personne n'a `touch`é le direct, ou l'encodeur s'est tu                 | `MediaLiveService` : `viewer` dans l'adresse, `respond` à chaque requête (`nodefony.md`) |
| sous-titres absents d'un MP4, sans erreur              | serveur sans plages (`206`), ou `Content-Range` non exposé hors origine | `renderMediaStream` ; `Access-Control-Expose-Headers: Content-Range`                     |

- **Ne déduis jamais casque ou haut-parleurs du libellé d'un périphérique**, et **l'écoute ne
  demande jamais le micro** (`revealDevices()` l'OUVRE : sur demande explicite seulement).
- **Démontage** : par les méthodes de la lib (`removeChannel`, `remove()`, `dispose()`),
  idempotentes — jamais `disconnect()` à la main.
- **Rechargement à chaud (HMR)** : après une modification du module média, rechargement complet de
  la page, puis un nouveau geste.
- **Dans un composant** (Svelte, Vue, React) : le service vit dans un module, pas dans le
  composant ; les niveaux se dessinent dans un canvas (`createMeterPainter`), jamais un état
  réactif mis à jour à chaque image.
- **Avant de toucher à un domaine, lis SA section de `pieges.md`** : spatialisation, conteneurs,
  capture, mélangeur d'images, sources générées, appareils, sources, sorties vers un écran, entrée
  dans un direct diffusé, inserts.

## 7. Diagnostic — du symptôme à la cause

Les scripts sont dans `node_modules/@nodefony/media/skills/nodefony-media/scripts/` ; ici `<scripts>`.

| Symptôme                                     | Commande                                                      | Ce qu'on lit → la cause                                     | Le geste                                                                                        |
| -------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| la vidéo ne se lit pas, ou pas partout       | `node <scripts>/probe.mjs <source>`                           | `warnings` : PAFF, entrelacé, sans IDR, codec à risque      | le geste est dans chaque `warning` ; `video.md`                                                 |
| image figée ou refus après un déplacement    | `node <scripts>/decode-check.mjs <segment d'entrée> --strict` | `ok: false` : le segment ne se décode pas seul (GOP ouvert) | attribut `entry` + l'assistant (`prepareEntry`) ; `pieges.md` « Entrer dans un direct diffusé » |
| le lecteur boucle, s'arrête, saute en direct | `node <scripts>/hls-check.mjs <index.m3u8> --live 2`          | `findings` : la règle RFC 8216 violée                       | `createHlsLiveRelay`, `nextSequence` ; `lecteur.md` « Servir un direct »                        |
| un lecteur natif saccade sur du fMP4         | `node <scripts>/fragment-dates.mjs <segments…>`               | des dates en double                                         | `repairFirstDate`                                                                               |
| un vumètre ou un LUFS paraît faux            | `node <scripts>/levels.mjs <fichier son>`                     | l'étalon ffmpeg (crête, RMS, LUFS)                          | comparer sur le MÊME fichier ; `mesures.md` « Étalonner »                                       |
| une source RTSP se coupe après un temps      | `node <scripts>/rtsp-probe.mjs <rtsp://…> --keepalive 0`      | l'instant du premier silence : le délai réel de session     | un signe de vie plus fréquent ; `reception.md`                                                  |
| des images manquent dans une prise           | coller `page-frames.js`, puis `take-steps.js`                 | `missed`, puis l'étage où le compte décroche                | `mesures.md` « Juger une prise »                                                                |
| zap lent                                     | `state.timeline` du lecteur (ms par étape)                    | manifeste, premier segment, décodeur ou première image      | `video.md` « Le direct » ; télévision : `reception.md`                                          |
| pas de son, vumètre plat                     | `e.reason` de `MediaRouteError` ; la console du navigateur    | `not-cors`, `native-hls`, `not-ready`, refus CSP            | § 6                                                                                             |
| un son abîmé                                 | `node <scripts>/decode-check.mjs <source> --audio`            | abîmé dès la source, ou seulement dans le lecteur           | écouter un décodage ffmpeg AVANT d'accuser le lecteur                                           |

## 8. Prouver que c'est fait

```bash
node node_modules/@nodefony/media/skills/nodefony-media/scripts/probe.mjs recording.ts
node node_modules/@nodefony/media/skills/nodefony-media/scripts/decode-check.mjs segment.ts --strict
node node_modules/@nodefony/media/skills/nodefony-media/scripts/hls-check.mjs https://media.example/live/index.m3u8 --live 2
node node_modules/@nodefony/media/skills/nodefony-media/scripts/levels.mjs voice.wav
```

JSON sur la sortie standard ; code `0` : mesuré (lire `warnings`), `1` : un défaut, `2` : mauvais
usage ou outil absent. ffmpeg et ffprobe dans le PATH, ou `NF_FFMPEG_PATH` et `NF_FFPROBE_PATH`. Sur un
direct, borne toujours la lecture (`--duration`, `--frames`). Chaque outil — la question, la
commande, ce qu'on lit, ses pièges : [`references/outils.md`](references/outils.md).

- **Un vumètre qui bouge ne prouve pas le son** : écouter, sur la cible.
- **Un test de fondu doit tomber** si l'on remplace la rampe par un saut
  ([`references/mesures.md`](references/mesures.md) « Prouver sous Node et au navigateur »).
- **Un chiffre de performance ne vaut que par son protocole** : `mesures.md` avant de mesurer.

## 9. Les normes

Une affirmation sur un format se vérifie dans sa norme, **jamais « parce que ffmpeg fait comme
ça »** : chaque choix cite sa norme et sa section ; ce qui ne repose que sur un texte non lu se
marque « non vérifié », et un **constaté** sur un flux réel ne se présente jamais comme une règle.
Index et copies hors ligne (`references/rfc/`, `references/w3c/`, `references/mpeg/`) :
[`references/normes.md`](references/normes.md).

## 10. Hors de la lib

- **Décoder, encoder** : la lib ne contient AUCUN codec. Le décodage est celui du navigateur — la
  `<video>`, ou WebCodecs que `…/web/container` et `…/web/container/live` pilotent pour rendre
  des échantillons et des images décodés ; l'encodage d'une prise aussi (`…/web/capture`). Au
  serveur : ffmpeg, lancé par l'application ([`references/ffmpeg.md`](references/ffmpeg.md)). Pas
  de DASH, de DRM, ni de décodeur de secours (`video.md` « Un décodeur à soi »).
- **Autres conteneurs** (Matroska/WebM, WAV, Ogg, MPEG-TS hors HLS) : pas encore.
- **Recevoir le signal** (SRT, RTMP, diffusion) et lancer l'encodeur : à l'application — le
  service tient le reste (relance, spectateurs, arrêt à vide). LL-HLS : pas encore.
- **H.265, AV1, MPEG-2 vidéo, FMO** dans le flux : `…/format` ne lit que du H.264 de diffusion
  ordinaire. Dans un MP4, `…/format/mp4/*` porte la piste de tous les codecs de sa table, sans
  lire leur flux.
- **Une façade de conférence** : pas livrée (ne cherche pas `createConference`). La sélection des
  orateurs est côté serveur (SFU, RFC 6464) ; la téléphonie (DTMF, SIP) n'est pas l'affaire d'un
  onglet.
- **Pas encore** : le signal d'identification des canaux, l'enregistrement de scène.
- **La détection automatique casque / haut-parleurs** : aucune API ne la permet.

## 11. Les références — n'ouvre que celle qu'il te faut

| Fichier (sous `references/`)                    | Ouvre-le QUAND                                                                                                    |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| [`recettes.md`](references/recettes.md)         | tu vas écrire du code : geste et vumètre, lecteur HLS, console, et où sont les autres recettes                    |
| [`api.md`](references/api.md)                   | tu cherches un export ou une signature : l'index mène à la page de SON entrée                                     |
| [`api/nodefony.md`](references/api/nodefony.md) | tu sers un direct ou des enregistrements depuis Nodefony : configuration, services, contrôleur                    |
| [`pieges.md`](references/pieges.md)             | AVANT de toucher à un domaine ; ou devant un symptôme sans message                                                |
| [`outils.md`](references/outils.md)             | tu dois constater, mesurer ou prouver : quel outil, quelle commande, comment lire le résultat                     |
| [`lecteur.md`](references/lecteur.md)           | `<nodefony-player>` en détail, un menu par-dessus, ce que les lecteurs refusent, servir                           |
| [`video.md`](references/video.md)               | une vidéo refusée, entrelacée, PAFF, un direct lent ; hls.js à la main                                            |
| [`reception.md`](references/reception.md)       | recevoir la télévision (box, clé TNT, IPTV, RTSP) — en entier, **avant toute recherche**                          |
| [`ffmpeg.md`](references/ffmpeg.md)             | écrire une commande ffmpeg : encoder un direct, découper, sonder                                                  |
| [`gstreamer.md`](references/gstreamer.md)       | la chaîne est en GStreamer                                                                                        |
| [`mesures.md`](references/mesures.md)           | AVANT d'annoncer un chiffre : protocole, étalonnage, bancs, juger une prise                                       |
| [`webassembly.md`](references/webassembly.md)   | AVANT d'écrire du WebAssembly (wasm, Rust, SIMD) : ce qui a été mesuré, où il ne gagne rien, le seul cas qui paie |
| [`bs2127.md`](references/bs2127.md)             | le rendu 5.1/7.1 d'une source placée (ITU-R BS.2127)                                                              |
| [`normes.md`](references/normes.md)             | une affirmation sur un format : la norme, la section, la copie hors ligne                                         |
