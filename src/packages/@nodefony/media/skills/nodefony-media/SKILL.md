---
name: nodefony-media
metadata:
  version: 0.11.0
description: >
  Fait entendre, mesurer et mixer le son d'une application Nodefony dans le navigateur, lit et
  sert sa vidéo sans qu'un lecteur la refuse : lecteur HLS `<nodefony-player>` (relances, langue,
  différé du direct, télécommande), assistant serveur qui sert un enregistrement TS et relaie le
  direct d'un encodeur ou d'une régie, vumètre et
  normalisation, écoute de contrôle, console (solo, mix-minus, ducking), sortie en flux,
  enregistrement, spatialisation (casque HRTF, 5.1/7.1, placer une tranche, fenêtre de placement), par `nodefony/media`, `…/web`, `…/web/player`, `…/server` plutôt qu'hls.js ou
  un AudioContext à la main ; HLS, MPEG-TS, PAFF, désentrelacement GPU : `…/format`,
  `…/web/video` ; lire les pistes d'un MP4 et écrire un MP4 fragmenté, sans décoder :
  `…/format/mp4/demux`, `…/format/mp4/mux`. Dit ce qui rate sans un message (geste, autoplay, CORS, CSP, HE-AAC, PAFF, sans
  IDR) et le prouve par quatre scripts (ffmpeg, RFC 8216). À charger AVANT de brancher un son, un
  lecteur vidéo ou une piste, de servir du HLS ou un enregistrement, de lancer ses scripts.
  Déclencheurs : "pas de son", "son muet", "activer le son", "son en retard", "vumètre",
  "normaliser le volume", "LUFS", "langue audio", "audiodescription", "console de mixage",
  "mix-minus", "ducking", "enregistrer le son", "lecteur vidéo", "nodefony-player", "servir du
  HLS", "relire un enregistrement", "la vidéo ne se lit pas", "image figée", "direct en pause",
  "zap lent", "PAFF", "image qui se dédouble", "hls.js", "ffmpeg", "AudioContext",
  "son 3D", "spatialisation", "HRTF", "5.1", "7.1", "placer une source", "enceintes", "MP4",
  "fMP4", "conteneur", "lire les pistes d'un fichier", "écrire un MP4", "codec", "WebCodecs".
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

| Besoin                                                                | Où                                   |
| --------------------------------------------------------------------- | ------------------------------------ |
| brancher, mesurer, mixer du son dans le navigateur                    | **ici** (§ 2 à § 5)                  |
| lire un HLS (direct, VOD) : relances, langue, différé, télécommande   | **ici** (§ 6 « Lire »)               |
| servir de la vidéo ou du son en HLS, sans qu'un lecteur le refuse     | **ici** (§ 6, `references/video.md`) |
| vérifier un fichier, un segment, un manifeste avant de le servir      | **ici** (§ 7, les scripts)           |
| ouvrir l'écran dans un navigateur piloté, lire sa console, le mesurer | `nodefony-browser`                   |
| faire passer des octets audio sur la socket                           | `nodefony-add-realtime-binary`       |
| un canal temps réel pour piloter la lecture à distance                | `nodefony-add-realtime-channel`      |
| réserver un flux aux personnes habilitées                             | `nodefony-protect-route`             |
| un symptôme sans cause connue (404, 403, erreur au journal)           | `nodefony-troubleshoot`              |

**Ordre de lecture selon la tâche** — ne lis que ta ligne :

| Tâche                                              | Lire, dans l'ordre                                                                            |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| un lecteur vidéo HLS dans une page                 | § 6 « Lire », § 5, puis [`references/api.md`](references/api.md) « Lecteur vidéo »            |
| le son d'un lecteur (vidéo ou radio) : vumètre     | § 4, § 5, puis `references/api.md` « Lecteur »                                                |
| désentrelacer une vidéo dans le navigateur         | § 6 « Au client », puis `references/api.md` « `nodefony/media/web/video` »                    |
| une console, une écoute de contrôle, un mix-minus  | § 3, § 4, puis `references/api.md` « Console » — et § 7 avant de dire « fait »                |
| relire un enregistrement TS (serveur et lecteur)   | § 6 « Servir un enregistrement », puis `references/api.md` « `nodefony/media/server` »        |
| servir un direct en HLS (régie, diffusion)         | § 6 « Servir un direct » (`createHlsLiveRelay`), § 7 (sonder la SOURCE), puis `ffmpeg.md` § 7 |
| écrire un manifeste, réparer un segment d'entrée   | § 6 « Par la lib », puis `references/api.md` « `nodefony/media/format` »                      |
| « pas de son », « image figée », « son en retard » | § 5 (navigateur) ou § 6 (flux) ; puis le script du § 7 qui constate                           |
| « direct en pause qui saute », « zap lent »        | § 6 « Lire », puis `references/video.md` « Le direct »                                        |
| un guide, un menu par-dessus le lecteur (TV, PC)   | § 6 « Par-dessus le lecteur »                                                                 |
| lire les pistes d'un MP4, écrire un MP4 fragmenté  | § 3 « Les conteneurs », § 5 « Conteneurs », puis `references/api.md` « Les conteneurs »       |
| un chiffre de performance à annoncer               | [`references/mesures.md`](references/mesures.md) avant de mesurer quoi que ce soit            |

## 2. Treize entrées, deux natures

