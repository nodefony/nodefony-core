# Revue de la D18 (horloge de la régie) — 2026-12-17

Relecture critique de la D18 (`0034-media-contrat.md`), de la veille
(`veille-horloge-2026-12-17.md`), du banc `horloge` et du code concerné,
faite à la demande de l'auteur par un second modèle (Fable), en lecture seule,
sans exécution ni recherche web. Les numéros de ligne renvoient à l'état du
dépôt au commit e01b707. Les points « non vérifié » restent à vérifier ; rien
ici n'est encore appliqué à la D18.

## Verdict : valide avec réserves

Le choix central (cadence = quartz de la carte son, position = temps de régie en images, mélangeur asservi, gestes datés dans le Worker, AFV sur `AudioParam`) est le bon, et aucune alternative ne fait mieux dans un navigateur.
Mais la D18 n'est pas prête à coder : six points de conception manquent ou se contredisent, et trois conclusions du banc sont plus fortes que ce que la mesure permet.

Revue faite en lecture seule, sans exécution ni recherche web : les normes sont jugées de mémoire, « non vérifié » là où je ne suis pas sûr.

## A. Le choix central

**Juste**, pour les raisons 1, 2 et 4 de la D18 (0034-media-contrat.md:3390-3403). La raison 3 (ligne 3396) est à retirer, voir B1.

