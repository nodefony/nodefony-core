# Outils — la question, la commande, ce qu'on lit

> **Maintenance** : vérité courante, jamais un journal. Une commande d'ici a été lancée telle
> quelle ; une option qui change se corrige dans l'en-tête du script ET ici.

Trois rayons, à ne pas confondre :

| Rayon                            | Où                                                            | Pour qui                                               |
| -------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------ |
| **1. Livrés avec le skill**      | `node_modules/@nodefony/media/skills/nodefony-media/scripts/` | toute application qui a installé le module             |
| **2. Dans `tests/` du module**   | le dossier `tests/` du module, dans le dépôt du framework     | qui développe la lib elle-même                         |
| **3. Dans l'application témoin** | pas livrés                                                    | personne d'autre : nommés ici pour ne pas les chercher |

Choisir par la QUESTION :

| La question                                                                       | L'outil                                                 | Rayon |
| --------------------------------------------------------------------------------- | ------------------------------------------------------- | ----- |
| ce fichier ou ce flux va-t-il poser un problème à un navigateur ?                 | `probe.mjs`                                             | 1     |
| ce segment se décode-t-il sans plainte ?                                          | `decode-check.mjs`                                      | 1     |
| ce manifeste HLS respecte-t-il la RFC 8216 ?                                      | `hls-check.mjs`                                         | 1     |
| quel est le VRAI niveau de ce son (étalon d'un vumètre, d'un LUFS) ?              | `levels.mjs`                                            | 1     |
| un lecteur natif saccade sur des segments fMP4 : deux images à la même date ?     | `fragment-dates.mjs`                                    | 1     |
| la source RTSP coupe-t-elle la session, quand, et le dit-elle ?                   | `rtsp-probe.mjs`                                        | 1     |
| des images manquent : la page les a-t-elle montrées ?                             | `page-frames.js` (à coller)                             | 1     |
| les deux horloges d'une image divergent-elles ?                                   | `frame-clocks.js` (à coller)                            | 1     |
| où se perdent les images d'une prise MP4 ?                                        | `take-steps.js` (à coller)                              | 1     |
| que contient VRAIMENT une prise (images, son, coupes, synchro) ?                  | `takeCheck.mjs`                                         | 2     |
| Chrome entre-t-il par chaque image clé d'un enregistrement ?                      | `entryKeys.mjs`                                         | 2     |
| l'arrivée sur un direct diffusé tient-elle, d'une version de la lib à l'autre ?   | `liveEntry.mjs`                                         | 2     |
| quels octets Chrome refuse-t-il de décoder ?                                      | `chromeDecodeErrors.mjs`, puis `replayDecodeErrors.mjs` | 2     |
| le défaut est-il dans la lib, ou dans hls.js, le navigateur, le flux ?            | `hlsBare.mts`                                           | 2     |
| la `<video>` ou un `VideoDecoder` à soi : qui tient la cadence page cachée ?      | `ownDecode.mjs`                                         | 2     |
| ce direct est-il codé en trames séparées (PAFF), segment par segment ?            | `paffProbe.mts`                                         | 2     |
| une fuite de nœuds audio : à nous, ou au navigateur ?                             | `audioNodeLeak.mjs`                                     | 2     |
| le partage d'écran du navigateur seul : délai, cadence, refus, sous charge ?      | `screenShareLoad.mjs`                                   | 2     |
| de combien un appareil de sortie (AirPlay, Bluetooth, HDMI) retarde-t-il le son ? | `airplayLatency.ts`                                     | 2     |
| que coûte, que rend le mélangeur d'images dans un vrai navigateur ?               | `benches/mixer/run.mjs`                                 | 2     |
| le gain du son qui suit l'image, rendu par le moteur de Chrome ?                  | `afvChrome.mts`                                         | 2     |
| que coûte une sortie binaurale par enceintes virtuelles dans Chrome ?             | `earsChrome.mts`                                        | 2     |
| que coûte le rendu ITU-R BS.2127, une optimisation le change-t-elle ?             | `benches/bs2127/bs2127.bench.test.ts`                   | 2     |

## 1. Livrés avec le skill

Depuis la racine de l'application. Les scripts `.mjs` lancent ffprobe et ffmpeg **sans shell**
(mêmes commandes sous Windows) et rendent du **JSON** sur la sortie standard. Sans argument :
l'usage, code `2` ; `--help` : l'usage, code `0`.

