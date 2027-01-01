---
title: "Essais et bancs — ce qui a été vu marcher, et comment le revoir"
lang: fr
publish: false
tags: [media, tests, passation]
---

# Essais et bancs

Cette page dit où la lib a été essayée, comment rejouer chaque banc, quoi penser d'un test rouge, et ce
qu'une personne doit juger elle-même. Relevé arrêté au 2026-12-31.

- Les projets vitest, les variables `NF_CHROME*` et les gardes : `tests/README.md`.
- Les outils à la main : le skill, `references/outils.md`. Le protocole de mesure : `references/mesures.md`.
- Ce qui n'a jamais été essayé, en liste courte : `passation.md`, § 5.

## 1. La matrice navigateur × fonction

| Mot            | Sens                                                                                     |
| -------------- | ---------------------------------------------------------------------------------------- |
| **VRAI**       | essayé sur un appareil réel, par une personne                                            |
| **BANC**       | jugé par un programme : un test, ou un banc lancé à la main dans un vrai navigateur      |
| **BANC (app)** | jugé par un outil resté dans l'application d'origine : **pas rejouable depuis ce dépôt** |
| **REFUS**      | limite connue, avec sa cause                                                             |
| **JAMAIS**     | un document dit que ce n'est pas essayé                                                  |
| **?**          | non établi : aucune trace lue, ni dans un sens ni dans l'autre                           |

Versions, sauf mention : Chrome 158 puis 159 et Safari 27.2 sur un Mac Intel, Firefox 162, iOS 27.2.1,
Chromium 156 embarqué sur une petite carte ARM. Un numéro entre crochets renvoie aux preuves, plus bas.

### Le son

| Fonction              | Chrome                                | Safari macOS            | Firefox          | Safari iOS                | Chromium embarqué                 | Node |
| --------------------- | ------------------------------------- | ----------------------- | ---------------- | ------------------------- | --------------------------------- | ---- |
| son et vumètres [1]   | VRAI                                  | BANC (app), 2026-12-30  | ?                | VRAI ; REFUS en HLS natif | VRAI, 2026-12-05                  | BANC |
| LUFS [2]              | ?                                     | ?                       | ?                | ?                         | ?                                 | BANC |
| console, inserts [3]  | VRAI ; BANC                           | VRAI ; BANC, 2026-12-31 | BANC, 2026-12-30 | ?                         | VRAI (allégée) ; REFUS (complète) | BANC |
| sorties multiples [4] | BANC                                  | ?                       | ?                | ?                         | ?                                 | BANC |
| 5.1 / 7.1 [5]         | BANC hors ligne ; carte réelle JAMAIS | ?                       | ?                | ?                         | VRAI, 2026-12-10                  | BANC |
| binaural [6]          | BANC ; fichiers écoutés, 2026-12-19   | JAMAIS mesuré           | JAMAIS mesuré    | ?                         | ?                                 | BANC |

### Le lecteur

