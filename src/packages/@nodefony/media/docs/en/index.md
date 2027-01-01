---
title: "Media"
lang: en
translationOf: ../index.md
sourceHash: 20b33f9df8d0
description: "Mix sound, switch pictures, play and serve video, in the browser and on your server."
module: "@nodefony/media"
topic: media-media
audience: [developer]
tags: [media, audio, video, console, vision mixer]
tests: none
status: experimental
order: 0
updated: 2026-12-31
source: "index.ts"
---

# Media

> Mix sound, switch pictures, play and serve video, in the browser and on your server. This documentation starts from what you want to do, shows the screen, then gives the code.

📍 Documentation › **Media**

> [!WARNING]
> The media module is experimental: its entry points may still change. The demo console in the screenshots does not ship with a generated application yet.

> [!NOTE]
> The screenshots show the console in French.

![The whole console: channel strips on the left, the picture master in the middle, the buses and then the master strip on the right.](../images/console-1600.webp "One channel strip per source; sound ends in the master, on the right, and pictures in the picture master, in the middle.")

## Where to start

Four paths, depending on who you are. Each goes from the simplest move to the finest.

- **I use the console and write no code.** [Install and open](installer-et-ouvrir.md) › [Reading a channel strip](lire-une-tranche.md) › [Connecting a source](brancher-une-source.md) › [Changing the picture](changer-d-image.md) › [Recording](enregistrer.md). First name what you see, then bring a sound in, then keep it.
- **I am a sound technician or engineer.** [The signal path](trajet-du-signal.md) › [Levels and meters](niveaux-et-vumetres.md) › [Processing the sound](traiter-le-son.md) › [Monitoring and outputs](ecoutes-et-sorties.md) › [Stereo, multichannel, headphones](stereo-multicanal-casque.md). The path comes first: each control makes sense once you know where it acts.
- **I am a video technician.** [Sources](sources.md) › [The vision mixer](regie-image.md) › [Composing a picture](composer-une-image.md) › [Color bars and PLUGE](mire-et-pluge.md) › [Recording a take](enregistrer-une-prise.md). From sources to program, then the checks, then the take.
- **I am a developer.** [First sound](premier-son-et-console.md) › [The player](lecteur.md) › [Serving a live stream](servir-un-direct.md) › [The entry map](api.md). A sound that plays, a video that plays, a stream that is served: after that, the map is enough.

## The catalog

### User guide

No code: what you see on screen, and what to do.

```nodefony-cards
[
  { "icon": "🚀", "title": "Install and open", "href": "installer-et-ouvrir.md",
    "desc": "What installs today, and what is still to come." },
  { "icon": "🎚️", "title": "Reading a channel strip", "href": "lire-une-tranche.md",
    "desc": "Every button on a channel strip, from top to bottom." },
  { "icon": "🎤", "title": "Connecting a source", "href": "brancher-une-source.md",
    "desc": "Bring in a microphone or a camera, at the right level." },
  { "icon": "🎧", "title": "Solo and duck", "href": "solo-et-duck.md",
    "desc": "Listen to one strip alone; lower the music under the voice." },
  { "icon": "🧭", "title": "Placing a sound", "href": "placer-un-son.md",
    "desc": "Give each voice its own place around you." },
  { "icon": "🎬", "title": "Changing the picture", "href": "changer-d-image.md",
    "desc": "Preview, program, CUT, AUTO and the T-bar." },
  { "icon": "⏺️", "title": "Recording", "href": "enregistrer.md",
    "desc": "Keep the sound, or the sound with the program picture." }
]
```

### Sound

```nodefony-cards
[
  { "icon": "🔀", "title": "The signal path", "href": "trajet-du-signal.md",
    "desc": "Where the sound is taken, from input to output." },
  { "icon": "🔊", "title": "First sound, first console", "href": "premier-son-et-console.md",
    "desc": "From the click to the first fader." },
  { "icon": "📶", "title": "Levels and meters", "href": "niveaux-et-vumetres.md",
    "desc": "Peak to avoid clipping, LUFS for perceived level." },
  { "icon": "🎛️", "title": "Processing the sound", "href": "traiter-le-son.md",
    "desc": "Equalizer, compressor, limiter." },
  { "icon": "📤", "title": "Monitoring and outputs", "href": "ecoutes-et-sorties.md",
    "desc": "Solo is for you, outputs are for everyone else." },
  { "icon": "⏱️", "title": "Aligning a delay speaker", "href": "enceinte-de-rappel.md",
    "desc": "Delay an output, by distance and temperature." },
  { "icon": "🔈", "title": "Stereo, multichannel, headphones", "href": "stereo-multicanal-casque.md",
    "desc": "Declare your monitoring: stereo, 5.1, 7.1 or headphones." },
  { "icon": "👂", "title": "Binaural, in drawings", "href": "binaural.md",
    "desc": "How headphones make you hear a sound behind you." },
  { "icon": "🗿", "title": "The dummy head behind the decoder", "href": "tete-artificielle.md",
    "desc": "Where the headphone rendering comes from, and how to change it." }
]
```

### Picture

```nodefony-cards
[
  { "icon": "📷", "title": "Sources", "href": "sources.md",
    "desc": "Microphone, camera, file, screen: open them all the same way." },
  { "icon": "🎥", "title": "The vision mixer", "href": "regie-image.md",
    "desc": "One picture on program, another on preview, and the change." },
  { "icon": "🧩", "title": "Composing a picture", "href": "composer-une-image.md",
    "desc": "Several sources in the same picture." },
  { "icon": "🌈", "title": "Color bars and PLUGE", "href": "mire-et-pluge.md",
    "desc": "Two computed signals to check the chain and the display." },
  { "icon": "💾", "title": "Recording a take", "href": "enregistrer-une-prise.md",
    "desc": "Sound and picture in an MP4 file." }
]
```

### Playback and server

```nodefony-cards
[
  { "icon": "▶️", "title": "The player", "href": "lecteur.md",
    "desc": "A video or a live stream in your page, with one tag." },
  { "icon": "🚫", "title": "A video won't play", "href": "video-qui-ne-se-lit-pas.md",
    "desc": "Black screen, sound without picture: look at the file first." },
  { "icon": "📡", "title": "Serving a live stream", "href": "servir-un-direct.md",
    "desc": "Receive a stream and show it in a page." },
  { "icon": "🗄️", "title": "Playing back recordings", "href": "relire-des-enregistrements.md",
    "desc": "Jump anywhere in hours of video." }
]
```

### Reference

```nodefony-cards
[
  { "icon": "📐", "title": "Formats and standards", "href": "formats-et-normes.md",
    "desc": "What the library reads, writes and measures, and the official text behind it." },
  { "icon": "🩺", "title": "Troubleshooting", "href": "diagnostiquer.md",
    "desc": "Start from what you observe." },
  { "icon": "🗺️", "title": "The entry map", "href": "api.md",
    "desc": "What to import for what you want to do." },
  { "icon": "⚙️", "title": "Settings and WebAssembly", "href": "reglages-et-webassembly.md",
    "desc": "The module's settings, and loading your own code." }
]
```

## Going further

- Sound in the browser: [Web Audio](https://www.w3.org/TR/webaudio-1.1/).
- Pictures and encoding in the browser: [WebCodecs](https://www.w3.org/TR/webcodecs/).
