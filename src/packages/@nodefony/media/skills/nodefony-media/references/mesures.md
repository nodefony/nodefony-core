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
