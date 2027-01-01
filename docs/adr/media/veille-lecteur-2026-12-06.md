---
title: "Veille technique — lecteur vidéo web générique @nodefony/media/web/player"
lang: fr
publish: false
tags: [media, veille]
---

# Veille technique — lecteur vidéo web générique `@nodefony/media/web/player`

Date : 6 décembre 2026. Version 2 (remplace le rapport livré plus tôt le même jour).

Convention :

- **[V]** vérifié aujourd'hui : source citée (URL) ou code lu ;
- **[M]** mesuré le même jour sur le segment PAFF 1080i (Chrome de bureau, macOS), transmis à cette veille ;
- **[A]** mon avis ;
- **[NV]** non vérifié, à prouver avant de s'appuyer dessus.

Sources lues en local, dans des copies jetables téléchargées le 2026-12-06 : hls.js 1.7.4, Shaka 5.3.7, mux.js, Chromium `main` et son ffmpeg.

## Ce qui change par rapport à la version 1

La version 1 recommandait « PAFF côté client par défaut, par réassemblage du `trun` ». **C'est faux pour Chrome** et c'est retiré.

- **[M]** Un segment HD 1080i (H.264 High@4.0, `field_pic_flag=1` partout), remuxé en fMP4 par `ffmpeg -c copy`, est refusé par Chrome en MSE : `PIPELINE_ERROR_DECODE`, 0 image décodée. Le refus est le même avec les deux trames fusionnées en un échantillon de 40 ms (`mergePaffSegment`) ou non (20 ms), avec ou sans réparation des MMCO, et avec `--disable-accelerated-video-decode`. ffmpeg décode ce segment sans problème.
- Conséquence : dans Chrome, le PAFF exige **un réencodage serveur** (ce que fait le direct aujourd'hui) **ou un décodeur logiciel côté client**. Le réassemblage seul ne suffit pas.
- Le WebAssembly, écarté en version 1, redevient une voie à instruire : c'est le seul cas de ce lecteur où il sert vraiment (section 4).

## Résumé

1. **Le paysage a basculé en 2026** : Video.js v10 (GA le 1er octobre 2026) fusionne Video.js, Plyr, Vidstack, Media Chrome et Mux Player. Vidstack est en maintenance « sécurité seule » jusqu'en janvier 2028 ; Media Chrome « will eventually sunset ».
2. **Socle de streaming recommandé : hls.js 1.7.x**, derrière une interface de moteur à nous. Shaka est le second moteur possible, pas le socle.
3. **PAFF : personne ne le traite**, ni les moteurs JavaScript (code lu), ni Chrome, dont le propre analyseur H.264 renvoie « Interlaced streams not supported » sur `field_pic_flag=1` (code lu). Aucun ticket Chromium trouvé sous ce nom.
4. **PAFF dans Chrome : réencodage serveur aujourd'hui ; décodeur WASM côté client à prototyper sur poste de bureau.** Sur Pi 3, le WASM en 1080i n'est pas crédible ; le Pi garde le réencodage.
5. **Aucun décodeur WASM prêt à l'emploi ne décode le field coding** : Broadway et tinyh264 sont limités au profil Baseline [NV aujourd'hui], libav.js livre son H.264 par OpenH264 qui refuse l'entrelacé. Il faut compiler le décodeur `h264` natif de ffmpeg (LGPL).
6. **Web Components** : React 19, Vue, Angular, Svelte passent 100 % des tests de Custom Elements Everywhere. Leçon de Media Chrome : moins de Shadow DOM.

---

## 1. État de l'art des lecteurs web (décembre 2026)

### Tableau comparatif

Versions, dates, licences : registre npm interrogé le 2026-12-06 **[V]** (`https://registry.npmjs.org/<paquet>`). Tailles : tableau publié par l'équipe Video.js, minifié/gzip **[V, mais source partie prenante]** — https://videojs.org/blog/videojs-v10-beta-hello-world-again

| Lecteur                                               | Dernière version (date)     | Licence      | Modèle                                                                           | UI                      | Taille gzip                                                                                            | État                               |
| ----------------------------------------------------- | --------------------------- | ------------ | -------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| **hls.js**                                            | 1.7.4 (2026-10-28)          | Apache-2.0   | Moteur seul (HLS → MSE/MMS)                                                      | —                       | 155,9 Ko (éditeur Video.js) ; **mesuré localement sur 1.7.4 UMD : 189,5 Ko complet, 120,1 Ko `light`** | Très actif                         |
| **Shaka Player**                                      | 5.3.7 (2026-12-04)          | Apache-2.0   | Moteur + UI optionnelle                                                          | UI propre, pas de WC    | 239,1 Ko ; build sur mesure 115 Ko                                                                     | Très actif                         |
| **dash.js**                                           | 5.3.0 (2026-11-04)          | BSD-3-Clause | Moteur seul (DASH)                                                               | —                       | 294,2 Ko                                                                                               | Actif                              |
| **Video.js v10** (`@videojs/core`, `/html`, `/react`) | 10.8.0 (2026-12-05)         | Apache-2.0   | État / UI / Média séparés, chacun optionnel ; moteur SPF ou hls.js/Shaka/dash.js | Web Components et React | 25,1 Ko sans ABR ; +SPF 38,7 Ko ; +hls.js 164,1 Ko                                                     | GA 1er oct. 2026                   |
| **Video.js 8**                                        | 8.24.1                      | Apache-2.0   | Monolithe + plugins, moteur VHS                                                  | DOM propre              | 75,2 Ko ; +VHS 202,7 Ko                                                                                | Remplacé par v10                   |
| **Media Chrome**                                      | 4.19.5 (2026-11-12)         | MIT          | UI seule sur tout élément « compatible `<video>` »                               | Web Components          | 41,3 Ko                                                                                                | Maintenu, fin annoncée             |
| **Vidstack**                                          | 1.15.7 (2026-10-06)         | MIT          | Cœur + WC + React                                                                | WC et React             | 74,1 Ko                                                                                                | Sécurité seule jusqu'en janv. 2028 |
| **Plyr**                                              | 3.8.5 (2026-10-06)          | MIT          | UI autour de `<video>`                                                           | DOM propre              | 32,6 Ko                                                                                                | Équipe passée sur v10              |
| **mux.js**                                            | 6.3.0 (2023-02-22)          | Apache-2.0   | Transmuxer TS→fMP4                                                               | —                       | —                                                                                                      | Dormant                            |
| **mpegts.js**                                         | 1.8.2 (2026-08-14)          | Apache-2.0   | TS/FLV direct → MSE                                                              | —                       | —                                                                                                      | Actif                              |
| **custom-media-element** / `hls-video-element`        | 1.4.7 / 1.5.12 (2026-10-22) | MIT          | Classe de base donnant l'API `HTMLVideoElement`                                  | WC                      | petit                                                                                                  | Actif                              |
| **Mediabunny**                                        | 1.66.5 (2026-11-26)         | MPL-2.0      | Démux/mux + WebCodecs                                                            | —                       | —                                                                                                      | Très actif                         |

