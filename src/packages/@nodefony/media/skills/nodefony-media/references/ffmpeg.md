# ffmpeg — servir et vérifier du média pour un navigateur

> Chaque recette dit **pourquoi** chaque option est là : une option recopiée sans sa raison est
> retirée au premier nettoyage, et le défaut revient. Les commandes tiennent sur une ligne et
> passent telles quelles sous Windows (PowerShell, cmd) comme sous Unix. Côté serveur Node, lancer
> ffmpeg par `spawn("ffmpeg", args)` **sans shell** : un nom de fichier ou une URL n'est alors
> jamais interprété.
>
> Les recettes des § 1 à § 3 et § 6 ont été rejouées avec ffmpeg 9 sur un flux de diffusion réel
> (H.264 entrelacé sans IDR, HE-AAC, trois langues) ; les noms d'options sont ceux de cette
> version (`ffmpeg -h muxer=hls`, `ffmpeg -h filter=yadif` font foi sur la tienne). **Sonde la
> source avant de choisir une recette** : `scripts/probe.mjs` (chemin complet au § 7 du
> `SKILL.md`).

## 1. Un direct vers HLS, vidéo copiée

```
ffmpeg -nostdin -hide_banner -nostats -loglevel info -rtsp_transport udp -fflags +genpts+discardcorrupt -i "rtsp://source/flux" -map 0:v:0 -map 0:a:m:language:fra -c:v copy -c:a aac -aac_coder fast -ac 2 -ar 48000 -b:a 128k -f hls -hls_time 1 -hls_list_size 10 -hls_delete_threshold 3 -hls_segment_type fmp4 -hls_fmp4_init_filename init.mp4 -hls_segment_options use_editlist=0 -hls_flags delete_segments+omit_endlist+temp_file -start_number 0 -hls_segment_filename seg_%05d.m4s live.m3u8
```

