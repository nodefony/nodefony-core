# Bancs du mélangeur d'images (ADR D16)

Les mesures qui ont fait les choix du compositeur (`nodefony/media/web/mixer`), rejouables d'une
commande, dans un **vrai navigateur affiché** (le GPU de la machine) :

```sh
node frontend/src/tests/benches/mixer/run.mjs <banc>            # Chrome
node frontend/src/tests/benches/mixer/run.mjs <banc> --safari   # Safari (safaridriver)
node frontend/src/tests/benches/mixer/run.mjs <banc> --safari --devant  # et sa fenêtre tenue devant
node frontend/src/tests/benches/mixer/run.mjs <banc> --firefox  # Firefox (WebDriver BiDi)
node frontend/src/tests/benches/mixer/run.mjs mixer --q "worker=1&rec=1"
node frontend/src/tests/benches/mixer/run.mjs decompte --fois 5  # 5 passages, bilan verts / total
```

Les résultats, et ce qu'on en a tiré : ADR `client/media/adr/0034-media-contrat.md`, D16, « Le
compositeur, étape 2 ». La méthode : skill, `references/mesures.md`, « Mesurer le mélangeur
d'images ».

| Banc        | Ce qu'il mesure                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Ce qu'il a décidé                                                                                                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mixer`     | La lib de bout en bout : A seul (passage direct), AUTO vers B, CUT sur un canvas, fondu au noir, volet ; cadence, écarts, une image lue par phase, compteurs du mélangeur ; la prise avec `rec=1`. Variantes : `worker=0`, `capworker=0`, `nodisplay`, `nosub`                                                                                                                                                                                                                                                                                              | Le passage direct, le canal direct                                                                                                                                                    |
| `sortie`    | `new VideoFrame(canvas)` contre `createImageBitmap`, sur un canvas WebGL 1080p dans un Worker                                                                                                                                                                                                                                                                                                                                                                                                                                                               | La sortie tirée du canvas (Chrome 0,1 ms ; Safari relit : 9 à 13 ms)                                                                                                                  |
| `relecture` | La scène réelle, puis trois façons d'en tirer l'image : `new VideoFrame(canvas)`, `readPixels`, relecture asynchrone par tampons de pixels (anneau de 3, `fenceSync`)                                                                                                                                                                                                                                                                                                                                                                                       | Relecture asynchrone écartée (retirée de la lib en e7ffb48)                                                                                                                           |
| `copie`     | `copyTo` de deux images 1080p, un fondu naïf en JS, l'image refaite — un encodeur tournant à côté                                                                                                                                                                                                                                                                                                                                                                                                                                                           | WebAssembly écarté pour le mélange                                                                                                                                                    |
| `compose`   | Où dessiner : WebGL 2 dans un Worker (`mode=worker`), canvas 2D dans un Worker (`worker2d`), WebGL 2 dans la page (`main`) ; `emit=1` tire la sortie                                                                                                                                                                                                                                                                                                                                                                                                        | Le rendu WebGL dans un Worker                                                                                                                                                         |
| `horloge`   | ADR D18, dans Chrome tel qu'il est (onglet ouvert devant à mi-parcours, sauf `nohide`) : dérive carte son / système (Theil-Sen par segment, sauts jugés sur le bruit, résidus), `playbackStats` (coupures), époque page / Worker, tics d'un mélangeur (Worker et page), sortie calée de l'étape 4 sur le mélangeur de la lib (deux sources 1080p). `--q "s=1800"` ; `hint=playback\|interactive` (défaut playback, celui de la console) ; `tone=-50\|-140\|off\|carrier` (dBFS, défaut −50 ; off = muet ; carrier = la porteuse de la lib)                  | Dérive Mac +18 ppm ; les sauts venaient du SILENCE (Chrome suspend la sortie) : porteuse à −140 dBFS ; page qui joue du son non bridée                                                |
| `encodeur`  | Débit d'un encodeur H.264 1080p selon la source : `src=gl`, `2d`, `cpu`, `video`, `relay` (un Worker fait, la PAGE relaie) ; `cap=1` enveloppe comme l'enregistreur                                                                                                                                                                                                                                                                                                                                                                                         | Le canal direct entre Workers (la page hors du chemin)                                                                                                                                |
| `canal`     | Des images 1080p d'un Worker à l'autre, par `MessagePort` (`via=port`) ou par la page (`via=self`), telles quelles, `clone()`, ré-enveloppées (`reframe`), ou en tampon (`buffer`)                                                                                                                                                                                                                                                                                                                                                                          | Le canal direct (`IFrameFeed.pipe`)                                                                                                                                                   |
| `vumetres`  | 17 vumètres en canvas 2D, en un canvas WebGL, en calques CSS ; coût par fil (trace Chrome, `ps` pour Safari)                                                                                                                                                                                                                                                                                                                                                                                                                                                | ⚠ Les calques CSS gagnaient ICI et ont perdu dans la console : canvas 2D gardés                                                                                                       |
| `webkit`    | WebKit #335907 : `ts=once`, `same`, `clone` passent ; `ts=diff` tue la page de Safari 27.2                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `clone()` dans le passage direct — rejouer `--safari` pour savoir s'il est corrigé                                                                                                    |
| `calee`     | ADR D18 étape 3c : SORTIE CALÉE et LANCER de la console (`consoleFileGestures.ts`) sur le mélangeur, la régie et la source conteneur ; chaque image de sortie relue (numéro d'image en 20 pavés). Phases 0 et ½ case. Critère F15 : `fired`, retard < 1 case, dernière image vue, aucune case de la cible seule avant la fin ; LANCER : image 0 à la case de la coupe, aucune image tenue                                                                                                                                                                   | À trancher (2026-12-20) : la dernière image manque une fois sur deux, une image tenue et une sautée par lecture                                                                       |
| `decompte`  | ADR D19 étape 5, mode Direct : le décompte de la console (`consoleCountdown.ts`) sur le mélangeur, la régie et la source conteneur ; chaque image de sortie relue (`reads.ts`). Cas : `fichier` (10 s), `tc` (un instant donné), `canvas`, `paspret` (rien n'est armé, rien ne part), `tard` (prête à 1,5 s du 0), `perdu` (figée avant le 0 : désarmée), `main` (un CUT à la main : débordé puis réarmé). Critère strict : rien d'autre que l'antenne de départ avant le 0, la cible sur la case du 0, un fichier image 0 puis 25 cases de suite           | 2026-12-21, Chrome 159 et Safari 27.2, 35 sur 35 chacun : voir l'ADR D19, amendement du 2026-12-21                                                                                    |
| `synchro`   | ADR D19 étape 5, mode Amorce : une prise MP4 de l'amorce entière (`countdownSource`, `blip`, le décompte et la tranche de la console), relue par ffmpeg (`synchro.check.mjs`) — la date de l'image du flash contre le début du blip, deux estimateurs. Verdict : UER R 37, un étage (−5 / +15 ms) ; un flash d'une case, le noir après, le silence hors du blip, sa crête à −18 dBFS. Cas : `worker=1`, `worker=0`, `annule=5` (ni flash ni blip), `pret=0` (le 0 tombe quand même)                                                                         | 2026-12-21, Chrome 159 : 20 sur 20. À trancher, Safari 27.2 : le son de 0,3 à 22,7 ms après le flash, et la page qui tombe avec `worker=0` — voir l'ADR D19, amendement du 2026-12-21 |
| `figee`     | L'antenne figée sans défaut (constaté le 2026-12-22 sous Safari) : un flux en direct daté par le navigateur sur une autre horloge que son rappel d'image (une boucle WebRTC locale, sans caméra), pris à l'antenne puis quitté par AUTO ; la source d'en face rechargée sur la même `<video>` ; retour. Cas : `cas=flux` (`fromTrack`), `cas=video` (`fromVideo` d'une `<video>` qui montre la piste), `cas=canvas` (un flux sans dates), `worker=0`. Critère sans durée : au moins 10 sorties par fenêtre de 2 s (figée : 0), la bonne image, aucun défaut | 2026-12-22, Chrome 159 : les quatre cas suivent ; Safari 27.2 : le même scénario joué à la main (`osascript`), `--safari` à rejouer — voir l'ADR D16, amendement du 2026-12-22        |
| `incrust`   | L'incrustation relue aux pixels de la sortie : les quatre coins, ses bords, sous le noir, sa chute au plein écran ; la cadence sans et avec elle. Des aplats, pas la mire (elle contient toutes les couleurs)                                                                                                                                                                                                                                                                                                                                               | Un second dessin avec le même programme (2026-12-30)                                                                                                                                  |
| `cachee`    | Le mélangeur page cachée (Safari : la fenêtre réduite par le lanceur), la page jouant du son : tics, sorties, coût du dessin et de la relecture, visible puis cachée. Variantes : `worker=0`, `son=0`                                                                                                                                                                                                                                                                                                                                                       | Rien à changer : dans le Worker la cadence tient ; sur place, une sortie par seconde (2026-12-30)                                                                                     |

## Avant de croire un chiffre

- **La machine au calme.** `run.mjs` affiche la charge d'abord. Une pile Docker, une suite de
  tests ou un autre navigateur qui anime (un onglet ouvert ailleurs partage le GPU) faussent tout.
- **Un chiffre d'ici se confirme dans la console** : `consoleTake.mjs --no-debugbar --trace 4`
  (le coût par fil de la page réelle). La leçon des vumètres : le banc isolé a menti.
- **Chrome** est lancé en fenêtre, avec un profil jetable, sans mise en veille des vidéos ni des
  minuteurs en arrière-plan.
- **Firefox** : sa fenêtre doit rester visible. Recouverte, il ne donne plus aucune image des
  vidéos (`videos[].montrees` à 0) : le passage ne dit alors rien du mélangeur.
- **Une cadence se mesure sur de vraies vidéos** : un canvas repeint par un minuteur de la page
  ne tient pas 25 images/s, sans que le mélangeur y soit pour rien.
- **Safari** : sa fenêtre doit rester visible, elle aussi — recouverte en entier, la page est
  cachée et ses vidéos muettes s'arrêtent. La fenêtre s'ouvre devant, mais l'application où l'on
  travaille repasse devant en quelques secondes (mesuré : 7 s, puis 1,6 s). `--devant` la remet
  devant à chaque fois (`open -a Safari`, toutes les 500 ms au besoin) et rend la place à la fin ;
  un passage où la page a été cachée un instant le dit (`cachee`).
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
  `tailles`). Le passage direct ne s'y déclenche donc pas sur `b.mp4` : l'image est dessinée. **C**
- **`mixer` avec prise, machine chargée** (charge 6 sur 12 cœurs, un autre navigateur ouvert) :
  Safari 5 images sautées sur 250, Chrome aucune. Les chiffres de l'ADR (0 sautée) ont été pris
  machine calme : rejouer au calme avant de conclure. **C**

## L'incrustation (2026-12-30, Mac Intel, deux vidéos 1080p, un passage sauf mention)

| Navigateur                | Sans            | Avec            | Un dessin avec |
| ------------------------- | --------------- | --------------- | -------------- |
| Chrome 159                | 24,0 à 24,7 i/s | 23,3 à 24,2 i/s | 0,5 ms         |
| Safari 27.2 (4 variantes) | 25 i/s          | 24,5 à 25 i/s   | 1 ms           |
| Firefox 162               | 19,5 à 24,5 i/s | 15 i/s          | 27 ms          |

Les pixels sont justes dans les trois. Dans Firefox, deux images 1080p vivantes à l'antenne ne
tiennent pas 25 images/s ; que ce soit l'envoi de l'image à la carte graphique (`texImage2D`) est
une hypothèse, pas mesurée.

**Le passage de Safari à 0 image/s : la page était cachée** (rejoué le 2026-12-30, 6 passages
sur 6, les deux variantes). Une autre application repassée devant couvrait la fenêtre de Safari :
`document.visibilityState` passe à `hidden`, Safari met les deux `<video>` muettes en pause
(`arretee` vrai, `currentTime` arrêté entre 0,8 et 3,6 s, `montrees` 0), le mélangeur n'en reçoit
plus (`recues` 0) et les dit figées, cause `hidden`. Ni la lib ni la cadence : le banc. Il le dit
(`cachee`), et le bilan marque le passage « non concluant ». Ce que le résultat porte pour
trancher :

- `videos[].montrees` contre `recues` : montrées sans être reçues, c'est la lib ; ni l'un ni
  l'autre, c'est la vidéo (ou la page cachée) ;
- `faults` : chaque défaut dit par le mélangeur, avec sa cause ;
- `images` : les `VideoFrame` ouvertes, dans la page et DANS le Worker du mélangeur (`count.ts`,
  `count.worker.ts` : le Worker de la lib chargé tel quel, un compte à côté — rien dans la lib),
  pendant l'incrustation, puis toutes les sources retirées (0 attendu, sinon rouge).

**Safari 27.2 fenêtre visible** (`--safari --devant --fois 5`, 2026-12-30, machine chargée — 4 à
8 sur 12 cœurs) : 10 verts sur 10, pixels justes ; `worker=1` 24,7 à 25 i/s sans, 23,7 à 25 avec ;
`worker=0` 21,5 à 25 sans (21,5 et 22,3 : deux passages, dont un où la page a été cachée un
instant), 24,8 avec ; un dessin 1 ms. Images ouvertes pendant l'incrustation : 1 à 2 dans le
Worker (`worker=1`), 1 dans la page (`worker=0`) ; sources retirées : 0 partout, les 10 fois.
Chrome 159 : 0 à 1 pendant, 0 à la fin.

## La page cachée (`cachee`, 2026-12-30, Safari 27.2, la page joue du son)

Un AUTO long entre deux images fixes : chaque case est dessinée par l'horloge du mélangeur.
La fenêtre est réduite par le lanceur à mi-parcours. Un passage par variante.

| Variante                     | Visible                         | Cachée                          |
| ---------------------------- | ------------------------------- | ------------------------------- |
| `worker=1` (le cas courant)  | 24,4 sorties/s, relecture 11 ms | 25 sorties/s, relecture 13 ms   |
| `worker=0` (rendu sur place) | 25 sorties/s, relecture 11 ms   | **1 sortie/s**, relecture 11 ms |

Dans le Worker, la page cachée ne change rien à la cadence. Sur place, le minuteur de la page
est bridé à 1 s (même avec du son) : une sortie par seconde, quel que soit le coût du dessin. Le
dessin à 15 à 18 ms relevé page cachée au banc `incrust` ne s'est pas retrouvé ici (dessin sous
0,5 ms, visible comme cachée) : il comptait l'envoi des images au GPU ; non isolé, et sans
conséquence mesurée — dans le Worker la cadence tient, sur place c'est le minuteur qui la fixe.

## Comment c'est fait

- **Les vidéos** sont générées par ffmpeg (mire `testsrc2`, 20 s, 25 i/s) dans
  `<tmpdir>/nodefony-mixer-bench/` : `a.mp4` en 1920 × 1080, `b.mp4` en 1440 × 1080 affichée en
  1920 (pixels 4:3 — le passage direct regarde la taille AFFICHÉE). Aucun média dans le dépôt.
- **Les pages** : une seule entrée, `index.html?banc=<nom>`, qui charge `<nom>.page.js` (ou
  `.ts`), construite par Vite à chaque lancement (`mixer.page.ts` importe la lib telle qu'elle est
  dans le dépôt). `page.ts` porte le socle : `R` (lu par `run.mjs`), le départ, les vidéos.
- **Le serveur** sert les pages et `/media/` avec les requêtes `Range` (Safari les exige pour une
  `<video>`).
