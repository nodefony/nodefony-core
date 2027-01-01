---
title: "Install and open"
lang: en
translationOf: ../installer-et-ouvrir.md
sourceHash: fa311e5c8a17
description: "What installs today to see the console run, and what does not ship yet."
module: "@nodefony/media"
topic: media-installer-et-ouvrir
audience: [developer]
tags: [media, user guide, installation]
tests: none
status: experimental
order: 10
updated: 2026-12-31
source: "web/console"
---

# Install and open

> You want to see the console run before reading the rest. This page says what installs today, and what does not ship yet.

📍 [Media](index.md) › User guide › **Install and open**

> [!WARNING]
> The media module is experimental. The demo console in the screenshots does not ship with a generated application yet: it is still to come.

> [!NOTE]
> The screenshots show the console in French.

## Glossary

| Term             | Meaning                                                                  |
| ---------------- | ------------------------------------------------------------------------ |
| Demo application | A throwaway trial application, created with its example pages.           |
| Console          | The mixing desk in the page: one channel strip per source.               |
| Gesture          | A click or a key press. The browser only agrees to play sound after one. |

## What installs today?

One command creates an application with its demo pages.

```bash
nodefony create app trial --frontend react --demo
```

Start the application, then open the `/demo` page in your browser.

| What you are looking for            | Where it is                                                     |
| ----------------------------------- | --------------------------------------------------------------- |
| The framework's demo pages          | Shipped: the `/demo` page.                                      |
| The media page of the demo          | To come.                                                        |
| The full console of the screenshots | To come.                                                        |
| The library, for your own code      | Available: start with [First sound](premier-son-et-console.md). |

## How the library does it: nothing plays without you

The console opens with the sound off, and a button labeled "Allumer le son" (turn the sound on). This is deliberate: a browser refuses to play sound before a gesture.

What you should see after that click: the meters move as soon as a source plays.

![The whole console: channel strips on the left, the picture master in the middle, the buses and then the master strip on the right.](../images/console-1600.webp "The demo console, once the sound is on.")

The browser also asks your permission to use the microphone or the camera, the first time you connect one.

## Pitfalls

- `--demo` is refused with the `minimal` preset: keep the complete preset.
- A demo application is for learning. Do not start a real project from it.
- No sound after the click? First check the output your system has selected, then see [Troubleshooting](diagnostiquer.md).

## Going further

- ⬆️ **Back**: [Home](index.md) · [Reading a channel strip](lire-une-tranche.md) · [Connecting a source](brancher-une-source.md)
