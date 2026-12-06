# Vidéo dans le navigateur — ce qui casse, et le geste

> Leçons payées sur des flux de **télévision réels** (H.264 de diffusion, HLS, MSE, lecteur natif
> d'Apple). Chacune dit le symptôme, la cause, le geste, et comment la détecter avant qu'un
> utilisateur ne la voie. `scripts/probe.mjs` en détecte la plupart en une commande (chemin complet
> des scripts : § 7 du `SKILL.md`).
>
> **Niveau de preuve** — dernière colonne des tables : **N** = fondé sur une norme citée dans
> `normes.md` ; **R** = rejoué par les scripts de ce skill sur un flux réel ; **C** = constaté sur
> des flux et des navigateurs précis, non garanti ailleurs. Une ligne **C** est une piste à
> vérifier sur TON flux, pas une règle.

## Choisir le lecteur

| Navigateur                       | Lecteur courant    | Conséquence                                                                                                                   |
| -------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Safari (macOS, iOS, iPadOS)      | HLS **natif**      | le son d'un HLS natif n'arrive pas à Web Audio (transport `"native"`, refus `native-hls`) ; plein écran natif seul sur iPhone |
| Chrome, Edge, Firefox et dérivés | hls.js sur **MSE** | tout passe par `SourceBuffer` : ses refus sont des erreurs d'ajout ou de décodage                                             |

- Détecter par la **capacité**, jamais par le nom du navigateur : `Hls.isSupported()` (MSE
  présent) d'abord si l'on veut mesurer le son, `canPlayType("application/vnd.apple.mpegurl")`
  ensuite.
- Safari sur macOS a aussi MSE (hls.js y fonctionne) ; l'iPhone n'offre que `ManagedMediaSource`
  (versions récentes). D'autres navigateurs gagnent un HLS natif au fil des versions : c'est une
  raison de plus de tester la capacité, et de ne pas supposer « natif = Safari ». **C**
- Ce que l'élément reçoit décide du `transport` déclaré à la lib : adresse `blob:` → `"mse"` ;
  adresse du manifeste → `"native"`.

## Les défauts

| Symptôme                                                     | Cause                                                                                                                                                        | Geste                                                                                                                                                                   | Détecter                                                     | Preuve |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------ |
| tout ce qui bouge se dédouble (« peigne »)                   | vidéo **entrelacée** : deux trames à 1/50 s par image ; le navigateur les affiche tissées                                                                    | désentrelacer : au serveur si l'on ré-encode (`bwdif`), sinon **au client** sur le GPU (`deinterlace`, ci-dessous)                                                      | `probe.mjs` : `fieldOrder`, avertissement                    | R      |
| un lecteur MSE n'affiche rien, le lecteur natif lit          | **PAFF** : chaque trame codée à part ; remuxée en fMP4, une trame = un échantillon (50/s) que MSE refuse                                                     | garder le TS ; ou fondre les deux trames d'une image en UN échantillon, sans décoder : `mergePaffSegment` (réécrit la table `trun`)                                     | `probe.mjs` : `fieldPictures`                                | C      |
| lecteur natif : son seul, image noire, en TS                 | flux **sans IDR** (images clés I non-IDR + point de reprise)                                                                                                 | servir du **fMP4** (init + segments) ; ne pas annoncer `EXT-X-INDEPENDENT-SEGMENTS` (RFC 8216 §4.3.5.1)                                                                 | `probe.mjs` : `idr: 0`                                       | C      |
| rien pendant plusieurs secondes, puis l'image arrive         | segment qui s'ouvre **sans SPS/PPS** : capture coupée en cours de route, encodeur qui les livre à part, ou SPS rangé sous un autre type de NAL par la source | fMP4 (l'init porte SPS/PPS), ou `-bsf:v dump_extra=freq=keyframe`                                                                                                       | `probe.mjs` : `beforeParams`, `misTypedSps`                  | R      |
| se déplacer dans un enregistrement : `PIPELINE_ERROR_DECODE` | l'image I d'entrée est suivie d'opérations **MMCO** qui retirent des images de référence d'AVANT elle — absentes après un saut                               | n'entrer que sur une image « propre » (`isCleanEntry`), ou réécrire en place la liste MMCO, à longueur égale (`prepareEntry`) ; recharger un lecteur neuf à chaque saut | `decode-check.mjs --strict` sur le segment d'entrée          | C      |
| saut : le lecteur repart de l'image clé précédente           | décodage depuis le dernier point d'accès ≤ cible : un tampon qui contient une image clé non décodable casse le saut                                          | à chaque déplacement, un **lecteur neuf** (tampon vide) et un segment d'entrée qui commence à l'image choisie                                                           | —                                                            | C      |
| après une coupe au début d'un segment, son et image glissent | hls.js fixe son origine de temps (`initPTS`) sur le **premier fragment**, aligné sur son `start` annoncé                                                     | ne jamais raccourcir un segment : remplacer ce qui précède l'entrée par des **paquets nuls** TS (PID `0x1FFF`) — `entrySegment`                                         | —                                                            | C      |
| `fragParsingError`, nouvel essai 1 s plus tard               | un PES audio coupé ne commence pas par un en-tête ADTS                                                                                                       | ramener les octets orphelins en bourrage du champ d'adaptation et réduire `PES_packet_length` — `alignAdts`, que `entrySegment` appelle                                 | `decode-check.mjs --audio`                                   | C      |
| `bufferAppendError` dès le premier segment                   | HE-AAC à signalisation implicite                                                                                                                             | ré-encoder le son en AAC-LC (`ffmpeg.md` § 1)                                                                                                                           | `probe.mjs` : `profile`                                      | C      |
| une piste absente ou muette selon le navigateur              | codec que le navigateur ne décode pas (MPEG-2 vidéo, MPEG audio couche II, AC-3, E-AC-3…)                                                                    | `MediaSource.isTypeSupported()` sur les navigateurs visés, sinon ré-encoder (H.264, AAC-LC)                                                                             | `probe.mjs` : avertissement « aucun navigateur ne garantit » | C      |
| son décalé de 0,5 à 1,5 s en fMP4                            | le son et l'image de la source ne commencent pas au même instant, et le muxeur fMP4 d'ffmpeg recale chaque piste à zéro                                      | son en TS                                                                                                                                                               | `probe.mjs` : `startGap` ; puis corrélation son/source       | C      |
| première image ≈ 3,5 s après le son                          | rendus audio séparés avec hls.js                                                                                                                             | accepter, ou rendu son mêlé à la vidéo pour la langue par défaut                                                                                                        | —                                                            | C      |
| hls.js : erreur réseau sur un flux d'une autre origine       | manifestes ou segments sans en-têtes CORS                                                                                                                    | `Access-Control-Allow-Origin` sur les DEUX ; `crossOrigin` sur l'élément si Web Audio doit l'entendre                                                                   | `hls-check.mjs --origin https://app`                         | N      |
| **l'image se fige**, `paused === false`                      | `AudioContext` suspendu alors que la vidéo y est branchée                                                                                                    | ne jamais suspendre un contexte qui porte une vidéo affichée                                                                                                            | —                                                            | C      |
| changer de langue coupe ou désynchronise                     | bascule de piste à chaud non fiable dans hls.js                                                                                                              | relancer le lecteur sur le bon rendu ; choisir par langue, jamais par index                                                                                             | —                                                            | C      |
| après une longue pause, le direct ne reprend plus            | le lecteur a cessé de relire le manifeste, et les segments qu'il connaît ont été retirés                                                                     | à la reprise, recharger le manifeste (ou le lecteur)                                                                                                                    | —                                                            | C      |
| le direct attend avant de démarrer, ou se bloque             | liste de moins de trois durées cibles ; `EXTINF` au-delà de la durée cible ; manifeste réécrit sur place                                                     | `-hls_list_size` suffisant, `-hls_flags temp_file` (RFC 8216 §6.2.1, §6.3.3)                                                                                            | `hls-check.mjs --live 2`                                     | N      |

## Désentrelacer au client (GPU)

Quand le serveur copie la vidéo, c'est le navigateur qui désentrelace : `deinterlace(video, canvas,
onFailure, options)` de `nodefony/media/web/video` (le geste : § 6 du `SKILL.md` ; les options et
l'état : `api.md`). Ce qu'elle fait (**C** : mesurer sur ta cible avant de l'activer) :

- **algorithme** : `bwdif` d'ffmpeg (la structure de yadif, le filtre à trois trames `w3fdif`),
  transposé en shader WebGL 2 (repli WebGL 1), en mode `send_field` : deux images de sortie par
  image source, 50 images/s ;
- **image suivante** : `bwdif` lit l'image précédente, la courante et la suivante. L'attendre coûte
  une image (40 ms) de retard sur le son ; s'en passer supprime le retard et reconstruit moins bien
  la seconde trame des objets fins et rapides ;
- **cadence** : `requestAnimationFrame` pour dessiner, `requestVideoFrameCallback` pour savoir
  quelle image vient d'arriver (une image n'est envoyée au GPU qu'une fois) ; s'il ne vient pas
  (vidéo couverte, moteur qui ne l'appelle pas), reconnaître les images par comparaison de pixels ;
- **flux PAFF reçu trame par trame** (≈ 50 « images »/s dont chacune ne renouvelle qu'une trame) :
  reconnu à la cadence mesurée, la trame fraîche est retrouvée par comparaison des lignes paires
  et impaires (`status().half`) ;
- **repli** : si l'écran ne tient pas deux sorties par image, une seule ; puis `blend`. Si aucune
  image allumée ne sort du GPU, ou si la lecture avance sans image neuve, `onFailure` rend la main
  à la `<video>` ;
- la `<video>` reste dessous et **joue le son**.

`bwdifReference` est l'étalon du calcul, en entiers : sur un plan d'image, il rend les mêmes
octets que `ffmpeg -vf bwdif=mode=send_field` (**R** : rejoué contre ffmpeg, les deux ordres de
trames). Le shader transpose ce calcul ligne pour ligne, mais sur les pixels RVB que le navigateur
livre, chrominance traitée par une variante courte : son rendu dans un navigateur donné est **C**,
à juger à l'écran.

Sur un GPU faible ou non mesuré, ne pas l'activer par défaut : mesurer d'abord (`status().cpuMs`,
`status().rate`).

## HLS de VOD tiré d'un index

Pour relire un enregistrement sans le remuxer : construire le manifeste VOD à partir d'un index
des images clés (temps → octet) — `planSegments` puis `vodPlaylist` —, et servir chaque segment
comme une **plage d'octets** du fichier TS, PAT/PMT recopiés devant (`psiOf` ; RFC 8216 §3.2). Le
segment d'entrée d'un déplacement passe par les réparations ci-dessus (`entryKeys`, `prepareEntry`,
`entrySegment` : le code du § 6 du `SKILL.md`) ; les suivants partent tels quels (et se mettent en
cache). Vérifier le
manifeste produit par `hls-check.mjs`, et le segment d'entrée par `decode-check.mjs --strict`.