| Entrée                              | Nature                                     | Contient                                                                                                                                 |
| ----------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `nodefony/media`                    | **isomorphe** — Node ET navigateur, 0 DOM  | types, unités, loi des faders, politique par `kind`, LUFS, pistes et langues, rendus HLS, programmes                                     |
| `nodefony/media/format`             | **isomorphe** — des octets, 0 DOM, 0 Node  | manifestes HLS, paquets MPEG-TS et segment d'entrée, en-têtes H.264, détection et réassemblage PAFF                                      |
| `nodefony/media/format/core`        | **isomorphe** — des octets, 0 DOM, 0 Node  | le socle des conteneurs : contrat (`IByteSource`, `IDemuxer`, `IMuxer`, pistes, échantillons), `FormatError`, bornes, chaînes de codec   |
| `nodefony/media/format/mp4/demux`   | **isomorphe** — des octets, 0 DOM, 0 Node  | `Mp4Demuxer` : les pistes d'un MP4 (progressif ou fragmenté), leurs échantillons compressés et la configuration WebCodecs de chacune     |
| `nodefony/media/format/mp4/mux`     | **isomorphe** — des octets, 0 DOM, 0 Node  | `Mp4Muxer` : un MP4 fragmenté, audio, vidéo et métadonnées horodatées, tout codec de sa table                                            |
| `nodefony/media/server`             | **isomorphe** — ECMAScript + Fetch, 0 Node | `createHlsAssistant`, `openTsVod` : une VOD HLS tirée d'un TS ; `createHlsLiveRelay` : le direct d'un encodeur, au contrat du lecteur    |
| `nodefony/media/web`                | **navigateur seul** (Web Audio)            | session, moteur, graphe, console, points de mesure, son du lecteur, vumètres, `MediaService`                                             |
| `nodefony/media/web/video`          | **navigateur seul** (WebGL)                | désentrelacement `bwdif` sur le GPU                                                                                                      |
| `nodefony/media/web/spatial`        | **navigateur** (Web Audio), géométrie pure | placer une source au casque (HRTF), en stéréo ou sur 5.1/7.1 (VBAP) ; diffuser une stéréo sur un ampli multicanal ; refus codés          |
| `nodefony/media/web/spatial/ui`     | **navigateur** (canvas 2D), géométrie pure | la fenêtre de placement : peintre (tête, enceintes, palets) et gestes (glisser, double-clic, clavier réglable, ARIA), sans framework     |
| `nodefony/media/web/player`         | **navigateur seul** (MSE ou HLS natif)     | `createPlayer` : lecture HLS (hls.js chargé à la demande, ou natif), relances, chien de garde, pistes, différé, chronologie, `probePaff` |
| `nodefony/media/web/player/element` | **navigateur seul** (Custom Elements)      | `defineNodefonyPlayer()` : `<nodefony-player>`, au contrat `HTMLVideoElement`, clavier et télécommande                                   |
| `nodefony/media/testing`            | **isomorphe** — pour les tests             | signaux de référence déterministes (sinus, bruit) et mesures de saut, pour tester TA chaîne de son                                       |

Le serveur importe `nodefony/media` pour **parler le même vocabulaire** que le navigateur (pistes,
niveaux à l'échelle de l'élément `level` de GStreamer), `nodefony/media/format` pour écrire ses
manifestes et préparer ses segments, `nodefony/media/server` pour servir un enregistrement au
lecteur. Il n'importe jamais `media/web`, `media/web/video` ni `media/web/player` ;
`media/web/spatial` se charge sans DOM, pour vérifier une scène (dispositions, positions) avec les
mêmes codes que le navigateur.
`nodefony/media/server` n'ouvre aucun fichier et ne lance aucun processus : les octets et un
éventuel ré-encodage viennent de l'application.

Des entrées **séparées** : chacune ne pèse que ce qu'elle contient. Un lecteur audio n'importe
ni les formats ni le désentrelaceur ; qui lit un MP4 ne paie pas son écriture, et inversement ; le lecteur vidéo (`web/player`) ne tire ni la console son
ni le désentrelaceur — l'application les branche (`attach`, `canvasRenderer`) ; hls.js n'est
chargé qu'au premier lecteur qui en a besoin. Ne les réexporte pas d'un module commun.

`nodefony/media/format` travaille sur des `Uint8Array` — jamais un `Buffer`, jamais un fichier :
c'est à l'appelant de lire les octets (côté serveur, `new Uint8Array(buffer.buffer,
buffer.byteOffset, buffer.byteLength)` donne une vue sans copie). Plusieurs fonctions **réécrivent
leur tampon en place** (`prepareEntry`, `entrySegment`, `alignAdts`, `nullPacket`) : leur donner
une copie si l'original doit rester intact (cache, fichier projeté en mémoire).

**Aucun framework d'interface** : la lib appelle Web Audio et le DOM ; Svelte, Vue ou React
l'appellent, elle ne les connaît pas (§ 5).

Vérifie d'abord que la version installée déclare ces entrées (`exports` de
`node_modules/nodefony/package.json`) : sans elles, ce skill décrit une lib que l'application n'a
pas — monter le framework (`nodefony-upgrade`) avant d'écrire une ligne.

Chaque export, avec sa signature : [`references/api.md`](references/api.md).

## 3. Quel besoin → quelle façade

| Tu veux…                                                                | La façade                                                                                  |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| le son d'un `<video>`/`<audio>` : vumètre, spectre, LUFS, normalisation | `composeMedia(kernel)` → `media.audio`, `media.meters`                                     |
| proposer les langues (VF, VO, audiodescription)                         | `trackLabel`, `preferredTrack`, `parseAudioRenditions` ; `media.announceTrack()`           |
| basculer entre programmes en fondu                                      | `createProgramSelector(ctx, { fadeMs })` → `add(id, node, group?)`, `select(id)`           |
| écouter en contrôle sans ouvrir de micro                                | `createMonitor(ctx, programs)` → `output`, `selector`, `read(id, out)`                     |
| une console : tranches, sous-groupes, auxiliaires, solo PFL/AFL         | `createConsole(graph)` → `addChannel(id, { kind, … })`                                     |
| envoyer le mix ailleurs (WebRTC, enregistreur)                          | `console.addOutput(id, "master", { layout: "stereo" })` → `.stream`                        |
| un retour sans sa propre voix (N-1)                                     | `console.createMixMinus(id, { from, exclude })`                                            |
| baisser la musique quand quelqu'un parle                                | `console.channel(id).duck({ by: [idVoix], depthDb })` — tranche `music` seulement          |
| savoir si quelqu'un parle                                               | `await createVoiceActivityTap(ctx, from)` → `speaking`, `onChange`                         |
| enregistrer un mix                                                      | `createRecorderTap(ctx, from)` → `start()`, `await stop()` ; `recordingType()` : le format |
| un routage à toi                                                        | `createAudioEngine(bus)` → `attachSource`, `createBus`, `connect`                          |
| une console spatialisée (casque, 5.1, 7.1)                              | `createConsole(graph, { spatial: consolePlacement })` → `listen("hrtf" \| "speakers" …)`   |
| placer une tranche autour de l'auditeur                                 | `console.channel(id).place({ azimuth, distance?, elevation? })`                            |
| la fenêtre où l'on glisse les sources                                   | `createPlacementController({ canvas, … }, { mode, sources, onPlace })` (`…/spatial/ui`)    |
| une stéréo sur toutes les enceintes                                     | `console.channel(id).diffuse("front" \| "matrix" \| "all")` — tranche `music` stéréo       |

