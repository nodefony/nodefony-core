---
adr: 35
title: "@nodefony/media/web/player — un lecteur de streaming générique, sans framework, et son Web Component"
lang: fr
navTitle: Lecteur vidéo générique
date: 2026-12-06
status: accepted
publish: false
deciders: [Christophe CAMENSULI]
tags: [client, media, video, hls, paff, web-component, isomorphisme, release-10]
---

# ADR-0035 — `@nodefony/media/web/player` : un lecteur de streaming générique

> **Le lecteur est né dans une application**, à côté des deux lecteurs qu'il
> remplace ; il vit dans `@nodefony/media/web/player` (epic **#459**). Il
> prolonge la « façade de lecteur » de l'ADR média (D9).
>
> Il s'appuie sur le rapport de veille du 2026-12-06 (version 2),
> [`veille-lecteur-2026-12-06.md`](media/veille-lecteur-2026-12-06.md) : le
> détail, les mesures et toutes les sources y sont. Cet ADR n'en garde que les
> conclusions.

## Statut

**Accepté** par l'auteur le 2026-12-06, recommandations b et d comprises ; c
se tranche pendant le développement.
**Étape 2 faite côté client** (2026-12-07) : le moteur est écrit, testé
sous Node (`web/player/`, 46 tests) et au banc Chrome (12 cas, mesures au
Plan), PAFF compris sur un extrait réel. Le test WebCodecs (e) **échoue** :
le décodeur de secours (f) devient la seule voie de décodage du PAFF côté
client. La lecture du PAFF dans Chrome passe, d'ici là, par la variante du
serveur (étapes 1 et 5).
**Étape 3 faite** (2026-12-07) : `<nodefony-player>` (`web/player/element/`)
est lu par une page HTML sans framework et une page React 19 sans adaptateur ;
clavier, télécommande et axe-core vérifiés au banc Chrome (8 cas).
**Étape 4 faite** (2026-12-07) sur la TV et le Mac, direct et
enregistrements ; restent les enregistrements PAFF (étape 1).
**Essais iPhone** (2026-12-07, iOS 27.2.1, Safari) : direct lu (chaîne
ordinaire et PAFF, en variante désentrelacée par le Pi), son rapide, plein
écran, reprise après pause : bons. L'enregistrement PAFF 1080i **est décodé
mais scintille** : le décodeur de l'iPhone affiche les deux demi-images sans
les fusionner (le défaut que l'application contourne en direct par la SD
désentrelacée) ; pas de variante pour les enregistrements tant que l'étape 1
n'est pas faite. Un zap entre deux chaînes désentrelacées a été refusé
(« une seule à la fois ») : non reproduit avec un seul spectateur, cause à
établir. Second essai, même soir : le zap passe ; la SD désentrelacée
s'affiche **écrasée en 4/3**. Cause mesurée sur le Pi : l'encodeur matériel
n'écrit pas la forme des points (`64:45` à l'entrée, absente à la sortie).
Corrigé dans l'application : la forme lue à l'entrée, apprise par flux
(une relance à la 1re ouverture, comme les langues), est réécrite dans
chaque SPS par le découpeur (`h264_metadata`, recopie) — redimensionner en
points carrés coûtait +31 % de calcul, mesuré. Idem pour les enregistrements
SD préparés.
**Revue indépendante** (2026-12-07, un autre modèle, lecture seule, sur
les 16 commits du jour) : sept défauts importants, vérifiés puis corrigés —
dans la lib, les segments de l'assistant nomment leur source (`v=o`/`v=r` :
le cache du navigateur ne mêle plus copie et variante, une variante prête
en cours de lecture ne change pas la source d'une lecture commencée), et le
relais garde la piste PAFF d'un fMP4 entrelacé même si le premier segment
jugé n'a que des images entières (un « non » rejugé 3 fois, toutes les 4 s) ;
dans l'application, la préparation n'abandonne plus de ffmpeg en échec, n'en
lance qu'une à la fois, garde 2 Gio libres sur la carte SD, et le PAFF du
direct n'est plus relu à chaque liste. Budget `media/server` : 9,66 Ko
(≤ 11). **Restent non mesurés** : le zap pendant une préparation (jusqu'à
2 s avant la pause), l'effet de la préparation sur le kiosque, la console
son et la température du Pi, `keep-frame` sur la TV, le nombre de plages
par segment demandées par la pile d'Apple.
**Étape 5, première livraison** (2026-12-07) : l'assistant serveur
`media/server`, VOD tirée d'un fichier TS ; les enregistrements passent par
lui. **Le relais du direct, livraison 1** (2026-12-07) : `createHlsLiveRelay`,
éprouvé au banc avec de vrais encodeurs ; l'application le branchera
(livraison 2).
**Dernière image gardée** (2026-12-07, D6) : `keep-frame`, plus d'écran
noir au zap, à la reprise ni au déplacement.
**Deux fondements corrigés** (2026-12-07) : le choix du moteur se fait par la
capacité (MSE d'abord), plus par le nom du navigateur (D1) ; la langue change
à chaud, sans relance (D5).
**Décodeur de secours, prototype** (2026-12-07 et 08, f) : les cinq seuils
franchis — décodage identique au natif, 2,3× le temps réel, 374 Ko gzip, son
seul par hls.js 10 min sans erreur, écart image / son de −6 à +14 ms ;
l'écriture du module reste à décider.
Chaque décision porte l'une de ces mentions :

- **[décidé]** : validé par l'auteur, ou tranché par la veille et la mesure, le
  2026-12-06 ;
- **[à mesurer]** : la direction est décidée, une mesure doit confirmer avant
  d'écrire le code ;
- **[à trancher]** : une recommandation est donnée, la décision reste à prendre.

## Contexte

### Deux lecteurs qui ont divergé

L'application d'origine a **deux lecteurs vidéo**, écrits l'un après l'autre,
dans le framework de l'application (Svelte) :

| Capacité                                                | lecteur du direct (1669 lignes)                                                                                   | `RecordingPlayer.svelte` (enregistrements, 291 lignes)                      |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Moteur                                                  | hls.js, ou HLS natif d'Apple                                                                                      | hls.js, ou HLS natif d'Apple                                                |
| Vidéo codée en trames séparées (PAFF)                   | **oui** : variante ré-encodée par le Pi pour Chrome (`wireFlavour`), copie réassemblée (`mergePaffSegment`) sinon | **non** : jamais lue                                                        |
| Désentrelacement WebGL (`deinterlace`)                  | oui, ordre des trames réglable et mémorisé, repli si le GPU échoue                                                | oui, ordre `tff` fixe ; coupé en kiosque                                    |
| Pistes son et langues                                   | oui, mémorisées ; relance du lecteur pour changer de piste (cause invoquée réfutée depuis, D5)                    | non                                                                         |
| Console son (`PlayerAudio`, `createPlayerAudio`)        | oui                                                                                                               | non                                                                         |
| Se déplacer                                             | retour au direct (`liveSyncPosition`)                                                                             | oui : segment d'arrivée réparé par le serveur (`entry=1&at=`), lecteur neuf |
| Reprises                                                | réessais bornés, `recoverMediaError`, bascule de qualité après deux erreurs de décodage, minuteur de calage       | relances bornées (4), puis segment suivant                                  |
| Plein écran, image dans l'image                         | oui (`requestFullscreen`, `webkitEnterFullscreen`, PiP)                                                           | plein écran                                                                 |
| Télécommande, chiffres, balayage tactile, Media Session | oui                                                                                                               | non                                                                         |
| Ouverture du flux                                       | canal SSE (`NodefonySse`) et étapes affichées                                                                     | manifeste VOD direct                                                        |

La détection du HLS natif, le démarrage de hls.js, le branchement du
désentrelaceur et la reprise sur erreur sont **écrits deux fois**, différemment.

### La preuve de la divergence : un enregistrement en trames séparées

Le 2026-12-06, un enregistrement HD 1080i (H.264 High@4.0) reste sur un écran noir dans Chrome. Constaté :

- la chaîne est codée en **trames séparées** : `field_pic_flag = 1` sur toutes
  les tranches, `frame_mbs_only_flag = 0` (même cas qu'une source SD 576i, fixture `paff/field-pictures`) ;
- hls.js découpe une trame par échantillon (20 ms) ; Chrome refuse :
  `PIPELINE_ERROR_DECODE: Failed to send video packet for decoding: {duration=20000 …}`,
  puis `mediaSourceRequiresReset` ;
- le Pi sert pourtant des segments justes : ffmpeg décode le premier, image clé
  en tête ;
- **Safari** (HLS natif, flux TS copié) le lit, mais **le démarrage hésite**.
  Mesuré le 2026-12-06 (Safari 27.2, enregistrement HD 1080i de 12 min, segments de 6,4 s et 4 Mo) :
  première image en **1,8 à 2,4 s** au démarrage, 0,6 à 3,5 s après un saut.
  Safari charge les segments **un par un** (0,45 à 0,77 s chacun, relayés par
  le Pi) et en attend deux avant la première image ; après un saut, il en
  charge parfois trois de trop avant la cible. Juste après `playing`, il
  repasse brièvement par `waiting` (25 à 430 ms), et l'indicateur d'attente du
  lecteur clignote. Il décode sans erreur, et arrive pile sur la cible **sans
  segment d'arrivée réparé**.

Le lecteur du direct contourne ce cas depuis le 2026-11-24 (variante
ré-encodée `hdp`) ; celui des enregistrements n'en a jamais rien su. Ce n'est pas une régression : c'est un
savoir resté dans un seul des deux lecteurs.

### Ce que demande l'auteur

Un lecteur **parfait**, **un seul**, utilisable par toute application Nodefony,
**quel que soit son framework** (React, Vue, Angular, Svelte, HTML sans
framework). Et d'abord : **le direct est sa spécialité**.

## État de l'art (veille du 2026-12-06)

Détail, mesures et sources : rapport de veille, version 2 (voir l'encadré en
tête). Conventions reprises : **[mesuré]** sur un segment PAFF 1080i, **[code lu]**
dans les sources des projets, **[non vérifié]** à prouver avant de s'y appuyer.

### Synthèse

1. **Le paysage a basculé en 2026.** Video.js v10 (disponible le 1er octobre 2026) réécrit et fusionne Video.js, Plyr, Vidstack, Media Chrome et Mux
   Player. Vidstack passe en maintenance « sécurité seule » jusqu'en janvier
   2028 ; Media Chrome « will eventually sunset »
   ([Mux](https://www.mux.com/blog/from-media-chrome-to-video-js-v10-the-evolution-of-html-first-video-players),
   [Video.js](https://videojs.org/blog/videojs-v10-beta-hello-world-again)).
2. **Le socle de streaming reste hls.js 1.7.x** : HLS en direct et LL-HLS,
   transmux TS en worker, Managed Media Source sur iPhone, Apache-2.0, déjà en
   production chez nous. Shaka (5.3) est le second moteur possible, pas le
   socle. Le moteur SPF de Video.js v10 est limité (« CMAF-only, no live ») et
   ne vise pas à remplacer hls.js.
3. **Personne ne traite le PAFF.** Ni hls.js, ni Shaka, ni mux.js ne lisent
   `field_pic_flag` **[code lu]**. Chrome refuse le PAFF en MSE **même avec les
   deux trames fusionnées en un échantillon de 40 ms**, avec ou sans réparation
   des MMCO, décodeur logiciel forcé ou non **[mesuré, Chrome de bureau
   sur macOS ; le kiosque Chromium reçoit déjà la variante ré-encodée pour
   cette raison]**. Son analyseur H.264
   renvoie « Interlaced streams not supported » sur `field_pic_flag = 1`, et ses
   décodeurs matériels refusent tout l'entrelacé
   ([`h264_parser.cc`](https://github.com/chromium/chromium/blob/main/media/parsers/h264_parser.cc),
   [`h264_decoder.cc`](https://github.com/chromium/chromium/blob/main/media/gpu/h264_decoder.cc)).
   Aucun ticket Chromium trouvé sous ce nom ; hls.js a classé un cas voisin en
   « bug in Chrome »
   ([hls.js #7706](https://github.com/video-dev/hls.js/issues/7706)).
4. **WebCodecs** passe très probablement par le même décodeur que MSE dans
   Chrome : à tester (vingt lignes), sans y parier **[non vérifié]**.
5. **Aucun décodeur WebAssembly prêt à l'emploi ne lit le PAFF** : Broadway et
   tinyh264 sont limités au profil Baseline, OpenH264 refuse l'entrelacé,
   ffmpeg.wasm est GPL. La seule voie est de compiler nous-mêmes le décodeur
   `h264` de ffmpeg (LGPL) — celui qui lit déjà ce segment PAFF 1080i. Sur Pi 3, ce
   décodage en 1080i n'est pas crédible ; sur poste de bureau, il est
   plausible, à mesurer.
6. **Les Web Components sont acquis partout** : React 19, Vue, Angular, Svelte
   passent 16/16 des tests de
   [Custom Elements Everywhere](https://custom-elements-everywhere.com/). Leçon
   de Media Chrome : « we'd use less Shadow DOM ». Le **contrat « élément
   média »** (tout élément exposant l'API de `<video>` s'habille par n'importe
   quelle interface) est l'idée commune de Media Chrome et de Video.js v10
   ([media-chrome.org](https://www.media-chrome.org/docs/en/media-element)).

### Le meilleur de chacun

| Lecteur libre                     | Ce qu'il fait mieux que les autres                                                  | Ce qu'on en prend                                                                         |
| --------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **hls.js**                        | Robustesse HLS en direct, LL-HLS, reprise d'erreur, MMS iPhone, transmux TS         | **la bibliothèque**, optionnelle, chargée à la demande (D1, b)                            |
| **Shaka Player**                  | Largeur (DASH, hors ligne, TV) ; transmuxeur enregistrable (`registerTransmuxer`)   | **l'idée** d'étages enfichables ; second moteur plus tard derrière `IStreamEngine`        |
| **Video.js v10**                  | État / interface / média séparés par contrats, fonctions en tranches, accessibilité | **l'idée** (contrat, tranches pour tenir les budgets) ; réévaluer comme interface en 2027 |
| **Media Chrome**                  | Le contrat « tout élément compatible `<video>` »                                    | **l'idée** (D2) ; pas de dépendance, fin de vie annoncée                                  |
| **libav.js** + polyfill WebCodecs | ffmpeg modulaire en WebAssembly derrière l'API `VideoDecoder`                       | **l'idée**, peut-être la chaîne de compilation, pour le décodeur de secours (f)           |
| **hevc.js**                       | Un décodeur WebAssembly branché en greffon dans hls.js / Shaka / dash.js            | **le schéma** du moteur de secours                                                        |
| dash.js, Vidstack, Plyr           | ABR de recherche ; ergonomie par framework ; petite taille                          | rien : pas de DASH chez nous, maintenance minimale, pas de moteur                         |

### Là où on fait mieux qu'eux tous

| Terrain                                   | Chez les autres                     | Chez nous                                                                                                                                     |
| ----------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Vidéo en trames séparées (PAFF)           | non traitée ; refusée par Chrome    | détectée, contournée par le serveur (ré-encodage, réassemblage pour Safari) — **diagnostiquer et contourner, pas encore décoder** côté client |
| Désentrelacement                          | aucun lecteur étudié n'en propose   | bwdif en WebGL, 50 i/s, testé à l'octet près contre l'étalon                                                                                  |
| Console son                               | volume et muet                      | Web Audio multipiste, vumètres, intensité BS.1770 isomorphe                                                                                   |
| Flux diffusés « sales » (pas d'IDR, MMCO) | « stream issue »                    | segment d'arrivée réparé par le serveur, erreurs codées                                                                                       |
| Kiosque à GPU faible                      | Tizen, webOS ; personne sur un Pi 3 | mesures en temps réel et budgets dans l'ADR (`0036-media-console-performance-pi.md`)                                                                     |
| Intégration serveur                       | lecteurs purement clients           | même modèle Node / navigateur, service Nodefony : rend possible la négociation de capacité (a)                                                |

Pour l'interface, la référence 2026 est Video.js v10 : inutile de la
concurrencer. **Aucun lecteur libre n'est une référence pour la télévision
diffusée dans le navigateur** : c'est la spécialité à revendiquer (D0), en étant
honnête sur le PAFF.

## Décisions

Elles sont rangées dans l'ordre du principe n° 1 : la lecture du flux
d'abord (D0, D1), l'interface ensuite (D2, D3).

### D0 — Principe n° 1 : le streaming est sa spécialité [décidé]

Le lecteur générique est d'abord un **lecteur de streaming** ; l'interface
vient après. Ce qu'il doit savoir lire, et bien :

- **HLS en direct et en VOD**, avec le HLS natif d'Apple comme avec hls.js ;
- **le flux TV diffusé tel qu'il arrive** : MPEG-TS, vidéo entrelacée, vidéo
  codée en trames séparées (PAFF), images clés suivies de MMCO qui gênent les
  déplacements ;
- **plusieurs langues** : pistes son et audiodescription, choix mémorisé,
  changement de piste à chaud, sans toucher à l'image (D5) ;
- **la reprise sur coupure** : réseau, décodeur, flux qui se fige — bornée,
  avec des codes d'erreur, et sans action de l'utilisateur quand c'est
  possible ;
- **le démarrage rapide** : première image au plus vite, au démarrage, après
  un zap et après un déplacement.

**Pourquoi** : c'est ce qui manque aux lecteurs généralistes et ce que le
terrain a appris à la dure (le PAFF, les MMCO de l'encodeur de l'opérateur, un son
dégradé dans la source qu'on a d'abord mis sur le compte du lecteur, D5). Une belle interface sur une lecture fragile ne
vaut rien ; une lecture solide se pare d'une interface en quelques jours.

**Conséquences sur le rangement** : chaque capacité de streaming a son critère
chiffré et son test au banc Chrome (temps jusqu'à la première image, taux de
déplacements réussis, reprise après coupure provoquée), avant toute étape
d'interface (Plan, étapes 2 et 3).

### D1 — Un moteur sans framework, hls.js derrière `IStreamEngine` [décidé]

Une entrée de la lib, en TypeScript, sur les seules API standard du
navigateur :

```ts
const player = createPlayer(video, { source }); // source : direct ou VOD
player.play();
player.seek(120);
player.setAudioTrack("fr");
const off = player.subscribe((state) => render(state)); // état observable
player.on("error", (e) => …); // codes typés, comme MediaRouteError (D11 de l'ADR média)
player.destroy();
```

Le moteur est la mise en œuvre de D0 ; il porte **toute** l'intelligence :
choix du moteur de lecture, capacité PAFF et variante demandée (a),
désentrelacement (`deinterlace`, déjà dans `@nodefony/media/web/video`),
déplacements avec arrivée sur un segment réparé, reprises bornées et chien de
garde (D4), pistes son et langues, branchement de `createPlayerAudio` (D9 de
l'ADR média).

**La lecture du flux passe par une interface à nous, `IStreamEngine`** (charger,
pistes, niveaux, latence, erreurs codées), avec deux adaptateurs livrés :

- **`hlsjs`** — hls.js 1.7.x, le socle, pour tout navigateur à MSE (ou à
  Managed Media Source, l'iPhone récent) ;
- **`native`** — le HLS natif de l'élément, quand MSE manque.

**Le moteur se choisit par la capacité** [décidé le 2026-12-07] : hls.js dès
que `Hls.isSupported()` (MSE ou MMS présent), le HLS natif seulement sans lui,
`engine: "hlsjs" | "native"` pour l'imposer. Le premier lecteur prenait le
natif quand l'élément lisait le HLS **et** que `navigator.vendor` disait
« Apple » : un nom, pas une capacité. Pourquoi c'était faux :

- `canPlayType` ne suffit pas à le remplacer : Chrome gagne un HLS natif au fil
  des versions, et ce natif ne déclare pas de capacité PAFF, ne prend ni
  `entry` ni `at`, et la console son refuse ce transport (`native-hls`) ;
- sur MSE, le lecteur a tout ce qu'il sait faire : pistes son, segment
  d'arrivée réparé, capacité PAFF mesurée par `probePaff` (a), son par Web
  Audio ; sur le natif, rien de cela.

**Conséquences** : Safari sur Mac passe à hls.js (il a MSE) : il gagne la
console son et les pistes. Le PAFF y suit la règle commune (a) : la capacité
mesurée par `probePaff`, sinon la variante du serveur. La copie lue par le
natif reste ouverte à une application qui impose `engine: "native"`. L'iPhone
récent passe par MMS, l'ancien garde le natif : **[à mesurer]** aux essais
iPhone.

_Relevé par la revue du 2026-12-07_ : la lib applique D1, pas encore
l'application — le lecteur du direct impose le natif d'après le nom
« Apple ». _Décidé par l'auteur_ : essai d'abord, puis bascule. Le réglage
`?moteur=auto` applique D1 (hls.js dès MSE ou MMS) ; sans lui, le chemin
mesuré reste (zap, essais iPhone). À relever pendant l'essai : zap, son et
langues, plein écran, reprise, PAFF sous Safari sur Mac, batterie — et
**AirPlay**, que hls.js coupe sur MMS (`disableRemotePlayback`, imposé par
Apple sans source de repli). Bon : D1 devient la règle de l'application ;
sinon cette section dira pourquoi elle impose le natif.

Restent possibles, sans changer l'API : **Shaka** (DASH, hors ligne) et un
moteur **« décodage logiciel »** pour le PAFF (f).

**Pourquoi hls.js** : nos flux sont du HLS-TS en direct, son cœur de métier ;
le terrain est déjà payé dans le lecteur du direct de l'application ; Apache-2.0 ; activité
maximale. **Pourquoi une interface** : hls.js n'offre aucun point d'extension
public pour le transmux (`BUFFER_APPENDING` n'est pas un crochet d'édition) ;
l'interface est ce qui nous laisse changer de moteur, ou en ajouter, sans
toucher aux applications. **Écarté** : écrire notre propre moteur HLS.

**Pourquoi un moteur sans framework** : une correction faite une fois vaut pour
tous les fronts. Un lecteur dans un framework enferme son savoir dans ce
framework — c'est exactement ce qui est arrivé au PAFF.

### D2 — Un Web Component `<nodefony-player>`, au contrat `HTMLVideoElement` [décidé]

Un élément personnalisé qui **présente** le moteur : commandes, barre de
temps, plein écran, image dans l'image, navigation à la télécommande (focus,
touches), états d'attente et d'erreur.

Son contrat (idée commune de Media Chrome et de Video.js v10) :

- **il expose l'API de `HTMLVideoElement`** (`play()`, `currentTime`,
  `paused`, `audioTracks`…, et ses événements) : toute interface tierce
  compatible « élément média » se pose dessus, et une application peut le
  traiter comme une `<video>` ;
- **Shadow DOM minimal** : la `<video>` et le canvas du désentrelaceur dedans ;
  les commandes en light DOM, ou exposées par `part` et slots, pour que
  l'application les habille ;
- **événements en minuscules** (seule forme déclarative partout, Vue compris),
  `bubbles: true, composed: true` pour sortir du Shadow DOM ;
- données riches en propriétés, scalaires reflétés en attributs ;
- enregistrement idempotent, aucun effet à l'import du moteur ;
- publication de `custom-elements.json`, de `HTMLElementTagNameMap` et d'une
  carte d'événements typés.

**Pourquoi un Web Component** : c'est un standard du navigateur ; React 19,
Vue, Angular, Svelte et le HTML pur l'emploient **tel quel**, sans adaptateur.

**L'interface est à nous, minimale ; la compatibilité passe par le contrat,
sans dépendance.** Media Chrome est en fin de vie annoncée, Vidstack en
maintenance de sécurité, Video.js v10 trop jeune (« API changes are still
possible »). **À réévaluer mi-2027** : Video.js v10 comme interface au-dessus
de notre moteur, si le branchement d'un moteur personnalisé y est documenté.

**Fait le 2026-12-07** (`web/player/element/`, `custom-elements.json` à
côté). Écarts assumés au contrat :

- **pistes son** : pas d'`audioTracks` natif (`AudioTrackList` n'existe pas
  dans Chrome sans drapeau) ; `state.audioTracks` et `setAudioTrack(idOrLang)`
  à la place. `textTracks` : ceux de la `<video>`, où le moteur `file` pose
  les sous-titres d'un fichier (D7, livré le 2026-12-11) ;
- **`error`** : `CustomEvent<PlayerError>`, sans bulle comme celui d'une
  `<video>`, `detail.reason` pour code stable ; l'`error` brut de la `<video>`
  n'est pas relayé (le moteur le relance ou le code) ;
- **commandes** : une barre de secours dans le Shadow DOM, montrée par
  l'attribut `controls`, habillée par `part`, **remplacée** dès que
  l'application pose les siennes dans le slot `controls` ;
- **télécommande** (flèches, OK, Retour) : OK lit ou met en pause, gauche et
  droite ±10 s en VOD, bas descend dans les commandes où gauche et droite
  circulent, haut remonte ; Retour sort du plein écran, sinon reste à
  l'application. Le volume n'est pas sur les flèches (il est au téléviseur) :
  `+` et `-` au clavier. Logique pure dans `keys.ts`, testée sous Node ;
- **image dans l'image** : `requestPictureInPicture()` exposé, sans bouton
  dans la barre de secours.

**Option écartée — un composant par framework** : N lecteurs à maintenir, et
chaque nouveau framework en ajoute un. La divergence actuelle, entre deux
lecteurs dans le même framework, montre ce que cela donnerait.

### D3 — Des adaptateurs minces, seulement à la demande [décidé]

Un hook React (`useNodefonyPlayer`) ou un composable Vue, d'une vingtaine de
lignes chacun, qui relaient `subscribe` dans l'état du framework. **Pas avant
qu'une application le demande** ; ils n'ajoutent aucune logique.

### D4 — Un chien de garde « tampon qui n'avance pas » [décidé]

L'événement d'erreur ne suffit pas : Chrome peut rester **muet** sur un flux
qu'il ne décode pas (attente infinie rapportée dans hls.js #7706). Le moteur
surveille la progression réelle (temps courant, images décodées —
`getVideoPlaybackQuality`, `requestVideoFrameCallback`) et lève une erreur codée
quand le tampon ou l'image n'avancent plus alors que la lecture est demandée.
Il nourrit les statistiques de qualité de service minimales (D0).

**Décidé le 2026-12-07** — les seuils du direct actuel, réglables
(`firstFrameMs`, `stallMs`, `retries`) :

| Symptôme                                                             | Seuil | Code         |
| -------------------------------------------------------------------- | ----- | ------------ |
| aucune image depuis le chargement, lecture demandée                  | 10 s  | `no-picture` |
| lecture demandée, ni le temps ni les images n'avancent               | 15 s  | `stalled`    |
| le temps avance, aucune image décodée (flux muet : PAFF dans Chrome) | 15 s  | `no-picture` |

Une `MediaError` compte aussi : sur le PAFF, Chrome lève
`PIPELINE_ERROR_DECODE` **sans que hls.js ne dise rien**, et la vidéo, passée
en pause, n'est plus surveillée par les délais qui ne courent qu'en lecture —
l'attente sans fin, trouvée au banc le 2026-12-07. L'adaptateur `hlsjs`
écoute donc l'erreur de la `<video>` comme une erreur de décodage, et, sous
tout moteur, une `MediaError` qui dure 2 s déclenche une relance `decode`.

**Complété le 2026-12-30** — un temps qui change ne prouve pas une lecture : le
rattrapage d'un direct déplace la position sans jouer. Une lecture figée qui
saute toutes les 3 s, une image par saut, passait pour saine. Le moteur compte
donc le temps **joué** (la position avance au rythme demandé, ou au moins 5
images par seconde) : moins d'un tiers sur `stallMs` donne `stalled`, détail
`jumping`. Et le compte des relances ne revient à zéro qu'après 30 s jouées,
non plus à la première image : une image par essai donnait une boucle sans fin.

Réaction : un lecteur neuf, à la position (VOD) ou au bord (direct) ;
5 relances, attente de 1 s × n plafonnée à 30 s, puis l'erreur définitive.
Un kiosque passe `retries: Infinity`. **Exception** (2026-12-07) : un
`decode` avant toute image de la source n'a droit qu'à **une** relance, au
segment suivant (ce qui couvre encore le segment d'arrivée refusé) ; un flux
que le navigateur ne décode pas ne guérit pas au cinquième essai. Mesuré sur
les enregistrements PAFF n° 4 et 6 dans Chrome : erreur codée en 4,5–5 s au
lieu de 28 s. Retour du réseau
(`online`), page tirée du cache avant/arrière, onglet redevenu visible : la
relance en attente part aussitôt (2026-12-30). Rien ne court en pause, lecture refusée
(pas de geste) ou onglet caché (Chrome y suspend le décodage de l'image).
Erreurs codées par `PlayerError.reason` (`unsupported`, `network`, `decode`,
`no-picture`, `stalled`) — `reason` et non `code`, comme `MediaRouteError` :
le socle Nodefony déclare déjà `Error.code`.

### D5 — Pistes son : la langue change à chaud [décidé le 2026-12-07, corrige D9 de l'ADR média]

`setAudioTrack(idOrLang)` bascule la piste dans le moteur en cours
(`hls.audioTrack` dans hls.js), sans relance. L'image continue. Le son se
coupe brièvement, parce que hls.js vide son tampon son avant de charger la
nouvelle piste : il n'y a pas de fondu. Au banc Chrome, la nouvelle langue
s'entend 365 à 367 ms après l'appel (analyseur Web Audio sur les deux sinus
de la fixture, fenêtre de 170 ms comprise), sans aucune attente de l'image ni
nouvelle première image. La relance d'avant rendait une image en 39 à 45 ms,
mais en local, et au prix d'un rechargement complet. La langue retenue sert aussi aux
relances suivantes (reprise sur erreur, déplacement réparé), par
`audioPreference`.

**Pourquoi la relance était là, et pourquoi elle part** : le 2026-11-24, une
« voix robot » est entendue après une bascule dans Chrome. La relance du
lecteur à chaque changement de langue est adoptée pour l'éviter, et D9 de
l'ADR média la consigne. Le 2026-11-25, l'écoute d'un décodage ffmpeg fait
hors du navigateur tranche : le défaut est **dans la source**, des pistes
secondaires en HE-AAC v2 à 48 kb/s. Le son de Chrome y est identique à celui
d'ffmpeg (corrélation 1,000), **bascule comprise**. La relance ne protégeait
donc de rien, et elle coûtait à chaque changement de langue un écran noir, un
manifeste relu et une première image à attendre.

**Le moteur natif** n'expose toujours pas de pistes (`AudioTrackList`,
absente de Chrome sans drapeau, n'y est pas branchée) : `setAudioTrack` y
reste sans effet.

**Revenir en direct sur une langue déjà écoutée [constaté et corrigé le
2026-12-09]**. Sur la TV, la séquence a2 → a3 → a0 → a1 → a2 a figé l'image
plus d'une minute, jusqu'à ce que le chien de garde rouvre la chaîne. Le
défaut est dans hls.js 1.7.4. Quand on revient sur une piste son, il garde
la liste de cette piste lue lors de la dernière écoute, qui ne recouvre plus
la fenêtre du direct. Son contrôleur du son la recale alors **deux fois** sur
la nouvelle liste (journal : `diff: 7.98` puis `diff: 8`). Il cherche le son
une fenêtre trop loin, puis deux au rechargement suivant, et l'image attend.
La première écoute d'une piste n'a pas ce défaut.
**Correction dans le moteur** : avant de revenir sur une piste son en
direct, le moteur efface la liste gardée de cette piste. Il réannonce aussi
la liste des pistes (`AUDIO_TRACKS_UPDATED`), parce que le contrôleur du son
en garde une copie à lui et ne la refait qu'à cette annonce. La piste est
alors recalée comme lors d'une première écoute. Tout passe par l'API
publique de hls.js. **Au banc Chrome**, sur le direct glissant : avant la
correction, le son revenu ne s'entendait jamais en 5 s. Après, il revient en
359 à 363 ms, sans aucune attente de l'image, cinq fois sur cinq. Le défaut
est signalé à hls.js le 2026-12-09 (video-dev/hls.js#8236). Le contournement saute quand une version de hls.js
le corrige : l'essai du banc le dira.

### D6 — La dernière image reste à l'écran quand la vidéo se vide [décidé le 2026-12-07]

**Le constat, au banc Chrome** (capture de l'écran, luminance de la boîte de
l'élément) : une `<video>` devient **noire** dès que sa source change ou est
retirée, et le reste pendant tout le chargement de la suivante. Un zap passe
donc par un écran noir pendant toute l'ouverture de la source. Il en va de
même à chaque reprise sur erreur et à chaque déplacement réparé, qui
repartent d'un moteur neuf. Avec le désentrelaceur, l'image restait, mais par
accident : son canvas WebGL n'est simplement pas effacé.

**Décision** :

- **Le lecteur annonce qu'il va vider la vidéo** : un événement `emptying`,
  émis juste avant que le moteur ne la vide (nouveau chargement, reprise,
  erreur définitive, `destroy`). Il est nommé d'après `emptied`, qui vient
  après. Pendant `emptying`, la dernière image est encore lisible
  (`drawImage`).
- **`<nodefony-player keep-frame>`** (booléen, propriété `keepFrame`) : à
  `emptying`, l'élément copie l'image affichée dans un calque
  (`part="still"`), à la taille où elle s'affiche (boîte × `devicePixelRatio`),
  pas à la taille codée. Il la garde jusqu'à la première image suivante.
  Si le désentrelaceur tourne, son canvas tient déjà l'image : rien à copier.
- **Sans `keep-frame`**, l'élément reste au contrat de `<video>` : noir. Le
  canvas du désentrelaceur est vidé lui aussi, et l'accident disparaît.
- **En erreur définitive, noir** : l'image gardée est retirée, et le canvas
  vidé. L'ancienne source ne doit jamais avoir l'air de jouer encore.
- L'image est retirée aussi quand l'élément quitte le document, ou que
  `keep-frame` est enlevé. Le calque rend sa mémoire (canvas à 0 × 0).

**Pourquoi un attribut, et non un comportement par défaut** : un `src`
retiré pour de bon ne doit pas laisser d'image fantôme, et une `<video>` ne
garde rien. L'écran qui zappe le demande. **Pourquoi un événement du lecteur,
et non un crochet de l'élément** : seul le lecteur sait quand il vide la
vidéo (reprise, déplacement réparé, zap), et une application qui utilise
`createPlayer` sans l'élément peut aussi s'en servir. **Écarté** : deux
`<video>` (mémoire doublée pendant le chargement, pour le même résultat
visible) ; le préchargement de la source suivante (≤ 2 s de gain, seulement
sur les zaps préparés, coût d'API) — à reconsidérer sur mesures.

### D7 — Un fichier, pas seulement du HLS ; et ses sous-titres [décidé par l'auteur le 2026-12-11 ; à ajuster au développement]

**Le constat** : `<nodefony-player>` ne lit que du HLS (D1), alors qu'un
enregistrement de la console est un fichier MP4 (D15 de l'ADR média), qui
porte ses sous-titres.

**Choisir le moteur par le type de la source.** La forme de HTML : un
attribut `type` qui porte le type MIME, comme `<source type>` (HTML,
« The source element »). `application/vnd.apple.mpegurl` (RFC 8216 §10) →
HLS, moteurs de D1 ; `video/mp4` ou `audio/mp4` (RFC 4337) → moteur
**`file`**. Sans `type` : un chemin en `.m3u8` (RFC 8216 §4) est du HLS,
tout autre est un fichier. `IPlayerSource.type?` et `PlayerEngineKind`
gagnent `"file"`.

**Le moteur `file`** : la `<video>` lit le fichier elle-même (`src`,
déplacements par plages HTTP, RFC 9110 §14). Rien à démultiplexer pour
l'image et le son. La console son s'y branche en transport `native` (ou
`cors` hors origine). Limite : Chrome n'a pas d'`AudioTrackList` sans
drapeau — d'un MP4 à plusieurs pistes son, il ne joue que la première.

**Les sous-titres du fichier** : le navigateur ne les montre pas (Chrome
ignore `tx3g` ; Safari les montre peut-être lui-même [NV, à mesurer]). Le
moteur charge À LA DEMANDE (`import()`) `@nodefony/media/format/mp4/demux` et
une source d'octets HTTP à plages (`IByteSource`, requêtes `Range`
bornées), lit les pistes texte (D15), et pose chaque phrase par l'API
standard : `video.addTextTrack("subtitles", label, langue)`, puis
`track.addCue(new VTTCue(début, fin, texte))` (HTML, « Timed text tracks » ;
W3C WebVTT §9.1, `references/w3c/webvtt1.html`). Les phrases se lisent en
avançant avec la lecture (30 s d'avance proposées, à mesurer), pas tout le
fichier à l'ouverture : un fichier fragmenté de 2 h a des milliers de
fragments. Hors origine : le serveur doit permettre la plage
(`Access-Control-Allow-Origin`, et `Access-Control-Expose-Headers:
Content-Range`) [à vérifier au banc]. Safari qui montre déjà la piste : on
ne la double pas (piste du flux reconnue) [NV].

**Choisir les sous-titres** : comme le son. `state.textTracks` (id,
langue, libellé, rôle) et `setTextTrack(idOuLangue | null)` (`null` :
aucun). Et parce que les pistes sont de vraies `TextTrack`,
**`element.textTracks` marche** : l'écart « Pas de `textTracks` » de D2
tombe. La même API servira aux sous-titres d'un HLS plus tard (hls.js les
lit, `EXT-X-MEDIA TYPE=SUBTITLES`).

**Poids** : le moteur `file` reste petit dans `web/player` ; le lecteur MP4 et
la source HTTP sont dans un morceau chargé seulement si un fichier a des
sous-titres — une page HLS n'en paie rien. Mesuré avant de valider.

**Preuves prévues** : banc Chrome sans écran (comme le désentrelaceur) : un
MP4 vidéo + son + `tx3g` écrit par la lib, lu par `<nodefony-player
src="…mp4">`, phrases présentes à leur temps (`activeCues`), changement et
coupure par `setTextTrack` ; Safari à l'essai réel.

**Livré le 2026-12-11** : `engines/file.ts` (le moteur), `fileText.ts`
(chargé par `import()` : lecture des phrases, pose des `TextTrack`),
`httpSource.ts` (la source à plages), `contract.ts` (`isHlsSource`) ;
`createPlayer` (`textLang`, `texts`, `setTextTrack`, `state.textTracks`,
`state.textTrack`) ; `<nodefony-player>` (attribut `type`,
`setTextTrack`, `textTracks`).

- **Mesuré au banc Chrome** (`clientMediaPlayerFileChrome.test.ts`, MP4
  320×180 de 12 s écrit par `Mp4Muxer`, fragments de 1 s) : une `<video>`
  nue lit le fichier avec **0** `TextTrack` (Chrome ignore `tx3g`) ; par
  `<nodefony-player src="/media.mp4" type="video/mp4">`, la piste est connue
  ~35-65 ms après la pose de l'élément, chaque phrase est dans
  `activeCues` à son instant (2, 5, 9 s ; aucune à 7 s), le texte rendu par
  `getCueAsHTML()` est celui du fichier (`&` et `<` compris) ;
  `setTextTrack("fra")` montre, `setTextTrack(null)` coupe (`disabled`).
  Lectures de la lib : 23 requêtes `Range`, 145 Ko d'un fichier de 522 Ko
  (fenêtre de 4 Kio ; 378 Ko avec 16 Kio, 85 Ko avec 1 Kio — même nombre de
  requêtes).
- **Hors origine** (mesuré) : avec `Access-Control-Allow-Origin` seul, les
  sous-titres ne viennent pas (`Content-Range` illisible) ; avec
  `Access-Control-Expose-Headers: Content-Range`, ils viennent. Aucune
  pré-vérification `OPTIONS` (une plage `bytes=a-b` simple passe sans).
- **Poids** (rolldown, gzip −9) : `web/player` 5 670 o (+413 o ; budget
  10 Ko) ; `…/element` +5 705 o au-dessus du moteur (budget 8 Ko) ; le
  morceau à la demande `fileText` 12 066 o (dont le lecteur MP4 et son socle
  10 732 o), hors budget de l'entrée comme hls.js — le test des budgets
  mesure désormais l'entrée et ses imports STATIQUES, et vérifie que le
  lecteur MP4 n'y est pas.
- **Écarts** : le morceau se charge pour TOUT fichier, pas seulement « si un
  fichier a des sous-titres » — le savoir exige de lire le `moov` ;
  `texts: false` l'évite. Les réglages WebVTT d'une phrase `wvtt` ne sont
  pas appliqués (`VTTCue` reçoit le texte seul). Une phrase lue n'est
  jamais retirée (dédoublonnée seulement) ; une `TextTrack` n'est pas
  retirable en HTML : à l'arrêt elle est vidée et coupée, puis reprise au
  chargement suivant de la même `<video>`. Pas de plage (`200`), CORS
  fermé ou fichier illisible : pas de sous-titres, sans erreur du lecteur.
- **[NV] restants** : Safari (montre-t-il `tx3g` lui-même ? doublon) ;
  `TEXT_AHEAD_S` = 30 s non mesuré sur un long fichier.

**Constaté par l'auteur le 2026-12-11** (page d'essai, Chrome, Mac) : les
phrases s'affichent **très bas**, et pas toujours au même endroit selon le
fichier. Cause probable [NV] : aucun réglage de place n'est appliqué (ni la
région `tkhd`/`tbox` du `tx3g`, ni les réglages WebVTT d'un `sttg`), le
navigateur place donc chaque `VTTCue` par défaut (WebVTT §7, ligne `auto`).
**À reprendre en temps voulu** (décidé par l'auteur) : une place commune
(`line`, `position`, `size` du `VTTCue`, WebVTT §6.3) et un style lisible
(`::cue`), mesurés sur les trois fichiers d'essai et sur la TV.

## Questions instruites (a à f)

Chacune porte son statut : certaines sont tranchées par la mesure, d'autres
attendent une décision ou un essai.

### a — Vidéo en trames séparées (PAFF) : le client déclare, le serveur choisit [décidé ; bénéfice du réassemblage à mesurer dans Safari]

La mesure tranche la question « serveur ou client » : **dans Chrome, le
réassemblage ne suffit pas** — fusionné ou non, le PAFF est refusé.

- **Chrome, Edge (ordinateur) : ré-encodage par le serveur.** C'est la seule voie
  qui marche aujourd'hui **[mesuré sur Mac]** ; c'est la valeur par défaut.
- **Chromium du kiosque (Pi 3) : copie [mesuré le 2026-12-30].** Son décodeur
  matériel lit le PAFF 1920×1080 à 25 images/s, en TS par hls.js comme en fMP4
  réassemblé. Le refus constaté sur Mac lui avait été prêté sans essai, et le
  ré-encodage n'y tient pas le temps réel. Un refus du décodeur rend la main à
  la variante ré-encodée.
- **Safari, iPhone : copie.** Le HLS natif lit le PAFF en TS **[constaté sur
  Mac le 2026-12-06 ; démarrage hésitant, voir le Contexte]**. Le réassemblage
  (`mergePaffSegment`) ne sert que si Safari reçoit du fMP4 (MSE ou MMS) : le
  symptôme sans réassemblage y est documenté (image tissée,
  [tomotv #101](https://github.com/keiver/tomotv/issues/101)), son bénéfice
  reste **[à mesurer]** sur nos flux.
- **Firefox** : lu par WebCodecs, 50 trames par seconde [mesuré le 2026-12-30,
  ADR média, D27] ; par MSE (copie seule, puis réassemblée), à mesurer.
- **La négociation** : le lecteur déclare une **capacité PAFF**
  (`"native" | "merged" | "software" | "none"`) **fondée sur un essai réel**
  (une courte séquence PAFF décodée ou non), jamais sur le nom du navigateur ;
  décidé le 2026-12-07 : `probePaff({ init, segment, mime })`, une séquence
  fMP4 **servie par l'application** (demain par l'assistant serveur), essayée
  dans MSE d'une `<video>` hors du document, résultat retenu pour la page —
  rien d'embarqué dans le moteur. **Mesuré le 2026-12-07** (banc Chrome, extrait
  réel 1080i en trames séparées) : `none` ; témoin entrelacé en images
  entières : `native` ;
  le serveur sert la copie, la copie réassemblée ou le ré-encodage. Le jour où
  Chrome corrige, ou où le décodeur de secours (f) est prêt, un navigateur
  bascule vers la copie **sans toucher au serveur**.

**Coût accepté** : sur le Pi 3, le ré-encodage tourne à 1,07 fois le temps réel
sur 2,2 à 2,4 cœurs **[mesuré]** — aucune marge, un seul flux PAFF ré-encodé à
la fois. Et il coûte en qualité : une trame sur deux (`field=top`), réduite à
1024×576 — une source HD est vue en SD. C'est le prix à faire baisser par (e)
puis (f).

**Action** : ouvrir un ticket Chromium avec un extrait PAFF et le journal
`chrome://media-internals` (droits sur l'extrait PAFF à vérifier avant de le
joindre publiquement).

### b — Budget de poids de l'entrée [décidé]

Les cinq entrées existantes : 6 / 22 / 8 / 7 / 1 Ko gzip (D13 de l'ADR média).

- **hls.js est hors budget**, chargé à la demande (import dynamique, seulement
  si le navigateur ne lit pas le HLS nativement) : 189,5 Ko gzip mesuré pour la
  1.7.4 complète. Sa variante `light` retire l'audio alterné et les
  sous-titres : inutilisable pour le multi-langues. _Décidé par l'auteur le
  2026-12-07_ en `peerDependencies` optionnelle, **revu par l'auteur le
  2026-12-31** : le paquet le déclare en `dependencies`
  (`"hls.js": "^1.7.4"`). Sans lui, un direct ne se lit ni dans Chrome ni
  dans Firefox, et le lecteur passe par lui dans Safari sur Mac aussi : un module média doit lire dès son installation, avec une
  série de versions que ses tests connaissent. Le prix est sur le disque
  (32 Mo installés, 1.7.5), même pour une application audio ; la page, elle,
  ne le télécharge qu'au premier lecteur qui en a besoin.
- Le module WebAssembly, s'il existe (f), est hors budget et jamais chargé sans
  flux PAFF à décoder.

**Décidé : moteur ≤ 10 Ko, Web Component ≤ 8 Ko**, hors hls.js et hors
`web/video`, mesurés par la même commande (`esbuild --bundle --minify`,
gzip -9), découpés en tranches à la manière de Video.js v10. À réviser sur
mesure, comme D13, une fois le moteur écrit. **Mesuré le 2026-12-07 : moteur
4,2 Ko** gzip (9,4 Ko minifié), hls.js exclu ; **Web Component 4,4 Ko** de
plus (moteur et élément : 8,8 Ko gzip).

### c — La frontière lib / application [à trancher pendant le développement]

Seul principe acquis : **la lib ne connaît aucun fournisseur**. Le partage
précis se décide en extrayant le code des deux lecteurs (Plan, étapes 3 et 4).

Pressenti pour l'application : ce qui est propre au fournisseur et au Pi —
qualités `auto`/`hd`/`sd`/`ld`, variantes ré-encodées (`wireFlavour`), langues de l'opérateur (`qaa`, `qad`), ouverture par canal SSE, guide des programmes, logos,
zapping par chiffres. La lib reçoit une **source** (URL de manifeste, direct ou
VOD, et ce que le serveur sait d'elle) et ne connaît aucun fournisseur.

_Hypothèse de départ, à confirmer pendant le développement : le zapping et les
chiffres restent dans l'application ; la navigation à la télécommande (focus,
flèches, lecture, retour) va dans le Web Component_, parce que toute application TV en a besoin. CSS Spatial Navigation
n'est qu'un brouillon de 2019 : la navigation reste en JavaScript.

### d — Ce que le serveur doit offrir [décidé ; contrat à fixer]

Le lecteur suppose trois services du serveur :

- le **segment d'arrivée réparé** (`prepareEntry`, `entrySegment`,
  `planEntry` : déjà dans `@nodefony/media/format`, isomorphe) ;
- le **choix de variante PAFF** selon la capacité déclarée (a) — copie,
  réassemblage (`mergePaffSegment`, déjà dans la lib) ou ré-encodage ;
- les **sous-titres télétexte DVB convertis en WebVTT** : aucun moteur de
  lecture ne les traite côté client ; l'extraction se fait côté serveur (sur le
  Pi aujourd'hui), le rendu au-dessus du canvas du désentrelaceur.

**Le lecteur natif** charge lui-même les segments : on ne peut rien ajouter
à ses requêtes, ni `entry=1&at=` ni la capacité PAFF. Safari n'a pas besoin
du segment réparé (mesuré, voir le Contexte) ; un autre lecteur natif qui en
aurait besoin le recevrait par le **manifeste** (adresses qui désignent déjà
le segment réparé). La variante PAFF, elle, se choisit à la demande de la
liste (contrat ci-dessous).

**Démarrage rapide** (D0), leviers mesurables côté serveur, valables pour
tous les lecteurs : un premier segment court (2 s) à l'arrivée ; le Pi qui
prépare le segment suivant pendant qu'il sert le courant. Côté moteur : un
indicateur d'attente qui ne s'affiche qu'après 300 ms de `waiting`.

Les fonctions d'octets sont déjà dans la lib ; manquent les **routes** qui les
servent. **Décidé : un assistant serveur dans la lib** — écrit ici, il part
dans le core avec elle (même famille que les contrôleurs HTTP de Nodefony) —, qui prend un fichier TS ou une source HLS et
sert un manifeste et des segments prêts pour le lecteur. Le contrat entre ce
service et le moteur (paramètres `entry`, `at`, capacité PAFF) est fixé dans
cet ADR avant d'écrire l'un ou l'autre.

**Contrat fixé le 2026-12-07** (`web/player/contract.ts`) — deux paramètres
d'URL, rien d'autre :

| Paramètre         | Posé sur                                                         | Par                 | Sens                                                                                                                                  |
| ----------------- | ---------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `paff=<capacité>` | l'URL du **manifeste**                                           | `hlsjs` et `native` | `native`, `merged`, `software` ou `none` ; le serveur sert la copie, la copie réassemblée ou le ré-encodage ; absent, il choisit seul |
| `entry=1&at=<ms>` | le **segment d'arrivée** où tombe l'instant visé (VOD et direct) | `hlsjs` seul        | réparer à partir de l'image clé juste avant `at`, compté depuis le début du segment                                                   |
| `entry=1`         | toute autre arrivée (segment qui ne suit pas le dernier chargé)  | `hlsjs` seul        | réparer à partir de la première image clé                                                                                             |

L'arrivée se reconnaît au **numéro** du segment (`sn`), jamais à son URL : le
moteur ne connaît aucun schéma d'adresses. La source le demande par
`entry: true` ; c'est la forme que sert déjà le contrôleur des
enregistrements.

#### Le direct : relais d'une source HLS, de la diffusion TV à la régie [décidé le 2026-12-07]

L'assistant sert la VOD ; il doit aussi servir **le direct**. Deux sortes de
sources l'alimentent, et il doit les tenir toutes les deux :

- **une diffusion TV reçue** d'un opérateur : vidéo entrelacée, parfois en
  trames séparées (PAFF), images clés suivies de MMCO, pistes son
  secondaires à bas débit. Le serveur la **rattrape** (variante PAFF,
  arrivée réparée) ;
- **le direct d'une régie** : un signal de contribution dont on écrit le
  cahier des charges. Bien encodé, il ne demande **aucun** rattrapage : le
  serveur le copie.

**Depuis le 2026-12-30**, une diffusion en TS (H.264, AAC en ADTS) n'a plus besoin
d'encodeur : `createTsLive` (`server/tsLive.ts`) la découpe, à partir des paquets
que l'application reçoit. Pourquoi : lancer un encodeur par ouverture coûtait
3,3 à 6 s sur une petite carte ARM, le découpeur est prêt en 0,7 à 1,5 s. Limites :
ni HEVC, ni autre son que l'AAC ; `onEnd` le dit et l'application passe à son
encodeur, numérotation gardée.

**La chaîne complète** — la lib ne reçoit rien elle-même (elle ne lance aucun
processus) :

```
source ──(contribution)──▶ réception + mise en HLS ──▶ relais (lib) ──▶ lecteur
          SRT, RTMP, WHIP,    APPLICATION : un encodeur    media/server     <nodefony-player>
          réception TV        qui écrit liste et segments
```

L'application reçoit et découpe : ouverture d'une diffusion, écoute SRT…
La lib relaie : elle suit la liste qui glisse, sert le manifeste principal
(vidéo et langues), attend le nombre de segments voulu avant de répondre
(démarrage rapide, D0) et tient le contrat du lecteur (`paff=`, `entry=`).

**Règle : un rattrapage ne coûte rien quand la source n'en a pas besoin.**
Il se **détecte** sur le flux, il ne se suppose jamais : le PAFF par
`hasFieldPictures`, l'arrivée à réparer quand le segment ne commence pas par
une image clé utilisable. Un flux de régie conforme traverse le relais sans
être lu au-delà de ses en-têtes.

**Transport de la régie vers le serveur** [état de l'art, non mesuré ici] :

| Protocole                        | Quand                                | Remarque                                                                |
| -------------------------------- | ------------------------------------ | ----------------------------------------------------------------------- |
| **SRT**                          | par défaut                           | ouvert, chiffré, retransmission des paquets perdus ; tient sur Internet |
| RTMP                             | encodeur qui ne sait rien d'autre    | H.264 et AAC, une seule piste son en pratique                           |
| WHIP (WebRTC)                    | moins d'une seconde jusqu'au serveur | rejoint la couche conférence de l'ADR média                             |
| SDI ou HDMI, carte d'acquisition | régie dans le même bâtiment          | aucun réseau                                                            |

**Cahier des charges de l'encodeur de la régie** — ce que la diffusion TV a
appris à la dure, réglé à la source :

- vidéo **progressive** : ni entrelacement, ni trames séparées — pas de
  ré-encodage, pas de désentrelaceur ;
- H.264 High, **GOP fermé, une image clé toutes les 2 s**, calée sur la durée
  des segments : chaque segment commence par une image clé, rien à réparer ;
- son **AAC-LC 48 kHz, 128 kb/s ou plus par langue** ; jamais de HE-AAC v2 à
  bas débit (le son « robot » de D5) ;
- **une piste son par langue**, avec son code ISO 639 ; l'audiodescription
  marquée comme telle ;
- niveau sonore **EBU R128** (−23 LUFS), vérifiable par les outils de la lib.

Plusieurs qualités (ABR) se paient : la régie les envoie, ou un serveur les
ré-encode. Le relais sert ce qu'on lui donne.

**Le retard se choisit par l'usage** :

| Technique            | Retard   | Prix                                                                         |
| -------------------- | -------- | ---------------------------------------------------------------------------- |
| HLS, segments de 2 s | 6 à 10 s | ce que la lib fait                                                           |
| LL-HLS               | 2 à 3 s  | le serveur produit des _parts_ (« plus tard » aux priorités) ; hls.js le lit |
| WebRTC               | < 1 s    | l'interaction (invités, duplex), pas la diffusion à beaucoup de spectateurs  |

_Décidé par l'auteur le 2026-12-07_, les trois recommandations retenues :

1. **La source du relais** : un **dossier HLS** (liste et segments) écrit par
   un encodeur, derrière une interface de source comme `IByteSource` pour la
   VOD ; une URL HLS distante plus tard, sans changer l'API. _Recommandé_ :
   c'est le cas de la diffusion reçue comme de la régie, et le plus simple à
   éprouver.
2. **La variante PAFF du direct** : la négociation `paff=`, comme en VOD,
   remplace le mécanisme propre à l'écran du direct (signal de l'ouverture,
   retenue dans le navigateur, variante rouverte). _Recommandé_ : un seul
   contrat ; le branchement de l'application vient dans la livraison 2.
3. **Deux livraisons** : (1) la lib, au banc — un direct synthétique à
   fenêtre glissante, une source « régie » conforme (progressive, GOP fermé,
   deux langues) qui doit traverser sans rattrapage, une source TV
   entrelacée qui doit être rattrapée ; (2) le branchement de l'application,
   zap mesuré avant et après sur le banc du cas défavorable.
   _Recommandé_ : le chemin du direct est le plus sensible, il change de
   main seulement une fois la lib prouvée.

**Hors de la lib** : la réception (SRT, RTMP, WHIP, ouverture d'une
diffusion), la mise en HLS, le ré-encodage et l'ABR — l'application ou un
serveur dédié. **Plus tard** : LL-HLS, la source distante.

_Fini quand_ (livraison 1) : au banc, la source conforme est servie à
l'identique (octets des segments inchangés), la source entrelacée PAFF reçoit
sa variante selon `paff=`, la première réponse part dès le nombre de segments
demandé, et le lecteur de la lib lit les trois en direct dans Chrome, temps
jusqu'à la première image chiffré.

_Livraison 1 faite le 2026-12-07_ — `createHlsLiveRelay({ open, reencode?,
readySegments, readyMs, pollMs })` (`server/liveRelay.ts`) ; `ILiveSource` =
le nom du manifeste d'entrée et `read(nom)`, fournis par l'application :

- listes relayées avec chaque URI réduite à son nom (le relais ne sert
  jamais rien hors du dossier : noms sans chemin, types connus), capacité
  `paff=` recopiée ; listes en `no-cache`, segments en `no-store` (un
  encodeur relancé renumérote) ;
- première réponse quand la vidéo a `readySegments` segments (2) et chaque
  langue un ; 504 au bout de `readyMs` ;
- PAFF lu UNE fois, sur le premier segment TS ; `reencode` demandé une fois
  par direct, redemandé tant qu'il rend `null` ;
- arrivée (`entry=1&at=<ms>`, segment TS) : intacte, sans copie, si l'on entre
  par l'IDR de tête ; sinon réparée à l'image clé que le flux signale
  (`random_access_indicator`, à défaut une IDR) juste avant `at`, sur une
  copie — la source n'est jamais réécrite. En fMP4, `entry` est ignoré.

L'arrivée sert aussi le **premier segment d'un direct diffusé** : une
diffusion en GOP ouvert commence par une image I non IDR, que le décodeur
matériel de Chrome sur Mac refuse (`PIPELINE_ERROR_DECODE` sur une image B
qui la suit), là où un décodeur logiciel masque l'erreur. Mesuré le
2026-12-10 sur un vrai direct HD diffusé, 16 ouvertures à froid, hls.js réel :
sans `entry`, 7 en erreur de décodage sur 8 ; avec `entry`
(`<nodefony-player live entry>`), 8 images sur 8, première image 3,4–4,7 s
après la demande.

**Amendement du 2026-12-20 — l'image B de tête.** Un direct HD diffusé
(1080i MBAFF, GOP ouvert, segments de 1 s) gardait ~1,6 % d'arrivées
refusées, en décodage matériel comme logiciel : une image B de tête
(`nal_ref_idc` 0, avant l'image I en ordre de sortie) vise le groupe
précédent, sa liste de références dépasse les images présentes à l'entrée
(I de `frame_num` 0 ou 1). `planEntry` la refusait, `prepareEntry` rendait
`null` et le segment partait intact. Réécrire les MMCO ne suffit pas (mesuré :
refus au même paquet) ; il faut retirer l'image. Une image non référence
(ISO/IEC 14496-10 §3, §7.4.1) se retire sans rien changer au décodage des
suivantes : ses tranches passaient au `nal_unit_type` 30, non spécifié, sans
effet sur le décodage (§7.4.1, tableau 7-1) — un octet par tranche, à longueur
égale (depuis le 2026-12-31, au type 12, du remplissage : hls.js jetait le type 30 et
recollait la fin de l'image au NAL d'avant, 9 clés refusées sur 226, 0 depuis) ; pas le bourrage du PES entier, qui ne s'aligne pas toujours sur une
image. Une image de référence à la liste trop longue reste un refus. Banc :
111 segments réels capturés, chaque arrivée réparée lue par hls.js dans Chrome
159 macOS (décodeur matériel, puis `--disable-accelerated-video-decode`) :
107/108 avant, 108/108 après. Les déplacements dans un enregistrement
(`tsVod`, même `prepareEntry`) en profitent.

**Amendement du 2026-12-30 — la lecture part de l'image clé réparée.** Il
restait des refus de décodage à l'ouverture d'un direct diffusé (2 sur 40).
Octets captés et rejoués : lus depuis le début, aucun refus ; à la position de
l'ouverture, 3 sur 3. Un segment porte plusieurs images clés ; le relais ne
réparait que la première, et hls.js plaçait la lecture plus loin : Chrome
repartait de l'image clé suivante, suivie de MMCO vers des images absentes.
Les réparer toutes serait faux : en lecture continue, l'image visée existe et
doit sortir. Deux règles, ensemble :

- **la bonne clé** : le chargeur lit l'instant visé dans hls.js au moment de
  charger (`startPosition`, seul à le connaître en direct) et l'envoie en
  `at` ; le relais répare la dernière image clé avant lui (PTS sur 33 bits,
  ISO/IEC 13818-1 §2.4.3.7) ;
- **partir d'elle** : en direct avec `entry`, la lecture commence au début du
  tampon (`startOnSegmentBoundary` de hls.js, que l'application peut changer).
  `at` seul ne suffit pas : l'origine des temps de hls.js dépend de la
  première image restante, et une clé irréparable fait entrer par une autre.
  Prix : un retard de 0,2 à 0,4 s de plus sur le direct (médiane mesurée).

Une arrivée est aussi un changement de qualité ou de discontinuité, un tampon
vidé par une reprise, et un déplacement dans le segment qui suit. Banc
`liveEntry.mjs`, 111 segments réels, Chrome 159, mêmes instants visés : 4
ouvertures sur 36 sans image avant, 0 après.

**Déplacement DANS le tampon** (retour au direct, télécommande, et surtout le
rattrapage de hls.js quand le retard dépasse sa limite) : Chrome repartait d'une
image clé non réparée — 13 refus sur 96 au banc. Même chose à l'OUVERTURE quand
le son commence après l'image : la lecture part où les deux existent, donc après
la clé réparée ; le segment est alors redemandé pour cet instant. Décidé : **vider d'abord, se déplacer ensuite** (`IStreamEngine.seek`).
La suite du tampon est vidée depuis le segment visé, la lecture se déplace, le
segment est redemandé en arrivée. Vider après le déplacement ne suffit pas :
Chrome a déjà commencé à décoder (9 refus sur 96). Le rattrapage de hls.js est
fait ici, à l'annonce de la liste (`LEVEL_UPDATED`, émise juste avant lui).
La règle est stricte : hors du début exact du tampon d'IMAGES, on vide (se
fier à l'instant demandé laissait 5 refus sur 384). Après : 0 refus sur 384,
reprise en 41 ms (médiane), jusqu'à 3 s près du direct (la suite n'existe pas). Un segment sorti de la
liste (différé) n'est plus au serveur : son tampon est gardé, la reprise du
décodeur reste le filet. hls.js recale le début d'un segment déjà reçu sur sa
première image : `at` se compte depuis la fin, avec la durée de la liste.

`planEntry` s'arrête quand les images reçues remplissent la mémoire du décodeur
(`max_num_ref_frames`), plus à l'image clé suivante : une image I non IDR ne
vide pas cette mémoire.

Une MMCO qui vise une image absente retire à la place une image de
**remplacement**, celle par laquelle le décodeur a comblé le trou de
`frame_num` : sa mémoire garde le même nombre d'images que celle de l'encodeur.
Les données de la tranche ne bougent pas : l'en-tête raccourci avance dans le NAL,
et les octets libérés devant le code de début deviennent des
`trailing_zero_8bits` du NAL précédent (UIT-T H.264 (08/2021) §B.1.1). En CABAC,
les données commencent à un octet aligné (§7.3.4) : toute longueur convient. En
CAVLC, elles suivent l'en-tête au bit près : il ne rétrécit que d'octets
entiers, une MMCO 4 (une au plus, §7.4.3.3) complète, et 4 bits de reste sont
un refus.

**Aucune image à retirer : la fenêtre glissante** (§8.2.5.3,
`adaptive_ref_pic_marking_mode_flag` à 0), et non des MMCO sans effet. Cause des
derniers refus, prouvée : quand le décodeur matériel refuse le flux, Chrome en
prend un autre au départ, qui peut relire l'image clé SANS vider sa mémoire. Les
MMCO sans retrait y faisaient tenir 5 images pour 4 ; la fenêtre glissante fait
la place dans les deux cas. Deux directs HD de 9 min, 1213 clés : relues
mémoire non vide (`entryKeys.mjs`, `TWICE=1`), 58 débordaient, plus aucune ;
dans Chrome 159, 12 refus sur 240 avant, 0 sur 648 après.

**Toutes les tranches de l'image** : le plan n'est clos qu'à l'image SUIVANTE.
Sinon, un extrait coupé dans une image à plusieurs tranches n'en réparait
qu'une partie, contre §7.4.3.3 (même marquage dans toutes).

**B de tête qui sert de RÉFÉRENCE** (8 clés sur 1231, deux directs HD de 9 min) :
sa liste vise le groupe d'avant, elle n'est pas décodable. Elle est retirée avec
les B qui la suivent, jusqu'à la première P ; le décodeur comble son
`frame_num`. Images rendues : toutes identiques à la lecture continue. Banc
`entryKeys.mjs` : Chrome entre par chacune des clés — 0 refus dû à l'entrée (un
seul endroit refusé, abîmé à la réception, que ffmpeg signale aussi). 80 110
images décodées comparées à la lecture continue : 7 diffèrent, à deux endroits ;
les 3 du second diffèrent aussi sans réparation.

**Une entrée suivie d'images perdues est refusée** (même jour). Au départ d'une
réception, des images de référence peuvent manquer juste après l'image clé :
`frame_num` saute (6, puis 12 ; §7.4.3), sans perte visible dans les paquets TS.
`planEntry` réparait cette clé d'après une mémoire que le décodeur n'a pas :
12 refus sur 12 dans Chrome ; il passe désormais à la clé suivante (0 sur 24), sauf
si le SPS annonce ces trous (`gaps_in_frame_num_value_allowed_flag`, §8.2.5.2).
Sur 1213 clés en régime établi, rien ne change (3 refus, images abîmées à la
réception ; mêmes 80 110 images) ; 22 départs réels sur 11 chaînes : 0 refus,
avant comme après — le trou y est absent, ils ne prouvent que l'absence de
régression.

Budgets fixés par l'auteur le 2026-12-30, en chiffres ronds : `media/format`
9 Ko (8,49 mesuré), `media/server` 12 Ko (11,45 mesuré). Coût d'une arrivée,
405 segments réels : 1,3 → 0,6 ms (médiane), 550 → 240 Ko de mémoire ; un
segment conforme : 0,05 ms, inchangé.

Banc (`clientMediaServerLiveChrome.test.ts`, ffmpeg en temps réel, hls.js
réel ; mesures du 2026-12-07, Chrome de bureau) :

| Source                                                                | Mesure                                                                                                      |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| régie conforme (progressive, GOP fermé 2 s, deux langues AAC-LC 128k) | segment servi octet pour octet, arrivée comprise ; première réponse 3,3–3,5 s après le départ de l'encodeur |
| la même, lue à travers le relais                                      | première image 313–365 ms, 49 images en 2 s, langues `fr`, `en`                                             |
| TV synthétique (entrelacée, GOP ouvert, une liste)                    | première image 40–42 ms, 49–50 images en 2 s                                                                |
| extrait PAFF 1080i réel copié en direct, `paff=none`                  | variante ré-encodée servie, première image 35 ms, 49 images en 2 s                                          |

Les premières images se mesurent une fois le direct prêt (la première
réponse a déjà attendu ses segments). **Limite** : ffmpeg coupe ses segments
sur les images clés, donc la TV synthétique arrive déjà propre ; la
réparation d'une arrivée de diffusion (segment qui commence par une image P)
est prouvée par les tests unitaires, pas au banc. Le zap réel se mesure à la
livraison 2, sur le banc du cas défavorable.

**Livraison 2, d'abord la lib (2a)** — _décidé par l'auteur le 2026-12-07_ :
le direct simple de l'application est en **fMP4** (`init.mp4`, `.m4s`), et le
serveur y **réassemble** les trames PAFF de la copie (`mergePaffSegment`) ; le
relais de la livraison 1 ne lisait le PAFF que dans le TS. Brancher l'app
sans cela aurait perdu la détection et le réassemblage. Fait le 2026-12-07 :

- **détection en fMP4** : l'`init.mp4` annoncé par la liste (`#EXT-X-MAP`)
  et le premier segment ; PAFF si la piste est entrelacée
  (`readPaffTrack`) ET que le segment a des trames à réassembler — le test
  que l'application faisait déjà ;
- **`paff=merged`** : la copie fMP4 servie réassemblée ; les 8 derniers
  segments réassemblés sont gardés par direct (plusieurs spectateurs) ; le
  son et l'`init.mp4` passent tels quels. Les autres capacités ne changent
  pas ;
- prouvé sur les octets réels des fixtures `paff/` (trames séparées,
  images entières) ; pas au banc Chrome, qui refuse le PAFF réassemblé
  comme l'autre (a) ;
- budget de `media/server` porté à **11 Ko** (_décidé par l'auteur_) : 9,2
  Ko mesuré, `format/paff` compris ; du code serveur, qui ne pèse sur aucun
  navigateur.

**Puis l'application (2b)** — _décidé par l'auteur le 2026-12-07 : le
branchement minimal_. En lisant le chemin du direct, il est apparu que
l'application garde de toute façon son manifeste principal (composé par
elle : libellés des langues, audiodescription, `X-DEGRADED`), son ouverture
racontée, ses spectateurs, son préchauffage, sa mémoire des flux PAFF et sa
session de ré-encodage (une seule sur le Pi) ; et que le relais n'accélère
pas le zap, dominé par le Pi. Le branchement complet (variante choisie par
`paff=`, la page sans son mécanisme propre) attendra une raison mesurée ;
il demande d'abord une source pour `probePaff`.

Fait le 2026-12-07 :

- **le service sert l'`init.mp4` et les segments par le relais** : noms
  contrôlés, `no-store`, copie fMP4 réassemblée (`paff: "merged"` posé par
  le serveur, la règle d'avant) ; le réassemblage sur disque de
  l'application est retiré, sa détection PAFF passe par `liveFieldCoded` ;
  le relais oublie une session à chaque relance de ffmpeg et à son arrêt ;
- **les plages d'octets** (`Range`, RFC 9110 §14) : `renderMediaStream`
  répondait en 206 à la pile média d'Apple, le relais ne le faisait pas.
  La lib les honore désormais — relais ET assistant VOD : `respond(id, file,
query, range)`, `handle` lit l'en-tête ; `206`, `416`, `Accept-Ranges` ;
  plusieurs plages, autre unité : réponse entière (§14.2). `parseByteRange`
  du framework n'est pas public : signalé ;
- un segment est lu en mémoire (1 à 2,5 Mo en HD) au lieu d'être servi en
  flux depuis le disque ;
- budget : 9,5 Ko mesuré, sous les 11 Ko.

**Mesuré après déploiement** (2026-12-07, journal du Pi, Safari et Chrome
sur un Mac, la TV éteinte) :

| Zap                                   | Pi        | Lecteur   | Total     |
| ------------------------------------- | --------- | --------- | --------- |
| chaîne ordinaire, SD (×3)             | 4,6–5,0 s | 0,3–0,4 s | 4,9–5,3 s |
| chaîne PAFF, variante ré-encodée (×3) | 7,2–7,6 s | 0,2–1,6 s | 7,4–9,1 s |

La part du Pi ne se dégrade pas (référence : 6,9 à 12,3 s) ; l'écart ne
s'attribue PAS au relais, qui ne sert qu'après elle : la référence tournait
avec le Chromium de la TV, qui charge le Pi. La part du lecteur, mesurée sur
un Mac, ne se compare pas à celle de la TV. Plages vérifiées sur le Pi : 206
et `content-range`, 416 hors du corps. **Constat** : une chaîne PAFF déjà
connue du Pi part d'emblée en variante ré-encodée, Safari compris
(`wireFlavour`) ; la copie réassemblée ne sert qu'à la première ouverture
d'une chaîne PAFF jamais vue.
Référence du zap, relevée sur le Pi le 2026-12-07 à chaud (journal, lignes
`zap`) : chaîne préparée 3,5 s (Pi 0,1 s, lecteur 3,4 s) ; non préparée
10,7 à 15,4 s (Pi 6,9 à 12,3 s, lecteur 2,0 à 4,5 s).

### e — WebCodecs [mesuré le 2026-12-07 : échoue sur le PAFF]

Faire maintenant le test de vingt lignes : `VideoDecoder` en
`prefer-software`, nourri d'un segment PAFF, trames fusionnées puis séparées.
**Écrit le 2026-12-07** (banc Chrome, `clientMediaPlayerChrome.test.ts`) :
extrait réel local (`NF_PAFF_SAMPLE`, 1080i High@4.0, `field_pic_flag
= 1` sur toutes les tranches, aucune IDR), jamais commité. La fixture
`paff/field-pictures` ne convient pas : tronquée, ffmpeg y trouve lui-même des
erreurs, et aucun encodeur libre ne produit de PAFF.

| Essai, Chrome de bureau, `prefer-software`                          | Images décodées | Erreur          |
| ------------------------------------------------------------------- | --------------- | --------------- |
| PAFF, trames séparées (une trame par morceau, 20 ms)                | 0 / 50          | `EncodingError` |
| PAFF, trames fusionnées (deux trames par morceau, 40 ms)            | 0 / 25          | `EncodingError` |
| témoin entrelacé en images entières, départ sur une IDR             | 25 / 25         | —               |
| témoin entrelacé en images entières, départ sur une image I non IDR | 23 / 25         | —               |

Le dernier témoin écarte l'autre cause possible : Chrome accepte de partir
d'une image I non IDR (les deux images manquantes sont des B du GOP ouvert
qui renvoient au GOP précédent). **C'est le codage en trames séparées qui
est refusé**, par WebCodecs comme par MSE — le même décodeur, comme
pressenti dans la veille.
**Conséquence** : WebCodecs ne remplace pas (f) ; l'étape 6 (prototype du
décodeur de secours) est ouverte, bornée par ses seuils. Veille : le ticket
Chromium à ouvrir (§ a) ; crbug 424836493 et w3c/webcodecs #650 ne visent
pas ce cas.

### f — WebAssembly : seulement un décodeur vidéo de secours [décidé ; module écrit le 2026-12-09 : mono-fil, poste de bureau seul]

**Uniquement** comme décodeur vidéo de secours pour les flux que le navigateur
refuse (le PAFF dans Chrome), **sur poste de bureau**, en **module optionnel
hors budget**, et **après un prototype mesuré**. Tout le reste reste sans
WebAssembly :

- **conversion de flux** : de la manipulation d'octets, que hls.js fait en
  TypeScript dans un worker, et nos fonctions de `format/` aussi ;
- **désentrelacement** : le GPU (WebGL, testé à l'octet près contre bwdif) fait
  mieux qu'un calcul sur le processeur ;
- **traitement du son sur Pi 3** : mesuré sans gain en temps réel (M8,
  `0036-media-console-performance-pi.md`).

Le Pi 3 garde le ré-encodage : un décodage 1080i en WebAssembly n'y est pas
crédible. Le prototype — décodeur `h264` de ffmpeg compilé par nous (LGPL),
dans un Worker, le son restant dans MSE, l'image rendue par le pipeline WebGL
existant — doit franchir ces seuils pour continuer :

| Question                                            | Seuil pour continuer                      |
| --------------------------------------------------- | ----------------------------------------- |
| WebCodecs logiciel décode-t-il le PAFF ? (e)        | s'il passe : pas de WebAssembly du tout   |
| Le décodeur en WebAssembly décode-t-il le segment ? | 100 % des images                          |
| Vitesse, portable de 5 ans, mono-fil, Worker        | ≥ 2 fois le temps réel (50 i/s en 1080i)  |
| Poids                                               | ≤ 500 Ko gzip                             |
| hls.js accepte-t-il un TS sans vidéo (`fLoader`) ?  | son continu en direct, 10 min sans erreur |
| Synchronisation image / son                         | écart ≤ 40 ms, stable                     |

**Prototype mesuré le 2026-12-07** (ffmpeg 7.1, décodeur
`h264` et son analyseur seuls, `--disable-everything --disable-asm`, LGPL ;
Emscripten 7.0.3, `-O3 -msimd128 -flto`, mono-fil ; une enveloppe C qui
décode un flux Annex B et rend une empreinte MD5 de chaque image) sur un
extrait réel 1080i PAFF de 10,7 s (High, 1920×1080, 267 images), dans Node
(le moteur V8 de Chrome) :

| Seuil                  | Mesuré                                                      |                |
| ---------------------- | ----------------------------------------------------------- | -------------- |
| 100 % des images       | 267 / 267, **empreintes identiques** au ffmpeg natif        | franchi        |
| ≥ 2 fois le temps réel | **58,8 i/s = 2,35×** (portable de 2018, i9-8950HK, un cœur) | franchi, juste |
| ≤ 500 Ko gzip          | **380 Ko** (WebAssembly 375 Ko, colle JS 4 Ko)              | franchi        |

Repère : le ffmpeg natif, avec son assembleur, décode le même extrait à
117 i/s sur un cœur. La marge de vitesse est mince : le rendu (envoi des
plans YUV à WebGL) et le son ne sont pas comptés.

**Intégration dans Chrome mesurée le 2026-12-08** (page, Worker, banc). Chrome 158 sans écran, même portable,
hls.js 1.7.4 **non modifié** ; le direct est servi par le banc en fenêtre
glissante (6 segments de 2 s) calée sur l'horloge. Le montage :

- un `fLoader` (chargeur de fragments de hls.js) coupe chaque segment TS :
  les PES vidéo partent au Worker, et hls.js reçoit un **TS son seul** —
  paquets vidéo retirés, PMT réécrite sans la piste vidéo, CRC recalculé
  (1,9 ms par segment, fil principal). hls.js n'ouvre alors qu'un
  `SourceBuffer` audio ;
- le Worker décode (même décodeur, sortie des plans YUV et du PTS de chaque
  image) ; au plus **12 images décodées d'avance** (0,48 s, 36 Mo en 1080),
  les tampons revenant au Worker une fois affichés ;
- la page dessine en WebGL (Y, U, V en trois textures, 0,43 ms par image)
  l'image dont l'intervalle contient `video.currentTime` : l'horloge est
  celle du son, temps du média = (PTS − `initPTS`) / `timescale`, donnés
  par l'événement `INIT_PTS_FOUND` de hls.js.

| Seuil                                     | Mesuré                                                                                                                                                                                                                                             |         |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| son continu en direct, 10 min sans erreur | extrait réel 1080i PAFF bouclé sur 11 min : **0 erreur hls.js, 0 arrêt**, une attente (le démarrage) ; latence au direct stable (8-9 s pour 9), tampon son 7-8 s ; horloge du son à 12 ms de l'horloge système en 10 min                           | franchi |
| écart image / son ≤ 40 ms, stable         | source synthétique 1080i (éclair blanc + bip de 40 ms aux mêmes PTS, toutes les 2,04 s), 10 min : **285 paires, médiane +3,5 ms, plage −6,3 à +14,4 ms**, la même sur chaque cinquième de l'essai (témoin : Chrome décodant lui-même, −33 à −7 ms) | franchi |

Écart de bout en bout : instant où le bip sort du graphe audio
(`AudioWorklet` derrière `createMediaElementSource`, ramené à l'horloge de
la page par `getOutputTimestamp`) contre instant d'affichage de l'éclair
(rappel `requestAnimationFrame` + une trame). Sans la trame d'affichage, la
plage serait −23 à −2 ms : le seuil tient dans les deux lectures. La période
de 2,04 s n'est pas un multiple de la trame de 60 Hz (à 2 s, l'éclair
retombait toujours à la même phase et l'écart paraissait faussement figé à
±1 ms). Sur le PAFF même, l'écart n'est pas mesurable (pas d'éclair dans un
extrait réel) ; ses images sortent aux PTS du ffmpeg natif (267/267
identiques), le reste de la chaîne est le même.

Sur les 10 min du PAFF : 14 221 images décodées à **58-59 i/s dans le
Worker** (plans recopiés compris, soit 2,3× le temps réel), 0 famine sur
9 min, puis **un accroc** vers 585 s : la file d'images tombe à 2, le
décodeur a ralenti environ 6 s (une autre charge sur la machine,
probablement ; non prouvé) — 8 images jetées, environ 1 s de gel cumulé.
Avec 0,48 s d'avance et 2,3× de marge, le décodeur a peu de réserve.

Ce que le module devra reprendre du prototype :

- **ranger les images par PTS** : à une rupture (couture, discontinuité,
  zap) le décodeur rend l'ordre des POC, pas celui des PTS (110 images
  reclassées en 10 min sur la couture de la boucle) ;
- **jeter une image trop vieille** (au-delà de deux trames) plutôt que la
  montrer : après un saut de l'horloge, le décodeur rattrape ;
- l'avance bornée et les tampons rendus (mémoire stable : 45 Mo de tas JS
  sur 10 min) ; poids inchangé : 374 Ko gzip, colle JS 4,5 Ko.

Non mesuré : un vrai périphérique de sortie (Chrome sans écran a une sortie
son factice, `outputLatency` à 0 — un casque Bluetooth ajoute 100 à 200 ms
que Chrome dit compenser dans `currentTime`, à vérifier sur le Mac avec
écran) ; le plein écran et l'image dans l'image (perdus, coût connu) ;
Firefox et Safari (hors périmètre : le module ne sert qu'à Chrome de bureau).
Deux défauts du banc lui-même, trouvés et corrigés en route : `ffmpeg -re`
ne tient pas exactement le temps réel (la latence au direct fondait), et
la boucle de l'extrait laissait 0,3 s de silence absent à chaque couture
(son ré-encodé, vidéo PAFF intacte, empreintes vérifiées).

**Les cinq seuils sont franchis.** Écrire le module (optionnel, hors budget,
chargé à part, LGPL, en Worker) **reste une décision de l'auteur** : le gain
est le PAFF en pleine qualité sur Chrome de bureau sans ré-encodage du Pi ;
le coût, ce qui suit.

Le prototype et ses deux bancs sont rangés **dans l'application**, comme la
tranche `strip` : `app/frontend/wasm/wasmH264/` (recette `build.sh`, qui
redonne le binaire mesuré à l'octet près ; mode d'emploi des bancs dans son
`README.md`). Pas dans la lib : il ne sert que ce projet privé.

Coûts à ne pas sous-estimer : LGPL (module chargé à part, sources fournies),
brevets H.264, en-têtes COOP/COEP si multi-fil, perte du plein écran et de
l'image dans l'image natifs (la `<video>` ne montre plus l'image).

**Le module, écrit le 2026-12-09** (application : `frontend/src/wasmVideo.ts`,
son Worker, `tsVideo.ts`). Décidé par l'auteur : **mono-fil**. Les fils
exigent une page isolée (COOP/COEP), donc HTTPS et l'accord de chaque
ressource d'une autre origine : non servis. Le montage diffère du prototype
sur un point : le serveur sert déjà la vidéo seule (`tsv.m3u8`) et chaque
langue à part, il n'y a plus de TS à couper.

- **hls.js ne lit que le son** : un `pLoader` réécrit le manifeste principal,
  la variante pointe sur la piste son préférée (ou celle par défaut). Mesuré
  sur un direct simulé : hls.js la lit comme « son dans la variante », UN
  seul téléchargement, et le changement de langue reste à chaud, dans les
  deux sens, sans nouvel `INIT_PTS_FOUND` (l'origine des temps ne bouge pas) ;
- **la vidéo est suivie par le module** : liste relue toutes les demi-durées
  cibles, chaque segment lu une fois, ses PES extraits (`videoPes`) et gardés
  jusqu'à 90 segments (le différé d'une minute tient : la pause continue de
  charger). Le premier segment se choisit par la **date**
  (`EXT-X-PROGRAM-DATE-TIME`), pas par le numéro : la vidéo copiée se coupe
  sur ses images clés et les numéros divergent de ceux du son ;
- **deux portes dans la lib**, génériques : `hlsAttach` (chaque instance
  hls.js, pour `INIT_PTS_FOUND`) et `frames` (le compteur des images
  montrées, qui nourrit la première image et le chien de garde D4) ;
- **le rendu** : YUV → RVB en WebGL sur un canvas hors du document (BT.709
  au-delà de 720 lignes, BT.601 sinon), puis le rendu `bwdif` de la lib
  (`createRenderer`), deux trames par image, dans le canvas de l'élément ;
  l'image dont l'intervalle contient `video.currentTime`, plus vieille que
  80 ms : jetée ; avance du décodeur bornée à 12 images.

**Premier essai réel (2026-12-10)**, deux défauts trouvés et corrigés :

- **machine saturée → écran noir** : chaque image arrivait en retard et était
  jetée ; rien ne s'affichait et le chien de garde relançait (3 ouvertures,
  première image à 17,6 s). Désormais, la plus récente est montrée même en
  retard, et au-delà de 1,5 s de retard le décodeur repart du segment de
  l'horloge (jamais du milieu d'un segment : pas d'image clé). Au banc, 16 fils
  saturant la machine : l'image avance au ralenti, aucune relance, et l'essai
  réel conclut « lent » (0,69×) ;
- **langue comparée sur deux lettres** : `qad` (audiodescription) désignait
  `qaa` (version originale). La variante doit être la piste que hls.js choisit
  par égalité exacte (`audioPreference`) : sinon deux pistes son se chargent.
  Comparaison entière, aux équivalences ISO 639-2 ↔ BCP 47 près (`Intl.Locale`).

Sur le vrai direct 1080i PAFF, en lecture continue : première image 0,6 s,
2,5 × le temps réel, 1 image en retard sur 2 239 en 90 s.

**Le testeur** (jamais le nom du navigateur) : d'abord ce qu'il faut
(WebAssembly avec SIMD, Worker, WebGL dont le rendu n'est pas logiciel),
puis l'essai réel sur le flux. Les 50 premières images sont écartées (V8
exécute d'abord le module par son compilateur de base, puis par
l'optimisé : mesurer tout de suite, c'est mesurer le plus lent), puis
mesure sur 100 images : décodage ≥ 1,5 × le temps réel, images en retard ≤
10 % une fois l'horloge rattrapée, paquets refusés ≤ 5 %. Un verdict
négatif est retenu par le navigateur (trop lent : un jour, la machine était
peut-être occupée ; cassé : un mois) et l'application repasse à la variante
ré-encodée. L'application seule décide où l'essayer : poste de bureau
(pointeur précis), moteur hls.js, **jamais la TV** (le GPU de la carte n'y
désentrelace que ~4 images/s en plein écran).

| Mesure (Chrome sans écran, i9 2018, direct simulé de l'extrait 1080i PAFF bouclé) | Résultat                                                                 |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| première image                                                                    | 0,95 à 1,7 s                                                             |
| vitesse, préchauffage écarté                                                      | 1,9 à 2,0 × le temps réel                                                |
| images en retard                                                                  | 0 entre les coutures de la boucle (le son du banc y a un trou de 1,24 s) |
| changement de langue, pause de 15 s puis reprise                                  | à chaud ; la reprise repart au même point, image comprise                |
| même essai, machine saturée (une autre suite de tests en parallèle)               | 15 images/s : verdict « lent », ce que l'essai doit attraper             |

Limites connues : une image progressive passe aussi par `bwdif` (sur une
zone immobile il retisse la pleine résolution, une zone qui bouge perd un
peu de définition verticale) ; plein écran et image dans l'image natifs
perdus (la `<video>` ne montre plus l'image). Reste à mesurer : un vrai
direct servi par le relais, sur un poste avec écran.

La tranche de console en WebAssembly (`frontend/src/wasmStrip/`) reste ce
qu'elle est : une preuve de concept de traitement audio, sortie de la lib le
2026-12-06.

## Le lecteur parfait : priorités

Le streaming d'abord (D0). Classement de la veille, retenu.

| Indispensable                                                                                 | Plus tard                                                                          | Hors périmètre                          |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------- |
| Démarrage rapide, reprise sur coupure                                                         | LL-HLS (le serveur doit produire des parts)                                        | DASH / CMAF (prévu par `IStreamEngine`) |
| TS entrelacé (images entières), désentrelacement GPU                                          | ABR (l'interface le prévoit)                                                       | DRM / EME                               |
| PAFF par négociation avec le serveur (a)                                                      | Sous-titres générés (Epic #621)                                                    | Hors ligne                              |
| Multi-langues, audiodescription en piste son                                                  | HEVC / AV1, sondés par `MediaCapabilities`                                         | Multiview sur Pi 3                      |
| Télétexte → WebVTT (côté serveur, d)                                                          | Vignettes, trick play ; chapitres tirés du guide                                   |                                         |
| Statistiques de qualité minimales, chien de garde (D4)                                        | Image dans l'image, Document PiP (la voie pour une image dans l'image avec canvas) |                                         |
| Reprise de lecture des enregistrements                                                        | AirPlay, Chromecast, Remote Playback                                               |                                         |
| Media Session (précédent / suivant = zapping)                                                 | WebGPU (veille ; WebGL reste la cible)                                             |                                         |
| Plein écran (piège iPhone : plein écran de la seule `<video>`, sans le canvas — à documenter) | Décodeur WebAssembly de secours (prototype, f)                                     |                                         |
| Accessibilité dès les premières commandes                                                     | Amélioration des dialogues par la console Web Audio (différenciateur)              |                                         |
| Télécommande, navigation au clavier (JavaScript maison)                                       |                                                                                    |                                         |
| Test WebCodecs (e)                                                                            |                                                                                    |                                         |

## Les entrées [décidé]

| Entrée publique                      | Contenu                                                                                           | Budget (b)                |
| ------------------------------------ | ------------------------------------------------------------------------------------------------- | ------------------------- |
| `@nodefony/media/web/player`         | le moteur : `createPlayer`, `IStreamEngine`, adaptateurs `hlsjs` et `native`, types               | ≤ 10 Ko                   |
| `@nodefony/media/web/player/element` | `defineNodefonyPlayer(tag = "nodefony-player")` : le Web Component                                | ≤ 8 Ko en plus du moteur  |
| `@nodefony/media/server`             | `createHlsAssistant`, `openTsVod`, `createHlsLiveRelay`, `createTsLive` : l'assistant serveur (d) | ≤ 15 Ko (14,79 Ko mesuré) |

- **Le nom suit l'API** : `createPlayer` s'importe de `…/player`, l'élément
  `<nodefony-player>` de `…/player/element`. Un nom comme `…/stream` aurait
  désigné le principe (D0), pas ce qu'on importe.
- **`PlayerAudio` déménage** de `web/player/` à `web/console/` au début de
  l'étape 2 : c'est une console (une tranche `ChannelStrip` sur le moteur
  audio), sa vraie place. Son import public ne change pas : il reste publié
  par `@nodefony/media/web`. Seuls bougent un chemin interne et les mentions
  du fichier dans le plan de migration.
- **L'élément est une entrée à part, et se déclare par une fonction** : la
  classe `extends HTMLElement` est créée dans `defineNodefonyPlayer()`, pas au
  premier niveau du module. L'entrée se charge donc sans DOM (garde 5 du
  contrôle isomorphe), n'a aucun effet à l'import (D2), et l'application
  choisit le nom de la balise. L'appel est idempotent.
- **Le moteur ne tire ni la console son ni le désentrelaceur** (garde 3) :
  `createPlayerAudio` et `deinterlace` lui sont **passés** par l'application
  (options), jamais importés par lui — sans quoi les 22 Ko de `web` et les
  7 Ko de `web/video` entreraient dans ses 10 Ko.

## Contraintes héritées

- **Isomorphie et contrôle** (`tests/clientMediaIsomorphic.test.ts`) : la
  nouvelle entrée est une entrée `web`, elle se charge sous Node sans DOM
  (garde 5), compile sous les options strictes du paquet (garde 6), et ses
  `.d.ts` publiés passent `stripInternal` (garde 7). Le Web Component ne se
  déclare (`customElements.define`) qu'à l'import de son entrée, jamais à
  l'import du moteur.
- **Budgets** : contrôlés comme les autres entrées (D13, b).
- **L'application n'entre que par `#media…`** (`tests/mediaImports.test.ts`) :
  deux entrées de plus dans le champ `imports` et dans `ENTRIES` (voir
  « Les entrées », ci-dessous).
- **Migration** : rien dans le lecteur ne dépend de l'application d'origine ; il part dans
  `@nodefony/media/web/player` avec le reste de la lib (epic #459, le plan de migration).
- **Tests** : la logique du moteur (choix du moteur, capacité PAFF, reprises,
  chien de garde, déplacements) sous Node, sur un faux `<video>` ; la lecture
  réelle — décodage, variantes PAFF, déplacements, désentrelacement à l'écran —
  dans le banc Chrome sans écran déjà en place (`tests/headlessChrome.ts`), sur
  les fixtures techniques (trames séparées, images entières).

## Plan

Chaque étape est livrable seule et vérifiable :

1. **PAFF en enregistrement, dans l'application** (voie décidée, reportée :
   la lib passe d'abord). Le Pi 3 ne réencode pas pendant la lecture —
   mesuré sur l'enregistrement n° 6 : 0,78× segment par segment, 0,86× en
   continu, 1,04× au mieux sans filtre de boucle. Voie retenue : une version
   1024×576 **préparée en tâche de fond** après l'enregistrement (`nice 19`,
   un à la fois, ~1,1 Go/h sur la carte SD, lisible pendant la préparation),
   servie à Chrome et au kiosque ; Safari garde l'original. La copie
   réassemblée ne suffit pas (a). _Fini quand_ : un enregistrement PAFF 1080i se lit
   et se déplace dans Chrome et dans le kiosque. Côté serveur, elle survit à
   l'étape 4 : le moteur demandera cette variante par sa capacité PAFF.

   _Décidé par l'auteur le 2026-12-07_, après les essais iPhone (l'iPhone
   décode le PAFF mais le fait scintiller) : **lisible une fois prête** (pas
   pendant : un fichier qui grandit demanderait un second chemin, celui du
   direct) ; **servie à tous les navigateurs** — la règle de la lib quand la
   page ne déclare rien, Safari sur Mac compris ; **préparée d'office**,
   effacée avec l'enregistrement.

   _Écrit le 2026-12-07_ (`nodefony/service/pvrPrepare.ts`) : la box
   verse l'enregistrement dans DEUX ffmpeg (le montage du direct ré-encodé,
   imposé par l'encodeur matériel) — les réglages mesurés du direct
   (`field=top` puis 1024×576 pour la HD, `yadif` pour la SD, hauteur lue par
   `ffprobe`), son recopié, `nice 19` ; le second écrit UN `.ts` et une liste
   HLS à plages (`single_file`) dont chaque entrée part d'une image clé :
   l'index que demande l'assistant, sans relire le fichier. En pause
   (`SIGSTOP`) pendant un direct ré-encodé. L'assistant la sert par son
   crochet `reencode` ; la liste des enregistrements dit « préparation X % ».
   Éprouvé sur le Mac (encodeur `videotoolbox`) : extrait PAFF réel → 1024×576
   progressif, décodé sans erreur, accepté par `openTsVod`. **Mesuré sur le
   Pi le 2026-12-07** : l'enregistrement PAFF 1080i de 5,5 min (210 Mo)
   préparé en 318 s, **1,04 fois le temps réel** (aucun direct en même
   temps) ; 97 Mo ; servi par l'assistant en 1024×576 progressif, décodé
   sans erreur. **Défaut trouvé le même soir** : le second enregistrement
   (13 min) a échoué — mis en pause 2 min 20 pendant un direct ré-encodé, la
   lecture HTTP en attente a été coupée par la box (`terminated`) à la
   reprise. Corrigé : un flux coupé est relu à l'octet atteint (`Range`),
   ffmpeg n'y voit rien ; une préparation en échec est retentée trois fois.
   **Lu par l'auteur le 2026-12-07** : l'enregistrement préparé se lit dans
   Chrome (qui refusait l'original) et sur l'iPhone (qui le faisait
   scintiller). Après la correction, le second (13 min, 482 Mo) préparé en
   689 s, lu dans Chrome. Tant qu'une version n'est pas prête, la page
   remplace le libellé `decode` de l'élément par l'état de la préparation.
   **Reste** : le kiosque.

2. **Le moteur** (D0, D1, D4) : `createPlayer`, `IStreamEngine` (`hlsjs`,
   `native`), capacité PAFF, état, événements, codes d'erreur, chien de garde ;
   tests Node et banc Chrome ; test WebCodecs (e). _Fini quand_ : il lit une
   fixture en images entières et une en trames séparées, en direct et en VOD,
   change de piste son, se déplace dans la VOD, reprend après une coupure
   provoquée et signale un flux muet, dans Chrome sans écran — chaque capacité
   avec son critère chiffré, dont le temps jusqu'à la première image.
   _Fait le 2026-12-07_ : `PlayerAudio` déménagé ; le moteur
   (`createPlayer`, adaptateurs, contrat, chien de garde, `probePaff`) et ses
   tests Node ; zone `web/player` au contrôle isomorphe (hls.js par son seul
   adaptateur). La console son et le désentrelaceur se branchent par
   `attach` (une fonction `(video, moteur) => { stop() }`). Le segment
   d'arrivée ne vise que les segments vidéo (`main`) : les pistes son
   séparées ont leur propre suite de numéros.

   **Banc Chrome** (`clientMediaPlayerChrome.test.ts`, 2026-12-07) : médias
   synthétiques générés par ffmpeg (H.264 entrelacé en images entières, deux
   pistes son, segments de 2 s), serveur local, hls.js réel. Mesures de trois
   passages, **sur la machine de développement et en local** — rien ne dit le
   temps sur le Pi :

   | Capacité                                     | Critère                        | Mesuré                 |
   | -------------------------------------------- | ------------------------------ | ---------------------- |
   | Première image, VOD                          | ≤ 3 s                          | 410–568 ms             |
   | Première image, direct (fenêtre glissante)   | ≤ 3 s                          | 26–29 ms               |
   | Changement de piste son (à chaud, D5)        | entendue ≤ 3 s, sans recharger | 365–367 ms, 0 attente  |
   | Déplacements dans la VOD réparée             | 5/5 à ±0,5 s, `at` demandé     | 5/5, 21–42 ms          |
   | Reprise après coupure (503 pendant 4 s)      | ≤ 6 s après la coupure         | 1,07–2,08 s            |
   | Flux figé sans erreur (segments muets)       | `stalled` ≤ seuil + 1,5 s      | seuil + 4 à 11 ms      |
   | `probePaff`, témoin en images entières       | `native`                       | `native`               |
   | `probePaff`, extrait réel en trames séparées | `none`                         | `none`                 |
   | Lecture du PAFF par hls.js                   | erreur codée en moins de 8 s   | `decode` en 331–411 ms |

   La mesure de la première image par le moteur est contrôlée contre une
   mesure de la page seule (`requestVideoFrameCallback`) : écart ≤ 11 ms.

   Les cas PAFF lisent un extrait réel **local, jamais commité**, désigné
   par `NF_PAFF_SAMPLE` ; sans lui, ils sont sautés et le disent.

   **Trames séparées** : le critère « lit une fixture en trames séparées »
   n'est pas tenable dans Chrome côté client — mesuré, ni MSE ni WebCodecs ne
   les décodent. Le moteur y fait ce qui est en son pouvoir : il le
   diagnostique (`probePaff` → `none`, déclaré au serveur) et s'arrête sur une
   erreur codée en 0,4 s. La lecture passe par la variante du serveur
   (étapes 1 et 5), ou par le décodeur de secours (étape 6).

   _Reste_ : l'entrée `#media/web/player` dans `package.json`, avec
   l'étape 4, quand l'application l'importera.

3. **Le Web Component** (D2) : contrat `HTMLVideoElement`, commandes, plein
   écran, télécommande. _Fini quand_ : une page HTML sans framework et une page
   React 19 l'emploient sans adaptateur ; navigation au clavier et accessibilité
   vérifiées dans le banc.

   _Fait le 2026-12-07_. Banc `clientMediaPlayerElementChrome.test.ts`
   (Chrome sans écran, médias ffmpeg, décor commun `playerBench.ts`), 8 cas,
   tous verts :

   | Cas                                      | Résultat                                                                                                                                   |
   | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
   | Page HTML sans framework, en balisage    | première image 406–548 ms ; événements média relayés ; `firstframe`, `statechange` sortent du Shadow DOM                                   |
   | Balise au choix, posée avant déclaration | mise à niveau ; `defineNodefonyPlayer` idempotent                                                                                          |
   | Page React 19.3.1, `createElement`       | `options` posé en propriété, jamais en attribut ; `onfirstframe`, `onstatechange` reçus ; démontage : moteur détruit, plus aucun événement |
   | Télécommande et clavier                  | OK, Espace, ±10 s, parcours des commandes en boucle, muet, langue suivante (lecture reprise en 158–169 ms), plein écran et Retour          |
   | Direct                                   | « Direct », pas de barre de position, gauche et droite laissées à l'application                                                            |
   | Commandes de l'application (slot)        | barre de secours non rendue ; bas conduit le focus aux commandes de l'application                                                          |
   | axe-core, en lecture                     | 0 violation (Shadow DOM compris)                                                                                                           |
   | Erreur définitive                        | `error` sans bulle, `reason: "network"`, message en `role=alert`, « Réessayer » ; 0 violation                                              |

   La première image de la page React (28–38 ms) bénéficie du cache HTTP du
   cas précédent : elle ne mesure que l'élément.

   Le banc a trouvé deux défauts, corrigés : la piste son de départ restait
   inconnue (hls.js la choisit après `AUDIO_TRACKS_UPDATED` et ne l'annonce
   que par `AUDIO_TRACK_SWITCHING`, le moteur écoutait `SWITCHED`) ; le nom
   accessible du bouton de langue ne contenait pas son texte visible
   (WCAG 2.5.3).

   _Reste_ : l'entrée `#media/web/player/element` dans `package.json` et la
   livraison de `custom-elements.json` dans le paquet, avec l'étape 4 ; le
   plein écran de l'iPhone (`webkitEnterFullscreen`, sans canvas ni
   commandes) est écrit mais pas mesuré sur l'appareil.

4. **Bascule de l'application** [en cours] : `RecordingPlayer.svelte` puis
   le lecteur du direct deviennent des écrans au-dessus du Web Component ; ce
   qui est propre au fournisseur reste autour (c). _Fini quand_ : les deux
   anciens lecteurs n'ont plus de code de lecture, et la TV, le Mac et l'iPhone
   lisent le direct et les enregistrements, PAFF compris.

   _`RecordingPlayer.svelte` fait le 2026-12-07_ : 291 → 87 lignes, un écran
   au-dessus de `<nodefony-player entry>` (sauts de 30 s et Fermer autour,
   désentrelaceur par `canvasRenderer`, coupé en kiosque). Entrées
   `#media/web/player` et `#media/web/player/element` dans `package.json` ;
   balise déclarée pour svelte-check (`frontend/src/nodefonyPlayer.d.ts`).
   Sondé sur les vrais enregistrements servis par le Pi : n° 5 lu (première
   image 0,8–1,2 s, saut réparé 0,7–0,9 s) ; n° 4 et 6 (PAFF) en erreur
   `decode` codée, comme l'ancien lecteur qui ne les lisait pas non plus —
   l'étape 1 les rendra lisibles.

   _Le lecteur du direct basculé le 2026-12-07_ (déployé sur le Pi le même
   jour ; essai sur la TV, le Mac et l'iPhone en attente) : plus aucun code de lecture — ni hls.js, ni
   détection du HLS natif, ni minuteurs de garde. Le Web Component, sans
   `controls` (une surface : gestes, attente et erreur restent ceux de
   l'écran), lit avec `retries: 0` : il rattrape sur place, veille, et rend
   chaque panne **codée** ; l'écran garde sa politique de fournisseur —
   rouvrir la chaîne par le flux SSE (5 essais, sans fin en kiosque),
   quitter le chemin des langues (TS → fMP4), changer de qualité. Le
   changement de langue bascule à chaud (D5), sans rouvrir la chaîne. Ce
   que la bascule a demandé à la lib, sans fournisseur : `suspend()` (pause
   longue), `state.bitrate`, les attributs `X-…` des pistes (`X-DEGRADED`),
   l'élément sans commandes réduit à une surface, `load()` corrigé.
   _Validés par l'auteur le 2026-12-07_ : la relance unique d'un `decode`
   avant toute image (D4) et `retries: 0` avec la politique de relance tenue
   par l'écran du direct.
   _Premier essai réel (2026-12-07), corrigé_ :
   - canvas du désentrelaceur montré en 4:3 (taille codée, `object-fit:
contain`), la `<video>` visible sur les côtés : il prend désormais le
     format d'affichage (`videoWidth / videoHeight`), surchargeable par
     `--nodefony-player-aspect` pour un navigateur qui ignore les pixels non
     carrés ;
   - direct en pause : hls.js recalait au direct, même en pause, passé
     `liveMaxLatencyDuration` (voulu par hls.js, issue #5678) ; la limite est
     levée pendant la pause et rendue à la reprise. Pas de `stopLoad()` dès
     la pause : le Pi garde la chaîne tant que les manifestes sont relus ;
   - différé du direct (option `timeshift`, en secondes ; 60 dans l'écran du
     direct, la minute de libération de la chaîne) : pendant la pause, hls.js
     continue de charger la suite dans le navigateur (tampon et plafond
     d'octets élargis au débit mesuré), la reprise repart où l'image s'était
     arrêtée ; retour au direct sur demande, ou passé le différé. Rien de
     plus au Pi. Banc Chrome, pause de 10 s pour une limite de 6 s : +13,2 s
     à la reprise sans différé, +3,0 s avec (les 3 s jouées) ;
   - TV : bouton « Liste » dans la barre du direct, comme Retour.
   - chronologie du chargement (`state.timeline`, et le détail de
     `firstframe`) : manifeste, premier segment vidéo reçu, remis au
     décodeur, première image, en ms depuis le chargement ; le HLS natif ne
     rapporte que la liste et l'image prête. But : mesurer un zap avant d'y
     toucher (état de l'art : préchargement de la source suivante, dernière
     image gardée, deux `<video>` en option — à décider sur mesures ; la
     dernière image gardée est décidée et faite le 2026-12-07, D6). Un zap
     mesuré sur le banc du cas défavorable : ~29 s, presque tout côté
     serveur (ouverture de la source, premier ré-encodage sans sortie relancé
     après 12 s) ; le lecteur répond en 40 à 160 ms par requête.

5. **L'assistant serveur** (d), écrit ici dans la lib, avec les leviers du
   démarrage rapide (premier segment court, segment suivant préparé) ; il
   part dans le core avec la lib. [VOD faite ; direct à faire]

   _Décidé par l'auteur le 2026-12-07_ : aux normes Fetch, sans framework ;
   la VOD d'abord ; le ré-encodage est un crochet de l'application (la lib ne
   lance aucun processus).

   _Décidé par l'auteur le 2026-12-07_ — **où vit le code serveur** : la
   logique reste dans la lib (`@nodefony/media/server`, sans framework), et le
   core ajoutera plus tard une fine façade Nodefony (service ou contrôleur
   prêt à l'emploi qui appelle `respond()`). Pourquoi : le contrat
   lecteur ↔ serveur (`paff`, `entry`, `at`) reste en UN endroit, versionné
   et testé avec le lecteur ; le code sert aussi hors Nodefony (autre
   serveur, service worker) ; le développeur Nodefony trouve quand même son
   outil côté serveur. Écarté : tout mettre côté serveur du core (contrat
   coupé en deux, dépendance au framework).

   _VOD faite le 2026-12-07_ — entrée `media/server` (`server/`, zone
   `server` + `format` du contrôle isomorphe) :
   - `openTsVod(source)` : une source = des octets lus par plages
     (`IByteSource`, fournie par l'application), les images clés, la taille
     des paquets (188 TS, 192 M2TS) ; PAT/PMT, PID vidéo, PAFF détecté sur
     le début du flux (`hasFieldPictures`, nouveau dans `format/h264`) ;
   - `createHlsAssistant({ open, reencode?, keep, prefetch, segmentMs,
firstSegmentMs })` : `respond(id, file, query)` rend une réponse simple
     (statut, en-têtes, corps), `handle(request)` une `Response` Fetch ;
     contrat du lecteur (`paff` recopié sur chaque segment, `entry`/`at`
     réparés) ; variante ré-encodée servie à `none` (ou rien déclaré) si
     l'application la fournit, sinon la copie ;
   - démarrage rapide : premier segment de 2 s (`planSegments`, paramètre
     `first`), segment suivant lu d'avance pendant que le courant part ;
   - la capacité PAFF est recopiée dans `server` (le budget interdit d'y
     tirer `web/player`) ; un test de types garde les deux identiques ;
   - un contrôleur Nodefony n'a pas de `Request` Fetch : il appelle
     `respond` avec ses `@Param`/`@Query`, et rend `new Response(…)`.

   _Direct, livraison 1 faite le 2026-12-07_ : `createHlsLiveRelay` (§ d,
   « Le direct »), éprouvé au banc. Budget porté à 9 Ko (_décidé par
   l'auteur le 2026-12-07_) : le relais coûte 1,4 Ko, et un serveur qui
   n'importe que `createHlsAssistant` ne le paie pas (exports ESM élagués).
   _Livraison 2a faite le 2026-12-07_ : le relais lit le PAFF en fMP4 et sert
   la copie réassemblée à `merged` ; budget porté à 11 Ko. _Livraison 2b,
   branchement minimal, faite le 2026-12-07_ : les segments du direct de
   l'application passent par le relais ; plages d'octets dans la lib.

   Zap mesuré après déploiement le 2026-12-07 : pas de dégradation.

   Reste : le zap sur la TV ; le branchement complet si une mesure le
   justifie — l'application sert son direct par le relais,
   zap mesuré avant et après sur le banc du cas défavorable —, et le
   crochet `reencode` branché sur la préparation de l'étape 1.

6. **Prototype du décodeur de secours** (f), seulement si le test WebCodecs
   échoue, et borné par ses seuils. _Condition remplie le 2026-12-07_ :
   WebCodecs échoue sur le PAFF (e). **Fait** (2026-12-07 et 08) : les cinq
   seuils franchis (f). Le module lui-même attend la
   décision de l'auteur.

## Conséquences

- Une seule implémentation de la lecture : une correction (comme la capacité
  PAFF) vaut pour le direct, la VOD et toute application.
- Deux entrées publiques à figer avant la migration : leur API (D1, D2)
  passe la même relecture que les autres (plan de migration).
- Le lecteur du direct, le plus riche, est démonté en dernier : il sert de
  référence fonctionnelle jusqu'à la bascule.
- Coût accepté : tant que ni Chrome ni le décodeur de secours ne lisent le PAFF,
  ces chaînes coûtent un ré-encodage au serveur, et le Pi 3 n'en tient qu'un à
  la fois (a).

## Références

- ADR `0034-media-contrat.md` : D9 (façade de lecteur), D11 (codes d'erreur), D12
  (tests), D13 (budgets). ADR `0036-media-console-performance-pi.md` : M8.
- Rapport de veille du 2026-12-06, version 2 (`veille-lecteur-2026-12-06.md`).
- ITU-T H.264 §7.4.3 (`field_pic_flag`), §7.4.2.1.1 (SPS). RFC 8216 (HLS).
  ISO/IEC 14496-12 (fMP4). W3C WebCodecs, registre AVC.
- WHATWG HTML, Custom Elements ;
  [Custom Elements Everywhere](https://custom-elements-everywhere.com/).
- hls.js 1.7.4
  ([README](https://github.com/video-dev/hls.js/blob/v1.7.4/README.md),
  [API](https://github.com/video-dev/hls.js/blob/master/docs/API.md)) ;
  Shaka Player 5.3.7 ; Video.js v10 ; Media Chrome
  ([contrat « élément média »](https://www.media-chrome.org/docs/en/media-element)).