| Fonction                | Chrome                  | Safari macOS           | Firefox                                | Safari iOS                                   | Chromium embarqué                          | Node             |
| ----------------------- | ----------------------- | ---------------------- | -------------------------------------- | -------------------------------------------- | ------------------------------------------ | ---------------- |
| HLS par hls.js [7]      | VRAI, 2026-12-07 ; BANC | BANC (app)             | BANC (app), 2026-12-22                 | dernière version : JAMAIS                    | VRAI                                       | sans objet       |
| HLS natif [8]           | ?                       | BANC, 2026-12-06       | ?                                      | VRAI, 2026-12-07                             | ?                                          | sans objet       |
| PAFF [9]                | REFUS                   | natif : lu, 2026-12-06 | par WebCodecs : BANC (app), 2026-12-30 | VRAI, avec scintillement                     | décodeur matériel : BANC (app), 2026-12-30 | détection : BANC |
| pause et différé        | BANC                    | ?                      | ?                                      | reprise : VRAI, 2026-12-07                   | ?                                          | BANC (modèle)    |
| langues                 | BANC                    | ?                      | ?                                      | ?                                            | ?                                          | BANC (modèle)    |
| sous-titres [10]        | VRAI, 2026-12-11 ; BANC | BANC (app), 2026-12-30 | ?                                      | JAMAIS (`tx3g` d'un fichier)                 | ?                                          | BANC (lecture)   |
| désentrelacement [11]   | BANC                    | JAMAIS au banc         | ?                                      | JAMAIS au banc                               | REFUS (trop lent)                          | BANC (calcul)    |
| doigt, plein écran [12] | BANC                    | BANC (app), 2026-12-30 | BANC (app), 2026-12-30                 | VRAI, 2026-12-07 ; dernière version : JAMAIS | ?                                          | sans objet       |

### L'image, les sources, les services

| Fonction                      | Chrome                               | Safari macOS                                         | Firefox                | Safari iOS | Chromium embarqué                      | Node            |
| ----------------------------- | ------------------------------------ | ---------------------------------------------------- | ---------------------- | ---------- | -------------------------------------- | --------------- |
| mélangeur [13]                | BANC                                 | BANC, 2026-12-31                                     | BANC, 2026-12-30       | ?          | horloge seule : BANC (app), 2026-12-18 | BANC            |
| prise MP4 [14]                | VRAI ; BANC                          | BANC, 2026-12-31                                     | page cachée : REFUS    | ?          | ?                                      | BANC (écriture) |
| conteneur MP4 en source [15]  | BANC                                 | JAMAIS (fichier)                                     | JAMAIS                 | JAMAIS     | JAMAIS                                 | BANC (lecture)  |
| flux de son par adresse [16]  | BANC                                 | VRAI, 2026-12-22                                     | ?                      | ?          | ?                                      | BANC            |
| direct décodé par la lib [17] | BANC (app), 2026-12-30               | JAMAIS                                               | BANC (app), 2026-12-30 | ?          | ?                                      | ?               |
| écrans [18]                   | BANC (écrans simulés)                | placement : REFUS                                    | placement : REFUS      | ?          | ?                                      | BANC (calcul)   |
| micro, caméra, partage [19]   | BANC (faux appareils)                | VRAI (caméra), 2026-12-22 ; fenêtre partagée : REFUS | JAMAIS                 | ?          | ?                                      | BANC (faux)     |
| lecteur embarqué [20]         | BANC, 2026-12-31                     | REFUS                                                | REFUS                  | REFUS      | ?                                      | BANC (faux)     |
| diffusion, WHIP [21]          | BANC (local) ; service réel : JAMAIS | JAMAIS                                               | JAMAIS                 | ?          | ?                                      | ?               |
| services serveur [22]         | BANC (client)                        | ?                                                    | ?                      | ?          | ?                                      | BANC            |

### Les preuves

| N°   | Ce qui a été fait, et où c'est écrit                                                                                                                                                                                                                                                                                                         |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [1]  | Emploi réel : ADR-0034, « Statut » (Chromium embarqué, Chrome, Brave, Safari iOS). Rendu : `clientMediaRender`. Le son d'une `<video>` MSE est muet dans Web Audio sous Safari (WebKit 266922) : `openLiveAudio` le contourne. En HLS natif, rien n'entre dans Web Audio : la lib le refuse par `native-hls`                                 |
| [2]  | Justesse : `clientMediaRender`. « LUFS indisponible » dans Brave, cause non trouvée (`passation.md`, § 4)                                                                                                                                                                                                                                    |
| [3]  | Inserts : banc `inserts` (Chrome 159 et Firefox 162 le 2026-12-30, Safari 27.2 quatre sur quatre le 2026-12-31). Retard des inserts : Safari et Firefox jamais essayés. Console complète sur la petite carte : 5 243 coupures, 2026-12-18 (ADR-0036)                                                                                         |
| [4]  | `clientMediaDelaysChrome`, `clientMediaMultichannelChrome`. Un appareil débranché pour de vrai : JAMAIS. Safari et Firefox n'ont pas `AudioContext.setSinkId` : la console y sort sur l'appareil du système (`veille-sorties-2026-12-21.md`). Retard d'une sortie AirPlay : mesuré dans Chrome 159, +325 ms (`veille-airplay-2026-12-22.md`) |
| [5]  | L'ordre des canaux a été écouté sur un ampli 7.1 en HDMI (ADR-0034, D14 et D19). C'était depuis la petite carte, pas depuis un ordinateur. Calcul : `clientMediaSpatial`, `clientMediaBs2127`. Pas de carte à plus de deux canaux au banc : `clientMediaMultichannelChrome` rend hors ligne                                                  |
| [6]  | L'écoute portait sur des fichiers rendus par le banc, au casque, sans clic (ADR-0034, D22). Pas de suivi de tête. Même section : la latence dans Safari et Firefox reste à mesurer                                                                                                                                                           |
| [7]  | `clientMediaPlayerChrome`, `clientMediaServerLiveChrome`. Essai réel du 2026-12-07 : ADR-0035                                                                                                                                                                                                                                                |
| [8]  | Safari 27.2 : première image en 1,8 à 2,4 s sur un enregistrement (ADR-0035). iOS : direct, son, plein écran et reprise jugés bons (ADR-0035, « Essais iPhone »)                                                                                                                                                                             |
| [9]  | Chrome refuse le PAFF par MSE et par WebCodecs ; `probePaff` rend `none`. iOS le décode, mais l'image scintille ; une version désentrelacée est lue sans ce défaut. Firefox : ADR-0034, D27                                                                                                                                                  |
| [10] | `clientMediaPlayerFileChrome` : Chrome seul n'affiche pas `tx3g`, la lib le fait. Safari montrait deux fois un sous-titre de fichier : corrigé le 2026-12-30                                                                                                                                                                                 |
| [11] | `clientMediaDeinterlaceGpu` compare au calcul de référence, sur le GPU ou SwiftShader. Un vrai H.264 entrelacé, Safari et iOS n'y sont pas couverts (`tests/README.md`). Petite carte : environ 4 images/s en plein écran                                                                                                                    |
| [12] | `clientMediaPlayerElementChrome`. Seize défauts reproduits dans trois navigateurs avant correction                                                                                                                                                                                                                                           |
| [13] | `benches/mixer/run.mjs` : `mixer`, `inset`, `transition`, `composition`, `upload`, `hidden`. Safari : quatre canvas composés restent sous 25 images/s                                                                                                                                                                                        |
| [14] | `clientMediaCaptureChrome`. Safari : la prise du banc `composition`, quatre passages sur quatre. Firefox, page cachée : l'image est tenue (#1274)                                                                                                                                                                                            |
| [15] | `clientMediaContainerChrome`. Safari passe pourtant par `openContainerSource` quand `openLiveAudio` décode un direct : ce chemin-là y a servi, pas l'ouverture d'un fichier. L'onde (`waveform`) : même état                                                                                                                                 |
| [16] | `clientMediaSourcesChrome`. Safari : trois minutes d'écoute (AAC-LC, HE-AAC v2, MP3)                                                                                                                                                                                                                                                         |
| [17] | ADR-0034, D27. Firefox page cachée : 25 images/s, 20 à travers le mélangeur                                                                                                                                                                                                                                                                  |
| [18] | `clientMediaScreensChrome`. Un second écran réel tenu par la lib : JAMAIS. Safari et Firefox n'ont pas Window Management : la fenêtre se pose à la main                                                                                                                                                                                      |
| [19] | `clientMediaSourcesChrome` ; partage d'écrans entiers : `screenShareLoad.mjs`. Safari : une vraie caméra a servi dans la console, le micro n'a été jugé que simulé. La boîte de partage de Chrome par une personne : JAMAIS                                                                                                                  |
| [20] | `clientMediaSourceEmbedChrome`, `benches/embed/`. Avec un vrai site : 30,5 images/s, la demande étant acceptée par un drapeau. Un lecteur EN DIRECT : JAMAIS. Seul Chromium sur ordinateur capture le son d'un onglet                                                                                                                        |
| [21] | `clientMediaDeliveryChrome` : WebRTC et HTTP locaux, derrière `loadDelivery`. Aucun pilote WHIP n'est livré par la lib (ADR annexe `socle-et-kits.md`, § 3.5)                                                                                                                                                                                |
| [22] | `clientMediaServer`, `clientMediaLiveService`, `clientMediaRecordingsService` ; bout en bout : `clientMediaServerLiveChrome`. ADR-0034, D29 : éprouvé dans une application réelle                                                                                                                                                            |

**Rejoués verts le 2026-12-31, Chrome 159, macOS**, après les derniers renommages (passage rapporté par
l'équipe d'origine) : `Screens`, `Sources`, `SourceEmbed`, `Capture`, `Container`, `Processors`,
`SourceHls`, `Player`, `PlayerFile`, `ServerLive`, `Spatial`. Les autres : pas encore rapportés.

## 2. Les bancs

Toutes les commandes partent du dossier du module. Un fichier :

```bash
npx vitest run --project bench tests/<fichier>
```

Tout le projet : `npx vitest run --project bench`, 16 min selon `tests/README.md` (date et machine de ce
chiffre : provenance non trouvée). Durée par fichier : provenance non trouvée. Matériel commun : Chrome ou
Chromium ; ni écran ni carte graphique.

### Les fichiers du projet `bench`

| Fichier `tests/…`                        | En plus                                                       | Résultat attendu, seuil                                                                                                              |
| ---------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `clientMediaCaptureChrome.test.ts`       | ffmpeg ; VLC en option                                        | flash contre bip < 40 ms ; sous-noir 12 ± 2, blanc 235 ± 2 ; trou d'une bascule ≤ 600 ms                                             |
| `clientMediaContainerChrome.test.ts`     | ffmpeg ; `NF_REC_MP4` : une prise à toi                       | aucun écart entre quatre pistes ; PCM à 1e-6 ; image contre son < 80 ms ; moins de 40 Mio lus sur 2 h                                |
| `clientMediaDeinterlaceGpu.test.ts`      | rien                                                          | bwdif et bob à l'octet près ; dix shaders faussés doivent rougir ; `NF_GPU_REPORT=1`, `NF_GPU_MUTANT=<nom>`                          |
| `clientMediaDelaysChrome.test.ts`        | rien                                                          | aucun clic (critère 1,44) ; annulation sous −50 dB au casque, −55 dB en 5.1. Le coût est écrit, jamais jugé                          |
| `clientMediaDeliveryChrome.test.ts`      | rien                                                          | une coupure est réparée ; l'enregistreur distant reçoit tout                                                                         |
| `clientMediaDynamicsChrome.test.ts`      | rien                                                          | crête ≤ −1 dB ; un traitement en panne rend le son direct                                                                            |
| `clientMediaMultichannelChrome.test.ts`  | rien                                                          | erreur < 1e-6 aux enceintes, < 1e-5 au casque ; rendu hors ligne                                                                     |
| `clientMediaPlayerChrome.test.ts`        | ffmpeg ; `NF_PAFF_SAMPLE` pour le PAFF                        | première image ≤ 3 s ; coupure 503 reprise. **Le jour où Chrome lit le PAFF, il rougit : c'est une nouvelle, à porter à l'ADR-0035** |
| `clientMediaPlayerElementChrome.test.ts` | ffmpeg                                                        | clavier, doigt, plein écran de repli ; axe-core sans défaut                                                                          |
| `clientMediaPlayerFileChrome.test.ts`    | ffmpeg                                                        | les sous-titres `tx3g` d'un fichier sont montrés                                                                                     |
| `clientMediaProcessorsChrome.test.ts`    | rien                                                          | les processeurs se chargent en fichier, sous une CSP sans `blob:`                                                                    |
| `clientMediaScreensChrome.test.ts`       | rien (deux écrans simulés)                                    | des comptes seulement, aucune durée                                                                                                  |
| `clientMediaServerLiveChrome.test.ts`    | ffmpeg ; un extrait local pour le PAFF                        | première image ≤ 3 s ; une source propre garde ses octets                                                                            |
| `clientMediaSourceEmbedChrome.test.ts`   | rien                                                          | plus de 25 images/s ; −60 ± 1,5 dBFS à gauche, moins de −95 à droite                                                                 |
| `clientMediaSourceHlsChrome.test.ts`     | ffmpeg                                                        | variantes, langues, onglet caché, direct perdu puis repris                                                                           |
| `clientMediaSourcesChrome.test.ts`       | `NF_STREAM_SAMPLE` : l'adresse d'une vraie station, en option | faux micro, caméra et partage ; quarante changements sans reste                                                                      |
| `clientMediaSourcesPerfChrome.test.ts`   | ffmpeg                                                        | 64 sources < 50 ms ; fuite < 4 Ko ; images perdues < 2 %                                                                             |
| `clientMediaSpatialChrome.test.ts`       | rien                                                          | aucune place refusée ; au plus un saut pour 50 places, le pire < 0,05                                                                |
| `clientMediaBinauralBench.test.ts`       | `NF_BINAURAL_BENCH=1` et SADIE II (117 Mo, `NF_SADIE_DIR`)    | sauté sans la variable ; retard interaural à 30 µs près (ADR-0034, D22)                                                              |

Ce que chaque fichier garde en détail est dans son en-tête, qui fait foi.

### Deux bancs de coût hors du projet `bench`

Le projet `unit` les ramasse, et ils s'y sautent sans leur variable. Ils ne jugent pas une machine : ils
affichent des chiffres.

| Commande                                            | Attendu                                                                                              |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `NF_BS2127_BENCH=1 npx vitest run bs2127.bench`     | un ordre de grandeur sous Node ; `NF_BS2127_DUMP` puis `NF_BS2127_COMPARE` : écart de quelques 1e-16 |
| `NF_MP4_BENCH=1 npx vitest run clientMediaMp4Bench` | débit, ouverture d'un fichier de 2 h, coût d'un saut ; ffmpeg                                        |

### Le mélangeur : `benches/mixer/run.mjs`

`node tests/benches/mixer/run.mjs <banc>` ouvre un **vrai navigateur affiché**. Il faut un écran, une carte
graphique et ffmpeg. Ce que mesure chaque banc : `references/outils.md`, § 2 ; les résultats :
`tests/benches/mixer/README.md`. Le délai est la borne d'UNE variante, pas la durée habituelle.

| Banc       | Délai (s) | Banc          | Délai (s) | Banc          | Délai (s)             |
| ---------- | --------- | ------------- | --------- | ------------- | --------------------- |
| `mixer`    | 40        | `encoder`     | 30        | `inset`       | 75                    |
| `output`   | 30        | `channel`     | 25        | `composition` | 100                   |
| `readback` | 40        | `meters`      | 10        | `inserts`     | 40                    |
| `copy`     | 30        | `webkit`      | 20        | `worklet`     | 30                    |
| `compose`  | 30        | `bars`        | 40        | `transition`  | 45                    |
| `upload`   | 90        | `frozen`      | 40        | `hidden`      | 60                    |
| `subblack` | 30        | `subblackfix` | 60        | `clock`       | 30, plus la durée `s` |

- Safari : `--safari --front`, après `safaridriver --enable` et « Autoriser l'automatisation à distance ».
- Firefox : `--firefox`, sa fenêtre doit rester visible.
- `--times 5` avant de croire un résultat. Le bilan écrit « verts sur total ».
- `webkit`, variante `ts=diff` : la page de Safari 27.2 **tombe**. C'est le défaut reproduit.
- `noirenc` : l'encodeur H.264 garde-t-il le sous-noir ? `noirfix` : son contournement (un codeur neuf après
  une image RGB).
