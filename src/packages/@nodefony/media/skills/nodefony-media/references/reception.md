# Recevoir la télévision — box, clé TNT, IPTV — et la servir sans encodeur

> Ce que la recherche a coûté, pour ne pas la refaire. **C** : constaté et mesuré ici ; **N** : la
> norme ou une documentation le dit ; **S** : supposé, à prouver avant de s'y appuyer.
> Lire ceci avant d'écrire une réception, d'acheter un matériel, ou de chercher « pourquoi ce
> zap est lent ».

## 1. Trois étages, un seul dépend du matériel

```text
réception (à l'application)      découpe (la lib)          lecture (la lib)
RTSP/RTP, UDP, clé TNT, HTTP  →  createTsLive           →  createPlayer
      paquets TS                 segments + listes HLS     MSE / HLS natif
```

Changer de box, c'est réécrire la **réception** et la **liste des chaînes**. La découpe lit ce que le
flux déclare (PAT, PMT, descripteurs), elle ne connaît aucune box.

| Source                       | Ce qu'elle donne                         | Ce qu'il faut écrire                                     |     |
| ---------------------------- | ---------------------------------------- | -------------------------------------------------------- | --- |
| box, RTSP + RTP/UDP          | MPEG-TS dans RTP (type 33, RFC 3551 § 6) | le dialogue RTSP, deux prises UDP, puis `createRtpOrder` | C   |
| box ou réseau, multicast UDP | MPEG-TS, avec ou sans RTP                | rejoindre le groupe (IGMP), puis la même chose           | S   |
| clé TNT, satellite, câble    | MPEG-TS brut, tout un multiplex          | régler la fréquence, filtrer les PID (§ 4)               | N   |
| flux déjà en HLS             | listes et segments                       | rien à découper : le lecteur, ou un relais HTTP          | C   |
| flux **chiffré** (CAS, DRM)  | des octets illisibles                    | **rien à faire** : seul l'appareil de l'opérateur le lit | N   |

La première question devant une box inconnue : **donne-t-elle un flux en clair ?** Si oui, le reste
se réutilise.

## 2. Pourquoi les chaînes ne sont pas codées pareil

Chaque chaîne livre son signal, chaque diffuseur le ré-encode à son débit. Dans un même bouquet, tout
ceci a été rencontré (C) :

| Ce qui varie                                                | Conséquence                                                                                                    |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 1920×1080, 1440×1080 (pixels non carrés), 720×576           | la taille affichée vient du SPS, pas du nombre de pixels                                                       |
| entrelacé en trames séparées (PAFF) ou en images (MBAFF)    | le PAFF est refusé par certains décodeurs logiciels, lu par la puce d'autres : **essayer sur l'appareil visé** |
| images clés qui ne sont pas des IDR, toutes les 0,6 à 1,1 s | `random_access_indicator` (ISO/IEC 13818-1 § 2.4.3.5) les signale ; attendre une IDR, c'est attendre sans fin  |
| son AAC-LC stéréo, ou HE-AAC v2 sur des langues secondaires | HE-AAC v2 : cœur **mono à 24 kHz** ; certains lecteurs en font une « voix de robot »                           |
| trames ADTS à cheval sur deux PES                           | recoudre avant de couper, sinon une trame perdue par segment                                                   |
| langues qui changent selon la qualité ou l'heure            | lire la PMT à chaque ouverture (descripteur ISO 639, § 2.6.18), ne pas figer une liste                         |
| image 0,3 à 0,5 s en avance sur le son dans le multiplex    | le premier segment d'image est prêt avant son son : ne pas attendre l'un pour servir l'autre                   |

## 3. Le zap : où passe le temps

Mesuré sur la plus petite cible (Raspberry Pi 3 B+, Chromium, HD 1080i, copie sans ré-encodage) (C) :

| Étape                                                | Avec un ffmpeg par chaîne | `createTsLive`             |
| ---------------------------------------------------- | ------------------------- | -------------------------- |
| serveur prêt (connexion, image clé, premier segment) | 3,3 à 6 s                 | 0,7 à 1,5 s                |
| **appui → première image**                           | **6,6 à 9,3 s**           | **3 à 4,2 s**, 5 s au pire |