Et pour l'image et les flux — `nodefony/media/format` (serveur ou navigateur) et
`nodefony/media/web/video` (navigateur) :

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
| désentrelacer une `<video>` à l'écran                         | `deinterlace(video, canvas, { onFailure, …options })` → `stop()`, `status()`, `setFieldOrder()` |

Et pour les conteneurs — `nodefony/media/format/core`, `…/mp4/demux`, `…/mp4/mux` (serveur ou
navigateur). Un **conteneur** range des pistes (MP4, Matroska, WAV…), un **codec** les compresse
(PCM, Opus, H.264…) ; ces entrées ouvrent et fabriquent des conteneurs, **jamais un codec** :
décoder revient à WebCodecs (`AudioDecoder`, `VideoDecoder`) ou à ffmpeg.

| Tu veux…                                                       | La façade                                                                                      |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| savoir ce que contient un MP4 (pistes, codecs, durée, langues) | `await new Mp4Demuxer(source).open()` → `tracks`, `durationS`, `tags`, `notes`                 |
| les échantillons d'une piste, à donner à WebCodecs             | `demuxer.samples({ tracks: [id] })` ; `track.config` se passe tel quel à `decoder.configure()` |
| se placer à un instant                                         | `await demuxer.seek(s)` → l'instant réel de l'image clé ; `samples()` repart de là             |
| un fichier du serveur comme source ou cible                    | `await fileByteSource(handle)`, `fileByteSink(handle)` (`nodefony/media/server`)               |
| un tampon en mémoire comme source                              | `bytesSource(uint8array)`                                                                      |
| écrire un MP4 fragmenté (prise, export, scène)                 | `new Mp4Muxer(sink)` → `addTrack(piste)`, `start()`, `write(échantillon)`…, `finish()`         |
| changer de codec à l'écriture                                  | changer `config.codec` (et sa `description`) ; rien d'autre                                    |

Et pour lire et servir — `nodefony/media/web/player`, `…/player/element` (navigateur) et
`nodefony/media/server` (serveur) :

| Tu veux…                                                    | La façade                                                                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| lire un HLS (direct ou VOD) : relances, langue, plein écran | `defineNodefonyPlayer()` puis `<nodefony-player src live>` ; sans élément : `createPlayer(video, { source })` |
| mettre le direct en pause sans qu'il reparte au direct      | option `timeshift` (secondes de différé)                                                                      |
| savoir où passe le temps d'un zap                           | `state.timeline`, détail de l'événement `firstframe`                                                          |
| pas d'écran noir au zap (dernière image gardée)             | attribut `keep-frame` ; sans élément : `player.on("emptying", …)` puis copier l'image                         |
| dire au serveur si ce navigateur décode le PAFF             | `await probePaff({ init, segment, mime })` → attribut `paff`                                                  |
| servir un enregistrement TS en HLS, réparé pour Chrome      | `createHlsAssistant({ open, reencode? })` → `respond(id, fichier, query)` ou `handle(request)`                |
| relayer le direct qu'un encodeur écrit (régie, diffusion)   | `createHlsLiveRelay({ open, reencode? })` → `respond(id, fichier, query)` ou `handle(request)`                |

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
- **Une sortie en flux est MONO par défaut** (`addOutput`, `createMixMinus`) : demander
  `{ layout: "stereo" }` pour un mix. Son `.stream` vaut `null` hors temps réel
  (`OfflineAudioContext`).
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
import { MediaRouteError, composeMedia } from "nodefony/media/web";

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
| LUFS en `failed`, vumètres en repli            | worklet refusé : page HTTP hors `localhost`, ou CSP qui refuse le module (chargé par `blob:`)                                                                                                  | servir en HTTPS ; la CSP par défaut du framework (`worker-src 'self' blob:`) le laisse passer, une CSP resserrée peut le refuser — directive à lire dans le refus de la console              |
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
- **Spatialisation** (`references/api.md`, `…/web/spatial` et `…/web/spatial/ui`) :
  - **5.1 ou 7.1 sans la sortie qui va avec** : `listen("speakers")` lève `SpatialError`
    `channels` si `destination.maxChannelCount` ne suffit pas — jamais un repli silencieux. Lire
    `maxChannelCount` d'abord : il vaut ce que le système déclare pour la sortie (un ampli en HDMI
    compris).
  - **Au-delà du 5.1, le navigateur ne sait pas mélanger** : les bus multicanaux sont en
    `channelInterpretation = "discrete"`. Ne pas brancher un nœud à soi entre deux sans le
    régler pareil.
  - **L'enregistrement et les flux restent stéréo**, et ce n'est pas un repli : ils prennent le
    jumeau stéréo du bus (`twin`), le mix tel qu'il sonnerait en mode stéréo. Les places 3D ne
    sont pas dans le fichier : l'enregistrement de scène n'est pas livré.
  - **Une tranche placée n'écoute plus sa balance** : `pan(v)` y devient
    `place({ azimuth: asin(v) })`, l'arrière replié sur l'avant. Restaurer une place par
    `place(state.position)`, jamais par `pan(state.pan)`.
  - **Sans `spatial: consolePlacement`**, la console reste stéréo : `place`, `diffuse` et
    `listen` autre que `"stereo"` lèvent `MediaGraphError` `unsupported`. C'est voulu (le poids
    du placement n'est chargé que si on l'injecte).
  - **La fenêtre de placement ne touche pas au son** : elle rend un `patch` à `onPlace`, et c'est
    l'application qui appelle `place`. Une place passe par `setPosition`, jamais par
    `setSources` (qui refait les vignettes). Au changement de densité d'écran, rappeler
    `resize()`.
  - **Le pointeur d'abord** : glisser à la souris, au trackpad, au doigt ; le double-clic et le
    clavier sont des raccourcis. Poser des boutons visibles pour `front()` et `undo()`. Pointeur
    imprécis (télécommande gyroscopique) : `grabRadius` et `snapDegrees`.
  - **Des touches à l'application** (télécommande prise par sa navigation) : `ui.step(axe,
