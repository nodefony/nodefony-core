# Mesures — ce que coûte le son du navigateur, et comment le mesurer

> Chiffres relevés sur la cible la plus contrainte éprouvée : une petite carte ARM
> (Raspberry Pi 3 B+, Chromium en plein écran, vidéo HD décodée en même temps). Ces chiffres ne se
> transposent PAS à une autre machine — sur un ordinateur les marges sont bien plus larges — et ne
> sont pas rejouables depuis ce skill : ils donnent un ordre de grandeur et, surtout, un
> **protocole**, qui vaut partout.

## Le protocole (sans lui, un chiffre ne vaut rien)

1. **Temps réel seulement.** Un rendu hors ligne (`OfflineAudioContext`) a mal prédit deux fois
   (tranches en WebAssembly, puis noyau SIMD) : il compare deux processeurs, il ne décide pas.
   Le rendu hors ligne prouve la JUSTESSE d'un signal (§ 7 du `SKILL.md`), jamais un coût.
2. **Fenêtres de 15 s, variantes entrelacées** (A, X, A, Y, A…), trois répétitions, médiane et
   étendue.
3. **Relever la mémoire disponible et les défauts de page majeurs** du fil audio par fenêtre : une
   fenêtre avec des défauts majeurs est invalide.
4. **Ne pas conclure sous 4 points d'écart** sur une seule passe : c'est le bruit.
5. **Sur la cible, avec écran.** Chrome sans écran décode en logiciel, dessine sur le processeur,
   a parfois une horloge audio figée et une sortie muette : ses chiffres ne disent rien de la
   cible.
6. **Le banc lui-même ment, et en silence.**
   - `awk` sous une locale française lit `0,5` et coupe `0.5` : le lancer en `LC_ALL=C`.
   - `ffmpeg -re` ne cadence pas exactement le temps réel : la cadence de la source se mesure,
     elle ne se suppose pas.
   - Un portable qui chauffe bride son processeur en cours de mesure : relever l'état thermique
     (`pmset -g therm` sur macOS) avant et après chaque fenêtre.

## Ce qui a été mesuré

| Mesure                                   | Résultat                                                                                 |
| ---------------------------------------- | ---------------------------------------------------------------------------------------- |
| graphe complet au silence                | 41–44 % du budget du fil audio                                                           |
| console de musique, vumètres débranchés  | 81–89 %                                                                                  |
| console complète (≈ 22 points de mesure) | 105–115 % : coupures audibles                                                            |
| un vumètre                               | ≈ 590 µs par bloc pour ≈ 22 points                                                       |
| un message posté depuis un worklet       | ≈ 300 µs dans le bloc qui le poste                                                       |
| le dessin des LED                        | gêne le fil audio sans s'y exécuter (contention)                                         |
| priorité temps réel du fil audio         | sans effet mesurable                                                                     |
| tranches réécrites en Rust/WebAssembly   | pas meilleures en temps réel : tranches TypeScript natives par défaut                    |
| un processeur de worklet maison          | calcule même sur le silence : 72 % du budget, contre 41 % sans lui                       |
| `AnalyserNode` lu à chaque image         | fenêtres qui se recouvrent : ×2,6 de travail ; crêtes brèves manquées                    |
| dessin en `OffscreenCanvas`              | rien de gagné : le coût est dans les surfaces, pas dans le fil                           |
| sons d'un multipiste décodés en PCM      | 133 Mo pour une séance ; sous pression mémoire, défauts de page majeurs sur le fil audio |

## Ce qu'on en tire

- **Le calcul n'est pas le problème ; les points de mesure et les messages, si.** Toutes les crêtes
  en UN `AudioWorkletNode` (`createPeakBank`), une boucle de vumètres partagée (`createMeterFeed`),
  peu de messages.
- **Un seul `AudioWorkletNode` fait passer TOUT le graphe** sur le fil temps réel des worklets
  (« AudioWorklet » dans le profileur) : c'est ce fil qu'on mesure, et chaque nœud y coûte — même
  un nœud qui ne fait rien. `channelCountMode: "max"` coûte plus que `"explicit"` à canaux fixés.
- **Un texte qui change à chaque image force une mise en page** (§ 5 du `SKILL.md`) : il gêne le
  fil audio comme le dessin des LED.
- **Profil allégé** sur petite machine et écran d'affichage (`LITE_PROFILE`), profil calme pour
  `prefers-reduced-motion` (`CALM_PROFILE`).
- **Contexte en `latencyHint: "playback"`** pour un lecteur : blocs plus grands, moins de réveils ;
  dix millisecondes de latence ne servent à rien devant une vidéo.