Ce qui reste : l'interface (≈ 0,2 s), l'attente d'une image clé (jusqu'à un groupe d'images), listes et
segments (≈ 0,4 s), et **le décodeur matériel, 1 à 1,3 s en HD** (≈ 0,7 s en SD) même avec toutes les
données prêtes. Ce dernier temps est un plancher : aucun code serveur ne le retire.

**Le premier zap après le lancement du navigateur est un cas à part (C).** Il a pris 14,8 à 16,6 s : la
première ouverture de la sortie son lance le service audio du navigateur (3,9 s, puis 29 ms), l'image
attend le son, et le chien de garde du lecteur recommence l'ouverture à 10 s. Remède sur un écran
dédié : ouvrir puis fermer un `AudioContext` dès l'affichage de la page. Le zap retombe à 5,7 s.

Ce qui a servi, dans l'ordre du gain : ne plus lancer ffmpeg ; couper un premier segment minuscule
(120 ms) puis des courts, puis un par groupe d'images ; demander le manifeste **pendant** l'ouverture ;
arrêter la chaîne quittée tout de suite ; ouvrir au premier appui, et ne temporiser que les appuis
suivants.

**Pistes écartées, ne pas les refaire :**

- régler l'analyse de ffmpeg (`probesize`, `analyzeduration`) : elle perd des langues ou des dates avant
  de faire gagner assez ;
- préparer la chaîne suivante d'avance : double la charge, et la box limite le nombre de flux ;
- décoder l'entrée par la puce d'un Pi 3 pour ré-encoder : plus cher que le logiciel.

**Piste non prouvée (S)** : envoyer le TS brut au navigateur (`fetch` en flux ou WebSocket) et le
découper là, vers MSE. `createTsLive` est isomorphe, il y tourne tel quel. Gain attendu : une partie des
0,4 s de listes et de segments. Le HLS reste nécessaire pour les iPhone sans `ManagedMediaSource`, et un
navigateur n'ouvre ni UDP, ni RTSP, ni clé USB : la réception reste au serveur.

## 4. Une clé TNT

Elle ne livre **ni HLS ni API web** : sous Linux, un pilote DVB et des fichiers sous
`/dev/dvb/adapter0/` (N, <https://docs.kernel.org/userspace-api/media/dvb/>).

1. `frontend0` : régler la fréquence (`FE_SET_PROPERTY` : système, fréquence, largeur de bande).
2. `demux0` : un filtre par PID (`DMX_SET_PES_FILTER`, sortie `DMX_OUT_TS_TAP`).
3. `dvr0` : lire les paquets TS filtrés, 188 octets chacun → `createTsLive.push`.

- Node n'appelle pas `ioctl` : il faut un petit programme à côté (`dvbv5-zap` de v4l-utils, ou un outil
  qui sert le TS en HTTP ou UDP) (S : non essayé).
- **Une clé = une fréquence = un multiplex.** Toutes les chaînes du multiplex sont là en même temps ;
  regarder et enregistrer deux multiplex demande deux tuners.
- Changer de multiplex coûte l'accord du tuner (de l'ordre de la seconde, S), rester dedans non.
- Il faut une antenne ; pas d'abonnement pour les chaînes en clair.
- Un multiplex a **plusieurs programmes** : `createTsLive` ne prend que le PREMIER de la PAT. Pour une
  clé, ne lui donner que les PID voulus et une PAT réduite à la chaîne — à écrire.