signe)`, jamais `stepPlacement` puis `place` à la main — sans quoi ni rond pointillé ni
    `undo()`. Un geste de pas se clôt après `stepPauseMs` (1500 ms) sans pas.
  - **Son focus à elle** : la navigation de l'application porte le focus sur le palet →
    `ui.showFocus(true)` ; compter sur `canvas.focus()` ne montre rien sans `:focus-visible`.
  - **« Parle »** : `ui.setActive(id, on)` dans le `onChange` du témoin de parole, au
    changement ; jamais une boucle par image, jamais un détecteur de plus pour la fenêtre.
  - **Palets confondus** : un nom par groupe (« Basse +10 »), chaque palet à sa place. N'écarter
    ni ne réécrire les noms soi-même : qui est là se lit dans `aria-valuetext` ou
    `ui.painter.crowd(frame, i)`.
- **Conteneurs** (`references/api.md`, « Les conteneurs ») :
  - **Le PCM ne passe pas par `AudioDecoder`** : dans Chrome 158, décoder du `pcm-s24` puis
    lire l'`AudioData` (`copyTo`, f32 comme format natif) **bloque le fil principal** de la page
    (mesuré le 2026-12-11). Le PCM n'a rien à décompresser : convertir ses octets soi-même.
  - **Chrome lit le FLAC, il ne l'écrit pas** : `AudioEncoder` refuse `flac` (mesuré, 44,1 à
    96 kHz). Le décodage, lui, est sans perte en 2, 6 et 8 canaux, 16 et 24 bits.
  - **L'amorçage n'est pas appliqué** : `track.delay.primingFrames` (Opus, AAC) est rendu, à
    l'appelant de jeter ces trames — sinon le son est décalé et commence par un clic.
  - **L'ordre des canaux est celui du fichier** (`track.channelOrder`), jamais réordonné : un
    5.1 FLAC met les surrounds en arrière (`BL BR`), le 5.1 de la lib en latéral (`SL SR`).
  - **Un échantillon lu est une vue** sur la fenêtre de lecture (256 Kio) : le garder retient la
    fenêtre entière ; `slice()` ce qui doit durer. À l'écriture, l'inverse : les octets sont lus
    à la fermeture du fragment, ne pas réutiliser le tampon avant.
  - **L'extension ne compte pas** : seul le début du fichier décide (`signature` sinon).
  - **Sans `writeAt`** (cible qui ne revient pas en arrière : flux réseau), la durée totale du
    fichier fragmenté reste inconnue des lecteurs qui ne lisent que l'en-tête.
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
import { defineNodefonyPlayer } from "nodefony/media/web/player/element";
import type { INodefonyPlayerElement } from "nodefony/media/web/player/element";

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

- **Attributs** : `src`, `live`, `entry`, `paff`, `audio-lang`, `autoplay`, `muted`, `controls`,
  `keep-frame`.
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

### Par-dessus le lecteur : guide, menus — télécommande, pointeur, plein écran

Ce que la page pose AU-DESSUS de `<nodefony-player>` est à l'application ; ces pièges ne lèvent
aucune erreur, ils se voient (constatés sur une borne TV pilotée à la télécommande et au pavé
tactile, et dans un navigateur d'ordinateur).

- **Plein écran = un seul élément affiché.** Le navigateur ne montre plus que l'élément passé à
  `requestFullscreen()` : un guide posé à côté du lecteur disparaît. Le rendre DANS ce cadre
  (un emplacement prévu par le composant du lecteur), et le fermer sur `fullscreenchange` :
  Échap fait sortir du plein écran, le navigateur l'impose.
- **Le repère du `position: fixed` n'est pas toujours l'écran.** `container-type`, `transform`,
  `filter` — et une animation de `transform` en `animation-fill-mode: both` ou `forwards`, même
  finie — font d'un ancêtre le repère : la couche se cale sur lui et son `overflow: hidden` la
  coupe. Couper l'animation tant que la couche est ouverte, ou garder le cadre à la taille de
  l'écran.
- **Les raccourcis du lecteur jouent sous la couche.** Un lecteur écoute `keydown` sur `window`
  (↑ ↓ changent de flux) : la couche écoute en CAPTURE et `stopImmediatePropagation()` ce
  qu'elle traite. Télécommande : une pile d'intercepteurs, le dernier ouvert passe d'abord.
- **Une fenêtre à la fois.** Menus, réglages du son et guide qui s'empilent se recouvrent : en
  ouvrir une ferme l'autre, et toutes se ferment au chargement et en panne. La couche ouverte, le
  chargement et le bandeau du lecteur se masquent (ils transparaissent sinon).
- **Le survol déplace le focus sur un VRAI mouvement seulement.** Quand la liste défile sous un
  pointeur immobile, Chrome renvoie un mouvement aux mêmes coordonnées : l'ignorer, comme tout
  survol dans les 400 ms qui suivent une touche. Une ligne qui se déplie au survol pousse les
  autres sous le pointeur, qui en déplie une autre : en cascade.
- **Deux doigts : additionner les crans.** L'inertie du pavé envoie des dizaines de `wheel` :
  un pas par 50 à 60 px de `deltaY` cumulé ; un geste horizontal compté une fois par 600 ms.
  Un geste reste un raccourci : chaque action a sa cible visible (◀ ▶ ▲ ▼ ✕), sinon le pointeur
  est coincé.
- **Le pointeur caché à l'inactivité l'est aussi dans la couche** (`cursor: none` du cadre,
  hérité) : `cursor: auto` à la racine de la couche.
- **Le focus de la borne** : `:focus`, pas `:focus-visible` — après un clic du pavé,
  `:focus-visible` est faux et la télécommande perd sa marque.
- **Tailles lues à 4-5 m** (référence tvOS, écran de 1080 lignes) : texte 29 px, légendes 23 px
  au moins, titres 38 px. Une unité `min(100vh / 1080, 100vw / 1920)` tient un écran plus haut
  que 16:9 ; sur un ordinateur (60 cm), 70 % de ces tailles. Les règles globales de l'app (hauteur
  mini d'un bouton pour le doigt, cadre de bouton) s'appliquent AUSSI dans la couche : des
  pastilles rondes deviennent des ovales — les remettre à zéro à sa racine.
- **Appareil faible** (carte ARM) : pas de `backdrop-filter` sur la vidéo ; une page opaque, le
  son continue.

### Ce que les lecteurs refusent

Un fichier média se sert par `this.renderMediaStream(fichier)` (requêtes `Range` → `206`), jamais
par un flux écrit à la main ; la sortie d'un processus (ffmpeg en direct) relève du flux d'octets
du framework. Les deux pages installées :

```bash
node node_modules/@nodefony/devkit/skills/nodefony-dev/scripts/docs.mjs renderMediaStream
```

Le lecteur prend hls.js sur **MSE** dès que le navigateur l'a (Safari compris), le HLS natif
seulement sans lui (iPhone ancien) ; le natif d'Apple lit le TS sans aide, hls.js refuse en
bloc ce qu'un décodeur signale. **Sonde la source AVANT d'écrire la commande** (`probe.mjs`, § 7) :
chaque ligne ci-dessous se détecte en une commande, et coûte une demi-journée sinon.

| Le flux…                                    | Le lecteur…                                                                                                                                        | Le geste                                                                                                   |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| porte son son en **HE-AAC**                 | remuxé en fMP4 : refusé (`bufferAppendError`) ; en TS, hls.js le lit — mais le premier segment d'un direct neuf peut le bloquer sans erreur fatale | AAC-LC stéréo 48 kHz si l'on remuxe ; en TS, surveiller le démarrage (`ffmpeg.md` § 1)                     |
| a un codec hors AAC / H.264 (MPEG-2, AC-3…) | ne le décode pas, selon le navigateur                                                                                                              | `MediaSource.isTypeSupported()`, sinon ré-encoder                                                          |
| est **entrelacé**                           | l'affiche tissé : tout ce qui bouge se dédouble                                                                                                    | au serveur si l'on ré-encode, sinon au client : `deinterlace`                                              |
| est codé par **trame** (PAFF)               | Chrome : rien (MSE et WebCodecs), en TS comme en fMP4, trames fusionnées ou non ; le HLS natif d'Apple lit le TS copié                             | `probePaff` → `paff=none` → variante ré-encodée au serveur ; `mergePaffSegment` ne sert qu'à WebKit en MSE |
| n'a **aucune IDR**                          | lecteur natif en TS : son seul                                                                                                                     | fMP4 (init + segments) ; ne pas annoncer `INDEPENDENT-SEGMENTS`                                            |
| s'ouvre **sans SPS/PPS** devant             | rien jusqu'aux prochains paramètres                                                                                                                | fMP4 (l'init les porte) ou `dump_extra=freq=keyframe`                                                      |
| son et image ne partent pas ensemble        | remuxé en fMP4 par ffmpeg : son décalé d'autant                                                                                                    | son en TS                                                                                                  |
| entre sur une image I suivie de MMCO        | MSE, après un saut : `PIPELINE_ERROR_DECODE`                                                                                                       | `prepareEntry` + `entrySegment`, lecteur neuf à chaque saut                                                |
| est **rejoint en direct** sans IDR          | Chrome, selon l'instant : écran noir ~2 s puis arrêt, ou `PIPELINE_ERROR_DECODE`                                                                   | un nouvel essai ; ne jamais classer le flux PAFF ou cassé sur cette seule erreur                           |
| vient d'une autre origine                   | hls.js : erreur réseau ; Web Audio : silence                                                                                                       | CORS sur manifestes ET segments (`hls-check.mjs --origin`)                                                 |

### Servir un enregistrement : l'assistant

`createHlsAssistant` sert une VOD HLS tirée d'un fichier MPEG-TS (ou M2TS) et de ses images clés,
au contrat du lecteur : capacité PAFF (`paff=`), segment d'arrivée réparé (`entry=1&at=`),
premier segment court (2 s) et segment suivant lu d'avance. Une instance pour l'application, dans
un service :

```ts
import { createHlsAssistant } from "nodefony/media/server";
import type { HlsQuery, IHlsReply } from "nodefony/media/server";

