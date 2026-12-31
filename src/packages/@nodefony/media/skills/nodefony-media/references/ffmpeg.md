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

| Option                                     | Pourquoi                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-c:v copy`                                | une petite machine ne ré-encode pas la HD en temps réel ; copier ne coûte presque rien                                                                                                                                                                                                                                                                                  |
| `-c:a aac -ac 2 -ar 48000`                 | remuxé en fMP4 (ici), le HE-AAC de diffusion est refusé par MSE (`bufferAppendError`, constaté : signalisation SBR/PS implicite, `aac_adtstoasc` qui échoue sur les paquets abîmés d'une source UDP) : AAC-LC stéréo 48 kHz passe partout. En TS, le son copié reste de l'ADTS et hls.js le lit (constaté) — au risque du premier segment d'un direct neuf (`video.md`) |
| `-aac_coder fast`                          | le codeur par défaut (`twoloop`) coûte 2,2 fois plus de processeur (mesuré : 3,28 s contre 1,50 s pour encoder 8 s de son) : en direct, il ne suit pas                                                                                                                                                                                                                  |
| `-map 0:a:m:language:fra`                  | choisir la piste **par sa langue**, jamais par son index : l'ordre des pistes change d'une ouverture à l'autre. Sans piste de cette langue, ffmpeg s'arrête (« matches no streams »). ⚠ Un `?` après un sélecteur de langue est avalé dans la valeur (`Stream map '' matches no streams`, ffmpeg 7.1 et 9) : laisser ffmpeg sortir, et relancer sur `0:a:0?`            |
| `-fflags +genpts+discardcorrupt`           | une source réseau perd des paquets : horodatages reconstruits, paquets abîmés écartés                                                                                                                                                                                                                                                                                   |
| `-hls_segment_options use_editlist=0`      | sinon ffmpeg range l'écart de départ dans une liste d'édition (`elst`), que hls.js 1.7 ne lit pas : son 1,1 s en retard ; sans elle, 7 à 21 ms (mesuré). Nécessaire, pas suffisant (encadré ci-dessous). Ne pas ajouter `movflags=+negative_cts_offsets` : il réintroduit 1,09 s                                                                                        |
| `-hls_segment_type fmp4` + `init.mp4`      | un flux sans IDR ne s'affiche pas en TS dans le lecteur natif d'Apple (constaté) ; l'init porte SPS/PPS, chaque segment se décode même si la source les répète mal                                                                                                                                                                                                      |
| `-hls_time 1 -hls_list_size 10`            | la liste couvre dix durées cibles : un lecteur ne démarre pas à moins de trois de la fin (RFC 8216 §6.3.3)                                                                                                                                                                                                                                                              |
| `-hls_flags temp_file`                     | RFC 8216 §6.2.1 : un manifeste change **atomiquement** — segment et manifeste sont écrits à côté, puis renommés                                                                                                                                                                                                                                                         |
| `omit_endlist`                             | un direct n'a pas de fin ; un arrêt propre ne doit pas le faire passer pour une VOD                                                                                                                                                                                                                                                                                     |
| `-hls_delete_threshold 3`                  | garder sur disque quelques segments déjà retirés de la liste : un lecteur en retard les demande encore                                                                                                                                                                                                                                                                  |
| `-start_number N`                          | après une relance, continuer la numérotation : la séquence ne doit jamais reculer (RFC 8216 §6.2.2), un lecteur ne recharge pas un numéro qu'il croit lu                                                                                                                                                                                                                |
| `discont_start` (dans `-hls_flags`)        | après une relance : annoncer la discontinuité (§4.3.2.3), l'horloge a sauté                                                                                                                                                                                                                                                                                             |
| `independent_segments` (dans `-hls_flags`) | **seulement** si chaque segment commence par une IDR (§4.3.5.1) ; sinon c'est faux                                                                                                                                                                                                                                                                                      |

> ⚠ **Le muxeur fMP4 recale chaque piste à zéro** (constaté avec ou sans `use_editlist=0`,
> `avoid_negative_ts`) : l'écart de départ son/image d'une source de diffusion (0,6 à 1,4 s
> mesurés ; `startGap` de `probe.mjs` le chiffre sur la tienne) devient un **décalage du son**. Le
> TS garde le calage. **Jamais un rendu TS et un rendu fMP4 dans le même manifeste** : un son TS
> sous une vidéo fMP4 se décale d'une valeur qui change à chaque ouverture (0,62 puis 0,70 s
> mesurés). Tout en TS pour hls.js ; pour le lecteur natif d'Apple sur un flux sans IDR, un
> manifeste fMP4 à part, son compris — dont le décalage (0,6 à 1,4 s) reste **non résolu**
> (non mesuré sur iPhone). Après tout changement de conteneur, vérifier la synchro à l'oreille et
> à l'image : aucun script d'ici ne la prouve.
>
> ⚠ **Un flux PAFF copié (`-c:v copy`) est mal daté** : deux images de même horodatage, la
> première décalée de ~0,5 s. Chrome ne le lira de toute façon pas : variante ré-encodée (§ 4).
>
> Avec la vidéo **copiée**, un segment ne commence que sur une image clé de la source :
> `-hls_time 1` donne la durée de son intervalle d'images clés (`iInterval` de `probe.mjs`), pas
> une seconde garantie.

### Une source abîmée ne doit pas arrêter le direct

Constaté sur un direct reçu en UDP, puis refait en abîmant un flux enregistré (ffmpeg 9.0.1) :

- **Une seule image sans date fige la sortie fMP4** (`-hls_segment_type fmp4`) : ffmpeg la date à
  0, et le muxeur ne coupe plus de segment avant d'avoir rattrapé la durée déjà jouée. Les sorties
  TS du même processus continuent. N'arrive que si l'image commence après le son. Sur la vidéo
  copiée, `-bsf:v` avec `setts` date cette image à la suite de la précédente :
  ```text
  setts=dts='if(eq(DTS,NOPTS),if(eq(PREV_OUTDTS,NOPTS),NOPTS,PREV_OUTDTS+max(DURATION,1)),DTS)':pts='if(eq(PTS,NOPTS),if(eq(DTS,NOPTS),if(eq(PREV_OUTDTS,NOPTS),NOPTS,PREV_OUTDTS+max(DURATION,1)),DTS),PTS)'
  ```
- **Un paquet AAC vide arrête ffmpeg ENTIER** (« AAC packet too short » du muxeur TS), image et
  toutes les langues. Sur le son copié : `-bsf:a "noise=drop='lt(size,2)+eq(pts,nopts)'"`.
- **Surveiller chaque liste, pas une seule** : toutes arrêtées, son compris, la source est muette
  (relancer vite) ; une seule, c'est un muxeur. Une session RTSP sans signe de vie peut être
  coupée sans aucun message (le délai est le `timeout` de l'en-tête `Session`, RFC 2326 §12.37).

## 2. Plusieurs langues : un rendu par piste

Ajouter, dans la même commande, une sortie HLS par piste son (copiée, en TS) :

```
ffmpeg -i "rtsp://source/flux" -map 0:v:0 -c:v copy -f hls -hls_time 1 -hls_segment_type mpegts -hls_segment_filename v_%05d.ts video.m3u8 -map 0:a:m:language:fra -c:a copy -f hls -hls_time 1 -hls_segment_type mpegts -hls_segment_filename fra_%05d.ts fra.m3u8 -map 0:a:m:language:qaa -c:a copy -f hls -hls_time 1 -hls_segment_type mpegts -hls_segment_filename qaa_%05d.ts qaa.m3u8
```

Puis un manifeste principal écrit par l'application, un `EXT-X-MEDIA:TYPE=AUDIO` par langue
(`LANGUAGE`, `NAME`, un seul `DEFAULT=YES` par groupe, `CHARACTERISTICS` pour l'audiodescription) —
à vérifier par `scripts/hls-check.mjs`.

> hls.js bascule une piste son à chaud, mais vide son tampon : pas de fondu. `createPlayer`
> bascule à chaud (l'image continue). Lire toutes les langues à la fois (un lecteur par
> rendu) permet un fondu sans relance : caler les lecteurs sur un temps ABSOLU — `currentTime` +
> `initPTS / timescale` (événement hls.js `INIT_PTS_FOUND`) —, corriger la dérive par `driftStep`
> sans toucher au lecteur écouté, et mesurer l'écart par `crossLag` sur un fond sonore commun aux
> langues (musique, ambiance), pas sur les voix.
>
> En TS, `-c:a copy` garde le HE-AAC de la source (lisible par hls.js, § 1).

> **Les numéros de segment divergent d'un rendu à l'autre.** La vidéo copiée se coupe sur ses
> images clés (constaté : 0,88 à 1,52 s pour `-hls_time 1`), le son toutes les ~1 s. Au même
> instant, `#EXT-X-MEDIA-SEQUENCE` diffère d'un à deux numéros entre la vidéo et chaque langue.
> Sans `#EXT-X-PROGRAM-DATE-TIME`, hls.js 1.7.4 aligne une piste son sur la vidéo par ce numéro,
> et refait ce calage à chaque relecture de la liste tant qu'aucun segment son n'a été lu.
> Le décalage s'additionne alors (constaté : +168 s par relecture, son jamais revenu). **C**
> Le geste : `-hls_flags …+program_date_time` sur **chaque** sortie (RFC 8216 § 4.3.2.6).
> hls.js cale alors les langues sur l'heure. Le calage est refait à l'identique : sur la même
> chaîne, les recalages répétés restent à un écart nul au lieu de s'additionner. **C** Que le
> son revienne alors, cela se vérifie sur la cible : Chrome sans écran, qui échoue à décoder
> cette HD, n'a jamais rendu les horodatages vidéo que le son attend (`WAITING_INIT_PTS`).
> Second chemin vers le cumul : pendant cette attente, hls.js recale la piste par numéro à
> chaque tour (`loadFragment`). **C**
> Les dates ne sont pas parfaites : chaque sortie prend la sienne à son démarrage. Mesuré : 9 ms
> d'écart entre image et son sur une source de test, mais 0,57 à 0,67 s, constant, sur une
> source RTSP de diffusion. hls.js le corrige au premier segment son lu.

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
ffmpeg -nostdin -i "rtsp://source/flux" -map 0:v:0 -vf bwdif=mode=0:parity=auto:deint=0,format=yuv420p -fps_mode passthrough -c:v h264_v4l2m2m -b:v 2500k -g 25 -keyint_min 25 -map 0:a:0 -c:a copy -f mpegts pipe:1
```

```
ffmpeg -nostdin -f mpegts -i pipe:0 -map 0:v:0 -c:v copy -bsf:v dump_extra=freq=keyframe -f hls -hls_time 1 -hls_segment_type mpegts -hls_flags delete_segments+omit_endlist+temp_file+independent_segments -hls_segment_filename v_%05d.ts video.m3u8
```

`-fps_mode passthrough` : sans lui, ffmpeg renumérote les images à cadence fixe et l'avance du
son sur l'image change (mesuré : 1,40 s contre 3,22 s) — la synchro de la source est perdue.

Le premier écrit sur sa sortie standard, le second lit son entrée : en Node, brancher
`encoder.stdout` sur `segmenter.stdin` (deux `spawn`, aucun tube de shell). Ici, et ici seulement,
`independent_segments` peut être vrai : `-g 25` demande une IDR par seconde à 25 images/s — à
constater sur un segment (`probe.mjs` : `idr` ≥ 1, `iNonIdr` 0), un encodeur matériel n'honore pas
toujours ces options.

### Préparer d'avance la version d'un enregistrement

Quand la machine ne ré-encode pas en temps réel, la version lisible se prépare après
l'enregistrement, et l'assistant la sert par `reencode`. L'index des images clés que demande
`ITsVodSource` se fait sans relire le fichier : un second ffmpeg écrit UN fichier et une liste à
plages, dont chaque entrée commence par une image clé.

```
ffmpeg -i enregistrement.ts -map 0:v:0 -vf … -c:v h264_v4l2m2m -g 25 -keyint_min 25 -map 0:a? -c:a copy -f mpegts pipe:1 | ffmpeg -f mpegts -i pipe:0 -map 0 -c copy -bsf:v dump_extra=freq=keyframe -f hls -hls_time 1 -hls_playlist_type vod -hls_flags single_file sortie/index.m3u8
```

Chaque `#EXT-X-BYTERANGE:longueur@position` donne une image clé : `position` dans
`sortie/index.ts`, l'instant étant la somme des `#EXTINF` précédents. Deux processus, parce
qu'un encodeur matériel livre SPS/PPS à part (§ 3).

