---
title: "Color bars and PLUGE"
lang: en
translationOf: ../mire-et-pluge.md
sourceHash: d00e1cc50f35
description: "Two computed test signals: color bars to check the picture chain, PLUGE to set a display."
module: "@nodefony/media"
topic: media-mire-et-pluge
audience: [developer]
tags: [media, picture, color bars, PLUGE]
tests: none
status: experimental
order: 200
updated: 2026-12-31
source: "generate"
---

# Color bars and PLUGE

> "Is the picture too dark, or is it my display?" Before you judge a picture, you need a signal whose every value you know. The library computes two: color bars and PLUGE.

📍 [Media](index.md) › Picture › **Color bars and PLUGE**

## Glossary

| Term       | Meaning                                                      |
| ---------- | ------------------------------------------------------------ |
| Color bars | A still picture of known colors, to check a picture chain.   |
| PLUGE      | An almost black picture, to set the brightness of a display. |
| 75%        | Bars at three quarters of the maximum level.                 |
| BT.709     | The color standard of high definition.                       |

## What are color bars?

Color bars are a picture in which every area has a value written in a standard. If they come out changed, the fault is in the chain, not in the source.

![The SMPTE RP 219-1 color bars computed by the library: seven color bars between two gray edges, then three rows of check patterns.](../images/bars-n-1600.webp "The bars are computed, not read from a file: every value is the one in the standard.")

1. Seven bars at 75%: white, yellow, cyan, green, magenta, red, blue.
2. The edges: 40% gray.
3. 100% cyan, 75% white, 100% blue.
4. 100% yellow, a ramp from black to white, 100% red.
5. A 100% white.
6. The PLUGE of the bars: −2%, 0, +2%, 0, +4%.

![Two luminance curves along the color bars: across the bars, steps falling from 75% to 5% between two plateaus at 40%; across the bottom row, a plateau at 100% then the small PLUGE steps around 0.](../images/bars-profile-en.light.svg "The luminance of the bars falls from left to right: that is the order in the standard.")

What you should see: sharp steps, going down. A rounded step or a changed order means the chain has altered the picture.

PLUGE is for setting the display, not the chain.

![The PLUGE computed by the library: a black background, a white square in the center, and almost invisible patches on the left and right.](../images/pluge-1600.webp "On a well-set display, you see the white square and, barely, the patches slightly lighter than black.")

Raise the brightness of the display until you see the stripe lighter than black, then lower it until the stripe darker than black disappears.

![The same PLUGE, brightened sixteen times for the documentation: the thin stripes on the left and the two patches on the right become visible.](../images/pluge-lifted-1600.webp "Picture brightened for this page: this is not what a display shows.")

## How the library does it: computed values

`colorBars` returns Y, Cb, Cr planes at the values of the standard, in BT.709. With no option, you get the SMPTE RP 219-1 bars; `pattern: "ebu"` gives the EBU 100/0/75/0 bars. `pluge` returns the signal of ITU-R BT.814.

```ts
import { colorBars } from "@nodefony/media/generate";

const bars = colorBars({ width: 1920, height: 1080 }); // SMPTE RP 219-1
if (bars.format === "I420") {
  const frame = new VideoFrame(bars.data, {
    format: bars.format,
    codedWidth: bars.width,
    codedHeight: bars.height,
    layout: [...bars.layout],
    colorSpace: bars.colorSpace,
    timestamp: 0,
  });
  frame.close(); // always close a frame
}
```

In the vision mixer, `colorBarsSource()` and `plugeSource()` from `@nodefony/media/web/mixer` turn them into two sources ready to add.

## Pitfalls

- The bars are exact only when alone on program. In a transition or a composition, their values are blended.
- A screenshot or a compressed file of color bars is no longer a reference.
- Set the display in the light where it will be used: the setting changes with the lighting of the room.
- The screenshots on this page are WebP images: they show the shape of the bars, not their values.

## Going further

- ⬆️ **Back**: [Home](index.md) · [The vision mixer](regie-image.md) · [Formats and standards](formats-et-normes.md)
- The HD color bars: [SMPTE RP 219-1](https://pub.smpte.org/doc/rp219-1/).
- The EBU color bars: [ITU-R BT.471](https://www.itu.int/rec/R-REC-BT.471/en).
- PLUGE: [ITU-R BT.814](https://www.itu.int/rec/R-REC-BT.814/en).
- The colors of high definition: [ITU-R BT.709](https://www.itu.int/rec/R-REC-BT.709/en).
