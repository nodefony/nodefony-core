---
adr: 36
title: "Console multipiste sur Raspberry Pi 3 B+ — où part le fil audio, et ce qu'on en décide"
lang: fr
navTitle: Performance de la console sur Pi 3
date: 2026-12-05
status: accepted
publish: false
deciders: [Christophe CAMENSULI]
tags:
  [
    client,
    media,
    audio,
    web-audio,
    performance,
    raspberry-pi,
    webassembly,
    vumetres,
  ]
---

# ADR-0036 — Console multipiste sur Pi 3 B+ : mesures et décisions de performance

> Mesuré dans une application réelle, à côté de l'ADR média. Il
> complète la D6 (console) et la D7 (mesurer sans toucher au signal) de cet ADR.
> Toutes les mesures ont été faites le 2026-12-05 sur le Pi, sauf mention
> contraire. Elles ont été relues et contestées par une seconde analyse
> (audit « Fable », deux passes), dont les corrections sont intégrées.

## Statut

**Accepté** par l'auteur le 2026-12-31 (proposé le 2026-12-05). Les mentions sont celles de `0034-media-contrat.md` :

- **[mesuré]** : chiffré sur le Pi ;
- **[écarté]** : essayé ou instruit, puis rejeté, avec la raison ;
- **[conçu]** : non implémenté, à prouver ;
- **[ouvert]** : question sans réponse.

## Contexte

La console multipiste comprend 11 pistes (10 mono et 1 stéréo, extrait de
57,6 s), 11 tranches, 2 groupes, 2 aux, un master, une mesure LUFS et 27
vumètres à LED. Elle doit tourner **en temps réel** sur le kiosque du
Raspberry Pi 3 B+ :

- 4 Cortex-A53 à 1,4 GHz ;
- 905 Mo de mémoire, swap zram zstd ;
- Chromium 156 sous cage/Wayland, GPU VideoCore IV.

**Contrainte de l'auteur, non négociable :** on ne retire rien de la spec et on
ne la change pas. Pas de contournement des étages neutres (refusé le
2026-12-05). Le seul levier admis est de faire **le même calcul, autrement**.

Dès qu'un AudioWorklet existe, Chrome rend **tout** le graphe sur un seul fil,
le « Realtime AudioWorklet thread ». À 48 kHz, un bloc de 128 échantillons
dure **2 667 µs** : c'est le budget.

## Méthode [mesuré]

Le banc est `scripts/bench-pi.mjs` (`npm run bench:pi -- …`). Il arrête le
kiosque, lance Chromium sans écran sur le Pi et le pilote par DevTools, à
travers un tunnel ssh. Le kiosque est relancé quoi qu'il arrive.

### Les modes du banc

| Option                                  | Ce qu'elle mesure                                                                                                       |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| (aucune)                                | console complète : rapport temps audio / temps réel, coupures (`playbackStats`), CPU par fil (`/proc`)                  |
| `--strip wasm`                          | la même, avec les tranches Rust/WebAssembly (`?strip=wasm`)                                                             |
| `--profile`                             | coût unitaire de chaque type de nœud, plus l'inventaire du graphe                                                       |
| `--wasm-poc`                            | tranches natives contre tranches Rust, hors ligne                                                                       |
| `--isolate`                             | chaque worklet, puis les sources, débranchés tour à tour le temps d'une fenêtre ; les câbles sont refaits à l'identique |
| `--isolate --meters`                    | variantes du processeur de crêtes et du dessin, injectées dans la page sans toucher au code livré                       |
| `--candidates`, `--touch`, `--steady N` | séquences de variantes prédéfinies                                                                                      |
| `--rt`                                  | Chromium autorisé à passer son fil audio en temps réel (`prlimit --rtprio`)                                             |
| `--peaks-wasm f`                        | ajoute le noyau Rust SIMD aux variantes                                                                                 |
| `--inject f.js --call expr`             | un script de mesure quelconque dans une page de l'application                                                           |

### Ce que chaque fenêtre relève

- Rapport et coupures.
- **Demande** du fil audio = % CPU / rapport. Un fil saturé plafonne à environ
  98 % : sa charge ne dit pas ce qu'il lui faudrait. **1 point ≈ 26,7 µs par
  bloc.**
