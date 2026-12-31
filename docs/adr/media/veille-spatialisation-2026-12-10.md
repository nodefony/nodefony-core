---
title: "Veille technique — spatialisation et sortie multicanale de @nodefony/media/web"
lang: fr
publish: false
tags: [media, veille]
---

# Veille technique — spatialisation et sortie multicanale de `@nodefony/media/web`

Date : 10 décembre 2026.

Convention :

- **[V]** vérifié aujourd'hui : source citée (URL) ou code lu ;
- **[M]** mesuré aujourd'hui. Deux origines : le banc de l'auteur (ampli AV 7.1, Raspberry Pi 3, transmis à cette veille) et des rendus hors ligne faits pour cette veille avec `node-web-audio-api` 2.2.0 (Node 26.14, Intel Core i9-8950HK, x64) — toujours précisé ;
- **[A]** mon avis ;
- **[NV]** non vérifié aujourd'hui, à prouver avant de s'appuyer dessus.

Sources lues en local, dans des copies jetables téléchargées le 2026-12-10 : spécification Web Audio (brouillon de l'éditeur), Chromium `main`, Firefox `main`, WebKit `main`, PipeWire `master`, noyau Linux v6.6 (`hdmi_chmap.c`), `web-audio-api-rs` `main`, manuel Yamaha RX-V685 (PDF, édition 2019.07), spécification Yamaha Extended Control (Basic) rév. 1.10, ITU-R BS.775-4 et BS.2051-3.

Ce qui est décidé et que cette veille instruit sans le rediscuter : deux modes de spatialisation de premier rang (casque binaural, enceintes 5.1/7.1) en plus de `"stereo"` ; fenêtre de placement vue de dessus ; cas d'essai « table ronde » de 5-6 voix et musique d'accompagnement sur 7.1 ; lib indépendante du matériel d'essai.

## Résumé

1. **La spécification Web Audio s'arrête à 5.1.** Ordre des canaux et mixages `"speakers"` ne sont définis que pour mono, stéréo, quad et 5.1 ; à 8 canaux, `"speakers"` retombe sur `"discrete"`. Mesuré : une voix mono branchée sur une destination 6 canaux sort **dans le centre seul** ; sur 8 canaux, **dans l'avant gauche seul**. La lib doit écrire chaque canal elle-même (un `ChannelMergerNode`, destination `"discrete"`), jamais compter sur le mixage implicite.
2. **Ordre 7.1 réel dans Chromium : FL FR FC LFE BL BR SL SR** (arrières en 4-5, latéraux en 6-7). ALSA et PipeWire rangent autrement (FL FR RL RR FC LFE SL SR) mais Chromium nomme chaque position à PulseAudio, qui remappe. Le risque d'inversion latéral/arrière est plus bas, dans le pilote HDMI (le noyau documente lui-même la correspondance croisée) : **un test d'identification canal par canal est obligatoire sur chaque banc**.
3. **`maxChannelCount` sous Linux risque de rester à 2** : Chromium lit le format par défaut du serveur PulseAudio, et `pipewire-pulse` répond `[ FL FR ]` quel que soit le profil de la carte (code lu des deux côtés ; à mesurer). Le réglage (`pulse.default.position`) est du ressort du système, pas de la lib. Sous macOS, Chromium suit la disposition préférée du périphérique (Configuration audio et MIDI).
4. **HRTF : les trois moteurs embarquent la même base** (IRCAM Listen, jeu composite, pas de 15°, élévation −45° à +90°), non individualisée. `PannerNode` HRTF sort en stéréo seulement, ses paramètres sont k-rate, et il ajoute une latence (256 échantillons dans Chromium). La lib promet une direction, pas une précision (déjà écrit en D9).
5. **`node-web-audio-api` 2.2.0 suffit pour les tests** : `PannerNode` HRTF présent, `OfflineAudioContext` à 6, 8, 16, 32 canaux rendu correctement [M]. Mais son HRTF vient d'un autre sujet (IRC_1003) que celui des navigateurs : les tests jugent des **indices** (écart de niveau et de temps entre oreilles), jamais des échantillons.
6. **Coût** [M, Node, pas Chrome] : une source HRTF coûte environ 2 % d'un cœur de bureau, soit 20 à 35 fois une source `equalpower` ; des gains vers 8 canaux coûtent comme `equalpower`. Aucun chiffre publié trouvé pour un matériel faible : à mesurer dans Chrome.
7. **Enceintes : VBAP à deux dimensions sur une disposition déclarée** (BS.2051 système I pour le 7.1 : 0°, ±30°, ±90°, ±135°). Délais, niveaux et gestion des graves sont faits par l'ampli (calibration) : la lib suppose des enceintes équidistantes et n'écrit rien dans le LFE par défaut.
8. **Dès que la page sort 8 canaux, l'ampli n'étend plus la stéréo** : en PCM multicanal, « Straight » rend le signal tel quel, et « 7ch Stereo » replie d'abord tout en 2 canaux (il détruirait une scène de voix). C'est donc la lib qui décide de ce que deviennent les enceintes autres que l'avant gauche/droite.
9. **Musique sur 7.1** [A] : défaut = stéréo intacte sur FL/FR (bit pour bit) ; option « étendue » = matrice passive (ambiance L−R retardée et filtrée vers les surrounds, avant intact) ; un multipiste se **place** sur les enceintes par gains seuls. Ce placement est une généralisation du `pan`, pas de la spatialisation : nouveau traitement `placement`, permis à `voice` et `music` ; `spatial` (HRTF, distance) reste réservé à `voice`.
10. **Aucune dépendance à prendre** : Omnitone est de nouveau maintenu (2.0.0, sept. 2026, Apache-2.0), Resonance Audio Web est archivé, JSAmbisonics dort. Pour 6 sources, l'ambisonie ne coûte pas moins que 6 `PannerNode`. Les nœuds natifs suffisent aux trois modes.

---

## A. Web Audio multicanal

### A.1 Ce que dit la spécification

Source : https://webaudio.github.io/web-audio-api/ (lue le 2026-12-10).

- **[V]** `maxChannelCount` : « the maximum number of channels that this hardware is capable of supporting ». Régler `destination.channelCount` au-delà lève `IndexSizeError`. (§ 1.10)
- **[V]** § 4.1 : « Mono (one channel), stereo (two channels), quad (four channels), and 5.1 (six channels) MUST be supported. Other channel layouts may be supported in future version ». Le 7.1 n'a donc **ni ordre ni matrice** normalisés.
- **[V]** `channelInterpretation: "speakers"` : « In cases where the number of channels do not match any of these basic speaker layouts, revert to "discrete" ». `"discrete"` : remplir dans l'ordre, mettre le reste à zéro, ou tronquer.
- **[V]** § 4.2, ordre : 0 avant gauche, 1 avant droit, 2 centre, 3 LFE, 4 et 5 surrounds (étiquetés `SPEAKER_BACK_LEFT/RIGHT`), puis 9 et 10 `SPEAKER_SIDE_LEFT/RIGHT` dans la liste longue. Le 5.1 est L R C LFE SL SR.
- **[V]** § 4.4, montées : mono → 5.1 = **centre seul** ; stéréo → 5.1 = L et R seuls (C, LFE, SL, SR à zéro). § 4.5, descente 5.1 → stéréo : `L + √0,5·(C + SL)`, LFE abandonné.
- **[V]** L'exemple de la spécification pour « 8-channels for custom multi-channel speaker array with custom matrix mixing » règle la destination en `"discrete"` : c'est le chemin prévu.
- **[V]** `PannerNode` : entrée mono ou stéréo, **sortie stéréo figée** ; en `"HRTF"` tous les paramètres sont k-rate (§ 1.27). Aucun nœud natif ne panoramique vers plus de 2 canaux.
- **[V]** `MediaStreamAudioDestinationNode` : `channelCount` 2 par défaut. Les sorties secondaires de la lib (`AudioOutputs.ts` : bus → `MediaStreamAudioDestinationNode` → `<audio>.setSinkId`) sont donc stéréo ; leur passage en multicanal est **[NV]**. La sortie multicanale doit être la **destination du contexte**.
- **[V]** `AudioContext.setSinkId()` est dans la spécification (§ 1.2.3). Le comportement de `maxChannelCount` après un changement de sortie vers un périphérique multicanal est **[NV]** : relire `maxChannelCount` après chaque `sinkchange`.
- **[V]** Vie privée : la spécification recommande aux navigateurs de borner `maxChannelCount` à 2 contre le pistage. Un navigateur durci peut donc répondre 2 sur un vrai 7.1.

Mesures sous Node **[M]** (`node-web-audio-api` 2.2.0, destination hors ligne) :

| Branchement direct sur la destination        | Résultat                                                          |
| -------------------------------------------- | ----------------------------------------------------------------- |
| mono → 6 canaux `"speakers"`                 | tout dans le canal 2 (centre)                                     |
| mono → 8 canaux `"speakers"` ou `"discrete"` | tout dans le canal 0 (avant gauche)                               |
| stéréo → 6 ou 8 canaux                       | canaux 0 et 1 seuls, le reste à zéro                              |
| `PannerNode` → 8 canaux                      | canaux 0 et 1 seuls                                               |
| 5.1 → 2 canaux `"speakers"`                  | conforme à la formule de la spécification (écart 0 à 4 décimales) |

Conséquence **[A]** : aucun nœud de la lib ne doit atteindre la destination multicanale par mixage implicite. Chaque tranche sort par un étage qui produit exactement N canaux nommés.

### A.2 Chromium

Code lu : https://github.com/chromium/chromium/blob/main/media/base/channel_layout.h , `channel_layout.cc`, `media/audio/pulse/pulse_util.cc`, `media/audio/pulse/audio_manager_pulse.cc`, `media/audio/alsa/alsa_output.cc`, `media/audio/mac/audio_manager_mac.cc`, `content/renderer/media/renderer_webaudiodevice_impl.cc`, `third_party/blink/renderer/modules/webaudio/realtime_audio_destination_handler.cc`, `media_element_audio_source_handler.cc`.

- **[V]** `CHANNEL_LAYOUT_7_1` = « Front L, Front R, Front C, LFE, Back L, Back R, Side L, Side R » ; la table `kChannelOrderings` donne BL=4, BR=5, SL=6, SR=7. `CHANNEL_LAYOUT_5_1` = FL FR FC LFE **SL SR** (les surrounds du 5.1 sont des latéraux pour Chromium).
- **[V]** Web Audio devine la disposition par le nombre de canaux (`GuessChannelLayout`) : 6 → 5.1, 8 → 7.1, 10 → 5.1.4, 12 → 7.1.4 ; sinon `DISCRETE`. Au-delà de la disposition préférée du périphérique, les canaux ne sont adressables qu'en `DISCRETE`.
- **[V]** `MaxChannelCount()` = canaux de la disposition préférée du périphérique, ou le total matériel s'il est annoncé.
- **[V] PulseAudio / PipeWire.** Chromium construit une carte de canaux nommée (`BACK_LEFT` → `PA_CHANNEL_POSITION_REAR_LEFT`, `SIDE_LEFT` → `PA_CHANNEL_POSITION_SIDE_LEFT`…). Le serveur remappe donc vers l'ordre du périphérique, quel qu'il soit.
- **[V] Piège du nombre de canaux natif.** `AudioManagerPulse` prend `native_channel_count_` dans `pa_server_info.sample_spec.channels`, c'est-à-dire le **format par défaut du serveur**, pas celui de la sortie courante. Côté PipeWire, `pipewire-pulse` remplit ce champ avec `impl->defs.sample_spec`, tiré de `pulse.default.position`, dont le défaut est `[ FL FR ]` (https://github.com/PipeWire/pipewire/blob/master/src/modules/module-protocol-pulse/pulse-server.c , lignes 68 et 5594-5595 ; `pipewire-pulse.conf.in` ligne 144). Lecture croisée **[A]** : avec le profil `hdmi-surround71` actif, Chromium annoncerait quand même `maxChannelCount = 2` tant que `pulse.default.position` n'est pas porté à 8 positions. **[NV] : à mesurer sur le banc**, c'est la première mesure à faire.
- **[V] ALSA direct.** Chromium choisit les périphériques `surround51`, `surround71` selon le nombre de canaux, et ne garantit que 2 canaux sur le périphérique par défaut.
- **[V] macOS.** Chromium lit `kAudioDevicePropertyPreferredChannelLayout` : la disposition choisie dans « Configuration audio et MIDI → Configurer les haut-parleurs » décide du nombre de canaux et de leur rôle. Un périphérique HDMI laissé en « Stéréo » donnera 2.
- **[V] Source `<audio>`/`<video>` multicanale.** `MediaElementAudioSourceHandler::SetFormat` règle la sortie du nœud sur le nombre de canaux du média. Une piste 5.1 arrive donc en 6 canaux dans le graphe — à condition que le décodeur ne l'ait pas déjà repliée **[NV]**. Aujourd'hui l'entrée de tranche (`channelCount = 2`, `"explicit"`) la replie en stéréo par la formule de la spécification : centre et surrounds à −3 dB, LFE perdu.

### A.3 Firefox, Safari

- **[V] Firefox** : `AudioContext::MaxChannelCount()` rend `min(32, CubebUtils::MaxNumberOfChannels())`, et **2 si la résistance au pistage est active** (https://github.com/mozilla-firefox/firefox/blob/main/dom/media/webaudio/AudioContext.cpp , l. 718-725). `OfflineAudioContext` accepte jusqu'à 32 canaux.
- **[V] WebKit (macOS)** : `maxChannelCount()` = nombre de canaux de sortie du périphérique par défaut (`kAudioDevicePropertyStreamConfiguration`) (https://github.com/WebKit/WebKit/blob/main/Source/WebCore/platform/audio/mac/AudioSessionMac.mm).
- **[NV]** Ordre des canaux 7.1 dans Firefox et Safari, et comportement réel de Safari sur une sortie HDMI 8 canaux : non lus, non mesurés.

### A.4 Sous le navigateur : ALSA, PipeWire, HDMI

- **[V]** PipeWire, profils HDMI : `hdmi-surround` = `front-left,front-right,rear-left,rear-right,front-center,lfe` ; `hdmi-surround71` ajoute `side-left,side-right` (https://github.com/PipeWire/pipewire/blob/master/spa/plugins/alsa/mixer/profile-sets/default.conf , l. 216-230). Ordre ALSA : **FL FR RL RR FC LFE SL SR**, différent de celui de Chromium ; sans conséquence tant que le remappage par nom a lieu.
- **[V] Le piège latéral/arrière est documenté dans le noyau.** `sound/hda/hdmi_chmap.c` (v6.6) : « The Left/Right Surround channel _notions_ LS/RS in SMPTE 320M corresponds to CEA RL/RR » et « surround71 = {FL, FR, RLC, RRC, FC, LFE, RL, RR} » (https://github.com/torvalds/linux/blob/v6.6/sound/hda/hdmi_chmap.c , l. 22-23 et 79-90). Autrement dit : ce qu'ALSA appelle « rear » part dans les canaux CEA-861 RLC/RRC (arrière), ce qu'ALSA appelle « side » part dans CEA RL/RR, que l'ampli joue sur ses surrounds latéraux. La chaîne est cohérente **si chaque étage applique la même convention**.
- **[NV]** Ce fichier concerne les codecs HDA. Un autre pilote HDMI (celui d'un Raspberry Pi, par exemple) a sa propre table : non lue. D'où le test d'identification obligatoire.
- **[NV]** PipeWire peut lui-même étendre un flux stéréo vers une sortie 7.1 (`channelmix.upmix`, `channelmix.upmix-method`) : défauts non relus aujourd'hui. À vérifier sur le banc, car ce serait un troisième acteur dans « qui étend la stéréo ».
- **[M, banc]** L'ampli d'essai (7.1, 2018) annonce par l'ELD HDMI : LPCM 2 et 8 canaux, AC-3 6, DTS 7, E-AC-3 8, TrueHD 8, DTS-HD 8. Le mini-ordinateur d'essai sous PipeWire propose `hdmi-stereo`, `hdmi-surround`, `hdmi-surround71`. Le LPCM 8 canaux est donc possible de bout en bout sur le papier.

---

## B. Casque : HRTF

### B.1 `PannerNode` `"HRTF"` dans les navigateurs

- **[V] Chromium** : base IRCAM (« The range of elevations for the IRCAM impulse responses… »), 240 réponses de 256 échantillons à 44,1 kHz, azimuts tous les 15° interpolés par 8 (pas effectif 1,875°), élévations de **−45° à +90°** par pas de 15°, sans interpolation en élévation ; l'élévation demandée est bornée à cet intervalle (https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/platform/audio/hrtf_elevation.cc , `hrtf_database.cc`).
- **[V] Chromium, structure** : par panner, quatre convolveurs FFT (deux oreilles × deux positions pour le fondu) et deux lignes à retard (retard interaural, 2 ms au plus). `LatencyTime()` = taille FFT / 2 ; à 44,1 et 48 kHz la FFT fait 512, soit **256 échantillons (5,3 ms à 48 kHz)** de latence, plus une queue (`hrtf_panner.cc`).
- **[V] Firefox** : même code d'origine Blink, jeu `IRC_Composite_C_R0195` (https://github.com/mozilla-firefox/firefox/blob/main/dom/media/webaudio/blink/HRTFElevation.cpp).
- **[V] WebKit** : même jeu (« IRC_Composite_C_R0195_T015_P000 ») (https://github.com/WebKit/WebKit/blob/main/Source/WebCore/platform/audio/HRTFElevation.cpp).
- Conséquences **[A]** :
  - les trois moteurs donnent un rendu voisin, mais la spécification ne le garantit pas ;
  - tête moyenne, pas la tête de l'auditeur : confusions avant/arrière et élévation peu fiable sont attendues (littérature classique : Wenzel et coll. 1993, Begault et coll. 2001 — **[NV]**, non relus aujourd'hui) ;
  - sous −45°, la hauteur n'existe pas : le curseur de hauteur de la fenêtre doit s'arrêter à −45° ;
  - la latence HRTF décale une voix spatialisée de 5 ms par rapport à une tranche non spatialisée. Inaudible pour une table ronde ; à compenser si une même source est mélangée directe et spatialisée (filtrage en peigne).
- **[V]** Modèles de distance de la spécification : `linear`, `inverse` (défaut), `exponential`, avec `refDistance`, `maxDistance`, `rolloffFactor` ; plus les cônes. Ce n'est qu'un gain : ni absorption de l'air, ni rapport direct/réverbéré.

### B.2 Sous Node

- **[M]** `node-web-audio-api` 2.2.0 (lié à `web-audio-api-rs` 1.7.0 d'après son journal des versions) rend le `PannerNode` HRTF. Dent de scie 300 Hz, 1 s, source à 1 m : à +90° la droite dépasse la gauche de 3,9 dB ; à −90° la gauche dépasse de 3,8 dB ; à 0° écart 0,5 dB ; à 180° niveau plus bas des deux côtés. Réponse à une impulsion : premier échantillon non nul à 93, pic à 182, fin vers 557 échantillons (48 kHz).
- **[V]** Son HRTF vient de la caisse Rust `hrtf` (MIT) avec la sphère `IRC_1003_C` : **un sujet IRCAM particulier, pas le composite des navigateurs** (https://github.com/orottier/web-audio-api-rs/blob/main/src/node/panner.rs , l. 51 ; https://github.com/mrDIMAS/hrtf). Un test ne peut donc pas comparer Node et Chrome échantillon par échantillon.
- **[M]** `OfflineAudioContext` à 6, 8, 16 et 32 canaux : `destination.channelCount` et `maxChannelCount` valent le nombre demandé, un `ChannelMergerNode` à N entrées rend chaque canal à sa place. `ConvolverNode`, `AudioWorkletNode`, `IIRFilterNode` sont exportés.

### B.3 Alternatives

| Voie                                          | État au 2026-12-10                                              | Licence          | Avis [A]                                                                                                                                |
| --------------------------------------------- | --------------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `PannerNode` HRTF natif                       | dans les trois moteurs [V]                                      | —                | **socle** : zéro octet, zéro dépendance                                                                                                 |
| `ConvolverNode` + HRIR choisies (SOFA)        | à écrire                                                        | selon la base    | plus tard, derrière la même interface, si le rendu natif déçoit ; un convolveur stéréo par source, fondu à écrire pour les déplacements |
| Omnitone (ambisonie → binaural, ordres 1 à 3) | 2.0.0 publié le 2026-09-30, dépôt actif [V]                     | Apache-2.0 [V]   | compatible, mais inutile pour 6 sources                                                                                                 |
| Resonance Audio Web SDK                       | dépôt **archivé**, dernière poussée 2022, npm 1.0.0 de 2017 [V] | Apache-2.0       | écarté                                                                                                                                  |
| JSAmbisonics                                  | npm 0.4.0 de 2022, un commit en 2026 [V]                        | BSD-3-Clause [V] | écarté comme dépendance ; lisible comme référence                                                                                       |
| 3D Tune-In Toolkit                            | actif (2026-09) [V]                                             | **LGPL-3.0** [V] | C++, écarté                                                                                                                             |

Sources : https://api.github.com/repos/GoogleChrome/omnitone , https://registry.npmjs.org/omnitone , https://api.github.com/repos/resonance-audio/resonance-audio-web-sdk , https://api.github.com/repos/polarch/JSAmbisonics , https://registry.npmjs.org/ambisonics , https://api.github.com/repos/3DTune-In/3dti_AudioToolkit .

Bases de HRTF :

- **[V]** SADIE II : licence **Apache 2.0**, WAV et SOFA à 44,1/48/96 kHz (https://zenodo.org/records/10886409). C'est la base des filtres d'Omnitone (https://github.com/GoogleChrome/omnitone).
- **[V]** MIT KEMAR : « provided free with no restrictions on use, provided the authors are cited », 710 positions, −40° à +90°, 44,1 kHz (https://sound.media.mit.edu/resources/KEMAR.html).
- **[NV]** IRCAM Listen : page des conditions inaccessible aujourd'hui (erreur TLS). Elle est embarquée dans les trois navigateurs, ce qui ne dit rien de nos droits à la redistribuer.
- **[NV]** HUTUBS (CC BY d'après un résultat de recherche, page non lue).
- **[A]** Lire du SOFA dans le navigateur veut dire un lecteur HDF5 : poids à mettre en face des budgets de taille (D13). Si cette voie s'ouvre, convertir hors ligne en WAV multicanal.

Ambisonie contre N `PannerNode`, pour N = 6 **[A]** (arithmétique, non mesurée) : un `PannerNode` HRTF fait 2 convolutions actives par source, soit 12 pour 6 voix. Un rendu ambisonique binaural convolue chaque canal de la scène : 4 à l'ordre 1 (localisation floue), 9 à l'ordre 2, 16 à l'ordre 3. L'ambisonie ne gagne qu'au-delà d'une dizaine de sources, ou s'il faut tourner toute la scène d'un geste (suivi de tête). Pour la table ronde : `PannerNode`.

Externalisation, crossfeed, suivi de tête **[A]** :

- une voix HRTF sèche est souvent perçue « dans la tête ». Le remède connu est une réverbération légère commune (premières réflexions), pas un meilleur HRTF. À offrir comme option de scène, éteinte par défaut, réservée à `voice` ;
- le crossfeed concerne l'écoute au casque d'une stéréo de musique : c'est un traitement d'écoute (préréglage D8), pas de la spatialisation ; hors de ce ticket ;
- suivi de tête : hors périmètre. Aucune API web standard n'expose l'orientation d'un casque **[NV]**. L'interface doit seulement permettre de tourner l'auditeur (`AudioListener`), ce que le natif offre déjà.

---

## C. Enceintes

### C.1 Dispositions normalisées

- **[V] 5.1, ITU-R BS.775-4** : gauche et droite « at the extremities of an arc subtending 60° » (soit ±30°), centre à 0°, surrounds « within the sectors from 100° to 120° from the centre front reference. Precise location is not necessary » (https://www.itu.int/rec/R-REC-BS.775/en).
- **[V] 7.1, ITU-R BS.2051-3, système I (0+7+0)** : M+000, M±030, **M±090** (latéraux, plage 85° à 110°), **M±135** (arrières, plage 120° à 150°), LFE (https://www.itu.int/rec/R-REC-BS.2051/en).
- **[V]** Dans BS.2051, l'azimut est **positif vers la gauche**. Une interface écrit plutôt positif vers la droite : fixer la convention de la lib une fois, et convertir à la frontière.
- **[NV]** Recommandations Dolby pour le 7.1 domestique : la page du guide ne donne pas d'angles ; le PDF n'a pas été lu.

### C.2 Lois de panoramique

- **[V] VBAP** : Pulkki, « Virtual Sound Source Positioning Using Vector Base Amplitude Panning », JAES 45(6), p. 456-466, juin 1997 (https://secure.aes.org/forum/pubs/journal/?elib=7853). En deux dimensions : choisir la paire d'enceintes qui encadre l'azimut, résoudre un système 2×2 pour les gains, normaliser à **somme des carrés = 1** (puissance constante). Sur une enceinte, une seule enceinte joue.
- **[V] AllRAD** : Zotter et Frank, « All-Round Ambisonic Panning and Decoding », JAES 60(10), p. 807-820, 2012 (https://secure.aes.org/forum/pubs/journal/?elib=16554). Décodage ambisonique vers dispositions irrégulières par enceintes virtuelles et VBAP.
- **[NV]** MDAP (étalement : Pulkki 1999) et DBAP (Lossius et coll. 2009) : références non retrouvées aujourd'hui.
- Avis **[A]** :
  - 5.1 et 7.1 sont des anneaux horizontaux : **VBAP 2D par paires suffit**, c'est 8 gains par source dont 2 non nuls. AllRAD et DBAP n'apportent rien ici ; DBAP sert quand il n'y a pas de point d'écoute, ce qui n'est pas notre cas ;
  - VBAP a un défaut connu : la source « saute » en largeur quand elle passe sur une enceinte (une enceinte) puis entre deux (deux enceintes). Un paramètre d'étalement (`spread`, façon MDAP : moyenne de quelques directions voisines) le corrige ; à prévoir dans l'interface, à livrer après ;
  - en 5.1, l'arrière est un trou de 140° (de +110° à −110°) et les flancs (30° à 110°) localisent mal : les images fantômes latérales sont instables. Le 7.1 corrige l'essentiel. Le dessin de la fenêtre doit montrer les enceintes réelles pour que l'utilisateur voie où une source « tient » ;
  - le centre est une enceinte comme les autres pour VBAP (paires L-C et C-R) : c'est ce qui stabilise une voix pour un auditeur décentré. Pour une table ronde, c'est le comportement voulu ;
  - passage d'une paire à l'autre : les gains sont continus par construction ; les appliquer par `setTargetAtTime` (D5).

### C.3 Distance, graves, calibration

- **[V] Ce que fait l'ampli (manuel RX-V685)** : une calibration automatique mesure pour chaque enceinte câblage, taille, **distance** et **niveau** (p. 40) ; le réglage « Distance » sert à ce que « sounds from the speakers reach the listening position at the same time » (p. 99) ; niveau par enceinte de −10 à +10 dB (p. 100) ; une enceinte « Small » envoie ses graves sous la fréquence de coupure vers le caisson ou les enceintes avant (p. 98) ; le caisson reçoit « LFE channel audio and low-frequency components from other channels », ou les enceintes avant s'il n'y a pas de caisson (p. 99). Source : https://manual.yamaha.com/av/18/rxv685/en-US/ (PDF lié depuis cette page).
- **[V] LFE, BS.775-4** : canal optionnel, 20 à 120 Hz, restitué **+10 dB** au-dessus des autres ; « should not be used for the entire low frequency content » ; « the main channels must contain all the essential programme elements ».
- Avis **[A]** :
  - **délais et niveaux : la lib n'a rien à faire.** Elle suppose un cercle d'enceintes équidistantes et de même niveau, ce que la calibration de l'ampli fabrique. Ajouter des retards côté lib doublerait la correction ;
  - **LFE : zéro par défaut.** Les graves d'une voix ou d'une musique restent dans les canaux principaux ; l'ampli les redirige si les enceintes sont petites. Écrire dans le LFE sans y être invité ajoute +10 dB de graves et les double avec la redirection ;
  - **distance sur enceintes** : un gain seul (loi `inverse` bornée), éventuellement un rapport direct/réverbéré plus tard. On ne peut pas rapprocher une source en deçà du cercle des enceintes ; l'interface doit le dire (distance minimale = le cercle) ;
  - **hauteur** : sans enceintes hautes, l'élévation est ignorée en mode enceintes. Le curseur de hauteur est grisé, pas caché (la position garde sa valeur pour le mode casque).

---

## D. Amplis audio-vidéo

### D.1 Yamaha RX-V685 (manuel lu, édition 2019.07)

Source : https://manual.yamaha.com/av/18/rxv685/en-US/ (PDF « Download »).

- **[V] Straight** (p. 47) : « the unit produces stereo sound from the front speakers for 2-channel sources such as CDs, and produces unprocessed multichannel sounds for multichannel sources ».
- **[V] Décodeur de surround** (p. 47) : « enables multichannel playback from 2-channel sources without sound field effects ». Choix (p. 108) : automatique, Dolby Surround, DTS Neural:X, Neo:6 Cinema, Neo:6 Music. « The selected surround decoder may not work for some input sources. » Le glossaire (p. 168) dit du Dolby Surround qu'il « intelligently up mixes stereo; 5.1 and 7.1 content ».
- **[V]** Note de la même page : « When surround back speakers are used, the unit produces 7.1-channel sound for 5.1-channel sources. » Un flux PCM 5.1 peut donc être étendu vers les arrières par l'ampli.
- **[V] 7ch Stereo** (p. 104) : « When you play back multichannel sources, the unit mixes down the source to 2 channels, and then outputs the sound from all speakers. » Réglages propres : niveau, balance avant/arrière, gauche/droite, mixage mono (p. 109-110).
- **[V] 2ch Stereo** : replie le multicanal en 2 canaux sur les enceintes avant.
- **[V] Champs sonores (CINEMA DSP)** : salles simulées, appliquées aux sources stéréo comme multicanales ; paramètres de niveau d'effet, retards, taille de salle (p. 104-108).
- **[V] Pure Direct** (p. 48) : chemin le plus court, pas de programme sonore.
- **[V] Compressed Music Enhancer** (p. 49) : « can be used along with any other sound modes » ; inactif au-dessus de 48 kHz. C'est un traitement qui colore : à couper pour toute mesure.
- **Réponse à la question clé [A, déduit du manuel ; à confirmer au banc]** : l'ampli choisit son traitement d'après le **format du flux** (2 canaux ou multicanal), pas d'après son contenu. Une page qui ouvre 8 canaux LPCM et n'en remplit que deux est, pour l'ampli, une source 7.1 dont six canaux se taisent : en Straight, seules les enceintes avant jouent ; le décodeur de surround n'a plus de stéréo à étendre ; « 7ch Stereo » replierait tout en 2 canaux, voix spatialisées comprises. **Sortir en 8 canaux, c'est prendre à l'ampli la décision d'extension.**

### D.2 Autres marques

- **[V] Denon (AVR-X3400H, manuel en ligne)** : « Multi Ch In — This mode can be selected when playing multi-channel PCM/DSD sources » ; « Stereo — When multi-channel signals are inputted, they are mixed down to 2-channel audio » ; « Multi Ch Stereo — This mode is for enjoying stereo sound from all speakers » ; « Dolby Surround — uses Dolby Surround Upmixer to extend various sources » ; en mode Auto, PCM 2 canaux = lecture stéréo (https://manuals.denon.com/AVRX3400H/EU/EN/DRDZSYyrtgycpw.php). Même logique que Yamaha : le PCM multicanal a son mode propre, sans extension.
- **[NV]** Onkyo/Pioneer : non lus.

### D.3 Pilotage réseau (piste d'application, hors lib)

- **[V] Yamaha Extended Control** (spécification Basic rév. 1.10, 2016) : `GET http://{hôte}/YamahaExtendedControl/v1/main/setSoundProgram?program=<programme>`, avec parmi les valeurs `straight`, `surr_decoder`, `2ch_stereo`, `7ch_stereo` et les champs sonores ; `setPureDirect?enable=`, `setEnhancer?enable=` ; `getFeatures` rend la `sound_program_list` de l'appareil (copie : https://support.comfortclick.com/uploaded/file/16006/4/1087/366923bcf3af8bdc3a78d534d7f9162a.pdf). Le manuel du RX-V685 décrit l'appareil comme compatible MusicCast **[V]** ; la liste exacte de ses programmes par cette API est **[NV]**.
- **[V, source secondaire]** Denon/Marantz : protocole texte sur TCP 23, commandes `MS…` pour le mode sonore (https://assets.denon.com/documentmaster/uk/avr1713_avr1613_protocol_v860.pdf , vu par un résultat de recherche, PDF non lu).
- Avis **[A]** : l'**application** peut, par son serveur, mettre l'ampli en `straight` et couper l'Enhancer quand elle ouvre une sortie multicanale, puis rendre la main. Pas depuis la page : la spécification ne mentionne aucun en-tête CORS **[NV]**. Rien de cela n'entre dans la lib (D4 : la lib ne connaît pas la sortie physique).

---

## E. Musique non spatialisée sur 7.1

Le cas : un accompagnement de blues, stéréo ou multipiste, sur un ampli 7.1. Fait de départ (D.1) : si la page a ouvert 8 canaux, l'ampli n'étend plus rien.

| #     | Stratégie                                                                                         | Avantages                                                                                                                         | Coûts et risques                                                                                                                                                                                                            | Avis [A]                                                                                  |
| ----- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 1     | Stéréo seule, sortie en **2 canaux**, ampli en extension (Dolby Surround, Neural:X, champ sonore) | meilleur algorithme disponible, réglé pour la pièce ; zéro calcul                                                                 | impose une destination à 2 canaux : **incompatible avec des voix en 7.1 dans la même page** ; changer `channelCount` en cours de lecture rouvre le flux (coupure probable, [NV]) ; résultat hors de portée des tests        | le bon choix d'une application **sans** voix spatialisées ; à l'application de le décider |
| 1 bis | Stéréo sur FL/FR dans un flux **8 canaux**, le reste à zéro                                       | bit pour bit ; repli stéréo trivial                                                                                               | cinq enceintes muettes                                                                                                                                                                                                      | **défaut de la lib**                                                                      |
| 2     | Copie sur toutes les enceintes                                                                    | trivial ; remplit la pièce                                                                                                        | l'image s'effondre vers l'enceinte la plus proche (effet de précédence), filtrage en peigne hors du point d'écoute ; +niveau à compenser (−4,8 dB pour 3 paires, à puissance constante)                                     | option « ambiance », jamais le défaut                                                     |
| 3     | Matrice passive : avant intact, surrounds = L−R retardé 10 à 20 ms, passe-bas, atténué            | très bon marché (retards, biquads, gains natifs) ; un signal mono (L=R) ne va **jamais** à l'arrière ; l'avant reste bit pour bit | l'ambiance dépend du mixage ; un instrument tout à gauche fuit à l'arrière (atténué, retardé : masqué par la précédence) ; centre dérivé `(L+R)/√2` **déconseillé** sans baisser L et R (rétrécit l'image, +3 dB au centre) | **option « étendue » recommandée**                                                        |
| 4     | Extension fréquentielle (extraction du centre et de l'ambiance par cohérence inter-canaux)        | séparation réelle centre/ambiance                                                                                                 | `AudioWorklet` STFT : latence d'une fenêtre (21 à 43 ms à 48 kHz, à rattraper sur l'image), bruit musical, coût non mesuré                                                                                                  | pas en première version ; laisser la place dans l'interface                               |
| 5     | Multipiste **placé** sur les enceintes (gains seuls)                                              | le meilleur résultat quand les pistes existent ; contrôle total ; testable                                                        | demande le multipiste ; charge = N tranches                                                                                                                                                                                 | **recommandé** quand le multipiste existe (voir politique ci-dessous)                     |
| 6     | Réverbération vers les surrounds (`ConvolverNode`), LFE synthétisé                                | enveloppement                                                                                                                     | c'est un **effet ajouté**, plus le programme ; LFE : double emploi avec la redirection des graves de l'ampli, +10 dB                                                                                                        | réverbération : insert créatif, jamais par défaut ; LFE : non                             |

Références : Avendano et Jot, « A Frequency-Domain Approach to Multichannel Upmix », JAES 52(7/8), p. 740-749, 2004 **[V, notice]** (https://www.aes.org/e-lib/browse.cfm?elib=13016). Matrices de type Pro Logic et coefficients exacts : **[NV]**, la ligne 3 est une matrice passive générique, pas une copie d'un décodeur de marque.

**La question de politique : placer un multipiste, est-ce spatialiser ? [A]**

Non, et la distinction existe déjà dans `policy.ts` : « `pan` : la balance gauche/droite de la tranche. Ce n'est PAS la spatialisation ».

- Le `pan` actuel est une loi d'amplitude entre deux enceintes. VBAP est **la même loi entre N enceintes** : des gains, rien d'autre. Ni filtre, ni retard, ni réverbération, ni atténuation de distance. Le spectre de la piste n'est pas touché ; sur une enceinte, la piste sort identique à l'entrée.
- `spatial` (HRTF) **transforme** le signal : filtrage par la tête (coloration), retard interaural, loi de distance. C'est ce que D3 interdit à une musique, à raison.
- Le mixage d'un multipiste en 5.1 ou 7.1 par panoramique d'amplitude est la pratique ordinaire des consoles surround (panners de station audionumérique, section F).

Proposition : un traitement **`placement`** (position d'une tranche sur la disposition d'enceintes déclarée, par gains seuls), permis à `voice` et `music`, interdit à `broadcast` comme `pan`. `spatial` reste réservé à `voice`. Au casque, une tranche `music` garde son `pan` stéréo ; son azimut de placement se replie sur le `pan` (projection frontale), ce qui donne un repli défini et testable. Les stratégies 1 bis, 2 et 3 ne sont pas des placements de tranche mais un **mode de diffusion** d'une tranche stéréo `music` (`"front"`, `"all"`, `"matrix"`), sous un traitement `upmix` propre, pour qu'on puisse l'interdire séparément.

Exemple de scène pour l'accompagnement de blues en multipiste **[A]** : batterie et basse devant (centre fantôme ou paire L-C-R), guitare rythmique vers +45°, clavier vers −45°, rien de sec derrière la tête ; l'ambiance éventuelle par la matrice (ligne 3) sur le bus. L'auditeur est un musicien face au groupe, pas au milieu.

---

## F. Art antérieur

- **[V] three.js `PositionalAudio`** : un `PannerNode` créé avec `panningModel = 'HRTF'` en dur, sans mode enceintes (https://github.com/mrdoob/three.js/blob/dev/src/audio/PositionalAudio.js). Le web « 3D » est binaural par défaut ; personne ne vise l'ampli 7.1.
- **[V] Logic Pro, panner surround** : un palet dans un champ circulaire vu de dessus, et un paramètre d'élévation « between ear-level speaker channels (0°) and height speaker channels (90°) […] only available if the current surround format has height speakers » (https://support.apple.com/guide/logicpro/lgcp7a500829/mac , vu par extrait de recherche). C'est exactement le couple « vue de dessus + hauteur à part » retenu.
- **[V] SPARTA** : suite de greffons de spatialisation, **GPL-3.0** : idées seulement, aucun code réutilisable sous Apache 2.0 (https://api.github.com/repos/leomccormack/SPARTA).
- **[NV]** Dolby Atmos Renderer, panners de Pro Tools, dearVR, IRCAM Spat, Babylon.js : non relus aujourd'hui. De mémoire, tous montrent une vue de dessus avec les enceintes ou la tête, et la hauteur par un second contrôle ou une seconde vue.
- Idées réutilisables **[A]** :
  - le palet **et** des champs numériques (azimut, distance, hauteur) : le palet pour le geste, les nombres pour la reprise exacte ;
  - les autres sources en points pâles, cliquables pour changer de tranche sans fermer la fenêtre ;
  - les dispositions prédéfinies (ligne, arc, cercle) comme **fonctions pures** de `model/` : N sources → N positions ; testables sans son ;
  - en mode enceintes, dessiner les enceintes de la disposition déclarée et mettre en évidence la paire active (c'est VBAP rendu visible) ;
  - double-clic = retour devant (0°, distance de référence).
- **Clavier [A]** : le palet est un contrôle à deux axes ; l'exposer comme deux curseurs ARIA (`role="slider"`, azimut et distance) plus un troisième pour la hauteur. Flèches gauche/droite : azimut ±5° (±1° avec Maj) ; haut/bas : distance ; Page précédente/suivante : hauteur ; Origine : devant. `aria-valuetext` en clair (« 30° à droite, 1,5 m »). Modèle : https://www.w3.org/WAI/ARIA/apg/patterns/slider/ **[NV, non relu]**.

---

## G. Coût sur matériel faible

- **[NV]** Aucun chiffre publié trouvé pour `PannerNode` HRTF contre `equalpower` sur un processeur ARM de faible puissance. Seul indice : un ticket Mozilla attribue environ 20 % du temps d'un banc « source simple » au `PannerNode` (https://bugzilla.mozilla.org/show_bug.cgi?id=1851758 , vu par résumé de recherche).
- **[M]** Rendu hors ligne sous Node (`node-web-audio-api` 2.2.0, moteur Rust, **pas Chrome**), 20 s à 48 kHz, 6 oscillateurs en dent de scie, médiane de 5 rendus :

| Scène                                                   | Temps de rendu | Par source et par seconde de son |
| ------------------------------------------------------- | -------------- | -------------------------------- |
| 6 oscillateurs seuls                                    | 31 ms          | —                                |
| 6 × `PannerNode` `equalpower` (2 canaux)                | 98 ms          | ≈ 0,06 % d'un cœur               |
| 6 × 8 `GainNode` vers un merger 8 canaux (VBAP au pire) | 140 ms         | ≈ 0,09 %                         |
| 6 × `PannerNode` `HRTF`                                 | 2 479 ms       | ≈ 2,0 %                          |

- Lecture **[A]** : le HRTF coûte 20 à 35 fois le panoramique simple ; le placement sur 8 enceintes par gains est du même ordre qu'`equalpower`. Sur un processeur dix fois plus lent, 6 voix HRTF pèseraient lourd sur le fil audio, 6 voix placées par gains presque rien. Mais l'implémentation de Chrome (FFT, k-rate) n'est pas celle-ci : **ne rien décider sur ces chiffres**.
- **À mesurer dans Chrome, sur le cas défavorable** :
  1. `maxChannelCount` avec chaque profil de sortie, avant et après réglage de `pulse.default.position` ;
  2. charge du fil audio (`AudioContext.renderCapacity` s'il est disponible **[NV]**, sinon décrochages comptés) pour 6 voix : `"stereo"`, `"hrtf"`, placement 8 canaux ;
  3. coût de la seule ouverture d'un flux 8 canaux (6 canaux de silence en plus) par rapport à 2 ;
  4. la matrice passive (stratégie 3) seule.
- **[A]** Conformément à la règle du projet, aucun seuil de la lib ne se cale sur ces mesures : elles disent à l'application quoi déclarer.

---

## Recommandations pour l'ADR

### R1. Modes et noms

Un **mode d'écoute déclaré** (D4 : jamais deviné), global au moteur :

```ts
type ListeningMode =
  | { mode: "stereo" } // défaut, inchangé
  | { mode: "hrtf" } // casque, nom déjà posé en D9
  | { mode: "speakers"; layout: "5.1" | "7.1" | readonly ISpeaker[] };

interface ISpeaker {
  channel: number; // index dans la destination
  azimuth: number; // degrés, 0 devant, positif à DROITE
  elevation?: number; // défaut 0
  lfe?: boolean; // exclu du panoramique
}
```

- `"5.1"` et `"7.1"` sont des tables de la lib : ordre de Chromium (A.2), angles ITU (C.1). Une liste d'`ISpeaker` couvre le reste sans nouveau mode.
- `"speakers"` n'est accepté que si `destination.maxChannelCount` couvre la disposition ; sinon refus **codé** (D11), pas de repli silencieux. Le repli est une décision de l'application.

### R2. Position d'une tranche

```ts
interface ISourcePosition { azimuth: number; elevation: number; distance: number }
strip.place(position)            // traitement "placement" ou "spatial" selon le mode et le kind
strip.position                   // lecture
layoutPreset("line" | "arc" | "circle", count, options): ISourcePosition[]   // model/, pur
```

- Convention unique : azimut en degrés, 0 devant, positif à droite, −180 à +180 ; élévation −90 à +90 ; distance en mètres. Conversions (ITU positif à gauche, repère Web Audio `x = d·sin(az)·cos(él)`, `y = d·sin(él)`, `z = −d·cos(az)·cos(él)`) dans un seul fichier de `model/`.
- La position appartient à la tranche et **survit au changement de mode** : `"stereo"` la replie sur `pan` (sinus de l'azimut frontal), `"hrtf"` l'utilise entière (élévation bornée à −45°), `"speakers"` ignore l'élévation sans enceintes hautes.
- Tout mouvement passe par `setTargetAtTime` (D5). En HRTF les paramètres sont k-rate : la rampe se fait par blocs de 128, à vérifier par le critère de dérivée seconde.

### R3. Lib et application

| Dans la lib                                                                                                         | À l'application                                                                     |
| ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| les trois rendus derrière une interface (`StereoPannerNode` ; `PannerNode` HRTF ; gains VBAP + `ChannelMergerNode`) | déclarer casque ou enceintes, et la disposition                                     |
| tables 5.1 / 7.1, VBAP 2D, loi à puissance constante                                                                | réglages du système (profil de sortie, `pulse.default.position`, disposition macOS) |
| politique (`placement`, `upmix`, `spatial`)                                                                         | piloter l'ampli (programme `straight`, Enhancer coupé) par son serveur              |
| dispositions prédéfinies, conversions d'angles (`model/`)                                                           | choisir 2 ou 8 canaux pour une page de musique seule (stratégie 1 contre 1 bis)     |
| mode de diffusion d'une tranche stéréo (`front`, `all`, `matrix`)                                                   | proposer le test d'identification des enceintes à l'utilisateur                     |
| la fenêtre de placement (console, couche 2), clavier compris                                                        |                                                                                     |
| un signal d'identification canal par canal (utilitaire)                                                             |                                                                                     |

### R4. Politique par `kind`

| Traitement                                                     | `voice`  | `music`    | `broadcast` |
| -------------------------------------------------------------- | -------- | ---------- | ----------- |
| `pan` (2 enceintes)                                            | permis   | permis     | interdit    |
| **`placement`** (N enceintes, gains seuls)                     | permis   | **permis** | interdit    |
| **`upmix`** (diffusion d'une tranche stéréo : `all`, `matrix`) | interdit | permis     | interdit    |
| `spatial` (HRTF, distance, réverbération de scène)             | permis   | interdit   | interdit    |

- `broadcast` en mode `"speakers"` : FL/FR bit pour bit, comme aujourd'hui en stéréo.
- Une tranche `music` en mode `"hrtf"` reste en `pan` : la musique au casque n'est pas spatialisée.

### R5. Musique sur 7.1

1. Défaut : `front` — stéréo intacte sur FL/FR, six autres canaux à zéro.
2. Option : `matrix` — avant intact ; latéraux et arrières alimentés par L−R, retard distinct par paire (10 à 20 ms), passe-bas, niveau réglable ; pas de centre dérivé ; pas de LFE.
3. Multipiste : `placement` de chaque piste, scène frontale par défaut (disposition `arc`).
4. `all` : disponible, nommé pour ce qu'il est (ambiance).
5. Extension fréquentielle : hors première version.

### R6. Critères de test chiffrables

Sous Node (`OfflineAudioContext` à 8 canaux, mesuré possible en 2.2.0) :

- **Identité** : `music` en `front` sur 8 canaux → canaux 0 et 1 identiques à l'entrée (écart 0), canaux 2 à 7 nuls.
- **VBAP sur une enceinte** : pour chaque enceinte de la disposition, source à son azimut → ce canal porte toute l'énergie, les autres sous −60 dB.
- **VBAP entre deux enceintes** : exactement 2 canaux non nuls ; somme des carrés des gains = 1 à ±0,1 dB.
- **Tour complet** (0° → 360° en rampe) : puissance totale constante à ±0,1 dB ; critère D5 tenu (dérivée seconde ≤ × 1,44).
- **Ordre des canaux** : +90° → canal 7 ; +135° → canal 5 ; −90° → 6 ; −135° → 4 ; 0° → 2 (ordre Chromium).
- **LFE** : canal 3 strictement nul dans tous les tests de placement.
- **Aucun mixage implicite** : une tranche mono placée à 30° à droite ne met rien dans le canal 0 (garde contre A.1).
- **Matrice** : avant bit pour bit ; entrée mono (L=R) → surrounds sous −80 dB ; retard mesuré par corrélation = consigne à ±1 échantillon ; niveau des surrounds = consigne à ±0,5 dB.
- **HRTF, indices seulement** : bruit large bande à +90° → droite − gauche ≥ 3 dB ; à −90° l'inverse, symétrie à ±1,5 dB ; à 0° écart ≤ 1,5 dB ; signe du retard interaural par corrélation croisée ; aucun `NaN` ; critère D5 pendant un déplacement. (Repères mesurés aujourd'hui sous Node, dent de scie 300 Hz : 3,9 dB, 3,8 dB, 0,5 dB.)
- **Repli** : même scène rendue en `"stereo"` → `pan` = sinus de l'azimut frontal, à ±0,01.
- **Dispositions** : `layoutPreset("circle", 6)` → 6 azimuts espacés de 60° ; fonctions pures, sans contexte audio.

Au banc Chrome :

- `maxChannelCount` relevé et journalisé à l'ouverture et après chaque changement de sortie ;
- identification : une sortie virtuelle 8 canaux du système, enregistrée, prouve que le canal i de la page arrive à la position nommée attendue (automatisable) ; puis une écoute sur l'ampli, enceinte par enceinte (humaine, une fois par banc) ;
- HRTF de Chrome : mêmes indices que sous Node, tolérances identiques, jamais de comparaison d'échantillons entre les deux moteurs ;
- charge : les quatre mesures de la section G.

### R7. Pièges à inscrire

1. Mixage implicite vers 6 ou 8 canaux : mono → centre seul (6) ou avant gauche seul (8).
2. `"speakers"` n'existe pas en 7.1 : la destination est `"discrete"`, l'ordre est celui de Chromium, à re-vérifier pour Firefox et Safari.
3. `maxChannelCount` peut mentir vers le bas : format par défaut du serveur de son, protection contre le pistage, disposition système en « Stéréo ».
4. Latéral et arrière se croisent selon la convention de chaque étage HDMI : test d'identification par banc.
5. En 8 canaux, l'ampli n'étend plus la stéréo ; « 7ch Stereo » et « 2ch Stereo » replient la scène.
6. Enhancer, champs sonores, extension de l'ampli ou du serveur de son : à couper avant toute mesure.
7. LFE : rien par défaut ; +10 dB à la restitution.
8. HRTF : sortie stéréo seulement, k-rate, 256 échantillons de latence dans Chromium, élévation bornée à −45° ; jamais dans une sortie en flux (D9).
9. HRTF de Node ≠ HRTF de Chrome (sujet différent).
10. Sorties secondaires (`MediaStreamAudioDestinationNode`) : stéréo ; le multicanal passe par la destination du contexte.
11. Un média 5.1 dans `createMediaElementSource` est replié par l'entrée de tranche (`channelCount = 2`) : à décider plus tard s'il faut une tranche 5.1 → 7.1 directe.
12. Azimut : ITU positif à gauche, interface positive à droite.

---

## Limites de cette veille

- Rien n'a été mesuré dans un navigateur ni sur l'ampli : tout ce qui touche à `maxChannelCount` réel, à l'ordre des canaux en bout de chaîne et à la charge du fil audio est du code lu ou **[NV]**.
- Firefox et Safari : seul le calcul de `maxChannelCount` et le jeu de HRTF ont été lus.
- Articles fondateurs : seules les notices de Pulkki 1997, Zotter et Frank 2012, Avendano et Jot 2004 ont été vérifiées ; les textes n'ont pas été relus. Les références de psychoacoustique (confusions avant/arrière, externalisation) sont citées de mémoire, marquées **[NV]**.
- Manuel Yamaha : texte extrait du PDF officiel ; les tableaux (liste exacte des programmes, valeurs par défaut) sont mal sortis de l'extraction et n'ont pas été exploités.
- Les coûts mesurés le sont sur le moteur Rust de `node-web-audio-api`, pas sur celui de Chrome.
