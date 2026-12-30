/**
 * Le Shadow DOM de `<nodefony-player>` : la `<video>`, le canvas du
 * désentrelaceur, l'attente, l'erreur, et une barre de commandes de secours
 * dans le slot `controls` (remplacée dès que l'application y pose les
 * siennes). Chaque pièce porte un `part` pour être habillée de l'extérieur.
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
  "audio",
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
const ICON_ENTER = icon(
  "off",
  `<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" ${STROKE}/>`,
);
const ICON_EXIT = icon(
  "on",
  `<path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5" ${STROKE}/>`,
);

export const TEMPLATE = `<div part="screen">
<video part="video" playsinline></video>
<canvas part="canvas" hidden></canvas>
<canvas part="still" hidden></canvas>
<div part="spinner" role="status" hidden><span class="sr"></span></div>
<div part="message" role="alert" hidden><p></p><button part="retry" type="button"></button></div>
</div>
<slot name="controls"><div part="controls" role="toolbar" hidden>
<button part="play" type="button">${ICON_PLAY}${ICON_PAUSE}</button>
<input part="seek" type="range" min="0" step="0.1" value="0">
<span part="time"></span>
<button part="live" type="button" hidden></button>
<button part="mute" type="button">${ICON_SOUND}${ICON_MUTED}</button>
<button part="audio" type="button" hidden></button>
<button part="fullscreen" type="button">${ICON_ENTER}${ICON_EXIT}</button>
</div></slot>`;

export const STYLE = `:host{display:block;position:relative;background:#000;color:#fff;aspect-ratio:16/9;contain:content;font:14px/1.2 system-ui,sans-serif}
:host([hidden]),[hidden]{display:none!important}
:host(:focus-visible){outline:3px solid #6cf;outline-offset:2px}
:host([data-idle]){cursor:none}
:host([data-fill]){position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;height:100dvh!important;max-width:none!important;max-height:none!important;margin:0!important;border:0!important;border-radius:0!important;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)!important;box-sizing:border-box!important;aspect-ratio:auto!important;z-index:2147483647}
[part=screen],video{position:absolute;inset:0;width:100%;height:100%}
[part=screen]{container-type:size}
video{object-fit:contain}
canvas{position:absolute;inset:0;margin:auto;width:100%;height:100%;width:min(100%,100cqh*var(--nodefony-player-aspect,var(--np-ar,1.7778)));height:min(100%,100cqw/var(--nodefony-player-aspect,var(--np-ar,1.7778)))}
[part=spinner]{position:absolute;inset:0;display:grid;place-items:center;pointer-events:none}
[part=spinner]::after{content:"";width:3em;height:3em;border:.3em solid #fff4;border-top-color:#fff;border-radius:50%;animation:spin 1s linear infinite}
@keyframes spin{to{transform:rotate(1turn)}}
@media (prefers-reduced-motion:reduce){[part=spinner]::after{animation:none}}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
[part=message]{position:absolute;left:1em;right:1em;bottom:4.5em;padding:.75em 1em;background:#000c;border-radius:.3em;display:flex;gap:1em;align-items:center;justify-content:space-between}
[part=message] p{margin:0}
[part=controls]{position:absolute;left:0;right:0;bottom:0;display:flex;gap:.35em;align-items:center;padding:1.5em .75em .6em;background:linear-gradient(#0000,#000d);transition:opacity .2s}
:host([data-idle]) [part=controls]{opacity:0}
button{font:inherit;font-weight:600;color:inherit;background:none;border:0;min-width:2.75em;min-height:2.75em;padding:0 .5em;border-radius:50%;cursor:pointer;display:inline-grid;place-items:center;transition:background .15s,transform .15s}
button:hover{background:#fff3}
button:active{transform:scale(.92)}
.i{width:1.6em;height:1.6em;display:block;filter:drop-shadow(0 1px 1px #0008)}
button[data-on] .off,button:not([data-on]) .on{display:none}
[part=live],[part=audio]{border-radius:1.4em;padding:0 .8em;letter-spacing:.04em}
[part=live]::before{content:"";width:.55em;height:.55em;margin-right:.45em;border-radius:50%;background:#e33;display:inline-block;vertical-align:.08em}
[part=retry]{background:#fff;color:#000;border-radius:.3em;padding:0 1em}
button:focus-visible,input:focus-visible{outline:3px solid #6cf;outline-offset:2px;background:#fff3}
[part=seek]{flex:1;min-width:4em;accent-color:#fff}
[part=time]{font-variant-numeric:tabular-nums;white-space:nowrap;padding:0 .4em}`;
