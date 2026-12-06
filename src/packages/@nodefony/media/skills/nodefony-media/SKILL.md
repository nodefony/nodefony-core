---
name: nodefony-media
metadata:
  version: 0.1.0
description: >
  Fait entendre, mesurer et mixer le son d'une application Nodefony dans le navigateur, et sert
  sa vidéo sans qu'un lecteur la refuse : lecteur avec vumètre et normalisation, choix de langue,
  écoute de contrôle, console (solo, mix-minus), sortie en flux, ducking, enregistrement, par
  `nodefony/media` et `nodefony/media/web` plutôt qu'un AudioContext écrit à la main. Dit ce qui
  rate sans un message (geste, CORS, CSP, contexte suspendu, HE-AAC, PAFF, flux sans IDR), outille
  ffprobe/ffmpeg et la RFC 8216 pour le prouver. À charger AVANT de brancher un son, un vumètre,
  une piste, ou de servir du HLS.
  Déclencheurs : "pas de son", "son muet", "vumètre", "normaliser le volume", "LUFS", "langue
  audio", "audiodescription", "console de mixage", "mix-minus", "ducking", "enregistrer le son",
  "servir du HLS", "la vidéo ne se lit pas dans Chrome", "image figée", "ffmpeg", "AudioContext".
---

# nodefony-media — le son du navigateur par la lib, la vidéo sans refus

> 🧭 **Arrivé ici directement ? Charge aussi `nodefony-dev`** (la conduite commune). Pour VOIR et
> mesurer l'écran qui joue, `nodefony-browser`.

> **Maintenance** : vérité courante, jamais un journal. Éditer en place ; historique = `git log`.
> Le contrat de la lib est son ADR média : en cas d'écart, l'ADR gagne et cette page se corrige.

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

## 2. Deux entrées, deux natures

| Entrée               | Nature                                    | Contient                                                                                             |
| -------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `nodefony/media`     | **isomorphe** — Node ET navigateur, 0 DOM | types, unités, loi des faders, politique par `kind`, LUFS, pistes et langues, rendus HLS, programmes |
| `nodefony/media/web` | **navigateur seul** (Web Audio)           | session, moteur, graphe, console, points de mesure, lecteur, vumètres, `MediaService`                |