- `calee`, `decompte` et `synchro` sont restés dans l'application d'origine.

### Le lecteur embarqué : `benches/embed/run.mjs`

`node tests/benches/embed/run.mjs list` donne les cas ; `node tests/benches/embed/run.mjs <cas>` en joue un
(6 s par mesure). Chrome seul, deux serveurs locaux. `--window --manual` : une personne répond à la
demande. Résultats : `veille-sources-embarquees-2026-12-31.md`.

### Les outils à la main

Commandes, options et pièges : `references/outils.md`, § 2. Ici, seulement ce qui n'y est pas.

| Outil `tests/…`                   | Matériel                                            | Durée connue                | Attendu                                                                                                                      |
| --------------------------------- | --------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `takeCheck.mjs`                   | ffmpeg                                              | non trouvée                 | pas de trou, claps alignés                                                                                                   |
| `entryKeys.mjs`                   | Chrome, un enregistrement à toi                     | 7 clés par seconde          | aucune clé refusée ; `NF_RAW=1` montre les refus sans réparation                                                             |
| `liveEntry.mjs`                   | Chrome, un dossier de `.ts`                         | non trouvée (36 ouvertures) | aucune ouverture en défaut                                                                                                   |
| `chromeDecodeErrors.mjs`          | Chrome, une page avec le lecteur                    | 8 min                       | un refus est rare : 2 en 40 ouvertures, une fois                                                                             |
| `replayDecodeErrors.mjs`          | Chrome, le dossier du précédent                     | non trouvée                 | « ok » par entrée                                                                                                            |
| `hlsBare.mts`                     | Chrome affiché, un direct ouvert                    | 60 s                        | cadence de la source, aucune erreur                                                                                          |
| `ownDecode.mjs`                   | Chrome ou Firefox, un extrait fMP4                  | non trouvée                 | la cadence tient page cachée                                                                                                 |
| `paffProbe.mts`                   | un dossier de segments                              | celle demandée              | codé en trames ou non, par segment                                                                                           |
| `audioNodeLeak.mjs`               | Chrome                                              | non trouvée                 | le compteur dit si la fuite est au navigateur                                                                                |
| `screenShareLoad.mjs`             | Chrome, un écran, ffmpeg, l'autorisation du système | non trouvée                 | délai et cadence, au calme puis sous charge                                                                                  |
| `airplayLatency.ts`               | macOS, un micro, l'appareil à mesurer               | non trouvée                 | un retard stable. **Il fait du bruit.** Les noms par défaut sont ceux d'un Mac en français : passer `--reference` et `--mic` |
| `afvChrome.mts`, `earsChrome.mts` | Chrome                                              | non trouvée                 | aucun seuil trouvé : un relevé                                                                                               |
| `repros/serve.mjs`                | le navigateur visé                                  | à la main                   | le défaut se voit, ou le navigateur est corrigé (`passation.md`, § 3)                                                        |

