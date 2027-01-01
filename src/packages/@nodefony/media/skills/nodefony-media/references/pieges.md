# Pièges par domaine

> **Maintenance** : vérité courante, jamais un journal. Le `SKILL.md` porte les pièges que tout le
> monde rencontre ; cette page porte ceux d'UN domaine : ouvre la section du tien, pas la page.

## Le son du navigateur — ce qui rate sans un message

La table entière ; le `SKILL.md` n'en garde que les lignes les plus fréquentes.

| Symptôme                                       | Cause                                                                                                                                                                                          | Le geste                                                                                                                                                                                                            |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| silence, aucune erreur                         | source d'une autre origine sans CORS                                                                                                                                                           | `crossOrigin = "anonymous"` AVANT `src` + en-têtes CORS au serveur ; transport `"cors"`                                                                                                                             |
| écran noir avec un lecteur MSE                 | CSP : `media-src` sans `blob:`                                                                                                                                                                 | ajouter `blob:` à `media-src` (un lecteur MSE donne une adresse `blob:` à l'élément)                                                                                                                                |
| muet ou vide en production seulement           | CSP : hôte du flux absent de `media-src` (élément) ou `connect-src` (hls.js)                                                                                                                   | ajouter l'hôte à la directive qui le charge ; lire le refus dans la console (`nodefony-browser`)                                                                                                                    |
| LUFS en `failed`, vumètres en repli            | worklet refusé : page HTTP hors `localhost`, ou CSP qui refuse le module (son fichier `*.processor.js`, sinon `blob:`)                                                                         | servir en HTTPS ; la CSP par défaut du framework (`worker-src 'self' blob:`) le laisse passer, une CSP resserrée peut le refuser — directive à lire dans le refus de la console                                     |
| worklet en WebAssembly refusé                  | CSP : `script-src` à `'strict-dynamic'` sans `'wasm-unsafe-eval'`                                                                                                                              | ajouter `'wasm-unsafe-eval'` à `script-src`                                                                                                                                                                         |
| **image figée** après « activer le son »       | Chrome met en PAUSE une vidéo dont le son est rendu sans geste RÉEL — un `click()` JS, une télécommande virtuelle, un ordre reçu par socket n'en sont pas ; `play()` rejette `NotAllowedError` | `play()` soi-même ; sur `NotAllowedError` : `muted = true`, `play()`, bouton « Activer le son » (`muted = false` puis `play()`, même repli). Jamais `.catch(() => undefined)` ([`lecteur.md`](lecteur.md) « Lire ») |
| `autoplay` posé, rien ne joue                  | le lecteur avale le refus : vidéo en pause, ni erreur ni événement                                                                                                                             | appeler `play()` soi-même quand le son compte                                                                                                                                                                       |
| **l'image se fige**, `paused === false`        | contexte suspendu alors qu'une vidéo y est branchée                                                                                                                                            | ne jamais `suspend()` un contexte qui porte une vidéo affichée ; `release()` seulement quand elle part                                                                                                              |
| élément muet après `release()`                 | `release()` suspend le contexte                                                                                                                                                                | `unlock()` puis `attach()` de nouveau ; pour rendre le son direct sans suspendre : `detach()`                                                                                                                       |
| pas de vumètre avec le lecteur natif           | HLS natif : son hors de portée de Web Audio                                                                                                                                                    | déclarer `"native"`, attraper `native-hls`, afficher sans vumètre                                                                                                                                                   |
| niveau qui bouge quand un compresseur s'insère | `DynamicsCompressorNode` applique un gain de rattrapage non réglable                                                                                                                           | corriger après lui (`trimDb` du préréglage) et MESURER la courbe, ne pas la supposer                                                                                                                                |
| clic à l'insertion d'un compresseur            | `DynamicsCompressorNode` : pré-retard de 6 ms, puis le son d'un coup                                                                                                                           | un fondu d'entrée qui attend ~20 ms après l'insertion                                                                                                                                                               |
| vumètre droit muet sur une source mono         | un `ChannelSplitter` (interprétation `discrete`) ne remplit que la gauche                                                                                                                      | devant lui, un `GainNode` `channelCount: 2`, `explicit`, `speakers` (les points de mesure de la lib le font)                                                                                                        |
| une source balancée monte du côté visé         | `StereoPannerNode` sur une stéréo : jusqu'à +6 dB du côté visé (+5,5 dB à `pan(0.7)`)                                                                                                          | le savoir avant de régler (`channel.pan`) : compenser au fader, et mesurer ([`outils.md`](outils.md))                                                                                                               |

- **Ne déduis jamais casque ou haut-parleurs du libellé d'un périphérique** : illisible sans
  permission micro, et faux. C'est un réglage de l'utilisateur.
- **L'écoute ne demande jamais le micro.** Un mode contrôle qui appelle `getUserMedia` est faux —
  y compris par `revealDevices()`, qui OUVRE le micro un instant pour montrer les appareils :
  seulement sur demande explicite de l'utilisateur. Ouvrir le micro fait aussi basculer un casque
  Bluetooth en **mode appel** (16 kHz mono, son « au loin », trous) tant qu'il reste ouvert : pour
  une console, prendre le micro intégré comme entrée système, pas celui du casque.
- **Une sortie Bluetooth a sa latence** (150 à 300 ms, **supposé**, non mesuré) : un mix envoyé à
  deux sorties ne s'entend pas au même instant sur les deux.
- **Avant d'accuser le lecteur, écoute un décodage ffmpeg de la source** ([`outils.md`](outils.md)) : un son abîmé
  l'est souvent dès la source.
- **WebAssembly dans un worklet** : UNE instance par `AudioWorkletGlobalScope`, partagée par les
  processeurs. Chaque instance réserve ~10 Go d'adresses virtuelles : une cinquantaine épuise un
  espace d'adresses de 39 bits (512 Go, courant sur ARM 64 bits) — erreur de mémoire.
- **`SharedArrayBuffer`** exige une page isolée (`crossOriginIsolated` : en-têtes COOP et COEP,
  à activer dans `@nodefony/security`, pas actifs par défaut). Effets **supposés**, à vérifier :
  les ressources tierces sans `Cross-Origin-Resource-Policy` sont coupées, et une fenêtre de
  connexion tierce (OAuth) perd `window.opener`.
- **Multipiste** (plusieurs `AudioBufferSourceNode` à jouer ensemble) : tous démarrés au MÊME
  `when` ; une piste plus courte se complète de silence, sinon `loopEnd` coupe sur la plus courte.
- **Un MP4 fragmenté dont un `traf` texte remonte loin derrière l'image fige VLC 3.0** (« buffer
  deadlock », mesuré) : `createMp4Capture` écrit les phrases au fil des fragments, `maxS` au plus.

**Dans un composant** (Svelte, Vue, React) : le service vit dans un **module**, pas dans le
composant — il survit aux changements d'écran. Le composant appelle `unlock()` dans son gestionnaire
de clic, `attach()` quand l'élément a sa source, `detach()` au démontage, et se désabonne
(`media.subscribe` et `media.meters.subscribe` rendent chacun de quoi le faire). Les niveaux
arrivent par `media.meters.subscribe` et se dessinent dans un canvas (`createMeterPainter`) :
jamais un état réactif mis à jour à chaque image. Profils, à passer à
`composeMedia(kernel, { profile })` : `FULL_PROFILE` (défaut), `LITE_PROFILE` (petite machine),
`CALM_PROFILE` (`prefers-reduced-motion`).

- **Un texte qui change à chaque image coûte une mise en page** : chiffres d'un vumètre
  (~450 changements par seconde mesurés), LUFS (~23 par seconde). Texte rafraîchi au plus
  4 fois par seconde, dans des boîtes de taille fixe ; couleurs du thème lues une fois
  (`readTheme`), pas à chaque image ; le bloc des vumètres en `isolation: isolate`.
- **Spatialisation** (placement, dispositions, fenêtre) et **conteneurs** (PCM, FLAC, amorçage,
  ordre des canaux, échantillons-vues, sous-titres) : leurs pièges sont dans
  [`pieges.md`](pieges.md) — à lire avant d'y toucher.
- **Mélangeur d'images et son qui suit l'image** : l'état n'arrive PAS à chaque image (un AUTO,
  un fondu au noir : leur départ et leur fin) — lire `positionAt(state, mixer.now())`, jamais
  `state.position` comme « maintenant » ; un AUTO à la position 0 est déjà une transition ;
  animer un pupitre en CSS depuis l'état reçu. Détail et autres pièges :
  [`pieges.md`](pieges.md) « Mélangeur d'images ».
- **Sorties vers un écran** : une fenêtre par geste (la seconde est refusée, `blocked`) ; le plein
  écran demande un clic DANS la fenêtre (elle affiche la consigne) ; sans Window Management
  (Safari, Firefox) la fenêtre se glisse à la main, ce n'est pas une erreur ; le son vers l'écran
  lui-même n'est pas calé ; un flux d'images à soi FERME chaque image. Détail :
  [`pieges.md`](pieges.md) « Sorties vers un écran ».
- **Démontage** : `disconnect()` d'un câble absent lève `InvalidAccessError` et interrompt la
  suite du démontage. Retirer par les méthodes de la lib (`removeChannel`, `remove()`,
  `dispose()`), idempotentes ; ne pas débrancher ses nœuds à la main.
- **Rechargement à chaud (HMR) en développement** : sorties et session sont perdues, et l'ancien
  contexte garde le périphérique audio. Après une modification du module média : rechargement
  complet de la page, puis un nouveau geste.

## Service, console et sorties son — les règles que le compilateur ne dit pas