Faits clés **[V]** :

- **Video.js v10** : GA le 1er octobre 2026 ; « rewrite of Video.js, Plyr, Vidstack, Media Chrome, and Mux Player ». SPF, moteur composable de 12,1 Ko, est limité : « simple ABR (CMAF-only, no live, ads, or DRM) », « not meant to replace full-featured engines like HLS.js ». — https://www.mux.com/blog/video-js-v10-is-ready-for-your-mux-videos ; https://videojs.org/blog/videojs-v10-beta-hello-world-again
- **Vidstack** : « security-only maintenance […] until January 2028 » — https://bestofjs.org/projects/vidstack
- **Media Chrome** : « will eventually sunset » ; « In hindsight, we'd use less Shadow DOM — maybe none at all for some components ». — https://www.mux.com/blog/from-media-chrome-to-video-js-v10-the-evolution-of-html-first-video-players
- **Contrat « media element »** : tout élément exposant l'API de `<video>` va en `slot="media"` ; seule la partie utilisée par les composants présents est requise. — https://www.media-chrome.org/docs/en/media-element
- **hls.js 1.7** : LL-HLS complet, Managed Media Source sur iOS 17.1+, I-frame trick-play, Interstitials, Content Steering, CMCD, CEA-608/708, WebVTT, IMSC1 ; fMP4 passé tel quel, TS transmuxé. — https://github.com/video-dev/hls.js/blob/v1.7.4/README.md
- **Shaka 5.3** : HLS + DASH + MSF/MoQ expérimental, LL-HLS, hors ligne, Chromecast/Tizen/webOS, vignettes, transmuxers TS→MP4 intégrés. — https://github.com/shaka-project/shaka-player/blob/v5.3.7/README.md

### Quel moteur de streaming comme socle ?

| Critère                      | hls.js 1.7                  | Shaka 5.3                                        | dash.js 5.3 | SPF (v10)             | Le nôtre  |
| ---------------------------- | --------------------------- | ------------------------------------------------ | ----------- | --------------------- | --------- |
| HLS direct + LL-HLS          | Oui [V]                     | Oui [V]                                          | Non         | Non (pas de live) [V] | À écrire  |
| MPEG-TS                      | Oui, transmux en worker [V] | Oui [V]                                          | Non         | Non (CMAF seul) [V]   | —         |
| DASH/CMAF                    | Non                         | Oui                                              | Oui         | CMAF simple           | —         |
| iPhone                       | MMS depuis 1.5 [V]          | [NV]                                             | —           | —                     | HLS natif |
| Point d'extension transmux   | Aucun public [V, code]      | `registerTransmuxer(mime, plugin, priority)` [V] | —           | Composable            | Total     |
| Déjà en production chez nous | Oui (1.7.4) [V]             | Non                                              | Non         | Non                   | —         |

**Recommandation [A]** : **hls.js reste le socle**, derrière une interface `IStreamEngine` à nous (charger, pistes, niveaux, latence, erreurs codées). Raisons : nos flux sont du HLS-TS en direct, son cœur de métier ; le terrain est déjà payé dans le lecteur du direct de l'application ; licence Apache-2.0 ; activité maximale. L'interface permet d'ajouter plus tard Shaka (DASH, hors ligne), le HLS natif Safari, **et un moteur « décodage logiciel » pour le PAFF** (section 4). Écrire notre propre moteur HLS : écarté.

### Ce qu'on peut réutiliser

- **L'idée du contrat « élément média »** : à reprendre **[A]**. `<nodefony-player>` expose l'API `HTMLVideoElement` ; toute UI tierce se pose dessus.
- **Media Chrome comme UI** : possible, mais fin de vie annoncée ; pas de dépendance **[A]**.
- **Video.js v10 comme UI** : à réévaluer mi-2027 ; Mux écrit encore « API changes are still possible », et je n'ai pas trouvé de documentation sur le branchement d'un moteur personnalisé **[NV]**.
- **Le modèle « features en tranches »** de v10 : à reprendre pour tenir les budgets D13 **[A]**.

---

## 2. Web Components multi-frameworks en 2026

**Prise en charge [V]** — https://custom-elements-everywhere.com/ (16/16 et 16/16 pour tous) :

| Framework | Propriétés                                        | Évènements                                          |
| --------- | ------------------------------------------------- | --------------------------------------------------- |
| React 19  | Propriété si l'élément la définit, sinon attribut | Toute prop `on…`, toutes casses                     |
| Vue 3     | Attributs par défaut ; `.prop` pour forcer        | Déclaratif en minuscules et kebab-case seulement    |
| Angular   | Propriétés par défaut                             | Toutes casses                                       |
| Svelte    | Propriété si définie, sinon attribut              | Toutes casses (testé en 4.2.19 ; **Svelte 5 [NV]**) |
| Solid     | Attributs par défaut, `prop:` pour forcer         | `on:` pour les évènements personnalisés             |

- React 19, évènements sensibles à la casse et à tirets — https://it.react.dev/reference/react-dom/components
- **Declarative Shadow DOM** : Chrome/Edge 111+, Safari 16.4+, Firefox 123+ **[V]** — https://caniuse.com/declarative-shadow-dom. C'est une fonction du parseur ; `attachShadow()` sur une racine déclarative la vide et la renvoie — https://web.dev/articles/declarative-shadow-dom. Les sources divergent sur la date « Baseline largement disponible » : ne pas la citer.
- **Pièges** : `bubbles: true, composed: true` pour sortir du shadow DOM ; `:has()` ne traverse pas la frontière — https://shadow-dom-css.adobe.com/ ; Vue : `compilerOptions.isCustomElement` — https://vuejs.org/guide/extras/web-components ; Angular : `CUSTOM_ELEMENTS_SCHEMA` **[NV aujourd'hui]**.