- CPU du fil principal.
- Défauts de page majeurs du fil audio.
- Tas JS.
- `MemAvailable`, CMA, BO du GPU, RSS et swap de chaque processus Chromium.
- Les avertissements de la console, pour qu'un repli silencieux ne passe plus
  pour une mesure.

### Bruit [mesuré]

- ±4 points d'une fenêtre à l'autre.
- Dérive montante dans certaines passes (108 → 115). Elle coïncide avec une
  baisse de la mémoire disponible et une montée des défauts majeurs du fil
  audio.
- **Un écart de moins de 4 points sur une seule fenêtre ne compte pas.** Seuls
  les signes constants sur plusieurs passes comptent.

## Mesures

### M1 — Le budget du fil audio, console native, temps réel [mesuré]

| État                                | Demande                                                          |
| ----------------------------------- | ---------------------------------------------------------------- |
| Graphe au silence (sources coupées) | 41–44 %                                                          |
| Musique, vumètres débranchés        | 81–89 %                                                          |
| **Console complète**                | **105–115 %** (rapport 0,86–0,94, 30 à 140 coupures par fenêtre) |

### M2 — Les vumètres, environ 22 points (≈ 590 µs par bloc) [mesuré]

Les variantes reroutent les 27 câbles vers un autre processeur. Valeurs
retenues sur 3 passes :

| Poste                                        | Écart | Temps réel              | Hors ligne (Pi)  |
| -------------------------------------------- | ----- | ----------------------- | ---------------- |
| Nœud et colle des 27 entrées (C++ de Chrome) | E − B | ≈ 5 pts                 | 118 µs (4,4 pts) |
| Lecture des entrées par V8 (JS ou wasm)      | D − E | ≈ 10–12 pts             | 148 µs (5,5 pts) |
| Messages et travail du fil principal         | A − D | ≈ 5 pts (bruité, 0 à 9) | ≈ 25 µs          |

Le compte tombe juste : 87 + 5 + 12 + 5 ≈ 109.

Lecture :

- La partie C++ de Chrome (nœud, sommation, copies) coûte autant en temps réel
  qu'hors ligne.
- **C'est le code exécuté par V8 qui gonfle en temps réel, d'un facteur ≈ 2.**
  La cause n'est pas expliquée (cf. Q1).

### M3 — Le calcul lui-même n'est pas le problème [mesuré]

| Variante (hors ligne Pi, µs par bloc, min sur 4)              | µs      |
| ------------------------------------------------------------- | ------- |
| Sans vumètres                                                 | 99      |
| Worklet vide, 27 entrées branchées                            | 217     |
| T1 à T3 : toucher `inputs[s]`, `inputs[s][c]`, un échantillon | 221–229 |
| Processeur actuel (JS, `explicit`, messages)                  | 390     |
| JS en mode `max`                                              | 335     |
| JS déroulé par 4 (S1), `max`                                  | 323     |
| Noyau Rust SIMD (`f32x4` abs + `pmax`), `max`, messages       | 285     |

- Hors ligne, le noyau Rust SIMD gagne 114 µs.
- **En temps réel, il ne gagne rien** : 99 contre 100, puis 105 contre 107.
- Le coût temps réel de la lecture des 27 entrées vaut environ 10 points quel
  que soit le noyau : il n'est pas arithmétique.

### M4 — Un message coûte ≈ 300 µs dans le bloc qui poste [mesuré]

En moyenne, c'est 25 à 34 µs par bloc. Mais tout part en un coup, une fois
tous les 12 blocs : environ 11 % d'un bloc. Ce pic pèse plus sur le risque de
coupure que sur la moyenne.

### M5 — Le dessin des LED gêne le fil audio sans s'y exécuter [mesuré, headless]

- Vumètres débranchés mais faux messages, les LED dessinent comme en musique :
  **+5 à +7 points** sur le fil audio (même signe sur 3 passes).