- **Ne rien retirer de la spécification pour tenir** : chercher le même calcul autrement (moins de
  nœuds, moins de messages) avant de couper une fonction.

## Étalonner une mesure du navigateur

| Mesure de la lib                      | Étalon                                                               | Écart visé                            |
| ------------------------------------- | -------------------------------------------------------------------- | ------------------------------------- |
| crête et RMS (`LevelTap`, `PeakBank`) | `node scripts/levels.mjs` (ffmpeg `astats`)                          | 0,5 dB                                |
| LUFS intégré (`LoudnessTap`)          | `node scripts/levels.mjs` (ffmpeg `ebur128`)                         | 0,5 LU                                |
| fondu sans saut                       | plus grand écart entre deux échantillons voisins du rendu hors ligne | aucun au-delà de la pente de la rampe |

La même fenêtre des deux côtés, le même fichier, la même piste — et la même échelle : `levels.mjs`
et la lib donnent la valeur efficace **brute** (sinus pleine échelle : −3,01 dBFS). Signal
d'étalonnage : `ffmpeg.md` § 6.

Biais connus :

- un `astats` remis à zéro à chaque trame fausse le RMS : mesurer sur toute la fenêtre ;
- un geste (coupure, fondu) posé pile sur une frontière de bloc de 128 trames cache un saut ;
- le LUFS d'un silence descend à des valeurs absurdes (−594) : afficher « — » sous −70 ;
- le spectre de la lib se calcule sur la somme mono (deux canaux en opposition de phase s'y
  annulent), et sa crête est une crête d'échantillon, pas la crête vraie.

## Mesurer un lecteur vidéo

- **Horodater dans la page**, à l'événement : première image par `requestVideoFrameCallback`,
  attente par `waiting`/`playing` — jamais en sondant l'état toutes les 100 ms depuis le banc, qui
  arrondit tout au pas de sonde.
- **Une lecture figée se compte depuis le dernier `waiting`**, pas depuis le début du chargement.
- **Le comportement du moteur se prouve sur les médias synthétiques du banc**, pas sur un vrai
  flux de diffusion. Sur une HD de diffusion, Chrome sans écran enchaîne les
  `PIPELINE_ERROR_DECODE`, même sans rien toucher, et ce bruit couvre l'effet mesuré. Le vrai
  flux se juge sur la cible. **C**
- **Le journal de hls.js dans une page pilotée** : `debug: true` écrit dans `console`. Remplacer
  `console.log` (et `warn`, `info`) par un collecteur **avant** de créer le lecteur, puis relire
  le collecteur. Sans écran, la console de la page n'arrive pas au banc. **C**
- **Un journal d'accès échantillonné ne prouve pas une absence** : qu'une requête n'y figure pas
  ne dit pas qu'elle n'a pas eu lieu. Pour savoir ce que le lecteur a demandé, c'est le
  serveur du banc ou le moteur qu'il faut relever.
- **Le temps d'un zap** : `state.timeline` du lecteur (manifeste, premier segment, remis au
  décodeur, première image) ET le temps d'ouverture du serveur, côte à côte — l'un sans l'autre
  désigne le mauvais coupable (`video.md` « Le direct »).

### Un critère de temps réel sur une machine chargée : le témoin de charge

« Première image ≤ 3 s » mesure le lecteur ET la machine : sous charge, le même code met dix fois
plus. Un banc qui rougit alors est faux. `tests/machineWitness.ts` sépare les deux causes :

- ce que le lecteur DÉCIDE (délais de relance programmés, demandes au serveur, position de reprise)
  est jugé toujours, sur ses événements — jamais sur une durée d'horloge ; une panne provoquée dure
  jusqu'à un événement du lecteur (« deux relances refusées »), pas « 4 s » ;
- un critère de temps est tenu par `judgeTime` SI la machine était libre pendant la mesure, et
  sinon n'est pas jugé, en le disant (« NON JUGÉ — machine SATURÉE »). Trois témoins hors du code
  jugé : une horloge sur un fil à part de la page, la même dans le processus du serveur du banc
  (part du temps refusée > 10 %), et la première image d'un fichier témoin par une `<video>` nue
  (> 1 s : navigateur occupé) ;
