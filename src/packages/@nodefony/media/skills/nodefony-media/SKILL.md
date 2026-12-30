---
name: nodefony-media
metadata:
  version: 0.29.0
description: >
  Son, image et conteneurs d'une application Nodefony, au navigateur et au serveur, par
  `@nodefony/media` plutôt qu'hls.js, un AudioContext ou un MP4 écrits à la main : lecteur
  `<nodefony-player>` (HLS ou fichier MP4, langue, sous-titres, différé, télécommande), assistant
  serveur (enregistrement TS, relais du direct), vumètre et LUFS, console (solo, mix-minus,
  ducking), spatialisation (casque, 5.1, 7.1), lecture et écriture MP4 sans décoder, un fichier
  comme source de la console, le son d'un direct MSE décodé à côté de l'élément (Safari), l'image et
  le son vers un écran (plein écran, multiview, grille de vignettes, calage). Dit ce qui rate sans un message (geste, autoplay, CORS, PAFF) et le
  prouve. À charger AVANT de brancher un son, un lecteur ou une piste, ou de servir une vidéo.
  Déclencheurs : "pas de son", "son muet", "vumètre", "LUFS", "langue audio", "console de mixage",
  "mix-minus", "ducking", "lecteur vidéo", "nodefony-player", "hls.js", "servir du HLS", "la vidéo
  ne se lit pas", "zap lent", "PAFF", "AudioContext", "spatialisation", "binaural", "HRTF", "5.1", "7.1",
  "fichier MP4", "conteneur MP4", "sous-titres", "codec audio", "WebCodecs", "second écran",
  "sortie HDMI", "multiview", "galerie de vignettes", "synchro son image".
---

# nodefony-media — le son du navigateur par la lib, la vidéo sans refus

> 🧭 **Arrivé ici directement ? Charge aussi `nodefony-dev`** (la conduite commune). Pour VOIR et
> mesurer l'écran qui joue, `nodefony-browser`.

> **Maintenance** : vérité courante, jamais un journal. Éditer en place ; historique = `git log`
> (celui de la lib ET de cette page remonte avant leur arrivée dans le paquet : importé, jamais
> recopié — `git log --follow` sur un fichier, `git blame` pour une ligne).
> Les signatures de cette page sont relevées sur le source de la lib : en cas d'écart, les types
> installés (`node_modules/nodefony/`, fichiers `.d.ts`) gagnent et cette page se corrige.

## 1. Quand m'utiliser — et quand passer la main

| Besoin                                                                | Où                                     |
| --------------------------------------------------------------------- | -------------------------------------- |
| brancher, mesurer, mixer du son dans le navigateur                    | **ici** (§ 2 à § 5)                    |
| lire un HLS (direct, VOD) : relances, langue, différé, télécommande   | **ici** (§ 6 « Lire »)                 |
| servir de la vidéo ou du son en HLS, sans qu'un lecteur le refuse     | **ici** (§ 6, `references/lecteur.md`) |
| vérifier un fichier, un segment, un manifeste avant de le servir      | **ici** (§ 7, les scripts)             |
| ouvrir l'écran dans un navigateur piloté, lire sa console, le mesurer | `nodefony-browser`                     |
| faire passer des octets audio sur la socket                           | `nodefony-add-realtime-binary`         |
| un canal temps réel pour piloter la lecture à distance                | `nodefony-add-realtime-channel`        |
| réserver un flux aux personnes habilitées                             | `nodefony-protect-route`               |
| un symptôme sans cause connue (404, 403, erreur au journal)           | `nodefony-troubleshoot`                |

**Ordre de lecture selon la tâche** — ne lis que ta ligne :

| Tâche                                                                                  | Lire, dans l'ordre                                                                                          |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| un lecteur vidéo HLS dans une page                                                     | § 6 « Lire », § 5, puis [`references/api.md`](references/api.md) « Lecteur vidéo »                          |
| le son d'un lecteur (vidéo ou radio) : vumètre                                         | § 4, § 5, puis `references/api.md` « Lecteur »                                                              |
| désentrelacer une vidéo dans le navigateur                                             | `references/lecteur.md` « Au client », puis `references/api.md` « `@nodefony/media/web/video` »             |
| une console, une écoute de contrôle, un mix-minus                                      | § 3, § 4, puis `references/api.md` « Console » — et § 7 avant de dire « fait »                              |
| relire un enregistrement TS (serveur et lecteur)                                       | `references/lecteur.md` « Servir un enregistrement », puis `references/api.md` « `@nodefony/media/server` » |
| servir un direct en HLS (régie, diffusion)                                             | `references/lecteur.md` « Servir un direct », § 7 (sonder la SOURCE), puis `ffmpeg.md` § 7                  |
| recevoir la télévision (box, clé TNT, IPTV), changer de box, un zap lent à l'ouverture | [`references/reception.md`](references/reception.md), en entier, **avant toute recherche**                  |
| écrire un manifeste, réparer un segment d'entrée                                       | `references/lecteur.md` « Servir un enregistrement », puis `references/api.md` « `@nodefony/media/format` » |
| « pas de son », « image figée », « son en retard »                                     | § 5 (navigateur) ou `references/lecteur.md` (flux) ; puis le script du § 7 qui constate                     |
| « direct en pause qui saute », « zap lent »                                            | § 6 « Lire », puis `references/video.md` « Le direct »                                                      |
| un guide, un menu par-dessus le lecteur (TV, PC)                                       | `references/lecteur.md` « Par-dessus le lecteur »                                                           |
| lire les pistes d'un MP4, écrire un MP4 fragmenté                                      | § 3 « Les conteneurs », § 5 « Conteneurs », puis `references/api.md` « Les conteneurs »                     |
| des sous-titres : les montrer, les écrire                                              | § 6 « Lire » (sous-titres), puis `references/api.md` « Les sous-titres »                                    |
| un chiffre de performance à annoncer                                                   | [`references/mesures.md`](references/mesures.md) avant de mesurer quoi que ce soit                          |

## 2. Vingt-cinq entrées, deux natures