- Le fil principal passe de 41 % à 55–63 %.
- Tout branché, dessin neutralisé : de 0 à −6 points sur l'audio.
- La priorité temps réel n'y change rien. La gêne ne vient donc pas de
  l'ordonnancement, mais probablement du cache ou de la mémoire partagés
  (supposé).
- **Mesuré sans écran : non transposable tel quel au kiosque** (cf. D6).

### M6 — Priorité temps réel : sans effet [mesuré]

- Par défaut, le fil est en `TS`, nice 0 (`ulimit -r` = 0).
- Avec `--rt`, il passe bien en `RR 8`.
- La demande ne change pas de façon mesurable : 105–113 contre 108–115.

### M7 — Mémoire [mesuré]

- Les pistes décodées pèsent **≈ 133 Mo** de PCM (57,6 s × 48 kHz × 12 canaux
  × 4 octets).
- C'est de la mémoire anonyme, relue une fois toutes les 57,6 s : la cible
  idéale du zram.
- Une passe :
  - `MemAvailable` passe de 311 à 172 Mo en 2 minutes ;
  - les défauts majeurs du fil audio montent de 0 à 3 500 par 15 s ;
  - la demande dérive vers le haut ;
  - pendant ce temps, le RSS+swap de Chromium **baisse** et le tas JS reste
    stable (22 Mo).
- Une autre passe : tout est stable (`MemAvailable` ≈ 250 Mo, `AnonPages`
  ≈ 410 Mo, 0 défaut) et il n'y a aucune dérive.
- **Aucune fuite n'est reproduite. La marge mémoire de départ varie entre 170
  et 350 Mo**, et sous environ 200 Mo le fil audio relit le swap.

### M8 — L'épisode Rust/WebAssembly des tranches [mesuré]

Commits 1bd34c5, b852b07 et b3ecbd1. Ce qui a été fait :

- la tranche entière en Rust, avec ses rampes (`app/frontend/wasm/strip/`) ;
- une banque de 10 tranches par AudioWorkletNode ;
- une instance wasm partagée par scope, car V8 réserve environ 10 Go
  d'adresses par mémoire ;
- le même son que la tranche native, à 1e-5 près (tests
  `clientMediaWasmStrip.test.ts`).

Résultats :

- Hors ligne sur le Pi : 1 622 contre 3 094 µs pour 11 tranches, soit **×1,9**.
- **En temps réel : aucun gain.** Sans vumètres, 83 contre 81–87 %. Avec, 0,86
  et 0,79 contre 0,91–0,94.
- Au silence, la banque calcule encore : 72 % contre 41 %. Les nœuds natifs
  propagent le silence sans calcul.
- Le premier essai sur le Pi était en fait natif : `strip.wasm` répondait 404,
  car l'`AssetsController` ignorait l'extension `.wasm`. C'est corrigé dans
  f82ee00, et le banc relève désormais les avertissements.

Le hors-ligne du Pi a un coût fixe énorme : 99 µs pour 27 gains, soit 3,7 µs
par gain contre 0,5 à l'unité. **Il ne prédit pas le temps réel.**

### M9 — Le vrai kiosque, poste par poste (2026-12-18) [mesuré]

Banc : `ISOLATE=1 WEB=1 node scripts/bench-pi-charge.mjs` (D6 réalisée :
kiosque relancé avec son port de débogage, fenêtres de 20 s, multipiste
11 pistes). Demande = charge du fil ÷ rapport temps audio / temps réel.

| Fenêtre                                    | Fil qui rend le son | Demande   | Page      |
| ------------------------------------------ | ------------------- | --------- | --------- |
| Vue TV (aucun worklet)                     | sortie              | 73 %      | 1 %       |
| Vue TV, silence                            | sortie              | 25 %      | 2 %       |
| Console web, tout branché                  | worklet             | 161–179 % | 115–139 % |
| — sans vumètres (worklet des crêtes)       | worklet             | 103–112 % | 37–40 %   |
| — sans LUFS / sans détecteur de voix       | worklet             | inchangé  | inchangé  |
| — silence                                  | worklet             | 50–60 %   | 2–31 %    |
| Console web sans AudioWorklet (analyseurs) | sortie              | 127 %     | 91–97 %   |
| — sans analyseurs                          | sortie              | 90 %      | 35 %      |
| — silence                                  | sortie              | 41 %      | 35 %      |

