---
name: nodefony-media
metadata:
  version: 0.2.0
description: >
  Fait entendre, mesurer et mixer le son d'une application Nodefony dans le navigateur, et sert
  sa vidéo sans qu'un lecteur la refuse : lecteur avec vumètre et normalisation, choix de langue,
  écoute de contrôle, console (solo, mix-minus, ducking), sortie en flux, enregistrement, par
  `nodefony/media` et `nodefony/media/web` plutôt qu'un AudioContext écrit à la main. Dit ce qui
  rate sans un message (geste, CORS, CSP, HE-AAC, entrelacé, flux sans IDR) et le prouve par
  quatre scripts (ffprobe, ffmpeg, RFC 8216 hors ligne). À charger AVANT de brancher un son, un
  vumètre ou une piste, de servir du HLS ou un enregistrement, ou de lancer un de ses scripts.
  Déclencheurs : "pas de son", "son muet", "son en retard", "vumètre", "normaliser le volume",
  "LUFS", "langue audio", "audiodescription", "console de mixage", "mix-minus", "ducking",
  "enregistrer le son", "servir du HLS", "la vidéo ne se lit pas", "image figée", "image qui se
  dédouble", "hls.js", "ffmpeg", "AudioContext".
---

# nodefony-media — le son du navigateur par la lib, la vidéo sans refus

> 🧭 **Arrivé ici directement ? Charge aussi `nodefony-dev`** (la conduite commune). Pour VOIR et
> mesurer l'écran qui joue, `nodefony-browser`.

> **Maintenance** : vérité courante, jamais un journal. Éditer en place ; historique = `git log`.
> Les signatures de cette page sont relevées sur le source de la lib : en cas d'écart, les types
> installés (`node_modules/nodefony/`, fichiers `.d.ts`) gagnent et cette page se corrige.

## 1. Quand m'utiliser — et quand passer la main

| Besoin                                                                | Où                                   |
| --------------------------------------------------------------------- | ------------------------------------ |
| brancher, mesurer, mixer du son dans le navigateur                    | **ici** (§ 2 à § 5)                  |
| servir de la vidéo ou du son en HLS, sans qu'un lecteur le refuse     | **ici** (§ 6, `references/video.md`) |
| vérifier un fichier, un segment, un manifeste avant de le servir      | **ici** (§ 7, les scripts)           |
| ouvrir l'écran dans un navigateur piloté, lire sa console, le mesurer | `nodefony-browser`                   |
| faire passer des octets audio sur la socket                           | `nodefony-add-realtime-binary`       |
| un canal temps réel pour piloter la lecture à distance                | `nodefony-add-realtime-channel`      |
| réserver un flux aux personnes habilitées                             | `nodefony-protect-route`             |
| un symptôme sans cause connue (404, 403, erreur au journal)           | `nodefony-troubleshoot`              |

**Ordre de lecture selon la tâche** — ne lis que ta ligne :

| Tâche                                              | Lire, dans l'ordre                                                                 |
| -------------------------------------------------- | ---------------------------------------------------------------------------------- |
| un lecteur (vidéo ou radio) avec vumètre, réglages | § 4, § 5, puis [`references/api.md`](references/api.md) « Lecteur »                |
| une console, une écoute de contrôle, un mix-minus  | § 3, § 4, puis `references/api.md` « Console » — et § 7 avant de dire « fait »     |
| servir un direct ou un enregistrement en HLS       | § 6 et § 7 d'abord (sonder la SOURCE), puis `references/video.md` et `ffmpeg.md`   |
| « pas de son », « image figée », « son en retard » | § 5 (navigateur) ou § 6 (flux) ; puis le script du § 7 qui constate                |
| un chiffre de performance à annoncer               | [`references/mesures.md`](references/mesures.md) avant de mesurer quoi que ce soit |

## 2. Deux entrées, deux natures

| Entrée               | Nature                                    | Contient                                                                                             |
| -------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `nodefony/media`     | **isomorphe** — Node ET navigateur, 0 DOM | types, unités, loi des faders, politique par `kind`, LUFS, pistes et langues, rendus HLS, programmes |
| `nodefony/media/web` | **navigateur seul** (Web Audio)           | session, moteur, graphe, console, points de mesure, lecteur, vumètres, `MediaService`                |

Le serveur importe `nodefony/media` pour **parler le même vocabulaire** que le navigateur (pistes,
niveaux à l'échelle de l'élément `level` de GStreamer). Il n'importe jamais `media/web`.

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

