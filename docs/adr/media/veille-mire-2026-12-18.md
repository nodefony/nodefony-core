---
title: "Veille technique — la mire de la régie (image, son, décompte)"
lang: fr
publish: false
tags: [media, veille]
---

# Veille technique — la mire de la régie (image, son, décompte)

Date : 18 décembre 2026. Instruit la source « mire » générée par la lib
(ordre de D16 du 2026-12-17 : mire barres HD + 1 kHz avec ident G/D, puis
décompte), avant toute décision et tout code.

Convention (celle de `veille-horloge-2026-12-17.md`) :

- **[V]** lu sur le texte de la norme (PDF officiel, en entier), section citée ;
- **[NV]** source secondaire (encyclopédie, forum) ou non relu sur la norme ;
- **[A]** mon avis.

Les PDF ont été lus en entier, page par page, le 2026-12-18. Aucun n'est copié
dans le dépôt : SMPTE, UER et UIT les donnent à lire, sous leur copyright
(voir « Licences »).

## Résumé

1. **Image** : la mire HD normalisée est **SMPTE RP 219-1:2014** (reprise
   d'ARIB STD-B28, 2000) : quatre rangées, barres 75 % au centre 4:3, côtés
   pour le 16:9, rampe, PLUGE. Géométrie et valeurs Y'CbCr 8/10/12 bits sont
   **normatives** (annexes B et C) : rien à inventer.
2. **Ce qu'un canvas RGB ne sait pas dire** : le PLUGE −2 % (Y 8 bits = 12) et
   les options « sous le noir / au-dessus du blanc » sont **hors de la plage
   RGB** une fois converties en Y'CbCr à plage réduite : un dessin WebGL les
   écrête au noir. Seule une image construite **directement en Y'CbCr**
   (`VideoFrame` I420, BT.709, plage réduite) les porte jusqu'à l'encodeur.
3. **Son** : le niveau d'alignement est **−18 dBFS** (UER R 68) ou
   **−20 dBFS** (SMPTE RP 155) ; l'UIT (BS.1726) demande d'en choisir un et de
   le **déclarer**. Les deux sont définis **en crête** d'un sinus à 1 kHz.
4. **Ident G/D** : UER R 49 : la voie **gauche** interrompue **0,25 s toutes
   les 3 s**, les deux voies **cohérentes et en phase**. Pour le 5.1 : BLITS ;
   au-delà : la séquence multicanal UER (Tech 3304).
5. **Décompte** : aucune norme ouverte ne décrit le « VT clock » d'un diffuseur
   (les cahiers de livraison sont réservés à leurs membres). Ce qui est
   normalisé : l'amorce d'UER R 49 (identification ≤ 15 s, puis **8 s** de noir
   ou d'appel + **2 s** de noir et silence avant le programme) et la marque
   **« flash + blip »** d'UER R 37 (une image de blanc crête + une image de
   1 kHz au niveau d'alignement), faite pour **mesurer la synchro son/image**.
6. **Synchro** : R 37 : par étage **+5 / −15 ms**, bout à bout **+40 / −60 ms**
   (son en avance / en retard) ; BT.1359 : détectable +45 / −125 ms,
   acceptable +90 / −185 ms.

## 1. Les barres : SMPTE RP 219-1:2014

| Fait                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Source                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Mire « multi-format » née HD 16:9, réductible en SD 4:3 ou 16:9 ; reprise d'ARIB STD-B28 (2000), publiée SMPTE RP 219 en 2002 ; la révision 2014 ajoute deux options (sous le noir, au-dessus du blanc)                                                                                                                                                                                                                                                                                                          | [V] RP 219-1 §1, Introduction           |
| Quatre motifs (Figure 1) : 1 barres 75 % dans le 4:3 + gris 40 % de chaque côté (`*1`, réglable) ; 2 référence de chrominance (blanc 75 %) + cyan 100 % à gauche, bleu 100 % à droite, `*2` au choix blanc 75 % / blanc 100 % / +I / −I ; 3 rampe Y de 0 à 100 % entre noir 0 % et blanc 100 %, jaune 100 % à gauche, rouge 100 % à droite, `*3` noir 0 % ou +Q (−I en `*2` impose +Q en `*3` et inversement) ; 4 noir 0 %, blanc 100 %, PLUGE −2 / 0 / +2 / 0 / +4 %, gris 15 % aux deux bouts (`*4`, réglable) | [V] RP 219-1 §4.1, Figure 1             |
| Options 2014 : `*5` « sub-black valley » (rampe du noir au minimum permis au milieu, puis retour) et `*6` « super-white peak » (du blanc au maximum permis), sélectionnées ensemble, au tiers du milieu du motif 4                                                                                                                                                                                                                                                                                               | [V] RP 219-1 §4.1, §4.3.4, Figure 10    |
| Fronts : 55 ns de 10 à 90 % (±10 %), identiques pour Y et Cb/Cr, forme « sinus carré intégré » (« shall »)                                                                                                                                                                                                                                                                                                                                                                                                       | [V] RP 219-1 §4.2                       |
| Hauteurs 1080 : motif 1 = 630, motifs 2 et 3 = 90, motif 4 = 270 (3 × 90) ; 720 : 420 / 60 / 60 / 180                                                                                                                                                                                                                                                                                                                                                                                                            | [V] RP 219-1 annexe C, Table C.5        |
| Largeurs 1920 (motif 1), jeu « entiers pairs » : d 240, f 206, c 206, c 206, e 204, c 206, c 206, f 206, d 240 ; motif 4 (dans ¾ a = 1440) : k 308, g 412, h 170, i 68/70/68, j 70/68, m 206. Trois jeux sont donnés (entiers, entiers pairs pour le 4:2:2, « 4:3 modifié » 1448) ; 1280 × 720 aussi (Tables C.3, C.4)                                                                                                                                                                                           | [V] RP 219-1 annexe C, Tables C.1, C.2  |
| Largeurs données en **fractions de la ligne** : la mire est « scalable » d'un format à l'autre ; les colonnes des motifs 2 et 3 s'alignent sur celles du motif 1 (Figure C.1)                                                                                                                                                                                                                                                                                                                                    | [V] RP 219-1 annexe C, §C.1             |
| Valeurs calculées par les formules de SMPTE ST 274 / ST 296 (BT.709, plage réduite : Y 64–940 en 10 bits, 16–235 en 8 bits)                                                                                                                                                                                                                                                                                                                                                                                      | [V] RP 219-1 annexe B (note)            |
| Usage : réglage des moniteurs (bleu seul : barres bleues = blanc 75 % du dessous), rampe pour les bits défaillants, PLUGE : +2 et +4 % visibles, −2 % invisible                                                                                                                                                                                                                                                                                                                                                  | [V] RP 219-1 §5 (informatif)            |
| La mire ne porte ni texte ni son : RP 219-1 ne dit rien d'une identification écrite ni d'un signal sonore                                                                                                                                                                                                                                                                                                                                                                                                        | [V] RP 219-1 (absence, texte entier lu) |

Valeurs 8 bits (Y / Cb / Cr), annexe B :

| Zone         | Y   | Cb  | Cr  |     | Zone               | Y       | Cb  | Cr  |
| ------------ | --- | --- | --- | --- | ------------------ | ------- | --- | --- |
| blanc 75 %   | 180 | 128 | 128 |     | cyan 100 %         | 188     | 154 | 16  |
| jaune 75 %   | 168 | 44  | 136 |     | bleu 100 %         | 32      | 240 | 118 |
| cyan 75 %    | 145 | 147 | 44  |     | jaune 100 %        | 219     | 16  | 138 |
| vert 75 %    | 133 | 63  | 52  |     | rouge 100 %        | 63      | 102 | 240 |
| magenta 75 % | 63  | 193 | 204 |     | blanc 100 %        | 235     | 128 | 128 |
| rouge 75 %   | 51  | 109 | 212 |     | +I                 | 61      | 103 | 157 |
| bleu 75 %    | 28  | 212 | 120 |     | −I                 | 61      | 153 | 99  |
| gris 40 %    | 104 | 128 | 128 |     | +Q                 | 35      | 174 | 152 |
| gris 15 %    | 49  | 128 | 128 |     | noir 0 %           | 16      | 128 | 128 |
| PLUGE −2 %   | 12  | 128 | 128 |     | PLUGE +2 / +4 %    | 20 / 25 | 128 | 128 |
| sous le noir | 1   | 128 | 128 |     | au-dessus du blanc | 254     | 128 | 128 |

(10 bits : Tables B.1 à B.8 ; ce sont elles qui font foi pour une sortie
10 bits.)

**Les autres mires** :

- **UIT-R BT.471-1** ne définit pas une mire mais une **nomenclature** à quatre
  nombres (blanc / noir / max. des barres colorées / min.), sur les signaux
  R'G'B' ; elle cite quatre barres « d'usage général » : 100/0/100/0,
  **100/0/75/0** (dites « barres UER »), 100/0/100/25, 75/7,5/75/7,5. Ordre
  des huit barres : blanc, jaune, cyan, vert, magenta, rouge, bleu, noir
  [V] BT.471-1 §1.1, Fig. 1. Mire de l'ère SD, plein écran, sans PLUGE ni
  rampe.
- **UIT-R BT.2111** : barres pour la **HDR** (HLG, PQ) [NV : titre et page de
  l'UIT ; texte non lu]. Hors sujet tant que la lib sort du BT.709.

## 2. Le son d'alignement

| Fait                                                                                                                                                                                                | Source                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Niveau d'alignement **18 dB sous le codage maximal**, quel que soit le nombre de bits (rapport 1:8, 18,06 dB) ; codes de crête du sinus d'alignement : 16 bits 0FFF / F000, 24 bits 0FFFFF / F00000 | [V] UER R 68-2000, Table 1 et note 2 |
| Le niveau d'alignement est ~9 dB (ou 8) sous le niveau maximal permis (PML) ; vraies crêtes jusqu'à 15 dB au-dessus de l'alignement                                                                 | [V] UER R 68-2000, considérants      |
| SMPTE : sinus 1 000 Hz dont la crête vaut 0CCD (16 bits), soit **−20 dBFS** ; pas de préaccentuation                                                                                                | [V] SMPTE RP 155-2004 §2.1, §2.3     |
| L'échange international emploie **−18 ou −20 dBFS**, au choix, **déclaré** ; crêtes de programme ≤ −9 dBFS au crête-mètre quasi-crête (PML)                                                         | [V] UIT-R BS.1726 §1, §2, Figure 1   |
| Un niveau de **crête** : R 68 et RP 155 définissent tous deux le sinus par ses codes de crête (pas par sa valeur efficace)                                                                          | [V] R 68 Table 1 ; RP 155 §2.1       |

## 3. L'identification des voies

| Fait                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Source                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Stéréo (UER) : 1 000 Hz au niveau de référence, voie 1 (**gauche**) **interrompue 0,25 s toutes les 3 s** ; voie 2 continue ; les deux **cohérentes (même source) et en phase**                                                                                                                                                                                                                                                                           | [V] UER R 49-1999, Table 2, notes 2 et 3             |
| La phase de l'interruption dans la période de 3 s n'est pas fixée ; la figure de Tech 3304 la montre en fin de période (tonalité de 0 à 2,75 s)                                                                                                                                                                                                                                                                                                           | [V] R 49 (absence) ; Tech 3304 Figure 1, lue à l'œil |
| La forme de la coupure (rampe, durée de transition) n'est fixée nulle part                                                                                                                                                                                                                                                                                                                                                                                | [V] R 49, Tech 3304 (absence)                        |
| BLITS (5.1, « recommandé pour les en-têtes de programmes 5.1 ») : §1 0–4,8 s, une salve de 600 ms par voie à −18 dBFS, 200 ms d'écart (L, R 880 Hz ; C 1 320 Hz ; LFE 82,5 Hz ; Ls, Rs 660 Hz) ; §2 4,8–10,2 s, 1 kHz à −18 dBFS : R continu 5,1 s, L coupé à 1 s pendant 300 ms puis on/off 300 ms trois fois, puis 2 s ; 300 ms de silence ; §3 10,2–13,4 s, 2 kHz à −24 dBFS en phase sur toutes les voies 3 s + 200 ms de silence ; 13,4 s, en boucle | [V] UER Tech 3304 §4.1, Figure 2                     |
| Séquence multicanal UER (« systèmes autres que 5.1 ») : 3 s de 1 kHz cohérent sur toutes les voies principales, 0,5 s de silence, puis chaque voie seule 0,5 s + 0,5 s de silence, dans l'ordre horaire depuis l'avant gauche, puis 1 s de silence ; LFE : 80 Hz continu ; la durée de l'identification dit le nombre de voies (6 s en 5.1, 8 s en 7.1)                                                                                                   | [V] UER Tech 3304 §4.2, Figure 3                     |
| Autre usage relevé : piste de langue secondaire annoncée par 400 Hz (la principale à 1 kHz), jugé difficile à reconnaître à l'oreille ; R 49 permet d'autres fréquences pour les pistes non principales, 1 kHz restant celle du programme principal                                                                                                                                                                                                       | [V] Tech 3304 §2.1 ; R 49 (texte)                    |
| GLITS (britannique) : 1 kHz à −18 dBFS ; gauche coupée une fois 250 ms toutes les 4 s, droite deux fois, 250 ms après                                                                                                                                                                                                                                                                                                                                     | [NV] encyclopédie, page GLITS                        |

## 4. L'amorce et le décompte

| Fait                                                                                                                                                                                                                                                                                                      | Source                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Amorce d'échange (stéréo) : alignement ≥ 60 s (signal d'alignement image + 1 kHz, gauche interrompue) ; identification ≤ 15 s (identification du programme, annonce parlée ou silence) ; **8 s** noir ou appel (silence ou appel) ; **2 s** noir et silence ; programme ; ≥ 30 s de noir et silence après | [V] UER R 49-1999, Table 2           |
| Marque de synchro des en-têtes « VT clock » : **flash** = un champ de **blanc crête** pendant **une image** ; **blip** = **1 kHz au niveau d'alignement** pendant la **même** image ; à garder même en échange de fichiers ; son et image tenus coïncidents « sur la bande » (pas d'avance compensatoire) | [V] UER R 37-2007 (texte)            |
| La position du flash + blip dans le décompte n'est pas fixée par R 37                                                                                                                                                                                                                                     | [V] R 37 (absence)                   |
| Pratique du « 2-pop » : un bip de 1 kHz d'une image, **2 s** avant la première image du programme, sur le « 2 » du décompte, le reste noir                                                                                                                                                                | [NV] encyclopédie (une seule source) |
| SMPTE ST 55 (amorces de copies film 35/16 mm, décompte 8 → 2) et EBU Tech 3203 (amorce film) : film, pas la vidéo                                                                                                                                                                                         | [NV] titres lus, textes non lus      |
| Cahiers de livraison (DPP britannique, AS-11) : « clock » décrit dans des documents réservés aux membres ; non lus                                                                                                                                                                                        | [NV] pages publiques de la DPP       |

## 5. La synchro son/image

| Fait                                                                                                                                                                                                                  | Source                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Par étage : son **5 ms en avance** à **15 ms en retard** ; bout à bout (sortie d'émission) : ≤ 40 ms en avance, ≤ 60 ms en retard                                                                                     | [V] UER R 37-2007, texte et Table 1                              |
| Seuils subjectifs : détectable ≈ +45 / −125 ms, acceptable ≈ +90 / −185 ms (positif = son en avance) ; tolérance bout à bout +90 / −185 ms ; source → point zéro +25 / −100 ms ; point zéro → émetteur +22,5 / −30 ms | [V] UIT-R BT.1359-1 considérant g, recommande 2 à 4, Appendice 1 |
| Les signaux de référence hors ligne « doivent pouvoir être vus et entendus » et mesurés par un appareil                                                                                                               | [V] BT.1359-1 annexe 1 §3                                        |

## 6. Ce que cela veut dire pour la lib [A]

1. **Mire = RP 219-1 par défaut**, géométrie annexe C (jeu « entiers pairs »,
   4:2:2 oblige) mise à l'échelle par fractions pour une sortie qui n'est ni
   1080 ni 720 ; options `*1` à `*6` en réglages ; barres UER 100/0/75/0
   (BT.471) en variante. Aucun texte dans la mire elle-même (la norme n'en
   met pas) : un ident écrit serait une couche à part, au-dessus.
2. **Construite en Y'CbCr, pas dessinée en RGB** : l'image est calculée **une
   fois** (codes de l'annexe B, fronts sinus carré intégré de 55 ns ≈ 4
   échantillons à 74,25 MHz) dans une `VideoFrame` I420 BT.709 plage réduite.
   En passage direct, elle arrive intacte à l'encodeur ; dans un fondu (WebGL,
   RGB), le −2 % et les options `*5`/`*6` sont écrêtés — à dire, pas à cacher.
   **À mesurer** avant d'y croire : une prise de la mire relue par ffmpeg,
   zone par zone (`signalstats`), dans Chrome et Safari (conversion I420 →
   encodeur [NV]).
3. **Son = un tampon de 3 s en boucle**, calculé une fois : 1 kHz donne un
   nombre entier de périodes en 3 s et en 250 ms à 44,1 comme à 48 kHz ; la
   coupure tombe sur un passage par zéro, sans rampe, durées exactes ; zéro
   calcul par bloc. Niveau en crête, −18 dBFS par défaut (R 68), −20 en
   réglage (RP 155), **déclaré** sur la tranche (BS.1726). Gauche coupée en
   fin de période (figure de Tech 3304). BLITS pour un master 5.1, séquence
   UER pour 7.1 et au-delà.
4. **Décompte 10 → 0** calé sur l'amorce R 49 : 10 → 3 affiché (les 8 s
   « d'appel »), **flash + blip** (R 37) sur la case du « 2 », puis 2 s de
   noir et silence, 0 = première image du programme — un instant de régie
   (D18), le 0 sur la case. Le flash + blip sert aussi au **banc de synchro**
   : mesurer l'écart son/image d'une prise sans clap, contre les seuils de
   R 37 par étage.
5. La mire est **une** tranche image + son (une source qui a image et son).

## Licences

- **SMPTE** (RP 219-1:2014, RP 155-2004) : © SMPTE, téléchargés librement sur
  `pub.smpte.org` ; pas de licence de copie : références seules.
- **UER** (R 37, R 49, R 68, Tech 3304) : PDF librement téléchargeables sur
  `tech.ebu.ch` ; licence de copie non établie : références seules.
- **UIT** (BT.471-1, BT.1359-1, BS.1726) : « accès en ligne libre » aux
  Recommandations en vigueur, © UIT : références seules.

## Références

- SMPTE RP 219-1:2014 « High-Definition, Standard-Definition Compatible Color
  Bar Signal » : https://pub.smpte.org/doc/rp219-1/20140714-pub/rp0219-1-2014.pdf
- SMPTE RP 155-2004 « Reference Level for Digital Audio Systems » :
  https://pub.smpte.org/doc/rp155/20040810-pub/rp0155-2004.pdf
- UIT-R BT.471-1 : https://itu.int/dms_pubrec/itu-r/rec/bt/R-REC-BT.471-1-198607-I!!PDF-E.pdf
- UIT-R BS.1726-0 : https://itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.1726-0-200504-I!!PDF-E.pdf
- UIT-R BT.1359-1 : https://www.itu.int/dms_pubrec/itu-r/rec/bt/R-REC-BT.1359-1-199811-I!!PDF-E.pdf
- UER R 68-2000 : https://tech.ebu.ch/docs/r/r068.pdf
- UER R 49-1999 : https://tech.ebu.ch/docs/r/r049.pdf
- UER R 37-2007 : https://tech.ebu.ch/docs/r/r037.pdf
- UER Tech 3304 (2009) : https://tech.ebu.ch/docs/tech/tech3304.pdf
- Non lus : UIT-R BT.2111 (HDR), ARIB STD-B28, SMPTE ST 55, EBU Tech 3203,
  cahiers DPP / AS-11, UIT-R BS.645 (cité par R 68 et Tech 3304).