Lecture :

- **Les vumètres font la saturation**, sur les deux fils : ≈ 55 points de
  demande sur le fil du worklet (M2 en comptait 22 sans écran), et ≈ 80
  points sur la page. Le profil de la page est à 58 % dans `(program)`
  (Chromium natif), notre JS ≈ 3 % : ce n'est pas notre code de dessin
  qui coûte, mais ce que Chromium fait des 27 canvas mis à jour.
- **LUFS et détecteur de voix : aucun coût mesurable.**
- **Le fil du worklet coûte en lui-même ≈ 20 points** : même graphe sans
  mesure, 111 % sur le fil du worklet contre 90 % sur le fil de la sortie ;
  au silence, 60 contre 41. Un seul worklet présent suffit à faire passer
  tout le rendu sur ce fil.
- **Reste ≈ 17 points entre la console web et la vue TV** à graphe égal
  (90 contre 73 ; silence 41 contre 25), non expliqués : nœuds en plus,
  concurrence de la page (35 % contre 1 %) sur le L2 partagé (Q1) ?
- Le neutralisateur de dessin du banc ne coupait que `fillRect` et
  `clearRect` : la page restait à 105–115 %. Corrigé (`drawImage`,
  `putImageData` aussi) : le partage entre dessin et messages reste à mesurer.
- **Incident** : deux passes enchaînées de la console web complète ont
  bloqué le pilote `vc4` du noyau (`vc4_overflow_mem_work`, `cage` en
  état D, image figée) : redémarrage du Pi. Le banc vérifie désormais
  `dmesg` avant chaque fenêtre et s'arrête ; `NODRAW=1` pour la console
  web. `CmaFree` tombe à 0–16 Mo dès que les vumètres dessinent.

Deux passes de plus (même jour) :

- **Dessin réellement coupé** (`NODRAW=1` : `fillRect`, `clearRect`,
  `drawImage`, `putImageData`) : la page reste à 109–121 %, et retombe à
  43 % sans vumètres. Ce n'est donc **pas le dessin des canvas** qui coûte à
  la page, mais ce que fait chaque image quand les crêtes arrivent (boucle
  `requestAnimationFrame`, puis style, mise en page et peinture par
  Chromium : `(program)`). Faux messages sans calcul : page 66 %.
- **Page figée** (`NOFRAME=1 NOWORKLET=1 NODRAW=1`, `requestAnimationFrame`
  neutralisé) : page 8–14 % ; graphe seul sur le fil de la sortie **84 %**,
  rapport 1,000 (contre 90 % page vivante, 73 % vue TV) ; silence 36 %
  (contre 41 %, 25 %). La concurrence de la page pèse ≈ 6 points ; il reste
  **≈ 11 points constants** (même au silence) entre la console web et la
  vue TV à graphe égal. Piste : les 25 répartiteurs des points de mesure
  (36 contre 11), restés branchés en amont des analyseurs coupés.

Deux essais du côté de la page (même jour, dessin coupé) :

- **Les textes** (`TEXTS=1`) : 18 éléments changent, surtout les afficheurs
  des vumètres (91 changements en 5 s) et la mesure LUFS (33). Boîtes figées
  (taille fixe, `contain: strict`) : page 110 → 108 % ; textes masqués,
  borne du gain : page 90 %, demande du fil audio 158 → 142 %.
- **La boucle d'images bridée** (`FPS=1`) : 25 images/s → page 93 %,
  demande 151 % ; 15 images/s → page 85 %, demande 147 % (natif : 114 %,
  160 %). La trace (`TRACE=1`) montrait déjà la page à ≈ 14 images/s.

Aucun réglage de la page ne fait tenir la console web : chacun rend 10 à 20
points, quand il en faut ≈ 75. **Le mur est le fil audio** : le graphe seul y
demande déjà 84 à 111 % selon le fil qui le rend.

**Tranches WASM dans le vrai kiosque** (`QUERY=strip=wasm`, même jour) :
demande du fil audio 161–169 % tout branché (natif 162 %), 106 % sans
vumètres (natif 107 %), **87 % au silence** (natif 57 %) : la banque calcule
même sur du silence. M8 confirmé sur l'écran réel : aucun gain.