| Ce qu'il faut             | Qui                                                          |
| ------------------------- | ------------------------------------------------------------ |
| ffmpeg ET ffprobe         | `probe.mjs`, `decode-check.mjs` ; ffmpeg seul : `levels.mjs` |
| Node seul (18 ou plus)    | `hls-check.mjs`, `fragment-dates.mjs`, `rtsp-probe.mjs`      |
| un navigateur, sa console | `page-frames.js`, `frame-clocks.js`, `take-steps.js`         |

ffmpeg hors du PATH : variables `NF_FFMPEG_PATH` et `NF_FFPROBE_PATH` (lues en premier ; à défaut,
`FFMPEG_PATH` et `FFPROBE_PATH`). Codes de sortie :

| Code | Sens                                                                                                 |
| ---- | ---------------------------------------------------------------------------------------------------- |
| `0`  | la mesure est faite. `probe.mjs` et `levels.mjs` rendent TOUJOURS `0` après mesure : lire `warnings` |
| `1`  | un défaut : `decode-check.mjs`, `hls-check.mjs`, `fragment-dates.mjs`, `rtsp-probe.mjs`              |
| `2`  | mauvais usage, entrée absente, outil manquant, source qui ne répond pas : pas un résultat de mesure  |

Sur un **direct**, borne toujours la lecture (`--duration`, `--frames`) : sans fin de flux, ffmpeg
ne rend jamais la main (les scripts coupent à 120 s, `--timeout`).

### `probe.mjs` — ce que la source va coûter, AVANT de la servir

```bash
node node_modules/@nodefony/media/skills/nodefony-media/scripts/probe.mjs recording.ts
node node_modules/@nodefony/media/skills/nodefony-media/scripts/probe.mjs https://media.example/live/index.m3u8 --frames 500
```

- **On lit** : `streams` (une entrée par piste : `codec`, `profile`, `lang`, `role`, `fieldOrder`),
  `startGap` (écart de départ son/image, s), `video` (comptes H.264 de l'échantillon : `pictures`,
  `idr`, `iNonIdr`, `fieldPictures`, `beforeParams`, `iInterval`), et surtout **`warnings`** : ce
  qui cassera, avec le geste.
- **Ça veut dire** : `idr: 0` et `iNonIdr > 0` : GOP ouvert, le lecteur natif d'Apple n'affiche
  rien en TS et un lecteur MSE refusera des entrées ([`video.md`](video.md)) ; `fieldPictures > 0` :
  PAFF, que Chrome ne décode pas en fMP4 ; `fieldOrder` autre que `progressive` : entrelacé, à
  désentrelacer ; `beforeParams > 0` : des images avant le premier SPS/PPS.
- **Pièges** : il lit un ÉCHANTILLON (`--frames`, 250 images, ≈ 10 s) : un défaut rare lui échappe ;
  `pictures` compte les images CODÉES (en PAFF, deux par image affichée) ; les rôles `description`
  et `original` viennent de la disposition de la piste, sinon des codes de langue d'usage local
  `qad` et `qaa` — une convention de diffuseurs, jamais garantie.

### `decode-check.mjs` — le décodeur se plaint-il ?

```bash
node node_modules/@nodefony/media/skills/nodefony-media/scripts/decode-check.mjs segment_00042.ts --strict
node node_modules/@nodefony/media/skills/nodefony-media/scripts/decode-check.mjs seg_00042.m4s --init init.mp4
node node_modules/@nodefony/media/skills/nodefony-media/scripts/decode-check.mjs https://media.example/live/index.m3u8 --duration 10
```

- **On lit**, par fichier : `ok`, `exit` (le code d'ffmpeg), `errors` (message → nombre, l'adresse
  mémoire retirée), `ignored`, `hints`.
- **Ça veut dire** : `ok: false` sur un segment tel qu'il est servi = ce qu'un navigateur refuse en
  bloc (Chrome : `PIPELINE_ERROR_DECODE` ; hls.js : `fragParsingError`). `--strict` (arrêt au
  premier défaut) est le seuil d'un segment d'ENTRÉE, le premier chargé après un déplacement.
- **Pièges** : juger un SEGMENT servi, pas une capture coupée en cours de flux — elle se plaint
  toujours à son début (images avant le premier SPS/PPS, trame audio tronquée) sans que la source
  soit fautive. Un `.m4s` seul ne se décode pas : `--init`. `--audio` et `--video` écartent les
  plaintes de l'autre piste (comptées dans `ignored`). ffmpeg est un témoin, pas la norme : il
  décode des flux qu'un navigateur refuse, et l'inverse.