- **Ne crée jamais ton propre `AudioContext`.** Un élément n'a qu'UNE
  `MediaElementAudioSourceNode` dans toute sa vie : un second contexte le rend muet pour le
  premier. Le contexte de la page est `media.audio.engine.session.context`.
- **`null` est obligatoire sans kernel** (`composeMedia()` ne compile pas, ADR-0007 D7 : un
  kernel oublié ferait un second service, donc un second contexte). **`composeMedia(null)` crée
  un service NEUF à chaque appel** (rien ne le retient) :
  l'appeler une fois, dans un module partagé (`export const media = composeMedia(null)`), sinon
  deux `AudioContext`. Et `await media.audio.close()` en quittant : aucun `onTerminate` ne le fait.
  Avec un kernel, `composeMedia(kernel)` rend toujours le même et le ferme avec le kernel.
- **`engine.graph` vaut `null` avant le premier `unlock()`** : `createConsole(graph)` se construit
  DANS le geste, après `unlock()`, jamais au chargement du module.
- **Une seule horloge à l'échantillon : la sortie du contexte.** Un retour sur des canaux de la carte
  (`destination: { kind: "context", channels }`) est calé sur le programme ; un flux joué par un
  `<audio>` vers un autre appareil ne l'est pas (`output.aligned === false` : l'afficher). Un canal
  de la carte n'a qu'un maître : l'écoute tient les siens (`console.cardChannels`), et `listen` est
  refusé si le nouveau mode en prend un qu'un retour tient.
- **Une sortie en flux est MONO par défaut** (`addOutput`, `createMixMinus`) : demander
  `format: "stereo"` pour un mix. Son `.stream` vaut `null` hors temps réel
  (`OfflineAudioContext`).
- **`output.output` est un point STABLE** : le même nœud tant que la sortie existe, quels que
  soient `delay(ms)` et `listen` — une dérivation (spectre, enregistreur) y reste branchée. Il
  n'est posé qu'à la première lecture (un `GainNode` en dérivation, hors du chemin de la sortie) :
  le lire UNE fois et garder le nœud, ne pas le lire « pour voir ». Quand le retard ou le mode du
  programme change, il passe de l'ancien chemin au nouveau en fondu (un creux de 80 ms, pas de clic).
- **Le casque de la régie est une SORTIE, pas un mode** quand la salle est en enceintes :
  `addOutput(id, { source: "monitor", format: "binaural", destination: { kind: "stream" }, decoder })`.
  Ne pas passer la console en `listen({ mode: "binaural" })` pour écouter au casque : la salle
  recevrait le binaural. Son `.stream` se joue dans un `<audio>` (`setSinkId` vers le casque) :
  un autre appareil, donc NON calé à l'échantillon sur la salle (ADR D25, décision 4). Le LFE n'y
  est pas (omis par défaut) : afficher le témoin `lfeUnrendered`, et offrir `lfe(db)` pour le replier.
- **Les points de mesure à worklet sont asynchrones et peuvent lever** (`createLoudnessTap`,
  `createVoiceActivityTap`, `createPeakBank`) : `await`, et un `try` qui laisse l'écran vivre sans
  la mesure (contexte non sécurisé, table ci-dessus).
- **Les libellés de piste par défaut sont en français** (`trackLabel` : « Français », « Version
  originale », « Audiodescription ») et `trackRole` tient `fra` pour la piste principale : dans une
  autre langue d'interface, fournir `label` et décider du rôle toi-même.
- **`<nodefony-player>` ne lance rien sans l'attribut `autoplay`** (`createPlayer`, lui, part par
  défaut) — et avec `autoplay`, un refus du navigateur est avalé : quand le son compte, appeler
  `play()` soi-même ([`lecteur.md`](lecteur.md) « Lire »).
- **Changer de langue bascule à chaud** (`setAudioTrack`) : l'image continue, le son se coupe
  ~0,4 s (hls.js vide son tampon son : pas de fondu) ; hls.js seulement — le HLS natif garde la
  piste par défaut du manifeste. Revenir **en direct** sur une langue déjà écoutée figeait l'image
  (défaut de hls.js 1.7.4) : le moteur le contourne ; à la main, voir [`video.md`](video.md)
  « hls.js à la main ».

## Spatialisation

Détail : [`api/web-spatial.md`](api/web-spatial.md) (`…/web/spatial`, `…/web/spatial/ui`).

- **Une source 5.1 ou 7.1 non déclarée est une stéréo mal faite** : sans `layout`, la tranche
  est stéréo et le navigateur réduit les canaux à sa façon. Déclarer `layout: "5.1" | "7.1"`,
  dans l'ordre de la lib (`SPEAKER_LAYOUTS`) ; un fichier dont l'ordre n'est pas établi reste
  un nombre de canaux — ne pas le nommer à la main sur une supposition.
- **Une tranche multicanale refuse balance, mono, nuit et diffusion** (`MediaPolicyError`
  `channels`) : lire `allows()` pour griser le bouton. La nuit n'existe pas encore à N canaux
  (un compresseur lié demande un `AudioWorklet`).
- **5.1 ou 7.1 sans la sortie qui va avec** : `listen("speakers")` lève `SpatialError`
  `channels` si `destination.maxChannelCount` ne suffit pas — jamais un repli silencieux. Lire
  `maxChannelCount` d'abord : il vaut ce que le système déclare pour la sortie (un ampli en HDMI
  compris).
- **Le binaural est pour un casque, et c'est le mode du master** : `listen({ mode: "binaural" })`
  rend tout le master pour deux oreilles. Envoyé aux haut-parleurs d'une salle, il sonne coloré
  et sans effet ; le dire à l'écran (l'application de référence affiche « CASQUE SEULEMENT »
  sur le master). Auxiliaires, N-1, solo, flux et enregistrement restent en stéréo. Pour un
  casque de régie PENDANT que la salle joue en 5.1 ou 7.1, ce n'est pas ce mode : c'est une
  sortie `format: "binaural"` (enceintes virtuelles, ADR D25), qui laisse le master aux enceintes.
- **Le décodeur se charge à la demande** : `await import("…/web/spatial/ku100")` au premier
  passage au casque, jamais au démarrage (15,3 Ko gzip). Un échec de chargement : rester dans le
  mode en cours et le dire ; `listen` sans `decoder` ni décodeur en service lève
  `SpatialError` `option` sans rien changer.
- **Rien de non linéaire sur le bus casque** : ses 18 canaux ne sont pas des haut-parleurs. Un
  compresseur, un limiteur, un vumètre de sonie se posent sur `masterOutput` (après le
  décodeur), jamais sur `master.output`. Ne pas renvoyer un même signal par le direct ET par
  une voix placée : 1,27 ms d'écart, un peigne vers 394 Hz.
- **Une source plus proche que 1 m s'élargit sur les enceintes** (D23, ITU-R BS.2127
  §7.3.8.2.1) : à 0,3 m elle occupe déjà plusieurs enceintes, au centre toute la salle, à
  puissance égale. C'est la norme, pas un défaut ; pour une source ponctuelle, la laisser à la
  distance de référence ou au-delà.
- **L'envoi LFE n'est pas le bass management** (D24) : il ajoute le grave d'UNE tranche au
  caisson ; renvoyer le grave de tout le mix au caisson, c'est l'ampli (enceintes « small »).
  Ne pas ajouter les +10 dB de la lecture : la restitution les met (BS.775), d'où −10 dB
  proposés. Et un `Q` de passe-bas Web Audio est en dB : Butterworth = −3,01, pas 0,707.
- **Une part `diffuse` retarde sa tranche de 255 échantillons** (5,3 ms à 48 kHz, D23 bis) :
  ne pas envoyer le même signal par une tranche diffuse et par une autre (peigne). Et ses
  attaques s'étalent sur 512 échantillons : le diffus est pour une ambiance (pluie, foule),
  pas pour une voix ni une batterie. Déclarer `diffuse` dès la place : l'ajouter plus tard
  change d'étage (fondu croisé).
- **La hauteur ne s'entend pas sous 30° sur un 5.1/7.1** : la norme garde la source sur sa
  paire jusqu'aux copies de la couche à 30°, puis l'étale. Un survol se règle donc au-dessus
  de 30° ; une disposition sans tour complet (une paire seule) ignore hauteur et étendue.
- **Au-delà du 5.1, le navigateur ne sait pas mélanger** : les bus multicanaux sont en
  `channelInterpretation = "discrete"`. Ne pas brancher un nœud à soi entre deux sans le
  régler pareil.
- **L'enregistrement et les flux restent stéréo**, et ce n'est pas un repli : ils prennent le
  jumeau stéréo du bus (`twin`), le mix tel qu'il sonnerait en mode stéréo. Les places 3D ne
  sont pas dans le fichier : l'enregistrement de scène n'est pas livré.
- **Une tranche placée n'écoute plus sa balance** : `pan(v)` y devient
  `place({ azimuth: asin(v) })`, l'arrière replié sur l'avant. Restaurer une place par
  `place(state.position)`, jamais par `pan(state.pan)`.
- **Sans `spatial: consolePlacement`**, la console reste stéréo : `place`, `diffuse` et
  `listen` autre que `"stereo"` lèvent `MediaGraphError` `unsupported`. C'est voulu (le poids
  du placement n'est chargé que si on l'injecte).
- **La fenêtre de placement ne touche pas au son** : elle rend un `patch` à `onPlace`, et c'est
  l'application qui appelle `place`. Une place passe par `setPosition`, jamais par
  `setSources` (qui refait les vignettes). Au changement de densité d'écran, rappeler
  `resize()`.
