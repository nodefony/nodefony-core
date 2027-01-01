---
title: "Veille — sortir la console sur une TV par AirPlay"
lang: fr
publish: false
tags: [media, veille]
---

# Veille — sortir la console sur une TV par AirPlay

_Veille du 2026-12-22, faite par recherche web bornée (budget d'appels fixé) et par deux relevés avec une vraie TV (`dns-sd`, `system_profiler`). Sujet : envoyer l'image et le son d'une sortie de la console (D25, `#media/web/screens`) vers une TV qui est un récepteur AirPlay 2 (ici une TV webOS), par tous les chemins possibles, AirPlay ou non. « Vérifié » : texte de la source primaire lu. « Rapporté » : source secondaire, projet libre ou extrait de recherche. « Non trouvé » : cherché, aucune source. « Non mesuré » : à mesurer sur la vraie TV (§ 8). Rien ici n'est une décision : l'ADR tranchera._

Sources primaires lues : W3C Remote Playback API (Candidate Recommendation Draft du 2024-04-30), article de webkit.org « How to use Media Source Extensions with AirPlay » (2024-02-16), tickets WebKit 281693 et 246466, RFC 8216 (HLS), draft-pantos-hls-rfc8216bis-17, « HLS authoring specification for Apple devices », guide Apple « AirPlay Overview » (archive), aide Apple du Mac « Stream video and audio with AirPlay », transcription de la session WWDC 2017 n° 509 « Introducing AirPlay 2 », article de developer.chrome.com sur Window Management, pages du fabricant « Web API and Web Engine » et « Streaming protocol & DRM » de webOS TV. Sources NON officielles lues (rétro-ingénierie, à prendre comme « rapporté ») : « Unofficial AirPlay Protocol Specification » (openairplay), documentation de pyatv, de Shairport Sync, d'UxPlay, d'OwnTone, d'airplay2-rs et d'OpenAir.

**Apple ne publie pas le protocole AirPlay.** Tout ce qui décrit ses échanges vient de la rétro-ingénierie : « All these information have been gathered by using various techniques of reverse engineering, so they might be somewhat inaccurate and incomplete » (spec non officielle, introduction).

## 0. Ce qu'on a déjà, et ce qu'on a relevé

- **La lib** (`#media/web/screens`, D25 décision 5) : une fenêtre en plein écran par écran (`getScreenDetails`, `requestFullscreen({ screen })`), le son de la sortie par un `<audio>` + `setSinkId`, un calage qui retarde le SON de 0 à `SYNC_DELAY_MAX_MS` = 1 000 ms, jugé contre EBU R 37. **La lib ne retarde pas l'image** (`sync.ts` : `imageDelayMs` dit seulement de combien il faudrait).
- **L'enregistrement** (`#media/record`, D17) : des segments fMP4 de 6 s et une liste HLS `EVENT` (RFC 8216 § 4.3.3.5) déposés sur le serveur par `PUT`.
- **Relevé du 2026-12-22** (`dns-sd -B/-L _airplay._tcp`) : la TV s'annonce en AirPlay avec un champ `features`. Lus avec la table NON officielle des drapeaux : bit 4 (HTTP Live Streaming), bit 7 (recopie d'écran), bit 9 (audio), bits 40 et 41 (audio tamponné, PTP : AirPlay 2), bits 43, 46 et 48 (appairage système, HomeKit, transitoire). Le bit 0 (« Video ») n'est pas posé ; le bit 42 (recopie multi-codec) non plus. Sens exact de ces bits : rapporté.
- **Même jour, sur le Mac (macOS 15), TV allumée mais non connectée** (`system_profiler`) : la TV n'est ni dans les écrans ni dans les sorties son. Un récepteur AirPlay n'existe pour le système qu'une fois connecté ; aucun navigateur ne peut donc le lister avant (constat sur un cas, cohérent avec l'absence de la TV dans `enumerateDevices`).
- **Le navigateur d'une TV webOS 6.x** repose sur **Chromium 79** (table du fabricant, vérifié). Ce n'est pas un navigateur récent : voir § 5.