### `hls-check.mjs` — le manifeste respecte-t-il la RFC 8216 ?

```bash
node node_modules/@nodefony/media/skills/nodefony-media/scripts/hls-check.mjs https://media.example/live/index.m3u8 --live 2
node node_modules/@nodefony/media/skills/nodefony-media/scripts/hls-check.mjs https://media.example/index.m3u8 --origin https://app.example
node node_modules/@nodefony/media/skills/nodefony-media/scripts/hls-check.mjs ./out/index.m3u8
```

- **On lit** : `playlists` (une par manifeste suivi : `kind`, `segments`, `variants`,
  `renditions`) et `findings` (`level`, `rule`, `where`, `message`).
- **Ça veut dire** : `level: "error"` viole un MUST de la RFC, `"warning"` un SHOULD ou une
  pratique dont un lecteur répandu dépend ; `rule` cite la section.
- **Pièges** : il ne décode rien et ne dit pas ce que les segments contiennent — un manifeste
  propre peut annoncer des segments qu'aucun navigateur ne lit (`decode-check.mjs`, `probe.mjs`).
  `--live N` relit chaque liste N fois, une durée cible d'écart : compter N × la durée cible.
  `--origin` ne vaut que pour un manifeste servi en HTTP(S).

### `levels.mjs` — l'étalon d'un vumètre

```bash
node node_modules/@nodefony/media/skills/nodefony-media/scripts/levels.mjs voice.wav
node node_modules/@nodefony/media/skills/nodefony-media/scripts/levels.mjs program.ts --start 30 --duration 20 --stream 0:a:m:language:fra
```

- **On lit** : `channels` (`peakDb`, `rmsDb` en dBFS par canal), `overall`, `loudness`
  (`integratedLufs`, `rangeLu`, `truePeakDbtp` — ITU-R BS.1770, EBU R128).
- **Ça veut dire** : c'est la valeur à laquelle comparer un relevé de la lib sur le MÊME fichier.
  Repère : un sinus pleine échelle rend 0 dBFS de crête et −3,01 dBFS efficaces (valeur efficace
  BRUTE, l'échelle de la lib — pas la convention AES17, 3,01 dB plus haut).
- **Pièges** : le silence sort en `"-inf"` (une chaîne : JSON n'a pas d'infini). Les deux mesures
  n'ont pas la même échelle de temps : comparer une crête à une crête, une intégrée à une intégrée.
  Une piste se choisit par sa langue, jamais par son index.

### `fragment-dates.mjs` — deux images à la même date

```bash
node node_modules/@nodefony/media/skills/nodefony-media/scripts/fragment-dates.mjs seg_00001.m4s seg_00002.m4s
```

- **On lit** : `96 images, 1 dates en double`, puis une ligne par date en double (instant, fichier,
  rang dans le segment). Code `1` s'il y en a. Du texte, pas du JSON.
- **Ça veut dire** : le muxeur HLS fMP4 d'ffmpeg donne à la première image d'un segment le décalage
  d'affichage de la première du flux (constaté, ffmpeg 9.0.1) ; un lecteur natif saccade dessus.
  Remède : `repairFirstDate` (`@nodefony/media/format`) ; `createHlsLiveRelay` le fait déjà.
- **Pièges** : donner TOUS les segments d'un même lancement, dans l'ordre ; `--track` (1) et
  `--timescale` (90000) sont ceux de la piste image ; il ne lit que `tfhd`, `tfdt`, `trun`
  (ISO/IEC 14496-12 §8.8) et ne décode rien.

### `rtsp-probe.mjs` — la session d'une source RTSP

```bash
node node_modules/@nodefony/media/skills/nodefony-media/scripts/rtsp-probe.mjs rtsp://source.example/stream
node node_modules/@nodefony/media/skills/nodefony-media/scripts/rtsp-probe.mjs rtsp://source.example/stream --duration 180 --keepalive 0
node node_modules/@nodefony/media/skills/nodefony-media/scripts/rtsp-probe.mjs rtsp://source.example/stream --duration 20 --dump sample.ts
```

- **On lit** : le journal daté sur la sortie d'erreur (`DESCRIBE`, `SETUP`, `PLAY`, « PLUS DE
  PAQUETS », « RTCP BYE »), puis le bilan JSON : `describe`, `media`, `setup.sessionTimeoutS` (le
  délai annoncé ; 60 s s'il ne l'est pas, RFC 2326 §12.37), `packets`, `lost`, `rtcpReports`,
  `bye`, `silences` (`atS`, `ms` — `null` : jamais repris), `keepalives.refused`, `alive`,
  `findings`.