Les budgets de taille ne sont pas des bancs : `size:check`, et `budgets-journal.md` pour leur raison.

## 3. Les tests instables

Règle : **un test qui rougit sous charge est un défaut du test**. Aucun seuil n'a été relevé pour cela : on
change ce que le test mesure.

### Ceux qui ont rougi à tort

| Test                                                     | Fréquence connue                                           | Cause                                                                 | Remède en place                                                 |
| -------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------- |
| `clientMediaRender`                                      | 2 passages sur 30 seul, 1 sur 3 sous charge                | `getChannelData()` de `node-web-audio-api` rend de la mémoire libérée | `copyFromChannel` dans `offlineRender.ts`                       |
| le même, gestes datés                                    | 78 sur 2 000                                               | `suspend()` rejeté sans délai                                         | 20 ms d'attente, scène refaite                                  |
| le même, « Test timed out »                              | non trouvée                                                | un rendu à worklet ralentit de 4 à 7 fois                             | délais de 30 et 120 s                                           |
| `clientMediaCaptureChrome`, « sous-noir »                | 38 images sur 75 sous charge                               | le test exigeait 60 images, ce qu'il ne garde pas                     | il demande une image RGB, puis une I420                         |
| le même                                                  | un fichier de 2 images sur 75, non reproduit en six essais | **non trouvée**                                                       | aucun : garder le fichier avec `NF_KEEP_BENCH=1`                |
| `clientMediaPlayerChrome`, `clientMediaServerLiveChrome` | non trouvée                                                | des durées jugées à l'horloge murale                                  | `judgeTime` ; la panne dure jusqu'à un événement                |
| `clientMediaSpatialChrome`                               | non trouvée                                                | charge 400 : page figée 250 ms, sans que l'horloge témoin le voie     | son propre témoin, contre `SPATIAL_GLIDE_S`                     |
| `clientMediaSpatial`, scène 7.1                          | 7 sauts pour 6 admis                                       | un compte global pris au ras                                          | chaque gain jugé à part                                         |
| `clientMediaSpatial`, coût des places                    | non trouvée                                                | 266 à 694 ms au mur, 56 à 64 ms au processeur                         | `cpuMs`                                                         |
| `clientMediaContainerChrome`                             | non trouvée                                                | une sortie Bluetooth qui se remplit : image 152 ms trop tôt           | **c'était un défaut de la lib**, corrigé (ADR-0034, D18)        |
| tous les bancs Chrome                                    | une fois, un Chrome sur douze                              | Chrome muet 240 s au lancement                                        | tué et relancé, machine saturée seulement (`headlessChrome.ts`) |