## 4. Désentrelacer (si l'on ré-encode)

| Filtre  | Quand                                                                                                                                                                                                           |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bwdif` | le meilleur rapport qualité/coût ; `mode=0` garde la cadence (25 images/s), `mode=send_field` la double (50) ; sur ARM64, ffmpeg l'a en NEON : **deux fois moins cher que yadif** (mesuré, Cortex-A53, 720×576) |
| `yadif` | sans NEON sur ARM64 : plus lent que bwdif là ; ailleurs, comparable                                                                                                                                             |
| aucun   | vidéo copiée : désentrelacer **au client** (GPU, voir `video.md`), le serveur n'y touche pas — sauf un flux **PAFF**, que Chrome ne décode pas : ré-encoder et désentrelacer au serveur                         |

`deint` (yadif, bwdif) choisit les images traitées : `deint=0` (`all`, le défaut) les traite
**toutes**, `deint=1` (`interlaced`) seulement celles que le flux marque entrelacées. Garder `0`
pour une source de diffusion : le marquage y est souvent faux, et une image entrelacée non
marquée resterait tissée.

La variante ré-encodée d'un enregistrement PAFF (crochet `reencode` de l'assistant serveur) se
prépare d'un seul tenant, en tâche de fond : ré-encodé segment par segment, chaque segment perd
~20 images en tête.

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
> chaîne de lecture — ni dans une bascule de langue : le son de Chrome y était identique à celui
> d'ffmpeg (corrélation 1,000). Une demi-journée perdue à chercher ailleurs.
>
> ffprobe montre le son DÉCODÉ d'un HE-AAC v2 (48 kHz stéréo) : la source, elle, est un ADTS à
> demi-fréquence et à un canal (`sampling_frequency_index` ≥ 6, un canal) — c'est l'en-tête ADTS
> qui le dit. Que la stéréo paramétrique y soit non signalée reste **supposé**.

Lire les plaintes d'ffmpeg sur un flux de diffusion :

| Message                                                        | Ce qu'il veut dire                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `non-existing PPS 0 referenced`, `no frame!`                   | des images arrivent avant tout SPS/PPS valide : début d'une capture, ou segment qui ne se décode pas seul                                                                                                                                                                           |
| `sps_id 0 out of range`                                        | un PPS cite un SPS que le décodeur n'a jamais reçu — parfois parce que la source le range sous un autre type de NAL                                                                                                                                                                 |
| `mmco: unref short failure`                                    | une image de référence manque (entrée en cours de groupe d'images). Sans gravité pour ffmpeg, qui continue ; **fatal pour Chrome**, qui a refusé TOUS les segments où ffmpeg n'émettait que cet avertissement : sur un segment servi, c'est un défaut (`decode-check.mjs --strict`) |
| `channel element … is not allocated`, `Input buffer exhausted` | première trame AAC tronquée par la coupe : au début seulement, sans gravité                                                                                                                                                                                                         |
| `non monotonically increasing dts`                             | horodatages qui reculent ou se répètent : à surveiller après une relance d'encodeur (discontinuité à annoncer)                                                                                                                                                                      |

Un fichier coupé en cours de flux produit TOUJOURS les deux premières lignes (et souvent le
`mmco`) à son début : ce n'est un défaut que dans un segment servi. **Un décodage ffmpeg sans
erreur ne prouve pas qu'un navigateur lira** : ffmpeg tolère ce que Chrome refuse. `probe.mjs` les compte et dit lequel des cas s'applique
(`beforeParams`, `misTypedSps`).

Mesures utiles : `-af astats` (crête, RMS, DC, par canal — sur toute la fenêtre : remis à zéro à
chaque trame, il fausse le RMS), `-af ebur128=peak=true` (LUFS, LRA, crête vraie). Pas
`-bsf:v trace_headers` pour juger des en-têtes H.264 : il abandonne des paquets en route, sa
sortie est incomplète — `probe.mjs` lit lui-même les champs utiles.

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

## 7. Le relais du direct, côté serveur

La lib sert le direct (`createHlsLiveRelay`, [`api/server.md`](api/server.md) ; tenu par `MediaLiveService`, [`api/nodefony.md`](api/nodefony.md)) ; l'encodeur qui l'écrit est le processus
de l'application.

### Recevoir le direct d'une régie

Le réglage de l'encodeur de la régie, à demander : vidéo **progressive**, H.264 High, **GOP
fermé d'une image clé toutes les 2 s** (`-g 50 -keyint_min 50 -sc_threshold 0 -flags +cgop` à
25 i/s), son **AAC-LC 48 kHz, 128 kb/s ou plus par langue**, chaque langue avec son code ISO 639,
niveau EBU R128. Ainsi réglé, le serveur **copie** : pas de ré-encodage, et le relais sert les
segments octet pour octet.

**SRT** (par défaut : chiffré, retransmet ce qui se perd) — le serveur écoute, la régie appelle :

```
ffmpeg -i "srt://0.0.0.0:9000?mode=listener&latency=200000&passphrase=…" -map 0:v -map 0:a -c copy -f hls -hls_time 2 -hls_list_size 6 -hls_flags delete_segments+temp_file+independent_segments -hls_segment_filename "%v_%05d.ts" -var_stream_map "v:0,agroup:aud,name:video a:0,agroup:aud,language:fr,name:fr,default:yes a:1,agroup:aud,language:en,name:en" -master_pl_name master.m3u8 "%v.m3u8"
```

**Non essayée ici** : le ffmpeg de la machine du banc n'a pas `libsrt` (`ffmpeg -protocols`
doit lister `srt`). `latency` se donne en **microsecondes** (200 ms ici).

**RTMP** (un encodeur qui ne sait rien d'autre ; une seule langue en pratique) — **essayé le
2026-12-07** : un émetteur réglé comme ci-dessus, reçu en 5 segments de 2 s, sans PAFF, arrivée
servie intacte par le relais :

```
ffmpeg -listen 1 -i rtmp://0.0.0.0:1935/live/regie -c copy -f hls -hls_time 2 -hls_list_size 6 -hls_flags delete_segments+temp_file+independent_segments -hls_segment_filename "seg_%05d.ts" live.m3u8
```

- **L'émetteur coupe, le récepteur s'arrête** (`Input/output error`, normal) et écrit
  `#EXT-X-ENDLIST` : l'application relance l'écoute, et appelle `forget(id)` du relais — le
  nouvel encodeur renumérote depuis 0.