- une attente (« jusqu'à la première image ») a une PATIENCE, pas un critère : large, nommée, et le
  délai du test la couvre. `tests/patience.ts` les nomme pour tous les bancs, emboîtées (attente dans
  la page < évaluation < test) : le délai par défaut de vitest (5 s) était plus court que les attentes
  qu'il couvrait, et un calcul de 0,5 s en met plus de 5 sous charge ;
- un COÛT se compare au temps de processeur du fil (`cpuMs`, `process.threadCpuUsage`), pas à
  l'horloge : 500 places d'une source, 266 à 694 ms au mur sous charge 300, 56 à 64 ms au processeur ;
- un critère de temps réel qui n'est pas une durée (compte de sauts d'un contexte qui tourne) passe
  par `judgeLive`. Les horloges du témoin (un fil à part, grain de 10 ms) ne voient pas tout : charge
  400, « page 0 % » et le fil principal figé 250 ms. Le banc de la spatialisation porte donc son
  propre témoin, pris sur le geste jugé — le plus long silence de la page entre deux places, comparé
  à la durée d'une rampe (`SPATIAL_GLIDE_S`) ;
- un critère qui n'est pas ce que le test garde se retire (la prise « sous-noir » exigeait 60 images
  sur 75 : la première prise d'une page, encodeur à froid, en saute en route) ; ce qu'il lui faut
  pour mesurer se vérifie dans le fichier (une image RGB, puis une image I420) ;
- Chrome lancé qui ne dit pas son premier mot est tué et relancé, en le disant
  (`headlessChrome.ts`) : douze Chrome lancés ensemble, l'un est resté muet 240 s.

## Mesurer le mélangeur d'images

Mesuré le 2026-12-13 (Mac Intel, Chrome 158, Safari 27.2), relevés dans l'ADR `0034-media-contrat.md`,
D16, « Le compositeur, étape 2 ».

- **Une vraie fenêtre**, jamais sans écran : sans écran, le rendu est logiciel et le GPU, ce
  qu'on mesure, est absent. Chrome lancé avec `--disable-background-media-suspend`,
  `--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding` et
  `--disable-background-timer-throttling` : une fenêtre au second plan met en pause les vidéos
  muettes (`play()` rejeté) et freine les minuteurs. **C**
- **Les deux moteurs** : ce qui ne coûte rien dans Chrome peut coûter 10 ms dans Safari
  (`new VideoFrame(canvas)` relit le canvas : 0,1 ms contre 9 à 13 ms). Un choix d'architecture
  se mesure dans les deux.
- **Le coût par fil**, pas une durée de fonction : trace CDP (`Tracing.start`, catégories
  `toplevel,blink,cc,gpu,viz`), temps propre des tranches de premier niveau de
  `CrRendererMain` (la page), `Compositor`, `CrGpuMain` (le GPU) ; dans Safari, `ps` sur
  `WebKit.WebContent` et `WebKit.GPU`. **C**
- **Des vidéos synthétiques** (mire `testsrc2` de ffmpeg) : une 1920 × 1080 et une 1440 × 1080
  affichée en 1920 (pixels 4:3) — la seconde vérifie que le passage direct ne se déclenche qu'à
  la taille AFFICHÉE de la sortie.
- **Lire l'image, pas seulement la compter** : une image de sortie par phase, réduite, dont on lit
  quelques points (haut, bas) — c'est ce qui prouve que la coupe a bien eu lieu et que l'image
  n'est pas retournée.
- **Un chiffre de banc isolé se confirme dans l'application** : au banc, des vumètres en calques
  CSS coûtaient le moins ; dans la console (≈ 30 vumètres), ils ont fait passer le fil de la page
  de 11,6 % à 41 %. Ne rien adopter sur le seul banc. **C**
- **La barre de développement du framework et les autres navigateurs ouverts** faussent le GPU
  (voir `pieges.md`) : les fermer, ou les noter à côté du chiffre.

L'application témoin garde ces bancs, rejouables d'une commande chacun dans Chrome ou Safari :
le mélangeur de bout en bout (avec prise), la sortie tirée d'un canvas, la relecture par tampons
de pixels, le coût d'un mélange hors GPU, où dessiner (Worker ou page), le débit de l'encodeur
selon la source, le canal entre Workers, les vumètres, et la reproduction du bogue WebKit
#335907.

### L'horloge à l'image près : le banc `calee`

Mesuré le 2026-12-20 (Mac Intel, Chrome 159), relevés dans l'ADR D18, « Amendement du
2026-12-20 — l'image d'un fichier sur les cases de la régie ».

```sh
node frontend/src/tests/benches/mixer/run.mjs calee \
  --q "mode=sortie&phase=0,mode=sortie&phase=0.5,mode=lancer&phase=0,mode=lancer&phase=0.5"
```

- **Un fichier qui porte son numéro d'image** (20 pavés : 10 bits et leur complément, un pavé
  mêlé ne se lit pas de travers), généré par le lanceur ; la cible est un gris uni. Chaque image
  de SORTIE est relue : on sait laquelle est sortie à quelle case, pas seulement combien.
