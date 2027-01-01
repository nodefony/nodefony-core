# Les tests de `@nodefony/media`

Trois projets vitest : `unit` (Node), `dom` (jsdom), `bench` (un vrai Chrome).

| Projet  | Commande                         | Durée     | Demande                                      |
| ------- | -------------------------------- | --------- | -------------------------------------------- |
| `unit`  | `npx vitest run --project unit`  | 1 à 2 min | rien ; ffmpeg et ffprobe en font passer plus |
| `dom`   | `npx vitest run --project dom`   | secondes  | rien                                         |
| `bench` | `npx vitest run --project bench` | 16 min    | Chrome ou Chromium                           |

`bench` joue **un fichier à la fois** : ses mesures sont en temps réel, et deux
fichiers lancés ensemble se gênent (six rougissaient pour rien). Un banc rouge
sous charge et vert seul est un défaut du banc, à corriger, pas à relancer.

Les outils qui se lancent à la main (sondes, mesures, prises rejouées) sont
décrits dans le skill `nodefony-media`, `references/outils.md`. `repros/` reproduit les
défauts de Chrome, de WebKit et d'hls.js que la lib contourne (`node tests/repros/serve.mjs`) :
à rejouer à chaque version majeure, voir la page de passation des ADR.

## La documentation

| Test                   | Ce qu'il prouve                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docExamples.test.ts`  | chaque bloc `ts` des pages, dans les deux langues, compile contre la lib                                                                                                        |
| `docImages.test.ts`    | les dessins et les courbes sont ceux que leurs scripts produisent                                                                                                               |
| `docServerRun.test.ts` | le code des pages du serveur TOURNE : application réelle, requêtes HTTP, ffmpeg. Sans ffmpeg (libx264) ou ffprobe, il s'annonce sauté. Dans le module, il exige un `dist/` bâti |

## Les gardes

`clientMediaIsomorphic` porte les règles de la lib, chacune avec son témoin (un
cas qui doit échouer) :