readonly #hls = createHlsAssistant({
  // `null` : inconnu (404). Les octets viennent de l'application : fichier, disque réseau…
  open: async (id) => {
    const rec = await this.recordings.find(id);
    if (rec === null) return null;
    return {
      bytes: { size: rec.size, read: (from, to) => readRange(rec.path, from, to) }, // [from, to) entiers
      keyframes: rec.keyframes, // { ms, offset }[] croissants : l'index de l'enregistreur
      packet: 188, // 192 pour un M2TS
    };
  },
});

hls(id: string, file: string, query: HlsQuery, range?: string): Promise<IHlsReply> {
  return this.#hls.respond(id, file, query, range); // file : `index.m3u8` ou `{n}.ts`
}
async remove(id: string): Promise<void> {
  /* … effacer l'enregistrement … */
  this.#hls.forget(id); // effacé ou modifié : oublier ce qui en est retenu
}
```

Un contrôleur Nodefony ne reçoit pas la `Request` Fetch (donc pas `handle(request)`) : il passe
ses `@Param`/`@Query` à `respond` et rend une `Response`, ce qu'un contrôleur peut rendre :

```ts
@route("recording-hls", { path: "/hls/{id}/{file}", method: "GET" })
async hls(
  @Param("id") id: string,
  @Param("file") file: string,
  @Query("paff") paff?: string,
  @Query("entry") entry?: string,
  @Query("at") at?: string,
  @Headers("range") range?: string, // Safari et l'iPhone lisent les segments par plages
) {
  const r = await this.recordings.hls(id, file, { paff, entry, at }, range);
  return new Response(r.body, { status: r.status, headers: r.headers });
}
```

Côté page : `<nodefony-player src="…/hls/42/index.m3u8" entry controls>`.

- **PAFF** : détecté sur le début du fichier (`fieldCoded`). Un navigateur qui déclare `none`
  (ou rien) reçoit la variante ré-encodée si l'application la fournit (`reencode`, son processus
  à elle : `references/ffmpeg.md`), sinon la copie — qu'il ne décodera pas dans Chrome.
- **Cache** : posé par l'assistant (manifeste `no-cache`, segment `private, max-age=3600`,
  segment d'arrivée `no-store`) — ne pas le réécrire.
- **Journal** : chaque requête HLS écrit son entrée (~2 lignes ; un direct à deux spectateurs :
  ~7,7 Mo par heure). En production (format `json`), l'alléger par
  `log.requestLogger.sampleRate` ou `log.requestLogger.nominal` dans la configuration du kernel.

### Servir un direct : le relais

Un encodeur (ffmpeg, la régie, la diffusion reçue) écrit un direct HLS dans un dossier ;
`createHlsLiveRelay` le sert au contrat du lecteur. Il réduit les URI des listes à leur nom et y
recopie `paff=`. Il attend `readySegments` segments avant de donner le premier manifeste. Il
sert la variante d'une source PAFF (TS ou fMP4) à `none` et la copie fMP4 réassemblée à `merged`, et répare le segment d'arrivée (`entry=1`)
seulement s'il ne commence pas par une IDR. **Un flux conforme passe octet pour octet** : rien
n'est lu au-delà des en-têtes.

```ts
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createHlsLiveRelay } from "nodefony/media/server";
import type { ILiveSource } from "nodefony/media/server";