## 1. Les trois façons d'atteindre un écran distant (W3C)

Remote Playback API, § 2 (vérifié), nomme trois cas :

- **mirroring** : le système envoie à l'écran distant ce qu'il affiche déjà (« commonly referred to as the media mirroring case ») ;
- **remoting** : le navigateur va chercher le média et envoie les données à l'appareil ;
- **flinging** : l'appareil va chercher le média lui-même, le navigateur ne lui passe que la source.

AirPlay fait le premier (recopie de l'écran, § 2) et le troisième (lecture d'une URL, § 3). Le cas « remoting » d'un flux vivant du navigateur n'existe pas dans Safari (§ 3, ticket 281693).

## 2. Chemin A — macOS : la TV devient un écran (Recopie de l'écran, « étendre »)

- **Ce que dit Apple** (aide du Mac, vérifié) : après avoir choisi la TV, « Follow the onscreen instructions to choose whether to share a window or to mirror or extend your Mac screen on your TV ». Conditions : « Both devices have Wi-Fi turned on and are connected to the same network ». Un code à quatre chiffres peut être demandé. La page ne dit RIEN du son ni de la latence.
- **La TV est-elle un écran pour `getScreenDetails` ?** Chrome rend les écrans et les libellés que donne le système (« returns screen labels provided by the underlying platform ») ; l'exemple de l'article liste un écran virtuel `"Sidecar Display (AirPlay)"` et dit qu'un écran « physically or virtually […] plugged in » déclenche `screenschange` (developer.chrome.com, vérifié). Pour une TV en « étendre » : **non trouvé** dans une source, très probable par analogie, **à mesurer**.
- **Safari** : pas de Window Management (veille des sorties, § 5). La lib y répond déjà `unsupported` pour le placement : la fenêtre s'ouvre, l'utilisateur la glisse sur la TV et la met en plein écran à la main.
- **Le son** : pendant une recopie, le son part en AAC-ELD par le protocole audio d'AirPlay, daté sur une horloge commune synchronisée par NTP (spec non officielle, « Screen Mirroring », rapporté). Qu'une sortie son « TV » apparaisse alors dans `enumerateDevices` et accepte `setSinkId` : **non trouvé, à mesurer**. Si elle n'apparaît qu'en sortie par défaut du système, toute la régie part sur la TV (Safari et Firefox n'ont pas `AudioContext.setSinkId`).
- **Synchro image/son entre eux** : les deux flux portent des dates, et un récepteur libre les cale dessus (« uses timestamps to synchronize audio with video », UxPlay, rapporté). Ce que fait le récepteur d'une TV du commerce : non trouvé.
- **Latence** : aucun chiffre d'Apple (non trouvé). Rapporté, faible (un forum) : 30 à 50 ms sur un bon réseau. **Non mesuré.**
- **Le son seul par AirPlay (sans recopie)** n'est PAS ce chemin : c'est un flux « temps réel » joué après environ deux secondes (« The delay is usually around two seconds », Shairport Sync ; « a real-time stream of audio to which the speakers adds just a few seconds of buffering », WWDC 2017 n° 509). Deux secondes dépassent `SYNC_DELAY_MAX_MS`, et ce serait un son EN RETARD sur une image par câble : la lib ne sait pas le corriger.
- **Horloge de la régie** : non calée (un autre appareil, un encodage H.264 et le réseau entre les deux). Le décompte de D19 (flash + blip) mesure l'écart ; le calage ne vaut que si le son arrive AVANT l'image.
- **Ce que la lib doit ajouter** : rien si la TV est vue comme un écran et comme une sortie son. Sinon, des refus codés déjà écrits.
- **Poids et risques** : le Mac encode son écran en H.264 en continu (charge non mesurée, à surveiller : la console tourne sur la même machine). Chemin propre à macOS : **le futur boîtier sous Linux ne l'a pas**. Le Wi-Fi décide de la qualité.

## 3. Chemin B — Safari : confier une URL à la TV (Remote Playback, AirPlay vidéo)

- **L'API** (W3C Remote Playback, vérifié) : `video.remote.prompt()` exige une activation de l'utilisateur (§ 5.2.2, `InvalidAccessError` sinon) ; l'appareil doit être compatible avec une source de l'« availability sources set » (§ 5.2.1.2) ; `disableRemotePlayback` l'interdit (§ 5.3). La spec ne dit rien de la latence. Safari a aussi `webkitShowPlaybackTargetPicker` ; Chrome sur macOS ne propose pas AirPlay (rapporté).
- **Il faut une URL** (webkit.org, vérifié) : « MMS and MSE, by nature, are not compatible with AirPlay, which requires a unique playback URL » ; « An AirPlay-compatible URL can be of any format such as an mp4, mpeg-ts, or HTTP Live Streaming (HLS) » ; le remède pour un lecteur MSE est un second `<source>` (ticket 246466, RESOLVED FIXED, 2022).
- **Pas de flux vivant** : ticket WebKit 281693, « AirPlay doesn't work if the srcObject of video element is a stream », statut NEW depuis le 2024-10-17, sans commentaire d'un ingénieur. Le master image de la console (un `MediaStream` ou un canvas) ne part donc pas tel quel.
- **Formats** (guide Apple, vérifié) : « AirPlay is compatible with media delivered by progressive downloading or HTTP Live Streaming, but HTTP Live Streaming is preferred » ; H.264, AAC ou MP3. Règles ajoutées pour les TV AirPlay 2 dans la spec de rédaction HLS (sous-titres WebVTT, pas de changement de codec aux discontinuités, etc.). La TV relevée annonce le bit HLS.
- **C'est la TV qui va chercher l'URL** : « the AirPlay receiver will attempt to load the original Multivariant Playlist URL » (spec de rédaction HLS, annexe, vérifié). Le serveur doit donc être joignable DEPUIS la TV, par un nom ou une adresse qu'elle résout. **Certificat auto-signé, adresse IP locale, HTTP simple : non trouvé** chez Apple (la spec dit seulement TLS « SHOULD », règles 11.1 à 11.3, et TLS 1.2 au moins s'il y en a, 12.1). Rapporté (projets tiers) : un certificat non reconnu fait échouer la lecture. **À mesurer.**
- **Latence** : un HLS vivant ne démarre pas à moins de trois durées cibles de la fin (« SHOULD NOT choose a segment that starts less than three target durations from the end », RFC 8216 § 6.3.3 ; `HOLD-BACK` vaut trois durées cibles par défaut, rfc8216bis § 4.4.3.8). Avec les segments de 6 s de l'enregistrement : **18 s au moins, plus la fabrication du segment (jusqu'à 6 s) et son dépôt** — de l'ordre de 20 à 25 s, par calcul, non mesuré. Des segments de 2 s donneraient 6 à 8 s. En LL-HLS : partie de 1 s recommandée, `PART-HOLD-BACK` d'au moins trois parties (spec de rédaction 14.2c, 14.3), soit 3 s au mieux, avec un serveur qui tient les requêtes bloquantes ; que la pile AirPlay d'une TV du commerce joue le mode basse latence : **non trouvé**.
- **Synchro image/son** : parfaite, les deux sont dans le même fichier (EBU R 37 : alignés dans le fichier).
- **Horloge de la régie** : non calée, et hors de portée du calage (des secondes). C'est une sortie de DIFFUSION, pas un retour de régie.
- **Ce que la lib doit ajouter** : une destination « URL HLS » d'une sortie (l'ANTENNE et son son, encodés et découpés comme l'enregistrement, en liste glissante plutôt qu'`EVENT`) ; côté serveur, servir ces segments avec les bons types ; côté Safari, un `<video src>` et le bouton AirPlay. Poids : l'encodeur tourne déjà quand on enregistre ; sinon un encodage de plus.
- **Risques** : Safari seulement ; latence ; certificat ; règles HLS d'Apple (six segments au moins dans une liste vivante, règle 8.11).

