---
adr: 34
title: "@nodefony/media et @nodefony/media/web — figer le contrat du modèle média partagé et du moteur audio du navigateur"
lang: fr
navTitle: Modèle média et moteur audio
date: 2026-11-29
status: accepted
publish: false
deciders: [Christophe CAMENSULI]
tags: [client, media, audio, web-audio, isomorphisme, release-10]
---

# ADR-0034 — `@nodefony/media/model` et `@nodefony/media/web` : figer le contrat

> Écrit et éprouvé dans une application réelle, à côté du code qu'il décrit
> (le module `@nodefony/media`). Il répond au ticket **#624**, sous-ticket 1 de
> l'epic **#459**. Les veilles et la revue de la D18 qu'il cite sont
> dans [`media/`](media/).

## Statut

**Accepté** par l'auteur le 2026-12-31 (proposé le 2026-11-29). Il ne s'agit plus d'un ADR « design only » au sens de
l'ADR-0007 : une partie du contrat est **déjà implémentée et mesurée** dans une
application réelle. Il s'agit d'un lecteur TV en direct et d'une console de
mixage, sur un Raspberry Pi 3B+, avec un kiosque Chromium, Chrome, Brave et
Safari iOS. Le reste est conçu et reporté.

Chaque décision porte l'une de ces trois mentions :

- **[mesuré]** : implémentée, avec un critère chiffré qui passe ;
- **[écart]** : implémentée, mais contraire à ce que l'epic #459 écrivait ; la
  décision tranche en faveur du terrain ;
- **[conçu]** : non implémentée ; contrat à respecter le jour où elle le sera.

## Contexte

Nodefony 10 n'a aucun traitement média côté client, et aucun vocabulaire
partagé entre trois acteurs : le hub, le boîtier d'apport (#460) et le
navigateur. L'epic #459 a instruit :

- l'état de l'art (§1) ;
- les spécifications (§2) ;
- la transposition d'une console vers Web Audio (§3) ;
- un modèle partagé (§5) ;
- trois couches (§6) ;
- une arborescence (§9) et une esquisse d'API (§10).

Rien ne pouvait s'écrire avant que ce contrat soit figé. Entre-temps, le
sous-ticket 4 (moteur, session, sources typées, routage) a été livré dans
une application réelle, avec une console complète et un lecteur TV. Le terrain a confirmé
le modèle, et en a corrigé plusieurs points. Cet ADR fige le résultat.

### Ce que la brique apporte, et ce qu'elle n'invente pas

Les pièces existent séparément. Relevé de l'instruction de l'epic (§1, le
2026-09-22), **non revérifié pour cet ADR** :

| Qui                                    | Quoi                                                                           | Limite                   |
| -------------------------------------- | ------------------------------------------------------------------------------ | ------------------------ |
| Web Audio API (W3C)                    | graphe de nœuds, `GainNode` comme point de sommation, `PannerNode` HRTF        | des nœuds, pas un modèle |
| Tone.js, classe `Channel`              | tranche de console (volume, pan, solo, mute), envois par nom                   | musique ; solo qui coupe |
| LiveKit, démo « Spatial Audio » (2023) | un `PannerNode` par piste distante                                             | dans une application     |
| Thèse MCT « Meet in Space » (2021)     | HRTF par participant ; intelligibilité et charge cognitive mesurées, au casque | un prototype             |
| Microsoft Teams (2023)                 | audio spatial en conférence                                                    | natif, pas navigateur    |
| Régies broadcast                       | le **mix-minus** (N-1) : le mixage moins la source à qui on le renvoie         | matériel                 |

Aucune bibliothèque ne réunit ces pièces pour des sources WebRTC et des
lecteurs. **Énoncé de nouveauté**, la seule promesse que cet ADR défend :

> une **console** (tranches, bus, solo d'écoute, mix-minus), sous une
> **session** qui absorbe les pièges du navigateur (autoplay, contexte
> suspendu, horloge vidéo asservie), sur un **modèle isomorphe** qui parle la
> même échelle que GStreamer, et dont les **sorties sont des flux**
> (`MediaStream`) autant que des haut-parleurs.

Au 2026-12-05, les quatre termes sont mesurés. Le dernier, les sorties en
flux, avec le mix-minus qu'elles rendent utile, est livré par
nodefony-core#1095 (D6).

La console est un modèle mental, pas une obligation : l'utilisateur réel est
un développeur web, pas un ingénieur du son. D'où la façade de couche 3 (D9),
qui ne montre aucun bus.

## Décisions

### D1 — Deux sous-chemins, un modèle isomorphe et un moteur navigateur [mesuré]

| Sous-chemin               | Contenu                                                                                                                                   | Dépendances                                                     |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `@nodefony/media/model`   | le **modèle** : types, unités, loi de fader, politique par `kind`, balistique, bandes, intensité BS.1770, pistes                          | aucune : ni DOM, ni Web Audio, ni `nodefony`                    |
| `@nodefony/media/web`     | l'**implémentation Web Audio** : moteur, session, graphe, console, points de mesure, vumètres canvas, façade de lecteur, service Nodefony | DOM + Web Audio ; `nodefony/client` pour le seul `MediaService` |
| `@nodefony/media/testing` | [conçu] signaux de référence et rendu hors temps réel pour les tests des applications                                                     | `@nodefony/media/model`                                         |

- **Emplacement** : `src/nodefony/src/client/media/{model,web}`.
- **Aucune dépendance à mediasoup** : le pont vit dans `src/modules/mediasoup`.
- **Invariant** : un test prouve que `model/` n'importe ni `nodefony`, ni un
  symbole DOM, ni Web Audio.
- **Invariant** : aucune globale Node au chargement. Garde :
  `src/tests/clientBundleNoProcess.test.ts`, qui importe chaque entrée de
  `dist/client/` dans un Node privé de `process`. Sa liste `ENTRIES` est
  écrite en dur : les deux sous-chemins média y sont ajoutés, sinon ils ne
  sont pas gardés.

### D2 — Le vocabulaire partagé [mesuré, deux écarts]

Les types du §5 de l'epic sont repris **à l'identique**, sauf deux écarts :

| Type               | Contrat                                                                                                                                         |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `SourceKind`       | `"voice" \| "music" \| "broadcast"`, **obligatoire, sans défaut**. Un `attachSource` sans `kind` est refusé par le compilateur.                 |
| `ChannelLayout`    | `"mono" \| "stereo" \| "5.1" \| "7.1" \| number` ; `input` observé, `output` choisi ; une disposition nommée fait une tranche multicanale (D21) |
| `ILevel`           | `{ peak, rms, at }`, en dBFS et en ms. **Même échelle** que GStreamer `level`, mesurée à 0,00 dB près sur le même fichier.                      |
| `Gain`             | décibels ; `-Infinity` = fermé                                                                                                                  |
| `IMixMinusSpec`    | `{ from: busId, exclude: sourceId[] }` [conçu]                                                                                                  |
| `ITrackDescriptor` | `{ id, kind, layout, label, deviceId?, programId?, lang?, role? }` **[écart : `lang` et `role` ajoutés]**                                       |
| `IProgram`         | `{ id, label, tracks }`                                                                                                                         |
| `ILatencyReport`   | `{ base, output, roundTrip? }` en ms, **`null` admis** **[écart]**                                                                              |

**Pourquoi `lang` et `role`.** Une même chaîne porte plusieurs pistes :
français, VO (`qaa`), audiodescription (`qad`), allemand (`deu`). Leur ordre
change d'une ouverture à l'autre, et l'ensemble change d'une qualité à l'autre.
Une piste se désigne donc **par sa langue, jamais par son index**.

Le rôle (`main`, `original`, `description`) se déduit du code de langue par
convention, car aucun diffuseur observé ne le signale. EN 300 468 §6.4.11 le
prévoit pourtant (`supplementary_audio_descriptor`).

**Pourquoi `null`.** Au moment de la création du contexte, `outputLatency` vaut
0 et ne prend sa valeur réelle (32 à 48 ms) qu'ensuite. En `"playback"`,
`baseLatency` vaut 21,3 ms : la fourchette « 3 à 12 ms » de l'epic §10 est
fausse. `null` veut dire « le moteur ne le sait pas encore » ; `0` mentirait.

### D3 — La politique par `kind` : niveau permis, traitement interdit [mesuré, écart]

Un **traitement** est ce qu'une source a le droit de subir. La liste est
fermée : `Treatment` dans `model/policy.ts`. L'implémentation a dû séparer deux
notions que l'epic confondait sous « gain » :

- **`gain`** : le gain d'entrée de la tranche (trim). Il **transforme** la
  source.
- **`fader`** : le niveau de la tranche **dans le mix**. Il ne change pas le
  programme, seulement sa place.

| `kind`      | Permis                                                                                                        | Interdit                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `voice`     | `level`, `loudness`, `gain`, `fader`, `mute`, `speech`, `spatial`, `voicePreset`, `insert`, `channels`, `pan` | `ducking`, `normalize`, `noiseReduction` hors `voicePreset`                                  |
| `music`     | `level`, `loudness`, `gain`, `fader`, `mute`, `ducking`, `insert`, `channels`, `pan`, `normalize`             | `spatial`, `speech`, `voicePreset`, `noiseReduction`, `voiceCompressor`                      |
| `broadcast` | `level`, `loudness`, **`fader`, `mute`**                                                                      | **tout traitement** : `gain`, `insert`, `channels`, `pan`, `spatial`, `ducking`, `normalize` |

**Écart : un `broadcast` se mixe.** L'epic disait « route directe, 0 dB, tout
traitement interdit ». Sur une console, c'est inutilisable : on ne pouvait ni
baisser ni couper une radio, ce que l'utilisateur a refusé. Le contrat devient :

- **niveau par défaut 0 dB** : à 0 dB, la sortie de la tranche est l'entrée
  **bit pour bit** dès le premier échantillon (écart mesuré : 0) ;
- **aucun traitement possible** : trim, coupe-bas, mono et balance lèvent
  `MediaPolicyError` ;
- **couche 1 inchangée** : `engine.connect()` d'un `broadcast` reste un câble
  **direct, sans nœud**, et un `gainDb` sur ce câble est refusé. Le critère du
  sous-ticket 4 (« traverse à 0 dB sans nœud inséré ») reste vrai à la lettre
  en couche 1. Seule la console insère **un** nœud de niveau, qui porte son
  fader et son mute.

**Deux traitements, `placement` et `upmix`** [livrés le 2026-12-10, D14] :
`placement` place une tranche sur N enceintes par des gains seuls ; il est
permis à `voice` et à `music`. `upmix` diffuse une tranche stéréo sur les
enceintes ; il est permis à `music` seule. `spatial` (HRTF) reste réservé à
`voice`.

**La TV est une source `music`, pas `broadcast`.** C'est le **spectateur** qui
règle son écoute (dialogue, nuit, mono), pas une régie qui doit transmettre le
programme intact. `broadcast` est réservé à ce qui doit traverser sans
traitement : un apport de régie, un boîtier (#460), une radio dans une console.

### D4 — Le moteur (couche 1) [mesuré]

- **Un seul `AudioContext` par page**, détenu par le moteur. Le moteur le
  **reçoit** (`createContext` injectable). C'est ce qui permet de tout prouver
  hors temps réel, dans Chrome comme sous Node.
- **Aucun contexte avant le premier usage** : une page qui n'ouvre pas le son
  ne paie rien.
- **Session** : `suspended`, `running` et `closed` (spécification), plus
  `interrupted`, relayé quand le navigateur le fournit (la lib DOM de
  TypeScript le déclare déjà).
  - `unlock()` porte un délai (`resumeTimeoutMs`) : un `resume()` sans geste
    peut rester **en attente** au lieu d'être rejeté.
  - **`interrupted` n'est jamais déduit par la lib.** L'instruction de l'epic
    proposait « contexte `suspended` et `resume()` rejeté ». C'est
    impraticable : sans geste, la promesse reste en attente (mesuré). Un
    délai dépassé laisse l'état à `suspended` et rend la main à
    l'application, qui demande un geste.
  - **La session ne connaît pas la sortie physique.** Aucune API standard ne
    dit si l'écoute se fait au casque ou sur haut-parleurs. Le libellé d'un
    `MediaDeviceInfo` n'est qu'un indice, illisible sans permission micro.
    Toute décision qui en dépend (D9, spatialisation) se **déclare** par
    l'application ou l'utilisateur, sans détection automatique.
- **Sources** : `SourceSpec` = exactement **une** origine parmi `element`,
  `stream`, `track` et `node`, et toujours un `kind`.
- **Source « élément média »** (`<audio>`, `<video>`), absente de l'epic,
  qu'imposent trois propriétés de `createMediaElementSource()` :
  1. **Une fois par élément, pour toujours.** Un second appel lève
     `InvalidStateError`, même depuis un autre contexte. Registre `WeakMap`
     élément → source ; « revenir au son direct » veut dire un contournement
     (`bypass`), jamais un détachement.
  2. **Transports admis** (`MediaTransport`) :
     - `"mse"` : `blob:`, hls.js ou dash.js ;
     - `"cors"` : `crossorigin="anonymous"` et `Access-Control-Allow-Origin`.

     Refusés, avec un code typé (`RefusalCode`) : `"native"` (HLS natif
     WebKit rend du **silence**), `not-mse`, `not-cors`, `not-running`, et
     `element-bound` (l'élément a déjà une source dans un autre contexte —
     ajouté le 2026-12-06 : l'`InvalidStateError` du navigateur sortait brute,
     elle est désormais la `cause` du refus).
     Le refus a lieu **avant** la lecture : le son n'est jamais entendu hors du
     moteur.

  3. **L'horloge vidéo est asservie au contexte.** Si le contexte est
     suspendu, **l'image se fige**, alors que `paused` reste `false`. Une
     session qui tombe doit être relevée, sinon la vidéo gèle.
- **Graphe** : sans cycle, vérifié à la connexion (`MediaGraphError("cycle")`),
  et exportable pour la debugbar (`dump()`).

### D5 — Aucun saut de gain [mesuré]

Tout changement de niveau passe par `setTargetAtTime` (τ ≈ 10 ms) ; un câble
retiré est d'abord fondu à zéro (8 τ ≈ −70 dB).

**Critère** : la dérivée seconde du signal, pendant toute bascule (fader, mute,
solo, PFL/AFL, master/solo), reste au plus **× 1,0 à × 1,44** celle du signal
sans bascule. Un saut témoin donne × 2 à × 38. Les tests de rendu tombent à
× 2 pour les gestes, à × 1,44 pour l'égaliseur et la spatialisation ; ils
tombent donc si une rampe devient un saut (21 tests sur 62).

### D6 — La console (couche 2) [mesuré, en partie conçu]

**Ordre de la tranche**, figé :

```
source → trim (gain) → coupe-bas → mono (matrice M/S, en rampe) → égaliseur
       → balance → [prise PFL, envois pré] → fader → [prise AFL] → mute
       → affectations aux bus, envois post
```

- **Égaliseur 3 bandes** [mesuré, 2026-12-04] : grave en plateau (80 Hz),
  médium en cloche réglable (100 Hz … 8 kHz, Q = 0,7), aigu en plateau
  (12 kHz), ±15 dB chacun ; un `insert` (D3), refusé à `broadcast`. Trois
  `BiquadFilterNode` insérés à la **première correction** seulement, comme
  la balance ; à plat ou éteint, la sortie est l'entrée à l'arrondi
  flottant près (écart < 10⁻⁶). Gains en rampe : un gain de filtre posé d'un
  coup ne claque pas en montant, mais claque en coupant (médium −15 dB sur la
  raie : × 2,18 posé d'un coup, × 1,00 en rampe) ; le test D5 porte donc sur
  une coupe. **Repères des plateaux** : 80 Hz et 12 kHz sont, comme sur la
  face d'une console, le point à 3 dB du plein effet. Pour Web Audio, la
  fréquence d'un plateau est le milieu de sa pente (Audio EQ Cookbook,
  S = 1) : posé à 80 Hz, le grave n'y donnait que +7,5 dB sur +15 (mesuré).
  Les filtres sont donc placés à 121 Hz et 8,9 kHz : +12,0 dB aux repères.

- **Mono** par une rampe sur les côtés d'une matrice M/S, et non par
  `channelCount = 1`. Le résultat est le même, ½(G + D), mais sans bascule
  franche [écart de méthode].
- **Bus** : somme, puis fader, puis mute ; prise AFL après le fader et avant le
  mute.
- **Sous-groupes et master** : des bus. Le master n'a pas de solo.
- **Solo = écoute de contrôle, jamais un réglage** (pratique des consoles pro,
  Midas et Yamaha) :
  - un **bus de solo** séparé ; tant qu'un solo est actif, les haut-parleurs
    passent du master au bus de solo, en fondu croisé ;
  - le **master n'est jamais modifié** : écart au rendu sans solo ≤ 1,5·10⁻⁸,
    soit l'arrondi de l'ordre de sommation ;
  - **tranches** : PFL ou AFL, par un **commutateur global** ; PFL par défaut ;
  - **sous-groupes** : toujours AFL ;
  - **un solo s'entend même si la tranche est coupée**, fader fermé ou
    affectée à aucun bus (PFL) ;
  - le **solo en place** (SIP, qui coupe les autres) est **refusé** : il
    modifie le mix, donc ce que reçoit le public ou un enregistrement.
- **Loi de fader** : 0 dB aux trois quarts de la course, −∞ en bas, +10 dB en
  haut (`model/faderLaw.ts`).
- **Ducking** [mesuré le 2026-12-05, sous-ticket 6, nodefony-core#1097] :
  `channel.duck({ by, depthDb, attackMs?, releaseMs? })`.
  - permis à `music` seule ; `voice` et `broadcast` lèvent
    `MediaPolicyError` (D3) ; une voix inconnue lève `MediaGraphError`
    `unknown`, une source qui n'est pas `voice`, `unsupported`. La source qui
    commande est DÉSIGNÉE, jamais déduite : une chanson contient des voix ;
  - un `GainNode` à 1 par tranche `music`, APRÈS le mute : envois
    post-fader, mix-minus et vumètre de sortie voient la musique baissée ;
  - la commande se joue dans le FIL AUDIO : la détection rend la présence de
    la voix (0 à 1, rampe linéaire), qui mène ce gain par son `AudioParam`
    (gain = 1 + présence × (g − 1)). Aucun aller et retour par le fil
    principal, et un rendu hors ligne le reproduit ;
  - les voix sont prises APRÈS leur mute : une voix coupée ne baisse rien ;
  - une détection par jeu de voix, partagée entre les tranches qu'elle
    baisse. Son enveloppe (attaque, tenue `holdMs`, retour) est celle de la
    DERNIÈRE demande et se règle À CHAUD par un message au processeur, qui
    garde son état : changer un réglage pendant la voix ne fait pas remonter
    la musique (le test tombe si l'on recrée la détection : −23,4 dB au lieu
    de −32, vérifié par mutation). Une nouvelle profondeur prend la commande
    avant de lâcher l'ancienne, pour la même raison ;
  - courbe `amplitude` (défaut, rampe droite en gain) ou `db` (rampe droite
    en décibels, par une table `WaveShaperNode` propre à chaque tranche :
    gain = g^présence). Mesuré sur la remontée, rapport du plus grand pas en
    dB au plus petit : 1,000 en `db`, 3,02 en `amplitude` ;
  - coût sur Pi 3 NON mesuré : un `GainNode` à 1 de plus par tranche `music`
    (multipiste : une par piste), un processeur de détection par commande ;
  - mesuré (Node, extrait LibriVox) : −20,0 → −32,0 dB pendant la voix, retour
    à −20,0 ; dérivée seconde ≤ 1,02 fois celle du sinus. Le test TOMBE si la
    rampe de présence devient un saut (rapport 11,4, vérifié par mutation).
    Dans Chrome : −20,0 → −32,0 → −20,5 dB.

**Sorties en flux, envois, mix-minus** [envois mesurés le 2026-12-04 ;
sorties et mix-minus mesurés le 2026-12-05, sous-ticket 5, nodefony-core#1095]. Ce contrat est écrit avant le
code, pour que le sous-ticket ne le réinvente pas :

- **Une sortie** est un bus dont la destination est un
  `MediaStreamAudioDestinationNode`. Elle expose `.stream`, un
  `MediaStream` qui peut aller à un producer mediasoup, un `MediaRecorder`
  ou un pair WebRTC. Les haut-parleurs restent une sortie parmi d'autres,
  pas la sortie unique. Plusieurs sorties coexistent ; aucune ne débranche
  les autres.
- **Nombre de canaux** : choisi à la création de la sortie
  (`ChannelLayout`). Une sortie vers un pair WebRTC est **mono** par
  défaut : Opus n'émet en stéréo que si le SDP le négocie (RFC 7587,
  paramètre `stereo`, défaut 0). Un enregistrement peut être stéréo.
- **Un envoi** est le rotatif AUX d'une console : il copie le signal d'une
  tranche vers un bus, avec son propre niveau, en rampe (D5). La tranche
  continue vers ses bus d'affectation sans changement.
  - **post-fader** (défaut) : prise après le fader et le mute ; l'envoi suit
    le mix (réverb, enregistrement).
  - **pré-fader** : prise après la balance, avant le fader ; l'envoi ignore
    le fader de la tranche, pas son mute. C'est le « post-EQ, pré-fader »
    d'un retour de scène : le mix du musicien ne bouge pas quand la façade
    déplace ses faders. Aucune prise avant l'égaliseur n'est proposée.
  - **Mesuré** (`createConsole`, `addAux`, `channel.send(aux, { db, pre })`) :
    un auxiliaire est un bus relié à **rien** (sa sortie en flux attend la
    sortie ci-dessus) ; on l'écoute par son solo AFL, comme un sous-groupe.
    Un envoi est un câble à gain du graphe ; fermé (`-Infinity`, le défaut),
    aucun câble n'est posé. Pré-fader, le câble part de la prise PFL et est
    mené à zéro quand la tranche est coupée ; passer de pré à post est un
    fondu croisé entre deux câbles (D5). Le solo d'une tranche ne change pas
    un auxiliaire (même tolérance que le master).
- **Envois d'une source `broadcast` : permis** [tranché le 2026-12-04].
  - **Pourquoi.** Un envoi est un **niveau**, de même nature que le fader
    déjà permis par D3, et non un traitement. La liste fermée de D3 ne change
    pas. L'interdire exclurait d'office la radio de tout mix-minus : l'invité
    au téléphone parlerait sur une émission qu'il n'entend pas, et un
    enregistrement par sortie ne la contiendrait pas.
  - **Précédent dans le code.** La prise d'écoute PFL/AFL d'un `broadcast`
    est déjà une dérivation qui porte un gain (`web/console/Console.ts`,
    les deux prises d'écoute).
  - **Sans tranche.** Un `broadcast` n'a ni trim, ni coupe-bas, ni balance :
    sa prise pré-fader est la sortie de la source elle-même, et sa prise
    post-fader suit son nœud de niveau (fader, mute).
  - **Invariant.** À 0 dB, la copie arrivée dans le bus est l'entrée **bit
    pour bit** (écart nul), comme pour le fader en D3. Mesuré
    (`clientMediaRender.test.ts`, « broadcast : envoyé à 0 dB »).
  - **Question réservée.** Aujourd'hui, un bus n'a aucun traitement (somme,
    fader, mute). Le jour où un bus en portera un, par exemple le préréglage
    « voix » du master, un `broadcast` qui y arrive sera traité avec le
    mix. Il faudra alors trancher : l'accepter (la règle protège la source,
    pas le mix) ou refuser l'envoi d'un `broadcast` vers un bus traité.
- **Le mix-minus** (`IMixMinusSpec = { from, exclude }`) est une sortie
  alimentée par les envois post-fader de **toutes les tranches affectées à
  `from`, sauf celles d'`exclude`**.
  - Il se construit par **somme de N − 1 envois**, jamais par soustraction
    (`master − source` en opposition de phase). Toute différence de
    latence ou de traitement entre les deux chemins laisserait un résidu de
    la voix exclue.
  - L'ensemble se met à jour quand une tranche rejoint ou quitte `from`,
    sans saut (D5).
  - **Coût** : N mix-minus sur N sources, c'est N × (N − 1) envois. C'est
    raisonnable pour une régie ou une petite salle (une dizaine de
    sources). Au-delà, le mixage par auditeur se fait côté serveur
    (Asterisk, ou ce qu'un pont SIP fournit), pas dans un onglet.
- **Le solo ne touche aucune sortie.** C'est une écoute de contrôle : comme
  le master, une sortie rend le même signal, solo actif ou non.
- **Mesuré** (2026-12-05, `addOutput`, `createMixMinus`, `removeOutput`,
  `outputs` ; tests « sorties en flux et mix-minus » de
  `clientMediaRender.test.ts`) :
  - une sortie est un bus du graphe, suivi d'un
    `MediaStreamAudioDestinationNode` (canaux « explicit », mixage
    « speakers » : en mono, (G + D) / 2). Son `stream` vaut `null` en rendu
    hors ligne, où le contexte ne fabrique pas de flux ;
  - `addOutput(id, feed)` copie `master`, un sous-groupe ou un auxiliaire
    par un câble fixe ;
  - « arriver à `from` », pour le master, c'est y aller directement ou par un
    sous-groupe : une tranche déplacée dans un sous-groupe reste dans le
    mix-minus du master. Pour un sous-groupe, c'est lui être affectée ;
  - les membres changent par les câbles du graphe, donc en fondu. Le test
    du retrait TOMBE si l'on remplace le fondu par un saut : vérifié par
    mutation (rapport 54 pour une borne de 2) ;
  - piège de mesure : un geste tombe sur une frontière de bloc (128
    échantillons), où les raies du banc de test passent par zéro ou
    s'annulent (3 kHz seule, 1 + 5 kHz ensemble). Un saut y serait invisible :
    les tests de fondu prennent la raie de 1 kHz seule.
- **Critères de fin du sous-ticket 5** (tenus) :
  - une sortie qui exclut une source ne contient, à la fréquence de cette
    source, que le bruit de rendu, alors que les autres sources y sont à leur
    niveau ;
  - activer un solo ne change aucune sortie (même tolérance que le master) ;
  - ajouter ou retirer une tranche de `from` respecte le critère de D5.

### D7 — Mesurer sans toucher au signal [mesuré]

- **Points de mesure** (`taps`) : ce sont des **dérivations**. En retirer un ne
  change pas le signal (écart nul).
- **`LevelTap`** : crête et RMS en dBFS, identiques à GStreamer `level`.
- **`LoudnessTap`** : EBU R128 et BS.1770 (M, S, I) dans un `AudioWorklet`.
  - Écarts mesurés : −19,99 contre −20,0 donné par `ffmpeg -af ebur128` ; les
    portes de l'EBU Tech 3341 sont retrouvées.
  - Le worklet est chargé par un `blob:`, accepté sous `'strict-dynamic'`.
- **`SpectrumTap`** : bandes d'octave ou de tiers d'octave.
- **Profils de mesure** (`complet`, `allégé`, `calme`) : le coût est réglable
  pour les petits clients. Kiosque Pi : 2 % du fil principal en profil allégé.
- **`VoiceActivityTap`** [mesuré le 2026-12-05, nodefony-core#1097] :
  détection de parole dans un `AudioWorklet` chargé par `blob:`, noyau clos
  dans `model/voiceActivity.ts` (même patron que le LUFS).
  - Critère : une voix parlée est VOISÉE, donc périodique. Toutes les 20 ms,
    sur 40 ms décimées vers ~4 kHz : énergie dans 200–1 500 Hz (seuil
    −50 dB) et maximum de l'autocorrélation normalisée pour une période de
    voix, 70 à 400 Hz (seuil 0,6). « Parle » après 2 trames voisées, tenue
    400 ms.
  - Marges mesurées : un bruit rose n'atteint jamais 0,5 sur 60 s (maximum
    0,48), un bruit blanc non plus ; la voix de référence est à 0,72 en
    médiane, détectée 94,6 % du temps, encore 94,6 % avec un bruit rose 5 dB
    sous elle. Le seuil, d'abord à 0,5, est passé à 0,6 pour cette marge.
  - Le fil principal ne reçoit qu'un message par CHANGEMENT d'état (un
    message coûte ~300 µs au bloc qui l'envoie, ADR console-performance-pi
    M4).
  - Limites : un instrument mélodique est périodique (une musique est
    détectée comme une voix) ; un chuchotement n'est pas voisé.
  - Extrait de référence : « Claude Gueux » (Victor Hugo), LibriVox, domaine
    public, 4 s (`tests/voix-claude-gueux.wav`).
- **`RecorderTap`** [mesuré sous Node par un faux enregistreur ; dans Chrome
  par la page, 2026-12-05] : dérivation vers un
  `MediaStreamAudioDestinationNode`, flux confié à `MediaRecorder` (Opus en
  WebM, sinon MP4). L'appareil est injectable : sous Node, où
  `MediaRecorder` n'existe pas, le test prouve l'écart nul ; le banc
  navigateur reste #631. Le bouton REC de la console s'en sert.

### D8 — Au-dessus de la console : des préréglages d'écoute [écart]

L'epic classait l'égaliseur, le compresseur et le LUFS **hors périmètre**. Pour
un lecteur, c'est pourtant **le besoin principal** :

- dialogue renforcé ;
- mode nuit ;
- coupe-bas ;
- niveau constant à −23 LUFS (délibération CSA 2011-29).

Les traitements `insert`, `channels`, `loudness` et `normalize` entrent donc
dans la politique (D3), et les préréglages d'écoute deviennent un niveau
au-dessus de la console. Ils sont portés par `console/presets.ts` et la façade
`PlayerAudio`.

**Règle** : un préréglage se valide **à l'oreille, sur du vrai programme**.
Les premiers réglages, choisis sur les courbes, étaient inaudibles sur du son
TV déjà compressé à la diffusion.

Un préréglage à compresseur porte un `trimDb` :
`DynamicsCompressorNode` ajoute un gain de rattrapage non réglable (+9 dB
mesurés).

### D9 — La couche 3, et la façade de lecteur [mesuré en partie, conçu]

- **`createPlayerAudio(element, …)`** [mesuré] : une tranche `music` et trois
  points de mesure pour **un** lecteur. Le composant ne voit ni bus ni nœud.
- **`createConference()`** [conçu] : `addParticipant`, `layout`, `playMedia`,
  `programs` / `listenTo`, `mixMinusFor`. Aucun bus visible (sous-ticket 10).
- **Mode contrôle** (`Monitor`), **`ProgramSelector`** avec fondu croisé
  (sous-ticket 8) [conçu].
  - Le terrain sur le choix d'une piste : **la bascule à chaud dans hls.js est
    fiable** ; le lecteur la fait (D5 de l'ADR `0035-media-lecteur-generique.md`).
    _Corrigé le 2026-12-07_ : cette ligne disait le contraire, sur la foi
    d'une « voix robot » entendue après une bascule. Le défaut était dans la
    source (HE-AAC v2 à 48 kb/s) : à l'écoute, Chrome décode comme ffmpeg
    (corrélation 1,000), bascule comprise. La relance qu'elle justifiait
    coûtait une image noire et un rechargement à chaque changement de langue.
- **Spatialisation** [moteur livré le 2026-12-10] : voir **D14** (casque et enceintes 5.1/7.1,
  position d'une tranche, politique, fenêtre de placement, critères). Elle
  **ne dépend pas du sous-ticket 0** : elle se construit et se prouve sans
  conférence. Seul le mode par défaut en dépend : tant que l'annulation
  d'écho du son rendu par Web Audio n'est **pas vérifiée**, le défaut reste
  `"stereo"`. _Corrigé le 2026-12-10_ : cette ligne disait « bloquée ».
  - La spatialisation est **locale** : elle s'applique à l'écoute de chacun.
    Une sortie en flux (D6) ne porte jamais un placement HRTF : renvoyé
    dans WebRTC, il serait replié en mono.

**Qui entend qui : décidé par le serveur, jamais par la couche 3.**
[conçu, invariant de `createConference()`]

Dans une conférence SFU (mediasoup), le serveur choisit les flux qu'un
participant reçoit. Il lit le niveau que chaque émetteur inscrit dans
l'extension RTP `ssrc-audio-level` (RFC 6464), sans décoder le son, par
`AudioLevelObserver` ou `ActiveSpeakerObserver`. Il met ensuite en pause
ou reprend les consumers. Pour la lib, les conséquences sont les
suivantes :

- `createConference()` **ne sélectionne aucun orateur**. Elle reçoit des
  pistes qui parlent ou se taisent, parce que le serveur a mis leur consumer
  en pause.
- Une piste en pause est une **source qui se tait**, pas une source retirée.
  La tranche reste en place, et la reprise ne coûte ni renégociation ni
  reconstruction du graphe.
- La **détection de parole locale** (VAD, sous-ticket 6) sert à
  l'**affichage** (qui parle, à mettre en avant), jamais au routage. Deux
  arbitres du « qui parle » produiraient deux vérités.
- Les règles de sélection (orateurs prioritaires, hystérésis, N actifs)
  vivent côté serveur, dans le module mediasoup. Elles sont hors de cet
  ADR.

### D10 — Le média est un service Nodefony [mesuré]

- `MediaService extends Service` (`nodefony/client`) : nom, conteneur, journal,
  centre de notification. Le moteur publie sur **ce** bus (`onSessionState`,
  `onSource`, `onLoudness`…) ; il n'existe aucun émetteur maison.
- `composeMedia(kernel)` enregistre le service par `kernel.set("media", …)`,
  typé par augmentation de `NodefonyKernelServices`, et ferme le contexte à
  l'arrêt du kernel.
- Les **frictions rencontrées** deviennent des tickets du socle client. Ce ne
  sont pas des décisions de cet ADR :
  - le kernel n'expose pas de `fire` public ;
  - `Event` n'est pas exporté ;
  - `Service` n'a pas de carte d'événements typée ;
  - il n'y a pas de cycle de vie par service ;
  - `configureNodefony({ kernel })` lève si le kernel n'a pas de socket ;
  - `onVisibility` n'est pas typé.

### D11 — Les erreurs portent des codes, pas des phrases [mesuré]

Trois classes d'erreur, chacune avec un code stable :

- `MediaRouteError.reason` (`RefusalCode`) ;
- `MediaGraphError.reason` (`duplicate`, `unknown`, `cycle`, `unsupported`) ;
- `MediaPolicyError.kind` et `MediaPolicyError.treatment` ;
- `SpatialError.reason` (`empty`, `channel`, `duplicate`, `azimuth`,
  `coincident`, `channels`, `front`, `option` ; D14).

Seuls les codes font partie du contrat ; les messages (aujourd'hui en
français) n'en font pas partie. Une application traduit à partir du code.

Restent à externaliser avant la publication :

- les libellés de langue de `model/tracks.ts` ;
- « coupé », rendu par `formatDb` ;
- les libellés de `dump()`.

### D12 — Tester le son : sous Node d'abord, dans le navigateur ensuite [mesuré, écart avec #631]

Le ticket #631 partait d'une prémisse : « le traitement audio n'existe pas dans
Node ». Elle est fausse depuis `node-web-audio-api` (IRCAM : la spécification
implémentée en Rust, exposée par napi).

- **`model/`** : tests unitaires Node.
- **`web/`, rendu réel** : `OfflineAudioContext` de `node-web-audio-api`, en
  devDependency **version exacte**, sous vitest.
  - 62 tests en environ 1 s, avec les **mêmes tolérances** que dans Chrome ;
  - LUFS compris, par son `AudioWorklet` ;
  - aucun adaptateur : ses classes sont typées comme celles du DOM.
- **Piège connu** (2.2.0) : `OfflineAudioContext.suspend()` échoue parfois en
  silence (panique Rust avalée), et le geste programmé n'a pas lieu. Le test
  refait la scène, trois fois au plus, et **ne juge jamais** un rendu dont un
  geste a manqué. Ce défaut est à signaler en amont.
- **Banc navigateur** (Playwright, Chrome) : ce que Node ne peut pas prouver.
  - les éléments `<audio>` et `<video>` (`MediaElementAudioSourceNode` n'existe
    pas sans DOM) ;
  - la politique d'autoplay et les états de session ;
  - la comparaison à une référence ffmpeg.

  #631 se recentre sur ce périmètre.

### D13 — Budgets de taille [mesuré, tranché le 2026-12-04, révisé le 2026-12-06]

**Budgets en vigueur (révision du 2026-12-06)** — gzip, socle client externe :

| Sous-chemin                      | Budget                                                    | Mesuré le 2026-12-06 (esbuild minifié, gzip −9)                    | Budget précédent                       |
| -------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------- |
| `@nodefony/media/model`          | **6 Ko**                                                  | 5,6 Ko                                                             | 4 Ko (2026-12-04)                      |
| `@nodefony/media/web`            | **25 Ko**                                                 | 22,0 Ko (rolldown, 2026-12-10, console branchée)                   | 22 Ko (2026-12-06)                     |
| `@nodefony/media/format`         | **8,5 Ko** (8 Ko avant le 2026-12-30)                     | 7,0 Ko (6,8 Ko une fois le lecteur de SPS unifié)                  | — (entrée nouvelle)                    |
| `@nodefony/media/web/video`      | **7 Ko**                                                  | 6,4 Ko                                                             | — (entrée nouvelle)                    |
| `@nodefony/media/web/spatial`    | **6 Ko**                                                  | 5,6 Ko (rolldown, 2026-12-10, console branchée)                    | 5 Ko (4,3 Ko mesurés avant la console) |
| `@nodefony/media/web/spatial/ui` | **11,5 Ko** (8 Ko validé, relevé deux fois le 2026-12-10) | 10,98 Ko après les retouches (rolldown, 2026-12-10) ; 9,3 Ko avant | — (entrée nouvelle)                    |

**Décision (2026-12-06) : les budgets passent à 6 et 22 Ko, et les deux
entrées nouvelles reçoivent 8 et 7 Ko.** La croissance depuis le 2026-12-04
vient de fonctions VOULUES — la console complète, les worklets des vumètres —
et non d'un gonflement accidentel. Un budget est une alarme contre une dérive
future : il garde donc une petite marge au-dessus de la mesure, sans plus.
`format` et `web/video` sont des entrées séparées pour qu'un lecteur audio ne
paie ni les formats ni le désentrelaceur. **Décision (2026-12-10)** :
`web/spatial` aussi, à 5 Ko — mis dans `media` et `media/web`, la
spatialisation les portait à 7,1 et 22,9 Ko, au-delà de leurs budgets, et une
console qui ne place rien l'aurait payée.
**Décision (2026-12-10, validée par l'auteur)** : `web/spatial` à 6 Ko — le
placement de la console y vit (injecté, D14) avec le repli, le routage et les
poids ; `media/web` à 25 Ko — il mesure 21,97 Ko une fois la console
branchée (mode d'écoute, bus à N canaux, poids du LUFS), et la marge de 3 Ko
reste une alarme. La fenêtre de placement n'y entre pas : elle vit hors de
`web`, pour qu'une console qui ne place rien ne la paie pas.
**Décision (2026-12-10, choix validé par l'auteur)** : la fenêtre de
placement est une entrée à elle, `@nodefony/media/web/spatial/ui` (dossier
`web/spatial/ui/`), qui n'importe que `model/` : ni `media/web` ni
`media/web/spatial` n'en paient rien. Budget **validé par l'auteur le
2026-12-10** : 8 Ko pour 7,5 Ko mesurés alors (contrôleur, peintre,
géométrie pure qu'ils lisent). Après la relecture de la fenêtre (survol,
curseurs à leur axe, pointeurs imprécis, noms bornés au canvas), **9,3 Ko :
budget relevé à 9,5 Ko par l'auteur**.
Après les cinq retouches de D14 (un nom par groupe de palets, noms des
enceintes, source qui parle, pas de l'application, focus montré), **10,98
Ko : budget relevé à 11,5 Ko par l'auteur le 2026-12-10** (des fonctions
voulues, payées seulement à l'ouverture de la fenêtre ; une image reste
plus rapide qu'avant, 0,017 à 0,027 ms).
Ce qui pèse (gzip, mesuré en retirant chaque part) : les groupes 0,74 Ko
(dont l'écart des voisins 0,18 et la phrase ARIA 0,19), le pas, la source
qui parle et le focus du contrôleur 0,14, les noms d'enceintes et les
anneaux le reste ; 9,28 Ko avant les retouches.

**Décision (2026-12-11, demandée par l'auteur)** :
`web/capture` passe de 4 à **4,1 Ko** au-dessus de `format/mp4/mux`, au
strict nécessaire (mesure arrondie au dixième supérieur, sans marge). Ce que
la différence achète, mesuré : l'origine de la prise est prise au premier
paquet du processeur, après le saut de l'horloge du graphe que provoque le
premier module de worklet d'un contexte (D15, « Enregistrer en MP4 : ce qui
est livré ») — 20 octets (4 095 → 4 115 o) ; au banc, les images du départ
passent de 41 à 43 ms pendant ~1,5 s à 39,6-40,7 ms dès la première,
suite complète comprise. **Puis 4,2 Ko** (même jour, même demande) : 147
octets (4 115 → 4 262 o) pour le garde-fou de l'encodeur vidéo (D15) — une
prise réelle perdait ses 24 dernières secondes d'image, encodeur muet jusqu'à
l'arrêt ; au banc, un encodeur rendu muet est relancé et l'image reprend.

**Historique — décisions du 2026-12-04, remplacées par la révision ci-dessus :**

| Sous-chemin             | Budget de l'epic    | Mesuré (esbuild minifié, gzip −9)   |
| ----------------------- | ------------------- | ----------------------------------- |
| `@nodefony/media/web`   | ≤ 15 Ko → **18 Ko** | **16,6 Ko** (13,9 Ko avant console) |
| `@nodefony/media/model` | ≤ 3 Ko → **4 Ko**   | **3,5 Ko**                          |

**Décision (2026-12-04) : le budget du modèle passe à 4 Ko.** Ce qui dépasse 3 Ko, c'est le
calcul BS.1770 (filtre K, portes) et la balistique. Ils doivent rester **dans
le modèle** : le Pi et le boîtier (#460) mesurent avec GStreamer et doivent
afficher la **même** échelle que le navigateur. Les déplacer dans `web/` les
couperait du serveur.

**Décision (2026-12-04) : le budget du moteur passe à 18 Ko.** L'épreuve sur
une application réelle (#1093) y a ajouté la console complète — égaliseur
3 bandes, envois AUX pré/post, sorties vers un appareil choisi, liste des
appareils — puis les vumètres par un processeur du fil audio (`PeakBank`,
+1 Ko, qui retire 74 analyseurs du graphe et 57 % du script de la page sur le
Pi). 18 Ko laisse la même marge qu'avant (≈ 8 %) au-dessus des 16,6 Ko mesurés.

### D14 — Spatialisation et sortie multicanale [décidé le 2026-12-10 ; moteur livré]

**Livré le 2026-12-10**, entrée `@nodefony/media/web/spatial` (D13) : la
géométrie (`model/spatial.ts`, pure), les trois rendus, le glissement, la
diffusion d'une stéréo, les refus codés ; 59 tests en rendu réel sous Node,
deux relectures. **Livré le 2026-12-10, branchement dans la console** (§
« Branchement dans la console » ci-dessous ; 61 tests ; 69 sabotages, tous
détectés). **Livré le 2026-12-10, la fenêtre de placement** (§ « La fenêtre
de placement » ci-dessous ; entrée `@nodefony/media/web/spatial/ui`, D13 ;
92 tests sous Node après la relecture ; sabotages en copie hors dépôt). **À venir** : le signal d'identification des
canaux, le banc dans de vrais navigateurs (glissement, `maxChannelCount`,
changement de mode en temps réel, la fenêtre sous un vrai pointeur et un
lecteur d'écran).

Instruit par la veille `veille-spatialisation-2026-12-10.md` (à côté de cet
ADR). Ticket : #1098. **Décidé par l'auteur le 2026-12-10** : la
spatialisation est la partie la plus importante de la lib ; le **casque** et
les **amplis multicanaux** (5.1, 7.1, reliés en HDMI) sont deux modes de
premier rang ; elle se construit et se prouve sans conférence ni WebRTC.

**Le constat qui fixe l'architecture.** Aucun nœud natif ne sait faire les deux
modes :

- `PannerNode` (HRTF comme `equalpower`) sort **toujours en stéréo** (spécification
  § 1.27) : il ne peut pas alimenter un ampli 7.1 ;
- la spécification ne définit l'ordre des canaux et les mixages `"speakers"`
  que jusqu'au **5.1** (§ 4.1 à 4.5) ; à 8 canaux, `"speakers"` retombe sur
  `"discrete"`. Mesuré sous Node : une voix mono branchée sur une destination
  à 6 canaux sort **dans le centre seul**, sur 8 canaux **dans l'avant gauche
  seul**.

La lib écrit donc chaque canal elle-même. **Aucune tranche n'atteint une
destination multicanale par mixage implicite** : elle sort par un étage qui
produit exactement N canaux nommés (`ChannelMergerNode`, destination en
`"discrete"`).

#### Le mode d'écoute : déclaré, global, jamais deviné (D4)

```ts
type ListeningMode =
  | { mode: "stereo" } // défaut, comportement actuel
  | { mode: "hrtf" } // casque
  | { mode: "speakers"; layout: "5.1" | "7.1" | readonly ISpeaker[] };

interface ISpeaker {
  channel: number; // index dans la destination
  azimuth: number; // degrés, 0 devant, positif à DROITE
  elevation?: number; // défaut 0
  lfe?: boolean; // exclu du placement
}
```

- **`"stereo"`** : pan gauche/droite (`StereoPannerNode`), deux canaux. Reste
  le défaut tant que l'écho du son Web Audio n'est pas mesuré (sous-ticket 0) :
  c'est le seul mode sans risque connu en conférence.
- **`"hrtf"`** : un `PannerNode` en `panningModel: "HRTF"` par source
  spatialisée. Les trois moteurs (Chromium, Firefox, WebKit) embarquent la même
  base IRCAM Listen composite, non individualisée : la lib promet une
  **direction**, pas une précision. Élévation bornée à −45°..+90° (limite de la
  base) ; paramètres k-rate ; 256 échantillons de latence dans Chromium.
  **Aucune dépendance** : Omnitone (ambisonie → binaural) ne coûte pas moins que
  six `PannerNode` pour six sources, et Resonance Audio est archivé. Des HRTF
  chargées (SADIE II, Apache 2.0) restent possibles plus tard derrière la même
  interface.
- **`"speakers"`** : **VBAP à deux dimensions** (Pulkki 1997) : la source est
  répartie entre les deux enceintes qui encadrent son azimut, gains à
  puissance constante (somme des carrés = 1), sur une disposition déclarée.
  Ce ne sont que des gains : le coût est celui d'un pan.
  - Tables de la lib, dans l'**ordre de Chromium** (code lu :
    `media/base/channel_layout.h`), angles ITU-R :

    | Disposition | 0    | 1    | 2   | 3   | 4     | 5     | 6    | 7    |
    | ----------- | ---- | ---- | --- | --- | ----- | ----- | ---- | ---- |
    | `"5.1"`     | −30° | +30° | 0°  | LFE | −110° | +110° | —    | —    |
    | `"7.1"`     | −30° | +30° | 0°  | LFE | −135° | +135° | −90° | +90° |

    5.1 : ITU-R BS.775-4 (surrounds de 100° à 120°). 7.1 : ITU-R BS.2051-3,
    système I (latéraux 85° à 110°, arrières 120° à 150°). Une liste
    d'`ISpeaker` couvre toute autre disposition sans nouveau mode.

  - **Accepté seulement si `destination.maxChannelCount` couvre la
    disposition**, sinon refus codé (D11). Ce refus ne vise que les
    enceintes : la stéréo et le casque se construisent sur une sortie mono, où
    le moteur les mélange. Aucun repli silencieux : le repli
    est une décision de l'application.
  - **Délais, niveaux et graves : rien côté lib.** La calibration de l'ampli
    règle la distance et le niveau de chaque enceinte, et renvoie les graves
    des petites enceintes vers le caisson. La lib suppose un cercle
    d'enceintes équidistantes et de même niveau ; elle ajouterait sinon une
    seconde correction.
  - **LFE : toujours nul.** Il est restitué à +10 dB (BS.775) et l'ampli y
    envoie déjà les graves ; y écrire les doublerait.
  - **Placement à deux dimensions.** Une enceinte HAUTE (|élévation| ≥ 30°,
    où commence la couche haute de l'ITU-R BS.2051) garde son canal mais ne
    reçoit rien ; en deçà, elle compte dans le cercle (des surrounds posés à
    +10° sont la pose courante, relu par Fable) : la compter dans le cercle placerait
    une source au plafond (relu par Fable : une 5.1 avec deux enceintes hautes
    à ±30° perdait L entre −30° et 0°, une 2.0.2 n'avait plus de solution).
  - **Disposition refusée avec un code** (D11) : canal hors de 0 … 31 ou en
    double, azimut non fini, aucune enceinte de placement, deux enceintes de
    placement au même azimut (`coincident` : plus de solution VBAP).
  - **Un arc de 180° ou plus** (une paire seule, une paire avant sans
    surround) n'a pas de solution VBAP : la source passe d'un bord à l'autre à
    puissance constante (`cos`, `sin` de la fraction parcourue), continu et
    symétrique, les deux bords à −3 dB au milieu du trou. Aller à l'enceinte
    la plus proche faisait basculer la source d'un bord à l'autre au milieu du
    trou (relu par Fable, dérivée seconde × 2,21).

Changer de mode change le nombre de canaux de la destination : la bascule passe
par un fondu (D5). Le navigateur peut rouvrir le flux de sortie à ce moment
**[NV, à mesurer]**.

#### La position appartient à la tranche, et survit au changement de mode

```ts
interface ISourcePosition {
  azimuth: number; // degrés, −180..+180, 0 devant, positif à droite
  elevation: number; // degrés, −90..+90
  distance: number; // mètres
}
strip.place(position); // traitement "placement" ou "spatial" selon le mode
layoutPreset("line" | "arc" | "circle", count, options); // model/, pur
```

- **Une seule convention**, dans un seul fichier de `model/` : l'ITU compte
  l'azimut positif vers la **gauche**, l'interface et la lib vers la droite.
  Repère Web Audio : `x = d·sin(az)·cos(él)`, `y = d·sin(él)`,
  `z = −d·cos(az)·cos(él)`.
- **Replis définis**, donc testables :
  - en `"stereo"`, la position devient un pan (`sin(azimut)`), l'arrière
    se replie sur l'avant ; la distance y est un gain, comme sur enceintes ;
  - en `"hrtf"`, elle est utilisée entière, élévation bornée à −45° ;
  - en `"speakers"`, l'élévation est ignorée, la distance n'est qu'un gain,
    et elle ne descend pas sous le cercle des enceintes : on ne rapproche pas
    une source en deçà. **Remplacé par D23** (2026-12-21) sur une couche qui
    fait le tour de l'auditeur : élévation et étendue rendues par l'ITU-R
    BS.2127, et une source en deçà de la référence s'élargit.
- **Tout mouvement est un glissement** (D5) : la source va de sa place à la
  nouvelle par le plus court chemin. Chaque paramètre suit la géométrie point
  par point, un point toutes les 5 ms **et** tous les 3° (entre deux points le
  moteur suit une droite, et une droite entre deux gains VBAP perd de la
  puissance : points à 9°, −0,12 dB mesuré). Le glissement dure 50 ms, plus
  pour un grand déplacement : vitesse bornée à 1 800°/s (l'élévation ne
  compte que là où elle est rendue : au casque, et sur les enceintes depuis D23) (0° → 180° en 50 ms
  dépassait D5, × 1,64 ; relu par Fable). [mesuré le 2026-12-10, sous Node]
  Des rampes indépendantes par gain faisaient un fondu enchaîné entre deux
  paires d'enceintes, pas un mouvement : 0,4 dB d'écart de puissance sur un
  pas de 15°.
- **Un glissement n'est jamais coupé** [corrigé le 2026-12-12, mesuré au
  banc Chrome 158] : une position reçue pendant qu'il joue part de son
  arrivée, à sa fin ; le glissement suivant, tant qu'il n'a pas commencé,
  prend chaque nouvelle position ; la dernière est toujours atteinte (50 à
  100 ms derrière le geste, au lieu de 50). Programmation, la même partout :
  des `setValueCurveAtTime` bout à bout (un échantillon d'écart), et le
  suivant retiré avant son départ par `cancelScheduledValues` à son instant
  de départ (Web Audio 1.1, § 1.6.2) — pas à l'intérieur de sa courbe,
  `node-web-audio-api` ne retirant que par instant de départ. On n'y touche
  plus à moins d'une rafale du fil audio de son départ (`baseLatency`,
  § 1.2.2, plus un quantum) : `currentTime` avance d'autant pendant l'appel.
  Corrigé : l'ancien chemin, `cancelAndHoldAtTime(maintenant)` puis une
  courbe au même instant, est permis par la norme (§ 1.6.2 : la courbe coupée
  est raccourcie à `t_c − t_3` ; « it's ok to schedule a value curve exactly
  at the time of another event »), mais Chromium repousse la valeur tenue à
  l'instant de son fil audio (`ClampNewEventsToCurrentTime`,
  `audio_param_handler.cc`), dans la courbe suivante : la courbe se fige puis
  saute, et l'appel d'après lève `NotSupportedError` (« overlaps », vu par
  l'auteur en glissant vite dans la fenêtre Placement). Banc
  `clientMediaSpatialChrome.test.ts` (une place par quantum de 2,9 ms) :
  avant, au casque en `playback`, 115 places refusées sur 332, en balance 96
  sauts (pire 0,033) en `playback` et 16 en `interactive` ; après, 0 et 0.
  Reste le quantum figé quand le fil audio n'obtient pas le verrou du
  paramètre que la page écrit (Chromium remplit alors le quantum de la valeur
  précédente) : 5 à 10 en 3 s en `playback`, 0 en `interactive` — commun à
  tout chemin qui écrit pendant le rendu. Coût d'une `place()` inchangé
  (Chrome, casque stéréo : 33 à 38 µs, contre 40 à 42).
  **Signalé à Chromium le 2026-12-12** : commentaire, avec une page de
  démonstration autonome (sans la lib), sur le ticket ouvert
  [crbug.com/581931898](https://crbug.com/581931898) (« Fix AudioParam
  SetValueCurve same-timestamp ordering and CancelAndHoldAtTime truncation »,
  assigné), dont le point 2 décrit notre exception (`CancelAndHoldAtTime()`
  ne regarde que `events_[i - 1]`). Le nôtre y ajoute un chemin à appels
  dans l'ordre, en temps réel, et la courbe figée puis le saut du rendu, que
  ce ticket ne couvre pas. Reproduit hors de la lib à chaque passage
  (Chrome 158, `PannerNode` HRTF, `playback`, appels au milieu d'une rafale
  du fil audio) : 137 à 152 exceptions sur ~700 appels ; rendu figé 47 ms
  puis chute d'un échantillon dans 35 essais sur 100. **Le contournement
  (glissements bout à bout) reste, même corrigé** : il ne coupe jamais une
  courbe et coûte moins. À relire quand le ticket sera clos : la version de
  Chrome qui corrige, et si le rendu figé est couvert.
- **Chemin chaud** : la disposition est préparée une fois (tableaux typés :
  canaux, azimuts, vecteurs, arcs) ; chaque position écrit dans un tampon
  réservé à la création. Rien n'est alloué ni trié à chaque
  mouvement. Un paramètre que le glissement laisse constant n'est pas
  programmé : sur un pas de 2° en 7.1, deux gains sur sept. Mesuré sous Node
  (relu par Fable), une tranche stéréo sur 7.1 (14 gains) : 49 µs par
  `place()` avec `cancelAndHoldAtTime`, 327 µs par rampes, contre 0,8 ms à
  la première écriture (le 2026-12-12, courbes bout à bout : 37 µs) ; le calcul en pèse 5 µs, le reste est le coût des appels au
  moteur. **WASM n'y gagnerait rien** : il passerait par les mêmes appels.
  Il servira quand la lib traitera elle-même des échantillons
  (`AudioWorklet` : extraction centre/ambiance, HRTF chargé).
- **Débrancher** : `disconnect()` retire les nœuds du placement ; le câble
  amont et le fondu avant retrait (D5) restent à la console.
- **Une tranche stéréo placée** garde ses deux canaux, posés à
  `azimut ± largeur/2` (largeur réglable ; 60° par défaut, l'ouverture de la
  paire avant).

#### Branchement dans la console [livré le 2026-12-10, mesuré sous Node]

`createConsole(graph, { spatial: consolePlacement })` : le placement est
**injecté** depuis `media/web/spatial` ; sans lui, la console garde son API et
son comportement stéréo (`place`, `diffuse`, `listen` autre que `stereo`
lèvent `MediaGraphError` `unsupported`). Rien n'est écrit pour une
disposition particulière : tout se déduit des enceintes déclarées (1 à 32
canaux). Sept choix, tranchés par l'auteur le 2026-12-10 :

1. **Le placement est le DERNIER étage de la tranche**, après le mute (et le
   ducking). PFL, AFL, envois pré et post, mix-minus et vumètres de tranche
   restent stéréo et ne le voient pas (mesuré : l'envoi d'une voix placée à
   +90°, 3 m, est l'envoi de la voix non placée, à l'arrondi près). Avec 3b
   (choix 3), c'est vrai en stéréo aussi : une tranche placée y est entendue
   au CENTRE en PFL, en AFL de tranche et dans ses envois, comme sur une vraie
   table ; mix-minus et sorties d'auxiliaire ne dépendent plus du mode
   (vérifié : identiques en stéréo, 5.1, 7.1 et au casque, à l'arrondi près).
2. **Master et sous-groupes à N canaux**, N du mode (2 en stéréo et au
   casque ; ceux de la disposition sur enceintes), au-delà de deux sans
   mixage implicite (« discrete ») ; auxiliaires, bus de solo, sorties en flux
   et mix-minus restent stéréo. Chaque bus porte en plus, à la demande, un
   **jumeau stéréo** (`IBus.twin`, cf choix 6).
3. **En `stereo`, `place()` sonne comme l'ancien `pan()`** : `sin(azimut)`,
   l'arrière replié sur l'avant, la distance en gain. **Amendé le
   2026-12-10 (« 3b », décision de l'auteur sur proposition de la
   relecture)** : d'abord posé sur le `StereoPannerNode` de la tranche, ce
   rendu est désormais, dans TOUS les modes, stéréo compris, l'étage de
   placement après le mute (`pan` : `sin(azimut)` et la distance) ; une
   tranche PLACÉE ne touche plus jamais sa balance de tranche (elle la centre
   une seule fois, à sa première place, si elle était tournée). Raison :
   la balance de tranche changeait à chaque passage stéréo ↔ multicanal, et
   deux balances en série (celle de la tranche qui revient au centre, celle
   du rendu parallèle qui prend l'azimut) ne composent pas une balance —
   mesuré avant 3b, sur une voix à 60° : l'enregistrement bombait d'un
   rapport × 2,89 (crête sur 5 ms) pendant ≈ 30 ms ; après 3b : 0,00 dB,
   dérivée seconde × 1,00, l'enregistrement est à l'arrondi près celui d'une
   console restée en stéréo. Une tranche NON placée reste bit pour bit la
   console d'avant (vérifié : console avec le kit sans place = console sans
   lui, écart nul) ; une tranche placée sonne, une fois l'étage posé, comme
   `pan(sin(azimut))` d'une console sans kit (écart ≤ 1e-7). **`pan(v)` sur
   une tranche placée ≡ `place({ azimuth: asin(v) })`** (arc avant), dans
   tous les modes ; `state.pan` y vaut `sin(azimut)` replié, dans tous les
   modes. L'arrière ne se restaure pas par `pan()` : par `state.position`.
   La PREMIÈRE place d'une tranche non placée part de l'azimut `asin(pan)`
   de sa balance, pas de 0°.
4. **`console.listen(mode)`** : tout est vérifié et préparé AVANT de rien
   toucher — `SpatialError` `channels` si `destination.maxChannelCount` ne
   couvre pas la disposition (mesuré : mode, canaux, destination et rendu
   inchangés), aucun repli silencieux ; de même une diffusion `matrix` hors
   bornes, refusée par `diffuse()` quel que soit le mode (`matrixSettings`,
   fonction pure), et une diffusion que la disposition ne porte pas (sans
   paire avant) retombe sur la place ou le routage. Puis creux du master et
   du bus de solo (rampe de D5, τ = 10 ms, retour `LISTEN_DIP_S` = 80 ms plus
   tard, programmé dans le moteur : `IBus.dip`) — **80 ms validé par
   l'auteur le 2026-12-10** : 8 τ, soit −69,5 dB au fond, le même temps que
   le retrait d'un câble fondu (`FADE_MS`). Étages refaits par fondu croisé
   des câbles du graphe, chaque tranche gardant sa place. Les canaux des bus
   montent tout de suite ; ceux de la destination changent au fond du creux,
   où les bus redescendent aussi, en temps réel. Ces rendez-vous sont pris
   sur l'horloge AUDIO : un minuteur du mur arrivé avant que le rendu y soit
   (rendu en retard) se réarme, 10 ms au moins ; un contexte suspendu (avant
   le premier geste) n'a plus d'horloge : le rendez-vous attend sa reprise
   (`statechange`), sans minuteur ; un mode plus récent, `dispose()` ou un
   contexte fermé l'annulent, minuteur compris — rien ne reste armé, rien ne
   retient la console. Hors ligne, aucun minuteur : les canaux en trop
   restent, muets. `dispose()` rend à la destination ses canaux d'origine. Mesuré,
   stéréo → 7.1 → casque → stéréo : dérivée seconde ≤ × 1,44 sur chaque
   canal (D5), et chaque mode sonne, canal par canal au centième de dB, comme
   une console qui y serait depuis le début. L'entrée
   d'un étage HRTF monte en rampe : sa latence faisait démarrer sa sortie net
   après le début du fondu (× 2,6 sans la rampe, vérifié).
5. **Vumètres du master : un par canal** (`meterChannels`, LFE vide) ; **LUFS
   multicanal** par les poids d'ITU-R BS.1770-6, annexe 3, tableau 7
   (`loudnessWeights` : 1,41 entre 60° et 120° d'azimut sous 30°
   d'élévation, 1 ailleurs, LFE exclu). Stéréo : même nombre qu'avant (poids
   absents ou `[1, 1]`, identiques). Mesuré, 5.1 : une voix en surround
   mesure +1,49 dB de plus que devant. Sur la table 7.1, les arrières à ±135°
   pèsent 1,0 — c'est la règle de position de la norme.
6. **Enregistrement et sorties en flux : le mix TEL QU'IL SONNERAIT EN MODE
   STÉRÉO**, quel que soit le mode d'écoute [remplace le 2026-12-10 le repli
   ITU-R BS.775 d'abord retenu]. Raison, mesurée par la relecture : le repli
   des bus faisait varier le niveau enregistré d'un mode à l'autre (+1,6 à
   +4,6 dB), creusait un peigne avec `matrix` (ses retards repliés sur
   l'avant), claquait au changement de mode (dérivée seconde × 4 à × 14) et
   portait le creux du changement de mode dans l'enregistrement. Rendu :
   un **rendu stéréo parallèle** — chaque tranche y entre par le rendu du
   mode stéréo de sa place (`sin(azimut)`, l'arrière replié sur l'avant, la
   distance en gain : le choix 3, en permanence), ses diffusions ignorées (une musique y entre telle
   quelle), par les jumeaux stéréo des sous-groupes jusqu'à celui du master
   (`IBus.twin` : même fader, même mute ; ni creux, ni changement de
   canaux) ; la sortie d'un sous-groupe prend le jumeau de ce sous-groupe.
   Il n'existe QUE hors du mode stéréo, et tant qu'une sortie en flux du
   master ou d'un sous-groupe (ou l'écoute AFL d'un sous-groupe) le demande :
   en stéréo, les sorties prennent les bus eux-mêmes, sans un nœud de plus
   (vérifié : même nombre de nœuds, bit pour bit). Il s'ouvre au début de
   `listen()`, avant le creux : la sortie passe du bus à son jumeau dans le
   même bloc, quand les deux portent le même son ; un jumeau ouvert pendant
   une rampe de fader ou de mute part d'où elle en est (suivie par le
   calcul : `.value` d'un `AudioParam` retarde d'un bloc). Au retour en
   stéréo, la sortie reprend le bus 20 τ après la remontée du creux, sur
   l'horloge audio (un minuteur en retard n'y change rien, un minuteur en
   avance attend). Ses nœuds partent après le fondu de la dernière écoute
   AFL. Mesuré : l'enregistrement hors stéréo est celui d'une console restée
   en stéréo, sous les gestes (fader et mute des bus, fader, mute, balance et
   place des tranches, assignations, ajouts et retraits de tranches et de
   groupes, solos), à l'arrondi près hors ligne (≤ 1e-7) et ≤ 3e-5 en temps
   réel simulé (un câble retiré à 8 τ, comme dans le graphe), première
   place comprise — d'une tranche ajoutée comme d'une tranche qui sonne
   déjà (écart 3e-2 avant, 3e-8 après) : le mode stéréo y change d'étage
   par fondu croisé, l'entrée du jumeau fait de même (une entrée neuve à la
   place, l'ancienne fondue), au lieu de glisser. Et :
   niveau enregistré identique en stéréo, 5.1 et 7.1 pour `front`, `all`
   et `matrix` (≤ 0,01 dB) ; `matrix` s'enregistre exactement comme
   `front` (aucun peigne) ; d'un mode multicanal à l'autre (7.1 → casque →
   5.1), l'enregistrement ne change pas d'un échantillon ; dérivée seconde
   ≤ × 1,00 de celle du sinus à chaque changement de mode, minuteur à l'heure
   ou en retard ; une voix à 180° s'enregistre au centre. **L'écoute AFL
   d'un sous-groupe** prend aussi son jumeau : ce qu'on écoute en solo est
   ce qu'on enregistre, et un seul mécanisme sert les deux. Le repli
   `downmixMatrix` reste une fonction pure du modèle (la paire à 1, l'axe à
   √½ des deux côtés, toute autre enceinte à √½ de son côté, LFE omis ; sur
   5.1, exactement ITU-R BS.775-3, tableau 2 ; BS.775 ne définit pas le 7.1,
   la règle du surround y est étendue ; aucune normalisation), que la
   console n'emploie plus. Lever le solo d'un sous-groupe hors stéréo ne
   claque plus (× 402 avant, jumeau fermé sous l'écoute qui fondait) : × 1,34
   à 300 Hz, la valeur du mode stéréo — le fondu croisé de la régie, qui
   ne relève pas du placement : préexistant (la console d'avant la
   spatialisation fait de même), à traiter séparément.
7. **Solo sur enceintes** : le bus de solo, stéréo, sort sur la **paire
   stéréo** de la disposition (`stereoPair` : la paire avant, sinon les
   enceintes de placement les plus proches de ∓30°) — canaux 0 et 1 en 5.1
   et 7.1 (destination « discrete », aucun nœud), routé ailleurs. Une tranche
   non placée, et un `broadcast` (sa sortie est stéréo : un programme mono y
   est copié G = D), y vont aussi. Le
   master reste inchangé pendant un solo (mesuré à l'arrondi près).

Politique : `place` exige `placement` (`voice`, `music` ; `broadcast` refusé),
`diffuse` exige `upmix` (`music` seule, stéréo). Au casque, une `music` reste
en balance (le repli de D14), sur un étage après le mute. Une source déclarée `mono` est placée comme un point ; une stéréo,
comme deux canaux à ±30°.

[NV] **en temps réel** : les minuteurs du creux et du retour au bus
(simulés sous Node, à l'heure et en retard, avec la console qui se croit en
temps réel), le changement de `destination.channelCount` dans les
navigateurs (réouverture du flux de sortie, au fond du creux).

**À venir** : l'enregistrement de scène (pistes séparées et positions
horodatées, rendu à nouveau à la lecture), ticket du core #1229.

#### La politique par `kind` (complète D3)

| Traitement                                                     | `voice`  | `music`    | `broadcast` |
| -------------------------------------------------------------- | -------- | ---------- | ----------- |
| `pan` (deux enceintes)                                         | permis   | permis     | interdit    |
| **`placement`** (N enceintes, gains seuls)                     | permis   | **permis** | interdit    |
| **`upmix`** (diffusion d'une tranche stéréo : `all`, `matrix`) | interdit | permis     | interdit    |
| `spatial` (HRTF, loi de distance, réverbération de scène)      | permis   | interdit   | interdit    |

- **`placement` n'est pas de la spatialisation.** VBAP est la loi du pan
  étendue à N enceintes : des gains, sans filtre ni retard. Posée sur une
  enceinte, la piste en sort identique à l'entrée. `policy.ts` le disait déjà
  du pan (« Ce n'est PAS la spatialisation »). Le HRTF, lui, **transforme** le
  signal (filtrage par la tête, retard entre les oreilles) : D3 continue de
  l'interdire à la musique.
- Un `broadcast` en mode `"speakers"` sort sur l'avant gauche/droit, bit pour
  bit, comme aujourd'hui en stéréo.
- Une `music` en mode `"hrtf"` reste en pan : au casque, la musique n'est pas
  spatialisée.

#### La musique sur un ampli 7.1

**Le fait qui décide** (manuel d'un ampli AV 7.1 lu, même logique chez un
second constructeur) : l'ampli choisit son traitement d'après le **format du
flux**, pas d'après son contenu. En PCM multicanal, « Straight » rend les
canaux tels quels. Le décodeur de surround n'a plus de stéréo à étendre, et
« 7ch Stereo » replie d'abord tout en deux canaux, ce qui détruirait une scène
de voix. **Une page qui sort 8 canaux prend à l'ampli la décision d'étendre la
stéréo** [V manuel, à confirmer au banc]. Une tranche stéréo `music` a donc un
**mode de diffusion** :

1. **`front`, défaut** : la stéréo intacte, bit pour bit, sur l'avant
   gauche/droit ; les autres canaux sont nuls.
2. **`matrix`, l'option « étendue »** :
   - l'avant reste intact ;
   - les latéraux et les arrières reçoivent `L − R`, retardé de 10 à 20 ms
     (un retard distinct par paire), filtré passe-bas et atténué ;
   - ni centre dérivé, ni LFE.

   Un signal mono (L = R) ne va **jamais** à l'arrière : la voix chantée et
   la basse restent devant. C'est une matrice passive générique, pas la copie
   d'un décodeur de marque.

3. **`all`** : la copie sur toutes les enceintes. Disponible et nommée pour ce
   qu'elle est, une ambiance : l'image s'effondre vers l'enceinte la plus
   proche.

   Une enceinte dans l'axe (0°, 180° : un centre arrière de 6.1) n'est ni à
   gauche ni à droite : `all` et `matrix` n'y mettent rien (en `matrix`, `+S`
   et `−S` s'y annuleraient). Réglages bornés, sinon refus `option` : niveau
   −60 … 0 dB, retards 0 … 100 ms, coupure 20 Hz … Nyquist.

4. **Un multipiste** (un backing track en pistes séparées) : chaque piste est
   **placée**. La scène par défaut est **frontale** (disposition `arc`) :
   l'auditeur est un musicien face au groupe, pas au milieu.
5. **Hors première version** : l'extension fréquentielle (extraction du
   centre et de l'ambiance, Avendano et Jot 2004), qui coûte 21 à 43 ms de
   latence en `AudioWorklet`, et la réverbération vers les surrounds, qui est
   un effet créatif et pas une diffusion.

Une page de **musique seule**, sans voix placées, peut préférer ouvrir deux
canaux et laisser l'ampli étendre la stéréo. C'est le choix de
l'**application**, pas de la lib. Elle peut aussi piloter l'ampli par son
serveur (programme `straight`, Enhancer coupé) : hors lib.

#### La fenêtre de placement (console, couche 2)

- **Sur la tranche** : quand la tranche est spatialisée (`voice`) ou placée
  (`music` en mode `"speakers"`), le bouton pan devient un **bouton rond qui
  montre la position en miniature**. Un clic ouvre la fenêtre.
- **La fenêtre** : une **tête vue de dessus** (crâne, nez vers l'avant, deux
  oreilles), dessinée en schéma neutre. Un **palet** se fait glisser autour
  d'elle : l'angle donne l'azimut, l'éloignement la distance. Un **curseur à
  part** règle la hauteur, comme le panner surround des stations
  audionumériques.
- **Le fond dépend du mode** :
  - en `"hrtf"`, la tête et tout le cercle ; hauteur de −45° à +90° ;
  - en `"speakers"`, **les enceintes de la disposition déclarée**, dessinées
    à leur angle ; la paire active est mise en évidence (VBAP rendu
    visible) ; le curseur de hauteur est grisé, sans perdre sa valeur pour le
    casque ;
  - en `"stereo"`, l'arc avant seulement.
- **Les autres tranches** apparaissent en points pâles. Un clic sur l'un d'eux
  passe à cette tranche sans fermer la fenêtre.
- **Les dispositions prédéfinies** (ligne, arc, cercle) rangent d'un clic
  toutes les tranches placées.
- **Les champs numériques** (azimut, distance, hauteur) donnent la reprise
  exacte. Des boutons visibles « Devant » et « Annuler » (`front()`,
  `undo()`) ; le double-clic n'en est qu'un raccourci.
- **Tout se fait au pointeur seul** : le geste PRINCIPAL est le glisser —
  souris, trackpad (celui de la TV compris, qui arrive comme une souris),
  doigt, stylet. Le clavier est un complément.
- **Au clavier**, sur la TV à la télécommande : le palet est exposé comme
  curseur ARIA (`role="slider"`), plus un curseur par réglage fourni par
  l'application (direction, distance, hauteur).
  - sur le **palet**, la table de D14 : flèches gauche/droite azimut ±5°
    (±1° avec Maj), flèches haut/bas distance, Page précédente/suivante
    hauteur, Origine devant ;
  - sur **chacun des curseurs**, les touches règlent CE curseur, selon le
    motif slider de l'ARIA APG : ←/↓ moins, →/↑ plus, Page grand pas (45°,
    0,5 m, 15°), Origine/Fin les bornes annoncées ; sur le cercle de la
    direction (casque, enceintes), qui n'a pas de bornes, Origine ramène
    devant (0°) et Fin derrière (180°) ;
  - la table du palet est remplaçable (télécommande) ; celle des curseurs
    est fixe (c'est celle qu'annoncent les lecteurs d'écran).

  `aria-valuetext` dit la position en clair (« 30° à droite, 1,5 m »).

- **Le partage entre la lib et l'application**, comme pour les vumètres (un
  peintre dans la lib, le composant dans l'application) :
  - **la lib** : la géométrie (conversions, dispositions, paire active,
    pas du clavier) dans `model/`, fonctions pures testées sans son ; le
    dessin et les gestes, sans framework, dans `web/spatial/ui/` ;
  - **l'application** : la fenêtre (dialogue, composant de sa console).

**Livré le 2026-12-10** — entrée `@nodefony/media/web/spatial/ui`. Quatre
choix **validés par l'auteur** le même jour :

1. **Une entrée à elle**, `web/spatial/ui/`, avec son budget (D13) ; elle
   n'importe que `model/` (gardé : `clientMediaIsomorphic`, zone
   `media/web/spatial/ui`, témoin compris).
2. **La lib fournit le dessin ET les gestes**, sans framework :
   `createPlacementPainter` (canvas 2D) et `createPlacementController`, qui
   s'attache à des éléments fournis par l'application (le canvas, jusqu'à
   trois curseurs ARIA). Glisser le palet (Pointer Events, pointeur capturé,
   tactile compris), double-clic → devant, clic sur un point pâle → l'autre
   tranche, clavier, `role="slider"`, `aria-valuenow/min/max`,
   `aria-valuetext` en clair, focus visible. Le contrôleur **émet des
   intentions** (`onPlace(id, demande)`, `onSelect(id)`) et n'appelle jamais
   la console ; `dispose()` retire tous ses écouteurs. L'application fournit
   la fenêtre (dialogue) et les champs numériques.
3. **Clavier réglable** : par défaut la table ci-dessus ; l'application
   fournit la sienne (une télécommande : ↑/↓ autre tranche, OK devant). La
   table touche → intention et les pas sont purs, dans `model/placement.ts`.
4. **Dessin léger, règles des vumètres** : décor peint hors écran une fois
   par changement de taille, de mode, de disposition ou de thème ; vignettes
   des palets une fois par changement de tranches ; une image = des copies,
   un arc, quelques cercles, ni texte ni objet créé ; aucune boucle, un
   `requestAnimationFrame` au plus par changement ; `devicePixelRatio`
   (borné à 2, `maxPixelRatio`) ; thème et libellés injectables (français
   par défaut). Sur
   enceintes, **la distance ne se règle pas au glisser** : le palet tourne
   juste à l'extérieur du cercle des enceintes, la distance passe par un
   champ.

Décisions de mise en œuvre (non tranchées par la maquette) :

- en `"stereo"`, la hauteur est grisée comme sur enceintes (la balance ne
  la rend pas), et le glisser ne règle que l'azimut, replié sur l'arc avant
  à la même balance (un point à 135° donne 45°) ;
- le double-clic et Origine ne ramènent devant que l'**azimut** : la
  distance et la hauteur (peut-être grisée, donc invisible) restent ;
- un pas du clavier tombe sur la grille du pas (23° → 25°) et va toujours
  dans le sens demandé (une distance de 5 m saisie au champ, hors des
  bornes du geste, revient à 2,5 m par « plus près » et ne bouge pas par
  « plus loin ») ; une touche sans effet (borne, hauteur grisée, bout de la
  liste) n'est pas retenue : elle reste à l'application ;
- les attributs ARIA suivent chaque touche et la FIN d'un glisser, pas
  chaque mouvement (aucune chaîne créée par mouvement) ; la demande passée à
  `onPlace` pendant un glisser est le même objet, réutilisé ;
- la place d'avant le geste (rond pointillé) reste après le geste, pour
  `undo()` ; elle s'efface au changement de tranche ; un simple clic n'en
  pose pas (elle naît au premier mouvement du glisser).

**Relecture (2026-12-10), corrections et compléments** — décisions de mise
en œuvre validées par l'auteur le même jour :

- **le glisser** : un pointeur à la fois (un second doigt ne vole pas le
  geste) ; le palet ne part qu'au-delà de 4 px (un clic ne le déplace pas) ;
  « tape puis glisse » au trackpad marche comme l'appui maintenu ; le
  décalage d'appui est gardé (le palet ne saute pas sous le pointeur) ; le
  rectangle du canvas est relu au défilement de la page ; `buttons = 0`,
  `pointercancel` et `lostpointercapture` terminent le geste ;
- **le survol** (souris, trackpad, stylet ; jamais au doigt) : un halo léger
  sur le palet visé, curseur `grab` sur la tranche choisie, `grabbing` en
  glissant, `pointer` sur un point pâle ; il ne déplace aucune source et ne
  redessine que si la cible change. Option `hoverFocus` (désactivée par
  défaut) : le survol porte la tranche et le focus rouge, comme le pavé de
  la TV ;
- **le double-clic** ne compte que sur le palet choisi (deux appuis dans le
  vide ne ramènent rien devant) ;
- **pointeurs imprécis** (télécommande gyroscopique, présentée comme souris
  et clavier : glisser = OK maintenu en bougeant la main, avec un léger
  tremblement) : `grabRadius` élargit la prise autour de chaque palet (px
  CSS ; jamais moins que la portée ordinaire ; seul le plus proche est pris,
  la tranche choisie ne l'emporte que sur son propre disque) ; `snapDegrees`
  aimante l'azimut du GLISSER sur ses multiples (la distance n'est pas
  aimantée, le clavier garde ses pas). Négatifs ou non finis : refus
  `SpatialError` `option` (D11), comme un pas du clavier nul, négatif ou non
  fini ;
- **le clavier** : une touche avec Ctrl, Alt ou Cmd reste à la page ; en
  stéréo, une source placée derrière (par le casque) est repliée sur l'arc
  avant avant le pas, et l'ARIA la dit repliée ;
- **le focus visible** suit `:focus-visible` (Tab : rouge ; clic : non),
  avec un repli « pas d'appui en cours » là où le sélecteur manque ;
- **l'ARIA** : sans tranche choisie, les curseurs sont vidés et
  `aria-disabled` ; les bornes de distance sont celles de la géométrie ;
  sans curseur de hauteur, au casque, la hauteur est dite dans le texte de
  la direction. Annoncer le changement de tranche revient à l'application ;
- **le dessin** : le nom d'une tranche ne sort jamais du canvas (de côté ;
  dans l'axe ou s'il ne tient pas, au-dessus devant, au-dessous derrière) ;
  copié au pixel d'écran ; un nom trop long est tronqué par « … ». Les
  enceintes hautes (|élévation| ≥ 30°) sont en pointillé comme le LFE : le
  placement ne les sert pas. Sur enceintes, toute distance de 1 m au bout
  du geste a son rayon (plus de distances confondues au même rayon) ;
- **le coût** : même taille et même densité, `resize()` ne repeint rien ;
  les vignettes ne se refont que si un nom, une couleur ou une initiale
  change — une PLACE se passe par `setPosition`, jamais par `setSources` ;
  changer de mode ne refait que le décor ; le calque allumé n'est
  dimensionné que sur enceintes. `resize()` est à rappeler au changement de
  `devicePixelRatio` (zoom, autre écran).

**Retouches (2026-12-10), validées par l'auteur** — à l'usage de la fenêtre
dans une application (écran lu de loin, téléphone, ordinateur) :

- **un nom par groupe de palets** : un palet à moins d'un diamètre du
  premier palet d'un groupe (une scène multipiste non placée : onze au même
  endroit) en est (`groupPoints`, pur) ; un groupe tient dans un palet,
  jamais une chaîne qui s'étire (« au même endroit » reste vrai). Chaque palet reste peint à sa
  place (la vérité), la choisie dessus ; le groupe n'a qu'un nom — celui
  de la tranche choisie si elle en est, sinon du premier — suivi de « +N »,
  à la place d'un nom seul, jamais coupé ; `aria-valuetext` le dit (« Basse
  et 10 autres au même endroit »). Deux noms de groupes voisins qui se
  touchent : le second se pose une ligne au-delà, vers l'extérieur (une
  ligne et demie au plus, dans le canvas, jamais à travers la tête), sinon
  ils se chevauchent plutôt que de mentir sur la place. Recalcul seulement
  quand une place, la choisie, la taille ou le mode change ; tableaux
  typés, « +N » préparés dans l'atlas : aucun texte ni objet par image.
  **Remplace** un premier essai qui écartait chaque nom vers la place
  libre la plus proche : sur une scène en arc devant, des noms finissaient
  derrière la tête (une place fausse), pour deux à trois fois le coût
  d'une image ;
- **noms des enceintes** : option `speakerLabels: "name"` (défaut
  `"code"`) ; les noms viennent de la table des libellés (`speakerMarks`,
  `\n` = à la ligne), jamais du code : aucune langue supposée. Une clé
  `disposition/code` (`"5.1/SL"`) prime pour une disposition nommée — la
  table française dit « Surround » en 5.1 (comme un ampli) et « Latéral »
  en 7.1, sur les pavés comme dans `aria-valuetext` ;
- **une source qui parle** : `setActive(id, oui)`, deux anneaux fixes à sa
  couleur sous les palets, une image ; ni décor ni vignettes repeints ;
  appelé au CHANGEMENT d'activité (témoin de parole), jamais par image. Un
  halo animé aurait demandé une boucle d'images tant qu'on parle : écarté ;
- **un pas demandé par l'application** (sa table de touches) :
  `step(axe, signe, taille?)`, le même calcul qu'une touche (`stepSlider`),
  par `onPlace`, avec le rond pointillé et `undo()`. **Un geste**, pour le
  rond pointillé : un glisser entier ; `front()` à lui seul ; une suite de
  touches ou de pas sur la même tranche, chacun moins de `stepPauseMs`
  (1500 ms) après le précédent — une pause plus longue, une autre tranche
  ou un glisser en ouvrent un autre. Négatif ou non fini : `SpatialError`
  `option` ;
- **le focus montré par l'application** : `showFocus(oui)` dessine le focus
  rouge du palet choisi sans `:focus-visible` (la navigation de
  l'application l'a sur lui) ; faux par défaut, si bien qu'au pointeur le
  rouge ne vient toujours pas.

Coût mesuré (Chrome sans écran, Mac, onze palets, 7.1, textes × 1,2,
confondus ou en arc, une tranche déplacée à chaque image ou aucune) : une
image 0,017 à 0,027 ms, groupes compris (0,026 à 0,030 ms avant les
retouches, même banc ; 0,056 à 0,071 ms avec le premier essai) ;
`setActive` et `showFocus` coûtent une image. Poids : voir D13.

[NV] sous un vrai pointeur (souris, doigt, stylet), un vrai lecteur d'écran
et à la télécommande : les tests tournent sous Node, sur un contexte 2D et
des éléments factices. [NV] le coût sur une petite machine : mesuré sur Mac
seulement.

#### Ce que la lib ne fait pas

- Elle ne détecte ni le casque, ni l'ampli, ni la disposition des enceintes
  (D4).
- Elle ne règle ni le système (profil de sortie, disposition des haut-parleurs
  de l'OS), ni l'ampli.
- Elle ne suit pas la tête : aucune API web standard n'expose l'orientation d'un
  casque. L'auditeur se tourne par `AudioListener`.
- Les sorties en flux (D6, `MediaStreamAudioDestinationNode`) restent
  stéréo : la sortie multicanale est la **destination du contexte**. Une sortie
  en flux ne porte jamais un placement HRTF (D9).

#### Critères de test

**Sous Node** (`OfflineAudioContext` à 8 canaux : fonctionne en
`node-web-audio-api` 2.2.0, mesuré) :

| Cas                        | Critère                                                                                                                                   |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `music` en `front`         | canaux 0 et 1 identiques à l'entrée (écart 0), canaux 2 à 7 nuls                                                                          |
| placement sur une enceinte | pour chaque enceinte, une source à son azimut : ce canal porte l'énergie, les autres sous −60 dB                                          |
| placement entre deux       | exactement 2 canaux non nuls ; somme des carrés des gains = 1 à ±0,1 dB                                                                   |
| tour complet en rampe      | puissance totale constante à ±0,1 dB ; critère D5 tenu                                                                                    |
| ordre des canaux (7.1)     | +90° → canal 7 ; +135° → 5 ; −90° → 6 ; −135° → 4 ; 0° → 2                                                                                |
| LFE                        | canal 3 strictement nul dans tous les placements                                                                                          |
| aucun mixage implicite     | une voix mono placée à +30° ne met rien dans le canal 0                                                                                   |
| `matrix`                   | avant bit pour bit ; entrée mono → surrounds sous −80 dB ; retard = consigne à ±1 échantillon ; niveau à ±0,5 dB                          |
| HRTF, indices seulement    | à +90° droite − gauche ≥ 3 dB, symétrique à −90° (±1,5 dB) ; à 0° écart ≤ 2 dB (sujet de Node asymétrique : 1,6 dB mesuré en bruit blanc) |
| glissé de souris (7.1)     | une position toutes les 10 ms : puissance constante à ±0,1 dB, D5 tenu, arrivée exacte                                                    |
| repli `"stereo"`           | pan = sin(azimut) à ±0,01                                                                                                                 |
| politique                  | `spatial` sur une `music`, `placement` ou `upmix` sur un `broadcast` : `MediaPolicyError`                                                 |
| dispositions               | `layoutPreset("circle", 6)` → 6 azimuts à 60° d'écart ; fonctions pures                                                                   |

Le HRTF de `node-web-audio-api` vient d'un autre sujet (IRC_1003) que celui des
navigateurs : les tests jugent des **indices** (écart de niveau et de temps
entre les oreilles), jamais des échantillons, et jamais Node contre Chrome.
**D5 au casque ne se prouve pas sous Node** : son `PannerNode` HRTF change de
filtre de tête d'un bloc à l'autre, sans fondu (mesuré : un nœud nu déplacé
donne une dérivée seconde × 10,5 à × 11,4, contre × 1,0 immobile). Sous
Node, le test vérifie que le glissement de la lib fait au moins trois fois
mieux que le nœud nu ; D5 au casque se mesure au banc Chrome, qui fond entre
deux filtres.

**Au banc** :

- `maxChannelCount` relevé à l'ouverture et après chaque changement de sortie ;
- **identification des canaux** : une sortie virtuelle à 8 canaux,
  enregistrée, prouve que le canal i arrive à la position attendue ; puis une
  écoute enceinte par enceinte sur l'ampli, une fois par banc. Latéraux et
  arrières peuvent se croiser selon la convention de chaque étage HDMI : le
  noyau Linux documente lui-même cette correspondance croisée. [mesuré le
  2026-12-10, à l'oreille, sur un ampli 7.1 en entrée HDMI] Le défaut réel
  était plus large : un serveur de son qui ne lit pas la carte des canaux
  de la sortie HDMI suppose l'ordre d'une carte analogique, et seuls FL et FR
  tombent juste (RR au centre, FC sur un côté). Il se corrige dans la
  configuration du serveur de son, jamais dans la lib ; l'écoute doit
  envoyer les canaux **par leur nom** au serveur de son, sans outil qui les
  convertisse : un outil de test d'enceintes en ligne de commande a donné,
  par sa propre conversion, une carte fausse d'une autre façon ;
- la charge du fil audio pour six voix, dans les trois modes. Sous Node, un
  `PannerNode` HRTF coûte 20 à 35 fois un pan ; un placement sur 8 canaux
  coûte autant qu'un pan. Ces chiffres ne sont pas ceux de Chrome : on ne
  décide rien sur eux.

**Les cas d'essai de l'application** : une **table ronde** de cinq ou six
lectures LibriVox (domaine public, lecteurs différents) lues ensemble, et un
**backing track de blues** sur un ampli 7.1. Aucun seuil de la lib ne se règle
sur le matériel d'essai.

#### La console refaite : les choix de forme [décidé par l'auteur le 2026-12-10]

Tranchés sur une maquette (perdue avec un dossier temporaire ; la console
livrée en tient lieu, `ConsoleStrip.svelte` et la fenêtre de placement de
`web/spatial/ui` en sont la référence). Recommandés un par un, validés :

1. **Une seule page** : la console refaite ; les démonstrations sont des
   scènes de sa barre Scène (synthé, table ronde, blues stéréo, blues
   multipiste).
2. **Ordinateur** : panneau à onglets à droite (Aide · Sources · Sorties ·
   Trajet) ; écran étroit : dessous.
3. **Fenêtre de placement** : points pâles = les autres tranches ; rond en
   pointillé = la place d'avant le geste.
4. **Distance** : sur enceintes, en champ seul (palet hors du cercle) ; au
   casque, aussi à la souris.
5. **TV** : ↑↓ = autre tranche, OK = devant (dans « Placer ») ; pas de mode
   casque sur la TV.
6. **TV, console** : OK ouvre un menu de tranche (Placer · Muet · Solo),
   jamais un muet direct.
7. **Diffusion** : « Avant · Étendue · Partout » (`front` / `matrix` /
   `all` en petit sur ordinateur).
8. **Test des enceintes** : tour de la pièce, une enceinte à la fois, on
   attend la réponse ; « entendue ailleurs » → le test continue, le bilan le
   redit et l'explique (l'ordre des canaux relève du système).
9. **REC du master en 7.1** : le mix « comme en mode stéréo » par le jumeau
   stéréo des bus (remplace le repli ITU d'abord retenu).
10. **Voix de la table ronde** nommées par l'auteur lu.
11. **Langue** : TV en français ; ordinateur en codes, le français au survol ;
    en 5.1, « Surround gauche / droit » comme sur un ampli.

La TV ne montre pas : trim, égaliseur, envois, N-1, PFL/AFL, micro, disque,
REC, distance et hauteur, réglage fin de la matrice. Tout le reste de la
console est conservé sur ordinateur, libellés compris.

### D15 — Les conteneurs : démultiplexer, multiplexer, jamais décoder [décidé le 2026-12-10]

**Décidé par l'auteur le 2026-12-10**, à la suite de D14 : l'enregistrement de
la console sort le mix « tel qu'en mode stéréo », donc sans les placements.
Garder chaque source et ses positions exige un conteneur multipiste avec des
métadonnées horodatées, et la lib n'en lit ni n'en écrit aucun. Le même jour,
l'auteur a étendu le chantier à **tous** les conteneurs courants, **la vidéo au
même rang que l'audio**, et a exigé que chaque conteneur lu devienne une
source de la console. Epic : #1226 ; tickets en fin de section.

**L'état de départ [mesuré, code lu le 2026-12-10].** L'entrée
`@nodefony/media/format` (D13 : 8 Ko de budget, 7,0 Ko mesurés) lit des
en-têtes H.264, des paquets MPEG-TS et le segment d'entrée HLS, des manifestes
HLS. **Elle n'a aucun écrivain de conteneur** : `paff.ts` réécrit le `trun`
d'un segment MP4 fragmenté **existant** (réassemblage des trames PAFF), ne crée
ni `ftyp`, ni `moov`, ni `moof`, et rend `null` sur une forme inattendue au
lieu d'un refus codé. Aucun lecteur de conteneur audio. Côté navigateur,
`decodeAudioData` décode WAV, FLAC, Ogg et MP3, mais **une seule piste, le
fichier entier en mémoire, sans horodatage ni métadonnée** ; aucun navigateur
ne lit AVI, MPEG-PS ou FLV.

#### Le principe : démultiplexer, pas décoder

La lib **sépare** les pistes d'un fichier et rend, pour chacune, ses
échantillons compressés horodatés, la configuration de son décodeur et ses
métadonnées ; elle **assemble** l'inverse. Elle ne décode ni n'encode aucun
codec :

- **le décodage existe déjà là où il faut** : WebCodecs (`AudioDecoder`,
  `VideoDecoder`) dans le navigateur, ffmpeg ou GStreamer sur le serveur. Un
  décodeur en JavaScript ou en WASM serait plus lent, plus lourd, et un second
  exemplaire de ce que la plateforme fait ;
- **un conteneur est de la structure, un codec est du calcul** : le premier
  tient dans quelques Ko de code isomorphe, le second non (D13) ;
- **la même lecture sert les deux côtés** : le serveur sait ce que contient un
  fichier sans lancer ffprobe, le navigateur lit des pistes que
  `decodeAudioData` mélange ou ignore.

La seule frontière franchie est volontaire et isolée : la **source de
console** (ci-dessous) appelle WebCodecs pour jouer une piste, dans une entrée
`web/` à part ; les lecteurs de conteneurs, eux, restent sans décodeur.

#### L'interface commune

Isomorphe, sous `client/media/format/core/` : aucun DOM, aucun module Node
(D1). Les configurations ont la **forme** de celles de WebCodecs sans en
importer le type : une entrée isomorphe ne nomme pas `AudioDecoderConfig`.

```ts
/** Où lire : des plages d'octets, jamais un fichier entier. */
interface IByteSource {
  /** Taille si connue (fichier, Content-Length) ; null en direct. */
  readonly size: number | null;
  /** Au plus `length` octets depuis `offset` ; moins = fin de la source. */
  read(
    offset: number,
    length: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array>;
}

/** Où écrire. `writeAt` seulement si la cible sait revenir en arrière. */
interface IByteSink {
  write(chunk: Uint8Array): Promise<void>;
  writeAt?(offset: number, chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

type ContainerFormat =
  | "mp4"
  | "wav"
  | "matroska"
  | "webm"
  | "ogg"
  | "flac"
  | "mp3"
  | "adts"
  | "mpegts"
  | "mpegps"
  | "avi"
  | "flv";

type Speaker =
  | "FL"
  | "FR"
  | "FC"
  | "LFE"
  | "BL"
  | "BR"
  | "FLC"
  | "FRC"
  | "BC"
  | "SL"
  | "SR"
  | "TC"
  | "TFL"
  | "TFC"
  | "TFR"
  | "TBL"
  | "TBC"
  | "TBR";

/** Forme de `AudioDecoderConfig` (WebCodecs), sans type DOM. */
interface IAudioConfig {
  readonly codec: string; // "flac", "opus", "mp4a.40.2", "pcm-s24", "ac-3"…
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  readonly description?: Uint8Array;
}

/** Forme de `VideoDecoderConfig` (WebCodecs), sans type DOM. */
interface IVideoConfig {
  readonly codec: string; // "avc1.64001f", "hvc1.1.6.L93.B0", "av01.0.04M.08", "vp09.00.10.08"…
  readonly description?: Uint8Array; // avcC, hvcC, av1C ; absente = Annex B
  readonly codedWidth: number;
  readonly codedHeight: number;
  readonly displayAspectWidth?: number;
  readonly displayAspectHeight?: number;
}

interface ITrackBase {
  readonly id: number;
  readonly timescale: number; // ticks par seconde des horodatages de la piste
  readonly durationTicks: number | null;
  readonly language?: string; // BCP 47
  readonly label?: string;
  readonly isDefault: boolean;
  /** Le codec est-il dans le registre WebCodecs ? Sinon : serveur seulement. */
  readonly webCodecs: boolean;
}
interface IAudioTrack extends ITrackBase {
  readonly kind: "audio";
  readonly config: IAudioConfig;
  /** Ordre des canaux tel que le conteneur le dit ; null s'il ne dit rien. */
  readonly channelOrder: readonly Speaker[] | null;
  /** Amorçage et remplissage, en trames : rendus, jamais appliqués. */
  readonly delay: {
    readonly primingFrames: number;
    readonly paddingFrames: number | null;
  } | null;
}
interface IVideoTrack extends ITrackBase {
  readonly kind: "video";
  readonly config: IVideoConfig;
  readonly rotation: 0 | 90 | 180 | 270;
  readonly interlaced: "progressive" | "fields" | "unknown";
}
interface IMetadataTrack extends ITrackBase {
  readonly kind: "metadata";
  readonly mime: string; // "application/vnd.nodefony.scene+json"…
}
type ITrack = IAudioTrack | IVideoTrack | IMetadataTrack;

interface ISample {
  readonly trackId: number;
  readonly dts: number | null; // ordre de décodage ; null si le conteneur ne le dit pas
  readonly pts: number | null; // instant d'affichage ; null si irreconstructible
  readonly durationTicks: number;
  readonly key: boolean;
  readonly data: Uint8Array;
  /** Trames à jeter au début ou à la fin de ce morceau (Opus, MP3, AAC). */
  readonly discard?: {
    readonly startFrames: number;
    readonly endFrames: number;
  };
}

interface IMediaInfo {
  readonly format: ContainerFormat;
  readonly durationS: number | null;
  readonly tracks: readonly ITrack[];
  readonly tags: Readonly<Record<string, string>>;
  readonly seekable: boolean;
  readonly notes: readonly FormatNote[];
}

interface IDemuxer {
  open(signal?: AbortSignal): Promise<IMediaInfo>;
  /** Dans l'ordre du fichier, c'est-à-dire de DÉCODAGE, toutes pistes entrelacées. */
  samples(options?: {
    readonly tracks?: readonly number[];
    readonly signal?: AbortSignal;
  }): AsyncIterableIterator<ISample>;
  /** Se place sur le dernier point d'accès ≤ t ; rend l'instant réel, en s. */
  seek(seconds: number, signal?: AbortSignal): Promise<number>;
  close(): Promise<void>;
}

interface IMuxer {
  addTrack(track: Omit<ITrack, "id" | "durationTicks">): number;
  start(): Promise<void>; // en-tête : ftyp + moov, RIFF, EBML, OpusHead…
  write(sample: ISample): Promise<void>; // `order` si le dts recule dans une piste
  flush(): Promise<void>; // ferme le fragment, le cluster ou la page en cours
  finish(): Promise<void>; // index, durée, tailles (par writeAt si possible)
}

interface IFormatLimits {
  readonly maxHeaderBytes: number; // un `moov`, une PMT, un ID3v2 : 64 Mio par défaut
  readonly maxSampleBytes: number; // 64 Mio par défaut
  readonly maxTagBytes: number; // 1 Mio par défaut ; une image d'étiquette au-delà est sautée
  readonly maxDepth: number; // imbrication des boîtes et éléments : 32
  readonly maxEntries: number; // entrées d'une table : 2^24
}
```

Les **horodatages** sont des entiers en ticks de la piste (`timescale`), en
`number` : sûrs jusqu'à 2^53, soit plus de 3 000 ans à 90 kHz. Les
**positions** dans une source aussi : plus de 4 Gio sans `bigint`.
Une piste dont le codec est hors du registre WebCodecs (AC-3, E-AC-3,
MPEG-2 vidéo, MPEG-4 partie 2, MJPEG, DTS) est **décrite** et ses échantillons
sont rendus : seul le serveur saura les décoder (`webCodecs: false`).

#### La vidéo, au même rang que l'audio

| Codec        | Configuration lue                                               | Chaîne WebCodecs                                 | Forme des échantillons                                                    |
| ------------ | --------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------- |
| H.264 / AVC  | `avcC` (MP4, Matroska, FLV), SPS (TS, PS, AVI)                  | `avc1.PPCCLL`                                    | AVCC avec description, Annex B sans [NV : acceptée par chaque navigateur] |
| H.265 / HEVC | `hvcC` ; `hvc1` (paramètres hors flux) ou `hev1` (dans le flux) | `hvc1.…` / `hev1.…` (ISO/IEC 14496-15, annexe E) | comme AVC                                                                 |
| AV1          | `av1C`                                                          | `av01.P.LLT.DD`                                  | OBU                                                                       |
| VP8 / VP9    | `vpcC` (MP4), `CodecPrivate` (Matroska)                         | `vp8`, `vp09.PP.LL.DD`                           | images                                                                    |
| MPEG-2 vidéo | en-tête de séquence (TS, PS)                                    | aucune                                           | images, serveur seulement                                                 |

- **PTS et DTS distincts** : avec des images B, l'ordre de décodage n'est pas
  celui d'affichage. `samples()` rend toujours l'ordre de **décodage**, celui
  qu'attend un décodeur. Matroska et FLV ne stockent que l'affichage (plus un
  décalage de composition en FLV) ; AVI ne stocke que l'ordre : `pts` peut y
  valoir `null`, avec une note.
- **Images clés et navigation** : `stss`, drapeaux de `trun`, `sidx`,
  `mfra`/`tfra` (MP4) ; `Cues` (Matroska) ; `idx1`, `indx`/`ix##` (AVI) ;
  IDR, IRAP ou en-tête de séquence (TS, PS) ; `onMetaData.keyframes` (FLV).
  `seek(t)` rend la dernière image clé dont l'instant ≤ t.
- **Géométrie** : rotation (matrice de `tkhd`, projection Matroska [NV]),
  rapport d'aspect (`pasp`, `DisplayWidth`/`DisplayHeight`, en-tête de
  séquence MPEG-2), couleur (`colr`, `Colour`).
- **Entrelacement** : signalé (`fiel`, `FieldOrder`, `frame_mbs_only_flag`) ;
  un H.264 codé en trames (PAFF) se répare par la fonction existante, hors
  des lecteurs.
- **Écriture** (MP4 et WebM) : audio, vidéo et métadonnées **multiplexés**, les
  échantillons entrelacés dans le temps avec un tampon borné ; un fragment
  (MP4) ou un cluster (WebM) vidéo commence par une image clé, pour qu'il se
  décode seul.

#### Lire par blocs

- **Jamais un fichier entier en mémoire.** Un lecteur avance dans une fenêtre
  (**256 Kio**, mesuré et tranché le 2026-12-11 : 15 à 30 % plus rapide que 64 Kio) et **saute** ce qu'il n'a pas à lire par sa
  taille déclarée : un `mdat` de 3 Gio devant un `moov` en fin de fichier, le
  `data` d'un WAV devant un `iXML`, `movi` d'un AVI devant son `idx1`.
- **La mémoire est bornée par `IFormatLimits`**, pas par la taille du fichier.
  Une table qui annonce plus d'entrées qu'elle n'a d'octets est refusée
  **avant** toute allocation (le contrôle existe déjà dans
  `mergePaffSegment`).
- **4 Gio et plus** : `co64` et `largesize` (MP4), `ds64` (RF64, BW64),
  `AVIX` et `ix##` (OpenDML), tailles EBML sur 8 octets. Prouvé sur une
  **source virtuelle** de 5 Gio qui fabrique ses octets à la demande : aucun
  fichier de 4 Gio sur disque ni dans le dépôt.
- **Deux modes de source** : accès direct (fichier, `Blob`, HTTP à plages),
  où `seek` marche ; séquentielle (direct, prise en cours), où `seek` lève
  `seek` et où seules les structures en tête sont lues.
- Le serveur écrit son adaptateur de fichier (`FileHandle.read`) hors de
  l'entrée isomorphe : dix lignes, dans `server/`.

#### Les refus codés (D11)

`FormatError.reason` — seuls les codes font partie du contrat ; chaque erreur
porte aussi `format` et l'adresse (`offset`) où elle a été constatée.

| `reason`      | Quand                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------- |
| `signature`   | ce n'est pas ce format (octets magiques absents)                                                  |
| `truncated`   | la source finit au milieu d'une structure annoncée                                                |
| `corrupt`     | structure incohérente : taille qui déborde son parent, somme de contrôle fausse, champ hors norme |
| `unsupported` | conforme mais non pris en charge : codec, variante, version, contenu chiffré                      |
| `limit`       | une borne de `IFormatLimits` franchie                                                             |
| `seek`        | instant inatteignable (source séquentielle, aucun index et parcours refusé)                       |
| `order`       | multiplexeur : `dts` qui recule dans une piste                                                    |
| `state`       | appel hors cycle de vie (écrire après `finish`, lire après `close`)                               |
| `aborted`     | `AbortSignal` déclenché                                                                           |

**Les anomalies tolérées ne sont pas des erreurs** : un enregistrement
interrompu (taille `0xFFFFFFFF`, `movi` trop court), un index absent, une
page Ogg abîmée qu'on saute, un trou de continuité MPEG-TS. Le lecteur
continue et le dit par une **note** codée (`FormatNote` : `size-unknown`,
`no-index`, `continuity`, `discontinuity`, `chain`, `pmt-change`,
`duration-estimated`, `sbr-implicit`, `no-pts`, `tag-skipped`,
`channel-mask`, `edit-list`, `field-pictures`). Refuser ces fichiers
refuserait la moitié des fichiers réels.

**Écart assumé** : les fonctions existantes du chemin HLS (`psiOf`,
`mergePaffSegment`…) gardent leur contrat (`null`, `RangeError`) ; elles
servent un relais qui doit laisser passer un segment intact. Les nouveaux
lecteurs lèvent `FormatError`.

#### La robustesse se prouve par un banc commun

Un seul banc, `tests/fixtures/formatFuzz.ts`, sur le patron de
`tests/clientMediaFormatFuzz.test.ts` (graine fixe, `prng`, octets
« presque plausibles ») :

- **fixtures réelles** : produites par ffmpeg sur signaux de synthèse
  (commande en tête de chaque test), plus les prises de `MediaRecorder` ;
  chaque piste comparée à `ffprobe -show_packets -show_data_hash sha256`
  (nombre, horodatages, somme de contrôle des octets) à 0 près ;
- **troncatures** : toutes les longueurs jusqu'à 64 Kio, puis 2 000 tirées ;
- **mutations** : 10 000 par lecteur (bits inversés, octets écrasés, blocs
  dupliqués ou retirés, tailles mises à 0 ou au maximum) ;
- **verdicts** : seule `FormatError` sort ; chaque entrée rend la main ; le
  nombre d'appels à `read` reste borné par la taille de la source (aucune
  relecture en boucle) ; l'allocation ne dépasse pas `IFormatLimits`.
  Chaque garde est **vue mordre** : on la retire, un test tombe.

#### Symbiose console ↔ conteneur

**Décidé par l'auteur le 2026-12-10 : chaque conteneur lu devient une source
de la console.** Aujourd'hui une tranche reçoit quatre origines
(`SourceSpec`, `web/engine/AudioGraph.ts`) : un élément média (le navigateur
mélange alors toutes ses pistes audio en une), un `MediaStream`, une
`MediaStreamTrack`, ou un nœud. Le multipiste de démonstration
(`consoleDemo/multitrack.ts`) décode chaque piste **en entier** par
`decodeAudioData`, un fichier par piste, et branche le tampon comme nœud.
[mesuré, code lu]

Une **cinquième origine, « une piste d'un conteneur »**, entrée
`@nodefony/media/web/container` (#1227) :

- démultiplexée par `IDemuxer`, décodée par `AudioDecoder` (WebCodecs), lue
  **par blocs** : une fenêtre d'avance par piste (proposée : 2 s, à
  mesurer), jamais le fichier entier ;
- **une piste = une tranche** ; le conteneur renseigne la tranche : nom,
  langue, disposition (`layout` ; 5.1 et 7.1 réordonnés vers l'ordre de
  Chromium par la table ci-dessous, jamais devinés) ;
- **synchronisation à l'échantillon** : un seul `AudioWorklet` à N sorties lit
  les pistes d'un même fichier sur **un compteur de trames commun** — la même
  raison que la capture de scène, en miroir ;
- **transport commun** : lecture, pause, saut ; le saut repart **à la trame
  exacte** (décodage depuis le point d'accès et le pré-roulage, trames
  antérieures jetées) ; amorçage et remplissage appliqués ici, pas dans le
  lecteur de conteneur ;
- une scène enregistrée se rouvre par cette voie : ses tranches et leurs
  positions sont recréées depuis le fichier (#1229).

Critères [conçu] : un MP4 à 4 pistes audio → 4 tranches ; 0 trame d'écart
entre pistes (impulsion simultanée) ; saut exact à la trame ; mémoire bornée
sur 2 h ; aucune discontinuité à la frontière de deux blocs décodés (dérivée
seconde, critère de D5). [NV levé le 2026-12-12] : qui rééchantillonne une
piste dont la fréquence n'est pas celle du contexte — le worklet, mesuré
(« #1227, étape 3 : la source de console »).

#### Les familles : une entrée chacune, un budget chacune (complète D13)

Une entrée par famille, pour qu'un lecteur WAV ne paie pas Matroska. Les
entrées de famille importent le socle de `@nodefony/media/format`, compté
**externe** dans leur mesure, comme le socle client. Budgets **proposés, à
mesurer** à la livraison, puis tranchés comme en D13.

| Format                                 | Audio | Vidéo | Métadonnées                                    | Lecture | Écriture          | Entrée                             | Budget proposé | Ticket |
| -------------------------------------- | ----- | ----- | ---------------------------------------------- | ------- | ----------------- | ---------------------------------- | -------------- | ------ |
| H.264, HLS, PAFF                       | —     | H.264 | —                                              | oui     | réécriture PAFF   | `@nodefony/media/format`           | 8,5 Ko         | —      |
| socle commun des conteneurs            | —     | —     | —                                              | —       | —                 | `@nodefony/media/format/core`      | 3 Ko           | #1227  |
| MP4 / ISO BMFF (progressif, fragmenté) | oui   | oui   | `mett`, `udta`/`ilst`, `chnl`                  | oui     | —                 | `@nodefony/media/format/mp4/demux` | 9 Ko + socle   | #1227  |
| MP4 fragmenté                          | oui   | oui   | `mett`, `udta`/`ilst`, `chnl`                  | —       | fragmenté         | `@nodefony/media/format/mp4/mux`   | 5 Ko + socle   | #1227  |
| WAV, RF64, BW64, BWF                   | oui   | —     | `bext`, `iXML`, `axml`/`chna`, `LIST`          | oui     | oui               | `@nodefony/media/format/wav`       | 4 Ko           | #1228  |
| Matroska / WebM                        | oui   | oui   | `Tags`, sous-titres texte                      | oui     | oui, + réparation | `@nodefony/media/format/matroska`  | 8 Ko           | #1230  |
| Ogg (Opus, Vorbis, FLAC)               | oui   | —     | commentaires Vorbis                            | oui     | Ogg Opus          | `@nodefony/media/format/ogg`       | 5 Ko           | #1231  |
| FLAC natif, MP3, AAC ADTS              | oui   | —     | ID3v2/v1, APEv2 (sauté), commentaires Vorbis   | oui     | —                 | `@nodefony/media/format/audio`     | 6 Ko           | #1232  |
| MPEG-TS                                | oui   | oui   | descripteurs de PMT (langue, audiodescription) | oui     | —                 | `@nodefony/media/format/ts`        | 6 Ko           | #1233  |
| AVI / OpenDML, MPEG-PS, FLV            | oui   | oui   | `strn`, `onMetaData`                           | oui     | —                 | `@nodefony/media/format/legacy`    | 6 Ko           | #1234  |
| source de console                      | oui   | —     | —                                              | (joue)  | —                 | `@nodefony/media/web/container`    | 5 Ko           | #1227  |
| scène : modèle, validation             | —     | —     | `IScene`                                       | oui     | oui               | `@nodefony/media/scene`            | 3 Ko           | #1229  |
| scène : capture, lecture               | oui   | —     | événements                                     | oui     | oui               | `@nodefony/media/web/scene`        | 6 Ko           | #1229  |

Le modèle `@nodefony/media/model` (5,6 Ko pour 6) n'absorbe pas le format de
scène : d'où `@nodefony/media/scene`.

#### Bibliothèques existantes : vérifier avant d'écrire

**Règle (2026-12-10)** : chaque ticket de famille commence par vérifier si une
bibliothèque **compatible Apache 2.0** couvre son format derrière
`IDemuxer`/`IMuxer` (un adaptateur), mesure son poids contre le budget de
l'entrée, la passe au **même banc de robustesse**, et n'écrit que ce qu'elle
ne couvre pas. La décision se consigne ici, format par format.

| Bibliothèque | Ce qu'elle annonce                                                              | À vérifier [NV]                                                                                                          |
| ------------ | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Mediabunny   | TypeScript, sans dépendance ; lit et écrit MP4, WebM, Ogg, WAV, MP3, ADTS, FLAC | licence, couverture format par format, fonctionnement sous Node sans DOM, poids après élagage, refus codés ou exceptions |
| mp4box.js    | lecture et écriture ISO BMFF                                                    | licence (BSD-3 annoncée), poids, écriture fragmentée, typage                                                             |

Ce que la règle ne change pas : le contrat (`IDemuxer`, `IMuxer`, fautes,
notes), les critères de fin des tickets, et la source de console, qui
n'existe dans aucune bibliothèque.

**Vérifié le 2026-12-11 : aucune des deux, pour aucun format** [mesuré,
décidé par l'auteur]. Poids minifié puis gzip (`esbuild --bundle --minify`,
`gzip -9`), seules les classes nécessaires importées :

| Bibliothèque      | Licence      | Usage mesuré                   | Poids | Budget de l'entrée |
| ----------------- | ------------ | ------------------------------ | ----- | ------------------ |
| Mediabunny 1.66.7 | MPL-2.0      | écriture MP4 (paquets encodés) | 35 Ko | 9 Ko               |
| Mediabunny 1.66.7 | MPL-2.0      | lecture MP4                    | 45 Ko | 9 Ko               |
| Mediabunny 1.66.7 | MPL-2.0      | lecture Matroska               | 43 Ko | 8 Ko               |
| Mediabunny 1.66.7 | MPL-2.0      | lecture MP3                    | 25 Ko | 6 Ko               |
| Mediabunny 1.66.7 | MPL-2.0      | lecture WAV                    | 25 Ko | 4 Ko               |
| Mediabunny 1.66.7 | MPL-2.0      | lecture Ogg                    | 24 Ko | 5 Ko               |
| mp4box.js 2.6.0   | BSD-3-Clause | `createFile`                   | 46 Ko | 9 Ko               |

- **4 à 6 fois chaque budget**, et pas par accident : Mediabunny embarque
  environ 24 Ko de socle (entrée, file, conversions) même pour un seul
  format ; la lib écrit son socle une fois, dans `@nodefony/media/format`, et
  chaque famille n'ajoute que sa partie.
- **Ce qui manque est ce qui fait la scène** : Mediabunny écrit FLAC
  (`dfLa`), PCM (`ipcm`), le MP4 fragmenté et `udta`, mais ni piste de
  métadonnées horodatées (`mett`) ni boîte `chnl` [code lu]. Les placements
  devraient alors passer par une piste de sous-titres détournée, qu'un lecteur
  ordinaire proposerait dans son menu et afficherait en JSON à l'écran ; une
  piste `mett` est ignorée [NV, à vérifier par lecteur], et de vrais
  sous-titres restent possibles sur leur propre piste.
- **Conséquence** : la lib écrit ses lecteurs et écrivains. La règle reste en
  vigueur pour une bibliothèque nouvelle ; Mediabunny et mp4box.js ne sont
  plus à revérifier ticket par ticket.

#### Le conteneur de l'enregistrement de scène

| Choix | Conteneur                                                          | Verdict                             |
| ----- | ------------------------------------------------------------------ | ----------------------------------- |
| **B** | **MP4 fragmenté, une piste par source + une piste de métadonnées** | **retenu**                          |
| A     | un FLAC (ou WAV) par piste + `scene.json`                          | **export** pour les logiciels audio |
| C     | Matroska / WebM multipiste                                         | pas maintenant                      |
| D     | BW64 avec ADM (`axml`, `chna`)                                     | pas maintenant ; export plus tard   |

**B, retenu :**

- **une piste audio par source, toujours en PCM brut 24 bits** (`ipcm`,
  ISO/IEC 23003-5, boîte `chnl`) [décidé par l'auteur le 2026-12-11, sur
  mesure] : une seule façon d'écrire, dans tous les navigateurs. Le serveur
  peut recompresser en FLAC plus tard sans toucher aux événements. La lecture
  de FLAC dans un MP4 (`fLaC`/`dfLa`) reste prise en charge : c'est le format
  des fichiers des autres.

  **Mesure du 2026-12-11** (Chrome 158, macOS, banc WebCodecs : signal
  entier connu de 600 trames à 48 kHz, comparé échantillon par
  échantillon) :

  | Essai                                            | Résultat                                             |
  | ------------------------------------------------ | ---------------------------------------------------- |
  | décoder du FLAC, 2, 6 et 8 canaux, 16 et 24 bits | **oui**, 0 écart, ordre des canaux conservé          |
  | encoder du FLAC, 44,1, 48 et 96 kHz              | **non** : `isConfigSupported` refuse                 |
  | décoder `pcm-s24` puis `AudioData.copyTo`        | **bloque le fil principal** (f32-planar comme natif) |
  | décoder `pcm-s16`                                | oui, 0 écart                                         |

  Conséquences : sans encodeur FLAC dans Chrome, le PCM était nécessaire de
  toute façon ; et le PCM se relit **sans WebCodecs**, par conversion des
  octets dans la lib (jamais `pcm-s24` par `AudioDecoder`). Safari : à
  mesurer, sans effet sur ce choix (seulement sur la lecture de FLAC).

  **Tout codec en option, prêt par configuration** [demandé par l'auteur le
  2026-12-11] : PCM par défaut, mais la capture de scène (#1229) prend
  n'importe quel codec que le navigateur sait encoder (`AudioEncoder`,
  vérifié par `isConfigSupported`) et que l'écrivain sait porter — par
  exemple Opus, environ dix fois moins de place que le PCM (0,5 Go par heure
  et par voix mono), avec perte. Changer de codec = une option, sans toucher
  à `format/` : l'écrivain ne connaît aucun codec préféré ; une **table de
  codecs** associe à chacun sa boîte d'échantillon et de configuration
  (`ipcm`/`pcmC`, `fLaC`/`dfLa`, `Opus`/`dOps`, `mp4a`/`esds`, `avc1`/`avcC`,
  `hvc1`/`hvcC`, `av01`/`av1C`, `vp09`/`vpcC`), le lecteur la partage, et
  rien d'autre ne nomme un codec. Ajouter un codec = une entrée et son test
  d'aller-retour ; un codec absent = `unsupported` à `addTrack`, jamais un
  fichier faux. Livré et prouvé par aller-retour avec #1227 ;

- [Décidé par l'auteur le 2026-12-21] **la démo 5.1 / 7.1 de l'application** enregistre ses
  trajectoires au geste dans cette forme (en-tête `IScene`, puis par fragment l'état complet et
  les événements), en JSON, sans pistes audio — avant la migration. La scène du core reprend
  cette forme, ou la versionne ;
- **une piste de métadonnées horodatées** (`mett`, `mime_format`
  `application/vnd.nodefony.scene+json`) : l'en-tête de scène (`IScene` sans
  ses événements) au début [emplacement exact : boîte de configuration de
  `mett` si l'édition en vigueur d'ISO/IEC 14496-12 la définit, NV ; sinon
  premier échantillon], puis **un échantillon par fragment** : l'**état
  complet** de chaque cible à l'entrée du fragment, puis ses événements. Un
  saut ne lit qu'un fragment ; un fragment perdu ne fausse pas les suivants ;
- **timescale = `sampleRate`** pour toutes les pistes : un événement tombe
  sur une trame exacte ;
- **écrit fragment par fragment** (1 s proposée, à mesurer) : une coupure ne
  perd que le dernier fragment ; mémoire bornée par un fragment ; `tfdt` et
  adresses relatives au `moof` : **aucune limite de 4 Gio** ;
- l'écrivain MP4 est **entièrement à écrire** (#1227) : rien n'existe à
  étendre (état de départ ci-dessus) ;
- relisible ailleurs : un lecteur ordinaire joue les pistes et ignore la
  piste `mett` [NV] — sans placement, ce qui est voulu.

**A, en export** : un FLAC ou un WAV par piste (format étendu, RF64 au-delà
de 4 Gio) et `scene.json` (le même `IScene`, événements compris), dans un
dossier ; ZIP non compressé en option. C'est ce qu'importe une station
audionumérique. Pas en enregistrement : plusieurs fichiers à tenir cohérents,
et un ZIP écrit au fil de l'eau perd son répertoire final à la coupure.

**C, Matroska, pas maintenant** : techniquement apte (multipiste, tailles
inconnues en direct, pas de limite de 4 Gio). Mais WebKit lit mal le WebM :
la prise de `MediaRecorder` y saute et claque, même réindexée [mesuré le
2026-12-06, iOS 27] ; aucun codec standard de métadonnées horodatées en JSON
(il faudrait détourner une piste de sous-titres) ; et le MP4 sert déjà les
prises de la console.

**D, ADM dans un BW64, pas maintenant** : c'est la norme des objets audio
(ITU-R BS.2076, BS.2088), et un export plus tard. Mais :

- un WAV ne se fragmente pas : `axml` ne s'écrit qu'à la fin, quand tous
  les mouvements sont connus, et une coupure perd **toutes** les positions ;
- l'XML ADM décrit chaque mouvement par un bloc : volumineux pour une scène
  où l'on déplace des voix à la souris ;
- un moteur de rendu ADM applique **sa** loi de panoramique, pas le
  glissement de la lib (D14) : le re-rendu ne serait plus celui du direct ;
- l'ADM compte l'azimut positif à gauche : une conversion de plus.

#### L'ordre des canaux, conteneur par conteneur

La lib **rend l'ordre lu et ne réordonne jamais** les octets ; elle fournit
une table par conteneur, chacune testée par une impulsion par canal.

| Conteneur ou codec               | 5.1                                                         | 7.1                                                 | Source                                              |
| -------------------------------- | ----------------------------------------------------------- | --------------------------------------------------- | --------------------------------------------------- |
| sortie de la lib (Chromium, D14) | `FL FR FC LFE SL SR`                                        | `FL FR FC LFE BL BR SL SR`                          | code lu, D14                                        |
| WAV étendu                       | ordre des bits du masque : `0x60F` latéraux, `0x3F` arrière | `0x63F` = `FL FR FC LFE BL BR SL SR`                | masque de canaux                                    |
| FLAC (natif, Ogg, MP4, Matroska) | `FL FR FC LFE BL BR`                                        | `FL FR FC LFE BL BR SL SR`                          | RFC 9639 ; masque explicite possible en commentaire |
| Opus famille 1, Vorbis           | `FL FC FR BL BR LFE`                                        | `FL FC FR SL SR BL BR LFE`                          | Vorbis I §4.3.9, RFC 7845 §5.1.1.2                  |
| AAC (configuration de canaux)    | `FC FL FR BL BR LFE` [NV]                                   | configuration 7 : `FC FLC FRC FL FR BL BR LFE` [NV] | ISO/IEC 14496-3 ; sortie de WebCodecs [NV]          |
| AC-3                             | `FL FC FR SL SR LFE` [NV]                                   | —                                                   | ordre du flux selon `acmod` [NV]                    |
| MP4 PCM (`ipcm`)                 | boîte `chnl`                                                | boîte `chnl`                                        | ISO/IEC 23003-5                                     |
| Matroska                         | aucun propre : celui du codec                               | idem                                                | RFC 9559                                            |
| MP3                              | 2 canaux au plus                                            | —                                                   | —                                                   |

Le 5.1 de la lib met ses surrounds à ±110° (ITU-R BS.775) : ils s'écrivent
en latéraux (`0x60F`) dans un WAV, à confirmer au banc, certains lecteurs
attendant `0x3F`.

#### Hors périmètre

- **Décoder ou encoder** un codec : WebCodecs, ffmpeg, GStreamer.
- **AIFF, CAF** : aucun usage du chantier ; ffmpeg les convertit en WAV côté
  serveur.
- **Écrire** les formats hérités (AVI, MPEG-PS, FLV), le MP4 progressif
  (`moov` en tête : `-movflags +faststart` côté serveur), MPEG-TS.
- **Le contenu chiffré** (CENC, AES des HLS, CSS des DVD) : `unsupported`.
- **La navigation DVD** (`.ifo`), les sous-titres en image (DVD, DVB) : listés,
  pas lus.
- **L'export ADM BWF**, l'ambisonie, MPEG-H 3D Audio, les objets d'E-AC-3 :
  un ticket chacun, plus tard.
- **La génération de manifestes** au-delà de ce que `hls.ts` fait déjà.

#### Tickets

| #     | Ticket                                                                  | Jalon  | Jours |
| ----- | ----------------------------------------------------------------------- | ------ | ----- |
| #1226 | Epic : lire et écrire les conteneurs audio et vidéo                     | 11.0.0 | somme |
| #1227 | MP4 audio et vidéo, fragmenté ou non ; socle commun ; source de console | 11.0.0 | 7     |
| #1228 | WAV multicanal, RF64, BWF, ADM                                          | 11.0.0 | 2     |
| #1229 | enregistrement de scène, re-rendu, exports                              | 11.0.0 | 5,5   |
| #1230 | WebM et Matroska, réparation des prises de `MediaRecorder`              | 12.0.0 | 4     |
| #1231 | Ogg : Opus, Vorbis, FLAC ; écriture Ogg Opus                            | 12.0.0 | 2     |
| #1232 | FLAC, MP3, AAC hors conteneur                                           | 12.0.0 | 2     |
| #1233 | MPEG-TS : audio, vidéo, tables, horloge                                 | 12.0.0 | 3     |
| #1234 | AVI et OpenDML, MPEG-PS, FLV (lecture)                                  | 12.0.0 | 3     |

**[NV] à lever avant ou pendant les tickets** : FLAC dans WebCodecs (encodage
et décodage, par navigateur) ; boîte de configuration de `mett` ; forme de la
description Vorbis pour WebCodecs ; AVC en Annex B sans description dans
chaque navigateur ; chaîne `hvc1` ; ordres AAC et AC-3 en sortie de décodeur ;
masque 5.1 attendu par les lecteurs ; `decodeAudioData` sur un RF64 ;
rééchantillonnage de la source de console.

**#1227 découpé, dans cet ordre [décidé par l'auteur le 2026-12-11]** — la
vidéo reste dans le contrat dès le départ, seul l'ordre de livraison change :

| Étape | Contenu                                                                      | Jours |
| ----- | ---------------------------------------------------------------------------- | ----- |
| 0     | FLAC dans WebCodecs, encodage et décodage, Chrome et Safari : FLAC ou `ipcm` | 0,1   |
| 1     | socle commun (`IByteSource`, `FormatError`, notes, banc) et lecture MP4      | 2     |
| 2     | écriture fMP4 audio : FLAC ou `ipcm`, `chnl`, piste `mett` des placements    | 1,5   |
| 3     | source de console `@nodefony/media/web/container`                            | 2     |
| 4     | vidéo : lecture et écriture                                                  | 1,5   |

#### #1227 : ce qui est livré [mesuré le 2026-12-11]

Étapes 0, 1, 2 et 4 faites ; l'étape 3 (source de console) livrée le
2026-12-12, plus bas.

- **Trois entrées, pas une** [décidé par l'auteur le 2026-12-11] : la lecture
  et l'écriture séparées, pour qu'un lecteur ne paie pas l'écrivain ; le
  socle à part, compté une fois. Mesuré (rolldown, minifié, gzip −9) :
  `format/core` 2,76 Ko (budget 3), `format/mp4/demux` 6,75 Ko de plus que
  le socle (9), `format/mp4/mux` 2,84 Ko de plus (5). `format` reste à
  6,97 Ko : le socle n'y est pas réexporté. D'un bloc, l'entrée MP4 pesait
  10,32 Ko hors socle, au-dessus des 9 Ko proposés.
- **Une seule `IByteSource`** : celle de l'assistant VOD (`server/tsVod.ts`,
  `read(from, to)`) est remplacée par celle du socle (`read(offset,
length)`), réexportée par `@nodefony/media/server` avec `fileByteSource` et
  `fileByteSink` (adaptateurs du `FileHandle` de Node, hors entrée
  isomorphe).
- **Preuves** : 233 tests (`clientMediaFormatCore`, `clientMediaMp4`,
  `clientMediaMp4Mux`, `clientMediaMp4Fuzz`) ; 33 fixtures ffmpeg relues
  paquet par paquet comme `ffprobe -show_packets -show_data_hash sha256` ;
  aller-retour lecture → écriture → `ffprobe` identique sur 19 fixtures
  (PCM 16/24/32f, 96 kHz, 5.1, 7.1, FLAC, Opus 2 et 6 canaux avec amorçage,
  AAC, AVC, HEVC, AV1, VP9) ; troncatures, 10 000 mutations, source
  virtuelle de 5 Gio ; chaque `throw` du socle et du MP4 neutralisé un par
  un fait tomber un test (50 sur 50).
- **Perf** (Node 26, Mac) : écriture 371 Mio/s (cible nulle), 412 Mio/s
  (fichier), surcoût du conteneur 0,028 % ; `open` d'un MP4 progressif de
  2 h (517 501 échantillons, `moov` en fin) en 2 à 3 ms et 3 lectures ;
  saut + premier échantillon en 0,7 ms (fragmenté, `mfra`) et 15 ms
  (progressif 2 h). Lecture zéro copie (vues sur la fenêtre) ; l'écriture
  fait une copie par fragment, voulue : un fragment part entier ou pas du
  tout.
- **Écarts au contrat, assumés** : un tampon plein (`maxChunkBytes`,
  16 Mio) ferme le fragment même hors image clé ; un fragment ≥ 2 Gio est
  refusé (`limit`) ; `language` est rendu tel que le fichier le dit
  (ISO 639-2 d'un `mdhd`, comme `trackLabel`), sans conversion en BCP 47 ;
  `rotation` est comptée dans le sens horaire ; la durée d'un fMP4 sans
  `mehd` est estimée (`duration-estimated`) ; `paddingFrames` ne se dit pas
  en fragmenté ; non lus : `sdtp`, `sgpd roll`, `urim` (aucun champ au
  contrat) ; non écrits : AC-3, E-AC-3, MP3, MPEG-4 partie 2, PCM
  gros-boutiste (`unsupported` à `addTrack`).
- **[NV] levés** : un lecteur ordinaire (ffmpeg) joue l'audio et ignore la
  piste `mett` ; `sbgp`/`sgpd` dans le `traf` acceptés ; FLAC et `ipcm` +
  `chnl` en 5.1/7.1 relus dans le bon ordre par ffmpeg ; chaînes de codec et
  descriptions (`avc1`, `avc3`, `hvc1`, `hev1`, `av01`, `vp09`, `mp4a`,
  `mp3`, `opus`, `flac`) : chaque piste des fixtures se décode par WebCodecs
  dans Chrome 158 (macOS) à partir de ce que rend le lecteur.
- **[NV] restants** : sémantique de `txtC` (la boîte existe : `TextConfigBox`,
  `FullBox('txtC', 0, 0)`, facultative dans `mett`, `stxt`, `sbtt` —
  syntaxe MPEG, `14496-12/boxes.json` ; non écrite) ; ordres AAC et AC-3 en sortie de décodeur
  (`channelOrder` rendu `null`) ; AVC en Annex B sans description (refusé à
  l'écriture) ; Safari et l'iPhone.
- **Revue de conformité** [2026-12-11] : chaque boîte écrite est vérifiée
  par la syntaxe publiée par MPEG (`tests/fixtures/isoSyntax.ts`,
  `clientMediaMp4Syntax.test.ts`), les règles des specs de codec une par une
  avec leur section ; la lecture, par les fichiers de conformité MPEG
  (`tests/fixtures/mpegConformance.ts`, commit épinglé, md5 ;
  `clientMediaMp4Conformance.test.ts`, sauté sans eux). Corrigé à
  l'écriture : `srat` en tête des boîtes d'une `AudioSampleEntryV1` ; FLAC
  au-delà de 65 535 Hz en entrée de version 0 (FLAC dans ISO BMFF §3.3.1) ;
  Opus à 48 000 Hz, `channelcount` M + N, `elst` toujours, marque `iso2`
  (§4.3.1, §4.4, §4.1) ; AV1 : marque `av01`, `colr` exigée sans en-tête de
  séquence (§2.1, §2.3.4) ; VP9 : `vpcC` porte les champs facultatifs de la
  chaîne, et la chaîne relue les dit (forme longue) ; plus de `mp41`. À la
  lecture : `dref` externe refusé (`unsupported`) ; `chnl` de version 1 non
  lu ; dts des fragments sans `tfdt` à la suite du `moov` ; `trun` en ordre
  de décodage quel que soit le rangement du `mdat` ; saut dans les fragments
  d'un fichier mixte ; `sidx` hiérarchique écarté au profit de `mfra`.
- **Pour un second format** : tout `format/core` se reprend tel quel (contrat,
  `FormatError`, `ByteWindow`, lectures bornées gros- et petit-boutistes,
  varint EBML, chaînes de codec, ordres de canaux, `ChunkedMuxer` — prouvé
  par un format d'essai de 15 lignes), comme le banc
  (`tests/fixtures/formatFuzz.ts` : `{ name, open, fixtures }`). Un WAV ou
  un FLAC natif implémenteront `IMuxer` directement (pas de morceaux
  multipistes) ; MPEG-TS et PS sans index sauteront par dichotomie, non
  exacte, à signaler par une note.
- **Ajouter un codec au MP4** : une entrée dans `AUDIO_CODECS` ou
  `VIDEO_CODECS` (`format/mp4/codecs.ts` : types d'entrée, `read` de la boîte
  de configuration, `write` qui rend l'entrée ou `null`), la chaîne WebCodecs
  dans `format/core/codecs.ts` si elle se déduit de la configuration, une
  fixture ffmpeg, et son nom dans `ROUND_TRIPS` (`clientMediaMp4Mux.test.ts`).
  Rien d'autre ne nomme un codec.

#### #1227, étape 3 : la source de console [mesuré le 2026-12-12]

`@nodefony/media/web/container` : `openContainerSource(source, { context })`
rend, pour chaque piste audio d'un MP4, un `AudioNode` que l'application
branche par `addStrip(id, { node, kind, label, layout })` ; le moteur de la
console ne change pas. Entrée navigateur seule (WebCodecs, `AudioWorklet`).
Banc : Chrome 158 sans tête (macOS), Node 26 pour le processeur seul.

- **Poids** (rolldown, minifié, gzip −9) : 4,42 Ko au-dessus de
  `format/mp4/demux` (budget 5). L'écrivain MP4 n'est pas tiré.
- **Un compteur commun** [conçu, mesuré] : UN `AudioWorklet` à N sorties,
  une par piste, lit les pistes sur le compteur de trames du contexte, dans
  le même `process` (Web Audio API §1.32). Une impulsion simultanée sur 4
  pistes FLAC, PCM, Opus, AAC (6 canaux en tout) sort à la trame 48 000 sur
  les 6 ; à 48, 44,1, 96 et 22,05 kHz, même trame, dans un contexte à 48 kHz
  comme à 44,1 kHz : **0 trame d'écart**.
- **Par blocs** : `AudioDecoder` (W3C WebCodecs §3) sur le fil principal,
  2 s d'avance par piste (`aheadS`) ; chaque bloc transféré au processeur
  par `postMessage` ; pas de `SharedArrayBuffer`. L'anneau d'une piste tient
  `aheadS` + 1 s. **2 h virtuelles** (2 pistes PCM stéréo, 2,6 Gio, source
  qui fabrique ses octets) : ouvert en 115 ms ; 36 s jouées en 3 endroits,
  19,9 Mio lus en tout, 1,3 Mio lus d'avance au plus, 2,00 à 2,02 s
  décodées d'avance ; tas JS stable pendant 30 s de lecture (4,8 à 6,6 Mio,
  après ramasse-miettes).
- **Le temps de la présentation** : l'amorçage du fichier (`elst`,
  ISO/IEC 14496-12 §8.6.6 ; `iTunSMPB`) est retiré, la fin coupée
  (remplissage, durée de piste). Mesuré dans Chrome 158 : le décodeur Opus
  retire lui-même le pré-saut d'`OpusHead` (RFC 7845 §4.2) du premier
  paquet après CHAQUE `configure` (648 trames au lieu de 960 pour 312) ; le
  décodeur AAC ne retire pas l'amorçage (1 024, à retirer d'après `elst`).
  Règle retenue, sans nommer de codec : la trame du premier bloc rendu après
  une configuration = trame du paquet + (durée du paquet − trames rendues).
  Limite : un pré-saut plus long qu'un paquet [NV].
- **Saut exact** : décodage depuis le point d'accès (de la piste de
  référence du lecteur MP4) 0,2 s plus tôt (RFC 7845 §4.6 : 80 ms au moins
  pour Opus), décodeurs neufs, trames antérieures jetées. Une impulsion à la
  trame 72 017, saut à 1,234567 s : exacte à la trame en FLAC, PCM, Opus,
  AAC, et en FLAC à 44,1 kHz rééchantillonné.
- **Continuité (D5)** : 2 s de sinus à 1 kHz après le départ, comparées au
  décodage de ffmpeg trame pour trame : FLAC et AAC identiques, Opus
  7,5·10⁻⁹, PCM 6,8·10⁻⁷ (Chrome divise un échantillon positif par 32 767,
  ffmpeg par 32 768) ; dérivée seconde × 0,996 à × 1,039 celle du sinus
  (critère × 1,44). Lecture, pause, reprise, saut en cours de lecture :
  × 1,00 dans Chrome, × 1,03 au banc Node (gain mené comme
  `setTargetAtTime`, τ = 10 ms ; « à zéro » à 8 τ). Données en retard : le
  fondu part avant le manque, le compteur s'arrête (`waiting`), la reprise
  repart de la même trame.
- **Rééchantillonnage** [NV levé] : dans le processeur, sinc fenêtré par
  Kaiser (β = 9), ±32 zéros de la fréquence la plus basse, polyphasé sur le
  rapport exact compté en entiers (1 024 phases au plus), chaque phase
  ramenée à un gain continu de 1 ; coupure à la Nyquist la plus basse
  (Smith et Gossett, ICASSP 1984 ; formules de Kaiser, Oppenheim et Schafer
  §7.6 — [NV : citées de mémoire]). Mesuré (sinus à −1 dBFS, FFT cohérente
  de 65 536 points, THD+N dans 20 Hz – 20 kHz, la bande d'AES17) :
  44,1 → 48 kHz −110,2 dB à 1 kHz, −105,3 dB à 10 kHz ; 48 → 44,1 kHz
  −109,1 dB ; 96 → 48 kHz −151,9 dB ; 22,05 → 48 kHz −118,4 dB ; gain à
  0,0001 dB ; −0,1 dB au plus jusqu'à 19 kHz. **Compromis assumé** : la
  transition est centrée sur la Nyquist la plus basse (20,1 – 24,0 kHz pour
  44,1 kHz) ; une raie à 21 kHz montée à 48 kHz laisse une image à
  23,1 kHz à −22,8 dB — au-dessus de 20 kHz, rien en bande (−113 dB).
- **Coût** (Node 26, Mac, charge 5 à 7) : copie à la même fréquence
  39 ns par trame et par canal, 44,1 → 48 kHz 210 ns, 96 → 48 kHz 359 ns.
  Dans Chrome, 4 pistes stéréo, 20 s hors temps réel : 0,9 % d'un cœur à la
  même fréquence, 8,1 % rééchantillonnées de 44,1 kHz. Sur Pi 3 : [NV].
- **Démarrage** : ouverture et première fenêtre décodée en 40 à 94 ms
  (4 pistes) ; `play()` → premier bloc rendu, en temps réel : 4 à 34 ms,
  plus la latence de sortie du contexte. Une prise REC MP4 réelle (AAC
  stéréo, vidéo, sous-titres ; fragmentée) s'ouvre en 22 ms et joue sa
  piste audio.
- **L'ordre des canaux — écart au contrat** [mesuré] : le contrat disait
  « 5.1 et 7.1 réordonnés par la table du conteneur ». Mesuré, salve par
  canal, en 5.1 et 7.1 : FLAC et PCM sortent du décodeur dans l'ordre du
  conteneur, réordonné par sa table (RFC 9639 §9.1.3 ; `chnl`,
  ISO/IEC 23003-5) ; **Opus sort déjà dans l'ordre de Chromium** (le
  décodeur de Chrome quitte l'ordre Vorbis du fichier : la table le
  brouillerait), **AAC aussi** (ordre `null` au lecteur MP4, dit par la
  mesure). `order` vaut `chromium` pour ces cas, `unknown` pour tout autre
  (rendu tel quel, jamais deviné). L'ordre AAC en sortie de décodeur est
  levé pour Chrome 158 seulement.
- **Preuves** : 31 tests Node (`clientMediaContainer.test.ts` : le
  processeur sur un faux contexte, le rééchantillonneur mesuré, la table des
  ordres) ; 21 au banc Chrome (`clientMediaContainerChrome.test.ts`,
  fixtures ffmpeg, sauté sans Chrome ni ffmpeg).
- **[NV] restants** : Safari, Firefox, l'iPhone ; un ordre hors 1, 2, 6 et
  8 canaux ; `ISample.discard` (aucun lecteur ne le pose encore : non
  appliqué) ; le coût sur Pi 3 ; l'image du fichier (plus tard, le master
  image se calera sur `timeAt`). Les nœuds doivent mener à la destination :
  le processeur n'est tiré que par elle.

#### L'image d'un fichier, sur l'horloge de son son [mesuré le 2026-12-17]

`openContainerSource(source, { context, video: true })` lit aussi la
première piste vidéo que WebCodecs décode, par le MÊME lecteur que le son
(une boucle, un `samples()`), et la rend en `video.image`, une source du
mélangeur (D16). Choix et raisons :

- **L'horloge du son, pas un `<video>`** : chaque image part à l'instant
  de `performance` où le graphe calcule son son, `timeAt(graphTimeAt(ctx,
now))` — la définition dont la prise REC date ses images et que le pont
  du son du direct emploie. Une seule lecture du fichier, une seule
  horloge : l'image ne peut pas dériver. Un `<video>` à côté aurait été une
  seconde lecture et une seconde horloge à recaler.
- **Le coût borné** : `VideoDecoder` (W3C WebCodecs §4, matériel quand le
  navigateur le peut) ; au plus 4 images décodées d'avance (`videoFrames`),
  dans un anneau fixe ; on ne donne à décoder que tant que `images +
decodeQueueSize < 4` (l'évènement `dequeue` relance). Un minuteur réarmé
  à l'échéance de l'image suivante (≤ 100 ms ; 250 ms à l'arrêt) : pas de
  boucle de rendu. Une image non voulue n'est pas poussée ; la vignette
  d'une tête de tranche est dessinée au plus 4 fois par s.
- **Le saut exact** : décodage depuis l'image clé, les images d'avant le
  point fermées sans être montrées ; à l'arrêt, l'image n'est donnée que
  lorsque la suivante est là (ou que plus rien ne vient).
- **Le début de présentation** : la liste de montage de la vidéo (les
  images de retard d'un encodage à images B) est rendue par le lecteur MP4
  en `IVideoTrack.startTicks`, appliquée ici, réécrite par l'écrivain MP4.
- **Zéro coût sans image** : le code est chargé à la demande ; le budget de
  l'entrée (5 Ko) ne bouge pas, une source son seul ne lit pas un octet
  d'image.
- **Mesures** : banc Chrome (H.264 320 × 180 à 25 i/s, images B, AAC),
  1,5 s de lecture : 37 à 38 images, écart son rendu − image poussée de
  −2,7 à +10,7 ms (médiane 0), saut à l'arrêt à 2,52 s : UNE image
  poussée, l'exacte. Node (faux décodeur) : images vivantes bornées, toutes
  fermées (fin, saut, erreur), aucune image poussée non voulue.
- **[NV] restants** : Safari, Firefox ; la rotation (`rotation`) ; une
  piste à trames (`interlaced: "fields"`, rendue telle que décodée) ; un
  fichier sans piste son ; le coût sur Pi 3.

#### L'onde des pistes d'un fichier [mesuré le 2026-12-17]

`@nodefony/media/web/container/waveform` : `computeWaveform(blob)` rend,
par piste audio, trois rangées de crêtes (graves < 250 Hz, médiums, aigus

> 2,5 kHz), 0 … 255 — l'onde des têtes de tranche de la maquette validée
> (`tranche-fichier.html`). Choix et raisons :

- **Une fois, hors du fil de la page** : un Worker (le fichier passe en
  `Blob`, sans copie d'octets ; les ondes reviennent transférées), sinon
  sur place. UNE lecture du fichier pour toutes les pistes ; `AudioDecoder`
  avec au plus 16 morceaux en attente.
- **Jamais au détriment du direct** : le travail par tranches de 8 ms,
  suivies d'un repos à proportion de `share` (0,5 d'un cœur par défaut) ;
  sur un Pi 3 qui joue sa console, le calcul attend son tour.
- **Le moins cher qui se lise** : la moyenne des canaux et deux passe-bas à
  un pôle par échantillon, aucune allocation par bloc (les plans réutilisés).
  Pentes de 6 dB/oct : un 60 Hz laisse un quart de son amplitude aux
  médiums, un 8 kHz un tiers — la couleur juste domine, ce que demande un
  repérage d'un coup d'œil (voix, battement, silence).
- **Mesures** : Chrome, Mac (charge moyenne ≈ 2,5) : une minute stéréo AAC,
  400 colonnes, 174 à 225 ms à 100 % d'un cœur (≈ 300 × le temps réel),
  417 à 446 ms à 50 %. Dans l'application (Vite), par le Worker : 30 s, deux
  pistes, ≈ 330 ms, résultat identique au calcul sur place, le fil de la
  page jamais retenu plus de 2 ms. Entrée : 0,12 Ko.
- **[NV] restants** : Safari, Firefox ; le coût sur Pi 3.

#### Les sous-titres : une piste texte [décidé par l'auteur le 2026-12-11 ; à ajuster au développement]

**Le besoin** : un enregistrement de la console porte vidéo, son et
sous-titres dans UN fichier MP4, relu par `<nodefony-player>` (ADR du
lecteur, D7). **La règle** : chaque point cite sa norme ; ce qui ne repose
que sur un texte non lu est marqué [NV].

**Quel format écrire : `tx3g`, lire aussi `wvtt`.**

| Format                      | Norme                                                                                                                                                                 | Lisible par                                           | Retenu                     |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------- |
| `tx3g` (3GPP Timed Text)    | 3GPP TS 26.245 V19.0.0 (2025-10), gratuite à lire, non copiable (« No part may be reproduced »)                                                                       | ffmpeg (`mov_text`), QuickTime, Safari, VLC           | **écrit et lu**            |
| `wvtt` (WebVTT dans un MP4) | ISO/IEC 14496-30 (payante) ; syntaxe de `wvtt`, `vttC`, `vlab` dans `references/mpeg/14496-30/` ; `vttc`, `payl`, `sttg`, `iden`, `vtte`, `vtta` absents du JSON [NV] | GPAC ; **ni ffmpeg ni ffprobe** (`16_vtt.mp4` refusé) | **lu seulement**           |
| `stpp` (TTML), `stxt`       | 14496-30, 14496-12                                                                                                                                                    | —                                                     | ignorés, comme aujourd'hui |

Écrire `wvtt` ferait un fichier que ffmpeg ne relit pas, sur une structure
d'échantillon [NV] ; `tx3g` se vérifie de bout en bout (ffprobe, fichiers de
conformité `09_text`, `22_tx3g`) et sa norme se lit gratuitement.

**Ce que la norme 3GPP fixe, et que l'écrivain suit** (TS 26.245 V19.0.0) :

- gestionnaire `hdlr` = **`sbtl` par défaut** [décidé par l'auteur le
  2026-12-11, sur essai] — un écart ASSUMÉ à TS 26.245 §5.13 (`text`). Essai
  du 2026-12-11 : deux MP4 identiques sauf l'étiquette (`mov_text` de ffmpeg
  9.0.1, `hdlr` réécrit), ouverts dans QuickTime Player (macOS) : **seul
  `sbtl` est proposé en sous-titres** ; `text` n'apparaît pas. ffmpeg écrit
  `sbtl` dans tous ses modes MP4 et 3GP (aucune option ne le change ; seul
  `-f mov` écrit `text`, avec l'en-tête QuickTime `gmhd`). `sbtl` est le type
  « sous-titres » du format QuickTime d'Apple [NV : spec QuickTime, gratuite,
  à lire pour citer la section]. Un réglage d'écriture rend `text` pour qui
  veut la norme 3GPP stricte (fichiers de conformité MPEG : `text`). La
  lecture accepte les deux, sans note (deux usages établis) ; Safari et
  l'iPhone restent à essayer ;
- en-tête de média **`nmhd`** vide (§5.14) ;
- `TextSampleEntry('tx3g')` (§5.16) : `displayFlags` 0, justification
  horizontale centrée (1) et verticale en bas (−1), fond transparent
  (alpha 0), boîte de texte par défaut = la région, style par défaut
  (`startChar` = `endChar` = 0, §5.15), et la table des polices **`ftab`
  obligatoire** (« A font table shall follow ») avec une police,
  `Sans-Serif` (nom spécial, §5.4) ;
- échantillon (§5.17) : longueur sur 16 bits puis le texte, **UTF-8** (§5.1),
  sans zéro final ; **au plus 2 048 octets** (« Authors should limit… ») :
  au-delà, refus codé `limit` ; aucune boîte de style écrite ;
  à la lecture, les boîtes de modification (`styl`, `hlit`, `krok`…) sont
  sautées (« Any unrecognised box… should be skipped ») et un texte UTF-16
  (marque d'ordre `\uFEFF`) est décodé ;
- **un moment sans texte = un échantillon de longueur 0** : la syntaxe le
  permet (§5.17) et les fichiers de conformité MPEG le font ; la norme ne
  l'impose pas — les échantillons d'une piste se suivant sans trou
  (14496-12, `stts` et `trun`), l'écrivain comble chaque intervalle ;
- langue : `mdhd`, ISO 639-2/T (§5.9 ; `und` permis) ;
- région : `tkhd` `width`/`height` = ceux de la vidéo, `tx` = `ty` = 0,
  `layer` −1 (devant la vidéo : « More negative layer values are towards the
  viewer », §5.7).

**Le modèle** (`format/core/types.ts`) : un 4ᵉ genre de piste,
`ITextTrack` (`kind: "text"`, `codec: "tx3g" | "wvtt"`, `language`,
`role`), et une phrase horodatée `ITextCue` (`startTicks`, `endTicks` en ticks de la
piste, `text`, `settings?` : les réglages WebVTT bruts d'un `sttg`, W3C
WebVTT §4.4, gardés tels quels). La lib DONNE et PREND des phrases :
`readTextSample(track, sample)` → `ITextCue | null` (`null` : un moment sans
texte) ; côté écriture, une fonction qui change une liste de phrases en
échantillons, trous comblés. Phrases qui se chevauchent : refus codé
`order` (une piste `tx3g` montre un échantillon à la fois).

**Le rôle** (sous-titres ou sous-titres pour sourds) : 14496-12 a la boîte
`kind` (`udta`, `schemeURI` + `value`, syntaxe dans `references/mpeg/`). Lue
et rendue brute ; écrite avec le schéma de rôles DASH
(`urn:mpeg:dash:role:2011`, `subtitle` / `caption`) — **[NV] : valeurs à
vérifier dans les recommandations DASH-IF (gratuites) avant de coder**,
sinon le rôle n'est pas écrit.

**Hors périmètre** : styles, couleurs, karaoké, défilement (`styl`, `hlit`,
`krok`, `dlay`…) à l'écriture ; TTML (`stpp`) ; sous-titres en image ;
réglages WebVTT appliqués à l'écran (étape suivante du lecteur).

**Preuves prévues** : la syntaxe `tx3g` vérifiée champ par champ contre
TS 26.245 (§ citée dans chaque test) ; `09_text`, `22_tx3g` lus, phrases et
temps égaux à `ffmpeg -c:s webvtt` ; `16_vtt` lu ([NV] : seule source) ;
aller-retour écriture → ffprobe → WebVTT, temps à l'échantillon près (le
décalage de +80 ms vu avec ffmpeg le 2026-12-11 ne doit pas exister ici) ;
mutations et troncatures du banc commun ; budgets inchangés (`demux` ≤ 9 Ko,
`mux` ≤ 5 Ko au-dessus du socle).

#### Les sous-titres : ce qui est livré [mesuré le 2026-12-11]

`format/mp4/text.ts` (lecture et écriture des phrases), `entry.ts` (entrée
`tx3g`, région), `demux.ts` (piste texte, boîte `kind`), `mux.ts`
(`textHandler`, `tkhd`, `nmhd`, `udta`/`kind`). Exports :
`ITextTrack`, `ITextCue`, `ITrackRole` (`format/core`) ; `readTextSample`
(`…/mp4/demux`) ; `textSamples`, `IMp4MuxerOptions.textHandler`
(`…/mp4/mux`).

| Point                                                                     | Source                                                                                                     | Preuve (test)                                                                                        |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `hdlr` `sbtl` par défaut, `text` en réglage ; lus tous deux et `subt`     | QuickTime File Format, « Subtitle media » (« a media type of 'sbtl' ») ; TS 26.245 §5.13                   | `clientMediaMp4Text` (les deux étiquettes, relues) ; `isoSyntax` (`EXTRA_HANDLERS`)                  |
| `nmhd`                                                                    | TS 26.245 §5.14                                                                                            | `clientMediaMp4Text`                                                                                 |
| entrée `tx3g` champ par champ, `ftab` en tête, police par défaut présente | TS 26.245 §5.15, §5.16, §5.4                                                                               | `clientMediaMp4Text` (octets) ; `auditIso` étendu (`tx3gEntry`), qui mord sur deux entrées fautives  |
| échantillon : longueur 16 bits + UTF-8, ≤ 2048 octets (`limit`)           | TS 26.245 §5.17, §5.1                                                                                      | `clientMediaMp4Text`                                                                                 |
| lecture : UTF-16 marqué `FE FF`, boîtes de modification sautées           | TS 26.245 §5.1, §5.2, §5.17                                                                                | `clientMediaMp4Text` ; `22_tx3g` (é ï ö Ä)                                                           |
| trous comblés par des échantillons vides ; chevauchement → `order`        | 14496-12 (`stts`, `trun` sans trou) ; TS 26.245 §5.17                                                      | `clientMediaMp4Text` ; aller-retour ffprobe (dts, durées, tailles égaux)                             |
| langue ISO 639-2/T dans `mdhd`                                            | TS 26.245 §5.9                                                                                             | `clientMediaMp4Text` ; fixtures `mov_text` (`fra`)                                                   |
| `tkhd` : calque −1, région en bas                                         | TS 26.245 §5.7 ; QuickTime, « Subtitle track header size and placement »                                   | `clientMediaMp4Text` (calque, matrice, largeur, hauteur)                                             |
| rôle DASH `subtitle` / `caption` écrit en `udta`/`kind`                   | DASH-IF IOP Part 9 V5.0.0 (2022-01), §5.1.1 « Text tracks » ; boîte `kind` : 14496-12 (`references/mpeg/`) | `clientMediaMp4Text` (octets) ; `16_vtt` (rôle lu brut)                                              |
| `wvtt` lu : une phrase par `vttc` (`payl`, `sttg`)                        | 14496-30 (`wvtt` dans `references/mpeg/`) ; `vttc`… [NV]                                                   | `16_vtt` : deux phrases, texte et réglages                                                           |
| fichiers réels                                                            | conformité MPEG `09_text`, `22_tx3g` ; ffmpeg `mov_text` (progressif, fragmenté)                           | phrases égales à `ffmpeg -f webvtt` ; fuzz (mutations, troncatures) sur les deux fixtures `mov_text` |

- **Aller-retour exact** : un MP4 écrit par la lib, relu par
  `ffmpeg -f webvtt`, rend les phrases au milliseconde près, en `sbtl` comme
  en `text` — pas de décalage (celui de +80 ms vient du multiplexeur de
  ffmpeg, vu sur sa fixture fragmentée).
- **Poids** (rolldown, gzip −9) : `format/core` 2 873 o (inchangé) ;
  `…/mp4/demux` 10 732 o, soit +7,67 Kio au-dessus du socle (+441 o pour les
  sous-titres ; budget 9) ; `…/mp4/mux` 6 515 o, +3,56 Kio (+491 o ;
  budget 5).
- **[NV] levés** : le type `sbtl` (QuickTime File Format, « Subtitle media »,
  lu le 2026-12-11) ; les valeurs de rôle (`subtitle` par défaut, `caption`,
  DASH-IF IOP Part 9 §5.1.1 — le texte les fixe pour l'élément `Role` d'un
  MPD).
- **[NV] restants** : les boîtes `vttc`, `payl`, `sttg`, `iden`, `vtte`,
  `vtta` (14496-30 payante : lues sur `16_vtt` seul) ; le schéma DASH dans
  la boîte `kind` d'un fichier (14496-12 donne la boîte, pas le
  vocabulaire) ; Safari et l'iPhone (affichage de `sbtl`, doublon possible
  avec la piste posée par le lecteur).
- **Écarts au texte décidé ci-dessus** :
  - `readTextSample` rend `ITextCue[]` et non `ITextCue | null` : un
    échantillon `wvtt` peut porter plusieurs `vttc` ; `[]` est le moment
    sans texte ;
  - région : non pas « `tkhd` = taille de la vidéo, `tx` = `ty` = 0 », mais
    la région d'Apple pour `sbtl` sans placement vertical : largeur de la
    vidéo, 15 % de sa hauteur, translation à 85 % (QuickTime, « Subtitle
    track header size and placement ») — une région permise par §5.7, et
    qui ne laisse pas la boîte par défaut (en haut) poser le texte en haut
    de l'image. Corps du texte : 5 % de la hauteur vidéo (W3C WebVTT §7.4,
    « 5vh »), 12 au moins (§5.4) ;
  - ffprobe marque « clé » tout paquet de sous-titres et donne au dernier
    échantillon vide la durée du film : les comparaisons des fixtures
    `mov_text` suivent les drapeaux du `trun` et la durée 0 écrite
    (`clientMediaMp4.test.ts`, exception commentée).

#### Enregistrer en MP4 depuis la console : `@nodefony/media/web/capture` [décidé par l'auteur le 2026-12-11]

**Le besoin** : un bouton « REC MP4 » de la console qui écrit, dans UN
fichier relu par `<nodefony-player>` (ADR du lecteur, D7), l'image d'une
`<video>` (une chaîne), le son du master après fader et des sous-titres
tapés pendant la prise. Mac d'abord ; jamais réglé sur le Pi.

**Les quatre choix** (recommandés, validés le 2026-12-11) :

1. **Son en AAC** (`mp4a.40.2`), **Opus** si `AudioEncoder.isConfigSupported`
   refuse : un fichier à RELIRE dans `<video>`, QuickTime, Safari, l'iPhone
   exige un son compressé ; le PCM 24 bits reste celui de la scène (#1229).
2. **Fichier sur le disque du poste** : `showSaveFilePicker` → un
   `FileSystemWritableFileStream` en `IByteSink` (avec `writeAt` : `seek`
   puis `write`, durée réécrite à la fin) ; sans cette API (Firefox, Safari),
   repli en mémoire puis téléchargement, borné. Vers le serveur : étape
   suivante (`#enregistrements`).
3. **Sous-titres tapés pendant la prise** : une phrase validée commence à cet
   instant et dure jusqu'à la suivante, 4 s au plus ; `textSamples` comble
   les trous. Import d'un `.vtt` : plus tard.
4. **Une entrée de la lib, `@nodefony/media/web/capture`** (navigateur seul,
   WebCodecs), base `@nodefony/media/format/mp4/mux` : seule une page qui
   enregistre la paie ; l'enregistreur de scène (#1229) la reprendra.
   L'application ne fait que l'interface.

**Écarté** : `MediaRecorder` en `video/mp4` (Chrome sait l'écrire) — pas de
piste de sous-titres, une structure choisie par le navigateur, rien de
réutilisable pour la scène.

**Le risque principal : la synchronisation.** Image (`requestVideoFrameCallback`
→ `VideoFrame` → `VideoEncoder` H.264, image clé chaque seconde) et son (bus
→ `AudioData` → `AudioEncoder`) horodatés sur UNE horloge, celle du
contexte audio. Preuve au banc Chrome : une source à flash et bip
simultanés, enregistrée, écart mesuré par ffprobe < 1 image (40 ms).

#### Enregistrer en MP4 : ce qui est livré [mesuré le 2026-12-11]

Entrée `@nodefony/media/web/capture` (`web/capture/` : `capture.ts`,
`capture.worklet.ts`, `sinks.ts`) ; dans l'application, `ConsoleRecMp4.svelte`
(bouton « REC MP4 » de la baie des sorties, à côté du REC WebM). API et
détail : `skill/references/api.md`, « `@nodefony/media/web/capture` ».

| Point                                                                                                                    | Source                                                                                                                                       | Preuve                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| son pris par un `AudioWorklet`, daté par `currentFrame`                                                                  | Web Audio API 1.1 §1.32.3.1 [NV : texte non relu, table des matières seule]                                                                  | `clientMediaCapture` (trames retirées avant le départ et après l'arrêt) ; banc Chrome                                                                                                                                                                           |
| image datée par la trame calculée : `getOutputTimestamp` + latences                                                      | Web Audio §1.2.8 (`contextTime`, `performanceTime`) ; WICG video-rvfc §2.2                                                                   | banc Chrome : écart flash ↔ bip −3 à −8 ms (source : 0 ms)                                                                                                                                                                                                      |
| AAC-LC `mp4a.40.2`, Opus en repli ; amorçage AAC 2 112 trames en `elst`                                                  | registres AAC (§3, §5) et Opus (§3) de WebCodecs ; 2 112 mesuré (Chrome 158, macOS) [NV ailleurs]                                            | `clientMediaCapture` (repli, `elst`) ; sonde hors suite : un clic encodé à 500 ms ressort à 544 ms (AAC) et 500 ms (Opus) ; avec l'`elst`, le banc de synchro                                                                                                   |
| H.264 `avc`, image clé chaque seconde, taille de départ, mise au cadre                                                   | registre AVC §5.2 ; WebCodecs §7.13 (`keyFrame`), §9.4.2 (`VideoFrame` d'une `<video>`) ; niveaux [NV : H.264 table A-1]                     | `clientMediaCapture` ; banc Chrome (640 × 360 gardé, bandes noires mesurées)                                                                                                                                                                                    |
| ni trou ni recul (changement de chaîne, `setVideo`), image arrêtée au retrait                                            | 14496-12 (`trun` sans trou)                                                                                                                  | banc Chrome : chaque image finit où commence la suivante ; image jusqu'au retrait, son jusqu'à l'arrêt                                                                                                                                                          |
| phrases : jusqu'à la suivante, 4 s au plus ; trous comblés ; `sbtl`                                                      | D15 « Les sous-titres »                                                                                                                      | `clientMediaCapture` ; banc Chrome (ffmpeg `webvtt`, `Mp4Demuxer`, `<nodefony-player>`)                                                                                                                                                                         |
| `fileSystemSink` : `createWritable`, `writeAt` = `seek` + `write`                                                        | WHATWG File System §2.3.2, §2.5.1, §2.5.2 ; `showSaveFilePicker` : WICG File System Access §3.4                                              | `clientMediaCapture` (faux flux) ; essai à la main sur le Mac                                                                                                                                                                                                   |
| syntaxe du fichier                                                                                                       | `isoSyntax` (14496-12, TS 26.245)                                                                                                            | `auditIso` vide sur le fichier du banc Chrome                                                                                                                                                                                                                   |
| la sortie seule (D16) : `<video>`, canvas / `OffscreenCanvas`                                                            | WebCodecs §9.4.2 ; WICG video-rvfc §2.2                                                                                                      | `clientMediaCapture` ; banc Chrome : `<canvas>`, `OffscreenCanvas`                                                                                                                                                                                              |
| source non « origin-clean » : `CaptureError` `origin`                                                                    | WebCodecs §9.4.2 (`SecurityError`)                                                                                                           | `clientMediaCapture` ; banc Chrome : `<video>` d'une autre origine sans CORS, canvas qui en a dessiné une image                                                                                                                                                 |
| texte au fil des fragments : phrase close à `maxS` sans attendre la suivante, vide par pas d'1 s                         | 14496-12 (`tfdt` par `traf`) ; TS 26.245 §5.17 (`tx3g` vide) ; VLC 3.0.24 : demux MP4 fragmenté figé (« buffer deadlock prevented », mesuré) | `clientMediaCapture` (`tfdt` image − `tfdt` texte ≤ 4 s par fragment) ; essai de l'auteur au Mac : pire retard texte/image 3,6 s sur 74 fragments ; banc VLC (non discriminant, voir plus bas)                                                                  |
| image d'une `<video>` : écart = instants de média ; ancrage à l'horloge du contexte, repris sur un saut > 0,1 s          | WebCodecs §9.4.2 (`timestamp` de la position de lecture) ; WICG video-rvfc §2.2 (`expectedDisplayTime`, `mediaTime`)                         | `clientMediaCapture` (40 ± 1 ms, saut) ; banc Chrome : 6 bascules `display:none`, 112-113 images, 0 sautée, aucun trou > 2 images, 40 ± 1 ms dès la première image (seul et dans la suite complète) ; essai de l'auteur au Mac : écarts tous multiples de 40 ms |
| l'encodeur qui démarre (aucune sortie) ne fait sauter aucune image ; muet 10 s ou en erreur : relancé, même `avcC` exigé | WebCodecs (`encodeQueueSize`)                                                                                                                | `clientMediaCapture` (2 sautées après la première sortie, aucune avant)                                                                                                                                                                                         |
| `text.default` : sous-titres affichés par défaut                                                                         | 14496-12 §8.3.2 (`tkhd` : `track_enabled` = 1, `track_in_movie` = 2)                                                                         | `clientMediaCapture` : drapeaux 3 avec `true`, 2 sinon ; case « Sous-titres affichés par défaut » dans `ConsoleRecMp4.svelte`, figée pendant la prise                                                                                                           |

- **Poids** (rolldown, gzip −9) : 4 115 o au-dessus de `…/format/mp4/mux`
  4 262 o depuis le garde-fou de l'encodeur (budget 4,2 Ko ; relevé deux fois
  le 2026-12-11, départ corrigé puis garde-fou : D13). Les refus codés n'ont pas de phrase (`capture : state`), comme
  `FormatError` : ~0,2 Ko gagnés. Lire aussi une piste coûtait 0,13 Ko et
  passait le budget (4,08 Ko) : retirée, voir le point suivant.
- **L'enregistreur ne lit que la sortie (D16)** : `CaptureSource` est la
  `<video>` de l'étape 1 (la chaîne, en attendant le mélangeur) ou le canvas
  du Master image (`HTMLCanvasElement` | `OffscreenCanvas`). Les pistes
  (webcam, écran, visio) entrent par le mélangeur d'images, jamais par
  l'enregistreur : leur synchro se réglera là, une fois. Essayé puis retiré
  (décision de l'auteur) : une piste lue par une `<video>` interne en
  `srcObject` ; son écart flash ↔ bip allait de −8 à −59 ms selon la charge,
  quand la `<video>` donnée directement reste sous 15 ms. Gardés : le refus
  `origin`, l'`OffscreenCanvas`.
- **Banc Chrome sans écran** (Chrome 158, macOS) : AAC accepté (le repli Opus
  n'a pas servi : prouvé sous Node) ; 4,8 s, 25 Ko, 42 kbit/s sur une source
  noire à flashs (débit indicatif : l'image ne bouge pas) ; aucune image
  sautée. Le rappel d'image vient aussi d'une `<video>` cachée (`hidden`) :
  41 rappels en 2 s cachée (démarrage compris), 50 visible [mesuré sans écran ; à essayer sur le Mac].
- **Écarts au texte décidé** :
  - l'horloge : non pas l'instant ENTENDU (`getOutputTimestamp` seul), mais la
    trame CALCULÉE (plus `baseLatency` + `outputLatency`) — l'élément accorde
    son image à l'entrée du graphe (mesuré : sinon 298 ms d'écart sans écran) ;
  - `setVideo(source | null)` en plus (changement de chaîne, tranche retirée,
    autre source) ; un `OffscreenCanvas` accepté ; un refus de plus,
    `origin` ;
  - l'amorçage AAC est une constante mesurée, non lue dans le flux.
- **Essayé, sans effet sur le Mac, retiré** : un filet qui reprenait l'image
  à l'image d'affichage quand le rappel d'image se taisait ; au Mac, 21,4 i/s
  et des trous de 80 ms à 1,9 s par grappes aux changements d'onglet et à la
  frappe. Cause établie ensuite (bloc suivant) : ni la page ni le fil
  principal, mais la file de l'encodeur pleine — machine chargée, ou encodeur
  affamé.
- **Départ, corrigé** : le premier module de worklet d'un contexte fait
  passer le rendu sur le fil du worklet ~30 ms après `addModule` ; l'horloge
  du graphe y recule de 35 à 65 ms sur `performance`, et pendant ~20 à 45 ms
  `getOutputTimestamp` rend `performanceTime` 0 et `outputLatency` 0 (sonde
  au banc, Chrome 158, macOS). L'origine était prise avant : l'ancrage des
  premières images se rattrapait par 1/32, images de 41 à 43 ms pendant
  ~1,5 s. `start()` attend désormais le premier paquet du processeur (1 s au
  plus ; rien si le contexte ne tourne pas) avant de prendre l'origine.
  Banc D : 39,6 à 40,7 ms dès la première image, seul (4 passages) et dans la
  suite complète. Une console dont les vumètres ont déjà chargé leur worklet
  n'a pas ce saut ; il coûtait sur une prise faite la première.
- **Images sautées de la prise au Mac calme** (prise de l'auteur, 1024 × 576,
  24,87 i/s) : les deux trous (240 ms à 0,71 s, 120 ms à 3,71 s) sont des
  multiples exacts de 40 ms, 5 + 2 images, soit les 7 de `droppedFrames` :
  la file de l'encodeur a dépassé 3 images APRÈS sa première sortie — pas
  l'horloge, ni l'encodeur qui démarre (E). Non reproduit sans écran : 3
  prises de 5 s en 1024 × 576, 0 image sautée. La cause est l'encodeur
  matériel qui cale un instant ; le seuil (`MAX_QUEUE` = 3) est un choix de
  l'enregistreur, non changé sans mesure qui le justifie. Les prises à
  7,5 i/s et à 597 images sautées : machine saturée (charge 98 sur 12 fils).
- **Garde-fou de l'encodeur vidéo** : un encodeur qui n'a RIEN rendu depuis
  10 s alors que sa file déborde est relancé — fermé (ses images en attente
  comptées sautées), recréé à la configuration de départ, image clé ; une
  relance au plus par 10 s ; un encodeur lent qui rend encore ne l'est
  jamais. Une erreur de l'encodeur : relancé ; une nouvelle erreur moins de
  10 s après : la prise s'arrête (`encoder`). Un encodeur relancé qui rendrait
  une autre description que l'`avcC` écrit en tête arrête aussi la prise
  (`encoder`) : jamais d'images que la piste ne décrit pas. Comptées :
  `restarts` du résultat, évènement `restart`, « N relances de l'encodeur »
  à l'arrêt dans la console. Ce qui fixe les seuils, mesuré sur des prises
  de l'auteur au Mac (Intel, fil principal libre : 2 218 rappels d'image en
  90 s, 33 non signalés) : silences de l'encodeur rattrapés seuls de 0,8, 7 et
  29 s ; un autre jamais rattrapé en 24 s (image perdue jusqu'à l'arrêt). De
  l'intérieur, un encodeur mort et un encodeur affamé se ressemblent : la
  relance ne sert que le premier ; elle coûte peu au second (l'image tient,
  une image clé). Même description d'un encodeur neuf à l'autre (Chrome 158
  sans écran, macOS Intel : 9 cas, 640 × 360 à 1920 × 1080, trois profils).
  Un vrai encodeur bloqué n'a pas pu être provoqué au banc (24 encodeurs
  1080p ensemble : lents, jamais muets) ; le banc rend muet le premier
  encodeur (il avale les images) : relancé après 10,06 s, un vrai encodeur
  neuf, image clé, piste sans trou, décodée sans erreur par ffmpeg.
- **Accélération matérielle** (`hardwareAcceleration`, WebCodecs
  `VideoEncoderConfig`) : non posée (`no-preference`). Au banc (Chrome 158
  sans écran, macOS Intel), `no-preference` rend le même `avcC` et le même
  débit que `prefer-hardware` (VideoToolbox, déduit), `prefer-software` un
  autre `avcC` (octet de contraintes) et deux fois le débit, latence médiane
  8-9 ms contre 11-15 ms en 1024 × 576. Passer au logiciel EN COURS de prise
  est donc impossible (autre description) ; le choisir AU DÉPART éviterait
  peut-être les silences de l'encodeur matériel — non mesuré sur une vraie
  prise, non changé.
- **Onglet en arrière-plan** (mesuré par l'auteur au Mac,
  `chrome://media-internals`) : Chrome désélectionne la piste vidéo du
  `<video>` (`video_track_selected` « unset ») et n'en décode plus l'image ;
  la prise garde le son et tient la dernière image. L'onglet de la console
  doit rester au premier plan.
- **Constat, non corrigé** : sur ce Mac (Intel), la chaîne LD (H.264 High
  4.0, 720 × 576 codé, 1024 × 576 affiché) retombe du décodeur VideoToolbox
  vers `FFmpegVideoDecoder` (« video decoder fallback after initial decode
  error », `chrome://media-internals`, relevé par l'auteur).
- **Banc VLC non discriminant** : sans écran, l'ancien fichier (texte 6 s puis
  25 s derrière l'image) ne fige pas VLC ; la preuve est le test `tfdt`.
- **Dérive constatée, non corrigée** : sans écran, l'image de la `<video>`
  avance de 1,3 ms par seconde sur le son du graphe (l'élément affiche à
  l'horloge du système, le graphe tire au rythme de son appareil de sortie
  factice) ; le fichier la reproduit telle qu'elle est vue et entendue. Sur une
  longue prise au Mac, à mesurer avant de conclure.
- **Reste pour `#enregistrements`** : écrire vers le serveur (une
  `IByteSink` en flux), relire et ranger les prises, importer un `.vtt`, la
  scène (#1229) sur cette entrée.

#### Enregistrer en MP4 : la mise au point sur la machine réelle [mesuré du 2026-12-11 au 2026-12-12]

Prises de l'auteur au Mac (Intel i9-8950HK, Chrome 158), relues par ffprobe ;
la méthode, les scripts et les juges qui mentent sont dans
`skill/references/mesures.md`, « Juger une prise faite sur la machine
réelle ». Ce qui a été cru, puis réfuté — à ne pas rechercher une seconde
fois :

| Hypothèse                                                   | Verdict     | La mesure                                                                                                                                                                            |
| ----------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| la `<video>` cachée (`display:none`) ne donne plus d'image  | réfutée     | 20-30 s cachée : 25,0 i/s parfaits ; seules les BASCULES perdaient des images, et le filet qui les visait n'a rien changé                                                            |
| le fil principal, occupé, saute des images                  | réfutée     | 2 218 rappels d'image en 90 s, 33 manqués, 1,5 s bloquée au total, pendant une prise qui en perdait 1 032                                                                            |
| deux horloges d'image qui divergent (direct HLS)            | réfutée     | `mediaTime` = `VideoFrame.timestamp` à 0,000 s près, 496 images                                                                                                                      |
| un défaut du fichier (« dts 314 >= 314 »)                   | réfutée     | aucun paquet de durée nulle ni en recul ; le juge ffmpeg arrondissait au pas estimé du flux                                                                                          |
| un défaut de structure (`mfro` absent, ComplianceWarden)    | réfutée     | même erreur sur un fichier de ffmpeg ; défaut de l'outil, signalé (gpac/ComplianceWarden#114)                                                                                        |
| la file de l'encodeur pleine, machine chargée               | **établie** | charge 98 : 7,5 i/s, 597 sautées en 35 s ; conteneurs de développement arrêtés : 24,87 i/s, 7 sautées                                                                                |
| l'encodeur matériel affamé pendant la rotation 3D au casque | **réfutée** | rotation continue : le fil audio temps réel passe de 8,6 à 14,6 % d'un cœur, le fil principal de 8,8 à 15,2 %, le processus graphique de 35 à 41 % — pas de quoi affamer un encodeur |

**La part du rendu HRTF (D14) quand une source bouge** [mesuré le
2026-12-12, Mac, Chrome 158, charge 3,4 au départ] : mode casque, console qui
joue, fenêtre de placement ouverte ; 15 s source immobile, 30 s de rotation
continue, 15 s fenêtre fermée ; relevé chaque seconde par `ps -M` (moyenne
lissée par le système : les écarts sont sous-estimés, la fenêtre fermée garde
la trace de la rotation). Moyennes, en % d'un cœur :

| Phase          | Page | Fil principal | Fil audio temps réel (priorité 97R) | Processus graphique |
| -------------- | ---: | ------------: | ----------------------------------: | ------------------: |
| immobile       |   23 |           8,8 |                                 8,6 |                  35 |
| rotation       |   38 |          15,2 |                                14,6 |                  41 |
| fenêtre fermée |   32 |          11,6 |                                12,9 |                  40 |

Le rendu HRTF en mouvement coûte environ 6 points d'un cœur au fil audio,
loin de sa limite ; le fil principal paie autant (gestes, dessin de la
fenêtre). **Décision** : pas de haut-parleurs virtuels, le rendu reste
tel quel. Le gel de l'image d'une prise (20 s, deux relances) n'est pas
expliqué par la 3D : cause à chercher ailleurs (charge de la machine,
onglet en arrière-plan).

**Côté application, pas de la lib** : une chaîne qui tombe retire sa tranche
de la console sans le dire ailleurs que dans l'onglet des sources ; à
signaler dans la console.

**L'image sautée console VISIBLE : la file de l'encodeur trop courte**
[trouvé le 2026-12-12, soir ; Mac Intel i9-8950HK, écran du portable seul,
Chrome 158 relancé, machine calme (charge 2 à 6)] — c'était le « gel de
l'image » laissé ouvert ci-dessus. Quatre prises de l'auteur (chaîne HD
1440×1080 et SD), relues image par image par tranches de 5 s :

| Prise de l'auteur        | Console visible                           | Autre fenêtre devant (terminal) |
| ------------------------ | ----------------------------------------- | ------------------------------- |
| 19h53 (2:16, SD)         | 5 à 116 images / 125, trous 5,8 s         | 125 / 125, aucun trou           |
| 20h41 (3:00, 3 relances) | 9 à 51 / 125, trous 10 et 21 s            | 125 / 125                       |
| 20h56 (1:30, HD)         | 103 à 122 les 15 premières s, puis 1 à 44 | —                               |

Le découpage, étape par étape, sur la vraie console, la vraie chaîne HD et
le vrai bouton REC, pilotés dans un Chrome AVEC fenêtre (sondes posées par
CDP : images montrées par la `<video>`, tâches longues, messages page ↔
Worker, statistiques du cœur) :

| Étape                                    | Mesure                                                  | Verdict       |
| ---------------------------------------- | ------------------------------------------------------- | ------------- |
| la `<video>` de la tranche               | 125 images montrées / 5 s, tout du long                 | hors de cause |
| la page (interface, vumètres)            | 0 tâche longue ; JavaScript 89 à 96 % du temps au repos | hors de cause |
| page → Worker                            | chaque image envoyée, accusée en 2 à 7 ms               | hors de cause |
| écriture des segments                    | 1 à 4 ms                                                | hors de cause |
| sans Worker (repli sur place)            | les mêmes pertes (99 à 125 / 125)                       | hors de cause |
| images clés (1, 2 ou 6 s)                | 300 / 300 encodées dans chaque cas                      | hors de cause |
| chaleur, état de Chrome, écran externe   | aucun bridage noté ; Chrome relancé ; écran du portable | hors de cause |
| **le cœur : image sautée dès 3 en file** | 25, 39 puis 76 sautées en 40 s (« `d` » du cœur)        | **la cause**  |

L'encodeur matériel a des hoquets de 100 à 500 ms quand la carte graphique
compose aussi la page (sonde : encodeur nu, console visible) ; une file de
3 images (120 ms) les faisait payer en images. **Décision** : 12 images (0,5
s), en temps réel comme en `quality`. La même prise réelle : **0 image
sautée en 1 min 28**, 125 / 125 par tranche de 5 s, la `<video>` toujours à
25 i/s (pas de décodeur affamé par la file plus longue). Le laboratoire sans
écran, puis AVEC fenêtre (`NF_CHROME_HEADFUL=1`), source HD locale :
0 sautée même à 3 — la panne ne se voit qu'avec la console et le direct
réels ; d'où la méthode ci-dessus, rangée dans `skill/references/mesures.md`.

**Restent ouverts** : (1) côté serveur, le direct qui cale (« aucun segment
depuis 12 s, relance ») n'est pas rattrapé par la tranche de la console :
image et son restent muets jusqu'au débranchement (vu deux fois le 12/12, à
45 et 95 s) ; (3) ~~le direct HD qui démarre en erreur de décodage~~ — RÉSOLU le même
soir : 1 démarrage à froid sur 3 au banc (`PIPELINE_ERROR_DECODE`, image I
non IDR en tête : GOP ouvert) ; la tranche de la console lisait par un
hls.js nu, sans le segment d'arrivée réparé (`entry`) qui avait réglé la
même panne sur la page TV le 10/12. Elle passe désormais par le lecteur de
la lib (`createPlayer`, `entry`, relances) : 10 démarrages à froid sur 10,
image en 5 s. Leçon : un deuxième lecteur écrit à la main refait les pannes
déjà corrigées dans le premier ;
(4) **une prise solide sous forte charge** : copie de fichiers sur la
même machine pendant une prise (22h33, le 12/12) → charge 84, page gelée,
67 à 118 images sur 125 par 5 s puis un TROU DE 17 S — la dernière image
n'a pas été tenue (`HOLD_S` est battu par le son, sur le fil principal,
gelé lui aussi). Garder toutes les images est impossible machine saturée ;
ne jamais laisser de trou l'est : tenir l'image depuis le Worker
d'encodage (son propre minuteur) — à concevoir. Même soir, A/B à charge
égale (12) : lecteur de la lib et hls.js nu, 0 image sautée tous deux ;
`coreaudiod` gonflé à 3,3 Go par une quarantaine de Chrome de banc lancés
d'affilée (relancé : 47 Mo) ;
(2) la page qui consomme au repos (Chrome 44 à 49 %, système
de fenêtres +15 points, console ouverte, son éteint) : à mesurer.

**Le son du direct dans Safari : décodé par la lib** [trouvé le 2026-12-12,
réglé le 2026-12-13 ; Safari 27.2, Mac Intel]. Une prise Safari avait son
image et pas le son de la TV. Cause, mesurée sur une page nue (hls.js,
`MediaSource`, analyseur) : `createMediaElementSource` sur une `<video>`
lue en MSE rend un SILENCE absolu (−180 dB) — l'élément joue vers les
haut-parleurs, on l'entend, la console ne reçoit rien. Un MP4 ordinaire
passe (−23 à −29 dB). Connu : WebKit 266922, 256445, 180696 ; 231656 pour
le HLS natif. Aucun réglage de Safari ne le contourne.

Remède — le son passe à côté de l'élément, sans rien de propre à Safari
dans la lib :

- `hlsAudioFeed` (`media/web/player`, un `hlsAttach`) recopie ce qu'hls.js
  ajoute au tampon SON (`BUFFER_APPENDING`), avec le `timestampOffset`
  qu'il applique (`offsetS` : instant de l'élément = instant de
  l'échantillon + décalage, W3C MSE §3.5.8) ;
- `LiveMp4Demuxer` (`media/format/mp4/live`, isomorphe) lit ces ajouts :
  initialisation puis fragments, recouvrement remplacé et `remove` suivis
  comme MSE, mémoire bornée (30 s) ;
- `openLiveAudio` (`media/web/container`) les décode par la source
  « fichier » (`openContainerSource`, son processeur, ses fondus D5) et les
  cale sur l'IMAGE ; l'élément est rendu muet. La tranche branche son nœud,
  le même jusqu'au débranchement.

Le calage : à chaque image montrée (`requestVideoFrameCallback`), le son que
le graphe calcule à cet instant contre l'image — la même heure que celle
dont la prise date ses images (`graphTimeAt`, une seule définition pour les
deux : sinon la prise décalerait ce que l'écoute accorde). Au-delà de 45 ms
(médiane), un recalage : fondu, saut, puis départ PROGRAMMÉ — le processeur
de la source accepte désormais `play(atContextTime)` et ne part pas avant
cette trame. Première version écartée, mesurée : viser « image + avance
apprise » sans départ programmé faisait une boucle (cible au-delà de ce
qu'hls.js avait reçu, départ plus tardif, avance encore allongée : 10
recalages en 30 s, avance à sa borne).

Mesures (banc `consoleTakeSafari.mjs` et `consoleTake.mjs --sync`, TV HD) :

| Navigateur, 40 s | son − image (médiane)      | son − horloge | image − horloge     | recalages          |
| ---------------- | -------------------------- | ------------- | ------------------- | ------------------ |
| Safari 27.2      | +15 à +24 ms, puis −6 à +6 | plat (0 saut) | ±30 ms, sans marche | 1 (le départ)      |
| Chrome 158       | +6 ms, marches de 36 ms    | plat (0 saut) | marches d'une image | 1 toutes les ~30 s |

Le son décodé suit l'horloge murale sans écart ; dans Chrome, c'est
l'horloge de la `<video>` muette qui fait des marches d'une image (40 ms) :
le pont les rattrape par un recalage. Chrome garde donc le chemin de
l'élément (`createMediaElementSource`, son et image sur la même horloge) ;
le pont est le défaut sous WebKit — un réglage de l'application
(`?tvAudio=decode|element` pour le banc). Preuve dans la prise : Safari,
scène « Vide » (la TV seule), TV mise en pause de 12 à 16 s → −30 à
−36 dB, puis −91 dB pendant la pause, puis le son revient ; la sortie du
pont, elle, passe de −22..−38 dB à −180 dB en pause.

Piège de banc rencontré : la démo synthé couvrait la TV dans le master
(niveau de la prise plat à −23 dB, pause invisible) ; et ses tranches
« Mire » et « Bruit rose » sont COUPÉES par défaut — les « couper » d'un
clic les rallume. Mesurer la TV seule : scène « Vide ».

Ce que ça ne fait pas : suivre une vitesse ≠ 1 ; le HLS natif sans hls.js
(iPhone sans MSE : aucun octet à relire).

**Les 20 images/s de Safari : l'image sans son rapport d'aspect** [trouvé et
réglé le 2026-12-13]. Découpée par étape (banc `consoleTakeSafari.mjs`) :
la page montrait 115 à 121 images par 5 s, n'en envoyait que 85 au Worker,
accusées en 150 ms (médiane ; 3 ms dans Chrome) — avec 3 images en route au
plus, 3 / 0,15 s = 20 images/s. Une sonde nue (`--frame-probe`, une image
de la TV pas à pas dans un Worker) : la `VideoFrame` d'une `<video>`
anamorphosée sort affichée 1440 × 1080 (l'élément : 1920), le Worker de la
prise y voyait une autre taille et la redessinait dans un `OffscreenCanvas`
(55 ms l'image), ÉCRASÉE au cadre (bandes noires : `crop=1080:1080:180:0`
dans les prises Safari). Remède : l'image tirée de la `<video>` reçoit la
taille affichée de l'élément (`displayWidth`, W3C WebCodecs §9.4.2), que
Safari respecte. Prise Safari de 30 s après : 25 images/s au Worker, accusé
en 2 ms, 0 sautée, 736 images (24,5/s) dans le fichier, image pleine, le
son de la TV à −31 dB.

**Une cible bloquée arrête la prise (#1442) [décidé par l'auteur le
2027-01-01].** Une cible qui ne prend plus rien laissait les échantillons
encodés s'empiler sans borne : 240 Mo en 10 min, mesuré. Au-delà de 200 Mo en
attente, la prise s'arrête par `FormatError` `limit` et rend ce qui attendait.
Un direct ne peut pas ralentir sa source, et sauter des images ne sert à rien
quand plus rien ne s'écrit : OBS Studio borne de même sa file, à 256 Mio
(`libobs/util/buffered-file-serializer.c`), puis attend. La borne protège la
mémoire, pas le fichier : `FileSystemWritableFileStream` n'écrit le sien qu'à
`close()`. Budgets relevés, accord de l'auteur du même jour :
`@nodefony/media/web/capture` de 7,5 à 8 Ko, son Worker de 3,5 à 4 Ko.

### D16 — L'image dans la console : une source, trois formes [décidé par l'auteur le 2026-12-11 ; conçu]

**Le besoin.** La console mêle déjà des sons ; elle reçoit aussi des
images : une chaîne, une webcam, un fichier, et demain un partage
d'écran, une scène 3D WebGL, un tableau blanc, les participants d'une
visio. Un mélangeur d'images en sort UN programme (le « master image »),
que l'enregistreur (`@nodefony/media/web/capture`, D15) écrit avec le
master son.

**Le principe : le mélangeur ne connaît qu'« une source qui donne des
images ».** Le navigateur n'en donne que sous trois formes ; la lib les
ramène à un seul contrat, `IImageSource`, par trois adaptateurs :

| Forme                                   | Adaptateur   | Sources                                                                               |
| --------------------------------------- | ------------ | ------------------------------------------------------------------------------------- |
| `HTMLVideoElement`                      | `fromVideo`  | chaîne, fichier                                                                       |
| `MediaStreamTrack` vidéo                | `fromTrack`  | webcam (`getUserMedia`), partage d'écran (`getDisplayMedia`), piste reçue d'une visio |
| `HTMLCanvasElement` / `OffscreenCanvas` | `fromCanvas` | 3D WebGL, tableau blanc, tout ce qu'une page dessine                                  |

Brancher une nouvelle sorte de source, c'est choisir l'adaptateur : le
mélangeur et l'enregistreur ne changent pas. La lib ne fait ni la 3D ni
le tableau blanc : elle PREND leur canvas.

**L'enregistreur ne connaît pas les sources** [corrigé le 2026-12-11,
après une première version qui lui faisait lire les pistes]. Comme dans
OBS, GStreamer (`compositor` → encodeur) ou ffmpeg (graphe de filtres →
encodeur) : sources → mélangeur → master image → enregistreur. Les
adaptateurs (`fromTrack` compris) vivent dans le mélangeur, et la
synchronisation d'une piste s'y règle une seule fois ; l'enregistreur
(D15) ne lit que la sortie — le canvas du master image, et, à l'étape 1,
une `<video>` en attendant le mélangeur. Les enregistreurs SANS mélangeur
(`MediaRecorder`, Mediabunny 1.66.7 : `CanvasSource`,
`MediaStreamVideoTrackSource`, vérifié dans son paquet) acceptent les
pistes eux-mêmes : la lib n'est pas dans ce cas.

Sources à relire à l'écriture [NV] : W3C WebCodecs (constructeur
`VideoFrame` depuis une image du DOM, refus d'une image non
« origin-clean ») ; W3C Media Capture and Streams (`MediaStreamTrack`) ;
W3C Screen Capture (`getDisplayMedia`) ; W3C Media Capture from DOM
Elements (`captureStream`) ; W3C MediaStreamTrack Insertable Media
Processing (`MediaStreamTrackProcessor`). La spécification WebCodecs
elle-même n'est pas dans `skill/references/w3c/` (seuls les registres y
sont) : à ajouter avant le code.

**Deux types par tranche, sur deux axes.** Le type SON existant
(`voice`, `music`, `broadcast`) dit ce qu'on a le droit de faire au son
(D3) ; il ne décrit pas l'image. Une tranche gagne un type IMAGE,
facultatif : `tv`, `camera`, `screen`, `canvas`, `remote`, `file`, ou
aucun. Une tranche peut être son seul (une musique), image seule (un
tableau blanc) ou les deux (une webcam, un participant). Le type image
choisit les réglages de sa fenêtre (miroir d'une caméra, désentrelacement
d'une chaîne, écran partagé) et des règles (une source distante arrive
son fermé).

**L'image et le son d'une tranche sont indépendants** : un fader baissé
n'ôte pas l'image de l'antenne ; « le son suit l'image » sera une
option, jamais le défaut.

**Mêmes boutons aux mêmes places** [exigé par l'auteur le 2026-12-11 :
les gestes d'une régie sont des réflexes]. Toutes les tranches, son, image ou les deux,
gardent la même colonne de commandes, aux mêmes hauteurs ; rien ne
s'insère dans la tranche. L'image d'une source vit AU-DESSUS, sur un
« pont d'écrans » aligné sur les tranches (comme le pont de vumètres
d'une console) : vignette, type image, PRÊT / ANTENNE ; l'écran du master
image y siège au-dessus de lui. Une source sans son garde sa tranche
entière, commandes hachurées (le dessin existant d'une commande que la
politique interdit), type son « sans son ».

**Le master image** : à côté du master son ; plein écran d'abord (une image à la fois), passée
par COUPE, FONDU (durée réglable) ou NOIR ; sa T-bar violette fait la transition manuelle (voir plus bas), son
vumètre montre la luminance. Mélangeur en WebGL, comme le désentrelaceur.
Plusieurs images à la fois (incrustation, côte à côte, mosaïque) et
plusieurs sorties : voir « Plusieurs images » ci-dessous.

**Plusieurs images** [demandé par l'auteur le 2026-12-11]. Deux besoins
distincts :

- **plusieurs images sur UNE sortie** : des mises en page du master image
  — plein écran, incrustation (une image dans un coin), côte à côte,
  mosaïque (la grille d'une visio) ; PRÊT / ANTENNE désignent les cases
  (choisir la source de chaque case : ensuite) ;
- **des sorties qui ne montrent pas la même chose** : une MATRICE, sources
  en lignes, sorties en colonnes. Le master image reste la sortie
  principale (PRÊT / ANTENNE, coupe, fondu, noir) ; les autres sont des
  sorties image auxiliaires (visio, second écran), chacune sa source —
  une image, la mosaïque ou le master image lui-même —, comme les AUX du
  son. Le MP4 enregistre le master image ; la visio peut recevoir autre
  chose.

**Un geste d'image ne ressemble pas à un geste de son** [exigé par
l'auteur]. Gris = son, violet = image. La transition manuelle se fait par
une T-bar violette (le levier des mélangeurs vidéo), échelle en %, jamais
par un fader gris gradué en dB ; NOIR reste une touche, à la durée du
rotatif DURÉE.

**Dans quel ordre** : l'étape 2 livre le master image en plein écran et
la T-bar ; les mises en page ensuite (la mosaïque avant la visio) ; la
matrice et les sorties image auxiliaires avec la visio.

**Une visio : un pont, jamais une dépendance.** La lib ne dépend d'aucun
client de visio. Un pont, écrit dans l'application de visio, écoute les
événements de sa salle et appelle la console :

- un participant consommé → `addStrip(id, { track, kind: "voice" })` pour
  sa piste audio (les sources `track`/`stream` existent déjà,
  `AudioGraph`) et `fromTrack` pour sa piste vidéo ; participant parti →
  la tranche est retirée ; pause → la tranche le montre ;
- l'orateur actif signalé par la salle → information de la tranche (et,
  plus tard, base d'une régie automatique) ;
- en sortie : un bus de la console en flux (`addOutput`, `.stream`) et le
  master image (`captureStream()` de son canvas) remplacent le micro et
  la caméra que la salle produit.

Le mix envoyé à la salle exclut les participants distants (chacun reçoit
déjà les autres par le serveur, SFU) : un bus « visio » sans eux, le
principe du N-1 (D6) appliqué à tous les distants. L'annulation d'écho :
#1096 (core).

Constaté dans un client mediasoup existant de l'auteur (mediasoup-client
3.8.1, en JavaScript ; la dernière version publiée est 3.27.0, même
version majeure — notes de version non relues [NV]) : la salle est un
`Service` Nodefony client qui émet `consume`, `consumerClosed`,
`consumerPaused`, `consumerResumed`, `peerClosed`, `activeSpeaker` ; ses
méthodes d'envoi du micro et de la caméra acceptent un flux venu
d'ailleurs. Le pont s'y branche sans toucher à mediasoup ; ce client
devra d'abord quitter l'ancien `nodefony.medias` pour cette lib.

**Le scénario phare** [fixé par l'auteur le 2026-12-11]. La boussole de
D15 et D16 : chaque étape en rapproche, une idée qui ne le sert pas
attend. Sur un ordinateur, dans un navigateur :

1. une chaîne de télévision à l'image, son son coupé dans sa tranche ;
2. une scène musicale multipiste (la démo « Blues ») au son, mixée à la
   console ;
3. la webcam de l'ordinateur, image et voix, dans sa tranche ;
4. des sous-titres tapés en direct ;
5. le tout enregistré en UN MP4 (image du master image, son du master,
   piste texte), relu par `<nodefony-player>` ;
6. puis diffusé dans une visio : les participants voient le master image
   et entendent le mix sans eux-mêmes (N-1), et leurs propres tranches
   entrent dans la console.

Chaque étape se finit en tranche verticale, utilisable de bout en bout,
avant d'ouvrir la suivante.

**La maquette retenue** [validée comme base par l'auteur le 2026-12-13 ;
passe de finition plus tard] : `regie-tv.html` (les maquettes citées ici sont restées dans le dépôt d'origine).
Elle remplace la précédente sur quatre choix :

1. **Les tranches sont les colonnes du mélangeur** : une régie a une
   rangée PRÊT et une rangée ANTENNE, une colonne par source. La tranche
   commence par l'écran de sa source (témoin vert prêt, rouge à l'antenne,
   rouges tous deux pendant une transition), puis ses deux points PRÊT /
   ANT., puis le son inchangé. Même hauteur de tête pour toutes : une
   source sans image dit « son seul », une source sans son garde la place
   de ses réglages — tout reste aligné, faders compris.
2. **La T-bar est un levier** : tiré du PRÊT (haut) vers l'ANTENNE (bas) ;
   au bout, PRÊT et ANTENNE s'échangent et le levier reste où il est (la
   suivante se tire dans l'autre sens). CUT, AUTO, MIX / NOIR / VOLET,
   durée en s:images, FONDU AU NOIR ; le bloc est aligné sur les faders.
3. **Le switch intelligent** : le son suit l'image (AFV, par tranche ; par
   défaut oui pour `broadcast`, non pour `voice` et `music`) ; régie auto
   sur la parole (1 s avant de proposer, 3 s par plan, deux voix → la
   Composition, un geste à la main la suspend 10 s) ; secours sur image
   figée ou noire à l'antenne (le retour reste humain) ; titre auto.
4. **La mosaïque est une source** : la tranche Composition (incrustation,
   côte à côte, 2×2), mise en PRÊT et passée à l'antenne comme les autres.
   Incrustation et côte à côte servent le scénario phare ; au-delà, avec
   la visio (mediasoup, dans le core).

Responsive : colonne à droite (≥ 1480 px), resserrée, bandeau au-dessus
(< 1150 px), empilée sur téléphone ; aucune commande retirée.

**L'incrustation, codée** [demandée par l'auteur le 2026-12-30]. Le bouton
INCRUSTER met la source en PRÊT en petit dans un coin de l'antenne
(`Switcher.setInset`, quatre coins, trois tailles).

- **Fixée à sa source à l'appui**, pas « ce qui est en PRÊT » : PRÊT sert à
  préparer la suite, le changer ne doit jamais changer l'antenne. Elle reste
  après une coupe ; elle tombe si sa source passe elle-même plein écran.
- **Elle est à l'antenne** : témoin rouge, pleine cadence. Son son qui suit
  l'image reste coupé : le son est celui de l'image principale.
- **Le coût** : un second dessin, petit, avec le même programme — rien sans
  incrustation. Avec elle, plus de passage direct (l'image est recomposée).
- **Sous le fondu au noir**, et par-dessus une transition.
- La tranche Composition (côte à côte, 2×2) reste à faire ; ce dessin lui
  servira. Banc aux pixels : `benches/mixer/run.mjs inset`.

**Des calques à la place de l'incrustation** [2026-12-30, avant toute
publication : c'est l'API qui change]. `setInset` et `state.inset` deviennent
`setLayers` et `state.layers`, une liste ordonnée d'images posées sur
l'antenne : place, recadrage, opacité. L'incrustation n'est plus qu'un
préréglage (`cornerLayer`), comme la grille (`gridLayers`).

- **Une liste entière, jamais un calque à la fois** : l'image ne passe par
  aucun état intermédiaire, et une disposition est une fonction pure.
- **`source: null`, du noir** : sans ce fond, le côte à côte laisserait voir
  l'antenne dans ses bandes.
- **`yields`** garde la règle de l'incrustation (retirée quand elle passe plein
  écran) sans l'imposer à une grille, qui doit garder sa case.
- **Refusée entière, avec sa raison** (`LayersRefusal`), dès la page : le
  mélangeur vit dans un Worker, un refus n'en reviendrait pas.
- **17 au plus** (4 × 4 et son fond) : une borne contre l'emballement, pas une
  cadence promise. Relu aux pixels dans Chrome 159 et Firefox 162 ; les calques
  nouveaux (grille, opacité, recadrage) relus justes dans Safari 27.2 le
  2026-12-31 (banc `inset`).

**Ce que la maquette retenue change à D16** [tranché par l'auteur le
2026-12-13] :

- **le son qui suit l'image a un défaut par type** : actif pour
  `broadcast`, inactif pour `voice` et `music`, réglable par tranche
  (`afvDefault`) — il remplace « une option, jamais le défaut » plus haut ;
- **la T-bar est un levier de pupitre avec un rappel violet** (afficheurs,
  liseré) : la règle gris = son, violet = image tient ; durées en
  s:images, % affiché pendant la transition — elle remplace « T-bar
  violette, échelle en % » ;
- **une tranche image seule garde ses commandes de son hachurées**, aux
  mêmes places (la règle des réflexes tient) ; ses réglages propres
  (disposition de la Composition, Partager…) vont dans la fenêtre de la
  source — la maquette, qui les mettait à la place du son, sera reprise ;
- **l'état du mélangeur est une entrée isomorphe**, `@nodefony/media/switcher`
  (3 Ko ; 1,60 Ko mesurés) : le modèle `@nodefony/media/model` (5,6 Ko pour 6)
  ne l'absorbe pas, et un serveur peut le tenir (témoins, télécommande).

**L'ancienne maquette** : `regie-image.html`
(validée provisoirement par l'auteur le 2026-12-11 ; les détails se
règlent à l'étape 2, sur la vraie console). **L'emplacement des images ne
plaît pas à l'auteur** (2026-12-12) : à reprendre à l'étape 2, avant
d'écrire ; ce qui en est retenu pour le fichier source (#1227, étape 3) :
la carte « Fichier vidéo » de l'onglet Sources, « Choisir un fichier… ». Elle montre les tranches à
image (vignette, PRÊT / ANTENNE, type son et type image), les sources de
l'onglet Sources (webcam, fichier, partage d'écran, canvas 3D et tableau
blanc, visio simulée), le Master image et la fenêtre de chaque image.
**Ce n'est pas une spécification** : ses tranches son sont simplifiées
(manquent entre autres les envois AUX, PLACE / DIFFUSION, DUCK, N-1,
l'état protégé complet, les tranches compactes et téléphone). La tranche
de référence reste `ConsoleStrip.svelte` : l'image lui AJOUTE une
vignette, PRÊT / ANTENNE et un type image, elle ne lui retire rien.

**Ordre, revu par l'auteur le 2026-12-11** (remplace 1 REC MP4 → 2 master
image → 3 écran et canvas → 4 pont de visio) : 1. REC MP4 (D15, livré) ; 2. un fichier comme source de la console (#1227, étape 3) ; 3. les prises
MP4 de la console dans les enregistrements de l'application ; 4. la scène
(#1229, son et placements) ; 5. master image et tranches à image ; 6. le
partage d'écran seul, en version courte ; 7. la migration vers le core. Le
pont de visio, la matrice et les sorties image auxiliaires (#1096, #1098)
sont traités avec mediasoup, dans le core, après la migration ; le master
image sera conçu hors du fil principal (worker), l'enregistreur y prenant
ses images.

**Ordre, revu par l'auteur le 2026-12-13** (étapes 1 à 3 livrées) : 4. master
image et tranches à image ; 5. le partage d'écran seul, en version courte ; 6. la scène (#1229, son et placements), toujours avant la migration [revu par l'auteur le 2026-12-21 : APRÈS la migration, dans le core] ; 7. la
migration vers le core. Pourquoi la scène passe après l'image : le
scénario phare enregistre le mix (image du master image, son du master),
pas les sources séparées ; le master image en est le cœur — une prise
prend aujourd'hui l'image d'UNE `<video>`, sans choix ni passage d'une
source à l'autre. La scène venait d'abord parce qu'elle réutilisait les
briques MP4 fraîchement écrites : une raison de confort, pas de besoin.

**Le compositeur, étape 2 de l'image** [écrit et mesuré le 2026-12-13 ;
entrée `@nodefony/media/web/mixer`] : `createMixer` mélange des sources
(`fromVideo`, `fromTrack`, `fromCanvas`) en UNE sortie d'antenne, un
`IFrameFeed` que l'enregistreur prend (`createMp4Capture({ video:
mixer.output })`). L'état est celui du `Switcher` ; le rendu est WebGL dans un
Worker (`OffscreenCanvas`), page en repli.

- **Le cœur est séparé du navigateur** (`core.ts`) : horloge, minuteur et
  rendu injectés, éprouvé dans Node (`clientMediaMixer`). Une image de
  sortie part quand l'antenne change ; la source qui MÈNE (la plus fraîche à
  l'antenne) en donne la cadence ; une source figée (aucune image depuis
  2,5 périodes) laisse la main au minuteur. Au plus 2 images de source en
  route par source (le reste est fermé dans la page, compté).
- **Rien n'est tiré si personne ne lit** : la sortie n'existe que pour un
  abonné (`output.subscribe`) ou un canal (`output.pipe`).
- **Le passage direct** : une source SEULE à l'antenne (ni transition, ni
  noir), à la taille de la sortie, EST la sortie — `clone()` de son image,
  sans dessin ni relecture. Dessinée seulement si un canvas de la page montre
  l'antenne.
- **Le canal direct** (`IFrameFeed.pipe`, `engine/frames.ts`) : les images
  vont du Worker du mélangeur au Worker d'encodage par un `MessagePort`,
  TRANSFÉRÉES, au plus 3 sans accusé (au-delà : fermées, comptées dans
  `droppedFrames` de la prise). La page ne donne que le passage de l'époque
  (ms) au temps de la prise (s), `at / 1000 + k`, remesuré chaque seconde.
  Le fil de la page, occupé par l'interface, n'est plus sur le chemin.

**Mesures** (MacBook, Chrome 158 et Safari 27.2, 1080p à 25 i/s ; bancs
rejouables de l'application témoin, `frontend/src/tests/benches/mixer/`,
`run.mjs <banc> [--safari]`, et `consoleTake.mjs` pour la console) :

| Ce qui est mesuré                                                     | Chrome                                    | Safari                  |
| --------------------------------------------------------------------- | ----------------------------------------- | ----------------------- |
| sortie tirée du canvas (`new VideoFrame(canvas)`)                     | 0,1 ms (reste sur le GPU)                 | 9 à 13 ms (relue)       |
| relecture asynchrone par tampons de pixels (anneau de 3, `fenceSync`) | 11,6 ms ; 42 ms page chargée              | 23 ms, 3 images sautées |
| passage direct                                                        | 0 ms                                      | 0 ms                    |
| console avec mélangeur et REC, sans barre de dev, vs sans mélangeur   | GPU +2 points, page ≈ 0                   | —                       |
| prise relue (30 s, passage direct, canal direct)                      | 745 images, écart max 40,3 ms, aucun trou | 0 image sautée (banc)   |

- **WebAssembly n'est pas candidat** pour le mélange : `copyTo` d'une image
  1080p coûte 3 à 4 ms (p95 12 ms), un mélange naïf en JS 5 à 12 ms ; une
  mosaïque de 9 sources dépasserait 35 ms par image. Le GPU mélange sans
  sortir les pixels ; le passage direct couvre le cas courant (une source).
- **La relecture asynchrone est écartée** : plus lente partout que
  `new VideoFrame(canvas)` dès que la page travaille.
- **Les vumètres restent des canvas 2D** : au banc isolé (17 vumètres),
  des calques CSS déplacés coûtaient le moins au GPU (Chrome 5 à 6 %, Safari
  8,8 %, contre 36 % et 52 % en canvas 2D, 6 à 9 % et 44 % en un canvas
  WebGL). Dans la console (≈ 30 vumètres, 4 calques par colonne), le fil de
  la page passait de 11,6 % à 41 % — `PaintArtifactCompositor::Update`,
  Blink refaisant l'arbre des calques à chaque image ; 17,8 % avec 2 calques
  par colonne. Un canvas qui ne se repeint que lorsqu'une LED change
  (`ledSignature`) reste le meilleur réel.
- **Le coût de la page venait d'ailleurs** : la barre de développement de
  Nodefony anime un fond sans fin (fil GPU 29,9 % → 8,6 % sans elle ;
  ticket nodefony-core #1277) ; un onglet d'un autre navigateur saturait le
  GPU partagé (11 → 25 i/s une fois fermé).

**Le master image et les tranches à image, étape 3** [proposé le 2026-12-17 ; ordre validé par l'auteur]. L'image du fichier n'existait pas encore (la source de fichier ne joue que son son) : la première livraison prend la **TV et une webcam**, le fichier suit. La webcam passe par `fromTrack` : c'est le chemin même d'un participant de visio, éprouvé dès maintenant. Ordre : (1) ce paragraphe ; (2) le son qui suit l'image dans la tranche ; (3) l'interface (tranches à image, master image, secours, REC dans le master image, clavier, écrans étroits) ; (4) l'image du fichier ; (5) la composition.

- **Le son qui suit l'image** [écrit le 2026-12-17] : `IConsoleChannel.afv(gain)` reçoit `afvGain(id)` du mélangeur et le porte par le gain du mute — aucun nœud de plus ; le fader garde sa position (une régie AFV ne déplace pas le fader de l'opérateur). Permis au programme protégé : c'est une décision d'antenne, pas un traitement. Ce qui part de la sortie de la tranche le suit (mix, envois post-fader, mix-minus) ; les écoutes PFL et AFL et les envois pré-fader l'ignorent (un retour de scène ne se coupe pas quand la caméra change de plan), comme sur une console dont le fader est commandé par le mélangeur vidéo. La liaison mélangeur → tranche reste à l'application (quelle tranche suit quelle image) : recette dans le skill, `references/api.md` « Le son suit l'image ».
- **L'interface, livrée** [écrite le 2026-12-17] : tranches à image (écran, PRÊT, ANT., son qui suit), webcam (`getUserMedia`) et partage d'écran (`getDisplayMedia`, W3C Screen Capture, son de l'onglet compris) en sources, master image (écrans PRÊT et ANTENNE, MIX, NOIR, VOLET, durées en s:images, CUT, AUTO, FONDU AU NOIR, T-bar avec afficheur du reste de la transition), REC dans le master image, clavier (1…9, Maj + chiffre, Espace, Entrée).
- **Le secours et l'écran PRÊT dans le mélangeur** [validé par l'auteur le 2026-12-17] : le `Watchdog` tourne là où arrivent les images (le mélangeur), sans message de plus ; une source sans image depuis `stallS` est dite figée (`on("fault")`), une fois, et rétablie à sa première image ; un `fromCanvas` n'est pas surveillé. L'écran PRÊT est un 2ᵉ canvas confié au mélangeur (`showPreview`) : la PRÊTE, décodée de toute façon, y est dessinée sans repasser par la page, et le rendu principal n'en reçoit qu'une image par seconde. `followImage` fait la liaison mélangeur → tranche (`references/api.md`). Le mélangeur sur place (sans Worker) est un morceau chargé à la demande : le budget de `web/mixer` (8 Ko) tient. Suite, dans l'ordre : les sources générées (mire, décompte), la gestion des blancs (silence du master, carton de secours), l'image du fichier, la composition.
- **Coût d'abord** [exigé par l'auteur : la visio (WebRTC) demandera de la ressource, la console doit en laisser]. Une image ne quitte pas le GPU quand elle peut y rester ; rien ne se dessine hors de la vue ni dans un onglet caché ; une vignette de tranche se montre par l'élément lui-même quand la source est une piste (le compositeur du navigateur, sans copie), sinon à cadence réduite ; seul l'écran PRÊT suit la cadence de la source ; l'écran d'ANTENNE est le canvas du mélangeur (dessiné seulement s'il est montré). Une webcam est demandée à la taille et à la cadence de la sortie, jamais au-delà.

**La composition : des calques, prête pour la visio** [proposé le 2026-12-17, avant tout code ; exigence : ne rien fixer qui gênerait une visio par SFU]. Une composition est une SOURCE comme les autres (maquette, point 4) : elle se met en PRÊT, passe à l'antenne, s'enregistre. Ce qui doit être vrai dès maintenant :

| Ce que la visio demandera                         | Ce qui le permet                                                                                                                                                                                                                                                           |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| un participant = une piste vidéo                  | `fromTrack` ; la webcam l'éprouve dès l'étape 3                                                                                                                                                                                                                            |
| des participants qui arrivent et repartent        | le mélangeur ajoute et retire ses sources par identifiant ; une composition ne fait que CITER des identifiants — une source partie laisse sa place vide, la disposition se recalcule                                                                                       |
| 1, 4, 9 participants, l'orateur en grand          | une composition = une LISTE DE CALQUES (`{ source, rectangle, ajustement, ordre }`) ; une disposition (grille de N, orateur et vignettes, côte à côte, incrustation) est une fonction PURE qui calcule les rectangles — neuf participants n'ajoutent aucune notion         |
| envoyer l'antenne dans la salle                   | un adaptateur de la sortie (`IFrameFeed`) en PISTE vidéo (`MediaStreamTrackGenerator` dans Chrome, `VideoTrackGenerator` dans un Worker là où il existe, sinon le `captureStream()` du canvas de l'antenne) — absent aujourd'hui, pièce OBLIGATOIRE avant le pont de visio |
| un retour par participant, une sortie sans titres | le rendu dessine une DESCRIPTION d'image (`IDraw` : sources, transition, noir ; demain des calques) dans une cible : plusieurs sorties restent possibles (la matrice, avec mediasoup)                                                                                      |
| la bande passante                                 | le mélangeur connaît la taille de chaque calque : le pont pourra demander à la salle une couche plus petite d'un participant affiché en vignette (simulcast)                                                                                                               |

Rien de l'étape 3 ne suppose « une seule source plein écran » : le master image ne gère qu'un écran d'antenne ; la composition le remplit.

**Les appareils d'une source de capture, changés en direct** (étape 3, 17/12/2026). Une webcam est
UNE tranche, image et son ; l'intervenant arrive avec un casque ou un micro de prise de son : on
change d'appareil à l'antenne, sans toucher à la tranche.

- Le son : `channel.replaceInput(entrée)` — fondu enchaîné de 30 ms à puissance constante, puis
  la nouvelle entrée branchée en direct ; aucun nœud ne reste. Fader, EQ, AFV, envois, place
  inchangés. On écoute d'abord : `desk.audition(entrée)` met le candidat sur le bus de solo,
  comme un PFL, sans qu'il atteigne le programme.
- L'image : le mélangeur prend la nouvelle caméra sous le même identifiant ; la dernière image
  de l'ancienne tient jusqu'à la première de la nouvelle.
- Les différences des navigateurs sont dans la lib (`engine/Devices.ts`) : capture exclusive de
  WebKit (`exclusiveCapture` — aucun candidat ouvert), pseudo-appareil `"default"` de Chrome
  (`deviceOf`, par `groupId`), mode téléphone d'un casque Bluetooth (`inputQuality`, jamais
  d'ouverture d'office). Normes : W3C Media Capture and Streams §4.3.1.2, §4.3.8, §9.2.2, §9.3,
  §9.5 ; WHATWG HTML §8.10.1.1.

#### Amendement du 2026-12-22 — une date d'image hors de l'horloge ne gèle plus l'antenne ; la cause d'un défaut

**Constaté** (Safari 27.2, console réelle) : webcam à l'antenne, MIX vers la TV — l'état dit
la TV, l'antenne reste sur la dernière image de la webcam, aucun défaut. **Cause, reproduite
sans caméra** (banc `frozen`, une piste de boucle WebRTC) : Safari date l'image d'un flux en
direct sur l'horloge de la machine (760 012 s) quand le rappel d'image dit 0 ; `mediaDating`
ajoutait l'écart des deux, l'image partait 8,8 jours dans l'avenir ; le cœur, qui ne recule
jamais (`lastOut`), refusait ensuite toute sortie, et son secours croyait la source fraîche.
Les deux pistes de départ — un rappel d'image perdu au rechargement de la source ou page
cachée — sont mesurées FAUSSES (`pieges.md`, « Le rappel d'image … SURVIT »).

**Décisions** :

1. **La source** (`engine/frames`) : l'instant du rappel (`mediaTime`) ne date une image que
   s'il est sur la ligne des instants de l'image — à moins de `JUMP_S` (0,1 s, le saut au-delà
   duquel `mediaDating` repart déjà de l'observation). Sinon l'image date seule. Un flux sans
   aucun instant (les deux à 0) : chaque image que le navigateur COMPTE (`presentedFrames`,
   WICG video-rvfc §2.1) passe, datée de l'instant où elle est vue.
2. **Le cœur** (`FUTURE_MS`, 1000 ms) : une image « vue maintenant » ne date pas de l'avenir —
   au-delà, elle est datée de son arrivée. La borne est celle de `SANE_CLOCK_MS` (la date
   d'affichage attendue refusée à plus d'1 s, mesure du 2026-12-12) : dix fois `JUMP_S`, la
   moitié du délai du secours (2 s) — une date fausse ne peut donc plus le tromper. Aucun
   relevé d'horloge de plus par image : l'hôte passe celui qu'il fait déjà (le trajet).
3. **Le délai du secours reste 2 s** (`stallS`, D16) : c'est lui, le garde « joue mais ne
   donne plus d'image » ; il était seulement aveuglé par la date. Pas de réarmement du rappel
   d'image : rien ne le perd (mesuré), ce serait du code mort.
4. **La cause d'un défaut** : `fault` reste `stalled` (les écrans de l'application le
   montrent déjà), accompagné de `cause: "hidden"` quand la `<video>` de la source est en
   pause page cachée — lu à l'instant du défaut (`IImageSource.suspended`), sans écouteur ni
   relevé par image. Aucun `play()` au retour : WebKit relance seul (mesuré). Limite assumée :
   une `<video>` de la page mise en pause par elle PUIS cachée est dite `hidden` aussi.

**Mesures** (Safari 27.2, fenêtre à soi, 2026-12-22) : avant — après MIX, 0 sortie neuve, image
de la webcam, aucun défaut ; après — l'antenne suit dans les deux sens ; vidéo muette cachée :
`stalled`, cause `hidden`, 1,7 à 1,8 s après la pause, levé 0,1 s après le retour. Chrome 159,
banc `frozen` : les quatre cas suivent (machine chargée : 24 à 50 sorties par fenêtre de 2 s).
Tailles : `web/mixer` 8,38 → 8,50 Ko (budget 8,5), son Worker 7,98 → 7,99 Ko (budget 8) — les
deux au plafond.

**Audit de performance et de mémoire (2027-01-01).** Budget du Worker du
mélangeur relevé de 10 à 11 Ko, accord de l'auteur du même jour : 10 334 octets
mesurés pour 10 240 admis. Ce que ces octets paient :

- les sorties vers la page sont accusées, six au plus en route, la plus récente
  en attente, les sautées fermées : page bloquée 4 s, 100 images 1080p
  s'empilaient, 7 au plus désormais (Chrome 159) ;
- un rendu détruit rend son contexte WebGL tout de suite : Chrome 159 en garde
  quatre par Worker et perd le plus ancien, celui de l'antenne, qui restait
  figée au quatrième écran PRÊT branché ;
- au retour d'un contexte perdu, l'image des sources immobiles est redemandée.
  Reste noire jusqu'à son prochain changement : une piste immobile
  (`fromTrack`) dans Chrome ; l'éviter tiendrait un tampon par piste.

### D17 — Enregistrer : tout événement, tout support, toute durée [décidé par l'auteur le 2026-12-12 ; étapes 3a, 3b et 3c livrées]

**Le besoin** [exprimé par l'auteur le 2026-12-12] : enregistrer **n'importe
quel événement** (une prise de console, une conférence de trois heures, une
caméra allumée en permanence) **vers n'importe quel support** (le disque du
poste, une clé USB, un stockage réseau, un stockage objet S3 ou MinIO, un
serveur HTTP) **sur n'importe quelle durée**. Le stockage réseau d'un boîtier
d'opérateur, celui du banc, n'est qu'un support parmi d'autres : la lib ne
doit pas s'y adosser.

**L'état de départ [mesuré, code lu le 2026-12-12].**

- `@nodefony/media/web/capture` écrit **un** fichier dans une `IByteSink`
  (`write`, `writeAt` facultatif, `close`). L'écrivain
  (`format/mp4/mux`) est **déjà fragmenté** : `ftyp` + `moov` (avec `mvex`),
  puis un `moof` + `mdat` par fragment, chacun en **une** écriture, puis
  `mfra` à la fin. Seule la durée de `mehd` demande un retour en arrière, et
  seulement si la cible le permet.
- Deux cibles : `fileSystemSink` (`showSaveFilePicker`, WICG File System
  Access : Chrome et Edge seulement — Safari et Firefox ne l'exposent pas) et
  `memorySink` (bornée à 256 Mio).
- Débit par défaut : `videoBitrate` = largeur × hauteur × 3, soit
  1,77 Mbit/s en 1024 × 576, plus 128 kbit/s de son : **≈ 0,85 Go par
  heure**. La mémoire est pleine vers **19 min** ; trois heures font
  **≈ 2,6 Go**.
- Dans l'application (4d41975) : la prise est envoyée **en une fois, à
  l'arrêt**, vers le stockage réseau du boîtier, dont le dépôt exige la
  taille avant le premier octet ; le serveur refuse au-delà de 2 Gio. Une
  conférence de trois heures n'y passe pas, et un envoi raté perd tout.

**Les cas à couvrir :**

| Cas                                    | Durée                     | Où tourne l'enregistreur           | Ce qui compte                                  |
| -------------------------------------- | ------------------------- | ---------------------------------- | ---------------------------------------------- |
| prise de console                       | minutes                   | navigateur                         | simple, relue tout de suite                    |
| conférence                             | heures                    | navigateur                         | aucune limite de mémoire, rien perdu à l'arrêt |
| caméra permanente                      | sans fin                  | **serveur** (pas d'onglet 24 h/24) | rotation, conservation bornée                  |
| événement déclenché                    | secondes autour du déclic | serveur ou navigateur              | les secondes d'**avant** le déclic             |
| scène multipiste (#1229)               | minutes à heures          | navigateur                         | une piste par source, synchro à l'échantillon  |
| support coupé pendant l'enregistrement | —                         | partout                            | rien de perdu, reprise d'elle-même             |

#### Le principe : trois couches séparées

1. **La source et l'encodeur** : produisent des échantillons encodés et
   horodatés. Aujourd'hui `web/capture` (WebCodecs) ; demain un enregistreur
   serveur qui reçoit des flux déjà encodés (visio, caméra réseau) et ne fait
   que les ranger.
2. **Le découpage en segments** (nouveau, dans `@nodefony/media/format`,
   isomorphe) : regroupe les fragments en **segments fermés** de quelques
   secondes, chacun ouvert sur une image clé. Un segment fini **ne change
   plus** et sa **taille est connue** : c'est la seule forme que tous les
   supports acceptent.
   - Un **segment d'initialisation** (`ftyp` + `moov`, durées nulles dans
     `mvhd` et `tkhd`, `mvex` après le dernier `trak` : RFC 8216 §3.3),
     écrit une fois ; puis des **segments fMP4** (`moof` + `mdat`).
   - **Aucun retour en arrière** : ni `mehd`, ni `mfra`.
   - **Un index HLS** à côté : `EXT-X-MAP` (§4.3.2.5), playlist de type
     `EVENT` pendant l'enregistrement, où l'on ne fait qu'ajouter
     (§4.3.3.5), close par `EXT-X-ENDLIST` à l'arrêt (§4.3.3.4) ;
     `EXT-X-PROGRAM-DATE-TIME` (§4.3.2.6) donne l'heure réelle, utile à une
     caméra permanente. Un lecteur HLS relit donc la prise **pendant**
     l'enregistrement.
   - **Un seul MP4 sur demande** : le segment d'initialisation suivi des
     segments, bout à bout, forme un MP4 fragmenté (ISO/IEC 14496-12,
     fragments de film ; section exacte non relue ici [NV]) — un
     téléchargement recolle, sans réencoder.
3. **Le support** : un contrat minimal, `IRecordingTarget` (nom provisoire) —
   déposer un segment sous une clé, lister, effacer. Un adaptateur par
   support :

   | Adaptateur        | Où                   | Pourquoi les segments lui conviennent                         |
   | ----------------- | -------------------- | ------------------------------------------------------------- |
   | mémoire           | partout              | essais, prises courtes                                        |
   | HTTP              | navigateur → serveur | un dépôt par segment, taille connue                           |
   | fichier / clé USB | serveur, poste       | écrire à la suite, sans retour en arrière                     |
   | stockage réseau   | serveur              | taille exigée d'avance : le segment fini la connaît           |
   | S3 / MinIO        | serveur              | un objet se dépose entier ; un objet par segment [NV, doc S3] |

#### Ce qui rend l'ensemble sûr

- **Une file d'attente bornée** entre le découpage et le support : un
  support qui ne répond plus fait attendre les segments, qui repartent
  ensuite (reprise avec délai croissant). Dans le navigateur, la file peut
  vivre sur le disque privé du navigateur (OPFS, WHATWG File System) plutôt
  qu'en mémoire — **disponibilité dans Safari et Firefox non vérifiée [NV]**.
- **File pleine : un refus codé** (D11), jamais une perte silencieuse ; ce
  qui est déjà déposé reste lisible.
- **Les identifiants d'un stockage ne vont jamais dans le navigateur** : le
  serveur dépose lui-même, ou donne une adresse de dépôt signée, valable peu
  de temps [NV, doc S3].
- **Des politiques, hors du découpage** : **rotation** (un nouvel
  enregistrement toutes les N heures), **conservation** (garder N jours ou
  N Go, effacer les plus anciens), **déclenchement** (une mémoire circulaire
  de quelques segments, versée au support au déclic).

#### Rien n'est interdit, tout est un réglage

**La règle** [demandée par l'auteur le 2026-12-12 : ne rien interdire] : chaque couche a
plusieurs réalisations **interchangeables** ; les valeurs par défaut sont des
**recommandations mesurées**, jamais des interdits ; une limite du matériel
ou du navigateur se dit par un **refus codé** (D11), jamais par une fonction
absente de l'API.

**Qui encode** est donc lui aussi un choix, entre la source et le découpage :

| Encodeur            | Où                    | Quand                                                                                  |
| ------------------- | --------------------- | -------------------------------------------------------------------------------------- |
| **WebCodecs**       | navigateur            | le navigateur est la source (console, webcam, écran) : puce vidéo du poste             |
| **serveur**         | serveur               | composer une image côté serveur, réencoder une archive (ffmpeg, GStreamer, puce vidéo) |
| **aucun : recopie** | serveur ou navigateur | la source arrive déjà encodée (visio, caméra réseau) : rangée telle quelle             |

Par défaut : le navigateur encode quand il est la source, le serveur recopie
sans réencoder ; un encodeur serveur s'ajoute sans rien changer aux autres
couches. Les limites connues sont celles des machines, pas de la lib : le
Raspberry Pi 3 du banc a un encodeur H.264 matériel (V4L2 M2M) [NV, non
mesuré sur le banc] mais n'encode pas d'AV1 en temps réel ; `showSaveFilePicker`
n'existe que dans Chrome et Edge ; encoder en HEVC peut exiger une licence de
brevets. Chaque encodeur se **sonde** avant la prise (`isConfigSupported`
dans le navigateur, une sonde équivalente côté serveur).

#### Les profils d'encodage : la taille se règle à la source

Le découpage ne change pas la taille ; le débit et le codec, si. La lib les
prend déjà en option (`videoBitrate`, son AAC ou Opus) ; D17 les range en
**profils** nommés, chacun vérifié par `isConfigSupported` (W3C WebCodecs)
avant la prise, jamais supposé.

| Profil         | Image                                            | Son                                               | Pour                                                |
| -------------- | ------------------------------------------------ | ------------------------------------------------- | --------------------------------------------------- |
| **conférence** | H.264, débit **variable** et bas (`bitrateMode`) | Opus, débit de parole (RFC 6716)                  | visages, diapositives : peu de mouvement            |
| **TV**         | H.264, débit actuel (largeur × hauteur × 3)      | AAC (`mp4a.40.2`)                                 | image qui bouge beaucoup                            |
| **scène**      | —                                                | PCM 24 bits par piste, tout codec en option (D15) | #1229                                               |
| **compact**    | AV1 ou VP9, si le navigateur sait les encoder    | Opus                                              | archives longues ; ne se relit pas sur tout lecteur |

**Estimations pour trois heures** (non mesurées ; gains par codec : ordres de
grandeur courants, à vérifier ici) : profil TV actuel ≈ 2,6 Go ; conférence
(≈ 1 Mbit/s + Opus 48 kbit/s) ≈ 1,4 Go ; compact AV1 (≈ 0,5 Mbit/s) ≈ 0,7 Go.

**Deux limites [constat du banc] :** un encodeur logiciel (AV1 sans aide
matérielle) charge le processeur, et le poste du banc a déjà sauté des images
une fois chargé ; le décodeur matériel du serveur du banc (Raspberry Pi 3) ne
lit que le H.264. D'où **H.264 par défaut**, les autres codecs en option avec
l'avertissement « ne se relit pas partout ». Les valeurs de chaque profil se
fixent **par mesure** sur une vraie prise (lisibilité des diapositives,
taille), pas sur ces estimations.

#### Écarté

- **Un seul fichier écrit d'un bout à l'autre, avec retour en arrière**
  (`writeAt`) : ni S3 ni un stockage qui exige la taille d'avance ne le
  permettent.
- **Un envoi unique à l'arrêt** (l'état de 4d41975) : borné par la mémoire
  ou par un seul navigateur, long à la fin, tout perdu s'il échoue.
- **`MediaRecorder` avec `timeslice`** : structure choisie par le
  navigateur, déjà écarté en D15.
- **Tamponner sur la carte SD du serveur** : l'usure ; la file d'attente ne
  garde que quelques segments.

#### L'enregistrement qui fait foi : côté serveur [décidé par l'auteur le 2026-12-12]

**La décision.** L'enregistrement de **référence** — celui qui fait foi
(preuve, archive, obligation) — se fait **côté serveur**. La prise
navigateur (`web/capture`) reste : copie de qualité, et seule voie pour ce
que seul le navigateur voit ; elle n'est jamais la seule trace d'un
enregistrement qui doit tenir. Ticket du core : nodefony/nodefony-core#1276.

**Pourquoi [mesuré le 2026-12-12].** Une prise navigateur dépend de ce que
le poste et le navigateur veulent bien donner :

- **onglet caché** : Chrome 158 et Firefox 157 cessent de décoder la
  `<video>` source (`requestVideoFrameCallback` 25 → 0 et 23 → 0,3 i/s) ;
  Safari 27.2 continue. L'image de la prise fige ; Chrome a un contournement
  (`captureStream` + `MediaStreamTrackProcessor`), Firefox aucun
  (nodefony/nodefony-core#1274) ;
- **poste chargé** : l'encodeur vidéo du poste ne suit plus — essais réels :
  70, 46 et 53 images sautées sur des prises d'1 min 27 à 2 min 06, poste
  chargé par d'autres travaux ; au banc, poste libre, aucune ;
- **fin de la page** : onglet fermé, veille, plantage du navigateur.

Aucun de ces trois points ne se corrige dans la lib : ce sont des choix du
navigateur et des limites du poste. La pratique du domaine va dans le même
sens [NV, de mémoire, non relu ce jour] : les visioconférences enregistrent
côté serveur (Jitsi : Jibri ; LiveKit : Egress), la diffusion enregistre le
signal de sortie sur des machines dédiées.

**La forme** [conçue ; à instruire dans #1276] :

1. Le navigateur envoie le **son du master** au serveur au fil de l'eau
   (Opus sur WebRTC, par mediasoup).
2. Le serveur prend l'**image à sa source** quand il l'a déjà (une source
   TV qu'il reçoit et ré-encode lui-même, une caméra réseau), sinon il reçoit
   le flux du navigateur (webcam, partage d'écran) par le même SFU.
3. Il écrit avec le **même découpage** (`format`, isomorphe) : segments fMP4
   - index HLS `EVENT`, relus par le même lecteur — couche « qui encode »
     = serveur (point 9 ci-dessous), le reste inchangé.
4. **Accord son / image** : le master a été calculé contre une image
   affichée avec retard dans la page ; le navigateur joint la correspondance
   entre l'horloge de son graphe et l'instant de média de la source (la prise
   navigateur la calcule déjà pour dater ses images) ; visée : une image.
5. Les deux enregistrements coexistent ; la liste des prises dit laquelle
   fait foi.

**Qui a la meilleure qualité, selon la source** [précisé par l'auteur le
2026-12-12] : ce n'est pas la taille (le navigateur encode la HD par la puce
du poste), c'est la génération d'encodage.

| Source                                                  | Meilleure qualité                                                                                         | Référence fiable     |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------- |
| déjà sur le serveur (TV qu'il ré-encode, caméra réseau) | le serveur, par **recopie** sans ré-encodage (point 9 : « aucun : recopie »)                              | le serveur           |
| seulement dans le navigateur (webcam, partage d'écran)  | le **navigateur** : il a l'image brute, le serveur n'en reçoit qu'une copie compressée pour le temps réel | le serveur, en filet |

La prise navigateur d'une source TV est une **seconde** génération (essai
réel du 2026-12-12 : la source ré-encodée par le serveur à 2,5 Mbit/s,
puis par la prise à 0,9 Mbit/s obtenus — qualité jugée « très médiocre »
par l'auteur) : sa qualité se choisit (profils, point 8), et la référence
est la recopie du serveur.

#### Ici, puis dans le core

- **Ici, avant la migration** : le découpage (`format`), le contrat
  `IRecordingTarget`, les adaptateurs mémoire et HTTP, l'adaptateur serveur
  du stockage réseau du banc ; la console enregistre en segments ; les
  prises se relisent en HLS (le lecteur des enregistrements le sait déjà) ;
  le téléchargement recolle un seul MP4. La copie sur le disque du poste
  devient une **option** (Chrome et Edge), plus le chemin par défaut. Ce que
  4d41975 a écrit reste (la liste des prises, le lecteur) ; l'envoi unique
  à l'arrêt est remplacé.
- **Dans le core, après la migration** : adaptateurs fichier / USB et
  S3 / MinIO, enregistreur serveur, caméra permanente, politiques de
  rotation, de conservation et de déclenchement, enregistrement des visios
  (avec mediasoup).

#### Les neuf points, validés par l'auteur le 2026-12-12

1. Les trois couches (source, découpage, support), le découpage dans
   `format`, isomorphe.
2. Les segments fMP4 + index HLS comme **seule** forme d'enregistrement ; un
   seul MP4 seulement sur demande, par recollage.
3. La durée d'un segment : quelques secondes, réglable ; valeur par défaut à
   mesurer (taille de la file, délai de relecture).
4. La file d'attente bornée, sur le disque privé du navigateur si les trois
   navigateurs l'ont (à vérifier d'abord), en mémoire sinon.
5. File pleine : arrêt et refus codé.
6. Le partage ici / dans le core ci-dessus.
7. La copie sur le disque du poste en option, désactivée par défaut.
8. Les profils d'encodage (conférence, TV, scène, compact) : H.264 par
   défaut, AV1 / VP9 en option quand le navigateur sait les encoder, valeurs
   fixées par mesure.
9. Rien n'est interdit, tout est un réglage : couche « qui encode »
   (WebCodecs, serveur, recopie) interchangeable comme les autres ; défauts
   = recommandations mesurées ; limites dites par un refus codé (D11).

#### Ici : trois étapes, chacune finie avant la suivante [ordre décidé par l'auteur le 2026-12-12]

- **3a — le découpage** [livré le 2026-12-12] : un écrivain vers une
  `ISegmentSink` livre ses octets en segments (une seule écriture, comme
  ffmpeg — `hls` en fMP4 sur l'écrivain `mp4` — ou GStreamer) et
  `eventPlaylist` (entrée `@nodefony/media/format`). D'abord une sous-classe
  `Mp4Segmenter` ; puis, à la demande de l'auteur (généricité), le
  découpage est DESCENDU dans le socle `ChunkedMuxer` (`format/core`) :
  tout format par morceaux (WebM demain) l'a sans rien écrire, et
  `Mp4Segmenter` a disparu avant toute publication. `Mp4Muxer` écrit les mêmes octets qu'avant
  (tests de l'écrivain inchangés). Tests : `clientMediaMp4Segment.test.ts` —
  section d'initialisation sans `mehd`, segments `moof` + `mdat` sans
  `mfra`, aucun au-delà de `segmentSeconds`, recollés relus à l'identique
  par la lib et par ffmpeg, manifeste lu par ffmpeg comme une source HLS
  (25 images sur 25).
- **3b — la console envoie les segments pendant la prise** [livré le
  2026-12-12] : entrée `@nodefony/media/record` — `segmentRecorder` (file
  bornée, réessais, refus codés), `IRecordingTarget` et `httpTarget`,
  l'organisation des objets en RÉGLAGE (`IRecordingLayout` ; `hlsLayout`
  par défaut : HLS + fMP4 ; HLS + MPEG-TS, DASH + WebM, un dossier sans
  index s'ajoutent sans toucher à l'enregistreur) ; `createMp4Capture`
  accepte une `ISegmentSink` ; dépôt côté serveur `PUT
…/recordings/{nom}/{objet}` (une route de l'application) ; la console envoie pendant
  la prise, copie sur le poste en option (désactivée par défaut, point 7).
  Coût par segment constant, quelle que soit la durée : aucune allocation
  par échantillon pour les bornes, une copie par segment, file à indice,
  index tenu au fil de l'eau (`EventPlaylist`) et rendu une fois au départ.
  Reste propre au format HLS `EVENT` : le manifeste entier est redéposé
  après chaque segment (sa taille croît avec la durée) — la rotation
  (politique de D17) le borne pour une caméra permanente.
- **3c — `#enregistrements` relit ces prises** [livré le 2026-12-12] :
  chaque enregistrement découpé (un dossier) se regarde en HLS, PENDANT la
  prise aussi (`GET …/recordings/{nom}/{objet}` : adresses relatives du
  manifeste ; manifeste revalidé, segments immuables), se télécharge en UN
  MP4 recollé au fil de l'eau par le Pi (`GET …/recordings/{nom}`, taille
  connue d'avance, un objet ouvert à la fois, au rythme du lecteur) et
  s'efface (`DELETE`). Le contenu du manifeste ne désigne jamais un autre
  chemin du disque (noms validés). Le dépôt d'un objet ne relit plus le
  dossier dans le cas courant (dépôt optimiste ; dossier relu seulement sur
  refus) : coût constant, quelle que soit la durée. Banc Chrome :
  `<nodefony-player>` (hls.js) joue la prise malgré sa piste texte ; les
  sous-titres ne s'affichent pas en HLS (le WebVTT viendra plus tard,
  décision de l'auteur) — ils restent dans le MP4 téléchargé. À vérifier en
  vrai : l'effacement d'un DOSSIER par `/fs/rm/` [NV].
  Premier essai réel (2026-12-12) : l'image s'est tue ≈ 90 s pendant la
  prise (onglet caché ou machine saturée) ; les segments se mesurant sur la
  seule vidéo, plus rien n'est parti et la lecture en direct s'est figée.
  Corrigé dans le socle (`ChunkedMuxer`) : au-delà de `PILOT_SILENCE` ×
  `chunkSeconds` sans échantillon vidéo, morceaux et segments avancent sur
  les autres pistes (le son), ouverts sans point d'accès jusqu'au retour de
  l'image — test : 15 s de vidéo muette, segments continus et bornés.
  Deuxième essai réel (2026-12-12, deux fenêtres) : la source a donné
  quelques images éparses, chacune tenue jusqu'à la suivante (une de
  72,6 s) ; les segments mesurés sur `dts + durée` annonçaient 12 à 18 s
  pour 1 s de son (RFC 8216 §4.3.3.1 violé), et des segments sans image
  figeaient la lecture (MSE ne joue un passage que si chaque piste y a des
  données), hls.js revenant au début. Corrigé à deux niveaux : la prise ne
  laisse plus la vidéo se taire (`HOLD_S` = 0,5 s : dernière image répétée
  au battement du son, `repeatedFrames`, « image figée » dans la console) ;
  le socle mesure les segments sur l'AVANCÉE (plus récent instant reçu),
  contigus, et coupe un morceau sans image clé à `segmentSeconds` +
  `SEGMENT_SLACK`. Banc Chrome « source qui CALE » : pause de 4 s, relue
  par hls.js jusqu'au bout, aucune image de plus de 0,6 s.
  Le `levelLoadError` du premier essai : le stockage ne remplace pas un
  fichier, le manifeste y était effacé puis redéposé à chaque segment — un
  lecteur qui le relisait entre les deux recevait un 404 (RFC 8216 §6.2.1
  veut un changement atomique). Ici, l'application tient le manifeste en
  mémoire pendant la prise et le sert elle-même ; le stockage n'en reçoit
  une copie qu'au premier segment, toutes les 30 s et à la fin. Comparé au
  muxer HLS de ffmpeg (`libavformat/hlsenc.c`, lu le 2026-12-12) : même
  mesure des segments (entre deux coupures, `pkt->pts - vs->end_pts`) ;
  rien n'y est prévu pour une vidéo qui se tait (la répétition d'image est
  laissée à l'étage d'encodage, `-fps_mode cfr`) — comme ici, où elle est
  dans `web/capture`, pas dans l'écrivain.
  Troisième essai réel (2026-12-12, 17h10) : manifeste tenu par
  l'application, servi en 1-3 ms, sans trou. Mais à 56 s le direct source
  s'est bloqué (perte du flux), l'application l'a relancé, ses manifestes
  ont répondu 404 le temps de la relance : hls.js, qui ne réessaie jamais
  un 4xx, a lâché la source, débranchée de la prise (`setVideo(null)`) —
  plus aucune image ensuite. Corrigé : un direct relancé répond 503
  (réessayé, `playlistLoadPolicy` ~15 s), et une source débranchée garde sa
  dernière image, répétée jusqu'à l'arrêt : la piste vidéo ne finit plus
  avant le son (elle finissait au retrait). Bancs : « source qui CALE, puis
  TOMBE » (prise en segments relue jusqu'au bout), « direct relancé ».
  **Worker d'encodage** (2026-12-12, demandé par l'auteur) : l'encodage et
  l'écriture d'une prise passent dans un Worker (`encode.worker.ts`) ; le
  cœur (`encoder.ts`) est le MÊME sur place (`worker: false`, repli
  silencieux si le Worker ne démarre pas, `encoding` le dit). Le son va du
  processeur au Worker par un canal direct ; l'image est transférée (la
  poignée, pas les pixels). La page garde la PRISE des images et leur
  datation (une `<video>` n'existe que là) et la cible. Pas de WASM : les
  encodeurs sont ceux du navigateur (puce vidéo), l'écrivain ne fait que
  ranger des octets. Mesuré au banc (Chrome, Mac, 640×360) : la prise
  coûtait déjà peu au fil principal (de l'ordre de 1 %) ; le Worker libère
  ce peu, mais sous un fil principal bloqué l'image perd PAREIL dans les deux
  modes, puisque sa prise y reste. Le gain attendu est sur les machines
  faibles et les grandes images [NV, Pi et 1080p non mesurés] ; l'onglet
  caché ne se règle qu'en décodant la source dans le Worker (étape 2, à
  concevoir).

### D18 — L'horloge de la régie : une grille d'images battue par la carte son [validé par l'auteur le 2026-12-17 ; amendé le même jour d'après la revue critique (revue-d18-horloge-2026-12-17.md, 13 points) ; banc écrit, à refaire sur le contexte de la console ; le reste conçu]

**Le besoin** [exprimé par l'auteur le 2026-12-17]. La tranche d'un fichier
(D16, étape 4, 8055812) a une **SORTIE CALÉE** : l'AUTO de retour part à temps
pour finir **sur la dernière image** du fichier. Écrite d'abord avec un
minuteur de la page, elle a amené la vraie question : quelle horloge est le
maître du temps, sachant qu'en audiovisuel c'est l'image, et que la lumière et
le son ont leurs protocoles ? L'heure doit se lire à la milliseconde, et la
console doit dire d'où elle vient. La veille est rangée à part : `veille-horloge-2026-12-17.md`.

#### L'état de départ [code lu le 2026-12-17]

| Horloge                                    | Ce qui la fait avancer            | Qui la lit aujourd'hui                                                                                                                                                                                                                         |
| ------------------------------------------ | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **carte son** (`AudioContext.currentTime`) | le quartz de l'appareil de sortie | tout le son ; l'image d'un fichier (D15 : `clock: timeAt(graphTimeAt(ctx, perf))`) ; la prise MP4 (`graphTimeAt`, asservissement époque → prise toutes les `CLOCK_MS` = 1 s, `capture.ts`) ; le son décodé d'un direct (`play(atContextTime)`) |
| **système** (`performance.now()`, époque)  | l'horloge de l'ordinateur         | le **mélangeur d'images** et son **Switcher** (`mixer.worker.ts` : `now = timeOrigin + performance.now()`) ; les minuteurs de la page (la sortie calée de 8055812)                                                                             |
| **chaque source en direct**                | son capteur, son émetteur         | sa cadence propre ; le mélangeur la ramène à sa grille (une image au plus par case, `core.ts`)                                                                                                                                                 |
| **le fichier**                             | aucune : des dates                | `mdhd`/`tkhd`, liste d'édition `elst` (ISO/IEC 14496-12) ; le lecteur les pose sur l'horloge qu'on lui donne                                                                                                                                   |

Trois coutures en découlent :

1. Le Switcher annonce « l'horloge du contexte audio dans la console » ; le
   Worker lui donne l'horloge **système**. Image et son ne sont pas sur la
   même horloge : une durée d'AUTO, un instant de transition, dérivent de
   l'écart entre les deux quartz.
2. Le son qui suit l'image (`follow.ts`) reçoit un gain **à chaque message
   d'état** : il suit avec le retard et la gigue du passage Worker → page →
   fil audio, jamais à l'échantillon.
3. Un geste « à tel instant » (la sortie calée) n'existe pas : seul un
   minuteur de la page peut le déclencher — en retard sous charge, bridé dans
   un onglet caché [NV, à mesurer], et lancé même quand le son est arrêté.

#### Comment font les autres [veille du 2026-12-17]

| Monde                                                            | Qui est maître                                                                                       | Comment le reste suit                                                                                                                                                                                        |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| broadcast (ATEM, Ross, consoles de car)                          | une **référence de maison** : black burst / tri-level, aujourd'hui PTP (SMPTE ST 2059-2, ST 2110-10) | les mélangeurs ont une entrée Ref ; le son est **dérivé** de la référence vidéo (AES11, ITU-R BS.2032) : 1 920 échantillons par image à 48 kHz en 25 i/s ; ce qui n'est pas calé passe par un **frame sync** |
| consoles et réseaux audio (Yamaha CL, Lawo, Dante, AES67, Milan) | word clock, ou **PTP** (IEEE 1588 ; gPTP 802.1AS en AVB)                                             | chaque appareil cale le quartz de sa carte son ; il affiche sa source et son état                                                                                                                            |
| logiciels de régie (vMix, OBS)                                   | l'horloge de l'**ordinateur**                                                                        | les cartes son qui dérivent sont **rééchantillonnées**                                                                                                                                                       |
| lecteurs (ffplay, GStreamer)                                     | la **sortie audio**                                                                                  | les images sont sautées ou tenues pour suivre le son                                                                                                                                                         |
| spectacle (grandMA, QLab)                                        | un **timecode** donne la **position** (LTC SMPTE 12M, MTC, ArtTimeCode, OSC)                         | les consoles lumière déclenchent sur le timecode ; QLab émet le LTC **par la même carte son** que le son                                                                                                     |

La leçon : la synchro a **deux étages**, que tout le métier sépare. La
**cadence** (à quelle vitesse bat le temps) vient d'une source ; la
**position** (où en est le spectacle, hh:mm:ss:ii) d'une autre. L'intuition
« la vidéo est maître » est celle du broadcast, où la référence de maison est
un signal vidéo ; elle est respectée ici par la position, comptée en images.

#### Pourquoi la carte son bat la cadence, ici

1. **Une page ne reçoit aucune référence** : ni black burst, ni PTP, ni UDP.
   Ses deux oscillateurs, le quartz de la carte son et l'horloge système, ne
   se règlent ni l'un ni l'autre.
2. **Le quartz de la carte son est ce qui sort et ce qui s'enregistre** : le
   son du programme et celui de la prise en sont faits, échantillon par
   échantillon. Le prendre pour maître ne demande **aucun rééchantillonnage**.
   Prendre l'horloge système (façon vMix) obligerait à rééchantillonner
   **tout** le son en continu — un traitement de plus, sur le Pi aussi.
3. **Il n'oblige à rien d'autre** : les sources en direct ont déjà leur
   frame sync (le mélangeur, une image par case) ; le fichier est déjà posé
   sur le son (D15). (Une première version disait « il s'arrête quand le son
   s'arrête, rien ne part à l'heure sur un programme muet » : contredit par
   la roue libre du point 2, retiré — voir « Le temps de régie ».)
4. **C'est la porte de la référence d'une salle** : une interface Dante, AES67
   ou Milan cale le quartz de sa carte son sur le PTP de la salle. La régie
   devient alors calée sur la maison **sans changer une ligne**.
5. **Déplacer une image ne s'entend pas** : c'est ce que fait un frame sync en
   broadcast, et ce que fait déjà le mélangeur (une image par case de sa
   grille).

#### La décision

1. **L'oscillateur de la régie est la carte son** ; l'instant de la régie
   est le **temps de régie** défini plus bas (continu, jamais en arrière),
   battu par le quartz de la carte son. Les **cases du timecode** s'en
   déduisent par une formule entière, pour toute cadence `num/den` :
   case = `floor(échantillons × num / (den × sampleRate))` — 1 920
   échantillons par image à 48 kHz en 25 i/s, 1 764 à 44,1 kHz ; aucune
   séquence codée en dur (celle de 8 008 pour 5 images ne vaut qu'à 48 kHz en
   29,97 i/s). La **grille de sortie** du mélangeur est une autre chose (voir
   « Deux grilles »).
2. **Trois états, le vocabulaire des horloges asservies** (Locked,
   Holdover, Freerun des équipementiers ; IEEE 1588 ne définit, lui, que des
   états de port) : **CALÉE** (l'horloge audio
   avance, la correspondance est fraîche) ; **RECALAGE** (correspondance
   reprise après un saut : sortie changée, reprise du contexte) ; **ROUE
   LIBRE** (contexte suspendu ou fermé : le temps de régie continue sur
   l'horloge système **multipliée par la pente apprise** — un maintien, pas
   l'horloge brute —, comme un mélangeur qui perd sa Ref In, et se recale au
   retour du son). Un passage d'un état à l'autre est **journalisé**. Un
   **calage** du rendu (quelques ms) n'est **pas** un état : il est compté
   (voir « L'asservissement »).
3. **Un seul échantillonneur, `IRegieClock`** : il relève l'horloge audio
   et publie la correspondance (instant système ↔ temps de régie) ; le
   **mélangeur**, la **prise** et les **sources** la lisent toutes. Il
   remplace le minuteur propre de la prise (`capture.ts`, `setInterval` de
   `CLOCK_MS`) et les appels à `getOutputTimestamp` faits à chaque image
   (`graphTimeAt` depuis `video.ts` et `source.ts`). Le Worker reçoit la
   correspondance **une fois par seconde** et en déduit le temps de régie à
   chaque tic. Les règles (sauter ou glisser) sont dans « L'asservissement ».
   Le Switcher reçoit enfin l'horloge que son en-tête annonce.
   **Amendé le 2026-12-19 — le flux de sortie qui se remplit.** Au démarrage
   (et à un changement de sortie), Chrome annonce déjà la latence finale
   (`outputLatency`) alors que l'écart réel `currentTime` − `contextTime`
   monte encore. Mesuré au Mac, casque Bluetooth : 240 ms annoncées dès
   200 ms, écart réel 8 → 107 → 205 → 249 ms en 400 ms, stable ensuite
   (248 ms pour 242 + 6 annoncées ; haut-parleurs du Mac : 23,6 pour
   18 + 5,3). Un relevé fait là, gardé une période, poussait l'image d'un
   fichier jusqu'à 200 ms trop tôt (médiane −152 ms ; le banc
   `clientMediaContainerChrome` rougissait sur une sortie Bluetooth). Le
   relevé compare désormais l'écart MESURÉ à l'ANNONCÉ : d'accord à un
   paquet près (`baseLatency` + 5 ms), l'annoncé, lisse ; sinon le mesuré,
   juste au paquet près, et un relevé `WARM_MS` (50 ms) plus tard jusqu'à
   l'accord. Un désaccord qui dure une période (1 s) n'est plus un
   remplissage : un navigateur qui n'annonce pas `outputLatency` (ou mal)
   reste sur le mesuré, relevé à la période normale. Après : médiane +2,7 ms, de −5,3 à +8 ms, sortie Bluetooth.
   Reste hors de ce relevé, par définition : l'image est datée par le son
   CALCULÉ ; la montrer quand le son est ENTENDU (250 ms plus tard en
   Bluetooth) est le rôle de la sortie qui présente — chantier des sorties.
4. **Des gestes datés** : `cut(at)`, `auto(at)` (en secondes de régie),
   exécutés **dans le Worker** (le banc : un minuteur de page ne tient pas).
   La position d'une transition se calcule depuis **l'instant de la case**
   servie, jamais depuis l'instant brut du tic ni le tic précédent : un tic en
   retard tombe à la bonne place, et les images sont reproductibles en test.
   Le geste prend effet sur la **première case** ≥ `at` (la coupe tombe
   entre deux images, comme au point de commutation du broadcast, SMPTE RP 168
   [NV]). Un geste daté est **armé** (état distinct d'un AUTO qui joue),
   nommé, et s'annule ; un geste à la main reste immédiat. Règles dans « Les
   gestes datés ».
5. **Le son qui suit l'image, programmé** : pour un geste daté, la courbe de
   gain de chaque tranche qui suit (`afvGainIn`, puissance constante) est
   **posée d'avance** sur ses `AudioParam`, de `at` à `at + durée` :
   le son bascule à l'échantillon, au même instant que l'image. Le levier
   tiré à la main garde le suivi par messages. Ses conflits (mute, fondu au
   noir, suivi par messages) sont réglés dans « Le son qui suit, programmé ».
6. **Le fichier sur la régie** : son temps de média se pose sur la régie par
   une **ancre** (`play(atContextTime)`, reprise à chaque lecture, pause,
   saut). Sa **fin de présentation** est la date de la dernière image affichée
   **plus sa durée** (pas la dernière décodée : images B, cadence variable,
   `elst`). **SORTIE CALÉE** = `auto(fin − durée de l'AUTO)` ; **LANCER** =
   `play(at)` à l'instant de la coupe. La sortie calée de 8055812 (minuteur
   de la page) est remplacée.
7. **Le temps de la régie se lit en timecode** (hh:mm:ss:ii, SMPTE 12M) :
   origine au départ du son, à l'heure du jour, ou reçue d'un timecode — un
   réglage. Le « drop frame » (29,97 et 59,94 i/s : on saute les **numéros**
   00 et 01 chaque minute, sauf toutes les dix) ne touche **que
   l'affichage**, jamais les cases [NV, texte de 12M non relu]. Cadences
   couvertes par la formule du point 1 : 23,976, 24, 25, 29,97, 30, 50, 59,94, 60.
8. **Le timecode en sortie**, pour que la lumière suive la régie : **LTC**
   sur une voie de la **même** sortie que le programme (jamais une seconde
   carte son : un second quartz) ; deux façons à comparer au banc (même calcul
   autrement) — un worklet qui l'écrit bloc par bloc, ou le signal **préparé
   hors du fil audio** une seconde à l'avance et joué par des
   `AudioBufferSourceNode` programmés (`start(at)` : zéro JavaScript dans le
   fil audio, calé à l'échantillon) ; **MTC** par Web MIDI
   (`send(octets, instant)` daté, octets dans un `Uint8Array` réutilisé ; le
   récepteur a deux images de retard, à compenser ; MTC ne code que 24, 25,
   29,97 DF et 30 i/s), là où le navigateur l'offre ;
   **ArtTimeCode** et **OSC** (timetags) par le **serveur**, la page ne
   parlant pas UDP — à l'image près, pas à la milliseconde (WebSocket puis
   UDP). sACN n'a pas de timecode (son paquet de synchro n'en est pas un) :
   retiré de la liste.
9. **Le timecode en entrée** (LTC sur une entrée audio, MTC) donne la
   **position**, jamais la cadence : la régie se recale sur lui (« jam ») et le
   tient sur son quartz pendant une coupure (**MAINTIEN**, le « holdover »
   des horloges asservies) ; perdu au-delà d'un délai, elle le dit.
10. **Un réglage, pas un interdit** : l'horloge de la régie est une interface
    (`IRegieClock`, nom provisoire). Par défaut la carte son ; l'horloge
    système reste possible (une régie d'images sans son), en sachant qu'alors
    le son n'est **pas** rééchantillonné et que la prise dérive de l'écart
    des quartz — dit à l'écran.

#### Les précisions de conception [amendement du 2026-12-17, d'après la revue critique]

La revue (`revue-d18-horloge-2026-12-17.md`) valide le choix central et
relève ce qui manquait pour coder sans se contredire. Chaque point ci-dessous
répond à un point de sa liste F.

**Le temps de régie** (F1). C'est **le temps du contexte audio plus un
décalage** : `régie = contexte + décalage`. Il est **continu et ne recule
jamais**.

- Contexte suspendu : la régie passe en ROUE LIBRE (maintien sur la pente
  apprise) ; à la reprise, le **décalage** est recalé pour que la régie
  reprenne là où le maintien l'a menée — le timecode ne recule pas, le saut
  du temps du contexte est absorbé par le décalage et **journalisé**.
- Aujourd'hui `graphTimeAt` (`engine/clock.ts`) extrapole depuis le dernier
  `performanceTime` : contexte suspendu, il avance, puis recule de la durée de
  la suspension à la reprise. `IRegieClock` le remplace sur ce point.
- Un geste daté qui tombe en ROUE LIBRE **s'exécute** (l'image a sa propre
  vie) et est **journalisé** ; le son, lui, ne joue pas : c'est dit.
- Les courbes déjà posées sur des `AudioParam` (en temps de contexte)
  deviennent fausses après une suspension : elles sont **annulées et
  reposées** au recalage.
- La **prise** reste sur le temps du contexte (le son enregistré est ce que
  la carte a produit) ; une suspension y fait un trou, marqué au journal par
  son timecode de régie. [À confirmer à l'étape 2a, bancs de prise verts.]

**Deux grilles** (F2). La revue a trouvé une contradiction : le point 1
déduisait « la grille » de la carte son, alors que le mélangeur cale sa
grille sur **la source qui mène** (`core.ts` : `cellOf`, `anchor`, recalage
quand l'horloge reprend la main). Ce sont deux choses, et on garde les deux :

- les **cases du timecode**, fixes, sur le temps de régie (point 1) ;
- les **cases de sortie** du mélangeur, dont la **phase flotte** : calée sur
  la source qui mène (latence nulle, accord son/image de la source) ; une
  grille de sortie fixe retarderait l'image de 0 à 40 ms.
- **Correspondance** : le timecode d'une image de sortie est la case de
  régie **la plus proche** (± ½ image). Un fichier lancé par un geste daté
  part sur une **frontière de case** : les deux grilles coïncident.
- On ne promet pas « la case exacte » à une source **en direct** qui mène :
  elle est à ½ image près.
- **Le tic est phasé** sur les cases (aujourd'hui `next = host.now()` à la
  création, phase arbitraire) ; la position `p` d'une transition se calcule
  à l'**instant de la case** (arrondi, comme `cellOf`), pas à l'instant brut
  du tic : sinon un tic à 19,9999 donne `p = 0,9999` et la transition finit
  une image trop tard une fois sur deux.

**L'asservissement** (F4). Un **calage** du rendu audio (des blocs non
calculés à temps) est une perte réelle de temps audio : la correspondance
**saute**, elle ne glisse pas.

- **Glisser** : seulement pour le bruit du relevé et la dérive des quartz
  (moins d'une ms) — un filtre passe-bas sur le décalage.
- **Sauter** : si l'écart à la prédiction dépasse `max(3 ms, 4 σ)` du bruit
  mesuré, sur deux relevés. Dans le Worker, le temps de régie **ne recule
  jamais** : il est tenu jusqu'à ce que la prédiction le rattrape (un tic
  prolongé, une image répétée — comme un frame sync).
- **Compter, pas inonder** : un calage incrémente un compteur (« calages :
  n/min, total ms ») ; état RECALAGE et ligne de journal seulement au-delà
  d'une période (40 ms), ou sur changement d'état ou de sortie. Sans cela, le
  journal serait inondé (sur Pi 3, 30 à 140 coupures par fenêtre, M1 de
  `0036-media-console-performance-pi.md`).
- **Voir vite** : relevé une fois par seconde, un calage serait vu jusqu'à
  1 s en retard. Parade sans allocation : la page compare `currentTime` à la
  prédiction à chaque image qu'elle traite déjà, et relève aussitôt si
  l'écart dépasse un tampon.
- **Seuils chiffrés** d'après le banc refait (bruit du relevé publié).

**Les gestes datés** (F6). Aujourd'hui `auto(now)` pose `#auto` : armer un
AUTO futur rendrait `state.auto` vrai dès l'armement, bloquerait le levier
et refuserait tout autre AUTO (`switcher.ts`). Donc :

- un état **armé**, distinct d'un AUTO qui joue, avec sa **cible nommée** (la
  sortie calée revient vers une source précise, pas vers « le PRÊT du
  moment ») ;
- la **prise** (le moment où la source passe au programme) est datée
  `at + durée`, pas l'instant du tic ;
- **les conflits, tranchés** : une coupe ou un AUTO à la main avant
  l'échéance **désarme** le geste (journalisé) ; un changement du PRÊT ne
  change pas la cible nommée ; un changement de durée pendant l'armement
  recalcule `atS` pour la sortie calée (la fin reste sur la dernière image) ;
- file des gestes armés **bornée** (8), vidée à l'arrêt.

**Le son qui suit, programmé** (F7). Aujourd'hui l'AFV et le mute agissent
sur le **même** gain (`ChannelStrip.ts` : `mute` et `afv` font
`rampTo(gate.gain, …)`), et `setValueCurveAtTime` interdit tout autre
événement dans son intervalle. **Amendé le 2026-12-19** d'après la relecture
de la conception (validé par l'auteur) :

- **deux gains, deux rôles** : le `gate` porte le **mute seul** (inchangé) ;
  un **gain AFV** à lui, entre le fader et le mute, porte la part de l'image
  **× (1 − noir)** en **une seule courbe calculée par la lib** — et non plus
  deux gains en série (AFV, noir). Sans état à chaque image (critère 7), le
  noir n'aurait plus de messages pour mener un second gain ; une courbe
  produit n'automatise qu'un paramètre par tranche et ne peut pas faire de
  bosse (deux rampes simultanées, l'une vers 1, l'autre vers 0 : ≈ −12 dB
  au milieu) ;
- le gain AFV est créé quand la tranche **se met à suivre** l'image (pas au
  premier geste) ; une tranche qui ne suit pas n'en a pas : à gain 1 sans
  automation, Chromium copie le bloc (`GainHandler::Process`), ≈ 4 µs par
  bloc au Pi 3 [estimé d'après M2] ;
- **pour tout AUTO et tout fondu au noir**, armés ou à la main : l'état porte
  l'instant et la position de départ de l'AUTO et du noir ; la courbe se
  pose à leur départ ; le suivi par messages (`follow.ts`) ne reste que pour
  le levier tiré à la main ;
- **un seul `Float32Array(65)` de travail**, rempli à chaque pose sur la
  fenêtre `[max(départ, maintenant), fin]`, premier point = la valeur du
  moment : il couvre le départ en retard, l'AUTO parti d'un levier à
  mi-course, le passage par le noir, le produit avec le noir, la courbe
  tronquée par une coupe ; le navigateur copie la courbe — aucune allocation
  côté lib par geste (65 points : erreur ≈ −82 dB) ;
- **règles de pose** : jamais une courbe dans le passé (Chromium la décale
  entière, d'autres moteurs y entrent au milieu) ; jamais un événement passé
  devant une courbe future (le paramètre passerait en calcul par
  échantillon pendant toute l'attente) ; rien sur un gain qui ne change pas ;
  seule la **tête de file** des gestes armés est posée ;
- **annuler** une courbe sans `cancelAndHoldAtTime` (absent de Firefox,
  défaut Chromium déjà signalé) : `cancelScheduledValues(départ de la
courbe)`, puis, si elle est partie, `setValueAtTime(valeur calculée,
maintenant)` et une rampe qui converge (la timeline se vide) ;
- **dans l'ordre** : (1) les champs de l'état, l'émission par image gardée ;
  (2) le son programmé sur ces champs ; (3) la fin de l'émission par image
  (critère 7 : la page calcule la position ; la T-bar par une transition CSS,
  pas `requestAnimationFrame`).

**Amendé le 2026-12-20** d'après la relecture de la conception détaillée
(Fable : « tient, cinq corrections » ; décisions validées par l'auteur à
titre provisoire le 2026-12-20, puis **définitivement le 2026-12-21**, sur
leur explication écrite, sans la démonstration en direct ; elles sont
dans le skill, `references/pieges.md`, pour qui cherche un défaut) :

- **une seule recette de pose**, au lieu de l'annulation ci-dessus :
  `cancelScheduledValues(0)`, `setValueAtTime(v, maintenant)` où `v` est
  la valeur CALCULÉE par la lib (ancre, rampe `cible + (départ − cible)·
exp(−t/τ)`, ou interpolation de sa copie de la courbe — jamais
  `param.value` : Firefox rend la valeur par défaut d'une timeline vidée
  [NV]), puis la courbe ou `setTargetAtTime` ; le premier point de la
  courbe est la valeur qu'aura le gain à son départ ; ni
  `cancelAndHoldAtTime` ni `rampTo` (`web/console/afv.ts`, `createAfv`) ;
- **horizon de pose : 2 s** (`AFV_HORIZON_S`). La règle « jamais un
  événement passé devant une courbe future » devient « jamais plus de
  2 s » : un geste armé n'est posé que 2 s avant son départ, par UN
  minuteur de page pour tout le suivi (il couvre le bridage à 1/s d'un
  onglet caché) ; un mouvement en cours qui chevauche un AUTO armé : une
  courbe sur l'union. Minuteur manqué : l'état du départ pose la courbe
  depuis maintenant + avance (juste, plus à l'échantillon) ;
- **limite** : une coupe armée qui tombe pendant un mouvement n'est pas
  posée d'avance (une marche ne tient pas dans 65 points) ; l'état de son
  départ la fait ;
- **limite** : une courbe interrompue en route (une coupe pendant un AUTO)
  laisse une marche d'au plus pente × avance / 2 (≈ 0,8 % pour un AUTO
  d'une seconde), le rendu étant en avance de `currentTime` ;
- **avance** `max(20 ms, baseLatency + 256 / sampleRate)` (`afvLead`) ;
  les gestes armés n'en ont pas besoin ;
- **conversion par le décalage** `off` de `createRegie` (`IRegie.offsetS`,
  NaN en roue libre) : un calage fait sauter la droite sans toucher
  `off`, les courbes restent justes ; recalage sur `regie.onState`, pas
  `onLine` (qui reposerait chaque courbe une fois par seconde) ;
- **une signature pour tout le suivi** (sources, levier hors AUTO,
  départs, durée, tête armée, décalage) et une génération ; par tranche,
  la génération appliquée et le dernier gain tenu ; une tranche absente
  n'est pas marquée ; une tranche qui ne suit pas n'est jamais touchée ;
- **le nœud AFV est débranché** quand il revient au repos à 1 (décision
  de l'auteur, définitive le 2026-12-21 : conforme à « une tranche qui ne suit pas n'en a
  pas », et la tranche à l'antenne ne paie rien) ; la banque WebAssembly
  porte l'AFV sur le gain de sortie de l'emplacement (aucun nœud).
- **à mesurer au banc navigateur** : Firefox (valeur après
  `cancelScheduledValues`), Safari (`baseLatency`).
- **mesuré dans Chrome 159 macOS le 2026-12-20** (`tests/afvChrome.mts`,
  moteur audio de Chrome hors ligne, à l'échantillon) : courbe d'AUTO 65
  points 7,5·10⁻⁵ de la cible ; coupe pendant la courbe : marche 0,023
  (borne pente × LEAD / 2), trajectoire calculée = rendue à 4·10⁻⁵ ; courbe
  future après une courbe finie : tenue exacte ; coupe armée : rampe à
  2·10⁻⁷ du calcul ; départ demandé dans le passé : repoussé, sans marche
  (7·10⁻⁵) ; 2 000 reposes (AUTO de 0,5 s interrompus, coupes) : timeline
  bornée (213 s rendues en 0,3 s), marche max 0,030 pour 0,031 permis,
  calcul = rendu à 4·10⁻⁵. Coût (Mac i9, 64 tranches) : gain tenu +0,46 µs
  par bloc et par tranche, courbe en cours +0,78 µs ; au repos, nœud
  débranché, rien. **La borne vaut pour toute trajectoire** : une rampe de
  coupe (τ = 10 ms) interrompue dans ses premières 10 ms a une pente de
  Δ/τ·e^(−t/τ), la marche peut y dépasser celle d'un AUTO — mesuré
  jusqu'à 0,16 avec des gestes toutes les 10 ms, cas sans réalité de régie.

**Deux lectures de la même horloge, et les sorties** (F8).

- La **trame calculée** (ce que le graphe produit : prise, `AudioParam`) et
  la **trame entendue** (calculée + latences : sortie d'image, MTC, écart
  affiché) sont nommées et jamais mêlées.
- `outputLatency` est lu **avec garde** (absent, il rend aujourd'hui NaN dans
  `graphTimeAt`), au même relevé que le couple horodaté, pour éviter une
  marche fantôme.
- `statechange` et `sinkchange` du contexte déclenchent un recalage ;
  écouteurs retirés à la fermeture.
- **Sortie Bluetooth** : le `sampleRate` du contexte ne change pas (le
  navigateur rééchantillonne), `outputLatency` change : la trame entendue
  suit.
- **Plusieurs sorties son** : les bus secondaires (`AudioOutputs.ts` :
  `MediaStreamAudioDestinationNode` → `<audio>` → `setSinkId`) ont un
  autre quartz ; ils ne sont **pas** à l'échantillon, c'est dit à l'écran.
  Le LTC va sur la sortie principale seulement. Sur Mac, un périphérique
  agrégé (une seule horloge maître) est la piste à essayer.
- **Sources en direct** : un **retard son/image réglable par source**
  (toute régie en a un).
- **Époque page / Worker** : tout repose sur l'égalité des deux
  `timeOrigin` ; à mesurer (Chrome, Safari, Pi) par aller-retour de
  messages, étalonnée si l'écart dépasse 1 ms.

**Onglet caché** (F9). Le Worker bat (mesuré, Chrome Mac), le **son** et
**l'état** tiennent ; mais **l'image d'un fichier** est cadencée par un
minuteur de la page (`video.ts`), bridé à 1 par seconde caché. Une régie se
tient onglet **visible** ; caché, l'écran l'avertit. Le bridage « une fois
par minute » du banc ne vaut que pour une page **muette** (Chrome en exempte
une page qui joue du son [NV]).

**Performance et mémoire** (revue, G). Aucun coût par image ni par bloc
n'est ajouté ; la D18 en retire :

- le chemin chaud lit la correspondance en cache (une multiplication, une
  addition) : plus aucun `getOutputTimestamp` par image (il rend un objet
  neuf à chaque appel) ;
- pendant une transition, le mélangeur n'envoie plus 25 états par seconde
  (un objet, une enveloppe, un clone, un `rampTo` par tranche) mais **deux
  par geste** (armement, prise) ; la page calcule `p` elle-même ;
- texte du timecode formé **une fois par seconde**, jamais par image ;
  `Date.now()` au plus une fois par seconde ;
- tout ce qui est armé est **rendu** : minuteur de l'échantillonneur,
  écouteurs `statechange`/`sinkchange`, gestes armés, courbes posées,
  messages MIDI programmés, nœud LTC, écouteurs de la seconde fenêtre ;
  files bornées (gestes 8, journal 256) ;
- le timecode « à l'image » à l'écran : une bande de 25 valeurs déplacée en
  `steps(25)`, rephasée chaque seconde — à confirmer dans l'application
  réelle et sur le kiosque du Pi ; la lib offre la granularité (image ou
  seconde), l'application choisit.

#### La voir : d'où vient l'horloge, à la milliseconde

Ce que les autres affichent [veille] : Lawo, une couleur par **source**
(PTP, word clock, recherche, interne) ; Dante, le **rôle** (Leader,
Follower), l'**alerte avant la perte** (orange) et un **journal** ; le PTP,
l'**état** (Locked, Holdover, Freerun) ; vMix, les **images perdues par
étage** (source, rendu) et le temps de rendu en ms ; grandMA3, la **source**
du timecode (externe ou générateur) en couleur. L'ATEM n'affiche pas le
verrouillage de sa référence : un manque, pas un modèle.

**Où la montrer** [proposé le 2026-12-17, à essayer sur une maquette ; maquette
`horloge-regie.html` (2026-12-19) : le fil de temps et sa fenêtre,
validée par l'auteur le 2026-12-19 ; FAIT le 2026-12-19 dans la console :
`ConsoleClock.svelte`, `consoleClock.ts` — la fenêtre est sa propre
documentation (chaque élément expliqué au survol, au doigt ou au clavier,
chiffres lus des constantes de la lib) ; alarmes : ROUE LIBRE (le son pris au
moins une fois, hors veille voulue), RECALAGE hors échauffement, calages à
partir de 3 par minute, tenues 3 s, acquittables ; le frame sync par source
vient de `IMixerStats.sources`. Pas encore : l'écart son/image (banc
« sync », D19), le prochain geste daté (étape 3), le lien du journal vers
la prise, la tuile HORLOGE du multiviewer (étape « écrans »)].
Le besoin (2026-12-17) : plusieurs écrans, comme une régie — les tranches sur
l'un, le master image complet sur un autre, en plein écran. Une régie n'a pas UNE horloge : il y en a une
au-dessus du multiviewer et une à la console son. Les multiviewers en font
une tuile : Ross règle une horloge et un timecode hh:mm:ss:ff, en place et en
taille, sur son multiviewer [V,
https://help.rossvideo.com/carbonite-01/Tasks/Setup/Video/MVClock-Setup.html] ;
Kaleido-X sépare « horloges » et « alarmes », avec anti-rebond, suppression
et alarmes globales [V, table des matières du manuel v13.2.0] ; l'ATEM
Constellation pose sur chaque vue un cadre de tally, un nom et des vumètres,
et a un générateur de timecode interne, entrée et sortie XLR [V, fiches
techniques]. D'où :

- **L'horloge est sur chaque écran de la régie, d'UNE seule source.**
  - **Écran des tranches** (la console) : un **fil de temps** dans la barre du
    haut, à côté de « le son tourne » — il y reste quand on fait défiler les
    tranches, et c'est là que vit l'état de la session :
    `● carte son 48 kHz · CALÉE   00:12:34:17`. Clic : la fenêtre de détail.
  - **Écran du master image en plein écran** (le **multiviewer** de la
    régie) : une **tuile HORLOGE**, comme celle d'un multiviewer — le
    timecode en grand, la source et l'état, l'écart son/image, et le
    **compte à rebours du prochain geste daté** (« AUTO dans 4,3 s · sortie
    calée »), celui que regarde la scripte.
  - **Tête d'un fichier** : son restant (déjà là) et, armée, l'heure de sa
    sortie calée.
- **Plusieurs écrans** : le master image s'ouvre dans **sa propre fenêtre**
  (« sur l'écran 2 »), en plein écran. Chrome et Edge la posent directement
  sur l'écran choisi (Window Management API : `getScreenDetails()`,
  `requestFullscreen({ screen })`, sur permission) [V, MDN] ; ailleurs, on
  la glisse à la main. La console, le son et le mélangeur restent dans la
  fenêtre des tranches ; l'autre fenêtre ne fait que montrer (même origine :
  la première écrit dans la seconde). À concevoir avec l'étape « écrans ».
- **Une alarme est vue partout à la fois** (même état, plusieurs vues), avec
  le vocabulaire des multiviewers : **anti-rebond** (une alarme tient au
  moins quelques secondes), **acquitter** (on a vu ; elle reste au journal).
- **Neuf : le journal est daté en timecode de régie**, pas en heure du
  système. La prise MP4 étant sur la même horloge, chaque ligne du journal
  (« 00:41:03:03 ROUE LIBRE ») **mène à son instant dans l'enregistrement** :
  on revoit et on réentend ce qui s'est passé au moment de l'alerte.

Ce que la fenêtre de détail et les alertes contiennent :

- **La fenêtre de détail** (clic sur le fil de temps ou sur la tuile) :
  - dérive carte son / système, en ppm, sur la dernière minute ;
  - latence de sortie (`baseLatency` + `outputLatency`), en ms ;
  - écart son/image du programme, mesuré, en ms (médiane, pire) ;
  - tics du mélangeur en retard (`lateTicks`, déjà compté), images
    répétées ou sautées **par source** (le frame sync de chaque entrée) ;
  - prochain geste daté : « AUTO dans 4,32 s (sortie calée) » ;
  - timecode reçu : source, état (CALÉ, MAINTIEN, PERDU), écart avec la régie ;
  - **le journal** : « 00:41:03:03 son suspendu → ROUE LIBRE · 00:41:09:12
    recalée, saut 6,36 s ».
- **La source** dit d'où vient la cadence (« carte son », « carte son · PTP »
  si l'interface le déclare, « système » en roue libre) ; l'**état** en mot,
  jamais en rouge/vert seul (ce sont ANT. et PRÊT).
- **Les alertes**, en mot et en couleur d'avertissement, **avant** la panne
  quand c'est possible :
  - écart son/image hors de la fenêtre d'EBU R 37 [chiffres NV] : averti ;
    hors du seuil de détection de BT.1359 (+45 / −125 ms) : alerte ;
  - dérive des quartz au-delà d'un seuil (à fixer d'après le banc) ;
  - ROUE LIBRE, RECALAGE ;
  - un geste daté manqué (Worker en retard de plus d'une case) ; onglet
    caché pendant qu'un fichier est à l'antenne ;
  - calages du son au-delà de N par minute (le compteur) ;
  - source qui répète ou saute des images au-delà de N par minute ;
  - timecode entrant en MAINTIEN, puis PERDU.
- **Coût** : tout est calculé dans le Worker et dans la page **une fois par
  seconde** ; le fil de temps et la tuile sont des textes qui changent à la
  seconde (le timecode à l'image : une animation du compositeur relancée à la
  seconde, aucune boucle par image) ; rien par image.

#### Les usages précis : tous datés sur la régie, tous montrés [ajouté le 2026-12-17]

Le besoin (2026-12-17) : un fichier peut devoir partir à un instant précis, et sa
tranche doit alors montrer le temps. Chacun de ces gestes
est un **instant de régie** (point 4 de la décision), jamais un minuteur de
la page ; chacun se **voit** là où on agit. Ce tableau dit ce que la D18
**permet** ; hormis LANCER et SORTIE CALÉE (étape 3), chaque usage est
**décidé à part**, quand il vient.

| Usage                                                          | L'instant                                    | Ce que la tranche (ou la tuile) montre                                  | Exigence                                                                                          |
| -------------------------------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **départ à heure fixe** d'un fichier                           | un timecode de régie, ou une heure du jour   | `DÉPART 20:30:00:00 · dans 2:14`, puis le restant                       | partir sur la case de la grille ; prêt **avant** (pré-roulage)                                    |
| **LANCER** (départ au passage à l'antenne)                     | l'instant de la coupe, ou le début de l'AUTO | LANCER armé                                                             | la première image du fichier sur la première image à l'antenne                                    |
| **SORTIE CALÉE**                                               | fin de présentation − durée de l'AUTO        | l'heure de la sortie, son compte à rebours ; le rouge au bout de l'onde | la fin de la transition sur la dernière image                                                     |
| **enchaînement** de deux fichiers (sans trou)                  | la fin de présentation du premier            | « ENCHAÎNE → générique.mp4 »                                            | zéro image noire ; son à 1 bloc près (128 échantillons) ; amorce et bourrage AAC à traiter à part |
| **DÉPART AU FADER**                                            | le bloc audio où le fader s'ouvre            | DÉPART AU FADER armé                                                    | à 1 bloc près (128 échantillons, 2,7 ms à 48 kHz)                                                 |
| **repères** et **point d'entrée / de sortie**                  | une image du fichier                         | les traits de couleur sur l'onde, le temps du repère                    | saut à l'image exacte (`seek` à l'image)                                                          |
| **décompte** (scripte)                                         | un timecode d'arrivée                        | 10 → 0 sur la tuile et dans la tranche visée                            | le 0 sur la case de l'instant                                                                     |
| **coupe ou AUTO à un timecode** (conduite)                     | un timecode de régie                         | sur la tuile : « AUTO à 00:15:00:00 · dans 0:42 »                       | la case exacte (½ image pour une source en direct qui mène)                                       |
| **prise (REC) qui démarre ou s'arrête** à un timecode          | un timecode de régie                         | sur la tuile et au bouton REC                                           | la première image de la prise sur la case                                                         |
| **timecode reçu** (LTC, MTC) : un fichier « suit » la conduite | la position reçue                            | « SUIT LTC · 00:12:34:17 · calé »                                       | le fichier recalé sur la position reçue, tenu en MAINTIEN                                         |

Ce que cela impose de plus :

- **Le pré-roulage** : un fichier qui part à un instant doit être **prêt**
  avant (décodeur chaud, premières images décodées, son en tampon). La source
  sait déjà partir à un instant (`play(atContextTime)`, D15) ; la tranche dit
  « PRÊT À PARTIR » ou, si ce n'est pas le cas à T − pré-roulage, une
  **alerte** (« pas prêt : départ à 20:30:00:00 compromis »).
- **L'heure du jour est une troisième horloge** : `Date.now()`, tenue à
  l'heure par le réseau (NTP) — pas `performance.timeOrigin +
performance.now()`, horloge monotone que le NTP ne recale pas. Un
  timecode « heure du jour » garde la **cadence** de la carte son ; il est
  calé sur l'heure **au départ**, puis **sur ordre** ou hors antenne, d'un
  coup (comme un générateur de timecode qu'on « jam ») — jamais de glissement
  continu par défaut ; l'écart est montré dans la fenêtre de détail, chaque
  recalage journalisé.
- **Le temps affiché est le temps de régie**, dans la tranche comme sur la
  tuile : un timecode lu dans la tranche d'un fichier et celui de la tuile
  sont la même horloge, à l'image près.

#### Le chronogramme d'une sortie calée, à la milliseconde

Fichier de 20,000 s à 25 i/s à l'antenne, webcam en PRÊT, AUTO réglé à
1,000 s (25 images). Instants en secondes de régie ; le fichier, lancé sur
une frontière de case, mène : cases de sortie et cases du timecode
coïncident (voir « Deux grilles »).

| Instant                       | Image de sortie                    | p de l'AUTO               | gain du fichier | gain de la webcam |
| ----------------------------- | ---------------------------------- | ------------------------- | --------------- | ----------------- |
| 18,960                        | n° 474                             | 0                         | 1               | 0                 |
| **19,000** (= 20,000 − 1,000) | 475                                | 0 : l'AUTO part           | 1,000           | 0,000             |
| 19,040                        | 476                                | 0,04                      | 0,998           | 0,063             |
| 19,500                        | 487                                | 0,50                      | 0,707           | 0,707             |
| 19,960                        | 499 : la dernière image du fichier | 0,96                      | 0,063           | 0,998             |
| **20,000**                    | 500                                | 1 : la webcam à l'antenne | 0               | 1                 |

- **Aujourd'hui (8055812)** : le minuteur de la page part à « 19,000 » de
  l'horloge système, avec sa gigue ; le message au Worker ; puis le premier
  tic suivant (jusqu'à 40 ms). La transition finit **jusqu'à une image et
  quelques ms après** la dernière image — la dernière image tient, rien de
  noir ; dans un onglet caché, beaucoup plus [NV]. Le son suit par messages.
- **Avec D18** : `auto(19,000)` est armé une fois, dans le Worker ;
  chaque tic calcule `p = (case − 19,000) / 1,000` à l'instant de **sa case** ; l'image n° 500 est la webcam seule. Le gain
  des tranches est posé d'avance de 19,000 à 20,000 : écart **0 échantillon**
  entre la courbe et l'instant de régie ; l'écart son/image restant est celui
  de `graphTimeAt`, mesuré pour la prise : −3 à −8 ms (D15).

#### Ce qui marchera, ce qui reste à prouver [A, à confirmer au banc]

|                                       | Quoi                                                                                                                                                                          | Pourquoi                                                                                                                                                                          |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **sûr sur le principe, risque moyen** | asservissement du mélangeur, gestes datés, sortie calée, LANCER                                                                                                               | le procédé tourne déjà dans la prise (mesuré, D15) ; un AUTO daté n'est qu'un calcul de position ; risques : temps de régie, deux grilles, état armé — écrits dans les précisions |
| **sûr sur le principe, risque moyen** | son qui suit, programmé                                                                                                                                                       | les `AudioParam` sont programmés à l'échantillon (Web Audio) ; la console le fait déjà (creux de D14) ; risques : mute, fondu au noir, annulation — réglés dans les précisions    |
| **sûr**                               | bandeau, fenêtre, journal                                                                                                                                                     | des nombres que la lib a déjà (`lateTicks`, latences, ancre) ou calcule une fois par seconde                                                                                      |
| **probable**                          | LTC en sortie                                                                                                                                                                 | un signal simple (80 bits par image) ; il lui faut une voie libre sur la **même** sortie : interface multivoie, ou une voie sacrifiée en stéréo                                   |
| **probable**                          | MTC en sortie                                                                                                                                                                 | Web MIDI daté ; Chrome, Edge et Firefox (avec permission) [NV], pas Safari ; dans un Worker [NV]                                                                                  |
| **à mesurer**                         | dérive réelle des quartz (Mac, Pi) ; minuteurs d'un Worker dans un onglet caché ; `getOutputTimestamp` et `outputLatency` dans Safari ; sortie Bluetooth (latence qui change) | rien de cela n'est encore mesuré ici                                                                                                                                              |
| **plus tard**                         | timecode en entrée (décodage LTC, maintien)                                                                                                                                   | plus délicat ; utile quand une conduite extérieure mène                                                                                                                           |
| **serveur**                           | ArtTimeCode, OSC                                                                                                                                                              | UDP : un pont du serveur, dans le core ; à l'image près, pas à la milliseconde                                                                                                    |
| **matériel**                          | calage sur le PTP d'une salle                                                                                                                                                 | demande une interface AES67, Dante ou Milan ; non essayable avec la carte son du Mac                                                                                              |
| **impossible**                        | caler l'écran de l'opérateur (60 Hz)                                                                                                                                          | il n'est pas la sortie : il montre, il ne fait pas foi                                                                                                                            |

#### Mesures à faire avant le code (banc « horloge »)

- **Dérive** carte son / système, en ppm, sur 10 min : Mac (sortie intégrée,
  casque Bluetooth), Pi (HDMI). La valeur sans écran (1,3 ms par seconde,
  mesurée pour la prise MP4) vient d'un appareil factice : elle ne vaut pas
  pour une vraie carte.
- **Gigue** des tics du mélangeur, au premier plan et en onglet caché.
- **Sortie calée de 8055812**, mesurée telle quelle (écart fin de transition
  / dernière image), pour avoir le « avant ».
- Critère de l'« après » : fin de transition **sur la case** de la dernière
  image ; courbe du son à **0 échantillon** de l'instant de régie ; aucun geste
  daté exécuté en ROUE LIBRE sans être journalisé.

#### Le « avant », mesuré [banc `clock`, Mac Intel i9-8950HK, Chrome 159, sortie intégrée 48 kHz, le 2026-12-17]

`node frontend/src/tests/benches/mixer/run.mjs clock --q s=600` : Chrome
**tel qu'il est** (sans les drapeaux qui empêchent de brider un onglet
caché). Charge 3,6 sur 12 cœurs. L'onglet a été caché par moments (fenêtres
de l'auteur devant, puis un onglet ouvert devant par le banc).

| Mesure                                                     | Onglet visible                        | Onglet caché                        |
| ---------------------------------------------------------- | ------------------------------------- | ----------------------------------- |
| sortie calée de 8055812 : départ du minuteur, erreur       | méd. 0,6 ms, p95 5,4 ms, pire 599 ms  | méd. **500 ms**, pire **58,5 s**    |
| sortie calée de 8055812 : **fin** de la transition, erreur | méd. 17 ms, p95 21 ms, pire 619 ms    | méd. **518 ms**, pire **58,5 s**    |
| minuteur de la page (tic 40 ms), retard                    | méd. 0,5 ms, p99 1,8 ms, pire 204 ms  | méd. 960 ms, pire **60 s**          |
| minuteur d'un **Worker** (tic 40 ms), retard               | méd. 3,3 ms, p99 4,9 ms, pire 10,3 ms | méd. 3,3 ms, p99 5 ms, pire 12,5 ms |
| latence de base / de sortie                                | 5,33 ms / 16 ms, fixes                | idem                                |

Ce qu'on en tire :

- **Un minuteur de la page ne peut porter aucun geste daté** : caché, Chrome
  ne le réveille qu'une fois par seconde, puis **une fois par minute** après
  5 min (le bridage renforcé). La sortie calée actuelle peut arriver une
  minute en retard. Le point 4 de la décision (gestes datés exécutés par le
  mélangeur) est confirmé.
- **Le Worker n'est pas bridé** ici : 3 à 5 ms de retard systématique, sans
  différence visible/caché. Les gestes datés vivent donc dans le Worker du
  mélangeur ; les 3 ms se rattrapent par le calcul de la position depuis
  `at` (point 4).
- **Visible, l'erreur de fin (17 ms) est faite** du minuteur (~1 ms), du
  passage au Worker et du **tic suivant** (jusqu'à 40 ms) : c'est la
  quantification à la grille que les gestes datés suppriment.
- **Dérive : non établie.** La seconde passe (`--q "s=300&nohide"`, 287 s)
  donne, hors sauts, −12,9 ppm sur la trame sortie et +11,7 ppm sur la trame
  calculée : deux séries du **même** quartz contre la même horloge, de signes
  opposés. C'est le **plancher de bruit** de la mesure (≈ 7 ms sur 287 s),
  pas la dérive ; ni son signe ni sa valeur ne sont connus. (Une première
  rédaction en tirait « ±12 ppm, ≈ 45 ms par heure » : retiré.)
- **Des sauts, à confirmer** : 5 à 6 en 5 min, de 5 à 29 ms, tous vers
  l'arrière (−60 à −67 ms au total), aux mêmes instants sur les deux trames.
  Mais le banc ouvre le contexte en `latencyHint: "interactive"` (tampon
  5,33 ms) quand la console l'ouvre en `"playback"` (`AudioSession.ts`) :
  pas le même tampon, pas le même risque de calage. Les deux trames dérivent
  probablement des mêmes compteurs du fil de rendu : leur accord ne prouve pas
  que « le rendu cale ». **À refaire** sur le contexte de la console, avec un
  son audible, et à l'oreille.
- **Ce qu'on en garde** : si les calages se confirment, une régie sur
  l'horloge système verrait le son prendre du retard sur l'image à chaque
  calage, alors que sur l'horloge audio l'image suit — l'argument tient, son
  chiffre (« 60 ms en 5 min ») attend le banc refait.
- **Limites du banc** (revue, D) : phases visible/caché mêlées (fenêtres de
  l'auteur devant) ; Worker mesuré **oisif** (ses 3,3 ms ne disent rien du
  Worker du mélangeur qui dessine) ; tableaux qui grossissent pendant la
  mesure (à préallouer) ; seuil de 5 ms qui laisse passer les petits calages
  dans la pente « hors sauts ».
- **Banc à refaire** : contexte `"playback"`, son audible, 30 min, résidus
  publiés, pente robuste par segment entre sauts (Theil-Sen), `lateTicks` du
  vrai mélangeur ; Mac au calme (`uptime` d'abord), puis Pi HDMI, Bluetooth,
  Safari ; écart d'époque page / Worker.

#### Le banc refait [Mac Intel i9-8950HK, Chrome 159, sortie intégrée 48 kHz, le 2026-12-17]

Le banc corrigé d'après la revue : contexte de la console (`"playback"`), un
son à −50 dBFS (une page qui joue du son), relevés préalloués, sauts jugés
sur le bruit mesuré (MAD), pente Theil-Sen par segment entre sauts, résidus
publiés, compteurs de coupures de Chrome (`AudioContext.playbackStats`,
présent dans Chrome 159), écart d'époque page / Worker, mélangeur de la lib
avec deux sources 1080p. Puis trois passes de 5 min pour isoler la cause des
sauts. Charge : 6,1 au départ de la longue passe (signalée), 2,6 à 3,7
ensuite.

| Passe                                                  | Sauts (trame sortie)                   | Bruit σ d'un relevé | Dérive                                                             | Coupures (`playbackStats`)     |
| ------------------------------------------------------ | -------------------------------------- | ------------------- | ------------------------------------------------------------------ | ------------------------------ |
| `s=1800`, `"playback"`, −50 dBFS (caché à mi-parcours) | **0 en 30 min**                        | 0,06 ms             | **+18,3 ppm** (quartiles 18,1 / 18,5), 66 ms/h ; résidus ≤ 0,34 ms | 0                              |
| `s=300`, `"interactive"`, −50 dBFS                     | 0                                      | 0,06 ms             | +19,5 ppm (19,2 / 19,8)                                            | 0                              |
| `s=300`, `"interactive"`, **muet** (`tone=off`)        | **9, −210 ms au total** (de 4 à 96 ms) | **0,57 ms**         | indéterminée (−11 / +2)                                            | 0, mais 225 s comptées sur 300 |
| `s=300`, `"interactive"`, **−140 dBFS**                | **0**                                  | 0,06 ms             | +18,6 ppm (18,3 / 18,9)                                            | 0, 301,7 s comptées sur 300    |

Et, sur la longue passe :

- **`currentTime` avance par paquets** de la taille du tampon (21,3 ms en
  `"playback"`) : relevé une fois par seconde, il « saute » de −18 à −20 ms
  toutes les 8 s environ (312 sauts apparents). Il ne se **lit** pas comme une
  horloge ; seul `getOutputTimestamp` est lisse. Il reste l'échelle où l'on
  **programme** (`AudioParam`, `start(at)`), exacte à l'échantillon.
- **Latence en `"playback"`** : 21,3 ms (base) + 48 ms (sortie), fixe.
- **Minuteurs de la page, onglet caché, page qui joue du son** : médiane
  0,4 ms, pire 2,2 ms — **pas bridés**. Muette, ils le sont (960 ms).
- **Sortie calée actuelle (8055812)** : fin de transition à **15-16 ms** de
  la cible, visible comme caché (le tic suivant du mélangeur).
- **Tics du Worker** : médiane 3-4 ms, pire 19 ms ; **vrai mélangeur** :
  1 tic en retard sur 11 243.
- **Époque page / Worker** : 0 à 0,05 ms d'écart (aller-retour ≤ 0,1 ms).
- `playbackStats` a cessé de compter quand l'onglet a été caché (901 s sur
  1 800) [observé, non expliqué].

Ce qu'on en tire :

- **La dérive est établie** : ≈ **+18 à +19 ppm** sur ce Mac, ≈ 66 ms par
  heure, stable sur trois passes. Elle justifie l'asservissement ; les
  premières valeurs (−756, ±12 ppm) étaient des sauts et du bruit.
- **Les sauts venaient du silence, pas du rendu.** Un graphe qui ne sort que
  des zéros exacts : Chrome ne compte plus le temps de lecture (225 s sur
  300), le bruit du relevé décuple, l'horloge saute de dizaines de ms ; aucune
  coupure n'est comptée. Interprétation probable : Chrome **suspend la vraie
  sortie** pendant un silence numérique et fait tourner le graphe sur un
  minuteur, puis rebascule (un « suspendeur de silence » dans Chromium [NV,
  code non relu]). Un signal à **−140 dBFS** — sous le pas d'un
  convertisseur 24 bits, donc **muet à la sortie** — suffit à l'empêcher :
  zéro saut.
- **Décision qui en découle** : la régie pose une **porteuse inaudible**
  (−140 dBFS) sur la sortie principale tant que l'horloge de régie est la
  carte son. Elle ne s'entend pas, ne coûte qu'un nœud natif, et garde
  l'horloge lisse même quand le programme est muet (une régie d'image sans
  son, un silence avant l'antenne). Un **réglage** de la lib (rien n'est
  interdit), actif par défaut ; à vérifier : Safari, le Pi, une interface
  externe.
  **Faite le 2026-12-18** : `startCarrier` (`engine/AudioSession.ts`), une
  `ConstantSourceNode` à 10^(−140/20) sur `destination`, posée par
  `createAudioSession` sur le contexte qu'elle crée (option `carrier`).
  Banc (`tone=carrier`, `"interactive"`, page muette par ailleurs, 5 min) :
  **0 saut**, bruit 0,06 ms, dérive +19 ppm, 301,7 s comptées sur 300.
- **Une page qui joue du son n'est pas bridée**, même cachée : le pire cas
  de la première passe (58,5 s) était celui d'une page muette. Les gestes
  datés restent dans le Worker : la porteuse est sous le seuil où Chrome
  tient la page pour « audible » [NV], et les 15-16 ms d'erreur de la sortie
  calée viennent du tic du mélangeur, pas du minuteur.
- **L'asservissement** : bruit 0,06 ms sur la trame sortie ; le seuil
  `max(3 ms, 4 σ)` des précisions vaut donc 3 ms. Sans silence, aucun saut
  en 40 min de mesure : RECALAGE sera rare sur ce Mac.

#### Le banc dans Safari [Mac Intel i9-8950HK, Safari 27.2, sortie intégrée 48 kHz, le 2026-12-21]

`node frontend/src/tests/benches/mixer/run.mjs clock --safari --q s=600` : contexte
`"playback"`, son à −50 dBFS, 10 min, Safari par `safaridriver`. Charge 1,6 sur 12 cœurs.
L'onglet a été caché de 85 s à la fin (fenêtres devant).

| Mesure                                               | Safari 27.2                                                                   | Chrome 159 (banc refait, pour comparer) |
| ---------------------------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------- |
| dérive, trame sortie (`getOutputTimestamp`)          | **+18,0 ppm** (quartiles 16,8 / 19,2), 64,7 ms/h ; 0 saut ; résidus ≤ 0,62 ms | +18,3 ppm ; 0 saut                      |
| dérive, trame calculée (`currentTime`)               | +18,2 ppm (14,5 / 21,9) ; 0 saut ; bruit σ 1,48 ms                            | —                                       |
| latence de base / de sortie                          | **2,67 ms / 6,13 ms**, fixes                                                  | 21,3 ms / 48 ms                         |
| minuteur d'un **Worker** (tic 40 ms), retard         | méd. 3 ms, p99 5 ms, pire 6 ms — visible comme caché                          | méd. 3-4 ms, pire 19 ms                 |
| minuteur de la **page**, visible                     | méd. 18 ms, p99 40 ms, pire 51 ms                                             | méd. 0,5 ms                             |
| minuteur de la **page**, caché, page qui joue du son | **méd. 960 ms**, pire 961 ms : bridé                                          | méd. 0,4 ms : pas bridé                 |
| sortie calée de 8055812, fin, cachée                 | méd. 509 ms, pire 516 ms (106 mesures)                                        | 15-16 ms                                |
| vrai mélangeur, tics en retard                       | **81 sur 2 771** (2,9 %)                                                      | 1 sur 11 243                            |
| époque page / Worker                                 | 0 ms (aller-retour 0 ms)                                                      | 0 à 0,05 ms                             |
| `playbackStats`                                      | absent                                                                        | présent                                 |

Ce qu'on en tire :

- **La dérive est celle du quartz, pas du navigateur** : +18 ppm dans Safari comme dans
  Chrome, sur le même Mac. Aucun saut en 10 min avec un son qui joue.
- **Dans Safari, une page qui joue du son EST bridée une fois cachée** (un réveil par
  seconde environ), contrairement à Chrome. Le point 4 de la décision (gestes datés exécutés
  dans le Worker du mélangeur) n'est donc pas une précaution : sous Safari, tout minuteur de
  page est à une seconde près dès que l'onglet est caché. **À vérifier dans l'application** :
  ce qui reste sur un minuteur de page (le préroulage d'un fichier par le décompte, à 3 s du 0) [non mesuré].
- **Le Worker n'est pas bridé** (pire 6 ms, caché compris) : les gestes datés y tiennent.
- **Le mélangeur réel prend du retard dans Safari** (2,9 % des tics) [cause non établie ;
  piste : le dessin dans un `OffscreenCanvas`, déjà mesuré lent sous Safari, voir le skill].
- **Latences bien plus courtes que Chrome** (2,67 + 6,13 ms) : l'écart son / image à
  compenser n'est pas le même d'un navigateur à l'autre — la lib le lit, ne le suppose pas.
- 338 relevés en 599 s au lieu d'un par seconde [observé, non expliqué].
- **Reste** : le Pi en HDMI (la sortie Bluetooth : section suivante).

#### Le banc en Bluetooth [Mac Intel i9-8950HK, casque Bluetooth (A2DP), 44,1 kHz, le 2026-12-21]

Même banc, 10 min chacun, contexte `"playback"`, son à −50 dBFS ; la sortie relue
toutes les 50 s pendant la mesure (casque resté la sortie du début à la fin). Charge
1,7 (Chrome) et 2,6 (Safari) sur 12 cœurs. Une première passe, le casque déconnecté
en route, a été arrêtée et jetée.

| Mesure                                | Chrome 159                                                  | Safari 27.2                     | rappel : sortie intégrée              |
| ------------------------------------- | ----------------------------------------------------------- | ------------------------------- | ------------------------------------- |
| dérive, trame sortie                  | **0 ppm** (quartiles −0,2 / +0,2), 0 saut, résidus ≤ 0,1 ms | **0 ppm** (−1,4 / +1,3), 0 saut | +18 ppm (les deux navigateurs)        |
| latence de base / de sortie           | 23,2 ms / **280 ms**, fixes                                 | 2,9 ms / **230 ms**, fixes      | Chrome 21,3 / 48 ; Safari 2,67 / 6,13 |
| minuteur d'un Worker, retard          | méd. 2,4-3,1 ms, pire 6,1 ms                                | méd. 3 ms, pire 8 ms            | idem                                  |
| minuteur de la page, caché            | méd. 0,1 ms : pas bridé                                     | méd. 960 ms : bridé             | idem                                  |
| vrai mélangeur, tics en retard        | 0 sur 3 874                                                 | **215 sur 2 013** (10,7 %)      | Chrome 1 / 11 243 ; Safari 2,9 %      |
| sortie calée de 8055812, fin, visible | méd. 0,6 ms, pire 1,6 ms                                    | méd. 7 ms, pire 62 ms           | —                                     |

Ce qu'on en tire :

- **Une sortie Bluetooth n'a pas de dérive mesurable contre l'horloge du système** — dans les
  deux navigateurs, quand la sortie intégrée du même Mac dérive de +18 ppm. Lecture probable :
  le système date une sortie Bluetooth sur sa propre horloge [NV, non relu dans macOS]. Pour
  la régie : rien à asservir ; ce qui compte est la latence.
- **La latence change avec le navigateur, pour le MÊME casque** : 280 ms annoncés par Chrome,
  230 ms par Safari, fixes chacun. Sept images de retard du son sur l'image à 25 i/s : la
  compensation du lip-sync (chantier des sorties) doit LIRE `outputLatency`, jamais une
  valeur par appareil.
- **Les « sauts » de `currentTime`** (Chrome : ≈ 21,5 ms toutes les 15 s, 41 en 10 min) sont un
  repliement de la mesure : relevé une fois par seconde, `currentTime` avance par paquets de
  1 024 échantillons (23,2 ms à 44,1 kHz) ; 1 000 ms ≡ −1,5 ms modulo 23,2 ms, d'où un
  « saut » toutes les 23,2 / 1,5 ≈ 15 s. Les 8 s de la sortie intégrée (21,3 ms à 48 kHz) en
  sont le même effet. Seul `getOutputTimestamp` se lit comme une horloge.
- **Safari reste en retard sur le mélangeur** (2,9 % sur la sortie intégrée, 10,7 % ici)
  [cause non établie] ; Chrome n'en a aucun.
- `playbackStats` de Chrome n'a compté que 27 s sur 600 (onglet caché) — même observation
  que le 2026-12-17 [non expliqué].
- **Reste** : le Pi en HDMI.

#### Les mesures de perf « avant », dans la console réelle [Mac, Chrome 159, le 2026-12-17]

`node frontend/src/tests/consoleTake.mjs --no-debugbar [--no-rec] [--file mire.mp4] --trace 10`
(sondes ajoutées pour D18 : appels à `getOutputTimestamp` par 5 s, coupures
`playbackStats`, tas JS, tics en retard du mélangeur ; `--file` ouvre et
lance un MP4 dans la tranche fichier). Source TV en HD 1080p25 ; fichier :
mire 1080p25 H.264 + AAC, 120 s. Charge 2 à 3. Trace : temps propre par fil,
en % d'un cœur.

| Scénario                  | Fil audio (worklet) | Page  | GPU   | `getOutputTimestamp` | Tas JS           | Coupures | Mélangeur                              |
| ------------------------- | ------------------- | ----- | ----- | -------------------- | ---------------- | -------- | -------------------------------------- |
| TV seule                  | 1,4 %               | 1,6 % | 3,5 % | 0 /s                 | 35-45 Mo, stable | 0        | passage direct ; 1 tic en retard sur 2 |
| TV + prise REC (60 s)     | 1,5 %               | 1,8 % | 3,4 % | 3 /s                 | voir plus bas    | 0        | 0 en retard                            |
| TV + **fichier qui joue** | 1,8 %               | 2,3 % | 4,4 % | **≈ 240 /s**         | 38-52 Mo, stable | 0        | 0 en retard sur 3                      |

- **`getOutputTimestamp`, ≈ 240 appels par seconde** quand un fichier joue
  (≈ 10 par image, pas 2 comme l'estimait la revue) : `graphTimeAt` appelé
  par la source fichier à chaque calcul de son minuteur d'images et de son
  avance (`video.ts`, `source.ts`). Un appel coûte **0,30 µs** au Mac (banc
  de 200 000 appels ; `currentTime` + `outputLatency` : 0,08 µs) : le temps
  est négligeable, mais **chaque appel crée un objet** — 240 objets par
  seconde pour le ramasse-miettes, à multiplier par le nombre de fichiers.
  C'est le gain mesurable de l'étape 2a : **critère, 0 appel par image** (le
  seul échantillonneur, une fois par seconde).
- **La prise : 3 appels par seconde** (son asservissement, `CLOCK_MS`), pas
  un par image.
- **`renderCapacity`** (charge du fil audio par bloc) est **absent** de
  Chrome 159 : la charge du fil audio se lit dans la trace (fil « Realtime
  AudioWorklet thread »). Au Mac : 1,4 à 1,8 % d'un cœur.
- **Tas pendant une prise de 3 min** (`--seconds 180`) : il monte de 43 à
  103 Mo (≈ 20 Mo par minute, du même ordre que le débit de la prise : 63 Mo
  en 2 min 59), puis **retombe à 41 Mo d'un coup** avant l'arrêt — un
  ramasse-miettes majeur, pas une fuite. À surveiller sur le Pi (1 Go de
  mémoire) : mesurer la même prise sur le kiosque.
- **Aucune coupure** du son dans les quatre passes (compteur de Chrome).

Ce sont les références de l'étape 2a : fil audio, page et GPU à ±1 point,
tas sans pente nouvelle, `getOutputTimestamp` à 1 par seconde au plus.

#### Dans quel ordre (une étape, un module)

1. Le banc « horloge » (mesures ci-dessus) : le « avant ». **Écrit, refait
   et mesuré au Mac** (dérive +18 ppm, sauts dus au silence, porteuse
   inaudible) ; mesures de perf « avant » faites au Mac (console réelle) ;
   reste Pi HDMI (banc et console), Bluetooth, Safari.
2. a. Lib : `IRegieClock` **seul** (temps de régie, échantillonneur unique)
   nourrit la prise, les sources et le mélangeur, **sans changer le
   comportement** : les bancs de prise restent verts, plus de
   `getOutputTimestamp` par image.
   b. Lib : asservissement du mélangeur, états, compteur de calages, journal ;
   le fil de temps de la console et sa fenêtre (voir avant de corriger) ; la
   tuile du multiviewer vient avec l'étape « écrans » (master image dans sa
   fenêtre, en plein écran sur un second écran).
   **2b-1 faite le 2026-12-18** : `createRegie` (entrée `web/regie`, renommée
   `web/clock` le même jour — l'auteur : « régie » s'y lisait comme toute la
   régie, l'entrée n'en est que l'horloge —
   1,82 Ko) — la droite `régie(p) = r0 + (p − p0) × pente` battue par les
   relevés de l'horloge partagée (lue toutes les 100 ms, relevé neuf au moins
   une fois par seconde) ; glisser sous `max(3 ms, 4 σ)` (un quart de
   l'écart, pente = régression de la dernière minute) ; calage confirmé au
   relevé suivant (pris 100 ms plus tard) : la droite saute, la lecture est
   tenue (jamais de recul), compté, journalisé et RECALAGE au-delà d'une
   image ; ROUE LIBRE (suspendu, rien de sorti, plus rien ne sort depuis
   2,5 s), le décalage absorbe le saut au retour ; RECALAGE tenu 3 s ;
   journal de 256 lignes en temps de régie ; origine « départ », « heure du
   jour » ou donnée (un réglage) ; `timecodeOf`. **2b-2 faite le 2026-12-18** :
   `IMixer.clock(perfMs, regieS, rate)` reçoit la droite (trois nombres,
   message `clock` au Worker ; la console la branche sur `regie.onLine`, qui
   donne la droite courante dès l'abonnement) ; le tic `k` tombe à l'instant
   de la case `k / cadence` de la régie, la transition s'y calcule (un AUTO
   d'une seconde = 25 images) ; une case passée de moins d'une demi-période
   compte encore (le glissement d'une droite ne saute rien) ; le son perd du
   temps : tic TENU (image répétée, jamais de recul, au plus 1 s, au-delà la
   grille repart) ; il en gagne : cases sautées ; `held` / `skipped`
   comptés dans les stats du cœur ; sans régie, rien ne change. Worker du
   mélangeur 6,06 Ko (budget 6,5 Ko, accord de l'auteur). **Cases comblées** (2026-12-18, tranché par Fable) :
   une prise montrait 2 à 15 i/s quand un partage d'écran peu animé était
   seul à l'antenne — le cœur ne sortait qu'à l'image neuve, l'enregistreur
   ne répétait qu'après 0,5 s. Désormais, sortie lue (`wanted`), chaque
   case sans image neuve reçoit la dernière (`repeat` : la poignée de la
   source en passage direct, sinon la dernière sortie gardée par l'hôte —
   jamais le canvas relu) : aux tics quand l'horloge mène ; la dernière case
   finie quand une source lente mène ; et, à l'arrivée d'une image neuve,
   les cases restées vides derrière elle (trois au plus). La grille de la
   source est gardée (ni trou ni case en double à son retour). Une sortie
   menée par la source garde la date de son image (au plus une demi-case de
   sa case). `repeated` compté. Personne ne lit : rien de répété. Le
   `HOLD_S` de l'enregistreur reste en filet. **Les répétitions, pour qui
   les veut** (2026-12-18, tranché par Fable après le banc Safari : la TV
   décodée n'y donne que ≈ 18,5 i/s, l'encodeur n'en tient que ≈ 22/s ;
   chaque répétition encodée faisait jeter ≈ 3 images/s, 121 sur 40 s) :
   `IFeedOptions.repeats` sur `subscribe` / `pipe`, faux par défaut ;
   personne n'en veut, le cœur n'en fait aucune (ni clone, ni message) ;
   l'enregistreur (`IMp4CaptureOptions.repeats`, faux) allonge l'image
   précédente (`trun`) ; un bus à cadence fixe s'abonne avec. Banc Safari
   au calme : 741 images, 0 sautée (avant mes ajouts : 765, 1) ; Chrome :
   0 sautée.
   **Aucune case perdue au recalage** (2026-12-18, cause trouvée par Fable,
   simulée puis corrigée) : la reprise de main par l'horloge recalait la
   grille et effaçait une case (trous de 80 à 120 ms, non comptés, prise
   réelle webcam + partage) ; désormais les cases de l'ancienne grille
   passées d'une demi-période sont comblées avant tout recalage, et un
   recalage à moins d'une demi-période de la dernière sortie tombe dans la
   case servie (jamais deux dates à moins d'une demi-case). **L'enregistreur
   compte toutes ses pertes** : image datée avant la précédente, image jamais
   rendue par l'encodeur (`droppedFrames` ; `web/capture` 7,1 Ko, accord de
   l'auteur). Reste non compté : les fermetures du canal direct dans les
   derniers instants d'une prise (après la dernière image reçue).
   **Image arrêtée, Safari** (2026-12-18) : depuis que le mélangeur ne répète
   plus pour l'enregistreur, sa reprise (`hold`) réenveloppait la même
   `VideoFrame` à chaque date — l'encodage de Safari tombait dès la pause
   (WebKit #335907). Un `clone` ne suffit pas (il partage l'image : Safari
   tombe encore, mesuré) ; une toile non plus (Chrome change de description
   H.264, la prise s'arrête — test « la source qui CALE », et 447 images
   sautées au banc). La dernière image est recopiée une fois en mémoire
   (`copyTo` : même format, mêmes couleurs), chaque reprise en est une image
   neuve : Safari tient 20 s et 62 s d'image arrêtée, Chrome repasse. Les
   images sautées sont dites par cause (`droppedBy`). À mesurer : banc Safari (image
   arrêtée répétée, WebKit #335907), charge d'encodage Mac et Pi, tampons des
   sources. 2b-3 FAIT le 2026-12-19 : le fil de temps et sa fenêtre
   (`ConsoleClock.svelte`), le frame sync par source (`IMixerStats.sources`).

   **Banc Pi 3, le 2026-12-18** [Chromium 156, kiosque, sortie HDMI par
   PipeWire, 48 kHz, paquets de 1024 échantillons] :
   - au calme (5 min × 3, puis 3 min × 3 relevés bruts à 100 ms) : aucune
     coupure ; l'heure de sortie (`getOutputTimestamp`) OSCILLE — deux
     niveaux à 4,3 ms toutes les 1,5 à 3 s, une pente de −85 à −130 ppm entre
     deux, des recalages de +6,3 ms — alors que `currentTime` reste lisse :
     c'est la latence annoncée par PipeWire qui bouge, pas du son perdu ;
     bruit d'un relevé 0,5 à 1,1 ms (Mac : 0,06) ; le silence ne fait pas
     perdre de temps comme au Mac ; la porteuse ne gêne rien ;
   - rejoués dans `createRegie`, ces relevés comptaient 64 « calages » par
     minute (σ appris sur les seuls relevés acceptés) : corrigé — σ est
     l'écart à la TENDANCE de la dernière minute ; un saut n'est un calage
     que s'il tient 10 s (un aller-retour est du bruit, qui relève le seuil
     une minute) ; les sauts des 10 premières secondes sont suivis sans être
     comptés ; le seuil ne dépasse jamais une image. Résultat : 0 à 2
     « calages » de 5 ms en 3 min, la droite à 7 ms du son ;
   - sous charge, blues multipiste (11 pistes) : **vue TV du kiosque** —
     temps audio / temps réel 1,00001, aucune coupure en 2 min, fil audio
     72 % d'un cœur (le 2026-12-04, sans écran : 99 %, 0,847) ; **console web
     complète** sur l'écran du Pi — 0,55, 5243 coupures en 2 min, fil audio
     101 % (vumètres, LUFS, détecteurs de voix), page 136 %, mémoire du GPU
     épuisée (`vc4-drm : Failed to allocate binner memory: -12`, 360 BO,
     83 Mo) : des morceaux d'écran manquent. Rejoué, le temps de régie compte
     48 s perdues (≈ 54 s réelles), reste en RECALAGE, une crise par ligne
     de journal.
   - **après le déploiement** de la 2a et de la porteuse (même passe) : vue TV
     1,00008, aucune coupure, fil audio 72,9 % (avant 72,2 % : la porteuse ne
     coûte rien de mesurable, sa `ConstantSource` est bien posée) ; console
     web 0,56 (avant 0,55), fil audio 98 %, page 134 % : inchangée — la 2a
     n'agit que sur un fichier qui joue et sur la prise.

3. Lib : gestes datés, son qui suit programmé ; l'application : SORTIE
   CALÉE et LANCER réécrits dessus. Découpée en trois : 3a (les gestes
   datés dans le mélangeur), 3b (le son qui suit, programmé : d'abord les champs de l'état, puis les
   courbes pour tout AUTO et tout fondu au noir, puis la fin de l'émission
   par image — F7 amendé le 2026-12-19), 3c
   (l'application). **3a faite le 2026-12-19** : `Switcher.arm(nom, "cut" |
"auto", at, { to, end })`, `disarm`, `state.armed` (un tableau neuf
   à chaque changement de la file, jamais par image), `onArmedEnd`
   (`fired`, `disarmed`, `overridden`, `void`) ; cible fixée à
   l'armement, calé sur sa fin (`endS` : une autre durée déplace le départ),
   8 au plus, vidée à l'arrêt ; un geste à la main (coupe, AUTO, levier)
   désarme tout ; la prise d'une transition datée de sa FIN. Le Switcher du
   cœur vit sur le temps de régie (point 3) : chaque image lui donne
   l'instant exact de sa case (`k / cadence`) ; au changement d'horloge,
   `rebase` — ce qui joue continue. Trouvé en route : un AUTO parti est une
   transition dès la position 0 (PRÊT refusé, une coupe le finit). Les
   lectures pures de l'état (`shareIn`, `afvGainIn`, `tallyIn`,
   `afvDefault`) passent dans `switcher/view.ts` : la page du mélangeur
   chargeait toute la classe `Switcher` sans s'en servir (7,41 → 6,72 Ko).
   Worker du mélangeur : 6,63 → 7,43 Ko ; budget relevé de 7 à 7,5 Ko
   (accord de l'auteur, 2026-12-19). **3b, premier temps, fait le
   2026-12-20** : l'état porte le départ de l'AUTO (`autoFrom`,
   `autoSince`, NaN sans AUTO) et le dernier départ du noir (`blackFrom`,
   `blackSince`) ; `positionAt`, `blackAt`, `afvGainAt` (`switcher/view.ts`)
   les lisent à tout instant — le calcul même du `Switcher` à chaque image,
   prouvé égal en test ; `rebase` annonce l'état. L'émission par image est
   gardée. Worker du mélangeur : +34 octets gzip. **3b, deuxième temps, codé
   le 2026-12-20** : `createAfv` / `afvBetween` (`web/console/afv.ts`),
   `afvCurve` sur les tranches (stéréo, multicanale, programme protégé,
   banque WebAssembly), `followImage(…, clock)` programmé, `IRegie.offsetS`
   et `context` ; tests hors ligne (node-web-audio-api) et de forme ; banc
   Chromium fait le 2026-12-20 (`tests/afvChrome.mts`, mesures en F7).
   `#media/web` : 26,79 Ko gzip ; budget relevé de 26 à 27 Ko (accord de
   l'auteur, 2026-12-20). **3b, troisième temps, codé le 2026-12-20** (relu
   par Fable) : le `Switcher` n'annonce plus le mouvement — deux états par
   AUTO (départ, prise) et par fondu au noir (départ, arrivée, au bout
   exact) ; `moving` fait redessiner le cœur ; le témoin compte un AUTO dès
   son départ (`autoSince`), un retrait pendant un AUTO à la position 0
   l'arrête ; `IMixer.now()` (la droite de régie, adoptée avec l'état de
   son `rebase`) et `tally` / `share` / `afvGain` à cet instant ;
   `followImage` : en roue libre, la courbe sur un décalage pris à
   l'instant ; sans horloge du son, un minuteur de 40 ms le temps du
   mouvement. Le pupitre (`ConsoleMasterImage`) joue la T-bar
   (`transform` sur le compositeur, unités `cqh`), les voyants (un
   délai par voyant) et ce qui reste (`@property --left <integer>`,
   `mod()`) en CSS, remontés à chaque état reçu (délai négatif : jamais de
   décalage cumulé). Vérifié dans Chrome 159 ; Safari à voir en direct.
   **3c faite le 2026-12-20** (conception relue par Fable : principe tenu,
   trois failles hautes corrigées avant le code). Lib : la fin de
   présentation (`IVideoTrack.endS`, `IContainerSource.end` bornée par la
   fin du son qui mène) — le repli sur la durée tombait 2 images trop tôt ;
   `contextTimeAt(s)`, NaN quand l'horloge du fichier ne court pas ; un
   `setLever` qui ne déplace rien ne désarme plus ; un `arm` refusé est dit
   (`armed`, `void`). Application (`consoleFileGestures.ts`) : **SORTIE
   CALÉE** = `arm("sortie", "auto", contextTimeAt(end) + offset, { to,
end: true })`, réarmée à chaque lecture, pause, saut, attente, PRÊT,
   horloge, cible figée à l'armement ; **LANCER** = un CUT ou un AUTO vers
   le fichier arrêté devient une coupe armée **2 cases plus tard**, le
   fichier programmé au même instant (`play(at − offset)`) — le
   pré-roulage d'une régie, décidé par l'auteur le 2026-12-20 ; levier à la
   main, ROUE LIBRE ou fichier pas prêt : l'ancien chemin. Moins d'une durée
   d'AUTO restante à l'armement : l'AUTO part en route (position déjà
   avancée) et **finit sur la dernière image** (décision de l'auteur,
   2026-12-20). Le minuteur de page de 8055812 est retiré. La fenêtre de
   l'horloge montre le prochain geste et alarme un geste parti plus d'une
   case en retard. Limites écrites : montage vide en tête et `media_rate`
   non lus ; fragmenté à images B sans `elst` : image et son partent à
   2 images (LANCER montre 2 cases sans image du fichier). Banc Chromium de
   la sortie calée : fait (`cued`), et l'horloge de l'image corrigée d'après
   lui — voir « Amendement du 2026-12-20 — l'image d'un fichier sur les cases
   de la régie ».
4. Timecode de régie à l'écran, puis LTC en sortie (essai réel avec une
   console lumière si l'auteur en a une).
5. MTC en sortie (Web MIDI).
6. Timecode en entrée (position, maintien).
7. Core : ponts réseau ArtTimeCode, OSC (avec la migration).

**Budgets** (D13) : `web/mixer` (8 Ko) a peu de marge ; asservissement et
gestes datés ajouteraient ≈ 0,7 à 1,2 Ko compressés (estimé par la revue, non
mesuré) : ils n'y tiennent probablement pas. Donc `IRegieClock`
(échantillonneur, états, journal) dans **une entrée à part** côté page,
partagée par prise, sources et mélangeur ; dans `web/mixer`, seulement les
trois nombres de la correspondance et la file des gestes ; LTC et MTC dans
leurs propres entrées, chargées à la demande. Relèvements à demander à
l'auteur, mesures en main.

**Mesures de perf** (revue, G) : douze mesures, Mac et Pi 3, avant et après
l'étape 2, chacune avec son critère chiffré (charge du fil audio par bloc,
allocations par image, retard des tics du vrai mélangeur, coût de la
correspondance, messages par transition, AFV programmé, fin de transition
sur la case, fil de temps à l'image, fuites sur 50 ouvertures, taille) :
la liste est dans la revue, elle fait foi.

**Validée par l'auteur le 2026-12-17**, puis amendée le même jour d'après les
13 points de la revue critique. **Questions ouvertes** : l'origine du timecode par
défaut (départ du son ou heure du jour) ; les seuils d'alerte et
d'asservissement (bruit mesuré au Mac : 0,06 ms) ; la forme du fil de temps et de
la tuile (maquette) ; la prise pendant une suspension (trou, ou silence).

#### Amendement du 2026-12-20 — l'image d'un fichier sur les cases de la régie (l'horloge à l'image près)

Le banc `cued` (SORTIE CALÉE et LANCER, chaque image de sortie relue) montrait
des images tenues, sautées, et la dernière image du fichier manquée. Cause
cherchée par la mesure, pas par l'intuition ; corrigée sans tolérance élargie
ni case ajoutée.

**La carte — trois horloges, une seule vérité.** Le compteur d'échantillons
du contexte audio est la vérité (D18, point 1). La régie en fait une droite
(`createRegie` : régie = contexte + `offsetS`). Le fichier compte ses
échantillons dans le processeur (`container.worklet.ts` : l'ancre `{ n, at,
run }`), donc `contextTimeAt(s)` est exact. Jusqu'ici l'IMAGE du fichier
quittait cette vérité : un minuteur de la page la donnait « à son instant »,
datée d'un relevé `performance.now()`, puis un message la portait au Worker,
qui la prenait « quand elle arrivait ».

**Les causes, mesurées** [Mac Intel i9-8950HK, Chrome 159, sortie intégrée
48 kHz, charge 2,6 à 2,9 ; sonde `cued?probe=1`] :

1. **Une image perdue en pleine lecture** (150 images dans le fichier, 149
   puis 147 reçues par le mélangeur ; toujours les mêmes : la 71, la 141).
   `VideoDecoder.decodeQueueSize` reste à 0 dans Chrome — il prend tout ce
   qu'on lui donne (W3C WebCodecs §4.3 [NV : numéro], `decodeQueueSize` ne
   compte que ce qui n'est pas encore « soumis au codec ») et garde des images
   pour les réordonner. La voie comptait sur lui pour borner l'anneau : cinq
   morceaux partaient d'un coup, la 9ᵉ image arrivait dans un anneau de 8, et
   « la plus ancienne cède » jetait la prochaine image due.
2. **La dernière image manquée, des images tenues ou sautées dans la
   transition.** Pendant un AUTO l'horloge mène : le tic tombe sur la case de
   régie et dessine « la dernière image arrivée ». L'image due à cette case
   partait de la page à ce même instant (minuteur : retard médian 0,6 ms, p95
   4,5 ms, max 11 ms ; WHATWG HTML §8.6 [NV : numéro], un minuteur n'est pas
   garanti à l'heure), puis traversait un message : elle arrivait APRÈS le tic.
   Une course, pas un décalage — d'où le caractère intermittent.
3. **LANCER montrait l'image 1 au lieu de la 0.** La dernière sortie de
   l'ancienne source (un canvas à 60 i/s) tombait à moins d'une demi-période de
   la coupe : la règle « jamais deux sorties à moins d'une demi-case » écartait
   l'image 0.
4. **Le départ programmé partait au quantum** (`play(at)` : ± 64 trames,
   ± 1,33 ms), donc une fin « sur une case » tombait un rien avant ou après —
   le geste calé partait à la case k ou k + 1.
5. **Des comparaisons au rasoir** : un instant né d'un compte d'échantillons
   (1/48000 s = 20,8 µs) comparé à un instant de case avec 1 µs de jeu ; la
   règle de la demi-case comparée sans jeu (20 ms − 5 µs refusés, 20 ms
   acceptés), dans `render` ET dans le recalage de la grille (`anchor`).
6. **La voie n'était réveillée qu'à l'échéance de l'image suivante** quand
   l'horloge du fichier changeait d'état (`wake`) : au départ, l'image 1
   partait à son instant au lieu d'être donnée d'avance.

**Le choix : l'image porte l'instant de son son, et le mélangeur la garde.**

- **La voie image** (`web/container/video.ts`) compte elle-même ce que le
  décodeur détient (`inside`, ce qu'il garde pour réordonner : `hold`, appris
  au plus bas observé) : l'anneau ne déborde plus, quel que soit le décodeur.
  En lecture elle donne ses images **d'avance** (100 ms au plus,
  `AHEAD_MAX_MS` ; trois au plus), chacune avec sa date ET l'instant du
  contexte où son son joue (`contextAt`, à l'échantillon). Un arrêt, un saut :
  l'image tenue repart sans instant et retire ce qui était donné. `wake()`
  agit tout de suite.
- **Le mélangeur** (`IImageSource.start(push(frame, at, contextS?))`) fait de
  cet instant un instant de régie (`contextS + offset`, le quatrième nombre
  d'`IRegie.onLine`, passé à `IMixer.clock`). Le Worker reçoit toujours trois
  nombres ; l'image porte `when`.
- **Le cœur** (`web/mixer/core.ts`) garde ces images par source (`AHEAD` = 4)
  et les sert : à la case dont l'instant de régie les atteint (la règle des
  gestes : première case ≥ instant − `INSTANT_EPS`) quand l'horloge mène ; à
  leur date quand la source mène hors des cases. Leur date de sortie est
  recalculée de l'instant du son sur la droite des tics — plus un relevé
  d'horloge de la page. Un seul minuteur (le tic, ou une image gardée si elle
  vient avant).
- **Le départ à l'échantillon** : le processeur commence au milieu du quantum
  (`AudioWorkletGlobalScope.currentFrame`, Web Audio API §1.32) ; mesuré :
  départ réel − départ demandé = 0 et −5 µs.
- **Une seule finesse d'instant** : `INSTANT_EPS` = 0,1 ms (`switcher`),
  pour le départ d'un geste, la fin d'un AUTO, la case d'une image gardée et la
  demi-case. 0,1 ms : cinq échantillons à 48 kHz, 1/400 de case — au-dessus de
  l'arrondi d'un instant d'échantillon, très en dessous de ce qui se voit.
- **Une coupe armée** : la sortie de l'ancienne source à moins d'une demi-case
  avant elle est retenue (la case est à la source qui entre) ; une prise faite
  par un geste daté ou la fin d'un AUTO dessine tout de suite (la source qui
  entre est voulue à pleine cadence une seconde avant, sa texture rafraîchie à
  l'armement).

**Ce qui n'a pas été fait, et pourquoi** : pas de case d'avance sur la fin,
pas de seuil élargi au banc, aucun cas particulier par machine. La
correspondance des époques page / Worker reste une hypothèse du transport des
dates (mesurée au banc `clock` : écart ± 0,05 à 0,15 ms), mais l'image d'un
fichier n'en dépend plus.

**La preuve** [même machine, charge 2,4 à 3,6, 6 passages × 4 variantes, banc
rendu strict : chaque image du fichier une fois et dans l'ordre] :

| Variante            | Avant (2 passages)                                            | Après (6 passages)                                                                 |
| ------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| sortie, phase 0     | dernière image vue : 148 ; 1 tenue, 1 sautée ; retard 39,2 ms | 150 images, 0 tenue, 0 sautée ; la 149 sur sa case ; cible seule à 0 ms ; retard 0 |
| sortie, phase ½     | dernière image non lue ; 1 tenue, 1 sautée ; retard 21,1 ms   | 0 sautée ; 1 répétée (voir plus bas) ; la 149 vue ; cible seule à +20 ms           |
| lancer (2 passages) | n° 1 : image 0 à +2 ms ; n° 2 : première image = 1, à +41 ms  | image 0 sur la case de la coupe (0 ms), 25 cases de suite, écart max 0 ms          |
| images reçues       | 149 et 147 sur 150                                            | 150 sur 150 (`unseen` 0)                                                           |

24 passages sur 24 au vert, identiques. En phase ½ (le fichier calé à mi-case
de la régie) : une image est répétée au départ de l'AUTO — la sortie passe de
la grille du fichier aux cases de la régie, une demi-case plus loin (« Deux
grilles ») — et la prise tombe à la première case qui atteint la fin (+20 ms,
moins d'une case). C'est la conception, pas un défaut d'horloge.

**Non-régression** : `vitest` complet (1 rouge, connu d'avant :
`mediaImports`) ; banc `mixer` (écarts de sortie 39,6 / 40,1 / 40,7 ms contre
39,6 / 40 / 40,5 avant ; latence médiane 1,7 à 1,9 ms avant comme après, sur 6
et 9 passages) ; banc `clock` 60 s (tics du Worker : médiane 6,8 ms, max
10,0 contre 6,9 et 10,2 ; aucun tic en retard). Le passage `rec=1` du banc
`mixer` rend parfois « capture : empty » quand il suit les deux autres : 2 fois
sur 4 AVANT ce travail, 3 sur 4 après, jamais seul (10 sur 10) — un défaut du
banc ou de la prise, antérieur, à instruire à part.

**Budgets** (gzip) : Worker du mélangeur 7,56 → 7,97 / 8 Ko ; `web/mixer`
8,11 → 8,19 / 8,5 ; `web/container` 5,15 → 5,18 / 5,2 ; `switcher` 2,54 →
2,56 / 3 ; `web/clock` 2,22 → 2,23 / 2,5. Aucun relevé, mais le Worker du
mélangeur et `web/container` n'ont plus de marge (29 et 17 octets).

**Limites** : une source qui ne connaît pas ses images d'avance (webcam,
`<video>`, canvas) reste datée à l'arrivée — rien d'autre n'est possible sans
tampon, donc sans latence : un choix de l'auteur, pas pris ici. Une image
donnée par une page en retard de plus de son avance (100 ms) sort à son
arrivée. Pi 3 et Safari : non mesurés.

### D19 — Les sources générées : la mire et le décompte [les six points validés par l'auteur le 2026-12-18 ; étapes 1 à 3 faites le 2026-12-18 : `media/generate`, le calcul pur ; la mire faite par le cœur du mélangeur, `colorBarsSource` ; les signaux de réglage de la console, voir l'amendement ; étape 5 faite le 2026-12-21 : le décompte, deux modes, et les bancs « countdown » et « sync », voir l'amendement du 2026-12-21 ; étape 6 faite le 2026-12-21 : `normes.md`, `api.md` et le plan de migration]

**Le besoin.** Une régie s'aligne sur une mire avant de prendre l'antenne, et
part au programme sur un décompte. Dans la console, la « Mire 1 kHz » n'est
qu'une démo de l'application (`consoleDemo/sources.ts` : un oscillateur à
−20 dBFS de crête, sans image ni identification des voies). Ordre de D16
(2026-12-17) : les sources générées — mire, décompte — avant la gestion des
blancs. Veille du 2026-12-18, normes lues sur leurs textes :
`veille-mire-2026-12-18.md`. Rien ici n'est inventé : chaque valeur cite sa
norme ; ce qui n'en a pas est marqué [A].

#### La décision

1. **La mire image est SMPTE RP 219-1:2014** (reprise d'ARIB STD-B28), par
   défaut :
   - géométrie de l'annexe C — pour 1920 × 1080 et 1280 × 720, les tables
     **littéralement** (jeu « entiers pairs », que le 4:2:2 exige : Tables
     C.1 à C.4 (b), hauteurs Table C.5) ; pour toute autre taille, les mêmes
     fractions de la ligne et de la hauteur (§C.1 : « scalable »), largeurs
     arrondies au pair, la somme tenue égale à la largeur [A] ;
   - valeurs Y'CbCr de l'annexe B (8 bits pour une sortie 8 bits, 10 bits
     pour une sortie 10 bits), BT.709, plage réduite (ST 274) ;
   - fronts de 55 ns de 10 à 90 %, forme « sinus carré intégré » (§4.2,
     « shall ») : à 74,25 MHz (1080 et 720), ≈ 4,1 échantillons ; pour une
     autre fréquence d'échantillonnage, la même durée en échantillons de la
     ligne [A] ;
   - les sous-motifs sont des **réglages** : `*1` gris 40 % et `*4` gris
     15 % (réglables, §4.1), `*2` blanc 75 % / blanc 100 % / +I / −I,
     `*3` noir ou +Q (−I et +Q liés, §4.1), `*5`/`*6` sous le noir et
     au-dessus du blanc (liés, §4.1) ; défauts : ceux de la norme (gris 40 %,
     blanc 75 %, noir, noir, blanc) ;
   - **variante** : barres UER 100/0/75/0 (UIT-R BT.471-1, Fig. 1 b), huit
     barres plein écran, pour qui l'attend ;
   - **aucun texte dans la mire** : RP 219-1 n'en met pas ; un ident écrit,
     s'il vient, est une couche à part [A].
2. **La mire est construite en Y'CbCr, pas dessinée en RGB.** Le PLUGE −2 %
   (Y 8 bits = 12) et les options `*5`/`*6` (1 et 254) sont hors de ce
   qu'un R'G'B' 0–255 donne une fois converti en plage réduite : un dessin
   WebGL ou 2D les ramène au noir (16) et au blanc (235), la mire mentirait
   en silence. L'image est donc calculée **une fois**, plans I420 remplis
   des codes de l'annexe B, et enveloppée dans une `VideoFrame` I420
   (`colorSpace` : primaires, transfert et matrice BT.709,
   `fullRange: false`). En **passage direct** (la mire seule à l'antenne,
   à la taille de la sortie), cette image EST la sortie : les codes
   arrivent tels quels à l'encodeur. Dans une transition (rendu WebGL, en
   RGB), le −2 % et les options `*5`/`*6` sont écrêtés : c'est dit dans
   la tranche (« mire exacte : seule à l'antenne »), pas caché. Ce qu'en
   font l'encodeur de Chrome et celui de Safari (I420 reçu tel quel, ou
   reconverti) : **non vérifié**, le banc le dit avant toute livraison.
3. **Le son d'alignement : un tampon calculé une fois, lu en boucle.**
   - Niveau **en crête**, comme le définissent les deux normes : **1/8 de
     la pleine échelle** par défaut (UER R 68, Table 1 : 0FFF en 16 bits,
     note 2 : 1:8, −18,06 dBFS), **1/10** en réglage (SMPTE RP 155 §2.1 :
     0CCD en 16 bits, −20 dBFS) ; le niveau choisi est **déclaré** sur la
     tranche et dans les métadonnées de la prise (UIT-R BS.1726,
     recommande 1).
   - Stéréo : 1 kHz, voies **cohérentes et en phase**, la gauche coupée
     **0,25 s toutes les 3 s** (UER R 49, Table 2, notes 2 et 3), la coupure
     en fin de période (Tech 3304, Figure 1 : tonalité de 0 à 2,75 s).
     R 49 ne fixe pas la forme de la coupure : elle tombe sur un **passage
     par zéro** du sinus, sans rampe, durées exactes [A]. 1 kHz fait un
     nombre entier de périodes en 2,75 s et en 3 s, qui font un nombre
     entier d'échantillons à 48 kHz (132 000, 144 000) comme à 44,1 kHz
     (121 275, 132 300) : la coupure tombe sur un échantillon nul, la
     phase comptée depuis le début du tampon [A].
   - Un master **5.1** : la séquence **BLITS** (UER Tech 3304 §4.1 :
     13,4 s, idents par voie à −18 dBFS, « stéréo » 1 kHz, contrôle de
     phase 2 kHz à −24 dBFS) ; **7.1 et au-delà** : la séquence multicanal
     UER (§4.2 : 3 s de 1 kHz cohérent, idents de 0,5 s dans l'ordre
     horaire depuis l'avant gauche, LFE à 80 Hz continu ; la durée exacte
     des silences est relevée sur la Figure 3 et prouvée par un test au
     moment du code). Les voies dans l'ordre de la lib (D14).
   - Lu par un `AudioBufferSourceNode` en boucle (3 s, ou 13,4 s pour
     BLITS : 144 000 et 643 200 échantillons à 48 kHz, entiers aussi à
     44,1 kHz) : la phase est continue d'un tour à l'autre, **aucun calcul
     par bloc** sur le fil audio.
4. **Le décompte : 10 → 0, calé sur l'amorce de R 49.** Aucune norme ouverte
   ne décrit le décompte d'un diffuseur (veille, §4). Ce qui l'est : 8 s de
   noir ou d'appel puis 2 s de noir et silence avant le programme (UER R 49,
   Table 2), et la marque **flash + blip** (UER R 37 : une image de blanc
   crête, et 1 kHz au niveau d'alignement pendant la même image). D'où :
   - 10 → 3 affichés, un chiffre par seconde ;
   - sur la case du « 2 » : **flash + blip** — une image de blanc 100 %, et
     1 kHz au niveau d'alignement pendant **une période d'image** (1 920
     échantillons à 48 kHz en 25 i/s), commençant sur l'échantillon de
     début de la case ;
   - 2 s de noir et silence, puis 0 = la première image du programme ;
   - le 0 est un **instant de régie** (D18, « Les usages précis ») : le
     décompte ne part qu'avec les gestes datés (D18, étape 3) — avant,
     il n'est pas écrit.
5. **Le flash + blip mesure la synchro.** Dans une prise, l'image du flash
   et le premier échantillon du blip donnent l'écart son/image sans clap,
   jugé contre UER R 37 (par étage : son 5 ms en avance à 15 ms en retard ;
   bout à bout : 40 / 60 ms) et UIT-R BT.1359-1. C'est le banc « sync »
   qui remplace les claps du 2026-12-18 (+30 ms mesurés à l'oreille et à
   l'œil).
6. **Une source, une tranche** : la mire (image + son) est UNE tranche,
   comme une webcam ; type `broadcast` — un signal d'alignement ne
   s'égalise pas, ne se compresse pas (D3). Le décompte de même.

#### Où vivent les pièces

- **Le calcul est pur et isomorphe** : plans I420 de la mire, tampons des
  sons d'alignement — des tableaux typés, sans DOM ni Web Audio, utilisables
  aussi sous Node (fixtures de tests, serveur). Une **entrée à part**,
  proposée `@nodefony/media/generate` (budget à demander, mesure en main ;
  `package.json` à ne toucher qu'avec l'accord de l'auteur).
- **L'image naît dans le Worker du mélangeur**, là où bat la grille (D18) :
  une source générée n'a pas de trajet page → Worker, et le flash tombe sur
  sa case. Le Worker charge le calcul **à la demande** (`import()`), comme
  `local.ts` côté page, pour que `mixer.worker` (6,26 / 6,5 Ko) ne grossisse
  que d'un message (`add` avec la description de la source). Qu'un
  `import()` dans le Worker sorte en morceau à part avec la construction
  actuelle : **à vérifier** ; sinon, l'image est calculée dans la page et
  transférée une fois (une poignée, pas de copie) — `rollup.config.ts`
  n'est pas touché sans accord.
- **Le son est dans la page** (Web Audio) : un `AudioBufferSourceNode`
  branché comme source `node` de la tranche.
- **Coût** : la mire est **une** image ; elle sort en passage direct, une
  fois, puis l'enregistreur l'allonge (D18, « répétitions pour qui les
  veut », faux par défaut) ; aucune allocation par image. Le secours ne la
  surveille pas (une image fixe n'est pas une panne, comme `fromCanvas`).
  Le décompte : une image neuve par seconde (chiffre dessiné dans un
  `OffscreenCanvas` du Worker : le RGB y suffit, ni sous-noir ni
  sur-blanc), plus le flash et le noir. Chaque `VideoFrame` fermée sur
  tous les chemins.

#### Critères de test

- **Unitaires (vitest)** : au centre de chaque zone, les codes Y/Cb/Cr égalent
  l'annexe B (8 et 10 bits) ; largeurs et hauteurs égalent les Tables C.1 à
  C.5 en 1080 et 720 ; la somme des largeurs vaut la ligne pour toute
  taille ; un front fait 55 ns ±10 % de 10 à 90 % ; liaisons −I/+Q et
  `*5`/`*6` ; crête du son = 1/8 (ou 1/10) à un pas de quantification ;
  coupures de 250 ms exactes (48 kHz), une toutes les 3 s, à gauche
  seulement ; voies en phase ; BLITS : instants et fréquences du §4.1 ;
  boucle sans saut de phase.
- **Banc « mire »** (Chrome et Safari, Mac ; dans `app/frontend/src/tests/`) :
  une prise de la mire seule à l'antenne, relue par ffmpeg zone par zone
  (`signalstats`) : codes à ±1, PLUGE −2 % présent ; la même pendant un
  fondu : l'écrêtage attendu, mesuré ; son : crête, instants des coupures.
- **Banc « sync »** (avec le décompte) : écart flash/blip d'une prise,
  contre R 37 par étage.

#### Dans quel ordre (une étape, un module)

1. Lib : le calcul pur (mire RP 219-1 et barres UER ; sons stéréo, BLITS,
   multicanal UER) et ses tests ; budget de l'entrée proposé à l'auteur.
2. Lib : la source générée dans le mélangeur (message `add`, image I420,
   passage direct) ; le chargement à la demande vérifié.
3. Console et application : la tranche « Mire » (image + son, niveau
   déclaré, réglages des sous-motifs) dans l'onglet Sources ; la démo
   synthé reprend la mire de la lib. — Élargie : voir l'amendement.
4. Banc « mire » (Chrome, Safari) : rien n'est dit livré avant.
5. Le décompte et le banc « sync » — après les gestes datés (D18,
   étape 3).
6. Skill (`references/normes.md` : les normes de la veille, références
   seules ; `api.md`) et le plan de migration. [Faite le 2026-12-21 : neuf normes
   ajoutées à `normes.md`, avec la section qui fonde chaque choix ; `api.md`
   documente `media/generate` en entier, et `colorBarsSource` et
   `plugeSource` du mélangeur ; le guide des tests (`tests/README.md`) dit ce qui couvre D19 sous Node
   et quels bancs restent dans l'application.]

**Écarté** : dessiner la mire dans un canvas (le −2 % disparaît) ; un
`OscillatorNode` avec des coupures programmées (à replanifier sans fin, et
la coupure ne tombe pas sur un zéro) ; une rampe sur les coupures (R 49 n'en
demande pas, elle allongerait la coupure mesurée) ; la mire HDR (UIT-R
BT.2111) tant que la lib sort du BT.709 — un chantier à part, voir
l'amendement.

**Questions ouvertes** : le nom de l'entrée et son budget ; un ident écrit
(nom de la régie, heure) au-dessus de la mire, ou rien.

**Tranché le 2026-12-21 — l'ordre des voies de la séquence UER en 7.1.** La
Figure 3 de Tech 3304 ne montre que le 5.1 ; le texte de §4.2 suffit : « dans
l'ordre horaire depuis l'avant gauche ». Une fois les angles posés (D14 : avant
±30°, latéraux ±90°, arrières ±135°, BS.2051-3 système I), l'ordre est fixé
par la géométrie : **L, C, R, SR, BR, BL, SL** (canaux 0, 2, 1, 7, 5, 4, 6 de
la lib), le LFE à 80 Hz continu à part ; identification de 8 s (note 1), tour
de 11 s [A : lecture du texte, la figure ne le montre pas]. Code :
`generate/lineup.ts` (tri horaire par azimut) ; test :
`clientMediaGenerate.test.ts`, « séquence UER en 7.1 ». Reste l'essai à
l'oreille sur l'ampli (D21, étape 1).

#### Amendement du 2026-12-18 — les signaux de réglage (étape 3, élargie par l'auteur)

L'auteur a élargi l'étape 3 : la démo synthé ne garde que ses trois boucles ;
la mire ET les autres signaux d'alignement vont dans l'onglet Sources, une
section « Signaux de réglage », chacun expliqué (à quoi il sert, comment les
régisseurs son et image s'en servent). Veille du même jour, textes lus :
`veille-reglage-2026-12-18.md`.

- **Mire** : l'image RP 219-1 (ou UER 100/0/75/0) et le son R 49 stéréo dans
  UNE tranche `broadcast`, fader à 0 dB, le son suit l'image ; le niveau
  d'alignement se choisit (R 68 −18 dBFS ou RP 155 −20 dBFS de crête) par un
  gain sur le tampon calculé une fois ; les sous-motifs `*1` à `*6` réglables.
- **PLUGE** : UIT-R BT.814-4, annexe 2 (normative), HD — niveaux de la
  Table 2, places des Tables 4 et 5, bornes incluses (note de la Figure 2).
  Image seule, faite par le mélangeur comme la mire (`plugeSource`,
  `IGeneratedImage` devient une union `bars` | `pluge`). Le texte ne dit pas
  l'ordre des fines bandes, ni la chrominance, ni le 720p : alternées clair
  puis sombre, chrominance neutre, coordonnées mises à l'échelle [A].
- **Bruit rose, bruit blanc** : SMPTE ST 2095-1:2023, Table 1 — bande 10 Hz à
  22,4 kHz (−3 dB, Butterworth d'ordre 4), crête 11,5 à 12 dB, période d'au
  moins 10 s, chaque tiers d'octave de 20 Hz à 16 kHz à ±0,25 dB.
  `calibrationNoise` le fait dans le domaine des fréquences [A] : amplitude
  exacte par raie, phases d'un générateur déterministe, FFT inverse sur
  2^19 points — un bruit périodique, sans jointure à la boucle, dont les
  tiers d'octave tombent juste par construction (un filtre rose temporel ne
  les tient qu'à un tirage près). Le générateur d'exemple de la norme
  (annexe, informative) n'est pas repris. Deux niveaux efficaces : −18 dBFS,
  le niveau d'alignement de l'écoute de référence (UER Tech 3276 §2.5 ;
  UIT-R BS.1116-3 §8.4.1), et −21,5 dBFS (ST 2095-1). Ni Tech 3276 ni
  BS.1116-3 ne disent si leur dBFS est RMS ou AES17 (3 dB d'écart, ST 2095-1
  §4.6 à 4.8) : RMS ici [A]. Tranches `music` mono, coupées à l'arrivée :
  on vise une enceinte (balance, placement) avant d'ouvrir le mute.
- **Critères de test ajoutés** : PLUGE, codes de la Table 2 aux bornes des
  Tables 4 et 5 en 8, 10 et 12 bits, et une autre taille ; bruit rose,
  chaque tiers d'octave de la Table 1 à ±0,25 dB, crête 11,5 à 12 dB,
  niveau à ±0,10 dB, ±0,75 dB par seconde et ±2 dB par 125 ms, deux voies
  décorrélées, le même signal à chaque appel ; bruit blanc, +3 dB par octave.
- **Budget** : `media/generate` mesure 4,31 Ko gzip avec le PLUGE, le bruit et
  sa FFT — au-dessus des 3,5 Ko ; porté à 4,5 Ko (accord de l'auteur, 2026-12-18).
- **Le HDR, un chantier à part** (et non plus « écarté ») : HDR est un
  concept ; ses formats ouverts sont HDR10 (PQ, SMPTE ST 2084, primaires
  BT.2020) et HLG (UIT-R BT.2100), Dolby Vision est propriétaire. La mire HDR
  ouverte existe (UIT-R BT.2111, variantes PQ et HLG ; BT.814-4 a ses PLUGE
  PQ et HLG) et son calcul est du même ordre que celui-ci. Ce qui manque est
  la chaîne : le mélangeur, l'antenne et l'enregistreur sont en BT.709 SDR —
  une mire HDR y serait convertie, donc fausse. À ouvrir comme chantier
  « chaîne HDR » (BT.2100 du mélangeur au fichier), dont la mire BT.2111
  serait la première pièce ; non décidé.

- **Mesuré au banc « mire »** (`benches/mixer/bars.page.ts`, 2026-12-18 ;
  Chrome 159 et Safari 27.2, macOS, mélangeur dans le Worker) : à la sortie
  du mélangeur, la mire et le PLUGE sont identiques octet pour octet à
  `colorBars` / `pluge` ; dans la prise MP4, écart de 1 code au plus sur
  la mire, 2 sur le PLUGE (dont le −2 %, Y 12), son à ±0,1 dB de son niveau
  efficace. Le banc a trouvé trois défauts :
  - un lecteur qui arrive (une prise lancée sur une source immobile) ne
    recevait rien jusqu'au changement suivant — il reçoit l'image tenue ;
  - après un fondu, la première image en passage direct sortait comme une
    répétition, que l'enregistreur ignore — une image jamais sortie sort
    pour tous ;
  - l'encodeur H.264 MATÉRIEL de Chrome (macOS) qui a reçu une image RGB y
    convertit les images I420 suivantes : le sous-noir est écrêté (Y 12 →
    16), et pas seulement pour la mire, pour toute source en passage direct
    après un dessin. L'encodeur logiciel et Safari restent exacts (bancs
    `subblack`, `subblackfix`, page autonome hors de la lib). Contournement dans
    l'enregistreur : une image YUV après une image RGB part dans un
    encodeur NEUF (l'ancien finit de rendre, la piste reste dans l'ordre) —
    une image clé par passage du dessin au passage direct. Ticket Chromium
    déposé par l'auteur le 2026-12-18 : issues.chromium.org/issues/598655800 ;
    contournement à garder tant qu'il n'est pas corrigé.
- **Hors de ce chantier, constaté** : dans Safari 27.2, une prise du
  mélangeur dans la PAGE (`worker: false`, le repli) fait tomber la page,
  mire ou non (banc `mixer`, `worker=0&rec=1`) — la signature de WebKit
  #335907 (SIGILL dans `SharedVideoFrameWriter::writeBuffer`). Le Worker,
  chemin par défaut, n'est pas touché. **Corrigé le 2026-12-31** : l'image du
  canvas de la page est datée 0 (`web/mixer/host.ts`), sa date va à part ;
  bancs `mixer` (`worker=0&rec=1`) et `composition` (`worker=0`) verts.

#### Amendement du 2026-12-21 — le décompte (étape 5) : deux modes, DIRECT par défaut

Le point 4 décrivait UN décompte, à l'antenne. L'auteur a demandé comment font
les régies : en direct, on n'envoie pas d'amorce à l'antenne — le décompte se
fait à l'interphone et sur les écrans de la régie [A : l'usage, aucune norme
ouverte ne le fixe] ; l'amorce (R 49) est pour ce qui s'enregistre ou
s'échange. D'où **deux modes, DIRECT par défaut** (décidé
par l'auteur le 2026-12-21), sur le master image : un sélecteur DIRECT / AMORCE,
DÉCOMPTE (le 0 dans 10 s) et DÉCOMPTE À… (le 0 à un timecode de régie saisi).
Dans les deux, le 0 est un INSTANT DE RÉGIE et une coupe armée (D18) vers la
source en PRÊT au clic, figée ; sa case est décidée dans le mélangeur.

- **DIRECT** : rien du décompte ne va à l'antenne. Sur l'écran PRÊT (du HTML
  par-dessus, jamais dans une image) : le chiffre entouré, puis à 3 s du 0 le
  bandeau « AU 0 → source · PRÊT À PARTIR » ou « PAS PRÊT ». L'invariant :
  **la coupe du 0 est armée si et seulement si la source visée est prête** —
  armée dès qu'elle l'est, désarmée dès qu'elle ne l'est plus, réarmée si elle
  le redevient (jusqu'à 2 cases du 0). Aucun instant de décision, donc aucune
  course à cet instant. Pas prête au 0 : rien ne part, « 0 passé » est dit,
  l'opérateur décide. « Prête » : le mélangeur en a reçu une image et ne la dit
  pas figée (le secours) ; un fichier, selon sa platine — il est PRÉROULÉ à 3 s
  du 0 (programmé à l'échantillon), son image 0 tombe sur la case du 0.
- **AMORCE** : l'horloge de décompte passe à l'antenne. Deux coupes armées au
  clic : l'entrée de l'amorce à 0 − 10 s, le 0 vers la source visée — qui tombe
  QUAND MÊME (l'amorce a été vue, il faut en sortir ; une source pas prête est
  dite, en rouge). De 10 à 3 : un chiffre par seconde, en **silence** (décidé) ;
  à 0 − 2 s : UNE image de blanc 100 % et un blip de 1 kHz d'une image, crête
  1/8 (R 37, R 68) ; puis noir et silence jusqu'au 0 (R 49, Table 2). L'amorce
  entrée, PRÊT montre la source visée ; après le 0 il revient à la source
  d'avant [A].
- **Décidé par l'auteur le 2026-12-21** : pas de balayage du cercle en v1 (25
  dessins par seconde dans le Worker qui bat la grille, pour aucune précision
  de plus — le flash la donne) ; en DIRECT, un CUT à la main pendant le
  décompte le RÉARME (le direct continue, le rendez-vous tient), sauf si la
  source visée est passée à l'antenne (fini) ; la tranche d'amorce est créée
  en passant en AMORCE, jamais retirée toute seule ; une AMORCE demandée à
  moins de 10 s (et 2 images) du 0 est refusée, dite — une amorce tronquée
  n'en est pas une.
- **AMORCE, les cas limites** [A] : annuler à l'antenne = une coupe vers la
  source d'avant (si elle n'est plus là : l'amorce reste, à l'arrêt, et c'est
  dit) ; un geste à la main AVANT l'entrée réarme les deux coupes, PENDANT
  l'amorce il la rompt, sans coupe de retour (l'opérateur a repris la main) ;
  refusée, dit : ROUE LIBRE, transition en cours, antenne au noir, amorce pas
  branchée ou pas encore faite.

**La lib** (additif) :

- `countdownSource({ zeroS?, ident? })` (`web/mixer`) : une image générée de
  plus (`IGeneratedImage`, variante `countdown`), dans le morceau chargé à la
  demande. À l'arrêt : « 10 » et l'identification. Lancée : **chaque image est
  faite et donnée au cœur 1,5 s d'avance avec SON instant de régie** — le cœur
  la sert à sa case, exactement comme l'image d'un fichier (amendement du
  2026-12-20). Aucun minuteur ne décide d'une case. Une image et un réveil par
  seconde ; le morceau tient 4 images au plus, le cœur 3 d'avance (il en garde
  4). Le flash et le noir sont des aplats I420 (Y 235 / Y 16), exacts en
  passage direct ; les chiffres, un canvas. Hors du morceau : une ligne dans
  l'hôte (l'instant de l'image relayé), et la page qui joint la cadence et
  l'instant du 0 sur l'horloge du cœur (il ne sert qu'à PRÉPARER à temps).
- `blip({ sampleRate, fps?, crest? })`, `LEADER_S`, `LEADER_FLASH_S`,
  `LEADER_LAST_DIGIT` (`media/generate`) ; `timecodeToSeconds` (`web/clock`).
- Le blip est branché par l'APPLICATION : un `AudioBufferSourceNode` par
  décompte, parti à `round((zeroS − 2 − offsetS) × fréquence) / fréquence`,
  reprogrammé si `offsetS` change. La lib donne le tampon et la règle
  (`references/api.md`).
- Le Switcher, le cœur et le protocole ne changent pas.

**Budgets** (gzip, mesurés le 2026-12-21) : `web/clock` 2,23 → 2,34 Ko (2,5) ;
`media/generate` 4,39 → 4,49 Ko (4,5) ; `web/mixer` 8,18 → 8,31 Ko (8,5) ; son
Worker 7,97 → 7,98 Ko (8) ; le morceau des images générées 3,2 → 4,3 Ko (hors
budget : chargé à la demande). L'auteur avait accordé 8,1 Ko au Worker et
4,75 Ko à `media/generate` SI la mesure dépassait : elle ne dépasse pas, aucun
budget n'est relevé. Les deux sont au ras (21 et 7 octets) : le prochain ajout
les relèvera.

**Mesuré** (Mac Intel i9-8950HK, 12 fils, macOS ; 2026-12-21) :

- **Banc « countdown »** (DIRECT) : Chrome 159 (charge 2,5 à 3,6), 5 passages
  × 7 cas, 35 verts ; Safari 27.2 (charge 2,5 à 3,6), 35 verts. Le 0 à 0 ms de
  son instant ; l'image 0 d'un fichier sur la case du 0, puis 25 cases de
  suite, écart max 0 ms (Chrome) ; un canvas : la case du 0 est la cible, la
  précédente l'antenne d'avant ; source jamais prête : rien n'est armé de bout
  en bout, aucune prise ; prête à 1,5 s du 0 : armée à ce moment, partie sur
  sa case ; figée avant le 0 : désarmée, aucune prise ; un CUT à la main à 3 s
  du 0 : débordé puis réarmé, parti sur sa case.
- **Le banc a trouvé un défaut du code** : le minuteur qui préroule le fichier
  à 3 s du 0 compte sur l'horloge du système, le 0 est un instant de régie.
  Rappelé une fraction de milliseconde trop tôt, le décompte jugeait « pas
  encore » et plus rien ne préroulait : la coupe partait sur un fichier
  arrêté, son image 0 tenue. Safari : 2 à 3 passages sur 5 ; Chrome : un sur
  35, un jour de charge — pris d'abord pour un effet de la charge, à tort.
  Corrigé (le minuteur attend le reste, test à l'appui) ; depuis, 35 sur 35
  dans les deux.
- **Banc « sync »** (AMORCE, une prise MP4 relue par ffmpeg ; Chrome 159,
  charge 3,0 à 3,7) : 5 passages × 4 cas, 20 verts, deux séries. Écart début
  du blip − image du flash : **de −0,09 à +0,10 ms** sur 30 prises (5
  échantillons au plus), les deux estimateurs à 0,02 ms l'un de l'autre —
  contre −5 / +15 ms permis à un étage (R 37). UN flash, long d'une case,
  suivi du noir ; silence hors du blip ; crête −17,8 à −18,0 dBFS. Cœur dans
  le Worker ou dans la page : pareil. Annulée à 5 s du 0 : ni flash ni blip
  dans la prise, retour à la source d'avant. Source visée sans image : le 0
  tombe quand même.
- **Safari 27.2, « synchro » : pas au niveau de Chrome, cause non isolée.**
  Cœur dans le Worker, 6 prises : le son de **+0,3 à +22,7 ms** après le
  flash (0,3 ; 3,9 ; 10,2 ; 13,7 ; 22,7) — dans la tolérance de bout de chaîne
  (60 ms), une fois hors de celle d'un étage (15 ms). L'entrée et le 0 tombent
  à 0 ms, le flash dure une case, la crête est juste : reste à savoir si
  l'écart vient de la prise (Safari enregistre à cadence variable : 53 à 202
  images pour 12,6 s, la date d'une image y est celle de sa capture) ou de
  l'antenne. Cœur dans la PAGE (le repli, pas le chemin par défaut) : la page
  de Safari tombe pendant la prise, 3 fois sur 3 — non diagnostiqué ; le banc
  « mixer » dans la page, sans prise, passe.
- **Le banc a trouvé une erreur de mesure, pas de code** : le premier
  échantillon décodé d'une piste AAC n'est pas à 0 (l'amorce du codeur, retirée
  par la liste de montage) ; sans en tenir compte le son paraissait 1,9 ms en
  avance (`references/mesures.md`).
- **Pas mesuré** : le Pi (aucun banc n'y a tourné) ; l'écart image/son de
  Safari à l'antenne, hors de toute prise ; l'amorce avec une police absente
  du système ; un rendez-vous à plus de quelques minutes (l'horloge de
  l'amorce est recalée 10 s avant son entrée — testé sous Node, pas au banc).
- **Constaté en rejouant « mixer »** (sans rapport avec le décompte) : sa
  variante `worker=1&rec=1` rend « capture : empty » 2 fois sur 3 sous
  Chrome 159 — autant sur le code d'avant cette étape (3 sur 3, mesuré sur
  une copie de travail du commit précédent). À voir à part.

**Écarté** : le balayage du cercle (v1, voir plus haut) ; pousser le flash sur
un minuteur du Worker (sa gigue est celle d'une case) ; relayer la droite de
régie au morceau des images générées (plus juste en cas de saut de l'horloge,
mais des octets dans le Worker, qui n'en a plus — l'instant du 0 joint par la
page suffit, la précision vient de l'instant de régie de chaque image) ;
conditionner le 0 de l'AMORCE à « prête » (l'antenne resterait au noir).

**Reste ouvert** : Safari (l'écart de « synchro », la page qui tombe en repli) ;
l'identification montrée sous l'horloge (aujourd'hui le nom
de la source qui partira) ; le son de 10 à 3 si une régie le veut un jour (un
bip par seconde : R 49 dit « silence ou appel ») ; le décompte sur le Pi.

### D20 — Forme d'onde et vecteurscope dans le master image [principe validé par l'auteur le 2026-12-18 ; à faire APRÈS la migration de la lib dans le core — l'idée est gardée ici]

**Le besoin.** Une mire (D19) ne sert qu'avec des appareils pour la lire. En
régie, l'ingénieur de la vision a deux écrans de mesure à côté des images :
le **moniteur de forme d'onde** (la luminance de chaque ligne : x = position
dans la ligne, y = niveau, de 0 % au noir à 100 % au blanc) et le
**vecteurscope** (la couleur de chaque point : l'angle est la teinte, la
distance au centre la saturation ; les barres d'une mire tombent dans des
cases dessinées). Ils montrent ce que l'œil ne voit pas : un gain de trop,
un noir relevé (plage convertie deux fois), une formule SD (BT.601) au lieu
de HD (BT.709), une saturation fausse. Sans eux, la mire de la console ne
peut que se regarder. Maquette : `mesures-image.html` (elle
simule ces quatre défauts sur une mire simplifiée).

#### La décision (cinq points proposés, validés dans le principe)

1. **Calculés par la carte graphique, dans le Worker du mélangeur**, sur la
   texture de l'antenne qu'il tient déjà : chaque point d'une image réduite
   (ordre de grandeur 480 × 270, ≈ 130 000 points [A]) est un sommet, lu
   dans la texture par son numéro (`gl_VertexID`, `texelFetch`, aucun
   tampon de sommets), posé à sa place de mesure et ajouté par mélange
   additif dans une texture d'accumulation, puis affiché avec une courbe de
   luminosité [A]. La page ne recopie aucune image.
2. **Fermés, ils ne coûtent rien** : ni passe de rendu, ni code — le calcul
   est un morceau chargé à l'ouverture, comme la mire (D19).
3. **Ils lisent l'antenne**, ce qui part ; le PRÊT au choix ensuite.
4. **Affichage** : un panneau « Mesures » sous les deux écrans du master
   image, forme d'onde à gauche, vecteurscope à droite ; leur canvas est
   transféré au Worker (`OffscreenCanvas`), comme l'écran d'antenne.
   Cadence : chaque image de l'antenne ou une sur deux, à décider à la
   mesure [A].
5. **Graduations** : forme d'onde en % de la plage nominale (Y' 16 → 0 %,
   235 → 100 % en 8 bits ; plage réduite de BT.709), lignes à 0, 25, 50,
   75 et 100 %, le hors-plage marqué ; vecteurscope en Cb (horizontal) et
   Cr (vertical), les cases aux codes des barres 75 % de SMPTE RP 219-1
   annexe B — les valeurs que les tests de `colorBars` vérifient déjà. La
   taille des cases n'est fixée par aucun texte lu à ce jour [NV] : [A] à
   la veille.

#### Avant le code

- **Veille** : UER R 103 (tolérances de gamme du signal ; de mémoire, de
  −1 % à 103 % [NV]) ; ce que les normes disent des graticules, s'il y en a
  [NV].
- **Critères de test** : la mire RP 219-1 seule à l'antenne — chaque marche
  de la forme d'onde à la hauteur de son code (à un pas de l'image réduite
  près), chaque maximum du vecteurscope dans sa case ; un défaut injecté
  (gain, matrice) déplace ce qu'il doit ; coût d'une image mesuré au Mac
  (passe de rendu, aucune allocation par image), sans recul de cadence de
  l'antenne ; rien de calculé panneau fermé.

**Plus tard, en options** : parade RGB ou Y'CbCr, histogramme, fausses
couleurs, mesures HDR (avec le chantier « chaîne HDR », D19 amendement),
mesure du PRÊT et des tranches.

**Ordre** : après la migration de la lib dans nodefony-core (décision de
l'auteur du 2026-12-18) ; une étape, un module : veille, puis le calcul
dans le cœur du mélangeur et ses tests, puis le panneau.

### D21 — La tranche multicanale [décidé par l'auteur le 2026-12-18]

**Le besoin.** Deux sources ont plus de deux canaux qui doivent arriver
chacun à SON enceinte : le son d'alignement d'un master 5.1 ou 7.1 (D19 : la
séquence BLITS, UER Tech 3304 §4.1, ou la séquence multicanal de l'UER, §4.2,
déjà calculées par `lineup`) et un fichier 5.1 ou 7.1 (tranche fichier,
lecteur multipiste). BLITS ne sert qu'à vérifier chaque enceinte une à une :
mélangé en stéréo, il ne prouve plus rien.

**Le constat (code lu le 2026-12-18).**

- `AudioGraph.attachSource` : toute source non `broadcast` sort par un
  `GainNode` à **2 canaux `explicit`** ; `ISourceLayout.output` n'accepte que
  `"mono"` ou `"stereo"` (`MediaGraphError` `unsupported`). Un fichier 5.1
  est donc mélangé en stéréo dès l'entrée de sa tranche.
- Une source `broadcast` n'a aucun nœud (sa sortie est sa source), son fader
  et son mute sont des `GainNode` sans contrainte : ses N canaux passent. Mais
  l'étage `route` du placement (D14, point 7) est un passage à **2 canaux** :
  elle arrive sur la paire avant, mélangée.
- `ChannelStrip` est construite pour la stéréo : somme et différence
  ½(G ± D) (mono, dialogue), `StereoPannerNode` (balance),
  `DynamicsCompressorNode` (nuit).

**Ce que permet la norme** (Web Audio API 1.1, Editor's Draft du 17 novembre
2026, copie `skill/references/w3c/webaudio.html`, tableaux « Property /
Value » de chaque nœud) :

| Nœud                                                                     | Canaux                                                                  | Dans une tranche à N canaux                   |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------- | --------------------------------------------- |
| `GainNode` (§1.20), `BiquadFilterNode` (§1.13), `WaveShaperNode` (§1.31) | `channelCountMode` `"max"` : autant que l'entrée                        | trim, coupe-bas, égaliseur, fader, mute, duck |
| `DynamicsCompressorNode` (§1.19), `StereoPannerNode` (§1.30)             | « The channel count cannot be greater than two » (`NotSupportedError`)  | **non** : ni compresseur, ni balance          |
| `PannerNode` (§1.27), `ConvolverNode` (§1.17)                            | deux au plus, même phrase                                               | un par canal (casque, ci-dessous)             |
| `AnalyserNode` (§1.8)                                                    | mesure sur l'entrée **descendue en mono** (« Time-Domain Down-Mixing ») | un analyseur par canal, après un séparateur   |
| `ChannelSplitterNode` (§1.15), `ChannelMergerNode` (§1.14)               | un canal par sortie, par entrée                                         | vu-mètres, routage canal par canal            |

Et la descente 5.1 → stéréo de la norme (§4.5) : `L + √½·(C + SL)`,
`R + √½·(C + SR)`, LFE omis, sans normalisation — exactement le
`downmixMatrix` du modèle (D14 : ITU-R BS.775-3, tableau 2 ; pour le 7.1,
que ni BS.775 ni §4.5 ne définissent, la règle du surround étendue).

**Décision.**

1. **Une tranche est multicanale quand sa source déclare une disposition
   nommée** (`"5.1"`, `"7.1"`, les tables de D14, ordre de la lib) :
   `SourceSpec.layout` l'accepte, `ISourceLayout.output` la rend (lecture
   seule). Un simple nombre de canaux sans disposition (une piste à 6
   canaux d'ordre inconnu) reste mélangé en stéréo comme aujourd'hui [A] :
   sans ordre établi, envoyer le canal 3 à l'enceinte 3 serait un hasard.
2. **La chaîne garde N canaux de bout en bout**, chaque nœud en
   `channelCount` N `"explicit"` (aucun mixage implicite, la règle de D14) :
   gain d'entrée, coupe-bas, égaliseur 3 bandes (les mêmes filtres, appliqués
   à chaque canal), fader, mute, duck. Mêmes rampes (D5), mêmes bornes.
3. **Refusés, codés** (`MediaPolicyError` `channels`, un refus et non un
   interdit) : balance, mono, nuit, compresseur. La norme borne leurs nœuds
   à deux canaux, et la formule du mono (½(G + D)) est celle d'une paire.
   Le dialogue et la place ont leur forme multicanale (points 9 et 10). Un compresseur LIÉ sur N canaux (une seule réduction pour tous,
   sinon l'image bouge) demande un `AudioWorklet` : chantier à part [A].
4. **Vu-mètres : un par canal**, par le séparateur de canaux comme ceux du
   master (`meterChannels`), créés quand la tranche est affichée et rendus à
   son retrait.
5. **Vers le master, un étage `discrete`** (nouveau nom d'étage du
   placement, à la place de `route`, `pan`, `place`), selon le mode
   d'écoute :
   - **enceintes, même disposition** : canal i vers enceinte i, par un
     passage à N canaux `"discrete"` — l'identité, sans calcul ;
   - **enceintes, autre disposition** (5.1 sur un ampli 7.1, ou l'inverse) :
     chaque canal principal est un point à l'angle nominal de son enceinte
     (tables de D14), placé par le VBAP de la lib sur les enceintes
     présentes ; un point qui tombe sur une enceinte lui donne tout (gain 1),
     donc la même disposition retrouve l'identité. Le LFE va au LFE, ou nulle
     part si la disposition n'en a pas [A : c'est la règle de `downmixMatrix`] ;
   - **stéréo** : la descente §4.5 (`downmixMatrix`) ;
   - **casque** (décidé par l'auteur) : des **enceintes virtuelles** —
     chaque canal principal par un `PannerNode` HRTF (§1.27, deux canaux au
     plus : un par canal) à l'angle de son enceinte (tables de D14), le
     moteur de tête de D14 ; 5 nœuds en 5.1, 7 en 7.1 par tranche, coût
     mesuré au banc. Le LFE est omis, comme dans la descente §4.5 [A]. La
     descente stéréo reste un réglage de la tranche (`headphones:
"downmix"`), défaut `"virtual"`.
6. **Écoutes, envois, mix-minus et rendu stéréo parallèle restent
   stéréo** (D14, choix 6 : PFL/AFL, auxiliaires, sorties en flux,
   enregistrement « comme en mode stéréo ») : la tranche les nourrit par la
   même descente `downmixMatrix`. Ce qu'on écoute en solo est donc ce qu'on
   enregistre, comme pour les autres tranches.
7. **Un `broadcast` multicanal (la mire)** ne gagne que le point 5 : aucun
   traitement, fader et mute à N canaux, puis l'étage `discrete`.
8. **La mire de la console suit le master** : 5.1 → BLITS (défaut, Tech 3304
   §4.1 : « recommandé ») ou la séquence UER (§4.2) ; 7.1 → la séquence UER ;
   stéréo et casque → R 49 stéréo. Un réglage sur la ligne « Mire » permet
   d'en choisir une autre ; un changement de mode d'écoute remplace le son en
   fondu (D5).
9. **Le dialogue d'une tranche multicanale** (décidé par l'auteur : dès
   maintenant) agit sur le **canal central** : il y porte ce que la stéréo
   porte sur ½(G + D) — relevé `DIALOGUE.midDb` et bosse de présence
   (`presenceHz`, `presenceQ`, `presenceDb`) sur C seul —, les autres
   canaux (L, R, surrounds, LFE) prennent `DIALOGUE.sideDb`, le gain
   d'entrée `trimDb`. Mêmes constantes que la stéréo, réglées à l'écoute
   comme elles [A : aucune norme ne fixe ces valeurs]. Sans canal central
   (une disposition qui n'en a pas), refus codé.
10. **La place d'une tranche multicanale** (décidé par l'auteur : dès
    maintenant) est une **rotation d'ensemble** : un angle, de −180° à
    +180°, ajouté à celui de chaque canal principal ; le LFE ne tourne pas.
    Rotation nulle et même disposition : l'identité (point 5). Sinon le
    VBAP aux enceintes, les enceintes virtuelles au casque, aux angles
    tournés. En stéréo, la descente §4.5 n'a pas d'angle : la rotation n'y
    est pas appliquée et la tranche le dit (« sans effet en stéréo ») [A].
    La distance ne s'applique pas : une source multicanale est une scène,
    pas un point. Rampes de D5 sur les gains du VBAP et les positions des
    `PannerNode` ; un glissé n'alloue rien (règle du chemin chaud).

**Ordre de réalisation** (chaque étape testée et mesurée avant la suivante) :

1. Lib : `layout` nommé dans `SourceSpec`, `broadcast` à N canaux, étage
   `discrete` (enceintes, même disposition et autre disposition ; stéréo par
   `downmixMatrix`), vu-mètres par canal ; puis la mire BLITS / UER dans la
   console. Banc : un BLITS joué en 5.1 relu canal par canal à la
   destination. **Fait le 2026-12-18** pour le `broadcast` (la mire) :
   `discreteRoute` (modèle), `createDiscrete` et le repli `downmix` du kit,
   `meterChannels` par nombre ; écoutes, envois, mix-minus et rendu
   parallèle d'un `broadcast` multicanal déjà par le repli (point 6) ; une
   `music` nommée est refusée (`MediaGraphError` `unsupported`) jusqu'à
   l'étape 2. Rotation (`rotate`) prête dans le kit, branchée à l'étape 3.
   Banc Chrome hors ligne (`clientMediaMultichannelChrome`) : Chrome sans
   écran n'a pas de sortie à 6 ou 8 canaux ; l'essai sur l'ampli reste à
   faire à l'oreille.
2. Lib : la tranche `music` à N canaux (point 2), les refus (point 3), les
   écoutes et envois par la descente (point 6) ; puis le fichier 5.1/7.1 de
   la console. **Fait le 2026-12-18** : `createChannelStrip(…, { channels })`
   — entrée, coupe-bas, intensité, égaliseur (même code que la stéréo),
   pré-fader, fader, mute, chaque nœud à N canaux `explicit` `discrete` ;
   balance, mono, nuit, diffusion et place refusées (`MediaPolicyError`,
   message « à N canaux »), dialogue jusqu'à l'étape 3 ; `allows()` le dit
   à l'interface ; une `voice` nommée est refusée (`channels`). Les prises
   PFL/AFL de la tranche passent aussi par le repli. Côté graphe, une source
   nommée sort à N canaux et garde sa disposition. Le conteneur NOMME
   `"5.1"`/`"7.1"` une piste dont l'ordre des canaux est établi (celui de
   Chromium) ; un ordre inconnu reste un nombre, replié. La tranche de la
   console affiche un vu-mètre par canal en entrée et sa route au lieu de la
   balance.
3. Le casque (enceintes virtuelles, point 5), le dialogue (point 9) et la
   rotation (point 10). **Fait le 2026-12-19** :
   - casque : `createScene` du kit, un `PannerNode` HRTF par canal principal
     par le placement de D14 (`createSpatializer` reçoit `azimuths`, une
     SCÈNE) ; LFE omis ; `channel.headphones("downmix")` pour la descente.
     Mesuré hors ligne, sous Node et dans Chrome : identique, à 10⁻⁶ près, à
     des `PannerNode` posés à la main ;
   - rotation : `channel.place({ azimuth })`, l'azimut seul (ni hauteur ni
     distance). Le glissement est celui de D14 et non des rampes gain par
     gain : D14 a mesuré que des rampes indépendantes font un fondu entre
     deux paires (0,4 dB de puissance perdue sur un pas de 15°), le
     glissement garde la puissance constante. Le LFE ne tourne pas ; sans
     effet en stéréo et dans la descente au casque, ni dans le rendu stéréo
     parallèle (vérifié) ;
   - dialogue : `channel.dialogue(on)` (sur ½(G + D) d'une stéréo, sur C
     d'une multicanale) ; C a son propre chemin (présence, `midDb`), les
     autres canaux un gain commun à `sideDb` : C sort à l'échantillon près
     comme le ½(G + D) d'une stéréo L = R ;
   - D5 sous Node : rotations sur enceintes, changements de mode, dialogue
     et descente sans saut (× 1,44 au plus). **Au casque, une rotation sous
     le son sort de D5 dans Chrome** (mesuré le 2026-12-19, × 4,0) — comme
     une VOIX qu'on déplace au casque depuis D14 (× 6,9 dans le même
     essai) : c'est le `PannerNode` HRTF de Blink quand sa position glisse,
     pas la scène. Défaut antérieur, à traiter pour lui-même (D14) ; le banc
     vérifie que la scène ne fait pas pire que la voix.
4. Docs : `api.md`, le plan de migration, skill ; budgets mesurés (`web`
   25 Ko, `web/spatial` 6 Ko), un dépassement soumis à l'auteur.
   **Faite le 2026-12-21** : `api.md` « La tranche multicanale » (déclarer, refus et
   `allows`, ce que devient la source selon l'écoute, rotation, preuves), `dialogue(on)`
   ajouté aux méthodes de la tranche, `pieges.md` et `SKILL.md` § 3. Les budgets ont été
   relevés depuis avec l'accord de l'auteur (`web` 27 Ko, `web/spatial` 7,5 Ko : tableau de
   le plan de migration). Depuis D22, le casque d'une tranche multicanale passe par l'encodeur
   ambisonique et le décodeur du master, plus par un `PannerNode` par canal : la mesure
   « × 4,0 au casque » de l'étape 3 est celle du `PannerNode`, à refaire sur le binaural.

**Critères de test.** Hors ligne (`OfflineAudioContext`) : 5.1 sur 5.1 à
0 dB, chaque canal identique à l'entrée (à l'arrondi flottant) et nul
ailleurs ; 5.1 sur 7.1 et 7.1 sur 5.1, gains VBAP à puissance constante et
LFE au LFE ; stéréo, les coefficients de §4.5 ; fader, mute et égaliseur
appliqués à chaque canal à l'identique ; aucun saut (dérivée seconde, D5)
aux changements de mode ; refus codés du point 3 ; une tranche retirée rend
ses nœuds ; au casque, chaque canal identique au rendu HRTF d'une source
mono à l'angle de son enceinte ; dialogue : C seul relevé, les autres à
`sideDb` ; rotation de 0° identique à l'identité, de 360° identique à 0°,
un canal tourné de l'écart entre deux enceintes arrive entier à la
suivante.

**Tranché par l'auteur le 2026-12-18** : enceintes virtuelles au casque,
dialogue et rotation dès maintenant (points 5, 9, 10).

**Écarté** : mélanger le multicanal en stéréo à l'entrée (ce que fait la lib
aujourd'hui) ; une entrée directe du master réservée aux signaux de réglage
(un chemin à part, sans tranche, inutile aux fichiers) ; laisser le
navigateur faire la conversion (`channelInterpretation` `"speakers"`
au-delà du 5.1 retombe sur `"discrete"`, D14).

Maquette : `tranche-multicanale.html` (ce n'est pas une
spécification : la référence reste `ConsoleStrip.svelte`).

### D22 — Le rendu binaural de la lib : une scène ambisonique, un décodeur fixe [option C, ordre 3, décodeur complet, validée par l'auteur le 2026-12-19 ; étape 1 (banc) faite et écoutée (DT 770 : validée, sans clic) ; étape 2 faite et relue par Fable : bus ambisonique à 18 canaux, module `ku100`, application branchée ; étape 3 faite (« Binaural » et son bouton (i)) ; étape 4 faite (docs ; budgets tenus)]

**Le problème, mesuré.** Au casque, la lib rend aujourd'hui chaque source
(voix placée, enceinte virtuelle d'une tranche 5.1/7.1, D21) par un
`PannerNode` `"HRTF"`. Immobile, il est juste. Dès qu'il bouge (glisser une
voix, tourner une scène), il claque : dérivée seconde × 48 à 97 à 250 Hz,
quelle que soit la vitesse. La cause est lue dans le code, et c'est la même
dans Chromium, WebKit et Gecko, qui partagent un algorithme de 2010 :

- position lue une fois par bloc de 128 ;
- noyau arrondi à la case la plus proche ;
- un seul fondu linéaire de 43 ms à la fois, les positions reçues pendant ce
  fondu étant ignorées ;
- convolveur repris avec un état périmé ;
- retard interaural en escalier, une marche par bloc.

La spécification n'exige rien de la continuité d'un panoramique HRTF en
mouvement ; elle le fixe en k-rate. Mozilla a le même défaut en ticket depuis
2013 (924291).

Deux contournements ont été mesurés et ne suffisent pas :

- **deux `PannerNode` immobiles en fondu** : plus de clic, mais deux HRIR
  complètes sommées font un peigne, soit 4,5 dB de creux à 8 kHz pour un pas
  de 5° et 15 dB pour 15° ;
- **le coût du `PannerNode` qui bouge** : 14,7 % d'un cœur pour 18 sources
  en mouvement, contre 1,9 % immobiles.

Enfin, chaque moteur porte ses propres données : la « Composite » des
navigateurs n'a aucune licence dans Chromium, et `node-web-audio-api` utilise
un autre sujet et commute sans fondu. Le rendu au casque diffère donc entre
Node et les navigateurs, et D5 (aucun saut) n'y est pas démontrable en Node.

Veille : `veille-binaural-2026-12-19.md` (code des moteurs, spécification,
méthodes, jeux de réponses et licences, coûts).

**Les options comparées** (coûts mesurés dans Chrome, hors ligne, en % d'un
cœur, 18 sources : 11 voix et une scène 7.1).

|                                                                                                                  | Clics en mouvement        | Coloration                                    | Coût fixe / en mouvement           | Fil principal pendant un geste                         | Même rendu partout |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------- | --------------------------------------------- | ---------------------------------- | ------------------------------------------------------ | ------------------ |
| A. `PannerNode` (aujourd'hui)                                                                                    | oui (× 48–97)             | celle des données du moteur                   | 1,9 / **14,7**                     | non                                                    | **non**            |
| A'. Deux `PannerNode` en fondu                                                                                   | non                       | **peigne** pendant le fondu (jusqu'à 15 dB)   | ≈ 3,7 (calculé : deux fois A fixe) | un fondu par pas                                       | non                |
| B. HRIR directe par source, retard a-rate (`DelayNode`), filtres à phase minimale, paire de convolveurs en fondu | non (à vérifier)          | interpolation de filtres alignés : faible     | 4,2 / 8,5                          | **un tampon neuf par pas** (allocation, fil principal) | oui                |
| B'. Même chose en `AudioWorklet`                                                                                 | non                       | idem, interpolation fine                      | à mesurer (JS ou WASM)             | non                                                    | oui                |
| **C. Ambisonie d'ordre 3, décodeur binaural fixe (MagLS)**                                                       | **non, par construction** | flou et coloration propres à l'ordre 3, fixes | **5,3 / 6,5**                      | **non**                                                | **oui**            |

**Décision proposée : C.**

1. **Au casque, tout passe par un bus ambisonique d'ordre 3** : 16 canaux, AmbiX
   (ACN, SN3D). Une voix placée y est encodée à son azimut et à son élévation ;
   une tranche 5.1/7.1 y place chacun de ses canaux principaux à l'angle de
   son enceinte (les enceintes virtuelles de D21). La musique non spatialisée
   (D14) et le mode `"stereo"` ne changent pas. Le LFE suit la règle de D21.
2. **Bouger, c'est changer des gains**, en rampe (D5). Placer une voix, ce sont
   ses 16 gains d'encodage. Tourner une scène (D21), ce sont les gains de ses
   canaux recalculés à leurs azimuts tournés. Une rotation de toute la scène
   (une tête suivie, un jour) serait une matrice de gains par blocs devant le
   décodeur. Aucun filtre ne change pendant un geste. Or une convolution est
   linéaire : la somme de signaux variés en gains lisses, passés par des
   filtres fixes, reste continue. Aucun tampon n'est créé, rien ne passe par
   le fil principal.
3. **Un décodeur fixe** : 16 filtres, des canaux ambisoniques vers les deux
   oreilles. Avec des données symétriques gauche/droite, ce sont 16
   convolutions mono, rangées en 8 `ConvolverNode` stéréo (la disposition
   d'Omnitone). Les filtres sont calculés par MagLS (Schörkhuber, Zaunschirm,
   Höldrich, DAGA 2018) à partir de **SADIE II v2-2**, tête KU100 (8802
   directions, 256 prises, 44,1 et 48 kHz), sous **Apache 2.0**, la licence
   de la lib. On les prend sur Zenodo, jamais sur la copie sofacoustics, qui
   est sous licence non commerciale. Le calcul est fait par un script du
   dépôt, à partir des WAV de SADIE (sans dépendance), et il est relu. Les
   données pèsent 16 × 256 flottants par fréquence d'échantillonnage, soit
   16 Ko. Le jeu doit être cité (« The original dataset must be referenced »)
   dans un fichier `NOTICE`.
4. **Le `PannerNode` ne sert plus au casque.** Le rendu devient le même dans
   Chrome, Safari, Firefox et Node, et D5 au casque se démontre en Node.
   L'élévation n'est plus bornée à −45° : cette borne venait des données des
   navigateurs. Le mode enceintes (VBAP, D14) ne change pas.
5. **Par défaut, pas d'interdit** (D17, point 9) :
   - l'ordre (1 à 3) est une option ;
   - les filtres du décodeur sont remplaçables : un jeu personnel en SOFA
     viendra plus tard, avec un lecteur HDF5, hors de ce lot ;
   - B' reste la voie documentée si l'étape 1 juge l'ordre 3 insuffisant
     pour la voix de face.

**Pourquoi C plutôt que B.**

- C est sans clic par construction, là où B l'est seulement s'il est bien fait.
- Le coût de C ne dépend ni du nombre de sources ni du mouvement. Le pire cas
  est ce qui compte en temps réel : C en rotation coûte 6,5 % pour 18
  sources, contre 8,5 % pour B en fondu et 14,7 % pour A.
- C ne fait rien sur le fil principal pendant un geste.
- C est ce que fait la pratique pour tourner une scène : Resonance Audio et
  YouTube, Omnitone, IEM, SPARTA.
- C ouvre trois suites sans refonte : les sources ambisoniques (fichiers
  AmbiX), une tête suivie, et l'ambisonie vers les enceintes.

Le prix de C, c'est la résolution de l'ordre 3. Une source est moins nette
qu'avec sa HRIR exacte, surtout dans l'aigu. MagLS réduit la coloration, pas
le flou. Ce prix est mesuré à l'étape 1, avant toute ligne de la lib.

**Étapes.**

1. **Banc, sans code de lib.**
   - Script de calcul des filtres MagLS depuis SADIE II.
   - Comparaison hors ligne avec la HRIR directe, aux angles des enceintes
     7.1 et au centre : écart spectral par tiers d'octave, retard et
     différence de niveau interauraux.
   - Clics en rotation, avec le critère de D5 (dérivée seconde rapportée à
     celle d'un sinus).
   - Latence d'un `ConvolverNode` dans les trois navigateurs et dans Node ;
     elle entre dans l'horloge D18.
   - Coût en temps réel sur la machine de l'auteur, et coût d'un encodeur en
     `AudioWorklet` comparé à 16 `GainNode` par source.
   - Écoute de l'auteur au casque : A, B (si besoin) et C, sur une voix de
     face, une table ronde et une scène 7.1.
   - **L'auteur tranche** à la fin de cette étape.
2. **Lib** : le bus binaural (encodeur et décodeur) dans `web/spatial` ; le mode
   `"hrtf"` de `Spatializer` et la scène de `ConsolePlacement` passent dessus.
   Tests en Node (D5 au casque, rendu identique à la référence) et dans
   Chrome.
3. **Console** : rien ne change à l'écran (VIRTUEL, ROT.) ; l'aide est mise à
   jour.
4. **Docs et budgets** : `api.md`, le plan de migration, skill. Le budget du code et
   la place des 16 Ko de filtres sont soumis à l'auteur : soit un fichier
   chargé, soit dans le paquet.

**Étape 1 — le banc, mesuré le 2026-12-19** (`tests/binaural.ts`,
`tests/clientMediaBinauralBench.test.ts`, `NF_BINAURAL_BENCH=1` ; données
SADIE II v2-2, `D1.zip` de Zenodo, hors dépôt). Décodeur MagLS d'ordre 3,
coupure 2 kHz, calculé depuis les 9201 directions de la KU100 à 48 kHz
(quadrature par anneaux, Σ poids = 4π à 10⁻⁵), 256 prises :

- **Un piège, corrigé** : au-dessus de la coupure, MagLS fige la phase. Sans
  précaution, l'aigu tombe alors avant l'instant zéro, et 73 % de l'énergie
  des filtres sort des 256 prises. Le retard d'arrivée commun (première
  attaque du jeu, moins 2 échantillons) est donc retiré avant le calcul et
  rendu après. Il reste 0,2 % d'énergie hors des filtres.
- **Timbre en champ diffus** (moyenne sur la sphère, par tiers d'octave de
  100 Hz à 16 kHz) : à 0,5 dB près. Les moindres carrés seuls perdent
  20,9 dB à 16 kHz.
- **Retard interaural** : à 30 µs près aux angles du 7.1 (par exemple
  793 → 779 µs à 90°, −8 → −7 µs de face).
- **Écart par oreille** (moyen / pire tiers d'octave) :
  - de face : 0,7 / 1,8 dB (décodeur complet), 0,7–1,1 / 3,8 dB (symétrique) ;
  - à ±30° : ≤ 1,3 / 3,6 dB ;
  - le pire cas est l'oreille à l'ombre de la tête aux côtés et à l'arrière,
    là où son niveau est le plus bas : jusqu'à 11 dB sur un tiers d'octave.
    C'est la limite connue de l'ordre 3 côté contralatéral (Arend et al.,
    2023).
- **Clics (D5)** : en glissant une voix de −90° à +90° (2° toutes les
  10 ms) ou en tournant une scène 7.1 de 360° en 2 s, la dérivée seconde
  vaut × 1,000 celle du sinus, dans Node comme dans Chrome. Le `PannerNode`
  HRTF, sur les mêmes gestes, monte à × 27,9–30,4 (glisser) et
  × 9,7–15,6 (scène).
- **Même rendu partout** : le graphe rend le calcul à 10⁻⁷ près, et Chrome
  rend comme Node à 10⁻⁶ de la crête.
- **Latence** : un `ConvolverNode` n'en ajoute aucune (0 échantillon, Node
  et Chrome). La crête de face arrive à 1,27 ms avec C, contre 6,35 ms avec
  le `PannerNode` de Chrome (2,10 ms pour la HRIR mesurée). C rapproche donc
  le son de l'image de 5 ms (D18). Safari et Firefox restent à mesurer.
- **Coût** (Chrome hors ligne, % d'un cœur, 18 sources), immobiles puis en
  mouvement :

  | Rendu                         | Immobiles   | En mouvement |
  | ----------------------------- | ----------- | ------------ |
  | `PannerNode`                  | 2,0 %       | 18,3 %       |
  | C complet, `GainNode`         | 7,0 %       | 8,6 %        |
  | C symétrique, `GainNode`      | 6,4 %       | 8,5 %        |
  | C, encodeur en `AudioWorklet` | 10,2–13,1 % | 10,9–11,9 %  |

  L'encodeur en `AudioWorklet` coûte **plus** que 16 `GainNode` par source :
  il est écarté.

- **Écoute** : les fichiers A / C / REF (la HRIR mesurée, immobile) sont
  dans `~/.cache/nodefony-media/ecoute-binaural/index.html` (`NF_BINAURAL_LISTEN=1`),
  au même niveau efficace : voix de face, voix qui tourne, table ronde à
  5 voix, chaque enceinte du 7.1, scène 7.1 qui tourne.
- **Première écoute de l'auteur** (2026-12-19, casque Bluetooth grand public,
  pas une écoute de référence) : C jugé plus réaliste et plus clair que A,
  et sans clic. Écoute de référence au casque fermé DT 770, le même jour :
  validée, sans clic.
- **Tranché par l'auteur le 2026-12-19** : décodeur complet ; en mode
  casque, les bus de la console passent à 18 canaux (2 directs + 16
  ambisoniques, ACN/SN3D) et un seul décodeur se pose à la sortie du master ;
  les filtres vivent dans un module de données à part,
  `#media/web/spatial/ku100`, chargé par l'application (la lib accepte tout
  décodeur).
- **Les suites, tranchées par l'auteur le 2026-12-19** :
  1. filtres en entiers 16 bits si le banc ne mesure aucun écart avec les
     flottants (sinon flottants 32 bits) ;
  2. l'application charge `ku100` au premier passage en mode casque
     (`import()`), pas au chargement de la page ;
  3. mode casque sans décodeur fourni : refus codé (`SpatialError`), ni
     repli stéréo silencieux, ni retour au `PannerNode` ;
  4. un seul jeu de filtres à 48 kHz, rééchantillonné par la lib une fois
     pour un contexte à une autre fréquence (vérifié au banc contre le jeu
     calculé à 44,1 kHz) ;
  5. vumètres : le master se mesure après le décodeur (G/D exacts) ; un
     sous-groupe en mode casque montre deux colonnes approchées (directs +
     canal omnidirectionnel), pour le niveau et l'écrêtage seulement ;
  6. sorties en flux et enregistrement : le rendu stéréo parallèle (jumeau)
     comme aujourd'hui ; un choix par sortie relève du chantier des sorties ;
  7. `createSpatializer` seul : une option `decoder` ; avec elle, il sort
     en stéréo ; sans elle, en mode casque, les 18 canaux du bus ;
  8. l'élévation n'est plus bornée à −45° au casque (toute la sphère) ;
  9. la rampe d'entrée de l'étage casque disparaît si le test sans clic
     (D5) passe sans elle ;
  10. budgets mesurés après le code et soumis à l'auteur ;
  11. la référence de SADIE II, vérifiée à la source, va dans l'en-tête de
      `ku100` et dans un fichier `NOTICE`.
  12. l'application donne le décodeur avec le mode :
      `console.listen({ mode: "hrtf" }, { decoder })` (même forme que
      l'option `decoder` de `createSpatializer`) ; casque sans décodeur :
      refus codé, rien ne change. API non figée avant la migration.
  13. étape 3 : dans l'application, le bouton « Casque » devient
      « Binaural », avec un bouton d'information (i) qui explique
      précisément le rendu (ce qu'il fait, la tête KU100, le casque
      requis, la musique laissée en balance, le décodeur remplaçable).
- **Relecture de Fable (2026-12-19)** : tous les choix validés, aucun défaut
  bloquant. Tranché par l'auteur ensuite : 14. `listen({ mode: "hrtf" })` sans `decoder` reprend le décodeur en
  service (un choix explicite déjà fait, pas un repli) ; sans décodeur en
  service, le refus codé reste ; 15. l'écart de gain gauche/droite de SADIE dans le grave (+0,2 dB de 125 Hz
  à 2 kHz, de face) se mesure au banc ; s'il vient de la chaîne de
  mesure, les deux oreilles sont égalisées avant le calcul du décodeur
  (le décodeur reste complet) ; [**Mesuré le 2026-12-21**, banc « SADIE : l'écart
  gauche/droite », sur les données elles-mêmes — chaque oreille face à l'autre oreille de la
  direction miroir, 8 929 directions sur 9 201 : **ce n'est pas la chaîne de mesure**. En champ
  diffus, les deux oreilles sont égales à 0,00 dB à chaque tiers d'octave de 100 Hz à 16 kHz ;
  sur 125 Hz – 2 kHz, la médiane des directions est 0,00 dB (p5 −0,43, p95 +0,18). L'écart
  DÉPEND de la direction : de face −0,38 dB (oreille droite plus forte, même valeur à 44,1 kHz),
  +0,23 dB derrière, nul de côté ; ITD de face −7,6 µs ; l'ITD s'annule à 0,68° et l'ILD à 2,19°
  vers la gauche. Lecture : une tête tournée d'environ 0,7° sur le plateau, plus une petite
  dissymétrie des oreilles près de la face [interprétation]. Sous les seuils de perception
  (ITD ≈ 10 µs, ILD ≈ 0,5 dB, ordres de grandeur [NV]). **Rien n'est égalisé** : égaliser les
  oreilles casserait un champ diffus exact ; `ku100.ts` n'est pas régénéré.] 16. le mode `"hrtf"` de la lib devient `"binaural"`, dans un commit à
  part, après l'étape 2 et avant la migration.
- **Contraintes du bus casque** (relevées par Fable) : seul du linéaire
  identique sur tous les canaux (fader, mute) vit sur un bus à 18 canaux ;
  un limiteur ou un compresseur de master se pose APRÈS le décodeur
  (`DynamicsCompressorNode` plafonne d'ailleurs à 2 canaux). L'encodeur
  est toujours d'ordre 3 ; seul le décodeur porte l'ordre (1 à 3). Le
  chemin ambisonique a 1,27 ms de retard de groupe, le chemin direct aucun :
  un même signal par les deux (un auxiliaire « sec » renvoyé avec sa voix
  placée) ferait un peigne (≈ 394 Hz) — à éviter.
- **Mesures de l'étape 2 (2026-12-19)** :
  - temps réel (banc Chrome `clientMediaSpatialChrome`, une place par
    quantum, `playback` puis `interactive`) : une voix (16 gains), 209 et
    483 places, 67 et 50 µs chacune sur le fil principal ; une scène 7.1 qui
    tourne (7 × 16 gains, le pire geste de la console), 216 et 485 places,
    280 µs chacune ; aucune refusée, la dernière atteinte ; les seuls sauts
    sont le verrou de Chromium (un quantum figé) — vérifié avec une seule
    source non nulle. Le repli proposé par Fable (encodeurs fixes et
    rotation par `ConstantSourceNode`) n'est pas nécessaire ;
  - passage casque → 7.1 : le câble du nouveau rendu ne monte qu'au fond du
    creux (`graph.connect(…, { delayS })`, programmé dans le moteur) ;
    avant, W et Y du bus fuyaient dans le centre et le LFE à −36,6 dBFS
    (−18 dB sous le signal) ; après, sous −100 dB ;
  - le moteur de test (node-web-audio-api 2.2.0) rendait des valeurs fausses
    pour un `setTargetAtTime` posé dans le futur derrière un autre événement
    (−1747 au lieu de 0, mesuré ; `web-audio-api-rs#658`, corrigé en 2.3.0) :
    l'application passe à 2.3.0 (accord de l'auteur), et le câble retardé
    garde la forme simple — deux `setTargetAtTime` enchaînés ;
  - rééchantillonnage (44,1 et 96 kHz) : la réponse de l'oreille décodée
    reste à 0,008 et 0,020 dB du jeu à 48 kHz au pire tiers d'octave (0,08 dB
    au pire point au-dessus de −20 dB). Le filtre reste causal et aligné (le
    même retard à toute fréquence) : l'oscillation de l'interpolation avant
    t = 0 est perdue (la tête des filtres est à −38 dB). La garder donnerait
    0,002 dB, au prix de 0,33 ms de retard en plus hors 48 kHz. **Tranché par
    l'auteur (2026-12-19) : garder l'actuel** — le même retard à toute
    fréquence (la compensation du lip-sync des sorties en dépend).
- **Budgets (accord de l'auteur, 2026-12-19)** : `web/spatial` 6,5 → 7,5 Ko
  (7,20 mesurés : encodeur ambisonique, décodeur) ; `web` 25,5 → 26 Ko
  (25,65 : câble retardé du graphe, décodeur dans la console) ; entrée
  nouvelle `web/spatial/ku100` à 17,5 Ko (17,3 : les données du décodeur).
- **Reste à trancher par l'auteur, après écoute** :
  - le décodeur **complet** (de face, 1,8 dB au pire au lieu de 3,8) ou
    **symétrique** (moitié moins de convolutions, 0,6 point de cœur de moins) ;
  - la coupure (1,5 kHz mesuré : à peu près la même chose).

**Critères de test.** Hors ligne :

- encodage puis décodage d'une source à l'angle d'une mesure de SADIE : écart
  à la HRIR mesurée sous le seuil fixé à l'étape 1 ;
- rotation de 0° identique à l'absence de rotation ; de 360°, identique à 0° ;
- aucun saut (D5) en glissant une voix ou en tournant une scène, en Node comme
  dans Chrome ;
- même sortie en Node et dans Chrome, à l'arrondi flottant près ;
- une tranche retirée rend ses nœuds ;
- aucune allocation pendant un geste.

**Écarté** :

- **garder le `PannerNode`** : il claque, et c'est le même code dans les trois
  moteurs ;
- **le fondu de deux `PannerNode`** : le peigne ;
- **les enceintes virtuelles avec VBAP** (méthode 2 de la veille) : le même
  peigne, permanent ;
- **embarquer la « Composite » des navigateurs** : sans licence lisible.

**Hors périmètre** : la HRTF personnelle (SOFA), la distance et le champ
proche, la salle (réverbération), la tête suivie. Signaler le défaut à
Chromium (rien trouvé sur le mouvement en azimut) se fera avec l'auteur.

### D23 — La hauteur et l'étendue d'une source sur les enceintes : le rendu des objets de l'ITU-R BS.2127 [demandé par l'auteur le 2026-12-21, avec une exigence : suivre la norme, pas égaler un produit ; fait sur les enceintes, comparé au renderer de référence de l'UER]

**Le problème, entendu.** Sur un 5.1 ou un 7.1, la lib plaçait une source en
VBAP à deux dimensions (D14) : l'élévation ignorée, la distance réduite à un
gain. Une trajectoire qui passe au-dessus de l'auditeur (un hélicoptère qui
survole la salle) sautait donc d'un côté à l'autre : au zénith, l'azimut
change de 180° d'un coup, et la source traverse la salle par le cercle des
enceintes au lieu de passer par le haut. Ce sont les « transitions étranges »
entendues sur le Pi le 2026-12-21. Il n'y avait non plus aucun moyen de
mettre une source sur toutes les enceintes (immobile au-dessus, puis qui part
d'un côté), comme le font les rendus d'objets des stations de travail.

Veille : `veille-taille-source-2026-12-21.md` (ADM, rendus des stations de
travail, MPEG-H, normes).

**La décision : la norme, sans écart maison.** Le rendu des objets de l'ITU-R
BS.2127-1 (11/2023, « ADM renderer »), sur les dispositions de la lib qui
n'ont qu'une couche d'enceintes à hauteur d'oreille (BS.2051 : 0+5+0, 0+7+0,
et toute disposition personnalisée dont la couche fait le tour de
l'auditeur). Aucune règle inventée ici : pas d'égalité forcée des gains, pas
de loi de hauteur maison. Le renderer de référence de l'UER (`ear`, licence
BSD, ebu/ebu_adm_renderer) sert de preuve : ses gains, écrits par
`tests/bs2127/reference.py`, sont comparés à ceux de la lib à 10⁻⁶ près
(1 664 cas, 5.1 et 7.1).

1. **Le panner de point (§6.1).** La couche est complétée (§6.1.3.1.1 :
   couches haute et basse vides) d'une copie de chaque enceinte à +30° et à
   −30° d'élévation, dont le gain se replie, à 1, sur son enceinte, et
   (§6.1.3.1) d'une enceinte virtuelle au zénith et au nadir, centre d'un
   n-gone virtuel (§6.1.2.2) dont le gain se replie en 1/√n sur chacune.
   Entre la couche et ses copies, des quadrilatères (§6.1.2.3) ; puis une
   normalisation en puissance. Ce que cela donne, sans règle ajoutée :
   - à hauteur d'oreille, une source ponctuelle reste sur sa paire, aux
     mêmes gains que le VBAP de D14 (même direction, même puissance) ;
   - jusqu'à 30° de hauteur, rien ne change : la source reste sur sa paire ;
   - au-delà, elle s'étale peu à peu vers toutes les enceintes ;
   - au zénith, toutes les enceintes reçoivent 1/√n, soit −8,45 dB chacune
     en 7.1 et −6,99 dB en 5.1 ;
   - le passage par le haut est continu : plus de saut d'un côté à l'autre.
2. **L'étendue (§7.3.8).** Une source porte une largeur et une hauteur
   (`width`, `height`, en degrés, 0 à 360 : les paramètres de l'ADM,
   BS.2076). Le rendu est celui de la norme :
   - une sphère de 1 652 directions virtuelles (§7.3.8.1 : 37 rangées, une
     tous les 5°), chacune rendue une fois par le panner de point ;
   - un poids par direction, en forme de « stade » au bord fondu sur 10°
     (§7.3.8.2.3), dont la largeur se referme derrière l'auditeur au-delà de
     180° ;
   - la somme, puis une normalisation en puissance ;
   - un fondu avec le point en deçà de 10° (§7.3.8.2.2).
     Une étendue de 360 × 360 met la source sur toutes les enceintes.
3. **La distance élargit (§7.3.8.2.1).** L'étendue vue de l'auditeur dépend
   de la distance : 360° à distance nulle, inchangée à la distance des
   enceintes, plus étroite au-delà. La distance de l'ADM est sans unité (1 =
   les enceintes) ; la lib y met `distance / REFERENCE_DISTANCE_M`. Une
   source ponctuelle plus proche que la distance de référence s'élargit donc
   jusqu'à toutes les enceintes au centre de la salle. C'est un changement
   de D14, où elle restait ponctuelle ; sa puissance, elle, ne change pas.
   Le gain de distance de D14 (`1/d` au-delà de la référence) reste : la
   norme rend le niveau par le gain de l'objet, qui n'est pas son affaire
   ici.
4. **Le glissement (D5) porte tout.** L'azimut, l'élévation, la distance et
   l'étendue glissent ensemble, point par point. L'élévation allonge le
   glissement comme au casque (la courbe garde un point tous les 3°).
5. **Le coût.** La sphère est rendue une fois par disposition et gardée en
   mémoire pour toutes les tranches. Une source étendue, ou plus proche que
   la référence, coûte une pesée des 1 652 directions par point de courbe :
   pas d'allocation, mais du calcul sur le fil principal pendant un geste.
   Mesuré sous Node sur le Mac, le 2026-12-21, avec la stack Docker en
   marche, donc chargé :
   - 11 ms pour préparer le 7.1 ;
   - 74 µs par point d'une source étendue ;
   - 0,45 µs pour une source ponctuelle.
     Optimisé ensuite (relu par Fable, même jour, gains identiques à 4,4e-16
     près) : poids et somme en une passe, rejet précoce des directions hors
     de la forme, seuils comparés sur sinus et cosinus. En 7.1, médiane de 15
     passes : de 3,1 µs (étendue de 5°) à 32,9 µs (360 × 360) par point, au
     lieu de 75 à 91 µs ; 0,39 µs pour une source ponctuelle. Banc :
     `tests/benches/bs2127/` (`NF_BS2127_BENCH=1`).
     Une trajectoire à 30 images/s compte une dizaine de points par place :
     moins d'1 ms par place et par canal. Le poids de `web/spatial` passe de
     7,2 à 9,6 Ko gzip : budget relevé de 7,5 à 10 Ko, accord de l'auteur le
     2026-12-21.
6. **L'API.** Deux champs facultatifs de `ISourcePosition` :
   - `width` et `height`, en degrés, bornés à 0 … 360 par `nextPosition` ;
   - absents, la source est ponctuelle ;
   - `console.place({ width, height })` les fait glisser comme le reste.
     `bs2127Panner(layout)` (modèle, isomorphe) donne les gains, ou `null`
     pour une disposition hors du cas traité.

**Limites, écrites.**

- **Couche horizontale seulement.** Une disposition qui a une enceinte haute
  de placement, ou dont la couche ne fait pas le tour (un arc de 180° ou
  plus sans enceinte : une paire seule), garde le VBAP à deux dimensions de
  D14, élévation et étendue ignorées.
- **Les couches hautes réelles** (BS.2051 : 4+5+0, 4+7+0…) ne sont pas
  rendues. La norme les traite par la même construction, à partir d'une
  enveloppe convexe des positions nominales ; elles viendront avec des
  dispositions qui en ont.
- **Rendu par la norme, mais pas encore de :**
  - la profondeur (`depth`) ;
  - la divergence (§7.3.7) ;
  - les zones d'exclusion ;
  - la correspondance écran ;
  - la décorrélation (§7.4).
    La décorrélation ne sert qu'aux objets `diffuse` et ne sert pas à
    l'étendue ; elle est faite depuis, en D23 bis.
- **En stéréo**, la balance de D14 reste. La norme rend le 0+2+0 autrement :
  un rendu 0+5+0, puis une descente BS.775 et une atténuation de l'arrière.
  C'est une étape à décider.
- **Au casque**, l'élévation est déjà rendue par l'ambisonie (D22).
  L'étendue n'y est pas rendue : BS.2127 est un rendu pour enceintes, et
  aucune norme rencontrée ne fixe l'étendue d'un objet en ambisonie.
- **Une scène multicanale** (D21) ne reçoit qu'un azimut, sa rotation. Ses
  canaux sont des points à hauteur d'oreille, à la distance de référence :
  ils ont les mêmes gains qu'avant.

**Preuves.**

- `tests/clientMediaBs2127.test.ts` : 1 664 cas comparés au renderer de
  référence (point et étendue, distances 0,1 à 2, élévations −90 à 90) ;
  LFE nul et puissance 1 ; égalité au zénith ; refus des dispositions hors
  du cas traité ; `extentMod`.
- `tests/clientMediaSpatial.test.ts`, rendu réel en 7.1 : zénith à 1/√7 ;
  360 × 360 sur toutes les enceintes à puissance gardée ; source proche
  élargie à puissance gardée.

### D23 bis — La part diffuse d'une source : la décorrélation de l'ITU-R BS.2127 §7.4 [demandé par l'auteur le 2026-12-21 ; fait sur les enceintes, filtres comparés au renderer de référence de l'UER]

**Le problème.** L'étendue (D23) dit OÙ une source est rendue. Elle envoie
pourtant le même signal sur toutes ses enceintes, au gain près. L'oreille
fusionne ces signaux cohérents en une image fantôme, au centre de la tête
quand le son est partout. Dès qu'on bouge la tête, les écarts de trajet
creusent le spectre (filtre en peigne). Une pluie, des applaudissements,
une ambiance ne doivent pas sonner comme ça : chaque oreille doit recevoir
un signal différent.

**La décision : la norme.** Le paramètre `diffuse` de l'ADM (BS.2076),
rendu par BS.2127 §7.4, sur les dispositions de D23 :

1. **Le partage.** Chaque gain de la source se partage en deux chemins,
   dont la somme des puissances reste celle de la source :
   - `g·√(1 − diffuse)` vers le chemin direct ;
   - `g·√diffuse` vers le chemin diffus.
2. **Les filtres.** Le chemin diffus passe par un filtre de décorrélation
   par enceinte, calculé comme dans le renderer de référence de l'UER
   (`decorrelate.py`) :
   - un passe-tout de 512 coefficients ;
   - pour les fréquences 1 à 255, des phases tirées par un MT19937
     initialisé par le rang du nom BS.2051 de l'enceinte dans la liste
     triée de la disposition, LFE compris ;
   - les phases de la fréquence nulle et de Nyquist valent 0 ;
   - le filtre est la transformée inverse réelle de `e^{iφ}`.
     L'amplitude est plate, donc aucune coloration ; d'une enceinte à
     l'autre, les phases diffèrent.
3. **Le retard.** Le chemin direct est retardé de (512 − 1) / 2 = 255
   échantillons, pour rester aligné sur le chemin diffus.
4. **Où, dans la console : dans l'étage de placement de la tranche.** La
   référence somme le diffus de tous les objets, puis filtre une fois par
   enceinte. Le filtre étant linéaire, filtrer chaque tranche donne le même
   signal. La tranche garde ainsi tout son chemin : groupes, mute, solo,
   envois. Un bus diffus au master les aurait contournés.
   - Coût : un `ConvolverNode` de 512 points par enceinte, et seulement
     pour les tranches qui ont déclaré une part diffuse.
5. **Déclarée, elle construit l'étage.** Une place qui porte `diffuse`,
   même à 0, construit l'étage `place-diffuse` (filtres et retard) ; sans
   `diffuse`, rien ne change, aucun nœud ni retard. La valeur glisse
   ensuite comme le reste de la place (D5). Ajouter ou retirer la
   déclaration change d'étage, en fondu croisé (D5), comme un changement
   de mode.
6. **L'API.** `ISourcePosition.diffuse` (0 … 1, bornée par
   `nextPosition`). Dans les scènes, `diffuse` est accepté dans une place
   et dans les points de passage. Fonctions pures : `decorrelationFilters`,
   `decorrelationFilter`, `bs2051Name`, `mt19937` (modèle,
   `model/decorrelate.ts`).

**Limites, écrites.**

- **Écart avec la référence : le décalage entre tranches.** Le rendu de
  référence retarde TOUTE sa sortie de 255 échantillons. Ici, seul le
  direct d'une tranche diffuse l'est : elle arrive 5,3 ms (à 48 kHz) après
  les autres. C'est le prix d'une console en direct ; retarder toute la
  sortie enceintes ajouterait 5,3 ms de latence à tout, et il faudrait un
  retard dans chaque étage. Pour une ambiance, c'est inaudible. Ne pas
  envoyer un même signal par une tranche diffuse et par une autre : peigne.
- **Les attaques s'étalent sur 512 échantillons** (10,7 ms à 48 kHz). Le
  diffus est fait pour les ambiances, pas pour une voix ni une batterie.
- **Les filtres ont 512 coefficients à toute fréquence d'échantillonnage**,
  comme la référence, qui ne les adapte pas.
- **En stéréo et au casque, la part diffuse est ignorée.** BS.2127 est un
  rendu pour enceintes. Le rendu stéréo parallèle (enregistrement, flux)
  reste celui de D14.
- **Le LFE n'a pas de filtre utilisé**, comme dans la référence, où ses
  gains sont nuls.

**Preuves.**

- `tests/clientMediaDecorrelate.test.ts` : les tirages du MT19937 sont
  égaux bit à bit à ceux de numpy (graines 0 à 7) ; les filtres du 5.1 et du
  7.1 sont égaux à ceux de `ear` à 10⁻¹² près
  (`tests/bs2127/decorrelate.py` → `decorrelate.json`) ; énergie 1, deux
  enceintes peu corrélées.
- `tests/clientMediaSpatial.test.ts`, rendu réel en 7.1 :
  - à `diffuse` 0, les mêmes niveaux que sans diffus ;
  - à 1, le niveau gardé et le LFE nul ;
  - pour une source étalée à 360 × 360, la corrélation entre deux enceintes
    passe de plus de 0,99 (cohérente) à moins de 0,2 (diffuse).

### D24 — L'envoi LFE d'une tranche [demandé par l'auteur le 2026-12-21 ; fait, veille `veille-lfe-2026-12-21.md`]

**Le problème.** Une tranche mono ou stéréo n'atteint jamais le canal LFE :
seul le LFE d'une source 5.1 ou 7.1 y va (D21). Le caisson ne joue donc que le
grave que l'ampli lui renvoie (bass management), jamais un effet décidé au
mixage, comme le grondement d'un hélicoptère ou une grosse caisse.

**Deux choses à ne pas confondre.**

- **Le LFE est du contenu, décidé au mixage.** C'est un canal d'effet en plus
  des autres. Les logiciels de mixage surround le règlent par piste (Pro Tools,
  Nuendo, Logic ; détail dans la veille).
- **Le bass management relève de la restitution.** L'ampli coupe le grave des
  enceintes réglées « small », l'envoie au caisson et y ajoute le LFE. La
  console ne le refait PAS : sinon le grave serait traité deux fois.

**La décision.**

1. **Un envoi par tranche, fermé par défaut** (`-Infinity`) :
   `channel.lfe(db)`, `state.lfeDb`. Niveau proposé à l'ouverture :
   `LFE_SEND_DB` = −10 dB. La restitution ajoute +10 dB dans la bande au
   canal LFE (ITU-R BS.775-4) : à −10 dB, le grave envoyé revient au niveau
   des enceintes principales. La console n'ajoute jamais ces +10 dB.
2. **Pris après le fader et le mute**, comme le fader LFE de Pro Tools. Il ne
   dépend pas de la place.
3. **Une stéréo en mono : ½(G + D)**, la descente de Web Audio §4.5. Une source
   corrélée ne gagne pas +6 dB.
4. **Le filtre : un Linkwitz-Riley du 4e ordre à 120 Hz** (`LFE_CUTOFF_HZ` ;
   BS.775-4 : le LFE porte de 20 à 120 Hz).
   - Deux `BiquadFilterNode` passe-bas Butterworth du 2e ordre en cascade.
   - Piège : le `Q` d'un passe-bas Web Audio est en dB (§1.13.5). Le
     Butterworth s'écrit donc `Q` = 20·log10(√½) ≈ −3,01
     (`LFE_BUTTERWORTH_Q_DB`), et non 0,707.
   - Mesuré au rendu : 60 Hz à −0,53 dB, 120 Hz à −6,02 dB, 1 kHz sous
     −70 dB.
5. **Un filtre par tranche, pas un filtre sur le LFE du master** (la veille
   proposait le master).
   - Un filtre au master filtrerait aussi le LFE des sources 5.1 et 7.1, déjà
     limité en bande par leur mixeur.
   - Chaque tranche passe par ses propres bus (sous-groupes, mute, solo).
   - Coût : deux biquads mono par tranche dont l'envoi est OUVERT. Une tranche
     fermée n'a aucun nœud.
6. **Dans l'étage de placement.** L'envoi enveloppe l'étage de la tranche
   (`+lfe` ajouté au nom de l'étage) : il sort au canal LFE de la même
   sortie, donc par les mêmes bus.
   - Ouvrir ou fermer l'envoi change d'étage, en fondu croisé (D5). Un
     changement de niveau suit une rampe, sans rien construire.
   - Une tranche à part diffuse (D23 bis) a son direct retardé de 255
     échantillons ; son LFE l'est autant.
7. **En stéréo et au casque, l'envoi est jeté.** Le LFE n'entre pas dans la
   descente stéréo (BS.775 ; Web Audio §4.5). La valeur est gardée dans
   `state.lfeDb` pour le prochain mode qui a un LFE. Le rendu stéréo parallèle
   (enregistrement, flux) l'ignore aussi.
8. **Refusé à une source multicanale** : elle porte son propre LFE (D21).
   Refusé aussi à une console sans `spatial` (`MediaGraphError`
   `unsupported`).
9. **La sonie (BS.1770) exclut le LFE**, comme avant (`loudnessWeights`).

**Limites, écrites.**

- **Casque** : la veille hésite (sources contradictoires). Rien n'est rendu au
  casque, comme pour le LFE d'une source 5.1 ou 7.1 depuis D22. Une option
  « LFE au casque » est à décider plus tard, si l'auteur la veut.
- **Pas de coupure à 80 Hz** : la veille cite un conseil Dolby pour un ampli à
  coupure fixe de 80 Hz. À ajouter en option si un ampli l'exige.
- **Pas de réglage dans la tranche de l'application** : la scène de démo le
  pose (`"lfe"` en dB par source). Le bouton reste à concevoir avec
  l'auteur.

**Preuves.** `tests/clientMediaLfe.test.ts`, rendu réel :

- fermé par défaut ;
- la réponse du filtre ;
- le niveau de l'envoi ;
- les enceintes principales inchangées ;
- la stéréo en ½(G + D) ;
- après le fader et le mute ;
- le 7.1 avec une place ;
- jeté en stéréo et retenu ;
- les refus.

`tests/consoleScene.test.ts` : `lfe` lu dans une scène.

### D25 — Les sorties : une sortie est un objet, le binaural en est un format [proposé le 2026-12-21, amendé et VALIDÉ par l'auteur le 2026-12-22 ; veille `veille-sorties-2026-12-21.md`]

**Le problème** (2026-12-21). La lib sait aujourd'hui :

- envoyer la régie vers un appareil (`AudioContext.setSinkId`) ;
- copier un bus vers un `MediaStream` (`addOutput`, `createMixMinus`, D6) ;
- isoler le solo vers un second appareil (`soloRoute: "separate"`, par un
  `<audio>`).

Mais le **format** est un mode GLOBAL (`listen`). Mettre le binaural fait
partir le binaural dans la salle (remarque de l'auteur du 2026-12-19, D22
point 6). Une sortie n'a ni retard, ni mesure, ni mute propres. Rien ne relie
une sortie son à une sortie image. Rien ne dit quelles sorties sont calées
entre elles.

**Ce que fait une console broadcast** (veille § 1 à 3, manuel lu) :

- **chaque sortie est une ressource complète** : une source (main, aux,
  directe, N-1, monitoring, ton, talkback), son format, son repli, son
  retard (jusqu'à 5,4 s par chemin), sa mesure, son écoute après le retard ;
- **le brassage vers un port physique est un réglage à part** (« available
  for patching ») ;
- **le repli est un réglage** : la norme (BS.775-4, Annexe 4, Table 2) donne
  la valeur par défaut ;
- **le binaural ne sort que sur la sortie casque** pendant que les enceintes
  restent en multicanal (Dolby Atmos Renderer, rapporté).

**Ce que permet le navigateur** (veille § 4 à 7) :

- **une seule sortie est à l'échantillon** : celle du contexte audio. Choisir
  son appareil ne se fait que dans Chromium (`AudioContext.setSinkId`, Chrome 110) ;
- **toute autre sortie physique passe par un `<audio>`** (Chrome 49, Firefox
  116, Safari 18.4 sur macOS) : un autre quartz, rééchantillonné, quelques
  dizaines de ms plus tard ;
- **un `<audio>` dont l'appareil disparaît joue dans le vide**, sans
  événement ;
- **aucune API ne donne la latence d'un écran externe** ;
- **le réseau normalisé est stéréo** (RFC 7587 ; WHIP, une piste son par
  session).

**La décision** (validée par l'auteur le 2026-12-22).

1. **Une sortie est un objet de la console** : `console.addOutput(id, spec)`
   rend une `IConsoleOutput`.
   - **`source`** : un bus (`master`, un sous-groupe, un auxiliaire), un
     mix-minus, le solo, l'écoute de la régie (`monitor`, ce qu'entendent
     aujourd'hui les haut-parleurs), ou **une tranche** (`{ strip, tap }`,
     la « sortie directe » des consoles, veille § 1). Le point de prise
     `tap` : `preEq`, `preFader` ou `postFader`. Une tranche qui a une
     image (D16) la porte avec son son (une source image + son = une
     tranche) : voir la décision 5. Coût : une prise sur un nœud qui existe
     déjà.
   - **`format`** : `mono`, `stereo`, `5.1`, `7.1` ou `binaural`.
   - **`downmix`** : comment un format plus large devient celui de la sortie
     (décision 3).
   - **`delayMs`** : un retard, de 0 à 1 000 ms (Yamaha CL ; Calrec en
     permet 5 400). Un `DelayNode` posé seulement s'il n'est pas nul.
   - **`mute`** et **`fader`**, en fondu (D5).
   - **`meter`** : vumètre et sonie (EBU R 128) de CE qui sort, après le
     retard, chargés à l'ouverture seulement.
   - **`destination`** (décision 4).

   Les sorties en flux d'aujourd'hui (`IStreamOutput`, `createMixMinus`)
   deviennent une destination `stream`, sans changer de comportement. Les
   tests de D6 restent les critères. L'API change avant la migration : elle
   n'a aucun utilisateur hors de l'application.

2. **Le binaural devient le format d'une sortie, pas un mode du master.**
   - **La salle en enceintes** (`listen` en 5.1 ou 7.1) : une sortie
     `binaural` rend le mix des enceintes par **enceintes virtuelles**.
     Chaque canal de la disposition est encodé, à l'angle de son enceinte,
     dans le bus ambisonique d'ordre 3 de D22, par une matrice STATIQUE
     (N canaux → 16). Puis le décodeur fixe de D22, déjà écrit, rend les deux
     oreilles. Coût fixe par sortie (une matrice et un décodeur, 32 filtres),
     **aucun nœud de plus par tranche**. On entend au casque ce que la salle
     entend, étendue et diffus compris (D23, D23 bis). Seule la hauteur est
     perdue : la couche est horizontale.
   - **Aucune salle** (tout au casque) : `listen("binaural")` reste le chemin
     de D22, avec la hauteur, un encodeur par tranche.
   - **Écarté : encoder chaque tranche deux fois** (enceintes + ambisonie).
     C'est la meilleure qualité au casque, mais elle double le coût du
     placement de chaque tranche. Un choix à rouvrir si l'écoute des
     enceintes virtuelles ne suffit pas.
   - **Le solo et l'écoute avant de prendre** sont pris AVANT le placement
     (D6). Dans une sortie `binaural`, ils s'entendent au centre de la tête,
     comme sur une console.
   - **Le garde-fou « CASQUE SEULEMENT »** du master en binaural reste
     tant que `listen("binaural")` existe.

3. **Le repli vers un format plus étroit.**
   - **Vers la stéréo, par défaut : le rendu stéréo parallèle** de D14 (le
     « jumeau »). Il ne replie pas un mix 5.1 : chaque tranche est placée une
     seconde fois en stéréo. Il évite les défauts mesurés du repli
     (+1,6 à +4,6 dB, peigne de la diffusion `matrix`, D14).
   - **En option, `downmix: "bs775"`** : le repli de BS.775-4, Table 2
     (L = L + 0,7071·C + 0,7071·LS), sans le LFE. Il sert à ENTENDRE ce
     qu'un appareil grand public fera du mix 5.1 : c'est le « monitoring en
     repli » des consoles. Coefficients réglables, la Table 2 par défaut.
   - **5.1 vers 7.1 et l'inverse** : non proposé (un ampli le fait). Refus
     codé.

4. **La destination, et une seule horloge à l'échantillon.**
   - **`context`** : des canaux de la sortie du contexte audio. C'est la
     seule sortie **calée à l'échantillon**. Plusieurs sorties `context` se
     répartissent les canaux d'UNE carte multicanale (ou d'un périphérique
     agrégé du système) : le brassage de `speakerPatch` s'étend à toutes les
     sorties (sortie k → canaux a…b). C'est le seul moyen d'avoir le
     programme, un retour et un casque alignés entre eux.
   - **Réunir plusieurs appareils en un** (HDMI, USB-C, carte) relève du
     SYSTÈME, pas de la lib : périphérique agrégé de macOS (correction de
     dérive, aide Apple), `module-combine-stream` de PipeWire sous Linux
     (rapporté ; la correction de dérive n'y est pas documentée clairement,
     à mesurer). La lib voit un appareil à N canaux et le brasse. Sur une
     box, ce réglage du système se tient dans le dépôt de la box. Windows
     n'a pas d'équivalent sans logiciel tiers : les appareils y restent des
     sorties `device`, non calées.
   - **`device`** : un autre appareil, par `<audio>` + `setSinkId`. Il est
     **dit « non calé » à l'écran** (D18 F8) et sa latence se mesure
     (décision 5). Refus codé là où `setSinkId` manque.
   - **`stream`** : un `MediaStream` (WebRTC, enregistrement), stéréo au plus
     vers le réseau (RFC 7587). Le multicanal Opus de WebRTC attend une norme.
   - **Choisir l'appareil du contexte** ne se fait que dans Chromium. Ailleurs,
     la régie sort sur l'appareil par défaut du système, et la lib le dit
     (refus codé `unsupported`, jamais un silence).
   - **Appareil perdu** : `AudioContext.onerror` (Chrome 128), `devicechange`
     pour un `<audio>`, et `playbackStats` (Chrome 146) pour les trous de
     lecture deviennent une **alarme** de la régie (D18 : anti-rebond,
     acquittement).

5. **Une sortie peut porter l'image avec le son** (principe validé
   le 2026-12-17).
   - **`image`** : l'ANTENNE ou le PRÊT du master image (D16), ou
     **l'image d'une tranche**, vers une fenêtre en plein écran sur l'écran
     choisi. L'image d'une tranche est celle de la source, telle qu'elle
     arrive ou après ses corrections, jamais avec les titres du master :
     c'est le retour caméra d'une régie (une sortie aux d'un mélangeur vidéo
     prend n'importe quelle entrée, le PRÊT ou un « clean feed » ; manuels
     ATEM et aide vMix, rapporté). Coût : un dessin de plus par écran, à
     mesurer sur une machine à plusieurs sorties vidéo.
   - **Le son de la sortie va où l'on veut** : vers l'écran lui-même (un
     écran HDMI est aussi une sortie son, l'image et le son voyagent
     ensemble) ou vers des canaux de la carte.
   - **Le multiview** : une fenêtre en mosaïque (tranches, PRÊT, ANTENNE)
     sur un seul écran, à côté des écrans dédiés. Un dessin pour toutes.
   - **Le placement par Window Management** ne se fait que dans Chromium
     (Chrome 100) : la page reçoit, sur permission, la liste des écrans et
     ouvre chaque fenêtre sur le sien. Safari et Firefox n'ont pas l'API :
     la fenêtre s'ouvre sur l'écran de la régie, on la glisse à la main puis
     on passe en plein écran ; la lib affiche cette consigne. Le
     comportement réel de Safari est à constater pendant le développement
     (décision de l'auteur, 2026-12-22). Un geste par écran exigé par
     Chrome pour le plein écran : non vérifié.
   - **Le calage se règle par le retard de la sortie** (`delayMs`). On le
     mesure au flash et au blip du décompte (D19), comme l'exige EBU R 37,
     puisqu'aucune API ne donne la latence de l'écran.
   - **Cible : EBU R 37 de bout en bout**, au plus 40 ms de son en avance et
     60 ms de son en retard. Hors cible, l'écran le dit.
   - **Limite écrite** : retarder l'IMAGE (son plus lent que l'image, comme
     un casque Bluetooth à 230-280 ms, D18) n'est pas proposé, faute de
     mémoire d'images dans le mélangeur. On le dit à l'écran.

6. **L'ordre de réalisation**, une étape, un module, chacune avec ses tests
   et son banc :
   1. le modèle de sortie dans la lib, et la sortie PROGRAMME : le master
      vers le contexte, avec retard, mute et mesure ; les sorties en flux
      d'aujourd'hui portées dessus ;
   2. le **casque de la régie en binaural** par enceintes virtuelles,
      pendant que la salle reste en 5.1 ou 7.1 ;
   3. les **retours** (auxiliaires, mix-minus) vers des canaux de la carte
      ou vers un autre appareil (non calé) ;
   4. **l'image et le son vers un écran**, avec le calage mesuré : ANTENNE
      et PRÊT, puis une tranche par écran, puis le multiview ;
   5. les docs (api.md, pieges.md, SKILL.md), MIGRATION et les budgets.

**Étape 1 FAITE (2026-12-22, commits 8ecdc67 et b6abc4a).** Le modèle de
sortie et la sortie programme.

- **L'API** : `console.addOutput(id, spec)` rend une `IConsoleOutput` (`label`,
  `source`, `destination`, `format`, `channels`, `delayMs` / `delay(ms)`,
  `faderDb` / `fader(db)`, `muted` / `mute(on)`, `output`, `stream`,
  `meter` / `openMeter()`). `console.outputs` les liste.
  `createMixMinus(id, { from, exclude }, { label, format, delayMs })` rend une
  `IMixMinus`, qui est une `IConsoleOutput`. `IStreamOutput` et
  `IOutputOptions` disparaissent ; `.bus` n'est plus exposé.
- **Deux destinations** : `stream` (le portage EXACT des sorties en flux de
  D6, mono ou stéréo ; les tests de D6 passent sans être affaiblis) et
  `context` (le programme : source `master`, une seule à la fois).
- **Refus codés** (`MediaGraphError`) : `unknown`, `duplicate`,
  `unsupported` (retard hors de 0 – 1 000 ms, flux ni mono ni stéréo,
  destination inconnue, programme en double ou d'une autre source que
  `master`, sonie refusée).
- **Aucun nœud inutile** : un programme sans retard n'ajoute AUCUN nœud (son
  fader et son mute sont le niveau du câble qui mène déjà le master aux
  haut-parleurs) ; un retard non nul pose un `DelayNode` dimensionné à ce
  retard ; la mesure pose un `GainNode` de prise, et seulement quand on
  l'ouvre, APRÈS le retard.
- **Le retard est arrondi à l'échantillon** : entre deux échantillons, un
  `DelayNode` interpole, donc filtre l'aigu.
- **Changer le retard ne claque pas** : un flux est tenu coupé, l'ancienne
  ligne se vide, une ligne neuve est posée, le bus revient ; le programme
  passe par un fondu croisé de câbles, le nouveau ne montant qu'une fois sa
  ligne pleine. La dernière valeur demandée gagne : une ligne par fondu
  (80 ms), pas une par valeur de curseur.
- **Mémoire** : 200 cycles brancher / débrancher (flux retardé et mesuré,
  auxiliaire, mix-minus, programme retardé, réglages en cours au retrait) ne
  laissent aucun nœud, câble, bus, minuteur ni écouteur, et le nombre de
  nœuds au 200e cycle est celui du premier (`clientMediaOutputs.test.ts`).
- **`format: "custom"`** : ajouté au-delà de la décision 1, pour un programme
  sous une disposition d'enceintes sur mesure (`speakerPatch`).
- **Jusqu'à l'étape 3, le programme et l'écoute de la régie partagent les
  haut-parleurs** : un solo sur les haut-parleurs remplace le programme le
  temps du solo, comme le master aujourd'hui. L'étape 3 donne au programme
  ses propres canaux.
- **Le point de sortie est STABLE** (tranché par l'auteur le 2026-12-22,
  fait avec l'étape 2) : `output` est le même nœud tant que la sortie
  existe, quels que soient `delay()` et `listen()`. Une dérivation posée
  dessus reste branchée.
  - C'est un `GainNode` en DÉRIVATION, hors du chemin de la sortie, posé à
    la première lecture de `output` seulement : aucun nœud sur une sortie
    que personne ne dérive, avec ou sans retard.
  - Écarté : un nœud dans le chemin des seules sorties retardées. Il aurait
    changé d'identité au passage de 0 à un retard, et au `listen` d'un
    programme sans retard (le master ou son décodeur).
  - Quand ce qui le nourrit change en plein son (retard ou mode du
    programme), il descend, change d'amont et remonte (D5 : un creux de
    8 τ, jamais le saut d'une ligne à l'autre). Un flux change de ligne
    quand il est muet : le point suit d'un coup.
  - Tenu par `clientMediaOutputs.test.ts` : même nœud après chaque geste,
    dérivation égale à ce qui sort, aucun clic, rendu au retrait (200
    cycles).
- **Budget** : `@nodefony/media/web` passe de 26,88 à 28,40 Ko gzip ; budget
  porté à 30 Ko par l'auteur (journal des budgets).

**Étape 2 FAITE (2026-12-22).** Le casque de la régie en binaural, par
enceintes virtuelles.

- **L'API** : `console.addOutput(id, { source, destination: { kind:
"stream" }, format: "binaural", decoder?, label?, delayMs? })`
  (`IBinauralOutputSpec`). Deux canaux ; retard, fader, mute, mesure et
  `.stream` comme toute sortie en flux.
- **Deux sources** : `master` (le mix, toujours) et `monitor`
  (`MONITOR_SOURCE`, l'écoute de la régie). Avec `monitor`, le bus de
  solo remplace le master en fondu croisé tant qu'un solo, une écoute AFL
  ou une écoute avant de prendre est actif. Il arrive tel quel, sans
  filtre : au centre de la tête. Il suit le solo quel que soit
  `soloRoute` : solo `separate`, la salle garde le master et le casque
  entend le solo.
- **La sortie suit `listen`**, au fond du creux du master :
  - en enceintes (5.1, 7.1, disposition déclarée) : les enceintes
    virtuelles ;
  - en stéréo : la stéréo telle quelle ;
  - en `binaural` : ce que rend le décodeur du master (aucun second
    décodeur).
- **Les enceintes virtuelles** (`createVirtualSpeakers`,
  `media/web/spatial`) : chaque canal à l'azimut et à l'élévation de son
  enceinte (tables de la lib : ITU-R BS.775-4, BS.2051-3 système I ;
  harmoniques AmbiX d'ordre 3, D22).
  - **Écart avec la décision 2, par la mesure** : la matrice (N → 16) et le
    décodeur sont linéaires et fixes ; leur produit est calculé UNE fois, à
    l'ouverture. Le graphe porte un `ConvolverNode` stéréo par enceinte (5
    en 5.1, 7 en 7.1) au lieu des gains de la matrice et des 16
    convolutions.
  - Le son est le même : écart de 1,5·10⁻⁷ au plus dans Chrome (un bit de
    poids faible en flottant simple), 2·10⁻⁶ sous Node, tenu par un test
    contre la chaîne écrite en entier.
  - Le filtre du décodeur de D22 n'est pas dupliqué : mêmes données, même
    rééchantillonnage (`binauralFiltersAt`).
- **Le LFE est omis par défaut** (réglable : décision 3 ci-dessous), comme dans la descente stéréo (Web Audio §4.5 ;
  BS.775-4, annexe 4) et dans la scène d'une tranche multicanale au casque
  (D21). Une enceinte haute ne reçoit rien du placement (D14) : pas de
  filtre.
- **Coût fixe, aucun nœud par tranche** : l'étage est posé une fois
  derrière le master (2 `GainNode`, 1 séparateur, N filtres, 1 câble).
- **Le banc** (`tests/earsChrome.mts`, Chrome 159, Mac 12 cœurs, rendu hors
  ligne, médiane de 9 passes appariées). La machine était chargée (charge
  de 3 à 17 selon la passe, stack Docker) ; trois passes concordent :
  - enceintes virtuelles : 0,9 % d'un cœur en 5.1 (8,5 à 9,6 ms par seconde
    de son), 1,4 % en 7.1 (14,0 à 14,6 ms) ;
  - la chaîne écrite en entier (matrice puis décodeur) : 3,9 à 4,4 % (39 à
    44 ms), soit 3 à 4,5 fois plus ;
  - dans une console de 12 voix placées, la sortie ajoute 0,8 à 3 % d'un
    cœur : mesure bruitée par la charge (la console seule en coûte 12 à
    14), à refaire machine au repos.
- **Refus codés** : `MediaGraphError` `unsupported` (console sans
  `spatial`, source autre que `master` ou `monitor`, retard hors
  bornes), `duplicate` ; `SpatialError` `option` (filtres absents ou
  mal formés). Un refus ne laisse rien dans le graphe.
- **Mémoire** : 200 cycles brancher / débrancher (casque retardé et mesuré,
  point de sortie posé, solo, 5.1 → 7.1 → 5.1, réglages et changement de
  mode en cours au retrait) : chaque nœud est débranché, le graphe est
  celui d'avant, aucun minuteur ni écouteur ne reste, autant de nœuds au
  200e cycle qu'au premier. Les filtres par enceinte ne sont pas gardés :
  seul le jeu rééchantillonné l'est, une fois par jeu et par fréquence.
- **Destination : `stream`**, jusqu'à l'étape 3. L'application le joue
  dans un `<audio>` dirigé vers le casque (`setSinkId`) : un autre
  appareil, donc non calé à l'échantillon (décision 4). L'étape 3 lui
  donnera des canaux de la carte (`context`) ou un appareil (`device`).
- **Le garde-fou « CASQUE SEULEMENT »** du master reste : `listen("binaural")`
  existe toujours.
- **Budgets** : `@nodefony/media/web` passe de 28,40 à 28,96 Ko gzip (budget 30) ; `@nodefony/media/web/spatial` de 11,18 à 11,44 Ko (budget 11,5).

**Décisions de l'auteur sur l'étape 2 (2026-12-22).**

1. **Le point de sortie stable en dérivation** (posé à la première lecture
   de `output`, creux de 80 ms quand le retard ou l'écoute change en plein
   son) : accepté.
2. **Les enceintes virtuelles en un filtre par enceinte**, calculé à
   l'ouverture (le produit de la matrice et du décodeur) : accepté.
3. **Le LFE au casque : omis par défaut, mais réglable.** FAIT.
   - Omis : ITU-R BS.775-4, annexe 4, table 2 ; Web Audio §4.5 ; comme D21.
   - `IBinauralOutput.lfe(db)` (et `lfeDb` à l'ouverture) replie le canal LFE
     de l'écoute dans les deux oreilles, le même signal à gauche et à
     droite, sans filtre, en rampe (D5). Les consoles broadcast ont ce
     réglage sur leur repli (Calrec, veille des sorties).
   - **Ce que vaut le niveau** : `db` est le gain appliqué au canal LFE tel
     qu'il est sur le master. 0 dB l'ajoute au niveau des autres canaux.
     Une chaîne d'écoute restitue ce canal avec +10 dB de gain dans sa
     bande (BS.775-4), et un envoi LFE de la console part à −10 dB pour
     cette raison (D24) : +10 dB rend donc ce gain de restitution. Aucune
     norme lue ne fixe le niveau d'un repli du LFE au casque : le défaut
     reste « coupé ».
   - **Le témoin** `lfeUnrendered` (« LFE non restitué », veille du LFE,
     point 7) : vrai quand l'écoute en service a un LFE et que le repli est
     coupé. Faux en stéréo, en mode `binaural` et sur une disposition sans
     LFE.
   - **Coût** : un `GainNode` par sortie au plus, posé à la première
     ouverture seulement, et seulement si la disposition a un LFE ; rien
     par tranche. Le niveau est retenu d'un mode d'écoute à l'autre.
   - **Tenu par** `clientMediaOutputs.test.ts` : coupé par défaut ; à −6 dB,
     la sortie gagne exactement le canal LFE à ce niveau, aux deux
     oreilles ; réglé à chaud sans saut ; témoin juste en stéréo, 5.1, 7.1,
     casque et disposition sans LFE ; 200 cycles sans fuite, le repli
     ouvert.
   - **Tailles** : `@nodefony/media/web` 29,16 Ko (budget 30),
     `@nodefony/media/web/spatial` 11,59 Ko (budget 12, relevé par l'auteur).
4. **`monitor` suit le solo même en `separate`** (la salle garde le master,
   le casque entend le solo ; pour un casque qui n'entend jamais le solo,
   la source `master`) : accepté.
5. **Un sous-groupe comme source d'une sortie binaurale : oui sur le
   principe, APRÈS l'étape 3.** D'ici là, le refus codé reste.
   - Exigence : coût nul tant que personne ne s'en sert, aucun nœud par
     tranche.
   - À vérifier d'abord : un sous-groupe garde-t-il la place de ses
     tranches ? (En enceintes, ses canaux sont ceux du master : le même
     étage devrait suffire. Son jumeau stéréo, lui, ne porte que le repli.)
6. **Le budget de `@nodefony/media/web/spatial`** : porté à 12 Ko par
   l'auteur (journal des budgets).

**Étape 3 FAITE (2026-12-22).** Les retours vers des canaux de la carte.

- **L'API** : `destination: { kind: "context", channels: [a, b] }`, des
  canaux de la sortie du contexte comptés depuis 0.
  - `addOutput(id, { source, destination, format?, delayMs?, label? })` :
    `source` est un bus (auxiliaire, sous-groupe, `master`) ou un mix-minus ;
    `format` vaut `mono` (un canal, le défaut) ou `stereo` (deux).
  - `createMixMinus(id, spec, { destination })` : le N-1 sur la carte.
  - Une sortie `binaural` accepte la même destination : le casque de la
    régie sur deux canaux de la carte, calé à l'échantillon sur la salle.
  - Sans `channels`, `context` reste le PROGRAMME de l'étape 1.
- **Calé à l'échantillon** (décision 4) : le retour sort par la sortie du
  contexte, la même horloge que le programme. Mesuré : ce qui sort sur ses
  canaux est son point de sortie au bit près, au même échantillon.
- **Le programme sur ses propres canaux** : un retour de source `master`
  n'est pas l'écoute de la régie. Un solo écouté sur les haut-parleurs ne le
  remplace pas, le brassage de la baie (`speakerPatch`) ne le touche pas.
  Hors du mode stéréo, il porte le rendu stéréo parallèle de D14, comme un
  flux.
- **Vers un autre appareil** : une sortie `stream`, jouée par un `<audio>`
  dirigé vers l'appareil (`setSinkId`). C'est un autre quartz : NON calé.
- **Les témoins**, lisibles par l'interface :
  - `IConsoleOutput.aligned` : vrai pour une sortie `context`, faux pour un
    flux (« non calé ») ;
  - `console.cardChannels` : par canal de la carte, qui le tient —
    `monitor` (l'écoute), l'identifiant d'un retour, ou `null` ;
  - `output.destination.channels` : les canaux d'un retour.
- **Refus codés** (`MediaGraphError` `unsupported`, rien ne reste dans le
  graphe) :
  - canal absent : la carte a `destination.maxChannelCount` canaux ;
  - canal tenu par l'écoute (2 en stéréo et au casque, 6 en 5.1, 8 en 7.1) ;
  - canal tenu par un autre retour, ou demandé deux fois ;
  - autant de canaux que la sortie en a ; des entiers ;
  - `listen(mode)` : refusé si le mode prend un canal qu'un retour tient
    (on déplace le retour d'abord).
- **Coût** : rien par tranche. Par retour, un `GainNode` d'entrée (et un
  `ChannelSplitterNode` en stéréo) ; pour tous, UNE baie
  (`ChannelMergerNode`, 32 entrées au plus, Web Audio §1.11), posée au
  premier retour et rendue au dernier. La destination prend les canaux du
  plus haut retour, en « discrete ». Aucune allocation au chemin chaud :
  `cardChannels` rend un tableau neuf, à lire sur un geste.
- **Mémoire** : 200 cycles (auxiliaire stéréo retardé et mesuré, mix-minus
  mono, casque sur la carte, réglages en cours au retrait) : chaque nœud
  débranché, la baie rendue, la destination telle qu'avant, autant de nœuds
  au 200e cycle qu'au premier.
- **Non vérifié** : aucune carte multicanale au banc. Le rendu hors ligne
  prouve le graphe (canaux, échantillon, refus) ; il ne prouve pas ce qu'un
  navigateur fait d'une destination dont on change `channelCount` pendant
  que le son joue, ni le brassage d'un périphérique agrégé. À écouter sur
  une carte réelle avant de s'y fier en direct.
- **Tailles** : `@nodefony/media/web` passe de 29,16 à 29,87 Ko gzip, sous le
  budget de 30 Ko, avec 0,13 Ko de marge : l'étape 4 ne tient pas dans ce
  budget sans décision. `@nodefony/media/web/spatial` : 11,59 Ko, inchangé.

**Décisions de l'auteur sur l'étape 3 (2026-12-22).**

1. **Le budget : l'étape 4 a son entrée, `@nodefony/media/web/screens`.**
   - Elle est chargée à la demande (`import()`), seulement quand une sortie
     vers un écran s'ouvre. `@nodefony/media/web` reste à 30 Ko.
   - Son budget est fixé sur la mesure et soumis à l'auteur (journal des budgets).
2. **Pas de destination `device` dans la lib** : accepté.
   - Un autre appareil est un flux (`stream`) joué par l'application.
   - Le témoin `aligned === false` le dit « non calé ».
   - L'alarme « appareil perdu » : FAITE le 2026-12-30 (voir la fin du
     jalon 4).
3. **Le retour MULTICANAL : oui sur le principe, APRÈS l'étape 4.**
   - `format: "5.1" | "7.1"` dans `addOutput`, destination `context` sur 6
     ou 8 canaux. D'ici là, le refus codé reste.
   - Sa taille dans `@nodefony/media/web` sera soumise à l'auteur.
   - Les noms : « retour multicanal » dans la doc ; dans l'interface,
     « stem » (un sous-groupe) et « départ programme » (le master).
4. **`listen()` est REFUSÉ quand un retour tient un canal du nouveau mode** :
   accepté. Aucun retour n'est déplacé tout seul.
   - L'interface explique le refus et propose de déplacer le retour en un
     clic.
   - **À faire APRÈS l'étape 4 : un PATCH DE SORTIE dans la lib.** L'auteur
     déclare sur quelles prises de la carte sort chaque enceinte de l'écoute.
     - Le défaut est l'ordre standard : 1-6 en 5.1, 1-8 en 7.1, celui de
       Chromium et du HDMI.
     - Une collision est refusée.
     - Un ordre non standard est dit : « ordre non standard, vérifiez le
       câblage ».
     - Sa taille sera soumise à l'auteur.
5. **`npm test` enchaîne deux passes** : les projets vitest `unit` et `dom`,
   puis le projet `bench`, qui passe les bancs Chrome UN PAR UN
   (`vitest.config.ts`).
6. **La relance de Chrome au lancement d'un banc** (`headlessChrome.ts`) :
   - elle n'est permise que si la machine est SATURÉE, au sens de
     `machineWitness.ts` (plus de 10 % du temps refusé à l'horloge témoin du
     processus du test, pendant l'attente du premier mot de Chrome) ;
   - elle est toujours écrite : à l'instant de la relance, et dans la ligne
     de résumé du banc ;
   - machine LIBRE : aucune relance. Le banc échoue, et l'erreur dit de
     chercher la cause.
   - Tenu par `clientMediaHarness.test.ts`.

**Étape 4 FAITE dans la lib (2026-12-22).** L'image et le son vers un écran.
L'interface de l'application reste à câbler.

- **L'entrée** : `@nodefony/media/web/screens`, chargée à la demande
  (`await import()`), quand une sortie vers un écran s'ouvre.
  `@nodefony/media/web` n'en porte rien (gardé par
  `clientMediaScreens.test.ts`).
- **L'API** :
  - `openScreens({ host?, texts? })` rend le gestionnaire `IScreens` :
    `placement`, `placementFault`, `list`, `outputs`, `on`, `close`.
  - `screens.output({ id, label?, screen?, image, sound? })` rend une
    `IScreenOutput` : une image en plein écran, et son son.
  - `screens.multiview({ id, label?, screen?, tiles, columns? })` rend une
    `IMultiview` : une fenêtre qui n'est QUE mosaïque.
  - `output.showMosaic({ tiles, columns? })` : la même sortie passe d'une
    image à une mosaïque, et `setImage` en revient, SANS changer de fenêtre
    (2026-12-22). Ouvrir une fenêtre consomme le geste de la personne : en
    changer pour le multiview lui coûtait son plein écran. Une fenêtre par
    écran, seul son contenu change : plein écran, son et calage restent.
  - Toute sortie : `state` (`open`, `fullscreen`, `closed`), `hint`,
    `placed`, `lost`, `stats`, `fullscreen()`, `on()`, `close()`.
- **(a) Le modèle de sortie image + son.**
  - **L'image** (`ScreenImage`) a trois formes :
    - `{ kind: "feed", feed }` : un flux d'images toutes faites. C'est
      l'ANTENNE, `mixer.output`, avec ses transitions ;
    - `{ kind: "track", track }` : une piste vidéo (webcam, partage) ;
    - `{ kind: "video", element }` : la `<video>` d'une tranche (la TV).
  - **Le PRÊT** : `followPreview(output, mixer, imageOf)` montre l'image de
    la source PRÊTE et la suit quand la régie en change. C'est l'image de la
    source, sans titres, comme l'écran PRÊT de la console.
  - **Où la lib prend l'image, sans copie** :
    - l'antenne : la `VideoFrame` que le mélangeur donne à chaque abonné
      (une poignée sur l'image du GPU, pas ses points) ;
    - une piste : la piste elle-même, jouée par une `<video>` de la fenêtre ;
    - une `<video>` : son flux (`captureStream`, W3C Media Capture from DOM
      Elements §2), joué de même.
  - **La fenêtre** : `window.open` sur la zone utile de l'écran (`left` et
    `top` comptés depuis l'origine commune des écrans, W3C Window Management
    §3.2.8), sur permission « window-management » (§3.7).
  - **Le plein écran** : `requestFullscreen({ screen })` est une préférence
    (§3.5) et demande un geste (§4). La lib le tente à l'ouverture. Refusé,
    la fenêtre affiche la consigne ; un clic DANS la fenêtre la met en plein
    écran.
  - **Sans Window Management** (Safari, Firefox) ou permission refusée : la
    fenêtre s'ouvre sur l'écran de la régie, avec la consigne « glissez cette
    fenêtre sur l'écran voulu, puis cliquez ». `placementFault` dit
    `unsupported` ou `denied`.
  - **Le son** (`sound: { output, sinkId? }`, `output` étant une sortie de
    la console) a trois routes, dites par `output.sound.route` :
    - `card` : des canaux de la carte (étape 3), calés à l'échantillon ;
    - `screen` : l'écran lui-même, par un `<audio>` dirigé vers son
      appareil (`setSinkId`). C'est un autre quartz : NON calé ;
    - `app` : un flux sans appareil, que l'application joue.
  - **Un écran débranché** (`screenschange`, §3.3.3) : `output.lost` passe
    à vrai, les abonnés sont prévenus. C'est une alarme à montrer.
  - **Refus codés** (`ScreenError`) : `blocked` (fenêtre non ouverte),
    `duplicate`, `unsupported` (pas de `setSinkId`, pas de flux, pas de
    canvas 2D), `closed`. Une sortie refusée ne laisse rien.
- **(b) Le calage.**
  - `output.calibrate(écart)` : l'écart son − image MESURÉ à l'écran, au
    flash et au blip du décompte (D19). Positif : le blip avant le flash
    (convention d'ITU-R BT.1359-1). La lib pose le retard du son
    (`delayMs`, arrondi à la ms, 0 à 1 000) et rend le reste.
  - `output.sync` : le reste, jugé contre EBU R 37 de bout en bout :
    `in`, `audio-early` (plus de 40 ms d'avance) ou `audio-late` (plus de
    60 ms de retard). `null` tant que rien n'est mesuré. Hors cible,
    l'interface le dit.
  - **Limite écrite : pas de retard d'IMAGE.** Un son en retard qui n'a plus
    de retard à retirer reste en retard. `sync.imageDelayMs` dit de combien
    l'image devrait attendre ; la lib ne le fait pas.
  - **La mesure reste à la main** : aucune API ne donne la latence d'un
    écran. On lit l'écart sur un appareil de mesure, ou on règle le retard à
    l'œil sur le décompte puis on déclare `calibrate(0)`.
- **(c) Une tranche par écran** : une sortie dont l'image est la piste ou la
  `<video>` de la tranche. La piste appartient à la tranche : fermer la
  sortie ne l'arrête pas.
- **(d) Le multiview** : UNE fenêtre, une grille de cases (libellé, témoin
  rouge ou vert par `tally(id, …)`, posé sur un geste).
  - **« Un dessin pour toutes » est tenu par le navigateur** : il compose
    la fenêtre une fois par rafraîchissement. La lib ne dessine que les cases
    en flux d'images (l'antenne), une fois par image neuve.
  - **Écarté : un seul canvas en mosaïque.** Il imposerait un dessin de la
    lib par case et par image, là où une piste n'en demande aucun.
- **Le coût, compté** (banc Chrome, `clientMediaScreensChrome.test.ts`) :
  - l'antenne : 50 images, 50 dessins ; au repos, 0 dessin ; 5 images dans le
    même rafraîchissement, 1 dessin, les 4 autres fermées ;
  - une piste : 0 dessin de la lib, aucun code par image ;
  - le multiview de 4 cases : 25 images d'antenne, 25 dessins ;
  - **aucune allocation par image** : une image reçue est tenue, dessinée
    au rafraîchissement suivant de la fenêtre par le même rappel, puis
    fermée. Fenêtre cachée : une seule image tenue, aucune file.
- **Mémoire** : 200 cycles ouvrir / fermer (antenne, piste, multiview, image
  en attente au retrait).
  - Dans Chrome (600 fenêtres) : documents 2 → 2, écouteurs 1 → 1, nœuds
    29 → 29, fenêtres 2 → 2 ; chaque `VideoFrame` fermée.
  - Par les faux stricts : écouteurs, rappels d'affichage, flux tirés d'une
    `<video>` et `<audio>` tous rendus, que la sortie soit fermée par le
    code ou par la personne.
- **Constaté au banc** (Chrome sans écran) :
  - **Chrome n'ouvre qu'UNE fenêtre par geste** : la seconde est refusée
    (`blocked`), sauf si le site est autorisé à ouvrir des fenêtres. Une
    sortie par clic, ou cette autorisation.
  - Le plein écran demandé depuis la page de la régie est refusé : le clic
    dans la fenêtre reste nécessaire.
- **Non vérifié** :
  - aucun second écran au banc : le placement réel, le plein écran sur un
    écran externe et Safari restent à constater ;
  - aucune durée mesurée : le Mac était sur batterie, en mode économie
    d'énergie. Le coût en temps d'un dessin et la latence de bout en bout
    restent à mesurer sur secteur ;
  - le coût de `captureStream` sur une `<video>` de TV, et de N écrans sur
    la box ;
  - le texte d'EBU R 37 et de BT.1359-1 n'a pas été relu ici : les seuils
    viennent de la veille du 2026-12-21. Window Management a été relu par
    extraits (brouillon de l'éditeur du 2026-12-11).
- **Taille** : `@nodefony/media/web/screens` pèse 3,80 Ko gzip.
  `@nodefony/media/web` est inchangé.

**Étape 4, suite FAITE dans la lib (2026-12-22) : la grille autonome
(décision 2) et toute tranche à image vers un écran (décision 3).**

- **La grille** : `mountGrid(conteneur, { tiles?, columns?, stats? })`
  (`web/screens/grid.ts`, exportée par `@nodefony/media/web/screens`) rend
  une `IGrid` : `el`, `tiles`, `stats`, `setTile({ id, label?, image })`,
  `removeTile(id)`, `columns(n | null)`, `tally(id, nom | null)`, `via(id)`,
  `unmount()`.
  - Elle se pose dans n'importe quel élément : une page, ou le `<body>`
    d'une fenêtre d'écran. `screens.multiview` et `screens.output`
    l'appellent dans leur fenêtre ; leur API n'a pas changé.
  - **Le témoin est UNE classe** sur la case (`nf-tally-<nom>`), au nom
    libre, écrite seulement quand elle change. `program` et `preview` ont
    leur règle, dans une feuille construite (`CSSStyleSheet()` et
    `adoptedStyleSheets`, CSSOM ; lu : MDN, pas le texte de la
    spécification) : une par document quel que soit le nombre de grilles,
    rendue à la dernière. Sans cette API, un `<style>` dans la grille.
  - **Les colonnes** : imposées, ou la plus petite grille carrée ; le style
    n'est écrit que quand leur nombre change.
  - Chaque case porte `data-tile` (son identifiant) : un écouteur sur la
    grille suffit pour choisir une case.
  - **Compté au banc Chrome** : six pistes dans une page, six `<video>`,
    0 dessin et 0 image passés par la lib ; 200 cycles poser / retirer :
    nœuds 29 → 29, écouteurs 1 → 1, documents 2 → 2, feuilles 0, images
    ouvertes 0. Par les faux stricts : 200 cycles (flux, piste, `<video>`,
    image en attente, case remplacée) ne laissent ni élément, ni abonné, ni
    rappel d'affichage.
- **Toute tranche à image** va seule sur un écran, par `{ kind: "feed" }` :
  rien de neuf dans `web/screens`.
  - **L'image d'un fichier** : `source.video.feed` (`IContainerVideo`,
    `web/container/video.ts`), un `IFrameFeed`. Chaque image MONTRÉE, à
    son instant sur l'horloge du son ; une copie de la poignée par abonné
    (`clone()` de W3C WebCodecs : une référence de plus sur la même image, aucun point copié — de mémoire, texte non relu ici), que
    l'abonné ferme ; l'image tenue à l'arrivée d'un abonné ; rien sans
    abonné. Elle ne passe ni par `video.image` ni par `wants` : le
    mélangeur n'en sait rien, et reçoit toujours les siennes d'avance.
  - **Une source générée** (mire, PLUGE, amorce) :
    `generatedFeed(source, { width?, height?, fps?, now? })` de
    `@nodefony/media/web/mixer`. Le même gestionnaire et le même calcul que
    la mire du cœur, dans la page, chargés à la demande (`web/mixer/solo.ts`).
    Une mire : UNE image faite, une copie de poignée par abonné, aucun
    minuteur. Une amorce lancée : chaque image tenue jusqu'à son instant
    par un réveil (trois images d'avance au plus).
  - **Chemins écartés**, et pourquoi :
    - une piste par `MediaStreamTrackGenerator` (W3C mediacapture-transform ;
      non lu ici) : la fenêtre n'aurait rien à dessiner, mais seul Chromium
      l'expose à la page (rapporté, non vérifié ici), et chaque image
      passerait par la file d'une `<video>`, sans date. Non mesuré ;
    - un canvas de la fenêtre confié au Worker du mélangeur (comme l'écran
      PRÊT) : aucun code de la page par image, et l'image sur sa case de
      régie. Le Worker du mélangeur est à 7,98 Ko pour 8 : il n'y a pas la
      place. À rouvrir si l'auteur relève ce budget ;
    - le canvas de la vignette (`thumbnail`) : un seul canvas par fichier,
      déjà pris par la tête de tranche.
  - **Limites écrites.** L'image seule est celle de la SOURCE : ni titres,
    ni transitions. Elle ne passe pas par la grille des cases de la régie :
    elle part au minuteur de la page, puis au rafraîchissement de l'écran.
    Pour mesurer un calage (flash et blip), l'amorce à l'antenne reste la
    référence.
  - **Compté au banc Chrome** (sur secteur, sans économie d'énergie) :
    - fichier : 37 images reçues en 1,5 s, 37 dessins, 0 sautée ; au repos
      (pause) 0 dessin ; un saut à l'arrêt, 1 image ; chaque `VideoFrame`
      fermée. Écart « son joué − image » à l'arrivée de l'image : médiane
      0,0 ms, de −5,3 à +8,0 ms sur deux passes (une mesure d'une machine,
      pas une garantie) ;
    - mire : 1 image, 1 dessin, 0 de plus après vingt rafraîchissements ;
      le blanc à 75 % lu à l'écran (191, 191, 191) et le bleu (0, 0, 191) ;
    - amorce : 4 images (« 10 », « 3 », le flash, le noir), 4 dessins ;
      aucune avant son instant ; retard à l'arrivée de 0,0 à 1,6 ms.
  - **Mémoire** (faux stricts) : 200 cycles brancher / débrancher sur un
    fichier en lecture et sur une mire, 200 amorces fermées en route :
    chaque image fermée une fois, aucun réveil laissé.
- **Tailles** (gzip −9, minifié) : `web/screens` 4,22 Ko (budget 5) ;
  `web/mixer` 8,31 → 8,38 Ko (budget 8,5) ; `web` 29,87 Ko, `web/container`
  5,18 Ko et le Worker du mélangeur 7,98 Ko, inchangés. Les morceaux chargés
  à la demande, hors budget : l'image d'un fichier 2,03 → 2,14 Ko ; la
  source générée seule 4,72 Ko, calcul de la mire compris.
- **Non vérifié** : Safari ; un second écran réel ; N écrans de tranches à
  la fois sur une petite machine ; le coût en temps d'un dessin.

**Étape 5 FAITE (2026-12-22) : les docs.** `skill/references/api.md`
(« `@nodefony/media/web/screens` », « Toute tranche à image », « La
grille », « Le son et le calage »), `skill/references/pieges.md`
(« Sorties vers un écran »), `skill/SKILL.md` (vingt-quatre entrées, les
façades) et le plan de migration (l'entrée, son budget dans le bloc, ce qui migre
avec les étapes 3 et 4).

**Jalon 4 — le retour multicanal et le patch de sortie [PROPOSÉ le
2026-12-22, à valider par l'auteur ; relu par Fable, corrigé ; CODÉ le 2026-12-30 dans la lib : retour,
`patch`, tronc, témoin par canal ; `speakerPatch` gardé, l'interface reste à brancher].** Le principe des deux
est acquis (décisions 3 et 4 sur l'étape 3). Ceci dit comment.

**(a) Le retour multicanal** (dans l'interface : « stem » pour un
sous-groupe, « départ programme » pour le master).

- **L'API** : `format: "5.1" | "7.1"` dans `ICardOutputSpec`, avec 6 ou 8
  `channels`, dans l'ordre des canaux de la disposition de la lib.
  L'ordre du tableau EST le patch de ce retour : rien d'autre à régler.
- **Source** : `master` ou un sous-groupe, les seuls bus aux canaux de
  l'écoute. Un auxiliaire et un mix-minus sont mono ou stéréo : refus codé.
- **Le format doit être celui de l'écoute en service.** Les bus ont les
  canaux du mode (`listen`) ; 5.1 vers 7.1 et l'inverse ne sont pas proposés
  (décision 3 de D25). Sinon : refus codé. Une disposition sur mesure est
  refusée aussi : son format n'a pas de nom.
- **Changer d'écoute pendant qu'un retour multicanal est ouvert** : proposé,
  REFUSÉ avec un code, comme pour un canal tenu (redemander le mode en
  service reste sans effet). L'interface propose « fermer le départ, puis
  changer ». Un départ 5.1 qui
  deviendrait stéréo sans prévenir est une faute d'antenne.
  - Écarté : le retour se tait, ou passe en stéréo sur ses deux premiers
    canaux, avec un témoin. L'écoute resterait libre, mais ce qui part
    changerait à cause d'un geste de la régie.
- **Il prend le bus lui-même, jamais son jumeau stéréo** : aucun
  `retarget`, et il n'ouvre pas le rendu parallèle.
- **Aucun mixage de canaux** : le BUS du retour naît à deux canaux ; il prend
  ceux du format avant d'être câblé, sinon un 5.1 serait replié et un 7.1
  tronqué à G/D. L'entrée de la baie est en « discrete » au-delà de deux
  canaux (Web Audio ne définit pas le 7.1, D14).
- **Coût** : les nœuds d'un retour stéréo (une entrée, un séparateur), aucun
  par tranche. Retard, fader, mute et point de sortie sans changement.
- **La mesure est à étendre** : le vumètre ne lit que deux canaux, et la
  sonie sans poids replie avant de mesurer, donc serait fausse. Un retour
  multicanal prend par défaut les poids BS.1770 de sa disposition.
- **Limite écrite** : une écoute 5.1 et un départ 5.1 demandent 12 canaux ;
  en 7.1, 16. Une sortie HDMI à 8 canaux n'y suffit pas.

**(b) Le patch de sortie de l'écoute.**

- **Ce qui existe** : `speakerPatch(map)`, une permutation de 0 … N − 1,
  en mode enceintes seulement (l'application la limite à 5.1 et 7.1). `map[k]` est le canal de la console qui sort sur
  la prise k. Il ne sait pas sortir l'écoute ailleurs que sur les N
  premières prises.
- **L'API proposée** : `console.patch(prises | null)` la REMPLACE.
  `prises[c]` est la prise de la carte, comptée depuis 0, où sort le canal c
  de l'écoute. C'est le même sens que `destination.channels` d'un retour :
  une seule convention pour toute la baie. `speakerPatch` est
  supprimé, sans alias (un ancien appel casse à la compilation), et
  `graph.patchSpeakers` suit le même sens.
  - **Piège** : c'est l'INVERSE du sens actuel. Un échange de deux canaux est
    son propre inverse, donc les tests d'aujourd'hui (C ↔ SR) passeraient
    avec le sens faux. Il faut un test sur un cycle de trois canaux.
  - Les brassages déjà gardés par l'application se relisent en les inversant,
    sous une clé neuve : un ancien fichier n'est jamais lu dans le nouveau
    sens.
- **Il vaut pour tout mode** : 2 prises en stéréo et au casque, 6 en 5.1, 8
  en 7.1. Un patch par MODE et disposition, pas par nombre de canaux : la
  stéréo et le casque en ont deux chacun. La lib les retient tous, déclarés
  avant `listen`, qui vérifie celui du mode demandé. La
  stéréo compte : l'écoute sur 3-4 libère 1-2 pour le programme.
- **Le défaut est l'ordre standard**, sans aucun nœud. `null` y revient.
- **Une collision est refusée**, avant de rien toucher : prise absente,
  demandée deux fois, tenue par un retour. `listen(mode)` vérifie les prises
  du patch de CE mode, et non plus « les N premières ».
- **Un patch gardé peut devenir faux** (autre appareil, prise prise par un
  retour) : refus codé, jamais un retour silencieux à l'ordre standard.
- **Entre la demande et le fond du creux**, les prises de l'ancien ET du
  nouveau mode sont tenues : un retour ouvert à cet instant ne peut pas en
  partager une.
- **Le mot « programme »** : la sortie PROGRAMME de l'étape 1 est l'écoute
  elle-même et suit son patch. « Le programme sur 1-2 » est un retour de
  source `master`.
- **Le témoin** `patchStandard` : faux quand l'ordre n'est pas le standard.
  L'interface dit « ordre non standard, vérifiez le câblage ».
- **`cardChannels`** rend `monitor` sur les prises réellement tenues.
- **Poser un patch ne doit pas toucher les retours.** `speakerPatch` creuse
  le bus master. Un retour stéréo y échappe aujourd'hui (il est sur le
  jumeau) ; le casque binaural sur la carte, non : défaut présent, lu, à
  prouver par un test. Le départ multicanal et le patch en stéréo y
  tomberaient aussi.
  - Le creux passe sur un nœud de TRONC, entre les câbles des haut-parleurs
    et la destination. Pas sur ces câbles : leur gain porte le fader du
    programme et une montée différée, qu'un creux annulerait.
  - Son coût : un `GainNode` pour toute la console. Posé d'avance ou au
    premier patch : à trancher par le test « aucun clic au premier patch ».
- **Une seule TABLE des prises, deux `ChannelMergerNode`** : celui de
  l'écoute (`AudioGraph`) et celui des retours (`Console`). Écarté : une
  baie unique, qui n'épargne qu'un nœud, croise deux couches, et couperait
  l'écoute au retrait du dernier retour. La destination prend les canaux de
  la plus haute prise tenue.

**L'ordre** : (1) le test témoin du casque creusé, qui doit échouer ; (2) le
tronc, sans changer l'API ; (3) la table des prises ; (4) `patch` et la
migration de l'application (fichier du serveur, route, tests d'enceintes) ;
(5) le retour multicanal, puis sa mesure.

**Les tests** (hors ligne, puis 200 cycles) : chaque canal d'un départ 5.1 et
7.1 sur sa prise, au bit près et au même échantillon que l'écoute ; un cycle
de trois ; l'écoute stéréo sur 3-4 et le programme sur 1-2 ; chaque refus sans
trace dans le graphe ; le départ et le casque inchangés pendant un patch ; un patch
pendant un retard du programme et pendant un solo ; le dernier retour retiré
avec l'écoute patchée ; la sonie 5.1 contre le calcul ; un patch gardé devenu
invalide ; nœuds et câbles rendus.

**Non vérifiable sans matériel** : aucune carte de plus de 8 canaux au banc.
Le rendu hors ligne prouve le graphe, pas ce que fait un navigateur quand
`destination.channelCount` change pendant que le son joue.

**À décider par l'auteur** : (1) `listen()` refusé tant qu'un retour
multicanal est ouvert ; (2) `patch` remplace `speakerPatch`, sens inversé ;
(3) le budget de `@nodefony/media/web` : 29,87 Ko pour 30, le chiffre viendra
d'un prototype mesuré.

**Dans la console, et l'alarme (2026-12-30).**

- **Un retour multicanal** s'ouvre depuis la carte (page Sorties) ou la
  fenêtre du bus. Impossible, une phrase dit pourquoi, avec le geste qui lève
  l'obstacle : autre carte, écoute au même format, retour à débrancher. Il
  faut deux fois les canaux du format : 12 prises en 5.1, 16 en 7.1.
- **Un seul câblage par mode** : le test des enceintes et les prises choisies
  écrivent le même. L'application ne donne à la lib que `patch`. Les
  brassages déjà gardés sont relus en les inversant.
- **Le témoin de l'écoute** relit `destination.channelCount`,
  `channelInterpretation` et `maxChannelCount` (Web Audio §1.10), jamais le
  geste.
- **La surveillance** est `watchOutputs` : `devicechange` (Media Capture and
  Streams §9.2), `error`, `statechange` et `sinkchange` (Web Audio §1.2.2,
  §2.8). Aucune sortie de secours : elle dit, l'opérateur choisit. Le contexte
  n'est relancé que si le même appareil choisi revient.
- **Non vérifié** : une carte réelle de plus de 2 canaux, un vrai débranchement.
  `playbackStats` (trous de lecture) n'est pas surveillé.

**Proposé avec l'étape 4 ; les six points tranchés par l'auteur le 2026-12-22.**

1. **Le budget de `@nodefony/media/web/screens`** : **5 Ko, décidé par
   l'auteur le 2026-12-22** (3,80 Ko mesurés ; un dépassement revient à
   l'auteur avec le chiffre).
2. **« Un dessin pour toutes » tenu par le compositeur du navigateur**, et
   non par un canvas unique : **décidé par l'auteur le 2026-12-22**, avec une
   condition : la grille devient une brique autonome, posable dans une page
   comme dans une fenêtre, pour servir à la future visio (voir « Le
   multiview et la visio » plus bas). **FAIT le 2026-12-22** (`mountGrid`).
3. **L'image d'un fichier ou d'une source générée** (la mire) n'a ni piste ni
   `<video>` : elle ne va pas seule sur un écran aujourd'hui. **Décidé par
   l'auteur le 2026-12-22 : TOUTE tranche à image se câble sur un écran,
   fichier et mire compris, à faire maintenant** (un écran par tranche,
   comme en régie ; des clips d'un spectacle sur des écrans séparés). Cela
   touche `web/container` et `web/mixer` : taille mesurée, et soumise à
   l'auteur si `web` passe 30 Ko. **FAIT le 2026-12-22** (`video.feed`,
   `generatedFeed` ; `web` inchangé, voir « Étape 4, suite »).
4. **Le PRÊT avec ses titres** : le mélangeur n'a pas de sortie PRÊT en flux
   d'images. **Décidé par l'auteur le 2026-12-22 : la source PRÊTE seule
   maintenant ; un PRÊT complet (titres, incrustations), en option, quand
   la composition arrivera (D16)** — comme la sortie « Preview » des
   mélangeurs, à côté de leurs « clean feed » (manuels ATEM, aide vMix,
   rapporté). Un second rendu complet coûte la carte graphique à chaque
   image : à mesurer ce jour-là.
5. **Une mesure automatique de l'écart** (micro et caméra de la régie devant
   l'écran, sur le flash et le blip) : possible, non étudiée. **Décidé par
   l'auteur le 2026-12-22 : la mesure à la main maintenant ; le calage
   automatique est un CHANTIER FUTUR, veille d'abord** (la webcam et le micro
   ont leur propre retard, à calibrer avant de mesurer ; précision visée :
   une image). Utile à la box de spectacle : installer, « caler », fini.
6. **Trouver l'appareil audio d'un écran** : aucune API ne relie un écran à
   son appareil audio. **Décidé par l'auteur le 2026-12-22 : l'interface
   propose l'appareil au nom proche, en tête du choix Son, avec un repère ;
   l'opérateur confirme d'un clic ; le choix est RETENU** (le même écran
   rebranché retrouve son son). Jamais de branchement automatique : un son
   de programme dans le mauvais appareil est l'erreur à ne pas faire.

**Le multiview et la visio : une grille réutilisable** [décidé par
l'auteur le 2026-12-22, en vue de la visio].

Une galerie de visio (participants en mosaïque, celui qui parle encadré,
plusieurs pages quand ils sont nombreux) et le multiview de la régie sont
le même objet : une grille de cases qui montrent chacune une image, avec un
témoin par case. Ce paragraphe dit ce que la visio reprendra, pour qu'elle
parte de là et ne refasse rien.

| Ce que la visio demandera                        | Ce qui existe (ou est décidé)                                                                                                                                                                                                   | Où                                           |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| montrer l'image d'un participant sans coût       | `createView` : une piste vidéo (`{ kind: "track", track }`, ce que rend WebRTC pour un participant distant) devient une `<video>` ; le navigateur compose seul, AUCUN dessin de la lib par image                                | `web/screens/view.ts`                        |
| une mosaïque de N participants                   | la grille `mountGrid(conteneur, { tiles })` : colonnes, une case par image, libellé par case ; posable dans un élément de la page (FAIT le 2026-12-22) ; le multiview l'appelle dans sa fenêtre                                 | `web/screens/grid.ts`                        |
| encadrer celui qui parle                         | le témoin de case (`grid.tally(id, nom)`) : le rouge ANTENNE / vert PRÊT de la régie devient « parle » (la classe `nf-tally-<nom>`, dont la règle est à l'application) ; un changement de classe, aucun dessin                  | `web/screens/grid.ts`                        |
| savoir qui parle                                 | le flux de niveaux partagé des vumètres (`ILevelFeed`), un seul ticker pour toutes les mesures                                                                                                                                  | `web` (console)                              |
| beaucoup de participants                         | les pages de tranches : remplissage par la largeur, voyants par page (`packPages`) — même logique pour des pages de participants                                                                                                | `frontend/src/consolePages.ts` (application) |
| des participants qui arrivent et repartent       | `setTile` / `removeTile` par identifiant ; une case partie libère sa place                                                                                                                                                      | `web/screens`                                |
| l'orateur en grand, les autres en vignettes      | une DISPOSITION est une fonction pure qui calcule des rectangles (déjà prévu pour la composition, D16 « des calques, prête pour la visio »)                                                                                     | D16                                          |
| envoyer l'antenne dans la visio comme une caméra | une SORTIE RÉSEAU de la console, dans la logique des sorties D25 : l'antenne en piste vidéo (`MediaStreamTrackGenerator`, sinon `captureStream()` du canvas d'antenne), la pièce que D16 dit obligatoire avant le pont de visio | à faire avec WebRTC (mediasoup)              |

Ce que la grille ne fait PAS, et ne fera pas : enregistrer ou diffuser la
mosaïque comme UNE image. Une mosaïque à enregistrer ou à envoyer est une
COMPOSITION du mélangeur (D16) ; la grille est une vue de contrôle, dessinée
par le navigateur. Les deux se rejoignent par les mêmes dispositions (fonctions
pures), pas par le même rendu.

Ce qui restera propre à la visio, posé AU-DESSUS de la grille sans la
changer : la détection de l'orateur (seuil et anti-rebond sur les niveaux),
l'épinglage d'un participant, les modes galerie / orateur, la bande passante
(demander une couche plus petite d'un participant montré en vignette,
simulcast, D16).

**L'interface de l'application** (maquettes validées par l'auteur le
2026-12-22, `sorties.html` et `console-reglages.html` ;
ce ne sont pas des spécifications) :

- **le panneau à onglets de droite disparaît** : la console prend toute la
  largeur ; SOURCES, SORTIES et l'aide (« ? ») passent dans sa barre ;
- **chaque tranche a une zone ENTRÉE et une zone SORTIE** ; un clic ouvre la
  fenêtre de CETTE tranche (Entrée · Gain-EQ · Sortie · Trajet), flottante,
  NON modale, une seule à la fois ; pareil pour les aux, les groupes et le
  master ;
- **les pages SOURCES et SORTIES** sont des vues complètes, par-dessus la
  console, qui continue de jouer ; SORTIES reprend la liste des sorties, les
  canaux de la carte, les écrans et les alarmes ;
- **les tranches se paginent selon la largeur** (pas un nombre fixe) : le
  MASTER IMAGE et les bus audio restent fixes à droite, et l'IMAGE y a la
  plus grande place, en part de la largeur, jamais en pixels fixes ; pages
  intelligentes (antenne, actives, solo), pages à soi, clavier, recherche ;
- **le gain et l'égaliseur se règlent dans un dialogue** (courbe à points
  qu'on glisse) au lieu des rotatifs ; « ENV » met les envois d'un aux sur
  les faders.

**Limites, écrites.**

- **Pas de limiteur de sortie** : aucune source lue ne le décrit (veille
  § 3). C'est un traitement (D3) ; à rouvrir avec une source.
- **Pas de sortie de secours automatique** (aucune source primaire).
- **Pas de matrice au sens des consoles live** (bus de bus) au-delà de ce que
  font les sorties : une sortie prend UNE source.
- **Safari et Firefox** : la régie sur l'appareil par défaut ; les autres
  sorties par `<audio>`. Le binaural et le multicanal par carte restent
  possibles là où `maxChannelCount` le permet (Safari annonce 2 sur une
  sortie stéréo, rapporté).

**Avant le code.** Une **maquette** de la section des sorties de
l'application (liste des sorties, format, destination, retard, vumètre,
alarme), à valider par l'auteur. Puis un **banc** :

- le coût d'une sortie binaurale par enceintes virtuelles (Chrome, Mac) ;
- l'écart entre deux sorties `context` d'une même carte (nul, à
  l'échantillon) ;
- l'écart et la dérive d'une sortie `device` (mesurés, affichés) ;
- un appareil réuni par le système (agrégé macOS, PipeWire sur la box
  Linux) : Chrome voit-il tous ses canaux, et quelle dérive reste-t-il ;
- le coût de N écrans de tranches et du multiview sur la box.

### D26 — Les sources : une source est un objet, la tranche la choisit [demandé par l'auteur et VALIDÉ le 2026-12-22, à confirmer à l'usage ; maquette `sources-tranche.html` ; codé le 2026-12-22 dans `web/sources` : types, registre, les signaux de réglage, la tranche qui change de source, le flux de son par adresse, le micro, la caméra, le partage et le fichier (étapes 1 à 5), le HLS et la chaîne du boîtier (étape 6), la console branchée (étape 7) ; reste la radio dans Safari, et l'étape 8]

**Le problème** (2026-12-22). Une source peut être une télévision, une radio ou un
MP4, mais une tranche n'a pas le choix de la sienne ; et une sortie est un objet,
pas une source.

Constaté dans le code :

- la lib type la façon de brancher le SON (`SourceSpec` : élément, flux,
  piste, nœud) et la politique (`kind`, D3), rien d'autre ;
- l'image passe par un autre chemin (`ConsoleVision.put`), la lecture par un
  troisième (`IContainerSource`), les réglages par chaque composant ;
- chaque composant de l'application a UN identifiant fixe : une source par type.

**La décision proposée.**

1. **Une source est un objet, `IConsoleSource`**, le pendant de
   `IConsoleOutput` : son nom, sa politique, ses pistes son, son image, sa
   lecture, son état (types plus bas).
2. **Un type de source est un PILOTE**, `ISourceDriver<Ask, Live>` : il dit ce
   que le type sait faire, combien de places restent (`room()`) et ouvre une
   source. Ajouter un type n'est jamais modifier la console.
   - Dans la lib : appareil (micro, caméra), partage d'écran, flux par
     adresse, fichier, source générée (D19).
   - Dans l'application : la chaîne du boîtier TV et son disque. La lib ne
     connaît aucun opérateur.
3. **Autant de sources qu'on veut par type.** Une vraie limite est un refus
   codé `limit`, affiché AVANT le choix. Exemple : un boîtier qui n'accorde
   que deux chaînes à la fois.
4. **La tranche choisit sa source** : `openStrip(console, id, entrée)`, puis
   `strip.setInput(IChannelInput | null)` (« La tranche et sa source, codé »,
   plus bas).
   - Les réglages restent (gain, EQ, envois, fader), comme sur une console où
     l'on change le câble d'entrée. Même type et même disposition : fondu de
     30 ms. Sinon : un silence d'environ 0,2 s, sans clic.
   - Un type protégé (`broadcast`) suspend les traitements interdits par D3 ;
     ils reviennent avec une source qui les permet.
   - Une tranche peut être VIDE : réglée d'avance, elle attend sa source.
   - Image et son restent ensemble : une source, une tranche. Un fichier à
     plusieurs pistes garde son cadre de tranches.
   - Une source déjà prise n'est pas ouverte deux fois : le choix mène à la
     tranche qui la tient.
   - À l'antenne, changer de source demande une confirmation.
   - Un micro ou une caméra qui ENTRE sur une tranche ferme son fader
     (larsen), coupe ses envois pré-fader et son solo : seule exception à
     « les réglages restent » (`closed`, demandé par qui le branche).
5. **Mémoire** : 200 cycles ouvrir, échanger, fermer, pour chaque type ; ni
   élément, ni piste, ni décodeur, ni place ne reste.

**L'ordre** : (1) les types et le registre, avec un faux pilote ; (2) la
source générée, qui n'a ni geste, ni réseau, ni CORS ; (3) le retrait sans clic
et le changement de source, prouvés hors ligne ; (4) la radio ; (5) fichier, micro,
caméra, partage ; (6) HLS, puis la TV ; (7) la page Sources et la tranche ;
(8) les docs.

#### D26 — les types [écrits, relus par Fable, réécrits et compilés en strict le 2026-12-22 ; cinq fautes volontaires refusées]

```ts
/** Une piste son. Son nœud est STABLE tant que sa disposition ne change pas. */
export interface ISourceTrack {
  readonly id: string;
  readonly label: string;
  /** RFC 5646 (« fr ») ; un conteneur dit de l'ISO 639-2 (« fra ») : au pilote de convertir. `null` : inconnue. */
  readonly lang: string | null;
  readonly layout: ChannelLayout;
  readonly node: AudioNode;
}
/** Au moins une piste : une source sans son a `sound: null`, jamais une liste vide. */
export type SourceTracks = readonly [ISourceTrack, ...ISourceTrack[]];

/** L'image, sous les trois formes que la console emploie : une seule décodée. */
export interface ISourceImage {
  readonly width: number;
  readonly height: number;
  readonly frameRate: number | null;
  /** Pour le master image et le PRÊT (D16). */
  readonly mixer: IImageSource;
  /** Pour un écran (D25). S'il porte une `<video>`, c'est pour l'IMAGE : son son est à la source. */
  readonly screen: ScreenImage;
  /** Pour la tête de tranche ; `null` : la vignette est l'image de `screen`. */
  readonly thumbnail: ((canvas: HTMLCanvasElement | null) => void) | null;
}

/**
 * La lecture d'un fichier : la forme même de la source de conteneur (D15).
 * Source fermée : `play` et `pause` ne font plus rien, `seek` est refusé.
 */
export type SourceTransport = Pick<
  IContainerSource,
  | "play"
  | "pause"
  | "seek"
  | "state"
  | "position"
  | "duration"
  | "end"
  | "buffered"
  | "timeAt"
  | "contextTimeAt"
>;

/**
 * Pourquoi une source ne s'ouvre pas (D11) :
 * - `denied` : la personne ou le système refuse ; `missing` : rien à ouvrir
 *   (appareil absent, adresse inconnue) ;
 * - `limit` : plus de place ; `busy` : cette source est déjà ouverte ici
 *   (`holder` la rend), ou s'ouvre ;
 * - `unsupported`, `format`, `network` ; `aborted` : annulée ;
 * - `failed` : le pilote a levé autre chose, gardé dans `cause`.
 */
export type SourceRefusal =
  | "denied"
  | "missing"
  | "limit"
  | "busy"
  | "unsupported"
  | "format"
  | "network"
  | "aborted"
  | "failed";

export class SourceError extends Error {
  override readonly name = "SourceError";
  /** Le code seul est du contrat. */
  constructor(
    readonly reason: SourceRefusal,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/**
 * Une `SourceError`, même d'une autre copie de ce module (deux entrées bâties
 * à part ont chacune leur classe : `instanceof` n'en verrait qu'une).
 */
export const isSourceError = (e: unknown): e is SourceError =>
  e instanceof Error && e.name === "SourceError" && "reason" in e;

/** Pourquoi une source OUVERTE s'est perdue. `origin` : l'autre site n'autorise pas la lecture (CORS). */
export type SourceLoss = "gone" | "network" | "format" | "origin";
export type SourceState =
  | { readonly phase: "ready" }
  | { readonly phase: "waiting" }
  | { readonly phase: "lost"; readonly loss: SourceLoss }
  | { readonly phase: "closed" };

/**
 * Ce qui a changé dans une source, à relire :
 * - `state` : sa phase ; `label` : son nom ;
 * - `sound` : ses pistes (liste, disposition ou nœud) ;
 * - `image` : son image. L'ancienne s'arrête dès que les écouteurs ont rendu
 *   la main : qui la montre prend la neuve dans l'appel même ;
 * - `transport` : la lecture d'un fichier (partie, en pause, finie, déplacée),
 *   jamais sa position qui avance ;
 * - `settings` : ses réglages ({@link ITunable}) ;
 * - `stream` : ce que la norme de son flux décrit (HLS : variantes, rendus,
 *   fin annoncée).
 */
export type SourceFact =
  "state" | "label" | "sound" | "image" | "transport" | "settings" | "stream";

/** Ce que la console lit d'une source, quel que soit son type : rien à régler. */
export interface IConsoleSource {
  readonly id: string;
  readonly type: string;
  readonly label: string;
  /** FIXE pour la vie de la source : la politique (D3) ne change pas sous la tranche. */
  readonly kind: SourceKind;
  readonly sound: SourceTracks | null;
  readonly image: ISourceImage | null;
  readonly transport: SourceTransport | null;
  readonly state: SourceState;
  readonly onChange: (run: (fact: SourceFact) => void) => () => void;
  /**
   * Rend tout ; la promesse est tenue quand la PLACE est rendue. Idempotent.
   * Passe à `closed` et prévient (`state`) AVANT de tenir sa promesse : sans
   * cela le registre la croit ouverte.
   */
  readonly close: () => Promise<void>;
}

/**
 * Des réglages à chaud. Une seule file de commandes par source : la dernière
 * demande gagne. Le fait `settings` CLÔT un réglage : ceux qu'il entraîne
 * (`sound`, `image`, `label`) le précèdent.
 */
export interface ITunable<Settings extends object> {
  readonly settings: Readonly<Settings>;
  readonly tune: (
    patch: Partial<Settings>,
  ) => Promise<"applied" | "superseded">;
}
/**
 * Une autre matière dans la MÊME source (zapper) : la tranche garde sa place.
 * Le pilote réserve la demande neuve ({@link ISourceHost.rekey}) AVANT de
 * charger, et conclut quand il sait.
 */
export interface IReloadable<Ask> {
  readonly load: (ask: Ask) => Promise<"applied" | "superseded">;
}

export interface ISourceHost {
  readonly id: string;
  /** Le nom du type, à reprendre tel quel dans `IConsoleSource.type`. */
  readonly type: string;
  readonly context: BaseAudioContext;
  /** Levé si l'OUVERTURE est annulée, jamais après : c'est alors `close()` qui rend tout. */
  readonly signal: AbortSignal;
  /** Le nœud d'un élément, par le registre du moteur (un seul par élément, refus CORS et HLS natif). */
  readonly element: (
    element: HTMLMediaElement,
    transport: MediaTransport,
  ) => AudioNode;
  /** Le nœud d'un flux ou d'une piste (micro, partage, participant), par le moteur. */
  readonly input: (input: SourceInput) => AudioNode;
  /**
   * La source ouverte change de matière (`load`) : RÉSERVE la demande neuve
   * sans lâcher l'actuelle — un chargement peut échouer, et personne ne doit
   * avoir pris l'ancienne entre-temps. Rend de quoi conclure, une fois :
   * `true`, la neuve est montrée ; `false`, échec ou zap dépassé, elle est
   * rendue. Sans effet avant l'ouverture et après la fermeture.
   *
   * @throws SourceError `busy` : une AUTRE source tient déjà cette demande
   */
  readonly rekey: (key: string | null) => (loaded: boolean) => void;
}
/** Une source proposée au choix : la montrer n'ouvre rien. */
export interface ISourceOffer<Ask> {
  readonly label: string;
  readonly detail: string;
  readonly ask: Ask;
}
/**
 * Un type de source. Le `type` d'une source reste `string` dans son
 * interface : c'est le nom sous lequel le pilote est rangé qui le précise.
 */
export interface ISourceDriver<Ask, Live extends IConsoleSource> {
  readonly label: string;
  /** L'identité d'une demande ; `null` : toujours une neuve. */
  readonly keyOf: (ask: Ask) => string | null;
  /** Places libres, à titre d'INDICATION (un serveur peut refuser quand même) ; `null` : sans limite connue. */
  readonly room: () => number | null;
  readonly offers:
    ((signal: AbortSignal) => Promise<readonly ISourceOffer<Ask>[]>) | null;
  /**
   * Charge le code du type, à l'ouverture du choix, jamais pendant le geste.
   * L'écran n'offre le choix qu'une fois la promesse tenue : `open` avant
   * elle devrait attendre, et perdrait le geste.
   */
  readonly prepare: () => Promise<void>;
  /**
   * Appelé DANS le geste : synchrone jusqu'à l'appel du navigateur, et la
   * place comptée par `room` est prise avant de rendre la main.
   *
   * Règle sa promesse DÈS que `host.signal` est levé. Le navigateur, lui,
   * n'annule ni `getUserMedia`, ni `getDisplayMedia`, ni `play()` :
   * {@link settleOnAbort} rend ce qui arrive trop tard. Un pilote sourd au
   * signal retient la demande, et la fermeture du registre, sans fin.
   */
  readonly open: (ask: Ask, host: ISourceHost) => Promise<Live>;
}
/** Un pilote quelconque : `never` là où la demande ENTRE, `unknown` là où elle SORT. */
export interface IAnySourceDriver {
  readonly label: string;
  readonly keyOf: (ask: never) => string | null;
  readonly room: () => number | null;
  readonly offers:
    ((signal: AbortSignal) => Promise<readonly ISourceOffer<unknown>[]>) | null;
  readonly prepare: () => Promise<void>;
  readonly open: (ask: never, host: ISourceHost) => Promise<IConsoleSource>;
}
export type SourceDrivers = Readonly<Record<string, IAnySourceDriver>>;
/** Ce que le registre reçoit de la console, une fois. */
export type SourcesHost = Pick<ISourceHost, "context" | "element" | "input">;

type DriverAsk<D> = D extends {
  readonly open: (ask: infer A, host: ISourceHost) => Promise<IConsoleSource>;
}
  ? A
  : never;
type DriverSource<D> = D extends {
  readonly open: (
    ask: never,
    host: ISourceHost,
  ) => Promise<infer L extends IConsoleSource>;
}
  ? L
  : never;

/** Ce qu'on fait d'UN type de source. */
export interface ISourceShelf<Ask, Live extends IConsoleSource> {
  readonly label: string;
  readonly room: () => number | null;
  readonly offers:
    ((signal: AbortSignal) => Promise<readonly ISourceOffer<Ask>[]>) | null;
  readonly prepare: () => Promise<void>;
  /** La source déjà ouverte pour cette demande : `open` la refuserait (`busy`). */
  readonly holder: (ask: Ask) => Live | null;
  readonly open: (ask: Ask, signal?: AbortSignal) => Promise<Live>;
}
export interface ISources<D extends SourceDrivers> {
  /** Une étagère par type : `sources.types.tv.open(…)`. */
  readonly types: {
    readonly [K in keyof D]: ISourceShelf<
      DriverAsk<D[K]>,
      DriverSource<D[K]> & { readonly type: K }
    >;
  };
  /** Les sources ouvertes ; `type` dit laquelle, et le compilateur suit. */
  readonly list: readonly {
    [K in keyof D]: DriverSource<D[K]> & { readonly type: K };
  }[keyof D][];
  /** Les ouvertures en cours : à montrer, et à annuler. */
  readonly opening: readonly {
    /** L'identifiant qu'aura la source. */
    readonly id: string;
    readonly type: keyof D & string;
    readonly cancel: () => void;
  }[];
  /**
   * Dit que `who` (une tranche, un écran) se sert de cette source ; rend de
   * quoi la lâcher. Le registre COMPTE, il ne ferme rien : l'application
   * ferme la source que plus personne ne tient.
   */
  readonly hold: (source: IConsoleSource, who: string) => () => void;
  /** Qui se sert de cette source, dans l'ordre d'arrivée. */
  readonly holders: (source: IConsoleSource) => readonly string[];
  /** Prévenu quand une source s'ouvre, arrive, échoue, se ferme, est prise ou lâchée. */
  readonly onChange: (run: () => void) => () => void;
  readonly close: () => Promise<void>;
}
/** L'entrée d'une tranche : une source, et laquelle de ses pistes (la première par défaut). */
export interface IChannelInput {
  readonly source: IConsoleSource;
  readonly track?: string;
}
/** Une tranche VIDE dit ce qu'elle attend : ses réglages existent avant sa source. */
export interface IEmptyChannelSpec {
  readonly expects: {
    readonly kind: SourceKind;
    readonly layout: ChannelLayout;
  };
  readonly label?: string;
}
```

**Pourquoi cette forme.**

- **Deux lectures d'une source.** La console ne voit que `IConsoleSource` :
  des faits, rien à régler, aucun `switch` sur le type. Qui ouvre une chaîne
  reçoit SON type exact ; dans `list`, tester `type` suffit au compilateur.
- **Aucun registre global** : les types se déduisent des pilotes passés à
  `createSources`.
- **Les réglages sont des propriétés, pas des méthodes** : TypeScript ne
  vérifie le sens des paramètres que sur elles.
- **Le `kind` ne change pas** pendant la vie d'une source : la politique (D3)
  ne bascule jamais sous une tranche à l'antenne.
- **Refus et perte sont deux listes** : « limite atteinte » n'arrive qu'à
  l'ouverture, « appareil parti » qu'ensuite.

**Ce que la relecture a corrigé, lu dans le code.**

- **Un élément retiré du graphe part droit aux haut-parleurs**
  (`AudioEngine`, `release` : « le son repart en direct »). Une source ne
  donne donc jamais son élément : `host.element` rend un nœud, que la source
  débranche elle-même.
- **`replaceInput` ne suffit pas** : il refuse un programme protégé, garde la
  disposition déclarée, et la tranche fige son `kind`. Il était prévu un
  `channel.input` DANS la console (remplacé à l'étape 3 par un module à part) :
  - même `kind` non protégé, même disposition : `replaceInput` (30 ms) ;
  - sinon : une chaîne interne neuve derrière la même tranche, en fondu
    croisé ; réglages, envois, écoutes, N-1, duck et place y sont reportés.
- **Retirer une tranche coupe net** (`removeChannel` débranche sans rampe) :
  la tranche à source se tait donc d'abord (`strip.close()`), test de clic à
  l'appui. `removeChannel` appelé seul coupe toujours net.
- **Le geste** : `prepare()` charge le code à l'ouverture du choix ; `open`
  appelle le navigateur sans rien attendre.

**La tranche et sa source, codé (étape 3, 2026-12-22, `web/sources/strips.ts`).**

- **Un module à part, pas la console.** La console reçoit un nœud d'entrée ;
  chaque source y entre par une porte (un gain). Le cœur ne change pas, un
  programme protégé change de source sans `replaceInput`, et retirer une
  tranche ne claque plus. Le prix : à un autre type ou une autre disposition,
  la tranche de la console est REFAITE, porte fermée — un silence d'environ
  0,2 s au lieu d'un fondu croisé.
- **`ISourceStrip` est la seule poignée** : `strip.channel` change après un
  fait `channel`. L'écran y reprend ses vumètres et repose `afv`. Rentrer un
  jour ce travail dans la console ne changerait pas cette interface.
- **La mémoire des réglages** : ce que la nouvelle tranche refuse dort, et
  revient. Le ducking est une consigne VOULUE, dont on pose ce que les voix
  présentes permettent. Une limite : retirer une consigne qui dort tout
  entière (la console n'en montre aucune) n'est pas vu, elle reviendra.
- **Une source qui bouge pendant un changement** (fermée, piste changée) est
  relue à la fin du changement, jamais au milieu. Si ce qu'elle donne alors
  ne se prend pas, la tranche se vide et le dit.
- **Reste à voir dans un navigateur** : dans un onglet caché, les minuteurs
  sont ralentis, et le silence d'un changement peut s'allonger (non mesuré).

**Le flux de son par adresse, codé (étape 4, 2026-12-22, `web/sources/http.ts`).**

- **`httpStreamDriver`** : une radio, ou toute réponse HTTP sans fin que le
  navigateur lit. La lib ne connaît aucune station : l'application les propose
  (`offers`).
- **Deux façons d'entendre, un seul cycle de vie** (`sound`) : un `<audio>`,
  ou le son décodé par la lib (`httpDecode.ts`, morceau à la demande). Sous
  WebKit, un `<audio>` SANS FIN joue mais ne donne que du silence à
  `createMediaElementSource` : mesuré dans Safari 27.2, AAC et MP3, même
  origine comprise ; un son de durée finie passe. Un relais n'y changerait
  rien. La lib lit donc les octets (`fetch`), en tire les trames
  (`format/audioStream.ts`, isomorphe : AAC en ADTS et MP3), et les donne au
  décodeur de la source « fichier ». `auto` choisit ce chemin sous WebKit,
  l'élément ailleurs. La CSP doit alors nommer l'hôte dans `connect-src`.
  Écoute de trois minutes dans Safari : 179 relevés sur 179 avec du son ;
  AAC-LC, HE-AAC v2 et MP3 y sont entendus. Après un trou, une seconde
  d'avance est refaite avant de repartir (`resumeS`) ; son suspendu plus de
  trois secondes, la connexion est refaite, sur le direct.
- **Une connexion par `<audio>`** : changer d'adresse prépare la neuve à côté,
  muette, puis croise les deux derrière un nœud qui ne change pas. Si elle ne
  répond pas (15 s au plus), l'ancienne n'a pas bougé.
- **Perdu, il se reprend seul** : 1, 2, 5, 10 puis 30 s entre les essais ;
  figé sans le dire, il est perdu après 15 s. Un navigateur peut refuser cette
  reprise hors d'un geste (Safari, non essayé) : `load` de la même adresse,
  dans un geste, reconnecte.
- **Un seul refus, `network`, pour trois causes** : adresse absente, refus
  CORS, format inconnu. `MediaError` (HTML) ne dit pas laquelle.
- **Mesuré dans Chrome** (`clientMediaSourcesChrome.test.ts`), à retenir pour
  le HLS et les fichiers :
  - un `<audio>` dont personne ne tire le son N'AVANCE PAS, même après
    `playing`. Une source ouverte sans tranche prendrait du retard : elle est
    reliée, muette, au contexte ;
  - un fondu programmé à `currentTime` part dans le passé du rendu, qui a
    quelques millisecondes d'avance : un clic, une fois sur six. Tout fondu
    part donc 20 ms plus tard ;
  - `play()` tient sa promesse avant que le son sorte du nœud : on attend
    0,1 s de lecture avant de croiser.
- **Safari** : l'écoute ci-dessus ; les trois mesures de Chrome n'y sont pas refaites.

**Ce que la relecture du CODE a corrigé (2026-12-22).**

- **Zapper change la demande** : `host.rekey` réserve la neuve sans lâcher
  l'ancienne, puis conclut (montrée, ou échec). Sans cela, la chaîne quittée
  restait « prise », la nouvelle s'ouvrait deux fois, et un zap échoué pouvait
  retrouver sa chaîne prise par une autre tranche.
- **Un écran qui lève une erreur** n'arrête plus une ouverture ni une
  fermeture : son erreur sort à part.
- **Le navigateur n'annule ni `getUserMedia`, ni `getDisplayMedia`, ni
  `play()`** : le pilote règle sa promesse dès que `signal` est levé, et
  `settleOnAbort` rend ce qui arrive trop tard.
- **`host.input`** donne le nœud d'un flux ou d'une piste : micro, partage et
  participant passent par le moteur, sans refaire son travail.
- **`transport`** est un fait : l'écran sait qu'un fichier part, s'arrête ou
  finit, sans relever sa position.
- **Une demande déjà en cours répond `busy`** : le registre n'annule pas la
  précédente de lui-même.

**Le `kind` se choisit dans la DEMANDE** des pilotes qui le permettent.
Changer le type d'une source ouverte, c'est la fermer et la rouvrir : la
tranche garde ses réglages, le son s'interrompt.

**Une piste qui disparaît** (`sound` ne la liste plus) : la tranche se tait en
fondu, garde ses réglages et le DIT. Elle ne prend jamais une autre piste
d'elle-même ; la même (`id`) revenue, elle la reprend.

**Banc de conformité** (`tests/sourceDriver.ts`, FAIT), passé par chaque
pilote : signal honoré, place prise dans le geste, `close` idempotent et
annoncé, nœud stable, 200 cycles sans reste. Il reste avec les tests :
`web/testing` est isomorphe, une source tient des nœuds audio.

**Étape 2 FAITE (2026-12-22) : les signaux de réglage.**

- Trois pilotes, un type chacun : `barsDriver` (image et son), `plugeDriver`
  (image, aucun son), `noiseDriver` (son, aucune image).
- Deux briques pour tous les pilotes : `sourceLife` (phase, écouteurs,
  fermeture annoncée une fois) et `lazyDriver` (code chargé par `prepare`).
- Changer de signal à disposition égale garde le NŒUD (fondu de 30 ms) ; une
  autre disposition donne un nœud neuf et le fait `sound`.
- L'image pour un écran se fait au premier abonné et se rend au dernier.
- La mire est `broadcast` ; un bruit est `music`, il se place vers une
  enceinte à la fois.
- L'amorce attend : elle dépend du temps de régie, pas seulement du contexte.
- **Branchés sur la console (2026-12-30)** : les trois types s'ouvrent par le
  registre, une tranche chacun, autant qu'on veut ; un bruit arrive coupé ;
  le son d'une mire suit le mode d'écoute, sauf choisi. L'amorce reste ouverte
  à part.

**À qui est la source** : à qui l'a ouverte. La console ne ferme jamais une
source ; débrancher une tranche la fait taire. Chaque tranche et chaque
écran se déclarent par `sources.hold(source, qui)` : le registre compte, et
l'application ferme la source quand `holders` est vide. Un fichier à plusieurs
pistes tient plusieurs tranches, par `IChannelInput.track`. Sur la console
(2026-12-30), plusieurs fichiers s'ouvrent à la fois par le registre : chacun
son transport, son cadre de tranches, et ses gestes armés SOUS SON NOM — le
mélangeur les range par nom, un nom partagé ferait qu'un fichier remplace ou
désarme la sortie calée de l'autre.

**La performance, comme critère d'acceptation.**

- **Rien par image ni par échantillon** : une source ne prévient qu'au
  changement (`onChange`). La position d'un fichier se LIT, elle ne se pousse
  pas.
- **Coût nul au repos** : choisir n'ouvre rien. La liste est faite d'images
  fixes ; une page Sources cachée ne dessine ni ne mesure rien.
- **Une image décodée une fois** : tranche, page Sources, master et écrans
  montrent la même `ScreenImage`.
- **Un pilote se charge à son premier usage** (`import()`) : une console sans
  fichier ne paie pas le lecteur de fichiers.
- **La dernière demande gagne** : `signal` arrête l'ouverture précédente, qui
  rend sa place et son appareil.
- **Mesuré avant et après**, banc `consoleTake` : processeur et carte
  graphique avec 1 puis 8 sources ; aucune tâche longue à l'échange.

#### D26 — les appareils et le fichier, codés [2026-12-22 ; relus deux fois par Fable, essayés dans Chrome avec de faux appareils ; micro et caméra simulés jugés dans Safari le même jour ; Firefox non essayé]

- **L'état se LIT sur les pistes**, il ne se déduit pas des événements : une
  fin de piste pendant un réglage serait perdue (première écriture : une
  caméra débranchée restait « prête »). `ended`, `mute` et `unmute` ne font
  que faire relire.
- **Un réglage à la fois** par source. Sous WebKit, deux `getUserMedia`
  ensemble se coupent l'un l'autre ; le dernier demandé gagne.
- **Changer d'appareil ne change pas le nœud** : le neuf s'ouvre, puis les
  deux se croisent. Jugé sur un sinus continu : ni creux ni clic.
- **Débranché** : `lost` (`gone`). La source écoute `devicechange` tant qu'il
  lui manque un appareil, jamais au repos, et le rouvre à son retour. Un
  regard immédiat rattrape un branchement annoncé AVANT la fin de la piste,
  au plus une fois par 10 s : un appareil qui meurt sitôt rouvert se
  rouvrirait sans fin (114 fois en 0,4 s à la relecture).
- **Une caméra est UNE source, image et son** : le micro du même appareil
  (`groupId`), un autre, ou aucun. Micro refusé : l'image reste, et
  `soundRefusal` le dit.
- **WebKit ne tient qu'une capture par type** : `room` vaut 1, puis 0, et la
  seconde est refusée (`limit`) au lieu de couper la première.
- **Le partage** demande une surface NUE (Safari ne répond pas à une demande
  chargée), puis borne la taille sur la piste ; le son, seulement où le
  navigateur sait le couper dans l'onglet (`suppressLocalAudioPlayback`).
  Arrêté par la personne, il est fermé : lui seul peut en rouvrir un.
- **Le fichier** est la source de conteneur (D15) derrière le contrat commun ;
  `content` garde ce que le conteneur en dit. Une panne de lecture des octets
  est `network`, une panne du conteneur ou du décodeur `format`.

#### D26 — chaque source suit sa norme ; un fournisseur ne fait qu'ajouter [demandé par l'auteur le 2026-12-22]

L'exigence : une source HLS générique, dont la source d'un boîtier hérite avec ses
particularités. Trois étages :

1. **`IConsoleSource`** : ce que la console lit de toute source.
2. **Une source par NORME, dans la lib** : elle n'expose que ce que la norme
   définit, avec ses mots.
3. **Un fournisseur, dans l'application** : il étend la source de sa norme.

| Source de la lib  | Norme                                                                    | Ce qu'elle expose                           |
| ----------------- | ------------------------------------------------------------------------ | ------------------------------------------- |
| HLS               | RFC 8216 (en vigueur) ; codecs RFC 6381 ; langues RFC 5646               | type de liste, variantes, rendus            |
| fichier           | ISO/IEC 14496-12 (référence, texte non lu) ; W3C WebCodecs ; D15         | pistes, durée, lecture                      |
| micro, caméra     | W3C Media Capture and Streams                                            | appareil, contraintes, réglages obtenus     |
| partage d'écran   | W3C Screen Capture                                                       | surface partagée, son ou non                |
| flux HTTP (radio) | RFC 9110 ; HTML et Fetch (CORS), non relus ici ; aucune RFC pour Icecast | adresse, état                               |
| générée           | celles de D19 (SMPTE RP 219-1, UER…)                                     | signal, niveau                              |
| à venir : WebRTC  | W3C WebRTC 1.0 ; DASH : ISO/IEC 23009-1                                  | un pilote de plus, la console ne change pas |

Le boîtier TV émet du RTSP, qu'aucun navigateur ne lit ; le serveur de
l'application le ré-emballe en HLS. Vu de la console, une chaîne EST du HLS.

```ts
/** Une variante (RFC 8216 §4.3.4.2, `EXT-X-STREAM-INF`). `null` : l'attribut, facultatif, est absent. */
export interface IHlsVariant {
  /** `BANDWIDTH`, bit/s, le seul obligatoire. */
  readonly bandwidth: number;
  readonly averageBandwidth: number | null;
  /** `CODECS` (RFC 6381). */
  readonly codecs: string | null;
  readonly resolution: {
    readonly width: number;
    readonly height: number;
  } | null;
  readonly frameRate: number | null;
  /** `AUDIO` : le groupe de rendus son de cette variante. */
  readonly audio: string | null;
}
/** Un rendu son (RFC 8216 §4.3.4.1, `EXT-X-MEDIA`, `TYPE=AUDIO`). */
export interface IHlsAudioRendition {
  readonly groupId: string;
  /** Unique dans SON groupe seulement (§4.3.4.1.1). */
  readonly name: string;
  /** `LANGUAGE` (RFC 5646). */
  readonly language: string | null;
  /** `DEFAULT` et `AUTOSELECT` : absents, ils valent NO. */
  readonly isDefault: boolean;
  readonly autoselect: boolean;
  /** `public.accessibility.describes-video` dit l'audiodescription. */
  readonly characteristics: readonly string[];
  /** Le premier paramètre de `CHANNELS`. */
  readonly channels: number | null;
}
export interface IHlsAsk {
  readonly url: string;
  readonly label: string;
}
export interface IHlsSettings {
  /** La variante demandée, elle-même (un rang ne survit pas à un rechargement), ou le choix du lecteur. */
  readonly variant: IHlsVariant | "auto";
  /** Le rendu son ; `null` : `DEFAULT`, sinon `AUTOSELECT` dans la langue de la personne, sinon le premier. */
  readonly audio: Pick<IHlsAudioRendition, "groupId" | "name"> | null;
}
/** Une source HLS : ce que dit la norme, et rien d'un fournisseur. */
export interface IHlsSource<Settings extends IHlsSettings = IHlsSettings>
  extends IConsoleSource, ITunable<Settings> {
  /** `EXT-X-PLAYLIST-TYPE` (§4.3.3.5) ; `null` : absent. */
  readonly playlistType: "EVENT" | "VOD" | null;
  /** `EXT-X-ENDLIST` (§4.3.3.4) : plus rien ne s'ajoutera ; faux pendant un direct. */
  readonly endList: boolean;
  /** Vide si l'adresse est celle d'une liste média seule. */
  readonly variants: readonly IHlsVariant[];
  readonly audioRenditions: readonly IHlsAudioRendition[];
}

/** Dans l'APPLICATION : une chaîne du boîtier TV EST une source HLS, avec ce qui lui est propre. */
export type TvQuality = "hd" | "sd" | "ld";
export interface ITvAsk {
  readonly service: number;
  readonly quality: TvQuality;
}
export interface ITvSource extends IHlsSource, IReloadable<ITvAsk> {
  readonly channel: {
    readonly service: number;
    readonly number: number;
    readonly name: string;
  };
  readonly quality: TvQuality;
  readonly qualities: readonly TvQuality[];
}
```

- **RTSP est une source à part, côté SERVEUR.** RTSP (RFC 2326 ; remplacée
  par RFC 7826) commande un flux RTP sur des connexions TCP et UDP brutes, et
  aucune page web n'ouvre ces connexions. Deux objets, donc :
  - **la source RTSP du serveur** : adresse, transport, pistes, places. Elle
    sert le boîtier TV, et demain toute caméra IP ;
  - **la source de la console**, nommée d'après ce que le serveur LIVRE :
    HLS aujourd'hui.
  - Le serveur ré-emballe ; quand le navigateur lit déjà le codec, il ne
    réencode pas. Le prix du HLS est le retard, pas la qualité.
  - **Piste pour plus tard, non mesurée** : livrer les paquets presque tels
    quels par WebSocket ou WebTransport et les décoder par WebCodecs, ou
    passer par WebRTC. Moins de retard, mais la gigue, les pertes et
    l'entrelacé reviennent à notre charge. Ce serait un pilote de plus, sans
    changer la console.
- **Héritage des TYPES, composition du CODE** : le module HLS livre une
  fabrique dont la poignée sait RECHARGER une autre liste sans changer
  d'élément ni de nœud (à typer à l'étape 6) ; la TV la compose et ajoute ses
  champs SUR l'objet rendu. Jamais par étalement (`{ ...hls }`) : il fige les
  accesseurs, et une perte du flux ne se verrait plus. Pas de classe dérivée : une correction du HLS
  profite à la TV sans qu'elle dépende de ses entrailles.
- **La qualité HD / SD / LD n'est PAS une variante HLS** : le boîtier donne un
  flux par qualité, donc une liste par qualité. Changer de qualité ou de
  chaîne est un `load()` ; la tranche ne bouge pas.
- **La limite de deux chaînes** appartient au pilote TV, pas au HLS.
- **À étendre dans le lecteur** : il ne garde d'une variante que la hauteur et
  le débit, et d'un rendu que la langue, le nom et les attributs `X-`.
- Compilé : une source TV est acceptée partout où l'on attend du HLS ;
  l'inverse, et `quality` sur une source HLS nue, sont refusés.

**Validé par l'auteur le 2026-12-22** : la forme (maquette, à corriger à
l'usage) ; les réglages gardés au changement de source, fader fermé pour un
micro ou une caméra ; la confirmation à l'antenne.

#### D26 — le HLS, la chaîne du boîtier et la console, codés [2026-12-22 ; relus par Fable ; essayés dans Chrome, et dans Safari 27.2 pour la chaîne]

- **Le HLS** compose le lecteur (`createPlayer`) et n'en montre que les mots
  de la norme. La liste maîtresse est lue par `model/hlsPlaylist.ts`,
  isomorphe ; les nombres sont stricts (RFC 8216 §4.2).
- **Deux chemins pour le son** : l'élément (Chrome) ou le décodage par la lib
  (WebKit, D15). La console ne voit pas la différence.
- **Onglet caché** : Chrome met en pause un élément muet et ne décode plus
  d'image. La source n'est jamais dite prête sans jouer, ne recharge pas pour
  rien, et repart au retour.
- **La chaîne du boîtier** (application) étend la source HLS sur l'objet même.
  Boîtier plein : le refus est `limit`, avec les mots du serveur, à
  l'ouverture. Un changement de chaîne garde sa place : refusé, il dit
  `network`.
- **La console** : `SourceBoard` relie registre, tranches et mélangeur, sans
  connaître aucun type ; les fiches (`ISourceMenu`) portent les types. Une
  source du même type se recharge sur place, une autre s'ouvre avant que
  l'ancienne parte. Débrancher puis choisir aussitôt : la nouvelle gagne.
- **Un worklet qui rend toujours `true` tourne sans fin, même débranché.** La
  détection de voix et la mesure d'intensité gardaient ainsi le fil audio
  occupé après chaque micro retiré. Un ordre `stop` les arrête.
- **Un partage choisi mais jamais démarré** (`AbortError`) est `failed`, et
  donne ses deux causes : la demande d'autorisation du système restée sans
  réponse, ou une machine trop chargée. Mesuré sans la lib, sur des écrans
  entiers (`screenShareLoad.mjs`, Mac Intel, deux écrans) : le délai suit la
  vitesse que le système laisse au processeur (2 s à 100 %, 6 à 10 s vers
  35 %, refus au bout de 11 s vers 20 %), pas la taille demandée. Demander
  moins grand dès l'ouverture n'y change rien.
- **Coût** (Mac Intel i9-8950HK, Chrome 159) : ouvrir 5 µs, changer 0,2 ms de
  fil principal, seize tranches × 1,12 au rendu, 8 flux HLS 720p 8 % du fil
  principal, 17 % quand la lib décode le son.
- **Un flux HTTP muet dans Safari** : corrigé, voir l'étape 4 (`sound`).

**Budget** de `@nodefony/media/web/sources` : 5 Ko, décidé par l'auteur le
2026-12-22 (mesuré : 4,64 Ko).

### D27 — L'image d'un direct décodée par la lib, en option [demandé par l'auteur ; codé, relu deux fois par Fable et mesuré le 2026-12-30 ; à essayer à l'usage, l'élément reste le défaut]

**Le besoin.** Une régie recouverte par une autre fenêtre, ou dans un onglet
caché, doit garder son antenne. Chrome a `captureStream` (`fromVideo` le lit
page cachée) ; Firefox n'a rien : l'image d'une `<video>` y tombe à 0,2 par
seconde.

**La décision.** `image: "decode"` d'un flux HLS (`IHlsOptions`) : les octets
fMP4 qu'hls.js ajoute à son `SourceBuffer` sont recopiés (`hlsVideoFeed`),
relus (`Mp4Demuxer`), décodés par WebCodecs (`videoLane`, la voie des
fichiers) et datés sur l'horloge de l'élément, qui garde le son et l'heure.
Rien n'est téléchargé deux fois. Le code est un morceau à la demande
(`web/container/liveVideo`) : qui ne le demande pas ne le paie pas.

**Ce qui le tient :**

- _Jamais pire que l'élément._ L'image de l'élément est montrée tant que rien
  de décodé n'est montrable : ouverture, reprise, refus, décodeur trop lent. Au-delà
  de 5 erreurs par minute, elle reste, jusqu'à la lecture suivante.
- _Surveillée par le secours_ (`kind: "video"`) : un direct a toujours une
  image neuve, au contraire d'un fichier en pause (`"container"`).
- _Dans l'ordre de décodage._ `LiveMp4Demuxer` range par instant d'affichage,
  ce qui convient au son ; avec des images B, un décodeur vidéo refuserait.
- _Personne ne regarde : pas de décodeur._ La file garde la dernière image clé
  due, de quoi reprendre.
- _Page cachée, le réveil vient d'un Worker_ (`web/container/wake`) : Chrome
  ramène les minuteurs d'une page à un par seconde, une image par seconde se
  perdait. Vaut aussi pour l'image d'un FICHIER, qui passe par la même voie.

**Mesuré** (2026-12-30, Mac Intel, TV HD 1440 × 1080 et 1920 × 1080 entrelacée
MBAFF à 25 images/s, `tests/tvImage.mjs`) :

| Images par seconde, page cachée | `<video>` | décodée par la lib |
| ------------------------------- | --------- | ------------------ |
| Firefox                         | 0,2       | 25,0               |
| Firefox, à travers le mélangeur | 0,2       | 20,5               |
| Chrome 159                      | 25,0      | 25,0               |

Dates à la milliseconde de l'élément dans Chrome, ± 10 ms dans Firefox. À
travers le mélangeur, Firefox plafonne à ~20 images/s dans les DEUX modes, page
visible comprise : la relecture du canvas (22 ms par image), pas le décodage.
[Précisé le 2026-12-30, banc `upload` : la relecture (26 à 28 ms) tient dans une image ; ce qui
faisait tomber la cadence était l'envoi au GPU d'une image à pixels non carrés (1440 × 1080
affichée en 1920 : 25 ms dans Firefox 162), corrigé dans `gl.ts` — sur des vidéos de synthèse,
15,7 → 24,8 images/s avec deux images à l'antenne. La ligne du tableau n'a pas été remesurée
sur une chaîne.]
Coût : l'élément décode aussi — une dizaine de points de processeur (% d'un
cœur) en plus page visible dans Chrome, et l'image encodée d'avance gardée une fois de plus.
Une chaîne en trames séparées (PAFF) à 50 images/s passe dans Firefox ; Chrome
ne la décode pas, ni par la `<video>`, ni par WebCodecs.

**Limites connues :**

- Une reprise EN COURS de flux part d'une image clé que le serveur n'a pas
  réparée ; sur du 1080i à GOP ouvert, Chrome en refuse une partie (6 refus pour
  15 reprises forcées, puis 6 pour 8). L'image de l'élément couvre jusqu'à la clé suivante.
  Remède possible : `planEntry` dans la page, à chaque reprise.
- Pas de désentrelacement, comme par la `<video>` : c'est l'étape suivante du
  chemin, la même pour les deux.
- Safari non essayé.

### D28 — Le lecteur embarqué d'un site comme source : le pilote `embed`, ses fournisseurs, la scène [demandé par l'auteur le 2026-12-31 ; veille `veille-sources-embarquees-2026-12-31.md` ; codé et mesuré le même jour dans `web/sources/embed`, YouTube seul ; à essayer à l'usage]

**Le besoin.** Mettre une vidéo ou un direct d'un site (YouTube d'abord) dans
une tranche : son image et son son, ensemble, mélangeables comme une autre
source. Sans rien extraire du site, sans rien contourner : ni flux téléchargé,
ni publicité retirée, ni blocage d'intégration forcé.

**La décision : une scène.** Le lecteur OFFICIEL du site vit seul dans une
page de l'application, de la même origine que la console, ouverte dans une
fenêtre à part : la scène. Cette page capture son propre onglet (W3C Screen
Capture, `getDisplayMedia` avec `preferCurrentTab`) : l'image est celle du
lecteur, le son celui de cet onglet seul. La console lit ce flux par la
fenêtre de la scène (même origine : les objets se partagent). Ce qui passe
est ce que le lecteur montre, publicité comprise.

Écartés, mesures dans la veille : capturer l'onglet de la console avec le
lecteur dedans (le son de la console revient dans la capture, même avec
`restrictOwnAudio`) ; deux lecteurs dans une scène (instable) ; recadrer
(`cropTo`, `restrictTo`) — inutile, le lecteur remplit la scène.

**Trois parts, dans `web/sources/embed` :**

- _Le pilote_ (`embedDriver`, `ISourceDriver`) ne connaît aucun site. Il
  reconnaît l'adresse par ses fournisseurs, ouvre la scène DANS le geste,
  attend son flux, en fait une source (`IEmbedSource`), et rend tout à la
  fermeture. Une scène et une demande du navigateur par source.
- _Un fournisseur par site_ : sa fiche (`IEmbedProviderEntry` : nom,
  conditions d'usage, lues sans charger son code) et son code
  (`IEmbedProvider` : `parse` une adresse, `mount` son lecteur, ses
  origines de cadre, sa taille minimale), chargé à la demande. `youtubeEmbed`
  est le premier. En ajouter un ne touche ni au pilote ni à la console.
- _La scène_ (`mountEmbedStage`) : monte le lecteur, dit quoi faire DESSOUS
  (jamais dessus), demande la capture dans le clic de « Démarrer » — qui est
  aussi le geste qu'exige une lecture avec son —, puis laisse le lecteur seul,
  plein cadre. Elle se ferme avec la console.

**Le contrat de fournisseur, confronté aux lecteurs officiels** (documents lus
le 2026-12-31 ; seul YouTube est codé) :

| Site        | Montage                                                                          | Prêt                       | Lecture, pause              | Position : lire / aller                        | Direct              | Erreurs                                                                | Document                                                                  |
| ----------- | -------------------------------------------------------------------------------- | -------------------------- | --------------------------- | ---------------------------------------------- | ------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| YouTube     | cadre `youtube.com/embed/ID` + `YT.Player` ; 200 × 200 au moins                  | `onReady`                  | `playVideo`, `pauseVideo`   | `getCurrentTime` / `seekTo`                    | rien ne le dit      | `onError` : 2, 5, 100, 101, 150, 153                                   | <https://developers.google.com/youtube/iframe_api_reference>              |
| Vimeo       | cadre `player.vimeo.com/video/ID` + `Vimeo.Player`                               | `ready()` (promesse)       | `play`, `pause` (promesses) | `getCurrentTime` (promesse) / `setCurrentTime` | non lu              | `error` : des NOMS (`PrivacyError`, `PasswordError`, `NotFoundError`…) | <https://github.com/vimeo/player.js>                                      |
| Dailymotion | `createPlayer` dans un élément ; demande un identifiant de lecteur (un compte)   | `PLAYER_CRITICALPATHREADY` | `play`, `pause`             | état (`videoTime`, par promesse) / `seek`      | non lu              | `PLAYER_ERROR`, code dans l'état (`playerError`)                       | <https://developers.dailymotion.com/reference/web-sdk-player-methods.md>  |
| Twitch      | cadre `player.twitch.tv` + `Twitch.Player` ; `parent` exigé ; 400 × 300 au moins | `READY`                    | `play`, `pause`             | `getCurrentTime` / `seek` : PAS dans un direct | `ONLINE`, `OFFLINE` | aucun code ; `PLAYBACK_BLOCKED`                                        | <https://dev.twitch.tv/docs/embed/video-and-clips/>                       |
| Facebook    | `div.fb-video` + SDK (`FB.init`, une clé d'application)                          | `xfbml.ready`              | `play`, `pause`             | `getCurrentPosition` / `seek`                  | non dit             | `error`, sans code                                                     | <https://developers.facebook.com/docs/plugins/embedded-video-player/api/> |
| X           | `twttr.widgets.createTweet` : un post ENTIER, pas un lecteur                     | —                          | **aucun pilotage**          | —                                              | —                   | —                                                                      | <https://docs.x.com/x-for-websites/embedded-posts/overview>               |

Dailymotion est le seul à annoncer la publicité (`AD_START`, `AD_END`).

Ce que la confrontation a fixé dans le contrat — rien de ce qui manque
quelque part n'est supposé par le pilote :

- **Chaque ordre est une capacité** : `play`, `pause`, `seek`, `load` valent
  `null` quand le lecteur ne sait pas (X : tout ; Twitch en direct : `seek`).
  La personne se sert alors des commandes du lecteur, dans la scène. Une
  capacité se RELIT à chaque usage : elle change avec le média.
- **Chaque fait d'état peut manquer** : `positionS`, `durationS`, `live`,
  `title`, `ad` valent `null` quand le lecteur ne le dit pas.
- **`status()` répond tout de suite** : un lecteur qui ne parle que par
  promesse ou par événement (Vimeo, Dailymotion) garde son dernier état.
- **Une erreur garde le code du site, tel quel** (un nombre, un nom, ou rien),
  et le fournisseur la range : `origin` (intégration refusée), `gone`,
  `format`, `network`.
- **L'identifiant d'un média est opaque** : un code, « chaîne ou vidéo », une
  adresse entière — l'affaire du fournisseur.
- **Le lecteur se monte dans une boîte** qu'il remplit : un cadre ou un
  élément, selon le site. La taille minimale est déclarée.
- **Un site à réglage** (identifiant de lecteur, clé d'application, domaine
  parent) est une fonction qui rend sa fiche.
- **Les origines de cadre sont déclarées** : la page de scène n'en autorise
  aucune autre (`frame-src`, CSP Level 3 §6.1.5).

Preuve : un second fournisseur d'essai, sans position, sans changement de
média et sans condition d'usage (`tests/clientMediaEmbedExample.ts`), passe
par le même pilote et la même scène sans qu'une ligne en soit changée.

**Les conditions d'usage sont DÉCLARÉES par la source** (`ISourceRestrictions`,
lues par `restrictionsOf(source)`) : `noRecording`, `noRebroadcast`,
`noProcessing`, à qui elles sont, où est le texte. La lib les porte et les
expose ; elle ne décide de rien, sauf d'une chose : `noProcessing` fait
naître la source en `broadcast` (niveau seul, D3), quoi qu'on demande.
L'application refuse d'enregistrer et de diffuser en UN point. Pas de valeur
par défaut : chaque fiche écrit les siennes.

| Site        | Garder une copie                                                    | Renvoyer vers un public              | Transformer, couvrir                                                 | Texte                                                            |
| ----------- | ------------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------------------------- | ---------------------------------------------------------------- |
| YouTube     | interdit sans accord écrit (III.E.1.a)                              | interdit (III.G.1.a)                 | interdit de séparer ou modifier son et image (III.I.7) ; rien devant | <https://developers.google.com/youtube/terms/developer-policies> |
| Vimeo       | interdit sans permission (§ 5.4 : « download, reproduce… archive ») | interdit (§ 5.4 : « redistribute »)  | interdit d'altérer un contenu (§ 5.4)                                | <https://vimeo.com/terms>                                        |
| Dailymotion | lecture en continu seule (§ 6.9)                                    | interdit dans un lieu public (§ 6.9) | interdit de modifier ou bloquer le lecteur (§ 6.6)                   | <https://legal.dailymotion.com/en/terms-of-use/>                 |
| Twitch      | **non lu** (l'accord développeur n'a pas pu être lu à la source)    | **non lu**                           | **non lu**                                                           | <https://legal.twitch.com/legal/developer-agreement/>            |
| Facebook    | rien de propre à une vidéo dans les conditions de la plateforme     | idem                                 | idem                                                                 | <https://developers.facebook.com/terms/>                         |
| X           | copie « raisonnable », à effacer si le post l'est (§ II.A, IV.B)    | interdit de redistribuer (§ III.A)   | modifier pour la mise en forme seulement (§ II.A)                    | <https://docs.x.com/developer-terms/agreement>                   |

Sans avis juridique. Un fournisseur dont le texte n'a pas été lu déclare tout
interdit.

**Les refus de l'ouverture** (`SourceError.reason`, et `detail` pour qui veut
plus fin) : adresse inconnue (`missing`, `address`) ; navigateur sans son
d'onglet (`unsupported`, `browser`) ; fenêtre bloquée (`denied`, `blocked`) ;
partage refusé (`denied`, `declined`) ; autre chose que l'onglet de la scène
choisi (`denied`, `surface`) ; scène fermée avant la fin (`aborted`,
`closed`) ; page de scène muette (`failed`, `silent`). Ouverte, une erreur
du lecteur la met en `lost` ; le partage arrêté ou la scène fermée la FERMENT
— seule la personne peut la rouvrir.

**Mesuré** (2026-12-31, Chrome 159, macOS ; `tests/clientMediaSourceEmbedChrome.test.ts`,
lecteur d'essai d'une autre origine) : image 30 par seconde ; son stéréo, sans
traitement (`echoCancellation`, `noiseSuppression`, `autoGainControl` à
faux, deux canaux) ; un son à −60 dBFS à gauche seule lu à −60,0 à gauche et
absent à droite ; dix ouvertures et fermetures sans fenêtre ni piste restée.
Avec YouTube, par la page de scène servie sous la politique de sécurité de
l'application : lecture, 30,5 images/s, son stéréo, pause, position,
changement de vidéo sans nouvelle demande, aucune violation de politique.
Mesures du chemin (latence, tenue sur dix minutes) : dans la veille.

**Limites connues :**

- **Chrome et Edge sur ordinateur seulement** : ailleurs, aucun son d'onglet
  (`embedSupported()` le dit avant d'offrir).
- **Trois gestes par source**, et la fenêtre de la scène reste ouverte. Le
  navigateur montre son bandeau de partage.
- **La demande du navigateur n'a pas été lue telle qu'une personne la voit** :
  le banc y répond par un drapeau de Chrome.
- **Le titre** n'est pas donné par l'API de YouTube : la source porte le nom
  du site et l'identifiant.
- **Le direct** : non essayé. **Une publicité** passe à l'image et au son.
- **Le son suit l'appareil de sortie du système** (cadence, taille des blocs) ;
  un changement d'appareil pendant la capture n'a pas été essayé.

### D29 — Les services du module : le direct et les enregistrements [accordé par l'auteur le 2026-12-30 ; codé, éprouvé dans une application réelle]

Demandé par l'auteur le 2026-12-30 : une application ne doit pas réécrire autour
de `createHlsLiveRelay` ce que toutes réécriraient. Le module livre donc de vrais
services (injection, configuration, journal, arrêt propre), dans `nodefony/`,
écrits et testés ICI, dans la lib, et qui partent avec elle. Le core fournit
seulement le module d'accueil (déclaration, configuration, construction). Ils
APPELLENT `server/`, qui reste sans framework : il se teste sans démarrer de
serveur, et une application peut s'en servir seule.

Relevé dans le service TV de l'application d'origine (1 400 lignes) :

| À qui                    | Quoi                                                                                                                                                                                                                                                                                                                              |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **le service du module** | un direct par clé, partagé entre spectateurs ; présence d'un spectateur prouvée par ses requêtes ; délai de grâce avant l'arrêt ; nombre de directs à la fois ; encodeur relancé s'il sort ou se tait, abandon après N échecs avec une raison ; arrêt de tout quand l'application s'arrête ; `createHlsLiveRelay` et son `forget` |
| **l'application**        | ce qui produit les fichiers (la commande de l'encodeur et ses arguments), les droits, le nom des chaînes, tout réglage d'une machine (cœurs, priorité)                                                                                                                                                                            |

Deux services, **accordés par l'auteur le 2026-12-30**, écrits et testés dans la
lib, qui en fixe le contrat (`nodefony/IMediaLive.ts`, `IMediaRecordings.ts`).

**Le direct** — `MediaLiveService` (conteneur : `mediaLive`), sur
`createHlsLiveRelay`. Un groupe par sorte de directs ; l'application en fournit
le producteur :

```ts
live.register("tv", {
  open: (id) => producerOf(id), // null : inconnu, 404
  oneLivePerViewer: true, // changer de direct ferme celui qu'on quitte
});
// Dans le contrôleur, APRÈS le contrôle des droits :
await live.respond("tv", id, file, { viewer, paff, entry, at }, range);

interface IMediaLiveProducer {
  /** Écrit à partir de `run.startNumber`, dit sa fin par `run.end(…)`. */
  start(run: IMediaLiveRun): Promise<IMediaLiveProcess> | IMediaLiveProcess;
}
interface IMediaLiveProcess {
  readonly source: ILiveSource;
  stop(): Promise<number | void> | number | void; // une fois par lancement, sorti ou non
  clear?(): Promise<void> | void; // efface ; d'ici là, ses segments restent servis
  watch?(): Promise<void> | void; // sa propre surveillance, à la place des listes
}
```

Ajouté en y rebranchant le service TV de l'application d'origine — chaque point
sert à toute application :

- `open(group, id, { viewer, format, readySegments, onProgress })` : ouvrir et
  attendre sans passer par le manifeste du relais, pour l'application qui
  compose le sien ou qui raconte l'ouverture ; chaque lecteur dit combien de
  segments il exige ;
- `IMediaLiveProducer.format(name, run)` : un second format nourri par la même
  réception, avec ses lecteurs, ses échecs et sa numérotation ; `"main"` quand
  la sortie principale l'écrit déjà. Au relais, il se demande par le dernier
  argument de `respond`, à porter par le chemin de la route ;
- `run.step(name)` (une étape franchie), `run.failures`, et `end({ delayMs })` ;
- `onEvent` : l'application écrit le journal avec ses mots, celui du service se
  tait pour ce direct ;
- `within` : un groupe compte aussi dans la limite d'un autre (« deux en tout,
  dont un ré-encodé ») ;
- un segment demandé sans `viewer` ne prouve plus de présence : il retenait le
  direct que son spectateur venait de quitter.

Une fin est un échec (relancé, puis abandonné), une relance voulue
(`restart`, sans échec compté) ou un refus définitif (`refused`). `reason` va au
spectateur, `detail` au journal seulement. Le silence se lit dans les listes, sans
rien demander au producteur, et jamais plus tôt que 1,5 fois la durée cible
(RFC 8216 §6.2.1).

**Les enregistrements** — `MediaRecordingsService` (conteneur :
`mediaRecordings`), sur `createHlsAssistant`, plusieurs bibliothèques nommées :

```ts
recordings.register("pvr", { open, reencode }); // options de createHlsAssistant
await recordings.respond("pvr", id, file, query, range);
recordings.forget("pvr", id); // fichier effacé ou modifié
```

L'application garde : où sont les fichiers (`open`), leur éventuelle version
ré-encodée (`reencode`), et les droits, contrôlés dans son contrôleur avant
`respond`.

**Ce que le module fournit** :

- `@services([MediaLiveService, MediaRecordingsService])`, et leurs deux noms
  réexportés un par un par l'entrée `"."` (rien par `nodefony/client`) ;
- deux clés de sa configuration, `live` et `recordings`, posées avec les schémas
  de `nodefony/config.ts` (`mediaLiveConfigSchema`,
  `mediaRecordingsConfigSchema`, source unique des défauts) :
  `live: mediaLiveConfigSchema.prefault({})` ;
- `nodefony` et `zod`, déjà ses dépendances. Aucun programme externe lancé, aucun
  dossier écrit, aucune route, aucun droit : tout cela est à l'application.

Il importe `@nodefony/media/server` et `@nodefony/media/format` par leur nom
public : une seule copie du code isomorphe par processus.

Gardes : `clientMediaIsomorphic` (zone `media/nodefony`, la seule à tirer
`nodefony` et `zod` ; exports nommés ; options serveur du module). Pas de budget
de taille : ce code ne va jamais dans une page. Tests : `clientMediaLiveService`,
`clientMediaRecordingsService`.

Preuve : le service TV de l'application d'origine est réécrit sur celui du
module (2026-12-30), 15 changements de direct sur 15, image en 1,3 s (médiane). Il garde ce qui n'est qu'à lui : la réception et les
commandes de l'encodeur, ce qu'il apprend des flux (langues, forme des points,
trames séparées), sa surveillance fichier par fichier, et les mots du journal.

## Capture minimale de la voix (exigée par #624 pour la transcription, Epic #621) [conçu, non instruit ici]

L'application d'origine n'a pas de micro en production. Cette section fixe l'emplacement et
la forme ; les valeurs restent à mesurer.

- **Fichier** : `web/capture/VoiceCapture.ts`.
- **Fonction** :

  ```ts
  captureVoice(options?: IVoiceCaptureOptions): Promise<IVoiceCapture>
  ```

  `IVoiceCapture` expose :
  - `source`, un `IStreamSource` de `kind: "voice"`, branchable dans le moteur ;
  - `frames()`, un itérateur de trames Opus prêtes pour la socket ;
  - `stop()`.

- **Contraintes `getUserMedia`** : `echoCancellation`, `noiseSuppression` et
  `autoGainControl` à `true` par défaut pour la voix. Le repli `music` les met
  à `false`.
- **Encodage** : Opus (RFC 6716) par WebCodecs `AudioEncoder`, avec repli sur
  `MediaRecorder` (`audio/webm;codecs=opus`) quand `AudioEncoder` est absent
  (Safari ancien).
- **Trames** : des `Uint8Array` dans la charge d'un canal, par le codec CBOR
  négocié de la socket. Jamais de base64.
- La capture est une **source** du moteur, pas un second chemin : le moteur de
  #459 la reprend telle quelle.

## Pièges à inscrire au §12 de l'epic

| Piège                                                 | Effet                                                               | Statut                                    |
| ----------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------- |
| `createMediaElementSource` une seule fois par élément | `InvalidStateError` au second appel                                 | mesuré                                    |
| HLS natif WebKit dans Web Audio                       | silence sans erreur                                                 | mesuré, source refusée                    |
| Contexte suspendu                                     | **image vidéo figée**, `paused === false`                           | mesuré                                    |
| `resume()` sans geste                                 | promesse en attente, jamais rejetée                                 | mesuré, `resumeTimeoutMs`                 |
| Source sans CORS dans Web Audio                       | silence sans erreur                                                 | mesuré, `not-cors`                        |
| CSP `media-src` sans l'hôte du flux                   | radio muette                                                        | mesuré                                    |
| Remuxage fMP4 (ffmpeg)                                | son en retard de 0,6 à 1,4 s                                        | mesuré, garder le TS                      |
| Rendu audio séparé avec hls.js                        | première image en retard d'environ 3,5 s                            | mesuré                                    |
| Passe-haut « ouvert »                                 | pas neutre : il faut un fondu, pas un paramètre                     | mesuré                                    |
| `DynamicsCompressorNode`                              | +9 dB de rattrapage non réglable                                    | mesuré, `trimDb`                          |
| `node-web-audio-api` 2.2.0 `suspend()`                | geste hors ligne manqué, en silence                                 | mesuré, test refait                       |
| Annulation d'écho du son Web Audio                    | écho sur haut-parleurs                                              | **NON VÉRIFIÉ** (sous-ticket 0)           |
| Mixage implicite vers 6 ou 8 canaux                   | voix mono dans le centre seul (6), l'avant gauche seul (8)          | mesuré sous Node, D14                     |
| 7.1 hors de la spécification                          | ni ordre ni `"speakers"` : `"discrete"`, ordre de Chromium          | code lu, D14                              |
| `maxChannelCount` qui ment vers le bas                | 2 sur un vrai 7.1 (serveur de son, anti-pistage, OS en « Stéréo »)  | code lu, à mesurer, D14                   |
| Latéraux et arrières croisés selon l'étage HDMI       | voix « à droite » qui sort derrière                                 | documenté (noyau), test d'identification  |
| Serveur de son qui ignore la carte des canaux HDMI    | en 7.1, RR au centre, FC sur un côté ; FL et FR justes              | mesuré à l'oreille, réglé dans le système |
| Flux à 8 canaux vers un ampli                         | l'ampli n'étend plus la stéréo                                      | manuel lu, à confirmer, D14               |
| `PannerNode` HRTF                                     | stéréo seule, k-rate, 256 échantillons de latence, élévation ≥ −45° | code lu, D14                              |
| HRTF de `node-web-audio-api`                          | autre sujet que les navigateurs                                     | code lu : indices seulement               |

## Hors périmètre

Ces sujets sont écartés par décision, pas par oubli :

- **La téléphonie.** Le SIP passe par Asterisk (#242, piloté par ARI), et
  c'est Asterisk qui mixe pour un téléphone. La lib n'a ni tonalités DTMF
  ni générateur d'appel.
  - L'**envoi** de touches sur le réseau relève du pont mediasoup :
    `RTCRtpSender.dtmf.insertDTMF()` (WebRTC 1.0), avec `telephone-event`
    (RFC 4733) négocié.
  - La **réception** n'a aucune API côté navigateur : elle se fait sur le
    serveur.
  - Le DTMF dans la bande, mélangé au son, n'est jamais une option : Opus
    déforme les fréquences.
- **La sélection des orateurs** : elle se fait côté serveur (D9).
- **Le code de `nodefony-client`.** La lib a été réécrite sur son concept
  (console, bus, pistes), sans reprendre une ligne de code.
- **La détection automatique casque / haut-parleurs** : aucune API
  standard ne la permet (D4). Pas plus que celle de l'ampli ou de la
  disposition des enceintes (D14).
- **Le suivi de tête et les HRTF individualisées** : aucune API web standard
  pour l'orientation d'un casque ; des HRTF chargées restent une évolution
  possible derrière l'interface de D14.
- **Le pilotage de l'ampli** (programme sonore, Enhancer) : il relève de
  l'application, par son serveur (D14).
- **L'égaliseur paramétrique par tranche et l'automation** : en
  conférence, personne ne les règle. Les préréglages d'écoute (D8)
  couvrent le besoin du lecteur.

## Conséquences

- **#625** (modèle) est livrable dès la migration. Il manque `schemas.ts` (zod)
  et le contrôle de taille.
- **Sous-ticket 4** : fait. Son critère `broadcast` se lit selon D3.
- **#631** : recentré par D12.
- **Sous-tickets 5 à 10** : ils s'écrivent contre ce contrat.
  - Le 5 (sorties en flux, envois, mix-minus) passe **en premier** : sans
    sortie en flux, le mix-minus n'a nulle part où aller, et l'énoncé de
    nouveauté n'est tenu qu'aux trois quarts.
- **Sous-ticket 0** (écho du son Web Audio) : il exige deux postes avec micro
  et haut-parleurs. Le Pi n'a pas de micro ; le banc #631 doit le prévoir.
  Tant qu'il n'est pas fait, le mode de spatialisation par défaut reste
  `"stereo"` (D9).
- **#1098** (spatialisation) : son périmètre s'élargit au mode enceintes
  5.1/7.1, au placement de la musique et à la fenêtre de placement (D14). Il ne
  dépend plus du sous-ticket 0, et deux nouveaux traitements, `placement` et
  `upmix`, entrent dans `Treatment`. Le moteur est livré (entrée
  `@nodefony/media/web/spatial`) ; restent la console, la fenêtre et le banc.
- **#460** (boîtier) : il importe `@nodefony/media/model` pour son `hello`, ses
  niveaux (`ILevel`, même échelle que GStreamer `level`) et ses pistes
  (`ITrackDescriptor` avec `lang` et `role`).
- **Coût accepté** : un `broadcast` porte un nœud dans la console, et le
  modèle pèse 6 Ko au lieu de 3 (D13, révisé le 2026-12-06).

## Références

- Epic #459, §1 à §13. Retour de terrain : commentaire « moteur audio d'un
  lecteur TV en direct ».
- W3C Web Audio API 1.0 : §1.1 (états), §4.2 (mélange des canaux),
  `createMediaElementSource`.
- ITU-R BS.1770-4, EBU R128, EBU Tech 3341. Délibération CSA 2011-29.
- ITU-R BS.775-4 (5.1), ITU-R BS.2051-3 (dispositions d'enceintes). V. Pulkki,
  « Virtual Sound Source Positioning Using Vector Base Amplitude Panning »,
  JAES 45(6), 1997. C. Avendano et J.-M. Jot, « A Frequency-Domain Approach to
  Multichannel Upmix », JAES 52(7/8), 2004. Veille du 2026-12-10 :
  `veille-spatialisation-2026-12-10.md`.
- EN 300 468 §6.4.11 (`supplementary_audio_descriptor`). RFC 8216 (HLS).
  RFC 6716 (Opus).
- RFC 8216 §3.3, §4.3.2.5, §4.3.2.6, §4.3.3.4, §4.3.3.5 (segments fMP4 et
  playlist `EVENT`, D17). ISO/IEC 14496-12 (fragments de film). WICG File
  System Access, WHATWG File System (OPFS).
- `node-web-audio-api` (IRCAM-ISMM) ; GStreamer `level`.
- D18 (horloge de la régie) : SMPTE ST 2059-1/-2, ST 2110-10, SMPTE 12M-1
  (timecode), ITU-R BT.1305, BS.2032, BT.1359, EBU R 37, AES11, IEEE 1588,
  IEEE 802.1AS, OSC 1.0 ; veille du 2026-12-17 :
  `veille-horloge-2026-12-17.md`.
- D19 (mire et décompte) : SMPTE RP 219-1:2014, SMPTE RP 155-2004, UIT-R
  BT.471-1, BS.1726, BT.1359-1, UER R 37, R 49, R 68, Tech 3304 ; veille du
  2026-12-18 : `veille-mire-2026-12-18.md` ; signaux de réglage (PLUGE, bruit) :
  UIT-R BT.814-4, UER Tech 3276, UIT-R BS.1116-3, SMPTE ST 2095-1:2023 ; veille
  du 2026-12-18 : `veille-reglage-2026-12-18.md`.
- D20 (forme d'onde et vecteurscope) : SMPTE RP 219-1 annexe B (cases) ;
  UER R 103 à lire ; maquette `mesures-image.html`.
- D22 (rendu binaural) : W3C Web Audio API (§ automationRate constraints,
  §6.3.2, `DelayNode`, `ConvolverNode`) ; Schörkhuber, Zaunschirm, Höldrich,
  « Binaural Rendering of Ambisonic Signals via Magnitude Least Squares »,
  DAGA 2018 ; Engel, Goodman, Picinali, Acta Acustica 6 (2022) ; SADIE II
  (University of York, Zenodo 12092466, Apache 2.0) ; AES69 (SOFA) ; veille du
  2026-12-19 : `veille-binaural-2026-12-19.md`.
- D23 (hauteur et étendue sur les enceintes) : ITU-R BS.2127-1 (11/2023) §6.1.2,
  §6.1.3, §7.3.8 ; ITU-R BS.2076 (ADM : `width`, `height`) ; ITU-R BS.2051-3 ;
  renderer de référence de l'UER `ear` 2.1.0 (licence BSD) ; veille du
  2026-12-21 : `veille-taille-source-2026-12-21.md`. D23 bis (part diffuse) :
  BS.2127-1 §7.4, `decorrelate.py` de `ear` ; M. Matsumoto et T. Nishimura,
  « Mersenne Twister », ACM TOMACS 8(1), 1998.
- Code : `@nodefony/media` (`src/`) ; tests : `tests/clientMedia*.test.ts`.