// Le dossier où l'encodeur écrit : le nom du manifeste d'entrée, et ses fichiers par leur nom.
const folder = (dir: string, playlist: string): ILiveSource => ({
  playlist,
  read: (name) => readFile(join(dir, name)).catch(() => null), // absent : null
});

readonly #live = createHlsLiveRelay({
  open: async (id) => {
    const dir = await this.encoders.start(id); // son processus à elle : `references/ffmpeg.md` § 7
    return dir === null ? null : folder(dir, "master.m3u8");
  },
});
// Encodeur relancé ou arrêté (il renumérote depuis 0) : `this.#live.forget(id)`.
```

Le contrôleur est celui de l'assistant (ci-dessus) : il passe `@Param("id")`, `@Param("file")`
et `@Query("paff")`, `@Query("entry")` à `respond`. Côté page :
`<nodefony-player src="…/live/7/index.m3u8" live entry>`.

Restent à l'application : recevoir le signal (SRT, RTMP, diffusion), le mettre en HLS, compter
les spectateurs, arrêter l'encodeur. Le réglage d'une régie et ses commandes :
`references/ffmpeg.md` § 7. Les pièges (quota de flux, spectateur qui attend, segments
réutilisés) : `references/video.md` « Le direct ». Le HLS natif charge lui-même ses segments, si
bien que les paramètres du manifeste (`paff=`…) ne les atteignent pas. Le relais les recopie
donc dans chaque adresse qu'il écrit.

**À la main (`nodefony/media/format`)** : quand le serveur ne passe pas par le relais ni par
l'assistant, la lib juge et répare les octets sans décoder une image :

```ts
import {
  entryKeys,
  entrySegment,
  planSegments,
  prepareEntry,
  psiOf,
  videoPidOf,
  vodPlaylist,
} from "nodefony/media/format";

// Une fois par enregistrement : `index` = ses images clés ({ ms, offset }), `size` = sa taille.
const segments = planSegments(index, size, 4000); // ≈ 4 s, chacun ouvert sur une image clé
const manifest = vodPlaylist(segments, (n) => `seg/${n}.ts`);
const psi = psiOf(head); // PAT + PMT, lues dans le début du fichier (`head`)
const videoPid = psi === null ? null : videoPidOf(psi);

// Le segment où le lecteur ENTRE après un déplacement à `atMs` dans le segment `seg` :
// `bytes` = une COPIE des octets [seg.start, seg.end) du fichier (elle est réécrite).
const keys = entryKeys(index, seg, atMs).map((offset) => offset - seg.start);
if (videoPid !== null) {
  const key = prepareEntry(bytes, videoPid, keys); // null : aucune entrée lisible ici
  entrySegment(bytes, videoPid, key ?? 0); // 0 : la vidéo reste entière, le son est aligné
}
// Répondre : `psi` puis `bytes`. Les segments suivants partent tels quels.
```

- `prepareEntry` rend `null` si aucune image clé du segment n'est une entrée lisible : la vidéo
  part entière (rang `0`), le décodeur se calera sur ce qu'il peut.
- Ces fonctions lisent du TS à paquets de **188 octets** : un M2TS (192) passe d'abord par
  `stripM2ts`, et un rang dans le segment se convertit (× 188 / 192).
- La lib n'ouvre aucun fichier et ne construit pas l'index des images clés : il vient de ton
  enregistreur, ou de `ffprobe` (`references/ffmpeg.md`).

**Au client (`nodefony/media/web/video`)** — quand le serveur copie une vidéo entrelacée :

```ts
import { deinterlace } from "nodefony/media/web/video";