**Bonnes pratiques [A]** :

1. Noms d'évènements en minuscules (seul format déclaratif partout).
2. Données riches en propriétés ; attributs pour les scalaires reflétés.
3. Shadow DOM minimal : `<video>` et canvas dedans, commandes en light DOM ou `part`/slots.
4. Pas de DSD nécessaire : rendu serveur = `<video poster>` en light DOM.
5. Publier `custom-elements.json`, `HTMLElementTagNameMap` et carte d'évènements typés (outillage 2026 **[NV]**).
6. Enregistrement idempotent, aucun effet à l'import.

---

## 3. PAFF / H.264 entrelacé dans le navigateur

### 3.1 Ce que font les moteurs JavaScript — code lu

- **hls.js 1.7.4** `src/demux/video/avc-video-parser.ts` **[V]** : un échantillon par AUD (NAL 9) ou par PES ; seul `slice_type` est lu dans l'en-tête de tranche ; aucune lecture de `field_pic_flag`. En PAFF : un échantillon par trame.
- **Shaka 5.3.7** `lib/util/ts_parser.js` **[V]** : `frameMbsOnlyFlag` lu pour la hauteur, aucun appariement.
- **mux.js** `lib/codecs/h264.js` **[V]** : rien sur les trames.

### 3.2 Ce que fait Chrome — code lu

