/**
 * Le Shadow DOM de `<nodefony-player>` : la `<video>`, le canvas du
 * désentrelaceur, l'attente, l'erreur, et la barre de commandes. L'application
 * y ajoute ses boutons par les slots `start` (après la lecture) et `end`
 * (avant le plein écran), pose ce qu'elle veut entre l'image et la barre par
 * `overlay`, ou remplace toute la barre par `controls`. Chaque pièce porte un `part` pour être habillée de l'extérieur.
 *
 * Aucun attribut `style` ni `<style>` en ligne : la feuille est construite
 * (`adoptedStyleSheets`), ce que n'interdit pas une CSP stricte.
 */

/** Les `part` exposés : le contrat d'habillage. */
export const NODEFONY_PLAYER_PARTS = [
  "screen",
  "video",
  "canvas",
  "still",
  "spinner",
  "message",
  "retry",
  "controls",
  "play",
  "seek",
  "time",
  "live",
  "mute",
  "volume",
  "rate",
  "text",
  "audio",
  "pip",
  "fullscreen",
] as const;

/**
 * Pictogrammes en SVG, dessinés ici : aucune police requise. Les symboles
 * Unicode et les émojis d'avant (▶ 🔇 🔊 ⛶) ne s'affichaient pas sur un
 * système sans police d'émojis (Chromium d'un Raspberry Pi : DejaVu seule).
 * Chaque bouton à deux états porte ses deux icônes ; `data-on` choisit (CSS).
 */
const icon = (cls: string, body: string): string =>
  `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${body}</svg>`;
const STROKE =
  'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
const SPEAKER =
  '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor"/>';
const ICON_PLAY = icon(
  "off",
  '<path d="M7.5 5.5v13l11-6.5z" fill="currentColor"/>',
);
const ICON_PAUSE = icon(
  "on",
  '<path d="M7 5.5h3.5v13H7zM13.5 5.5H17v13h-3.5z" fill="currentColor"/>',
);
const ICON_SOUND = icon(
  "off",
  `${SPEAKER}<path d="M15.5 9.5a3.5 3.5 0 0 1 0 5M18 7a7 7 0 0 1 0 10" ${STROKE}/>`,
);
const ICON_MUTED = icon(
  "on",
  `${SPEAKER}<path d="M16 9.5l5 5M21 9.5l-5 5" ${STROKE}/>`,
);
const BOX =
  '<path d="M5 5h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="2"/>';
/** Sous-titres : souligné quand ils sont montrés. */
const ICON_TEXT =
  icon(
    "off",
    `${BOX}<path d="M7.5 12h4M14 12h2.5M7.5 15.5h2M12 15.5h4.5" ${STROKE}/>`,
  ) +
  icon(
    "on",
    `${BOX}<path d="M7.5 12h4M14 12h2.5M7.5 15.5h2M12 15.5h4.5M5 22.5h14" ${STROKE}/>`,
  );
const ICON_PIP = icon(
  "",
  `${BOX}<path d="M12 12h6v5h-6z" fill="currentColor"/>`,
);
const ICON_ENTER = icon(
  "off",
  `<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" ${STROKE}/>`,
);
const ICON_EXIT = icon(
  "on",
  `<path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5" ${STROKE}/>`,
);

export const TEMPLATE = `<div part="screen">
<video part="video" playsinline tabindex="-1"></video>
<canvas part="canvas" hidden></canvas>
<canvas part="still" hidden></canvas>
<div part="spinner" role="status" hidden><span class="sr"></span></div>
<div part="message" role="alert" hidden><p></p><button part="retry" type="button"></button></div>
</div>
<slot name="overlay"></slot>
<slot name="controls"><div part="controls" role="toolbar" hidden>
<button part="play" type="button">${ICON_PLAY}${ICON_PAUSE}</button>
<slot name="start"></slot>
<input part="seek" type="range" min="0" step="0.1" value="0">
<span part="time"></span>
<button part="live" type="button" hidden></button>
<button part="mute" type="button">${ICON_SOUND}${ICON_MUTED}</button>
<input part="volume" type="range" min="0" max="1" step="0.05" value="1">
<button part="rate" type="button" hidden></button>
<button part="text" type="button" hidden>${ICON_TEXT}</button>
<button part="audio" type="button" hidden></button>
<slot name="end"></slot>
<button part="pip" type="button" hidden>${ICON_PIP}</button>
<button part="fullscreen" type="button">${ICON_ENTER}${ICON_EXIT}</button>
</div></slot>`;