| Entrée                                   | Nature                                     | Contient                                                                                                                                                                                                                          |
| ---------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@nodefony/media/model`                  | **isomorphe** — Node ET navigateur, 0 DOM  | types, unités, loi des faders, politique par `kind`, LUFS, pistes et langues, rendus HLS, programmes                                                                                                                              |
| `@nodefony/media/format`                 | **isomorphe** — des octets, 0 DOM, 0 Node  | manifestes HLS, paquets MPEG-TS et segment d'entrée, en-têtes H.264, détection et réassemblage PAFF                                                                                                                               |
| `@nodefony/media/format/core`            | **isomorphe** — des octets, 0 DOM, 0 Node  | le socle des conteneurs : contrat (`IByteSource`, `IDemuxer`, `IMuxer`, pistes, échantillons), `FormatError`, bornes, chaînes de codec                                                                                            |
| `@nodefony/media/format/mp4/demux`       | **isomorphe** — des octets, 0 DOM, 0 Node  | `Mp4Demuxer` : les pistes d'un MP4 (progressif ou fragmenté), leurs échantillons compressés et la configuration WebCodecs de chacune                                                                                              |
| `@nodefony/media/format/mp4/mux`         | **isomorphe** — des octets, 0 DOM, 0 Node  | `Mp4Muxer` : un MP4 fragmenté, audio, vidéo et métadonnées horodatées, tout codec de sa table ; en fichier ou en segments fermés (`ISegmentSink`, D17)                                                                            |
| `@nodefony/media/record`                 | **isomorphe** — ECMAScript + Fetch, 0 Node | `segmentRecorder` : segments et manifeste HLS `EVENT` déposés sur un support (`IRecordingTarget`), file bornée, reprise ; `httpTarget` (`PUT`)                                                                                    |
| `@nodefony/media/server`                 | **isomorphe** — ECMAScript + Fetch, 0 Node | `createHlsAssistant`, `openTsVod` : une VOD HLS tirée d'un TS ; `createHlsLiveRelay` : le direct d'un encodeur, au contrat du lecteur ; `createTsLive` : un direct TS reçu, découpé en HLS sans encodeur                          |
| `@nodefony/media/web`                    | **navigateur seul** (Web Audio)            | session, moteur, graphe, console, points de mesure, son du lecteur, vumètres, `MediaService`                                                                                                                                      |
| `@nodefony/media/web/video`              | **navigateur seul** (WebGL)                | désentrelacement `bwdif` sur le GPU                                                                                                                                                                                               |
| `@nodefony/media/web/spatial`            | **navigateur** (Web Audio), géométrie pure | placer une source au casque (binaural : ambisonie d'ordre 3 et un décodeur), en stéréo ou sur 5.1/7.1 (ITU-R BS.2127 : hauteur, étendue) ; diffuser une stéréo sur un ampli multicanal ; refus codés                              |
| `@nodefony/media/web/spatial/ku100`      | **isomorphe** — des données                | `KU100` : le décodeur binaural de la tête KU100 (16 filtres par oreille, dérivés de SADIE II), à charger à la demande                                                                                                             |
| `@nodefony/media/web/spatial/ui`         | **navigateur** (canvas 2D), géométrie pure | la fenêtre de placement : peintre (tête, enceintes, palets) et gestes (glisser, double-clic, clavier réglable, ARIA), sans framework                                                                                              |
| `@nodefony/media/web/player`             | **navigateur seul** (MSE ou HLS natif)     | `createPlayer` : HLS (hls.js à la demande, ou natif) ou fichier, relances, chien de garde, pistes, sous-titres, différé, `probePaff`                                                                                              |
| `@nodefony/media/web/player/element`     | **navigateur seul** (Custom Elements)      | `defineNodefonyPlayer()` : `<nodefony-player>`, au contrat `HTMLVideoElement`, clavier et télécommande                                                                                                                            |
| `@nodefony/media/web/capture`            | **navigateur seul** (WebCodecs)            | `createMp4Capture` : son d'un nœud, image d'une `<video>` ou d'un canvas, sous-titres tapés, en UN MP4 (AAC, Opus en repli ; H.264) ; `fileSystemSink`, `memorySink`                                                              |
| `@nodefony/media/web/container`          | **navigateur seul** (WebCodecs)            | `openContainerSource` : chaque piste audio d'un MP4 en `AudioNode` pour `addStrip`, et son image (`video: true`) sur l'horloge de son son pour le mélangeur ; un compteur commun (0 trame d'écart), saut exact, rééchantillonnage |
| `@nodefony/media/web/container/live`     | **navigateur seul** (WebCodecs, MSE)       | `openLiveAudio` : le son d'un direct MSE décodé et calé sur l'image (Safari, où l'élément rend du silence)                                                                                                                        |
| `@nodefony/media/web/container/waveform` | **navigateur seul** (WebCodecs, Worker)    | `computeWaveform` : l'onde des pistes d'un fichier par bandes (graves, médiums, aigus), dans un Worker, chargée à la demande                                                                                                      |
| `@nodefony/media/web/mixer`              | **navigateur seul** (WebGL, WebCodecs)     | `createMixer` : le compositeur d'images (D16), WebGL dans un Worker, une sortie d'antenne                                                                                                                                         |
| `@nodefony/media/web/clock`              | **navigateur seul** (Web Audio)            | `createRegie` : le temps de la régie (D18), battu par la carte son ; `timecodeOf`                                                                                                                                                 |
| `@nodefony/media/web/screens`            | **navigateur seul** (DOM, WebCodecs)       | `openScreens` : l'image et le son vers un écran (antenne, PRÊT, une tranche, multiview), calage son/image ; `mountGrid` : une grille de vignettes dans une page ; à charger à la demande                                          |
| `@nodefony/media/web/sources`            | **navigateur seul** (Web Audio)            | `createSources` : radio, HLS, micro, caméra, partage, fichier, signaux de réglage, un pilote par type, chargé à la demande ; `openStrip` : une tranche dont on change la source en direct                                         |
| `@nodefony/media/switcher`               | **isomorphe** — ECMAScript seul            | le mélangeur d'images, son état : `Switcher`, `Director` (régie auto), `Watchdog` (secours)                                                                                                                                       |
| `@nodefony/media/generate`               | **isomorphe** — ECMAScript seul            | les sources générées (D19) : mire, PLUGE, signaux d'alignement, bruit d'étalonnage                                                                                                                                                |
| `@nodefony/media/testing`                | **isomorphe** — pour les tests             | signaux de référence déterministes (sinus, bruit) et mesures de saut, pour tester TA chaîne de son                                                                                                                                |

Le serveur importe `@nodefony/media/model` pour **parler le même vocabulaire** que le navigateur (pistes,
niveaux à l'échelle de l'élément `level` de GStreamer), `@nodefony/media/format` pour écrire ses
manifestes et préparer ses segments, `@nodefony/media/server` pour servir un enregistrement au
lecteur. Il n'importe jamais `media/web`, `media/web/video` ni `media/web/player` ;
`media/web/spatial` se charge sans DOM, pour vérifier une scène (dispositions, positions) avec les
mêmes codes que le navigateur.
`@nodefony/media/server` n'ouvre aucun fichier et ne lance aucun processus : les octets et un
éventuel ré-encodage viennent de l'application.

Des entrées **séparées** : chacune ne pèse que ce qu'elle contient. Un lecteur audio n'importe
ni les formats ni le désentrelaceur ; qui lit un MP4 ne paie pas son écriture, et inversement ; le lecteur vidéo (`web/player`) ne tire ni la console son
ni le désentrelaceur — l'application les branche (`attach`, `canvasRenderer`) ; hls.js n'est
chargé qu'au premier lecteur qui en a besoin. Ne les réexporte pas d'un module commun.

`@nodefony/media/format` travaille sur des `Uint8Array` — jamais un `Buffer`, jamais un fichier :
c'est à l'appelant de lire les octets (côté serveur, `new Uint8Array(buffer.buffer,
buffer.byteOffset, buffer.byteLength)` donne une vue sans copie). Plusieurs fonctions **réécrivent
leur tampon en place** (`prepareEntry`, `entrySegment`, `alignAdts`, `nullPacket`) : leur donner
une copie si l'original doit rester intact (cache, fichier projeté en mémoire).

**Aucun framework d'interface** : la lib appelle Web Audio et le DOM ; Svelte, Vue ou React
l'appellent, elle ne les connaît pas (§ 5). `<nodefony-player>` est un **Web Component** (élément
personnalisé, HTML standard) : la même balise dans tous les fronts, sans adaptateur — ce qu'il
faut dans chacun : `references/api.md`, « Dans chaque front ».

Vérifie d'abord que la version installée déclare ces entrées (`exports` de
`node_modules/nodefony/package.json`) : sans elles, ce skill décrit une lib que l'application n'a
pas — monter le framework (`nodefony-upgrade`) avant d'écrire une ligne.

Chaque export, avec sa signature : [`references/api.md`](references/api.md).

## 3. Quel besoin → quelle façade

| Tu veux…                                                                        | La façade                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| le son d'un `<video>`/`<audio>` : vumètre, spectre, LUFS, normalisation         | `composeMedia(kernel)` → `media.audio`, `media.meters`                                                                                                                                                                                                    |
| proposer les langues (VF, VO, audiodescription)                                 | `trackLabel`, `preferredTrack`, `parseAudioRenditions` ; `media.announceTrack()`                                                                                                                                                                          |
| basculer entre programmes en fondu                                              | `createProgramSelector(ctx, { fadeMs })` → `add(id, node, group?)`, `select(id)`                                                                                                                                                                          |
| écouter en contrôle sans ouvrir de micro                                        | `createMonitor(ctx, programs)` → `output`, `selector`, `read(id, out)`                                                                                                                                                                                    |
| une console : tranches, sous-groupes, auxiliaires, solo PFL/AFL                 | `createConsole(graph)` → `addChannel(id, { kind, … })`                                                                                                                                                                                                    |
| envoyer le mix ailleurs (WebRTC, enregistreur)                                  | `console.addOutput(id, { source: "master", destination: { kind: "stream" }, format: "stereo" })` → `.stream`                                                                                                                                              |
| un retour sans sa propre voix (N-1)                                             | `console.createMixMinus(id, { from, exclude })`                                                                                                                                                                                                           |
| retarder, couper, mesurer ce qui sort du master (programme)                     | `console.addOutput(id, { source: "master", destination: { kind: "context" }, delayMs })` → `delay` · `fader` · `mute` · `openMeter()`                                                                                                                     |
| le casque de la régie pendant que la salle reste en 5.1 ou 7.1                  | `console.addOutput(id, { source: "monitor", destination: { kind: "stream" }, format: "binaural", decoder: KU100 })` → `.stream`                                                                                                                           |
| un retour (aux, N-1, casque) sur des canaux de la carte, calé                   | `console.addOutput(id, { source: "aux1", destination: { kind: "context", channels: [2, 3] }, format: "stereo" })` → `aligned` · `console.cardChannels`                                                                                                    |
| le son qui suit l'image (régie vidéo, AFV)                                      | `followImage(mixer, (id) => desk.channel(id), [[id, afvDefault(kind)]])` — `references/api.md` « Le son suit l'image »                                                                                                                                    |
| une source d'image figée (le secours), l'écran PRÊT                             | `mixer.on("fault")`, `mixer.showPreview(canvas)` — `references/api.md` « Le secours et l'écran PRÊT »                                                                                                                                                     |
| changer de micro ou de caméra en direct, écouter avant                          | `channel.replaceInput(entrée)`, `desk.audition(entrée)`, `exclusiveCapture()`, `deviceOf` — `references/api.md` « Changer de micro… »                                                                                                                     |
| lister les caméras, ouvrir une caméra à la bonne taille                         | `listVideoDevices()`, `watchDevices(fn)`, `openCamera(id, size?)`, `inputQuality(piste)` — `references/api.md` « Périphériques »                                                                                                                          |
| baisser la musique quand quelqu'un parle                                        | `console.channel(id).duck({ by: [idVoix], depthDb })` — tranche `music` seulement                                                                                                                                                                         |
| savoir si quelqu'un parle                                                       | `await createVoiceActivityTap(ctx, from)` → `speaking`, `onChange`                                                                                                                                                                                        |
| enregistrer un mix                                                              | `createRecorderTap(ctx, from)` → `start()`, `await stop()` ; avec image et sous-titres en MP4 : `createMp4Capture` (`…/web/capture`)                                                                                                                      |
| un routage à toi                                                                | `createAudioEngine(bus)` → `attachSource`, `createBus`, `connect`                                                                                                                                                                                         |
| une console spatialisée (casque, 5.1, 7.1)                                      | `createConsole(graph, { spatial: consolePlacement })` → `listen({ mode: "speakers", layout: "5.1" })`                                                                                                                                                     |
| une source au-dessus, ou sur toutes les enceintes (5.1/7.1)                     | `channel.place({ elevation: 90 })` ; `channel.place({ width: 360, height: 360 })` — ITU-R BS.2127 (D23, `references/bs2127.md`)                                                                                                                           |
| le casque en binaural (voix autour de la tête)                                  | `const { KU100 } = await import("@nodefony/media/web/spatial/ku100")` ; `console.listen({ mode: "binaural" }, { decoder: KU100 })`                                                                                                                        |
| placer une tranche autour de l'auditeur                                         | `console.channel(id).place({ azimuth, distance?, elevation? })`                                                                                                                                                                                           |
| la fenêtre où l'on glisse les sources                                           | `createPlacementController({ canvas, … }, { mode, sources, onPlace })` (`…/spatial/ui`)                                                                                                                                                                   |
| une stéréo sur toutes les enceintes                                             | `console.channel(id).diffuse("front" \| "matrix" \| "all")` — tranche `music` stéréo                                                                                                                                                                      |
| une source 5.1 ou 7.1 (un film, une mire) qui garde ses canaux                  | `addChannel(id, { node, kind: "music", layout: "5.1" })` ; `place({ azimuth })` la fait tourner ; `headphones(…)` au casque — `references/api.md` « La tranche multicanale »                                                                              |
| une mire et son son d'alignement (régler une chaîne, une salle)                 | `mixer.add(id, colorBarsSource(look))` + `lineup({ sampleRate, channels })` en boucle, UNE tranche `broadcast` — `references/pieges.md` « Sources générées »                                                                                              |
| régler un écran (noir, blanc)                                                   | `mixer.add(id, plugeSource())`                                                                                                                                                                                                                            |
| un bruit rose ou blanc de réglage                                               | `calibrationNoise({ sampleRate, color })` en boucle, tranche `music` coupée à l'arrivée                                                                                                                                                                   |
| une amorce 10 → 0 vers un instant (flash + blip)                                | `countdownSource({ zero, ident })`, `blip(…)`, deux `mixer.arm` — `references/api.md` « L'amorce »                                                                                                                                                        |
| brancher une radio, un direct HLS, un micro, une caméra, un partage, un fichier | `createSources(host, { radio: httpStreamDriver(), … })` → `sources.types.radio.open(ask)` ; `openStrip(desk, id, { source })` — `references/api.md` « `@nodefony/media/web/sources` »                                                                     |
| changer la source d'une tranche sans perdre ses réglages                        | `strip.setInput({ source })` ; la même source, autre adresse : `source.load(ask)`                                                                                                                                                                         |
| l'antenne ou le PRÊT en plein écran sur un écran (HDMI, USB-C), avec son son    | `(await import("@nodefony/media/web/screens")).openScreens()` → `screens.output({ id, screen, image: { kind: "feed", feed: mixer.output }, sound })` ; `followPreview(out, mixer, imageOf)` — `references/api.md` « `@nodefony/media/web/screens` »       |
| une tranche seule sur un écran (caméra, direct, fichier, mire)                  | `screens.output({ id, image })` : `{ kind: "track", track }`, `{ kind: "video", element }`, `{ kind: "feed", feed: source.video.feed }`, `{ kind: "feed", feed: await generatedFeed(colorBarsSource()) }` — `references/api.md` « Toute tranche à image » |
| un multiview de régie (une fenêtre, des cases, témoins rouge et vert)           | `screens.multiview({ id, screen, tiles })` → `setTile` · `removeTile` · `tally(id, "program" \| "preview" \| null)`                                                                                                                                       |
| une grille de vignettes DANS une page (galerie de participants)                 | `mountGrid(élément, { tiles })` → `setTile({ id, label, image })` · `removeTile` · `tally(id, nom)` · `unmount()` — `references/api.md` « La grille »                                                                                                     |
| caler le son d'un écran sur son image                                           | `out.calibrate(écartMesuréMs)` → `out.sync` (`in`, `audio-early`, `audio-late`) — `references/api.md` « Le son et le calage »                                                                                                                             |

Et pour l'image et les flux — `@nodefony/media/format` (serveur ou navigateur) et
`@nodefony/media/web/video` (navigateur) :

| Tu veux…                                                      | La façade                                                                                       |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| le manifeste principal : langues, audiodescription, variantes | `masterPlaylist(rendus, variantes)` ; `DESCRIBES_VIDEO` pour l'audiodescription                 |
| relire un enregistrement TS sans le remuxer                   | `planSegments(index, taille, cible)` → `vodPlaylist(segments, uri)`                             |
| relancer un encodeur de direct sans casser la numérotation    | `nextSequence(manifeste)`, `countSegments(manifeste)`                                           |
| entrer dans un enregistrement après un déplacement            | `entryKeys(index, segment, ms)` → `prepareEntry(ts, pid, clés)` → `entrySegment(ts, pid, clé)`  |
| rendre un segment TS décodable seul                           | `psiOf(début)` (PAT + PMT à recopier devant), `videoPidOf(psi)`                                 |
| savoir si une image I est une entrée lisible                  | `isCleanEntry(splitNals(flux))` ; la réparer : `planEntry` + `patchedBytes`                     |
| savoir si un flux est codé en trames séparées (PAFF)          | `hasFieldPictures(fluxÉlémentaire)` → `true` · `false` · `null` (pas su)                        |
| fMP4 PAFF pour WebKit en MSE (**pas** Chrome, § 6)            | `readPaffTrack(init)` une fois, puis `mergePaffSegment(piste, segment)` à chaque segment        |
| réparer la saccade des segments fMP4 de ffmpeg (HLS)          | `repairFirstDate(segment)` → copie, ou `null` ; `createHlsLiveRelay` le fait déjà               |
| désentrelacer une `<video>` à l'écran                         | `deinterlace(video, canvas, { onFailure, …options })` → `stop()`, `status()`, `setFieldOrder()` |

Et pour les conteneurs — `@nodefony/media/format/core`, `…/mp4/demux`, `…/mp4/mux` (serveur ou
navigateur). Un **conteneur** range des pistes (MP4, Matroska, WAV…), un **codec** les compresse
(PCM, Opus, H.264…) ; ces entrées ouvrent et fabriquent des conteneurs, **jamais un codec** :
décoder revient à WebCodecs (`AudioDecoder`, `VideoDecoder`) ou à ffmpeg.

| Tu veux…                                                       | La façade                                                                                      |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| savoir ce que contient un MP4 (pistes, codecs, durée, langues) | `await new Mp4Demuxer(source).open()` → `tracks`, `durationS`, `tags`, `notes`                 |
| les échantillons d'une piste, à donner à WebCodecs             | `demuxer.samples({ tracks: [id] })` ; `track.config` se passe tel quel à `decoder.configure()` |
| se placer à un instant                                         | `await demuxer.seek(s)` → l'instant réel de l'image clé ; `samples()` repart de là             |
| un fichier du serveur comme source ou cible                    | `await fileByteSource(handle)`, `fileByteSink(handle)` (`@nodefony/media/server`)              |
| un tampon en mémoire comme source                              | `bytesSource(uint8array)`                                                                      |
| écrire un MP4 fragmenté (prise, export, scène)                 | `new Mp4Muxer(sink)` → `addTrack(piste)`, `start()`, `write(échantillon)`…, `finish()`         |
| changer de codec à l'écriture                                  | changer `config.codec` (et sa `description`) ; rien d'autre                                    |

Et pour lire et servir — `@nodefony/media/web/player`, `…/player/element` (navigateur) et
`@nodefony/media/server` (serveur) :

| Tu veux…                                                    | La façade                                                                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| lire un HLS (direct ou VOD) : relances, langue, plein écran | `defineNodefonyPlayer()` puis `<nodefony-player src live>` ; sans élément : `createPlayer(video, { source })` |
| mettre le direct en pause sans qu'il reparte au direct      | option `timeshift` (secondes de différé)                                                                      |
| savoir où passe le temps d'un zap                           | `state.timeline`, détail de l'événement `firstframe`                                                          |
| pas d'écran noir au zap (dernière image gardée)             | attribut `keep-frame` ; sans élément : `player.on("emptying", …)` puis copier l'image                         |
| dire au serveur si ce navigateur décode le PAFF             | `await probePaff({ init, segment, mime })` → attribut `paff`                                                  |
| servir un enregistrement TS en HLS, réparé pour Chrome      | `createHlsAssistant({ open, reencode? })` → `respond(id, fichier, query)` ou `handle(request)`                |
| relayer le direct qu'un encodeur écrit (régie, diffusion)   | `createHlsLiveRelay({ open, reencode? })` → `respond(id, fichier, query)` ou `handle(request)`                |
| servir une diffusion TV reçue en TS, sans ffmpeg            | `createRtpOrder(…)` puis `createTsLive({ video, sounds, onFile, onExpired, onEnd })`                          |

- **Ne crée jamais ton propre `AudioContext`.** Un élément n'a qu'UNE
  `MediaElementAudioSourceNode` dans toute sa vie : un second contexte le rend muet pour le
  premier. Le contexte de la page est `media.audio.engine.session.context`.
- **`null` est obligatoire sans kernel** (`composeMedia()` ne compile pas, ADR-0007 D7 : un
  kernel oublié ferait un second service, donc un second contexte). **`composeMedia(null)` crée
  un service NEUF à chaque appel** (rien ne le retient) :
  l'appeler une fois, dans un module partagé (`export const media = composeMedia(null)`), sinon
  deux `AudioContext`. Et `await media.audio.close()` en quittant : aucun `onTerminate` ne le fait.
  Avec un kernel, `composeMedia(kernel)` rend toujours le même et le ferme avec le kernel.
- **`engine.graph` vaut `null` avant le premier `unlock()`** : `createConsole(graph)` se construit
  DANS le geste, après `unlock()`, jamais au chargement du module.
- **Une seule horloge à l'échantillon : la sortie du contexte.** Un retour sur des canaux de la carte
  (`destination: { kind: "context", channels }`) est calé sur le programme ; un flux joué par un
  `<audio>` vers un autre appareil ne l'est pas (`output.aligned === false` : l'afficher). Un canal
  de la carte n'a qu'un maître : l'écoute tient les siens (`console.cardChannels`), et `listen` est
  refusé si le nouveau mode en prend un qu'un retour tient.
- **Une sortie en flux est MONO par défaut** (`addOutput`, `createMixMinus`) : demander
  `format: "stereo"` pour un mix. Son `.stream` vaut `null` hors temps réel
  (`OfflineAudioContext`).
- **`output.output` est un point STABLE** : le même nœud tant que la sortie existe, quels que
  soient `delay(ms)` et `listen` — une dérivation (spectre, enregistreur) y reste branchée. Il
  n'est posé qu'à la première lecture (un `GainNode` en dérivation, hors du chemin de la sortie) :
  le lire UNE fois et garder le nœud, ne pas le lire « pour voir ». Quand le retard ou le mode du
  programme change, il passe de l'ancien chemin au nouveau en fondu (un creux de 80 ms, pas de clic).
- **Le casque de la régie est une SORTIE, pas un mode** quand la salle est en enceintes :
  `addOutput(id, { source: "monitor", format: "binaural", destination: { kind: "stream" }, decoder })`.
  Ne pas passer la console en `listen({ mode: "binaural" })` pour écouter au casque : la salle
  recevrait le binaural. Son `.stream` se joue dans un `<audio>` (`setSinkId` vers le casque) :
  un autre appareil, donc NON calé à l'échantillon sur la salle (ADR D25, décision 4). Le LFE n'y
  est pas (omis par défaut) : afficher le témoin `lfeUnrendered`, et offrir `lfe(db)` pour le replier.
- **Les points de mesure à worklet sont asynchrones et peuvent lever** (`createLoudnessTap`,
  `createVoiceActivityTap`, `createPeakBank`) : `await`, et un `try` qui laisse l'écran vivre sans
  la mesure (§ 5, contexte non sécurisé).
- **Les libellés de piste par défaut sont en français** (`trackLabel` : « Français », « Version
  originale », « Audiodescription ») et `trackRole` tient `fra` pour la piste principale : dans une
  autre langue d'interface, fournir `label` et décider du rôle toi-même.
- **`<nodefony-player>` ne lance rien sans l'attribut `autoplay`** (`createPlayer`, lui, part par
  défaut) — et avec `autoplay`, un refus du navigateur est avalé : quand le son compte, appeler
  `play()` soi-même (§ 6 « Lire »).
- **Changer de langue bascule à chaud** (`setAudioTrack`) : l'image continue, le son se coupe
  ~0,4 s (hls.js vide son tampon son : pas de fondu) ; hls.js seulement — le HLS natif garde la
  piste par défaut du manifeste. Revenir **en direct** sur une langue déjà écoutée figeait l'image
  (défaut de hls.js 1.7.4) : le moteur le contourne ; à la main, voir `references/video.md`
  « hls.js à la main ».

## 4. Le geste — tout commence là

```ts
import { MediaRouteError, composeMedia } from "@nodefony/media/web";

