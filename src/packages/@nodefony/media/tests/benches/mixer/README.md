# Bancs du mélangeur d'images (ADR D16)

Les mesures qui ont fait les choix du compositeur (`nodefony/media/web/mixer`), rejouables d'une
commande, dans un **vrai navigateur affiché** (le GPU de la machine) :

```sh
node frontend/src/tests/benches/mixer/run.mjs <banc>            # Chrome
node frontend/src/tests/benches/mixer/run.mjs <banc> --safari   # Safari (safaridriver)
node frontend/src/tests/benches/mixer/run.mjs mixer --q "worker=1&rec=1"
```

Les résultats, et ce qu'on en a tiré : ADR `client/media/adr/0034-media-contrat.md`, D16, « Le
compositeur, étape 2 ». La méthode : skill, `references/mesures.md`, « Mesurer le mélangeur
d'images ».

| Banc        | Ce qu'il mesure                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Ce qu'il a décidé                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `mixer`     | La lib de bout en bout : A seul (passage direct), AUTO vers B, CUT sur un canvas, fondu au noir, volet ; cadence, écarts, une image lue par phase, compteurs du mélangeur ; la prise avec `rec=1`. Variantes : `worker=0`, `capworker=0`, `nodisplay`, `nosub`                                                                                                                                                                                                                                                                             | Le passage direct, le canal direct                                                                                                     |
| `sortie`    | `new VideoFrame(canvas)` contre `createImageBitmap`, sur un canvas WebGL 1080p dans un Worker                                                                                                                                                                                                                                                                                                                                                                                                                                              | La sortie tirée du canvas (Chrome 0,1 ms ; Safari relit : 9 à 13 ms)                                                                   |
| `relecture` | La scène réelle, puis trois façons d'en tirer l'image : `new VideoFrame(canvas)`, `readPixels`, relecture asynchrone par tampons de pixels (anneau de 3, `fenceSync`)                                                                                                                                                                                                                                                                                                                                                                      | Relecture asynchrone écartée (retirée de la lib en e7ffb48)                                                                            |
| `copie`     | `copyTo` de deux images 1080p, un fondu naïf en JS, l'image refaite — un encodeur tournant à côté                                                                                                                                                                                                                                                                                                                                                                                                                                          | WebAssembly écarté pour le mélange                                                                                                     |
| `compose`   | Où dessiner : WebGL 2 dans un Worker (`mode=worker`), canvas 2D dans un Worker (`worker2d`), WebGL 2 dans la page (`main`) ; `emit=1` tire la sortie                                                                                                                                                                                                                                                                                                                                                                                       | Le rendu WebGL dans un Worker                                                                                                          |
| `horloge`   | ADR D18, dans Chrome tel qu'il est (onglet ouvert devant à mi-parcours, sauf `nohide`) : dérive carte son / système (Theil-Sen par segment, sauts jugés sur le bruit, résidus), `playbackStats` (coupures), époque page / Worker, tics d'un mélangeur (Worker et page), sortie calée de l'étape 4 sur le mélangeur de la lib (deux sources 1080p). `--q "s=1800"` ; `hint=playback\|interactive` (défaut playback, celui de la console) ; `tone=-50\|-140\|off\|carrier` (dBFS, défaut −50 ; off = muet ; carrier = la porteuse de la lib) | Dérive Mac +18 ppm ; les sauts venaient du SILENCE (Chrome suspend la sortie) : porteuse à −140 dBFS ; page qui joue du son non bridée |
| `encodeur`  | Débit d'un encodeur H.264 1080p selon la source : `src=gl`, `2d`, `cpu`, `video`, `relay` (un Worker fait, la PAGE relaie) ; `cap=1` enveloppe comme l'enregistreur                                                                                                                                                                                                                                                                                                                                                                        | Le canal direct entre Workers (la page hors du chemin)                                                                                 |
| `canal`     | Des images 1080p d'un Worker à l'autre, par `MessagePort` (`via=port`) ou par la page (`via=self`), telles quelles, `clone()`, ré-enveloppées (`reframe`), ou en tampon (`buffer`)                                                                                                                                                                                                                                                                                                                                                         | Le canal direct (`IFrameFeed.pipe`)                                                                                                    |
| `vumetres`  | 17 vumètres en canvas 2D, en un canvas WebGL, en calques CSS ; coût par fil (trace Chrome, `ps` pour Safari)                                                                                                                                                                                                                                                                                                                                                                                                                               | ⚠ Les calques CSS gagnaient ICI et ont perdu dans la console : canvas 2D gardés                                                        |
| `webkit`    | WebKit #335907 : `ts=once`, `same`, `clone` passent ; `ts=diff` tue la page de Safari 27.2                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `clone()` dans le passage direct — rejouer `--safari` pour savoir s'il est corrigé                                                     |
| `calee`     | ADR D18 étape 3c : SORTIE CALÉE et LANCER de la console (`consoleFileGestures.ts`) sur le mélangeur, la régie et la source conteneur ; chaque image de sortie relue (numéro d'image en 20 pavés). Phases 0 et ½ case. Critère F15 : `fired`, retard < 1 case, dernière image vue, aucune case de la cible seule avant la fin ; LANCER : image 0 à la case de la coupe, aucune image tenue                                                                                                                                                  | À trancher (2026-12-20) : la dernière image manque une fois sur deux, une image tenue et une sautée par lecture                        |

## Avant de croire un chiffre

- **La machine au calme.** `run.mjs` affiche la charge d'abord. Une pile Docker, une suite de
  tests ou un autre navigateur qui anime (un onglet ouvert ailleurs partage le GPU) faussent tout.
- **Un chiffre d'ici se confirme dans la console** : `consoleTake.mjs --no-debugbar --trace 4`
  (le coût par fil de la page réelle). La leçon des vumètres : le banc isolé a menti.
- **Chrome** est lancé en fenêtre, avec un profil jetable, sans mise en veille des vidéos ni des
  minuteurs en arrière-plan.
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

## Comment c'est fait

- **Les vidéos** sont générées par ffmpeg (mire `testsrc2`, 20 s, 25 i/s) dans
  `<tmpdir>/nodefony-mixer-bench/` : `a.mp4` en 1920 × 1080, `b.mp4` en 1440 × 1080 affichée en
  1920 (pixels 4:3 — le passage direct regarde la taille AFFICHÉE). Aucun média dans le dépôt.
- **Les pages** : une seule entrée, `index.html?banc=<nom>`, qui charge `<nom>.page.js` (ou
  `.ts`), construite par Vite à chaque lancement (`mixer.page.ts` importe la lib telle qu'elle est
  dans le dépôt). `page.ts` porte le socle : `R` (lu par `run.mjs`), le départ, les vidéos.
- **Le serveur** sert les pages et `/media/` avec les requêtes `Range` (Safari les exige pour une
  `<video>`).