export const STYLE = `:host{display:block;position:relative;background:#000;color:#fff;aspect-ratio:16/9;contain:content;touch-action:manipulation;font:14px/1.2 system-ui,sans-serif}
:host([hidden]),[hidden]{display:none!important}
:host(:focus-visible){outline:3px solid #6cf;outline-offset:2px;box-shadow:0 0 0 7px #000}
:host([data-fill]:focus-visible),:host(:fullscreen:focus-visible){outline-offset:-3px;box-shadow:none}
:host([data-fill]:focus-visible) [part=screen]::after,:host(:fullscreen:focus-visible) [part=screen]::after{content:"";position:absolute;inset:3px;border:2px solid #000;pointer-events:none}
:host([data-idle]){cursor:none}
:host([data-fill]){position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;height:100dvh!important;max-width:none!important;max-height:none!important;margin:0!important;border:0!important;border-radius:0!important;padding:0!important;box-sizing:border-box!important;aspect-ratio:auto!important;z-index:2147483647}
[part=screen],video{position:absolute;inset:0;width:100%;height:100%}
[part=screen]{container-type:size}
video{object-fit:contain}
canvas{position:absolute;inset:0;margin:auto;width:100%;height:100%;width:min(100%,100cqh*var(--nodefony-player-aspect,var(--np-ar,1.7778)));height:min(100%,100cqw/var(--nodefony-player-aspect,var(--np-ar,1.7778)))}
[part=spinner]{position:absolute;inset:0;display:grid;place-items:center;pointer-events:none}
[part=spinner]::after{content:"";width:3em;height:3em;border:.3em solid #fff4;border-top-color:#fff;border-radius:50%;animation:spin 1s linear infinite}
@keyframes spin{to{transform:rotate(1turn)}}
@media (prefers-reduced-motion:reduce){[part=spinner]::after{animation:none}}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
[part=message]{position:absolute;left:1em;right:1em;bottom:5.6em;max-height:calc(100% - 7.5em);overflow:auto;padding:.75em 1em;background:#000c;border-radius:.3em;display:flex;gap:1em;align-items:center;justify-content:space-between;flex-wrap:wrap}
[part=message] p{margin:0}
[part=controls]{position:absolute;left:0;right:0;bottom:0;display:flex;gap:.35em;align-items:center;padding:1.5em .75em .6em;background:linear-gradient(#0000,#000a 1.5em,#000d);container-type:inline-size;transition:opacity .2s}
:host([data-idle]) [part=controls]{opacity:0;visibility:hidden;transition:opacity .2s,visibility 0s .2s}
:host([data-fill]) [part=controls],:host(:fullscreen) [part=controls]{padding:1.5em calc(.75em + env(safe-area-inset-right)) calc(.6em + env(safe-area-inset-bottom)) calc(.75em + env(safe-area-inset-left))}
:host([data-fill]) [part=message],:host(:fullscreen) [part=message]{margin:0 env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
button{font:inherit;font-weight:600;color:inherit;background:none;border:0;flex:none;min-width:2.75em;min-height:2.75em;padding:0 .5em;border-radius:50%;cursor:pointer;display:inline-grid;place-items:center;transition:background .15s,transform .15s}
button:hover{background:#fff3}
button:active{transform:scale(.92)}
.i{width:1.6em;height:1.6em;display:block;filter:drop-shadow(0 1px 1px #0008)}
button[data-on] .off,button:not([data-on]) .on{display:none}
[part=live],[part=audio]{flex:0 1 auto;border-radius:1.4em;padding:0 .8em;letter-spacing:.04em}
[part=live]{display:inline-flex;align-items:center;min-width:0;margin-inline-end:auto}
[part=live]::before{content:"";width:.55em;height:.55em;margin-right:.45em;border-radius:50%;background:#e33;display:inline-block;vertical-align:.08em}
[part=live]:not([data-on])::before{background:#bbb}
[part=retry]{background:#fff;color:#000;border-radius:.3em;padding:0 1em}
@media (pointer:coarse){button{min-width:max(2.75em,44px);min-height:max(2.75em,44px)}input{min-height:44px}}
button:focus-visible,input:focus-visible{outline:3px solid #6cf;outline-offset:2px;box-shadow:0 0 0 7px #000}
input{appearance:none;background:none;margin:0;height:2.75em;min-width:0;cursor:pointer;border-radius:.4em;--np-track:linear-gradient(to right,#fff var(--np-p,0%),#fff8 0)}
input:dir(rtl){--np-track:linear-gradient(to left,#fff var(--np-p,0%),#fff8 0)}
input::-webkit-slider-runnable-track{height:.4em;border-radius:.2em;background:var(--np-track);box-shadow:0 0 0 1px #000}
input::-moz-range-track{height:.4em;border-radius:.2em;background:var(--np-track);box-shadow:0 0 0 1px #000}
input::-webkit-slider-thumb{appearance:none;width:1.1em;height:1.1em;margin-top:-.35em;border:0;border-radius:50%;background:#fff;box-shadow:0 0 0 1px #000}
input::-moz-range-thumb{width:1.1em;height:1.1em;border:0;border-radius:50%;background:#fff;box-shadow:0 0 0 1px #000}
[part=seek]{flex:1}
[part=volume]{width:5em}
[part=rate]{border-radius:1.4em;font-variant-numeric:tabular-nums}
@container (max-width:44em){[part=volume],[part=rate]{display:none}}
@container (max-width:27em){[part=time],[part=pip]{display:none}}
@container (max-width:19em){[part=audio],[part=text]{display:none}}
@container (max-width:13em){[part=mute]{display:none}}
@media (prefers-contrast:more){[part=controls],[part=message]{background:#000}}
@media (forced-colors:active){[part=controls],[part=message]{background:Canvas;color:CanvasText}.i{filter:none}button{color:ButtonText;background:ButtonFace}input::-webkit-slider-runnable-track{background:CanvasText}input::-moz-range-track{background:CanvasText}input::-webkit-slider-thumb{background:Highlight}input::-moz-range-thumb{background:Highlight}}
[part=time]{font-variant-numeric:tabular-nums;white-space:nowrap;padding:0 .4em}`;