| Garde                                                                                              | Vue rouge avec                                                                                                      |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 1. `index.ts`, `model/`, `format/` compilent avec ECMAScript SEUL (`lib.es2022`, `types: []`)      | un `MediaStream` dans `format/hls.ts`                                                                               |
| 2. le programme n'a CHARGÉ que ces sources et les `lib.es*.d.ts`                                   | `/// <reference lib="dom" />` dans `model/units.ts` (la garde 1 restait verte)                                      |
| 3. chaque entrée ne tire que son poids (imports, réexports, `import()`, directives `///`)          | `format/` → `web/` ; `web/console/` → `web/video/` ; `nodefony/client` hors de `MediaService`                       |
| 4. les `.d.ts` ÉMIS se compilent chez un consommateur sans DOM ni Node, sans `skipLibCheck` (#625) | la directive ci-dessus et un `HTMLVideoElement` dans une signature                                                  |
| 5. `web/index` et `web/video/index` se CHARGENT sans DOM (ils n'y touchent qu'à l'appel)           | un `document.createElement` au premier niveau de `deinterlace.ts` ; une classe `extends HTMLElement` dans `web/ui/` |
| 6. toute la lib compile sous les options strictes du module                                        | un accès indexé non gardé dans `format/hls.ts`                                                                      |
| 7. `stripInternal` : rien de `@internal` dans les `.d.ts` publiés                                  | un export interne cité par un type public                                                                           |
| 8. un seul `new AudioContext`, et les constantes écrites deux fois restent égales                  | un second contexte ; `JUMP_S` changée dans un seul fichier                                                          |

Globales admises en plus d'ECMAScript, toutes du WinterTC et présentes partout : `URL`,
`AbortSignal`, `TextDecoder`, `TextEncoder`.

## Le rendu réel sous Node : `node-web-audio-api`

`node-web-audio-api` (IRCAM), **au moins 2.3.0**, version exacte. Jusqu'à 2.2.0, un `setTargetAtTime` posé dans
le futur derrière un autre événement faisait diverger celui-ci avant son
départ (−1747 au lieu de 0, mesuré le 2026-12-19 ; `web-audio-api-rs#658`,
corrigé par la PR #649, caisse 1.8.0) : le câble retardé du graphe
(`graph.connect(…, { delayS })`, D22) et ses tests en dépendent. C'est
elle qui rend `clientMediaRender.test.ts` exécutable sous Node — rendu RÉEL
(`OfflineAudioContext`), environ une seconde. Rien d'autre à configurer :
environnement `node` ; seul `AudioWorkletNode` est posé en global, le temps des
tests qui l'utilisent — LUFS et banque de crêtes des vumètres (le moteur
l’instancie par son nom) —, puis retiré. C'est un module natif précompilé ;
sous Linux il lui faut PipeWire et ALSA (Debian, Ubuntu : `apt install libpipewire-0.3-0t64 libasound2t64`).

Trois défauts de l'instrument, contournés dans `offlineRender.ts` et documentés en tête de ce fichier :

1. **`AudioBuffer.getChannelData()` rend une vue sur de la mémoire que rien ne
   retient** (`from_external(…, noop_finalize)`, `src/audio_buffer.rs` du
   paquet, ticket #80 en amont ; TOUJOURS là en 2.3.0, vérifié le 2026-12-19 :
   18 rendus corrompus sur 50 avec la reproduction du ticket). L'`AudioBuffer` ramassé, la vue pointe sur de
   la mémoire libérée, que le rendu suivant reprend. C'était la cause des
   échecs d'assertion « au hasard » (2 passages sur 30 seul, un sur trois
   sous charge). Le banc copie donc tout rendu par `copyFromChannel()`
   (`channelsOf`, `renderChannels`, `renderScene`). Règle : ne jamais lire un
   rendu par `getChannelData()`.
2. **`suspend()` est rejeté si `startRendering()` passe avant sa tâche
   native** (78 sur 2000 sans délai, 0 sur 1000 avec 20 ms). `renderScene`
   laisse ce délai, jette tout rendu auquel un geste a manqué et refait la
   scène à neuf. Aucune assertion n'est rejouée.
3. **Un rendu à AudioWorklet ralentit de × 4 à × 7 quand les cœurs manquent**
   (7 s de ducking : 2,6 s seul, 18,7 s à côté de 12 boucles vides ; mêmes
   échantillons). Les délais du fichier sont donc larges (30 s par test,
   120 s pour les suites à AudioWorklet). Un `Test timed out` dans ce banc est
   de la charge, pas une mesure.

Preuve du 2026-12-06 : 50 passages du fichier et 10 passages de la suite
entière, sans un échec.

## Chrome

`headlessChrome.ts` pilote Chrome par CDP, sans Playwright ni Puppeteer.

| Variable               | Effet                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| `NF_CHROME`            | le chemin du navigateur                                                                                      |
| `NF_CHROME_REQUIRED=1` | son absence fait échouer la suite, au lieu de la sauter ; en CI, sans elle, le projet `bench` n'est pas joué |
| `NF_CHROME_ARGS`       | des drapeaux de plus ; `--no-sandbox` dans un conteneur en root                                              |
| `NF_CHROME_HEADFUL=1`  | une vraie fenêtre, à la main (mesures de la carte graphique)                                                 |
| `NF_CHROME_AUDIO=1`    | le son sort vraiment ; sans elle, Chrome est muet                                                            |

Ni écran ni carte graphique n'est nécessaire : WebGL retombe sur SwiftShader.

Le banc Chrome n'a aucun des trois défauts ci-dessus : une mesure qui passe sous
Node et échoue dans Chrome, ou l'inverse, met en cause la lib ; une mesure
instable sous Node seul met en cause l'instrument.

**Le shader du désentrelaceur** : `clientMediaDeinterlaceGpu.test.ts` l'exécute dans un Chrome sans écran
(CDP par tube, sans Playwright ni Puppeteer ; assistant `headlessChrome.ts`)
et compare les pixels relus à `bwdifReference`. bwdif (tff et bff, trames 1
et 2, avec et sans image suivante) et bob sont identiques à l'étalon à l'octet
près, en WebGL 2 comme en WebGL 1 forcé. blend et la recomposition
luminance/chrominance sont à un arrondi près : 1 niveau au plus, sur moins de
0,07 % des octets, autour des valeurs médianes. Le pilote `deinterlace()` est
couvert sur une fausse vidéo : ordre des sorties, `onFailure("black")` et
`onFailure("frozen")`, canvas sans WebGL. Dix shaders faussés exprès prouvent
que le test mord.

**Ce qu'aucun test ne couvre** : la conversion YUV → RVB du navigateur sur un
H.264 entrelacé réel ; l'hypothèse 4:2:0 du shader (« la rangée j colore les
lignes 2j et 2j+1 ») ; la chrominance bwdif au-delà de 8 lignes ; la perte et la
restauration du contexte WebGL ; Safari et iOS ; un ampli 5.1 ou 7.1 ; un
appareil débranché pour de vrai ; la qualité perçue.