## Décisions

### D1 — Tranches natives TypeScript par défaut [mesuré]

La banque Rust reste dans le code, derrière `?strip=wasm`. Elle ne devient le
défaut que si un prototype complet (cf. C1) est mesuré **en temps réel** et
fait mieux.

### D2 — Toute décision de performance se prend en temps réel, jamais hors ligne [mesuré]

Le hors-ligne a mal prédit deux fois, pour les tranches Rust puis pour le
noyau SIMD. Il reste utile pour comparer deux processeurs entre eux, jamais
pour décider.

### D3 — Protocole de mesure [mesuré]

- Fenêtres de 15 s, variantes entrelacées (A, X, A, Y, A…), 3 répétitions,
  médiane et étendue.
- Relever par fenêtre `MemAvailable` et les défauts majeurs du fil audio.
  **Une fenêtre avec des défauts majeurs est invalide.**
- Ne pas comparer de valeurs à moins de 4 points d'écart sur une seule passe.

### D4 — Processeur de crêtes réglé « S1 » [mesuré ; écrit le 2026-12-10, temps réel du Pi à remesurer]

Dans `levels.worklet.ts` et `PeakBank.ts` :

- `channelCountMode: "max"` au lieu de `"explicit"`. Un mono arrive à un canal
  et la droite reste à 0, comme aujourd'hui (`if (c >= channels.length)`).
- Boucle à 4 accumulateurs, sans `??`.
- Mêmes maxima sur les mêmes échantillons.

Gain : ≈ 3 points, constant sur 3 passes (−3, −3, −7). Il est petit, mais ne
coûte rien.

Écrit le 2026-12-10, avec deux écarts :

- les `?? 0` restent : la lib compile sous `noUncheckedIndexedAccess`, et leur
  coût est mesuré neutre (mesuré avant le départ de la lib) ;
- `Math.abs(x)` remplace `x < 0 ? -x : x`. V8 le compile sans branchement,
  alors que le ternaire dépend du signe du signal, imprévisible. On garde
  `a > m` et non `Math.max` : un `NaN` reste ignoré.

Hors ligne (Node, x64, 27 entrées) : 20,9 → 5,8 µs par bloc en mono, 24,4 →
13,2 en stéréo, maxima identiques. **Le temps réel du Pi reste à remesurer**
(`bench:pi --isolate --meters`, D3). M3 a montré que l'arithmétique des crêtes
y pèse peu : on attend les ≈ 3 points de S1, pas le gain hors ligne.

**Temps réel du Pi, 2026-12-10** (`bench:pi --isolate --meters`, 20 min
après un déploiement, fenêtres sans défaut majeur, une passe) : le vrai
processeur rend 0,892 (demande 110 %), la variante S1 du banc 0,897
(109 %). Ils sont à égalité : l'écart de ≈ 3 points mesuré avant D4 a disparu.
Le processeur seul coûte ≈ 4 points (processeur vide : 0,909, 106 %). Une
seule passe, sous le seuil de 4 points de D3 : c'est un constat, pas une
décision. La scène complète reste à 0,80 (demande 119 %), comme avant.

### D5 — LED : un canvas 2D par vumètre, sprites et dessin incrémental [conçu]

- Ne repeindre que les segments qui changent.
- Les copier par `drawImage` depuis des barres pré-rendues (« tout allumé »,
  « tout éteint »), au lieu de 31 `fillRect` et `fillStyle` par colonne.
- Garder la garde par signature (`ledSignature`).
- Les positions viennent d'une table calculée par le même `Math.round` que
  `paintLedMeter`, car le pas des segments n'est pas entier.
- `imageSmoothingEnabled = false`.
- Identité de pixels **prouvée par un test** : `getImageData` contre le dessin
  actuel.

Pourquoi : c'est la technique qui fait le moins de travail total. Or le dessin
ne gêne l'audio que par son travail total (M5). Elle ne prend ni mémoire GPU ni
calque, et ne peut pas perdre de contexte.