const media = composeMedia(kernel); // le kernel client de l'app, ou null : un service par kernel
const sound = media.audio;

button.addEventListener("click", async () => {
  // DANS le geste : hors geste, le navigateur laisse le contexte suspendu.
  const state = await sound.engine.session.unlock(); // ne lève jamais
  if (state !== "running") return; // pas de son : laisser l'invite, redemander un geste
  try {
    // APRÈS que le lecteur a posé sa source : sans `currentSrc`, refus "not-ready".
    sound.attach(video, "mse");
  } catch (e) {
    if (!(e instanceof MediaRouteError)) throw e;
    showWithoutMeters(e.reason); // le son reste direct : on joue, sans mesure ni réglage
  }
});
media.subscribe("onSessionState", (state) => {
  hint.hidden = state === "running"; // « touchez pour activer le son »
});
// Une seule boucle de mesure pour tous les afficheurs ; elle ne tourne qu'avec un abonné.
const stop = media.meters.subscribe((frame, clipping) => {
  drawMeter(frame.peak, frame.rms, clipping); // Float32Array [G, D] en dBFS, RÉUTILISÉS
});
```

- `unlock()` **ne lève jamais** : sans geste, Chrome ne rejette pas `resume()`, la promesse reste
  en attente. La session la borne (`resumeTimeoutMs`, 1,5 s) et rend un état qui n'est pas
  `"running"` — `"suspended"` : demande un geste. **Teste `=== "running"`**. `"interrupted"` ne
  vient que du navigateur (Safari : appel, autre application) : la lib ne le déduit jamais.
- `attach(element, transport)` **dit comment l'élément est nourri**, et lève `MediaRouteError` si
  Web Audio n'en tirerait que du silence :

  | `transport` | Ce que la lib exige                                                                 | Sinon (`e.reason`)     |
  | ----------- | ----------------------------------------------------------------------------------- | ---------------------- |
  | `"mse"`     | `currentSrc` en `blob:` (hls.js, tout lecteur MSE) — donc source déjà posée         | `not-ready`, `not-mse` |
  | `"cors"`    | `element.crossOrigin` posé AVANT `src` (et un serveur qui envoie les en-têtes CORS) | `not-cors`             |
  | `"native"`  | rien : le HLS natif est toujours refusé, l'élément joue sans mesure                 | `native-hls`           |

  Dans tous les cas : session en `running` (`not-running`), Web Audio présent (`no-web-audio`),
  élément sans source dans un AUTRE contexte (`element-bound`, l'erreur du navigateur en `cause` ;
  seul `attach` le voit, pas `refusal`).
  Un fichier de la MÊME origine (`<audio src="/son.mp3">`) n'est pas du MSE : poser
  `crossOrigin = "anonymous"` et déclarer `"cors"`.

- `media.audio` branche toujours l'élément en `kind: "music"`. Pour un autre `kind`, ou plusieurs
  sources : le moteur (`attachSource`) ou la console (`addChannel`).
- `kind` est **obligatoire** à chaque source (`"voice" | "music" | "broadcast"`) et décide des
  traitements permis (`POLICY`, `allows(kind, traitement)`). `broadcast` (un apport protégé)
  n'accepte que la mesure, le fader et le mute ; le reste lève `MediaPolicyError`.
- Tout changement de gain passe par une rampe (`rampTo`) : un saut s'entend comme un clic. Une
  courbe à toi (`setValueCurveAtTime`) qui en chevauche une autre lève `NotSupportedError` :
  `cancelScheduledValues` d'abord (`rampTo` le fait).
- Réglages d'écoute : `sound.apply({ dialogue, night, lowCut, mono, normalize, gainDb })` —
  relire une valeur stockée par `sanitizeSettings(brut)`, jamais telle quelle.

## 5. Ce qui rate SANS UN MESSAGE

| Symptôme                                       | Cause                                                                                                                                                                                          | Le geste                                                                                                                                                                                     |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| silence, aucune erreur                         | source d'une autre origine sans CORS                                                                                                                                                           | `crossOrigin = "anonymous"` AVANT `src` + en-têtes CORS au serveur ; transport `"cors"`                                                                                                      |
| écran noir avec un lecteur MSE                 | CSP : `media-src` sans `blob:`                                                                                                                                                                 | ajouter `blob:` à `media-src` (un lecteur MSE donne une adresse `blob:` à l'élément)                                                                                                         |
| muet ou vide en production seulement           | CSP : hôte du flux absent de `media-src` (élément) ou `connect-src` (hls.js)                                                                                                                   | ajouter l'hôte à la directive qui le charge ; lire le refus dans la console (`nodefony-browser`)                                                                                             |
| LUFS en `failed`, vumètres en repli            | worklet refusé : page HTTP hors `localhost`, ou CSP qui refuse le module (son fichier `*.processor.js`, sinon `blob:`)                                                                         | servir en HTTPS ; la CSP par défaut du framework (`worker-src 'self' blob:`) le laisse passer, une CSP resserrée peut le refuser — directive à lire dans le refus de la console              |
| worklet en WebAssembly refusé                  | CSP : `script-src` à `'strict-dynamic'` sans `'wasm-unsafe-eval'`                                                                                                                              | ajouter `'wasm-unsafe-eval'` à `script-src`                                                                                                                                                  |
| **image figée** après « activer le son »       | Chrome met en PAUSE une vidéo dont le son est rendu sans geste RÉEL — un `click()` JS, une télécommande virtuelle, un ordre reçu par socket n'en sont pas ; `play()` rejette `NotAllowedError` | `play()` soi-même ; sur `NotAllowedError` : `muted = true`, `play()`, bouton « Activer le son » (`muted = false` puis `play()`, même repli). Jamais `.catch(() => undefined)` (§ 6 « Lire ») |
| `autoplay` posé, rien ne joue                  | le lecteur avale le refus : vidéo en pause, ni erreur ni événement                                                                                                                             | appeler `play()` soi-même quand le son compte                                                                                                                                                |
| **l'image se fige**, `paused === false`        | contexte suspendu alors qu'une vidéo y est branchée                                                                                                                                            | ne jamais `suspend()` un contexte qui porte une vidéo affichée ; `release()` seulement quand elle part                                                                                       |
| élément muet après `release()`                 | `release()` suspend le contexte                                                                                                                                                                | `unlock()` puis `attach()` de nouveau ; pour rendre le son direct sans suspendre : `detach()`                                                                                                |
| pas de vumètre avec le lecteur natif           | HLS natif : son hors de portée de Web Audio                                                                                                                                                    | déclarer `"native"`, attraper `native-hls`, afficher sans vumètre                                                                                                                            |
| niveau qui bouge quand un compresseur s'insère | `DynamicsCompressorNode` applique un gain de rattrapage non réglable                                                                                                                           | corriger après lui (`trimDb` du préréglage) et MESURER la courbe, ne pas la supposer                                                                                                         |
| clic à l'insertion d'un compresseur            | `DynamicsCompressorNode` : pré-retard de 6 ms, puis le son d'un coup                                                                                                                           | un fondu d'entrée qui attend ~20 ms après l'insertion                                                                                                                                        |
| vumètre droit muet sur une source mono         | un `ChannelSplitter` (interprétation `discrete`) ne remplit que la gauche                                                                                                                      | devant lui, un `GainNode` `channelCount: 2`, `explicit`, `speakers` (les points de mesure de la lib le font)                                                                                 |
| une source balancée monte du côté visé         | `StereoPannerNode` sur une stéréo : jusqu'à +6 dB du côté visé (+5,5 dB à `pan(0.7)`)                                                                                                          | le savoir avant de régler (`channel.pan`) : compenser au fader, et mesurer (§ 7)                                                                                                             |

- **Ne déduis jamais casque ou haut-parleurs du libellé d'un périphérique** : illisible sans
  permission micro, et faux. C'est un réglage de l'utilisateur.
- **L'écoute ne demande jamais le micro.** Un mode contrôle qui appelle `getUserMedia` est faux —
  y compris par `revealDevices()`, qui OUVRE le micro un instant pour montrer les appareils :
  seulement sur demande explicite de l'utilisateur. Ouvrir le micro fait aussi basculer un casque
  Bluetooth en **mode appel** (16 kHz mono, son « au loin », trous) tant qu'il reste ouvert : pour
  une console, prendre le micro intégré comme entrée système, pas celui du casque.
- **Une sortie Bluetooth a sa latence** (150 à 300 ms, **supposé**, non mesuré) : un mix envoyé à
  deux sorties ne s'entend pas au même instant sur les deux.
- **Avant d'accuser le lecteur, écoute un décodage ffmpeg de la source** (§ 7) : un son abîmé
  l'est souvent dès la source.
- **WebAssembly dans un worklet** : UNE instance par `AudioWorkletGlobalScope`, partagée par les
  processeurs. Chaque instance réserve ~10 Go d'adresses virtuelles : une cinquantaine épuise un
  espace d'adresses de 39 bits (512 Go, courant sur ARM 64 bits) — erreur de mémoire.
- **`SharedArrayBuffer`** exige une page isolée (`crossOriginIsolated` : en-têtes COOP et COEP,
  à activer dans `@nodefony/security`, pas actifs par défaut). Effets **supposés**, à vérifier :
  les ressources tierces sans `Cross-Origin-Resource-Policy` sont coupées, et une fenêtre de
  connexion tierce (OAuth) perd `window.opener`.
- **Multipiste** (plusieurs `AudioBufferSourceNode` à jouer ensemble) : tous démarrés au MÊME
  `when` ; une piste plus courte se complète de silence, sinon `loopEnd` coupe sur la plus courte.
- **Un MP4 fragmenté dont un `traf` texte remonte loin derrière l'image fige VLC 3.0** (« buffer
  deadlock », mesuré) : `createMp4Capture` écrit les phrases au fil des fragments, `maxS` au plus.

**Dans un composant** (Svelte, Vue, React) : le service vit dans un **module**, pas dans le
composant — il survit aux changements d'écran. Le composant appelle `unlock()` dans son gestionnaire
de clic, `attach()` quand l'élément a sa source, `detach()` au démontage, et se désabonne
(`media.subscribe` et `media.meters.subscribe` rendent chacun de quoi le faire). Les niveaux
arrivent par `media.meters.subscribe` et se dessinent dans un canvas (`createMeterPainter`) :
jamais un état réactif mis à jour à chaque image. Profils, à passer à
`composeMedia(kernel, { profile })` : `FULL_PROFILE` (défaut), `LITE_PROFILE` (petite machine),
`CALM_PROFILE` (`prefers-reduced-motion`).

- **Un texte qui change à chaque image coûte une mise en page** : chiffres d'un vumètre
  (~450 changements par seconde mesurés), LUFS (~23 par seconde). Texte rafraîchi au plus
  4 fois par seconde, dans des boîtes de taille fixe ; couleurs du thème lues une fois
  (`readTheme`), pas à chaque image ; le bloc des vumètres en `isolation: isolate`.
- **Spatialisation** (placement, dispositions, fenêtre) et **conteneurs** (PCM, FLAC, amorçage,
  ordre des canaux, échantillons-vues, sous-titres) : leurs pièges sont dans
  [`references/pieges.md`](references/pieges.md) — à lire avant d'y toucher.
- **Mélangeur d'images et son qui suit l'image** : l'état n'arrive PAS à chaque image (un AUTO,
  un fondu au noir : leur départ et leur fin) — lire `positionAt(state, mixer.now())`, jamais
  `state.position` comme « maintenant » ; un AUTO à la position 0 est déjà une transition ;
  animer un pupitre en CSS depuis l'état reçu. Détail et autres pièges :
  [`references/pieges.md`](references/pieges.md) « Mélangeur d'images ».
- **Sorties vers un écran** : une fenêtre par geste (la seconde est refusée, `blocked`) ; le plein
  écran demande un clic DANS la fenêtre (elle affiche la consigne) ; sans Window Management
  (Safari, Firefox) la fenêtre se glisse à la main, ce n'est pas une erreur ; le son vers l'écran
  lui-même n'est pas calé ; un flux d'images à soi FERME chaque image. Détail :
  [`references/pieges.md`](references/pieges.md) « Sorties vers un écran ».
- **Démontage** : `disconnect()` d'un câble absent lève `InvalidAccessError` et interrompt la
  suite du démontage. Retirer par les méthodes de la lib (`removeChannel`, `remove()`,
  `dispose()`), idempotentes ; ne pas débrancher ses nœuds à la main.
- **Rechargement à chaud (HMR) en développement** : sorties et session sont perdues, et l'ancien
  contexte garde le périphérique audio. Après une modification du module média : rechargement
  complet de la page, puis un nouveau geste.

## 6. La vidéo — la lire, la servir, ce que les lecteurs refusent

### Lire : `<nodefony-player>`

Ne réécris pas un lecteur hls.js : `<nodefony-player>` choisit le moteur (HLS natif sur Safari,
hls.js ailleurs), relance, surveille l'image, change de langue, tient le différé du direct, la
télécommande, et rend chaque panne **codée**.

**hls.js n'est pas embarqué** : le moteur l'importe à la demande (`import("hls.js")`, version
**complète** 1.7.x — la variante `light` ignore les langues). Le paquet le déclare en dépendance
_peer_ **optionnelle** : l'application qui lit du HLS l'installe elle-même (`hls.js@^1.7.4`).
Sans lui, un empaqueteur refuse l'import au build ; sinon la lecture hors Safari tombe en
`network` (détail `engine-load`) dès le premier chargement.
`options.loadHls` charge une autre version ou un autre découpage.

```ts
import { defineNodefonyPlayer } from "@nodefony/media/web/player/element";
import type { INodefonyPlayerElement } from "@nodefony/media/web/player/element";

