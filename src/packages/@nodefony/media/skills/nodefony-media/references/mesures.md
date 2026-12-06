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

## Ce qui a été mesuré

| Mesure                                   | Résultat                                                              |
| ---------------------------------------- | --------------------------------------------------------------------- |
| graphe complet au silence                | 41–44 % du budget du fil audio                                        |
| console de musique, vumètres débranchés  | 81–89 %                                                               |
| console complète (≈ 22 points de mesure) | 105–115 % : coupures audibles                                         |
| un vumètre                               | ≈ 590 µs par bloc pour ≈ 22 points                                    |
| un message posté depuis un worklet       | ≈ 300 µs dans le bloc qui le poste                                    |
| le dessin des LED                        | gêne le fil audio sans s'y exécuter (contention)                      |
| priorité temps réel du fil audio         | sans effet mesurable                                                  |
| tranches réécrites en Rust/WebAssembly   | pas meilleures en temps réel : tranches TypeScript natives par défaut |

## Ce qu'on en tire

- **Le calcul n'est pas le problème ; les points de mesure et les messages, si.** Toutes les crêtes
  en UN `AudioWorkletNode` (`createPeakBank`), une boucle de vumètres partagée (`createMeterFeed`),
  peu de messages.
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