- **Ne crée jamais ton propre `AudioContext`.** Un élément n'a qu'UNE
  `MediaElementAudioSourceNode` dans toute sa vie : un second contexte le rend muet pour le
  premier. Le contexte de la page est `media.audio.engine.session.context`.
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
  `"running"`. **Ne teste que `=== "running"`** : la valeur rendue dans l'échec (`"suspended"` ou
  `"interrupted"`) n'est pas un contrat.
- `attach(element, transport)` **dit comment l'élément est nourri**, et lève `MediaRouteError` si
  Web Audio n'en tirerait que du silence :

  | `transport` | Ce que la lib exige                                                                 | Sinon (`e.reason`)     |
  | ----------- | ----------------------------------------------------------------------------------- | ---------------------- |
  | `"mse"`     | `currentSrc` en `blob:` (hls.js, tout lecteur MSE) — donc source déjà posée         | `not-ready`, `not-mse` |
  | `"cors"`    | `element.crossOrigin` posé AVANT `src` (et un serveur qui envoie les en-têtes CORS) | `not-cors`             |
  | `"native"`  | rien : le HLS natif est toujours refusé, l'élément joue sans mesure                 | `native-hls`           |

  Dans tous les cas : session en `running` (`not-running`), Web Audio présent (`no-web-audio`).
  Un fichier de la MÊME origine (`<audio src="/son.mp3">`) n'est pas du MSE : poser
  `crossOrigin = "anonymous"` et déclarer `"cors"`.

- `media.audio` branche toujours l'élément en `kind: "music"`. Pour un autre `kind`, ou plusieurs
  sources : le moteur (`attachSource`) ou la console (`addChannel`).
- `kind` est **obligatoire** à chaque source (`"voice" | "music" | "broadcast"`) et décide des
  traitements permis (`POLICY`, `allows(kind, traitement)`). `broadcast` (un apport protégé)
  n'accepte que la mesure, le fader et le mute ; le reste lève `MediaPolicyError`.
- Tout changement de gain passe par une rampe (`rampTo`) : un saut s'entend comme un clic.
- Réglages d'écoute : `sound.apply({ dialogue, night, lowCut, mono, normalize, gainDb })` —
  relire une valeur stockée par `sanitizeSettings(brut)`, jamais telle quelle.

## 5. Ce qui rate SANS UN MESSAGE