- **Le pointeur d'abord** : glisser à la souris, au trackpad, au doigt ; le double-clic et le
  clavier sont des raccourcis. Poser des boutons visibles pour `front()` et `undo()`. Pointeur
  imprécis (télécommande gyroscopique) : `grabRadius` et `snapDegrees`.
- **Des touches à l'application** (télécommande prise par sa navigation) : `ui.step(axe,

signe)`, jamais `stepPlacement`puis`place`à la main — sans quoi ni rond pointillé ni
   `undo()`. Un geste de pas se clôt après `stepPauseMs` (1500 ms) sans pas.

- **Son focus à elle** : la navigation de l'application porte le focus sur le palet →
  `ui.showFocus(true)` ; compter sur `canvas.focus()` ne montre rien sans `:focus-visible`.
- **« Parle »** : `ui.setActive(id, on)` dans le `onChange` du témoin de parole, au
  changement ; jamais une boucle par image, jamais un détecteur de plus pour la fenêtre.
- **Palets confondus** : un nom par groupe (« Basse +10 »), chaque palet à sa place. N'écarter
  ni ne réécrire les noms soi-même : qui est là se lit dans `aria-valuetext` ou
  `ui.painter.crowd(frame, i)`.

## Conteneurs

Détail : [`api/web-container.md`](api/web-container.md).

- **Le PCM ne passe pas par `AudioDecoder`** : dans Chrome 158, décoder du `pcm-s24` puis
  lire l'`AudioData` (`copyTo`, f32 comme format natif) **bloque le fil principal** de la page
  (mesuré le 2026-12-11). Le PCM n'a rien à décompresser : convertir ses octets soi-même.
- **Chrome lit le FLAC, il ne l'écrit pas** : `AudioEncoder` refuse `flac` (mesuré, 44,1 à
  96 kHz). Le décodage, lui, est sans perte en 2, 6 et 8 canaux, 16 et 24 bits.
- **La fin d'un fichier n'est pas sa durée** : `durationS` est celle du film (`mvhd`) ; la
  dernière image finit à `endS` (la dernière MONTRÉE plus sa durée, pas la dernière décodée :
  images B), et le son le plus long arrête l'horloge. Replier sur `durationTicks − startTicks`
  tombe 2 images trop tôt sur un fragmenté de ffmpeg (aucun `elst`) ou un montage de deux
  entrées (mesuré le 2026-12-20). Une sortie calée se pose sur `contextTimeAt(endS)`, qui vaut NaN
  pendant un saut : l'état dit encore `playing` alors que l'horloge du fichier ne court pas.
- **L'amorçage n'est pas appliqué** : `track.delay.primingFrames` (Opus, AAC) est rendu, à
  l'appelant de jeter ces trames — sinon le son est décalé et commence par un clic.
- **L'ordre des canaux est celui du fichier** (`track.channelOrder`), jamais réordonné : un
  5.1 FLAC met les surrounds en arrière (`BL BR`), le 5.1 de la lib en latéral (`SL SR`).
- **Un échantillon lu est une vue** sur la fenêtre de lecture (256 Kio) : le garder retient la
  fenêtre entière ; `slice()` ce qui doit durer. À l'écriture, l'inverse : les octets sont lus
  à la fermeture du fragment, ne pas réutiliser le tampon avant.
- **L'extension ne compte pas** : seul le début du fichier décide (`signature` sinon).
- **Une piste muette bloque toute la lecture MSE** : un lecteur de navigateur ne joue un
  passage que si CHAQUE piste y a des données ; un trou d'image fige l'image ET le son, et
  hls.js revient au début. Une prise ne laisse donc jamais la vidéo se taire :
  `createMp4Capture` répète la dernière image toutes les `HOLD_S` (0,5 s) au battement du
  son, et le compte (`repeatedFrames`, qui croît = image figée : à montrer). Causes
  vues : fenêtre cachée ou recouverte (Chrome bride les rappels d'image et les minuteurs,
  pas le worklet audio), flux qui cale, lecture en pause.
- **Les bornes d'un segment se mesurent sur l'avancée** (le plus récent instant reçu, toutes
  pistes), jamais sur `dts + durée` : une image tenue longtemps arrive avec une durée
  démesurée (vu : 72 s) et ferait annoncer 12-18 s pour 1 s de son (RFC 8216 §4.3.3.1
  violé). `ChunkedMuxer` coupe aussi un morceau sans image clé à `segmentSeconds` +
  `SEGMENT_SLACK`.
- **Le manifeste d'un direct change d'un coup** (RFC 8216 §6.2.1 ; ffmpeg :
  `-hls_flags temp_file`). Un stockage qui ne remplace pas un fichier (effacer puis
  redéposer) laisse un instant SANS manifeste : 404, `levelLoadError` de hls.js. Le serveur
  qui reçoit `segmentRecorder` tient alors le manifeste en mémoire pendant la prise, le sert
  lui-même et ne le recopie sur le stockage que de loin en loin et à la fin — ce qui évite
  aussi de réécrire une liste qui grandit à chaque segment.
- **Sans `writeAt`** (cible qui ne revient pas en arrière : flux réseau), la durée totale du
  fichier fragmenté reste inconnue des lecteurs qui ne lisent que l'en-tête.
- **Sous-titres en `sbtl` par défaut** : QuickTime ne propose que lui ; `textHandler: "text"`
  pour la norme 3GPP stricte. Phrases par `textSamples()` : chevauchement → `order`.
- **Safari 27.2, `AudioEncoder` AAC** : sa `description` est le descripteur ES ENTIER
  (ISO/IEC 14496-1, étiquette 0x03), pas l'AudioSpecificConfig que demande le registre AAC de
  WebCodecs. Écrite telle quelle, le fichier se lit « 22 050 Hz, 0 canal » et ffmpeg refuse le
  son. L'écrivain MP4 la réduit à son `DecoderSpecificInfo` (`audioSpecificConfig`, mesuré le
  2026-12-12).

## Capture

Détail : [`api/web-capture.md`](api/web-capture.md).

- **Safari 27.2, `expectedDisplayTime`** d'une `<video>` MSE : sur une AUTRE horloge, en retard
  de 110 375 089 ms sur l'instant du rappel (WICG video-rvfc §2.2 le veut sur celle de
  `performance.now()`). Une prise qui datait l'image par lui l'écartait : la prise n'avait que
  sa première image, tenue. La date est refusée à plus d'1 s de l'instant du rappel
  (`shownAt`, mesuré le 2026-12-12 ; une `<video>` de canvas, elle, est juste).
- **Safari 27.2, son d'une `<video>` MSE dans Web Audio** : `createMediaElementSource` y rend
  un SILENCE ABSOLU (−180 dB, mesuré le 2026-12-12 sur une page nue : hls.js, `MediaSource`) —
  et l'élément continue de jouer vers les haut-parleurs : on l'entend, la console ne le reçoit
  pas, une prise est muette. Un MP4 ordinaire (même origine) passe (−23 à −29 dB). Connu :
  WebKit bugs 266922, 256445, 180696 (non corrigé à cette version). `numberOfOutputs: 0` d'un
  worklet n'y est pour rien (vérifié : traité).
  **Remède** (2026-12-13) : ne pas passer par l'élément — `hlsAudioFeed` (un `hlsAttach`)
  recopie les octets de son qu'hls.js ajoute au tampon, `openLiveAudio` les décode et les cale
  sur l'image ; l'élément est rendu muet. Mesuré : sortie du pont −22 à −38 dB TV qui joue,
  −180 dB en pause ; prise Safari TV seule −30 à −36 dB, −91 dB en pause. Le choisir par
  réglage de l'application (WebKit), pas par défaut partout : dans Chrome, l'horloge d'une
  `<video>` MSE muette fait des marches d'une image (40 ms) que le pont doit rattraper.
  **Un panneau de son ouvert en cours de lecture** (2026-12-30) : `hlsAudioRelay` garde
  l'initialisation et les derniers ajouts, et `createPlayerAudio.attach(video, "mse", sound)`
  met ce son dans la tranche. Mesuré dans Safari 27.2 : barres vivantes, 0 image perdue sur
  20 s, son retrouvé après un changement de chaîne.
- **Panneau dans un lecteur de téléphone** : ouvert DANS le lecteur, il est coupé et son bouton
  de fermeture part avec le défilement. Une feuille en bas de l'écran, dans la couche du dessus
  (`popover="manual"`), en-tête hors de la zone qui défile, et le ✕ en `flex: none` : à 320 px,
  une mesure trop large le poussait dehors.
- **Safari 27, `texImage2D(video)` peut livrer une image VIDE alors que `readyState` vaut 4** (HLS
  natif, surtout quand la page se recharge et que la vidéo reste en pause). La prendre donne du
  noir, et une taille impossible à mesurer : le canvas restait à la taille annoncée, d'où une
  bande noire à droite d'une source 1440 × 1080. `deinterlace` ne prend jamais une image vide :
  il la redemande au rafraîchissement suivant. Contrôle : `livePlayer.mjs`, champ « cadrage ».
- **Safari 27, `video.seekable` finit à l'infini** avant la première liste d'un direct : un retard
  calculé dessus vaut `Infinity` ; l'adaptateur natif rend alors `null`.
- **Safari 27.2, `new VideoFrame(video)` d'une source anamorphosée** (HD 1440 × 1080, points
  4:3) : l'image sort affichée 1440 × 1080, SANS le rapport d'aspect, quand l'élément dit
  `videoWidth` 1920 (mesuré le 2026-12-13). Tout code qui compare la taille affichée de l'image à
  celle de l'élément croit à un changement de taille. La prise redessinait ainsi CHAQUE image
  dans un `OffscreenCanvas` (55 ms l'image dans Safari, plus que les 40 ms d'une image : 17 à
  20 images/s, 17 à 205 sautées par prise) et l'écrasait entre deux bandes noires
  (`cropdetect` : `crop=1080:1080:180:0`). Remède : donner la taille affichée de l'élément,
  `new VideoFrame(video, { displayWidth: video.videoWidth, displayHeight: video.videoHeight })`
  (W3C WebCodecs §9.4.2 le permet ; Safari la respecte, points inchangés) — après : 25
  images/s au Worker, accusé en 2 ms, 0 sautée, image pleine.

## Mélangeur d'images

Détail : [`api/web-mixer.md`](api/web-mixer.md).

- **Le bord d'un calque tombe sur un point PAIR** : en 4:2:0 un échantillon de couleur couvre
  2 × 2 points ; un bord impair mêle les couleurs de deux cases. La norme ne le demande que pour
  l'origine du rectangle visible d'une image `I420` (W3C WebCodecs § 9.9 : « MUST be even ») ; le
  même raisonnement est appliqué ici aux cases. L'arrondi se fait une fois, au rendu
  (`web/mixer/place.ts`), à la taille réelle, sur les BORDS et non les tailles : deux cases
  voisines partagent le leur, ni trait noir ni recouvrement. Un bord bouge donc d'un point au plus
  (3,5 % de 1280 : 44, pas 44,8). Ne pas arrondir avant, dans une disposition.
- **Changer de disposition par une transition demande DEUX noms** : `compose` sur le nom déjà à
  l'antenne la change d'un coup. Alterner deux noms.
- **Safari dit « tainted » une `<video>` dont le flux n'a pas encore d'image** : `srcObject`
  posé, `readyState` 0 → `new VideoFrame(video)` lève `SecurityError` (« Video element is
  tainted »), là où la norme veut `InvalidStateError` (WebCodecs §9.4.2 : l'utilisabilité, étape
  1, AVANT l'origine, étape 2). Sans flux : `InvalidStateError` ; une fois l'image là : rien
  (Safari 27.2, mesuré le 2026-12-17). `fromTrack` (webcam, partage d'écran) crée sa `<video>`
  et la confie aussitôt : elle était refusée en `origin`, et l'application perdait TOUT le
  master image. Remède : aucun jugement d'origine tant que `readyState < HAVE_CURRENT_DATA` ;
  et côté application, une source refusée est dite sans fermer le mélangeur.
- **Safari date l'image d'un flux en direct sur l'horloge de la MACHINE** : une `<video>` qui
  montre une piste de visio (`srcObject`, boucle WebRTC — la webcam passe par le même lecteur,
  non mesurée) rend `new VideoFrame(video).timestamp` = 760 012 238 000 µs (le temps depuis le
  démarrage du Mac) quand son rappel d'image dit `mediaTime` 0 et `currentTime` 0,06 (Safari
  27.2, mesuré le 2026-12-22 ; `presentedFrames`, lui, compte juste). Datée de l'écart des
  deux, l'image partait 8,8 JOURS dans l'avenir : le secours la croyait toujours fraîche, et
  comme aucune sortie ne recule, l'antenne se FIGEAIT sur sa dernière image dès qu'on la
  quittait (CUT, MIX), sans défaut, l'état disant la bonne source — constaté chez l'auteur.
  Remèdes : l'instant du rappel ne sert que s'il est sur la ligne des instants de l'image
  (`JUMP_S`, `engine/frames`) ; et le cœur date de son arrivée toute image « vue maintenant »
  datée à plus d'1 s dans l'avenir (`FUTURE_MS`). Banc : `run.mjs frozen`.
  Ce que Safari 27.2 donne, par sorte de `<video>` (même mesure) : MSE — `timestamp` =
  `mediaTime` ; fichier — `timestamp` 0, `mediaTime` juste ; `captureStream()` d'un canvas —
  les DEUX à 0 (la lib n'en tirait qu'UNE image, puis « figée » : chaque image comptée par
  `presentedFrames` passe maintenant, datée de l'instant où elle est vue) ; piste de visio —
  ci-dessus. Dans les quatre, `expectedDisplayTime` est sur l'horloge de la machine.
- **Le rappel d'image d'une `<video>` SURVIT à un rechargement et à la page cachée** (Safari
  27.2, mesuré le 2026-12-22, pour ne plus le soupçonner) : un `requestVideoFrameCallback` posé
  sur un élément SANS source (`readyState` 0), puis `src` d'un `MediaSource` neuf — il part
  (93 images en 4 s) ; posé puis `removeAttribute("src")`, `load()`, source neuve — il part ;
  source remplacée en lecture, page visible ou cachée — il continue. Une `<video>` MSE qui a
  du son non muet joue et rappelle page cachée ; une `<video>` MUETTE (celle d'une webcam, un
  fichier) est mise en PAUSE par Safari dès que la page est cachée (onglet derrière, fenêtre
  recouverte) et relancée par lui au retour (`pause` puis `play`, sans geste : aucun `play()`
  à faire). Le mélangeur la dit figée à 2 s, cause `hidden` (`IMixer.cause`). Au banc, une
  fenêtre en plein écran devant celle de Safari suffit : 0 image/s, 6 passages sur 6 le
  2026-12-30 — lire `pageHidden`, `videos[].paused` et `faults` du banc `inset` avant de
  soupçonner le mélangeur (`run.mjs --safari --front` tient la fenêtre devant).
- **Muette et cachée, une `<video>` en pause n'a pas perdu sa lecture** : Chrome aussi la
  suspend, pour l'énergie. Le chien de garde du lecteur la relançait : elle jouait un instant, la
  source se disait prête, puis tout s'arrêtait. Il attend donc le retour de la page quand la
  vidéo est muette ; avec du son, il redemande tout de suite (2026-12-31, banc « onglet caché »
  de `clientMediaSourceHlsChrome`).
- **Page cachée, le mélangeur ne tient sa cadence que dans son Worker** : 25 sorties/s cachée
  comme visible (Safari 27.2, la page jouant du son, banc `hidden`, 2026-12-30). Rendu sur
  place (`worker: false`, ou Worker refusé : `inWorker` faux), le minuteur de la page est bridé :
  1 sortie/s.
- **Safari affame les minuteurs d'un Worker qui dépasse sa case** : deux sources canvas 1080p dont
  un calque, 36 ms de dessin et 13 ms de sortie par image de 40 ms — le fil ne fait plus que ses
  messages, un `setInterval` de 40 ms y part 70 fois au lieu de 300 (Safari 27.2, banc `inset`,
  2026-12-31). Le fondu au noir, l'AUTO ne partaient plus, sans défaut ni erreur : les images, elles,
  continuaient de sortir. Remède (`web/mixer/core.ts`, `frame`) : une image qui arrive bat le tic en
  retard d'une demi-case. Toute horloge d'un Worker qui reçoit des images doit avancer avec elles.
- **En passage direct, l'antenne quittée garde sa dernière image** (jamais envoyée au GPU : un
  AUTO de retour part d'elle, pas du noir) — jusqu'à l'image suivante de cette source (une par
  seconde hors de l'image), qui rafraîchit sa texture et la libère. Avant le 2026-12-30 elle
  restait ouverte tant que la source ne revenait pas à l'antenne : une `VideoFrame`, donc un
  tampon de décodeur, par source quittée (essai `clientMediaMixer`, « l'antenne quittée »).
- **Firefox remet à l'échelle sur le processeur une image à pixels non carrés** : une
  `VideoFrame` dont la taille affichée n'est pas celle de ses points (1440 × 1080 affichée en
  1920 — toute la HD anamorphosée, et toute image prise avec `displayWidth`) coûte 25 à 27 ms
  par `texImage2D`, contre 0,1 ms à pixels carrés (Firefox 162, Mac Intel, 2026-12-30, banc
  `run.mjs upload`). Deux images à l'antenne dont une anamorphosée : 15 images/s, un AUTO à 11.
  Remède (`web/mixer/gl.ts`) : l'envoyer sous une enveloppe à la taille de ses POINTS
  (`new VideoFrame(f, { displayWidth: visibleRect.width, displayHeight: visibleRect.height })`,
  fermée aussitôt — la même ressource, aucune copie), le dessin l'étire déjà : 0,1 ms, 24,8
  images/s. Chrome 159 et Safari 27.2 : aucun écart aux pixels, aucun coût. Une image TOURNÉE
  (`rotation`, Chrome 159 : `displayWidth` et `displayHeight` échangés ; Firefox 162 ne l'a
  pas) n'est pas ré-enveloppée. Ne PAS chercher du côté de `ImageBitmap` (16 + 17 ms) ni de
  `copyTo` (63 ms en RGBA ; pas de plans : l'image d'une `<video>` y est `BGRX`).
- **Firefox relit le canvas WebGL en 26 à 28 ms** (1080p, `new VideoFrame(canvas)` ; `readPixels`
  25 ms, `createImageBitmap` 29 ms ; 0,1 ms dans Chrome, 13 ms dans Safari) : c'est la sortie du
  mélangeur dès qu'il dessine, quoi qu'il dessine. Ni `alpha`, ni `preserveDrawingBuffer`, ni
  `transferToImageBitmap` n'y changent rien. Le passage direct n'en paie rien.
- **Safari tue la page qui encode une image enveloppée deux fois à des dates différentes** :
  une image d'une `<video>`, `new VideoFrame(f, { timestamp: t1 })` puis `new VideoFrame(…, {

timestamp: t2 })`avec`t2 ≠ t1`(même d'1 µs), puis`VideoEncoder.encode()`→ le processus de
    rendu tombe (SIGILL dans`SharedVideoFrameWriter::writeBuffer`, Safari 27.2, 2026-12-13 ; [WebKit #335907](https://bugs.webkit.org/show_bug.cgi?id=335907)). Une
    seule enveloppe, deux à la même date, ou `clone()`passent. L'enregistreur enveloppe chaque
    image pour la dater : lui donner une image d'origine ou un`clone()`. Le passage direct du
    mélangeur fait `clone()`— à garder même corrigé :`clone()`ne coûte rien.
    Le même arrêt frappe une image du canvas de la PAGE créée avec une date non nulle, puis
    enveloppée à une autre (dès la première image, 2026-12-31) ; créée avec`timestamp: 0`, ou
    tirée d'un `OffscreenCanvas` de Worker, elle passe : le mélangeur date 0 toute image dessinée.

- **Safari sert les messages d'un `MessagePort` en dernier** : dans un Worker chargé, l'accusé d'une
  image arrive jusqu'à 1 s après son envoi, alors que l'image elle-même est reçue en 10 ms. Une
  limite « 3 images sans accusé » coupait l'envoi par paquets ; à 6 (`PIPE_IN_FLIGHT`), plus rien
  n'est perdu.
- **Safari envoie un canvas filmé (`captureStream`) au GPU en 11 à 14 ms** par image, contre 1 ms
  pour une vraie vidéo : quatre canvas en composition, à l'antenne et en PRÊT, saturent le Worker
  (prise à 5 images/s). Avec quatre vidéos, environ 19 images/s (Mac Intel, 2026-12-31).
- **Safari envoie au GPU des plans à ZÉRO** pour une `VideoFrame` I420 ou NV12 faite d'octets :
  `texImage2D` rend un vert sombre (0, 77, 0), sans erreur GL ; RGBA, et le détour par un canvas
  2D, sont justes (Safari 27.2, mesuré le 2027-01-01 ; les images décodées ne sont pas touchées).
  Le mélangeur l'essaie une fois par fil et détourne l'I420 (`web/mixer/gl.ts`). Une image NV12
  faite d'octets à soi n'est pas détournée : la donner en I420 ou en RGBA.
- **Firefox ne montre pas ce qu'un Worker dessine si l'on relit un point** (`readPixels`) du même
  canvas transféré avant la fin du dessin (Firefox 162, 2027-01-01) : relire dans un contexte à part.
- **Safari ignore `transfer` à la construction** (`new VideoFrame(buffer, { transfer })`) : il
  copie. Chrome prend le tampon.
- **Safari relit le canvas** à `new VideoFrame(canvas)` : 9 à 13 ms par image à 1080p ; Chrome
  la laisse sur le GPU (0,1 ms). D'où le passage direct dès qu'une source seule est à
  l'antenne, et aucune sortie tirée sans abonné.
- **Une `ImageBitmap` d'une `<video>` peut être PÉRIMÉE** et ralentit le dessin suivant (5 →
  25 ms) : le mélangeur prend des `VideoFrame`.
- **Le `timestamp` d'une image de sortie n'est pas sa date** : en passage direct, c'est celui de
  la source. La date est `at`, donnée à part (`subscribe`, `pipe`).
- **Mesurer** sans la barre de développement de Nodefony (elle anime un fond sans fin : le fil
  GPU triple) et sans autre navigateur ouvert sur une page animée (le GPU est partagé) —
  `consoleTake.mjs --no-debugbar --trace 4`.
- **L'état n'arrive PAS à chaque image** (ADR D18, critère 7) : un AUTO, un fondu au noir
  n'envoient que leur départ et leur fin. `state.position` et `state.black` sont ceux de
  l'instant de l'état — lus tels quels pendant un AUTO, un levier reste figé au départ et un
  compteur ne bouge pas. Maintenant : `positionAt(state, mixer.now())`,
  `blackAt(state, mixer.now())` ; `mixer.tally`, `share`, `afvGain` lisent déjà à
  `now()`. Au repos, `black` vaut exactement 0 ou 1 (l'état d'arrivée).
- **Un AUTO à la position 0 est déjà une transition** : son état de départ porte
  `position = 0` (ou `autoFrom`). Tester `position > 0` seul rate tout l'AUTO jusqu'à la
  prise (témoin, « A → B », source « seule à l'antenne », image voulue d'une source).
  Tester `state.auto` (ou `!Number.isNaN(state.autoSince)` sur une vue) ET `position`.
- **Les instants de l'état sont sur l'horloge des gestes**, pas sur `performance.now()`,
  `Date.now()` ni `currentTime` : le temps de régie une fois `clock` reçu, l'horloge du
  système avant. Toujours `mixer.now()` ; vers le contexte audio : régie − `offsetS`
  (`IRegie`). Un `IFollowSource` écrit à la main doit donner ce `now()`.
- **Animer un pupitre** (T-bar, voyants, compte à rebours) : en CSS, à partir de l'état
  reçu — jamais `requestAnimationFrame` ni un état réactif mis à jour à chaque image. Une
  `@keyframes` sur toute la course, `animation-delay` NÉGATIF calculé à `now()`, et
  l'élément REMONTÉ à chaque état reçu (un `{#key}` sur l'objet calculé) : changer le délai
  d'une animation qui tourne la décale (son départ ne bouge pas : le temps compte deux fois),
  et une `transition` ne joue pas au montage (un onglet ouvert pendant un AUTO). Le levier
  en `transform` (unités `cqh` de sa fente), joué par le compositeur ; un compte à rebours
  par `@property --left <integer>` animé et `counter()` / `mod()` (vérifié Chrome 159 ;
  Safari à vérifier).
- **Une tranche menée par `followImage` ne se règle pas à la main** : `channel.afv(g)` posé
  par l'application est ignoré du suivi (il ne renvoie que ce qui change pour LUI) et le
  gain reste faux jusqu'au geste suivant. Passer par `follow.set(id, false)` (le son revient
  à 1), puis la régler. Le fader, lui, n'est jamais touché par le suivi.