## 4. Chemin C — AirPlay émis par le serveur (Node, boîtier Linux), sans navigateur

- **Le protocole** (rapporté, non officiel) : AirPlay 2 exige un appairage HomeKit qui impose le chiffrement (« AirPlay 2 however require "HAP" (HomeKit) authentication, which enforce encryption », pyatv). Le son : RTSP/RTP (ex-RAOP), paquets de synchro chaque seconde, flux « temps réel » (~2 s) ou « tamponné ». La vidéo par URL : `POST /play` avec `Content-Location` (la TV va chercher l'URL : même latence qu'au § 3). La recopie : un flux H.264 sur TCP, horloge NTP, son AAC-ELD à part.
- **Émetteurs libres trouvés** :

| Projet                 | Rôle                       | Image                                | Licence          | État (d'après le projet)                                                                                    |
| ---------------------- | -------------------------- | ------------------------------------ | ---------------- | ----------------------------------------------------------------------------------------------------------- |
| pyatv                  | émetteur (Python)          | `play_url` seulement, pas de recopie | MIT              | « Very limited support » pour AirPlay ; son par RAOP, appairage ancien seulement ; TV tierces non couvertes |
| OwnTone                | serveur de musique (Linux) | non                                  | non lue ici      | son vers récepteurs AirPlay 1 et 2                                                                          |
| airplay2-rs            | émetteur (Rust)            | non                                  | GPL-3.0-or-later | alpha, API instable ; son seul                                                                              |
| OpenAir                | émetteur (Rust)            | non (« Eventually »)                 | GPL-3.0          | pré-version, testé sous Windows seulement ; son seul                                                        |
| Shairport Sync, UxPlay | RÉCEPTEURS                 | —                                    | UxPlay : GPLv3   | ne servent pas à émettre ; utiles pour lire le protocole et tester sans TV                                  |

- **Aucun émetteur libre de recopie d'écran (image vivante) vers un récepteur AirPlay 2 : non trouvé.** Aucun paquet Node maintenu pour AirPlay 2 : non trouvé.
- **Ce qui reste faisable** : (a) le son seul, à ~2 s ; (b) dire à la TV de lire une URL HLS du serveur — le chemin B sans Safari, donc depuis Chrome ou sans navigateur, avec la même latence, et l'appairage HomeKit à écrire ou à déléguer à un processus à part.
- **Juridique** : protocole non public ; les récepteurs officiels passent par le programme de licence matériel d'Apple ; les projets libres reposent sur la rétro-ingénierie et, pour certains, sur des clés extraites (rapporté). Aucun texte ni jugement lu : **statut incertain, à ne pas faire entrer dans le core sans avis**. Du code GPL-3.0 ne se lie pas à une lib sous Apache 2.0 ; un processus séparé resterait possible.
- **Poids et risques** : le plus lourd des chemins (appairage, chiffrement, encodage H.264 côté serveur pour une recopie), et le plus fragile : une mise à jour du récepteur peut le casser (rapporté : échecs de `play_url` et du son sur une version récente d'un boîtier).

## 5. Hors AirPlay, pour comparer

- **Chemin D — le navigateur de la TV ouvre une page « écran »** (le client fait le travail). Moteurs (fabricant, vérifié) : webOS TV 6.x = Chromium 79, 22 = 87, 23 = 94, 24 = 108, 25 = 120, 26 = 132. MSE (Recommandation de 2016) et HLS version 7 dès webOS TV 5. WebRTC, Web Audio, WebCodecs : la page du fabricant n'en dit rien (non trouvé ; WebCodecs date de Chrome 94). Deux variantes : la page lit le HLS du chemin B (même latence, aucun AirPlay) ; ou elle reçoit la sortie par WebRTC — la destination `stream` de D25 existe déjà, il manque la signalisation et une page minimale écrite pour un vieux Chromium. Latence WebRTC : non mesurée (sous la seconde en général, rapporté). Image et son synchronisés par le navigateur de la TV. Marche depuis tout navigateur et depuis le boîtier Linux. Risques : puissance et âge du navigateur de la TV, page à ouvrir à la télécommande, certificat du serveur.
- **Chemin E — DLNA/UPnP** : la TV lit une URL HTTP qu'un contrôleur lui donne (non lu dans le texte de la norme ; rapporté). Même nature que « lire une URL », sans HLS garanti, latence d'un fichier progressif : aucun avantage sur B ou D.
- **Chemin F — le câble** : HDMI depuis la machine de la régie. C'est ce que `#media/web/screens` fait déjà, calé par le décompte, sur tout système. La référence à laquelle comparer les autres.

## 6. Comparaison

| Chemin                        | Navigateurs / OS                                    | Latence                                          | Image/son entre eux           | Horloge de la régie        | À ajouter à la lib                        | Poids / risque                                 |
| ----------------------------- | --------------------------------------------------- | ------------------------------------------------ | ----------------------------- | -------------------------- | ----------------------------------------- | ---------------------------------------------- |
| A. Recopie macOS, « étendre » | Chrome (placement), Safari (à la main) ; macOS seul | non mesuré (30–50 ms rapporté, faible)           | datés par AirPlay ; à mesurer | non calée, mesurable (D19) | rien, si écran et sortie son sont vus     | encodage par le Mac ; pas sous Linux           |
| B. Safari, URL HLS            | Safari seul                                         | ≥ 18 s avec 6 s (calcul) ; ~3 s LL-HLS (théorie) | parfaite (même fichier)       | non calée, hors calage     | sortie HLS vivante + service des segments | certificat, règles HLS ; sortie de diffusion   |
| C. Serveur AirPlay            | aucun navigateur ; Linux                            | comme B (URL) ; son seul ~2 s                    | comme B                       | non calée                  | hors lib : processus serveur              | le plus lourd ; protocole non public ; fragile |
| D. Navigateur de la TV        | tous ; tout OS                                      | non mesuré (WebRTC) ou comme B (HLS)             | par le navigateur de la TV    | non calée, mesurable       | signalisation + page « écran » minimale   | Chromium 79 sur la TV relevée                  |
| E. DLNA                       | aucun navigateur                                    | non mesuré                                       | même fichier                  | non calée                  | hors lib                                  | aucun avantage                                 |
| F. Câble HDMI                 | Chrome (placement) ; tout OS                        | celle de l'écran, mesurée par le décompte        | calée par `sync.ts`           | calée après mesure         | rien (fait)                               | un câble                                       |

## 7. Pistes pour l'ADR (rien de décidé)

1. **Valider d'abord le chemin A sur le Mac** : c'est le seul AirPlay « en direct », et il ne demande peut-être AUCUN code — la TV serait un écran et une sortie son comme les autres pour `#media/web/screens`. Les mesures du § 8 disent s'il tient EBU R 37.
2. **AirPlay ne sera pas le chemin du boîtier Linux pour l'image en direct** : aucun émetteur libre de recopie, protocole non public. Sur le boîtier, la TV se joint par le câble (F) ou par son navigateur (D).
3. **Une sortie « URL HLS »** (B, et C par `play_url`) est une vraie sortie de plus pour D25 — une destination de DIFFUSION, à dire « en différé de N s » à l'écran, jamais un retour. Elle réutilise le découpage de l'enregistrement et sert aussi le navigateur de la TV, un téléphone ou un lecteur du réseau. Des segments plus courts que 6 s sont un réglage de cette sortie.
4. **Le calage ne retarde que le son** : si la mesure montre un son en retard sur l'image de la TV, il faut un retard d'IMAGE par sortie (non fait, `imageDelayMs` le chiffre déjà).
5. **Refus codés, jamais un silence** : « AirPlay : Safari seulement », « source vivante refusée par AirPlay (WebKit 281693) », « la TV ne joint pas le serveur ».

## 8. À mesurer sur la vraie TV

Chemin A, Mac en « étendre » vers la TV, Chrome puis Safari :

1. la TV est-elle dans `getScreenDetails().screens` (libellé, taille, `isInternal`) ; `screenschange` à la connexion et à la coupure ;
2. une sortie son « TV » est-elle dans `enumerateDevices` ; `setSinkId` vers elle marche-t-il pendant que la régie reste sur sa carte ;
3. l'écart son − image SUR la TV, au flash et au blip du décompte (D19) : signe, valeur, stabilité sur dix minutes ; verdict EBU R 37 ; le retard de `sync.ts` suffit-il ;
4. la latence de l'image par rapport à l'écran de la régie (les deux écrans filmés ensemble avec l'horloge à l'image) ;
5. la charge du Mac pendant la recopie (encodage), images sautées de la console ;
6. le son seul vers la TV, sans recopie : latence (attendu ~2 s).

Chemin B, Safari, un `<video>` sur une liste HLS du serveur :

7. la TV lit-elle l'URL en HTTPS auto-signé, en HTTP simple, par adresse IP, par nom `.local` ;
8. le retard réel de bout en bout avec des segments de 6 s, puis de 2 s ; une liste `EVENT` qui grossit est-elle acceptée ;
9. un LL-HLS est-il joué en basse latence par la TV.

Chemin D :

10. la version de webOS TV et de son navigateur ; ouvre-t-il la page du serveur (certificat) ; lit-il un flux WebRTC et le HLS du point 7.

## 9. Non vérifié, non trouvé

- Latence et synchro de la recopie AirPlay : aucun chiffre d'Apple.
- Sortie son créée par macOS pendant une recopie, et sa visibilité dans les navigateurs.
- Certificat auto-signé et adresse locale pour une URL confiée à un récepteur AirPlay.
- LL-HLS sur le récepteur AirPlay d'une TV du commerce.
- Sens exact des bits `features` (table non officielle) ; pourquoi le bit 0 est absent.
- WebRTC et Web Audio dans le navigateur de webOS TV.
- Licence d'OwnTone, texte du programme de licence d'Apple, tout avis juridique.
- DLNA/UPnP AV dans le texte de la norme.
- Chrome et AirPlay sur macOS : sources secondaires seulement.

## Mesure du 2026-12-22 — chemin A, le son

Recopie macOS en « étendre » vers la TV webOS (AirPlay 2) : macOS la liste comme écran (`Connection Type: AirPlay`, 1920 × 1080 à 60 Hz) et comme sortie son (`Transport: AirPlay`, 44,1 kHz) ; Chrome 159 la liste dans `enumerateDevices` (« … (AirPlay) ») et l'ouvre par `AudioContext({ sinkId })`.

Banc `frontend/src/tests/airplayLatency.ts` (`NF_CHROME_AUDIO=1`) : un bip de 40 ms lancé au même instant dans deux contextes, haut-parleurs du MacBook (1 kHz, référence) et TV (3 kHz), entendu par le micro du MacBook (Goertzel, fenêtres de 5 ms).

|                                         | valeur                                          |
| --------------------------------------- | ----------------------------------------------- |
| Écart TV − haut-parleurs, 5 bips        | 315, 320, 325, 335, 355 ms — médiane **325 ms** |
| `outputLatency` annoncée, haut-parleurs | 18 ms                                           |
| `outputLatency` annoncée, TV            | **82 ms** — fausse d'environ 260 ms             |

Conséquences :

- Le son AirPlay arrive environ **340 ms** après l'instant de sortie (325 + 18), stable à ± 20 ms sur la série : dans la borne du calage (`SYNC_DELAY_MAX_MS` = 1 000 ms).
- `outputLatency` ne dit PAS le retard d'une sortie AirPlay : le calage d'un écran AirPlay se mesure (décompte, flash et blip), il ne se lit pas.
- L'image n'est pas encore mesurée (il faut l'œil ou une caméra face à la TV) : si AirPlay présente image et son ensemble sur la TV, l'écart propre à la TV est faible ; le retard de la TV sur la régie reste d'environ un tiers de seconde.
- Non mesuré : la stabilité sur dix minutes, la charge du Mac pendant la recopie.
