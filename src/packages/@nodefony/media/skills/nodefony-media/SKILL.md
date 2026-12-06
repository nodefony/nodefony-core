---
name: nodefony-media
metadata:
  version: 0.1.0
description: >
  Fait entendre, mesurer et mixer du son dans le navigateur d'une application Nodefony — lecteur
  vidéo ou radio avec vumètre et normalisation, choix de langue ou de programme, écoute de
  contrôle, console de mixage (tranches, sous-groupes, solo, auxiliaires), sortie mixée en flux,
  mix-minus, détection de parole, ducking, enregistrement — par `nodefony/media` (le modèle
  isomorphe) et `nodefony/media/web` (Web Audio), au lieu d'un `AudioContext` écrit à la main.
  Dit quelle façade prendre, ce qui rate EN SILENCE (geste, CORS, CSP, contexte suspendu) et
  comment le prouver. À charger AVANT de toucher à un `AudioContext`, un `<audio>`/`<video>`
  branché sur Web Audio, un vumètre ou une piste son.
  Déclencheurs : "son", "audio", "Web Audio", "AudioContext", "vumètre", "niveau sonore",
  "LUFS", "normaliser le volume", "piste audio", "langue", "audiodescription", "version
  originale", "programme", "console de mixage", "mixer", "fader", "solo", "PFL", "AFL",
  "mix-minus", "N-1", "retour", "ducking", "baisser la musique", "détection de parole",
  "enregistrer le mix", "MediaRecorder", "son muet", "pas de son", "hls.js audio".
---

# nodefony-media — le son du navigateur, par la lib

> 🧭 **Arrivé ici directement ? Charge aussi `nodefony-dev`** (la conduite commune). Cette page ne
> couvre QUE le son côté navigateur. La vidéo (lecture, désentrelacement) n'est pas dans la lib.

> **Maintenance** : vérité courante, jamais un journal. Éditer en place ; historique = `git log`.
> Le contrat est l'ADR média (brouillon : `adr/0034-media-contrat.md`) : en cas d'écart, l'ADR gagne et
> cette page se corrige.

## 1. Deux entrées, deux natures

| Entrée               | Nature                                    | Contient                                                                                                                                                                      |
| -------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nodefony/media`     | **isomorphe** — Node ET navigateur, 0 DOM | types (`SourceKind`, `ITrackDescriptor`, `IProgram`, `ILevel`), unités, loi des faders, politique par `kind`, balistique, LUFS, pistes HLS et langues, programmes, événements |
| `nodefony/media/web` | **navigateur seul** (Web Audio)           | session, moteur, graphe, console, points de mesure, lecteur, vumètres sur `<canvas>`, `MediaService`                                                                          |

Le serveur ou un boîtier importent `nodefony/media` pour **parler le même vocabulaire** que le
navigateur (pistes, niveaux à l'échelle GStreamer `level`). Ils n'importent jamais `media/web`.

**Aucun framework d'interface** : la lib est du TypeScript sur Web Audio et le DOM. Svelte, Vue ou
React l'appellent ; elle ne les connaît pas (§ 6).

## 2. Quel besoin → quelle façade

| Tu veux…                                                                                     | La façade                                                                                               |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| le son d'un lecteur `<video>`/`<audio>` : vumètre, spectre, LUFS, normalisation, préréglages | `composeMedia(kernel)` → `media.audio` (`IPlayerAudio`) et `media.meters` (§ 3)                         |
| proposer les langues d'une chaîne (VF, VO, audiodescription)                                 | `nodefony/media` : `toProgram`, `trackLabel`, `hlsRenditions` ; `media.announceTrack()`                 |
| plusieurs programmes, bascule en fondu croisé                                                | `createProgramSelector(ctx, { fadeMs })`                                                                |
| écouter en contrôle (régie) sans ouvrir de micro                                             | `createMonitor(ctx, programs)` : un niveau par programme, `output` vers le casque                       |
| une console : tranches, sous-groupes, auxiliaires, solo PFL/AFL                              | `createConsole(engine.graph)` → `addChannel(id, { kind, … })`, `addGroup`, `addAux`                     |
| envoyer le mix ailleurs (WebRTC, enregistreur)                                               | `console.addOutput(id, "master")` → un `MediaStream`                                                    |
| un retour sans sa propre voix (N-1)                                                          | `console.createMixMinus(id, { from, exclude })`                                                         |
| baisser la musique quand quelqu'un parle                                                     | `createVoiceActivityTap` + ducking de la console (traitement `ducking`, réservé à `music`)              |
| enregistrer un mix                                                                           | `createRecorderTap` (`recordingType()` dit le format que le navigateur sait écrire)                     |
| des vumètres                                                                                 | `media.meters` (une boucle pour tous) + `createMeterPainter(canvas, …)`                                 |
| un routage à toi, hors console                                                               | `createAudioEngine(bus)` → `attachSource`, `createBus`, `connect` ; le graphe refuse cycles et doublons |

**Ne crée jamais ton propre `AudioContext`.** Un élément ne peut avoir qu'UNE
`MediaElementAudioSourceNode` dans toute sa vie : un second contexte rend l'élément muet pour le
premier. Passe par la session de la lib.

## 3. Le geste — tout commence là

```ts
import { composeMedia } from "nodefony/media/web";
import { nodefonyKernel } from "nodefony/svelte"; // ou le kernel client de ton app, ou null

const media = composeMedia(nodefonyKernel()); // un seul service par kernel
const sound = media.audio;

