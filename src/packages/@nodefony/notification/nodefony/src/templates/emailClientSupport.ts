// GÉNÉRÉ par tests/fixtures/caniemail/extract.mjs — ne pas éditer à la main.
import type { IEmailClientSupport } from "./checkEmail";

/**
 * Ce que chaque messagerie IGNORE en HTML et en CSS, selon caniemail.com —
 * la donnée du contrôle hors ligne d'un courriel (`checkEmail`).
 *
 * Données sous licence MIT, © Rémi Parmentier (caniemail.com) : l'attribution
 * voyage avec elles, dans le champ `license`.
 */
export const EMAIL_CLIENT_SUPPORT: IEmailClientSupport = {
  source: "https://www.caniemail.com/api/data.json",
  license:
    "MIT — © Rémi Parmentier, caniemail.com — https://github.com/hteumeuleu/caniemail/blob/main/LICENSE",
  lastUpdate: "2026-09-16 13:05:00 +0000",
  clients: [
    "aol/android",
    "aol/desktop-webmail",
    "aol/ios",
    "apple-mail/ios",
    "apple-mail/macos",
    "fastmail/desktop-webmail",
    "free-fr/desktop-webmail",
    "gmail/android",
    "gmail/desktop-webmail",
    "gmail/ios",
    "gmail/mobile-webmail",
    "gmx/android",
    "gmx/desktop-webmail",
    "gmx/ios",
    "hey/desktop-webmail",
    "ionos-1and1/android",
    "ionos-1and1/desktop-webmail",
    "laposte/android",
    "laposte/desktop-webmail",
    "laposte/ios",
    "mail-ru/desktop-webmail",
    "orange/android",
    "orange/desktop-webmail",
    "orange/ios",
    "outlook/android",
    "outlook/ios",
    "outlook/macos",
    "outlook/outlook-com",
    "outlook/windows",
    "outlook/windows-mail",
    "protonmail/android",
    "protonmail/desktop-webmail",
    "protonmail/ios",
    "rainloop/desktop-webmail",
    "samsung-email/android",
    "sfr/android",
    "sfr/desktop-webmail",
    "sfr/ios",
    "t-online-de/desktop-webmail",
    "thunderbird/macos",
    "thunderbird/windows",
    "web-de/android",
    "web-de/desktop-webmail",
    "web-de/ios",
    "wp-pl/desktop-webmail",
    "yahoo/android",
    "yahoo/desktop-webmail",
    "yahoo/ios",
  ],
  ignored: {
    "css-accent-color": [
      "accent-color",
      "nnnnnn.nnnn..........nnnnnnnnnnnn..n.n.......nnn",
    ],
    "css-align-items": [
      "align-items",
      "nnn....nnnn.n........nnn....nn............n..nnn",
    ],
    "css-animation": [
      "animation",
      "nnn....nnnn.n.......nnnnnnnnnnnnn..n.n.n..n..nnn",
    ],
    "css-aspect-ratio": [
      "aspect-ratio",
      "nnnnnn.nnnn.n........nnnnnnnnn....n....n..n..nnn",
    ],
    "css-at-font-face": [
      "@font-face",
      "nnn..n.nnnnnn..n..n.nnnnnnnn.n.nn..nnn...nn..nnn",
    ],
    "css-at-import": [
      "@import",
      "nnn..n.nnnnnn..n..n.nnnnnnnn...nn.nnnn.n.nn.nnnn",
    ],
    "css-at-keyframes": [
      "@keyframes",
      "n.n....nnnn.n.....n.nnnnnnnnnnnnn..nnn....n..n.n",
    ],
    "css-at-media-device-pixel-ratio": [
      "@media (-webkit-device-pixel-ratio)",
      "nnn....nnnn.n.....n.n.......nn.nn..nnn.n..n..nnn",
    ],
    "css-at-media-hover": [
      "@media (hover), @media (any-hover)",
      "nnn....nnnn.......n.n.......nn.....nnn.......nnn",
    ],
    "css-at-media-orientation": [
      "@media (orientation)",
      "nnnn.....nn.......n....n....nnnnn.nnnn.n.....nnn",
    ],
    "css-at-media-prefers-color-scheme": [
      "@media (prefers-color-scheme)",
      "nnnnnn.nnnn.n.n...n.nn.nn...nnnnn.nnnnnn..n..nnn",
    ],
    "css-at-media-prefers-reduced-motion": [
      "@media (prefers-reduced-motion)",
      "nnn..n.nnnn.n.....n.n.......nn.....n.n.n..n..nnn",
    ],
    "css-at-media": [
      "@media",
      "..........n.......n.........nn.nn..nnn.n........",
    ],
    "css-at-supports": [
      "@supports",
      ".....n.nnnn.n.....n.n...nnnnnn.nn..nnn.n..n.....",
    ],
    "css-backdrop-filter": [
      "backdrop-filter",
      "nnnn...nnnn.n..........nnn.nnn............n..nnn",
    ],
    "css-background-blend-mode": [
      "background-blend-mode",
      "nnn.......n.n........nnn....nn............n..nnn",
    ],
    "css-background-clip": [
      "background-clip",
      "nnn.......n.n........nnn....nn............n..nnn",
    ],
    "css-background-image": [
      "background-image",
      "......n.....................nn........n.........",
    ],
    "css-background-origin": [
      "background-origin",
      "nnn.......n.n........nnn....nn............n..nnn",
    ],
    "css-background-position": [
      "background-position",
      "............................nn..................",
    ],
    "css-background-repeat": [
      "background-repeat",
      "............................nn..................",
    ],
    "css-background-size": [
      "background-size",
      "..........n.n........nnn....nn............n.....",
    ],
    "css-background": [
      "background",
      ".............................n..................",
    ],
    "css-block-inline-size": [
      "block-size & inline-size",
      "nnn.n..nnnn.n.........nnnnnnnn............n..nnn",
    ],
    "css-border-image": [
      "border-image",
      "nnn....nnnn.n........nnnnnnnnn............n..nnn",
    ],
    "css-border-inline-block-individual": [
      "border-inline & border-block individual logical properties",
      "nnnnn..nnnn.n...........nnnnnn............n..nnn",
    ],
    "css-border-inline-block-longhand": [
      "border-inline & border-block longhand properties",
      "nnnnn..nnnn.n...........nnnnnn............n..nnn",
    ],
    "css-border-inline-block": [
      "border-inline & border-block",
      "nnnnn..nnnn.n...........nnnnnn....n.......n..nnn",
    ],
    "css-border-radius-logical": [
      "border-radius logical properties",
      "nnnnn..nnnn.............nnnnnn....n..........nnn",
    ],
    "css-border-radius": [
      "border-radius",
      "............n........nnn....nn............n.....",
    ],
    "css-border-spacing": [
      "border-spacing",
      "..........................n.nn..................",
    ],
    "css-box-shadow": [
      "box-shadow",
      "nnn.....n.n.n........nnnnn.nnn............n..nnn",
    ],
    "css-box-sizing": [
      "box-sizing",
      "nnn.......n..........nnn....nn...............nnn",
    ],
    "css-caption-side": [
      "caption-side",
      "............................nn..................",
    ],
    "css-clear": ["clear", "............................nn.................."],
    "css-clip-path": [
      "clip-path",
      "nnnnn..nnnn.n........nnnnnnnnn............n..nnn",
    ],
    "css-color-scheme": [
      "color-scheme CSS property",
      "nnn..n.nnnn.n.n.....n...nnnnn.n.n....nn...n..nnn",
    ],
    "css-column-count": [
      "column-count",
      "nnn.......n.n...............nn............n..nnn",
    ],
    "css-column-layout-properties": [
      "css column properties",
      "nnn.........................nn...............nnn",
    ],
    "css-comments": [
      "CSS comments",
      "............n........nnn..................n.....",
    ],
    "css-conic-gradient": [
      "conic-gradient()",
      "nnn...nnnnn..........nnnnnnnnn...............nnn",
    ],
    "css-cursor": [
      "cursor",
      "...n...nnnn..n..........nnnn...................n",
    ],
    "css-display-flex": [
      "display:flex",
      "nnn.........n........nnn....nn............n..nnn",
    ],
    "css-display-grid": [
      "display:grid",
      "nnn....nnn..n........nnnnn.nnn............n..nnn",
    ],
    "css-display-none": [
      "display:none",
      "..........n.....................................",
    ],
    "css-empty-cells": [
      "empty-cells",
      "n.n.................n.......nn...............n.n",
    ],
    "css-filter": [
      "filter",
      "nnn..n.nnnn.n........nnnnnnnnn............n..nnn",
    ],
    "css-flex-direction": [
      "flex-direction:column",
      "nnn....nnnn.n........nnnnn.nnn............n..nnn",
    ],
    "css-flex-wrap": [
      "flex-wrap: wrap",
      "nnn....nnnn.n........nnnnn.nnn............n..nnn",
    ],
    "css-float": ["float", "............................nn...............n.."],
    "css-font-kerning": [
      "font-kerning",
      ".n..........n.......n.......n.........n......nnn",
    ],
    "css-font-size-adjust": [
      "font-size-adjust",
      "...nn.......................nn..................",
    ],
    "css-font-stretch": [
      "font-stretch",
      ".nn....n................n...n.....nn.........nnn",
    ],
    "css-function-clamp": [
      "clamp()",
      "nnnnnn......n........nnnnnnnnn....n.......n..nnn",
    ],
    "css-function-light-dark": [
      "light-dark()",
      ".nn...nnnnn.n.........nn.nnnnn.........n......nn",
    ],
    "css-function-max": [
      "max()",
      "nnn..n......n........nnnnnnnnn....n.......n..nnn",
    ],
    "css-function-min": [
      "min()",
      "nnn..n......n........nnnnnnnnn....n.......n..nnn",
    ],
    "css-gap": [
      "gap, column-gap, row-gap",
      "nnn.......n.n........nnn....nn...............nnn",
    ],
    "css-grid-template": [
      "grid-template-* properties",
      "nnn..n.nnnn.n........nnnnnnnnn...............nnn",
    ],
    "css-height": [
      "height property",
      "nnn..........................................nnn",
    ],
    "css-hyphenate-character": [
      "hyphenate-character",
      "nnnnn..nnnn.n...........nnnnnn............n..nnn",
    ],
    "css-hyphenate-limit-chars": [
      "hyphenate-limit-chars",
      "nnnnn..nnnn.n...........nnnnnn....n....n..n..nnn",
    ],
    "css-hyphens": [
      "hyphens",
      ".n.....nnn..............nnnnnn...............nnn",
    ],
    "css-important": [
      "!important keyword",
      "............n........nnn..................n.n...",
    ],
    "css-inert-attribute": [
      "inert",
      "nnn....nnnn.............nnnnnnn.n............nnn",
    ],
    "css-inline-size": [
      "inline-size ",
      "nnnnnn.nnnn.n.........n.nnnnnn............n..nnn",
    ],
    "css-inset": ["inset", "nnnnn..nnnn.n.......n...nnnnnn.nn.n.......n..nnn"],
    "css-intrinsic-size": [
      "fit-content, min-content, max-content",
      "nnn..................nnn....nn....n..........nnn",
    ],
    "css-justify-content": [
      "justify-content",
      "nnn....nnnn.n........nnnnn.nnn............n..nnn",
    ],
    "css-left-right-top-bottom": [
      "left, right, top, bottom",
      "nnn....nnnn.................nn...............nnn",
    ],
    "css-linear-gradient": [
      "linear-gradient()",
      "nnn.........n........nnnnnnnnn............n..nnn",
    ],
    "css-list-style-image": [
      "list-style-image",
      "nnn....nnnn...........n.nnnnnnnn.............nnn",
    ],
    "css-list-style-position": [
      "list-style-position",
      "............................nn..................",
    ],
    "css-list-style": [
      "list-style",
      "..............................n.................",
    ],
    "css-margin-block-start-end": [
      "margin-block-start & margin-block-end",
      "nnnnn..nnnn.n...........nnnnnn............n..nnn",
    ],
    "css-margin-inline-block": [
      "margin-inline & margin-block",
      "nnnnn..nnnn.n...........nnnnnn....n.......n..nnn",
    ],
    "css-margin-inline-start-end": [
      "margin-inline-start & margin-inline-end",
      "nnnnn..nnnn.n...........nnnnnn............n..nnn",
    ],
    "css-mask-image": [
      "mask-image",
      "nnnnn..nnnn.n...........nn.nnn............n..nnn",
    ],
    "css-max-block-size": [
      "max-block-size",
      ".n.....nnn..............n.nnnn...............nnn",
    ],
    "css-max-height": [
      "max-height property",
      "............................nn..................",
    ],
    "css-max-inline-size": [
      "max-inline-size",
      "nnn....nnnn.n...........nnnnnn............n..nnn",
    ],
    "css-max-width": [
      "max-width",
      "............................n...................",
    ],
    "css-min-block-size": [
      "min-block-size",
      "nnn....nnnn.n...........nnnnnn............n..nnn",
    ],
    "css-min-height": [
      "min-height property",
      "............................nn..n....n..........",
    ],
    "css-min-inline-size": [
      "min-inline-size",
      ".n.....nnnn.............n.nnnn...............nnn",
    ],
    "css-min-width": [
      "min-width property",
      "............................nn..................",
    ],
    "css-mix-blend-mode": [
      "mix-blend-mode",
      "nnn..n....n.n........nnn....nn............n..nnn",
    ],
    "css-modern-color": [
      "lch(), oklch(), lab(), oklab()",
      "nnn....nnnn.............nnnnn.n...n....n.....nnn",
    ],
    "css-nesting": [
      "CSS Nesting",
      ".n.....nnnn.........n...nnnnnn.......n.n.....nnn",
    ],
    "css-object-fit": [
      "object-fit",
      "nnn.......n.n........nnn....nn............n..nnn",
    ],
    "css-object-position": [
      "object-position",
      "nnn.......n.n........nnn..n.nn............n..nnn",
    ],
    "css-opacity": [
      "opacity",
      "nnn.......n.n.......nnnn....nn............n..nnn",
    ],
    "css-orphans": [
      "orphans",
      "nnn....nnnn.n...............nn............n..nnn",
    ],
    "css-outline-offset": [
      "outline-offset",
      "nnn....nnnn.n........nnnnnnnnn...............nnn",
    ],
    "css-outline": [
      "outline",
      ".....................nnn....nn..................",
    ],
    "css-overflow-wrap": [
      "overflow-wrap",
      ".n.....nnn..............nnnnnn...............nnn",
    ],
    "css-overflow": [
      "overflow",
      "n.....................n.n...nn...............n..",
    ],
    "css-padding-block-start-end": [
      "padding-block-start & padding-block-end",
      "nnnnn..nnnn.n...........nnnnnn............n..nnn",
    ],
    "css-padding-inline-block": [
      "padding-inline & padding-block",
      "nnnnn..nnnn.n...........nnnnnn....n.......n..nnn",
    ],
    "css-padding-inline-start-end": [
      "padding-inline-start & padding-inline-end",
      "nnnnn..nnnn.n...........nnnnnn............n..nnn",
    ],
    "css-position": [
      "position",
      ".......nnnn.........n....n..nn..................",
    ],
    "css-pseudo-class-active": [
      ":active",
      "..nnn..nnnn.......n.n..n.n..nn....nnnn..........",
    ],
    "css-pseudo-class-checked": [
      ":checked",
      ".......nnnnnn.nnn.n.nnnn....nnnnn..nnn...nn.....",
    ],
    "css-pseudo-class-default": [
      ":default",
      ".......nnnnnn...............nnnnn.....n...n.....",
    ],
    "css-pseudo-class-first-child": [
      ":first-child",
      ".......nnnn.......n.n.......nn.nn..nnn..........",
    ],
    "css-pseudo-class-first-of-type": [
      ":first-of-type",
      ".......nnnn.n.....n.n.......nn.nn..nnn....n.....",
    ],
    "css-pseudo-class-focus-visible": [
      ":focus-visible",
      ".......nnnn.................n...................",
    ],
    "css-pseudo-class-focus-within": [
      ":focus-within",
      ".......nnnn................nn...................",
    ],
    "css-pseudo-class-focus": [
      ":focus",
      "..nnn..nnnnn...n..n.n..n.n..nn.....nnn...n......",
    ],
    "css-pseudo-class-has": [
      ":has()",
      "nnnnnn.nnnn.n.....n.nn.nnnnnnnnnn.nnnn.n..n..nnn",
    ],
    "css-pseudo-class-hover": [
      ":hover",
      "..n......nn.n.....n.n....n..nn.....nnn....n.....",
    ],
    "css-pseudo-class-lang": [
      "lang()",
      "nnn....nnnn.......n.n.....nnnn......n........nnn",
    ],
    "css-pseudo-class-last-child": [
      ":last-child",
      ".......nnnn.......n.n.......nn.nn..nnn..........",
    ],
    "css-pseudo-class-last-of-type": [
      ":last-of-type",
      ".......nnnn.n.....n.n.......nn.nn..nnn....n.....",
    ],
    "css-pseudo-class-link": [
      ":link",
      ".......nnnn.......n.n..........nn..nnn..........",
    ],
    "css-pseudo-class-not": [
      ":not",
      "nnn....nnnn.n.....n.n...nnnnnn.nn..nnn....n..nnn",
    ],
    "css-pseudo-class-nth-child": [
      ":nth-child",
      "nnn....nnnn.n.....n.n...nnnnnn.nn..nnn....n..nnn",
    ],
    "css-pseudo-class-nth-last-child": [
      ":nth-last-child",
      "nnn....nnnn.n.....n.n...nnnnnn.nn..nnn....n..nnn",
    ],
    "css-pseudo-class-nth-last-of-type": [
      ":nth-last-of-type",
      "nnn....nnnn.n.....n.n...nnnnnnnnn..nnn....n..nnn",
    ],
    "css-pseudo-class-nth-of-type": [
      ":nth-of-type",
      "nnn....nnnn.n.....n.n...nnnnnnnnn..nnn....n..nnn",
    ],
    "css-pseudo-class-only-child": [
      ":only-child",
      ".......nnnn.......n.n.......nn.nn..nnn..........",
    ],
    "css-pseudo-class-only-of-type": [
      ":only-of-type",
      ".......nnnn.......n.n.......nn.nn..nnn..........",
    ],
    "css-pseudo-class-target": [
      ":target",
      "..nnnn.nnnnn..nnn.n.n.nn....nn.nn..nnn...n......",
    ],
    "css-pseudo-class-visited": [
      ":visited",
      "..nnn..nnnnn.n.n..n.nn.n....nnnnn.nnnn...n.n....",
    ],
    "css-pseudo-element-after": [
      "::after",
      "nnn....nnnn.n.....n.nnnnnn.nnn.nn..nnn....n..nnn",
    ],
    "css-pseudo-element-before": [
      "::before",
      "nnn....nnnn.n.....n.nnnnnn.nnn.nn..nnn....n..nnn",
    ],
    "css-pseudo-element-first-letter": [
      "::first-letter",
      ".......nnnn.......n.nn..nn.nnn.nn..nnn..........",
    ],
    "css-pseudo-element-first-line": [
      "::first-line",
      ".......nnnn.......n.nn..nn.nnn.nn..nnn..........",
    ],
    "css-pseudo-element-marker": [
      "::marker",
      ".......nnnn.......n.nn..nnnnnnn....nnn..........",
    ],
    "css-pseudo-element-placeholder": [
      "::placeholder",
      ".......nnnnnn.nnn.n.nnnnnn.nnnnnn..nnn...nn.....",
    ],
    "css-radial-gradient": [
      "radial-gradient()",
      "nnn.........n...........nnnnnn............n..nnn",
    ],
    "css-resize": [
      "resize",
      "nnnn...nnn..nn.........nnnnnnn..n....n....nn.nnn",
    ],
    "css-rgba": ["rgba()", "............n........nnn....nn............n....."],
    "css-scroll-snap": [
      "scroll-snap",
      "nnn..n.nnnn..........nnnnnnnnn...............nnn",
    ],
    "css-selector-adjacent-sibling": [
      "Adjacent sibling combinator",
      "..........n.................nn.nn..n.n..........",
    ],
    "css-selector-attribute": [
      "Attribute selector",
      "..........n.n...n...........nnnnn..n.n....n.....",
    ],
    "css-selector-chaining": [
      "Chaining selectors",
      "..........n...........n....nnn.nn..n.n..........",
    ],
    "css-selector-child": [
      "Child combinator",
      "..........n.n.........n.....nn.nn..n.n....n.....",
    ],
    "css-selector-class": [
      "Class selector",
      "..........n....................nn..n.n..........",
    ],
    "css-selector-descendant": [
      "Descendant combinator",
      "..........n....................nn..n.n..........",
    ],
    "css-selector-general-sibling": [
      "General sibling combinator",
      "..........n.n...............nn.nn..n.n....n.....",
    ],
    "css-selector-grouping": [
      "Grouping selectors",
      "..........n....................nn..n.n..........",
    ],
    "css-selector-id": [
      "ID selector",
      "..........n.....n..............nn..n.n..........",
    ],
    "css-selector-type": [
      "Type selector",
      "..........n.n..................nn..n.n....n.....",
    ],
    "css-selector-universal": [
      "Universal selector *",
      "..........n.........n.......nn.nn..n.n..........",
    ],
    "css-shape-margin": [
      "shape-margin",
      "nnn....nnnn.............nn.nnn...............nnn",
    ],
    "css-shape-outside": [
      "shape-outside",
      "nnn....nnnn.............nn.nnn...............nnn",
    ],
    "css-sytem-ui": [
      "system-ui, ui-serif, ui-sans-serif, ui-rounded, ui-monospace",
      "............................nn..................",
    ],
    "css-tab-size": [
      "tab-size",
      ".n.....nnn.nn..n....n...n...nn...........nn..nnn",
    ],
    "css-table-layout": [
      "table-layout",
      "..........................n.nn..................",
    ],
    "css-text-align-last": [
      "text-align-last",
      ".n.n....................nnnnn................nnn",
    ],
    "css-text-decoration-color": [
      "text-decoration-color",
      "..........n.n.........n.....nn............n.....",
    ],
    "css-text-decoration-line": [
      "text-decoration-line",
      "n..n...n....n...............nn............n..n..",
    ],
    "css-text-decoration-skip-ink": [
      "text-decoration-skip-ink",
      "nnnnn..nnnn.n.........nnnnnnnn............n..nnn",
    ],
    "css-text-decoration-style": [
      "text-decoration-style",
      "n..n...n....n...............nn............n..n..",
    ],
    "css-text-decoration-thickness": [
      "text-decoration-thickness",
      "nnn....nnnn.n........nn.nnnnnnn...nn...n..n..nnn",
    ],
    "css-text-decoration": [
      "text-decoration",
      ".......................n........n....n..........",
    ],
    "css-text-emphasis-position": [
      "text-emphasis-position",
      "nnn....nnnn.n...........nn.nnn....n.......n..nnn",
    ],
    "css-text-emphasis": [
      "text-emphasis",
      "nnn....n..n.n...........n...nn....n.......n..nnn",
    ],
    "css-text-justify": [
      "text-justify",
      "nnnnn..n.n..............nnn..n..n.n.......n..n.n",
    ],
    "css-text-orientation": [
      "text-orientation",
      "nnnn.....n..n............nn.nn............n..nnn",
    ],
    "css-text-overflow": [
      "text-overflow",
      "nnn.........n.........n.....nn....n.......n..nnn",
    ],
    "css-text-shadow": [
      "text-shadow",
      ".......nnnn.............nnnnnn...............n..",
    ],
    "css-text-underline-offset": [
      "text-underline-offset",
      "nnn....nnnn.n........nn.nnnnnnn....n......n..nnn",
    ],
    "css-text-underline-position": [
      "text-underline-position",
      "nnn.........n.............n.nn............n..nnn",
    ],
    "css-text-wrap": [
      "text-wrap",
      "nnn....nnnn.n...........nnnnnn............n..nnn",
    ],
    "css-transform": [
      "transform",
      "nnn....nnnn.n.......nnnnnnnnnn............n..nnn",
    ],
    "css-transition": [
      "transition",
      ".......nnnn..........nnnnnnnnn..n..n.n..........",
    ],
    "css-unit-calc": [
      "CSS calc() function",
      "nnn.........n........nnnnnnnnn............n..nnn",
    ],
    "css-unit-ch": [
      "ch unit",
      "nnn.........n........nnn....nn............n..nnn",
    ],
    "css-unit-initial": [
      "initial unit",
      "nnn.........n........nnn....nn............n..nnn",
    ],
    "css-unit-rem": [
      "rem unit",
      "nnn.........n........nnn....nn............n..nnn",
    ],
    "css-unit-vh": [
      "vh unit",
      ".....n......n........nnn....nn.....n......n.....",
    ],
    "css-unit-vmax": [
      "vmax unit",
      "nnn.........n........nnn....nn............n..nnn",
    ],
    "css-unit-vmin": [
      "vmin unit",
      "nnn.........n........nnn....nn.....n......n..nnn",
    ],
    "css-unit-vw": [
      "vw unit",
      ".....n......n........nnn....nn............n.....",
    ],
    "css-user-select": [
      "user-select",
      "nnn....nnn..n...........nnnnnn............nn.nnn",
    ],
    "css-variables": [
      "CSS Variables (Custom Properties)",
      "nnn..n.nnnn.n.......nnnnnnnnnn............n..nnn",
    ],
    "css-visibility": [
      "visibility",
      ".n.....nnnn..........nnn....nn...............n..",
    ],
    "css-white-space-collapse": [
      "white-space-collapse",
      "nnn.n..nnnn.............nnnnnn...............nnn",
    ],
    "css-white-space": [
      "white-space",
      "............................nn....n.............",
    ],
    "css-widows": [
      "widows",
      "nnn....nnnn.n...............nn............n..nnn",
    ],
    "css-word-break": [
      "word-break",
      "nnn........nn..n.....n.n.....n...........nn..nnn",
    ],
    "css-word-spacing": [
      "word-spacing",
      "n...........................nn...............n..",
    ],
    "css-word-wrap": [
      "word-wrap",
      "........................n...nn..................",
    ],
    "css-writing-mode": [
      "writing-mode",
      "nnn..n......n........nnn....nn............n..nnn",
    ],
    "css-z-index": [
      "z-index",
      ".......nnnn.........n.......nn..................",
    ],
    "html-abbr": [
      "<abbr> element",
      "nnn...........n.....n.nn....nn...............nnn",
    ],
    "html-acronym": [
      "<acronym> element",
      "nnn.................n.......nn...............nnn",
    ],
    "html-address": [
      "address",
      "...........n...nn....nnn.................n......",
    ],
    "html-anchor-links": [
      "Local anchors",
      "n..n.....n.n..n...n...nnnnn...n.n.nnnn...n...n.n",
    ],
    "html-aria-describedby": [
      "aria-describedby attribute",
      "nnn..n.nnnnnn.nn....nnnn...nnn.........n.nn..nnn",
    ],
    "html-aria-hidden": [
      "aria-hidden attribute",
      "nnn........nn.nn.....nnn.....n.........n.nn..nnn",
    ],
    "html-aria-label": [
      "aria-label attribute",
      "nnn........nn.nn.....nnn.....n.........n.nn..nnn",
    ],
    "html-aria-labelledby": [
      "aria-labelledby attribute",
      "nnn..n.nnnnnn.nn.....nnn...nnn.........n.nn..nnn",
    ],
    "html-aria-live": [
      "aria-live attribute",
      "nnn........nn.nn.....nnnnnnn.n.........n.nn..nnn",
    ],
    "html-audio": [
      "<audio> element",
      "nnn..n.nnnnnnnn.n.n.nnnnnnnnnnnnn........nnn.nnn",
    ],
    "html-background": [
      "background attribute",
      "..............n..............n..................",
    ],
    "html-base": ["<base>", "...........nn..n..n.nnnnn....nn.n..nnn...nn....."],
    "html-bdi": [
      "<bdi> element",
      "nnn....nnnnnn.nnn...nnnnnnnnnn...........nn..nnn",
    ],
    "html-body": [
      "<body> element",
      "n.n..n............n.n...nnn...nnn..nnn.......n.n",
    ],
    "html-button-reset": [
      '<button type="reset"> element',
      "nnn........nn.nn.........n..nnn..........nn..nnn",
    ],
    "html-button-submit": [
      '<button type="submit"> element',
      "...........nn.nn.........nnnnnn..........nn....n",
    ],
    "html-code": [
      "<code> element",
      ".....................nnn........................",
    ],
    "html-command-attribute": [
      "command and commandfor attributes",
      "nnnn...nnnnnn...n.......n.nnnnn.n........nn..nnn",
    ],
    "html-dfn": [
      "<dfn> element",
      "....................n.................n.........",
    ],
    "html-dialog": [
      "<dialog> element",
      "nnn..n..nnnnn.nnn...nnnnnnnnnn.nn........nn..nnn",
    ],
    "html-dir": [
      "dir attribute",
      "............n.............................n.....",
    ],
    "html-doctype": [
      "HTML5 doctype",
      "n.............n.n......n....n.n.n.n..n.n.....n..",
    ],
    "html-form": [
      "<form> element",
      ".....n.....nn.nnn.n.nnnn..n.nnnnn...n....nn....n",
    ],
    "html-height": [
      "height attribute",
      "..............n.................................",
    ],
    "html-hidden": [
      "hidden attribute",
      ".n.....nnnn.n...........nnnnnn............n..nnn",
    ],
    "html-image-maps": [
      "Image maps",
      "n.n...........n..............nn..............n..",
    ],
    "html-input-checkbox": [
      '<input type="checkbox"> element',
      "...........nn.nnn.n..nnn....nnnnn..nnn...nn.....",
    ],
    "html-input-hidden": [
      '<input type="hidden"> element',
      "...........nn.nnn.n..nnn....nnnnn..nnn...nn.....",
    ],
    "html-input-radio": [
      '<input type="radio"> element',
      "...........nn.nnn.n..nnn....nnnnn..nnn...nn.....",
    ],
    "html-input-reset": [
      '<input type="reset"> element',
      "...........nn.nnn.n..nnn....nnnnn..nnn...nn.....",
    ],
    "html-input-submit": [
      '<input type="submit"> element',
      "...........nn.nnn.n..nnn..nnnnnnn..nnn...nn....n",
    ],
    "html-input-text": [
      '<input type="text"> element',
      "...........nn.nnn.n..nnnn...nnnnn.nnnn...nn..n..",
    ],
    "html-lang": [
      "lang attribute",
      "...........nn.nnn.....n............n.....nn.....",
    ],
    "html-link": [
      "<link> element",
      "nnn..n.nnnnnn.nnn.n.nnnnnnnn..nnn.nnnn.n.nn.nnnn",
    ],
    "html-loading-attribute": [
      "loading attribute",
      "nnn..n.nnnnnn..nn....nnnnnnnnnn.n..n.n...nn..nnn",
    ],
    "html-mailto-links": [
      "mailto: links",
      ".......................n........................",
    ],
    "html-marquee": [
      "<marquee> element",
      ".....n.nnnnnn.nnn...n.n.....nn...........nn.....",
    ],
    "html-meta-color-scheme": [
      "color-scheme meta tag",
      "nnnn.n.nnnn.n.n.....n...nnnnnnnnn.nnnn....n..nnn",
    ],
    "html-meter": [
      "<meter> element",
      "nnn.....nnnnn.nnn...nnnn....nn...........nn..nnn",
    ],
    "html-object": [
      "<object> element",
      "nnn..n.nnnnnn.nnn.n.nnnnnnnnnnnnn..nnn...nn..nnn",
    ],
    "html-picture": [
      "<picture> element",
      "nnn..n.nnnnnn.nnn...nnnnnnnnnnnnn........nn..nnn",
    ],
    "html-popover": [
      "popover attribute",
      "nnn..n.nnnn.n.n.n.......nnnnnn.nn....n.n..n..nnn",
    ],
    "html-progress": [
      "<progress> element",
      "nnn.....nnnnn.nnn...nnnnnnnnnn...........nn..nnn",
    ],
    "html-required": [
      "required attribute",
      "nnn.....nnnnn.nnn...nnnn..nnnnn.n....n...nn..nnn",
    ],
    "html-role": [
      "role attribute",
      "nnn........nn.nnn....nnn.....n...........nn..nnn",
    ],
    "html-rp": [
      "<rp> element",
      "........nnnnn.nnn...nnnn....nn...........nn.....",
    ],
    "html-rt": [
      "<rt> element",
      "........nnnnn.nnn...nnnn....nn...........nn.....",
    ],
    "html-ruby": [
      "<ruby> element",
      "........nnnnn.nnn...nnnn....nn...........nn.....",
    ],
    "html-select": [
      "<select> element",
      "...........nn.nn..n..nnn....nn.....nnn...nn....n",
    ],
    "html-semantics": [
      "HTML5 semantics",
      "nnn........nn..n....n.n.....nn...........nn..nnn",
    ],
    "html-small": [
      "<small> element",
      "................n....nnn........................",
    ],
    "html-srcset": [
      "srcset and sizes attributes",
      "nnn..n.nnnnnn.nnn...nnnnnnnnnnnnn........nn..nnn",
    ],
    "html-strike": [
      "<strike> element",
      "..............n.................................",
    ],
    "html-style": [
      "<style> element",
      "..........n.n....nnn.n.........nnn.nnn....n.....",
    ],
    "html-svg": [
      "Embedded <svg> image",
      "nnn..n.nnnnnn.nnn...n.n.nnnnnn...........nn..nnn",
    ],
    "html-target": [
      "target attribute",
      "nnn..n.nnnnnn.nnn...nnnn..nn..nnn..n.n...nn..nnn",
    ],
    "html-textarea": [
      "<textarea> element",
      "...........nn.nn..n..nnnn...nn....nnnn...nn..n..",
    ],
    "html-video": [
      "<video> element",
      "nnn..n.nnnnnn.nnn.n.nnnnnn.nnnnnn........nn..nnn",
    ],
    "html-wbr": [
      "<wbr> element",
      "........nn.nnnnn....nnn.....nn...........nnn....",
    ],
    "html-width": [
      "width attribute",
      "..............n.................................",
    ],
    "image-apng": [
      "Animated PNG image format",
      ".......nn.n.............n...nn..................",
    ],
    "image-avif": [
      "AVIF image format",
      "..nnnn.nnnnnnnnnn...n..n.nn.nn..n.n..n.n.nnn...n",
    ],
    "image-base64": [
      "Base 64 image format",
      ".......nnnn...n...n..nnn....nn......n...........",
    ],
    "image-bmp": [
      "BMP image format",
      ".............n.............................n....",
    ],
    "image-hdr": [
      "HDR image format",
      "nnnnnn.nnnnnnnnnn.n.nn..nnnnnnnnn.nn...nnnnn.nnn",
    ],
    "image-heif": [
      "HEIF image format",
      "nnnnnn...n.nnnnnn.n.nnnnnnnnnnnnn.nnnn.nnnnn.nnn",
    ],
    "image-ico": [
      "ICO image format",
      "............................n......n............",
    ],
    "image-mp4": [
      "Video as Image Assets",
      "n....n.nnnnnn.nnn...nn..n.n.nnn...nn...n.nn..n..",
    ],
    "image-svg": [
      "SVG image format",
      "...nn...n.n.........n....nn.n...................",
    ],
    "image-tiff": [
      "TIFF image format",
      "nn...n.....nn..nn...nnn.n..nn.n...nn...nnnn..nn.",
    ],
    "image-webp": [
      "webP image format",
      "..nnn....n.............n.nn.n...n....n.........n",
    ],
  },
  supported: [
    "css-background-color",
    "css-border-collapse",
    "css-border",
    "css-direction",
    "css-display",
    "css-font-size",
    "css-font-weight",
    "css-font",
    "css-letter-spacing",
    "css-line-height",
    "css-list-style-type",
    "css-margin",
    "css-padding",
    "css-rgb",
    "css-text-align",
    "css-text-indent",
    "css-text-transform",
    "css-unit-cm",
    "css-unit-em",
    "css-unit-ex",
    "css-unit-in",
    "css-unit-mm",
    "css-unit-pc",
    "css-unit-percent",
    "css-unit-pt",
    "css-unit-px",
    "css-vertical-align",
    "css-width",
    "html-align",
    "html-blockquote",
    "html-cellpadding",
    "html-cellspacing",
    "html-comments",
    "html-del",
    "html-div",
    "html-h1-h6",
    "html-hr",
    "html-img",
    "html-lists",
    "html-p",
    "html-pre",
    "html-span",
    "html-strong",
    "html-table",
    "html-valign",
    "image-gif",
    "image-jpg",
    "image-png",
  ],
};
