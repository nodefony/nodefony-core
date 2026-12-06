# ffmpeg — servir et vérifier du média pour un navigateur

> Chaque recette dit **pourquoi** chaque option est là : une option recopiée sans sa raison est
> retirée au premier nettoyage, et le défaut revient. Les commandes tiennent sur une ligne et
> passent telles quelles sous Windows (PowerShell, cmd) comme sous Unix. Côté serveur Node, lancer
> ffmpeg par `spawn("ffmpeg", args)` **sans shell** : un nom de fichier ou une URL n'est alors
> jamais interprété.

## 1. Un direct vers HLS, vidéo copiée

```
ffmpeg -nostdin -hide_banner -nostats -loglevel info -rtsp_transport udp -fflags +genpts+discardcorrupt -i "rtsp://source/flux" -map 0:v:0 -map 0:a:m:language:fra -c:v copy -c:a aac -aac_coder fast -ac 2 -ar 48000 -b:a 128k -f hls -hls_time 1 -hls_list_size 10 -hls_delete_threshold 3 -hls_segment_type fmp4 -hls_fmp4_init_filename init.mp4 -hls_segment_options use_editlist=0 -hls_flags delete_segments+omit_endlist+temp_file -start_number 0 -hls_segment_filename seg_%05d.m4s live.m3u8
```

| Option                                     | Pourquoi                                                                                                                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `-c:v copy`                                | une petite machine ne ré-encode pas la HD en temps réel ; copier ne coûte presque rien                                                |
| `-c:a aac -ac 2 -ar 48000`                 | le HE-AAC de diffusion (signalisation SBR/PS implicite) est refusé par MSE (`bufferAppendError`) : AAC-LC stéréo 48 kHz passe partout |
| `-map 0:a:m:language:fra`                  | choisir la piste **par sa langue**, jamais par son index : l'ordre des pistes change d'une ouverture à l'autre                        |
| `-fflags +genpts+discardcorrupt`           | une source réseau perd des paquets : horodatages reconstruits, paquets abîmés écartés                                                 |
| `-hls_segment_type fmp4` + `init.mp4`      | un flux sans IDR ne s'affiche pas en TS dans le lecteur natif d'Apple : l'init porte la configuration                                 |
| `-hls_flags temp_file`                     | RFC 8216 §6.2.1 : un manifeste change **atomiquement** (écrit à côté, puis renommé)                                                   |
| `omit_endlist`                             | un direct n'a pas de fin ; un arrêt propre ne doit pas le faire passer pour une VOD                                                   |
| `-hls_delete_threshold 3`                  | garder sur disque quelques segments déjà retirés de la liste : un lecteur en retard les demande encore                                |
| `-start_number N`                          | après une relance, continuer la numérotation : un lecteur ne revoit jamais un segment qu'il croit lu                                  |
| `discont_start` (dans `-hls_flags`)        | après une relance : annoncer la discontinuité (§4.3.2.3), l'horloge a sauté                                                           |
| `independent_segments` (dans `-hls_flags`) | **seulement** si chaque segment commence par une IDR (§4.3.5.1) ; sinon c'est faux                                                    |

> ⚠ **Le muxeur fMP4 recale chaque piste à zéro** (avec ou sans `use_editlist=0`,
> `avoid_negative_ts`) : l'écart de départ son/image d'une source de diffusion (0,6 à 1,4 s mesurés)
> devient un **retard du son**. Le TS garde le calage. Servir l'image en fMP4 pour Apple et le son
> en TS pour hls.js, ou tout en TS quand le flux a des IDR.

## 2. Plusieurs langues : un rendu par piste

Ajouter, dans la même commande, une sortie HLS par piste son (copiée, en TS) :

```
ffmpeg -i "rtsp://source/flux" -map 0:v:0 -c:v copy -f hls -hls_time 1 -hls_segment_type mpegts -hls_segment_filename v_%05d.ts video.m3u8 -map 0:a:m:language:fra -c:a copy -f hls -hls_time 1 -hls_segment_type mpegts -hls_segment_filename fra_%05d.ts fra.m3u8 -map 0:a:m:language:qaa -c:a copy -f hls -hls_time 1 -hls_segment_type mpegts -hls_segment_filename qaa_%05d.ts qaa.m3u8
```