### D6 — Le banc doit mesurer le VRAI kiosque pour tout ce qui touche au dessin [conçu]

Le banc sans écran n'a ni la rastérisation, ni la sortie audio, ni la taille de
rappel du kiosque. Méthode proposée :

1. Un drop-in **volatil** (`systemctl edit --runtime kiosk`, écrit dans
   `/run`) ajoute `--remote-debugging-address=127.0.0.1
--remote-debugging-port=…` et redémarre le kiosque.
2. Le banc s'attache à la page existante (sans nouvel onglet ni `--mute-audio`),
   injecte son crochet, puis recharge.
3. À la fin : `systemctl revert kiosk`.

Précautions :

- écoute sur 127.0.0.1 seulement, jamais dans l'unité installée ;
- vérifier d'abord que `chromium-kiosk-policy.json` n'interdit pas le
  débogage ;
- relever l'état du GPU (`SystemInfo.getInfo`) ;
- **l'accord de l'auteur est nécessaire** : changement du système, et la TV
  montre la mesure.

### D7 — Objectif déclaré [mesuré]

« Tenir avec marge », c'est une demande ≤ ~85 % et zéro coupure. **Ce n'est pas
atteignable par les vumètres seuls**, puisque sans eux on est déjà à 81–89 %.

Plancher estimé en tranches natives avec un worklet de crêtes à 27 entrées :

| Poste                      | Points          |
| -------------------------- | --------------- |
| Sans vumètres              | 87              |
| Nœud et colle              | +5              |
| Lecture, S1 déduit         | +7 à 9          |
| Messages et dessin allégés | +2 à 3          |
| **Total**                  | **≈ 101–104 %** |

D4 et D5 sont à faire, mais ne suffisent pas.

### D8 — Une cible matérielle par scène [tranché le 2026-12-05]

La spec ne change pas : rien n'est retiré, aucune scène n'est allégée. C'est la
**machine visée** qui dépend de la scène.

| Scène                                                               | Doit tenir sur                   | État                                                                                         |
| ------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------- |
| TV du kiosque (une ou deux sources, dialogue, nuit, LUFS, vumètres) | **Pi 3 B+**                      | Mesuré : fil audio à 16 %, rapport 1,000 ; 0 puis 9 coupures (0,4 s) en 2 × 30 s, à élucider |
| Console multipiste (11 pistes, démonstration)                       | Ordinateur ou tablette récents   | Tient sur le Mac                                                                             |
| Conférence, plateau, podcast (N invités WebRTC, mix-minus)          | La machine de chaque participant | Conçu (`0034-media-contrat.md`)                                                                   |

Pourquoi :

- La console fait partie de `@nodefony/media/web`, qui tourne dans **le
  navigateur de l'utilisateur**. Le Pi 3 n'est que la machine la plus faible du
  projet.
- Sur ce Pi, le plancher de la console complète est de 101–104 % (D7). La seule
  piste pour tenir, le mélangeur tout Rust (C1), coûte plusieurs jours, sans
  garantie de résultat.
- Les produits de ce genre tournent tous sur un ordinateur ou une tablette :
  - Cleanfeed et IPDTL : liaisons radio et télévision dans le navigateur,
    mix-minus ;
  - StreamYard, Riverside, Zencastr : studios de direct et de podcast ;
  - BandLab, Soundtrap : logiciels de musique.

  Le seul cas « petit boîtier », c'est l'écoute TV augmentée (renfort des
  dialogues, mode nuit), qui ne demande qu'une ou deux tranches. Ce relevé est
  fait de mémoire, à sourcer avant la migration de cet ADR.

Mesure de la scène TV (2026-12-05, `npm run bench:pi -- --scene tv`) [mesuré] :

- Conditions : première chaîne de la liste, et le cas le plus lourd. Le dialogue, le
  mode nuit, la coupure des graves, la normalisation et +3 dB sont tous actifs,
  enregistrés d'avance dans le stockage du lecteur. Panneau son fermé, comme
  sur le kiosque.
