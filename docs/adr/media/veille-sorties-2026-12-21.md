---
title: "Veille — les sorties de la console : son, image, réseau"
lang: fr
publish: false
tags: [media, veille]
---

# Veille — les sorties de la console : son, image, réseau

_Veille du 2026-12-21, faite par trois recherches web bornées (budget d'appels fixé), recoupées avec l'état de la lib. Sujet : ce qu'est une SORTIE d'une console de régie (familles, format, retard, mesure, destination), ce que le navigateur permet pour l'envoyer vers un appareil, un écran ou le réseau, et les tolérances de calage son/image. « Vérifié » : texte de la source primaire lu (spec, norme, manuel, code source, tracker). « Rapporté » : vu seulement dans un extrait de recherche ou une source secondaire. Rien ici n'est encore une décision : l'ADR tranchera._

Sources primaires lues : spec Web Audio (Editor's Draft), Audio Output Devices API, Window Management, Presentation API, Remote Playback, Document Picture-in-Picture, `requestVideoFrameCallback`, données de compatibilité de MDN (`browser-compat-data`, branche `main` du 2026-12-21), trackers Chromium, WebKit et Bugzilla, code source de Chromium et de libwebrtc, ITU-R BT.1359-1, ITU-R BS.775-4, EBU R 37, EBU R 128 (2023), RFC 9725 (WHIP), RFC 7587 (Opus en RTP), manuel d'une console broadcast (Calrec Brio 36, 926-219 Iss3). Non lus en entier : manuel Yamaha CL, guide du Dolby Atmos Renderer, ATSC IS-191, spec HDMI (non publique), textes AES67 et SMPTE ST 2110 (payants).

Dans les données MDN, Edge suit Chrome (Chromium) : il n'est pas répété.

## 0. Ce que la lib a déjà

- **Sorties en flux** (ADR D6, mesuré le 2026-12-05) : `addOutput(id, feed)` copie `master`, un sous-groupe ou un auxiliaire vers un `MediaStreamAudioDestinationNode` (`.stream` pour un pair WebRTC, un enregistreur) ; mono par défaut vers WebRTC. **Mix-minus** (`createMixMinus`) par somme de N − 1 envois, jamais par soustraction.
- **Auxiliaires** (`addAux`, envois pré ou post-fader), reliés à rien : on les écoute en solo AFL.
- **Solo** : PFL / AFL, bus de solo à la place du master ou à part (`soloRoute`) ; « écouter avant de prendre » (`audition`).
- **Appareils** (`engine/AudioOutputs.ts`) : la régie change d'appareil par `AudioContext.setSinkId()` ; un bus de plus part par `MediaStreamAudioDestinationNode` → `<audio>` → `setSinkId`, sur un autre quartz, à quelques dizaines de millisecondes.
- **Format** : UN mode d'écoute global (`listen` : stéréo, casque binaural, 5.1, 7.1) ; les sorties en flux et l'enregistrement reçoivent le **rendu stéréo parallèle** (D14). Le binaural est posé sur le master seul (D22, point 6 : « un choix par sortie relève du chantier des sorties »). Brassage des enceintes : `speakerPatch`.
- **Horloge** (D18, F8) : la régie est battue par la carte son ; les sorties secondaires ne sont pas à l'échantillon et l'écran le dit ; `outputLatency` relu à chaque recalage ; un **retard son/image réglable par source** est décidé.
- **Image** : le master image (ANTENNE, PRÊT) dans le Worker du mélangeur ; « plusieurs écrans » écrit dans D18 (fenêtre propre, Window Management) mais non fait.
- **Calage mesurable** : le décompte de D19 a un flash et un blip calés (banc « synchro »).

## 1. Les familles de sorties d'une console

D'après le manuel Calrec Brio 36 (vérifié, sauf mention).

| Sortie                           | Ce que dit la source                                                                                                                                                                                             | Statut      |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| **Mains** (master)               | « Mains are primarily used to feed transmission and/or recording devices » ; « can have Equaliser, Dynamics and Delay processing applied » (p. 31-32).                                                           | vérifié     |
| **Auxiliaires**                  | Un niveau et une prise (pré/post) par tranche et par aux ; « Auxes cannot be routed to any other bus/output » ; coupure logique du pré-fader pour les retours à l'antenne. EQ, dynamique et retard possibles.    | vérifié     |
| **N-1 / mix-minus**              | « Each channel and group has a dedicated mix minus output […] fed by either the auto minus bus or an aux bus » (p. 167) ; ressources partagées avec les sorties directes (« pool of 64 resources », p. 94).      | vérifié     |
| **Sorties directes**             | « Direct outputs can be pre EQ, pre fader or post fader » ; écoute AFL de la sortie directe ; talkback qui la remplace.                                                                                          | vérifié     |
| **Matrices**                     | Bus qui mélangent des bus ; envoi, balance et pré/post vers un bus MATRIX (manuel Yamaha CL).                                                                                                                    | rapporté    |
| **PFL / AFL / écoute de sortie** | « the PFL bus outputs a pre-fader version » ; « Output Listen: […] the feed is taken post output delay » (p. 31-32, 153-154).                                                                                    | vérifié     |
| **Monitoring** (régie, studio)   | « Each monitor output is available for patching to any I/O output port » ; écoute « at either its current path width (full), using the left, right and centre speakers (3 stereo), in stereo or mono » (p. 151). | vérifié     |
| **Mesure**                       | Sorties de vumètres dédiées (« four user meter outputs », p. 32).                                                                                                                                                | vérifié     |
| **Talkback**                     | Une sortie talkback câblable ; « Reverse Talkback » (p. 165).                                                                                                                                                    | vérifié     |
| **Oscillateur**                  | Ton fixe ou balayage 20 Hz – 20 kHz, en mono, stéréo ou 5.1, chaque voie coupable ; le passage à l'antenne efface tout ton routé (p. 97-98).                                                                     | vérifié     |
| **Solo-in-place**                | Aucune source lue.                                                                                                                                                                                               | non vérifié |

**Le brassage (patch).** Chaque sortie (main, aux, directe, mix-minus, monitoring, ton, talkback, mesure) est une RESSOURCE qu'on brasse vers un port d'entrée/sortie : « available for patching », répété dans tout le manuel (vérifié). La sortie logique et le port physique sont deux choses.

## 2. Le format est un réglage de la sortie

- **Repli ITU** (vérifié, ITU-R BS.775-4, Annexe 4, Table 2, 3/2 → 2/0) : L = L + 0,7071·C + 0,7071·LS ; R = R + 0,7071·C + 0,7071·RS. Le LFE n'entre pas dans ces équations ; l'Annexe 7 (LFE) n'a pas été lue. La table donne aussi les replis 1/0, 3/0, 2/1, 3/1 et 2/2.
- **Repli d'une console broadcast** (vérifié, Calrec p. 180) : « Downmixing happens automatically whenever a surround feed is routed to a non-surround destination. All internal downmixing uses LoRo values » ; cinq niveaux réglables par tranche (LR, C, LFE, LsRs, global), avec des valeurs par défaut par spectacle. Le repli y est donc un réglage, et la norme donne le défaut.
- **Monitoring en repli** (rapporté, aide Steinberg) : jusqu'à quatre sorties de monitoring, « each can have its own downmix settings », et une sortie casque à part.
- **Binaural sur la sortie casque seule** (rapporté, guide du Dolby Atmos Renderer) : « The headphone outputs provide Renderer stereo headphone (stereo or rendered binaural Dolby Atmos audio) output ». Les enceintes restent dans leur format pendant que la sortie casque est rendue en binaural. La simultanéité exacte n'est pas vérifiée dans le texte primaire.

## 3. Mesure, retard et sécurité par sortie

- **Sonie** (vérifié, EBU R 128, 2023) : cible −23,0 LUFS, tolérance ±1,0 LU en direct ; crête vraie −1 dBTP au plus en production (tolérance de mesure ±0,3 dB) ; mesure BS.1770 avec portillonnage, EBU Tech 3341, « measured in its entirety ». R 128 ne parle pas de mesure « par sortie » ; la console en a (« Bus and Output Meters », « Loudness Meters » : titres lus, contenu non lu).
- **Retard de sortie** (vérifié, Calrec) : « Output delay: up to 5.4 s available per path » ; retards d'entrée, de tranche et de sortie cumulables ; écoute après le retard de sortie. Yamaha CL (rapporté) : retard de port de sortie de 0 à 1 000 ms, pour des enceintes éloignées.
- **Protection à l'antenne** : chapitres « ON AIR PROTECTION », « CUT/DIM Loud Speakers », « Mic Open Systems » (Calrec p. 188-194 : titres seulement).
- **Limiteur de sortie, sortie de secours** : non vérifiés (aucune source primaire lue).

## 4. Le son vers un appareil, dans le navigateur

**Choisir l'appareil d'un élément média** (Audio Output Devices API, vérifié) :

- `setSinkId` est refusé sans la permission policy « speaker-selection » (`NotAllowedError`) ; un geste de l'utilisateur n'est pas exigé, mais le navigateur MAY refuser sans lui ; la liste des sorties s'ouvre aussi par la permission micro ; `selectAudioOutput()` ouvre un sélecteur.

|                                        | Chrome               | Firefox                     | Safari                |
| -------------------------------------- | -------------------- | --------------------------- | --------------------- |
| `HTMLMediaElement.setSinkId`           | 49 (pas sur Android) | 116                         | 18.4 (macOS)          |
| `selectAudioOutput`                    | non                  | 116                         | non                   |
| `AudioContext.setSinkId`, `sinkchange` | 110                  | non (bug 1942786, ASSIGNED) | non (bug 328926, NEW) |
| `AudioContext.onerror`                 | 128                  | non                         | non                   |
| `outputLatency`                        | 102                  | 70                          | 18.4                  |
| `playbackStats`                        | 146                  | non                         | non                   |

- **`AudioContext.setSinkId`** (vérifié, Web Audio) : `{ type: "none" }` rend le graphe sans appareil ; le rendu est mis en pause, le contexte passe « suspended », puis `sinkchange` et retour à « running » ; un échec rejette en `InvalidAccessError`.
- **Multicanal** (vérifié) : `maxChannelCount` peut dépasser 2 si le matériel le permet. Chromium (`renderer_webaudiodevice_impl.cc`) annonce le plus grand des canaux préférés du système et des canaux du matériel ; au-delà de la disposition préférée, les canaux ne sont « addressable as discrete outputs ». `MediaStreamAudioDestinationNode` : 8 canaux au plus (`kMaxChannelCountSupported = 8`), et le lecteur d'une piste locale garde la disposition de la source (`track_audio_renderer.cc`) ; le mixage final dans le service audio n'a pas été lu. Rapporté : Safari macOS et iOS annoncent `maxChannelCount = 2` sur une sortie stéréo.
- **Plusieurs contextes, plusieurs quartz** (vérifié) : la spec ne dit RIEN de la dérive (le mot n'y est pas) ; elle impose le rééchantillonnage quand la fréquence du contexte diffère de l'appareil. Chromium recale l'horloge d'une piste lue par `<audio>` sur celle de la sortie (`AudioShifter`) : la dérive y est absorbée, l'alignement à l'échantillon n'existe pas.
- **`playbackStats`** (vérifié ; ancien nom `playoutStats`, gardé en alias déprécié depuis Chrome 146) : `underrunDuration`, `underrunEvents`, `totalDuration`, latences moyenne, mini et maxi, `resetLatency()` ; mis à jour une fois par seconde, seulement si l'onglet est visible ou la permission micro accordée.
- **Appareil débranché** (vérifié) : pour un `<audio>`, « the user agent must take no action […] playback will continue as normal » — le son part dans le vide, sans événement (écouter `devicechange`). Pour un `AudioContext`, `onerror` couvre l'échec d'ouverture, le débranchement en cours de lecture et une panne signalée par le système.

## 5. L'image vers un écran

- **Window Management** (vérifié, Editor's Draft du 2026-12-11) : permission « window-management » ; `getScreenDetails()` (§ 3.2) ; `requestFullscreen({ screen })` est une PRÉFÉRENCE (« User agents are always free to honor user preference ») ; une activation de l'utilisateur est exigée, sauf pour un `window.open` lancé juste après un plein écran sur un autre écran (§ 3.2.9, 3.5.1) : un clic peut mettre une fenêtre en plein écran sur l'écran 2 et en ouvrir une autre. Support : Chrome 100 ; ni Safari ni Firefox (WebKit : position ouverte, étiquettes « privacy » et « annoyance »).
- **Presentation API** (vérifié) : Candidate Recommendation de 2017 ; mode 1-UA (le navigateur dessine et envoie) ou 2-UA (l'écran charge la page) ; rien sur la latence. Chrome 47 seulement.
- **Remote Playback** : confie la lecture à un appareil distant ; pas un outil de régie.
- **Document Picture-in-Picture** (vérifié, brouillon WICG) : une fenêtre HTML toujours au premier plan, ni placée ni en plein écran par le site. Utile pour une petite fenêtre de contrôle (vumètres, horloge), pas pour une sortie image. Chrome 116, Firefox 151.
- **Quand une image s'affiche** : `requestVideoFrameCallback` (vérifié) donne `presentationTime` (image remise au compositeur) et `expectedDisplayTime` (attendue à l'écran), parfois « one v-sync late » ; Chrome 83, Safari 15.4, Firefox 132. Pour un canvas ou WebGPU, aucune spec lue. La **latence propre d'un écran externe** n'est exposée par aucune API trouvée.

## 6. Le calage son/image

Convention de BT.1359 : positif = son en avance sur l'image.

| Source                          | Seuils                                                                                                                                                                   | Statut                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| ITU-R BT.1359-1, considérant g) | détectable de +45 à −125 ms ; acceptable de +90 à −185 ms                                                                                                                | vérifié                                                       |
| BT.1359-1, recommande 2         | de bout en bout : jamais au-delà de +90 / −185 ms                                                                                                                        | vérifié                                                       |
| BT.1359-1, recommandes 3 et 4   | source → zéro de référence : +25 / −100 ms ; régie finale → émetteur : +22,5 / −30 ms                                                                                    | vérifié                                                       |
| EBU R 37                        | par étape : son de 5 ms en avance à 15 ms en retard ; de bout en bout : ≤ 40 ms en avance, ≤ 60 ms en retard ; mesure par un blip de 1 kHz et un flash blanc d'une image | vérifié                                                       |
| ATSC IS-191                     | +15 / −45 ms à l'entrée des codeurs                                                                                                                                      | rapporté (texte introuvable ; convention de signe à vérifier) |

- **Le zéro de référence** est pris à la régie finale (BT.1359-1, recommande 1). EBU R 37 : dans le fichier, son et image restent alignés, « not advanced or retarded to account for down-stream processing delays ».
- **HDMI** (rapporté, spec non publique) : le bloc HDMI de l'EDID peut porter une latence vidéo et une latence audio ; une source peut retarder le son de la différence. Aucune API navigateur ne l'expose.
- **Pratique des régies logicielles** (rapporté) : un retard audio en ms sur la sortie externe, l'enregistrement et le stream, et un retard par entrée (vMix) ; un retard par entrée micro en images (ATEM Mini). Aucun texte officiel lu ne décrit un retard par sortie quand le son et l'image partent sur deux appareils différents.

## 7. Les sorties réseau

- **WHIP** (vérifié, RFC 9725, Standards Track, 2025) : offre SDP en POST, session par `Location` ; « WHIP only supports a single MediaStream » et pas deux pistes du même type : UNE piste son par session. Pas une API navigateur : `fetch` + `RTCPeerConnection`.
- **Opus en RTP** (vérifié, RFC 7587) : `stereo` est une préférence du récepteur, `sprop-stereo` une indication de l'émetteur ; « The number of channels MUST be 2 » dans `a=rtpmap`. Rien au-delà du stéréo.
- **Opus multicanal en WebRTC** (vérifié dans libwebrtc) : l'encodeur multicanal existe, mais n'est jamais annoncé (`NotAdvertised<AudioEncoderMultiChannelOpus>`). Normalisation : brouillon individuel draft-shin-avtcore-rtp-multi-opus-05 (2026-11-23), non adopté. Rapporté : l'annoncer demande de réécrire le SDP à la main.
- **WebCodecs Opus** : rien sur plus de 2 canaux dans le registre (vérifié).
- **MediaRecorder** : présent partout ; le multicanal n'est documenté nulle part (non vérifié).
- **AES67, SMPTE ST 2110-30** (rapporté, source secondaire) : audio en RTP/UDP, 48 kHz, L16/L24, paquets de 1 ms, horloge PTP. Hors du navigateur : par un serveur ou une passerelle seulement.

## 8. Ce que cela change pour la lib (pistes pour l'ADR, rien de décidé)

1. **Une sortie est un objet à part entière**, comme dans une console broadcast : une **source** (master, sous-groupe, aux, mix-minus, solo, monitoring), un **format** (mono, stéréo, 5.1, 7.1, binaural), un **repli** (défaut BS.775 Table 2, réglable), un **retard**, une **mesure** (vumètre, sonie R 128), un **mute**, et une **destination** (appareil, flux, enregistrement, écran) brassée à part.
2. **Le binaural devient le format d'une sortie**, pas un mode du master : la salle en 5.1 ou 7.1, le casque de la régie en binaural, en même temps — comme le Renderer de référence (rapporté). Coût : un encodeur ambisonique par tranche placée est déjà payé au casque (D22) ; il faut un bus ambisonique et un décodeur par sortie binaurale, ou un bus partagé.
3. **Un seul quartz à l'échantillon** : seule la sortie du contexte (`AudioContext.setSinkId`, Chrome seulement) est à l'échantillon ; toute autre sortie physique passe par un `<audio>` sur un autre quartz, rééchantillonnée, quelques dizaines de ms plus tard. Une carte multicanale (ou un périphérique agrégé du système) est la seule façon d'avoir plusieurs sorties alignées : la lib doit savoir répartir les sorties logiques sur les canaux d'UNE sortie physique (brassage).
4. **Le calage image/son par sortie** : un retard réglable par sortie, mesuré par le flash et le blip du décompte (D19), à tenir dans EBU R 37 (+40 / −60 ms de bout en bout) ; `outputLatency` et `expectedDisplayTime` ne suffisent pas (latence de l'écran inconnue).
5. **Safari et Firefox** n'ont pas `AudioContext.setSinkId` : la console y sort sur l'appareil par défaut du système ; les autres sorties passent par `<audio>` (Firefox 116, Safari 18.4 macOS). Refus codés, jamais un silence.
6. **Sorties réseau** : stéréo seulement de façon normalisée (RFC 7587) ; une piste par session WHIP ; le multicanal par WebRTC attend une norme.
7. **Surveillance** : `playbackStats` (Chrome 146) donne les trous de lecture d'une sortie ; `onerror` et `devicechange` disent un appareil perdu — à montrer à l'écran (alarmes de D18).

## 9. Non vérifié

- Manuel Yamaha CL (matrices, cue), guide du Dolby Atmos Renderer : PDF non lus ici.
- Solo-in-place, limiteur de sortie, sortie de secours, BS.775 Annexe 7.
- ATSC IS-191 ; HDMI, CTA-861, CEC dans le texte primaire.
- Support réel de la permission policy « speaker-selection » ; `setSinkId` sur iOS ; `getOutputTimestamp` (texte non lu).
- Multicanal par une piste `MediaStream` dans Firefox et Safari ; enregistrement multicanal par `MediaRecorder`.
- Position de Mozilla sur Window Management et Presentation.