button.onclick = async () => {
  // DANS le geste : hors geste, le navigateur laisse le contexte suspendu.
  const state = await sound.engine.session.unlock(); // ne lève jamais
  if (state !== "running") return; // "interrupted" : redemander un geste
  sound.attach(video, "mse"); // transport : comment l'élément est nourri
};
media.subscribe("onSessionState", (s) => {
  /* afficher « touchez pour le son » */
});
```

- `unlock()` **ne lève jamais** : sans geste, Chrome ne rejette pas `resume()`, la promesse reste
  en attente. La session la borne (`resumeTimeoutMs`, 1,5 s) et rend `"interrupted"`.
- `kind` est **obligatoire** à chaque source (`"voice" | "music" | "broadcast"`) : il décide des
  traitements permis (`POLICY`). `broadcast` (un apport protégé) n'accepte que la mesure, le fader
  et le mute : ni gain d'entrée, ni insert, ni balance, ni normalisation.
- `composeMedia(null)` marche sans kernel ; avec un kernel, `onTerminate` ferme le contexte.

## 4. Ce qui rate SANS UN MESSAGE

| Symptôme                                 | Cause                                               | Le geste                                                                                         |
| ---------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| silence, aucune erreur                   | source d'une autre origine sans CORS                | `crossOrigin = "anonymous"` + en-têtes CORS ; la lib refuse avec `reason: "not-cors"`            |
| radio muette en production seulement     | CSP `media-src` sans l'hôte du flux                 | ajouter l'hôte à `media-src`                                                                     |
| **l'image se fige**, `paused === false`  | contexte suspendu alors qu'une vidéo y est branchée | ne jamais `suspend()` un contexte qui porte une vidéo affichée ; `release()` avant de la retirer |
| Safari : pas de vumètre                  | HLS natif : l'élément ne passe pas par MSE          | `reason: "native-hls"` — afficher sans vumètre, ne pas forcer                                    |
| changer de langue coupe ou désynchronise | hls.js bascule mal la piste audio à chaud           | relancer le lecteur sur la bonne piste ; jamais d'index de piste, toujours la langue             |
| son en retard de 0,6 à 1,4 s             | remuxage fMP4 par ffmpeg                            | garder le TS quand on peut                                                                       |
| « clic » à chaque réglage                | saut de gain                                        | tout passe par `rampTo` (rampes) : ne jamais écrire `.gain.value`                                |
| +9 dB après le compresseur               | `DynamicsCompressorNode` rattrape seul              | la tranche le compense (`trimDb`)                                                                |
| vumètre figé hors `localhost` en HTTP    | `AudioWorklet` exige un contexte sécurisé           | la banque de crêtes se replie sur `LevelTap` ; servir en HTTPS                                   |

**Ne déduis jamais casque ou haut-parleurs du libellé d'un périphérique** : illisible sans
permission micro, et faux. Aucune API ne le dit ; c'est un réglage de l'utilisateur.

**L'écoute ne demande jamais le micro.** Un mode contrôle qui appelle `getUserMedia` est faux.

## 5. Les erreurs : un code, un message

Les messages sont en français ; seuls les codes font contrat :

| Erreur             | Code                   | Valeurs                                                                          |
| ------------------ | ---------------------- | -------------------------------------------------------------------------------- |
| `MediaRouteError`  | `.reason`              | `native-hls`, `no-web-audio`, `not-ready`, `not-mse`, `not-cors`, `not-running`  |
| `MediaGraphError`  | `.fault`               | `duplicate`, `unknown`, `cycle`, `unsupported`                                   |
| `MediaPolicyError` | `.kind` + `.treatment` | un traitement refusé à ce `kind` (`assertAllowed(kind, treatment)` le dit avant) |

## 6. Dans un composant (exemple Svelte)

Le service vit dans un module, **pas** dans le composant : il survit aux changements d'écran.

```ts
// playerSound.ts
export const media = composeMedia(nodefonyKernel(), { profile: LITE_PROFILE });
export const sound = media.audio;
```

Le composant appelle `unlock()` dans son `onclick`, `sound.attach(el, transport)` quand l'élément
existe, et `sound.detach()` / `release()` au démontage. Les vumètres lisent `media.meters` dans
une boucle `requestAnimationFrame` : jamais un `$state` par image.

Profils de mesure : `FULL_PROFILE`, `LITE_PROFILE` (petite machine, kiosque), `CALM_PROFILE`
(`prefers-reduced-motion`).

## 7. Prouver que c'est fait

- **Sous Node, rendu réel** : `node-web-audio-api` (devDependency exacte) rend le graphe dans un
  `OfflineAudioContext` ; les signaux de référence (`sine`, `noise`, `maxStep`,
  `maxDifference`) sont dans `web/testing/signals.ts` (entrée `nodefony/media/testing` prévue par
  l'ADR, pas encore déclarée). Un test de fondu doit **tomber** si l'on remplace
  la rampe par un saut (`maxStep`).
- **Au navigateur** (ce que Node ne prouve pas) : `<audio>`/`<video>` branchés, politique de
  lecture automatique, `AudioWorklet`. Ouvre l'écran avec le skill `nodefony-browser`.
- **Sur la cible** : un vumètre qui bouge ne prouve pas le son. Écoute.

## 8. Hors de la lib

- **La vidéo** : lecture HLS, désentrelacement, réparation H.264 restent dans l'application.
- **La spatialisation HRTF** et la **façade de conférence** : conçues dans l'ADR, pas livrées.
- **La téléphonie** (DTMF, SIP) : Asterisk et le pont mediasoup.
- **La sélection des orateurs** : côté serveur (mediasoup, `ssrc-audio-level`).
