---
title: "Veille technique — l'horloge d'une régie (son, image, lumière)"
lang: fr
publish: false
tags: [media, veille]
---

# Veille technique — l'horloge d'une régie (son, image, lumière)

Date : 17 décembre 2026. Instruit la décision D18 de `0034-media-contrat.md`.

Convention :

- **[V]** source officielle (éditeur, norme) citée par son URL ; lue **par
  extraits** (moteur de recherche), pas en entier ;
- **[NV]** source secondaire (forum, encyclopédie, article) ou chiffre non
  relu sur le texte de la norme : à prouver avant de s'appuyer dessus ;
- **[A]** mon avis.

La question posée : en audiovisuel, c'est l'image qui est maître du temps ;
pourquoi partir du son ? Elle est fondée pour la télévision. Ce qui
suit montre que le maître, là-bas, n'est ni l'image ni le son, mais une
**référence de maison** — et que, faute de pouvoir brancher une référence dans
un navigateur, c'est la carte son qui en tient lieu.

## Résumé

1. **Deux familles de synchro, toujours séparées** : la **cadence** (à quelle
   vitesse bat le temps : word clock, AES11, black burst, PTP) et la
   **position** (où en est le spectacle : timecode LTC, MTC, ArtTimeCode,
   OSC). Une machine prend sa cadence d'une source et sa position d'une autre.
2. **Broadcast** : une référence unique (générateur de synchro, aujourd'hui
   PTP) ; mélangeurs, caméras **et** son s'y calent ; le son est dérivé de la
   référence vidéo (AES11, ITU-R BS.2032), d'où **1 920 échantillons par
   image** à 48 kHz en 25 i/s. Ce qui n'est pas calé passe par un frame sync
   (image répétée ou sautée).
3. **Logiciels de régie** (vMix, OBS) : l'horloge de l'**ordinateur** est
   maître ; les cartes son qui dérivent sont **rééchantillonnées**.
4. **Lecteurs** (ffplay, GStreamer) : le **son** est maître par défaut ; on
   saute des images pour rattraper.
5. **Spectacle** : les consoles lumière déclenchent sur un **timecode** ; la
   pratique de QLab est d'émettre le LTC **par la même carte son que le son**,
   pour un calage à l'échantillon.
6. **Affichage** : les machines disent leur **source d'horloge** et leur
   **état** (calé, recherche, roue libre), avertissent **avant** la perte
   (Dante : orange « à risque »), et gardent un **journal**. Le mélangeur ATEM,
   lui, n'affiche pas le verrouillage de sa référence (dit par Blackmagic).

## 1. Broadcast : une référence de maison