| Option                                     | Pourquoi                                                                                                                                                                                                                               |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-c:v copy`                                | une petite machine ne ré-encode pas la HD en temps réel ; copier ne coûte presque rien                                                                                                                                                 |
| `-c:a aac -ac 2 -ar 48000`                 | le HE-AAC de diffusion (signalisation SBR/PS implicite) est refusé par MSE (`bufferAppendError`, constaté) : AAC-LC stéréo 48 kHz passe partout                                                                                        |
| `-map 0:a:m:language:fra`                  | choisir la piste **par sa langue**, jamais par son index : l'ordre des pistes change d'une ouverture à l'autre. Sans piste de cette langue, ffmpeg s'arrête (« matches no streams ») : `?` en fin de spécificateur la rend facultative |
| `-fflags +genpts+discardcorrupt`           | une source réseau perd des paquets : horodatages reconstruits, paquets abîmés écartés                                                                                                                                                  |
| `-hls_segment_type fmp4` + `init.mp4`      | un flux sans IDR ne s'affiche pas en TS dans le lecteur natif d'Apple (constaté) ; l'init porte SPS/PPS, chaque segment se décode même si la source les répète mal                                                                     |
| `-hls_time 1 -hls_list_size 10`            | la liste couvre dix durées cibles : un lecteur ne démarre pas à moins de trois de la fin (RFC 8216 §6.3.3)                                                                                                                             |
| `-hls_flags temp_file`                     | RFC 8216 §6.2.1 : un manifeste change **atomiquement** — segment et manifeste sont écrits à côté, puis renommés                                                                                                                        |
| `omit_endlist`                             | un direct n'a pas de fin ; un arrêt propre ne doit pas le faire passer pour une VOD                                                                                                                                                    |
| `-hls_delete_threshold 3`                  | garder sur disque quelques segments déjà retirés de la liste : un lecteur en retard les demande encore                                                                                                                                 |
| `-start_number N`                          | après une relance, continuer la numérotation : la séquence ne doit jamais reculer (RFC 8216 §6.2.2), un lecteur ne recharge pas un numéro qu'il croit lu                                                                               |
| `discont_start` (dans `-hls_flags`)        | après une relance : annoncer la discontinuité (§4.3.2.3), l'horloge a sauté                                                                                                                                                            |
| `independent_segments` (dans `-hls_flags`) | **seulement** si chaque segment commence par une IDR (§4.3.5.1) ; sinon c'est faux                                                                                                                                                     |

> ⚠ **Le muxeur fMP4 recale chaque piste à zéro** (constaté avec ou sans `use_editlist=0`,
> `avoid_negative_ts`) : l'écart de départ son/image d'une source de diffusion (0,6 à 1,4 s
> mesurés ; `startGap` de `probe.mjs` le chiffre sur la tienne) devient un **décalage du son**. Le
> TS garde le calage. Servir l'image en fMP4 pour Apple et le son en TS pour hls.js, ou tout en TS
> quand le flux a des IDR. Après tout changement de conteneur, vérifier la synchro à l'oreille et
> à l'image : aucun script d'ici ne la prouve.
>
> Avec la vidéo **copiée**, un segment ne commence que sur une image clé de la source :
> `-hls_time 1` donne la durée de son intervalle d'images clés (`iInterval` de `probe.mjs`), pas
> une seconde garantie.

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

Certains encodeurs matériels livrent SPS/PPS **à part, après coup** : le muxeur HLS ne les reçoit
jamais, les segments n'en ont aucun (`non-existing PPS 0`, hls.js : `fragParsingError`), et
`-bsf:v dump_extra` ou `-flags +global_header` sur le même processus n'y changent rien. Constaté
avec `h264_v4l2m2m` (carte ARM) ; **non reproduit** avec `h264_videotoolbox` sous ffmpeg 9, dont
les segments portent leurs paramètres en un seul processus. Donc : découper d'abord en un
processus, sonder un segment (`probe.mjs` : `beforeParams` doit valoir 0), et ne passer à deux
processus que s'il le faut. Un flux TS, lui, porte les paramètres : le relire par un second ffmpeg
qui découpe.

```
ffmpeg -nostdin -i "rtsp://source/flux" -map 0:v:0 -vf yadif=mode=0:parity=auto:deint=0,format=yuv420p -fps_mode passthrough -c:v h264_v4l2m2m -b:v 2500k -g 25 -keyint_min 25 -map 0:a:0 -c:a copy -f mpegts pipe:1
```

```
ffmpeg -nostdin -f mpegts -i pipe:0 -map 0:v:0 -c:v copy -bsf:v dump_extra=freq=keyframe -f hls -hls_time 1 -hls_segment_type mpegts -hls_flags delete_segments+omit_endlist+temp_file+independent_segments -hls_segment_filename v_%05d.ts video.m3u8
```

Le premier écrit sur sa sortie standard, le second lit son entrée : en Node, brancher
`encoder.stdout` sur `segmenter.stdin` (deux `spawn`, aucun tube de shell). Ici, et ici seulement,
`independent_segments` peut être vrai : `-g 25` demande une IDR par seconde à 25 images/s — à
constater sur un segment (`probe.mjs` : `idr` ≥ 1, `iNonIdr` 0), un encodeur matériel n'honore pas
toujours ces options.

## 4. Désentrelacer (si l'on ré-encode)

| Filtre  | Quand                                                                                        |
| ------- | -------------------------------------------------------------------------------------------- |
| `bwdif` | le meilleur rapport qualité/coût ; `mode=send_field` double la cadence (50 images/s)         |
| `yadif` | plus léger ; `mode=0` garde la cadence (25 images/s)                                         |
| aucun   | vidéo copiée : désentrelacer **au client** (GPU, voir `video.md`), le serveur n'y touche pas |

`deint` (yadif, bwdif) choisit les images traitées : `deint=0` (`all`, le défaut) les traite
**toutes**, `deint=1` (`interlaced`) seulement celles que le flux marque entrelacées. Garder `0`
pour une source de diffusion : le marquage y est souvent faux, et une image entrelacée non
marquée resterait tissée.

## 5. Vérifier — les étalons

`scripts/` est le dossier du skill (chemin complet au § 7 du `SKILL.md`).

| Question                                          | Commande                                                          |
| ------------------------------------------------- | ----------------------------------------------------------------- |
| quelles pistes, quelles langues, entrelacé, IDR ? | `node scripts/probe.mjs fichier.ts`                               |
| le navigateur va-t-il refuser ce segment ?        | `node scripts/decode-check.mjs segment.ts --strict`               |
| … et ce segment fMP4 ?                            | `node scripts/decode-check.mjs seg_00042.m4s --init init.mp4`     |
| crête, RMS, LUFS de référence                     | `node scripts/levels.mjs fichier.wav`                             |
| le manifeste respecte-t-il la RFC ?               | `node scripts/hls-check.mjs https://hote/index.m3u8 --live 2`     |
| écouter ce que la source livre vraiment           | `ffmpeg -i fichier.ts -map 0:a:0 -t 20 -c:a pcm_s16le ecoute.wav` |