defineNodefonyPlayer(); // déclare <nodefony-player> ; idempotent, rien ne se passe à l'import

// Dans la page : <nodefony-player controls></nodefony-player> — `live` pour un direct, `entry`
// pour une VOD servie par l'assistant (segment d'arrivée réparé).
async function start(el: INodefonyPlayerElement, url: string): Promise<void> {
  el.src = url;
  el.load(); // le lecteur part tout de suite (sinon au microtâche suivant) : `play()` le trouve
  try {
    await el.play(); // le son compte : pas l'attribut `autoplay`, qui avale le refus
  } catch (e) {
    // Les pannes de lecture n'arrivent pas ici, mais en événement `error`.
    if (!(e instanceof DOMException && e.name === "NotAllowedError")) return;
    el.muted = true; // pas de geste réel : lire muet…
    unmute.hidden = false; // …et proposer « Activer le son » : `muted = false`, puis ce même essai
    await el.play().catch(() => undefined); // muet, sans geste : permis ; sinon `error` le dira
  }
}

const el = document.querySelector("nodefony-player"); // typé : INodefonyPlayerElement | null
el?.addEventListener("error", (e) => showError(e.detail.reason)); // définitive, sans bulle
```

- **Attributs** : `src`, `type`, `live`, `entry`, `paff`, `audio-lang`, `autoplay`, `muted`,
  `controls`, `keep-frame`.
  Les réglages riches passent par la propriété `options` (`timeshift`, `retries`, `hlsConfig`…).
  Un attribut (sauf `muted` et `controls`) ou `options` changé reconstruit le lecteur au
  microtâche suivant ; `load()` le fait tout de suite. Le détail : [`references/api.md`](references/api.md) « Lecteur vidéo ».
- **Sans `controls` ni commandes posées dans le slot `controls`**, l'élément n'est qu'une
  surface : ni focus, ni touches, ni clic — les gestes sont à l'application.
- **Pannes** : `error` après `retries` relances (5 par défaut), `e.detail.reason` ∈ `unsupported`,
  `network`, `decode`, `no-picture`, `stalled`. Un `decode` avant toute image n'a droit qu'à UNE
  relance : un flux que le navigateur ne sait pas décoder (PAFF dans Chrome) ne se décode pas
  mieux au cinquième essai.
- **Direct en pause** : sans réglage, la reprise repart AU DIRECT passé la latence tolérée par
  hls.js. Pour reprendre où l'image s'est arrêtée : `options = { timeshift: 60 }` (secondes) —
  la suite continue de se charger pendant la pause ; mémoire = débit × durée (HD ≈ 1 Mo/s) ;
  hls.js seulement. Pause longue : `suspend()` (la dernière image reste, plus rien ne se charge),
  puis `reload()` à la reprise.
- **Langue** : `audio-lang` dès le départ ; `setAudioTrack(id | langue)` bascule à chaud.
  Chrome n'a pas `video.audioTracks` : lire `state.audioTracks`.
- **Un fichier MP4 et ses sous-titres** : `src` hors `.m3u8` (ou `type="video/mp4"`) → moteur
  `file`. Chrome ne montre PAS seul une piste `tx3g` (mesuré) : la lib la lit et la pose ;
  `state.textTracks`, `setTextTrack(id | langue | null)`. Il faut un serveur à plages (`206`) et,
  hors origine, `Access-Control-Expose-Headers: Content-Range` — sinon pas de sous-titres, sans
  erreur (mesuré). HLS : pas de sous-titres.
- **Désentrelacer** : `el.canvasRenderer = (video, canvas) => deinterlace(video, canvas, …)` ; le
  canvas prend le format d'affichage (`videoWidth / videoHeight`, pixels non carrés compris),
  `--nodefony-player-aspect` le force.
- **Le son vers la console** : `media.audio.attach(el.video, "mse")` une fois la source posée
  (après `firstframe`), moteur `hlsjs` seulement (`state.engine`) ; HLS natif : pas de mesure.
- **Pas d'écran noir au zap** : `keep-frame` — la dernière image reste jusqu'à la suivante
  (aussi aux reprises et aux déplacements) ; `data-frame-kept` sur l'hôte pendant ce temps. Une
  `<video>` seule devient noire dès que sa source change (mesuré).
- **Zap lent** : mesurer avant de toucher — `state.timeline` (manifeste, premier segment, remis au
  décodeur, première image, en ms) et le temps d'ouverture côté serveur ([`references/video.md`](references/video.md) « Le direct »).
- **Borne dédiée** (télévision, kiosque) sans personne pour un geste : le navigateur se lance avec
  `--autoplay-policy=no-user-gesture-required` — un réglage de déploiement, pas de la lib.

### Le reste : [`references/lecteur.md`](references/lecteur.md)

| Tu veux…                                                                      | Section de `references/lecteur.md` |
| ----------------------------------------------------------------------------- | ---------------------------------- |
| un guide, un menu par-dessus le lecteur (télécommande, pointeur, plein écran) | « Par-dessus le lecteur »          |
| savoir ce qu'un lecteur refuse (HE-AAC, PAFF, sans IDR, CORS…)                | « Ce que les lecteurs refusent »   |
| servir un enregistrement TS (`createHlsAssistant`)                            | « Servir un enregistrement »       |
| servir un direct (`createHlsLiveRelay`)                                       | « Servir un direct »               |

Deux règles avant d'ouvrir le détail : un fichier média se sert par
`this.renderMediaStream(fichier)` (plages → `206`), jamais par un flux écrit à la main ; et
**sonde la source AVANT d'écrire la commande** (`probe.mjs`, § 7) — chaque refus se détecte en une
commande, et coûte une demi-journée sinon.

## 7. Prouver que c'est fait

Les scripts lancent ffprobe et ffmpeg **sans shell** (mêmes commandes sous Windows) et rendent du
JSON. Ils exigent ffmpeg — dans le PATH, ou désigné par `FFMPEG_PATH` et `FFPROBE_PATH` ;
`hls-check.mjs` n'a besoin que de Node. Code de sortie : `2` pour un mauvais usage, une entrée
absente ou un outil manquant ; `decode-check.mjs`, `hls-check.mjs` et
`fragment-dates.mjs` rendent `1` sur un défaut ;
`probe.mjs` et `levels.mjs` rendent `0` dès qu'ils ont mesuré — c'est `warnings` qu'il faut lire.

```bash
node node_modules/@nodefony/devkit/skills/nodefony-media/scripts/probe.mjs enregistrement.ts
node node_modules/@nodefony/devkit/skills/nodefony-media/scripts/decode-check.mjs segment.ts --strict
node node_modules/@nodefony/devkit/skills/nodefony-media/scripts/decode-check.mjs seg_00042.m4s --init init.mp4
node node_modules/@nodefony/devkit/skills/nodefony-media/scripts/levels.mjs voix.wav
node node_modules/@nodefony/devkit/skills/nodefony-media/scripts/hls-check.mjs https://hote/live/index.m3u8 --live 2
```

| Script                              | Répond à                                                                                                     | À savoir                                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `probe.mjs`                         | pistes, langues et rôles, codecs à risque, entrelacement, PAFF, IDR ou non, SPS/PPS absents, écart son/image | lit un ÉCHANTILLON (`--frames`, 250 images) ; `warnings` donne le geste                               |
| `decode-check.mjs`                  | le décodeur se plaint-il ? erreurs regroupées et comptées                                                    | juger un SEGMENT servi, pas une capture coupée ; `--init` pour un `.m4s` ; `--duration` sur un direct |
| `levels.mjs`                        | crête, RMS, LUFS, crête vraie de référence, pour étalonner un vumètre de la lib                              | silence = `"-inf"` ; `--stream 0:a:m:language:fra` choisit la piste                                   |
| `hls-check.mjs`                     | le manifeste respecte-t-il la RFC 8216 ? chaque défaut cite sa section                                       | `--live N` en direct, `--origin` pour CORS ; ne décode rien                                           |
| `page-frames.js`, `frame-clocks.js` | images d'une `<video>` jamais signalées, blocages de la page ; horloges d'une image                          | à COLLER dans la console du navigateur ; juger une prise : `references/mesures.md`                    |
| `fragment-dates.mjs`                | deux images à la même date dans les segments fMP4 d'un direct, et leur rang (saccade d'un lecteur natif)     | tous les segments d'un même lancement, dans l'ordre ; ne décode rien ; `1` sur un défaut              |
| `take-steps.js`                     | une prise découpée par étape, toutes les 5 s : vidéo, page, Worker, écritures, file de l'encodeur            | à COLLER dans la console du navigateur AVANT REC                                                      |

Sur un direct, borne toujours la lecture (`--duration`, `--frames`) : sans fin de flux, ffmpeg ne
rend jamais la main (les scripts coupent à 120 s, `--timeout`).

Et dans l'application :

- **Sous Node, rendu réel** (`node-web-audio-api`, `OfflineAudioContext`) et **au navigateur**
  (ce que Node ne prouve pas : élément branché, lecture automatique, worklet, session, lecteur) :
  les pièges de chaque banc sont dans [`references/mesures.md`](references/mesures.md) « Prouver
  sous Node et au navigateur ». Un test de fondu doit **tomber** si l'on remplace la rampe par un
  saut.
- **Un conteneur** (lire ou écrire une boîte MP4, ajouter un codec) : la syntaxe se vérifie
  MÉCANIQUEMENT contre `references/mpeg/` — l'outil de test de la lib
  (`tests/fixtures/isoSyntax.ts`, `clientMediaMp4Syntax.test.ts`) relit chaque boîte écrite :
  code, conteneur, version, drapeaux, taille ; une boîte que le JSON ne décrit pas (spec de
  codec, 3GPP) se vérifie contre sa spec, section citée dans le test. La lecture se prouve sur
  les **fichiers de conformité MPEG** (`node tests/fixtures/mpegConformance.ts` les télécharge,
  commit épinglé, md5 ; `clientMediaMp4Conformance.test.ts` les compare à
  `ffprobe -show_packets`) et sur des fixtures ffmpeg — ffmpeg est un témoin, pas la norme.
- **Sur la cible** : un vumètre qui bouge ne prouve pas le son. Écouter.
- Un chiffre de performance ne vaut que par son protocole : [`references/mesures.md`](references/mesures.md).

## 8. Les normes

Une affirmation sur un format se vérifie dans sa norme, **jamais « parce que ffmpeg fait comme
ça »** : chaque choix de format cite sa norme et sa section ; ce qui ne repose que sur un texte
non lu se marque « non vérifié ». Index : [`references/normes.md`](references/normes.md). Hors
ligne, copies non modifiées :

- `references/rfc/` : HLS (RFC 8216 et son brouillon de 2e édition), `codecs` (6381), FLAC
  (9639), Opus (7845, 8486), Ogg (3533), Matroska (9559), HTTP et ses plages (9110), RTP (6464),
  RTSP (2326) ;
- `references/w3c/` : WebVTT, le format d'octets MSE pour ISO BMFF, le registre WebCodecs et
  l'enregistrement de chaque codec (AVC, HEVC, AAC, FLAC, Opus, PCM, AV1, VP9) ;
- `references/mpeg/` : la **syntaxe officielle** de chaque boîte MP4, publiée par MPEG (14496-12,
  -14, -15, -30 ; champs, tailles, versions, conteneurs) — elle fait foi pour la syntaxe ; le SENS
  des champs reste dans le texte ISO, payant.

Lisibles en ligne, pas copiables : 3GPP TS 26.245 (`tx3g`), les specs de codec dans MP4 (Opus,
FLAC, AV1, VP9), la spec QuickTime d'Apple. Les normes ISO/IEC sont payantes : jamais de copie
dans un dépôt. Chaque référence dit ce qui y est **vérifié** (texte lu, commande rejouée) et ce
qui n'est que **constaté** sur un flux réel : ne présente jamais le second comme une règle.

## 9. Hors de la lib

- **Le décodage vidéo** : celui du navigateur (hls.js ou HLS natif) ; pas de DASH, de DRM, ni de
  décodeur de secours. En brancher un (WebAssembly) : `references/video.md` « Un décodeur à soi ».
- **Décoder, encoder** : aucune entrée ne sort une image ni un échantillon audio DÉCODÉ.
  `@nodefony/media/format` lit des en-têtes et réécrit des octets en place ; `…/format/mp4/demux`
  rend les échantillons COMPRESSÉS d'un MP4 et la configuration de leur décodeur, `…/mp4/mux` les
  range dans un MP4 fragmenté. Décoder et encoder : WebCodecs au navigateur, ffmpeg au serveur
  (`references/ffmpeg.md`), lancé par l'application — l'assistant serveur n'appelle que son
  crochet `reencode`. Autres conteneurs (Matroska/WebM, WAV, Ogg, MPEG-TS hors HLS) : pas encore.
- **Ouvrir un fichier, indexer ses images clés** : à l'application. L'assistant
  (`@nodefony/media/server`) sert une VOD tirée d'un TS à partir des octets et de l'index qu'elle
  lui donne (`references/lecteur.md`).
- **Le direct** : recevoir le signal (SRT, RTMP, WHIP, diffusion) et compter les spectateurs : à
  l'application. Un TS reçu en H.264 et AAC se découpe en HLS sans encodeur (`createTsLive`,
  `references/reception.md`) ; pour le reste, la lib relaie ce que l'encodeur écrit
  (`createHlsLiveRelay`, `references/lecteur.md` « Servir un direct »). LL-HLS et une source distante : pas encore.
- **H.265, AV1, MPEG-2 vidéo, les groupes de tranches (FMO)** dans le flux : `format/` (HLS,
  MPEG-TS, PAFF, désentrelacement) ne lit que du H.264 de diffusion ordinaire. Dans un MP4,
  `format/mp4/*` porte la piste de tous les codecs de sa table (`references/api.md`) — sans
  jamais lire leur flux.

- **Une façade de conférence** : pas livrée. Ne cherche pas `createConference`.
- **Pas encore** : le signal d'identification des canaux, l'enregistrement de scène (la
  spatialisation de la console, elle, est livrée : `…/web/spatial`, `…/web/spatial/ui`), le
  binaural par sortie (un auxiliaire ou le solo au casque pendant que la salle reste en stéréo :
  le mode d'écoute est celui du master).
- **La téléphonie** (DTMF, SIP) : l'affaire d'un autocommutateur et d'un pont WebRTC, pas d'un
  onglet.
- **La sélection des orateurs** d'une conférence : côté serveur (SFU, extension RTP
  `ssrc-audio-level`, RFC 6464). La lib mixe ce qu'on lui donne.
- **La détection automatique casque / haut-parleurs** : aucune API ne la permet.