- **Le critère est strict** : du départ à la prise, chaque image une fois et dans l'ordre ; la
  dernière vue ; la cible seule à la première case qui atteint la fin, pas avant ; LANCER :
  l'image 0 à la case de la coupe, puis 25 cases de suite. Aucun seuil de tolérance sur les
  images ; 1 ms sur la lecture d'un instant (la droite de la page contre celle du Worker).
- **Le seuil de lecture compte** : à la dernière case d'un AUTO d'une seconde, la source
  sortante ne pèse plus que 4 % (2 % à mi-case) — 9 puis 4 niveaux d'écart entre pavés. Un seuil
  « image unie » trop large la prend pour la cible et accuse l'horloge à tort.
- **Deux phases** : le fichier calé sur les cases de la régie, et à mi-case (le pire : toute
  comparaison d'instants y est au rasoir). Un défaut qui n'apparaît qu'une fois sur cinq est une
  course : le rejouer 5 fois au moins, la charge notée.
- **La sonde** (`&sonde=1`) : ce que le décodeur rend, ce que la source donne (date, avance,
  instant de régie lu par la date et par le son), ce qui sort, et les compteurs du mélangeur.
  C'est elle qui a montré les images jamais données (toujours les mêmes numéros) : une perte
  reproductible n'est pas du bruit.
- **Avant / après** d'un changement d'horloge : rejouer aussi `run.mjs mixer` et
  `run.mjs horloge --q "s=60"`, plusieurs fois des deux côtés — la latence du banc `mixer` a deux
  régimes (0,6 et 1,8 ms de médiane) selon la phase des vidéos : un seul passage de chaque côté
  fait croire à une régression.

### Un décompte à l'image près, un repère image/son dans une prise : `decompte`, `synchro`

Mesurés le 2026-12-21 (Mac Intel, Chrome 159 et Safari 27.2), relevés dans l'ADR
D19, « Amendement du 2026-12-21 ».

```sh
node frontend/src/tests/benches/mixer/run.mjs decompte --fois 5
node frontend/src/tests/benches/mixer/run.mjs synchro --fois 5
```

- **`--fois <n>`** rejoue la suite des variantes et rend un bilan (verts sur total, la charge au
  départ et à la fin) : un banc ne se croit qu'identique d'un passage à l'autre. **Un rouge
  « sous charge » se rejoue, mais ne s'excuse pas** : celui de `decompte` (un sur 35, charge 21)
  était un vrai défaut, que Safari a montré une fois sur deux au calme. Ce que le lanceur relit dans un fichier déposé
  compte dans le verdict.
- **`decompte`** relit chaque image de sortie comme `calee` (`reads.ts`) : la case du 0 montre
  la cible (l'image 0 d'un fichier, puis une de plus par case), la précédente l'antenne d'avant.
  Les cas « rien ne doit partir » (source jamais prête, perdue avant le 0) se jugent sur
  l'absence : aucune prise, aucun geste armé au 0, l'antenne inchangée de bout en bout.
- **`synchro`** enregistre une amorce entière et la relit par ffmpeg. L'image : la date de
  chaque image (`ffprobe`, `pts_time`) et sa luminance moyenne — le flash est la seule
  au-dessus de Y 200, elle dure une case, le noir la suit. Le son : le début du blip par DEUX
  estimateurs qui doivent s'accorder (le filtre adapté en quadrature — la position où un 1 kHz
  d'une case ressemble le plus au signal ; le premier échantillon au-dessus de la demi-crête,
  moins les 83 µs qu'un sinus met à l'atteindre). Un seul estimateur ne dit pas s'il se trompe.
- **Dater un échantillon d'une prise AAC** : le premier échantillon décodé n'est PAS à 0 —
  l'amorce du codeur (2 112 échantillons) est retirée par la liste de montage, le reste tombe à
  1 à 2 ms. Lire la date de la première image de son décodée (`ffprobe -show_entries
frame=pts_time`) et compter depuis elle ; `aresample=first_pts=0` ne comble pas ce début
  (mesuré : 2 ms d'erreur, prise pour une avance du son).
- **Le niveau d'une voie** : `pan=mono|c0=c0`, pas `-ac 1` — le mélange en mono de deux voies
  identiques a lu −15 dBFS pour un blip à −18.
- **Annulée, la prise ne doit contenir ni flash ni blip** : l'absence se mesure aussi (aucune
  image au-dessus de Y 200, crête du son sous −60 dBFS).

## Les outils de l'application témoin