- **Le son qui suit l'image a QUATRE limites voulues** (ADR D18, F7 ; validées par l'auteur le
  2026-12-21). Avant de chercher un défaut, voir si le symptôme est l'une d'elles :
  - _le son d'une coupe armée arrive ~20 ms après l'image_, quand la coupe tombe PENDANT un
    AUTO ou un fondu au noir : elle n'est pas posée d'avance (une marche ne tient pas dans les
    65 points d'une courbe) ; l'état de son départ la fait, avec l'avance `afvLead`
    (`max(20 ms, baseLatency + 256 / sampleRate)`). L'image, elle, coupe sur sa case ;
  - _une petite marche de gain_ quand on coupe un AUTO en route : au plus pente × avance / 2
    (≈ 0,8 % pour un AUTO d'une seconde, ≈ 0,07 dB) — la courbe était posée en avance de
    `currentTime` ;
  - _un geste armé lointain suivi un peu tard par le son, onglet caché, surtout sous Safari_ :
    un geste armé n'est posé que 2 s avant son départ (`AFV_HORIZON_S`), par un minuteur de
    page. Safari bride ce minuteur à ~1 s une fois l'onglet caché, même quand la page joue du
    son (banc `clock`, 2026-12-21) : ça tient dans les 2 s ; minuteur manqué, l'état du
    départ pose la courbe depuis maintenant + avance — juste, plus à l'échantillon ;
  - _le nœud AFV absent du graphe_ (`graph.dump()`) : il est débranché quand il revient au repos
    à 1, rebranché au geste suivant ; une tranche à l'antenne ou qui ne suit pas n'en paie rien.
- **Deux gestes à moins de 10 ms l'un de l'autre** marquent le son : la rampe d'une coupe
  (τ = 10 ms) interrompue tôt laisse une marche jusqu'à 0,16 (banc `afvChrome.mts`) ; à
  plus d'une image d'écart, 0,03 au plus. Aucune régie ne le fait ; un script de test, si.
- **`VideoDecoder.decodeQueueSize` ne borne rien dans Chrome** : il reste à 0, le décodeur
  prend tout ce qu'on lui donne et garde des images pour les réordonner (mesuré, Chrome 159).
  Borner un tampon d'images décodées sur lui le fait déborder — et « la plus ancienne cède »
  jette alors la prochaine image due (une image sautée toutes les 70 environ). Compter soi-même
  ce qui est entré et pas encore rendu (`web/container/video.ts`).
- **Une image « donnée à son instant » par un minuteur de page arrive APRÈS le tic de sa
  case** (minuteur en retard de 0,6 ms en médiane, 11 ms au pire, puis un message) : pendant
  une transition, la case dessine l'image d'avant. Une source qui connaît ses images d'avance
  les DONNE d'avance, avec l'instant du contexte audio (`push(frame, at, contextS)`) ; le
  mélangeur les garde. Ne jamais corriger cela par une case de marge ou un seuil.
- **Passer les QUATRE nombres d'`onLine` à `mixer.clock`** : sans le dernier (`offsetS`), l'image d'un
  fichier retombe sur sa date (un relevé d'horloge), plus sur l'instant de son son.
- **Comparer deux instants de régie** : jamais avec `===` ni 1 µs de jeu — un instant né d'un
  compte d'échantillons est arrondi à 20,8 µs (48 kHz). `INSTANT_EPS` (0,1 ms, `switcher`),
  le même partout : deux tolérances différentes font une course à la frontière.
- **Un fichier calé à mi-case de la régie** (lancé à un instant quelconque) : au départ d'un
  AUTO la sortie passe de sa grille aux cases de la régie — une image répétée, une fois ; une
  prise calée sur sa fin tombe à la case suivante (une demi-case). C'est la conception (ADR
  D18, « Deux grilles »). LANCER part sur une case : rien de tel.
- **Une image qui doit tomber sur UNE case ne se pousse pas sur un minuteur** (le flash d'une
  amorce, un carton à l'heure) : un minuteur du Worker a sa gigue, un message entre fils aussi.
  La donner d'AVANCE avec son instant de régie — le mélangeur la sert à sa case
  (`countdownSource` le fait ; une source à soi : `push(frame, at, contextS)`).
- **« La source existe » n'est pas « la source donnera une image »** : avant d'armer une coupe
  vers une source (un décompte), vérifier qu'elle a DONNÉ une image (`stats().received[id]`)
  et qu'elle n'est pas dite figée (`fault(id)`). Une webcam qui ne démarre pas existe.
- **Un geste à la main déborde TOUS les gestes armés** (`overridden`) : un rendez-vous qui
  doit tenir (un décompte pendant que le direct continue) se réarme à cette fin-là — et pas
  à `void` (un refus qui reviendrait bouclerait).
- **Un minuteur ne connaît pas le temps de régie** : `setTimeout` compte sur l'horloge du
  système, un instant de régie sur celle du son — elles s'écartent (et Safari rappelle un
  minuteur jusqu'à 1 ms trop tôt). Un minuteur qui doit agir « à partir de tel instant de
  régie » relit `now()` à son rappel et, en avance, attend le reste. Sinon l'action est
  sautée sans bruit (mesuré : un fichier jamais préroulé, 2 à 3 passages sur 5 sous Safari).
- **Un geste armé se range par NOM** (`IMixer.arm`) : deux fichiers, deux noms ; sinon
  l'armement de l'un remplace celui de l'autre, et fermer l'un désarme l'autre.
- **Un `AudioBufferSourceNode` ne part qu'une fois** : un blip par décompte, c'est un nœud
  par décompte (le tampon, lui, est fait une fois). L'annuler : `stop()` avant son départ.

## Sources générées — mire, PLUGE, son d'alignement, bruits, amorce

Détail : [`api/generate.md`](api/generate.md) (ADR média, D19).

- **La mire n'est exacte que SEULE à l'antenne** (passage direct, codes intacts jusqu'à
  l'encodeur). Dans un fondu, une mise à l'échelle ou une incrustation, elle est recomposée :
  ne pas la juger là. Et l'encodeur H.264 matériel de Chrome sur macOS, après une image RGB,
  écrêtait le sous-noir des images I420 suivantes (ticket Chromium 598655800) : `web/capture`
  ouvre un encodeur neuf au changement — un encodeur à soi doit faire de même.
- **Image et son de la mire : UNE tranche** `broadcast` (un signal d'alignement ne se retouche
  pas), fader à 0 dB (le master lit le niveau d'alignement), le son qui suit l'image. Séparer
  l'image de son son la déstabilise.
- **Le son de la mire suit le master** : stéréo → R 49, 5.1 → BLITS, 7.1 → la séquence UER.
  Un autre son est une autre disposition, donc une AUTRE tranche : `removeChannel` puis
  `addChannel(id, { …, layout })`, ses réglages reposés (fader, mute, solo, affectations),
  l'ancien son arrêté APRÈS le fondu des câbles (8 τ ≈ 80 ms ; 250 ms dans l'app). Un tampon à
  N voies est dans l'ordre de la lib (D14) : la tranche DÉCLARE sa `layout`. BLITS hors 5.1 :
  `GenerateError` `option`.
- **Changer de niveau ne recalcule rien** : le tampon est calculé une fois (crête R 68 ; bruit à
  `ALIGNMENT_RMS_DBFS`), le niveau est un `GainNode` derrière lui (`SMPTE_RP155_CREST /

EBU_R68_CREST`; un bruit :`10^(Δ/20)`), en `setTargetAtTime` τ 10 ms — un gain linéaire
garde la forme et le facteur de crête, et le son ne coupe pas.

- **Un bruit pèse** : 2^19 points de FFT inverse, ≈ 2 Mo par voie, un instant de calcul.
  Le garder par (couleur, fréquence d'échantillonnage) ; charger `media/generate` par
  `import()` au premier branchement (une console qui n'en branche aucun n'en paie rien) ; un
  second clic pendant le calcul ne doit pas en faire deux.
- **Un bruit arrive COUPÉ** : tranche `music` mono, mute à l'arrivée, envoyée vers UNE enceinte
  (placement, balance) avant d'ouvrir — un bruit rose sur toute la salle d'un coup n'aide à
  rien régler.
- **Le PLUGE est une image seule** : aucune tranche son.
- **Une vignette** de la mire ou du PLUGE : `new VideoFrame(img.data, { format, codedWidth,
codedHeight, layout: [...img.layout], colorSpace, timestamp: 0 })`, `drawImage` dans un
  canvas 2D (le navigateur convertit en BT.709), `close()` dans un `finally`.

## Appareils de capture, changement en direct

Détail : [`api/web.md`](api/web.md), « Changer de micro ou de caméra en direct » (`Devices`, `AudioGraph.replaceInput`).

- **Safari ne tient qu'UNE capture par type** : ouvrir un 2ᵉ micro termine ou coupe le premier
  — celui qui est à l'antenne (WebKit bugs 179964, 235713, 180748). `exclusiveCapture()` le
  dit : n'y ouvrir aucun candidat (ni vumètre, ni écoute), prendre directement — le son se
  coupe un instant. Ne pas en faire un `if (Safari)` dans l'application : la lib décide.
- **Ouvrir un micro Bluetooth dégrade le casque** : il passe en profil mains libres (16 kHz ou
  moins, `inputQuality().telephone`), son écoute comprise. Jamais d'ouverture d'office pour un
  vumètre : à la demande (« Tester »). `bluetooth` vient du nom (indice de Chrome, aucune
  norme) : un faux négatif est possible, `telephone` se lit sur la piste une fois ouverte.
- **Chrome ouvre `"default"`** quand on demande l'appareil par défaut : `getSettings().deviceId`
  vaut `"default"`, que les listes de la lib ne montrent pas (pseudo-appareil). Retrouver
  l'appareil réel par `deviceOf(piste, devices)` (même `groupId`, Media Capture §9.3) ;
  introuvable : montrer la piste elle-même, pas « aucun micro ».
- **Sans permission, les listes sont vides ou anonymes** (`hidden`, §9.2.2) : Chrome cache les
  appareils eux-mêmes. Ne pas en conclure qu'il n'y a pas de caméra.
- **Arrêter l'ancienne entrée APRÈS `await replaceInput()`** : avant, le fondu part d'un silence
  (un trou de 30 ms). Le fondu en temps réel est rendu sur la date du contexte, la promesse
  tombe une fois la nouvelle entrée branchée en direct et les gains retirés.
- **`stop()` ne déclenche pas `ended`** (Media Capture §4.3.1.2) : un écouteur `ended` posé sur
  l'ancienne piste ne se déclenchera donc pas au changement — mais il la retient. Le retirer
  (`removeEventListener`) avant `stop()` ; le poser sur la nouvelle.
- **Hors ligne, `replaceInput` laisse ses deux gains** (à 0 et 1 au bout du fondu) : il n'y a pas
  d'horloge murale pour les retirer. Sans effet sur le son ; ne pas compter les nœuds d'un rendu
  hors ligne après un changement.
- **`audition` passe par le solo** : en `setSoloRoute("speakers")`, la régie quitte le master le
  temps de l'écoute, comme un PFL. Pour écouter un candidat sans priver la salle : solo
  `separate` et une sortie casque.
- **Un candidat écouté puis pris** : `audition(null)` d'abord, puis `replaceInput` avec le MÊME
  flux (pas de réouverture : un 2ᵉ `getUserMedia` du même appareil est un 2ᵉ capteur sous
  certains systèmes). Le flux change de propriétaire : celui qui ferme le dialogue ne l'arrête
  plus.
- **Un retour sur la carte n'est PAS l'écoute de la régie** (`destination: { kind: "context",

channels }`, ADR D25 étape 3) : il sort droit sur ses canaux. Le `dim`, le mute et le solo des
    haut-parleurs ne le touchent pas, ni `speakerPatch`(ses canaux sont ceux de la carte, pas ceux
    de la baie). Son seul niveau : son`fader`et son`mute`.

- **`patch` et `speakerPatch` ont des sens inverses** : `patch([1, 2, 0, …])` envoie le canal 0 sur la
  prise 1 ; `speakerPatch([1, 2, 0, …])` met le canal 1 sur la prise 0. Un échange de deux canaux
  ne montre pas l'erreur : essayer avec un cycle de trois.
- **Changer de mode d'écoute avec des retours ouverts** : `listen("5.1")` prend les canaux 0 à 5.
  Un retour posé sur le canal 2 le fait refuser (`unsupported`, rien ne change) : retirer le
  retour, changer de mode, le rouvrir plus haut. Lire `console.cardChannels` avant de proposer
  des canaux.
- **Une carte qui n'a pas les canaux** : `ctx.destination.maxChannelCount` vaut 2 sur une sortie
  stéréo — tout retour sur la carte y est refusé. Réunir plusieurs appareils en un relève du
  système (périphérique agrégé), pas de la lib. Sans cela : une sortie `stream` jouée par un
  `<audio>`, non calée (`aligned === false`).
- **Non vérifié sur une carte réelle** : le graphe est prouvé hors ligne (canaux, échantillon,
  refus, mémoire). Écouter sur la carte visée avant un direct : un navigateur peut brasser une
  destination « discrete » autrement que prévu.

## Sources de la console

Détail : [`api/web-sources.md`](api/web-sources.md) (ADR média, D26).

- **`prepare()` avant le geste** : `open` sans lui attend le code du pilote, le geste expire, et le
  navigateur refuse le micro, le partage ou le son.
- **Un micro entre FERMÉ** : `openStrip(…, { closed: true })`. Vumètre d'entrée allumé et master
  muet, c'est voulu (larsen) : ouvrir le fader.
- **Une radio muette dans Safari** : un `<audio>` sans fin n'y donne que du silence à Web Audio,
  même origine comprise. `sound: "auto"` décode alors le flux ; l'hôte doit être dans
  `connect-src` ET autoriser la lecture (CORS).
- **Lâcher n'est pas fermer** : `strip.close()` rend la tranche, pas la source. La fermer quand
  `holders(source)` est vide, sinon le micro ou la place du boîtier reste pris.
- **Partage d'écran, « Timeout starting video source »** : ordinateur trop chargé, ou autorisation
  du système en attente. Demander une image plus petite n'y change rien (mesuré).

## Lecteur embarqué d'un site

Détail : [`api/web-sources.md`](api/web-sources.md), `embedDriver` (ADR média, D28).

- **Capturer l'onglet de la console avec le lecteur dedans** ramène le son de la console dans la
  capture, même avec `restrictOwnAudio` (mesuré). D'où la scène : une page à part, le lecteur seul.
- **Le son d'un onglet arrive abîmé par défaut** : mono, filtré par l'annulation d'écho (15 kHz à
  −11 dB, mesuré). Demander `echoCancellation`, `noiseSuppression`, `autoGainControl` à faux et
  `suppressLocalAudioPlayback` — sans ce dernier, le son a 277 ms de retard au lieu de 43.
- **Un Chrome lancé muet (`--mute-audio`) capture du silence**, sans erreur.
- **Un Chrome sans écran refuse un départ en cours de vidéo** (`start` : erreur 5 du lecteur), alors qu'une
  fenêtre visible le lit. Vérifier ce cas avec une fenêtre.
- **Une fenêtre par geste** : `prepare()` avant, `open` dans le clic ; deux ouvertures dans le
  même geste, la seconde est bloquée (`denied`, `blocked`).
- **La demande de partage part de la page qui est DEVANT** : c'est la scène qui la fait, dans son
  propre clic. Depuis une page derrière : `InvalidStateError`.
- **Rien par-dessus le lecteur** dans la page de scène : pas de barre d'outils de développement,
  pas de bandeau. Ce qui est posé dessus part dans l'image, et les sites l'interdisent.
- **YouTube, erreur 153** : le cadre n'a pas envoyé l'adresse de la page. Une page servie en
  `Referrer-Policy: no-referrer` doit poser `referrerpolicy="strict-origin-when-cross-origin"`
  sur le cadre ; le fournisseur le fait.
- **`frame-src`** : la page de scène n'autorise que les `frameOrigins` de ses fournisseurs. Le
  script de pilotage du site, chargé par un script signé, passe par `'strict-dynamic'`.
- **Le partage arrêté ferme la source** : elle ne se reprend pas seule, il faut le geste.
- **Les conditions du site** (`restrictionsOf`) : la lib les expose, l'application les applique.
  Une tranche `broadcast` n'empêche pas d'enregistrer le master.

## Sorties vers un écran

Détail : [`api/web-screens.md`](api/web-screens.md) (ADR média, D25, étape 4).

- **Une fenêtre par geste** : Chrome n'ouvre qu'UNE fenêtre par geste de la personne ; la
  seconde est refusée (`ScreenError` `blocked`), sauf si le site est autorisé à ouvrir des
  fenêtres. Une sortie par clic. Constaté au banc (Chrome sans écran).
- **Le plein écran demande un clic DANS la fenêtre** : demandé depuis la page de la régie, il
  est refusé le plus souvent. La fenêtre affiche la consigne (`hint` : `click`) ; ne pas la
  masquer. `requestFullscreen({ screen })` est une préférence (W3C Window Management §3.5).
- **Sans Window Management** (Safari, Firefox), ou permission refusée : pas de liste d'écrans,
  la fenêtre s'ouvre sur l'écran de la régie, `hint` vaut `drag`. Ce n'est pas une erreur :
  lire `placementFault`, proposer la sortie quand même.
- **`openScreens()` dans un geste** : il demande la permission « window-management » (§3.7).
  Hors d'un geste, le navigateur peut refuser sans rien montrer.
- **Un écran débranché ne ferme rien** : `output.lost` passe à vrai et les abonnés sont
  prévenus. C'est une alarme à montrer ; la fenêtre revient sur un autre écran, au gré du
  système.
- **Aucune API ne relie un écran à son appareil audio** : le `sinkId` se choisit dans
  `enumerateDevices()`, par la personne. Ne jamais le brancher d'office : un son de programme
  dans le mauvais appareil est l'erreur à ne pas faire.
- **Le son vers l'écran lui-même n'est PAS calé** (`route: "screen"`, `aligned === false`) :
  un autre quartz que la carte. Le caler à l'échantillon exige des canaux de la carte
  (`route: "card"`).
- **`calibrate` ne mesure rien** : il prend l'écart MESURÉ à l'écran (un appareil de mesure,
  ou le réglage à l'œil sur l'amorce puis `calibrate(0)`). Aucune API ne donne la latence d'un
  écran. Un retard changé à la main ensuite déplace `sync` d'autant.
- **Un abonné d'un `IFrameFeed` FERME chaque image** (`frame.close()`), même celle qu'il ne
  montre pas : une `VideoFrame` tient un tampon du décodeur ou du GPU. La lib le fait pour ses
  vues ; un abonné à soi doit le faire.
- **`generatedFeed` se ferme à part** : fermer la sortie ne ferme pas le flux (il peut servir
  plusieurs écrans). `feed.close()` rend l'image tenue et les réveils d'une amorce.
- **`video.feed` n'est pas `video.image`** : `image` va au mélangeur (une seule
  destination, images données d'avance) ; `feed` va aux écrans (autant d'abonnés qu'on veut,
  images données à leur instant). Ne pas donner `image` à deux mélangeurs pour « copier »
  l'image : le second prend la place du premier.
- **L'image seule n'a pas les titres ni les transitions** : c'est l'image de la source. Ce qui
  doit porter l'habillage passe par l'antenne (`mixer.output`).
- **Une amorce seule n'est pas sur les cases de la régie** : chaque image part à son instant
  par un minuteur de la page, puis au rafraîchissement de l'écran. Pour mesurer un calage
  (flash et blip), préférer l'amorce à l'antenne, datée par le mélangeur.
- **`{ kind: "video" }` coûte selon le navigateur** : `captureStream()` là où il existe
  (aucun dessin de la lib) ; ailleurs un dessin par image montrée, qui s'arrête quand la page
  de la régie est cachée (l'écran garde sa dernière image). Coût de `captureStream()` sur un
  direct : non mesuré.
- **Le conteneur d'une grille doit avoir une hauteur** : `mountGrid` prend 100 % de son
  conteneur ; dans un élément sans hauteur, la grille ne se voit pas.
- **Le témoin d'un nom libre n'a pas de style** : `tally(id, "speaking")` pose la classe
  `nf-tally-speaking`, rien de plus ; seuls `program` et `preview` ont une règle fournie.
  Le nom doit être un nom de classe (sans espace).
- **Non vérifié** : aucun second écran au banc (placement réel, plein écran sur un écran
  externe), Safari, N écrans à la fois sur une petite machine. À constater sur le matériel
  visé avant un direct.

## Entrer dans un direct diffusé

GOP ouvert, image I non IDR. Détail : [`lecteur.md`](lecteur.md) (ADR lecteur, amendement du 2026-12-30).

- **Une image clé peut être lue DEUX fois, mémoire non vide.** Chrome 159 sur un Mac Intel :
  VideoToolbox refuse le 1080i MBAFF au premier essai, à chaque fois (« video decoder fallback
  after initial decode error »), et FFmpeg prend la suite ; le saut de départ lui fait relire
  l'image clé. Une réparation juste pour une mémoire vide ne suffit pas. Contrôle :
  `entryKeys.mjs` avec `NF_TWICE=1` ; le journal du décodeur, `NF_LOG=1` ([`outils.md`](outils.md)).
- **Une MMCO sans effet n'est pas neutre** : elle remplace la fenêtre glissante (§8.2.5.3), donc
  plus rien ne sort de la mémoire. « number of reference frames (0+5) exceeds max (4) » dit cela.
- **« illegal short term buffer state » sous `NF_TWICE=1`** vient de l'essai (la même image deux
  fois), pas de la réparation : 27 clés, 0 refus sur 648 dans Chrome.
- **Un segment porte plusieurs images clés et une seule est réparée** : tout départ ailleurs
  (position visée, son en retard sur l'image, rattrapage du direct, saut dans le tampon) finit en
  refus de décodage. Vider AVANT de se déplacer, puis redemander ; après, Chrome décode déjà.
- **Des images perdues juste après l'image clé** (le 2026-12-30) : `frame_num` saute de 6 à 12 au
  départ d'une réception, compteurs TS intacts (le multiplexeur les a refaits). Le décodeur comble
  le trou à sa façon : réparer cette clé la faisait refuser 12 fois sur 12, la laisser aller à la
  clé suivante, jamais. `planEntry` refuse une entrée où `frame_num` ne suit pas (§7.4.3,
  §8.2.5.2). Un corpus pris en régime établi ne contient pas ce cas : enregistrer aussi des
  DÉPARTS (`v_00000.ts` d'un relais neuf), et garder toute clé qui échoue.
- **Un tirage au sort ment sur un défaut rare** : 0 refus sur 40 ouvertures, puis 1 sur 150.
  Passer TOUTES les clés d'un long enregistrement, répéter les suspectes (un refus à 1 sur 20 ne
  vient pas au premier essai), et toujours avec un témoin : des clés saines et l'ancienne version
  (`NF_MEDIA=`). Fixer le critère avant l'essai.
- **Un refus peut venir de la réception** : comparer à `ffmpeg -v warning` sur le même endroit et
  à `NF_RAW=1`. Une clé abîmée fait échouer toutes les entrées dont le segment la contient.
- **Un banc qui rend `{}` ou aucune image n'a rien prouvé** : page pas prête, ou lecture partie
  au-delà d'une 2e image clé. Compter les images, pas seulement les erreurs.
- **`BUFFER_FLUSHED` n'est pas toujours LE vidage demandé** : hls.js vide aussi le son (langue) et
  des images (qualité). Comparer `type`, `start` et `end` avant de se déplacer. Forcé au banc : 2
  refus sur 48 sans ce contrôle, 0 avec.

## `IByteSource.read(offset, length)`

**`IByteSource.read(offset, length)`** : le second nombre est une LONGUEUR, pas une fin. Un appel
écrit `(from, to)` compile, et les premières plages passent (au début du fichier, les deux se
valent presque) ; plus loin, la source refuse (HTTP 416) ou rend trop peu. Tester une plage au
MILIEU du fichier.

## L'image décodée page cachée

Détail : [`api/web-container.md`](api/web-container.md), `openLiveVideo` (ADR média, D27 ; le 2026-12-30).

- **Chrome ramène les minuteurs d'une page cachée à un par seconde** — ceux d'un Worker non. Ce
  qui date ou nourrit des images passe par `createWake`, jamais par `setTimeout` nu.
- **Un décodeur muet n'est pas un décodeur en panne** : avec 4 images données et plus de 4 gardées
  pour les réordonner (images B), WebCodecs ne rend rien, sans erreur. `videoLane` le voit par son
  minuteur : le réveiller dès l'ouverture (`lane.wake()`), pas à la première image.
- **Un repli qui marche cache la panne** : 25 images/s à l'écran, 0 décodée par la lib — l'image
  de l'élément tenait. Compter ce que le DÉCODEUR rend (« décodées par la lib » de
  `tvImage.mjs`), pas ce qui sort.
- **`kind: "container"` sort une source du secours** du mélangeur : à garder pour un fichier.
- **Une fenêtre recouverte est cachée** : au banc, `--disable-backgrounding-occluded-windows` et
  `Page.bringToFront`, et toujours écrire `document.hidden` à côté du chiffre.
- **Compter les images DIFFÉRENTES sur le temps ÉCOULÉ**, pas les rappels sur la durée demandée :
  sans quoi une image répétée passe pour de la fluidité (27 images/s d'un flux à 25).

## Un AudioWorklet débranché tourne toujours

**Un AudioWorklet débranché tourne toujours** (banc `run.mjs worklet`, 2026-12-31) : tant que
`process` rend `true`, il est appelé à chaque bloc, nœud débranché ou non (Chrome 159, Safari
27.2, Firefox 162 : 1,00 appel par bloc) — vingt inserts posés puis retirés, vingt traitements
qui tournent jusqu'à la fin du contexte. Et rendre `false` « quand il n'y a pas d'entrée » le tue :
Chrome et Safari ne le rappellent JAMAIS, même rebranché (son à 0), ni s'il est né avant son
branchement ; Firefox, si. Donc : `true` toute sa vie, puis un message « stop » à la fermeture,
après lequel il rend `false`.

## Deux rampes d'un même croisement se donnent au même instant, et un peu d'avance

**Deux rampes d'un même croisement se donnent au même instant, et un peu d'avance** : deux
`setTargetAtTime` à `currentTime`, l'un après l'autre, tombent parfois dans deux blocs de son. La
somme direct + traité allait de 0,92 à 1,08 dans Safari 27.2 et descendait à 0,91 dans Chrome 159
(aucun clic : une bosse douce, que seul le niveau dit). Lire l'heure UNE fois, viser 20 ms plus tard
(`rampAt`, `console/inserts.ts`). Reste, dans Safari, un écart
d'un bloc (± 0,5 dB, sans clic) sur 4 passages de 61 bascules sur 32 — cause non établie ; un seul
signal qui mène les deux gains l'exclurait par construction (non essayé).

## Un compresseur, un limiteur à soi

Détail : [`api/web-console.md`](api/web-console.md), `loadDynamics` (le 2026-12-30).

- **Borner les échantillons ne borne pas le son** : un 12 kHz à 48 kHz, écrêté à −1 dBFS, sort
  à +2 dBTP. Mesurer la crête vraie (UIT-R BS.1770-4, annexe 2), et la recalculer dans le TEST
  avec les coefficients de la norme, pas avec le code essayé.
- **Le gain doit avoir FINI de descendre sur tous les échantillons de l'interpolateur** (12), pas
  sur la seule crête : ces 9 échantillons de plus dans le retard font passer le dépassement
  sous 0,00001 dB, cherché sur 21 000 signaux.
- **Une somme glissante de flottants dérive** : le gain ne revient plus à 1. Des entiers
  (2⁻³⁰) rendent le repos exact, et « identique sous le seuil » se teste à l'égalité.
- **Un signal d'essai coupé net fait une crête** à la coupure : finir sur un bloc entier.
- **Une page `<dialog>` modale couvre tout** : une fenêtre ouverte depuis elle s'affiche
  derrière. La fermer après avoir lu ce dont le geste a besoin : sa vue part avec elle.

## Le retard des inserts est rattrapé

Détail : [`api/web-console.md`](api/web-console.md), les inserts (le 2026-12-31 ; ADR socle et kits, § 3.2).

- **Un fondu entre deux retards creuse le son** : les deux versions du même son s'annulent en route
  (−11 à −20 dB, clic × 9 à × 26). Faire glisser TOUTES les lignes ensemble, en droite, du même
  départ à la même arrivée. Une ligne qui glisse seule fait un peigne ; un glissement interrompu
  aussi : le suivant part à l'arrivée du précédent.
- **Le contourné doit attendre autant que le traité**, sinon comparer les deux déplace tout le mix.
- **Un câble posé vers un point plus en retard** sonne tout de suite ; les autres le rejoignent en
  glissant (1 à 2 s de décalage). Un envoi à −∞ compte comme un câble. La borne de 100 ms n'est
  refusée qu'à la pose d'un insert : un câblage qui la dépasse ensuite s'arrête à 100 ms.
- **Une tranche en direct dans un sous-groupe mêlé attend avec lui.** Deux retours qui se croisent
  comptent pour zéro. La commande d'une atténuation (ducking) n'est pas alignée : au plus 100 ms
  d'écart, 5 avec un limiteur, contre 150 ms de descente.
- **Un programme protégé (`broadcast`) peut recevoir ce retard**, et lui seul : ni gain, ni
  traitement.
- **`node-web-audio-api` se trompe** quand une ligne à retard change de nombre de canaux en marche
  (passage en 5.1 : un canal claque) ; Chrome y est exact (−180 dB). Essayer ce passage dans un
  navigateur.
- **Une fin de fondu se lit sur l'horloge du contexte**, pas par un `setTimeout` seul : sous charge,
  le son prend du retard sur la montre et l'on débranche un fondu à −48 dB. Et ce qui part à la fin
  d'un glissement part un peu APRÈS : 1 ms trop tôt, c'est une marche.
- **Changer un câble n'est pas atomique dans Chrome** : `connect` puis `disconnect` dans la même
  tâche laissent parfois passer un bloc où les deux sonnent (1 à 9 fois sur 10 900 échanges, Chrome
  159, mesuré sans la lib). Cela vaut pour tout le graphe, pas pour les inserts seuls. Le seul
  remède sûr est un croisement de deux gains programmé dans le moteur ; ici, un seul câble change
  par geste, le reste est posé avant.
- **Mesurer les fuites** : compter les nœuds après `gc()` (Chrome, `--js-flags=--expose-gc`).

## Une sortie refaite laisse passer une bouffée

**Une sortie refaite laisse passer une bouffée** : `addOutput` puis `fader` ou `mute` part de
0 dB (crête 0 dBFS, 34,5 ms au-dessus de -60 dBFS, mesuré hors ligne le 2026-12-30). Donner
`faderDb` et `muted` à l'ouverture.

## Un appareil de sortie perdu

`watchOutputs` (ADR média, D25).

- **Rien ne lève** : un `<audio>` dont l'appareil part continue de jouer dans le vide (Audio
  Output Devices API §2.1.1) et reprend seul au retour (§2.1.2). Seule la liste le dit :
  `devicechange`, puis `enumerateDevices()` (Media Capture and Streams §9.2, §9.3).
- **Le contexte, lui, s'arrête et ne repart pas seul** : `error`, puis `statechange` vers
  `suspended` (Web Audio §1.2.2, §2.8). Un `statechange` seul peut être un simple `setSinkId`,
  qui suspend puis relance (§1.2.3) : attendre avant d'alarmer.
- **Une liste cachée n'est pas une perte** : sans permission, les appareils n'y sont pas.
- **`paintLedMeter` en mono lit DEUX crêtes** et garde la plus forte : d'un tableau d'une seule
  case il lit `NaN`, et le vumètre reste éteint sans erreur.