Encore ouverts :

- banc `mixer`, `worker=1&rec=1` : « capture : empty » 2 fois sur 3 le 2026-12-21 (Chrome 159). État actuel : non établi ;
- l'écran PRÊT lu noir 2 fois sur 6, jamais revu (`passation.md`, § 4) ;
- deux lecteurs embarqués dans une même scène : instable, donc écarté (ADR-0034, D28).

### Ce que veut dire un rouge aujourd'hui

| Ce que tu lis                                                       | Sens                                                 |
| ------------------------------------------------------------------- | ---------------------------------------------------- |
| un critère de justesse rouge (octets, niveaux, comptes, événements) | un vrai défaut, charge ou pas                        |
| « NON JUGÉ — machine SATURÉE »                                      | ni vert ni rouge : à rejouer au calme                |
| « AUCUN des N critères… » en fin de banc                            | le vert ne prouve rien sur les durées                |
| un critère de `judgeTime` ou `judgeLive` rouge                      | machine vue libre : à traiter comme un vrai défaut   |
| une attente dépassée (`WAIT_MS`, 60 s)                              | un blocage probable ; le message dit ce qui manquait |
| `ChromeMuteError`                                                   | Chrome n'a pas démarré : la lib n'a pas été jugée    |
| « ⚠ sous charge : non concluant » (`run.mjs`)                       | charge au-dessus de la moitié des cœurs : à rejouer  |
| « page cachée : non concluant » (`run.mjs`)                         | la fenêtre a été recouverte                          |