> 🔴 **Avant d'accuser le lecteur, écouter un décodage ffmpeg de la source.** Un son « robotique »
> en basse qualité était dans la source (HE-AACv2 à 48 kb/s : la stéréo paramétrique), pas dans la
> chaîne de lecture — une demi-journée perdue à chercher ailleurs.

Lire les plaintes d'ffmpeg sur un flux de diffusion :

| Message                                                        | Ce qu'il veut dire                                                                                                  |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `non-existing PPS 0 referenced`, `no frame!`                   | des images arrivent avant tout SPS/PPS valide : début d'une capture, ou segment qui ne se décode pas seul           |
| `sps_id 0 out of range`                                        | un PPS cite un SPS que le décodeur n'a jamais reçu — parfois parce que la source le range sous un autre type de NAL |
| `mmco: unref short failure`                                    | une image de référence manque (entrée en cours de groupe d'images) : une fois au début, sans gravité ; répété, non  |
| `channel element … is not allocated`, `Input buffer exhausted` | première trame AAC tronquée par la coupe : au début seulement, sans gravité                                         |
| `non monotonically increasing dts`                             | horodatages qui reculent ou se répètent : à surveiller après une relance d'encodeur (discontinuité à annoncer)      |

Un fichier coupé en cours de flux produit TOUJOURS les deux premières lignes à son début : ce
n'est un défaut que dans un segment servi. `probe.mjs` les compte et dit lequel des cas s'applique
(`beforeParams`, `misTypedSps`).

Mesures utiles : `-af astats` (crête, RMS, DC, par canal), `-af ebur128=peak=true` (LUFS, LRA,
crête vraie), `-bsf:v trace_headers` (en-têtes H.264 un par un : exhaustif, mais des milliers de
lignes — `probe.mjs` lit lui-même les seuls champs utiles).

## 6. Signaux de test

```
ffmpeg -f lavfi -i sine=frequency=1000:duration=5 -ar 48000 sinus-1k.wav
ffmpeg -f lavfi -i anoisesrc=color=pink:duration=5 -ar 48000 bruit-rose.wav
ffmpeg -f lavfi -i testsrc2=size=1280x720:rate=25:duration=10 -f lavfi -i sine=duration=10 -c:v libx264 -g 25 -c:a aac -f hls -hls_time 2 -hls_playlist_type vod -hls_segment_type fmp4 index.m3u8
```

La source `sine` d'ffmpeg sort à l'amplitude **1/8** : crête −18,06 dBFS, valeur efficace
−21,07 dBFS (relevé par `levels.mjs` sur la première commande). Un sinus pleine échelle rend
0 dBFS de crête et −3,01 dBFS efficaces : c'est l'étalon d'un vumètre, et il se fabrique ainsi
(flottant, pour ne pas écrêter) :

```
ffmpeg -f lavfi -i sine=frequency=1000:duration=5 -af volume=8 -ar 48000 -c:a pcm_f32le sinus-pleine-echelle.wav
```
