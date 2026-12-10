---
adr: TBD
title: nodefony/media et nodefony/media/web — figer le contrat du modèle média partagé et du moteur audio du navigateur
lang: fr
navTitle: Modèle média et moteur audio
date: 2026-11-29
status: proposed
deciders: [Christophe CAMENSULI]
tags: [client, media, audio, web-audio, isomorphisme, release-10]
---

# ADR-00XX — `nodefony/media` et `nodefony/media/web` : figer le contrat

> **Brouillon rédigé dans l'application d'origine**, à côté du code qu'il décrit
> (`app/frontend/src/client/media/`). Le jour de la migration :
>
> - il part dans `docs/adr/` du core sous le prochain numéro libre (0032 au
>   29/11/2026) ;
> - il est référencé dans `docs/adr/README.md` ;
> - il passe `anchor-check`.
>
> Il répond au ticket **#624**, sous-ticket 1 de l'epic **#459**.

## Statut

**Proposé** (2026-11-29). Il ne s'agit plus d'un ADR « design only » au sens de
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
l'application d'origine, avec une console complète et un lecteur TV. Le terrain a confirmé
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

| Sous-chemin              | Contenu                                                                                                                                   | Dépendances                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `nodefony/media`         | le **modèle** : types, unités, loi de fader, politique par `kind`, balistique, bandes, intensité BS.1770, pistes                          | aucune : ni DOM, ni Web Audio, ni `nodefony`                    |
| `nodefony/media/web`     | l'**implémentation Web Audio** : moteur, session, graphe, console, points de mesure, vumètres canvas, façade de lecteur, service Nodefony | DOM + Web Audio ; `nodefony/client` pour le seul `MediaService` |
| `nodefony/media/testing` | [conçu] signaux de référence et rendu hors temps réel pour les tests des applications                                                     | `nodefony/media`                                                |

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