Le témoin (`machineWitness.ts`, `machineClock.ts`) déclare la machine saturée au-delà de 10 % de temps
refusé (`STARVED_SHARE`), ou si une vidéo nue met plus d'une seconde (`PROBE_BUSY_MS`). Il **ne voit pas
tout** : une page figée 250 ms lui a échappé. `patience.ts` ne porte que des bornes de vie, jamais un critère.

### Séparer la charge du défaut

1. **Lire le message.** « NON JUGÉ » ou un critère de justesse ? Le second ne s'explique pas par la charge.
2. **Regarder la machine** : `uptime`, `ps -axro %cpu,comm | head`, et `pmset -g therm` sur un Mac.
3. **La calmer** : conteneurs, autres suites, onglets animés, barre de développement (#1277).
4. **Regarder `coreaudiod`** sur macOS : une série de bancs le gonfle. Seul `sudo killall coreaudiod` le remet ; cela coupe le son, donc demander à la personne.
5. **Rejouer le fichier seul** : `npx vitest run --project bench tests/<fichier>`. Ne jamais lancer deux bancs ensemble.
6. **Le rejouer cinq fois**, la charge notée à chaque fois.
7. **Conclure** :

| Seul, au calme                | Sous charge | Conclusion                                              |
| ----------------------------- | ----------- | ------------------------------------------------------- |
| rouge, même une fois sur cinq | —           | un défaut, sans doute une course : chercher la cause    |
| toujours vert                 | rouge       | un défaut **du test** : le corriger, ne pas le relancer |
| toujours vert                 | non jugé    | rien à faire                                            |

**Un rouge sous charge se rejoue, mais ne s'excuse pas.** Le banc `countdown` a rougi une fois sur 35, à
charge 21. On a cru à la charge ; Safari a montré le même défaut au calme (`references/mesures.md`).

## 4. Ce qui se juge à l'oreille ou à l'œil

Un banc compare des nombres. Il ne dit pas si une voix est agréable, si une enceinte est mal câblée, ni si
une image fatigue. Le module n'a pas d'application de démonstration citée dans les documents lus : « la
page » désigne ici une application qui emploie la lib.

**Avant toute écoute** : baisser le volume, puis monter doucement. Noter l'appareil, le navigateur et sa
version, la date. Répondre par ce qu'on entend ou voit, pas par « ça marche ».

### 4.1 Le binaural, au casque

Pourquoi : le banc mesure le timbre et le retard entre les oreilles, pas l'impression d'espace.

1. Lancer `NF_BINAURAL_BENCH=1 NF_BINAURAL_LISTEN=1 npx vitest run --project bench tests/clientMediaBinauralBench.test.ts` (macOS, SADIE II présent).
2. Ouvrir `~/.cache/nodefony-media/ecoute-binaural/index.html`. Mettre un casque, le bon côté sur la bonne oreille.
3. Écouter la voix de face, la voix qui tourne, la table ronde, puis la scène 7.1. A est le rendu du navigateur, C celui de la lib, REF la mesure immobile.

| Normal                                                                    | Pas normal                             |
| ------------------------------------------------------------------------- | -------------------------------------- |
| la voix tourne sans marche ni claquement en C                             | un clic pendant un mouvement           |
| C est un peu moins net que REF                                            | la gauche et la droite inversées       |
| devant et derrière se confondent parfois ; la hauteur est peu sûre        | un son étouffé ou creux d'un seul côté |
| sur des enceintes, le son est coloré : ce rendu n'est pas fait pour elles | —                                      |

### 4.2 L'ordre des enceintes, en 5.1 ou 7.1

Pourquoi : la lib peut envoyer le bon canal, et le système ou l'ampli le ranger ailleurs. C'est arrivé.

1. Régler l'ampli sur le bon format, sans effet de salle.
2. Dans la page, faire sonner **une enceinte à la fois**, par son nom.
3. Pour chacune, écrire l'enceinte entendue : la bonne, une autre, ou aucune.
4. Finir par le caisson, avec un son grave.

| Normal                                         | Pas normal                                               |
| ---------------------------------------------- | -------------------------------------------------------- |
| une seule enceinte sonne, celle qui est nommée | deux canaux échangés, le centre sur un côté              |
| le caisson est difficile à situer              | un canal muet, ou la même voix partout (repli en stéréo) |

Un échange vient d'abord du système : vérifier sa configuration avant le code.

### 4.3 Les préréglages, le compresseur, le limiteur

Pourquoi : des réglages justes sur les courbes étaient inaudibles sur du vrai programme (ADR-0034, D8).

1. Prendre un vrai programme : un dialogue, puis une musique, puis une scène forte.
2. Écouter une minute sans rien. Activer le réglage. Revenir. Recommencer trois fois.
3. Dire ce qui change : la voix, le grave, le niveau d'ensemble.

| Normal                                                      | Pas normal                               |
| ----------------------------------------------------------- | ---------------------------------------- |
| une différence nette, qui sert ce que dit le nom du réglage | aucune différence                        |
| le niveau d'ensemble reste proche                           | un saut de volume, le fond qui « pompe » |
| le passage est doux                                         | un clic au changement                    |

### 4.4 Les gestes sur le son

Pourquoi : les bancs mesurent quelques gestes. Le glissement du son quand le retard d'un insert change n'a
**jamais été vérifié à l'oreille**.

1. Jouer un son tenu (une note, un orgue), puis une voix.
2. Bouger un fader, couper et rouvrir, mettre et retirer un solo, ajouter et retirer un insert.

| Normal                                                                                      | Pas normal                                             |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| un petit claquement en levant le solo d'un sous-groupe : défaut connu (`passation.md`, § 4) | un claquement ailleurs                                 |
| un très court fondu à chaque geste                                                          | un trou, un son qui double, une note qui se désaccorde |

### 4.5 L'accord entre l'image et le son

Pourquoi : le banc juge le fichier ou la page. Il ne voit pas le retard de l'écran ni celui du casque.

1. Lire une vidéo où quelqu'un frappe dans ses mains, ou parle en gros plan.
2. Regarder d'abord avec les haut-parleurs de l'ordinateur, puis avec l'appareil réel (Bluetooth, TV).
3. Dire si le son arrive **avant** ou **après** l'image. Régler le retard de la sortie, recommencer.

| Normal                                                                              | Pas normal                               |
| ----------------------------------------------------------------------------------- | ---------------------------------------- |
| aucun décalage visible ; repère EBU R 37 : son de 40 ms en avance à 60 ms en retard | un décalage que l'on voit sur les lèvres |
| un appareil sans fil décale, de façon stable                                        | un décalage qui grandit avec le temps    |

Le retard de l'**image** d'un écran AirPlay n'a jamais été mesuré.

### 4.6 L'image : entrelacement, forme, cadence

Pourquoi : le banc du désentrelaceur part d'images fabriquées, pas d'une vraie diffusion. Safari ne dit pas
toujours quand il affiche une image.

1. Lire une vidéo entrelacée avec du mouvement de côté : du sport, un texte qui défile.
2. Regarder les bords de ce qui bouge, puis un visage, puis un cercle.
3. Suivre un mouvement lent pendant une minute.

| Normal                        | Pas normal                                                      |
| ----------------------------- | --------------------------------------------------------------- |
| des bords nets ou un peu doux | des dents de peigne, une image qui tremble ou se dédouble       |
| un cercle rond                | un cercle écrasé, une bande noire que la source n'a pas         |
| un mouvement régulier         | des à-coups réguliers, une image figée avec le son qui continue |

Cas connu : une source PAFF recopiée a scintillé sur un iPhone le 2026-12-07.

### 4.7 Les sous-titres et la mire

Pourquoi : un banc vérifie le texte et les pixels, pas la lisibilité à trois mètres ni l'écran.

1. Afficher des sous-titres, commandes visibles puis cachées, en petit puis en plein écran.
2. Afficher la mire et le PLUGE sur l'écran à régler. Se mettre à la distance habituelle.

| Normal                                                        | Pas normal                                                  |
| ------------------------------------------------------------- | ----------------------------------------------------------- |
| une phrase, lisible, en bas ; placée très bas : déjà constaté | une phrase montrée deux fois, coupée, ou sous les commandes |
| la barre « plus noire que le noir » du PLUGE ne se voit pas   | elle se voit : écran trop clair, ou plage vidéo mal réglée  |

### 4.8 Un second écran, un téléphone, un appareil débranché

Pourquoi : les écrans du banc sont simulés, et aucun appareil n'y est débranché. Ces essais sont **à faire**.

| Essai         | Pas à pas                                                               | Normal                                                                                                 | Pas normal                       |
| ------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------- |
| second écran  | ouvrir une sortie, la mettre en plein écran, recharger la page          | la fenêtre va sur le bon écran et se ferme avec la page ; dans Safari et Firefox, la glisser à la main | une fenêtre figée qui reste      |
| iPhone        | lire, monter le son, plein écran, tourner, couper cinq minutes, revenir | l'image remplit l'écran, le son revient                                                                | un bouton sans effet, un silence |
| débranchement | jouer, retirer le casque ou la carte, le remettre                       | la page le signale ; dire où le son est parti                                                          | un silence sans un mot           |

### 4.9 Le partage d'écran et le lecteur embarqué

Pourquoi : les bancs acceptent la demande à la place de la personne.

1. Partage : cliquer, choisir un écran entier dans la boîte du navigateur, puis recommencer et annuler.
2. Lecteur embarqué : `node tests/benches/embed/run.mjs stage --window --manual`, cliquer « Start » dans la scène, puis autoriser.

| Normal                                                            | Pas normal                                                                       |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| l'image arrive ; annuler rend la main et le dit                   | une attente sans fin après l'annulation                                          |
| Safari refuse une **fenêtre** seule : connu (`passation.md`, § 3) | l'écran entier échoue aussi : à signaler, son essai dans Safari n'est pas établi |
| le son de l'onglet n'est entendu qu'une fois                      | un écho, ou aucun son                                                            |