**Le piège est le son.** Le profil de signalisation de la TNT française admet MPEG-1 Layer II, AC-3,
E-AC-3, HE-AAC v1 et v2, et AC-4 pour le son par objets (N, Arcom, profil v4.0 :
<https://www.arcom.fr/sites/default/files/2023-11/Profil-de-signalisation-v4.0.pdf>). En HD, l'E-AC-3 est le
cas courant (S : relever la PMT de chaque chaîne). `createTsLive` ne découpe que l'AAC en ADTS
(`stream_type` `0x0F`), et la lecture de l'E-AC-3 varie d'un navigateur à l'autre : juger par
`MediaSource.isTypeSupported('audio/mp4; codecs="ec-3"')` sur chaque écran visé. Sinon, convertir **le
son seul** en AAC et copier l'image : léger, contrairement à un ré-encodage d'image.

**L'image** : H.264 en HD, entrelacée. L'ultra-HD est en HEVC : `createTsLive` rend `unsupported`.

Avant d'acheter : une puce dont le pilote est **dans le noyau**, compatible DVB-T2 si l'on veut
l'ultra-HD. Tester d'abord avec `dvbv5-scan` et `probe.mjs` sur une capture.

## 5. Écrire une réception RTSP

**Avant d'écrire la réception, écoute la source** : `rtsp-probe.mjs` ouvre une session RTSP sans
ffmpeg et dit ce qu'elle annonce (pistes, délai de session), si les paquets s'arrêtent, quand, et
si la source le dit (RTCP BYE). Avec `--keepalive 0`, l'instant du premier silence est le délai
RÉEL de la source : le signe de vie de ta réception doit revenir plus souvent. Commande, lecture du
résultat et limites (éprouvé contre un serveur local seulement) : [`outils.md`](outils.md).

- `DESCRIBE` → `SETUP` (deux ports UDP qui se suivent, le premier pair, RFC 3550 § 11) → `PLAY`. Total
  0,3 à 0,5 s (C). La description se garde d'un zap à l'autre ; l'oublier si `SETUP` est refusé.
- **Tenir la session** : `Session: …;timeout=30` → un `GET_PARAMETER` avant l'échéance (RFC 2326 § 12.37).
- **`TEARDOWN` en partant**, toujours : la box limite les flux simultanés, un flux oublié bloque le
  suivant jusqu'à son expiration.
- Un grand tampon de réception UDP (4 Mio demandés ; le système peut en donner moins,
  `net.core.rmem_max`) : une image clé HD arrive en rafale.
- Paquets en désordre : `createRtpOrder`. Perte : `createTsLive` écarte l'image abîmée entière.
- Un refus 403 ou 453 n'est pas une panne : le dire, ne pas insister.

## 6. Quand ffmpeg reste nécessaire

Un lecteur d'Apple en HLS natif qui veut du fMP4 ; un écran qui ne lit pas le PAFF ; une langue en
HE-AAC v2 **que quelqu'un écoute** ; un son que l'écran ne sait pas lire. Le relais passe alors de la
réception directe à ffmpeg **en gardant la numérotation** (`startNumber`), après une
`EXT-X-DISCONTINUITY`. Constaté sur la petite carte (C) : l'écran déjà ouvert se coupe ≈ 9 s le temps que
l'encodeur démarre, puis repart seul. À faire pour l'éviter : donner les paquets déjà reçus à l'encodeur
(son entrée standard), à côté du découpeur, au lieu de rouvrir la source (S).

## Une source n'aligne pas forcément ses PES sur les images

Dans un flux de diffusion, la fin d'une image (quelques octets à un paquet) est souvent rangée au
début du PES **suivant** : `data_alignment_indicator` à 0 (ISO/IEC 13818-1 §2.4.3.7). Relevé sur deux
diffusions HD : 170 images sur 188, et 183 sur 200 ; seules les images clés étaient alignées.

- Couper à un début de PES **tronque alors l'image d'avant** : son reste part dans le segment suivant,
  et un lecteur MSE, qui finit chaque segment, ne le recolle pas. Le décodeur matériel refuse l'image.
- Le défaut ne se voit ni aux compteurs de continuité (aucun trou), ni en décodant les segments **bout
  à bout** (tout est juste). Il faut regarder les octets d'avant le premier code de début de chaque segment.
- `createTsLive` rend sa fin à chaque image avant de couper ou d'écarter : la frontière est l'AUD,
  obligatoire dans un TS (§2.14.1). Un flux sans AUD est pris tel quel.
