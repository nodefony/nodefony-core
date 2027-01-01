---
title: "Média"
lang: fr
module: "@nodefony/media"
topic: media-media
audience: [developer]
tags: [media, audio, vidéo, console, régie]
tests: none
status: experimental
order: 0
updated: 2026-12-31
source: "index.ts"
---

# Média

> Mixer du son, changer d'image, lire et servir de la vidéo, dans le navigateur et sur ton serveur. Cette documentation part de ce que tu veux faire, montre l'écran, puis donne le code.

📍 Documentation › **Média**

> [!WARNING]
> Le module média est expérimental : ses entrées peuvent encore changer. La console de démonstration des captures n'est pas encore livrée avec une application générée.

![La console entière : les tranches à gauche, le master image au milieu, les bus puis la tranche master à droite.](images/console-1600.webp "Une tranche par source ; le son finit dans le master, à droite, l'image dans le master image, au milieu.")

## Par où commencer

Quatre parcours, selon qui tu es. Chacun va du geste le plus simple au plus fin.

- **Je me sers de la console, sans écrire de code.** [Installer et ouvrir](installer-et-ouvrir.md) › [Lire une tranche](lire-une-tranche.md) › [Brancher une source](brancher-une-source.md) › [Changer d'image](changer-d-image.md) › [Enregistrer](enregistrer.md). D'abord nommer ce que tu vois, puis faire entrer un son, puis le garder.
- **Je suis technicien ou ingénieur du son.** [Le trajet du signal](trajet-du-signal.md) › [Niveaux et vumètres](niveaux-et-vumetres.md) › [Traiter le son](traiter-le-son.md) › [Écoutes et sorties](ecoutes-et-sorties.md) › [Stéréo, multicanal, casque](stereo-multicanal-casque.md). Le chemin d'abord : chaque réglage se comprend par l'endroit où il agit.
- **Je suis technicien vidéo.** [Les sources](sources.md) › [La régie image](regie-image.md) › [Composer une image](composer-une-image.md) › [Mire et PLUGE](mire-et-pluge.md) › [Enregistrer une prise](enregistrer-une-prise.md). Des sources à l'antenne, puis la vérification, puis la prise.
- **Je développe.** [Premier son](premier-son-et-console.md) › [Le lecteur](lecteur.md) › [Servir un direct](servir-un-direct.md) › [La carte des entrées](api.md). Un son qui sort, une vidéo qui se lit, un flux servi : ensuite, la carte suffit.

## Le catalogue

### Mode d'emploi

Sans code : ce que tu vois à l'écran, et le geste à faire.

```nodefony-cards
[
  { "icon": "🚀", "title": "Installer et ouvrir", "href": "installer-et-ouvrir.md",
    "desc": "Ce qui s'installe aujourd'hui, et ce qui est à venir." },
  { "icon": "🎚️", "title": "Lire une tranche", "href": "lire-une-tranche.md",
    "desc": "Chaque bouton d'une tranche, de haut en bas." },
  { "icon": "🎤", "title": "Brancher une source", "href": "brancher-une-source.md",
    "desc": "Faire entrer un micro ou une caméra, au bon niveau." },
  { "icon": "🎧", "title": "Solo et duck", "href": "solo-et-duck.md",
    "desc": "Écouter une tranche seule ; baisser la musique sous la voix." },
  { "icon": "🧭", "title": "Placer un son", "href": "placer-un-son.md",
    "desc": "Donner à chaque voix sa place autour de toi." },
  { "icon": "🎬", "title": "Changer d'image", "href": "changer-d-image.md",
    "desc": "PRÊT, ANTENNE, CUT, AUTO et le levier." },
  { "icon": "⏺️", "title": "Enregistrer", "href": "enregistrer.md",
    "desc": "Garder le son, ou le son avec l'image de l'antenne." }
]
```

### Son

```nodefony-cards
[
  { "icon": "🔀", "title": "Le trajet du signal", "href": "trajet-du-signal.md",
    "desc": "Où le son est pris, de l'entrée à la sortie." },
  { "icon": "🔊", "title": "Premier son, première console", "href": "premier-son-et-console.md",
    "desc": "Du clic au premier fader." },
  { "icon": "📶", "title": "Niveaux et vumètres", "href": "niveaux-et-vumetres.md",
    "desc": "La crête pour ne pas écrêter, les LUFS pour le niveau perçu." },
  { "icon": "🎛️", "title": "Traiter le son", "href": "traiter-le-son.md",
    "desc": "Égaliseur, compresseur, limiteur." },
  { "icon": "📤", "title": "Écoutes et sorties", "href": "ecoutes-et-sorties.md",
    "desc": "Le solo pour toi, les sorties pour les autres." },
  { "icon": "⏱️", "title": "Caler une enceinte de rappel", "href": "enceinte-de-rappel.md",
    "desc": "Retarder une sortie, à la distance et à la température." },
  { "icon": "🔈", "title": "Stéréo, multicanal, casque", "href": "stereo-multicanal-casque.md",
    "desc": "Déclarer son écoute : stéréo, 5.1, 7.1 ou casque." },
  { "icon": "👂", "title": "Le binaural, par le dessin", "href": "binaural.md",
    "desc": "Comment un casque fait entendre un son derrière soi." },
  { "icon": "🗿", "title": "La tête artificielle du décodeur", "href": "tete-artificielle.md",
    "desc": "D'où vient le rendu au casque, et comment le changer." }
]
```

### Image

```nodefony-cards
[
  { "icon": "📷", "title": "Les sources", "href": "sources.md",
    "desc": "Micro, caméra, fichier, écran : les ouvrir de la même façon." },
  { "icon": "🎥", "title": "La régie image", "href": "regie-image.md",
    "desc": "Une image à l'antenne, une autre prête, et le passage." },
  { "icon": "🧩", "title": "Composer une image", "href": "composer-une-image.md",
    "desc": "Plusieurs sources dans la même image." },
  { "icon": "🌈", "title": "Mire et PLUGE", "href": "mire-et-pluge.md",
    "desc": "Deux signaux calculés pour vérifier la chaîne et l'écran." },
  { "icon": "💾", "title": "Enregistrer une prise", "href": "enregistrer-une-prise.md",
    "desc": "Son et image dans un fichier MP4." }
]
```

### Lecture et serveur

```nodefony-cards
[
  { "icon": "▶️", "title": "Le lecteur", "href": "lecteur.md",
    "desc": "Une vidéo ou un direct dans ta page, par une balise." },
  { "icon": "🚫", "title": "Une vidéo ne se lit pas", "href": "video-qui-ne-se-lit-pas.md",
    "desc": "Écran noir, son sans image : chercher dans le fichier d'abord." },
  { "icon": "📡", "title": "Servir un direct", "href": "servir-un-direct.md",
    "desc": "Recevoir un flux et le montrer dans une page." },
  { "icon": "🗄️", "title": "Relire des enregistrements", "href": "relire-des-enregistrements.md",
    "desc": "Sauter n'importe où dans des heures de vidéo." }
]
```

### Référence

```nodefony-cards
[
  { "icon": "📐", "title": "Formats et normes", "href": "formats-et-normes.md",
    "desc": "Ce que la lib lit, écrit et mesure, et le texte officiel derrière." },
  { "icon": "🩺", "title": "Diagnostiquer", "href": "diagnostiquer.md",
    "desc": "Partir de ce que tu constates." },
  { "icon": "🗺️", "title": "La carte des entrées", "href": "api.md",
    "desc": "Quoi importer pour ce que tu veux faire." },
  { "icon": "⚙️", "title": "Réglages et WebAssembly", "href": "reglages-et-webassembly.md",
    "desc": "Les réglages du module, et charger ton propre calcul." }
]
```

## Pour aller plus loin

- Le son dans le navigateur : [Web Audio](https://www.w3.org/TR/webaudio-1.1/).
- L'image et l'encodage dans le navigateur : [WebCodecs](https://www.w3.org/TR/webcodecs/).