| Type               | Contrat                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `SourceKind`       | `"voice" \| "music" \| "broadcast"`, **obligatoire, sans défaut**. Un `attachSource` sans `kind` est refusé par le compilateur. |
| `ChannelLayout`    | `"mono" \| "stereo" \| number` ; `input` observé, `output` choisi                                                               |
| `ILevel`           | `{ peak, rms, at }`, en dBFS et en ms. **Même échelle** que GStreamer `level`, mesurée à 0,00 dB près sur le même fichier.      |
| `Gain`             | décibels ; `-Infinity` = fermé                                                                                                  |
| `IMixMinusSpec`    | `{ from: busId, exclude: sourceId[] }` [conçu]                                                                                  |
| `ITrackDescriptor` | `{ id, kind, layout, label, deviceId?, programId?, lang?, role? }` **[écart : `lang` et `role` ajoutés]**                       |
| `IProgram`         | `{ id, label, tracks }`                                                                                                         |
| `ILatencyReport`   | `{ base, output, roundTrip? }` en ms, **`null` admis** **[écart]**                                                              |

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
sans bascule. Un saut témoin donne × 2 à × 38. Ce critère est porté par les
tests de rendu, qui tombent si une rampe devient un saut (21 tests sur 62).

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
- `MediaGraphError.fault` (`duplicate`, `unknown`, `cycle`, `unsupported`) ;
- `MediaPolicyError.kind` et `MediaPolicyError.treatment` ;
- `SpatialError.fault` (`empty`, `channel`, `duplicate`, `azimuth`,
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

| Sous-chemin                  | Budget    | Mesuré le 2026-12-06 (esbuild minifié, gzip −9)   | Budget précédent    |
| ---------------------------- | --------- | ------------------------------------------------- | ------------------- |
| `nodefony/media`             | **6 Ko**  | 5,6 Ko                                            | 4 Ko (2026-12-04)   |
| `nodefony/media/web`         | **22 Ko** | 20,9 Ko                                           | 18 Ko (2026-12-04)  |
| `nodefony/media/format`      | **8 Ko**  | 7,0 Ko (6,8 Ko une fois le lecteur de SPS unifié) | — (entrée nouvelle) |
| `nodefony/media/web/video`   | **7 Ko**  | 6,4 Ko                                            | — (entrée nouvelle) |
| `nodefony/media/web/spatial` | **5 Ko**  | 4,3 Ko (rolldown, 2026-12-10)                     | — (entrée nouvelle) |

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

**Historique — décisions du 2026-12-04, remplacées par la révision ci-dessus :**

| Sous-chemin          | Budget de l'epic    | Mesuré (esbuild minifié, gzip −9)   |
| -------------------- | ------------------- | ----------------------------------- |
| `nodefony/media/web` | ≤ 15 Ko → **18 Ko** | **16,6 Ko** (13,9 Ko avant console) |
| `nodefony/media`     | ≤ 3 Ko → **4 Ko**   | **3,5 Ko**                          |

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

**Livré le 2026-12-10**, entrée `nodefony/media/web/spatial` (D13) : la
géométrie (`model/spatial.ts`, pure), les trois rendus, le glissement, la
diffusion d'une stéréo, les refus codés ; 59 tests en rendu réel sous Node,
deux relectures. **À venir** : le branchement dans la console
(`strip.place`, bus à N canaux, mode d'écoute global, fondu au changement de
mode), la fenêtre de placement (peintre dans `web/ui/`, pas du clavier dans
`model/`), le signal d'identification des canaux, le banc dans de vrais
navigateurs (glissement, `maxChannelCount`).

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
    une source en deçà.
- **Tout mouvement est un glissement** (D5) : la source va de sa place à la
  nouvelle par le plus court chemin. Chaque paramètre suit la géométrie point
  par point, un point toutes les 5 ms **et** tous les 3° (entre deux points le
  moteur suit une droite, et une droite entre deux gains VBAP perd de la
  puissance : points à 9°, −0,12 dB mesuré). Le glissement dure 50 ms, plus
  pour un grand déplacement : vitesse bornée à 1 800°/s (l'élévation ne
  compte que là où elle est rendue, au casque) (0° → 180° en 50 ms
  dépassait D5, × 1,64 ; relu par Fable). Une position reçue en plein
  glissement repart de la valeur que le moteur rend à cet instant. [mesuré le
  2026-12-10, sous Node] Des rampes indépendantes par gain faisaient un fondu
  enchaîné entre deux paires d'enceintes, pas un mouvement : 0,4 dB d'écart
  de puissance sur un pas de 15°. Repartir de la géométrie au lieu de la
  valeur rendue faisait un petit saut à chaque position d'un glissé de souris
  (dérivée seconde × 1,56).
- **Programmation du glissement.** Avec `cancelAndHoldAtTime` (Chromium,
  WebKit) : une courbe par paramètre (`setValueCurveAtTime`), un appel. Sans
  lui (Gecko) : `cancelScheduledValues`, la valeur rendue posée à l'instant,
  puis une rampe linéaire par point — même tracé. Jamais deux courbes qui se
  chevauchent : sous Node, `cancelScheduledValues` ne retire pas une courbe
  commencée, et le chevauchement claquait (relu par Fable, dérivée seconde
  × 70,8). Deux positions au même `currentTime` (contexte suspendu, deux
  gestes dans un bloc) : le glissement qui n'a pas commencé est retiré, le
  nouveau part de sa valeur de départ. **[NV dans les navigateurs]** : une
  courbe posée au même instant qu'un `cancelAndHoldAtTime` est à passer au
  banc Chrome et Safari.
- **Chemin chaud** : la disposition est préparée une fois (tableaux typés :
  canaux, azimuts, vecteurs, arcs) ; chaque position écrit dans deux tampons
  réservés à la création et alternés. Rien n'est alloué ni trié à chaque
  mouvement. Un paramètre au repos qui le reste n'est pas reprogrammé : sur
  un pas de 2° en 7.1, deux gains sur sept. Mesuré sous Node (relu par
  Fable), une tranche stéréo sur 7.1 (14 gains) : 49 µs par `place()` avec
  `cancelAndHoldAtTime`, 327 µs par rampes, contre 0,8 ms à la première
  écriture ; le calcul en pèse 5 µs, le reste est le coût des appels au
  moteur. **WASM n'y gagnerait rien** : il passerait par les mêmes appels.
  Il servira quand la lib traitera elle-même des échantillons
  (`AudioWorklet` : extraction centre/ambiance, HRTF chargé).
- **Débrancher** : `disconnect()` retire les nœuds du placement ; le câble
  amont et le fondu avant retrait (D5) restent à la console.
- **Une tranche stéréo placée** garde ses deux canaux, posés à
  `azimut ± largeur/2` (largeur réglable ; 60° par défaut, l'ouverture de la
  paire avant).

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
  exacte. Un double-clic ramène la source devant.
- **Au clavier**, sur la TV à la télécommande : le palet est exposé comme deux
  curseurs ARIA (`role="slider"`), plus un troisième pour la hauteur.
  - flèches gauche/droite : azimut ±5° (±1° avec Maj) ;
  - flèches haut/bas : distance ;
  - Page précédente/suivante : hauteur ;
  - Origine : devant.

  `aria-valuetext` dit la position en clair (« 30° à droite, 1,5 m »).

- **Le partage entre la lib et l'application**, comme pour les vumètres (un
  peintre dans la lib, le composant dans l'application) :
  - **la lib** : la géométrie (conversions, dispositions, paire active,
    pas du clavier) dans `model/`, fonctions pures testées sans son ; le
    dessin, peintre sans framework, dans `web/ui/` ;
  - **l'application** : la fenêtre (dialogue, composant de sa console).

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

## Capture minimale de la voix (exigée par #624 pour la transcription, Epic #621) [conçu, non instruit ici]

l'application d'origine n'a pas de micro en production. Cette section fixe l'emplacement et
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
  `nodefony/media/web/spatial`) ; restent la console, la fenêtre et le banc.
- **#460** (boîtier) : il importe `nodefony/media` pour son `hello`, ses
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
- `node-web-audio-api` (IRCAM-ISMM) ; GStreamer `level`.
- Code : `client/media/` ; tests : `tests/clientMedia*.test.ts` ; migration :
  `client/media/MIGRATION.md`.