- `temp_file` : un segment n'apparaît qu'une fois écrit en entier. Sans lui, le relais peut
  servir un segment à moitié écrit.
- `-c copy` exige le réglage de la régie : un GOP plus long que `hls_time` donne des segments
  plus longs, un GOP ouvert des arrivées à réparer (le relais le fait, à ses frais).

### Ce que le processus doit tenir

| Piège                                                                             | Geste                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| source à quota de flux (RTSP) : `453 Not Enough Bandwidth` à l'ouverture suivante | arrêter ffmpeg par `SIGTERM` (il ferme la session : `TEARDOWN`), `SIGKILL` après 2 s seulement, et attendre sa fin avant d'ouvrir le flux suivant — tué d'emblée, il laisse la session ouverte                    |
| aucun diagnostic ; une source inconnue finit en `200 video/mp4` de 0 octet        | `stderr` d'ffmpeg au journal, toujours ; un `403` ou `404` de la source est définitif : ne pas relancer                                                                                                           |
| un vieux segment servi à une nouvelle session (**supposé**)                       | les noms de segments reviennent d'une session à l'autre (`seg_00000` à la même adresse) : `Cache-Control: no-store` sur le direct, un identifiant de session dans l'adresse, ou `-start_number` dérivé de l'heure |
| `.m4s` servi en `video/mp4`                                                       | son type est `video/iso.segment` (mime-db), qu'Apple lit : ne pas le forcer                                                                                                                                       |
| ouverture lente : la sortie reste vide (encodeur qui ne démarre pas)              | un chien de garde côté serveur relance ; c'est là que passe le temps d'un zap — le mesurer (`video.md` « Le direct »)                                                                                             |
| un spectateur qui attend « prêt » perd son direct                                 | le compter dès sa demande (`video.md` « Le direct »)                                                                                                                                                              |

## 8. Une prise du navigateur

Un enregistrement `MediaRecorder` en Opus (`createRecorderTap`) se convertit en MP4 par
`-f mp4` : ffmpeg refuse Opus dans un `.m4a` (le muxeur `ipod`, déduit de l'extension).

```
ffmpeg -i prise.webm -c:a copy -f mp4 prise.m4a
```