**Les sources générées** (mire, PLUGE, sons d'alignement, bruit, blip) se jugent
sous Node : `clientMediaGenerate` (le calcul, contre les normes) et
`clientMediaMixerGenerated` (faites par le mélangeur). `benches/mixer/run.mjs bars`
relit leurs codes à la sortie d'un vrai navigateur, sous-noir compris ; l'accord
du flash et du blip est gardé par `clientMediaCaptureChrome`.

## Couverture

Mesurée le 2026-12-06 (v8, tests de la lib seuls) : lignes 69 → 85 %,
branches 57 → 78 % sur toute la lib ; 395 tests ajoutés, chacun vu rouge une
fois (campagnes de mutants sur copies), 19 défauts corrigés avec leur test.
Le total reste bas à cause de `deinterlace.ts`, que v8 ne compte pas quand son
shader tourne dans Chrome (banc GPU).

Seuils tenus, par zone (pas de seuil global) :

| Zone                         | Lignes | Branches | Atteint      | Raison                                                      |
| ---------------------------- | ------ | -------- | ------------ | ----------------------------------------------------------- |
| `format/`                    | 99     | 90       | 99,9 / 92,3  | octets venus de l'extérieur ; `mpegts.ts` seul : 89,1       |
| `web/engine/worklets/`       | 100    | 85       | 100 / 86–100 | gardes d'indexation imposées par `noUncheckedIndexedAccess` |
| `web/engine/taps/`           | 100    | 75       | 100 / 77–100 | `PeakBank.ts` : gardes                                      |
| `web/ui/`                    | 100    | 90       | 100 / 93–100 |                                                             |
| `web/console/PlayerAudio.ts` | 95     | 90       | 98,4 / 95,5  |                                                             |
| `web/engine/AudioEngine.ts`  | 98     | 90       | 100 / 97,1   |                                                             |

Les worklets ne sont comptés que parce que leurs tests appellent le
processeur directement : dans `node-web-audio-api` comme dans un navigateur,
leur texte s'exécute dans un autre fil, que v8 ne voit pas.

## Les fichiers de conformité MPEG

`clientMediaMp4Conformance.test.ts` fait lire à `Mp4Demuxer` les fichiers de
conformité officiels du groupe MPEG (`MPEGGroup/FileFormatConformance`, cadre
d'ISO/IEC 14496-32) et compare chaque piste à `ffprobe -show_packets`. Ces
fichiers (29 Mo, 64 fichiers) ne sont **jamais versionnés dans un dépôt public** :
licence du dépôt Clear BSD, mais licences fichier par fichier non déclarées.

- `node fixtures/mpegConformance.ts` les télécharge dans
  `fixtures/mpeg-conformance/` (ou `--out <dossier>`) : liste, commit épinglé
  (`767a5bcb9fa4`) et md5 de chaque fichier sont dans ce script ;
- ce dossier est à ignorer par git ;
- en CI : avant `vitest`, en cache sur le commit épinglé ; ffmpeg et ffprobe
  installés, sinon la comparaison paquet par paquet est sautée ;
- sans le dossier, la suite se saute en le disant, le reste passe.

## Le décodeur binaural et le rendu BS.2127

- `web/spatial/ku100.ts` est une DONNÉE calculée, livrée. Les mesures SADIE II
  dont elle vient (Zenodo 12092466, `D1.zip`, 117 Mo) ne sont pas ici : seul
  `clientMediaBinauralBench` les lit, à la main (`NF_BINAURAL_BENCH=1`), et la
  régénère (`NF_BINAURAL_WRITE=1`). Sans la variable, il se saute en le disant.
- `bs2127/reference.json` et `bs2127/decorrelate.json` : des gains et des filtres
  calculés par le renderer de référence de l'UER (`ear` 2.1.0, BSD), pas son
  code. Les scripts Python qui les refont sont restés dans le dépôt d'origine.
- `benches/bs2127/` mesure le coût du rendu (`NF_BS2127_BENCH=1`).

## Les fixtures

Nommées par ce qu'elles montrent techniquement, jamais par leur origine :
`paff/field-pictures-*` (une trame par échantillon), `paff/frame-pictures-*`
(images entières). Les données d'exemple sont `ch1` et `media.example`.
