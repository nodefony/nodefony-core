# Vidéo dans le navigateur — ce qui casse, et le geste

> Leçons payées sur des flux de **télévision réels** (H.264 de diffusion, HLS, MSE, lecteur natif
> d'Apple). Chacune dit le symptôme, la cause vérifiée, le geste, et comment la détecter avant
> qu'un utilisateur ne la voie. `scripts/probe.mjs` en détecte la plupart en une commande.

## Choisir le lecteur

| Navigateur                    | Lecteur            | Conséquence                                                                                                    |
| ----------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------- |
| Safari (macOS, iOS, iPadOS)   | HLS **natif**      | pas de MSE : Web Audio ne voit pas le son (`MediaRouteError` `native-hls`) ; plein écran natif seul sur iPhone |
| Chrome, Edge, Firefox, Brave… | hls.js sur **MSE** | tout passe par `SourceBuffer` : ses refus sont des erreurs de décodage                                         |

Détecter par la capacité (`MediaSource` présent, `canPlayType("application/vnd.apple.mpegurl")`),
jamais par le nom du navigateur.

## Les défauts

| Symptôme                                                     | Cause                                                                                                                                                                                        | Geste                                                                                                                                                                    | Détecter                                            |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| tout ce qui bouge se dédouble (« peigne »)                   | vidéo **entrelacée** : deux trames à 1/50 s par image ; le navigateur les affiche tissées                                                                                                    | désentrelacer : au serveur si l'on ré-encode (`bwdif`), sinon **au client** sur le GPU (ci-dessous)                                                                      | `probe.mjs` : `fieldOrder`                          |
| Chrome n'affiche rien, Safari lit                            | **PAFF** : chaque trame codée à part ; remuxée en fMP4, une trame = un échantillon (50/s) que MSE refuse                                                                                     | garder le TS ; ou réécrire la table `trun` pour fondre les deux trames d'une image en UN échantillon, sans décoder                                                       | `probe.mjs` : `fieldPictures`                       |
| Safari : son seul, image noire, en TS                        | flux **sans IDR** (images clés I non-IDR + point de reprise)                                                                                                                                 | servir du **fMP4** (init + segments) ; ne pas annoncer `EXT-X-INDEPENDENT-SEGMENTS`                                                                                      | `probe.mjs` : `idr: 0`                              |
| se déplacer dans un enregistrement : `PIPELINE_ERROR_DECODE` | l'image I d'entrée est suivie d'opérations **MMCO** qui retirent des images de référence d'AVANT elle — absentes après un saut ; listes de référence plus longues que les images disponibles | n'entrer que sur une image « propre » (aucune référence manquante), ou réécrire en place la liste MMCO (même longueur en bits) ; recharger un lecteur neuf à chaque saut | `decode-check.mjs --strict` sur le segment d'entrée |
| saut : le lecteur repart de l'image clé précédente           | Chrome décode depuis le dernier point d'accès ≤ cible : un tampon qui contient une image clé non décodable casse le saut                                                                     | à chaque déplacement, un **lecteur neuf** (tampon vide) et un segment d'entrée qui commence à l'image choisie                                                            | —                                                   |
| après une coupe au début d'un segment, son et image glissent | hls.js fixe son origine de temps (`initPTS`) sur le **premier fragment**, aligné sur son `start` annoncé                                                                                     | ne jamais raccourcir un segment : remplacer ce qui précède l'entrée par des **paquets nuls** TS (PID `0x1FFF`)                                                           | —                                                   |
| `fragParsingError`, nouvel essai 1 s plus tard               | un PES audio coupé ne commence pas par un en-tête ADTS                                                                                                                                       | ramener les octets orphelins en bourrage du champ d'adaptation et réduire `PES_packet_length`                                                                            | `decode-check.mjs --audio`                          |
| `bufferAppendError` dès le premier segment                   | HE-AAC à signalisation implicite                                                                                                                                                             | ré-encoder le son en AAC-LC (`ffmpeg.md` § 1)                                                                                                                            | `probe.mjs` : `profile`                             |
| son en retard de 0,6 à 1,4 s                                 | muxeur fMP4 d'ffmpeg qui recale chaque piste à zéro                                                                                                                                          | son en TS                                                                                                                                                                | corrélation son/source                              |
| première image ≈ 3,5 s après le son                          | rendus audio séparés avec hls.js                                                                                                                                                             | accepter, ou rendu son mêlé à la vidéo pour la langue par défaut                                                                                                         | —                                                   |
| **l'image se fige**, `paused === false`                      | `AudioContext` suspendu alors que la vidéo y est branchée                                                                                                                                    | ne jamais suspendre un contexte qui porte une vidéo affichée                                                                                                             | —                                                   |
| changer de langue coupe ou désynchronise                     | bascule de piste à chaud non fiable dans hls.js                                                                                                                                              | relancer le lecteur sur le bon rendu ; choisir par langue, jamais par index                                                                                              | —                                                   |
| après une longue pause, le direct ne reprend plus            | hls.js cesse de relire le manifeste au-delà d'une minute de pause                                                                                                                            | à la reprise, recharger le manifeste (ou le lecteur)                                                                                                                     | —                                                   |
| segments sans SPS/PPS (`non-existing PPS 0`)                 | encodeur matériel qui livre SPS/PPS à part                                                                                                                                                   | deux processus ffmpeg (`ffmpeg.md` § 3) ou `h264parse config-interval=-1`                                                                                                | `decode-check.mjs`                                  |

## Désentrelacer au client (GPU)

Quand le serveur copie la vidéo, c'est le navigateur qui désentrelace :

- **algorithme** : `bwdif` d'ffmpeg (yadif + filtre temporel de Weston), transposé en shader WebGL 2
  (repli WebGL 1), en mode `send_field` : deux images de sortie par image source, 50 images/s ;
- **image suivante** : `bwdif` lit l'image précédente, la courante et la suivante. L'attendre donne
  le résultat d'ffmpeg au bit près, au prix d'une image (40 ms) de retard sur le son ; s'en passer
  supprime le retard et reconstruit moins bien la seconde trame des objets fins et rapides ;
- **cadence** : `requestAnimationFrame` pour dessiner, `requestVideoFrameCallback` pour savoir
  quelle image vient d'arriver (une image n'est envoyée au GPU qu'une fois) ; s'il ne vient pas
  (vidéo couverte, moteur qui ne l'appelle pas), reconnaître les images par comparaison de pixels ;
- la `<video>` reste dessous et **joue le son**.

Sur un GPU faible ou non mesuré, ne pas l'activer par défaut : mesurer d'abord.

## HLS de VOD tiré d'un index

Pour relire un enregistrement sans le remuxer : construire le manifeste VOD à partir d'un index
des images clés (temps → octet), et servir chaque segment comme une **plage d'octets** du fichier
TS, PAT/PMT recopiés devant (RFC 8216 §3.2). Le segment d'entrée d'un déplacement passe par les
réparations ci-dessus ; les suivants partent tels quels (et se mettent en cache).
