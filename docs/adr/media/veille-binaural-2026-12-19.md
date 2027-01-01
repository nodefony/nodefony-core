---
title: "Veille — le rendu binaural de la lib (2026-12-19)"
lang: fr
publish: false
tags: [media, veille]
---

# Veille — le rendu binaural de la lib (2026-12-19)

Pour l'ADR `0034-media-contrat.md`, D22. Code des moteurs lu dans les dépôts
officiels (branche principale, le 2026-12-19) ; textes de licence lus dans les
fichiers et sur les pages des ayants droit. [V] lu, [NV] non lu dans une source
première, [M] mesuré ici, [C] calcul, [A] choix de la lib.

## 1. Le panoramique HRTF des navigateurs : un seul algorithme, trois moteurs

Chromium (`third_party/blink/renderer/platform/audio/hrtf_panner.cc`,
`hrtf_elevation.cc`, `delay.cc`, `modules/webaudio/panner_handler.cc`,
commit `d8c4ec2ad617` du 2026-12-02) [V] :

- Position lue **une fois par bloc de 128 trames**, même automatisée :
  « Sample-accurate (a-rate) HRTF panner is not implemented, just k-rate. Just
  grab the current azimuth/elevation and use that. »
- Fondu **linéaire** entre deux jeux de noyaux : `fade_frames = SampleRate() <=
48000 ? 2048 : 4096` (« around 45 milliseconds »). Un changement reçu pendant
  un fondu est ignoré : « If we're in the middle of a transition, then we wait
  until it is complete before initiating a new transition. » Le noyau saute
  ensuite à l'indice courant, sans les positions intermédiaires.
- Indice d'azimut arrondi vers le bas, aucun mélange de noyaux au rendu ;
  `azimuth_blend` n'interpole que les retards.
- Le convolveur repris au début d'un fondu sort d'abord un état périmé (commit
  `d8c4ec2` : « blends in a convolver with stale history, which changes the
  output by up to 0.07 »).
- Retard interaural interpolé (`std::lerp`) mais appliqué par bloc :
  `SetDelayFrames` puis `ProcessKRate`, « optimized for the case where the
  delay time is constant for the current render » — un escalier, une marche
  par bloc.
- Données : `resources/Composite.wav`, moyenne de réponses IRCAM LISTEN, 15° en
  azimut interpolés par 8 (192 noyaux, 1,875°), 10 élévations de −45° à +90°
  sans interpolation, 256 trames à 44,1 kHz. **Aucun fichier de licence dans
  le dossier** (README : la recette `sox` seule).

WebKit (`Source/WebCore/platform/audio/HRTFPanner.cpp`) [V] : même algorithme
(Blink en descend), même fondu, même attente, même `processKRate` ; l'élévation
est comparée en valeur brute — toute variation lance un fondu entre noyaux
identiques (ce que Chromium a corrigé le 2026-12-02, ticket 592282154).

Gecko (`dom/media/webaudio/blink/HRTFPanner.cpp`, « originally borrowed from the
Blink Web Audio implementation ») [V] : même fondu et même attente ; seule
différence, le retard est calculé par échantillon **pendant** un fondu.
Données, commentaire de `IRC_Composite_C_R0195-incl.cpp` : « This sample data
has been granted to the Public Domain » — l'auteur de cette mise au domaine
public n'est pas nommé ; aucune page IRCAM ne la confirme [NV].

`node-web-audio-api` : HRTF d'un autre sujet (IRC_1003), changement de filtre
sans fondu (vu en test, `clientMediaSpatial.test.ts`) [M].

## 2. Ce que la spécification exige

