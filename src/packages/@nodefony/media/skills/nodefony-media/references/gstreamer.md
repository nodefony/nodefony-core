# GStreamer — le même vocabulaire côté serveur ou boîtier

> Le modèle de la lib (`ILevel`) parle **la même échelle** que l'élément `level` de GStreamer :
> un boîtier qui mesure par GStreamer et un navigateur qui mesure par Web Audio affichent des
> chiffres comparables sans conversion. Cette page dit les correspondances ; GStreamer n'est
> **pas** une dépendance de la lib.
>
> Les commandes supposent `gst-launch-1.0` (sous Debian : paquets `gstreamer1.0-tools`, plugins
> `good` et `bad`).
>
> ⚠ **Page non rejouée** : contrairement à `ffmpeg.md`, rien ici n'a été exécuté lors de la
> relecture de ce skill (GStreamer absent de la machine). Les noms d'éléments et de propriétés
> viennent de la documentation de GStreamer 1.x et varient selon la version et les plugins
> installés : **vérifier chaque élément avant de bâtir dessus** — `gst-inspect-1.0 level`,
> `gst-inspect-1.0 hlssink2` — et traiter un élément absent comme une information, pas une panne.

## 1. Niveaux : l'élément `level`

```
gst-launch-1.0 -m filesrc location=voix.wav ! decodebin ! audioconvert ! level interval=100000000 post-messages=true ! fakesink
```

Chaque message `level` porte, **par canal**, en dB pleine échelle :

| Champ GStreamer | Sens                                        | Champ de la lib (`ILevel`) |
| --------------- | ------------------------------------------- | -------------------------- |
| `peak`          | crête de la fenêtre (`interval`, en ns)     | crête                      |
| `rms`           | valeur efficace de la fenêtre               | RMS                        |
| `decay`         | crête avec retombée (balistique de vumètre) | — (calculée à l'affichage) |

Même référence : 0 dB = pleine échelle, silence vers −∞ (l'affichage de la lib borne à
`METER_FLOOR_DBFS`, −60) ; un sinus pleine échelle lit −3,01 dB en `rms` des deux côtés. Une
comparaison honnête prend la **même fenêtre** des deux côtés. `ILevel` ne porte que `peak`, `rms`
et `at` : la retombée (`decay`) est recalculée à l'affichage (`settleInto`, `holdInto`).

## 2. Intensité (LUFS)

L'élément `ebur128level` (plugins Rust, `gst-plugins-rs`, module audiofx) mesure selon
UIT-R BS.1770 : momentané, court terme, intégré, plage. À défaut, l'étalon reste
`scripts/levels.mjs` (ffmpeg `ebur128`).

## 3. Correspondances de pipelines

| Besoin                       | ffmpeg                            | GStreamer                                                                                       |
| ---------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------- |
| découper en HLS (TS)         | `-f hls -hls_segment_type mpegts` | `hlssink2` (vidéo et son déjà encodés, `mpegtsmux` interne)                                     |
| découper en fichiers         | `-f segment`                      | `splitmuxsink`                                                                                  |
| copier sans ré-encoder       | `-c copy`                         | `parsebin` / `h264parse` puis muxeur, sans décodeur                                             |
| SPS/PPS à chaque image clé   | `-bsf:v dump_extra=freq=keyframe` | `h264parse config-interval=-1`                                                                  |
| désentrelacer                | `-vf bwdif` / `yadif`             | `deinterlace` (méthodes `greedyh`, `yadif` selon la version)                                    |
| AAC-LC stéréo 48 kHz         | `-c:a aac -ac 2 -ar 48000`        | `audioconvert ! audioresample ! audio/x-raw,rate=48000,channels=2 ! avenc_aac` (ou `fdkaacenc`) |
| choisir une piste par langue | `-map 0:a:m:language:fra`         | lire les étiquettes `language-code` des pads de `decodebin3` / `parsebin`                       |

`h264parse config-interval=-1` est l'équivalent direct du piège de l'encodeur matériel de
`ffmpeg.md` § 3 : il réinsère SPS/PPS devant chaque IDR, et un segment se décode seul — à constater
par `scripts/probe.mjs` sur un segment produit (`beforeParams` à 0).

## 4. WebRTC

Un serveur ou un boîtier qui publie vers un SFU par GStreamer (`webrtcbin`) peut poser l'extension
RTP de niveau audio (RFC 6464, `urn:ietf:params:rtp-hdrext:ssrc-audio-level`, texte dans
`rfc/rfc6464.txt`) : c'est elle que le SFU lit pour choisir qui entend qui. L'élément qui la pose
dépend de la version de GStreamer — à chercher par `gst-inspect-1.0`, non vérifié ici. La lib ne
sélectionne aucun orateur ; elle mixe ce qu'on lui donne.