| Fait                                                                                                                                                                                                                                                         | Source                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| ATEM Television Studio 4K8 : entrée de référence BNC, « tri-sync or black burst » ; entrées « re-synced »                                                                                                                                                    | [V] https://blackmagicdesign.com/developer/products/atem/techspecs                                                                       |
| ATEM : aucune indication du verrouillage de la référence dans l'interface ; une référence valide est prise d'elle-même                                                                                                                                       | [NV, forum, réponse d'un employé Blackmagic] https://forum.blackmagicdesign.com/viewtopic.php?p=1146629                                  |
| Ross Carbonite : Reference In/Out, tri-level en HD ; frame sync et conversion de format (FSFC) par entrée ou partagés                                                                                                                                        | [V] https://help.rossvideo.com/carbonite-01/Topics/Setup/Video/FormatCnvt-Sync.html                                                      |
| AES11 (DARS) : signal de référence audio de la maison ; il dit **comment** le verrouiller sur la référence vidéo quand il en existe une, il ne l'impose pas (précisé par la revue du 2026-12-17) ; le word clock verrouille l'échantillon, pas la trame AES3 | [V] ITU-R BS.2032 https://itu.int/dms_pubrec/itu-r/rec/bs/R-REC-BS.2032-0-201301-I!!PDF-E.pdf ; [NV] https://en.wikipedia.org/wiki/AES11 |
| 48 kHz : **1 920 échantillons par image en 25 i/s** ; 8 008 pour 5 images en 30/1,001 i/s (BT.1305 est la norme du son embarqué dans l'interface numérique SD, pas celle du rapport son/image : AES11 et SMPTE 272M/299M sont plus justes [NV])              | [V] ITU-R BT.1305 https://www.itu.int/dms_pubrec/itu-r/rec/bt/R-REC-BT.1305-1-201003-I!!MSW-E.docx ; SMPTE 272M                          |
| PTP du broadcast : SMPTE ST 2059-1 (époque SMPTE, alignement des signaux), ST 2059-2 (profil IEEE 1588), ST 2110-10 (temps du système, synchro des appareils sur l'horloge commune)                                                                          | [V] https://pub.smpte.org/latest/st2059-2/st2059-2-2021.pdf ; https://pub.smpte.org/doc/st2110-10/20170918-pub/st2110-10-2017.pdf        |
| Point de commutation dans l'intervalle vertical (une coupe tombe entre deux images) : SMPTE RP 168                                                                                                                                                           | [NV, de mémoire, texte non relu]                                                                                                         |

## 2. Consoles et réseaux audio

| Fait                                                                                                                                                                                                                             | Source                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Yamaha CL : horloge interne 44,1/48 kHz, word clock en entrée, carte en fente, ou Dante (défaut « DANTE 48k » depuis V2.03) ; pas d'entrée vidéo                                                                                 | [V, manuel par extraits] https://manualslib.com/manual/907139/Yamaha-Cl5.html?page=188                                                                                                                   |
| Lawo Power Core RP v2 : DEL d'état — **bleu** calé PTP, **vert** word clock, **jaune** en recherche, **rouge** horloge interne                                                                                                   | [V] https://docs.lawo.com/audio-production-mc-mixing-consoles/power-core-rp-v2-user-manual/power-core-rp-v2-installation/power-core-rp-v2-synchronization                                                |
| Lawo VSC : « Synchronizing » pendant la recherche, « No Sync » en défaut                                                                                                                                                         | [V] https://docs.lawo.com/radio-audio-and-broadcast-applications/lawo-vsc/lawo-vsc-installation-and-setup/lawo-vsc-synchronization                                                                       |
| Dante : rôles Leader / Follower ; un appareil qui perd la synchro est **coupé** (mute) ; journal des pertes et reprises ; surveillance active : icône **orange avant la perte**                                                  | [V] https://dev.audinate.com/GA/dante-controller/userguide/webhelp/content/clock_status_monitor.htm ; https://dev.audinate.com/GA/dante-controller/userguide/webhelp/content/clock_status_monitoring.htm |
| Dante : PTPv1 entre appareils Dante, PTPv2 (IEEE 1588-2008) en mode AES67 ; les deux peuvent coexister                                                                                                                           | [NV, Shure, Sonifex, Telos] https://www.audinate.com/learning/faqs/how-does-dante-clocking-work                                                                                                          |
| AVB / Milan : gPTP (IEEE 802.1AS) donne une heure commune ; la **media clock** est reprise d'un flux ou d'un flux CRF (« house clock »)                                                                                          | [V] https://docs.meyersound.com/products/en/avb-and-milan-overview.html                                                                                                                                  |
| États d'une horloge asservie (vocabulaire des équipementiers, pas d'IEEE 1588 qui ne définit que des états de port) : Freerun, Acquiring, Locked, **Holdover** (l'horloge garde la cadence apprise quand la référence disparaît) | [V, équipementiers réseau] https://juniper.net/documentation/en_US/junos12.3/topics/reference/command-summary/show-ptp-lock-status.html                                                                  |

## 3. Logiciels de régie et lecteurs

| Fait                                                                                                                                                                | Source                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| vMix : **une horloge maître** de l'ordinateur pour le son et l'image ; « Clock Adjustment » pour la rapprocher des caméras et écrans                                | [V] https://1.vmix.com/help29/Performance.html                                                   |
| vMix : une source son 0,5 % lente perd ~5 ms par seconde ; option **Resample** (étirement, très léger changement de hauteur)                                        | [V] https://www.vmix.com/help24/Audio.html                                                       |
| vMix, statistiques : images perdues **par étage** (« Source Dropped » : caméra trop lente ou rapide ; « Renderer Dropped » : carte graphique), temps de rendu en ms | [V] https://1.vmix.com/help29/Statistics.html                                                    |
| OBS : l'horloge du système est maître ; un greffon recale les cartes son à leur propre horloge                                                                      | [NV] https://www.github.com/norihiro/obs-async-audio-filter                                      |
| OBS : dérives son/image signalées sur les longues prises (≈ 0,25 s en 25 min)                                                                                       | [NV, forum] https://obsproject.com/forum/threads/understanding-audio-syncing.142273/post-521455  |
| GStreamer : le pipeline choisit UNE horloge ; en lecture, la **sortie audio** la fournit ; à défaut, l'horloge système                                              | [V] https://gstreamer.freedesktop.org/documentation/application-development/advanced/clocks.html |
| ffplay : synchro sur le **son** par défaut (« audio master ») ; les images sont sautées pour rattraper                                                              | [V, code] https://ffmpeg.org/doxygen/6.0/ffplay_8c_source.html                                   |
| NDI : genlock sur un émetteur du réseau, **retour à l'horloge système** s'il ne se cale pas ; frame sync côté récepteur                                             | [V] https://docs.ndi.video/all/developing-with-ndi/advanced-sdk/genlock                          |

## 4. Spectacle : lumière et contrôle

| Fait                                                                                                                                                                  | Source                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| LTC : timecode porté par un signal **audio** ; norme SMPTE 12M-1-2008 (« Time and Control Code »)                                                                     | [V] https://pub.smpte.org/doc/st12-1/20080207-pub/S012m-1-2008corr.pdf                                                                          |
| grandMA3 : port LTC en XLR, entrée ou sortie, 24/25/30 i/s ; couleur du créneau selon la source (externe ou générateur)                                               | [V] https://help.malighting.com/grandMA3/2.2/HTML/fs_connect_smpte_ltc.html ; https://help.malighting.com/grandMA3/2.4/HTML/timecode_slots.html |
| MTC : quarter frames (0xF1, la position complète en 2 images) et full frame (SysEx) pour les sauts ; 24, 25, 29,97 DF, 30 i/s                                         | [NV] https://en.wikipedia.org/wiki/MIDI_timecode                                                                                                |
| MSC : ordres de conduite (GO…) en SysEx, ratifié en 1991                                                                                                              | [NV] https://en.wikipedia.org/wiki/MIDI_Show_Control                                                                                            |
| Art-Net : paquet **ArtTimeCode** (opcode 0x9700) depuis Art-Net 3                                                                                                     | [NV, bibliothèques ; spécification Artistic Licence non relue]                                                                                  |
| sACN (ANSI E1.31-2016) : paquet de **synchronisation** — les univers reçus sont appliqués ensemble au top ; ce n'est **pas** un timecode                              | [NV] https://help.disguise.one/designer/devices/dmx-device-drivers/sacn                                                                         |
| OSC 1.0 : « timetag » 64 bits au format NTP ; un paquet daté est gardé jusqu'à son heure ; « immédiatement » = 1                                                      | [V] https://opensoundcontrol.stanford.edu/spec-1_0.html                                                                                         |
| QLab ne se cale pas sur un timecode reçu (déclencheur seulement) ; conseil : QLab **maître LTC**, sorti par la **même carte son** que le son → calage à l'échantillon | [NV, groupe d'utilisateurs] https://groups.google.com/g/qlab/c/4vv_qz3P1k8                                                                      |
| Web MIDI : envoi et réception d'octets MIDI bruts, contexte sécurisé, pas dans tous les navigateurs (Chrome, Edge ; Firefox avec permission [NV] ; pas Safari)        | [V] https://developer.mozilla.org/docs/Web/API/Web_MIDI_API                                                                                     |

## 5. Tolérances son / image

| Fait                                                                                                                            | Source                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ITU-R BT.1359 : seuil de **détection** ≈ +45 / −125 ms, d'**acceptation** ≈ +90 / −185 ms (positif : le son en avance)          | [V] https://www.itu.int/dms_pubrec/itu-r/rec/bt/R-REC-BT.1359-1-199811-I!!PDF-E.pdf — le sens du signe diffère selon les sources secondaires : à relire sur le texte |
| EBU R 37 : limites d'avance et de retard du son à tenir à chaque étage de production ; ≈ +40 / −60 ms en sortie vers l'émetteur | [V pour la portée] https://tech.ebu.ch/publications/r037 ; [NV pour les chiffres]                                                                                    |

## 6. Ce que le navigateur permet [A, sauf mention]

- Aucune entrée de référence, ni PTP, ni UDP (Art-Net, sACN, OSC) dans une page :
  ce qui passe par le réseau passe par le **serveur**.
- Deux horloges qu'on ne règle pas : le **quartz de la carte son**
  (`AudioContext.currentTime`) et l'**horloge du système**
  (`performance.now()`), reliées par `getOutputTimestamp()` (Web Audio
  §1.2.8), déjà utilisé par la lib (`engine/clock.ts`).
- Une interface Dante, AES67 ou Milan **cale le quartz de sa carte son** sur le
  PTP de la salle : c'est la seule porte par laquelle la référence d'une salle
  entre dans une page.
- Le LTC est un **son** : un worklet peut l'écrire sur une voie de la sortie,
  au même échantillon que le programme.