- **Ça veut dire** : avec `--keepalive 0`, l'instant du premier silence est le délai RÉEL de la
  source — le signe de vie de l'application doit revenir plus souvent ; `describe` en `453` : le
  quota de flux de la source est atteint (une session d'avant n'a pas été fermée) ; `packets: 0` :
  UDP filtré entre la source et la machine ; `keepalives.refused` : la source n'accepte pas
  `GET_PARAMETER`, essayer `OPTIONS`.
- **Pièges** : il ouvre UNE session, qu'une source à quota compte (il la ferme toujours, Ctrl-C
  compris) ; il n'écoute que la PREMIÈRE piste annoncée, en RTP sur UDP (pas d'entrelacement TCP) ;
  `--duration` : 60 s par défaut, 3600 au plus ; `--dump` garde la charge RTP telle quelle — du
  MPEG-TS seulement si la source en envoie (RFC 2250). **Éprouvé contre un serveur RTSP local de
  test** (ouverture, silence, BYE, refus, pertes) ; **pas rejoué sur une source réelle** dans
  cette forme.

### `page-frames.js`, `frame-clocks.js`, `take-steps.js` — à COLLER dans la console du navigateur

Pas des scripts Node : ouvrir le fichier, copier son contenu, le coller dans la console des outils
de développement, page ouverte. En tête de chacun, `SELECTOR` désigne la `<video>` (la première
de la page par défaut) : à adapter.

