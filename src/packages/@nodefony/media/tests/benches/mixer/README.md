# Bancs du mélangeur d'images (ADR D16)

Les mesures qui ont fait les choix du compositeur (`@nodefony/media/web/mixer`), rejouables d'une
commande, dans un **vrai navigateur affiché** (le GPU de la machine) :

```sh
node frontend/src/tests/benches/mixer/run.mjs <banc>            # Chrome
node frontend/src/tests/benches/mixer/run.mjs <banc> --safari   # Safari (safaridriver)
node frontend/src/tests/benches/mixer/run.mjs <banc> --safari --front  # et sa fenêtre tenue devant
node frontend/src/tests/benches/mixer/run.mjs <banc> --firefox  # Firefox (WebDriver BiDi)
node frontend/src/tests/benches/mixer/run.mjs mixer --q "worker=1&rec=1"
node frontend/src/tests/benches/mixer/run.mjs countdown --times 5  # 5 passages, bilan verts / total
```

Les résultats, et ce qu'on en a tiré : ADR `client/media/adr/0034-media-contrat.md`, D16, « Le
compositeur, étape 2 ». La méthode : skill, `references/mesures.md`, « Mesurer le mélangeur
d'images ».

| Banc          | Ce qu'il mesure                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Ce qu'il a décidé                                                                                                                                                                                                                                 |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mixer`       | La lib de bout en bout : A seul (passage direct), AUTO vers B, CUT sur un canvas, fondu au noir, volet ; cadence, écarts, une image lue par phase, compteurs du mélangeur ; la prise avec `rec=1`. Variantes : `worker=0`, `capworker=0`, `nodisplay`, `nosub`                                                                                                                                                                                                                                                                                                                          | Le passage direct, le canal direct                                                                                                                                                                                                                |
| `output`      | `new VideoFrame(canvas)` contre `createImageBitmap`, sur un canvas WebGL 1080p dans un Worker                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | La sortie tirée du canvas (Chrome 0,1 ms ; Safari relit : 9 à 13 ms)                                                                                                                                                                              |
| `readback`    | La scène réelle, puis trois façons d'en tirer l'image : `new VideoFrame(canvas)`, `readPixels`, relecture asynchrone par tampons de pixels (anneau de 3, `fenceSync`)                                                                                                                                                                                                                                                                                                                                                                                                                   | Relecture asynchrone écartée (retirée de la lib en e7ffb48)                                                                                                                                                                                       |
| `copy`        | `copyTo` de deux images 1080p, un fondu naïf en JS, l'image refaite — un encodeur tournant à côté                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | WebAssembly écarté pour le mélange                                                                                                                                                                                                                |
| `compose`     | Où dessiner : WebGL 2 dans un Worker (`mode=worker`), canvas 2D dans un Worker (`worker2d`), WebGL 2 dans la page (`main`) ; `emit=1` tire la sortie                                                                                                                                                                                                                                                                                                                                                                                                                                    | Le rendu WebGL dans un Worker                                                                                                                                                                                                                     |
| `clock`       | ADR D18, dans Chrome tel qu'il est (onglet ouvert devant à mi-parcours, sauf `nohide`) : dérive carte son / système (Theil-Sen par segment, sauts jugés sur le bruit, résidus), `playbackStats` (coupures), époque page / Worker, tics d'un mélangeur (Worker et page), sortie calée de l'étape 4 sur le mélangeur de la lib (deux sources 1080p). `--q "s=1800"` ; `hint=playback\|interactive` (défaut playback, celui de la console) ; `tone=-50\|-140\|off\|carrier` (dBFS, défaut −50 ; off = muet ; carrier = la porteuse de la lib)                                              | Dérive Mac +18 ppm ; les sauts venaient du SILENCE (Chrome suspend la sortie) : porteuse à −140 dBFS ; page qui joue du son non bridée                                                                                                            |
| `encoder`     | Débit d'un encodeur H.264 1080p selon la source : `src=gl`, `2d`, `cpu`, `video`, `relay` (un Worker fait, la PAGE relaie) ; `cap=1` enveloppe comme l'enregistreur                                                                                                                                                                                                                                                                                                                                                                                                                     | Le canal direct entre Workers (la page hors du chemin)                                                                                                                                                                                            |
| `channel`     | Des images 1080p d'un Worker à l'autre, par `MessagePort` (`via=port`) ou par la page (`via=self`), telles quelles, `clone()`, ré-enveloppées (`reframe`), ou en tampon (`buffer`)                                                                                                                                                                                                                                                                                                                                                                                                      | Le canal direct (`IFrameFeed.pipe`)                                                                                                                                                                                                               |
| `meters`      | 17 vumètres en canvas 2D, en un canvas WebGL, en calques CSS ; coût par fil (trace Chrome, `ps` pour Safari)                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | ⚠ Les calques CSS gagnaient ICI et ont perdu dans la console : canvas 2D gardés                                                                                                                                                                   |
| `webkit`      | WebKit #335907 : `ts=once`, `same`, `clone` passent ; `ts=diff` tue la page de Safari 27.2                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `clone()` dans le passage direct — rejouer `--safari` pour savoir s'il est corrigé                                                                                                                                                                |
| `subblack`    | Un encodeur H.264 garde-t-il le sous-noir (Y 12) d'un PLUGE, matériel puis logiciel, après une image RGB ? Le flux est relu par ffmpeg                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Matériel sur Mac Intel : écrêté à 16 après une image RGB (crbug 598655800)                                                                                                                                                                        |
| `subblackfix` | Le contournement : un encodeur NEUF au passage RGB → YUV ; `?s=R\|I&a=prefer-hardware` pour un seul scénario                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `renew` dans `web/capture/encoder.ts`                                                                                                                                                                                                             |
| `cued`        | ADR D18 étape 3c : SORTIE CALÉE et LANCER de la console (`consoleFileGestures.ts`) sur le mélangeur, la régie et la source conteneur ; chaque image de sortie relue (numéro d'image en 20 pavés). Phases 0 et ½ case. Critère F15 : `fired`, retard < 1 case, dernière image vue, aucune case de la cible seule avant la fin ; LANCER : image 0 à la case de la coupe, aucune image tenue                                                                                                                                                                                               | À trancher (2026-12-20) : la dernière image manque une fois sur deux, une image tenue et une sautée par lecture                                                                                                                                   |
| `countdown`   | ADR D19 étape 5, mode Direct : le décompte de la console (`consoleCountdown.ts`) sur le mélangeur, la régie et la source conteneur ; chaque image de sortie relue (`reads.ts`). Cas (`case=`) : `file` (10 s), `tc` (un instant donné), `canvas`, `notready` (rien n'est armé, rien ne part), `late` (prête à 1,5 s du 0), `lost` (figée avant le 0 : désarmée), `manual` (un CUT à la main : débordé puis réarmé). Critère strict : rien d'autre que l'antenne de départ avant le 0, la cible sur la case du 0, un fichier image 0 puis 25 cases de suite                              | 2026-12-21, Chrome 159 et Safari 27.2, 35 sur 35 chacun : voir l'ADR D19, amendement du 2026-12-21                                                                                                                                                |
| `sync`        | ADR D19 étape 5, mode Amorce : une prise MP4 de l'amorce entière (`countdownSource`, `blip`, le décompte et la tranche de la console), relue par ffmpeg (`sync.check.mjs`) — la date de l'image du flash contre le début du blip, deux estimateurs. Verdict : UER R 37, un étage (−5 / +15 ms) ; un flash d'une case, le noir après, le silence hors du blip, sa crête à −18 dBFS. Cas : `worker=1`, `worker=0`, `cancel=5` (ni flash ni blip), `ready=0` (le 0 tombe quand même)                                                                                                       | 2026-12-21, Chrome 159 : 20 sur 20. À trancher, Safari 27.2 : le son de 0,3 à 22,7 ms après le flash, et la page qui tombe avec `worker=0` — voir l'ADR D19, amendement du 2026-12-21                                                             |
| `frozen`      | L'antenne figée sans défaut (constaté le 2026-12-22 sous Safari) : un flux en direct daté par le navigateur sur une autre horloge que son rappel d'image (une boucle WebRTC locale, sans caméra), pris à l'antenne puis quitté par AUTO ; la source d'en face rechargée sur la même `<video>` ; retour. Cas : `case=stream` (`fromTrack`), `case=video` (`fromVideo` d'une `<video>` qui montre la piste), `case=canvas` (un flux sans dates), `worker=0`. Critère sans durée : au moins 10 sorties par fenêtre de 2 s (figée : 0), la bonne image, aucun défaut                        | 2026-12-22, Chrome 159 : les quatre cas suivent ; Safari 27.2 : le même scénario joué à la main (`osascript`), `--safari` à rejouer — voir l'ADR D16, amendement du 2026-12-22                                                                    |
| `transition`  | Les trois transitions livrées et une à soi (un cercle) relues aux pixels de la sortie, un GLSL refusé, un nom pris ; Worker, page, WebGL 1 ; la cadence d'un AUTO entre deux vidéos 1080p, le fondu livré puis la sienne, un GLSL refusé pendant chacun                                                                                                                                                                                                                                                                                                                                 | Un programme par transition (2026-12-30, Chrome 159 : 3 verts sur 3 ; Safari 27.2 : 6 sur 6, 22 à 25 i/s, la sienne au niveau de la livrée)                                                                                                       |
| `inserts`     | Un AudioWorklet posé en insert, contourné, déplacé, retiré, basculé toutes les 35 ms, sur le master, puis en panne ; la plus grande marche entre deux échantillons, la somme des deux gains d'un croisement, la durée du trou d'une panne, les traitements encore appelés une fois retirés                                                                                                                                                                                                                                                                                              | Firefox reçoit parfois l'ordre 5,3 ms après l'heure lue : les rampes partent 20 ms plus tard (2026-12-30, Chrome 159 et Firefox 162 verts) ; les deux gains partent ensemble, 20 ms plus tard : leur somme allait de 0,91 à 1,08 (Chrome, Safari) |
| `worklet`     | Les appels à `process` d'un AudioWorkletNode branché, débranché, rebranché, puis arrêté, selon qu'il rend `true` ou `false` sans entrée                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Débrancher n'arrête rien ; un `false` est définitif dans Chrome et Safari, pas dans Firefox (2026-12-31) : le contrat de `IInsert.close`                                                                                                          |
| `composition` | Les dispositions (`layoutLayers`, `compose`) : chaque point de chaque case relu, à l'antenne et en PRÊT ; le passage de l'une à l'autre par CUT, fondu et volet (écart entre images, image la plus sombre) ; une prise MP4 relue par ffmpeg (`composition.check.mjs`) ; le coût d'un dessin à 1, 2 et 4 sources. `worker=0` : dans la page ; `take=1` : la prise seule ; `films=1` : de vraies vidéos (à prendre pour Safari, où un canvas filmé coûte dix fois plus) ; `sanslecteur=1` : la page ne lit pas la sortie                                                                  |
| `inset`       | L'incrustation relue aux pixels de la sortie : les quatre coins, ses bords, sous le noir, sa chute au plein écran ; la cadence sans et avec elle. Des aplats, pas la mire (elle contient toutes les couleurs)                                                                                                                                                                                                                                                                                                                                                                           | Un second dessin avec le même programme (2026-12-30)                                                                                                                                                                                              |
| `hidden`      | Le mélangeur page cachée (Safari : la fenêtre réduite par le lanceur), la page jouant du son : tics, sorties, coût du dessin et de la relecture, visible puis cachée. Variantes : `worker=0`, `sound=0`                                                                                                                                                                                                                                                                                                                                                                                 | Rien à changer : dans le Worker la cadence tient ; sur place, une sortie par seconde (2026-12-30)                                                                                                                                                 |
| `upload`      | D'où vient le coût d'un dessin à deux images 1080p : chaque voie d'envoi d'une image à la carte graphique (`texImage2D` d'une `VideoFrame`, la même ré-enveloppée à la taille de ses points, `texSubImage2D`, `ImageBitmap` entier ou réduit, `copyTo` en plans ou en RGBA, la `<video>` dans la page), étape par étape : préparation, appel WebGL, dessin, `gl.finish` (`finish=1`), image de sortie, copie dans la page ; et chaque voie comparée aux pixels, image entière. `init=1` : l'image prise avec sa taille affichée, comme la lib ; `onarrival=1` : envoyée dès son arrivée | Une image à pixels non carrés part au GPU à la taille de ses points (2026-12-30)                                                                                                                                                                  |

## Avant de croire un chiffre

- **La machine au calme.** `run.mjs` affiche la charge d'abord. Une pile Docker, une suite de
  tests ou un autre navigateur qui anime (un onglet ouvert ailleurs partage le GPU) faussent tout.
- **Un chiffre d'ici se confirme dans la console** : `consoleTake.mjs --no-debugbar --trace 4`
  (le coût par fil de la page réelle). La leçon des vumètres : le banc isolé a menti.
- **Chrome** est lancé en fenêtre, avec un profil jetable, sans mise en veille des vidéos ni des
  minuteurs en arrière-plan.
- **Firefox** : sa fenêtre doit rester visible. Recouverte, il ne donne plus aucune image des
  vidéos (`videos[].shown` à 0) : le passage ne dit alors rien du mélangeur.
- **Une cadence se mesure sur de vraies vidéos** : un canvas repeint par un minuteur de la page
  ne tient pas 25 images/s, sans que le mélangeur y soit pour rien.
- **Safari** : sa fenêtre doit rester visible, elle aussi — recouverte en entier, la page est
  cachée et ses vidéos muettes s'arrêtent. La fenêtre s'ouvre devant, mais l'application où l'on
  travaille repasse devant en quelques secondes (mesuré : 7 s, puis 1,6 s). `--front` la remet
  devant à chaque fois (`open -a Safari`, toutes les 500 ms au besoin) et rend la place à la fin ;
  un passage où la page a été cachée un instant le dit (`pageHidden`).
- **Le lanceur ne bloque plus sur Safari** : chaque appel à `safaridriver` a un délai (20 s ; 5 s
  pour rendre la session) ; un appel sans réponse rend la variante rouge, et la suivante part
  d'un pilote neuf. Interrompu (`kill`, Ctrl-C), il arrête le pilote et sort (code 130, vérifié).
  Le délai lui-même n'a pas été éprouvé sur un pilote réellement bloqué.
- **Safari** : une fois, `safaridriver --enable`, puis « Autoriser l'automatisation à distance »
  (menu Développement). Safari exige un clic pour lire une vidéo : `run.mjs` clique le bouton
  `go` de la page.

## Constaté en les rangeant (2026-12-13, Mac Intel, Chrome 158, Safari 27.2)

- **Safari, une session par variante** : enchaînées dans la même fenêtre, la 2ᵉ variante qui lit
  des vidéos cale (la page quittée reste en cache, ses décodeurs avec). `run.mjs` rouvre donc
  Safari pour chacune. **C**
- **Safari ignore le rapport des pixels** dans `new VideoFrame(video)` : `b.mp4` (1440 × 1080,
  pixels 4:3) donne une image AFFICHÉE en 1440 × 1080, Chrome en 1920 × 1080 (banc `compose`,
  `sizes`). Le passage direct ne s'y déclenche donc pas sur `b.mp4` : l'image est dessinée. **C**
- **`mixer` avec prise, machine chargée** (charge 6 sur 12 cœurs, un autre navigateur ouvert) :
  Safari 5 images sautées sur 250, Chrome aucune. Les chiffres de l'ADR (0 sautée) ont été pris
  machine calme : rejouer au calme avant de conclure. **C**

**Les calques** (même jour) : le banc relit aussi une grille, un calque à moitié transparent et une
image recadrée. Pixels justes : Chrome 159 (Worker et page), Firefox 162 (Worker : 25 i/s sans,
24,8 avec). Safari 27.2 (2026-12-31, Worker et page) : pixels justes aussi, 23,5 à 25 i/s avec ; le
banc y a trouvé le fondu au noir gelé (skill, `references/pieges.md`, « Safari affame les
minuteurs »), corrigé dans `core.ts` : 8 verts sur 8.

## L'incrustation (2026-12-30, Mac Intel, deux vidéos 1080p, un passage sauf mention)

| Navigateur                | Sans            | Avec            | Un dessin avec |
| ------------------------- | --------------- | --------------- | -------------- |
| Chrome 159                | 24,0 à 24,7 i/s | 23,3 à 24,2 i/s | 0,5 ms         |
| Safari 27.2 (4 variantes) | 25 i/s          | 24,5 à 25 i/s   | 1 ms           |
| Firefox 162 (avant)       | 19,5 à 24,5 i/s | 15 i/s          | 27 ms          |

Les pixels sont justes dans les trois.

**Le passage de Safari à 0 image/s : la page était cachée** (rejoué le 2026-12-30, 6 passages
sur 6, les deux variantes). Une autre application repassée devant couvrait la fenêtre de Safari :
`document.visibilityState` passe à `hidden`, Safari met les deux `<video>` muettes en pause
(`paused` vrai, `currentTime` arrêté entre 0,8 et 3,6 s, `shown` 0), le mélangeur n'en reçoit
plus (`received` 0) et les dit figées, cause `hidden`. Ni la lib ni la cadence : le banc. Il le dit
(`pageHidden`), et le bilan marque le passage « non concluant ». Ce que le résultat porte pour
trancher :

- `videos[].shown` contre `received` : montrées sans être reçues, c'est la lib ; ni l'un ni
  l'autre, c'est la vidéo (ou la page cachée) ;
- `faults` : chaque défaut dit par le mélangeur, avec sa cause ;
- `images` : les `VideoFrame` ouvertes, dans la page et DANS le Worker du mélangeur (`count.ts`,
  `count.worker.ts` : le Worker de la lib chargé tel quel, un compte à côté — rien dans la lib),
  pendant l'incrustation, puis toutes les sources retirées (0 attendu, sinon rouge).

**Safari 27.2 fenêtre visible** (`--safari --front --times 5`, 2026-12-30, machine chargée — 4 à
8 sur 12 cœurs) : 10 verts sur 10, pixels justes ; `worker=1` 24,7 à 25 i/s sans, 23,7 à 25 avec ;
`worker=0` 21,5 à 25 sans (21,5 et 22,3 : deux passages, dont un où la page a été cachée un
instant), 24,8 avec ; un dessin 1 ms. Images ouvertes pendant l'incrustation : 1 à 2 dans le
Worker (`worker=1`), 1 dans la page (`worker=0`) ; sources retirées : 0 partout, les 10 fois.
Chrome 159 : 0 à 1 pendant, 0 à la fin.

**Firefox, la cause** (banc `upload`, même jour). Ce n'était pas l'envoi d'une image en général :
c'était l'envoi de la SECONDE vidéo du banc, à pixels non carrés (1440 × 1080 affichée en 1920).

| Firefox 162, par image 1080p                                       | Coût                |
| ------------------------------------------------------------------ | ------------------- |
| `texImage2D` d'une `VideoFrame` à pixels carrés                    | 0,1 ms              |
| `texImage2D` d'une `VideoFrame` à taille affichée ≠ ses points     | 25 à 27 ms          |
| la même, ré-enveloppée à la taille de ses points (`path square`)   | 0,1 ms              |
| les deux envois et le dessin, attendus (`gl.finish`)               | 5 ms (3 sans envoi) |
| `new VideoFrame(canvas)`, la sortie — sans aucun envoi             | 26 à 28 ms          |
| `createImageBitmap(frame)` puis `texImage2D`                       | 16 + 17 ms          |
| `copyTo` en RGBA puis `texImage2D` d'un tampon                     | 63 + 10 ms          |
| `copyTo` en plans : sans objet, l'image d'une `<video>` est `BGRX` | —                   |

Le remède est dans la lib (`gl.ts`, `upload`) : une image dont la taille affichée n'est pas celle
de ses points part au GPU sous une enveloppe à la taille de ses points, fermée aussitôt ; le
dessin l'étire, comme avant. Après, même machine :

| Firefox 162                         | Avant          | Après              |
| ----------------------------------- | -------------- | ------------------ |
| `inset`, avec, dans le Worker       | 15,7 i/s       | 24,8 i/s (2 sur 2) |
| un dessin (envois compris)          | 24 à 26 ms     | 0 ms (à la ms)     |
| `mixer`, AUTO de `a` vers `b`       | 11 i/s (74 ms) | 25 i/s (40 ms)     |
| images refusées par la page (prise) | 13             | 0                  |

Aux pixels, image entière, la voie `square` contre la voie d'avant : Chrome 159 et Safari 27.2,
aucun écart (0 sur les deux images) ; Firefox 162, aucun sur l'image à pixels carrés, et sur
l'autre 8 au pire, 0,25 en moyenne, 0,47 % des valeurs à plus de 2 — les contours, étirés par le
GPU au lieu du processeur ; les aplats sont identiques.

**Ce qui reste à Firefox** : la sortie. Tirer l'image du canvas y coûte 26 à 28 ms par image
1080p, quoi qu'on dessine — `readPixels` 25 ms, `createImageBitmap` 29 ms (bancs `readback`,
`output`) ; un contexte avec `alpha`, `preserveDrawingBuffer` ou `transferToImageBitmap` n'y
changent rien (mesurés machine chargée : aucun sous 26 ms). Cela tient dans les 40 ms d'une image
dans le Worker ; dans la page (`worker=0`), qui prend aussi les images des vidéos, un passage sur
deux reste sous 25 (19,8 et 25,0 i/s).

**Rejoué après la fusion** (un lancement par passage, Worker) : au calme (charge 3), 25 i/s sans et
24,7 avec, vert. Quatre autres passages sous une charge de 42 à 61 : 2 verts, 2 rouges, non
concluants — les vidéos elles-mêmes n'y montrent parfois que 21,6 images/s.

**Deux pièges du banc lui-même** : `inset --safari` dépassait son délai de 75 s sans rien dire —
c'était le mélangeur (le fondu au noir gelé, ci-dessus). Un délai dépassé dit maintenant l'étape où
la page en était (`step`), et un noir sans fin rend l'état du mélangeur (`endlessBlack`) ; une série
`--times` dans Firefox finit recouverte par une autre fenêtre (`shown` à 0 dès le deuxième
passage) : un lancement par passage.

## La page cachée (`hidden`, 2026-12-30, Safari 27.2, la page joue du son)

Un AUTO long entre deux images fixes : chaque case est dessinée par l'horloge du mélangeur.
La fenêtre est réduite par le lanceur à mi-parcours. Un passage par variante.

| Variante                     | Visible                         | Cachée                          |
| ---------------------------- | ------------------------------- | ------------------------------- |
| `worker=1` (le cas courant)  | 24,4 sorties/s, relecture 11 ms | 25 sorties/s, relecture 13 ms   |
| `worker=0` (rendu sur place) | 25 sorties/s, relecture 11 ms   | **1 sortie/s**, relecture 11 ms |

Dans le Worker, la page cachée ne change rien à la cadence. Sur place, le minuteur de la page
est bridé à 1 s (même avec du son) : une sortie par seconde, quel que soit le coût du dessin. Le
dessin à 15 à 18 ms relevé page cachée au banc `inset` ne s'est pas retrouvé ici (dessin sous
0,5 ms, visible comme cachée) : il comptait l'envoi des images au GPU ; non isolé, et sans
conséquence mesurée — dans le Worker la cadence tient, sur place c'est le minuteur qui la fixe.

## Comment c'est fait

- **Les vidéos** sont générées par ffmpeg (mire `testsrc2`, 20 s, 25 i/s) dans
  `<tmpdir>/nodefony-mixer-bench/` : `a.mp4` en 1920 × 1080, `b.mp4` en 1440 × 1080 affichée en
  1920 (pixels 4:3 — le passage direct regarde la taille AFFICHÉE). Aucun média dans le dépôt.
- **Les pages** : une seule entrée, `index.html?bench=<nom>`, qui charge `<nom>.page.js` (ou
  `.ts`), construite par Vite à chaque lancement (`mixer.page.ts` importe la lib telle qu'elle est
  dans le dépôt). `page.ts` porte le socle : `R` (lu par `run.mjs`), le départ, les vidéos.
- **Le serveur** sert les pages et `/media/` avec les requêtes `Range` (Safari les exige pour une
  `<video>`).