Dans `frontend/src/tests/` de l'application témoin ; ils pilotent de vrais navigateurs, fenêtre
devant (recouverte, le navigateur cesse de donner les images d'une `<video>`). L'usage complet est
en tête de chaque fichier. Les outils livrés avec le skill sont dans `scripts/` (`SKILL.md`, § 7).

| Outil                                                                     | Répond à                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `livePlayer.mjs` `<chrome\|firefox\|safari> <chaîne\|rec:id> [s] [sauts]` | le lecteur du direct, ou d'un enregistrement (`rec:<id>`, avec des déplacements) : première image, images perdues, trous, erreurs de décodage, cadrage                                                                                                                                    |
| `tvImage.mjs` `<chrome\|firefox> <service> <element\|decode> [s] [s]`     | l'image d'une chaîne donnée au mélangeur, par la `<video>` ou décodée par la lib, page visible puis CACHÉE : images différentes par seconde, trous, accord avec le son, processeur, refus ; `MIX=1` : à travers le vrai mélangeur ; `REPRISES=n` ; `HOLES=1` : les minuteurs en retard    |
| `chromeDecodeErrors.mjs` `chrome <A> <B>`                                 | les octets exacts d'une image que Chrome refuse de décoder, gardés dans un dossier                                                                                                                                                                                                        |
| `liveEntry.mjs` `<dossier de .ts>`                                        | l'arrivée sur un direct diffusé, refait depuis des segments gardés : ouvertures refusées, première image, retard ; `SEEKS=1` : déplacements en tampon ; `MEDIA=` : une autre version de la lib                                                                                            |
| `replayDecodeErrors.mjs` `<dossier err…>`                                 | rejoue les octets gardés par `chromeDecodeErrors.mjs`, depuis le début puis depuis chaque image clé : quelle entrée Chrome refuse                                                                                                                                                         |
| `entryKeys.mjs` `<fichier.ts>…`                                           | Chrome entre par CHAQUE image clé d'un enregistrement, réparée par le relais : clés refusées ; `RAW=1` : sans réparation, le témoin ; `IMAGES=1` : les images, comparées à la lecture continue ; `TWICE=1` : l'entrée relue mémoire non vide ; `LOG=1` : le journal du décodeur de Chrome |
| `ownDecode.mjs` `<chrome\|firefox> <extrait> <video\|own>`                | un `VideoDecoder` dans un Worker contre la `<video>`, page visible puis cachée                                                                                                                                                                                                            |
| `consoleTake.mjs` (Chrome), `consoleTakeSafari.mjs`                       | une vraie prise de la console, découpée par étape ; `--jank` : la fluidité                                                                                                                                                                                                                |
| `consoleFirefox.mjs` `<chaîne> [s]`                                       | où les images se perdent dans Firefox : montrées, copiées, entrées au mélangeur, sorties                                                                                                                                                                                                  |
| `consoleSourcesUi.mjs` (Chrome), `consoleSourcesSafari.mjs`               | brancher, zapper, retirer chaque type de source par de vrais clics                                                                                                                                                                                                                        |
| `screenShareLoad.mjs`                                                     | le partage d'écran du navigateur seul, au calme puis sous charge                                                                                                                                                                                                                          |
| `audioNodeLeak.mjs`                                                       | un nœud micro retiré est-il rendu ? page nue : départage une fuite à nous et une du navigateur                                                                                                                                                                                            |
| `takeCheck.mjs`                                                           | ce qu'une prise contient vraiment (images, son, coupes, claps)                                                                                                                                                                                                                            |
| `mediaSize.mjs`                                                           | le poids de chaque entrée de la lib                                                                                                                                                                                                                                                       |

Safari ne donne pas le rythme d'AFFICHAGE d'un flux natif à la page (`requestVideoFrameCallback`
muet constaté sur certains essais) : ses images décodées et perdues se lisent, sa fluidité se juge
à l'œil. **C**

## Prouver sous Node et au navigateur

Détail du § 7 du `SKILL.md`.

- **Sous Node, rendu réel** : `node-web-audio-api` (devDependency, version exacte) rend le graphe
  dans un `OfflineAudioContext` — passer la fabrique par `createContext`. Un test de fondu doit
  **tomber** si l'on remplace la rampe par un saut : mesurer le plus grand écart entre deux
  échantillons voisins du rendu. Ni `<audio>`/`<video>` (pas de `MediaElementAudioSourceNode`), ni
  `MediaRecorder` n'existent sous Node. Les pièges de `node-web-audio-api` (2.2.0) :
  - l'importer par son nom (`from "node-web-audio-api"`) ; ses classes sont typées comme celles
    du DOM. `AudioWorkletNode` n'est pas global : le poser (`vi.stubGlobal`) pour le code qui
    l'attend ;
  - `getChannelData()` rend une vue que le moteur peut libérer ou réécrire : copier par
    `copyFromChannel()` avant de mesurer ;
  - `OfflineAudioContext.suspend(t)` est parfois rejeté (enregistrement asynchrone : attendre
    ~20 ms, réessayer), ou échoue EN SILENCE — le geste programmé n'a pas lieu : refaire la
    scène (trois fois au plus), ne jamais juger un rendu dont un geste a manqué ;
  - les messages vers le port d'un worklet arrivent en retard : attendre l'accusé du processeur
    avant `startRendering()` ou `resume()` ;
  - un geste posé pile sur une frontière de bloc (128 trames) cache un saut : décaler ; un témoin
    « aveugle » se fait sur UN son (plusieurs sons s'annulent) ; un test anti-clic d'égaliseur se
    fait sur une COUPE (le clic y est, pas à la montée) ;
  - le code d'un processeur de worklet, chargé par `blob:`, échappe à la couverture : appeler le
    processeur directement avec un `AudioWorkletGlobalScope` factice ;
  - un rendu lourd dépasse les 5 s par défaut d'un test : délai de 30 s.
- **Au navigateur**, ce que Node ne prouve pas : élément branché, politique de lecture automatique,
  `AudioWorklet`, session (`unlock()` avec et sans geste), lecteur vidéo — avec `nodefony-browser`.
  Les pièges d'un banc :
  - `element.click()` en JavaScript n'est PAS une activation : `unlock()` reste `suspended`,
    `play()` avec le son rejette. Un vrai geste : le clic du pilote, ou CDP
    `Input.dispatchMouseEvent` ; pour le plein écran, CDP `Runtime.evaluate` avec
    `userGesture: true` ;
  - ouvrir une vraie page de l'application en `http://127.0.0.1` : `about:blank` n'a pas
    `VideoDecoder` ; `https://localhost` a échoué là où `127.0.0.1` passe (cause **supposée** :
    `::1`) ; une page d'erreur (`default-src 'none'`) ou `data:` bloque le média ;
  - ne pas contourner la CSP (`bypassCSP`) : un refus de production passerait inaperçu ;
  - un avertissement de console fait échouer le banc ; tester le build SERVI, pas seulement le
    serveur de développement (un `.wasm` servi en développement peut répondre 404 en production :
    extensions de la route des statiques) ;
  - un banc qui empaquette lui-même ses modules définit `process.env.NODE_ENV`, absent du
    navigateur ;
  - **sans écran ≠ cible** : Chrome sans écran décode en logiciel, dessine sur le processeur, a
    parfois une horloge audio figée et une sortie muette ; le vrai Chrome essaie le décodeur
    matériel puis le logiciel. Un refus de décodage se juge dans le vrai navigateur, par
    `chrome://media-internals` (ou DevTools, onglet Media), seul juge ;
  - **un banc « hls.js nu » ne disculpe pas la lib** : sans le relais du serveur, il n'a pas la
    réparation du segment d'entrée (`prepareEntry`) — il ne lit pas le même flux. Le refus d'un
    direct se rejoue sur ses segments capturés (même relais, même entrée), à chaque segment
    pris comme entrée, avant d'accuser le décodeur du navigateur ;
  - **les Chrome de banc gonflent `coreaudiod`** sur macOS (115 % de processeur mesuré après
    une série de bancs) et faussent la mesure suivante : le relever avec la charge (ps) ; seul
    `sudo killall coreaudiod` le remet (à demander à la personne).

## Juger une prise faite sur la machine réelle

Mesuré du 2026-12-11 au 2026-12-12 sur des prises REC MP4 (`web/capture`) au Mac (Intel,
Chrome 158). Une soirée entière a été perdue à chercher dans la lib des défauts qui venaient du
juge ou de la machine : dans cet ordre, avant de soupçonner le code.

1. **La machine.** `uptime` et `ps -axro %cpu,comm | head` AVANT la prise. Une charge de 98 sur 12
   fils (conteneurs de développement d'un autre dépôt, machine virtuelle à 230-350 %) a donné
   7,5 i/s et 597 images sautées en 35 s ; la même prise, conteneurs arrêtés : 24,87 i/s, 1 116
   écarts sur 1 119 à 40 ms. La suite de tests d'un agent, ses bancs Chrome, les vérifications
   automatiques d'une autre session (lint, typecheck) montent la charge à 300-500 : aucune
   mesure pendant qu'ils tournent.
2. **Le fichier.** `ffprobe -show_entries packet=pts_time,duration_time,flags` : les écarts entre
   images sont-ils des multiples exacts de l'image (40 ms à 25 i/s) ? Oui → des images
   **jamais prises** ; non → un problème de cadence.
3. **La page.** [`scripts/page-frames.js`](../scripts/page-frames.js), collé dans la console du
   navigateur pendant la prise : images signalées par la vidéo, blocages de plus de 80 ms. Si la
   page a fourni les images (au Mac : 2 218 rappels en 90 s, 33 manqués, 1,5 s bloquée), ce
   n'est ni la page ni le fil principal.
4. **L'encodeur.** Le compteur d'images sautées de la prise (file de l'encodeur pleine) et ses
   relances : un nombre élevé machine calme = encodeur affamé ou bloqué.
5. **Les horloges.** [`scripts/frame-clocks.js`](../scripts/frame-clocks.js) : `mediaTime` du
   rappel d'image et `timestamp` d'un `VideoFrame` pris sur la vidéo (direct HLS par hls.js :
   identiques à 0,000 s près sur 496 images — hypothèse « deux horloges » réfutée).
6. **Le navigateur.** `chrome://media-internals` : quel décodeur (au Mac, VideoToolbox puis
   repli sur `FFmpegVideoDecoder` pour un H.264 720 × 576 anamorphosé) ; `video_track_selected`
   « unset » = onglet passé en arrière-plan, l'image n'est plus décodée.

7. **Une prise en segments qui se relit mal** (blocage, retour au début) : relire le manifeste
   (`EXTINF` arrondis ≤ `EXT-X-TARGETDURATION` ?), puis compter les images PAR segment
   (`ffprobe -show_entries packet=stream_index,pts_time,duration_time` sur `init.mp4` + le
   segment) : un segment sans image = la source s'est tue (voir `pieges.md`, « piste
   muette ») ; une image de plusieurs dizaines de secondes = la même chose, vue de
   l'écrivain. Le banc « source qui CALE » (`clientMediaCaptureChrome.test.ts`) rejoue ce
   cas — pause de la `<video>` 4 s, relecture par hls.js jusqu'au bout — en 20 s.

8. **Où se perdent les images : découper par étape** (le 2026-12-12, la cause de l'image
   sautée console visible). Reproduire avec les VRAIS ingrédients — la console, le direct, le
   bouton REC — dans un Chrome AVEC fenêtre (`--remote-debugging-port`, profil jetable) piloté
   par CDP, des sondes posées avant la prise : `requestVideoFrameCallback` sur la `<video>`
   (images montrées), `PerformanceObserver` `longtask`, `Worker` enveloppé (messages `frame` /
   `took`, `segment` / `ack`, `stats` du cœur). Relever par 5 s, avec `top` pour Chrome et le
   système de fenêtres. Ce qui a parlé : la vidéo à 125 / 125, la page sans tâche longue, les
   accusés en 2 à 7 ms, mais le `dropped` du cœur qui monte — la file de l'encodeur. Puis une
   sonde nue (un `VideoEncoder` nourri par la même `<video>`) pour comparer à la prise : ce
   qui diffère est la cause. Les relevés sont dans l'ADR `0034-media-contrat.md`, D15, « L'image
   sautée console VISIBLE ».
   **Prêts à rejouer** : [`scripts/take-steps.js`](../scripts/take-steps.js), collé dans la
   console du navigateur avant REC, donne ces relevés sur une prise faite à la main ; l'application
   témoin a un script qui lance la prise entière en fenêtre et la relit (à écrire pour chaque
   application : il clique sur SES libellés). Les bancs vitest : `NODEFONY_CHROME_HEADFUL=1`
   (fenêtre), `NODEFONY_CHROME_REQUIRED=1` (Chrome absent = échec), `KEEP_BENCH=1` (garde les
   fichiers produits), `-t "source TV de la console"` (SD et HD).
9. **L'accord son/image d'un son décodé à côté de l'élément** (le 2026-12-13, `openLiveAudio`).
   À chaque image montrée (`requestVideoFrameCallback`), trois écarts séparés : son − image, image −
   horloge murale, son − horloge murale (`heardAt`), médiane et étendue par fenêtre, et les SAUTS
   de plus de 10 ms de chaque côté. Un écart qui fait des marches au lieu de dériver désigne le
   côté qui saute — c'est ainsi qu'ont été lues les marches d'une image de l'horloge d'une
   `<video>` muette dans Chrome, le son restant plat. Juger qu'une prise porte LA source et non
   une autre : la source seule dans le master, mise en pause au milieu de la prise ; niveau
   seconde par seconde par `volumedetect` sur des tranches d'1 s (`astats` + `reset` compte en
   trames AAC et lisse tout : il a montré −23 dB constants sur une prise où la source était
   couverte). L'application témoin a ses deux bancs : Chrome (CDP, `--sync`, `--no-rec`,
   `--step`) et Safari (WebDriver, `safaridriver` : `--empty`, `--rec`, `--pause-test`,
   `--level`, `--analyze <prise>`, `--frame-probe` : une image de la `<video>` pas à pas dans un
   Worker nu — tailles codée et affichée, transfert, emballage, dessin dans un canvas, encodage ;
   c'est elle qui a montré les 55 ms de redessin de Safari).

**Onglet caché : qui donne encore des images** (mesuré le 2026-12-12, Mac Intel ; onglet qui
joue du son par un `AudioContext`, autre onglet devant 20 s ; banc manuel ou piloté, par
seconde, visible → caché) :

| Navigateur  | `<video>` rVFC | minuteur du fil principal | worklet | `captureStream` + `MediaStreamTrackProcessor` | `VideoDecoder` dans un Worker |
| ----------- | -------------- | ------------------------- | ------- | --------------------------------------------- | ----------------------------- |
| Chrome 158  | 25 → **0**     | 24 → 1                    | 37 → 37 | 25 → **25**, images nouvelles                 | 22 → 22                       |
| Firefox 157 | 23 → **0,3**   | 23 → 24 (page sonore)     | 37 → 37 | absents                                       | 22 → 23                       |
| Safari 27.2 | 22 → **24**    | 22 → 1                    | 36 → 38 | `captureStream` absent                        | 22 → 23                       |

**Mais le flux de `captureStream` est ÉCHANTILLONNÉ** (mesuré le même soir, mire numérotée
et banc « QUALITÉ ») : Chrome prend l'image courante à son propre rythme — instants de
capture à 38,2 à 41,9 ms pour 40, et, selon la phase, une image sur trois doublée et la
suivante sautée (57 et 56 sur 150 ; relu SANS recalage : `-fps_mode passthrough`). D'où
`videoFrames: "auto"` : l'affichage tant que la page est visible, le flux seulement cachée.

Chrome et Firefox cessent de décoder l'image d'une `<video>` cachée — une prise qui la lit
n'a plus d'image (`HOLD_S` la tient) ; Chrome la décode encore tant qu'un `captureStream` est
lu. Seul un décodage à soi (`VideoDecoder`, Worker) continue partout. Compatibilité
(`mdn/browser-compat-data`, lue le même jour) : `HTMLMediaElement.captureStream` Chrome 62,
Firefox 149, Safari non ; `MediaStreamTrackProcessor` Chrome 94 (fenêtre), Safari 18 (Worker
seul), Firefox non.

**Les juges qui mentent :**

- **ffmpeg, sortie `null`** : sans `-fps_mode passthrough -enc_time_base:v demux`, il range les
  images sur la cadence estimée du flux et signale « non monotonically increasing dts » dès que
  deux images sont plus proches qu'un pas — un fichier à cadence variable (image tenue, prise
  de console) est déclaré défectueux sans l'être. `scripts/decode-check.mjs` les passe.
- **ComplianceWarden** (GPAC, règles `isobmff`, version en ligne v37) : « Wrong arity for boxes
  { mfro } in parents { mfra } … found 0 » sur TOUT MP4 fragmenté qui a un `mfra`, ceux de
  ffmpeg compris — `mfra` absent de sa liste de boîtes à enfants (`getParseFunction`,
  `src/core/common_boxes.cpp`), règle `tfra` `{0,1}` marquée `TODO`. Signalé :
  gpac/ComplianceWarden#114. Pas un juge de nos tests tant que ce n'est pas corrigé ; un
  contrôle ponctuel reste utile pour le reste de la structure.
- **Le banc sans écran** ne reproduit ni le rappel d'image muet aux bascules d'affichage, ni
  l'encodeur matériel qui cale (24 encodeurs 1080p : lents, jamais muets) : ces défauts ne se
  voient que sur la vraie machine.
  `NODEFONY_CHROME_HEADFUL=1` lance les bancs dans une vraie fenêtre (écran et carte
  graphique de la machine) ; même là, une source HD locale ne perd rien à une file de 3 —
  seule la console réelle avec le direct a montré les pertes : la reproduire elle (point 8).
- **VLC 3.0** se fige (« buffer deadlock ») sur un MP4 fragmenté dont une piste est écrite très
  en retard sur les autres — QuickTime et Chrome le lisent : un lecteur tolérant ne prouve pas
  l'entrelacement.