Puis un manifeste principal écrit par l'application, un `EXT-X-MEDIA:TYPE=AUDIO` par langue
(`LANGUAGE`, `NAME`, un seul `DEFAULT=YES` par groupe, `CHARACTERISTICS` pour l'audiodescription) —
à vérifier par `scripts/hls-check.mjs`.

> hls.js bascule mal une piste audio à chaud : changer de langue **relance** le lecteur sur le bon
> rendu. Lire toutes les langues à la fois (un lecteur par rendu) permet un fondu sans relance.

## 3. Ré-encoder avec un encodeur matériel : DEUX processus

Un encodeur matériel (`h264_v4l2m2m`, `h264_videotoolbox`, `h264_vaapi`…) livre souvent SPS/PPS
**à part, après coup** : le muxeur HLS ne les reçoit jamais, les segments n'en ont aucun
(`non-existing PPS 0`, hls.js : `fragParsingError`). `-bsf:v dump_extra` ou `-flags +global_header`
sur le même processus n'y changent rien. Un flux TS, lui, les porte : le relire par un second
ffmpeg qui découpe.

```
ffmpeg -nostdin -i "rtsp://source/flux" -map 0:v:0 -vf yadif=mode=0:parity=auto:deint=0,format=yuv420p -fps_mode passthrough -c:v h264_videotoolbox -b:v 2500k -g 25 -keyint_min 25 -map 0:a:0 -c:a copy -f mpegts pipe:1
```

```
ffmpeg -nostdin -f mpegts -i pipe:0 -map 0:v:0 -c:v copy -bsf:v dump_extra=freq=keyframe -f hls -hls_time 1 -hls_segment_type mpegts -hls_flags delete_segments+omit_endlist+temp_file+independent_segments -hls_segment_filename v_%05d.ts video.m3u8
```

Le premier écrit sur sa sortie standard, le second lit son entrée : en Node, brancher
`encoder.stdout` sur `segmenter.stdin` (deux `spawn`, aucun tube de shell). Ici, et ici seulement,
`independent_segments` est vrai : `-g 25 -keyint_min 25` force une IDR par seconde.

## 4. Désentrelacer (si l'on ré-encode)

| Filtre  | Quand                                                                                        |
| ------- | -------------------------------------------------------------------------------------------- |
| `bwdif` | le meilleur rapport qualité/coût ; `mode=send_field` double la cadence (50 images/s)         |
| `yadif` | plus léger ; `mode=0` garde la cadence (25 images/s)                                         |
| aucun   | vidéo copiée : désentrelacer **au client** (GPU, voir `video.md`), le serveur n'y touche pas |

`deint=0` (yadif) ne traite que les images marquées entrelacées.

## 5. Vérifier — les étalons

| Question                                          | Commande                                                      |
| ------------------------------------------------- | ------------------------------------------------------------- |
| quelles pistes, quelles langues, entrelacé, IDR ? | `node scripts/probe.mjs fichier.ts`                           |
| le navigateur va-t-il refuser ce segment ?        | `node scripts/decode-check.mjs segment.ts --strict`           |
| crête, RMS, LUFS de référence                     | `node scripts/levels.mjs fichier.wav`                         |
| le manifeste respecte-t-il la RFC ?               | `node scripts/hls-check.mjs https://hote/index.m3u8 --live 2` |
| écouter ce que la source livre vraiment           | `ffmpeg -i fichier.ts -map 0:a:0 -c:a pcm_s16le ecoute.wav`   |

> 🔴 **Avant d'accuser le lecteur, écouter un décodage ffmpeg de la source.** Un son « robotique »
> en basse qualité était dans la source (HE-AACv2 à 48 kb/s : la stéréo paramétrique), pas dans la
> chaîne de lecture — une demi-journée perdue à chercher ailleurs.

Bruits utiles : `-af astats` (crête, RMS, DC, par canal), `-af ebur128=peak=true` (LUFS, LRA,
crête vraie), `-bsf:v trace_headers` (en-têtes H.264 un par un — abandonne parfois des paquets
entiers sur des flux réels : `probe.mjs` lit les en-têtes lui-même pour cette raison).

## 6. Signaux de test

```
ffmpeg -f lavfi -i sine=frequency=1000:duration=5 -ar 48000 sinus-1k.wav
ffmpeg -f lavfi -i anoisesrc=color=pink:duration=5 -ar 48000 bruit-rose.wav
ffmpeg -f lavfi -i testsrc2=size=1280x720:rate=25:duration=10 -f lavfi -i sine=duration=10 -c:v libx264 -g 25 -c:a aac -f hls -hls_time 2 -hls_playlist_type vod -hls_segment_type fmp4 index.m3u8
```

Un sinus à 1 kHz d'amplitude 1/√2 donne −3,01 dBFS RMS et 0 dBFS crête : vérifier un vumètre
commence là.