| Symptôme                                       | Cause                                                                                         | Le geste                                                                                                       |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| silence, aucune erreur                         | source d'une autre origine sans CORS                                                          | `crossOrigin = "anonymous"` AVANT `src` + en-têtes CORS au serveur ; transport `"cors"`                        |
| écran noir avec un lecteur MSE                 | CSP : `media-src` sans `blob:`                                                                | ajouter `blob:` à `media-src` (un lecteur MSE donne une adresse `blob:` à l'élément)                           |
| muet ou vide en production seulement           | CSP : hôte du flux absent de `media-src` (élément) ou `connect-src` (hls.js)                  | ajouter l'hôte à la directive qui le charge ; lire le refus dans la console (`nodefony-browser`)               |
| LUFS en `failed`, vumètres en repli            | worklet refusé : page HTTP hors `localhost`, ou CSP qui refuse le module (chargé par `blob:`) | servir en HTTPS ; autoriser `blob:` pour les scripts de worklet — directive à lire dans le refus de la console |
| **l'image se fige**, `paused === false`        | contexte suspendu alors qu'une vidéo y est branchée                                           | ne jamais `suspend()` un contexte qui porte une vidéo affichée ; `release()` seulement quand elle part         |
| élément muet après `release()`                 | `release()` suspend le contexte                                                               | `unlock()` puis `attach()` de nouveau ; pour rendre le son direct sans suspendre : `detach()`                  |
| pas de vumètre avec le lecteur natif           | HLS natif : son hors de portée de Web Audio                                                   | déclarer `"native"`, attraper `native-hls`, afficher sans vumètre                                              |
| niveau qui bouge quand un compresseur s'insère | `DynamicsCompressorNode` applique un gain de rattrapage non réglable                          | corriger après lui (`trimDb` du préréglage) et MESURER la courbe, ne pas la supposer                           |

- **Ne déduis jamais casque ou haut-parleurs du libellé d'un périphérique** : illisible sans
  permission micro, et faux. C'est un réglage de l'utilisateur.
- **L'écoute ne demande jamais le micro.** Un mode contrôle qui appelle `getUserMedia` est faux —
  y compris par `revealDevices()`, qui OUVRE le micro un instant pour lire les libellés : seulement
  sur demande explicite de l'utilisateur.
- **Avant d'accuser le lecteur, écoute un décodage ffmpeg de la source** (§ 7) : un son abîmé
  l'est souvent dès la source.

**Dans un composant** (Svelte, Vue, React) : le service vit dans un **module**, pas dans le
composant — il survit aux changements d'écran. Le composant appelle `unlock()` dans son gestionnaire
de clic, `attach()` quand l'élément a sa source, `detach()` au démontage, et se désabonne
(`media.subscribe` et `media.meters.subscribe` rendent chacun de quoi le faire). Les niveaux
arrivent par `media.meters.subscribe` et se dessinent dans un canvas (`createMeterPainter`) :
jamais un état réactif mis à jour à chaque image. Profils, à passer à
`composeMedia(kernel, { profile })` : `FULL_PROFILE` (défaut), `LITE_PROFILE` (petite machine),
`CALM_PROFILE` (`prefers-reduced-motion`).

## 6. Servir la vidéo — ce que les lecteurs refusent

Un fichier média se sert par `this.renderMediaStream(fichier)` (requêtes `Range` → `206`), jamais
par un flux écrit à la main ; la sortie d'un processus (ffmpeg en direct) relève du flux d'octets
du framework. Les deux pages installées :

```bash
node node_modules/@nodefony/devkit/skills/nodefony-dev/scripts/docs.mjs renderMediaStream
```

Le lecteur natif d'Apple lit le HLS sans aide ; ailleurs c'est hls.js sur **MSE**, qui refuse en
bloc ce qu'un décodeur signale. **Sonde la source AVANT d'écrire la commande** (`probe.mjs`, § 7) :
chaque ligne ci-dessous se détecte en une commande, et coûte une demi-journée sinon.

| Le flux…                                    | Le lecteur…                                         | Le geste                                                        |
| ------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------- |
| porte son son en **HE-AAC**                 | MSE : `bufferAppendError` (signalisation implicite) | ré-encoder le son en AAC-LC stéréo 48 kHz                       |
| a un codec hors AAC / H.264 (MPEG-2, AC-3…) | ne le décode pas, selon le navigateur               | `MediaSource.isTypeSupported()`, sinon ré-encoder               |
| est **entrelacé**                           | l'affiche tissé : tout ce qui bouge se dédouble     | désentrelacer au serveur (si ré-encodage) ou au client (GPU)    |
| est codé par **trame** (PAFF)               | MSE : rien en fMP4 ; le lecteur natif lit           | garder le TS, ou fondre les deux trames en un échantillon       |
| n'a **aucune IDR**                          | lecteur natif en TS : son seul                      | fMP4 (init + segments) ; ne pas annoncer `INDEPENDENT-SEGMENTS` |
| s'ouvre **sans SPS/PPS** devant             | rien jusqu'aux prochains paramètres                 | fMP4 (l'init les porte) ou `dump_extra=freq=keyframe`           |
| son et image ne partent pas ensemble        | remuxé en fMP4 par ffmpeg : son décalé d'autant     | son en TS                                                       |
| entre sur une image I suivie de MMCO        | MSE, après un saut : `PIPELINE_ERROR_DECODE`        | entrer sur une image propre, lecteur neuf à chaque saut         |
| vient d'une autre origine                   | hls.js : erreur réseau ; Web Audio : silence        | CORS sur manifestes ET segments (`hls-check.mjs --origin`)      |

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
  `MediaRecorder` n'existent sous Node.
- **Au navigateur**, ce que Node ne prouve pas : élément branché, politique de lecture automatique,
  `AudioWorklet`, session (`unlock()` avec et sans geste) — avec `nodefony-browser`.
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

- **La spatialisation HRTF** et **une façade de conférence** : pas livrées. Ne cherche ni
  `createConference` ni mode `"hrtf"` — placer une voix se fait par la balance (`pan`) de sa tranche.
- **La téléphonie** (DTMF, SIP) : l'affaire d'un autocommutateur et d'un pont WebRTC, pas d'un
  onglet.
- **La sélection des orateurs** d'une conférence : côté serveur (SFU, extension RTP
  `ssrc-audio-level`, RFC 6464). La lib mixe ce qu'on lui donne.
- **La détection automatique casque / haut-parleurs** : aucune API ne la permet.
- **Les signaux de test** (`sine`, `noise`, `maxStep`) : absents de `nodefony/media/web` ; une
  entrée `nodefony/media/testing` est prévue — vérifier les `exports` installés avant de l'importer.