// Le canvas recouvre la <video>, qui reste dessous et joue le son.
const handle = deinterlace(video, canvas, {
  onFailure: (why) => {
    // "black" : le GPU ne reçoit pas l'image ; "frozen" : la lecture avance sans image neuve.
    canvas.hidden = true; // rendre l'écran à la <video>
    handle?.stop();
  },
});
if (handle === null) canvas.hidden = true; // pas de WebGL : la vidéo reste affichée telle quelle
```

- La vidéo doit être de la **même origine** que la page, ou servie avec CORS et
  `crossOrigin` posé : sinon WebGL refuse la texture (`status().error`).
- Le canvas prend la taille de l'image **décodée** : sa mise à l'échelle (et les pixels non
  carrés) se règle en CSS, pas par `width`/`height`.
- `stop()` au démontage, toujours : la boucle tient un contexte WebGL.
- Défaut `lookahead: true` : rendu exact, image en retard d'une image (40 ms) sur le son ;
  `lookahead: false` supprime le retard. Sur une machine lente la qualité descend seule
  (`adaptive`) ; `status()` dit ce qui tourne réellement (`algorithm`, `rate`, `clock`, `cpuMs`).

Le détail, les causes et ce qui est mesuré ou seulement constaté :
[`references/video.md`](references/video.md). Les commandes ffmpeg, option par option :
[`references/ffmpeg.md`](references/ffmpeg.md). Le même travail côté GStreamer :
[`references/gstreamer.md`](references/gstreamer.md).

## 7. Prouver que c'est fait

Les scripts lancent ffprobe et ffmpeg **sans shell** (mêmes commandes sous Windows) et rendent du
JSON. Ils exigent ffmpeg — dans le PATH, ou désigné par `FFMPEG_PATH` et `FFPROBE_PATH` ;
`hls-check.mjs` n'a besoin que de Node. Code de sortie : `2` pour un mauvais usage, une entrée
absente ou un outil manquant ; `decode-check.mjs` et `hls-check.mjs` rendent `1` sur un défaut ;
`probe.mjs` et `levels.mjs` rendent `0` dès qu'ils ont mesuré — c'est `warnings` qu'il faut lire.

```bash
node node_modules/@nodefony/devkit/skills/nodefony-media/scripts/probe.mjs enregistrement.ts
node node_modules/@nodefony/devkit/skills/nodefony-media/scripts/decode-check.mjs segment.ts --strict
node node_modules/@nodefony/devkit/skills/nodefony-media/scripts/decode-check.mjs seg_00042.m4s --init init.mp4
node node_modules/@nodefony/devkit/skills/nodefony-media/scripts/levels.mjs voix.wav
node node_modules/@nodefony/devkit/skills/nodefony-media/scripts/hls-check.mjs https://hote/live/index.m3u8 --live 2
```

| Script             | Répond à                                                                                                     | À savoir                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `probe.mjs`        | pistes, langues et rôles, codecs à risque, entrelacement, PAFF, IDR ou non, SPS/PPS absents, écart son/image | lit un ÉCHANTILLON (`--frames`, 250 images) ; `warnings` donne le geste                               |
| `decode-check.mjs` | le décodeur se plaint-il ? erreurs regroupées et comptées                                                    | juger un SEGMENT servi, pas une capture coupée ; `--init` pour un `.m4s` ; `--duration` sur un direct |
| `levels.mjs`       | crête, RMS, LUFS, crête vraie de référence, pour étalonner un vumètre de la lib                              | silence = `"-inf"` ; `--stream 0:a:m:language:fra` choisit la piste                                   |
| `hls-check.mjs`    | le manifeste respecte-t-il la RFC 8216 ? chaque défaut cite sa section                                       | `--live N` en direct, `--origin` pour CORS ; ne décode rien                                           |

Sur un direct, borne toujours la lecture (`--duration`, `--frames`) : sans fin de flux, ffmpeg ne
rend jamais la main (les scripts coupent à 120 s, `--timeout`).

Et dans l'application :

- **Sous Node, rendu réel** : `node-web-audio-api` (devDependency, version exacte) rend le graphe
  dans un `OfflineAudioContext` — passer la fabrique par `createContext`. Un test de fondu doit
  **tomber** si l'on remplace la rampe par un saut : mesurer le plus grand écart entre deux
  échantillons voisins du rendu. Ni `<audio>`/`<video>` (pas de `MediaElementAudioSourceNode`), ni
  `MediaRecorder` n'existent sous Node. Les pièges de `node-web-audio-api` (2.2.0) :
  - l'importer par son nom (`from "node-web-audio-api"`) ; ses classes sont typées comme celles
    du DOM. `AudioWorkletNode` n'est pas global : le poser (`vi.stubGlobal`) pour le code qui
    l'attend ;
  - `getChannelData()` rend une vue que le moteur peut libérer ou réécrire : copier par
    `copyFromChannel()` avant de mesurer ;
  - `OfflineAudioContext.suspend(t)` est parfois rejeté (enregistrement asynchrone : attendre
    ~20 ms, réessayer), ou échoue EN SILENCE — le geste programmé n'a pas lieu : refaire la
    scène (trois fois au plus), ne jamais juger un rendu dont un geste a manqué ;
  - les messages vers le port d'un worklet arrivent en retard : attendre l'accusé du processeur
    avant `startRendering()` ou `resume()` ;
  - un geste posé pile sur une frontière de bloc (128 trames) cache un saut : décaler ; un témoin
    « aveugle » se fait sur UN son (plusieurs sons s'annulent) ; un test anti-clic d'égaliseur se
    fait sur une COUPE (le clic y est, pas à la montée) ;
  - le code d'un processeur de worklet, chargé par `blob:`, échappe à la couverture : appeler le
    processeur directement avec un `AudioWorkletGlobalScope` factice ;
  - un rendu lourd dépasse les 5 s par défaut d'un test : délai de 30 s.
- **Au navigateur**, ce que Node ne prouve pas : élément branché, politique de lecture automatique,
  `AudioWorklet`, session (`unlock()` avec et sans geste), lecteur vidéo — avec `nodefony-browser`.
  Les pièges d'un banc :
  - `element.click()` en JavaScript n'est PAS une activation : `unlock()` reste `suspended`,
    `play()` avec le son rejette. Un vrai geste : le clic du pilote, ou CDP
    `Input.dispatchMouseEvent` ; pour le plein écran, CDP `Runtime.evaluate` avec
    `userGesture: true` ;
  - ouvrir une vraie page de l'application en `http://127.0.0.1` : `about:blank` n'a pas
    `VideoDecoder` ; `https://localhost` a échoué là où `127.0.0.1` passe (cause **supposée** :
    `::1`) ; une page d'erreur (`default-src 'none'`) ou `data:` bloque le média ;
  - ne pas contourner la CSP (`bypassCSP`) : un refus de production passerait inaperçu ;
  - un avertissement de console fait échouer le banc ; tester le build SERVI, pas seulement le
    serveur de développement (un `.wasm` servi en développement peut répondre 404 en production :
    extensions de la route des statiques) ;
  - un banc qui empaquette lui-même ses modules définit `process.env.NODE_ENV`, absent du
    navigateur ;
  - **sans écran ≠ cible** : Chrome sans écran décode en logiciel, dessine sur le processeur, a
    parfois une horloge audio figée et une sortie muette ; le vrai Chrome essaie le décodeur
    matériel puis le logiciel. Un refus de décodage se juge dans le vrai navigateur, par
    `chrome://media-internals` (ou DevTools, onglet Media), seul juge.