Le serveur importe `nodefony/media` pour **parler le même vocabulaire** que le navigateur (pistes,
niveaux à l'échelle de GStreamer `level`). Il n'importe jamais `media/web`.

**Aucun framework d'interface** : la lib appelle Web Audio et le DOM ; Svelte, Vue ou React
l'appellent, elle ne les connaît pas (§ 5).

Chaque export, avec sa signature : [`references/api.md`](references/api.md).

## 3. Quel besoin → quelle façade

| Tu veux…                                                                | La façade                                                                   |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| le son d'un `<video>`/`<audio>` : vumètre, spectre, LUFS, normalisation | `composeMedia(kernel)` → `media.audio`, `media.meters`                      |
| proposer les langues (VF, VO, audiodescription)                         | `trackLabel`, `toProgram`, `parseAudioRenditions` ; `media.announceTrack()` |
| basculer entre programmes en fondu                                      | `createProgramSelector(ctx, { fadeMs })`                                    |
| écouter en contrôle sans ouvrir de micro                                | `createMonitor(ctx, programs)`                                              |
| une console : tranches, sous-groupes, auxiliaires, solo PFL/AFL         | `createConsole(engine.graph)` → `addChannel(id, { kind, … })`               |
| envoyer le mix ailleurs (WebRTC, enregistreur)                          | `console.addOutput(id, "master")` → un `MediaStream`                        |
| un retour sans sa propre voix (N-1)                                     | `console.createMixMinus(id, { from, exclude })`                             |
| baisser la musique quand quelqu'un parle                                | `createVoiceActivityTap` + ducking de la console (réservé à `music`)        |
| enregistrer un mix                                                      | `createRecorderTap` ; `recordingType()` dit le format possible              |
| un routage à toi                                                        | `createAudioEngine(bus)` → `attachSource`, `createBus`, `connect`           |

**Ne crée jamais ton propre `AudioContext`.** Un élément n'a qu'UNE
`MediaElementAudioSourceNode` dans toute sa vie : un second contexte le rend muet pour le premier.

## 4. Le geste — tout commence là

```ts
import { composeMedia } from "nodefony/media/web";

const media = composeMedia(kernel); // le kernel client de l'app, ou null : un service par kernel
const sound = media.audio;

button.addEventListener("click", async () => {
  // DANS le geste : hors geste, le navigateur laisse le contexte suspendu.
  const state = await sound.engine.session.unlock(); // ne lève jamais
  if (state !== "running") return; // "interrupted" : redemander un geste
  sound.attach(video, "mse"); // transport : comment l'élément est nourri
});
media.subscribe("onSessionState", (state) => {
  hint.hidden = state === "running"; // « touchez pour activer le son »
});
```

- `unlock()` **ne lève jamais** : sans geste, Chrome ne rejette pas `resume()`, la promesse reste
  en attente. La session la borne (`resumeTimeoutMs`, 1,5 s) et rend `"interrupted"`.
- `kind` est **obligatoire** à chaque source (`"voice" | "music" | "broadcast"`) et décide des
  traitements permis (`POLICY`). `broadcast` (un apport protégé) n'accepte que la mesure, le fader
  et le mute.
- Tout changement de gain passe par une rampe (`rampTo`) : un saut s'entend comme un clic.

## 5. Ce qui rate SANS UN MESSAGE

| Symptôme                                | Cause                                               | Le geste                                                                                         |
| --------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| silence, aucune erreur                  | source d'une autre origine sans CORS                | `crossOrigin = "anonymous"` + en-têtes CORS ; la lib refuse avec `reason: "not-cors"`            |
| muet en production seulement            | CSP `media-src` sans l'hôte du flux                 | ajouter l'hôte à `media-src`                                                                     |
| **l'image se fige**, `paused === false` | contexte suspendu alors qu'une vidéo y est branchée | ne jamais `suspend()` un contexte qui porte une vidéo affichée ; `release()` avant de la retirer |
| Safari : pas de vumètre                 | HLS natif : l'élément ne passe pas par MSE          | `reason: "native-hls"` — afficher sans vumètre                                                   |
| vumètre figé en HTTP hors `localhost`   | `AudioWorklet` exige un contexte sécurisé           | la banque de crêtes se replie sur `LevelTap` ; servir en HTTPS                                   |
| +9 dB après le compresseur              | `DynamicsCompressorNode` rattrape seul              | la tranche le compense (`trimDb`)                                                                |

- **Ne déduis jamais casque ou haut-parleurs du libellé d'un périphérique** : illisible sans
  permission micro, et faux. C'est un réglage de l'utilisateur.
- **L'écoute ne demande jamais le micro.** Un mode contrôle qui appelle `getUserMedia` est faux.
- **Avant d'accuser le lecteur, écoute un décodage ffmpeg de la source** : un son abîmé l'est
  souvent dès la source.

**Dans un composant** (Svelte, Vue, React) : le service vit dans un **module**, pas dans le
composant — il survit aux changements d'écran. Le composant appelle `unlock()` dans son gestionnaire
de clic, `attach()` quand l'élément existe, `detach()` au démontage. Les vumètres lisent
`media.meters` dans une boucle `requestAnimationFrame`, jamais un état réactif par image. Profils :
`FULL_PROFILE`, `LITE_PROFILE` (petite machine), `CALM_PROFILE` (`prefers-reduced-motion`).

## 6. Servir la vidéo — ce que les lecteurs refusent

Un fichier média se sert par `this.renderMediaStream(fichier)` (requêtes `Range` → `206`), jamais
par un flux écrit à la main. Safari lit le HLS **nativement** ; les autres navigateurs passent par
hls.js sur **MSE**, qui refuse en bloc ce qu'un décodeur signale. Les défauts qui coûtent le plus :

| Le flux…                             | Le lecteur…                                     | Le geste                                                        |
| ------------------------------------ | ----------------------------------------------- | --------------------------------------------------------------- |
| porte son son en **HE-AAC**          | MSE : `bufferAppendError`                       | ré-encoder le son en AAC-LC stéréo 48 kHz                       |
| est **entrelacé**                    | l'affiche tissé : tout ce qui bouge se dédouble | désentrelacer au serveur (si ré-encodage) ou au client (GPU)    |
| est codé par **trame** (PAFF)        | Chrome : rien en fMP4 ; Safari lit              | garder le TS, ou fondre les deux trames en un échantillon       |
| n'a **aucune IDR**                   | Safari en TS : son seul                         | fMP4 (init + segments) ; ne pas annoncer `INDEPENDENT-SEGMENTS` |
| est remuxé en fMP4 par ffmpeg        | son en retard de 0,6 à 1,4 s                    | son en TS                                                       |
| entre sur une image I suivie de MMCO | Chrome, après un saut : `PIPELINE_ERROR_DECODE` | entrer sur une image propre, lecteur neuf à chaque saut         |

Le détail, les causes vérifiées et les réparations : [`references/video.md`](references/video.md).
Les commandes ffmpeg, option par option : [`references/ffmpeg.md`](references/ffmpeg.md). Le même
travail côté GStreamer : [`references/gstreamer.md`](references/gstreamer.md).

## 7. Prouver que c'est fait

Les scripts lancent ffprobe et ffmpeg **sans shell** et rendent du JSON. Ils exigent ffmpeg dans le
PATH (ffprobe est livré avec).

```
node node_modules/@nodefony/devkit/skills/nodefony-media/scripts/probe.mjs enregistrement.ts
node node_modules/@nodefony/devkit/skills/nodefony-media/scripts/decode-check.mjs segment.ts --strict
node node_modules/@nodefony/devkit/skills/nodefony-media/scripts/levels.mjs voix.wav
node node_modules/@nodefony/devkit/skills/nodefony-media/scripts/hls-check.mjs https://hote/live/index.m3u8 --live 2
```

| Script             | Répond à                                                                                        |
| ------------------ | ----------------------------------------------------------------------------------------------- |
| `probe.mjs`        | pistes, langues et rôles, HE-AAC, entrelacement, images par trame, IDR ou non — et le geste     |
| `decode-check.mjs` | le décodeur se plaint-il ? erreurs regroupées et comptées ; `--strict` pour un segment d'entrée |
| `levels.mjs`       | crête, RMS, LUFS, crête vraie de référence, pour étalonner un vumètre de la lib                 |
| `hls-check.mjs`    | le manifeste respecte-t-il la RFC 8216 ? chaque défaut cite sa section ; `--live` en direct     |

Et dans l'application :

- **Sous Node, rendu réel** : `node-web-audio-api` (devDependency, version exacte) rend le graphe
  dans un `OfflineAudioContext`. Un test de fondu doit **tomber** si l'on remplace la rampe par un
  saut (`maxStep` des signaux de test de la lib).
- **Au navigateur**, ce que Node ne prouve pas : `<audio>`/`<video>` branchés, politique de lecture
  automatique, `AudioWorklet` — avec `nodefony-browser`.
- **Sur la cible** : un vumètre qui bouge ne prouve pas le son. Écouter.
- Un chiffre de performance ne vaut que par son protocole : [`references/mesures.md`](references/mesures.md).

## 8. Les normes

Une affirmation sur un format se vérifie dans sa norme. RFC 8216 (HLS) et son brouillon de
2e édition, RFC 6381 (`codecs`), RFC 6464 (niveau audio RTP), RFC 2326 (RTSP) sont **hors ligne**
dans `references/rfc/` ; H.264, MPEG-TS, MP4, AAC, BS.1770 et les specs W3C sont référencées, avec
les phrases normatives qui ont coûté cher : [`references/normes.md`](references/normes.md).

## 9. Hors de la lib

- **La spatialisation HRTF** et la **façade de conférence** : conçues dans l'ADR, pas livrées ;
  mode `"stereo"` par défaut tant que l'écho du son Web Audio n'est pas mesuré.
- **La téléphonie** (DTMF, SIP) : Asterisk et le pont mediasoup.
- **La sélection des orateurs** : côté serveur (SFU, `ssrc-audio-level`, RFC 6464).
- **La détection automatique casque / haut-parleurs** : aucune API ne la permet.