- **Horloge système maître + rééchantillonnage (vMix)** : moins bon ici. Il faudrait un rééchantillonneur asynchrone de tout le programme dans un worklet, sur un fil audio déjà à 105-115 % sur Pi (0036-media-console-performance-pi.md, M1). Il serait piloté par la même mesure `getOutputTimestamp`, et la page n'a aucune référence externe à suivre.
- **AudioWorklet qui bat le tic** : moins bon. Le fil audio rend par paquets (taille du tampon de l'appareil), donc le battement a la gigue du tampon. Un message coûte ≈ 300 µs sur Pi dans le bloc qui poste (M4), soit 25 par seconde. Le worklet n'a pas `performance.now()` (non vérifié sur le texte de la norme).
- **SharedArrayBuffer écrit par un worklet, lu par le Worker** : pas comme battement (même gigue de paquet, isolation d'origine exigée). À garder en réserve comme détecteur de calage.
- **rAF dans le Worker, `requestVideoFrameCallback`** : liés à l'écran ou à un élément, arrêtés quand l'onglet est caché. Rejetés.

Deux amendements au choix :

1. **Le temps de régie n'est pas le temps du contexte.** Il doit être continu et ne jamais reculer : `régie = temps contexte + décalage`, le décalage étant recalé à chaque reprise. Sinon le timecode recule à la reprise d'un contexte suspendu.
2. **La roue libre doit être un vrai maintien** : horloge système multipliée par la pente apprise, pas l'horloge système brute.

## B. Cas difficiles oubliés ou mal traités

1. **Contexte suspendu : contradiction interne.** La ligne 3396 dit « rien ne part à l'heure sur un programme muet » ; la ligne 3412 dit que le mélangeur continue en roue libre ; le critère dit « geste daté exécuté en roue libre, journalisé ». Il faut trancher.
   - De plus `graphTimeAt` (clock.ts:22-29) extrapole depuis le dernier `performanceTime` : contexte suspendu, il continue d'avancer, puis recule de la durée de la suspension à la reprise (le « saut 6,36 s » du journal d'exemple).
   - Les courbes `AudioParam` déjà posées en temps de contexte deviennent fausses après une suspension : à annuler et reposer au recalage.
   - La prise (capture.ts:899-904, 1097) suppose le temps de contexte continu : dire si elle insère du silence ou reste sur le temps de contexte.

2. **Grille : contradiction réelle.** Le point 1 (3407) déduit la grille de `sampleRate / cadence`. Le code recale l'origine sur la source qui mène (core.ts:303-311, 506) et sur le tic quand l'horloge reprend la main (core.ts:402-403). Le chronogramme (3582) dit « grille calée sur le fichier ». Il y a donc deux grilles : les cases du timecode (fixes) et les cases de sortie (phase flottante).
   - Mon avis : garder « la source mène » (latence nulle, accord son/image de la source ; une grille fixe retarderait l'image de 0 à 40 ms).
   - Définir alors : timecode d'une image de sortie = case de régie la plus proche (± ½ image) ; un fichier se lance sur une frontière de case, les deux grilles coïncident.
   - « La case exacte » ne peut pas être promise pour une source en direct qui mène.

3. **Phase du tic.** `next = host.now()` à la création (core.ts:238) : phase arbitraire. Pendant une transition c'est le tic qui fait les images. Le chronogramme (19,000 ; 19,040…) n'est vrai que si les tics sont phasés sur la grille. Rien ne le dit.
   - Comparer `t ≥ at` sur un temps bruité fait finir la transition une image trop tard une fois sur deux (un tic à 19,9999 donne p = 0,9999).
   - Correction : calculer `p` depuis l'instant de la case (arrondi, comme core.ts:306), pas depuis l'instant brut du tic. Cela rend aussi les images reproductibles en test.

4. **Sauts du rendu (−5 à −29 ms).** Un calage est une perte réelle de temps audio : la correspondance doit sauter, pas glisser.
   - Dans le Worker, le temps de régie ne doit jamais reculer : on le tient jusqu'à ce que la prédiction le rattrape (un tic prolongé, une image répétée).
   - Le glissement est réservé au bruit et à la dérive (moins d'1 ms) : filtre passe-bas sur le décalage.
   - Seuils à fixer d'après le bruit mesuré. Proposition : saut si le résidu dépasse max(3 ms, 4 σ) sur deux relevés ; état RECALAGE et ligne de journal seulement au-delà d'une période, ou sur changement d'état ou de sortie ; en dessous, un compteur (« calages : n/min, total ms »).
   - Sans cela le journal est inondé : un saut par minute au Mac, 30 à 140 coupures par fenêtre sur Pi (M1).
   - Avec un relevé par seconde, un calage est vu jusqu'à 1 s en retard (image jusqu'à 29 ms en avance). Parade sans allocation : comparer `ctx.currentTime` à la prédiction à chaque image côté page, et re-relever aussitôt si l'écart dépasse le tampon.

5. **Deux asservissements pour la même correspondance.** capture.ts:904 a son propre `setInterval` ; le mélangeur aurait le sien. Ils divergeront d'un calage pendant jusqu'à 1 s. Il faut un seul échantillonneur (`IRegieClock`) qui nourrit mélangeur, prise et sources.

6. **Onglet caché : le Worker bat, les images n'arrivent plus.** Les images d'un fichier sont cadencées par un `setTimeout` de la page (video.ts:298-310), bridé à 1/s caché. La D18 laisse croire que caché tout tient. Vrai pour l'état et le son, faux pour l'image d'un fichier.

7. **Gestes datés et Switcher.** Un `auto(at)` futur pose `#auto` (switcher.ts:212-216) : `state.auto` devient vrai dès l'armement, le levier est bloqué (224-225) et tout autre AUTO refusé. Il faut un état « armé » distinct.
   - Il faut une cible nommée : la sortie calée revient vers une source précise, pas vers « le PRÊT du moment ».
   - La prise doit être datée `at + durée`, pas l'instant du tic (switcher.ts:269, 355).
   - Règles à écrire : coupe manuelle avant l'échéance, changement de PRÊT, changement de durée pendant l'armement.

8. **AFV programmé contre le reste.** `afv` et `mute` partagent `gate.gain` (ChannelStrip.ts:493-500). `setValueCurveAtTime` interdit tout autre évènement dans son intervalle, donc un mute pendant la courbe lève une exception ou la coupe.
   - `rampTo` appelle `cancelAndHoldAtTime` (Ramp.ts:38-46), absent de Firefox et objet du ticket Chromium déjà ouvert.
   - `follow.ts:55-57` continuera d'envoyer un gain à chaque état et cassera la courbe : à suspendre pendant un geste daté.
   - Fondu au noir simultané : le gain est un produit (switcher.ts:107-109) ; courbe produit calculée à l'armement, ou deux gains en série.

9. **Changement de sortie, Bluetooth.** Le `sampleRate` du contexte ne change pas (le navigateur rééchantillonne), mais `outputLatency` bouge. `graphTimeAt` lit `outputLatency` à un autre moment que le couple horodaté (clock.ts:21-27) : une marche fantôme est possible.
   - La D18 doit nommer deux lectures de la même horloge : trame calculée (prise, `AudioParam`) et trame entendue (sortie d'image, MTC, affichage de l'écart).
   - Écouter `statechange` et `sinkchange` pour déclencher le recalage.

10. **Plusieurs sorties son.** Les bus secondaires passent par `MediaStreamAudioDestinationNode → <audio> → setSinkId` (AudioOutputs.ts:13) : autre quartz, latence et compensation propres au navigateur (non vérifié). Ils ne sont pas à l'échantillon ; à dire à l'écran. Le LTC va sur `ctx.destination` seulement.

11. **Sources en direct.** Il manque un retard son/image réglable par source (toute régie en a un). Le micro d'une webcam entre par un tampon du navigateur dont le comportement en dérive n'est pas mesuré.

12. **Heure du jour.** `performance.timeOrigin + performance.now()` (mixer.worker.ts:19) n'est pas l'heure du jour : horloge monotone, non recalée par NTP (non vérifié sur chaque navigateur). Lire `Date.now()`.
    - « Se recale doucement » (3570) contredit « cadence = carte son ». Faire comme les générateurs : recalage au départ, puis sur ordre ou hors antenne ; écart affiché ; pas de glissement continu par défaut.

13. **29,97 et autres cadences.** La séquence 8 008 pour 5 images ne vaut qu'à 48 kHz ; à 44,1 kHz la période est de 100 images. Ne pas coder de séquence : case = `floor(échantillons × num / (den × sampleRate))`.
    - Le drop frame (sauter les numéros 00 et 01 à chaque minute sauf les multiples de 10) ne touche que l'affichage. Rien n'est dit sur 23,976, 50, 59,94.
    - MTC ne code que 24, 25, 29,97 DF, 30, et le récepteur a deux images de retard, à compenser.

14. **Époque commune page / Worker.** Tout repose sur l'égalité des deux `timeOrigin` (mixer.ts:152-153, mixer.worker.ts:19). Vrai dans Chrome, je crois (non vérifié) ; Safari et Firefox arrondissent `performance.now()` à 1 ms. À mesurer par aller-retour de messages.

15. **Safari.** `ctx.outputLatency` est lu sans garde (clock.ts:27) alors qu'AudioSession.ts:32 le type optionnel. S'il manque, `graphTimeAt` rend NaN. Présence dans Safari : non vérifié. Minuteurs de Worker cachés dans Safari : non mesuré.

16. **Enchaînement « zéro échantillon de silence »** (3555). `play(atContextTime)` est précis au bloc de 128 trames (source.ts:152-153). La fin du son d'un MP4 n'est pas la fin de l'image (amorce et bourrage AAC). Promesse à ramener à « ≤ 1 bloc » ou à concevoir à part.

## C. Faisabilité et risque

| Point                                     | Faisabilité               | Risque                                                                                                                                                    |
| ----------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Horloge unique + asservissement (étape 2) | sûre                      | moyen : B1, B4, B5 à écrire avant                                                                                                                         |
| États et journal                          | sûrs                      | faible, si un calage n'est pas un état                                                                                                                    |
| Gestes datés (étape 3)                    | sûrs sur le principe      | moyen : B2, B3, B7 ; API du Switcher à revoir                                                                                                             |
| AFV programmé                             | sûr pour mix et dip seuls | moyen : B8                                                                                                                                                |
| Sortie calée, LANCER                      | sûrs après l'étape 3      | faible                                                                                                                                                    |
| LTC en sortie                             | probable                  | il faut une voie libre : rien à essayer sur la sortie stéréo du Mac                                                                                       |
| MTC                                       | probable                  | Web MIDI dans un Worker non vérifié ; depuis la page il faut programmer en avance, donc pouvoir rappeler les messages (`MIDIOutput.clear()`, non vérifié) |
| Timecode en entrée                        | difficile                 | un worklet de plus sur Pi                                                                                                                                 |
| Ponts serveur ArtTimeCode, OSC            | faisables à l'image près  | la milliseconde est hors de portée via WebSocket puis UDP                                                                                                 |
| Second écran                              | à part                    | une fenêtre ouverte par la page partage probablement son fil principal (non vérifié)                                                                      |

**Trop ambitieux ?** Non pour les étapes 1 à 3, qui sont le cœur et tiennent. Oui si le tableau des usages (3542-3565) vaut promesse : enchaînement, REC à un timecode, fichier qui suit un LTC sont chacun un chantier. Les marquer « permis par D18, décidés à part ».

Découpage conseillé de l'étape 2 :

- **2a** : `IRegieClock` seul, qui nourrit prise, source et mélangeur, sans changement de comportement (les bancs de prise restent verts).
- **2b** : états, journal, fil de temps.

## D. Validité des mesures

1. **Les sauts sont peut-être un artefact du banc.** Le banc ouvre le contexte en `latencyHint: "interactive"` (horloge.page.ts:122 ; latence de base 5,33 ms). La session de la lib ouvre en `"playback"` (AudioSession.ts:79). Ce n'est pas le même tampon, donc pas le même risque de calage. « 5-6 sauts en 5 min » n'est pas transposable à la console. À refaire avec le contexte de la console, puis dans l'app réelle.

2. **Les deux séries ne sont pas indépendantes.** « Aux mêmes instants sur les deux trames, donc ce n'est pas le relevé » (3667-3673) : dans Chrome les deux dérivent des mêmes compteurs du fil de rendu (je crois, non vérifié). L'interprétation « le rendu cale » reste plausible, mais la preuve manque : son continu enregistré en boucle, ou compteur de coupures du navigateur.

3. **−12,9 ppm et +11,7 ppm ne mesurent pas « ± 12 ppm ».** Deux séries du même quartz contre la même horloge, de signes opposés : c'est le plancher d'incertitude (≈ 7 ms d'écart sur 287 s). Le signe et la valeur de la dérive sont inconnus ; « 45 ms/h » (3662-3666) n'est pas établi.
   - Le seuil de 5 ms (horloge.page.ts:55) laisse passer les petits calages (un bloc de 2,67 ms, un tampon de 5,33 ms) dans la pente « hors sauts ».
   - `currentTime` avance par paquets de la taille du tampon : son bruit est du même ordre que le seuil.
   - Méthode : pente robuste par segment entre sauts (Theil-Sen ou pente commune), 30 min au moins, résidus publiés.

4. **Bridage à 1/min : vrai pour une page muette seulement.** Le banc joue un `ConstantSourceNode` à 0 (horloge.page.ts:125). Chrome exempte du bridage renforcé une page qui a émis du son audible récemment (non vérifié sur la doc Chromium à jour). « Pire 58,5 s » est le pire cas d'une régie muette. La conclusion (pas de geste daté sur un minuteur de page) tient quand même : 1/s suffit à la condamner.

5. **Phases non contrôlées.** « Caché par moments, fenêtres de l'auteur devant » : les colonnes visible / caché sont mêlées, et l'étiquette est celle de l'instant de l'armement (horloge.page.ts:227).

6. **Le Worker mesuré est oisif** (horloge.worker.js). Ses 3,3 ms ne disent rien du Worker du mélangeur qui dessine en WebGL et reçoit des images. `lateTicks` du vrai mélangeur est relevé (horloge.page.ts:277) mais absent du tableau de la D18.

7. **À mesurer en plus.** Bruit du couple `getOutputTimestamp` (résidus), écart d'époque page / Worker, `outputLatency` dans le temps (Bluetooth), Pi HDMI, Safari, charge réelle.

Autres perturbations du banc : voir G4.

## E. Erreurs de fait

- **« Trois états, le vocabulaire du PTP »** (3412) : mal attribué. Locked / Holdover / Freerun est le vocabulaire des horloges de synchronisation de réseau et des équipementiers (la veille cite Juniper). IEEE 1588 définit des états de port (LISTENING, MASTER, SLAVE, UNCALIBRATED…). Écrire « vocabulaire des horloges asservies ».
- **BT.1305** : c'est la recommandation du son embarqué dans l'interface numérique SD (équivalent SMPTE 272M). Le chiffre 1 920 et la séquence 8 008 pour 5 y figurent, je crois, mais ce n'est pas la norme du rapport son/image ; AES11 et SMPTE 272M/299M sont plus justes (non vérifié sur le texte).
- **AES11** : n'impose pas que la référence audio soit verrouillée à la vidéo ; elle dit comment la verrouiller quand une référence vidéo existe. Nuance à corriger dans la veille.
- **BT.1359-1** : +45 / −125 ms (détection), +90 / −185 ms (acceptation), positif = son en avance. Conforme à ma mémoire ; non relu.
- **EBU R 37** : +40 / −60 ms en fin de chaîne, conforme à ma mémoire. Je crois qu'elle donne aussi +5 / −15 ms par étage, non vérifié ; ce serait le bon chiffre pour une régie.
- **SMPTE RP 168**, **ST 2059-1/-2**, **ST 2110-10**, **gPTP = 802.1AS**, **Milan / CRF**, **Dante PTPv1 natif et PTPv2 en AES67**, **OpTimeCode 0x9700**, **timetag OSC (NTP 64 bits, 1 = immédiat)**, **LTC 80 bits**, **MTC 8 quarts d'image = 2 images** : conformes à ma mémoire.
  - « ArtTimeCode depuis Art-Net 3 » : non vérifié.
  - Beaucoup de récepteurs OSC ignorent les timetags (non vérifié).
- **sACN** : son paquet de synchro n'est pas un timecode. Hors sujet à l'étape 7, ou à justifier.
- **Web MIDI « Chrome et Edge, pas Safari »** : Firefox l'a aussi (avec permission), je crois. Mineur.
- **Arithmétique** : 1 764 à 44,1 kHz, 2,7 ms le bloc, 12 ppm ≈ 43 ms/h, les valeurs du chronogramme (0,998 / 0,063 / 0,707) sont justes.

## F. À changer dans la D18 avant de coder (par priorité)

1. **Définir le temps de régie** : continu, monotone, = temps de contexte + décalage recalé. Trancher 3396 contre 3412. Dire ce que deviennent les courbes posées et la prise à la reprise (clock.ts:22-32, capture.ts:899-904, 1097).
2. **Lever la contradiction de grille** (3407 contre 3582, core.ts:303-311, 402-403, 506). Deux grilles nommées, règle de correspondance, tics phasés (core.ts:238, 409), `p` calculé à l'instant de la case.
3. **Un seul échantillonneur** : `IRegieClock` remplace le minuteur de capture.ts:904 et le `graphTimeAt` appelé par image (source.ts:372). Il sert mélangeur, prise et sources.
4. **Spécifier l'asservissement** : saut pour un calage, glissement pour le bruit, temps jamais en arrière dans le Worker, seuils chiffrés, sentinelle sur `currentTime`, calage = compteur et non état.
5. **Refaire le banc sur le vrai contexte** (`"playback"`, son audible, résidus) et corriger les trois conclusions 3662-3682 : ± 12 ppm, « le rendu cale », « 60 ms en 5 min ».
6. **API des gestes datés** : état « armé » distinct de `#auto` (switcher.ts:124, 212-216), cible nommée, annulation, prise datée `at + durée` (switcher.ts:269), conflits avec les gestes manuels.
7. **AFV programmé** : règle avec mute (ChannelStrip.ts:493-500), fondu au noir, `follow.ts:55-57` suspendu, annulation sans `cancelAndHoldAtTime`.
8. **Deux lectures de l'horloge** (calculée, entendue), garde sur `outputLatency` (clock.ts:27), écouteurs `statechange` et `sinkchange`.
9. **Dire ce qui s'arrête onglet caché** (video.ts:298-310) et que 1/min ne vaut que page muette.
10. **Heure du jour** : `Date.now()`, recalage par à-coup commandé, pas de glissement continu (3570).
11. **Cadences** : formule entière générale, portée du drop frame, cadences non couvertes, compensation MTC de deux images.
12. **Corriger E** (vocabulaire PTP, BT.1305, AES11, sACN). Ramener le tableau des usages à « permis, décidés à part » ; enchaînement à ≤ 1 bloc (source.ts:152).
13. **Scinder l'étape 2** en 2a et 2b ; retirer « sûr » des gestes datés et de l'AFV tant que 6 et 7 ne sont pas écrits.

## G. Performance et mémoire

Aucun coût ci-dessous n'est mesuré : ce sont des lectures du code et des ordres de grandeur.

### G1. Coût de chaque élément

| Élément                          | Fréquence            | Fil audio                                                                                                                            | Autres fils                                                                                                                                                     | Jugement                                                                                              |
| -------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Correspondance vers le mélangeur | 1/s                  | rien (`getOutputTimestamp` est lu sur la page ; verrou partagé avec le rendu : non vérifié)                                          | un objet horodaté et un `postMessage` ; coût page vers Worker sur Pi non mesuré, M4 (300 µs) vaut pour le fil audio                                             | négligeable                                                                                           |
| Asservissement dans core.ts      | par tic (25/s)       | rien                                                                                                                                 | une multiplication-addition sur 3 nombres, plus un maximum                                                                                                      | zéro allocation si ce sont des variables du module                                                    |
| Gestes datés                     | par tic              | rien                                                                                                                                 | une comparaison sur une file bornée de nombres                                                                                                                  | nul                                                                                                   |
| État pendant une transition      | par tic              | rien                                                                                                                                 | aujourd'hui un objet de 11 champs (switcher.ts:297-311, 378-382), plus une enveloppe et un clone (mixer.worker.ts:50), plus `rampTo` par tranche (follow.ts:55) | la D18 peut supprimer ce coût : état envoyé à l'armement et à la prise, la page calcule `p` elle-même |
| AFV sur `AudioParam`             | 1 par geste          | gain calculé par échantillon pendant la courbe, en natif ; coût sur Pi non vérifié, probablement quelques µs par bloc et par tranche | un `setValueCurveAtTime` par tranche                                                                                                                            | mieux qu'aujourd'hui (25 évènements d'automation par seconde et par tranche)                          |
| LTC en worklet                   | par bloc (375/s)     | calcul ≈ 1-2 µs au Mac (estimé) ; sur Pi le coût fixe d'un processeur domine, estimé 20 à 100 µs soit 1 à 4 points, non vérifié      | —                                                                                                                                                               | sur Pi 3 déjà à 105-115 %, toute addition coupe                                                       |
| MTC                              | 100 messages/s       | rien                                                                                                                                 | 100 appels `send` par seconde ; coût non mesuré                                                                                                                 | faible au Mac, à mesurer sur Pi                                                                       |
| Journal                          | rare                 | rien                                                                                                                                 | anneau borné de nombres, mis en texte à l'affichage                                                                                                             | nul                                                                                                   |
| Fil de temps, tuile              | 1/s, plus les images | rien directement (mais M5 : un dessin gêne le fil audio de 5 à 7 points sur Pi)                                                      | voir ci-dessous                                                                                                                                                 | à mesurer dans l'app                                                                                  |
| Alertes avec anti-rebond         | 1/s                  | rien                                                                                                                                 | évaluées dans le calcul 1/s, par dates, sans minuteur par alarme                                                                                                | nul                                                                                                   |

- **Courbes AFV** : deux `Float32Array(65)` statiques (sin, cos) suffisent pour le mix (erreur d'interpolation ≈ −82 dB), deux de plus pour le dip. Le navigateur copie la courbe (AudioGraph.ts:112), donc aucune allocation côté lib par geste.
- **LTC, même calcul autrement** : le signal pré-calculé hors du fil audio, par seconde, joué par des `AudioBufferSourceNode` programmés à `start(at)`. Zéro JS dans le fil audio, calé à l'échantillon. À comparer au worklet en temps réel (règle D2 de l'ADR perf). Entrée chargée à la demande ; le réglage Pi reste dans l'app.
- **MTC** : réutiliser un `Uint8Array(2)` (`send` copie sa séquence, je crois, non vérifié).
- **Timecode à l'image sans boucle** : la piste (3537-3540) tient si l'animation est une translation d'une bande de 25 valeurs pré-dessinées en `steps(25)`, rephasée une fois par seconde. Elle ne tient pas si elle anime un compteur ou un `content` : style et dessin sur le fil principal à chaque pas.
  - Sur Pi (compositing peut-être logiciel, M5, et la leçon des vumètres CSS) : non vérifié, à mesurer dans le vrai kiosque (D6 de l'ADR perf).
  - La lib doit offrir la granularité (image ou seconde) ; le choix Pi se fait dans l'app.

### G2. Allocations et fuites

Allocations par image, existantes et que la D18 peut retirer :

- `getOutputTimestamp()` rend un objet neuf à chaque appel. Il est appelé par `graphTimeAt` (clock.ts:21) deux fois par image de fichier (video.ts:227 et 305 via source.ts:372) et une fois par image de prise (capture.ts:781, 919). Avec `IRegieClock`, le chemin chaud devient une multiplication-addition sur le couple en cache.

Risques de la D18 telle qu'écrite :

- objet de correspondance par message : 1/s, acceptable, arguments à plat ;
- état du Switcher par tic de transition : voir G1 ;
- chaîne de timecode formatée par image : à interdire, texte une fois par seconde ;
- `Date` : une lecture de `Date.now()` par seconde au plus ;
- objets `anchor` recréés (source.ts:354, 532, 646) : par message, pas par image, acceptable.

À annuler ou rendre :

- le minuteur de l'échantillonneur ;
- les écouteurs `statechange` et `sinkchange` (celui d'AudioSession.ts:123 est anonyme et jamais retiré, existant) ;
- la file des gestes armés, à l'arrêt du cœur ;
- les courbes posées, à l'annulation, au retrait d'une tranche, à la fermeture ;
- les messages MIDI programmés ;
- le nœud LTC et ses tampons ;
- les écouteurs de la seconde fenêtre.

Files à borner : gestes armés (8 par exemple), journal (256), messages MIDI en avance.

### G3. Le tic du Worker

Le garder : `setTimeout` à 40 ms, non bridé (mesuré au Mac, Chrome), 3-5 ms de retard systématique sans conséquence puisque la position se calcule depuis la case.

- Le phaser sur la grille de régie (B3).
- Les alternatives sont rejetées en A.
- À vérifier : Worker caché dans Safari, et gel ou déchargement d'onglet par Chrome (économiseur de mémoire ; une page qui joue du son en est exemptée, je crois, non vérifié).

### G4. Le banc perturbe-t-il ?

Peu, mais :

- trois boucles tournent ensemble (tic de page, Worker de tic, mélangeur WebGL avec un AUTO toutes les 4 s) : pas de mesure isolée ;
- les tableaux grossissent (`push`, ≈ 15 000 nombres par phase en 10 min, horloge.worker.js:14 et horloge.page.ts:185) : ramasse-miettes possible dans le fil mesuré ; préallouer un `Float64Array` ;
- le défaut principal reste la représentativité (D1, D4, D6).

Conformément à la leçon passée : tout chiffre se confirme dans l'app (`consoleTake.mjs --no-debugbar --trace`).

### G5. Budget D13

`web/mixer` est à 8 Ko, « peu de marge » (0034-media-contrat.md:3700) ; je n'ai pas relevé la marge exacte.

- Estimation non mesurée : asservissement ≈ 0,3-0,5 Ko, gestes datés (file, annulation, protocole, API) ≈ 0,4-0,7 Ko, en taille compressée. Cela ne tiendra probablement pas.
- Proposition : `IRegieClock` (échantillonneur, états, journal) dans une entrée à part côté page, partagée par prise, source et mélangeur. Dans `web/mixer`, seulement les trois nombres de la correspondance et la file des gestes. LTC et MTC dans leurs propres entrées.
- Tout relèvement se demande à l'auteur, mesure en main.

### Mesures de perf à faire, par priorité (Mac et Pi 3)

Avant l'étape 2 (le « avant ») :

1. **Charge du fil audio, console réelle, par bloc.** Critère après l'étape 2 : écart ≤ bruit de mesure (± 2 points sur Pi selon le protocole D3, ≈ 53 µs) ; coupures par fenêtre non augmentées.
2. **Allocations par image**, trace mémoire de l'app, une tranche fichier et une prise en cours. Critère après : zéro appel à `getOutputTimestamp` hors de l'échantillonneur ; pente du tas ≤ celle d'avant.
3. **Banc horloge refait** : contexte `"playback"`, son audible, 30 min, Mac puis Pi HDMI. Critères : bruit du couple (résidu p99) publié ; dérive donnée avec son incertitude ; calages comptés.
4. **Retard des tics du vrai mélangeur** (`lateTicks` sur `ticked`), deux sources 1080p. Critère après : pas plus de tics en retard ; p99 ≤ 5 ms au Mac ; Pi : valeur relevée, pas de seuil pris sur le Pi.
5. **Écart d'époque page / Worker** : Chrome, Safari, Pi. Critère : ≤ 1 ms, sinon étalonnage par aller-retour.

Après l'étape 2 :

6. **Coût de la correspondance** : temps du gestionnaire sur la page et le Worker. Critère : ≤ 0,1 ms au Mac, ≤ 1 ms sur Pi, une fois par seconde, zéro message vers le fil audio.
7. **Messages par seconde pendant une transition.** Critère après l'étape 3 : au plus 2 messages d'état par geste daté (armement, prise), contre 25 par seconde aujourd'hui.
8. **AFV programmé** : charge du fil audio pendant un AUTO de 1 s, 4 tranches qui suivent, Pi. Critère : ≤ +1 point pendant la courbe, zéro après ; aucun évènement d'automation résiduel.
9. **Fin de transition** : sur la case de la dernière image, 100 sorties calées, visible et caché. Critère : 100 sur 100 sur la case ; courbe du son à 0 échantillon de `at`.
10. **Fil de temps à l'image** dans l'app réelle. Critères : au Mac, aucun style ni dessin sur le fil principal entre deux secondes (trace) ; sur le kiosque Pi, fil audio ≤ +1 point, sinon l'app règle « à la seconde ».
11. **Fuites** : 50 cycles ouvrir / fermer la console, plus 200 gestes armés puis annulés. Critère : tas, nombre d'écouteurs et de minuteurs revenus à l'état initial.
12. **Taille** : `web/mixer` et la nouvelle entrée. Critère : sous budget, ou relèvement demandé avec le chiffre.