- **Sur la cible** : un vumètre qui bouge ne prouve pas le son. Écouter.
- Un chiffre de performance ne vaut que par son protocole : [`references/mesures.md`](references/mesures.md).

## 8. Les normes

Une affirmation sur un format se vérifie dans sa norme. RFC 8216 (HLS) et son brouillon de
2e édition, RFC 6381 (`codecs`), RFC 6464 (niveau audio RTP), RFC 2326 (RTSP) sont **hors ligne**
dans `references/rfc/` ; H.264, MPEG-TS, MP4, AAC, BS.1770 et les specs W3C sont référencées, avec
les phrases normatives qui ont coûté cher : [`references/normes.md`](references/normes.md). Chaque
référence dit ce qui y est **vérifié** (texte fourni, commande rejouée) et ce qui n'est que
**constaté** sur un flux réel : ne présente jamais le second comme une règle.

## 9. Hors de la lib

- **Le décodage vidéo** : le lecteur (`nodefony/media/web/player`, `<nodefony-player>`) pilote
  hls.js ou le HLS natif ; le décodeur reste celui du navigateur. Pas de DASH, de DRM, ni de
  décodeur de secours. Une application qui en branche un (WebAssembly, pour une vidéo que le
  navigateur refuse) garde le lecteur pour le SON et l'horloge, et passe par trois portes :
  `hlsConfig.pLoader` (manifeste réécrit en son seul : la variante pointe sur une piste son),
  `hlsAttach` (l'origine des temps, `INIT_PTS_FOUND` : temps du média = (PTS − `initPTS`) /
  `timescale`), `frames` (ses images, pour le chien de garde) ; l'image se dessine par
  `canvasRenderer` de l'élément, calée sur `video.currentTime` ([`references/api.md`](references/api.md)).
- **Démultiplexer, décoder, encoder** : `nodefony/media/format` lit des en-têtes et réécrit des
  octets en place ; il ne sort ni image ni échantillon audio. Remuxer et ré-encoder restent
  l'affaire de ffmpeg (`references/ffmpeg.md`), lancé par l'application — l'assistant serveur
  n'appelle que son crochet `reencode`.
- **Ouvrir un fichier, indexer ses images clés** : à l'application. L'assistant
  (`nodefony/media/server`) sert une VOD tirée d'un TS à partir des octets et de l'index qu'elle
  lui donne (§ 6).
- **Le direct** : recevoir le signal (SRT, RTMP, WHIP, diffusion), le mettre en HLS, compter
  les spectateurs : à l'application. La lib relaie ce que l'encodeur écrit
  (`createHlsLiveRelay`, § 6 « Servir un direct »). LL-HLS et une source distante : pas encore.
- **H.265, AV1, MPEG-2 vidéo, les groupes de tranches (FMO)** : `format/` ne lit que du H.264 de
  diffusion ordinaire.

- **Une façade de conférence** : pas livrée. Ne cherche pas `createConference`.
- **La spatialisation dans la console** : livrée — le moteur et le placement des tranches
  (`nodefony/media/web/spatial`, `createConsole(graph, { spatial: consolePlacement })`), la
  fenêtre de placement (`nodefony/media/web/spatial/ui` : peintre et gestes ; le dialogue et les
  champs numériques restent à l'application). Pas encore : le signal d'identification des
  canaux, l'enregistrement de scène.
- **La téléphonie** (DTMF, SIP) : l'affaire d'un autocommutateur et d'un pont WebRTC, pas d'un
  onglet.
- **La sélection des orateurs** d'une conférence : côté serveur (SFU, extension RTP
  `ssrc-audio-level`, RFC 6464). La lib mixe ce qu'on lui donne.
- **La détection automatique casque / haut-parleurs** : aucune API ne la permet.