- Au neutre, le lecteur ne passe pas du tout par Web Audio.
- Résultats :
  - fil audio à 16 % d'un cœur : la marge de calcul est large ;
  - fils vidéo : Media 45-48 %, compositeur 44 % ;
  - rapport temps audio / temps réel 1,000 ;
  - 0 coupure au premier passage, 9 au second (0,4 s).
- Ces coupures ne viennent pas de la charge du fil audio. Hypothèses, non
  vérifiées :
  - l'ordonnancement, puisque le fil est en `TS` face aux fils vidéo (la
    priorité temps réel est à tester ici : elle ne changeait pas le DÉBIT
    (M6), mais elle peut changer la LATENCE) ;
  - un à-coup du flux.

Conséquences :

- Le banc Pi devient un **garde-fou de la scène TV**. Elle doit tenir (zéro
  coupure, rapport ≥ 0,995) après chaque changement de la console ou du moteur.
- La console multipiste sur Pi reste mesurable (`npm run bench:pi`), mais elle
  n'est plus un critère d'acceptation.
- D4, D5, D6 et C1 restent valables, mais ne bloquent plus rien. On les fera
  quand un ticket touchera les vumètres, ou si une cible plus faible apparaît.

### D9 — Le Pi 3 garde la vue TV ; la console web complète vise l'ordinateur [tranché le 2026-12-18]