W3C Web Audio API (Editor's Draft et WD 1.1 du 2026-09-22) [V] :

- « If the panningModel is "HRTF", the setting of the automationRate for any
  AudioParam of the PannerNode is ignored. […] In this case, the AudioParam
  behaves as if the automationRate were set to "k-rate". » (§ automationRate
  constraints)
- §6.3.2 : « This requires a set of HRTF […] impulse responses recorded at a
  variety of azimuths and elevations. The implementation requires a highly
  optimized convolution function. » — rien sur la continuité en mouvement.
- `DelayNode.delayTime` est a-rate : « output(t) = input(t - delayTime(t)) ».
- `ConvolverNode` : « If the buffer is set to an new buffer, audio may glitch.
  If this is undesirable, it is recommended to create a new ConvolverNode to
  replace the old, possibly cross-fading between the two. » ; « The channel
  count cannot be greater than two ».
- Historique : issue #837 (close en 2016), « Chrome doesn't make the HRTF panner
  a-rate. We have no current plans to do so. » ; « an a-rate HRTF is about 30
  times more complex ».

Tickets : Mozilla 924291 (« glitches when changing panner->listener
direction », ouvert depuis 2013, P4) ; WebKit 76470 (origine du fondu, 2012) ;
Chromium : rien trouvé sur le mouvement en azimut [NV].

## 3. Mesures dans Chrome (Mac, 2026-12-18 et 19)

Clics : dérivée seconde rapportée à celle d'un sinus, rotation 0 → 90° [M].

| Rendu                                        | 250 Hz    | 1 kHz       | 4 kHz       |
| -------------------------------------------- | --------- | ----------- | ----------- |
| `PannerNode` HRTF qui bouge (45 à 1800 °/s)  | × 48 à 97 | × 5,7 à 7,7 | × 1,2 à 1,7 |
| Deux `PannerNode` immobiles en fondu cosinus | ≤ × 1,04  | ≤ × 1,04    | ≤ × 1,04    |

Creux de niveau pendant le fondu de deux `PannerNode` immobiles (dB) [M] —
deux HRIR complètes, aux retards interauraux différents, sommées : un peigne.

| Pas | 1 kHz | 4 kHz | 8 kHz | 12 kHz |
| --- | ----- | ----- | ----- | ------ |
| 2°  | 0,14  | 0,39  | 1,02  | 6,17   |
| 5°  | 0,25  | 0,84  | 4,49  | 6,35   |
| 10° | 0,69  | 3,27  | 11,24 | 11,32  |
| 15° | 1,35  | 5,41  | 15,05 | 16,52  |

Coût : `OfflineAudioContext` 48 kHz, 20 s de bruit, meilleur de 3, en % d'un
cœur (temps de rendu / durée du son) ; réponses de 256 prises ; Mac, charge
vérifiée [M].

| Sources | `PannerNode` fixe | `PannerNode` qui bouge | B au repos | B en fondu | C (ordre 3) | C en rotation |
| ------- | ----------------- | ---------------------- | ---------- | ---------- | ----------- | ------------- |
| 1       | 0,14              | 0,86                   | 0,27       | 0,49       | 1,80        | 3,06          |
| 7       | 0,74              | 5,76                   | 1,66       | 3,26       | 3,18        | 4,23          |
| 18      | 1,86              | 14,67                  | 4,19       | 8,54       | 5,30        | 6,49          |

B : par source, un `ConvolverNode` stéréo (HRIR sans retard) et deux
`DelayNode` en rampe ; deux convolveurs pendant un fondu. C : encodage de
chaque source en 16 `GainNode`, rotation en matrice de gains par blocs (rampes),
décodeur de 8 `ConvolverNode` stéréo (une paire de canaux ambisoniques par
convolveur, comme Omnitone). Un encodeur en `AudioWorklet` (une seule
multiplication matrice par échantillon) coûterait moins que 16 nœuds par
source [C, non mesuré].

## 4. Les méthodes que la pratique emploie

**1. HRIR directe, retard interaural à part.** Retirer le retard des réponses
(phase minimale ou alignement en temps), le rendre par une ligne à retard qui
varie à chaque échantillon, fondre ou interpoler des filtres alignés. 3D
Tune-In : « ITDs have been previously removed from each HRIR, in order to
reduce comb filtering effects » (PLOS ONE, 2019) [V] ; SoundScape Renderer :
fondu cosinus trame à trame [V] ; Steam Audio : interpolation bilinéaire du
log-module et de la phase déroulée [V] ; SAF : « applying interpolation gains
to the HRTF magnitudes and HRIR inter-aural time differences (ITDs)
separately » [V]. Arend et al., IEEE/ACM TASLP 31 (2023) : l'alignement en
temps améliore fortement l'interpolation ; erreur résiduelle côté
contralatéral [V, résumé]. Hoffmann et Møller, JAES 53(12), 2005 (audibilité
de la commutation) [NV].

**2. Enceintes virtuelles + VBAP.** Gains seuls, donc pas de clic ; mais une
source entre deux enceintes est la somme de deux HRIR aux retards différents :
le peigne mesuré au §3, permanent [C].

**3. Ambisonie + décodeur binaural fixe.** La scène est encodée en (N+1)²
canaux ; un décodeur fixe la rend aux deux oreilles ; tourner la scène est une
matrice de gains. Moindres carrés simples : « a severe spectral roll-off
towards higher frequencies for low Ambisonic orders » ; MagLS : ignorer la
phase interaurale au-dessus d'une fréquence de coupure, « as low as 2 kHz for
most signals » (Schörkhuber, Zaunschirm, Höldrich, DAGA 2018) [V]. Engel,
Goodman, Picinali, Acta Acustica 6 (2022) : neuf prétraitements comparés,
MagLS bien placé [V, résumé]. Zaunschirm et al., JASA 143(6), 2018
(alignement en temps) [NV].

**Pratique des produits.** Tête suivie : rotation d'une scène ambisonique devant
un décodeur fixe — Resonance Audio (« rotate the sphere of sound in the
opposite direction of the user's head movement », décodeur de YouTube VR),
YouTube (premier ordre, AmbiX), Omnitone, IEM SceneRotator, SPARTA AmbiBIN [V].
Resonance rend le 5.1/7.1 en plaçant des objets aux angles des enceintes, puis
en « Third Order Ambisonics, over a virtual array of 26 loudspeakers arranged
in a Lebedev grid » [V]. Sources précises en mouvement : méthode 1 (Steam
Audio, 3D Tune-In, SSR).

## 5. Implémentations libres

| Projet                   | Méthode                             | Licence                        |
| ------------------------ | ----------------------------------- | ------------------------------ |
| Resonance Audio          | ordre 3, filtres SH tirés de SADIE  | Apache 2.0                     |
| Omnitone (Web Audio)     | ordres 1 à 3, `ConvolverNode`       | Apache 2.0                     |
| Steam Audio              | HRIR directe interpolée ; ambisonie | Apache 2.0                     |
| SAF                      | interpolation, retard à part        | ISC (modules optionnels GPLv2) |
| libmysofa                | lecture SOFA                        | BSD 3 clauses                  |
| 3D Tune-In Toolkit       | HRIR directe, retard à part         | LGPL-3.0                       |
| SPARTA, IEM Plugin Suite | MagLS, rotation                     | GPLv3 — articles seulement     |

[V] fichiers LICENSE lus. Omnitone : 8 `ConvolverNode` stéréo à l'ordre 3 ;
rotation par affectation directe de `gain.value` (un saut par bloc — des
rampes sont nécessaires) [V].

## 6. Les jeux de réponses (HRIR) et leurs licences

| Jeu                                 | Sujet                    | Directions                          | fs               | Prises           | Licence (lue)                                                        | Dans un paquet Apache 2.0 |
| ----------------------------------- | ------------------------ | ----------------------------------- | ---------------- | ---------------- | -------------------------------------------------------------------- | ------------------------- |
| **SADIE II v2-2 (Zenodo 12092466)** | KU100, KEMAR, 18 humains | 8802 (KU100, KEMAR), 2818 (humains) | 44,1 / 48 / 96 k | 256 (512 à 96 k) | Apache 2.0 (page York, Zenodo, attribut du fichier)                  | **oui** ; citer le jeu    |
| SADIE (copie sofacoustics, 2020)    | idem                     | idem                                | 48 k             | 256              | **non commerciale** (attribut du fichier)                            | **non**                   |
| MIT KEMAR                           | KEMAR                    | 710                                 | 44,1 k           | 512              | « free with no restrictions on use, provided the authors are cited » | oui, en citant            |
| FABIAN (TU Berlin)                  | mannequin                | 11 950                              | 44,1 k           | 256              | CC BY 4.0                                                            | oui, avis CC à part       |
| HUTUBS (TU Berlin)                  | 96 humains               | 440 mesurées                        | 44,1 k           | 256              | CC BY 4.0                                                            | oui, avis CC à part       |
| CIPIC                               | 45 sujets                | 1250                                | 44,1 k           | 200              | texte UC recopié dans le fichier ; original perdu                    | à éviter                  |
| ARI                                 | 97 humains               | 1550                                | 48 k             | 256              | CC BY-SA 3.0                                                         | tel quel seulement        |
| TH Köln KU100                       | KU100                    | 2702 (Lebedev)                      | 48 k             | 128              | conflit BY / BY-SA 3.0                                               | à éviter                  |
| IRCAM LISTEN                        | 50 humains               | 187                                 | 44,1 k           | 512              | usage tous buts ; modification non dite                              | à clarifier               |
| « Composite » des navigateurs       | moyenne LISTEN           | 240                                 | 44,1 k           | 256              | aucune dans Chromium ; « Public Domain » selon Mozilla               | incertain                 |

SOFA (AES69-2015, reconfirmée 2020 et 2022) : conteneur HDF5/netCDF-4,
convention `SimpleFreeFieldHRIR`, données en float64 [V] ; la norme elle-même
n'a pas pu être lue (page AES refusée) [NV]. Lire du SOFA dans la page exige un
lecteur HDF5 ; SADIE II livre aussi des WAV par direction, lisibles sans
dépendance [V]. Sens de l'azimut de SADIE : « measured anti-clockwise (to the
left) » [V] — à convertir.

## 7. Ce qui reste à mesurer (étape 1 de D22)

- La coloration et le flou du décodeur MagLS d'ordre 3 face à la HRIR directe,
  aux angles des enceintes 7.1 et au centre ; le retard interaural et la
  différence de niveau reproduits.
- La latence d'un `ConvolverNode` dans Chrome, Safari, Firefox et Node (elle
  entre dans l'horloge D18) [NV].
- Le coût en temps réel (fil audio) sur la machine de l'auteur, pas seulement
  hors ligne.
