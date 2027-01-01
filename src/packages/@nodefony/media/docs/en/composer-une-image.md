---
title: "Composing a picture"
lang: en
translationOf: ../composer-une-image.md
sourceHash: e129fec3c3fb
description: "Put several sources in the same picture: side by side, in a grid, or as a small picture in a corner."
module: "@nodefony/media"
topic: media-composer-une-image
audience: [developer]
tags: [media, picture, composition, picture-in-picture]
tests: none
status: experimental
order: 190
updated: 2026-12-31
source: "switcher/layouts"
---

# Composing a picture

> "I want my two guests side by side, and the wide camera small in a corner." A composition puts several sources in the same picture.

📍 [Media](index.md) › Picture › **Composing a picture**

## Glossary

| Term               | Meaning                                                   |
| ------------------ | --------------------------------------------------------- |
| Composition        | A picture made of several sources, each in its own cell.  |
| Layer              | A source and its place in the picture.                    |
| Picture-in-picture | A small picture set in a corner of program.               |
| Safe area          | The margin to keep at the edge of the picture: 3.5% here. |

## What is a composition?

The library computes four layouts. The number of a cell is the rank of the source in the list you give.

![Four 16:9 frames: two pictures side by side; four in a 2 × 2 grid; a large one on the left and two small ones in a column; one full-frame picture and a small one in the bottom right corner.](../images/compose-layouts.light.svg "The cells are the ones the library computes, drawn as they are.")

| Layout   | What it gives                                    |
| -------- | ------------------------------------------------ |
| `side`   | The sources side by side.                        |
| `grid`   | A grid. A cell with no source stays black.       |
| `main`   | One large picture, the others in a column.       |
| `corner` | One full-frame picture, a small one in a corner. |

A composition is a source like any other: you put it on preview, then on program with a cut or a transition.

What you should see: the composition comes in as one block, with the chosen transition. The cells do not light up one by one.

## How the library does it: a list of layers

```ts
import { layoutLayers } from "@nodefony/media/switcher";
import type { IMixer } from "@nodefony/media/web/mixer";

export function showFour(mixer: IMixer): boolean {
  const layers = layoutLayers("grid", [
    "camera-1",
    "camera-2",
    "camera-3",
    null,
  ]);
  const refusal = mixer.compose("four", layers); // null: accepted
  if (refusal !== null) return false; // the reason for the refusal, in one word
  mixer.setPreview("four");
  mixer.auto();
  return true;
}
```

A layer carries its source, its place (`rect`, in fractions of the picture, from 0 to 1, origin at the top left) and its opacity. `fit: "contain"` shows the whole source; `"cover"` fills the cell and crops what overflows.

For a picture-in-picture, `cornerLayer(source, "br", 0.3)` returns the layer for a corner; you pass it to `mixer.setLayers`.

## Pitfalls

- Composing under a name already in use replaces the composition at once, even on program.
- A composition cannot contain another composition: it is refused.
- The sound that follows the picture is that of the first filled cell.
- A list holds 17 layers at most: a 4 × 4 grid and its background.

## Going further

- ⬆️ **Back**: [Home](index.md) · [The vision mixer](regie-image.md) · [Sources](sources.md)
- The safe area: [EBU R 95](https://tech.ebu.ch/docs/r/r095.pdf).