Après les mesures du vrai kiosque (M9 : huit passes, vumètres, fil du
worklet, textes, boucle d'images, tranches WASM), l'auteur acte que la
console web complète ne vise pas le Pi 3. Elle vise l'ordinateur et le mini
PC ; le Pi 3 garde la **vue TV**, qui tient le multipiste (73 % du fil de la
sortie, aucune coupure). Cela confirme D8 et clôt la demande du 2026-12-05
de faire tenir la console complète sur le Pi 3.

- La spec ne change pas : rien n'est retiré de la console web.
- La vue TV reste le garde-fou du Pi (D8) ; `scripts/bench-pi-charge.mjs`
  la mesure dans le vrai kiosque.
- C1 (le mélangeur dans un seul worklet) reste une piste, sans échéance : à
  reprendre seulement si une cible plus faible que l'ordinateur revient.

## Pistes [conçu], à prouver en temps réel

### C1 — Tout le mélangeur dans un seul worklet Rust

Tranches, sommation des bus, aux, master, crêtes des 27 points et LUFS dans la
même mémoire wasm :

- **plus aucune entrée de mesure** : les ≈ 15 points de colle et de lecture
  disparaissent, les crêtes se calculent là où les échantillons viennent d'être
  écrits ;
- les 30 sorties de la banque actuelle se réduisent à master, solo et aux ;
- estimation : 78–80 % vumètres compris.

**Spéculatif**, pour trois raisons non prouvées :

- le surcoût temps réel du code V8 reste inexpliqué (Q1) ;
- le wasm avec vumètres a fait pire que le natif (Q4) ;
- le coût par port est extrapolé.

### C2 — Étape intermédiaire

Les crêtes des 22 points de tranche calculées dans la banque Rust, et un
worklet de 5 entrées pour les bus et le master. Estimation : 91–95 %, tenable
mais sans marge. Cela suppose `?strip=wasm` par défaut.

### C3 — OffscreenCanvas dans un Worker, en réserve

À ne tenter que si le kiosque réel montre que le fil principal reste le goulot.
Il soulage le fil principal, pas le fil audio, car le travail total ne baisse
pas. Il coûte un isolat V8 de plus, donc plusieurs Mo.

## Écarté

| Piste                                                             | Raison                                                                                                                                                    |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Noyau wasm SIMD pour les crêtes (identique bit à bit, 1,3 Ko)     | **Aucun gain en temps réel** (M3) ; le coût n'est pas arithmétique                                                                                        |
| Priorité temps réel du fil audio                                  | Sans effet mesurable (M6)                                                                                                                                 |
| AnalyserNode lus moins souvent                                    | Crêtes non garanties (une image en retard perd des échantillons), donc hors spec ; aucun gain côté audio                                                  |
| Un nœud par point, ou entrées fusionnées par splitters et mergers | Mesuré pire, hors ligne : 59 et 62 contre 31,6 µs sur Mac                                                                                                 |
| SharedArrayBuffer à la place des messages                         | ≈ 1 point seulement ; exige COOP/COEP sur toute la page                                                                                                   |
| Regrouper les messages                                            | Déjà fait : un message de 64 flottants toutes les 32 ms pour les 27 points                                                                                |
| Contourner les étages neutres (envois à 0 débranchés…)            | **Refusé par l'auteur** (levier 2)                                                                                                                        |
| WebGPU                                                            | Indisponible sur VideoCore IV (pilote vc4, OpenGL ES 2.0) — de mémoire, à confirmer par `chrome://gpu`                                                    |
| WebGL, un canvas pour 27 vumètres                                 | Mémoire GPU (2–3 tampons plein cadre) sur une CMA de 62–75 Mo libres, perte de contexte sous pression mémoire, WebGL 1 seul, identité de pixels à prouver |
| CSS composité (images fixes et fenêtres en `transform`)           | Environ 130 calques, textures prises sur la CMA, flou aux positions fractionnaires ; le fil principal fait encore style et commit                         |
| SVG ou DOM, une LED par élément                                   | Environ 1 500 éléments ; style, peinture et rastérisation à chaque image                                                                                  |

## Questions ouvertes [ouvert]

- **Q1** — Pourquoi le code exécuté par V8 coûte-t-il environ 2× plus en temps
  réel qu'hors ligne ? Hypothèses : code et données froids à chaque réveil, L2
  de 512 Ko partagé, pression mémoire. Pour trancher : `perf stat -t <tid> -e
cycles,instructions,cache-misses` sur le fil audio, pour A, E, D et B (exige
  d'installer `linux-perf` sur le Pi : décision de l'auteur).
- **Q2** — Que contient le plancher au silence (41–44 %, 1,1 ms par bloc) ? Le
  worklet des crêtes y tourne à plein sur des zéros. À mesurer : silence avec
  vumètres coupés, puis avec LUFS coupé.
- **Q3** — L'état réel du GPU du kiosque : rastérisation GPU effective ?
  canvas de moins de 256 × 256 accélérés ?
- **Q4** — Pourquoi la banque Rust avec vumètres fait-elle pire que les
  tranches natives ?
- **Q5** — D'où viennent les défauts majeurs de certaines passes : les PCM
  swappés ? Quel processus consomme la mémoire quand `MemAvailable` chute alors
  que Chromium diminue ?
- **Q6** — Le mélangeur tout Rust (C1) est-il faisable, et que donne-t-il en
  temps réel ?

## Conséquences

- La console multipiste ne tient pas le temps réel sur Pi 3 avec la spec
  complète. Les gains disponibles tout de suite (D4 et D5, ≈ 5 à 8 points) ne
  suffisent pas. **Ce n'est plus bloquant** : sa cible est le navigateur de
  bureau (D8).
- Reste à faire : ajouter la scène TV au banc et prouver qu'elle tient sur le
  Pi.
- Si le multipiste sur Pi redevient un objectif, le prochain pas n'est pas du
  code, mais de la mesure :
  - le banc sur le vrai kiosque (D6) ;
  - le plancher au silence (Q2) ;
  - les compteurs matériels (Q1).

  Ensuite seulement viendra le prototype C1.

- Le banc et ses modes restent dans le dépôt : tout chiffre de cet ADR se
  rejoue.

## Références

- Banc : `scripts/bench-pi.mjs`, `scripts/pi/bench-threads.py`.
- Vumètres :
  - `app/frontend/src/client/media/web/engine/worklets/levels.worklet.ts` ;
  - `engine/taps/PeakBank.ts` ;
  - `ui/LevelFeed.ts` ;
  - `ui/LedMeter.ts` ;
  - `ConsoleMeter.svelte`.
- Tranches Rust :
  - `app/frontend/wasm/strip/` ;
  - `engine/worklets/strip.worklet.ts` ;
  - `console/WasmChannelStrip.ts`.
- Commits : 5585005, 9a4f252 (banc), 1bd34c5, b852b07, b3ecbd1 (Rust), f82ee00
  (`.wasm` servi, `--isolate`).