- **[M]** Chrome refuse le PAFF en MSE, fusionné ou non, décodeur logiciel forcé ou non (voir en tête).
- **[V, code Chromium `main`]** `media/parsers/h264_parser.cc`, `ParseSliceHeader` : si `field_pic_flag` vaut 1, journalise « Interlaced streams not supported » et renvoie `kUnsupportedStream`. Le commentaire dit : « If interlaced streams ever become supported, additional arithmetic will need to be added ». — https://github.com/chromium/chromium/blob/main/media/parsers/h264_parser.cc
- **[V, code]** `media/gpu/h264_decoder.cc` (décodeurs matériels) : « Interlacing is not supported (frame_mbs_only_flag != 1) » ; plus loin « Code below does not support interlaced stream (per-field pictures) ». Le décodage matériel refuse donc tout l'entrelacé, PAFF et MBAFF. — https://github.com/chromium/chromium/blob/main/media/gpu/h264_decoder.cc
- **[V, code]** Le décodeur logiciel est `FFmpegVideoDecoder` ; son message d'échec « Failed to send video packet for decoding » correspond à un `avcodec_send_packet` en erreur (`media/ffmpeg/ffmpeg_decoding_loop.cc`). C'est exactement le texte rapporté par un tiers pour du PAFF dans WebView2 : « PIPELINE_ERROR_DECODE: Failed to send video packet for decoding », avec « Frame-coded interlaced and progressive H.264 were unaffected ». — https://github.com/kristofferR/IPTVChecker/pull/291 **[V, page lue]**
- **Cause exacte du refus logiciel : [NV].** Le ffmpeg de Chromium ne porte pas de patch visible interdisant les trames (j'ai lu `h264_slice.c`, `h264dec.c` : seul patch Chromium, la profondeur de réordonnancement, crbug 495269752 et 559001366). Chrome ouvre le décodeur avec `FF_THREAD_SLICE | FF_THREAD_FRAME` (`ffmpeg_video_decoder.cc` l. 551) ; c'est une piste, pas une preuve. **À relever : le journal `chrome://media-internals` du segment PAFF 1080i**, qui donne le message d'erreur de ffmpeg.

### 3.3 Tickets connus

- **Aucun ticket Chromium trouvé** sur le PAFF en MSE ou en WebCodecs **[V pour la recherche : recherche web et miroir GitHub sans résultat ; l'outil de suivi issues.chromium.org n'est pas interrogeable d'ici, donc non exhaustif]**.
- Tickets voisins **[V]** — https://www.remotion.dev/docs/mediabunny/webcodecs-bugs :
  - 456919096 : WebCodecs, contenu entrelacé envoyé au décodeur matériel → échec ; **corrigé en Chrome 144**. Cela suppose que le chemin logiciel décode l'entrelacé codé en images.
  - 424836493 : détection d'image clé trop stricte, rejette les images clés AVC non-IDR ; **ouvert**. w3c/webcodecs #650 (ouvert, mis à jour le 2026-10-13) propose d'accepter une I avec SEI Recovery Point.
- **hls.js #7706** (fermé le 2026-04-17, « Browser issue », « Not Supported ») : TS entrelacé, lu par Firefox, attente infinie dans Chrome/Edge/WebView2/LG. Le mainteneur : « This should be considered a bug in Chrome ». Safari en MSE : erreur de décodage. Le ticket ne dit pas si le flux est PAFF. — https://github.com/video-dev/hls.js/issues/7706
- `PAFF`, `field_pic_flag`, `field coded` dans video-dev/hls.js, shaka-project/shaka-player, videojs/mux.js, w3c/webcodecs : zéro résultat **[V, `gh search issues`]**.

**Action recommandée [A]** : ouvrir un ticket Chromium avec le segment PAFF 1080i et le journal media-internals. Le dossier est solide : ffmpeg amont décode, Chrome refuse sans message exploitable, et le sujet n'est pas suivi.

### 3.4 À quoi sert encore le réassemblage (`format/paff.ts`)

| Navigateur                     | Utilité du réassemblage                                                                                                                                                                                                                                                                                          | Statut                                                                                                                 |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Chrome / Edge / WebView2**   | **Aucune** : refus identique fusionné ou non                                                                                                                                                                                                                                                                     | [M]                                                                                                                    |
| **Firefox**                    | Possible. #7706 dit que Firefox lit un TS entrelacé, sans préciser PAFF. Aucune source ne dit que Firefox lit le PAFF, ni que la fusion l'aide.                                                                                                                                                                  | **[NV] — à mesurer avec le segment PAFF 1080i**                                                                        |
| **Safari / iPhone / Apple TV** | Probable. tomotv #101 décrit le symptôme sans fusion : « The copy of a PAFF stream writes one coded FIELD per fMP4 sample », image tissée qui scintille dans AVPlayer. Le ticket n'a **pas** essayé la fusion (il a réencodé). L'en-tête de votre `paff.ts` dit que Safari présente 50 « images »/s sans fusion. | Symptôme [V] — https://github.com/keiver/tomotv/issues/101 ; bénéfice de la fusion **[NV] hors de vos propres essais** |

À noter : la règle 1.14 des spécifications HLS d'Apple interdit les échantillons entrelacés (cité par tomotv #101, **[NV]** directement).

### 3.5 Points d'extension de hls.js (utile quelle que soit la voie)

- **Pas d'option de transmuxer personnalisé** **[V]** — https://github.com/video-dev/hls.js/blob/master/docs/API.md
- Remplaçables par configuration **[V]** : `loader`, `fLoader`, `pLoader`, `streamController`, `abrController`, `bufferController`, `capLevelController`, `fpsController`, `errorController`, `gapController`, `latencyController`, `timelineController`.
- `BUFFER_APPENDING` n'est pas un crochet d'édition **[V, code]** : `buffer-controller.ts` l. 839 déstructure `data` avant vos écouteurs.
- Le `fLoader` voit passer les octets TS avant démultiplexage : c'est le point de branchement d'un décodeur logiciel (section 4.4).
- Shaka : `TransmuxerEngine.registerTransmuxer` est public **[V]** — https://joeyparrish.github.io/shaka-player/docs/api/shaka.transmuxer.TransmuxerEngine.html

### 3.6 WebCodecs (`VideoDecoder`)

- La spec : un `EncodedVideoChunk` « is expected to be an access unit » ; un chunk `key` doit contenir une IDR **[V]** — https://www.w3.org/TR/webcodecs-avc-codec-registration/. Rien sur l'entrelacé.
- Test WPT « Test decoding h.264 interlaced content » : 1 chunk → 1 image, sans préciser PAFF ou MBAFF **[V]** — https://chromium.googlesource.com/external/w3c/web-platform-tests/+/master/webcodecs/videoDecoder-interlaced-h264.https.any.js
- **WebCodecs utilise-t-il le même décodeur que MSE dans Chrome ?** Le code de `third_party/blink/renderer/modules/webcodecs/video_decoder.cc` crée un `VideoDecoderBroker` (l. 228) avec une préférence matériel/logiciel **[V]** ; ce courtier choisit parmi les mêmes implémentations `media::VideoDecoder` que la lecture, donc `FFmpegVideoDecoder` en logiciel **[A, connaissance de l'architecture Chromium, non relu ligne à ligne]**. Le ticket 456919096 va dans ce sens (même aiguillage matériel/logiciel).
- **Verdict [A]** : WebCodecs échouera très probablement comme MSE sur le PAFF dans Chrome, puisque le décodeur dessous est le même. **Test à faire, vingt lignes** : `new VideoDecoder` avec `hardwareAcceleration: "prefer-software"`, nourri du segment PAFF 1080i, trames fusionnées puis séparées. S'il passe, c'est la meilleure voie (zéro octet à télécharger) ; je ne parie pas dessus. S'ajoute le bug ouvert des images clés non-IDR pour vos chaînes sans IDR.

---

## 4. WebAssembly dans un lecteur

### 4.1 Règle générale

- **Sert** : décoder un format que le navigateur refuse. Exemple publié : hevc.js (HEVC→H.264 côté client, plugins hls.js/Shaka/dash.js), ~71 % de la vitesse native mono-fil en 1080p, chiffres de l'auteur — https://github.com/lid-labs/hevc.js
- **Ne sert pas** : transmux TS→fMP4 (hls.js le fait en TypeScript dans un worker, encore accéléré en 1.7 — https://newreleases.io/project/yarn/hls.js/release/1.7.0-rc.3) ; DSP audio sur Pi 3 (**votre mesure M8 [V, ADR local]** : ×1,9 hors ligne, aucun gain en temps réel, pire au silence) ; désentrelacement (le GPU le fait).
- **Le PAFF dans Chrome est le cas « sert vraiment »** : le navigateur refuse un flux que ffmpeg décode.

### 4.2 Projets existants et field coding

| Projet                                                                                                 | Version (date), licence                         | Décode le PAFF ?                                                                                                                                                                     | Poids                                                                                           | Verdict                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Broadway** (`broadway-player`)                                                                       | 0.1.1 (2016), BSD-3 [V npm]                     | Non : profil Baseline seul, donc ni CABAC ni entrelacé [NV aujourd'hui, connaissance générale]                                                                                       | petit                                                                                           | Écarté ; abandonné                                                                                                                       |
| **tinyh264**                                                                                           | 0.0.7 (2021-09), Apache-2.0 [V npm]             | Non : dérivé du décodeur Baseline d'Android (h264bsd) [NV aujourd'hui]                                                                                                               | ~0,4 Mo décompressé [V]                                                                         | Écarté ; dormant                                                                                                                         |
| **OpenH264** (Cisco)                                                                                   | —                                               | **Non** : refuse `frame_mbs_only_flag = 0` (journal mpv/ffmpeg et rapports tiers remontés par la recherche) [V indirect]                                                             | —                                                                                               | Écarté                                                                                                                                   |
| **libav.js**                                                                                           | 6.11.9 (2026-11-16), LGPL-2.1 [V npm]           | **Pas tel que livré** : ses variantes `h264-aac` décodent « via libopenh264 » ; la variante `webcodecs` n'a que l'analyseur H.264 [V README] — https://github.com/Yahweasel/libav.js | WASM « usually between 1.5 and 3 MiB for fairly complete builds », colle JS jusqu'à 408 Kio [V] | **Base possible** : variante sur mesure avec le décodeur `h264` natif de ffmpeg (`docs/CONFIG.md`) [NV]                                  |
| **libavjs-webcodecs-polyfill**                                                                         | 0.5.5 (2025-07), 0BSD [V npm]                   | Hérite de libav.js                                                                                                                                                                   | —                                                                                               | Intéressant : expose l'API `VideoDecoder` au-dessus de libav.js ; on code contre WebCodecs, le WASM est le repli                         |
| **ffmpeg.wasm** (`@ffmpeg/core`)                                                                       | 0.12.10 (2025-01), **GPL-2.0-or-later** [V npm] | Oui en principe (ffmpeg complet) [NV]                                                                                                                                                | ~32 Mo par cœur (64,7 Mo décompressé pour le paquet) [V npm]                                    | **Écarté** : GPL incompatible avec une lib Apache-2.0, modèle « ligne de commande sur fichiers », poids, plus publié depuis janvier 2025 |
| **Décodeur ffmpeg `h264` compilé par nous** (Emscripten, `--disable-everything --enable-decoder=h264`) | LGPL-2.1                                        | **Oui** : c'est le décodeur qui lit déjà le segment PAFF 1080i [M]                                                                                                                   | Estimation 0,8 à 1,5 Mo de WASM, 300 à 500 Ko gzip [A, à mesurer]                               | **Voie recommandée pour le prototype**                                                                                                   |
| **WebCodecs natif**                                                                                    | —                                               | Très probablement non dans Chrome (3.6)                                                                                                                                              | 0                                                                                               | Tester d'abord, par acquit                                                                                                               |

Aucun projet libre trouvé ne fournit aujourd'hui un décodeur H.264 High entrelacé en WASM prêt à brancher dans un lecteur **[V pour la recherche, non exhaustif]**. Signe que le besoin existe : plusieurs dépôts ouvrent en 2026 des tickets « interlaced / PAFF cannot be decoded » sur leurs décodeurs maison (par exemple https://github.com/storytold/craft-libs/issues/1945, 77 flux de conformité sur 205 refusés pour entrelacé).

### 4.3 Performances publiées

- **1080i ou 576i H.264 en WASM : aucune mesure publiée trouvée, ni sur PC ni sur Raspberry Pi [V pour la recherche].** Tout ce qui suit est indirect.
- libav.js : « faster-than-real-time performance for decoding of up to 1080P is achievable if you use a threaded version » ; pas de SIMD mentionné **[V README]**.
- ffmpeg.wasm 0.12, décodage logiciel 1080p sur poste de bureau : ~87 à 120 i/s, contre ~300 à 470 i/s pour le décodeur logiciel du navigateur ; chiffres d'un projet tiers, auto-déclarés — https://github.com/kaykaymaidou/web-ffmpeg-gpu-rust
- hevc.js : ~71 % du natif mono-fil en 1080p ; un décodeur HEVC SIMD mono-fil cité à 146 i/s en 1080p sur x86 — https://github.com/lid-labs/hevc.js ; https://github.com/OpenIPC/hevc-wasm
- Ordre de grandeur WASM contre natif : 45 à 55 % plus lent sur SPEC (2019, avant SIMD) — https://arxiv.org/pdf/1901.09056

**Lecture [A]** :

- **Poste de bureau** : le 1080i25 demande 25 images/s (50 trames). Avec 90 à 120 i/s mesurés pour du 1080p en WASM, la marge est de 3 à 4 fois sur une machine récente, moins sur un portable ancien, et le PAFF en CABAC à débit TNT (8 à 10 Mb/s) coûte plus qu'un clip de test. **Crédible, à mesurer.** Les fils d'exécution exigent `SharedArrayBuffer`, donc les en-têtes COOP/COEP sur toute la page **[A, connaissance générale]** : contrainte forte pour une lib générique ; viser d'abord le mono-fil dans un Worker.
- **Raspberry Pi 3** : pas crédible en 1080i. Indice chiffré **[M]** : le réencodage du direct sur le Pi (décodage + mise à l'échelle 1024×576 + `h264_v4l2m2m`) prend 2,2 à 2,4 cœurs pour 1,07× le temps réel, en natif. Un décodage seul en WASM, plus lent que le natif et sans NEON garanti, dans un Chromium qui doit aussi téléverser les images au GPU et tenir la console son, n'a pas de marge. Le 576i est peut-être tenable ; **à mesurer en temps réel, jamais hors ligne** (votre D2). Le kiosque Pi garde donc le réencodage, qui a lieu sur la même machine.
- **iPhone** : inutile, le HLS natif lit (avec fusion des trames à confirmer).

### 4.4 Architecture d'un moteur « décodage logiciel » [A]

Le lecteur a déjà presque tout : un démultiplexeur TS (`format/mpegts.ts`), un lecteur d'en-têtes de tranche (`format/h264.ts`, `paff.ts`) et surtout un rendu WebGL qui désentrelace.

1. **Le son reste dans MSE.** hls.js continue de porter le manifeste, le direct, la reprise et l'audio. Un `fLoader` remet à hls.js un TS dont le PID vidéo est neutralisé, et envoie la copie complète au Worker. La `<video>` joue le son et sert d'horloge maîtresse. Faisabilité du « TS sans vidéo » dans hls.js : **[NV], premier point du prototype**.
2. **Le Worker** démultiplexe, décode en WASM, et rend des images YUV (transférables) estampillées en PTS.
3. **Le rendu** téléverse les plans YUV dans le pipeline WebGL existant. Avantage sur aujourd'hui : le décodeur connaît la parité exacte et l'ordre des trames (plus de `fieldOrder` deviné, plus de repli par comparaison de pixels), et bwdif reçoit de vraies trames.
4. **La synchro** : affichage de l'image dont le PTS correspond à `video.currentTime`, file de quelques images. C'est du code à écrire et à tester (pause, déplacement, direct qui dérive).
5. **L'interface** : coder contre l'API `VideoDecoder` (WebCodecs natif s'il passe le test, sinon WASM), ce que fait `libavjs-webcodecs-polyfill`.

Coûts à ne pas sous-estimer : pas de plein écran ni de PiP natifs de l'image (la `<video>` ne montre rien), consommation CPU sur portable, téléversement de 3 Mo par image en 1080, LGPL à respecter (module WASM chargé séparément, sources fournies), brevets H.264 pour un décodeur distribué par la lib (libav.js déconseille ses propres variantes H.264 pour cette raison **[V README]**).

### 4.5 Décision proposée pour l'ADR (point « f ») [A]

« WebAssembly : pas pour ce lecteur » devient : **« WebAssembly : uniquement comme décodeur vidéo de secours pour les flux que le navigateur refuse (PAFF dans Chrome), sur poste de bureau, en module optionnel hors budget, après prototype mesuré. »** Tout le reste (transmux, DSP, désentrelacement) reste sans WASM.

---

## 5. Recommandations pour notre cas

### 5.1 Le meilleur de chacun

| Lecteur libre                     | Ce qu'il fait mieux que les autres                                                                                   | Décision                                                                              | Pourquoi                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **hls.js**                        | Robustesse HLS en direct : LL-HLS complet, reprise d'erreur, MMS iPhone, transmux TS en worker [V]                   | **Réutiliser la lib** (optionnelle, à la demande)                                     | Notre cas d'usage exact ; déjà éprouvé chez nous                                     |
| **Shaka**                         | Largeur : DASH + HLS + hors ligne + TV ; transmuxer enregistrable ; builds à la carte [V]                            | **Reprendre l'idée** (registre d'étages enfichables) ; lib en second moteur plus tard | Trop lourd comme socle ; son API d'extension est le modèle de ce qui manque à hls.js |
| **dash.js**                       | ABR de recherche et LL-DASH, référence DASH-IF [V partiel] — https://dashif.org/dash.js/pages/usage/low-latency.html | **Écarter** la lib ; garder l'idée d'ABR enfichable                                   | Aucun flux DASH chez nous                                                            |
| **Video.js v10**                  | Architecture État / UI / Média par contrats, fonctions en tranches, 25 Ko, accessibilité soignée [V]                 | **Reprendre l'idée** ; réévaluer la lib comme UI en 2027                              | Même architecture que la nôtre ; trop jeune pour en dépendre                         |
| **Media Chrome**                  | Le contrat « tout élément compatible `<video>` » [V]                                                                 | **Reprendre l'idée**                                                                  | Rend notre lecteur habillable ; lib en fin de vie                                    |
| **Vidstack**                      | Ergonomie par framework [V, via Mux]                                                                                 | **Écarter**                                                                           | Sécurité seule jusqu'en 2028                                                         |
| **Plyr**                          | Petite taille (32,6 Ko) [V]                                                                                          | **Écarter**                                                                           | Pas de moteur ; équipe partie                                                        |
| **mpegts.js**                     | TS en flux continu direct vers MSE [NV sur le détail]                                                                | **Veille**                                                                            | Piste si on sert un jour le TS brut sans segmenter                                   |
| **Mediabunny**                    | WebCodecs modernes, liste publique des bugs WebCodecs [V]                                                            | **Reprendre la veille**                                                               | Utile le jour où WebCodecs devient une voie                                          |
| **libav.js** + polyfill WebCodecs | ffmpeg modulaire en WASM derrière l'API `VideoDecoder` [V]                                                           | **Reprendre l'idée**, et peut-être la chaîne de compilation                           | Base du décodeur de secours PAFF                                                     |
| **hevc.js**                       | Preuve qu'un décodeur WASM se branche en plugin dans hls.js/Shaka/dash.js [V]                                        | **Reprendre l'idée**                                                                  | Même schéma que notre moteur de secours                                              |

### 5.2 Là où on peut faire mieux qu'eux tous

| Terrain                                    | État chez les autres                                                                                                     | Chez nous                                                                                  | Réserve                                                                                                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **PAFF / trames séparées**                 | Non traité par hls.js, Shaka, mux.js [V, code] ; refusé par Chrome [M, V code] ; pas de décodeur WASM prêt [V recherche] | Détection fiable côté serveur (`ready.paff`), réencodage qui marche, `paff.ts` pour Safari | **Le « mieux » n'est pas acquis côté client dans Chrome** : il dépend du prototype WASM. Aujourd'hui, notre avance est de savoir diagnostiquer et contourner, pas de décoder. |
| **Désentrelacement**                       | Aucun des lecteurs étudiés n'en propose [V pour hls.js et Shaka]                                                         | bwdif WebGL, 50 i/s, livré                                                                 | —                                                                                                                                                                             |
| **Console son intégrée**                   | Volume/muet [A]                                                                                                          | Web Audio multipiste, vumètres, BS.1770 isomorphe                                          | —                                                                                                                                                                             |
| **Kiosque à GPU faible**                   | Shaka cible Tizen/webOS, personne un Pi 3 [V]                                                                            | Mesures temps réel et budgets dans l'ADR                                                   | —                                                                                                                                                                             |
| **Flux broadcast sales** (pas d'IDR, MMCO) | « Stream Issue »                                                                                                         | Réparation serveur, erreurs codées                                                         | —                                                                                                                                                                             |
| **Isomorphie et intégration serveur**      | Lecteurs purement clients                                                                                                | Même modèle Node/navigateur, service Nodefony                                              | C'est ce qui rend possible la négociation client/serveur de 5.4.2                                                                                                             |

Le jugement « mieux qu'eux tous » est **[A]**.

### 5.3 Quoi réutiliser, quoi écrire, risques

**Réutiliser** : hls.js (import dynamique) ; HLS natif sur Safari/iPhone ; éventuellement `custom-media-element` (MIT).

**Écrire** : (1) `IStreamEngine` + adaptateurs `hlsjs` et `native` ; (2) la machine d'état du lecteur extraite des deux composants Svelte ; (3) **la négociation de capacité PAFF** client ↔ serveur ; (4) `<nodefony-player>` avec API `HTMLVideoElement` ; (5) branchements existants (désentrelaceur, `createPlayerAudio`) ; (6) plus tard, le moteur de décodage logiciel.

**Risques** :

- Chrome refuse le PAFF et peut rester muet sur de l'entrelacé (#7706) : il faut un **chien de garde « tampon qui n'avance pas »**, pas seulement l'évènement `ERROR`.
- Le réencodage sur le Pi tourne à 1,07× le temps réel sur 2,2 à 2,4 cœurs **[M]** : aucune marge, et un seul flux PAFF à la fois.
- Moteur WASM : LGPL, brevets, COOP/COEP si multi-fil, perte du plein écran natif.
- Pi 3 : décodage matériel dépendant d'un patch de la distribution, absent de Chromium amont — https://groups.google.com/a/chromium.org/g/media-dev/c/GmIFotb7PFM
- Poids : hls.js complet 189,5 Ko gzip mesuré ; la variante `light` retire l'audio alterné et les sous-titres, donc inutilisable pour le multi-langues.

### 5.4 Décisions que l'ADR doit trancher

1. **Socle** : hls.js derrière `IStreamEngine` ; Shaka/DASH adaptateur possible, non livré.
2. **PAFF (point « a ») — recommandation révisée [A]** :
   - **Chrome, Edge, Chromium du kiosque : réencodage serveur.** C'est la seule voie qui marche aujourd'hui **[M]**. Elle reste la valeur par défaut.
   - **Safari / iPhone : copie + réassemblage** (`paff.ts`), sous réserve de vos essais.
   - **Firefox : à mesurer** (copie seule, puis copie + réassemblage) avant de choisir.
   - **Le client déclare ce qu'il sait décoder, le serveur choisit la variante.** Le lecteur envoie une capacité (`paff: "native" | "merged" | "software" | "none"`), fondée sur un essai réel et non sur le nom du navigateur ; le serveur sert copie, copie fusionnée ou réencodage. C'est ce qui permettra de basculer un navigateur vers la copie le jour où Chrome corrige ou où le moteur WASM est prêt, sans toucher au serveur.
   - **Moteur WASM : prototype borné**, poste de bureau seulement, avec critères de sortie chiffrés (5.5).
3. **Chien de garde de décodage** : seuil et réaction.
4. **Contrat du Web Component** : API `HTMLVideoElement`, évènements en minuscules, Shadow DOM minimal.
5. **UI** : commandes maison minimales ; compatibilité par contrat, sans dépendance ; date de réévaluation de Video.js v10.
6. **Budget** : hls.js hors budget, à la demande ; budget propre pour `web/player` ; le module WASM, s'il existe, hors budget et jamais chargé sans flux PAFF.
7. **WebCodecs** : faire le test de 3.6 maintenant ; sinon veille (crbug 424836493, w3c/webcodecs #650).
8. **WebAssembly (point « f »)** : reformuler comme en 4.5.
9. **Sous-titres** : teletext → WebVTT côté Pi ; rendu au-dessus du canvas de désentrelacement.
10. **Ticket Chromium** : qui l'ouvre, avec quel segment (droits sur l'extrait PAFF à vérifier avant de le joindre publiquement).

### 5.5 Prototype WASM : ce qu'il doit prouver [A]

| Question                                                   | Mesure                                                 | Seuil pour continuer                   |
| ---------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------- |
| WebCodecs logiciel décode-t-il le PAFF ?                   | segment PAFF 1080i, `prefer-software`, fusionné et non | S'il passe : pas de WASM du tout       |
| Le décodeur ffmpeg `h264` en WASM décode-t-il le segment ? | images sorties / images attendues                      | 100 %                                  |
| Vitesse sur un portable de 5 ans, mono-fil, dans un Worker | i/s en 1080i                                           | ≥ 2× le temps réel (50 i/s)            |
| Poids                                                      | WASM gzip                                              | ≤ 500 Ko                               |
| hls.js accepte-t-il un TS sans vidéo par `fLoader` ?       | lecture audio continue en direct                       | sans erreur sur 10 min                 |
| Synchro image/son                                          | écart mesuré                                           | ≤ 40 ms, stable                        |
| Pi 3, 576i                                                 | fil de rendu et fil audio en temps réel                | à titre d'information ; pas un critère |

---

## 6. Le lecteur parfait en 2026 et après

Priorités = **[A]**. Le streaming d'abord.

### Streaming (la spécialité)

| Fonction                                                   | Maturité navigateurs 2026                                                                                                                                                                                         | Qui l'a                                                                                                                                                 | Priorité                                                                        |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| **Démarrage rapide, reprise sur coupure**                  | Affaire de moteur                                                                                                                                                                                                 | hls.js 1.7 (`errorPenaltyExpireMs`, `abrSwitchInterval`, `appendTimeout`) [V] — https://newreleases.io/project/yarn/hls.js/release/1.7.0-beta.1 ; Shaka | **Indispensable**                                                               |
| **LL-HLS**                                                 | MSE partout ; MMS iOS 17.1+ [V]                                                                                                                                                                                   | hls.js, Shaka [V]                                                                                                                                       | **Plus tard** : le Pi doit produire des parts ; latence sous MMS iPhone [NV]    |
| **ABR**                                                    | —                                                                                                                                                                                                                 | Tous les moteurs                                                                                                                                        | **Plus tard** ; garder l'interface                                              |
| **DASH/CMAF**                                              | MSE                                                                                                                                                                                                               | Shaka, dash.js                                                                                                                                          | **Hors périmètre**, prévu par `IStreamEngine`                                   |
| **Flux broadcast : TS entrelacé (MBAFF, images entières)** | Décodage logiciel dans Chrome ; matériel refusé (code Chromium) [V] ; Firefox lit (#7706)                                                                                                                         | hls.js, Shaka transmuxent sans rien savoir de l'entrelacé                                                                                               | **Indispensable** ; déjà fait, avec désentrelacement GPU                        |
| **Flux broadcast : PAFF**                                  | **Refusé par Chrome en MSE, même fusionné, même en logiciel [M]** ; Safari natif lit ; Firefox [NV]                                                                                                               | Personne                                                                                                                                                | **Indispensable par négociation avec le serveur** ; décodage client = prototype |
| **Multi-langues audio**                                    | `audioTracks` natif inégal                                                                                                                                                                                        | hls.js complet, Shaka                                                                                                                                   | **Indispensable** (fait ; bascule à chaud peu fiable selon votre D9)            |
| **Teletext DVB → WebVTT**                                  | Aucun moteur de lecture ne le fait [V, README hls.js et Shaka] ; Shaka _Packager_ l'extrait côté serveur — https://shaka-project.github.io/shaka-packager/html/tutorials/text.html                                | Personne côté client                                                                                                                                    | **Indispensable à terme**, extraction côté Pi                                   |
| **Sous-titres générés**                                    | Pas d'API standard fiable                                                                                                                                                                                         | Mux (service)                                                                                                                                           | **Plus tard** (Epic #621)                                                       |
| **HEVC / AV1**                                             | HEVC dans Chrome depuis M107, matériel [V] — https://groups.google.com/a/chromium.org/g/blink-dev/c/YJ1QijNiHeM ; AV1 Safari sur matériel récent — https://bitmovin.com/av1-playback-support/ ; Firefox HEVC [NV] | hls.js, Shaka « subject to runtime support »                                                                                                            | **Plus tard** ; sonder par `MediaCapabilities`                                  |
| **Statistiques QoE / CMCD**                                | `getVideoPlaybackQuality`, rVFC                                                                                                                                                                                   | hls.js (CMCD), Shaka                                                                                                                                    | **Indispensable en version minimale** ; inclut le chien de garde                |
| **WebCodecs**                                              | Entrelacé : matériel corrigé en Chrome 144, images clés non-IDR encore ouvert [V] ; PAFF très probablement refusé [A]                                                                                             | Mediabunny, Shaka (mention)                                                                                                                             | **Test immédiat**, puis veille                                                  |
| **WebAssembly (décodeur de secours)**                      | Partout ; fils = COOP/COEP                                                                                                                                                                                        | hevc.js pour HEVC ; rien pour H.264 entrelacé                                                                                                           | **Prototype** (5.5)                                                             |
| **WebGPU**                                                 | `importExternalTexture` : Chrome 116+, Safari 26+, Firefox incertain [V partiel] — https://caniuse.com/mdn-api_gpudevice_importexternaltexture ; indisponible sur VideoCore IV selon votre ADR                    | —                                                                                                                                                       | **Veille** ; WebGL reste la cible                                               |
| **DRM/EME**                                                | Mûr                                                                                                                                                                                                               | Shaka, hls.js                                                                                                                                           | **Hors périmètre**                                                              |

### Confort et plateforme

| Fonction                                   | Maturité navigateurs 2026                                                                                                                                      | Qui l'a                 | Priorité                                                         |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------- |
| **Vignettes / trick play**                 | —                                                                                                                                                              | hls.js 1.7, Shaka [V]   | **Plus tard** (PVR)                                              |
| **Chapitres**                              | Pistes `chapters`                                                                                                                                              | Video.js v10/Mux [V]    | **Plus tard** (EPG → chapitres)                                  |
| **Reprise de lecture**                     | `localStorage`                                                                                                                                                 | Vidstack, Plyr          | **Indispensable** pour les enregistrements                       |
| **Media Session**                          | Firefox 82+, Chrome 73+ [V partiel] — https://caniuse.com/mdn-api_mediasession                                                                                 | Vidstack, Video.js      | **Indispensable** ; précédent/suivant = zapping                  |
| **Plein écran**                            | Mûr ; iPhone : plein écran de la seule `<video>`, sans le canvas [A]                                                                                           | Tous                    | **Indispensable**, piège à documenter ; pire avec le moteur WASM |
| **Picture-in-Picture**                     | Mûr ; même piège [A]                                                                                                                                           | Tous                    | **Plus tard**                                                    |
| **Document PiP**                           | Chrome/Edge 116+ bureau, Firefox 151 bureau, Safari non [V] — https://caniuse.com/mdn-api_documentpictureinpicture ; https://web.dev/blog/web-platform-05-2026 | Peu                     | **Plus tard** ; la voie pour un PiP avec canvas                  |
| **AirPlay / Chromecast / Remote Playback** | Remote Playback « not Baseline », Firefox non [V] — https://developer.mozilla.org/en-US/docs/Web/API/Remote_Playback_API                                       | Shaka, `castable-video` | **Plus tard**                                                    |
| **Accessibilité**                          | —                                                                                                                                                              | Video.js v10 [V]        | **Indispensable** dès les premières commandes                    |
| **Audiodescription**                       | Piste audio alternative mûre ; synthèse depuis `kind="descriptions"` inégale — https://adrianroselli.com/2023/12/ad-support-in-html-video.html                 | Able Player             | **Indispensable sous forme de piste audio**                      |
| **Amélioration des dialogues**             | Pas d'API ; rien trouvé [NV]                                                                                                                                   | Personne en libre       | **Différenciateur possible** par la console Web Audio            |
| **Télécommande / navigation spatiale**     | CSS Spatial Navigation : brouillon de 2019 [V] — https://www.w3.org/standards/history/css-nav-1/                                                               | Shaka à la main         | **Indispensable** pour le kiosque, en JavaScript maison          |
| **Multiview**                              | Limité par les décodeurs                                                                                                                                       | Peu                     | **Hors périmètre** sur Pi 3                                      |
| **Hors ligne**                             | Service Worker + IndexedDB                                                                                                                                     | Shaka [V]               | **Hors périmètre**                                               |

**Lecture d'ensemble [A]** : pour l'interface, la référence 2026 est Video.js v10 ; inutile de la concurrencer. Aucun lecteur libre n'est une référence pour la télévision broadcast dans le navigateur. C'est la spécialité à revendiquer, en étant honnête sur le PAFF : aujourd'hui la solution est la négociation avec un serveur qui réencode, et le décodage côté client reste à prouver.

---

## Limites de cette veille

- Tailles : blog Video.js (partie prenante), sauf hls.js mesuré localement.
- La mesure sur le segment PAFF 1080i **[M]** n'a pas été reproduite par la veille elle-même.
- Cause exacte du refus du PAFF par le décodeur logiciel de Chrome : non établie. Je n'ai lu que des extraits du code Chromium ; le lien entre `H264Parser::ParseSliceHeader` et le chemin MSE logiciel n'est pas démontré.
- issues.chromium.org n'a pas pu être interrogé directement : « aucun ticket PAFF » vaut pour la recherche web et les trackers GitHub.
- Non vérifiés : WebCodecs avec PAFF ; Firefox et PAFF ; bénéfice de la fusion sur Safari hors de vos essais ; profils pris en charge par Broadway et tinyh264 ; variante libav.js sur mesure ; TS sans vidéo dans hls.js ; Svelte 5 sur Custom Elements Everywhere ; branchement d'un moteur dans Video.js v10.
- Aucune performance publiée pour un décodeur H.264 entrelacé en WASM, sur PC comme sur Pi : toutes les estimations de 4.3 sont des extrapolations.
- Fichiers locaux lus (lecture seule) : le lecteur du direct de l'application, `app/frontend/src/RecordingPlayer.svelte`, son module de choix des variantes, `format/paff.ts`, `web/video/deinterlace.ts`, `adr/0034-media-contrat.md` (D9, D13), `adr/0036-media-console-performance-pi.md` (M8), titres de `adr/0035-media-lecteur-generique.md`, `app/node_modules/hls.js/dist/`.
