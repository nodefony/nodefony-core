---
title: "Veille — les signaux de réglage : PLUGE et bruit (2026-12-18)"
lang: fr
publish: false
tags: [media, veille]
---

# Veille — les signaux de réglage : PLUGE et bruit (2026-12-18)

Pour l'ADR `0034-media-contrat.md`, D19 (amendement du 2026-12-18). Textes lus sur
leurs PDF ; [V] lu, [NV] non trouvé dans le texte, [A] choix de la lib. Les
textes de l'UIT, de l'UER et de la SMPTE sont cités, jamais copiés : valeurs
et sections seulement.

## UIT-R BT.814-4 — le PLUGE (annexe 2, normative ; annexe 3)

- Niveaux, Table 2 (8 / 10 / 12 bits) : haut 235 / 940 / 3760 ; noir
  16 / 64 / 256 ; un peu plus clair 20 / 80 / 320 ; un peu plus sombre
  12 / 48 / 192. Fond au noir [V].
- Places en HD, Tables 4 et 5 (progressif) : carré haut Sd 888 à Se 1031,
  lignes Le 510 à Lf 653 ; fines bandes Sb 312 à Sc 599, lignes Lc 387 à
  Lh 776, 10 lignes chacune ; plages de droite Sf 1320 à Sg 1607, plus
  claire Lb 366 à Ld 509, plus sombre Lg 654 à Li 797 ; lignes actives La 42
  à Lj 1121 [V].
- Bornes incluses (note de la Figure 2) ; échantillons comptés de 0 ; lignes
  numérotées comme dans BT.709 en HD, de 0 en UHD (Table 6) [V].
- Pas de 720p ; Cb/Cr jamais mentionnés ; l'ordre des fines bandes n'est pas
  dit (la Figure 2 : plus claires en haut, plus sombres en bas) [NV].
- Réglage SDR, annexe 3 §1 : le gain d'abord, à la luminance de blanc
  voulue ; puis le noir, jusqu'à ce que la bande la plus sombre disparaisse
  tout juste, la plus claire restant visible ; conditions de visionnage de
  BT.500 et BT.2035. En HDR, l'ordre est imposé ; en PQ, pas de réglage de
  gain [V].

## UER Tech 3276 §2.5 — le niveau d'écoute de référence

- Bruit rose au niveau du signal d'alignement (−18 dBFS, R 68), envoyé à
  chaque voie séparément [V].
- Niveau visé : L_LISTref = 85 − 10·log(n) dB(A), valeur efficace, réponse
  lente ; n = 2 : environ 82 dB(A) par enceinte. Voies égales à 1 dB près.
  Casque : même sonie [V].
- Courbe de la salle : bruit rose par tiers d'octave ; correction sous
  300 Hz seulement [V].

## UIT-R BS.1116-3 §8.4.1

- Signal d'alignement à −18 dBFS sur chaque voie tour à tour : Lref =
  78 ± 0,25 dBA (lente). Courbe de la salle au bruit rose de 50 Hz à 16 kHz,
  enceintes à 2 dB près [V].
- Ni BS.1116-3 ni Tech 3276 ne disent si ce dBFS est RMS ou AES17 [NV].

## SMPTE ST 2095-1:2023 — le bruit rose à bande limitée (Table 1)

- Bande 10 Hz à 22,4 kHz à −3 dB ; pentes d'au moins 21 dB/oct sous 10 Hz,
  36 dB/oct au-dessus de 22,4 kHz [V].
- Facteur de crête 11,5 à 12 dB ; crêtes à ±0,335 de la pleine échelle [V].
- Niveau −21,5 dBFS RMS, soit −18,5 dBFS AES17 (dBFS RMS = AES17 − 3,01 ; la
  révision 2023 distingue les deux) [V].
- Chaque tiers d'octave de 20 Hz à 16 kHz à −36,74 dBFS RMS ±0,25 dB [V].
- Tolérances de niveau : ±0,10 dB sur la période, ±0,75 dB par seconde,
  ±2 dB par 125 ms ; période d'au moins 10 s (sous 5 s la répétition
  s'entend) ; 48 ou 96 kHz, 24 bits au moins [V].
- Un générateur d'exemple en annexe (informative) : non repris ici [A].
- Mesure en valeur efficace vraie ; un sinus est inutilisable dans une salle
  réverbérante [V]. Le niveau d'écoute du cinéma est dans RP 200 [NV].
- Bruit blanc, §4.9 : même énergie par hertz. Aucun des quatre textes ne
  dit pourquoi on ne règle pas les enceintes au blanc ; l'introduction de
  ST 2095-1 : le rose suit l'oreille (même énergie par octave) [V].