| Script            | Quand                    | On lit                                                                                                                                 | Ça veut dire                                                                                                                  |
| ----------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `page-frames.js`  | vidéo en lecture, 90 s   | `callbacks`, `missed`, `longFrames`, `totalBlockedMs`, `worst` (le script responsable de chaque blocage)                               | `missed: 0` et des images absentes de la prise : c'est l'encodeur ou la machine, pas la page                                  |
| `frame-clocks.js` | vidéo en lecture, 20 s   | `frames`, `gapMin`, `gapMax` (`timestamp` d'un `VideoFrame` moins `mediaTime`), `jumps`, `jumpCount`                                   | un écart qui saute : les deux horloges d'une image divergent, ne pas dater par l'une ce qu'on lit par l'autre                 |
| `take-steps.js`   | AVANT de lancer la prise | toutes les 5 s : images montrées, tâches longues, envoyées au Worker et accusées, écritures, compteurs du cœur (`dropped`, `repeated`) | l'étage où le compte décroche est celui qui perd : la vidéo, la page, le passage au Worker, l'écriture, la file de l'encodeur |

Pièges : `page-frames.js` suppose 25 images/s (`FRAME_S`, à adapter) et `long-animation-frame`
(Chrome 123 ou plus) ; `take-steps.js` enveloppe le constructeur `Worker` — seul un Worker créé
APRÈS le collage est suivi, `window.stopTakeSteps()` le retire ; Safari ne donne pas toujours le
rythme d'affichage d'un flux natif (`requestVideoFrameCallback` muet, constaté).

## 2. Dans `tests/` du module — pour qui développe la lib

Depuis le dossier du module `@nodefony/media`, dans le dépôt du framework. Ces outils pilotent de **vrais
navigateurs** : fenêtre devant (recouverte, un navigateur cesse de donner les images d'une
`<video>`), machine au calme (la charge fausse tout). L'usage complet est en tête de chaque
fichier ; il fait foi. Toute variable d'environnement lue par ces outils est préfixée `NF_` ;
`NF_CHROME` désigne le Chrome à lancer quand il n'est pas trouvé seul.

| Outil                                 | Commande                                                                                                            | On lit                                                                                                                         | Options et pièges                                                                                                                                                                      |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `takeCheck.mjs`                       | `node tests/takeCheck.mjs take.mp4 --claps 47,11` ; ou l'adresse du dossier d'une prise HLS                         | images (nombre, continuité, durées), coupes, son (paquets, trous, fin contre l'image), claps (attaque du son contre mouvement) | ffmpeg et ffprobe ; ne se fie pas à ce que la page a compté : c'est son intérêt                                                                                                        |
| `entryKeys.mjs`                       | `node tests/entryKeys.mjs recording.ts`                                                                             | une ligne par image clé refusée ou sans image, puis le bilan                                                                   | ~7 clés par seconde ; `NF_RAW=1` : sans réparation, le témoin ; `NF_IMAGES=1`, `NF_TWICE=1` : sans navigateur ; `NF_NO_HW=1` : décodage logiciel ; `NF_LOG=1` : le journal du décodeur |
| `liveEntry.mjs`                       | `node tests/liveEntry.mjs <dossier de .ts> [ouvertures, 36]`                                                        | une ligne par ouverture en défaut ; refus de décodage, relances, première image, retard sur le direct                          | les mêmes instants d'un passage à l'autre : `NF_MEDIA=<autre copie de la lib>` compare deux versions ; `NF_SEEKS=1` : déplacements                                                     |
| `chromeDecodeErrors.mjs`              | `node tests/chromeDecodeErrors.mjs "<sélecteur A>" "<sélecteur B>"`, avec `NF_PAGE=<adresse>` et `NF_OUT=<dossier>` | `<dossier>/err…/index.json` et les envois au décodeur, par piste                                                               | la page porte un `<nodefony-player>` et un bouton par direct (les deux sélecteurs) ; un refus rare : compter 8 minutes ; `NF_FOR` : la durée                                           |
| `replayDecodeErrors.mjs`              | `node tests/replayDecodeErrors.mjs <dossier err…>`                                                                  | par piste vidéo, une ligne par entrée : « ok », images décodées, ou le refus et la taille de l'image en cause                  | rejoue ce que `chromeDecodeErrors.mjs` a gardé ; `NF_NO_HW=1` : décodage logiciel                                                                                                      |
| `hlsBare.mts`                         | `npx tsx tests/hlsBare.mts <adresse .m3u8> [secondes, 60]`, avec `NF_CHROME_HEADFUL=1`                              | images montrées par 5 s, erreurs de hls.js                                                                                     | le direct doit déjà être ouvert côté serveur, et le rester ; `NF_NO_HW=1` sépare le décodeur matériel du reste                                                                         |
| `ownDecode.mjs`                       | `npx tsx tests/ownDecode.mjs chrome sample.mp4 video` (ou `firefox`, ou `own`)                                      | la cadence, page visible puis cachée                                                                                           | l'extrait : `init.mp4` et les segments fMP4 d'un direct, bout à bout                                                                                                                   |
| `paffProbe.mts`                       | `npx tsx tests/paffProbe.mts <dossier du direct> <secondes>`                                                        | par segment : codé en trames ou non, par la fonction du serveur (`liveFieldCoded`)                                             | le dossier où l'encodeur écrit `init.mp4` et ses segments                                                                                                                              |
| `audioNodeLeak.mjs`                   | `node tests/audioNodeLeak.mjs`                                                                                      | le compteur de Chrome avant et après dix branchements, dans chaque ordre                                                       | page NUE, sans la lib : dit seulement si la fuite est au navigateur                                                                                                                    |
| `screenShareLoad.mjs`                 | `node tests/screenShareLoad.mjs --source "Screen 1"`                                                                | délai d'ouverture, images par seconde, refus, au calme puis sous charge                                                        | le système doit avoir autorisé Chrome à enregistrer l'écran ; la charge : des encodages ffmpeg lancés et arrêtés par l'outil                                                           |
| `airplayLatency.ts`                   | `npx tsx tests/airplayLatency.ts --target "<début du nom de l'appareil>"`, avec `NF_CHROME_AUDIO=1`                 | l'écart entre deux bips lancés au même instant, entendus au micro : le retard de l'appareil MOINS celui de la référence        | macOS (avfoundation) ; sans `--target`, il liste les sorties ; `--reference`, `--mic`, `--page`, `--bips`                                                                              |
| `afvChrome.mts`, `earsChrome.mts`     | `npx tsx tests/afvChrome.mts` ; `npx tsx tests/earsChrome.mts`                                                      | le gain du son qui suit l'image ; le coût d'une sortie binaurale — rendus par le moteur audio de Chrome                        | la charge de la machine est affichée : la lire avant le chiffre                                                                                                                        |
| `benches/bs2127/bs2127.bench.test.ts` | `npx vitest run bs2127.bench`, avec `NF_BS2127_BENCH=1`                                                             | le coût du rendu ITU-R BS.2127 (préparation, panner, étendue)                                                                  | Node (V8) : un ordre de grandeur, pas Chrome ; `NF_BS2127_DUMP=<f.json>` puis `NF_BS2127_COMPARE=<f.json>` : une optimisation ne doit rien changer                                     |

### Les bancs du mélangeur d'images : `benches/mixer/run.mjs`

```bash
node tests/benches/mixer/run.mjs mixer
node tests/benches/mixer/run.mjs mixer --safari --devant
node tests/benches/mixer/run.mjs mixer --firefox
node tests/benches/mixer/run.mjs mixer --q "worker=1&rec=1" --fois 5
```

Un VRAI navigateur affiché (le GPU de la machine, pas un rendu logiciel) ; les vidéos de test sont
générées par ffmpeg, les pages construites à chaque lancement. `run.mjs` n'offre que les bancs dont
la page est présente. `--q` : les variantes (chacune une requête) ; `--fois n` : n passages et un
bilan (verts sur total) — un banc ne se croit qu'identique d'un passage à l'autre.

| Banc                                                                                 | Ce qu'il mesure                                                                                                            |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `mixer`                                                                              | la lib de bout en bout : passage direct, AUTO, CUT, fondu au noir, volet ; cadence, écarts, compteurs ; `rec=1` : la prise |
| `composition`                                                                        | les dispositions : chaque point de chaque case relu, à l'antenne et en PRÊT ; une prise relue par ffmpeg                   |
| `transition`                                                                         | les transitions livrées et une à soi, relues aux pixels ; un GLSL refusé                                                   |
| `incrust`                                                                            | l'incrustation relue aux pixels : coins, bords, chute au plein écran ; la cadence sans et avec                             |
| `mire`                                                                               | la mire et le PLUGE relus aux pixels de la sortie                                                                          |
| `figee`                                                                              | l'antenne figée sans défaut : un flux daté sur une autre horloge que son rappel d'image                                    |
| `cachee`                                                                             | le mélangeur page cachée : tics, sorties, coût du dessin                                                                   |
| `horloge`                                                                            | la dérive carte son / système, les tics d'un mélangeur, page visible puis cachée                                           |
| `inserts`                                                                            | un AudioWorklet en insert : posé, contourné, déplacé, retiré, en panne ; la plus grande marche entre deux échantillons     |
| `worklet`                                                                            | les appels à `process` d'un AudioWorkletNode branché, débranché, arrêté                                                    |
| `envoi`                                                                              | d'où vient le coût d'un dessin : chaque voie d'envoi d'une image à la carte graphique                                      |
| `sortie`, `relecture`, `copie`, `compose`, `encodeur`, `canal`, `vumetres`, `webkit` | les mesures qui ont fait les choix d'architecture du compositeur (ADR média, D16)                                          |

Avant de croire un chiffre : [`mesures.md`](mesures.md) — la machine au calme, la fenêtre devant,
les deux moteurs, et un chiffre de banc isolé se confirme dans l'application réelle.

## 3. Restés dans l'application témoin — pas livrés

Cités dans l'historique des mesures ; **ne les cherche pas** dans le module ni dans une application.

| Outil                                              | Ce qu'il faisait                                                    | À la place                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `livePlayer.mjs`                                   | le lecteur du direct de l'application, dans trois navigateurs       | `hlsBare.mts` et `liveEntry.mjs` (rayon 2)                                |
| `tvImage.mjs`                                      | l'image d'un direct donnée au mélangeur, page visible puis cachée   | `ownDecode.mjs` (rayon 2)                                                 |
| `consoleTake.mjs`, `consoleTakeSafari.mjs`         | une vraie prise de la console de l'application, découpée par étape  | `take-steps.js` (rayon 1), puis `takeCheck.mjs` (rayon 2)                 |
| `consoleSourcesUi.mjs`, `consoleSourcesSafari.mjs` | brancher, changer, retirer chaque type de source par de vrais clics | les suites de tests des sources, dans `tests/` du module                  |
| `consoleFirefox.mjs`, `consoleShot.ts`             | où les images se perdent dans Firefox ; des captures de l'écran     | `benches/mixer/run.mjs mixer --firefox`                                   |
| les bancs `calee`, `decompte`, `synchro`           | l'horloge, le décompte et l'amorce de la console, à l'image près    | leur méthode est dans [`mesures.md`](mesures.md) ; le code est applicatif |
| `mediaSize.mjs`                                    | le poids de chaque entrée                                           | `npm run size:check` du dépôt du framework                                |
